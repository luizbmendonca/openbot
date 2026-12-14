import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { APP_NAME } from "../shared/branding";
import { isRecord } from "./protocol";

/** One tool the bridge lists to the agent. */
export interface McpBridgeTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** An MCP `tools/call` result. */
export interface McpBridgeToolResult {
  content: Array<
    { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
  >;
  isError?: boolean;
}

export type McpBridgeCallHandler = (tool: string, args: unknown) => Promise<McpBridgeToolResult>;

/** The MCP server an ACP agent is given in session/new (`McpServerHttp`). */
export interface McpBridgeServer {
  type: "http";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

/** One session's view of the bridge: its own route, secret, tools and handler. */
export interface McpBridgeRegistration {
  readonly server: McpBridgeServer;
  /** Replaces the tools and handler, such as when an agent's instructions or tools change. */
  update(tools: McpBridgeTool[], handler: McpBridgeCallHandler): void;
  dispose(): void;
}

interface Route {
  secret: Buffer;
  tools: McpBridgeTool[];
  handler: McpBridgeCallHandler;
}

/** MCP protocol versions this bridge answers; the client's own is echoed when it is one of them. */
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** The MCP server name the agent sees; its tools appear to the model under it. */
export const MCP_BRIDGE_SERVER_NAME = "bastion";

/**
 * Serves Bastion's tools to ACP agents as an MCP server (Streamable HTTP, JSON responses) on the
 * loopback interface. Each session has its own route and bearer secret, given to the agent only in
 * its session/new request; every call goes to that session's handler, which routes it through
 * Bastion's item/tool/call path. Nothing is reachable from another host, a browser page (any
 * request with an Origin is refused) or another session.
 */
export class LoopbackMcpBridge {
  readonly #routes = new Map<string, Route>();
  #server: Server | null = null;
  #listening: Promise<number> | null = null;

  /** `name` is the MCP server name the agent sees (default "bastion"). */
  async register(
    tools: McpBridgeTool[],
    handler: McpBridgeCallHandler,
    name: string = MCP_BRIDGE_SERVER_NAME,
  ): Promise<McpBridgeRegistration> {
    const port = await this.#listen();
    const routeId = randomUUID();
    const secret = randomBytes(32).toString("hex");
    const route: Route = { secret: Buffer.from(secret), tools, handler };
    this.#routes.set(routeId, route);
    return {
      server: {
        type: "http",
        name,
        url: `http://127.0.0.1:${port}/mcp/${routeId}`,
        headers: [{ name: "Authorization", value: `Bearer ${secret}` }],
      },
      update: (nextTools, nextHandler) => {
        route.tools = nextTools;
        route.handler = nextHandler;
      },
      dispose: () => {
        this.#routes.delete(routeId);
      },
    };
  }

  async close(): Promise<void> {
    this.#routes.clear();
    const server = this.#server;
    this.#server = null;
    this.#listening = null;
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  #listen(): Promise<number> {
    if (this.#listening) return this.#listening;
    const server = createServer((request, response) => {
      void this.#handle(request, response).catch(() => {
        if (!response.headersSent) send(response, 500, null);
        else response.end();
      });
    });
    // A tool call can take as long as the tool does; only the agent ends it.
    server.requestTimeout = 0;
    this.#server = server;
    this.#listening = new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve((server.address() as AddressInfo).port);
      });
    });
    this.#listening.catch(() => {
      this.#listening = null;
      this.#server = null;
    });
    return this.#listening;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const port = (this.#server?.address() as AddressInfo | null)?.port;
    const host = request.headers.host ?? "";
    // DNS rebinding and browser pages: only the agent's own loopback client may call.
    if (
      request.headers.origin !== undefined ||
      (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
    ) {
      send(response, 403, null);
      return;
    }
    const match = /^\/mcp\/([0-9a-f-]{36})$/.exec(request.url ?? "");
    const route = match ? this.#routes.get(match[1]) : undefined;
    if (!route || !authorized(request.headers.authorization, route.secret)) {
      send(response, 401, null);
      return;
    }
    if (request.method === "DELETE") {
      send(response, 200, null);
      return;
    }
    if (request.method !== "POST") {
      // No server-initiated stream: every answer is the POST's own JSON response.
      response.setHeader("Allow", "POST, DELETE");
      send(response, 405, null);
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse((await readBody(request)).toString("utf8"));
    } catch {
      send(response, 400, rpcError(null, -32700, "Parse error"));
      return;
    }
    const messages = Array.isArray(body) ? body : [body];
    const answers: unknown[] = [];
    for (const message of messages) {
      const answer = await this.#answer(route, message);
      if (answer) answers.push(answer);
    }
    if (!answers.length) {
      send(response, 202, null);
      return;
    }
    send(response, 200, Array.isArray(body) ? answers : answers[0]);
  }

  async #answer(route: Route, message: unknown): Promise<unknown> {
    if (!isRecord(message) || typeof message.method !== "string") {
      return isRecord(message) && "id" in message
        ? rpcError(message.id, -32600, "Invalid request")
        : null;
    }
    const id = message.id;
    // A notification (initialized, cancelled) has no answer.
    if (id === undefined || id === null) return null;
    const params = isRecord(message.params) ? message.params : {};
    switch (message.method) {
      case "initialize": {
        const requested =
          typeof params.protocolVersion === "string" ? params.protocolVersion : null;
        return rpcResult(id, {
          protocolVersion:
            requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
              ? requested
              : SUPPORTED_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_BRIDGE_SERVER_NAME, title: `${APP_NAME} tools`, version: "1" },
        });
      }
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, {
          tools: route.tools.map((tool) => ({
            name: tool.name,
            ...(tool.description ? { description: tool.description } : {}),
            inputSchema: tool.inputSchema,
          })),
        });
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        if (!route.tools.some((tool) => tool.name === name)) {
          return rpcError(id, -32602, `Unknown tool: ${name}`);
        }
        try {
          return rpcResult(id, await route.handler(name, params.arguments ?? {}));
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          return rpcResult(id, { content: [{ type: "text", text }], isError: true });
        }
      }
      case "resources/list":
        return rpcResult(id, { resources: [] });
      case "prompts/list":
        return rpcResult(id, { prompts: [] });
      default:
        return rpcError(id, -32601, `Method not found: ${message.method}`);
    }
  }
}

function authorized(header: string | undefined, secret: Buffer): boolean {
  const match = /^Bearer (.+)$/.exec(header ?? "");
  if (!match) return false;
  const given = Buffer.from(match[1]);
  return given.length === secret.length && timingSafeEqual(given, secret);
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Request too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function send(response: ServerResponse, status: number, body: unknown): void {
  if (body === null) {
    response.writeHead(status).end();
    return;
  }
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

function rpcResult(id: unknown, result: unknown): unknown {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: unknown, code: number, message: string): unknown {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}
