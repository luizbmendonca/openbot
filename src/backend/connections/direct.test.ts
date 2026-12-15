// @vitest-environment node

import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VaultKind } from "../../shared/email";
import type { DirectAddSnapshot, McpConnection } from "../../shared/ipc";
import type { SecretVault } from "../secret-vault";
import type { CodexOriginBridge } from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService, REMOVE_REVOKE_HINT } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import { classifyDirectError } from "./direct-errors";
import { KEY_REFUSED, NO_REGISTRATION_EXPLANATION } from "./direct-flow";
import { probeServer } from "./direct-probe";
import { CONNECTION_SECRETS_FILE, DirectSecretStore } from "./direct-secrets";
import { guardedFetch, normalizeTarget } from "./direct-url";
import {
  type FakeMcpMode,
  type FakeMcpServer,
  startFakeMcpServer,
} from "./testing/fake-mcp-server";

let root: string;
const servers: FakeMcpServer[] = [];
const services: ConnectionsService[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-direct-"));
});

afterEach(async () => {
  for (const service of services.splice(0)) await service.stopDirect();
  for (const server of servers.splice(0)) await server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function fakeServer(
  mode: FakeMcpMode,
  options: { key?: string; header?: string; name?: string } = {},
): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer({ mode, ...options });
  servers.push(server);
  return server;
}

/** Encrypts reversibly without ever leaving the plain text in the file. */
function fakeVault(kind: VaultKind = "os"): SecretVault {
  return {
    kind: () => kind,
    encrypt: (plain) => Buffer.from([...plain].reverse().join("")).toString("base64"),
    decrypt: (cipher) => [...Buffer.from(cipher, "base64").toString()].reverse().join(""),
  };
}

interface Harness {
  service: ConnectionsService;
  flows: Array<DirectAddSnapshot | null>;
  lists: McpConnection[][];
  codexCalls: string[];
}

async function createService(vaultKind: VaultKind = "os"): Promise<Harness> {
  const flows: Array<DirectAddSnapshot | null> = [];
  const lists: McpConnection[][] = [];
  const codexCalls: string[] = [];
  const bridge = {
    reset: () => undefined,
    listServers: async () => [],
    takeElicitation: () => false,
    callTool: async (server: string, tool: string) => {
      codexCalls.push(`${server}.${tool}`);
      return { content: [] };
    },
  } as unknown as CodexOriginBridge;
  const secrets = new DirectSecretStore(root, fakeVault(vaultKind), false);
  const pool = new DirectClientPool({
    secretFor: (id) => secrets.get(id),
    requestTimeoutMs: 5_000,
  });
  const service = new ConnectionsService(
    new ConnectionStore(root),
    bridge,
    (connections) => lists.push(connections),
    { pool, secrets, onFlowChanged: (flow) => flows.push(flow) },
  );
  await service.initialize();
  services.push(service);
  return { service, flows, lists, codexCalls };
}

function toolCall(tool: string, args: Record<string, unknown>) {
  return {
    threadId: "thread-any",
    turnId: "turn-1",
    callId: "call-1",
    namespace: "bastion_connections",
    tool,
    arguments: args,
  };
}

function text(result: { contentItems: Array<{ type: string; text?: string }> }): string {
  return result.contentItems.map((item) => item.text ?? "").join("\n");
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function readText(path: string): Promise<string> {
  return (await exists(path)) ? readFile(path, "utf8") : "";
}

describe("normalizeTarget", () => {
  it("accepts https anywhere, and marks http off this computer as unencrypted", () => {
    expect(normalizeTarget(" https://MCP.Example.com/mcp#x ")).toEqual({
      kind: "http",
      url: "https://mcp.example.com/mcp",
      local: false,
      insecure: false,
      display: "https://mcp.example.com/mcp",
      secrets: [],
    });
    expect(normalizeTarget("http://localhost:3000/mcp")).toMatchObject({
      kind: "http",
      local: true,
    });
    expect(normalizeTarget("http://127.0.0.1:9/mcp")).toMatchObject({
      kind: "http",
      local: true,
      insecure: false,
    });
    expect(normalizeTarget("http://[::1]:9/mcp")).toMatchObject({ insecure: false });
    expect(normalizeTarget("http://mcp.example.com/mcp")).toMatchObject({
      kind: "http",
      local: false,
      insecure: true,
    });
    expect(normalizeTarget("http://192.168.1.20:7401/mcp")).toMatchObject({
      local: true,
      insecure: true,
    });
    expect(() => normalizeTarget("ftp://example.com")).toThrow(/https/);
  });

  it("refuses credentials in the address and treats other text as a command", () => {
    expect(() => normalizeTarget("https://user:pw@mcp.example.com/mcp")).toThrow(/secure field/);
    expect(() => normalizeTarget("https://mcp.example.com/mcp?api_key=abc")).toThrow(/api_key/);
    expect(() => normalizeTarget("https://mcp.example.com/mcp?token=abc")).toThrow(/credential/);
    expect(normalizeTarget("https://mcp.example.com/mcp?workspace=7")).toMatchObject({
      kind: "http",
    });
    expect(normalizeTarget("npx -y @modelcontextprotocol/server-filesystem /tmp")).toEqual({
      kind: "command",
      text: "npx -y @modelcontextprotocol/server-filesystem /tmp",
    });
    expect(() => normalizeTarget("   ")).toThrow(/address/);
  });
});

describe("probeServer", () => {
  async function probe(mode: FakeMcpMode) {
    const server = await fakeServer(mode);
    return probeServer(server.url, {
      fetch: guardedFetch({ allowLocal: true }),
      local: true,
      label: "fake",
    });
  }

  it("tells open, key, SSE and sign-in servers apart", async () => {
    await expect(probe("open")).resolves.toEqual({ kind: "open", transport: "streamable-http" });
    await expect(probe("key")).resolves.toEqual({ kind: "key" });
    await expect(probe("sse")).resolves.toEqual({ kind: "open", transport: "sse" });
    await expect(probe("oauth")).resolves.toMatchObject({ kind: "oauth" });
    await expect(probe("no-registration")).resolves.toMatchObject({ kind: "no-registration" });
  });

  it("explains a web page and a failing server", async () => {
    await expect(probe("html")).resolves.toMatchObject({
      kind: "failed",
      failure: "incompatible",
    });
    const failed = await probe("500");
    expect(failed).toMatchObject({ kind: "failed", failure: "transport" });
    expect(JSON.stringify(failed)).toContain("HTTP 500");
    expect(JSON.stringify(failed)).not.toContain("boom");
  });

  it("explains an address where nothing listens", async () => {
    const server = await fakeServer("open");
    const url = server.url;
    await server.close();
    servers.splice(servers.indexOf(server), 1);
    const result = await probeServer(url, {
      fetch: guardedFetch({ allowLocal: true }),
      local: true,
      label: "fake",
    });
    expect(result).toMatchObject({ kind: "failed", failure: "transport" });
  });
});

describe("direct add flow", () => {
  it("connects an open server after confirmation and any agent can use it", async () => {
    const server = await fakeServer("open", { name: "Fake Docs" });
    const { service, flows } = await createService();

    const started = await service.direct.start(server.url);
    expect(started).toMatchObject({ stage: "confirm-open", kind: "http", target: server.url });
    expect(flows[0]).toMatchObject({ stage: "probing" });

    const listed = await service.direct.confirm(started.flowId);
    expect(listed.connection).toBeNull();
    const preview = listed.flow?.preview;
    expect(listed.flow?.stage).toBe("preview");
    expect(preview).toMatchObject({ origin: "direct", proposalId: started.flowId });
    const item = preview?.items[0];
    expect(item).toMatchObject({
      name: "Fake Docs",
      testRead: { tool: "list_items", arguments: {} },
      direct: { auth: "open", transport: "streamable-http", address: server.url },
    });
    expect(item?.tools.map((tool) => tool.name).sort()).toEqual([
      "delete_item",
      "echo",
      "list_items",
    ]);
    expect(item?.writeTools).toEqual(["delete_item"]);
    expect(await exists(join(root, "connections.json"))).toBe(false);

    const saved = await service.direct.confirm(started.flowId);
    expect(saved.flow).toBeNull();
    expect(saved.connection).toMatchObject({ origin: "direct", state: "testing" });
    expect(flows.at(-1)).toBeNull();
    const id = saved.connection?.id ?? "";
    await expect(service.test(id)).resolves.toMatchObject({ state: "available" });
    expect(server.calls).toContain("list_items");

    const stored = JSON.parse(await readFile(join(root, "connections.json"), "utf8"));
    expect(stored.version).toBe(2);
    expect(stored.connections[0].reference).toEqual({
      kind: "direct",
      transport: "streamable-http",
      url: server.url,
      auth: "open",
    });
    expect(await exists(join(root, CONNECTION_SECRETS_FILE))).toBe(false);

    const list = JSON.parse(text(await service.handleTool(toolCall("list_connections", {}))));
    expect(list.connections[0]).toMatchObject({
      connectionId: id,
      origin: "direct",
      state: "available",
      address: server.url,
    });
    const echoed = await service.handleTool(
      toolCall("call_connection_tool", {
        connectionId: id,
        tool: "echo",
        arguments: { text: "hello-SYNTH" },
      }),
    );
    expect(echoed).toEqual({
      success: true,
      contentItems: [{ type: "inputText", text: "hello-SYNTH" }],
    });
  });

  it("connects a server with an access key that never leaves the vault", async () => {
    const server = await fakeServer("key", { key: "sk-live-SYNTHETICKEY-000000000001" });
    const { service, flows, lists } = await createService();

    const started = await service.direct.start(server.url);
    // No sign-in to find: the person chooses how it connects; a key still works from there.
    expect(started).toMatchObject({
      stage: "choose-method",
      canUseKey: true,
      canChooseMethod: true,
      config: { form: "headers", headers: [{ name: "Authorization", hasValue: false }] },
    });

    const wrong = await service.direct.submitSecret(started.flowId, {
      value: "sk-live-WRONGKEY-0000000000000002",
    });
    expect(wrong).toMatchObject({ stage: "choose-method", error: KEY_REFUSED });

    const listed = await service.direct.submitSecret(started.flowId, {
      value: "sk-live-SYNTHETICKEY-000000000001",
    });
    expect(listed.stage).toBe("preview");
    expect(listed.preview?.items[0]?.direct).toMatchObject({ auth: "key" });
    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    await expect(service.test(id)).resolves.toMatchObject({ state: "available" });
    expect(server.receivedKeys).toContain("Bearer sk-live-SYNTHETICKEY-000000000001");

    const files = [
      await readText(join(root, "connections.json")),
      await readText(join(root, CONNECTION_SECRETS_FILE)),
      JSON.stringify(flows),
      JSON.stringify(lists),
      JSON.stringify(service.list()),
      text(await service.handleTool(toolCall("list_connections", {}))),
    ];
    for (const content of files) {
      expect(content).not.toContain("SYNTHETICKEY");
      expect(content).not.toContain("WRONGKEY");
    }
    const secrets = JSON.parse(await readFile(join(root, CONNECTION_SECRETS_FILE), "utf8"));
    expect(Object.keys(secrets.entries)).toEqual([id]);
    expect((await stat(join(root, CONNECTION_SECRETS_FILE))).mode & 0o777).toBe(0o600);

    // The service rotated the key: the saved access stops working.
    server.key = "sk-live-ROTATED-000000000000000003";
    await service.stopDirect();
    const failed = await service.test(id);
    expect(failed).toMatchObject({ state: "needs-connect", failure: "authorization" });
    const call = await service.handleTool(
      toolCall("call_connection_tool", { connectionId: id, tool: "list_items" }),
    );
    expect(call.success).toBe(false);
    expect(text(call)).toMatch(/connect .* again/i);
    expect(JSON.stringify(failed)).not.toContain("SYNTHETICKEY");
  });

  it("sends a key in a custom header", async () => {
    const server = await fakeServer("key", { key: "custom-SYNTH-key-1234", header: "X-API-Key" });
    const { service } = await createService();
    const started = await service.direct.start(server.url);
    const listed = await service.direct.submitSecret(started.flowId, {
      value: "custom-SYNTH-key-1234",
      header: "X-API-Key",
    });
    expect(listed.stage).toBe("preview");
    const saved = await service.direct.confirm(started.flowId);
    expect(saved.connection?.reference).toMatchObject({ auth: "key", header: "X-API-Key" });
    await expect(service.test(saved.connection?.id ?? "")).resolves.toMatchObject({
      state: "available",
    });
    expect(server.receivedKeys).toContain("custom-SYNTH-key-1234");
  });

  it("refuses to keep a key without secure storage, and explains why", async () => {
    const server = await fakeServer("key");
    const { service } = await createService("basic");
    const started = await service.direct.start(server.url);
    expect(started.secretStorageUnavailable).toBe(true);
    const refused = await service.direct.submitSecret(started.flowId, { value: server.key });
    expect(refused).toMatchObject({ stage: "choose-method" });
    expect(refused.error).toMatch(/won't save it/);
    expect(server.receivedKeys).toEqual([]);
    expect(await exists(join(root, "connections.json"))).toBe(false);
    expect(await exists(join(root, CONNECTION_SECRETS_FILE))).toBe(false);
  });

  it("leaves nothing saved when the person cancels at the preview", async () => {
    const server = await fakeServer("key");
    const { service, flows } = await createService();
    const started = await service.direct.start(server.url);
    await service.direct.submitSecret(started.flowId, { value: server.key });
    await service.direct.cancel(started.flowId);

    expect(flows.at(-1)).toBeNull();
    expect(service.direct.snapshot()).toBeNull();
    expect(service.list()).toEqual([]);
    expect(await exists(join(root, "connections.json"))).toBe(false);
    expect(await exists(join(root, CONNECTION_SECRETS_FILE))).toBe(false);
    await expect(service.direct.confirm(started.flowId)).rejects.toThrow(/closed/);
  });

  it("updates the same record when the same address is added again", async () => {
    const server = await fakeServer("open");
    const { service } = await createService();
    const add = async (address: string) => {
      const started = await service.direct.start(address);
      await service.direct.confirm(started.flowId);
      const saved = await service.direct.confirm(started.flowId);
      return saved.connection?.id;
    };
    const first = await add(server.url);
    const second = await add(`${server.url}/`);
    expect(second).toBe(first);
    expect(service.list()).toHaveLength(1);
    // Each save starts a test read; let it finish writing before the folder is removed.
    await service.test(first ?? "");
  });

  it("falls back to the SSE transport", async () => {
    const server = await fakeServer("sse");
    const { service } = await createService();
    const started = await service.direct.start(server.url);
    expect(started.stage).toBe("confirm-open");
    const listed = await service.direct.confirm(started.flowId);
    expect(listed.flow?.preview?.items[0]?.direct?.transport).toBe("sse");
    const saved = await service.direct.confirm(started.flowId);
    expect(saved.connection?.reference).toMatchObject({ transport: "sse" });
    await expect(service.test(saved.connection?.id ?? "")).resolves.toMatchObject({
      state: "available",
    });
  });

  it("stops with a reason for a web page, a failing server and a sign-in it cannot do", async () => {
    const { service } = await createService();
    const html = await service.direct.start((await fakeServer("html")).url);
    expect(html).toMatchObject({ stage: "failed" });
    expect(html.error).toMatch(/MCP server/);
    const failing = await service.direct.start((await fakeServer("500")).url);
    expect(failing.error).toMatch(/HTTP 500/);
    const noRegistration = await service.direct.start((await fakeServer("no-registration")).url);
    expect(noRegistration).toMatchObject({
      stage: "choose-method",
      canUseKey: true,
      config: { form: "login" },
      explanation: NO_REGISTRATION_EXPLANATION,
    });
    const refused = await service.direct.start("https://user:pw@mcp.example.com/mcp");
    expect(refused).toMatchObject({ stage: "failed" });
    expect(JSON.stringify(refused)).not.toContain(":pw@");
    expect(service.list()).toEqual([]);
    expect(await exists(join(root, "connections.json"))).toBe(false);
  });

  it("marks a server whose test read fails as unavailable with the tool's reason", async () => {
    const server = await fakeServer("open");
    const { service } = await createService();
    server.failReads = true;
    const started = await service.direct.start(server.url);
    await service.direct.confirm(started.flowId);
    const saved = await service.direct.confirm(started.flowId);
    const tested = await service.test(saved.connection?.id ?? "");
    expect(tested).toMatchObject({ state: "unavailable", failure: "tool-error" });
    expect(tested.reason).toContain("offline");
  });

  it("removes a direct connection with its key and reminds to revoke it", async () => {
    const server = await fakeServer("key");
    const { service } = await createService();
    const started = await service.direct.start(server.url);
    await service.direct.submitSecret(started.flowId, { value: server.key });
    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    await service.test(id);

    await expect(service.remove(id)).resolves.toEqual({ revokeHint: REMOVE_REVOKE_HINT });
    expect(service.list()).toEqual([]);
    expect(await exists(join(root, CONNECTION_SECRETS_FILE))).toBe(false);
    // With no direct record left the file goes back to version 1.
    const stored = JSON.parse(await readFile(join(root, "connections.json"), "utf8"));
    expect(stored).toEqual({ version: 1, connections: [] });
  });

  it("reconnects with a new key on the same record", async () => {
    const server = await fakeServer("key");
    const { service } = await createService();
    const started = await service.direct.start(server.url);
    await service.direct.submitSecret(started.flowId, { value: server.key });
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";
    await service.test(id);
    server.key = "rotated-SYNTH-key-0002";
    await service.stopDirect();
    await expect(service.test(id)).resolves.toMatchObject({ state: "needs-connect" });

    const again = await service.reconnect(id);
    expect(again).toMatchObject({ stage: "choose-method", reconnectOf: id });
    await service.direct.submitSecret(again.flowId, { value: "rotated-SYNTH-key-0002" });
    const saved = await service.direct.confirm(again.flowId);
    expect(saved.connection?.id).toBe(id);
    await expect(service.test(id)).resolves.toMatchObject({ state: "available" });
    expect(service.list()).toHaveLength(1);
  });

  it("keeps the connection and its key after a restart", async () => {
    const server = await fakeServer("key");
    const first = await createService();
    const started = await first.service.direct.start(server.url);
    await first.service.direct.submitSecret(started.flowId, { value: server.key });
    const id = (await first.service.direct.confirm(started.flowId)).connection?.id ?? "";
    await first.service.test(id);
    await first.service.stopDirect();

    const second = await createService();
    expect(second.service.list()).toEqual([expect.objectContaining({ id, state: "available" })]);
    const call = await second.service.handleTool(
      toolCall("call_connection_tool", { connectionId: id, tool: "list_items" }),
    );
    expect(call.success).toBe(true);
  });
});

describe("connection store versions", () => {
  it("reads a phase 01 file and keeps writing version 1 without direct records", async () => {
    await writeFile(
      join(root, "connections.json"),
      JSON.stringify({
        version: 1,
        connections: [
          {
            id: "conn_old",
            name: "Docs",
            origin: "codex",
            reference: { kind: "origin-app-server", server: "docs" },
            tools: [{ name: "read_document", description: "Read a document" }],
            testRead: { tool: "read_document", arguments: {} },
            state: "available",
            failure: null,
            reason: null,
            createdAt: "2026-12-01T00:00:00.000Z",
            testedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      }),
    );
    const store = new ConnectionStore(root);
    await store.initialize();
    await store.setState("conn_old", { state: "unavailable", failure: "transport", reason: "x" });
    expect(JSON.parse(await readFile(join(root, "connections.json"), "utf8")).version).toBe(1);
    await store.upsertDirect({
      name: "Fake",
      reference: {
        kind: "direct",
        transport: "streamable-http",
        url: "https://mcp.example.com/mcp",
        auth: "open",
      },
      tools: [],
      testRead: null,
    });
    expect(JSON.parse(await readFile(join(root, "connections.json"), "utf8")).version).toBe(2);
    const reread = new ConnectionStore(root);
    await reread.initialize();
    expect(reread.list().map((connection) => connection.origin)).toEqual(["codex", "direct"]);
  });

  it("refuses a newer file", async () => {
    await writeFile(
      join(root, "connections.json"),
      JSON.stringify({ version: 4, connections: [] }),
    );
    await expect(new ConnectionStore(root).initialize()).rejects.toThrow(/newer version/);
  });
});

describe("guardedFetch", () => {
  it("follows a same-origin redirect and refuses one to another address", async () => {
    const target = await fakeServer("open");
    const redirects = createServer((request, response) => {
      const to = request.url === "/same" ? "/final" : `${target.origin}/mcp`;
      if (request.url === "/final") {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("ok");
        return;
      }
      response.writeHead(307, { location: to });
      response.end();
    });
    await new Promise<void>((resolve) => redirects.listen(0, "127.0.0.1", resolve));
    const { port } = redirects.address() as AddressInfo;
    try {
      const guarded = guardedFetch({ allowLocal: true });
      const same = await guarded(`http://127.0.0.1:${port}/same`);
      expect(await same.text()).toBe("ok");
      await expect(guarded(`http://127.0.0.1:${port}/other`)).rejects.toThrow(/another address/);
    } finally {
      redirects.closeAllConnections();
      await new Promise<void>((resolve) => redirects.close(() => resolve()));
    }
  });
});

describe("classifyDirectError", () => {
  it("never repeats a pending key in a reason", () => {
    const outcome = classifyDirectError(
      new Error("upstream said: bad value plain-SYNTH-value-77"),
      "mcp.example.com",
      ["plain-SYNTH-value-77"],
    );
    expect(outcome).toMatchObject({ state: "unavailable", failure: "transport" });
    expect(outcome.reason).not.toContain("plain-SYNTH-value-77");
  });
});
