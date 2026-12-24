import { isRecord } from "../protocol";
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
/** A quotation with fewer letters and digits than this must be a whole sentence or line. */
export const NOTE_FRAGMENT_CHARS = 15;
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

/**
 * What people say to agree or refuse, in Portuguese and English. It says nothing without what it
 * answers, so a quotation made only of words found here needs that too. Case, accents and
 * punctuation do not matter. A word that asks for something by itself (`cancela`, `stop`) has no
 * place here.
 */
export const NOTE_AGREEMENT_PHRASES: readonly string[] = [
  // Portuguese
  ..."sim|não|ok|okay|pode|pode ser|pode sim|pode deixar|deixa assim|isso|isso mesmo|é isso aí".split(
    "|",
  ),
  ..."faça isso|faz isso|pode fazer|faça assim|pode fechar|pode seguir|segue|prosseguir|continue".split(
    "|",
  ),
  ..."combinado|fechado|feito|perfeito|de acordo|concordo|discordo|aceito|recuso|aprovado|aprovada".split(
    "|",
  ),
  ..."confirmo|confirmado|confirmada|certo|certeza|com certeza|correto|exato|exatamente|claro".split(
    "|",
  ),
  ..."tá|está|tá bom|tudo bem|beleza|blz|ótimo|legal|show|valeu|obrigado|obrigada|por favor".split(
    "|",
  ),
  ..."por mim|quero|topo|vamos|vamos lá|bora|vai|manda|manda ver|pode mandar|positivo|negativo".split(
    "|",
  ),
  ..."de jeito nenhum|nem pensar|melhor não|acho que sim|acho que não|é".split("|"),
  ..."pode ser então|tá certo então|entendi|uhum|aham|vamos nessa|manda bala|concordo com você".split(
    "|",
  ),
  // English
  ..."yes|yeah|yep|yup|no|nope|nah|not|don't|sure|fine|right|all right|alright|correct|exactly".split(
    "|",
  ),
  ..."absolutely|definitely|of course|please|thanks|thank you|do it|do that|do this|go ahead".split(
    "|",
  ),
  ..."go for it|let's go|proceed|sounds good|looks good|that works|works for me|fine by me".split(
    "|",
  ),
  ..."agreed|I agree|I do|I don't|I think so|deal|done|perfect|great|good|cool|nice|approved".split(
    "|",
  ),
  ..."confirmed|accepted|it is|that's right|no way|no thanks".split("|"),
  ..."makes sense|sure thing|got it|okay then".split("|"),
];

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

/** When a note begins: as it is written, or at a start its dates put after that. */
interface Beginning {
  at: number;
  scheduled: boolean;
}

/** What the dates and the links of a record's notes say, whatever the present is. */
class NoteReading {
  readonly #zone: string;
  readonly #notes: readonly MemoryNote[];
  /** Many notes name the same days, and reading a date asks Intl for the zone's offsets. */
  readonly #instants = new Map<string, number | null>();
  readonly #beginnings = new Map<MemoryNote, Beginning>();
  /** Every note that takes part in a replacement, with all it replaces, directly or not. */
  #replaced: Map<number, { index: number; all: Uint32Array }> | null = null;

  constructor(notes: readonly MemoryNote[], zone: string) {
    this.#notes = notes;
    this.#zone = zone;
  }

  instantOf(date: string, bound: "from" | "to"): number | null {
    const key = `${bound} ${date}`;
    let instant = this.#instants.get(key);
    if (instant === undefined) {
      instant = parseMemoryDate(date, this.#zone, bound);
      this.#instants.set(key, instant);
    }
    return instant;
  }

  beginningOf(note: MemoryNote): Beginning {
    let beginning = this.#beginnings.get(note);
    if (!beginning) {
      const start = note.validFrom === null ? null : this.instantOf(note.validFrom, "from");
      beginning =
        start !== null && start > note.knownAt
          ? { at: start, scheduled: true }
          : { at: note.knownAt, scheduled: false };
      this.#beginnings.set(note, beginning);
    }
    return beginning;
  }

  /**
   * Whether a note has ever been the current one. One that began as it was written has, whatever
   * the clock says since; a scheduled one has when its start came before anything closed it.
   */
  hasBegun(note: MemoryNote, now: number): boolean {
    const { at, scheduled } = this.beginningOf(note);
    return !scheduled || (at <= now && !(note.closure && note.closure.at < at));
  }

  /** Of two rivals, whether `one` is the later: the one that holds once both have begun. */
  isLater(one: MemoryNote, other: MemoryNote): boolean {
    const [left, right] = [this.beginningOf(one), this.beginningOf(other)];
    const together = (!left.scheduled && !right.scheduled) || left.at === right.at;
    return together ? one.id > other.id : left.at > right.at;
  }

  /** Whether a note is in the place of another, directly or through others. */
  replacesAtLast(one: MemoryNote, other: MemoryNote): boolean {
    this.#replaced ??= this.#links();
    const [left, right] = [this.#replaced.get(one.id), this.#replaced.get(other.id)];
    return Boolean(left && right && holdsBit(left.all, right.index));
  }

  /**
   * Whether two notes are values of one thing with neither in the place of the other: both
   * replace, directly or through others, some same note, and neither replaces the other.
   */
  areRivals(one: MemoryNote, other: MemoryNote): boolean {
    this.#replaced ??= this.#links();
    const [left, right] = [this.#replaced.get(one.id), this.#replaced.get(other.id)];
    if (!left || !right || one.id === other.id) return false;
    if (holdsBit(left.all, right.index) || holdsBit(right.all, left.index)) return false;
    // A plain loop: this runs for many pairs of a long history.
    for (let index = 0; index < left.all.length; index += 1) {
      if (left.all[index] & right.all[index]) return true;
    }
    return false;
  }

  #links(): Map<number, { index: number; all: Uint32Array }> {
    const linked = new Set(
      this.#notes.flatMap(({ id, replaces }) => (replaces.length ? [id, ...replaces] : [])),
    );
    const byId = this.#notes.filter(({ id }) => linked.has(id)).sort((a, b) => a.id - b.id);
    const links = new Map<number, { index: number; all: Uint32Array }>();
    const size = Math.ceil(byId.length / 32);
    // A note only replaces older ones, whose own links are then known.
    byId.forEach(({ id, replaces }, index) => {
      const all = new Uint32Array(size);
      for (const older of replaces) {
        const link = links.get(older);
        if (!link) continue;
        all[link.index >>> 5] |= 1 << (link.index & 31);
        link.all.forEach((word, at) => {
          all[at] |= word;
        });
      }
      links.set(id, { index, all });
    });
    return links;
  }
}

function holdsBit(words: Uint32Array, index: number): boolean {
  return (words[index >>> 5] & (1 << (index & 31))) !== 0;
}

/**
 * The replacing notes, those about one thing together, where there can be rivals: only among notes
 * that lead back to one that was replaced more than once.
 */
function severalValues(replacers: readonly MemoryNote[]): MemoryNote[][] {
  const direct = new Map<number, number[]>();
  for (const { id, replaces } of replacers) {
    for (const older of replaces) direct.set(older, [...(direct.get(older) ?? []), id]);
  }
  if (![...direct.values()].some((ids) => ids.length > 1)) return [];
  const byId = new Map(replacers.map((note) => [note.id, note]));
  const seen = new Set<number>();
  const groups: MemoryNote[][] = [];
  for (const { id } of replacers) {
    if (seen.has(id)) continue;
    seen.add(id);
    const group: MemoryNote[] = [];
    let several = false;
    // Everything a link leads to, in both directions. The list grows while it is walked.
    const linked = [id];
    for (const one of linked) {
      const note = byId.get(one);
      const after = direct.get(one) ?? [];
      if (note) group.push(note);
      several ||= after.length > 1;
      for (const next of [...(note?.replaces ?? []), ...after]) {
        if (seen.has(next)) continue;
        seen.add(next);
        linked.push(next);
      }
    }
    if (several) groups.push(group);
  }
  return groups;
}

/**
 * The status of every note at `now`, by id, over all the notes of a record.
 *
 * A note is in force when it has started, has not expired, is not closed, is not replaced by a
 * note that has ever started, directly or through others, and has no later rival that has. So a replacement with a future
 * start leaves the present value in force until then, one cancelled before its start never took
 * effect, and one that started and later expired or was withdrawn does not bring the old value
 * back. Rivals are values given for one thing side by side, such as "40 from January" and "38
 * now", both in place of 35: the last to start holds, so two are never in force together. A
 * commitment does not expire.
 *
 * `now` is the present: a note is not left out for having been written after it, and a closed one
 * stays closed on a clock that was set back.
 */
export function noteStatuses(
  notes: readonly MemoryNote[],
  now: number,
  zone: string,
): Map<number, NoteStatus> {
  const reading = new NoteReading(notes, zone);
  const replaced = new Map<number, { at: number; by: number }>();
  const replace = (id: number, at: number, by: number) => {
    const earlier = replaced.get(id);
    if (!earlier || at < earlier.at) replaced.set(id, { at, by });
  };
  const replacers = notes.filter((note) => note.replaces.length);
  for (const note of replacers) {
    if (!reading.hasBegun(note, now)) continue;
    for (const id of note.replaces) replace(id, reading.beginningOf(note).at, note.id);
  }
  // What ended a note ended all it had replaced as well, whether or not that note itself has begun
  // on this clock. A note only replaces older ones, so from the newest down each link is final.
  for (const note of [...replacers].sort((left, right) => right.id - left.id)) {
    const ending = replaced.get(note.id);
    if (ending) for (const id of note.replaces) replace(id, ending.at, ending.by);
  }
  for (const values of severalValues(replacers)) {
    for (const note of values.filter((value) => reading.hasBegun(value, now))) {
      for (const other of values) {
        if (reading.isLater(note, other) && reading.areRivals(note, other)) {
          replace(other.id, reading.beginningOf(note).at, note.id);
        }
      }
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
    if (note.closure) ended(note.closure.how, note.closure.at);
    if (note.kind !== "commitment" && note.validUntil !== null) {
      const end = reading.instantOf(note.validUntil, "to");
      if (end !== null && end <= now) ended("expired", end);
    }
    const { at, scheduled } = reading.beginningOf(note);
    statuses.set(
      note.id,
      status ?? { state: scheduled && at > now ? "later" : "in_force", at: null, replacedBy: null },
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

/** A text with its letters composed and nothing around it. */
function composed(text: string): string {
  return asStored(text).normalize("NFC").trim();
}

/** Composed letters, and every run of white space as one space: what two texts are compared by. */
function comparable(text: string): string {
  return composed(text).replace(/\s+/g, " ");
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

/** A stretch of an entry that is its author's: a quotation is found inside one, never across two. */
interface Passage {
  words: string;
  /** `words` with `\n` in place of each space that holds a line break. */
  lines: () => string;
  /** Where each quotation looked for in `words` begins: see placesIn(). */
  places: Map<string, number[]>;
}

function passage(text: string): Passage {
  const whole = composed(text);
  let lines: string | null = null;
  return {
    words: whole.replace(/\s+/g, " "),
    lines: () => {
      lines ??= whole.replace(/\s+/g, (space) => (/[\n\r\u2028\u2029]/.test(space) ? "\n" : " "));
      return lines;
    },
    places: new Map(),
  };
}

/** What stands in the record for a secret answer: MEMORY_SECRET_PLACEHOLDER of agent-memory.ts. */
const SECRET_ANSWER = "[secret]";

/** The entry of an agent's question, as far as reading its answer needs it. */
export type NoteQuestionEntry = Pick<MemoryEvent, "key" | "text">;

/** The key of the question an entry answers (see promptKey()); null when it answers none. */
function questionKeyOf(entry: Pick<MemoryEvent, "kind" | "key">): string | null {
  return entry.kind === "message" && entry.key.startsWith("prompt:") && entry.key.endsWith(":a")
    ? `${entry.key.slice(0, -1)}q`
    : null;
}

/**
 * The person's own words in an answer to the agent's question. With several questions each answer
 * follows its question's header, which is the agent's text and may hold line breaks: whatever
 * could be a header is left out. Nothing is hers when the question is not known.
 */
function answersIn(text: string, question: NoteQuestionEntry | null): string[] {
  let headers: string[];
  try {
    const asked: unknown = JSON.parse(question?.text ?? "null");
    if (!isRecord(asked) || !Array.isArray(asked.questions)) return [];
    headers = asked.questions.map((one) => {
      if (!isRecord(one) || typeof one.header !== "string") throw new TypeError("no header");
      return `${asStored(one.header)}: `;
    });
  } catch {
    return [];
  }
  let answers = [text];
  if (headers.length > 1) {
    answers = [];
    let from: number | null = null;
    let read = 0;
    for (let line = 0; ; ) {
      const ends = headers
        .filter((one) => text.startsWith(one, line))
        .map((one) => line + one.length);
      if (ends.length) {
        if (from !== null && read < line) answers.push(text.slice(from, line));
        read = Math.max(read, ...ends);
        from = read;
      }
      const end = text.indexOf("\n", line);
      if (end === -1) break;
      line = end + 1;
    }
    if (from !== null) answers.push(text.slice(from));
  }
  return answers.filter((answer) => answer.trim() && answer.trim() !== SECRET_ANSWER);
}

/**
 * What the agent asked, each part on its own and as it was written: the headers, the questions and
 * the options. The entry itself is JSON, where a quotation mark or a line break reads otherwise.
 */
function askedIn(text: string): string[] {
  let asked: unknown;
  try {
    asked = JSON.parse(text);
  } catch {
    return [text];
  }
  if (!isRecord(asked) || !Array.isArray(asked.questions)) return [text];
  return asked.questions
    .filter(isRecord)
    .flatMap(({ header, question, options }) => [
      header,
      question,
      ...(Array.isArray(options) ? options : []).flatMap((option) =>
        isRecord(option) ? [option.label, option.description] : [option],
      ),
    ])
    .filter((part): part is string => typeof part === "string" && part.trim() !== "");
}

type QuotedEntry = Pick<MemoryEvent, "kind" | "key" | "text">;

/** An entry can be very long, and is looked into more than once: it is prepared once. */
const prepared = new WeakMap<
  QuotedEntry,
  { text: string; question: NoteQuestionEntry | null; passages: Passage[] }
>();

/** An entry's words: the names of attached files are Bastion's, not its author's. */
function passagesOf(entry: QuotedEntry, questions: readonly NoteQuestionEntry[] = []): Passage[] {
  const questionKey = questionKeyOf(entry);
  const question = questions.find(({ key }) => key === questionKey) ?? null;
  const known = prepared.get(entry);
  if (known && known.text === entry.text && known.question === question) return known.passages;
  let { text } = entry;
  if (entry.kind === "message") {
    const line = text.lastIndexOf("\n") + 1;
    if (text.startsWith(ATTACHED_LINE, line) && text.endsWith("]")) {
      text = text.slice(0, Math.max(0, line - 1));
    }
  }
  const isQuestion = entry.key.startsWith("prompt:") && entry.key.endsWith(":q");
  const parts = isQuestion
    ? askedIn(text)
    : questionKey === null
      ? [text]
      : answersIn(text, question);
  const passages = parts.map(passage);
  prepared.set(entry, { text: entry.text, question, passages });
  return passages;
}

/** What a character is to the words around it. The order counts: a mark is part of a word too. */
const SIGN = 1;
const MARK = 2;
const LETTER = 3;
const DIGIT = 4;
/** By UTF-16 unit, filled as they are met: a pattern asked at every place is far too slow. */
const unitKinds = new Uint8Array(0x10000);
const pairKinds = new Map<number, number>();

function kindOf(character: string): number {
  if (/^\p{Nd}/u.test(character)) return DIGIT;
  if (/^[\p{L}\p{N}]/u.test(character)) return LETTER;
  return /^\p{M}/u.test(character) ? MARK : SIGN;
}

/** What stands at a place, by either half of a surrogate pair too. SIGN outside the text. */
function kindAt(text: string, at: number): number {
  const unit = text.charCodeAt(at);
  if (Number.isNaN(unit)) return SIGN;
  if (unit >= 0xd800 && unit <= 0xdfff) {
    const pair = text.codePointAt(unit < 0xdc00 ? at : at - 1) ?? 0;
    if (pair < 0x10000) return SIGN;
    let kind = pairKinds.get(pair);
    if (kind === undefined) {
      kind = kindOf(String.fromCodePoint(pair));
      pairKinds.set(pair, kind);
    }
    return kind;
  }
  unitKinds[unit] ||= kindOf(text[at]);
  return unitKinds[unit];
}

/** Between two digits these are part of the number: `40.000`, `40,5`. */
const NUMBER_MARKS = ".,";
/** Before exactly three digits these are too: `40 000`, `40'000`. */
const THOUSANDS_MARKS = " '\u2019";

function threeDigitsAt(words: string, at: number): boolean {
  let next = at;
  for (let count = 0; count < 3; count += 1) {
    if (kindAt(words, next) !== DIGIT) return false;
    next += (words.codePointAt(next) ?? 0) > 0xffff ? 2 : 1;
  }
  return kindAt(words, next) !== DIGIT;
}

/** UTF-16 units looked at beside a place, at most: a mark and four digits, each of two units. */
const BESIDE = 9;

/** Whether a place in `words` is inside a number, at one side of the mark in it. */
function cutsNumber(words: string, at: number): boolean {
  const afterDigit = kindAt(words, at - 1) === DIGIT;
  if (!afterDigit && kindAt(words, at) !== DIGIT) return false;
  const mark = afterDigit ? at : at - 1;
  const sign = words[mark];
  if (sign === undefined || kindAt(words, mark - 1) !== DIGIT) return false;
  if (NUMBER_MARKS.includes(sign)) return kindAt(words, mark + 1) === DIGIT;
  return THOUSANDS_MARKS.includes(sign) && threeDigitsAt(words, mark + 1);
}

/** The least distance at which a text can stand over itself: 2 for `a a a`, its length for `ab`. */
function periodOf(text: string): number {
  // For each beginning of the text, the longest shorter one that also ends it.
  const borders = [0];
  for (let end = 1, border = 0; end < text.length; end += 1) {
    while (border && text[end] !== text[border]) border = borders[border - 1];
    if (text[end] === text[border]) border += 1;
    borders.push(border);
  }
  return text.length - borders[text.length - 1];
}

/** Up to where a text goes on, from a place, repeating what stands `period` units before. */
function repeatsUpTo(text: string, from: number, period: number): number {
  let to = from;
  const goesOn = () => to < text.length && text.charCodeAt(to) === text.charCodeAt(to - period);
  while (to - from < 1_000 && goesOn()) to += 1;
  if (to - from === 1_000) {
    // A long one: by whole blocks, which is many times faster than unit by unit.
    const block = text.slice(to - period, to).repeat(Math.ceil(10_000 / period));
    while (text.slice(to, to + block.length) === block) to += block.length;
    while (goesOn()) to += 1;
  }
  return to;
}

/**
 * Where a normalized quotation begins in comparable words. It begins and ends where no letter or
 * digit touches a letter or digit of its own, so it is never a piece of a word or of a number:
 * `40` is not in `400`, in `40.000`, in `40,5` or in `40 000`.
 *
 * This runs inside a write, over entries that can be very long and hold the quotation everywhere,
 * so a stretch that only repeats it is read once, not once for each place.
 */
function placesOf(quote: string, words: string, most = Number.POSITIVE_INFINITY): number[] {
  const places: number[] = [];
  if (!quote) return places;
  // Letters beside a sign the quotation itself begins or ends with do not touch its words.
  const letterFirst = kindAt(quote, 0) !== SIGN;
  const letterLast = kindAt(quote, quote.length - 1) !== SIGN;
  const isWhole = (at: number) => {
    const end = at + quote.length;
    if (letterFirst && kindAt(words, at - 1) !== SIGN) return false;
    // An accent that has no composed letter follows it, and is part of it.
    if (letterLast && kindAt(words, end) !== SIGN) return false;
    return !cutsNumber(words, at) && !cutsNumber(words, end);
  };
  let period = 0;
  for (let from = words.indexOf(quote); from !== -1; ) {
    period ||= periodOf(quote);
    // Up to where the text goes on repeating at the quotation's own period, it stands once in each.
    const to = repeatsUpTo(words, from + quote.length, period);
    // Those with nothing but the repetition around them are all alike.
    let alike: boolean | null = null;
    let at = from;
    for (; at + quote.length <= to; at += period) {
      const within = at - from >= BESIDE && to - at - quote.length >= BESIDE;
      if (within && alike === null) {
        alike = isWhole(at);
        // None of them is a place: on to the last ones.
        const after = to - quote.length - BESIDE;
        if (!alike) at += Math.floor((after - at) / period) * period;
      }
      if (!(within ? alike : isWhole(at))) continue;
      places.push(at);
      if (places.length >= most) return places;
    }
    from = words.indexOf(quote, at - period + 1);
  }
  return places;
}

/** placesOf() in a passage: the checks of one write ask for the same quotation several times. */
function placesIn({ words, places }: Passage, quote: string): readonly number[] {
  let found = places.get(quote);
  if (!found) {
    found = placesOf(quote, words);
    places.set(quote, found);
  }
  return found;
}

/** A `.` ends a sentence when white space or the end follows, or the marks that close a quotation. */
const FULL_STOP = /^\.["'\u2019\u201D\u00BB)\]}*_.]*(?:\s|$)/u;

/** What ends a sentence wherever it stands, besides a `.`. The wide forms take no space after. */
const SENTENCE_ENDS = "\n!?…。！？";

/** Whether nothing but signs stands between a place in `lines` and the end of its sentence. */
function endsSentence(lines: string, from: number, step: 1 | -1): boolean {
  for (let at = from; at >= 0 && at < lines.length; at += step) {
    if (kindAt(lines, at) >= LETTER) return false;
    const sign = lines[at];
    if (SENTENCE_ENDS.includes(sign)) return true;
    if (sign === "." && FULL_STOP.test(lines.slice(at, at + 8))) return true;
  }
  return true;
}

/** Whether a short quotation is only a piece of the sentence, or of the line, it is in. */
function isFragment(
  entry: QuotedEntry,
  quote: string,
  questions: readonly NoteQuestionEntry[] | undefined,
): boolean {
  if (lettersIn(quote) >= NOTE_FRAGMENT_CHARS) return false;
  const first = quote.search(/[\p{L}\p{N}]/u);
  const last = quote.length - (/[^\p{L}\p{N}]*$/u.exec(quote)?.[0].length ?? 0);
  return !passagesOf(entry, questions).some((passage) => {
    const places = placesIn(passage, quote);
    if (!places.length) return false;
    const lines = passage.lines();
    return places.some(
      (at) => endsSentence(lines, at + first - 1, -1) && endsSentence(lines, at + last, 1),
    );
  });
}

/**
 * Whether an entry can be a source at all: not a lookup, a notebook call or a marker, which repeat
 * what others said or are Bastion's.
 */
export function canBeSource(entry: Pick<MemoryEvent, "visibility">): boolean {
  return entry.visibility === "search";
}

/**
 * Whether the exact quotation is in this entry, and the entry can be a source. For an answer to
 * the agent's question, `questions` must hold that question's own entry.
 */
export function holdsQuote(
  entry: QuotedEntry & Pick<MemoryEvent, "visibility">,
  quote: string,
  questions?: readonly NoteQuestionEntry[],
): boolean {
  if (!canBeSource(entry)) return false;
  const sought = normalizeQuote(quote);
  return passagesOf(entry, questions).some(({ words }) => placesOf(sought, words, 1).length > 0);
}

/**
 * The last place where the exact quotation begins in the entry's own words, to tell which of two
 * quotations of one entry was said later; -1 when it is not there. The places of one entry can be
 * compared with each other, and mean nothing else. `questions` as for holdsQuote().
 */
export function lastPlaceOf(
  entry: QuotedEntry,
  quote: string,
  questions?: readonly NoteQuestionEntry[],
): number {
  if (typeof quote !== "string") return -1;
  const sought = normalizeQuote(quote);
  let last = -1;
  let start = 0;
  for (const passage of passagesOf(entry, questions)) {
    const place = placesIn(passage, sought).at(-1);
    if (place !== undefined) last = start + place;
    start += passage.words.length + 1;
  }
  return last;
}

/** Whose words an entry holds. Only a message by the person holds hers. */
export function basisOf(entry: Pick<MemoryEvent, "kind" | "actor">): NoteBasis {
  return entry.kind === "message" && entry.actor === "person" ? "person" : "other";
}

/** The record's order: by time, then by id. */
export function comparePositions(left: MemoryPosition, right: MemoryPosition): number {
  return left.at - right.at || left.id - right.id;
}

/**
 * Which of two entries was said first. Two live ones were recorded as they were said, so the id
 * tells, even when the clock ran ahead for a while and was then put right.
 */
function compareSaid(
  left: MemoryPosition & Pick<MemoryEvent, "origin">,
  right: MemoryPosition & Pick<MemoryEvent, "origin">,
): number {
  return left.origin === "live" && right.origin === "live"
    ? left.id - right.id
    : comparePositions(left, right);
}

// --- Finding the entries a quotation comes from --------------------------------------------------

export interface NoteEvidence {
  /** The entry the quotation comes from, with its full text. Null when there is none. */
  source: MemoryEvent | null;
  /** The entry it refers to. */
  refersTo: MemoryEvent | null;
  /**
   * For each of the two that is the person's answer to the agent's question, that question's own
   * entry (`prompt:<id>:q`). Without it none of the answer can be quoted.
   */
  questions?: readonly NoteQuestionEntry[];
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
export type NoteEvidenceReader = Pick<Registro, "eventsByIds" | "recentEvents" | "eventId">;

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
  const none: NoteEvidence = { source: null, refersTo: null };
  // What is not a text or an id is refused by the check, with that argument's reason.
  if (typeof request.quote !== "string") return none;
  const quote = normalizeQuote(request.quote);
  if (quoteProblem(quote)) return none;
  const { sourceId, refersToId } = request;
  const ids = [sourceId, refersToId].filter((id): id is number => isEntryId(id));
  const named = ids.length ? await reader.eventsByIds(ids) : [];
  const byId = (id: number | null | undefined) => named.find((entry) => entry.id === id) ?? null;
  const refersTo = byId(refersToId);
  const questions: NoteQuestionEntry[] = [];
  const readQuestion = async (entry: MemoryEvent | null) => {
    const key = entry && questionKeyOf(entry);
    if (!key || questions.some((question) => question.key === key)) return;
    const id = await reader.eventId(key);
    if (id !== null) questions.push(...(await reader.eventsByIds([id])));
  };
  const gathered = async (source: MemoryEvent | null): Promise<NoteEvidence> => {
    for (const entry of [source, refersTo]) {
      await readQuestion(entry);
      // Prepared here, not inside the transaction the check runs in: it can be very long.
      if (entry) passagesOf(entry, questions);
    }
    const used = questions.filter(({ key }) =>
      [source, refersTo].some((entry) => entry && questionKeyOf(entry) === key),
    );
    return { source, refersTo, ...(used.length ? { questions: used } : {}) };
  };
  if (sourceId !== null && sourceId !== undefined) return gathered(byId(sourceId));

  // An entry the quotation is only a piece of: taken when no other holds it whole. An agreement is
  // not judged by that, and the newest is the one meant.
  const agreement = isBareAgreement(quote);
  let piece: MemoryEvent | null = null;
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
        await readQuestion(found);
        if (!holdsQuote(found, quote, questions)) continue;
        if (agreement || !isFragment(found, quote, questions)) return found;
        piece ??= found;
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
    (request.kind === "fact" ? await newest({ actors: OTHER_ACTORS }) : null) ??
    piece;
  return gathered(source);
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
  /** Only words of agreement or refusal, without what they answer. */
  | "bare_agreement"
  /** A short quotation that is only a piece of its sentence; `argument` says which of the two. */
  | "quote_fragment"
  /** The note rests on the person's words, and these are not hers. */
  | "person_words_needed"
  /** The words are older than the ones the note rests on. */
  | "older_source"
  /** The words are the very ones the note rests on, which cannot close it. */
  | "source_older"
  /** There is no such note in force or starting later, nor a past one that may still be changed. */
  | "no_such_note"
  /** Only a commitment can be done. */
  | "not_a_commitment"
  /** `argument` names the date, `value` is what was given. */
  | "date_invalid"
  | "until_before_from"
  | "until_past"
  | "due_before_from"
  | "due_missing"
  | "due_not_allowed"
  /** Consolidator: no entry named, or one that was not sent to it. */
  | "source_missing"
  | "source_not_sent"
  /** A note in force says the same: `note`. */
  | "duplicate_text"
  /**
   * These words are the source of a note that is no longer in force, or say the same and were not
   * said after it ended: `note`. For what the consolidator adds, the source of any note.
   */
  | "duplicate_source"
  /** Consolidator: the same answer already replaced or closed this note. */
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
  /**
   * The note the reason is about: the one asked for, one that holds the same words, or another
   * value of the same thing that the new note would have to end as well.
   */
  note?: MemoryNote;
}

/** What a replacement does to the notes besides the new one, once it is written. */
export interface NoteEffects {
  /** Closed before they started: the note replaced comes first when it is one, then by start. */
  cancelled: MemoryNote[];
  /** In force until now, besides the note replaced, and no longer. */
  givesWay: MemoryNote[];
  /** For a new note that starts later: what is in force right before, begun already or not. */
  holds: MemoryNote[];
  /** Scheduled values that will take the new note's place, by their start. */
  takesPlace: MemoryNote[];
}

export interface NotePlan {
  ok: true;
  /**
   * What to write, through `Registro.changeNotes`: the new note first, then the closures. Empty
   * when `existing` is given.
   */
  writes: NoteWrite[];
  /** The note this same call already wrote. */
  existing: MemoryNote | null;
  /** The note that is replaced or closed. */
  target: MemoryNote | null;
  /**
   * The status of `target` before this write: `later` when it had not started. `past` for one that
   * only the agent had closed, or that had ended with a change of its value still to start.
   */
  targetState: TargetState | null;
  /** Of a replacement only; null for the others. */
  effects: NoteEffects | null;
  /** Of a withdrawal: values of the same thing that are still to start, by their start. */
  toStart: MemoryNote[];
}

export type TargetState = "in_force" | "later" | "past";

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
  /** What was proposed, when the person only agreed to it. */
  refersToId?: number | null;
  refersToQuote?: string | null;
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

function isEntryId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** The entry a quotation is from, or why it cannot be taken. */
function checkedSource(
  request: Pick<NoteRequest, "quote" | "sourceId">,
  context: NoteContext,
): { ok: true; quote: string; source: MemoryEvent } | NoteRefusal {
  if (typeof request.quote !== "string") return refusal("quote_empty", { argument: "quote" });
  const quote = normalizeQuote(request.quote);
  const problem = quoteProblem(quote);
  if (problem) return refusal(problem, { argument: "quote" });
  const sourceId = request.sourceId ?? null;
  const { consolidator } = context;
  if (sourceId === null ? consolidator : !isEntryId(sourceId)) {
    return refusal("source_missing", { argument: "source_id" });
  }
  if (sourceId !== null && consolidator && !consolidator.sent.has(sourceId)) {
    return refusal("source_not_sent", { argument: "source_id" });
  }
  const { source, questions } = context.evidence;
  if (
    !source ||
    (sourceId !== null && source.id !== sourceId) ||
    !holdsQuote(source, quote, questions)
  ) {
    return refusal("quote_not_found", { argument: "quote" });
  }
  return { ok: true, quote, source };
}

let agreementWords: ReadonlySet<string> | null = null;

/** Whether a quotation only agrees or refuses: see NOTE_AGREEMENT_PHRASES. */
function isBareAgreement(quote: string): boolean {
  agreementWords ??= new Set(NOTE_AGREEMENT_PHRASES.flatMap((phrase) => plain(phrase).split(" ")));
  return plain(quote)
    .split(" ")
    .every((word) => agreementWords?.has(word));
}

/**
 * Whether the quotation says something by itself, and what it refers to, which an agreement by
 * the person needs. Gives all the sources of what is written.
 */
function checkedSupport(
  request: Pick<NoteRequest, "refersToId" | "refersToQuote">,
  quote: string,
  source: MemoryEvent,
  context: NoteContext,
): { ok: true; sources: NoteSourceInput[] } | NoteRefusal {
  const { evidence, consolidator } = context;
  const bare = isBareAgreement(quote);
  if (bare && consolidator) return refusal("bare_agreement", { argument: "quote" });
  if (!bare && isFragment(source, quote, evidence.questions)) {
    return refusal("quote_fragment", { argument: "quote" });
  }
  const statement: NoteSourceInput = { role: "statement", eventId: source.id, quote };
  const id = request.refersToId ?? null;
  const given =
    typeof request.refersToQuote === "string" && !request.refersToQuote.trim()
      ? null
      : (request.refersToQuote ?? null);
  if (id !== null && !isEntryId(id)) {
    return refusal("refers_to_not_found", { argument: "refers_to_id" });
  }
  if (given !== null && typeof given !== "string") {
    return refusal("refers_to_not_found", { argument: "refers_to_quote" });
  }
  if (id === null || given === null) {
    if (bare && basisOf(source) === "person") {
      return refusal("bare_agreement", { argument: "quote" });
    }
    if (id === null && given === null) return { ok: true, sources: [statement] };
    return refusal("refers_to_incomplete", {
      argument: id === null ? "refers_to_id" : "refers_to_quote",
    });
  }
  const referred = normalizeQuote(given);
  const problem = quoteProblem(referred);
  if (problem) return refusal(problem, { argument: "refers_to_quote" });
  const entry = evidence.refersTo;
  if (!entry || entry.id !== id || !holdsQuote(entry, referred, evidence.questions)) {
    return refusal("refers_to_not_found", { argument: "refers_to_quote" });
  }
  if (compareSaid(entry, source) >= 0) {
    return refusal("refers_to_not_before", { argument: "refers_to_id" });
  }
  if (isFragment(entry, referred, evidence.questions)) {
    return refusal("quote_fragment", { argument: "refers_to_quote" });
  }
  return { ok: true, sources: [statement, { role: "refers_to", eventId: id, quote: referred }] };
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
    if (value !== null && value !== undefined && typeof value !== "string") {
      return refusal("date_invalid", {
        argument,
        value: typeof value === "object" ? "" : String(value),
      });
    }
    if (date !== null && parseMemoryDate(date, zone, "from") === null) {
      return refusal("date_invalid", { argument, value: value ?? "" });
    }
  }
  const start = validFrom === null ? null : parseMemoryDate(validFrom, zone, "from");
  if (validUntil !== null) {
    const end = parseMemoryDate(validUntil, zone, "to") ?? 0;
    if (start !== null && end <= start) return refusal("until_before_from", { argument: "until" });
    if (end <= now) return refusal("until_past", { argument: "until" });
  }
  if (kind === "commitment" && due === null) return refusal("due_missing", { argument: "due" });
  if (kind !== "commitment" && due !== null) return refusal("due_not_allowed", { argument: "due" });
  if (due !== null && start !== null && (parseMemoryDate(due, zone, "to") ?? 0) <= start) {
    return refusal("due_before_from", { argument: "due" });
  }
  // From today, and begun: it holds from now on. Kept as a date it would be still to come on a
  // clock put right, or in a zone to the west.
  const today =
    validFrom !== null && (parseMemoryDate(validFrom.slice(0, 10), zone, "to") ?? 0) > now;
  const begun = today && start !== null && start <= now;
  return { ok: true, validFrom: begun ? null : validFrom, validUntil, due };
}

interface Target {
  note: MemoryNote;
  state: TargetState;
}

/**
 * The values of what a note is about that are still to start, by their start: those that will be
 * in its place, directly or through others, and its rivals.
 */
function stillToStart(
  note: MemoryNote,
  notes: readonly MemoryNote[],
  { now, zone }: Pick<NoteContext, "now" | "zone">,
): MemoryNote[] {
  const reading = new NoteReading(notes, zone);
  const statuses = noteStatuses(notes, now, zone);
  return notes
    .filter(
      (other) =>
        statuses.get(other.id)?.state === "later" &&
        (reading.replacesAtLast(other, note) || reading.areRivals(other, note)),
    )
    .sort(
      (left, right) =>
        reading.beginningOf(left).at - reading.beginningOf(right).at || left.id - right.id,
    );
}

/**
 * A note that can still be changed: in force, or starting later. Two past ones can as well. One is
 * replaced while a change of its value is still to start, for the new value would otherwise stand
 * beside that one. The other is a commitment that only the agent closed: the person's words, which
 * the caller checks, may still close it.
 */
function changeable(
  noteId: number,
  how: "replace" | "close",
  context: NoteContext,
): (Target & { ok: true }) | NoteRefusal {
  const note = context.notes.find(({ id }) => id === noteId);
  if (!note) return refusal("no_such_note", { argument: "note" });
  const status = noteStatuses(context.notes, context.now, context.zone).get(noteId);
  const past = isPast(status);
  const open =
    !past ||
    (how === "replace"
      ? stillToStart(note, withPlanned(context), context).length > 0
      : note.kind === "commitment" &&
        note.closure?.by === "agent" &&
        status?.state === note.closure.how);
  if (!open) return refusal("no_such_note", { argument: "note", note });
  const planned = context.consolidator?.planned ?? [];
  const taken =
    planned.some((write) =>
      write.type === "close" ? write.noteId === noteId : write.replaces.includes(noteId),
    ) ||
    (!past &&
      planned.length > 0 &&
      isPast(noteStatuses(withPlanned(context), context.now, context.zone).get(noteId)));
  if (taken) return refusal("note_taken", { argument: "note", note });
  return {
    ok: true,
    note,
    state: past ? "past" : status?.state === "later" ? "later" : "in_force",
  };
}

function isPast(status: NoteStatus | undefined): boolean {
  return status !== undefined && status.state !== "in_force" && status.state !== "later";
}

/**
 * Whether a closing takes the place of one that is there: the person's words of the agent's, and
 * nothing else of anything.
 */
export function closesOver(
  closing: Pick<NoteClosure, "by">,
  before: Pick<NoteClosure, "by">,
): boolean {
  return closing.by === "person" && before.by === "agent";
}

/** The notes as some writes will leave them. A new one gets the next id, as in the record. */
function afterWrites(notes: readonly MemoryNote[], writes: readonly NoteWrite[]): MemoryNote[] {
  const after = [...notes];
  let last = notes.reduce((highest, { id }) => Math.max(highest, id), 0);
  const sources = (write: NoteWrite, act: NoteSource["act"]): NoteSource[] =>
    write.sources.map((source) => ({ ...source, act, entry: null }));
  for (const write of writes) {
    if (write.type === "create") {
      const { type: _, ...fields } = write;
      last += 1;
      after.push({ ...fields, id: last, sources: sources(write, "create"), closure: null });
      continue;
    }
    const at = after.findIndex(({ id }) => id === write.noteId);
    const note = after[at];
    if (!note || (note.closure && !closesOver(write, note.closure))) continue;
    const { how, by, at: instant, turnId, runId } = write;
    after[at] = {
      ...note,
      closure: { how, by, at: instant, turnId, runId },
      sources: [...note.sources.filter(({ act }) => act !== "close"), ...sources(write, "close")],
    };
  }
  return after;
}

/** The notes with what earlier operations of the consolidator's answer will do to them. */
function withPlanned({ notes, consolidator }: NoteContext): readonly MemoryNote[] {
  return consolidator?.planned?.length ? afterWrites(notes, consolidator.planned) : notes;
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
  const order = compareSaid(source, statement.entry);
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
function overlap({ source, questions }: NoteEvidence, quote: string, other: string): boolean {
  if (!source) return false;
  if (quote.includes(other) || other.includes(quote)) return true;
  return passagesOf(source, questions).some((passage) => {
    const others = placesIn(passage, other);
    let next = 0;
    // Both lists are in order: one pass over the two.
    return placesIn(passage, quote).some((at) => {
      while (next < others.length && others[next] + other.length <= at) next += 1;
      return next < others.length && others[next] < at + quote.length;
    });
  });
}

/** Whether one of two quotations holds the other, whatever their case and the signs around them. */
function sameWords(left: string, right: string): boolean {
  const [a, b] = [left, right].map((quote) =>
    normalizeQuote(quote)
      .toLowerCase()
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu, ""),
  );
  return placesOf(a, b, 1).length > 0 || placesOf(b, a, 1).length > 0;
}

/** What the words a note rests on say: of an agreement, which says nothing itself, its object. */
function contentOf(sources: readonly NoteSourceInput[]): string | null {
  const quoteOf = (role: NoteSourceRole) => sources.find((one) => one.role === role)?.quote ?? null;
  const statement = quoteOf("statement");
  return statement !== null && isBareAgreement(statement) ? quoteOf("refers_to") : statement;
}

/**
 * Tells of each note whether an entry was said after everything that ended it: the words of each
 * note that took its place, and the day that one was to start; the words that closed it, or the
 * closing itself when it had none; and the end of its dates. Words said before that are about the
 * value as it was. `validFrom` is the start of the new note that these words are to give.
 */
function endsBefore(
  source: MemoryEvent,
  validFrom: string | null,
  notes: readonly MemoryNote[],
  { now, zone }: Pick<NoteContext, "now" | "zone">,
): (note: MemoryNote) => boolean {
  const reading = new NoteReading(notes, zone);
  // One that the same answer plans, or that the record no longer has, is known by its id only.
  const order = ({ entry, eventId }: NoteSource) =>
    entry ? compareSaid(source, entry) : source.id - eventId;
  // A note that is still to start makes nothing current now: it is one more change, which she can
  // have announced before the day of the one in between, in the same message as that one, or before
  // the last day of the value it gives again.
  const starts = validFrom === null ? null : reading.instantOf(validFrom, "from");
  const isChangeToCome = starts !== null && starts > now;
  // The notes that took a place and that the entry does not come after, by their words or by their
  // day. Looked for once: a long history has many past notes of one sentence.
  const newer: { other: MemoryNote; again: string | null }[] = [];
  for (const other of notes) {
    if (!other.replaces.length || !reading.hasBegun(other, now)) continue;
    // Until its day the old value was still right, so words said before it are about that one. The
    // day counts too when the change was only noted after it.
    const start = other.validFrom === null ? null : reading.instantOf(other.validFrom, "from");
    const statement = statementOf(other);
    if (!isChangeToCome && start !== null && start <= now && source.at < start) {
      newer.push({ other, again: null });
    } else if (statement) {
      const said = order(statement);
      if (said < 0) newer.push({ other, again: null });
      else if (said === 0 && !isChangeToCome) {
        newer.push({ other, again: normalizeQuote(statement.quote) });
      }
    }
  }
  return (note) => {
    for (const { other, again } of newer) {
      const ended =
        reading.replacesAtLast(other, note) ||
        (reading.areRivals(other, note) && reading.isLater(other, note));
      if (!ended) continue;
      // The words that gave the value again are not a correction of it.
      const before = normalizeQuote(statementOf(note)?.quote ?? "");
      if (again === null || !placesOf(again, before, 1).length) return false;
    }
    if (note.closure) {
      const words = note.sources.find(({ act, role }) => act === "close" && role === "statement");
      const after =
        words && (words.entry || words.quote) ? order(words) > 0 : source.at > note.closure.at;
      if (!after) return false;
    }
    if (note.kind === "commitment" || note.validUntil === null || isChangeToCome) return true;
    const end = reading.instantOf(note.validUntil, "to");
    return end === null || end > now || source.at >= end;
  };
}

/**
 * A past note whose value these words would bring back: another mention of what it rests on, in any
 * entry that was not said after it ended.
 */
function saidBefore(
  source: MemoryEvent,
  { sources, validFrom }: Pick<NoteCreation, "sources" | "validFrom">,
  notes: readonly MemoryNote[],
  statuses: ReadonlyMap<number, NoteStatus>,
  context: NoteContext,
): MemoryNote | null {
  const content = contentOf(sources);
  if (content === null) return null;
  const endedBefore = endsBefore(source, validFrom, notes, context);
  const found = notes.find((note) => {
    if (!isPast(statuses.get(note.id)) || statementOf(note)?.eventId === source.id) return false;
    const before = contentOf(note.sources.filter(({ act }) => act === "create"));
    return before !== null && sameWords(content, before) && !endedBefore(note);
  });
  return found ?? null;
}

/**
 * What a new note may not repeat: words that are the source of a note no longer in force, there or
 * in an entry said before it ended, for a value that left comes back only when the person says it
 * again; and, for one that replaces nothing, a note in force, dates included. A replacement of a
 * note that still holds may always quote the sentence that note rests on, to word it better.
 */
function repeated(
  creation: Pick<NoteCreation, "kind" | "text" | "validFrom" | "validUntil" | "due" | "sources">,
  source: MemoryEvent,
  target: Target | null,
  context: NoteContext,
): NoteRefusal | null {
  const quote = statementQuote(creation.sources);
  const notes = withPlanned(context);
  const statuses = noteStatuses(notes, context.now, context.zone);
  const own = target && target.state !== "past" ? statementOf(target.note) : null;
  const kept = own?.eventId === source.id ? normalizeQuote(own.quote) : null;
  if (kept !== null && placesOf(quote, kept, 1).length) return null;
  const left =
    notes.find((note) => {
      const statement = statementOf(note);
      if (statement?.eventId !== source.id || !isPast(statuses.get(note.id))) return false;
      const words = normalizeQuote(statement.quote);
      if (!overlap(context.evidence, quote, words)) return false;
      // More of the target's own sentence, which these earlier words are only a part of.
      return !(
        kept !== null &&
        placesOf(words, kept, 1).length &&
        overlap(context.evidence, quote, kept)
      );
    }) ?? saidBefore(source, creation, notes, statuses, context);
  if (left) return refusal("duplicate_source", { argument: "quote", note: left });
  if (target) return null;
  const same = notes.find(
    (note) =>
      statuses.get(note.id)?.state === "in_force" &&
      note.kind === creation.kind &&
      note.validFrom === creation.validFrom &&
      note.validUntil === creation.validUntil &&
      note.due === creation.due &&
      sameText(note.text, creation.text),
  );
  return same ? refusal("duplicate_text", { argument: "text", note: same }) : null;
}

function statementQuote(sources: readonly NoteSourceInput[]): string {
  return sources.find(({ role }) => role === "statement")?.quote ?? "";
}

/** What the consolidator may not add: what a note says already, or drew from the same words. */
function duplicate(
  creation: Pick<NoteCreation, "text" | "validFrom" | "sources">,
  source: MemoryEvent,
  context: NoteContext,
): NoteRefusal | null {
  const { text, sources } = creation;
  const quote = statementQuote(sources);
  const planned = (context.consolidator?.planned ?? []).filter((write) => write.type === "create");
  const said = [...notesInForce(context.notes, context.now, context.zone), ...planned];
  if (said.some((note) => sameText(note.text, text))) return refusal("duplicate_text");
  const rests = [
    ...context.notes.flatMap((note) => note.sources.filter(({ act }) => act === "create")),
    ...planned.flatMap((write) => write.sources),
  ];
  const drawn = rests.some(
    (other) =>
      other.eventId === source.id && overlap(context.evidence, quote, normalizeQuote(other.quote)),
  );
  if (drawn) return refusal("duplicate_source");
  const notes = withPlanned(context);
  const statuses = noteStatuses(notes, context.now, context.zone);
  const left = saidBefore(source, creation, notes, statuses, context);
  return left ? refusal("duplicate_source", { note: left }) : null;
}

/** A character that shows: not white space, a control or format character, or a filler. */
const VISIBLE = /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;

function planCreation(
  request: NoteRequest,
  context: NoteContext,
  target: Target | null,
): NoteOutcome {
  const kind = request.kind ?? target?.note.kind ?? "decision";
  if (!NOTE_KINDS.includes(kind)) return refusal("kind_invalid", { argument: "kind" });
  if (typeof request.text !== "string") return refusal("text_empty", { argument: "text" });
  // Control characters too: a note is always one line, wherever it is shown.
  const text = asStored(request.text.replace(/[\s\p{Cc}]+/gu, " ").trim());
  if (!VISIBLE.test(text)) return refusal("text_empty", { argument: "text" });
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
  const support = checkedSupport(request, quote, source, context);
  if (!support.ok) return support;

  let replaces: number[] = [];
  if (target) {
    // One that never started leaves in force what it would have replaced: that goes with it.
    const begun = new NoteReading(context.notes, context.zone).hasBegun(target.note, context.now);
    const inherited = begun ? [] : target.note.replaces;
    replaces = [...new Set([target.note.id, ...inherited])].sort((left, right) => left - right);
  }
  const creation: NoteCreation = {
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
    sources: support.sources,
    replaces,
  };
  const refused =
    consolidator && !target
      ? duplicate(creation, source, context)
      : repeated(creation, source, target, context);
  if (refused) return refused;
  const plan = {
    ok: true as const,
    existing: null,
    target: target?.note ?? null,
    targetState: target?.state ?? null,
    toStart: [],
  } satisfies Partial<NotePlan>;
  if (!target) return { ...plan, writes: [creation], effects: null };

  const rivals = checkedRivals(creation, source, context);
  if (!rivals.ok) return rivals;
  const closures = [...(target.state === "later" ? [target.note] : []), ...rivals.cancelled].map(
    ({ id }) => closureOf(id, "withdrawn", closerOf(source), support.sources, context),
  );
  const after = afterWrites(withPlanned(context), [creation, ...closures]);
  return {
    ...plan,
    writes: [creation, ...closures],
    effects: effectsOf(
      after,
      rivals.newId,
      target.note.id,
      new Set(closures.map(({ noteId }) => noteId)),
      noteStatuses(withPlanned(context), context.now, context.zone),
      context,
    ),
  };
}

/**
 * The other values already given for what a new note is about, `40 from January` when it says `38
 * now`. Those it will take over from must accept its words as the note it replaces does. Closed at
 * once are the one that would start at the same instant, for the last said wins, and one that would
 * take the place of the person's words on something else's.
 */
function checkedRivals(
  creation: NoteCreation,
  source: MemoryEvent,
  context: NoteContext,
): { ok: true; newId: number; cancelled: MemoryNote[] } | NoteRefusal {
  const before = withPlanned(context);
  const after = afterWrites(before, [creation]);
  const written = after[after.length - 1];
  const reading = new NoteReading(after, context.zone);
  const statuses = noteStatuses(before, context.now, context.zone);
  const { at, scheduled } = reading.beginningOf(written);
  const cancelled: MemoryNote[] = [];
  for (const rival of before) {
    if (isPast(statuses.get(rival.id)) || !reading.areRivals(written, rival)) continue;
    if (reading.isLater(written, rival)) {
      const refused = mayChange(rival, source, Boolean(context.consolidator));
      if (refused) return refused;
      const start = reading.beginningOf(rival);
      if (!scheduled || !start.scheduled || start.at !== at) continue;
    } else if (rival.basis === "person" || creation.basis !== "person") {
      continue;
    }
    // One that the same answer plans has no id yet to be closed by.
    if (!context.notes.some(({ id }) => id === rival.id)) {
      return refusal("note_taken", { argument: "note", note: rival });
    }
    cancelled.push(rival);
  }
  return { ok: true, newId: written.id, cancelled };
}

/** What a replacement did, read from the notes it leaves and from what they were before it. */
function effectsOf(
  after: readonly MemoryNote[],
  newId: number,
  targetId: number,
  closed: ReadonlySet<number>,
  before: ReadonlyMap<number, NoteStatus>,
  { now, zone }: Pick<NoteContext, "now" | "zone">,
): NoteEffects {
  const reading = new NoteReading(after, zone);
  const byStart = (left: MemoryNote, right: MemoryNote) =>
    reading.beginningOf(left).at - reading.beginningOf(right).at || left.id - right.id;
  const written = after.find(({ id }) => id === newId);
  if (!written) return { cancelled: [], givesWay: [], holds: [], takesPlace: [] };
  const statuses = noteStatuses(after, now, zone);
  const endedByNew = (status: NoteStatus | undefined) =>
    status?.state === "replaced" && status.replacedBy === newId;
  const holds: MemoryNote[] = [];
  if (statuses.get(newId)?.state === "later") {
    const start = reading.beginningOf(written).at;
    const [until, then] = [start - 1, start].map((instant) => noteStatuses(after, instant, zone));
    holds.push(
      ...after.filter(({ id }) => until.get(id)?.state === "in_force" && endedByNew(then.get(id))),
    );
  }
  return {
    cancelled: after
      .filter(({ id }) => closed.has(id))
      .sort(
        (left, right) =>
          Number(right.id === targetId) - Number(left.id === targetId) || byStart(left, right),
      ),
    givesWay: after.filter(
      ({ id }) =>
        id !== targetId &&
        !closed.has(id) &&
        endedByNew(statuses.get(id)) &&
        !isPast(before.get(id)),
    ),
    holds: holds.sort(byStart),
    takesPlace: after
      .filter(
        (note) =>
          statuses.get(note.id)?.state === "later" &&
          reading.areRivals(note, written) &&
          reading.isLater(note, written),
      )
      .sort(byStart),
  };
}

/** The same call again: its note is there, and what it asked for is done. */
function alreadyWritten(context: NoteContext, targetId: number | null): NotePlan | null {
  const { notes, key } = context;
  const existing = notes.find((note) => note.key === key);
  if (!existing) return null;
  const from = statementOf(existing);
  // What the call closed with its note: at the same instant, in the same turn, on the same words.
  const closed = notes.filter(
    ({ closure, sources }) =>
      closure?.how === "withdrawn" &&
      closure.at === existing.knownAt &&
      closure.turnId === existing.turnId &&
      closure.runId === existing.runId &&
      sources.some(
        ({ act, eventId, quote }) =>
          act === "close" && eventId === from?.eventId && quote === from.quote,
      ),
  );
  const ids = new Set(closed.map(({ id }) => id));
  // As the notes were when the call was first made, to name again only what it ended.
  const before = () =>
    noteStatuses(
      notes
        .filter(({ id }) => id < existing.id)
        .map((note) =>
          ids.has(note.id) || (note.closure && note.closure.at > existing.knownAt)
            ? { ...note, closure: null }
            : note,
        ),
      existing.knownAt,
      context.zone,
    );
  return {
    ok: true,
    writes: [],
    existing,
    target: null,
    targetState: null,
    effects:
      targetId === null ? null : effectsOf(notes, existing.id, targetId, ids, before(), context),
    toStart: [],
  };
}

/** Whether a new note may be written, and what to write. */
export function planNote(request: NoteRequest, context: NoteContext): NoteOutcome {
  return alreadyWritten(context, null) ?? planCreation(request, context, null);
}

/** Whether a note may take the place of another, and what to write. */
export function planReplace(request: NoteReplaceRequest, context: NoteContext): NoteOutcome {
  const written = alreadyWritten(context, request.noteId);
  if (written) return written;
  const target = changeable(request.noteId, "replace", context);
  return target.ok ? planCreation(request, context, target) : target;
}

function closerOf(source: MemoryEvent): NoteCloser {
  return basisOf(source) === "person" ? "person" : "agent";
}

function closureOf(
  noteId: number,
  how: NoteClosing,
  by: NoteCloser,
  sources: NoteSourceInput[],
  { now, turnId = null, runId = null }: NoteContext,
): NoteClosureWrite {
  return { type: "close", noteId, how, by, at: now, turnId, runId, sources };
}

/** Whether a quotation shares words with the sentence the note itself rests on. */
function quotesItsOwnSource(
  note: MemoryNote,
  source: MemoryEvent,
  quote: string,
  evidence: NoteEvidence,
): boolean {
  const statement = statementOf(note);
  return (
    statement?.eventId === source.id && overlap(evidence, quote, normalizeQuote(statement.quote))
  );
}

function closing(
  target: Target,
  how: NoteClosing,
  by: NoteCloser,
  sources: NoteSourceInput[],
  context: NoteContext,
): NotePlan {
  // One that the agent had closed ended then: closed later, it could have begun meanwhile, and
  // would end what it was to replace.
  const at = Math.min(context.now, target.note.closure?.at ?? context.now);
  const write = { ...closureOf(target.note.id, how, by, sources, context), at };
  return {
    ok: true,
    writes: [write],
    existing: null,
    target: target.note,
    targetState: target.state,
    effects: null,
    toStart:
      how === "withdrawn"
        ? stillToStart(target.note, afterWrites(withPlanned(context), [write]), context)
        : [],
  };
}

/** Whether a note may be taken out of the notebook, and what to write. */
export function planWithdraw(request: NoteWithdrawRequest, context: NoteContext): NoteOutcome {
  const target = changeable(request.noteId, "close", context);
  if (!target.ok) return target;
  const checked = checkedSource(request, context);
  if (!checked.ok) return checked;
  const { quote, source } = checked;
  if (target.state === "past" && basisOf(source) !== "person") {
    return refusal("no_such_note", { argument: "note", note: target.note });
  }
  const refused = mayChange(target.note, source, Boolean(context.consolidator));
  if (refused) return refused;
  if (quotesItsOwnSource(target.note, source, quote, context.evidence)) {
    return refusal("source_older", { argument: "quote", note: target.note });
  }
  const support = checkedSupport(request, quote, source, context);
  if (!support.ok) return support;
  return closing(target, "withdrawn", closerOf(source), support.sources, context);
}

/**
 * Whether a commitment may be marked done, and what to write. Closed by the person only when the
 * quotation is hers, says something by itself and is not older than the commitment. Any other
 * quotation, one that is not in the record included, proves nothing: it is then the agent that says
 * so, in the call itself. The sentence that made the commitment is refused, for it says the opposite.
 */
export function planDone(request: NoteDoneRequest, context: NoteContext): NoteOutcome {
  const target = changeable(request.noteId, "close", context);
  if (!target.ok) return target;
  const { note } = target;
  if (note.kind !== "commitment") {
    return refusal("not_a_commitment", { argument: "note", note });
  }
  if (typeof (request.quote ?? "") !== "string") {
    return refusal("quote_empty", { argument: "quote" });
  }
  const { source, questions } = context.evidence;
  const quote = normalizeQuote(request.quote ?? "");
  const statement = statementOf(note)?.entry;
  const speaks =
    source !== null &&
    quoteProblem(quote) === null &&
    holdsQuote(source, quote, questions) &&
    !isBareAgreement(quote) &&
    !isFragment(source, quote, questions);
  if (speaks && quotesItsOwnSource(note, source, quote, context.evidence)) {
    return refusal("source_older", { argument: "quote", note });
  }
  const said =
    speaks && basisOf(source) === "person" && (!statement || compareSaid(source, statement) >= 0);
  // What the agent closed already, only the person's words close again.
  if (target.state === "past" && !said) return refusal("no_such_note", { argument: "note", note });
  const [by, from] = said
    ? (["person", { eventId: source.id, quote }] as const)
    : (["agent", { eventId: request.callEventId, quote: "" }] as const);
  return closing(target, "done", by, [{ role: "statement", ...from }], context);
}
