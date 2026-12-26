import { APP_NAME } from "../shared/branding";
import type { AgentClient } from "./agent-client";
import { isMemoryToolCall } from "./memory/memory-tools";
import { nativeToolInputText, nativeToolItems } from "./memory/native-tools";
import { isNotebookToolCall } from "./memory/notebook-tools";
import {
  type AppServerNotification,
  type AppServerRequest,
  type DynamicToolCallParams,
  type DynamicToolResult,
  getRecord,
  getString,
  isRecord,
  type ThreadResponse,
  type TurnResponse,
} from "./protocol";

/*
 * TEST SEAM. Nothing of Bastion uses this file: only the test port (scripts/memory-port) does,
 * through AgentService.attachProbes. While it is not attached, no code here runs.
 */

/** A session cannot be forked by this provider's adapter: the caller reports it, never fakes it. */
export class ProbeUnsupportedError extends Error {}

export interface ProbeSession {
  client: AgentClient;
  /** The agent's own thread, or null when it has none yet. */
  threadId: string | null;
  /** The agent's thread parameters: instructions, model, folders. */
  params: Record<string, unknown> & { model: string; effort?: string; cwd: string };
  /** The tools the agent's own thread has: only a thread that is not a fork is told of them. */
  dynamicTools: unknown[];
  /** The question as the agent would get it: what its session has not seen, and the clock line. */
  text: string;
}

export interface ProbeBridgeOptions {
  /** What a probe of this agent starts from, read when it starts. */
  session: (botId: string, text: string) => Promise<ProbeSession>;
  /** Answers a memory or notebook tool from the agent's record, and leaves no trace of it. */
  lookUp: (botId: string, call: DynamicToolCallParams) => Promise<DynamicToolResult>;
  /** Answers a scenario tool; null when the namespace is not one. */
  scenarioTool: (call: DynamicToolCallParams) => Promise<DynamicToolResult> | null;
  /** The clock of memory, in epoch milliseconds. */
  now: () => number;
}

/** A tool a probe called: it is in no record, so the probe itself tells. */
export interface ProbeToolCall {
  callId: string;
  /** `bastion_memory.search`, or the name the provider gives one of its own tools. */
  tool: string;
  args: unknown;
  success: boolean | null;
  text: string | null;
}

export interface ProbeResult {
  threadId: string;
  turnId: string | null;
  /** `new`: the agent had no session to fork, so the probe had one of its own, as empty. */
  from: "fork" | "new";
  status: string;
  reply: string;
  toolCalls: ProbeToolCall[];
  error: string | null;
}

interface Probe {
  botId: string;
  client: AgentClient;
  result: ProbeResult;
  /** Answers by item id, in order: the last one that is not commentary is the reply. */
  answers: Array<{ text: string; commentary: boolean }>;
  end: () => void;
  ended: Promise<void>;
}

/**
 * Asks an agent a question in a copy of its session that is thrown away: an ephemeral fork with
 * one turn. The agent's conversation, mailbox and memory record are not touched: the fork's events
 * are routed here before any agent lookup, as WorkflowStepBridge does for a step. The fork reads
 * the record and the notes of the agent it was made from and may use the scenario tools; it works in a
 * read-only sandbox, so it cannot change the agent's files either.
 */
export class ProbeBridge {
  readonly #options: ProbeBridgeOptions;
  /** Every probe thread of this run: late events of one that ended are swallowed too. */
  readonly #probes = new Map<string, Probe>();
  #pendingStarts = 0;

  constructor(options: ProbeBridgeOptions) {
    this.#options = options;
  }

  isProbeThread(threadId: string | null | undefined): boolean {
    return typeof threadId === "string" && this.#probes.has(threadId);
  }

  /** True while the thread of a probe is being opened: its events may come before its id. */
  get startingProbe(): boolean {
    return this.#pendingStarts > 0;
  }

  /** `signal` interrupts the probe's turn; the result then says so. */
  async probe(botId: string, text: string, signal?: AbortSignal): Promise<ProbeResult> {
    const session = await this.#options.session(botId, text);
    const { client, params } = session;
    if (client.provider !== "codex") {
      throw new ProbeUnsupportedError(
        `The ${client.provider} adapter cannot fork a session, so there is no copy to ask.`,
      );
    }
    const { model, effort, cwd, ...standing } = params;
    let response: ThreadResponse;
    this.#pendingStarts += 1;
    try {
      const thread = { ...standing, model, cwd, sandbox: "read-only", ephemeral: true };
      response = session.threadId
        ? await client.request<ThreadResponse>("thread/fork", {
            ...thread,
            threadId: session.threadId,
            // A newer Codex refuses an ephemeral fork that would return the whole history.
            excludeTurns: true,
          })
        : await client.request<ThreadResponse>("thread/start", {
            ...thread,
            serviceName: "openbot",
            dynamicTools: session.dynamicTools,
          });
    } finally {
      this.#pendingStarts -= 1;
    }
    const threadId = response.thread.id;
    let end = () => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const probe: Probe = {
      botId,
      client,
      answers: [],
      end,
      ended,
      result: {
        threadId,
        turnId: null,
        from: session.threadId ? "fork" : "new",
        status: "inProgress",
        reply: "",
        toolCalls: [],
        error: null,
      },
    };
    // Registered before its turn starts, so no event of it can reach the agent's conversation.
    this.#probes.set(threadId, probe);
    const stop = () => {
      const { turnId } = probe.result;
      if (turnId && client.running) {
        void client.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
      }
      this.#end(probe, "interrupted");
    };
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const turn = await client.request<TurnResponse>("turn/start", {
        threadId,
        model,
        ...(effort ? { effort } : {}),
        input: [{ type: "text", text: session.text }],
        cwd,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly" },
      });
      probe.result.turnId ??= turn.turn.id;
      if (signal?.aborted) stop();
      await ended;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
    const said = probe.answers.filter((answer) => !answer.commentary).at(-1);
    probe.result.reply = said?.text ?? "";
    return probe.result;
  }

  #end(probe: Probe, status: string): void {
    if (probe.result.status === "inProgress") probe.result.status = status;
    probe.end();
  }

  /** The provider process exited: no probe on it will be told how its turn ended. */
  handleClientExit(client: AgentClient): void {
    for (const probe of this.#probes.values()) {
      if (probe.client !== client || probe.result.status !== "inProgress") continue;
      probe.result.error = "The provider stopped while the probe was working.";
      this.#end(probe, "failed");
    }
  }

  handleNotification(notification: AppServerNotification): void {
    const params = notification.params;
    const probe = this.#probes.get(getString(params, "threadId") ?? "");
    if (!probe) return;
    const { result } = probe;
    switch (notification.method) {
      case "turn/started":
        result.turnId ??= getString(getRecord(params, "turn"), "id");
        return;
      case "item/started":
      case "item/completed": {
        const item = getRecord(params, "item");
        const completed = notification.method === "item/completed";
        if (!item) return;
        if (item.type === "agentMessage") {
          if (completed && typeof item.text === "string") {
            probe.answers.push({ text: item.text, commentary: item.phase === "commentary" });
          }
          return;
        }
        this.#nativeTool(result, item, completed);
        return;
      }
      case "error":
        if (isRecord(params) && params.willRetry !== true) {
          result.error = getString(getRecord(params, "error"), "message") ?? result.error;
        }
        return;
      case "turn/completed": {
        const turn = getRecord(params, "turn");
        result.error = getString(getRecord(turn, "error"), "message") ?? result.error;
        this.#end(probe, getString(turn, "status") ?? "completed");
        return;
      }
      default:
        return;
    }
  }

  /** One of the provider's own tools; Bastion's are noted where they are answered. */
  #nativeTool(result: ProbeResult, item: Record<string, unknown>, completed: boolean): void {
    if (item.type === "dynamicToolCall") return;
    for (const told of nativeToolItems(item, completed)) {
      const callId = told.type === "toolCall" ? told.id : told.callId;
      let call = result.toolCalls.find((known) => known.callId === callId);
      if (!call) {
        call = { callId, tool: told.name ?? "tool", args: null, success: null, text: null };
        result.toolCalls.push(call);
      }
      if (told.type === "toolCall") call.args = nativeToolInputText(told.input);
      else {
        call.success = !told.isError;
        call.text = told.output;
      }
    }
  }

  async handleServerRequest(client: AgentClient, request: AppServerRequest): Promise<void> {
    try {
      switch (request.method) {
        case "item/tool/call":
          client.respond(request.id, await this.#tool(request.params));
          return;
        case "currentTime/read":
          client.respond(request.id, {
            currentTimeAt: Math.floor(this.#options.now() / 1_000),
          });
          return;
        case "item/tool/requestUserInput":
          client.respond(request.id, { answers: {} });
          return;
        case "mcpServer/elicitation/request":
          client.respond(request.id, { action: "decline", content: null, _meta: null });
          return;
        case "item/commandExecution/requestApproval":
        case "item/fileChange/requestApproval":
          client.respond(request.id, { decision: "decline" });
          return;
        case "applyPatchApproval":
        case "execCommandApproval":
          client.respond(request.id, { decision: "denied" });
          return;
        default:
          client.respondError(request.id, {
            code: -32601,
            message: `${APP_NAME} probes do not implement ${request.method}.`,
          });
      }
    } catch (error) {
      if (!client.running) return;
      try {
        client.respondError(request.id, { code: -32603, message: String(error) });
      } catch {
        // The process can exit between the running check and the write.
      }
    }
  }

  async #tool(raw: unknown): Promise<DynamicToolResult> {
    const call = raw as DynamicToolCallParams;
    const probe = this.#probes.get(call?.threadId ?? "");
    if (!probe) return failure("This probe is not active.");
    const noted: ProbeToolCall = {
      callId: call.callId,
      tool: call.namespace ? `${call.namespace}.${call.tool}` : call.tool,
      args: call.arguments,
      success: null,
      text: null,
    };
    probe.result.toolCalls.push(noted);
    let answer: DynamicToolResult;
    try {
      answer =
        isMemoryToolCall(call) || isNotebookToolCall(call)
          ? await this.#options.lookUp(probe.botId, call)
          : await (this.#options.scenarioTool(call) ??
              failure(`${noted.tool} is not available in a probe.`));
    } catch (error) {
      answer = failure(String(error));
    }
    noted.success = answer.success;
    noted.text = answer.contentItems
      .map((item) => (item.type === "inputText" ? item.text : "[image]"))
      .join("\n");
    return answer;
  }
}

function failure(text: string): DynamicToolResult {
  return { success: false, contentItems: [{ type: "inputText", text }] };
}
