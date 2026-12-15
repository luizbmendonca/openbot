import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  ConnectionAppScope,
  ConnectionFailure,
  ConnectionState,
  ConnectionTestRead,
  ConnectionTool,
  DirectReference,
  McpConnection,
} from "../../shared/ipc";
import { isRecord } from "../protocol";
import { findCredentialArgument, redactSecrets, redactText } from "./redact";

/**
 * Highest state file version this build reads and writes; listed in src/main/profile-compat.ts.
 * Version 2 adds direct connections; version 3 adds header sets and sign-ins with the person's
 * own client. Each is written only when such a record exists, so older builds keep reading files
 * that do not need the newer shapes.
 */
export const CONNECTION_STATE_VERSION = 3;

interface StoredState {
  version: 1 | 2 | typeof CONNECTION_STATE_VERSION;
  connections: McpConnection[];
}

/** A direct server confirmed in the add flow. Never holds a credential. */
export interface DirectConnectionInput {
  /** Keeps a known id (the flow reserves it so the secret can be stored first). */
  id?: string;
  name: string;
  reference: DirectReference;
  tools: ConnectionTool[];
  testRead: ConnectionTestRead | null;
  testCandidates?: ConnectionTestRead[];
}

export interface ConnectionInput {
  name: string;
  server: string;
  /** Limits the connection to one app of a server that bundles several. */
  app?: ConnectionAppScope | null;
  tools: ConnectionTool[];
  /** Null when no read-only tool could be chosen: the connection is saved as unavailable. */
  testRead: ConnectionTestRead | null;
  /** Test reads to try in order; testRead is put first. Defaults to [testRead]. */
  testCandidates?: ConnectionTestRead[];
}

export interface ConnectionStatePatch {
  state: ConnectionState;
  failure: ConnectionFailure | null;
  reason: string | null;
  tools?: ConnectionTool[];
  testedAt?: string | null;
  /** The test read that succeeded, kept first for later retests. */
  testRead?: ConnectionTestRead;
}

const MAX_CANDIDATES = 3;

export const INTERRUPTED_REASON = "Test was interrupted; retest.";

const STATES: readonly ConnectionState[] = [
  "testing",
  "available",
  "needs-origin-auth",
  "needs-connect",
  "unavailable",
];
const FAILURES: readonly ConnectionFailure[] = [
  "transport",
  "incompatible",
  "authorization",
  "tool-error",
  "not-found",
  "invalid-arguments",
  "no-test-read",
];

/**
 * Persists connection references in userData/connections.json. A record names the origin and the
 * server registered there; credentials stay in the origin.
 */
export class ConnectionStore {
  readonly #statePath: string;
  #state: StoredState = { version: 1, connections: [] };
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataPath: string) {
    this.#statePath = join(userDataPath, "connections.json");
  }

  get path(): string {
    return this.#statePath;
  }

  async initialize(): Promise<void> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    this.#state = await this.#readState();
    // A test read cannot survive a restart, so a stored "testing" state means it was interrupted.
    let interrupted = false;
    for (const connection of this.#state.connections) {
      if (connection.state !== "testing") continue;
      connection.state = "unavailable";
      connection.failure = "transport";
      connection.reason = INTERRUPTED_REASON;
      interrupted = true;
    }
    if (interrupted) await this.#persist();
  }

  list(): McpConnection[] {
    return structuredClone(this.#state.connections);
  }

  get(id: string): McpConnection | null {
    const connection = this.#state.connections.find((candidate) => candidate.id === id);
    return connection ? structuredClone(connection) : null;
  }

  /**
   * Adds a Codex connection, or refreshes the one already linked to the same origin server and
   * app scope: the id stays stable per origin, server and scope.
   */
  async upsert(input: ConnectionInput): Promise<McpConnection> {
    // Test-read arguments are functional values (ids, queries, limits) and are stored verbatim;
    // a credential-named argument is refused instead of masked.
    const candidates = testCandidates(input.testRead, input.testCandidates);
    const credential = candidates
      .map((candidate) => findCredentialArgument(candidate.arguments))
      .find((name) => name !== null);
    if (credential) {
      throw new Error(
        `The test read argument "${credential}" looks like a credential. Bastion never stores credentials; the origin keeps the sign-in.`,
      );
    }
    const clean = {
      ...redactSecrets({ ...input, testRead: null, testCandidates: [] }),
      testRead: candidates[0] ?? null,
    };
    const app = input.app
      ? {
          id: requiredText(input.app.id, "App", 200),
          name: requiredText(redactText(input.app.name), "App name", 120),
        }
      : null;
    const existing = this.#state.connections.find(
      (candidate) =>
        candidate.origin === "codex" &&
        candidate.reference.kind === "origin-app-server" &&
        candidate.reference.server === clean.server &&
        (candidate.reference.app?.id ?? null) === (app?.id ?? null),
    );
    const record: McpConnection = {
      id: existing?.id ?? `conn_${randomUUID()}`,
      name: requiredText(clean.name, "Connection name", 120),
      origin: "codex",
      reference: {
        kind: "origin-app-server",
        server: requiredText(clean.server, "Server", 200),
        ...(app ? { app } : {}),
      },
      tools: clean.tools.map(cleanTool),
      testRead: clean.testRead ? cleanTestRead(clean.testRead) : null,
      ...(candidates.length ? { testCandidates: candidates.map(cleanTestRead) } : {}),
      state: "testing",
      failure: null,
      reason: null,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      testedAt: existing?.testedAt ?? null,
    };
    if (existing) {
      this.#state.connections = this.#state.connections.map((candidate) =>
        candidate.id === existing.id ? record : candidate,
      );
    } else {
      this.#state.connections.push(record);
    }
    await this.#persist();
    return structuredClone(record);
  }

  /** The id of the direct connection with the same address or command, if one is saved. */
  findDirect(reference: DirectReference): McpConnection | null {
    const key = directKey(reference);
    const found = this.#state.connections.find(
      (candidate) =>
        candidate.reference.kind === "direct" && directKey(candidate.reference) === key,
    );
    return found ? structuredClone(found) : null;
  }

  /**
   * Adds a direct connection, or updates the one with the same address or command (normalized
   * URL, or the canonical command line): one record per server, with a stable id.
   */
  async upsertDirect(input: DirectConnectionInput): Promise<McpConnection> {
    const candidates = testCandidates(input.testRead, input.testCandidates);
    const credential = candidates
      .map((candidate) => findCredentialArgument(candidate.arguments))
      .find((name) => name !== null);
    if (credential) {
      throw new Error(
        `The test read argument "${credential}" looks like a credential. Bastion never stores credentials in a test read.`,
      );
    }
    const reference = cleanDirectReference(input.reference);
    // A reconnect or an edit keeps its record even when the server now answers on another
    // transport or address; another record with the same address is never overwritten by it.
    const byId =
      this.#state.connections.find(
        (candidate) => candidate.id === input.id && candidate.reference.kind === "direct",
      ) ?? null;
    const byKey = this.findDirect(reference);
    if (byId && byKey && byKey.id !== byId.id) {
      throw new Error("Another connection already uses this address.");
    }
    const existing = byId ?? byKey;
    const record: McpConnection = {
      id: existing?.id ?? input.id ?? `conn_${randomUUID()}`,
      name: requiredText(redactText(input.name), "Connection name", 120),
      origin: "direct",
      reference,
      tools: redactSecrets(input.tools).map(cleanTool),
      testRead: candidates[0] ? cleanTestRead(candidates[0]) : null,
      ...(candidates.length ? { testCandidates: candidates.map(cleanTestRead) } : {}),
      state: "testing",
      failure: null,
      reason: null,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      testedAt: existing?.testedAt ?? null,
    };
    if (existing) {
      this.#state.connections = this.#state.connections.map((candidate) =>
        candidate.id === existing.id ? record : candidate,
      );
    } else {
      this.#state.connections.push(record);
    }
    await this.#persist();
    return structuredClone(record);
  }

  /** Forgets a connection; returns the removed record, or null when it was not saved. */
  async remove(id: string): Promise<McpConnection | null> {
    const found = this.#state.connections.find((candidate) => candidate.id === id);
    if (!found) return null;
    this.#state.connections = this.#state.connections.filter((candidate) => candidate.id !== id);
    await this.#persist();
    return structuredClone(found);
  }

  async setState(id: string, patch: ConnectionStatePatch): Promise<McpConnection> {
    const connection = this.#state.connections.find((candidate) => candidate.id === id);
    if (!connection) throw new Error(`Unknown connection: ${id}`);
    connection.state = patch.state;
    connection.failure = patch.failure;
    connection.reason = patch.reason === null ? null : redactText(patch.reason).slice(0, 500);
    if (patch.tools) connection.tools = redactSecrets(patch.tools).map(cleanTool);
    if (patch.testedAt !== undefined) connection.testedAt = patch.testedAt;
    if (patch.testRead) {
      const winner = cleanTestRead(patch.testRead);
      connection.testRead = winner;
      connection.testCandidates = testCandidates(winner, connection.testCandidates).map(
        cleanTestRead,
      );
    }
    await this.#persist();
    return structuredClone(connection);
  }

  async #readState(): Promise<StoredState> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#statePath, "utf8"));
      if (
        !isRecord(parsed) ||
        (parsed.version !== 1 &&
          parsed.version !== 2 &&
          parsed.version !== CONNECTION_STATE_VERSION) ||
        !Array.isArray(parsed.connections) ||
        !parsed.connections.every(isStoredConnection)
      ) {
        throw new Error(
          "Connection state is corrupt or from a newer version; refusing to overwrite it.",
        );
      }
      return {
        version: parsed.version as StoredState["version"],
        connections: structuredClone(parsed.connections),
      };
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return { version: 1, connections: [] };
      throw error;
    }
  }

  async #persist(): Promise<void> {
    // Version 3 only when a record needs its shapes, version 2 only when a direct record exists,
    // so older builds keep reading the file.
    const references = this.#state.connections.map((connection) => connection.reference);
    this.#state.version = references.some(needsVersion3)
      ? CONNECTION_STATE_VERSION
      : references.some((reference) => reference.kind === "direct")
        ? 2
        : 1;
    const serialized = `${JSON.stringify(this.#state, null, 2)}\n`;
    const temporaryPath = `${this.#statePath}.${process.pid}.${randomUUID()}.tmp`;
    this.#writeQueue = this.#writeQueue
      .catch(() => undefined)
      .then(async () => {
        await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
        await rename(temporaryPath, this.#statePath);
      });
    await this.#writeQueue;
  }
}

const SCHEMA_STORE_LIMIT = 4_000;

function cleanTool(tool: ConnectionTool): ConnectionTool {
  const schema =
    isRecord(tool.inputSchema) && JSON.stringify(tool.inputSchema).length <= SCHEMA_STORE_LIMIT
      ? structuredClone(tool.inputSchema)
      : null;
  return {
    name: requiredText(tool.name, "Tool name", 200),
    description: (tool.description ?? "").trim().slice(0, 1_000),
    ...(tool.writes === true ? { writes: true } : {}),
    ...(schema ? { inputSchema: schema } : {}),
  };
}

/** The test reads to try, testRead first, without repeating a tool, at most MAX_CANDIDATES. */
function testCandidates(
  testRead: ConnectionTestRead | null,
  candidates: readonly ConnectionTestRead[] | undefined,
): ConnectionTestRead[] {
  const all = [...(testRead ? [testRead] : []), ...(candidates ?? [])];
  return all
    .filter((candidate, index) => all.findIndex((other) => other.tool === candidate.tool) === index)
    .slice(0, MAX_CANDIDATES);
}

function cleanTestRead(testRead: ConnectionTestRead): ConnectionTestRead {
  return {
    tool: requiredText(testRead.tool, "Test tool", 200),
    arguments: structuredClone(testRead.arguments),
  };
}

function isTestRead(value: unknown): value is ConnectionTestRead {
  return isRecord(value) && typeof value.tool === "string" && isRecord(value.arguments);
}

function requiredText(value: string, label: string, maxLength: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(`${label} is required.`);
  return text.slice(0, maxLength);
}

function isCodexReference(value: Record<string, unknown>): boolean {
  return (
    value.origin === "codex" &&
    isRecord(value.reference) &&
    value.reference.kind === "origin-app-server" &&
    typeof value.reference.server === "string" &&
    (value.reference.app === undefined ||
      (isRecord(value.reference.app) &&
        typeof value.reference.app.id === "string" &&
        typeof value.reference.app.name === "string"))
  );
}

const DIRECT_AUTHS: readonly unknown[] = ["oauth", "key", "open", "headers"];

/** Whether a reference uses a shape only version 3 knows (header sets, own sign-in client). */
function needsVersion3(reference: McpConnection["reference"]): boolean {
  return (
    reference.kind === "direct" &&
    reference.transport !== "stdio" &&
    (reference.auth === "headers" ||
      reference.headers !== undefined ||
      reference.login !== undefined)
  );
}

function isLoginReference(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.client === "own" || value.client === "registered") &&
    typeof value.clientId === "string" &&
    (value.authorizationServer === undefined || typeof value.authorizationServer === "string") &&
    (value.scopes === undefined || typeof value.scopes === "string")
  );
}

function isDirectReference(value: unknown): value is DirectReference {
  if (!isRecord(value) || value.kind !== "direct") return false;
  if (value.transport === "stdio") {
    return (
      typeof value.command === "string" &&
      Array.isArray(value.args) &&
      value.args.every((arg) => typeof arg === "string") &&
      (value.package === null ||
        (isRecord(value.package) && typeof value.package.name === "string")) &&
      Array.isArray(value.envNames) &&
      value.envNames.every((name) => typeof name === "string")
    );
  }
  return (
    (value.transport === "streamable-http" || value.transport === "sse") &&
    typeof value.url === "string" &&
    DIRECT_AUTHS.includes(value.auth) &&
    (value.header === undefined || typeof value.header === "string") &&
    (value.headers === undefined ||
      (Array.isArray(value.headers) &&
        value.headers.length > 0 &&
        value.headers.every((name) => typeof name === "string"))) &&
    (value.auth !== "headers" || Array.isArray(value.headers)) &&
    (value.login === undefined || isLoginReference(value.login)) &&
    (value.secretAddress === undefined || typeof value.secretAddress === "string")
  );
}

/** The duplicate key of a direct server: its normalized URL, or its command line. */
export function directKey(reference: DirectReference): string {
  if (reference.transport === "stdio") {
    return `command:${[reference.command, ...reference.args].join("\u0000")}`;
  }
  // A secret address is recognised by its fingerprint: its masked form is shared by others.
  if (reference.secretAddress) return `secret-url:${reference.secretAddress}`;
  return `url:${normalizedUrl(reference.url)}`;
}

function normalizedUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    // WHATWG URL already lower-cases the host and drops default ports; a trailing slash on the
    // path is the same endpoint for every server Bastion knows.
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
    return url.href;
  } catch {
    return value.trim();
  }
}

function cleanDirectReference(reference: DirectReference): DirectReference {
  if (!isDirectReference(reference)) throw new Error("Invalid direct connection.");
  if (reference.transport === "stdio") {
    return {
      kind: "direct",
      transport: "stdio",
      command: requiredText(reference.command, "Command", 500),
      args: reference.args.map((arg) => arg.slice(0, 1_000)),
      package: reference.package
        ? { name: reference.package.name, version: reference.package.version ?? null }
        : null,
      envNames: [...reference.envNames],
    };
  }
  return {
    kind: "direct",
    transport: reference.transport,
    url: requiredText(reference.url, "Address", 2_000),
    auth: reference.auth,
    ...(reference.auth === "key" && reference.header ? { header: reference.header } : {}),
    ...(reference.headers?.length && (reference.auth === "headers" || reference.auth === "oauth")
      ? { headers: reference.headers.map((name) => requiredText(name, "Header name", 64)) }
      : {}),
    ...(reference.login && reference.auth === "oauth"
      ? {
          login: {
            client:
              reference.login.client === "registered" ? ("registered" as const) : ("own" as const),
            clientId: requiredText(reference.login.clientId, "Client ID", 512),
            ...(reference.login.authorizationServer
              ? { authorizationServer: reference.login.authorizationServer.slice(0, 2_000) }
              : {}),
            ...(reference.login.scopes ? { scopes: reference.login.scopes.slice(0, 1_000) } : {}),
          },
        }
      : {}),
    ...(reference.secretAddress ? { secretAddress: reference.secretAddress } : {}),
  };
}

function isStoredConnection(value: unknown): value is McpConnection {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    (isCodexReference(value) ||
      (value.origin === "direct" && isDirectReference(value.reference))) &&
    Array.isArray(value.tools) &&
    value.tools.every(
      (tool) =>
        isRecord(tool) && typeof tool.name === "string" && typeof tool.description === "string",
    ) &&
    (value.testRead === null || isTestRead(value.testRead)) &&
    (value.testCandidates === undefined ||
      (Array.isArray(value.testCandidates) && value.testCandidates.every(isTestRead))) &&
    STATES.includes(value.state as ConnectionState) &&
    (value.failure === null || FAILURES.includes(value.failure as ConnectionFailure)) &&
    (value.reason === null || typeof value.reason === "string") &&
    typeof value.createdAt === "string" &&
    (value.testedAt === null || typeof value.testedAt === "string")
  );
}
