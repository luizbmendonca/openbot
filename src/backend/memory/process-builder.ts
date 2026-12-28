import type { MemoryEventPart } from "./events";
import {
  PROCESS_BODY_VERSION,
  PROCESS_TEXT_CHARS,
  processBody,
  processTextIds,
} from "./process-body";
import {
  type Around,
  aroundIn,
  endOfMark,
  growingIn,
  isJustBefore,
  type JudgedExchange,
  jobsIn,
  judgedIn,
  lastSaidOf,
  PROCESS_AFTER,
  PROCESS_AFTER_MS,
  PROCESS_BEFORE,
  PROCESS_BEFORE_MS,
  PROCESS_ENTRY_HEAD_CHARS,
  type ProcessEntry,
  type ProcessJob,
  processSources,
} from "./process-jobs";
import type { ProcessBuilt, ProcessEnded, ProcessRow } from "./process-types";
import type { Registro } from "./registro";

/**
 * One build pass over an agent's record: it reads what was said and done since the place where the
 * last pass left off, finds the jobs, and writes the memories that are new or have changed. No
 * model takes part and it sets no timer: `AgentMemory` says when a pass runs, and gives it a record
 * whose every call is a short step of its own, so that nothing waits for a whole pass.
 */

/**
 * The entries a pass reads again at most, not counting the job just before the oldest one that can
 * still change. When more follow that one, it closes. `[ASSUMED]`
 */
export const PROCESS_REREAD = 3_000;
/** Entries read in one step. */
const PAGE = 250;
/** Entries whose texts are read in one step, and about how many characters those texts have. */
const TEXTS_PAGE = 500;
const TEXTS_CHARS = 1_000_000;
/** Whole jobs read in one step. */
const ROWS_PAGE = 10;
/**
 * Memories written in one step. Almost every pass writes one or two; one word of hers can be said
 * after each of the hundreds of jobs that a routine left open in four days.
 */
const WRITE_PAGE = 10;
/** A pass that another one overtook begins again, this many times in all. */
const TRIES = 2;

/** How far the building of an agent's memories of jobs got: ids of entries. */
export interface ProcessBuildState {
  /** Everything after this entry is read again. */
  read: number;
  /** A job whose request comes before this entry is closed: it is never written again. */
  open: number;
}

const stateText = ({ read, open }: ProcessBuildState): string => JSON.stringify({ read, open });

/**
 * The state of a record that has none: what was said and done until now makes no memory. It is
 * what `startProcesses` of the record takes.
 */
export function firstProcessState(lastEventId: number): string {
  return stateText({ read: lastEventId, open: lastEventId + 1 });
}

/** A state as it was written; one that cannot be read begins again at the last entry. */
function readState(text: string, lastEventId: number): ProcessBuildState {
  try {
    const { read, open } = JSON.parse(text) as ProcessBuildState;
    if (Number.isSafeInteger(read) && Number.isSafeInteger(open) && read >= 0 && open > read) {
      return { read, open };
    }
  } catch {
    // Below.
  }
  return { read: lastEventId, open: lastEventId + 1 };
}

/** What a pass begins from, all of it read in one step. */
export interface ProcessBuildStart {
  state: string;
  lastEventId: number;
  /** The key of the message whose turn is under way, or null when none is. */
  underWay: string | null;
}

export type ProcessBuildRegistro = Pick<
  Registro,
  "eventsAfter" | "eventParts" | "processes" | "writeProcesses"
>;

export interface ProcessBuildPass {
  registro: ProcessBuildRegistro;
  start: () => Promise<ProcessBuildStart>;
  /** The clock of memory. It decides when a job closes, and nothing of a body. */
  now: () => number;
  /** The zone of the bodies made for the first time; a rebuild keeps the one it finds. */
  timeZone: string;
}

/** A memory that was written: numbers and codes only. */
export interface BuiltJob {
  /** The number the agent knows the job by: negative. */
  id: number;
  rebuilt: boolean;
  steps: number;
  ended: ProcessEnded;
  /** The length of its body. */
  chars: number;
  /** How many entries it rests on. */
  entries: number;
}

/**
 * Runs a pass and gives the memories it wrote, or null when others wrote meanwhile each time it
 * tried. Rejects as the record does: the state has then not moved, and the next pass begins at the
 * same place and writes what is missing. Each memory is written whole or not at all.
 */
export async function buildProcesses(pass: ProcessBuildPass): Promise<BuiltJob[] | null> {
  for (let left = TRIES; left > 0; left -= 1) {
    const built = await buildOnce(pass);
    if (built) return built;
  }
  return null;
}

async function buildOnce(pass: ProcessBuildPass): Promise<BuiltJob[] | null> {
  const { registro, start, now, timeZone } = pass;
  const { state: expected, lastEventId, underWay } = await start();
  const state = readState(expected, lastEventId);
  const read = await entriesAfter(registro, state.read, lastEventId);
  const entries = withoutTurnUnderWay(read, underWay);
  const jobs = jobsIn(entries);
  const open = jobs.filter(({ request }) => request.id >= state.open);
  const stored = await storedJobs(registro, open);
  const rows: ProcessBuilt[] = [];
  for (const job of open) {
    const before = stored.get(job.request.id);
    if (before && isSame(job, before)) continue;
    const texts = await textsOf(registro, job, entries);
    rows.push(processBody(job, texts, { zone: before?.zone ?? timeZone }));
  }
  // The turn under way can go on with a job that was open when its message came: no job closes by a
  // later time than that, or the steps of that turn would be in no memory.
  const asked = read.find(({ key }) => key === underWay)?.at ?? Number.POSITIVE_INFINITY;
  const end = endOfRead(read, entries, lastEventId);
  const next = stateText(nextState(state, { entries, open, end }, Math.min(now(), asked)));
  if (!rows.length && next === expected) return [];
  // The state moves with the last of them: what is written before it is found as it is by the pass
  // that comes after a failure.
  for (let from = 0; from === 0 || from < rows.length; from += WRITE_PAGE) {
    const wrote = await registro.writeProcesses({
      rows: rows.slice(from, from + WRITE_PAGE),
      builtAt: now(),
      state: from + WRITE_PAGE < rows.length ? expected : next,
      expected,
    });
    if (!wrote) return null;
  }
  return rows.map(({ id, steps, ended, body, sources }) => ({
    id: -id,
    rebuilt: stored.has(id),
    steps,
    ended,
    chars: body.length,
    entries: sources.length,
  }));
}

// --- Reading -------------------------------------------------------------------------------------

async function entriesAfter(
  registro: ProcessBuildRegistro,
  after: number,
  through: number,
): Promise<ProcessEntry[]> {
  const entries: ProcessEntry[] = [];
  const turns = new Set<string>();
  for (let id = after; id < through; ) {
    const page = await registro.eventsAfter({
      id,
      kinds: ["message", "answer", "tool_call", "tool_result", "marker"],
      // What was imported makes no job, and the first look at a long history stays short.
      origins: ["live", "seed", "sweep"],
      limit: PAGE,
      headChars: PROCESS_ENTRY_HEAD_CHARS,
    });
    for (const entry of page.events) {
      if (entry.id > through) break;
      // A late entry of a turn that began before what is read again is not known as that turn's: the
      // rule gives it to the request before it. That is accepted for a call or an answer, which
      // come that late only when their provider told of them long after their turn ended. A result
      // is only ever shown with its call, and that one is not here: it changes no job.
      const { kind, turnId, origin } = entry;
      if (kind === "marker" && !endOfMark(entry)) continue;
      if (kind === "tool_result" && turnId && !turns.has(turnId)) continue;
      if (turnId && origin !== "sweep") turns.add(turnId);
      entries.push(entry);
    }
    if (page.through <= id) break;
    id = page.through;
  }
  return entries;
}

/**
 * The entries without those of the turn under way, which its own end will build. What came late of
 * an earlier turn stays: the jobs before it are then as they were when it began.
 */
function withoutTurnUnderWay(entries: ProcessEntry[], underWay: string | null): ProcessEntry[] {
  const from = underWay === null ? -1 : entries.findIndex(({ key }) => key === underWay);
  if (from < 0) return entries;
  const earlier = entries.slice(0, from);
  const turns = new Set(earlier.map(({ turnId }) => turnId));
  return [
    ...earlier,
    ...entries.slice(from).filter(({ turnId }) => turnId !== null && turns.has(turnId)),
  ];
}

/** The last entry that was read and need not be read again when it belongs to nothing. */
function endOfRead(read: ProcessEntry[], entries: ProcessEntry[], lastEventId: number): number {
  const kept = new Set(entries);
  const left = read.find((entry) => !kept.has(entry));
  return left ? left.id - 1 : lastEventId;
}

async function storedJobs(
  registro: ProcessBuildRegistro,
  jobs: readonly ProcessJob[],
): Promise<Map<number, ProcessRow>> {
  const stored = new Map<number, ProcessRow>();
  for (let from = 0; from < jobs.length; from += ROWS_PAGE) {
    const ids = jobs.slice(from, from + ROWS_PAGE).map(({ request }) => request.id);
    for (const row of await registro.processes(ids)) stored.set(row.id, row);
  }
  return stored;
}

/**
 * Whether the stored memory is what a build would give, told without reading a text. `lastSaid`
 * tells when a job of a routine turned what she said after it into something said later, and
 * `endedAt` when a mark of how it ended came: neither changes a source.
 */
function isSame(
  job: ProcessJob,
  { ended, endedAt, lastSaid, bodyVersion, sources }: ProcessRow,
): boolean {
  const now = processSources(job);
  return (
    ended === job.ended &&
    endedAt === job.endedAt &&
    lastSaid === (lastSaidOf(job)?.id ?? 0) &&
    bodyVersion === PROCESS_BODY_VERSION &&
    sources.length === now.length &&
    now.every(({ eventId, role }, index) => {
      const before = sources[index];
      return before?.eventId === eventId && before.role === role;
    })
  );
}

/** The texts a body can show, some at a time: the record reads each of them whole. */
async function textsOf(
  registro: ProcessBuildRegistro,
  job: ProcessJob,
  entries: readonly ProcessEntry[],
): Promise<Map<number, MemoryEventPart>> {
  const wanted = new Set(processTextIds(job));
  const texts = new Map<number, MemoryEventPart>();
  let ids: number[] = [];
  let characters = 0;
  const flush = async () => {
    if (!ids.length) return;
    for (const part of await registro.eventParts(ids, PROCESS_TEXT_CHARS)) texts.set(part.id, part);
    ids = [];
    characters = 0;
  };
  for (const { id, length } of entries) {
    if (!wanted.has(id)) continue;
    if (ids.length === TEXTS_PAGE || characters + length > TEXTS_CHARS) await flush();
    ids.push(id);
    characters += length;
  }
  await flush();
  return texts;
}

// --- Where the next pass begins ------------------------------------------------------------------

interface Found {
  entries: readonly ProcessEntry[];
  /** The jobs that were not closed yet. */
  open: readonly ProcessJob[];
  end: number;
}

/**
 * What the next pass reads again: from the oldest job that can still change on, with what stands
 * before it. The last exchange always can, and so can the one that a message to go on would join
 * past others that only said so; and for four days what the person left unfinished before others
 * asked for something, also when it is no job yet. When that is too much, the oldest jobs close.
 */
function nextState(
  state: ProcessBuildState,
  { entries, open, end }: Found,
  now: number,
): ProcessBuildState {
  const exchanges = judgedIn(entries);
  if (!exchanges.length) return { read: end, open: Math.max(state.open, end + 1) };
  const around = aroundIn(exchanges);
  const place = new Map(entries.map(({ id }, index) => [id, index]));
  const startOf = (index: number) => place.get(exchanges[index].request.id) ?? 0;
  const from = (id: number, index: number) => ({
    read: exchanges[index].request.id - 1,
    open: Math.max(state.open, id),
  });

  const { last, waiting } = growingIn(exchanges, now);
  const growing = exchanges.findIndex((exchange) => last.includes(exchange));
  const canGrow = new Map([...last, ...waiting].map(({ request, job }) => [request.id, job]));
  const changing = new Set(
    open.filter((job) => canChange(job, canGrow, now)).map(({ request }) => request.id),
  );
  for (const { request } of waiting) if (request.id >= state.open) changing.add(request.id);
  for (const [index, { request }] of exchanges.slice(0, growing).entries()) {
    if (!changing.has(request.id)) continue;
    const { whole, needed, previous } = contextOf(exchanges, around, index);
    // Never without what stands before it: a rebuild would lose that from its body. The job before
    // is read however long it is, and does not count: her words after this one must not be lost
    // because that one was long.
    const fits = [whole, needed].find(
      (first) => entries.length - startOf(first === previous ? first + 1 : first) <= PROCESS_REREAD,
    );
    if (fits !== undefined) return from(request.id, fits);
  }

  const { whole, needed, previous } = contextOf(exchanges, around, growing);
  let first = entries.length - startOf(whole) <= PROCESS_REREAD ? whole : needed;
  // Its own entries are read however many they are, and those of the job before, which its body
  // names. What else stands before it is only long when thousands of entries for routines came
  // since the person last spoke.
  const kept = around.start(previous ?? growing);
  while (first < kept && startOf(growing) - startOf(first) > PROCESS_REREAD) {
    do first += 1;
    while (around.start(first) !== first);
  }
  return from(exchanges[growing].request.id, first);
}

/**
 * Whether the memory of a job may still get something: a message of the person after it, or more of
 * an exchange that can go on ("continue"), its own or one that its body tells of. So may one that
 * somebody else asked for before a note of hers: once it is a job, the note was said after that one.
 * `canGrow` tells of each that can go on whether it is a job already.
 */
function canChange(
  { request, after, endedAt }: ProcessJob,
  canGrow: ReadonlyMap<number, boolean>,
  now: number,
): boolean {
  if (canGrow.has(request.id) || after.some(({ message }) => canGrow.has(message.id))) return true;
  for (const [id, isJob] of canGrow) {
    if (!isJob && id > request.id && after.some(({ message }) => message.id > id)) return true;
  }
  return after.length < PROCESS_AFTER && now - endedAt <= PROCESS_AFTER_MS;
}

/** Places of exchanges: from which one on to read, for what stands before another. */
interface Context {
  /** With the one that ended the search, so that its late entries are known as its own. */
  whole: number;
  /** Only what the body shows. */
  needed: number;
  /** The job whose request the body shows as the one just before; it is then in `needed` too. */
  previous: number | null;
}

/**
 * From which exchange on to read so that the rule finds what stands before this one, as `beforeOf`
 * of process-jobs looks for it: two exchanges of the person, back to a job or to one of hers that
 * is too old. One that she went on with later can be found past a newer one: hence the least.
 */
function contextOf(exchanges: readonly JudgedExchange[], around: Around, index: number): Context {
  const { at } = exchanges[index].request;
  let needed = around.start(index);
  let found = 0;
  for (const { place, exchange } of around.before(index)) {
    const { request, job, endedAt } = exchange;
    const whole = Math.min(needed, around.start(place));
    if (job) {
      return isJustBefore(endedAt, at)
        ? { whole, needed: whole, previous: place }
        : { whole, needed, previous: null };
    }
    if (request.actor !== "person") continue;
    if (at - request.at > PROCESS_BEFORE_MS) return { whole, needed, previous: null };
    needed = whole;
    found += 1;
    if (found === PROCESS_BEFORE) break;
  }
  return { whole: needed, needed, previous: null };
}
