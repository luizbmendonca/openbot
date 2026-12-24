import { describe, expect, it } from "vitest";
import type { MemoryEvent } from "./events";
import {
  basisOf,
  gatherEvidence,
  holdsQuote,
  type MemoryNote,
  NOTE_KINDS,
  type NoteClosing,
  type NoteContext,
  type NoteCreation,
  type NoteEvidenceReader,
  type NoteKind,
  type NoteOutcome,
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
  const notes: MemoryNote[] = [];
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
    const withdrawn = book([created(), created({ replaces: [1] }), closed(2, NOW + HOUR)]);
    expect(inForce(withdrawn, NOW)).toEqual([2]);
    expect(inForce(withdrawn, NOW + HOUR)).toEqual([]);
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
    const said = entry("O teto agora é R$ 45 mil");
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
      for (let step = 0; step < 12; step += 1) {
        const now = start + random(22 * 24) * HOUR;
        const expected = notes.filter((note) => {
          const from = note.validFrom === null ? null : dayStart(note.validFrom);
          if (from !== null && from > now) return false;
          if (note.kind !== "commitment" && note.validUntil) {
            if (dayStart(note.validUntil) + DAY <= now) return false;
          }
          if (note.closure && note.closure.at <= now) return false;
          for (const other of notes) {
            if (!other.replaces.includes(note.id)) continue;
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
          if (past) expect((status as NoteStatus & { at: number }).at).toBeLessThanOrEqual(now);
        }
      }
    }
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
    expect(writeOf(noted(entry(text, { key: "prompt:t1:1:a" }))).basis).toBe("person");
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

  it("counts letters and digits, and asks nothing of a longer quotation or another's words", () => {
    expect(reasonOf(noted(entry("a b c d e f g 1 2 3 4 5 6 7")))).toBe("bare_agreement");
    expect(reasonOf(noted(entry("a b c d e f g 1 2 3 4 5 6 7 8")))).toBe("ok");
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
    expect(writeOf(dated({ from: "2026-12-24 09:30", until: " 2026-12-31 " }))).toMatchObject({
      validFrom: "2026-12-24T09:30",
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
      expect(reasonOf(attempt(how, [hers], first))).toBe("ok");
      expect(attempt(how, [hers], between)).toMatchObject({
        reason: "person_words_needed",
        note: { id: 1 },
        source: between,
      });
      const older = entry("O teto do projeto era outro valor", { at: first.at - 1 });
      expect(reasonOf(attempt(how, [hers], older))).toBe("older_source");
      // The same instant: the id decides.
      const same = entry("O teto do projeto era outro valor", { at: first.at, id: first.id - 1 });
      expect(reasonOf(attempt(how, [hers], same))).toBe("older_source");
      // What rests on something else accepts any source.
      expect(reasonOf(attempt(how, [theirs], between))).toBe("ok");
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

  it("takes a short cancellation, for which a withdrawal has no other argument", () => {
    expect(reasonOf(attempt("withdraw", [hers], entry("cancela")))).toBe("ok");
    expect(reasonOf(attempt("replace", [hers], entry("40 mil")))).toBe("bare_agreement");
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
    const older = entry("Isto já está feito, pode fechar", { at: first.at - 1 });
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
      // Not the same words, but too few to stand alone.
      "bare_agreement",
    );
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

  it("compares no notes when the agent itself writes", () => {
    const outcome = planNote(
      { text: "O teto é R$ 35 mil.", quote: said.text },
      context({ notes: book([ceiling], entries), evidence: { source: said, refersTo: null } }),
    );
    expect(reasonOf(outcome)).toBe("ok");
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
});

it("reads the id of a note as the agent writes it", () => {
  expect(["n3", "3", "N3", " #3 ", 3].map(parseNoteId)).toEqual([3, 3, 3, 3, 3]);
  expect(["", "n", "n3x", "-3", 0, 1.5, null, "n99999999999999999999"].map(parseNoteId)).toEqual(
    Array(8).fill(null),
  );
});
