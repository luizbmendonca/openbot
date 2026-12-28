import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk";
import type { SessionConfig } from "@github/copilot-sdk";
import type { AgentModelId } from "../../shared/ipc";
import type { AgentProvider } from "../agent-client";
import type { AgentServiceOptions } from "../agent-service";
import { MEMORY_WORK_MARKER } from "../memory/consolidator";
import { BASTION_MEMORY_NAMESPACE } from "../memory/memory-tools";
import { nativeToolCall, nativeToolResult } from "../memory/native-tools";
import { BASTION_NOTEBOOK_NAMESPACE } from "../memory/notebook-tools";
import {
  contextUse,
  type FakeAcpAgent,
  textChunk,
  toolCallChanged,
  toolCallStarted,
  toolCallText,
} from "./acp-agent-fake";
import {
  fakeAcp,
  fakeClaudeRuntime,
  fakeCopilot,
  protocolMessages,
  turnText,
  waitFor,
} from "./agent-service-fakes";
import {
  copilotCompaction,
  copilotEvent,
  copilotToolComplete,
  copilotToolStart,
} from "./copilot-sdk-fake";

/**
 * The four provider fakes behind one script, for tests that ask the same of every provider: a turn
 * is played by its script (tool calls, one after the other, then an answer), and what Bastion gave
 * the provider is read back in one shape. Each fake keeps its history the way its provider does,
 * so a conversation can be read again, also by a Bastion that restarted.
 *
 * OPENBOT_FAKE_STORED_TOOLS="1" makes that history hold the tools of a turn too: those of the
 * provider, and Bastion's as the provider names them. ACP keeps the first ones always. The Claude
 * here is no adapter and has none: see ./claude-code-fake.
 */

export interface ScriptedCall {
  tool: string;
  arguments: unknown;
  /** `bastion_memory` when absent. */
  namespace?: string;
  /** The call is not made once a text given in the middle of the turn holds this. */
  unless?: string;
}

/** The turn goes on once it was given this many texts since it began (`midTurnTexts`). */
export interface ScriptedWait {
  steered: number;
}

/**
 * What a provider tells of its own tools, in its own words: a Codex notification, an item of the
 * Claude adapter, a Copilot event or an ACP session update. See `MemoryProvider.native`.
 */
export interface ScriptedTelling {
  told: unknown;
}

/** How a provider tells that one of its own tools was called and what it returned. */
export interface NativeTelling {
  /** The name its shell is recorded under. */
  shell: string;
  /** The shell was called with this command. */
  called(id: string, command: string): ScriptedTelling;
  /** The shell ended: with its output, or with the text of its error. */
  returned(id: string, command: string, output: string, failed?: boolean): ScriptedTelling;
}

export interface ScriptedTurn {
  /** The turn whose text holds this is played by this script; the last script given wins. */
  when: string;
  /** What happens in the turn, in order: Bastion's tools are called, the provider's are told of. */
  calls?: Array<ScriptedCall | ScriptedTelling | ScriptedWait>;
  answer?: string;
  /** The turn makes its calls and stays running until it is interrupted. */
  hold?: boolean;
  /** The provider's program dies after the calls, with the turn still running. */
  exits?: boolean;
  /** The turn fails with this error after its calls, and its `answer` if it has one. */
  fails?: string;
}

/** What a session was opened with. */
export interface OpenedSession {
  how: "started" | "resumed";
  id: string | null;
  /** The names of its memory tools, as the provider got them. */
  memoryTools: string[];
  /** The names of its notebook tools, the same way. */
  notebookTools: string[];
  /** The standing instructions it was given. */
  instructions: string;
}

/** How the provider answers one kind of one-shot of memory upkeep. */
export interface ScriptedAnswer {
  /** No operations, or no labels, when absent. */
  answer?: string;
  /** What the provider says it used; Gemini never says. */
  usage?: { inputTokens: number; outputTokens: number };
  /** The generation fails instead. */
  fails?: boolean;
  /** Nothing is answered until `work` is called again without it. */
  hold?: boolean;
}

/** How the provider answers the one-shots of memory upkeep, from now on. */
export interface ScriptedWork extends ScriptedAnswer {
  /**
   * Those that ask for the labels of jobs, told by their first line. What is absent here is as for
   * the others, but the answer.
   */
  labels?: ScriptedAnswer;
}

/** A one-shot of memory upkeep as the provider got it. */
export interface WorkRequest {
  model: string | null;
  effort: string | null;
  system: string;
  prompt: string;
}

export interface ToolAnswer {
  text: string;
  success: boolean;
}

export interface MemoryProvider {
  provider: AgentProvider;
  /** The fake ACP agent behind Gemini or Grok, for what only an ACP agent does. */
  acp?: FakeAcpAgent;
  /** The fake runtime behind Claude, for what only Claude does. */
  claude?: ReturnType<typeof fakeClaudeRuntime>;
  model: AgentModelId;
  options: AgentServiceOptions;
  native: NativeTelling;
  /** The provider compacted the context in the middle of a turn; ACP is only seen to use less. */
  compaction(id: string): ScriptedTelling[];
  script(turn: ScriptedTurn): Promise<void>;
  /**
   * The text of every turn as Bastion composed it, in order. The text items of one turn are joined
   * with a line break: see `turnItems`.
   */
  turnTexts(): Promise<string[]>;
  /**
   * The texts Bastion gave in the middle of a turn, in order: what it steered Codex with, taken or
   * not, and what it answered Claude after a compaction. None on the other providers.
   */
  midTurnTexts(): Promise<string[]>;
  /** What each scripted call was answered, in order. */
  answers(): Promise<ToolAnswer[]>;
  sessions(): Promise<OpenedSession[]>;
  work(script: ScriptedWork): Promise<void>;
  /** The one-shots of memory upkeep so far. None is among the turns or the sessions above. */
  workRequests(): Promise<WorkRequest[]>;
  /** The stored sessions, on the fakes that give their tools through an adapter of their own. */
  stored?: StoredSessions;
}

export interface StoredSessions {
  /** Every date in them goes back by this much. ACP has no dates. */
  age(ms: number): Promise<void>;
  /** From now on a reading of one ends only once this settles. */
  hold(gate: Promise<void> | null): void;
  /** How many readings began, for the screen too. */
  reads(): number;
}

/** Read at each use: a test sets it before it starts, and a bench clears it. */
const storesTools = () => process.env.OPENBOT_FAKE_STORED_TOOLS === "1";

/**
 * How the model names the tools of this namespace in a session that was started without them. Codex
 * keeps the tools a session was started with, so there they are those of Bastion's MCP server.
 */
export function lateMemoryNamespace(
  provider: AgentProvider,
  namespace: string = BASTION_MEMORY_NAMESPACE,
): string {
  return provider === "codex" ? `mcp__${namespace}` : namespace;
}

export const MEMORY_PROVIDERS = ["codex", "claude", "copilot", "gemini"] as const;

const DEFAULT_ANSWER = "Ok.";

function stepFor(scripts: ScriptedTurn[], text: string): ScriptedTurn {
  return scripts.filter((script) => text.includes(script.when)).at(-1) ?? { when: "" };
}

const bridged = (call: ScriptedCall) =>
  `${call.namespace ?? BASTION_MEMORY_NAMESPACE}__${call.tool}`;

type ScriptedStep = NonNullable<ScriptedTurn["calls"]>[number];
const isTelling = (step: ScriptedStep): step is ScriptedTelling => "told" in step;
const isWait = (step: ScriptedStep): step is ScriptedWait => "steered" in step;

/** The tools of one of the namespaces of a thread/start or thread/resume request. */
function namespaceTools(params: unknown, name: string): string[] {
  const { dynamicTools = [] } = (params ?? {}) as {
    dynamicTools?: Array<{ name: string; tools?: Array<{ name: string }> }>;
  };
  return dynamicTools
    .filter((namespace) => namespace.name === name)
    .flatMap((namespace) => (namespace.tools ?? []).map((tool) => tool.name));
}

/** The memory and the notebook tools among the names a bridge gives: `bastion_memory__search`. */
function bridgedTools(
  names: string[],
  mark = "__",
): Pick<OpenedSession, "memoryTools" | "notebookTools"> {
  const [memoryTools, notebookTools] = [BASTION_MEMORY_NAMESPACE, BASTION_NOTEBOOK_NAMESPACE].map(
    (namespace) =>
      names
        .filter((name) => name.startsWith(namespace + mark))
        .map((name) => name.slice(namespace.length + mark.length)),
  ) as [string[], string[]];
  return { memoryTools, notebookTools };
}

const isWork = (system: unknown) => String(system ?? "").startsWith(MEMORY_WORK_MARKER);

/** Whether a one-shot of memory upkeep asks for the labels of jobs. */
export const asksForLabels = ({ system }: Pick<WorkRequest, "system">): boolean =>
  system.split("\n")[0] === `${MEMORY_WORK_MARKER} LABELS`;

/** What the script says for this one-shot. */
function answerTo(system: string, { labels, ...notes }: ScriptedWork): ScriptedAnswer {
  return asksForLabels({ system }) ? { ...notes, answer: '{"labels":[]}', ...labels } : notes;
}

/** The answer to a one-shot of memory upkeep, for a fake that runs in this process. */
async function workAnswer(
  script: () => ScriptedAnswer,
  tellUsage: (usage: NonNullable<ScriptedAnswer["usage"]>) => void = () => undefined,
  stopped: () => boolean = () => false,
): Promise<string> {
  while (script().hold && !stopped()) await new Promise((resolve) => setTimeout(resolve, 5));
  const { answer = '{"operations":[]}', usage, fails } = script();
  if (usage) tellUsage(usage);
  if (stopped() || fails) throw new Error("The scripted generation failed.");
  return answer;
}

function openedSession(request: { method?: unknown; params?: unknown }): OpenedSession {
  const params = request.params as { threadId?: string; developerInstructions?: string };
  return {
    how: request.method === "thread/start" ? "started" : "resumed",
    id: params.threadId ?? null,
    memoryTools: namespaceTools(params, BASTION_MEMORY_NAMESPACE),
    notebookTools: namespaceTools(params, BASTION_NOTEBOOK_NAMESPACE),
    instructions: params.developerInstructions ?? "",
  };
}

const opensSession = (request: { method?: unknown; params?: unknown }) =>
  (request.method === "thread/start" || request.method === "thread/resume") &&
  !isWork((request.params as { developerInstructions?: string }).developerInstructions);

function dynamicAnswer(result: unknown): ToolAnswer {
  const { contentItems = [], success } = result as {
    contentItems?: Array<{ text?: string }>;
    success?: boolean;
  };
  return {
    text: contentItems.map((item) => item.text ?? "").join("\n"),
    success: success !== false,
  };
}

/** Codex: the scripted App Server behind OPENBOT_CODEX_PATH (see ./codex-fake). */
async function codex(root: string): Promise<MemoryProvider> {
  const logPath = process.env.OPENBOT_FAKE_CODEX_LOG as string;
  const scriptPath = join(root, "codex-script.json");
  const scripts: ScriptedTurn[] = [];
  await writeFile(scriptPath, "[]");
  process.env.OPENBOT_FAKE_TURN_SCRIPT = scriptPath;
  // A Codex that upkeep can ask. One a test chose stays.
  process.env.OPENBOT_FAKE_CODEX_VERSION ??= "0.180.0";
  // Codex answers a request of upkeep in a turn of an ephemeral thread.
  const isWorkTurn = (text: string) =>
    text.startsWith("Now: ") && /\n<(?:entries|jobs)>\n/.test(text);
  return {
    provider: "codex",
    model: "gpt-5.6-luna",
    options: {},
    native: {
      shell: "shell",
      called: (id, command) => ({
        told: { method: "item/started", item: { type: "commandExecution", id, command } },
      }),
      returned: (id, command, output, failed = false) => ({
        told: {
          method: "item/completed",
          item: {
            type: "commandExecution",
            id,
            command,
            aggregatedOutput: output,
            status: failed ? "failed" : "completed",
          },
        },
      }),
    },
    compaction: (id) => [
      { told: { method: "item/completed", item: { type: "contextCompaction", id } } },
    ],
    async script(turn) {
      scripts.push(turn);
      const steps = scripts.map((script) => ({
        ...script,
        answer: script.answer ?? DEFAULT_ANSWER,
        calls: script.calls?.map((call) =>
          isTelling(call) || isWait(call) ? call : { namespace: BASTION_MEMORY_NAMESPACE, ...call },
        ),
      }));
      // Whole or not at all: another agent's turn may read the script at this moment.
      await writeFile(`${scriptPath}.next`, JSON.stringify(steps));
      await rename(`${scriptPath}.next`, scriptPath);
    },
    turnTexts: async () =>
      (await protocolMessages(logPath))
        .filter((message) => message.method === "turn/start")
        .map((message) => turnText(message.params))
        .filter((text) => !isWorkTurn(text)),
    midTurnTexts: async () =>
      (await protocolMessages(logPath))
        .filter((message) => message.method === "turn/steer")
        .map((message) => turnText(message.params)),
    work: async (script) => {
      const told = ({ usage, ...answer }: ScriptedAnswer) => ({
        ...answer,
        ...(usage
          ? { usage: { ...usage, totalTokens: usage.inputTokens + usage.outputTokens } }
          : {}),
      });
      const labels = script.labels && told(script.labels);
      await writeFile(`${scriptPath}.work.next`, JSON.stringify({ ...told(script), labels }));
      await rename(`${scriptPath}.work.next`, `${scriptPath}.work`);
    },
    workRequests: async () => {
      // Upkeep makes one request at a time: a turn belongs to the last thread it started. One it
      // started and then sent nothing on is no request.
      let system = "";
      return (await protocolMessages(logPath)).flatMap(({ method, params }) => {
        const { developerInstructions = "" } = (params ?? {}) as { developerInstructions?: string };
        if (method === "thread/start" && isWork(developerInstructions)) {
          system = developerInstructions;
        }
        if (method !== "turn/start" || !isWorkTurn(turnText(params))) return [];
        const { model = null, effort = null } = params as Partial<WorkRequest>;
        return [{ model, effort, system, prompt: turnText(params) }];
      });
    },
    answers: async () => {
      const lines = await readFile(`${scriptPath}.answers`, "utf8").catch(() => "");
      return lines
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as ToolAnswer);
    },
    sessions: async () => {
      const read = async <T>(path: string, none: T): Promise<T> =>
        readFile(path, "utf8").then(JSON.parse, () => none);
      const own = new Map(await read<Array<[string, string[]]>>(`${scriptPath}.tools`, []));
      const served = (await readFile(`${scriptPath}.tools.mcp`, "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as [string, string, string[]]);
      return (await protocolMessages(logPath)).filter(opensSession).map((request) => {
        const session = openedSession(request);
        if (session.how === "started") return session;
        // A resumed Codex session has the tools it was started with, whatever the request says,
        // and those of the MCP servers the request gives.
        const { config } = request.params as { config?: { mcp_servers?: Record<string, unknown> } };
        const listed = (namespace: string) =>
          config?.mcp_servers?.[namespace]
            ? (served.findLast(([id, name]) => id === session.id && name === namespace)?.[2] ?? [])
            : [];
        const started = bridgedTools(own.get(session.id ?? "") ?? [], "");
        return {
          ...session,
          memoryTools: [...started.memoryTools, ...listed(BASTION_MEMORY_NAMESPACE)],
          notebookTools: [...started.notebookTools, ...listed(BASTION_NOTEBOOK_NAMESPACE)],
        };
      });
    },
  };
}

/** The text items of a turn/start request, each on its own. */
function inputTexts(params: unknown): string[] {
  const { input = [] } = params as { input?: Array<{ type: string; text?: string }> };
  return input.filter((item) => item.type === "text").map((item) => item.text ?? "");
}

/**
 * The text items of every turn, in order: `turnTexts` before they are joined. Only Claude gets more
 * than one: its changed instructions are an item of their own, before the message.
 */
export async function turnItems(provider: MemoryProvider): Promise<string[][]> {
  if (!provider.claude) return (await provider.turnTexts()).map((text) => [text]);
  return provider.claude.requests
    .filter((request) => request.method === "turn/start")
    .map((request) => inputTexts(request.params));
}

/** Claude: the runtime of ./agent-service-fakes, one thread per session. */
function claude(root: string): MemoryProvider {
  const fake = fakeClaudeRuntime(root);
  const scripts: ScriptedTurn[] = [];
  const answers: ToolAnswer[] = [];
  const requests: WorkRequest[] = [];
  let work: ScriptedWork = {};
  fake.ownThreads = true;
  fake.onGenerate = ({ model, effort = null, system, prompt, signal, onUsage }) => {
    requests.push({ model, effort, system, prompt });
    return workAnswer(
      () => answerTo(system, work),
      onUsage,
      () => signal.aborted,
    );
  };
  fake.onTurn = async (turnId, params) => {
    const client = fake.client;
    const { threadId, clientUserMessageId } = params as Record<string, unknown>;
    // What the real CLI was seen to do with a session it does not have: the turn fails with this
    // sentence before any model call. The client goes on, for the other agents.
    const lost = fake.missing.has(String(threadId))
      ? `No conversation found with session ID: ${threadId}`
      : null;
    const step: ScriptedTurn = lost
      ? { when: "", fails: lost }
      : stepFor(scripts, turnText(params));
    // As the adapter (claude-client.ts, #readThread): the texts of one message come back as one,
    // with a blank line between.
    const content = [{ type: "text", text: inputTexts(params).join("\n\n") }];
    const items: unknown[] = [
      { type: "userMessage", id: `user-${turnId}`, clientId: clientUserMessageId, content },
    ];
    const turn = { id: turnId, threadId, status: "inProgress", items };
    fake.readTurns.push(turn);
    // As the adapter (claude-client.ts, #pushTurn): before anything else of the turn, also of one
    // whose session turns out to be gone.
    client?.emit("notification", {
      method: "turn/started",
      params: { threadId, turn: { id: turnId, status: "inProgress" } },
    });
    const given: string[] = [];
    for (const [index, call] of (step.calls ?? []).entries()) {
      if (
        isWait(call) ||
        ("unless" in call && given.some((text) => text.includes(call.unless ?? "")))
      ) {
        continue;
      }
      if (isTelling(call)) {
        const { type, trigger } = call.told as { type?: string; trigger?: string };
        if (type === "contextCompaction" && trigger === "auto") {
          // As the adapter: before its boundary is told, and the turn waits for the answer.
          const answer = (await client?.afterCompaction?.(String(threadId))) ?? null;
          answer?.given();
          const text = answer?.text ?? null;
          fake.afterCompactions.push(text);
          if (text) given.push(text);
        }
        const params = { threadId, turnId, item: call.told };
        client?.emit("notification", { method: "item/completed", params });
        continue;
      }
      const id = `script-${turnId}-${index}`;
      client?.emit("request", {
        id,
        method: "item/tool/call",
        params: {
          threadId,
          turnId,
          callId: `call-${index}`,
          namespace: call.namespace ?? BASTION_MEMORY_NAMESPACE,
          tool: call.tool,
          arguments: call.arguments,
        },
      });
      const answer = () => fake.responses.find((response) => response.id === id);
      const refusal = () => fake.refusals.find((refused) => refused.id === id);
      await waitFor(() => Boolean(answer() ?? refusal()));
      const answered = answer();
      answers.push(
        answered
          ? dynamicAnswer(answered.result)
          : { text: String((refusal()?.error as Error | undefined)?.message), success: false },
      );
    }
    if (step.exits) {
      client?.emit("exit", new Error("Claude Code exited."));
      return;
    }
    if (step.hold) {
      fake.onInterrupt = (interrupted) => {
        if (interrupted !== turnId) return;
        turn.status = "interrupted";
        client?.emit("notification", {
          method: "turn/completed",
          params: { threadId, turn: { id: turnId, status: "interrupted" } },
        });
      };
      return;
    }
    const item = {
      id: `${turnId}:assistant`,
      type: "agentMessage",
      text: step.answer ?? (step.fails ? "" : DEFAULT_ANSWER),
    };
    if (step.fails) {
      turn.status = "failed";
      for (const [method, more] of [
        ["item/completed", { turnId, item }],
        ["error", { turnId, message: step.fails }],
        ["turn/completed", { turn: { id: turnId, status: "failed" } }],
      ] as const) {
        client?.emit("notification", { method, params: { threadId, ...more } });
      }
      return;
    }
    turn.status = "completed";
    items.push(item);
    client?.emit("notification", { method: "item/completed", params: { threadId, turnId, item } });
    client?.emit("notification", {
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
  };
  return {
    provider: "claude",
    claude: fake,
    model: "claude-opus-5",
    options: { providers: { claude: fake.runtime } },
    native: {
      shell: "Bash",
      called: (id, command) => ({ told: nativeToolCall(id, "Bash", { command }) }),
      returned: (id, _command, output, failed = false) => ({
        told: nativeToolResult(id, "Bash", output, failed),
      }),
    },
    // As the adapter tells it: see claude-client.ts.
    compaction: (id) => [
      {
        told: {
          type: "contextCompaction",
          id,
          usedTokens: 195_591,
          postTokens: 3_428,
          trigger: "auto",
        },
      },
    ],
    script: async (turn) => {
      scripts.push(turn);
    },
    turnTexts: async () =>
      fake.requests
        .filter((request) => request.method === "turn/start")
        .map((request) => turnText(request.params)),
    midTurnTexts: async () => fake.afterCompactions.filter((text) => text !== null),
    answers: async () => answers,
    sessions: async () => fake.requests.filter(opensSession).map(openedSession),
    work: async (script) => {
      work = script;
    },
    workRequests: async () => requests,
  };
}

/** Copilot: the real adapter over the fake SDK. */
function copilot(root: string): MemoryProvider {
  const scripts: ScriptedTurn[] = [];
  const answers: ToolAnswer[] = [];
  const sent: string[] = [];
  const opened: OpenedSession[] = [];
  const requests: WorkRequest[] = [];
  let work: ScriptedWork = {};
  /** The events of each session, which outlive the runtime. */
  const histories = new Map<string, ReturnType<typeof copilotEvent>[]>();
  /** An event as the session keeps it: dated, where its dates are asked for. */
  const kept = (event: ReturnType<typeof copilotEvent>) =>
    storesTools() ? { ...event, timestamp: new Date().toISOString() } : event;
  let reads = 0;
  let readGate: Promise<void> | null = null;
  const fake = fakeCopilot(root, {
    configure: (sdk) => {
      const attend = async (
        how: OpenedSession["how"],
        id: string,
        config: Pick<SessionConfig, "tools" | "systemMessage">,
        open: () => ReturnType<typeof sdk.createSession>,
      ) => {
        const history = histories.get(id) ?? [];
        histories.set(id, history);
        opened.push({
          how,
          id,
          ...bridgedTools((config.tools ?? []).map((tool) => tool.name)),
          instructions: (config.systemMessage as { content?: string } | undefined)?.content ?? "",
        });
        const session = (await open()) as unknown as (typeof sdk.sessions)[number];
        session.getEvents = async () => {
          reads += 1;
          if (readGate) await readGate;
          return [...history];
        };
        const abort = session.abort.bind(session);
        session.abort = async () => {
          await abort();
          session.emit(copilotEvent("session.idle", { aborted: true }));
        };
        const send = session.send.bind(session);
        session.send = async (options) => {
          const messageId = await send(options);
          sent.push(options.prompt);
          history.push(
            kept(
              copilotEvent("user.message", {
                content: options.prompt,
                clientTurnId: options.clientTurnId,
              }),
            ),
          );
          setTimeout(() => void play(options.prompt), 5);
          return messageId;
        };
        const play = async (prompt: string) => {
          const step = stepFor(scripts, prompt);
          for (const [index, call] of (step.calls ?? []).entries()) {
            if (isWait(call)) continue;
            if (isTelling(call)) {
              const event = call.told as ReturnType<typeof copilotEvent>;
              if (storesTools()) history.push(kept(event));
              session.emit(event);
              continue;
            }
            const name = bridged(call);
            const tool = config.tools?.find((candidate) => candidate.name === name);
            const toolCallId = `call-${sent.length}-${index}`;
            if (storesTools()) {
              history.push(kept(copilotToolStart(toolCallId, name, call.arguments)));
            }
            const result = (await tool?.handler?.(call.arguments, {
              sessionId: id,
              toolCallId,
              toolName: name,
              arguments: call.arguments,
            })) as { textResultForLlm?: string; resultType?: string } | undefined;
            answers.push({
              text: result?.textResultForLlm ?? `no tool ${name}`,
              success: result?.resultType === "success",
            });
            if (storesTools()) {
              const content = result?.textResultForLlm ?? "";
              history.push(kept(copilotToolComplete(toolCallId, { content })));
            }
          }
          if (step.exits) return sdk.exit();
          if (step.hold) return;
          if (step.fails) {
            if (step.answer) {
              const messageId = `answer-${sent.length}`;
              session.emit(copilotEvent("assistant.message", { messageId, content: step.answer }));
            }
            session.emit(copilotEvent("session.error", { message: step.fails }));
            return;
          }
          const answer = copilotEvent("assistant.message", {
            messageId: `answer-${sent.length}`,
            content: step.answer ?? DEFAULT_ANSWER,
          });
          history.push(kept(answer));
          session.emit(answer);
          session.emit(copilotEvent("session.idle", {}));
        };
        return session;
      };
      const create = sdk.createSession.bind(sdk);
      const resume = sdk.resumeSession.bind(sdk);
      const attendWork = async (config: SessionConfig, system: string) => {
        const session = (await create(config)) as unknown as (typeof sdk.sessions)[number];
        const send = session.send.bind(session);
        session.send = async (options) => {
          const messageId = await send(options);
          const { model = null, reasoningEffort: effort = null } = config;
          requests.push({ model, effort, system, prompt: options.prompt });
          void workAnswer(
            () => answerTo(system, work),
            (usage) => session.emit(copilotEvent("assistant.usage", usage)),
            () => session.aborted > 0,
          ).then(
            (content) => {
              session.emit(copilotEvent("assistant.message", { messageId: "work", content }));
              session.emit(copilotEvent("session.idle", {}));
            },
            (error: Error) =>
              session.emit(copilotEvent("session.error", { message: error.message })),
          );
          return messageId;
        };
        return session;
      };
      sdk.createSession = (config) => {
        const { content } = (config.systemMessage ?? {}) as { content?: string };
        return isWork(content)
          ? attendWork(config, content ?? "")
          : attend("started", config.sessionId ?? "generated", config, () => create(config));
      };
      sdk.resumeSession = (id, config) => attend("resumed", id, config, () => resume(id, config));
    },
  });
  return {
    provider: "copilot",
    model: "copilot:auto",
    options: fake.options,
    native: {
      shell: "bash",
      called: (id, command) => ({ told: copilotToolStart(id, "bash", { command }) }),
      returned: (id, _command, output, failed = false) => ({
        told: copilotToolComplete(id, failed ? { error: output } : { content: output }),
      }),
    },
    compaction: () => [{ told: copilotCompaction() }],
    script: async (turn) => {
      scripts.push(turn);
    },
    turnTexts: async () => sent,
    midTurnTexts: async () => [],
    answers: async () => answers,
    sessions: async () => opened,
    work: async (script) => {
      work = script;
    },
    workRequests: async () => requests,
    stored: {
      age: async (ms) => {
        for (const history of histories.values()) {
          for (const event of history) {
            event.timestamp = new Date(Date.parse(event.timestamp) - ms).toISOString();
          }
        }
      },
      hold: (gate) => {
        readGate = gate;
      },
      reads: () => reads,
    },
  };
}

/** The block of standing instructions the ACP adapter puts before a session's first message. */
const ACP_INSTRUCTIONS = /^<bastion-instructions>\n([\s\S]*?)\n<\/bastion-instructions>\n\n/;

/**
 * How the agent names one of Bastion's tools: Gemini in the id of the call, Grok in its title. Both
 * are forms the adapter knows (`isOwnAcpToolCall`); no real session was seen.
 */
const acpOwnCall = (provider: "gemini" | "grok", name: string, count: number, rawInput: unknown) =>
  provider === "gemini"
    ? toolCallStarted(`mcp_bastion_${name}-1765700000000-${count}`, {
        title: JSON.stringify(rawInput),
        kind: "other",
        rawInput,
      })
    : toolCallStarted(`own-${count}`, { title: `bastion__${name}`, rawInput });

/**
 * Gemini or Grok over ACP: the real adapter over the fake agent. A session's tools and instructions are
 * known at its first message: the agent asks the bridge for the tools, and the instructions come
 * inside the message.
 */
function acp(root: string, provider: "gemini" | "grok"): MemoryProvider {
  const scripts: ScriptedTurn[] = [];
  const answers: ToolAnswer[] = [];
  const sent: string[] = [];
  const opened: OpenedSession[] = [];
  const requests: WorkRequest[] = [];
  let work: ScriptedWork = {};
  const fake = fakeAcp(root, {}, provider);
  const seen = new Set<string>();
  fake.agent.onPrompt = async (context) => {
    const instructions = ACP_INSTRUCTIONS.exec(context.text)?.[1];
    const text = context.text.replace(ACP_INSTRUCTIONS, "");
    if (instructions !== undefined && isWork(instructions)) {
      const model = fake.agent.sessions.get(context.sessionId)?.model ?? null;
      requests.push({ model, effort: null, system: instructions, prompt: text });
      const answer = await workAnswer(
        () => answerTo(instructions, work),
        undefined,
        () => context.signal.aborted,
      );
      await context.update(textChunk(answer));
      return "end_turn";
    }
    sent.push(text);
    const { tools } = (await context.listTools()) as { tools: Array<{ name: string }> };
    if (instructions !== undefined || !seen.has(context.sessionId)) {
      opened.push({
        how: seen.has(context.sessionId) ? "resumed" : "started",
        id: context.sessionId,
        ...bridgedTools(tools.map((tool) => tool.name)),
        instructions: instructions ?? "",
      });
      seen.add(context.sessionId);
    }
    const step = stepFor(scripts, text);
    for (const call of step.calls ?? []) {
      if (isWait(call)) continue;
      if (isTelling(call)) {
        await context.update(call.told as Parameters<typeof context.update>[0]);
        continue;
      }
      const told = acpOwnCall(provider, bridged(call), answers.length + 1, call.arguments);
      const toldId = (told as { toolCallId: string }).toolCallId;
      if (storesTools()) await context.update(told);
      try {
        const result = (await context.callTool(bridged(call), call.arguments)) as {
          content: Array<{ text?: string }>;
          isError?: boolean;
        };
        answers.push({
          text: result.content.map((item) => item.text ?? "").join("\n"),
          success: result.isError !== true,
        });
        if (storesTools()) {
          const content = result.content.map((item) => toolCallText(item.text ?? ""));
          await context.update(toolCallChanged(toldId, { status: "completed", content }));
        }
      } catch (error) {
        answers.push({ text: String(error), success: false });
      }
    }
    if (step.exits) {
      fake.agent.kill();
      return "cancelled";
    }
    if (step.hold) {
      await context.cancelled;
      return "cancelled";
    }
    if (step.fails) {
      if (step.answer) await context.update(textChunk(step.answer));
      throw new RequestError(-32603, step.fails);
    }
    await context.update(textChunk(step.answer ?? DEFAULT_ANSWER));
    return "end_turn";
  };
  return {
    provider,
    acp: fake.agent,
    model: provider === "grok" ? "grok:auto" : "gemini:auto",
    options: fake.options,
    native: {
      shell: "Shell",
      called: (id, command) => ({
        told: toolCallStarted(id, { title: "Shell", kind: "execute", rawInput: { command } }),
      }),
      returned: (id, _command, output, failed = false) => ({
        told: toolCallChanged(id, {
          status: failed ? "failed" : "completed",
          content: [toolCallText(output)],
        }),
      }),
    },
    compaction: () => [{ told: contextUse(50_000) }, { told: contextUse(9_000) }],
    script: async (turn) => {
      scripts.push(turn);
    },
    turnTexts: async () => sent,
    midTurnTexts: async () => [],
    answers: async () => answers,
    sessions: async () => opened,
    work: async (script) => {
      work = script;
    },
    workRequests: async () => requests,
    stored: {
      age: async () => undefined,
      hold: (gate) => {
        fake.agent.loadGate = gate;
      },
      reads: () => fake.agent.requests.filter(({ method }) => method === "session/load").length,
    },
  };
}

/**
 * A fake of this provider, on the test's temporary folder. Grok is not in MEMORY_PROVIDERS: it is
 * the ACP adapter of Gemini, with another profile.
 */
export async function memoryProvider(
  name: (typeof MEMORY_PROVIDERS)[number] | "grok",
  root: string,
): Promise<MemoryProvider> {
  if (name === "codex") return codex(root);
  if (name === "claude") return claude(root);
  return name === "copilot" ? copilot(root) : acp(root, name);
}

/** The conversation log of a profile as it is on disk. */
export async function conversationLogText(userData: string): Promise<string> {
  return readFile(join(userData, "conversation-log.json"), "utf8").catch(() => "");
}
