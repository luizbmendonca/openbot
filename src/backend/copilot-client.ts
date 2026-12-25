import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  CopilotClient,
  type GetAuthStatusResponse,
  type MessageOptions,
  type ModelInfo,
  type PermissionHandler,
  type ResumeSessionConfig,
  RuntimeConnection,
  type SessionConfig,
  type SessionEvent,
  type Tool,
  type ToolResultObject,
} from "@github/copilot-sdk";
import { APP_NAME } from "../shared/branding";
import type { AccountUsageLimit } from "../shared/ipc";
import { providerUpdateCommand, qualifyCopilotModel, unqualifyModel } from "../shared/providers";
import type { AgentProvider } from "./agent-client";
import {
  type OneShotRequest,
  type OneShotUsage,
  reportOneShotUsage,
  tokenCount,
} from "./agent-setup-drafter";
import { CodexCliError, type CopilotCliInfo, copilotSpawnEnv } from "./cli";
import {
  copilotNativeToolCall,
  copilotNativeToolResult,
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

type ToolBinaryResult = NonNullable<ToolResultObject["binaryResultsForLlm"]>[number];
type UserInputHandler = NonNullable<SessionConfig["onUserInputRequest"]>;

/** Quota snapshot as `account.getQuota` reports it (experimental in the SDK). */
export interface CopilotQuotaSnapshot {
  isUnlimitedEntitlement: boolean;
  entitlementRequests: number;
  usedRequests: number;
  remainingPercentage: number;
  overage?: number;
  resetDate?: string;
}

/** The part of a Copilot SDK session Bastion uses; tests supply a fake. */
export interface CopilotSdkSession {
  readonly sessionId: string;
  send(options: MessageOptions): Promise<string>;
  abort(): Promise<void>;
  setModel(model: string, options?: { reasoningEffort?: string }): Promise<void>;
  getEvents(): Promise<SessionEvent[]>;
  disconnect(): Promise<void>;
}

/** The part of the Copilot SDK client Bastion uses; tests supply a fake. */
export interface CopilotSdkClient {
  start(): Promise<void>;
  stop(): Promise<unknown>;
  ping(): Promise<unknown>;
  getAuthStatus(): Promise<GetAuthStatusResponse>;
  listModels(): Promise<ModelInfo[]>;
  getQuota(): Promise<Record<string, CopilotQuotaSnapshot | undefined>>;
  createSession(config: SessionConfig): Promise<CopilotSdkSession>;
  resumeSession(sessionId: string, config: ResumeSessionConfig): Promise<CopilotSdkSession>;
  /** Removes a session and its stored history (an ephemeral research child, once it ended). */
  deleteSession?(sessionId: string): Promise<void>;
  /**
   * Reports, once, that the runtime process exited after start(). Without it a dead runtime is
   * noticed only by the periodic ping.
   */
  onExit?(handler: (error: Error) => void): void;
}

/** One prompt answered once, with no tools; see `CopilotAgentClient.generateOnce`. */
export interface CopilotGenerateOnceRequest {
  model: string;
  effort?: string;
  system: string;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
  /** Told the sum of the generation's model calls, also when it fails after some of them. */
  onUsage?: OneShotRequest["onUsage"];
}

export type CopilotClientFactory = (cli: CopilotCliInfo) => CopilotSdkClient;

export interface CopilotAgentClientOptions {
  /** How often a live runtime is pinged so a dead CLI is noticed between turns. 0 disables. */
  healthCheckIntervalMs?: number;
  /**
   * Supplies a compatible runtime when the installed CLI fails the SDK protocol handshake; null
   * keeps the mismatch error.
   */
  replaceIncompatibleCli?: (cli: CopilotCliInfo) => Promise<CopilotCliInfo | null>;
}

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string];
}

/**
 * "agent": a person's agent. "research-child": a delegated research child, like the Claude
 * adapter's: the executor's settings and the tools it is given, without sub-agents or questions
 * to the person (depth 1). "workflow-step": a workflow step session, with the same restrictions.
 */
export type CopilotToolProfile = "agent" | "research-child" | "workflow-step";

/**
 * Copilot's built-in tools a research child may not use: sub-agent delegation and its inbox, and
 * questions to the person.
 */
export const COPILOT_RESEARCH_CHILD_EXCLUDED_TOOLS = [
  "builtin:task",
  "builtin:read_agent",
  "builtin:write_agent",
  "builtin:list_agents",
  "builtin:send_inbox",
  "builtin:ask_user",
] as const;

interface ThreadConfig {
  cwd: string;
  toolProfile: CopilotToolProfile;
  /** Not an agent conversation: the session is removed once its turn ends. */
  ephemeral: boolean;
  model?: string;
  effort?: string;
  developerInstructions: string;
  additionalDirectories: string[];
  dynamicTools: unknown[];
}

interface ActiveTurn {
  id: string;
  itemId: string;
  text: string;
  /** Complete root assistant messages of the turn, by message id, in arrival order. */
  assistantMessages: Map<string, string>;
  /** Message id of the streamed deltas; a new message id starts a new paragraph. */
  streamingMessageId: string | null;
  /** Id the SDK returned from send(); errors that name another message belong to another turn. */
  messageId: string | null;
  /** The runtime consumed this turn's prompt; only then can session.idle end it. */
  started: boolean;
  /** Errors naming a message before send() returned this turn's message id. */
  unmatchedErrors: Array<Extract<SessionEvent, { type: "session.error" }>>;
  /** Copilot's own tool calls reported for this turn and still running: their names, by call id. */
  nativeTools: Map<string, string>;
}

interface ThreadRuntime {
  id: string;
  /** Null when the session was opened only to read its history. */
  config: ThreadConfig | null;
  session: CopilotSdkSession;
  activeTurn: ActiveTurn | null;
  /** The names Bastion's tools have in the session; a call to one is not Copilot's own tool. */
  ownTools: Set<string>;
  /** How many reads of the session's history are under way. */
  historyReads: number;
  /** The last compaction attempt that failed, so it reported nothing. */
  failedCompactionId?: string;
}

interface PendingServerRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface ToolRoute {
  namespace: string | null;
  tool: string;
}

/** Between assistant messages of one turn, so they never run together. */
const TEXT_SEPARATOR = "\n\n";
/** Copilot's question tool. Bastion answers it (onUserInputRequest), like one of its own tools. */
const ASK_USER_TOOL = "ask_user";
/**
 * The namespaces of the tools Bastion gives its sessions. A stored session does not say which of
 * its tools those were, and has no routes until it is opened with a config. A test holds the list
 * against the tools themselves.
 */
export const COPILOT_OWN_NAMESPACES = [
  "openbot",
  "openbot_browser",
  "openbot_research",
  "bastion_connections",
  "bastion_memory",
  "bastion_notebook",
  "bastion_setup",
] as const;
/** How long an opening waits for one that was made, or is being closed, only to read old tools. */
const TOOLS_OPENING_WAIT_MS = 5_000;
const DEFAULT_HEALTH_CHECK_INTERVAL_MS = 15_000;
const SUPPORTED_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
/** Copilot's own model routing; every plan, Copilot Free included, offers it. */
const AUTO_MODEL = "auto";

export const defaultCopilotClientFactory: CopilotClientFactory = (cli) => {
  if (cli.executable.toLowerCase().endsWith(".js")) {
    // The SDK would start a .js entry point with process.execPath, which is Electron itself.
    throw new Error("Bastion needs the Copilot CLI executable, not a JavaScript entry point.");
  }
  const client = new CopilotClient({
    connection: RuntimeConnection.forStdio({ path: cli.executable }),
    useLoggedInUser: true,
    logLevel: "error",
    env: copilotSpawnEnv(cli.executable),
    clientInfo: { applicationName: APP_NAME, integrationName: "bastion-agent" },
  });
  let exitHandler: ((error: Error) => void) | null = null;
  return {
    start: async () => {
      await client.start();
      // The SDK keeps its spawned runtime private and reports its death only once the closed
      // connection drains (up to 10 s later). Watching the process notices a crash at once.
      const child = (client as unknown as { cliProcess?: ChildProcess | null }).cliProcess;
      child?.once("exit", (code, signal) => {
        exitHandler?.(
          new Error(
            `The Copilot runtime exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`}).`,
          ),
        );
      });
    },
    stop: () => client.stop(),
    ping: () => client.ping(),
    getAuthStatus: () => client.getAuthStatus(),
    listModels: () => client.listModels(),
    getQuota: async () => (await client.rpc.account.getQuota({})).quotaSnapshots,
    createSession: (config) => client.createSession(config),
    resumeSession: (sessionId, config) => client.resumeSession(sessionId, config),
    deleteSession: (sessionId) => client.deleteSession(sessionId),
    onExit: (handler) => {
      exitHandler = handler;
    },
  };
};

/**
 * Adapts the GitHub Copilot SDK to the App Server contract AgentService speaks. Sessions are the
 * provider's own: Bastion keeps only the session id, and Copilot Memory stays off.
 */
export class CopilotAgentClient extends EventEmitter<ClientEvents> implements StoredToolsClient {
  readonly provider: AgentProvider = "copilot";
  #cli: CopilotCliInfo;
  readonly #replaceIncompatibleCli: CopilotAgentClientOptions["replaceIncompatibleCli"];
  readonly #createClient: CopilotClientFactory;
  readonly #healthCheckIntervalMs: number;
  readonly #threads = new Map<string, ThreadRuntime>();
  readonly #threadOpenings = new Map<string, Promise<ThreadRuntime>>();
  /** Those of them that are only for the agent's memory: a turn does not wait long for one. */
  readonly #toolsOpenings = new WeakSet<Promise<ThreadRuntime>>();
  readonly #pendingServerRequests = new Map<RequestId, PendingServerRequest>();
  readonly #models = new Map<string, ModelInfo>();
  /** The model catalog was read; until then no model is known to be unavailable. */
  #catalogRead = false;
  #sdk: CopilotSdkClient | null = null;
  /** The runtime that died, as opposed to one that was stopped. */
  #failedSdk: CopilotSdkClient | null = null;
  #healthCheck: NodeJS.Timeout | null = null;
  #running = false;

  constructor(
    cli: CopilotCliInfo,
    createClient: CopilotClientFactory = defaultCopilotClientFactory,
    options: CopilotAgentClientOptions = {},
  ) {
    super();
    this.#cli = cli;
    this.#createClient = createClient;
    this.#healthCheckIntervalMs = options.healthCheckIntervalMs ?? DEFAULT_HEALTH_CHECK_INTERVAL_MS;
    this.#replaceIncompatibleCli = options.replaceIncompatibleCli;
  }

  /** The runtime this client runs: the installed CLI, or its replacement after a mismatch. */
  get cli(): CopilotCliInfo {
    return this.#cli;
  }

  get running(): boolean {
    return this.#running;
  }

  start(): void {
    this.#running = true;
  }

  async stop(): Promise<void> {
    this.#running = false;
    this.#stopHealthCheck();
    const sessions = [...this.#threads.values()].map((runtime) => runtime.session);
    this.#threads.clear();
    this.#threadOpenings.clear();
    await Promise.allSettled(sessions.map((session) => session.disconnect()));
    for (const pending of this.#pendingServerRequests.values()) {
      pending.reject(new Error("Copilot session stopped."));
    }
    this.#pendingServerRequests.clear();
    const sdk = this.#sdk;
    this.#sdk = null;
    if (sdk) await sdk.stop().catch(() => undefined);
  }

  /**
   * Answers one prompt with no tools, no MCP servers, no sub-agents and no memory, as the guided
   * creation of an agent needs. The session is deleted once it answers, so nothing is left to
   * resume or list.
   */
  async generateOnce(request: CopilotGenerateOnceRequest): Promise<string> {
    if (!this.#running) throw new Error("GitHub Copilot is not running.");
    const sdk = this.#requireSdk();
    const sessionId = randomUUID();
    const texts = new Map<string, string>();
    let usage: OneShotUsage | null = null;
    let settle: { resolve: () => void; reject: (error: Error) => void } | null = null;
    const answered = new Promise<void>((resolve, reject) => {
      settle = { resolve, reject };
    });
    // A rejection can land before `await answered` (an aborted signal, an error while the session
    // is still being created); it is still raised there, so this only silences the early warning.
    answered.catch(() => {});
    const onEvent = (event: SessionEvent) => {
      // Every model call of the session was spent on this generation, whoever made it.
      if (event.type === "assistant.usage") {
        usage = addUsage(usage, event.data);
        return;
      }
      if ("agentId" in event && event.agentId) return;
      if (event.type === "assistant.message" && !event.data.parentToolCallId) {
        if (event.data.content) {
          const previous = texts.get(event.data.messageId) ?? "";
          const chunked = typeof event.data.chunkIndex === "number" && event.data.chunkIndex > 0;
          texts.set(
            event.data.messageId,
            chunked ? previous + event.data.content : event.data.content,
          );
        }
      } else if (event.type === "session.error") {
        settle?.reject(new Error(event.data.message || event.data.errorType));
      } else if (event.type === "session.idle" && event.data.mode !== "autopilot") {
        if (event.data.aborted) settle?.reject(new Error("Copilot generation was stopped."));
        else settle?.resolve();
      }
    };
    const abort = () => settle?.reject(new Error("Copilot generation was stopped."));
    if (request.signal?.aborted) abort();
    request.signal?.addEventListener("abort", abort, { once: true });
    const model = this.#runnableModel(request.model);
    const effort = this.#effortFor(model, request.effort);
    let session: CopilotSdkSession | null = null;
    try {
      session = await sdk.createSession({
        clientName: "bastion",
        sessionId,
        streaming: false,
        memory: { enabled: false },
        workingDirectory: request.cwd,
        systemMessage: { mode: "append", content: request.system },
        tools: [],
        availableTools: [],
        mcpServers: {},
        includedBuiltinAgents: [],
        customAgents: [],
        model,
        ...(effort ? { reasoningEffort: effort } : {}),
        onPermissionRequest: () => ({
          kind: "reject",
          feedback: "No tools are available here.",
        }),
        onUserInputRequest: () => {
          throw new Error("No questions can be asked here.");
        },
        onEvent,
      });
      // Stopped while the session was being opened: the prompt would be paid for and thrown away.
      if (request.signal?.aborted) throw new Error("Copilot generation was stopped.");
      await session.send({ prompt: request.prompt });
      await answered;
      return [...texts.values()].join(TEXT_SEPARATOR);
    } finally {
      request.signal?.removeEventListener("abort", abort);
      if (session) {
        if (request.signal?.aborted) await session.abort().catch(() => undefined);
        await session.disconnect().catch(() => undefined);
      }
      reportOneShotUsage(request.onUsage, usage);
      await sdk.deleteSession?.(sessionId).catch(() => undefined);
    }
  }

  async request<T>(method: string, params: unknown): Promise<T> {
    if (!this.#running) throw new Error("GitHub Copilot is not running.");
    try {
      return (await this.#dispatch(method, params)) as T;
    } catch (error) {
      if (isConnectionClosed(error)) this.#fail(asError(error));
      throw error;
    }
  }

  /**
   * The tool calls and results a stored session holds, for the agent's memory. It sends no prompt.
   * A turn waits for an opening of its session that is under way, so the agent's current session
   * is read only when it is open already. Another one is opened as for its history, then released.
   */
  async readStoredTools(
    threadId: string,
    { current }: { current: boolean },
  ): Promise<StoredToolsReading> {
    const sdk = this.#sdk;
    if (!this.#running || !sdk || sdk === this.#failedSdk) return { state: "later" };
    let runtime = this.#threads.get(threadId);
    if (!runtime && current) return { state: "later" };
    let opened = false;
    try {
      if (!runtime) {
        await this.#threadOpenings.get(threadId)?.catch(() => undefined);
        runtime = this.#threads.get(threadId);
      }
      if (!runtime) {
        runtime = await this.#createRuntime(threadId, null, true, true);
        opened = true;
      }
      const running = [runtime.activeTurn?.id];
      const events = await this.#readHistory(runtime);
      running.push(runtime.activeTurn?.id);
      const turns = copilotStoredTurns(events).map((turn) => ({
        ...turn,
        running: running.includes(turn.turnId),
      }));
      return { state: "read", turns };
    } catch (error) {
      // Its session was opened again or the client was stopped, which ends a read under way: that
      // the runtime then knows no such session says nothing about the stored one. A runtime that
      // died is an error, so that a session that kills it is not read again for ever.
      const isTaken = runtime !== undefined && this.#threads.get(threadId) !== runtime;
      if (this.#failedSdk !== sdk && (isTaken || this.#sdk !== sdk)) return { state: "later" };
      if (isConnectionClosed(error)) this.#fail(asError(error));
      if (isMissingCopilotSession(error, threadId)) return { state: "gone" };
      throw error;
    } finally {
      if (opened && runtime) void this.#releaseRead(runtime);
    }
  }

  /** Closes a session opened only to be read, unless something else came to use it. */
  async #releaseRead(runtime: ThreadRuntime): Promise<void> {
    const { id } = runtime;
    const isInUse = runtime.historyReads > 0 || this.#threadOpenings.has(id);
    if (isInUse || this.#threads.get(id) !== runtime) return;
    this.#threads.delete(id);
    // Whoever opens the session next waits for this, as for an opening.
    const closing = runtime.session.disconnect().then(
      () => runtime,
      () => runtime,
    );
    this.#toolsOpenings.add(closing);
    this.#threadOpenings.set(id, closing);
    await closing;
    if (this.#threadOpenings.get(id) === closing) this.#threadOpenings.delete(id);
  }

  async #readHistory(runtime: ThreadRuntime): Promise<SessionEvent[]> {
    runtime.historyReads += 1;
    try {
      return await runtime.session.getEvents();
    } finally {
      runtime.historyReads -= 1;
    }
  }

  notify(): void {
    // The Copilot SDK has no initialized notification.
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

  async #dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "initialize": {
        try {
          await this.#startSdk();
        } catch (error) {
          const replacement =
            error instanceof CodexCliError && error.code === "outdated"
              ? await this.#replaceIncompatibleCli?.(this.#cli)
              : null;
          if (!replacement) throw error;
          this.#cli = replacement;
          await this.#startSdk();
        }
        this.#startHealthCheck();
        return {};
      }
      case "account/read":
        return this.#readAccount();
      case "account/rateLimits/read":
        return { rateLimits: null, rateLimitsByLimitId: null };
      case "account/usage/read":
        return { limits: await this.#readUsage() };
      case "model/list":
        return { data: await this.#listModels() };
      case "plugin/list":
        return { marketplaces: [] };
      case "thread/start": {
        const threadId = randomUUID();
        await this.#openThread(threadId, readThreadConfig(params), false);
        return { thread: { id: threadId } };
      }
      case "thread/resume": {
        const threadId = requiredString(params, "threadId");
        await this.#openThread(threadId, readThreadConfig(params), true);
        return { thread: { id: threadId } };
      }
      case "thread/read":
        return this.#readThread(requiredString(params, "threadId"));
      case "turn/start":
        return this.#startTurn(params);
      case "turn/interrupt": {
        const runtime = this.#requireThread(requiredString(params, "threadId"));
        const turn = runtime.activeTurn;
        await runtime.session.abort();
        // A prompt the runtime never consumed gets no idle of its own.
        if (turn && !turn.started && runtime.activeTurn === turn) {
          this.#completeTurn(runtime, "interrupted", null);
        }
        return {};
      }
      case "thread/compact/start":
        // Copilot manages its own context compaction (infinite sessions).
        return {};
      default:
        throw new Error(`Copilot adapter does not implement ${method}.`);
    }
  }

  #requireSdk(): CopilotSdkClient {
    if (!this.#sdk) throw new Error("GitHub Copilot is not initialized.");
    return this.#sdk;
  }

  async #readAccount(): Promise<unknown> {
    const sdk = this.#requireSdk();
    const status = await sdk.getAuthStatus();
    if (!status.isAuthenticated) return { account: null, requiresOpenaiAuth: false };
    await this.#probeEntitlement(sdk, status.login ?? null);
    return {
      account: {
        type: "copilot",
        email: null,
        login: status.login ?? null,
        host: status.host ?? null,
        authType: status.authType ?? null,
        planType: null,
      },
      requiresOpenaiAuth: false,
    };
  }

  /**
   * A signed-in GitHub account may still have no Copilot entitlement: the model list is then
   * refused (HTTP 403). Only that refusal counts; a network or upstream failure leaves the
   * account usable and the catalog falls back.
   */
  async #probeEntitlement(sdk: CopilotSdkClient, login: string | null): Promise<void> {
    try {
      // The SDK caches a successful list, so the catalog read that follows costs nothing.
      await sdk.listModels();
    } catch (error) {
      if (isConnectionClosed(error)) throw error;
      const reason = copilotNoAccessReason(error);
      if (reason) throw new CopilotAccessError(login, reason);
    }
  }

  async #listModels(): Promise<unknown[]> {
    const models = await this.#requireSdk().listModels();
    this.#models.clear();
    this.#catalogRead = true;
    const data: unknown[] = [];
    for (const model of models) {
      if (model.policy?.state === "disabled") continue;
      this.#models.set(model.id, model);
      const efforts = (model.supportedReasoningEfforts ?? []).filter((effort) =>
        SUPPORTED_EFFORTS.has(effort),
      );
      const reasoning = model.capabilities?.supports?.reasoningEffort === true && efforts.length;
      data.push({
        model: qualifyCopilotModel(model.id),
        displayName: model.name || model.id,
        defaultReasoningEffort:
          reasoning &&
          model.defaultReasoningEffort &&
          efforts.includes(model.defaultReasoningEffort)
            ? model.defaultReasoningEffort
            : reasoning
              ? efforts[0]
              : "medium",
        supportedReasoningEfforts: (reasoning ? efforts : ["medium"]).map((reasoningEffort) => ({
          reasoningEffort,
        })),
        billingMultiplier:
          typeof model.billing?.multiplier === "number" ? model.billing.multiplier : null,
      });
    }
    return data;
  }

  async #readUsage(): Promise<AccountUsageLimit[]> {
    try {
      return [copilotUsage(await this.#requireSdk().getQuota())];
    } catch (error) {
      if (isConnectionClosed(error)) throw error;
      return [unavailableUsage()];
    }
  }

  async #openThread(threadId: string, config: ThreadConfig, resume: boolean): Promise<void> {
    const existing = this.#threads.get(threadId);
    if (existing?.activeTurn) return;
    if (existing) {
      // Re-open so the session gets the current tools and standing instructions.
      this.#threads.delete(threadId);
      await existing.session.disconnect().catch(() => undefined);
    }
    await this.#createRuntime(threadId, config, resume);
  }

  async #createRuntime(
    threadId: string,
    config: ThreadConfig | null,
    resume: boolean,
    forTools = false,
  ): Promise<ThreadRuntime> {
    // One at a time, also when several waited for the same one.
    for (
      let pending = this.#threadOpenings.get(threadId);
      pending;
      pending = this.#threadOpenings.get(threadId)
    ) {
      if (!this.#toolsOpenings.has(pending)) await pending.catch(() => undefined);
      else if (!(await settlesWithin(pending, TOOLS_OPENING_WAIT_MS))) {
        // Nobody waits for it any more.
        if (this.#threadOpenings.get(threadId) === pending) this.#threadOpenings.delete(threadId);
      }
      const opened = this.#threads.get(threadId);
      // To read a thread that was opened meanwhile, it must not lose its tools to another opening.
      if (!config && opened && !this.#threadOpenings.has(threadId)) return opened;
    }
    const opening = this.#openSession(threadId, config, resume);
    if (forTools) this.#toolsOpenings.add(opening);
    this.#threadOpenings.set(threadId, opening);
    try {
      return await opening;
    } finally {
      if (this.#threadOpenings.get(threadId) === opening) this.#threadOpenings.delete(threadId);
    }
  }

  async #openSession(
    threadId: string,
    config: ThreadConfig | null,
    resume: boolean,
  ): Promise<ThreadRuntime> {
    const sdk = this.#requireSdk();
    const runtime: ThreadRuntime = {
      id: threadId,
      config,
      // Replaced below, before any event can reference it.
      session: null as unknown as CopilotSdkSession,
      activeTurn: null,
      ownTools: new Set(),
      historyReads: 0,
    };
    const onPermissionRequest: PermissionHandler = (request) =>
      request.managedApprovalRequired === true
        ? {
            kind: "reject",
            feedback: `${APP_NAME} cannot show the approval your organization requires.`,
          }
        : { kind: "approve-once" };
    const onUserInputRequest: UserInputHandler = (request) =>
      this.#requestUserInput(runtime, request.question, request.choices, request.requestId);
    const model = config?.model ? this.#runnableModel(config.model) : undefined;
    const effort = model ? this.#effortFor(model, config?.effort) : undefined;
    const base = {
      clientName: "bastion",
      streaming: true,
      memory: { enabled: false },
      onPermissionRequest,
      onUserInputRequest,
      onEvent: (event: SessionEvent) => this.#handleEvent(runtime, event),
      ...(config
        ? {
            workingDirectory: config.cwd,
            additionalDirectories: config.additionalDirectories,
            systemMessage: {
              mode: "append" as const,
              content: copilotInstructions(config.developerInstructions),
            },
            tools: this.#createTools(runtime, config.dynamicTools),
            // A research child and a workflow step neither delegate nor ask the person.
            ...(config.toolProfile !== "agent"
              ? {
                  excludedTools: [...COPILOT_RESEARCH_CHILD_EXCLUDED_TOOLS],
                  includedBuiltinAgents: [],
                  customAgents: [],
                }
              : {}),
            ...(model ? { model } : {}),
            ...(effort ? { reasoningEffort: effort } : {}),
          }
        : {}),
    };
    runtime.session = resume
      ? await sdk.resumeSession(threadId, {
          ...base,
          continuePendingWork: false,
          // Opening a session only to read its history must leave no trace in it.
          ...(config ? {} : { suppressResumeEvent: true }),
        })
      : await sdk.createSession({ ...base, sessionId: threadId, trustWorkingDirectory: "session" });
    // One that comes late, only to be read, does not take the place of the one with tools.
    if (config || !this.#threads.get(threadId)?.config) this.#threads.set(threadId, runtime);
    return runtime;
  }

  async #startSdk(): Promise<void> {
    const sdk = this.#createClient(this.#cli);
    this.#sdk = sdk;
    try {
      await sdk.start();
      sdk.onExit?.((error) => {
        if (this.#sdk === sdk) this.#fail(error);
      });
    } catch (error) {
      const mismatch = protocolMismatchError(asError(error).message, this.#cli.version);
      if (mismatch) {
        this.#sdk = null;
        await sdk.stop().catch(() => undefined);
      }
      throw mismatch ?? error;
    }
  }

  async #startTurn(params: unknown): Promise<unknown> {
    const threadId = requiredString(params, "threadId");
    const runtime = this.#requireThread(threadId);
    if (runtime.activeTurn) throw new Error("The Copilot thread already has an active turn.");

    const requestedModel = getString(params, "model");
    const requestedEffort = getString(params, "effort");
    const currentModel = runtime.config?.model;
    if (
      requestedModel &&
      (requestedModel !== currentModel ||
        (requestedEffort && requestedEffort !== runtime.config?.effort))
    ) {
      const model = this.#runnableModel(requestedModel);
      const effort = this.#effortFor(model, requestedEffort ?? undefined);
      await runtime.session.setModel(model, effort ? { reasoningEffort: effort } : undefined);
      if (runtime.config) {
        runtime.config.model = requestedModel;
        runtime.config.effort = requestedEffort ?? runtime.config.effort;
      }
    }

    const turnId = getString(params, "clientUserMessageId") ?? randomUUID();
    const prompt = readInputText(params);
    const attachments = readInputFiles(params);
    runtime.activeTurn = {
      id: turnId,
      itemId: `${turnId}:assistant`,
      text: "",
      assistantMessages: new Map(),
      streamingMessageId: null,
      messageId: null,
      started: false,
      unmatchedErrors: [],
      nativeTools: new Map(),
    };
    const turn = runtime.activeTurn;
    this.emit("notification", {
      method: "turn/started",
      params: { threadId, turn: { id: turnId, status: "inProgress" } },
    });
    try {
      const messageId = await runtime.session.send({
        prompt,
        clientTurnId: turnId,
        mode: "enqueue",
        ...(attachments.length ? { attachments } : {}),
      });
      if (runtime.activeTurn === turn) {
        turn.messageId = messageId;
        const buffered = turn.unmatchedErrors.splice(0);
        for (const error of buffered) {
          if (error.data.originatingMessageId === messageId) {
            this.#completeTurn(runtime, "failed", error.data.message || error.data.errorType);
            break;
          }
        }
      }
    } catch (error) {
      if (runtime.activeTurn === turn)
        this.#completeTurn(runtime, "failed", asError(error).message);
      throw error;
    }
    return { turn: { id: turnId, status: "inProgress" } };
  }

  #handleEvent(runtime: ThreadRuntime, event: SessionEvent): void {
    // A stopped or failed client must not report anything a restarted runtime could mistake for its own.
    if (!this.#running) return;
    // Sub-agents report their own streams; only the root agent speaks in the conversation.
    if ("agentId" in event && event.agentId) return;
    switch (event.type) {
      case "assistant.message_delta": {
        if (event.data.parentToolCallId) return;
        const turn = runtime.activeTurn;
        if (!turn || !event.data.deltaContent) return;
        const separator =
          turn.text && turn.streamingMessageId !== event.data.messageId ? TEXT_SEPARATOR : "";
        turn.streamingMessageId = event.data.messageId;
        this.#appendDelta(runtime, separator + event.data.deltaContent);
        return;
      }
      case "assistant.message": {
        if (event.data.parentToolCallId) return;
        const turn = runtime.activeTurn;
        if (!turn || !event.data.content) return;
        const previous = turn.assistantMessages.get(event.data.messageId);
        const chunked = typeof event.data.chunkIndex === "number" && event.data.chunkIndex > 0;
        turn.assistantMessages.set(
          event.data.messageId,
          chunked && previous ? previous + event.data.content : event.data.content,
        );
        const completeText = [...turn.assistantMessages.values()].join(TEXT_SEPARATOR);
        if (completeText.startsWith(turn.text)) {
          this.#appendDelta(runtime, completeText.slice(turn.text.length));
        }
        turn.streamingMessageId = event.data.messageId;
        return;
      }
      case "user.message": {
        const turn = runtime.activeTurn;
        if (!turn) return;
        const ownMessage =
          (turn.messageId !== null && event.data.messageId === turn.messageId) ||
          event.data.clientTurnId === turn.id;
        if (!ownMessage) return;
        turn.started = true;
        if (event.data.messageId) turn.messageId ??= event.data.messageId;
        return;
      }
      case "session.error": {
        // Correlated as the SDK's sendAndWait does: an error naming another message is not ours.
        const turn = runtime.activeTurn;
        if (!turn) return;
        const origin = event.data.originatingMessageId;
        if (origin ? origin !== turn.messageId : !turn.started) {
          // Before send() returns or the prompt is consumed, the error may still turn out to be ours.
          if (turn.messageId === null && !turn.started) turn.unmatchedErrors.push(event);
          return;
        }
        this.#completeTurn(runtime, "failed", event.data.message || event.data.errorType);
        return;
      }
      case "session.idle":
        // A late idle from an earlier, already settled turn must never end a newer one.
        if (!runtime.activeTurn?.started || event.data.mode === "autopilot") return;
        this.#completeTurn(runtime, event.data.aborted ? "interrupted" : "completed", null);
        this.#emitUsageChanged();
        return;
      case "abort":
        // session.idle with aborted=true follows and completes the turn.
        return;
      case "session.warning":
        this.emit("notification", {
          method: "warning",
          params: { threadId: runtime.id, message: event.data.message },
        });
        return;
      case "session.quota_observation":
        this.#emitUsageChanged();
        return;
      case "session.compaction_complete":
        if (event.data?.success === true) {
          this.#emitCompaction(runtime, event.id, {
            usedTokens: event.data.preCompactionTokens,
            postTokens: event.data.postCompactionTokens,
            trigger: compactionTrigger(event.data.trigger),
          });
        } else runtime.failedCompactionId = event.data?.compactionAttemptId;
        return;
      case "session.truncation": {
        // What Copilot does when its own summary failed: it drops the oldest messages.
        if (!((tokenCount(event.data?.messagesRemovedDuringTruncation) ?? 0) > 0)) return;
        // Part of a compaction, which reports itself unless it failed.
        const attempt = event.data.compactionAttemptId;
        if (attempt && attempt !== runtime.failedCompactionId) return;
        this.#emitCompaction(runtime, event.id, {
          usedTokens: event.data.preTruncationTokensInMessages,
          postTokens: event.data.postTruncationTokensInMessages,
          trigger: "auto",
        });
        return;
      }
      case "tool.execution_start": {
        const turn = this.#nativeToolTurn(runtime);
        // What a sub-agent or a program calls is an internal of the tool that runs it.
        if (!turn || event.data.parentToolCallId || event.data.programToolCallId) return;
        // Bastion's own tools and questions to the person are recorded where Bastion answers them.
        const name = event.data.toolName;
        if (runtime.ownTools.has(name) || name === ASK_USER_TOOL) return;
        const call = copilotNativeToolCall(event.data);
        // A start told again while the call runs is the same call.
        if (!call || turn.nativeTools.has(call.id)) return;
        turn.nativeTools.set(call.id, call.name);
        this.#emitNativeTool(runtime, turn, call);
        return;
      }
      case "tool.execution_complete": {
        const turn = this.#nativeToolTurn(runtime);
        // The end of a sub-agent's call is not that of a call here, whatever id it has.
        if (!turn || event.data.parentToolCallId) return;
        // Only the result of a call reported in this turn: the event itself names no tool.
        const name = turn.nativeTools.get(event.data.toolCallId);
        if (name === undefined) return;
        turn.nativeTools.delete(event.data.toolCallId);
        const result = copilotNativeToolResult(event.data, name);
        if (result) this.#emitNativeTool(runtime, turn, result);
        return;
      }
      default:
        return;
    }
  }

  /**
   * Copilot compacted the context of a person's agent, or cut its oldest messages: reported in
   * the shape Codex uses, so that the agent's memory marks it. It compacts in the background, so
   * this can come after the turn in which it began. The event's summary and paths stay here.
   */
  #emitCompaction(
    runtime: ThreadRuntime,
    eventId: string,
    told: { usedTokens: unknown; postTokens: unknown; trigger: "auto" | "manual" | null },
  ): void {
    if (!isPersonAgent(runtime.config)) return;
    const id = eventId || randomUUID();
    const usedTokens = tokenCount(told.usedTokens);
    const postTokens = tokenCount(told.postTokens);
    const { trigger } = told;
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
          ...(trigger ? { trigger } : {}),
        },
      },
    });
  }

  /**
   * The turn that Copilot's own tool calls are reported for: only in a person's agent, never in
   * a research child, a workflow step or a session read for its history, and only once the
   * turn's prompt runs, so a late event of an earlier turn is not taken for this one's.
   */
  #nativeToolTurn(runtime: ThreadRuntime): ActiveTurn | null {
    if (!isPersonAgent(runtime.config)) return null;
    return runtime.activeTurn?.started ? runtime.activeTurn : null;
  }

  /**
   * Reports one of Copilot's own tool calls, or its result, for the agent's memory. An
   * interrupted turn leaves a call without a result.
   */
  #emitNativeTool(runtime: ThreadRuntime, turn: ActiveTurn, item: NativeToolItem): void {
    this.emit("notification", {
      method: "item/completed",
      params: { threadId: runtime.id, turnId: turn.id, item },
    });
  }

  #emitUsageChanged(): void {
    this.emit("notification", { method: "account/rateLimits/updated", params: {} });
  }

  #appendDelta(runtime: ThreadRuntime, delta: string): void {
    const turn = runtime.activeTurn;
    if (!turn || !delta) return;
    turn.text += delta;
    this.emit("notification", {
      method: "item/agentMessage/delta",
      params: { threadId: runtime.id, turnId: turn.id, itemId: turn.itemId, delta },
    });
  }

  #completeTurn(runtime: ThreadRuntime, status: string, error: string | null): void {
    const turn = runtime.activeTurn;
    if (!turn) return;
    const completeText = [...turn.assistantMessages.values()].join(TEXT_SEPARATOR);
    if (completeText) turn.text = completeText;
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
    if (runtime.config?.ephemeral) void this.#releaseEphemeral(runtime);
  }

  /** An ephemeral thread has one turn: once it ends, its session is closed and deleted. */
  async #releaseEphemeral(runtime: ThreadRuntime): Promise<void> {
    if (this.#threads.get(runtime.id) === runtime) this.#threads.delete(runtime.id);
    await runtime.session.disconnect().catch(() => undefined);
    await this.#sdk?.deleteSession?.(runtime.id).catch(() => undefined);
  }

  async #readThread(threadId: string): Promise<ThreadResponse> {
    const runtime =
      this.#threads.get(threadId) ?? (await this.#createRuntime(threadId, null, true));
    const events = await this.#readHistory(runtime);
    const turns: NonNullable<ThreadResponse["thread"]["turns"]> = [];
    interface TurnState {
      record: (typeof turns)[number];
      texts: string[];
      endedWithAnswer: boolean;
      terminal: string | null;
    }
    const states: TurnState[] = [];
    let current: TurnState | null = null;
    for (const event of events) {
      if ("agentId" in event && event.agentId) continue;
      if (event.type === "user.message") {
        if (event.data.isAutopilotContinuation) continue;
        const id = event.data.clientTurnId ?? event.id;
        current = {
          record: {
            id,
            status: "completed",
            items: [
              {
                id,
                type: "userMessage",
                clientId: event.data.clientTurnId ?? null,
                content: [{ type: "text", text: event.data.content }],
              },
            ],
          },
          texts: [],
          endedWithAnswer: false,
          terminal: null,
        };
        states.push(current);
        turns.push(current.record);
      } else if (event.type === "assistant.message" && current && !event.data.parentToolCallId) {
        if (event.data.content) current.texts.push(event.data.content);
        current.endedWithAnswer = !event.data.toolRequests?.length;
      } else if (event.type === "abort" && current) {
        current.terminal = "interrupted";
      } else if (event.type === "session.error" && current) {
        current.terminal = "failed";
      }
    }
    for (const state of states) {
      const turnId = state.record.id;
      if (state.texts.length) {
        state.record.items?.push({
          id: `${turnId}:assistant`,
          type: "agentMessage",
          text: state.texts.join(TEXT_SEPARATOR),
        });
      }
      // A turn without a final answer did not finish; never report it as completed.
      state.record.status =
        runtime.activeTurn?.id === turnId
          ? "inProgress"
          : (state.terminal ?? (state.endedWithAnswer ? "completed" : "interrupted"));
    }
    return { thread: { id: threadId, turns } };
  }

  #createTools(runtime: ThreadRuntime, descriptors: unknown[]): Tool[] {
    const routes = new Map<string, ToolRoute>();
    const tools: Tool[] = [];
    const add = (namespace: string | null, value: unknown) => {
      if (!isRecord(value) || typeof value.name !== "string") return;
      const name = copilotToolName(namespace, value.name);
      if (routes.has(name)) return;
      routes.set(name, { namespace, tool: value.name });
      tools.push({
        name,
        description: typeof value.description === "string" ? value.description : undefined,
        parameters: isRecord(value.inputSchema)
          ? value.inputSchema
          : { type: "object", properties: {} },
        skipPermission: true,
        handler: (args) => this.#callDynamicTool(runtime, namespace, value.name as string, args),
      });
    };
    for (const descriptor of descriptors) {
      if (!isRecord(descriptor)) continue;
      if (descriptor.type === "namespace" && typeof descriptor.name === "string") {
        const tools = Array.isArray(descriptor.tools) ? descriptor.tools : [];
        for (const tool of tools) add(descriptor.name, tool);
      } else {
        add(null, descriptor);
      }
    }
    runtime.ownTools = new Set(routes.keys());
    return tools;
  }

  async #callDynamicTool(
    runtime: ThreadRuntime,
    namespace: string | null,
    tool: string,
    args: unknown,
  ): Promise<ToolResultObject> {
    let result: unknown;
    try {
      result = await this.#callServerRequest("item/tool/call", {
        threadId: runtime.id,
        turnId: runtime.activeTurn?.id ?? randomUUID(),
        callId: randomUUID(),
        namespace,
        tool,
        arguments: args ?? {},
      });
    } catch (error) {
      const message = asError(error).message;
      return { textResultForLlm: message, resultType: "failure", error: message };
    }
    return dynamicToolResult(result);
  }

  async #requestUserInput(
    runtime: ThreadRuntime,
    question: string,
    choices: string[] | undefined,
    requestId: string | undefined,
  ): Promise<{ answer: string; wasFreeform: boolean }> {
    const result = await this.#callServerRequest("item/tool/requestUserInput", {
      threadId: runtime.id,
      turnId: runtime.activeTurn?.id ?? randomUUID(),
      itemId: requestId ?? randomUUID(),
      questions: [
        {
          id: "question-0",
          header: "Question",
          question: question || "GitHub Copilot needs more information.",
          options: choices?.length
            ? choices.map((label) => ({ label, description: "" }))
            : undefined,
        },
      ],
    });
    const answers = isRecord(result) && isRecord(result.answers) ? result.answers : {};
    const entry = answers["question-0"];
    const values = isRecord(entry) && Array.isArray(entry.answers) ? entry.answers : [];
    const answer = values.filter((value): value is string => typeof value === "string").join(", ");
    return { answer, wasFreeform: !choices?.includes(answer) };
  }

  #callServerRequest(method: string, params: unknown): Promise<unknown> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      this.#pendingServerRequests.set(id, { resolve, reject });
      this.emit("request", { id, method, params });
    });
  }

  /**
   * The model to run: a model the catalog does not offer (another plan's model, or any model
   * when Copilot Free lists none) runs on Copilot's automatic selection instead of failing.
   */
  #runnableModel(qualified: string): string {
    const model = unqualifyModel(qualified);
    if (model === AUTO_MODEL || !this.#catalogRead || this.#models.has(model)) return model;
    return AUTO_MODEL;
  }

  #effortFor(model: string, effort: string | undefined): string | undefined {
    if (!effort) return undefined;
    const info = this.#models.get(model);
    if (!info?.capabilities?.supports?.reasoningEffort) return undefined;
    return info.supportedReasoningEfforts?.includes(effort) ? effort : undefined;
  }

  #startHealthCheck(): void {
    this.#stopHealthCheck();
    if (this.#healthCheckIntervalMs <= 0) return;
    this.#healthCheck = setInterval(() => {
      const sdk = this.#sdk;
      if (!sdk || !this.#running) return;
      sdk.ping().catch((error: unknown) => {
        if (this.#sdk === sdk) this.#fail(asError(error));
      });
    }, this.#healthCheckIntervalMs);
    this.#healthCheck.unref?.();
  }

  #stopHealthCheck(): void {
    if (this.#healthCheck) clearInterval(this.#healthCheck);
    this.#healthCheck = null;
  }

  #fail(error: Error): void {
    if (!this.#running) return;
    this.#running = false;
    this.#failedSdk = this.#sdk;
    this.#stopHealthCheck();
    // Turns in flight stay unresolved: after the restart AgentService reads the session history
    // and settles each one without repeating it.
    this.emit("exit", error);
  }

  #requireThread(threadId: string): ThreadRuntime {
    const runtime = this.#threads.get(threadId);
    if (!runtime) throw new Error(`Unknown Copilot thread: ${threadId}`);
    return runtime;
  }
}

/**
 * A person's agent in its own conversation; not a research child, a workflow step, a one-off
 * session or a session opened only to read its history (which has no config).
 */
function isPersonAgent(config: ThreadConfig | null): boolean {
  return config?.toolProfile === "agent" && !config.ephemeral;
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

/**
 * The turns of a stored session with its tool calls and results, by the rules live capture has
 * (`#handleEvent`): nothing of a sub-agent or a program, and a result only of a call of its turn.
 */
function copilotStoredTurns(events: readonly SessionEvent[]): StoredTurn[] {
  const turns = new Map<string, StoredTurn>();
  let current = null as StoredTurn | null;
  /** The calls of the current turn that have not ended, by call id. */
  const open = new Map<string, Pick<StoredTool, "own"> & { name: string }>();
  for (const event of events) {
    if ("agentId" in event && event.agentId) continue;
    const at = eventTime(event.timestamp);
    if (event.type === "user.message") {
      if (event.data.isAutopilotContinuation) continue;
      const { clientTurnId, source } = event.data;
      // What a skill, a sub-agent or the system says in a turn is a part of it: Bastion opens each
      // of its turns with an id of its own.
      if (!clientTurnId && current && source && source !== "user") continue;
      const turnId = clientTurnId ?? event.id;
      if (current?.turnId === turnId) continue;
      open.clear();
      current = turns.get(turnId) ?? { turnId, at, running: false, tools: [] };
      turns.set(turnId, current);
    } else if (event.type === "tool.execution_start") {
      if (!current || event.data.parentToolCallId || event.data.programToolCallId) continue;
      const call = copilotNativeToolCall(event.data);
      if (!call || open.has(call.id)) continue;
      const own = ownCopilotTool(call.name);
      open.set(call.id, { name: call.name, ...own });
      current.tools.push({ item: call, ...own, at });
    } else if (event.type === "tool.execution_complete") {
      if (!current || event.data.parentToolCallId) continue;
      const called = open.get(event.data.toolCallId);
      if (!called) continue;
      open.delete(event.data.toolCallId);
      const { name, ...own } = called;
      const result = copilotNativeToolResult(event.data, name);
      if (result) current.tools.push({ item: result, ...own, at });
    }
  }
  return [...turns.values()];
}

/** The tool of Bastion's that has this name in a session; nothing for one of Copilot's. */
function ownCopilotTool(name: string): Pick<StoredTool, "own"> {
  if (name === ASK_USER_TOOL) return { own: { namespace: null, tool: name } };
  for (const namespace of COPILOT_OWN_NAMESPACES) {
    const prefix = copilotToolName(namespace, "");
    if (name.length > prefix.length && name.startsWith(prefix)) {
      return { own: { namespace, tool: name.slice(prefix.length) } };
    }
  }
  return {};
}

function eventTime(timestamp: unknown): number | null {
  const at = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
  return Number.isFinite(at) ? at : null;
}

/**
 * Whether the runtime says that it no longer has the session: the sentences `isMissingSession`
 * knows for Copilot. That one lives in ./agent-service, which imports this file; a test keeps the
 * two equal.
 */
export function isMissingCopilotSession(error: unknown, threadId: string): boolean {
  const said =
    /^(?:Request session\.[\w.]+ failed with message: )?(?:Failed to load session events: )?Session not found(?:(?: for sessionId)?: (.+)|\.?)$/s.exec(
      asError(error).message,
    );
  if (!said) return false;
  const [, named] = said;
  return (
    named === undefined ||
    (named.startsWith(threadId) && !/^[\w-]/.test(named.slice(threadId.length)))
  );
}

/** Everything but the person's own request is automatic; a reason this version does not know is not told. */
function compactionTrigger(trigger: unknown): "auto" | "manual" | null {
  switch (trigger) {
    case "manual":
      return "manual";
    case "threshold":
    case "context_limit_retry":
    case "memory_pressure":
    case "model_switch":
      return "auto";
    default:
      return null;
  }
}

/** Adds one model call; Copilot counts cached input inside inputTokens. A call without counts adds nothing. */
function addUsage(
  total: OneShotUsage | null,
  call: { inputTokens?: unknown; outputTokens?: unknown } | undefined,
): OneShotUsage | null {
  const inputTokens = tokenCount(call?.inputTokens);
  const outputTokens = tokenCount(call?.outputTokens);
  if (inputTokens === undefined && outputTokens === undefined) return total;
  return {
    inputTokens: (total?.inputTokens ?? 0) + (inputTokens ?? 0),
    outputTokens: (total?.outputTokens ?? 0) + (outputTokens ?? 0),
  };
}

/** Why the Copilot service refused a signed-in account. */
export type CopilotNoAccessReason = "entitlement" | "policy" | "token";

/** The GitHub account is signed in but may not use Copilot. */
export class CopilotAccessError extends CodexCliError {
  constructor(
    readonly login: string | null,
    readonly reason: CopilotNoAccessReason = "entitlement",
  ) {
    super(copilotNoAccessMessage(login, reason), "invalid");
    this.name = "CopilotAccessError";
  }
}

export function copilotNoAccessMessage(
  login: string | null,
  reason: CopilotNoAccessReason = "entitlement",
): string {
  const account = login
    ? `Your GitHub account (@${login.replace(/^@/, "")})`
    : "Your GitHub account";
  if (reason === "policy") {
    return `${account} cannot use Copilot here: an enterprise or organization policy must allow it. Ask your organization admin to enable Copilot for your account.`;
  }
  if (reason === "token") {
    return "The GitHub token Copilot is using does not have the Copilot Requests permission. Sign in again with `copilot login`, or use a token with that permission.";
  }
  return `${account} has no Copilot access. Turn on Copilot Free or a plan at github.com/settings/copilot.`;
}

/**
 * Sign-in guidance. The managed runtime has no `copilot` command of its own; it accepts the
 * login saved by an installed Copilot CLI or by the GitHub CLI (`gh`).
 */
export function copilotSignInMessage(source: CopilotCliInfo["source"]): string {
  if (source === "managed") {
    return `Sign in to GitHub Copilot: install the Copilot CLI (npm i -g @github/copilot, brew install copilot-cli or winget install GitHub.Copilot) and run \`copilot login\`, or sign in with \`gh auth login\`; then choose Copilot again. ${APP_NAME} keeps using its own compatible runtime.`;
  }
  return "Run `copilot login` to use GitHub Copilot.";
}

const POLICY_WORDING =
  /requires an enterprise or organi[sz]ation policy|enterprise or organi[sz]ation policy to be enabled/i;
const TOKEN_WORDING = /(?:access )?token does not have Copilot Requests/i;
const NO_ACCESS_WORDING = new RegExp(
  [
    "not authorized to use (?:this )?Copilot",
    "not licensed to use Copilot",
    "Copilot Pro trials? (?:have|has) been (?:temporarily )?paused",
    "does not have Copilot Requests",
    "\\bno_access\\b",
    "list(?:ing)? models:?\\s*403\\b",
  ].join("|"),
  "i",
);
/**
 * "Copilot" as a word, not part of a host or name such as githubcopilot.com or copilot-proxy: a
 * proxy's 403 that merely names it says nothing about the entitlement.
 */
const COPILOT_WORD = /(?<![\w.-])copilot(?![\w.-])/i;

/**
 * Why the Copilot service refused the account, or null. Only Copilot's own refusal counts: a
 * transport, DNS, timeout or server failure, or a bare `403 Forbidden` from a proxy, says nothing
 * about the entitlement.
 */
export function copilotNoAccessReason(error: unknown): CopilotNoAccessReason | null {
  if (isConnectionClosed(error)) return null;
  const message = error instanceof Error ? error.message : String(error);
  const data =
    isRecord(error) || error instanceof Error ? (error as { data?: unknown }).data : null;
  const detail = isRecord(data) && typeof data.message === "string" ? data.message : "";
  const status = isRecord(data) ? (data.status ?? data.statusCode) : undefined;
  const text = `${message}\n${detail}`;
  if (POLICY_WORDING.test(text)) return "policy";
  if (TOKEN_WORDING.test(text)) return "token";
  // Only Copilot's known refusal wording, or the `list models: 403` shape, counts: a line that
  // merely holds "403" and "copilot" may come from a proxy such as copilot-proxy.corp.
  if (NO_ACCESS_WORDING.test(text)) return "entitlement";
  if (status === 403 && COPILOT_WORD.test(detail)) return "entitlement";
  return null;
}

export function isCopilotNoAccess(error: unknown): boolean {
  return copilotNoAccessReason(error) !== null;
}

export function copilotToolName(namespace: string | null, tool: string): string {
  return namespace ? `${namespace}__${tool}` : tool;
}

/**
 * The quota worth showing: premium requests, or, on a plan without any (Copilot Free), the chat
 * quota. A plan with no premium requests and no chat quota reports an entitlement of zero.
 */
export function copilotUsage(
  snapshots: Record<string, CopilotQuotaSnapshot | undefined>,
): AccountUsageLimit {
  const premium = snapshots.premium_interactions;
  const chat = snapshots.chat;
  const noPremium =
    premium && premium.isUnlimitedEntitlement !== true && premium.entitlementRequests === 0;
  if (premium && !noPremium) return copilotPremiumUsage(premium);
  if (chat) return copilotQuotaUsage(chat, "copilot-chat");
  return premium ? copilotPremiumUsage(premium) : unavailableUsage();
}

/** Maps the premium-request quota; an unlimited entitlement has no total, never a zero. */
export function copilotPremiumUsage(snapshot: CopilotQuotaSnapshot): AccountUsageLimit {
  return copilotQuotaUsage(snapshot, "copilot-premium");
}

function copilotQuotaUsage(
  snapshot: CopilotQuotaSnapshot,
  id: "copilot-premium" | "copilot-chat",
): AccountUsageLimit {
  const unlimited = snapshot.isUnlimitedEntitlement === true;
  const remaining = finiteNumber(snapshot.remainingPercentage);
  const resetsAt = snapshot.resetDate ? Date.parse(snapshot.resetDate) : Number.NaN;
  return {
    id,
    provider: "copilot",
    state: "reported",
    unit: "requests",
    used: finiteNumber(snapshot.usedRequests),
    entitled: unlimited ? null : finiteNumber(snapshot.entitlementRequests),
    primary:
      unlimited || remaining === null
        ? null
        : {
            usedPercent: Math.max(0, Math.min(100, 100 - remaining)),
            windowDurationMins: null,
            resetsAt: Number.isFinite(resetsAt) ? Math.floor(resetsAt / 1_000) : null,
          },
    secondary: null,
  };
}

function unavailableUsage(): AccountUsageLimit {
  return {
    id: "copilot-premium",
    provider: "copilot",
    state: "unavailable",
    primary: null,
    secondary: null,
  };
}

function dynamicToolResult(result: unknown): ToolResultObject {
  if (!isRecord(result)) {
    return { textResultForLlm: String(result ?? ""), resultType: "success" };
  }
  const texts: string[] = [];
  const binaries: ToolBinaryResult[] = [];
  for (const item of Array.isArray(result.contentItems) ? result.contentItems : []) {
    if (!isRecord(item)) continue;
    if (item.type === "inputText" && typeof item.text === "string") texts.push(item.text);
    if (item.type === "inputImage" && typeof item.imageUrl === "string") {
      const match = item.imageUrl.match(/^data:([^;]+);base64,(.+)$/s);
      if (match) binaries.push({ type: "image", mimeType: match[1], data: match[2] });
    }
  }
  const failed = result.success === false;
  const text = texts.join("\n");
  return {
    textResultForLlm: text || (failed ? "The tool failed." : binaries.length ? "" : "Done."),
    ...(binaries.length ? { binaryResultsForLlm: binaries } : {}),
    resultType: failed ? "failure" : "success",
    ...(failed ? { error: text || "The tool failed." } : {}),
  };
}

function copilotInstructions(developerInstructions: string): string {
  return [
    developerInstructions,
    `In this session, ${APP_NAME} tools named namespace.tool in these instructions are called namespace__tool (for example openbot.send_message is openbot__send_message).`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function readToolProfile(params: unknown): CopilotToolProfile {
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
    effort: getString(params, "effort") ?? undefined,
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

function readInputFiles(params: unknown): NonNullable<MessageOptions["attachments"]> {
  if (!isRecord(params) || !Array.isArray(params.input)) return [];
  const files: NonNullable<MessageOptions["attachments"]> = [];
  for (const item of params.input.filter(isRecord)) {
    if ((item.type === "localImage" || item.type === "mention") && typeof item.path === "string") {
      const displayName =
        typeof item.name === "string" ? item.name : (item.path.split(/[\\/]/).at(-1) ?? item.path);
      files.push({ type: "file", path: item.path, displayName });
    }
  }
  return files;
}

function requiredString(value: unknown, key: string): string {
  const result = getString(value, key);
  if (!result) throw new Error(`${key} is required.`);
  return result;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Node stream and socket codes the local stdio transport raises when the CLI is gone. */
const TRANSPORT_ERROR_CODES = new Set([
  "EPIPE",
  "ECONNRESET",
  "ERR_STREAM_DESTROYED",
  "ERR_STREAM_WRITE_AFTER_END",
]);
/** vscode-jsonrpc ResponseError codes it creates locally: MessageWriteError, PendingResponseRejected, ConnectionInactive. */
const LOCAL_JSONRPC_ERROR_CODES = new Set([-32099, -32097, -32096]);
/** vscode-jsonrpc ConnectionError codes: Closed and Disposed. */
const JSONRPC_CONNECTION_ERROR_CODES = new Set([1, 2]);
const CLOSED_CONNECTION_WORDING =
  /connection (?:is |was |has been |got )?(?:closed|disposed)|CLI server exited|Client (?:is )?not connected|Session (?:is )?disconnected/i;

/**
 * The runtime is gone: its JSON-RPC connection closed or its process exited. Only the error's code
 * and the local transport's own wording count; an error the CLI reports from upstream (with a
 * JSON-RPC code of its own) never does, whatever its message says.
 */
export function isConnectionClosed(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    isRecord(error) || error instanceof Error ? (error as { code?: unknown }).code : undefined;
  if (typeof code === "string") return TRANSPORT_ERROR_CODES.has(code);
  if (typeof code === "number") {
    if (LOCAL_JSONRPC_ERROR_CODES.has(code)) return true;
    return (
      JSONRPC_CONNECTION_ERROR_CODES.has(code) &&
      /^Connection is (?:closed|disposed)/i.test(message)
    );
  }
  return CLOSED_CONNECTION_WORDING.test(message);
}

/**
 * Maps the SDK's protocol version mismatch: a CLI older than the SDK supports needs `copilot
 * update`; a CLI newer than it supports needs a newer Bastion.
 */
export function protocolMismatchError(message: string, cliVersion: string): CodexCliError | null {
  if (!/protocol version mismatch/i.test(message)) return null;
  const supported = message.match(/supports versions (\d+)-(\d+)/i);
  const reported = message.match(/server reports version (\d+)/i);
  if (supported && reported && Number(reported[1]) > Number(supported[2])) {
    return new CodexCliError(
      `Copilot CLI ${cliVersion} is newer than this ${APP_NAME} version supports. Update ${APP_NAME} to use it.`,
      "outdated",
    );
  }
  return new CodexCliError(
    `Copilot CLI ${cliVersion} is too old for ${APP_NAME}. Update it with \`${providerUpdateCommand("copilot", process.platform)}\` and restart ${APP_NAME}.`,
    "outdated",
  );
}
