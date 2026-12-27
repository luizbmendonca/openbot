// @vitest-environment node
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEGABYTE } from "../shared/agent-context";
import type { PdfTextReader } from "./agent-context-pdf";
import {
  AGENT_CONTEXT_STATE_VERSION,
  AgentContextStore,
  contextFileName,
  contextTextName,
} from "./agent-context-store";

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
    expect((await open()).owner("lia")).toEqual({
      notes: [],
      files: [],
      removed: [
        { kind: "note", name: "Clientes" },
        { kind: "note", name: "" },
      ],
    });
    await again.forget("lia");
    expect((await open()).owner("lia")).toBeUndefined();
  });

  it("keeps the names of the last 20 removed items, until one is there again", async () => {
    const store = await open();
    const removed = () => store.owner("lia")?.removed.map(({ kind, name }) => `${kind}:${name}`);
    const add = (title: string) => store.addNote("lia", { title, text: "secret" });
    const file = join(root, "a.txt");
    await writeFile(file, "secret");
    const [one, two] = [await store.addFile("lia", file), await store.addFile("lia", file)];
    await store.remove("lia", one.id);
    // Another one by that name is still there.
    expect(removed()).toEqual([]);
    await store.remove("lia", two.id);
    for (const title of ["", "", "Y", "a.txt"]) await store.remove("lia", (await add(title)).id);
    expect(removed()).toEqual(["file:a.txt", "note:", "note:Y", "note:a.txt"]);
    await store.addFile("lia", file);
    const other = await add("");
    expect(removed()).toEqual(["note:", "note:Y", "note:a.txt"]);
    // A new title is no removal of the old one; it may bring a removed name back.
    await store.updateNote("lia", other.id, { title: "Old", text: "x" });
    await store.updateNote("lia", other.id, { title: "Y", text: "x" });
    expect(removed()).toEqual(["note:", "note:a.txt"]);
    for (let index = 0; index < 20; index += 1) {
      await store.remove("lia", (await add(`n${index}`)).id);
    }
    expect((await open()).owner("lia")?.removed).toHaveLength(20);
    expect(removed()?.[0]).toBe("note:n0");
    expect(await readFile(statePath, "utf8")).not.toContain("secret");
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
    await Promise.resolve();
    await store.forget("lia");
    await adding;
    expect(store.owner("lia")).toBeUndefined();
    expect((await open()).owner("lia")).toBeUndefined();
  });

  it("brings nothing of a deleted owner back, whatever change comes late", async () => {
    const store = await open();
    const note = { title: "", text: "x" };
    const first = await store.addNote("lia", note);
    const toLia = await store.suggest("thread-1", "lia", { title: "", text: "a" });
    const source = join(root, "late.txt");
    await writeFile(source, "late");
    const forgetting = store.forget("lia");
    // Asked while it goes, and once it is gone.
    for (let round = 0; round < 2; round += 1) {
      const late = await Promise.allSettled([
        store.addNote("lia", note),
        store.updateNote("lia", first.id, note),
        store.addFile("lia", source),
        store.suggest("thread-1", "lia", note),
        store.suggest("lia", "rui", note),
        store.acceptSuggestion(toLia.id, note),
      ]);
      expect(late.map((result) => result.status)).toEqual(Array(6).fill("rejected"));
      expect(String((late[2] as PromiseRejectedResult).reason)).toContain("no longer exists");
      await forgetting;
    }
    const again = await open();
    expect(again.owner("lia")).toBeUndefined();
    expect(again.suggestions).toEqual([]);
    await expect(readdir(join(root, "agent-context", "lia"))).rejects.toThrow();
  });

  it("goes on with an owner that could not be forgotten", async () => {
    const store = await open();
    await store.addNote("lia", { title: "", text: "kept" });
    await rm(statePath);
    await mkdir(join(statePath, "x"), { recursive: true });
    await expect(store.forget("lia")).rejects.toThrow();
    await rm(statePath, { recursive: true });
    await store.addNote("lia", { title: "", text: "next" });
    expect((await open()).owner("lia")?.notes).toHaveLength(2);
  });

  it("never saves what it could not read again", async () => {
    const store = await open();
    await store.addNote("lia", { title: "", text: "kept" });
    await expect(store.addToolSession(1 as unknown as string)).rejects.toThrow("unreadable");
    expect(store.hasToolSession(1 as unknown as string)).toBe(false);
    expect((await open()).owner("lia")?.notes).toHaveLength(1);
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

  it("reads a file saved before suggestions, and refuses broken ones", async () => {
    const lia = { notes: [], files: [] };
    await writeFile(statePath, JSON.stringify({ version: 1, owners: { lia } }));
    const store = await open();
    expect(store.suggestions).toEqual([]);
    expect(store.owner("lia")?.removed).toEqual([]);
    await store.addToolSession("s1");
    await store.addToolSession("s1");
    const again = await open();
    expect(again.hasToolSession("s1")).toBe(true);
    await again.forgetToolSession("s1");
    expect((await open()).hasToolSession("s1")).toBe(false);
    for (const broken of [
      { suggestions: [{ id: "x" }] },
      { suggestions: {} },
      { toolSessions: [1] },
      { owners: { lia: { ...lia, removed: [{ kind: "x", name: "a" }] } } },
    ]) {
      await writeFile(statePath, JSON.stringify({ version: 1, owners: {}, ...broken }));
      await expect(new AgentContextStore(root).load()).rejects.toThrow("unreadable");
    }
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

describe("AgentContextStore files", () => {
  /** A file of the person's, outside Bastion; sparse when only its size matters. */
  async function original(name: string, content: string | number): Promise<string> {
    const path = join(root, "originals", name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, typeof content === "string" ? content : "");
    if (typeof content === "number") await truncate(path, content);
    return path;
  }
  const folders = (ownerId = "lia") =>
    readdir(join(root, "agent-context", ownerId)).catch(() => [] as string[]);

  it("keeps its own private copy, which outlives the original", async () => {
    const store = await open();
    const source = await original("poli\u0301tica (1).pdf", "PDF");
    const file = await store.addFile("lia", source);
    expect(file).toMatchObject({
      name: "política -1-.pdf",
      size: 3,
      mimeType: "application/pdf",
      description: "",
    });
    expect(await readFile(source, "utf8")).toBe("PDF");
    await rm(source);
    const path = store.filePath("lia", file);
    expect(await readFile(path, "utf8")).toBe("PDF");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(path, ".."))).mode & 0o777).toBe(0o700);
    expect(await store.isIntact("lia", file)).toBe(true);

    await store.describeFile("lia", file.id, " Compras\n2026 ");
    await expect(store.describeFile("lia", file.id, "x".repeat(201))).rejects.toThrow(
      "201 characters; it can have at most 200",
    );
    const again = await open();
    expect(again.owner("lia")?.files).toMatchObject([{ id: file.id, description: "Compras 2026" }]);
    await again.remove("lia", file.id);
    expect(await folders()).toEqual([]);
  });

  it("notices a copy that was deleted, changed or replaced by a link", async () => {
    const store = await open();
    const file = await store.addFile("lia", await original("a.txt", "one"));
    const path = store.filePath("lia", file);
    expect(await store.isIntact("lia", file)).toBe(true);
    await writeFile(path, "TWO");
    expect(await store.isIntact("lia", file)).toBe(false);
    await rm(path);
    expect(await store.isIntact("lia", file)).toBe(false);
    await symlink(await original("b.txt", "one"), path);
    expect(await store.isIntact("lia", file)).toBe(false);
  });

  it("refuses by size, total, count and kind, names the limit and leaves nothing", async () => {
    const store = await open();
    await expect(
      store.addFile("lia", await original("politica.pdf", 31 * MEGABYTE)),
    ).rejects.toThrow('"politica.pdf" is 31 MB; a context file can have at most 25 MB.');
    await expect(
      store.addFile("lia", await original("just.pdf", 25 * MEGABYTE + 1)),
    ).rejects.toThrow('"just.pdf" is 25.1 MB');
    await expect(store.addFile("lia", join(root, "originals"))).rejects.toThrow(
      '"originals" is a folder; only files can be added.',
    );
    await expect(store.addFile("lia", join(root, "missing"))).rejects.toThrow("ENOENT");
    expect(await folders()).toEqual([]);

    const big = await original("big.bin", 25 * MEGABYTE);
    for (let index = 0; index < 4; index += 1) await store.addFile("lia", big);
    const small = await original("small.txt", "x");
    await expect(store.addFile("lia", small)).rejects.toThrow(
      'With "small.txt", all files would have 100.1 MB; together they can have at most 100 MB.',
    );
    for (let index = 0; index < 20; index += 1) await store.addFile("rui", small);
    await expect(store.addFile("rui", small)).rejects.toThrow("already 20 files, the most allowed");
    expect(await folders()).toHaveLength(4);
    expect(await folders("rui")).toHaveLength(20);
  });

  it("keeps any name as one it can read again, with its extension", async () => {
    const store = await open();
    const long = `${"n".repeat(240)}.pdf`;
    for (const name of [" .b", ". .pdf", "__proto__", "...", "%.pdf", long]) {
      await store.addFile("lia", await original(name, "x"));
    }
    const names = (await open()).owner("lia")?.files.map((file) => file.name);
    expect(names).toEqual([
      "b",
      "pdf",
      "attachment",
      "attachment",
      "-.pdf",
      `${"n".repeat(176)}.pdf`,
    ]);
    // A character of two units is never cut in half, and an endless extension is only a name.
    expect(contextFileName(`${"n".repeat(175)}\u{20000}\u{20000}.pdf`)).toBe(
      `${"n".repeat(175)}.pdf`,
    );
    expect(contextFileName(`a.${"x".repeat(200)}`)).toHaveLength(180);
  });

  it("keeps the text of a PDF next to it, across a restart, and removes both", async () => {
    const read: string[] = [];
    const store = new AgentContextStore(root, async (path) => {
      read.push(await readFile(path, "utf8"));
      return "Exceção: duas cotações.";
    });
    await store.load();
    const file = await store.addFile("lia", await original("a.PDF", "bytes"));
    await store.addFile("lia", await original("b.txt", "plain"));
    expect(read).toEqual(["bytes"]);
    const path = join(root, "agent-context", "lia", file.id, "a.PDF.txt");
    expect(await readFile(path, "utf8")).toBe("Exceção: duas cotações.");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await readdir(join(path, ".."))).sort()).toEqual(["a.PDF", "a.PDF.txt"]);

    const again = await open();
    expect(again.owner("lia")?.files[0]).toEqual(file);
    // The limits count what the person added.
    expect(file).toMatchObject({ size: 5, text: { size: 27 } });
    expect(again.owner("lia")?.files[1]).not.toHaveProperty("text");
    expect(await again.isTextIntact("lia", file)).toBe(true);
    await writeFile(path, "Exceção: três cotações.");
    expect(await again.isTextIntact("lia", file)).toBe(false);
    expect(await again.isIntact("lia", file)).toBe(true);
    await again.remove("lia", file.id);
    await expect(stat(path)).rejects.toThrow("ENOENT");
  });

  it("adds a PDF without text when none could be read or kept", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const add = async (readPdf: PdfTextReader) => {
      const store = new AgentContextStore(root, readPdf);
      await store.load();
      return store.addFile("lia", await original("a.pdf", "bytes"));
    };
    expect(await add(async () => null)).not.toHaveProperty("text");
    expect(await add(() => Promise.reject(new Error("no")))).not.toHaveProperty("text");
    // Something is in the way of the text.
    const blocked = await add(async (path) => {
      await mkdir(join(`${path}.txt`, "x"), { recursive: true });
      return "text";
    });
    expect(blocked).not.toHaveProperty("text");
    expect((await readdir(join(root, "agent-context", "lia", blocked.id))).sort()).toEqual([
      "a.pdf",
      "a.pdf.txt",
    ]);
    expect((await open()).owner("lia")?.files).toHaveLength(3);
    vi.restoreAllMocks();
  });

  it("holds up no other change while a PDF is read, nor brings a removed one back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let finish: (text: string) => void = () => undefined;
    const store = new AgentContextStore(root, () => new Promise((done) => (finish = done)));
    await store.load();
    const adding = store.addFile("lia", await original("a.pdf", "bytes"));
    await vi.waitFor(() => expect(store.owner("lia")?.files).toHaveLength(1));
    await store.addNote("lia", { title: "", text: "Meanwhile" });
    await store.remove("lia", store.owner("lia")?.files[0]?.id ?? "");
    finish("late");
    await adding;
    expect(store.owner("lia")?.files).toEqual([]);
    expect(await folders()).toEqual([]);
    vi.restoreAllMocks();
  });

  it("reads at the next start what quitting cut short, and never again what gives no text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const start = async (readPdf: PdfTextReader) => {
      const store = new AgentContextStore(root, readPdf);
      await store.load();
      const found: string[] = [];
      return { store, found, done: store.readMissingTexts((ownerId) => found.push(ownerId)) };
    };
    const quits = () => vi.fn<PdfTextReader>(() => new Promise(() => undefined));
    // Added by a Bastion that read none, and by one closed while it read.
    const older = await (await open()).addFile("rui", await original("old.pdf", "old"));
    expect(older).not.toHaveProperty("textTries");
    const first = await start(quits());
    void first.store.addFile("lia", await original("a.pdf", "bytes"));
    await vi.waitFor(() => expect(first.store.owner("lia")?.files).toHaveLength(1));

    const second = await start(async (path) => (path.endsWith("old.pdf") ? null : "text"));
    await second.done;
    expect(second.found).toEqual(["lia"]);
    const [file] = second.store.owner("lia")?.files ?? [];
    expect(file && (await second.store.isTextIntact("lia", file))).toBe(true);
    expect(file).not.toHaveProperty("textTries");
    const read = vi.fn<PdfTextReader>(async () => "text");
    await (await start(read)).done;
    expect(read).not.toHaveBeenCalled();

    // One that never lets a reading end is given up.
    const last = await start(quits());
    void last.store.addFile("lia", await original("b.pdf", "bytes"));
    await vi.waitFor(() => expect(last.store.owner("lia")?.files).toHaveLength(2));
    for (const times of [1, 1, 0]) {
      const reader = quits();
      const { done } = await start(reader);
      if (times) await vi.waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
      else await done;
      expect(reader).toHaveBeenCalledTimes(times);
    }
    vi.restoreAllMocks();
  });

  it("names the text of a PDF within what a file system accepts", () => {
    expect(contextTextName("a.pdf")).toBe("a.pdf.txt");
    const long = contextTextName(`${"ç".repeat(125)}.pdf`);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(255);
    expect(long).toMatch(/^ç+.*\.txt$/);
  });

  it("leaves no copy and no record when the write fails", async () => {
    const store = await open();
    const source = await original("a.txt", "one");
    await mkdir(join(statePath, "x"), { recursive: true });
    await expect(store.addFile("lia", source)).rejects.toThrow();
    expect(await folders()).toEqual([]);
    expect(store.owner("lia")).toBeUndefined();
  });

  it("removes what a crash left at the next start, and nothing else", async () => {
    const store = await open();
    const kept = await store.addFile("lia", await original("a.txt", "one"));
    const orphan = "ctx-00000000-0000-4000-8000-000000000000";
    for (const path of [`lia/${orphan}`, `gone/${orphan}`, "lia/notes", "gone-too"]) {
      await mkdir(join(root, "agent-context", path), { recursive: true });
    }
    await open();
    expect((await folders()).sort()).toEqual([kept.id, "notes"].sort());
    expect(await readdir(join(root, "agent-context"))).toEqual(["lia"]);

    // An unreadable record says nothing about the files: they all stay.
    await writeFile(statePath, "{");
    await expect(new AgentContextStore(root).load()).rejects.toThrow();
    expect(await folders()).toContain(kept.id);
  });
});
