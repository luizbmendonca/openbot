// @vitest-environment node

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { directRedirectUrl } from "../../shared/connections";
import type { DirectAddSnapshot } from "../../shared/ipc";
import type { SecretVault } from "../secret-vault";
import type { CodexOriginBridge } from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService, type DirectConnectionsDeps } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import {
  addressSilentMessage,
  certificateMessage,
  classifyDirectError,
  clientCertificateMessage,
  directErrorStep,
  wasNotSent,
} from "./direct-errors";
import { targetCarriesSecret } from "./direct-flow";
import { redirectRefusedMessage } from "./direct-oauth";
import { probeServer } from "./direct-probe";
import { CONNECTION_SECRETS_FILE, DirectSecretStore } from "./direct-secrets";
import {
  type FetchFn,
  guardedFetch,
  INSECURE_SECRET_ADDRESS,
  INSECURE_SECRET_BLOCKED,
  INSECURE_SECRET_REFUSED,
  INSECURE_WARNING,
  isAllowedDiscoveredUrl,
} from "./direct-url";
import { saveRenewedSecret } from "./direct-wiring";
import {
  approvingBrowser,
  type FakeMcpOptions,
  type FakeMcpServer,
  startFakeMcpServer,
} from "./testing/fake-mcp-server";
import { testRedirectPort } from "./testing/redirect-port";
import { SAMPLE_PORTS, sampleTable, startSampleServers } from "./testing/sample-servers";

const LAN = "192.168.50.10";
const PROXY_CLIENT = "proxy-client-SYNTH-lan-7f3a";
const PROXY_TOKEN = "proxy-token-SYNTH-lan-9c41d2";
const CLIENT_SECRET = "client-secret-SYNTH-lan-55e1b0";

let root: string;
const servers: FakeMcpServer[] = [];
const services: ConnectionsService[] = [];
const closers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-transport-"));
});

afterEach(async () => {
  for (const service of services.splice(0)) await service.stopDirect();
  for (const server of servers.splice(0)) await server.close();
  for (const close of closers.splice(0)) await close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function fakeServer(options: FakeMcpOptions): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer(options);
  servers.push(server);
  return server;
}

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

/** The network as Bastion sees it: the LAN address reaches the test servers on this computer. */
const lanNetwork: FetchFn = (input, init) =>
  fetch(
    String(input instanceof URL ? input.href : input).replace(
      `http://${LAN}:`,
      "http://127.0.0.1:",
    ),
    init,
  );

function lanUrl(server: FakeMcpServer): string {
  return server.url.replace("127.0.0.1", LAN);
}

interface Harness {
  service: ConnectionsService;
  secrets: DirectSecretStore;
  flows: Array<DirectAddSnapshot | null>;
  clock: { now: number };
  redirectPort: number;
}

async function createService(
  options: {
    fetch?: FetchFn;
    probe?: DirectConnectionsDeps["probe"];
    openExternal?: (url: string) => Promise<void>;
    redirectPort?: number;
  } = {},
): Promise<Harness> {
  const flows: Array<DirectAddSnapshot | null> = [];
  const clock = { now: Date.now() };
  const redirectPort = options.redirectPort ?? (await testRedirectPort());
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
    openExternal: options.openExternal ?? approvingBrowser(),
    loginOptions: { timeoutMs: 10_000, redirectPort },
    ...(options.probe ? { probe: options.probe } : {}),
    onFlowChanged: (flow) => flows.push(flow),
  });
  await service.initialize();
  services.push(service);
  return { service, secrets, flows, clock, redirectPort };
}

function call(service: ConnectionsService, connectionId: string, tool = "list_items") {
  return service.handleTool({
    threadId: "thread-any",
    turnId: "turn-1",
    callId: "call-1",
    namespace: "bastion_connections",
    tool: "call_connection_tool",
    arguments: { connectionId, tool },
  });
}

async function readText(name: string): Promise<string> {
  return readFile(join(root, name), "utf8").catch(() => "");
}

async function files(): Promise<string[]> {
  return (await readdir(root)).sort();
}

/** Whether a header value ever reached a server. */
function received(server: FakeMcpServer, value: string): boolean {
  return server.requests.some((request) => Object.values(request.headers).includes(value));
}

describe("plain http off this computer", () => {
  it("connects an open server with the warning shown up to the preview", async () => {
    const server = await fakeServer({ mode: "open" });
    const { service, flows } = await createService({ fetch: lanNetwork });
    const started = await service.direct.start(lanUrl(server));
    expect(started).toMatchObject({ stage: "confirm-open", warning: INSECURE_WARNING });
    const listed = await service.direct.confirm(started.flowId);
    expect(listed.flow).toMatchObject({ stage: "preview", warning: INSECURE_WARNING });
    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(saved.connection?.reference).toMatchObject({ url: lanUrl(server), auth: "open" });
    expect((await call(service, id)).success).toBe(true);
    // A loopback address carries no warning.
    const local = await service.direct.start(server.url);
    expect(local.warning).toBe(null);
    expect(flows.some((flow) => flow?.warning === INSECURE_WARNING)).toBe(true);
  });

  it("refuses headers, a key or a sign-in there, explains why and saves nothing", async () => {
    const server = await fakeServer({
      mode: "headers",
      requiredHeaders: { "X-Proxy-Client": PROXY_CLIENT, "X-Proxy-Token": PROXY_TOKEN },
    });
    const { service } = await createService({ fetch: lanNetwork });
    const started = await service.direct.start(lanUrl(server));
    expect(started).toMatchObject({
      stage: "explained",
      error: INSECURE_SECRET_REFUSED,
      errorStep: "address",
      warning: INSECURE_WARNING,
      canUseKey: false,
      canChooseMethod: false,
    });
    await expect(
      service.direct.submitSecret(started.flowId, { value: PROXY_TOKEN }),
    ).rejects.toThrow();
    await expect(
      service.direct.configure(started.flowId, {
        form: "headers",
        headers: [{ name: "X-Proxy-Token", value: PROXY_TOKEN }],
      }),
    ).rejects.toThrow();
    await service.direct.cancel(started.flowId);
    expect(received(server, PROXY_TOKEN)).toBe(false);
    expect(await files()).toEqual([]);
  });

  it("refuses a sign-in the probe finds, and a method chosen by hand, before any is sent", async () => {
    for (const kind of ["oauth", "no-registration"] as const) {
      const { service } = await createService({
        fetch: lanNetwork,
        probe: async () => ({ kind, authorizationServer: `http://${LAN}:9/` }),
      });
      const started = await service.direct.start(`http://${LAN}:9/mcp`);
      expect(started).toMatchObject({
        stage: "explained",
        error: INSECURE_SECRET_REFUSED,
        errorStep: "address",
      });
      await expect(service.direct.login(started.flowId)).rejects.toThrow();
      await service.direct.cancel(started.flowId);
    }

    // An open server, then headers or a sign-in chosen by hand: refused, nothing sent or saved.
    const server = await fakeServer({ mode: "open" });
    const opened: string[] = [];
    const { service } = await createService({
      fetch: lanNetwork,
      openExternal: async (url) => {
        opened.push(url);
      },
    });
    const started = await service.direct.start(lanUrl(server));
    expect(started.canChooseMethod).toBe(true);
    const headers = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: [{ name: "X-Proxy-Token", value: PROXY_TOKEN }],
    });
    expect(headers).toMatchObject({
      stage: "choose-method",
      error: INSECURE_SECRET_REFUSED,
      errorStep: "address",
      config: { headers: [] },
    });
    const login = await service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: CLIENT_SECRET,
    });
    expect(login).toMatchObject({ stage: "choose-method", errorStep: "address" });
    expect(login.config?.clientId ?? null).toBe(null);
    expect(opened).toEqual([]);
    expect(received(server, PROXY_TOKEN)).toBe(false);
    // Open stays possible.
    const open = await service.direct.configure(started.flowId, { form: "open" });
    expect(open.stage).toBe("preview");
    await service.direct.cancel(started.flowId);
    expect(await files()).toEqual([]);
    expect(JSON.stringify([headers, login])).not.toContain(CLIENT_SECRET);
  });

  it("refuses an edit that adds headers to a LAN server or moves headers to a LAN address", async () => {
    const open = await fakeServer({ mode: "open" });
    const proxied = await fakeServer({
      mode: "headers",
      requiredHeaders: { "X-Proxy-Token": PROXY_TOKEN },
    });
    const { service } = await createService({ fetch: lanNetwork });
    const first = await service.direct.start(lanUrl(open));
    await service.direct.confirm(first.flowId);
    const openId = (await service.direct.confirm(first.flowId)).connection?.id ?? "";
    const second = await service.direct.start(proxied.url);
    await service.direct.configure(second.flowId, {
      form: "headers",
      headers: [{ name: "X-Proxy-Token", value: PROXY_TOKEN }],
    });
    const headersId = (await service.direct.confirm(second.flowId)).connection?.id ?? "";
    // Let the background test reads after confirm land before taking the snapshot.
    await Promise.all([service.test(openId), service.test(headersId)]);
    const records = await readText("connections.json");
    const vault = await readText(CONNECTION_SECRETS_FILE);
    const requests = proxied.requests.length;

    const edit = await service.editDirect(openId);
    expect(edit.warning).toBe(INSECURE_WARNING);
    const added = await service.direct.configure(edit.flowId, {
      form: "headers",
      headers: [{ name: "X-Proxy-Token", value: PROXY_TOKEN }],
    });
    expect(added).toMatchObject({ error: INSECURE_SECRET_REFUSED, errorStep: "address" });
    await service.direct.cancel(edit.flowId);

    const move = await service.editDirect(headersId);
    expect(move.warning).toBe(null);
    const moved = await service.direct.configure(move.flowId, {
      form: "headers",
      address: lanUrl(proxied),
      headers: [{ name: "X-Proxy-Token" }],
    });
    expect(moved).toMatchObject({ error: INSECURE_SECRET_REFUSED, errorStep: "address" });
    await service.direct.cancel(move.flowId);
    expect(proxied.requests.length).toBe(requests);
    expect(await readText("connections.json")).toBe(records);
    expect(await readText(CONNECTION_SECRETS_FILE)).toBe(vault);
  });

  it("never attaches a credential to plain http off this computer, even from the pool", async () => {
    const server = await fakeServer({
      mode: "headers",
      requiredHeaders: { "X-Proxy-Token": PROXY_TOKEN },
    });
    const pool = new DirectClientPool({ secretFor: async () => null, fetch: lanNetwork });
    closers.push(() => pool.closeAll());
    await expect(
      pool.listTools(
        "conn_lan",
        {
          url: lanUrl(server),
          transport: "streamable-http",
          auth: "headers",
          headers: ["X-Proxy-Token"],
          local: true,
        },
        { headers: { "X-Proxy-Token": PROXY_TOKEN } },
      ),
    ).rejects.toThrow(INSECURE_SECRET_BLOCKED);
    expect(server.requests).toHaveLength(0);
    // The probe sends no header values there either.
    await expect(
      probeServer(lanUrl(server), {
        fetch: guardedFetch({ allowLocal: true, fetch: lanNetwork }),
        local: true,
        label: "lan",
        headers: { "X-Proxy-Token": PROXY_TOKEN },
      }),
    ).resolves.toMatchObject({ kind: "failed", step: "address" });
    expect(server.requests).toHaveLength(0);
  });

  it("refuses an address with a key in its path there before anything is sent", async () => {
    const secretPath = "/api/mcp/s/sk_live_SYNTH1234567890abcdef/mcp";
    const server = await fakeServer({ mode: "open", path: secretPath });
    const { service, flows } = await createService({ fetch: lanNetwork });
    const lan = lanUrl(server);
    expect(targetCarriesSecret(lan)).toBe(true);
    const started = await service.direct.start(lan);
    expect(started).toMatchObject({ stage: "failed", error: INSECURE_SECRET_ADDRESS });
    expect(server.requests).toHaveLength(0);
    expect(service.list()).toHaveLength(0);
    expect(JSON.stringify(flows)).not.toContain("sk_live_SYNTH");
    expect(await files()).not.toContain(CONNECTION_SECRETS_FILE);
    // The same address on this computer is fine (nothing crosses the network).
    const local = await service.direct.start(server.url);
    expect(local).toMatchObject({ stage: "confirm-open", error: null });
    await service.direct.cancel(local.flowId);

    // An edit cannot move a connection to it either.
    const open = await fakeServer({ mode: "open" });
    const first = await service.direct.start(open.url);
    await service.direct.confirm(first.flowId);
    const id = (await service.direct.confirm(first.flowId)).connection?.id ?? "";
    const contacted = server.requests.length;
    const edit = await service.editDirect(id);
    const moved = await service.direct.configure(edit.flowId, { form: "open", address: lan });
    expect(moved).toMatchObject({
      stage: "choose-method",
      error: INSECURE_SECRET_ADDRESS,
      errorStep: "address",
    });
    expect(server.requests).toHaveLength(contacted);
    expect(service.list()[0]?.reference).toMatchObject({ url: open.url });
    expect(JSON.stringify([moved, ...flows])).not.toContain("sk_live_SYNTH");
  });

  it("never sends a secret address over plain http off this computer, even from the pool", async () => {
    const server = await fakeServer({
      mode: "open",
      path: "/api/mcp/s/sk_live_SYNTH1234567890abcdef/mcp",
    });
    const pool = new DirectClientPool({ secretFor: async () => null, fetch: lanNetwork });
    closers.push(() => pool.closeAll());
    await expect(
      pool.listTools(
        "conn_lan_secret",
        { url: lanUrl(server), transport: "streamable-http", auth: "open", local: true },
        { secret: null },
      ),
    ).rejects.toThrow(INSECURE_SECRET_BLOCKED);
    expect(server.requests).toHaveLength(0);
  });

  it("follows discovered http only on this computer, never on the local network", async () => {
    expect(isAllowedDiscoveredUrl(new URL("http://127.0.0.1:7405/"), true)).toBe(true);
    expect(isAllowedDiscoveredUrl(new URL("http://localhost:7405/"), true)).toBe(true);
    expect(isAllowedDiscoveredUrl(new URL("http://127.0.0.1:7405/"), false)).toBe(false);
    expect(isAllowedDiscoveredUrl(new URL(`http://${LAN}:7405/`), true)).toBe(false);
    expect(isAllowedDiscoveredUrl(new URL("http://as.example.test/"), true)).toBe(false);
    expect(isAllowedDiscoveredUrl(new URL(`https://${LAN}/`), true)).toBe(true);
    expect(isAllowedDiscoveredUrl(new URL(`https://${LAN}/`), false)).toBe(false);

    // A server on a private https address that names a sign-in server over LAN http.
    const network: FetchFn = async (input) => {
      const href = String(input instanceof URL ? input.href : input);
      if (href === "https://10.1.2.3/mcp") {
        return new Response("{}", {
          status: 401,
          headers: {
            "www-authenticate": `Bearer resource_metadata="https://10.1.2.3/.well-known/oauth-protected-resource/mcp"`,
          },
        });
      }
      if (href === "https://10.1.2.3/.well-known/oauth-protected-resource/mcp") {
        return Response.json({
          resource: "https://10.1.2.3/mcp",
          authorization_servers: [`http://${LAN}:7405`],
        });
      }
      throw new Error(`unexpected ${href}`);
    };
    const result = await probeServer("https://10.1.2.3/mcp", {
      fetch: guardedFetch({ allowLocal: true, fetch: network }),
      local: true,
      label: "10.1.2.3",
    });
    expect(result).toMatchObject({ kind: "failed", failure: "incompatible" });
    expect(JSON.stringify(result)).toContain(`${LAN}:7405`);
  });
});

describe("network failures by step", () => {
  const failing =
    (message: string, cause?: string): FetchFn =>
    async () => {
      throw cause
        ? new TypeError("fetch failed", { cause: new Error(message) })
        : new Error(message);
    };

  it("names the certificate step for an untrusted certificate (Electron's net and Node)", async () => {
    const { service } = await createService({
      fetch: failing("net::ERR_CERT_AUTHORITY_INVALID"),
    });
    const started = await service.direct.start("https://mcp.corp.example/mcp");
    expect(started).toMatchObject({
      stage: "failed",
      errorStep: "certificate",
      error: certificateMessage("mcp.corp.example"),
    });
    expect(started.error).toMatch(/Keychain on macOS/);
    expect(await files()).toEqual([]);

    expect(
      directErrorStep(
        new TypeError("fetch failed", { cause: new Error("net::ERR_CERT_DATE_INVALID") }),
      ),
    ).toBe("certificate");
    expect(directErrorStep(new Error("net::ERR_SSL_PROTOCOL_ERROR"))).toBe("certificate");
    const node = Object.assign(new Error("self-signed"), {
      code: "SELF_SIGNED_CERT_IN_CHAIN",
    });
    expect(directErrorStep(new TypeError("fetch failed", { cause: node }))).toBe("certificate");
    expect(classifyDirectError(node, "x").reason).toBe(certificateMessage("x"));
  });

  it("names a client certificate request as unsupported, and saves nothing", async () => {
    const { service } = await createService({
      fetch: failing("net::ERR_SSL_CLIENT_AUTH_CERT_NEEDED", "cause"),
    });
    const started = await service.direct.start("https://mtls.example.test/mcp");
    expect(started).toMatchObject({
      stage: "failed",
      errorStep: "unsupported",
      error: clientCertificateMessage("mtls.example.test"),
    });
    expect(await files()).toEqual([]);
  });

  it("says the address did not respond when nothing answers", async () => {
    const port = await freePort();
    const { service } = await createService();
    const refused = await service.direct.start(`http://127.0.0.1:${port}/mcp`);
    expect(refused).toMatchObject({
      stage: "failed",
      errorStep: "address",
      error: addressSilentMessage(`127.0.0.1:${port}`),
    });

    for (const code of [
      "net::ERR_CONNECTION_REFUSED",
      "net::ERR_NAME_NOT_RESOLVED",
      "net::ERR_CONNECTION_TIMED_OUT",
      "net::ERR_ADDRESS_UNREACHABLE",
    ]) {
      const error = new Error(code);
      expect(directErrorStep(error)).toBe("address");
      expect(classifyDirectError(error, "host.test").reason).toBe(
        addressSilentMessage("host.test"),
      );
    }
    expect(wasNotSent(new Error("net::ERR_CONNECTION_REFUSED"))).toBe(true);
    expect(wasNotSent(new Error("net::ERR_CONNECTION_TIMED_OUT"))).toBe(false);
    const enotfound = Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" });
    expect(directErrorStep(new TypeError("fetch failed", { cause: enotfound }))).toBe("address");
    expect(directErrorStep(new Error("something else"))).toBe(null);
  });

  it("keeps header values when the address fails while checking them", async () => {
    const server = await fakeServer({
      mode: "headers",
      requiredHeaders: { "X-Proxy-Token": PROXY_TOKEN },
    });
    let down = false;
    const network: FetchFn = (input, init) =>
      down ? Promise.reject(new Error("net::ERR_CONNECTION_REFUSED")) : fetch(input, init);
    const { service } = await createService({ fetch: network });
    const started = await service.direct.start(server.url);
    down = true;
    const failed = await service.direct.configure(started.flowId, {
      form: "headers",
      headers: [{ name: "X-Proxy-Token", value: PROXY_TOKEN }],
    });
    expect(failed).toMatchObject({ stage: "choose-method", errorStep: "address" });
    expect(failed.config?.headers).toEqual([{ name: "X-Proxy-Token", hasValue: true }]);
    expect(JSON.stringify(failed)).not.toContain(PROXY_TOKEN);
  });
});

describe("a provider that refuses the redirect URL", () => {
  it("names the redirect step and the exact URL to register", async () => {
    const harness = await createService();
    const redirect = directRedirectUrl(harness.redirectPort);
    const server = await fakeServer({
      mode: "oauth-preregistered",
      clients: [{ client_id: "own-client-SYNTH", redirect_uris: [redirect] }],
    });
    server.oauth.callbackError = {
      error: "invalid_request",
      description: "redirect_uri does not match a registered one",
    };
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    const refused = await harness.service.direct.login(started.flowId);
    expect(refused).toMatchObject({
      stage: "needs-login",
      errorStep: "redirect",
      error: redirectRefusedMessage(redirect),
    });
    expect(refused.error).toContain(redirect);
    // An error code that names it (redirect_uri_mismatch) is the same step.
    server.oauth.callbackError = { error: "redirect_uri_mismatch" };
    const again = await harness.service.direct.login(started.flowId);
    expect(again.errorStep).toBe("redirect");
    await harness.service.direct.cancel(started.flowId);
    expect(await files()).toEqual([]);
  });
});

describe("a sign-in renewed during an edit", () => {
  async function savedSignIn(harness: Harness) {
    const server = await fakeServer({
      mode: "oauth-preregistered",
      clients: [
        {
          client_id: "own-client-SYNTH",
          client_secret: CLIENT_SECRET,
          redirect_uris: [directRedirectUrl(harness.redirectPort)],
        },
      ],
      allowedScopes: ["read", "write"],
    });
    const started = await harness.service.direct.start(server.url);
    await harness.service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: CLIENT_SECRET,
    });
    await harness.service.direct.login(started.flowId);
    const id = (await harness.service.direct.confirm(started.flowId)).connection?.id ?? "";
    // The test read after saving ends before the clock moves.
    await harness.service.test(id);
    return { server, id };
  }

  it("keeps the renewed tokens when the edit is then cancelled", async () => {
    const harness = await createService();
    const { service, secrets } = harness;
    const { server, id } = await savedSignIn(harness);
    const before = await secrets.get(id);
    if (before?.kind !== "oauth") throw new Error("no sign-in saved");

    // The token expired: the edit's re-test renews it, and the service rotates the refresh token.
    harness.clock.now += 2 * 60 * 60 * 1000;
    const edit = await service.editDirect(id);
    const listed = await service.direct.configure(edit.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    expect(listed).toMatchObject({ stage: "preview", error: null });
    expect(server.oauth.refreshes).toBe(1);
    expect(server.oauth.refreshTokens.has(String(before.tokens.refresh_token))).toBe(false);
    await service.direct.cancel(edit.flowId);

    const after = await secrets.get(id);
    expect(after).toMatchObject({ kind: "oauth", client: { client_secret: CLIENT_SECRET } });
    if (after?.kind !== "oauth") throw new Error("sign-in lost");
    expect(after.tokens.refresh_token).not.toBe(before.tokens.refresh_token);
    expect(server.oauth.refreshTokens.has(String(after.tokens.refresh_token))).toBe(true);
    // The connection keeps working, renewing again with the kept refresh token.
    harness.clock.now += 2 * 60 * 60 * 1000;
    expect((await call(service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(2);
  });

  it("never saves the edit's older tokens over ones the connection renewed meanwhile", async () => {
    const harness = await createService();
    const { service, secrets } = harness;
    const { server, id } = await savedSignIn(harness);
    const edit = await service.editDirect(id);
    const listed = await service.direct.configure(edit.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    expect(listed).toMatchObject({ stage: "preview", error: null });
    expect(server.oauth.refreshes).toBe(0);
    const tested = await secrets.get(id);

    // While the preview is open, the saved connection renews (rotating the refresh token).
    harness.clock.now += 2 * 60 * 60 * 1000;
    expect((await call(service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(1);
    const renewed = await secrets.get(id);
    if (renewed?.kind !== "oauth" || tested?.kind !== "oauth") throw new Error("sign-in lost");
    expect(renewed.tokens.refresh_token).not.toBe(tested.tokens.refresh_token);

    const saved = await service.direct.confirm(edit.flowId);
    expect(saved.connection?.id).toBe(id);
    await expect(secrets.get(id)).resolves.toEqual(renewed);
    // The connection keeps renewing with the refresh token it rotated to.
    harness.clock.now += 2 * 60 * 60 * 1000;
    expect((await call(service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(2);
  });

  it("saves the new sign-in after the saved one failed its re-test", async () => {
    const harness = await createService();
    const { service, secrets } = harness;
    const { server, id } = await savedSignIn(harness);
    // The service revoked the saved sign-in: the re-test fails and the person signs in again.
    server.oauth.accessTokens.clear();
    server.oauth.refreshTokens.clear();
    const edit = await service.editDirect(id);
    const failed = await service.direct.configure(edit.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
    });
    expect(failed.stage).toBe("needs-login");
    expect((await service.direct.login(edit.flowId)).stage).toBe("preview");
    expect((await service.direct.confirm(edit.flowId)).connection?.id).toBe(id);
    const after = await secrets.get(id);
    if (after?.kind !== "oauth") throw new Error("sign-in lost");
    expect(server.oauth.refreshTokens.has(String(after.tokens.refresh_token))).toBe(true);
    expect((await call(service, id)).success).toBe(true);
  });

  it("never keeps tokens of a new sign-in the edit did not save", async () => {
    const harness = await createService();
    const { service, secrets } = harness;
    const { id } = await savedSignIn(harness);
    const vault = await readText(CONNECTION_SECRETS_FILE);
    const edit = await service.editDirect(id);
    // Pinned scopes change the sign-in: a new one, which the cancel drops.
    const ready = await service.direct.configure(edit.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      scopes: "read",
    });
    expect(ready.stage).toBe("needs-login");
    expect((await service.direct.login(edit.flowId)).stage).toBe("preview");
    await service.direct.cancel(edit.flowId);
    expect(await readText(CONNECTION_SECRETS_FILE)).toBe(vault);
    await expect(secrets.get(id)).resolves.toMatchObject({ kind: "oauth" });
  });
});

describe("sample servers", () => {
  it("starts the whole set and each answers the way its table says", async () => {
    const redirectPort = await testRedirectPort();
    const set = await startSampleServers({
      ephemeral: true,
      redirectUrl: directRedirectUrl(redirectPort),
    });
    closers.push(set.close);
    expect(set.servers).toHaveLength(5);
    const table = sampleTable(set, directRedirectUrl(redirectPort));
    for (const server of set.servers) expect(table).toContain(server.url);

    // The browser approves on the consent page, as the person would.
    const approve = async (url: string) => {
      const consent = await fetch(url);
      expect(await consent.text()).toContain("Approve");
      await approvingBrowser()(`${url}&decision=approve`);
    };
    const harness = await createService({ redirectPort, openExternal: approve });
    const { service } = harness;
    const [open, headers, own, typed, gated] = set.servers;
    if (!open || !headers || !own || !typed || !gated) throw new Error("missing sample");

    const first = await service.direct.start(open.url);
    expect(first.stage).toBe("confirm-open");
    await service.direct.confirm(first.flowId);
    const openId = (await service.direct.confirm(first.flowId)).connection?.id ?? "";
    expect((await call(service, openId, "read_document")).success).toBe(true);

    const second = await service.direct.start(headers.url);
    expect(second.stage).toBe("choose-method");
    const listed = await service.direct.configure(second.flowId, {
      form: "headers",
      headers: Object.entries(headers.headers).map(([name, value]) => ({ name, value })),
    });
    expect(listed.stage).toBe("preview");
    await service.direct.cancel(second.flowId);

    for (const sample of [own, typed, gated]) {
      const started = await service.direct.start(sample.url);
      expect(started.stage).toBe("choose-method");
      await service.direct.configure(started.flowId, {
        form: "login",
        clientId: sample.client?.clientId ?? "",
        ...(sample.client?.clientSecret ? { clientSecret: sample.client.clientSecret } : {}),
        ...(sample.issuer ? { authorizationServer: sample.issuer } : {}),
        ...(Object.keys(sample.headers).length
          ? {
              headers: Object.entries(sample.headers).map(([name, value]) => ({ name, value })),
            }
          : {}),
      });
      const signedIn = await service.direct.login(started.flowId);
      expect(signedIn).toMatchObject({ stage: "preview", error: null });
      await service.direct.cancel(started.flowId);
    }
    expect(SAMPLE_PORTS.noPrmIssuer).toBe(7405);
  });
});
