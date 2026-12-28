import { type MemoryEventPart, type MemoryMeta, markerKey } from "./events";
import type { ProcessEnded, ProcessSource, ProcessSourceRole } from "./process-types";
import { acpKind, isBareContinuation, NATIVE_READERS, saysToGoOn } from "./resume-notice";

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
  /** The agent wrote in its notebook in it: such a call is not read, and not in `own`. */
  noted?: true;
  /** What it was made of when a message to go on was last joined to it: that message's id is `by`. */
  joined?: { by: number; from: ProcessExchange[] };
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
  /** Said after the job, but sent before it ended: she had not seen its result. */
  early: boolean;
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
/** Those that write in the notebook. A request can begin with a lookup, and seldom with one of these. */
const NOTEBOOK_WRITERS = new Set(
  ["note", "replace", "withdraw", "done"].map((name) => `bastion_notebook.${name}`),
);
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

const isOfMemory = ({ tool }: ProcessEntry): boolean =>
  MEMORY_NAMESPACES.some((namespace) => (tool ?? "").startsWith(namespace));

function isUnread(entry: ProcessEntry): boolean {
  return entry.visibility === "trace" || entry.kind === "marker" || isOfMemory(entry);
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

/** How the key of a `provider_stopped` mark begins: the rest is its turn, which it has nowhere else. */
const STOPPED_KEY = markerKey("provider_stopped", "");

/** The turn of an entry or a mark; null when it cannot be told. */
function turnOf({ turnId, meta, key }: ProcessEntry): string | null {
  if (turnId) return turnId;
  const isKeyed = meta.marker === "provider_stopped" && key.startsWith(STOPPED_KEY);
  return (isKeyed && key.slice(STOPPED_KEY.length)) || null;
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
      const exchange = current?.request.origin === entry.origin ? place(entry) : null;
      if (exchange && entry.kind === "tool_call" && NOTEBOOK_WRITERS.has(entry.tool ?? "")) {
        exchange.noted = true;
      }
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

/** Nothing but a message to go on: one that led to a step while nothing stood before it is more. */
const isOnlyToGoOn = (exchange: ProcessExchange): boolean =>
  isContinuation(exchange) && !exchange.own.some(isProcessStep);

/** How an exchange ended, and whether the agent then only answered. */
export interface ProcessEnd {
  ended: ProcessEnded;
  /** A turn did not complete, and an answer came after it with no step in between. */
  answeredAfter: boolean;
}

/**
 * An exchange ended as the last of these says: its result, a step, or a mark. But an answer alone
 * does not finish what an earlier turn left undone: with no step since, it ended as that turn did.
 * What stands before the answer in its own turn says nothing: that turn did complete.
 */
export function endOf({ own }: Pick<ProcessExchange, "own">): ProcessEnd {
  let answer = null as ProcessEntry | null;
  for (const entry of own.toReversed()) {
    if (isProcessStep(entry))
      return { ended: answer ? "finished" : "no_answer", answeredAfter: false };
    const isAnswer = isFinalAnswer(entry);
    const { status } = entry.meta;
    const undone =
      isAnswer && (status === "failed" || status === "interrupted") ? status : endOfMark(entry);
    if (undone && !answer) return { ended: undone, answeredAfter: false };
    if (undone) {
      const turn = turnOf(entry);
      if (!turn || turn !== answer?.turnId) return { ended: undone, answeredAfter: true };
    }
    if (isAnswer) answer ??= entry;
  }
  return { ended: answer ? "finished" : "no_answer", answeredAfter: false };
}

const isFinished = (exchange: ProcessExchange): boolean => endOf(exchange).ended === "finished";

/** When the last of an exchange was recorded. */
const endedAtOf = ({ request, own }: ProcessExchange): number => own.at(-1)?.at ?? request.at;

/** A message to go on that was joined to an exchange: the person says nothing else inside one. */
const isJoined = (entry: ProcessEntry): boolean =>
  entry.kind === "message" && entry.actor === "person" && !isPromptEntry(entry);

/** The entry with which an exchange was last taken up: its request, or a message to go on. */
const lastAskedOf = ({ request, own }: ProcessExchange): number =>
  own.findLast(isJoined)?.id ?? request.id;

/**
 * The place of the exchange that a message to go on joins when it leads to work, by `recent`, in
 * the order in which they were last taken up: the nearest that is not itself only such a message,
 * or the last one when there is none.
 */
function joinedPlace(recent: readonly ProcessExchange[]): number {
  const last = recent.length - 1;
  for (let place = last; place >= 0; place -= 1) {
    if (recent[place].request.origin !== recent[last].request.origin) break;
    if (!isOnlyToGoOn(recent[place])) return place;
  }
  return last;
}

/**
 * Whether something the person said is a note she gave on the way ("Lembre que o teto é R$ 57 mil"),
 * and not a request: it finished, the agent did no step for it, and wrote in its notebook.
 * Without such a call it is not told from a request that waits for her to say go on.
 */
const isNote = (exchange: ProcessExchange): boolean =>
  exchange.noted === true &&
  exchange.request.actor === "person" &&
  !isContinuation(exchange) &&
  !exchange.own.some(isProcessStep) &&
  isFinished(exchange);

/**
 * Whether it can still become such a note: the agent did no step for it, and it did not finish. Its
 * answer can come from the provider's files later, or once she says "ok".
 */
const canBeNote = (exchange: ProcessExchange): boolean =>
  exchange.request.actor === "person" &&
  !isContinuation(exchange) &&
  !exchange.own.some(isProcessStep) &&
  !isFinished(exchange);

/**
 * What a message that says to go on, and leads to work, finds before it: `recent` without the notes
 * that stand nearest, up to the first exchange that is neither a note nor only a message to go on.
 */
function pastNotes<Exchange extends ProcessExchange>(
  recent: readonly Exchange[],
): readonly Exchange[] {
  const origin = recent.at(-1)?.request.origin;
  let from = recent.length;
  const kept: Exchange[] = [];
  for (; from > 0 && recent[from - 1].request.origin === origin; from -= 1) {
    const exchange = recent[from - 1];
    if (isNote(exchange)) continue;
    if (!isOnlyToGoOn(exchange)) break;
    kept.unshift(exchange);
  }
  return from + kept.length === recent.length ? recent : [...recent.slice(0, from), ...kept];
}

/** Whether something is there to go on with, and not only messages that say so. */
const hasMore = (recent: readonly ProcessExchange[], origin: string): boolean => {
  const nearest = recent[joinedPlace(recent)];
  return nearest?.request.origin === origin && !isOnlyToGoOn(nearest);
};

/** Whether what the person asked for did not finish, and is not too old to go on with at `at`. */
const isWaiting = (exchange: ProcessExchange, at: number): boolean =>
  !isFinished(exchange) && at - endedAtOf(exchange) <= PROCESS_AFTER_MS;

/**
 * The place of what the person left unfinished behind `nearest`, when all that came since was asked
 * by others and finished: "continue" is then about hers, and not about the job of a routine that
 * ran before she was back. Null when there is no such one. Asked only for a message that says to go
 * on: a yes ("ok", "sim") answers what came last, which can be the question of a routine's job.
 */
function waitingBehind(
  recent: readonly ProcessExchange[],
  nearest: number,
  at: number,
): number | null {
  for (let place = nearest; place >= 0; place -= 1) {
    const exchange = recent[place];
    if (exchange.request.actor === "person") {
      const isSameOrigin = exchange.request.origin === recent[nearest].request.origin;
      return place < nearest && isSameOrigin && isWaiting(exchange, at) ? place : null;
    }
    if (!isFinished(exchange)) return null;
  }
  return null;
}

/**
 * The place of what a message to go on joins to get to hers at `waiting`: that one, or, when hers is
 * itself only such a message that failed at once ("ok"), what they both go on with. Null when that
 * was asked by somebody else: she left nothing of her own.
 */
function herPlace(recent: readonly ProcessExchange[], waiting: number): number | null {
  const place = joinedPlace(recent.slice(0, waiting + 1));
  return recent[place].request.actor === "person" ? place : null;
}

/**
 * The exchanges of a record, by their requests. A message that only says to go on is joined to what
 * it goes on with: when it led to work, to the nearest exchange that is more than such a message,
 * with those between them ("ok", then "sim"); else to the one before it, when that had not finished.
 * One that is no mere yes joins what she left unfinished, past what others asked for meanwhile
 * (`waitingBehind`), and when it led to work it passes over the notes she gave on the way
 * (`pastNotes`): the entries of one exchange can then stand around another. `entries` come in order
 * of id.
 */
export function exchangesIn(entries: readonly ProcessEntry[]): ProcessExchange[] {
  // In the order in which they were last taken up: what is nearest is what she last went on with.
  const recent: ProcessExchange[] = [];
  for (const exchange of requestsIn(entries)) {
    const { request, own } = exchange;
    const led = own.some(isProcessStep);
    const goesOn = isContinuation(exchange) && saysToGoOn(request.head);
    const past = led && goesOn ? pastNotes(recent) : recent;
    // With nothing behind it, what looks like a note is what she goes on with.
    const found = hasMore(past, request.origin) ? past : recent;
    if (found.at(-1)?.request.origin === request.origin && isContinuation(exchange)) {
      const nearest = led ? joinedPlace(found) : found.length - 1;
      const waiting = goesOn ? waitingBehind(found, nearest, request.at) : null;
      // One that led to nothing does not join another that did not either.
      const hers =
        waiting !== null && (led || !isOnlyToGoOn(found[waiting]))
          ? herPlace(found, waiting)
          : null;
      const place = hers ?? nearest;
      const target = found[place];
      if (led || !isFinished(target)) {
        const between = hers !== null && waiting !== null ? found.slice(hers + 1, waiting + 1) : [];
        const others = [...between, ...found.slice(nearest + 1), exchange];
        // What it joins leaves its place; what it passed over stays, in the same order.
        const from = recent.lastIndexOf(target);
        const passed = recent
          .splice(from)
          .filter((other) => other !== target && !others.includes(other));
        recent.push(...passed, {
          request: target.request,
          // By id again: a late entry of the first turn can stand after the message that joins it.
          own: [...target.own, ...others.flatMap((joined) => [joined.request, ...joined.own])].sort(
            (left, right) => left.id - right.id,
          ),
          ...([target, ...others].some(({ noted }) => noted) ? { noted: true } : {}),
          joined: { by: request.id, from: [target, ...others.slice(0, -1)] },
        });
        continue;
      }
    }
    recent.push(exchange);
  }
  return recent.sort((left, right) => left.request.id - right.request.id);
}

/**
 * The exchanges that what is recorded next can still belong to: `last`, those that a message to go
 * on would join as things stand, the last one among them; and `waiting`, what the person left
 * unfinished before others asked for something, whether that has finished or still may, with what
 * a message to go on would then join, and what stands behind the notes she gave last, and behind
 * what can still become one.
 */
export function growingIn<Exchange extends ProcessExchange>(
  exchanges: readonly Exchange[],
  now: number,
): { last: Exchange[]; waiting: Exchange[] } {
  const recent = [...exchanges].sort((left, right) => lastAskedOf(left) - lastAskedOf(right));
  const last = recent.slice(joinedPlace(recent));
  const waiting = new Set<Exchange>();
  for (let left: readonly Exchange[] = recent; ; ) {
    const found = pastNotes(left);
    // Planted history and what is said now are never one exchange.
    if (found.at(-1)?.request.origin !== recent.at(-1)?.request.origin) break;
    const nearest = joinedPlace(found);
    const before = found.slice(0, nearest + 1);
    const hers = before.findLastIndex(({ request }) => request.actor === "person");
    const isBehind = hers >= 0 && hers < nearest && isWaiting(found[hers], now);
    const from = isBehind ? herPlace(found, hers) : null;
    if (from !== null) for (const exchange of found.slice(from, hers + 1)) waiting.add(exchange);
    if (found !== recent) for (const exchange of found.slice(nearest)) waiting.add(exchange);
    // Once it is a note, a message to go on finds what stands before it: that must not close.
    const unsure = found[from ?? nearest];
    if (!canBeNote(unsure)) break;
    left = found.filter((exchange) => exchange !== unsure);
  }
  return { last, waiting: [...waiting] };
}

// --- Jobs ----------------------------------------------------------------------------------------

export interface JudgedExchange extends ProcessExchange {
  /** The tool calls that count. */
  steps: ProcessEntry[];
  job: boolean;
  endedAt: number;
}

function judged(exchange: ProcessExchange): JudgedExchange {
  const steps = exchange.own.filter(isProcessStep);
  return {
    ...exchange,
    steps,
    job: steps.length >= PROCESS_MIN_STEPS && !isContinuation(exchange),
    endedAt: endedAtOf(exchange),
  };
}

/** The exchanges of a record, each with what it amounts to. `entries` come in order of id. */
export const judgedIn = (entries: readonly ProcessEntry[]): JudgedExchange[] =>
  exchangesIn(entries).map(judged);

/** An exchange at its place among the others. */
interface Placed {
  place: number;
  exchange: JudgedExchange;
}

export interface Around {
  /**
   * What stands before the request of the exchange at `place`, the last taken up first, each as it
   * then stood: one that the person went on with later is what it was before she did. So what is
   * said of it here does not change when she does.
   */
  before: (place: number) => Iterable<Placed>;
  /**
   * What was asked after the exchange at `place` was last taken up, in order; `began` is false for
   * a message to go on, with which an earlier exchange was taken up again.
   */
  after: (place: number) => Iterable<Placed & { began: boolean }>;
  /**
   * From where to read so that this exchange is whole and none that stands around it is cut, and so
   * that a message that only says to go on stands there with what it goes on with: a later one
   * would else join another exchange than it does when all is read.
   */
  start: (place: number) => number;
}

/** What stands around each exchange, where the entries of one can stand around another. */
export function aroundIn(exchanges: readonly JudgedExchange[]): Around {
  const asked = exchanges
    .flatMap(({ request, own }, place) =>
      [request, ...own.filter(isJoined)].map(({ id }) => ({ id, place })),
    )
    .sort((left, right) => left.id - right.id);
  const first = new Map<number, number>();
  const last = new Map<number, number>();
  for (const [index, { place }] of asked.entries()) {
    if (!first.has(place)) first.set(place, index);
    last.set(place, index);
  }
  const starts = exchanges.map((_, place) => place);
  for (const [place, exchange] of exchanges.entries()) {
    if (isOnlyToGoOn(exchange)) {
      let back = (first.get(place) ?? 0) - 1;
      while (back >= 0 && isOnlyToGoOn(exchanges[asked[back].place])) back -= 1;
      if (back >= 0) starts[place] = Math.min(starts[place], starts[asked[back].place]);
    }
    const end = asked[last.get(place) ?? 0].id;
    for (let next = place + 1; exchanges[next]?.request.id < end; next += 1) {
      starts[next] = Math.min(starts[next], starts[place]);
    }
  }
  /** What an exchange was before she went on with it after the request `id`, if she did. */
  const asItStood = (exchange: ProcessExchange, id: number): ProcessExchange[] =>
    exchange.joined && exchange.joined.by > id
      ? exchange.joined.from.flatMap((part) => asItStood(part, id))
      : [exchange];
  return {
    start: (place) => starts[place],
    *before(place) {
      const { id } = exchanges[place].request;
      /** Of those that were found, by their places: what is still to come. */
      const found = new Map<number, ProcessExchange[]>();
      for (let back = (first.get(place) ?? 0) - 1; back >= 0; back -= 1) {
        const { id: askedAt, place: other } = asked[back];
        const exchange = exchanges[other];
        if (!exchange.joined || exchange.joined.by < id) {
          if (last.get(other) === back) yield { place: other, exchange };
          continue;
        }
        const parts = found.get(other) ?? asItStood(exchange, id);
        found.set(other, parts);
        const part = parts.find((one) => lastAskedOf(one) === askedAt);
        if (part) yield { place: other, exchange: judged(part) };
      }
    },
    *after(place) {
      for (let next = (last.get(place) ?? asked.length) + 1; next < asked.length; next += 1) {
        const other = asked[next].place;
        yield { place: other, exchange: exchanges[other], began: next === first.get(other) };
      }
    },
  };
}

function talkOf(
  { request, own, steps, job }: JudgedExchange,
  { later, early }: Pick<ProcessTalk, "later" | "early">,
): ProcessTalk {
  const resultOf = resultFinder(own);
  return {
    message: request,
    answer: lastAnswerOf(own),
    steps,
    results: steps.flatMap((step) => resultOf(step) ?? []),
    said: own.filter(({ kind, actor }) => kind === "message" && actor === "person"),
    job,
    later,
    early,
  };
}

/** Whether a job that ended then still counts as the one just before a request made at `at`. */
export const isJustBefore = (endedAt: number, at: number): boolean =>
  at - endedAt <= PROCESS_BEFORE_MS;

/** What stands before a request. `contextOf` of process-builder looks for the same things. */
function beforeOf(
  { request: { at } }: ProcessExchange,
  standing: Iterable<Placed>,
): Pick<ProcessJob, "previous" | "before"> {
  const before: ProcessTalk[] = [];
  for (const { exchange } of standing) {
    if (exchange.job) {
      return { previous: isJustBefore(exchange.endedAt, at) ? exchange.request : null, before };
    }
    if (exchange.request.actor !== "person") continue;
    if (at - exchange.request.at > PROCESS_BEFORE_MS) break;
    before.unshift(talkOf(exchange, { later: false, early: false }));
    if (before.length === PROCESS_BEFORE) break;
  }
  return { previous: null, before };
}

/**
 * Whether an entry was sent before the job that ended then had its end: a message of hers that
 * waited in the queue while the agent worked is recorded after the result, which she had not seen.
 */
export const sentBeforeEnd = ({ meta }: Pick<ProcessEntry, "meta">, endedAt: number): boolean =>
  typeof meta.sentAt === "number" && meta.sentAt < endedAt;

/** What follows in the record, and not by the clock, which can be set back in between. */
function afterOf(
  { endedAt }: JudgedExchange,
  following: Iterable<Placed & { began: boolean }>,
): ProcessTalk[] {
  const after: ProcessTalk[] = [];
  let later = false;
  for (const { exchange, began } of following) {
    const { request } = exchange;
    if (began && request.actor === "person" && request.at - endedAt <= PROCESS_AFTER_MS) {
      after.push(talkOf(exchange, { later, early: sentBeforeEnd(request, endedAt) }));
      if (after.length === PROCESS_AFTER) break;
    }
    // Whoever asked for it, and also when it was only taken up again: what she says next can be
    // about a routine's job just as well.
    if (exchange.job) later = true;
  }
  return after;
}

/** The jobs of a record, in order. `entries` come in order of id. */
export function jobsIn(entries: readonly ProcessEntry[]): ProcessJob[] {
  const exchanges = judgedIn(entries);
  const around = aroundIn(exchanges);
  return exchanges.flatMap((exchange, place) => {
    if (!exchange.job) return [];
    const { request, own, steps, endedAt } = exchange;
    return [
      {
        request,
        own,
        steps,
        ended: endOf(exchange).ended,
        ...beforeOf(exchange, around.before(place)),
        after: afterOf(exchange, around.after(place)),
        endedAt,
      },
    ];
  });
}

/**
 * The newest thing the person said after a job that was not after another one had begun: a message,
 * or what she answered or added inside its exchange. What she sent before the job ended says
 * nothing of its result, and is passed over.
 */
export function lastSaidOf({ after, endedAt }: ProcessJob): ProcessEntry | null {
  let newest = null as ProcessEntry | null;
  for (const { message, said, later } of after) {
    if (later) continue;
    for (const entry of [message, ...said]) {
      if (sentBeforeEnd(entry, endedAt)) continue;
      if (entry.id > (newest?.id ?? 0)) newest = entry;
    }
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
