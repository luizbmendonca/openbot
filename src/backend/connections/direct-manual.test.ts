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
import { ConnectionsService, REMOVE_REVOKE_HINT } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import {
  HEADERS_REFUSED,
  NO_REGISTRATION_EXPLANATION,
  OWN_CLIENT_EXPLANATION,
  REGISTRATION_REFUSED_EXPLANATION,
} from "./direct-flow";
import {
  LOGIN_CLIENT_REFUSED,
  LOGIN_REFUSED,
  LOGIN_SCOPE_REFUSED,
  LOGIN_TIMEOUT,
  portBusyMessage,
} from "./direct-oauth";
import { CONNECTION_SECRETS_FILE, DirectSecretStore, headersSecretId } from "./direct-secrets";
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
  options: { redirectPort?: number; timeoutMs?: number } = {},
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
    now: () => clock.now,
    saveSecret: (id, secret, previous) => saveRenewedSecret(secrets, id, secret, previous),
  });
  const service = new ConnectionsService(new ConnectionStore(root), bridge, () => undefined, {
    pool,
    secrets,
    openExternal: approvingBrowser(opened),
    loginOptions: { timeoutMs: options.timeoutMs ?? 10_000, redirectPort },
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
