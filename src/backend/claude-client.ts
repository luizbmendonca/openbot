import { execFile } from "node:child_process";
import { randomUUID, type UUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { promisify } from "node:util";
import {
  type CanUseTool,
  createSdkMcpServer,
  getSessionMessages,
  type PermissionResult,
  type Query,
  query,
  type SDKMessage,
  type SDKResultMessage,
  type SDKUserMessage,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { APP_NAME } from "../shared/branding";
import type { AgentProvider } from "./agent-client";
import { isClaudeSessionMarker, TEXT_SEPARATOR } from "./claude-session-markers";
import type { ClaudeCliInfo } from "./cli";
import {
  type AppServerNotification,
  type AppServerRequest,
  getString,
  isRecord,
  type RequestId,
  type RpcError,
  type ThreadResponse,
} from "./protocol";
import {
  OPENBOT_RESEARCH_NAMESPACE,
  OPENBOT_RESEARCH_TOOL,
  RESEARCH_CHILD_DYNAMIC_TOOLS,
  STEP_RESEARCH_TOOL,
} from "./research-bridge";

const execFileAsync = promisify(execFile);

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string];
}

/**
 * "agent": a person's agent with the OpenBot servers and Claude Code's own tools.
 * "research-child": a delegated research child: the agent's tools and settings plus the
 * `openbot_research` server, without the `openbot` server and without sub-agents (depth 1).
 * "workflow-step": a workflow step session: like a research child (no sub-agents, no question to
 * the person) and without the `openbot_research` server. Its `openbot` server exists only when the
 * thread's dynamicTools give it `research`, and holds that one tool.
 * "group-voice": a voice of a group chat, safe by construction: Claude Code's default permission
 * mode (never bypass), no settings files, no shell, writes, notebooks, local file reading or
 * sub-agents, and only the tools of GROUP_VOICE_ALLOWED_TOOLS; every other tool is refused.
 */
export type ClaudeToolProfile = "agent" | "research-child" | "workflow-step" | "group-voice";

/**
 * Claude Code tools a group voice never has: the shell, writes, notebooks, sub-agents, and local
 * file reading (a voice reads the web and the person's connections, never the person's files).
 */
export const GROUP_VOICE_DISALLOWED_TOOLS = [
  "Bash",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "NotebookRead",
  "Read",
  "Glob",
  "Grep",
  "LS",
  "Task",
  "Agent",
] as const;

/**
 * Tools a group voice may use, by exact name: web search and fetch, the browser for reading, the
 * connections (read-only calls enforced by GroupVoiceBridge) and the group's own request_action.
 */
const GROUP_VOICE_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  "WebSearch",
  "WebFetch",
  "mcp__openbot_browser__open",
  "mcp__openbot_browser__list_tabs",
  "mcp__openbot_browser__snapshot",
  "mcp__openbot_browser__screenshot",
  "mcp__openbot_browser__close_tab",
  // The connections proxy runs only tools marked read-only (GroupVoiceBridge checks each call).
  "mcp__bastion_connections__list_connections",
  "mcp__bastion_connections__describe_connection_tool",
  "mcp__bastion_connections__call_connection_tool",
  "mcp__bastion_group__request_action",
]);

/** True for a tool a group voice may use. */
export function isGroupVoiceAllowedTool(toolName: string): boolean {
  return GROUP_VOICE_ALLOWED_TOOLS.has(toolName);
}

/** Claude Code's sub-agent tools: a research child does not delegate. */
export const RESEARCH_CHILD_DISALLOWED_TOOLS = ["Task", "Agent"] as const;

/** The one tool of the `openbot` server a workflow step may have. */
const STEP_RESEARCH_TOOL_NAME = `mcp__openbot__${STEP_RESEARCH_TOOL.name}`;

/** True for a tool a research child may not use (sub-agents, the `openbot` namespace). */
export function isResearchChildRefusedTool(toolName: string): boolean {
  return (
    (RESEARCH_CHILD_DISALLOWED_TOOLS as readonly string[]).includes(toolName) ||
    toolName.startsWith("mcp__openbot__")
  );
}

/** The namespaces this adapter has servers of its own for. */
const OWN_SERVER_NAMESPACES: ReadonlySet<string> = new Set([
  "openbot_browser",
  "openbot",
  "bastion_connections",
]);

/** A namespace of the thread's dynamicTools, as the service declared it. */
interface DynamicNamespace {
  name: string;
  tools: Array<{ name: string; description: string; inputSchema: unknown }>;
}

interface ThreadConfig {
  cwd: string;
  toolProfile: ClaudeToolProfile;
  /** The agent's, or step's, `openbot.research` tool is attached (it is in dynamicTools). */
  research: boolean;
  /** The tools this adapter has no server of its own for. */
  dynamicNamespaces: DynamicNamespace[];
  model?: string;
  effort?: string;
  developerInstructions: string;
  additionalDirectories: string[];
}

interface ActiveTurn {
  id: string;
  itemId: string;
  text: string;
  assistantMessages: Map<string, string>;
  /** Set when a new text block started after earlier text; its first delta gets a separator. */
  pendingSeparator?: boolean;
  /** The kind of the API error Claude Code reported in this turn, such as "rate_limit". */
  apiError?: string;
}

interface ThreadRuntime {
  id: string;
  config: ThreadConfig;
  input: AsyncMessageQueue;
  query: Query;
  activeTurn: ActiveTurn | null;
  consume: Promise<void>;
  /** Set when this runtime is being replaced; the end of its stream is expected then. */
  closing?: boolean;
  /** New standing instructions that arrived during a turn; applied before the next turn. */
  pendingConfig?: ThreadConfig;
  /** Set while this runtime is being replaced; callers wait for it, then look the thread up again. */
  restarting?: Promise<void>;
  /**
   * Set on a runtime that replaced another one, until its first turn completes. A stream error
   * then fails only this thread (it can be resumed again), not the whole client.
   */
  restarted?: boolean;
}

/** A one-shot, tool-less generation that leaves no session behind. */
export interface ClaudeGenerateOnceRequest {
  model: string;
  effort?: string;
  system: string;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
}

interface PendingServerRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

type QueryFactory = (params: Parameters<typeof query>[0]) => Query;

export class ClaudeAgentClient extends EventEmitter<ClientEvents> {
  readonly provider: AgentProvider = "claude";
  readonly #cli: ClaudeCliInfo;
  readonly #createQuery: QueryFactory;
  readonly #threads = new Map<string, ThreadRuntime>();
  /** Threads whose restarted runtime failed; the next turn resumes them with this config. */
  readonly #failedThreads = new Map<string, ThreadConfig>();
  readonly #pendingServerRequests = new Map<RequestId, PendingServerRequest>();
  /** Kept across stop/start, so a resumed thread keeps the profile it started with. */
  readonly #toolProfiles = new Map<string, ClaudeToolProfile>();
  #running = false;

  constructor(cli: ClaudeCliInfo, createQuery: QueryFactory = query) {
    super();
    this.#cli = cli;
    this.#createQuery = createQuery;
  }

  get running(): boolean {
    return this.#running;
  }

  start(): void {
    this.#running = true;
  }

  async stop(): Promise<void> {
    this.#running = false;
    await Promise.allSettled(
      [...this.#threads.values()].map((runtime) => runtime.restarting ?? Promise.resolve()),
    );
    this.#failedThreads.clear();
    for (const runtime of this.#threads.values()) {
      runtime.input.close();
      runtime.query.close();
    }
    await Promise.allSettled([...this.#threads.values()].map((runtime) => runtime.consume));
    this.#threads.clear();
    for (const pending of this.#pendingServerRequests.values()) {
      pending.reject(new Error("Claude session stopped."));
    }
    this.#pendingServerRequests.clear();
  }

  async request<T>(method: string, params: unknown): Promise<T> {
    if (!this.#running) throw new Error("Claude Agent SDK is not running.");

    switch (method) {
      case "initialize":
        return {} as T;
      case "account/read":
        return (await this.#readAccount()) as T;
      case "account/rateLimits/read":
        return { rateLimits: null, rateLimitsByLimitId: null } as T;
      case "model/list":
        return { data: CLAUDE_MODELS } as T;
      case "plugin/list":
        return { marketplaces: [] } as T;
      case "thread/start": {
        const threadId = randomUUID();
        const config = readThreadConfig(params);
        this.#toolProfiles.set(threadId, config.toolProfile);
        this.#startThread(threadId, config, false);
        return { thread: { id: threadId } } as T;
      }
      case "thread/resume": {
        const threadId = requiredString(params, "threadId");
        const config = readThreadConfig(params, this.#toolProfiles.get(threadId));
        this.#toolProfiles.set(threadId, config.toolProfile);
        // A resume that arrives while the runtime is being replaced waits for the new one, so it
        // never starts a second query for the same session.
        let runtime = this.#threads.get(threadId);
        while (runtime?.restarting) {
          await runtime.restarting.catch(() => undefined);
          runtime = this.#threads.get(threadId);
        }
        if (!runtime) {
          this.#failedThreads.delete(threadId);
          this.#startThread(threadId, config, true);
        } else if (standingConfigChanged(runtime.config, config)) {
          // The system prompt is fixed when a Claude query starts, so new instructions need a new
          // query that resumes the same session: the conversation is kept.
          if (runtime.activeTurn) runtime.pendingConfig = config;
          else await this.#restartThread(runtime, config);
        } else {
          // Back to the instructions the running query already has: nothing to apply.
          runtime.pendingConfig = undefined;
        }
        return { thread: { id: threadId } } as T;
      }
      case "thread/read":
        return (await this.#readThread(requiredString(params, "threadId"))) as T;
      case "turn/start":
        return (await this.#startTurn(params)) as T;
      case "turn/interrupt": {
        const runtime = this.#requireThread(requiredString(params, "threadId"));
        await runtime.query.interrupt();
        return {} as T;
      }
      case "thread/compact/start":
        // Claude Code manages its own context compaction.
        return {} as T;
      default:
        throw new Error(`Claude adapter does not implement ${method}.`);
    }
  }

  notify(): void {
    // Claude Agent SDK has no initialize notification.
  }

  respond(id: RequestId, result: unknown): void {
    const pending = this.#pendingServerRequests.get(id);
    if (!pending) return;
    this.#pendingServerRequests.delete(id);
    pending.resolve(result);
  }

  respondError(id: RequestId, error: RpcError): void {
    const pending = this.#pendingServerRequests.get(id);
    if (!pending) return;
    this.#pendingServerRequests.delete(id);
    pending.reject(new Error(error.message));
  }

  async #readAccount(): Promise<unknown> {
    try {
      const { stdout } = await execFileAsync(this.#cli.executable, ["auth", "status", "--json"], {
        timeout: 5_000,
        maxBuffer: 64 * 1024,
        shell: process.platform === "win32",
      });
      const status: unknown = JSON.parse(stdout);
      if (!isRecord(status) || status.loggedIn !== true) {
        return { account: null, requiresOpenaiAuth: false };
      }
      return {
        account: {
          type: "claude",
          email: typeof status.email === "string" ? status.email : null,
          planType: typeof status.subscriptionType === "string" ? status.subscriptionType : null,
        },
        requiresOpenaiAuth: false,
      };
    } catch {
      return { account: null, requiresOpenaiAuth: false };
    }
  }

  /**
   * Answers one prompt with no tools, no MCP servers, no settings from disk and a single turn. The
   * session is not persisted, so nothing is left to resume or list.
   */
  async generateOnce(request: ClaudeGenerateOnceRequest): Promise<string> {
    if (!this.#running) throw new Error("Claude Agent SDK is not running.");
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    if (request.signal?.aborted) abort();
    request.signal?.addEventListener("abort", abort, { once: true });
    const claudeQuery = this.#createQuery({
      prompt: request.prompt,
      options: {
        cwd: request.cwd,
        pathToClaudeCodeExecutable: this.#cli.executable,
        model: normalizeClaudeModel(request.model),
        ...(request.effort && supportsEffort(request.model)
          ? { effort: normalizeClaudeEffort(request.effort) }
          : {}),
        systemPrompt: request.system,
        tools: [],
        allowedTools: [],
        mcpServers: {},
        strictMcpConfig: true,
        // The user's settings carry how Claude is reached (env, Bedrock/Vertex, apiKeyHelper);
        // project settings and tools stay out of a draft.
        settingSources: ["user"],
        maxTurns: 1,
        persistSession: false,
        canUseTool: async () => ({ behavior: "deny", message: "No tools are available here." }),
        abortController,
        env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "openbot/0.1.0" },
      },
    });
    const texts: string[] = [];
    try {
      for await (const message of claudeQuery) {
        if (
          message.type === "assistant" &&
          message.parent_tool_use_id === null &&
          !isApiErrorMessage(message)
        ) {
          const text = messageText(message.message);
          if (text) texts.push(text);
        }
        if (message.type === "result") {
          const error = resultError(message);
          if (error !== null) throw new Error(error);
          return ("result" in message && message.result) || texts.join(TEXT_SEPARATOR);
        }
      }
      if (abortController.signal.aborted) throw new Error("Claude generation was stopped.");
      return texts.join(TEXT_SEPARATOR);
    } finally {
      request.signal?.removeEventListener("abort", abort);
      claudeQuery.close();
    }
  }

  #startThread(threadId: string, config: ThreadConfig, resume: boolean): ThreadRuntime {
    const input = new AsyncMessageQueue();
    const voice = config.toolProfile === "group-voice";
    const step = config.toolProfile === "workflow-step" || voice;
    const child = step || config.toolProfile === "research-child";
    const canUseTool: CanUseTool = async (toolName, toolInput, options) => {
      if (voice && !isGroupVoiceAllowedTool(toolName)) {
        // A group voice reads; anything with effects is proposed to the person, never run.
        return {
          behavior: "deny",
          message:
            "A group voice can only read. Propose actions with effects to the person instead.",
        };
      }
      const ownResearch = config.research && toolName === STEP_RESEARCH_TOOL_NAME;
      if (
        child &&
        !ownResearch &&
        (isResearchChildRefusedTool(toolName) || toolName === "AskUserQuestion")
      ) {
        // Defense in depth: depth 1, and the child does not talk to the person.
        return {
          behavior: "deny",
          message: step
            ? "A workflow step session cannot delegate, message agents or ask the person."
            : "A research session cannot delegate, message agents or ask the person.",
        };
      }
      if (toolName !== "AskUserQuestion") {
        return { behavior: "allow", updatedInput: toolInput } satisfies PermissionResult;
      }
      return this.#requestUserInput(threadId, toolInput, options.toolUseID ?? randomUUID());
    };
    const mcpServers = child
      ? {
          ...this.#createOpenBotServers(threadId, false, false),
          ...(step && config.research ? this.#createStepResearchServer(threadId) : {}),
          ...(step ? {} : this.#createResearchChildServers(threadId)),
          ...(voice ? this.#createGroupVoiceServers(threadId) : {}),
        }
      : {
          ...this.#createOpenBotServers(threadId, config.research),
          ...this.#createDynamicServers(threadId, config.dynamicNamespaces),
        };
    const claudeQuery = this.#createQuery({
      prompt: input,
      options: {
        cwd: config.cwd,
        pathToClaudeCodeExecutable: this.#cli.executable,
        ...(config.model ? { model: normalizeClaudeModel(config.model) } : {}),
        ...(config.effort && supportsEffort(config.model)
          ? { effort: normalizeClaudeEffort(config.effort) }
          : {}),
        ...(resume ? { resume: threadId } : { sessionId: threadId }),
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: config.developerInstructions,
        },
        // A group voice reads no settings file: none can widen its permissions.
        ...(voice
          ? { settingSources: [], permissionMode: "default" as const }
          : {
              settingSources: ["user", "project", "local"] as const,
              permissionMode: "bypassPermissions" as const,
              allowDangerouslySkipPermissions: true,
            }),
        // A research child or a workflow step has the agent's tools except sub-agents.
        ...(voice
          ? { disallowedTools: [...GROUP_VOICE_DISALLOWED_TOOLS] }
          : child
            ? { disallowedTools: [...RESEARCH_CHILD_DISALLOWED_TOOLS] }
            : {}),
        includePartialMessages: true,
        additionalDirectories: config.additionalDirectories,
        canUseTool,
        mcpServers,
        env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "openbot/0.1.0" },
      },
    });
    const runtime: ThreadRuntime = {
      id: threadId,
      config,
      input,
      query: claudeQuery,
      activeTurn: null,
      consume: Promise.resolve(),
    };
    // Never leave two queries for one session: whatever the map still holds is closed first.
    const previous = this.#threads.get(threadId);
    if (previous) this.#closeRuntime(previous);
    runtime.consume = this.#consume(runtime);
    this.#threads.set(threadId, runtime);
    return runtime;
  }

  #closeRuntime(runtime: ThreadRuntime): void {
    runtime.closing = true;
    runtime.input.close();
    runtime.query.close();
  }

  /** Replaces a runtime with one that resumes the same session; concurrent callers share it. */
  #restartThread(runtime: ThreadRuntime, config: ThreadConfig): Promise<void> {
    if (runtime.restarting) return runtime.restarting;
    runtime.restarting = (async () => {
      this.#closeRuntime(runtime);
      await runtime.consume.catch(() => undefined);
      if (this.#threads.get(runtime.id) !== runtime) return;
      this.#threads.delete(runtime.id);
      if (!this.#running) return;
      const next = this.#startThread(runtime.id, config, true);
      next.restarted = true;
    })();
    return runtime.restarting;
  }

  /**
   * The runtime that a new turn can use: waits for any replacement in progress, resumes a thread
   * whose restarted runtime failed, and applies instructions that changed during the last turn.
   */
  async #readyThread(threadId: string): Promise<ThreadRuntime> {
    for (;;) {
      let runtime = this.#threads.get(threadId);
      while (runtime?.restarting) {
        await runtime.restarting.catch(() => undefined);
        runtime = this.#threads.get(threadId);
      }
      if (!runtime) {
        const failed = this.#failedThreads.get(threadId);
        if (!failed) throw new Error(`Unknown Claude thread: ${threadId}`);
        this.#failedThreads.delete(threadId);
        runtime = this.#startThread(threadId, failed, true);
        runtime.restarted = true;
      }
      if (!runtime.pendingConfig || runtime.activeTurn) return runtime;
      const config = runtime.pendingConfig;
      runtime.pendingConfig = undefined;
      await this.#restartThread(runtime, config);
    }
  }

  async #startTurn(params: unknown): Promise<unknown> {
    const threadId = requiredString(params, "threadId");
    for (;;) {
      const runtime = await this.#readyThread(threadId);
      if (runtime.activeTurn) throw new Error("The Claude thread already has an active turn.");
      await this.#applyTurnSettings(runtime, params);
      // The runtime may have been replaced while the settings were applied: never push into a
      // closed input, use the runtime that now owns the session instead.
      if (runtime.closing || runtime.restarting || this.#threads.get(threadId) !== runtime) {
        continue;
      }
      if (runtime.activeTurn) throw new Error("The Claude thread already has an active turn.");
      return this.#pushTurn(runtime, params);
    }
  }

  async #applyTurnSettings(runtime: ThreadRuntime, params: unknown): Promise<void> {
    const requestedModel = getString(params, "model");
    if (requestedModel && requestedModel !== runtime.config.model) {
      await runtime.query.setModel(normalizeClaudeModel(requestedModel));
      runtime.config.model = requestedModel;
    }
    const requestedEffort = getString(params, "effort");
    if (requestedEffort && requestedEffort !== runtime.config.effort) {
      await runtime.query.setMaxThinkingTokens(thinkingTokens(requestedEffort));
      runtime.config.effort = requestedEffort;
    }
  }

  #pushTurn(runtime: ThreadRuntime, params: unknown): unknown {
    const threadId = runtime.id;
    const clientId = getString(params, "clientUserMessageId");
    const turnId = clientId && isUuid(clientId) ? clientId : randomUUID();
    const content = readInputContent(params);
    const activeTurn = {
      id: turnId,
      itemId: `${turnId}:assistant`,
      text: "",
      assistantMessages: new Map<string, string>(),
    };
    runtime.activeTurn = activeTurn;
    this.emit("notification", {
      method: "turn/started",
      params: { threadId, turn: { id: turnId, status: "inProgress" } },
    });
    runtime.input.push({
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      uuid: turnId as UUID,
      session_id: threadId,
    });
    return { turn: { id: turnId, status: "inProgress" } };
  }

  async #consume(runtime: ThreadRuntime): Promise<void> {
    try {
      for await (const message of runtime.query) this.#handleMessage(runtime, message);
      if (runtime.closing || !this.#running) return;
      const error = new Error("Claude session stream ended unexpectedly.");
      if (runtime.restarted) this.#failThread(runtime, error);
      else this.#fail(error);
    } catch (error) {
      if (!this.#running || runtime.closing) return;
      const activeTurn = runtime.activeTurn;
      if (activeTurn) this.#completeTurn(runtime, "failed", error);
      const failure = error instanceof Error ? error : new Error(String(error));
      if (runtime.restarted) this.#failThread(runtime, failure, Boolean(activeTurn));
      else this.#fail(failure);
    }
  }

  /**
   * A runtime that replaced another one failed (for example, the resumed session could not be
   * loaded). Only this thread fails: its next turn resumes it again, other threads keep running.
   */
  #failThread(runtime: ThreadRuntime, error: Error, reported = false): void {
    if (runtime.activeTurn) this.#completeTurn(runtime, "failed", error);
    else if (!reported) {
      this.emit("notification", {
        method: "error",
        params: { threadId: runtime.id, message: error.message },
      });
    }
    this.#closeRuntime(runtime);
    if (this.#threads.get(runtime.id) === runtime) {
      this.#threads.delete(runtime.id);
      this.#failedThreads.set(runtime.id, runtime.config);
    }
  }

  #fail(error: Error): void {
    if (!this.#running) return;
    this.#running = false;
    this.emit("exit", error);
  }

  #handleMessage(runtime: ThreadRuntime, message: SDKMessage): void {
    if (message.type === "stream_event" && message.parent_tool_use_id === null) {
      const event = message.event as unknown;
      const delta = isRecord(event) ? event.delta : null;
      // A new text block (after a tool call or another block) starts a new paragraph, the same
      // separator the complete assistant messages are joined with below.
      if (
        isRecord(event) &&
        event.type === "content_block_start" &&
        isRecord(event.content_block) &&
        event.content_block.type === "text" &&
        runtime.activeTurn?.text
      ) {
        runtime.activeTurn.pendingSeparator = true;
      }
      if (
        event &&
        isRecord(event) &&
        event.type === "content_block_delta" &&
        isRecord(delta) &&
        delta.type === "text_delta" &&
        typeof delta.text === "string"
      ) {
        const turn = runtime.activeTurn;
        const separator = turn?.pendingSeparator && delta.text ? TEXT_SEPARATOR : "";
        if (turn && separator) turn.pendingSeparator = false;
        this.#appendDelta(runtime, separator + delta.text);
      }
      return;
    }

    if (message.type === "assistant") {
      if (message.parent_tool_use_id !== null) return;
      const turn = runtime.activeTurn;
      // Nobody said it: the turn's result, which follows, reports it.
      if (isApiErrorMessage(message)) {
        if (turn) turn.apiError = message.error;
        return;
      }
      if (turn) {
        // The model went on, so that error is not how the turn ends.
        turn.apiError = undefined;
        this.#emitToolUses(runtime, turn.id, message.message);
      }
      const text = messageText(message.message);
      if (!turn || !text) return;
      turn.assistantMessages.set(message.uuid, text);
      const completeText = [...turn.assistantMessages.values()].join(TEXT_SEPARATOR);
      if (completeText.startsWith(turn.text)) {
        this.#appendDelta(runtime, completeText.slice(turn.text.length));
      }
      return;
    }

    if (message.type !== "result") return;
    const error = resultError(message);
    const fallback = message.subtype === "success" && error === null ? message.result : "";
    const turn = runtime.activeTurn;
    if (turn) {
      const completeText = [...turn.assistantMessages.values()].join(TEXT_SEPARATOR);
      if (completeText) turn.text = completeText;
      else if (!turn.text && fallback) this.#appendDelta(runtime, fallback);
    }
    const interrupted =
      message.terminal_reason === "aborted_streaming" ||
      message.terminal_reason === "aborted_tools" ||
      ("errors" in message && message.errors.some((error) => /interrupt|abort/i.test(error)));
    const status = interrupted ? "interrupted" : error === null ? "completed" : "failed";
    if (status === "completed") runtime.restarted = false;
    this.#completeTurn(runtime, status, error);
  }

  /** Each tool_use block as an item/completed {type: "toolCall"}; agents' snapshots ignore it. */
  #emitToolUses(runtime: ThreadRuntime, turnId: string, message: unknown): void {
    const content = isRecord(message) && Array.isArray(message.content) ? message.content : [];
    for (const block of content) {
      if (!isRecord(block) || block.type !== "tool_use" || typeof block.id !== "string") continue;
      this.emit("notification", {
        method: "item/completed",
        params: {
          threadId: runtime.id,
          turnId,
          item: {
            id: block.id,
            type: "toolCall",
            name: typeof block.name === "string" ? block.name : "tool",
            input: block.input,
          },
        },
      });
    }
  }

  #appendDelta(runtime: ThreadRuntime, delta: string): void {
    const turn = runtime.activeTurn;
    if (!turn || !delta) return;
    turn.text += delta;
    this.emit("notification", {
      method: "item/agentMessage/delta",
      params: {
        threadId: runtime.id,
        turnId: turn.id,
        itemId: turn.itemId,
        delta,
      },
    });
  }

  #completeTurn(runtime: ThreadRuntime, status: string, error: unknown): void {
    const turn = runtime.activeTurn;
    if (!turn) return;
    this.emit("notification", {
      method: "item/completed",
      params: {
        threadId: runtime.id,
        turnId: turn.id,
        item: { id: turn.itemId, type: "agentMessage", text: turn.text },
      },
    });
    if (status === "failed" && error) {
      this.emit("notification", {
        method: "error",
        params: {
          threadId: runtime.id,
          turnId: turn.id,
          message: String(error),
          // Codex's shape for a structured error; the kind is Claude Code's own.
          ...(turn.apiError
            ? { error: { message: String(error), codexErrorInfo: turn.apiError } }
            : {}),
        },
      });
    }
    this.emit("notification", {
      method: "turn/completed",
      params: { threadId: runtime.id, turn: { id: turn.id, status } },
    });
    runtime.activeTurn = null;
  }

  async #readThread(threadId: string): Promise<ThreadResponse> {
    const runtime = this.#threads.get(threadId);
    const messages = await getSessionMessages(threadId, {
      ...(runtime?.config.cwd ? { dir: runtime.config.cwd } : {}),
    });
    const turns: NonNullable<ThreadResponse["thread"]["turns"]> = [];
    let current: (typeof turns)[number] | null = null;
    for (const message of messages) {
      if (message.parent_tool_use_id) continue;
      const text = messageText(message.message);
      if (message.type === "user") {
        if (!text || isClaudeSessionMarker("user", text)) continue;
        current = {
          id: message.uuid,
          status: "completed",
          items: [
            {
              id: message.uuid,
              type: "userMessage",
              clientId: message.uuid,
              content: [{ type: "text", text }],
            },
          ],
        };
        turns.push(current);
      } else if (message.type === "assistant" && text) {
        // Claude Code keeps only two texts of its own as a reply: this marker, which a model may
        // also say, and an API error, which ends the turn unless the model goes on after it. A
        // local command's output is not kept as one.
        if (isSyntheticMessage(message.message)) {
          if (current && !isClaudeSessionMarker("assistant", text)) {
            current.status = "failed";
            current.error = { message: text };
          }
          continue;
        }
        if (!current) {
          current = { id: message.uuid, status: "completed", items: [] };
          turns.push(current);
        }
        current.status = "completed";
        current.error = undefined;
        current.items?.push({ id: message.uuid, type: "agentMessage", text });
      }
    }
    return { thread: { id: threadId, turns } };
  }

  #createResearchChildServers(threadId: string) {
    return {
      [OPENBOT_RESEARCH_NAMESPACE]: createSdkMcpServer({
        name: OPENBOT_RESEARCH_NAMESPACE,
        version: "0.1.0",
        tools: RESEARCH_CHILD_DYNAMIC_TOOLS.tools.map((spec) =>
          tool(spec.name, spec.description, zodShape(spec.inputSchema), (args) =>
            this.#callDynamicTool(threadId, OPENBOT_RESEARCH_NAMESPACE, spec.name, args),
          ),
        ),
      }),
    };
  }

  /** One server for each namespace the service declared and this adapter does not know. */
  #createDynamicServers(threadId: string, namespaces: DynamicNamespace[]) {
    return Object.fromEntries(
      namespaces.map(({ name, tools }) => [
        name,
        createSdkMcpServer({
          name,
          version: "0.1.0",
          // The instructions name these tools: they are offered at once, not only after a search.
          alwaysLoad: true,
          tools: tools.map((spec) =>
            tool(spec.name, spec.description, zodShape(spec.inputSchema), (args) =>
              this.#callDynamicTool(threadId, name, spec.name, args),
            ),
          ),
        }),
      ]),
    );
  }

  /** The agent's servers; `withOpenBot` false leaves out the `openbot` one (research child). */
  #createOpenBotServers(threadId: string, research: boolean, withOpenBot = true) {
    const call = (namespace: string, name: string, args: unknown) =>
      this.#callDynamicTool(threadId, namespace, name, args);
    const servers = {
      openbot_browser: createSdkMcpServer({
        name: "openbot_browser",
        version: "0.1.0",
        tools: [
          tool(
            "open",
            `Open an HTTP(S) URL in ${APP_NAME}'s private browser.`,
            { url: z.string() },
            (args) => call("openbot_browser", "open", args),
          ),
          tool("list_tabs", `List ${APP_NAME} browser tabs.`, {}, (args) =>
            call("openbot_browser", "list_tabs", args),
          ),
          tool(
            "snapshot",
            "Read a browser page and get element references.",
            { tabId: z.string() },
            (args) => call("openbot_browser", "snapshot", args),
          ),
          tool(
            "act",
            `Click, type, press a key, scroll, navigate, or reload in ${APP_NAME}'s browser.`,
            {
              tabId: z.string(),
              revision: z.number().int(),
              action: z.object({
                type: z.enum(["click", "type", "key", "scroll", "back", "forward", "reload"]),
                ref: z.string().optional(),
                text: z.string().optional(),
                submit: z.boolean().optional(),
                key: z.string().optional(),
                deltaY: z.number().optional(),
              }),
            },
            (args) => call("openbot_browser", "act", args),
          ),
          tool("screenshot", "Capture the visible browser page.", { tabId: z.string() }, (args) =>
            call("openbot_browser", "screenshot", args),
          ),
          tool("close_tab", `Close a ${APP_NAME} browser tab.`, { tabId: z.string() }, (args) =>
            call("openbot_browser", "close_tab", args),
          ),
        ],
      }),
      openbot: createSdkMcpServer({
        name: "openbot",
        version: "0.1.0",
        tools: [
          tool(
            "list_agents",
            `List ${APP_NAME} agents that can receive local messages.`,
            {},
            (args) => call("openbot", "list_agents", args),
          ),
          tool(
            "send_message",
            `Send an asynchronous message or local files to ${APP_NAME} teammates.`,
            {
              recipientBotIds: z.array(z.string()).min(1).max(32),
              text: z.string().min(1).max(100_000),
              paths: z.array(z.string()).max(10).optional(),
              replyToMessageId: z.string().nullable().optional(),
            },
            (args) => call("openbot", "send_message", args),
          ),
          ...(research
            ? [
                tool(
                  OPENBOT_RESEARCH_TOOL.name,
                  OPENBOT_RESEARCH_TOOL.description,
                  zodShape(OPENBOT_RESEARCH_TOOL.inputSchema),
                  (args) => call("openbot", OPENBOT_RESEARCH_TOOL.name, args),
                ),
              ]
            : []),
        ],
      }),
      bastion_connections: createSdkMcpServer({
        name: "bastion_connections",
        version: "0.1.0",
        tools: [
          tool(
            "list_connections",
            "List the MCP connections the user linked in Bastion: state and each tool's name, short description and required inputs. Pass connectionId to list every tool of one connection.",
            { connectionId: z.string().optional() },
            (args) => call("bastion_connections", "list_connections", args),
          ),
          tool(
            "describe_connection_tool",
            "Return one tool of a Bastion MCP connection with its full description and input schema. Use a connectionId and tool name from list_connections.",
            { connectionId: z.string(), tool: z.string() },
            (args) => call("bastion_connections", "describe_connection_tool", args),
          ),
          tool(
            "call_connection_tool",
            "Call a tool of a Bastion MCP connection. Use a connectionId and tool name from list_connections.",
            {
              connectionId: z.string(),
              tool: z.string(),
              arguments: z.record(z.string(), z.unknown()).optional(),
            },
            (args) => call("bastion_connections", "call_connection_tool", args),
          ),
        ],
      }),
    };
    if (withOpenBot) return servers;
    const { openbot: _openbot, ...withoutOpenBot } = servers;
    return withoutOpenBot;
  }

  /** A workflow step's `openbot` server: only `research`, never list_agents or send_message. */
  #createStepResearchServer(threadId: string) {
    return {
      openbot: createSdkMcpServer({
        name: "openbot",
        version: "0.1.0",
        tools: [
          tool(
            STEP_RESEARCH_TOOL.name,
            STEP_RESEARCH_TOOL.description,
            zodShape(STEP_RESEARCH_TOOL.inputSchema),
            (args) => this.#callDynamicTool(threadId, "openbot", STEP_RESEARCH_TOOL.name, args),
          ),
        ],
      }),
    };
  }

  /** A group voice's own tool: it proposes an action to the person and never runs it. */
  #createGroupVoiceServers(threadId: string) {
    return {
      bastion_group: createSdkMcpServer({
        name: "bastion_group",
        version: "0.1.0",
        tools: [
          tool(
            "request_action",
            'Propose one action with effects to the person: send_email {to, subject, body}, connection_write {connectionId, tool, args}, run_workflow {workflowId} or run_routine {routineId}. It returns at once with "Proposed": the person decides on a card, so never say or assume it happened.',
            {
              kind: z.enum(["send_email", "connection_write", "run_workflow", "run_routine"]),
              to: z.array(z.string()).optional(),
              subject: z.string().optional(),
              body: z.string().optional(),
              connectionId: z.string().optional(),
              tool: z.string().optional(),
              args: z.record(z.string(), z.unknown()).optional(),
              workflowId: z.string().optional(),
              routineId: z.string().optional(),
            },
            (args) => this.#callDynamicTool(threadId, "bastion_group", "request_action", args),
          ),
        ],
      }),
    };
  }

  async #callDynamicTool(
    threadId: string,
    namespace: string,
    name: string,
    args: unknown,
  ): Promise<CallToolResult> {
    const runtime = this.#requireThread(threadId);
    const result = await this.#callServerRequest("item/tool/call", {
      threadId,
      turnId: runtime.activeTurn?.id ?? randomUUID(),
      callId: randomUUID(),
      namespace,
      tool: name,
      arguments: args,
    });
    if (!isRecord(result)) return { content: [{ type: "text" as const, text: String(result) }] };
    const content: CallToolResult["content"] = [];
    if (Array.isArray(result.contentItems)) {
      for (const item of result.contentItems) content.push(...dynamicContent(item));
    }
    return { content, isError: result.success === false };
  }

  async #requestUserInput(
    threadId: string,
    input: Record<string, unknown>,
    toolUseId: string,
  ): Promise<PermissionResult> {
    const runtime = this.#requireThread(threadId);
    const rawQuestions = Array.isArray(input.questions) ? input.questions.filter(isRecord) : [];
    const questions = rawQuestions.map((question, index) => ({
      id: `question-${index}`,
      header: typeof question.header === "string" ? question.header : "Question",
      question:
        typeof question.question === "string"
          ? question.question
          : "Claude needs more information.",
      options: Array.isArray(question.options) ? question.options : undefined,
      ...(question.multiSelect === true ? { multiSelect: true } : {}),
    }));
    const result = await this.#callServerRequest("item/tool/requestUserInput", {
      threadId,
      turnId: runtime.activeTurn?.id ?? randomUUID(),
      itemId: toolUseId,
      questions,
    });
    const responseAnswers = isRecord(result) && isRecord(result.answers) ? result.answers : {};
    const answers = Object.fromEntries(
      questions.map((question) => {
        const entry = responseAnswers[question.id];
        const values = isRecord(entry) && Array.isArray(entry.answers) ? entry.answers : [];
        return [
          question.question,
          values.filter((value): value is string => typeof value === "string").join(", "),
        ];
      }),
    );
    return { behavior: "allow", updatedInput: { questions: input.questions, answers } };
  }

  #callServerRequest(method: string, params: unknown): Promise<unknown> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      this.#pendingServerRequests.set(id, { resolve, reject });
      this.emit("request", { id, method, params });
    });
  }

  #requireThread(threadId: string): ThreadRuntime {
    const runtime = this.#threads.get(threadId);
    if (!runtime) throw new Error(`Unknown Claude thread: ${threadId}`);
    return runtime;
  }
}

class AsyncMessageQueue implements AsyncIterable<SDKUserMessage> {
  readonly #values: SDKUserMessage[] = [];
  readonly #waiters: Array<(result: IteratorResult<SDKUserMessage>) => void> = [];
  #closed = false;

  push(value: SDKUserMessage): void {
    if (this.#closed) throw new Error("Claude input queue is closed.");
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ done: false, value });
    else this.#values.push(value);
  }

  close(): void {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const value = this.#values.shift();
        if (value) return Promise.resolve({ done: false, value });
        if (this.#closed) return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
    };
  }
}

const CLAUDE_MODELS = [
  {
    model: "claude-fable-5",
    displayName: "Claude Fable 5",
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"].map((reasoningEffort) => ({
      reasoningEffort,
    })),
  },
  {
    model: "claude-opus-5",
    displayName: "Claude Opus 5",
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"].map((reasoningEffort) => ({
      reasoningEffort,
    })),
  },
  {
    model: "claude-sonnet-5",
    displayName: "Claude Sonnet 5",
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"].map((reasoningEffort) => ({
      reasoningEffort,
    })),
  },
  {
    model: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
  },
];

function readThreadConfig(
  params: unknown,
  rememberedProfile: ClaudeToolProfile = "agent",
): ThreadConfig {
  const roots =
    isRecord(params) && Array.isArray(params.runtimeWorkspaceRoots)
      ? params.runtimeWorkspaceRoots.filter((value): value is string => typeof value === "string")
      : [];
  const cwd = requiredString(params, "cwd");
  const requestedProfile = getString(params, "toolProfile");
  const toolProfile: ClaudeToolProfile =
    requestedProfile === "research-child" ||
    requestedProfile === "workflow-step" ||
    requestedProfile === "group-voice" ||
    requestedProfile === "agent"
      ? requestedProfile
      : rememberedProfile;
  return {
    cwd,
    toolProfile,
    research:
      (toolProfile === "agent" || toolProfile === "workflow-step") && hasResearchTool(params),
    dynamicNamespaces: toolProfile === "agent" ? readDynamicNamespaces(params) : [],
    model: getString(params, "model") ?? undefined,
    effort: getString(params, "effort") ?? undefined,
    developerInstructions: getString(params, "developerInstructions") ?? "",
    additionalDirectories: [...new Set([cwd, ...roots])],
  };
}

function standingConfigChanged(current: ThreadConfig, next: ThreadConfig): boolean {
  return (
    current.developerInstructions !== next.developerInstructions ||
    current.research !== next.research ||
    JSON.stringify(current.dynamicNamespaces) !== JSON.stringify(next.dynamicNamespaces) ||
    current.cwd !== next.cwd ||
    current.additionalDirectories.join("\n") !== next.additionalDirectories.join("\n")
  );
}

/** True when the thread's dynamicTools attach `research` to the `openbot` namespace, as for Codex. */
function hasResearchTool(params: unknown): boolean {
  if (!isRecord(params) || !Array.isArray(params.dynamicTools)) return false;
  return params.dynamicTools.some(
    (entry) =>
      isRecord(entry) &&
      entry.name === "openbot" &&
      Array.isArray(entry.tools) &&
      entry.tools.some((spec) => isRecord(spec) && spec.name === OPENBOT_RESEARCH_TOOL.name),
  );
}

/** The namespaces of the thread's dynamicTools that need a server made from their declaration. */
function readDynamicNamespaces(params: unknown): DynamicNamespace[] {
  if (!isRecord(params) || !Array.isArray(params.dynamicTools)) return [];
  const namespaces = new Map<string, DynamicNamespace>();
  for (const entry of params.dynamicTools) {
    if (!isRecord(entry) || entry.type !== "namespace") continue;
    if (typeof entry.name !== "string" || !entry.name) continue;
    if (OWN_SERVER_NAMESPACES.has(entry.name)) continue;
    const namespace = namespaces.get(entry.name) ?? { name: entry.name, tools: [] };
    namespaces.set(entry.name, namespace);
    for (const spec of Array.isArray(entry.tools) ? entry.tools : []) {
      if (!isRecord(spec) || typeof spec.name !== "string" || !spec.name) continue;
      if (namespace.tools.some((known) => known.name === spec.name)) continue;
      namespace.tools.push({
        name: spec.name,
        description: getString(spec, "description") ?? "",
        inputSchema: spec.inputSchema ?? { type: "object", properties: {} },
      });
    }
  }
  return [...namespaces.values()];
}

/** The SDK's `tool()` takes a Zod shape; the research schemas are shared JSON Schema. */
function zodShape(schema: unknown): z.ZodRawShape {
  const parsed = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  if (!(parsed instanceof z.ZodObject)) throw new Error("Tool input schema must be an object.");
  return parsed.shape;
}

function requiredString(value: unknown, key: string): string {
  const result = getString(value, key);
  if (!result) throw new Error(`${key} is required.`);
  return result;
}

/** Several texts stay separate blocks: Claude Code runs a command only at the start of its block. */
function readInputContent(params: unknown): string | Array<{ type: "text"; text: string }> {
  if (!isRecord(params) || !Array.isArray(params.input)) return "";
  const blocks = params.input
    .filter(isRecord)
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => ({ type: "text" as const, text: item.text as string }));
  return blocks.length > 1 ? blocks : (blocks[0]?.text ?? "");
}

/** Whether the CLI wrote this assistant message itself, without asking a model. */
function isSyntheticMessage(message: unknown): boolean {
  return isRecord(message) && message.model === "<synthetic>";
}

/**
 * Whether it is an API error Claude Code wrote as a reply; a local command's output is not. Some
 * have no kind (`error`), only a flag the SDK's types leave out.
 */
function isApiErrorMessage(message: Extract<SDKMessage, { type: "assistant" }>): boolean {
  if (!isSyntheticMessage(message.message)) return false;
  return (
    Boolean(message.error) ||
    ("is_api_error_message" in message && message.is_api_error_message === true)
  );
}

/** Why a result is a failure, or null. An API error ends as a "success" whose text is the error. */
function resultError(message: SDKResultMessage): string | null {
  if (message.subtype === "success" && !message.is_error) return null;
  const text = message.subtype === "success" ? message.result : (message.errors ?? []).join("\n");
  // An error Claude Code has no text for ends with its marker, which explains nothing.
  return text && !isClaudeSessionMarker("assistant", text) ? text : "Claude could not answer.";
}

function messageText(message: unknown): string {
  if (!isRecord(message)) return "";
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter(isRecord)
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join(TEXT_SEPARATOR);
}

function dynamicContent(value: unknown): CallToolResult["content"] {
  if (!isRecord(value)) return [];
  if (value.type === "inputText" && typeof value.text === "string") {
    return [{ type: "text" as const, text: value.text }];
  }
  if (value.type === "inputImage" && typeof value.imageUrl === "string") {
    const match = value.imageUrl.match(/^data:([^;]+);base64,(.+)$/s);
    if (match) return [{ type: "image" as const, mimeType: match[1], data: match[2] }];
  }
  return [];
}

function normalizeClaudeModel(model: string): string {
  return model.startsWith("claude-") ? model : "claude-opus-5";
}

/** Haiku takes no effort level; sending one would ask the CLI for a setting the model lacks. */
function supportsEffort(model: string | undefined): boolean {
  return !model || !normalizeClaudeModel(model).startsWith("claude-haiku-");
}

function normalizeClaudeEffort(effort: string): "low" | "medium" | "high" | "xhigh" | "max" {
  return ["low", "medium", "high", "xhigh", "max"].includes(effort)
    ? (effort as "low" | "medium" | "high" | "xhigh" | "max")
    : "high";
}

function thinkingTokens(effort: string): number {
  return { low: 2_000, medium: 8_000, high: 16_000, xhigh: 32_000, max: 64_000 }[effort] ?? 16_000;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
