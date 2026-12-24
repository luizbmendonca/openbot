import type {
  GetAuthStatusResponse,
  MessageOptions,
  ModelInfo,
  ResumeSessionConfig,
  SessionConfig,
  SessionEvent,
} from "@github/copilot-sdk";
import type { CopilotQuotaSnapshot, CopilotSdkClient, CopilotSdkSession } from "../copilot-client";

/** In-memory stand-in for the GitHub Copilot SDK; no CLI, account or network is involved. */
export class FakeCopilotSession implements CopilotSdkSession {
  readonly sent: MessageOptions[] = [];
  readonly models: Array<[string, string | undefined]> = [];
  aborted = 0;
  disconnected = false;
  sendError: Error | null = null;
  /** Like the runtime, report the prompt as consumed (user.message) when it is sent. */
  consumeOnSend = true;

  constructor(
    readonly sessionId: string,
    private readonly onEvent: ((event: SessionEvent) => void) | undefined,
    private readonly history: () => SessionEvent[],
  ) {}

  emit(event: SessionEvent): void {
    this.onEvent?.(event);
  }

  async send(options: MessageOptions): Promise<string> {
    if (this.sendError) throw this.sendError;
    this.sent.push(options);
    const messageId = `message-${this.sent.length}`;
    if (this.consumeOnSend) {
      this.emit(
        copilotEvent("user.message", {
          content: options.prompt,
          messageId,
          ...(options.clientTurnId ? { clientTurnId: options.clientTurnId } : {}),
        }),
      );
    }
    return messageId;
  }

  async abort(): Promise<void> {
    this.aborted += 1;
  }

  async setModel(model: string, options?: { reasoningEffort?: string }): Promise<void> {
    this.models.push([model, options?.reasoningEffort]);
  }

  async getEvents(): Promise<SessionEvent[]> {
    return this.history();
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;
  }
}

export class FakeCopilotSdk implements CopilotSdkClient {
  auth: GetAuthStatusResponse = {
    isAuthenticated: true,
    authType: "user",
    host: "https://github.com",
    login: "octocat",
  };
  readonly created: SessionConfig[] = [];
  readonly resumed: Array<{ id: string; config: ResumeSessionConfig }> = [];
  readonly sessions: FakeCopilotSession[] = [];
  /** Session ids deleteSession removed. */
  readonly deleted: string[] = [];
  history: SessionEvent[] = [];
  quotaError: Error | null = null;
  pingError: Error | null = null;
  startError: Error | null = null;
  listModelsError: Error | null = null;
  /** What listModels returns; Copilot Free returns none. */
  models: ModelInfo[] | null = null;
  quota: Record<string, CopilotQuotaSnapshot | undefined> | null = null;
  #exitHandler: ((error: Error) => void) | null = null;

  /** The runtime process dies (like a kill), without the connection reporting it yet. */
  exit(error = new Error("The Copilot runtime exited unexpectedly (signal SIGKILL).")): void {
    this.#exitHandler?.(error);
  }
  onExit(handler: (error: Error) => void): void {
    this.#exitHandler = handler;
  }

  async start(): Promise<void> {
    if (this.startError) throw this.startError;
  }
  async stop(): Promise<unknown> {
    return [];
  }
  async ping(): Promise<unknown> {
    if (this.pingError) throw this.pingError;
    return {};
  }
  async getAuthStatus(): Promise<GetAuthStatusResponse> {
    return this.auth;
  }
  async listModels(): Promise<ModelInfo[]> {
    if (this.listModelsError) throw this.listModelsError;
    return this.models ?? FAKE_COPILOT_MODELS;
  }
  async getQuota(): Promise<Record<string, CopilotQuotaSnapshot | undefined>> {
    if (this.quotaError) throw this.quotaError;
    if (this.quota) return this.quota;
    return {
      premium_interactions: {
        isUnlimitedEntitlement: false,
        entitlementRequests: 300,
        usedRequests: 120,
        remainingPercentage: 60,
        overage: 0,
        resetDate: "2027-01-01T00:00:00Z",
      },
    };
  }
  async createSession(config: SessionConfig): Promise<CopilotSdkSession> {
    this.created.push(config);
    return this.#session(config.sessionId ?? "generated", config.onEvent);
  }
  async resumeSession(id: string, config: ResumeSessionConfig): Promise<CopilotSdkSession> {
    this.resumed.push({ id, config });
    return this.#session(id, config.onEvent);
  }
  async deleteSession(id: string): Promise<void> {
    this.deleted.push(id);
  }
  #session(id: string, onEvent: ((event: SessionEvent) => void) | undefined): FakeCopilotSession {
    const session = new FakeCopilotSession(id, onEvent, () => this.history);
    this.sessions.push(session);
    return session;
  }
}

export const FAKE_COPILOT_MODELS = [
  {
    id: "gpt-5.4",
    name: "GPT-5.4",
    capabilities: {
      supports: { vision: true, reasoningEffort: true },
      limits: { max_context_window_tokens: 200_000 },
    },
    policy: { state: "enabled", terms: "" },
    billing: { multiplier: 1 },
    supportedReasoningEfforts: ["low", "medium", "high"],
    defaultReasoningEffort: "medium",
  },
  {
    id: "claude-sonnet-4.6",
    name: "Claude Sonnet 4.6",
    capabilities: {
      supports: { vision: true, reasoningEffort: false },
      limits: { max_context_window_tokens: 200_000 },
    },
    billing: { multiplier: 1 },
  },
  {
    id: "o9-preview",
    name: "Disabled model",
    capabilities: {
      supports: { vision: false, reasoningEffort: false },
      limits: { max_context_window_tokens: 1 },
    },
    policy: { state: "disabled", terms: "" },
  },
] as ModelInfo[];

let eventCounter = 0;
export function copilotEvent(
  type: string,
  data: Record<string, unknown>,
  agentId?: string,
): SessionEvent {
  eventCounter += 1;
  return {
    id: `event-${eventCounter}`,
    parentId: null,
    timestamp: new Date(0).toISOString(),
    type,
    data,
    ...(agentId ? { agentId } : {}),
  } as unknown as SessionEvent;
}

/** Copilot starts one of its tools (`tool.execution_start`). */
export function copilotToolStart(
  toolCallId: string,
  toolName: string,
  args?: unknown,
  extra: Record<string, unknown> = {},
): SessionEvent {
  return copilotEvent("tool.execution_start", {
    toolCallId,
    toolName,
    ...(args === undefined ? {} : { arguments: args }),
    ...extra,
  });
}

/**
 * A tool ended (`tool.execution_complete`): with the text the model is given, or with an error.
 * The event names the call, not the tool.
 */
export function copilotToolComplete(
  toolCallId: string,
  outcome: { content: string } | { error: string },
  extra: Record<string, unknown> = {},
): SessionEvent {
  return copilotEvent("tool.execution_complete", {
    toolCallId,
    ...("error" in outcome
      ? { success: false, error: { message: outcome.error } }
      : { success: true, result: { content: outcome.content } }),
    ...extra,
  });
}

/**
 * Copilot finished compacting the context (`session.compaction_complete`), as runtime 1.0.34 sends
 * it, without the fields nobody here reads.
 */
export function copilotCompaction(
  data: Record<string, unknown> = {},
  agentId?: string,
): SessionEvent {
  return copilotEvent(
    "session.compaction_complete",
    {
      success: true,
      preCompactionTokens: 124_454,
      postCompactionTokens: 14_011,
      trigger: "threshold",
      summaryContent: "What was said so far.",
      ...data,
    },
    agentId,
  );
}

/**
 * Copilot dropped the oldest messages (`session.truncation`), as runtime 1.0.34 sends it after its
 * own summary failed.
 */
export function copilotTruncation(
  data: Record<string, unknown> = {},
  agentId?: string,
): SessionEvent {
  return copilotEvent(
    "session.truncation",
    {
      tokenLimit: 128_000,
      preTruncationTokensInMessages: 164_303,
      preTruncationMessagesLength: 11,
      postTruncationTokensInMessages: 87_881,
      postTruncationMessagesLength: 4,
      tokensRemovedDuringTruncation: 76_422,
      messagesRemovedDuringTruncation: 7,
      performedBy: "BasicTruncator",
      ...data,
    },
    agentId,
  );
}

/** What one model call used (`assistant.usage`); cached input is part of `inputTokens`. */
export function copilotModelCall(inputTokens: unknown, outputTokens: unknown): SessionEvent {
  return copilotEvent("assistant.usage", {
    model: "gpt-5.4",
    inputTokens,
    outputTokens,
    cacheReadTokens: 400,
  });
}
