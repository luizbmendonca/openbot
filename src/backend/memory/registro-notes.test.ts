// @vitest-environment node
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEMORY_ACTORS,
  MEMORY_MARKER_TYPES,
  type MemoryEventInput,
  type MemoryPosition,
  markerKey,
  messageKey,
  toolCallKey,
  toolResultKey,
  visibilityFor,
} from "./events";
import {
  gatherEvidence,
  type NoteCreation,
  type NoteKind,
  type NoteWrite,
  notesInForce,
  planNote,
  planReplace,
  planWithdraw,
  toolNoteKey,
} from "./notebook";
import { snapshotRegistro } from "./profile";
import {
  MEMORY_READ_LIMIT_MAX,
  MEMORY_READ_WALK,
  MemoryStore,
  MemoryUnavailableError,
  NotebookUnavailableError,
  type Registro,
  registroPath,
} from "./registro";

/** The notebook inside a record, and the bounded reads of a record: see notebook.test.ts for the rules. */

const ZONE = "America/Sao_Paulo";
const NOON = Date.UTC(2026, 11, 24, 15);
const NOTEBOOK_TABLES = ["note_closures", "note_replaces", "note_sources", "notes"];

let root: string;
let stores: MemoryStore[];
let sequence: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-registro-notes-"));
  stores = [];
  sequence = 0;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(stores.map((store) => store.close()));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function openStore(userData = root): MemoryStore {
  const store = new MemoryStore(userData);
  stores.push(store);
  return store;
}

function said(text: string, overrides: Partial<MemoryEventInput> = {}): MemoryEventInput {
  sequence += 1;
  return {
    key: messageKey(`m${sequence}`),
    at: NOON + sequence * 1_000,
    kind: "message",
    actor: "person",
    visibility: "search",
    text,
    ...overrides,
  };
}
const result = (text: string, overrides: Partial<MemoryEventInput> = {}) =>
  said(text, {
    key: toolResultKey("t1", `c${sequence}`),
    kind: "tool_result",
    actor: "tool",
    tool: "web_fetch",
    ...overrides,
  });

function direct<T>(work: (db: DatabaseSync) => T, path = registroPath(root, "chief")): T {
  const db = new DatabaseSync(path);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** Takes from a closed record what phase 01's build did not make: what is left is its record. */
function asPhaseOne(path = registroPath(root, "chief")): void {
  direct((db) => {
    for (const table of NOTEBOOK_TABLES) db.exec(`DROP TABLE ${table}`);
    db.exec("DELETE FROM meta WHERE key = 'notebook_version'");
  }, path);
}

function tables(): string[] {
  return direct((db) =>
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'note%'")
      .all()
      .map((row) => String(row.name))
      .sort(),
  );
}

function created(eventId: number, fields: Partial<NoteCreation> = {}): NoteCreation {
  sequence += 1;
  return {
    type: "create",
    key: `tool:t1:${sequence}`,
    kind: "decision",
    text: "O teto do projeto é R$ 35 mil",
    basis: "person",
    origin: "agent",
    validFrom: null,
    validUntil: null,
    due: null,
    knownAt: NOON,
    turnId: "t1",
    runId: null,
    sources: [{ role: "statement", eventId, quote: "O teto do projeto é R$ 35 mil" }],
    replaces: [],
    ...fields,
  };
}
const withdrawn = (noteId: number, eventId: number): NoteWrite => ({
  type: "close",
  noteId,
  how: "withdrawn",
  by: "person",
  at: NOON + 5_000,
  turnId: "t2",
  runId: null,
  sources: [{ role: "statement", eventId, quote: "esquece" }],
});
const write = (registro: Registro, ...writes: NoteWrite[]) =>
  registro.changeNotes(() => ({ value: null, writes })).then(({ written }) => written);

/** What the tools will do: look for the quotation, check and write in one step. */
async function note(
  registro: Registro,
  callId: string,
  request: { text: string; quote: string; kind?: NoteKind; sourceId?: number; noteId?: number },
  now = NOON + 60_000,
) {
  const evidence = await gatherEvidence(registro, { kind: "decision", ...request });
  return registro.changeNotes((notes) => {
    const context = {
      notes,
      evidence,
      now,
      zone: ZONE,
      key: toolNoteKey("t1", callId),
      turnId: "t1",
    };
    const plan =
      request.noteId === undefined
        ? planNote(request, context)
        : planReplace({ ...request, noteId: request.noteId }, context);
    return { value: plan, writes: plan.ok ? plan.writes : [] };
  });
}

describe("a record made before the notebook", () => {
  it("opens with every event and gains the tables", async () => {
    const store = openStore();
    const events = [said("O teto do projeto é R$ 35 mil"), result("página"), said("obrigado")];
    await (await store.registro("chief")).appendMany(events);
    await store.close();
    asPhaseOne();
    expect(tables()).toEqual([]);

    const registro = await store.registro("chief");
    expect((await registro.events()).map(({ key, text }) => ({ key, text }))).toEqual(
      events.map(({ key, text }) => ({ key, text })),
    );
    expect((await registro.search({ query: "teto" })).total).toBe(1);
    expect(await registro.notes()).toEqual([]);
    expect(await registro.notebookProblem()).toBeNull();
    expect(tables()).toEqual(NOTEBOOK_TABLES);
    expect(await registro.getMeta("notebook_version")).toBe("1");
    expect(direct((db) => db.prepare("PRAGMA user_version").get())).toEqual({ user_version: 1 });
    const indexed = direct((db) => db.prepare("PRAGMA index_info(note_sources_event)").all());
    expect(indexed.map(({ name }) => name)).toEqual(["event_id"]);
    await write(registro, created(1));
    // Opening again changes nothing.
    await store.close();
    expect(await (await store.registro("chief")).notes()).toHaveLength(1);
  });

  it("keeps working while a lock keeps the tables from it, and gains them afterwards", async () => {
    const store = openStore();
    await (await store.registro("chief")).append(said("O teto do projeto é R$ 35 mil"));
    await store.close();
    asPhaseOne();
    const holder = new DatabaseSync(registroPath(root, "chief"));
    try {
      holder.exec("BEGIN IMMEDIATE");
      const registro = await store.registro("chief");
      expect(await registro.events()).toHaveLength(1);
      await expect(registro.notes()).rejects.toMatchObject({
        name: "MemoryUnavailableError",
        code: "io",
      });
      holder.exec("COMMIT");
      expect(await registro.notes()).toEqual([]);
      expect((await write(registro, created(1)))[0].added).toBe(true);
    } finally {
      holder.close();
    }
  });
});

describe("a notebook that cannot be used", () => {
  it.each([
    ["2", "newer_version"],
    ["1.5", "corrupt"],
    ["um", "corrupt"],
    ["0", "corrupt"],
  ])("leaves the rest of the record working (version %s)", async (version, problem) => {
    const store = openStore();
    await write(await opened(store), created(1));
    await store.close();
    direct((db) =>
      db.prepare("UPDATE meta SET value = ? WHERE key = 'notebook_version'").run(version),
    );

    const registro = await store.registro("chief");
    expect(await registro.notebookProblem()).toBe(problem);
    const decide = vi.fn(() => ({ value: null, writes: [] }));
    for (const attempt of [registro.notes(), registro.changeNotes(decide)]) {
      const error = await attempt.catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(NotebookUnavailableError);
      expect(error).toBeInstanceOf(MemoryUnavailableError);
      expect(error).toMatchObject({ code: problem, problem });
    }
    expect(decide).not.toHaveBeenCalled();
    expect((await registro.append(said("segue"))).added).toBe(true);
    expect((await registro.search({ query: "segue" })).total).toBe(1);
    expect((await registro.recentEvents()).events).toHaveLength(2);
    expect(await registro.getMeta("notebook_version")).toBe(version);
    await store.close();
    expect(direct((db) => db.prepare("SELECT count(*) AS n FROM notes").get())).toEqual({ n: 1 });
  });

  it("is not made again when one of its tables is gone", async () => {
    const store = openStore();
    await write(await opened(store), created(1));
    await store.close();
    direct((db) => db.exec("DROP TABLE notes"));
    const registro = await store.registro("chief");
    await expect(registro.notes()).rejects.toMatchObject({ problem: "corrupt" });
    expect(await registro.events()).toHaveLength(1);
    expect(tables()).toEqual(NOTEBOOK_TABLES.slice(0, 3));
  });
});

/** The agent `chief` with one message by the person, whose id is 1. */
async function opened(store = openStore()): Promise<Registro> {
  const registro = await store.registro("chief");
  await registro.append(said("O teto do projeto é R$ 35 mil"));
  return registro;
}

describe("writing notes", () => {
  it("keeps a note with its sources, replacements and closure, and never changes its row", async () => {
    const registro = await opened();
    await registro.append(said("esquece"));
    const first = created(1, {
      validFrom: "2026-12-24",
      sources: [
        { role: "refers_to", eventId: 2, quote: "esquece" },
        { role: "statement", eventId: 1, quote: "O teto do projeto é R$ 35 mil" },
      ],
    });
    const [one] = await write(registro, first);
    const row = () => direct((db) => db.prepare("SELECT * FROM notes WHERE id = 1").get());
    const before = row();
    expect(one).toMatchObject({
      added: true,
      note: {
        id: 1,
        key: first.key,
        validFrom: "2026-12-24",
        validUntil: null,
        turnId: "t1",
        closure: null,
        sources: [
          {
            act: "create",
            role: "statement",
            eventId: 1,
            entry: { id: 1, kind: "message", actor: "person", at: NOON + 1_000 },
          },
          { act: "create", role: "refers_to", eventId: 2 },
        ],
      },
    });
    await write(registro, created(1, { replaces: [1] }));
    await write(registro, withdrawn(2, 2));
    const notes = await registro.notes();
    expect(notes.map(({ replaces }) => replaces)).toEqual([[], [1]]);
    expect(notes[1].closure).toEqual({
      how: "withdrawn",
      by: "person",
      at: NOON + 5_000,
      turnId: "t2",
      runId: null,
    });
    expect(notes[1].sources.map(({ act }) => act)).toEqual(["create", "close"]);
    expect(row()).toEqual(before);
  });

  it("writes one note for one key, and one closure for one note", async () => {
    const registro = await opened();
    const first = created(1);
    await write(registro, first);
    const again = await write(registro, { ...first, text: "outro texto" });
    expect(again).toMatchObject([
      { added: false, note: { id: 1, text: "O teto do projeto é R$ 35 mil" } },
    ]);
    expect((await registro.notes())[0].sources).toHaveLength(1);
    await write(registro, withdrawn(1, 1));
    const twice = await write(registro, {
      ...withdrawn(1, 1),
      how: "done",
      by: "agent",
    } as NoteWrite);
    expect(twice).toMatchObject([{ added: false, note: { closure: { how: "withdrawn" } } }]);
    // The same call through the rules: the second finds the first's note.
    await registro.append(said("O teto do projeto continua em R$ 35 mil"));
    const request = { text: "Teto", quote: "O teto do projeto continua em R$ 35 mil" };
    expect((await note(registro, "a", request)).written).toMatchObject([{ added: true }]);
    expect(await note(registro, "a", request)).toMatchObject({
      value: { ok: true, existing: { id: 2 } },
      written: [],
    });
    expect(await registro.notes()).toHaveLength(2);
  });

  it("puts a closing by the person in the place of the agent's, and of no other", async () => {
    const registro = await opened();
    await registro.append(said("já paguei"));
    await write(registro, created(1));
    const closing = (by: "person" | "agent", how: "withdrawn" | "done", eventId: number) =>
      ({ ...withdrawn(1, eventId), by, how }) as NoteWrite;
    const agents: NoteWrite = {
      ...closing("agent", "done", 1),
      sources: [
        { role: "statement", eventId: 1, quote: "" },
        { role: "refers_to", eventId: 1, quote: "O teto" },
      ],
    } as NoteWrite;
    expect(await write(registro, agents)).toMatchObject([{ added: true }]);
    expect(await write(registro, closing("agent", "withdrawn", 2))).toMatchObject([
      { added: false, note: { closure: { how: "done", by: "agent" } } },
    ]);
    expect(await write(registro, closing("person", "withdrawn", 2))).toMatchObject([
      { added: true, note: { closure: { how: "withdrawn", by: "person" } } },
    ]);
    const after = await registro.notes();
    expect(after[0].sources.map(({ act, eventId }) => [act, eventId])).toEqual([
      ["create", 1],
      ["close", 2],
    ]);
    for (const by of ["agent", "person"] as const) {
      expect(await write(registro, closing(by, "done", 1))).toMatchObject([{ added: false }]);
    }
    expect(await registro.notes()).toEqual(after);
  });

  it("leaves nothing of a write that fails in the middle", async () => {
    const registro = await opened();
    await write(registro, created(1));
    const good = created(1);
    const missing = { role: "statement" as const, eventId: 99, quote: "x" };
    const bad: NoteWrite[] = [
      created(1, { replaces: [7] }),
      created(1, { replaces: [3] }),
      created(1, { sources: [...good.sources, { ...missing, role: "refers_to" }] }),
      created(1, { sources: [] }),
      created(1, { kind: "rule" as NoteKind }),
      created(1, { knownAt: Number.NaN }),
      withdrawn(7, 1),
      withdrawn(1, 99),
    ];
    for (const failing of bad) {
      await expect(
        registro.changeNotes(() => ({
          value: null,
          writes: [good, failing],
          meta: { "work.cursor": "9" },
        })),
      ).rejects.toBeInstanceOf(TypeError);
    }
    // The database itself fails after the note and its first source were written.
    direct((db) =>
      db.exec(`CREATE TRIGGER fails BEFORE INSERT ON note_replaces
        BEGIN SELECT RAISE(ABORT, 'no room'); END`),
    );
    await expect(write(registro, created(1, { replaces: [1] }))).rejects.toMatchObject({
      name: "MemoryUnavailableError",
      code: "io",
    });
    await expect(
      registro.changeNotes(() => {
        throw new Error("a bug");
      }),
    ).rejects.toMatchObject({ code: "io" });
    expect(await registro.notes()).toHaveLength(1);
    expect(await registro.getMeta("work.cursor")).toBeNull();
    const rows = direct((db) => db.prepare("SELECT count(*) AS n FROM note_sources").get());
    expect(rows).toEqual({ n: 1 });
    // The record goes on, with the values of `meta` written together with the notes.
    await registro.changeNotes(() => ({
      value: null,
      writes: [good],
      meta: { "work.cursor": "9" },
    }));
    expect(await registro.getMeta("work.cursor")).toBe("9");
  });

  it("lets only one of two replacements made at once win, on two connections too", async () => {
    const registro = await opened();
    const other = await openStore().registro("chief");
    await write(registro, created(1));
    await registro.appendMany([said("O teto agora é R$ 40 mil"), said("O teto agora é R$ 45 mil")]);
    const outcomes = await Promise.all([
      note(registro, "a", { text: "40", quote: "O teto agora é R$ 40 mil", noteId: 1 }),
      note(other, "b", { text: "45", quote: "O teto agora é R$ 45 mil", noteId: 1 }),
      note(registro, "c", { text: "45", quote: "O teto agora é R$ 45 mil", noteId: 1 }),
    ]);
    const states = outcomes.map(({ value }) => (value.ok ? "ok" : value.reason)).sort();
    expect(states).toEqual(["no_such_note", "no_such_note", "ok"]);
    expect(notesInForce(await registro.notes(), NOON + 90_000, ZONE)).toHaveLength(1);
    expect(await other.notes()).toEqual(await registro.notes());
  });

  it("stores a NUL and half a surrogate pair as the record does", async () => {
    const registro = await opened();
    await registro.append(said("valor \u0000 de R$ 35 mil \ud83d reais"));
    const { written } = await note(registro, "a", {
      text: "a\u0000b \udc00",
      quote: "valor \u0000 de R$ 35 mil \ud83d reais",
    });
    expect(written[0].note.text).toBe("a b \uFFFD");
    expect(written[0].note.sources[0].quote).toBe("valor \uFFFD de R$ 35 mil \uFFFD reais");
    await write(registro, created(1, { text: "a\u0000b", key: "k\u0000" }));
    expect((await registro.notes())[1]).toMatchObject({ text: "a\uFFFDb", key: "k\uFFFD" });
  });

  it("goes with a snapshot, ids and links included, and with a deleted agent", async () => {
    const store = openStore();
    const registro = await opened(store);
    await write(registro, created(1));
    await write(registro, created(1, { replaces: [1] }), withdrawn(2, 1));
    const notes = await registro.notes();
    const target = registroPath(join(root, "restored"), "chief");
    await mkdir(dirname(target), { recursive: true });
    expect(await snapshotRegistro(registroPath(root, "chief"), target)).toMatchObject({
      events: 1,
    });
    const copy = await openStore(join(root, "restored")).registro("chief");
    expect(await copy.notes()).toEqual(notes);
    expect((await write(copy, created(1)))[0].note.id).toBe(3);

    await store.delete("chief");
    expect(await readdir(join(root, "memory"))).toEqual([]);
    expect(await (await store.registro("chief")).notes()).toEqual([]);
  });
});

describe("finding a quotation in a record", () => {
  it("finds it past character 200,000, and by id in an entry of 300,000", async () => {
    const registro = await opened();
    const long = `${"palavra ".repeat(37_500)}\nO  limite de compras é R$ 77 mil.${" fim".repeat(10)}`;
    expect(long.length).toBeGreaterThan(300_000);
    const { id } = await registro.append(said(long));
    const { id: other } = await registro.append(result(long));
    const request = { text: "Limite", quote: "O limite de compras é R$ 77 mil." };
    expect(await note(registro, "a", request)).toMatchObject({
      written: [{ note: { basis: "person", sources: [{ eventId: id }] } }],
    });
    const same = { ...request, text: "Limite da página", sourceId: other, kind: "fact" as const };
    expect(await note(registro, "b", same)).toMatchObject({
      written: [
        { note: { basis: "other", sources: [{ eventId: other, entry: { kind: "tool_result" } }] } },
      ],
    });
    expect(
      (await note(registro, "c", { ...request, quote: "O limite de compras é R$ 78 mil" })).value,
    ).toMatchObject({ reason: "quote_not_found" });
  });

  it("goes past more events than one read passes over, never to a trace", async () => {
    const registro = await opened();
    await registro.appendMany(
      Array.from({ length: MEMORY_READ_WALK + 10 }, (_, index) => result(`saída ${index}`)),
    );
    await registro.append(result("segredo da consulta feita", { visibility: "trace" }));
    const request = { text: "Teto", quote: "O teto do projeto é R$ 35 mil" };
    expect((await registro.recentEvents({ actors: ["person"] })).events).toEqual([]);
    expect((await note(registro, "a", request)).written).toHaveLength(1);
    const hidden = { text: "x", quote: "segredo da consulta feita", kind: "fact" as const };
    expect((await note(registro, "b", hidden)).value).toMatchObject({ reason: "quote_not_found" });
  });

  it("withdraws on the person's words", async () => {
    const registro = await opened();
    await write(registro, created(1));
    await registro.append(said("esquece o teto"));
    const request = { noteId: 1, quote: "esquece o teto" };
    const evidence = await gatherEvidence(registro, { ...request, kind: "decision" });
    const { written } = await registro.changeNotes((notes) => {
      const plan = planWithdraw(request, {
        notes,
        evidence,
        now: NOON + 9_000,
        zone: ZONE,
        key: "unused",
      });
      return { value: plan, writes: plan.ok ? plan.writes : [] };
    });
    expect(written).toMatchObject([{ added: true, note: { closure: { by: "person" } } }]);
  });
});

describe("the bounded reads", () => {
  const marker = (type: (typeof MEMORY_MARKER_TYPES)[number], id: string, more = {}) =>
    said(`marca ${id}`, {
      key: markerKey(type, id),
      kind: "marker",
      actor: "bastion",
      visibility: visibilityFor("marker"),
      ...more,
    });
  /** Every page of a read, newest first. */
  async function pages(registro: Registro, query: Parameters<Registro["recentEvents"]>[0]) {
    const found: number[] = [];
    let before: MemoryPosition | null = null;
    let count = 0;
    do {
      const page: Awaited<ReturnType<Registro["recentEvents"]>> = await registro.recentEvents({
        ...query,
        before,
      });
      found.push(...page.events.map(({ id }) => id));
      before = page.next;
      count += 1;
    } while (before && count < 100);
    return { found, count };
  }

  it("returns the newest events that match, with the two ends of their texts", async () => {
    const registro = await opened();
    await registro.appendMany([
      result("começo do meio até o fim", { origin: "import" }),
      said("👍👍👍abc", { actor: "routine" }),
      said("consulta", { ...result(""), text: "{}", visibility: "trace", key: "tr:t9:x" }),
    ]);
    const all = await registro.recentEvents({ headChars: 6, tailChars: 5 });
    expect(all.events.map(({ head, tail, length }) => [head, tail, length])).toEqual([
      ["{}", "{}", 2],
      ["👍👍👍abc", "👍👍abc", 6],
      ["começo", "o fim", 24],
      ["O teto", "5 mil", 29],
    ]);
    expect(all.next).toBeNull();
    const ids = async (query: Parameters<Registro["recentEvents"]>[0]) =>
      (await registro.recentEvents(query)).events.map(({ id }) => id);
    expect(await ids({ actors: ["person", "routine"] })).toEqual([3, 1]);
    expect(await ids({ kinds: ["tool_result"], visibility: ["search"] })).toEqual([2]);
    expect(await ids({ origins: ["import"] })).toEqual([2]);
    expect(await ids({ aboveId: 2 })).toEqual([4, 3]);
    const [, newest, , oldest] = all.events;
    expect(await ids({ before: newest, after: oldest })).toEqual([2]);
    const [bare] = (await registro.recentEvents({ headChars: 0, limit: 1 })).events;
    expect([bare.head, bare.tail, bare.length]).toEqual(["", "", 2]);
    const [whole] = (await registro.recentEvents({ headChars: null, before: newest, limit: 1 }))
      .events;
    expect(whole.head).toBe("começo do meio até o fim");
    for (const bad of [
      { kinds: ["note"] },
      { markerTypes: ["other"] },
      { before: { at: 1.5, id: 1 } },
      { aboveId: Number.NaN },
    ]) {
      await expect(registro.recentEvents(bad as never)).rejects.toBeInstanceOf(TypeError);
    }
  });

  it("continues where it stopped, for its limit, its walk or the size of the texts", async () => {
    const registro = await opened();
    const others = MEMORY_READ_WALK * 2 + 5;
    await registro.appendMany([
      said("segunda"),
      ...Array.from({ length: others }, (_, index) => result(`saída ${index}`)),
      said("última"),
    ]);
    // Every event at one instant: the order is the id's, across pages too.
    const instant = NOON + 90_000_000;
    await registro.appendMany([1, 2, 3, 4, 5].map(() => said("junto", { at: instant })));
    const last = others + 3;
    const expected = [5, 4, 3, 2, 1].map((step) => last + step).concat(last, 2, 1);
    const query = { actors: ["person" as const] };
    expect(await pages(registro, { ...query, limit: 2 })).toMatchObject({ found: expected });
    const walked = await pages(registro, query);
    expect(walked).toEqual({ found: expected, count: 3 });
    const everything = await pages(registro, { limit: MEMORY_READ_LIMIT_MAX, headChars: 0 });
    expect(everything.found).toHaveLength(last + 5);
    expect(new Set(everything.found).size).toBe(last + 5);

    const big = await openStore().registro("scout");
    await big.appendMany([1, 2, 3, 4].map(() => said("é".repeat(300_000))));
    // 600,000 bytes each: one fits, two do not, and one is always returned.
    const page = await big.recentEvents();
    expect(page.events.map(({ id }) => id)).toEqual([4]);
    expect(await pages(big, {})).toEqual({ found: [4, 3, 2, 1], count: 4 });
  });

  it("goes by the order of recording when asked, whatever the times say", async () => {
    const registro = await opened();
    const day = 86_400_000;
    await registro.appendMany([
      marker("compaction", "a", { at: NOON + 9 * day }),
      said("relógio adiantado", { at: NOON + 10 * day }),
      said("relógio certo", { at: NOON + 1 }),
      marker("provider_stopped", "b", { at: NOON + 2 }),
    ]);
    const order = "recorded" as const;
    const markerTypes = ["compaction", "provider_stopped"] as const;
    expect((await pages(registro, {})).found).toEqual([3, 2, 1, 5, 4]);
    expect((await pages(registro, { order: "time" })).found).toEqual([3, 2, 1, 5, 4]);
    expect((await pages(registro, { order })).found).toEqual([5, 4, 3, 2, 1]);
    expect((await pages(registro, { order, limit: 1 })).found).toEqual([5, 4, 3, 2, 1]);
    expect((await pages(registro, { markerTypes })).found).toEqual([2, 5]);
    expect((await pages(registro, { markerTypes, order, limit: 1 })).found).toEqual([5, 2]);
    // Only the id of a position counts.
    const after = { at: 0, id: 2 };
    expect((await pages(registro, { order, after })).found).toEqual([5, 4, 3]);
    expect((await pages(registro, { order, after, markerTypes })).found).toEqual([5]);
    await expect(registro.recentEvents({ order: "at" as never })).rejects.toBeInstanceOf(TypeError);

    // It is bounded like the other: the same pages, none twice and none left out.
    await registro.appendMany(
      Array.from({ length: MEMORY_READ_WALK * 2 }, (_, index) => result(`saída ${index}`)),
    );
    const query = { order, actors: ["person" as const] };
    expect(await pages(registro, query)).toEqual({ found: [4, 3, 1], count: 3 });
    expect(await pages(registro, { ...query, after })).toEqual({ found: [4, 3], count: 3 });
    const everything = await pages(registro, { order, limit: MEMORY_READ_LIMIT_MAX });
    expect(everything.found).toEqual(
      Array.from(
        { length: MEMORY_READ_WALK * 2 + 5 },
        (_, index) => MEMORY_READ_WALK * 2 + 5 - index,
      ),
    );
  });

  it("finds markers by type without passing over the other events", async () => {
    const registro = await opened();
    await registro.appendMany([
      marker("compaction", "a"),
      marker("session_started", "b"),
      marker("app_restarted", "c"),
      ...Array.from({ length: MEMORY_READ_WALK + 5 }, (_, index) => result(`saída ${index}`)),
      marker("compaction", "d", { origin: "import" }),
      marker("provider_stopped", "e"),
    ]);
    const last = await registro.lastEventId();
    const ids = async (query: Parameters<Registro["recentEvents"]>[0]) =>
      (await registro.recentEvents(query)).events.map(({ id }) => id);
    const interrupting = ["compaction", "app_restarted", "provider_stopped"] as const;
    expect(await ids({ markerTypes: interrupting })).toEqual([last, last - 1, 4, 2]);
    expect(await ids({ markerTypes: interrupting, origins: ["live"] })).toEqual([last, 4, 2]);
    expect(await ids({ markerTypes: interrupting, aboveId: 4 })).toEqual([last, last - 1]);
    expect(await pages(registro, { markerTypes: interrupting, limit: 1 })).toMatchObject({
      found: [last, last - 1, 4, 2],
    });
    expect(MEMORY_MARKER_TYPES).toContain("app_restarted");
    expect(MEMORY_MARKER_TYPES).toContain("provider_stopped");
  });

  it("reads what was recorded after an event, bounded, and says how far it looked", async () => {
    const registro = await openStore().registro("chief");
    expect(await registro.lastEventId()).toBe(0);
    expect(await registro.eventsAfter({ id: 0 })).toEqual({ events: [], through: 0, more: false });
    // Recorded in this order, whatever their times.
    await registro.appendMany([
      said("a".repeat(10), { at: NOON + 9_000 }),
      said("b".repeat(10), { at: NOON }),
      result("ignorado"),
      said("c".repeat(10)),
      result("ignorado também"),
    ]);
    const read = async (query: Parameters<Registro["eventsAfter"]>[0]) => {
      const { events, ...rest } = await registro.eventsAfter({ kinds: ["message"], ...query });
      return { ids: events.map(({ id }) => id), ...rest };
    };
    expect(await read({ id: 0 })).toEqual({ ids: [1, 2, 4], through: 5, more: false });
    expect(await read({ id: 0, limit: 2 })).toEqual({ ids: [1, 2], through: 2, more: true });
    expect(await read({ id: 2 })).toEqual({ ids: [4], through: 5, more: false });
    expect(await read({ id: 0, maxChars: 25 })).toEqual({ ids: [1, 2], through: 2, more: true });
    expect(await read({ id: 0, maxChars: 5 })).toEqual({ ids: [1], through: 1, more: true });
    expect(await read({ id: 0, maxChars: 12, headChars: 4 })).toMatchObject({ ids: [1, 2, 4] });
    expect(await read({ id: 5 })).toEqual({ ids: [], through: 5, more: false });
    expect(await read({ id: 99 })).toEqual({ ids: [], through: 99, more: false });
    await registro.appendMany(
      Array.from({ length: MEMORY_READ_WALK }, (_, index) => result(`saída ${index}`)),
    );
    expect(await read({ id: 0, origins: ["seed"] })).toEqual({
      ids: [],
      through: MEMORY_READ_WALK,
      more: true,
    });
  });

  it("finds events by id and by key", async () => {
    const registro = await opened();
    const { id } = await registro.append(
      said("{}", { ...result("{}"), key: toolCallKey("t1", "x"), visibility: "trace" }),
    );
    expect((await registro.eventsByIds([id, 99, 1, 1.5])).map((event) => event.id)).toEqual([
      id,
      1,
    ]);
    expect((await registro.eventsByIds([1]))[0].text).toBe("O teto do projeto é R$ 35 mil");
    expect(await registro.eventId(toolCallKey("t1", "x"))).toBe(id);
    expect(await registro.eventId("nada")).toBeNull();
    await expect(
      registro.eventsByIds(Array(MEMORY_READ_LIMIT_MAX + 1).fill(1)),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("is served by an index in every read, and never sorts the record", async () => {
    const prepared = vi.spyOn(DatabaseSync.prototype, "prepare");
    const registro = await opened();
    await write(registro, created(1));
    prepared.mockClear();
    const position = { at: NOON, id: 1 };
    await registro.recentEvents({ before: position, after: { at: 0, id: 0 }, kinds: ["message"] });
    await registro.recentEvents({ markerTypes: ["compaction"], before: position, aboveId: 1 });
    const order = "recorded" as const;
    await registro.recentEvents({ order, before: position, after: position, kinds: ["message"] });
    await registro.recentEvents({ order, markerTypes: ["compaction"], before: position });
    await registro.eventsAfter({ id: 0, actors: ["person"] });
    await registro.eventsByIds([1]);
    await registro.eventId("x");
    await registro.lastEventId();
    await registro.notes();
    const statements = [...new Set(prepared.mock.calls.map(([sql]) => sql))].filter((sql) =>
      /\bevents\b/.test(sql),
    );
    prepared.mockRestore();
    const plans = direct((db) =>
      statements.map((sql) =>
        db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...Array(sql.split("?").length - 1).fill(1))
          .map((step) => String(step.detail))
          .join("; "),
      ),
    );
    expect(plans.length).toBeGreaterThanOrEqual(7);
    for (const plan of plans) {
      // The only full pass is over the notes' own sources, never over the events.
      expect(plan).not.toMatch(/SCAN e\b/);
      expect(plan).toMatch(/SEARCH/);
    }
    const planOf = (part: string) => plans[statements.findIndex((sql) => sql.includes(part))];
    expect(planOf("ORDER BY e.at DESC")).toMatch(/USING INDEX events_at/);
    expect(planOf("ORDER BY e.at DESC")).not.toMatch(/TEMP B-TREE/);
    expect(planOf("ORDER BY +e.at")).toMatch(/USING INDEX sqlite_autoindex_events_1 \(key/);
    expect(planOf("ORDER BY e.seq DESC")).toMatch(/^SEARCH e USING INTEGER PRIMARY KEY/);
    expect(planOf("ORDER BY e.seq DESC")).not.toMatch(/TEMP B-TREE/);
    expect(planOf("ORDER BY +e.seq")).toMatch(/USING INDEX sqlite_autoindex_events_1 \(key/);
    expect(planOf("OFFSET")).toMatch(/USING COVERING INDEX events_at/);
  });

  it("gives a notice all it needs within 50 ms, with 20,000 events of 2,000 characters", async () => {
    const store = openStore();
    const registro = await store.registro("chief");
    const filler = "palavra do registro ".repeat(100);
    const batch: MemoryEventInput[] = [];
    for (let index = 0; index < 20_000; index += 1) {
      const turnId = `turn-${Math.floor(index / 40)}`;
      const callId = `c${index}`;
      const step = index % 40;
      if (step === 0) batch.push(said(`${filler.slice(0, 1_990)} ${index}`, { turnId }));
      else if (step === 39) {
        batch.push(said(filler, { kind: "answer", actor: "agent", turnId }));
      } else if (step % 2) {
        batch.push(
          said(filler, {
            key: toolCallKey(turnId, callId),
            kind: "tool_call",
            actor: "agent",
            tool: "shell",
            turnId,
            callId,
          }),
        );
      } else {
        batch.push(result(filler, { key: toolResultKey(turnId, `c${index - 1}`), turnId }));
      }
      if (index % 4_000 === 3_999) batch.push(marker("app_restarted", `run-${index}`));
    }
    await registro.appendMany(batch);
    await write(registro, ...Array.from({ length: 200 }, () => created(1)));

    const times: Record<string, number[]> = {};
    const timed = async <T>(name: string, read: () => Promise<T>): Promise<T> => {
      const started = performance.now();
      const value = await read();
      times[name] = [...(times[name] ?? []), performance.now() - started];
      return value;
    };
    for (let round = 0; round < 7; round += 1) {
      // The first round reads a record just opened, as a turn after a start does.
      if (round === 0) await store.close();
      const open = await store.registro("chief");
      const total = performance.now();
      const pending = await timed("pending markers", () =>
        open.recentEvents({ markerTypes: ["app_restarted", "compaction"], origins: ["live"] }),
      );
      expect(pending.events).toHaveLength(5);
      const requests = await timed("8 newest requests", () =>
        open.recentEvents({ kinds: ["message"], actors: ["person"], limit: 8, headChars: 800 }),
      );
      expect(requests.events).toHaveLength(8);
      const actions = await timed("calls and results since the 8th", () =>
        open.recentEvents({
          kinds: ["tool_call", "tool_result"],
          after: requests.events[7],
          limit: MEMORY_READ_LIMIT_MAX,
          headChars: 110,
        }),
      );
      expect(actions.events).toHaveLength(8 * 38);
      const [answer] = (
        await timed("last answer", () =>
          open.recentEvents({ kinds: ["answer"], limit: 1, headChars: 0, tailChars: 300 }),
        )
      ).events;
      expect(answer.tail).toHaveLength(300);
      expect(await timed("notes", () => open.notes())).toHaveLength(200);
      await timed("highest id", () => open.lastEventId());
      times.total = [...(times.total ?? []), performance.now() - total];
      await timed("one whole walk that finds nothing", () =>
        open.recentEvents({ actors: [MEMORY_ACTORS[5]] }),
      );
    }
    if (process.env.OPENBOT_SHOW_READ_TIMES) {
      const { page_count: count, page_size: size } = direct((db) => ({
        ...db.prepare("PRAGMA page_count").get(),
        ...db.prepare("PRAGMA page_size").get(),
      })) as Record<string, number>;
      console.log(`record: ${((count * size) / 1_048_576).toFixed(1)} MiB`);
      for (const [name, values] of Object.entries(times)) {
        const sorted = values.slice(1).sort((left, right) => left - right);
        console.log(`${name}: first ${values[0].toFixed(2)} ms, median ${sorted[3].toFixed(2)} ms`);
      }
    }
    // The best round: the others also hold what else the machine was doing.
    expect(Math.min(...times.total)).toBeLessThan(50);
  }, 60_000);
});
