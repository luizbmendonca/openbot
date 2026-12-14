import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import type { ConnectionFailure, DirectHttpTransport } from "../../shared/ipc";
import { isRecord } from "../protocol";
import { classifyDirectError } from "./direct-errors";
import { type FetchFn, isAllowedDiscoveredUrl } from "./direct-url";

/** What a direct HTTP server needs before Bastion can list its tools. */
export type ProbeResult =
  | { kind: "open"; transport: DirectHttpTransport }
  /** Sign-in in the browser, with Dynamic Client Registration (phase 02A, S2). */
  | { kind: "oauth"; authorizationServer: string }
  /** OAuth without a registration endpoint: Bastion cannot register itself. */
  | { kind: "no-registration"; authorizationServer: string }
  /** The server refuses unauthenticated requests and advertises no sign-in: an access key. */
  | { kind: "key" }
  | { kind: "failed"; failure: ConnectionFailure; reason: string };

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
}

/**
 * Finds out what a server needs, without credentials: an MCP initialize over Streamable HTTP; on
 * 404/405 the older SSE transport; on 401/403 the OAuth metadata the server advertises.
 */
export async function probeServer(url: string, options: ProbeOptions): Promise<ProbeResult> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? PROBE_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    const response = await options.fetch(url, {
      method: "POST",
      headers: {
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
      void endSession(url, response, options.fetch);
      return answered
        ? { kind: "open", transport: "streamable-http" }
        : incompatible(`${options.label} did not answer as an MCP server; check the address.`);
    }
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401 || response.status === 403) {
      return await discoverAuth(url, response, options, signal);
    }
    if (response.status === 404 || response.status === 405) {
      return await probeSse(url, options, signal);
    }
    return classified(response.status, options.label);
  } catch (error) {
    const outcome = classifyDirectError(error, options.label);
    return {
      kind: "failed",
      failure: outcome.failure ?? "transport",
      reason: outcome.reason ?? `Bastion could not reach ${options.label}.`,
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
    headers: { accept: "text/event-stream" },
    signal: AbortSignal.any([signal, abort.signal]),
  });
  const type = response.headers.get("content-type") ?? "";
  abort.abort();
  await response.body?.cancel().catch(() => undefined);
  if (response.ok && type.includes("text/event-stream")) return { kind: "open", transport: "sse" };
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
 * Reads OAuth Protected Resource Metadata (from WWW-Authenticate or the well-known paths), then
 * the authorization server's metadata. A registration endpoint means Bastion can register itself;
 * metadata without one cannot; no metadata at all means the server wants a key.
 */
async function discoverAuth(
  url: string,
  response: Response,
  options: ProbeOptions,
  signal: AbortSignal,
): Promise<ProbeResult> {
  const server = new URL(url);
  const candidates: URL[] = [];
  const advertised = resourceMetadataUrl(response.headers.get("www-authenticate"));
  if (advertised) {
    try {
      candidates.push(new URL(advertised, server));
    } catch {
      // An unreadable hint is ignored; the well-known paths still apply.
    }
  }
  const path = server.pathname.replace(/\/$/, "");
  if (path) candidates.push(new URL(`/.well-known/oauth-protected-resource${path}`, server));
  candidates.push(new URL("/.well-known/oauth-protected-resource", server));
  let authorizationServer: URL | null = null;
  for (const candidate of candidates) {
    const metadata = await readJson(candidate, options, signal);
    const issuer = Array.isArray(metadata?.authorization_servers)
      ? metadata.authorization_servers.find((item): item is string => typeof item === "string")
      : undefined;
    if (!issuer) continue;
    try {
      authorizationServer = new URL(issuer);
    } catch {
      continue;
    }
    break;
  }
  // Servers from before Protected Resource Metadata keep the authorization server at their origin.
  const issuer = authorizationServer ?? new URL(server.origin);
  const metadata = await authorizationMetadata(issuer, options, signal);
  if (!metadata) {
    return authorizationServer
      ? { kind: "no-registration", authorizationServer: authorizationServer.href }
      : { kind: "key" };
  }
  return typeof metadata.registration_endpoint === "string"
    ? { kind: "oauth", authorizationServer: issuer.href }
    : { kind: "no-registration", authorizationServer: issuer.href };
}

async function authorizationMetadata(
  issuer: URL,
  options: ProbeOptions,
  signal: AbortSignal,
): Promise<Record<string, unknown> | null> {
  const path = issuer.pathname.replace(/\/$/, "");
  const urls = path
    ? [
        `/.well-known/oauth-authorization-server${path}`,
        `/.well-known/openid-configuration${path}`,
        `${path}/.well-known/openid-configuration`,
      ]
    : ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"];
  for (const item of urls) {
    const metadata = await readJson(new URL(item, issuer), options, signal);
    if (metadata && typeof metadata.authorization_endpoint === "string") return metadata;
  }
  return null;
}

async function readJson(
  url: URL,
  options: ProbeOptions,
  signal: AbortSignal,
): Promise<Record<string, unknown> | null> {
  if (!isAllowedDiscoveredUrl(url, options.local)) return null;
  try {
    const response = await options.fetch(url.href, {
      headers: { accept: "application/json" },
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const parsed: unknown = JSON.parse(await readLimited(response));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function resourceMetadataUrl(header: string | null): string | null {
  if (!header) return null;
  const match =
    /resource_metadata="([^"]+)"/i.exec(header) ?? /resource_metadata=([^\s,]+)/i.exec(header);
  return match?.[1] ?? null;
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
async function endSession(url: string, response: Response, fetchFn: FetchFn): Promise<void> {
  const session = response.headers.get("mcp-session-id");
  if (!session) return;
  try {
    const ended = await fetchFn(url, {
      method: "DELETE",
      headers: { "mcp-session-id": session },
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
