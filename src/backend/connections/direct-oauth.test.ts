// @vitest-environment node

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import { ServerError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VaultKind } from "../../shared/email";
import type { DirectAddSnapshot } from "../../shared/ipc";
import type { SecretVault } from "../secret-vault";
import type { CodexOriginBridge } from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import { classifyDirectError } from "./direct-errors";
import {
  LOGIN_NOT_AVAILABLE,
  NO_REGISTRATION_EXPLANATION,
  REGISTRATION_REFUSED_EXPLANATION,
} from "./direct-flow";
import { LOGIN_ISSUER_MISMATCH, LOGIN_NO_PKCE, LOGIN_REFUSED, LOGIN_TIMEOUT } from "./direct-oauth";
import { CONNECTION_SECRETS_FILE, DirectSecretStore } from "./direct-secrets";
import { saveRenewedSecret } from "./direct-wiring";
import {
  approvingBrowser,
  type FakeMcpOptions,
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
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function fakeServer(
  mode: "oauth" | "no-registration",
  options: Omit<FakeMcpOptions, "mode"> = {},
): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer({ mode, ...options });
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
    /** The pool's fetch (sign-in renewals and MCP requests of saved connections). */
    poolFetch?: typeof fetch;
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
    ...(options.poolFetch ? { fetch: options.poolFetch } : {}),
    // As direct-wiring: a renewal replaces only the sign-in it renewed.
    saveSecret: (id, secret, previous) => saveRenewedSecret(secrets, id, secret, previous),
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

  it("offers its own client for a server without registration, saves nothing, and still takes a key", async () => {
    const server = await fakeServer("no-registration");
    const harness = await createService();
    const started = await harness.service.direct.start(server.url);
    expect(started).toMatchObject({
      stage: "choose-method",
      canUseKey: true,
      canChooseMethod: true,
      config: { form: "login", clientId: null },
      explanation: NO_REGISTRATION_EXPLANATION,
    });
    expect(started.explanation).toMatch(/app you created/);
    expect(started.redirectUrl).toBe("http://127.0.0.1:27180/callback");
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

  it("ignores an answer with the wrong or no state and keeps waiting for the real one", async () => {
    const server = await fakeServer("oauth");
    const strays: number[] = [];
    const harness = await createService({
      openExternal: async (url) => {
        const page = await fetch(url, { redirect: "manual" });
        await page.body?.cancel().catch(() => undefined);
        const location = new URL(page.headers.get("location") ?? "");
        const forged = new URL(location);
        forged.searchParams.set("state", "forged-state");
        const missing = new URL(location);
        missing.searchParams.delete("state");
        for (const stray of [forged, missing]) {
          const answer = await fetch(stray);
          await answer.text();
          strays.push(answer.status);
        }
        await (await fetch(location)).text();
      },
    });
    const started = await harness.service.direct.start(server.url);
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "preview",
      error: null,
    });
    expect(strays).toEqual([400, 400]);
  });

  it("rejects an answer from another issuer or a refusal, and saves nothing", async () => {
    const server = await fakeServer("oauth");
    const harness = await createService();
    const started = await harness.service.direct.start(server.url);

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

  it("follows the challenge's resource_metadata and asks for its scope", async () => {
    const server = await fakeServer("oauth", {
      prmPath: "/meta/prm-SYNTH",
      challengeScope: "items:read items:write",
      scopesSupported: ["other"],
    });
    const harness = await createService();
    await connect(harness, server);
    expect(server.oauth.authorizeRequests[0]?.get("scope")).toBe("items:read items:write");

    const fallback = await fakeServer("oauth", {
      prmPath: "/meta/prm-SYNTH",
      scopesSupported: ["alpha", "beta"],
    });
    await connect(harness, fallback);
    expect(fallback.oauth.authorizeRequests[0]?.get("scope")).toBe("alpha beta");
  });

  it("refuses to sign in when the server does not declare S256 PKCE", async () => {
    const server = await fakeServer("oauth");
    server.oauth.pkce = false;
    const harness = await createService();
    const started = await harness.service.direct.start(server.url);
    const refused = await harness.service.direct.login(started.flowId);
    expect(refused).toMatchObject({ stage: "needs-login", error: LOGIN_NO_PKCE, canUseKey: true });
    expect(server.oauth.registrations).toBe(0);
    expect(harness.opened).toEqual([]);
    expect(await files()).toEqual([]);
  });

  it("offers its own client after a refused registration instead of trying again", async () => {
    const server = await fakeServer("oauth");
    server.oauth.registrationError = "invalid_redirect_uri";
    const harness = await createService();
    const started = await harness.service.direct.start(server.url);
    const explained = await harness.service.direct.login(started.flowId);
    expect(explained).toMatchObject({
      stage: "choose-method",
      canUseKey: true,
      config: { form: "login" },
      explanation: REGISTRATION_REFUSED_EXPLANATION,
      error: null,
    });
    expect(explained.explanation).toMatch(/app you created/);
    expect(JSON.stringify(harness.flows)).not.toContain("registration-body-SYNTH");
    expect(harness.opened).toEqual([]);
    const keyed = await harness.service.direct.submitSecret(started.flowId, { value: server.key });
    expect(keyed).toMatchObject({ stage: "preview" });
  });

  it("never quotes a failing sign-in server's body, nor takes its 5xx for a refusal", async () => {
    const server = await fakeServer("oauth");
    server.oauth.tokenFailureBody = "Unauthorized body-SYNTH-quote";
    const harness = await createService();
    const started = await harness.service.direct.start(server.url);
    const failed = await harness.service.direct.login(started.flowId);
    expect(failed.stage).toBe("needs-login");
    expect(failed.error).toMatch(/HTTP 500/);
    expect(failed.error).not.toMatch(/body-SYNTH|Unauthorized|refused/i);
  });

  it("signs in again from the waiting step, closing the first attempt, or takes a key", async () => {
    const server = await fakeServer("oauth");
    const opened: string[] = [];
    let approve = false;
    let firstOpened: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      firstOpened = resolve;
    });
    const harness = await createService({
      openExternal: async (url) => {
        opened.push(url);
        if (approve) await approvingBrowser()(url);
        else firstOpened();
      },
    });
    const started = await harness.service.direct.start(server.url);
    const first = harness.service.direct.login(started.flowId);
    await waiting;
    expect(harness.service.direct.snapshot()).toMatchObject({ stage: "waiting-browser" });
    approve = true;
    await expect(harness.service.direct.login(started.flowId)).resolves.toMatchObject({
      stage: "preview",
    });
    await first;
    expect(harness.service.direct.snapshot()).toMatchObject({ stage: "preview" });
    const firstRedirect = new URL(opened[0] ?? "").searchParams.get("redirect_uri") ?? "";
    await expect(fetch(firstRedirect)).rejects.toThrow();
    await harness.service.direct.cancel(started.flowId);

    // A key while the browser is still open stops that sign-in.
    approve = false;
    const again = await harness.service.direct.start(server.url);
    const pending = harness.service.direct.login(again.flowId);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(harness.service.direct.snapshot()).toMatchObject({ stage: "waiting-browser" });
    await expect(
      harness.service.direct.submitSecret(again.flowId, { value: server.key }),
    ).resolves.toMatchObject({ stage: "preview" });
    await pending;
    const saved = await harness.service.direct.confirm(again.flowId);
    expect(saved.connection?.reference).toMatchObject({ auth: "key" });
  });

  it("saves the sign-in renewed while listing tools", async () => {
    const server = await fakeServer("oauth");
    // Tokens that expire within the renewal margin: each request renews them.
    server.oauth.expiresIn = 30;
    const harness = await createService();
    const id = await connect(harness, server);
    expect(server.oauth.refreshes).toBeGreaterThan(0);
    const saved = await harness.secrets.get(id);
    const refresh = saved?.kind === "oauth" ? String(saved.tokens.refresh_token) : "";
    expect(server.oauth.refreshTokens.has(refresh)).toBe(true);
    await harness.service.stopDirect();
    expect((await call(harness.service, id)).success).toBe(true);
  });

  it("keeps a reconnect's sign-in when a renewal started before it finishes late", async () => {
    const server = await fakeServer("oauth");
    let gate: Promise<void> | null = null;
    let release: () => void = () => undefined;
    let renewing: () => void = () => undefined;
    const renewalStarted = new Promise<void>((resolve) => {
      renewing = resolve;
    });
    const harness = await createService({
      poolFetch: async (input, init) => {
        if (String(input instanceof Request ? input.url : input).endsWith("/token") && gate) {
          renewing();
          await gate;
        }
        return fetch(input, init);
      },
    });
    const id = await connect(harness, server);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.clock.now += 2 * 3600_000;
    const late = call(harness.service, id);
    await renewalStarted;
    gate = null;

    const again = await harness.service.reconnect(id);
    await harness.service.direct.login(again.flowId);
    await harness.service.direct.confirm(again.flowId);
    const reconnected = await harness.secrets.get(id);
    release();
    await late;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await harness.secrets.get(id)).toEqual(reconnected);
  });

  it("asks to connect again when the access is not on this computer (a restored profile)", async () => {
    const server = await fakeServer("oauth");
    const harness = await createService();
    const id = await connect(harness, server);
    await harness.secrets.delete(id);
    await harness.service.stopDirect();
    const tested = await harness.service.test(id);
    expect(tested).toMatchObject({ state: "needs-connect", failure: "authorization" });
    expect(tested.reason).toMatch(/not on this computer/);
  });

  it("marks a restored direct connection without its access as needs-connect at start", async () => {
    const server = await fakeServer("oauth");
    const harness = await createService();
    const id = await connect(harness, server);
    expect(harness.service.list()[0]?.state).toBe("available");
    await harness.service.stopDirect();
    await harness.secrets.delete(id);
    const restarted = await createService();
    expect(restarted.service.list()).toEqual([
      expect.objectContaining({
        id,
        state: "needs-connect",
        reason: expect.stringMatching(/not on this computer/),
      }),
    ]);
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

describe("direct error reasons", () => {
  it("takes a sign-in server's 5xx for a transport failure and never quotes its body", () => {
    const body = new ServerError(
      "HTTP 502: Invalid OAuth error response: SyntaxError. Raw body: Unauthorized body-SYNTH",
    );
    const parsed = new ServerError("Unauthorized body-SYNTH");
    for (const error of [
      body,
      parsed,
      new Error("HTTP 503 trying to load well-known OAuth metadata"),
    ]) {
      const outcome = classifyDirectError(error, "svc.example");
      expect(outcome).toMatchObject({ state: "unavailable", failure: "transport" });
      expect(outcome.reason).not.toMatch(/body-SYNTH|Unauthorized/);
    }
  });

  it("takes an SSE stream's 401/403 for a refused access", () => {
    for (const error of [
      new SseError(401, "Non-200 status code (401)", undefined as never),
      new SseError(undefined, "Non-200 status code (403)", undefined as never),
    ]) {
      expect(classifyDirectError(error, "svc.example")).toMatchObject({
        state: "needs-connect",
        failure: "authorization",
      });
    }
    expect(
      classifyDirectError(
        new SseError(500, "Non-200 status code (500)", undefined as never),
        "svc",
      ),
    ).toMatchObject({ state: "unavailable", failure: "transport" });
  });
});
