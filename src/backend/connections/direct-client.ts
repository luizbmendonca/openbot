import { homedir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { DirectAuth, DirectHttpTransport, DirectReference } from "../../shared/ipc";
import { getRecord, isRecord } from "../protocol";
import type { McpCallResult, OriginTool } from "./codex-origin";
import { commandSearchPath, expandArgs, expandHome } from "./command-spec";
import {
  DirectAuthError,
  DirectIncompatibleError,
  DirectMissingSecretError,
  DirectProcessError,
  DirectScopeError,
  httpStatus,
  insufficientScope,
  scrubText,
} from "./direct-errors";
import {
  accessToken,
  expiresSoon,
  gateFor,
  type OAuthSecret,
  refreshOAuthSecret,
} from "./direct-oauth";
import { type DirectSecret, headersSecretId } from "./direct-secrets";
import {
  DirectTargetError,
  type FetchFn,
  guardedFetch,
  INSECURE_SECRET_BLOCKED,
  isInsecureUrl,
  maskSecretPath,
} from "./direct-url";
import { redactText } from "./redact";

/**
 * tools/list as Bastion reads it: lenient, because real servers ship tools whose input schema
 * lacks `"type": "object"` (server-filesystem 2025.8.21 sends only `$schema`), and the SDK's strict
 * schema would refuse the whole list.
 */
const LenientToolListSchema = z
  .object({
    tools: z.array(z.record(z.string(), z.unknown())),
    nextCursor: z.string().optional(),
  })
  .passthrough();

/** A direct HTTP server as the pool reaches it. */
export interface DirectHttpTarget {
  transport: DirectHttpTransport;
  url: string;
  auth: DirectAuth;
  /** The key header (key auth); absent means Authorization: Bearer. */
  header?: string;
  /** Names of the headers sent on every request; their values come from the vault. */
  headers?: string[];
  /** Whether the person's address is on this computer. */
  local: boolean;
}

/** A local command the pool runs (stdio), lazily: only when a list or call needs it. */
export interface DirectStdioTarget {
  transport: "stdio";
  command: string;
  args: string[];
  /** Names of the environment values it gets from the env secret. */
  envNames: string[];
  /** The name the command goes by in reasons (its package, or the program). */
  label: string;
  /**
   * Plain (non-secret) environment values another program declares for the command it links;
   * never from the vault.
   */
  env?: Record<string, string>;
  /**
   * The folder the command runs in (a project's or a plugin's folder another program runs it
   * in). Left out: the home folder.
   */
  cwd?: string;
}

export type DirectPoolTarget = DirectHttpTarget | DirectStdioTarget;

export interface DirectToolList {
  tools: OriginTool[];
  /** The transport that answered (an SSE fallback when Streamable HTTP is not offered). */
  transport: DirectReference["transport"];
  /** The server's own title or name, when it gives one. */
  serverName: string | null;
}

export interface DirectClientPoolOptions {
  /** The saved access of a connection; null when none is saved. */
  secretFor: (id: string) => Promise<DirectSecret | null>;
  /** The underlying fetch (Electron's net.fetch in the app, global fetch in tests). */
  fetch?: FetchFn;
  requestTimeoutMs?: number;
  version?: string;
  /**
   * Keeps a renewed sign-in (a rotated refresh token) for a saved connection. `previous` is the
   * sign-in that was renewed: the store replaces only that one, never an access saved meanwhile
   * (a reconnect).
   */
  saveSecret?: (id: string, secret: DirectSecret, previous: DirectSecret) => Promise<void>;
  now?: () => number;
  /** The PATH a local command is looked up in (see commandSearchPath). */
  searchPath?: () => string;
  /** The person's home folder: where a local command runs, and what a leading ~/ means. */
  home?: () => string;
  /** The process environment the base variables come from (tests). */
  env?: () => NodeJS.ProcessEnv;
}

/**
 * Variables every local command gets besides PATH. None is a secret: they let a command that
 * signs in by itself (mcp-remote, a company CLI) find its own sign-in cache under the home folder.
 */
export const BASE_ENV_NAMES = ["USER", "LOGNAME", "TMPDIR", "LANG"] as const;

/** The access one client sends; a renewed sign-in replaces it in place. */
interface Access {
  secret: DirectSecret | null;
  /** Header values sent on every request (auth "headers", or the gate of a sign-in). */
  headers: Record<string, string> | null;
  /** Whether a renewal is kept in the vault (a saved connection, not an add flow). */
  persist: boolean;
  /** Told of each renewal (an add flow keeps its pending sign-in current). */
  onRenewed?: (secret: OAuthSecret) => void;
}

interface PooledClient {
  client: Client;
  /** Set once the transport closed: the next request reconnects first. */
  closed: boolean;
  target: DirectPoolTarget;
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** How much of a command's stderr is kept, to explain why it stopped. */
const STDERR_TAIL = 2_000;
const MAX_TOOL_PAGES = 20;

/** Raised by the pool once the app is closing: nothing connects or runs a command any more. */
export class DirectPoolStoppedError extends Error {
  constructor() {
    super("Bastion is closing; the server was not contacted.");
    this.name = "DirectPoolStoppedError";
  }
}

/**
 * One MCP client per direct connection, connected on first use. Keys are added to each request by
 * the pool's fetch, so the SDK transports never hold them; a server's 401/403 becomes
 * DirectAuthError. A client whose transport dropped reconnects once before its next request.
 */
export class DirectClientPool {
  readonly #options: DirectClientPoolOptions;
  readonly #clients = new Map<string, Promise<PooledClient>>();
  /** One sign-in renewal at a time per connection: concurrent requests wait for it. */
  readonly #refreshes = new Map<string, Promise<OAuthSecret>>();
  /** Bumped by close: a renewal started before it neither serves nor saves anything after. */
  readonly #generations = new Map<string, number>();
  /** Set by stop() (app quit) until reopen(): no client connects and no command starts. */
  #stopped = false;
  /**
   * Connects still reading their access (vault, headers): nothing is open yet, and once read they
   * start nothing if closed meanwhile, so closing does not wait for them (a hung vault).
   */
  readonly #phases = new WeakMap<Promise<PooledClient>, { preparing: boolean }>();

  constructor(options: DirectClientPoolOptions) {
    this.#options = options;
  }

  /**
   * App quit: from now on listTools and callTool reject without connecting or starting a command,
   * so a request that was waiting on something else cannot open a client after closeAll.
   */
  stop(): void {
    this.#stopped = true;
  }

  /** Starting again in place (after stop) lets clients connect again. */
  reopen(): void {
    this.#stopped = false;
  }

  /**
   * Lists a server's tools. With `secret`, uses it instead of the saved one (the add flow, before
   * anything is saved). With `detect`, falls back to SSE when Streamable HTTP is not offered.
   */
  async listTools(
    id: string,
    target: DirectPoolTarget,
    options: {
      secret?: DirectSecret | null;
      detect?: boolean;
      /** Told when the given sign-in is renewed while listing (the add flow keeps it). */
      onRenewed?: (secret: OAuthSecret) => void;
      /** Header values to use instead of the saved ones (the add flow). */
      headers?: Record<string, string> | null;
    } = {},
  ): Promise<DirectToolList> {
    const pooled = await this.#client(
      id,
      target,
      options.secret,
      options.detect === true,
      options.onRenewed,
      options.headers,
    );
    const tools: OriginTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const response = await pooled.client.request(
        { method: "tools/list", params: cursor ? { cursor } : {} },
        LenientToolListSchema,
        { timeout: this.#timeout },
      );
      for (const tool of response.tools) tools.push(readTool(tool));
      cursor = response.nextCursor;
      if (!cursor) break;
    }
    const info = pooled.client.getServerVersion();
    const serverName =
      (typeof info?.title === "string" && info.title.trim()) ||
      (typeof info?.name === "string" && info.name.trim()) ||
      null;
    return { tools, transport: pooled.target.transport, serverName };
  }

  async callTool(
    id: string,
    target: DirectPoolTarget,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<McpCallResult> {
    const pooled = await this.#client(id, target, undefined, false);
    const result: unknown = await pooled.client.callTool(
      { name: tool, arguments: args },
      undefined,
      {
        timeout: this.#timeout,
      },
    );
    return readCallResult(result);
  }

  /** Closes and forgets a connection's client (remove, a new access, a cancelled flow). */
  async close(id: string): Promise<void> {
    const pending = this.#clients.get(id);
    this.#clients.delete(id);
    // A renewal still running belongs to the closed client: it must not reach the next one.
    this.#refreshes.delete(id);
    this.#generations.set(id, this.#generation(id) + 1);
    if (!pending) return;
    if (this.#phases.get(pending)?.preparing) {
      void pending.then((pooled) => pooled.client.close()).catch(() => undefined);
      return;
    }
    try {
      const pooled = await pending;
      await pooled.client.close();
    } catch {
      // A client that never connected has nothing to close.
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.#clients.keys()].map((id) => this.close(id)));
  }

  #generation(id: string): number {
    return this.#generations.get(id) ?? 0;
  }

  get #timeout(): number {
    return this.#options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async #client(
    id: string,
    target: DirectPoolTarget,
    secret: DirectSecret | null | undefined,
    detect: boolean,
    onRenewed?: (secret: OAuthSecret) => void,
    headers?: Record<string, string> | null,
  ): Promise<PooledClient> {
    if (this.#stopped) throw new DirectPoolStoppedError();
    const existing = this.#clients.get(id);
    if (existing) {
      const pooled = await existing.catch(() => null);
      // A client whose transport dropped is replaced: one reconnect before the next request.
      if (pooled && !pooled.closed && sameTarget(pooled.target, target) && secret === undefined) {
        return pooled;
      }
      await this.close(id);
    }
    const phase = { preparing: true };
    const connecting = this.#connect(id, target, secret, detect, phase, onRenewed, headers);
    this.#phases.set(connecting, phase);
    this.#clients.set(id, connecting);
    connecting.catch(() => {
      if (this.#clients.get(id) === connecting) this.#clients.delete(id);
    });
    return connecting;
  }

  async #connect(
    id: string,
    target: DirectPoolTarget,
    explicit: DirectSecret | null | undefined,
    detect: boolean,
    phase: { preparing: boolean },
    onRenewed?: (secret: OAuthSecret) => void,
    explicitHeaders?: Record<string, string> | null,
  ): Promise<PooledClient> {
    const generation = this.#generation(id);
    /** Closed or stopped while the access was read: nothing connects or starts. */
    const proceed = () => {
      if (this.#stopped) throw new DirectPoolStoppedError();
      if (this.#generation(id) !== generation) {
        throw new Error("The connection was closed before it connected.");
      }
    };
    const secret = explicit !== undefined ? explicit : await this.#options.secretFor(id);
    // A saved connection without its access here (a restored profile): the person connects again.
    const needsSecret =
      target.transport === "stdio"
        ? target.envNames.length > 0
        : target.auth !== "open" && target.auth !== "headers";
    if (explicit === undefined && secret === null && needsSecret) {
      throw new DirectMissingSecretError();
    }
    if (target.transport === "stdio") {
      proceed();
      phase.preparing = false;
      return this.#spawn(target, secret);
    }
    const headers = await this.#headers(id, target, explicit, explicitHeaders);
    proceed();
    phase.preparing = false;
    if (target.auth === "key" && secret?.kind !== "key") {
      throw new DirectAuthError("No access key is saved for this server.");
    }
    if (target.auth === "oauth" && secret?.kind !== "oauth") {
      throw new DirectAuthError("No sign-in is saved for this server.");
    }
    const fetchFn = this.#authorizedFetch(id, target, {
      secret,
      headers,
      persist: explicit === undefined,
      ...(onRenewed ? { onRenewed } : {}),
    });
    const attempt = async (transportKind: DirectHttpTransport): Promise<PooledClient> => {
      const url = new URL(target.url);
      const transport: Transport =
        transportKind === "sse"
          ? new SSEClientTransport(url, { fetch: fetchFn })
          : new StreamableHTTPClientTransport(url, { fetch: fetchFn });
      const client = new Client(
        { name: "Bastion", version: this.#options.version ?? "0.0.0" },
        { capabilities: {} },
      );
      const pooled: PooledClient = {
        client,
        closed: false,
        target: { ...target, transport: transportKind },
      };
      client.onclose = () => {
        pooled.closed = true;
      };
      try {
        await client.connect(transport, { timeout: this.#timeout });
      } catch (error) {
        await client.close().catch(() => undefined);
        throw error;
      }
      if (!client.getServerCapabilities()?.tools) {
        await client.close().catch(() => undefined);
        throw new DirectIncompatibleError("The server does not offer MCP tools.");
      }
      return pooled;
    };
    try {
      return await attempt(target.transport);
    } catch (error) {
      const status = httpStatus(error);
      if (detect && target.transport === "streamable-http" && (status === 404 || status === 405)) {
        return attempt("sse");
      }
      throw error;
    }
  }

  /**
   * Runs a local command and connects to it over stdio. Only the command's declared environment
   * values (from the vault) and a safe base environment reach it, with a PATH that includes the
   * usual install folders. A command that cannot start or stops before answering becomes a
   * DirectProcessError with a redacted tail of its stderr.
   */
  async #spawn(target: DirectStdioTarget, secret: DirectSecret | null): Promise<PooledClient> {
    const values = secret?.kind === "env" ? secret.values : {};
    const missing = target.envNames.filter((name) => !values[name]);
    if (missing.length) {
      throw new DirectAuthError(`No value is saved for ${missing.join(", ")}.`);
    }
    // No shell: Bastion fills in declared $NAME references and a leading ~/ itself, and runs the
    // command from the person's home folder, as a terminal would.
    const home = (this.#options.home ?? homedir)();
    const processEnv = (this.#options.env ?? (() => process.env))();
    const env: Record<string, string> = {};
    for (const name of BASE_ENV_NAMES) {
      const value = processEnv[name];
      if (typeof value === "string" && value) env[name] = value;
    }
    // A value the origin declares (LANG=…) wins over the base one; reserved names never reach
    // here (USER, LOGNAME, TMPDIR, HOME, PATH are refused when the entry is read).
    Object.assign(env, target.env ?? {});
    env.HOME = home;
    env.PATH = (this.#options.searchPath ?? commandSearchPath)();
    for (const name of target.envNames) env[name] = values[name] as string;
    const scrub = target.envNames.map((name) => values[name] as string);
    const transport = new StdioClientTransport({
      command: expandHome(target.command, home),
      args: expandArgs(target.args, values, home),
      env,
      cwd: target.cwd ? expandHome(target.cwd, home) : home,
      stderr: "pipe",
    });
    let tail = "";
    // Read stderr all along, so a chatty command never blocks on a full pipe.
    transport.stderr?.on("data", (chunk: Buffer | string) => {
      tail = (tail + chunk.toString()).slice(-STDERR_TAIL);
    });
    const client = new Client(
      { name: "Bastion", version: this.#options.version ?? "0.0.0" },
      { capabilities: {} },
    );
    const pooled: PooledClient = { client, closed: false, target };
    client.onclose = () => {
      pooled.closed = true;
    };
    try {
      await client.connect(transport, { timeout: this.#timeout });
    } catch (error) {
      await client.close().catch(() => undefined);
      // Let the last stderr chunks arrive before explaining.
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw processError(error, target, scrubText(tail, scrub), scrub);
    }
    if (!client.getServerCapabilities()?.tools) {
      await client.close().catch(() => undefined);
      throw new DirectIncompatibleError("The command's server does not offer MCP tools.");
    }
    return pooled;
  }

  /**
   * The header values a target sends: the add flow's (explicit), else the saved ones. A target
   * whose saved values are not on this computer (a restored profile) needs to connect again.
   */
  async #headers(
    id: string,
    target: DirectHttpTarget,
    explicit: DirectSecret | null | undefined,
    explicitHeaders: Record<string, string> | null | undefined,
  ): Promise<Record<string, string> | null> {
    const names = target.headers ?? [];
    if (!names.length) return null;
    let values: Record<string, string> | null = null;
    if (explicitHeaders !== undefined || explicit !== undefined) {
      values = explicitHeaders ?? null;
    } else {
      const saved = await this.#options.secretFor(headersSecretId(id));
      if (!saved) throw new DirectMissingSecretError();
      values = saved.kind === "headers" ? saved.values : null;
    }
    const missing = names.filter((name) => typeof values?.[name] !== "string");
    if (missing.length) {
      throw new DirectAuthError(`No value is saved for the header ${missing.join(", ")}.`);
    }
    return values;
  }

  /**
   * fetch for one target: guarded redirects, and the key or sign-in token on every request to the
   * server. A sign-in is renewed shortly before it expires, and once on a 401 before the request
   * is retried once. The SDK transports get no auth provider, so a 401/403 that remains surfaces
   * as an error (needs-connect).
   */
  #authorizedFetch(id: string, target: DirectHttpTarget, access: Access): FetchFn {
    const guarded = guardedFetch({ allowLocal: target.local, fetch: this.#options.fetch });
    // An address with a key in its path is itself a credential.
    const secretPath = maskSecretPath(target.url).secrets.length > 0;
    const send = (
      input: string | URL,
      init: RequestInit | undefined,
      secret: DirectSecret | null,
    ) => {
      const headers = new Headers(init?.headers);
      // The person's headers first; with a sign-in, its token is the Authorization that counts.
      for (const name of target.headers ?? []) {
        const value = access.headers?.[name];
        if (value === undefined) continue;
        if (target.auth === "oauth" && name.toLowerCase() === "authorization") continue;
        headers.set(name, value);
      }
      if (target.auth === "key" && secret?.kind === "key") headers.set(secret.header, secret.value);
      if (target.auth === "oauth" && secret?.kind === "oauth") {
        headers.set("Authorization", `Bearer ${accessToken(secret)}`);
      }
      // Defence in depth: a credential never travels unencrypted to another computer.
      const credentialed =
        (target.headers?.length ?? 0) > 0 ||
        target.auth === "key" ||
        target.auth === "oauth" ||
        secretPath;
      if (credentialed && isInsecureUrl(String(input instanceof URL ? input.href : input))) {
        throw new DirectTargetError(INSECURE_SECRET_BLOCKED);
      }
      return guarded(input, { ...init, headers });
    };
    // A 403 insufficient_scope names the permission the server wants: retrying cannot help.
    const checkScope = async (response: Response): Promise<Response> => {
      const scope = insufficientScope(response);
      if (scope === undefined) return response;
      await response.body?.cancel().catch(() => undefined);
      throw new DirectScopeError(new URL(target.url).host, scope, target.auth === "oauth");
    };
    return async (input, init) => {
      if (target.auth !== "oauth") return checkScope(await send(input, init, access.secret));
      const secret = await this.#fresh(id, target, access, null);
      const response = await send(input, init, secret);
      if (response.status !== 401) return checkScope(response);
      await response.body?.cancel().catch(() => undefined);
      return checkScope(
        await send(input, init, await this.#fresh(id, target, access, accessToken(secret))),
      );
    };
  }

  /**
   * The sign-in to send: renewed when it is about to expire, or when `stale` (the token a server
   * just refused) is still the current one. Concurrent requests share a single renewal.
   */
  async #fresh(
    id: string,
    target: DirectHttpTarget,
    access: Access,
    stale: string | null,
  ): Promise<OAuthSecret> {
    const pending = this.#refreshes.get(id);
    if (pending) return pending;
    const secret = access.secret;
    if (secret?.kind !== "oauth") throw new DirectAuthError("No sign-in is saved for this server.");
    const now = this.#options.now ?? Date.now;
    const due = stale !== null ? accessToken(secret) === stale : expiresSoon(secret, now());
    if (!due) return secret;
    const generation = this.#generation(id);
    const refreshing = (async () => {
      const next = await refreshOAuthSecret(secret, {
        fetch: this.#options.fetch,
        local: target.local,
        now,
        // The gate's headers reach the token endpoint only on the server's own origin.
        gate: gateFor(target.url, access.headers),
      });
      // Closed meanwhile (removed, or a reconnect saved a new access): the request in flight may
      // finish with it, but it is neither kept nor reported.
      if (this.#generation(id) !== generation) return next;
      access.secret = next;
      access.onRenewed?.(next);
      if (access.persist) {
        // A renewal that cannot be kept still serves this session; the next start reconnects.
        await this.#options.saveSecret?.(id, next, secret).catch(() => undefined);
      }
      return next;
    })();
    this.#refreshes.set(id, refreshing);
    try {
      return await refreshing;
    } finally {
      if (this.#refreshes.get(id) === refreshing) this.#refreshes.delete(id);
    }
  }
}

function sameTarget(a: DirectPoolTarget, b: DirectPoolTarget): boolean {
  if (a.transport === "stdio" || b.transport === "stdio") {
    return (
      a.transport === "stdio" &&
      b.transport === "stdio" &&
      a.command === b.command &&
      a.args.join("\u0000") === b.args.join("\u0000") &&
      a.envNames.join("\u0000") === b.envNames.join("\u0000") &&
      JSON.stringify(a.env ?? {}) === JSON.stringify(b.env ?? {}) &&
      (a.cwd ?? "") === (b.cwd ?? "")
    );
  }
  return (
    a.url === b.url &&
    a.transport === b.transport &&
    a.auth === b.auth &&
    a.header === b.header &&
    (a.headers ?? []).join("\u0000") === (b.headers ?? []).join("\u0000")
  );
}

/** Why a local command did not connect, for the person; never quotes a secret value. */
function processError(
  error: unknown,
  target: DirectStdioTarget,
  tail: string,
  scrub: readonly string[],
): Error {
  const code = isRecord(error) && typeof error.code === "string" ? error.code : null;
  const output = tail.replace(/\s+/g, " ").trim().slice(-300);
  const last = output ? ` Its last output: "${output}"` : "";
  if (code === "ENOENT") {
    return new DirectProcessError(
      `Bastion could not find "${target.command}" on this computer. Install it, or enter the program's full path.`,
    );
  }
  if (code === "EACCES") {
    return new DirectProcessError(`Bastion is not allowed to run "${target.command}".`);
  }
  if (error instanceof McpError && error.code === ErrorCode.ConnectionClosed) {
    return new DirectProcessError(`${target.label} stopped before it answered.${last}`);
  }
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
    return new DirectProcessError(`${target.label} did not answer in time.${last}`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new DirectProcessError(
    `${target.label} could not start: ${scrubText(message, scrub).slice(0, 200)}.${last}`,
  );
}

/** The writes/readOnly flags come from MCP annotations, as for Codex servers. */
export function readTool(tool: unknown): OriginTool {
  const record = isRecord(tool) ? tool : {};
  const name = typeof record.name === "string" ? record.name : "";
  const annotations = getRecord(record, "annotations");
  const writes = annotations?.destructiveHint === true || annotations?.readOnlyHint === false;
  const description =
    typeof record.description === "string"
      ? record.description
      : typeof record.title === "string"
        ? record.title
        : "";
  return {
    name,
    description: redactText(description),
    ...(writes ? { writes: true } : {}),
    ...(!writes && annotations?.readOnlyHint === true ? { readOnly: true } : {}),
    ...(record.inputSchema !== undefined && record.inputSchema !== null
      ? { inputSchema: record.inputSchema }
      : {}),
  };
}

function readCallResult(value: unknown): McpCallResult {
  if (!isRecord(value)) return { content: [] };
  // Servers on the 2024-10-07 protocol answer with toolResult instead of content.
  if (!Array.isArray(value.content) && "toolResult" in value) {
    return { content: [{ type: "text", text: JSON.stringify(value.toolResult) }] };
  }
  return {
    content: Array.isArray(value.content) ? value.content : [],
    ...(value.structuredContent !== undefined && value.structuredContent !== null
      ? { structuredContent: value.structuredContent }
      : {}),
    ...(value.isError === true ? { isError: true } : {}),
  };
}
