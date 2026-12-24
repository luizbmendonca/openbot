import { describe, expect, it, vi } from "vitest";
import type { MemoryEvent } from "./events";
import {
  basisOf,
  gatherEvidence,
  holdsQuote,
  lastPlaceOf,
  type MemoryNote,
  NOTE_KINDS,
  type NoteClosing,
  type NoteContext,
  type NoteCreation,
  type NoteEvidenceReader,
  type NoteKind,
  type NoteOutcome,
  type NotePlan,
  type NoteRequest,
  type NoteStatus,
  type NoteWrite,
  normalizeQuote,
  noteStatuses,
  notesInForce,
  parseNoteId,
  planDone,
  planNote,
  planReplace,
  planWithdraw,
} from "./notebook";

const ZONE = "America/Sao_Paulo";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 2026-12-24 12:00 in São Paulo, UTC-03:00. */
const NOW = Date.UTC(2026, 11, 24, 15);
/** An instant from its local digits in São Paulo. */
const local = (month: number, day: number, hour = 0, minute = 0, year = 2026) =>
  Date.UTC(year, month - 1, day, hour + 3, minute);

let eventIds = 100;
function entry(text: string, fields: Partial<MemoryEvent> = {}): MemoryEvent {
  eventIds += 1;
  const id = fields.id ?? eventIds;
  return {
    id,
    key: `msg:${id}`,
    at: NOW - 10_000_000 + id * 1_000,
    kind: "message",
    actor: "person",
    visibility: "search",
    origin: "live",
    turnId: null,
    callId: null,
    tool: null,
    provider: "codex",
    meta: {},
    length: text.length,
    text,
    ...fields,
  };
}
const page = (text: string, fields: Partial<MemoryEvent> = {}) =>
  entry(text, { kind: "tool_result", actor: "tool", tool: "web_fetch", ...fields });

/** The notes a list of writes leaves, as a record hands them over. */
function book(writes: readonly NoteWrite[], entries: readonly MemoryEvent[] = []): MemoryNote[] {
  return applied([], writes, entries);
}
function applied(
  before: readonly MemoryNote[],
  writes: readonly NoteWrite[],
  entries: readonly MemoryEvent[],
): MemoryNote[] {
  const notes = before.map((note) => ({ ...note, sources: [...note.sources] }));
  const sourcesOf = (write: NoteWrite, act: "create" | "close") =>
    write.sources.map((source) => {
      const found = entries.find(({ id }) => id === source.eventId);
      if (!found) return { ...source, act, entry: null };
      const { text: _text, length: _length, ...head } = found;
      return { ...source, act, entry: head };
    });
  for (const write of writes) {
    if (write.type === "create") {
      const { type: _, ...fields } = write;
      notes.push({
        ...fields,
        id: notes.length + 1,
        sources: sourcesOf(write, "create"),
        closure: null,
      });
      continue;
    }
    const note = notes.find(({ id }) => id === write.noteId);
    if (!note) throw new Error("no such note");
    const { how, by, at, turnId, runId } = write;
    note.closure = { how, by, at, turnId, runId };
    note.sources = note.sources.filter(({ act }) => act !== "close");
    note.sources.push(...sourcesOf(write, "close"));
  }
  return notes;
}

function created(fields: Partial<NoteCreation> = {}): NoteCreation {
  return {
    type: "create",
    key: `k${Math.random()}`,
    kind: "decision",
    text: "Teto",
    basis: "person",
    origin: "agent",
    validFrom: null,
    validUntil: null,
    due: null,
    knownAt: NOW,
    turnId: null,
    runId: null,
    sources: [{ role: "statement", eventId: 1, quote: "Teto" }],
    replaces: [],
    ...fields,
  };
}
const closed = (noteId: number, at: number, how: NoteClosing = "withdrawn"): NoteWrite => ({
  type: "close",
  noteId,
  how,
  by: "person",
  at,
  turnId: null,
  runId: null,
  sources: [{ role: "statement", eventId: 1, quote: "Esquece" }],
});
const inForce = (notes: MemoryNote[], now: number, zone = ZONE) =>
  notesInForce(notes, now, zone).map(({ id }) => id);

function context(fields: Partial<NoteContext> = {}): NoteContext {
  return {
    notes: [],
    evidence: { source: null, refersTo: null },
    now: NOW,
    zone: ZONE,
    key: "tool:t1:c1",
    ...fields,
  };
}
/** planNote with this entry as the evidence and its whole text as the quotation. */
function noted(source: MemoryEvent, request: Partial<NoteRequest> = {}, more = {}): NoteOutcome {
  return planNote(
    { text: "Uma nota", quote: source.text, ...request },
    context({ evidence: { source, refersTo: null }, ...more }),
  );
}
const reasonOf = (outcome: NoteOutcome) => (outcome.ok ? "ok" : outcome.reason);
function writeOf(outcome: NoteOutcome): NoteCreation {
  const write = outcome.ok ? outcome.writes[0] : null;
  if (write?.type !== "create") throw new Error(`no note: ${reasonOf(outcome)}`);
  return write;
}

describe("what is in force", () => {
  it("replaces at once", () => {
    const notes = book([created(), created({ replaces: [1] })]);
    expect(inForce(notes, NOW)).toEqual([2]);
    expect(noteStatuses(notes, NOW, ZONE).get(1)).toEqual({
      state: "replaced",
      at: NOW,
      replacedBy: 2,
    });
  });

  it("keeps the old value until a replacement with a future start begins", () => {
    const notes = book([created(), created({ replaces: [1], validFrom: "2027-01-01" })]);
    const start = local(1, 1, 0, 0, 2027);
    expect(inForce(notes, start - 1)).toEqual([1]);
    expect(noteStatuses(notes, start - 1, ZONE).get(2)?.state).toBe("later");
    expect(inForce(notes, start)).toEqual([2]);
    expect(noteStatuses(notes, start, ZONE).get(1)).toMatchObject({ state: "replaced", at: start });
  });

  it("keeps the old value for good when the replacement is cancelled before its start", () => {
    const start = local(1, 1, 0, 0, 2027);
    const change = created({ replaces: [1], validFrom: "2027-01-01" });
    const cancelled = book([created(), change, closed(2, start - 1)]);
    expect(inForce(cancelled, start - 1)).toEqual([1]);
    expect(inForce(cancelled, start + DAY)).toEqual([1]);
    // At the instant it starts, it has started: the old value is gone.
    expect(inForce(book([created(), change, closed(2, start)]), start)).toEqual([]);
  });

  it("does not bring the old value back when the replacement expires or is withdrawn", () => {
    const expiring = book([created(), created({ replaces: [1], validUntil: "2026-12-26" })]);
    expect(inForce(expiring, local(12, 26, 23, 59))).toEqual([2]);
    expect(inForce(expiring, local(12, 27))).toEqual([]);
    expect(noteStatuses(expiring, local(12, 27), ZONE).get(2)).toMatchObject({
      state: "expired",
      at: local(12, 27),
    });
    const replacing = [created(), created({ replaces: [1] })];
    expect(inForce(book(replacing), NOW + HOUR)).toEqual([2]);
    expect(inForce(book([...replacing, closed(2, NOW + HOUR)]), NOW + HOUR)).toEqual([]);
  });

  it("follows a chain of three", () => {
    const notes = book([
      created(),
      created({ replaces: [1], knownAt: NOW + HOUR }),
      created({ replaces: [2], knownAt: NOW + 2 * HOUR }),
    ]);
    expect(inForce(notes, NOW + DAY)).toEqual([3]);
    const statuses = noteStatuses(notes, NOW + DAY, ZONE);
    expect([1, 2].map((id) => statuses.get(id)?.replacedBy)).toEqual([2, 3]);
  });

  it("gives what an unstarted note would have replaced to the note that replaces it", () => {
    // Not in the words of the old note: said before the change began, those would not count after.
    const said = entry("O limite agora é R$ 45 mil");
    const before = book([created(), created({ replaces: [1], validFrom: "2027-01-01" })]);
    const plan = planReplace(
      { noteId: 2, text: "Teto 45", quote: said.text },
      context({ notes: before, evidence: { source: said, refersTo: null } }),
    );
    expect(plan).toMatchObject({ ok: true, targetState: "later", target: { id: 2 } });
    expect(writeOf(plan).replaces).toEqual([1, 2]);
    const after = book([
      created(),
      created({ replaces: [1], validFrom: "2027-01-01" }),
      writeOf(plan),
    ]);
    expect(inForce(after, NOW)).toEqual([3]);
    expect(inForce(after, local(1, 2, 0, 0, 2027))).toEqual([3]);
    // Once it has started, what it replaced is gone already.
    const later = planReplace(
      { noteId: 2, text: "Teto 45", quote: said.text },
      context({
        notes: before,
        evidence: { source: said, refersTo: null },
        now: local(1, 2, 0, 0, 2027),
      }),
    );
    expect(writeOf(later).replaces).toEqual([2]);
  });

  it("never expires a commitment", () => {
    const promise = created({ kind: "commitment", due: "2026-12-20", validUntil: "2026-12-25" });
    expect(inForce(book([promise]), NOW + 300 * DAY)).toEqual([1]);
    expect(inForce(book([promise, closed(1, NOW + DAY, "done")]), NOW + DAY)).toEqual([]);
  });

  it("ends a day with that local day, on a clock-change day too, and a minute with its minute", () => {
    // Clocks in New York go forward on 2026-03-08 and back on 2026-11-01.
    for (const [day, end] of [
      ["2026-03-08", Date.UTC(2026, 2, 9, 4)],
      ["2026-11-01", Date.UTC(2026, 10, 2, 5)],
    ] as const) {
      const notes = book([created({ validUntil: day })]);
      expect(inForce(notes, end - 1, "America/New_York")).toEqual([1]);
      expect(inForce(notes, end, "America/New_York")).toEqual([]);
    }
    const timed = book([created({ validUntil: "2026-12-24T18:30" })]);
    expect(inForce(timed, local(12, 24, 18, 30))).toEqual([1]);
    expect(inForce(timed, local(12, 24, 18, 31))).toEqual([]);
  });

  it("reads the dates in the zone of the moment, not of the writing", () => {
    const notes = book([created({ validUntil: "2026-12-24" })]);
    // 2026-12-25 00:30 in São Paulo is still the 24th in Los Angeles.
    const now = local(12, 25, 0, 30);
    expect(inForce(notes, now)).toEqual([]);
    expect(inForce(notes, now, "America/Los_Angeles")).toEqual([1]);
  });

  it("agrees with a naive model on random notebooks", () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * below);
    };
    const start = local(12, 1);
    const date = () => `2026-12-${String(1 + random(20)).padStart(2, "0")}`;
    const dayStart = (day: string) => local(12, Number(day.slice(8)));
    for (let round = 0; round < 400; round += 1) {
      const writes: NoteWrite[] = [];
      const count = 1 + random(7);
      for (let id = 1; id <= count; id += 1) {
        const earlier = Array.from({ length: id - 1 }, (_, index) => index + 1);
        writes.push(
          created({
            kind: NOTE_KINDS[random(3)] as NoteKind,
            validFrom: random(2) ? date() : null,
            validUntil: random(3) ? null : date(),
            replaces: earlier.filter(() => random(3) === 0),
            knownAt: start,
          }),
        );
      }
      for (let id = 1; id <= count; id += 1) {
        if (random(3) === 0) writes.push(closed(id, start + random(20 * 24) * HOUR));
      }
      const notes = book(writes);
      const day = (note: MemoryNote) =>
        note.validFrom === null ? start : dayStart(note.validFrom);
      const older = (note: MemoryNote): Set<number> =>
        new Set(note.replaces.flatMap((id) => [id, ...older(notes[id - 1])]));
      const all = notes.map(older);
      const rivals = (a: MemoryNote, b: MemoryNote) =>
        a.id !== b.id &&
        !all[a.id - 1].has(b.id) &&
        !all[b.id - 1].has(a.id) &&
        [...all[a.id - 1]].some((id) => all[b.id - 1].has(id));
      for (let step = 0; step < 12; step += 1) {
        const now = start + random(22 * 24) * HOUR;
        const expected = notes.filter((note) => {
          const from = note.validFrom === null ? null : dayStart(note.validFrom);
          if (from !== null && from > now) return false;
          if (note.kind !== "commitment" && note.validUntil) {
            if (dayStart(note.validUntil) + DAY <= now) return false;
          }
          if (note.closure) return false;
          for (const other of notes) {
            const later = day(other) - day(note) || other.id - note.id;
            // A note that has begun ends all it replaces, directly or through others.
            if (!all[other.id - 1].has(note.id) && !(rivals(other, note) && later > 0)) continue;
            if (!other.validFrom) return false;
            const began = dayStart(other.validFrom);
            if (began <= now && !(other.closure && other.closure.at < began)) return false;
          }
          return true;
        });
        expect(inForce(notes, now)).toEqual(expected.map(({ id }) => id));
        for (const status of noteStatuses(notes, now, ZONE).values()) {
          const past = status.state !== "in_force" && status.state !== "later";
          expect(status.at !== null).toBe(past satisfies boolean);
          // A closure holds on a clock set back too.
          if (past && !["withdrawn", "done"].includes(status.state)) {
            expect((status as NoteStatus & { at: number }).at).toBeLessThanOrEqual(now);
          }
        }
      }
    }
  });
});

/** A notebook changed through the rules only, by entries recorded one after the other. */
class History {
  notes: MemoryNote[] = [];
  entries: MemoryEvent[] = [];
  now = NOW;

  say(text: string, fields: Partial<MemoryEvent> = {}): MemoryEvent {
    const said = entry(text, { at: this.now, ...fields });
    this.entries.push(said);
    return said;
  }
  context(source: MemoryEvent, more: Partial<NoteContext> = {}): NoteContext {
    return context({
      notes: this.notes,
      evidence: { source, refersTo: null },
      now: this.now,
      key: `tool:t1:${source.id}:${this.notes.length}`,
      ...more,
    });
  }
  apply(outcome: NoteOutcome): NotePlan {
    if (!outcome.ok) throw new Error(outcome.reason);
    this.notes = applied(this.notes, outcome.writes, this.entries);
    return outcome;
  }
  note(text: string, request: Partial<NoteRequest> = {}, source = this.say(text)) {
    return this.apply(planNote({ text, quote: text, ...request }, this.context(source)));
  }
  tryReplace(
    id: number,
    text: string,
    request: Partial<NoteRequest> = {},
    source = this.say(text),
  ) {
    return planReplace({ noteId: id, text, quote: text, ...request }, this.context(source));
  }
  replace(id: number, text: string, request: Partial<NoteRequest> = {}, source = this.say(text)) {
    return this.apply(this.tryReplace(id, text, request, source));
  }
  withdraw(id: number, text = "Pode tirar isso do caderno, não vale mais") {
    const source = this.say(text);
    return this.apply(planWithdraw({ noteId: id, quote: text }, this.context(source)));
  }
  force(now: number): string[] {
    return notesInForce(this.notes, now, ZONE).map(({ text }) => text);
  }
}

const fact = { kind: "tool_result", actor: "tool", tool: "web_fetch" } as const;

describe("a value corrected, withdrawn or postponed", () => {
  const T35 = "O teto do projeto é R$ 35 mil";
  const NOW38 = "O teto do projeto agora é R$ 38 mil";
  const JAN40 = "A partir de janeiro o teto vai a R$ 40 mil";
  const FEB45 = "Na verdade só em fevereiro, e R$ 45 mil";
  const january = { from: "2027-01-01" };
  const february = { from: "2027-02-01" };
  const inJanuary = local(1, 10, 0, 0, 2027);
  const inFebruary = local(2, 2, 0, 0, 2027);
  const ids = (notes: MemoryNote[] | undefined) => notes?.map(({ id }) => id);

  it("does not start on its old date when it was postponed", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, JAN40, january);
    const plan = book.replace(2, FEB45, february);
    expect(plan.writes.slice(1)).toMatchObject([
      { type: "close", noteId: 2, how: "withdrawn", by: "person", at: NOW },
    ]);
    expect([ids(plan.effects?.cancelled), ids(plan.effects?.holds)]).toEqual([[2], [1]]);
    expect(book.force(inJanuary)).toEqual([T35]);
    expect(book.force(inFebruary)).toEqual([FEB45]);
  });

  it("does not come into force when its correction is cancelled", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, JAN40, january);
    book.replace(2, "Em janeiro o teto vai a R$ 45 mil, não 40", january);
    book.withdraw(3, "Esquece a mudança de janeiro, fica como está");
    expect(book.force(inJanuary)).toEqual([T35]);
  });

  it("stays out of force on a clock set back, whatever ended it", () => {
    const book = new History();
    book.note(T35);
    book.now += 5 * HOUR;
    book.withdraw(1);
    expect(book.force(NOW + 2 * HOUR)).toEqual([]);
    // Dates that were not in the future when it was written do not depend on the clock either.
    const other = new History();
    other.note(T35);
    other.replace(1, NOW38, { from: "2026-12-24" });
    other.now = local(12, 23, 17);
    expect(other.force(other.now)).toEqual([NOW38]);
    other.withdraw(2);
    expect(other.force(NOW)).toEqual([]);
  });

  it("gives way to the change already scheduled, on its day", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, JAN40, january);
    const plan = book.replace(1, NOW38);
    expect(plan.writes).toHaveLength(1);
    expect(ids(plan.effects?.takesPlace)).toEqual([2]);
    expect(book.force(NOW)).toEqual([NOW38]);
    expect(book.force(inJanuary)).toEqual([JAN40]);
    expect(noteStatuses(book.notes, inJanuary, ZONE).get(3)).toEqual({
      state: "replaced",
      at: local(1, 1, 0, 0, 2027),
      replacedBy: 2,
    });
    // Corrected once more, the scheduled change still comes: 39, and then 40.
    const NOW39 = "Melhor, o teto agora é R$ 39 mil";
    book.replace(3, NOW39);
    expect(book.force(NOW)).toEqual([NOW39]);
    expect(book.force(inJanuary)).toEqual([JAN40]);
    // The change that came and was withdrawn brings nothing back.
    book.now = inJanuary;
    book.withdraw(2);
    expect(book.force(inFebruary)).toEqual([]);
  });

  it("follows two scheduled changes in the order of their days, whichever was said last", () => {
    for (const order of [
      [JAN40, FEB45],
      [FEB45, JAN40],
    ]) {
      const book = new History();
      book.note(T35);
      const plans = order.map((text) => book.replace(1, text, text === JAN40 ? january : february));
      expect([NOW, inJanuary, inFebruary].map((at) => book.force(at))).toEqual([
        [T35],
        [JAN40],
        [FEB45],
      ]);
      const { holds, takesPlace } = plans[1].effects ?? {};
      // What is in force right before the new one: the January value, or the present one.
      expect([ids(holds), ids(takesPlace)]).toEqual(order[1] === FEB45 ? [[2], []] : [[1], [2]]);
    }
  });

  it("cancels the scheduled change that would start at the same instant: the last said wins", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, JAN40, january);
    const AGAIN = "Em janeiro o teto vai a R$ 42 mil";
    const plan = book.replace(1, AGAIN, { from: "2027-01-01T00:00" });
    expect(ids(plan.effects?.cancelled)).toEqual([2]);
    expect(book.force(inJanuary)).toEqual([AGAIN]);
    book.withdraw(3);
    expect(book.force(inJanuary)).toEqual([T35]);
  });

  it("takes the place of a rival in force when the target had not started", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, JAN40, january);
    book.replace(1, NOW38);
    const AT_ONCE = "Pensando bem, os R$ 40 mil valem desde já";
    const plan = book.replace(2, AT_ONCE);
    expect(ids(plan.effects?.cancelled)).toEqual([2]);
    expect(ids(plan.effects?.givesWay)).toEqual([3]);
    expect(book.force(NOW)).toEqual([AT_ONCE]);
    expect(book.force(inJanuary)).toEqual([AT_ONCE]);
  });

  it("never lets a document's scheduled value take the place of her decision", () => {
    const book = new History();
    const sheet = (text: string) => book.say(text, fact);
    const PRESENT = "Teto da planilha: 35 mil reais";
    const NEXT = "Teto da planilha em janeiro: 90 mil reais";
    book.note(PRESENT, { kind: "fact" }, sheet(PRESENT));
    book.replace(1, NEXT, january, sheet(NEXT));
    const plan = book.replace(1, NOW38, { kind: "decision" });
    expect(ids(plan.effects?.cancelled)).toEqual([2]);
    expect(book.force(inJanuary)).toEqual([NOW38]);
  });

  it("does not end her scheduled change on other words, or on older ones", () => {
    const book = new History();
    const PRESENT = "Teto da planilha: 35 mil reais";
    const LATER = "Teto da planilha em março: 90 mil reais";
    const march = { from: "2027-03-01" };
    book.note(PRESENT, { kind: "fact" }, book.say(PRESENT, fact));
    const old = book.say("Em março o teto vai a R$ 60 mil");
    book.replace(1, JAN40, january);
    expect(book.tryReplace(1, LATER, march, book.say(LATER, fact))).toMatchObject({
      reason: "person_words_needed",
      note: { id: 2 },
    });
    expect(book.tryReplace(1, old.text, march, old)).toMatchObject({
      reason: "older_source",
      note: { id: 2 },
    });
    // One that comes before hers and gives way to it is no change of hers.
    const NOTED = "Teto da planilha hoje: 36 mil reais";
    const plan = book.replace(1, NOTED, {}, book.say(NOTED, fact));
    expect(ids(plan.effects?.takesPlace)).toEqual([2]);
    expect(book.force(inJanuary)).toEqual([JAN40]);
  });

  it.each(["expired", "withdrawn"])(
    "takes a new present value for one that has %s, while a change is still to start",
    (how) => {
      const book = new History();
      book.note(T35, how === "expired" ? { until: "2026-12-25" } : {});
      book.replace(1, JAN40, january);
      if (how === "withdrawn") {
        // The withdrawal says what is still to come.
        expect(ids(book.withdraw(1).toStart)).toEqual([2]);
      }
      book.now += 3 * DAY;
      const plan = book.replace(1, NOW38);
      expect(plan.targetState).toBe("past");
      expect(plan.effects).toMatchObject({ cancelled: [], givesWay: [], holds: [] });
      expect(ids(plan.effects?.takesPlace)).toEqual([2]);
      expect(book.force(book.now)).toEqual([NOW38]);
      expect(book.force(inJanuary)).toEqual([JAN40]);
      // Its own old sentence does not bring the past one back.
      const old = book.entries[0];
      expect(book.tryReplace(1, T35, {}, old)).toMatchObject({ reason: "duplicate_source" });
      // Once nothing is to start any more, a past note is past.
      book.now = inJanuary;
      expect(reasonOf(book.tryReplace(1, "O teto passa a R$ 39 mil"))).toBe("no_such_note");
    },
  );

  it("replaces one cancelled before its start with all it would have replaced", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, JAN40, january);
    book.replace(1, FEB45, february);
    expect(ids(book.withdraw(2).toStart)).toEqual([3]);
    const plan = book.replace(2, NOW38);
    expect(book.notes[3].replaces).toEqual([1, 2]);
    expect(ids(plan.effects?.givesWay)).toEqual([1]);
    expect(book.force(NOW)).toEqual([NOW38]);
    expect(book.force(inFebruary)).toEqual([FEB45]);
  });

  it("names every value still to start in a withdrawal, by its day, and none when there is none", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, FEB45, february);
    book.replace(1, JAN40, january);
    expect(ids(book.withdraw(3).toStart)).toEqual([2]);
    const NEW_JAN = "Em janeiro o teto vai então a R$ 41 mil";
    book.replace(1, NEW_JAN, january);
    expect(ids(book.withdraw(1).toStart)).toEqual([4, 2]);
    book.withdraw(4);
    expect(book.withdraw(2).toStart).toEqual([]);
  });

  it("stays replaced when the clock is put right, or read in a zone to the west", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, JAN40, january);
    book.now = inJanuary;
    const NOW45 = "Agora o teto do projeto é R$ 45 mil";
    book.replace(2, NOW45);
    expect(book.force(inJanuary)).toEqual([NOW45]);
    // n2 has not begun on this clock; n3, in its place, has.
    expect(book.force(NOW)).toEqual([NOW45]);
    expect(noteStatuses(book.notes, NOW, ZONE).get(1)).toMatchObject({ replacedBy: 3 });
    // 01:00 in São Paulo is still the day before in Los Angeles.
    const west = new History();
    west.now = local(12, 24, 1);
    west.note(T35);
    west.replace(1, NOW38, { from: "2026-12-24" });
    const los = (at: number) =>
      notesInForce(west.notes, at, "America/Los_Angeles").map(({ text }) => text);
    expect(los(west.now + HOUR)).toEqual([NOW38]);
  });

  it("tells only of what was in force until then, not of what ended at that instant", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, JAN40, january);
    book.replace(1, NOW38);
    book.withdraw(3);
    // The same millisecond as the withdrawal of n3.
    const AT_ONCE = "Pensando bem, os R$ 40 mil valem desde já";
    const source = book.say(AT_ONCE);
    const at = book.context(source);
    const request = { noteId: 2, text: AT_ONCE, quote: AT_ONCE };
    const first = book.apply(planReplace(request, at));
    expect(ids(first.effects?.givesWay)).toEqual([]);
    const again = planReplace(request, { ...at, notes: book.notes });
    expect(again.ok && ids(again.effects?.givesWay)).toEqual([]);
  });

  it("tells the same of a call made twice", () => {
    const book = new History();
    book.note(T35);
    book.replace(1, JAN40, january);
    const source = book.say(FEB45);
    const at = book.context(source, { key: "tool:t1:same" });
    const request = { noteId: 2, text: FEB45, quote: FEB45, ...february };
    const first = book.apply(planReplace(request, at));
    const again = planReplace(request, { ...at, notes: book.notes });
    expect(again).toMatchObject({ ok: true, writes: [], existing: { id: 3 } });
    if (!again.ok) return;
    expect(ids(again.effects?.cancelled)).toEqual(ids(first.effects?.cancelled));
    expect(ids(again.effects?.holds)).toEqual(ids(first.effects?.holds));
  });

  it.each(["on a clock that goes forward", "on one that is set back, in several zones"])(
    "two values of one thing are never in force together, and what is past stays past, %s",
    (clock) => {
      const forward = clock === "on a clock that goes forward";
      let zone = ZONE;
      let seed = 20_261_224;
      const random = (below: number) => {
        // Every product stays a safe integer: past that the sequence soon repeats itself.
        seed = (seed * 48_271) % 2_147_483_647;
        return Math.floor((seed / 2_147_483_647) * below);
      };
      const day = (from: number) => new Date(from - 3 * HOUR).toISOString().slice(0, 10);
      const done = { note: 0, replace: 0, withdraw: 0, closures: 0, refused: 0, ofPast: 0 };
      let read = 0;
      for (let round = 0; round < 2_000; round += 1) {
        const book = new History();
        const past = new Set<number>();
        /** Reads every start, end and closure between two instants, and points between them. */
        const check = (from: number, to: number) => {
          const edges = new Set([from, to, from + random(1 + to - from)]);
          for (const { validFrom, validUntil } of book.notes) {
            const at = [
              validFrom && Date.parse(`${validFrom}T03:00:00Z`),
              validUntil && Date.parse(`${validUntil}T03:00:00Z`) + DAY,
            ];
            for (const edge of at) if (edge) for (const by of [-1, 0]) edges.add(edge + by);
          }
          const subjectOf = (note: MemoryNote): number =>
            note.replaces.length ? subjectOf(book.notes[note.replaces[0] - 1]) : note.id;
          const instants = [...edges].filter((at) => at >= from && at <= to).sort((a, b) => a - b);
          for (const instant of instants) {
            read += 1;
            const holding = new Map<number, number>();
            for (const [id, { state }] of noteStatuses(book.notes, instant, zone)) {
              if (state !== "in_force" && state !== "later") past.add(id);
              if (state !== "in_force") continue;
              const history = () => JSON.stringify([round, id, instant, book.notes]);
              // Its dates can be read again on a clock set back.
              if (forward && past.has(id)) throw new Error(`back in force: ${history()}`);
              const subject = subjectOf(book.notes[id - 1]);
              if (holding.has(subject)) throw new Error(`two in force: ${history()}`);
              holding.set(subject, id);
            }
          }
        };
        const steps = 3 + random(6);
        for (let step = 0; step < steps; step += 1) {
          const hers = random(3) > 0;
          const text = `valor número ${round} ${step} do teto`;
          const source = book.say(text, hers ? {} : fact);
          const from = random(2) ? null : day(book.now + (random(12) - 2) * DAY);
          const start = Math.max(book.now, from ? Date.parse(`${from}T03:00:00Z`) : 0);
          const until = random(4) ? null : day(start + random(8) * DAY);
          const kind = hers ? ("decision" as const) : ("fact" as const);
          const work = random(3) === 0;
          const request = { text, quote: text, kind, from, until, sourceId: source.id };
          const surroundings = book.context(source, {
            zone,
            key: `k:${step}`,
            consolidator: work ? { sent: new Set([source.id]) } : null,
          });
          const noteId = 1 + random(book.notes.length);
          const how =
            !book.notes.length || random(6) === 0 ? "note" : random(4) ? "replace" : "withdraw";
          const outcome =
            how === "note"
              ? planNote(request, surroundings)
              : how === "replace"
                ? planReplace({ ...request, noteId }, surroundings)
                : planWithdraw({ ...request, noteId }, surroundings);
          if (outcome.ok) {
            book.apply(outcome);
            done[how] += 1;
            done.closures += outcome.writes.length - 1;
            if (how === "replace" && outcome.targetState === "past") done.ofPast += 1;
          } else done.refused += 1;
          const next = book.now + random(5) * DAY + random(24) * HOUR;
          check(book.now, next);
          book.now = next;
          if (forward) continue;
          if (random(2) === 0) book.now -= random(12 * 24) * HOUR;
          zone = [ZONE, "America/Los_Angeles", "Asia/Tokyo"][random(3)];
          check(book.now, book.now + DAY);
        }
        check(book.now, book.now + 40 * DAY);
      }
      // The histories reached what they are for.
      expect(done.ofPast).toBeGreaterThan(20);
      expect(done.replace).toBeGreaterThan(2_000);
      expect(done.closures).toBeGreaterThan(200);
      expect(done.withdraw).toBeGreaterThan(300);
      expect(read).toBeGreaterThan(30_000);
    },
    120_000,
  );
});

describe("what a note may rest on", () => {
  it("is not the old sentence of a value that left, for a note or a replacement", () => {
    const book = new History();
    const old = book.say("O teto do projeto é R$ 35 mil e o prazo é sexta-feira");
    const first = "O teto do projeto é R$ 35 mil";
    book.note(first, {}, old);
    // Two facts of one sentence that is in force are two notes.
    book.note("O prazo é sexta", { quote: "o prazo é sexta-feira" }, old);
    book.note("Teto inteiro", { quote: old.text }, old);
    book.withdraw(3);
    book.replace(1, "O teto do projeto agora é R$ 40 mil");
    const again = planNote({ text: "Teto: 35", quote: first }, book.context(old));
    expect(again).toMatchObject({ reason: "duplicate_source", note: { id: 1 } });
    // The words of n3, withdrawn, hold those of the deadline as well: they are still n2's own.
    const deadline = { noteId: 2, text: "O prazo é na sexta", quote: "o prazo é sexta-feira" };
    expect(reasonOf(planReplace(deadline, book.context(old)))).toBe("ok");
    // With the rest of the sentence, the ceiling that left would come along.
    for (const quote of [old.text, "é R$ 35 mil e o prazo é sexta-feira"]) {
      expect(planReplace({ ...deadline, quote }, book.context(old))).toMatchObject({
        reason: "duplicate_source",
        note: { id: 1 },
      });
    }
    // Said again, in a message of its own, it is hers to say.
    book.replace(4, first);
    expect(book.force(NOW)).toEqual(["O prazo é sexta", first]);
  });

  describe("is not another mention of a value that left", () => {
    const T35 = "o teto do projeto é R$ 35 mil";
    const reason = (book: History, source: MemoryEvent, quote = T35, more = {}) =>
      planNote({ text: "Teto de volta", quote, ...more }, book.context(source));
    const gone = { reason: "duplicate_source", argument: "quote", note: { id: 1 } };

    it("said before it was replaced; said again after that, it is hers", () => {
      const book = new History();
      const first = book.say(`só para você saber, ${T35}`);
      book.note(
        "Teto 35",
        { quote: `lembre que ${T35}.` },
        book.say(`Lembrete: lembre que ${T35}.`),
      );
      const again = book.say(`como falei, ${T35}, então cuidado`);
      book.replace(1, "o teto do projeto agora é R$ 40 mil");
      for (const source of [first, again]) {
        expect(reason(book, source)).toMatchObject(gone);
        expect(reason(book, source, T35, { kind: "fact" })).toMatchObject(gone);
        // Not even as a replacement of the new value.
        expect(book.tryReplace(2, "Teto 35", { quote: T35 }, source).ok).toBe(false);
      }
      // Whatever its case, and with the note's words inside it.
      const loud = book.say("O teto do projeto é R$ 35 mil", { id: first.id - 50, at: NOW });
      expect(reason(book, loud, loud.text)).toMatchObject(gone);
      const after = book.say(`mudei de ideia: ${T35}`);
      expect(reasonOf(reason(book, after))).toBe("ok");
      book.replace(2, "Teto 35 de novo", { quote: T35 }, after);
      expect(book.force(NOW)).toEqual(["Teto 35 de novo"]);
      // Its own sentence can word it better, though n1 said the same.
      expect(book.tryReplace(3, "Teto: R$ 35 mil", { quote: T35 }, after).ok).toBe(true);
      // Corrected again, what came between the two corrections is old as well.
      book.replace(3, "agora são R$ 45 mil de teto");
      expect(reasonOf(reason(book, after))).toBe("duplicate_source");
    });

    it("said before it was withdrawn, closed by the agent, or expired", () => {
      const withdrawn = new History();
      const first = withdrawn.say(`${T35}, viu`);
      withdrawn.note("Teto", { quote: T35 }, withdrawn.say(T35));
      withdrawn.withdraw(1);
      expect(reason(withdrawn, first)).toMatchObject(gone);
      expect(reasonOf(reason(withdrawn, withdrawn.say(T35)))).toBe("ok");

      const promise = "vou mandar o relatório da obra";
      const done = new History();
      const before = done.say(`${promise}, tá`);
      done.note(
        "Relatório",
        { kind: "commitment", due: "2026-12-30", quote: promise },
        done.say(promise),
      );
      const late = done.say(`${promise} mesmo`);
      done.now += HOUR;
      // Without words, the closing itself: here an entry the record no longer has.
      done.apply(planDone({ noteId: 1, callEventId: 9_999 }, done.context(before)));
      for (const source of [before, late]) {
        expect(reason(done, source, promise)).toMatchObject(gone);
      }
      done.now += HOUR;
      expect(reasonOf(reason(done, done.say(promise), promise))).toBe("ok");

      const expired = new History();
      expired.note("Teto", { quote: T35, until: "2026-12-24" }, expired.say(T35));
      const repeatedThen = expired.say(`${T35}, lembra`);
      expired.now = local(12, 25);
      expect(reason(expired, repeatedThen)).toMatchObject(gone);
      expect(reasonOf(reason(expired, expired.say(T35)))).toBe("ok");
    });

    it("goes by the order of recording on a clock that was put right", () => {
      const book = new History();
      book.now += 3 * DAY;
      const ahead = book.say(`${T35}, viu`);
      book.note("Teto", { quote: T35 }, book.say(T35));
      book.now = NOW;
      book.replace(1, "o teto do projeto agora é R$ 40 mil");
      expect(reason(book, ahead)).toMatchObject(gone);
      expect(reasonOf(reason(book, book.say(T35)))).toBe("ok");
    });

    it("not the sentence that corrected it, which names it", () => {
      const book = new History();
      book.note("Teto", { quote: T35 }, book.say(T35));
      const change = book.say(`não é verdade que ${T35}, é R$ 40 mil`);
      book.replace(1, "Teto 40", { quote: change.text }, change);
      expect(reason(book, change)).toMatchObject(gone);
    });

    it("nor the sentence that withdrew it", () => {
      const book = new History();
      book.note("Teto", { quote: T35 }, book.say(T35));
      const off = book.say(`esquece que ${T35}, não vale mais`);
      book.apply(planWithdraw({ noteId: 1, quote: off.text }, book.context(off)));
      expect(reason(book, off)).toMatchObject(gone);
    });

    it("said before the scheduled change that took its place", () => {
      const book = new History();
      const T38 = "o teto do projeto por ora é R$ 38 mil";
      const early = book.say(`acho que ${T38}`);
      book.note("Teto", { quote: T35 }, book.say(T35));
      book.replace(1, "em janeiro o teto vai a R$ 40 mil", { from: "2027-01-01" });
      book.replace(1, "Teto 38", { quote: T38 }, book.say(T38));
      book.now = local(1, 5, 0, 0, 2027);
      expect(reason(book, early, T38)).toMatchObject({ ...gone, note: { id: 3 } });
    });

    describe("said before the day of the change that took its place, once that day has come", () => {
      const T40 = "em janeiro o teto do projeto vai a R$ 40 mil";
      const until = `certo, até lá ${T35}, sem exceção`;
      const january = { from: "2027-01-01" };
      const start = local(1, 1, 0, 0, 2027);
      function scheduled() {
        const book = new History();
        book.note("Teto 35", { quote: T35 }, book.say(T35));
        book.replace(1, T40, january);
        book.now += HOUR;
        return { book, repeated: book.say(until) };
      }

      it("for a note, a replacement and the consolidator", () => {
        const { book, repeated } = scheduled();
        book.now = local(1, 5, 12, 0, 2027);
        expect(reason(book, repeated)).toMatchObject(gone);
        expect(book.tryReplace(2, "Teto 35", { quote: T35 }, repeated)).toMatchObject(gone);
        const work = {
          consolidator: { sent: new Set([repeated.id]) },
          key: "work:r1:0",
        };
        const proposal = { text: "Teto de volta", quote: T35, sourceId: repeated.id };
        for (const outcome of [
          planNote(proposal, book.context(repeated, work)),
          planReplace({ ...proposal, noteId: 2 }, book.context(repeated, work)),
        ]) {
          expect(outcome).toMatchObject({ reason: "duplicate_source", note: { id: 1 } });
        }
        expect(book.force(book.now)).toEqual([T40]);
      });

      it("to the instant; said from then on, it is hers", () => {
        const { book } = scheduled();
        book.now = start - 1;
        const eve = book.say(`${T35}, ainda`);
        expect(reasonOf(planNote({ text: "Teto", quote: T35 }, book.context(eve)))).toBe("ok");
        book.now = start;
        expect(reason(book, eve)).toMatchObject(gone);
        const after = book.say(`mudei de ideia, ${T35}`);
        expect(reasonOf(reason(book, after))).toBe("ok");
        book.replace(2, "Teto 35 de novo", { quote: T35 }, after);
        expect(book.force(start)).toEqual(["Teto 35 de novo"]);
      });

      it("of a value given meanwhile, and of the second of two changes", () => {
        const { book } = scheduled();
        const T38 = "por enquanto o teto do projeto é R$ 38 mil";
        book.replace(1, "Teto 38", { quote: T38 }, book.say(T38));
        const again = book.say(`isso, ${T38}, pode seguir`);
        const february = "em fevereiro o teto do projeto vai a R$ 45 mil";
        book.replace(3, february, { from: "2027-02-01" });
        const between = book.say(`lembrando que ${T40}`);
        book.now = local(1, 5, 0, 0, 2027);
        expect(reason(book, again, T38)).toMatchObject({ ...gone, note: { id: 3 } });
        book.now = local(2, 5, 0, 0, 2027);
        expect(reason(book, between, T40)).toMatchObject({ ...gone, note: { id: 2 } });
        expect(book.force(book.now)).toEqual([february]);
      });

      it("also when the change was noted only after its day", () => {
        const book = new History();
        book.note("Teto 35", { quote: T35 }, book.say(T35));
        const change = book.say(T40);
        const repeated = book.say(until);
        book.now = local(1, 5, 0, 0, 2027);
        book.replace(1, T40, january, change);
        expect(reason(book, repeated)).toMatchObject(gone);
      });

      it("not when the change was cancelled before its day: nothing ended", () => {
        const { book, repeated } = scheduled();
        book.withdraw(2, "Esquece a mudança de janeiro, fica como está");
        book.now = local(1, 5, 0, 0, 2027);
        expect(book.force(book.now)).toEqual(["Teto 35"]);
        expect(reasonOf(reason(book, repeated))).toBe("ok");
      });

      it("nor when the old value was then withdrawn too, and she gave it again", () => {
        const { book, repeated } = scheduled();
        book.withdraw(2, "Esquece a mudança de janeiro, fica como está");
        book.withdraw(1);
        book.now += HOUR;
        const again = book.say(`voltei atrás, ${T35}`);
        book.now = local(1, 5, 0, 0, 2027);
        expect(book.force(book.now)).toEqual([]);
        // What she said before she withdrew it is still old.
        expect(reason(book, repeated)).toMatchObject(gone);
        // A change that never began has no day for words to come before.
        expect(reasonOf(reason(book, again))).toBe("ok");
      });

      describe("but a second change, announced before that day, can be noted after it", () => {
        const back = `em março volta: ${T35}`;
        const march = { from: "2027-03-01" };
        const inMarch = local(3, 1, 0, 0, 2027);
        const consolidated = (book: History, source: MemoryEvent, more: Partial<NoteRequest>) => {
          const work = { consolidator: { sent: new Set([source.id]) }, key: "work:r1:0" };
          const request = { text: "Teto de volta", quote: back, sourceId: source.id, ...more };
          return [
            planNote(request, book.context(source, work)),
            planReplace({ noteId: 2, ...request }, book.context(source, work)),
          ];
        };

        it("on the three roads, and the value in between holds until it starts", () => {
          const { book } = scheduled();
          const said = book.say(back);
          book.now = local(1, 5, 0, 0, 2027);
          expect(reasonOf(reason(book, said, back, march))).toBe("ok");
          expect(consolidated(book, said, march).map(reasonOf)).toEqual(["ok", "ok"]);
          book.replace(2, "Teto 35 de novo", { quote: back, ...march }, said);
          expect(book.force(book.now)).toEqual([T40]);
          expect(book.force(inMarch - 1)).toEqual([T40]);
          expect(book.force(inMarch)).toEqual(["Teto 35 de novo"]);
        });

        it("only while it is still to start: from its own day it would be current at once", () => {
          const { book } = scheduled();
          const said = book.say(back);
          const tried = (more: Partial<NoteRequest>) => [
            reason(book, said, back, more),
            book.tryReplace(2, "Teto 35", { quote: back, ...more }, said),
            ...consolidated(book, said, more),
          ];
          const refused = Array.from({ length: 4 }, () => "duplicate_source");
          book.now = local(1, 5, 0, 0, 2027);
          expect(tried({}).map(reasonOf)).toEqual(refused);
          expect(tried({ from: "2027-01-05" }).map(reasonOf)).toEqual(refused);
          book.now = inMarch - 1;
          expect(tried(march).map(reasonOf)).toEqual(["ok", "ok", "ok", "ok"]);
          for (const late of [inMarch, inMarch + DAY]) {
            book.now = late;
            expect(tried(march).map(reasonOf)).toEqual(refused);
          }
        });

        it("also when one message announced both, but not as the value of today", () => {
          const book = new History();
          book.note("Teto 35", { quote: T35 }, book.say(T35));
          const again = `Em março volta a valer que ${T35}`;
          const both = book.say(`${T40}. ${again}`);
          book.replace(1, T40, january, both);
          book.now = local(1, 5, 0, 0, 2027);
          for (const more of [{}, { from: "2027-01-05" }]) {
            expect(reason(book, both, again, more)).toMatchObject(gone);
            expect(book.tryReplace(2, "Teto 35", { quote: again, ...more }, both)).toMatchObject(
              gone,
            );
          }
          expect(reasonOf(reason(book, both, again, march))).toBe("ok");
          book.replace(2, "Teto 35 de novo", { quote: again, ...march }, both);
          expect(book.force(book.now)).toEqual([T40]);
          expect(book.force(inMarch - 1)).toEqual([T40]);
          expect(book.force(inMarch)).toEqual(["Teto 35 de novo"]);
          // Once a later word took its place, the same message does not give it again.
          book.replace(3, "não, em março o teto do projeto vai a R$ 45 mil", march);
          expect(reasonOf(reason(book, both, again, march))).toBe("duplicate_source");
        });

        it("also when the first value ended by its own dates", () => {
          const book = new History();
          book.note("Teto 35", { quote: T35, until: "2026-12-31" }, book.say(T35));
          book.now = local(12, 28);
          const said = book.say(back);
          book.now = local(1, 5, 0, 0, 2027);
          for (const more of [{}, { from: "2027-01-05" }]) {
            expect(reason(book, said, back, more)).toMatchObject(gone);
          }
          expect(reasonOf(consolidated(book, said, march)[0])).toBe("ok");
          book.note("Teto 35 de novo", { quote: back, ...march }, said);
          expect(book.force(inMarch - 1)).toEqual([]);
          expect(book.force(inMarch)).toEqual(["Teto 35 de novo"]);
        });

        it("not once she cancelled it, in whatever earlier entry it stands", () => {
          const { book } = scheduled();
          const said = book.say(back);
          const repeated = book.say(`repito, ${back}`);
          book.now = local(1, 5, 0, 0, 2027);
          book.replace(2, "Teto 35 de novo", { quote: back, ...march }, said);
          book.withdraw(3, "Esquece março, não volta mais");
          for (const source of [said, repeated]) {
            const outcomes = [
              reason(book, source, back, march),
              book.tryReplace(2, "Teto 35", { quote: back, ...march }, source),
              ...consolidated(book, source, march),
            ];
            expect(outcomes.map(reasonOf)).toEqual(outcomes.map(() => "duplicate_source"));
            expect(outcomes[0]).toMatchObject({ note: { id: 3 } });
          }
          expect(book.force(inMarch)).toEqual([T40]);
          // Announced again after that, it is hers.
          expect(reasonOf(reason(book, book.say(back), back, march))).toBe("ok");
        });

        it("not when she said it before the change in between was announced", () => {
          const book = new History();
          book.note("Teto 35", { quote: T35 }, book.say(T35));
          const said = book.say(back);
          book.replace(1, T40, january);
          book.now = local(1, 5, 0, 0, 2027);
          expect(reason(book, said, back, march)).toMatchObject(gone);
          expect(reasonOf(book.tryReplace(2, "Teto 35", { quote: back, ...march }, said))).not.toBe(
            "ok",
          );
        });
      });
    });

    it("quoted at more length than the note was, or at less", () => {
      const book = new History();
      const long = book.say(`olha só, ${T35} e não se fala mais nisso`);
      book.note("Teto", { quote: T35 }, book.say(T35));
      book.note(
        "Prazo",
        { quote: "o prazo final da obra é sexta-feira" },
        book.say("Lembrete: o prazo final da obra é sexta-feira"),
      );
      const short = book.say("o prazo final da obra", { id: long.id - 30 });
      book.withdraw(1);
      book.withdraw(2);
      expect(reason(book, long, long.text)).toMatchObject(gone);
      expect(reason(book, short, short.text)).toMatchObject({ ...gone, note: { id: 2 } });
    });

    it("but not the words that gave the value again: they are no correction of it", () => {
      const book = new History();
      book.note("Teto", { quote: T35 }, book.say(T35));
      const again = book.say(`confirmado: ${T35}, e ponto final`);
      book.replace(1, "Teto: 35", { quote: T35 }, again);
      // The same sentence, with more of it, to word the note better.
      const quote = `confirmado: ${T35}`;
      expect(reasonOf(book.tryReplace(2, "Teto confirmado", { quote }, again))).toBe("ok");
    });

    it("an agreement is judged by what it agreed to", () => {
      const book = new History();
      const offer = (text: string) => book.say(text, { kind: "answer", actor: "agent" });
      const agree = (text: string, asked: MemoryEvent, yes: MemoryEvent) =>
        planNote(
          { text, quote: "sim", refersToId: asked.id, refersToQuote: asked.text },
          book.context(yes, { evidence: { source: yes, refersTo: asked } }),
        );
      const ceiling = offer("Posso fixar o teto em R$ 35 mil?");
      const first = book.say("sim");
      const deadline = offer("Posso fixar o prazo na sexta-feira?");
      const second = book.say("sim");
      const again = offer("Posso fixar o teto em R$ 35 mil?");
      const third = book.say("sim");
      book.apply(agree("Teto 35", ceiling, first));
      book.replace(1, "o teto do projeto agora é R$ 40 mil");
      expect(reasonOf(agree("Prazo na sexta", deadline, second))).toBe("ok");
      expect(agree("Teto 35", again, third)).toMatchObject(gone);
    });
  });

  it("is the same text again only with the same kind and dates", () => {
    const book = new History();
    const rent = (due: string, more: Partial<NoteRequest> = {}) => {
      const said = book.say(`lembra do aluguel que vence em ${due}`);
      return planNote(
        { text: "Pagar o aluguel", quote: said.text, kind: "commitment", due, ...more },
        book.context(said),
      );
    };
    book.apply(rent("2027-01-05"));
    expect(rent("2027-01-05")).toMatchObject({ reason: "duplicate_text", note: { id: 1 } });
    expect(reasonOf(rent("2027-02-05"))).toBe("ok");
    expect(reasonOf(rent("2027-01-05", { until: "2027-01-31" }))).toBe("ok");
    expect(reasonOf(rent("2027-01-05", { from: "2027-01-02" }))).toBe("ok");
    expect(reasonOf(rent("", { kind: "decision", due: null }))).toBe("ok");
  });

  it.each(["expired", "done"])("is not the old sentence of a note that is %s", (how) => {
    const book = new History();
    const text = "Vou mandar o relatório da obra";
    const source = book.say(text);
    if (how === "done") {
      book.note(text, { kind: "commitment", due: "2026-12-24" }, source);
      book.apply(planDone({ noteId: 1, callEventId: 5 }, book.context(source)));
    } else book.note(text, { until: "2026-12-24" }, source);
    book.now += DAY;
    expect(planNote({ text: "Outro", quote: text }, book.context(source))).toMatchObject({
      reason: "duplicate_source",
      note: { id: 1 },
    });
  });

  it("is not needed twice: a note in force already says it", () => {
    const book = new History();
    book.note("O teto é R$ 35 mil.");
    const said = book.say("Lembra: o teto do projeto é R$ 35 mil");
    const text = "o TETO e r$ 35 mil";
    expect(planNote({ text, quote: said.text }, book.context(said))).toMatchObject({
      reason: "duplicate_text",
      note: { id: 1 },
    });
    expect(book.tryReplace(1, text, { quote: said.text }, said).ok).toBe(true);
    book.withdraw(1);
    expect(planNote({ text, quote: said.text }, book.context(said)).ok).toBe(true);
  });

  const BARE = [
    ..."sim|Não.|OK!|pode|pode ser|isso|faça isso|Faca isso|combinado|fechado|perfeito".split("|"),
    ..."de acordo|sim, pode ser|ok 👍|yes|No|do that|go ahead|sounds good|agreed|Yes, do that!".split(
      "|",
    ),
    ..."that's right|don't|não, obrigado".split("|"),
    ..."pode ser então|tá certo então|ok, entendi|uhum|Aham.|vamos nessa|manda bala".split("|"),
    ..."makes sense|sure thing|got it|okay then|concordo com você".split("|"),
  ];
  const SAYING = [
    ..."sim, 40 mil|ok, sexta|Meu nome é Ana|O teto é R$ 35 mil|cancela|esquece|não use vermelho".split(
      "|",
    ),
    ..."sem glúten|yes, 40k|stop|cancel it|40 mil|pode ser azul".split("|"),
    ..."então cancela|entendi, 40 mil|vamos de azul|got it, Friday|okay then, 40k".split("|"),
  ];
  it.each(BARE)("is not the agreement %j alone", (text) => {
    expect(reasonOf(noted(entry(text)))).toBe("bare_agreement");
  });
  it.each(SAYING)("can be the short sentence %j", (text) => {
    expect(reasonOf(noted(entry(text)))).toBe("ok");
  });

  it("is not a bare agreement for a withdrawal either, and never for the consolidator", () => {
    const book = new History();
    book.note("O teto do projeto é R$ 35 mil");
    const offer = book.say("Posso tirar o teto do caderno?", { kind: "answer", actor: "agent" });
    const yes = book.say("ok");
    const withdraw = { noteId: 1, quote: "ok", sourceId: yes.id };
    const reference = { refersToId: offer.id, refersToQuote: offer.text };
    const evidence = { source: yes, refersTo: offer };
    const agent = book.context(yes, { evidence });
    const work = { ...agent, consolidator: { sent: new Set([yes.id]) } };
    expect(reasonOf(planWithdraw(withdraw, agent))).toBe("bare_agreement");
    const plan = planWithdraw({ ...withdraw, ...reference }, agent);
    expect(plan).toMatchObject({
      ok: true,
      writes: [{ sources: [{ role: "statement" }, { role: "refers_to", eventId: offer.id }] }],
    });
    for (const more of [{}, reference]) {
      const request = { ...withdraw, ...more, text: "Teto" };
      for (const outcome of [
        planWithdraw(request, work),
        planReplace(request, work),
        planNote(request, work),
      ]) {
        expect(reasonOf(outcome)).toBe("bare_agreement");
      }
    }
  });

  it("is a whole sentence or line when it is short", () => {
    const passes: Array<[string, string]> = [
      ["O teto é R$ 35 mil", "O teto é R$ 35 mil"],
      ["Oi. O teto é 3.5 mil! Depois falamos", "O teto é 3.5 mil"],
      ["Oi. O teto é 3 mil. Depois falamos", "O teto é 3 mil."],
      ["Lista:\n- sem glúten\n- sem lactose", "sem glúten"],
      ["Lista:\n- sem glúten\n- sem lactose", "- sem glúten"],
      ["(sem glúten)…", "sem glúten"],
      ["não use teto baixo\nteto", "teto"],
    ];
    const pieces: Array<[string, string]> = [
      ["o teto do projeto mudou", "teto"],
      ["Teto: 35 mil", "35 mil"],
      ["Teto: 35 mil", "Teto"],
      ["Lista - sem glúten - sem lactose", "sem glúten"],
      ["Custa 3.5 mil e pronto", "Custa 3.5 mil"],
      ["O teto é 40 mil, não 90 mil.", "não 90 mil"],
    ];
    for (const [text, quote] of passes) {
      expect(reasonOf(noted(entry(text), { quote })), quote).toBe("ok");
    }
    for (const [text, quote] of pieces) {
      const outcome = noted(entry(text), { quote });
      expect(outcome, quote).toMatchObject({ reason: "quote_fragment", argument: "quote" });
    }
    // Saying what it refers to does not make a piece whole.
    const offer = entry("O teto passa a R$ 90 mil?", { id: 1, kind: "answer", actor: "agent" });
    const source = entry("o teto do projeto mudou");
    const request = { text: "Teto 90", quote: "teto", refersToId: 1, refersToQuote: offer.text };
    const evidence = { source, refersTo: offer };
    expect(reasonOf(planNote(request, context({ evidence })))).toBe("quote_fragment");
    // What it refers to must be whole as well.
    const yes = entry("sim");
    const agreed = (refersToQuote: string) =>
      planNote(
        { text: "Teto 90", quote: "sim", refersToId: 1, refersToQuote },
        context({ evidence: { source: yes, refersTo: offer } }),
      );
    expect(agreed("R$ 90 mil")).toMatchObject({
      reason: "quote_fragment",
      argument: "refers_to_quote",
    });
    expect(reasonOf(agreed(offer.text))).toBe("ok");
  });

  it("is whole when short only between ends of sentences: a dot in a name is none", () => {
    const reason = (text: string, quote: string) => reasonOf(noted(entry(text), { quote }));
    expect(reason("Não use Node.js", "js")).toBe("quote_fragment");
    expect(reason("Não abra teto.xls", "xls")).toBe("quote_fragment");
    expect(reason('Anote "teto 35 mil." Valeu', "teto 35 mil")).toBe("quote_fragment");
    expect(reason('Anote. "Teto 35 mil." Valeu', "Teto 35 mil")).toBe("ok");
    expect(reason("予算は四十万。期限は金曜。", "予算は四十万。")).toBe("ok");
  });

  it("is short below 15 letters and digits", () => {
    const reason = (quote: string) => reasonOf(noted(entry(`digo ${quote} hoje`), { quote }));
    expect(reason("abcdefg hijklmn")).toBe("quote_fragment");
    expect(reason("abcdefg hijklmno")).toBe("ok");
  });

  it("is not the person's word for a done with an agreement or a piece of a sentence", () => {
    const book = new History();
    const promise = "Te mando o relatório na sexta";
    book.note(promise, { kind: "commitment", due: "2026-12-26" });
    const by = (text: string, quote = text) => {
      const plan = planDone({ noteId: 1, quote, callEventId: 7 }, book.context(book.say(text)));
      return plan.ok && plan.writes[0].type === "close" ? plan.writes[0].by : reasonOf(plan);
    };
    expect(by("ok")).toBe("agent");
    expect(by("já recebi o orçamento", "já recebi")).toBe("agent");
    expect(by("já recebi")).toBe("person");
  });

  it("does not close a note with the sentence that made it, only with a later part of the message", () => {
    const book = new History();
    const text = "Me lembre de pagar o fornecedor hoje. Esquece, o fornecedor já foi pago";
    const said = book.say(text);
    const promise = "Me lembre de pagar o fornecedor hoje";
    book.note("Pagar", { kind: "commitment", due: "2026-12-24", quote: promise }, said);
    const refused = { reason: "source_older", argument: "quote", note: { id: 1 } };
    for (const quote of [promise, "pagar o fornecedor hoje. Esquece"]) {
      const request = { noteId: 1, quote, callEventId: 7 };
      expect(planWithdraw(request, book.context(said)), quote).toMatchObject(refused);
      expect(planDone(request, book.context(said)), quote).toMatchObject(refused);
    }
    const later = { noteId: 1, quote: "Esquece, o fornecedor já foi pago", callEventId: 7 };
    expect(reasonOf(planWithdraw(later, book.context(said)))).toBe("ok");
    expect(planDone(later, book.context(said))).toMatchObject({ writes: [{ by: "person" }] });
  });

  it("closes for her what only the agent had closed, and never the reverse", () => {
    const book = new History();
    book.note("Me lembre de pagar o fornecedor", { kind: "commitment", due: "2026-12-31" });
    const byAgent = (more = {}) =>
      planDone({ noteId: 1, callEventId: 7, ...more }, context({ notes: book.notes }));
    book.apply(byAgent());
    expect(reasonOf(byAgent())).toBe("no_such_note");
    const page = book.say("O fornecedor foi pago ontem mesmo", fact);
    const pageWords = { noteId: 1, quote: page.text, callEventId: 7 };
    expect(reasonOf(planDone(pageWords, book.context(page)))).toBe("no_such_note");
    book.now += 5 * DAY;
    const plan = book.withdraw(1, "Não precisa mais pagar o fornecedor, cancela");
    expect(plan).toMatchObject({
      targetState: "past",
      writes: [{ how: "withdrawn", by: "person" }],
    });
    expect(book.notes[0].sources.map(({ act }) => act)).toEqual(["create", "close"]);
    const again = book.say("Já paguei o fornecedor ontem");
    const request = { noteId: 1, quote: again.text, callEventId: 7 };
    expect(reasonOf(planDone(request, book.context(again)))).toBe("no_such_note");
    expect(reasonOf(planWithdraw(request, book.context(again)))).toBe("no_such_note");
    // It ended when the agent closed it, and stays so: closed later, one that was still to start
    // would have begun meanwhile, and would have ended the commitment that came back.
    expect(book.notes[0].closure).toMatchObject({ by: "person", at: NOW });
    const rent = new History();
    rent.note("Aluguel dia 8", { kind: "commitment", due: "2027-01-08" });
    const ninth = { from: "2027-01-01", due: "2027-01-09" };
    rent.replace(1, "A partir de janeiro o aluguel é dia 9", ninth);
    rent.now += HOUR;
    rent.apply(
      planDone({ noteId: 2, callEventId: 7 }, context({ notes: rent.notes, now: rent.now })),
    );
    const closedAt = rent.now;
    rent.now = local(1, 5, 0, 0, 2027);
    expect(rent.force(rent.now)).toEqual(["Aluguel dia 8"]);
    rent.withdraw(2, "Cancela aquele do dia 9, o do dia 8 continua valendo");
    expect(rent.notes[1].closure).toMatchObject({ how: "withdrawn", by: "person", at: closedAt });
    expect(rent.force(rent.now)).toEqual(["Aluguel dia 8"]);
    // On a clock set back, hers is the earlier one.
    const back = new History();
    back.note("Me lembre de pagar o fornecedor", { kind: "commitment", due: "2026-12-31" });
    back.now += HOUR;
    back.apply(
      planDone({ noteId: 1, callEventId: 7 }, context({ notes: back.notes, now: back.now })),
    );
    back.now = NOW;
    back.withdraw(1, "Não precisa mais pagar o fornecedor, cancela");
    expect(back.notes[0].closure).toMatchObject({ by: "person", at: NOW });
    // A page's commitment that a page closed is not closed over by another page.
    const other = new History();
    const offer = other.say("Entregar o relatório na sexta-feira", fact);
    other.note(offer.text, { kind: "commitment", due: "2026-12-25" }, offer);
    const off = other.say("A entrega do relatório foi cancelada", fact);
    const drop = { noteId: 1, quote: off.text };
    other.apply(planWithdraw(drop, other.context(off)));
    expect(reasonOf(planWithdraw(drop, other.context(off)))).toBe("no_such_note");
    other.withdraw(1);
    expect(other.notes[0].closure).toMatchObject({ by: "person" });
  });

  it("begins and ends between words, and never inside a number", () => {
    const quote = "o teto é 40";
    for (const text of [
      "o teto é 400 mil",
      "o teto é 40.000",
      "o teto é 40,5 mil",
      "o teto é 40k",
    ]) {
      expect(holdsQuote(entry(text), quote), text).toBe(false);
    }
    for (const text of ["o teto é 40", "o teto é 40, certo", "o teto é 40.", "(o teto é 40)"]) {
      expect(holdsQuote(entry(text), quote), text).toBe(true);
    }
    expect(holdsQuote(entry("custa 1.500 reais"), "500 reais")).toBe(false);
    expect(holdsQuote(entry("custa 1,500 reais"), "500 reais")).toBe(false);
    expect(holdsQuote(entry("o prototeto é 40"), "teto é 40")).toBe(false);
    for (const mark of [" ", "\u00a0", "\u202f", "\u2009", "'", "’"]) {
      expect(holdsQuote(entry(`o teto é 40${mark}000`), quote), mark).toBe(false);
      expect(holdsQuote(entry(`custa 1${mark}500 reais`), "500 reais"), mark).toBe(false);
      expect(holdsQuote(entry(`o teto é 40${mark}000`), `o teto é 40${mark}000`), mark).toBe(true);
    }
    expect(holdsQuote(entry("o teto é 40 000 000"), "o teto é 40 000")).toBe(false);
    expect(holdsQuote(entry("o teto é 40 2027 vem depois"), quote)).toBe(true);
    // Signs at its own ends: letters may follow, the rest of a number may not.
    expect(holdsQuote(entry("予算は四十万。期限は金曜"), "予算は四十万。")).toBe(true);
    expect(holdsQuote(entry("o teto é 40.000"), "o teto é 40.")).toBe(false);
    expect(holdsQuote(entry("o teto é 40'000"), "o teto é 40'")).toBe(false);
    // The first place is inside a number, the second is not.
    expect(holdsQuote(entry("o teto é 400, digo, o teto é 40"), quote)).toBe(true);
  });

  it("is hers after the clock ran ahead for days and was put right", () => {
    const book = new History();
    book.now = NOW + 3 * DAY;
    book.note("O teto do projeto é R$ 35 mil");
    book.now = NOW;
    book.replace(1, "O teto do projeto agora é R$ 40 mil");
    expect(book.force(NOW)).toEqual(["O teto do projeto agora é R$ 40 mil"]);
  });
});

describe("an answer to the agent's question", () => {
  const ask = (...questions: object[]) =>
    entry(JSON.stringify({ questions }), {
      key: "prompt:t1:7:q",
      kind: "tool_call",
      actor: "agent",
      tool: "request_user_input",
    });
  const reply = (text: string) => entry(text, { key: "prompt:t1:7:a" });
  const holds = (question: MemoryEvent | null, answer: MemoryEvent, quote: string) =>
    holdsQuote(answer, quote, question ? [question] : []);

  it("gives the person's words in the answers alone, not in the headers", () => {
    const question = ask({ header: "Teto de R$ 90 mil" }, { header: "Prazo\nfinal" });
    const answer = reply("Teto de R$ 90 mil: só 35 mil\nPrazo\nfinal: sexta-feira que vem");
    for (const hers of ["só 35 mil", "sexta-feira que vem"]) {
      expect(holds(question, answer, hers), hers).toBe(true);
    }
    for (const not of [
      "Teto de R$ 90 mil",
      "Teto de R$ 90 mil: só 35 mil",
      "Prazo",
      "final",
      "final: sexta-feira que vem",
      "só 35 mil Prazo final: sexta-feira que vem",
    ]) {
      expect(holds(question, answer, not), not).toBe(false);
    }
    // An option she picked is hers, and is a whole line although it is short.
    const picked = noted(
      answer,
      { quote: "só 35 mil" },
      {
        evidence: { source: answer, refersTo: null, questions: [question] },
      },
    );
    expect(reasonOf(picked)).toBe("ok");
  });

  it("leaves out whatever could be a header, when one begins as another", () => {
    const question = ask({ header: "A" }, { header: "A: x\nC" }, { header: "C: teto 90" });
    const answer = reply("A: x\nC: teto 90: não");
    expect(holds(question, answer, "teto 90")).toBe(false);
    expect(holds(question, answer, "não")).toBe(true);
  });

  it("leaves out the longer of two headers that begin alike", () => {
    const question = ask({ header: "Teto" }, { header: "Teto: 90 mil" });
    const answer = reply("Teto: 90 mil: agora não");
    expect(holds(question, answer, "90 mil")).toBe(false);
    expect(holds(question, answer, "agora não")).toBe(true);
  });

  it("is to a question that can be quoted as it was written, each part on its own", () => {
    const question = ask(
      {
        header: "Cor",
        question: 'Usar "azul"?\nSempre?',
        options: [{ label: "Sim", description: "Em tudo" }],
      },
      { header: "Prazo", question: "Sexta?" },
    );
    for (const quote of [
      'Usar "azul"? Sempre?',
      'Usar "azul"?',
      "Sempre?",
      "Cor",
      "Sexta?",
      "Sim",
      "Em tudo",
    ]) {
      expect(reasonOf(noted(question, { quote, kind: "fact" })), quote).toBe("ok");
    }
    for (const quote of ["question", '"header":"Cor"', "Cor Usar", "Prazo Sexta?"]) {
      expect(holdsQuote(question, quote), quote).toBe(false);
    }
    expect(reasonOf(noted(question, { quote: "azul", kind: "fact" }))).toBe("quote_fragment");
    const answer = reply("Cor: Sim\nPrazo: Sim");
    const agreed = (refersToQuote: string) =>
      noted(
        answer,
        { quote: "Sim", refersToId: question.id, refersToQuote },
        { evidence: { source: answer, refersTo: question, questions: [question] } },
      );
    expect(reasonOf(agreed("Sexta?"))).toBe("ok");
    expect(agreed("azul")).toMatchObject({
      reason: "quote_fragment",
      argument: "refers_to_quote",
    });
    // An entry that is no list of questions is read as it stands.
    expect(holdsQuote(entry("{ Usar azul", { key: "prompt:t1:7:q" }), "Usar azul")).toBe(true);
  });

  it("is hers whole when there was one question", () => {
    expect(holds(ask({ header: "Teto" }), reply("Prazo: sexta"), "Prazo: sexta")).toBe(true);
  });

  it("is not found when the question's own entry is missing or cannot be read", () => {
    const answer = reply("Teto: 35 mil reais\nPrazo: sexta");
    const broken = entry("{", { key: "prompt:t1:7:q" });
    const another = entry(ask({ header: "Teto" }).text, { key: "prompt:t1:8:q" });
    for (const question of [null, broken, another]) {
      expect(holds(question, answer, "35 mil reais")).toBe(false);
    }
  });

  it("never gives the placeholder of a secret answer", () => {
    const secret = { header: "Senha", isSecret: true };
    expect(holds(ask(secret), reply("[secret]"), "[secret]")).toBe(false);
    const both = ask(secret, { header: "Região" });
    const answer = reply("Senha: [secret]\nRegião: sul do país");
    expect(holds(both, answer, "secret")).toBe(false);
    expect(holds(both, answer, "sul do país")).toBe(true);
  });
});

describe("the last place of a quotation", () => {
  it("is where it last begins in the entry's own words, by the notebook's boundaries", () => {
    const text = "Teto 40.  Não, teto 45. Digo, teto 40 mesmo, não 400";
    const place = (quote: string, source = entry(text)) => lastPlaceOf(source, quote);
    expect(place("teto 45")).toBeLessThan(place("teto 40"));
    expect(place("Teto 40")).toBe(0);
    expect(place("“teto   45”")).toBe(place("teto 45"));
    // Not in 400, nor in what Bastion wrote after her words.
    expect(place("40")).toBe(place("teto 40") + "teto ".length);
    expect(place("40", entry("Teto 40\n[attached: 40 a 40.csv]"))).toBe(5);
    expect([place("teto 50"), place(""), place(7 as never)]).toEqual([-1, -1, -1]);
  });

  it("orders the answers of one entry, and needs their question", () => {
    const text = JSON.stringify({ questions: [{ header: "Teto" }, { header: "Prazo" }] });
    const question = { key: "prompt:t1:7:q", text };
    const answer = entry("Teto: 40 mil\nPrazo: sexta", { key: "prompt:t1:7:a" });
    const place = (quote: string) => lastPlaceOf(answer, quote, [question]);
    expect(place("40 mil")).toBeGreaterThan(-1);
    expect(place("sexta")).toBeGreaterThan(place("40 mil"));
    expect(place("Prazo")).toBe(-1);
    expect(lastPlaceOf(answer, "sexta")).toBe(-1);
  });
});

/** These run inside a write, in the app's main process. The limits leave room for a busy machine. */
describe("the rules do not hold the app", () => {
  const Q = "o teto do projeto é R$ 35 mil";
  function took(work: () => void): number {
    const from = performance.now();
    work();
    return performance.now() - from;
  }

  it("on many past notes of one sentence", () => {
    const pastNotes = (count: number, fields: (id: number) => Partial<NoteCreation>) => {
      const said = Array.from({ length: count }, () => entry(Q));
      const writes = said.map(({ id }, index) =>
        created({
          text: `Teto ${index}`,
          sources: [{ role: "statement", eventId: id, quote: Q }],
          ...fields(index + 1),
        }),
      );
      return book(writes, said);
    };
    const chain = pastNotes(1_000, (id) => ({ replaces: id > 1 ? [id - 1] : [] }));
    const now = NOW + DAY;
    const withdrawn = pastNotes(1_000, (id) => ({
      validUntil: new Date(NOW + id * DAY).toISOString().slice(0, 10),
    })).map((note) => {
      const { how, by } = { how: "withdrawn", by: "person" } as const;
      return { ...note, closure: { how, by, at: NOW, turnId: null, runId: null } };
    });
    const source = entry(Q, { at: now });
    const plan = (notes: MemoryNote[], noteId: number | null) => {
      const request = { text: "Teto 35", quote: Q };
      const at = context({ notes, evidence: { source, refersTo: null }, now });
      return noteId === null ? planNote(request, at) : planReplace({ ...request, noteId }, at);
    };
    expect(took(() => expect(reasonOf(plan(chain, 1_000))).toBe("ok"))).toBeLessThan(500);
    expect(took(() => expect(reasonOf(plan(withdrawn, null))).toBe("ok"))).toBeLessThan(500);
  });

  it("on a long entry that holds the quotation everywhere", () => {
    const letter = entry("a".repeat(1_000_000));
    const words = entry("palavra e outra ".repeat(62_500));
    const [first, third] = ["palavra e outra palavra e", "outra palavra e outra palavra"];
    const indexOf = vi.spyOn(String.prototype, "indexOf");
    try {
      const time = took(() => {
        for (let length = 400; length < 408; length += 1) {
          expect(reasonOf(noted(letter, { quote: "a".repeat(length) }))).toBe("quote_not_found");
          expect(lastPlaceOf(letter, "a".repeat(length))).toBe(-1);
        }
      });
      expect(time).toBeLessThan(500);
      expect(lastPlaceOf(words, first)).toBe(16 * 62_498);
      expect(lastPlaceOf(words, third)).toBe(16 * 62_497 + 10);
      // The stretch is read once, not from each of the places again.
      expect(indexOf.mock.calls.length).toBeLessThan(1_000);
    } finally {
      indexOf.mockRestore();
    }
  });

  it("and finds in a text that repeats itself what a search of each place finds", () => {
    let seed = 20_261_224;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return Math.floor((seed / 2_147_483_647) * below);
    };
    const pick = (signs: readonly string[], count: number) =>
      Array.from({ length: count }, () => signs[random(signs.length)]).join("");
    const naive = (quote: string, words: string) => {
      const inWord = /[\p{L}\p{N}\p{M}]/u;
      const cuts = (left: string, right: string) =>
        /\p{Nd}$/u.test(left)
          ? /^(?:[.,]\p{Nd}|[ '’]\p{Nd}{3}(?!\p{Nd}))/u.test(right)
          : (/\p{Nd}[.,]$/u.test(left) && /^\p{Nd}/u.test(right)) ||
            (/\p{Nd}[ '’]$/u.test(left) && /^\p{Nd}{3}(?!\p{Nd})/u.test(right));
      const signs = [...quote];
      for (let at = words.lastIndexOf(quote); at !== -1; at = words.lastIndexOf(quote, at - 1)) {
        const [before, after] = [words.slice(0, at), words.slice(at + quote.length)];
        const touches =
          (inWord.test(signs[0]) && inWord.test([...before.slice(-2)].at(-1) ?? "")) ||
          (inWord.test(signs.at(-1) ?? "") && inWord.test([...after.slice(0, 2)][0] ?? ""));
        const inside =
          cuts(before, words.slice(at)) || cuts(words.slice(0, at + quote.length), after);
        if (!touches && !inside) return at;
        if (at === 0) break;
      }
      return -1;
    };
    let found = 0;
    for (let round = 0; round < 6_000; round += 1) {
      const signs = [
        ["a", "b", " "],
        ["4", "0", " ", ".", "'"],
        ["😀", "a", " ", "𝟒", "é"],
      ][random(3)];
      const unit = pick(signs, 1 + random(6));
      const stretch = () => unit.repeat(1 + random(12)) + pick(signs, random(4));
      const text = normalizeQuote(stretch() + stretch());
      const quote = normalizeQuote(unit.repeat(1 + random(4)).slice(0, 1 + random(16)));
      if (quote.includes("\uFFFD") || normalizeQuote(quote) !== quote) continue;
      const place = lastPlaceOf(entry(text), quote);
      expect(place, JSON.stringify([text, quote])).toBe(quote ? naive(quote, text) : -1);
      if (place > 20) found += 1;
    }
    expect(found).toBeGreaterThan(300);
    // One long enough to be read by blocks, broken off and taken up again.
    const long = `${"40 a ".repeat(5_000)}40.000 ${"40 a ".repeat(5_000)}40`;
    expect(lastPlaceOf(entry(long), "40 a 40")).toBe(long.length - 7);
    expect(lastPlaceOf(entry(`${long}0`), "40 a 40")).toBe(long.length - 12);
  }, 60_000);
});

describe("a request with a value of the wrong type", () => {
  const source = entry("O limite de compras é R$ 35 mil");
  const wrong = (request: object) => noted(source, request as Partial<NoteRequest>);

  it("is refused by the argument at fault, never thrown and never ignored", () => {
    for (const [request, reason, argument] of [
      [{ text: 35 }, "text_empty", "text"],
      [{ text: null }, "text_empty", "text"],
      [{ quote: 35 }, "quote_empty", "quote"],
      [{ kind: {} }, "kind_invalid", "kind"],
      [{ from: 20270101 }, "date_invalid", "from"],
      [{ until: {} }, "date_invalid", "until"],
      [{ due: true }, "date_invalid", "due"],
      [{ sourceId: "7" }, "source_missing", "source_id"],
      [{ refersToId: "7" }, "refers_to_not_found", "refers_to_id"],
      [{ refersToQuote: 7 }, "refers_to_not_found", "refers_to_quote"],
    ] as const) {
      expect(wrong(request), JSON.stringify(request)).toMatchObject({ reason, argument });
    }
    const at = context({ evidence: { source, refersTo: null } });
    const noteId = {} as never;
    for (const outcome of [
      planReplace({ noteId, text: "x", quote: source.text }, at),
      planWithdraw({ noteId, quote: source.text }, at),
      planDone({ noteId, callEventId: 1 }, at),
    ]) {
      expect(outcome).toMatchObject({ reason: "no_such_note", argument: "note" });
    }
    const promise = created({ kind: "commitment", due: "2026-12-30" });
    const withPromise = { ...at, notes: book([promise]) };
    expect(reasonOf(planWithdraw({ noteId: 1, quote: 5 as never }, withPromise))).toBe(
      "quote_empty",
    );
    expect(reasonOf(planDone({ noteId: 1, quote: 5 as never, callEventId: 1 }, withPromise))).toBe(
      "quote_empty",
    );
  });
});

describe("a quotation", () => {
  const source = entry("O teto  agora\né R$ 40 mil,\u00a0combinado com a Conceição.");

  it("tolerates white space, composition and one pair of quotation marks, and nothing else", () => {
    for (const quote of [
      "O teto agora é R$ 40 mil",
      "  teto\tagora é\n R$ 40   mil ",
      "“O teto agora é R$ 40 mil”",
      '"combinado com a Conceição."',
      "Conceição".normalize("NFD"),
    ]) {
      expect(holdsQuote(source, quote), quote).toBe(true);
    }
    for (const quote of [
      "o teto agora é R$ 40 mil",
      "O teto agora e R$ 40 mil",
      "O teto agora é R$ 45 mil",
      "Conceiçao",
      "Conceic",
      "““O teto agora é R$ 40 mil””",
      "",
    ]) {
      expect(holdsQuote(source, quote), quote).toBe(false);
    }
    // Decomposed in the record as well.
    expect(holdsQuote(entry("a reunião".normalize("NFD")), "reunião")).toBe(true);
    // An accent that has no composed letter is still an accent.
    expect(holdsQuote(entry("valor x\u0304 e x"), "valor x")).toBe(false);
    expect(normalizeQuote('"a" e "b"')).toBe('a" e "b');
    expect(holdsQuote(entry('disse "a" e "b" ontem'), '"a" e "b"')).toBe(true);
  });

  it("compares a NUL and half a surrogate pair as the record stores them", () => {
    const stored = entry("valor \uFFFD fim \uFFFD.");
    expect(holdsQuote(stored, "valor \u0000 fim \ud83d.")).toBe(true);
    expect(normalizeQuote("a\ud800\u0000b")).toBe("a\uFFFD\uFFFDb");
    expect(holdsQuote(entry("tudo 👍 certo"), "tudo 👍 certo")).toBe(true);
  });

  it("is refused when it has no letter or digit, or more than 500 characters", () => {
    expect(reasonOf(noted(entry("?! ...")))).toBe("quote_empty");
    expect(reasonOf(noted(entry("é".repeat(500))))).toBe("ok");
    expect(reasonOf(noted(entry(`${"👍".repeat(499)}a`)))).not.toBe("quote_too_long");
    expect(reasonOf(noted(entry("é".repeat(501))))).toBe("quote_too_long");
  });

  it("is the person's only in a message of hers", () => {
    const text = "O limite de compras é R$ 35 mil";
    expect(basisOf(entry(text))).toBe("person");
    // A prompt's answer is recorded as a message by the person.
    const chosen = entry(text, { key: "prompt:t1:1:a" });
    const questions = [{ key: "prompt:t1:1:q", text: '{"questions":[{"header":"Limite"}]}' }];
    const evidence = { source: chosen, refersTo: null, questions };
    expect(writeOf(noted(chosen, {}, { evidence })).basis).toBe("person");
    for (const fields of [
      { actor: "other_agent" },
      { actor: "routine" },
      { actor: "research" },
      { kind: "answer", actor: "agent" },
      { kind: "tool_call", actor: "agent" },
      { kind: "tool_result", actor: "tool" },
      { kind: "tool_result", actor: "person" },
    ] as Partial<MemoryEvent>[]) {
      const other = entry(text, fields);
      expect(noted(other)).toMatchObject({ ok: false, reason: "not_person", source: other });
      expect(writeOf(noted(other, { kind: "fact" })).basis).toBe("other");
      expect(writeOf(noted(other, { kind: "commitment", due: "2026-12-30" })).basis).toBe("other");
    }
  });

  it("never comes from a lookup, a notebook call or a marker, even by its id", () => {
    for (const visibility of ["trace", "timeline"] as const) {
      const hidden = entry("O limite de compras é R$ 35 mil", { visibility });
      expect(reasonOf(noted(hidden, { kind: "fact", sourceId: hidden.id }))).toBe(
        "quote_not_found",
      );
    }
  });

  it("does not take the names of attached files for the person's words", () => {
    const sent = entry("Segue a planilha\n[attached: teto é 90 mil reais.csv]", {
      meta: { attachments: ["teto é 90 mil reais.csv"] },
    });
    expect(holdsQuote(sent, "Segue a planilha")).toBe(true);
    expect(holdsQuote(sent, "teto é 90 mil reais")).toBe(false);
    expect(holdsQuote(sent, "planilha [attached: teto")).toBe(false);
    expect(holdsQuote(entry("[attached: teto é 90 mil.csv]"), "teto é 90 mil")).toBe(false);
    // The same words anywhere else in a message are hers.
    expect(holdsQuote(entry("Veja [attached: x] no texto\nfim"), "[attached: x]")).toBe(true);
  });

  it("is checked against the entry named, not another", () => {
    const right = entry("O limite de compras é R$ 35 mil");
    expect(reasonOf(noted(right, { sourceId: right.id }))).toBe("ok");
    expect(reasonOf(noted(right, { sourceId: right.id + 1 }))).toBe("quote_not_found");
  });
});

describe("a short agreement", () => {
  const offer = entry("Proponho fechar com a Acme por R$ 40 mil", {
    kind: "answer",
    actor: "agent",
  });
  const yes = entry("sim, pode");
  const agreed = (request: Partial<NoteRequest>, source = yes, refersTo = offer) =>
    planNote(
      { text: "Fechar com a Acme", quote: source.text, ...request },
      context({ evidence: { source, refersTo } }),
    );

  it("needs what it agreed to, said before it, and keeps both", () => {
    const refersToQuote = "fechar com a Acme por R$ 40 mil";
    expect(reasonOf(agreed({}))).toBe("bare_agreement");
    expect(reasonOf(agreed({ refersToId: offer.id }))).toBe("bare_agreement");
    expect(writeOf(agreed({ refersToId: offer.id, refersToQuote }))).toMatchObject({
      basis: "person",
      sources: [
        { role: "statement", eventId: yes.id, quote: "sim, pode" },
        { role: "refers_to", eventId: offer.id, quote: refersToQuote },
      ],
    });
    expect(reasonOf(agreed({ refersToId: offer.id, refersToQuote: "por R$ 45 mil" }))).toBe(
      "refers_to_not_found",
    );
    const after = entry(offer.text);
    expect(reasonOf(agreed({ refersToId: after.id, refersToQuote }, yes, after))).toBe(
      "refers_to_not_before",
    );
    expect(reasonOf(agreed({ refersToId: yes.id, refersToQuote: "sim, pode" }, yes, yes))).toBe(
      "refers_to_not_before",
    );
    const trace = entry(offer.text, { id: 5, visibility: "trace" });
    expect(reasonOf(agreed({ refersToId: 5, refersToQuote }, yes, trace))).toBe(
      "refers_to_not_found",
    );
  });

  it("goes by words, not by length, and asks nothing of a longer quotation or another's words", () => {
    expect(reasonOf(noted(entry("a b c d e f g 1 2 3 4 5 6 7")))).toBe("ok");
    expect(reasonOf(noted(entry("Sim, sim, pode ser, combinado, de acordo!")))).toBe(
      "bare_agreement",
    );
    expect(reasonOf(noted(page("40 mil"), { kind: "fact" }))).toBe("ok");
    const long = entry("Sim, pode fechar com a Acme");
    expect(agreed({ refersToId: offer.id }, long)).toMatchObject({
      reason: "refers_to_incomplete",
      argument: "refers_to_quote",
    });
  });
});

describe("the text and the dates of a note", () => {
  const source = entry("O limite de compras é R$ 35 mil");

  it("keeps the text on one line, from 1 to 300 characters", () => {
    expect(writeOf(noted(source, { text: "  a\n\tb\u0000\u0007 c\ud800 " })).text).toBe(
      "a b c\uFFFD",
    );
    expect(reasonOf(noted(source, { text: " \n " }))).toBe("text_empty");
    expect(reasonOf(noted(source, { text: "👍".repeat(300) }))).toBe("ok");
    expect(reasonOf(noted(source, { text: "a".repeat(301) }))).toBe("text_too_long");
    expect(reasonOf(noted(source, { kind: "rule" as NoteKind }))).toBe("kind_invalid");
  });

  it("takes valid local dates only, and keeps them as given", () => {
    const dated = (request: Partial<NoteRequest>) => noted(source, request);
    expect(writeOf(dated({ from: "2026-12-25 09:30", until: " 2026-12-31 " }))).toMatchObject({
      validFrom: "2026-12-25T09:30",
      validUntil: "2026-12-31",
      due: null,
    });
    for (const date of ["2026-02-30", "amanhã", "24/12/2026", "2026-12-24T25:00"]) {
      expect(dated({ from: date })).toMatchObject({
        reason: "date_invalid",
        argument: "from",
        value: date,
      });
    }
    expect(reasonOf(dated({ from: "2026-12-28", until: "2026-12-27" }))).toBe("until_before_from");
    expect(reasonOf(dated({ from: "2026-12-28", until: "2026-12-28" }))).toBe("ok");
    expect(reasonOf(dated({ until: "2026-12-24" }))).toBe("ok");
    expect(reasonOf(dated({ until: "2026-12-23" }))).toBe("until_past");
    expect(reasonOf(dated({ until: "2026-12-24T11:59" }))).toBe("until_past");
    expect(reasonOf(dated({ until: "2026-12-24T12:00" }))).toBe("ok");
    expect(reasonOf(dated({ due: "2026-12-30" }))).toBe("due_not_allowed");
    expect(reasonOf(dated({ kind: "commitment", due: " " }))).toBe("due_missing");
    expect(reasonOf(dated({ kind: "commitment", due: "2026-12-30" }))).toBe("ok");
  });

  it("stores no start that is today and has begun", () => {
    const from = (value: string, zone = ZONE) =>
      writeOf(noted(source, { from: value }, { zone })).validFrom;
    expect(["2026-12-24", "2026-12-24T09:30", "2026-12-24T12:00"].map((at) => from(at))).toEqual([
      null,
      null,
      null,
    ]);
    expect(["2026-12-23", "2026-12-24T12:01", "2026-12-25"].map((at) => from(at))).toEqual([
      "2026-12-23",
      "2026-12-24T12:01",
      "2026-12-25",
    ]);
    // Already the 25th in Tokyo.
    expect(from("2026-12-25", "Asia/Tokyo")).toBeNull();
    expect(from("2026-12-24", "Asia/Tokyo")).toBe("2026-12-24");
  });

  it("refuses a commitment due before it starts", () => {
    const due = (at: string, from: string) =>
      noted(source, { kind: "commitment", due: at, from: from });
    expect(due("2026-12-25", "2027-01-10")).toMatchObject({
      reason: "due_before_from",
      argument: "due",
    });
    expect(reasonOf(due("2026-12-26T09:00", "2026-12-26T10:00"))).toBe("due_before_from");
    expect(reasonOf(due("2026-12-26", "2026-12-26T10:00"))).toBe("ok");
  });

  it("refuses a text that shows nothing", () => {
    for (const text of ["\u200b\u2060", "\u00ad", "\u3164", "\u2800", "\ufe0f"]) {
      expect(reasonOf(noted(source, { text }))).toBe("text_empty");
    }
    expect(reasonOf(noted(source, { text: "👍\ufe0f" }))).toBe("ok");
  });
});

describe("changing a note", () => {
  const first = entry("O teto do projeto é R$ 35 mil");
  const between = page("O teto do projeto é R$ 90 mil");
  const second = entry("O teto do projeto agora é R$ 40 mil");
  const entries = [first, between, second];
  const hers = created({ sources: [{ role: "statement", eventId: first.id, quote: first.text }] });
  const theirs = created({
    kind: "fact",
    basis: "other",
    sources: [{ role: "statement", eventId: between.id, quote: between.text }],
  });
  const attempt = (
    how: "replace" | "withdraw",
    writes: NoteWrite[],
    source: MemoryEvent,
    more: Partial<NoteContext> = {},
  ) => {
    const surroundings = context({
      notes: book(writes, entries),
      evidence: { source, refersTo: null },
      ...more,
    });
    return how === "replace"
      ? planReplace({ noteId: 1, text: "Novo teto", quote: source.text }, surroundings)
      : planWithdraw({ noteId: 1, quote: source.text }, surroundings);
  };

  it.each(["replace", "withdraw"] as const)(
    "needs the person's words, not older, to %s what she said",
    (how) => {
      expect(reasonOf(attempt(how, [hers], second))).toBe("ok");
      // The sentence it rests on can word it better, and cannot take it out.
      const itself = how === "replace" ? "ok" : "source_older";
      expect(reasonOf(attempt(how, [hers], first))).toBe(itself);
      expect(attempt(how, [hers], between)).toMatchObject({
        reason: "person_words_needed",
        note: { id: 1 },
        source: between,
      });
      const older = entry("O teto do projeto era outro valor", {
        at: first.at - 1,
        origin: "import",
      });
      expect(reasonOf(attempt(how, [hers], older))).toBe("older_source");
      // The same instant: the id decides.
      const same = entry("O teto do projeto era outro valor", {
        at: first.at,
        id: first.id - 1,
        origin: "import",
      });
      expect(reasonOf(attempt(how, [hers], same))).toBe("older_source");
      // What rests on something else accepts any source.
      expect(reasonOf(attempt(how, [theirs], between))).toBe(itself);
      expect(reasonOf(attempt(how, [theirs], first))).toBe("ok");
    },
  );

  it("keeps the kind of the note it replaces when none is given", () => {
    expect(writeOf(attempt("replace", [theirs], second)).kind).toBe("fact");
    expect(writeOf(attempt("replace", [hers], second))).toMatchObject({
      kind: "decision",
      replaces: [1],
    });
  });

  it("changes only a note in force or starting later", () => {
    const past = [hers, closed(1, NOW - 1)];
    expect(attempt("withdraw", past, second)).toMatchObject({
      reason: "no_such_note",
      note: { id: 1 },
    });
    expect(reasonOf(attempt("replace", [hers, created({ replaces: [1] })], second))).toBe(
      "no_such_note",
    );
    expect(reasonOf(attempt("replace", [], second))).toBe("no_such_note");
    const later = { ...hers, validFrom: "2027-01-01" };
    expect(attempt("withdraw", [later], second)).toMatchObject({ ok: true, targetState: "later" });
  });

  it("takes a short cancellation, and a short value that is all she said", () => {
    expect(reasonOf(attempt("withdraw", [hers], entry("cancela")))).toBe("ok");
    expect(reasonOf(attempt("replace", [hers], entry("40 mil")))).toBe("ok");
    expect(reasonOf(attempt("replace", [hers], entry("pode ser")))).toBe("bare_agreement");
  });

  it("marks only a commitment as done, by the person only on her own words", () => {
    const promise = { ...hers, kind: "commitment" as const, due: "2026-12-30" };
    const done = (writes: NoteWrite[], source: MemoryEvent | null, quote?: string) =>
      planDone(
        { noteId: 1, quote, callEventId: 77 },
        context({ notes: book(writes, entries), evidence: { source, refersTo: null } }),
      );
    const closing = (by: string, eventId: number, quote: string) => ({
      ok: true,
      writes: [{ type: "close", how: "done", by, sources: [{ eventId, quote }] }],
    });
    expect(reasonOf(done([hers], second, second.text))).toBe("not_a_commitment");
    expect(done([promise], second, second.text)).toMatchObject(
      closing("person", second.id, second.text),
    );
    expect(done([promise], null)).toMatchObject(closing("agent", 77, ""));
    // Another's words, words not in the record and words older than the promise prove nothing.
    expect(done([promise], between, between.text)).toMatchObject(closing("agent", 77, ""));
    expect(done([promise], second, "já foi feito")).toMatchObject(closing("agent", 77, ""));
    const older = entry("Isto já está feito, pode fechar", { at: first.at - 1, origin: "import" });
    expect(done([promise], older, older.text)).toMatchObject(closing("agent", 77, ""));
  });

  it("finds the note of a call made twice instead of refusing it", () => {
    const again = attempt("replace", [hers, created({ key: "tool:t1:c1", replaces: [1] })], second);
    expect(again).toMatchObject({ ok: true, writes: [], existing: { id: 2 } });
  });
});

describe("the consolidator's stricter rules", () => {
  const said = entry("O teto do projeto é R$ 35 mil e o prazo é sexta");
  const later = entry("O teto do projeto agora é R$ 40 mil");
  const result = page("O teto do projeto é R$ 90 mil");
  const entries = [said, later, result];
  const strict = (source: MemoryEvent, planned: NoteWrite[] = []) => ({
    evidence: { source, refersTo: null },
    key: "work:r1:0",
    runId: "r1",
    consolidator: { sent: new Set(entries.map(({ id }) => id)), planned },
  });
  const ceiling = created({
    text: "O teto é R$ 35 mil.",
    sources: [{ role: "statement", eventId: said.id, quote: "O teto do projeto é R$ 35 mil" }],
  });
  const add = (source: MemoryEvent, request: Partial<NoteRequest>, writes: NoteWrite[] = []) =>
    planNote(
      { text: "Outra nota", quote: source.text, sourceId: source.id, ...request },
      context({ ...strict(source), notes: book(writes, entries) }),
    );

  it("needs a source among the entries sent", () => {
    expect(writeOf(add(said, {}))).toMatchObject({ origin: "consolidator", runId: "r1" });
    expect(reasonOf(add(said, { sourceId: null }))).toBe("source_missing");
    const unsent = entry("O limite de compras é R$ 35 mil");
    expect(reasonOf(add(unsent, {}))).toBe("source_not_sent");
  });

  it("replaces and withdraws on the person's strictly later words only", () => {
    const theirs = { ...ceiling, kind: "fact" as const, basis: "other" as const };
    for (const note of [ceiling, theirs]) {
      for (const [source, reason] of [
        [later, "ok"],
        [said, "older_source"],
        [result, "person_words_needed"],
      ] as const) {
        const surroundings = context({ ...strict(source), notes: book([note], entries) });
        const request = { noteId: 1, quote: source.text, sourceId: source.id };
        expect(reasonOf(planWithdraw(request, surroundings))).toBe(reason);
        expect(reasonOf(planReplace({ ...request, text: "Novo" }, surroundings))).toBe(reason);
      }
    }
  });

  it("adds nothing a note in force says, or that any note drew from the same words", () => {
    expect(reasonOf(add(later, { text: "o TETO e r$ 35 mil" }, [ceiling]))).toBe("duplicate_text");
    // Past notes still hold their words, so a withdrawn value does not return; their text does not.
    const past = [ceiling, closed(1, NOW - 1)];
    expect(reasonOf(add(later, { text: "O teto é R$ 35 mil." }, past))).toBe("ok");
    expect(reasonOf(add(said, { quote: "projeto é R$ 35 mil e o prazo" }, past))).toBe(
      "duplicate_source",
    );
    expect(reasonOf(add(said, { quote: "R$ 35 mil e o prazo é sexta" }, past))).toBe(
      "duplicate_source",
    );
    expect(reasonOf(add(said, { quote: "e o prazo é sexta", kind: "fact" }, past))).toBe(
      // Not the same words, but only a piece of the sentence.
      "quote_fragment",
    );
    // Nor in another entry, said before it left.
    const other = entry("como falei, O teto do projeto é R$ 35 mil", { id: said.id - 60 });
    entries.push(other);
    const same = { quote: "O teto do projeto é R$ 35 mil" };
    const renewed = created({
      replaces: [1],
      sources: [{ role: "statement", eventId: later.id, quote: later.text }],
    });
    expect(add(other, same, [ceiling, renewed])).toMatchObject({
      reason: "duplicate_source",
      note: { id: 1 },
    });
    // An earlier operation of the same answer ends it as well.
    const planning = context({ ...strict(other, [renewed]), notes: book([ceiling], entries) });
    expect(reasonOf(planNote({ text: "Outro teto", ...same, sourceId: other.id }, planning))).toBe(
      "duplicate_source",
    );
    const after = entry("mudei: O teto do projeto é R$ 35 mil");
    entries.push(after);
    expect(reasonOf(add(after, same, [ceiling, renewed]))).toBe("ok");
    const two = entry("O prazo do edital é sexta. O teto do edital é R$ 35 mil");
    entries.push(two);
    const deadline = created({
      sources: [{ role: "statement", eventId: two.id, quote: "O prazo do edital é sexta." }],
    });
    expect(reasonOf(add(two, { quote: "O teto do edital é R$ 35 mil" }, [deadline]))).toBe("ok");
  });

  it("does not contradict an earlier operation of the same answer", () => {
    const planned = [writeOf(add(said, { text: "Prazo na sexta" }))];
    const next = (request: Partial<NoteRequest>, source = later) =>
      planNote(
        { text: "Outra", quote: source.text, sourceId: source.id, ...request },
        context(strict(source, planned)),
      );
    expect(reasonOf(next({ text: "prazo na SEXTA!" }))).toBe("duplicate_text");
    expect(reasonOf(next({}, said))).toBe("duplicate_source");
    expect(reasonOf(next({}))).toBe("ok");
    const taken = context({
      ...strict(later, [created({ replaces: [1] })]),
      notes: book([ceiling], entries),
    });
    expect(
      reasonOf(planWithdraw({ noteId: 1, quote: later.text, sourceId: later.id }, taken)),
    ).toBe("note_taken");
  });

  it("counts what an earlier operation of the same answer does to the other values", () => {
    const book = new History();
    book.note("O teto do projeto é R$ 35 mil");
    book.replace(1, "Em janeiro o teto vai a R$ 40 mil", { from: "2027-01-01" });
    book.replace(1, "O teto do projeto agora é R$ 38 mil");
    const at = (text: string, planned: NoteWrite[]) => {
      const source = book.say(text);
      const sent = new Set(book.entries.map(({ id }) => id));
      const request = { text, quote: text, sourceId: source.id };
      return { request, context: book.context(source, { consolidator: { sent, planned } }) };
    };
    const first = at("Pensando bem, os R$ 40 mil valem desde já", []);
    const plan = planReplace({ ...first.request, noteId: 2 }, first.context);
    const { writes } = plan.ok ? plan : { writes: [] };
    expect(writes.map(({ type }) => type)).toEqual(["create", "close"]);
    // n2 was closed and n3, its rival, gives way: neither can be changed again.
    for (const noteId of [2, 3]) {
      const next = at(`Tira também o valor ${noteId} do caderno`, writes);
      expect(reasonOf(planWithdraw({ ...next.request, noteId }, next.context))).toBe("note_taken");
    }
  });
});

describe("the search for a quotation", () => {
  /** A record of these entries, oldest first, read `size` at a time. */
  function reader(entries: MemoryEvent[], size = 3): NoteEvidenceReader & { pages: number } {
    return {
      pages: 0,
      async eventsByIds(ids) {
        return ids.flatMap((id) => entries.filter((found) => found.id === id));
      },
      async eventId(key) {
        return entries.find((found) => found.key === key)?.id ?? null;
      },
      async recentEvents(query = {}) {
        this.pages += 1;
        const matching = entries
          .filter(
            (found) =>
              (!query.before || found.at < query.before.at) &&
              (!query.kinds || query.kinds.includes(found.kind)) &&
              (!query.actors || query.actors.includes(found.actor)) &&
              (!query.visibility || query.visibility.includes(found.visibility)),
          )
          .reverse();
        const events = matching
          .slice(0, Math.min(size, query.limit ?? size))
          .map(({ text, ...head }) => ({ ...head, head: text, tail: "" }));
        const last = events.at(-1);
        return { events, next: last && matching.length > events.length ? last : null };
      },
    };
  }

  it("prefers the person's newest words, and looks at others' for a fact only", async () => {
    const text = "O limite de compras é R$ 35 mil";
    const hers = [entry(text), entry(text)];
    const others = [page(text), page(`${text}!`)];
    const record = [...hers, ...others];
    const find = (quote: string, kind: NoteKind, entries = record) =>
      gatherEvidence(reader(entries), { quote, kind }).then(({ source }) => source?.id ?? null);
    expect(await find(text, "fact")).toBe(hers[1].id);
    expect(await find(text, "decision", others)).toBeNull();
    expect(await find(text, "commitment", others)).toBeNull();
    expect(await find(text, "fact", others)).toBe(others[1].id);
    expect(await find(`${text}.`, "fact")).toBeNull();
    expect(await find("...", "fact")).toBeNull();
  });

  it("goes past an entry that holds only a piece, and takes it when no other holds the quotation", async () => {
    const whole = entry("Teto 40 mil");
    const piece = entry("Por que Teto 40 mil não aparece?");
    const newer = entry("E o Teto 40 mil, hein?");
    const site = page("Teto 40 mil");
    const find = (entries: MemoryEvent[], quote = "Teto 40 mil", kind: NoteKind = "decision") =>
      gatherEvidence(reader(entries, 1), { quote, kind }).then(({ source }) => source?.id);
    expect(await find([whole, piece, newer])).toBe(whole.id);
    expect(await find([piece, newer])).toBe(newer.id);
    expect(await find([piece, site], undefined, "fact")).toBe(site.id);
    // The newest agreement is the one meant, alone in its sentence or not.
    const [yes, manda] = [entry("sim"), entry("sim, manda")];
    expect(await find([yes, manda], "sim")).toBe(manda.id);
  });

  it("stops after 400 entries, or when told to", async () => {
    const old = entry("Uma frase antiga que ninguém repete");
    const entries = [old, ...Array.from({ length: 400 }, (_, index) => entry(`mensagem ${index}`))];
    const request = { quote: old.text, kind: "decision" as const };
    expect((await gatherEvidence(reader(entries, 50), request)).source).toBeNull();
    expect((await gatherEvidence(reader(entries.slice(0, 400), 50), request)).source).toEqual(old);
    const read = reader(entries, 50);
    let asked = 0;
    await gatherEvidence(read, request, () => ++asked > 2);
    expect(read.pages).toBe(2);
  });

  it("reads only the entries named", async () => {
    const [offer, yes] = [entry("Fechar com a Acme"), entry("sim")];
    const read = reader([offer, yes]);
    const request = { quote: "sim", kind: "decision" as const, sourceId: yes.id };
    expect(await gatherEvidence(read, { ...request, refersToId: offer.id })).toEqual({
      source: yes,
      refersTo: offer,
    });
    expect(await gatherEvidence(read, { ...request, sourceId: 9_999 })).toEqual({
      source: null,
      refersTo: null,
    });
    expect(read.pages).toBe(0);
  });

  it("reads the question an answer is to, for the search and for an entry named", async () => {
    const question = entry('{"questions":[{"header":"Teto"},{"header":"Prazo"}]}', {
      key: "prompt:t1:9:q",
      kind: "tool_call",
      actor: "agent",
    });
    const answer = entry("Teto: 35 mil reais\nPrazo: sexta", { key: "prompt:t1:9:a" });
    const read = reader([question, answer]);
    const request = { quote: "35 mil reais", kind: "decision" as const };
    const evidence = { source: answer, refersTo: null, questions: [question] };
    expect(await gatherEvidence(read, request)).toEqual(evidence);
    expect(await gatherEvidence(read, { ...request, sourceId: answer.id })).toEqual(evidence);
    expect((await gatherEvidence(read, { ...request, quote: "Teto" })).source).toBeNull();
    const orphan = await gatherEvidence(reader([answer]), { ...request, sourceId: answer.id });
    expect(reasonOf(planNote({ text: "x", ...request }, context({ evidence: orphan })))).toBe(
      "quote_not_found",
    );
  });

  it("prepares a long entry once for the search and the check", async () => {
    const long = entry(`${"palavra ".repeat(5_000)}\nO teto é 35 mil`);
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      const request = { quote: "O teto é 35 mil", kind: "decision" as const };
      for (const sourceId of [null, long.id]) {
        const fresh = { ...long };
        normalize.mockClear();
        const evidence = await gatherEvidence(reader([fresh]), { ...request, sourceId });
        expect(reasonOf(planNote({ text: "Teto", ...request }, context({ evidence })))).toBe("ok");
        const whole = normalize.mock.contexts.filter((text) => String(text).length > 10_000);
        expect(whole).toHaveLength(1);
      }
    } finally {
      normalize.mockRestore();
    }
  });

  it("refuses to search for what is not a text or an id", async () => {
    const read = reader([entry("35")]);
    const nothing = { source: null, refersTo: null };
    expect(await gatherEvidence(read, { quote: 35 as never, kind: "decision" })).toEqual(nothing);
    const request = { quote: "35", sourceId: "7" as never, kind: "decision" as const };
    expect(await gatherEvidence(read, request)).toEqual(nothing);
    expect(read.pages).toBe(0);
  });
});

it("reads the id of a note as the agent writes it", () => {
  expect(["n3", "3", "N3", " #3 ", 3].map(parseNoteId)).toEqual([3, 3, 3, 3, 3]);
  expect(["", "n", "n3x", "-3", 0, 1.5, null, "n99999999999999999999"].map(parseNoteId)).toEqual(
    Array(8).fill(null),
  );
});
