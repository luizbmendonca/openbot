import { parseMemoryDate } from "./clock";
import {
  MEMORY_ACTORS,
  type MemoryActor,
  type MemoryEvent,
  type MemoryEventHead,
  type MemoryPosition,
} from "./events";
import type { MemoryRecentQuery, Registro } from "./registro";

/**
 * The rules of an agent's notebook: which notes are in force at an instant, whether a quotation is
 * in the record and whose words it is, and what may be noted, replaced, withdrawn or marked done.
 * Pure code: no storage and no SQL; the time and the time zone are always passed in.
 */

export const NOTE_KINDS = ["decision", "fact", "commitment"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/** Whose words a note rests on: the person's, or anything else's. */
export const NOTE_BASES = ["person", "other"] as const;
export type NoteBasis = (typeof NOTE_BASES)[number];

/** Who wrote a note: the agent, when asked, or the work done outside the conversation. */
export const NOTE_ORIGINS = ["agent", "consolidator"] as const;
export type NoteOrigin = (typeof NOTE_ORIGINS)[number];

export const NOTE_CLOSINGS = ["withdrawn", "done"] as const;
export type NoteClosing = (typeof NOTE_CLOSINGS)[number];

export const NOTE_CLOSERS = ["person", "agent"] as const;
export type NoteCloser = (typeof NOTE_CLOSERS)[number];

/** What a source is to the write it belongs to: its statement, or what a short "yes" agreed to. */
export const NOTE_SOURCE_ROLES = ["statement", "refers_to"] as const;
export type NoteSourceRole = (typeof NOTE_SOURCE_ROLES)[number];

/** Characters of a note's text, and of a quotation, counted as Unicode code points. */
export const NOTE_TEXT_CHARS = 300;
export const NOTE_QUOTE_CHARS = 500;
/** A person's quotation with fewer letters and digits than this says nothing on its own. */
export const NOTE_AGREEMENT_CHARS = 15;
/** Without an entry id, a quotation is looked for in this many entries of the person, or others. */
export const NOTE_ENTRIES_SOUGHT = 400;

// --- What is stored ------------------------------------------------------------------------------

/** An entry of the record and the exact words taken from it. */
export interface NoteSourceInput {
  role: NoteSourceRole;
  eventId: number;
  quote: string;
}

export interface NoteSource extends NoteSourceInput {
  /** `create`: what the note rests on. `close`: what withdrew it or marked it done. */
  act: "create" | "close";
  /** The entry, without its text or its length. Null when the record no longer has it. */
  entry: Omit<MemoryEventHead, "length"> | null;
}

export interface NoteClosure {
  how: NoteClosing;
  by: NoteCloser;
  at: number;
  turnId: string | null;
  runId: string | null;
}

/** A note as it was written, with all that happened to it since. Its own fields never change. */
export interface MemoryNote {
  /** Shown as `n<id>`. */
  id: number;
  key: string;
  kind: NoteKind;
  text: string;
  basis: NoteBasis;
  origin: NoteOrigin;
  /** Local dates as given, `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`: read in the zone of the moment. */
  validFrom: string | null;
  validUntil: string | null;
  due: string | null;
  knownAt: number;
  turnId: string | null;
  runId: string | null;
  sources: NoteSource[];
  /** The ids of the notes this one replaces, in increasing order. */
  replaces: number[];
  closure: NoteClosure | null;
}

export interface NoteCreation {
  type: "create";
  /** Identity: a note with this key already there is left as it is, and nothing is written. */
  key: string;
  kind: NoteKind;
  text: string;
  basis: NoteBasis;
  origin: NoteOrigin;
  validFrom: string | null;
  validUntil: string | null;
  due: string | null;
  knownAt: number;
  turnId: string | null;
  runId: string | null;
  sources: NoteSourceInput[];
  replaces: number[];
}

export interface NoteClosureWrite extends NoteClosure {
  type: "close";
  noteId: number;
  sources: NoteSourceInput[];
}

export type NoteWrite = NoteCreation | NoteClosureWrite;

/** `tool:<turnId>:<callId>`: a note written by a tool call. */
export function toolNoteKey(turnId: string, callId: string): string {
  return `tool:${turnId}:${callId}`;
}

/** `work:<runId>:<index>`: a note proposed by a run of the consolidator. */
export function workNoteKey(runId: string, index: number): string {
  return `work:${runId}:${index}`;
}

/** The id in `n3`, `3`, `"3"` or `#3`; null for anything else. */
export function parseNoteId(value: unknown): number | null {
  if (typeof value === "string") {
    const digits = /^(?:n|#)?(\d+)$/i.exec(value.trim());
    if (!digits) return null;
    return parseNoteId(Number(digits[1]));
  }
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

// --- In force ------------------------------------------------------------------------------------

/**
 * `in_force`; `later`: starts after this instant; the others are past. A note stops being in force
 * once: when several things ended it, the state is the one that came first.
 */
export type NoteState = "in_force" | "later" | "replaced" | "withdrawn" | "done" | "expired";

export interface NoteStatus {
  state: NoteState;
  /**
   * When a past note stopped being in force. For an expired one, the first instant after its last
   * day or minute. Null for a note that is not past.
   */
  at: number | null;
  /** The note that took its place, when the state is `replaced`. */
  replacedBy: number | null;
}

/**
 * The status of every note at `now`, by id, over all the notes of a record.
 *
 * A note is in force when it has started, has not expired, is not closed and is not replaced by a
 * note that has ever started. So a replacement with a future start leaves the present value in
 * force until then, one cancelled before its start never took effect, and one that started and
 * later expired or was withdrawn does not bring the old value back. A commitment does not expire.
 *
 * `now` is the present: a note is not left out for having been written after it.
 */
export function noteStatuses(
  notes: readonly MemoryNote[],
  now: number,
  zone: string,
): Map<number, NoteStatus> {
  // Many notes name the same days, and reading a date asks Intl for the zone's offsets.
  const instants = new Map<string, number | null>();
  const instantOf = (date: string, bound: "from" | "to"): number | null => {
    const key = `${bound} ${date}`;
    let instant = instants.get(key);
    if (instant === undefined) {
      instant = parseMemoryDate(date, zone, bound);
      instants.set(key, instant);
    }
    return instant;
  };
  /** Null for a note without a start: it has always been started. */
  const startOf = (note: MemoryNote) =>
    note.validFrom === null ? null : instantOf(note.validFrom, "from");

  const replaced = new Map<number, { at: number; by: number }>();
  for (const note of notes) {
    if (!note.replaces.length) continue;
    const start = startOf(note);
    if (start !== null) {
      if (start > now) continue;
      // Cancelled before it started: it never took the place of anything.
      if (note.closure && note.closure.at < start) continue;
    }
    const at = start === null ? note.knownAt : Math.max(start, note.knownAt);
    for (const id of note.replaces) {
      const earlier = replaced.get(id);
      if (!earlier || at < earlier.at) replaced.set(id, { at, by: note.id });
    }
  }

  const statuses = new Map<number, NoteStatus>();
  for (const note of notes) {
    let status: NoteStatus | null = null;
    const ended = (state: NoteState, at: number, replacedBy: number | null = null) => {
      if (status === null || at < (status.at ?? 0)) status = { state, at, replacedBy };
    };
    const replacement = replaced.get(note.id);
    if (replacement) ended("replaced", replacement.at, replacement.by);
    if (note.closure && note.closure.at <= now) ended(note.closure.how, note.closure.at);
    if (note.kind !== "commitment" && note.validUntil !== null) {
      const end = instantOf(note.validUntil, "to");
      if (end !== null && end <= now) ended("expired", end);
    }
    const start = startOf(note);
    statuses.set(
      note.id,
      status ?? {
        state: start !== null && start > now ? "later" : "in_force",
        at: null,
        replacedBy: null,
      },
    );
  }
  return statuses;
}

/** The notes in force at `now`, in the order given. */
export function notesInForce(
  notes: readonly MemoryNote[],
  now: number,
  zone: string,
): MemoryNote[] {
  const statuses = noteStatuses(notes, now, zone);
  return notes.filter((note) => statuses.get(note.id)?.state === "in_force");
}

// --- Quotations ----------------------------------------------------------------------------------

const LETTERS_AND_DIGITS = /[\p{L}\p{N}]/gu;
const QUOTATION_MARKS: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  "`": "`",
  "“": "”",
  "‘": "’",
  "«": "»",
  "„": "“",
};
/** The line Bastion ends a message with when files came with it: see messageText(). */
const ATTACHED_LINE = "[attached: ";

/** A text as a stored text reads back: see storable() in registro.ts. */
function asStored(text: string): string {
  return text.replace(/\0|\p{Cs}/gu, "\uFFFD");
}

/** Composed letters, and every run of white space as one space: what two texts are compared by. */
function comparable(text: string): string {
  return asStored(text).normalize("NFC").replace(/\s+/g, " ").trim();
}

/** A quotation as it is compared and stored: without one pair of quotation marks around it. */
export function normalizeQuote(quote: string): string {
  const line = comparable(quote);
  const closing = QUOTATION_MARKS[line[0] ?? ""];
  if (line.length < 2 || closing === undefined || !line.endsWith(closing)) return line;
  return line.slice(1, -1).trim();
}

function lettersIn(text: string): number {
  return text.match(LETTERS_AND_DIGITS)?.length ?? 0;
}

function characters(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/** An entry's words, comparable: the names of attached files are Bastion's, not its author's. */
function wordsOf(entry: Pick<MemoryEvent, "kind" | "text">): string {
  let { text } = entry;
  if (entry.kind === "message") {
    const line = text.lastIndexOf("\n") + 1;
    if (text.startsWith(ATTACHED_LINE, line) && text.endsWith("]")) {
      text = text.slice(0, Math.max(0, line - 1));
    }
  }
  return comparable(text);
}

/** Where a normalized quotation begins in comparable words. */
function placesOf(quote: string, words: string, most = Number.POSITIVE_INFINITY): number[] {
  const places: number[] = [];
  if (!quote) return places;
  for (
    let at = words.indexOf(quote);
    at !== -1 && places.length < most;
    at = words.indexOf(quote, at + 1)
  ) {
    // An accent that has no composed letter follows it: cut there, the last letter is another.
    if (!/^\p{M}/u.test(words.slice(at + quote.length, at + quote.length + 2))) places.push(at);
  }
  return places;
}

/**
 * Whether an entry can be a source at all: not a lookup, a notebook call or a marker, which repeat
 * what others said or are Bastion's.
 */
export function canBeSource(entry: Pick<MemoryEvent, "visibility">): boolean {
  return entry.visibility === "search";
}

/** Whether the exact quotation is in this entry, and the entry can be a source. */
export function holdsQuote(
  entry: Pick<MemoryEvent, "kind" | "text" | "visibility">,
  quote: string,
): boolean {
  return canBeSource(entry) && placesOf(normalizeQuote(quote), wordsOf(entry), 1).length > 0;
}

/** Whose words an entry holds. Only a message by the person holds hers. */
export function basisOf(entry: Pick<MemoryEvent, "kind" | "actor">): NoteBasis {
  return entry.kind === "message" && entry.actor === "person" ? "person" : "other";
}

/** The record's order: by time, then by id. */
export function comparePositions(left: MemoryPosition, right: MemoryPosition): number {
  return left.at - right.at || left.id - right.id;
}

// --- Finding the entries a quotation comes from --------------------------------------------------

export interface NoteEvidence {
  /** The entry the quotation comes from, with its full text. Null when there is none. */
  source: MemoryEvent | null;
  /** The entry it refers to. */
  refersTo: MemoryEvent | null;
}

export interface NoteEvidenceRequest {
  quote: string;
  /** With an id only that entry is read; without one the newest entry with the quotation wins. */
  sourceId?: number | null;
  refersToId?: number | null;
  /** The kind the note has or will have: a `fact` may rest on an entry that is not the person's. */
  kind: NoteKind;
}

/** What is asked of a record here; a Registro provides it. */
export type NoteEvidenceReader = Pick<Registro, "eventsByIds" | "recentEvents">;

const OTHER_ACTORS: readonly MemoryActor[] = MEMORY_ACTORS.filter((actor) => actor !== "person");

/**
 * Reads the entries a request rests on, for the check to look at. The search without an id reads a
 * bounded page of the record at a time and lets other work run between pages; `stopped` ends it.
 * Rejects as the record's own reads do.
 */
export async function gatherEvidence(
  reader: NoteEvidenceReader,
  request: NoteEvidenceRequest,
  stopped: () => boolean = () => false,
): Promise<NoteEvidence> {
  const quote = normalizeQuote(request.quote);
  if (quoteProblem(quote)) return { source: null, refersTo: null };
  const { sourceId, refersToId } = request;
  const ids = [sourceId, refersToId].filter((id): id is number => typeof id === "number");
  const named = ids.length ? await reader.eventsByIds(ids) : [];
  const byId = (id: number | null | undefined) => named.find((entry) => entry.id === id) ?? null;
  const refersTo = byId(refersToId);
  if (typeof sourceId === "number") return { source: byId(sourceId), refersTo };

  const newest = async (query: Pick<MemoryRecentQuery, "kinds" | "actors">) => {
    let left = NOTE_ENTRIES_SOUGHT;
    let before: MemoryPosition | null = null;
    while (left > 0 && !stopped()) {
      const page: Awaited<ReturnType<NoteEvidenceReader["recentEvents"]>> =
        await reader.recentEvents({
          ...query,
          visibility: ["search"],
          before,
          limit: left,
          headChars: null,
        });
      for (const { head, tail: _, ...entry } of page.events) {
        const found = { ...entry, text: head };
        if (holdsQuote(found, quote)) return found;
      }
      left -= page.events.length;
      before = page.next;
      if (!before) break;
      await new Promise((resolve) => setImmediate(resolve));
    }
    return null;
  };
  const source =
    (await newest({ kinds: ["message"], actors: ["person"] })) ??
    (request.kind === "fact" ? await newest({ actors: OTHER_ACTORS }) : null);
  return { source, refersTo };
}

// --- Checks --------------------------------------------------------------------------------------

/** Why nothing was written. Stable codes: callers answer and count by them. */
export type NoteRefusalReason =
  /** `kind` is none of NOTE_KINDS. */
  | "kind_invalid"
  | "text_empty"
  | "text_too_long"
  /** The quotation has no letter or digit. */
  | "quote_empty"
  | "quote_too_long"
  /** The quotation is not in the entry named, or in none of those searched. */
  | "quote_not_found"
  /** The same, of the entry the quotation refers to. */
  | "refers_to_not_found"
  /** Only one of refers_to_id and refers_to_quote was given; `argument` is the one missing. */
  | "refers_to_incomplete"
  /** What the quotation refers to does not come before it. */
  | "refers_to_not_before"
  /** A decision that does not rest on the person's own words; `source` says whose they are. */
  | "not_person"
  /** A short agreement that does not say to what. */
  | "bare_agreement"
  /** The note rests on the person's words, and these are not hers. */
  | "person_words_needed"
  /** The words are older than the ones the note rests on. */
  | "older_source"
  /** There is no such note in force or starting later. */
  | "no_such_note"
  /** Only a commitment can be done. */
  | "not_a_commitment"
  /** `argument` names the date, `value` is what was given. */
  | "date_invalid"
  | "until_before_from"
  | "until_past"
  | "due_missing"
  | "due_not_allowed"
  /** Consolidator: no entry named, or one that was not sent to it. */
  | "source_missing"
  | "source_not_sent"
  /** Consolidator: a note in force says the same. */
  | "duplicate_text"
  /** Consolidator: a note, a past one perhaps, already rests on these words. */
  | "duplicate_source"
  /** Consolidator: the same answer already replaced or withdrew this note. */
  | "note_taken";

export type NoteArgument =
  | "kind"
  | "text"
  | "quote"
  | "source_id"
  | "refers_to_id"
  | "refers_to_quote"
  | "from"
  | "until"
  | "due"
  | "note";

export interface NoteRefusal {
  ok: false;
  reason: NoteRefusalReason;
  /** The argument at fault, when it is one. */
  argument?: NoteArgument;
  /** The date at fault as it was given, for `date_invalid`. Private text: never logged. */
  value?: string;
  /** The entry the quotation is from, for `not_person` and `person_words_needed`. */
  source?: MemoryEvent;
  /** The note asked about, when there is one. */
  note?: MemoryNote;
}

export interface NotePlan {
  ok: true;
  /** What to write, through `Registro.changeNotes`. Empty when `existing` is given. */
  writes: NoteWrite[];
  /** The note this same call already wrote. */
  existing: MemoryNote | null;
  /** The note that is replaced or closed. */
  target: MemoryNote | null;
  /** The status of `target` before this write: `later` when it had not started. */
  targetState: "in_force" | "later" | null;
}

export type NoteOutcome = NotePlan | NoteRefusal;

/** What every check needs besides the request. */
export interface NoteContext {
  /** Every note of the record, as `Registro.changeNotes` hands them over. */
  notes: readonly MemoryNote[];
  evidence: NoteEvidence;
  now: number;
  zone: string;
  /** toolNoteKey() or workNoteKey(). */
  key: string;
  turnId?: string | null;
  runId?: string | null;
  /** Given for the consolidator, whose notes nobody asked for: its stricter rules apply. */
  consolidator?: {
    /** The ids of the entries that were sent to it: no other can be a source. */
    sent: ReadonlySet<number>;
    /** What earlier operations of the same answer will write. */
    planned?: readonly NoteWrite[];
  } | null;
}

export interface NoteRequest {
  text: string;
  quote: string;
  /** `decision` when left out; for a replacement, the kind of the note it replaces. */
  kind?: NoteKind | null;
  sourceId?: number | null;
  refersToId?: number | null;
  refersToQuote?: string | null;
  from?: string | null;
  until?: string | null;
  due?: string | null;
}

export interface NoteReplaceRequest extends NoteRequest {
  noteId: number;
}

export interface NoteWithdrawRequest {
  noteId: number;
  quote: string;
  sourceId?: number | null;
}

export interface NoteDoneRequest {
  noteId: number;
  quote?: string | null;
  /** The entry of the call that says so: the source when the person's words are not given. */
  callEventId: number;
}

function refusal(
  reason: NoteRefusalReason,
  details: Omit<NoteRefusal, "ok" | "reason"> = {},
): NoteRefusal {
  return { ok: false, reason, ...details };
}

function quoteProblem(normalized: string): "quote_empty" | "quote_too_long" | null {
  if (!lettersIn(normalized)) return "quote_empty";
  return characters(normalized) > NOTE_QUOTE_CHARS ? "quote_too_long" : null;
}

/** The entry a quotation is from, or why it cannot be taken. */
function checkedSource(
  request: Pick<NoteRequest, "quote" | "sourceId">,
  context: NoteContext,
): { ok: true; quote: string; source: MemoryEvent } | NoteRefusal {
  const quote = normalizeQuote(request.quote);
  const problem = quoteProblem(quote);
  if (problem) return refusal(problem, { argument: "quote" });
  const sourceId = request.sourceId ?? null;
  const { consolidator } = context;
  if (consolidator) {
    if (sourceId === null) return refusal("source_missing", { argument: "source_id" });
    if (!consolidator.sent.has(sourceId)) {
      return refusal("source_not_sent", { argument: "source_id" });
    }
  }
  const { source } = context.evidence;
  if (!source || (sourceId !== null && source.id !== sourceId) || !holdsQuote(source, quote)) {
    return refusal("quote_not_found", { argument: "quote" });
  }
  return { ok: true, quote, source };
}

/** What the quotation refers to, required of a short agreement by the person. */
function checkedReference(
  request: NoteRequest,
  quote: string,
  source: MemoryEvent,
  evidence: NoteEvidence,
): { ok: true; sources: NoteSourceInput[] } | NoteRefusal {
  const id = request.refersToId ?? null;
  const given = request.refersToQuote?.trim() ? request.refersToQuote : null;
  if (id === null || given === null) {
    if (basisOf(source) === "person" && lettersIn(quote) < NOTE_AGREEMENT_CHARS) {
      return refusal("bare_agreement");
    }
    if (id === null && given === null) return { ok: true, sources: [] };
    return refusal("refers_to_incomplete", {
      argument: id === null ? "refers_to_id" : "refers_to_quote",
    });
  }
  const referred = normalizeQuote(given);
  const problem = quoteProblem(referred);
  if (problem) return refusal(problem, { argument: "refers_to_quote" });
  const entry = evidence.refersTo;
  if (!entry || entry.id !== id || !holdsQuote(entry, referred)) {
    return refusal("refers_to_not_found", { argument: "refers_to_quote" });
  }
  if (comparePositions(entry, source) >= 0) {
    return refusal("refers_to_not_before", { argument: "refers_to_id" });
  }
  return { ok: true, sources: [{ role: "refers_to", eventId: id, quote: referred }] };
}

interface NoteDates {
  validFrom: string | null;
  validUntil: string | null;
  due: string | null;
}

function checkedDates(
  request: Pick<NoteRequest, "from" | "until" | "due">,
  kind: NoteKind,
  { now, zone }: Pick<NoteContext, "now" | "zone">,
): (NoteDates & { ok: true }) | NoteRefusal {
  const read = (value: string | null | undefined) => {
    const date = typeof value === "string" ? value.trim() : "";
    return date ? date.replace(" ", "T") : null;
  };
  const validFrom = read(request.from);
  const validUntil = read(request.until);
  const due = read(request.due);
  for (const [argument, date, value] of [
    ["from", validFrom, request.from],
    ["until", validUntil, request.until],
    ["due", due, request.due],
  ] as const) {
    if (date !== null && parseMemoryDate(date, zone, "from") === null) {
      return refusal("date_invalid", { argument, value: value ?? "" });
    }
  }
  if (validUntil !== null) {
    const end = parseMemoryDate(validUntil, zone, "to") ?? 0;
    const start = validFrom === null ? null : parseMemoryDate(validFrom, zone, "from");
    if (start !== null && end <= start) return refusal("until_before_from", { argument: "until" });
    if (end <= now) return refusal("until_past", { argument: "until" });
  }
  if (kind === "commitment" && due === null) return refusal("due_missing", { argument: "due" });
  if (kind !== "commitment" && due !== null) return refusal("due_not_allowed", { argument: "due" });
  return { ok: true, validFrom, validUntil, due };
}

/** A note that can still be changed: in force, or starting later. */
function changeable(
  noteId: number,
  context: NoteContext,
): { ok: true; note: MemoryNote; state: "in_force" | "later" } | NoteRefusal {
  const note = context.notes.find(({ id }) => id === noteId);
  if (!note) return refusal("no_such_note", { argument: "note" });
  const state = noteStatuses(context.notes, context.now, context.zone).get(noteId)?.state;
  if (state !== "in_force" && state !== "later") {
    return refusal("no_such_note", { argument: "note", note });
  }
  const taken = context.consolidator?.planned?.some((write) =>
    write.type === "close" ? write.noteId === noteId : write.replaces.includes(noteId),
  );
  return taken ? refusal("note_taken", { argument: "note", note }) : { ok: true, note, state };
}

/** Whether these words may change this note: whose they are, and that they are not older. */
function mayChange(
  note: MemoryNote,
  source: MemoryEvent,
  consolidator: boolean,
): NoteRefusal | null {
  if ((consolidator || note.basis === "person") && basisOf(source) !== "person") {
    return refusal("person_words_needed", { note, source });
  }
  if (!consolidator && note.basis !== "person") return null;
  const statement = statementOf(note);
  if (!statement?.entry) return null;
  const order = comparePositions(source, statement.entry);
  return order < 0 || (consolidator && order === 0)
    ? refusal("older_source", { note, source })
    : null;
}

/** The words a note rests on. */
export function statementOf(note: MemoryNote): NoteSource | null {
  return note.sources.find(({ act, role }) => act === "create" && role === "statement") ?? null;
}

/** A note's text without case, accents and punctuation. */
function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function sameText(left: string, right: string): boolean {
  const [a, b] = [plain(left), plain(right)];
  return a || b ? a === b : comparable(left) === comparable(right);
}

/** Whether two quotations of one entry share words of it. */
function overlap(entry: MemoryEvent, quote: string, other: string): boolean {
  if (quote.includes(other) || other.includes(quote)) return true;
  const words = wordsOf(entry);
  const others = placesOf(other, words);
  let next = 0;
  // Both lists are in order: one pass over the two.
  return placesOf(quote, words).some((at) => {
    while (next < others.length && others[next] + other.length <= at) next += 1;
    return next < others.length && others[next] < at + quote.length;
  });
}

/** What the consolidator may not add: what a note says already, or drew from the same words. */
function duplicate(
  text: string,
  quote: string,
  source: MemoryEvent,
  context: NoteContext,
): NoteRefusal | null {
  const planned = (context.consolidator?.planned ?? []).filter((write) => write.type === "create");
  const said = [...notesInForce(context.notes, context.now, context.zone), ...planned];
  if (said.some((note) => sameText(note.text, text))) return refusal("duplicate_text");
  const rests = [
    ...context.notes.flatMap(({ sources }) => sources.filter(({ act }) => act === "create")),
    ...planned.flatMap(({ sources }) => sources),
  ];
  return rests.some(
    (other) => other.eventId === source.id && overlap(source, quote, normalizeQuote(other.quote)),
  )
    ? refusal("duplicate_source")
    : null;
}

function planCreation(
  request: NoteRequest,
  context: NoteContext,
  target: { note: MemoryNote; state: "in_force" | "later" } | null,
): NoteOutcome {
  const kind = request.kind ?? target?.note.kind ?? "decision";
  if (!NOTE_KINDS.includes(kind)) return refusal("kind_invalid", { argument: "kind" });
  // Control characters too: a note is always one line, wherever it is shown.
  const text = asStored(request.text.replace(/[\s\p{Cc}]+/gu, " ").trim());
  if (!text) return refusal("text_empty", { argument: "text" });
  if (characters(text) > NOTE_TEXT_CHARS) return refusal("text_too_long", { argument: "text" });
  const dates = checkedDates(request, kind, context);
  if (!dates.ok) return dates;

  const checked = checkedSource(request, context);
  if (!checked.ok) return checked;
  const { quote, source } = checked;
  const consolidator = Boolean(context.consolidator);
  if (target) {
    const refused = mayChange(target.note, source, consolidator);
    if (refused) return refused;
  }
  const basis = basisOf(source);
  if (kind === "decision" && basis !== "person") return refusal("not_person", { source });
  const reference = checkedReference(request, quote, source, context.evidence);
  if (!reference.ok) return reference;
  if (consolidator && !target) {
    const refused = duplicate(text, quote, source, context);
    if (refused) return refused;
  }

  let replaces: number[] = [];
  if (target) {
    // One that has not started leaves in force what it would have replaced: that goes with it.
    const inherited = target.state === "later" ? target.note.replaces : [];
    replaces = [...new Set([target.note.id, ...inherited])].sort((left, right) => left - right);
  }
  return {
    ok: true,
    writes: [
      {
        type: "create",
        key: context.key,
        kind,
        text,
        basis,
        origin: consolidator ? "consolidator" : "agent",
        validFrom: dates.validFrom,
        validUntil: dates.validUntil,
        due: dates.due,
        knownAt: context.now,
        turnId: context.turnId ?? null,
        runId: context.runId ?? null,
        sources: [{ role: "statement", eventId: source.id, quote }, ...reference.sources],
        replaces,
      },
    ],
    existing: null,
    target: target?.note ?? null,
    targetState: target?.state ?? null,
  };
}

/** The same call again: its note is there, and what it asked for is done. */
function alreadyWritten({ notes, key }: NoteContext): NotePlan | null {
  const existing = notes.find((note) => note.key === key);
  return existing ? { ok: true, writes: [], existing, target: null, targetState: null } : null;
}

/** Whether a new note may be written, and what to write. */
export function planNote(request: NoteRequest, context: NoteContext): NoteOutcome {
  return alreadyWritten(context) ?? planCreation(request, context, null);
}

/** Whether a note may take the place of another, and what to write. */
export function planReplace(request: NoteReplaceRequest, context: NoteContext): NoteOutcome {
  const written = alreadyWritten(context);
  if (written) return written;
  const target = changeable(request.noteId, context);
  return target.ok ? planCreation(request, context, target) : target;
}

function closing(
  target: { note: MemoryNote; state: "in_force" | "later" },
  how: NoteClosing,
  by: NoteCloser,
  source: Omit<NoteSourceInput, "role">,
  context: NoteContext,
): NotePlan {
  return {
    ok: true,
    writes: [
      {
        type: "close",
        noteId: target.note.id,
        how,
        by,
        at: context.now,
        turnId: context.turnId ?? null,
        runId: context.runId ?? null,
        sources: [{ role: "statement", ...source }],
      },
    ],
    existing: null,
    target: target.note,
    targetState: target.state,
  };
}

/** Whether a note may be taken out of the notebook, and what to write. */
export function planWithdraw(request: NoteWithdrawRequest, context: NoteContext): NoteOutcome {
  const target = changeable(request.noteId, context);
  if (!target.ok) return target;
  const checked = checkedSource(request, context);
  if (!checked.ok) return checked;
  const { quote, source } = checked;
  const refused = mayChange(target.note, source, Boolean(context.consolidator));
  if (refused) return refused;
  const by = basisOf(source) === "person" ? "person" : "agent";
  return closing(target, "withdrawn", by, { eventId: source.id, quote }, context);
}

/**
 * Whether a commitment may be marked done, and what to write. Closed by the person only when the
 * quotation is hers and is not older than the commitment. Any other quotation, one that is not in
 * the record included, proves nothing: it is then the agent that says so, in the call itself.
 */
export function planDone(request: NoteDoneRequest, context: NoteContext): NoteOutcome {
  const target = changeable(request.noteId, context);
  if (!target.ok) return target;
  const { note } = target;
  if (note.kind !== "commitment") {
    return refusal("not_a_commitment", { argument: "note", note });
  }
  const { source } = context.evidence;
  const quote = normalizeQuote(request.quote ?? "");
  const statement = statementOf(note)?.entry;
  const said =
    source !== null &&
    quoteProblem(quote) === null &&
    basisOf(source) === "person" &&
    holdsQuote(source, quote) &&
    (!statement || comparePositions(source, statement) >= 0);
  return said
    ? closing(target, "done", "person", { eventId: source.id, quote }, context)
    : closing(target, "done", "agent", { eventId: request.callEventId, quote: "" }, context);
}
