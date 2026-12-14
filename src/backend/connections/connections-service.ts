import type {
  ConnectionFailure,
  ConnectionTestRead,
  ConnectionTool,
  McpConnection,
} from "../../shared/ipc";
import { type DynamicToolCallParams, type DynamicToolResult, isRecord } from "../protocol";
import {
  type CodexOriginBridge,
  type ConnectionOutcome,
  classifyCallError,
  classifyCallResult,
  firstText,
  isInvalidArguments,
  type McpCallResult,
  needsOriginInteraction,
  needsSignIn,
  notFound,
  scopedTools,
  toConnectionTool,
} from "./codex-origin";
import type { ConnectionInput, ConnectionStore } from "./connection-store";
import { redactError, redactText } from "./redact";

export const BASTION_CONNECTIONS_NAMESPACE = "bastion_connections";

/** Dynamic tools that every Codex agent receives; Claude agents get the same tools over MCP. */
export const BASTION_CONNECTIONS_DYNAMIC_TOOLS = {
  type: "namespace",
  name: BASTION_CONNECTIONS_NAMESPACE,
  description:
    "Use MCP servers the user linked in Bastion. Each connection is called through its origin app, which keeps the sign-in.",
  tools: [
    {
      type: "function",
      name: "list_connections",
      description:
        "List the MCP connections the user linked in Bastion, with their state, app scope and tools (with input schemas).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      type: "function",
      name: "call_connection_tool",
      description:
        "Call a tool of a Bastion MCP connection. Use a connectionId and tool name from list_connections.",
      inputSchema: {
        type: "object",
        properties: {
          connectionId: { type: "string" },
          tool: { type: "string" },
          arguments: { type: "object" },
        },
        required: ["connectionId", "tool"],
        additionalProperties: false,
      },
    },
  ],
} as const;

export const NO_TEST_READ_REASON =
  "No read-only tool without required inputs; ask the assistant to pick one.";

/**
 * Failures of one test read that let the next candidate run (see #tryCandidates). not-found does
 * so only when the server no longer offers that one tool, not when the whole server is gone.
 */
const NEXT_CANDIDATE_FAILURES: ReadonlySet<ConnectionFailure | null> =
  new Set<ConnectionFailure | null>(["tool-error", "invalid-arguments", "not-found"]);

export const BASTION_CONNECTIONS_INSTRUCTIONS = `Use ${BASTION_CONNECTIONS_NAMESPACE}.list_connections to find MCP connections the user linked in Bastion and ${BASTION_CONNECTIONS_NAMESPACE}.call_connection_tool to use them. The origin app keeps the sign-in; never ask the user for credentials for them.`;

/**
 * Owns linked connections: persistence, the test read that decides their state and the calls
 * agents make through them. Any agent may use any connection (no per-agent control, issue #23).
 */
export class ConnectionsService {
  readonly #store: ConnectionStore;
  readonly #bridge: CodexOriginBridge;
  readonly #onChanged: (connections: McpConnection[]) => void;
  readonly #inFlight = new Map<string, Promise<McpConnection>>();
  /** The tail of each server's test-read queue (see #onServer). */
  readonly #serverQueues = new Map<string, Promise<unknown>>();

  constructor(
    store: ConnectionStore,
    bridge: CodexOriginBridge,
    onChanged: (connections: McpConnection[]) => void,
  ) {
    this.#store = store;
    this.#bridge = bridge;
    this.#onChanged = onChanged;
  }

  get bridge(): CodexOriginBridge {
    return this.#bridge;
  }

  initialize(): Promise<void> {
    return this.#store.initialize();
  }

  list(): McpConnection[] {
    return this.#store.list();
  }

  /** Stores a confirmed connection in the "testing" state; call test() to run its test read. */
  async add(input: ConnectionInput): Promise<McpConnection> {
    const saved = await this.#store.upsert(input);
    this.#emit();
    return saved;
  }

  /** Saves a confirmed connection, then runs its test read. */
  async save(input: ConnectionInput): Promise<McpConnection> {
    return this.test((await this.add(input)).id);
  }

  /**
   * Runs a connection's test read; a second request while one runs joins it. Test reads of one
   * server run one at a time (different servers run in parallel), because the bridge tracks
   * elicitations per server: two concurrent reads of apps of one bundle server would share it.
   */
  test(connectionId: string): Promise<McpConnection> {
    const running = this.#inFlight.get(connectionId);
    if (running) return running;
    const connection = this.#store.get(connectionId);
    if (!connection) return Promise.reject(new Error(`Unknown connection: ${connectionId}`));
    const test = this.#onServer(connection.reference.server, () =>
      this.#runTest(connectionId),
    ).finally(() => {
      if (this.#inFlight.get(connectionId) === test) this.#inFlight.delete(connectionId);
    });
    this.#inFlight.set(connectionId, test);
    return test;
  }

  /** Runs a task after the server's earlier queued tasks settle, whether they failed or not. */
  #onServer<T>(server: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#serverQueues.get(server) ?? Promise.resolve();
    const run = previous.then(task);
    const tail = run.catch(() => undefined);
    this.#serverQueues.set(server, tail);
    void tail.then(() => {
      if (this.#serverQueues.get(server) === tail) this.#serverQueues.delete(server);
    });
    return run;
  }

  async #runTest(connectionId: string): Promise<McpConnection> {
    const connection = this.#store.get(connectionId);
    if (!connection) throw new Error(`Unknown connection: ${connectionId}`);
    if (connection.state !== "testing") {
      await this.#store.setState(connection.id, { state: "testing", failure: null, reason: null });
      this.#emit();
    }
    const server = connection.reference.server;
    const app = connection.reference.app ?? null;
    let outcome: ConnectionOutcome;
    let winner: ConnectionTestRead | null = null;
    let tools = connection.tools;
    try {
      const listed = (await this.#bridge.listServers()).find((item) => item.name === server);
      if (!listed) {
        outcome = notFound(server);
      } else if (listed.needsSignIn) {
        outcome = needsSignIn(server);
      } else if (app && listed.tools.length && !scopedTools(listed.tools, app).length) {
        outcome = {
          state: "unavailable",
          failure: "not-found",
          reason: `${server} no longer offers tools for ${app.name}.`,
        };
      } else {
        // A retest never widens a connection: a scoped one keeps only its app's tools, and an
        // unscoped one only the tools saved at confirm time (missing ones drop, new ones never join).
        const saved = new Set(connection.tools.map((tool) => tool.name));
        const current = app
          ? scopedTools(listed.tools, app)
          : listed.tools.filter((tool) => saved.has(tool.name));
        if (current.length) tools = current.map(toConnectionTool);
        const run = await this.#tryCandidates(connection, tools);
        outcome = run.outcome;
        winner = run.winner;
      }
    } catch (error) {
      outcome = classifyCallError(error, server);
    }
    // The server asked for interaction (an MCP elicitation) that Bastion declined.
    if (this.#bridge.takeElicitation(server) && outcome.state !== "available") {
      outcome = needsOriginInteraction(server);
    }
    const updated = await this.#store.setState(connection.id, {
      ...outcome,
      tools,
      testedAt: new Date().toISOString(),
      ...(winner ? { testRead: winner } : {}),
    });
    this.#emit();
    return updated;
  }

  /**
   * Tries the connection's test reads in order and stops at the first that succeeds. A tool error,
   * rejected arguments or a tool the server no longer offers moves on to the next one; sign-in,
   * interaction, transport and compatibility failures stop at once, because another tool would
   * only hide them. When every read fails, the last reason is kept and the tools tried are named.
   */
  async #tryCandidates(
    connection: McpConnection,
    tools: readonly ConnectionTool[],
  ): Promise<{ outcome: ConnectionOutcome; winner: ConnectionTestRead | null }> {
    const server = connection.reference.server;
    const testRead = connection.testRead;
    // Records saved before Bastion picked test reads have no candidates: their testRead is the one.
    const candidates = testRead
      ? [
          testRead,
          ...(connection.testCandidates ?? []).filter((item) => item.tool !== testRead.tool),
        ]
      : [];
    if (!candidates.length) {
      return {
        outcome: { state: "unavailable", failure: "no-test-read", reason: NO_TEST_READ_REASON },
        winner: null,
      };
    }
    const tried: string[] = [];
    let outcome: ConnectionOutcome | null = null;
    for (const candidate of candidates) {
      tried.push(candidate.tool);
      if (!tools.some((tool) => tool.name === candidate.tool)) {
        outcome = {
          state: "unavailable",
          failure: "not-found",
          reason: `${server} no longer offers the test tool ${candidate.tool}.`,
        };
        continue;
      }
      this.#bridge.takeElicitation(server);
      try {
        outcome = classifyCallResult(
          await this.#bridge.callTool(server, candidate.tool, candidate.arguments),
          server,
        );
      } catch (error) {
        outcome = classifyCallError(error, server);
      }
      if (outcome.state === "available") return { outcome, winner: candidate };
      if (this.#bridge.takeElicitation(server)) {
        return { outcome: needsOriginInteraction(server), winner: null };
      }
      // A call that fails as not-found means Codex no longer lists the server: no other tool
      // of it can answer either.
      if (outcome.failure === "not-found") return { outcome, winner: null };
      if (!NEXT_CANDIDATE_FAILURES.has(outcome.failure)) return { outcome, winner: null };
    }
    const last = outcome ?? notFound(server);
    return {
      outcome:
        tried.length > 1
          ? {
              ...last,
              reason: `${(last.reason ?? "").replace(/\.?\s*$/, ".")} Tried: ${tried.join(", ")}.`,
            }
          : last,
      winner: null,
    };
  }

  async handleTool(params: DynamicToolCallParams): Promise<DynamicToolResult> {
    if (params.tool === "list_connections") {
      const connections = this.#store.list().map((connection) => ({
        connectionId: connection.id,
        name: connection.name,
        origin: connection.origin,
        state: connection.state,
        reason: connection.reason,
        ...(connection.reference.app ? { app: connection.reference.app.name } : {}),
        tools: connection.tools,
      }));
      return textResult(true, JSON.stringify({ connections }));
    }
    if (params.tool !== "call_connection_tool") {
      return textResult(false, `Unsupported ${BASTION_CONNECTIONS_NAMESPACE} tool: ${params.tool}`);
    }
    const args = isRecord(params.arguments) ? params.arguments : {};
    const connectionId = typeof args.connectionId === "string" ? args.connectionId : "";
    const toolName = typeof args.tool === "string" ? args.tool : "";
    const connection = this.#store.get(connectionId);
    if (!connection) {
      return textResult(
        false,
        `Unknown connection: ${connectionId || "(missing)"}. Use list_connections.`,
      );
    }
    if (!connection.tools.some((tool) => tool.name === toolName)) {
      const app = connection.reference.app;
      return textResult(
        false,
        app
          ? `Connection ${connection.name} is limited to ${app.name} and ${toolName || "(missing)"} is not one of its tools. Use a tool from list_connections.`
          : `Connection ${connection.name} has no tool named ${toolName || "(missing)"}.`,
      );
    }
    const server = connection.reference.server;
    let result: McpCallResult;
    try {
      result = await this.#bridge.callTool(
        server,
        toolName,
        isRecord(args.arguments) ? args.arguments : {},
      );
    } catch (error) {
      const outcome = classifyCallError(error, server);
      if (outcome.failure === "invalid-arguments") {
        return textResult(false, rejectedArguments(redactError(error)));
      }
      return textResult(false, outcome.reason ?? redactError(error));
    }
    if (result.isError) {
      const text = firstText(result);
      if (isInvalidArguments(text)) return textResult(false, rejectedArguments(redactText(text)));
      const outcome = classifyCallResult(result, server);
      return textResult(false, outcome.reason ?? "The tool reported an error.");
    }
    // The content is what the agent asked for, so it is returned as-is; only errors are masked.
    return { success: true, contentItems: callContentItems(result) };
  }

  #emit(): void {
    this.#onChanged(this.#store.list());
  }
}

function rejectedArguments(message: string): string {
  return `The tool rejected its arguments: ${message.slice(0, 500)}. Check the tool's inputSchema in list_connections and call it again.`;
}

function textResult(success: boolean, text: string): DynamicToolResult {
  return { success, contentItems: [{ type: "inputText", text }] };
}

/**
 * A tool's filler text that carries no data, such as Codex Apps' "Action completed": "Action
 * completed", "Success", "OK", "Done" and the like, case-insensitive, with an optional period.
 * An empty text counts too.
 */
const GENERIC_ACK =
  /^(?:(?:the\s+)?(?:action|request|operation|call|tool\s+call)\s+)?(?:completed|succeeded|done|ok|okay|success(?:ful)?)?(?:\s+successfully)?[.!]?$/i;

function callContentItems(result: McpCallResult): DynamicToolResult["contentItems"] {
  const items: DynamicToolResult["contentItems"] = [];
  for (const item of result.content) {
    if (!isRecord(item)) continue;
    if (item.type === "text" && typeof item.text === "string") {
      items.push({ type: "inputText", text: item.text });
    } else if (
      item.type === "image" &&
      typeof item.data === "string" &&
      typeof item.mimeType === "string"
    ) {
      items.push({ type: "inputImage", imageUrl: `data:${item.mimeType};base64,${item.data}` });
    } else if (item.type === "resource" && isRecord(item.resource)) {
      const text = item.resource.text;
      items.push({
        type: "inputText",
        text: typeof text === "string" ? text : JSON.stringify(item.resource),
      });
    } else {
      items.push({ type: "inputText", text: JSON.stringify(item) });
    }
  }
  // Codex Apps answers with a short text ("Action completed") and puts the data in
  // structuredContent. The data is always forwarded as its own first item, so an agent that
  // parses the first item gets JSON. When every text is only a generic acknowledgement, the texts
  // are dropped and the JSON is the whole answer (images and other items stay).
  if (result.structuredContent !== undefined) {
    const data = { type: "inputText" as const, text: JSON.stringify(result.structuredContent) };
    const isText = (item: DynamicToolResult["contentItems"][number]) => item.type === "inputText";
    const genericOnly = items.every(
      (item) => item.type !== "inputText" || GENERIC_ACK.test(item.text.trim()),
    );
    return [data, ...(genericOnly ? items.filter((item) => !isText(item)) : items)];
  }
  if (items.length === 0)
    items.push({ type: "inputText", text: "(The tool returned no content.)" });
  return items;
}
