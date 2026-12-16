// @vitest-environment node

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VaultKind } from "../../shared/email";
import type { McpConnection } from "../../shared/ipc";
import type { SecretVault } from "../secret-vault";
import type { CodexOriginBridge } from "./codex-origin";
import { ConnectionProposals } from "./connection-proposals";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import { DirectSecretStore } from "./direct-secrets";
import { KnownOriginsStore } from "./origins/known-origins";
import { OriginDefinitions } from "./origins/origin-definitions";
import { type ProgramContext, programConfigPath } from "./origins/paths";
import { ProgramOrigins } from "./origins/program-origins";
import { type FakeMcpServer, startFakeMcpServer } from "./testing/fake-mcp-server";

const FAKE_SERVER = fileURLToPath(new URL("./testing/fake-stdio-server.mjs", import.meta.url));
/** A plain environment value: passed to the command, never stored by Bastion. */
const PLAIN = "plain-level-7c1e";
const CANARY = "canary-secret-do-not-leak";

let home: string;
let userData: string;
const services: ConnectionsService[] = [];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bastion-link-home-"));
  userData = await mkdtemp(join(tmpdir(), "bastion-link-data-"));
});

afterEach(async () => {
  for (const service of services.splice(0)) await service.stopDirect();
  await rm(home, { recursive: true, force: true });
  await rm(userData, { recursive: true, force: true });
});

function context(): ProgramContext {
  return { platform: "darwin", home, env: {} };
}

function fakeVault(kind: VaultKind = "os"): SecretVault {
  return {
    kind: () => kind,
    encrypt: (plain) => Buffer.from(plain).toString("base64"),
    decrypt: (cipher) => Buffer.from(cipher, "base64").toString(),
  };
}

const paths = () => ({
  config: programConfigPath("claude-desktop", context()),
  report: join(home, "report.json"),
  pids: join(home, "pids.txt"),
});

/** Claude Desktop's file with one secret-free command (the fake stdio server). */
async function writeConfig(
  entry: Record<string, unknown> | null = {},
  others: Record<string, unknown> = {},
): Promise<void> {
  const { config, report, pids } = paths();
  const servers: Record<string, unknown> = { ...others };
  if (entry) {
    servers.fake = {
      command: process.execPath,
      args: [FAKE_SERVER, "--report", report, "--pids", pids],
      env: { LOG_LEVEL: PLAIN },
      ...entry,
    };
  }
  await mkdir(dirname(config), { recursive: true });
  await writeFile(config, JSON.stringify({ mcpServers: servers }, null, 2));
}

async function harness(
  probeOpen?: (url: string) => Promise<boolean>,
  processEnv?: NodeJS.ProcessEnv,
) {
  const bridge = {
    reset: () => undefined,
    listServers: async () => [],
    takeElicitation: () => false,
    callTool: async () => ({ content: [] }),
    declaredServerUrls: async () => new Map(),
  } as unknown as CodexOriginBridge;
  const secrets = new DirectSecretStore(userData, fakeVault(), false);
  const pool = new DirectClientPool({
    secretFor: (id) => secrets.get(id),
    requestTimeoutMs: 10_000,
    home: () => home,
    ...(processEnv ? { env: () => processEnv } : {}),
  });
  const programs = new ProgramOrigins({
    store: new KnownOriginsStore(userData),
    context: context(),
    ...(probeOpen ? { probeOpen } : {}),
  });
  const lists: McpConnection[][] = [];
  const service = new ConnectionsService(
    new ConnectionStore(userData),
    bridge,
    (connections) => lists.push(connections),
    { pool, secrets, onFlowChanged: () => undefined },
    new OriginDefinitions(programs),
  );
  await service.initialize();
  services.push(service);
  await programs.discover();
  const proposals = new ConnectionProposals({ bridge, connections: service, cwd: home, programs });
  return { service, proposals, pool, programs };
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

async function pidCount(): Promise<number> {
  const { pids } = paths();
  if (!existsSync(pids)) return 0;
  return (await readFile(pids, "utf8")).split("\n").filter(Boolean).length;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stateFile(): Promise<{ version: number; text: string }> {
  const raw = await readFile(join(userData, "connections.json"), "utf8");
  return { version: JSON.parse(raw).version, text: raw };
}

/** Links the fake entry through review, tool listing and save; returns the saved connection. */
async function link(h: Awaited<ReturnType<typeof harness>>): Promise<McpConnection> {
  const review = await h.proposals.previewOrigin("claude-desktop");
  const ready = await h.proposals.confirmCommands(review.proposalId);
  if (!ready) throw new Error("expected a preview");
  const [saved] = await h.proposals.confirm(ready.proposalId);
  await h.proposals.testsSettled();
  if (!saved) throw new Error("expected a saved connection");
  return h.service.get(saved.id) as McpConnection;
}

describe("linking a program origin's entry by reference", () => {
  it("runs nothing before the person confirms the commands", async () => {
    await writeConfig();
    const h = await harness();
    const listTools = vi.spyOn(h.pool, "listTools");
    const callTool = vi.spyOn(h.pool, "callTool");

    const review = await h.proposals.previewOrigin("claude-desktop");

    expect(review.phase).toBe("review-commands");
    expect(review.items).toEqual([]);
    expect(review.commands).toEqual([
      {
        name: "fake",
        transport: "stdio",
        command: expect.stringContaining(`LOG_LEVEL=${PLAIN} `),
        source: `~${paths().config.slice(home.length)}`,
        scope: null,
      },
    ]);
    expect(review.commands?.[0]?.command).toContain(FAKE_SERVER);
    // Saving before the review is refused, and no process was started.
    await expect(h.proposals.confirm(review.proposalId)).rejects.toThrow(/Review the commands/);
    expect(listTools).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
    expect(await pidCount()).toBe(0);

    const ready = await h.proposals.confirmCommands(review.proposalId);

    expect(listTools).toHaveBeenCalledTimes(1);
    expect(await pidCount()).toBe(1);
    expect(ready?.phase).toBe("ready");
    expect(ready?.items[0]).toMatchObject({
      name: "fake",
      originLabel: "Claude Desktop",
      testReadSource: "bastion",
      writeTools: ["delete_item"],
    });
    expect(ready?.items[0]?.testRead?.tool).toBe("list_items");
  });

  it("saves an origin-definition link that agents call, with HOME and plain values only", async () => {
    await writeConfig();
    const h = await harness();

    const linked = await link(h);

    expect(linked).toMatchObject({ origin: "program", state: "available", failure: null });
    expect(linked.reference).toEqual({
      kind: "origin-definition",
      originId: "claude-desktop",
      program: "claude-desktop",
      source: paths().config,
      server: "fake",
      transport: "stdio",
      display: expect.stringMatching(/^LOG_LEVEL= /),
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const report = JSON.parse(await readFile(paths().report, "utf8"));
    expect(report.home).toBe(home);
    expect(report.logLevel).toBe(PLAIN);
    const state = await stateFile();
    expect(state.version).toBe(4);
    // The plain value reaches the command but is never stored.
    expect(state.text).not.toContain(PLAIN);

    const result = await h.service.handleTool(
      toolCall("call_connection_tool", { connectionId: linked.id, tool: "list_items" }),
    );
    expect(result.success).toBe(true);
    expect(text(result)).toContain('"items"');
    const listed = text(await h.service.handleTool(toolCall("list_connections", {})));
    expect(listed).toContain("fake at Claude Desktop");
    // Linked entries leave the origin's offer and are counted.
    const origins = await h.proposals.listOrigins();
    const desktop = origins.origins.find((origin) => origin.originId === "claude-desktop");
    expect(desktop?.entries).toEqual([]);
    expect(desktop?.linked).toBe(1);

    // Store version: back to an older version once no origin link is left.
    await h.service.remove(linked.id);
    expect((await stateFile()).version).toBe(1);
  });

  it("blocks a changed entry until the person reviews it, then runs it again", async () => {
    await writeConfig();
    const h = await harness();
    const linked = await link(h);
    const before = await pidCount();

    await writeConfig({
      args: [FAKE_SERVER, "--report", paths().report, "--pids", paths().pids, "--schemaless"],
    });
    const blocked = await h.service.handleTool(
      toolCall("call_connection_tool", { connectionId: linked.id, tool: "list_items" }),
    );

    expect(blocked.success).toBe(false);
    expect(text(blocked)).toMatch(/changed the command or address of fake/);
    expect(h.service.get(linked.id)).toMatchObject({
      state: "unavailable",
      failure: "origin-changed",
    });
    expect(await pidCount()).toBe(before);
    expect((await stateFile()).version).toBe(4);
    const retest = await h.service.test(linked.id);
    expect(retest.failure).toBe("origin-changed");
    expect(await pidCount()).toBe(before);

    const review = await h.proposals.reviewOrigin(linked.id);
    expect(review).toMatchObject({ phase: "review-commands", reviewOf: linked.id });
    expect(review.commands?.[0]?.command).toContain("--schemaless");
    expect(await pidCount()).toBe(before);
    await expect(h.proposals.confirmCommands(review.proposalId)).resolves.toBeNull();
    const [after] = await h.proposals.testsSettled();

    expect(after).toMatchObject({ id: linked.id, state: "available", failure: null });
    expect(after?.reference).toMatchObject({ kind: "origin-definition" });
    expect(after?.reference.kind === "origin-definition" && after.reference.fingerprint).not.toBe(
      linked.reference.kind === "origin-definition" && linked.reference.fingerprint,
    );
    const call = await h.service.handleTool(
      toolCall("call_connection_tool", { connectionId: linked.id, tool: "list_items" }),
    );
    expect(call.success).toBe(true);
  });

  it("shows a changed origin when the screen reads the origins, without running anything", async () => {
    await writeConfig();
    const probe = vi.fn(async () => true);
    const h = await harness(probe);
    const linked = await link(h);
    const before = await pidCount();
    const listTools = vi.spyOn(h.pool, "listTools");
    const callTool = vi.spyOn(h.pool, "callTool");

    // Unchanged: reading the origins leaves the link as it is.
    await h.proposals.listOrigins();
    expect(h.service.get(linked.id)).toMatchObject({ state: "available", failure: null });

    await writeConfig({
      args: [FAKE_SERVER, "--report", paths().report, "--pids", paths().pids, "--schemaless"],
    });
    probe.mockClear();
    await expect(h.service.recheckOriginLinks()).resolves.toBe(1);

    expect(h.service.get(linked.id)).toMatchObject({
      state: "unavailable",
      failure: "origin-changed",
      reason: expect.stringContaining("changed the command or address of fake"),
    });
    // File only: no process, no tool call, no address probe.
    expect(listTools).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(await pidCount()).toBe(before);
    // Already marked: nothing changes again.
    await expect(h.service.recheckOriginLinks()).resolves.toBe(0);

    // The screen's read of the origins does the same check: a removed entry shows at once.
    await writeConfig(null, { other: { command: "npx", args: ["-y", "other@1.0.0"] } });
    await h.proposals.listOrigins();
    expect(h.service.get(linked.id)).toMatchObject({
      state: "unavailable",
      failure: "not-found",
      reason: "Claude Desktop no longer declares fake.",
    });
    expect(callTool).not.toHaveBeenCalled();
    expect(await pidCount()).toBe(before);
  });

  it("leaves a link alone while its origin file cannot be parsed, and undoes its own marks", async () => {
    await writeConfig();
    const h = await harness();
    const linked = await link(h);

    // The owner is mid-save: a half-written file says nothing about the entry.
    await writeFile(paths().config, '{"mcpServers": {"fake": ');
    await expect(h.service.recheckOriginLinks()).resolves.toBe(0);
    expect(h.service.get(linked.id)).toMatchObject({ state: "available", failure: null });
    // A missing file neither.
    await rm(paths().config);
    await expect(h.service.recheckOriginLinks()).resolves.toBe(0);
    expect(h.service.get(linked.id)).toMatchObject({ state: "available", failure: null });

    // A change the recheck marked comes back once the file holds the reviewed entry again.
    await writeConfig({
      args: [FAKE_SERVER, "--report", paths().report, "--pids", paths().pids, "--schemaless"],
    });
    await expect(h.service.recheckOriginLinks()).resolves.toBe(1);
    expect(h.service.get(linked.id)).toMatchObject({ failure: "origin-changed" });
    await writeConfig(null);
    await expect(h.service.recheckOriginLinks()).resolves.toBe(1);
    expect(h.service.get(linked.id)).toMatchObject({ failure: "not-found" });
    await writeConfig();
    await expect(h.service.recheckOriginLinks()).resolves.toBe(1);
    expect(h.service.get(linked.id)).toMatchObject({ state: "available", failure: null });
    await expect(h.service.recheckOriginLinks()).resolves.toBe(0);
  });

  it("does not undo a state a test read set", async () => {
    await writeConfig();
    const h = await harness();
    const linked = await link(h);
    await writeConfig({ args: [FAKE_SERVER, "--schemaless"] });
    await expect(h.service.test(linked.id)).resolves.toMatchObject({ failure: "origin-changed" });
    await writeConfig();
    await expect(h.service.recheckOriginLinks()).resolves.toBe(0);
    expect(h.service.get(linked.id)).toMatchObject({ failure: "origin-changed" });
  });

  it("leaves a link whose test started while its client closed to that test", async () => {
    await writeConfig();
    const h = await harness();
    const linked = await link(h);
    await writeConfig({ args: [FAKE_SERVER, "--schemaless"] });
    let testing: Promise<unknown> | undefined;
    const close = h.pool.close.bind(h.pool);
    vi.spyOn(h.pool, "close").mockImplementationOnce(async (id: string) => {
      testing = h.service.test(linked.id);
      await close(id);
    });
    await expect(h.service.recheckOriginLinks()).resolves.toBe(0);
    await testing;
    expect(h.service.get(linked.id)).toMatchObject({ failure: "origin-changed" });
    // The test set that state, not the recheck: it stays when the file is reviewed again.
    await writeConfig();
    await expect(h.service.recheckOriginLinks()).resolves.toBe(0);
    expect(h.service.get(linked.id)).toMatchObject({ failure: "origin-changed" });
  });

  it("makes a removed entry, or one that gained a secret, unavailable", async () => {
    await writeConfig();
    const h = await harness();
    const linked = await link(h);

    await writeConfig({ env: { LOG_LEVEL: PLAIN, API_KEY: CANARY } });
    const secret = await h.service.handleTool(
      toolCall("call_connection_tool", { connectionId: linked.id, tool: "list_items" }),
    );
    expect(secret.success).toBe(false);
    expect(text(secret)).toMatch(/now keeps a secret for fake \(API_KEY\).*link it again directly/);
    expect(text(secret)).not.toContain(CANARY);
    expect(h.service.get(linked.id)?.state).toBe("unavailable");
    await expect(h.proposals.reviewOrigin(linked.id)).rejects.toThrow(/set it up directly/);

    await writeConfig(null, { other: { command: "npx", args: ["-y", "other@1.0.0"] } });
    const removed = await h.service.test(linked.id);
    expect(removed).toMatchObject({ state: "unavailable", failure: "not-found" });
    expect(removed.reason).toBe("Claude Desktop no longer declares fake.");
    expect(JSON.stringify(h.service.list())).not.toContain(CANARY);
  });

  it("cancel stops the temporary process and saves nothing", async () => {
    await writeConfig();
    const h = await harness();
    const review = await h.proposals.previewOrigin("claude-desktop");
    await h.proposals.confirmCommands(review.proposalId);
    const pid = Number((await readFile(paths().pids, "utf8")).trim());
    expect(alive(pid)).toBe(true);

    h.proposals.cancel(review.proposalId);

    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
    expect(h.proposals.current()).toBeNull();
    expect(h.service.list()).toEqual([]);
    expect(existsSync(join(userData, "connections.json"))).toBe(false);
  });

  it("leaves out an entry changed after the review", async () => {
    await writeConfig();
    const h = await harness();
    const review = await h.proposals.previewOrigin("claude-desktop");
    await writeConfig({ args: [FAKE_SERVER, "--pids", paths().pids, "--extra"] });

    await expect(h.proposals.confirmCommands(review.proposalId)).rejects.toThrow(
      /changed it after you reviewed it/,
    );
    expect(await pidCount()).toBe(0);
    expect(h.proposals.current()).toBeNull();
  });

  it("links an address only when the probe found its server open", async () => {
    await writeConfig(null, { docs: { url: "https://docs.example.test/mcp" } });
    const closed = await harness();
    const [entry] = (await closed.programs.read("claude-desktop")).entries;
    expect(entry?.entry.action).toBe("direct");
    await expect(
      closed.proposals.previewOrigin("claude-desktop", [entry?.entry.key as string]),
    ).rejects.toThrow(/set it up directly/i);

    const open = await harness(async () => true);
    const review = await open.proposals.previewOrigin("claude-desktop");
    expect(review.commands).toEqual([
      expect.objectContaining({
        name: "docs",
        transport: "streamable-http",
        command: "https://docs.example.test/mcp",
      }),
    ]);
  });

  it("runs a project entry with a relative path in its project folder", async () => {
    const project = join(home, "work", "app");
    await mkdir(project, { recursive: true });
    await symlink(FAKE_SERVER, join(project, "server.mjs"));
    await writeFile(
      programConfigPath("claude-code", context()),
      JSON.stringify({
        projects: {
          [project]: {
            mcpServers: {
              rel: {
                command: process.execPath,
                args: ["./server.mjs", "--report", paths().report, "--pids", paths().pids],
              },
            },
          },
        },
      }),
    );
    const h = await harness();
    const review = await h.proposals.previewOrigin("claude-code");
    expect(review.commands?.[0]).toMatchObject({
      name: "rel",
      cwd: "~/work/app",
      scope: project,
    });
    const ready = await h.proposals.confirmCommands(review.proposalId);
    if (!ready) throw new Error("expected a preview");
    const [saved] = await h.proposals.confirm(ready.proposalId);
    await h.proposals.testsSettled();

    expect(h.service.get(saved?.id ?? "")).toMatchObject({ state: "available" });
    const report = JSON.parse(await readFile(paths().report, "utf8"));
    expect(report.cwd).toBe(await realpath(project));
  });

  it("lets the origin's LANG win over Bastion's own", async () => {
    await writeConfig({ env: { LOG_LEVEL: PLAIN, LANG: "pt_BR.UTF-8" } });
    const h = await harness(undefined, { LANG: "en_US.UTF-8", USER: "me" });
    await link(h);
    const report = JSON.parse(await readFile(paths().report, "utf8"));
    expect(report.lang).toBe("pt_BR.UTF-8");
  });

  it("cancel while the commands start stops them and saves nothing", async () => {
    await writeConfig();
    const h = await harness();
    const review = await h.proposals.previewOrigin("claude-desktop");

    const starting = h.proposals.confirmCommands(review.proposalId);
    h.proposals.cancel(review.proposalId);

    await expect(starting).rejects.toThrow(/no longer current/);
    expect(h.proposals.current()).toBeNull();
    await vi.waitFor(
      async () => {
        const pids = existsSync(paths().pids)
          ? (await readFile(paths().pids, "utf8")).split("\n").filter(Boolean).map(Number)
          : [];
        expect(pids.filter(alive)).toEqual([]);
      },
      { timeout: 5_000 },
    );
    expect(h.service.list()).toEqual([]);
  });

  it("a file changed between the tool listing and saving blocks the saved link", async () => {
    await writeConfig();
    const h = await harness();
    const review = await h.proposals.previewOrigin("claude-desktop");
    const ready = await h.proposals.confirmCommands(review.proposalId);
    if (!ready) throw new Error("expected a preview");
    await writeConfig({ args: [FAKE_SERVER, "--pids", paths().pids, "--changed"] });
    const before = await pidCount();

    const [saved] = await h.proposals.confirm(ready.proposalId);
    await h.proposals.testsSettled();

    expect(h.service.get(saved?.id ?? "")).toMatchObject({
      state: "unavailable",
      failure: "origin-changed",
    });
    expect(await pidCount()).toBe(before);
  });

  it("a failed or cancelled Review keeps the link blocked and can be tried again", async () => {
    await writeConfig();
    const h = await harness();
    const linked = await link(h);
    await writeConfig({
      args: [FAKE_SERVER, "--report", paths().report, "--pids", paths().pids, "--schemaless"],
    });
    expect((await h.service.test(linked.id)).failure).toBe("origin-changed");

    const cancelled = await h.proposals.reviewOrigin(linked.id);
    h.proposals.cancel(cancelled.proposalId);
    expect(h.service.get(linked.id)?.failure).toBe("origin-changed");

    const review = await h.proposals.reviewOrigin(linked.id);
    const save = vi
      .spyOn(h.service, "reviewedOrigin")
      .mockRejectedValueOnce(new Error("disk full"));
    await expect(h.proposals.confirmCommands(review.proposalId)).rejects.toThrow(/disk full/);
    expect(h.service.get(linked.id)?.failure).toBe("origin-changed");
    // Not stuck "starting": the same review saves on the next try.
    await expect(h.proposals.confirmCommands(review.proposalId)).resolves.toBeNull();
    const [after] = await h.proposals.testsSettled();
    expect(after).toMatchObject({ state: "available" });
    save.mockRestore();
  });
});

describe("a linked address that later needs sign-in", () => {
  let server: FakeMcpServer | null = null;

  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it("becomes needs sign-in at its origin, not a Bastion sign-in", async () => {
    server = await startFakeMcpServer({ mode: "open" });
    await writeConfig(null, { remote: { url: server.url } });
    const h = await harness(async () => true);
    const review = await h.proposals.previewOrigin("claude-desktop");
    const ready = await h.proposals.confirmCommands(review.proposalId);
    if (!ready) throw new Error("expected a preview");
    const [saved] = await h.proposals.confirm(ready.proposalId);
    await h.proposals.testsSettled();
    expect(h.service.get(saved?.id ?? "")?.state).toBe("available");

    server.mode = "key";
    await h.service.stopDirect();
    const after = await h.service.test(saved?.id ?? "");

    expect(after).toMatchObject({ state: "needs-origin-auth", failure: "authorization" });
    expect(after.reason).toMatch(/needs sign-in at its origin/);
  });
});
