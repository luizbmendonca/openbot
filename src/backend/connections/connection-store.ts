import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  ConnectionAppScope,
  ConnectionFailure,
  ConnectionState,
  ConnectionTestRead,
  ConnectionTool,
  McpConnection,
} from "../../shared/ipc";
import { isRecord } from "../protocol";
import { findCredentialArgument, redactSecrets, redactText } from "./redact";

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const CONNECTION_STATE_VERSION = 1;

interface StoredState {
  version: typeof CONNECTION_STATE_VERSION;
  connections: McpConnection[];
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
        parsed.version !== CONNECTION_STATE_VERSION ||
        !Array.isArray(parsed.connections) ||
        !parsed.connections.every(isStoredConnection)
      ) {
        throw new Error(
          "Connection state is corrupt or from a newer version; refusing to overwrite it.",
        );
      }
      return { version: 1, connections: structuredClone(parsed.connections) };
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return { version: 1, connections: [] };
      throw error;
    }
  }

  async #persist(): Promise<void> {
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

function isStoredConnection(value: unknown): value is McpConnection {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    value.origin === "codex" &&
    isRecord(value.reference) &&
    value.reference.kind === "origin-app-server" &&
    typeof value.reference.server === "string" &&
    (value.reference.app === undefined ||
      (isRecord(value.reference.app) &&
        typeof value.reference.app.id === "string" &&
        typeof value.reference.app.name === "string")) &&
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
