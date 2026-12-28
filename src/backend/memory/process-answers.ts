import { formatMemoryStamp, localTime } from "./clock";
import { marked, quoted } from "./process-body";
import {
  groupOf,
  groupsOf,
  isGoodJob,
  jobName,
  newestCorrection,
  PROCESS_OPEN,
  type ProcessCorrection,
  type ProcessGroup,
  type ProcessSelection,
  selectJobs,
} from "./process-groups";
import { PROCESS_HEADS_MAX, type ProcessHead, type ProcessLabel } from "./process-types";
import { isBareContinuation } from "./resume-notice";

/**
 * What the memory tools say of the jobs an agent did before: the lines of a search, and the answer
 * that opens one with the latest of its group and how to use them. Pure code: the jobs, the times
 * and the zone are given. A body is printed as the record holds it.
 *
 * Every other text goes on one line, between quotation marks, after words Bastion wrote. Only the
 * person's own words are quoted as they are: in the texts of a label, which a small model wrote,
 * and in a request she did not send, a quotation mark is written `\"`, as in a body. After a text
 * that ends in a backslash, hers too, a space stands before the closing mark. So none of them can
 * begin a line, close its quotation or pass for a line of Bastion's.
 */

/** The most jobs a search lists, one of each group. */
export const PROCESS_SEARCH_SHOWN = 3;
/**
 * How many of the jobs that match are looked at to find those: the most a search over jobs gives.
 * It repeats PROCESS_SEARCH_LIMIT_MAX of ./registro, which loads node:sqlite; a test keeps the two
 * equal.
 */
export const PROCESS_SEARCH_READ = 200;

const REQUEST_CHARS = 200;
const TITLE_CHARS = 80;
const GROUP_CHARS = 60;
const QUOTE_CHARS = 300;
const LABEL_QUOTES = 3;
/**
 * What an opened memory begins with: how much of each sentence, and how many without a label: as
 * many as a job keeps after it (PROCESS_AFTER of ./process-jobs), for any of them may be the
 * correction.
 */
const LAST_QUOTE_CHARS = 400;
const LAST_SAID = 6;

/** One line, without the controls that change the direction of a text, cut with `…`. */
function oneLine(text: string, limit: number): string {
  const line = text
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\p{Cs}/gu, "\uFFFD")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  if (line.length <= limit) return line;
  return `${line.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

/** Words of the person, as she wrote them. */
const said = (text: string, limit: number): string => quoted(oneLine(text, limit));

/** Words of anyone else, written as in a body. Cut first, so no mark loses its backslash. */
const notHers = (text: string, limit: number): string => quoted(marked(oneLine(text, limit)));

const dayOf = (at: number, zone: string): string => localTime(at, zone).date;

// --- search --------------------------------------------------------------------------------------

/** The jobs a search lists, each with its group, and how many match in all. */
export interface ProcessMatches {
  shown: Array<{ job: ProcessHead; group: ProcessGroup }>;
  total: number;
}

/** The best match of each group, the best first. `heads`: the jobs the groups are made of. */
export function matchingJobs(
  found: { hits: readonly ProcessHead[]; total: number },
  heads: readonly ProcessHead[],
): ProcessMatches {
  const known = new Set(heads.map(({ id }) => id));
  // The list of all jobs ends at the newest 2,000: an older one can still match.
  const groups = groupsOf([...heads, ...found.hits.filter(({ id }) => !known.has(id))]);
  const groupWith = new Map(groups.flatMap((group) => group.jobs.map((job) => [job.id, group])));
  const shown: ProcessMatches["shown"] = [];
  for (const job of found.hits) {
    const group = groupWith.get(job.id);
    if (!group || shown.some((other) => other.group === group)) continue;
    shown.push({ job, group });
    if (shown.length === PROCESS_SEARCH_SHOWN) break;
  }
  return { shown, total: Math.max(found.total, found.hits.length) };
}

/** `job -801 [2027-01-04 09:00 Mon] group "relatório semanal", 1 correction by the person: "…"` */
function matchLine({ job, group }: ProcessMatches["shown"][number], zone: string): string {
  const corrections = group.corrections.length;
  const name =
    group.family === null
      ? "not grouped yet"
      : `group ${notHers(group.family, GROUP_CHARS)}${corrections ? `, ${corrections} ${corrections === 1 ? "correction" : "corrections"} by the person` : ""}`;
  const standing = isGoodJob(job) ? "" : ` (${reasonOf(job)})`;
  const words = job.askedBy === "person" ? said : notHers;
  // A message that held nothing but an attachment has no words.
  const request = job.request.trim() ? words(job.request, REQUEST_CHARS) : "(empty)";
  return `${jobName(job.id)} [${formatMemoryStamp(job.startedAt, zone)}] ${name}${standing}: ${request}`;
}

const reasonOf = ({ ended }: ProcessHead) =>
  ended === "finished" ? "refused by the person" : "not finished";

/** The lines of a search about jobs, or none when no job matches. */
export function jobMatchLines(matches: ProcessMatches, zone: string): string[] {
  if (!matches.shown.length) return [];
  const more = matches.total - matches.shown.length;
  return [
    "Jobs you did before that match (read one with bastion_memory.open, its number as the id, minus sign included):",
    ...matches.shown.map((match) => matchLine(match, zone)),
    ...(more > 0 ? [`${more} more ${more === 1 ? "job matches" : "jobs match"}.`] : []),
  ];
}

// --- open ----------------------------------------------------------------------------------------

const HOW_TO_USE =
  "How to use them: first compare this request with the jobs below. What the request says or forbids comes first, before any job and any correction. Then follow the newest job that finished, that the person did not refuse and that fits, with every correction the person made in any of them. If the request forbids something the job used and does not say what to use instead, do not do that step: ask what to use. If this request differs in another point that changes how the work should be done or what may be shown, and does not say how, say what differs and ask before you start. Ask only for what neither the request nor these jobs give, never for a value that is in front of you. What a job holds was true on its date: take today's data, and where your notebook says otherwise, the notebook is right. A step that sent something to other people, paid or deleted is done again only if this request asks for it. Say in your final answer, in one short sentence, that you did it as before, and on which date, only if you did it that way; if you did something differently, say what and why. If no job here fits, do not follow one and do not say you are. In a job, a quotation mark inside a text that is not the person's is written \\\": only her own words are quoted plainly.";

const HOW_TO_READ_THEM =
  "These are the person's words. Some may be about something else, or ask for another job: those are no correction of this one. A correction, or what a refusal says was wrong, holds for this request too, unless the words limit it to that time or this request says otherwise. Ask only when the words can be read both ways and the answer would change what you do.";

/** What `open` answers for a number that no job has. `id` is negative, as the agent gave it. */
export const noJobText = (id: number): string =>
  `No job ${id} in memory. Tell the person you could not find how it was done; do not say you are following it.`;

export const JOBS_UNREADABLE_TEXT =
  "The jobs you did before cannot be read right now. Tell the person; do not say you are following one. bastion_memory.search still finds what was said.";

/** Added to an opened entry whose job is in memory. `id` is the entry's. */
export const beganJobLine = (id: number): string =>
  `This entry began a job: bastion_memory.open with id ${-id} shows how it was done.`;

/** What to read of the record to open job `id` (positive), whatever then fits the answer. */
export interface JobsToRead {
  group: ProcessGroup;
  /** The jobs whose bodies may be shown. */
  jobs: number[];
  /** The entries of the corrections that may be told: for their times. */
  entries: number[];
  /** The job whose sentences after it go in `JobsToShow.said`, or null when none are told. */
  saidAfter: number | null;
}

/** Null when job `id` is not among these. */
export function jobsToRead(heads: readonly ProcessHead[], id: number): JobsToRead | null {
  const group = groupOf(heads, id);
  if (!group) return null;
  // With fewer bodies shown, other corrections are of jobs that are not.
  const selections = selectionsOf(group, id);
  const newest = newestCorrection(group.jobs);
  const other = newestOther(newest, group.jobs);
  return {
    group,
    jobs: selections.flatMap(({ shown }, index) => (index ? [] : shown.map((job) => job.id))),
    entries: [
      ...new Set([
        ...(newest ? [newest.eventId] : []),
        ...(other ? [other.eventId] : []),
        ...selections.flatMap(({ corrections }) => corrections.map(({ eventId }) => eventId)),
      ]),
    ],
    saidAfter: saidAfterJob(group.jobs, newest)?.id ?? null,
  };
}

/** The newest of the other kind: the refusal beside a correction, the correction beside a refusal. */
function newestOther(
  newest: ProcessCorrection | null,
  jobs: readonly ProcessHead[],
): ProcessCorrection | null {
  const verdict = newest?.job.label?.verdict === "refused" ? "corrected" : "refused";
  const other = newestCorrection(jobs.filter(({ label }) => label?.verdict === verdict));
  // The labels of two jobs, one of each kind, can quote the same words: they are told once.
  return other?.eventId === newest?.eventId ? null : other;
}

/**
 * The newest job that she said something after, when that is to be told: no label calls anything a
 * correction, or she said more than the newest correction and than what the job's label was made of.
 */
function saidAfterJob(
  jobs: readonly ProcessHead[],
  correction: ProcessCorrection | null,
): ProcessHead | null {
  const job = jobs.findLast(({ lastSaid }) => lastSaid > 0);
  if (!job) return null;
  if (!correction) return job;
  return job.lastSaid > Math.max(correction.eventId, job.label?.saidTo ?? 0) ? job : null;
}

/** What can be shown, from three bodies down to the one asked for. */
function selectionsOf(group: ProcessGroup, id: number): ProcessSelection[] {
  const selections: ProcessSelection[] = [];
  for (let most = PROCESS_OPEN; most > 0; most -= 1) {
    const selection = selectJobs(group, id, most);
    if (selection) selections.push(selection);
  }
  return selections;
}

/** Something the person said after a job: her own words, never another's. */
export interface SaidAfterJob {
  /** The job, `saidAfter` of what was to be read: positive. */
  job: number;
  /** The entry she said it in. */
  id: number;
  at: number;
  text: string;
  /** The entry goes on after `text`. */
  isCut?: boolean;
}

export interface JobsToShow {
  /** The job asked for: positive. */
  id: number;
  group: ProcessGroup;
  /** By job. */
  bodies: ReadonlyMap<number, string>;
  /** The same jobs as they were when their bodies were read: how each ended, and its label. */
  read?: ReadonlyMap<number, Pick<ProcessHead, "ended" | "label">>;
  /** The groups were made of the newest PROCESS_HEADS_MAX jobs, and there may be older ones. */
  latestOnly: boolean;
  /** When each corrected entry was said. One that is missing is told without its date. */
  times: ReadonlyMap<number, number>;
  /** In any order. Without it, the answer says nothing of what she said after a job. */
  said?: readonly SaidAfterJob[];
  zone: string;
  /** The lines every answer of a tool has after its first: the clock, and what was ignored. */
  notes: readonly string[];
  /** The most characters of the answer. */
  cap: number;
}

/** What an opened memory begins with: the newest she said of this kind of job. */
interface LastWords {
  /** The newest correction or refusal of the group. */
  correction: ProcessCorrection | null;
  /** The newest of the other kind. */
  other: ProcessCorrection | null;
  /** The job the sentences were said after. */
  job: ProcessHead | null;
  /** Newest first. */
  said: readonly SaidAfterJob[];
}

function lastWordsOf({ group, read, said = [] }: JobsToShow): LastWords {
  // The labels as they were when the bodies were read, as everywhere else in the answer.
  const jobs = group.jobs.map((job) => ({ ...job, ...read?.get(job.id) }));
  const correction = newestCorrection(jobs);
  const other = newestOther(correction, jobs);
  const job = saidAfterJob(jobs, correction);
  if (!job) return { correction, other, job, said: [] };
  const since = Math.max(job.id, correction?.eventId ?? 0);
  return {
    correction,
    other,
    job,
    // Past `lastSaid` another job had begun: what she said may be about that one.
    said: said
      .filter((one) => one.job === job.id && one.id > since && one.id <= job.lastSaid)
      // "continue" says nothing of a job, and would take the place of what does.
      .filter(({ text }) => oneLine(text, LAST_QUOTE_CHARS) && !isBareContinuation(text))
      .sort((left, right) => right.id - left.id)
      .slice(0, LAST_SAID),
  };
}

/** The beginning of a sentence on one line, with `…` also where the text given was cut before. */
function sentenceOf({ text, isCut }: Pick<SaidAfterJob, "text" | "isCut">): string {
  const line = oneLine(text, LAST_QUOTE_CHARS);
  return isCut && !line.endsWith("…") ? `${line.slice(0, LAST_QUOTE_CHARS - 1)}…` : line;
}

/** The lines an opened memory begins with; none when she said nothing. */
function lastWordsLines({ times, zone }: JobsToShow, { correction, other, job, said }: LastWords) {
  const lines: string[] = [];
  for (const labelled of [correction, other]) {
    if (!labelled) continue;
    const { eventId, quote, job: of } = labelled;
    const what = of.label?.verdict === "refused" ? "refusal" : "correction";
    const at = times.get(eventId);
    const day = at === undefined ? "" : ` on ${dayOf(at, zone)}`;
    lines.push(
      `Newest ${what}, as a small model labelled it, in the person's own words, of ${jobName(of.id)}${day} (#${eventId}): ${quoted(sentenceOf({ text: quote }))}`,
    );
  }
  if (job && said.length) {
    lines.push(
      `What the person said after ${jobName(job.id)}, newest first (Bastion does not know if it is about that job, or a correction):`,
      ...said.map((one) => `- ${dayOf(one.at, zone)} (#${one.id}): ${quoted(sentenceOf(one))}`),
    );
  }
  // Said once, of all that stands above it.
  return lines.length ? [...lines, HOW_TO_READ_THEM] : lines;
}

/** Whether the first lines hold these words of an entry already. */
function isToldFirst(
  { correction, other, said }: LastWords,
  eventId: number,
  quote: string,
): boolean {
  const words = oneLine(quote, QUOTE_CHARS).replace(/…$/, "");
  return [
    ...[correction, other].flatMap((one) => (one?.eventId === eventId ? [one.quote] : [])),
    ...said.filter(({ id }) => id === eventId).map(({ text }) => text),
  ].some((text) => oneLine(text, LAST_QUOTE_CHARS).includes(words));
}

/**
 * The answer that opens a job. When it is over the cap, whole bodies go from the oldest, never the
 * one asked for, and count as not shown. A cap that does not hold one body, much smaller than the
 * product's, takes the oldest corrections next and then the end of the body, and says so. Only when
 * nothing of the body is left do the oldest of her sentences at the beginning go, each one whole, and
 * last the newest of the other kind.
 */
export function openedJobsText(opened: JobsToShow): string {
  const { id, group, bodies, cap } = opened;
  const last = lastWordsOf(opened);
  let answer = "";
  let least: ProcessSelection | undefined;
  for (const selected of selectionsOf(group, id)) {
    const corrections = selected.corrections.filter(
      ({ eventId, quote }) => !isToldFirst(last, eventId, quote),
    );
    const selection = { ...selected, corrections };
    answer = write(opened, selection, corrections.length, last);
    if (answer.length <= cap) return answer;
    least = selection;
  }
  if (!least) return noJobText(-id);
  for (let corrections = least.corrections.length - 1; corrections >= 0; corrections -= 1) {
    answer = write(opened, least, corrections, last);
    if (answer.length <= cap) return answer;
  }
  const notice = `\n(The rest of ${jobName(id)} does not fit here: open a # number above, or list its entries with bastion_memory.timeline.)`;
  const body = bodies.get(id) ?? "";
  const roomIn = (text: string) => body.length - (text.length - cap) - notice.length;
  let words = last;
  while ((words.said.length || words.other) && roomIn(answer) <= 0) {
    words = words.said.length
      ? { ...words, said: words.said.slice(0, -1) }
      : { ...words, other: null };
    answer = write(opened, least, 0, words);
  }
  const kept = body.slice(0, Math.max(0, roomIn(answer))).replace(/[\uD800-\uDBFF]$/, "");
  const cut = new Map(bodies).set(id, `${kept}${notice}`);
  return write({ ...opened, bodies: cut }, least, 0, words);
}

function write(
  opened: JobsToShow,
  selection: ProcessSelection,
  corrections: number,
  last: LastWords,
): string {
  const { bodies, zone, notes } = opened;
  const { shown } = selection;
  return [
    openingOf(opened, shown),
    ...notes,
    ...lastWordsLines(opened, last),
    HOW_TO_USE,
    "",
    ...shown.flatMap((job, index) => [
      `=== ${jobName(job.id)} (${index + 1} of ${shown.length}) ===`,
      ...warningLines({ ...job, ...opened.read?.get(job.id) }),
      labelLine((opened.read?.get(job.id) ?? job).label, last),
      bodies.get(job.id) ?? "",
    ]),
    "=== end of the jobs ===",
    ...correctionLines(opened, selection, corrections),
    ...selection.avoid.map(
      ({ job, reason }) =>
        `Not shown because it should not be followed: ${datedJob(job, zone)}, ${reason}.`,
    ),
    ...avoidMoreLines(selection),
    ...hiddenLines(selection, zone),
    "To read an original in full, open its # number.",
  ].join("\n");
}

function openingOf({ group, zone, latestOnly }: JobsToShow, shown: readonly ProcessHead[]): string {
  if (group.family === null) {
    return `A job you did before, on ${dayOf(shown[0].startedAt, zone)}. Bastion wrote it from the record.`;
  }
  const among = latestOnly
    ? ` among your latest ${PROCESS_HEADS_MAX.toLocaleString("en-US")} jobs`
    : "";
  const name = `${notHers(group.family, GROUP_CHARS)}${among}`;
  return group.jobs.length === 1
    ? `A job you did before, the only one in the group ${name}. Bastion wrote it from the record.`
    : `Jobs you did before: ${shown.length} of the ${group.jobs.length} in the group ${name}, oldest first. Bastion wrote each from the record.`;
}

/** A job that is not to be followed is shown when it was the one asked for: it says so itself. */
function warningLines(job: ProcessHead): string[] {
  if (isGoodJob(job)) return [];
  return [
    `Do not follow this job: ${job.ended === "finished" ? "its label says the person refused it" : "it did not finish"}.`,
  ];
}

function labelLine(label: ProcessLabel | null, last: LastWords): string {
  if (!label) {
    return "No label yet: only the person's messages below tell whether it was accepted. Bastion cannot tell which other jobs are like this one: bastion_memory.search finds earlier ones by their words.";
  }
  const { title, family, verdict, sources } = label;
  // Her latest words, when there are more than a label should have.
  const quotes = sources
    .slice(-LABEL_QUOTES)
    .map(({ eventId, quote }) =>
      isToldFirst(last, eventId, quote)
        ? `#${eventId} (quoted above)`
        : `#${eventId}: ${said(quote, QUOTE_CHARS)}`,
    );
  const told =
    verdict === "no_answer"
      ? "verdict: the person did not say"
      : `verdict ${verdict}${quotes.length ? `, from ${quotes.join("; ")}` : ""}`;
  return `Label by a small model, not the person's words: title ${notHers(title, TITLE_CHARS)}; group ${notHers(family, GROUP_CHARS)}; ${told}.`;
}

const datedJob = (job: ProcessHead, zone: string): string =>
  `${jobName(job.id)} of ${dayOf(job.startedAt, zone)}`;

/**
 * The newest `count` corrections of jobs that are not shown, oldest first, and where to find those
 * that are past the most an answer tells.
 */
function correctionLines(
  { times, zone }: JobsToShow,
  { corrections, correctionsLeft: past }: ProcessSelection,
  count: number,
): string[] {
  if (!corrections.length) return [];
  const left = corrections.length - count;
  return [
    "Corrections the person made in jobs of this group that are not shown:",
    ...(left ? [`(${left} ${count ? "older " : ""}left out: no room here)`] : []),
    ...corrections.slice(left).map(({ eventId, quote, job }) => {
      const at = times.get(eventId);
      const day = at === undefined ? "" : `${dayOf(at, zone)} `;
      return `- ${day}(#${eventId}, ${jobName(job.id)}): ${said(quote, QUOTE_CHARS)}`;
    }),
    ...(past.length
      ? [`- ${past.length} more left out: entries #${past[0]} to #${past[past.length - 1]}.`]
      : []),
  ];
}

/** Those past the ones named: they are no "older" jobs, which could be followed. */
function avoidMoreLines({ avoidMore }: ProcessSelection): string[] {
  if (!avoidMore) return [];
  return [
    `${avoidMore} more that should not be followed ${avoidMore === 1 ? "is" : "are"} not shown.`,
  ];
}

/** `4 more jobs of this group are not shown: job -690 of 2026-12-01, job -650 of … and 2 older.` */
function hiddenLines({ others, older }: ProcessSelection, zone: string): string[] {
  const count = others.length + older;
  if (!count) return [];
  const named = others.map((job) => datedJob(job, zone)).join(", ");
  const list = named ? `: ${named}${older ? ` and ${older} older` : ""}` : "";
  return [
    `${count} more ${count === 1 ? "job of this group is" : "jobs of this group are"} not shown${list}.`,
  ];
}
