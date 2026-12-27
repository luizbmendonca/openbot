// @vitest-environment node
import { once } from "node:events";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isMemoryTime,
  MEMORY_TIME_MAX,
  type MemoryEventInput,
  markerKey,
  memoryTypeOf,
  messageKey,
  normalizeMemoryEvent,
  promptKey,
  toolCallKey,
  toolResultKey,
  visibilityFor,
} from "./events";
import {
  copyRegistro,
  MEMORY_INDEXED_CHARS,
  MEMORY_INDEXED_JSON_LEVELS,
  MEMORY_NEIGHBOUR_EXCERPT_CHARS,
  MEMORY_OPEN_CHARS,
  MEMORY_OPEN_NEIGHBOURS_MAX,
  MEMORY_QUERY_TERMS,
  MEMORY_SEARCH_EXCERPT_CHARS,
  MEMORY_SEARCH_LIMIT,
  MEMORY_STATE_FILE,
  MEMORY_STATE_VERSION,
  MEMORY_TIMELINE_EXCERPT_CHARS,
  MemoryStore,
  MemoryUnavailableError,
  type Registro,
  registroPath,
} from "./registro";

/** 2026-12-19 12:00 UTC. */
const NOON = Date.UTC(2026, 11, 19, 12);
const MINUTE = 60_000;

let root: string;
let stores: MemoryStore[];
let sequence: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-memory-"));
  stores = [];
  sequence = 0;
});

afterEach(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function openStore(userDataPath = root): MemoryStore {
  const store = new MemoryStore(userDataPath);
  stores.push(store);
  return store;
}

/** A searchable message from the person, one minute after the previous one. */
function said(text: string, overrides: Partial<MemoryEventInput> = {}): MemoryEventInput {
  sequence += 1;
  return {
    key: messageKey(`m${sequence}`),
    at: NOON + sequence * MINUTE,
    kind: "message",
    actor: "person",
    visibility: "search",
    text,
    ...overrides,
  };
}

async function texts(registro: Registro): Promise<string[]> {
  return (await registro.events()).map((event) => event.text);
}

async function listing(folder: string): Promise<string[]> {
  return (await readdir(folder)).sort();
}

/** Runs statements on a registro file through a connection of the test's own. */
function direct<T>(path: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** The ids the full-text index holds, read from the file. */
function indexedIds(path: string): number[] {
  return direct(path, (db) =>
    db
      .prepare("SELECT id FROM events_fts_docsize ORDER BY id")
      .all()
      .map((row) => Number(row.id)),
  );
}

/** Half of a surrogate pair on its own: a text that holds one is not well formed. */
const LONE_SURROGATE = /\p{Cs}/u;

/** A JSON text as an ASCII-only encoder writes it: every other character as a `\u` escape. */
function ascii(json: string): string {
  return json.replace(
    /[\u0080-\uffff]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

describe("runtime", () => {
  it("loads node:sqlite with FTS5 and diacritic folding under the repository vitest config", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, visibility TEXT, text TEXT);
        CREATE VIEW events_search AS SELECT seq, substr(text, 1, 200000) AS body
          FROM events WHERE visibility = 'search';
        CREATE VIRTUAL TABLE events_fts USING fts5(body, content='events_search',
          content_rowid='seq', tokenize="unicode61 remove_diacritics 2");`);
      const added = db
        .prepare("INSERT INTO events (visibility, text) VALUES ('search', ?)")
        .run("Licitação 2026/001.234-5");
      db.prepare(
        "INSERT INTO events_fts (rowid, body) SELECT seq, body FROM events_search WHERE seq = ?",
      ).run(added.lastInsertRowid);
      const hits = db
        .prepare("SELECT rowid FROM events_fts WHERE events_fts MATCH ?")
        .all('"licitacao"');
      expect(hits).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});

describe("events", () => {
  it("builds the keys of the event model", () => {
    expect(messageKey("delivery-1")).toBe("msg:delivery-1");
    expect(promptKey(7, "q")).toBe("prompt:7:q");
    expect(promptKey("req", "a")).toBe("prompt:req:a");
    expect(toolCallKey("turn-1", "call-9")).toBe("tc:turn-1:call-9");
    expect(toolResultKey("turn-1", "call-9")).toBe("tr:turn-1:call-9");
    expect(markerKey("provider_switch", "2026-12-19T12:00:00.000Z")).toBe(
      "mk:provider_switch:2026-12-19T12:00:00.000Z",
    );
  });

  it("gives markers and memory-tool traffic their visibility", () => {
    expect(visibilityFor("message")).toBe("search");
    expect(visibilityFor("answer")).toBe("search");
    expect(visibilityFor("tool_result")).toBe("search");
    expect(visibilityFor("tool_call", { memoryTool: true })).toBe("trace");
    expect(visibilityFor("tool_result", { memoryTool: true })).toBe("trace");
    expect(visibilityFor("marker")).toBe("timeline");
    expect(visibilityFor("message", { memoryTool: true })).toBe("search");
    // A notebook tool's own call and result show in timelines, and a search never returns them.
    expect(visibilityFor("tool_call", { notebookTool: true })).toBe("timeline");
    expect(visibilityFor("tool_result", { notebookTool: true })).toBe("timeline");
    expect(visibilityFor("message", { notebookTool: true })).toBe("search");
  });

  it("never counts another agent, a routine or research as the person", () => {
    expect(memoryTypeOf({ kind: "message", actor: "person" })).toBe("person");
    expect(memoryTypeOf({ kind: "message", actor: "other_agent" })).toBe("other");
    expect(memoryTypeOf({ kind: "message", actor: "routine" })).toBe("other");
    expect(memoryTypeOf({ kind: "message", actor: "research" })).toBe("other");
    expect(memoryTypeOf({ kind: "answer", actor: "agent" })).toBe("agent");
    expect(memoryTypeOf({ kind: "tool_call", actor: "agent" })).toBe("tool");
    expect(memoryTypeOf({ kind: "tool_result", actor: "tool" })).toBe("tool");
    expect(memoryTypeOf({ kind: "marker", actor: "bastion" })).toBeNull();
  });
});

describe("MemoryStore", () => {
  it("keeps one WAL database per agent and writes the version file", async () => {
    const store = openStore();
    const chief = await store.registro("chief");
    await chief.append(said("Só o chief ouviu isto: jacarandá."));
    const scout = await store.registro("scout");

    const path = registroPath(root, "chief");
    expect(path).toBe(join(root, "memory", "chief", "registro.sqlite"));
    expect(await listing(dirname(path))).toEqual([
      "registro.sqlite",
      "registro.sqlite-shm",
      "registro.sqlite-wal",
    ]);
    expect(await readFile(join(root, MEMORY_STATE_FILE), "utf8")).toBe('{"version":1}\n');
    expect(MEMORY_STATE_VERSION).toBe(1);
    // Each agent reads its own conversation only.
    expect((await chief.search({ query: "jacaranda" })).total).toBe(1);
    expect((await scout.search({ query: "jacaranda" })).total).toBe(0);
    expect(await store.registro("chief")).toBe(chief);

    await store.close();
    // Closed: the log is folded into the file, which keeps the write-ahead format and version 1.
    expect(await listing(dirname(path))).toEqual(["registro.sqlite"]);
    const header = await readFile(path);
    expect([header[18], header[19]]).toEqual([2, 2]);
    expect(header.readInt32BE(60)).toBe(1);
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(dirname(path))).mode & 0o777).toBe(0o700);
    }
  });

  it("keeps everything across a reopen", async () => {
    const first = openStore();
    const before = await first.registro("chief");
    const added = await before.append(said("O contrato vence em março."));
    await before.append(said("Anotado.", { kind: "answer", actor: "agent" }));
    await before.setMeta("import", "done");
    await first.close();

    const after = await openStore().registro("chief");
    expect(await texts(after)).toEqual(["O contrato vence em março.", "Anotado."]);
    expect((await after.search({ query: "contrato" })).hits[0]?.id).toBe(added.id);
    expect(await after.getMeta("import")).toBe("done");
    expect(await after.getMeta("missing")).toBeNull();
    // A key recorded before the restart is still taken.
    expect(await after.append({ ...said("Outra coisa."), key: messageKey("m1") })).toEqual({
      id: added.id,
      added: false,
    });
  });

  it("stops a record handed out before a close, and opens it again on the next use", async () => {
    const store = openStore();
    const stale = await store.registro("chief");
    await stale.append(said("antes"));
    await store.close();
    await expect(stale.append(said("depois"))).rejects.toMatchObject({
      name: "MemoryUnavailableError",
      code: "closed",
    });
    await expect(stale.search({ query: "antes" })).rejects.toBeInstanceOf(MemoryUnavailableError);
    expect(await texts(await store.registro("chief"))).toEqual(["antes"]);
  });

  it("deletes an agent's folder with its side files, and a reused id starts empty", async () => {
    const store = openStore();
    const chief = await store.registro("chief");
    await chief.append(said("para apagar"));
    const scout = await store.registro("scout");
    await scout.append(said("fica"));
    const folder = dirname(registroPath(root, "chief"));
    expect(await listing(folder)).toContain("registro.sqlite-wal");

    await store.delete("chief");
    expect(await listing(join(root, "memory"))).toEqual(["scout"]);
    await expect(chief.append(said("tarde demais"))).rejects.toMatchObject({ code: "closed" });
    expect(await texts(scout)).toEqual(["fica"]);

    const again = await store.registro("chief");
    expect(await texts(again)).toEqual([]);
    expect((await again.search({ query: "apagar" })).total).toBe(0);
    // Deleting what was never opened, or is not there, is fine.
    await store.close();
    await openStore().delete("chief");
    await openStore().delete("nobody");
    expect(await listing(join(root, "memory"))).toEqual(["scout"]);
  });

  it("deletes while the record is still opening, and opens a new one after", async () => {
    const store = openStore();
    const opening = store.registro("chief");
    const removal = store.delete("chief");
    const reopened = store.registro("chief");
    await removal;
    await expect((await opening).summary()).rejects.toMatchObject({ code: "closed" });
    expect(await (await reopened).summary()).toEqual({ entries: 0, firstAt: null, lastAt: null });
    // The new record was made after the old folder was gone, not inside it: it is on disk, and
    // what it records is there after a restart.
    await (await reopened).append(said("depois de apagar"));
    const folder = dirname(registroPath(root, "chief"));
    expect(await listing(folder)).toContain("registro.sqlite");
    await store.close();
    expect(await listing(folder)).toEqual(["registro.sqlite"]);
    expect(await texts(await openStore().registro("chief"))).toEqual(["depois de apagar"]);
  });

  it("sets its connection to wait briefly, to commit without the disk and to sort in memory", async () => {
    // The settings belong to the store's own connection: the test takes it from a call it makes.
    const exec = vi.spyOn(DatabaseSync.prototype, "exec");
    let used: unknown;
    try {
      const registro = await openStore().registro("chief");
      await registro.append(said("uma escrita"));
      used = exec.mock.contexts.at(-1);
      // One connection made every call: the one that began the write is the one that was set up.
      expect(new Set(exec.mock.contexts).size).toBe(1);
    } finally {
      exec.mockRestore();
    }
    if (!(used instanceof DatabaseSync)) throw new Error("the store made no call");
    const connection = used;
    const pragma = (name: string) => connection.prepare(`PRAGMA ${name}`).get();
    // A short wait for a lock another connection holds, instead of failing at once.
    expect(pragma("busy_timeout")).toEqual({ timeout: 200 });
    expect(pragma("journal_mode")).toEqual({ journal_mode: "wal" });
    // NORMAL: a commit does not wait for the disk.
    expect(pragma("synchronous")).toEqual({ synchronous: 1 });
    // MEMORY: no conversation text in a temporary file.
    expect(pragma("temp_store")).toEqual({ temp_store: 2 });
    // Reading order is an index, not a sort of the whole record; so is a turn's events.
    const columns = (index: string) =>
      connection
        .prepare(`PRAGMA index_info(${index})`)
        .all()
        .map((column) => column.name);
    expect(columns("events_at")).toEqual(["at", "seq"]);
    expect(columns("events_turn")).toEqual(["turn_id"]);
  });

  it("refuses an id that is not an agent id before touching the disk", async () => {
    const store = openStore();
    for (const id of ["../chief", "Chief", "", "a/b", ".", "a".repeat(65), "-a", "a b"]) {
      await expect(store.registro(id)).rejects.toThrow("Invalid bot id.");
      await expect(store.delete(id)).rejects.toThrow("Invalid bot id.");
      expect(() => registroPath(root, id)).toThrow("Invalid bot id.");
    }
    expect(await listing(root)).toEqual([]);
  });
});

describe("append", () => {
  it("records a key once: the first text stands", async () => {
    const registro = await openStore().registro("chief");
    const first = await registro.append(said("primeiro texto", { key: messageKey("d1") }));
    const second = await registro.append(said("segundo texto", { key: messageKey("d1") }));
    expect(first).toEqual({ id: first.id, added: true });
    expect(second).toEqual({ id: first.id, added: false });
    expect(await texts(registro)).toEqual(["primeiro texto"]);
    expect((await registro.search({ query: "segundo" })).total).toBe(0);
    expect((await registro.search({ query: "primeiro" })).total).toBe(1);
    // A refused event takes no id.
    const next = await registro.append(said("terceiro"));
    expect(next.id).toBe(first.id + 1);
  });

  it("stores in call order even when the caller does not wait", async () => {
    const registro = await openStore().registro("chief");
    const pending = [
      registro.append(said("um", { at: NOON })),
      registro.append(said("dois", { at: NOON })),
      registro.append(said("três", { at: NOON })),
    ];
    // Already written when append returns.
    expect(await texts(registro)).toEqual(["um", "dois", "três"]);
    const ids = (await Promise.all(pending)).map((result) => result.id);
    expect(ids).toEqual([...ids].sort((left, right) => left - right));
  });

  it("reads in (at, id) order when an older event arrives later", async () => {
    const registro = await openStore().registro("chief");
    await registro.append(said("terceira", { at: NOON + 3 * MINUTE }));
    await registro.append(said("primeira", { at: NOON + 1 * MINUTE }));
    await registro.append(said("segunda", { at: NOON + 2 * MINUTE }));
    await registro.append(said("segunda, mesmo instante", { at: NOON + 2 * MINUTE }));
    const order = ["primeira", "segunda", "segunda, mesmo instante", "terceira"];
    expect(await texts(registro)).toEqual(order);
    const page = await registro.timeline();
    expect(page?.entries.map((entry) => entry.excerpt)).toEqual(order);
    const opened = await registro.open({ id: page?.entries[1]?.id ?? 0 });
    expect(opened?.before.map((entry) => entry.excerpt)).toEqual(["primeira"]);
    expect(opened?.after.map((entry) => entry.excerpt)).toEqual([
      "segunda, mesmo instante",
      "terceira",
    ]);
  });

  it("keeps every field of an event", async () => {
    const registro = await openStore().registro("chief");
    const { id } = await registro.append({
      key: toolResultKey("turn-1", "call-1"),
      at: NOON + 0.9,
      kind: "tool_result",
      actor: "tool",
      visibility: "search",
      origin: "import",
      turnId: "turn-1",
      callId: "call-1",
      tool: "portal.consultar",
      provider: "codex",
      text: '{"protocolo":"2026/001.234-5"}',
      meta: { status: "ok", sentAt: "2026-12-19T12:00:00.000Z", nested: { n: 1 } },
    });
    expect(await registro.events()).toEqual([
      {
        id,
        key: "tr:turn-1:call-1",
        at: NOON,
        kind: "tool_result",
        actor: "tool",
        visibility: "search",
        origin: "import",
        turnId: "turn-1",
        callId: "call-1",
        tool: "portal.consultar",
        provider: "codex",
        meta: { status: "ok", sentAt: "2026-12-19T12:00:00.000Z", nested: { n: 1 } },
        length: 30,
        text: '{"protocolo":"2026/001.234-5"}',
      },
    ]);
    const plain = await registro.append(said(""));
    expect((await registro.events()).find((event) => event.id === plain.id)).toMatchObject({
      origin: "live",
      turnId: null,
      callId: null,
      tool: null,
      provider: null,
      meta: {},
      length: 0,
      text: "",
    });
  });

  it("keeps what follows a character the database cannot hold", async () => {
    const registro = await openStore().registro("chief");
    // SQLite reads a text only up to a NUL; half of a surrogate pair cannot be encoded.
    const text = "antes do nulo\u0000depois do nulo: jequitibá \uD83D fim";
    const kept = "antes do nulo\uFFFDdepois do nulo: jequitibá \uFFFD fim";
    const { id } = await registro.append(said(text, { key: "msg:a\u0000b", turnId: "t\u00001" }));
    expect(await registro.events()).toMatchObject([
      { id, key: "msg:a\uFFFDb", turnId: "t\uFFFD1", text: kept, length: kept.length },
    ]);
    expect((await registro.search({ query: "jequitiba" })).hits).toMatchObject([
      { id, excerpt: kept },
    ]);
    expect(await registro.open({ id })).toMatchObject({ text: kept, nextOffset: null });
    // The same key again is the same event.
    expect(await registro.append(said("outra", { key: "msg:a\u0000b" }))).toEqual({
      id,
      added: false,
    });
    expect((await registro.events({ turnId: "t\u00001" })).map((event) => event.id)).toEqual([id]);
    await registro.setMeta("marca", "a\u0000b");
    expect(await registro.getMeta("marca")).toBe("a\uFFFDb");
  });

  it("refuses a malformed event without writing anything", async () => {
    const registro = await openStore().registro("chief");
    const good = said("válido");
    const bad: Record<string, unknown>[] = [
      { ...good, key: "" },
      { ...good, at: Number.NaN },
      { ...good, at: "2026-12-19" },
      { ...good, kind: "note" },
      { ...good, actor: "user" },
      { ...good, visibility: "hidden" },
      { ...good, origin: "guess" },
      { ...good, text: undefined },
      { ...good, turnId: 7 },
      { ...good, meta: ["a"] },
      { ...good, meta: { big: 10n } },
    ];
    for (const event of bad) {
      await expect(registro.append(event as unknown as MemoryEventInput)).rejects.toBeInstanceOf(
        TypeError,
      );
    }
    // One bad event refuses the whole batch.
    await expect(
      registro.appendMany([said("a"), bad[3] as unknown as MemoryEventInput, said("b")]),
    ).rejects.toBeInstanceOf(TypeError);
    expect(await texts(registro)).toEqual([]);
    // The message names the field, never what it held.
    await expect(
      registro.append({ ...good, kind: "segredo" } as unknown as MemoryEventInput),
    ).rejects.toThrow("Invalid memory event kind.");
  });

  it("refuses a time it could not read back, and stays readable", async () => {
    const registro = await openStore().registro("chief");
    await registro.append(said("antes"));
    const good = said("válido");
    for (const at of [
      2 ** 53,
      2 ** 62,
      1e300,
      MEMORY_TIME_MAX + 1,
      -1,
      -0.1 - 1,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      "1797681600000",
      null,
      undefined,
      new Date(NOON),
      10n,
    ]) {
      expect(isMemoryTime(at)).toBe(false);
      const event = { ...good, at } as unknown as MemoryEventInput;
      await expect(registro.append(event)).rejects.toThrow(
        new TypeError("Invalid memory event time."),
      );
      // One such time refuses the whole batch.
      await expect(registro.appendMany([said("a"), event, said("b")])).rejects.toThrow(
        new TypeError("Invalid memory event time."),
      );
    }
    // Nothing was written, and every read still works: a time past 2^53, once stored, would
    // fail each of them for good.
    expect(await texts(registro)).toEqual(["antes"]);
    expect((await registro.timeline())?.entries).toHaveLength(1);
    expect((await registro.search({ query: "antes" })).total).toBe(1);
    expect(await registro.summary()).toMatchObject({ entries: 1 });

    // The first and the last instant a Date can hold, and the whole part of a fraction.
    const kept = await registro.appendMany([
      said("início de 1970", { at: 0 }),
      said("ainda 1970", { at: -0.5 }),
      said("último instante", { at: MEMORY_TIME_MAX }),
      said("fração no fim", { at: MEMORY_TIME_MAX + 0.5 }),
      said("fração", { at: NOON + 0.9 }),
    ]);
    expect(kept.every((result) => result.added)).toBe(true);
    for (const at of [0, -0.5, MEMORY_TIME_MAX, NOON + 0.9]) expect(isMemoryTime(at)).toBe(true);
    // The whole part of -0.5 is -0: an event has 0 instead, before it is stored as well.
    expect(Object.is(normalizeMemoryEvent(said("x", { at: -0.5 })).at, 0)).toBe(true);
    const times = new Map((await registro.events()).map((event) => [event.text, event.at]));
    expect(Object.is(times.get("início de 1970"), 0)).toBe(true);
    expect(Object.is(times.get("ainda 1970"), 0)).toBe(true);
    expect(times.get("último instante")).toBe(8_640_000_000_000_000);
    expect(times.get("fração no fim")).toBe(8_640_000_000_000_000);
    expect(times.get("fração")).toBe(NOON);
    expect(await registro.summary()).toEqual({
      entries: 6,
      firstAt: 0,
      lastAt: MEMORY_TIME_MAX,
    });
    expect(
      (await registro.timeline({ from: MEMORY_TIME_MAX }))?.entries.map((entry) => entry.excerpt),
    ).toEqual(["último instante", "fração no fim"]);
  });

  it("refuses a marker recorded as searchable", async () => {
    const registro = await openStore().registro("chief");
    const marker = (visibility: string): MemoryEventInput =>
      said("Compaction sucupira", {
        key: markerKey("compaction", `as-${visibility}`),
        kind: "marker",
        actor: "bastion",
        visibility: visibility as MemoryEventInput["visibility"],
      });
    await expect(registro.append(marker("search"))).rejects.toThrow(
      new TypeError("Invalid memory event visibility."),
    );
    await expect(
      registro.appendMany([said("a sucupira"), marker("search"), said("b sucupira")]),
    ).rejects.toThrow(new TypeError("Invalid memory event visibility."));
    expect(await texts(registro)).toEqual([]);
    // In a timeline, or as a trace, it is recorded; no search returns it.
    expect((await registro.append(marker("timeline"))).added).toBe(true);
    expect((await registro.append(marker("trace"))).added).toBe(true);
    expect((await registro.search({ query: "sucupira" })).total).toBe(0);
    expect((await registro.timeline())?.entries.map((entry) => entry.kind)).toEqual(["marker"]);
    // Only a marker is held to this: anything else may be kept out of search.
    const hidden = await registro.append(said("mensagem sucupira", { visibility: "timeline" }));
    expect(hidden.added).toBe(true);
    expect((await registro.search({ query: "sucupira" })).total).toBe(0);
  });

  it("writes nothing of a batch the database refuses, and goes on working", async () => {
    const store = openStore();
    const registro = await store.registro("chief");
    await registro.append(said("antes"));
    // The database refuses one key: a write that fails after the transaction began.
    direct(registroPath(root, "chief"), (db) =>
      db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON events WHEN new.key = 'msg:recusado'
        BEGIN SELECT RAISE(ABORT, 'refused'); END;`),
    );
    await expect(
      registro.appendMany([
        said("primeiro do lote"),
        said("recusado", { key: "msg:recusado" }),
        said("terceiro do lote"),
      ]),
    ).rejects.toMatchObject({ name: "MemoryUnavailableError", code: "io" });
    // All or nothing: the event written before the failure is gone with the rest.
    expect(await texts(registro)).toEqual(["antes"]);
    expect((await registro.search({ query: "lote" })).total).toBe(0);
    await expect(
      registro.append(said("recusado sozinho", { key: "msg:recusado" })),
    ).rejects.toMatchObject({ code: "io" });
    // No transaction was left open: the next writes are recorded and survive a restart.
    expect((await registro.append(said("depois"))).added).toBe(true);
    expect(
      (await registro.appendMany([said("lote novo um"), said("lote novo dois")])).map(
        (result) => result.added,
      ),
    ).toEqual([true, true]);
    await store.close();
    const reopened = await openStore().registro("chief");
    expect(await texts(reopened)).toEqual(["antes", "depois", "lote novo um", "lote novo dois"]);
    expect((await reopened.search({ query: "lote" })).total).toBe(2);
  });

  it("keeps the first event when another writer records the key at the last moment", async () => {
    const registro = await openStore().registro("chief");
    await registro.append(said("antes"));
    // Another writer, played by a trigger: it records the key after the store looked for it and
    // just before the store's own row would go in.
    direct(registroPath(root, "chief"), (db) =>
      db.exec(`CREATE TRIGGER race BEFORE INSERT ON events
        WHEN new.key = 'msg:corrida' AND new.origin = 'live'
        BEGIN
          INSERT INTO events (key, at, kind, actor, visibility, origin, text)
          VALUES ('msg:corrida', ${NOON}, 'message', 'person', 'search', 'import', 'do outro');
        END;`),
    );
    const mine = said("o meu", { key: "msg:corrida" });
    const result = await registro.append(mine);
    expect(result.added).toBe(false);
    const recorded = (await registro.events()).filter((event) => event.key === "msg:corrida");
    expect(recorded).toMatchObject([{ id: result.id, text: "do outro", origin: "import" }]);
    // In a batch as well, and the events around it are recorded.
    direct(registroPath(root, "chief"), (db) =>
      db.exec(`DROP TRIGGER race;
        CREATE TRIGGER race BEFORE INSERT ON events
        WHEN new.key = 'msg:corrida2' AND new.origin = 'live'
        BEGIN
          INSERT INTO events (key, at, kind, actor, visibility, origin, text)
          VALUES ('msg:corrida2', ${NOON}, 'message', 'person', 'search', 'import', 'do outro 2');
        END;`),
    );
    const batch = await registro.appendMany([
      said("lote antes"),
      said("o meu 2", { key: "msg:corrida2" }),
      said("lote depois"),
    ]);
    expect(batch.map((entry) => entry.added)).toEqual([true, false, true]);
    expect(await texts(registro)).toEqual(
      expect.arrayContaining(["antes", "do outro", "lote antes", "do outro 2", "lote depois"]),
    );
    expect(await texts(registro)).toHaveLength(5);
    expect((await registro.search({ query: "meu" })).total).toBe(0);
  });

  it("records a batch in one transaction, first key first", async () => {
    const registro = await openStore().registro("chief");
    const existing = await registro.append(said("já estava", { key: messageKey("old") }));
    const results = await registro.appendMany([
      said("novo um", { key: messageKey("n1") }),
      said("ignorado", { key: messageKey("old") }),
      said("novo dois", { key: messageKey("n2") }),
      said("repetido no lote", { key: messageKey("n1") }),
    ]);
    expect(results.map((result) => result.added)).toEqual([true, false, true, false]);
    expect(results[1]?.id).toBe(existing.id);
    expect(results[3]?.id).toBe(results[0]?.id);
    expect(await texts(registro)).toEqual(["já estava", "novo um", "novo dois"]);
    expect(await registro.appendMany([])).toEqual([]);
    // A batch of 500, as an import writes them.
    const batch = Array.from({ length: 500 }, (_, index) => said(`lote ${index} araucária`));
    expect((await registro.appendMany(batch)).every((result) => result.added)).toBe(true);
    expect((await registro.search({ query: "araucaria" })).total).toBe(500);
  });

  it("keeps a value beside the events", async () => {
    const registro = await openStore().registro("chief");
    expect(await registro.getMeta("import")).toBeNull();
    await registro.setMeta("import", "2026-12-19T12:00:00.000Z");
    await registro.setMeta("import", "2026-12-20T12:00:00.000Z");
    expect(await registro.getMeta("import")).toBe("2026-12-20T12:00:00.000Z");
    await expect(registro.setMeta("", "x")).rejects.toBeInstanceOf(TypeError);
    expect(await registro.summary()).toEqual({ entries: 0, firstAt: null, lastAt: null });
  });
});

describe("search", () => {
  it("finds a word whatever its accents and case", async () => {
    const registro = await openStore().registro("chief");
    const { id } = await registro.append(said("A Licitação do hospital foi publicada ontem."));
    await registro.append(said("Sem relação com o assunto."));
    for (const query of ["licitacao", "LICITAÇÃO", "Licitaçao", "licitação", "HOSPITAL"]) {
      const result = await registro.search({ query });
      expect(result.hits.map((hit) => hit.id)).toEqual([id]);
      expect(result).toMatchObject({ total: 1, matched: "all" });
    }
    // The other way around: an accent in the query, none in the text.
    const plain = await registro.append(said("a licitacao sem acento"));
    expect((await registro.search({ query: "licitação" })).hits.map((hit) => hit.id)).toEqual(
      expect.arrayContaining([id, plain.id]),
    );
    expect((await registro.search({ query: "inexistente" })).hits).toEqual([]);
  });

  it("returns the id, time, author and an excerpt around the match", async () => {
    const registro = await openStore().registro("chief");
    const filler = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(900);
    const text = `${filler}O protocolo da licitação é 2026/001.234-5, registrado no portal.\n\n${filler}`;
    const { id } = await registro.append({
      key: toolResultKey("turn-9", "call-3"),
      at: NOON,
      kind: "tool_result",
      actor: "tool",
      visibility: "search",
      turnId: "turn-9",
      callId: "call-3",
      tool: "portal.consultar",
      provider: "claude",
      text,
      meta: { status: "ok" },
    });
    const result = await registro.search({ query: "2026/001.234-5" });
    expect(result.terms).toEqual(["2026/001.234-5"]);
    expect(result.hits).toHaveLength(1);
    const hit = result.hits[0];
    expect(hit).toMatchObject({
      id,
      key: "tr:turn-9:call-3",
      at: NOON,
      kind: "tool_result",
      actor: "tool",
      tool: "portal.consultar",
      provider: "claude",
      turnId: "turn-9",
      meta: { status: "ok" },
      length: text.length,
    });
    expect(hit).not.toHaveProperty("text");
    expect(hit?.excerpt).toContain("O protocolo da licitação é 2026/001.234-5, registrado");
    expect(hit?.excerpt.length).toBeLessThanOrEqual(MEMORY_SEARCH_EXCERPT_CHARS);
    expect(hit?.excerpt.startsWith("…")).toBe(true);
    expect(hit?.excerpt.endsWith("…")).toBe(true);
    expect(hit?.excerpt).not.toContain("\n");
    // A short text is its own excerpt, on one line; each hit shows its own text.
    const short = await registro.append(said("  O número\n\né 2026/001.234-5.  "));
    const other = await registro.append(said("Protocolo 2026/001.234-5 confirmado."));
    const three = await registro.search({ query: '"2026/001.234-5"' });
    const excerpts = new Map(three.hits.map((entry) => [entry.id, entry.excerpt]));
    expect(excerpts.size).toBe(3);
    expect(excerpts.get(short.id)).toBe("O número é 2026/001.234-5.");
    expect(excerpts.get(other.id)).toBe("Protocolo 2026/001.234-5 confirmado.");
    expect(excerpts.get(id)).toBe(hit?.excerpt);
  });

  it("cuts the excerpt where the terms are found", async () => {
    const registro = await openStore().registro("chief");
    const filler = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(40);
    const excerptOf = async (text: string, query: string) => {
      const { id } = await registro.append(said(text));
      const result = await registro.search({ query, limit: 20 });
      const excerpt = result.hits.find((hit) => hit.id === id)?.excerpt;
      expect(excerpt?.length).toBeLessThanOrEqual(MEMORY_SEARCH_EXCERPT_CHARS);
      return excerpt ?? "";
    };

    // Whatever the accents and the case, on either side.
    const accented = await excerptOf(
      `${filler}A LICITAÇÃO do hospital saiu. ${filler}`,
      "licitacao",
    );
    expect(accented).toContain("elit. A LICITAÇÃO do hospital saiu. Lorem");
    expect(accented.startsWith("…") && accented.endsWith("…")).toBe(true);
    // An accent written as a separate character, as macOS writes file names.
    const decomposed = "A decisão do juiz".normalize("NFD");
    expect(await excerptOf(`${filler}${decomposed} veio. ${filler}`, "DECISÃO")).toContain(
      `${decomposed} veio.`,
    );
    // A phrase, across what separates its words, and a prefix.
    expect(
      await excerptOf(`${filler}Ação  de\ncobrança ajuizada. ${filler}`, '"acao de cobr"*'),
    ).toContain("Ação de cobrança ajuizada.");
    // A word inside another is not the word.
    expect(
      await excerptOf(
        `As preliminares vieram. ${filler}A liminar foi negada. ${filler}`,
        "liminar",
      ),
    ).toContain("A liminar foi negada.");

    // Where two terms meet, not where the first one stands alone.
    const together = await excerptOf(
      `O prazo foi citado. ${filler}A multa vence no prazo de dez dias. ${filler}`,
      "prazo multa",
    );
    expect(together).toContain("A multa vence no prazo de dez dias.");
    expect(together).not.toContain("O prazo foi citado.");

    // At either end of the text there is nothing to mark as cut.
    const atStart = await excerptOf(`Jacarandá é a primeira palavra. ${filler}`, "jacaranda");
    expect(atStart.startsWith("Jacarandá é a primeira palavra. Lorem")).toBe(true);
    expect(atStart.endsWith("…")).toBe(true);
    const atEnd = await excerptOf(`${filler}A última palavra é imbuia`, "imbuia");
    expect(atEnd.startsWith("…")).toBe(true);
    expect(atEnd.endsWith("elit. A última palavra é imbuia")).toBe(true);
    // Where the index and the excerpt read a character differently (the index takes an overline
    // for a separator), the excerpt is the start of the text.
    const unplaced = await excerptOf(`Começo do texto. ${filler}x\u0305jatobá no fim.`, "jatoba");
    expect(unplaced.startsWith("Começo do texto. Lorem")).toBe(true);
    expect(unplaced.endsWith("…")).toBe(true);
    // The text goes on after what is indexed.
    const cut = await excerptOf(`${"x ".repeat(99_990)}aroeira e ${"y ".repeat(50)}`, "aroeira");
    expect(cut).toMatch(/^… ?(?:x )+aroeira e (?:y )+y?…$/);
  });

  it("answers at once when a long text repeats the word thousands of times", async () => {
    const registro = await openStore().registro("chief");
    const list = JSON.stringify(
      Array.from({ length: 3_300 }, (_, index) => ({ status: "aberta", numero: index })),
    );
    const ids = [
      (await registro.append(said("ok\n".repeat(66_000)))).id,
      (await registro.append(said("0 ".repeat(100_000)))).id,
      (await registro.append(said(list))).id,
    ];
    // FTS5's own snippet() takes tens of seconds on these: this test would time out.
    const repeated = await registro.search({ query: "ok status 0" });
    expect(repeated).toMatchObject({ matched: "any", total: 3 });
    expect(repeated.hits.map((hit) => hit.id).sort((a, b) => a - b)).toEqual(ids);
    for (const hit of repeated.hits) {
      expect(hit.excerpt.length).toBeLessThanOrEqual(MEMORY_SEARCH_EXCERPT_CHARS);
      expect(hit.excerpt.endsWith("…")).toBe(true);
    }
    const listed = await registro.search({ query: "status" });
    expect(listed.hits[0]?.excerpt.startsWith('[{"status":"aberta","numero":0},')).toBe(true);
  });

  it("holds the period and type filters", async () => {
    const registro = await openStore().registro("chief");
    const at = (minute: number) => NOON + minute * MINUTE;
    const add = async (minute: number, extra: Partial<MemoryEventInput>) =>
      (await registro.append(said(`cedro ${minute}`, { at: at(minute), ...extra }))).id;
    const person = await add(1, {});
    const agent = await add(2, { kind: "answer", actor: "agent" });
    const call = await add(3, { kind: "tool_call", actor: "agent", tool: "portal" });
    const result = await add(4, { kind: "tool_result", actor: "tool", tool: "portal" });
    const teammate = await add(5, { actor: "other_agent" });
    const routine = await add(6, { actor: "routine" });
    const research = await add(7, { actor: "research" });
    const late = await add(8, {});

    const ids = async (query: Parameters<Registro["search"]>[0]) =>
      (await registro.search(query)).hits.map((hit) => hit.id).sort((a, b) => a - b);
    expect(await ids({ query: "cedro" })).toEqual([
      person,
      agent,
      call,
      result,
      teammate,
      routine,
      research,
      late,
    ]);
    expect(await ids({ query: "cedro", types: ["person"] })).toEqual([person, late]);
    expect(await ids({ query: "cedro", types: ["agent"] })).toEqual([agent]);
    expect(await ids({ query: "cedro", types: ["tool"] })).toEqual([call, result]);
    expect(await ids({ query: "cedro", types: ["other"] })).toEqual([teammate, routine, research]);
    expect(await ids({ query: "cedro", types: ["person", "agent", "person"] })).toEqual([
      person,
      agent,
      late,
    ]);
    expect(await ids({ query: "cedro", types: [] })).toHaveLength(8);
    // from is inclusive, to is exclusive.
    expect(await ids({ query: "cedro", from: at(2), to: at(4) })).toEqual([agent, call]);
    expect(await ids({ query: "cedro", from: at(8) })).toEqual([late]);
    expect(await ids({ query: "cedro", to: at(1) })).toEqual([]);
    expect(await ids({ query: "cedro", from: at(1), to: at(8), types: ["person"] })).toEqual([
      person,
    ]);
    const filtered = await registro.search({ query: "cedro", types: ["tool"], from: at(4) });
    expect(filtered).toMatchObject({ total: 1, matched: "all" });
    await expect(
      registro.search({ query: "cedro", types: ["marker"] as never }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(registro.search({ query: "cedro", from: Number.NaN })).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it("orders by relevance, then newest, within the limit", async () => {
    const registro = await openStore().registro("chief");
    const once = await registro.append(
      said("ipê uma vez numa frase bem mais comprida que as outras"),
    );
    const older = await registro.append(said("ipê ipê ipê"));
    const newer = await registro.append(said("ipê ipê ipê"));
    expect((await registro.search({ query: "ipe" })).hits.map((hit) => hit.id)).toEqual([
      newer.id,
      older.id,
      once.id,
    ]);
    await registro.appendMany(
      Array.from({ length: 30 }, (_, index) => said(`ipê número ${index}`)),
    );
    const byDefault = await registro.search({ query: "ipe" });
    expect(byDefault.hits).toHaveLength(8);
    expect(byDefault.total).toBe(33);
    expect((await registro.search({ query: "ipe", limit: 3 })).hits).toHaveLength(3);
    expect((await registro.search({ query: "ipe", limit: 500 })).hits).toHaveLength(20);
    expect((await registro.search({ query: "ipe", limit: 0 })).hits).toHaveLength(1);
    expect((await registro.search({ query: "ipe", limit: Number.NaN })).hits).toHaveLength(8);
  });

  it("puts a better match before a newer one", async () => {
    const registro = await openStore().registro("chief");
    const strong = await registro.append(said("ipê ipê ipê ipê", { at: NOON }));
    const weak = await registro.append(
      said(
        "uma frase bem comprida que só menciona ipê uma vez entre muitas outras palavras sem relação",
        { at: NOON + 60 * MINUTE },
      ),
    );
    expect((await registro.search({ query: "ipe" })).hits.map((hit) => hit.id)).toEqual([
      strong.id,
      weak.id,
    ]);
  });

  it("counts every match within the filters when the page is full", async () => {
    const registro = await openStore().registro("chief");
    const at = (index: number) => NOON + index * MINUTE;
    await registro.appendMany(
      Array.from({ length: 40 }, (_, index) =>
        said(`cedro ${index}`, {
          at: at(index),
          ...(index % 2 === 1 ? { kind: "answer" as const, actor: "agent" as const } : {}),
        }),
      ),
    );
    const totals = async (query: Parameters<Registro["search"]>[0]) => {
      const result = await registro.search(query);
      return { total: result.total, hits: result.hits.length, matched: result.matched };
    };
    const full = MEMORY_SEARCH_LIMIT;
    expect(await totals({ query: "cedro" })).toEqual({ total: 40, hits: full, matched: "all" });
    // A full page under a filter: the total is what the filter leaves, not what the index holds.
    expect(await totals({ query: "cedro", types: ["person"] })).toEqual({
      total: 20,
      hits: full,
      matched: "all",
    });
    expect(await totals({ query: "cedro", from: at(10), to: at(30) })).toEqual({
      total: 20,
      hits: full,
      matched: "all",
    });
    expect(
      await totals({ query: "cedro", types: ["agent"], from: at(10), to: at(30), limit: 3 }),
    ).toEqual({ total: 10, hits: 3, matched: "all" });
    // The same when the search fell back to any term.
    expect(await totals({ query: "cedro inexistente", types: ["person"], limit: 2 })).toEqual({
      total: 20,
      hits: 2,
      matched: "any",
    });
  });

  it("takes a period bound between two milliseconds exactly", async () => {
    const registro = await openStore().registro("chief");
    const first = (await registro.append(said("angico um", { at: NOON }))).id;
    const second = (await registro.append(said("angico dois", { at: NOON + 1 }))).id;
    const ids = async (period: { from?: number; to?: number }) => ({
      search: (await registro.search({ query: "angico", ...period })).hits
        .map((hit) => hit.id)
        .sort((a, b) => a - b),
      timeline: (await registro.timeline(period))?.entries.map((entry) => entry.id),
      events: (await registro.events(period)).map((event) => event.id),
    });
    const all = (list: number[]) => ({ search: list, timeline: list, events: list });
    // NOON is before NOON + 0.5 and NOON + 1 is after it, whichever end the bound is.
    expect(await ids({ from: NOON + 0.5 })).toEqual(all([second]));
    expect(await ids({ to: NOON + 0.5 })).toEqual(all([first]));
    expect(await ids({ from: NOON - 0.5, to: NOON + 0.5 })).toEqual(all([first]));
    expect(await ids({ from: NOON + 0.5, to: NOON + 1.5 })).toEqual(all([second]));
    expect(await ids({ from: NOON + 0.25, to: NOON + 0.75 })).toEqual(all([]));
    expect(await ids({ from: NOON, to: NOON + 1 })).toEqual(all([first]));
  });

  it("matches every term, and says so when it falls back to any term", async () => {
    const registro = await openStore().registro("chief");
    const both = await registro.append(said("O prazo da multa termina sexta."));
    const prazo = await registro.append(said("Qual é o prazo?"));
    const multa = await registro.append(said("A multa é de dez por cento."));

    const all = await registro.search({ query: "prazo multa" });
    expect(all).toMatchObject({ matched: "all", total: 1, terms: ["prazo", "multa"] });
    expect(all.hits.map((hit) => hit.id)).toEqual([both.id]);

    const any = await registro.search({ query: "prazo rescisão" });
    expect(any).toMatchObject({ matched: "any", total: 2, terms: ["prazo", "rescisão"] });
    expect(any.hits.map((hit) => hit.id).sort((a, b) => a - b)).toEqual([both.id, prazo.id]);

    // The fallback stays inside the filters.
    const filtered = await registro.search({
      query: "multa rescisão",
      from: multa.id ? NOON + 3 * MINUTE : 0,
    });
    expect(filtered).toMatchObject({ matched: "any", total: 1 });
    expect(filtered.hits.map((hit) => hit.id)).toEqual([multa.id]);

    // One term, or one phrase, has nothing to fall back to.
    expect(await registro.search({ query: "rescisão" })).toMatchObject({
      matched: "all",
      total: 0,
      hits: [],
    });
    expect(await registro.search({ query: '"prazo rescisão"' })).toMatchObject({
      matched: "all",
      total: 0,
      terms: ["prazo rescisão"],
    });
    expect(await registro.search({ query: "nada disto" })).toMatchObject({
      matched: "all",
      total: 0,
    });
  });

  it("counts, within the filters, the events that hold only some of the terms", async () => {
    const registro = await openStore().registro("chief");
    const at = (index: number) => NOON + index * MINUTE;
    await registro.appendMany([
      said("ipê roxo na praça", { at: at(0) }),
      said("ipê amarelo", { at: at(1) }),
      said("muro roxo", { at: at(2), kind: "answer", actor: "agent" }),
      said("roxo de ipê", { at: at(3) }),
      said("ipê branco", { at: at(4) }),
      said("ipê roxo só no rastro", { at: at(5), visibility: "trace" }),
    ]);
    const partial = async (query: Parameters<Registro["search"]>[0]) =>
      (await registro.search(query)).partial;
    expect(await partial({ query: "ipê roxo" })).toBe(3);
    // The same whatever the size of the page.
    expect(await partial({ query: "ipê roxo", limit: 1 })).toBe(3);
    expect(await partial({ query: "ipê roxo", types: ["person"] })).toBe(2);
    expect(await partial({ query: "ipê roxo", from: at(2) })).toBe(2);
    expect(await partial({ query: "ipê roxo", to: at(3), types: ["agent", "person"] })).toBe(2);
    // As many hold any of the terms as hold them all.
    expect(await partial({ query: "ipê roxo", to: at(1) })).toBe(0);
    // Words between quotation marks are one term.
    expect(await partial({ query: '"ipê roxo"' })).toBeUndefined();
    expect(await partial({ query: '"ipê roxo" praça' })).toBe(0);
    expect(await partial({ query: '"roxo de" ipê' })).toBe(3);
    // Nothing to count: one term, or no event with every term.
    expect(await partial({ query: "ipê" })).toBeUndefined();
    expect(await partial({ query: "ipê ausente" })).toBeUndefined();
    expect(await partial({ query: "nada disto" })).toBeUndefined();
  });

  it("counts, outside the filters, the events that match, and one of them can be left out", async () => {
    const registro = await openStore().registro("chief");
    const at = (index: number) => NOON + index * MINUTE;
    const asking = said("roxo de ipê", { at: at(3) });
    await registro.appendMany([
      said("ipê roxo na praça", { at: at(0) }),
      said("ipê amarelo", { at: at(1) }),
      said("ipê roxo", { at: at(2), kind: "answer", actor: "agent" }),
      asking,
      said("ipê roxo só no rastro", { at: at(4), visibility: "trace" }),
    ]);
    const outside = async (query: Parameters<Registro["search"]>[0]) => {
      const { hits, total, matched, partial } = await registro.search({ ...query, outside: true });
      expect(hits).toEqual([]);
      expect(partial).toBeUndefined();
      return [total, matched];
    };
    expect(await outside({ query: "ipê roxo", to: at(2) })).toEqual([2, "all"]);
    expect(
      await outside({
        query: "ipê roxo",
        to: at(2),
        besides: { message: asking.key, turnId: null },
      }),
    ).toEqual([1, "all"]);
    // Outside both together: what fails either of them.
    expect(await outside({ query: "ipê roxo", to: at(3), types: ["person"] })).toEqual([2, "all"]);
    expect(await outside({ query: "ipê ausente", from: at(1) })).toEqual([1, "any"]);
    expect(await outside({ query: "ausente", from: at(1) })).toEqual([0, "all"]);
    // Nothing is outside no filter.
    expect(await outside({ query: "ipê" })).toEqual([0, "all"]);
  });

  it("answers without that count when it fails", async () => {
    const registro = await openStore().registro("chief");
    await registro.appendMany([said("ipê roxo"), said("ipê amarelo")]);
    // The one statement of the search that counts: the page is not full, so nothing else does.
    const prepare = DatabaseSync.prototype.prepare;
    let refused = 0;
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      ...args
    ) {
      if (/count\(\*\).*events_fts MATCH/.test(args[0])) {
        refused += 1;
        throw new Error("disk I/O error");
      }
      return prepare.apply(this, args);
    });
    const result = await registro.search({ query: "ipê roxo" });
    vi.restoreAllMocks();
    expect(refused).toBe(1);
    expect(result).toMatchObject({ total: 1, matched: "all" });
    expect(result.hits).toHaveLength(1);
    expect(result.partial).toBeUndefined();
  });

  it("leaves out of its counts the message under way and what the agent said since", async () => {
    const registro = await openStore().registro("chief");
    const at = (index: number) => NOON + index * MINUTE;
    const inTurn = (turnId: string) => ({
      kind: "answer" as const,
      actor: "agent" as const,
      turnId,
    });
    const asking = said("onde está o ipê?", { at: at(2) });
    await registro.appendMany([
      said("ipê roxo", { at: at(0) }),
      // Said in the same turn id, but before the message: it is an entry like any other.
      said("ipê antigo", { at: at(1), ...inTurn("t2") }),
      asking,
      said("procuro o ipê", { at: at(3), ...inTurn("t2") }),
      said("procuro o cedro e o ipê", { at: at(4), ...inTurn("t2") }),
      said("lista: ipê", { at: at(5), kind: "tool_result", actor: "tool", turnId: "t2" }),
      said("ipê de outro turno", { at: at(6), ...inTurn("t3") }),
    ]);
    const besides = { message: asking.key, turnId: "t2" };
    const count = async (query: Parameters<Registro["search"]>[0]) => registro.search(query);
    expect((await count({ query: "ipê roxo" })).partial).toBe(6);
    // What is left: the old one, the tool's and the one of another turn.
    expect((await count({ query: "ipê roxo", besides })).partial).toBe(3);
    expect(
      (await count({ query: "ipê roxo", besides: { ...besides, turnId: null } })).partial,
    ).toBe(5);
    expect((await count({ query: "ipê", to: at(1), outside: true, besides })).total).toBe(3);
    // Only where nothing else matches, and the page shows it.
    expect((await count({ query: "ipê", besides })).onlyBesides).toBeUndefined();
    const only = async (query: string, more = {}) => {
      const result = await count({ query, besides, ...more });
      expect(result.hits.length).toBeGreaterThan(0);
      return result.onlyBesides;
    };
    expect(await only("onde")).toEqual({ message: true, said: 0 });
    expect(await only("cedro")).toEqual({ message: false, said: 1 });
    expect(await only("procuro")).toEqual({ message: false, said: 2 });
    expect(await only("procuro", { limit: 1 })).toBeUndefined();
    expect(await only("ipê", { from: at(2), to: at(5) })).toEqual({ message: true, said: 2 });
    expect(await only("ipê", { from: at(2), to: at(6) })).toBeUndefined();
    expect(await only("cedro", { besides: null })).toBeUndefined();
  });

  it("reads phrases and prefixes, and nothing else as syntax", async () => {
    const registro = await openStore().registro("chief");
    const cobranca = await registro.append(
      said("O processo nº 2026/001.234-5 da ação de cobrança foi distribuído à 3ª Vara."),
    );
    const other = await registro.append(said("Processo 2026/001.999-5: a:b NOT x-y"));
    const ids = async (query: string) =>
      (await registro.search({ query })).hits.map((hit) => hit.id).sort((a, b) => a - b);

    expect(await ids("2026/001.234-5")).toEqual([cobranca.id]);
    expect(await ids('"2026/001.234-5"')).toEqual([cobranca.id]);
    expect(await ids('"distribuido a 3ª vara"')).toEqual([cobranca.id]);
    expect(await ids('"vara distribuido"')).toEqual([]);
    expect(await ids("cobr*")).toEqual([cobranca.id]);
    expect(await ids("cobr")).toEqual([]);
    expect(await ids('"acao de cobr"*')).toEqual([cobranca.id]);
    expect(await ids("2026/001*")).toEqual([cobranca.id, other.id]);
    // Operators are words.
    expect(await ids("NOT")).toEqual([other.id]);
    expect(await ids("-x")).toEqual([other.id]);
    expect(await ids("a:b")).toEqual([other.id]);
    // No event holds "processo", "not" and "cobrança": the search falls back to any of them.
    expect(await registro.search({ query: "processo NOT cobrança" })).toMatchObject({
      matched: "any",
      total: 2,
      terms: ["processo", "NOT", "cobrança"],
    });
    expect((await registro.search({ query: "processo -cobrança" })).terms).toEqual([
      "processo",
      "-cobrança",
    ]);
    expect(await ids("processo OR nada")).toEqual([cobranca.id, other.id]);
    // Repeated terms count once.
    expect((await registro.search({ query: "vara vara vara*" })).terms).toEqual(["vara", "vara*"]);
  });

  it("never throws on what a query holds", async () => {
    const registro = await openStore().registro("chief");
    await registro.append(said("O processo 2026/001.234-5 NOT a:b -x (teste) AND OR NEAR"));
    const odd = [
      "2026/001.234-5",
      "NOT",
      "-x",
      "a:b",
      '"',
      '""',
      '"""',
      '"aberta',
      'fechada"',
      "*",
      "**",
      '"*"',
      "(",
      ")",
      "a AND",
      "AND",
      "OR OR",
      "NEAR(a b, 3)",
      "^inicio",
      "body:x",
      "{a b}:c",
      "a + b",
      "-",
      "--",
      "🙂",
      "\u0000",
      "a\u0000b",
      '"a\u0000b"',
      "a\nb\tc\r\nd",
      "\\",
      "'; DROP TABLE events; --",
      "",
      "   ",
      "ação".repeat(2_000),
      Array.from({ length: 400 }, (_, index) => `t${index}`).join(" "),
    ];
    for (const query of odd) {
      const result = await registro.search({ query });
      expect(Array.isArray(result.hits)).toBe(true);
    }
    // Nothing to search for is nothing found, not an error.
    for (const query of ['"', "", "   ", "*", "-", "🙂", "\u0000", '""']) {
      expect(await registro.search({ query })).toEqual({
        hits: [],
        total: 0,
        matched: "all",
        terms: [],
      });
    }
    expect((await registro.search({ query: "a\u0000b" })).terms).toEqual(["a", "b"]);
    expect((await registro.search({ query: '"a\u0000b"' })).terms).toEqual(["a b"]);
    const long = await registro.search({
      query: Array.from({ length: 400 }, (_, index) => `t${index}`).join(" "),
    });
    expect(long.terms).toHaveLength(MEMORY_QUERY_TERMS);

    // Whatever the characters, in whatever order.
    const alphabet = [
      '"',
      "*",
      "(",
      ")",
      ":",
      "-",
      "+",
      "^",
      "{",
      "}",
      "\\",
      "'",
      "/",
      ".",
      ",",
      " ",
      " ",
      "\n",
      "\u0000",
      "\u001f",
      "a",
      "b",
      "ç",
      "ã",
      "5",
      "AND",
      "OR",
      "NOT",
      "NEAR",
      "🙂",
      "\uD83D",
      "processo",
    ];
    let seed = 20261219;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (let round = 0; round < 1_500; round += 1) {
      const length = 1 + (next() % 12);
      let query = "";
      for (let index = 0; index < length; index += 1) query += alphabet[next() % alphabet.length];
      const result = await registro.search({ query, limit: 3 });
      expect(result.hits.length).toBeLessThanOrEqual(3);
    }
    expect(await texts(registro)).toHaveLength(1);
  });

  it("finds the words behind JSON escapes, and keeps the text as written", async () => {
    const store = openStore();
    const registro = await store.registro("chief");
    const result = String.raw`{"titulo":"Licita\u00e7\u00e3o\nPreg\u00e3o 2026/001.234-5"}`;
    expect(result).toHaveLength(60);
    const { id } = await registro.append(
      said(result, { kind: "tool_result", actor: "tool", tool: "portal.consultar" }),
    );
    const path = String.raw`Abra C:\new\table e depois C:\temp\notas.txt`;
    const windows = await registro.append(said(path));
    const found = async (query: string) =>
      (await registro.search({ query })).hits.map((hit) => hit.id).sort((a, b) => a - b);

    // A letter written as an escape, and the word glued to the `n` of an escaped line break.
    for (const query of ["licitação", "licitacao", "LICITAÇÃO", "pregão", "pregao", "titulo"]) {
      expect(await found(query)).toEqual([id]);
    }
    expect(await found('"2026/001.234-5"')).toEqual([id]);
    expect(await found('"licitação pregão 2026/001.234-5"')).toEqual([id]);
    expect(await found("licita* preg*")).toEqual([id]);
    // What is not JSON is still found as written: `\n` and `\t` are part of a path here.
    for (const query of ["new", "table", "temp", "notas", '"c new table"']) {
      expect(await found(query)).toEqual([windows.id]);
    }
    // The stored text is what was said, byte for byte: only the index reads the second copy.
    const stored = await registro.events();
    expect(stored.map((event) => event.text)).toEqual([result, path]);
    expect(stored[0]?.length).toBe(60);
    expect((await registro.open({ id }))?.text).toBe(result);
    // Still there after a restart.
    await store.close();
    const reopened = await openStore().registro("chief");
    expect((await reopened.search({ query: "pregão" })).hits.map((hit) => hit.id)).toEqual([id]);
    expect((await reopened.events())[0]?.text).toBe(result);
  });

  it("reads through JSON kept as a string inside JSON, three levels deep", async () => {
    const registro = await openStore().registro("chief");
    const inner = ascii(JSON.stringify({ titulo: "Licitação\nPregão eletrônico" }));
    expect(inner).toBe(String.raw`{"titulo":"Licita\u00e7\u00e3o\nPreg\u00e3o eletr\u00f4nico"}`);
    const nested = (levels: number): string => {
      let text = inner;
      for (let level = 1; level < levels; level += 1) text = JSON.stringify({ output: text });
      return text;
    };
    expect(nested(2)).toContain(String.raw`Licita\\u00e7\\u00e3o\\nPreg`);
    expect(MEMORY_INDEXED_JSON_LEVELS).toBe(3);
    const ids: number[] = [];
    for (let levels = 1; levels <= 4; levels += 1) {
      ids.push((await registro.append(said(nested(levels)))).id);
    }
    const found = async (query: string) =>
      (await registro.search({ query })).hits.map((hit) => hit.id).sort((a, b) => a - b);
    // Up to three levels the words are read; a fourth keeps them as written.
    expect(await found("licitação")).toEqual(ids.slice(0, 3));
    expect(await found("pregão")).toEqual(ids.slice(0, 3));
    expect(await found("eletrônico")).toEqual(ids.slice(0, 3));
    expect(await found('"licitação pregão eletrônico"')).toEqual(ids.slice(0, 3));
    // The pieces as written are in the index of every one of them.
    expect(await found("licita")).toEqual(ids);
    expect((await registro.events()).map((event) => event.text)).toEqual(
      [1, 2, 3, 4].map((levels) => nested(levels)),
    );
  });

  it("leaves what is not a JSON escape as written, and takes half a pair without failing", async () => {
    const registro = await openStore().registro("chief");
    const found = async (query: string) =>
      (await registro.search({ query })).hits.map((hit) => hit.id).sort((a, b) => a - b);

    // `\q`, `\u12G4` and a `\u` cut short are not escapes; `\t` and `\u00e1` are.
    const odd = String.raw`come\u00e7o\tfim \qjatob\u00e1 \u12G4cedro \Nogueira caf\u00e`;
    const oddId = (await registro.append(said(odd))).id;
    expect(await found("começo")).toEqual([oddId]);
    expect(await found("fim")).toEqual([oddId]);
    expect(await found("qjatobá")).toEqual([oddId]);
    expect(await found("jatobá")).toEqual([]);
    expect(await found("u12g4cedro")).toEqual([oddId]);
    expect(await found("cedro")).toEqual([]);
    expect(await found("nogueira")).toEqual([oddId]);
    expect(await found("caf")).toEqual([oddId]);

    // An escaped pair is one character; half of one stands for none and is left as written.
    const halves = String.raw`{"so":"\uD83D","palavra":"aroeir\u00e1","par":"\uD83D\uDE42 fim","baixo":"\uDE42x"}`;
    const halvesId = (await registro.append(said(halves))).id;
    expect(await found("aroeirá")).toEqual([halvesId]);
    expect(await found("palavra par baixo")).toEqual([halvesId]);
    expect(await found("ud83d")).toEqual([halvesId]);
    expect((await registro.open({ id: halvesId }))?.text).toBe(halves);
    // The same with half a pair that is really in the text, beside an escape.
    const real = `metade \uD83D real ${String.raw`arauc\u00e1ria`}`;
    const realId = (await registro.append(said(real))).id;
    expect(await found("araucária")).toEqual([realId]);
    expect(await found("metade real")).toEqual([realId]);
    // Escaped control characters separate words; an escaped NUL does not end the text.
    const controls = String.raw`um\u0000dois\u001ftres\bquatro\fcinco\rseis\u0085sete\/oito\"nove\\dez`;
    const controlsId = (await registro.append(said(controls))).id;
    for (const word of ["um", "dois", "tres", "quatro", "cinco", "seis", "sete", "oito", "nove"]) {
      expect(await found(word)).toEqual([controlsId]);
    }
    expect(await found("dez")).toEqual([controlsId]);
    for (const excerpt of (await registro.timeline())?.entries.map((entry) => entry.excerpt) ??
      []) {
      expect(excerpt).not.toMatch(LONE_SURROGATE);
    }
  });

  it("shows the first words of a hit found only behind an escape", async () => {
    const registro = await openStore().registro("chief");
    const filler = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(40);
    const text = `\n\n   ${String.raw`{"titulo":"Licita\u00e7\u00e3o do hospital","corpo":"`}${filler}"}`;
    const { id } = await registro.append(said(text, { kind: "tool_result", actor: "tool" }));
    const result = await registro.search({ query: "licitação" });
    expect(result.hits.map((hit) => hit.id)).toEqual([id]);
    const excerpt = result.hits[0]?.excerpt ?? "";
    // The word is not in the text as written: the excerpt is the start of the text.
    expect(
      excerpt.startsWith(String.raw`{"titulo":"Licita\u00e7\u00e3o do hospital","corpo":"Lorem`),
    ).toBe(true);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt).toHaveLength(MEMORY_SEARCH_EXCERPT_CHARS);
    // A term found as written still places the excerpt.
    const placed = await registro.search({ query: "licitação hospital corpo" });
    expect(
      placed.hits[0]?.excerpt.startsWith(String.raw`{"titulo":"Licita\u00e7\u00e3o do hospital"`),
    ).toBe(true);
    // A short one is whole, on one line.
    const short = await registro.append(said(String.raw`  {"nota":"a\u00e7\u00e3o\nurgente"}  `));
    expect(
      (await registro.search({ query: "ação" })).hits.find((hit) => hit.id === short.id)?.excerpt,
    ).toBe(String.raw`{"nota":"a\u00e7\u00e3o\nurgente"}`);
  });

  it("indexes no escape past the 200,000th character", async () => {
    const registro = await openStore().registro("chief");
    const word = "licitação ";
    const start = String.raw`{"inicio":"primeiro\tsegundo","lista":"`;
    // The 200,000th character falls inside an escape: `\u00e7` is cut after `\u00`.
    const cut = String.raw`corta\u00e7\u00e3o`;
    const before = MEMORY_INDEXED_CHARS - String.raw`corta\u00`.length;
    const filler = word.repeat(Math.floor((before - start.length - 2) / word.length));
    const head = `${`${start}${filler}`.padEnd(before - 1, "x")} `;
    expect(head).toHaveLength(before);
    const text = `${head}${cut} ${String.raw`depoisdocorte Preg\u00e3o\nfimnaoindexado`}"}`;
    expect(text.slice(before, MEMORY_INDEXED_CHARS)).toBe(String.raw`corta\u00`);
    const { id } = await registro.append(said(text, { kind: "tool_result", actor: "tool" }));
    const found = async (query: string) =>
      (await registro.search({ query })).hits.map((hit) => hit.id);
    // Before the cut, as written and behind an escape.
    expect(await found("inicio")).toEqual([id]);
    expect(await found("segundo")).toEqual([id]);
    expect(await found("corta")).toEqual([id]);
    // After it, neither.
    for (const query of ["cortação", "depoisdocorte", "pregão", "fimnaoindexado", "preg"]) {
      expect(await found(query)).toEqual([]);
    }
    expect((await registro.events())[0]?.text).toBe(text);
  });

  it("stores a long text whole and indexes its first 200,000 characters", async () => {
    const registro = await openStore().registro("chief");
    const word = "licitação ";
    const head = word.repeat(MEMORY_INDEXED_CHARS / word.length);
    expect(head).toHaveLength(MEMORY_INDEXED_CHARS);
    const text = `inicioindexado ${head}fimnaoindexado e mais um 🙂 pouco`;
    const { id } = await registro.append(
      said(text, { kind: "tool_result", actor: "tool", tool: "portal" }),
    );

    expect((await registro.search({ query: "inicioindexado" })).hits.map((hit) => hit.id)).toEqual([
      id,
    ]);
    expect((await registro.search({ query: "fimnaoindexado" })).total).toBe(0);

    // open returns all of it, MEMORY_OPEN_CHARS at a time.
    let offset: number | null = 0;
    let read = "";
    let calls = 0;
    while (offset !== null) {
      const part = await registro.open({ id, offset });
      if (!part) throw new Error("not found");
      expect(part.offset).toBe(offset);
      expect(Array.from(part.text).length).toBeLessThanOrEqual(MEMORY_OPEN_CHARS);
      read += part.text;
      offset = part.nextOffset;
      calls += 1;
    }
    expect(read).toBe(text);
    expect(read.endsWith("fimnaoindexado e mais um 🙂 pouco")).toBe(true);
    const characters = Array.from(text).length;
    expect(calls).toBe(Math.ceil(characters / MEMORY_OPEN_CHARS));
    expect((await registro.open({ id }))?.entry.length).toBe(characters);
    expect((await registro.events())[0]?.text).toBe(text);
  });
});

describe("visibility", () => {
  async function conversation(registro: Registro) {
    const add = async (event: MemoryEventInput) => (await registro.append(event)).id;
    return {
      person: await add(said("Procure a palavra sucupira na memória.")),
      started: await add(
        said("Session started: sucupira", {
          key: markerKey("session_started", "t1"),
          kind: "marker",
          actor: "bastion",
          visibility: visibilityFor("marker"),
        }),
      ),
      lookup: await add(
        said('{"query":"sucupira"}', {
          key: toolCallKey("turn-1", "mem-1"),
          kind: "tool_call",
          actor: "agent",
          tool: "bastion_memory.search",
          turnId: "turn-1",
          visibility: visibilityFor("tool_call", { memoryTool: true }),
        }),
      ),
      lookupResult: await add(
        said("#1 [2026-12-19 09:01 Sat] person: Procure a palavra sucupira na memória.", {
          key: toolResultKey("turn-1", "mem-1"),
          kind: "tool_result",
          actor: "tool",
          tool: "bastion_memory.search",
          turnId: "turn-1",
          visibility: visibilityFor("tool_result", { memoryTool: true }),
        }),
      ),
      answer: await add(
        said("Encontrei sucupira uma vez.", { kind: "answer", actor: "agent", turnId: "turn-1" }),
      ),
    };
  }

  it("never returns a trace, and returns a marker only from timeline and open", async () => {
    const registro = await openStore().registro("chief");
    const ids = await conversation(registro);

    // Search: neither the marker nor the memory tool's own call and result.
    const found = await registro.search({ query: "sucupira", limit: 20 });
    expect(found.hits.map((hit) => hit.id).sort((a, b) => a - b)).toEqual([ids.person, ids.answer]);
    expect(found.total).toBe(2);
    expect((await registro.search({ query: "session started" })).total).toBe(0);
    expect((await registro.search({ query: "query", types: ["tool"] })).total).toBe(0);

    // Timeline: the marker, never the trace.
    const page = await registro.timeline();
    expect(page?.entries.map((entry) => entry.id)).toEqual([ids.person, ids.started, ids.answer]);
    expect(page?.entries[1]).toMatchObject({
      kind: "marker",
      actor: "bastion",
      visibility: "timeline",
      excerpt: "Session started: sucupira",
    });
    expect(page?.remaining).toBe(0);
    // A type filter leaves the marker out: it has no type.
    expect((await registro.timeline({ types: ["tool"] }))?.entries).toEqual([]);
    expect((await registro.timeline({ types: ["person", "agent"] }))?.entries).toHaveLength(2);

    // Open: the marker opens, a trace does not exist, and no neighbour is a trace.
    expect((await registro.open({ id: ids.started }))?.text).toBe("Session started: sucupira");
    expect(await registro.open({ id: ids.lookup })).toBeNull();
    expect(await registro.open({ id: ids.lookupResult })).toBeNull();
    const opened = await registro.open({ id: ids.answer, before: 5, after: 5 });
    expect(opened?.before.map((entry) => entry.id)).toEqual([ids.person, ids.started]);
    expect(opened?.after).toEqual([]);
    expect(
      (await registro.open({ id: ids.person, after: 5 }))?.after.map((entry) => entry.id),
    ).toEqual([ids.started, ids.answer]);
    // A trace is not a place to continue from either.
    expect(await registro.timeline({ after: ids.lookup })).toBeNull();
    expect(await registro.summary()).toMatchObject({ entries: 3 });
  });

  it("indexes only what a search may return, and trusts the index for nothing else", async () => {
    const registro = await openStore().registro("chief");
    const ids = await conversation(registro);
    const path = registroPath(root, "chief");
    // Neither the marker nor the memory tool's own traffic has a word in the index.
    expect(indexedIds(path)).toEqual([ids.person, ids.answer]);
    // An index entry for an event that is not searchable (a file changed by hand, a fault) still
    // does not make that event a search hit.
    direct(path, (db) => {
      const index = db.prepare("INSERT INTO events_fts (rowid, body) VALUES (?, ?)");
      index.run(ids.started, "Session started: sucupira");
      index.run(ids.lookup, "sucupira");
    });
    expect(indexedIds(path)).toEqual([ids.person, ids.started, ids.lookup, ids.answer]);
    const found = await registro.search({ query: "sucupira", limit: 20 });
    expect(found.hits.map((hit) => hit.id).sort((a, b) => a - b)).toEqual([ids.person, ids.answer]);
    expect(found.total).toBe(2);
    expect((await registro.search({ query: "sucupira", types: ["tool"] })).hits).toEqual([]);
    expect((await registro.search({ query: "session started" })).hits).toEqual([]);
  });

  it("keeps the traces for Bastion's own reading", async () => {
    const registro = await openStore().registro("chief");
    const ids = await conversation(registro);
    expect((await registro.events()).map((event) => event.id)).toEqual(Object.values(ids));
    const lookups = await registro.events({ kinds: ["tool_call"], visibility: ["trace"] });
    expect(lookups).toMatchObject([
      { id: ids.lookup, turnId: "turn-1", tool: "bastion_memory.search", visibility: "trace" },
    ]);
    expect((await registro.events({ turnId: "turn-1" })).map((event) => event.id)).toEqual([
      ids.lookup,
      ids.lookupResult,
      ids.answer,
    ]);
    expect(await registro.events({ turnId: "turn-1", kinds: ["answer"], limit: 1 })).toMatchObject([
      { id: ids.answer, text: "Encontrei sucupira uma vez." },
    ]);
    expect(await registro.events({ turnId: "other" })).toEqual([]);
    expect(
      (await registro.events({ visibility: ["timeline", "search"], limit: 2 })).map((e) => e.id),
    ).toEqual([ids.person, ids.started]);
    expect(await registro.events({ from: NOON + 5 * MINUTE })).toMatchObject([{ id: ids.answer }]);
    await expect(registro.events({ kinds: ["note"] as never })).rejects.toBeInstanceOf(TypeError);
  });
});

describe("recorded", () => {
  it("tells what is recorded without its text, in reading order, or only the last of it", async () => {
    const registro = await openStore().registro("chief");
    expect(await registro.recorded({ last: 1 })).toEqual([]);
    const later = said("Depois", { at: NOON + MINUTE, turnId: "t2", provider: "codex" });
    const earlier = said("Antes", { at: NOON, origin: "import" });
    const trace = said("Rastro", { at: NOON + 2 * MINUTE, visibility: "trace" });
    await registro.appendMany([later, earlier, trace]);
    const all = await registro.recorded();
    expect(all).toEqual([
      expect.objectContaining({ key: earlier.key, at: NOON, origin: "import", turnId: null }),
      {
        key: later.key,
        at: NOON + MINUTE,
        kind: later.kind,
        turnId: "t2",
        provider: "codex",
        origin: "live",
      },
      expect.objectContaining({ key: trace.key, at: NOON + 2 * MINUTE }),
    ]);
    expect(await registro.recorded({ last: 1 })).toEqual(all.slice(-1));
    expect(await registro.recorded({ last: 2 })).toEqual(all.slice(-2));
  });
});

describe("open", () => {
  it("reads an entry in parts and shows its neighbours as excerpts", async () => {
    const registro = await openStore().registro("chief");
    const ids: number[] = [];
    for (let index = 0; index < 9; index += 1) {
      ids.push((await registro.append(said(`vizinho ${index}`))).id);
    }
    const text = Array.from({ length: 5_000 }, (_, index) => `linha ${index}`).join("\n");
    const middle = (await registro.append(said(text, { at: NOON + 5 * MINUTE }))).id;

    const first = await registro.open({ id: middle });
    expect(first?.entry).toMatchObject({ id: middle, kind: "message", length: text.length });
    expect(first?.entry).not.toHaveProperty("text");
    expect(first?.text).toBe(text.slice(0, MEMORY_OPEN_CHARS));
    expect(first).toMatchObject({ offset: 0, nextOffset: MEMORY_OPEN_CHARS });
    // Two before and two after by default, oldest first; the entry itself is not among them.
    expect(first?.before.map((entry) => entry.excerpt)).toEqual(["vizinho 3", "vizinho 4"]);
    expect(first?.after.map((entry) => entry.excerpt)).toEqual(["vizinho 5", "vizinho 6"]);
    expect(first?.before[0]).not.toHaveProperty("text");

    const second = await registro.open({ id: middle, offset: first?.nextOffset });
    expect(second?.text).toBe(text.slice(MEMORY_OPEN_CHARS, 2 * MEMORY_OPEN_CHARS));
    const last = await registro.open({ id: middle, offset: text.length - 10 });
    expect(last).toMatchObject({ text: text.slice(-10), nextOffset: null });
    expect(await registro.open({ id: middle, offset: text.length + 50 })).toMatchObject({
      text: "",
      offset: text.length,
      nextOffset: null,
    });
    expect((await registro.open({ id: middle, offset: -3 }))?.offset).toBe(0);

    // At most five each way; none when asked for none.
    const wide = await registro.open({ id: middle, before: 50, after: 50 });
    expect(wide?.before.map((entry) => entry.id)).toEqual(ids.slice(0, 5));
    expect(wide?.after.map((entry) => entry.id)).toEqual(ids.slice(5, 9));
    const alone = await registro.open({ id: middle, before: 0, after: 0 });
    expect(alone).toMatchObject({ before: [], after: [] });

    for (const id of [0, -1, 9_999, 1.5, Number.NaN]) {
      expect(await registro.open({ id })).toBeNull();
    }
  });

  it("shows at most five neighbours each way", async () => {
    const registro = await openStore().registro("chief");
    const ids: number[] = [];
    for (let index = 0; index < 17; index += 1) {
      ids.push((await registro.append(said(`evento ${index}`))).id);
    }
    const middle = ids[8] ?? 0;
    expect(MEMORY_OPEN_NEIGHBOURS_MAX).toBe(5);
    for (const asked of [5, 6, 8, 50, 1e9]) {
      const opened = await registro.open({ id: middle, before: asked, after: asked });
      // The five nearest, oldest first, though eight stand on each side.
      expect(opened?.before.map((entry) => entry.id)).toEqual(ids.slice(3, 8));
      expect(opened?.after.map((entry) => entry.id)).toEqual(ids.slice(9, 14));
    }
    const some = await registro.open({ id: middle, before: 4, after: 1 });
    expect(some?.before.map((entry) => entry.id)).toEqual(ids.slice(4, 8));
    expect(some?.after.map((entry) => entry.id)).toEqual(ids.slice(9, 10));
    // Not a finite number, or less than none: the default two, or none.
    const byDefault = await registro.open({
      id: middle,
      before: Number.POSITIVE_INFINITY,
      after: Number.NaN,
    });
    expect(byDefault?.before.map((entry) => entry.id)).toEqual(ids.slice(6, 8));
    expect(byDefault?.after.map((entry) => entry.id)).toEqual(ids.slice(9, 11));
    expect(await registro.open({ id: middle, before: -3, after: -1 })).toMatchObject({
      before: [],
      after: [],
    });
  });

  it("cuts a neighbour's excerpt to one line", async () => {
    const registro = await openStore().registro("chief");
    await registro.append(said(`  primeira linha\n\n\tsegunda ${"palavra ".repeat(100)}`));
    const { id } = await registro.append(said("aberto"));
    const [neighbour] = (await registro.open({ id }))?.before ?? [];
    expect(neighbour?.excerpt.startsWith("primeira linha segunda palavra palavra")).toBe(true);
    expect(neighbour?.excerpt.endsWith("…")).toBe(true);
    expect(neighbour?.excerpt).toHaveLength(MEMORY_SEARCH_EXCERPT_CHARS);
    expect(neighbour?.length).toBeGreaterThan(800);
  });
});

describe("timeline", () => {
  it("lists a period in order and tells how many remain", async () => {
    const registro = await openStore().registro("chief");
    const ids: number[] = [];
    for (let index = 0; index < 100; index += 1) {
      const answer = index % 2 === 1;
      ids.push(
        (
          await registro.append(
            said(`fala ${index}`, {
              at: NOON + index * MINUTE,
              ...(answer ? { kind: "answer", actor: "agent" } : {}),
            }),
          )
        ).id,
      );
    }
    const first = await registro.timeline();
    expect(first?.entries.map((entry) => entry.id)).toEqual(ids.slice(0, 40));
    expect(first?.remaining).toBe(60);
    expect(first?.entries[0]).toMatchObject({ at: NOON, excerpt: "fala 0", actor: "person" });
    expect(first?.entries[0]).not.toHaveProperty("text");

    const second = await registro.timeline({ after: ids[39], limit: 500 });
    expect(second?.entries.map((entry) => entry.id)).toEqual(ids.slice(40));
    expect(second?.remaining).toBe(0);
    expect((await registro.timeline({ limit: 0 }))?.entries).toHaveLength(1);

    // A period: from is inclusive, to is exclusive.
    const period = { from: NOON + 10 * MINUTE, to: NOON + 20 * MINUTE };
    const inside = await registro.timeline(period);
    expect(inside?.entries.map((entry) => entry.id)).toEqual(ids.slice(10, 20));
    expect(inside?.remaining).toBe(0);
    const paged = await registro.timeline({ ...period, types: ["agent"], limit: 2 });
    expect(paged?.entries.map((entry) => entry.id)).toEqual([ids[11], ids[13]]);
    expect(paged?.remaining).toBe(3);
    const rest = await registro.timeline({ ...period, types: ["agent"], after: ids[13] });
    expect(rest?.entries.map((entry) => entry.id)).toEqual([ids[15], ids[17], ids[19]]);
    expect((await registro.timeline({ from: NOON + 500 * MINUTE }))?.entries).toEqual([]);

    // An id that is no entry is not a place to continue from.
    for (const after of [0, 9_999, 2.5]) {
      expect(await registro.timeline({ after })).toBeNull();
    }
    expect(await registro.summary()).toEqual({
      entries: 100,
      firstAt: NOON,
      lastAt: NOON + 99 * MINUTE,
    });
  });

  it("continues after an entry that arrived out of order", async () => {
    const registro = await openStore().registro("chief");
    const late = (await registro.append(said("c", { at: NOON + 3 * MINUTE }))).id;
    const early = (await registro.append(said("a", { at: NOON + 1 * MINUTE }))).id;
    const middle = (await registro.append(said("b", { at: NOON + 2 * MINUTE }))).id;
    expect((await registro.timeline({ after: early }))?.entries.map((entry) => entry.id)).toEqual([
      middle,
      late,
    ]);
    expect((await registro.timeline({ after: late }))?.entries).toEqual([]);
  });

  it("cuts each line's excerpt", async () => {
    const registro = await openStore().registro("chief");
    await registro.append(said(`começo\n${"palavra ".repeat(60)}`));
    await registro.append(said("x".repeat(MEMORY_TIMELINE_EXCERPT_CHARS)));
    await registro.append(said(`${" ".repeat(900)}depois de muito espaço`));
    await registro.append(said(`${"🙂".repeat(100)}`));
    const [long, exact, padded, emoji] = (await registro.timeline())?.entries ?? [];
    expect(long?.excerpt).toHaveLength(MEMORY_TIMELINE_EXCERPT_CHARS);
    expect(long?.excerpt.startsWith("começo palavra palavra")).toBe(true);
    expect(long?.excerpt.endsWith("…")).toBe(true);
    expect(exact?.excerpt).toBe("x".repeat(MEMORY_TIMELINE_EXCERPT_CHARS));
    // An excerpt starts at the first words, however much white space comes before them.
    expect(padded?.excerpt).toBe("depois de muito espaço");
    expect(emoji?.excerpt.length).toBeLessThanOrEqual(MEMORY_TIMELINE_EXCERPT_CHARS);
    expect(emoji?.excerpt).toMatch(/^(?:🙂)+…$/u);
  });
});

describe("excerpts", () => {
  it("shows the first words of a text that begins with white space", async () => {
    const registro = await openStore().registro("chief");
    const words = "Conteúdo real da página, depois de muitas linhas em branco: jatobá.";
    const table = "Tabela indentada com peroba";
    const long = `primeira ${"palavra ".repeat(200)}`;
    const leading = [
      `${"\n".repeat(700)}${words}`,
      `${" ".repeat(1_200)}${table}`,
      // Every kind of white space and control character an excerpt shows as a space.
      `${"\t\r\n\v\f \u00a0\u1680\u2003\u2028\u2029\u202f\u205f\u3000\ufeff\u0001\u001f\u007f\u0085\u009f".repeat(40)}${words}`,
      `${"\n ".repeat(50_000)}${long}`,
      `${" ".repeat(639)}${long}`,
    ];
    const ids: number[] = [];
    for (const text of leading) ids.push((await registro.append(said(text))).id);
    const blank = (await registro.append(said(" \n\t".repeat(400)))).id;
    const last = (await registro.append(said("fim"))).id;

    // In a timeline: the first words, cut where the excerpt ends.
    const page = await registro.timeline();
    const listed = new Map(page?.entries.map((entry) => [entry.id, entry.excerpt]));
    expect(listed.get(ids[0] ?? 0)).toBe(words);
    expect(listed.get(ids[1] ?? 0)).toBe(table);
    expect(listed.get(ids[2] ?? 0)).toBe(words);
    for (const id of ids.slice(3)) {
      const excerpt = listed.get(id) ?? "";
      expect(excerpt.startsWith("primeira palavra palavra")).toBe(true);
      expect(excerpt.endsWith("…")).toBe(true);
      expect(excerpt).toHaveLength(MEMORY_TIMELINE_EXCERPT_CHARS);
    }
    // Nothing but white space is nothing to show, and nothing is cut from it.
    expect(listed.get(blank)).toBe("");
    // The length is still that of the whole text.
    expect(page?.entries[0]?.length).toBe(700 + words.length);

    // As a neighbour of an opened entry.
    const opened = await registro.open({ id: last, before: 5 });
    expect(opened?.before.map((entry) => entry.excerpt.slice(0, 24))).toEqual([
      table.slice(0, 24),
      words.slice(0, 24),
      "primeira palavra palavra",
      "primeira palavra palavra",
      "",
    ]);
    expect(opened?.before[2]?.excerpt).toHaveLength(MEMORY_NEIGHBOUR_EXCERPT_CHARS);
    // As a search hit, where the terms are and where they are not in the text as written.
    const hit = (await registro.search({ query: "tabela peroba" })).hits[0];
    expect(hit?.excerpt).toBe(table);
    const escaped = `${"\n".repeat(2_000)}${String.raw`{"nota":"a\u00e7\u00e3o urgente"}`}`;
    const behind = await registro.append(said(escaped));
    expect(
      (await registro.search({ query: "ação" })).hits.find((entry) => entry.id === behind.id)
        ?.excerpt,
    ).toBe(String.raw`{"nota":"a\u00e7\u00e3o urgente"}`);
  });

  it("tells a text that goes on from one that ends", async () => {
    const registro = await openStore().registro("chief");
    const reach = MEMORY_TIMELINE_EXCERPT_CHARS * 4;
    // As long as what an excerpt reads, and one character longer: only the second goes on.
    const exact = `inicio${" ".repeat(reach - 9)}fim`;
    const longer = `inicio${" ".repeat(reach - 9)}fim!`;
    const astral = `inicio${" ".repeat(reach - 8)}🙂`;
    expect([exact.length, longer.length, Array.from(astral).length]).toEqual([
      reach,
      reach + 1,
      reach - 1,
    ]);
    for (const text of [exact, longer, astral]) await registro.append(said(text));
    expect((await registro.timeline())?.entries.map((entry) => entry.excerpt)).toEqual([
      "inicio fim",
      "inicio fim…",
      "inicio 🙂",
    ]);
  });

  it("never starts or ends an excerpt in half a character", async () => {
    const registro = await openStore().registro("chief");
    const faces = "🙂".repeat(200);
    // The cut before the match falls on either half of a face, depending on what comes first.
    const long = [`${faces} jatobá no fim`, `x${faces} jatobá no fim`, `${faces} jatobá ${faces}`];
    for (const text of long) await registro.append(said(text));
    const result = await registro.search({ query: "jatoba" });
    expect(result.hits).toHaveLength(3);
    for (const hit of result.hits) {
      expect(hit.excerpt).not.toMatch(LONE_SURROGATE);
      expect(hit.excerpt).toMatch(/^…(?:🙂)+ jatobá/u);
      expect(hit.excerpt.length).toBeLessThanOrEqual(MEMORY_SEARCH_EXCERPT_CHARS);
      expect(hit.excerpt.length).toBeGreaterThanOrEqual(MEMORY_SEARCH_EXCERPT_CHARS - 2);
    }
    const listed = (await registro.timeline())?.entries ?? [];
    const opened = await registro.open({ id: listed[1]?.id ?? 0, before: 1, after: 1 });
    for (const entry of [...listed, ...(opened?.before ?? []), ...(opened?.after ?? [])]) {
      expect(entry.excerpt).not.toMatch(LONE_SURROGATE);
      expect(entry.excerpt).toMatch(/^x?(?:🙂)+…$/u);
    }
    expect(listed).toHaveLength(3);
    expect(opened?.before).toHaveLength(1);
    expect(opened?.after).toHaveLength(1);
  });

  it("never cuts a search excerpt in half a character where white space hides nothing", async () => {
    const registro = await openStore().registro("chief");
    const reach = MEMORY_SEARCH_EXCERPT_CHARS;
    // What is read before the match starts between the halves of a face, and all that follows it
    // is white space: the excerpt is short, so nothing else cuts the half away.
    const before = `${"x".repeat(50)}🙂${" ".repeat(reach - 9)}palavra jatobá fim`;
    expect(before.charCodeAt(before.indexOf("jatobá") - reach)).toBe(0xde42);
    // What is read after the match ends between the halves of a face.
    const after = `jatobá${" ".repeat(reach * 4 - 7)}🙂 depois`;
    expect(after.charCodeAt(reach * 4 - 1)).toBe(0xd83d);
    // The same where the match is only behind an escape and the excerpt is the start of the text.
    const head = `${String.raw`jatob\u00e1`}${" ".repeat(reach * 4 - 12)}🙂 depois`;
    expect(head.charCodeAt(reach * 4 - 1)).toBe(0xd83d);
    const ids: number[] = [];
    for (const text of [before, after, head]) ids.push((await registro.append(said(text))).id);
    const result = await registro.search({ query: "jatoba" });
    const excerpts = new Map(result.hits.map((hit) => [hit.id, hit.excerpt]));
    expect(ids.map((id) => excerpts.get(id))).toEqual([
      "…palavra jatobá fim",
      "jatobá…",
      String.raw`jatob\u00e1…`,
    ]);
  });
});

/**
 * A thread that takes the write lock of a registro on a connection of its own, as a copy for a
 * backup may for a moment, and keeps it until the test is about to write and `holdMs` longer.
 */
const LOCK_HOLDER = `
  const { parentPort, workerData } = require("node:worker_threads");
  // Not this test's subject: the warning that node:sqlite is experimental.
  process.emitWarning = () => {};
  const { DatabaseSync } = require("node:sqlite");
  const signal = new Int32Array(workerData.signal);
  const db = new DatabaseSync(workerData.path);
  db.exec("PRAGMA synchronous = OFF; BEGIN IMMEDIATE");
  db.exec("INSERT INTO meta (key, value) VALUES ('held', 'yes')");
  parentPort.postMessage("locked");
  Atomics.wait(signal, 0, 0);
  Atomics.wait(signal, 1, 0, workerData.holdMs);
  db.exec("COMMIT");
  db.close();
`;

describe("a lock held by another connection", () => {
  it("waits a moment for the lock, then says the record could not be written", async () => {
    const registro = await openStore().registro("chief");
    await registro.append(said("antes"));
    const during = said("durante");
    const holder = new DatabaseSync(registroPath(root, "chief"));
    try {
      holder.exec("BEGIN IMMEDIATE");
      const started = performance.now();
      await expect(registro.append(during)).rejects.toMatchObject({
        name: "MemoryUnavailableError",
        code: "io",
      });
      const waited = performance.now() - started;
      // About a fifth of a second: it waited for the lock, and not for long, since the store
      // works on the main process, which waits with it.
      expect(waited).toBeGreaterThanOrEqual(150);
      expect(waited).toBeLessThan(2_000);
      // Reading needs no lock.
      expect(await texts(registro)).toEqual(["antes"]);
      expect((await registro.search({ query: "antes" })).total).toBe(1);
      // Nor does refusing a malformed batch: every event is checked before the database is asked
      // for anything.
      const malformed = { ...said("b"), kind: "note" } as unknown as MemoryEventInput;
      await expect(registro.appendMany([said("a"), malformed])).rejects.toBeInstanceOf(TypeError);
      holder.exec("COMMIT");
    } finally {
      holder.close();
    }
    // Nothing was left half done: the same event is recorded once the lock is gone.
    expect((await registro.append(during)).added).toBe(true);
    expect(await texts(registro)).toEqual(["antes", "durante"]);
  });

  it("records an event once another connection lets go of a short lock", async () => {
    const registro = await openStore().registro("chief");
    await registro.append(said("antes"));
    // [0]: the test is about to write. [1]: never set; waited on to let time pass.
    const signal = new Int32Array(new SharedArrayBuffer(8));
    const holder = new Worker(LOCK_HOLDER, {
      eval: true,
      workerData: { path: registroPath(root, "chief"), signal: signal.buffer, holdMs: 20 },
    });
    try {
      expect(await once(holder, "message")).toEqual(["locked"]);
      Atomics.store(signal, 0, 1);
      Atomics.notify(signal, 0);
      // The other connection holds the lock here and lets go a moment later, while this call
      // waits: the store does its work inside the call.
      const result = await registro.append(said("durante"));
      expect(result.added).toBe(true);
      // What the other connection wrote under its lock was committed first.
      expect(await registro.getMeta("held")).toBe("yes");
      expect(await texts(registro)).toEqual(["antes", "durante"]);
    } finally {
      await holder.terminate();
    }
  });
});

describe("a registro made by the first build", () => {
  /**
   * What the first build of this module created, under the same `user_version`: the index named
   * a view as its content, and was filled through it with each text as written.
   */
  const FIRST_SCHEMA = `
    CREATE TABLE events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      at INTEGER NOT NULL,
      kind TEXT NOT NULL,
      actor TEXT NOT NULL,
      visibility TEXT NOT NULL,
      origin TEXT NOT NULL,
      turn_id TEXT,
      call_id TEXT,
      tool TEXT,
      provider TEXT,
      meta TEXT,
      text TEXT NOT NULL
    );
    CREATE INDEX events_at ON events (at, seq);
    CREATE INDEX events_turn ON events (turn_id);
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    CREATE VIEW events_search AS SELECT seq, substr(text, 1, 200000) AS body
      FROM events WHERE visibility = 'search';
    CREATE VIRTUAL TABLE events_fts USING fts5(body, content='events_search',
      content_rowid='seq', tokenize="unicode61 remove_diacritics 2");
    PRAGMA user_version = 1;
  `;

  async function firstBuildRegistro(path: string, events: MemoryEventInput[]): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    direct(path, (db) => {
      db.exec("PRAGMA journal_mode = WAL");
      db.exec(`BEGIN IMMEDIATE;${FIRST_SCHEMA}COMMIT;`);
      const insert = db.prepare(
        "INSERT INTO events (key, at, kind, actor, visibility, origin, text) " +
          "VALUES (?, ?, ?, ?, ?, 'live', ?)",
      );
      const index = db.prepare(
        "INSERT INTO events_fts (rowid, body) SELECT seq, body FROM events_search WHERE seq = ?",
      );
      for (const event of events) {
        const written = insert.run(
          event.key,
          event.at,
          event.kind,
          event.actor,
          event.visibility,
          event.text,
        );
        index.run(Number(written.lastInsertRowid));
      }
    });
  }

  const escaped = String.raw`{"titulo":"Licita\u00e7\u00e3o\nPreg\u00e3o eletr\u00f4nico"}`;
  const marker = (name: string): MemoryEventInput =>
    said("Session started", {
      key: markerKey("session_started", name),
      kind: "marker",
      actor: "bastion",
      visibility: "timeline",
    });
  const trace = (name: string): MemoryEventInput =>
    said('{"query":"hospital"}', {
      key: toolCallKey("turn-1", name),
      kind: "tool_call",
      actor: "agent",
      visibility: "trace",
    });

  it("opens and works as it is: old rows keep their index entries, new rows are read through", async () => {
    const path = registroPath(root, "chief");
    await firstBuildRegistro(path, [
      said("A licitação antiga do hospital."),
      said(escaped, { kind: "tool_result", actor: "tool" }),
      marker("old"),
      trace("old"),
    ]);
    const store = openStore();
    const registro = await store.registro("chief");
    const found = async (query: Parameters<Registro["search"]>[0]) =>
      (await registro.search(query)).hits.map((hit) => hit.id).sort((a, b) => a - b);

    // What the first build recorded reads as before.
    expect(await texts(registro)).toEqual([
      "A licitação antiga do hospital.",
      escaped,
      "Session started",
      '{"query":"hospital"}',
    ]);
    expect(await found({ query: "licitacao" })).toEqual([1]);
    expect(await found({ query: "hospital" })).toEqual([1]);
    expect(await found({ query: "titulo" })).toEqual([2]);
    // No migration: an old row was indexed as written, and stays so.
    expect(await found({ query: "pregão" })).toEqual([]);
    expect((await registro.timeline())?.entries.map((entry) => entry.id)).toEqual([1, 2, 3]);
    expect((await registro.open({ id: 2 }))?.text).toBe(escaped);
    expect(await registro.open({ id: 4 })).toBeNull();
    expect(await registro.summary()).toMatchObject({ entries: 3 });

    // What is recorded from now on is indexed as in any other registro.
    const plain = await registro.append(said("Uma licitação nova no hospital."));
    const fresh = await registro.append(said(escaped, { kind: "tool_result", actor: "tool" }));
    const batch = await registro.appendMany([
      marker("new"),
      trace("new"),
      said("mais uma licitação"),
    ]);
    expect([plain.id, fresh.id, ...batch.map((result) => result.id)]).toEqual([5, 6, 7, 8, 9]);
    expect(await found({ query: "licitacao" })).toEqual([1, 5, 6, 9]);
    expect(await found({ query: "pregão" })).toEqual([6]);
    expect(await found({ query: '"licitação pregão eletrônico"' })).toEqual([6]);
    expect(await found({ query: "licita*", types: ["tool"] })).toEqual([2, 6]);
    expect(await found({ query: "hospital" })).toEqual([1, 5]);
    expect((await registro.search({ query: "licitação", limit: 1 })).total).toBe(4);
    expect(indexedIds(path)).toEqual([1, 2, 5, 6, 9]);
    // A key the first build recorded is still taken.
    expect(await registro.append({ ...said("outra"), key: messageKey("m1") })).toEqual({
      id: 1,
      added: false,
    });
    expect((await registro.timeline())?.entries.map((entry) => entry.id)).toEqual([
      1, 2, 3, 5, 6, 7, 9,
    ]);

    // The file was not rebuilt or migrated: its view and its index are the ones it came with.
    await store.close();
    direct(path, (db) => {
      const made = db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE name IN ('events_search', 'events_fts')",
        )
        .all()
        .map((row) => [String(row.name), String(row.sql)]);
      expect(made.map(([name]) => name).sort()).toEqual(["events_fts", "events_search"]);
      expect(made.find(([name]) => name === "events_fts")?.[1]).toContain(
        "content='events_search'",
      );
      expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
      // The index is sound as SQLite checks it.
      db.exec("INSERT INTO events_fts (events_fts) VALUES ('integrity-check')");
    });
    const reopened = await openStore().registro("chief");
    expect((await reopened.search({ query: "pregão" })).hits.map((hit) => hit.id)).toEqual([6]);
    expect((await reopened.search({ query: "licitacao" })).total).toBe(4);
    expect(await texts(reopened)).toHaveLength(9);

    // A copy for a backup holds all of it and opens alone, whichever way it is made.
    for (const method of ["backup", "vacuum"] as const) {
      const copy = registroPath(join(root, `copy-${method}`), "chief");
      await mkdir(dirname(copy), { recursive: true });
      expect(await copyRegistro(path, copy, method)).toEqual({ events: 9 });
      const restored = await openStore(join(root, `copy-${method}`)).registro("chief");
      expect((await restored.search({ query: "pregão" })).hits.map((hit) => hit.id)).toEqual([6]);
      expect((await restored.search({ query: "licitacao" })).total).toBe(4);
      expect((await restored.append(said("a cópia aceita novos eventos"))).id).toBe(10);
      expect((await restored.search({ query: "aceita" })).total).toBe(1);
    }
  });
});

describe("a file that is not ours", () => {
  async function untouched(path: string, attempt: () => Promise<unknown>, code: string) {
    const bytes = await readFile(path);
    const before = await listing(dirname(path));
    await expect(attempt()).rejects.toMatchObject({ name: "MemoryUnavailableError", code });
    expect((await readFile(path)).equals(bytes)).toBe(true);
    expect(await listing(dirname(path))).toEqual(before);
  }

  it("refuses a file that is not a database and leaves it as it is", async () => {
    const path = registroPath(root, "chief");
    await mkdir(dirname(path), { recursive: true });
    for (const content of [
      "This is not a database, just a text file someone left where the registro should be. ".repeat(
        4,
      ),
      "tiny",
      `SQLite format 3\u0000${"\u0000".repeat(4_000)}`,
    ]) {
      await writeFile(path, content);
      const store = openStore();
      await untouched(path, () => store.registro("chief"), "not_a_database");
      // Asking again fails the same way: nothing was repaired or replaced meanwhile.
      await untouched(path, () => store.registro("chief"), "not_a_database");
    }
    // Other agents are not affected.
    expect(await texts(await openStore().registro("scout"))).toEqual([]);
    // Once a person removes the file, the next use works.
    const store = openStore();
    await expect(store.registro("chief")).rejects.toBeInstanceOf(MemoryUnavailableError);
    await rm(path);
    await (await store.registro("chief")).append(said("de volta"));
    expect(await texts(await store.registro("chief"))).toEqual(["de volta"]);
  });

  it("refuses a registro written by a newer version and leaves it as it is", async () => {
    const store = openStore();
    await (await store.registro("chief")).append(said("escrito pela versão atual"));
    await store.close();
    const path = registroPath(root, "chief");
    const newer = new DatabaseSync(path);
    newer.exec("PRAGMA user_version = 2");
    newer.close();
    expect((await readFile(path)).readInt32BE(60)).toBe(2);
    // The time the folder last changed tells whether anything was made in it, even for a moment.
    const folder = dirname(path);
    await utimes(folder, new Date(NOON), new Date(NOON));

    await untouched(path, () => openStore().registro("chief"), "newer_version");
    await untouched(path, () => openStore().registro("chief"), "newer_version");
    const error = await openStore()
      .registro("chief")
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(MemoryUnavailableError);
    // Neither a path nor anything said.
    expect((error as Error).message).toBe("The memory record was written by a newer version.");
    // The version is read from the file's header before any connection may write: opening the
    // file to find out would make a log and a lock file beside it, and remove them again.
    expect((await stat(folder)).mtimeMs).toBe(NOON);
  });

  it("sees a newer version that is still only in the write-ahead log", async () => {
    const store = openStore();
    await (await store.registro("chief")).append(said("escrito pela versão atual"));
    await store.close();
    const path = registroPath(root, "chief");
    const newer = new DatabaseSync(path);
    try {
      newer.exec("PRAGMA wal_autocheckpoint = 0; PRAGMA user_version = 2;");
      // The file's own header still says version 1.
      expect((await readFile(path)).readInt32BE(60)).toBe(1);
      await untouched(path, () => openStore().registro("chief"), "newer_version");
      expect((await readFile(path)).readInt32BE(60)).toBe(1);
    } finally {
      newer.close();
    }
  });

  it("refuses another program's database", async () => {
    const path = registroPath(root, "chief");
    await mkdir(dirname(path), { recursive: true });
    const foreign = new DatabaseSync(path);
    foreign.exec("CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('x');");
    foreign.close();
    await untouched(path, () => openStore().registro("chief"), "not_a_database");

    // Version 1, but not our tables.
    const other = registroPath(root, "scout");
    await mkdir(dirname(other), { recursive: true });
    const lookalike = new DatabaseSync(other);
    lookalike.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY); PRAGMA user_version = 1;");
    lookalike.close();
    await untouched(other, () => openStore().registro("scout"), "not_a_database");

    // Left by a program that stopped with its writes still in its write-ahead log: the log is not
    // moved into the file.
    const stopped = registroPath(root, "stopped");
    await mkdir(dirname(stopped), { recursive: true });
    const elsewhere = join(root, "elsewhere.sqlite");
    const writer = new DatabaseSync(elsewhere);
    try {
      writer.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
        CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('x');`);
      for (const suffix of ["", "-wal", "-shm"]) {
        await copyFile(`${elsewhere}${suffix}`, `${stopped}${suffix}`);
      }
    } finally {
      writer.close();
    }
    const log = await readFile(`${stopped}-wal`);
    expect(log.length).toBeGreaterThan(0);
    await untouched(stopped, () => openStore().registro("stopped"), "not_a_database");
    expect((await readFile(`${stopped}-wal`)).equals(log)).toBe(true);
  });

  it("reports a damaged registro and leaves it as it is", async () => {
    const store = openStore();
    const registro = await store.registro("chief");
    await registro.appendMany(
      Array.from({ length: 2_000 }, (_, index) => said(`evento ${index} ${"x".repeat(300)}`)),
    );
    await store.close();
    const path = registroPath(root, "chief");
    await truncate(path, Math.floor((await stat(path)).size / 5));
    await untouched(
      path,
      async () => {
        const damaged = await openStore().registro("chief");
        await damaged.events();
      },
      "corrupt",
    );
  });

  it("fails without touching anything when the folder or the file cannot be opened", async () => {
    // A regular file where the agent's folder should be.
    await mkdir(join(root, "memory"), { recursive: true });
    await writeFile(join(root, "memory", "chief"), "not a folder");
    const store = openStore();
    await expect(store.registro("chief")).rejects.toMatchObject({ code: "cannot_open" });
    expect(await readFile(join(root, "memory", "chief"), "utf8")).toBe("not a folder");
    // A folder where the database should be.
    await mkdir(registroPath(root, "scout"), { recursive: true });
    await expect(store.registro("scout")).rejects.toMatchObject({ code: "cannot_open" });
    expect(await listing(registroPath(root, "scout"))).toEqual([]);
    // The failure is not remembered: once the obstacle is gone, the record opens.
    await rm(join(root, "memory", "chief"));
    expect(await texts(await store.registro("chief"))).toEqual([]);
    // Deleting the agent removes whatever stands in its place.
    await store.delete("scout");
    expect(await listing(join(root, "memory"))).toEqual(["chief"]);
  });

  it("opens an empty file as a new registro", async () => {
    const path = registroPath(root, "chief");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "");
    const registro = await openStore().registro("chief");
    await registro.append(said("primeiro"));
    expect(await texts(registro)).toEqual(["primeiro"]);
  });

  it("refuses a memory.json from a newer version, or one it cannot read, and keeps it", async () => {
    for (const [content, code] of [
      ['{"version":2}', "newer_version"],
      ['{"version":"1"}', "corrupt"],
      ["{}", "corrupt"],
      ["not json", "corrupt"],
      ['{"version":0}', "corrupt"],
    ] as const) {
      await writeFile(join(root, MEMORY_STATE_FILE), content);
      const store = openStore();
      await expect(store.registro("chief")).rejects.toMatchObject({ code });
      expect(await readFile(join(root, MEMORY_STATE_FILE), "utf8")).toBe(content);
      expect(await listing(join(root, "memory"))).toEqual([]);
    }
    // Fixed by hand: the same store works again.
    const store = openStore();
    await expect(store.registro("chief")).rejects.toMatchObject({ code: "corrupt" });
    await writeFile(join(root, MEMORY_STATE_FILE), '{"version":1}');
    expect(await texts(await store.registro("chief"))).toEqual([]);
    expect(await readFile(join(root, MEMORY_STATE_FILE), "utf8")).toBe('{"version":1}');
  });
});
