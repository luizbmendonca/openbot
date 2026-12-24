import { isRecord } from "../protocol";
import { isTimeZone, systemTimeZone } from "./clock";
import {
  gatherEvidence,
  type MemoryNote,
  NOTE_KINDS,
  NOTE_QUOTE_CHARS,
  NOTE_TEXT_CHARS,
  type NoteEvidence,
  type NoteKind,
  type NoteOutcome,
  type NoteRefusal,
  type NoteRequest,
  noteStatuses,
  parseNoteId,
  planDone,
  planNote,
  planReplace,
  planWithdraw,
  toolNoteKey,
} from "./notebook";
import {
  clippedText,
  noteEndingOn,
  noteLine,
  noteOneLine,
  shownNoteDate,
  whoSaid,
} from "./notebook-block";
// Types only: ./registro loads node:sqlite, and this file must load where that cannot.
import type { Registro } from "./registro";

/**
 * The notebook tools: what an agent calls to note, correct, withdraw, close and list. This file
 * declares the five tools, reads their arguments, has the rules of ./notebook decide, writes
 * through a Registro and words the answer. The caller decides whose notebook it is; no argument
 * can name another agent.
 *
 * Nothing here throws. A refusal and a notebook that cannot be used get a text that says so, with
 * `success: false`, and the turn goes on. "Nothing was noted" is only said when nothing was.
 */

/** The namespace of the notebook tools: `bastion_notebook.note` and the others. */
export const BASTION_NOTEBOOK_NAMESPACE = "bastion_notebook";

export const NOTEBOOK_TOOL_NAMES = ["note", "replace", "withdraw", "done", "list"] as const;
export type NotebookToolName = (typeof NOTEBOOK_TOOL_NAMES)[number];

export const NOTE_LISTS = ["current", "past", "all"] as const;
export type NoteList = (typeof NOTE_LISTS)[number];

/** The longest a call takes, from the moment it is made. */
export const NOTEBOOK_TOOL_TIMEOUT_MS = 10_000;

/** No answer is longer than this, in UTF-16 code units. */
export const NOTEBOOK_OUTPUT_MAX_CHARS = 24_000;

/** What a notebook tool answers when the notebook cannot be read or written. */
export const NOTEBOOK_TOOL_UNAVAILABLE_TEXT =
  "Your notebook is unavailable right now. Nothing was noted. Tell the person so; the conversation can go on.";

// --- Declarations --------------------------------------------------------------------------------

const DATE_SHAPES = "YYYY-MM-DD or YYYY-MM-DDTHH:mm";
const LOCAL_TIME = "Local time, in the time zone of the [Bastion clock] line.";
const ENTRY_ID = "the number after # in a search or timeline line";

const string = (description: string) => ({ type: "string", description }) as const;
const SOURCE_ID = {
  type: "integer",
  description: `The entry of the record the quotation is in: ${ENTRY_ID}. Omit it for something said recently in this conversation.`,
} as const;
const NOTE_ID = string("The note's id, as its line shows it: n3.");

const REFERS_TO = {
  refers_to_id: {
    type: "integer",
    description: `When the person only agreed: the entry that holds what they agreed to, ${ENTRY_ID}. Pass it with refers_to_quote.`,
  },
  refers_to_quote: string(
    "When the person only agreed: the exact sentence they agreed to, copied word for word from the entry refers_to_id names.",
  ),
} as const;

const noteProperties = (kindWhenOmitted: string) =>
  ({
    text: string(
      `What to remember, in one short sentence of at most ${NOTE_TEXT_CHARS} characters that can be understood on its own. Write a day as its date, never as "today" or "tomorrow".`,
    ),
    quote: string(
      `The exact sentence the note comes from, copied word for word from this conversation, at most ${NOTE_QUOTE_CHARS} characters.`,
    ),
    kind: {
      type: "string",
      enum: NOTE_KINDS,
      description: `decision (only the person's own words), fact or commitment. ${kindWhenOmitted}`,
    },
    source_id: SOURCE_ID,
    ...REFERS_TO,
    from: string(
      `The first day or minute the note holds, as ${DATE_SHAPES}. ${LOCAL_TIME} Omit it when the person gave none.`,
    ),
    until: string(
      `The last day or minute the note holds, included, as ${DATE_SHAPES} in the same local time. A day without time counts until the end of that day. Omit it when the person gave none.`,
    ),
    due: string(
      `Only for a commitment, which always needs it: the day or minute it is promised for, as ${DATE_SHAPES} in the same local time.`,
    ),
  }) as const;

/**
 * The tools as they go into a session's `dynamicTools`, beside Bastion's other namespaces. Only the
 * tool descriptions reach every provider, so each says by itself when to use it.
 */
export const BASTION_NOTEBOOK_DYNAMIC_TOOLS = {
  type: "namespace",
  name: BASTION_NOTEBOOK_NAMESPACE,
  description:
    "This agent's own small notebook, kept by Bastion: decisions, facts and commitments that must stay remembered, each with the exact sentence it comes from.",
  tools: [
    {
      type: "function",
      name: "note",
      description:
        "Write a short note in this agent's notebook, so that it stays remembered after a compaction, a restart or a change of model. Use it in the same turn when the person asks you to remember something or fixes a value, a rule or a preference, and when they ask to be reminded of something on a day: note that as a commitment here even if you also set a reminder with another tool, because Bastion tells you of what is in this notebook on its day. quote is the exact sentence the note comes from, copied from this conversation; Bastion checks it against its record and refuses it if it is not there. kind: decision (only the person's own words), fact (anything else worth keeping, with its source) or commitment (something to do or to be reminded of on a date, with due). If the person only agreed (\"yes, do that\"), quote their words and give what they agreed to in refers_to_id and refers_to_quote. Afterwards tell the person what you noted.",
      inputSchema: {
        type: "object",
        properties: noteProperties("decision when omitted."),
        required: ["text", "quote"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "replace",
      description:
        "Replace a note when its value changed: the old one leaves the notebook and stays readable as past. note is its id (n3). quote is the exact new sentence. Only the person's own words can replace something the person said. Use it as soon as the person states a new value, even if they do not ask you to note it.",
      inputSchema: {
        type: "object",
        properties: {
          note: NOTE_ID,
          ...noteProperties("The kind of the note it replaces when omitted."),
        },
        required: ["note", "text", "quote"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "withdraw",
      description:
        "Take a note out of the notebook because the person said it no longer holds, or cancelled a commitment. quote is their exact sentence. If the person only agreed when you proposed to drop it, quote their words and give your proposal in refers_to_id and refers_to_quote.",
      inputSchema: {
        type: "object",
        properties: {
          note: NOTE_ID,
          quote: string(
            "The exact sentence that takes it out, copied word for word from this conversation.",
          ),
          source_id: SOURCE_ID,
          ...REFERS_TO,
        },
        required: ["note", "quote"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "done",
      description: "Mark a commitment as done, once it is.",
      inputSchema: {
        type: "object",
        properties: {
          note: NOTE_ID,
          quote: string(
            "The person's exact sentence when they said it is done, copied word for word. Omit it when they did not.",
          ),
          source_id: SOURCE_ID,
        },
        required: ["note"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "list",
      description:
        "List this agent's notes with their full source sentences and dates. include: current (in force now or starting later), past (replaced, withdrawn, expired or done: never current) or all. query keeps the notes that contain these words.",
      inputSchema: {
        type: "object",
        properties: {
          include: {
            type: "string",
            enum: NOTE_LISTS,
            description: "Which notes to list: current when omitted.",
          },
          query: string(
            "Words a note or its source sentence must contain, all of them. Case and accents do not matter. Omit it for every note.",
          ),
        },
        required: [],
        additionalProperties: false,
      },
    },
  ],
} as const;

/** Whether a tool call is for a notebook tool, whatever its tool name. */
export function isNotebookToolCall(call: { namespace: string | null }): boolean {
  return call?.namespace === BASTION_NOTEBOOK_NAMESPACE;
}

// --- What a call needs and gives -----------------------------------------------------------------

/** What the tools ask of an agent's record. */
export type NotebookToolRegistro = Pick<
  Registro,
  "notes" | "changeNotes" | "eventsByIds" | "recentEvents" | "eventId"
>;

export interface NotebookToolContext {
  /**
   * The record of the agent that called: the caller chooses it, no argument can. Null when it
   * cannot be had. A promise may be given, one that also waits for what is captured to be written;
   * the wait counts in the time limit, and a rejection counts as no record.
   */
  registro: NotebookToolRegistro | null | PromiseLike<NotebookToolRegistro | null>;
  /** The service's clock, in epoch milliseconds. */
  now: () => number;
  /** The IANA time zone that dates are read and shown in. */
  timeZone: string;
  turnId: string;
  callId: string;
  /**
   * The id of the record's entry of this very call, the source of a `done` that does not quote the
   * person. Only `done` looks at it; null when there is none.
   */
  callEventId?: number | null | PromiseLike<number | null>;
  /** NOTEBOOK_TOOL_TIMEOUT_MS when absent. */
  timeoutMs?: number;
  /** NOTEBOOK_OUTPUT_MAX_CHARS when absent. For tests. */
  maxChars?: number;
}

export interface NotebookToolOutcome {
  /** False for a refusal and for a notebook that cannot be used. */
  success: boolean;
  /** What the agent gets. */
  text: string;
  /**
   * What cannot be used, when the text is the unavailable one: the whole record, or only the
   * notebook in it. Null otherwise, and for a call that ran out of time or failed in this code.
   */
  unavailable: "record" | "notebook" | null;
  /**
   * For a log line, never a private text: why the notebook was unavailable (the error's code,
   * `no_record`, `no_call_entry`, `timeout` or `internal`), or the reason code of a refusal by the
   * rules. Null for an answer, and for arguments that could not be read.
   */
  code: string | null;
}

/** A call that ends here, with this answer: thrown and caught inside this file only. */
class Ended {
  constructor(readonly outcome: NotebookToolOutcome) {}
}

/** An argument that cannot be used: `text` says which and why, after the tool's own beginning. */
class BadArgument {
  constructor(
    readonly text: string,
    readonly code: string | null = null,
  ) {}
}

/** How the answer to a bad argument begins, by tool. */
const NOTHING_DONE: Record<NotebookToolName, string> = {
  note: "Nothing was noted",
  replace: "Nothing was noted",
  withdraw: "Nothing was changed",
  done: "Nothing was changed",
  list: "Nothing was listed",
};

const answer = (text: string): NotebookToolOutcome => ({
  success: true,
  text,
  unavailable: null,
  code: null,
});
const refusedOutcome = (text: string, code: string | null = null): NotebookToolOutcome => ({
  success: false,
  text,
  unavailable: null,
  code,
});
const unusable = (
  code: string,
  unavailable: NotebookToolOutcome["unavailable"] = null,
): NotebookToolOutcome => ({
  success: false,
  text: NOTEBOOK_TOOL_UNAVAILABLE_TEXT,
  unavailable,
  code,
});

/** The outcome of an error of the record, known by its name: its class cannot be imported here. */
function failed(error: unknown): NotebookToolOutcome {
  if (error instanceof Ended) return error.outcome;
  const name = isRecord(error) ? error.name : null;
  if (name !== "MemoryUnavailableError" && name !== "NotebookUnavailableError") {
    return unusable("internal");
  }
  const code = isRecord(error) && typeof error.code === "string" ? error.code : "unavailable";
  return unusable(code, name === "NotebookUnavailableError" ? "notebook" : "record");
}

interface Environment {
  registro: NotebookToolRegistro;
  context: NotebookToolContext;
  now: () => number;
  zone: string;
  /** The time is up: nothing may begin to be written any more. */
  late: () => boolean;
  /** Called as the write begins. From then on the answer is what came of it, however late. */
  begin: () => void;
}

/**
 * Answers a call to a notebook tool: `tool` is one of NOTEBOOK_TOOL_NAMES, `args` what the agent
 * passed. Never throws and never rejects.
 */
export async function runNotebookTool(
  tool: string,
  args: unknown,
  context: NotebookToolContext,
): Promise<NotebookToolOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const limit = context.timeoutMs ?? NOTEBOOK_TOOL_TIMEOUT_MS;
    const started = performance.now();
    let up = false;
    let writing = false;
    const work = answerCall(tool, args, context, {
      late: () => up || performance.now() - started >= limit,
      begin: () => {
        writing = true;
      },
    }).catch(failed);
    const timeout = new Promise<NotebookToolOutcome>((resolve) => {
      timer = setTimeout(() => {
        up = true;
        if (!writing) resolve(unusable("timeout"));
      }, limit);
    });
    return await Promise.race([work, timeout]);
  } catch (error) {
    return failed(error);
  } finally {
    clearTimeout(timer);
  }
}

async function answerCall(
  tool: string,
  args: unknown,
  context: NotebookToolContext,
  time: Pick<Environment, "late" | "begin">,
): Promise<NotebookToolOutcome> {
  // Taken up before anything else, so a promise that rejects is never left without a handler.
  const record = Promise.resolve(context.registro).then(
    (registro) => ({ registro, failure: unusable("no_record", "record") }),
    (error: unknown) => {
      const failure = failed(error);
      return {
        registro: null,
        failure: failure.unavailable ? failure : unusable("no_record", "record"),
      };
    },
  );
  const callEventId = Promise.resolve(context.callEventId ?? null).catch(() => null);
  if (typeof tool !== "string" || !Object.hasOwn(TOOLS, tool)) {
    return refusedOutcome(
      `Unknown notebook tool "${shown(tool)}". The notebook tools are note, replace, withdraw, done and list.`,
    );
  }
  const name = tool as NotebookToolName;
  let ignored: string | null = null;
  let outcome: NotebookToolOutcome;
  try {
    const { values, ...read } = readArguments(name, args);
    ignored = read.ignored;
    const call = TOOLS[name](values);
    const { registro, failure } = await record;
    if (!registro) return failure;
    outcome = await call(
      {
        registro,
        context,
        now: () => readClock(context.now),
        zone: isTimeZone(context.timeZone) ? context.timeZone : systemTimeZone(),
        ...time,
      },
      callEventId,
    );
  } catch (error) {
    outcome =
      error instanceof BadArgument
        ? refusedOutcome(`${NOTHING_DONE[name]}: ${error.text}`, error.code)
        : failed(error);
  }
  return ignored && outcome.text !== NOTEBOOK_TOOL_UNAVAILABLE_TEXT
    ? { ...outcome, text: `${outcome.text}\n${ignored}` }
    : outcome;
}

function readClock(now: () => number): number {
  try {
    const value = Number(now());
    if (Number.isFinite(value)) return value;
  } catch {
    // A clock that fails is no reason to lose a note.
  }
  return Date.now();
}

// --- Arguments -----------------------------------------------------------------------------------

type Values = Record<string, unknown>;

const PARAMETERS = Object.fromEntries(
  BASTION_NOTEBOOK_DYNAMIC_TOOLS.tools.map(({ name, inputSchema }) => [
    name,
    Object.keys(inputSchema.properties),
  ]),
) as Record<NotebookToolName, string[]>;

/** A value an agent passed, as it is named back in a text: on one line and short. */
function shown(value: unknown, limit = 60): string {
  let text: string;
  try {
    text = typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
  } catch {
    text = "?";
  }
  return clippedText(noteOneLine(String(text)), limit);
}

const IGNORED_NAMES_SHOWN = 6;

/**
 * The arguments of a call. Some providers hand them over as JSON text. One that is no parameter of
 * the tool has no effect, and the answer's last line says so: a date under a wrong name would
 * otherwise seem to be noted.
 */
function readArguments(
  tool: NotebookToolName,
  args: unknown,
): { values: Values; ignored: string | null } {
  const parameters = PARAMETERS[tool];
  let values: unknown = args ?? {};
  if (typeof values === "string") {
    try {
      values = values.trim() ? JSON.parse(values) : {};
    } catch {
      values = null;
    }
  }
  if (!isRecord(values)) {
    throw new BadArgument(
      `invalid arguments. Pass an object with the parameters of ${tool}: ${parameters.join(", ")}.`,
    );
  }
  const unknown = Object.keys(values).filter((name) => !parameters.includes(name));
  const names = unknown.slice(0, IGNORED_NAMES_SHOWN).map((name) => shown(name, 30));
  if (unknown.length > names.length) names.push(`${unknown.length - names.length} more`);
  return {
    values,
    ignored: unknown.length
      ? `Ignored, not parameters of ${tool}: ${names.join(", ")}. The notebook tools work on this agent's own notebook only.`
      : null,
  };
}

/** `<argument> <what is wrong>.` */
function badArgument(argument: string, wrong: string, code: string | null = null): BadArgument {
  return new BadArgument(`${argument} ${wrong}.`, code);
}

/** An argument left out: absent, null or a text without anything in it. */
function isAbsent(value: unknown): boolean {
  return (
    value === undefined || value === null || (typeof value === "string" && value.trim() === "")
  );
}

function readText(values: Values, name: string): string | null {
  const value = values[name];
  if (isAbsent(value)) return null;
  if (typeof value !== "string") throw badArgument(name, "must be a text");
  return value;
}

function readRequired(values: Values, name: string): string {
  const value = readText(values, name);
  if (value === null) throw badArgument(name, "is missing");
  return value;
}

/** The id of an entry of the record: a number, or its digits, with or without the `#`. */
function readEntryId(values: Values, name: string): number | null {
  const value = values[name];
  if (isAbsent(value)) return null;
  const digits = typeof value === "string" ? /^#?\s*(\d+)$/.exec(value.trim()) : null;
  const id = digits ? Number(digits[1]) : value;
  if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) return id;
  throw badArgument(name, `must be ${ENTRY_ID}`);
}

function readNoteId(values: Values): number {
  if (isAbsent(values.note)) throw badArgument("note", "is missing");
  const id = parseNoteId(values.note);
  if (id === null) throw badArgument("note", "must be the id of a note, such as n3");
  return id;
}

/** Phase 01's text for a date that is not one. */
function invalidDate(value: unknown, code: string | null = null): BadArgument {
  return new BadArgument(`Invalid date "${shown(value)}". Use ${DATE_SHAPES} (local time).`, code);
}

function readDate(values: Values, name: string): string | null {
  const value = values[name];
  if (isAbsent(value)) return null;
  if (typeof value !== "string") throw invalidDate(value);
  return value;
}

/** One of a few words, in any case; null when left out. */
function readWord<T extends string>(values: Values, name: string, words: readonly T[]): T | null {
  const value = values[name];
  if (isAbsent(value)) return null;
  const word = words.find((one) => typeof value === "string" && one === value.trim().toLowerCase());
  if (word) return word;
  throw badArgument(name, `must be ${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`);
}

function readNote(values: Values): NoteRequest {
  return {
    text: readRequired(values, "text"),
    quote: readRequired(values, "quote"),
    kind: readWord<NoteKind>(values, "kind", NOTE_KINDS),
    sourceId: readEntryId(values, "source_id"),
    refersToId: readEntryId(values, "refers_to_id"),
    refersToQuote: readText(values, "refers_to_quote"),
    from: readDate(values, "from"),
    until: readDate(values, "until"),
    due: readDate(values, "due"),
  };
}

// --- Refusals ------------------------------------------------------------------------------------

const noSuchNote = (noteId: number | null) =>
  refusedOutcome(`Nothing was changed: there is no note n${noteId} in force.`, "no_such_note");

/**
 * The exact answer to each reason the rules refuse for. `named` is the note the call names; the
 * reason can be about another.
 */
function refusalOf(
  refusal: NoteRefusal,
  named: number | null,
  tool: NotebookToolName,
): Ended | BadArgument {
  const { reason, source } = refusal;
  const noteId = refusal.note?.id ?? named;
  const refused = (text: string, code: string) => new Ended(refusedOutcome(text, code));
  const argument = refusal.argument ?? "quote";
  const wrong = (what: string) => badArgument(argument, what, reason);
  switch (reason) {
    case "quote_not_found":
      return refused(
        "Nothing was noted: that exact sentence is not in the record. Copy it word for word from the conversation, or find it with bastion_memory.search and give its id. Do not tell the person it was noted.",
        reason,
      );
    case "not_person":
      return refused(
        `Nothing was noted: those are not the person's words (they are from ${source ? `${whoSaid(source)}, #${source.id}` : "another source"}). They can be noted as a fact, not as a decision.`,
        reason,
      );
    case "person_words_needed":
      return refused(
        `Nothing was changed: n${noteId} rests on the person's own words, and only their words can change it.`,
        reason,
      );
    case "older_source":
      return refused(
        `Nothing was changed: that sentence is older than the one n${noteId} rests on.`,
        reason,
      );
    case "source_older":
      return refused(
        `Nothing was changed: n${noteId} rests on that sentence itself. Quote what the person said after it.`,
        reason,
      );
    case "bare_agreement":
      return refused(
        `${NOTHING_DONE[tool]}: say what the person agreed to, with refers_to_id and refers_to_quote.`,
        reason,
      );
    case "quote_fragment":
      return refused(
        argument === "refers_to_quote"
          ? `${NOTHING_DONE[tool]}: refers_to_quote is only a piece of a sentence. Quote the whole sentence the person agreed to.`
          : `${NOTHING_DONE[tool]}: that quotation is only a piece of a sentence. Quote the whole sentence.`,
        reason,
      );
    case "duplicate_source":
      return refused(
        `Nothing was noted: that sentence is the source of n${noteId}, which is no longer in force. If the person says it again, quote the new message.`,
        reason,
      );
    case "duplicate_text":
      return refused(`Nothing was noted: n${noteId} already says that.`, reason);
    case "no_such_note":
      return new Ended(noSuchNote(noteId));
    case "date_invalid":
      return invalidDate(refusal.value ?? "", reason);
    case "kind_invalid":
      return wrong("must be decision, fact or commitment");
    case "text_empty":
      return wrong("is empty");
    case "text_too_long":
      return wrong(`is longer than ${NOTE_TEXT_CHARS} characters`);
    case "quote_empty":
      return wrong("has no letter or digit");
    case "quote_too_long":
      return wrong(`is longer than ${NOTE_QUOTE_CHARS} characters`);
    case "refers_to_not_found":
      return wrong("is not in the entry that refers_to_id names, word for word");
    case "refers_to_incomplete":
      return wrong("is missing: refers_to_id and refers_to_quote go together");
    case "refers_to_not_before":
      return wrong("must be an entry that comes before the sentence in quote");
    case "not_a_commitment":
      return wrong(`is n${noteId}, which is not a commitment: only a commitment can be done`);
    case "until_before_from":
    case "due_before_from":
      return wrong("is before from");
    case "until_past":
      return wrong("is already past");
    case "due_missing":
      return wrong("is missing: a commitment needs the date it is promised for");
    case "due_not_allowed":
      return wrong("goes only with a commitment");
    default:
      // The consolidator's own reasons, and any later one: refused all the same.
      return wrong("cannot be used");
  }
}

// --- Writing -------------------------------------------------------------------------------------

/** The state of a tool call after its arguments were read: it only needs the record. */
type Call = (
  environment: Environment,
  callEventId: Promise<number | null>,
) => Promise<NotebookToolOutcome>;

type Plan = Extract<NoteOutcome, { ok: true }>;

interface Written {
  plan: Plan;
  /** The note as it is after the write. */
  note: MemoryNote;
  now: number;
}

interface Decided {
  outcome: NoteOutcome;
  now: number;
  /** The note this same call wrote before is still in force, or starts later. */
  lives: boolean;
}

/**
 * Decides and writes in one transaction. Ends the call when the rules refuse, when time is up, or
 * with the outcome that `plan` gives in place of a decision.
 */
async function write(
  environment: Environment,
  tool: NotebookToolName,
  noteId: number | null,
  plan: (notes: MemoryNote[], now: number) => NoteOutcome | NotebookToolOutcome,
): Promise<Written> {
  const { registro, late, begin } = environment;
  if (late()) throw new Ended(unusable("timeout"));
  const { value, written } = await registro.changeNotes<Decided | NotebookToolOutcome | null>(
    (notes) => {
      if (late()) return { value: null, writes: [] };
      const now = environment.now();
      const outcome = plan(notes, now);
      if ("success" in outcome) return { value: outcome, writes: [] };
      if (outcome.ok) begin();
      const existing = outcome.ok ? outcome.existing : null;
      const state = existing && noteStatuses(notes, now, environment.zone).get(existing.id)?.state;
      const lives = state === "in_force" || state === "later";
      return { value: { outcome, now, lives }, writes: outcome.ok ? outcome.writes : [] };
    },
  );
  if (!value) throw new Ended(unusable("timeout"));
  if ("success" in value) throw new Ended(value);
  const { outcome, now } = value;
  if (!outcome.ok) throw refusalOf(outcome, noteId, tool);
  const note = written[0]?.note ?? outcome.existing;
  if (!note) throw new Ended(unusable("internal"));
  if (outcome.existing && !value.lives) {
    // The same call come back later: what it wrote is past, and is not to be read as current.
    throw new Ended(noSuchNote(note.id));
  }
  return { plan: outcome, note, now };
}

const NO_EVIDENCE: NoteEvidence = { source: null, refersTo: null };

/** The kind of the note a call names, for the search of its quotation. */
async function kindOf(registro: NotebookToolRegistro, noteId: number): Promise<NoteKind> {
  return (await registro.notes()).find(({ id }) => id === noteId)?.kind ?? "decision";
}

/** What the rules need besides the request and the evidence. */
function ruleContext(environment: Environment, notes: MemoryNote[], now: number) {
  const { turnId, callId } = environment.context;
  return { notes, now, zone: environment.zone, key: toolNoteKey(turnId, callId), turnId };
}

function note(values: Values): Call {
  const request = readNote(values);
  return async (environment) => {
    const { registro, zone, late } = environment;
    const kind = request.kind ?? "decision";
    const evidence = await gatherEvidence(registro, { ...request, kind }, late);
    const written = await write(environment, "note", null, (notes, now) =>
      planNote(request, { ...ruleContext(environment, notes, now), evidence }),
    );
    // Only its own start decides here: nothing replaces or closes a note just written.
    const state = stateAlone(written.note, written.now, zone);
    return answer(
      `Noted: ${noteLine(written.note, { zone, state })}\nTell the person what you noted, in a few words.`,
    );
  };
}

function stateAlone(written: MemoryNote, now: number, zone: string) {
  return noteStatuses([written], now, zone).get(written.id)?.state ?? "in_force";
}

function replace(values: Values): Call {
  const noteId = readNoteId(values);
  const request = { ...readNote(values), noteId };
  return async (environment) => {
    const { registro, zone, late } = environment;
    const kind = request.kind ?? (await kindOf(registro, noteId));
    const evidence = await gatherEvidence(registro, { ...request, kind }, late);
    const {
      note: written,
      plan,
      now,
    } = await write(environment, "replace", noteId, (notes, instant) =>
      planReplace(request, { ...ruleContext(environment, notes, instant), evidence }),
    );
    const stateOf = (one: MemoryNote) => stateAlone(one, now, zone);
    const starts = (one: MemoryNote) => shownNoteDate(one.validFrom ?? "");
    const state = stateOf(written);
    const line = noteLine(written, { zone, state });
    const { cancelled = [], givesWay = [], holds = [], takesPlace = [] } = plan.effects ?? {};
    return answer(
      [
        state === "later" ? `Noted: ${line}` : `Replaced n${noteId}. In force now: ${line}`,
        ...cancelled.map((one) =>
          one.id === noteId
            ? `n${one.id} had not started and is cancelled.`
            : `n${one.id}, which was to start on ${starts(one)}, is cancelled.`,
        ),
        ...givesWay.map(({ id }) => `n${id} is no longer in force either.`),
        ...holds.map((one) =>
          stateOf(one) === "later"
            ? `n${one.id} starts on ${starts(one)} and stays in force until then.`
            : `n${one.id} stays in force until then.`,
        ),
        ...takesPlace.map((one) => `n${one.id} takes its place on ${starts(one)}.`),
        "Tell the person what changed.",
      ].join("\n"),
    );
  };
}

function withdraw(values: Values): Call {
  const noteId = readNoteId(values);
  const request = {
    noteId,
    quote: readRequired(values, "quote"),
    sourceId: readEntryId(values, "source_id"),
    refersToId: readEntryId(values, "refers_to_id"),
    refersToQuote: readText(values, "refers_to_quote"),
  };
  return async (environment) => {
    const { registro, late } = environment;
    const kind = await kindOf(registro, noteId);
    const evidence = await gatherEvidence(registro, { ...request, kind }, late);
    const { plan } = await write(environment, "withdraw", noteId, (notes, now) =>
      planWithdraw(request, { ...ruleContext(environment, notes, now), evidence }),
    );
    return answer(
      [
        `Withdrawn: n${noteId} is no longer in force. It stays readable as past.`,
        ...plan.toStart.map(
          ({ id, validFrom }) =>
            `n${id} still starts on ${shownNoteDate(validFrom ?? "")}: withdraw it too if the person meant that.`,
        ),
        "Tell the person.",
      ].join(" "),
    );
  };
}

function done(values: Values): Call {
  const noteId = readNoteId(values);
  const quote = readText(values, "quote");
  const sourceId = readEntryId(values, "source_id");
  return async (environment, callEntry) => {
    const { registro, late } = environment;
    const evidence = quote
      ? await gatherEvidence(registro, { quote, sourceId, kind: "commitment" }, late)
      : NO_EVIDENCE;
    const callEventId = await callEntry;
    await write(environment, "done", noteId, (notes, now) => {
      const outcome = planDone(
        { noteId, quote, callEventId: callEventId ?? 0 },
        { ...ruleContext(environment, notes, now), evidence },
      );
      // Without the person's words the call itself is the source: it must be in the record.
      if (
        callEventId === null &&
        outcome.ok &&
        outcome.writes.some((one) => one.sources.some(({ eventId }) => eventId === 0))
      ) {
        return unusable("no_call_entry");
      }
      return outcome;
    });
    return answer(`Done: n${noteId} is closed.`);
  };
}

// --- list ----------------------------------------------------------------------------------------

/** The words of a text, without case, accents and punctuation. */
function wordsIn(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function list(values: Values): Call {
  const include = readWord<NoteList>(values, "include", NOTE_LISTS) ?? "current";
  const query = readText(values, "query");
  return async ({ registro, context, now, zone }) => {
    const notes = await registro.notes();
    if (!notes.length) return answer("The notebook is empty.");
    const statuses = noteStatuses(notes, now(), zone);
    const sought = query === null ? null : wordsIn(query);
    const lines = [...notes]
      .sort((left, right) => right.id - left.id)
      .flatMap((one) => {
        const status = statuses.get(one.id);
        if (!status) return [];
        const past = status.state !== "in_force" && status.state !== "later";
        if (include !== "all" && (include === "past") !== past) return [];
        if (sought) {
          const words = wordsIn(
            [`n${one.id}`, one.text, ...one.sources.map((source) => source.quote)].join(" "),
          );
          // A word also finds those it begins, so that a singular finds its plural.
          const holds = (word: string) => words.some((other) => other.startsWith(word));
          if (!sought.length || !sought.every(holds)) return [];
        }
        const line = noteLine(one, { zone, state: status.state });
        return [past ? `- PAST, ${noteEndingOn(one, status, zone)}: ${line}` : `- ${line}`];
      });
    if (!lines.length) return answer("No notes match.");
    return answer(listed(lines, context.maxChars ?? NOTEBOOK_OUTPUT_MAX_CHARS));
  };
}

/** The first lines that fit, and how many do not. */
function listed(lines: readonly string[], limit: number): string {
  const whole = lines.join("\n");
  if (whole.length <= limit) return whole;
  const rest = (count: number) =>
    `${count} more ${count === 1 ? "note is" : "notes are"} not shown here. Pass a query to list fewer.`;
  // The line that counts them all is at least as long as the one that will be written.
  let room = limit - rest(lines.length).length;
  let count = 0;
  while (count < lines.length && lines[count].length + 1 <= room) {
    room -= lines[count].length + 1;
    count += 1;
  }
  return [...lines.slice(0, count), rest(lines.length - count)].join("\n");
}

/** Reads the arguments at once, and gives back what is left to do with the record. */
const TOOLS: Record<NotebookToolName, (values: Values) => Call> = {
  note,
  replace,
  withdraw,
  done,
  list,
};
