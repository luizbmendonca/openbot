// @vitest-environment node

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { directRedirectUrl } from "../../shared/connections";
import type { DirectAddSnapshot } from "../../shared/ipc";
import type { SecretVault } from "../secret-vault";
import type { CodexOriginBridge } from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import {
  ConnectionsService,
  type DirectConnectionsDeps,
  REMOVE_REVOKE_HINT,
} from "./connections-service";
import { DirectClientPool } from "./direct-client";
import {
  ADDRESS_TAKEN,
  EDIT_EXPLANATION,
  HEADERS_REFUSED,
  HEADERS_THEN_LOGIN_EXPLANATION,
  NO_REGISTRATION_EXPLANATION,
  OPEN_REFUSED,
  OWN_CLIENT_EXPLANATION,
  REGISTRATION_REFUSED_EXPLANATION,
} from "./direct-flow";
import {
  DirectLoginError,
  issuerMismatchMessage,
  LOGIN_CLIENT_REFUSED,
  LOGIN_NO_PKCE,
  LOGIN_REFUSED,
  LOGIN_SCOPE_REFUSED,
  LOGIN_TIMEOUT,
  LOGIN_UNSUPPORTED_CLIENT_AUTH,
  LOGIN_UNSUPPORTED_MACHINE,
  PROVIDER_ADDRESS_REFUSED,
  portBusyMessage,
  providerNotFoundMessage,
} from "./direct-oauth";
import {
  addressSecretId,
  CONNECTION_SECRETS_FILE,
  DirectSecretStore,
  headersSecretId,
} from "./direct-secrets";
import type { FetchFn } from "./direct-url";
import { saveRenewedSecret } from "./direct-wiring";
import {
  approvingBrowser,
  type FakeMcpOptions,
  type FakeMcpServer,
  startFakeMcpServer,
} from "./testing/fake-mcp-server";

const PROXY_CLIENT = "proxy-client-SYNTH-7f3a";
const PROXY_TOKEN = "proxy-token-SYNTH-9c41d2";
const CLIENT_SECRET = "client-secret-SYNTH-55e1b0";

let root: string;
const servers: FakeMcpServer[] = [];
const services: ConnectionsService[] = [];
const blockers: Server[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-manual-"));
});

afterEach(async () => {
  for (const service of services.splice(0)) await service.stopDirect();
  for (const server of servers.splice(0)) await server.close();
  for (const blocker of blockers.splice(0)) {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
  await rm(root, { recursive: true, force: true });
});

async function fakeServer(options: FakeMcpOptions): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer(options);
  servers.push(server);
  return server;
}

/** A port nothing listens on now (the own client's fixed port, without colliding across tests). */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function fakeVault(): SecretVault {
  return {
    kind: () => "os",
    encrypt: (plain) => Buffer.from([...plain].reverse().join("")).toString("base64"),
    decrypt: (cipher) => [...Buffer.from(cipher, "base64").toString()].reverse().join(""),
  };
}

interface Harness {
  service: ConnectionsService;
  secrets: DirectSecretStore;
  flows: Array<DirectAddSnapshot | null>;
  opened: string[];
  clock: { now: number };
  redirectPort: number;
}

async function createService(
  options: {
    redirectPort?: number;
    timeoutMs?: number;
    login?: DirectConnectionsDeps["login"];
    probe?: DirectConnectionsDeps["probe"];
    /** The network as Bastion sees it (for example to give a test server another address). */
    fetch?: FetchFn;
    /** Maps the address the browser opens (with fetch, to reach a test server elsewhere). */
    browserAddress?: (url: string) => string;
  } = {},
): Promise<Harness> {
  const flows: Array<DirectAddSnapshot | null> = [];
  const opened: string[] = [];
  const clock = { now: Date.now() };
  const redirectPort = options.redirectPort ?? (await freePort());
  const bridge = {
    reset: () => undefined,
    listServers: async () => [],
    takeElicitation: () => false,
    callTool: async () => ({ content: [] }),
  } as unknown as CodexOriginBridge;
  const secrets = new DirectSecretStore(root, fakeVault(), false);
  const pool = new DirectClientPool({
    secretFor: (id) => secrets.get(id),
    requestTimeoutMs: 5_000,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    now: () => clock.now,
    saveSecret: (id, secret, previous) => saveRenewedSecret(secrets, id, secret, previous),
  });
  const service = new ConnectionsService(new ConnectionStore(root), bridge, () => undefined, {
    pool,
    secrets,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    openExternal: options.browserAddress
      ? (url) => {
          opened.push(url);
          return approvingBrowser()(options.browserAddress?.(url) ?? url);
        }
      : approvingBrowser(opened),
    loginOptions: { timeoutMs: options.timeoutMs ?? 10_000, redirectPort },
    ...(options.login ? { login: options.login } : {}),
    ...(options.probe ? { probe: options.probe } : {}),
    onFlowChanged: (flow) => flows.push(flow),
  });
  await service.initialize();
  services.push(service);
  return { service, secrets, flows, opened, clock, redirectPort };
}

function call(service: ConnectionsService, connectionId: string) {
  return service.handleTool({
    threadId: "thread-any",
    turnId: "turn-1",
    callId: "call-1",
    namespace: "bastion_connections",
    tool: "call_connection_tool",
    arguments: { connectionId, tool: "list_items" },
  });
}

function listConnections(service: ConnectionsService) {
  return service.handleTool({
    threadId: "thread-any",
    turnId: "turn-1",
    callId: "call-2",
    namespace: "bastion_connections",
    tool: "list_connections",
    arguments: {},
  });
}

async function readText(name: string): Promise<string> {
  return readFile(join(root, name), "utf8").catch(() => "");
}

async function files(): Promise<string[]> {
  return (await readdir(root)).sort();
}

async function secretIds(): Promise<string[]> {
  const text = await readText(CONNECTION_SECRETS_FILE);
  return text ? Object.keys(JSON.parse(text).entries).sort() : [];
}

function twoHeaderServer(): Promise<FakeMcpServer> {
  return fakeServer({
    mode: "headers",
    requiredHeaders: { "X-Proxy-Client": PROXY_CLIENT, "X-Proxy-Token": PROXY_TOKEN },
  });
}

const HEADERS = [
  { name: "X-Proxy-Client", value: PROXY_CLIENT },
  { name: "X-Proxy-Token", value: PROXY_TOKEN },
];

describe("choose method: headers", () => {
  it("connects a server behind two headers whose values stay in the vault", async () => {
    const server = await twoHeaderServer();
    const harness = await createService();
    const { service } = harness;

    const started = await service.direct.start(server.url);
    expect(started).toMatchObject({ stage: "choose-method", canChooseMethod: true });
    expect(started.config?.form).toBe("headers");

    const wrong = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: [
        { name: "X-Proxy-Client", value: PROXY_CLIENT },
        { name: "X-Proxy-Token", value: "wrong-SYNTH-token" },
      ],
    });
    expect(wrong).toMatchObject({
      stage: "choose-method",
      error: HEADERS_REFUSED,
      errorStep: "headers",
      config: {
        form: "headers",
        headers: [
          { name: "X-Proxy-Client", hasValue: false },
          { name: "X-Proxy-Token", hasValue: false },
        ],
      },
    });

    const listed = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: HEADERS,
    });
    expect(listed.stage).toBe("preview");
    expect(listed.preview?.items[0]?.direct).toMatchObject({
      auth: "headers",
      headers: ["X-Proxy-Client", "X-Proxy-Token"],
    });
    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(saved.connection?.reference).toEqual({
      kind: "direct",
      transport: "streamable-http",
      url: server.url,
      auth: "headers",
      headers: ["X-Proxy-Client", "X-Proxy-Token"],
    });
    await expect(service.test(id)).resolves.toMatchObject({ state: "available" });
    expect((await call(service, id)).success).toBe(true);
    const last = server.receivedHeaders.at(-1);
    expect(last?.["x-proxy-client"]).toBe(PROXY_CLIENT);
    expect(last?.["x-proxy-token"]).toBe(PROXY_TOKEN);

    expect(JSON.parse(await readText("connections.json")).version).toBe(3);
    expect(await secretIds()).toEqual([headersSecretId(id)]);
    await expect(harness.secrets.get(headersSecretId(id))).resolves.toEqual({
      kind: "headers",
      values: { "X-Proxy-Client": PROXY_CLIENT, "X-Proxy-Token": PROXY_TOKEN },
    });
    const visible = [
      await readText("connections.json"),
      await readText(CONNECTION_SECRETS_FILE),
      JSON.stringify(harness.flows),
      JSON.stringify(service.list()),
      JSON.stringify(await listConnections(service)),
    ].join("\n");
    for (const secret of [PROXY_CLIENT, PROXY_TOKEN, "wrong-SYNTH-token"]) {
      expect(visible).not.toContain(secret);
    }

    // After a restart the connection still sends its headers.
    await service.stopDirect();
    const second = await createService();
    expect(second.service.list()).toEqual([expect.objectContaining({ id, state: "available" })]);
    expect((await call(second.service, id)).success).toBe(true);

    // Remove deletes the header values too.
    await expect(second.service.remove(id)).resolves.toEqual({ revokeHint: REMOVE_REVOKE_HINT });
    expect(await files()).toEqual(["connections.json"]);
    expect(JSON.parse(await readText("connections.json"))).toEqual({
      version: 1,
      connections: [],
    });
  });

  it("checks header names before contacting the server again, and cancel saves nothing", async () => {
    const server = await twoHeaderServer();
    const { service } = await createService();
    const started = await service.direct.start(server.url);
    const contacted = server.receivedHeaders.length;

    const duplicate = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: [
        { name: "X-Proxy-Token", value: "a" },
        { name: "x-proxy-token", value: "b" },
      ],
    });
    expect(duplicate).toMatchObject({ stage: "choose-method", errorStep: "headers" });
    expect(duplicate.error).toMatch(/twice/);
    const reserved = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: [{ name: "Content-Type", value: "x" }],
    });
    expect(reserved.error).toMatch(/valid header name/);
    const empty = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: [{ name: "X-Proxy-Token" }],
    });
    expect(empty.error).toMatch(/Enter a value for X-Proxy-Token/);
    expect(server.receivedHeaders.length).toBe(contacted);

    const listed = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: HEADERS,
    });
    expect(listed.stage).toBe("preview");
    await service.direct.cancel(started.flowId);
    expect(service.list()).toEqual([]);
    expect(await files()).toEqual([]);
  });

  it("sets up an open server by hand from the automatic outcome", async () => {
    const server = await fakeServer({ mode: "open" });
    const { service } = await createService();
    const started = await service.direct.start(server.url);
    expect(started).toMatchObject({ stage: "confirm-open", canChooseMethod: true });
    const listed = await service.direct.configure(started.flowId, { form: "open" });
    expect(listed).toMatchObject({ stage: "preview", config: { form: "open" } });
    const saved = await service.direct.confirm(started.flowId);
    expect(saved.connection?.reference).toMatchObject({ auth: "open" });
    // An open record needs no version 3.
    expect(JSON.parse(await readText("connections.json")).version).toBe(2);
  });

  it("asks to connect again when the header values are not on this computer", async () => {
    const server = await twoHeaderServer();
    const first = await createService();
    const started = await first.service.direct.start(server.url);
    await first.service.direct.configure(started.flowId, { form: "headers", headers: HEADERS });
    const id = (await first.service.direct.confirm(started.flowId)).connection?.id ?? "";
    await first.service.test(id);
    await first.service.stopDirect();
    await first.secrets.delete(headersSecretId(id));

    const second = await createService();
    expect(second.service.list()).toEqual([
      expect.objectContaining({ id, state: "needs-connect" }),
    ]);
  });
});

describe("choose method: login with the person's own client", () => {
  async function preregistered(
    harness: Harness,
    options: Partial<FakeMcpOptions> & { secret?: string; redirect?: string } = {},
  ): Promise<FakeMcpServer> {
    return fakeServer({
      mode: "oauth-preregistered",
      clients: [
        {
          client_id: "own-client-SYNTH",
          ...(options.secret ? { client_secret: options.secret } : {}),
          redirect_uris: [options.redirect ?? directRedirectUrl(harness.redirectPort)],
        },
      ],
      ...options,
    });
  }

  it("signs in with a public client on the fixed redirect URL shown before the sign-in", async () => {
    const harness = await createService();
    const server = await preregistered(harness);
    const started = await harness.service.direct.start(server.url);
    // No registration endpoint: no dead end, the login form is preselected.
    expect(started).toMatchObject({
      stage: "choose-method",
      explanation: NO_REGISTRATION_EXPLANATION,
      config: { form: "login" },
      redirectUrl: directRedirectUrl(harness.redirectPort),
    });

    const ready = await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    expect(ready).toMatchObject({
      stage: "needs-login",
      explanation: OWN_CLIENT_EXPLANATION,
      config: { form: "login", clientId: "own-client-SYNTH", hasClientSecret: false },
    });
    const signedIn = await harness.service.direct.login(started.flowId);
    expect(signedIn).toMatchObject({ stage: "preview", error: null });
    const authorize = server.oauth.authorizeRequests[0];
    expect(authorize?.get("client_id")).toBe("own-client-SYNTH");
    expect(authorize?.get("redirect_uri")).toBe(directRedirectUrl(harness.redirectPort));
    expect(authorize?.get("code_challenge_method")).toBe("S256");
    expect(server.oauth.registrations).toBe(0);
    expect(server.oauth.tokenAuth).toEqual(["none"]);

    const saved = await harness.service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(saved.connection?.reference).toMatchObject({
      auth: "oauth",
      login: { client: "own", clientId: "own-client-SYNTH" },
    });
    expect(JSON.parse(await readText("connections.json")).version).toBe(3);
    await expect(harness.service.test(id)).resolves.toMatchObject({ state: "available" });
  });

  it("keeps a client secret only in the vault and authenticates renewals with it", async () => {
    const harness = await createService();
    const server = await preregistered(harness, { secret: CLIENT_SECRET });
    const started = await harness.service.direct.start(server.url);
    const ready = await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: CLIENT_SECRET,
    });
    expect(ready.config).toMatchObject({ clientId: "own-client-SYNTH", hasClientSecret: true });
    await harness.service.direct.login(started.flowId);
    const saved = await harness.service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(server.oauth.tokenAuth).toEqual(["basic"]);
    await expect(harness.secrets.get(id)).resolves.toMatchObject({
      kind: "oauth",
      client: { client_id: "own-client-SYNTH", client_secret: CLIENT_SECRET },
    });

    // The token expires: the renewal authenticates with the client secret.
    harness.clock.now += 2 * 60 * 60 * 1000;
    expect((await call(harness.service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(1);
    expect(server.oauth.tokenAuth).toEqual(["basic", "basic"]);

    const visible = [
      await readText("connections.json"),
      await readText(CONNECTION_SECRETS_FILE),
      JSON.stringify(harness.flows),
      JSON.stringify(harness.service.list()),
      JSON.stringify(await listConnections(harness.service)),
    ].join("\n");
    expect(visible).not.toContain(CLIENT_SECRET);

    await harness.service.remove(id);
    expect(await files()).toEqual(["connections.json"]);
  });

  it("names the client step when the service refuses the secret, and saves nothing", async () => {
    const harness = await createService();
    const server = await preregistered(harness, { secret: CLIENT_SECRET });
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: "wrong-secret-SYNTH",
    });
    const refused = await harness.service.direct.login(started.flowId);
    expect(refused).toMatchObject({
      stage: "needs-login",
      error: LOGIN_CLIENT_REFUSED,
      errorStep: "client",
    });
    expect(JSON.stringify(harness.flows)).not.toContain("wrong-secret-SYNTH");
    expect(await files()).toEqual([]);
  });

  it("names the scope step when the service refuses the scopes", async () => {
    const harness = await createService();
    const server = await preregistered(harness, {
      scopesSupported: ["read", "admin"],
      allowedScopes: ["read"],
    });
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    const refused = await harness.service.direct.login(started.flowId);
    expect(refused).toMatchObject({
      stage: "needs-login",
      error: LOGIN_SCOPE_REFUSED,
      errorStep: "scope",
    });
    expect(server.oauth.authorizeRequests[0]?.get("scope")).toBe("read admin");
  });

  it("reports a refusal in the browser as the sign-in step", async () => {
    const harness = await createService();
    const server = await preregistered(harness);
    server.oauth.deny = true;
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "needs-login",
      error: LOGIN_REFUSED,
      errorStep: "sign-in",
    });
  });

  it("explains a busy redirect port without a random fallback", async () => {
    const harness = await createService();
    const server = await preregistered(harness);
    const blocker = createServer();
    blockers.push(blocker);
    await new Promise<void>((resolve) =>
      blocker.listen(harness.redirectPort, "127.0.0.1", resolve),
    );
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    const busy = await harness.service.direct.login(started.flowId);
    expect(busy).toMatchObject({
      stage: "needs-login",
      error: portBusyMessage(harness.redirectPort),
      errorStep: "redirect",
    });
    expect(busy.error).toMatch(/in use by another program/);
    expect(harness.opened).toEqual([]);
    expect(server.oauth.authorizeRequests).toEqual([]);
  });

  it("stops waiting when the service does not accept the redirect URL", async () => {
    const harness = await createService({ timeoutMs: 400 });
    const server = await preregistered(harness, { redirect: "http://127.0.0.1:1/elsewhere" });
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "needs-login",
      error: LOGIN_TIMEOUT,
    });
    expect(harness.opened).toHaveLength(1);
  });

  it("offers its own client after a refused registration, and keeps registration on a random port", async () => {
    const harness = await createService();
    const server = await fakeServer({ mode: "oauth" });
    server.oauth.registrationError = "invalid_redirect_uri";
    const started = await harness.service.direct.start(server.url);
    expect(started).toMatchObject({ stage: "needs-login" });
    const refused = await harness.service.direct.login(started.flowId);
    expect(refused).toMatchObject({
      stage: "choose-method",
      explanation: REGISTRATION_REFUSED_EXPLANATION,
      config: { form: "login" },
    });

    server.oauth.clients.push({
      client_id: "own-client-SYNTH",
      redirect_uris: [directRedirectUrl(harness.redirectPort)],
    });
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
    expect(server.oauth.authorizeRequests.at(-1)?.get("redirect_uri")).toBe(
      directRedirectUrl(harness.redirectPort),
    );

    // Registration (no client given) still listens on a random port.
    const other = await fakeServer({ mode: "oauth" });
    const again = await harness.service.direct.start(other.url);
    await harness.service.direct.login(again.flowId);
    const redirect = other.oauth.authorizeRequests[0]?.get("redirect_uri") ?? "";
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(redirect).not.toBe(directRedirectUrl(harness.redirectPort));
    expect(other.oauth.registrations).toBe(1);
  });
});

const OWN_CLIENT = "own-client-SYNTH";
const GATE = { "X-Proxy-Client": PROXY_CLIENT, "X-Proxy-Token": PROXY_TOKEN };

function ownClient(harness: Harness, secret?: string) {
  return {
    client_id: OWN_CLIENT,
    ...(secret ? { client_secret: secret } : {}),
    redirect_uris: [directRedirectUrl(harness.redirectPort)],
  };
}

describe("choose method: provider the person types, pinned scopes", () => {
  it("signs in with a typed issuer when the server names none, and reuses it to connect again", async () => {
    const harness = await createService();
    const { service } = harness;
    const server = await fakeServer({
      mode: "oauth-preregistered",
      noPrm: true,
      clients: [ownClient(harness)],
    });
    const started = await service.direct.start(server.url);
    expect(started.stage).toBe("choose-method");

    const ready = await service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: ` ${server.asOrigin} `,
    });
    expect(ready).toMatchObject({
      stage: "needs-login",
      config: { form: "login", authorizationServer: server.asOrigin, scopes: null },
    });
    await expect(service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
    expect(
      server.requests.some(
        (request) =>
          request.listener === "as" && request.path === "/.well-known/oauth-authorization-server",
      ),
    ).toBe(true);
    expect(server.oauth.authorizeRequests[0]?.get("client_id")).toBe(OWN_CLIENT);

    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(saved.connection?.reference).toMatchObject({
      auth: "oauth",
      login: { client: "own", clientId: OWN_CLIENT, authorizationServer: server.asOrigin },
    });
    expect(JSON.parse(await readText("connections.json")).version).toBe(3);
    await expect(service.test(id)).resolves.toMatchObject({ state: "available" });

    // The token expires: the renewal goes to the typed provider's token endpoint.
    harness.clock.now += 2 * 60 * 60 * 1000;
    expect((await call(service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(1);

    // Connecting again starts from the saved client and provider.
    const again = await service.reconnect(id);
    expect(again).toMatchObject({
      stage: "choose-method",
      reconnectOf: id,
      config: { form: "login", clientId: OWN_CLIENT, authorizationServer: server.asOrigin },
    });
    await service.direct.configure(again.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: server.asOrigin,
    });
    await expect(service.direct.login(again.flowId)).resolves.toMatchObject({ stage: "preview" });
    const resaved = await service.direct.confirm(again.flowId);
    expect(resaved.connection?.id).toBe(id);
  });

  it("reads a full metadata address or OpenID discovery, and keeps a registered client's provider", async () => {
    const harness = await createService();
    const custom = await fakeServer({
      mode: "oauth",
      noPrm: true,
      asMetadataPath: "/tenant/oauth-metadata.json",
    });
    const started = await harness.service.direct.start(custom.url);
    const metadataUrl = `${custom.asOrigin}/tenant/oauth-metadata.json`;
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      authorizationServer: metadataUrl,
    });
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
    expect(custom.oauth.registrations).toBe(1);
    const saved = await harness.service.direct.confirm(started.flowId);
    expect(saved.connection?.reference).toMatchObject({
      auth: "oauth",
      login: { client: "registered", clientId: "client-SYNTH-1", authorizationServer: metadataUrl },
    });

    const oidc = await fakeServer({
      mode: "oauth-preregistered",
      noPrm: true,
      asMetadataPath: "/.well-known/openid-configuration",
      clients: [ownClient(harness)],
    });
    const second = await harness.service.direct.start(oidc.url);
    await harness.service.direct.configure(second.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: oidc.asOrigin,
    });
    await expect(harness.service.direct.login(second.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
  });

  it("refuses a provider over http off this computer, one with nothing to read, and one without PKCE", async () => {
    const harness = await createService();
    const server = await fakeServer({
      mode: "oauth-preregistered",
      noPrm: true,
      clients: [ownClient(harness)],
    });
    const started = await harness.service.direct.start(server.url);
    const http = await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: "http://auth.example.test",
    });
    expect(http).toMatchObject({
      stage: "choose-method",
      error: PROVIDER_ADDRESS_REFUSED,
      errorStep: "sign-in",
    });

    const credential = await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: "https://auth.example.test/?access_token=tok-SYNTH-91f2a7c3d4e5",
    });
    expect(credential).toMatchObject({ error: PROVIDER_ADDRESS_REFUSED, errorStep: "sign-in" });
    expect(JSON.stringify(harness.flows)).not.toContain("tok-SYNTH-91f2a7c3d4e5");

    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: `${server.origin}/nothing-here`,
    });
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "needs-login",
      error: providerNotFoundMessage(new URL(server.origin).host),
      errorStep: "sign-in",
    });

    server.oauth.pkce = false;
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: server.asOrigin,
    });
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "needs-login",
      error: LOGIN_NO_PKCE,
    });
    expect(harness.opened).toEqual([]);
    expect(await files()).toEqual([]);
  });

  it("asks only for pinned scopes and names a scope the server is missing", async () => {
    const harness = await createService();
    const { service } = harness;
    const server = await fakeServer({
      mode: "oauth-preregistered",
      scopesSupported: ["read", "write", "admin"],
      clients: [ownClient(harness)],
    });
    const started = await service.direct.start(server.url);
    const bad = await service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      scopes: 'read "write"',
    });
    expect(bad).toMatchObject({ stage: "choose-method", errorStep: "scope" });
    const ready = await service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      scopes: " read  write read ",
    });
    expect(ready.config).toMatchObject({ scopes: "read write" });
    await service.direct.login(started.flowId);
    expect(server.oauth.authorizeRequests[0]?.get("scope")).toBe("read write");
    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(saved.connection?.reference).toMatchObject({
      login: { client: "own", clientId: OWN_CLIENT, scopes: "read write" },
    });
    await expect(service.test(id)).resolves.toMatchObject({ state: "available" });

    // The server now wants a scope the sign-in did not get: the test names it.
    server.oauth.requiredScope = "admin";
    const tested = await service.test(id);
    expect(tested).toMatchObject({ state: "needs-connect", failure: "authorization" });
    expect(tested.reason).toContain('"admin"');

    // Listing in a new flow names it on the scope step; nothing is saved.
    const other = await service.direct.start(server.url);
    await service.direct.configure(other.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      scopes: "read",
    });
    const listed = await service.direct.login(other.flowId);
    expect(listed).toMatchObject({ stage: "needs-login", errorStep: "scope" });
    expect(listed.error).toContain('"admin"');
    await service.direct.cancel(other.flowId);
    expect(service.list()).toHaveLength(1);
  });

  it("names a sign-in form Bastion does not support and saves nothing", async () => {
    const harness = await createService();
    const server = await fakeServer({
      mode: "oauth-preregistered",
      clients: [ownClient(harness)],
      metadataOverrides: { grant_types_supported: ["client_credentials"] },
    });
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
    });
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "needs-login",
      error: LOGIN_UNSUPPORTED_MACHINE,
      errorStep: "unsupported",
    });

    server.oauth.metadataOverrides = {
      token_endpoint_auth_methods_supported: ["private_key_jwt", "tls_client_auth"],
    };
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      error: LOGIN_UNSUPPORTED_CLIENT_AUTH,
      errorStep: "unsupported",
    });

    // The same check applies to a provider the person types.
    const typed = await fakeServer({
      mode: "oauth-preregistered",
      noPrm: true,
      clients: [ownClient(harness)],
      metadataOverrides: { grant_types_supported: ["client_credentials"] },
    });
    const second = await harness.service.direct.start(typed.url);
    await harness.service.direct.configure(second.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: typed.asOrigin,
    });
    await expect(harness.service.direct.login(second.flowId)).resolves.toMatchObject({
      error: LOGIN_UNSUPPORTED_MACHINE,
      errorStep: "unsupported",
    });
    expect(harness.opened).toEqual([]);
    expect(server.oauth.authorizeRequests).toEqual([]);
    expect(await files()).toEqual([]);
  });
});

describe("choose method: headers that gate a sign-in", () => {
  it("finds the sign-in behind the headers and sends them only to the server's origin", async () => {
    const harness = await createService();
    const { service } = harness;
    const server = await fakeServer({ mode: "oauth", gate: GATE });
    const started = await service.direct.start(server.url);
    expect(started.stage).toBe("choose-method");
    const from = server.requests.length;

    const gated = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: HEADERS,
    });
    expect(gated).toMatchObject({
      stage: "needs-login",
      explanation: HEADERS_THEN_LOGIN_EXPLANATION,
      config: {
        headers: [
          { name: "X-Proxy-Client", hasValue: true },
          { name: "X-Proxy-Token", hasValue: true },
        ],
      },
    });
    await expect(service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(saved.connection?.reference).toMatchObject({
      auth: "oauth",
      headers: ["X-Proxy-Client", "X-Proxy-Token"],
    });
    expect(await secretIds()).toEqual([id, headersSecretId(id)].sort());

    // Every request but the browser's carried the gate; none to the sign-in paths carried a token.
    const after = server.requests.slice(from).filter((request) => request.path !== "/authorize");
    expect(after.map((request) => request.path)).toEqual(
      expect.arrayContaining([
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
        "/register",
        "/token",
        "/mcp",
      ]),
    );
    for (const request of after) {
      expect(request.headers["x-proxy-client"]).toBe(PROXY_CLIENT);
      expect(request.headers["x-proxy-token"]).toBe(PROXY_TOKEN);
      if (request.path !== "/mcp") expect(request.headers.authorization).toBeUndefined();
    }

    // The renewal passes the gate too.
    harness.clock.now += 2 * 60 * 60 * 1000;
    const before = server.requests.length;
    expect((await call(service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(1);
    const renewal = server.requests.slice(before).find((request) => request.path === "/token");
    expect(renewal?.headers["x-proxy-token"]).toBe(PROXY_TOKEN);

    const visible = [
      await readText("connections.json"),
      await readText(CONNECTION_SECRETS_FILE),
      JSON.stringify(harness.flows),
      JSON.stringify(service.list()),
      JSON.stringify(await listConnections(service)),
    ].join("\n");
    for (const secret of [PROXY_CLIENT, PROXY_TOKEN]) expect(visible).not.toContain(secret);

    await service.remove(id);
    expect(await files()).toEqual(["connections.json"]);
  });

  it("never sends the gate to a provider on another origin, and remove deletes both entries", async () => {
    const harness = await createService();
    const { service } = harness;
    const server = await fakeServer({
      mode: "oauth-preregistered",
      noPrm: true,
      gate: GATE,
      clients: [ownClient(harness, CLIENT_SECRET)],
    });
    const started = await service.direct.start(server.url);
    const rejected = await service.direct.configure(started.flowId, {
      form: "login",
      headers: [{ name: "Authorization", value: "x" }],
      clientId: OWN_CLIENT,
    });
    expect(rejected).toMatchObject({ errorStep: "headers" });
    expect(rejected.error).toMatch(/Authorization carries the sign-in/);

    await service.direct.configure(started.flowId, {
      form: "login",
      headers: HEADERS,
      clientId: OWN_CLIENT,
      clientSecret: CLIENT_SECRET,
      authorizationServer: server.asOrigin,
    });
    await expect(service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(saved.connection?.reference).toMatchObject({
      auth: "oauth",
      headers: ["X-Proxy-Client", "X-Proxy-Token"],
      login: { client: "own", clientId: OWN_CLIENT, authorizationServer: server.asOrigin },
    });
    harness.clock.now += 2 * 60 * 60 * 1000;
    expect((await call(service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(1);
    expect(server.oauth.tokenAuth).toEqual(["basic", "basic"]);

    const toProvider = server.requests.filter((request) => request.listener === "as");
    expect(toProvider.length).toBeGreaterThan(0);
    for (const request of toProvider) {
      expect(request.headers["x-proxy-client"]).toBeUndefined();
      expect(request.headers["x-proxy-token"]).toBeUndefined();
    }
    const mcp = server.requests.filter(
      (request) => request.listener === "mcp" && request.path === "/mcp",
    );
    expect(mcp.at(-1)?.headers["x-proxy-token"]).toBe(PROXY_TOKEN);

    expect(await secretIds()).toEqual([id, headersSecretId(id)].sort());
    await service.remove(id);
    expect(await secretIds()).toEqual([]);
    expect(await files()).toEqual(["connections.json"]);
  });
});

describe("fixes on the manual method", () => {
  it("keeps the key offer after a manual sign-in whose registration was refused", async () => {
    const harness = await createService();
    const server = await fakeServer({ mode: "oauth" });
    server.oauth.registrationError = "invalid_client_metadata";
    const started = await harness.service.direct.start(server.url);
    expect(started).toMatchObject({ stage: "needs-login", canUseKey: true });
    const ready = await harness.service.direct.configure(started.flowId, { form: "login" });
    expect(ready).toMatchObject({ stage: "needs-login", canUseKey: true });
    const refused = await harness.service.direct.login(started.flowId);
    expect(refused).toMatchObject({
      stage: "choose-method",
      explanation: REGISTRATION_REFUSED_EXPLANATION,
      canUseKey: true,
    });
    await expect(
      harness.service.direct.submitSecret(started.flowId, { value: server.key }),
    ).resolves.toMatchObject({ stage: "preview" });
  });

  it("re-sends the code once when the service refuses the client at the token endpoint", async () => {
    const harness = await createService();
    const server = await fakeServer({
      mode: "oauth-preregistered",
      clients: [ownClient(harness, CLIENT_SECRET)],
    });
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      clientSecret: "wrong-secret-SYNTH",
    });
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      error: LOGIN_CLIENT_REFUSED,
      errorStep: "client",
    });
    // The SDK retries an invalid_client once with the same code; the service refuses both.
    expect(server.oauth.codeExchanges).toHaveLength(2);
    expect(server.oauth.codeExchanges[0]).toBe(server.oauth.codeExchanges[1]);
    expect(server.oauth.tokenAuth).toEqual(["basic", "basic"]);
    expect(server.oauth.accessTokens.size).toBe(0);
  });

  it("keeps the client secret and header values out of a sign-in error", async () => {
    let attempt = 0;
    const harness = await createService({
      login: async () => {
        attempt += 1;
        if (attempt === 1) {
          throw new Error(`token endpoint echoed ${CLIENT_SECRET} with ${PROXY_TOKEN}`);
        }
        throw new DirectLoginError(`The service said ${CLIENT_SECRET} is wrong.`, "client");
      },
    });
    const server = await fakeServer({ mode: "oauth-preregistered", clients: [] });
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      headers: [{ name: "X-Proxy-Token", value: PROXY_TOKEN }],
      clientId: OWN_CLIENT,
      clientSecret: CLIENT_SECRET,
    });
    const first = await harness.service.direct.login(started.flowId);
    expect(first.stage).toBe("needs-login");
    expect(first.error).toBeTruthy();
    const second = await harness.service.direct.login(started.flowId);
    expect(second).toMatchObject({ errorStep: "client" });
    const visible = JSON.stringify(harness.flows);
    expect(visible).not.toContain(CLIENT_SECRET);
    expect(visible).not.toContain(PROXY_TOKEN);
  });

  it("keeps a bare Authorization value out of errors, though it is sent as Bearer", async () => {
    const raw = "raw-token-SYNTH-31d0c9";
    const harness = await createService({
      probe: async (_url, options) =>
        options.headers
          ? { kind: "failed", failure: "transport", reason: `The proxy refused ${raw}.` }
          : { kind: "key" },
    });
    const started = await harness.service.direct.start("https://mcp.example.test/mcp");
    const refused = await harness.service.direct.configure(started.flowId, {
      form: "headers",
      headers: [{ name: "Authorization", value: raw }],
    });
    expect(refused).toMatchObject({ stage: "choose-method", errorStep: "headers" });
    expect(JSON.stringify(harness.flows)).not.toContain(raw);
  });

  it("prefills header names another program sends, never their values", async () => {
    const harness = await createService({ probe: async () => ({ kind: "key" }) });
    const started = await harness.service.direct.start("https://mcp.example.test/mcp", null, {
      confirmLocal: true,
      headerNames: ["Authorization", "X-Team", "Cookie", "bad name"],
    });
    expect(started).toMatchObject({
      stage: "choose-method",
      config: {
        form: "headers",
        headers: [
          { name: "Authorization", hasValue: false },
          { name: "X-Team", hasValue: false },
        ],
      },
    });
  });

  it("returns an open choice the server refuses to the headers step", async () => {
    const server = await twoHeaderServer();
    const { service } = await createService();
    const started = await service.direct.start(server.url);
    const refused = await service.direct.configure(started.flowId, { form: "open" });
    expect(refused).toMatchObject({
      stage: "choose-method",
      error: OPEN_REFUSED,
      errorStep: "headers",
    });
  });

  it("checks the method before changing the flow", async () => {
    const server = await twoHeaderServer();
    const { service } = await createService();
    const started = await service.direct.start(server.url);
    await expect(
      service.direct.configure(started.flowId, { form: "bogus" } as never),
    ).rejects.toThrow(/Choose how the server connects/);
    expect(service.direct.snapshot()).toMatchObject({
      stage: "choose-method",
      explanation: started.explanation,
      config: started.config,
    });
  });

  it("connects a header connection again with its saved values, or as open, dropping them", async () => {
    const server = await twoHeaderServer();
    const harness = await createService();
    const { service } = harness;
    const started = await service.direct.start(server.url);
    await service.direct.configure(started.flowId, { form: "headers", headers: HEADERS });
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";

    const again = await service.reconnect(id);
    expect(again).toMatchObject({
      stage: "choose-method",
      reconnectOf: id,
      config: {
        form: "headers",
        headers: [
          { name: "X-Proxy-Client", hasValue: true },
          { name: "X-Proxy-Token", hasValue: true },
        ],
      },
    });
    // Empty values keep the saved ones.
    await expect(
      service.direct.configure(again.flowId, {
        form: "headers",
        headers: [{ name: "X-Proxy-Client" }, { name: "X-Proxy-Token" }],
      }),
    ).resolves.toMatchObject({ stage: "preview" });
    expect((await service.direct.confirm(again.flowId)).connection?.id).toBe(id);
    expect(await secretIds()).toEqual([headersSecretId(id)]);
    expect(JSON.stringify(harness.flows)).not.toContain(PROXY_TOKEN);

    // The server dropped its headers: connected again as open, the saved values go.
    server.requiredHeaders = {};
    const open = await service.reconnect(id);
    expect(open.stage).toBe("confirm-open");
    await service.direct.confirm(open.flowId);
    const saved = await service.direct.confirm(open.flowId);
    expect(saved.connection).toMatchObject({ id, reference: { auth: "open" } });
    expect(saved.connection?.reference).not.toHaveProperty("headers");
    expect(await secretIds()).toEqual([]);
  });
});

describe("review fixes: provider, scopes and reconnect", () => {
  it("does not use a provider or scopes typed for a sign-in once the person chooses headers", async () => {
    const harness = await createService();
    const { service } = harness;
    const server = await fakeServer({ mode: "oauth", gate: GATE });
    const started = await service.direct.start(server.url);
    const typed = await service.direct.configure(started.flowId, {
      form: "login",
      authorizationServer: "https://login.example.test",
      scopes: "pinned-SYNTH",
    });
    expect(typed.config).toMatchObject({
      authorizationServer: "https://login.example.test",
      scopes: "pinned-SYNTH",
    });
    // Headers instead: the server then asks for a sign-in, found from its own challenge.
    const gated = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: HEADERS,
    });
    expect(gated).toMatchObject({
      stage: "needs-login",
      config: { authorizationServer: null, scopes: null },
    });
    await expect(service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
    expect(server.oauth.authorizeRequests[0]?.get("scope")).not.toBe("pinned-SYNTH");
    const saved = await service.direct.confirm(started.flowId);
    expect(saved.connection?.reference).not.toHaveProperty("login");
  });

  it("refuses provider metadata that names another issuer (RFC 8414)", async () => {
    const harness = await createService();
    const server = await fakeServer({
      mode: "oauth-preregistered",
      noPrm: true,
      clients: [ownClient(harness)],
      metadataOverrides: { issuer: "https://other-issuer.example.test" },
    });
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: server.asOrigin,
    });
    const host = new URL(server.asOrigin).host;
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "needs-login",
      error: issuerMismatchMessage(host),
      errorStep: "sign-in",
    });

    // An issuer on the typed origin but another path is also refused for an issuer form.
    server.oauth.metadataOverrides = { issuer: `${server.asOrigin}/tenant-b` };
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      error: issuerMismatchMessage(host),
    });

    // A metadata address: the issuer must be on its origin.
    const custom = await fakeServer({
      mode: "oauth-preregistered",
      noPrm: true,
      asMetadataPath: "/tenant/oauth-metadata.json",
      clients: [ownClient(harness)],
      metadataOverrides: { issuer: "https://other-issuer.example.test" },
    });
    const second = await harness.service.direct.start(custom.url);
    await harness.service.direct.configure(second.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: `${custom.asOrigin}/tenant/oauth-metadata.json`,
    });
    await expect(harness.service.direct.login(second.flowId)).resolves.toMatchObject({
      error: issuerMismatchMessage(new URL(custom.asOrigin).host),
      errorStep: "sign-in",
    });
    // On its origin (any path) it is accepted.
    custom.oauth.metadataOverrides = {};
    await expect(harness.service.direct.login(second.flowId)).resolves.toMatchObject({
      stage: "preview",
      error: null,
    });
    expect(harness.opened).toHaveLength(1);
  });

  it("connects a header-gated sign-in again with the saved headers on the sign-in and token", async () => {
    const harness = await createService();
    const { service } = harness;
    const server = await fakeServer({ mode: "oauth", gate: GATE });
    const started = await service.direct.start(server.url);
    await service.direct.configure(started.flowId, { form: "headers", headers: HEADERS });
    await service.direct.login(started.flowId);
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";

    // Connecting again probes without headers: the gate refuses, and the saved method is shown.
    const again = await service.reconnect(id);
    expect(again).toMatchObject({
      stage: "choose-method",
      reconnectOf: id,
      config: {
        form: "login",
        headers: [
          { name: "X-Proxy-Client", hasValue: true },
          { name: "X-Proxy-Token", hasValue: true },
        ],
      },
    });
    const from = server.requests.length;
    await expect(
      service.direct.configure(again.flowId, {
        form: "login",
        headers: [{ name: "X-Proxy-Client" }, { name: "X-Proxy-Token" }],
      }),
    ).resolves.toMatchObject({ stage: "needs-login" });
    await expect(service.direct.login(again.flowId)).resolves.toMatchObject({ stage: "preview" });
    const token = server.requests.slice(from).filter((request) => request.path === "/token");
    expect(token.length).toBeGreaterThan(0);
    for (const request of token) expect(request.headers["x-proxy-token"]).toBe(PROXY_TOKEN);
    expect(server.oauth.authorizeRequests).toHaveLength(2);
    expect((await service.direct.confirm(again.flowId)).connection?.id).toBe(id);
    expect(service.list()).toHaveLength(1);
    expect(await secretIds()).toEqual([id, headersSecretId(id)].sort());
    expect(JSON.stringify(harness.flows)).not.toContain(PROXY_TOKEN);
  });

  it("connects an own client with a saved secret, typed provider and pinned scopes again", async () => {
    const harness = await createService();
    const { service } = harness;
    const server = await fakeServer({
      mode: "oauth-preregistered",
      noPrm: true,
      clients: [ownClient(harness, CLIENT_SECRET)],
    });
    const started = await service.direct.start(server.url);
    await service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      clientSecret: CLIENT_SECRET,
      authorizationServer: server.asOrigin,
      scopes: "read",
    });
    await service.direct.login(started.flowId);
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";

    const again = await service.reconnect(id);
    expect(again).toMatchObject({
      stage: "choose-method",
      config: {
        form: "login",
        clientId: OWN_CLIENT,
        hasClientSecret: true,
        authorizationServer: server.asOrigin,
        scopes: "read",
      },
    });
    // The secret is left empty: the saved one is used.
    await service.direct.configure(again.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: server.asOrigin,
      scopes: "read",
    });
    await expect(service.direct.login(again.flowId)).resolves.toMatchObject({ stage: "preview" });
    expect(server.oauth.authorizeRequests.at(-1)?.get("scope")).toBe("read");
    expect(server.oauth.tokenAuth).toEqual(["basic", "basic"]);
    const resaved = await service.direct.confirm(again.flowId);
    expect(resaved.connection).toMatchObject({
      id,
      reference: {
        login: {
          client: "own",
          clientId: OWN_CLIENT,
          authorizationServer: server.asOrigin,
          scopes: "read",
        },
      },
    });
    await expect(harness.secrets.get(id)).resolves.toMatchObject({
      client: { client_id: OWN_CLIENT, client_secret: CLIENT_SECRET },
    });
    harness.clock.now += 2 * 60 * 60 * 1000;
    expect((await call(service, id)).success).toBe(true);
    expect(server.oauth.tokenAuth).toEqual(["basic", "basic", "basic"]);
    expect(JSON.stringify(harness.flows)).not.toContain(CLIENT_SECRET);
  });

  it("signs in and renews with a provider the person typed on a private https address", async () => {
    let server: FakeMcpServer | null = null;
    const PUBLIC = "https://mcp.example.test";
    const PRIVATE = "https://10.20.30.40";
    // The network as Bastion sees it: a public server and a provider on a private address.
    const mapped = (href: string): string => {
      const live = server as FakeMcpServer | null;
      if (!live) throw new Error("no server");
      return href.startsWith(PUBLIC)
        ? `${live.origin}${href.slice(PUBLIC.length)}`
        : href.startsWith(PRIVATE)
          ? `${live.asOrigin}${href.slice(PRIVATE.length)}`
          : href;
    };
    const network: FetchFn = (input, init) =>
      fetch(mapped(String(input instanceof URL ? input.href : input)), init);
    const harness = await createService({ fetch: network, browserAddress: mapped });
    const { service } = harness;
    server = await fakeServer({
      mode: "oauth-preregistered",
      noPrm: true,
      clients: [ownClient(harness)],
      metadataOverrides: {
        issuer: PRIVATE,
        authorization_endpoint: `${PRIVATE}/authorize`,
        token_endpoint: `${PRIVATE}/token`,
      },
    });
    // The provider names itself by its private address on the callback too.
    server.oauth.callbackIss = PRIVATE;
    const started = await service.direct.start(`${PUBLIC}/mcp`);
    expect(started.stage).toBe("choose-method");
    await service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      authorizationServer: PRIVATE,
    });
    const signedIn = await service.direct.login(started.flowId);
    expect(signedIn.error).toBe(null);
    expect(signedIn.stage).toBe("preview");
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";
    expect(service.list().find((connection) => connection.id === id)?.reference).toMatchObject({
      login: { client: "own", authorizationServer: PRIVATE },
    });
    harness.clock.now += 2 * 60 * 60 * 1000;
    expect((await call(service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(1);
  });

  it("names the scope a headers or key connection lacks (403 insufficient_scope)", async () => {
    const server = await twoHeaderServer();
    const harness = await createService();
    const { service } = harness;
    const started = await service.direct.start(server.url);
    await service.direct.configure(started.flowId, { form: "headers", headers: HEADERS });
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";
    server.forbiddenScope = "items:admin";
    const tested = await service.test(id);
    expect(tested).toMatchObject({ state: "needs-connect" });
    expect(tested.reason).toContain('"items:admin"');

    // In a new flow the headers step names it; nothing new is saved.
    const other = await service.direct.start(server.url);
    const refused = await service.direct.configure(other.flowId, {
      form: "headers",
      headers: HEADERS,
    });
    expect(refused).toMatchObject({ stage: "choose-method", errorStep: "scope" });
    expect(refused.error).toContain('"items:admin"');
    await service.direct.cancel(other.flowId);

    const keyed = await fakeServer({ mode: "key" });
    const keyFlow = await service.direct.start(keyed.url);
    keyed.forbiddenScope = "items:admin";
    const key = await service.direct.submitSecret(keyFlow.flowId, { value: keyed.key });
    expect(key.error).toContain('"items:admin"');
    expect(service.list()).toHaveLength(1);
  });
});

describe("edit without recreating", () => {
  async function gatedSignIn(harness: Harness) {
    const server = await fakeServer({ mode: "oauth", gate: GATE });
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, { form: "headers", headers: HEADERS });
    await harness.service.direct.login(started.flowId);
    const id = (await harness.service.direct.confirm(started.flowId)).connection?.id ?? "";
    return { server, id };
  }

  it("opens prefilled without contacting the server, and a header change keeps the sign-in", async () => {
    const harness = await createService();
    const { service } = harness;
    const { server, id } = await gatedSignIn(harness);
    const contacted = server.requests.length;
    const before = await harness.secrets.get(id);

    const edit = await service.editDirect(id);
    expect(edit).toMatchObject({
      stage: "choose-method",
      editOf: id,
      reconnectOf: null,
      target: server.url,
      explanation: EDIT_EXPLANATION,
      config: {
        form: "login",
        headers: [
          { name: "X-Proxy-Client", hasValue: true },
          { name: "X-Proxy-Token", hasValue: true },
        ],
        clientId: null,
      },
    });
    expect(server.requests.length).toBe(contacted);

    // The proxy token changes: only that value is typed; the sign-in is tested again, not redone.
    const NEW_TOKEN = "proxy-token-SYNTH-rotated-77aa";
    server.gate = { ...GATE, "X-Proxy-Token": NEW_TOKEN };
    const listed = await service.direct.configure(edit.flowId, {
      form: "login",
      headers: [{ name: "X-Proxy-Client" }, { name: "X-Proxy-Token", value: NEW_TOKEN }],
    });
    expect(listed).toMatchObject({ stage: "preview", editOf: id });
    expect(server.oauth.authorizeRequests).toHaveLength(1);
    expect(harness.opened).toHaveLength(1);
    const saved = await service.direct.confirm(edit.flowId);
    expect(saved.connection?.id).toBe(id);
    expect(service.list()).toHaveLength(1);
    await expect(harness.secrets.get(id)).resolves.toEqual(before);
    await expect(harness.secrets.get(headersSecretId(id))).resolves.toEqual({
      kind: "headers",
      values: { "X-Proxy-Client": PROXY_CLIENT, "X-Proxy-Token": NEW_TOKEN },
    });
    expect((await call(service, id)).success).toBe(true);
    const visible = [
      await readText("connections.json"),
      JSON.stringify(harness.flows),
      JSON.stringify(service.list()),
    ].join("\n");
    for (const secret of [PROXY_TOKEN, NEW_TOKEN, PROXY_CLIENT]) {
      expect(visible).not.toContain(secret);
    }
  });

  it("asks for a new sign-in when the scopes or the client change", async () => {
    const harness = await createService();
    const { service } = harness;
    const server = await fakeServer({
      mode: "oauth-preregistered",
      clients: [
        ownClient(harness, CLIENT_SECRET),
        { ...ownClient(harness), client_id: "other-SYNTH" },
      ],
    });
    const started = await service.direct.start(server.url);
    await service.direct.configure(started.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      clientSecret: CLIENT_SECRET,
      scopes: "read",
    });
    await service.direct.login(started.flowId);
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";

    const edit = await service.editDirect(id);
    expect(edit.config).toMatchObject({
      form: "login",
      clientId: OWN_CLIENT,
      hasClientSecret: true,
      scopes: "read",
    });
    // Nothing changed: the saved sign-in is tested again.
    await expect(
      service.direct.configure(edit.flowId, {
        form: "login",
        clientId: OWN_CLIENT,
        scopes: "read",
      }),
    ).resolves.toMatchObject({ stage: "preview" });
    expect(server.oauth.authorizeRequests).toHaveLength(1);
    await service.direct.cancel(edit.flowId);
    // New scopes: a new sign-in.
    const rescoped = await service.editDirect(id);
    const scoped = await service.direct.configure(rescoped.flowId, {
      form: "login",
      clientId: OWN_CLIENT,
      scopes: "read write",
    });
    expect(scoped).toMatchObject({ stage: "needs-login", config: { hasClientSecret: true } });
    await expect(service.direct.login(rescoped.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
    expect(server.oauth.authorizeRequests.at(-1)?.get("scope")).toBe("read write");
    expect(server.oauth.tokenAuth.at(-1)).toBe("basic");
    const saved = await service.direct.confirm(rescoped.flowId);
    expect(saved.connection).toMatchObject({
      id,
      reference: { login: { client: "own", clientId: OWN_CLIENT, scopes: "read write" } },
    });

    // Another client: a new sign-in too.
    const second = await service.editDirect(id);
    await expect(
      service.direct.configure(second.flowId, { form: "login", clientId: "other-SYNTH" }),
    ).resolves.toMatchObject({ stage: "needs-login" });
    await service.direct.cancel(second.flowId);
    expect(service.list()).toHaveLength(1);
  });

  it("leaves the record and the vault as they were after a failed test or a cancel", async () => {
    const server = await twoHeaderServer();
    const harness = await createService();
    const { service } = harness;
    const started = await service.direct.start(server.url);
    await service.direct.configure(started.flowId, { form: "headers", headers: HEADERS });
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";
    await service.test(id);
    const records = await readText("connections.json");
    const vault = await readText(CONNECTION_SECRETS_FILE);

    const edit = await service.editDirect(id);
    const refused = await service.direct.configure(edit.flowId, {
      form: "headers",
      headers: [{ name: "X-Proxy-Client" }, { name: "X-Proxy-Token", value: "wrong-SYNTH" }],
    });
    expect(refused).toMatchObject({ stage: "choose-method", error: HEADERS_REFUSED });
    // The saved value is still offered for the next try.
    expect(refused.config?.headers).toEqual([
      { name: "X-Proxy-Client", hasValue: true },
      { name: "X-Proxy-Token", hasValue: true },
    ]);
    expect(await readText("connections.json")).toBe(records);
    expect(await readText(CONNECTION_SECRETS_FILE)).toBe(vault);
    expect((await call(service, id)).success).toBe(true);

    // A change that lists fine, then cancel: nothing changes either.
    const open = await service.direct.configure(edit.flowId, {
      form: "headers",
      headers: [
        { name: "X-Proxy-Client" },
        { name: "X-Proxy-Token" },
        { name: "X-Extra", value: "e" },
      ],
    });
    expect(open.stage).toBe("preview");
    await service.direct.cancel(edit.flowId);
    expect(await readText("connections.json")).toBe(records);
    expect(await readText(CONNECTION_SECRETS_FILE)).toBe(vault);
    expect((await call(service, id)).success).toBe(true);
    expect(JSON.stringify(harness.flows)).not.toContain(PROXY_TOKEN);
  });

  it("moves between open, headers, a gated sign-in and open, cleaning the vault after each save", async () => {
    const harness = await createService();
    const { service } = harness;
    const open = await fakeServer({ mode: "open" });
    const gated = await fakeServer({ mode: "oauth", gate: GATE });
    const started = await service.direct.start(open.url);
    await service.direct.confirm(started.flowId);
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";
    expect(await secretIds()).toEqual([]);

    // open -> headers (the open server accepts them).
    let edit = await service.editDirect(id);
    expect(edit.config).toMatchObject({ form: "open", headers: [] });
    await service.direct.configure(edit.flowId, { form: "headers", headers: HEADERS });
    let saved = await service.direct.confirm(edit.flowId);
    expect(saved.connection).toMatchObject({ id, reference: { auth: "headers" } });
    expect(await secretIds()).toEqual([headersSecretId(id)]);

    // headers -> a sign-in behind the same headers at another address.
    edit = await service.editDirect(id);
    const moved = await service.direct.configure(edit.flowId, {
      form: "login",
      address: gated.url,
      headers: [{ name: "X-Proxy-Client" }, { name: "X-Proxy-Token" }],
    });
    expect(moved).toMatchObject({ stage: "needs-login", target: gated.url });
    await service.direct.login(edit.flowId);
    saved = await service.direct.confirm(edit.flowId);
    expect(saved.connection).toMatchObject({ id, reference: { auth: "oauth", url: gated.url } });
    expect(await secretIds()).toEqual([id, headersSecretId(id)].sort());
    expect(service.list()).toHaveLength(1);

    // A new address on a sign-in always signs in again, even with the same client.
    edit = await service.editDirect(id);
    const elsewhere = await fakeServer({ mode: "oauth", gate: GATE });
    await expect(
      service.direct.configure(edit.flowId, {
        form: "login",
        address: elsewhere.url,
        headers: [{ name: "X-Proxy-Client" }, { name: "X-Proxy-Token" }],
      }),
    ).resolves.toMatchObject({ stage: "needs-login" });
    await service.direct.cancel(edit.flowId);
    expect(service.list().find((connection) => connection.id === id)?.reference).toMatchObject({
      url: gated.url,
    });

    // sign-in -> open at the first address: the sign-in and the headers go.
    edit = await service.editDirect(id);
    await expect(
      service.direct.configure(edit.flowId, { form: "open", address: open.url }),
    ).resolves.toMatchObject({ stage: "preview" });
    saved = await service.direct.confirm(edit.flowId);
    expect(saved.connection).toMatchObject({ id, reference: { auth: "open", url: open.url } });
    expect(saved.connection?.reference).not.toHaveProperty("headers");
    expect(await secretIds()).toEqual([]);
    expect(service.list()).toHaveLength(1);
  });

  it("keeps an unchanged 02A key, turns a changed one into headers, drops an unused secret address", async () => {
    const harness = await createService();
    const { service } = harness;
    const keyed = await fakeServer({
      mode: "key",
      path: "/api/mcp/s/sk_live_SYNTH1234567890abcdef/mcp",
    });
    const started = await service.direct.start(keyed.url);
    await service.direct.submitSecret(started.flowId, { value: keyed.key });
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";
    expect(service.list().find((connection) => connection.id === id)?.reference).toMatchObject({
      auth: "key",
      secretAddress: expect.any(String),
    });
    expect(await secretIds()).toEqual([id, addressSecretId(id)].sort());

    const edit = await service.editDirect(id);
    expect(edit.target).toContain("••••");
    expect(edit.config).toMatchObject({
      form: "headers",
      headers: [{ name: "Authorization", hasValue: true }],
    });
    expect(JSON.stringify(edit)).not.toContain("sk_live_SYNTH");
    // The masked address, as shown, keeps the saved one; the key stays as the saved value.
    await expect(
      service.direct.configure(edit.flowId, {
        form: "headers",
        address: edit.target,
        headers: [{ name: "Authorization" }],
      }),
    ).resolves.toMatchObject({ stage: "preview" });
    let saved = await service.direct.confirm(edit.flowId);
    // Unchanged (same header, same value): it stays the key connection it was.
    expect(saved.connection?.id).toBe(id);
    expect(saved.connection?.reference).toMatchObject({ auth: "key" });
    expect(saved.connection?.reference).not.toHaveProperty("headers");
    expect(await secretIds()).toEqual([id, addressSecretId(id)].sort());
    await expect(harness.secrets.get(id)).resolves.toEqual({
      kind: "key",
      header: "Authorization",
      value: `Bearer ${keyed.key}`,
    });
    expect((await call(service, id)).success).toBe(true);

    // Now a plain address on another server, and one more header: the key becomes headers, and
    // the key and secret address entries go after the save.
    const plain = await fakeServer({ mode: "key", key: keyed.key });
    const second = await service.editDirect(id);
    await service.direct.configure(second.flowId, {
      form: "headers",
      address: plain.url,
      headers: [{ name: "Authorization" }, { name: "X-Extra", value: "extra-SYNTH" }],
    });
    saved = await service.direct.confirm(second.flowId);
    expect(saved.connection?.reference).toMatchObject({
      auth: "headers",
      headers: ["Authorization", "X-Extra"],
    });
    expect(saved.connection?.reference).not.toHaveProperty("secretAddress");
    expect(await secretIds()).toEqual([headersSecretId(id)]);
    expect((await call(service, id)).success).toBe(true);
    expect(JSON.stringify(harness.flows)).not.toContain("sk_live_SYNTH");
    expect(await readText("connections.json")).not.toContain("sk_live_SYNTH");
  });

  it("refuses an address another connection already uses", async () => {
    const harness = await createService();
    const { service } = harness;
    const first = await fakeServer({ mode: "open" });
    const second = await fakeServer({ mode: "open" });
    const ids: string[] = [];
    for (const server of [first, second]) {
      const started = await service.direct.start(server.url);
      await service.direct.confirm(started.flowId);
      ids.push((await service.direct.confirm(started.flowId)).connection?.id ?? "");
    }
    const records = await readText("connections.json");
    const edit = await service.editDirect(ids[0] ?? "");
    const taken = await service.direct.configure(edit.flowId, {
      form: "open",
      address: `${second.url}/`,
    });
    expect(taken).toMatchObject({
      stage: "choose-method",
      error: ADDRESS_TAKEN,
      errorStep: "address",
      target: first.url,
    });
    await service.direct.cancel(edit.flowId);
    expect(await readText("connections.json")).toBe(records);
    await expect(service.editDirect("conn_missing")).rejects.toThrow(/Unknown connection/);
  });
});
