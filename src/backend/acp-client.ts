import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  AuthMethod,
  ContentBlock,
  InitializeResponse,
  PermissionOption,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import { APP_NAME } from "../shared/branding";
import type { AccountUsageLimit } from "../shared/ipc";
import {
  LoopbackMcpBridge,
  MCP_BRIDGE_SERVER_NAME,
  type McpBridgeCallHandler,
  type McpBridgeRegistration,
  type McpBridgeTool,
  type McpBridgeToolResult,
} from "./acp-mcp-bridge";
import {
  AcpConnectionClosedError,
  AcpRequestError,
  AcpRpcPeer,
  type AcpTransport,
  type AcpTransportFactory,
  AUTH_REQUIRED,
  defaultAcpTransportFactory,
  METHOD_NOT_FOUND,
  RESOURCE_NOT_FOUND,
} from "./acp-rpc";
import type { AgentProvider } from "./agent-client";
import { tokenCount } from "./agent-setup-drafter";
import { type AcpCliInfo, CodexCliError } from "./cli";
import {
  type AcpToolCallState,
  acpNativeToolCall,
  acpNativeToolResult,
  isAcpToolCallFinished,
  isAcpToolCallRunning,
  isOwnAcpToolCall,
  mergeAcpToolCall,
  type NativeToolItem,
} from "./memory/native-tools";
import type {
  StoredTool,
  StoredToolsClient,
  StoredToolsReading,
  StoredTurn,
} from "./memory/recovered-tools";
import {
  type AppServerNotification,
  type AppServerRequest,
  getString,
  isRecord,
  type RequestId,
  type RpcError,
  type ThreadResponse,
} from "./protocol";

/** The ACP protocol version Bastion speaks (stable v1). */
export const ACP_PROTOCOL_VERSION = 1;

/** The account that authorized an ACP agent, for display only. */
export interface AcpAccount {
  email: string | null;
  /** How it is signed in, such as "Google account" or "Gemini API key". */
  label: string | null;
}

/** What initialize and authenticate said about the agent's sign-in. */
export interface AcpAuthContext {
  /** The methods the agent advertised in initialize. */
  authMethods: AuthMethod[];
  /** The method `authenticate` succeeded with; null when none was tried or it failed. */
  authenticatedWith: string | null;
}

/**
 * What differs between ACP agents (Antigravity CLI for Gemini, Grok Build, …). Everything else
 * in the adapter is the protocol itself, so a new agent is one profile and one CLI resolver.
 */
export interface AcpAgentProfile {
  provider: AgentProvider;
  /** Name in messages, such as "Gemini". */
  label: string;
  /** Prefix of Bastion model ids for this agent, such as "gemini:". */
  modelPrefix: string;
  /** The agent's own model routing, offered whatever the catalog says. */
  autoModel: { id: string; name: string; description: string };
  /** Offered until the agent reports its models in a session. */
  defaultModels: Array<{ id: string; name: string; description: string }>;
  /** Shown when the agent needs the person to sign in. */
  signInMessage: string;
  /** Environment variables the agent CLI is started with, on top of the person's. */
  env?: Record<string, string>;
  /**
   * The account the CLI uses, when the agent has no auth/status: null when it is signed out,
   * undefined when that cannot be known (session/new then decides).
   */
  readAccount?: (
    cli: AcpCliInfo,
    context: AcpAuthContext,
  ) => Promise<AcpAccount | null | undefined>;
  /** The method to call `authenticate` with after initialize, for an agent that requires it. */
  authenticateWith?: (
    methods: AuthMethod[],
  ) => { methodId: string; _meta?: Record<string, unknown> } | null;
  /** A refusal of the signed-in account (no entitlement), as the message to show; else null. */
  noAccessMessage?: (error: string, account: AcpAccount | null) => string | null;
  /**
   * The agent runs `type: "http"` MCP servers given in session/new although its initialize does
   * not advertise `mcpCapabilities.http` (Antigravity CLI).
   */
  httpMcpWithoutCapability?: boolean;
  /**
   * CLI arguments that add a folder to the workspace of every session, for an agent that does not
   * take `additionalDirectories` in session/new, or folders shared by every session (Antigravity
   * CLI's `--add-dir`).
   */
  includeDirectoryArgs?: (directory: string) => string[];
  /**
   * The folder arguments go before the CLI's own arguments (a global flag of a CLI whose ACP mode
   * is a subcommand, such as `grok --add-dir <folder> agent stdio`).
   */
  directoryArgsFirst?: boolean;
  /**
   * The agent's answer to session/load for a session it does not have, when it is not ACP's
   * -32002 or a known wording. It may throw a clearer error for an answer that is not one.
   */
  isMissingSession?: (error: AcpRequestError, context: { cwd: string }) => boolean;
  /**
   * MCP server names the person already configured for the agent in this folder. Bastion's own
   * server takes another name rather than replace theirs.
   */
  configuredMcpServerNames?: (cwd: string) => Promise<string[]>;
  /** The name the agent's model sees for a tool of an MCP server; the tool's own by default. */
  mcpToolName?: (server: string, tool: string) => string;
  /**
   * Why Bastion refuses a permission the agent asks for (such as a write to its cross-session
   * memory), in the person's words; null to answer it as usual.
   */
  refusePermission?: (toolCall: Record<string, unknown>) => string | null;
  /**
   * Added to the instructions of every session, such as what the agent must not use. `memory` is
   * how the session's memory is described: with Bastion's memory tools only where it has them.
   */
  sessionInstructions?: (memory: string) => string;
}

export interface AcpAgentClientOptions {
  transportFactory?: AcpTransportFactory;
  /** Serves Bastion tools to the agent; one per client unless a test shares one. */
  bridge?: LoopbackMcpBridge;
  /**
   * Where Bastion keeps, per session, the ids of the turns it sent (and digests of their first
   * characters, never their text) so a reloaded history maps to its deliveries.
   */
  stateDirectory?: string;
  /**
   * Folders every session may reach, given to the CLI at start through `includeDirectoryArgs`
   * (Bastion's shared folder): the same for all agents, so one process can serve them all.
   */
  includeDirectories?: string[];
}

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string];
}

/** "workflow-step": a workflow step session; like a research child, it never asks the person. */
export type AcpToolProfile = "agent" | "research-child" | "workflow-step";

interface ThreadConfig {
  cwd: string;
  toolProfile: AcpToolProfile;
  ephemeral: boolean;
  model?: string;
  developerInstructions: string;
  additionalDirectories: string[];
  dynamicTools: unknown[];
}

interface ActiveTurn {
  id: string;
  itemId: string;
  text: string;
  /** The next agent text starts a new paragraph (a tool ran, or a new message id). */
  paragraphBreak: boolean;
  messageId: string | null;
  transcript: TranscriptTurn;
  /** The agent's own tool calls of the turn, by call id; followed only for a person's agent. */
  toolCalls: Map<string, NativeToolCall>;
}

/** What the agent has said about one of its own tool calls, and what was reported of it. */
interface NativeToolCall {
  state: AcpToolCallState;
  /** A session update told of it. A permission request alone does not say that it ran. */
  announced: boolean;
  /** The call was reported. */
  reported: boolean;
  /** Nothing more to report: its result was, or it is one of Bastion's own tools. */
  closed: boolean;
}

interface TranscriptTurn {
  id: string;
  clientId: string | null;
  userText: string;
  text: string;
  paragraphBreak: boolean;
  messageId: string | null;
  endedWithAnswer: boolean;
  status: TurnStatus | null;
}

type TurnStatus = "completed" | "failed" | "interrupted";

interface SessionModels {
  /** "unstable": session/set_model; "config": a config option of category model. */
  mode: "unstable" | "config" | null;
  configId: string | null;
  current: string | null;
  /** The model the agent last said it runs, when it changed it by itself. */
  announced?: string;
}

/** The tool calls and results a session/load replays, for the agent's record. */
interface ReplayedTools {
  turns: Map<TranscriptTurn, StoredTool[]>;
  /** The latest call of each id, with the tools of the turn that made it. */
  calls: Map<string, ReplayedCall>;
}

interface ReplayedCall {
  state: AcpToolCallState;
  tools: StoredTool[];
  /** The call as it was kept; null while it neither ran nor ended. */
  kept: StoredTool | null;
  own: StoredTool["own"];
  ended: boolean;
}

/** The tools of a replayed session, until they are read or their time is over. */
interface HeldTools {
  turns: StoredTurn[];
  timer: NodeJS.Timeout;
}

/** The context use an agent reported since its context last fell or changed its measure. */
interface ContextReadings {
  /** The highest number of tokens in the context. */
  highest: number;
  /** The context window it was read against; another size is another measure. */
  size: number;
}

interface ThreadRuntime {
  /** The Bastion thread id: the ACP session id it was created with. */
  id: string;
  /** The ACP session that serves it now (another one only after the agent lost the first). */
  sessionId: string;
  /** Null when the session was loaded only to read its history. */
  config: ThreadConfig | null;
  bridge: McpBridgeRegistration | null;
  activeTurn: ActiveTurn | null;
  transcript: TranscriptTurn[];
  /** Collects a replayed history while session/load runs. */
  replaying: boolean;
  /** The tools of the history being replayed, beside the transcript and never in it. */
  replayedTools: ReplayedTools | null;
  models: SessionModels;
  /** The name of Bastion's MCP server in this session (another one when the person's took it). */
  mcpServerName: string;
  /** A tool-less one-shot session: every permission is refused. */
  oneShot: boolean;
  oneShotText: string[];
  /** The ids of the tool calls of earlier turns, oldest first; a late update of one is not news. */
  earlierToolCalls: Set<string>;
  /**
   * What tells a compaction by the agent, which ACP agents do not announce. Null until a first
   * reading: every session starts without one, also one that was loaded or replaced.
   */
  context: ContextReadings | null;
}

/**
 * The part of the answer to `thread/resume` that says the agent had lost the thread's session: the
 * thread keeps its id and goes on in a new session, which has seen nothing.
 */
export interface AcpSessionReplaced {
  /** The new session of the agent. */
  sessionId: string;
  /** The session it replaced. */
  previousSessionId: string;
}

interface LedgerTurn {
  id: string;
  /** sha256 of the first characters of the text sent, to recognize the turn in a replay. */
  head: string;
  /**
   * The length of the text sent (without leading spaces). The agent may store more than it was
   * sent (Gemini CLI appends ` @path` and the content of each attached file), so a replay is
   * compared, and shown, by this prefix. Absent in ledgers written before it was kept.
   */
  length?: number;
  /** The turn carried attachments, so its replay may go on past `length`. */
  attachments?: boolean;
  /** Absent while the turn ran unwatched (the agent stopped first): it recovers as interrupted. */
  status?: TurnStatus;
}

interface Ledger {
  /** The session that replaced a lost one; absent while the thread's own session serves it. */
  sessionId?: string;
  /**
   * The lost session, while no answer to `thread/resume` has said yet that another one replaced
   * it: the agent may stop between the replacement and the answer.
   */
  unreportedSessionId?: string;
  /** The session's working folder, so its history can be read before the agent is resumed. */
  cwd?: string;
  instructions: string | null;
  turns: LedgerTurn[];
}

interface PendingServerRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface ToolRoute {
  namespace: string | null;
  tool: string;
}

/** One prompt answered once, with no Bastion tools; see `AcpAgentClient.generateOnce`. */
export interface AcpGenerateOnceRequest {
  model: string;
  system: string;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
}

const TEXT_SEPARATOR = "\n\n";
const LEDGER_HEAD_LENGTH = 256;
const MAX_EARLIER_TOOL_CALLS = 1_000;
/** A context that held fewer tokens than this is not taken for a compacted one when it falls. */
const COMPACTION_MIN_TOKENS = 8_000;
/** A reading below this part of the highest one is a compaction. */
const COMPACTION_FALL = 0.6;
/** How long the tools of a replayed session are kept for whoever may read them. */
const REPLAYED_TOOLS_KEPT_MS = 10 * 60_000;
/**
 * How long an opening waits for a load made only for old tools. Longer than a load takes: the
 * replays of two loads of one session at once would mix.
 */
const TOOLS_LOAD_WAIT_MS = 30_000;
/**
 * The namespaces of Bastion's own tools. A stored session is read without its tools being served,
 * so there are no routes to tell them by.
 */
const OWN_NAMESPACES = [
  "openbot",
  "openbot_browser",
  "openbot_research",
  "bastion_connections",
  "bastion_memory",
  "bastion_notebook",
  "bastion_setup",
];
const INSTRUCTIONS_OPEN = "<bastion-instructions>";
const INSTRUCTIONS_CLOSE = "</bastion-instructions>";
const ASK_USER_TOOL = "ask_user";

/**
 * Adapts an Agent Client Protocol agent (Gemini CLI, and later Grok Build) to the App Server
 * contract AgentService speaks. Conversations are the agent's own sessions: Bastion keeps the
 * session id, and reloads it (session/load or session/resume) to continue after a restart.
 * Bastion's tools reach the agent as a per-session loopback MCP server, and every call goes
 * through item/tool/call like the other providers.
 */
export class AcpAgentClient extends EventEmitter<ClientEvents> implements StoredToolsClient {
  readonly provider: AgentProvider;
  readonly #cli: AcpCliInfo;
  readonly #profile: AcpAgentProfile;
  readonly #createTransport: AcpTransportFactory;
  readonly #bridge: LoopbackMcpBridge;
  readonly #ownsBridge: boolean;
  readonly #stateDirectory: string | null;
  readonly #threads = new Map<string, ThreadRuntime>();
  readonly #threadOpenings = new Map<string, Promise<ThreadRuntime>>();
  /** The tools of the sessions replayed lately, by thread. */
  readonly #heldTools = new Map<string, HeldTools>();
  /** Sessions being loaded only for their tools, by session id. They are no open threads. */
  readonly #toolReadings = new Map<string, ThreadRuntime>();
  /** The openings that are such loads: a turn does not wait for ever for one. */
  readonly #toolsLoads = new WeakSet<Promise<ThreadRuntime>>();
  readonly #pendingServerRequests = new Map<RequestId, PendingServerRequest>();
  readonly #ledgers = new Map<string, Ledger>();
  readonly #routes = new WeakMap<ThreadRuntime, Map<string, ToolRoute>>();
  /** Models the agent reported, by its own id. */
  readonly #catalog = new Map<string, { name: string; description: string }>();
  readonly #includeDirectories: string[];
  /** Sessions already warned that some of their folders are out of the agent's reach. */
  readonly #unreachableWarned = new Set<string>();
  #transport: AcpTransport | null = null;
  #peer: AcpRpcPeer | null = null;
  #init: InitializeResponse | null = null;
  #account: AcpAccount | null = null;
  /** The method `authenticate` succeeded with after the last initialize. */
  #authenticatedWith: string | null = null;
  #running = false;
  /** The agent refused the account since it last completed a turn. */
  #refused = false;

  constructor(cli: AcpCliInfo, profile: AcpAgentProfile, options: AcpAgentClientOptions = {}) {
    super();
    this.provider = profile.provider;
    this.#cli = cli;
    this.#profile = profile;
    this.#createTransport = options.transportFactory ?? defaultAcpTransportFactory;
    this.#bridge = options.bridge ?? new LoopbackMcpBridge();
    this.#ownsBridge = !options.bridge;
    this.#stateDirectory = options.stateDirectory ?? null;
    this.#includeDirectories = profile.includeDirectoryArgs
      ? [...new Set(options.includeDirectories ?? [])]
      : [];
  }

  get cli(): AcpCliInfo {
    return this.#cli;
  }

  get running(): boolean {
    return this.#running;
  }

  /** Whether any thread of this process has a turn in flight. */
  get hasActiveTurn(): boolean {
    for (const runtime of this.#threads.values()) if (runtime.activeTurn) return true;
    return false;
  }

  /** What the agent reported in initialize; null before it connected. */
  get agentCapabilities(): InitializeResponse["agentCapabilities"] | null {
    return this.#init?.agentCapabilities ?? null;
  }

  start(): void {
    this.#running = true;
  }

  async stop(): Promise<void> {
    this.#running = false;
    for (const runtime of this.#threads.values()) runtime.bridge?.dispose();
    this.#threads.clear();
    this.#threadOpenings.clear();
    this.#toolReadings.clear();
    for (const threadId of [...this.#heldTools.keys()]) this.#takeHeldTools(threadId);
    for (const pending of this.#pendingServerRequests.values()) {
      pending.reject(new Error(`${this.#profile.label} session stopped.`));
    }
    this.#pendingServerRequests.clear();
    const peer = this.#peer;
    const transport = this.#transport;
    this.#peer = null;
    this.#transport = null;
    peer?.close();
    if (transport) await transport.close().catch(() => undefined);
    if (this.#ownsBridge) await this.#bridge.close().catch(() => undefined);
    // The end of a turn is announced before it is saved: whoever starts next must find it.
    if (this.#stateDirectory) await ledgersSettled(this.#stateDirectory);
  }

  async request<T>(method: string, params: unknown): Promise<T> {
    if (!this.#running) throw new Error(`${this.#profile.label} is not running.`);
    try {
      return (await this.#dispatch(method, params)) as T;
    } catch (error) {
      if (error instanceof AcpConnectionClosedError) this.#fail(error);
      throw this.#explain(error);
    }
  }

  notify(): void {
    // ACP has no initialized notification.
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

  /**
   * The tool calls and results of a stored session, from the history session/load replays. ACP
   * gives them no times. The session the agent is on is never loaded for this, because a turn waits
   * for an opening under way: only what its last opening replayed is given, once, and otherwise
   * `later`. An earlier session is loaded apart from the open threads, so nothing of it reaches the
   * conversation on screen, the models or the person. An agent that replays nothing gives `later`:
   * nothing says then that the session holds no tools.
   */
  async readStoredTools(
    threadId: string,
    options: { current: boolean },
  ): Promise<StoredToolsReading> {
    for (;;) {
      const held = this.#takeHeldTools(threadId);
      if (held) return { state: "read", turns: held };
      const canLoad = this.#init?.agentCapabilities?.loadSession === true;
      if (options.current || !this.#running || !this.#peer || !canLoad) return { state: "later" };
      const opening = this.#threadOpenings.get(threadId);
      if (!opening) break;
      await opening.catch(() => undefined);
    }
    // Open with its tools: loading it again without them would take them from it.
    if (this.#threads.get(threadId)?.config) return { state: "later" };
    const reading = this.#loadForTools(threadId);
    // A normal opening waits for it: two replays of one session at once would mix.
    this.#toolsLoads.add(reading);
    this.#threadOpenings.set(threadId, reading);
    try {
      const { replayedTools, transcript } = await reading;
      return replayedTools && transcript.length
        ? { state: "read", turns: storedTurns(transcript, replayedTools) }
        : { state: "later" };
    } catch (error) {
      const cwd = this.#ledgers.get(threadId)?.cwd ?? homedir();
      if (isMissingSession(error, this.#profile, cwd)) return { state: "gone" };
      throw error;
    } finally {
      if (this.#threadOpenings.get(threadId) === reading) this.#threadOpenings.delete(threadId);
    }
  }

  /** Loads a session that is not open, without tools or a config, for the tools of its replay. */
  async #loadForTools(threadId: string): Promise<ThreadRuntime> {
    const peer = this.#requirePeer();
    const runtime = this.#newRuntime(threadId, null);
    await this.#readLedger(threadId);
    const ledger = this.#ledgers.get(threadId);
    const sessionId = ledger?.sessionId ?? threadId;
    runtime.sessionId = sessionId;
    runtime.replaying = true;
    runtime.replayedTools = newReplayedTools();
    this.#toolReadings.set(sessionId, runtime);
    try {
      await peer.request("session/load", {
        sessionId,
        cwd: ledger?.cwd ?? homedir(),
        mcpServers: [],
      });
      this.#mapReplay(runtime);
      return runtime;
    } finally {
      runtime.replaying = false;
      if (this.#toolReadings.get(sessionId) === runtime) this.#toolReadings.delete(sessionId);
    }
  }

  /** Keeps the tools an opening replayed until they are read, or for ten minutes. */
  #holdReplayedTools(runtime: ThreadRuntime): void {
    const { replayedTools, transcript } = runtime;
    runtime.replayedTools = null;
    if (!replayedTools || !transcript.length) return;
    this.#takeHeldTools(runtime.id);
    const timer = setTimeout(() => this.#heldTools.delete(runtime.id), REPLAYED_TOOLS_KEPT_MS);
    timer.unref();
    this.#heldTools.set(runtime.id, { turns: storedTurns(transcript, replayedTools), timer });
  }

  /** The tools kept of a thread, which are let go. */
  #takeHeldTools(threadId: string): StoredTurn[] | null {
    const held = this.#heldTools.get(threadId);
    if (!held) return null;
    clearTimeout(held.timer);
    this.#heldTools.delete(threadId);
    return held.turns;
  }

  /**
   * Answers one prompt in a session of its own with no Bastion tools; the agent's own tools are
   * refused permission. Used by the guided creation of an agent.
   */
  async generateOnce(request: AcpGenerateOnceRequest): Promise<string> {
    if (!this.#running) throw new Error(`${this.#profile.label} is not running.`);
    const peer = this.#requirePeer();
    const response = await peer
      .request("session/new", { cwd: request.cwd, mcpServers: [] })
      .catch((error: unknown) => {
        throw this.#explain(error);
      });
    const sessionId = getString(response, "sessionId");
    if (!sessionId) throw new Error(`${this.#profile.label} did not open a session.`);
    const runtime = this.#newRuntime(sessionId, null);
    runtime.oneShot = true;
    this.#threads.set(sessionId, runtime);
    const abort = () => peer.notify("session/cancel", { sessionId });
    request.signal?.addEventListener("abort", abort, { once: true });
    try {
      this.#readModels(runtime, response);
      await this.#applyModel(runtime, request.model);
      // Stopped while the session was being opened: the prompt would be paid for and thrown away.
      if (request.signal?.aborted) {
        throw new Error(`${this.#profile.label} generation was stopped.`);
      }
      const result = await peer.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: wrapInstructions(request.system, request.prompt) }],
      });
      if (request.signal?.aborted || getString(result, "stopReason") === "cancelled") {
        throw new Error(`${this.#profile.label} generation was stopped.`);
      }
      return runtime.oneShotText.join("");
    } finally {
      request.signal?.removeEventListener("abort", abort);
      this.#threads.delete(sessionId);
      await this.#closeSession(sessionId);
    }
  }

  async #dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "initialize":
        await this.#connect();
        return {};
      case "account/read":
        return this.#readAccount();
      case "account/rateLimits/read":
        return { rateLimits: null, rateLimitsByLimitId: null };
      case "account/usage/read":
        // ACP reports a session's context use, not the account's quota.
        return { limits: [this.#unavailableUsage()] };
      case "model/list":
        return { data: this.#listModels() };
      case "plugin/list":
        return { marketplaces: [] };
      case "thread/start": {
        const runtime = await this.#startSession(readThreadConfig(params));
        return { thread: { id: runtime.id } };
      }
      case "thread/resume": {
        const threadId = requiredString(params, "threadId");
        await this.#openThread(threadId, readThreadConfig(params));
        const sessionReplaced = await this.#reportReplacement(threadId);
        return { thread: { id: threadId }, ...(sessionReplaced ? { sessionReplaced } : {}) };
      }
      case "thread/read":
        return this.#readThread(requiredString(params, "threadId"));
      case "turn/start":
        return this.#startTurn(params);
      case "turn/interrupt": {
        const runtime = this.#requireThread(requiredString(params, "threadId"));
        if (runtime.activeTurn)
          this.#requirePeer().notify("session/cancel", { sessionId: runtime.sessionId });
        return {};
      }
      case "thread/compact/start":
        // The agent manages its own context compaction.
        return {};
      default:
        throw new Error(`${this.#profile.label} adapter does not implement ${method}.`);
    }
  }

  async #connect(): Promise<void> {
    const includeArgs = this.#includeDirectories.flatMap(
      (directory) => this.#profile.includeDirectoryArgs?.(directory) ?? [],
    );
    const cli = includeArgs.length
      ? {
          ...this.#cli,
          args: this.#profile.directoryArgsFirst
            ? [...includeArgs, ...this.#cli.args]
            : [...this.#cli.args, ...includeArgs],
        }
      : this.#cli;
    const transport = this.#createTransport(cli, this.#profile.env);
    this.#transport = transport;
    const peer = new AcpRpcPeer(transport, {
      request: (method, params) => this.#handleAgentRequest(method, params),
      notification: (method, params) => this.#handleAgentNotification(method, params),
      closed: (error) => {
        if (this.#peer === peer) this.#fail(error);
      },
      invalid: () =>
        this.emit("diagnostic", `${this.#profile.label} wrote a line that is not ACP JSON-RPC.`),
    });
    this.#peer = peer;
    transport.onExit((error) => {
      if (this.#peer === peer) peer.close(error);
    });
    const response = (await peer.request("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "bastion", title: APP_NAME, version: "1" },
    })) as InitializeResponse;
    if (response?.protocolVersion !== ACP_PROTOCOL_VERSION) {
      throw new CodexCliError(
        `${this.#profile.label} CLI ${this.#cli.version} speaks ACP version ${String(response?.protocolVersion)}, which this ${APP_NAME} version does not support.`,
        "outdated",
      );
    }
    this.#init = response;
    this.#authenticatedWith = null;
    const method = this.#profile.authenticateWith?.(response.authMethods ?? []);
    if (method) {
      try {
        await peer.request("authenticate", method);
        this.#authenticatedWith = method.methodId;
      } catch (error) {
        if (error instanceof AcpConnectionClosedError) throw error;
        // Signed out: account/read reports it.
        this.emit("diagnostic", `${this.#profile.label} authentication failed.`);
      }
    }
  }

  #requirePeer(): AcpRpcPeer {
    if (!this.#peer || !this.#init) throw new Error(`${this.#profile.label} is not initialized.`);
    return this.#peer;
  }

  async #readAccount(): Promise<unknown> {
    const peer = this.#requirePeer();
    let account: AcpAccount | null | undefined;
    if (this.#init?.agentCapabilities?.auth?.status) {
      const status = await peer.request("auth/status", {});
      const state = getString(status, "state");
      if (state === "unauthenticated") {
        account = null;
      } else {
        const accounts =
          isRecord(status) && Array.isArray(status.accounts)
            ? status.accounts.filter(isRecord)
            : [];
        const active = accounts.find((entry) => entry.active === true) ?? accounts[0];
        account = active
          ? {
              email: typeof active.email === "string" ? active.email : null,
              label: typeof active.label === "string" ? active.label : null,
            }
          : ((await this.#profile.readAccount?.(this.#cli, this.#authContext())) ?? {
              email: null,
              label: null,
            });
      }
    } else {
      account = await this.#profile.readAccount?.(this.#cli, this.#authContext());
    }
    this.#account = account ?? null;
    if (account === null) return { account: null, requiresOpenaiAuth: false };
    return {
      account: {
        type: this.provider,
        email: account?.email ?? null,
        login: null,
        host: null,
        planType: account?.label ?? null,
      },
      requiresOpenaiAuth: false,
    };
  }

  #authContext(): AcpAuthContext {
    return {
      authMethods: this.#init?.authMethods ?? [],
      authenticatedWith: this.#authenticatedWith,
    };
  }

  #listModels(): unknown[] {
    const models = new Map<string, { name: string; description: string }>();
    const auto = this.#profile.autoModel;
    models.set(auto.id, { name: auto.name, description: auto.description });
    const source = this.#catalog.size
      ? [...this.#catalog].map(([id, info]) => ({ id, ...info }))
      : this.#profile.defaultModels;
    for (const model of source) {
      if (!models.has(model.id))
        models.set(model.id, { name: model.name, description: model.description });
    }
    return [...models].map(([id, info]) => ({
      model: `${this.#profile.modelPrefix}${id}`,
      displayName: info.name || id,
      description: info.description,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
    }));
  }

  #unavailableUsage(): AccountUsageLimit {
    return {
      id: this.provider,
      provider: this.provider,
      state: "unavailable",
      primary: null,
      secondary: null,
    };
  }

  // ── Sessions ──────────────────────────────────────────────────────────────

  #newRuntime(id: string, config: ThreadConfig | null): ThreadRuntime {
    return {
      id,
      sessionId: id,
      config,
      bridge: null,
      activeTurn: null,
      transcript: [],
      replaying: false,
      replayedTools: null,
      models: { mode: null, configId: null, current: null },
      mcpServerName: MCP_BRIDGE_SERVER_NAME,
      oneShot: false,
      oneShotText: [],
      earlierToolCalls: new Set(),
      context: null,
    };
  }

  async #startSession(config: ThreadConfig, keepThreadId?: string): Promise<ThreadRuntime> {
    const peer = this.#requirePeer();
    // The session id comes from the agent; tools are bound to the runtime before it exists.
    const runtime = this.#newRuntime(keepThreadId ?? "", config);
    const bridge = await this.#registerTools(runtime, config);
    try {
      const response = await peer.request("session/new", {
        cwd: config.cwd,
        mcpServers: bridge ? [bridge.server] : [],
        ...this.#sessionExtras(runtime, config),
      });
      const sessionId = getString(response, "sessionId");
      if (!sessionId) throw new Error(`${this.#profile.label} did not open a session.`);
      const replaced = keepThreadId ? this.#ledgers.get(keepThreadId) : undefined;
      runtime.id = keepThreadId ?? sessionId;
      runtime.sessionId = sessionId;
      runtime.bridge = bridge;
      this.#threads.get(runtime.id)?.bridge?.dispose();
      this.#threads.set(runtime.id, runtime);
      this.#ledgers.set(runtime.id, {
        ...(keepThreadId
          ? {
              sessionId,
              // Lost again before it was said: what was last known is still the first one.
              unreportedSessionId:
                replaced?.unreportedSessionId ?? replaced?.sessionId ?? keepThreadId,
            }
          : {}),
        cwd: config.cwd,
        instructions: this.#nativeSystemPrompt()
          ? digest(this.#instructions(runtime, config))
          : null,
        // A replaced session keeps the ids of the turns sent before, for nothing but the record.
        turns: replaced?.turns ?? [],
      });
      await this.#saveLedger(runtime.id);
      this.#warnUnreachable(runtime, config);
      this.#readModels(runtime, response);
      if (config.model) await this.#applyModel(runtime, config.model);
      return runtime;
    } catch (error) {
      bridge?.dispose();
      throw error;
    }
  }

  /** Opens the thread's session, or a new one when the agent no longer has it. */
  async #openThread(threadId: string, config: ThreadConfig): Promise<void> {
    const existing = this.#threads.get(threadId);
    if (existing?.config && existing.bridge) {
      // Already open with tools: take the current instructions, tools and model in place.
      if (existing.activeTurn) return;
      existing.config = config;
      existing.bridge.update(this.#bridgeTools(existing, config), this.#bridgeHandler(existing));
      if (config.model) await this.#applyModel(existing, config.model);
      return;
    }
    try {
      await this.#loadRuntime(threadId, config);
    } catch (error) {
      if (!isMissingSession(error, this.#profile, config.cwd)) throw error;
      // Its first turn failed before anything was saved, or its files were removed: the thread
      // continues in a new session, which has none of the earlier history: AgentService sends what
      // was said so far with its next message (`#reportReplacement` tells it and the person).
      await this.#startSession(config, threadId);
    }
  }

  /**
   * What the answer to `thread/resume` says, once, when a new session replaced a lost one: in this
   * resume, or in an earlier one that failed before it could answer. Null when there is nothing
   * to say.
   */
  async #reportReplacement(threadId: string): Promise<AcpSessionReplaced | null> {
    const ledger = this.#ledgers.get(threadId);
    const previousSessionId = ledger?.unreportedSessionId;
    if (!ledger?.sessionId || !previousSessionId) return null;
    const { sessionId } = ledger;
    delete ledger.unreportedSessionId;
    await this.#saveLedger(threadId);
    this.emit("notification", {
      method: "warning",
      params: {
        threadId,
        message: `${this.#profile.label} no longer had this conversation; it continues in a new session, which gets what was said so far from Bastion.`,
      },
    });
    return { sessionId, previousSessionId };
  }

  async #loadRuntime(threadId: string, config: ThreadConfig | null): Promise<ThreadRuntime> {
    // One at a time, also when several waited for the same one.
    for (
      let pending = this.#threadOpenings.get(threadId);
      pending;
      pending = this.#threadOpenings.get(threadId)
    ) {
      if (!this.#toolsLoads.has(pending)) await pending.catch(() => undefined);
      else if (!(await settlesWithin(pending, TOOLS_LOAD_WAIT_MS))) {
        // Given up: what the agent says of the session from here on is for the opening.
        if (this.#threadOpenings.get(threadId) === pending) this.#threadOpenings.delete(threadId);
        for (const [sessionId, { id }] of this.#toolReadings) {
          if (id === threadId) this.#toolReadings.delete(sessionId);
        }
      }
      const opened = this.#threads.get(threadId);
      // To read a thread that was opened meanwhile, it must not lose its tools to another load.
      if (!config && opened && !this.#threadOpenings.has(threadId)) return opened;
    }
    const opening = this.#loadSession(threadId, config);
    this.#threadOpenings.set(threadId, opening);
    try {
      return await opening;
    } finally {
      if (this.#threadOpenings.get(threadId) === opening) this.#threadOpenings.delete(threadId);
    }
  }

  /** Loads a saved session (replaying its history) or resumes it, with the current tools. */
  async #loadSession(threadId: string, config: ThreadConfig | null): Promise<ThreadRuntime> {
    const peer = this.#requirePeer();
    const capabilities = this.#init?.agentCapabilities;
    const canLoad = capabilities?.loadSession === true;
    const canResume = Boolean(capabilities?.sessionCapabilities?.resume);
    if (!canLoad && !canResume) {
      throw new Error(
        `Session not found: ${this.#profile.label} cannot continue a saved conversation.`,
      );
    }
    const previous = this.#threads.get(threadId);
    const runtime = this.#newRuntime(threadId, config);
    const bridge = config ? await this.#registerTools(runtime, config) : null;
    runtime.bridge = bridge;
    await this.#readLedger(threadId);
    const cwd =
      config?.cwd ?? previous?.config?.cwd ?? this.#ledgers.get(threadId)?.cwd ?? homedir();
    try {
      this.#threads.set(threadId, runtime);
      previous?.bridge?.dispose();
      runtime.sessionId = this.#ledgers.get(threadId)?.sessionId ?? threadId;
      let response: unknown;
      if (canLoad) {
        runtime.replaying = true;
        // Live capture follows a person's agent only, and so does what is recovered.
        if (!config || isPersonAgent(config)) runtime.replayedTools = newReplayedTools();
        response = await peer.request("session/load", {
          sessionId: runtime.sessionId,
          cwd,
          mcpServers: bridge ? [bridge.server] : [],
          ...(config ? this.#sessionExtras(runtime, config) : {}),
        });
        runtime.replaying = false;
        this.#mapReplay(runtime);
        this.#holdReplayedTools(runtime);
      } else {
        response = await peer.request("session/resume", {
          sessionId: runtime.sessionId,
          cwd,
          mcpServers: bridge ? [bridge.server] : [],
          ...(config ? this.#sessionExtras(runtime, config) : {}),
        });
        // A resumed session does not replay; only turns seen in this run are known.
        runtime.transcript = previous?.transcript ?? [];
        rememberToolCalls(runtime, previous?.earlierToolCalls ?? []);
      }
      if (config) this.#warnUnreachable(runtime, config);
      this.#readModels(runtime, response);
      if (config?.model) await this.#applyModel(runtime, config.model);
      return runtime;
    } catch (error) {
      runtime.replaying = false;
      if (this.#threads.get(threadId) === runtime) this.#threads.delete(threadId);
      bridge?.dispose();
      throw error;
    }
  }

  #sessionExtras(runtime: ThreadRuntime, config: ThreadConfig): Record<string, unknown> {
    const capabilities = this.#init?.agentCapabilities?.sessionCapabilities;
    return {
      ...(capabilities?.additionalDirectories && config.additionalDirectories.length
        ? { additionalDirectories: config.additionalDirectories }
        : {}),
      ...(this.#nativeSystemPrompt() && config.developerInstructions
        ? {
            systemPrompt: {
              mode: "append",
              content: [{ type: "text", text: this.#instructions(runtime, config) }],
            },
          }
        : {}),
    };
  }

  /**
   * The thread's folders the agent cannot reach: it takes no additionalDirectories and they were
   * not given to the CLI at start.
   */
  #unreachableDirectories(config: ThreadConfig): string[] {
    if (this.#init?.agentCapabilities?.sessionCapabilities?.additionalDirectories) return [];
    return config.additionalDirectories.filter(
      (directory) => !this.#includeDirectories.includes(directory),
    );
  }

  /** Says once per session which folders are out of the agent's reach, instead of dropping them. */
  #warnUnreachable(runtime: ThreadRuntime, config: ThreadConfig): void {
    const unreachable = this.#unreachableDirectories(config);
    if (!unreachable.length || this.#unreachableWarned.has(runtime.sessionId)) return;
    this.#unreachableWarned.add(runtime.sessionId);
    const message = `${this.#profile.label} reaches only this agent's folder; it cannot open ${unreachable.join(", ")}.`;
    this.emit("diagnostic", message);
    this.emit("notification", { method: "warning", params: { threadId: runtime.id, message } });
  }

  /** The agent's instructions, with how its Bastion tools and folders look in this session. */
  #instructions(runtime: ThreadRuntime, config: ThreadConfig): string {
    const server = runtime.mcpServerName;
    const shown = (tool: string) => this.#profile.mcpToolName?.(server, tool) ?? tool;
    const unreachable = this.#unreachableDirectories(config);
    return [
      config.developerInstructions,
      `In this session, ${APP_NAME} tools named namespace.tool in these instructions come from the MCP server "${server}" and you call them as ${shown("namespace__tool")} (for example openbot.send_message is ${shown("openbot__send_message")}).${config.toolProfile === "agent" ? ` To ask the person a question, use ${shown(ASK_USER_TOOL)}.` : ""}`,
      unreachable.length
        ? `Only your workspace (${[config.cwd, ...this.#includeDirectories].join(", ")}) is reachable in this session; ${unreachable.join(", ")} cannot be opened here.`
        : "",
      this.#profile.sessionInstructions?.(sessionMemory(config)) ?? "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  #nativeSystemPrompt(): boolean {
    return Boolean(this.#init?.agentCapabilities?.sessionCapabilities?.systemPrompt);
  }

  async #closeSession(sessionId: string): Promise<void> {
    const sessions = this.#init?.agentCapabilities?.sessionCapabilities;
    const peer = this.#peer;
    if (!peer) return;
    if (sessions?.close) await peer.request("session/close", { sessionId }).catch(() => undefined);
    if (sessions?.delete)
      await peer.request("session/delete", { sessionId }).catch(() => undefined);
  }

  // ── Models ────────────────────────────────────────────────────────────────

  #readModels(runtime: ThreadRuntime, response: unknown): void {
    if (!isRecord(response)) return;
    // Agents on the earlier unstable API (Gemini CLI) report `models`; newer ones a config option.
    const models = isRecord(response.models) ? response.models : null;
    if (models && Array.isArray(models.availableModels)) {
      runtime.models.mode = "unstable";
      runtime.models.current =
        typeof models.currentModelId === "string" ? models.currentModelId : null;
      this.#catalog.clear();
      for (const model of models.availableModels.filter(isRecord)) {
        if (typeof model.modelId !== "string") continue;
        this.#catalog.set(model.modelId, {
          name: typeof model.name === "string" ? model.name : model.modelId,
          description: typeof model.description === "string" ? model.description : "",
        });
      }
      return;
    }
    const options = Array.isArray(response.configOptions)
      ? response.configOptions.filter(isRecord)
      : [];
    const option = options.find((entry) => entry.category === "model" && entry.type === "select");
    if (!option || typeof option.id !== "string") return;
    runtime.models.mode = "config";
    runtime.models.configId = option.id;
    runtime.models.current = typeof option.currentValue === "string" ? option.currentValue : null;
    this.#catalog.clear();
    const values = Array.isArray(option.options) ? option.options.filter(isRecord) : [];
    for (const entry of values.flatMap((value) =>
      Array.isArray(value.options) ? value.options.filter(isRecord) : [value],
    )) {
      if (typeof entry.value !== "string") continue;
      this.#catalog.set(entry.value, {
        name: typeof entry.name === "string" ? entry.name : entry.value,
        description: typeof entry.description === "string" ? entry.description : "",
      });
    }
  }

  /**
   * Selects a model in the session. A model the agent does not offer runs on its automatic
   * selection; a selection the agent refuses leaves its own model, with a warning.
   */
  async #applyModel(runtime: ThreadRuntime, qualified: string): Promise<void> {
    if (!runtime.models.mode) return;
    let model = qualified.startsWith(this.#profile.modelPrefix)
      ? qualified.slice(this.#profile.modelPrefix.length)
      : qualified;
    if (this.#catalog.size && !this.#catalog.has(model)) {
      if (!this.#catalog.has(this.#profile.autoModel.id)) return;
      model = this.#profile.autoModel.id;
    }
    if (runtime.models.current === model) return;
    // Another model counts the same context differently. The readings are let go before the
    // request, for one that comes while it is answered, and again once the model changed.
    const readings = runtime.context;
    runtime.context = null;
    try {
      if (runtime.models.mode === "unstable") {
        await this.#requirePeer().request("session/set_model", {
          sessionId: runtime.sessionId,
          modelId: model,
        });
      } else {
        await this.#requirePeer().request("session/set_config_option", {
          sessionId: runtime.sessionId,
          configId: runtime.models.configId,
          value: model,
        });
      }
      runtime.models.current = model;
      runtime.models.announced = undefined;
      runtime.context = null;
    } catch (error) {
      // The agent kept its model, so what it had said still counts.
      runtime.context ??= readings;
      if (error instanceof AcpConnectionClosedError) throw error;
      this.emit("notification", {
        method: "warning",
        params: {
          threadId: runtime.id,
          message: `${this.#profile.label} kept its own model: ${asError(error).message}`,
        },
      });
    }
  }

  // ── Turns ─────────────────────────────────────────────────────────────────

  async #startTurn(params: unknown): Promise<unknown> {
    const threadId = requiredString(params, "threadId");
    const runtime = this.#requireThread(threadId);
    if (runtime.activeTurn)
      throw new Error(`The ${this.#profile.label} thread already has an active turn.`);
    const peer = this.#requirePeer();

    const requestedModel = getString(params, "model");
    if (requestedModel && runtime.config && requestedModel !== runtime.config.model) {
      await this.#applyModel(runtime, requestedModel);
      runtime.config.model = requestedModel;
    }

    const turnId = getString(params, "clientUserMessageId") ?? randomUUID();
    const userText = readInputText(params);
    const ledger = this.#ledgers.get(threadId) ?? { instructions: null, turns: [] };
    this.#ledgers.set(threadId, ledger);
    const config = runtime.config;
    const instructions = config?.developerInstructions ? this.#instructions(runtime, config) : "";
    // Without a native system prompt, the instructions travel with the first prompt the session
    // gets after they changed (or after Bastion first opened it), until a turn completes with them.
    const instructionsDigest = digest(instructions);
    const sendInstructions =
      !this.#nativeSystemPrompt() && instructions && ledger.instructions !== instructionsDigest;
    const text = sendInstructions ? wrapInstructions(instructions, userText) : userText;
    const links = readInputLinks(params);
    const prompt: ContentBlock[] = [{ type: "text", text }, ...links];

    const transcript: TranscriptTurn = {
      id: turnId,
      clientId: turnId,
      userText,
      text: "",
      paragraphBreak: false,
      messageId: null,
      endedWithAnswer: false,
      status: null,
    };
    runtime.transcript.push(transcript);
    runtime.activeTurn = {
      id: turnId,
      itemId: `${turnId}:assistant`,
      text: "",
      paragraphBreak: false,
      messageId: null,
      transcript,
      toolCalls: new Map(),
    };
    const turn = runtime.activeTurn;
    // Recorded before the prompt is sent, so a reload after a crash still finds this turn.
    const sent = text.trimStart();
    ledger.turns.push({
      id: turnId,
      head: headDigest(sent),
      length: sent.length,
      ...(links.length ? { attachments: true } : {}),
    });
    await this.#saveLedger(threadId);
    this.emit("notification", {
      method: "turn/started",
      params: { threadId, turn: { id: turnId, status: "inProgress" } },
    });
    peer.request("session/prompt", { sessionId: runtime.sessionId, prompt }).then(
      (result) => {
        if (runtime.activeTurn !== turn) return;
        const stopReason = getString(result, "stopReason");
        if (stopReason === "cancelled") this.#completeTurn(runtime, "interrupted", null);
        else if (stopReason === "refusal") {
          this.#completeTurn(
            runtime,
            "failed",
            `${this.#profile.label} refused to continue this request.`,
          );
        } else {
          // Only a completed turn proves the agent kept the instructions; otherwise they travel
          // again with the next prompt.
          if (sendInstructions && this.#ledgers.get(threadId) === ledger) {
            ledger.instructions = instructionsDigest;
          }
          if (this.#refused) {
            this.#refused = false;
            this.emit("notification", {
              method: ACP_ACCOUNT_ACCEPTED,
              params: { provider: this.provider },
            });
          }
          this.#completeTurn(runtime, "completed", null);
        }
      },
      (error: unknown) => {
        // A dead agent leaves the turn to the recovery after its restart, which never repeats it.
        if (error instanceof AcpConnectionClosedError || runtime.activeTurn !== turn) return;
        this.#completeTurn(runtime, "failed", this.#explain(error).message);
      },
    );
    return { turn: { id: turnId, status: "inProgress" } };
  }

  #completeTurn(runtime: ThreadRuntime, status: TurnStatus, error: string | null): void {
    const turn = runtime.activeTurn;
    if (!turn) return;
    turn.transcript.status = status;
    // A call the agent announced and never reported as running or ended is still what it asked.
    for (const call of turn.toolCalls.values()) {
      if (!call.announced || call.reported || call.closed) continue;
      call.reported = true;
      this.#recordSafely(() => this.#emitNativeTool(runtime, turn, acpNativeToolCall(call.state)));
    }
    rememberToolCalls(runtime, turn.toolCalls.keys());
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
        params: { threadId: runtime.id, turnId: turn.id, message: error },
      });
    }
    this.emit("notification", {
      method: "turn/completed",
      params: { threadId: runtime.id, turn: { id: turn.id, status } },
    });
    runtime.activeTurn = null;
    const entry = this.#ledgers
      .get(runtime.id)
      ?.turns.find((candidate) => candidate.id === turn.id);
    if (entry) entry.status = status;
    if (runtime.config?.ephemeral) void this.#releaseEphemeral(runtime);
    else void this.#saveLedger(runtime.id);
  }

  /** An ephemeral thread (a research child) has one turn: then its session is closed. */
  async #releaseEphemeral(runtime: ThreadRuntime): Promise<void> {
    if (this.#threads.get(runtime.id) === runtime) this.#threads.delete(runtime.id);
    runtime.bridge?.dispose();
    this.#ledgers.delete(runtime.id);
    await this.#removeLedger(runtime.id);
    await this.#closeSession(runtime.sessionId);
  }

  #handleAgentNotification(method: string, params: unknown): void {
    if (!this.#running || method !== "session/update" || !isRecord(params)) return;
    const sessionId = getString(params, "sessionId");
    const runtime = this.#toolReadings.get(sessionId ?? "") ?? this.#sessionRuntime(sessionId);
    const update = isRecord(params.update) ? params.update : null;
    if (!runtime || !update) return;
    const kind = update.sessionUpdate;
    if (runtime.oneShot) {
      if (kind === "agent_message_chunk") {
        const text = contentText(update.content);
        if (text) runtime.oneShotText.push(text);
      }
      return;
    }
    if (runtime.replaying) {
      this.#replayUpdate(runtime, update);
      return;
    }
    // The context can also be compacted, or the model changed, with no turn running.
    if (kind === "usage_update") {
      this.#readContextUse(runtime, update);
      return;
    }
    if (kind === "config_option_update") {
      const model = announcedModel(update);
      if (model !== null && model !== (runtime.models.announced ?? runtime.models.current)) {
        runtime.models.announced = model;
        runtime.context = null;
      }
      return;
    }
    const turn = runtime.activeTurn;
    if (!turn) return;
    switch (kind) {
      case "agent_message_chunk": {
        const text = contentText(update.content);
        if (!text) return;
        const messageId = typeof update.messageId === "string" ? update.messageId : null;
        const newMessage =
          messageId !== null && turn.messageId !== null && messageId !== turn.messageId;
        const separator = turn.text && (turn.paragraphBreak || newMessage) ? TEXT_SEPARATOR : "";
        turn.paragraphBreak = false;
        if (messageId) turn.messageId = messageId;
        const delta = separator + text;
        turn.text += delta;
        turn.transcript.text = turn.text;
        turn.transcript.endedWithAnswer = true;
        this.emit("notification", {
          method: "item/agentMessage/delta",
          params: { threadId: runtime.id, turnId: turn.id, itemId: turn.itemId, delta },
        });
        return;
      }
      case "tool_call":
        turn.paragraphBreak = true;
        turn.transcript.endedWithAnswer = false;
        this.#recordSafely(() => this.#followToolCall(runtime, update, true));
        return;
      case "tool_call_update":
        this.#recordSafely(() => this.#followToolCall(runtime, update, true));
        return;
      case "plan":
        this.#emitPlan(runtime, turn, update);
        return;
      case "notice": {
        const text =
          typeof update.message === "string" ? update.message : contentText(update.content);
        if (text) {
          this.emit("notification", {
            method: "warning",
            params: { threadId: runtime.id, message: text },
          });
        }
        return;
      }
      default:
        return;
    }
  }

  /**
   * The session's context use (`used` of `size` tokens) after each model call. It is not passed
   * on: thread/tokenUsage/updated would start Bastion's own context compaction, which the agent
   * does itself, and account usage is the account's quota. A person's agent's readings only tell
   * a compaction: the agent announces none, but a context that held much and suddenly holds
   * little was probably compacted. It is reported in the shape Codex uses, as inferred.
   */
  #readContextUse(runtime: ThreadRuntime, update: Record<string, unknown>): void {
    if (!isPersonAgent(runtime.config)) return;
    const used = tokenCount(update.used);
    const size = tokenCount(update.size);
    // A session in use is never empty: 0 is a counter that was reset or is not known yet.
    if (!used || size === undefined) return;
    const known = runtime.context;
    if (!known || known.size !== size) {
      runtime.context = { highest: used, size };
      return;
    }
    if (known.highest < COMPACTION_MIN_TOKENS || used >= known.highest * COMPACTION_FALL) {
      known.highest = Math.max(known.highest, used);
      return;
    }
    const usedTokens = known.highest;
    known.highest = used;
    const id = randomUUID();
    this.emit("notification", {
      method: "item/completed",
      params: {
        threadId: runtime.id,
        turnId: runtime.activeTurn?.id ?? `between:${id}`,
        item: { type: "contextCompaction", id, usedTokens, postTokens: used, inferred: true },
      },
    });
  }

  /**
   * The agent's plan, whole each time, as Codex tells its own. Only in a turn of a person's agent,
   * like its tool calls. An entry without a text or a known status is left out.
   */
  #emitPlan(runtime: ThreadRuntime, turn: ActiveTurn, update: Record<string, unknown>): void {
    if (!isPersonAgent(runtime.config) || !Array.isArray(update.entries)) return;
    const plan = update.entries.flatMap((entry) => {
      const step = getString(entry, "content");
      const status = planStatus(getString(entry, "status"));
      return step && status ? [{ step, status }] : [];
    });
    // Nothing readable in it is not the same as a plan the agent emptied.
    if (update.entries.length && !plan.length) return;
    this.emit("notification", {
      method: "turn/plan/updated",
      params: { threadId: runtime.id, turnId: turn.id, plan },
    });
  }

  /**
   * Follows one of the agent's own tool calls for the agent's memory. The call is reported once
   * the agent says it runs (its input is complete by then) or how it ended, and its result when
   * it ends; a call still waiting when the turn ends is reported then. Only in a turn of a
   * person's agent: never for a research child or a workflow step, and never for Bastion's own
   * tools, which are recorded where Bastion answers them. What session/load replays never gets
   * here: it only rebuilds the transcript. An update that is not what ACP documents reports
   * nothing, nor does a change to a call this turn does not know: the late end of an earlier
   * turn's call, or one that does not say what was asked.
   */
  #followToolCall(runtime: ThreadRuntime, update: unknown, announced: boolean): void {
    const turn = runtime.activeTurn;
    if (!turn || !isPersonAgent(runtime.config)) return;
    const callId = getString(update, "toolCallId") ?? "";
    const known = turn.toolCalls.get(callId);
    if (known?.closed) return;
    if (!known && getString(update, "sessionUpdate") === "tool_call_update") {
      if (runtime.earlierToolCalls.has(callId) || !describesToolCall(update)) return;
    }
    const state = mergeAcpToolCall(known?.state, update);
    if (!state) return;
    const call = known ?? { state, announced: false, reported: false, closed: false };
    call.state = state;
    call.announced ||= announced;
    turn.toolCalls.set(state.toolCallId, call);
    // A permission request only adds what it knows (often the title) to a later update.
    if (!call.announced) return;
    const close = () => {
      call.closed = true;
      // Nothing more is read from it: what it carried (a long output) is let go.
      call.state = { toolCallId: state.toolCallId };
    };
    // A call that was reported stays the agent's own, whatever its later title mentions.
    if (!call.reported && this.#isOwnTool(runtime, state)) {
      close();
      return;
    }
    if (!call.reported && (isAcpToolCallRunning(state) || isAcpToolCallFinished(state))) {
      call.reported = true;
      this.#emitNativeTool(runtime, turn, acpNativeToolCall(state));
    }
    const result = acpNativeToolResult(state);
    if (!result) return;
    close();
    this.#emitNativeTool(runtime, turn, result);
  }

  /** The agent's memory must never fail what it watches: an update, a permission, a turn's end. */
  #recordSafely(record: () => void): void {
    try {
      record();
    } catch {
      this.emit("diagnostic", `A ${this.#profile.label} tool call could not be recorded.`);
    }
  }

  /** Whether the call is to a tool Bastion serves in the session (its MCP server, `ask_user`). */
  #isOwnTool(runtime: ThreadRuntime, state: AcpToolCallState): boolean {
    const server = runtime.mcpServerName;
    return isOwnAcpToolCall(state, {
      names: [...(this.#routes.get(runtime)?.keys() ?? []), ASK_USER_TOOL],
      server,
      // How this agent's model sees a tool of the server, and how other agents write one.
      prefixes: [this.#profile.mcpToolName?.(server, "") ?? "", `${server}__`, `mcp__${server}__`],
    });
  }

  #emitNativeTool(runtime: ThreadRuntime, turn: ActiveTurn, item: NativeToolItem): void {
    this.emit("notification", {
      method: "item/completed",
      params: { threadId: runtime.id, turnId: turn.id, item },
    });
  }

  /** Builds the transcript from the updates session/load replays. */
  #replayUpdate(runtime: ThreadRuntime, update: Record<string, unknown>): void {
    const kind = update.sessionUpdate;
    const last = runtime.transcript.at(-1);
    if (kind === "tool_call" || kind === "tool_call_update") {
      const callId = getString(update, "toolCallId");
      if (callId) rememberToolCalls(runtime, [callId]);
      this.#recordSafely(() => this.#keepReplayedTool(runtime, update));
    }
    if (kind === "user_message_chunk") {
      const text = contentText(update.content);
      if (!text) return;
      const messageId = typeof update.messageId === "string" ? update.messageId : null;
      // Chunks of one user message share its id; without ids each chunk is a message.
      if (last && !last.text && messageId !== null && last.messageId === messageId) {
        last.userText += text;
        return;
      }
      runtime.transcript.push({
        id: "",
        clientId: null,
        userText: text,
        text: "",
        paragraphBreak: false,
        messageId,
        endedWithAnswer: false,
        status: null,
      });
      return;
    }
    if (!last) return;
    if (kind === "agent_message_chunk") {
      const text = contentText(update.content);
      if (!text) return;
      const messageId = typeof update.messageId === "string" ? update.messageId : null;
      const newMessage =
        last.text !== "" &&
        messageId !== null &&
        last.messageId !== null &&
        messageId !== last.messageId;
      last.text += (last.text && (last.paragraphBreak || newMessage) ? TEXT_SEPARATOR : "") + text;
      last.paragraphBreak = false;
      if (messageId) last.messageId = messageId;
      last.endedWithAnswer = true;
    } else if (kind === "tool_call") {
      last.paragraphBreak = true;
      last.endedWithAnswer = false;
    }
  }

  /**
   * Keeps a replayed tool call for `readStoredTools`, in the shape and by the rules live capture
   * has: the call once it ran or ended, the result when it ended, and neither for an update that
   * does not say what was asked. Each is made into its text at once, so an image is never kept.
   * Unlike live, the late end of an earlier turn's call is kept, with the call it belongs to.
   */
  #keepReplayedTool(runtime: ThreadRuntime, update: Record<string, unknown>): void {
    const turn = runtime.transcript.at(-1);
    const replayed = runtime.replayedTools;
    if (!turn || !replayed) return;
    let tools = replayed.turns.get(turn);
    if (!tools) {
      tools = [];
      replayed.turns.set(turn, tools);
    }
    const callId = getString(update, "toolCallId") ?? "";
    let known = replayed.calls.get(callId);
    if (update.sessionUpdate === "tool_call") {
      // An id used again in another turn is another call.
      if (known && known.tools !== tools) {
        keepReplayedCall(known);
        known = undefined;
      }
    } else if (!known && !describesToolCall(update)) return;
    if (known?.ended) return;
    const state = mergeAcpToolCall(known?.state, update);
    if (!state) return;
    const call = known ?? { state, tools, kept: null, own: undefined, ended: false };
    call.state = state;
    replayed.calls.set(state.toolCallId, call);
    // Asked until the end: an agent may name its tool only then, and the answer to a question
    // must not be kept as the result of any other tool.
    call.own ??= ownStoredTool(state, this.#profile);
    if (call.kept && call.own) call.kept.own = call.own;
    if (isAcpToolCallRunning(state) || isAcpToolCallFinished(state)) keepReplayedCall(call);
    const result = acpNativeToolResult(state);
    if (!result) return;
    call.tools.push(storedTool(result, call.own));
    call.ended = true;
    // Nothing more is read from it: what it carried is let go.
    call.state = { toolCallId: state.toolCallId };
  }

  /**
   * Gives replayed turns the ids Bastion sent them with, and shows each as it was sent: without
   * Bastion's instructions or what the agent appended (attached files).
   */
  #mapReplay(runtime: ThreadRuntime): void {
    const ledger = this.#ledgers.get(runtime.id);
    let cursor = 0;
    for (const [index, turn] of runtime.transcript.entries()) {
      const offset = ledger
        ? ledger.turns.slice(cursor).findIndex((entry) => replayMatches(entry, turn.userText))
        : -1;
      if (ledger && offset >= 0) {
        const entry = ledger.turns[cursor + offset];
        cursor += offset + 1;
        turn.id = entry.id;
        turn.clientId = entry.id;
        // A turn without a recorded end ran while nobody watched it: it never finished, whatever
        // text it ended with.
        turn.status = entry.status ?? "interrupted";
        if (entry.length !== undefined) {
          turn.userText = turn.userText.trimStart().slice(0, entry.length);
        }
      } else {
        turn.id = `${runtime.id}:turn:${index}`;
      }
      turn.userText = stripInstructions(turn.userText);
    }
  }

  async #readThread(threadId: string): Promise<ThreadResponse> {
    const runtime = this.#threads.get(threadId) ?? (await this.#loadRuntime(threadId, null));
    const turns: NonNullable<ThreadResponse["thread"]["turns"]> = [];
    for (const turn of runtime.transcript) {
      const items: NonNullable<(typeof turns)[number]["items"]> = [
        {
          id: turn.id,
          type: "userMessage",
          clientId: turn.clientId,
          content: [{ type: "text", text: turn.userText }],
        },
      ];
      if (turn.text)
        items.push({ id: `${turn.id}:assistant`, type: "agentMessage", text: turn.text });
      turns.push({
        id: turn.id,
        // A turn without a final answer did not finish; never report it as completed.
        status:
          runtime.activeTurn?.id === turn.id
            ? "inProgress"
            : (turn.status ?? (turn.endedWithAnswer ? "completed" : "interrupted")),
        items,
      });
    }
    return { thread: { id: threadId, turns } };
  }

  // ── Requests from the agent ───────────────────────────────────────────────

  async #handleAgentRequest(method: string, params: unknown): Promise<unknown> {
    if (method === "session/request_permission") return this.#answerPermission(params);
    throw new AcpRequestError(`${APP_NAME} does not provide ${method}.`, METHOD_NOT_FOUND);
  }

  /** Bastion agents run with full access: a tool permission is approved once, as for Copilot. */
  #answerPermission(params: unknown): RequestPermissionResponse {
    const runtime = this.#sessionRuntime(getString(params, "sessionId"));
    const options = (
      isRecord(params) && Array.isArray(params.options) ? params.options : []
    ).filter(isRecord) as PermissionOption[];
    const reject = (): RequestPermissionResponse => {
      const option = options.find((candidate) => candidate.kind === "reject_once");
      return option
        ? { outcome: { outcome: "selected", optionId: option.optionId } }
        : { outcome: { outcome: "cancelled" } };
    };
    if (!runtime || runtime.oneShot) return reject();
    const toolCall = isRecord(params) && isRecord(params.toolCall) ? params.toolCall : {};
    this.#recordSafely(() => this.#followToolCall(runtime, toolCall, false));
    const refusal = this.#profile.refusePermission?.(toolCall);
    if (refusal) {
      this.emit("diagnostic", refusal);
      this.emit("notification", {
        method: "warning",
        params: { threadId: runtime.id, message: refusal },
      });
      return reject();
    }
    const allow =
      options.find((option) => option.kind === "allow_once") ??
      options.find((option) => option.kind === "allow_always");
    return allow
      ? { outcome: { outcome: "selected", optionId: allow.optionId } }
      : { outcome: { outcome: "cancelled" } };
  }

  // ── Bastion tools over MCP ────────────────────────────────────────────────

  async #registerTools(
    runtime: ThreadRuntime,
    config: ThreadConfig,
  ): Promise<McpBridgeRegistration | null> {
    const mcp = this.#init?.agentCapabilities?.mcpCapabilities;
    const tools = this.#bridgeTools(runtime, config);
    if (!tools.length) return null;
    if (!mcp?.http && !this.#profile.httpMcpWithoutCapability) {
      this.emit(
        "diagnostic",
        `${this.#profile.label} does not accept HTTP MCP servers; ${APP_NAME} tools are unavailable.`,
      );
      return null;
    }
    runtime.mcpServerName = await this.#mcpServerName(config.cwd);
    return this.#bridge.register(tools, this.#bridgeHandler(runtime), runtime.mcpServerName);
  }

  /**
   * "bastion", unless the person configured a server by that name for the agent: theirs stays,
   * and Bastion's takes a free name. No underscore: Gemini CLI reads `mcp_<server>_<tool>` up to
   * the first one.
   */
  async #mcpServerName(cwd: string): Promise<string> {
    let taken: string[] = [];
    try {
      taken = (await this.#profile.configuredMcpServerNames?.(cwd)) ?? [];
    } catch {
      // Unreadable settings: the default name.
    }
    if (!taken.includes(MCP_BRIDGE_SERVER_NAME)) return MCP_BRIDGE_SERVER_NAME;
    let name = `${MCP_BRIDGE_SERVER_NAME}-app`;
    for (let index = 2; taken.includes(name); index += 1) {
      name = `${MCP_BRIDGE_SERVER_NAME}-app-${index}`;
    }
    this.emit(
      "diagnostic",
      `${this.#profile.label} already has an MCP server named "${MCP_BRIDGE_SERVER_NAME}"; ${APP_NAME} tools use "${name}".`,
    );
    return name;
  }

  #bridgeTools(runtime: ThreadRuntime, config: ThreadConfig): McpBridgeTool[] {
    const routes = new Map<string, ToolRoute>();
    const tools: McpBridgeTool[] = [];
    const add = (namespace: string | null, value: unknown) => {
      if (!isRecord(value) || typeof value.name !== "string") return;
      const name = acpToolName(namespace, value.name);
      if (routes.has(name) || name === ASK_USER_TOOL) return;
      routes.set(name, { namespace, tool: value.name });
      tools.push({
        name,
        ...(typeof value.description === "string" ? { description: value.description } : {}),
        inputSchema: isRecord(value.inputSchema)
          ? value.inputSchema
          : { type: "object", properties: {} },
      });
    };
    for (const descriptor of config.dynamicTools) {
      if (!isRecord(descriptor)) continue;
      if (descriptor.type === "namespace" && typeof descriptor.name === "string") {
        for (const tool of Array.isArray(descriptor.tools) ? descriptor.tools : []) {
          add(descriptor.name, tool);
        }
      } else {
        add(null, descriptor);
      }
    }
    // The agent's own question tool is off in ACP mode; Bastion offers one. A research child
    // never asks the person. ACP has no way to turn off an agent's own sub-agents (Gemini CLI's
    // invoke_agent and its built-in agents), so a research child may still delegate within its
    // one turn; they use the agent's own tools, never Bastion's.
    if (config.toolProfile === "agent") {
      tools.push({
        name: ASK_USER_TOOL,
        description:
          "Ask the person a question and wait for the answer. Use it only when you cannot continue without their decision.",
        inputSchema: {
          type: "object",
          properties: {
            question: { type: "string", description: "The question to ask." },
            choices: {
              type: "array",
              items: { type: "string" },
              description: "Optional answers to choose from.",
            },
          },
          required: ["question"],
        },
      });
    }
    this.#routes.set(runtime, routes);
    return tools;
  }

  #bridgeHandler(runtime: ThreadRuntime): McpBridgeCallHandler {
    return async (name, args) => {
      if (name === ASK_USER_TOOL) return this.#askUser(runtime, args);
      const route = this.#routes.get(runtime)?.get(name);
      if (!route) return toolFailure(`Unknown tool: ${name}`);
      try {
        const result = await this.#callServerRequest("item/tool/call", {
          threadId: runtime.id,
          turnId: runtime.activeTurn?.id ?? randomUUID(),
          callId: randomUUID(),
          namespace: route.namespace,
          tool: route.tool,
          arguments: args ?? {},
        });
        return mcpToolResult(result);
      } catch (error) {
        return toolFailure(asError(error).message);
      }
    };
  }

  async #askUser(runtime: ThreadRuntime, args: unknown): Promise<McpBridgeToolResult> {
    const question =
      getString(args, "question") ?? `${this.#profile.label} needs more information.`;
    const choices =
      isRecord(args) && Array.isArray(args.choices)
        ? args.choices.filter((value): value is string => typeof value === "string")
        : [];
    try {
      const result = await this.#callServerRequest("item/tool/requestUserInput", {
        threadId: runtime.id,
        turnId: runtime.activeTurn?.id ?? randomUUID(),
        itemId: randomUUID(),
        questions: [
          {
            id: "question-0",
            header: "Question",
            question,
            options: choices.length
              ? choices.map((label) => ({ label, description: "" }))
              : undefined,
          },
        ],
      });
      const answers = isRecord(result) && isRecord(result.answers) ? result.answers : {};
      const entry = answers["question-0"];
      const values = isRecord(entry) && Array.isArray(entry.answers) ? entry.answers : [];
      const answer = values
        .filter((value): value is string => typeof value === "string")
        .join(", ");
      return { content: [{ type: "text", text: answer || "(no answer)" }] };
    } catch (error) {
      return toolFailure(asError(error).message);
    }
  }

  #callServerRequest(method: string, params: unknown): Promise<unknown> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      this.#pendingServerRequests.set(id, { resolve, reject });
      this.emit("request", { id, method, params });
    });
  }

  // ── Turn ledger ───────────────────────────────────────────────────────────

  #ledgerPath(sessionId: string): string | null {
    if (!this.#stateDirectory) return null;
    return acpLedgerPath(this.#stateDirectory, sessionId);
  }

  async #readLedger(sessionId: string): Promise<void> {
    if (this.#ledgers.has(sessionId)) return;
    const path = this.#ledgerPath(sessionId);
    if (!path) return;
    try {
      // A client whose agent just exited may still be saving it.
      await ledgerWork.get(path);
      const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
      if (!isRecord(parsed) || !Array.isArray(parsed.turns)) return;
      this.#ledgers.set(sessionId, {
        ...(typeof parsed.cwd === "string" ? { cwd: parsed.cwd } : {}),
        ...(typeof parsed.sessionId === "string" ? { sessionId: parsed.sessionId } : {}),
        ...(typeof parsed.unreportedSessionId === "string"
          ? { unreportedSessionId: parsed.unreportedSessionId }
          : {}),
        instructions: typeof parsed.instructions === "string" ? parsed.instructions : null,
        turns: parsed.turns.filter(
          (turn): turn is LedgerTurn =>
            isRecord(turn) && typeof turn.id === "string" && typeof turn.head === "string",
        ),
      });
    } catch {
      // No ledger: replayed turns keep positional ids.
    }
  }

  /** Saves the ledger as it is when its turn to be written comes, whole or not at all. */
  async #saveLedger(sessionId: string): Promise<void> {
    const directory = this.#stateDirectory;
    if (!directory) return;
    const path = acpLedgerPath(directory, sessionId);
    await queueLedgerWork(path, async () => {
      const ledger = this.#ledgers.get(sessionId);
      if (!ledger) return;
      const temporaryPath = ledgerTemporaryPath(path);
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await writeFile(temporaryPath, JSON.stringify(ledger), { mode: 0o600 });
        await rename(temporaryPath, path);
      } catch {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        this.emit("diagnostic", `${this.#profile.label} turn ledger could not be saved.`);
      }
    });
  }

  async #removeLedger(sessionId: string): Promise<void> {
    if (this.#stateDirectory) await removeAcpLedger(this.#stateDirectory, sessionId);
  }

  /** The thread's agent was deleted: Bastion forgets its session and removes its ledger. */
  async forgetThread(threadId: string): Promise<void> {
    const runtime = this.#threads.get(threadId);
    if (runtime) {
      this.#threads.delete(threadId);
      runtime.bridge?.dispose();
    }
    this.#takeHeldTools(threadId);
    this.#ledgers.delete(threadId);
    await this.#removeLedger(threadId);
  }

  // ── Failures ──────────────────────────────────────────────────────────────

  /** Explains an agent error: a sign-in request or a refused account in the person's words. */
  #explain(error: unknown): Error {
    if (error instanceof AcpRequestError) {
      // Gemini CLI answers "Internal error" with the real reason in data.details, and relays
      // API errors as JSON text.
      const details =
        isRecord(error.data) && typeof error.data.details === "string" ? error.data.details : null;
      const message = unwrapJsonMessage(
        details && /^internal error$/i.test(error.message) ? details : error.message,
      );
      if (message !== error.message) error = new AcpRequestError(message, error.code, error.data);
    }
    if (error instanceof AcpRequestError) {
      // A refusal of the account comes first: an agent may send it as "Authentication required"
      // although the account is signed in, and the person must read the provider's own reason.
      const noAccess = this.#profile.noAccessMessage?.(error.message, this.#account);
      if (noAccess) {
        this.#reportRefusal(noAccess, false);
        return new CodexCliError(noAccess, "invalid");
      }
      if (error.code === AUTH_REQUIRED) {
        const signIn = new AcpSignInError(
          this.#profile.label,
          this.#profile.signInMessage,
          error.message,
        );
        this.#reportRefusal(signIn.message, true);
        return signIn;
      }
    }
    return asError(error);
  }

  /**
   * Tells AgentService that the signed-in account was refused, so the provider is not shown as
   * ready while it cannot answer; a later completed turn reports it accepted again.
   */
  #reportRefusal(message: string, signInRequired: boolean): void {
    this.#refused = true;
    this.emit("notification", {
      method: ACP_ACCOUNT_REFUSED,
      params: { provider: this.provider, message, signInRequired },
    });
  }

  #fail(error: Error): void {
    if (!this.#running) return;
    this.#running = false;
    // Turns in flight stay unresolved: after the restart AgentService reads the session history
    // and settles each one without repeating it.
    this.emit("exit", error);
  }

  #sessionRuntime(sessionId: string | null): ThreadRuntime | undefined {
    if (!sessionId) return undefined;
    const direct = this.#threads.get(sessionId);
    if (direct?.sessionId === sessionId) return direct;
    return [...this.#threads.values()].find((runtime) => runtime.sessionId === sessionId);
  }

  #requireThread(threadId: string): ThreadRuntime {
    const runtime = this.#threads.get(threadId);
    if (!runtime) throw new Error(`Unknown ${this.#profile.label} thread: ${threadId}`);
    return runtime;
  }
}

/**
 * A person's agent in its own conversation; not a research child, a workflow step, or a session
 * loaded only to read its history (which has no config).
 */
function isPersonAgent(config: ThreadConfig | null): boolean {
  return config?.toolProfile === "agent" && !config.ephemeral;
}

/**
 * The first sentence about an agent's memory. It names only the namespaces the session is offered:
 * an agent's notebook may be off, and a research child, a workflow step and an agent whose memory
 * is off have neither.
 */
function sessionMemory(config: ThreadConfig): string {
  const offered = ["bastion_memory", "bastion_notebook"].filter((name) =>
    config.dynamicTools.some((entry) => isRecord(entry) && entry.name === name),
  );
  return offered.length
    ? `Your memory is this conversation and Bastion's own ${offered.join(" and ")} tools.`
    : "Your memory is this conversation.";
}

/** ACP's plan entry status as Codex writes it; null for one ACP does not define. */
function planStatus(status: string | null): "pending" | "inProgress" | "completed" | null {
  if (status === "in_progress") return "inProgress";
  return status === "pending" || status === "completed" ? status : null;
}

/** The model a `config_option_update` says the session runs; null when it names none. */
function announcedModel(update: Record<string, unknown>): string | null {
  const options = Array.isArray(update.configOptions) ? update.configOptions.filter(isRecord) : [];
  const option = options.find((entry) => entry.category === "model" && entry.type === "select");
  return getString(option, "currentValue");
}

function acpLedgerPath(stateDirectory: string, threadId: string): string {
  return join(stateDirectory, `${threadId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
}

/** Removes a thread's turn ledger without a running client (its agent was deleted). */
export async function removeAcpLedger(stateDirectory: string, threadId: string): Promise<void> {
  const path = acpLedgerPath(stateDirectory, threadId);
  // After a write in progress, which would put the file back.
  await queueLedgerWork(path, async () => {
    for (const file of [path, ledgerTemporaryPath(path)]) {
      await rm(file, { force: true }).catch(() => undefined);
    }
  });
}

/** One name per ledger, so what an interrupted write leaves is replaced by the next one. */
function ledgerTemporaryPath(path: string): string {
  return `${path}.tmp`;
}

/**
 * The last write or removal asked for each ledger file, while it is not done. Shared by every
 * client of the process: one that takes over from another works on the same files.
 */
const ledgerWork = new Map<string, Promise<void>>();

/** Runs `work` once everything asked before for the same file is done, however it ended. */
function queueLedgerWork(path: string, work: () => Promise<void>): Promise<void> {
  const before = ledgerWork.get(path) ?? Promise.resolve();
  const queued = before.then(work, work).finally(() => {
    if (ledgerWork.get(path) === queued) ledgerWork.delete(path);
  });
  ledgerWork.set(path, queued);
  return queued;
}

/** Waits for what was asked so far for the ledgers of a folder. */
async function ledgersSettled(stateDirectory: string): Promise<void> {
  const folder = join(stateDirectory, sep);
  await Promise.allSettled(
    [...ledgerWork].map(([path, work]) => (path.startsWith(folder) ? work : null)),
  );
}

/** The agent refused the signed-in account; params `{ provider, message, signInRequired }`. */
export const ACP_ACCOUNT_REFUSED = "acp/account/refused";
/** The agent completed a turn again after refusing the account; params `{ provider }`. */
export const ACP_ACCOUNT_ACCEPTED = "acp/account/accepted";

/**
 * The agent needs the person to sign in (ACP's -32000 "Authentication required"). The agent's
 * own words are kept in the message whenever they say more than that.
 */
const SIGN_IN_DETAIL_LIMIT = 300;

export class AcpSignInError extends CodexCliError {
  constructor(
    readonly agentLabel: string,
    signInMessage: string,
    readonly detail: string,
  ) {
    const full = detail
      .trim()
      .replace(/^authentication required[.:]?\s*/i, "")
      .replace(/[.\s]+$/, "");
    // The agent's own words, capped: a long reply (a stack, an HTML page) never floods the status.
    const said =
      full.length > SIGN_IN_DETAIL_LIMIT
        ? `${full.slice(0, SIGN_IN_DETAIL_LIMIT).trimEnd()}…`
        : full;
    super(
      said
        ? `Authentication required: ${agentLabel} said "${said}". ${signInMessage}`
        : `Authentication required: ${signInMessage}`,
      "invalid",
    );
    this.name = "AcpSignInError";
  }
}

/** Keeps the ids of the calls of a turn that is over; the oldest go first. */
function rememberToolCalls(runtime: ThreadRuntime, callIds: Iterable<string>): void {
  const known = runtime.earlierToolCalls;
  for (const callId of callIds) {
    known.delete(callId);
    known.add(callId);
  }
  for (const oldest of known) {
    if (known.size <= MAX_EARLIER_TOOL_CALLS) break;
    known.delete(oldest);
  }
}

/** Whether the promise settles, either way, within this time. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const settled = promise.then(
    () => true,
    () => true,
  );
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([settled, late]);
  } finally {
    clearTimeout(timer);
  }
}

function newReplayedTools(): ReplayedTools {
  return { turns: new Map(), calls: new Map() };
}

function storedTool(item: NativeToolItem, own: StoredTool["own"]): StoredTool {
  return { item, ...(own ? { own } : {}), at: null };
}

function keepReplayedCall(call: ReplayedCall): void {
  if (call.kept) return;
  call.kept = storedTool(acpNativeToolCall(call.state), call.own);
  call.tools.push(call.kept);
}

/** The turns of a replayed history with their tools; those without any mark the order. */
function storedTurns(transcript: readonly TranscriptTurn[], replayed: ReplayedTools): StoredTurn[] {
  // As at the end of a live turn: a call that never ran is still what the agent asked.
  for (const call of replayed.calls.values()) keepReplayedCall(call);
  return transcript.map((turn) => ({
    turnId: turn.id,
    at: null,
    // A replay is what was already said: a turn sent since is not in it.
    running: false,
    tools: replayed.turns.get(turn) ?? [],
  }));
}

const OWN_TOOL_NAME = new RegExp(`(${OWN_NAMESPACES.join("|")})__([A-Za-z0-9_]+)`, "g");
/** The names Bastion's MCP server may have had in the session; see `#mcpServerName`. */
const OWN_SERVER_NAME = new RegExp(`${MCP_BRIDGE_SERVER_NAME}-app(?:-\\d+)?`, "g");
const OWN_SERVER_TITLE = new RegExp(
  `^(\\S+) \\(${MCP_BRIDGE_SERVER_NAME}(?:-app(?:-\\d+)?)? MCP Server\\)$`,
);

/**
 * Which of Bastion's tools a stored call is to, if any. `isOwnAcpToolCall` decides, for each name
 * the call holds in one of Bastion's namespaces, and for the question tool.
 */
function ownStoredTool(state: AcpToolCallState, profile: AcpAgentProfile): StoredTool["own"] {
  // Gemini's `<tool> (<server> MCP Server)` tells the tool too: read here, because it would
  // count for any name.
  const title = state.title?.trim().replace(OWN_SERVER_TITLE, "$1");
  const said = [state.name, state.toolCallId, title].filter(Boolean).join("\n");
  const servers = [MCP_BRIDGE_SERVER_NAME, ...(said.match(OWN_SERVER_NAME) ?? [])];
  const isCallTo = (name: string) =>
    isOwnAcpToolCall(
      { ...state, title },
      {
        names: [name],
        server: "",
        prefixes: servers.flatMap((server) => [
          profile.mcpToolName?.(server, "") ?? "",
          `${server}__`,
          `mcp__${server}__`,
        ]),
      },
    );
  if (isCallTo(ASK_USER_TOOL)) return { namespace: null, tool: ASK_USER_TOOL };
  for (const [name, namespace, tool] of said.matchAll(OWN_TOOL_NAME)) {
    if (isCallTo(name)) return { namespace, tool };
  }
  return undefined;
}

/** Whether an update says anything of what was asked, not only how it goes. */
function describesToolCall(update: unknown): boolean {
  if (!isRecord(update)) return false;
  const { name, title, kind, rawInput, locations } = update;
  return (
    [name, title, kind].some((value) => typeof value === "string" && value !== "") ||
    (rawInput !== undefined && rawInput !== null && rawInput !== "") ||
    (Array.isArray(locations) && locations.length > 0)
  );
}

export function acpToolName(namespace: string | null, tool: string): string {
  return namespace ? `${namespace}__${tool}` : tool;
}

function wrapInstructions(instructions: string, text: string): string {
  return `${INSTRUCTIONS_OPEN}\n${instructions}\n${INSTRUCTIONS_CLOSE}\n\n${text}`;
}

function stripInstructions(text: string): string {
  if (!text.startsWith(INSTRUCTIONS_OPEN)) return text;
  const end = text.indexOf(`${INSTRUCTIONS_CLOSE}\n\n`);
  return end < 0 ? text : text.slice(end + INSTRUCTIONS_CLOSE.length + 2);
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function headDigest(text: string): string {
  return digest(text.slice(0, LEDGER_HEAD_LENGTH));
}

/**
 * The replayed user message is the one this ledger entry sent. The agent may have appended to it
 * (attachments), so its first `length` characters are compared; a turn without attachments must
 * end there.
 */
function replayMatches(entry: LedgerTurn, replayed: string): boolean {
  if (entry.length === undefined) return entry.head === headDigest(replayed);
  const text = replayed.trimStart();
  if (entry.head !== headDigest(text.slice(0, Math.min(entry.length, LEDGER_HEAD_LENGTH)))) {
    return false;
  }
  if (entry.length < LEDGER_HEAD_LENGTH && text.length > entry.length && !entry.attachments) {
    return false;
  }
  return text.length >= Math.min(entry.length, LEDGER_HEAD_LENGTH);
}

function contentText(content: unknown): string {
  return isRecord(content) && content.type === "text" && typeof content.text === "string"
    ? content.text
    : "";
}

function toolFailure(text: string): McpBridgeToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** Maps an item/tool/call answer (App Server content items) to an MCP tool result. */
export function mcpToolResult(result: unknown): McpBridgeToolResult {
  if (!isRecord(result)) {
    return { content: [{ type: "text", text: String(result ?? "Done.") }] };
  }
  const content: McpBridgeToolResult["content"] = [];
  for (const item of Array.isArray(result.contentItems) ? result.contentItems : []) {
    if (!isRecord(item)) continue;
    if (item.type === "inputText" && typeof item.text === "string") {
      content.push({ type: "text", text: item.text });
    }
    if (item.type === "inputImage" && typeof item.imageUrl === "string") {
      const match = item.imageUrl.match(/^data:([^;]+);base64,(.+)$/s);
      if (match) content.push({ type: "image", mimeType: match[1], data: match[2] });
    }
  }
  const failed = result.success === false;
  if (!content.length) content.push({ type: "text", text: failed ? "The tool failed." : "Done." });
  return failed ? { content, isError: true } : { content };
}

function readToolProfile(params: unknown): AcpToolProfile {
  const requested = getString(params, "toolProfile");
  return requested === "research-child" || requested === "workflow-step" ? requested : "agent";
}

function readThreadConfig(params: unknown): ThreadConfig {
  const roots =
    isRecord(params) && Array.isArray(params.runtimeWorkspaceRoots)
      ? params.runtimeWorkspaceRoots.filter((value): value is string => typeof value === "string")
      : [];
  const cwd = requiredString(params, "cwd");
  return {
    cwd,
    toolProfile: readToolProfile(params),
    ephemeral: isRecord(params) && params.ephemeral === true,
    model: getString(params, "model") ?? undefined,
    developerInstructions: getString(params, "developerInstructions") ?? "",
    additionalDirectories: [...new Set(roots.filter((root) => root !== cwd))],
    dynamicTools: isRecord(params) && Array.isArray(params.dynamicTools) ? params.dynamicTools : [],
  };
}

function readInputText(params: unknown): string {
  if (!isRecord(params) || !Array.isArray(params.input)) return "";
  return params.input
    .filter(isRecord)
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text as string)
    .join("\n");
}

/** Attachments as resource links, which every ACP agent accepts. */
function readInputLinks(params: unknown): ContentBlock[] {
  if (!isRecord(params) || !Array.isArray(params.input)) return [];
  const links: ContentBlock[] = [];
  for (const item of params.input.filter(isRecord)) {
    if ((item.type === "localImage" || item.type === "mention") && typeof item.path === "string") {
      const name =
        typeof item.name === "string" ? item.name : (item.path.split(/[\\/]/).at(-1) ?? item.path);
      links.push({ type: "resource_link", uri: pathToFileURL(item.path).href, name });
    }
  }
  return links;
}

function requiredString(value: unknown, key: string): string {
  const result = getString(value, key);
  if (!result) throw new Error(`${key} is required.`);
  return result;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** The innermost `error.message` of an error relayed as JSON text, or the text itself. */
export function unwrapJsonMessage(text: string): string {
  let current = text;
  for (let depth = 0; depth < 4; depth += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(current.trim());
    } catch {
      return current;
    }
    const record = Array.isArray(parsed) ? parsed[0] : parsed;
    const inner = isRecord(record) && isRecord(record.error) ? record.error.message : null;
    if (typeof inner !== "string") return current;
    current = inner;
  }
  return current;
}

/**
 * The agent has no session by that id: ACP's -32002 (resource not found, as Antigravity CLI
 * answers), Gemini CLI's wordings, and Bastion's own.
 */
function isMissingSession(error: unknown, profile: AcpAgentProfile, cwd: string): boolean {
  if (error instanceof AcpRequestError && error.code === RESOURCE_NOT_FOUND) return true;
  if (error instanceof AcpRequestError && profile.isMissingSession?.(error, { cwd })) return true;
  const message = error instanceof Error ? error.message : String(error);
  const details =
    error instanceof AcpRequestError &&
    isRecord(error.data) &&
    typeof error.data.details === "string"
      ? error.data.details
      : "";
  return /session not found|No previous sessions found|Invalid session identifier/i.test(
    `${message}\n${details}`,
  );
}

export function isAcpConnectionClosed(error: unknown): boolean {
  return error instanceof AcpConnectionClosedError;
}
