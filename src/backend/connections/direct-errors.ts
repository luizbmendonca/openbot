import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { OAuthError, ServerError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { DirectErrorStep } from "../../shared/ipc";
import { isRecord } from "../protocol";
import {
  type ConnectionOutcome,
  classifyCallResult,
  invalidArguments,
  isInvalidArguments,
  type McpCallResult,
} from "./codex-origin";
import { DirectTargetError } from "./direct-url";
import { redactText, SECRET_MASK } from "./redact";

/** The saved access of a direct server is missing or was refused: the person must connect again. */
export class DirectAuthError extends Error {
  constructor(message = "The server refused the saved access.") {
    super(message);
    this.name = "DirectAuthError";
  }
}

/**
 * A saved connection's access is not in this computer's secure storage (a profile restored from a
 * backup, which never carries it, or a vault that can no longer decrypt it): connect again.
 */
export class DirectMissingSecretError extends DirectAuthError {
  constructor(message = "The access to this server is not on this computer.") {
    super(message);
    this.name = "DirectMissingSecretError";
  }
}

/**
 * The server refused the sign-in's token for lacking a permission (403 insufficient_scope): the
 * message names the scope the server asked for.
 */
export class DirectScopeError extends DirectAuthError {
  readonly scope: string | null;

  constructor(label: string, scope: string | null, signIn = true) {
    super(signIn ? signInScopeMessage(label, scope) : credentialScopeMessage(label, scope));
    this.name = "DirectScopeError";
    this.scope = scope;
  }
}

function signInScopeMessage(label: string, scope: string | null): string {
  return scope
    ? `${label} needs the permission (scope) "${scope}", which this sign-in did not get. Sign in again asking for it (pin it in Scopes if you pinned scopes).`
    : `${label} refused this sign-in for missing permissions (scopes). Sign in again with the scopes the service needs.`;
}

/** A key or headers that lack a permission: the service has to grant it, Bastion cannot. */
export function credentialScopeMessage(label: string, scope: string | null): string {
  return scope
    ? `${label} needs the permission (scope) "${scope}", which these credentials do not have. Ask the service for access that includes it, then enter the new values.`
    : `${label} refused these credentials for missing permissions (scopes). Ask the service for access with the permissions it needs.`;
}

/**
 * The scope a 403 insufficient_scope challenge names; undefined when the answer is not one. Only
 * scope-token characters are kept (RFC 6749), and at most 200 of them.
 */
export function insufficientScope(response: Response): string | null | undefined {
  if (response.status !== 403) return undefined;
  const challenge = response.headers.get("www-authenticate") ?? "";
  if (!/error="?insufficient_scope"?/i.test(challenge)) return undefined;
  const match =
    /(?:^|[\s,])scope="([^"]*)"/i.exec(challenge) ?? /(?:^|[\s,])scope=([^\s,"]+)/i.exec(challenge);
  const scope = (match?.[1] ?? "")
    .split(/\s+/)
    .filter((token) => /^[\x21\x23-\x5b\x5d-\x7e]{1,100}$/.test(token))
    .join(" ")
    .slice(0, 200)
    .trim();
  return scope || null;
}

/** The server does not speak MCP the way Bastion needs (no tools, HTML, unknown protocol). */
export class DirectIncompatibleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DirectIncompatibleError";
  }
}

/**
 * A local command could not start or stopped before it answered. The message names the command
 * and, at most, a redacted tail of what it wrote to stderr.
 */
export class DirectProcessError extends Error {
  /** Whether the command never got the request (it did not start, or exited while starting). */
  readonly notSent: boolean;

  constructor(message: string, notSent = true) {
    super(message);
    this.name = "DirectProcessError";
    this.notSent = notSent;
  }
}

/** The connection dropped after a call was sent: it may or may not have run. */
export const UNCERTAIN_RESULT =
  "The connection dropped during the call, so its result is uncertain. Check at the service before repeating it.";

const NETWORK_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

/** Errors that mean the request never reached the server (nothing ran). */
const NOT_SENT_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function causeCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && isRecord(current); depth += 1) {
    if (typeof current.code === "string") return current.code;
    current = current.cause;
  }
  return null;
}

/** The messages of an error and its causes (Electron's net reports net::ERR_* in them). */
function causeMessages(error: unknown): string {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && isRecord(current); depth += 1) {
    if (typeof current.message === "string") messages.push(current.message);
    current = current.cause;
  }
  return messages.join("\n");
}

/** Electron's (Chromium's) network error in an error's messages, e.g. ERR_CERT_DATE_INVALID. */
function netError(error: unknown): string | null {
  return /\b(?:net::)?(ERR_[A-Z0-9_]+)\b/.exec(causeMessages(error))?.[1] ?? null;
}

/** Chromium errors that mean the address did not answer (nothing was sent). */
const NET_UNREACHABLE = new Set([
  "ERR_CONNECTION_REFUSED",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_NAME_RESOLUTION_FAILED",
  "ERR_ADDRESS_UNREACHABLE",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_CONNECTION_TIMED_OUT",
]);

/** Node codes that mean the address did not answer. */
const NODE_UNREACHABLE = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** The server asked for a client certificate (mutual TLS), which Bastion does not support. */
function isClientCertificateError(error: unknown): boolean {
  return netError(error) === "ERR_SSL_CLIENT_AUTH_CERT_NEEDED";
}

function isTlsError(error: unknown): boolean {
  const code = causeCode(error) ?? "";
  if (/CERT|SSL|TLS|SELF_SIGNED/i.test(code)) return true;
  const net = netError(error);
  return net !== null && /^ERR_(?:CERT_|SSL_|BAD_SSL_|CERTIFICATE_)/.test(net);
}

/** Whether an error means the address did not answer at all. */
function isUnreachable(error: unknown): boolean {
  const code = causeCode(error);
  if (code !== null && NODE_UNREACHABLE.has(code)) return true;
  const net = netError(error);
  return net !== null && NET_UNREACHABLE.has(net);
}

/** Why Bastion could not verify a server's certificate, and what the person can do. */
export function certificateMessage(label: string): string {
  return `Bastion could not verify ${label}'s certificate. If your company installs its own certificate, it must be trusted by this computer (in Keychain on macOS).`;
}

/** A server that asks for a client certificate (mutual TLS). */
export function clientCertificateMessage(label: string): string {
  return `${label} asks for a client certificate (mutual TLS), which Bastion does not support yet.`;
}

/** The address did not answer. */
export function addressSilentMessage(label: string): string {
  return `The address did not respond: Bastion could not reach ${label}. Check the address, and that this computer is on the server's network (VPN).`;
}

/**
 * The step of adding a server that a network failure belongs to: the address (it did not
 * respond), the certificate (not trusted), or unsupported (a client certificate); null otherwise.
 */
export function directErrorStep(error: unknown): DirectErrorStep | null {
  if (isClientCertificateError(error)) return "unsupported";
  if (isTlsError(error)) return "certificate";
  if (isUnreachable(error)) return "address";
  return null;
}

/** The HTTP status an SDK transport error carries, if any. */
export function httpStatus(error: unknown): number | null {
  if (
    (error instanceof StreamableHTTPError || error instanceof SseError) &&
    typeof error.code === "number" &&
    error.code >= 100 &&
    error.code < 600
  ) {
    return error.code;
  }
  if (error instanceof Error) {
    // "(HTTP 500)" from the transports, "HTTP 500: …" / "HTTP 500 trying to load …" from the SDK's
    // sign-in helpers, "Non-200 status code (401)" from an SSE stream.
    const match =
      /\(HTTP (\d{3})\)/.exec(error.message) ??
      /(?:^|: )HTTP (\d{3})\b/.exec(error.message) ??
      (error instanceof SseError ? /status code \((\d{3})\)/i.exec(error.message) : null);
    if (match) return Number(match[1]);
  }
  return null;
}

/** Whether an error means the request never left Bastion, so retrying cannot repeat an action. */
export function wasNotSent(error: unknown): boolean {
  const code = causeCode(error);
  const net = netError(error);
  return (
    (code !== null && NOT_SENT_CODES.has(code)) ||
    (net !== null && net !== "ERR_CONNECTION_TIMED_OUT" && NET_UNREACHABLE.has(net)) ||
    error instanceof DirectAuthError ||
    error instanceof DirectTargetError ||
    (error instanceof DirectProcessError && error.notSent)
  );
}

/** Replaces each pending secret value in a text, then masks anything else that looks secret. */
export function scrubText(text: string, scrub: readonly string[] = []): string {
  let result = text;
  for (const value of scrub) {
    if (value && value.length >= 4) result = result.split(value).join(SECRET_MASK);
  }
  return redactText(result);
}

/**
 * Maps a failure of a direct server to a connection state with a reason for the person. Reasons
 * never quote the server's body or headers: they name the cause and what to do.
 */
export function classifyDirectError(
  error: unknown,
  label: string,
  scrub: readonly string[] = [],
): ConnectionOutcome {
  if (error instanceof DirectMissingSecretError) return missingSecret(label);
  if (error instanceof DirectScopeError) {
    return { state: "needs-connect", failure: "authorization", reason: error.message };
  }
  if (error instanceof DirectAuthError || error instanceof UnauthorizedError) {
    return needsConnect(label);
  }
  if (error instanceof DirectTargetError) {
    return { state: "unavailable", failure: "transport", reason: scrubText(error.message, scrub) };
  }
  if (error instanceof DirectProcessError) {
    return { state: "unavailable", failure: "transport", reason: scrubText(error.message, scrub) };
  }
  if (error instanceof DirectIncompatibleError) {
    return {
      state: "unavailable",
      failure: "incompatible",
      reason: scrubText(error.message, scrub),
    };
  }
  const status = httpStatus(error);
  if (status === 401 || status === 403) return needsConnect(label);
  if (status === 404 || status === 405) {
    return incompatible(
      `${label} does not answer as an MCP server at this address (HTTP ${status}).`,
    );
  }
  if (status !== null && status >= 500) {
    return transport(`${label} failed on its side (HTTP ${status}). Try again later.`);
  }
  if (status !== null) {
    return incompatible(`${label} answered in a way Bastion does not understand (HTTP ${status}).`);
  }
  // A sign-in server's failure: its message may quote the server's body, so it is never shown.
  if (error instanceof ServerError) {
    return transport(`${label}'s sign-in server failed on its side. Try again later.`);
  }
  if (error instanceof OAuthError) return needsConnect(label);
  if (error instanceof StreamableHTTPError && error.code === -1) {
    return incompatible(`${label} did not answer with MCP messages; check the address.`);
  }
  if (error instanceof McpError) {
    if (error.code === ErrorCode.InvalidParams || isInvalidArguments(error.message)) {
      return invalidArguments(scrubText(error.message, scrub));
    }
    if (error.code === ErrorCode.RequestTimeout) {
      return transport(`${label} did not answer in time.`);
    }
    if (error.code === ErrorCode.ConnectionClosed) {
      return transport(`The connection to ${label} closed.`);
    }
    if (error.code === ErrorCode.MethodNotFound) {
      return incompatible(`${label} does not support what Bastion asked (MCP method not found).`);
    }
    return {
      state: "unavailable",
      failure: "tool-error",
      reason: `${label} reported an error: ${scrubText(error.message, scrub).slice(0, 240)}`,
    };
  }
  if (error instanceof SyntaxError || (isRecord(error) && error.name === "ZodError")) {
    return incompatible(`${label} answered with messages Bastion could not read.`);
  }
  if (isClientCertificateError(error)) return transport(clientCertificateMessage(label));
  if (isTlsError(error)) return transport(certificateMessage(label));
  if (isUnreachable(error)) return transport(addressSilentMessage(label));
  const code = causeCode(error);
  if (code !== null && NETWORK_CODES.has(code)) {
    return transport(`Bastion could not reach ${label} (${code}).`);
  }
  if (isRecord(error) && error.name === "AbortError") {
    return transport(`${label} did not answer in time.`);
  }
  if (error instanceof TypeError && /fetch failed/i.test(error.message)) {
    return transport(`Bastion could not reach ${label}.`);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/unauthori[sz]ed|\b401\b|\b403\b|forbidden/i.test(message)) return needsConnect(label);
  return transport(
    `Bastion could not reach ${label}: ${scrubText(message, scrub).replace(/\s+/g, " ").slice(0, 200)}`,
  );
}

/** Maps a completed tool call of a direct server to a connection state. */
export function classifyDirectResult(result: McpCallResult, label: string): ConnectionOutcome {
  const outcome = classifyCallResult(result, label);
  // classifyCallResult speaks of Codex sign-in; a direct server's refusal needs a new connection.
  return outcome.state === "needs-origin-auth" ? needsConnect(label) : outcome;
}

/** The saved access is not on this computer (after a restore, or a vault that cannot decrypt it). */
export function missingSecret(label: string): ConnectionOutcome {
  return {
    state: "needs-connect",
    failure: "authorization",
    reason: `The access to ${label} is not on this computer (for example after restoring a backup, which never carries it). Connect again.`,
  };
}

export function needsConnect(label: string): ConnectionOutcome {
  return {
    state: "needs-connect",
    failure: "authorization",
    reason: `${label} refused the saved access. Connect again.`,
  };
}

function transport(reason: string): ConnectionOutcome {
  return { state: "unavailable", failure: "transport", reason };
}

function incompatible(reason: string): ConnectionOutcome {
  return { state: "unavailable", failure: "incompatible", reason };
}
