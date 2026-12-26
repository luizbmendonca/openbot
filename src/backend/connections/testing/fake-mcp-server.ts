import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  BASTION_CLIENT_METADATA_URL,
  BASTION_HOSTED_CALLBACK_URL,
  directRedirectUrl,
} from "../../../shared/connections";

/**
 * How the fake server behaves: open (no sign-in), key (a header must carry the key), headers
 * (every header of requiredHeaders must carry its value), sse (the older SSE transport only), html
 * (a web page, not MCP), 500 (fails), oauth (sign-in with registration), no-registration (sign-in
 * metadata without a registration endpoint), oauth-preregistered (sign-in only with the
 * clients created beforehand at the service, no registration endpoint) and oauth-cimd (no
 * registration; accepts Bastion's Client ID Metadata Document URL as client_id, with the hosted
 * callback as its only redirect URL, like Home Assistant).
 */
export type FakeMcpMode =
  | "open"
  | "key"
  | "headers"
  | "sse"
  | "html"
  | "500"
  | "oauth"
  | "no-registration"
  | "oauth-preregistered"
  | "oauth-cimd";

/** A client created beforehand at the fake service (oauth-preregistered). */
export interface FakeOAuthClient {
  client_id: string;
  client_secret?: string;
  redirect_uris: string[];
}

/** One request a listener received (MCP origin or the separate authorization server). */
export interface FakeRequest {
  listener: "mcp" | "as";
  method: string;
  path: string;
  /** Header values by lower-case name. */
  headers: Record<string, string>;
}

export interface FakeMcpServer {
  /** The MCP endpoint, http://127.0.0.1:<port>/mcp. */
  url: string;
  origin: string;
  /** The authorization server's origin: the MCP origin, or the second listener (noPrm). */
  asOrigin: string;
  /** Every request each listener received, to check which headers went where. */
  requests: FakeRequest[];
  /**
   * Headers that gate the server (combined with a sign-in): checked on the MCP endpoint, its
   * Protected Resource Metadata, its authorization server metadata and token endpoint (when on
   * the same origin); the browser's /authorize is not gated.
   */
  gate: Record<string, string>;
  mode: FakeMcpMode;
  /** The key a "key" server accepts; change it to make the saved key stop working. */
  key: string;
  /** The header that must carry the key; Authorization expects "Bearer <key>". */
  header: string;
  /** Tool calls received, as "tool" or "tool:<json arguments>". */
  calls: string[];
  /** Values of the key header received, to check what Bastion sent. */
  receivedKeys: string[];
  /** The headers each MCP request carried (lower-case names), to check what Bastion sent. */
  receivedHeaders: Array<Record<string, string>>;
  /** Headers every MCP request must carry (headers mode, or any mode when set). */
  requiredHeaders: Record<string, string>;
  /** Makes list_items answer with isError. */
  failReads: boolean;
  /** Makes every MCP request (any mode) answer 403 insufficient_scope naming this scope. */
  forbiddenScope: string | null;
  /** Sign-in (oauth mode): what the authorization server saw and how it answers. */
  oauth: FakeOAuthState;
  close: () => Promise<void>;
}

export interface FakeOAuthState {
  /** Clients registered through /register. */
  registrations: number;
  /** Query of each /authorize request. */
  authorizeRequests: URLSearchParams[];
  /** Successful refresh_token grants. */
  refreshes: number;
  /** Access tokens the MCP endpoint accepts. */
  accessTokens: Set<string>;
  /** Refresh tokens the token endpoint accepts (each used one is rotated out). */
  refreshTokens: Set<string>;
  /** expires_in of issued tokens, in seconds. */
  expiresIn: number;
  /** Advertise authorization_response_iss_parameter_supported and send iss on the callback. */
  issSupported: boolean;
  /** Replaces the callback's state (undefined keeps the real one). */
  callbackState?: string;
  /** Replaces the callback's iss (undefined keeps the issuer, null leaves it out). */
  callbackIss?: string | null;
  /** Makes /authorize answer with error=access_denied. */
  deny: boolean;
  /** Makes every refresh fail with invalid_grant (the person revoked Bastion at the service). */
  revoked: boolean;
  /** Makes the MCP endpoint refuse every access token issued so far. */
  expireAccessTokens: () => void;
  /** Advertise code_challenge_methods_supported with S256 (false leaves it out). */
  pkce: boolean;
  /** Makes /register answer 400 with this OAuth error (e.g. invalid_redirect_uri). */
  registrationError?: string;
  /** Makes /token answer 500 with this plain body. */
  tokenFailureBody?: string;
  /** Clients created beforehand (oauth-preregistered); DCR clients are added as they register. */
  clients: FakeOAuthClient[];
  /** Scopes /authorize grants; a request for another answers error=invalid_scope. */
  allowedScopes?: string[];
  /** How each /token request authenticated its client: "basic", "post" or "none". */
  tokenAuth: string[];
  /** A scope every MCP request's token must carry; others get 403 insufficient_scope. */
  requiredScope?: string;
  /** Fields that replace or add to the authorization server metadata. */
  metadataOverrides: Record<string, unknown>;
  /** Codes sent to /token with grant authorization_code (a retry re-sends the same one). */
  codeExchanges: string[];
  /** Makes /authorize send the browser back with this error (e.g. a refused redirect URL). */
  callbackError?: { error: string; description?: string };
}

export interface FakeMcpOptions {
  mode: FakeMcpMode;
  key?: string;
  header?: string;
  name?: string;
  /** The MCP endpoint's path (default /mcp), e.g. one that carries a secret segment. */
  path?: string;
  /**
   * More MCP endpoints under path (e.g. /mcp/drive), served the same way with the same sign-in:
   * several servers of one service behind one authorization server.
   */
  extraPaths?: string[];
  /**
   * Serves Protected Resource Metadata only at this path (named in WWW-Authenticate), not at the
   * well-known ones: a sign-in must follow the challenge to find it.
   */
  prmPath?: string;
  /** The scope the 401 challenge names. */
  challengeScope?: string;
  /** scopes_supported of the Protected Resource Metadata. */
  scopesSupported?: string[];
  /** Headers every MCP request must carry, by name. */
  requiredHeaders?: Record<string, string>;
  /** Clients created beforehand at the service (oauth-preregistered). */
  clients?: FakeOAuthClient[];
  /** Scopes /authorize grants (others answer invalid_scope). */
  allowedScopes?: string[];
  /**
   * No Protected Resource Metadata: the 401 names none and the well-known paths answer 404. The
   * authorization server listens on a second port, which a sign-in can only find when typed.
   */
  noPrm?: boolean;
  /** Serves the authorization server metadata only at this path (on its own listener). */
  asMetadataPath?: string;
  /** Headers that gate the server (see FakeMcpServer.gate). */
  gate?: Record<string, string>;
  /** Fields that replace or add to the authorization server metadata. */
  metadataOverrides?: Record<string, unknown>;
  /** The address to listen on (default 127.0.0.1; 0.0.0.0 for the local network). */
  host?: string;
  /** The port of the MCP listener (default: a free one). */
  port?: number;
  /** The port of the separate authorization server (noPrm; default: a free one). */
  asPort?: number;
  /**
   * Names itself (resource, issuer, metadata URLs) by the Host each request came to, so it answers
   * coherently on 127.0.0.1 and on a local network address alike (the sample servers).
   */
  originFromHost?: boolean;
  /**
   * /authorize shows a consent page (client, requested scopes, Approve or Deny) instead of
   * approving at once: a person exercises the sign-in in a real browser.
   */
  interactive?: boolean;
  /** Adds a read_document tool that reads these synthetic documents (by name). */
  documents?: Record<string, string>;
  /**
   * Sign-in modes: initialize and tools/list answer without a sign-in, and only tools/call asks
   * for one (401 naming the resource metadata), like Google's MCP servers.
   */
  openListing?: boolean;
}

/** A real MCP server (SDK McpServer) on 127.0.0.1:0 for tests of direct connections. */
export async function startFakeMcpServer(options: FakeMcpOptions): Promise<FakeMcpServer> {
  const sseSessions = new Map<string, SSEServerTransport>();
  const fake: FakeMcpServer = {
    url: "",
    origin: "",
    asOrigin: "",
    requests: [],
    gate: { ...options.gate },
    mode: options.mode,
    key: options.key ?? "fake-key-SYNTH-0001",
    header: options.header ?? "Authorization",
    calls: [],
    receivedKeys: [],
    receivedHeaders: [],
    requiredHeaders: { ...options.requiredHeaders },
    failReads: false,
    forbiddenScope: null,
    oauth: {
      registrations: 0,
      authorizeRequests: [],
      refreshes: 0,
      accessTokens: new Set(),
      refreshTokens: new Set(),
      expiresIn: 3600,
      issSupported: true,
      deny: false,
      revoked: false,
      expireAccessTokens: () => fake.oauth.accessTokens.clear(),
      pkce: true,
      clients: [
        ...(options.clients ?? []).map((client) => ({ ...client })),
        // Bastion's public client: its document's URL, no secret, only the hosted callback.
        ...(options.mode === "oauth-cimd"
          ? [
              {
                client_id: BASTION_CLIENT_METADATA_URL,
                redirect_uris: [BASTION_HOSTED_CALLBACK_URL],
              },
            ]
          : []),
      ],
      ...(options.allowedScopes ? { allowedScopes: [...options.allowedScopes] } : {}),
      tokenAuth: [],
      metadataOverrides: { ...options.metadataOverrides },
      codeExchanges: [],
    },
    close: async () => undefined,
  };
  const client = (id: string) => fake.oauth.clients.find((entry) => entry.client_id === id);
  const oauthMode = () =>
    fake.mode === "oauth" || fake.mode === "oauth-preregistered" || fake.mode === "oauth-cimd";
  const codes = new Map<
    string,
    {
      clientId: string;
      redirectUri: string;
      challenge: string;
      resource: string | null;
      scope: string;
    }
  >();
  /** The scope each token was granted. */
  const tokenScopes = new Map<string, string>();
  let issued = 0;
  const issue = (scope: string) => {
    issued += 1;
    const access = `at-SYNTH-${issued}-${randomBytes(6).toString("hex")}`;
    const refresh = `rt-SYNTH-${issued}-${randomBytes(6).toString("hex")}`;
    fake.oauth.accessTokens.add(access);
    fake.oauth.refreshTokens.add(refresh);
    tokenScopes.set(access, scope);
    tokenScopes.set(refresh, scope);
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: fake.oauth.expiresIn,
      refresh_token: refresh,
    };
  };

  const authorizationServer = async (
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    issuer: string,
  ): Promise<boolean> => {
    if (url.pathname === "/register" && request.method === "POST") {
      const body = (await readJson(request)) as { redirect_uris?: string[] };
      if (fake.mode !== "oauth") {
        send(response, 404, "text/plain", "not found");
        return true;
      }
      if (fake.oauth.registrationError) {
        send(
          response,
          400,
          "application/json",
          JSON.stringify({
            error: fake.oauth.registrationError,
            error_description: "registration-body-SYNTH",
          }),
        );
        return true;
      }
      fake.oauth.registrations += 1;
      const clientId = `client-SYNTH-${fake.oauth.registrations}`;
      fake.oauth.clients.push({ client_id: clientId, redirect_uris: body?.redirect_uris ?? [] });
      send(
        response,
        201,
        "application/json",
        JSON.stringify({
          ...body,
          client_id: clientId,
          client_id_issued_at: Math.floor(Date.now() / 1000),
        }),
      );
      return true;
    }
    if (url.pathname === "/authorize" && request.method === "GET") {
      const query = url.searchParams;
      fake.oauth.authorizeRequests.push(query);
      const redirectUri = query.get("redirect_uri") ?? "";
      const clientId = query.get("client_id") ?? "";
      // An unknown client or a redirect URL not registered exactly: an error page, no redirect.
      const known = client(clientId);
      if (
        !known?.redirect_uris.includes(redirectUri) ||
        query.get("code_challenge_method") !== "S256"
      ) {
        if (options.interactive) {
          send(
            response,
            400,
            "text/html; charset=utf-8",
            page(
              "Sign-in refused",
              known
                ? `<p>The redirect URL <code>${esc(redirectUri)}</code> is not registered for client <code>${esc(clientId)}</code>.</p><p>Registered: ${known.redirect_uris.map((uri) => `<code>${esc(uri)}</code>`).join(", ") || "none"}</p>`
                : `<p>Unknown client <code>${esc(clientId)}</code>.</p>`,
            ),
          );
          return true;
        }
        send(response, 400, "text/plain", "bad authorization request");
        return true;
      }
      const back = new URL(redirectUri);
      const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);
      const allowed = fake.oauth.allowedScopes;
      const decision = query.get("decision");
      if (options.interactive && decision === null) {
        send(response, 200, "text/html; charset=utf-8", consentPage(query, allowed));
        return true;
      }
      const forced = fake.oauth.callbackError;
      if (forced) {
        back.searchParams.set("error", forced.error);
        if (forced.description) back.searchParams.set("error_description", forced.description);
      } else if (fake.oauth.deny || decision === "deny") {
        back.searchParams.set("error", "access_denied");
      } else if (allowed && scopes.some((scope) => !allowed.includes(scope))) {
        back.searchParams.set("error", "invalid_scope");
      } else {
        const code = `code-${randomBytes(8).toString("hex")}`;
        codes.set(code, {
          clientId,
          redirectUri,
          challenge: query.get("code_challenge") ?? "",
          resource: query.get("resource"),
          scope: scopes.join(" "),
        });
        back.searchParams.set("code", code);
      }
      const state = fake.oauth.callbackState ?? query.get("state");
      if (state !== null) back.searchParams.set("state", state);
      const iss =
        fake.oauth.callbackIss === undefined
          ? fake.oauth.issSupported
            ? issuer
            : null
          : fake.oauth.callbackIss;
      if (iss !== null) back.searchParams.set("iss", iss);
      response.writeHead(302, { location: back.href });
      response.end();
      return true;
    }
    if (url.pathname === "/token" && request.method === "POST") {
      if (fake.oauth.tokenFailureBody !== undefined) {
        send(response, 500, "text/plain", fake.oauth.tokenFailureBody);
        return true;
      }
      const form = new URLSearchParams(await readText(request));
      const fail = (error: string) =>
        send(response, 400, "application/json", JSON.stringify({ error }));
      // The client authenticates as it was created: with its secret (basic or post), or none.
      const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? "")?.[1];
      let clientId = form.get("client_id") ?? "";
      let secret = form.get("client_secret");
      if (basic) {
        const [id, ...rest] = Buffer.from(basic, "base64").toString("utf8").split(":");
        clientId = decodeURIComponent(id ?? "");
        secret = decodeURIComponent(rest.join(":"));
      }
      fake.oauth.tokenAuth.push(basic ? "basic" : secret ? "post" : "none");
      if (form.get("grant_type") === "authorization_code") {
        fake.oauth.codeExchanges.push(form.get("code") ?? "");
      }
      const known = client(clientId);
      if (!known || (known.client_secret !== undefined && known.client_secret !== secret)) {
        send(response, 401, "application/json", JSON.stringify({ error: "invalid_client" }));
        return true;
      }
      if (form.get("grant_type") === "authorization_code") {
        const entry = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        if (
          !entry ||
          entry.clientId !== clientId ||
          entry.redirectUri !== form.get("redirect_uri") ||
          entry.challenge !== challenge
        ) {
          fail("invalid_grant");
          return true;
        }
        send(response, 200, "application/json", JSON.stringify(issue(entry.scope)));
        return true;
      }
      if (form.get("grant_type") === "refresh_token") {
        const refresh = form.get("refresh_token") ?? "";
        if (fake.oauth.revoked || !fake.oauth.refreshTokens.has(refresh)) {
          fail("invalid_grant");
          return true;
        }
        // Rotation: the used refresh token stops working.
        fake.oauth.refreshTokens.delete(refresh);
        fake.oauth.refreshes += 1;
        send(
          response,
          200,
          "application/json",
          JSON.stringify(issue(tokenScopes.get(refresh) ?? "")),
        );
        return true;
      }
      fail("unsupported_grant_type");
      return true;
    }
    return false;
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
    const documents = options.documents;
    if (documents) {
      server.registerTool(
        "read_document",
        {
          description: `Read a synthetic document: ${Object.keys(documents).join(", ")}`,
          inputSchema: { name: z.string().optional() },
          annotations: { readOnlyHint: true },
        },
        async ({ name }) => {
          fake.calls.push(`read_document:${JSON.stringify({ name })}`);
          const key = name ?? Object.keys(documents)[0] ?? "";
          const text = documents[key];
          return text === undefined
            ? {
                isError: true,
                content: [{ type: "text", text: `No document named ${key}.` }],
              }
            : { content: [{ type: "text", text }] };
        },
      );
    }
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

  const record = (listener: FakeRequest["listener"], request: IncomingMessage, path: string) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === "string") headers[name] = value;
    }
    fake.requests.push({ listener, method: request.method ?? "GET", path, headers });
  };
  const gateOpen = (request: IncomingMessage) =>
    Object.entries(fake.gate).every(
      ([name, value]) => request.headers[name.toLowerCase()] === value,
    );

  /** The origin a request reached: the Host it came to (originFromHost), else the fixed one. */
  const here = (request: IncomingMessage, fallback: string) =>
    options.originFromHost && request.headers.host ? `http://${request.headers.host}` : fallback;

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const origin = here(request, fake.origin);
    // Without a separate authorization server, it is on this same origin.
    const asOrigin = options.noPrm ? fake.asOrigin : origin;
    const url = new URL(request.url ?? "/", origin);
    record("mcp", request, url.pathname);
    // The gate (an access proxy) stands before everything but the browser's sign-in page.
    if (url.pathname !== "/authorize" && !gateOpen(request)) {
      return send(response, 401, "application/json", '{"error":"gate"}');
    }
    if (url.pathname.startsWith("/.well-known/") || url.pathname === options.prmPath) {
      if (options.noPrm) return send(response, 404, "text/plain", "not found");
      return wellKnown(url.pathname, response, origin, asOrigin);
    }
    if (fake.mode === "500") return send(response, 500, "text/plain", "boom");
    if (fake.mode === "html") {
      return send(response, 200, "text/html", "<!doctype html><title>Hi</title><p>Welcome</p>");
    }
    if (
      oauthMode() &&
      !options.noPrm &&
      (await authorizationServer(url, request, response, asOrigin))
    ) {
      return;
    }
    const received: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === "string") received[name] = value;
    }
    fake.receivedHeaders.push(received);
    const required = Object.entries(fake.requiredHeaders);
    if (required.some(([name, value]) => received[name.toLowerCase()] !== value)) {
      return send(response, 401, "application/json", '{"error":"unauthorized"}');
    }
    if (fake.forbiddenScope) {
      response.setHeader(
        "www-authenticate",
        `Bearer error="insufficient_scope", scope="${fake.forbiddenScope}"`,
      );
      return send(response, 403, "application/json", '{"error":"insufficient_scope"}');
    }
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
    const signedIn = bearer === fake.key || (oauthMode() && fake.oauth.accessTokens.has(bearer));
    let body: unknown;
    let bodyRead = false;
    let listingOnly = false;
    if (options.openListing && !signedIn && request.method === "POST") {
      body = await readJson(request);
      bodyRead = true;
      const messages = Array.isArray(body) ? body : [body];
      listingOnly = messages.every((message) => {
        const method = (message as { method?: unknown } | null)?.method;
        return (
          typeof method === "string" &&
          (method === "initialize" ||
            method === "tools/list" ||
            method.startsWith("notifications/"))
        );
      });
    }
    if ((oauthMode() || fake.mode === "no-registration") && !signedIn && !listingOnly) {
      const scope = options.challengeScope ? `, scope="${options.challengeScope}"` : "";
      response.setHeader(
        "www-authenticate",
        options.noPrm
          ? `Bearer realm="fake"${scope}`
          : `Bearer resource_metadata="${origin}${options.prmPath ?? "/.well-known/oauth-protected-resource/mcp"}"${scope}`,
      );
      return send(response, 401, "application/json", '{"error":"invalid_token"}');
    }
    const requiredScope = fake.oauth.requiredScope;
    if (
      oauthMode() &&
      requiredScope &&
      bearer !== fake.key &&
      !(tokenScopes.get(bearer) ?? "").split(" ").includes(requiredScope)
    ) {
      response.setHeader(
        "www-authenticate",
        `Bearer error="insufficient_scope", scope="${requiredScope}", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
      );
      return send(response, 403, "application/json", '{"error":"insufficient_scope"}');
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
    const endpoint = url.pathname.replace(/\/$/, "");
    if (endpoint !== (options.path ?? "/mcp") && !(options.extraPaths ?? []).includes(endpoint))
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
      bodyRead ? body : request.method === "POST" ? await readJson(request) : undefined,
    );
  };

  const wellKnown = (path: string, response: ServerResponse, origin: string, asOrigin: string) => {
    if (!oauthMode() && fake.mode !== "no-registration") {
      return send(response, 404, "text/plain", "not found");
    }
    if (
      options.prmPath
        ? path === options.prmPath
        : path.startsWith("/.well-known/oauth-protected-resource")
    ) {
      return send(
        response,
        200,
        "application/json",
        JSON.stringify({
          resource: `${origin}${options.path ?? "/mcp"}`,
          authorization_servers: [asOrigin],
          ...(options.scopesSupported ? { scopes_supported: options.scopesSupported } : {}),
        }),
      );
    }
    if (path === "/.well-known/oauth-authorization-server") {
      return send(response, 200, "application/json", JSON.stringify(asMetadata(asOrigin)));
    }
    return send(response, 404, "text/plain", "not found");
  };

  const asMetadata = (issuer: string) => {
    return {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      ...(fake.mode === "oauth" ? { registration_endpoint: `${issuer}/register` } : {}),
      ...(fake.oauth.issSupported ? { authorization_response_iss_parameter_supported: true } : {}),
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported:
        fake.mode === "oauth-preregistered"
          ? ["client_secret_basic", "client_secret_post", "none"]
          : ["none"],
      ...(fake.mode === "oauth-cimd" ? { client_id_metadata_document_supported: true } : {}),
      ...(fake.oauth.pkce ? { code_challenge_methods_supported: ["S256"] } : {}),
      ...fake.oauth.metadataOverrides,
    };
  };

  /** The separate authorization server (noPrm): metadata, registration, authorize and token. */
  const handleAs = async (request: IncomingMessage, response: ServerResponse) => {
    const asOrigin = here(request, fake.asOrigin);
    const url = new URL(request.url ?? "/", asOrigin);
    record("as", request, url.pathname);
    const metadataPath = options.asMetadataPath ?? "/.well-known/oauth-authorization-server";
    if (url.pathname === metadataPath) {
      return send(response, 200, "application/json", JSON.stringify(asMetadata(asOrigin)));
    }
    if (await authorizationServer(url, request, response, asOrigin)) return;
    return send(response, 404, "text/plain", "not found");
  };

  const http = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) send(response, 500, "text/plain", "fake server error");
      else response.end();
    });
  });
  const bind = options.host ?? "127.0.0.1";
  // Listening on every address: named by the loopback one.
  const named = bind === "0.0.0.0" ? "127.0.0.1" : bind;
  await listen(http, options.port ?? 0, bind);
  const { port } = http.address() as AddressInfo;
  fake.origin = `http://${named}:${port}`;
  fake.asOrigin = fake.origin;
  fake.url = `${fake.origin}${options.path ?? "/mcp"}`;
  const listeners = [http];
  if (options.noPrm) {
    const as = createServer((request, response) => {
      handleAs(request, response).catch(() => {
        if (!response.headersSent) send(response, 500, "text/plain", "fake server error");
        else response.end();
      });
    });
    listeners.push(as);
    try {
      await listen(as, options.asPort ?? 0, bind);
    } catch (error) {
      await new Promise<void>((resolve) => http.close(() => resolve()));
      throw error;
    }
    fake.asOrigin = `http://${named}:${(as.address() as AddressInfo).port}`;
  }
  fake.close = async () => {
    for (const transport of sseSessions.values()) await transport.close().catch(() => undefined);
    for (const listener of listeners) {
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
  };
  return fake;
}

/** Listens on a port, or rejects (EADDRINUSE) when another program holds it. */
function listen(
  server: ReturnType<typeof createServer>,
  port: number,
  host: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(title: string, body: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font-family:system-ui;margin:3rem;max-width:40rem"><h1>${esc(title)}</h1>${body}</body>`;
}

/** The fake service's consent page: who asks, for which scopes, and Approve or Deny. */
function consentPage(query: URLSearchParams, allowed: string[] | undefined): string {
  const hidden = [...query.entries()]
    .filter(([name]) => name !== "decision")
    .map(([name, value]) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`)
    .join("");
  const requested = (query.get("scope") ?? "").split(" ").filter(Boolean);
  return page(
    "Sample service: allow access?",
    `<p>Client <code>${esc(query.get("client_id") ?? "")}</code> asks to read your synthetic documents.</p>` +
      `<p>Requested scopes: ${requested.length ? requested.map((scope) => `<code>${esc(scope)}</code>`).join(" ") : "none"}</p>` +
      (allowed
        ? `<p>Scopes this service grants: ${allowed.map((scope) => `<code>${esc(scope)}</code>`).join(" ")}</p>`
        : "") +
      `<p>Returns to <code>${esc(query.get("redirect_uri") ?? "")}</code></p>` +
      `<form method="get" action="/authorize">${hidden}` +
      `<button name="decision" value="approve" type="submit">Approve</button> ` +
      `<button name="decision" value="deny" type="submit">Deny</button></form>`,
  );
}

function send(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, { "content-type": type });
  response.end(body);
}

async function readText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const text = await readText(request);
  return text ? JSON.parse(text) : undefined;
}

/**
 * An openExternal for tests: "the browser" follows the authorization page's redirect to the
 * loopback callback, as a person who approves the sign-in would.
 */
export function approvingBrowser(opened: string[] = []): (url: string) => Promise<void> {
  return async (url) => {
    opened.push(url);
    const page = await fetch(url, { redirect: "manual" });
    await page.body?.cancel().catch(() => undefined);
    const location = page.headers.get("location");
    if (!location) return;
    const back = await fetch(location);
    await back.text();
  };
}

/**
 * A browser that approves like approvingBrowser and plays Bastion's hosted callback page: an
 * answer sent to BASTION_HOSTED_CALLBACK_URL is forwarded, query and all, to the loopback callback
 * on redirectPort (the real page forwards to port 27180).
 */
export function hostedPageBrowser(
  redirectPort: number,
  opened: string[] = [],
): (url: string) => Promise<void> {
  return async (url) => {
    opened.push(url);
    const page = await fetch(url, { redirect: "manual" });
    await page.body?.cancel().catch(() => undefined);
    const location = page.headers.get("location");
    if (!location) return;
    const back = new URL(location);
    const hosted = new URL(BASTION_HOSTED_CALLBACK_URL);
    const target =
      back.origin === hosted.origin && back.pathname === hosted.pathname
        ? `${directRedirectUrl(redirectPort)}${back.search}`
        : back.href;
    const answer = await fetch(target);
    await answer.text();
  };
}
