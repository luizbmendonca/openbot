import { directAddress, editableCommandText } from "../../shared/connections";
import type {
  ConnectionFailure,
  ConnectionRemoveResult,
  ConnectionTestRead,
  ConnectionTool,
  DirectAddSnapshot,
  DirectReference,
  McpConnection,
  OriginDefinitionReference,
} from "../../shared/ipc";
import {
  type CatalogEntry,
  type CatalogServer,
  CatalogTargetError,
  findCatalogServer,
  resolveCatalogTarget,
  SERVICE_CATALOG,
} from "../../shared/service-catalog";
import { type DynamicToolCallParams, type DynamicToolResult, isRecord } from "../protocol";
import {
  type CodexOriginBridge,
  type ConnectionOutcome,
  classifyCallError,
  classifyCallResult,
  firstText,
  isInvalidArguments,
  type McpCallResult,
  needsOriginInteraction,
  needsSignIn,
  notFound,
  scopedTools,
  toConnectionTool,
} from "./codex-origin";
import { commandLine } from "./command-spec";
import type {
  ConnectionInput,
  ConnectionStatePatch,
  ConnectionStore,
  OriginConnectionInput,
} from "./connection-store";
import type { DirectClientPool, DirectPoolTarget } from "./direct-client";
import {
  classifyDirectError,
  classifyDirectResult,
  DirectMissingSecretError,
  missingSecret,
  scrubText,
  UNCERTAIN_RESULT,
  wasNotSent,
} from "./direct-errors";
import {
  commandLabel,
  DirectAddFlow,
  type DirectFlowDeps,
  hostLabel,
  toStdioTarget,
  toTarget,
} from "./direct-flow";
import type { probeServer } from "./direct-probe";
import { addressSecretId, type DirectSecretStore, headersSecretId } from "./direct-secrets";
import type { FetchFn } from "./direct-url";
import { type OriginDefinitions, originConnectionLabel } from "./origins/origin-definitions";
import { redactError, redactText } from "./redact";

export const BASTION_CONNECTIONS_NAMESPACE = "bastion_connections";

/** Dynamic tools that every Codex agent receives; Claude agents get the same tools over MCP. */
export const BASTION_CONNECTIONS_DYNAMIC_TOOLS = {
  type: "namespace",
  name: BASTION_CONNECTIONS_NAMESPACE,
  description:
    "Use MCP servers the user linked in Bastion. Each connection is called through its origin app, which keeps the sign-in.",
  tools: [
    {
      type: "function",
      name: "list_connections",
      description:
        "List the MCP connections the user linked in Bastion: state, app scope and each tool's name, short description and required inputs. Pass connectionId to list every tool of one connection. Use describe_connection_tool for a tool's full input schema.",
      inputSchema: {
        type: "object",
        properties: { connectionId: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "describe_connection_tool",
      description:
        "Return one tool of a Bastion MCP connection with its full description and input schema. Use a connectionId and tool name from list_connections before calling a tool whose inputs you do not know.",
      inputSchema: {
        type: "object",
        properties: { connectionId: { type: "string" }, tool: { type: "string" } },
        required: ["connectionId", "tool"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "call_connection_tool",
      description:
        "Call a tool of a Bastion MCP connection. Use a connectionId and tool name from list_connections.",
      inputSchema: {
        type: "object",
        properties: {
          connectionId: { type: "string" },
          tool: { type: "string" },
          arguments: { type: "object" },
        },
        required: ["connectionId", "tool"],
        additionalProperties: false,
      },
    },
  ],
} as const;

export const NO_TEST_READ_REASON =
  "No read-only tool without required inputs; ask the assistant to pick one.";

/**
 * Failures of one test read that let the next candidate run (see #tryCandidates). not-found does
 * so only when the server no longer offers that one tool, not when the whole server is gone.
 */
/** How long stopping waits for the test reads still running before it closes their clients. */
export const STOP_DEADLINE_MS = 3_000;

/** What an agent's tool call gets once Bastion is closing. */
const CLOSING_RESULT = "Bastion is closing; the call was not made. Try again after Bastion starts.";

/** Raised by test() and save() once Bastion is closing: nothing new may start or write. */
export class ConnectionsClosedError extends Error {
  constructor() {
    super("Bastion is closing; the connection was not changed.");
    this.name = "ConnectionsClosedError";
  }
}

function stopSignal(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const NEXT_CANDIDATE_FAILURES: ReadonlySet<ConnectionFailure | null> =
  new Set<ConnectionFailure | null>(["tool-error", "invalid-arguments", "not-found"]);

export const BASTION_CONNECTIONS_INSTRUCTIONS = `Use ${BASTION_CONNECTIONS_NAMESPACE}.list_connections to find MCP connections the user linked in Bastion, ${BASTION_CONNECTIONS_NAMESPACE}.describe_connection_tool to read a tool's input schema and ${BASTION_CONNECTIONS_NAMESPACE}.call_connection_tool to use them. Their origin app, or Bastion itself for connections configured directly, keeps the sign-in; never ask the user for credentials for them.`;

/** What a ConnectionsService needs to reach servers configured directly in Bastion. */
export interface DirectConnectionsDeps {
  pool: DirectClientPool;
  secrets: DirectSecretStore;
  /** The underlying fetch for the add flow's probe. */
  fetch?: FetchFn;
  probe?: typeof probeServer;
  /** Opens a sign-in page in the default browser. */
  openExternal?: DirectFlowDeps["openExternal"];
  login?: DirectFlowDeps["login"];
  loginOptions?: DirectFlowDeps["loginOptions"];
  onFlowChanged: (flow: DirectAddSnapshot | null) => void;
  /** The catalog of known services (tests give their own; the app uses SERVICE_CATALOG). */
  catalog?: readonly CatalogEntry[];
  /** Checks Bastion's public client record before a sign-in with it (tests replace it). */
  hostedClient?: DirectFlowDeps["hostedClient"];
}

export const CATALOG_UNKNOWN = "Bastion does not know this service in its catalog.";
export const CATALOG_ANSWER_REFUSED =
  "This answer looks like it carries a key or password. Enter only the address or folder; keys go in a secure field on the next step.";

/** How #tryCandidates reaches one connection's server, whatever its origin. */
interface CandidateCaller {
  label: string;
  call: (tool: string, args: Record<string, unknown>) => Promise<McpCallResult>;
  classifyResult: (result: McpCallResult) => ConnectionOutcome;
  classifyError: (error: unknown) => ConnectionOutcome;
  /** Returns and clears whether the server asked for interaction Bastion cannot answer. */
  takeInteraction: () => boolean;
  interaction: () => ConnectionOutcome;
}

export const REMOVE_REVOKE_HINT =
  "Bastion deleted the access it kept for this server. If the service still lists it, revoke the key or app access there too.";

/**
 * Owns linked connections: persistence, the test read that decides their state and the calls
 * agents make through them. Any agent may use any connection (no per-agent control, issue #23).
 */
export class ConnectionsService {
  readonly #store: ConnectionStore;
  readonly #bridge: CodexOriginBridge;
  readonly #onChanged: (connections: McpConnection[]) => void;
  readonly #inFlight = new Map<string, Promise<McpConnection>>();
  /**
   * Bumped by every stop: a test read started before it never writes its outcome (a read cut off
   * by closing says nothing about the server), and its "testing" state is undone (see #previous).
   */
  #epoch = 0;
  /** Settles at the next stop, so reads queued behind a hung one end then instead of never. */
  #stopSignal = stopSignal();
  /** Set by stop() (app quit) until initialize(): no test read or save starts. */
  #closed = false;
  /** The state each running test read replaced with "testing", to put back if it is stopped. */
  readonly #previous = new Map<string, ConnectionStatePatch>();
  /**
   * The states recheckOriginLinks set and what each replaced, so a link marked while its origin
   * file was briefly changed comes back once the file reads as reviewed again. An entry counts
   * only while the connection still shows exactly that state.
   */
  readonly #recheckSet = new Map<
    string,
    { previous: ConnectionStatePatch; set: ConnectionStatePatch }
  >();
  /** The tail of each server's test-read queue (see #onServer). */
  readonly #serverQueues = new Map<string, Promise<unknown>>();
  readonly #direct: DirectConnectionsDeps | null;
  readonly #directFlow: DirectAddFlow | null;
  readonly #origins: OriginDefinitions | null;

  constructor(
    store: ConnectionStore,
    bridge: CodexOriginBridge,
    onChanged: (connections: McpConnection[]) => void,
    direct: DirectConnectionsDeps | null = null,
    /** Links to entries of other programs' configuration (re-read at every test and call). */
    origins: OriginDefinitions | null = null,
  ) {
    this.#origins = origins;
    this.#store = store;
    this.#bridge = bridge;
    this.#onChanged = onChanged;
    this.#direct = direct;
    this.#directFlow = direct
      ? new DirectAddFlow({
          pool: direct.pool,
          secrets: direct.secrets,
          store,
          fetch: direct.fetch,
          probe: direct.probe,
          openExternal: direct.openExternal,
          login: direct.login,
          loginOptions: direct.loginOptions,
          ...(direct.hostedClient ? { hostedClient: direct.hostedClient } : {}),
          onChanged: direct.onFlowChanged,
          onSaved: (connection) => {
            this.#emit();
            void this.test(connection.id).catch(() => undefined);
          },
        })
      : null;
  }

  get bridge(): CodexOriginBridge {
    return this.#bridge;
  }

  /** The pool that runs direct and program-origin servers; null in a build without it. */
  get pool(): DirectClientPool | null {
    return this.#direct?.pool ?? null;
  }

  get origins(): OriginDefinitions | null {
    return this.#origins;
  }

  get(connectionId: string): McpConnection | null {
    return this.#store.get(connectionId);
  }

  /** Stores a reviewed program-origin link in the "testing" state; call test() next. */
  async addOrigin(input: OriginConnectionInput): Promise<McpConnection> {
    const saved = await this.#store.upsertOrigin(input);
    this.#emit();
    return saved;
  }

  /** Keeps the definition the person reviewed again (Review); call test() next. */
  async reviewedOrigin(
    connectionId: string,
    definition: { display: string; fingerprint: string },
  ): Promise<McpConnection> {
    const saved = await this.#store.setOriginDefinition(connectionId, definition);
    await this.#direct?.pool.close(connectionId);
    this.#emit();
    return saved;
  }

  /** The add flow for servers configured directly in Bastion. */
  get direct(): DirectAddFlow {
    if (!this.#directFlow) throw new Error("Direct connections are not available in this build.");
    return this.#directFlow;
  }

  /**
   * Starts the add flow for a server of the catalog of known services, by ids: the backend
   * resolves its address (the read-only one when offered, or built from the person's non-secret
   * answer) and how it connects. A closed or still-checked service, or an answer that carries a
   * credential, is refused before anything is contacted.
   */
  async startCatalogConnection(
    entryId: string,
    serverId: string,
    answer?: string | null,
  ): Promise<DirectAddSnapshot> {
    const catalog = this.#direct?.catalog ?? SERVICE_CATALOG;
    const entry = catalog.find((candidate) => candidate.id === entryId);
    if (entry && entry.status !== "available") {
      throw new Error(entry.closedReason ?? `${entry.name} cannot connect from Bastion.`);
    }
    const found = findCatalogServer(entryId, serverId, catalog);
    if (!found) throw new Error(CATALOG_UNKNOWN);
    if (answer !== undefined && answer !== null) {
      if (
        typeof answer !== "string" ||
        redactText(answer) !== answer ||
        /\b(?:token|key|secret|password)=/i.test(answer)
      ) {
        throw new Error(CATALOG_ANSWER_REFUSED);
      }
    }
    let target: ReturnType<typeof resolveCatalogTarget>;
    try {
      target = resolveCatalogTarget(found.entry, found.server, answer);
    } catch (error) {
      if (error instanceof CatalogTargetError) throw new Error(error.message);
      throw error;
    }
    const { server } = found;
    return this.direct.start(
      target.kind === "http" ? target.url : commandLine(target.command, target.args),
      null,
      {
        ...(server.headerNames ? { headerNames: server.headerNames } : {}),
        catalog: {
          entryId: found.entry.id,
          serverId: server.id,
          name: server.name,
          service: found.entry.name,
          form: server.form,
          ...(server.authorizationServer
            ? { authorizationServer: server.authorizationServer }
            : {}),
          ...(server.scopes ? { scopes: server.scopes } : {}),
          ...(server.authorizationParams
            ? { authorizationParams: { ...server.authorizationParams } }
            : {}),
          ...(found.entry.clientGroup ? { clientGroup: found.entry.clientGroup } : {}),
          ...(server.risk ? { risk: server.risk } : {}),
        },
      },
    );
  }

  /** Starts the add flow again for a direct connection, to replace its access. */
  async reconnect(connectionId: string): Promise<DirectAddSnapshot> {
    const connection = this.#store.get(connectionId);
    if (!connection) throw new Error(`Unknown connection: ${connectionId}`);
    const reference = connection.reference;
    if (reference.kind !== "direct") {
      throw new Error("Only a connection configured in Bastion connects again here.");
    }
    if (reference.transport === "stdio") {
      // The same command, with its variable names, so the person enters their values again.
      return this.direct.start(
        editableCommandText({
          commandLine: commandLine(reference.command, reference.args),
          envNames: reference.envNames,
        }),
        connection.id,
      );
    }
    const params = this.#catalogParams(reference.url);
    return this.direct.start(
      await this.#savedAddress(connection.id, reference),
      connection.id,
      params ? { authorizationParams: params } : {},
    );
  }

  /**
   * The authorization request parameters of the catalog server at this saved address (Google's
   * access_type and prompt), so connecting again or editing signs in the same way.
   */
  #catalogParams(url: string): CatalogServer["authorizationParams"] | null {
    const catalog = this.#direct?.catalog ?? SERVICE_CATALOG;
    for (const entry of catalog) {
      for (const server of entry.servers) {
        if (
          server.authorizationParams &&
          (server.target === url || server.readOnlyTarget === url)
        ) {
          return { ...server.authorizationParams };
        }
      }
    }
    return null;
  }

  /**
   * Opens a direct HTTP connection's method to change it, prefilled from what is saved; nothing
   * is contacted until the person continues, and saving keeps the same connection.
   */
  async editDirect(connectionId: string): Promise<DirectAddSnapshot> {
    const connection = this.#store.get(connectionId);
    if (!connection) throw new Error(`Unknown connection: ${connectionId}`);
    const reference = connection.reference;
    if (reference.kind !== "direct" || reference.transport === "stdio") {
      throw new Error("Only a server added by its address is edited here.");
    }
    const params = this.#catalogParams(reference.url);
    return this.direct.edit(
      connection.id,
      await this.#savedAddress(connection.id, reference),
      params ? { authorizationParams: params } : {},
    );
  }

  /** A saved direct address in full: a secret one comes from the vault. */
  async #savedAddress(id: string, reference: DirectReference): Promise<string> {
    if (reference.transport !== "stdio" && reference.secretAddress) {
      const saved = await this.#direct?.secrets.get(addressSecretId(id));
      if (saved?.kind !== "url") {
        throw new Error(
          "Bastion no longer has this server's full address on this computer. Remove it and add it again with its address.",
        );
      }
      return saved.url;
    }
    return directAddress(reference);
  }

  /**
   * Forgets a connection; a direct one also loses its saved access and its running client or
   * process. The access goes first, so it is gone even if the record cannot be removed.
   */
  async remove(connectionId: string): Promise<ConnectionRemoveResult> {
    const connection = this.#store.get(connectionId);
    if (!connection) throw new Error(`Unknown connection: ${connectionId}`);
    let revokeHint: string | null = null;
    const reference = connection.reference;
    if (reference.kind === "origin-definition") await this.#direct?.pool.close(connectionId);
    if (reference.kind === "direct" && this.#direct) {
      await this.#direct.pool.close(connectionId);
      await this.#direct.secrets.delete(connectionId);
      await this.#direct.secrets.delete(addressSecretId(connectionId));
      await this.#direct.secrets.delete(headersSecretId(connectionId));
      const hadAccess =
        reference.transport === "stdio"
          ? reference.envNames.length > 0
          : reference.auth !== "open" ||
            Boolean(reference.secretAddress) ||
            Boolean(reference.headers?.length);
      if (hadAccess) revokeHint = REMOVE_REVOKE_HINT;
    }
    try {
      const removed = await this.#store.remove(connectionId);
      if (!removed) throw new Error(`Unknown connection: ${connectionId}`);
    } finally {
      this.#emit();
    }
    return { revokeHint };
  }

  /**
   * What the pool reaches for a saved direct connection: its command, or its address (a secret
   * address comes from the vault; without it the person has to connect again).
   */
  async #directTarget(id: string, reference: DirectReference): Promise<DirectPoolTarget> {
    if (reference.transport === "stdio") return toStdioTarget(reference);
    if (!reference.secretAddress) return toTarget(reference);
    const saved = await this.#direct?.secrets.get(addressSecretId(id));
    if (saved?.kind !== "url") {
      throw new DirectMissingSecretError("Bastion no longer has this server's full address.");
    }
    return toTarget({ ...reference, url: saved.url });
  }

  /**
   * App quit: like stopDirect, and afterwards no test read or save starts (they reject), so
   * nothing opens a client or writes once the stores are flushed. Start it before stopping the
   * Codex clients, so the Codex test reads those stops cut off write nothing either.
   */
  stop(deadlineMs = STOP_DEADLINE_MS): Promise<void> {
    this.#closed = true;
    this.#direct?.pool.stop();
    return this.stopDirect(deadlineMs);
  }

  /**
   * Cancels the add flow and closes every direct client. A test read still running keeps the
   * state its connection had before it (being stopped says nothing about the server); the wait
   * for those reads is bounded, so a hung server or vault never holds the app open.
   */
  async stopDirect(deadlineMs = STOP_DEADLINE_MS): Promise<void> {
    this.#epoch += 1;
    this.#stopSignal.resolve();
    this.#stopSignal = stopSignal();
    const running = [...this.#inFlight.values()];
    this.#inFlight.clear();
    this.#serverQueues.clear();
    const undo = [...this.#previous];
    this.#previous.clear();
    let restored = false;
    for (const [id, patch] of undo) {
      if (!this.#store.get(id)) continue;
      await this.#store.setState(id, patch).catch(() => undefined);
      restored = true;
    }
    if (restored) this.#emit();
    const flow = this.#directFlow?.snapshot();
    if (flow) await this.#directFlow?.cancel(flow.flowId).catch(() => undefined);
    // Closing first ends the running reads at once instead of at their timeout.
    await this.#direct?.pool.closeAll();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(running),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, deadlineMs);
      }),
    ]);
    clearTimeout(timer);
    // A read that was between steps may have opened a client again.
    await this.#direct?.pool.closeAll();
  }

  async initialize(): Promise<void> {
    // Starting again after stop() (the agent service restarts in place) reopens the service.
    this.#closed = false;
    this.#direct?.pool.reopen();
    await this.#store.initialize();
    await this.#markMissingAccess();
  }

  /**
   * A direct connection whose access is not in this computer's vault (a restored backup never
   * carries it) shows needs-connect at once, instead of its last state, until connected again.
   */
  async #markMissingAccess(): Promise<void> {
    const secrets = this.#direct?.secrets;
    if (!secrets) return;
    for (const connection of this.#store.list()) {
      const reference = connection.reference;
      if (reference.kind !== "direct" || connection.state === "needs-connect") continue;
      const needsSecret =
        reference.transport === "stdio"
          ? reference.envNames.length > 0
          : reference.auth !== "open" && reference.auth !== "headers";
      try {
        const missing =
          (needsSecret && !(await secrets.get(connection.id))) ||
          (reference.transport !== "stdio" &&
            Boolean(reference.headers?.length) &&
            !(await secrets.get(headersSecretId(connection.id)))) ||
          (reference.transport !== "stdio" &&
            Boolean(reference.secretAddress) &&
            !(await secrets.get(addressSecretId(connection.id))));
        if (!missing) continue;
        await this.#store.setState(connection.id, missingSecret(directLabel(reference)));
      } catch {
        // An unreadable vault file is reported when the connection is used.
      }
    }
  }

  list(): McpConnection[] {
    return this.#store.list();
  }

  /**
   * Reads the origin file of every linked program entry again (each file once), with the same
   * rules as a test or call (entry, classification, fingerprint) but without running or
   * contacting anything, so the screen shows a changed, removed or secret-bearing origin before
   * the next Retest. A file that cannot be read or parsed now (the owner may be mid-save) changes
   * nothing; a state this recheck set is undone once the entry reads as reviewed again.
   * Connections being tested are left alone. Returns how many changed state.
   */
  async recheckOriginLinks(): Promise<number> {
    const origins = this.#origins;
    if (!origins || this.#closed) return 0;
    const epoch = this.#epoch;
    const links = this.#store
      .list()
      .filter(
        (connection): connection is McpConnection & { reference: OriginDefinitionReference } =>
          connection.reference.kind === "origin-definition" &&
          connection.state !== "testing" &&
          !this.#inFlight.has(connection.id),
      );
    if (!links.length) return 0;
    const resolutions = await origins.resolveFileOnly(links.map((link) => link.reference));
    if (this.#stale(epoch)) return 0;
    let changed = 0;
    for (const [index, link] of links.entries()) {
      const resolved = resolutions[index];
      if (!resolved || (resolved.kind === "blocked" && resolved.readFailed)) continue;
      const settled = (): McpConnection | null => {
        const current = this.#store.get(link.id);
        if (!current || current.state === "testing" || this.#inFlight.has(link.id)) return null;
        return this.#stale(epoch) ? null : current;
      };
      const current = settled();
      if (!current) continue;
      const recorded = this.#recheckSet.get(link.id);
      if (recorded && !samePatch(current, recorded.set)) this.#recheckSet.delete(link.id);
      if (resolved.kind === "ok") {
        // The entry reads as reviewed again: undo only a state this recheck itself set.
        const own = this.#recheckSet.get(link.id);
        if (!own) continue;
        this.#recheckSet.delete(link.id);
        await this.#store.setState(link.id, own.previous).catch(() => undefined);
        changed += 1;
        continue;
      }
      const outcome = resolved.outcome;
      if (samePatch(current, outcome)) continue;
      await this.#direct?.pool.close(link.id).catch(() => undefined);
      // A test may have started while the client closed: it owns the state then.
      const after = settled();
      if (!after || samePatch(after, outcome)) continue;
      const previous = this.#recheckSet.get(link.id)?.previous ?? patchOf(after);
      const patch = { state: outcome.state, failure: outcome.failure, reason: outcome.reason };
      const written = await this.#store
        .setState(link.id, outcome)
        .then(() => true)
        .catch(() => false);
      if (!written) continue;
      this.#recheckSet.set(link.id, { previous, set: patch });
      changed += 1;
    }
    if (changed && !this.#stale(epoch)) this.#emit();
    return changed;
  }

  /** Stores a confirmed connection in the "testing" state; call test() to run its test read. */
  async add(input: ConnectionInput): Promise<McpConnection> {
    if (this.#closed) throw new ConnectionsClosedError();
    const saved = await this.#store.upsert(input);
    this.#emit();
    return saved;
  }

  /** Saves a confirmed connection, then runs its test read. */
  async save(input: ConnectionInput): Promise<McpConnection> {
    return this.test((await this.add(input)).id);
  }

  /**
   * Runs a connection's test read; a second request while one runs joins it. Test reads of one
   * server run one at a time (different servers run in parallel), because the bridge tracks
   * elicitations per server: two concurrent reads of apps of one bundle server would share it.
   */
  test(connectionId: string): Promise<McpConnection> {
    if (this.#closed) return Promise.reject(new ConnectionsClosedError());
    const running = this.#inFlight.get(connectionId);
    if (running) return running;
    const connection = this.#store.get(connectionId);
    if (!connection) return Promise.reject(new Error(`Unknown connection: ${connectionId}`));
    // Each direct connection has its own server; Codex ones queue per origin server.
    const queue =
      connection.reference.kind === "origin-app-server"
        ? connection.reference.server
        : `${connection.reference.kind}:${connection.id}`;
    const epoch = this.#epoch;
    const test = this.#onServer(queue, () => this.#runTest(connectionId, epoch)).finally(() => {
      if (this.#inFlight.get(connectionId) === test) this.#inFlight.delete(connectionId);
      if (!this.#stale(epoch)) this.#previous.delete(connectionId);
    });
    this.#inFlight.set(connectionId, test);
    return test;
  }

  /** Runs a task after the server's earlier queued tasks settle, whether they failed or not. */
  #onServer<T>(server: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#serverQueues.get(server) ?? Promise.resolve();
    const run = Promise.race([previous, this.#stopSignal.promise]).then(task);
    const tail = run.catch(() => undefined);
    this.#serverQueues.set(server, tail);
    void tail.then(() => {
      if (this.#serverQueues.get(server) === tail) this.#serverQueues.delete(server);
    });
    return run;
  }

  /** Whether a test read started at this epoch was stopped since (it then writes nothing). */
  #stale(epoch: number): boolean {
    return epoch !== this.#epoch;
  }

  /** The connection as stored, for a stopped test read, which leaves it as it was. */
  #unchanged(connectionId: string): McpConnection {
    const connection = this.#store.get(connectionId);
    if (!connection) throw new Error(`Unknown connection: ${connectionId}`);
    return connection;
  }

  /** Writes a test read's outcome unless the read was stopped; it then no longer needs undoing. */
  async #finishTest(
    connectionId: string,
    epoch: number,
    patch: ConnectionStatePatch,
  ): Promise<McpConnection> {
    if (this.#stale(epoch)) return this.#unchanged(connectionId);
    this.#previous.delete(connectionId);
    const updated = await this.#store.setState(connectionId, patch);
    this.#emit();
    return updated;
  }

  async #runTest(connectionId: string, epoch: number): Promise<McpConnection> {
    // A read still queued when a stop came never starts.
    if (this.#stale(epoch)) return this.#unchanged(connectionId);
    const connection = this.#store.get(connectionId);
    if (!connection) throw new Error(`Unknown connection: ${connectionId}`);
    // A test read owns the state from here: a recheck no longer undoes what it set before.
    this.#recheckSet.delete(connection.id);
    if (connection.state !== "testing") {
      this.#previous.set(connection.id, {
        state: connection.state,
        failure: connection.failure,
        reason: connection.reason,
      });
      await this.#store.setState(connection.id, { state: "testing", failure: null, reason: null });
      this.#emit();
      if (this.#stale(epoch)) return this.#unchanged(connectionId);
    }
    if (connection.reference.kind === "direct") {
      return this.#runDirectTest(connection, connection.reference, epoch);
    }
    if (connection.reference.kind === "origin-definition") {
      return this.#runOriginTest(connection, connection.reference, epoch);
    }
    const server = connection.reference.server;
    const app = connection.reference.app ?? null;
    let outcome: ConnectionOutcome;
    let winner: ConnectionTestRead | null = null;
    let tools = connection.tools;
    try {
      const listed = (await this.#bridge.listServers()).find((item) => item.name === server);
      if (!listed) {
        outcome = notFound(server);
      } else if (listed.needsSignIn) {
        outcome = needsSignIn(server);
      } else if (app && listed.tools.length && !scopedTools(listed.tools, app).length) {
        outcome = {
          state: "unavailable",
          failure: "not-found",
          reason: `${server} no longer offers tools for ${app.name}.`,
        };
      } else {
        // A retest never widens a connection: a scoped one keeps only its app's tools, and an
        // unscoped one only the tools saved at confirm time (missing ones drop, new ones never join).
        const saved = new Set(connection.tools.map((tool) => tool.name));
        const current = app
          ? scopedTools(listed.tools, app)
          : listed.tools.filter((tool) => saved.has(tool.name));
        if (current.length) tools = current.map(toConnectionTool);
        const run = await this.#tryCandidates(connection, tools, this.#codexCaller(server));
        outcome = run.outcome;
        winner = run.winner;
      }
    } catch (error) {
      outcome = classifyCallError(error, server);
    }
    // The server asked for interaction (an MCP elicitation) that Bastion declined.
    if (this.#bridge.takeElicitation(server) && outcome.state !== "available") {
      outcome = needsOriginInteraction(server);
    }
    return this.#finishTest(connection.id, epoch, {
      ...outcome,
      tools,
      testedAt: new Date().toISOString(),
      ...(winner ? { testRead: winner } : {}),
    });
  }

  async #runDirectTest(
    connection: McpConnection,
    reference: DirectReference,
    epoch: number,
  ): Promise<McpConnection> {
    let outcome: ConnectionOutcome;
    let winner: ConnectionTestRead | null = null;
    let tools = connection.tools;
    const label = directLabel(reference);
    try {
      if (!this.#direct) {
        outcome = {
          state: "unavailable",
          failure: "incompatible",
          reason: "This build of Bastion cannot run this connection.",
        };
      } else {
        const pool = this.#direct.pool;
        // A local command is started here, on its first test or use, not when Bastion starts.
        const target = await this.#directTarget(connection.id, reference);
        // Once stopped, a read never opens a client again (a local command would outlive the app).
        const open = () => {
          if (this.#stale(epoch)) throw new ConnectionsClosedError();
        };
        open();
        const listed = await pool.listTools(connection.id, target);
        // As for Codex: a retest keeps only the tools saved at confirm time.
        const saved = new Set(connection.tools.map((tool) => tool.name));
        const current = listed.tools.filter((tool) => saved.has(tool.name));
        if (current.length) tools = current.map(toConnectionTool);
        const run = await this.#tryCandidates(connection, tools, {
          label,
          call: async (tool, args) => {
            open();
            return pool.callTool(connection.id, target, tool, args);
          },
          classifyResult: (result) => classifyDirectResult(result, label),
          classifyError: (error) => classifyDirectError(error, label),
          takeInteraction: () => false,
          interaction: () => ({
            state: "unavailable",
            failure: "incompatible",
            reason: `${label} asked for interaction that Bastion cannot answer.`,
          }),
        });
        outcome = run.outcome;
        winner = run.winner;
      }
    } catch (error) {
      outcome = classifyDirectError(error, label);
    }
    return this.#finishTest(connection.id, epoch, {
      ...outcome,
      tools,
      testedAt: new Date().toISOString(),
      ...(winner ? { testRead: winner } : {}),
    });
  }

  /**
   * A linked program entry: the origin file is read again, and the entry runs through the pool
   * only while it still matches what the person reviewed (see OriginDefinitions.resolve).
   */
  async #runOriginTest(
    connection: McpConnection,
    reference: OriginDefinitionReference,
    epoch: number,
  ): Promise<McpConnection> {
    let outcome: ConnectionOutcome;
    let winner: ConnectionTestRead | null = null;
    let tools = connection.tools;
    let label = originConnectionLabel(reference);
    try {
      const pool = this.#direct?.pool;
      const resolved = pool && this.#origins ? await this.#origins.resolve(reference) : null;
      if (!pool || !resolved) {
        outcome = {
          state: "unavailable",
          failure: "incompatible",
          reason: "This build of Bastion cannot run this connection.",
        };
      } else if (resolved.kind === "blocked") {
        await pool.close(connection.id);
        outcome = resolved.outcome;
      } else {
        label = resolved.label;
        const target = resolved.target;
        // Once stopped, a read never opens a client again (a local command would outlive the app).
        const open = () => {
          if (this.#stale(epoch)) throw new ConnectionsClosedError();
        };
        open();
        const listed = await pool.listTools(connection.id, target);
        const saved = new Set(connection.tools.map((tool) => tool.name));
        const current = listed.tools.filter((tool) => saved.has(tool.name));
        if (current.length) tools = current.map(toConnectionTool);
        const caller = this.#poolCaller(connection.id, target, label);
        const run = await this.#tryCandidates(connection, tools, {
          ...caller,
          call: async (tool, args) => {
            open();
            return caller.call(tool, args);
          },
        });
        outcome = run.outcome;
        winner = run.winner;
      }
    } catch (error) {
      outcome = classifyDirectError(error, label);
      if (outcome.state === "needs-connect") outcome = originAuthOutcome(label);
    }
    return this.#finishTest(connection.id, epoch, {
      ...outcome,
      tools,
      testedAt: new Date().toISOString(),
      ...(winner ? { testRead: winner } : {}),
    });
  }

  #poolCaller(id: string, target: DirectPoolTarget, label: string): CandidateCaller {
    const pool = this.#direct?.pool as DirectClientPool;
    return {
      label,
      call: (tool, args) => pool.callTool(id, target, tool, args),
      classifyResult: (result) => classifyDirectResult(result, label),
      classifyError: (error) => {
        const outcome = classifyDirectError(error, label);
        return outcome.state === "needs-connect" ? originAuthOutcome(label) : outcome;
      },
      takeInteraction: () => false,
      interaction: () => ({
        state: "unavailable",
        failure: "incompatible",
        reason: `${label} asked for interaction that Bastion cannot answer.`,
      }),
    };
  }

  #codexCaller(server: string): CandidateCaller {
    return {
      label: server,
      call: (tool, args) => this.#bridge.callTool(server, tool, args),
      classifyResult: (result) => classifyCallResult(result, server),
      classifyError: (error) => classifyCallError(error, server),
      takeInteraction: () => this.#bridge.takeElicitation(server),
      interaction: () => needsOriginInteraction(server),
    };
  }

  /**
   * Tries the connection's test reads in order and stops at the first that succeeds. A tool error,
   * rejected arguments or a tool the server no longer offers moves on to the next one; sign-in,
   * interaction, transport and compatibility failures stop at once, because another tool would
   * only hide them. When every read fails, the last reason is kept and the tools tried are named.
   */
  async #tryCandidates(
    connection: McpConnection,
    tools: readonly ConnectionTool[],
    caller: CandidateCaller,
  ): Promise<{ outcome: ConnectionOutcome; winner: ConnectionTestRead | null }> {
    const server = caller.label;
    const testRead = connection.testRead;
    // Records saved before Bastion picked test reads have no candidates: their testRead is the one.
    const candidates = testRead
      ? [
          testRead,
          ...(connection.testCandidates ?? []).filter((item) => item.tool !== testRead.tool),
        ]
      : [];
    if (!candidates.length) {
      return {
        outcome: { state: "unavailable", failure: "no-test-read", reason: NO_TEST_READ_REASON },
        winner: null,
      };
    }
    const tried: string[] = [];
    let outcome: ConnectionOutcome | null = null;
    for (const candidate of candidates) {
      tried.push(candidate.tool);
      if (!tools.some((tool) => tool.name === candidate.tool)) {
        outcome = {
          state: "unavailable",
          failure: "not-found",
          reason: `${server} no longer offers the test tool ${candidate.tool}.`,
        };
        continue;
      }
      caller.takeInteraction();
      try {
        outcome = caller.classifyResult(await caller.call(candidate.tool, candidate.arguments));
      } catch (error) {
        outcome = caller.classifyError(error);
      }
      if (outcome.state === "available") return { outcome, winner: candidate };
      if (caller.takeInteraction()) {
        return { outcome: caller.interaction(), winner: null };
      }
      // A call that fails as not-found means Codex no longer lists the server: no other tool
      // of it can answer either.
      if (outcome.failure === "not-found") return { outcome, winner: null };
      if (!NEXT_CANDIDATE_FAILURES.has(outcome.failure)) return { outcome, winner: null };
    }
    const last = outcome ?? notFound(server);
    return {
      outcome:
        tried.length > 1
          ? {
              ...last,
              reason: `${(last.reason ?? "").replace(/\.?\s*$/, ".")} Tried: ${tried.join(", ")}.`,
            }
          : last,
      winner: null,
    };
  }

  async handleTool(params: DynamicToolCallParams): Promise<DynamicToolResult> {
    if (this.#closed) return textResult(false, CLOSING_RESULT);
    if (params.tool === "list_connections") {
      const args = isRecord(params.arguments) ? params.arguments : {};
      const only = typeof args.connectionId === "string" ? args.connectionId : "";
      if (only) {
        const connection = this.#store.get(only);
        if (!connection) {
          return textResult(false, `Unknown connection: ${only}. Use list_connections.`);
        }
        return textResult(true, listText([connection], LIST_BUDGET_CHARS, true));
      }
      return textResult(true, listText(this.#store.list(), LIST_BUDGET_CHARS, false));
    }
    if (params.tool === "describe_connection_tool") {
      const args = isRecord(params.arguments) ? params.arguments : {};
      const connectionId = typeof args.connectionId === "string" ? args.connectionId : "";
      const toolName = typeof args.tool === "string" ? args.tool : "";
      const connection = this.#store.get(connectionId);
      if (!connection) {
        return textResult(
          false,
          `Unknown connection: ${connectionId || "(missing)"}. Use list_connections.`,
        );
      }
      const found = connection.tools.find((tool) => tool.name === toolName);
      if (!found) {
        return textResult(
          false,
          `Connection ${connection.name} has no tool named ${toolName || "(missing)"}. Use list_connections with this connectionId.`,
        );
      }
      return textResult(true, describeText(connection, found));
    }
    if (params.tool !== "call_connection_tool") {
      return textResult(false, `Unsupported ${BASTION_CONNECTIONS_NAMESPACE} tool: ${params.tool}`);
    }
    const args = isRecord(params.arguments) ? params.arguments : {};
    const connectionId = typeof args.connectionId === "string" ? args.connectionId : "";
    const toolName = typeof args.tool === "string" ? args.tool : "";
    const connection = this.#store.get(connectionId);
    if (!connection) {
      return textResult(
        false,
        `Unknown connection: ${connectionId || "(missing)"}. Use list_connections.`,
      );
    }
    if (!connection.tools.some((tool) => tool.name === toolName)) {
      const app =
        connection.reference.kind === "origin-app-server" ? connection.reference.app : undefined;
      return textResult(
        false,
        app
          ? `Connection ${connection.name} is limited to ${app.name} and ${toolName || "(missing)"} is not one of its tools. Use a tool from list_connections.`
          : `Connection ${connection.name} has no tool named ${toolName || "(missing)"}.`,
      );
    }
    if (connection.reference.kind === "direct") {
      return this.#callDirect(
        connection,
        connection.reference,
        toolName,
        isRecord(args.arguments) ? args.arguments : {},
      );
    }
    if (connection.reference.kind === "origin-definition") {
      return this.#callOrigin(
        connection,
        connection.reference,
        toolName,
        isRecord(args.arguments) ? args.arguments : {},
      );
    }
    const server = connection.reference.server;
    let result: McpCallResult;
    try {
      result = await this.#bridge.callTool(
        server,
        toolName,
        isRecord(args.arguments) ? args.arguments : {},
      );
    } catch (error) {
      const outcome = classifyCallError(error, server);
      if (outcome.failure === "invalid-arguments") {
        return textResult(false, rejectedArguments(redactError(error)));
      }
      return textResult(false, outcome.reason ?? redactError(error));
    }
    if (result.isError) {
      const text = firstText(result);
      if (isInvalidArguments(text)) return textResult(false, rejectedArguments(redactText(text)));
      const outcome = classifyCallResult(result, server);
      return textResult(false, outcome.reason ?? "The tool reported an error.");
    }
    // The content is what the agent asked for, so it is returned as-is; only errors are masked.
    return { success: true, contentItems: callContentItems(result) };
  }

  async #callDirect(
    connection: McpConnection,
    reference: DirectReference,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<DynamicToolResult> {
    const label = directLabel(reference);
    if (!this.#direct) {
      return textResult(false, `Bastion cannot run ${connection.name} in this build.`);
    }
    const epoch = this.#epoch;
    let result: McpCallResult;
    try {
      const target = await this.#directTarget(connection.id, reference);
      // Stopped while the address was read from the vault: nothing connects or starts.
      if (this.#closed) return textResult(false, CLOSING_RESULT);
      result = await this.#direct.pool.callTool(connection.id, target, toolName, args);
    } catch (error) {
      // Cut off by closing: that says nothing about the server, and nothing is written after stop.
      if (this.#closed) return textResult(false, CLOSING_RESULT);
      const outcome = classifyDirectError(error, label);
      if (outcome.failure === "invalid-arguments") {
        return textResult(false, rejectedArguments(scrubText(redactError(error))));
      }
      if (outcome.state === "needs-connect") {
        // The saved access stopped working: the list shows it until the person connects again
        // (unless the clients were stopped meanwhile, which says nothing about the access).
        if (!this.#stale(epoch)) {
          await this.#store.setState(connection.id, outcome).catch(() => undefined);
          this.#emit();
        }
        return textResult(
          false,
          `${outcome.reason} Ask the user to open Connections and connect ${connection.name} again.`,
        );
      }
      if (outcome.failure === "transport" && !wasNotSent(error)) {
        return textResult(false, `${UNCERTAIN_RESULT} (${outcome.reason})`);
      }
      return textResult(false, outcome.reason ?? "The call failed.");
    }
    if (result.isError) {
      const text = firstText(result);
      if (isInvalidArguments(text)) return textResult(false, rejectedArguments(redactText(text)));
      const outcome = classifyDirectResult(result, label);
      return textResult(false, outcome.reason ?? "The tool reported an error.");
    }
    return { success: true, contentItems: callContentItems(result) };
  }

  /**
   * Calls a tool of a linked program entry, after reading the origin file again: a changed,
   * removed or secret-bearing entry never runs, and the list shows why.
   */
  async #callOrigin(
    connection: McpConnection,
    reference: OriginDefinitionReference,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<DynamicToolResult> {
    const pool = this.#direct?.pool;
    if (!pool || !this.#origins) {
      return textResult(false, `Bastion cannot run ${connection.name} in this build.`);
    }
    const epoch = this.#epoch;
    const resolved = await this.#origins.resolve(reference);
    if (this.#closed) return textResult(false, CLOSING_RESULT);
    if (resolved.kind === "blocked") {
      await pool.close(connection.id);
      const outcome = resolved.outcome;
      if (this.#stale(epoch)) return textResult(false, CLOSING_RESULT);
      await this.#store.setState(connection.id, outcome).catch(() => undefined);
      this.#emit();
      return textResult(
        false,
        `${outcome.reason ?? "This connection cannot run now."} Ask the user to open Connections.`,
      );
    }
    const label = resolved.label;
    let result: McpCallResult;
    try {
      result = await pool.callTool(connection.id, resolved.target, toolName, args);
    } catch (error) {
      const outcome = classifyDirectError(error, label);
      if (outcome.failure === "invalid-arguments") {
        return textResult(false, rejectedArguments(scrubText(redactError(error))));
      }
      if (outcome.state === "needs-connect") {
        const auth = originAuthOutcome(label);
        if (!this.#stale(epoch)) {
          await this.#store.setState(connection.id, auth).catch(() => undefined);
          this.#emit();
        }
        return textResult(false, auth.reason ?? "The origin needs sign-in.");
      }
      if (outcome.failure === "transport" && !wasNotSent(error)) {
        return textResult(false, `${UNCERTAIN_RESULT} (${outcome.reason})`);
      }
      return textResult(false, outcome.reason ?? "The call failed.");
    }
    if (result.isError) {
      const text = firstText(result);
      if (isInvalidArguments(text)) return textResult(false, rejectedArguments(redactText(text)));
      const outcome = classifyDirectResult(result, label);
      return textResult(false, outcome.reason ?? "The tool reported an error.");
    }
    return { success: true, contentItems: callContentItems(result) };
  }

  #emit(): void {
    this.#onChanged(this.#store.list());
  }
}

/** A linked program entry that now needs sign-in: it renews at its origin, not in Bastion. */
function originAuthOutcome(label: string): ConnectionOutcome {
  return {
    state: "needs-origin-auth",
    failure: "authorization",
    reason: `${label} needs sign-in at its origin. Sign in there, or set it up directly in Bastion.`,
  };
}

function directLabel(reference: DirectReference): string {
  return reference.transport === "stdio" ? commandLabel(reference) : hostLabel(reference.url);
}

function rejectedArguments(message: string): string {
  return `The tool rejected its arguments: ${message.slice(0, 500)}. Check the tool's inputSchema with describe_connection_tool and call it again.`;
}

/** The most characters list_connections returns, well under the agents' tool-result limits. */
export const LIST_BUDGET_CHARS = 40_000;

/** describe_connection_tool's answer, at most DESCRIBE_BUDGET_CHARS long. */
export const DESCRIBE_BUDGET_CHARS = 40_000;

export function describeText(connection: McpConnection, tool: ConnectionTool): string {
  const head = { connectionId: connection.id, name: connection.name, state: connection.state };
  const full = JSON.stringify({
    ...head,
    tool: {
      name: tool.name,
      description: tool.description,
      ...(tool.writes ? { writes: true } : {}),
      inputSchema: tool.inputSchema ?? { type: "object" },
    },
  });
  if (full.length <= DESCRIBE_BUDGET_CHARS) return full;
  // Too long for one answer: the description and schema are cut, and the cut is said.
  const note = `Truncated: this tool's description and input schema are longer than ${DESCRIBE_BUDGET_CHARS} characters. The schema below is its JSON text, cut; pass only the inputs you can read here.`;
  const description = (tool.description ?? "").slice(0, 4_000);
  const schema = JSON.stringify(tool.inputSchema ?? { type: "object" });
  const shell = JSON.stringify({
    ...head,
    note,
    tool: {
      name: tool.name,
      description,
      ...(tool.writes ? { writes: true } : {}),
      inputSchemaText: "",
    },
  });
  // JSON escaping can grow the text; shrink until the answer fits.
  let room = Math.max(0, DESCRIBE_BUDGET_CHARS - shell.length);
  for (;;) {
    const text = JSON.stringify({
      ...head,
      note,
      tool: {
        name: tool.name,
        description,
        ...(tool.writes ? { writes: true } : {}),
        inputSchemaText: schema.slice(0, room),
      },
    });
    if (text.length <= DESCRIBE_BUDGET_CHARS || room === 0) return text;
    room = Math.max(0, room - (text.length - DESCRIBE_BUDGET_CHARS));
  }
}

function samePatch(
  current: Pick<ConnectionStatePatch, "state" | "failure" | "reason">,
  patch: Pick<ConnectionStatePatch, "state" | "failure" | "reason">,
): boolean {
  return (
    current.state === patch.state &&
    current.failure === patch.failure &&
    current.reason === patch.reason
  );
}

function patchOf(connection: McpConnection): ConnectionStatePatch {
  return { state: connection.state, failure: connection.failure, reason: connection.reason };
}
/** A tool description in the list is cut to this many characters. */
const LIST_DESCRIPTION_CHARS = 160;

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function requiredInputs(schema: Record<string, unknown> | undefined): string[] {
  if (!schema || !Array.isArray(schema.required)) return [];
  return schema.required.filter((key): key is string => typeof key === "string");
}

function connectionSummary(connection: McpConnection): Record<string, unknown> {
  return {
    connectionId: connection.id,
    name: connection.name,
    origin: connection.origin,
    state: connection.state,
    ...(connection.reason ? { reason: connection.reason } : {}),
    ...(connection.reference.kind === "origin-app-server" && connection.reference.app
      ? { app: connection.reference.app.name }
      : {}),
    ...(connection.reference.kind === "direct"
      ? { address: directAddress(connection.reference) }
      : {}),
    ...(connection.reference.kind === "origin-definition"
      ? { program: originConnectionLabel(connection.reference) }
      : {}),
  };
}

function toolSummary(tool: ConnectionTool): Record<string, unknown> {
  const required = requiredInputs(tool.inputSchema);
  return {
    name: tool.name,
    description: oneLine(tool.description ?? "", LIST_DESCRIPTION_CHARS),
    ...(tool.writes ? { writes: true } : {}),
    ...(required.length ? { required } : {}),
  };
}

/**
 * The compact list agents read: no input schemas (describe_connection_tool returns one), short
 * descriptions, and at most about `budget` characters. Every connection that fits is listed first;
 * the room left is shared fairly among their tools. Tools past a connection's share are left out
 * (their count stays), with a note on how to read the rest.
 */
export function listText(
  connections: readonly McpConnection[],
  budget: number,
  single: boolean,
): string {
  // Room kept for the wrapper and the notes.
  let room = budget - 600;
  const summaries: Record<string, unknown>[] = [];
  for (const connection of connections) {
    const summary = connectionSummary(connection);
    const size = JSON.stringify(summary).length + 64;
    if (size > room) break;
    summaries.push(summary);
    room -= size;
  }
  const omitted = connections.length - summaries.length;
  let toolsCut = false;
  const entries = summaries.map((summary, index) => {
    const connection = connections[index] as McpConnection;
    const share = Math.floor(room / (summaries.length - index));
    const tools: Record<string, unknown>[] = [];
    let size = 0;
    for (const tool of connection.tools) {
      const item = toolSummary(tool);
      const length = JSON.stringify(item).length + 1;
      if (size + length > share) break;
      tools.push(item);
      size += length;
    }
    room -= size;
    if (tools.length === connection.tools.length) return { ...summary, tools };
    toolsCut = true;
    return {
      ...summary,
      tools,
      toolsOmitted: connection.tools.length - tools.length,
    };
  });
  const notes: string[] = [];
  if (toolsCut) {
    notes.push(
      single
        ? "Some tools were left out to keep this answer short; use describe_connection_tool with a tool name you know."
        : "Some tools were left out to keep this answer short; call list_connections with a connectionId to list that connection's tools.",
    );
  }
  if (omitted) {
    notes.push(`${omitted} more connection(s) were left out to keep this answer short.`);
  }
  notes.push("Use describe_connection_tool for a tool's full input schema before calling it.");
  return JSON.stringify({ connections: entries, note: notes.join(" ") });
}

function textResult(success: boolean, text: string): DynamicToolResult {
  return { success, contentItems: [{ type: "inputText", text }] };
}

/**
 * A tool's filler text that carries no data, such as Codex Apps' "Action completed": "Action
 * completed", "Success", "OK", "Done" and the like, case-insensitive, with an optional period.
 * An empty text counts too.
 */
const GENERIC_ACK =
  /^(?:(?:the\s+)?(?:action|request|operation|call|tool\s+call)\s+)?(?:completed|succeeded|done|ok|okay|success(?:ful)?)?(?:\s+successfully)?[.!]?$/i;

function callContentItems(result: McpCallResult): DynamicToolResult["contentItems"] {
  const items: DynamicToolResult["contentItems"] = [];
  for (const item of result.content) {
    if (!isRecord(item)) continue;
    if (item.type === "text" && typeof item.text === "string") {
      items.push({ type: "inputText", text: item.text });
    } else if (
      item.type === "image" &&
      typeof item.data === "string" &&
      typeof item.mimeType === "string"
    ) {
      items.push({ type: "inputImage", imageUrl: `data:${item.mimeType};base64,${item.data}` });
    } else if (item.type === "resource" && isRecord(item.resource)) {
      const text = item.resource.text;
      items.push({
        type: "inputText",
        text: typeof text === "string" ? text : JSON.stringify(item.resource),
      });
    } else {
      items.push({ type: "inputText", text: JSON.stringify(item) });
    }
  }
  // Codex Apps answers with a short text ("Action completed") and puts the data in
  // structuredContent. The data is always forwarded as its own first item, so an agent that
  // parses the first item gets JSON. When every text is only a generic acknowledgement, the texts
  // are dropped and the JSON is the whole answer (images and other items stay).
  if (result.structuredContent !== undefined) {
    const data = { type: "inputText" as const, text: JSON.stringify(result.structuredContent) };
    const isText = (item: DynamicToolResult["contentItems"][number]) => item.type === "inputText";
    const genericOnly = items.every(
      (item) => item.type !== "inputText" || GENERIC_ACK.test(item.text.trim()),
    );
    return [data, ...(genericOnly ? items.filter((item) => !isText(item)) : items)];
  }
  if (items.length === 0)
    items.push({ type: "inputText", text: "(The tool returned no content.)" });
  return items;
}
