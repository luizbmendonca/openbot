import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

/**
 * How the fake server behaves: open (no sign-in), key (a header must carry the key), sse (the
 * older SSE transport only), html (a web page, not MCP), 500 (fails), oauth (sign-in with
 * registration) and no-registration (sign-in metadata without a registration endpoint).
 */
export type FakeMcpMode = "open" | "key" | "sse" | "html" | "500" | "oauth" | "no-registration";

export interface FakeMcpServer {
  /** The MCP endpoint, http://127.0.0.1:<port>/mcp. */
  url: string;
  origin: string;
  mode: FakeMcpMode;
  /** The key a "key" server accepts; change it to make the saved key stop working. */
  key: string;
  /** The header that must carry the key; Authorization expects "Bearer <key>". */
  header: string;
  /** Tool calls received, as "tool" or "tool:<json arguments>". */
  calls: string[];
  /** Values of the key header received, to check what Bastion sent. */
  receivedKeys: string[];
  /** Makes list_items answer with isError. */
  failReads: boolean;
  close: () => Promise<void>;
}

export interface FakeMcpOptions {
  mode: FakeMcpMode;
  key?: string;
  header?: string;
  name?: string;
}

/** A real MCP server (SDK McpServer) on 127.0.0.1:0 for tests of direct connections. */
export async function startFakeMcpServer(options: FakeMcpOptions): Promise<FakeMcpServer> {
  const sseSessions = new Map<string, SSEServerTransport>();
  const fake: FakeMcpServer = {
    url: "",
    origin: "",
    mode: options.mode,
    key: options.key ?? "fake-key-SYNTH-0001",
    header: options.header ?? "Authorization",
    calls: [],
    receivedKeys: [],
    failReads: false,
    close: async () => undefined,
  };

  const mcp = () => {
    const server = new McpServer({ name: options.name ?? "fake-mcp", version: "1.0.0" });
    server.registerTool(
      "list_items",
      { description: "List the items", annotations: { readOnlyHint: true } },
      async () => {
        fake.calls.push("list_items");
        if (fake.failReads) {
          return { isError: true, content: [{ type: "text", text: "The item store is offline." }] };
        }
        return { content: [{ type: "text", text: "item-SYNTH-1, item-SYNTH-2" }] };
      },
    );
    server.registerTool(
      "delete_item",
      {
        description: "Delete an item",
        inputSchema: { id: z.string() },
        annotations: { destructiveHint: true },
      },
      async ({ id }) => {
        fake.calls.push(`delete_item:${JSON.stringify({ id })}`);
        return { content: [{ type: "text", text: `deleted ${id}` }] };
      },
    );
    server.registerTool(
      "echo",
      { description: "Echo a text", inputSchema: { text: z.string() } },
      async ({ text }) => {
        fake.calls.push(`echo:${JSON.stringify({ text })}`);
        return { content: [{ type: "text", text }] };
      },
    );
    return server;
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", fake.origin);
    if (url.pathname.startsWith("/.well-known/")) return wellKnown(url.pathname, response);
    if (fake.mode === "500") return send(response, 500, "text/plain", "boom");
    if (fake.mode === "html") {
      return send(response, 200, "text/html", "<!doctype html><title>Hi</title><p>Welcome</p>");
    }
    if (fake.mode === "oauth" || fake.mode === "no-registration") {
      response.setHeader(
        "www-authenticate",
        `Bearer resource_metadata="${fake.origin}/.well-known/oauth-protected-resource/mcp"`,
      );
      return send(response, 401, "application/json", '{"error":"invalid_token"}');
    }
    if (fake.mode === "key") {
      const received = request.headers[fake.header.toLowerCase()];
      const value = Array.isArray(received) ? received[0] : received;
      if (value) fake.receivedKeys.push(value);
      const expected =
        fake.header.toLowerCase() === "authorization" ? `Bearer ${fake.key}` : fake.key;
      if (value !== expected) {
        return send(response, 401, "application/json", '{"error":"unauthorized"}');
      }
    }
    if (fake.mode === "sse") {
      if (url.pathname === "/mcp" && request.method === "GET") {
        const transport = new SSEServerTransport("/messages", response);
        sseSessions.set(transport.sessionId, transport);
        response.on("close", () => sseSessions.delete(transport.sessionId));
        await mcp().connect(transport);
        return;
      }
      if (url.pathname === "/messages" && request.method === "POST") {
        const transport = sseSessions.get(url.searchParams.get("sessionId") ?? "");
        if (!transport) return send(response, 404, "text/plain", "no session");
        await transport.handlePostMessage(request, response, await readJson(request));
        return;
      }
      return send(response, 404, "text/plain", "not found");
    }
    if (url.pathname.replace(/\/$/, "") !== "/mcp")
      return send(response, 404, "text/plain", "not found");
    // Stateless Streamable HTTP: a server and transport per request.
    const server = mcp();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    response.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(
      request,
      response,
      request.method === "POST" ? await readJson(request) : undefined,
    );
  };

  const wellKnown = (path: string, response: ServerResponse) => {
    if (fake.mode !== "oauth" && fake.mode !== "no-registration") {
      return send(response, 404, "text/plain", "not found");
    }
    if (path.startsWith("/.well-known/oauth-protected-resource")) {
      return send(
        response,
        200,
        "application/json",
        JSON.stringify({ resource: fake.url, authorization_servers: [fake.origin] }),
      );
    }
    if (path === "/.well-known/oauth-authorization-server") {
      return send(
        response,
        200,
        "application/json",
        JSON.stringify({
          issuer: fake.origin,
          authorization_endpoint: `${fake.origin}/authorize`,
          token_endpoint: `${fake.origin}/token`,
          ...(fake.mode === "oauth" ? { registration_endpoint: `${fake.origin}/register` } : {}),
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
        }),
      );
    }
    return send(response, 404, "text/plain", "not found");
  };

  const http = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) send(response, 500, "text/plain", "fake server error");
      else response.end();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { port } = http.address() as AddressInfo;
  fake.origin = `http://127.0.0.1:${port}`;
  fake.url = `${fake.origin}/mcp`;
  fake.close = async () => {
    for (const transport of sseSessions.values()) await transport.close().catch(() => undefined);
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  };
  return fake;
}

function send(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, { "content-type": type });
  response.end(body);
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : undefined;
}
