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
        arguments: { id: "DOC-SYNTH-42", apiKey: "sk-TEST-0000000000000000" },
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

  it("refuses to overwrite a corrupt state file", async () => {
    await writeFile(join(root, "connections.json"), JSON.stringify({ version: 9 }));
    await expect(new ConnectionStore(root).initialize()).rejects.toThrow(/corrupt/);
  });
});
