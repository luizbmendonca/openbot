// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_CONTEXT_STATE_VERSION, AgentContextStore } from "./agent-context-store";

let root: string;
let statePath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-context-store-"));
  statePath = join(root, "agent-context.json");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function open(): Promise<AgentContextStore> {
  const store = new AgentContextStore(root);
  await store.load();
  return store;
}

describe("AgentContextStore notes", () => {
  it("keeps trimmed notes, their edits and an emptied owner across a restart", async () => {
    const store = await open();
    expect(store.owner("lia")).toBeUndefined();
    const first = await store.addNote("lia", { title: " Clientes ", text: " A Acme.\nSempre. " });
    const second = await store.addNote("lia", { title: "", text: "Sem título" });
    expect(first).toMatchObject({ title: "Clientes", text: "A Acme.\nSempre." });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await store.updateNote("lia", first.id, { title: "Clientes", text: "A Beta." });
    await store.updateNote("lia", second.id, { title: " ", text: "Sem título " });

    const again = await open();
    const [edited, same] = again.owner("lia")?.notes ?? [];
    expect(edited).toMatchObject({ id: first.id, text: "A Beta.", createdAt: first.createdAt });
    expect(edited?.updatedAt).not.toBe(first.createdAt);
    // Saved with the same words: nothing changed.
    expect(same).toEqual(second);
    expect((await stat(statePath)).mode & 0o777).toBe(0o600);
    expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    await again.remove("lia", first.id);
    await again.remove("lia", second.id);
    await expect(again.remove("lia", second.id)).rejects.toThrow("already removed");
    await expect(again.updateNote("lia", second.id, { title: "", text: "x" })).rejects.toThrow(
      "already removed",
    );
    expect((await open()).owner("lia")).toEqual({ notes: [], files: [] });
    await again.forget("lia");
    expect((await open()).owner("lia")).toBeUndefined();
  });

  it("refuses what passes a limit, says which, and changes nothing", async () => {
    const store = await open();
    const add = (title: string, text: string) => store.addNote("lia", { title, text });
    await expect(add("Título", "  \n ")).rejects.toThrow("Write the note first.");
    await expect(add("t".repeat(81), "x")).rejects.toThrow(
      "The title has 81 characters; it can have at most 80.",
    );
    await expect(add("", "x".repeat(2_001))).rejects.toThrow(
      "The note has 2,001 characters; it can have at most 2,000.",
    );
    for (let index = 0; index < 3; index += 1) await add("", "x".repeat(2_000));
    const last = await add("ab", "x".repeat(1_998));
    await expect(add("", "y")).rejects.toThrow(
      "all notes would have 8,001 characters; together they can have at most 8,000.",
    );
    await expect(
      store.updateNote("lia", last.id, { title: "abc", text: "x".repeat(1_998) }),
    ).rejects.toThrow("8,001 characters");
    expect(store.owner("lia")?.notes).toHaveLength(4);
    expect(store.owner("lia")?.notes.at(-1)).toEqual(last);
  });

  it("holds the count when many notes arrive at once", async () => {
    const store = await open();
    const results = await Promise.allSettled(
      Array.from({ length: 25 }, (_, index) =>
        store.addNote("lia", { title: "", text: `n${index}` }),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(20);
    expect(results.at(-1)).toMatchObject({
      reason: { message: "There are already 20 notes, the most allowed. Remove one first." },
    });
  });

  it("forgets an owner whose first note is still being written", async () => {
    const store = await open();
    const adding = store.addNote("lia", { title: "", text: "late" });
    await store.forget("lia");
    await adding;
    expect(store.owner("lia")).toBeUndefined();
    expect((await open()).owner("lia")).toBeUndefined();
  });

  it("changes nothing in memory when the write fails", async () => {
    const store = await open();
    await store.addNote("lia", { title: "", text: "kept" });
    await rm(statePath);
    // A folder in its place: the rename onto it fails.
    await mkdir(join(statePath, "x"), { recursive: true });
    await expect(store.addNote("lia", { title: "", text: "lost" })).rejects.toThrow();
    expect(store.owner("lia")?.notes.map((note) => note.text)).toEqual(["kept"]);
    await rm(statePath, { recursive: true });
    await store.addNote("lia", { title: "", text: "next" });
    expect((await open()).owner("lia")?.notes.map((note) => note.text)).toEqual(["kept", "next"]);
  });

  it("neither reads nor overwrites a corrupt file or a newer version's", async () => {
    for (const [content, message] of [
      ["{ not json", "unreadable"],
      [JSON.stringify({ version: AGENT_CONTEXT_STATE_VERSION, owners: { "../x": {} } }), "unread"],
      [JSON.stringify({ version: AGENT_CONTEXT_STATE_VERSION + 1 }), "newer version"],
    ] as const) {
      await writeFile(statePath, content);
      const store = new AgentContextStore(root);
      await expect(store.load()).rejects.toThrow(message);
      expect(store.blocked?.message).toContain(message);
      await expect(store.addNote("lia", { title: "", text: "x" })).rejects.toThrow(message);
      expect(await readFile(statePath, "utf8")).toBe(content);
    }
  });

  it("refuses an owner id that is not a plain folder name", async () => {
    const store = await open();
    for (const id of ["..", "a/b", "", "a\\b", "__proto__"]) {
      await expect(store.addNote(id, { title: "", text: "x" })).rejects.toThrow("Unknown agent");
    }
  });
});
