// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MemoryEventInput } from "./events";
import { PROCESS_TEXT_CHARS } from "./process-body";
import {
  type BuiltJob,
  buildProcesses,
  firstProcessState,
  PROCESS_REREAD,
  type ProcessBuildPass,
  type ProcessBuildRegistro,
} from "./process-builder";
import { PROCESS_AFTER_MS } from "./process-jobs";
import type { ProcessRow } from "./process-types";
import { MemoryStore, type Registro } from "./registro";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONDAY = Date.parse("2027-01-04T12:00:00Z");
const ZONE = "America/Sao_Paulo";

let root: string;
let store: MemoryStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-process-builder-"));
  store = new MemoryStore(root);
});
afterEach(async () => {
  await store.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** What is said and done, as the service records it: each message begins a turn. */
class Talk {
  at = MONDAY;
  events: MemoryEventInput[] = [];
  #count = 0;
  turn = "t0";

  add(event: Partial<MemoryEventInput>): MemoryEventInput {
    this.#count += 1;
    this.at += 20_000;
    const whole: MemoryEventInput = {
      key: `e:${this.#count}`,
      at: this.at,
      kind: "message",
      actor: "person",
      visibility: "search",
      provider: "codex",
      text: "",
      ...event,
    };
    this.events.push(whole);
    return whole;
  }
  say(text: string, more: Partial<MemoryEventInput> = {}): string {
    this.turn = `t${this.#count + 1}`;
    return this.add({ key: `msg:${this.#count + 1}`, text, ...more }).key;
  }
  call(text = '{"a":1}', turnId = this.turn, tool = "scenario.x"): string {
    const callId = `c${this.#count + 1}`;
    this.add({ kind: "tool_call", actor: "agent", tool, turnId, callId, text });
    return callId;
  }
  result(callId: string, text = "ok", turnId = this.turn, tool = "scenario.x"): void {
    this.add({ kind: "tool_result", actor: "tool", tool, turnId, callId, text });
  }
  /** Something she asks to be remembered: a call that is no step, and an answer. */
  note(text = "Lembre que o teto é R$ 57 mil", ends: MemoryEventInput["meta"] = {}): void {
    this.say(text);
    const callId = this.call("{}", this.turn, "bastion_notebook.note");
    this.result(callId, "ok", this.turn, "bastion_notebook.note");
    this.answer("Anotado.", ends);
  }
  work(steps = 2): void {
    for (let step = 0; step < steps; step += 1) {
      const id = this.call(`{"step":${step}}`);
      this.result(id, `result ${step}`);
    }
  }
  answer(text = "Pronto.", meta: MemoryEventInput["meta"] = {}): void {
    this.add({ kind: "answer", actor: "agent", turnId: this.turn, text, meta });
  }
  job(text: string, steps = 2): string {
    const key = this.say(text);
    this.work(steps);
    this.answer(`${text}: feito.`);
    return key;
  }
  /** What was added since the last time. */
  take(): MemoryEventInput[] {
    return this.events.splice(0);
  }
}

interface Way {
  now?: number;
  underWay?: string | null;
  zone?: string;
  registro?: Partial<ProcessBuildRegistro>;
}

/** An agent's record and its passes. */
class Record {
  now = MONDAY;
  constructor(readonly registro: Registro) {}

  static async open(name: string): Promise<Record> {
    const record = new Record(await store.registro(name));
    await record.registro.startProcesses(firstProcessState);
    return record;
  }
  async write(events: MemoryEventInput[]): Promise<void> {
    for (let from = 0; from < events.length; from += 500) {
      await this.registro.appendMany(events.slice(from, from + 500));
    }
    this.now = events.at(-1)?.at ?? this.now;
  }
  build({
    now = this.now,
    underWay = null,
    zone = ZONE,
    registro,
  }: Way = {}): Promise<BuiltJob[] | null> {
    const own = this.registro;
    const pass: ProcessBuildPass = {
      registro: {
        eventsAfter: (query) => own.eventsAfter(query),
        eventParts: (...args) => own.eventParts(...args),
        processes: (ids) => own.processes(ids),
        writeProcesses: (write) => own.writeProcesses(write),
        ...registro,
      },
      start: async () => ({ ...(await own.startProcesses(firstProcessState)), underWay }),
      now: () => now,
      timeZone: zone,
    };
    return buildProcesses(pass);
  }
  async state(): Promise<{ read: number; open: number }> {
    return JSON.parse((await this.registro.processState()).state ?? "null");
  }
  /** Every memory without the time it was built. */
  async jobs(): Promise<Array<Omit<ProcessRow, "builtAt">>> {
    const ids = (await this.registro.processHeads()).map(({ id }) => id).reverse();
    const rows: ProcessRow[] = [];
    for (let from = 0; from < ids.length; from += 10) {
      rows.push(...(await this.registro.processes(ids.slice(from, from + 10))));
    }
    return rows.map(({ builtAt: _, ...row }) => row);
  }
  async body(index = 0): Promise<string> {
    return (await this.jobs())[index]?.body ?? "";
  }
}

/**
 * What she asks for and does not get, what a routine and another agent get meanwhile, what she wants
 * noted, and what she then says to go on: each part is a turn. `random(n)` gives a number below n.
 */
function goneOnWith(talk: Talk, random: (below: number) => number): Array<() => void> {
  const pause = () => {
    talk.at += [0, MINUTE, 3 * HOUR, 20 * HOUR][random(4)] ?? 0;
  };
  const other = () => {
    pause();
    talk.say("trabalho de outro", { actor: random(3) ? "routine" : "other_agent" });
    talk.work([1, 2, 3][random(3)]);
    talk.answer("Feito.", random(8) ? {} : { status: "failed" });
  };
  const goesOn = () => {
    pause();
    talk.say(["ok", "sim", "continue"][random(3)] ?? "ok");
    talk.work([0, 1, 2][random(3)]);
    talk.answer("Segui.", random(4) ? {} : { status: "interrupted" });
  };
  const noted = () => {
    pause();
    talk.note(undefined, random(6) ? {} : { status: "interrupted" });
  };
  const notes = () => Array.from({ length: [0, 0, 1, 2][random(4)] ?? 0 }, () => noted);
  let stopped = 0;
  /** She writes a minute before the four days of what stopped are over; the turn ends after them. */
  const atTheEdge = () => {
    talk.at = Math.max(talk.at, stopped + PROCESS_AFTER_MS - MINUTE);
    talk.say(random(3) ? "continue" : "faltou uma coluna");
    talk.at += 10 * MINUTE;
    talk.work([1, 2, 3][random(3)]);
    talk.answer("Segui no fim.");
  };
  const isAtTheEdge = random(3) === 0;
  return [
    () => {
      talk.say("pedido que para");
      talk.work([0, 1, 1, 2][random(4)]);
      if (random(3)) talk.answer("Pela met", { status: random(2) ? "failed" : "interrupted" });
      stopped = talk.at;
    },
    ...Array.from({ length: 1 + random(3) }, () => other),
    ...(isAtTheEdge ? [atTheEdge] : []),
    ...notes(),
    ...Array.from({ length: 1 + random(3) }, () => goesOn),
    ...(random(2) ? [other, ...notes(), goesOn] : []),
  ];
}

/** How many of these jobs hold work done after another of them had begun, which began after them. */
const standingAround = (jobs: ReadonlyArray<Pick<ProcessRow, "id" | "sources">>): number =>
  jobs.filter(({ id, sources }) => {
    const last =
      sources.findLast(({ role }) => role === "step" || role === "result")?.eventId ?? id;
    return jobs.some((other) => other.id > id && other.id < last);
  }).length;

/** How many notes of hers have a "continue" after them that led to work, and is in a job before them. */
const passedOver = (
  turns: MemoryEventInput[][],
  jobs: ReadonlyArray<Pick<ProcessRow, "id" | "sources">>,
): number => {
  const entries = turns.flat();
  const saidIn = (id: number, sources: ProcessRow["sources"]) =>
    sources.some(({ eventId, role }) => {
      const isGoOn = role === "said" && entries[eventId - 1]?.text === "continue";
      const isPast = entries.slice(id, eventId - 1).some(({ text }) => text.startsWith("Lembre"));
      return isGoOn && isPast;
    });
  return jobs.filter(({ id, sources }) => saidIn(id, sources)).length;
};

/**
 * Records a turn, now and then with a pass in the middle of it. True when that pass ran more than a
 * minute after the message: the four days of a job can have passed since she wrote it.
 */
async function writeTurn(
  record: Record,
  turn: MemoryEventInput[],
  random: (below: number) => number,
): Promise<boolean> {
  const message = turn.find(({ key }) => key.startsWith("msg:"));
  const isLong = turn.some(({ at }, index) => index > 0 && at - turn[index - 1].at > MINUTE);
  // Always where the turn lasted: there a pass can find that the four days are over.
  if (!message || turn.length < 2 || (!isLong && random(4))) {
    await record.write(turn);
    return false;
  }
  const middle = isLong ? 2 : 1 + random(turn.length - 1);
  await record.write(turn.slice(0, middle));
  await record.build({ underWay: turn.indexOf(message) < middle ? message.key : null });
  await record.write(turn.slice(middle));
  return isLong;
}

/** The memories of the same turns, built in one pass and built after each of them. */
async function bothWays(turns: MemoryEventInput[][], name = "") {
  const [one, several] = [await Record.open(`one${name}`), await Record.open(`several${name}`)];
  for (const turn of turns) {
    await one.write(turn);
    await several.write(turn);
    await several.build();
  }
  await one.build();
  return { one, several };
}

describe("a pass", () => {
  it("makes the memory of a job, and puts what she says next in the same one", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Monte o relatório semanal");
    await record.write(talk.take());
    expect(await record.build()).toEqual([
      {
        id: -1,
        rebuilt: false,
        steps: 2,
        ended: "finished",
        chars: expect.any(Number),
        entries: 6,
      },
    ]);
    expect(await record.body()).toContain("The person said nothing after it.");
    talk.say("faltou a coluna de variação");
    talk.work(1);
    talk.answer("Corrigi.");
    await record.write(talk.take());
    expect(await record.build()).toMatchObject([{ id: -1, rebuilt: true, entries: 10 }]);
    expect(await record.jobs()).toHaveLength(1);
    expect(await record.body()).toContain('"faltou a coluna de variação" You then did 1 step');
    // Nothing new: nothing is written, not even the state.
    let writes = 0;
    const writeProcesses: Registro["writeProcesses"] = (write) => {
      writes += 1;
      return record.registro.writeProcesses(write);
    };
    expect(await record.build({ registro: { writeProcesses } })).toEqual([]);
    expect(writes).toBe(0);
  });

  it("makes nothing of what was there before, nor of what is imported", async () => {
    const [talk, record] = [new Talk(), new Record(await store.registro("a"))];
    talk.job("Antes");
    await record.write(talk.take());
    // No state was ever set: the pass sets one, and there is no backlog.
    expect(await record.build()).toEqual([]);
    talk.job("Importado");
    await record.write(talk.take().map((event) => ({ ...event, origin: "import" as const })));
    expect(await record.build()).toEqual([]);
    talk.job("Depois");
    await record.write(talk.take());
    expect(await record.build()).toMatchObject([{ id: -13, rebuilt: false }]);
  });

  it("begins again at the last entry when its state cannot be read", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Antes");
    await record.write(talk.take());
    for (const broken of ["{", "null", '{"read":-1,"open":4}', '{"read":5,"open":2}', '"x"']) {
      await record.registro.setMeta("processes.state", broken);
      expect(await record.build()).toEqual([]);
      expect(await record.state()).toEqual({ read: 6, open: 7 });
    }
  });

  it("writes an open job again when its body is of an older version, or a source was something else to it", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Monte o relatório");
    await record.write(talk.take());
    await record.build();
    const [job] = await record.jobs();
    const { state } = await record.registro.processState();
    if (!job || !state) throw new Error("Nothing was built.");
    const { label: _, tries: __, ...built } = job;
    for (const other of [
      { bodyVersion: job.bodyVersion - 1 },
      {
        sources: job.sources.map((source, at) =>
          at ? { ...source, role: "step" as const } : source,
        ),
      },
    ]) {
      const row = { ...built, body: "old", ...other };
      const written = { rows: [row], builtAt: record.now, state, expected: state };
      expect(await record.registro.writeProcesses(written)).toBe(true);
      expect(await record.body()).toBe("old");
      expect(await record.build()).toMatchObject([{ id: -1, rebuilt: true }]);
      expect(await record.jobs()).toEqual([job]);
      expect(await record.build()).toEqual([]);
    }
  });

  it("holds nothing that was recorded after it began", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Monte o relatório");
    await record.write(talk.take());
    talk.job("Agora o PDF", 3);
    const next = talk.take();
    let isFirst = true;
    const eventsAfter: Registro["eventsAfter"] = async (query) => {
      if (isFirst) await record.registro.appendMany(next.slice(0, 5));
      isFirst = false;
      return record.registro.eventsAfter(query);
    };
    // The second has two of its three steps by now.
    expect(await record.build({ registro: { eventsAfter } })).toMatchObject([{ id: -1, steps: 2 }]);
    expect(await record.body()).toContain("The person said nothing after it.");
    await record.write(next.slice(5));
    expect(await record.build()).toMatchObject([
      { id: -1, rebuilt: true },
      { id: -7, rebuilt: false, steps: 3 },
    ]);
  });

  it("keeps the zone a body was first written in", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Monte o relatório");
    await record.write(talk.take());
    await record.build();
    talk.say("obrigada");
    await record.write(talk.take());
    expect(await record.build({ zone: "Asia/Tokyo" })).toMatchObject([{ rebuilt: true }]);
    const [job] = await record.jobs();
    expect(job).toMatchObject({ zone: ZONE });
    expect(job?.body).toContain(`2027-01-04 09:00 Mon to 09:02 (${ZONE})`);
    talk.job("Outro");
    await record.write(talk.take());
    await record.build({ zone: "Asia/Tokyo" });
    expect((await record.jobs()).map(({ zone }) => zone)).toEqual([ZONE, "Asia/Tokyo"]);
  });

  it("leaves everything as it was when a read or the write fails, and is made by the next", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Monte o relatório");
    await record.write(talk.take());
    const before = await record.state();
    const fails = () => Promise.reject(new Error("no"));
    for (const call of ["eventsAfter", "eventParts", "processes", "writeProcesses"] as const) {
      await expect(record.build({ registro: { [call]: fails } })).rejects.toThrow("no");
      expect(await record.jobs()).toEqual([]);
      expect(await record.state()).toEqual(before);
    }
    expect(await record.build()).toHaveLength(1);
  });

  it("goes on after a write that fails among many, with no memory twice and none missing", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    for (let job = 0; job < 60; job += 1) talk.job(`Trabalho ${job}`);
    await record.write(talk.take());
    const before = await record.state();
    let writes = 0;
    const writeProcesses: Registro["writeProcesses"] = async (write) => {
      writes += 1;
      if (writes === 2) throw new Error("no");
      return record.registro.writeProcesses(write);
    };
    await expect(record.build({ registro: { writeProcesses } })).rejects.toThrow("no");
    // Those that were written are whole, and the state says that more is to come.
    const some = await record.jobs();
    expect(some).toHaveLength(10);
    expect(await record.state()).toEqual(before);
    expect(await record.build({ registro: { writeProcesses } })).toHaveLength(50);
    const all = await record.jobs();
    expect(all).toHaveLength(60);
    expect(all.slice(0, 10)).toEqual(some);
    expect((await record.state()).open).toBeGreaterThan(before.open);
  });

  it("writes ten memories in a step at most", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    for (let job = 0; job < 21; job += 1) talk.job(`Trabalho ${job}`);
    await record.write(talk.take());
    const pages: number[] = [];
    const writeProcesses: Registro["writeProcesses"] = async (write) => {
      pages.push(write.rows.length);
      return record.registro.writeProcesses(write);
    };
    expect(await record.build({ registro: { writeProcesses } })).toHaveLength(21);
    expect(pages).toEqual([10, 10, 1]);
  });

  it("begins again when another pass wrote meanwhile, and gives up the second time", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Monte o relatório");
    await record.write(talk.take());
    let overtaken = 0;
    const writeProcesses: Registro["writeProcesses"] = async (write) => {
      overtaken += 1;
      return overtaken === 1 ? false : record.registro.writeProcesses(write);
    };
    expect(await record.build({ registro: { writeProcesses } })).toHaveLength(1);
    talk.say("obrigada");
    await record.write(talk.take());
    expect(await record.build({ registro: { writeProcesses: async () => false } })).toBeNull();
  });

  it("reads long texts some at a time, and no more than 500 entries in a call", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.say("Leia tudo");
    for (let step = 0; step < 7; step += 1) talk.result(talk.call(), "x".repeat(400_000));
    talk.answer();
    talk.job("Muitos passos", 300);
    await record.write(talk.take());
    const calls: number[][] = [];
    const lengths = new Map(
      (await record.registro.recorded()).map((event) => [event.key, event.text?.length ?? 0]),
    );
    expect(lengths.size).toBeGreaterThan(600);
    await record.build({
      registro: {
        eventParts: async (ids, ends) => {
          expect(ends).toEqual(PROCESS_TEXT_CHARS);
          const parts = await record.registro.eventParts(ids, ends);
          expect(ids.length).toBeLessThanOrEqual(500);
          calls.push(parts.map(({ length }) => length));
          return parts;
        },
      },
    });
    for (const call of calls) {
      expect(call.length === 1 || call.reduce((sum, next) => sum + next, 0) <= 1_000_000).toBe(
        true,
      );
    }
    // Two of the seven long results fit in a call.
    expect(calls.length).toBeGreaterThanOrEqual(5);
    expect(await record.jobs()).toHaveLength(2);
  });
});

describe("a turn that is under way", () => {
  it("is not built, and the job before it is, as it stood", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Primeiro");
    const first = await Record.open("same");
    await first.write([...talk.events]);
    await first.build();
    const underWay = talk.say("Segundo");
    talk.work();
    await record.write(talk.take());
    expect(await record.build({ underWay })).toMatchObject([{ id: -1 }]);
    expect(await record.jobs()).toEqual(await first.jobs());
    talk.answer();
    await record.write(talk.take());
    expect(await record.build()).toMatchObject([
      { id: -1, rebuilt: true },
      { id: -7, rebuilt: false, ended: "finished" },
    ]);
  });

  it("keeps what came late of the turn before it", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.say("Primeiro");
    talk.work(1);
    const { turn } = talk;
    const late = talk.call();
    talk.answer();
    const underWay = talk.say("Segundo");
    talk.call();
    talk.result(late, "tarde", turn);
    await record.write(talk.take());
    expect(await record.build({ underWay })).toMatchObject([{ id: -1, steps: 2 }]);
    expect(await record.body()).toContain('-> done: "tarde"');
  });

  it("leaves an interrupted job as it is until the one that goes on with it ends", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.say("Primeiro");
    talk.work();
    talk.answer("Pela met", { status: "interrupted" });
    await record.write(talk.take());
    await record.build();
    const before = await record.jobs();
    const underWay = talk.say("continue");
    talk.work();
    await record.write(talk.take());
    expect(await record.build({ underWay })).toEqual([]);
    expect(await record.jobs()).toEqual(before);
    talk.answer("Pronto.");
    await record.write(talk.take());
    expect(await record.build()).toMatchObject([{ id: -1, rebuilt: true, steps: 4 }]);
  });

  it("does not move past the first message of a record", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    const underWay = talk.say("Primeiro");
    talk.work(1);
    await record.write(talk.take());
    expect(await record.build({ underWay })).toEqual([]);
    talk.work(1);
    talk.answer();
    await record.write(talk.take());
    expect(await record.build()).toMatchObject([{ id: -1, steps: 2 }]);
  });
});

describe("one pass or several", () => {
  it("give the same bytes, with requests of routines between her words and the job", async () => {
    const talk = new Talk();
    const turns: MemoryEventInput[][] = [];
    const turn = (run: () => void) => {
      run();
      turns.push(talk.take());
    };
    turn(() => {
      talk.say("Os números estão na planilha nova");
      talk.answer("Certo.");
    });
    turn(() => {
      talk.say("A loja C entra também");
      talk.answer("Anotado.");
    });
    for (let round = 0; round < 5; round += 1) {
      turn(() => {
        talk.say(`Rotina ${round}`, { actor: "routine" });
        talk.work(1);
        talk.answer("Nada de novo.");
      });
    }
    turn(() => talk.job("Monte o relatório"));
    turn(() => {
      talk.say("perfeito");
      talk.answer("De nada.");
    });
    const { one, several } = await bothWays(turns);
    const jobs = await one.jobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.body).toContain('"Os números estão na planilha nova"');
    expect(jobs[0]?.body).toContain('"A loja C entra também"');
    expect(await several.jobs()).toEqual(jobs);
  });

  it("give the same bytes when the sixth message after a job goes on growing", async () => {
    const talk = new Talk();
    const turns: MemoryEventInput[][] = [];
    talk.job("Monte o relatório");
    turns.push(talk.take());
    for (let message = 1; message <= 5; message += 1) {
      talk.say(`observação ${message}`);
      talk.answer("Certo.");
      turns.push(talk.take());
    }
    talk.say("agora gere o PDF");
    talk.work(1);
    talk.answer("Pela met", { status: "interrupted" });
    turns.push(talk.take());
    talk.say("continue");
    talk.work(3);
    talk.answer("Gerado.");
    turns.push(talk.take());
    const { one, several } = await bothWays(turns);
    expect(await one.body()).toMatch(
      /"agora gere o PDF" The person then said \(#\d+\): "continue" You then did 4 steps: job -/,
    );
    expect(await several.jobs()).toEqual(await one.jobs());
  });

  it("give the same bytes for any conversation", async () => {
    // A small generator with a seed: a failure can be run again.
    let seed = 1;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    let [around, edges, notes] = [0, 0, 0];
    for (let round = 1; round <= 25; round += 1) {
      seed = round;
      const talk = new Talk();
      const turns: MemoryEventInput[][] = [];
      for (let turn = 0; turn < 45; turn += 1) {
        if (random(8) === 0) {
          for (const part of goneOnWith(talk, random)) {
            part();
            turns.push(talk.take());
          }
        }
        talk.at += [0, MINUTE, 30 * MINUTE, 3 * HOUR, 20 * HOUR][random(5)] ?? 0;
        const kind = random(10);
        if (kind === 0) {
          talk.note();
          turns.push(talk.take());
          continue;
        }
        if (kind < 4) talk.say(`pedido ${turn}`);
        else if (kind < 6) talk.say("continue");
        else if (kind === 6) talk.say("/compact");
        else if (kind === 7) talk.say(`rotina ${turn}`, { actor: "routine" });
        else if (kind === 8) talk.say(`agente ${turn}`, { actor: "other_agent" });
        else talk.say(`resposta ${turn}`, { actor: "research" });
        talk.work(random(4));
        const status = [undefined, undefined, "failed", "interrupted"][random(4)];
        if (random(6)) talk.answer(`fim ${turn}`, status ? { status } : {});
        turns.push(talk.take());
      }
      const names = [`one-${round}`, `several-${round}`] as const;
      const [one, several] = [await Record.open(names[0]), await Record.open(names[1])];
      for (const turn of turns) {
        await one.write(turn);
        if (await writeTurn(several, turn, random)) edges += 1;
        if (random(4)) await several.build();
      }
      await one.build();
      await several.build();
      const expected = await one.jobs();
      expect(expected.length, `round ${round}`).toBeGreaterThan(3);
      expect(await several.jobs(), `round ${round}`).toEqual(expected);
      around += standingAround(expected);
      notes += passedOver(turns, expected);
    }
    expect(Math.min(around, edges, notes)).toBeGreaterThan(20);
  }, 60_000);
});

describe("a job among others of the same morning", () => {
  it("is found by its own words and not by theirs, in one pass or several", async () => {
    const talk = new Talk();
    const turns: MemoryEventInput[][] = [];
    for (const request of [
      "Monte o relatório semanal de vendas da loja",
      "Escreva a ata da reunião com a contabilidade",
      "Prepare o convite do aniversário da empresa",
      "Pesquise passagens para Recife em março",
    ]) {
      talk.at += 50 * MINUTE;
      talk.job(request);
      turns.push(talk.take());
    }
    for (const { registro } of Object.values(await bothWays(turns))) {
      const ids = (await registro.processHeads()).map(({ id }) => id).reverse();
      expect(ids).toHaveLength(4);
      const [report, minutes, invitation, trip] = ids;
      for (const [query, id] of [
        ["relatório semanal", report],
        ["ata da reunião", minutes],
        ["escreva a ata da reunião de abril", minutes],
        ["convite do aniversário", invitation],
        ["passagens Recife", trip],
        ["passagens baratas para Recife em abril", trip],
      ] as const) {
        const { hits } = await registro.searchProcesses({ query });
        expect(
          hits.map((hit) => hit.id),
          query,
        ).toEqual([id]);
      }
    }
  });

  it("is no longer found by a message after it once that one has become a job", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    const found = async (query: string) =>
      (await record.registro.searchProcesses({ query })).hits.map(({ id }) => id);
    talk.job("Monte o relatório");
    talk.job("Pesquise passagens para Recife", 1);
    await record.write(talk.take());
    await record.build();
    const [first] = await record.jobs();
    expect(await found("passagens")).toEqual([first?.id]);
    talk.say("continue");
    talk.work(1);
    talk.answer("Feito.");
    await record.write(talk.take());
    expect(await record.build()).toHaveLength(2);
    const [, trip] = await record.jobs();
    expect(await found("passagens")).toEqual([trip?.id]);
    expect(await found("relatório")).toEqual([first?.id]);
  });
});

describe("one pass or several, around what a job goes on with", () => {
  /** Each part is a turn; both ways must give the same memories, and these are they. */
  async function sameJobs(talk: Talk, parts: Array<() => void>, name = "") {
    const turns = parts.map((part) => {
      part();
      return talk.take();
    });
    const { one, several } = await bothWays(turns, name);
    const jobs = await one.jobs();
    expect(await several.jobs()).toEqual(jobs);
    return jobs;
  }
  const answered = (talk: Talk, text: string, answer: string, steps = 0) => {
    talk.say(text);
    talk.work(steps);
    talk.answer(answer);
  };

  it("make the job of a request when only the second yes led to work", async () => {
    const talk = new Talk();
    const jobs = await sameJobs(talk, [
      () => answered(talk, "Faça o relatório", "Vou usar a planilha de vendas, ok?"),
      () => answered(talk, "ok", "E a última semana. Posso começar?"),
      () => answered(talk, "sim", "Pronto", 3),
    ]);
    expect(jobs.map(({ id, steps }) => [id, steps])).toEqual([[1, 3]]);
  });

  it("read a message to go on that failed with what it goes on with, when it stands before others", async () => {
    const talk = new Talk();
    const jobs = await sameJobs(talk, [
      () => {
        talk.say("Resumo das notícias", { actor: "routine" });
        talk.work(1);
        talk.answer("Enviado.");
      },
      () => {
        talk.say("continue");
        talk.answer("Pela met", { status: "failed" });
      },
      () => {
        talk.say("Alguma novidade?", { actor: "routine" });
        talk.answer("Nada.");
      },
      () => {
        talk.at += 30 * HOUR;
        answered(talk, "continue", "Pronto", 2);
      },
    ]);
    // Her first message went on with a routine's request: she left nothing of her own behind it.
    expect(jobs.map(({ id, steps }) => [id, steps])).toEqual([[7, 2]]);
  });

  it("add to a job, days after it ended, what a second yes led to", async () => {
    const talk = new Talk();
    const jobs = await sameJobs(talk, [
      () => talk.job("Um antes"),
      () => talk.job("Faça o relatório"),
      () => {
        talk.at += 5 * DAY;
        answered(talk, "ok", "Quer que eu envie também?");
      },
      () => answered(talk, "ok", "Para todos?"),
      () => {
        talk.say("sim");
        talk.work(3);
        talk.answer("Parei", { status: "failed" });
      },
    ]);
    expect(jobs.map(({ steps, ended }) => [steps, ended])).toEqual([
      [2, "finished"],
      [5, "failed"],
    ]);
    expect(jobs[0]?.body).toContain("You then did 5 steps: job -7.");
  });

  it("move a message under the second heading when a routine's job gets its second step late", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Monte o relatório");
    talk.say("Resumo das notícias", { actor: "routine" });
    talk.work(1);
    const { turn } = talk;
    talk.answer("Enviado.");
    talk.say("ficou longo demais");
    await record.write(talk.take());
    await record.build();
    const [before] = await record.jobs();
    expect(before?.lastSaid).toBe(11);
    talk.result(talk.call("{}", turn), "ok", turn);
    await record.write(talk.take());
    expect(await record.build()).toMatchObject([{ id: -1, rebuilt: true }, { rebuilt: false }]);
    const [after] = await record.jobs();
    // The same entries: only what they are to the job has changed.
    expect(after?.sources).toEqual(before?.sources);
    expect(after?.lastSaid).toBe(0);
    expect(after?.body).toContain("Said after another job had begun");
  });

  it("write again a job whose mark of how it ended came after it was built", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Monte o relatório");
    await record.write(talk.take());
    await record.build();
    const mark = (at: number, status: string) => {
      talk.at += at;
      talk.add({
        key: `mk:turn_unfinished:${at}`,
        kind: "marker",
        actor: "bastion",
        visibility: "timeline",
        turnId: talk.turn,
        text: "The turn failed before it finished.",
        meta: { marker: "turn_unfinished", status },
      });
    };
    mark(MINUTE, "failed");
    await record.write(talk.take());
    expect(await record.build()).toMatchObject([{ rebuilt: true, ended: "failed", entries: 6 }]);
    const [failed] = await record.jobs();
    // Nothing but its end moved.
    mark(2 * MINUTE, "failed");
    await record.write(talk.take());
    expect(await record.build()).toMatchObject([{ rebuilt: true, ended: "failed", entries: 6 }]);
    expect((await record.jobs())[0]?.endedAt).toBeGreaterThan(failed?.endedAt ?? 0);
    // Any other mark is not read.
    talk.add({ kind: "marker", actor: "bastion", visibility: "timeline", meta: { marker: "x" } });
    await record.write(talk.take());
    expect(await record.build()).toEqual([]);
  });

  it("keep the request of the job before, however long that job was, and her words after this one", async () => {
    const talk = new Talk();
    const turns: MemoryEventInput[][] = [];
    for (const part of [
      () => talk.job("Monte o relatório", PROCESS_REREAD / 2 + 50),
      () => talk.job("use dezembro em vez de novembro"),
      () => answered(talk, "perfeito", "De nada."),
      () => answered(talk, "só faltou a loja B", "Certo."),
      () => answered(talk, "e a loja C", "Certo."),
    ]) {
      part();
      turns.push(talk.take());
    }
    const { one, several } = await bothWays(turns);
    const jobs = await one.jobs();
    // The long one closes when more than it follows: that limit stands.
    expect((await several.jobs())[1]).toEqual(jobs[1]);
    const { id = 0 } = jobs[0] ?? {};
    expect(jobs).toHaveLength(2);
    expect(jobs[1]?.body).toContain(
      `- Request of the job before this one, job -${id} (#${id}): "Monte o relatório"`,
    );
    for (const said of ["perfeito", "só faltou a loja B", "e a loja C"]) {
      expect(jobs[1]?.body).toContain(`"${said}"`);
    }
  });

  it("take her steps to what a failed turn left, past a routine's job, also when it was no job yet", async () => {
    for (const steps of [0, 1, 2]) {
      const talk = new Talk();
      const jobs = await sameJobs(
        talk,
        [
          () => {
            talk.say("Monte o relatório");
            talk.work(steps);
            talk.answer("Vejo que", { status: "failed" });
          },
          () => {
            // Much later: nothing of hers is then what stood just before the routine's job.
            talk.at += 3 * DAY;
            talk.say("Resumo das notícias", { actor: "routine" });
            talk.work();
            talk.answer("Enviado.");
          },
          () => answered(talk, "ok", "Vou continuar."),
          () => answered(talk, "continue", "Está em report.md.", 2),
          () => answered(talk, "faltou a variação", "Corrigi.", 1),
        ],
        `steps-${steps}`,
      );
      expect(jobs.map(({ id, steps, ended }) => [id, steps, ended])).toEqual([
        [1, steps + 2, "finished"],
        [steps * 2 + 3, 2, "finished"],
      ]);
      expect(jobs[0]?.body).toContain("oldest first:\n- 2027-01-07");
      expect(jobs[1]?.body).not.toContain("Said before the request");
      expect(jobs[1]?.body).toContain("Said after another job had begun");
    }
  });

  it("take them past a yes that failed at once, and leave what stood before the routine's job", async () => {
    const talk = new Talk();
    const jobs = await sameJobs(talk, [
      () => answered(talk, "Monte o relatório", "Uso a planilha de vendas. Posso começar?"),
      () => {
        talk.say("sim");
        talk.answer("Vejo", { status: "failed" });
      },
      () => {
        talk.say("Resumo das notícias", { actor: "routine" });
        talk.work();
        talk.answer("Enviado.");
      },
      () => answered(talk, "continue", "Está em report.md.", 2),
    ]);
    expect(jobs.map(({ id, steps, ended }) => [id, steps, ended])).toEqual([
      [1, 2, "finished"],
      [5, 2, "finished"],
    ]);
    // Two messages, as they were then: the yes had not been joined to anything.
    expect(jobs[1]?.body).toContain(
      '- The person (#1): "Monte o relatório" You answered (#2): "Uso a planilha de vendas. Posso começar?"\n- The person (#3): "sim" You answered (#4): "Vejo"\n',
    );
  });

  it("take her steps past the notes she gave on the way, days after the job she asked for", async () => {
    const talk = new Talk();
    const jobs = await sameJobs(talk, [
      () => answered(talk, "Faça em três passos, espere depois do 1", "Passo 1 feito.", 1),
      () => talk.note(),
      () => {
        talk.at += 6 * DAY;
        talk.note("Lembre que a loja C fechou");
      },
      () => answered(talk, "continue", "Os três estão feitos.", 2),
      () => answered(talk, "obrigada", "De nada."),
    ]);
    expect(jobs.map(({ id, steps, ended }) => [id, steps, ended])).toEqual([[1, 3, "finished"]]);
    expect(jobs[0]?.body).toContain('Request (#1): "Faça em três passos, espere depois do 1"');
    expect(jobs[0]?.body).toContain('"obrigada"');
  });

  it("take her steps past a note that was only finished after a pass", async () => {
    // Until then it is no note, and what stands behind it must not close.
    const unanswered = (talk: Talk) => {
      talk.note();
      talk.events.pop();
    };
    const inSteps = (talk: Talk) =>
      answered(talk, "Faça em três passos, espere depois do 1", "Passo 1 feito.", 1);
    const goesOn = (talk: Talk) => answered(talk, "continue", "Os três estão feitos.", 2);
    const ways: { [name: string]: (talk: Talk) => Array<() => void> } = {
      ok: (talk) => [
        () => inSteps(talk),
        () => unanswered(talk),
        () => answered(talk, "ok", "Anotado."),
        () => goesOn(talk),
      ],
      // The provider died after the answer, which comes from its files.
      swept: (talk) => [
        () => inSteps(talk),
        () => {
          unanswered(talk);
          const key = `mk:provider_stopped:${talk.turn}`;
          const meta = { marker: "provider_stopped" };
          talk.add({ key, kind: "marker", actor: "bastion", visibility: "timeline", meta });
        },
        () => {
          talk.answer("Anotado.");
          Object.assign(talk.events.at(-1) ?? {}, { origin: "sweep" });
        },
        () => goesOn(talk),
      ],
      // Both of hers did not finish, and a routine asked for something since.
      behind: (talk) => [
        () => {
          talk.say("Faça em três passos, espere depois do 1");
          talk.work(1);
        },
        () => unanswered(talk),
        () => {
          talk.say("Resumo das notícias", { actor: "routine" });
          talk.answer("Nada de novo.");
        },
        () => answered(talk, "continue", "Anotado."),
        () => goesOn(talk),
      ],
    };
    for (const [name, parts] of Object.entries(ways)) {
      const talk = new Talk();
      const jobs = await sameJobs(talk, parts(talk), name);
      expect(
        jobs.map(({ id, steps, ended }) => [id, steps, ended]),
        name,
      ).toEqual([[1, 3, "finished"]]);
    }
  });

  it("give the steps to a request that was noted when nothing stands behind it, and else to the job there (O70)", async () => {
    const waits = (talk: Talk) => {
      talk.note("Monte o relatório com teto de 57 mil");
      Object.assign(talk.events.at(-1) ?? {}, { text: "Anotei o teto. Posso começar?" });
    };
    const goesOn = (talk: Talk) => {
      talk.at += 6 * DAY;
      answered(talk, "pode seguir", "Pronto.", 2);
    };
    const ways: { [name: string]: [(talk: Talk) => Array<() => void>, number, number] } = {
      alone: [() => [], 1, 2],
      yes: [(talk) => [() => answered(talk, "ok", "Certo.")], 3, 2],
      planted: [
        (talk) => [
          () => {
            answered(talk, "Faça em três passos", "Passo 1 feito.", 1);
            for (const event of talk.events) event.origin = "seed";
          },
        ],
        5,
        2,
      ],
      older: [(talk) => [() => talk.job("Monte a proposta da clínica")], 1, 4],
    };
    for (const [name, [before, id, steps]] of Object.entries(ways)) {
      const talk = new Talk();
      const jobs = await sameJobs(
        talk,
        [...before(talk), () => waits(talk), () => goesOn(talk)],
        name,
      );
      expect(
        jobs.map((job) => [job.id, job.steps, job.ended]),
        name,
      ).toEqual([[id, steps, "finished"]]);
    }
  });

  it("tell that a note was said after another job had begun, when that one became a job past it", async () => {
    const routine = (talk: Talk, text: string, steps: number) => {
      talk.say(text, { actor: "routine" });
      talk.work(steps);
      talk.answer("Enviado.");
    };
    const talk = new Talk();
    const jobs = await sameJobs(talk, [
      () => routine(talk, "Primeira rotina", 2),
      () => routine(talk, "Segunda rotina", 0),
      () => talk.note(),
      () => {
        // The first would close here, but for what the second can still become.
        talk.at += 5 * DAY;
        answered(talk, "continue", "Falta um passo.", 1);
      },
      () => answered(talk, "continue", "Feito.", 1),
    ]);
    expect(jobs.map(({ steps }) => steps)).toEqual([2, 2]);
    expect(jobs[0]?.body).toMatch(/Said after another job had begun .*\n- .*"Lembre que o teto/);
  });

  it("read again what stands around a job for as long as that job is open", async () => {
    // Hers never came to a job and is done: nothing but the routine's second job needs it read, or
    // her "continue" would seem to go on with that one.
    const talk = new Talk();
    const routine = (text: string) => {
      talk.say(text, { actor: "routine" });
      talk.work();
      talk.answer("Enviado.");
    };
    const jobs = await sameJobs(talk, [
      () => {
        talk.say("Monte o relatório");
        talk.answer("Vejo que", { status: "failed" });
      },
      () => routine("Primeira rotina"),
      () => {
        talk.at += DAY;
        routine("Segunda rotina");
      },
      () => {
        talk.at += DAY;
        answered(talk, "continue", "Está em report.md.", 1);
      },
      () => {
        talk.at += 2 * DAY + 12 * HOUR;
        answered(talk, "bom dia", "Bom dia.");
      },
      () => answered(talk, "tudo certo?", "Sim."),
      () => answered(talk, "obrigada", "De nada."),
    ]);
    expect(jobs.map(({ steps }) => steps)).toEqual([2, 2]);
    expect(jobs[1]?.body).toContain('"obrigada"');
  });

  it("give the same bytes for any conversation with answers inside turns, yeses and marks", async () => {
    let seed = 1;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    let [previous, marked, inside, around, edges, notes] = [0, 0, 0, 0, 0, 0];
    for (let round = 1; round <= 40; round += 1) {
      seed = 7_000 + round;
      const talk = new Talk();
      const parts = Array.from({ length: 40 }, (_, turn) => () => {
        talk.at += [0, 0, MINUTE, 30 * MINUTE, 3 * HOUR, 30 * HOUR][random(6)] ?? 0;
        const kind = random(12);
        if (kind === 0) return talk.note();
        if (kind < 3) talk.say(`pedido ${turn}`);
        else if (kind < 8) talk.say(["ok", "sim", "continue"][random(3)] ?? "ok");
        else if (kind < 10) talk.say(`rotina ${turn}`, { actor: "routine" });
        else if (kind === 10) talk.say(`agente ${turn}`, { actor: "other_agent" });
        else talk.say("/compact");
        for (let asked = random(3) ? 0 : random(6); asked > 0; asked -= 1) {
          talk.add({ key: `prompt:${turn}:${asked}:a`, turnId: talk.turn, text: `opção ${asked}` });
        }
        talk.work([0, 0, 1, 1, 2, 3][random(6)]);
        if (random(4)) talk.answer(`fim ${turn}`);
        if (random(4)) return;
        const mark = { kind: "marker", actor: "bastion", visibility: "timeline" } as const;
        const status = random(2) ? "failed" : "interrupted";
        if (random(3)) {
          const meta = { marker: "turn_unfinished", status };
          talk.add({ ...mark, turnId: talk.turn, meta });
        } else talk.add({ ...mark, meta: { marker: "provider_stopped" } });
      }).flatMap((part) => (random(8) ? [part] : [part, ...goneOnWith(talk, random)]));
      const turns = parts.map((part) => {
        part();
        return talk.take();
      });
      const [one, several] = [
        await Record.open(`any-one-${round}`),
        await Record.open(`any-several-${round}`),
      ];
      for (const turn of turns) {
        await one.write(turn);
        if (await writeTurn(several, turn, random)) edges += 1;
        if (random(4)) await several.build();
      }
      await one.build();
      await several.build();
      const expected = await one.jobs();
      expect(await several.jobs(), `round ${round}`).toEqual(expected);
      around += standingAround(expected);
      notes += passedOver(turns, expected);
      for (const { body, ended } of expected) {
        if (body.includes("Request of the job before")) previous += 1;
        if (ended === "failed" || ended === "interrupted") marked += 1;
        if (body.includes("The person answered you")) inside += 1;
      }
    }
    // Without these the test would hold for nothing.
    expect(Math.min(previous, marked, inside, around, edges, notes)).toBeGreaterThan(20);
  }, 120_000);
});

describe("a late entry of a turn that began before what is read again", () => {
  it("changes no job when it is a result", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.say("Um pedido antigo");
    const { turn } = talk;
    const late = talk.call();
    talk.answer("Está rodando.");
    await record.write(talk.take());
    await record.build();
    // Hours later, so that what is read again begins after that turn.
    talk.at += 5 * HOUR;
    talk.job("Primeiro");
    await record.write(talk.take());
    await record.build();
    talk.at += 5 * DAY;
    talk.job("Segundo");
    await record.write(talk.take());
    await record.build();
    const before = await record.jobs();
    expect((await record.state()).read).toBeGreaterThan(1);
    talk.result(late, "tarde demais", turn);
    await record.write(talk.take());
    expect(await record.build()).toEqual([]);
    expect(await record.jobs()).toEqual(before);
    // The job that is open is still built, without it.
    talk.say("obrigada");
    await record.write(talk.take());
    await record.build();
    const jobs = await record.jobs();
    expect(jobs.at(-1)?.body).toContain('"obrigada"');
    for (const { sources, body } of jobs) {
      expect(sources.map(({ eventId }) => eventId)).not.toContain(16);
      expect(body).not.toContain("tarde demais");
    }
  });
});

describe("a job closes", () => {
  it("four days after it ended, and not while her last words still get their answer", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.job("Monte o relatório");
    await record.write(talk.take());
    await record.build();
    const ended = talk.at;
    talk.at = ended + PROCESS_AFTER_MS - MINUTE;
    const underWay = talk.say("faltou uma coluna");
    await record.write(talk.take());
    // A build in the middle of that turn, when the four days are over.
    talk.at = ended + PROCESS_AFTER_MS + MINUTE;
    await record.build({ underWay, now: talk.at });
    talk.work(1);
    talk.answer("Corrigi.");
    await record.write(talk.take());
    await record.build();
    expect(await record.body()).toContain('"faltou uma coluna" You then did 1 step');
    const closed = await record.jobs();
    talk.job("Outro");
    talk.say("e obrigada pelo primeiro");
    await record.write(talk.take());
    await record.build();
    // It is closed: what she says from here on is not in it.
    expect((await record.jobs())[0]).toEqual(closed[0]);
    expect((await record.state()).open).toBeGreaterThan(1);
  });

  it("not while the turn that goes on with it is under way, asked for inside the four days (O41)", async () => {
    for (const [name, isBetween] of [
      ["alone", false],
      ["behind", true],
    ] as const) {
      const [talk, record, one] = [
        new Talk(),
        await Record.open(name),
        await Record.open(`${name}-1`),
      ];
      const all: MemoryEventInput[] = [];
      const write = async () => {
        const events = talk.take();
        all.push(...events);
        await record.write(events);
      };
      talk.say("Monte o relatório");
      talk.work();
      talk.answer("Vejo que", { status: "failed" });
      const ended = talk.at;
      if (isBetween) {
        talk.say("Resumo das notícias", { actor: "routine" });
        talk.work();
        talk.answer("Enviado.");
      }
      await write();
      await record.build();
      talk.at = ended + PROCESS_AFTER_MS - MINUTE;
      const underWay = talk.say("continue");
      talk.work(1);
      await write();
      await record.build({ underWay, now: ended + PROCESS_AFTER_MS + MINUTE });
      expect((await record.state()).open).toBe(1);
      talk.at = ended + PROCESS_AFTER_MS + 2 * MINUTE;
      talk.work(1);
      talk.answer("Pronto.");
      await write();
      await record.build();
      expect((await record.jobs())[0]).toMatchObject({ id: 1, steps: 4, ended: "finished" });
      await one.write(all);
      await one.build();
      expect(await record.jobs()).toEqual(await one.jobs());
      // It closes with the next one.
      talk.say("Alguma novidade?", { actor: "routine" });
      talk.answer("Nada.");
      await write();
      await record.build({ now: talk.at + PROCESS_AFTER_MS });
      expect((await record.state()).open).toBeGreaterThan(1);
    }
  });

  it("when more follows it than is read again, the oldest first and never the last", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.say("O valor é em reais");
    talk.answer("Certo.");
    talk.job("Primeiro");
    talk.job("Segundo", 600);
    const second = talk.job("Terceiro", 1_100);
    await record.write(talk.take());
    expect(await record.build()).toHaveLength(3);
    const third = (await record.registro.eventId(second)) as number;
    // 1,200 and 2,200 entries: the first two close.
    expect((await record.state()).open).toBe(third);
    talk.say("Quarto");
    talk.work(1_600);
    talk.answer();
    await record.write(talk.take());
    expect(await record.build()).toMatchObject([
      { id: -third, rebuilt: true },
      { rebuilt: false, steps: 1_600 },
    ]);
    const { read, open } = await record.state();
    expect(open).toBeGreaterThan(third);
    expect((await record.registro.lastEventId()) - read).toBeGreaterThan(PROCESS_REREAD);
    talk.say("obrigada");
    await record.write(talk.take());
    // It was the last exchange, longer than what is read again: it got her words all the same.
    expect(await record.build()).toMatchObject([{ rebuilt: true, steps: 1_600 }]);
    expect(await record.body(0)).toContain('"O valor é em reais"');
  });

  it("four days after what she left unfinished, also when that is no job yet", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.say("Monte o relatório");
    talk.work(1);
    talk.answer("Vejo que", { status: "failed" });
    const ended = talk.at;
    const routine = async () => {
      talk.say("Resumo das notícias", { actor: "routine" });
      talk.answer("Nada de novo.");
      await record.write(talk.take());
      await record.build();
    };
    await routine();
    talk.at = ended + PROCESS_AFTER_MS - MINUTE;
    await routine();
    expect(await record.state()).toEqual({ read: 0, open: 1 });
    talk.at = ended + PROCESS_AFTER_MS;
    await routine();
    expect((await record.state()).open).toBeGreaterThan(1);
  });

  it("does not lose what stood before it when it is built again", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    talk.say("O valor é em reais");
    talk.answer("Certo.");
    talk.job("Monte o relatório");
    await record.write(talk.take());
    await record.build();
    expect(await record.state()).toEqual({ read: 0, open: 3 });
    for (let round = 0; round < 3; round += 1) {
      talk.at += DAY;
      talk.say(`observação ${round}`);
      talk.answer("Certo.");
      await record.write(talk.take());
      expect(await record.build()).toHaveLength(1);
      expect(await record.body()).toContain('"O valor é em reais"');
      expect(await record.body()).toContain(`"observação ${round}"`);
    }
  });
});

describe("the steps of a pass", () => {
  it("are each short in a record of 20,000 entries, with four busy days open", async () => {
    const [talk, record] = [new Talk(), await Record.open("a")];
    const long = "Um texto de uma ferramenta, como tantos outros. ".repeat(40);
    for (let job = 0; job < 1_250; job += 1) {
      talk.at += 20 * MINUTE;
      // Jobs of a routine: with no word of hers after them they stay open for four days.
      talk.say(`Pedido ${job}`, { actor: "routine" });
      for (let step = 0; step < 7; step += 1) talk.result(talk.call(), long);
      talk.answer(long);
      if (job % 125 === 124) {
        await record.write(talk.take());
        await record.build();
      }
    }
    expect(await record.registro.lastEventId()).toBe(20_000);
    const times: { [name: string]: number[] } = {};
    const timed =
      <A extends unknown[], T>(name: string, step: (...args: A) => Promise<T>) =>
      async (...args: A): Promise<T> => {
        const from = performance.now();
        const given = await step(...args);
        times[name] = [...(times[name] ?? []), performance.now() - from];
        return given;
      };
    const own = record.registro;
    const registro: ProcessBuildRegistro = {
      eventsAfter: timed("eventsAfter", (query) => own.eventsAfter(query)),
      eventParts: timed("eventParts", (...args) => own.eventParts(...args)),
      processes: timed("processes", (ids) => own.processes(ids)),
      writeProcesses: timed("writeProcesses", (write) => own.writeProcesses(write)),
    };
    for (let turn = 0; turn < 10; turn += 1) {
      talk.at += 20 * MINUTE;
      // What she says every other time is said after each of the open ones.
      if (turn % 2) talk.job(`Mais um ${turn}`);
      else {
        talk.say(`Rotina ${turn}`, { actor: "routine" });
        talk.work();
        talk.answer();
      }
      await record.write(talk.take());
      await timed("the whole pass", () => record.build({ registro }))();
    }
    if (process.env.OPENBOT_SHOW_READ_TIMES) {
      for (const [name, values] of Object.entries(times)) {
        const sorted = [...values].sort((left, right) => left - right);
        const at = (part: number) => sorted[Math.floor((sorted.length - 1) * part)]?.toFixed(2);
        console.log(`${name}: ${sorted.length} times, median ${at(0.5)} ms, longest ${at(1)} ms`);
      }
    }
    // Medians, and far from what they are: the machine does other things too.
    for (const [name, values] of Object.entries(times)) {
      if (name === "the whole pass") continue;
      const sorted = [...values].sort((left, right) => left - right);
      expect(sorted[Math.floor(sorted.length / 2)], name).toBeLessThan(100);
    }
  }, 120_000);
});
