import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  refreshAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import {
  InvalidClientError,
  InvalidScopeError,
  OAuthError,
  ServerError,
  UnauthorizedClientError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import {
  BASTION_CLIENT_METADATA_URL,
  BASTION_HOSTED_CALLBACK_URL,
  DIRECT_REDIRECT_PORT,
} from "../../shared/connections";
import type { DirectErrorStep } from "../../shared/ipc";
import { isRecord } from "../protocol";
import { DirectAuthError } from "./direct-errors";
import type { DirectSecret } from "./direct-secrets";
import {
  DirectTargetError,
  type FetchFn,
  guardedFetch,
  isAllowedDiscoveredUrl,
  isLocalHost,
} from "./direct-url";

/** A direct connection's browser sign-in, as the vault keeps it. */
export type OAuthSecret = Extract<DirectSecret, { kind: "oauth" }>;

/** A browser sign-in that did not complete; the message is for the person. */
export class DirectLoginError extends Error {
  /** The step the failure belongs to (the redirect, the client, the scope...). */
  readonly step: DirectErrorStep;

  constructor(message: string, step: DirectErrorStep = "sign-in") {
    super(message);
    this.name = "DirectLoginError";
    this.step = step;
  }
}

/** The authorization server has no registration endpoint: Bastion cannot register itself. */
export class DirectNoRegistrationError extends Error {
  constructor() {
    super("The authorization server does not let Bastion register itself.");
    this.name = "DirectNoRegistrationError";
  }
}

/**
 * The authorization server refused Bastion's registration (invalid_redirect_uri,
 * invalid_client_metadata and the like): as without registration, Bastion cannot sign in by itself.
 */
export class DirectRegistrationRefusedError extends Error {
  constructor() {
    super("The authorization server refused to register Bastion.");
    this.name = "DirectRegistrationRefusedError";
  }
}

export const LOGIN_TIMEOUT =
  "The browser sign-in took too long, so Bastion stopped waiting. Try again.";
export const LOGIN_REFUSED = "The sign-in was refused or cancelled in the browser. Try again.";
export const LOGIN_STATE_MISMATCH =
  "The browser returned an answer that does not belong to this sign-in, so Bastion ignored it. Try again.";
export const LOGIN_NO_PKCE =
  "This server's sign-in does not declare PKCE (S256), which MCP requires to keep a browser sign-in safe, so Bastion won't sign in to it. If the service gives you an access key, use it instead.";
export const LOGIN_ISSUER_MISMATCH =
  "The answer came from a different sign-in server than the one this server named, so Bastion ignored it. Try again.";

export const LOGIN_CLIENT_REFUSED =
  "The service did not accept the Client ID or client secret. Check them in the app you created on the service and try again.";
export const LOGIN_SCOPE_REFUSED =
  "The service refused the permissions (scopes) Bastion asked for. Check which scopes your app may request at the service.";

export const LOGIN_UNSUPPORTED_MACHINE =
  "This service's sign-in only offers machine credentials (client_credentials), not a sign-in in the browser. Bastion does not support that form yet, so nothing was saved.";
export const LOGIN_UNSUPPORTED_CLIENT_AUTH =
  "This service only accepts clients that authenticate with a certificate or a signed key (mTLS or private_key_jwt). Bastion does not support that form yet, so nothing was saved.";
export const LOGIN_HOSTED_CLIENT_REFUSED =
  "The service did not accept Bastion's public client record (bastion.oddworks.space). Check that the server supports signing in with it, then try again.";
export const PROVIDER_ADDRESS_REFUSED =
  "The provider address must start with https:// (http:// only for an address on this computer) and carry no user name or password.";

/**
 * The provider refused the redirect URL (the return address to Bastion): it must be registered
 * exactly as shown.
 */
export function redirectRefusedMessage(redirectUrl: string): string {
  return `The service refused the return address (redirect URL) Bastion gave it. Register exactly ${redirectUrl} in your app on the service, then sign in again.`;
}

/** Whether an OAuth error code or description is about the redirect URL. */
function aboutRedirect(...texts: Array<string | null | undefined>): boolean {
  return texts.some((text) => typeof text === "string" && /redirect/i.test(text));
}

/** Bastion found no sign-in settings at the provider address the person typed. */
export function providerNotFoundMessage(host: string): string {
  return `Bastion found no sign-in settings (OAuth metadata) at ${host}. Enter the provider's issuer address or the full address of its metadata document.`;
}

/** The person's own client's redirect port is taken by another program. */
export function portBusyMessage(port: number): string {
  return `Port ${port} on this computer is in use by another program; close it and try again.`;
}

const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60_000;
/** A token this close to expiring is renewed before the request. */
const REFRESH_MARGIN_MS = 60_000;

const CALLBACK_PAGE = (message: string) =>
  `<!doctype html><meta charset="utf-8"><title>Bastion</title><p style="font-family:system-ui;margin:3rem">${message}</p>`;

interface CallbackAnswer {
  code: string | null;
  state: string | null;
  iss: string | null;
  error: string | null;
  /** The provider's error_description: only read to tell a refused redirect apart, never shown. */
  description: string | null;
}

/**
 * The browser's way back: http://127.0.0.1:<port>/callback, answered once, then closed. The port
 * is random (a fresh registration names it), or fixed for the person's own client, whose
 * registered redirect URL never changes. Closes on its own after the timeout or when the signal
 * aborts.
 */
export class LoopbackCallback {
  readonly #server: Server;
  readonly #port: number;
  readonly #result: Promise<CallbackAnswer>;
  #closed = false;

  private constructor(server: Server, port: number, result: Promise<CallbackAnswer>) {
    this.#server = server;
    this.#port = port;
    this.#result = result;
  }

  /**
   * Listens for the browser's answer. An answer without `expectedState` (a stray or forged request)
   * gets 400 and the callback keeps waiting for the real one.
   */
  static async open(
    signal: AbortSignal,
    timeoutMs: number,
    expectedState: string,
    port = 0,
  ): Promise<LoopbackCallback> {
    signal.throwIfAborted();
    let settle: { resolve: (answer: CallbackAnswer) => void; reject: (error: unknown) => void };
    const result = new Promise<CallbackAnswer>((resolve, reject) => {
      settle = { resolve, reject };
    });
    // Nobody may be waiting yet when it fails (a cancel during discovery).
    result.catch(() => undefined);
    let callback: LoopbackCallback | null = null;
    let answered = false;
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("Not found.");
        return;
      }
      if (request.method !== "GET" || answered) {
        response.writeHead(request.method !== "GET" ? 405 : 410, { "content-type": "text/plain" });
        response.end("This sign-in is over.");
        return;
      }
      if (url.searchParams.get("state") !== expectedState) {
        response.writeHead(400, { "content-type": "text/plain", "cache-control": "no-store" });
        response.end("This answer does not belong to Bastion's sign-in.");
        return;
      }
      answered = true;
      const answer: CallbackAnswer = {
        code: url.searchParams.get("code"),
        state: url.searchParams.get("state"),
        iss: url.searchParams.get("iss"),
        error: url.searchParams.get("error"),
        description: url.searchParams.get("error_description"),
      };
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        connection: "close",
      });
      response.end(
        CALLBACK_PAGE(
          answer.code
            ? "You can close this window and return to Bastion."
            : "The sign-in did not complete. Return to Bastion to try again.",
        ),
        () => void callback?.close(),
      );
      settle.resolve(answer);
    });
    const bound = await new Promise<number>((resolve, reject) => {
      server.once("error", (error) => {
        // A fixed port another program holds: no random fallback, its URL is the registered one.
        reject(
          isRecord(error) && error.code === "EADDRINUSE"
            ? new DirectLoginError(portBusyMessage(port), "redirect")
            : error,
        );
      });
      server.listen(port, "127.0.0.1", () => {
        server.removeAllListeners("error");
        const address = server.address();
        if (!address || typeof address === "string") {
          reject(new Error("The sign-in callback did not bind to a TCP port."));
          return;
        }
        resolve(address.port);
      });
    });
    callback = new LoopbackCallback(server, bound, result);
    const opened = callback;
    const timer = setTimeout(() => {
      settle.reject(new DirectLoginError(LOGIN_TIMEOUT));
      void opened.close();
    }, timeoutMs);
    timer.unref?.();
    const onAbort = () => {
      settle.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      void opened.close();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void result
      .finally(() => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      })
      .catch(() => undefined);
    return callback;
  }

  get port(): number {
    return this.#port;
  }

  get redirectUrl(): string {
    return `http://127.0.0.1:${this.#port}/callback`;
  }

  /** The browser's answer; rejects on timeout or abort. */
  wait(): Promise<CallbackAnswer> {
    return this.#result;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await new Promise<void>((resolve) => {
      this.#server.close(() => resolve());
      this.#server.closeAllConnections();
    });
  }
}

/** Client authentication methods Bastion cannot use (a certificate or a signed key). */
const UNSUPPORTED_CLIENT_AUTH = new Set([
  "tls_client_auth",
  "self_signed_tls_client_auth",
  "private_key_jwt",
]);

/**
 * Refuses an authorization server Bastion cannot sign in with: one that offers only machine
 * credentials, accepts only certificate or signed-key clients (both named, out of scope), or does
 * not declare S256 PKCE (MCP requires it).
 */
export function checkAuthorizationServer(metadata: Record<string, unknown> | undefined): void {
  const grants = metadata?.grant_types_supported;
  if (
    Array.isArray(grants) &&
    !grants.includes("authorization_code") &&
    grants.includes("client_credentials")
  ) {
    throw new DirectLoginError(LOGIN_UNSUPPORTED_MACHINE, "unsupported");
  }
  const methods = metadata?.token_endpoint_auth_methods_supported;
  if (
    Array.isArray(methods) &&
    methods.length > 0 &&
    methods.every((method) => typeof method === "string" && UNSUPPORTED_CLIENT_AUTH.has(method))
  ) {
    throw new DirectLoginError(LOGIN_UNSUPPORTED_CLIENT_AUTH, "unsupported");
  }
  const pkce = metadata?.code_challenge_methods_supported;
  if (!Array.isArray(pkce) || !pkce.includes("S256")) {
    throw new DirectLoginError(LOGIN_NO_PKCE);
  }
}

/** Keeps one sign-in's client, verifier and tokens in memory; nothing reaches disk from here. */
class MemoryOAuthProvider implements OAuthClientProvider {
  readonly #redirectUrl: string;
  readonly #metadata: OAuthClientMetadata;
  readonly #onRedirect: (url: URL) => Promise<void>;
  readonly expectedState: string;
  client: OAuthClientInformationMixed | undefined;
  savedTokens: OAuthTokens | undefined;
  discovery: OAuthDiscoveryState | undefined;
  #verifier = "";

  constructor(
    redirectUrl: string,
    metadata: OAuthClientMetadata,
    onRedirect: (url: URL) => Promise<void>,
    expectedState: string,
  ) {
    this.expectedState = expectedState;
    this.#redirectUrl = redirectUrl;
    this.#metadata = metadata;
    this.#onRedirect = onRedirect;
  }

  get redirectUrl(): string {
    return this.#redirectUrl;
  }

  get clientMetadata(): OAuthClientMetadata {
    return this.#metadata;
  }

  state(): string {
    return this.expectedState;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.client;
  }

  saveClientInformation(client: OAuthClientInformationMixed): void {
    this.client = client;
  }

  tokens(): OAuthTokens | undefined {
    return this.savedTokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.savedTokens = tokens;
  }

  redirectToAuthorization(url: URL): Promise<void> {
    return this.#onRedirect(url);
  }

  saveCodeVerifier(verifier: string): void {
    this.#verifier = verifier;
  }

  codeVerifier(): string {
    return this.#verifier;
  }

  /**
   * Called once discovery is done and before any registration: an authorization server Bastion
   * cannot sign in with (machine credentials only, no S256 PKCE...) is refused here, so nothing is
   * registered with it.
   */
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovery = state;
    checkAuthorizationServer(state.authorizationServerMetadata as Record<string, unknown>);
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovery;
  }

  /** The `resource` parameter is always sent: the server's own, or its address. */
  async validateResourceURL(serverUrl: string | URL, resource?: string): Promise<URL> {
    if (!resource) return new URL(serverUrl);
    if (!checkResourceAllowed({ requestedResource: serverUrl, configuredResource: resource })) {
      throw new DirectLoginError("The server named a resource that is not its own address.");
    }
    return new URL(resource);
  }
}

export interface BrowserLoginOptions {
  /** The underlying fetch (Electron's net.fetch in the app). */
  fetch?: FetchFn;
  /** Whether the person's address is on this computer: discovered URLs may then be local too. */
  local: boolean;
  openExternal: (url: string) => Promise<void>;
  signal: AbortSignal;
  timeoutMs?: number;
  version?: string;
  now?: () => number;
  /** Called once the callback listens, with its address (tests). */
  onListening?: (redirectUrl: string) => void;
  /** The Protected Resource Metadata URL the server's challenge named (from the probe). */
  resourceMetadataUrl?: string;
  /** The scope to ask for (the challenge's scope, else the metadata's scopes_supported). */
  scope?: string;
  /**
   * The person's own client (an app they created at the service): used instead of a fresh
   * registration, with the fixed redirect port.
   */
  client?: { client_id: string; client_secret?: string };
  /** The fixed callback port of an own client (tests use a free one). */
  redirectPort?: number;
  /**
   * The provider the person typed (an issuer, or the full address of its metadata): used instead
   * of what the server advertises.
   */
  authorizationServer?: string;
  /** Scopes the person pinned: only these are asked for. */
  pinnedScope?: string;
  /**
   * Header values that gate the server: sent (all but Authorization) on sign-in requests to the
   * server's own origin, never to another one.
   */
  gateHeaders?: Record<string, string>;
  /**
   * Extra parameters of the authorization request a service needs (only access_type and prompt),
   * added when the request does not carry them already.
   */
  authorizationParams?: AuthorizationParams;
  /**
   * Signs in as Bastion's public client: its Client ID Metadata Document URL as client_id, no
   * secret, and the hosted callback page as redirect_uri (which forwards the answer to the fixed
   * loopback port on this computer). Ignored with an own client.
   */
  metadataClient?: boolean;
}

/** Extra authorization request parameters Bastion may send (an allowlist). */
export interface AuthorizationParams {
  access_type?: string;
  prompt?: string;
}

const AUTHORIZATION_PARAM_NAMES = ["access_type", "prompt"] as const;
const AUTHORIZATION_PARAM_VALUE = /^[A-Za-z0-9_][A-Za-z0-9_ ]{0,63}$/;

/**
 * Only the allowed parameters with a plain value; null when none is left. Unknown names and odd
 * values are dropped, never sent.
 */
export function allowedAuthorizationParams(params: unknown): AuthorizationParams | null {
  if (!isRecord(params)) return null;
  const allowed: Record<string, string> = {};
  for (const name of AUTHORIZATION_PARAM_NAMES) {
    const value = params[name];
    if (typeof value === "string" && AUTHORIZATION_PARAM_VALUE.test(value)) allowed[name] = value;
  }
  return Object.keys(allowed).length ? (allowed as AuthorizationParams) : null;
}

/** Adds the allowed parameters the authorization URL does not carry yet. */
export function withAuthorizationParams(url: URL, params: unknown): URL {
  const allowed = allowedAuthorizationParams(params);
  if (!allowed) return url;
  const next = new URL(url.href);
  for (const [name, value] of Object.entries(allowed)) {
    if (!next.searchParams.has(name)) next.searchParams.set(name, value);
  }
  return next;
}

/** How long Bastion waits for its public client record before saying the page is not online. */
export const HOSTED_CLIENT_TIMEOUT_MS = 5_000;

/**
 * Whether Bastion's public client record is online and as expected: the Client ID Metadata
 * Document at BASTION_CLIENT_METADATA_URL names itself as client_id and lists the hosted callback
 * among its redirect_uris. Anything else (unreachable, slow, not JSON, other values) is false.
 */
export async function checkHostedClient(
  fetchFn: FetchFn,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<boolean> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? HOSTED_CLIENT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    const response = await fetchFn(BASTION_CLIENT_METADATA_URL, {
      headers: { accept: "application/json" },
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return false;
    }
    const text = await response.text();
    if (text.length > 64 * 1024) return false;
    const document: unknown = JSON.parse(text);
    return (
      isRecord(document) &&
      document.client_id === BASTION_CLIENT_METADATA_URL &&
      Array.isArray(document.redirect_uris) &&
      document.redirect_uris.includes(BASTION_HOSTED_CALLBACK_URL)
    );
  } catch {
    return false;
  }
}

/** Headers that gate a server, sent only to its own origin and never as Authorization. */
export interface GateHeaders {
  origin: string;
  headers: Record<string, string>;
}

/** The gate for a server address; null without header values. */
export function gateFor(
  serverUrl: string,
  headers: Record<string, string> | null | undefined,
): GateHeaders | null {
  const names = Object.keys(headers ?? {}).filter((name) => name.toLowerCase() !== "authorization");
  if (!headers || !names.length) return null;
  return {
    origin: new URL(serverUrl).origin,
    headers: Object.fromEntries(names.map((name) => [name, headers[name] as string])),
  };
}

/**
 * Whether the person may type this provider address: https, or http on this computer, without a
 * user name or password.
 */
export function isAllowedProviderUrl(url: URL): boolean {
  if (url.username || url.password) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && isLocalHost(url.hostname));
}

/**
 * fetch for sign-in traffic: each URL Bastion did not get from the person must be https and not a
 * private address (unless the person's address was local), and redirects stay on the same origin.
 */
export function discoveredFetch(options: {
  local: boolean;
  fetch?: FetchFn;
  signal?: AbortSignal;
  /** Origins the person typed (a provider address): allowed even on a private address. */
  trustedOrigins?: readonly string[];
  /** Headers that gate the server, added only to requests to its own origin. */
  gate?: GateHeaders | null;
}): FetchFn {
  const guarded = guardedFetch({ allowLocal: options.local, fetch: options.fetch });
  const trusted = guardedFetch({ allowLocal: true, fetch: options.fetch });
  const trustedOrigins = new Set(options.trustedOrigins ?? []);
  return (input, init) => {
    const url = new URL(String(input instanceof URL ? input.href : input));
    const typed = trustedOrigins.has(url.origin) && isAllowedProviderUrl(url);
    if (!typed && !isAllowedDiscoveredUrl(url, options.local)) {
      throw new DirectTargetError(
        "The server's sign-in uses an address Bastion does not trust (it must be https).",
      );
    }
    const signal = options.signal
      ? init?.signal
        ? AbortSignal.any([options.signal, init.signal])
        : options.signal
      : init?.signal;
    let headers = init?.headers;
    const gate = options.gate;
    if (gate && url.origin === gate.origin) {
      const merged = new Headers(init?.headers);
      for (const [name, value] of Object.entries(gate.headers)) {
        if (name.toLowerCase() !== "authorization") merged.set(name, value);
      }
      headers = merged;
    }
    return (typed ? trusted : guarded)(url, {
      ...init,
      ...(headers ? { headers } : {}),
      ...(signal ? { signal } : {}),
    });
  };
}

/** Reads an authorization server's metadata document; null when absent or unreadable. */
async function readMetadata(
  url: URL,
  fetchFn: FetchFn,
): Promise<{ found: Record<string, unknown> } | { found: null; unreachable: unknown }> {
  let response: Response;
  try {
    response = await fetchFn(url, { headers: { accept: "application/json" } });
  } catch (error) {
    if (isRecord(error) && error.name === "AbortError") throw error;
    return { found: null, unreachable: error };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { found: null, unreachable: null };
  }
  try {
    const text = await response.text();
    const parsed: unknown = JSON.parse(text.slice(0, 256 * 1024));
    return isRecord(parsed) &&
      typeof parsed.authorization_endpoint === "string" &&
      typeof parsed.token_endpoint === "string"
      ? { found: parsed }
      : { found: null, unreachable: null };
  } catch {
    return { found: null, unreachable: null };
  }
}

function withoutTrailingSlash(href: string): string {
  return href.replace(/\/+$/, "");
}

/** The provider's metadata names another issuer than the address the person typed. */
export function issuerMismatchMessage(host: string): string {
  return `The provider at ${host} names a different issuer in its metadata, so Bastion won't use it. Enter the provider's issuer exactly as the service publishes it.`;
}

/**
 * The provider the person typed, as the SDK's discovery would have found it: a full metadata
 * address is read as is; an issuer is tried with RFC 8414, then OpenID Connect discovery, then as
 * the metadata address itself. The metadata is checked (PKCE S256, supported forms) before use.
 */
export async function resolveAuthorizationServer(
  text: string,
  fetchFn: FetchFn,
): Promise<{ authorizationServerUrl: string; metadata: Record<string, unknown> }> {
  let typed: URL;
  try {
    typed = new URL(text.trim());
  } catch {
    throw new DirectLoginError(PROVIDER_ADDRESS_REFUSED, "sign-in");
  }
  if (!isAllowedProviderUrl(typed)) throw new DirectLoginError(PROVIDER_ADDRESS_REFUSED, "sign-in");
  const path = typed.pathname.replace(/\/$/, "");
  const candidates: URL[] = [];
  if (path.includes("/.well-known/")) {
    candidates.push(typed);
  } else {
    candidates.push(new URL(`/.well-known/oauth-authorization-server${path}`, typed));
    candidates.push(new URL(`/.well-known/openid-configuration${path}`, typed));
    if (path) candidates.push(new URL(`${path}/.well-known/openid-configuration`, typed));
    if (path) candidates.push(typed);
  }
  let unreachable: unknown = null;
  for (const candidate of candidates) {
    const read = await readMetadata(candidate, fetchFn);
    if (read.found) {
      checkAuthorizationServer(read.found);
      const issuer = typeof read.found.issuer === "string" ? read.found.issuer : null;
      // The typed address itself read as metadata: its issuer must be on the same origin.
      const asMetadataUrl = candidate === typed;
      let authorizationServerUrl = asMetadataUrl ? typed.origin : typed.href;
      if (issuer !== null) {
        let issuerUrl: URL | null = null;
        try {
          issuerUrl = new URL(issuer);
        } catch {
          issuerUrl = null;
        }
        // RFC 8414 §3.3: metadata found from an issuer must name that same issuer.
        const matches =
          issuerUrl !== null &&
          isAllowedProviderUrl(issuerUrl) &&
          (asMetadataUrl
            ? issuerUrl.origin === typed.origin
            : withoutTrailingSlash(issuerUrl.href) === withoutTrailingSlash(typed.href));
        if (!matches) throw new DirectLoginError(issuerMismatchMessage(typed.host), "sign-in");
        authorizationServerUrl = issuer;
      }
      return { authorizationServerUrl, metadata: read.found };
    }
    unreachable ??= read.unreachable;
  }
  if (unreachable instanceof DirectTargetError) throw unreachable;
  if (unreachable) {
    throw new DirectLoginError(
      `Bastion could not reach the provider at ${typed.host}; check its address and the network.`,
      "address",
    );
  }
  throw new DirectLoginError(providerNotFoundMessage(typed.host), "sign-in");
}

/**
 * Signs in to a server through the person's browser: OAuth 2.1 with PKCE, the `resource`
 * parameter, the person's own client (fixed redirect port) or else a fresh Dynamic Client
 * Registration (random port), and a one-shot loopback callback. Checks `state`,
 * and `iss` when the authorization server sends or promises it. Everything stays in memory: the
 * caller decides whether to save the returned secret.
 */
export async function loginWithBrowser(
  serverUrl: string,
  options: BrowserLoginOptions,
): Promise<OAuthSecret> {
  const now = options.now ?? Date.now;
  let typedOrigin: string | null = null;
  if (options.authorizationServer) {
    try {
      typedOrigin = new URL(options.authorizationServer).origin;
    } catch {
      throw new DirectLoginError(PROVIDER_ADDRESS_REFUSED, "sign-in");
    }
  }
  const discovered = discoveredFetch({
    local: options.local,
    fetch: options.fetch,
    signal: options.signal,
    ...(typedOrigin ? { trustedOrigins: [typedOrigin] } : {}),
    gate: gateFor(serverUrl, options.gateHeaders),
  });
  // The provider the person typed is read (and checked) before anything else happens.
  const manual = options.authorizationServer
    ? await resolveAuthorizationServer(options.authorizationServer, discovered)
    : null;
  // Whether the registration endpoint refused Bastion (a 4xx answer to the registration request).
  let registrationRefused = false;
  let provider: MemoryOAuthProvider | null = null;
  const fetchFn: FetchFn = async (input, init) => {
    const response = await discovered(input, init);
    const endpoint = provider?.discovery?.authorizationServerMetadata?.registration_endpoint;
    const href = String(input instanceof URL ? input.href : input);
    if (
      endpoint &&
      href === endpoint &&
      (init?.method ?? "GET").toUpperCase() === "POST" &&
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 429
    ) {
      registrationRefused = true;
    }
    return response;
  };
  const expectedState = randomBytes(32).toString("base64url");
  // Bastion's public client: no secret, and its registered way back is the hosted page.
  const metadataClient = options.metadataClient === true && !options.client;
  const callback = await LoopbackCallback.open(
    options.signal,
    options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS,
    expectedState,
    options.client || metadataClient ? (options.redirectPort ?? DIRECT_REDIRECT_PORT) : 0,
  );
  // The redirect_uri of both the authorization request and the code exchange (the SDK sends the
  // provider's one in both): the hosted page forwards its answer to the loopback callback.
  const redirectUrl = metadataClient ? BASTION_HOSTED_CALLBACK_URL : callback.redirectUrl;
  try {
    options.onListening?.(callback.redirectUrl);
    const signIn = new MemoryOAuthProvider(
      redirectUrl,
      {
        client_name: "Bastion",
        ...(options.version ? { software_version: options.version } : {}),
        redirect_uris: [redirectUrl],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: options.client?.client_secret ? "client_secret_basic" : "none",
      },
      async (url) => {
        const typed = url.origin === typedOrigin && isAllowedProviderUrl(url);
        if (!typed && !isAllowedDiscoveredUrl(url, options.local)) {
          throw new DirectTargetError(
            "The server's sign-in page is not on an https address, so Bastion did not open it.",
          );
        }
        options.signal.throwIfAborted();
        await options.openExternal(withAuthorizationParams(url, options.authorizationParams).href);
      },
      expectedState,
    );
    provider = signIn;
    // The person's client: the SDK then skips registration and authenticates with it.
    if (options.client) {
      signIn.client = {
        client_id: options.client.client_id,
        ...(options.client.client_secret ? { client_secret: options.client.client_secret } : {}),
      };
    } else if (metadataClient) {
      // The Client ID Metadata Document's URL is the client_id: nothing is registered.
      signIn.client = {
        client_id: BASTION_CLIENT_METADATA_URL,
        token_endpoint_auth_method: "none",
      };
    }
    const clientKind = options.client ? "own" : metadataClient ? "hosted" : "registered";
    // The typed provider replaces discovery: the SDK then skips Protected Resource Metadata's
    // authorization server and its metadata lookup.
    if (manual) {
      signIn.discovery = {
        authorizationServerUrl: manual.authorizationServerUrl,
        authorizationServerMetadata:
          manual.metadata as unknown as OAuthDiscoveryState["authorizationServerMetadata"],
      };
    }
    // Pinned scopes are the only ones asked for; otherwise the challenge's, then the metadata's.
    const scope = options.pinnedScope || options.scope;
    const discovery = {
      ...(options.resourceMetadataUrl
        ? { resourceMetadataUrl: new URL(options.resourceMetadataUrl) }
        : {}),
      ...(scope ? { scope } : {}),
    };
    let first: Awaited<ReturnType<typeof auth>>;
    try {
      first = await auth(signIn, { serverUrl, fetchFn, ...discovery });
    } catch (error) {
      throw loginFailure(error, signIn, registrationRefused, clientKind, redirectUrl);
    }
    if (first !== "REDIRECT") throw new DirectLoginError("The server did not start a sign-in.");
    const answer = await callback.wait();
    await callback.close();
    if (answer.state !== signIn.expectedState) throw new DirectLoginError(LOGIN_STATE_MISMATCH);
    const metadata = signIn.discovery?.authorizationServerMetadata;
    const issuer = typeof metadata?.issuer === "string" ? metadata.issuer : null;
    const issPromised =
      (metadata as Record<string, unknown> | undefined)
        ?.authorization_response_iss_parameter_supported === true;
    if ((answer.iss !== null || issPromised) && (!issuer || answer.iss !== issuer)) {
      throw new DirectLoginError(LOGIN_ISSUER_MISMATCH);
    }
    if (answer.error === "invalid_scope") throw new DirectLoginError(LOGIN_SCOPE_REFUSED, "scope");
    if (answer.error && aboutRedirect(answer.error, answer.description)) {
      throw new DirectLoginError(redirectRefusedMessage(redirectUrl), "redirect");
    }
    if (answer.error === "unauthorized_client" || answer.error === "invalid_client") {
      throw new DirectLoginError(
        clientKind === "hosted" ? LOGIN_HOSTED_CLIENT_REFUSED : LOGIN_CLIENT_REFUSED,
        "client",
      );
    }
    if (answer.error || !answer.code) throw new DirectLoginError(LOGIN_REFUSED);
    try {
      await auth(signIn, { serverUrl, authorizationCode: answer.code, fetchFn, ...discovery });
    } catch (error) {
      throw loginFailure(error, signIn, false, clientKind, redirectUrl);
    }
    const tokens = signIn.savedTokens;
    const client = signIn.client;
    const found = signIn.discovery;
    if (!tokens?.access_token || !client || !found) {
      throw new DirectLoginError("The server did not return a sign-in token.");
    }
    const resource = await signIn.validateResourceURL(serverUrl, found.resourceMetadata?.resource);
    return {
      kind: "oauth",
      client: { ...client },
      tokens: { ...tokens },
      expiresAt: expiresAt(tokens, now),
      authorizationServer: found.authorizationServerUrl,
      resource: resource.href,
      ...(metadata ? { metadata: { ...metadata } } : {}),
    };
  } finally {
    await callback.close();
  }
}

function loginFailure(
  error: unknown,
  provider: MemoryOAuthProvider,
  registrationRefused: boolean,
  clientKind: "own" | "hosted" | "registered",
  redirectUrl: string,
): unknown {
  if (isRecord(error) && error.name === "AbortError") return error;
  if (
    error instanceof DirectLoginError ||
    error instanceof DirectTargetError ||
    error instanceof DirectNoRegistrationError
  ) {
    return error;
  }
  const metadata = provider.discovery?.authorizationServerMetadata;
  if (!provider.client && metadata && typeof metadata.registration_endpoint !== "string") {
    return new DirectNoRegistrationError();
  }
  // Refused at registration: Bastion's own client is not welcome, retrying cannot help.
  if (!provider.client && registrationRefused) return new DirectRegistrationRefusedError();
  if (
    clientKind !== "registered" &&
    (error instanceof InvalidClientError || error instanceof UnauthorizedClientError)
  ) {
    return new DirectLoginError(
      clientKind === "hosted" ? LOGIN_HOSTED_CLIENT_REFUSED : LOGIN_CLIENT_REFUSED,
      "client",
    );
  }
  if (error instanceof InvalidScopeError) return new DirectLoginError(LOGIN_SCOPE_REFUSED, "scope");
  // A token endpoint that refuses the code for its redirect URL (redirect_uri mismatch).
  if (
    error instanceof OAuthError &&
    !(error instanceof ServerError) &&
    aboutRedirect(error.errorCode, error.message)
  ) {
    return new DirectLoginError(redirectRefusedMessage(redirectUrl), "redirect");
  }
  if (error instanceof OAuthError && !(error instanceof ServerError)) {
    return new DirectLoginError("The server did not complete the sign-in. Try again.");
  }
  return error;
}

function expiresAt(tokens: OAuthTokens, now: () => number): number | null {
  return typeof tokens.expires_in === "number" && tokens.expires_in > 0
    ? now() + tokens.expires_in * 1000
    : null;
}

/** The access token a sign-in sends; empty when none is held. */
export function accessToken(secret: OAuthSecret): string {
  return typeof secret.tokens.access_token === "string" ? secret.tokens.access_token : "";
}

/** Whether a sign-in's token expires within the margin (unknown expiry: never). */
export function expiresSoon(secret: OAuthSecret, now: number): boolean {
  return secret.expiresAt !== null && secret.expiresAt - REFRESH_MARGIN_MS <= now;
}

/**
 * Renews a sign-in with its refresh token and keeps a rotated refresh token. A refusal by the
 * authorization server (invalid_grant and the like) is DirectAuthError: the person connects again.
 * A network failure stays what it is (the server is unavailable, the sign-in may still be good).
 */
export async function refreshOAuthSecret(
  secret: OAuthSecret,
  options: { fetch?: FetchFn; local: boolean; now?: () => number; gate?: GateHeaders | null },
): Promise<OAuthSecret> {
  const refreshToken = secret.tokens.refresh_token;
  if (typeof refreshToken !== "string" || !refreshToken) {
    throw new DirectAuthError("The sign-in expired and cannot be renewed. Connect again.");
  }
  let tokens: OAuthTokens;
  try {
    tokens = await refreshAuthorization(secret.authorizationServer, {
      metadata: secret.metadata as AuthorizationServerMetadata | undefined,
      clientInformation: secret.client as unknown as OAuthClientInformationMixed,
      refreshToken,
      resource: new URL(secret.resource),
      fetchFn: discoveredFetch({
        local: options.local,
        fetch: options.fetch,
        // The provider was checked when the person signed in (a typed one may be private).
        trustedOrigins: trustedProviderOrigins(secret.authorizationServer),
        gate: options.gate ?? null,
      }),
    });
  } catch (error) {
    if (error instanceof OAuthError && !(error instanceof ServerError)) {
      throw new DirectAuthError("The service refused to renew the sign-in. Connect again.");
    }
    throw error;
  }
  return {
    ...secret,
    tokens: { ...tokens },
    expiresAt: expiresAt(tokens, options.now ?? Date.now),
  };
}

function trustedProviderOrigins(authorizationServer: string): string[] {
  try {
    const url = new URL(authorizationServer);
    return isAllowedProviderUrl(url) ? [url.origin] : [];
  } catch {
    return [];
  }
}

/** Values of a sign-in that must never appear in a reason. */
export function oauthScrubValues(secret: OAuthSecret): string[] {
  return [secret.tokens.access_token, secret.tokens.refresh_token, secret.client.client_secret]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map(String);
}
