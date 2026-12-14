// @vitest-environment node

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VaultKind } from "../../shared/email";
import type { DirectAddSnapshot } from "../../shared/ipc";
import type { SecretVault } from "../secret-vault";
import type { CodexOriginBridge } from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import { LOGIN_NOT_AVAILABLE, NO_REGISTRATION_EXPLANATION } from "./direct-flow";
import {
  LOGIN_ISSUER_MISMATCH,
  LOGIN_REFUSED,
  LOGIN_STATE_MISMATCH,
  LOGIN_TIMEOUT,
} from "./direct-oauth";
import { CONNECTION_SECRETS_FILE, DirectSecretStore } from "./direct-secrets";
import {
  approvingBrowser,
  type FakeMcpServer,
  startFakeMcpServer,
} from "./testing/fake-mcp-server";

let root: string;
const servers: FakeMcpServer[] = [];
const services: ConnectionsService[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-oauth-"));
});

afterEach(async () => {
  for (const service of services.splice(0)) await service.stopDirect();
  for (const server of servers.splice(0)) await server.close();
  await rm(root, { recursive: true, force: true });
});

async function fakeServer(mode: "oauth" | "no-registration"): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer({ mode });
  servers.push(server);
  return server;
}

function fakeVault(kind: VaultKind = "os"): SecretVault {
  return {
    kind: () => kind,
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
}

async function createService(
  options: {
    vaultKind?: VaultKind;
    openExternal?: ((url: string) => Promise<void>) | null;
    timeoutMs?: number;
  } = {},
): Promise<Harness> {
  const flows: Array<DirectAddSnapshot | null> = [];
  const opened: string[] = [];
  const clock = { now: Date.now() };
  const bridge = {
    reset: () => undefined,
    listServers: async () => [],
    takeElicitation: () => false,
    callTool: async () => ({ content: [] }),
  } as unknown as CodexOriginBridge;
  const secrets = new DirectSecretStore(root, fakeVault(options.vaultKind ?? "os"), false);
  const pool = new DirectClientPool({
    secretFor: (id) => secrets.get(id),
    requestTimeoutMs: 5_000,
    now: () => clock.now,
    // As direct-wiring: a renewal replaces the saved sign-in only while it is saved.
    saveSecret: async (id, secret) => {
      if (await secrets.get(id)) await secrets.put(id, secret);
    },
  });
  const service = new ConnectionsService(new ConnectionStore(root), bridge, () => undefined, {
    pool,
    secrets,
    openExternal:
      options.openExternal === null
        ? undefined
        : (options.openExternal ?? approvingBrowser(opened)),
    loginOptions: { timeoutMs: options.timeoutMs ?? 10_000 },
    onFlowChanged: (flow) => flows.push(flow),
  });
  await service.initialize();
  services.push(service);
  return { service, secrets, flows, opened, clock };
}

function call(service: ConnectionsService, connectionId: string, callId = "call-1") {
  return service.handleTool({
    threadId: "thread-any",
    turnId: "turn-1",
    callId,
    namespace: "bastion_connections",
    tool: "call_connection_tool",
    arguments: { connectionId, tool: "list_items" },
  });
}

async function files(): Promise<string[]> {
  return (await readdir(root)).sort();
}

async function readText(name: string): Promise<string> {
  return readFile(join(root, name), "utf8").catch(() => "");
}

/** Signs in to a fake server and saves the connection; returns its id. */
async function connect(harness: Harness, server: FakeMcpServer): Promise<string> {
  const started = await harness.service.direct.start(server.url);
  expect(started).toMatchObject({ stage: "needs-login", canUseKey: true });
  const signedIn = await harness.service.direct.login(started.flowId);
  expect(signedIn).toMatchObject({ stage: "preview", error: null });
  const saved = await harness.service.direct.confirm(started.flowId);
  const id = saved.connection?.id ?? "";
  expect(saved.connection?.reference).toMatchObject({ kind: "direct", auth: "oauth" });
  await expect(harness.service.test(id)).resolves.toMatchObject({ state: "available" });
  return id;
}

describe("browser sign-in", () => {
  it("signs in with PKCE, resource and a fresh registration, and keeps tokens only in the vault", async () => {
    const server = await fakeServer("oauth");
    const harness = await createService();
    const id = await connect(harness, server);

    expect(server.oauth.registrations).toBe(1);
    expect(harness.opened).toHaveLength(1);
    const authorize = server.oauth.authorizeRequests[0];
    expect(authorize?.get("code_challenge_method")).toBe("S256");
    expect(authorize?.get("code_challenge")).toBeTruthy();
    expect(authorize?.get("resource")).toBe(server.url);
    expect(authorize?.get("state")?.length).toBeGreaterThan(20);
    expect(authorize?.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    const saved = await harness.secrets.get(id);
    expect(saved).toMatchObject({ kind: "oauth", resource: server.url });
    const tokens = [...server.oauth.accessTokens, ...server.oauth.refreshTokens];
    expect(tokens.length).toBeGreaterThan(0);
    const visible = [
      await readText("connections.json"),
      await readText(CONNECTION_SECRETS_FILE),
      JSON.stringify(harness.flows),
      JSON.stringify(harness.service.list()),
    ].join("\n");
    for (const token of tokens) expect(visible).not.toContain(token);
    expect(visible).not.toContain("client-SYNTH");
    expect((await call(harness.service, id)).success).toBe(true);
  });

  it("renews an expiring sign-in once for concurrent calls and keeps the rotated token", async () => {
    const server = await fakeServer("oauth");
    const harness = await createService();
    const id = await connect(harness, server);
    const before = await harness.secrets.get(id);
    const oldRefresh = before?.kind === "oauth" ? before.tokens.refresh_token : null;

    harness.clock.now += 2 * 3600_000;
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) => call(harness.service, id, `call-${index}`)),
    );
    expect(results.every((result) => result.success)).toBe(true);
    expect(server.oauth.refreshes).toBe(1);

    const after = await harness.secrets.get(id);
    expect(after?.kind === "oauth" && after.tokens.refresh_token).not.toBe(oldRefresh);
    expect(server.oauth.refreshTokens.has(String(oldRefresh))).toBe(false);
    // After a restart the rotated refresh token is the one used.
    await harness.service.stopDirect();
    server.oauth.expireAccessTokens();
    expect((await call(harness.service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(2);
  });

  it("renews once on a 401 and retries the request", async () => {
    const server = await fakeServer("oauth");
    const harness = await createService();
    const id = await connect(harness, server);
    server.oauth.expireAccessTokens();
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) => call(harness.service, id, `call-${index}`)),
    );
    expect(results.every((result) => result.success)).toBe(true);
    expect(server.oauth.refreshes).toBe(1);
  });

  it("asks to connect again when the service refuses the renewal, and reconnects", async () => {
    const server = await fakeServer("oauth");
    const harness = await createService();
    const id = await connect(harness, server);
    server.oauth.revoked = true;
    server.oauth.expireAccessTokens();

    const failed = await call(harness.service, id);
    expect(failed.success).toBe(false);
    expect(JSON.stringify(failed)).toMatch(/connect .* again/i);
    expect(harness.service.list()).toEqual([
      expect.objectContaining({ id, state: "needs-connect", failure: "authorization" }),
    ]);
    await expect(harness.service.test(id)).resolves.toMatchObject({ state: "needs-connect" });

    server.oauth.revoked = false;
    const again = await harness.service.reconnect(id);
    expect(again).toMatchObject({ stage: "needs-login", reconnectOf: id });
    await expect(harness.service.direct.login(again.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
    const saved = await harness.service.direct.confirm(again.flowId);
    expect(saved.connection?.id).toBe(id);
    await expect(harness.service.test(id)).resolves.toMatchObject({ state: "available" });
    expect(harness.service.list()).toHaveLength(1);
    // Each interactive sign-in registers a new client.
    expect(server.oauth.registrations).toBe(2);
  });

  it("explains a server without registration, saves nothing, and continues with a key", async () => {
    const server = await fakeServer("no-registration");
    const harness = await createService();
    const started = await harness.service.direct.start(server.url);
    expect(started).toMatchObject({
      stage: "explained",
      canUseKey: true,
      explanation: NO_REGISTRATION_EXPLANATION,
    });
    expect(started.explanation).toMatch(/app you create/);
    expect(started.explanation).toMatch(/vendor approved/);
    expect(started.explanation).toMatch(/access key/);
    expect(await files()).toEqual([]);
    await expect(harness.service.direct.login(started.flowId)).rejects.toThrow();

    const keyed = await harness.service.direct.submitSecret(started.flowId, { value: server.key });
    expect(keyed).toMatchObject({ stage: "preview" });
    const saved = await harness.service.direct.confirm(started.flowId);
    expect(saved.connection?.reference).toMatchObject({ auth: "key" });
    await expect(harness.service.test(saved.connection?.id ?? "")).resolves.toMatchObject({
      state: "available",
    });
  });

  it("rejects an answer with the wrong state or issuer and saves nothing", async () => {
    const server = await fakeServer("oauth");
    const harness = await createService();
    const started = await harness.service.direct.start(server.url);

    server.oauth.callbackState = "forged-state";
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "needs-login",
      error: LOGIN_STATE_MISMATCH,
    });
    server.oauth.callbackState = undefined;
    server.oauth.callbackIss = "https://elsewhere.example";
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "needs-login",
      error: LOGIN_ISSUER_MISMATCH,
    });
    // The server promised iss, so an answer without it is refused too.
    server.oauth.callbackIss = null;
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      error: LOGIN_ISSUER_MISMATCH,
    });
    server.oauth.callbackIss = undefined;
    server.oauth.deny = true;
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      error: LOGIN_REFUSED,
    });
    expect(server.oauth.accessTokens.size).toBe(0);
    expect(await files()).toEqual([]);

    server.oauth.deny = false;
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
  });

  it("closes the callback port and saves nothing when cancelled while the browser is open", async () => {
    const server = await fakeServer("oauth");
    const opened: string[] = [];
    let browserOpened: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      browserOpened = resolve;
    });
    const harness = await createService({
      openExternal: async (url) => {
        opened.push(url);
        browserOpened();
      },
    });
    const started = await harness.service.direct.start(server.url);
    const login = harness.service.direct.login(started.flowId);
    await waiting;
    expect(harness.service.direct.snapshot()).toMatchObject({ stage: "waiting-browser" });
    const redirect = new URL(opened[0] ?? "").searchParams.get("redirect_uri") ?? "";
    // The callback listens while the browser is open.
    await expect(fetch(`${new URL(redirect).origin}/other`)).resolves.toMatchObject({
      status: 404,
    });

    await harness.service.direct.cancel(started.flowId);
    await login;
    await expect(fetch(redirect)).rejects.toThrow();
    expect(harness.service.direct.snapshot()).toBeNull();
    expect(harness.flows.at(-1)).toBeNull();
    expect(await files()).toEqual([]);
  });

  it("stops waiting for the browser after the timeout", async () => {
    const server = await fakeServer("oauth");
    const opened: string[] = [];
    const harness = await createService({
      openExternal: async (url) => {
        opened.push(url);
      },
      timeoutMs: 200,
    });
    const started = await harness.service.direct.start(server.url);
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "needs-login",
      error: LOGIN_TIMEOUT,
    });
    const redirect = new URL(opened[0] ?? "").searchParams.get("redirect_uri") ?? "";
    await expect(fetch(redirect)).rejects.toThrow();
  });

  it("refuses to sign in without secure storage or a browser", async () => {
    const server = await fakeServer("oauth");
    const basic = await createService({ vaultKind: "basic" });
    const started = await basic.service.direct.start(server.url);
    expect(started.secretStorageUnavailable).toBe(true);
    const refused = await basic.service.direct.login(started.flowId);
    expect(refused).toMatchObject({ stage: "needs-login" });
    expect(refused.error).toMatch(/unencrypted storage/);
    expect(basic.opened).toEqual([]);
    expect(server.oauth.registrations).toBe(0);

    const noBrowser = await createService({ openExternal: null });
    const again = await noBrowser.service.direct.start(server.url);
    await expect(noBrowser.service.direct.login(again.flowId)).resolves.toMatchObject({
      error: LOGIN_NOT_AVAILABLE,
    });
  });
});
