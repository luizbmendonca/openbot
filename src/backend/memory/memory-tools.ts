import { type DynamicToolResult, isRecord } from "../protocol";
import {
  describeTimeZone,
  formatMemoryStamp,
  isTimeZone,
  localTime,
  parseMemoryDate,
  systemTimeZone,
} from "./clock";
import {
  isMemoryType,
  MEMORY_TYPES,
  type MemoryEntry,
  type MemoryEventHead,
  type MemoryMeta,
  type MemoryType,
} from "./events";
import {
  beganJobLine,
  JOBS_UNREADABLE_TEXT,
  jobMatchLines,
  jobsToRead,
  matchingJobs,
  noJobText,
  openedJobsText,
  PROCESS_SEARCH_READ,
  type SaidAfterJob,
} from "./process-answers";
import { isPromptEntry, sentBeforeEnd } from "./process-jobs";
import { PROCESS_HEADS_MAX, type ProcessRow } from "./process-types";
// Types only: ./registro loads node:sqlite, and this file must load where that cannot.
import type {
  MemoryOpened,
  MemorySearchQuery,
  MemorySearchResult,
  MemoryTimelinePage,
  Registro,
} from "./registro";
import { isBareContinuation } from "./resume-notice";

/**
 * The memory tools: what an agent calls to look into the record of its own conversation. This
 * file declares the three tools, reads their arguments, asks a Registro and writes the text the
 * agent gets back. Pure code: no storage, no SQL, no service. The caller decides whose record is
 * read; no argument can name another agent.
 *
 * Nothing here throws. A call that cannot be answered gets a text that says why, with
 * `success: false`, and the turn goes on.
 */

/** The namespace of the memory tools: `bastion_memory.search`, `.open` and `.timeline`. */
export const BASTION_MEMORY_NAMESPACE = "bastion_memory";

export const MEMORY_TOOL_NAMES = ["search", "open", "timeline"] as const;
export type MemoryToolName = (typeof MEMORY_TOOL_NAMES)[number];

/**
 * No answer of a memory tool is longer than this, in UTF-16 code units (the `length` of the
 * string): a lookup must not fill the context it is meant to spare.
 */
export const MEMORY_OUTPUT_MAX_CHARS = 24_000;

/**
 * The defaults and limits the tools tell the agent about. They repeat the constants of
 * ./registro, which cannot be imported here as values (it loads node:sqlite); a test keeps the
 * two equal.
 */
export const MEMORY_TOOL_LIMITS = {
  searchLimit: 8,
  searchLimitMax: 20,
  openChars: 16_000,
  openNeighbours: 2,
  openNeighboursMax: 5,
  timelineLimit: 40,
  timelineLimitMax: 80,
} as const;

/** What a memory tool answers when the record cannot be read. */
export const MEMORY_TOOL_UNAVAILABLE_TEXT =
  "Memory is unavailable right now. Answer from what you can see and tell the person you could not check memory.";

// --- Declarations --------------------------------------------------------------------------------

const DATE_SHAPES = "YYYY-MM-DD or YYYY-MM-DDTHH:mm";
const DATE_FORMAT = `${DATE_SHAPES} (local time)`;
const LOCAL_TIME =
  "Local time, in the time zone of the [Bastion clock] line, which every result also names.";
const LINE_SHAPE = "#<id> [YYYY-MM-DD HH:mm Ddd] <who>: <excerpt>";
const WHO =
  "<who> is person, agent (you), agent <name> (another agent), routine, research, tool <name> call, tool <name> result, or bastion (a session mark).";
const TYPES_DESCRIPTION =
  "Only these kinds of entry: person (what the person wrote), agent (what you answered), tool (tool calls and their results), other (messages from other agents, routines and research results). Omit it for every kind.";

const typesSchema = (description: string) =>
  ({
    type: "array",
    items: { type: "string", enum: MEMORY_TYPES },
    description,
  }) as const;

/**
 * The tools as they go into a session's `dynamicTools`, beside Bastion's other namespaces. Only
 * the tool descriptions reach every provider (Copilot, ACP and Claude drop the namespace's), so
 * each tool says by itself what it reads and when to use it.
 *
 * The schemas state no minimum or maximum: a number out of range is brought into range, never
 * refused, and the description says the range.
 *
 * `processes`: the record keeps memories of the agent's jobs, and the tools tell of them.
 * Otherwise they do not, as their answers do not. A session keeps the texts it was started with.
 */
export const memoryDynamicTools = ({ processes }: { processes: boolean }) =>
  ({
    type: "namespace",
    name: BASTION_MEMORY_NAMESPACE,
    description:
      "Bastion's dated record of this agent's own conversation: every message, answer, tool call and tool result, including what is no longer in your context. Find entries with search (by words) or timeline (by period), then read one in full with open.",
    tools: [
      {
        type: "function",
        name: "search",
        description: `Search the dated record Bastion keeps of this conversation: every message, answer, tool call and tool result of this agent, including what is no longer in your context. Use it before saying you do not remember, or when something from earlier is missing: a number, a name, a decision, what a tool returned. It reads this agent's own conversation only; no argument reaches another agent's. Returns the best matches, most relevant first, one line each: ${LINE_SHAPE}. ${WHO} Excerpts are cut short: call open with the id before you quote or rely on an entry. For what happened in a period rather than for a word, use timeline.${processes ? " It also lists jobs you did before that match: open one by its number." : ""} If nothing is found, say so and do not guess.`,
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description:
                'Words to look for. Case and accents do not matter: licitacao finds Licitação. An entry must hold every word; when none does, entries with any of the words are returned and the result says so. Put an exact phrase in double quotes ("valor global") and end a word with * to match its beginning (licit*). Nothing else is syntax: AND, OR, NOT, -word and a:b are searched as plain words. A code with punctuation, such as 2026/001.234-5, is found as written.',
            },
            from: {
              type: "string",
              description: `Only entries from this day or minute on, as ${DATE_SHAPES}. ${LOCAL_TIME}`,
            },
            to: {
              type: "string",
              description: `Only entries up to this day or minute, included, as ${DATE_SHAPES} in the same local time. A day covers that whole day, a minute that whole minute.`,
            },
            types: typesSchema(TYPES_DESCRIPTION),
            limit: {
              type: "integer",
              description: `How many matches to return: ${MEMORY_TOOL_LIMITS.searchLimit} when omitted, ${MEMORY_TOOL_LIMITS.searchLimitMax} at most.`,
            },
          },
          required: ["query"],
          additionalProperties: false,
        },
      },
      {
        type: "function",
        name: "open",
        description: `Read one entry of this agent's conversation record in full, with the entries just before and after it as one-line excerpts.${processes ? " With the number of a job (negative, as in job -12) it returns how that job was done, with the latest ones like it." : ""} Use it after search or timeline, which show excerpts only, before you quote or rely on an entry. The id is the number after # in a search or timeline line. A long entry comes in parts of ${MEMORY_TOOL_LIMITS.openChars} characters: the last line of the result says how to get the next part.`,
        inputSchema: {
          type: "object",
          properties: {
            id: {
              type: "integer",
              description: `The entry to read: the number after # in a search or timeline line (#123 is 123)${processes ? ", or the number of a job, minus sign included" : ""}.`,
            },
            before: {
              type: "integer",
              description: `How many entries before it to list: ${MEMORY_TOOL_LIMITS.openNeighbours} when omitted, ${MEMORY_TOOL_LIMITS.openNeighboursMax} at most, 0 for none.`,
            },
            after: {
              type: "integer",
              description: `How many entries after it to list: ${MEMORY_TOOL_LIMITS.openNeighbours} when omitted, ${MEMORY_TOOL_LIMITS.openNeighboursMax} at most, 0 for none.`,
            },
            offset: {
              type: "integer",
              description:
                "Where to start reading the entry's text, in characters: 0 when omitted. To read on, pass the offset that the last line of the previous result gave.",
            },
          },
          required: ["id"],
          additionalProperties: false,
        },
      },
      {
        type: "function",
        name: "timeline",
        description: `List what happened in this agent's own conversation in a period, oldest first, one line per entry: ${LINE_SHAPE}. ${WHO} Use it for questions about a day or a period (what was asked the day before yesterday, what happened on a date) rather than about a word. It also lists the session marks Bastion writes (context compaction, session started, resumed or replaced, provider switch), but only when types is omitted. The last line says how many entries remain and how to list them. Excerpts are cut short: read an entry in full with open.`,
        inputSchema: {
          type: "object",
          properties: {
            from: {
              type: "string",
              description: `First day or minute of the period, as ${DATE_SHAPES}. ${LOCAL_TIME}`,
            },
            to: {
              type: "string",
              description: `Last day or minute of the period, included, as ${DATE_SHAPES} in the same local time. A day covers that whole day, so for one day pass the same date as from. Omit it to list up to the newest entry.`,
            },
            types: typesSchema(
              `${TYPES_DESCRIPTION} Session marks are listed only when types is omitted.`,
            ),
            limit: {
              type: "integer",
              description: `How many entries to list: ${MEMORY_TOOL_LIMITS.timelineLimit} when omitted, ${MEMORY_TOOL_LIMITS.timelineLimitMax} at most.`,
            },
            after: {
              type: "integer",
              description:
                "The id of the last entry already listed: the list goes on after it. Pass it with the same from and to when a result says that entries remain.",
            },
          },
          required: ["from"],
          additionalProperties: false,
        },
      },
    ],
  }) as const;

/** Whether a tool call is for a memory tool, whatever its tool name. */
export function isMemoryToolCall(call: { namespace: string | null }): boolean {
  return call?.namespace === BASTION_MEMORY_NAMESPACE;
}

// --- What a call needs and gives -----------------------------------------------------------------

/** What the tools ask of an agent's record: the entries, and the memories of its jobs. */
export type MemoryToolRegistro = Pick<
  Registro,
  | "search"
  | "open"
  | "timeline"
  | "summary"
  | "searchProcesses"
  | "processHeads"
  | "processes"
  | "processProblem"
  | "eventParts"
>;

export interface MemoryToolContext {
  /**
   * The record of the agent that called: the caller chooses it, no argument can. Null when it
   * cannot be had. A promise may be given as it comes from the store; one that rejects counts as
   * no record.
   */
  registro: MemoryToolRegistro | null | PromiseLike<MemoryToolRegistro | null>;
  /** The clock, in epoch milliseconds: the service's, so a test can fix it. */
  now: () => number;
  /** The IANA time zone that dates are read and shown in. */
  timeZone: string;
  /** The most characters an answer may have: MEMORY_OUTPUT_MAX_CHARS when absent. For tests. */
  maxChars?: number;
  /**
   * `true`: the record keeps memories of the agent's jobs, which `search` lists and `open` gives.
   * Otherwise nothing of them is read, and every answer is as if there were none.
   */
  processes?: boolean;
  /**
   * The key of the message the agent is answering, when known: a search does not count it among
   * the entries that its period or types leave out.
   */
  underWay?: string | null;
  /** The turn that calls: what the agent said in it since that message is not counted either. */
  turnId?: string | null;
}

export interface MemoryToolOutcome {
  /** What the agent gets. Always there: a call that failed gets a text that says so. */
  result: DynamicToolResult;
  /** The record could not be read: the caller tells the person, once per episode. */
  unavailable: boolean;
  /**
   * For a log line, why the call got the unavailable text: the code of the registro's error,
   * `no_record` when the caller had no record to give, `internal` for a failure of this code
   * (the record is not at fault then, and `unavailable` is false). Null otherwise. Never a text.
   */
  code: string | null;
  /**
   * The answer comes from the record, be it that it holds nothing. False when the record could not
   * be read, and for a call refused before it was (an unknown tool, a date that is not one).
   */
  consulted: boolean;
}

/** The answer of a tool before it becomes a result. */
interface Answer {
  success: boolean;
  text: string;
  /** The record was read to give it. */
  consulted: boolean;
}

interface Environment {
  registro: MemoryToolRegistro;
  now: number;
  zone: string;
  cap: number;
  /** The memories of jobs may be read. */
  jobs: boolean;
  /** The message the agent is answering and the turn that calls, or null when not known. */
  underWay: MemorySearchQuery["besides"];
}

const answered = (text: string): Answer => ({ success: true, text, consulted: true });
/** The call was refused as it was made: the record was not read. */
const refused = (text: string): Answer => ({ success: false, text, consulted: false });
/** The record was read and holds no such entry. */
const noEntry = (id: number): Answer => ({
  success: false,
  text: `No entry #${id} in memory.`,
  consulted: true,
});

function toResult(answer: Answer): DynamicToolResult {
  return { contentItems: [{ type: "inputText", text: answer.text }], success: answer.success };
}

/** The code of a MemoryUnavailableError, known by its name: its class cannot be imported here. */
function unavailableCode(error: unknown): string | null {
  if (!isRecord(error) || error.name !== "MemoryUnavailableError") return null;
  return typeof error.code === "string" && error.code ? error.code : "unavailable";
}

function unavailableOutcome(code: string, unavailable = true): MemoryToolOutcome {
  return {
    result: toResult(refused(MEMORY_TOOL_UNAVAILABLE_TEXT)),
    unavailable,
    code,
    consulted: false,
  };
}

/**
 * Answers a call to a memory tool: `tool` is `search`, `open` or `timeline`, `args` what the
 * agent passed. Never throws and never rejects.
 *
 * `success` is false, with a text that says why, for arguments that cannot be read, an id that
 * names no entry, a date that is not one and a record that cannot be read. A search or a period
 * that holds nothing is an answer like any other: `success` is true.
 */
export async function runMemoryTool(
  tool: string,
  args: unknown,
  context: MemoryToolContext,
): Promise<MemoryToolOutcome> {
  // Taken up before anything else, so a promise that rejects is never left without a handler.
  const record = await Promise.resolve(context?.registro).then(
    (registro) => ({ registro: registro ?? null, code: "no_record" }),
    (error: unknown) => ({ registro: null, code: unavailableCode(error) ?? "no_record" }),
  );
  try {
    if (typeof tool !== "string" || !Object.hasOwn(TOOLS, tool)) {
      return {
        result: toResult(
          refused(
            `Unknown memory tool "${shown(tool)}". The memory tools are search, open and timeline.`,
          ),
        ),
        unavailable: false,
        code: null,
        consulted: false,
      };
    }
    if (!record.registro) return unavailableOutcome(record.code);
    const answer = await TOOLS[tool as MemoryToolName](args, {
      registro: record.registro,
      now: readClock(context.now),
      zone: isTimeZone(context.timeZone) ? context.timeZone : systemTimeZone(),
      cap: readCap(context.maxChars),
      jobs: context.processes === true,
      underWay: context.underWay
        ? { message: context.underWay, turnId: context.turnId ?? null }
        : null,
    });
    return {
      result: toResult(answer),
      unavailable: false,
      code: null,
      consulted: answer.consulted,
    };
  } catch (error) {
    const code = unavailableCode(error);
    return code ? unavailableOutcome(code) : unavailableOutcome("internal", false);
  }
}

function readClock(now: unknown): number {
  try {
    const value = typeof now === "function" ? Number(now()) : Number.NaN;
    if (Number.isFinite(value)) return value;
  } catch {
    // A clock that fails is no reason to refuse a lookup.
  }
  return Date.now();
}

/**
 * No answer is asked to be shorter than this. Everything an opened entry shows besides its text
 * and its neighbours is bounded well below it, so some of the text always fits and reading on
 * always moves forward.
 */
const LEAST_CAP = 4_000;

function readCap(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return MEMORY_OUTPUT_MAX_CHARS;
  return Math.min(MEMORY_OUTPUT_MAX_CHARS, Math.max(LEAST_CAP, Math.trunc(value)));
}

// --- Text ----------------------------------------------------------------------------------------

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

/**
 * A text on one line: every run of white space and control characters as one space, trimmed. Half
 * of a surrogate pair, which only a broken argument can hold, becomes U+FFFD as it does in the
 * registro: an answer is always text that can be sent on.
 */
function oneLine(text: string): string {
  return text
    .replace(/\p{Cs}/gu, "\uFFFD")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
}

/**
 * The longest start of a text that is at most `limit` UTF-16 code units long and ends on a whole
 * character (never between the two halves of a surrogate pair), and the characters (code points)
 * it holds: the unit of the registro's offsets.
 */
function headWithin(text: string, limit: number): { text: string; characters: number } {
  let end = Math.max(0, Math.min(text.length, Math.trunc(limit)));
  if (end < text.length && end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  const head = text.slice(0, end);
  let characters = 0;
  for (const _character of head) characters += 1;
  return { text: head, characters };
}

/** At most `limit` code units of a text, with `…` where it was cut. */
function clipped(text: string, limit: number): string {
  return text.length <= limit ? text : `${headWithin(text, limit - 1).text}…`;
}

/** Any value as text. Never throws: what an agent passes may be anything at all. */
function printed(value: unknown): string {
  if (typeof value === "string") return value;
  // JSON has no NaN and no Infinity: it would name them back as null.
  if (typeof value === "number") return String(value);
  try {
    const json = JSON.stringify(value);
    if (typeof json === "string") return json;
  } catch {
    // A value that JSON cannot write (one that holds itself, a bigint) is named as it prints.
  }
  try {
    return String(value);
  } catch {
    return "?";
  }
}

/** A value an agent passed, as it is named back in a text: on one line and short. */
function shown(value: unknown, limit = 60): string {
  return clipped(oneLine(printed(value)), limit);
}

/** A name read from an event's details, on one line and short; empty when there is none. */
function label(value: unknown, limit: number): string {
  return typeof value === "string" ? clipped(oneLine(value), limit) : "";
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

/**
 * The last resort of the cap: nothing below is expected to reach it, since each tool fits its
 * answer by leaving out whole entries or by ending the text earlier, and says how to get the
 * rest. Whatever is still too long is cut here, and its last line says so.
 */
function withinCap(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const notice =
    "\n[Cut here: this answer was over the size limit. Ask for less at a time: a smaller limit, a shorter period, fewer entries around.]";
  return `${headWithin(text, cap - notice.length).text}${notice}`;
}

/** `Times are local: America/Sao_Paulo (UTC-03:00). Now: 2026-12-19 14:23 Saturday.` */
function clockNote(environment: Environment): string {
  const local = localTime(environment.now, environment.zone);
  return `Times are local: ${describeTimeZone(environment.now, environment.zone)}. Now: ${local.date} ${local.time} ${local.weekday}.`;
}

// --- Arguments -----------------------------------------------------------------------------------

interface Arguments {
  values: Record<string, unknown>;
  /** A line that names the arguments that are no parameter of the tool, or null. */
  ignored: string | null;
}

const IGNORED_NAMES_SHOWN = 6;

/**
 * The arguments of a call. Some providers hand them over as JSON text; an absent value is no
 * argument at all. An argument that is no parameter of the tool is ignored on every provider
 * (Claude's adapter drops it before it gets here) and never has an effect: a result names it, so
 * the agent learns that it did nothing.
 */
function readArguments(
  tool: MemoryToolName,
  args: unknown,
  parameters: readonly string[],
): Arguments | Answer {
  let values: unknown = args ?? {};
  if (typeof values === "string") {
    try {
      values = values.trim() ? JSON.parse(values) : {};
    } catch {
      values = null;
    }
  }
  if (!isRecord(values)) {
    return refused(
      `Invalid arguments. Pass an object with the parameters of ${tool}: ${parameters.join(", ")}.`,
    );
  }
  const unknown = Object.keys(values).filter((name) => !parameters.includes(name));
  const names = unknown.slice(0, IGNORED_NAMES_SHOWN).map((name) => shown(name, 30));
  if (unknown.length > names.length) names.push(`${unknown.length - names.length} more`);
  return {
    values,
    ignored: unknown.length
      ? `Ignored, not parameters of ${tool}: ${names.join(", ")}. The memory tools read this agent's own conversation only.`
      : null,
  };
}

function isAnswer(value: unknown): value is Answer {
  return isRecord(value) && typeof value.success === "boolean" && typeof value.text === "string";
}

/** An argument left out: absent, null or a text without anything in it. */
function isAbsent(value: unknown): boolean {
  return (
    value === undefined || value === null || (typeof value === "string" && value.trim() === "")
  );
}

/** A whole number from an argument: a number, or its digits as text. Undefined when left out. */
function readWhole(name: string, value: unknown): number | undefined | Answer {
  if (isAbsent(value)) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) return Number(value.trim());
  return refused(`Invalid ${name} "${shown(value)}". Use a whole number.`);
}

const ID_HELP = "the number after # in a search or timeline line";
const JOB_ID_HELP = `${ID_HELP}, or a job's number`;

/** The id of an entry: a number, or its digits as text, with or without the `#`. */
function readId(name: string, value: unknown, help = ID_HELP): number | undefined | Answer {
  if (isAbsent(value)) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const digits = /^#?\s*(\d+)$/.exec(value.trim());
    if (digits) return Number(digits[1]);
  }
  return refused(`Invalid ${name} "${shown(value)}". Use ${help}.`);
}

/**
 * A job's number as text: `-801`, `job -801` or `#-801`, the minus also as the signs a text may
 * hold in its place (U+2212, U+2013, U+2012, U+FF0D).
 */
const JOB_NUMBER = /^(?:job\s*|#\s*)?[-\u2212\u2013\u2012\uff0d](\d+)$/i;

/** The id `open` was given: an entry's or, as text too, a job's. */
function readOpenedId(value: unknown, { jobs }: Environment): number | undefined | Answer {
  if (!jobs) return readId("id", value);
  const job = typeof value === "string" ? JOB_NUMBER.exec(value.trim()) : null;
  return job ? -Number(job[1]) : readId("id", value, JOB_ID_HELP);
}

function invalidDate(value: unknown): Answer {
  return refused(`Invalid date "${shown(value)}". Use ${DATE_FORMAT}.`);
}

interface DateBound {
  /** Epoch milliseconds: the first instant of a `from`, the first instant after a `to`. */
  at: number;
  /** The date as the agent gave it, for naming it back: `2026-12-17` or `2026-12-17 09:30`. */
  text: string;
}

function readDate(value: unknown, zone: string, bound: "from" | "to"): DateBound | null | Answer {
  if (isAbsent(value)) return null;
  if (typeof value !== "string") return invalidDate(value);
  const at = parseMemoryDate(value, zone, bound);
  if (at === null) return invalidDate(value);
  return { at, text: value.trim().replace("T", " ") };
}

interface Period {
  from: DateBound | null;
  to: DateBound | null;
}

/**
 * The period of a call. Both ends are included: a `to` given as a day covers that whole day,
 * given as a minute that whole minute. A `from` that comes after its `to` is refused: answering
 * "nothing in that period" would hide the slip.
 */
function readPeriod(values: Record<string, unknown>, zone: string): Period | Answer {
  const from = readDate(values.from, zone, "from");
  if (isAnswer(from)) return from;
  const to = readDate(values.to, zone, "to");
  if (isAnswer(to)) return to;
  // The same day or minute at both ends is never the wrong way round, even one that the clocks
  // skipped and that so holds no instant at all.
  if (from && to && from.at >= to.at && from.text !== to.text) {
    return refused(
      `Invalid period: from ${from.text} is after to ${to.text}. Give the earlier date as from.`,
    );
  }
  return { from, to };
}

/**
 * The `types` of a call: null for no filter. A list that names every type filters nothing, so it
 * is no filter either, and a timeline then shows the session marks as well.
 */
function readTypes(value: unknown): MemoryType[] | null | Answer {
  if (isAbsent(value)) return null;
  const given = typeof value === "string" ? value.split(/[\s,]+/).filter(Boolean) : value;
  if (!Array.isArray(given)) return invalidTypes(value);
  const chosen = new Set<MemoryType>();
  for (const item of given) {
    const type = typeof item === "string" ? item.trim().toLowerCase() : item;
    if (!isMemoryType(type)) return invalidTypes(item);
    chosen.add(type);
  }
  if (chosen.size === 0 || chosen.size === MEMORY_TYPES.length) return null;
  return MEMORY_TYPES.filter((type) => chosen.has(type));
}

function invalidTypes(value: unknown): Answer {
  return refused(`Invalid types "${shown(value)}". Use any of ${MEMORY_TYPES.join(", ")}.`);
}

function within(value: number | undefined, fallback: number, least: number, most: number): number {
  return Math.min(most, Math.max(least, value ?? fallback));
}

// --- Lines ---------------------------------------------------------------------------------------

const TOOL_NAME_CHARS = 80;
const SENDER_NAME_CHARS = 60;

/** Who said or did it, as the agent reads it. */
function whoOf(entry: MemoryEventHead): string {
  const tool = label(entry.tool, TOOL_NAME_CHARS);
  if (entry.kind === "tool_call") return tool ? `tool ${tool} call` : "tool call";
  if (entry.kind === "tool_result") return tool ? `tool ${tool} result` : "tool result";
  if (entry.kind === "marker") return "bastion";
  switch (entry.actor) {
    case "person":
      return "person";
    case "other_agent": {
      // The name the sender had when it wrote; its id when the name was not kept.
      const name =
        label(entry.meta.senderName, SENDER_NAME_CHARS) ||
        label(entry.meta.senderBotId, SENDER_NAME_CHARS);
      return name ? `agent ${name}` : "another agent";
    }
    case "routine":
      return "routine";
    case "research":
      return "research";
    case "bastion":
      return "bastion";
    case "tool":
      return tool ? `tool ${tool}` : "tool";
    default:
      return "agent";
  }
}

/** What a line says before the excerpt about how the entry ended: nothing for most entries. */
function tagOf(entry: MemoryEventHead): string {
  if (entry.origin === "recovered") {
    const how = entry.meta.approximateTime === true ? "recovered, approximate time" : "recovered";
    return `[${how}] ${entry.meta.isError === true ? "[error] " : ""}`;
  }
  if (entry.kind === "answer") {
    const status = entry.meta.status;
    if (status === "interrupted" || status === "failed") return `[${status}] `;
  }
  if (entry.kind === "tool_result" && entry.meta.isError === true) return "[error] ";
  return "";
}

function wholeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

interface MarkerFact {
  /** The fact in words: `180000 of 200000 tokens`. */
  text: string;
  /** What a sentence must hold to count as already saying it. */
  values: string[];
}

const MODEL_NAME_CHARS = 80;

/** The numbers and names a session mark carries in its details. */
function markerFacts(meta: MemoryMeta): MarkerFact[] {
  const facts: MarkerFact[] = [];
  const used = wholeNumber(meta.usedTokens);
  const window = wholeNumber(meta.contextWindow);
  if (used !== null && window !== null) {
    facts.push({ text: `${used} of ${window} tokens`, values: [String(used), String(window)] });
  } else if (used !== null) {
    facts.push({ text: `${used} tokens`, values: [String(used)] });
  } else if (window !== null) {
    facts.push({ text: `context window of ${window} tokens`, values: [String(window)] });
  }
  const from =
    label(meta.fromModel, MODEL_NAME_CHARS) || label(meta.fromProvider, MODEL_NAME_CHARS);
  const to = label(meta.toModel, MODEL_NAME_CHARS) || label(meta.toProvider, MODEL_NAME_CHARS);
  if (from && to) facts.push({ text: `from ${from} to ${to}`, values: [from, to] });
  return facts;
}

/** What a session mark says when its own text is empty. */
const MARKER_TEXT: Record<string, string> = {
  compaction: "The provider compacted the context of this conversation.",
  session_started: "A new provider session started.",
  session_resumed: "The provider session was resumed.",
  session_replaced: "The provider session could not be resumed; a new session replaced it.",
  provider_switch: "The conversation moved to another provider.",
};

/**
 * A session mark as a sentence: what Bastion wrote when it happened, followed by the numbers and
 * names of its details that the sentence does not already hold.
 */
function markerSentence(entry: MemoryEventHead, said: string): string {
  const type = typeof entry.meta.marker === "string" ? entry.meta.marker : "";
  const sentence = said || (Object.hasOwn(MARKER_TEXT, type) ? MARKER_TEXT[type] : "Session mark.");
  const missing = markerFacts(entry.meta).filter(
    (fact) => !fact.values.every((value) => sentence.includes(value)),
  );
  return missing.length ? `${sentence} (${missing.map((fact) => fact.text).join("; ")})` : sentence;
}

function headOfLine(entry: MemoryEventHead, zone: string): string {
  return `#${entry.id} [${formatMemoryStamp(entry.at, zone)}] ${whoOf(entry)}:`;
}

/** `#<id> [YYYY-MM-DD HH:mm Ddd] <who>: <excerpt>` */
function lineOf(entry: MemoryEntry, zone: string): string {
  const body =
    entry.kind === "marker" ? markerSentence(entry, entry.excerpt) : entry.excerpt || "(empty)";
  return `${headOfLine(entry, zone)} ${tagOf(entry)}${body}`;
}

const DETAIL_NAME_CHARS = 80;
const ATTACHMENTS_SHOWN = 10;

/** What is known of an opened entry besides its text, in words. */
function detailsOf(entry: MemoryEventHead, zone: string): string[] {
  const { meta } = entry;
  const details: string[] = [];
  if (entry.kind === "answer") {
    if (meta.status === "interrupted") {
      details.push("the answer was interrupted: this is the part that was written");
    } else if (meta.status === "failed") {
      details.push("the turn failed: this is the part that was written");
    }
    const phase = label(meta.phase, DETAIL_NAME_CHARS);
    if (phase) details.push(`phase ${phase}`);
  }
  if (entry.kind === "tool_result" && meta.isError === true) {
    details.push("the tool reported an error");
  }
  if (entry.kind === "marker") {
    const type = label(meta.marker, DETAIL_NAME_CHARS);
    if (type) details.push(`session mark ${type.replaceAll("_", " ")}`);
    for (const fact of markerFacts(meta)) details.push(fact.text);
  }
  const sentAt = wholeNumber(meta.sentAt);
  if (sentAt !== null && sentAt >= 0 && sentAt <= 8_640_000_000_000_000) {
    // A message that waited in the queue was written before the turn that took it.
    const sent = formatMemoryStamp(sentAt, zone);
    if (sent !== formatMemoryStamp(entry.at, zone)) details.push(`sent ${sent}`);
  }
  const routineKey = label(meta.routineKey, DETAIL_NAME_CHARS);
  if (routineKey) details.push(`routine key ${routineKey}`);
  if (entry.actor === "other_agent") {
    const senderId = label(meta.senderBotId, DETAIL_NAME_CHARS);
    if (senderId) details.push(`sender id ${senderId}`);
  }
  if (Array.isArray(meta.attachments)) {
    const names = meta.attachments
      .map((name) => label(name, DETAIL_NAME_CHARS))
      .filter(Boolean)
      .slice(0, ATTACHMENTS_SHOWN);
    const more = meta.attachments.length - names.length;
    if (names.length) {
      details.push(`attachments: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}`);
    }
  }
  if (entry.origin === "recovered") {
    details.push(
      "recovered from the provider's copy of the conversation, which may be shortened",
      ...(meta.approximateTime === true ? ["its time is approximate"] : []),
    );
  }
  const provider = label(entry.provider, DETAIL_NAME_CHARS);
  if (provider) details.push(`provider ${provider}`);
  return details;
}

// --- search --------------------------------------------------------------------------------------

const QUERY_CHARS_SHOWN = 200;

function filtersText(period: Period, types: readonly MemoryType[] | null): string {
  const filters = [
    period.from ? `from ${period.from.text}` : null,
    period.to ? `to ${period.to.text}` : null,
    types ? `types ${types.join(", ")}` : null,
  ].filter(Boolean);
  return filters.length ? filters.join("; ") : "no filters";
}

/**
 * Builds a list answer that fits the cap: `render` writes it for a number of lines shown, and
 * lines are left out from the end until it fits. What `render` writes says how many are shown
 * and how to get the others.
 */
function fitted(lines: number, cap: number, render: (shown: number) => string): string {
  for (let shownLines = lines; shownLines > 0; shownLines -= 1) {
    const text = render(shownLines);
    if (text.length <= cap) return text;
  }
  return withinCap(render(0), cap);
}

const NO_JOBS = { total: 0, lines: [] };

/**
 * The jobs that match a search. A failure of theirs never costs the entries: the answer is then
 * the one without jobs.
 */
async function jobsMatching(
  query: string,
  period: Period,
  { registro, zone }: Environment,
): Promise<{ total: number; lines: string[] }> {
  try {
    const found = await registro.searchProcesses({
      query,
      from: period.from?.at,
      to: period.to?.at,
      limit: PROCESS_SEARCH_READ,
    });
    if (!found.hits.length) return NO_JOBS;
    const matches = matchingJobs(found, await registro.processHeads());
    return { total: matches.total, lines: jobMatchLines(matches, zone) };
  } catch {
    return NO_JOBS;
  }
}

/** What a search kept to a period or types was asked, to look at what these leave out. */
interface Filtered {
  query: string;
  period: Period;
  types: readonly MemoryType[] | null;
}

/**
 * How many entries the same words find outside the period and types of a search, and whether these
 * hold all of the words or only some; null when it could not be read. It never fails the search
 * that asks. The message under way is not counted, nor what the agent said since in the same turn: a
 * question holds the words it asks about, and so does "I will look for…". Finding them again tells
 * the agent nothing.
 */
async function outsideFilters(
  { query, period, types }: Filtered,
  { registro, underWay }: Environment,
): Promise<{ count: number; matched: MemorySearchResult["matched"] } | null> {
  try {
    const { total, matched } = await registro.search({
      query,
      from: period.from?.at,
      to: period.to?.at,
      types,
      outside: true,
      besides: underWay,
    });
    return { count: total, matched };
  } catch {
    return null;
  }
}

const besidesMessage = ({ underWay }: Environment): string =>
  underWay ? ", not counting the message you are answering or what you said since" : "";

/**
 * What else the same words find outside the filters of a search that has hits, or null when there
 * is nothing true to say. Without this, agents added up what a period or a type let through.
 */
async function moreOutside(
  filtered: Filtered,
  within: MemorySearchResult["matched"],
  onlyAsked: boolean,
  environment: Environment,
): Promise<string | null> {
  const outside = await outsideFilters(filtered, environment);
  if (!outside || outside.count <= 0) return null;
  const { count, matched } = outside;
  let match = count === 1 ? "entry has all of these words" : "entries have all of these words";
  if (within === "all" && matched === "any") {
    // Every hit holds all of the words: entries with only some of them are not more of the same.
    // But where the only hit is the question, they are all there is.
    if (!onlyAsked) return null;
    match = `${count === 1 ? "entry has" : "entries have"} at least one of these words`;
  } else if (matched === within) {
    match =
      matched === "any"
        ? `more ${count === 1 ? "entry has" : "entries have"} at least one of these words`
        : `more ${count === 1 ? "entry matches" : "entries match"}`;
  }
  return `${count} ${match} outside these filters${besidesMessage(environment)}. Before you add up, count or say this is all, search without them to see whether they belong.`;
}

/** After a compaction in the middle of a turn, what it said may be a result it no longer sees. */
const READ_WHAT_YOU_SAID = "Read what you said first: it may already hold the answer.";

function onlyBesidesText({ message, said }: { message: boolean; said: number }): string {
  if (message && said) {
    return `The only matches are the message you are answering and what you said since. ${READ_WHAT_YOU_SAID}`;
  }
  if (message) return "The only match is the message you are answering.";
  return `The only ${said === 1 ? "match is" : "matches are"} what you said since the message you are answering. ${READ_WHAT_YOU_SAID}`;
}

const OTHER_WORDING =
  "The same thing may be written another way (a name, a number, another word): try one other wording before you say it is not in memory. If that finds nothing either, say so and do not guess.";

/**
 * What to do after a search that found nothing, or null when there is nothing to say: whether the
 * same words match outside the filters, else to try other words. Without this, agents gave up
 * after one wording, or took what a filter left out for what is not in memory.
 */
async function nextStep(
  terms: readonly string[],
  filtered: Filtered | null,
  environment: Environment,
): Promise<string | null> {
  if (filtered) {
    const outside = await outsideFilters(filtered, environment);
    // Not known, so not said: the answer to the search that was asked for stands by itself.
    if (!outside) return null;
    const { count, matched } = outside;
    if (count > 0) {
      const match =
        matched === "any"
          ? `${count === 1 ? "1 entry has" : `${count} entries have`} at least one of these words`
          : count === 1
            ? "1 entry matches"
            : `${count} entries match`;
      return `Without these filters, ${match}${besidesMessage(environment)}. Search again without them, or with others.`;
    }
  }
  // A term of several words is found only as it is written, so its words may be there apart.
  const inOrder = terms.some((term) => /[\p{L}\p{N}][^\p{L}\p{N}\p{M}]+[\p{L}\p{N}]/u.test(term));
  // The message under way was not counted, and may hold them.
  const nobody =
    filtered && environment.underWay ? "No entry before this message has" : "No entry has";
  const none = inOrder
    ? `${nobody} these words as you wrote them. Words in quotation marks, or joined by a sign, are found only together and in that order: search for them as separate words.`
    : `${nobody} any of these words.`;
  return `${none} ${OTHER_WORDING}`;
}

async function search(args: unknown, environment: Environment): Promise<Answer> {
  const read = readArguments("search", args, ["query", "from", "to", "types", "limit"]);
  if (isAnswer(read)) return read;
  const { values } = read;
  if (isAbsent(values.query)) return refused('Missing "query": the words to look for.');
  if (typeof values.query !== "string" && typeof values.query !== "number") {
    return refused(`Invalid query "${shown(values.query)}". Give the words to look for as text.`);
  }
  const query = String(values.query).trim();
  const period = readPeriod(values, environment.zone);
  if (isAnswer(period)) return period;
  const types = readTypes(values.types);
  if (isAnswer(types)) return types;
  const asked = readWhole("limit", values.limit);
  if (isAnswer(asked)) return asked;
  const limit = within(asked, MEMORY_TOOL_LIMITS.searchLimit, 1, MEMORY_TOOL_LIMITS.searchLimitMax);

  const found: MemorySearchResult = await environment.registro.search({
    query,
    from: period.from?.at,
    to: period.to?.at,
    types,
    limit,
    besides: environment.underWay,
  });
  // The question itself is no answer: with nothing else found, it is as if nothing was.
  const askedOnly = Boolean(found.onlyBesides);
  const filtered = period.from || period.to || types ? { query, period, types } : null;
  // Right after the search it is compared with: what is recorded in between would count as outside.
  const outside =
    filtered && found.hits.length
      ? await moreOutside(filtered, found.matched, askedOnly, environment)
      : null;
  const about = `"${clipped(oneLine(query), QUERY_CHARS_SHOWN)}" (${filtersText(period, types)})`;
  // A job is no person's, agent's or tool's entry: with only some of these asked for, none is meant.
  const jobs =
    environment.jobs && !types ? await jobsMatching(query, period, environment) : NO_JOBS;
  if (!found.hits.length && jobs.lines.length) {
    return answered(
      withinCap(
        [
          `Memory search for ${about}: no entry matches, ${jobs.total === 1 ? "1 job does" : `${jobs.total} jobs do`}.`,
          clockNote(environment),
          ...(read.ignored ? [read.ignored] : []),
          ...jobs.lines,
        ].join("\n"),
        environment.cap,
      ),
    );
  }
  if (!found.hits.length) {
    const summary = await environment.registro.summary();
    const holds =
      summary.entries > 0 && summary.firstAt !== null && summary.lastAt !== null
        ? `${plural(summary.entries, "entry", "entries")} from ${localTime(summary.firstAt, environment.zone).date} to ${localTime(summary.lastAt, environment.zone).date}`
        : "0 entries";
    // A query without a letter or digit has no terms, and an empty record holds no other wording.
    const next =
      summary.entries > 0 && found.terms.length
        ? await nextStep(found.terms, filtered, environment)
        : null;
    return answered(
      [
        `Nothing found in memory for ${about}. The record holds ${holds}.`,
        ...(next ? [next] : []),
      ].join("\n"),
    );
  }

  const total = Math.max(found.total, found.hits.length);
  const lines = found.hits.map((hit) => lineOf(hit, environment.zone));
  const any = found.matched === "any";
  const partial = found.partial ?? 0;
  const onlyAsked = askedOnly && !partial && !outside && !jobs.lines.length;
  const render = (shownLines: number): string => {
    const order =
      shownLines < total
        ? `; showing the ${shownLines} most relevant`
        : total > 1
          ? ", most relevant first"
          : "";
    const count = any
      ? `no entry has all of these words. ${total === 1 ? "1 entry has" : `${total} entries have`} at least one of them`
      : plural(total, "match", "matches");
    const rest = total - shownLines;
    const narrow = any
      ? "Search for fewer words at a time, or add a period (from, to) or types"
      : "Add words, a period (from, to) or types to narrow the search";
    const raise =
      limit < MEMORY_TOOL_LIMITS.searchLimitMax
        ? `, or raise limit (at most ${MEMORY_TOOL_LIMITS.searchLimitMax})`
        : "";
    return [
      `Memory search for ${about}: ${count}${order}.`,
      clockNote(environment),
      ...(read.ignored ? [read.ignored] : []),
      ...jobs.lines,
      ...lines.slice(0, shownLines),
      ...(onlyAsked && found.onlyBesides
        ? [`${onlyBesidesText(found.onlyBesides)} ${OTHER_WORDING}`]
        : []),
      ...(rest > 0
        ? [
            `${rest} more ${rest === 1 ? "match is" : "matches are"} not shown. Before you add up, count or say this is all, see them too. ${narrow}${raise}.`,
          ]
        : any && !onlyAsked
          ? ["Search for fewer words at a time."]
          : []),
      ...(partial > 0
        ? [
            `${partial} more ${partial === 1 ? "entry has" : "entries have"} only some of these words${besidesMessage(environment)}. Before you add up, count or say this is all, search for fewer words to see them.${partial > 100 ? " Leave out the most common words first." : ""}`,
          ]
        : []),
      ...(outside ? [outside] : []),
    ].join("\n");
  };
  return answered(fitted(lines.length, environment.cap, render));
}

// --- timeline ------------------------------------------------------------------------------------

async function timeline(args: unknown, environment: Environment): Promise<Answer> {
  const read = readArguments("timeline", args, ["from", "to", "types", "limit", "after"]);
  if (isAnswer(read)) return read;
  const { values } = read;
  if (isAbsent(values.from)) {
    return refused(`Missing "from": the first day or minute of the period, as ${DATE_FORMAT}.`);
  }
  const period = readPeriod(values, environment.zone);
  if (isAnswer(period)) return period;
  const types = readTypes(values.types);
  if (isAnswer(types)) return types;
  const asked = readWhole("limit", values.limit);
  if (isAnswer(asked)) return asked;
  const after = readId("after", values.after);
  if (isAnswer(after)) return after;

  const page: MemoryTimelinePage | null = await environment.registro.timeline({
    from: period.from?.at,
    to: period.to?.at,
    types,
    limit: within(asked, MEMORY_TOOL_LIMITS.timelineLimit, 1, MEMORY_TOOL_LIMITS.timelineLimitMax),
    after,
  });
  if (page === null) return noEntry(after as number);
  const span = `between ${period.from?.text} and ${period.to?.text ?? "now"}`;
  const kinds = types ? ` (types ${types.join(", ")})` : "";
  if (!page.entries.length) {
    return answered(
      after === undefined
        ? `Nothing in memory ${span}${kinds}.`
        : `No more entries ${span} after #${after}${kinds}.`,
    );
  }

  const total = page.entries.length + Math.max(0, page.remaining);
  const lines = page.entries.map((entry) => lineOf(entry, environment.zone));
  const render = (shownLines: number): string => {
    const rest = total - shownLines;
    const last = page.entries[shownLines - 1];
    return [
      `Memory timeline from ${period.from?.text} to ${period.to?.text ?? "now"}${after === undefined ? "" : ` after #${after}`} (${types ? `types ${types.join(", ")}` : "all types"}): ${plural(total, "entry", "entries")}${shownLines < total ? `; showing the first ${shownLines}` : ""}, oldest first.`,
      clockNote(environment),
      ...(read.ignored ? [read.ignored] : []),
      ...lines.slice(0, shownLines),
      rest <= 0
        ? "No more entries in this period."
        : last
          ? `${plural(rest, "more entry", "more entries")} in this period. Call timeline again with the same arguments and after ${last.id}.`
          : `${plural(rest, "entry", "entries")} in this period, none shown: call timeline again with a smaller limit.`,
    ].join("\n");
  };
  return answered(fitted(lines.length, environment.cap, render));
}

// --- open ----------------------------------------------------------------------------------------

async function open(args: unknown, environment: Environment): Promise<Answer> {
  const read = readArguments("open", args, ["id", "before", "after", "offset"]);
  if (isAnswer(read)) return read;
  const { values } = read;
  const id = readOpenedId(values.id, environment);
  if (isAnswer(id)) return id;
  if (id === undefined) {
    return refused(`Missing "id": ${environment.jobs ? JOB_ID_HELP : ID_HELP}.`);
  }
  // The other arguments are about the text of an entry and its neighbours.
  if (environment.jobs && id < 0) return openJob(id, read.ignored, environment);
  const before = readWhole("before", values.before);
  if (isAnswer(before)) return before;
  const after = readWhole("after", values.after);
  if (isAnswer(after)) return after;
  const offset = readWhole("offset", values.offset);
  if (isAnswer(offset)) return offset;

  const { openNeighbours, openNeighboursMax } = MEMORY_TOOL_LIMITS;
  const opened: MemoryOpened | null = await environment.registro.open({
    id,
    before: within(before, openNeighbours, 0, openNeighboursMax),
    after: within(after, openNeighbours, 0, openNeighboursMax),
    offset: Math.max(0, offset ?? 0),
  });
  if (!opened) return noEntry(id);
  const beganJob = environment.jobs && (await isJob(id, environment));
  return answered(openedText(opened, read.ignored, beganJob, environment));
}

/** Whether an entry is the request of a job in memory. It is opened all the same when unknown. */
async function isJob(id: number, { registro }: Environment): Promise<boolean> {
  try {
    return (await registro.processes([id])).length > 0;
  } catch {
    return false;
  }
}

/** A job by its number, `id` below 0, with the newest good ones of its group. */
async function openJob(
  id: number,
  ignored: string | null,
  environment: Environment,
): Promise<Answer> {
  const { registro, zone, cap } = environment;
  const unknown: Answer = { success: false, text: noJobText(id), consulted: true };
  try {
    const heads = await registro.processHeads();
    const number = -id;
    if (!Number.isSafeInteger(number)) return unknown;
    // The list ends at the newest 2,000: an older one is still in the record.
    const all = heads.some((head) => head.id === number)
      ? heads
      : [...heads, ...(await registro.processes([number]))];
    const read = jobsToRead(all, number);
    if (!read) return unknown;
    const rows = await registro.processes(read.jobs);
    return answered(
      openedJobsText({
        id: number,
        group: read.group,
        latestOnly: heads.length >= PROCESS_HEADS_MAX,
        bodies: new Map(rows.map((row) => [row.id, row.body])),
        read: new Map(rows.map(({ id, ended, label }) => [id, { ended, label }])),
        times: await timesOf(read.entries, environment),
        said: await saidAfter(read.saidAfter, rows, environment),
        zone,
        notes: [clockNote(environment), ...(ignored ? [ignored] : [])],
        cap,
      }),
    );
  } catch {
    // Asked of the record itself: when it cannot answer either, all of memory is out of reach, and
    // the caller says that, as for an entry.
    await registro.processProblem();
    return refused(JOBS_UNREADABLE_TEXT);
  }
}

/** When these entries were recorded. A date that cannot be read is left out, never the answer. */
async function timesOf(
  ids: readonly number[],
  { registro }: Environment,
): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  try {
    const parts = await registro.eventParts(ids, { headChars: 0 });
    return new Map(parts.map(({ id, at }) => [id, at]));
  } catch {
    return new Map();
  }
}

/** How many of her sentences after a job an answer tells, and how much of each is read. */
const SAID_AFTER = 6;
const SAID_AFTER_CHARS = 400;
/** So many more are read that the start of the line of files is known where the text is cut. */
const SAID_AFTER_HEAD = SAID_AFTER_CHARS + "\n[attached: ".length;
/**
 * How many of the newest entries after a job are read to find them. There are seldom more than a
 * few: what does two steps is a job itself, and past it nothing is looked at.
 */
const SAID_AFTER_READ = 50;

/** The last line of a message that files came with, or what is left of it: Bastion's, not hers. */
const FILES_LINE = /(?:^|\n)\[attached: [^\n]*$/;

/**
 * The newest things the person said after job `id`, newest first. What cannot be read is left out,
 * never the answer: they are an extra to it. `rows`: the jobs that were read already.
 *
 * What the agent did with her messages is among the sources of a job too, under the same roles, so
 * who said an entry is asked of the entry. Three of hers are left out: one that only says to go on,
 * which would take the place of one that says something; one sent before the job ended, for she had
 * not seen its result; and an answer to a question the agent asked with its tool, which can hold the
 * agent's words and says little without the question. The body tells each as what it is.
 */
async function saidAfter(
  id: number | null,
  rows: readonly ProcessRow[],
  { registro }: Environment,
): Promise<SaidAfterJob[]> {
  if (id === null) return [];
  try {
    const job = rows.find((row) => row.id === id) ?? (await registro.processes([id]))[0];
    if (!job) return [];
    // Past `lastSaid` another job had begun: what she said may be about that one.
    const ids = job.sources
      .filter(({ role }) => role === "after" || role === "other_job")
      .map(({ eventId }) => eventId)
      .filter((eventId) => eventId > id && eventId <= job.lastSaid)
      .sort((left, right) => right - left);
    const parts = await registro.eventParts(ids.slice(0, SAID_AFTER_READ), {
      headChars: SAID_AFTER_HEAD,
    });
    const said = parts.flatMap((part): SaidAfterJob[] => {
      if (part.kind !== "message" || part.actor !== "person") return [];
      if (isPromptEntry(part) || sentBeforeEnd(part, job.endedAt)) return [];
      const text = part.head.replace(FILES_LINE, "");
      if (!text.trim() || isBareContinuation(text)) return [];
      const isCut = text === part.head && part.length > SAID_AFTER_HEAD;
      // Past them a cut can fall inside the line of files.
      const kept = isCut ? [...text].slice(0, SAID_AFTER_CHARS).join("") : text;
      return [{ job: id, id: part.id, at: part.at, text: kept, isCut }];
    });
    return said.slice(0, SAID_AFTER);
  } catch {
    return [];
  }
}

/** The details of an opened entry take one line of at most this many characters. */
const DETAILS_CHARS = 600;

/**
 * An opened entry: where it stands among its neighbours, then its text, then how to read on.
 *
 * The registro counts the text in characters (code points) and hands out up to 16,000 of them,
 * which may be twice as many code units. When they do not fit the cap, the text ends earlier, on
 * a whole character, and the last line gives the offset of the first character left out: reading
 * on from there loses and repeats nothing.
 */
function openedText(
  opened: MemoryOpened,
  ignored: string | null,
  beganJob: boolean,
  environment: Environment,
): string {
  const { entry } = opened;
  const { zone, cap } = environment;
  const length = Math.max(entry.length, opened.offset);
  const details = clipped(detailsOf(entry, zone).join("; "), DETAILS_CHARS);
  /** The answer that shows `text`, the next `characters` characters of the entry's text. */
  const write = (neighbours: boolean, text: string, characters: number): string => {
    const end = opened.offset + characters;
    return [
      `Memory entry #${entry.id}: characters ${opened.offset} to ${end} of ${length}.`,
      clockNote(environment),
      ...(ignored ? [ignored] : []),
      ...(neighbours ? opened.before.map((neighbour) => lineOf(neighbour, zone)) : []),
      `${headOfLine(entry, zone)} ${tagOf(entry)}(this entry; its text is below)`,
      ...(neighbours ? opened.after.map((neighbour) => lineOf(neighbour, zone)) : []),
      ...(details ? [`Details of #${entry.id}: ${details}.`] : []),
      ...(beganJob ? [beganJobLine(entry.id)] : []),
      `--- text of #${entry.id}, characters ${opened.offset} to ${end} of ${length} ---`,
      text,
      "--- end of the text shown ---",
      end < length
        ? `More text: characters ${end} to ${length} are not shown. Call open again with id ${entry.id} and offset ${end}.`
        : `End of entry #${entry.id}.`,
    ].join("\n");
  };

  const whole = write(true, opened.text, (opened.nextOffset ?? length) - opened.offset);
  if (whole.length <= cap) return whole;
  // The text must end earlier. The entries around stay while they leave the text at least half
  // of the answer: only an answer much smaller than the product's leaves them out.
  const neighbours = cap - write(true, "", 0).length >= cap / 2;
  let room = cap - write(neighbours, "", 0).length;
  for (;;) {
    const kept = headWithin(opened.text, room);
    const answer = write(neighbours, kept.text, kept.characters);
    // Unreachable past the first condition: LEAST_CAP leaves room for some of the text.
    if (answer.length <= cap || !kept.text) return withinCap(answer, cap);
    // The offsets written took more digits than those of an empty text: give them their room.
    room = kept.text.length - (answer.length - cap);
  }
}

const TOOLS: Record<MemoryToolName, (args: unknown, environment: Environment) => Promise<Answer>> =
  { search, open, timeline };
