import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import type { ConnectionFailure, DirectErrorStep, DirectHttpTransport } from "../../shared/ipc";
import { isRecord } from "../protocol";
import {
  classifyDirectError,
  credentialScopeMessage,
  directErrorStep,
  insufficientScope,
} from "./direct-errors";
import {
  DirectTargetError,
  type FetchFn,
  INSECURE_SECRET_REFUSED,
  isAllowedDiscoveredUrl,
  isInsecureUrl,
} from "./direct-url";

/** What a direct HTTP server needs before Bastion can list its tools. */
export type ProbeResult =
  | { kind: "open"; transport: DirectHttpTransport }
  /** Sign-in in the browser, with Dynamic Client Registration (phase 02A, S2). */
  | ({ kind: "oauth"; authorizationServer: string } & OAuthDiscovery)
  /** OAuth without a registration endpoint: Bastion cannot register itself. */
  | { kind: "no-registration"; authorizationServer: string }
  /** The server refuses unauthenticated requests and advertises no sign-in: an access key. */
  | { kind: "key" }
  /** `scope`: the headers sent were refused for a missing permission (403 insufficient_scope). */
  | {
      kind: "failed";
      failure: ConnectionFailure;
      reason: string;
      scope?: string | null;
      /** The step a network failure belongs to (address, certificate, unsupported). */
      step?: DirectErrorStep;
    };

/** What the server's challenge told about its sign-in, for the login to start from. */
export interface OAuthDiscovery {
  /** The Protected Resource Metadata URL the server named (WWW-Authenticate resource_metadata). */
  resourceMetadataUrl?: string;
  /** The scope to ask for: the challenge's `scope`, else the metadata's scopes_supported. */
  scope?: string;
}

const PROBE_TIMEOUT_MS = 15_000;
const MAX_READ_BYTES = 64 * 1024;

export interface ProbeOptions {
  /** A guarded fetch (see guardedFetch). */
  fetch: FetchFn;
  /** Whether the typed address is on this computer: discovered URLs may then be local too. */
  local: boolean;
  label: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /**
   * Headers the person entered, sent with the requests to the server's own address. Its sign-in
   * metadata on the same origin gets them too, except Authorization; another origin never does.
   */
  headers?: Record<string, string>;
}

/**
 * Finds out what a server needs, without credentials: an MCP initialize over Streamable HTTP; on
 * 404/405 the older SSE transport; on 401/403 the OAuth metadata the server advertises.
 */
export async function probeServer(url: string, options: ProbeOptions): Promise<ProbeResult> {
  if (options.headers && Object.keys(options.headers).length && isInsecureUrl(url)) {
    // Header values would travel unencrypted: none is sent.
    return {
      kind: "failed",
      failure: "authorization",
      reason: INSECURE_SECRET_REFUSED,
      step: "address",
    };
  }
  const timeout = AbortSignal.timeout(options.timeoutMs ?? PROBE_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    const response = await options.fetch(url, {
      method: "POST",
      headers: {
        ...options.headers,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "Bastion", version: "probe" },
        },
      }),
      signal,
    });
    if (response.ok) {
      const answered = await readsJsonRpc(response);
      void endSession(url, response, options.fetch, options.headers);
      return answered
        ? { kind: "open", transport: "streamable-http" }
        : incompatible(`${options.label} did not answer as an MCP server; check the address.`);
    }
    await response.body?.cancel().catch(() => undefined);
    const lacking = scopeRefusal(response, options);
    if (lacking) return lacking;
    if (response.status === 401 || response.status === 403) {
      return await discoverAuth(url, response, options, signal);
    }
    if (response.status === 404 || response.status === 405) {
      return await probeSse(url, options, signal);
    }
    return classified(response.status, options.label);
  } catch (error) {
    const outcome = classifyDirectError(error, options.label);
    const step = directErrorStep(error);
    return {
      kind: "failed",
      failure: outcome.failure ?? "transport",
      reason: outcome.reason ?? `Bastion could not reach ${options.label}.`,
      ...(step ? { step } : {}),
    };
  }
}

async function probeSse(
  url: string,
  options: ProbeOptions,
  signal: AbortSignal,
): Promise<ProbeResult> {
  const abort = new AbortController();
  const response = await options.fetch(url, {
    method: "GET",
    headers: { ...options.headers, accept: "text/event-stream" },
    signal: AbortSignal.any([signal, abort.signal]),
  });
  const type = response.headers.get("content-type") ?? "";
  abort.abort();
  await response.body?.cancel().catch(() => undefined);
  if (response.ok && type.includes("text/event-stream")) return { kind: "open", transport: "sse" };
  const lacking = scopeRefusal(response, options);
  if (lacking) return lacking;
  if (response.status === 401 || response.status === 403) {
    return discoverAuth(url, response, options, signal);
  }
  if (response.ok || response.status === 404 || response.status === 405) {
    return incompatible(
      `${options.label} does not answer as an MCP server at this address (HTTP ${response.status}).`,
    );
  }
  return classified(response.status, options.label);
}

/**
 * Headers the person entered that the server refused for a missing permission (403
 * insufficient_scope): the scope is named; without headers it is a sign-in challenge as usual.
 */
function scopeRefusal(response: Response, options: ProbeOptions): ProbeResult | null {
  if (!options.headers || !Object.keys(options.headers).length) return null;
  const scope = insufficientScope(response);
  if (scope === undefined) return null;
  return {
    kind: "failed",
    failure: "authorization",
    reason: credentialScopeMessage(options.label, scope),
    scope,
  };
}

/** A metadata document: read, absent (404 and the like), unreachable, or at a refused address. */
type JsonRead =
  | { kind: "ok"; value: Record<string, unknown> }
  | { kind: "missing" }
  | { kind: "unreachable"; error: unknown }
  | { kind: "blocked" };

/**
 * Reads OAuth Protected Resource Metadata (from WWW-Authenticate or the well-known paths), then
 * the authorization server's metadata. A registration endpoint means Bastion can register itself;
 * metadata without one cannot; no metadata at all means the server wants a key. Metadata for
 * another resource than this server is refused (RFC 9728), and an authorization server that cannot
 * be reached is a network failure, not a server without registration.
 */
async function discoverAuth(
  url: string,
  response: Response,
  options: ProbeOptions,
  signal: AbortSignal,
): Promise<ProbeResult> {
  const server = new URL(url);
  const candidates: URL[] = [];
  const challenge = response.headers.get("www-authenticate");
  const advertised = challengeParam(challenge, "resource_metadata");
  let advertisedUrl: URL | null = null;
  if (advertised) {
    try {
      advertisedUrl = new URL(advertised, server);
      candidates.push(advertisedUrl);
    } catch {
      // An unreadable hint is ignored; the well-known paths still apply.
    }
  }
  const discovery: OAuthDiscovery = {};
  const challengeScope = challengeParam(challenge, "scope");
  if (challengeScope) discovery.scope = challengeScope;
  const path = server.pathname.replace(/\/$/, "");
  if (path) candidates.push(new URL(`/.well-known/oauth-protected-resource${path}`, server));
  candidates.push(new URL("/.well-known/oauth-protected-resource", server));
  let authorizationServer: URL | null = null;
  for (const candidate of candidates) {
    const read = await readJson(candidate, { ...options, server }, signal);
    if (read.kind !== "ok") continue;
    const metadata = read.value;
    const issuer = Array.isArray(metadata.authorization_servers)
      ? metadata.authorization_servers.find((item): item is string => typeof item === "string")
      : undefined;
    if (!issuer) continue;
    if (typeof metadata.resource === "string" && !resourceMatches(server, metadata.resource)) {
      return incompatible(
        `${options.label} advertises sign-in for another address; Bastion did not follow it.`,
      );
    }
    try {
      authorizationServer = new URL(issuer);
    } catch {
      continue;
    }
    if (advertisedUrl && candidate === advertisedUrl) {
      discovery.resourceMetadataUrl = advertisedUrl.href;
    }
    const supported = Array.isArray(metadata.scopes_supported)
      ? metadata.scopes_supported.filter((item): item is string => typeof item === "string")
      : [];
    if (!discovery.scope && supported.length) discovery.scope = supported.join(" ");
    break;
  }
  if (authorizationServer && !isAllowedDiscoveredUrl(authorizationServer, options.local)) {
    return incompatible(
      `${options.label} names a sign-in server at an address Bastion does not follow (${authorizationServer.host}).`,
    );
  }
  // Servers from before Protected Resource Metadata keep the authorization server at their origin.
  const issuer = authorizationServer ?? new URL(server.origin);
  const found = await authorizationMetadata(issuer, { ...options, server }, signal);
  if (found.kind === "ok") {
    return typeof found.value.registration_endpoint === "string"
      ? { kind: "oauth", authorizationServer: issuer.href, ...discovery }
      : { kind: "no-registration", authorizationServer: issuer.href };
  }
  if (!authorizationServer) return { kind: "key" };
  if (found.kind === "unreachable") {
    const outcome = classifyDirectError(found.error, authorizationServer.host);
    const step = directErrorStep(found.error);
    return {
      kind: "failed",
      failure: "transport",
      ...(step ? { step } : {}),
      reason:
        `Bastion could not reach ${options.label}'s sign-in server (${authorizationServer.host}). ${outcome.reason ?? ""}`.trim(),
    };
  }
  return { kind: "no-registration", authorizationServer: authorizationServer.href };
}

/**
 * Whether Protected Resource Metadata's resource is this server: the same origin, and a path that
 * is the server's path or a parent of it.
 */
function resourceMatches(server: URL, resource: string): boolean {
  try {
    return checkResourceAllowed({ requestedResource: server, configuredResource: resource });
  } catch {
    return false;
  }
}

/**
 * The authorization server's metadata: the first document found, else whether any attempt could
 * not reach the server (a network failure) rather than finding nothing.
 */
async function authorizationMetadata(
  issuer: URL,
  options: ProbeOptions & { server: URL },
  signal: AbortSignal,
): Promise<JsonRead> {
  const path = issuer.pathname.replace(/\/$/, "");
  const urls = path
    ? [
        `/.well-known/oauth-authorization-server${path}`,
        `/.well-known/openid-configuration${path}`,
        `${path}/.well-known/openid-configuration`,
      ]
    : ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"];
  let unreachable: JsonRead | null = null;
  let answered = false;
  for (const item of urls) {
    const read = await readJson(new URL(item, issuer), options, signal);
    if (read.kind === "ok" && typeof read.value.authorization_endpoint === "string") return read;
    if (read.kind === "unreachable") unreachable ??= read;
    else answered = true;
  }
  // A server that answered at least once (404 at one path) is reachable: nothing was found.
  return unreachable && !answered ? unreachable : { kind: "missing" };
}

async function readJson(
  url: URL,
  options: ProbeOptions & { server: URL },
  signal: AbortSignal,
): Promise<JsonRead> {
  if (!isAllowedDiscoveredUrl(url, options.local)) return { kind: "blocked" };
  const gate: Record<string, string> = {};
  if (url.origin === options.server.origin) {
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      if (name.toLowerCase() !== "authorization") gate[name] = value;
    }
  }
  let response: Response;
  try {
    response = await options.fetch(url.href, {
      headers: { ...gate, accept: "application/json" },
      signal,
    });
  } catch (error) {
    // A refused redirect is a missing document; a network failure is unreachable.
    return error instanceof DirectTargetError
      ? { kind: "blocked" }
      : { kind: "unreachable", error };
  }
  if (response.status >= 500) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: "unreachable", error: new Error(`HTTP ${response.status}`) };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: "missing" };
  }
  try {
    const parsed: unknown = JSON.parse(await readLimited(response));
    return isRecord(parsed) ? { kind: "ok", value: parsed } : { kind: "missing" };
  } catch {
    return { kind: "missing" };
  }
}

/** A parameter of a WWW-Authenticate challenge (quoted or not); null when absent. */
function challengeParam(header: string | null, name: string): string | null {
  if (!header) return null;
  const quoted = new RegExp(`(?:^|[\\s,])${name}="([^"]*)"`, "i").exec(header);
  const bare = new RegExp(`(?:^|[\\s,])${name}=([^\\s,"]+)`, "i").exec(header);
  const value = (quoted?.[1] ?? bare?.[1] ?? "").trim();
  return value || null;
}

/** Whether a 2xx answer to initialize is a JSON-RPC message (plain JSON or one SSE event). */
async function readsJsonRpc(response: Response): Promise<boolean> {
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("application/json") && !type.includes("text/event-stream")) {
    await response.body?.cancel().catch(() => undefined);
    return false;
  }
  const text = await readLimited(response, type.includes("text/event-stream"));
  const bodies = type.includes("text/event-stream")
    ? text
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
    : [text];
  return bodies.some((body) => {
    try {
      const parsed: unknown = JSON.parse(body);
      return (
        isRecord(parsed) && parsed.jsonrpc === "2.0" && ("result" in parsed || "error" in parsed)
      );
    } catch {
      return false;
    }
  });
}

/** Reads up to MAX_READ_BYTES; for an event stream, stops at the first complete data event. */
async function readLimited(response: Response, firstEvent = false): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < MAX_READ_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (firstEvent && /(^|\n)data:.*\r?\n\r?\n/.test(text)) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text;
}

/** Ends the session the probe's initialize may have opened; best effort. */
async function endSession(
  url: string,
  response: Response,
  fetchFn: FetchFn,
  headers: Record<string, string> = {},
): Promise<void> {
  const session = response.headers.get("mcp-session-id");
  if (!session) return;
  try {
    const ended = await fetchFn(url, {
      method: "DELETE",
      headers: { ...headers, "mcp-session-id": session },
      signal: AbortSignal.timeout(5_000),
    });
    await ended.body?.cancel().catch(() => undefined);
  } catch {
    // The server drops idle sessions on its own.
  }
}

function classified(status: number, label: string): ProbeResult {
  if (status >= 500) {
    return {
      kind: "failed",
      failure: "transport",
      reason: `${label} failed on its side (HTTP ${status}). Try again later.`,
    };
  }
  return incompatible(`${label} answered in a way Bastion does not understand (HTTP ${status}).`);
}

function incompatible(reason: string): ProbeResult {
  return { kind: "failed", failure: "incompatible", reason };
}
