import type { MemoryEventPart, MemoryMeta } from "./events";
import type { ProcessEnded, ProcessSource, ProcessSourceRole } from "./process-types";
import { acpKind, isBareContinuation, NATIVE_READERS } from "./resume-notice";

/**
 * What a job is: the rule that reads an agent's record and says which jobs are in it, what each
 * was asked for, what was done for it, how it ended and what the person said around it. Bastion
 * reads the record; no model and no guess about a topic takes part. Pure code: no clock, no
 * storage, and the same entries always give the same jobs.
 */

/** An exchange with at least this many steps is a job. `[ASSUMED]` */
export const PROCESS_MIN_STEPS = 2;
/** The person's messages before a request that belong to its context, and how old they may be. */
export const PROCESS_BEFORE = 2;
export const PROCESS_BEFORE_MS = 2 * 3_600_000;
/** The person's messages after a job that may be about it, and how late they may come. */
export const PROCESS_AFTER = 6;
export const PROCESS_AFTER_MS = 4 * 24 * 3_600_000;
/**
 * The first characters of each entry that the rule needs: enough to know a command, a message
 * that only says to go on, and what an ACP agent said a call was.
 */
export const PROCESS_ENTRY_HEAD_CHARS = 240;

/** A recorded entry as the rule reads it: `head` holds at least PROCESS_ENTRY_HEAD_CHARS. */
export type ProcessEntry = Omit<MemoryEventPart, "tail">;

/** Something asked of the agent, with everything recorded for it, by id. */
export interface ProcessExchange {
  request: ProcessEntry;
  own: ProcessEntry[];
}

/** One message of the person before or after a job, and what the agent did with it. */
export interface ProcessTalk {
  message: ProcessEntry;
  /** The agent's last answer to it that is not commentary. */
  answer: ProcessEntry | null;
  /** The tool calls that count, and what came of them. */
  steps: ProcessEntry[];
  results: ProcessEntry[];
  /**
   * What else the person said inside that exchange, by id: her answers to what the agent asked
   * with its tool, and the messages to go on that joined it. A correction is often only there.
   */
  said: ProcessEntry[];
  /** It began a job itself. */
  job: boolean;
  /** Said after another job had begun: it may be about that one. */
  later: boolean;
}

export interface ProcessJob {
  request: ProcessEntry;
  /** Everything recorded for it after the request, by id. */
  own: ProcessEntry[];
  /** The tool calls that count, by id. */
  steps: ProcessEntry[];
  ended: ProcessEnded;
  /** The request of the job just before this one, whoever asked for it: this one can go on from it. */
  previous: ProcessEntry | null;
  before: ProcessTalk[];
  after: ProcessTalk[];
  /** When the last of `own` was recorded, a mark of how it ended included. */
  endedAt: number;
}

// --- What an entry is ----------------------------------------------------------------------------

/** Bastion's memory and notebook: looking something up or noting it down is no part of the work. */
const MEMORY_NAMESPACES = ["bastion_memory.", "bastion_notebook."];
/** Calls that keep a plan, ask, look for a tool or wait for one: a plain question can need them. */
const HOUSEKEEPING = new Set([
  "ask_user",
  "update_plan",
  "TodoWrite",
  "ToolSearch",
  "report_intent",
  "BashOutput",
  "TaskOutput",
  "TaskGet",
  "TaskList",
]);

function isUnread({ kind, visibility, tool }: ProcessEntry): boolean {
  return (
    visibility === "trace" ||
    kind === "marker" ||
    MEMORY_NAMESPACES.some((namespace) => (tool ?? "").startsWith(namespace))
  );
}

/**
 * How a mark says that the turn it stands in ended, or null for every other entry. Such a mark is
 * no part of the work, and it is not read: it only tells how the exchange it belongs to ended.
 */
export function endOfMark({ kind, meta }: ProcessEntry): "failed" | "interrupted" | null {
  if (kind !== "marker") return null;
  if (meta.marker === "provider_stopped") return "failed";
  if (meta.marker !== "turn_unfinished") return null;
  return meta.status === "interrupted" ? "interrupted" : "failed";
}

/** An ACP agent names its tools as it likes: the kind it gives a call tells that it only thought. */
function isThought(call: ProcessEntry): boolean {
  return (
    call.meta.native === true &&
    !Object.hasOwn(NATIVE_READERS, call.provider ?? "") &&
    acpKind(call) === "think"
  );
}

/** Whether an entry is a tool call that counts as a step of a job. */
export function isProcessStep(entry: ProcessEntry): boolean {
  return (
    entry.kind === "tool_call" &&
    !isUnread(entry) &&
    !HOUSEKEEPING.has(entry.tool ?? "") &&
    !isThought(entry)
  );
}

/** What the person answered inside a turn, to a question the agent asked with its tool. */
export function isPromptEntry({ kind, key }: ProcessEntry): boolean {
  return kind === "message" && key.startsWith("prompt:");
}

/** What another agent or a research run sent because this agent had asked for it. */
function isAwaited({ actor, meta }: ProcessEntry): boolean {
  return actor === "research" || (actor === "other_agent" && Boolean(meta.replyToMessageId));
}

const isFinalAnswer = ({ kind, meta }: ProcessEntry): boolean =>
  kind === "answer" && meta.phase !== "commentary";

/** The agent's last answer among the entries of one exchange that is not commentary. */
export function lastAnswerOf(own: readonly ProcessEntry[]): ProcessEntry | null {
  return own.findLast(isFinalAnswer) ?? null;
}

const callKey = ({ turnId, callId }: ProcessEntry) => JSON.stringify([turnId, callId]);

/** Finds the result of a call among these entries: the two share the turn id and the call id. */
export function resultFinder(
  entries: readonly ProcessEntry[],
): (call: ProcessEntry) => ProcessEntry | null {
  const results = new Map<string, ProcessEntry>();
  for (const entry of entries) {
    if (entry.kind !== "tool_result" || !entry.callId) continue;
    const key = callKey(entry);
    if (!results.has(key)) results.set(key, entry);
  }
  return (call) => (call.callId ? (results.get(callKey(call)) ?? null) : null);
}

export const isFailedResult = (result: { meta: MemoryMeta } | null): boolean =>
  result?.meta.isError === true;

// --- Exchanges -----------------------------------------------------------------------------------

/** Every request of the record with what belongs to it, before continuations are joined. */
function requestsIn(entries: readonly ProcessEntry[]): ProcessExchange[] {
  const exchanges: ProcessExchange[] = [];
  const turns = new Map<string, ProcessExchange>();
  let current = null as ProcessExchange | null;

  /** The exchange an entry belongs to: that of its turn, wherever the record has gone since. */
  const place = ({ turnId }: ProcessEntry): ProcessExchange | null => {
    const known = turnId ? turns.get(turnId) : undefined;
    if (known) return known;
    if (turnId && current) turns.set(turnId, current);
    return current;
  };

  for (const entry of entries) {
    if (entry.origin === "import") continue;
    if (entry.origin === "sweep") {
      // Found in the provider's files later: it completes a turn that is known, and starts nothing.
      if (entry.kind === "message" || isUnread(entry) || !entry.turnId) continue;
      turns.get(entry.turnId)?.own.push(entry);
      continue;
    }
    if (endOfMark(entry)) {
      // By its turn where it carries one. It ends nothing and begins nothing.
      const isKnown = entry.turnId !== null && turns.has(entry.turnId);
      if (isKnown || current?.request.origin === entry.origin) place(entry)?.own.push(entry);
      continue;
    }
    if (isUnread(entry)) {
      // Not read, but it can be the first of its turn: a late entry of that turn is then known.
      if (current?.request.origin === entry.origin) place(entry);
      continue;
    }
    // Planted history and what is said now are never one exchange.
    if (current && current.request.origin !== entry.origin) current = null;
    if (entry.kind !== "message" || isPromptEntry(entry)) {
      place(entry)?.own.push(entry);
      continue;
    }
    if (entry.actor === "person" && entry.head.startsWith("/")) {
      current = null;
      continue;
    }
    if (current && isAwaited(entry)) {
      place(entry)?.own.push(entry);
      continue;
    }
    current = { request: entry, own: [] };
    exchanges.push(current);
    place(entry);
  }
  return exchanges;
}

const isContinuation = ({ request }: ProcessExchange): boolean =>
  request.actor === "person" && isBareContinuation(request.head);

/** An exchange ended as the last of these says: its result, a step, or a mark. */
function endOf({ own }: Pick<ProcessExchange, "own">): ProcessEnded {
  for (const entry of own.toReversed()) {
    if (isProcessStep(entry)) return "no_answer";
    if (isFinalAnswer(entry)) {
      const { status } = entry.meta;
      return status === "failed" || status === "interrupted" ? status : "finished";
    }
    const marked = endOfMark(entry);
    if (marked) return marked;
  }
  return "no_answer";
}

/**
 * The place of the exchange that a message to go on joins when it leads to work: the nearest that
 * is not itself only such a message, or the last one when there is none.
 */
export function joinedPlace(exchanges: readonly ProcessExchange[]): number {
  const last = exchanges.length - 1;
  for (let place = last; place >= 0; place -= 1) {
    if (exchanges[place].request.origin !== exchanges[last].request.origin) break;
    if (!isContinuation(exchanges[place])) return place;
  }
  return last;
}

/**
 * The exchanges of a record, in order. A message that only says to go on is joined to what it goes
 * on with: when it led to work, to the nearest exchange that is more than such a message, with
 * those between them ("ok", then "sim"); else to the one before it, when that had not finished.
 * `entries` come in order of id.
 */
export function exchangesIn(entries: readonly ProcessEntry[]): ProcessExchange[] {
  const joined: ProcessExchange[] = [];
  for (const exchange of requestsIn(entries)) {
    const last = joined.at(-1);
    const led = exchange.own.some(isProcessStep);
    if (
      last &&
      last.request.origin === exchange.request.origin &&
      isContinuation(exchange) &&
      (led || endOf(last) !== "finished")
    ) {
      const place = led ? joinedPlace(joined) : joined.length - 1;
      const between = [...joined.splice(place + 1), exchange];
      const target = joined[place];
      // By id again: a late entry of the first turn can stand after the message that joins it.
      target.own = [
        ...target.own,
        ...between.flatMap(({ request, own }) => [request, ...own]),
      ].sort((left, right) => left.id - right.id);
      continue;
    }
    joined.push(exchange);
  }
  return joined;
}

// --- Jobs ----------------------------------------------------------------------------------------

interface Judged extends ProcessExchange {
  steps: ProcessEntry[];
  job: boolean;
  endedAt: number;
}

function talkOf({ request, own, steps, job }: Judged, later: boolean): ProcessTalk {
  const resultOf = resultFinder(own);
  return {
    message: request,
    answer: lastAnswerOf(own),
    steps,
    results: steps.flatMap((step) => resultOf(step) ?? []),
    said: own.filter(({ kind, actor }) => kind === "message" && actor === "person"),
    job,
    later,
  };
}

/** Whether a job that ended then still counts as the one just before a request made at `at`. */
export const isJustBefore = (endedAt: number, at: number): boolean =>
  at - endedAt <= PROCESS_BEFORE_MS;

/** What stands before a request. `contextOf` of process-builder looks for the same things. */
function beforeOf(
  exchanges: readonly Judged[],
  index: number,
): Pick<ProcessJob, "previous" | "before"> {
  const { at } = exchanges[index].request;
  const before: ProcessTalk[] = [];
  for (let back = index - 1; back >= 0 && before.length < PROCESS_BEFORE; back -= 1) {
    const exchange = exchanges[back];
    if (exchange.job) {
      return { previous: isJustBefore(exchange.endedAt, at) ? exchange.request : null, before };
    }
    if (exchange.request.actor !== "person") continue;
    if (at - exchange.request.at > PROCESS_BEFORE_MS) break;
    before.unshift(talkOf(exchange, false));
  }
  return { previous: null, before };
}

/** What follows in the record, and not by the clock, which can be set back in between. */
function afterOf(exchanges: readonly Judged[], index: number, endedAt: number): ProcessTalk[] {
  const after: ProcessTalk[] = [];
  let later = false;
  for (let next = index + 1; next < exchanges.length && after.length < PROCESS_AFTER; next += 1) {
    const exchange = exchanges[next];
    const { request } = exchange;
    if (request.actor === "person" && request.at - endedAt <= PROCESS_AFTER_MS) {
      after.push(talkOf(exchange, later));
    }
    // Whoever asked for it: what she says next can be about a routine's job just as well.
    if (exchange.job) later = true;
  }
  return after;
}

/** The jobs of a record, in order. `entries` come in order of id. */
export function jobsIn(entries: readonly ProcessEntry[]): ProcessJob[] {
  const exchanges = exchangesIn(entries).map((exchange): Judged => {
    const steps = exchange.own.filter(isProcessStep);
    return {
      ...exchange,
      steps,
      job: steps.length >= PROCESS_MIN_STEPS && !isContinuation(exchange),
      endedAt: exchange.own.at(-1)?.at ?? exchange.request.at,
    };
  });
  return exchanges.flatMap((exchange, index) => {
    if (!exchange.job) return [];
    const { request, own, steps, endedAt } = exchange;
    return [
      {
        request,
        own,
        steps,
        ended: endOf(exchange),
        ...beforeOf(exchanges, index),
        after: afterOf(exchanges, index, endedAt),
        endedAt,
      },
    ];
  });
}

/**
 * The newest thing the person said after a job that was not after another one had begun: a message,
 * or what she answered or added inside its exchange.
 */
export function lastSaidOf({ after }: ProcessJob): ProcessEntry | null {
  let newest = null as ProcessEntry | null;
  for (const { message, said, later } of after) {
    if (later) continue;
    for (const entry of [message, ...said]) if (entry.id > (newest?.id ?? 0)) newest = entry;
  }
  return newest;
}

/**
 * Every entry a job rests on, by id, also those its body leaves out. Whenever the body of a job
 * would change, so do these, `ended`, `endedAt` or `lastSaidOf`: that is how a build knows what to
 * write again, before it reads any text. A mark of how a turn ended is not among them: its words
 * are Bastion's, and the record finds jobs by the words of their sources. All the agent did on the
 * way is `step`, also a plan, a question or a comment; `isProcessStep` tells which of them count.
 */
export function processSources(job: ProcessJob): ProcessSource[] {
  const roles = new Map<number, ProcessSourceRole>([[job.request.id, "request"]]);
  const add = (role: ProcessSourceRole, entries: readonly (ProcessEntry | null | undefined)[]) => {
    for (const entry of entries) if (entry) roles.set(entry.id, role);
  };
  add("other_job", [job.previous]);
  for (const { message, said, answer } of job.before) add("before", [message, ...said, answer]);
  for (const entry of job.own) {
    if (entry.kind !== "marker") add(entry.kind === "message" ? "said" : "step", [entry]);
  }
  add("result", [lastAnswerOf(job.own)]);
  for (const { message, said, answer, steps, results, job: isJob } of job.after) {
    // One that is a job has its own memory, and its words find that one. Its last step is here
    // because it moves whenever that job grows, and this body tells how many steps it had.
    add(isJob ? "other_job" : "after", [message, ...said]);
    add("after", isJob ? [steps.at(-1)] : [answer, ...steps, ...results]);
  }
  return [...roles]
    .map(([eventId, role]) => ({ eventId, role }))
    .sort((left, right) => left.eventId - right.eventId);
}
