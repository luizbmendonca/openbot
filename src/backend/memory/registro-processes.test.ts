// @vitest-environment node
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { breakProcessIndex } from "../testing/damaged-record";
import {
  type MemoryEventInput,
  messageKey,
  toolCallKey,
  toolResultKey,
  visibilityFor,
} from "./events";
import type { NoteWrite } from "./notebook";
import type { ProcessBuilt, ProcessLabel, ProcessSource, ProcessSourceRole } from "./process-types";
import {
  copyRegistro,
  MemoryStore,
  MemoryUnavailableError,
  PROCESS_CHANGE_MAX,
  PROCESS_HEADS_MAX,
  PROCESS_PARTS_MAX,
  PROCESS_ROWS_MAX,
  ProcessesUnavailableError,
  type Registro,
  registroPath,
} from "./registro";

/** The memories of jobs inside a record: what a build writes, what upkeep labels, what is read. */

const ZONE = "America/Sao_Paulo";
const NOON = Date.UTC(2027, 0, 4, 15);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PROCESSES_TABLES = [
  "process_label_sources",
  "process_labels",
  "process_sources",
  "process_tries",
  "processes",
  "processes_fts",
];
const NOTEBOOK_TABLES = ["note_closures", "note_replaces", "note_sources", "notes"];

let root: string;
let stores: MemoryStore[];
let sequence: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-registro-processes-"));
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

function direct<T>(work: (db: DatabaseSync) => T, path = registroPath(root, "chief")): T {
  const db = new DatabaseSync(path);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** Every row of the tables of the jobs, the words of their index included. */
function stored(path?: string): Record<string, unknown[]> {
  return direct(
    (db) =>
      Object.fromEntries(
        PROCESSES_TABLES.map((table) => [
          table,
          db.prepare(`SELECT rowid AS row, * FROM ${table} ORDER BY rowid`).all(),
        ]),
      ),
    path,
  );
}

function tables(like: string): string[] {
  return direct((db) =>
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ORDER BY name")
      .all(like)
      .map((row) => String(row.name)),
  );
}

/** Takes from a closed record what phase 02's build did not make; with `notebook`, phase 01's. */
function asBefore({ notebook = false } = {}): void {
  direct((db) => {
    for (const table of PROCESSES_TABLES) db.exec(`DROP TABLE ${table}`);
    db.exec("DELETE FROM meta WHERE key LIKE 'processes%'");
    if (!notebook) return;
    for (const table of NOTEBOOK_TABLES) db.exec(`DROP TABLE ${table}`);
    db.exec("DELETE FROM meta WHERE key = 'notebook_version'");
  });
}

function event(
  kind: MemoryEventInput["kind"],
  text: string,
  overrides: Partial<MemoryEventInput> = {},
): MemoryEventInput {
  sequence += 1;
  const turnId = "t1";
  const callId = `c${sequence}`;
  const key =
    kind === "tool_call"
      ? toolCallKey(turnId, callId)
      : kind === "tool_result"
        ? toolResultKey(turnId, callId)
        : messageKey(`m${sequence}`);
  return {
    key,
    at: NOON + sequence * 1_000,
    kind,
    actor: kind === "message" ? "person" : kind === "tool_result" ? "tool" : "agent",
    visibility: visibilityFor(kind),
    text,
    turnId,
    ...overrides,
  };
}

interface Told {
  request: string;
  before?: string;
  after?: string;
  body?: string;
  at?: number;
  /** The arguments of its one step, and the agent's last answer. */
  step?: string;
  answer?: string;
}

/** Records a job of one step and returns what a build would write of it. */
async function recorded(registro: Registro, told: Told): Promise<ProcessBuilt> {
  const parts: [ProcessSourceRole, MemoryEventInput][] = [
    ...(told.before
      ? ([
          ["before", event("message", told.before)],
          ["before", event("answer", "resposta anterior do agente")],
        ] as [ProcessSourceRole, MemoryEventInput][])
      : []),
    ["request", event("message", told.request)],
    [
      "step",
      event("tool_call", told.step ?? '{"text":"loja A"}', { tool: "scenario.save_report" }),
    ],
    ["result", event("answer", told.answer ?? "Pronto.")],
    ...(told.after
      ? ([["after", event("message", told.after)]] as [ProcessSourceRole, MemoryEventInput][])
      : []),
  ];
  const ids = await registro.appendMany(parts.map(([, input]) => input));
  const sources: ProcessSource[] = parts.map(([role], index) => ({ eventId: ids[index].id, role }));
  const idOf = (role: ProcessSourceRole) =>
    sources.find((source) => source.role === role)?.eventId ?? 0;
  const at = told.at ?? NOON;
  return {
    id: idOf("request"),
    startedAt: at,
    endedAt: at + 60_000,
    askedBy: "person",
    origin: "live",
    provider: "codex",
    ended: "finished",
    steps: 1,
    failedSteps: 0,
    request: told.request.slice(0, 200),
    body: told.body ?? `Request: "${told.request}"`,
    zone: ZONE,
    bodyVersion: 1,
    lastSaid: idOf("after"),
    lastSaidAt: told.after ? at + 120_000 : 0,
    sources,
  };
}

type Part = [ProcessSourceRole, MemoryEventInput];

/** Records entries, the request among them, and returns the job that rests on them. */
async function made(registro: Registro, parts: Part[]): Promise<ProcessBuilt> {
  const written = await registro.appendMany(parts.map(([, input]) => input));
  const sources = written.map(({ id }, at) => ({ eventId: id, role: parts[at][0] }));
  const request = parts.findIndex(([role]) => role === "request");
  const text = parts[request][1].text;
  return {
    ...(await recorded(registro, { request: text })),
    id: sources[request].eventId,
    lastSaid: 0,
    sources,
  };
}

function labelled(fields: Partial<ProcessLabel> = {}): ProcessLabel {
  return {
    title: "Relatório semanal de vendas",
    family: "relatório semanal de vendas",
    familyKey: "relatorio semanal de vendas",
    keywords: ["faturamento", "lojas"],
    verdict: "no_answer",
    saidTo: 0,
    relabelled: false,
    labelledAt: NOON + HOUR,
    runId: "run-1",
    sources: [],
    ...fields,
  };
}

/** Writes the jobs from the state the record has now, which moves on by one. */
async function build(registro: Registro, ...rows: ProcessBuilt[]): Promise<void> {
  const { state } = await registro.processState();
  const next = String(Number(state ?? 0) + 1);
  expect(
    await registro.writeProcesses({ rows, builtAt: NOON + DAY, state: next, expected: state }),
  ).toBe(true);
}

const label = (registro: Registro, id: number, value = labelled()) =>
  registro.changeLabels([id], () => ({
    value: null,
    writes: [{ type: "label", id, label: value }],
  }));

async function opened(store = openStore()): Promise<Registro> {
  return store.registro("chief");
}

const found = async (registro: Registro, query: string, period = {}) =>
  (await registro.searchProcesses({ query, ...period })).hits.map(({ id }) => id);

/** What works on a record whatever becomes of its jobs. */
async function expectTheRestToWork(registro: Registro): Promise<void> {
  const { id } = await registro.append(event("message", "segue o teto"));
  expect((await registro.search({ query: "teto" })).hits[0].id).toBe(id);
  expect(await registro.notebookProblem()).toBeNull();
  const { written } = await registro.changeNotes(() => ({
    value: null,
    writes: [note(id)],
  }));
  expect(written[0].added).toBe(true);
  expect(await registro.eventParts([id])).toHaveLength(1);
}

function note(eventId: number): NoteWrite {
  sequence += 1;
  return {
    type: "create",
    key: `tool:t1:${sequence}`,
    kind: "decision",
    text: "O teto",
    basis: "person",
    origin: "agent",
    validFrom: null,
    validUntil: null,
    due: null,
    knownAt: NOON,
    turnId: "t1",
    runId: null,
    sources: [{ role: "statement", eventId, quote: "o teto" }],
    replaces: [],
  };
}

describe("a record made before the memories of jobs", () => {
  it.each([
    ["phase 01", true],
    ["phase 02", false],
  ])("opens with everything it had and gains the tables (%s)", async (_, notebook) => {
    const store = openStore();
    const before = await opened(store);
    await before.appendMany([event("message", "O teto é R$ 35 mil"), event("answer", "Certo.")]);
    if (!notebook) await before.changeNotes(() => ({ value: null, writes: [note(1)] }));
    const events = await before.events();
    await store.close();
    asBefore({ notebook });
    expect(tables("process%")).toEqual([]);

    const registro = await store.registro("chief");
    expect(tables("process%")).toEqual(expect.arrayContaining(PROCESSES_TABLES));
    expect(await registro.events()).toEqual(events);
    expect(await registro.notes()).toHaveLength(notebook ? 0 : 1);
    expect(await registro.processProblem()).toBeNull();
    expect(await registro.getMeta("processes_version")).toBe("1");
    expect(await registro.getMeta("notebook_version")).toBe("1");
    expect(direct((db) => db.prepare("PRAGMA user_version").get())).toEqual({ user_version: 1 });
    expect(await registro.processState()).toEqual({ state: null, lastEventId: 2 });
    expect(await registro.processHeads()).toEqual([]);
    const job = await recorded(registro, { request: "Monte o relatório" });
    await build(registro, job);
    // Opening again changes nothing.
    await store.close();
    expect(await (await store.registro("chief")).processHeads()).toHaveLength(1);
    await expectTheRestToWork(await store.registro("chief"));
  });

  it("keeps working while a lock keeps the tables from it, and gains them afterwards", async () => {
    const store = openStore();
    await (await opened(store)).append(event("message", "O teto"));
    await store.close();
    asBefore();
    const holder = new DatabaseSync(registroPath(root, "chief"));
    try {
      holder.exec("BEGIN IMMEDIATE");
      const registro = await store.registro("chief");
      expect(await registro.events()).toHaveLength(1);
      await expect(registro.processProblem()).rejects.toMatchObject({
        name: "MemoryUnavailableError",
        code: "io",
      });
      holder.exec("COMMIT");
      expect(await registro.processHeads()).toEqual([]);
    } finally {
      holder.close();
    }
  });

  it("writes the tables as the map gives them", async () => {
    await opened();
    const columns = (table: string) =>
      direct((db) => db.prepare(`PRAGMA table_info(${table})`).all()).map((column) =>
        [column.name, column.type, column.notnull ? "not null" : "", column.pk ? "key" : ""]
          .filter(Boolean)
          .join(" "),
      );
    expect(columns("processes")).toEqual([
      "id INTEGER key",
      "started_at INTEGER not null",
      "ended_at INTEGER not null",
      "asked_by TEXT not null",
      "origin TEXT not null",
      "provider TEXT",
      "ended TEXT not null",
      "steps INTEGER not null",
      "failed_steps INTEGER not null",
      "request TEXT not null",
      "body TEXT not null",
      "zone TEXT not null",
      "body_version INTEGER not null",
      "last_said INTEGER not null",
      "last_said_at INTEGER not null",
      "built_at INTEGER not null",
    ]);
    expect(columns("processes_fts").map((name) => name.trim())).toEqual(["label", "said", "body"]);
    const indexed = (name: string) =>
      direct((db) => db.prepare(`PRAGMA index_info(${name})`).all()).map((row) => row.name);
    expect(indexed("process_sources_event")).toEqual(["event_id"]);
    expect(indexed("process_label_sources_event")).toEqual(["event_id"]);
  });
});

describe("memories of jobs that cannot be used", () => {
  /** Every method of the jobs, and the callbacks none of them may reach. */
  function attempts(registro: Registro) {
    const decide = vi.fn(() => ({ value: null, writes: [] }));
    const first = vi.fn(() => "1");
    return {
      calls: () => [
        registro.processState(),
        registro.startProcesses(first),
        registro.processHeads(),
        registro.processes([1]),
        registro.searchProcesses({ query: "relatório" }),
        registro.writeProcesses({ rows: [], builtAt: NOON, state: "2", expected: "1" }),
        registro.changeLabels([1], decide),
      ],
      callbacks: [decide, first],
    };
  }

  it.each([
    ["2", "newer_version"],
    ["1.5", "corrupt"],
    ["um", "corrupt"],
    ["0", "corrupt"],
  ])("leave the rest of the record working (version %s)", async (version, problem) => {
    const store = openStore();
    const before = await opened(store);
    await build(before, await recorded(before, { request: "Monte o relatório" }));
    await store.close();
    direct((db) =>
      db.prepare("UPDATE meta SET value = ? WHERE key = 'processes_version'").run(version),
    );
    const rows = stored();

    const registro = await store.registro("chief");
    expect(await registro.processProblem()).toBe(problem);
    const { calls, callbacks } = attempts(registro);
    for (const call of calls()) {
      const error = await call.catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(ProcessesUnavailableError);
      expect(error).toBeInstanceOf(MemoryUnavailableError);
      expect(error).toMatchObject({ name: "ProcessesUnavailableError", code: problem, problem });
    }
    for (const callback of callbacks) expect(callback).not.toHaveBeenCalled();
    await expectTheRestToWork(registro);
    expect(await registro.getMeta("processes_version")).toBe(version);
    await store.close();
    expect(stored()).toEqual(rows);
  });

  it.each(PROCESSES_TABLES)("are not made again when %s is gone", async (table) => {
    const store = openStore();
    const before = await opened(store);
    await build(before, await recorded(before, { request: "Monte o relatório" }));
    await store.close();
    direct((db) => db.exec(`DROP TABLE ${table}`));
    const registro = await store.registro("chief");
    expect(await registro.processProblem()).toBe("corrupt");
    await expect(registro.processHeads()).rejects.toMatchObject({ problem: "corrupt" });
    await expectTheRestToWork(registro);
    expect(tables(table)).toEqual([]);
  });

  it("are apart from a notebook that cannot be used", async () => {
    const store = openStore();
    const before = await opened(store);
    await store.close();
    direct((db) => db.exec("UPDATE meta SET value = '2' WHERE key = 'notebook_version'"));
    expect(await before.eventId("x").catch(() => "closed")).toBe("closed");
    const registro = await store.registro("chief");
    expect(await registro.notebookProblem()).toBe("newer_version");
    expect(await registro.processProblem()).toBeNull();
    await build(registro, await recorded(registro, { request: "Monte o relatório" }));
    expect(await found(registro, "relatório")).toEqual([1]);
  });

  it("gain their tables beside a notebook that is damaged", async () => {
    const store = openStore();
    await opened(store);
    await store.close();
    asBefore();
    direct((db) => db.exec("DROP TABLE notes"));
    const registro = await store.registro("chief");
    expect(await registro.notebookProblem()).toBe("corrupt");
    expect(await registro.processHeads()).toEqual([]);
  });

  it("say so when their search index is damaged, write nothing and are still read", async () => {
    const store = openStore();
    const before = await opened(store);
    const job = await recorded(before, { request: "Monte o relatório" });
    await build(before, job);
    await store.close();
    breakProcessIndex(registroPath(root, "chief"));

    const registro = await store.registro("chief");
    expect(await registro.processProblem()).toBeNull();
    const next = await recorded(registro, { request: "Monte a ata" });
    const failures = [
      registro.searchProcesses({ query: "relatório" }),
      registro.writeProcesses({ rows: [next], builtAt: NOON, state: "2", expected: "1" }),
      label(registro, job.id),
    ];
    for (const failure of failures) {
      const error = await failure.catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(MemoryUnavailableError);
      expect(error).not.toBeInstanceOf(ProcessesUnavailableError);
      expect(error).toMatchObject({
        code: "corrupt",
        message: "The memory record is damaged.",
      });
    }
    expect((await registro.processState()).state).toBe("1");
    expect((await registro.processHeads()).map(({ id, label }) => [id, label])).toEqual([
      [job.id, null],
    ]);
    expect((await registro.processes([job.id]))[0].body).toBe(job.body);
    await expectTheRestToWork(registro);
  });
});

describe("the state of the building", () => {
  it("is started once, from the last event, and read with it", async () => {
    const registro = await opened();
    await registro.appendMany([event("message", "um"), event("message", "dois")]);
    const first = vi.fn((last: number) => JSON.stringify({ read: last, open: last + 1 }));
    const started = { state: '{"read":2,"open":3}', lastEventId: 2 };
    expect(await registro.startProcesses(first)).toEqual(started);
    await registro.append(event("message", "três"));
    expect(await registro.startProcesses(first)).toEqual({ ...started, lastEventId: 3 });
    expect(first).toHaveBeenCalledTimes(1);
    expect(await registro.processState()).toEqual({ ...started, lastEventId: 3 });
    expect(await registro.getMeta("processes.state")).toBe(started.state);
  });

  it("keeps a write from a pass that another one overtook", async () => {
    const registro = await opened();
    const other = await openStore().registro("chief");
    const job = await recorded(registro, { request: "Monte o relatório" });
    const pass = { rows: [job], builtAt: NOON, expected: null };
    expect(await registro.writeProcesses({ ...pass, state: "a" })).toBe(true);
    const rows = stored();
    const late = { ...pass, rows: [{ ...job, body: "outro" }], state: "b" };
    expect(await registro.writeProcesses(late)).toBe(false);
    expect(await other.writeProcesses({ ...late, expected: "z" })).toBe(false);
    expect(stored()).toEqual(rows);
    expect((await registro.processState()).state).toBe("a");
    // A pass with nothing to write moves the state alone.
    expect(await other.writeProcesses({ rows: [], builtAt: NOON, state: "b", expected: "a" })).toBe(
      true,
    );
    expect((await registro.processState()).state).toBe("b");
    expect(await registro.processHeads()).toHaveLength(1);
  });
});

describe("writing jobs", () => {
  it("keeps every column and every source, and gives them back", async () => {
    const registro = await opened();
    const job: ProcessBuilt = {
      ...(await recorded(registro, {
        before: "Bom dia",
        request: "Monte o relatório",
        after: "faltou a coluna",
      })),
      askedBy: "routine",
      origin: "seed",
      provider: null,
      ended: "interrupted",
      steps: 7,
      failedSteps: 2,
    };
    await build(registro, job);
    const { body, sources, ...columns } = job;
    const head = { ...columns, builtAt: NOON + DAY, label: null, tries: null };
    expect(await registro.processHeads()).toEqual([head]);
    expect(await registro.processes([job.id])).toEqual([{ ...head, body, sources }]);
    expect(sources.map(({ role }) => role)).toEqual([
      "before",
      "before",
      "request",
      "step",
      "result",
      "after",
    ]);
  });

  it("replaces a job whole: row, sources and what a search finds", async () => {
    const registro = await opened();
    const job = await recorded(registro, {
      request: "Monte o relatório",
      body: "primeiro corpo",
      step: "primeiro passo",
    });
    await build(registro, job);
    expect(await found(registro, "primeiro")).toEqual([job.id]);
    const { id: step } = await registro.append(event("tool_call", "segundo passo"));
    const { id: said } = await registro.append(event("message", "faltou a variação"));
    const again: ProcessBuilt = {
      ...job,
      body: "segundo texto",
      lastSaid: said,
      lastSaidAt: NOON + HOUR,
      sources: [
        ...job.sources.filter(({ role }) => role !== "step"),
        { eventId: step, role: "step" },
        { eventId: said, role: "after" },
      ],
    };
    await build(registro, again);
    const [row] = await registro.processes([job.id]);
    expect(row).toMatchObject({ body: "segundo texto", lastSaid: said, sources: again.sources });
    expect(await registro.processHeads()).toHaveLength(1);
    expect(await found(registro, "primeiro")).toEqual([]);
    expect(await found(registro, "segundo")).toEqual([job.id]);
    expect(await found(registro, "variação")).toEqual([job.id]);
    expect(stored().processes_fts).toHaveLength(1);
  });

  it("takes a request without a word, as a message with only an attachment is", async () => {
    const registro = await opened();
    const job = await recorded(registro, { request: "", body: "corpo" });
    await build(registro, job);
    expect((await registro.processHeads())[0].request).toBe("");
  });

  it("stores a NUL and half a surrogate pair as the record does", async () => {
    const registro = await opened();
    const job = await recorded(registro, { request: "a\u0000b", body: "x\u0000y \ud83d fim" });
    await build(registro, job);
    expect((await registro.processes([job.id]))[0]).toMatchObject({
      request: "a\uFFFDb",
      body: "x\uFFFDy \uFFFD fim",
    });
  });

  it("leaves nothing of a write that fails in the middle", async () => {
    const registro = await opened();
    const kept = await recorded(registro, { request: "Monte o relatório" });
    await build(registro, kept);
    await label(registro, kept.id);
    const before = stored();
    const changed = { ...kept, body: "outro corpo" };
    const next = await recorded(registro, { request: "Monte a ata" });
    const [source, ...others] = next.sources;
    const bad: ProcessBuilt[] = [
      { ...next, sources: others },
      { ...next, sources: [] },
      { ...next, sources: [...next.sources, { eventId: 99, role: "step" }] },
      { ...next, sources: [...next.sources, { ...source, role: "before" }] },
      { ...next, sources: [source, { ...others[0], role: "x" as ProcessSourceRole }] },
      { ...next, id: 99 },
      { ...next, id: -next.id },
      { ...next, ended: "x" as ProcessBuilt["ended"] },
      { ...next, origin: "import" as ProcessBuilt["origin"] },
      { ...next, askedBy: "x" as ProcessBuilt["askedBy"] },
      { ...next, steps: 1.5 },
      { ...next, startedAt: Number.NaN },
      { ...next, body: "" },
    ];
    const attempt = (...rows: ProcessBuilt[]) =>
      registro.writeProcesses({ rows, builtAt: NOON, state: "2", expected: "1" });
    for (const failing of bad) {
      const error = await attempt(changed, failing).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).not.toMatch(/ata|relatório/);
    }
    // The database itself fails after the row and its first source were written.
    direct((db) =>
      db.exec(`CREATE TRIGGER fails BEFORE INSERT ON process_sources WHEN NEW.role = 'result'
        BEGIN SELECT RAISE(ABORT, 'no room'); END`),
    );
    await expect(attempt(changed, next)).rejects.toMatchObject({
      name: "MemoryUnavailableError",
      code: "io",
    });
    direct((db) => db.exec("DROP TRIGGER fails"));
    expect(stored()).toEqual(before);
    expect((await registro.processState()).state).toBe("1");
    expect(await attempt(changed, next)).toBe(true);
    expect(await registro.processHeads()).toHaveLength(2);
  });

  it("is refused while another connection holds the file, and works afterwards", async () => {
    const registro = await opened();
    const job = await recorded(registro, { request: "Monte o relatório" });
    const holder = new DatabaseSync(registroPath(root, "chief"));
    try {
      holder.exec("BEGIN IMMEDIATE");
      const attempt = { rows: [job], builtAt: NOON, state: "1", expected: null };
      await expect(registro.writeProcesses(attempt)).rejects.toMatchObject({ code: "io" });
      expect(await registro.processHeads()).toEqual([]);
      holder.exec("COMMIT");
      expect(await registro.writeProcesses(attempt)).toBe(true);
    } finally {
      holder.close();
    }
  });

  it("goes with a copy, and with a deleted agent; no agent sees another's", async () => {
    const store = openStore();
    const registro = await opened(store);
    const job = await recorded(registro, { request: "Monte o relatório" });
    await build(registro, job);
    await label(registro, job.id);
    const rows = await registro.processes([job.id]);
    const other = await store.registro("other");
    expect(await other.processHeads()).toEqual([]);
    expect(await found(other, "relatório")).toEqual([]);

    for (const method of ["backup", "vacuum"] as const) {
      const home = join(root, method);
      const target = registroPath(home, "chief");
      await mkdir(dirname(target), { recursive: true });
      await copyRegistro(registroPath(root, "chief"), target, method);
      const copy = await openStore(home).registro("chief");
      expect(await copy.processes([job.id])).toEqual(rows);
      expect(await copy.processState()).toEqual(await registro.processState());
      expect(await found(copy, "faturamento")).toEqual([job.id]);
      const { id: step } = await copy.append(event("tool_call", "na cópia"));
      const sources: ProcessSource[] = [...job.sources, { eventId: step, role: "step" }];
      await build(copy, { ...job, body: "na cópia", sources });
      expect(await found(copy, "cópia")).toEqual([job.id]);
    }

    await store.delete("chief");
    expect(await readdir(join(root, "memory"))).toEqual(["other"]);
    const fresh = await store.registro("chief");
    expect(await fresh.processHeads()).toEqual([]);
    expect(await fresh.processState()).toEqual({ state: null, lastEventId: 0 });
  });
});

describe("labels", () => {
  it("are kept with their sources and tries, and never change what was built", async () => {
    const registro = await opened();
    const job = await recorded(registro, {
      request: "Monte o relatório",
      after: "faltou a coluna",
    });
    const plain = await recorded(registro, { request: "Monte a ata" });
    await build(registro, job, plain);
    const before = stored();
    const value = labelled({
      verdict: "corrected",
      saidTo: job.lastSaid,
      runId: null,
      sources: [{ eventId: job.lastSaid, quote: "faltou a coluna" }],
    });
    const tries = { count: 2, at: NOON, code: "quote_not_found" };
    const seen = await registro.changeLabels([plain.id, 77, job.id], (jobs) => ({
      value: jobs.map(({ id, label: now, lastSaid }) => [id, now, lastSaid]),
      writes: [
        { type: "label", id: job.id, label: value },
        { type: "tries", id: plain.id, tries },
      ],
    }));
    expect(seen).toEqual([
      [plain.id, null, 0],
      [job.id, null, job.lastSaid],
    ]);
    const heads = await registro.processHeads();
    expect(heads.map(({ id, label: now, tries: tried }) => [id, now, tried])).toEqual([
      [plain.id, null, tries],
      [job.id, value, null],
    ]);
    expect(await registro.processes([job.id])).toMatchObject([{ label: value, body: job.body }]);
    const after = stored();
    expect(after.processes).toEqual(before.processes);
    expect(after.process_sources).toEqual(before.process_sources);

    // A relabel takes the place of the label, its sources too; the tries go when they are given back.
    await registro.changeLabels([job.id, plain.id], () => ({
      value: null,
      writes: [
        { type: "label", id: job.id, label: { ...value, relabelled: true, sources: [] } },
        { type: "tries", id: plain.id, tries: null },
      ],
    }));
    const [ata, report] = await registro.processHeads();
    expect(ata.tries).toBeNull();
    expect(report.label).toEqual({ ...value, relabelled: true, sources: [] });
    expect(stored().processes_fts).toHaveLength(2);
  });

  it("stay, and are still searched, when the job is built again", async () => {
    const registro = await opened();
    const job = await recorded(registro, { request: "Monte o relatório" });
    await build(registro, job);
    const tries = { count: 1, at: NOON, code: "label_invalid" };
    await registro.changeLabels([job.id], () => ({
      value: null,
      writes: [
        {
          type: "label",
          id: job.id,
          label: labelled({ sources: [{ eventId: job.id, quote: "Monte" }] }),
        },
        { type: "tries", id: job.id, tries },
      ],
    }));
    const before = stored();
    const { id: step } = await registro.append(event("tool_call", "passo refeito"));
    await build(registro, {
      ...job,
      body: "corpo refeito",
      sources: [...job.sources, { eventId: step, role: "step" }],
    });
    const after = stored();
    for (const table of ["process_labels", "process_label_sources", "process_tries"]) {
      expect(after[table]).toEqual(before[table]);
    }
    expect((await registro.processHeads())[0].tries).toEqual(tries);
    expect(await found(registro, "faturamento refeito")).toEqual([job.id]);
  });

  it("leave nothing of a change that fails in the middle", async () => {
    const registro = await opened();
    const job = await recorded(registro, { request: "Monte o relatório" });
    const outside = await recorded(registro, { request: "Monte a ata" });
    await build(registro, job, outside);
    const before = stored();
    const quoted = { eventId: job.id, quote: "Monte" };
    const bad = [
      labelled({ title: "" }),
      labelled({ family: "" }),
      labelled({ keywords: [""] }),
      labelled({ verdict: "x" as ProcessLabel["verdict"] }),
      labelled({ sources: [{ eventId: 99, quote: "x" }] }),
      // One line for one entry: two quotations of the same entry are the caller's to join.
      labelled({ sources: [quoted, { ...quoted, quote: "relatório" }] }),
    ];
    for (const failing of bad) {
      const change = registro.changeLabels([job.id], () => ({
        value: null,
        writes: [
          { type: "label", id: job.id, label: labelled() },
          { type: "label", id: job.id, label: failing },
        ],
      }));
      await expect(change).rejects.toBeInstanceOf(TypeError);
    }
    await expect(
      registro.changeLabels([job.id], () => ({
        value: null,
        writes: [{ type: "tries", id: outside.id, tries: null }],
      })),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      registro.changeLabels([job.id], () => {
        throw new Error("a bug");
      }),
    ).rejects.toMatchObject({ code: "io" });
    direct((db) =>
      db.exec(`CREATE TRIGGER fails BEFORE INSERT ON process_label_sources
        BEGIN SELECT RAISE(ABORT, 'no room'); END`),
    );
    await expect(label(registro, job.id, labelled({ sources: [quoted] }))).rejects.toMatchObject({
      name: "MemoryUnavailableError",
      code: "io",
    });
    expect(stored()).toEqual(before);
    direct((db) => db.exec("DROP TRIGGER fails"));
    await label(registro, job.id, labelled({ sources: [quoted] }));
    expect((await registro.processHeads())[1].label?.sources).toEqual([quoted]);
  });
});

describe("searching jobs", () => {
  /** The weekly report, the monthly closing and the minutes: ids in this order. */
  async function three(registro: Registro): Promise<number[]> {
    const jobs = [
      await recorded(registro, { request: "Faça o relatório semanal de vendas", at: NOON }),
      await recorded(registro, { request: "Faça o fechamento mensal", at: NOON + DAY }),
      await recorded(registro, { request: "Escreva a ata da reunião", at: NOON + 2 * DAY }),
    ];
    await build(registro, ...jobs);
    return jobs.map(({ id }) => id);
  }

  it("finds the weekly report and not another job that shares only common words", async () => {
    const registro = await opened();
    const [report, closing] = await three(registro);
    const query = "faça o relatório desta semana";
    const result = await registro.searchProcesses({ query });
    expect(result).toMatchObject({ matched: "all", total: 1 });
    expect(result.terms).toEqual(["faça", "o", "relatório", "desta", "semana"]);
    expect(result.hits).toEqual((await registro.processHeads()).filter(({ id }) => id === report));
    // Every term: the two jobs that hold it. As a whole word it is a common one.
    const all = await registro.searchProcesses({ query: "FAC*" });
    expect(all).toMatchObject({ matched: "all", total: 2 });
    expect(all.hits.map(({ id }) => id).sort()).toEqual([report, closing]);
  });

  it("lists a job by one word of the work that its request holds, whatever the others are", async () => {
    const registro = await opened();
    const [report] = await three(registro);
    expect(await found(registro, "o relatório da xyz")).toEqual([report]);
    // The same word twice, whatever its case and accents, is one term.
    expect(await found(registro, "relatório RELATORIO, xyz")).toEqual([report]);
    expect(await registro.searchProcesses({ query: "relatório inexistente" })).toMatchObject({
      hits: [{ id: report }],
      total: 1,
      matched: "any",
    });
    // Twice the same word that is there does not make up for one that is not.
    expect((await registro.searchProcesses({ query: "relatório RELATORIO, xyz" })).matched).toBe(
      "any",
    );
    expect((await registro.searchProcesses({ query: "relatório RELATORIO," })).matched).toBe("all");
    expect(await found(registro, "o da xyz")).toEqual([]);
    // A term with a digit finds no job.
    expect(await found(registro, "relatório 2027 xyz")).toEqual([report]);
    for (const nothing of ["", "  ", "!!!", '"']) {
      expect(await registro.searchProcesses({ query: nothing })).toMatchObject({
        hits: [],
        total: 0,
      });
    }
  });

  it("reads terms as the search over events does", async () => {
    const registro = await opened();
    const [report, closing] = await three(registro);
    expect(await found(registro, "relat*")).toEqual([report]);
    expect(await found(registro, '"fechamento mensal"')).toEqual([closing]);
    expect(await found(registro, '"mensal fechamento"')).toEqual([]);
    expect(await found(registro, "NOT body:x) OR (")).toEqual([]);
    const job = await recorded(registro, {
      request: "Exporte",
      step: '1. save {"text":"linha\\nLicita\\u00e7\\u00e3o"}',
    });
    await build(registro, job);
    expect(await found(registro, "licitação")).toEqual([job.id]);
  });

  it("finds a job by a keyword of its label that is nowhere in its body", async () => {
    const registro = await opened();
    const [report] = await three(registro);
    expect(await found(registro, "faturamento")).toEqual([]);
    await label(registro, report);
    expect(await found(registro, "faturamento")).toEqual([report]);
    await label(registro, report, labelled({ keywords: ["receita"] }));
    expect(await found(registro, "faturamento")).toEqual([]);
  });

  it("finds a job by what the person said before and after it, cut from the body or not", async () => {
    const registro = await opened();
    const job = await recorded(registro, {
      before: "segue a planilha",
      request: "Monte o relatório",
      after: "ordene por valor",
      body: "corpo",
    });
    await build(registro, job);
    for (const query of ["planilha", "monte", "ordene"]) {
      expect(await found(registro, query)).toEqual([job.id]);
    }
    // What the agent answered before it is not what was said.
    expect(await found(registro, "resposta anterior")).toEqual([]);
  });

  it("puts a word of the label first, then one that was said, and one of the work alone only without them", async () => {
    const registro = await opened();
    const told = { request: "Um pedido qualquer", step: "um passo qualquer" };
    const byLabel = await recorded(registro, told);
    const bySaid = await recorded(registro, { ...told, request: "Um pedido zebra" });
    const later = NOON + DAY;
    const byBody = await recorded(registro, { ...told, step: "um passo zebra", at: later });
    // Enough others that the word is a rare one.
    const others = [];
    for (let index = 0; index < 8; index += 1) others.push(await recorded(registro, told));
    await build(registro, byLabel, bySaid, byBody, ...others);
    await label(
      registro,
      byLabel.id,
      labelled({ title: "zebra", family: "um", familyKey: "um", keywords: ["dois"] }),
    );
    expect(await found(registro, "zebra")).toEqual([byLabel.id, bySaid.id]);
    // The work is enough only for a word that no label and no request holds.
    expect(await found(registro, "zebra", { from: later })).toEqual([byBody.id]);
    // Newest first among equals.
    const equal = await found(registro, "qualquer", { limit: 200 });
    const same = others.map(({ id }) => id).reverse();
    expect(equal.filter((id) => same.includes(id))).toEqual(same);
  });

  it("keeps the jobs that overlap a period", async () => {
    const registro = await opened();
    const [report, closing] = await three(registro);
    const query = "faç*";
    const from = NOON + 60_000;
    expect(await found(registro, query, { from, to: from + 1 })).toEqual([report]);
    expect(await found(registro, query, { from: from + 1, to: NOON + DAY })).toEqual([]);
    expect(await found(registro, query, { from: from + 1, to: NOON + DAY + 1 })).toEqual([closing]);
    expect(await found(registro, query, { to: NOON })).toEqual([]);
    expect(await found(registro, query, { to: NOON + 0.5 })).toEqual([report]);
    // A clock put back while a job ran: it still was under way between its two times.
    const back = await recorded(registro, { request: "Exporte", at: NOON + 9 * DAY });
    await build(registro, { ...back, endedAt: NOON + 8 * DAY });
    const between = { from: NOON + 8.5 * DAY, to: NOON + 8.6 * DAY };
    expect(await found(registro, "exporte", between)).toEqual([back.id]);
    const both = "faça o relatório desta semana";
    expect(await found(registro, both, { from: null, to: null })).toEqual([report]);
    expect(await found(registro, both, { from: NOON + DAY })).toEqual([]);
    await expect(found(registro, query, { from: Number.NaN })).rejects.toBeInstanceOf(TypeError);
  });

  const WEEKLY = {
    request: "Monte o relatório semanal de vendas da loja",
    step: '{"text":"loja A 120, loja B 340"}',
    answer: "Pronto, o relatório está em report.md.",
  };

  it("finds the owner's weekly report by other forms of its words", async () => {
    const registro = await opened();
    const report = await recorded(registro, WEEKLY);
    const closing = await recorded(registro, { request: "Faça o fechamento mensal de novembro" });
    await build(registro, report, closing);
    const query = "faça o relatório desta semana";
    expect(await registro.searchProcesses({ query })).toMatchObject({
      matched: "all",
      total: 1,
      hits: [{ id: report.id }],
      terms: ["faça", "o", "relatório", "desta", "semana"],
    });
    for (const same of [
      "relatórios semanais",
      "RELATORIOS SEMANAIS!",
      "relato\u0301rios semanais",
      "venda semana",
      "relat* semanas",
    ]) {
      expect(await found(registro, same), same).toEqual([report.id]);
    }
    // A word of time finds none, though "semanal" begins like it.
    expect(await found(registro, "semanas")).toEqual([]);
    expect(await registro.searchProcesses({ query: "relatório semanal" })).toMatchObject({
      matched: "all",
      total: 1,
    });
  });

  it("takes only a single long word as a beginning, and a short one with a final s", async () => {
    const registro = await opened();
    const job = await recorded(registro, {
      request: "Emita as notas do pedido1234 na segunda feira cheia",
    });
    await build(registro, job);
    for (const query of ["not", "pedido12", '"segunda fei"', '"feira cheia segunda"', "chei"]) {
      expect(await found(registro, query), query).toEqual([]);
    }
    // A term with a digit and a day of the week find the job when the query names no work.
    for (const query of [
      "nota",
      '"feira cheia"',
      "emitas",
      "chei*",
      "pedido1234",
      '"segunda feira"',
      "segundas",
    ]) {
      expect(await found(registro, query), query).toEqual([job.id]);
    }
  });

  it("counts two forms of one word as one term", async () => {
    const registro = await opened();
    // In its work only, where a job must hold two different terms.
    const report = await recorded(registro, { request: "Exporte", step: WEEKLY.request });
    await build(registro, report);
    expect(await found(registro, "semanal semanais inexistente")).toEqual([]);
    expect(await found(registro, "relatórios relatório inexistente")).toEqual([]);
    expect(await found(registro, "relat* relatórios inexistente")).toEqual([]);
    expect(await found(registro, "semanal semanais")).toEqual([report.id]);
    expect(await found(registro, "semanais vendas inexistente")).toEqual([report.id]);
  });

  it("finds a job by the words of its entries, never by those Bastion puts around them", async () => {
    const registro = await opened();
    const job = await recorded(registro, {
      ...WEEKLY,
      step: `{"path":"${"x".repeat(500)} planilha"}`,
      answer: `${"Pronto. ".repeat(100)} Falta a variação.`,
      after: "perfeito, obrigada",
      body: [
        "When: 2027-01-04 09:00 Mon to 09:01 (America/Sao_Paulo), on codex. Asked by the person.",
        "How it ended: the agent finished and answered.",
        'Request (#1): "Monte o relatório"',
        "Steps: 1",
        'Result, your last answer (#3): "Pronto"',
        "What the person said after it, oldest first:",
      ].join("\n"),
    });
    await build(registro, job);
    for (const query of [
      "what the person said about the result",
      "result steps",
      "request",
      "how it ended",
      "codex",
    ]) {
      expect(await found(registro, query), query).toEqual([]);
    }
    // The tool, its arguments and the last answer, also where the body cut them.
    for (const query of ["save_report", "planilha", "variação"]) {
      expect(await found(registro, query), query).toEqual([job.id]);
    }
    // A label written later indexes the job from the same entries.
    await label(registro, job.id);
    expect(await found(registro, "result steps")).toEqual([]);
    expect(await found(registro, "planilha faturamento")).toEqual([job.id]);
    // The word is found once an entry holds it.
    const spoken = await recorded(registro, { request: "Exporte", answer: "The result steps" });
    await build(registro, spoken);
    expect(await found(registro, "result steps")).toEqual([spoken.id]);
  });

  it("indexes the last answer and both ends of a job too long to index whole", async () => {
    const registro = await opened();
    const job = async (texts: string[]) => {
      const written = await registro.appendMany([
        event("message", "Monte tudo"),
        ...texts.map((text) => event("tool_result", text)),
        event("answer", "encerrado"),
      ]);
      const role = (at: number) =>
        at === 0 ? "request" : at === written.length - 1 ? "result" : "step";
      const sources = written.map(({ id }, at) => ({ eventId: id, role: role(at) }) as const);
      const row = { ...(await recorded(registro, { request: "x" })), id: written[0].id, sources };
      await build(registro, row);
      return row.id;
    };
    const long = (word: string) => `${word} ${"y ".repeat(1_000)} fundo`;
    // By size: 101 long texts.
    const bySize = await job([
      long("primeiro"),
      ...Array.from({ length: 99 }, (_, at) => long(at === 49 ? "miolo" : "outro")),
      long("derradeiro"),
    ]);
    // By number: 1,001 short ones.
    const byCount = await job([
      "abertura",
      ...Array.from({ length: 999 }, (_, at) => (at === 499 ? "centro" : "nada")),
      "final",
    ]);
    for (const word of ["primeiro", "derradeiro"])
      expect(await found(registro, word)).toEqual([bySize]);
    for (const word of ["abertura", "final"])
      expect(await found(registro, word)).toEqual([byCount]);
    expect(await found(registro, "encerrado")).toEqual([byCount, bySize]);
    for (const word of ["miolo", "fundo", "centro"])
      expect(await found(registro, word)).toEqual([]);
  });

  it("counts the jobs beyond its limit", async () => {
    const registro = await opened();
    await three(registro);
    const result = await registro.searchProcesses({ query: "faç*", limit: 1 });
    expect(result).toMatchObject({ total: 2, matched: "all" });
    expect(result.hits).toHaveLength(1);
  });

  it("returns 50 jobs unless asked for others, and 200 at most", async () => {
    const registro = await opened();
    const jobs = [];
    for (let job = 0; job < 205; job += 1) {
      jobs.push(await recorded(registro, { request: "Monte" }));
    }
    await build(registro, ...jobs);
    for (const [limit, hits] of [
      [undefined, 50],
      [null, 50],
      [199, 199],
      [200, 200],
      [5_000, 200],
    ] as const) {
      const result = await registro.searchProcesses({ query: "monte", limit });
      expect([result.hits.length, result.total], String(limit)).toEqual([hits, 205]);
    }
  });

  it("does not find a job by what was asked in the jobs next to it, however it was written", async () => {
    const registro = await opened();
    const minutes = await made(registro, [
      ["other_job", event("message", "Monte o relatório de vendas")],
      ["before", event("message", "chegou a pauta")],
      ["request", event("message", "Escreva a ata da reunião")],
      ["step", event("tool_call", "{}", { tool: "a.b" })],
      ["result", event("answer", "Pronto.")],
      ["after", event("message", "faltou a data")],
      ["other_job", event("message", "Pesquise passagens para Recife")],
      ["other_job", event("message", "na janela")],
    ]);
    const other = await recorded(registro, { request: "Pesquise passagens" });
    await build(registro, minutes, other);
    for (const query of ["relatório", "Recife", "janela", "relatório vendas xyz"]) {
      expect(await found(registro, query), query).toEqual([]);
    }
    expect(await found(registro, "passagens")).toEqual([other.id]);
    for (const query of ["pauta", "ata da reunião", "faltou a data"]) {
      expect(await found(registro, query), query).toEqual([minutes.id]);
    }
    // They stay sources, and no write looks at another job: any order gives the same index.
    expect((await registro.processes([minutes.id]))[0].sources).toEqual(minutes.sources);
    const index = stored().processes_fts;
    await build(registro, other);
    await build(registro, minutes);
    expect(stored().processes_fts).toEqual(index);
    await build(registro, other, minutes);
    expect(stored().processes_fts).toEqual(index);
  });

  it("puts label before said, and never work before them, however long a job is and however often it says it", async () => {
    const registro = await opened();
    const long = Array.from(
      { length: 40 },
      (): Part => ["step", event("tool_result", "coisas da planilha ".repeat(50))],
    );
    const repeated = (role: ProcessSourceRole, kind: "message" | "tool_result") =>
      Array.from({ length: 10 }, (): Part => [role, event(kind, "relatório ".repeat(100))]);
    const asked = (text: string): Part => ["request", event("message", text)];
    const byLabel = await made(registro, [asked("Faça o de sempre"), ...long]);
    const saidOften = await made(registro, [asked("O relatório"), ...repeated("after", "message")]);
    const saidOnce = await made(registro, [asked("Meu relatório"), ...long]);
    const inWork = await made(registro, [asked("Outra coisa"), ...repeated("step", "tool_result")]);
    const inShortWork = await made(registro, [
      asked("Outra"),
      ["step", event("tool_result", "relatório")],
    ]);
    const others = [];
    for (let job = 0; job < 12; job += 1) others.push(await made(registro, [asked("Outra")]));
    const later = NOON + DAY;
    const works = [inWork, inShortWork].map((job) => ({
      ...job,
      startedAt: later,
      endedAt: later,
    }));
    await build(registro, byLabel, saidOften, saidOnce, ...works, ...others);
    await label(registro, byLabel.id);
    const order = await found(registro, "relatório");
    expect(order).toEqual([byLabel.id, saidOften.id, saidOnce.id]);
    // Where none of those three is, the two that hold it in their work.
    expect((await found(registro, "relatório", { from: later })).sort()).toEqual(
      [inWork.id, inShortWork.id].sort(),
    );
  });

  it("finds nothing by common words alone, in Portuguese or in English", async () => {
    const registro = await opened();
    const report = await recorded(registro, {
      request: "Monte o relatório de vendas para a loja",
      answer:
        "Pronto. Como você pediu, está em report.md. Se quiser mais alguma coisa, isso já é de agora.",
    });
    const page = await recorded(registro, {
      request: "Fix the login page",
      answer: "Done. This will work with what you have now, and that page also loads from cache.",
    });
    await build(registro, report, page);
    for (const query of [
      "como está o tempo para amanhã",
      "você sabe como fazer bolo para festa",
      "what is the weather like this week with rain",
      "o de a",
      "o",
      "para",
      "COMO VOCE",
      '"como você"',
      "this will",
      "o de a xyz",
    ]) {
      expect(await registro.searchProcesses({ query }), query).toMatchObject({
        hits: [],
        total: 0,
      });
    }
    // Beside another word they do not stand in its way, and do not count.
    expect(await found(registro, "o relatório de vendas")).toEqual([report.id]);
    expect(await found(registro, "como está o relatório desta loja")).toEqual([report.id]);
    expect(await found(registro, "how was the login")).toEqual([page.id]);
    // The search over entries still takes them.
    expect((await registro.search({ query: "o de a" })).total).toBeGreaterThan(0);
  });

  it("finds the job asked for again with another word for doing or making", async () => {
    const registro = await opened();
    const did = (request: string, step = "{}") =>
      made(registro, [
        ["request", event("message", request)],
        ["step", event("tool_call", step, { tool: "a.b" })],
        ["result", event("answer", "Pronto.")],
      ]);
    const report = await did(WEEKLY.request);
    const closing = await did("Feche o mês de novembro");
    const page = await did("Write the weekly report of the shop");
    const words =
      "faça façam faz fazem fazer fazendo feito feita fiz fez doing done make makes making made";
    // Its work holds every one of these words, and no other word of the queries.
    const talk = await did("Revise a conversa", words);
    await build(registro, report, closing, page, talk);
    for (const word of words.split(" ")) {
      expect(await found(registro, `${word} o relatório`), word).toEqual([report.id]);
      expect(await found(registro, `${word} the report`), word).toEqual([page.id]);
      for (const alone of [word, word.toUpperCase(), `${word} it`, `"${word} isso"`]) {
        expect(await registro.searchProcesses({ query: alone }), alone).toMatchObject({
          hits: [],
          total: 0,
        });
      }
    }
    // A beginning the person wrote is no common word, and other verbs of asking tell jobs apart.
    expect(await found(registro, "faz*")).toEqual([talk.id]);
    expect(await found(registro, "monte")).toEqual([report.id]);
    expect(await found(registro, "monte o fechamento")).toEqual([report.id]);
  });

  it("reads the name of a tax slip as the common word it looks like, unless a month or another word is there", async () => {
    const registro = await opened();
    const tax = await recorded(registro, { request: "Pague o DAS de janeiro" });
    const other = await recorded(registro, { request: "Escreva a ata das reuniões" });
    await build(registro, tax, other);
    expect(await found(registro, "DAS")).toEqual([]);
    expect(await found(registro, "o DAS de janeiro")).toEqual([tax.id]);
    expect(await found(registro, "pague o DAS de janeiro")).toEqual([tax.id]);
  });

  it("finds a job by one short word that is not a common one", async () => {
    const registro = await opened();
    const job = await recorded(registro, {
      request: "Gere o PDF da ata com o IPI, a nota e a conta",
    });
    await build(registro, job);
    for (const query of ["PDF", "ata", "ipi", "nota", "conta", "o PDF"]) {
      expect(await found(registro, query), query).toEqual([job.id]);
    }
  });

  it("finds the plural and the singular of a short word, and no longer word that begins like it", async () => {
    const registro = await opened();
    const invoice = await recorded(registro, {
      request: "Emita a nota fiscal da loja",
      step: "{}",
    });
    const goals = await recorded(registro, { request: "Revise metas e tabelas, file", step: "{}" });
    const delivery = await recorded(registro, {
      request: "Organize as entregas em destaque e o contato da transportadora",
      step: "{}",
    });
    await build(registro, invoice, goals, delivery);
    for (const [query, ids] of [
      ["notas fiscais", [invoice.id]],
      ["NOTAS", [invoice.id]],
      ["lojas", [invoice.id]],
      ["meta", [goals.id]],
      ["tabela", [goals.id]],
      ["files", [goals.id]],
      ["conta desta semana", []],
      ["conta", []],
      ["o que entre antes desta", []],
      ["entrega", [delivery.id]],
    ] as const) {
      expect(await found(registro, query), query).toEqual(ids);
    }
  });

  it("counts a short word and its plural as one term, also beside a longer form", async () => {
    const registro = await opened();
    const job = await recorded(registro, { request: "Exporte", step: "vendas e nota" });
    await build(registro, job);
    expect(await found(registro, "nota notas inexistente")).toEqual([]);
    expect(await found(registro, "venda vendas inexistente")).toEqual([]);
    expect(await found(registro, "vendas venda inexistente")).toEqual([]);
    expect(await found(registro, "venda notas inexistente")).toEqual([job.id]);
  });

  it("leaves out a beginning of one or two characters that the person wrote", async () => {
    const registro = await opened();
    const [report] = await three(registro);
    expect(await found(registro, "re*")).toEqual([]);
    expect(await found(registro, "r* é* 2*")).toEqual([]);
    expect(await found(registro, "rel*")).toEqual([report]);
    const result = await registro.searchProcesses({ query: "relatório zz*" });
    expect(result).toMatchObject({ total: 1, matched: "all", terms: ["relatório", "zz*"] });
  });

  it("finds a job by what the person said while it was done, before what others said", async () => {
    const registro = await opened();
    const job = await made(registro, [
      ["request", event("message", "Exporte tudo")],
      ["step", event("tool_call", "{}", { tool: "a.b" })],
      ["said", event("message", "sem a coluna de custo")],
      ["said", event("message", "segue o câmbio", { actor: "other_agent" })],
      ["result", event("answer", "Pronto.")],
    ]);
    const cost = await recorded(registro, { request: "Outra", step: "custo" });
    const rate = await recorded(registro, { request: "Outra", step: "nada" });
    const others = [];
    for (let at = 0; at < 6; at += 1) others.push(await recorded(registro, { request: "Outra" }));
    await build(registro, job, cost, rate, ...others);
    // Hers count as said, theirs as work.
    expect(await found(registro, "custo")).toEqual([job.id]);
    expect(await found(registro, "nada custo")).toEqual([job.id]);
    expect(await found(registro, "câmbio")).toEqual([job.id]);
    const row = direct((db) =>
      db
        .prepare("SELECT said, body FROM processes_fts WHERE rowid = CAST(? AS INTEGER)")
        .get(job.id),
    );
    expect(row).toEqual({
      said: "Exporte tudo\nsem a coluna de custo",
      body: "a.b\nPronto.\n{}\nsegue o câmbio",
    });
  });

  it("cuts what she said while a long job was done before what she said around it", async () => {
    const registro = await opened();
    const job = await made(registro, [
      ["before", event("message", "chegou a planilha")],
      ["request", event("message", "Exporte tudo")],
      ...Array.from(
        { length: 60 },
        (_, at): Part => [
          "said",
          event(
            "message",
            `${["primeira", "segunda"][at] ?? (at === 59 ? "final" : "")} ${"y ".repeat(2_000)}`,
          ),
        ],
      ),
      ["after", event("message", "faltou a variação")],
    ]);
    await build(registro, job);
    for (const query of ["planilha", "exporte", "variação", "primeira"]) {
      expect(await found(registro, query), query).toEqual([job.id]);
    }
    expect(await found(registro, "final")).toEqual([]);
  });

  /** Jobs of these requests among twelve others, by request. */
  async function asked(registro: Registro, ...told: (string | Told)[]): Promise<number[]> {
    const jobs = [];
    for (const one of told) {
      jobs.push(await recorded(registro, typeof one === "string" ? { request: one } : one));
    }
    const others = [];
    for (let at = 0; at < 12; at += 1) others.push(await recorded(registro, { request: "Outra" }));
    await build(registro, ...others, ...jobs);
    return jobs.map(({ id }) => id);
  }

  it.each([
    ["Monte o relatório de outubro", "faça o relatório de novembro"],
    ["Monte o relatório de outubro", "relatório de dezembro"],
    ["Fazer backup do servidor", "fazer backup hoje"],
    ["Make the invoice for Acme", "make the invoice for Globex"],
    ["Deploy the new version to staging", "deploy again"],
    ["Escreva a ata da reunião", "faça a ata"],
  ])("finds the same work at another time or for another client: %s / %s", async (before, now) => {
    const registro = await opened();
    const ids = await asked(registro, before, "Marque a visita de novembro para hoje again");
    expect(await found(registro, now)).toEqual([ids[0]]);
  });

  it("finds a job named by a short word, and not the jobs that share the month", async () => {
    const registro = await opened();
    const [dre, minutes] = await asked(
      registro,
      "Monte a DRE de outubro",
      "Escreva a ata do conselho",
      "Marque a visita de novembro",
      "Confira os pedidos de novembro",
      "Concilie o extrato de novembro",
    );
    expect(await found(registro, "DRE de novembro")).toEqual([dre]);
    expect(await found(registro, "ata de novembro")).toEqual([minutes]);
  });

  it("does not let an exact word of a tool's output hide the jobs asked for by its plural", async () => {
    const registro = await opened();
    const [report, slip, backup] = await asked(
      registro,
      "Monte o relatório de vendas",
      "Pague o boleto do aluguel",
      "Rode o backup do banco",
      { request: "Resuma os emails", step: "relatórios, boletos e backups" },
    );
    expect(await found(registro, "relatórios")).toEqual([report]);
    expect(await found(registro, "boletos")).toEqual([slip]);
    expect(await found(registro, "backups")).toEqual([backup]);
  });

  it("does not let a common word of the query put what was said before the label", async () => {
    const registro = await opened();
    const [report, ...others] = await asked(
      registro,
      { request: "O de sempre", step: "dados para a planilha" },
      "Avise a equipe de vendas que o relatório vai para o diretor",
      "Mude o relatório que vendas mandou para PDF",
      "Leve para vendas o relatório de férias",
    );
    await label(registro, report, labelled({ title: "Relatório de vendas", family: "x" }));
    const ids = await found(registro, "relatório para vendas");
    expect(ids[0]).toBe(report);
    expect(ids.slice(1).sort()).toEqual(others.sort());
  });

  it("finds a job by a month, a day of the week or a number that is a name, and by no other word of time, only when no word names the work", async () => {
    const registro = await opened();
    const finding =
      "janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro " +
      "segunda terça quarta quinta sexta sábado domingo segundas sábados " +
      "january february march april may june july august september october november december " +
      "monday tuesday wednesday thursday friday saturday sunday mondays 2027 v2 Q3 NF-551 pedido1234";
    const ordering =
      "feira hoje amanhã ontem semana semanas mês meses ano anos dia dias vez vezes novo nova novos " +
      "novas novamente mesmo mesma passado passada próximo próxima último última atual " +
      "today tomorrow yesterday " +
      "week weeks month months year years day days time times again new same last next previous " +
      "current latest 15% 1000% R$300 $1200 300 118 7 10h 9am";
    const words = `${finding} ${ordering}`;
    const [all, report] = await asked(
      registro,
      words,
      "Monte o relatório x",
      // In the work alone they find nothing.
      { request: "Isso", step: words },
    );
    for (const word of words.split(" ")) {
      const isName = finding.split(" ").includes(word);
      for (const alone of [word, word.toUpperCase(), `"${word}"`, `o ${word}`]) {
        expect(await registro.searchProcesses({ query: alone }), alone).toMatchObject(
          isName ? { hits: [{ id: all }], total: 1, matched: "all" } : { hits: [], total: 0 },
        );
      }
      expect(await found(registro, `relatório ${word}`), word).toEqual([report]);
    }
    for (const phrase of ["terça-feira", '"mês passado"', '"o mesmo de hoje"', "2027-01-04"]) {
      expect(await found(registro, phrase), phrase).toEqual([]);
    }
    expect(await found(registro, "segunda-feira")).toEqual([]);
    expect(await found(registro, "passado 2027 1999")).toEqual([all]);
    for (const talk of [
      "o que você fez hoje",
      "quanto é 15% de 300",
      "what did you do last week",
    ]) {
      expect(await found(registro, talk), talk).toEqual([]);
    }
    // One letter names no work, and nothing of time stands in "o que você fez".
    expect(await found(registro, "x")).toEqual([]);
    expect(await found(registro, "o que você fez")).toEqual([]);
    expect(await found(registro, "o que fizemos em novembro")).toEqual([all]);
    expect(await found(registro, '"novembro dezembro segunda"')).toEqual([all]);
    expect(await found(registro, '"dezembro novembro segunda"')).toEqual([]);
    // Words of time do not make a phrase one of time when another word is in it.
    expect(await found(registro, '"monte o"')).toEqual([report]);
    expect(await found(registro, "novem*")).toEqual([all]);
  });

  it("finds the plural and the singular that the ending of a word has", async () => {
    const pairs =
      "ação/ações reunião/reuniões alemão/alemães irmão/irmãos canal/canais fiscal/fiscais " +
      "papel/papéis farol/faróis item/itens imagem/imagens valor/valores raiz/raízes " +
      "país/países reply/replies policy/policies nota/notas";
    const words = pairs.split(" ").map((pair) => pair.split("/"));
    for (const from of [0, 1]) {
      const registro = await openStore().registro(`agent${from}`);
      await registro.startProcesses(() => "0");
      const ids = await asked(registro, ...words.map((pair) => pair[from]));
      for (const [at, pair] of words.entries()) {
        for (const query of [pair[1 - from], pair[1 - from].toUpperCase()]) {
          expect(await found(registro, query), query).toEqual([ids[at]]);
        }
      }
    }
  });

  it("finds a singular of three letters by its plural", async () => {
    const registro = await opened();
    const requests = ["Encomende o pão", "Peça uma flor", "Lave a mão", "Meça a luz"];
    const ids = await asked(registro, ...requests);
    for (const [at, query] of ["pães", "flores", "mãos", "luzes"].entries()) {
      expect(await found(registro, query), query).toEqual([ids[at]]);
    }
  });

  it("searches a word of two or three letters, a phrase and a written beginning as they are", async () => {
    const registro = await opened();
    const [minutes, many] = await asked(registro, "Escreva a ata", "Revise as atas do conselho");
    expect(await found(registro, "ata")).toEqual([minutes]);
    expect((await found(registro, "atas")).sort()).toEqual([minutes, many].sort());
    expect(await found(registro, '"ata do conselho"')).toEqual([]);
    expect(await found(registro, '"atas do conselho"')).toEqual([many]);
    expect(await found(registro, "conselheiros*")).toEqual([]);
  });

  it("lists the jobs whose request or label holds the most terms, or all, and those with one fewer", async () => {
    const registro = await opened();
    const [one, two, other] = await asked(
      registro,
      "Revise o contrato",
      { request: "Revise o contrato do aluguel", at: NOON + DAY },
      "Calcule a multa do aluguel",
      { request: "Exporte", step: "contrato aluguel multa" },
      { request: "Exporte", step: "contrato" },
    );
    const listed = async (query: string, period?: { from?: number; to?: number }) =>
      (await found(registro, query, period)).sort((left, right) => left - right);
    // Two at most: those with two and those with one, never those whose work alone holds them.
    expect(await listed("contrato aluguel multa")).toEqual([one, two, other]);
    // One job holds them all, and comes first; the others are still told.
    expect(await listed("contrato aluguel")).toEqual([one, two, other]);
    expect(await registro.searchProcesses({ query: "contrato aluguel" })).toMatchObject({
      hits: [{ id: two }, { id: other }, { id: one }],
      total: 3,
      matched: "all",
    });
    // Four terms, three at most: the job with one is left out.
    const [three] = await asked(registro, {
      request: "Contrato do aluguel com multa",
      at: NOON + 2 * DAY,
    });
    expect(await listed("contrato aluguel multa fiador")).toEqual([two, other, three]);
    // The most is counted in the period.
    expect(await listed("contrato aluguel multa fiador", { to: NOON + 1 })).toEqual([one, other]);
    // No request and no label holds one: two terms of the work, or the only one of the query.
    const [both] = await asked(
      registro,
      { request: "Exporte", step: "cláusula fiança" },
      {
        request: "Exporte",
        step: "cláusula",
      },
    );
    expect(await listed("cláusula fiança xyz")).toEqual([both]);
    expect(await listed("cláusula xyz")).toEqual([]);
    expect(await listed("cláusula")).toHaveLength(2);
    // Words of time do not count among the terms, here either.
    expect(await listed("cláusula novembro")).toHaveLength(2);
  });

  it("orders by terms told, terms held, words of time, label before said, then the newest", async () => {
    const registro = await opened();
    const step = "{}";
    // The newest is the last of the order each time but for the last key.
    const [older, newer, titled, dated, held, fewer] = await asked(
      registro,
      { request: "O contrato do aluguel", step },
      { request: "O contrato do aluguel", step },
      { request: "Isso", step },
      { request: "O contrato do aluguel", step: "novembro, semanas" },
      { request: "O contrato do aluguel", step: "multa" },
      { request: "O contrato de novembro", step: "aluguel multa" },
    );
    await label(registro, titled, labelled({ title: "Contrato", family: "aluguel", keywords: [] }));
    const query = "contrato aluguel multa de novembro";
    const order = [held, dated, titled, newer, older, fewer];
    expect(await found(registro, query)).toEqual(order);
    // `all`: the first job holds every term, one of them in its work.
    expect(await registro.searchProcesses({ query, limit: 2 })).toMatchObject({
      hits: [{ id: held }, { id: dated }],
      total: 6,
      matched: "all",
    });
    expect((await registro.searchProcesses({ query: `${query} fiador` })).matched).toBe("any");
    // A word of time counts with a final `s` more or less, and "mês" is not "me".
    expect((await found(registro, "contrato aluguel multa semana"))[1]).toBe(dated);
    const [plain, mine] = await asked(registro, "O seguro do mês", "Me diga do seguro");
    expect(await found(registro, "seguro do mês")).toEqual([plain, mine]);
  });

  it("puts after the best job those that name the words it does not", async () => {
    const registro = await opened();
    const [proposal, invoice, contract, dunning] = await asked(
      registro,
      "Escreva uma proposta para o Hotel Lagoa",
      "Emita a nota fiscal da Clínica Vida",
      "Revise o contrato da Clínica Vida",
      "Mande a cobrança para a Clínica Vida",
    );
    expect(await registro.searchProcesses({ query: "proposta para a Clínica Vida" })).toMatchObject(
      {
        hits: [{ id: contract }, { id: proposal }, { id: dunning }, { id: invoice }],
        total: 4,
        matched: "any",
      },
    );
    // One job may name two of the words: no other is put before the rest for them.
    expect(await found(registro, "proposta ao hotel ou contrato da Clínica Vida")).toEqual([
      contract,
      proposal,
      dunning,
      invoice,
    ]);
    // The work of a job names nothing: the best one, that has the word there, does not cover it.
    const [mentions, budget] = await asked(
      registro,
      { request: "Visite a Padaria Moura", step: "orçamento" },
      "Prepare o orçamento",
      "Visite a Padaria Moura de novo",
    );
    const ids = await found(registro, "orçamento da Padaria Moura");
    expect(ids.slice(0, 2)).toEqual([mentions, budget]);
  });

  it("does not put the jobs that share only a detail of the request before the job of the work", async () => {
    const registro = await opened();
    const [report, late, pdf, call, other] = await asked(
      registro,
      "Monte o relatório de vendas da loja",
      "Avise a Lumen que o relatório de vendas atrasou",
      "Converta o contrato em PDF",
      "Ligue para o diretor",
      "Leia o relatório de vendas",
    );
    // The best one holds every word of the reports: one job comes for a word it does not hold, of
    // the words left the one said first, and the reports come before the next.
    const query = "relatório de vendas da Lumen em PDF para o diretor";
    expect(await registro.searchProcesses({ query })).toMatchObject({
      hits: [{ id: late }, { id: pdf }, { id: other }, { id: report }, { id: call }],
      total: 5,
      matched: "any",
    });
    // A job that shares a word with the best one goes by the word that it adds.
    const [english, both] = await asked(
      registro,
      "Traduza o manual para o inglês",
      "Leia o relatório em planilha",
    );
    expect(await found(registro, "relatório de vendas da Lumen em inglês, planilha")).toEqual([
      late,
      english,
      other,
      report,
      both,
    ]);
    // The jobs of a client that is said last come after each of those that name what is said first.
    const [proposal, notes, ...client] = await asked(
      registro,
      "Escreva uma proposta para o Hotel Lagoa",
      "Traduza as notas para o francês",
      "Mande a cobrança para a Clínica Vida",
      "Revise o contrato da Clínica Vida",
      "Emita a fatura da Clínica Vida",
    );
    const ids = await found(registro, "proposta em francês para a Clínica Vida");
    expect([ids[1], ids[2]]).toEqual([proposal, notes]);
    expect([ids[0], ids[3], ids[4]].sort((left, right) => left - right)).toEqual(client);
  });

  it("lists a job far below the best one when it alone names a word, and counts it", async () => {
    const registro = await opened();
    const day = { at: NOON + DAY };
    const [older, dunning, complaint] = await asked(
      registro,
      "Faça a cobrança da Beta",
      { request: "Faça a cobrança da Alfa", ...day },
      { request: "Responda ao cliente Moura sobre o atraso", ...day },
      { request: "Marque a visita do cliente Beta", ...day },
    );
    const query = "cobrança do cliente Moura que está em atraso";
    // The newest of the two that name it, and not the other, nor one that names nothing new.
    expect(await registro.searchProcesses({ query })).toMatchObject({
      hits: [{ id: complaint }, { id: dunning }],
      total: 2,
      matched: "any",
    });
    expect(await registro.searchProcesses({ query, limit: 1 })).toMatchObject({
      hits: [{ id: complaint }],
      total: 2,
    });
    // Of the jobs of the period.
    expect(await found(registro, query, { from: NOON + DAY })).toEqual([complaint, dunning]);
    expect(await found(registro, query, { to: NOON + DAY })).toEqual([older]);
  });

  it("lists the job of the work also when another holds every word", async () => {
    const registro = await opened();
    const [invoice, call] = await asked(
      registro,
      "Emita a fatura da Alfa",
      "Ligue para a Globex sobre a fatura atrasada",
    );
    expect(await registro.searchProcesses({ query: "fatura da Globex" })).toMatchObject({
      hits: [{ id: call }, { id: invoice }],
      total: 2,
      matched: "all",
    });
  });

  it("reads a word with 's as the word", async () => {
    const registro = await opened();
    const [report, ...others] = await asked(
      registro,
      "Write the sales report",
      "Post last month's numbers",
      "Archive last month’s photos",
      "Review Acme's contract",
    );
    for (const query of [
      "last month's report",
      "LAST MONTH’S REPORT",
      "today's report",
      '"last month\'s" report',
      "the report's",
      "report, today's.",
    ]) {
      expect(await registro.searchProcesses({ query }), query).toMatchObject({
        hits: [{ id: report }],
        total: 1,
        matched: "all",
      });
    }
    expect(await found(registro, "Acme's")).toEqual([others[2]]);
    // Told as she wrote them, and nothing is left of an ending alone.
    expect((await registro.searchProcesses({ query: "month's report" })).terms).toEqual([
      "month's",
      "report",
    ]);
    for (const query of ["'s", "’s", "what's", "s's"]) {
      expect(await found(registro, query), query).toEqual([]);
    }
  });

  it("finds a word with hyphens written as one word, and in its other number", async () => {
    const registro = await opened();
    const [mail, mails, email, emails, up, ups, one, many] = await asked(
      registro,
      "Leia o e-mail",
      "Resuma os e-mails",
      "Envie um email",
      "Apague os emails",
      "Mark the follow-up",
      "List every follow-ups",
      "Mark the followup",
      "List the followups",
      "Follow Globex on LinkedIn",
      "Mail us the plan",
    );
    const every = [mail, mails, email, emails];
    const listed = async (query: string) => (await found(registro, query)).sort((a, b) => a - b);
    for (const query of ["e-mail", "e-mails", "E-MAILS de ontem", "e-mails,", "e\u2011mail"]) {
      expect(await listed(query), query).toEqual(every);
    }
    for (const query of ["follow-up", "follow-ups"]) {
      expect(await listed(query), query).toEqual([up, ups, one, many]);
    }
    // Never by a beginning, nor cut to a letter.
    const [login] = await asked(
      registro,
      "Open the login page",
      "Follow Acme on LinkedIn",
      "Check the stock",
      "Prevenção de incêndio",
      "Compre a letra t",
    );
    for (const query of ["check-in", "pré-venda", "t-s"]) {
      expect(await listed(query), query).toEqual([]);
    }
    expect(await listed("log-in")).toEqual([login]);
    // One term, also beside the word without its hyphen.
    expect((await registro.searchProcesses({ query: "e-mails email" })).matched).toBe("all");
    // Quoted, it is the phrase she wrote; a beginning stays one.
    expect(await listed('"e-mail"')).toEqual([mail]);
    expect(await listed("e-mai*")).toEqual(every);
    // The plurals an ending has, a code, and a range, which is no word.
    const [degree, code, count] = await asked(
      registro,
      "Compare as pós-graduações",
      "Emita a NF5512",
      "Conte 1012",
    );
    expect(await listed("pós-graduação")).toEqual([degree]);
    expect(await listed("NF-5512")).toEqual([code]);
    expect(await listed("1012")).toEqual([count]);
    expect(await listed("10-12")).toEqual([]);
  });

  it("goes by time, then by common words, for a query that names no work", async () => {
    const registro = await opened();
    const [tax, , report, both] = await asked(
      registro,
      "Pague o DAS de outubro",
      { request: "Isso", step: "DAS de outubro" },
      "Monte o relatório de outubro",
      "Feche outubro e novembro",
      "Concilie o extrato de outubro",
      "Revise os preços para outubro",
      "Calcule a folha de outubro",
      "Emita a NF 5512",
    );
    const slip = await registro.searchProcesses({ query: "o DAS de outubro" });
    expect(slip).toMatchObject({ hits: [{ id: tax }, {}, {}, {}, {}, {}], total: 6 });
    expect(slip.matched).toBe("all");
    // The other words of time find nothing more; they order before the common words, and `matched`
    // does not ask for them.
    const [today] = await asked(registro, "Veja outubro hoje de novo", "Leia o jornal de hoje");
    expect(await registro.searchProcesses({ query: "o DAS de outubro hoje" })).toMatchObject({
      hits: [{ id: today }, { id: tax }, {}, {}, {}, {}, {}],
      total: 7,
      matched: "all",
    });
    expect((await registro.searchProcesses({ query: "o DAS de outubro ontem" })).matched).toBe(
      "all",
    );
    // How many months a job holds comes first.
    expect((await found(registro, "outubro novembro hoje novo"))[0]).toBe(both);
    expect((await registro.searchProcesses({ query: "o DAS de outubro 1999" })).matched).toBe(
      "any",
    );
    // The label counts as the request does, and a period is kept.
    await label(registro, report, labelled({ title: "DAS", family: "abril", keywords: [] }));
    expect(await found(registro, "abril")).toEqual([report]);
    const two = (await found(registro, "o DAS de outubro")).slice(0, 2);
    expect(two.sort((left, right) => left - right)).toEqual([tax, report]);
    expect(await found(registro, "outubro", { from: NOON + DAY })).toEqual([]);
    // The rarer of the words that only order puts no job before a newer one.
    const [rare, often] = await asked(
      registro,
      "Veja março ontem",
      "Veja março amanhã",
      ...Array.from({ length: 5 }, () => "Leia amanhã"),
    );
    expect(await found(registro, "março ontem amanhã")).toEqual([often, rare]);
  });

  it("puts the label that holds the words before a request that says them twice", async () => {
    const registro = await opened();
    const [labelledOnce, saidTwice] = await asked(
      registro,
      "O de sempre",
      "Some as notas, cada nota com o valor",
      ...Array.from({ length: 10 }, () => "Guarde a nota"),
    );
    await label(registro, labelledOnce, labelled({ title: "Nota fiscal", family: "x" }));
    expect((await found(registro, "notas")).slice(0, 2)).toEqual([labelledOnce, saidTwice]);
  });

  it("finds a job by a name of two letters", async () => {
    const registro = await opened();
    const [invoice, people] = await asked(registro, "Emita a NF da Alfa", "Leve a folha ao RH");
    expect(await found(registro, "NF")).toEqual([invoice]);
    expect(await found(registro, "o rh de novembro")).toEqual([people]);
  });

  it("searches a word of six letters by its beginning", async () => {
    const registro = await opened();
    const [close] = await asked(registro, "Quero fechar o caixa");
    // "fecha" begins both, and no plural makes one of the other.
    expect(await found(registro, "fecham")).toEqual([close]);
  });

  it("does not order by common words, and counts a word of time once, when a word names the work", async () => {
    const registro = await opened();
    // As long as each other, and the newer first: only what must not count puts the older before.
    const [, common, , time] = await asked(
      registro,
      "O relatório para você",
      "Meu relatório da casa",
      "Contrato de novembro e novembro",
      "Contrato de novembro da casa",
    );
    expect((await found(registro, "o relatório para você"))[0]).toBe(common);
    expect((await found(registro, "contrato de novembro"))[0]).toBe(time);
  });

  it("does not take a quoted phrase of time and common words for one the job must hold", async () => {
    const registro = await opened();
    const [report] = await asked(registro, "Monte o relatório");
    expect(await registro.searchProcesses({ query: 'relatório "o mesmo de hoje"' })).toMatchObject({
      hits: [{ id: report }],
      total: 1,
      matched: "all",
    });
  });

  it("uses the first 16 terms of the work and the first 8 of time", async () => {
    const registro = await opened();
    const words = Array.from("bcdfgjlmnprstvxzk", (letter) => `${letter}urgo`);
    const months = "janeiro fevereiro março abril maio junho julho agosto setembro".split(" ");
    const [sixteenth, , eighth, ninth, neither] = await asked(
      registro,
      words[15],
      words[16],
      "Relatório de agosto",
      "Relatório de setembro",
      "Relatório",
    );
    // Neither a common word nor one of time takes the place of a term of the work.
    expect(await found(registro, `o de hoje ${words.join(" ")}`)).toEqual([sixteenth]);
    expect(await found(registro, `relatório ${months.join(" ")}`)).toEqual([
      eighth,
      neither,
      ninth,
    ]);
  });

  it("indexes 1,000 characters of a step and 4,000 of the last answer", async () => {
    const registro = await opened();
    const at = (length: number, inside: string, outside: string) =>
      `${"y ".repeat(length).slice(0, length - inside.length - 1)} ${inside} ${outside}`;
    const job = await made(registro, [
      ["request", event("message", "Exporte")],
      ["step", event("tool_result", at(1_000, "dentro", "alheio"))],
      ["result", event("answer", at(4_000, "coberto", "perdido"))],
    ]);
    await build(registro, job);
    for (const query of ["dentro", "coberto"])
      expect(await found(registro, query), query).toEqual([job.id]);
    for (const query of ["alheio", "perdido"])
      expect(await found(registro, query), query).toEqual([]);
  });
});

describe("the jobs a message names", () => {
  const REPORT = "Monte o relatório semanal de vendas da loja";

  /** Writes a job for each of these and gives their numbers. */
  async function did(registro: Registro, ...told: (string | Told)[]): Promise<number[]> {
    const jobs: ProcessBuilt[] = [];
    for (const one of told) {
      jobs.push(await recorded(registro, typeof one === "string" ? { request: one } : one));
    }
    await build(registro, ...jobs);
    return jobs.map(({ id }) => id);
  }
  const named = async (registro: Registro, message: string) =>
    (await registro.processesNamed(message)).map(({ id }) => id);

  it("are those whose request holds more than half of its words for the work", async () => {
    const registro = await opened();
    const [report] = await did(
      registro,
      { request: REPORT, after: "perfeito, obrigada" },
      "Escreva a ata da reunião",
    );
    for (const message of [
      "faça o relatório desta semana",
      "gera o relatório de vendas",
      "GERA O RELATORIO DE VENDAS!",
      "relatórios",
      "me manda os relatórios das vendas",
    ]) {
      expect(await named(registro, message), message).toEqual([report]);
    }
    for (const message of [
      "o relatório ficou ótimo",
      "obrigada",
      "perfeito, obrigada",
      "manda o relatório",
      "agora o mesmo relatório para outro público, que não pode ver valores",
    ]) {
      expect(await named(registro, message), message).toEqual([]);
    }
  });

  it("are never found by what she said around a job, nor by its steps or its answer", async () => {
    const registro = await opened();
    const [id] = await did(registro, {
      request: "Monte o relatório",
      before: "use a planilha azul",
      after: "faltou a variação",
      step: '{"text":"estoque"}',
      answer: "Salvei o arquivo.",
    });
    for (const word of ["planilha", "variação", "estoque", "arquivo", "scenario.save_report"]) {
      // A search over the jobs does find it so.
      expect(await found(registro, word), word).toEqual([id]);
      expect(await named(registro, word), word).toEqual([]);
    }
    // With a word of the request they count for nothing either: one of two.
    expect(await named(registro, "relatório com variação")).toEqual([]);
  });

  it("are found by the title, the group and the keywords of the label too", async () => {
    const registro = await opened();
    const [labelledJob, plain] = await did(registro, "Rode aquilo", "Monte a DRE");
    await label(
      registro,
      labelledJob,
      labelled({
        title: "Fechamento mensal",
        family: "contas do prédio",
        keywords: ["condomínio"],
      }),
    );
    for (const message of ["o fechamento", "contas", "CONDOMINIO", "fechamento do condomínio"]) {
      expect(await named(registro, message), message).toEqual([labelledJob]);
    }
    expect(await named(registro, "a DRE de novembro")).toEqual([plain]);
  });

  it("read the request as a head keeps it: its first 200 characters", async () => {
    const registro = await opened();
    const [id] = await did(registro, `Monte a planilha ${"de novo ".repeat(25)} com orçamento`);
    expect(await found(registro, "orçamento")).toEqual([id]);
    expect(await named(registro, "orçamento")).toEqual([]);
    expect(await named(registro, "planilha")).toEqual([id]);
  });

  it("come with the most words first, then the newest, each with how many it holds", async () => {
    const registro = await opened();
    const [two, three, last] = await did(
      registro,
      "Relatório de vendas",
      "Relatório de vendas da loja",
      "Vendas: relatório",
    );
    expect(await registro.processesNamed("relatórios: vendas, loja")).toEqual([
      { id: three, held: 3 },
      { id: last, held: 2 },
      { id: two, held: 2 },
    ]);
    // Two forms of one word are one word.
    expect(await registro.processesNamed("relatório e relatórios")).toEqual([
      { id: last, held: 1 },
      { id: three, held: 1 },
      { id: two, held: 1 },
    ]);
  });

  it("are told by the first 16 words for the work", async () => {
    const registro = await opened();
    const words = Array.from("bcdfgjlmnprstvxzk", (letter) => `${letter}urgo`);
    const [nine, late, last] = await did(
      registro,
      words.slice(0, 9).join(" "),
      [...words.slice(0, 8), words[16]].join(" "),
      words.slice(14).join(" "),
    );
    // The seventeenth is not looked at: it neither counts for a job nor makes one be named.
    expect(await registro.processesNamed(words.join(" "))).toEqual([
      { id: nine, held: 9 },
      { id: late, held: 8 },
    ]);
    expect(await registro.processesNamed(words.slice(1).join(" "))).toEqual([
      { id: late, held: 8 },
      { id: nine, held: 8 },
      { id: last, held: 3 },
    ]);
    expect(await registro.processesNamed([words[16], ...words.slice(0, 8)].join(" "))).toEqual([
      { id: late, held: 9 },
      { id: nine, held: 8 },
    ]);
  });

  describe("with three words for the work", () => {
    const [LONG, SHORT] = ["Relatório de vendas da loja", "Relatório de vendas"];

    it("are named, also when three are not more than half", async () => {
      const registro = await opened();
      const [long] = await did(registro, LONG, SHORT);
      for (const message of [
        // Three of six, of eight and of thirteen; the other job holds two.
        "relatório vendas loja azul verde branco",
        "faça o relatório de vendas da loja incluindo Campinas e Santos, destacando quedas grandes",
        "relatório vendas loja azul verde branco preto cinza rosa roxo prata ouro bege",
      ]) {
        expect(await registro.processesNamed(message), message).toEqual([{ id: long, held: 3 }]);
      }
    });

    it("are not named by two that are not more than half", async () => {
      const registro = await opened();
      // What she said around the job makes four by the index, which reads that too: it does not count.
      const [short] = await did(registro, { request: SHORT, before: "azul", after: "verde" });
      expect(await named(registro, "relatório vendas azul verde branco")).toEqual([]);
      expect(await named(registro, "relatório vendas azul verde")).toEqual([]);
      expect(await named(registro, "relatório vendas azul")).toEqual([short]);
    });

    it("come with the most words first, then the newest", async () => {
      const registro = await opened();
      const [four, three, newest] = await did(
        registro,
        `${LONG} azul`,
        LONG,
        `${LONG} nova`,
        SHORT,
      );
      const message = "relatório vendas loja azul verde branco preto cinza";
      expect(await registro.processesNamed(message)).toEqual([
        { id: four, held: 4 },
        { id: newest, held: 3 },
        { id: three, held: 3 },
      ]);
    });
  });

  describe("and words of courtesy", () => {
    const GREETED = "Bom dia! Monte o relatório de vendas, obrigada";
    const AGREED = "Perfeito. Ok, agora monte o fechamento";

    it("name no job by themselves, whatever a request or a label holds", async () => {
      const registro = await opened();
      const ids = await did(registro, GREETED, AGREED, "Valeu! Thanks, good morning. Ótimo");
      const expectNone = async () => {
        for (const message of [
          "bom dia",
          "Bom dia!",
          "boa tarde",
          "obrigada",
          "OBRIGADA",
          "ok",
          "perfeito, obrigada",
          "valeu!",
          "thanks",
          "good morning",
          "ok, obrigado",
          "Ótimo!",
          "otimo",
          "obrigada por isso, até amanhã",
          '"good morning"',
        ]) {
          expect(await registro.processesNamed(message), message).toEqual([]);
        }
      };
      await expectNone();
      for (const id of ids) {
        await label(
          registro,
          id,
          labelled({ title: "Bom dia, obrigada", keywords: ["ok", "perfeito", "thanks"] }),
        );
      }
      await expectNone();
      // They are looked for as before in a search, and a beginning she wrote is no word of a list.
      expect(await found(registro, "obrigada")).toHaveLength(ids.length);
      expect(await named(registro, "obrig*")).toHaveLength(ids.length);
    });

    it("leave a message to its words for the work, with the same count and order", async () => {
      const registro = await opened();
      const [greeted, , both] = await did(
        registro,
        GREETED,
        AGREED,
        "Relatório de vendas da loja",
        "Relatório de estoque",
      );
      const alone = await registro.processesNamed("faça o relatório de vendas da loja");
      expect(alone).toEqual([
        { id: both, held: 3 },
        { id: greeted, held: 2 },
      ]);
      for (const message of [
        "bom dia, faça o relatório de vendas da loja",
        "Oi! Tudo bem? Faça o relatório de vendas da loja, obrigada. Valeu!",
        "good morning, faça o relatório de vendas da loja, thanks",
      ]) {
        expect(await registro.processesNamed(message), message).toEqual(alone);
      }
    });

    it("take no place among the first 16 words for the work", async () => {
      const registro = await opened();
      const words = Array.from("bcdfgjlmnprstvxz", (letter) => `${letter}urgo`);
      const [nine] = await did(registro, words.slice(7).join(" "));
      const greeting = "oi, bom dia, perfeito, obrigada, valeu, ótimo, excelente";
      expect(await registro.processesNamed(`${greeting}: ${words.join(" ")}`)).toEqual([
        { id: nine, held: 9 },
      ]);
    });

    it("are not taken from a search over the jobs", async () => {
      const registro = await opened();
      const [greeted, agreed, thanked] = await did(registro, GREETED, AGREED, {
        request: "Escreva a ata",
        after: "perfeito, obrigada",
      });
      expect((await found(registro, "obrigada")).sort((a, b) => a - b)).toEqual([greeted, thanked]);
      expect((await found(registro, "perfeito")).sort((a, b) => a - b)).toEqual([agreed, thanked]);
      expect(await found(registro, "bom dia")).toEqual([greeted]);
    });

    it("have costs that are known", async () => {
      const registro = await opened();
      const [report, legal, closed] = await did(
        registro,
        REPORT,
        "Revise o legal",
        "Fechou! Monte a planilha",
      );
      // A thank-you with the job's own word names it, by one term of one: the block then says to
      // ignore it when no work is asked for. A greeting before a request is the common case.
      expect(await registro.processesNamed("obrigada pelo relatório")).toEqual([
        { id: report, held: 1 },
      ]);
      // A word of the list that is all a message says of a job names none: a miss.
      expect(await named(registro, "o legal")).toEqual([]);
      expect(await found(registro, "legal")).toEqual([legal]);
      // A word of reaction that is not in the list still names the job whose request holds it.
      expect(await named(registro, "fechou")).toEqual([closed]);
    });

    it("name none as one term with common words and words of time either", async () => {
      const registro = await opened();
      const [id] = await did(registro, GREETED);
      const expectSo = async () => {
        for (const message of [
          '"bom dia"',
          "bom-dia",
          "Bom-dia!",
          '"muito obrigada"',
          '"obrigada por tudo"',
        ]) {
          expect(await registro.processesNamed(message), message).toEqual([]);
        }
        // Beside a word of the work they do not count.
        for (const message of ['"bom dia", o relatório', "bom-dia, o relatório"]) {
          expect(await registro.processesNamed(message), message).toEqual([{ id, held: 1 }]);
        }
        // Known: a stretched form is in no list, and is looked for by its beginning.
        for (const message of ["obrigadaaa", "obrigadão"]) {
          expect(await named(registro, message), message).toEqual([id]);
        }
      };
      await expectSo();
      await label(
        registro,
        id,
        labelled({ title: "Bom dia, muito obrigada por tudo", keywords: ["bom-dia"] }),
      );
      await expectSo();
      // A phrase with a word of the work is still one, and a search still finds the greeting.
      expect(await named(registro, '"relatório de vendas"')).toEqual([id]);
      expect(await found(registro, '"bom dia"')).toEqual([id]);
    });
  });

  describe("and verbs of making, or the usual", () => {
    it("name no job by themselves, and leave a message to its other words", async () => {
      const registro = await opened();
      const [report] = await did(
        registro,
        "Gere e monte o relatório de sempre",
        "Refaz e roda a escala, como de costume",
        "Update, run and create the usual draft",
      );
      for (const message of [
        "gere",
        "refaz",
        "refaça-o",
        "roda de novo",
        "como sempre",
        "o de costume",
        '"gera de novo"',
        "bom dia, atualiza, por favor",
        "run it again",
        "I need the usual",
      ]) {
        expect(await registro.processesNamed(message), message).toEqual([]);
      }
      for (const message of [
        "gere o relatório desta semana",
        "gera o relatório",
        "pode montar o relatório de novo?",
        "o relatório de sempre, por favor",
        "elabore e emita o relatório",
        "I need the usual relatório",
      ]) {
        expect(await registro.processesNamed(message), message).toEqual([{ id: report, held: 1 }]);
      }
      // A beginning she wrote is no word of a list, and the verbs of sending and showing count.
      expect(await named(registro, "ger*")).toEqual([report]);
      for (const verb of ["manda", "envia", "passa", "mostra"]) {
        expect(await named(registro, `${verb} o relatório`), verb).toEqual([]);
      }
    });

    it("take no place among the first 16 words for the work", async () => {
      const registro = await opened();
      const words = Array.from("bcdfgjlmnprstvxz", (letter) => `${letter}urgo`);
      const [nine] = await did(registro, words.slice(7).join(" "));
      expect(
        await registro.processesNamed(`gere, monte, prepare, crie, refaça: ${words.join(" ")}`),
      ).toEqual([{ id: nine, held: 9 }]);
    });

    it("still tell the jobs apart in a search", async () => {
      const registro = await opened();
      const [generated, assembled, usual] = await did(
        registro,
        "Gere o relatório",
        "Montar o relatório",
        "O relatório de sempre",
      );
      expect(await found(registro, "gere")).toEqual([generated]);
      expect(await found(registro, "montar")).toEqual([assembled]);
      expect(await found(registro, "sempre")).toEqual([usual]);
      expect((await found(registro, "gere o relatório"))[0]).toBe(generated);
      expect((await found(registro, "montar o relatório"))[0]).toBe(assembled);
      expect((await found(registro, "o relatório de sempre"))[0]).toBe(usual);
    });
  });

  describe("among six kinds of work", () => {
    /** Four labelled as real models labelled them, two without a label. */
    const JOBS: Record<string, [request: string, label?: Partial<ProcessLabel>]> = {
      report: [
        "Monte o relatório semanal de vendas das lojas com a ferramenta de vendas e salve em arquivo.",
        {
          title: "Relatório semanal de vendas das lojas",
          family: "Relatório de vendas",
          familyKey: "relatorio de vendas",
          keywords: [
            "relatório",
            "vendas",
            "semanal",
            "semana",
            "lojas",
            "dados",
            "planilha",
            "exportar",
          ],
        },
      ],
      summary: [
        "Envie o resumo das reuniões de ontem para a equipe por e-mail",
        {
          title: "Resumo das reuniões enviado à equipe",
          family: "Resumo de reuniões",
          familyKey: "resumo de reunioes",
          keywords: ["resumo", "reuniões", "equipe", "e-mail", "envio"],
        },
      ],
      stock: [
        "Atualize a planilha de estoque com as entradas de hoje",
        {
          title: "Atualização da planilha de estoque",
          family: "Planilha de estoque",
          familyKey: "planilha de estoque",
          keywords: ["estoque", "planilha", "entradas", "atualização"],
        },
      ],
      contract: [
        "Revise o contrato do fornecedor Alfa e aponte as cláusulas de risco",
        {
          title: "Revisão do contrato do fornecedor Alfa",
          family: "Revisão de contratos",
          familyKey: "revisao de contratos",
          keywords: ["contrato", "fornecedor", "cláusulas", "risco", "revisão"],
        },
      ],
      reconciliation: ["Bom dia! Faça a conciliação bancária de dezembro, obrigada"],
      slides: ["Prepare a apresentação de resultados do trimestre para a diretoria"],
    };

    async function namesOf(messages: Record<string, string | null>) {
      const registro = await opened();
      const kinds = Object.keys(JOBS);
      const ids = await did(registro, ...kinds.map((kind) => JOBS[kind][0]));
      for (const [place, kind] of kinds.entries()) {
        const fields = JOBS[kind][1];
        if (fields) await label(registro, ids[place], labelled(fields));
      }
      const names: Record<string, string | null> = {};
      for (const message of Object.keys(messages)) {
        const jobs = await named(registro, message);
        names[message] = jobs.map((id) => kinds[ids.indexOf(id)]).join() || null;
      }
      return names;
    }

    it("are named by a message that asks for one of them again", async () => {
      const asked = {
        "faça o relatório desta semana": "report",
        "gere o relatório desta semana": "report",
        "gera o relatório": "report",
        "prepara o relatório de vendas": "report",
        "preciso do relatório semanal": "report",
        "refaz o relatório de vendas com os dados novos": "report",
        "pode montar o relatório de novo?": "report",
        // Known misses: one of two. To send or pass on a thing is not to make it.
        "manda o relatório": null,
        "me passa as vendas da semana": null,
        "o relatório de sempre, por favor": "report",
        "roda o relatório semanal": "report",
        "relatório de vendas": "report",
        "o de vendas de novo": "report",
        "bom dia! o relatório de vendas, por favor": "report",
        "atualiza a planilha de estoque": "stock",
        "atualiza o estoque": "stock",
        "revisa o contrato do fornecedor Beta": "contract",
        "faz a conciliação de janeiro": "reconciliation",
        "bom dia, faz a conciliação bancária de janeiro": "reconciliation",
        "monta a apresentação do trimestre": "slides",
        "quero o resumo das reuniões de hoje": "summary",
        "manda o resumo das reuniões pra equipe": "summary",
      };
      expect(Object.keys(asked)).toHaveLength(22);
      expect(await namesOf(asked)).toEqual(asked);
    });

    it("are not named by a message that asks for none, but for costs that are known", async () => {
      const others = {
        "bom dia": null,
        obrigada: null,
        "perfeito, obrigada": null,
        "ok, pode seguir": null,
        "o relatório ficou ótimo": null,
        "vi o relatório, depois falamos": null,
        "o que você acha do contrato?": null,
        "o contrato foi assinado": null,
        "preciso falar com o fornecedor": null,
        "tem novidade sobre as vendas?": null,
        "qual é o status da planilha?": null,
        "lembra da reunião de ontem?": null,
        "cancela a reunião de amanhã": null,
        "marque uma reunião com o fornecedor Alfa": null,
        "a diretoria gostou": null,
        "quantos dias tem fevereiro de 2027?": null,
        // Known costs: courtesy and the job's own word, then a question about what a job dealt with.
        // The block says to ignore it when no work is asked for.
        "obrigada pelo relatório": "report",
        "tudo certo com o estoque?": "stock",
        "qual foi o total de vendas da loja A?": "report",
        "me explica o que é conciliação bancária": "reconciliation",
      };
      expect(await namesOf(others)).toEqual(others);
    });
  });

  describe("and the agent's own name", () => {
    const CALLED = "Ana, monte o relatório de vendas da semana";

    it("does not count, wherever it stands", async () => {
      const registro = await opened();
      const [report] = await did(registro, CALLED);
      const alone = await registro.processesNamed("faz o relatório da semana");
      expect(alone).toEqual([{ id: report, held: 1 }]);
      for (const message of [
        "Ana, faz o relatório da semana",
        "faz o relatório da semana, ANA!",
        'faz, "Ana", o relatório da semana',
      ]) {
        expect(await registro.processesNamed(message, "Ana"), message).toEqual(alone);
      }
      for (const message of ["bom dia, Ana", "Ana, obrigada", '"bom dia, Ana"', "Ana"]) {
        expect(await registro.processesNamed(message, "Ana"), message).toEqual([]);
      }
      // A search knows no name.
      expect(await found(registro, "Ana")).toEqual([report]);
      // Without the name, a greeting names every job that was asked for by it.
      for (const message of ["bom dia, Ana", "Ana, obrigada"]) {
        for (const none of [undefined, "", " ", "?!"]) {
          expect(await registro.processesNamed(message, none), message).toEqual(alone);
        }
      }
    });

    it("leaves the job of a request without it to be named", async () => {
      const registro = await opened();
      const [report] = await did(registro, REPORT);
      for (const [message, name] of [
        ["Ana, faz o relatório", "Ana"],
        ["Chief, faz o relatório", "Chief of Staff"],
        ["faz o relatório, chief of staff", "Chief of Staff"],
        ["João, faz o relatório", "joao"],
        ["joao, faz o relatório", "JOÃO"],
        ["Ana-Lu, faz o relatório", "Ana-Lu"],
        ["Lu, faz o relatório", "Ana-Lu"],
      ]) {
        expect(await registro.processesNamed(message), message).toEqual([]);
        expect(await registro.processesNamed(message, name), message).toEqual([
          { id: report, held: 1 },
        ]);
      }
    });

    it("is lost to the work when it is a word of it: known", async () => {
      const registro = await opened();
      const [report] = await did(registro, REPORT);
      expect(await registro.processesNamed("relatório de vendas", "Vendas")).toEqual([
        { id: report, held: 1 },
      ]);
      expect(await named(registro, "o de vendas de novo")).toEqual([report]);
      expect(await registro.processesNamed("o de vendas de novo", "Vendas")).toEqual([]);
    });

    it("still puts first, of jobs that hold as many words, those that hold it", async () => {
      const registro = await opened();
      const [sales, stock, fees] = await did(
        registro,
        "Monte o relatório de vendas da semana",
        "Monte o relatório de estoque",
        "Monte o relatório de comissões",
      );
      const one = (id: number) => ({ id, held: 1 });
      for (const message of ["relatório de vendas", "Vendas, faz o relatório de vendas"]) {
        expect(await registro.processesNamed(message, "Vendas"), message).toEqual(
          [sales, fees, stock].map(one),
        );
      }
      expect(await registro.processesNamed("faz o relatório", "Vendas")).toEqual(
        [fees, stock, sales].map(one),
      );
      // It names nothing by itself, and does not outweigh a word of the work.
      expect(await registro.processesNamed("Vendas, bom dia", "Vendas")).toEqual([]);
      expect(await registro.processesNamed("relatório de estoque de vendas", "Vendas")).toEqual([
        { id: stock, held: 2 },
      ]);
      // Where it only calls the agent it changes no order: the newest first.
      for (const message of ["Vendas, faz o relatório", "faz o relatório, Vendas!"]) {
        expect(await registro.processesNamed(message, "Vendas"), message).toEqual(
          [fees, stock, sales].map(one),
        );
      }
    });
  });

  it("are named by a request however it opens", async () => {
    const registro = await opened();
    const [report] = await did(registro, REPORT);
    for (const message of [
      "escreve o relatório desta semana",
      "vamos fazer o relatório da semana?",
      "por gentileza, faça o relatório da semana",
      "consegue fazer o relatório hoje?",
      "gostaria do relatório de sempre",
    ]) {
      expect(await named(registro, message), message).toEqual([report]);
    }
  });

  it("are named by an English request with a contraction", async () => {
    const registro = await opened();
    const [report] = await did(registro, "Write the weekly sales report for the stores");
    for (const message of [
      "I'd like the report",
      "I\u2019ll need this week's report again",
      "let's do the report",
      "can't you do the report like last time?",
      "we're missing the report",
    ]) {
      const names = message.startsWith("we") ? [] : [report];
      expect(await named(registro, message), message).toEqual(names);
    }
    // Nothing is left of these but words that name no job.
    for (const message of ["I'm", "don't!", "we won't", "you've"]) {
      expect(await registro.processesNamed(message), message).toEqual([]);
    }
  });

  it("are none for a message without such a word, and in a record without a job", async () => {
    const registro = await opened();
    expect(await registro.processesNamed(REPORT)).toEqual([]);
    await did(registro, REPORT);
    for (const message of [
      "",
      "  \n",
      "?!",
      "faça isso para mim",
      "hoje de novo",
      "e o de 2027?",
    ]) {
      expect(await registro.processesNamed(message), message).toEqual([]);
    }
  });

  it("cannot be told without the tables", async () => {
    const registro = await opened();
    direct((db) => db.exec("DROP TABLE processes"));
    await expect(registro.processesNamed(REPORT)).rejects.toBeInstanceOf(ProcessesUnavailableError);
  });

  it("read a word as the index does", async () => {
    const registro = await opened();
    // The request, and what is looked for in it: a word, a beginning, a phrase, with accents,
    // case, marks and signs of every kind between the words.
    const texts = [
      "Relatório SEMANAL de vendas/loja (Centro)",
      "relato\u0301rio de a\u00e7\u00f5es; ORÇAMENTO_2027",
      "e-mail p/ o cliente: follow-up do João",
      "Straße, Ægir, Łódź, İstanbul, ñandú, œuvre, smørrebrød",
      "отчёт по продажам, Ёлка и йод",
      "ΑΝΑΦΟΡΑ πωλήσεων έτους",
      "रिपोर्ट बनाओ और भेजो",
      "売上 報告書 を作成 가나다 보고서",
      "דוח מכירות תקציב",
      "linha\\nnova do C:\\\\temp\\\\contratos",
      "x\u00b2 caf\u00e9\u2019s l'été d\u2019água 3D ①②",
    ];
    const ids = await did(registro, ...texts);
    const words = texts
      .flatMap((text) => {
        const parts = text.split(/\s+/);
        return parts.flatMap((part, place) => [
          part,
          part.toUpperCase(),
          part.toLowerCase(),
          part.normalize("NFD"),
          part.normalize("NFD").replace(/\p{M}/gu, ""),
          `${part.slice(0, 4)}*`,
          `"${part} ${parts[place + 1] ?? ""}"`,
        ]);
      })
      // A term with a digit is one of time: it names no job.
      .filter((word) => !/\p{N}/u.test(word));
    // Nothing was said around these jobs and none has a label: a search over them reads the same
    // texts, by the index.
    const inOrder = (jobs: number[]) => jobs.sort((left, right) => left - right).join();
    const differ: string[] = [];
    let held = 0;
    for (const word of new Set(words)) {
      const byIndex = await found(registro, word);
      if (byIndex.length) held += 1;
      if (inOrder(await named(registro, word)) !== inOrder(byIndex)) differ.push(word);
    }
    expect(ids).toHaveLength(texts.length);
    expect(held).toBeGreaterThan(150);
    expect(differ).toEqual([]);
  });
});

describe("reading jobs", () => {
  it("returns parts of entries and whole jobs in the order asked for, within their limits", async () => {
    const registro = await opened();
    const first = await recorded(registro, { request: "Monte o relatório" });
    const second = await recorded(registro, { request: "Monte a ata" });
    await build(registro, first, second);
    const parts = await registro.eventParts([second.id, 99, first.id], {
      headChars: 5,
      tailChars: 3,
    });
    expect(parts.map(({ id, head, tail, length }) => [id, head, tail, length])).toEqual([
      [second.id, "Monte", "ata", 11],
      [first.id, "Monte", "rio", 17],
    ]);
    expect(await registro.eventParts([])).toEqual([]);
    expect((await registro.processes([second.id, 99, first.id])).map(({ id }) => id)).toEqual([
      second.id,
      first.id,
    ]);
    const many = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
    expect(await registro.eventParts(many(PROCESS_PARTS_MAX))).toHaveLength(6);
    expect(await registro.processes(many(PROCESS_ROWS_MAX))).toHaveLength(2);
    const decide = () => ({ value: null, writes: [] });
    for (const refused of [
      registro.eventParts(many(PROCESS_PARTS_MAX + 1)),
      registro.eventParts([1.5]),
      registro.processes(many(PROCESS_ROWS_MAX + 1)),
      registro.processes([Number.NaN]),
      registro.changeLabels(many(PROCESS_CHANGE_MAX + 1), decide),
    ]) {
      await expect(refused).rejects.toBeInstanceOf(TypeError);
    }
  });

  it("is served by an index, never by a pass over the events", async () => {
    const prepared = vi.spyOn(DatabaseSync.prototype, "prepare");
    const registro = await opened();
    const job = await recorded(registro, { request: "Monte o relatório", after: "faltou" });
    prepared.mockClear();
    await build(registro, job);
    await label(registro, job.id, labelled({ sources: [{ eventId: job.id, quote: "Monte" }] }));
    await registro.processes([job.id]);
    await registro.processHeads();
    await registro.searchProcesses({ query: "relatório nenhum desses", from: 0 });
    await registro.eventParts([1]);
    const statements = [...new Set(prepared.mock.calls.map(([sql]) => sql))].filter(
      (sql) => /^SELECT/.test(sql) && /process|events/.test(sql),
    );
    prepared.mockRestore();
    const plans = direct((db) =>
      statements.map((sql) =>
        db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...Array(sql.split("?").length - 1).fill("1"))
          .map((step) => String(step.detail))
          .join("; "),
      ),
    );
    expect(plans.length).toBeGreaterThanOrEqual(11);
    for (const [index, plan] of plans.entries()) {
      expect(plan, statements[index]).not.toMatch(/SCAN (e|events|s|process_\w+)\b/);
      // The list of the newest walks the jobs from the last one, up to its limit.
      if (/^SCAN processes$/.test(plan))
        expect(statements[index]).toMatch(/ORDER BY id DESC LIMIT/);
      else expect(plan, statements[index]).toMatch(/SEARCH|VIRTUAL TABLE INDEX/);
    }
    const planOf = (part: string) => plans[statements.findIndex((sql) => sql.includes(part))];
    expect(planOf("CROSS JOIN events")).toMatch(
      /^SEARCH s USING INDEX sqlite_autoindex_process_sources_1.*SEARCH e USING INTEGER PRIMARY KEY/,
    );
    expect(planOf("CROSS JOIN events")).not.toMatch(/TEMP B-TREE/);
  });

  it("stays quick with 20,000 entries and 2,000 jobs", async () => {
    const store = openStore();
    const registro = await opened(store);
    const filler = "palavra do registro ".repeat(100);
    const batch = Array.from({ length: 20_000 }, (_, index) =>
      index % 10 === 0
        ? event("message", `Monte o relatório número ${index} da loja`)
        : event("tool_result", filler),
    );
    const ids = (await registro.appendMany(batch)).map(({ id }) => id);
    const rows: ProcessBuilt[] = [];
    for (let index = 0; index < ids.length; index += 10) {
      const request = batch[index].text;
      rows.push({
        id: ids[index],
        startedAt: NOON + index * 1_000,
        endedAt: NOON + index * 1_000 + 500,
        askedBy: "person",
        origin: "live",
        provider: "codex",
        ended: "finished",
        steps: 9,
        failedSteps: 0,
        request,
        body: `${request} ${filler}${filler}${filler}`.slice(0, 4_500),
        zone: ZONE,
        bodyVersion: 1,
        lastSaid: 0,
        lastSaidAt: 0,
        sources: ids
          .slice(index, index + 10)
          .map((eventId, at) => ({ eventId, role: at ? "step" : "request" })),
      });
    }
    expect(rows).toHaveLength(PROCESS_HEADS_MAX);
    await build(registro, ...rows);
    for (let index = 0; index < rows.length; index += PROCESS_CHANGE_MAX) {
      const some = rows.slice(index, index + PROCESS_CHANGE_MAX).map(({ id }) => id);
      await registro.changeLabels(some, () => ({
        value: null,
        writes: some.map((id) => ({
          type: "label",
          id,
          label: labelled({ verdict: "accepted", sources: [{ eventId: id, quote: "Monte" }] }),
        })),
      }));
    }
    // A job of 3,000 entries, and long results.
    const long = await registro.appendMany([
      event("message", "Monte tudo"),
      ...Array.from({ length: 3_000 }, () => event("tool_result", "curto")),
    ]);
    const huge: ProcessBuilt = {
      ...rows[0],
      id: long[0].id,
      sources: long.map(({ id }, at) => ({ eventId: id, role: at ? "step" : "request" })),
    };
    const heavy = (
      await registro.appendMany(
        Array.from({ length: 50 }, () => event("tool_result", "x".repeat(200_000))),
      )
    ).map(({ id }) => id);

    const [asked] = await registro.appendMany([event("message", "Monte os longos")]);
    const longTexts: ProcessBuilt = {
      ...huge,
      id: asked.id,
      sources: [asked.id, ...heavy].map((eventId, at) => ({
        eventId,
        role: at ? "step" : "request",
      })),
    };

    const times: Record<string, number[]> = {};
    const timed = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
      const started = performance.now();
      const value = await work();
      times[name] = [...(times[name] ?? []), performance.now() - started];
      return value;
    };
    const writing = async (open: Registro, name: string, written: ProcessBuilt[]) => {
      const { state } = await open.processState();
      const write = { rows: written, builtAt: NOON, state: `${state}+`, expected: state };
      expect(await timed(name, () => open.writeProcesses(write))).toBe(true);
    };
    for (let round = 0; round < 7; round += 1) {
      // The first round reads a record just opened.
      if (round === 0) await store.close();
      const open = await store.registro("chief");
      await timed("processState", () => open.processState());
      expect(await timed("processHeads (2,000)", () => open.processHeads())).toHaveLength(
        PROCESS_HEADS_MAX,
      );
      await timed("processes (10)", () =>
        open.processes(ids.slice(0, 100).filter((_, at) => at % 10 === 0)),
      );
      await timed("eventParts (500 of 2,000 characters)", () =>
        open.eventParts(ids.slice(5_000, 5_500), { headChars: 240, tailChars: 240 }),
      );
      await timed("eventParts (50 of 200,000 characters)", () =>
        open.eventParts(heavy, { headChars: 240, tailChars: 240 }),
      );
      await timed("search, one job", () =>
        open.searchProcesses({ query: "relatório número 5000" }),
      );
      expect(
        (await timed("search, every job", () => open.searchProcesses({ query: "relatório" })))
          .total,
      ).toBeGreaterThanOrEqual(2_000);
      expect(
        await timed("search, any of 12 terms in every job", () =>
          open.searchProcesses({
            query:
              "monte relatório número loja palavra registro semanal vendas faturamento lojas da nada",
          }),
        ),
      ).toMatchObject({ matched: "any" });
      await timed("search, the owner's example", () =>
        open.searchProcesses({ query: "faça o relatório desta semana" }),
      );
      expect(
        await timed("jobs named, every job", () =>
          open.processesNamed("faça o relatório desta semana"),
        ),
      ).toHaveLength(PROCESS_HEADS_MAX);
      await timed("jobs named, 16 terms in every job", () =>
        open.processesNamed(
          "monte relatório número loja semanal vendas faturamento lojas nada coisa planilha azul verde preto branco cinza",
        ),
      );
      expect(
        await timed("jobs named, none", () => open.processesNamed("obrigada, ficou ótimo")),
      ).toEqual([]);
      await writing(open, "writeProcesses (1 of 10 entries)", [rows[1]]);
      await writing(open, "writeProcesses (10)", rows.slice(0, 10));
      await timed("changeLabels (5)", () =>
        open.changeLabels(
          rows.slice(0, 5).map(({ id }) => id),
          (jobs) => ({
            value: null,
            writes: jobs.map(({ id }) => ({ type: "label", id, label: labelled() })),
          }),
        ),
      );
    }
    const last = await store.registro("chief");
    for (let round = 0; round < 7; round += 1) {
      await writing(last, "writeProcesses (1 of 3,001 entries)", [huge]);
      await writing(last, "writeProcesses (1 with 50 texts of 200,000 characters)", [longTexts]);
    }
    // Two jobs more than the list holds: the oldest are the ones left out.
    const listed = (await last.processHeads()).map(({ id }) => id);
    expect(listed).toEqual([
      longTexts.id,
      huge.id,
      ...rows
        .slice(2)
        .map(({ id }) => id)
        .reverse(),
    ]);
    if (process.env.OPENBOT_SHOW_READ_TIMES) {
      for (const [name, values] of Object.entries(times)) {
        const sorted = values.slice(1).sort((left, right) => left - right);
        console.log(`${name}: first ${values[0].toFixed(2)} ms, median ${sorted[3].toFixed(2)} ms`);
      }
    }
    // The best round: the others also hold what else the machine was doing.
    expect(Math.min(...times["processHeads (2,000)"])).toBeLessThan(100);
    expect(Math.min(...times["search, every job"])).toBeLessThan(100);
    expect(Math.min(...times["jobs named, every job"])).toBeLessThan(100);
    expect(Math.min(...times["writeProcesses (10)"])).toBeLessThan(100);
  }, 120_000);
});
