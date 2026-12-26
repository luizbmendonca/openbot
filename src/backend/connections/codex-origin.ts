import type {
  ConnectionAppScope,
  ConnectionFailure,
  ConnectionState,
  ConnectionTool,
} from "../../shared/ipc";
import type { AgentClient } from "../agent-client";
import { AppServerError } from "../app-server-client";
import { getArray, getRecord, getString, isRecord, type ThreadResponse } from "../protocol";
import { redactError, redactSecrets, redactText } from "./redact";

/** A tool as the origin lists it. `inputSchema` is the raw schema; mask it before showing it. */
export interface OriginTool extends Omit<ConnectionTool, "inputSchema"> {
  /** The app this tool belongs to when the server bundles several apps (Codex Apps). */
  app?: ConnectionAppScope;
  inputSchema?: unknown;
  /** The tool's MCP annotations say it only reads (readOnlyHint true). */
  readOnly?: boolean;
}

/** A server as the Codex App Server lists it, reduced to what Bastion needs. */
export interface OriginServer {
  name: string;
  title: string | null;
  /** The Codex plugin that provides the server (Codex 0.150+ reports it), if any. */
  pluginId: string | null;
  tools: OriginTool[];
  /**
   * Whether the server bundles apps (it is `codex_apps`, or its tools carry connector metadata):
   * a connection to it must then be scoped to one app, even when it holds a single app.
   */
  bundlesApps?: boolean;
  /** The apps the server's tools belong to (only a bundle server groups its tools into apps). */
  apps: Array<ConnectionAppScope & { tools: number }>;
  /** Tools whose MCP annotations say they write (readOnlyHint false) or destroy (destructiveHint). */
  unsafeTools: string[];
  needsSignIn: boolean;
  toolsError: string | null;
}

export interface McpCallResult {
  content: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
}

export interface ConnectionOutcome {
  state: Exclude<ConnectionState, "testing">;
  failure: ConnectionFailure | null;
  reason: string | null;
}

/** Raised when the Codex origin itself cannot be reached for a connection request. */
export class OriginUnavailableError extends Error {
  constructor(
    message: string,
    readonly outcome: ConnectionOutcome,
  ) {
    super(message);
    this.name = "OriginUnavailableError";
  }
}

/**
 * A tool call that failed before mcpServer/tool/call was sent (Codex not reachable, the bridge
 * thread did not start): the tool cannot have run. Keeps the cause's message for classification.
 */
export class OriginCallNotSentError extends Error {
  /** The cause's JSON-RPC code when it was an AppServerError (e.g. -32601 from thread/start). */
  readonly code: number | undefined;

  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "OriginCallNotSentError";
    this.code = cause instanceof AppServerError ? cause.code : undefined;
  }
}

/** The JSON-RPC code of an origin failure, also when it was wrapped before the call was sent. */
function rpcCode(error: unknown): number | undefined {
  if (error instanceof AppServerError) return error.code;
  if (error instanceof OriginCallNotSentError) {
    return error.code ?? (error.cause instanceof AppServerError ? error.cause.code : undefined);
  }
  return undefined;
}

export type CodexClientResolver = () => Promise<AgentClient>;

/**
 * Reaches MCP servers that Codex already configures and authenticates. Calls go through
 * `mcpServer/tool/call` on a host-owned ephemeral bridge thread, never on an agent's thread, so
 * Codex keeps owning sign-in and token renewal and Bastion never touches credentials.
 */
export class CodexOriginBridge {
  readonly #resolveClient: CodexClientResolver;
  readonly #cwd: string;
  #bridge: { client: AgentClient; threadId: Promise<string>; resolvedId: string | null } | null =
    null;
  readonly #elicitations = new Set<string>();

  constructor(resolveClient: CodexClientResolver, cwd: string) {
    this.#resolveClient = resolveClient;
    this.#cwd = cwd;
  }

  /** Forgets the bridge thread, for example after the Codex process exits. */
  reset(): void {
    this.#bridge = null;
  }

  /** Whether a thread id is this bridge's host-owned thread. */
  isBridgeThread(threadId: string | null): boolean {
    return threadId !== null && this.#bridge?.resolvedId === threadId;
  }

  /**
   * Records that a server asked for interaction (an MCP elicitation) during a bridge call. Bastion
   * cannot answer it, so the call needs the user to act at the origin.
   */
  noteElicitation(server: string): void {
    this.#elicitations.add(server);
  }

  /** Returns and clears whether the server asked for interaction since the last check. */
  takeElicitation(server: string): boolean {
    return this.#elicitations.delete(server);
  }

  async listServers(): Promise<OriginServer[]> {
    const client = await this.#resolveClient();
    const servers: OriginServer[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 50; page += 1) {
      const response: unknown = await client.request("mcpServerStatus/list", {
        detail: "toolsAndAuthOnly",
        ...(cursor ? { cursor } : {}),
      });
      for (const entry of getArray(response, "data")) {
        const server = readServer(entry);
        if (server) servers.push(server);
      }
      cursor = getString(response, "nextCursor");
      if (!cursor) break;
    }
    return servers;
  }

  /**
   * Names of the MCP servers declared in the user's Codex configuration (config.toml and project
   * layers). Servers that come from plugins or Codex Apps are not declared there. Returns null
   * when this Codex cannot report its configuration. Only the names leave this method: the
   * entries themselves can hold credentials.
   */
  async declaredServers(cwd: string): Promise<string[] | null> {
    const client = await this.#resolveClient();
    try {
      // Short timeout: an unanswered config/read must not hold up opening the assistant.
      const response: unknown = await client.request("config/read", { cwd }, 10_000);
      const servers = getRecord(getRecord(response, "config"), "mcp_servers");
      return servers ? Object.keys(servers) : null;
    } catch {
      return null;
    }
  }

  /**
   * The address each declared HTTP server has in the user's Codex configuration (config/read),
   * by server name. Only `url` leaves this method: headers, tokens and environment stay behind.
   * Empty when this Codex cannot report its configuration.
   */
  async declaredServerUrls(cwd: string): Promise<Map<string, string>> {
    const urls = new Map<string, string>();
    try {
      const client = await this.#resolveClient();
      const response: unknown = await client.request("config/read", { cwd }, 10_000);
      const servers = getRecord(getRecord(response, "config"), "mcp_servers") ?? {};
      for (const [name, entry] of Object.entries(servers)) {
        const url = getString(entry, "url")?.trim();
        if (url && /^https?:\/\//i.test(url)) urls.set(name, url);
      }
    } catch {
      // No addresses: entries only offer signing in at Codex.
    }
    return urls;
  }

  /** Servers that still expose tools on a thread (thread-scoped mcpServerStatus/list). */
  async enabledServersOnThread(threadId: string): Promise<string[]> {
    const client = await this.#resolveClient();
    const response: unknown = await client.request("mcpServerStatus/list", {
      detail: "toolsAndAuthOnly",
      threadId,
    });
    return serversExposingTools(response);
  }

  /**
   * Every MCP server Codex lists for a thread, and what it says each is doing: `disabled` for one
   * that is off, in lower case and without separators; null when it does not say (before Codex
   * 0.150.0). For who must know that all are off: every page is read, and an answer that is not a
   * list, a list that does not end and `timeoutMs` without the whole of it reject. A server that
   * is on and slow to start holds the answer.
   */
  async serversOnThread(
    threadId: string,
    timeoutMs: number,
  ): Promise<{ name: string; runtimeStatus: string | null }[]> {
    const end = performance.now() + timeoutMs;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Codex did not list its MCP servers in time.")),
        timeoutMs,
      );
    });
    const read = async () => {
      const client = await this.#resolveClient();
      const servers: { name: string; runtimeStatus: string | null }[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 50; page += 1) {
        const response: unknown = await client.request(
          "mcpServerStatus/list",
          { detail: "toolsAndAuthOnly", threadId, ...(cursor ? { cursor } : {}) },
          Math.max(1, Math.ceil(end - performance.now())),
        );
        if (!isRecord(response) || !Array.isArray(response.data)) break;
        for (const entry of response.data) {
          servers.push({
            name: getString(entry, "name") ?? "",
            runtimeStatus: normalizeEnum(getString(entry, "runtimeStatus")),
          });
        }
        cursor = getString(response, "nextCursor");
        if (!cursor) return servers;
      }
      throw new Error("Codex did not list all its MCP servers.");
    };
    try {
      return await Promise.race([read(), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async callTool(server: string, tool: string, args: unknown): Promise<McpCallResult> {
    const client = await notSent(this.#resolveClient());
    const call = async (threadId: string) =>
      readCallResult(
        await client.request("mcpServer/tool/call", {
          threadId,
          server,
          tool,
          arguments: isRecord(args) ? args : {},
        }),
      );
    try {
      return await call(await notSent(this.#bridgeThread(client)));
    } catch (error) {
      // A thread Codex no longer knows answered the call itself: nothing ran.
      if (!isMissingThreadError(error)) throw error;
      this.reset();
      return call(await notSent(this.#bridgeThread(client)));
    }
  }

  #bridgeThread(client: AgentClient): Promise<string> {
    if (this.#bridge?.client === client) return this.#bridge.threadId;
    const threadId = client
      .request<ThreadResponse>("thread/start", {
        cwd: this.#cwd,
        approvalPolicy: "never",
        sandbox: "read-only",
        ephemeral: true,
        serviceName: "openbot",
        dynamicTools: [],
      })
      .then((response) => {
        bridge.resolvedId = response.thread.id;
        return response.thread.id;
      });
    const bridge: { client: AgentClient; threadId: Promise<string>; resolvedId: string | null } = {
      client,
      threadId,
      resolvedId: null,
    };
    this.#bridge = bridge;
    threadId.catch(() => {
      if (this.#bridge === bridge) this.#bridge = null;
    });
    return threadId;
  }
}

/** Marks a failure before the tool call was sent (see OriginCallNotSentError). */
async function notSent<T>(step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch (error) {
    if (error instanceof OriginUnavailableError || error instanceof OriginCallNotSentError) {
      throw error;
    }
    throw new OriginCallNotSentError(error);
  }
}

function readServer(value: unknown): OriginServer | null {
  const name = getString(value, "name");
  if (!name) return null;
  const rawTools = Object.entries(getRecord(value, "tools") ?? {});
  // Only a bundle server (codex_apps, or tools carrying connector metadata) groups tools into
  // apps; an ordinary server's dotted tool names (repo.list) are just names.
  const bundle =
    name === CODEX_APPS_SERVER ||
    rawTools.some(([, tool]) => hasConnectorMeta(getRecord(tool, "_meta")));
  const tools: OriginTool[] = rawTools.map(([key, tool]) => {
    const annotations = getRecord(tool, "annotations");
    const writes = annotations?.readOnlyHint === false || annotations?.destructiveHint === true;
    const toolName = getString(tool, "name") ?? key;
    const app = toolApp(toolName, getRecord(tool, "_meta"), bundle);
    const inputSchema = isRecord(tool) ? tool.inputSchema : undefined;
    return {
      name: toolName,
      description: redactText(getString(tool, "description") ?? getString(tool, "title") ?? ""),
      ...(writes ? { writes: true } : {}),
      ...(!writes && annotations?.readOnlyHint === true ? { readOnly: true } : {}),
      ...(app ? { app } : {}),
      ...(inputSchema !== undefined && inputSchema !== null ? { inputSchema } : {}),
    };
  });
  const unsafeTools = tools.filter((tool) => tool.writes).map((tool) => tool.name);
  const authStatus = normalizeEnum(getString(value, "authStatus"));
  const runtimeStatus = normalizeEnum(getString(value, "runtimeStatus"));
  const toolsError = getString(value, "toolsError");
  return {
    name,
    title:
      getString(getRecord(value, "serverInfo"), "title") ??
      getString(getRecord(value, "serverInfo"), "name"),
    pluginId: getString(value, "pluginId"),
    tools,
    bundlesApps: bundle,
    apps: serverApps(tools),
    unsafeTools,
    needsSignIn: authStatus === "notloggedin" || runtimeStatus === "authenticationrequired",
    toolsError: toolsError ? redactText(toolsError) : null,
  };
}

/**
 * The app a tool belongs to. Codex Apps (`codex_apps`) keeps each tool's connector in `_meta`
 * (connector_id, connector_name, connector_display_name; Codex strips them from other servers).
 * In a bundle server without connector metadata, a dotted tool name (`google_drive.search`)
 * names its app; an ordinary server's dotted names are not apps.
 */
export function toolApp(
  toolName: string,
  meta: Record<string, unknown> | null,
  dottedFallback = false,
): ConnectionAppScope | null {
  const connectorId = typeof meta?.connector_id === "string" ? meta.connector_id.trim() : "";
  if (connectorId) {
    const label = [meta?.connector_display_name, meta?.connector_name].find(
      (candidate): candidate is string => typeof candidate === "string" && !!candidate.trim(),
    );
    return { id: connectorId, name: (label ?? connectorId).trim() };
  }
  const dot = dottedFallback ? toolName.indexOf(".") : -1;
  if (dot > 0 && dot < toolName.length - 1) {
    const prefix = toolName.slice(0, dot);
    return { id: prefix, name: prefix };
  }
  return null;
}

function serverApps(tools: readonly OriginTool[]): OriginServer["apps"] {
  const apps = new Map<string, ConnectionAppScope & { tools: number }>();
  for (const tool of tools) {
    if (!tool.app) continue;
    const app = apps.get(tool.app.id) ?? { ...tool.app, tools: 0 };
    app.tools += 1;
    apps.set(tool.app.id, app);
  }
  return [...apps.values()];
}

export const CODEX_APPS_SERVER = "codex_apps";

/**
 * MCP servers that belong to Codex itself and run code or control the computer (a JavaScript
 * REPL, computer use, browser use, the Codex app's own controls). They are Codex's runtime, not
 * apps the user linked, so Bastion never lists or offers them as connections. Matched on the
 * server name and on the plugin that provides it (`computer-use@openai-bundled` provides
 * `cua_repl`), case-insensitive, with `-` and `_` treated alike. An explicit list: a name-pattern
 * guess could hide a user's own server.
 */
export const CODEX_INTERNAL_SERVERS: readonly string[] = [
  "codex_app",
  "node_repl",
  "js_repl",
  "cua_repl",
  "computer_use",
  "browser_use",
];

function internalKey(value: string): string {
  return value.trim().toLowerCase().replace(/-/g, "_");
}

const INTERNAL_KEYS = new Set(CODEX_INTERNAL_SERVERS.map(internalKey));

/** Whether a server is part of Codex's own runtime (see CODEX_INTERNAL_SERVERS). */
export function isCodexInternalServer(server: Pick<OriginServer, "name" | "pluginId">): boolean {
  if (INTERNAL_KEYS.has(internalKey(server.name))) return true;
  const plugin = server.pluginId?.split("@")[0] ?? "";
  return plugin !== "" && INTERNAL_KEYS.has(internalKey(plugin));
}

function hasConnectorMeta(meta: Record<string, unknown> | null): boolean {
  return typeof meta?.connector_id === "string" && !!meta.connector_id.trim();
}

/**
 * Whether a server bundles apps, so a connection must be scoped to one of them. This holds even
 * with a single app: apps the user connects later would otherwise join an unscoped connection.
 */
export function isAggregator(server: OriginServer): boolean {
  return (
    server.bundlesApps === true ||
    server.name === CODEX_APPS_SERVER ||
    server.tools.some((tool) => tool.app !== undefined)
  );
}

/** Finds a server's app by id or name (case-insensitive). */
export function findApp(server: OriginServer, query: string): ConnectionAppScope | null {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return null;
  const app = server.apps.find(
    (candidate) => candidate.id.toLowerCase() === wanted || candidate.name.toLowerCase() === wanted,
  );
  return app ? { id: app.id, name: app.name } : null;
}

/** The tools a connection may use: all of the server's, or only its app's when it is scoped. */
export function scopedTools(
  tools: readonly OriginTool[],
  app: ConnectionAppScope | null | undefined,
): OriginTool[] {
  return app ? tools.filter((tool) => tool.app?.id === app.id) : [...tools];
}

const SCHEMA_LIMIT = 2_000;

/**
 * A masked input schema small enough to show the model. A schema over the limit is reduced to
 * its property names, types and required list, which is what a caller needs to build arguments.
 */
export function compactSchema(
  schema: unknown,
  limit = SCHEMA_LIMIT,
): Record<string, unknown> | null {
  if (!isRecord(schema)) return null;
  const masked = redactSecrets(schema);
  if (JSON.stringify(masked).length <= limit) return masked;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const summary: Record<string, unknown> = {
    type: "object",
    properties: Object.fromEntries(
      Object.entries(properties).map(([key, property]) => [
        key,
        isRecord(property) && typeof property.type === "string" ? { type: property.type } : {},
      ]),
    ),
    ...(Array.isArray(schema.required) ? { required: schema.required } : {}),
    truncated: true,
  };
  const reduced = redactSecrets(summary);
  if (JSON.stringify(reduced).length <= limit) return reduced;
  return redactSecrets({
    type: "object",
    propertyNames: Object.keys(properties).slice(0, 100),
    ...(Array.isArray(schema.required) ? { required: schema.required } : {}),
    truncated: true,
  });
}

/** A ConnectionTool as stored and shown: masked, with a compact schema and no internal fields. */
export function toConnectionTool(tool: OriginTool): ConnectionTool {
  const inputSchema = compactSchema(tool.inputSchema);
  return {
    name: tool.name,
    description: tool.description,
    ...(tool.writes ? { writes: true } : {}),
    ...(!tool.writes && tool.readOnly === true ? { readOnly: true } : {}),
    ...(inputSchema ? { inputSchema } : {}),
  };
}

/**
 * Checks top-level arguments against a tool's input schema: required properties that are
 * missing (including those of allOf branches), keys the schema does not declare when it sets
 * additionalProperties to false, and anyOf/oneOf groups none of whose branches has all its
 * required properties (each unmet group is listed as its alternatives, for example
 * ["message_id", "thread_id"]).
 */
export function checkArguments(
  schema: unknown,
  args: Record<string, unknown>,
): { missing: string[]; unknown: string[]; expected: string[]; alternatives: string[][] } {
  if (!isRecord(schema)) return { missing: [], unknown: [], expected: [], alternatives: [] };
  const properties = isRecord(schema.properties) ? Object.keys(schema.properties) : [];
  // null counts as present: whether a required key may be null is the server's call.
  const present = (key: string) => args[key] !== undefined;
  const required = [schema, ...branches(schema.allOf)].flatMap(requiredKeys);
  const missing = [...new Set(required)].filter((key) => !present(key));
  // JSON Schema allows undeclared keys unless additionalProperties is false.
  const unknown =
    properties.length && schema.additionalProperties === false
      ? Object.keys(args).filter((key) => !properties.includes(key))
      : [];
  const alternatives: string[][] = [];
  for (const group of [schema.anyOf, schema.oneOf]) {
    const options = branches(group).map(requiredKeys);
    if (!options.length || options.some((keys) => keys.every(present))) continue;
    alternatives.push([...new Set(options.flat())]);
  }
  return { missing, unknown, expected: properties, alternatives };
}

/** Whether a tool needs any input: required properties, or an anyOf/oneOf group that does. */
export function requiresInput(schema: unknown): boolean {
  const check = checkArguments(schema, {});
  return check.missing.length > 0 || check.alternatives.length > 0;
}

function branches(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function requiredKeys(schema: Record<string, unknown>): string[] {
  return Array.isArray(schema.required)
    ? schema.required.filter((key): key is string => typeof key === "string")
    : [];
}

function readCallResult(value: unknown): McpCallResult {
  if (!isRecord(value)) throw new Error("Codex returned an invalid MCP tool result.");
  return {
    content: Array.isArray(value.content) ? value.content : [],
    ...(value.structuredContent !== undefined && value.structuredContent !== null
      ? { structuredContent: value.structuredContent }
      : {}),
    ...(value.isError === true ? { isError: true } : {}),
  };
}

/**
 * The servers of an mcpServerStatus/list page that still expose tools: at least one tool and a
 * runtime status other than disabled. An entry without a name that exposes tools is reported as
 * "(unnamed)", so a caller that must fail closed never misses it.
 */
export function serversExposingTools(response: unknown): string[] {
  return getArray(response, "data").flatMap((entry) => {
    const name = getString(entry, "name");
    const tools = Object.keys(getRecord(entry, "tools") ?? {}).length;
    const runtime = normalizeEnum(getString(entry, "runtimeStatus"));
    if (tools === 0 || runtime === "disabled") return [];
    return [name ?? "(unnamed)"];
  });
}

/** Runtime statuses of a server that has settled: with no tools, it exposes nothing. */
const SETTLED_RUNTIME = new Set(["ready", "running", "connected"]);

/**
 * The servers of an mcpServerStatus/list page that are not confirmed off, for a caller that must
 * fail closed: anything but disabled, or settled (ready) with no tools. A server still starting,
 * failed or with an unknown status may expose tools later, so it is reported too.
 */
export function serversNotConfirmedOff(response: unknown): NativeServerStatus[] {
  return getArray(response, "data").flatMap((entry) => {
    const name = getString(entry, "name");
    const tools = Object.keys(getRecord(entry, "tools") ?? {}).length;
    const status = getString(entry, "runtimeStatus");
    const runtime = normalizeEnum(status);
    if (runtime === "disabled") return [];
    if (tools === 0 && runtime !== null && SETTLED_RUNTIME.has(runtime)) return [];
    return [{ name: name ?? "(unnamed)", status, tools }];
  });
}

/** A Codex server as mcpServerStatus/list reported it: its name, runtime status and tool count. */
export interface NativeServerStatus {
  name: string;
  status: string | null;
  tools: number;
}

function normalizeEnum(value: string | null): string | null {
  return value ? value.replace(/[_-]/g, "").toLowerCase() : null;
}

function isMissingThreadError(error: unknown): boolean {
  return (
    error instanceof AppServerError &&
    /\bthread\b.*\b(not found|unknown|is archived|not loaded)\b|\bno (such )?thread\b/i.test(
      error.message,
    )
  );
}

const AUTH_PATTERN =
  /\bunauthori[sz]ed\b|\b40[13]\b|\bforbidden\b|\bnot logged in\b|\blog ?in\b|\bre-?auth|\boauth\b|\bauthenticat/i;

/** Maps a failed origin request to a connection state with a masked reason. */
export function classifyCallError(error: unknown, server: string): ConnectionOutcome {
  if (error instanceof OriginUnavailableError) return error.outcome;
  const message = redactError(error);
  const code = rpcCode(error);
  if (
    code === -32601 ||
    /unknown variant|method not found|unsupported method|not implemented/i.test(message)
  ) {
    return {
      state: "unavailable",
      failure: "incompatible",
      reason:
        "This Codex version does not support calling MCP tools for other apps (mcpServer/tool/call). Update Codex.",
    };
  }
  if (AUTH_PATTERN.test(message)) return needsSignIn(server);
  if (code === -32602 || isInvalidArguments(message)) {
    return invalidArguments(message);
  }
  if (/unknown (mcp )?server|server .*not found|no such server/i.test(message)) {
    return notFound(server);
  }
  return {
    state: "unavailable",
    failure: "transport",
    reason: `Codex could not reach ${server}: ${message}`,
  };
}

/** Maps a completed MCP tool call to a connection state. */
export function classifyCallResult(result: McpCallResult, server: string): ConnectionOutcome {
  if (result.isError) {
    const text = firstText(result) || "The tool reported an error.";
    if (AUTH_PATTERN.test(text)) return needsSignIn(server);
    if (isInvalidArguments(text)) return invalidArguments(text);
    return { state: "unavailable", failure: "tool-error", reason: redactText(text).slice(0, 300) };
  }
  if (result.content.length > 0 || result.structuredContent !== undefined) {
    return { state: "available", failure: null, reason: null };
  }
  return {
    state: "unavailable",
    failure: "tool-error",
    reason: "The test read returned no content.",
  };
}

// Codex 0.171 relays an MCP server's JSON-RPC -32602 as the request's own error code; 0.144.1
// wraps it as -32603 "Mcp error: -32602: …". Servers that answer with isError text usually say
// "invalid argument", "missing required parameter" and the like.
const INVALID_ARGUMENTS_PATTERN =
  /-32602|\binvalid[ _-]?(?:params|parameters?|arguments?|input)\b|\bmissing (?:required )?(?:argument|parameter|param|field|property)|\b(?:argument|parameter|field|property)s? (?:is |are )?(?:required|missing)\b|\brequired (?:argument|parameter|field|property)|\bunknown (?:argument|parameter|field|property)|\bunexpected (?:argument|parameter|field|property|keyword argument)/i;

/** Whether an error message says the tool rejected its arguments. */
export function isInvalidArguments(message: string): boolean {
  return INVALID_ARGUMENTS_PATTERN.test(message);
}

/** The test read's arguments were wrong: Bastion's proposal needs fixing, not the origin. */
export function invalidArguments(message: string): ConnectionOutcome {
  const masked = redactText(message).replace(/\s+/g, " ").trim().slice(0, 240);
  return {
    state: "unavailable",
    failure: "invalid-arguments",
    reason: `The test read's arguments were rejected: ${masked}. Ask the assistant for a new test.`,
  };
}

export function needsSignIn(server: string): ConnectionOutcome {
  return {
    state: "needs-origin-auth",
    failure: "authorization",
    reason: `Codex reports that ${server} needs sign-in. Run \`codex mcp login ${server}\` and retest.`,
  };
}

export function needsOriginInteraction(server: string): ConnectionOutcome {
  return {
    state: "needs-origin-auth",
    failure: "authorization",
    reason: `${server} asked for interaction that Bastion cannot answer. Finish it in Codex (for example \`codex mcp login ${server}\`) and retest.`,
  };
}

export function notFound(server: string): ConnectionOutcome {
  return {
    state: "unavailable",
    failure: "not-found",
    reason: `Codex no longer lists an MCP server named ${server}.`,
  };
}

export function firstText(result: McpCallResult): string {
  for (const item of result.content) {
    if (isRecord(item) && item.type === "text" && typeof item.text === "string") return item.text;
  }
  return "";
}
