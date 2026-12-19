import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  BASTION_CLIENT_METADATA_URL,
  DIRECT_REDIRECT_PORT,
  directRedirectUrl,
} from "../../shared/connections";
import type {
  ConnectionPreview,
  DirectAddSnapshot,
  DirectAddStage,
  DirectAuth,
  DirectCommandView,
  DirectConfigureInput,
  DirectConfigView,
  DirectConfirmResult,
  DirectErrorStep,
  DirectHttpTransport,
  DirectLoginReference,
  DirectReference,
  DirectSecretInput,
  McpConnection,
} from "../../shared/ipc";
import type { CatalogEntry, CatalogForm, CatalogServer } from "../../shared/service-catalog";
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
import { classifyDirectError, DirectScopeError, directErrorStep, scrubText } from "./direct-errors";
import {
  type AuthorizationParams,
  allowedAuthorizationParams,
  type BrowserLoginOptions,
  checkHostedClient,
  DirectLoginError,
  DirectNoRegistrationError,
  DirectRegistrationRefusedError,
  isAllowedProviderUrl,
  loginWithBrowser,
  type OAuthSecret,
  oauthScrubValues,
  PROVIDER_ADDRESS_REFUSED,
} from "./direct-oauth";
import { type OAuthDiscovery, type ProbeResult, probeServer } from "./direct-probe";
import {
  addressSecretId,
  type DirectSecret,
  type DirectSecretStore,
  headersSecretId,
} from "./direct-secrets";
import {
  addressFingerprint,
  DirectTargetError,
  type FetchFn,
  guardedFetch,
  INSECURE_SECRET_ADDRESS,
  INSECURE_SECRET_REFUSED,
  INSECURE_WARNING,
  isLocalTarget,
  maskSecretPath,
  normalizeTarget,
} from "./direct-url";
import { saveRenewedSecret } from "./direct-wiring";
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
  loginOptions?: Pick<
    BrowserLoginOptions,
    "timeoutMs" | "onListening" | "version" | "redirectPort"
  >;
  /**
   * Whether Bastion's public client record (bastion.oddworks.space) is online and valid; checked
   * before a sign-in with it. Defaults to checkHostedClient with fetch.
   */
  hostedClient?: (signal: AbortSignal) => Promise<boolean>;
  /**
   * The catalog server at an address (a pasted, proposed or saved one), so it connects as the
   * catalog says (its own-app sign-in, its name, its risk); null when the address is not known.
   */
  catalogFor?: (url: string) => CatalogPreset | null;
  onChanged: (flow: DirectAddSnapshot | null) => void;
  /** A connection was saved: emit the list, then run its test read. */
  onSaved: (connection: McpConnection) => void;
}

/**
 * A server of the catalog of known services, as the flow starts it: how it connects, its name in
 * the preview and its risk. Built in the backend from catalog ids; never from the renderer.
 */
export interface CatalogPreset {
  entryId: string;
  serverId: string;
  /** The name the preview and the saved connection use. */
  name: string;
  /** The service's name, for explanations. */
  service: string;
  form: CatalogForm;
  /** The provider and pinned scopes a sign-in with the person's own app starts from. */
  authorizationServer?: string;
  scopes?: string;
  /** Extra authorization request parameters the service needs (access_type, prompt). */
  authorizationParams?: AuthorizationParams;
  /**
   * Servers of one service that share the person's app: a saved app (Client ID and secret) for
   * the same authorization server is offered again.
   */
  clientGroup?: string;
  /** Why the server is risky: the person accepts it before saving. */
  risk?: string;
  /** Header names the key goes in (form headers). */
  headerNames?: readonly string[];
}

/** The preset a catalog server starts the add flow with (built from the catalog's own data). */
export function catalogPresetOf(entry: CatalogEntry, server: CatalogServer): CatalogPreset {
  return {
    entryId: entry.id,
    serverId: server.id,
    name: server.name,
    service: entry.name,
    form: server.form,
    ...(server.authorizationServer ? { authorizationServer: server.authorizationServer } : {}),
    ...(server.scopes ? { scopes: server.scopes } : {}),
    ...(server.authorizationParams
      ? { authorizationParams: { ...server.authorizationParams } }
      : {}),
    ...(entry.clientGroup ? { clientGroup: entry.clientGroup } : {}),
    ...(server.risk ? { risk: server.risk } : {}),
    ...(server.headerNames?.length ? { headerNames: [...server.headerNames] } : {}),
  };
}

interface HttpPlan {
  url: string;
  /** The address as shown and saved: url with any secret path segment masked. */
  display: string;
  /** Whether the address carries a credential in its path (kept only in the vault). */
  secretAddress: boolean;
  local: boolean;
  /** Plain http off this computer: only an open server, nothing secret is sent. */
  insecure: boolean;
  transport: DirectHttpTransport;
  auth: DirectAuth;
  header?: string;
  /** Names of the headers sent on every request (auth "headers", or a sign-in's gate). */
  headers?: string[];
  /** The person's own sign-in client, when they gave one. */
  login?: DirectLoginReference;
  /** What the server's challenge said about its sign-in; the login starts from it. */
  oauth?: OAuthDiscovery;
}

type HttpReference = Exclude<DirectReference, { transport: "stdio" }>;

/** A saved connection's access, read once when the flow starts (kept in memory like typed values). */
interface SavedAccess {
  /** The person's own sign-in client and its secret. */
  client: { client_id: string; client_secret?: string } | null;
  /** Header values by name (a 02A key counts as its one header). */
  headers: Record<string, string> | null;
  /** The saved sign-in (tokens), reused by an edit that keeps the same sign-in. */
  oauth: OAuthSecret | null;
}

/** The connection an edit changes: its record as saved and its access. */
interface EditBase {
  id: string;
  reference: HttpReference;
  /** The full saved address (a secret one from the vault). */
  url: string;
  access: SavedAccess;
  /** The saved address's secret parts, kept out of any text even after the address changes. */
  addressScrub: string[];
}

interface LoginSettings {
  authorizationServer: string | null;
  scopes: string | null;
}

/** A connection method the person entered, checked before the flow changes. */
type ParsedMethod =
  | { kind: "error"; message: string; step: DirectErrorStep }
  | { kind: "open" }
  | { kind: "headers"; headers: Record<string, string> }
  | {
      kind: "login";
      headers: Record<string, string> | null;
      ownClient: { client_id: string; client_secret?: string } | null;
      settings: LoginSettings;
    };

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
  /** The connection method chosen or suggested (never a secret value). */
  config: DirectConfigView | null;
  /** Header values the person entered; kept in memory only until save or cancel. */
  pendingHeaders: Record<string, string> | null;
  /** The person's own sign-in client; its secret stays in memory until it lands in the vault. */
  ownClient: { client_id: string; client_secret?: string } | null;
  /** The provider the person typed and the scopes they pinned (both optional, not secret). */
  loginSettings: LoginSettings;
  /** The connection this flow edits (same id on save); null otherwise. */
  edit: EditBase | null;
  /** Whether the pending sign-in is the edited connection's saved one (same client and provider). */
  reusedSignIn: boolean;
  /** A renewed saved sign-in being written to the vault; a save waits for it. */
  keeping: Promise<void> | null;
  /** The method of the connection this flow connects again, to preselect it; null otherwise. */
  savedForm: DirectConfigView["form"] | null;
  /** Header names another program sends to this server (never their values), to prefill. */
  presetHeaders: string[] | null;
  errorStep: DirectErrorStep | null;
  /** The catalog server this flow connects, when it started from the catalog. */
  catalog: CatalogPreset | null;
  /** Extra authorization request parameters (allowlisted) for the browser sign-in. */
  authorizationParams: AuthorizationParams | null;
  /** Signs in with Bastion's public client record (Client ID Metadata Document). */
  metadataClient: boolean;
  /** Whether this flow already found Bastion's public client record online. */
  hostedChecked: boolean;
  /** Set by cancel: a save in progress then undoes what it wrote. */
  cancelled: boolean;
  /** The save in progress; cancel waits for it, so nothing is saved once cancel returns. */
  saving: Promise<unknown> | null;
}

const MAX_KEY_LENGTH = 8_192;
const MAX_HEADERS = 20;
const MAX_CLIENT_ID_LENGTH = 512;
// biome-ignore lint/suspicious/noControlCharactersInRegex: a header value or client id cannot hold control characters.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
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
  "This server signs in through the browser but does not let Bastion register itself: sign in with an app you created on the service (its Client ID), or choose another method.";
export const REGISTRATION_REFUSED_EXPLANATION =
  "The service refused to register Bastion by itself: sign in with an app you created on the service (its Client ID), or choose another method.";
export const CHOOSE_METHOD_EXPLANATION =
  "This server refuses requests without credentials and does not offer a browser sign-in Bastion can find. Choose how it connects: usually headers the service gave you (an access key goes in Authorization).";
export const OWN_CLIENT_EXPLANATION =
  "Register the redirect URL below in the app you created on the service, then sign in. Bastion opens the service's sign-in page in your browser.";
export const HEADERS_THEN_LOGIN_EXPLANATION =
  "The server accepted the headers and also asks you to sign in through the browser.";
export const HEADERS_REFUSED =
  "The server did not accept these headers. Check their names and values and try again.";
export const OPEN_REFUSED =
  "The server refused requests without credentials. Choose headers or a browser sign-in.";
export const COMMAND_EXPLANATION =
  "Bastion will run this command on this computer, with your permissions, when it lists the tools and whenever an agent uses them. Run only commands you trust.";
export const SECRET_ADDRESS_REFUSED =
  "This address carries a key in its path, and this computer offers no secure storage for it, so Bastion won't save it.";
export const LOCAL_ADDRESS_EXPLANATION =
  "The assistant proposed an address on this computer or your local network. Bastion contacts it only after you continue.";
export const EDIT_EXPLANATION =
  "Change how Bastion connects to this server. Saving tests it again and keeps the same connection; a value left empty keeps the saved one.";
export const ADDRESS_TAKEN = "Another connection already uses this address.";
export const EDIT_NOT_ADDRESS =
  "Enter the server's address (https://…); a local command is not edited here.";
export const EDIT_GONE = "This connection was removed meanwhile; nothing was saved.";
export const SAVING_CANCELLED = "The add was cancelled while saving; nothing was saved.";
export const LOGIN_NOT_AVAILABLE = "This build of Bastion cannot open the browser to sign in.";
export const LOGIN_NOT_ACCEPTED =
  "The server did not accept the sign-in. Sign in again, or use an access key if the service gives you one.";
export const CATALOG_KEY_EXPLANATION =
  "This service connects with an access key you create on it. Enter it in the secure field; Bastion keeps it in this computer's secure storage.";
export const HOSTED_UNAVAILABLE =
  "This service signs Bastion in through Bastion's public page (bastion.oddworks.space), and that page is not online yet, or did not answer as expected. Without it the service cannot recognise Bastion, so the sign-in cannot start. Nothing was saved; try again later.";
export const HOSTED_LOGIN_EXPLANATION =
  "This server signs in through the browser as Bastion, using Bastion's public page (bastion.oddworks.space). There is no app to create: sign in and approve Bastion on your server.";
export const RISK_NOT_ACCEPTED =
  "Tick that you accept the risk of this server before connecting it.";
export const SAVED_LOGIN_KEPT =
  "This connection signs in through the browser. The server now lists its tools without a sign-in, but Bastion keeps the sign-in: sign in again to keep its access, or set up manually.";

/** The own-app step of a catalog service: the guide is in the dialog, the values go here. */
export function ownAppExplanation(service: string): string {
  return `${service} only signs in with an app you create on it. Follow the steps for ${service}, register the redirect URL below in your app, then enter its Client ID and secret and continue.`;
}

/** A catalog server whose service already has the person's app saved in Bastion. */
export function ownAppReusedExplanation(service: string, clientId: string): string {
  return `Bastion uses the app you already set up for ${service} (Client ID ${clientId}); its secret stays saved. Sign in to continue, or set up manually to use another app.`;
}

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
   * not contacted until the person continues in the dialog. headerNames (from another program's
   * configuration) prefill the header form's names when the server asks for headers or a key.
   */
  async start(
    text: string,
    reconnectOf: string | null = null,
    options: {
      confirmLocal?: boolean;
      headerNames?: readonly string[];
      /** A server of the catalog: how it connects, its name and its risk. */
      catalog?: CatalogPreset;
      /** Extra authorization request parameters (a catalog server connected again). */
      authorizationParams?: AuthorizationParams;
    } = {},
  ): Promise<DirectAddSnapshot> {
    if (this.#flow) await this.cancel(this.#flow.flowId);
    const flow = newFlow(typeof text === "string" ? text.trim().slice(0, 2_000) : "", reconnectOf);
    this.#flow = flow;
    // An address the catalog knows (pasted, proposed or saved) connects as the catalog says.
    const known = options.catalog ?? this.#catalogAt(text);
    const catalog = known ? { ...known } : null;
    flow.catalog = catalog;
    flow.authorizationParams = allowedAuthorizationParams(
      catalog?.authorizationParams ?? options.authorizationParams,
    );
    if (catalog?.form === "login-metadata") flow.metadataClient = true;
    if (catalog?.form === "login-own-client") {
      // The sign-in starts from the catalog's provider and read-only scopes; the person sees both.
      flow.loginSettings = {
        authorizationServer: catalog.authorizationServer ?? null,
        scopes: catalog.scopes ?? null,
      };
    }
    const preset = (options.headerNames ?? catalog?.headerNames ?? []).filter(
      (name) => HEADER_NAME.test(name) && !RESERVED_HEADERS.has(name.toLowerCase()),
    );
    if (preset.length) flow.presetHeaders = [...new Set(preset)].slice(0, MAX_HEADERS);
    let target: ReturnType<typeof normalizeTarget>;
    try {
      target = normalizeTarget(text);
    } catch (error) {
      // What was typed may hold a credential: the snapshot keeps only a masked copy.
      flow.target = redactText(maskSecretPath(flow.target).display);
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
    if (reconnectOf) {
      await this.#loadSaved(flow, reconnectOf);
      if (this.#flow !== flow) return this.#snapshot(flow);
    }
    if (flow.metadataClient) {
      // A sign-in with Bastion's public client record needs its public page: without it nothing
      // else is contacted.
      this.#emit(flow);
      if (!(await this.#hostedReady(flow))) return this.#snapshot(flow);
    }
    if (options.confirmLocal && target.local) {
      flow.staged = target;
      flow.stage = "confirm-address";
      flow.explanation = LOCAL_ADDRESS_EXPLANATION;
      return this.#emit(flow);
    }
    return this.#probe(flow, target);
  }

  /** The catalog server at a typed or saved address; null for a command or an unknown one. */
  #catalogAt(text: unknown): CatalogPreset | null {
    const find = this.#deps.catalogFor;
    if (!find || typeof text !== "string") return null;
    try {
      const target = normalizeTarget(text);
      return target.kind === "http" ? find(target.url) : null;
    } catch {
      return null;
    }
  }

  /**
   * Connecting again: the saved way of signing in (own client and its secret, provider, pinned
   * scopes) and the saved header values are reused, so the person only signs in again. They stay
   * in memory like values the person typed.
   */
  async #loadSaved(flow: FlowState, id: string): Promise<void> {
    const reference = this.#deps.store.get(id)?.reference;
    if (reference?.kind !== "direct" || reference.transport === "stdio") return;
    flow.savedForm =
      reference.auth === "oauth" ? "login" : reference.auth === "open" ? "open" : "headers";
    const saved = await this.#readSaved(id, reference);
    if (reference.auth === "oauth" && reference.login) {
      flow.loginSettings = loginSettingsOf(reference);
      flow.ownClient = saved.client;
      // Signed in with Bastion's public client record: the same way again.
      flow.metadataClient = isMetadataLogin(reference);
    }
    // A 02A key is asked for again (its own step); only headers the person entered are reused.
    if (reference.headers?.length) flow.pendingHeaders = saved.headers;
    flow.scrub = [
      ...headerScrub(flow.pendingHeaders),
      ...(flow.ownClient?.client_secret ? [flow.ownClient.client_secret] : []),
    ];
  }

  /** A saved connection's access from the vault; what is missing there is left out. */
  async #readSaved(id: string, reference: HttpReference): Promise<SavedAccess> {
    const secrets = this.#deps.secrets;
    const main = await secrets.get(id).catch(() => null);
    const login = reference.login;
    let client: SavedAccess["client"] = null;
    if (reference.auth === "oauth" && login?.client === "own") {
      const secret =
        main?.kind === "oauth" &&
        main.client.client_id === login.clientId &&
        typeof main.client.client_secret === "string"
          ? main.client.client_secret
          : undefined;
      client = { client_id: login.clientId, ...(secret ? { client_secret: secret } : {}) };
    }
    let headers: Record<string, string> | null = null;
    const names = reference.headers ?? [];
    if (names.length) {
      const saved = await secrets.get(headersSecretId(id)).catch(() => null);
      if (saved?.kind === "headers") {
        const values: Record<string, string> = {};
        for (const name of names) {
          const value = saved.values[name];
          if (typeof value === "string") values[name] = value;
        }
        if (Object.keys(values).length) headers = values;
      }
    } else if (reference.auth === "key" && main?.kind === "key") {
      headers = { [main.header]: main.value };
    }
    return {
      client,
      headers,
      oauth: reference.auth === "oauth" && main?.kind === "oauth" ? main : null,
    };
  }

  /**
   * Edits a saved HTTP connection: its method opens prefilled (header names, client, provider,
   * scopes; never a value), without contacting the server. Saving tests it again and keeps the
   * same connection; until then its record and vault entries stay as they were.
   */
  async edit(connectionId: string, address: string): Promise<DirectAddSnapshot> {
    const reference = this.#deps.store.get(connectionId)?.reference;
    if (reference?.kind !== "direct" || reference.transport === "stdio") {
      throw new Error("Only a server added by its address is edited here.");
    }
    if (this.#flow) await this.cancel(this.#flow.flowId);
    const target = normalizeTarget(address);
    if (target.kind !== "http") throw new Error(EDIT_NOT_ADDRESS);
    const flow = newFlow(target.display, null);
    this.#flow = flow;
    flow.kind = "http";
    flow.addressScrub = target.secrets.length ? [target.url, ...target.secrets] : [];
    const access = await this.#readSaved(connectionId, reference);
    if (this.#flow !== flow) return this.#snapshot(flow);
    flow.edit = {
      id: connectionId,
      reference: structuredClone(reference),
      url: target.url,
      access,
      addressScrub: [...flow.addressScrub],
    };
    flow.http = {
      url: target.url,
      display: target.display,
      secretAddress: target.secrets.length > 0,
      local: target.local,
      insecure: target.insecure,
      transport: reference.transport,
      auth: reference.auth,
      ...(reference.header ? { header: reference.header } : {}),
      ...(reference.headers?.length ? { headers: [...reference.headers] } : {}),
      ...(reference.login ? { login: { ...reference.login } } : {}),
    };
    flow.ownClient = access.client;
    flow.loginSettings = loginSettingsOf(reference);
    flow.metadataClient = isMetadataLogin(reference);
    // A catalog server signs in the same way again (Google's access_type and prompt), and the
    // dialog shows its guide next to the sign-in.
    flow.catalog = this.#catalogAt(target.url);
    flow.authorizationParams = allowedAuthorizationParams(flow.catalog?.authorizationParams);
    flow.pendingHeaders = access.headers;
    flow.scrub = [
      ...headerScrub(access.headers),
      ...(access.client?.client_secret ? [access.client.client_secret] : []),
    ];
    const form: DirectConfigView["form"] =
      reference.auth === "oauth" ? "login" : reference.auth === "open" ? "open" : "headers";
    const names =
      reference.auth === "key"
        ? [reference.header ?? "Authorization"]
        : reference.headers
          ? [...reference.headers]
          : [];
    flow.config = this.#configView(flow, form, names);
    flow.stage = "choose-method";
    flow.explanation = EDIT_EXPLANATION;
    return this.#emit(flow);
  }

  /** Probes the address and moves the flow to what the server needs. */
  async #probe(
    flow: FlowState,
    target: Extract<ReturnType<typeof normalizeTarget>, { kind: "http" }>,
  ): Promise<DirectAddSnapshot> {
    flow.stage = "probing";
    flow.explanation = null;
    flow.error = null;
    flow.errorStep = null;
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
        insecure: target.insecure,
      },
      result,
    );
    const catalog = flow.catalog;
    if (
      catalog?.clientGroup &&
      catalog.form === "login-own-client" &&
      (flow.stage as DirectAddStage) === "choose-method" &&
      !flow.ownClient &&
      !flow.reconnectOf
    ) {
      // The service's app the person already set up (same authorization server) is offered again.
      const discovered =
        result.kind === "oauth" || result.kind === "no-registration"
          ? result.authorizationServer
          : null;
      const provider = catalog.authorizationServer ?? discovered;
      const client = provider ? await this.#savedClientFor(provider) : null;
      if (this.#flow !== flow) return this.#snapshot(flow);
      if (client) {
        flow.ownClient = client;
        flow.scrub = [...flow.scrub, ...(client.client_secret ? [client.client_secret] : [])];
        flow.config = this.#configView(flow, "login");
        flow.stage = "needs-login";
        flow.explanation = ownAppReusedExplanation(catalog.service, client.client_id);
      }
    }
    return this.#emit(flow);
  }

  /**
   * A saved own client (Client ID and its secret from the vault) of a direct sign-in with the same
   * authorization server; null when none. A client is never offered for another provider.
   */
  async #savedClientFor(
    authorizationServer: string,
  ): Promise<{ client_id: string; client_secret?: string } | null> {
    const wanted = normalizeProvider(authorizationServer);
    if (!wanted) return null;
    let fallback: { client_id: string; client_secret?: string } | null = null;
    for (const connection of this.#deps.store.list()) {
      const reference = connection.reference;
      if (
        reference.kind !== "direct" ||
        reference.transport === "stdio" ||
        reference.auth !== "oauth" ||
        reference.login?.client !== "own"
      ) {
        continue;
      }
      let provider = reference.login.authorizationServer ?? null;
      if (!provider) {
        // Signed in with the provider the server named: the vault keeps which one it was.
        const saved = await this.#deps.secrets.get(connection.id).catch(() => null);
        provider = saved?.kind === "oauth" ? saved.authorizationServer : null;
      }
      if (!provider || normalizeProvider(provider) !== wanted) continue;
      const client = (await this.#readSaved(connection.id, reference)).client;
      if (!client) continue;
      if (client.client_secret) return client;
      fallback ??= client;
    }
    return fallback;
  }

  /**
   * Checks Bastion's public client record once per flow; when it is not online the flow is
   * explained and nothing is saved. Returns whether the sign-in may go on.
   */
  async #hostedReady(flow: FlowState): Promise<boolean> {
    if (flow.hostedChecked) return true;
    const check =
      this.#deps.hostedClient ??
      ((signal: AbortSignal) => checkHostedClient(this.#deps.fetch ?? fetch, { signal }));
    const ready = await check(flow.abort.signal).catch(() => false);
    if (this.#flow !== flow) return false;
    if (ready) {
      flow.hostedChecked = true;
      return true;
    }
    flow.stage = "explained";
    flow.canUseKey = false;
    flow.explanation = HOSTED_UNAVAILABLE;
    flow.error = null;
    flow.errorStep = null;
    this.#emit(flow);
    return false;
  }

  /** Takes a key from the secure field and lists the server's tools with it. */
  async submitSecret(flowId: string, input: DirectSecretInput): Promise<DirectAddSnapshot> {
    const flow = this.#require(flowId);
    if (flow.command) return this.#submitEnv(flow, flow.command, input);
    if (
      !flow.http ||
      !flow.canUseKey ||
      !["needs-key", "needs-login", "waiting-browser", "explained", "choose-method"].includes(
        flow.stage,
      )
    ) {
      throw new Error("This step does not take a key.");
    }
    flow.error = null;
    flow.errorStep = null;
    if (flow.http.insecure) return this.#insecureRefused(flow);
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
    flow.reusedSignIn = false;
    flow.pending = custom
      ? { kind: "key", header: custom, value: raw }
      : {
          kind: "key",
          header: "Authorization",
          value: /^bearer\s/i.test(raw) ? raw : `Bearer ${raw}`,
        };
    flow.scrub = headerScrub({ key: raw });
    flow.pendingHeaders = null;
    flow.ownClient = null;
    flow.http = {
      ...flow.http,
      auth: "key",
      headers: undefined,
      login: undefined,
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
   * Signs in through the browser: the person's own client (fixed redirect URL) or a fresh client
   * registration, the sign-in page in the default browser and a one-shot callback on this
   * computer. The tokens stay in memory until save.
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
    flow.errorStep = null;
    if (flow.http.insecure) return this.#insecureRefused(flow);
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
    const metadataClient = flow.metadataClient && !flow.ownClient;
    if (metadataClient && !flow.hostedChecked) {
      // An edit reaches the sign-in without the check at start: the page is checked now.
      flow.stage = "probing";
      this.#emit(flow);
      if (!(await this.#hostedReady(flow))) return this.#snapshot(flow);
      flow.stage = "needs-login";
    }
    const http = flow.http;
    const ownClient = flow.ownClient;
    const settings = { ...flow.loginSettings };
    const authorizationParams = flow.authorizationParams ? { ...flow.authorizationParams } : null;
    const gateHeaders = flow.pendingHeaders ? { ...flow.pendingHeaders } : null;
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
        ...(ownClient ? { client: { ...ownClient } } : {}),
        ...(settings.authorizationServer
          ? { authorizationServer: settings.authorizationServer }
          : {}),
        ...(settings.scopes ? { pinnedScope: settings.scopes } : {}),
        ...(gateHeaders ? { gateHeaders } : {}),
        ...(authorizationParams ? { authorizationParams } : {}),
        ...(metadataClient ? { metadataClient: true } : {}),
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
        // No dead end: the person can sign in with an app they created on the service.
        flow.stage = "choose-method";
        flow.canUseKey = true;
        flow.config = this.#configView(flow, "login");
        flow.explanation =
          error instanceof DirectNoRegistrationError
            ? NO_REGISTRATION_EXPLANATION
            : REGISTRATION_REFUSED_EXPLANATION;
        return this.#emit(flow);
      }
      flow.stage = "needs-login";
      flow.errorStep =
        error instanceof DirectLoginError ? error.step : (directErrorStep(error) ?? "sign-in");
      // The client secret, header values and the address's secret parts never reach the text.
      const scrub = this.#scrub(flow);
      flow.error = scrubText(
        error instanceof DirectLoginError || error instanceof DirectTargetError
          ? error.message
          : (classifyDirectError(error, hostLabel(http.url), scrub).reason ??
              "The sign-in did not complete. Try again."),
        scrub,
      );
      return this.#emit(flow);
    } finally {
      finished();
    }
    if (this.#flow !== flow || flow.login !== attempt) return this.#snapshot(flow);
    flow.login = null;
    // A new sign-in: no longer the edited connection's saved one.
    flow.reusedSignIn = false;
    flow.pending = secret;
    flow.scrub = [...oauthScrubValues(secret), ...headerScrub(flow.pendingHeaders)];
    const typed = {
      ...(settings.authorizationServer
        ? { authorizationServer: settings.authorizationServer }
        : {}),
      ...(settings.scopes ? { scopes: settings.scopes } : {}),
    };
    const registered = typeof secret.client.client_id === "string" ? secret.client.client_id : null;
    flow.http = {
      ...http,
      auth: "oauth",
      header: undefined,
      headers: flow.pendingHeaders ? Object.keys(flow.pendingHeaders) : undefined,
      // The provider and pinned scopes are kept (not secret) to sign in the same way again.
      login: ownClient
        ? { client: "own", clientId: ownClient.client_id, ...typed }
        : metadataClient
          ? // Bastion's public client: recognised by its URL to sign in the same way again.
            { client: "registered", clientId: BASTION_CLIENT_METADATA_URL, ...typed }
          : Object.keys(typed).length && registered
            ? { client: "registered", clientId: registered, ...typed }
            : undefined,
    };
    return this.#list(flow);
  }

  /**
   * Sets how the server connects, chosen by the person: open (lists its tools), headers (checked
   * against the server, then listed), or a browser sign-in (with their own client, provider or
   * pinned scopes when they give them). Header values and the client secret stay in memory until
   * save. What the person entered is checked before anything in the flow changes.
   */
  async configure(flowId: string, input: DirectConfigureInput): Promise<DirectAddSnapshot> {
    const flow = this.#require(flowId);
    if (!flow.http || !canChooseMethod(flow)) {
      throw new Error("This step does not take a connection method.");
    }
    const form = input?.form;
    if (form !== "open" && form !== "headers" && form !== "login") {
      throw new Error("Choose how the server connects.");
    }
    const address = this.#parseAddress(flow, input.address);
    const parsed: ParsedMethod =
      address.kind === "error" ? address : this.#parseMethod(flow, input);
    if (flow.stage === "waiting-browser") {
      await this.#stopLogin(flow);
      if (this.#flow !== flow) return this.#snapshot(flow);
    }
    flow.error = null;
    flow.errorStep = null;
    flow.pending = null;
    flow.reusedSignIn = false;
    if (parsed.kind === "error") {
      flow.config = this.#configView(flow, form);
      return this.#configError(flow, parsed.message, parsed.step);
    }
    // Plain http off this computer: open only, the values entered are dropped unused.
    const insecure = address.kind === "new" ? address.target.insecure : flow.http.insecure;
    if (insecure && parsed.kind !== "open") {
      flow.config = this.#configView(flow, form, []);
      return this.#configError(flow, INSECURE_SECRET_REFUSED, "address");
    }
    if (address.kind === "new" && flow.edit) {
      // A new address: what the old one's challenge said about its sign-in no longer applies.
      const { oauth: _old, ...rest } = flow.http;
      flow.http = {
        ...rest,
        url: address.target.url,
        display: address.target.display,
        secretAddress: address.target.secrets.length > 0,
        local: address.target.local,
        insecure: address.target.insecure,
      };
      flow.target = address.target.display;
      flow.addressScrub = [
        ...(address.target.secrets.length ? [address.target.url, ...address.target.secrets] : []),
        ...flow.edit.addressScrub,
      ];
      // The catalog server (its name, risk and sign-in parameters) follows the address.
      flow.catalog = this.#catalogAt(address.target.url);
      flow.authorizationParams = allowedAuthorizationParams(flow.catalog?.authorizationParams);
    }
    const http = flow.http;
    if (parsed.kind === "open") {
      flow.pendingHeaders = null;
      flow.ownClient = null;
      flow.loginSettings = { authorizationServer: null, scopes: null };
      flow.scrub = [];
      flow.config = this.#configView(flow, "open");
      flow.http = {
        ...http,
        auth: "open",
        header: undefined,
        headers: undefined,
        login: undefined,
      };
      return this.#list(flow);
    }
    if (parsed.kind === "headers") {
      flow.pendingHeaders = parsed.headers;
      flow.ownClient = null;
      // A provider or scopes typed for a sign-in are not used if the headers lead to one.
      flow.loginSettings = { authorizationServer: null, scopes: null };
      flow.scrub = headerScrub(parsed.headers);
      flow.config = this.#configView(flow, "headers");
      return this.#probeHeaders(flow, http, parsed.headers);
    }
    flow.ownClient = parsed.ownClient;
    flow.loginSettings = parsed.settings;
    flow.pendingHeaders = parsed.headers;
    flow.scrub = [
      ...(parsed.ownClient?.client_secret ? [parsed.ownClient.client_secret] : []),
      ...headerScrub(parsed.headers),
    ];
    flow.config = this.#configView(flow, "login");
    if (flow.edit?.access.oauth) {
      // The saved connection may have renewed its sign-in since the edit opened: use the current one.
      const edit = flow.edit;
      const current = await this.#deps.secrets.get(edit.id).catch(() => null);
      if (this.#flow !== flow) return this.#snapshot(flow);
      if (current?.kind === "oauth") edit.access.oauth = current;
    }
    const reused = this.#reusableSignIn(flow, parsed);
    if (reused) {
      // Same address and same sign-in (only headers changed): the saved sign-in is tested again.
      flow.pending = reused;
      flow.reusedSignIn = true;
      flow.scrub = [...flow.scrub, ...oauthScrubValues(reused)];
      flow.http = {
        ...http,
        auth: "oauth",
        header: undefined,
        headers: parsed.headers ? Object.keys(parsed.headers) : undefined,
        login: flow.edit?.reference.login ? { ...flow.edit.reference.login } : undefined,
      };
      return this.#list(flow);
    }
    flow.http = {
      ...http,
      auth: "oauth",
      header: undefined,
      headers: parsed.headers ? Object.keys(parsed.headers) : undefined,
      login: undefined,
    };
    flow.stage = "needs-login";
    flow.explanation = parsed.ownClient ? OWN_CLIENT_EXPLANATION : LOGIN_EXPLANATION;
    return this.#emit(flow);
  }

  /**
   * An edit's new address, checked without changing the flow: unchanged (omitted, or as shown),
   * or a new address no other connection uses.
   */
  #parseAddress(
    flow: FlowState,
    text: unknown,
  ):
    | { kind: "same" }
    | { kind: "error"; message: string; step: DirectErrorStep }
    | { kind: "new"; target: Extract<ReturnType<typeof normalizeTarget>, { kind: "http" }> } {
    const edit = flow.edit;
    if (!edit || typeof text !== "string" || !flow.http) return { kind: "same" };
    const typed = text.trim();
    if (!typed || typed === flow.http.display) return { kind: "same" };
    const error = (message: string) => ({
      kind: "error" as const,
      message,
      step: "address" as const,
    });
    let target: ReturnType<typeof normalizeTarget>;
    if (typed === edit.reference.url) {
      // Back to the saved address (a secret one is shown masked).
      target = normalizeTarget(edit.url);
    } else {
      try {
        target = normalizeTarget(typed);
      } catch (cause) {
        return error(
          cause instanceof DirectTargetError
            ? cause.message
            : "Bastion could not read this address.",
        );
      }
    }
    if (target.kind !== "http") return error(EDIT_NOT_ADDRESS);
    if (target.url === flow.http.url) return { kind: "same" };
    if (target.secrets.length && !this.#deps.secrets.canStore()) {
      return error(SECRET_ADDRESS_REFUSED);
    }
    const other = this.#deps.store.findDirect({
      kind: "direct",
      transport: edit.reference.transport,
      url: target.display,
      auth: edit.reference.auth,
      ...(target.secrets.length ? { secretAddress: addressFingerprint(target.url) } : {}),
    });
    if (other && other.id !== edit.id) return error(ADDRESS_TAKEN);
    return { kind: "new", target };
  }

  /**
   * The saved sign-in an edit may test again: same address, same client (and secret), provider
   * and scopes. Anything else needs a new sign-in.
   */
  #reusableSignIn(
    flow: FlowState,
    parsed: Extract<ParsedMethod, { kind: "login" }>,
  ): OAuthSecret | null {
    const edit = flow.edit;
    const saved = edit?.access.oauth;
    if (!edit || !saved || edit.reference.auth !== "oauth" || flow.http?.url !== edit.url) {
      return null;
    }
    const login = edit.reference.login;
    const savedClient = login?.client === "own" ? edit.access.client : null;
    const settings = loginSettingsOf(edit.reference);
    const same =
      (savedClient?.client_id ?? null) === (parsed.ownClient?.client_id ?? null) &&
      (savedClient?.client_secret ?? null) === (parsed.ownClient?.client_secret ?? null) &&
      settings.authorizationServer === parsed.settings.authorizationServer &&
      settings.scopes === parsed.settings.scopes;
    return same ? structuredClone(saved) : null;
  }

  /** Checks a connection method without changing the flow. */
  #parseMethod(flow: FlowState, input: DirectConfigureInput): ParsedMethod {
    const form = input.form;
    if (form === "open") return { kind: "open" };
    const error = (message: string, step: DirectErrorStep): ParsedMethod => ({
      kind: "error",
      message,
      step,
    });
    const wantsHeaders = form === "headers" || (input.headers?.length ?? 0) > 0;
    let headers: Record<string, string> | null = null;
    if (wantsHeaders) {
      const parsed = this.#parseHeaders(flow, input.headers ?? [], form === "login");
      if (typeof parsed === "string") return error(parsed, "headers");
      headers = parsed;
    }
    if (form === "headers") {
      const refusal = this.#deps.secrets.refusal();
      if (refusal) return error(refusal, "headers");
      return { kind: "headers", headers: headers ?? {} };
    }
    // A browser sign-in: the person's own client when they give one, else a registration.
    const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
    const clientSecret = typeof input.clientSecret === "string" ? input.clientSecret.trim() : "";
    if (
      clientId.length > MAX_CLIENT_ID_LENGTH ||
      CONTROL_CHARACTERS.test(clientId) ||
      /\s/.test(clientId)
    ) {
      return error("Enter the Client ID as the service shows it.", "client");
    }
    if (clientSecret.length > MAX_KEY_LENGTH || CONTROL_CHARACTERS.test(clientSecret)) {
      return error("This client secret cannot be used; check that it was pasted whole.", "client");
    }
    if (clientSecret && !clientId) {
      return error("Enter the Client ID that goes with this secret.", "client");
    }
    const provider =
      typeof input.authorizationServer === "string" ? input.authorizationServer.trim() : "";
    if (provider) {
      let url: URL | null = null;
      try {
        url = new URL(provider);
      } catch {
        url = null;
      }
      // The address is saved in the clear: one that carries a credential is refused.
      if (
        !url ||
        provider.length > 2_000 ||
        !isAllowedProviderUrl(url) ||
        redactText(provider) !== provider
      ) {
        return error(PROVIDER_ADDRESS_REFUSED, "sign-in");
      }
    }
    const scopeText = typeof input.scopes === "string" ? input.scopes.trim() : "";
    const scopes = scopeText.split(/\s+/).filter(Boolean);
    if (
      scopeText.length > 1_000 ||
      scopes.some((scope) => !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope))
    ) {
      return error(
        "Enter the scopes separated by spaces, as the service names them (for example read:items profile).",
        "scope",
      );
    }
    if (clientSecret || headers) {
      const refusal = this.#deps.secrets.refusal();
      if (refusal) return error(refusal, clientSecret ? "client" : "headers");
    }
    // A secret left empty keeps the one given before for the same client.
    const savedClient = flow.edit?.access.client;
    const keptSecret = clientSecret
      ? undefined
      : flow.ownClient?.client_id === clientId
        ? flow.ownClient.client_secret
        : savedClient?.client_id === clientId
          ? savedClient.client_secret
          : undefined;
    const secret = clientSecret || keptSecret;
    return {
      kind: "login",
      headers,
      ownClient: clientId
        ? { client_id: clientId, ...(secret ? { client_secret: secret } : {}) }
        : null,
      settings: {
        authorizationServer: provider || null,
        scopes: scopes.length ? [...new Set(scopes)].join(" ") : null,
      },
    };
  }

  /**
   * Checks headers against the server: it answers (an open server behind them: list its tools),
   * asks for a sign-in on top (the headers then gate it), or still refuses (back to the form).
   */
  async #probeHeaders(
    flow: FlowState,
    http: HttpPlan,
    headers: Record<string, string>,
  ): Promise<DirectAddSnapshot> {
    flow.stage = "probing";
    this.#emit(flow);
    const probe = this.#deps.probe ?? probeServer;
    const result = await probe(http.url, {
      fetch: guardedFetch({ allowLocal: http.local, fetch: this.#deps.fetch }),
      local: http.local,
      label: hostLabel(http.url),
      signal: flow.abort.signal,
      headers,
    });
    if (this.#flow !== flow) return this.#snapshot(flow);
    const names = Object.keys(headers);
    const base = { ...http, header: undefined, login: undefined, headers: names };
    switch (result.kind) {
      case "open": {
        const key = savedKeyKept(flow.edit, headers);
        if (key) {
          // An older key connection whose header is unchanged stays a key connection.
          flow.http = {
            ...base,
            auth: "key",
            header: key.header === "Authorization" ? undefined : key.header,
            headers: undefined,
            transport: result.transport,
          };
          flow.pending = key;
          flow.pendingHeaders = null;
          return this.#list(flow);
        }
        flow.http = { ...base, auth: "headers", transport: result.transport };
        return this.#list(flow);
      }
      case "oauth":
        flow.http = {
          ...base,
          auth: "oauth",
          oauth: {
            ...(result.resourceMetadataUrl
              ? { resourceMetadataUrl: result.resourceMetadataUrl }
              : {}),
            ...(result.scope ? { scope: result.scope } : {}),
          },
        };
        flow.stage = "needs-login";
        flow.explanation = HEADERS_THEN_LOGIN_EXPLANATION;
        return this.#emit(flow);
      case "no-registration":
        flow.http = { ...base, auth: "oauth" };
        flow.stage = "choose-method";
        flow.config = this.#configView(flow, "login");
        flow.explanation = NO_REGISTRATION_EXPLANATION;
        return this.#emit(flow);
      case "key":
        return this.#headersRefused(flow, HEADERS_REFUSED);
      case "failed":
        if (result.scope !== undefined) {
          // Accepted but missing a permission: the scope is named, the values stay to fix.
          return this.#configError(flow, scrubText(result.reason, this.#scrub(flow)), "scope");
        }
        if (result.step) {
          // The address or its certificate failed, not the headers.
          return this.#configError(flow, scrubText(result.reason, this.#scrub(flow)), result.step);
        }
        return this.#headersRefused(
          flow,
          result.failure === "authorization"
            ? HEADERS_REFUSED
            : scrubText(result.reason, this.#scrub(flow)),
        );
    }
  }

  /** Back to the headers form: their values are dropped, the names stay for the person to fix. */
  #headersRefused(flow: FlowState, reason: string): DirectAddSnapshot {
    const names = Object.keys(flow.pendingHeaders ?? {});
    flow.pendingHeaders = null;
    flow.scrub = [];
    flow.config = this.#configView(flow, "headers", names);
    return this.#configError(flow, reason, "headers");
  }

  #configError(flow: FlowState, message: string, step: DirectErrorStep): DirectAddSnapshot {
    flow.stage = "choose-method";
    flow.error = message;
    flow.errorStep = step;
    return this.#emit(flow);
  }

  /**
   * Validates the headers the person entered. An omitted value keeps the one this flow already
   * holds for that name. An Authorization value without a scheme is sent as a Bearer token. With a
   * sign-in, Authorization belongs to its token.
   */
  #parseHeaders(
    flow: FlowState,
    input: unknown,
    withLogin: boolean,
  ): Record<string, string> | string {
    if (!Array.isArray(input) || !input.length) return "Add at least one header.";
    if (input.length > MAX_HEADERS) return `Bastion sends at most ${MAX_HEADERS} headers.`;
    const values: Record<string, string> = {};
    const seen = new Set<string>();
    for (const entry of input) {
      const name = typeof entry?.name === "string" ? entry.name.trim() : "";
      if (!HEADER_NAME.test(name) || RESERVED_HEADERS.has(name.toLowerCase())) {
        return `Enter a valid header name, such as X-API-Key${name ? ` (not ${name.slice(0, 64)})` : ""}.`;
      }
      if (withLogin && name.toLowerCase() === "authorization") {
        return "With a browser sign-in, Authorization carries the sign-in; remove that header.";
      }
      if (seen.has(name.toLowerCase())) return `The header ${name} is listed twice.`;
      seen.add(name.toLowerCase());
      const given = typeof entry?.value === "string" ? entry.value.trim() : "";
      const value = given || flow.pendingHeaders?.[name] || flow.edit?.access.headers?.[name] || "";
      if (!value) return `Enter a value for ${name}.`;
      if (value.length > MAX_KEY_LENGTH || CONTROL_CHARACTERS.test(value)) {
        return `The value of ${name} cannot be sent as a header; check that it was pasted whole.`;
      }
      values[name] =
        given && name.toLowerCase() === "authorization" && !/\s/.test(given)
          ? `Bearer ${given}`
          : value;
    }
    return values;
  }

  /** The method as the dialog shows it: names and which values Bastion holds, never the values. */
  #configView(
    flow: FlowState,
    form: DirectConfigView["form"],
    names: string[] = flow.pendingHeaders ? Object.keys(flow.pendingHeaders) : [],
  ): DirectConfigView {
    return {
      form,
      headers: names.map((name) => ({
        name,
        hasValue:
          typeof flow.pendingHeaders?.[name] === "string" ||
          typeof flow.edit?.access.headers?.[name] === "string",
      })),
      clientId: flow.ownClient?.client_id ?? null,
      hasClientSecret: Boolean(flow.ownClient?.client_secret),
      authorizationServer: flow.loginSettings.authorizationServer,
      scopes: flow.loginSettings.scopes,
    };
  }

  /**
   * An edit re-tests the saved sign-in unchanged and the service renews it meanwhile: the renewed
   * tokens go to the vault right away (the old refresh token may be rotated out), whatever the edit
   * ends with. Only while the vault still holds the sign-in that was renewed.
   */
  #keepRenewed(flow: FlowState, edit: EditBase, previous: OAuthSecret, renewed: OAuthSecret): void {
    edit.access.oauth = structuredClone(renewed);
    const prior = flow.keeping;
    const keeping = (async () => {
      if (prior) await prior;
      await saveRenewedSecret(this.#deps.secrets, edit.id, renewed, previous);
      // The saved connection's own client still holds the old tokens: it reconnects from the vault.
      await this.#deps.pool.close(edit.id);
    })().catch(() => undefined);
    flow.keeping = keeping;
    void keeping.finally(() => {
      if (flow.keeping === keeping) flow.keeping = null;
    });
  }

  /** Stops the browser sign-in in progress (its callback port closes) and waits for it to end. */
  async #stopLogin(flow: FlowState): Promise<void> {
    const login = flow.login;
    if (!login) return;
    flow.login = null;
    login.abort.abort();
    await login.done;
  }

  /**
   * Confirms an open server (lists its tools) or the preview (saves the connection). A catalog
   * server with a risk is saved only when the person accepted it (acceptRisk).
   */
  async confirm(
    flowId: string,
    options: { acceptRisk?: boolean } = {},
  ): Promise<DirectConfirmResult> {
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
    if (flow.catalog?.risk && options.acceptRisk !== true) {
      flow.error = RISK_NOT_ACCEPTED;
      flow.errorStep = null;
      return { flow: this.#emit(flow), connection: null };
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
    // A renewed saved sign-in is kept even when the edit is cancelled.
    if (flow.keeping) await flow.keeping;
    flow.pending = null;
    flow.pendingHeaders = null;
    flow.ownClient = null;
    flow.edit = null;
    flow.scrub = [];
    await this.#deps.pool.close(tempId(flow));
    this.#deps.onChanged(null);
  }

  #applyProbe(
    flow: FlowState,
    address: Pick<HttpPlan, "url" | "display" | "secretAddress" | "local" | "insecure">,
    result: ProbeResult,
  ): void {
    const plan = (
      auth: DirectAuth,
      transport: DirectHttpTransport = "streamable-http",
    ): HttpPlan => ({ ...address, transport, auth });
    if (
      address.insecure &&
      (result.kind === "key" ||
        result.kind === "oauth" ||
        result.kind === "no-registration" ||
        (result.kind === "failed" && result.failure === "authorization"))
    ) {
      // Credentials would travel unencrypted: explained, nothing saved.
      flow.http = plan("open");
      flow.stage = "explained";
      flow.canUseKey = false;
      flow.explanation = null;
      flow.error = INSECURE_SECRET_REFUSED;
      flow.errorStep = "address";
      return;
    }
    if (
      flow.metadataClient &&
      !flow.ownClient &&
      (result.kind === "key" ||
        result.kind === "oauth" ||
        result.kind === "no-registration" ||
        (result.kind === "failed" && result.failure === "authorization"))
    ) {
      // Signs in as Bastion's public client: nothing to register, no app to create.
      flow.http = {
        ...plan("oauth"),
        ...(result.kind === "oauth"
          ? {
              oauth: {
                ...(result.resourceMetadataUrl
                  ? { resourceMetadataUrl: result.resourceMetadataUrl }
                  : {}),
                ...(result.scope ? { scope: result.scope } : {}),
              },
            }
          : {}),
      };
      flow.stage = "needs-login";
      flow.canUseKey = true;
      flow.explanation = HOSTED_LOGIN_EXPLANATION;
      return;
    }
    if (flow.catalog && this.#applyCatalog(flow, flow.catalog, plan, result)) return;
    if (result.kind === "open" && flow.savedForm === "login") {
      // Connecting again a connection that signs in: an open listing never drops its sign-in
      // (Google lists its tools without one and refuses every call).
      flow.http = plan("oauth", result.transport);
      flow.stage = "needs-login";
      flow.canUseKey = true;
      flow.config = this.#configView(flow, "login");
      flow.explanation = flow.metadataClient ? HOSTED_LOGIN_EXPLANATION : SAVED_LOGIN_KEPT;
      return;
    }
    switch (result.kind) {
      case "open":
        flow.http = plan("open", result.transport);
        flow.stage = "confirm-open";
        flow.explanation = OPEN_EXPLANATION;
        return;
      case "key":
        // No sign-in Bastion can find: the person says how it connects (usually headers).
        flow.http = plan("key");
        flow.stage = "choose-method";
        flow.canUseKey = true;
        flow.config =
          flow.savedForm && flow.savedForm !== "open"
            ? this.#configView(flow, flow.savedForm)
            : this.#configView(flow, "headers", flow.presetHeaders ?? ["Authorization"]);
        flow.explanation = CHOOSE_METHOD_EXPLANATION;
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
        // No registration: the person can sign in with an app they created on the service.
        flow.http = plan("oauth");
        flow.stage = "choose-method";
        flow.canUseKey = true;
        flow.config = this.#configView(flow, "login");
        flow.explanation = NO_REGISTRATION_EXPLANATION;
        return;
      case "failed":
        if (result.failure === "authorization") {
          flow.http = plan("open");
          flow.stage = "choose-method";
          flow.config = flow.presetHeaders
            ? this.#configView(flow, "headers", flow.presetHeaders)
            : this.#configView(
                flow,
                flow.savedForm && flow.savedForm !== "open" ? flow.savedForm : "headers",
              );
          flow.explanation = CHOOSE_METHOD_EXPLANATION;
          flow.error = scrubText(result.reason, flow.addressScrub);
          return;
        }
        flow.stage = "failed";
        flow.error = scrubText(result.reason, flow.addressScrub);
        flow.errorStep = result.step ?? null;
        return;
    }
  }

  /**
   * A catalog server's method over what the probe found; the probe stays the truth on whether
   * the server answers (a failure other than a refusal fails as for any address). A server that
   * signs in only with the person's own app goes to that form even when it lists its tools without
   * credentials (Google); a key server goes to its headers whenever it asks for credentials.
   * Returns false to let the probe decide (auto, or an open key server).
   */
  #applyCatalog(
    flow: FlowState,
    catalog: CatalogPreset,
    plan: (auth: DirectAuth, transport?: DirectHttpTransport) => HttpPlan,
    result: ProbeResult,
  ): boolean {
    const refused =
      result.kind === "key" ||
      result.kind === "oauth" ||
      result.kind === "no-registration" ||
      (result.kind === "failed" && result.failure === "authorization");
    const oauth =
      result.kind === "oauth"
        ? {
            oauth: {
              ...(result.resourceMetadataUrl
                ? { resourceMetadataUrl: result.resourceMetadataUrl }
                : {}),
              ...(result.scope ? { scope: result.scope } : {}),
            },
          }
        : {};
    if (catalog.form === "login-own-client" && (refused || result.kind === "open")) {
      flow.http = {
        ...plan("oauth", result.kind === "open" ? result.transport : "streamable-http"),
        ...oauth,
      };
      flow.canUseKey = false;
      flow.config = this.#configView(flow, "login");
      if (flow.reconnectOf && flow.ownClient) {
        // Connecting again with the app it already signs in with: the person only signs in.
        flow.stage = "needs-login";
        flow.explanation = ownAppReusedExplanation(catalog.service, flow.ownClient.client_id);
      } else {
        flow.stage = "choose-method";
        flow.explanation = ownAppExplanation(catalog.service);
      }
      return true;
    }
    if (catalog.form === "headers" && refused) {
      flow.http = { ...plan("key"), ...oauth };
      flow.stage = "choose-method";
      flow.canUseKey = true;
      flow.config = this.#configView(
        flow,
        "headers",
        flow.pendingHeaders
          ? Object.keys(flow.pendingHeaders)
          : (flow.presetHeaders ?? ["Authorization"]),
      );
      flow.explanation = CATALOG_KEY_EXPLANATION;
      return true;
    }
    return false;
  }

  /** Refuses a header value, key or sign-in for plain http off this computer. */
  #insecureRefused(flow: FlowState): DirectAddSnapshot {
    flow.error = INSECURE_SECRET_REFUSED;
    flow.errorStep = "address";
    return this.#emit(flow);
  }

  /** All values to keep out of any text: the pending secret and the address's secret parts. */
  #scrub(flow: FlowState): string[] {
    const saved = flow.edit?.access;
    return [
      ...flow.scrub,
      ...flow.addressScrub,
      ...headerScrub(saved?.headers ?? null),
      ...(saved?.client?.client_secret ? [saved.client.client_secret] : []),
      ...(saved?.oauth ? oauthScrubValues(saved.oauth) : []),
    ];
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
        headers: flow.pendingHeaders,
        detect: true,
        // A sign-in renewed while listing is the one to save; its values stay scrubbed too.
        onRenewed: (renewed) => {
          if (this.#flow !== flow || flow.pending?.kind !== "oauth") return;
          const previous = flow.pending;
          flow.pending = renewed;
          flow.scrub = [...new Set([...flow.scrub, ...oauthScrubValues(renewed)])];
          if (flow.reusedSignIn && flow.edit) this.#keepRenewed(flow, flow.edit, previous, renewed);
        },
      });
    } catch (error) {
      if (this.#flow !== flow) return this.#snapshot(flow);
      await this.#deps.pool.close(tempId(flow));
      const outcome = classifyDirectError(error, label, this.#scrub(flow));
      const networkStep = directErrorStep(error);
      const auth = flow.http?.auth;
      if ((auth === "headers" || auth === "key") && error instanceof DirectScopeError) {
        // The credentials work but lack a permission the server names: the service grants it.
        const message = scrubText(error.message, this.#scrub(flow));
        if (auth === "headers") {
          flow.config = this.#configView(flow, "headers");
          return this.#configError(flow, message, "scope");
        }
        flow.stage = previous === "listing" ? "needs-key" : previous;
        flow.error = message;
        flow.errorStep = "scope";
        flow.pending = null;
        flow.scrub = [];
        return this.#emit(flow);
      }
      if (auth === "headers") {
        if (networkStep) {
          // The address or its certificate failed, not the headers: their values stay.
          flow.config = this.#configView(flow, "headers");
          return this.#configError(flow, outcome.reason ?? HEADERS_REFUSED, networkStep);
        }
        return this.#headersRefused(
          flow,
          outcome.state === "needs-connect" ? HEADERS_REFUSED : (outcome.reason ?? HEADERS_REFUSED),
        );
      }
      if (auth === "open" && flow.config) {
        // Set up by hand: back to the choice, so the person can pick another method. A refusal
        // means the server wants credentials (headers or a sign-in), not another address.
        return outcome.state === "needs-connect"
          ? this.#configError(flow, OPEN_REFUSED, "headers")
          : this.#configError(
              flow,
              outcome.reason ?? "Bastion could not list this server's tools.",
              networkStep ?? "address",
            );
      }
      if (flow.command) {
        // Back to the command: the person can fix a value, or edit the command and start again.
        flow.stage = "confirm-command";
        flow.error = outcome.reason;
      } else if (auth === "oauth") {
        // Back to the sign-in step: the person can sign in again or use a key.
        flow.stage = "needs-login";
        if (error instanceof DirectScopeError) {
          // The server named the permission it wants: the person can pin it and sign in again.
          flow.error = scrubText(error.message, this.#scrub(flow));
          flow.errorStep = "scope";
        } else {
          flow.error = outcome.state === "needs-connect" ? LOGIN_NOT_ACCEPTED : outcome.reason;
          flow.errorStep = networkStep ?? "sign-in";
        }
        flow.pending = null;
        flow.reusedSignIn = false;
        flow.scrub = [
          ...headerScrub(flow.pendingHeaders),
          ...(flow.ownClient?.client_secret ? [flow.ownClient.client_secret] : []),
        ];
      } else if (auth === "key") {
        // Stay on the key step: the person can fix the key or try again.
        flow.stage = previous === "listing" ? "needs-key" : previous;
        flow.error = outcome.state === "needs-connect" ? KEY_REFUSED : outcome.reason;
        flow.errorStep = networkStep;
        flow.pending = null;
        flow.scrub = [];
      } else {
        flow.stage = "failed";
        flow.error = outcome.reason;
        flow.errorStep = networkStep;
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
          ...(http?.headers?.length ? { headers: [...http.headers] } : {}),
          ...(http?.auth === "oauth" && http.login?.authorizationServer
            ? { authorizationServer: http.login.authorizationServer }
            : {}),
          ...(http?.auth === "oauth" && http.login?.scopes ? { scopes: http.login.scopes } : {}),
        };
    return {
      proposalId: flow.flowId,
      origin: "direct",
      via: label,
      items: [
        {
          itemId: "direct",
          name: (
            flow.catalog?.name ?? scrubText(listed.serverName ?? label, this.#scrub(flow))
          ).slice(0, 120),
          server: label,
          app: null,
          tools,
          testRead: candidates[0] ?? null,
          testCandidates: candidates,
          testReadSource: candidates.length ? "bastion" : null,
          needsSignIn: false,
          defaultSelected: !flow.catalog?.risk,
          ...(flow.catalog?.risk ? { risk: flow.catalog.risk } : {}),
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
      ...(http.headers?.length ? { headers: [...http.headers] } : {}),
      ...(http.login ? { login: { ...http.login } } : {}),
      ...(http.secretAddress ? { secretAddress: addressFingerprint(http.url) } : {}),
    };
  }

  /**
   * Saves the connection: the new vault entries first, then the record, so a saved record never
   * lacks its access; entries the connection no longer uses are deleted only once the record is
   * saved. A failed record write, or a cancel that arrives meanwhile, puts the previous vault
   * entries (and record) back, so nothing mismatched is left behind.
   */
  async #save(flow: FlowState): Promise<DirectConfirmResult> {
    const item = (flow.preview as ConnectionPreview).items[0];
    if (!item) throw new Error("There is nothing to save.");
    flow.stage = "saving";
    flow.error = null;
    flow.errorStep = null;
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
    // A renewed saved sign-in still being written lands first, so it is what "before" holds.
    if (flow.keeping) await flow.keeping;
    const reference = this.#reference(flow);
    const store = this.#deps.store;
    const secrets = this.#deps.secrets;
    const edit = flow.edit;
    const failed = (message: string, step: DirectErrorStep | null): DirectConfirmResult => {
      if (this.#flow === flow) {
        flow.stage = "preview";
        flow.error = scrubText(message, this.#scrub(flow));
        flow.errorStep = step;
        this.#emit(flow);
      }
      return { flow: this.#flow === flow ? this.#snapshot(flow) : null, connection: null };
    };
    let existing: McpConnection | null;
    if (edit) {
      // An edit keeps its connection: another one with the same address is never overwritten.
      existing = store.get(edit.id);
      if (!existing) return failed(EDIT_GONE, null);
      const other = store.findDirect(reference);
      if (other && other.id !== edit.id) return failed(ADDRESS_TAKEN, "address");
    } else {
      existing =
        store.findDirect(reference) ?? (flow.reconnectOf ? store.get(flow.reconnectOf) : null);
    }
    const previous = existing?.reference.kind === "direct" ? existing : null;
    const id = previous ? previous.id : `conn_${randomUUID()}`;
    const http = flow.http;
    const writes: Array<[string, DirectSecret | null]> = [];
    // The saved sign-in, re-tested unchanged, is already in the vault: whatever renewal landed
    // there since (this flow's own, or the live connection's) is never overwritten by older tokens.
    const keepSaved =
      edit !== null &&
      flow.reusedSignIn &&
      (await secrets.get(id).catch(() => null))?.kind === "oauth";
    if (!keepSaved) writes.push([id, flow.pending]);
    writes.push([addressSecretId(id), http?.secretAddress ? { kind: "url", url: http.url } : null]);
    if (http) {
      writes.push([
        headersSecretId(id),
        flow.pendingHeaders && http.headers?.length
          ? { kind: "headers", values: { ...flow.pendingHeaders } }
          : null,
      ]);
    }
    const puts = writes.filter((write): write is [string, DirectSecret] => write[1] !== null);
    const obsolete = writes.filter(([, value]) => value === null).map(([key]) => key);
    const before = new Map<string, DirectSecret | null>();
    const restore = async () => {
      for (const [key, value] of before) {
        if (value) await secrets.put(key, value).catch(() => undefined);
        else await secrets.delete(key).catch(() => undefined);
      }
    };
    let connection: McpConnection | null = null;
    try {
      for (const [key, value] of puts) {
        before.set(key, previous ? await secrets.get(key) : null);
        if (flow.cancelled) break;
        await secrets.put(key, value);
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
      return failed(
        error instanceof Error ? error.message : "Bastion could not save this connection.",
        null,
      );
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
    // Saved: the entries this connection no longer uses go (a leftover one is never read).
    for (const key of obsolete) await secrets.delete(key).catch(() => undefined);
    this.#flow = null;
    flow.pending = null;
    flow.pendingHeaders = null;
    flow.ownClient = null;
    flow.edit = null;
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
          flow.stage === "choose-method" ||
          flow.addressScrub.length > 0 ||
          (flow.command?.envNames.length ?? 0) > 0) &&
        !this.#deps.secrets.canStore(),
      preview: flow.preview ? structuredClone(flow.preview) : null,
      reconnectOf: flow.reconnectOf,
      command: flow.command ? commandView(flow.command) : null,
      canChooseMethod: canChooseMethod(flow),
      config: flow.config ? structuredClone(flow.config) : null,
      redirectUrl:
        flow.kind === "http"
          ? directRedirectUrl(this.#deps.loginOptions?.redirectPort ?? DIRECT_REDIRECT_PORT)
          : null,
      warning: flow.http?.insecure || flow.staged?.insecure ? INSECURE_WARNING : null,
      editOf: flow.edit?.id ?? null,
      errorStep: flow.error ? flow.errorStep : null,
      catalog: flow.catalog
        ? { entryId: flow.catalog.entryId, serverId: flow.catalog.serverId }
        : null,
    };
  }
}

/** Whether a saved sign-in used Bastion's public client record (its URL is the Client ID). */
function isMetadataLogin(reference: HttpReference): boolean {
  return (
    reference.auth === "oauth" &&
    reference.login?.client === "registered" &&
    reference.login.clientId === BASTION_CLIENT_METADATA_URL
  );
}

/**
 * An authorization server as compared for reusing a client: origin and path without trailing
 * slashes (https://accounts.google.com and https://accounts.google.com/ are the same); null when
 * it is not an address.
 */
export function normalizeProvider(text: string): string | null {
  try {
    const url = new URL(text.trim());
    if (url.username || url.password) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** The provider and pinned scopes a saved sign-in uses (none for other methods). */
function loginSettingsOf(reference: HttpReference): LoginSettings {
  const login = reference.auth === "oauth" ? reference.login : undefined;
  return {
    authorizationServer: login?.authorizationServer ?? null,
    scopes: login?.scopes ?? null,
  };
}

/**
 * Header values to keep out of any text: each value, and an Authorization value without its
 * scheme too (the person may have typed the bare token).
 */
function headerScrub(values: Record<string, string> | null): string[] {
  const scrub: string[] = [];
  for (const value of Object.values(values ?? {})) {
    scrub.push(value);
    const bare = /^\S+\s+(\S.*)$/.exec(value)?.[1];
    if (bare && /^(bearer|basic|token)\s/i.test(value)) scrub.push(bare);
  }
  return scrub;
}

/** Stages at which the person may set up the connection method by hand. */
const CHOOSE_METHOD_STAGES: ReadonlySet<DirectAddStage> = new Set([
  "confirm-open",
  "choose-method",
  "needs-key",
  "needs-login",
  "waiting-browser",
  "explained",
]);

function canChooseMethod(flow: FlowState): boolean {
  if (flow.kind !== "http" || flow.http === null || !CHOOSE_METHOD_STAGES.has(flow.stage)) {
    return false;
  }
  // Refused for plain http: no method but open would be accepted, and open was refused.
  return !(flow.http.insecure && flow.stage === "explained");
}

/**
 * The saved key of an edited key connection when the headers entered are exactly its one header
 * (same name, same value); null otherwise.
 */
function savedKeyKept(
  edit: EditBase | null,
  headers: Record<string, string>,
): Extract<DirectSecret, { kind: "key" }> | null {
  if (edit?.reference.auth !== "key") return null;
  const saved = Object.entries(edit.access.headers ?? {});
  const given = Object.entries(headers);
  if (saved.length !== 1 || given.length !== 1) return null;
  const [[savedName, savedValue]] = saved as [[string, string]];
  const [[name, value]] = given as [[string, string]];
  if (name.toLowerCase() !== savedName.toLowerCase() || value !== savedValue) return null;
  return { kind: "key", header: savedName, value: savedValue };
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
      (/user name or password|looks like a credential/.test(error.message) ||
        error.message === INSECURE_SECRET_ADDRESS)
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

function newFlow(target: string, reconnectOf: string | null): FlowState {
  return {
    flowId: `direct_${randomUUID()}`,
    stage: "probing",
    target,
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
    config: null,
    pendingHeaders: null,
    ownClient: null,
    loginSettings: { authorizationServer: null, scopes: null },
    edit: null,
    reusedSignIn: false,
    keeping: null,
    savedForm: null,
    presetHeaders: null,
    errorStep: null,
    catalog: null,
    authorizationParams: null,
    metadataClient: false,
    hostedChecked: false,
    cancelled: false,
    saving: null,
  };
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
  headers?: string[];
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
    ...(plan.headers?.length ? { headers: [...plan.headers] } : {}),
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
