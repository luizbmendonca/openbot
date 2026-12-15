// @vitest-environment node

import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConnectionStore } from "./connection-store";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-connections-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("ConnectionStore", () => {
  it("persists only an origin reference, keeping the id stable per origin server", async () => {
    const store = new ConnectionStore(root);
    await store.initialize();
    const first = await store.upsert({
      name: "Docs",
      server: "docs",
      tools: [{ name: "read_document", description: "Read a doc. token=TEST-in-description" }],
      testRead: {
        tool: "read_document",
        arguments: { id: "DOC-SYNTH-42" },
      },
    });
    expect(first).toMatchObject({
      id: expect.stringMatching(/^conn_/),
      origin: "codex",
      reference: { kind: "origin-app-server", server: "docs" },
      state: "testing",
      failure: null,
    });
    const again = await store.upsert({
      name: "Docs renamed",
      server: "docs",
      tools: [],
      testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
    });
    expect(again.id).toBe(first.id);
    expect(store.list()).toHaveLength(1);

    await store.setState(first.id, {
      state: "needs-origin-auth",
      failure: "authorization",
      reason: "Rejected Bearer sk-TEST-1111111111111111",
      testedAt: "2026-12-13T00:00:00.000Z",
    });

    const raw = await readFile(store.path, "utf8");
    expect(raw).not.toContain("sk-TEST");
    expect(raw).not.toContain("TEST-in-description");
    expect((await stat(store.path)).mode & 0o777).toBe(0o600);

    const reopened = new ConnectionStore(root);
    await reopened.initialize();
    expect(reopened.list()).toEqual([
      expect.objectContaining({
        id: first.id,
        name: "Docs renamed",
        state: "needs-origin-auth",
        failure: "authorization",
        reason: expect.not.stringContaining("sk-TEST"),
      }),
    ]);
  });

  it("stores test-read arguments verbatim and refuses credential-named ones", async () => {
    const store = new ConnectionStore(root);
    await store.initialize();
    const pageId = "0123456789abcdef0123456789abcdef";
    const saved = await store.upsert({
      name: "Notion",
      server: "notion",
      tools: [{ name: "get_page", description: "Read a page" }],
      testRead: {
        tool: "get_page",
        arguments: { pageId, maxTokens: 200, environment: "synthetic" },
      },
    });
    expect(saved.testRead?.arguments).toEqual({ pageId, maxTokens: 200, environment: "synthetic" });
    expect(await readFile(store.path, "utf8")).toContain(pageId);

    await expect(
      store.upsert({
        name: "Docs",
        server: "docs",
        tools: [],
        testRead: { tool: "read_document", arguments: { api_key: "sk-TEST-0000000000000000" } },
      }),
    ).rejects.toThrow(/api_key.*credential/);
    await expect(
      store.upsert({
        name: "Docs",
        server: "docs",
        tools: [],
        testRead: { tool: "read_document", arguments: { q: "Bearer TEST-synthetic-value" } },
      }),
    ).rejects.toThrow(/"q".*credential/);
    const stored = await readFile(store.path, "utf8");
    expect(stored).not.toContain("sk-TEST");
    expect(stored).not.toContain("TEST-synthetic-value");
  });

  it("marks a test interrupted by a restart as unavailable so it can be retested", async () => {
    const store = new ConnectionStore(root);
    await store.initialize();
    await store.upsert({
      name: "Docs",
      server: "docs",
      tools: [],
      testRead: { tool: "read_document", arguments: {} },
    });
    expect(store.list()[0]?.state).toBe("testing");

    const reopened = new ConnectionStore(root);
    await reopened.initialize();
    expect(reopened.list()[0]).toMatchObject({
      state: "unavailable",
      failure: "transport",
      reason: "Test was interrupted; retest.",
    });
    expect(JSON.parse(await readFile(store.path, "utf8")).connections[0].state).toBe("unavailable");
  });

  it("keeps a version 2 file with a key record at version 2 when it is rewritten", async () => {
    const record = {
      id: "conn_key",
      name: "Keyed",
      origin: "direct",
      reference: {
        kind: "direct",
        transport: "streamable-http",
        url: "https://mcp.example.test/mcp",
        auth: "key",
        header: "X-API-Key",
      },
      tools: [],
      testRead: null,
      state: "available",
      failure: null,
      reason: null,
      createdAt: "2026-12-13T00:00:00.000Z",
      testedAt: "2026-12-13T00:00:00.000Z",
    };
    await writeFile(
      join(root, "connections.json"),
      JSON.stringify({ version: 2, connections: [record] }),
    );
    const store = new ConnectionStore(root);
    await store.initialize();
    await store.setState("conn_key", {
      state: "unavailable",
      failure: "transport",
      reason: "The server did not answer.",
      testedAt: "2026-12-14T00:00:00.000Z",
    });
    const raw = JSON.parse(await readFile(store.path, "utf8"));
    expect(raw.version).toBe(2);
    expect(raw.connections[0].reference).toEqual(record.reference);
  });

  it("refuses to overwrite a corrupt state file", async () => {
    await writeFile(join(root, "connections.json"), JSON.stringify({ version: 9 }));
    await expect(new ConnectionStore(root).initialize()).rejects.toThrow(/corrupt/);
  });

  it("keeps an edited direct record by id and never lets it take another record's address", async () => {
    const store = new ConnectionStore(root);
    await store.initialize();
    const direct = (url: string) => ({
      kind: "direct" as const,
      transport: "streamable-http" as const,
      url,
      auth: "open" as const,
    });
    const a = await store.upsertDirect({
      name: "A",
      reference: direct("https://a.example.test/mcp"),
      tools: [],
      testRead: null,
    });
    const b = await store.upsertDirect({
      name: "B",
      reference: direct("https://b.example.test/mcp"),
      tools: [],
      testRead: null,
    });
    // A new address on the same id updates that record.
    const moved = await store.upsertDirect({
      id: a.id,
      name: "A",
      reference: direct("https://c.example.test/mcp"),
      tools: [],
      testRead: null,
    });
    expect(moved.id).toBe(a.id);
    expect(store.list()).toHaveLength(2);
    await expect(
      store.upsertDirect({
        id: a.id,
        name: "A",
        reference: direct("https://b.example.test/mcp/"),
        tools: [],
        testRead: null,
      }),
    ).rejects.toThrow("Another connection already uses this address.");
    expect(store.get(b.id)?.name).toBe("B");
    expect(store.get(a.id)?.reference).toMatchObject({ url: "https://c.example.test/mcp" });
  });
});
