import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type {
  ConnectionPreview,
  DirectAddSnapshot,
  DirectAddStage,
  DirectAuth,
  DirectCommandView,
  DirectConfirmResult,
  DirectHttpTransport,
  DirectReference,
  DirectSecretInput,
  McpConnection,
} from "../../shared/ipc";
import { toConnectionTool } from "./codex-origin";
import {
  type CommandSpec,
  CommandSpecError,
  INLINE_SECRET_MESSAGE,
  parseCommand,
} from "./command-spec";
import type { ConnectionStore } from "./connection-store";
import type {
  DirectClientPool,
  DirectHttpTarget,
  DirectPoolTarget,
  DirectStdioTarget,
  DirectToolList,
} from "./direct-client";
import { classifyDirectError, scrubText } from "./direct-errors";
import {
  type BrowserLoginOptions,
  DirectLoginError,
  DirectNoRegistrationError,
  DirectRegistrationRefusedError,
  loginWithBrowser,
  type OAuthSecret,
  oauthScrubValues,
} from "./direct-oauth";
import { type OAuthDiscovery, type ProbeResult, probeServer } from "./direct-probe";
import { addressSecretId, type DirectSecret, type DirectSecretStore } from "./direct-secrets";
import {
  addressFingerprint,
  DirectTargetError,
  type FetchFn,
  guardedFetch,
  isLocalTarget,
  normalizeTarget,
} from "./direct-url";
import { redactText } from "./redact";
import { hasWriteName, pickTestCandidates } from "./test-candidates";

export interface DirectFlowDeps {
  pool: DirectClientPool;
  secrets: DirectSecretStore;
  store: ConnectionStore;
  /** The underlying fetch for the probe (Electron's net.fetch in the app). */
  fetch?: FetchFn;
  probe?: typeof probeServer;
  /** Opens the sign-in page in the default browser (shell.openExternal in the app). */
  openExternal?: (url: string) => Promise<void>;
  /** The browser sign-in (tests may replace its timeout through loginOptions). */
  login?: (url: string, options: BrowserLoginOptions) => Promise<OAuthSecret>;
  loginOptions?: Pick<BrowserLoginOptions, "timeoutMs" | "onListening" | "version">;
  onChanged: (flow: DirectAddSnapshot | null) => void;
  /** A connection was saved: emit the list, then run its test read. */
  onSaved: (connection: McpConnection) => void;
}

interface HttpPlan {
  url: string;
  /** The address as shown and saved: url with any secret path segment masked. */
  display: string;
  /** Whether the address carries a credential in its path (kept only in the vault). */
  secretAddress: boolean;
  local: boolean;
  transport: DirectHttpTransport;
  auth: DirectAuth;
  header?: string;
  /** What the server's challenge said about its sign-in; the login starts from it. */
  oauth?: OAuthDiscovery;
}

interface FlowState {
  flowId: string;
  stage: DirectAddStage;
  target: string;
  kind: "http" | "command" | null;
  explanation: string | null;
  error: string | null;
  canUseKey: boolean;
  reconnectOf: string | null;
  http: HttpPlan | null;
  /** The local command (a command flow). */
  command: CommandSpec | null;
  /** The key, sign-in or environment values; kept in memory only until save or cancel. */
  pending: DirectSecret | null;
  /** The raw key or values, to scrub from any error text. */
  scrub: string[];
  /** Secret path segments of the address, to scrub from any text. */
  addressScrub: string[];
  listed: DirectToolList | null;
  preview: ConnectionPreview | null;
  abort: AbortController;
  /** The browser sign-in in progress; a new sign-in or a key aborts it. */
  login: { abort: AbortController; done: Promise<unknown> } | null;
  /** An address the person has yet to let Bastion contact (an assistant's local proposal). */
  staged: Extract<ReturnType<typeof normalizeTarget>, { kind: "http" }> | null;
  /** Set by cancel: a save in progress then undoes what it wrote. */
  cancelled: boolean;
  /** The save in progress; cancel waits for it, so nothing is saved once cancel returns. */
  saving: Promise<unknown> | null;
}

const MAX_KEY_LENGTH = 8_192;
const HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
/** Headers the MCP transport sets itself; a key never goes in them. */
const RESERVED_HEADERS = new Set([
  "accept",
  "content-type",
  "content-length",
  "host",
  "connection",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
  "cookie",
  "transfer-encoding",
]);

export const OPEN_EXPLANATION =
  "This server answers without any sign-in: anyone who can reach it can use it. Confirm to see its tools.";
export const KEY_EXPLANATION =
  "This server asks for an access key. Enter it in the secure field; Bastion keeps it in this computer's secure storage.";
export const LOGIN_EXPLANATION =
  "This server signs in through the browser. You can also use an access key if the service gives you one.";
export const NO_REGISTRATION_EXPLANATION =
  "This server signs in through the browser but does not let Bastion register itself. Either the service needs an app you create on its site (a later version of Bastion supports that), or it only accepts clients its vendor approved. Nothing was saved. If the service gives you an access key, you can use it instead.";
export const REGISTRATION_REFUSED_EXPLANATION =
  "This server signs in through the browser but refused to register Bastion. Either the service needs an app you create on its site (a later version of Bastion supports that), or it only accepts clients its vendor approved. Nothing was saved. If the service gives you an access key, you can use it instead.";
export const COMMAND_EXPLANATION =
  "Bastion will run this command on this computer, with your permissions, when it lists the tools and whenever an agent uses them. Run only commands you trust.";
export const SECRET_ADDRESS_REFUSED =
  "This address carries a key in its path, and this computer offers no secure storage for it, so Bastion won't save it.";
export const LOCAL_ADDRESS_EXPLANATION =
  "The assistant proposed an address on this computer or your local network. Bastion contacts it only after you continue.";
export const SAVING_CANCELLED = "The add was cancelled while saving; nothing was saved.";
export const LOGIN_NOT_AVAILABLE = "This build of Bastion cannot open the browser to sign in.";
export const LOGIN_NOT_ACCEPTED =
  "The server did not accept the sign-in. Sign in again, or use an access key if the service gives you one.";
export const KEY_REFUSED =
  "The server did not accept this key. Check it (and its header, if the service names one) and try again.";

/**
 * Adds a server configured directly in Bastion, one flow at a time: probe the address, ask for
 * what it needs (nothing, a key), list its tools into a preview, then save on confirmation. A key
 * stays in memory until save; cancel at any step leaves nothing saved.
 */
export class DirectAddFlow {
  readonly #deps: DirectFlowDeps;
  #flow: FlowState | null = null;

  constructor(deps: DirectFlowDeps) {
    this.#deps = deps;
  }

  snapshot(): DirectAddSnapshot | null {
    return this.#flow ? this.#snapshot(this.#flow) : null;
  }

  /**
   * Starts a flow for a typed address; a flow in progress is cancelled first. With
   * confirmLocal (an assistant's proposal), an address on this computer or the local network is
   * not contacted until the person continues in the dialog.
   */
  async start(
    text: string,
    reconnectOf: string | null = null,
    options: { confirmLocal?: boolean } = {},
  ): Promise<DirectAddSnapshot> {
    if (this.#flow) await this.cancel(this.#flow.flowId);
    const flow: FlowState = {
      flowId: `direct_${randomUUID()}`,
      stage: "probing",
      target: typeof text === "string" ? text.trim().slice(0, 2_000) : "",
      kind: null,
      explanation: null,
      error: null,
      canUseKey: false,
      reconnectOf,
      http: null,
      command: null,
      pending: null,
      scrub: [],
      addressScrub: [],
      listed: null,
      preview: null,
      abort: new AbortController(),
      login: null,
      staged: null,
      cancelled: false,
      saving: null,
    };
    this.#flow = flow;
    let target: ReturnType<typeof normalizeTarget>;
    try {
      target = normalizeTarget(text);
    } catch (error) {
      // What was typed may hold a credential: the snapshot keeps only a masked copy.
      flow.target = redactText(flow.target);
      flow.stage = "failed";
      flow.error =
        error instanceof DirectTargetError ? error.message : "Bastion could not read this address.";
      return this.#emit(flow);
    }
    if (target.kind === "command") {
      flow.kind = "command";
      try {
        flow.command = parseCommand(target.text);
      } catch (error) {
        flow.stage = "failed";
        if (error instanceof CommandSpecError) {
          flow.target = error.display;
          flow.error = error.message;
        } else {
          flow.target = redactText(flow.target);
          flow.error = "Bastion could not read this command.";
        }
        return this.#emit(flow);
      }
      // Nothing runs yet: the person sees the whole command first and confirms it.
      flow.target = flow.command.commandLine;
      flow.stage = "confirm-command";
      flow.explanation = COMMAND_EXPLANATION;
      return this.#emit(flow);
    }
    flow.kind = "http";
    flow.target = target.display;
    if (target.secrets.length) {
      flow.addressScrub = [target.url, ...target.secrets];
      if (!this.#deps.secrets.canStore()) {
        flow.stage = "failed";
        flow.error = SECRET_ADDRESS_REFUSED;
        return this.#emit(flow);
      }
    }
    if (options.confirmLocal && target.local) {
      flow.staged = target;
      flow.stage = "confirm-address";
      flow.explanation = LOCAL_ADDRESS_EXPLANATION;
      return this.#emit(flow);
    }
    return this.#probe(flow, target);
  }

  /** Probes the address and moves the flow to what the server needs. */
  async #probe(
    flow: FlowState,
    target: Extract<ReturnType<typeof normalizeTarget>, { kind: "http" }>,
  ): Promise<DirectAddSnapshot> {
    flow.stage = "probing";
    flow.explanation = null;
    flow.error = null;
    this.#emit(flow);
    const probe = this.#deps.probe ?? probeServer;
    const label = hostLabel(target.url);
    const result = await probe(target.url, {
      fetch: guardedFetch({ allowLocal: target.local, fetch: this.#deps.fetch }),
      local: target.local,
      label,
      signal: flow.abort.signal,
    });
    if (this.#flow !== flow) return this.#snapshot(flow);
    this.#applyProbe(
      flow,
      {
        url: target.url,
        display: target.display,
        secretAddress: target.secrets.length > 0,
        local: target.local,
      },
      result,
    );
    return this.#emit(flow);
  }

  /** Takes a key from the secure field and lists the server's tools with it. */
  async submitSecret(flowId: string, input: DirectSecretInput): Promise<DirectAddSnapshot> {
    const flow = this.#require(flowId);
    if (flow.command) return this.#submitEnv(flow, flow.command, input);
    if (
      !flow.http ||
      !flow.canUseKey ||
      !["needs-key", "needs-login", "waiting-browser", "explained"].includes(flow.stage)
    ) {
      throw new Error("This step does not take a key.");
    }
    flow.error = null;
    const refusal = this.#deps.secrets.refusal();
    if (refusal) {
      flow.error = refusal;
      return this.#emit(flow);
    }
    // A key instead of the browser sign-in still open: that sign-in stops first.
    if (flow.stage === "waiting-browser") {
      await this.#stopLogin(flow);
      if (this.#flow !== flow) return this.#snapshot(flow);
      flow.stage = "needs-login";
    }
    const raw = typeof input?.value === "string" ? input.value.trim() : "";
    if (!raw) {
      flow.error = "Enter the access key.";
      return this.#emit(flow);
    }
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a key with control characters cannot be a header value.
    if (raw.length > MAX_KEY_LENGTH || /[\u0000-\u001f\u007f]/.test(raw)) {
      flow.error = "This key cannot be sent as a header; check that it was pasted whole.";
      return this.#emit(flow);
    }
    const header = typeof input?.header === "string" ? input.header.trim() : "";
    if (header && (!HEADER_NAME.test(header) || RESERVED_HEADERS.has(header.toLowerCase()))) {
      flow.error = "Enter a valid header name, such as X-API-Key, or leave it empty.";
      return this.#emit(flow);
    }
    const custom = header && header.toLowerCase() !== "authorization" ? header : null;
    flow.pending = custom
      ? { kind: "key", header: custom, value: raw }
      : {
          kind: "key",
          header: "Authorization",
          value: /^bearer\s/i.test(raw) ? raw : `Bearer ${raw}`,
        };
    flow.scrub = [raw];
    flow.http = {
      ...flow.http,
      auth: "key",
      ...(custom ? { header: custom } : { header: undefined }),
    };
    return this.#list(flow);
  }

  /**
   * Takes environment values for a local command from the secure field. They stay in memory until
   * save; nothing runs until the person confirms the command.
   */
  #submitEnv(flow: FlowState, command: CommandSpec, input: DirectSecretInput): DirectAddSnapshot {
    if (flow.stage !== "confirm-command" || !command.envNames.length) {
      throw new Error("This step does not take environment values.");
    }
    flow.error = null;
    const refusal = this.#deps.secrets.refusal();
    if (refusal) {
      flow.error = refusal;
      return this.#emit(flow);
    }
    const env = input?.env;
    if (!env || typeof env !== "object" || !Object.keys(env).length) {
      flow.error = `Enter ${command.envNames.join(", ")} in the secure field.`;
      return this.#emit(flow);
    }
    const values: Record<string, string> =
      flow.pending?.kind === "env" ? { ...flow.pending.values } : {};
    for (const [name, value] of Object.entries(env)) {
      if (!command.envNames.includes(name)) {
        flow.error = `The command does not declare ${name.slice(0, 64)}; add ${name.slice(0, 64)}= before the command to give it a value.`;
        return this.#emit(flow);
      }
      if (typeof value !== "string" || !value) {
        flow.error = `Enter a value for ${name}.`;
        return this.#emit(flow);
      }
      if (value.length > MAX_KEY_LENGTH || value.includes("\u0000")) {
        flow.error = `The value of ${name} cannot be passed to the command; check that it was pasted whole.`;
        return this.#emit(flow);
      }
      values[name] = value;
    }
    flow.pending = { kind: "env", values };
    flow.scrub = Object.values(values);
    return this.#emit(flow);
  }

  /**
   * Signs in through the browser: a fresh client registration, the sign-in page in the default
   * browser and a one-shot callback on this computer. The tokens stay in memory until save.
   */
  async login(flowId: string): Promise<DirectAddSnapshot> {
    const flow = this.#require(flowId);
    if (!flow.http || (flow.stage !== "needs-login" && flow.stage !== "waiting-browser")) {
      throw new Error("This step does not sign in.");
    }
    // Signing in again while the browser is open: the earlier attempt stops and its port closes.
    if (flow.stage === "waiting-browser") {
      await this.#stopLogin(flow);
      if (this.#flow !== flow) return this.#snapshot(flow);
      flow.stage = "needs-login";
    }
    flow.error = null;
    const refusal = this.#deps.secrets.refusal();
    if (refusal) {
      flow.error = refusal;
      return this.#emit(flow);
    }
    const openExternal = this.#deps.openExternal;
    if (!openExternal) {
      flow.error = LOGIN_NOT_AVAILABLE;
      return this.#emit(flow);
    }
    const http = flow.http;
    const abort = new AbortController();
    let finished: () => void = () => undefined;
    const attempt = {
      abort,
      done: new Promise<void>((resolve) => {
        finished = resolve;
      }),
    };
    flow.login = attempt;
    flow.stage = "waiting-browser";
    this.#emit(flow);
    let secret: OAuthSecret;
    try {
      secret = await (this.#deps.login ?? loginWithBrowser)(http.url, {
        ...this.#deps.loginOptions,
        ...(http.oauth?.resourceMetadataUrl
          ? { resourceMetadataUrl: http.oauth.resourceMetadataUrl }
          : {}),
        ...(http.oauth?.scope ? { scope: http.oauth.scope } : {}),
        fetch: this.#deps.fetch,
        local: http.local,
        openExternal,
        signal: AbortSignal.any([flow.abort.signal, abort.signal]),
      });
    } catch (error) {
      // Replaced by a new sign-in or a key, or the flow ended: that caller owns the flow now.
      if (this.#flow !== flow || flow.login !== attempt) return this.#snapshot(flow);
      flow.login = null;
      if (
        error instanceof DirectNoRegistrationError ||
        error instanceof DirectRegistrationRefusedError
      ) {
        flow.stage = "explained";
        flow.explanation =
          error instanceof DirectNoRegistrationError
            ? NO_REGISTRATION_EXPLANATION
            : REGISTRATION_REFUSED_EXPLANATION;
        return this.#emit(flow);
      }
      flow.stage = "needs-login";
      flow.error = scrubText(
        error instanceof DirectLoginError || error instanceof DirectTargetError
          ? error.message
          : (classifyDirectError(error, hostLabel(http.url)).reason ??
              "The sign-in did not complete. Try again."),
        flow.addressScrub,
      );
      return this.#emit(flow);
    } finally {
      finished();
    }
    if (this.#flow !== flow || flow.login !== attempt) return this.#snapshot(flow);
    flow.login = null;
    flow.pending = secret;
    flow.scrub = oauthScrubValues(secret);
    flow.http = { ...http, auth: "oauth", header: undefined };
    return this.#list(flow);
  }

  /** Stops the browser sign-in in progress (its callback port closes) and waits for it to end. */
  async #stopLogin(flow: FlowState): Promise<void> {
    const login = flow.login;
    if (!login) return;
    flow.login = null;
    login.abort.abort();
    await login.done;
  }

  /** Confirms an open server (lists its tools) or the preview (saves the connection). */
  async confirm(flowId: string): Promise<DirectConfirmResult> {
    const flow = this.#require(flowId);
    if (flow.stage === "confirm-address" && flow.staged) {
      const target = flow.staged;
      flow.staged = null;
      return { flow: await this.#probe(flow, target), connection: null };
    }
    if (flow.stage === "confirm-open") {
      return { flow: await this.#list(flow), connection: null };
    }
    if (flow.stage === "confirm-command" && flow.command) {
      const values = flow.pending?.kind === "env" ? flow.pending.values : {};
      const missing = flow.command.envNames.filter((name) => !values[name]);
      if (missing.length) {
        flow.error = `Enter ${missing.join(", ")} in the secure field first.`;
        return { flow: this.#emit(flow), connection: null };
      }
      // The command runs for the first time only now, after the person confirmed it.
      return { flow: await this.#list(flow), connection: null };
    }
    if (flow.stage !== "preview" || !flow.listed || (!flow.http && !flow.command)) {
      throw new Error("There is nothing to confirm at this step.");
    }
    return this.#save(flow);
  }

  /** Cancels the flow; its key and listed tools are dropped and nothing is saved. */
  async cancel(flowId: string): Promise<void> {
    const flow = this.#flow;
    if (!flow || flow.flowId !== flowId) return;
    this.#flow = null;
    flow.cancelled = true;
    flow.abort.abort();
    // A save in progress sees the cancel and undoes what it wrote before this returns.
    if (flow.saving) await flow.saving.catch(() => undefined);
    flow.pending = null;
    flow.scrub = [];
    await this.#deps.pool.close(tempId(flow));
    this.#deps.onChanged(null);
  }

  #applyProbe(
    flow: FlowState,
    address: Pick<HttpPlan, "url" | "display" | "secretAddress" | "local">,
    result: ProbeResult,
  ): void {
    const plan = (
      auth: DirectAuth,
      transport: DirectHttpTransport = "streamable-http",
    ): HttpPlan => ({ ...address, transport, auth });
    switch (result.kind) {
      case "open":
        flow.http = plan("open", result.transport);
        flow.stage = "confirm-open";
        flow.explanation = OPEN_EXPLANATION;
        return;
      case "key":
        flow.http = plan("key");
        flow.stage = "needs-key";
        flow.canUseKey = true;
        flow.explanation = KEY_EXPLANATION;
        return;
      case "oauth":
        flow.http = {
          ...plan("oauth"),
          oauth: {
            ...(result.resourceMetadataUrl
              ? { resourceMetadataUrl: result.resourceMetadataUrl }
              : {}),
            ...(result.scope ? { scope: result.scope } : {}),
          },
        };
        flow.stage = "needs-login";
        flow.canUseKey = true;
        flow.explanation = LOGIN_EXPLANATION;
        return;
      case "no-registration":
        flow.http = plan("oauth");
        flow.stage = "explained";
        flow.canUseKey = true;
        flow.explanation = NO_REGISTRATION_EXPLANATION;
        return;
      case "failed":
        flow.stage = "failed";
        flow.error = scrubText(result.reason, flow.addressScrub);
        return;
    }
  }

  /** All values to keep out of any text: the pending secret and the address's secret parts. */
  #scrub(flow: FlowState): string[] {
    return [...flow.scrub, ...flow.addressScrub];
  }

  async #list(flow: FlowState): Promise<DirectAddSnapshot> {
    const target = poolTarget(flow);
    const label = flowLabel(flow);
    const previous = flow.stage;
    flow.stage = "listing";
    flow.error = null;
    this.#emit(flow);
    let listed: DirectToolList;
    try {
      listed = await this.#deps.pool.listTools(tempId(flow), target, {
        secret: flow.pending,
        detect: true,
        // A sign-in renewed while listing is the one to save; its values stay scrubbed too.
        onRenewed: (renewed) => {
          if (this.#flow !== flow || flow.pending?.kind !== "oauth") return;
          flow.pending = renewed;
          flow.scrub = [...new Set([...flow.scrub, ...oauthScrubValues(renewed)])];
        },
      });
    } catch (error) {
      if (this.#flow !== flow) return this.#snapshot(flow);
      await this.#deps.pool.close(tempId(flow));
      const outcome = classifyDirectError(error, label, this.#scrub(flow));
      const auth = flow.http?.auth;
      if (flow.command) {
        // Back to the command: the person can fix a value, or edit the command and start again.
        flow.stage = "confirm-command";
        flow.error = outcome.reason;
      } else if (auth === "oauth") {
        // Back to the sign-in step: the person can sign in again or use a key.
        flow.stage = "needs-login";
        flow.error = outcome.state === "needs-connect" ? LOGIN_NOT_ACCEPTED : outcome.reason;
        flow.pending = null;
        flow.scrub = [];
      } else if (auth === "key") {
        // Stay on the key step: the person can fix the key or try again.
        flow.stage = previous === "listing" ? "needs-key" : previous;
        flow.error = outcome.state === "needs-connect" ? KEY_REFUSED : outcome.reason;
        flow.pending = null;
        flow.scrub = [];
      } else {
        flow.stage = "failed";
        flow.error = outcome.reason;
      }
      return this.#emit(flow);
    }
    if (this.#flow !== flow) return this.#snapshot(flow);
    if (flow.http && listed.transport !== "stdio") {
      flow.http = { ...flow.http, transport: listed.transport };
    }
    flow.listed = listed;
    flow.preview = this.#preview(flow, listed);
    flow.stage = "preview";
    return this.#emit(flow);
  }

  #preview(flow: FlowState, listed: DirectToolList): ConnectionPreview {
    const tools = listed.tools.filter((tool) => tool.name).map(toConnectionTool);
    const candidates = pickTestCandidates(listed.tools);
    const label = flowLabel(flow);
    const command = flow.command;
    const http = flow.http;
    const direct: NonNullable<ConnectionPreview["items"][number]["direct"]> = command
      ? {
          auth: "command",
          transport: "stdio",
          address: command.commandLine,
          package: command.package,
          pinned: command.pinned,
          envNames: [...command.envNames],
        }
      : {
          auth: (http as HttpPlan).auth,
          transport: (http as HttpPlan).transport,
          address: (http as HttpPlan).display,
        };
    return {
      proposalId: flow.flowId,
      origin: "direct",
      via: label,
      items: [
        {
          itemId: "direct",
          name: scrubText(listed.serverName ?? label, this.#scrub(flow)).slice(0, 120),
          server: label,
          app: null,
          tools,
          testRead: candidates[0] ?? null,
          testCandidates: candidates,
          testReadSource: candidates.length ? "bastion" : null,
          needsSignIn: false,
          defaultSelected: true,
          direct,
          writeTools: listed.tools
            .filter((tool) => tool.name && (tool.writes || hasWriteName(tool.name)))
            .map((tool) => tool.name),
        },
      ],
      rejected: [],
    };
  }

  #reference(flow: FlowState): DirectReference {
    const command = flow.command;
    if (command) {
      return {
        kind: "direct",
        transport: "stdio",
        command: command.command,
        args: [...command.args],
        package: command.package,
        envNames: [...command.envNames],
      };
    }
    const http = flow.http as HttpPlan;
    return {
      kind: "direct",
      transport: http.transport,
      // A secret address is saved masked; the full one goes to the vault.
      url: http.display,
      auth: http.auth,
      ...(http.auth === "key" && http.header ? { header: http.header } : {}),
      ...(http.secretAddress ? { secretAddress: addressFingerprint(http.url) } : {}),
    };
  }

  /**
   * Saves the connection: the vault entries first, then the record, so a saved record never lacks
   * its access. A failed record write, or a cancel that arrives meanwhile, puts the previous vault
   * entries (and record) back, so nothing mismatched is left behind.
   */
  async #save(flow: FlowState): Promise<DirectConfirmResult> {
    const item = (flow.preview as ConnectionPreview).items[0];
    if (!item) throw new Error("There is nothing to save.");
    flow.stage = "saving";
    flow.error = null;
    this.#emit(flow);
    const saving = this.#write(flow, item);
    flow.saving = saving;
    try {
      return await saving;
    } finally {
      flow.saving = null;
    }
  }

  async #write(
    flow: FlowState,
    item: ConnectionPreview["items"][number],
  ): Promise<DirectConfirmResult> {
    const reference = this.#reference(flow);
    const store = this.#deps.store;
    const secrets = this.#deps.secrets;
    const existing =
      store.findDirect(reference) ?? (flow.reconnectOf ? store.get(flow.reconnectOf) : null);
    const previous = existing?.reference.kind === "direct" ? existing : null;
    const id = previous ? previous.id : `conn_${randomUUID()}`;
    const http = flow.http;
    const writes: Array<[string, DirectSecret | null]> = [[id, flow.pending]];
    writes.push([addressSecretId(id), http?.secretAddress ? { kind: "url", url: http.url } : null]);
    const before = new Map<string, DirectSecret | null>();
    const restore = async () => {
      for (const [key, value] of before) {
        if (value) await secrets.put(key, value).catch(() => undefined);
        else await secrets.delete(key).catch(() => undefined);
      }
    };
    let connection: McpConnection | null = null;
    try {
      for (const [key, value] of writes) {
        before.set(key, previous ? await secrets.get(key) : null);
        if (flow.cancelled) break;
        if (value) await secrets.put(key, value);
        else await secrets.delete(key);
      }
      if (!flow.cancelled) {
        connection = await store.upsertDirect({
          id,
          name: item.name,
          reference,
          tools: item.tools,
          testRead: item.testRead,
          testCandidates: item.testCandidates,
        });
      }
    } catch (error) {
      await restore();
      if (this.#flow === flow) {
        flow.stage = "preview";
        flow.error = scrubText(
          error instanceof Error ? error.message : "Bastion could not save this connection.",
          this.#scrub(flow),
        );
        this.#emit(flow);
      }
      return { flow: this.#flow === flow ? this.#snapshot(flow) : null, connection: null };
    }
    if (flow.cancelled || !connection) {
      // Cancelled while saving: put back what was there before.
      if (connection) {
        if (previous) {
          await store
            .upsertDirect({
              id,
              name: previous.name,
              reference: previous.reference as DirectReference,
              tools: previous.tools,
              testRead: previous.testRead,
              testCandidates: previous.testCandidates,
            })
            .catch(() => undefined);
        } else {
          await store.remove(id).catch(() => undefined);
        }
      }
      await restore();
      return { flow: null, connection: null };
    }
    this.#flow = null;
    flow.pending = null;
    flow.scrub = [];
    await this.#deps.pool.close(tempId(flow));
    // A client of the old access (or a process of the old command) must not serve the new one.
    await this.#deps.pool.close(connection.id);
    this.#deps.onChanged(null);
    this.#deps.onSaved(connection);
    return { flow: null, connection };
  }

  #require(flowId: string): FlowState {
    const flow = this.#flow;
    if (!flow || flow.flowId !== flowId) {
      throw new Error("This add flow was closed. Start again.");
    }
    return flow;
  }

  #emit(flow: FlowState): DirectAddSnapshot {
    const snapshot = this.#snapshot(flow);
    if (this.#flow === flow) this.#deps.onChanged(snapshot);
    return snapshot;
  }

  #snapshot(flow: FlowState): DirectAddSnapshot {
    return {
      flowId: flow.flowId,
      stage: flow.stage,
      target: flow.target,
      kind: flow.kind,
      explanation: flow.explanation,
      error: flow.error,
      canUseKey: flow.canUseKey,
      secretStorageUnavailable:
        (flow.canUseKey ||
          flow.addressScrub.length > 0 ||
          (flow.command?.envNames.length ?? 0) > 0) &&
        !this.#deps.secrets.canStore(),
      preview: flow.preview ? structuredClone(flow.preview) : null,
      reconnectOf: flow.reconnectOf,
      command: flow.command ? commandView(flow.command) : null,
    };
  }
}

/**
 * Whether a typed address or command carries a credential: something redactText would mask, a
 * user name or password, a credential-looking query parameter, a secret path segment, or an inline
 * secret value in a command. Such a target must come only from the person's own field, never
 * through the assistant.
 */
export function targetCarriesSecret(text: string): boolean {
  let target: ReturnType<typeof normalizeTarget>;
  try {
    target = normalizeTarget(text);
  } catch (error) {
    return (
      error instanceof DirectTargetError &&
      /user name or password|looks like a credential/.test(error.message)
    );
  }
  if (target.kind === "http") return target.secrets.length > 0 || redactText(text) !== text;
  // A command is checked word by word (redactText would take "NAME= npx" for a value).
  try {
    parseCommand(target.text);
  } catch (error) {
    return error instanceof CommandSpecError && error.message === INLINE_SECRET_MESSAGE;
  }
  return false;
}

function tempId(flow: FlowState): string {
  return `flow:${flow.flowId}`;
}

function commandView(spec: CommandSpec): DirectCommandView {
  return {
    commandLine: spec.commandLine,
    command: spec.command,
    args: [...spec.args],
    runner: spec.runner,
    package: spec.package ? { ...spec.package } : null,
    pinned: spec.pinned,
    envNames: [...spec.envNames],
  };
}

/** What the pool runs or reaches for a flow. */
function poolTarget(flow: FlowState): DirectPoolTarget {
  if (flow.command) return toStdioTarget(flow.command);
  if (!flow.http) throw new Error("This flow has no address.");
  return toTarget(flow.http);
}

/** The name a flow's server goes by in reasons: its host, or its command's package. */
function flowLabel(flow: FlowState): string {
  if (flow.command) return commandLabel(flow.command);
  return flow.http ? hostLabel(flow.http.url) : "the server";
}

/** The name a local command goes by: its package, or the program. */
export function commandLabel(spec: { command: string; package: { name: string } | null }): string {
  return spec.package?.name ?? basename(spec.command);
}

/** A local command (a stdio reference or a parsed command) as the pool runs it. */
export function toStdioTarget(spec: {
  command: string;
  args: string[];
  envNames: string[];
  package: { name: string } | null;
}): DirectStdioTarget {
  return {
    transport: "stdio",
    command: spec.command,
    args: [...spec.args],
    envNames: [...spec.envNames],
    label: commandLabel(spec),
  };
}

/** A direct HTTP reference (or plan) as the pool reaches it. */
export function toTarget(plan: {
  url: string;
  transport: DirectHttpTransport;
  auth: DirectAuth;
  header?: string;
}): DirectHttpTarget {
  let local = false;
  try {
    local = isLocalTarget(new URL(plan.url).hostname);
  } catch {
    local = false;
  }
  return {
    url: plan.url,
    transport: plan.transport,
    auth: plan.auth,
    ...(plan.header ? { header: plan.header } : {}),
    local,
  };
}

/** The host (and port) of an address, the name a direct server goes by in reasons. */
export function hostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
