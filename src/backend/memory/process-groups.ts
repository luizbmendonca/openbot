import type { ProcessHead } from "./process-types";

/**
 * Jobs of the same kind: which are one group, how many times that kind of job was done, what the
 * person corrected in it, and which of its jobs an answer shows. A label's group name puts jobs
 * together; everything counted comes from the record. Pure code: no clock and no storage, and
 * jobs may be given in any order.
 */

/** A job that began this soon after a corrected or refused one ended is its redo. */
export const PROCESS_REDO_MS = 2 * 3_600_000;
/** The most jobs whose bodies one answer shows. `[ASSUMED]` */
export const PROCESS_OPEN = 3;
/** Of the jobs an answer does not show: those named as not to be followed, and those numbered. */
export const PROCESS_OPEN_AVOID = 3;
export const PROCESS_OPEN_OTHERS = 5;
export const PROCESS_OPEN_CORRECTIONS = 10;

/** `job -801`: how a job is written for the agent, from the entry id of its request. */
export function jobName(id: number): string {
  return `job -${id}`;
}

/**
 * A group's name without accents, case, punctuation or repeated spaces: what makes it one group.
 * Marks go from Latin letters only: in other scripts they are part of the word (the vowels of
 * Hindi). So are `+` and `#` at the end of one: C, C++ and C# are three names.
 */
export function familyKeyOf(family: string): string {
  const folded = family
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .toLowerCase()
    .normalize("NFC");
  const words = folded
    .replace(
      /(?<=[\p{L}\p{N}])([+#]+)(?![\p{L}\p{N}])|[^\p{L}\p{M}\p{N}]+/gu,
      (_, sign) => sign ?? " ",
    )
    .replace(/\s+/gu, " ")
    .trim();
  // A name of nothing but signs is still a name: without this, all of those would be one group.
  return words || folded.replace(/\s+/gu, " ").trim();
}

/** Something the person said was missing or wrong in a job, as its label quotes it. */
export interface ProcessCorrection {
  /** The entry she said it in. Its time is not in a job's head: read the entry for it. */
  eventId: number;
  quote: string;
  /** The newest job of the group whose label quotes it. */
  job: ProcessHead;
}

export interface ProcessGroup {
  /** `f:<family key>`, or `j:<id>` for a job without a label. */
  key: string;
  /** The name as the newest labelled job spells it; null for a job without a label. */
  family: string | null;
  /** Oldest first. */
  jobs: ProcessHead[];
  /** How many times this kind of job was done well: a correction and its redo are one time. */
  times: number;
  /** Distinct entries, oldest first. */
  corrections: ProcessCorrection[];
  /** The job to open: the newest good one, else the newest. */
  open: ProcessHead;
  /** `done`: `open` is good. Else why there is none: she refused one, or none ever finished. */
  standing: "done" | "refused" | "unfinished";
}

/** Whether a job can be followed: it finished, and the person did not refuse it. */
export function isGoodJob({ ended, label }: ProcessHead): boolean {
  return ended === "finished" && label?.verdict !== "refused";
}

/** Whether a label says that the person asked for something else than what was done. */
function isRejected({ label }: ProcessHead): boolean {
  return label?.verdict === "corrected" || label?.verdict === "refused";
}

const byId = (left: ProcessHead, right: ProcessHead) => left.id - right.id;

const keyOf = ({ id, label }: ProcessHead) => (label ? `f:${label.familyKey}` : `j:${id}`);

/** The groups of these jobs, the one with the newest job first. */
export function groupsOf(heads: readonly ProcessHead[]): ProcessGroup[] {
  const groups = new Map<string, ProcessHead[]>();
  for (const head of [...heads].sort(byId).reverse()) {
    const key = keyOf(head);
    const known = groups.get(key);
    if (known) known.push(head);
    else groups.set(key, [head]);
  }
  return [...groups].map(([key, jobs]) => groupFrom(key, jobs.reverse()));
}

/** The group a job is in, or null when the job is not among these. */
export function groupOf(heads: readonly ProcessHead[], id: number): ProcessGroup | null {
  const job = heads.find((head) => head.id === id);
  if (!job) return null;
  const key = keyOf(job);
  return groupFrom(key, heads.filter((head) => keyOf(head) === key).sort(byId));
}

function groupFrom(key: string, jobs: ProcessHead[]): ProcessGroup {
  const newest = jobs[jobs.length - 1];
  const good = jobs.findLast(isGoodJob);
  return {
    key,
    family: newest.label?.family ?? null,
    jobs,
    times: timesDone(jobs),
    corrections: correctionsOf(jobs),
    open: good ?? newest,
    standing: good
      ? "done"
      : jobs.some(({ ended }) => ended === "finished")
        ? "refused"
        : "unfinished",
  };
}

/**
 * Whether a job began after an older one of its group had ended. She said the words that a label
 * quotes after the end, so a job recorded after them, or with them, began after it, whatever the
 * clock says. For one recorded before them only the times tell.
 */
function isAfterEnd(job: ProcessHead, older: ProcessHead): boolean {
  if (job.startedAt >= older.endedAt) return true;
  return older.label?.sources.some(({ eventId }) => eventId <= job.id) ?? false;
}

/**
 * The job that ended last before the one at `index` began, or null. Not always the one just before
 * it: a routine's job can stand inside one of hers, and hers then ended after it. `latest` holds
 * for each place the latest end up to there: almost always the first one looked at is the one.
 */
function lastBefore(
  jobs: readonly ProcessHead[],
  index: number,
  latest: readonly number[],
): ProcessHead | null {
  let last = null as ProcessHead | null;
  for (let place = index - 1; place >= 0; place -= 1) {
    if (last && latest[place] <= last.endedAt) break;
    const older = jobs[place];
    if (!isAfterEnd(jobs[index], older)) continue;
    if (!last || (older.endedAt > last.endedAt && !isAfterEnd(last, older))) last = older;
  }
  return last;
}

/** Whether a job is another try at the one that ended last before it began, and not another time. */
function isRedo(job: ProcessHead, previous: ProcessHead): boolean {
  if (!isRejected(previous)) return false;
  if (previous.label?.sources.some(({ eventId }) => eventId === job.id)) return true;
  return Math.abs(job.startedAt - previous.endedAt) <= PROCESS_REDO_MS;
}

/**
 * How many times the jobs of one group were done, oldest first. A job and its redos are one time,
 * also when another job stands between them: those with one good job among them count.
 */
function timesDone(jobs: readonly ProcessHead[]): number {
  /** The first try, for each job that is a redo. */
  const firsts = new Map<ProcessHead, ProcessHead>();
  const done = new Set<ProcessHead>();
  const latest: number[] = [];
  for (const [index, job] of jobs.entries()) {
    latest.push(Math.max(job.endedAt, latest[index - 1] ?? job.endedAt));
    const previous = lastBefore(jobs, index, latest);
    const first = previous && isRedo(job, previous) ? (firsts.get(previous) ?? previous) : job;
    if (first !== job) firsts.set(job, first);
    if (isGoodJob(job)) done.add(first);
  }
  return done.size;
}

/** What the labels of these jobs quote as corrected or refused, each entry once, oldest first. */
function correctionsOf(jobs: readonly ProcessHead[]): ProcessCorrection[] {
  const corrections = new Map<number, ProcessCorrection>();
  for (const job of jobs) {
    if (!isRejected(job)) continue;
    for (const { eventId, quote } of job.label?.sources ?? []) {
      corrections.set(eventId, { eventId, quote, job });
    }
  }
  return [...corrections.values()].sort((left, right) => left.eventId - right.eventId);
}

/** The last thing that a label of these jobs quotes as corrected or refused, or null. */
export function newestCorrection(jobs: readonly ProcessHead[]): ProcessCorrection | null {
  return correctionsOf(jobs).at(-1) ?? null;
}

/** What an answer about one job shows of its group. */
export interface ProcessSelection {
  /** The jobs whose bodies are shown, oldest first: the one asked for and the newest good ones. */
  shown: ProcessHead[];
  /** Not shown because they should not be followed, newest first, at most PROCESS_OPEN_AVOID. */
  avoid: Array<{ job: ProcessHead; reason: "not finished" | "refused by the person" }>;
  /** The newest of the good ones that are not shown, newest first, at most PROCESS_OPEN_OTHERS. */
  others: ProcessHead[];
  /** How many more should not be followed, past those in `avoid`. */
  avoidMore: number;
  /** How many more good ones are not shown, past those in `others`. */
  older: number;
  /** What she corrected in jobs that are not shown, oldest first: the newest of them. */
  corrections: ProcessCorrection[];
  /** The entries of those left out of `corrections`, oldest first: all are older. */
  correctionsLeft: number[];
}

/**
 * Which jobs an answer about job `id` shows, `most` bodies at most. When the bodies turn out too
 * long, asking again with a smaller `most` leaves the oldest out, never the one asked for. Null
 * when the group does not hold the job.
 */
export function selectJobs(
  group: ProcessGroup,
  id: number,
  most: number = PROCESS_OPEN,
): ProcessSelection | null {
  const asked = group.jobs.find((job) => job.id === id);
  if (!asked) return null;
  const newestFirst = group.jobs.toReversed();
  const more = newestFirst
    .filter((job) => job !== asked && isGoodJob(job))
    .slice(0, Math.max(0, most - 1));
  const shown = [asked, ...more].sort(byId);
  const hidden = newestFirst.filter((job) => !shown.includes(job));
  const bad = hidden.filter((job) => !isGoodJob(job));
  const good = hidden.filter(isGoodJob);
  const avoid = bad.slice(0, PROCESS_OPEN_AVOID).map((job) => ({
    job,
    reason:
      job.ended === "finished" ? ("refused by the person" as const) : ("not finished" as const),
  }));
  const others = good.slice(0, PROCESS_OPEN_OTHERS);
  // One sentence can be quoted for two jobs: it is told here only when neither of them is shown.
  const told = new Set(correctionsOf(shown).map(({ eventId }) => eventId));
  const corrections = correctionsOf(hidden.toReversed()).filter(
    ({ eventId }) => !told.has(eventId),
  );
  const left = Math.max(0, corrections.length - PROCESS_OPEN_CORRECTIONS);
  return {
    shown,
    avoid,
    avoidMore: bad.length - avoid.length,
    others,
    older: good.length - others.length,
    corrections: corrections.slice(left),
    correctionsLeft: corrections.slice(0, left).map(({ eventId }) => eventId),
  };
}
