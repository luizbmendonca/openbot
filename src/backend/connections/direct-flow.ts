import { randomUUID } from "node:crypto";
import type {
  ConnectionPreview,
  DirectAddSnapshot,
  DirectAddStage,
  DirectAuth,
  DirectConfirmResult,
  DirectHttpTransport,
  DirectReference,
  DirectSecretInput,
  McpConnection,
} from "../../shared/ipc";
import { toConnectionTool } from "./codex-origin";
import type { ConnectionStore } from "./connection-store";
import type { DirectClientPool, DirectHttpTarget, DirectToolList } from "./direct-client";
import { classifyDirectError, scrubText } from "./direct-errors";
import {
  type BrowserLoginOptions,
  DirectLoginError,
  DirectNoRegistrationError,
  loginWithBrowser,
  type OAuthSecret,
  oauthScrubValues,
} from "./direct-oauth";
import { type ProbeResult, probeServer } from "./direct-probe";
import type { DirectSecret, DirectSecretStore } from "./direct-secrets";
import {
  DirectTargetError,
  type FetchFn,
  guardedFetch,
  isLocalHost,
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
  local: boolean;
  transport: DirectHttpTransport;
  auth: DirectAuth;
  header?: string;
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
  /** The key typed in the secure field; kept in memory only until save or cancel. */
  pending: DirectSecret | null;
  /** The raw key, to scrub from any error text. */
  scrub: string[];
  listed: DirectToolList | null;
  preview: ConnectionPreview | null;
  abort: AbortController;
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
export const COMMAND_NOT_YET =
  "Bastion cannot run a local command as a connection yet. Enter an https:// address.";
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

  /** Starts a flow for a typed address; a flow in progress is cancelled first. */
  async start(text: string, reconnectOf: string | null = null): Promise<DirectAddSnapshot> {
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
      pending: null,
      scrub: [],
      listed: null,
      preview: null,
      abort: new AbortController(),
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
      flow.stage = "failed";
      flow.error = COMMAND_NOT_YET;
      return this.#emit(flow);
    }
    flow.kind = "http";
    flow.target = target.url;
    this.#emit(flow);
    const probe = this.#deps.probe ?? probeServer;
    const result = await probe(target.url, {
      fetch: guardedFetch({ allowLocal: target.local, fetch: this.#deps.fetch }),
      local: target.local,
      label: hostLabel(target.url),
      signal: flow.abort.signal,
    });
    if (this.#flow !== flow) return this.#snapshot(flow);
    this.#applyProbe(flow, target.url, target.local, result);
    return this.#emit(flow);
  }

  /** Takes a key from the secure field and lists the server's tools with it. */
  async submitSecret(flowId: string, input: DirectSecretInput): Promise<DirectAddSnapshot> {
    const flow = this.#require(flowId);
    if (
      !flow.http ||
      !flow.canUseKey ||
      !["needs-key", "needs-login", "explained"].includes(flow.stage)
    ) {
      throw new Error("This step does not take a key.");
    }
    flow.error = null;
    const refusal = this.#deps.secrets.refusal();
    if (refusal) {
      flow.error = refusal;
      return this.#emit(flow);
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
   * Signs in through the browser: a fresh client registration, the sign-in page in the default
   * browser and a one-shot callback on this computer. The tokens stay in memory until save.
   */
  async login(flowId: string): Promise<DirectAddSnapshot> {
    const flow = this.#require(flowId);
    if (!flow.http || flow.stage !== "needs-login") {
      throw new Error("This step does not sign in.");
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
    flow.stage = "waiting-browser";
    this.#emit(flow);
    let secret: OAuthSecret;
    try {
      secret = await (this.#deps.login ?? loginWithBrowser)(http.url, {
        ...this.#deps.loginOptions,
        fetch: this.#deps.fetch,
        local: http.local,
        openExternal,
        signal: flow.abort.signal,
      });
    } catch (error) {
      if (this.#flow !== flow) return this.#snapshot(flow);
      if (error instanceof DirectNoRegistrationError) {
        flow.stage = "explained";
        flow.explanation = NO_REGISTRATION_EXPLANATION;
        return this.#emit(flow);
      }
      flow.stage = "needs-login";
      flow.error =
        error instanceof DirectLoginError || error instanceof DirectTargetError
          ? error.message
          : (classifyDirectError(error, hostLabel(http.url)).reason ??
            "The sign-in did not complete. Try again.");
      return this.#emit(flow);
    }
    if (this.#flow !== flow) return this.#snapshot(flow);
    flow.pending = secret;
    flow.scrub = oauthScrubValues(secret);
    flow.http = { ...http, auth: "oauth", header: undefined };
    return this.#list(flow);
  }

  /** Confirms an open server (lists its tools) or the preview (saves the connection). */
  async confirm(flowId: string): Promise<DirectConfirmResult> {
    const flow = this.#require(flowId);
    if (flow.stage === "confirm-open") {
      return { flow: await this.#list(flow), connection: null };
    }
    if (flow.stage !== "preview" || !flow.listed || !flow.http) {
      throw new Error("There is nothing to confirm at this step.");
    }
    return this.#save(flow);
  }

  /** Cancels the flow; its key and listed tools are dropped and nothing is saved. */
  async cancel(flowId: string): Promise<void> {
    const flow = this.#flow;
    if (!flow || flow.flowId !== flowId) return;
    this.#flow = null;
    flow.abort.abort();
    flow.pending = null;
    flow.scrub = [];
    await this.#deps.pool.close(tempId(flow));
    this.#deps.onChanged(null);
  }

  #applyProbe(flow: FlowState, url: string, local: boolean, result: ProbeResult): void {
    const plan = (auth: DirectAuth, transport: DirectHttpTransport = "streamable-http") => ({
      url,
      local,
      transport,
      auth,
    });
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
        flow.http = plan("oauth");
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
        flow.error = result.reason;
        return;
    }
  }

  async #list(flow: FlowState): Promise<DirectAddSnapshot> {
    const http = flow.http;
    if (!http) throw new Error("This flow has no address.");
    const previous = flow.stage;
    flow.stage = "listing";
    flow.error = null;
    this.#emit(flow);
    let listed: DirectToolList;
    try {
      listed = await this.#deps.pool.listTools(tempId(flow), toTarget(http), {
        secret: flow.pending,
        detect: true,
      });
    } catch (error) {
      if (this.#flow !== flow) return this.#snapshot(flow);
      await this.#deps.pool.close(tempId(flow));
      const outcome = classifyDirectError(error, hostLabel(http.url), flow.scrub);
      if (http.auth === "oauth") {
        // Back to the sign-in step: the person can sign in again or use a key.
        flow.stage = "needs-login";
        flow.error = outcome.state === "needs-connect" ? LOGIN_NOT_ACCEPTED : outcome.reason;
        flow.pending = null;
        flow.scrub = [];
      } else if (http.auth === "key") {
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
    flow.http = { ...http, transport: listed.transport };
    flow.listed = listed;
    flow.preview = this.#preview(flow, listed);
    flow.stage = "preview";
    return this.#emit(flow);
  }

  #preview(flow: FlowState, listed: DirectToolList): ConnectionPreview {
    const http = flow.http as HttpPlan;
    const tools = listed.tools.filter((tool) => tool.name).map(toConnectionTool);
    const candidates = pickTestCandidates(listed.tools);
    const label = hostLabel(http.url);
    return {
      proposalId: flow.flowId,
      origin: "direct",
      via: label,
      items: [
        {
          itemId: "direct",
          name: scrubText(listed.serverName ?? label, flow.scrub).slice(0, 120),
          server: label,
          app: null,
          tools,
          testRead: candidates[0] ?? null,
          testCandidates: candidates,
          testReadSource: candidates.length ? "bastion" : null,
          needsSignIn: false,
          defaultSelected: true,
          direct: { auth: http.auth, transport: http.transport, address: http.url },
          writeTools: listed.tools
            .filter((tool) => tool.name && (tool.writes || hasWriteName(tool.name)))
            .map((tool) => tool.name),
        },
      ],
      rejected: [],
    };
  }

  async #save(flow: FlowState): Promise<DirectConfirmResult> {
    const http = flow.http as HttpPlan;
    const item = (flow.preview as ConnectionPreview).items[0];
    if (!item) throw new Error("There is nothing to save.");
    flow.stage = "saving";
    flow.error = null;
    this.#emit(flow);
    const reference: DirectReference = {
      kind: "direct",
      transport: http.transport,
      url: http.url,
      auth: http.auth,
      ...(http.auth === "key" && http.header ? { header: http.header } : {}),
    };
    const store = this.#deps.store;
    const existing =
      store.findDirect(reference) ?? (flow.reconnectOf ? store.get(flow.reconnectOf) : null);
    const id = existing?.reference.kind === "direct" ? existing.id : `conn_${randomUUID()}`;
    let connection: McpConnection;
    try {
      // The secret is stored first, so a saved record never lacks its access.
      if (flow.pending) await this.#deps.secrets.put(id, flow.pending);
      else if (existing) await this.#deps.secrets.delete(id);
      try {
        connection = await store.upsertDirect({
          id,
          name: item.name,
          reference,
          tools: item.tools,
          testRead: item.testRead,
          testCandidates: item.testCandidates,
        });
      } catch (error) {
        if (flow.pending && !existing) await this.#deps.secrets.delete(id).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      if (this.#flow === flow) {
        flow.stage = "preview";
        flow.error = scrubText(
          error instanceof Error ? error.message : "Bastion could not save this connection.",
          flow.scrub,
        );
        this.#emit(flow);
      }
      return { flow: this.#snapshot(flow), connection: null };
    }
    this.#flow = null;
    flow.pending = null;
    flow.scrub = [];
    await this.#deps.pool.close(tempId(flow));
    // A client of the old access must not serve the new one.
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
      secretStorageUnavailable: flow.canUseKey && !this.#deps.secrets.canStore(),
      preview: flow.preview ? structuredClone(flow.preview) : null,
      reconnectOf: flow.reconnectOf,
    };
  }
}

function tempId(flow: FlowState): string {
  return `flow:${flow.flowId}`;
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
    local = isLocalHost(new URL(plan.url).hostname);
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
