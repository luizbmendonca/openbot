// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotSummary } from "../shared/ipc";
import { AgentContextService } from "./agent-context-service";
import { AgentContextStore } from "./agent-context-store";

let root: string;
let bots: BotSummary[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-context-service-"));
  bots = [
    conversation("lia"),
    conversation("thread-1", { kind: "thread", agentId: "lia" }),
    conversation("thread-2", { kind: "thread" }),
  ];
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function conversation(id: string, extra: Partial<BotSummary> = {}): BotSummary {
  return { id, name: id, workspacePath: join(root, "home", id), ...extra } as BotSummary;
}

function bot(id: string): BotSummary {
  return bots.find((candidate) => candidate.id === id) as BotSummary;
}

async function open() {
  const store = new AgentContextStore(join(root, "user-data"));
  await store.load();
  const service = new AgentContextService(store, { conversations: () => bots });
  const changes: string[] = [];
  service.onChanged((ownerId) => changes.push(ownerId));
  return { store, service, changes };
}

describe("AgentContextService", () => {
  it("gives a thread its agent's notes, and none once it follows no agent", async () => {
    const { service, changes } = await open();
    await service.addNote("lia", { title: "Agent", text: "Of Lia" });
    expect(changes).toEqual(["lia"]);
    expect(await service.get("thread-1")).toMatchObject({
      conversationId: "thread-1",
      ownerId: "lia",
      notes: [{ title: "Agent" }],
      files: [],
    });
    expect(service.instructions(bot("thread-1"))).toContain("Of Lia");

    const none = { ownerId: null, notes: [], files: [], suggestions: [] };
    expect(await service.get("thread-2")).toMatchObject(none);
    // Never followed one: the instructions stay as they were before this feature.
    expect(service.instructions(bot("thread-2"), true)).toBe("");
    // Nor with a dangling agent.
    bots = bots.filter((candidate) => candidate.id !== "lia");
    expect(await service.get("thread-1")).toMatchObject(none);
    expect(service.instructions(bot("thread-1"), true)).toBe("");
  });

  it("says that a former agent's notes and files no longer apply", async () => {
    const { service } = await open();
    const lia = { id: "lia", name: "lia" };
    const followed = (agentId: string | undefined, from: typeof lia | null) =>
      conversation("thread-1", {
        kind: "thread",
        agentId,
        agentChanges: [{ at: "2026-12-27T10:00:00.000Z", from, to: null }],
      } as Partial<BotSummary>);
    const former =
      "Notes and files from agents this conversation no longer follows do not apply. Do not use, quote or cite";
    expect(service.instructions(followed(undefined, lia), true)).toMatch(new RegExp(`^${former}`));
    expect(service.instructions(followed(undefined, null), true)).toBe("");
    // Whether or not the present agent has any; its own are never the former ones.
    bots.push(conversation("rui"));
    expect(service.instructions(followed("rui", lia), true)).toContain(former);
    await service.addNote("rui", { title: "", text: "Of Rui" });
    expect(service.instructions(followed("rui", lia))).toMatch(
      new RegExp(`^${former}[^\\n]*\\nThe person added this[\\s\\S]*Of Rui`),
    );
    await service.addNote("lia", { title: "", text: "Of Lia" });
    expect(service.instructions(followed("lia", lia), true)).not.toContain(former);
  });

  it("refuses a thread as owner of anything, whether it follows an agent or not", async () => {
    const { service, store, changes } = await open();
    const note = { title: "", text: "x" };
    for (const id of ["thread-1", "thread-2"]) {
      for (const change of [
        () => service.addNote(id, note),
        () => service.updateNote(id, "ctx-1", note),
        () => service.addFiles(id, [{ name: "a", path: "/a" }]),
        () => service.describeFile(id, "ctx-1", "x"),
        () => service.remove(id, "ctx-1"),
      ]) {
        await expect(change()).rejects.toThrow("Only agents keep notes and files, not threads.");
      }
      expect(store.owner(id)).toBeUndefined();
    }
    expect(await service.suggestNote(bot("thread-2"), { text: "x" })).toBe(
      "Not suggested: only agents keep notes, and this conversation follows none.",
    );
    expect(store.suggestions).toEqual([]);
    const kept = await store.suggest("thread-2", "thread-2", note);
    await expect(service.acceptSuggestion(kept.id, note)).rejects.toThrow("Only agents keep");
    expect(changes).toEqual([]);
  });

  it("forgets a deleted owner, and refuses one that is gone", async () => {
    const { service, store } = await open();
    await service.addNote("lia", { title: "", text: "Of Lia" });
    await service.forgetOwner("lia");
    expect(store.owner("lia")).toBeUndefined();
    await expect(service.addNote("gone", { title: "", text: "x" })).rejects.toThrow("no longer");
    await expect(service.get("gone")).rejects.toThrow("no longer exists");
  });

  it("leaves nothing of an agent deleted while its files are added", async () => {
    const { service, store } = await open();
    const sources = await Promise.all(
      ["a.txt", "b.txt", "c.txt"].map(async (name) => {
        await writeFile(join(root, name), name);
        return { name, path: join(root, name) };
      }),
    );
    const adding = service.addFiles("lia", sources);
    const copies = join(root, "user-data", "agent-context");
    await vi.waitFor(() => readdir(join(copies, "lia")), { interval: 1 });
    // Still listed until its deletion ends, as in the app.
    await service.forgetOwner("lia");
    expect((await adding).refused.length).toBeGreaterThan(0);
    expect(store.owner("lia")).toBeUndefined();
    expect(await readdir(copies)).toEqual([]);
  });

  it("says why when its file is unreadable, and still lets an agent be deleted", async () => {
    const { store } = await open();
    await writeFile(join(root, "user-data", "agent-context.json"), "{");
    await expect(store.load()).rejects.toThrow();
    const service = new AgentContextService(store, { conversations: () => bots });
    await expect(service.get("lia")).rejects.toThrow("unreadable");
    expect(service.instructions(bot("lia"))).toBe("");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await service.forgetOwner("lia");
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it("judges each file on its own, and mirrors them to every conversation that follows", async () => {
    const { service, store, changes } = await open();
    for (const { workspacePath } of bots) await mkdir(workspacePath, { recursive: true });
    const source = join(root, "politica.pdf");
    await writeFile(source, "PDF");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await service.addFiles("lia", [
      { name: "politica.pdf", path: source },
      { name: "pasted.png", path: "" },
      { name: "gone.txt", path: join(root, "gone.txt") },
      { name: "home", path: join(root, "home") },
    ]);
    errors.mockRestore();
    const [file] = result.added;
    expect(result.added).toHaveLength(1);
    expect(file).not.toHaveProperty("sha256");
    expect(result.refused).toEqual([
      {
        name: "pasted.png",
        reason: '"pasted.png" is not a file on this computer; save it first, then add it.',
      },
      { name: "gone.txt", reason: '"gone.txt" could not be copied (ENOENT).' },
      { name: "home", reason: '"home" is a folder; only files can be added.' },
    ]);
    expect(changes).toEqual(["lia"]);

    await rm(source);
    const { id } = file as { id: string };
    const copyIn = (conversationId: string) =>
      join(bot(conversationId).workspacePath, "bastion-context", id, "politica.pdf");
    for (const conversationId of ["lia", "thread-1"]) {
      expect(service.instructions(bot(conversationId))).toContain(copyIn(conversationId));
      expect(await readFile(copyIn(conversationId), "utf8")).toBe("PDF");
    }
    expect(await readdir(bot("thread-2").workspacePath)).toEqual([]);
    expect(await readFile(await service.filePath("lia", id), "utf8")).toBe("PDF");

    // Bastion's own copy is lost: the tab and the agent are both told.
    await rm(join(root, "user-data", "agent-context"), { recursive: true });
    expect((await service.get("lia")).files).toMatchObject([{ id, missing: true }]);
    await expect(service.filePath("lia", id)).rejects.toThrow("The copy is missing.");
    await service.sync(bot("thread-1"));
    expect(service.instructions(bot("thread-1"))).toContain(
      '"politica.pdf": currently unavailable; tell the person',
    );

    await service.remove("lia", id);
    for (const { workspacePath } of bots) expect(await readdir(workspacePath)).toEqual([]);
    expect(store.owner("lia")?.files).toEqual([]);
  });

  it("takes the copies away from a thread that stops following the agent, and on deletion", async () => {
    const { service } = await open();
    for (const { workspacePath } of bots) await mkdir(workspacePath, { recursive: true });
    const source = join(root, "a.txt");
    await writeFile(source, "x");
    await service.addFiles("lia", [{ name: "a.txt", path: source }]);
    expect(await readdir(bot("thread-1").workspacePath)).toEqual(["bastion-context"]);
    await service.sync({ ...bot("thread-1"), agentId: undefined });
    expect(await readdir(bot("thread-1").workspacePath)).toEqual([]);
    expect(await readdir(bot("lia").workspacePath)).toEqual(["bastion-context"]);

    await service.sync(bot("thread-1"));
    await service.forgetOwner("lia");
    for (const { workspacePath } of bots) expect(await readdir(workspacePath)).toEqual([]);
    expect(await readdir(join(root, "user-data", "agent-context"))).toEqual([]);
  });
});

describe("AgentContextService suggestions", () => {
  const SHOWN = "Shown to the person as a suggestion. It is not saved unless they accept it.";
  const suggestion = async (service: AgentContextService, id: string, index = 0) =>
    (await service.get(id)).suggestions[index]?.id ?? "";

  it("saves nothing until accepted, then the edited text, once", async () => {
    const { service, store, changes } = await open();
    const input = { title: " Resumos ", text: " Em tópicos. " };
    expect(await service.suggestNote(bot("thread-1"), input)).toBe(SHOWN);
    expect(changes).toEqual(["thread-1"]);
    expect(store.owner("lia")).toBeUndefined();
    expect(service.instructions(bot("lia"))).toBe("");
    // The card is where it was suggested, also after a restart.
    const again = await open();
    expect((await again.service.get("lia")).suggestions).toEqual([]);
    expect((await again.service.get("thread-1")).suggestions).toMatchObject([
      { title: "Resumos", text: "Em tópicos.", ownerId: "lia", ownerName: "lia" },
    ]);

    const id = await suggestion(again.service, "thread-1");
    const note = { title: "Resumos", text: "Em tópicos curtos." };
    const answers = await Promise.allSettled([
      again.service.acceptSuggestion(id, note),
      again.service.acceptSuggestion(id, note),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual(["fulfilled", "rejected"]);
    expect(String((answers[1] as PromiseRejectedResult).reason)).toContain(
      "This suggestion was already handled.",
    );
    expect(again.changes).toEqual(["lia", "thread-1"]);
    expect(await again.service.get("thread-1")).toMatchObject({ notes: [note], suggestions: [] });
    expect((await again.service.get("lia")).notes).toHaveLength(1);
  });

  it("keeps a dismissed note out, and does not show it again during this run", async () => {
    const { service } = await open();
    await service.suggestNote(bot("lia"), { text: "Em tópicos." });
    await service.dismissSuggestion(await suggestion(service, "lia"));
    await expect(service.dismissSuggestion("ctx-gone")).rejects.toThrow("already handled");
    expect(await service.get("lia")).toMatchObject({ notes: [], suggestions: [] });
    // Its threads suggest for the same context.
    expect(await service.suggestNote(bot("thread-1"), { text: "em  tópicos." })).toContain(
      "The person declined this note.",
    );
    bots.push(conversation("rui"));
    expect(await service.suggestNote(bot("rui"), { text: "Em tópicos." })).toBe(SHOWN);
    const saved = await readFile(join(root, "user-data", "agent-context.json"), "utf8");
    expect(JSON.parse(saved)).toMatchObject({ owners: {}, suggestions: [{ ownerId: "rui" }] });
    const again = await open();
    expect(await again.service.suggestNote(bot("lia"), { text: "Em tópicos." })).toBe(SHOWN);
  });

  it("answers why a note is not suggested, and shows nothing", async () => {
    const { service, changes } = await open();
    await service.addNote("lia", { title: "", text: "Já é nota." });
    await service.suggestNote(bot("lia"), { text: "Já sugerida." });
    changes.length = 0;
    for (const [input, reason] of [
      [undefined, "Give the note's text"],
      [{ text: 1 }, "Give the note's text"],
      [{ title: 1, text: "x" }, "Give the note's text"],
      [{ text: "  " }, "Write the note first."],
      [{ text: "x".repeat(2_001) }, "2,001 characters"],
      [{ title: "x".repeat(81), text: "x" }, "The title has 81 characters"],
      [{ title: "Outro", text: "já é  nota." }, "already one of the notes"],
      [{ text: "Já sugerida." }, "already waiting"],
    ] as const) {
      const answer = await service.suggestNote(bot("thread-1"), input);
      expect(answer).toContain("Not suggested: ");
      expect(answer).toContain(reason);
    }
    expect(changes).toEqual([]);

    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        service.suggestNote(bot("thread-1"), { title: null, text: `Regra ${index}` }),
      ),
    );
    expect(answers.filter((answer) => answer === SHOWN)).toHaveLength(5);
    expect(answers[5]).toContain("5 suggestions already wait");
    // Another conversation has its own five.
    expect(await service.suggestNote(bot("lia"), { text: "Regra nova" })).toBe(SHOWN);
  });

  it("keeps a suggestion that does not fit, and can add it once there is room", async () => {
    const { service } = await open();
    await service.suggestNote(bot("lia"), { text: "Mais uma." });
    for (let index = 0; index < 20; index += 1) {
      await service.addNote("lia", { title: "", text: `Nota ${index}` });
    }
    const id = await suggestion(service, "lia");
    const note = { title: "", text: "Mais uma." };
    await expect(service.acceptSuggestion(id, note)).rejects.toThrow("already 20 notes");
    expect(await suggestion(service, "lia")).toBe(id);
    await service.remove("lia", (await service.get("lia")).notes[0]?.id ?? "");
    await expect(service.acceptSuggestion(id, { title: "", text: " " })).rejects.toThrow("Write");
    await service.acceptSuggestion(id, note);
    expect((await service.get("lia")).notes.at(-1)).toMatchObject(note);
  });

  it("saves in the context it was made for, though the thread follows another agent now", async () => {
    const { service } = await open();
    bots.push(conversation("rui"));
    await service.suggestNote(bot("thread-1"), { text: "Para a Lia." });
    bots = bots.map((entry) => (entry.id === "thread-1" ? { ...entry, agentId: "rui" } : entry));
    expect(await service.get("thread-1")).toMatchObject({
      ownerId: "rui",
      suggestions: [{ ownerId: "lia", ownerName: "lia" }],
    });
    const id = await suggestion(service, "thread-1");
    await service.acceptSuggestion(id, { title: "", text: "Para a Lia." });
    expect((await service.get("lia")).notes).toHaveLength(1);
    expect((await service.get("rui")).notes).toEqual([]);
  });

  it("drops the suggestions of a deleted agent, and those made in a deleted thread", async () => {
    const { service, store } = await open();
    await service.suggestNote(bot("thread-1"), { text: "Da thread para a Lia." });
    await service.suggestNote(bot("lia"), { text: "Da Lia." });
    bots.push(conversation("rui"));
    await service.suggestNote(bot("rui"), { text: "Fica." });
    await service.forgetOwner("thread-1");
    expect(store.suggestions.map(({ text }) => text)).toEqual(["Da Lia.", "Fica."]);
    await service.suggestNote(bot("thread-1"), { text: "Outra para a Lia." });
    await service.forgetOwner("lia");
    expect(store.suggestions.map(({ text }) => text)).toEqual(["Fica."]);
  });

  it("answers, and never fails the turn, when it cannot keep a suggestion", async () => {
    const { service, store } = await open();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const statePath = join(root, "user-data", "agent-context.json");
    await mkdir(statePath);
    expect(await service.suggestNote(bot("lia"), { text: "x" })).toBe(
      "Not suggested: it could not be kept.",
    );
    expect(store.suggestions).toEqual([]);
    errors.mockRestore();
  });

  it("says when to suggest only where the tool may be", async () => {
    const { service } = await open();
    const suggest = "If bastion_context.suggest_note is available";
    expect(service.instructions(bot("lia"), true).startsWith(suggest)).toBe(true);
    await service.addNote("lia", { title: "", text: "Of Lia" });
    expect(service.instructions(bot("lia"))).not.toContain(suggest);
    expect(service.instructions(bot("lia"), true)).toMatch(/Of Lia[\s\S]*\nIf bastion_context/);
  });
});
