import { localTime } from "./clock";
import {
  type BridgedTools,
  bridgedToolNames,
  clippedText,
  fitting,
  type NotebookJobs,
  type NotebookKnownJobs,
  noteOneLine,
} from "./notebook-block";
import { marked, quoted } from "./process-body";
import { groupsOf, type ProcessGroup } from "./process-groups";
import { PROCESS_HEADS_MAX, type ProcessHead } from "./process-types";
import type { ProcessNamed } from "./registro";
import { turnHeadBlock } from "./turn-head";

/**
 * The jobs an agent did before, as its notebook block lists them: a line for each group and for
 * each job without one, with what the record counts of it and the number to open. And what a
 * session that goes on is told: the lines that are new to it, or that say something else now.
 * Last, the block that names the job a message asks for again, with the same line. Pure code: the
 * jobs, the clock and what the session was told are given.
 *
 * What is quoted stands on one line, between quotation marks, after words of Bastion's. A text that
 * is not the person's (a group's name, a request she did not send) is written as the memory of a
 * job writes it, so none can close its quotation, begin a line or end the block.
 */

/** The most lines of the list. `[ASSUMED]` */
export const PROCESS_INDEX_LINES = 12;
/** What a session that goes on is told at once: lines, and their characters with line breaks. */
export const PROCESS_NEWS_LINES = 5;
export const PROCESS_NEWS_CHARS = 700;
/** The most groups the block before a message names. */
const PROCESS_ASKED_LINES = 2;
/**
 * How long after its last job ended a line waits before a session that goes on is told, and before
 * a message is said to ask for it: that session still sees the job, and a correction usually comes
 * right then.
 */
export const PROCESS_SETTLE_MS = 10 * 60_000;

const REQUEST_CHARS = 100;
const GROUP_CHARS = 60;

const headingOf = (counted: string) =>
  `Jobs you did before, by the record${counted}. Dates are the record's; a name after "group", how often a job was done and what counts as a correction follow labels by a small model, which can be wrong. Before you start something like one of these, read it: bastion_memory.open with its number as the id, minus sign included. This list replaces every earlier list of jobs.`;
const HEADING = headingOf("");
/** When older jobs were left out: what the counts are of. */
const CUT_HEADING = headingOf(
  `, over your latest ${PROCESS_HEADS_MAX.toLocaleString("en-US")} jobs`,
);
const NEWS =
  "New in your list of jobs (a line replaces an earlier one with the same group or number)";
const NEWS_HEADING = `${NEWS}:`;
/** For a session that knows of no job yet: no whole list told it what to do with the lines. */
const FIRST_NEWS_HEADING = `${NEWS}. Before you start something like one of these, read it: bastion_memory.open with its number as the id, minus sign included. A name after "group" and what counts as a correction follow labels by a small model, which can be wrong.`;

/** A line of the list. */
interface IndexLine {
  /** Without the mark before it. */
  text: string;
  key: string;
  /**
   * What it says that can change: times, last date, corrections, the number to open, and how the
   * group stands. Joined by `|`.
   */
  state: string;
  group: ProcessGroup;
  /** Its newest job. */
  newest: ProcessHead;
}

const countOf = (jobs: number) =>
  jobs === 1
    ? "1 more job is not listed here: bastion_memory.search finds it."
    : `${jobs} more jobs are not listed here: bastion_memory.search finds them.`;

/** The local day, for an instant no calendar can show too. */
function dayOf(at: number, zone: string): string {
  try {
    return localTime(at, zone).date;
  } catch {
    return "an unknown day";
  }
}

const shown = (text: string, limit: number) => clippedText(noteOneLine(text), limit);

/** The request between quotation marks, and who sent it when she did not. */
function requestOf({ request, askedBy }: ProcessHead): string {
  const words = shown(request, REQUEST_CHARS);
  const hers = askedBy === "person";
  // A message that held nothing but an attachment has no words.
  const text = words ? quoted(hers ? words : marked(words)) : "(empty)";
  if (hers) return text;
  const who =
    askedBy === "routine"
      ? "a routine"
      : askedBy === "research"
        ? "a research run"
        : "another agent";
  return `${text} (asked by ${who})`;
}

/** The job whose date a line gives: the one to open, or the newest that she refused. */
function datedJob({ standing, jobs, open }: ProcessGroup): ProcessHead {
  return standing === "refused"
    ? (jobs.findLast(({ ended }) => ended === "finished") ?? open)
    : open;
}

function lineOf(group: ProcessGroup, zone: string): IndexLine {
  const { key, family, times, standing, open } = group;
  const day = dayOf(datedJob(group).startedAt, zone);
  const corrections = group.corrections.length;
  const said = corrections
    ? `, ${corrections} ${corrections === 1 ? "correction" : "corrections"} by the person`
    : "";
  const what =
    family === null
      ? `not grouped yet: ${requestOf(open)}: ${standing === "done" ? `done on ${day}` : `not finished, on ${day}`}`
      : `group ${quoted(marked(shown(family, GROUP_CHARS)))}: ${
          standing === "unfinished"
            ? `never finished, last tried on ${day}`
            : standing === "refused"
              ? `refused by the person, last on ${day}`
              : times === 1
                ? `done once, on ${day}`
                : `done ${times} times, last on ${day}`
        }`;
  return {
    text: `${what}${said}. Open -${open.id}.`,
    key,
    state: [times, day, corrections, -open.id, standing].join("|"),
    group,
    newest: group.jobs[group.jobs.length - 1],
  };
}

/** The list of these jobs, for the notebook block. `heads`: the jobs of the record, in any order. */
export function jobsIndex(
  heads: readonly ProcessHead[],
  { now, zone }: { now: number; zone: string },
): NotebookJobs {
  // Newest first, and what repeats before the rest.
  const lines = groupsOf(heads).map((group) => lineOf(group, zone));
  const ordered = [
    ...lines.filter(({ group }) => group.times >= 2),
    ...lines.filter(({ group }) => group.times < 2),
  ];
  // Null while these are all the jobs there are.
  const oldest =
    heads.length >= PROCESS_HEADS_MAX
      ? heads.reduce((lowest, { id }) => Math.min(lowest, id), Number.POSITIVE_INFINITY)
      : null;
  return {
    list: (room) => wholeList(ordered, room, oldest === null ? HEADING : CUT_HEADING),
    changes: (known) => newsSince(ordered, known, now, oldest),
  };
}

const toldOf = (lines: readonly IndexLine[]): Array<[string, string]> =>
  lines.map(({ key, state }) => [key, state]);

/** From the worst to the best. A job that leaves the list can only make a group stand worse. */
const STANDINGS: readonly string[] = [
  "unfinished",
  "refused",
  "done",
] satisfies ProcessGroup["standing"][];

/**
 * Whether a line says something else than the session was told (`before`, a state). `oldest`: the
 * oldest job of the list when older ones were left out, else null. Each new job then puts an old
 * one out, which alone is no news: it lowers the counts, or takes away the job that was told of.
 */
function saysElse({ state, group }: IndexLine, before: string, oldest: number | null): boolean {
  if (before === state) return false;
  if (oldest === null) return true;
  const { standing } = group;
  const [, day, corrections, open] = state.split("|");
  const [, toldDay, toldCorrections, toldOpen, toldStanding] = before.split("|");
  // Neither can come from a job that left.
  if (Number(corrections) > Number(toldCorrections)) return true;
  if (STANDINGS.indexOf(standing) > STANDINGS.indexOf(toldStanding)) return true;
  // The newest good job is the last of them to leave.
  if (standing === "done") return open !== toldOpen || day !== toldDay;
  // Without a good one, a line gives its newest job. If it gave a good one, that one may have left.
  return toldStanding === "done" ? -Number(toldOpen) >= oldest : open !== toldOpen;
}

function wholeList(
  lines: readonly IndexLine[],
  room: number,
  heading: string,
): ReturnType<NotebookJobs["list"]> {
  const jobsTo = lines.reduce((highest, { newest }) => Math.max(highest, newest.id), 0);
  if (!lines.length) return { lines: [], known: { jobs: [], jobsTo } };
  const jobs = lines.reduce((count, { group }) => count + group.jobs.length, 0);
  const texts = lines.slice(0, PROCESS_INDEX_LINES).map(({ text }) => `- ${text}`);
  const free = room - heading.length - 1;
  let kept = fitting(texts, free);
  if (kept.length < lines.length) {
    // The line that counts the rest is never longer than the one that counts them all.
    kept = fitting(texts, free - Math.max(countOf(jobs).length, countOf(1).length) - 1);
  }
  const rest = lines.slice(kept.length).reduce((count, { group }) => count + group.jobs.length, 0);
  return {
    lines: [heading, ...kept, ...(rest ? [countOf(rest)] : [])],
    known: { jobs: toldOf(lines.slice(0, kept.length)), jobsTo },
  };
}

/** Either way: a clock that was set back does not keep a job from being told of. */
const isSettled = ({ endedAt }: ProcessHead, now: number) =>
  Math.abs(now - endedAt) > PROCESS_SETTLE_MS;

function newsSince(
  lines: readonly IndexLine[],
  known: NotebookKnownJobs,
  now: number,
  oldest: number | null,
): ReturnType<NotebookJobs["changes"]> {
  const told = new Map(known.jobs ?? []);
  const { jobsTo } = known;
  // Only for a session that never got a whole list. By their numbers, whatever line they are in:
  // what repeats stands before them, and would keep them out of the first lines for good.
  const newestJobs = new Set(
    jobsTo === undefined
      ? lines
          .flatMap(({ group }) => group.jobs.map(({ id }) => id))
          .sort((left, right) => right - left)
          .slice(0, PROCESS_NEWS_LINES)
      : [],
  );
  const isNew = (line: IndexLine, place: number): boolean => {
    const { key, group, newest } = line;
    const before = told.get(key);
    if (before !== undefined) return saysElse(line, before, oldest);
    // It was told by its request, and has a group since.
    if (group.jobs.some(({ id }) => told.has(`j:${id}`))) return true;
    // What the last whole list only counted is not new. A session that never got that list is told
    // of what the list would show, and of the newest jobs.
    return jobsTo === undefined
      ? place < PROCESS_INDEX_LINES || group.jobs.some(({ id }) => newestJobs.has(id))
      : newest.id > jobsTo;
  };
  const news = lines
    .filter((line, place) => isNew(line, place) && isSettled(line.newest, now))
    .slice(0, PROCESS_NEWS_LINES);
  const texts = fitting(
    news.map(({ text }) => `+ ${text}`),
    PROCESS_NEWS_CHARS,
  );
  for (const [key, state] of toldOf(news.slice(0, texts.length))) told.set(key, state);
  // A job told by its request stays known until its group is.
  const lineWith = new Map(
    lines.flatMap(({ key, group }) => [
      [key, key] as const,
      ...group.jobs.map(({ id }) => [`j:${id}`, key] as const),
    ]),
  );
  const jobs = [...told].filter(([key]) => {
    const line = lineWith.get(key);
    return line === key || (line !== undefined && !told.has(line));
  });
  return {
    lines: texts.length ? [known.jobs?.length ? NEWS_HEADING : FIRST_NEWS_HEADING, ...texts] : [],
    known: { jobs, ...(jobsTo === undefined ? {} : { jobsTo }) },
  };
}

// --- The job a message asks for again --------------------------------------------------------------

export interface JobBlockOptions {
  now: number;
  zone: string;
  /** The agent is on Claude, whose recent versions load a tool only when asked. */
  claude?: boolean;
  /** Which of Bastion's tools the session has through the bridge. */
  bridged?: BridgedTools | null;
}

const CLAUDE_OPEN_SENTENCE =
  "If that tool is not loaded, load it first with ToolSearch: select:mcp__bastion_memory__open.";

/**
 * The block right before a message that seems to ask for work the agent did before: the line of the
 * group that holds the most of the message's words, and the number to open first. A second group is
 * named only when it holds as many. Of groups that hold as many, one with a good job comes before one
 * that was refused, and that before one never finished; those that stand alike stay as the record
 * orders them. `named`: the best first, as the record gives them; those that are not among `heads`
 * count for nothing. Null when there is nothing to name.
 */
export function jobBlock(
  heads: readonly ProcessHead[],
  named: readonly ProcessNamed[],
  { now, zone, claude = false, bridged = null }: JobBlockOptions,
): string | null {
  if (!named.length) return null;
  const groups = new Map(
    groupsOf(heads).flatMap((group) => group.jobs.map(({ id }) => [id, group] as const)),
  );
  const listed = named.filter(({ id }) => groups.has(id));
  // The most is that of every group, also of one that is not named because it was just done: a job
  // that is less like the message does not take its place.
  const best = new Set(
    listed.filter(({ held }) => held === listed[0].held).flatMap(({ id }) => groups.get(id) ?? []),
  );
  const lines = [...best]
    .filter(({ jobs }) => isSettled(jobs[jobs.length - 1], now))
    // The agent may well open the first it is given: that is the one to follow.
    .sort((left, right) => STANDINGS.indexOf(right.standing) - STANDINGS.indexOf(left.standing))
    .slice(0, PROCESS_ASKED_LINES)
    .map((group) => `- ${lineOf(group, zone).text}`);
  if (!lines.length) return null;
  const several = lines.length > 1;
  const tools = claude
    ? CLAUDE_OPEN_SENTENCE
    : bridgedToolNames({ notebook: false, memory: bridged?.memory === true });
  return turnHeadBlock(
    "job",
    `Bastion wrote this block; the person does not see it. The message below seems to ask for work you did before${several ? ", one of these" : ""}:`,
    [
      ...lines,
      `If it does, your first step, before any other tool, is bastion_memory.open with ${several ? "the number of the one that fits" : "that number"} as the id, minus sign included: it shows how you did it and what the person said of it. Open it also if you opened it in an earlier turn. Compare it with the message before you act: what the message says or forbids comes first. If the message forbids something the job used and names nothing instead, ask; do not ask for what the message or the job already gives. Say in your final answer that you did it as before, and on which date, only if you did it that way. If it asks for no such work, ignore this block.${tools ? ` ${tools}` : ""}`,
    ],
  );
}
