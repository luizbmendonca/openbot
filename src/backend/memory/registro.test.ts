// @vitest-environment node
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type MemoryEventInput,
  markerKey,
  memoryTypeOf,
  messageKey,
  promptKey,
  toolCallKey,
  toolResultKey,
  visibilityFor,
} from "./events";
import {
  MEMORY_INDEXED_CHARS,
  MEMORY_OPEN_CHARS,
  MEMORY_QUERY_TERMS,
  MEMORY_SEARCH_EXCERPT_CHARS,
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
    // Only the start of a text is read for its excerpt: this much white space hides the rest.
    expect(padded?.excerpt).toBe("…");
    expect(emoji?.excerpt.length).toBeLessThanOrEqual(MEMORY_TIMELINE_EXCERPT_CHARS);
    expect(emoji?.excerpt).toMatch(/^(?:🙂)+…$/u);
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

    await untouched(path, () => openStore().registro("chief"), "newer_version");
    await untouched(path, () => openStore().registro("chief"), "newer_version");
    const error = await openStore()
      .registro("chief")
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(MemoryUnavailableError);
    // Neither a path nor anything said.
    expect((error as Error).message).toBe("The memory record was written by a newer version.");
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
