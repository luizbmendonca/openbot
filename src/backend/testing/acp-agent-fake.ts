import {
  agent,
  type InitializeResponse,
  type McpServer,
  methods,
  ndJsonStream,
  RequestError,
  type SessionUpdate,
  type StopReason,
  type ToolCall,
  type ToolCallContent,
  type ToolCallUpdate,
} from "@agentclientprotocol/sdk";
import type { AcpTransport } from "../acp-rpc";

/** What a scripted prompt can do, as a real ACP agent would during session/prompt. */
export interface FakePromptContext {
  sessionId: string;
  text: string;
  prompt: unknown[];
  signal: AbortSignal;
  update(update: SessionUpdate): Promise<void>;
  requestPermission(
    options: Array<{ optionId: string; name: string; kind: string }>,
    toolCall?: Record<string, unknown>,
  ): Promise<unknown>;
  /** Calls a tool on the session's MCP server the way the agent's MCP client would. */
  callTool(name: string, args: unknown): Promise<unknown>;
  listTools(): Promise<unknown>;
  /** Resolves when the client cancels this prompt. */
  cancelled: Promise<void>;
}

export interface FakeSession {
  id: string;
  cwd: string;
  mcpServers: McpServer[];
  systemPrompt: unknown;
  /** Replayed on session/load. */
  history: SessionUpdate[];
  model: string;
}

/**
 * A fake ACP agent built with the official SDK, connected through in-memory streams. The SDK
 * validates every request the adapter sends against the ACP schema.
 */
export class FakeAcpAgent {
  initialize: Partial<InitializeResponse> = {};
  newSessionError: { code: number; message: string } | null = null;
  /** How session/load answers an unknown session id. */
  missingSession: { code: number; message: string; data?: unknown } | null = null;
  /** How authenticate answers; null accepts it. */
  authenticateError: { code: number; message: string } | null = null;
  /** When set, session/load replays and answers only once this settles. */
  loadGate: Promise<void> | null = null;
  /** Runs before session/set_model is answered (to have the agent die there). */
  onSetModel: () => void = () => undefined;
  readonly sessions = new Map<string, FakeSession>();
  readonly requests: Array<{ method: string; params: unknown }> = [];
  readonly cancels: string[] = [];
  /** The models every session reports (Gemini's unstable `models` field); null for none. */
  models: {
    availableModels: Array<{ modelId: string; name: string }>;
    currentModelId: string;
  } | null = {
    availableModels: [
      { modelId: "auto", name: "Auto" },
      { modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
    ],
    currentModelId: "gemini-2.5-pro",
  };
  onPrompt: (context: FakePromptContext) => Promise<StopReason> = async (context) => {
    await context.update(textChunk(`echo: ${context.text}`));
    return "end_turn";
  };
  #nextSession = 1;
  #cancels = new Map<string, () => void>();
  #close: (() => void) | null = null;
  #exitHandler: ((error: Error) => void) | null = null;

  /** The client side of a new connection; pass it as the adapter's transport. */
  transport(): AcpTransport {
    const toAgent = new TransformStream<Uint8Array, Uint8Array>();
    const toClient = new TransformStream<Uint8Array, Uint8Array>();
    const connection = this.#app().connect(ndJsonStream(toClient.writable, toAgent.readable));
    this.#close = () => connection.close();
    return {
      readable: toClient.readable,
      writable: toAgent.writable,
      onExit: (handler) => {
        this.#exitHandler = handler;
      },
      close: async () => connection.close(),
    };
  }

  /** The agent process dies. */
  kill(): void {
    this.#exitHandler?.(new Error("The agent CLI exited unexpectedly (signal SIGKILL)."));
    this.#close?.();
  }

  #record(method: string, params: unknown): void {
    this.requests.push({ method, params: structuredClone(params) });
  }

  #app() {
    return agent({ name: "fake-acp" })
      .onRequest(methods.agent.initialize, ({ params }) => {
        this.#record("initialize", params);
        return {
          protocolVersion: 1,
          authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
          agentInfo: { name: "fake-agent", version: "1.0.0" },
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { close: {} },
            promptCapabilities: { image: true, embeddedContext: true },
            mcpCapabilities: { http: true, sse: true },
          },
          ...this.initialize,
        } as InitializeResponse;
      })
      .onRequest(methods.agent.authenticate, ({ params }) => {
        this.#record("authenticate", params);
        if (this.authenticateError) {
          throw new RequestError(this.authenticateError.code, this.authenticateError.message);
        }
        return {};
      })
      .onRequest(methods.agent.auth.status, ({ params }) => {
        this.#record("auth/status", params);
        return {
          state: "authenticated",
          accounts: [{ label: "xAI account", email: "grok@example.com", active: true }],
        };
      })
      .onRequest(methods.agent.session.new, ({ params }) => {
        this.#record("session/new", params);
        if (this.newSessionError) {
          throw new RequestError(this.newSessionError.code, this.newSessionError.message);
        }
        const id = `session-${this.#nextSession++}`;
        this.sessions.set(id, {
          id,
          cwd: params.cwd,
          mcpServers: params.mcpServers,
          systemPrompt: params.systemPrompt ?? null,
          history: [],
          model: this.models?.currentModelId ?? "default",
        });
        return {
          sessionId: id,
          ...(this.models ? ({ models: structuredClone(this.models) } as object) : {}),
        };
      })
      .onRequest(methods.agent.session.load, async ({ params, client }) => {
        this.#record("session/load", params);
        const session = this.sessions.get(params.sessionId);
        if (!session) {
          throw new RequestError(
            this.missingSession?.code ?? -32602,
            this.missingSession?.message ?? `Session not found: ${params.sessionId}`,
            this.missingSession?.data,
          );
        }
        if (this.loadGate) await this.loadGate;
        session.mcpServers = params.mcpServers;
        session.cwd = params.cwd;
        for (const update of session.history) {
          await client.notify(methods.client.session.update, {
            sessionId: session.id,
            update,
          });
        }
        return this.models ? ({ models: structuredClone(this.models) } as object) : {};
      })
      .onRequest(methods.agent.session.resume, ({ params }) => {
        this.#record("session/resume", params);
        const session = this.sessions.get(params.sessionId);
        if (!session) throw new RequestError(-32602, `Session not found: ${params.sessionId}`);
        session.mcpServers = params.mcpServers ?? [];
        session.cwd = params.cwd;
        // No replay: that is what sets it apart from session/load.
        return this.models ? ({ models: structuredClone(this.models) } as object) : {};
      })
      .onRequest(methods.agent.session.close, ({ params }) => {
        this.#record("session/close", params);
        return {};
      })
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        this.#record("session/prompt", params);
        const session = this.sessions.get(params.sessionId);
        if (!session) throw new RequestError(-32602, "Session not found");
        const text = params.prompt
          .map((block) => (block.type === "text" ? block.text : ""))
          .join("");
        session.history.push(userChunk(text));
        const controller = new AbortController();
        const cancelled = new Promise<void>((resolve) => {
          this.#cancels.set(session.id, () => {
            controller.abort();
            resolve();
          });
        });
        const context: FakePromptContext = {
          sessionId: session.id,
          text,
          prompt: params.prompt,
          signal: controller.signal,
          cancelled,
          update: async (update) => {
            if (
              update.sessionUpdate === "agent_message_chunk" ||
              update.sessionUpdate === "tool_call" ||
              update.sessionUpdate === "tool_call_update"
            ) {
              session.history.push(update);
            }
            await client.notify(methods.client.session.update, { sessionId: session.id, update });
          },
          requestPermission: (options, toolCall) =>
            client.request(methods.client.session.requestPermission, {
              sessionId: session.id,
              toolCall: (toolCall ?? {
                toolCallId: "call-1",
                title: "Run a tool",
                status: "pending",
              }) as never,
              options: options as never,
            }),
          callTool: (name, args) => mcpRequest(session, "tools/call", { name, arguments: args }),
          listTools: () => mcpRequest(session, "tools/list", {}),
        };
        try {
          return { stopReason: await this.onPrompt(context) };
        } finally {
          this.#cancels.delete(session.id);
        }
      })
      .onNotification(methods.agent.session.cancel, ({ params }) => {
        this.cancels.push(params.sessionId);
        this.#cancels.get(params.sessionId)?.();
      })
      .onRequest("*", ({ method, params }) => {
        this.#record(method, params);
        if (method === "session/set_model" && isObject(params)) {
          this.onSetModel();
          const session = this.sessions.get(String(params.sessionId));
          if (session) session.model = String(params.modelId);
          return {};
        }
        throw RequestError.methodNotFound(method);
      });
  }
}

export function textChunk(text: string): SessionUpdate {
  return { sessionUpdate: "agent_message_chunk", content: { type: "text", text } };
}

export function userChunk(text: string): SessionUpdate {
  return { sessionUpdate: "user_message_chunk", content: { type: "text", text } };
}

export function toolCallUpdate(id: string): SessionUpdate {
  return { sessionUpdate: "tool_call", toolCallId: id, title: "tool", status: "completed" };
}

/** The agent announces one of its tool calls (`tool_call`), as running unless told otherwise. */
export function toolCallStarted(id: string, fields: Partial<ToolCall> = {}): SessionUpdate {
  return {
    sessionUpdate: "tool_call",
    toolCallId: id,
    title: "tool",
    status: "in_progress",
    ...fields,
  };
}

/** What changed in a tool call (`tool_call_update`): only the fields given. */
export function toolCallChanged(id: string, fields: Partial<ToolCallUpdate> = {}): SessionUpdate {
  return { sessionUpdate: "tool_call_update", ...fields, toolCallId: id };
}

/** Text as the content of a tool call. */
export function toolCallText(text: string): ToolCallContent {
  return { type: "content", content: { type: "text", text } };
}

/** The tokens in the session's context after a model call (`usage_update`). */
export function contextUse(used: number, size = 1_048_576): SessionUpdate {
  return { sessionUpdate: "usage_update", used, size };
}

/** Speaks MCP Streamable HTTP to the session's bridge, as an agent's MCP client does. */
async function mcpRequest(
  session: FakeSession,
  method: string,
  params: unknown,
  headers?: Record<string, string>,
): Promise<unknown> {
  const server = session.mcpServers.find(
    (candidate): candidate is Extract<McpServer, { type: "http" }> =>
      "type" in candidate && candidate.type === "http",
  );
  if (!server) throw new Error("The session has no HTTP MCP server.");
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`MCP HTTP ${response.status}`);
  const body = (await response.json()) as { result?: unknown; error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  return body.result;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
