// @vitest-environment node
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: commands under test carry literal ${NAME} references.

import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VaultKind } from "../../shared/email";
import type { DirectAddSnapshot, McpConnection } from "../../shared/ipc";
import type { SecretVault } from "../secret-vault";
import type { CodexOriginBridge } from "./codex-origin";
import {
  CommandSpecError,
  commandSearchPath,
  expandArgs,
  INLINE_SECRET_MESSAGE,
  parseCommand,
} from "./command-spec";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService, REMOVE_REVOKE_HINT } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import { COMMAND_EXPLANATION, SECRET_ADDRESS_REFUSED } from "./direct-flow";
import { probeServer } from "./direct-probe";
import { addressSecretId, CONNECTION_SECRETS_FILE, DirectSecretStore } from "./direct-secrets";
import {
  guardedFetch,
  isPrivateAddress,
  looksSecret,
  maskSecretPath,
  normalizeTarget,
} from "./direct-url";
import { type FakeMcpServer, startFakeMcpServer } from "./testing/fake-mcp-server";

const FAKE_SERVER = fileURLToPath(new URL("./testing/fake-stdio-server.mjs", import.meta.url));
const TOKEN = "stdio-SYNTHVALUE-7f3a9c";

let root: string;
const services: ConnectionsService[] = [];
const servers: FakeMcpServer[] = [];
const closers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-stdio-"));
});

afterEach(async () => {
  for (const service of services.splice(0)) await service.stopDirect();
  for (const server of servers.splice(0)) await server.close();
  for (const close of closers.splice(0)) await close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function fakeVault(kind: VaultKind = "os"): SecretVault {
  return {
    kind: () => kind,
    encrypt: (plain) => Buffer.from([...plain].reverse().join("")).toString("base64"),
    decrypt: (cipher) => [...Buffer.from(cipher, "base64").toString()].reverse().join(""),
  };
}

interface Harness {
  service: ConnectionsService;
  store: ConnectionStore;
  secrets: DirectSecretStore;
  flows: Array<DirectAddSnapshot | null>;
  lists: McpConnection[][];
}

async function createService(
  vaultKind: VaultKind = "os",
  home?: string,
  /** Awaited before each vault read of the pool, to hold a request there. */
  secretGate?: () => Promise<void>,
): Promise<Harness> {
  const flows: Array<DirectAddSnapshot | null> = [];
  const lists: McpConnection[][] = [];
  const bridge = {
    reset: () => undefined,
    listServers: async () => [],
    takeElicitation: () => false,
    callTool: async () => ({ content: [] }),
  } as unknown as CodexOriginBridge;
  const secrets = new DirectSecretStore(root, fakeVault(vaultKind), false);
  const pool = new DirectClientPool({
    secretFor: async (id) => {
      await secretGate?.();
      return secrets.get(id);
    },
    requestTimeoutMs: 10_000,
    ...(home ? { home: () => home } : {}),
  });
  const store = new ConnectionStore(root);
  const service = new ConnectionsService(store, bridge, (connections) => lists.push(connections), {
    pool,
    secrets,
    onFlowChanged: (flow) => flows.push(flow),
  });
  await service.initialize();
  services.push(service);
  return { service, store, secrets, flows, lists };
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

async function pidsIn(file: string): Promise<number[]> {
  return (await readText(file)).split("\n").filter(Boolean).map(Number);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!alive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !alive(pid);
}

/** The command that starts the fake stdio server, with FAKE_TOKEN declared. */
function fakeCommand(pids: string, extra = ""): string {
  return `FAKE_TOKEN= ${process.execPath} ${FAKE_SERVER} --pids ${pids}${extra}`;
}

async function addFakeCommand(harness: Harness, pids: string) {
  const started = await harness.service.direct.start(fakeCommand(pids));
  await harness.service.direct.submitSecret(started.flowId, { env: { FAKE_TOKEN: TOKEN } });
  const listed = await harness.service.direct.confirm(started.flowId);
  expect(listed.flow?.stage).toBe("preview");
  const saved = await harness.service.direct.confirm(started.flowId);
  const id = saved.connection?.id ?? "";
  expect(id).not.toBe("");
  return id;
}

describe("parseCommand", () => {
  it("reads npx, bunx, uvx and pipx packages and whether their version is pinned", () => {
    expect(parseCommand("npx -y @modelcontextprotocol/server-github@2025.4.8")).toMatchObject({
      command: "npx",
      runner: "npx",
      args: ["-y", "@modelcontextprotocol/server-github@2025.4.8"],
      package: { name: "@modelcontextprotocol/server-github", version: "2025.4.8" },
      pinned: true,
      envNames: [],
    });
    expect(parseCommand("npx -y @modelcontextprotocol/server-github")).toMatchObject({
      package: { name: "@modelcontextprotocol/server-github", version: null },
      pinned: false,
    });
    expect(parseCommand("npx mcp-server@latest --stdio")).toMatchObject({
      package: { name: "mcp-server", version: "latest" },
      pinned: false,
    });
    expect(parseCommand("npx -p @scope/tools@1.2.3 tools-mcp")).toMatchObject({
      package: { name: "@scope/tools", version: "1.2.3" },
      pinned: true,
    });
    expect(parseCommand("bunx some-mcp@0.3.1")).toMatchObject({
      runner: "bunx",
      package: { name: "some-mcp", version: "0.3.1" },
      pinned: true,
    });
    expect(parseCommand("bunx some-mcp@^0.3.1")).toMatchObject({ pinned: false });
    expect(parseCommand("uvx mcp-server-fetch==2025.1.17")).toMatchObject({
      runner: "uvx",
      package: { name: "mcp-server-fetch", version: "2025.1.17" },
      pinned: true,
    });
    expect(parseCommand("uvx mcp-server-time@0.6.2 --local-timezone UTC")).toMatchObject({
      package: { name: "mcp-server-time", version: "0.6.2" },
      pinned: true,
    });
    expect(parseCommand("uvx mcp-server-fetch")).toMatchObject({
      package: { name: "mcp-server-fetch", version: null },
      pinned: false,
    });
    expect(parseCommand("uvx --from 'mcp-tools>=1.0' mcp-tools-server")).toMatchObject({
      package: { name: "mcp-tools", version: ">=1.0" },
      pinned: false,
    });
    expect(parseCommand("uvx --python 3.12 --from mcp-tools==1.4.0 serve")).toMatchObject({
      package: { name: "mcp-tools", version: "1.4.0" },
      pinned: true,
    });
    expect(parseCommand("pipx run mcp-server-git==0.6.2")).toMatchObject({
      runner: "pipx",
      package: { name: "mcp-server-git", version: "0.6.2" },
      pinned: true,
    });
    expect(parseCommand("pipx run --spec mcp-git mcp-server-git")).toMatchObject({
      package: { name: "mcp-git", version: null },
      pinned: false,
    });
    expect(parseCommand("node /opt/servers/my server.js")).toMatchObject({
      runner: null,
      package: null,
      pinned: true,
    });
  });

  it("declares environment names and shows the canonical command line", () => {
    const spec = parseCommand(
      `GITHUB_TOKEN= OTHER=$OTHER npx -y "@modelcontextprotocol/server-filesystem@1.0.0" "/Users/me/My Docs"`,
    );
    expect(spec.envNames).toEqual(["GITHUB_TOKEN", "OTHER"]);
    expect(spec.args).toEqual([
      "-y",
      "@modelcontextprotocol/server-filesystem@1.0.0",
      "/Users/me/My Docs",
    ]);
    expect(spec.commandLine).toBe(
      "npx -y @modelcontextprotocol/server-filesystem@1.0.0 '/Users/me/My Docs'",
    );
  });

  it("refuses a secret value written in the command, and shows it back masked", () => {
    const secrets = [
      "GITHUB_TOKEN=ghp_SYNTHabcdefghijklmnop1234 npx -y @modelcontextprotocol/server-github",
      "npx some-mcp --token plainSYNTHvalue",
      "npx some-mcp --api-key=plainSYNTHvalue",
      "docker run -i -e API_KEY=plainSYNTHvalue mcp/server",
      "npx some-mcp sk-SYNTHabcdefghijklmnopqrstu",
      "npx mcp-remote https://mcp.zapier.com/api/mcp/s/sk_live_SYNTH1234567890abcdef/mcp",
      "npx mcp-remote https://mcp.example.com/mcp --header Authorization: Bearer plainSYNTHvalue",
    ];
    for (const command of secrets) {
      let caught: unknown;
      try {
        parseCommand(command);
      } catch (error) {
        caught = error;
      }
      expect(caught, command).toBeInstanceOf(CommandSpecError);
      expect((caught as CommandSpecError).message).toBe(INLINE_SECRET_MESSAGE);
      expect((caught as CommandSpecError).display).not.toMatch(/SYNTH/);
    }
    // Placeholders and file paths are not secrets.
    expect(parseCommand("SOME_TOKEN= npx some-mcp --token $SOME_TOKEN").args).toContain(
      "$SOME_TOKEN",
    );
    expect(parseCommand("npx some-mcp --token-file=/home/me/.token").args).toHaveLength(2);
  });

  it("takes $NAME references to declared variables and refuses undeclared ones", () => {
    const spec = parseCommand(
      'AUTH_HEADER= npx -y mcp-remote@0.1.29 https://mcp.example.com/sse --header "Authorization:${AUTH_HEADER}"',
    );
    expect(spec.envNames).toEqual(["AUTH_HEADER"]);
    expect(spec.args.at(-1)).toBe("Authorization:${AUTH_HEADER}");
    expect(
      parseCommand(
        'TOKEN= npx -y mcp-remote@0.1.29 https://mcp.example.com/mcp --header "Authorization: Bearer $TOKEN"',
      ).args.at(-1),
    ).toBe("Authorization: Bearer $TOKEN");
    expect(() =>
      parseCommand('npx -y mcp-remote@0.1.29 https://x.example.com --header "A:${AUTH_HEADER}"'),
    ).toThrow(/\$AUTH_HEADER, which is not declared\. Add AUTH_HEADER= before the program/);
    expect(() => parseCommand("X= $X --stdio")).toThrow(/cannot come from a variable/);
    // A reference does not hide a real key written next to it.
    expect(() =>
      parseCommand(
        'TOKEN= npx srv@1.0.0 --header "Authorization: Bearer ghp_SYNTHabcdefghijklmnop1234${TOKEN}"',
      ),
    ).toThrow(INLINE_SECRET_MESSAGE);
    expect(
      expandArgs(["--h", "A:${T}", "$T$U", "$OTHER", "~/x", "~", "a~/b"], { T: "v", U: "w" }, "/h"),
    ).toEqual(["--h", "A:v", "vw", "$OTHER", join("/h", "x"), "/h", "a~/b"]);
  });

  it("flags a docker image without a version tag as not pinned", () => {
    expect(parseCommand("docker run -i --rm mcp/fetch")).toMatchObject({
      runner: null,
      pinned: false,
    });
    expect(
      parseCommand(
        "GITHUB_TOKEN= docker run -i --rm -e GITHUB_TOKEN ghcr.io/github/github-mcp-server:latest",
      ),
    ).toMatchObject({ pinned: false });
    expect(
      parseCommand("docker run -it --name srv -v /data:/data localhost:5000/srv"),
    ).toMatchObject({
      pinned: false,
    });
    expect(parseCommand("docker run -i --rm ghcr.io/github/github-mcp-server:0.4.0")).toMatchObject(
      { pinned: true },
    );
    expect(parseCommand(`podman run -i mcp/fetch@sha256:${"a".repeat(64)}`)).toMatchObject({
      pinned: true,
    });
    expect(parseCommand("docker ps")).toMatchObject({ pinned: true });
  });

  it("refuses shell syntax and variables Bastion sets itself", () => {
    expect(() => parseCommand("npx some-mcp | tee log")).toThrow(/without a shell/);
    expect(() => parseCommand("npx some-mcp && rm -rf /")).toThrow(/without a shell/);
    expect(() => parseCommand("PATH= npx some-mcp")).toThrow(/sets PATH itself/);
    expect(() => parseCommand('npx "unclosed')).toThrow(/quote/);
  });

  it("adds the usual install folders to the PATH a packaged app starts with", async () => {
    const home = await mkdtemp(join(tmpdir(), "bastion-home-"));
    closers.push(() => rm(home, { recursive: true, force: true }));
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(home, ".bun", "bin"), { recursive: true });
    await mkdir(join(home, ".nvm", "versions", "node", "v20.1.0", "bin"), { recursive: true });
    await mkdir(join(home, ".nvm", "versions", "node", "v22.3.0", "bin"), { recursive: true });
    const path = commandSearchPath("/usr/bin:/bin", home, "darwin").split(":");
    expect(path.slice(0, 2)).toEqual(["/usr/bin", "/bin"]);
    expect(path).toContain(join(home, ".bun", "bin"));
    expect(path).toContain(join(home, ".nvm", "versions", "node", "v22.3.0", "bin"));
    expect(path).not.toContain(join(home, ".nvm", "versions", "node", "v20.1.0", "bin"));
    expect(path).not.toContain(join(home, ".cargo", "bin"));
  });
});

describe("local command connections", () => {
  it("shows the command first, runs it only after confirmation and keeps the value secret", async () => {
    const harness = await createService();
    const { service, flows, lists } = harness;
    const pids = join(root, "pids");

    const started = await service.direct.start(fakeCommand(pids));
    expect(started).toMatchObject({
      stage: "confirm-command",
      kind: "command",
      explanation: COMMAND_EXPLANATION,
      secretStorageUnavailable: false,
      command: {
        command: process.execPath,
        args: [FAKE_SERVER, "--pids", pids],
        runner: null,
        package: null,
        pinned: true,
        envNames: ["FAKE_TOKEN"],
      },
    });
    expect(started.target).toBe(started.command?.commandLine);

    const refused = await service.direct.submitSecret(started.flowId, { env: { OTHER: "x" } });
    expect(refused.error).toMatch(/does not declare OTHER/);
    const missing = await service.direct.confirm(started.flowId);
    expect(missing.flow?.error).toMatch(/FAKE_TOKEN/);

    await service.direct.submitSecret(started.flowId, { env: { FAKE_TOKEN: TOKEN } });
    // Nothing ran before the person confirmed the command.
    expect(await pidsIn(pids)).toEqual([]);

    const listed = await service.direct.confirm(started.flowId);
    expect(await pidsIn(pids)).toHaveLength(1);
    const item = listed.flow?.preview?.items[0];
    expect(item).toMatchObject({
      name: "fake-stdio",
      direct: {
        auth: "command",
        transport: "stdio",
        address: started.command?.commandLine,
        envNames: ["FAKE_TOKEN"],
        pinned: true,
      },
      writeTools: ["delete_item"],
    });
    const preview = (await pidsIn(pids))[0] as number;

    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(saved.connection?.reference).toEqual({
      kind: "direct",
      transport: "stdio",
      command: process.execPath,
      args: [FAKE_SERVER, "--pids", pids],
      package: null,
      envNames: ["FAKE_TOKEN"],
    });
    // The flow's own process stops once the connection is saved.
    expect(await waitDead(preview)).toBe(true);
    await expect(service.test(id)).resolves.toMatchObject({ state: "available" });

    const status = await service.handleTool(
      toolCall("call_connection_tool", { connectionId: id, tool: "env_status" }),
    );
    expect(text(status)).toBe("FAKE_TOKEN is set");

    const outputs = [
      await readText(join(root, "connections.json")),
      await readText(join(root, CONNECTION_SECRETS_FILE)),
      JSON.stringify(flows),
      JSON.stringify(lists),
      JSON.stringify(service.list()),
      text(await service.handleTool(toolCall("list_connections", {}))),
    ];
    for (const output of outputs) expect(output).not.toContain(TOKEN);
    await expect(harness.secrets.get(id)).resolves.toEqual({
      kind: "env",
      values: { FAKE_TOKEN: TOKEN },
    });
  });

  it("fills declared $NAME references and ~/ in at run time, from the home folder", async () => {
    // macOS: tmpdir is behind the /var -> /private/var link, and the child reports its real cwd.
    const home = await realpath(await mkdtemp(join(tmpdir(), "bastion-home-")));
    closers.push(() => rm(home, { recursive: true, force: true }));
    const harness = await createService("os", home);
    const typed = `FAKE_TOKEN= ${process.execPath} ${FAKE_SERVER} --pids ~/pids --report ~/report.json --header "Authorization:\${FAKE_TOKEN}"`;
    const started = await harness.service.direct.start(typed);
    expect(started.command?.args).toEqual([
      FAKE_SERVER,
      "--pids",
      "~/pids",
      "--report",
      "~/report.json",
      "--header",
      "Authorization:${FAKE_TOKEN}",
    ]);
    await harness.service.direct.submitSecret(started.flowId, { env: { FAKE_TOKEN: TOKEN } });
    const listed = await harness.service.direct.confirm(started.flowId);
    expect(listed.flow?.stage).toBe("preview");
    const report = JSON.parse(await readText(join(home, "report.json")));
    expect(report.cwd).toBe(home);
    expect(report.args).toEqual([
      "--pids",
      join(home, "pids"),
      "--report",
      join(home, "report.json"),
      "--header",
      `Authorization:${TOKEN}`,
    ]);
    const saved = await harness.service.direct.confirm(started.flowId);
    expect(saved.connection?.reference).toMatchObject({
      args: [
        FAKE_SERVER,
        "--pids",
        "~/pids",
        "--report",
        "~/report.json",
        "--header",
        "Authorization:${FAKE_TOKEN}",
      ],
    });
    for (const output of [
      await readText(join(root, "connections.json")),
      JSON.stringify(harness.flows),
      JSON.stringify(harness.service.list()),
    ]) {
      expect(output).not.toContain(TOKEN);
    }
  });

  it("kills the process on remove and forgets the values", async () => {
    const harness = await createService();
    const pids = join(root, "pids");
    const id = await addFakeCommand(harness, pids);
    await harness.service.test(id);
    const running = (await pidsIn(pids)).at(-1) as number;
    expect(alive(running)).toBe(true);

    await expect(harness.service.remove(id)).resolves.toEqual({ revokeHint: REMOVE_REVOKE_HINT });
    expect(await waitDead(running)).toBe(true);
    await expect(harness.secrets.get(id)).resolves.toBeNull();
    expect(harness.service.list()).toEqual([]);
  });

  it("kills the flow's process when the person cancels at the preview", async () => {
    const { service } = await createService();
    const pids = join(root, "pids");
    const started = await service.direct.start(fakeCommand(pids));
    await service.direct.submitSecret(started.flowId, { env: { FAKE_TOKEN: TOKEN } });
    await service.direct.confirm(started.flowId);
    const running = (await pidsIn(pids))[0] as number;
    expect(alive(running)).toBe(true);
    await service.direct.cancel(started.flowId);
    expect(await waitDead(running)).toBe(true);
    expect(await exists(join(root, CONNECTION_SECRETS_FILE))).toBe(false);
    expect(await exists(join(root, "connections.json"))).toBe(false);
  });

  it("lists tools whose input schema lacks a type, as real servers send them", async () => {
    const harness = await createService();
    const started = await harness.service.direct.start(
      `${process.execPath} ${FAKE_SERVER} --schemaless`,
    );
    const listed = await harness.service.direct.confirm(started.flowId);
    expect(listed.flow?.stage).toBe("preview");
    expect(JSON.stringify(listed.flow?.preview)).toContain("list_items");
    await harness.service.direct.cancel(started.flowId);
  });

  it("does not start the command after a restart until it is used", async () => {
    const first = await createService();
    const pids = join(root, "pids");
    const id = await addFakeCommand(first, pids);
    await first.service.test(id);
    await first.service.stopDirect();
    const before = await pidsIn(pids);
    for (const pid of before) expect(await waitDead(pid)).toBe(true);

    const second = await createService();
    expect(second.service.list()).toEqual([expect.objectContaining({ id, state: "available" })]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await pidsIn(pids)).toEqual(before);

    const call = await second.service.handleTool(
      toolCall("call_connection_tool", { connectionId: id, tool: "env_status" }),
    );
    expect(text(call)).toBe("FAKE_TOKEN is set");
    expect(await pidsIn(pids)).toHaveLength(before.length + 1);
  });

  it("an agent call waiting when the app closes never starts the command or writes", async () => {
    let entered = 0;
    let gate: Promise<void> = Promise.resolve();
    const harness = await createService("os", undefined, () => {
      entered += 1;
      return gate;
    });
    const pids = join(root, "pids");
    const id = await addFakeCommand(harness, pids);
    await harness.service.test(id);
    await harness.service.stopDirect();
    const before = await pidsIn(pids);
    for (const pid of before) expect(await waitDead(pid)).toBe(true);
    const saved = await readText(join(root, "connections.json"));
    expect(harness.service.list()).toEqual([expect.objectContaining({ id, state: "available" })]);

    let release: () => void = () => undefined;
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const enteredBefore = entered;
    const call = harness.service.handleTool(
      toolCall("call_connection_tool", { connectionId: id, tool: "env_status" }),
    );
    for (let attempt = 0; attempt < 100 && entered === enteredBefore; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(entered).toBe(enteredBefore + 1);
    await harness.service.stop(50);
    const listsAfterStop = harness.lists.length;
    release();
    const result = await call;
    expect(result.success).toBe(false);
    expect(text(result)).toMatch(/Bastion is closing/);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await pidsIn(pids)).toEqual(before);
    expect(await readText(join(root, "connections.json"))).toBe(saved);
    expect(harness.lists).toHaveLength(listsAfterStop);
    expect(harness.service.list()).toEqual([expect.objectContaining({ id, state: "available" })]);

    // A call that arrives after stop is refused at once.
    const late = await harness.service.handleTool(
      toolCall("call_connection_tool", { connectionId: id, tool: "env_status" }),
    );
    expect(late.success).toBe(false);
    expect(text(late)).toMatch(/Bastion is closing/);
    expect(await pidsIn(pids)).toEqual(before);

    // Starting again in place reopens the pool.
    await harness.service.initialize();
    const again = await harness.service.handleTool(
      toolCall("call_connection_tool", { connectionId: id, tool: "env_status" }),
    );
    expect(text(again)).toBe("FAKE_TOKEN is set");
    expect(await pidsIn(pids)).toHaveLength(before.length + 1);
  });

  it("explains a command that is not installed, and one that stops before answering", async () => {
    const { service } = await createService();
    const missing = await service.direct.start("/nonexistent/bin/mcp-SYNTH-server --stdio");
    expect(missing.stage).toBe("confirm-command");
    const failed = await service.direct.confirm(missing.flowId);
    expect(failed.flow).toMatchObject({ stage: "confirm-command" });
    expect(failed.flow?.error).toMatch(/could not find/);

    const pids = join(root, "pids");
    const early = await service.direct.start(fakeCommand(pids, " --exit-early"));
    await service.direct.submitSecret(early.flowId, { env: { FAKE_TOKEN: TOKEN } });
    const stopped = await service.direct.confirm(early.flowId);
    expect(stopped.flow?.stage).toBe("confirm-command");
    expect(stopped.flow?.error).toMatch(/stopped before it answered/);
    expect(stopped.flow?.error).toMatch(/fatal: could not start with token/);
    expect(stopped.flow?.error).not.toContain(TOKEN);
    expect(service.list()).toEqual([]);
  });

  it("marks a saved command that can no longer start as unavailable, with a redacted reason", async () => {
    const harness = await createService();
    const pids = join(root, "pids");
    const id = await addFakeCommand(harness, pids);
    await harness.service.test(id);
    await harness.service.stopDirect();
    // The script is replaced by one that exits at once (same command line, new behaviour).
    const connection = harness.store.get(id) as McpConnection;
    const reference = connection.reference;
    if (reference.kind !== "direct" || reference.transport !== "stdio") throw new Error("stdio");
    await harness.store.upsertDirect({
      id,
      name: connection.name,
      reference: { ...reference, args: [...reference.args, "--exit-early"] },
      tools: connection.tools,
      testRead: connection.testRead,
    });
    const tested = await harness.service.test(id);
    expect(tested).toMatchObject({ state: "unavailable", failure: "transport" });
    expect(tested.reason).toMatch(/stopped before it answered/);
    expect(JSON.stringify(tested)).not.toContain(TOKEN);
    expect(await readText(join(root, "connections.json"))).not.toContain(TOKEN);
  });

  it("refuses a command with a secret in it and an unpinned package is flagged", async () => {
    const { service } = await createService();
    const refused = await service.direct.start(
      "GITHUB_TOKEN=ghp_SYNTHabcdefghijklmnop1234 npx -y @modelcontextprotocol/server-github",
    );
    expect(refused).toMatchObject({ stage: "failed", error: INLINE_SECRET_MESSAGE });
    expect(JSON.stringify(refused)).not.toContain("SYNTH");

    const unpinned = await service.direct.start("npx -y @modelcontextprotocol/server-github");
    expect(unpinned.command).toMatchObject({
      runner: "npx",
      package: { name: "@modelcontextprotocol/server-github", version: null },
      pinned: false,
    });
    expect(service.list()).toEqual([]);
  });

  it("says when environment values cannot be stored securely", async () => {
    const { service } = await createService("basic");
    const started = await service.direct.start(fakeCommand(join(root, "pids")));
    expect(started.secretStorageUnavailable).toBe(true);
    const refused = await service.direct.submitSecret(started.flowId, {
      env: { FAKE_TOKEN: TOKEN },
    });
    expect(refused.error).toMatch(/won't save it/);
    expect(await pidsIn(join(root, "pids"))).toEqual([]);
  });
});

describe("addresses with a secret in their path", () => {
  const secretPath = "/api/mcp/s/sk_live_SYNTH1234567890abcdef/mcp";

  it("detects secret-looking path segments and masks them", () => {
    expect(
      maskSecretPath("https://mcp.zapier.com/api/mcp/s/sk_live_abcdef123456/mcp").display,
    ).toBe("https://mcp.zapier.com/api/mcp/s/••••/mcp");
    expect(looksSecret("a8Fk29XqL0pZ7mWc3Rt5Yv1BnE6")).toBe(true);
    expect(looksSecret("ghp_abcdefghijklmnop1234")).toBe(true);
    for (const plain of ["api", "mcp", "v1", "server-github", "2025-06-18", "sse"]) {
      expect(looksSecret(plain)).toBe(false);
    }
    expect(normalizeTarget("https://mcp.example.com/v1/mcp")).toMatchObject({
      display: "https://mcp.example.com/v1/mcp",
      secrets: [],
    });
  });

  it("keeps the full address only in the vault", async () => {
    const server = await startFakeMcpServer({ mode: "open", path: secretPath });
    servers.push(server);
    const harness = await createService();
    const { service, flows, lists } = harness;

    const started = await service.direct.start(server.url);
    expect(started.stage).toBe("confirm-open");
    expect(started.target).toBe(`${server.origin}/api/mcp/s/••••/mcp`);
    const listed = await service.direct.confirm(started.flowId);
    expect(listed.flow?.preview?.items[0]?.direct?.address).toBe(started.target);
    const saved = await service.direct.confirm(started.flowId);
    const id = saved.connection?.id ?? "";
    expect(saved.connection?.reference).toMatchObject({
      url: started.target,
      secretAddress: expect.any(String),
    });
    await expect(service.test(id)).resolves.toMatchObject({ state: "available" });
    await expect(harness.secrets.get(addressSecretId(id))).resolves.toEqual({
      kind: "url",
      url: server.url,
    });

    const reconnect = await service.reconnect(id);
    expect(reconnect).toMatchObject({ stage: "confirm-open", target: started.target });
    await service.direct.cancel(reconnect.flowId);

    const outputs = [
      await readText(join(root, "connections.json")),
      await readText(join(root, CONNECTION_SECRETS_FILE)),
      JSON.stringify(flows),
      JSON.stringify(lists),
      text(await service.handleTool(toolCall("list_connections", {}))),
    ];
    for (const output of outputs) expect(output).not.toContain("sk_live_SYNTH");

    // Adding the same address again updates the same record.
    const again = await service.direct.start(`${server.url}/`);
    await service.direct.confirm(again.flowId);
    expect((await service.direct.confirm(again.flowId)).connection?.id).toBe(id);

    await expect(service.remove(id)).resolves.toEqual({ revokeHint: REMOVE_REVOKE_HINT });
    expect(await exists(join(root, CONNECTION_SECRETS_FILE))).toBe(false);
  });

  it("refuses an address with a secret when there is no secure storage", async () => {
    const { service } = await createService("basic");
    const refused = await service.direct.start(
      "https://mcp.zapier.com/api/mcp/s/sk_live_SYNTH1234567890abcdef/mcp",
    );
    expect(refused).toMatchObject({ stage: "failed", error: SECRET_ADDRESS_REFUSED });
    expect(JSON.stringify(refused)).not.toContain("sk_live_SYNTH");
  });
});

describe("private and local addresses", () => {
  it("recognises IPv4-mapped, unspecified, unique-local and link-local IPv6", () => {
    for (const host of [
      "[::ffff:127.0.0.1]",
      "::ffff:7f00:1",
      "::ffff:10.0.0.1",
      "::ffff:c0a8:101",
      "::",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "febf::1",
      "10.1.2.3",
      "192.168.0.10",
    ]) {
      expect(isPrivateAddress(host), host).toBe(true);
    }
    for (const host of ["::ffff:8.8.8.8", "2001:db8::1", "fec0::1", "8.8.8.8", "example.com"]) {
      expect(isPrivateAddress(host), host).toBe(false);
    }
    const mapped = new URL("http://[::ffff:127.0.0.1]/").hostname;
    expect(isPrivateAddress(mapped)).toBe(true);
  });

  it("treats a typed https address on the local network as local", () => {
    expect(normalizeTarget("https://192.168.1.20/mcp")).toMatchObject({ local: true });
    expect(normalizeTarget("https://nas.local/mcp")).toMatchObject({ local: true });
    expect(normalizeTarget("https://[fd00::5]/mcp")).toMatchObject({ local: true });
    expect(normalizeTarget("https://mcp.example.com/mcp")).toMatchObject({ local: false });
    expect(normalizeTarget("http://192.168.1.20/mcp")).toMatchObject({
      local: true,
      insecure: true,
    });
  });
});

describe("saving and removing safely", () => {
  it("does not save once cancel returns, even when cancel arrives while saving", async () => {
    const server = await startFakeMcpServer({ mode: "key" });
    servers.push(server);
    const harness = await createService();
    const { service, store } = harness;
    const started = await service.direct.start(server.url);
    await service.direct.submitSecret(started.flowId, { value: server.key });

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = store.upsertDirect.bind(store);
    vi.spyOn(store, "upsertDirect").mockImplementation(async (input) => {
      await gate;
      return original(input);
    });
    const saving = service.direct.confirm(started.flowId);
    await vi.waitFor(() => expect(service.direct.snapshot()?.stage).toBe("saving"));
    const cancelling = service.direct.cancel(started.flowId);
    release();
    await cancelling;
    await expect(saving).resolves.toMatchObject({ connection: null });
    expect(service.list()).toEqual([]);
    expect(await exists(join(root, CONNECTION_SECRETS_FILE))).toBe(false);
  });

  it("keeps the previous key when saving a new one fails", async () => {
    const server = await startFakeMcpServer({ mode: "key" });
    servers.push(server);
    const harness = await createService();
    const { service, store, secrets } = harness;
    const started = await service.direct.start(server.url);
    await service.direct.submitSecret(started.flowId, { value: server.key });
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";
    const before = await secrets.get(id);

    server.key = "rotated-SYNTH-key-0002";
    const again = await service.reconnect(id);
    await service.direct.submitSecret(again.flowId, { value: server.key });
    vi.spyOn(store, "upsertDirect").mockRejectedValueOnce(new Error("disk full"));
    const failed = await service.direct.confirm(again.flowId);
    expect(failed).toMatchObject({
      connection: null,
      flow: { stage: "preview", error: "disk full" },
    });
    await expect(secrets.get(id)).resolves.toEqual(before);
  });

  it("deletes the access even when the record cannot be removed", async () => {
    const server = await startFakeMcpServer({ mode: "key" });
    servers.push(server);
    const harness = await createService();
    const { service, store, secrets } = harness;
    const started = await service.direct.start(server.url);
    await service.direct.submitSecret(started.flowId, { value: server.key });
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";
    vi.spyOn(store, "remove").mockRejectedValueOnce(new Error("disk full"));
    await expect(service.remove(id)).rejects.toThrow(/disk full/);
    await expect(secrets.get(id)).resolves.toBeNull();
    await expect(service.remove(id)).resolves.toEqual({ revokeHint: REMOVE_REVOKE_HINT });
  });
});

describe("probe sign-in discovery", () => {
  async function serve(
    handler: (request: IncomingMessage, response: ServerResponse, origin: string) => void,
  ): Promise<string> {
    const server = createServer((request, response) => handler(request, response, origin));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    closers.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    return origin;
  }

  async function closedOrigin(): Promise<string> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return origin;
  }

  function probe(url: string) {
    return probeServer(url, {
      fetch: guardedFetch({ allowLocal: true }),
      local: true,
      label: "fake",
    });
  }

  it("reports an unreachable sign-in server as a network failure", async () => {
    const issuer = await closedOrigin();
    const origin = await serve((request, response, self) => {
      if (request.url?.startsWith("/.well-known/oauth-protected-resource")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ resource: `${self}/mcp`, authorization_servers: [issuer] }));
        return;
      }
      response.writeHead(401, {
        "www-authenticate": `Bearer resource_metadata="${self}/.well-known/oauth-protected-resource/mcp"`,
      });
      response.end();
    });
    const result = await probe(`${origin}/mcp`);
    expect(result).toMatchObject({ kind: "failed", failure: "transport" });
    expect(JSON.stringify(result)).toMatch(/sign-in server/);
  });

  it("refuses sign-in metadata for another resource", async () => {
    const origin = await serve((request, response, self) => {
      if (request.url?.startsWith("/.well-known/oauth-protected-resource")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            resource: "https://elsewhere.example.com/mcp",
            authorization_servers: [self],
          }),
        );
        return;
      }
      response.writeHead(401);
      response.end();
    });
    await expect(probe(`${origin}/mcp`)).resolves.toMatchObject({
      kind: "failed",
      failure: "incompatible",
    });
  });
});
