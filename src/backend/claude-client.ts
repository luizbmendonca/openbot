import { execFile } from "node:child_process";
import { randomUUID, type UUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { promisify } from "node:util";
import {
  type CanUseTool,
  createSdkMcpServer,
  getSessionMessages,
  type HookCallback,
  type McpSdkServerConfigWithInstance,
  type Options,
  type PermissionResult,
  type Query,
  query,
  type SDKAssistantMessage,
  type SDKCompactBoundaryMessage,
  type SDKMessage,
  type SDKResultMessage,
  type SDKUserMessage,
  type SessionMessage,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { APP_NAME } from "../shared/branding";
import type { AgentProvider } from "./agent-client";
import {
  type OneShotRequest,
  type OneShotUsage,
  reportOneShotUsage,
  tokenCount,
} from "./agent-setup-drafter";
import { isClaudeSessionMarker, TEXT_SEPARATOR } from "./claude-session-markers";
import type { ClaudeCliInfo } from "./cli";
import { BASTION_MEMORY_NAMESPACE } from "./memory/memory-tools";
import {
  claudeMcpToolName,
  claudeNativeToolCalls,
  claudeNativeToolResults,
  claudeNonExecutionKinds,
  isClaudeMcpToolOf,
  type NativeToolItem,
} from "./memory/native-tools";
import { BASTION_NOTEBOOK_NAMESPACE } from "./memory/notebook-tools";
import type {
  StoredTool,
  StoredToolsClient,
  StoredToolsReading,
  StoredTurn,
} from "./memory/recovered-tools";
import {
  type AppServerNotification,
  type AppServerRequest,
  getRecord,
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
 * "agent": a person's agent with the OpenBot servers and Claude Code's own tools; in its own
 * conversation, also a server for each other namespace the service passes (`bastion_memory`).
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

/** Claude Code's question to the person; Bastion answers it through its own prompt. */
const ASK_USER_TOOL = "AskUserQuestion";

/** The namespaces this adapter has servers of its own for (`#createOpenBotServers`). */
const OWN_SERVER_NAMESPACES: ReadonlySet<string> = new Set([
  "openbot_browser",
  "openbot",
  "bastion_connections",
]);

/**
 * The namespaces of Bastion's own tools in a stored session, which may not be open: only an open
 * one can say which servers it has.
 */
const STORED_OWN_NAMESPACES: ReadonlySet<string> = new Set([
  ...OWN_SERVER_NAMESPACES,
  OPENBOT_RESEARCH_NAMESPACE,
  BASTION_MEMORY_NAMESPACE,
  BASTION_NOTEBOOK_NAMESPACE,
]);

/** A namespace of the thread's dynamicTools, as the service declared it. */
interface DynamicNamespace {
  name: string;
  tools: DynamicTool[];
}

interface DynamicTool {
  name: string;
  description: string;
  /** The JSON Schema of the arguments, as declared. */
  inputSchema: unknown;
}

interface ThreadConfig {
  cwd: string;
  toolProfile: ClaudeToolProfile;
  /** A one-off session that is no agent's conversation (a setup assistant, a child, a step). */
  ephemeral: boolean;
  /** The agent's, or step's, `openbot.research` tool is attached (it is in dynamicTools). */
  research: boolean;
  /**
   * The namespaces of the thread's dynamicTools that the adapter has no server of its own for
   * (`bastion_memory`). Only a person's agent gets them; any other session has none.
   */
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
  /**
   * Claude's own tool calls reported in this turn for the agent's memory, by call id: the name
   * (a result block carries none) and whether the result was reported too.
   */
  nativeTools: Map<string, { name: string; answered: boolean }>;
  /**
   * How many requests to stop the turn Claude Code did not refuse. With one or more, an error may
   * be its notice; a refused request takes back only itself.
   */
  stopRequests: number;
  /** Claude Code sent something of the turn's own: it has the session, or had it. */
  worked?: boolean;
  /** The kind of the API error Claude Code reported in this turn, such as "rate_limit". */
  apiError?: string;
}

/** How Claude Code marks its notice for a tool that a stop cut short or kept from running. */
const STOPPED_TOOL_KINDS = new Set(["user-rejected", "interrupted"]);
/** What Claude Code writes in the session after the tools that a stop cut short. */
const STOPPED_TOOLS_MARKER = "[Request interrupted by user for tool use]";
/** How the notice for a stopped tool begins: a stored session is read without the mark of it. */
const STOPPED_TOOL_NOTICES = [
  "The user doesn't want to proceed with this tool use",
  "The user doesn't want to take this action right now",
  "[Request interrupted by user",
];

/** How long Claude Code waits for what the agent is given after a compaction in a turn. */
const AFTER_COMPACTION_MS = 1_000;
/** A hook's text longer than this goes to a file, and the model sees the start of it. */
const HOOK_TEXT_CHARS = 10_000;
/**
 * The clock line and the blocks have fewer than 12,500 characters together, unless hundreds of
 * notes ended at once: each has a line. The last blocks are then left out.
 */
const HOOK_TEXT_PARTS = 2;
/** A compaction that has not ended after this long failed, and Claude Code told of it to nobody. */
const COMPACTION_LOST_MS = 30 * 60_000;
/** Claude Code's background tasks in which no context is compacted on this computer. */
const TASKS_WITHOUT_CONTEXT = new Set(["local_bash", "monitor_mcp", "monitor_ws", "remote_agent"]);

interface ThreadRuntime {
  id: string;
  config: ThreadConfig;
  /** The MCP servers Bastion runs in this session; Claude calls their tools `mcp__<server>__*`. */
  ownServers: string[];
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
  /** Compactions that began and did not end yet, the agent's or a sub-agent's: see `beginCompaction`. */
  begun: BegunCompaction[];
  /** The sub-agents at work, by the id of their task: of a hook or the stream, whichever tells first. */
  subAgents: Set<string>;
  /** The type of every task that the stream told of when it began, by its id. */
  tasks: Map<string, string | undefined>;
  /** A task that was never told of was seen at work, so nobody can tell when all are over. */
  untold: boolean;
  /** The agent's own compaction, while Claude Code tells that it is compacting. */
  compaction?: OwnCompaction;
}

/** A compaction as its `PreCompact` told of it, which does not tell whose it is. */
interface BegunCompaction {
  at: number;
  /** Claude Code began it by itself. */
  auto: boolean;
  /** The sub-agents that were at work then and still may be compacting. */
  subAgents: Set<string>;
  /** They are all gone: it is over, or it is the agent's own. */
  orphan?: boolean;
}

interface OwnCompaction {
  /** Its entry in `begun`; absent until its `PreCompact` came. */
  entry?: BegunCompaction;
  /** A sub-agent may compact meanwhile: the hooks cannot tell which of the two they are for. */
  shared: boolean;
  /** How many `SessionStart` came since it began, its own among them. */
  starts: number;
  /** What its hooks answer, and those that did. */
  parts?: Promise<string[]>;
  answered: Set<number>;
}

/** What an agent is given after a compaction in its turn. */
export interface AfterCompaction {
  text: string;
  /** To be called when it was given to Claude Code in time. */
  given: () => void;
}

/** A one-shot, tool-less generation that leaves no session behind. */
export interface ClaudeGenerateOnceRequest {
  model: string;
  effort?: string;
  system: string;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
  /** Told the tokens of the generation's result, also of a failed one. */
  onUsage?: OneShotRequest["onUsage"];
}

interface PendingServerRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

type QueryFactory = (params: Parameters<typeof query>[0]) => Query;

export class ClaudeAgentClient extends EventEmitter<ClientEvents> implements StoredToolsClient {
  readonly provider: AgentProvider = "claude";
  readonly #cli: ClaudeCliInfo;
  readonly #createQuery: QueryFactory;
  readonly #threads = new Map<string, ThreadRuntime>();
  /**
   * Threads whose restarted runtime failed, or whose session Claude Code does not have and no turn
   * has told yet; the next turn resumes them with this config.
   */
  readonly #failedThreads = new Map<string, ThreadConfig>();
  readonly #pendingServerRequests = new Map<RequestId, PendingServerRequest>();
  /** Kept across stop/start, so a resumed thread keeps the profile it started with. */
  readonly #toolProfiles = new Map<string, ClaudeToolProfile>();
  /** Kept the same way: a thread started as a one-off session stays one when it is resumed. */
  readonly #ephemeralThreads = new Set<string>();
  /**
   * Asked for what a person's agent is given right after Claude Code compacted its context by
   * itself, before it goes on: null when there is nothing. The service sets it.
   */
  afterCompaction?: (threadId: string) => Promise<AfterCompaction | null>;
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
        if (config.ephemeral) this.#ephemeralThreads.add(threadId);
        this.#startThread(threadId, config, false);
        return { thread: { id: threadId } } as T;
      }
      case "thread/resume": {
        const threadId = requiredString(params, "threadId");
        const config = readThreadConfig(
          params,
          this.#toolProfiles.get(threadId),
          this.#ephemeralThreads.has(threadId),
        );
        this.#toolProfiles.set(threadId, config.toolProfile);
        if (config.ephemeral) this.#ephemeralThreads.add(threadId);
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
          // The system prompt and the servers are fixed when a Claude query starts, so new
          // instructions or another set of tools need a new query that resumes the same session:
          // the conversation is kept.
          if (runtime.activeTurn) runtime.pendingConfig = config;
          else await this.#restartThread(runtime, config);
        } else {
          // Back to the instructions and tools the running query already has: nothing to apply.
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
        // Before the request: Claude Code answers the tools it stops while this is awaited.
        const turn = runtime.activeTurn;
        if (turn) turn.stopRequests += 1;
        try {
          await runtime.query.interrupt();
        } catch (error) {
          // The turn goes on, and so do its tools, unless another request to stop it holds.
          if (turn) turn.stopRequests -= 1;
          throw error;
        }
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
          reportOneShotUsage(request.onUsage, resultUsage(message));
          // Claude Code can still answer after the abort: nobody waits for that answer any more.
          if (abortController.signal.aborted) throw new Error("Claude generation was stopped.");
          const error = resultError(message);
          if (error !== null) throw new Error(error);
          return ("result" in message && message.result) || texts.join(TEXT_SEPARATOR);
        }
      }
      if (abortController.signal.aborted) throw new Error("Claude generation was stopped.");
      // No result came: what was gathered may be half an answer, or the text of an error.
      throw new Error("Claude could not answer.");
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
        (isResearchChildRefusedTool(toolName) || toolName === ASK_USER_TOOL)
      ) {
        // Defense in depth: depth 1, and the child does not talk to the person.
        return {
          behavior: "deny",
          message: step
            ? "A workflow step session cannot delegate, message agents or ask the person."
            : "A research session cannot delegate, message agents or ask the person.",
        };
      }
      if (toolName !== ASK_USER_TOOL) {
        return { behavior: "allow", updatedInput: toolInput } satisfies PermissionResult;
      }
      return this.#requestUserInput(threadId, toolInput, options.toolUseID ?? randomUUID());
    };
    const mcpServers: Record<string, McpSdkServerConfigWithInstance> = child
      ? {
          ...this.#createOpenBotServers(threadId, false, false),
          ...(step && config.research ? this.#createStepResearchServer(threadId) : {}),
          ...(step ? {} : this.#createResearchChildServers(threadId)),
          ...(voice ? this.#createGroupVoiceServers(threadId) : {}),
        }
      : this.#createOpenBotServers(threadId, config.research);
    const dynamicServers = this.#createDynamicServers(threadId, config.dynamicNamespaces);
    for (const [name, server] of Object.entries(dynamicServers)) {
      // Beside the adapter's own servers, never in place of one.
      mcpServers[name] ??= server;
    }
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
        ...(isPersonAgent(config) ? { hooks: this.#compactionHooks(threadId) } : {}),
        env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "openbot/0.1.0" },
      },
    });
    const runtime: ThreadRuntime = {
      id: threadId,
      config,
      ownServers: Object.keys(mcpServers),
      input,
      query: claudeQuery,
      activeTurn: null,
      begun: [],
      subAgents: new Set(),
      tasks: new Map(),
      untold: false,
      consume: Promise.resolve(),
    };
    // Never leave two queries for one session: whatever the map still holds is closed first.
    const previous = this.#threads.get(threadId);
    if (previous) this.#closeRuntime(previous);
    runtime.consume = this.#consume(runtime);
    this.#threads.set(threadId, runtime);
    return runtime;
  }

  /**
   * Claude Code runs these beside the person's own hooks. A compaction it does by itself comes in
   * the middle of a turn: `PreCompact` tells it from a `/compact`, and what `SessionStart` returns
   * is in the next request to the model. Its boundary message comes only after them.
   *
   * They run for a sub-agent's compaction too, and only a new Claude Code says so (`agent_id`). On
   * the others the agent's own is told by the stream alone, which says that the session is
   * compacting (see `ownCompaction`), never for a sub-agent.
   *
   * `SubagentStart` tells of a sub-agent before its first request, also of an "observer" that calls
   * no tool, which is in no message of the stream. Neither tells of a person's own hook of type
   * "agent", a context of its own that compacts too: inside a background sub-agent it is covered
   * while that one is at work. A background shell or a monitor has no context, and no hook comes.
   *
   * It shows the model a hook's text up to a length, and of a longer one only the start. So the
   * text goes in as many hooks as the longest needs, which it puts together again with line breaks,
   * in the order they answer.
   */
  #compactionHooks(threadId: string): Options["hooks"] {
    const before: HookCallback = async (input) => {
      const runtime = this.#threads.get(threadId);
      if (runtime && input.hook_event_name === "PreCompact" && !input.agent_id) {
        beginCompaction(runtime, input.trigger === "auto");
      }
      return {};
    };
    const begins: HookCallback = async (input) => {
      // The agents of a workflow count as the workflow's one task, which alone the stream ends. The
      // name alone decides it: a person's agent that is called so is left out too.
      if (input.hook_event_name === "SubagentStart" && input.agent_type !== "workflow-subagent") {
        this.#threads.get(threadId)?.subAgents.add(input.agent_id);
      }
      return {};
    };
    const after = (part: number): HookCallback => {
      return async (input) => {
        const runtime = this.#threads.get(threadId);
        if (input.hook_event_name !== "SessionStart" || input.source !== "compact") return {};
        if (!runtime || input.agent_id) return {};
        const own = runtime.compaction;
        // It ends one of those that began; the other parts run for the same one. While the agent
        // itself compacts, whose it is shows only when that is over.
        if (part === 0) {
          if (own) own.starts += 1;
          else endOldest(runtime, 1);
        }
        if (!own?.entry?.auto || own.shared || own.answered.has(part) || !runtime.activeTurn)
          return {};
        own.answered.add(part);
        own.parts ??= this.#compactionParts(threadId);
        const text = (await own.parts)[part];
        return text
          ? { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } }
          : {};
      };
    };
    return {
      SubagentStart: [{ hooks: [begins] }],
      PreCompact: [{ hooks: [before] }],
      SessionStart: [{ hooks: Array.from({ length: HOOK_TEXT_PARTS }, (_, part) => after(part)) }],
    };
  }

  /** What `afterCompaction` gives in time, for the hooks. Never rejects. */
  async #compactionParts(threadId: string): Promise<string[]> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), AFTER_COMPACTION_MS);
      });
      const answer = await Promise.race([this.afterCompaction?.(threadId) ?? null, late]);
      if (!answer) return [];
      let { text } = answer;
      let parts = hookTexts(text);
      // The notice comes first and always goes: without it the agent could repeat what it did. The
      // last blocks are left out whole, since a list cut short would pass for all of it.
      while (parts.length > HOOK_TEXT_PARTS) {
        const block = text.lastIndexOf("\n\n");
        if (block <= 0) return [];
        text = text.slice(0, block);
        parts = hookTexts(text);
      }
      // What was left out is not received: the next turn is told all of it again.
      if (text === answer.text) answer.given();
      return parts;
    } catch {
      // The turn goes on without it, and the next one is told.
      return [];
    } finally {
      clearTimeout(timer);
    }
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
      try {
        await this.#applyTurnSettings(runtime, params);
      } catch (error) {
        // The session turned out to be lost meanwhile: its next runtime starts with these settings
        // and the turn fails there, as that of any lost session does.
        const lost = runtime.closing ? this.#failedThreads.get(threadId) : undefined;
        if (!lost) {
          // Resumed again, or replaced, before this was seen: the turn goes to the new runtime.
          if (runtime.closing && this.#threads.has(threadId)) continue;
          throw error;
        }
        lost.model = getString(params, "model") ?? lost.model;
        lost.effort = getString(params, "effort") ?? lost.effort;
        continue;
      }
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
    const activeTurn: ActiveTurn = {
      id: turnId,
      itemId: `${turnId}:assistant`,
      text: "",
      assistantMessages: new Map<string, string>(),
      nativeTools: new Map(),
      stopRequests: 0,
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
      if (isMissingSession(error, runtime.id)) {
        this.#loseThread(runtime, error);
        return;
      }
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

  /**
   * Claude Code does not have the session this runtime was to resume: it says so before any model
   * call, then its process ends. Only this thread fails, and the person is told once: by the turn
   * that needed the session. With no turn running nothing is said yet; the next one resumes the
   * session again and fails the same way, so the thread's settings are kept for it. Once a turn
   * told the loss nothing is kept: the service gives the session up, and only a resume, which
   * brings its own settings, could name it again. The service keeps a session whose turn had
   * already done something, so its settings stay too.
   */
  #loseThread(runtime: ThreadRuntime, error: unknown): void {
    this.#closeRuntime(runtime);
    // Before the turn's end is told: a resume that answers it gets a new runtime.
    if (this.#threads.get(runtime.id) === runtime) {
      this.#threads.delete(runtime.id);
      if (!runtime.activeTurn || runtime.activeTurn.worked) {
        this.#failedThreads.set(runtime.id, runtime.pendingConfig ?? runtime.config);
      } else {
        this.#toolProfiles.delete(runtime.id);
        this.#ephemeralThreads.delete(runtime.id);
      }
    }
    this.#completeTurn(runtime, "failed", errorMessage(error));
  }

  #fail(error: Error): void {
    if (!this.#running) return;
    this.#running = false;
    this.emit("exit", error);
  }

  #handleMessage(runtime: ThreadRuntime, message: SDKMessage): void {
    if (
      runtime.activeTurn &&
      (message.type === "stream_event" || message.type === "assistant" || message.type === "user")
    ) {
      runtime.activeTurn.worked = true;
    }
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
        this.#emitToolUses(runtime, turn, message);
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

    if (message.type === "user") {
      // What the tools returned to the model; the person's own message is not read from here.
      this.#emitToolResults(runtime, message);
      return;
    }

    if (message.type === "system") {
      if (message.subtype === "compact_boundary") this.#emitCompaction(runtime, message);
      if (message.subtype === "status") {
        if (message.status === "compacting") ownCompaction(runtime);
        // The same message with no status also tells of a new permission mode.
        else if (message.status === null && !message.permissionMode) endOwnCompaction(runtime);
      }
      followSubAgents(runtime, message);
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
    if (
      status === "failed" &&
      !runtime.closing &&
      !turn?.worked &&
      isMissingSession(error, runtime.id)
    ) {
      this.#loseThread(runtime, error);
      return;
    }
    this.#completeTurn(runtime, status, error);
  }

  /**
   * Claude Code compacted the context of a person's agent, by itself or because the person sent
   * `/compact`: reported in the shape Codex uses, so that the agent's memory marks it. The
   * boundary can also come with no turn running.
   */
  #emitCompaction(runtime: ThreadRuntime, message: SDKCompactBoundaryMessage): void {
    if (!this.#running || !isPersonAgent(runtime.config)) return;
    // The SDK types no parent here; one would mean the context of a sub-agent, not this one.
    if (getString(message, "parent_tool_use_id")) return;
    const id = getString(message, "uuid") || randomUUID();
    const metadata = getRecord(message, "compact_metadata");
    const usedTokens = tokenCount(metadata?.pre_tokens);
    const postTokens = tokenCount(metadata?.post_tokens);
    const trigger = metadata?.trigger;
    this.emit("notification", {
      method: "item/completed",
      params: {
        threadId: runtime.id,
        turnId: runtime.activeTurn?.id ?? `between:${id}`,
        item: {
          type: "contextCompaction",
          id,
          ...(usedTokens !== undefined ? { usedTokens } : {}),
          ...(postTokens !== undefined ? { postTokens } : {}),
          ...(trigger === "auto" || trigger === "manual" ? { trigger } : {}),
        },
      },
    });
  }

  /**
   * Each tool_use block of a top-level assistant message as an item/completed {type: "toolCall"}.
   *
   * In a person's agent the item is the call half of the pair the agent's memory records (see
   * memory/native-tools), so it is reported once and only for Claude's own tools: Bastion's tools
   * and the question to the person are recorded where Bastion answers them. An agent's
   * conversation shows no tool step, so nothing changes on screen.
   *
   * Any other session (a research child, a workflow step, a one-off session) reports every block
   * as it always did: their chats show each one as a tool step.
   */
  #emitToolUses(runtime: ThreadRuntime, turn: ActiveTurn, message: SDKAssistantMessage): void {
    if (isPersonAgent(runtime.config)) {
      for (const call of claudeNativeToolCalls(message)) {
        if (turn.nativeTools.has(call.id) || this.#isOwnTool(runtime, call.name)) continue;
        turn.nativeTools.set(call.id, { name: call.name, answered: false });
        this.#emitNativeTool(runtime, turn, call);
      }
      return;
    }
    const inner: unknown = message.message;
    const content = isRecord(inner) && Array.isArray(inner.content) ? inner.content : [];
    for (const block of content) {
      if (!isRecord(block) || block.type !== "tool_use" || typeof block.id !== "string") continue;
      this.emit("notification", {
        method: "item/completed",
        params: {
          threadId: runtime.id,
          turnId: turn.id,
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

  /**
   * The result half of the pair: each tool_result block that answers a call reported in this
   * turn, once, with the text the model was given. A session that reports no call has none to
   * answer; a sub-agent's results and the messages a resumed session replays are not read; and a
   * result that comes after its turn ended belongs to no turn.
   *
   * A tool that was running when the person stopped the turn returned nothing: Claude Code
   * answers it with a notice of its own ("The user doesn't want to proceed with this tool
   * use…"), which is not a result: an interrupted call stays without one. Claude Code marks the
   * notice; an older one does not, so an error that comes after the request to stop is taken for
   * it. A tool that did end keeps its result, whenever it comes.
   */
  #emitToolResults(runtime: ThreadRuntime, message: SDKMessage): void {
    const turn = runtime.activeTurn;
    if (!turn?.nativeTools.size) return;
    const notRun = claudeNonExecutionKinds(message);
    const nameOf = (callId: string) => turn.nativeTools.get(callId)?.name;
    for (const result of claudeNativeToolResults(message, nameOf)) {
      const call = turn.nativeTools.get(result.callId);
      if (!call || call.answered) continue;
      const kind = notRun.get(result.callId);
      if (kind !== undefined && STOPPED_TOOL_KINDS.has(kind)) continue;
      if (turn.stopRequests > 0 && (kind !== undefined || result.isError)) continue;
      call.answered = true;
      this.#emitNativeTool(runtime, turn, result);
    }
  }

  /** Whether Bastion answers the tool itself: one of its servers in the session, or a question. */
  #isOwnTool(runtime: ThreadRuntime, name: string): boolean {
    return name === ASK_USER_TOOL || isClaudeMcpToolOf(name, runtime.ownServers);
  }

  #emitNativeTool(runtime: ThreadRuntime, turn: ActiveTurn, item: NativeToolItem): void {
    this.emit("notification", {
      method: "item/completed",
      params: { threadId: runtime.id, turnId: turn.id, item },
    });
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
    // One that was cut off with the turn may end without a word.
    endOwnCompaction(runtime);
  }

  async #readThread(threadId: string): Promise<ThreadResponse> {
    const runtime = this.#threads.get(threadId);
    const messages = await getSessionMessages(threadId, {
      ...(runtime?.config.cwd ? { dir: runtime.config.cwd } : {}),
    });
    const turns: NonNullable<ThreadResponse["thread"]["turns"]> = [];
    let current: (typeof turns)[number] | null = null;
    /** The reply of the model that made the last tool call. Its blocks can be stored apart. */
    let calledIn: string | null = null;
    for (const message of messages) {
      if (message.parent_tool_use_id) continue;
      const text = messageText(message.message);
      if (message.type === "user") {
        if (!text || isClaudeSessionMarker("user", text)) continue;
        current = {
          id: message.uuid,
          status: "completed",
          unanswered: true,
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
        const reply = getString(message.message, "id");
        if (reply === null || reply !== calledIn) current.unanswered = false;
        current.items?.push({ id: message.uuid, type: "agentMessage", text });
      }
      // What it said before a tool call, or in the same message, is no answer yet.
      if (current && claudeNativeToolCalls(message).length > 0) {
        current.unanswered = true;
        calledIn = getString(message.message, "id");
      }
    }
    return { thread: { id: threadId, turns } };
  }

  /**
   * The tools of a stored session, for the agent's memory; the screen reads `thread/read`. It only
   * reads the session's file, so the session the agent is on now is read like any other.
   */
  async readStoredTools(threadId: string): Promise<StoredToolsReading> {
    const before = this.#threads.get(threadId)?.activeTurn;
    // Without a folder: the agent's may have changed since, and an id is in one project only.
    const messages = await getSessionMessages(threadId);
    if (!messages.length) return { state: "gone" };
    const turns = storedTurns(messages);
    // A turn that ran at any time meanwhile may be in the file only in part.
    for (const active of [before, this.#threads.get(threadId)?.activeTurn]) {
      if (!active) continue;
      const first = turns.findIndex(({ turnId }) => turnId === active.id);
      // Not written yet, or left behind by a compaction: nobody can tell which turns are its own.
      if (first < 0) return { state: "later" };
      for (const turn of turns.slice(first)) turn.running = true;
    }
    return { state: "read", turns };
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

  /**
   * A server for each namespace the service passed that the adapter has none of its own for,
   * built from the namespace's declaration. Claude calls its tools `mcp__<namespace>__<tool>`,
   * and a call reaches the service as the same item/tool/call request as the servers above. A
   * tool whose arguments cannot be offered is left out; the session starts with the others.
   */
  #createDynamicServers(
    threadId: string,
    namespaces: DynamicNamespace[],
  ): Record<string, McpSdkServerConfigWithInstance> {
    const servers: Record<string, McpSdkServerConfigWithInstance> = {};
    let refused = 0;
    for (const namespace of namespaces) {
      const tools = namespace.tools.flatMap((spec) => {
        const shape = dynamicToolShape(spec.inputSchema);
        if (!shape) {
          refused += 1;
          return [];
        }
        return [
          tool(spec.name, spec.description, shape, (args) =>
            this.#callDynamicTool(threadId, namespace.name, spec.name, args),
          ),
        ];
      });
      if (!tools.length) continue;
      servers[namespace.name] = createSdkMcpServer({
        name: namespace.name,
        version: "0.1.0",
        tools,
        // Claude Code keeps an MCP server's tools out of the prompt until the model searches
        // for them. A namespace the service passes is one the agent has at hand on every other
        // provider, so here its tools are always in the prompt too.
        alwaysLoad: true,
      });
    }
    if (refused) {
      // A count only: the declaration is Bastion's own, and the person has nothing to act on.
      this.emit(
        "diagnostic",
        `Claude was not offered ${refused} ${APP_NAME} tool${refused === 1 ? "" : "s"}: the input schema is not one the adapter converts.`,
      );
    }
    return servers;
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
  rememberedEphemeral = false,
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
  const config: ThreadConfig = {
    cwd,
    toolProfile,
    ephemeral: rememberedEphemeral || (isRecord(params) && params.ephemeral === true),
    research:
      (toolProfile === "agent" || toolProfile === "workflow-step") && hasResearchTool(params),
    dynamicNamespaces: [],
    model: getString(params, "model") ?? undefined,
    effort: getString(params, "effort") ?? undefined,
    developerInstructions: getString(params, "developerInstructions") ?? "",
    additionalDirectories: [...new Set([cwd, ...roots])],
  };
  if (isPersonAgent(config)) config.dynamicNamespaces = readDynamicNamespaces(params);
  return config;
}

/**
 * `PreCompact` came, for the agent or for a sub-agent that may work beside it. The agent's own is
 * told by the stream too, usually after this hook, though Claude Code says it first.
 */
function beginCompaction(runtime: ThreadRuntime, auto: boolean): void {
  const at = Date.now();
  // One of a sub-agent that is still at work is kept, however old: it may end yet. And all are
  // while the agent compacts: a `SessionStart` that is counted already may be that of any. With a
  // sub-agent that is never told of, every one may be that of a sub-agent still at work.
  if (!runtime.compaction && !runtime.untold) {
    runtime.begun = runtime.begun.filter(
      (begun) => begun.subAgents.size > 0 || at - begun.at < COMPACTION_LOST_MS,
    );
  }
  const entry: BegunCompaction = { at, auto, subAgents: new Set(runtime.subAgents) };
  runtime.begun.push(entry);
  const own = runtime.compaction;
  if (!own) return;
  // After the stream it may be a sub-agent's, but a `/compact` is always the agent's.
  const doubtful = auto && (runtime.subAgents.size > 0 || runtime.untold);
  if (own.entry || doubtful) own.shared = true;
  else own.entry = entry;
}

/** The stream says that the session is compacting: the agent itself. It may say so again. */
function ownCompaction(runtime: ThreadRuntime): void {
  if (runtime.compaction) return;
  const last = runtime.begun.at(-1);
  let others = runtime.begun.slice(0, -1);
  const alone =
    !runtime.untold && runtime.subAgents.size === 0 && others.every((begun) => begun.orphan);
  // The last to begin is the agent's own, unless a sub-agent's came between the hook and this. So
  // one that no sub-agent at work can have begun goes before it, and what is left when the agent's
  // own is over may be of any sub-agent that the last may be of.
  let entry = last;
  if (last && last.subAgents.size > 0) {
    entry = others.findLast((begun) => begun.subAgents.size === 0) ?? last;
    others = runtime.begun.filter((begun) => begun !== entry);
    for (const other of others) {
      for (const id of last.subAgents) other.subAgents.add(id);
    }
  }
  runtime.compaction = {
    entry,
    shared: others.length > 0 && !alone,
    starts: 0,
    answered: new Set(),
  };
}

/**
 * The agent's own compaction is over, done or failed: its entry goes, not the oldest. One of the
 * `SessionStart` that came meanwhile is taken for its own, also when it failed, which can be after
 * that hook. So a sub-agent's may be counted for longer than it lasts, never for shorter.
 */
function endOwnCompaction(runtime: ThreadRuntime): void {
  const own = runtime.compaction;
  if (!own) return;
  runtime.compaction = undefined;
  runtime.begun = runtime.begun.filter((begun) => begun !== own.entry);
  endOldest(runtime, own.starts - 1);
  // What is nobody else's was the agent's, from before this one.
  if (!runtime.untold) runtime.begun = runtime.begun.filter((begun) => !begun.orphan);
}

/** So many of the compactions that began are over. Nothing tells which: the oldest go. */
function endOldest(runtime: ThreadRuntime, count: number): void {
  if (count > 0) runtime.begun = runtime.begun.slice(count);
}

/**
 * The stream tells when a sub-agent begins and ends, on every Claude Code. One whose compaction
 * failed usually ends with it, and no hook tells that.
 *
 * An "observer" agent it tells of only when it calls a tool, never when it begins or ends. Once one
 * was seen, a compaction is over only when a `SessionStart` or the agent's own accounts for it. One
 * that only a hook told of (see `#compactionHooks`) stays at work for good: with it the agent goes
 * without for as long as a compaction that began beside it is not accounted for.
 */
function followSubAgents(runtime: ThreadRuntime, message: SDKMessage & { type: "system" }): void {
  if (message.subtype === "task_started") {
    runtime.tasks.set(message.task_id, message.task_type);
    if (!TASKS_WITHOUT_CONTEXT.has(message.task_type ?? "")) runtime.subAgents.add(message.task_id);
    return;
  }
  const over =
    message.subtype === "task_notification" ||
    (message.subtype === "task_updated" &&
      ["completed", "failed", "killed"].includes(message.patch.status ?? ""));
  if (!over && message.subtype !== "task_progress") return;
  if (!over && !runtime.tasks.has(message.task_id)) {
    runtime.untold = true;
    const own = runtime.compaction;
    if (own && runtime.begun.some((begun) => begun !== own.entry)) own.shared = true;
    return;
  }
  // A workflow is one task for all its agents: while one compacts, the others go on working.
  if (!over && runtime.tasks.get(message.task_id) === "local_workflow") return;
  if (over) runtime.subAgents.delete(message.task_id);
  const at = Date.now();
  for (const begun of runtime.begun) {
    // One that goes on working is not compacting any more. That may be told a little late, so it
    // counts only for a compaction that is long past.
    if (!over && at - begun.at < COMPACTION_LOST_MS) continue;
    if (begun.subAgents.delete(message.task_id) && begun.subAgents.size === 0) begun.orphan = true;
  }
}

/** A text for the hooks after a compaction: cut at line breaks, which Claude Code puts back. */
function hookTexts(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > HOOK_TEXT_CHARS) {
    const at = rest.lastIndexOf("\n", HOOK_TEXT_CHARS);
    if (at <= 0) break;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at + 1);
  }
  return [...parts, rest];
}

/**
 * A person's agent in its own conversation: the only session that is offered the namespaces the
 * service passes and whose own tool calls are reported for the agent's memory. A research child,
 * a workflow step and a one-off session (a setup assistant) are not.
 */
function isPersonAgent(config: ThreadConfig): boolean {
  return config.toolProfile === "agent" && !config.ephemeral;
}

function standingConfigChanged(current: ThreadConfig, next: ThreadConfig): boolean {
  return (
    current.developerInstructions !== next.developerInstructions ||
    current.research !== next.research ||
    dynamicNamespacesKey(current.dynamicNamespaces) !==
      dynamicNamespacesKey(next.dynamicNamespaces) ||
    current.cwd !== next.cwd ||
    current.additionalDirectories.join("\n") !== next.additionalDirectories.join("\n")
  );
}

/**
 * The namespaces of the thread's dynamicTools that the adapter has no server of its own for,
 * with their tools as declared. A namespace or a tool declared twice counts once, as first
 * declared; an entry that is not a namespace, or a tool without a name, is not one Claude can
 * be offered.
 */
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
        description: typeof spec.description === "string" ? spec.description : "",
        inputSchema: spec.inputSchema,
      });
    }
  }
  return [...namespaces.values()].filter((namespace) => namespace.tools.length > 0);
}

/** What these namespaces offer the model, whatever the order they were passed in. */
function dynamicNamespacesKey(namespaces: DynamicNamespace[]): string {
  const ordered = [...namespaces].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return JSON.stringify(ordered);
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

/**
 * The SDK's `tool()` takes a Zod shape; the research schemas and the namespaces the service
 * passes are JSON Schema. The SDK lists an argument's description only when it sits on the
 * argument's own schema, and Zod keeps the description of an optional argument one level below:
 * it is put back where the SDK reads it, so the model sees every argument described.
 *
 * A model may give an optional argument as null to say it gives none: it is taken as absent, so
 * it gets the default the schema declares for it, if any.
 */
function zodShape(schema: unknown): z.ZodRawShape {
  const parsed = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  if (!(parsed instanceof z.ZodObject)) throw new Error("Tool input schema must be an object.");
  const declared = isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
  const shape: Record<string, z.ZodType> = { ...parsed.shape };
  for (const [key, declaredArgument] of Object.entries(shape)) {
    const absent = declaredArgument.safeParse(undefined);
    let argument = declaredArgument;
    if (absent.success && !declaredArgument.safeParse(null).success) {
      const nullAsAbsent = z.preprocess((value) => value ?? undefined, declaredArgument);
      // An outer `optional()` would answer for a missing argument before its default applies.
      argument =
        absent.data === undefined ? nullAsAbsent.optional() : nullAsAbsent.default(absent.data);
    }
    const description = getString(declared[key], "description");
    shape[key] = description && !argument.description ? argument.describe(description) : argument;
  }
  return shape;
}

/**
 * The arguments of a tool the service declared, as a Zod shape: none for a tool declared
 * without a schema, null for a schema Zod cannot build (the tool is then not offered).
 */
function dynamicToolShape(schema: unknown): z.ZodRawShape | null {
  if (!isRecord(schema)) return {};
  try {
    return zodShape(schema);
  } catch {
    return null;
  }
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Claude Code was asked to resume the session `threadId` and does not have it. The same texts as
 * the service's own `isMissingSession` takes for Claude: were this one wider, the adapter would
 * forget a thread that the service still sends turns to.
 */
function isMissingSession(error: unknown, threadId: string): boolean {
  const message = errorMessage(error);
  const id = `${threadId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`;
  return (
    new RegExp(
      `^(?:Claude Code returned an error result: )?No conversation found with session ID: ${id}`,
      "m",
    ).test(message) || message === "session not found"
  );
}

/** The tokens of a one-shot's result; Claude counts what the cache held apart from the input. */
function resultUsage(message: unknown): OneShotUsage | null {
  const usage = getRecord(message, "usage");
  const inputTokens = tokenCount(usage?.input_tokens);
  const outputTokens = tokenCount(usage?.output_tokens);
  if (inputTokens === undefined || outputTokens === undefined) return null;
  return {
    inputTokens:
      inputTokens +
      (tokenCount(usage?.cache_creation_input_tokens) ?? 0) +
      (tokenCount(usage?.cache_read_input_tokens) ?? 0),
    outputTokens,
  };
}

/**
 * The turns of a stored session with their tools. A turn begins at a message of the person, whose
 * id is the turn's, as live. A turn without tools is given too: it may be the first one that live
 * capture saw.
 *
 * The SDK gives a stored message without `tool_use_result` and `tool_result_meta`, so a result is
 * the text the model was given, and a stopped tool is known by the text of its notice.
 */
function storedTurns(messages: readonly SessionMessage[]): StoredTurn[] {
  const turns: StoredTurn[] = [];
  const calls = new Map<string, { turn: StoredTurn; call: StoredTool; answered: boolean }>();
  // The results since the model last spoke: a stop cuts short only tools among these.
  let latest: Array<{ turn: StoredTurn; result: StoredTool }> = [];
  const open = (message: SessionMessage, at: number | null) => {
    const turn: StoredTurn = { turnId: message.uuid, at, running: false, tools: [] };
    turns.push(turn);
    return turn;
  };
  for (const message of messages) {
    if (message.parent_tool_use_id || message.type === "system") continue;
    const at = storedTime(message);
    if (message.type === "assistant") {
      latest = [];
      const turn = turns.at(-1) ?? open(message, at);
      for (const item of claudeNativeToolCalls(message)) {
        if (calls.has(item.id)) continue;
        const call: StoredTool = { item, ...ownStoredTool(item.name), at };
        calls.set(item.id, { turn, call, answered: false });
        turn.tools.push(call);
      }
      continue;
    }
    const results = claudeNativeToolResults(message, (callId) => calls.get(callId)?.call.item.name);
    for (const item of results) {
      const known = calls.get(item.callId);
      // Without its call nothing says which tool returned it, nor in which turn.
      if (!known || known.answered) continue;
      if (item.isError && STOPPED_TOOL_NOTICES.some((start) => item.output.startsWith(start))) {
        continue;
      }
      known.answered = true;
      const { turn, call } = known;
      // Never before its call, or the order of times would put it there.
      const ended = at === null ? null : Math.max(at, call.at ?? 0);
      const result: StoredTool = { item, ...(call.own ? { own: call.own } : {}), at: ended };
      turn.tools.push(result);
      latest.push({ turn, result });
    }
    if (messageText(message.message).trim() === STOPPED_TOOLS_MARKER) {
      // As live: an error that comes with the stop is taken for its notice.
      for (const { turn, result } of latest) {
        if (result.item.type !== "toolResult" || !result.item.isError) continue;
        turn.tools = turn.tools.filter((tool) => tool !== result);
      }
      latest = [];
    }
    if (!results.length) open(message, at);
  }
  for (const { tools } of turns) {
    // The results of calls made at once are stored by call, not by when each one came.
    if (tools.every(({ at }) => at !== null)) {
      tools.sort((left, right) => Number(left.at) - Number(right.at));
    }
  }
  return turns;
}

/** Bastion's own tool that Claude calls by this name, if it is one. */
function ownStoredTool(name: string): Pick<StoredTool, "own"> {
  const named = claudeMcpToolName(name);
  return named && STORED_OWN_NAMESPACES.has(named.server)
    ? { own: { namespace: named.server, tool: named.tool } }
    : {};
}

/** When a stored message was written. The SDK gives it and does not declare it. */
function storedTime(message: SessionMessage): number | null {
  const time = Date.parse(getString(message, "timestamp") ?? "");
  return Number.isNaN(time) ? null : time;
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
