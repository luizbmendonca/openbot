import { formatMemoryStamp, localTime } from "./clock";
import type { MemoryEventPart } from "./events";
import { clippedText, noteOneLine } from "./notebook-block";
import { jobName } from "./process-groups";
import {
  isFailedResult,
  isPromptEntry,
  lastAnswerOf,
  type ProcessEntry,
  type ProcessJob,
  type ProcessTalk,
  processSources,
  resultFinder,
} from "./process-jobs";
import type { ProcessBuilt, ProcessEnded } from "./process-types";
import { cutEnd } from "./turn-head";

/**
 * The memory of one job: a compact text that says what was asked, what was done and what came of
 * it, what failed, and every sentence of the person around it. Bastion writes it from the record
 * alone: whatever is not one of the fixed words, a date, a number or `…` stands in an entry of the
 * job. Pure code: the same entries and zone always give the same bytes.
 *
 * Everything quoted goes on one line after a prefix Bastion writes, so no text of a message, a
 * tool or another agent can begin a line, and with it pass for a part of the body.
 */

/** The most characters (UTF-16 code units) of a body. `[ASSUMED]` */
export const PROCESS_BODY_CHARS = 4_500;
/** Goes up when the same entries would give another body. */
export const PROCESS_BODY_VERSION = 1;
/**
 * How much of each text to read, from its start and from its end. No more than this is used, so
 * reading more does not change a body; reading less can.
 */
export const PROCESS_TEXT_CHARS = { headChars: 1_000, tailChars: 1_000 } as const;
/** The request as lists show it. */
export const PROCESS_REQUEST_CHARS = 200;

/** What each part may take, its headings, prefixes and line breaks included. */
const BEFORE_CHARS = 400;
const REQUEST_CHARS = 550;
const SAID_CHARS = 400;
const RESULT_CHARS = 600;
const AFTER_CHARS = 1_000;

const NAME_CHARS = 60;
const SAID_SHOWN = 6;
/** With less than this of each, fewer of the texts said meanwhile are shown. */
const SAID_LEAST = 16;
/** What the agent did with a message goes before the message itself is cut below this. */
const AFTER_WORDS = 120;
const AFTER_ANSWER = 120;
/** What stays of the parts that can give way when the whole would be too long. */
const SMALLER = [1, 0.85, 0.7, 0.55, 0.4, 0.3] as const;

/** Steps that are always shown. */
const FIRST_STEPS = 2;
const LAST_STEPS = 2;
const FAILED_STEPS = 3;
/** No line of a step is shorter than this, so no more than these can be shown from the start. */
const STEP_LINE_LEAST = 20;
const STEPS_SHOWN = Math.ceil(PROCESS_BODY_CHARS / STEP_LINE_LEAST);

interface StepSize {
  name: number;
  given: number;
  result: number;
  error: number;
}
const FULL_STEP: StepSize = { name: NAME_CHARS, given: 160, result: 120, error: 200 };
const SHORT_STEP: StepSize = { name: 40, given: 40, result: 0, error: 40 };

type Texts = ReadonlyMap<number, MemoryEventPart>;

/**
 * The entries whose texts a body can show, by id: what to read, with PROCESS_TEXT_CHARS, before
 * `processBody`. Bounded, however many steps the job had.
 */
export function processTextIds(job: ProcessJob): number[] {
  const resultOf = resultFinder(job.own);
  const entries: Array<ProcessEntry | null> = [job.request, lastAnswerOf(job.own)];
  for (const { message, answer } of job.before) entries.push(message, answer);
  const always = stepsAlwaysShown(job, resultOf);
  for (const [index, step] of job.steps.entries()) {
    if (index < STEPS_SHOWN || always.has(index)) entries.push(step, resultOf(step));
  }
  entries.push(...saidMeanwhile(job).slice(0, SAID_SHOWN));
  for (const { message, answer, steps, job: isJob } of job.after) {
    entries.push(message);
    if (!isJob && steps.length) entries.push(answer, steps[0]);
  }
  const ids = new Set(entries.flatMap((entry) => (entry ? [entry.id] : [])));
  return [...ids].sort((left, right) => left - right);
}

/**
 * A job as it is stored. `texts` holds the entries of `processTextIds`; for one that is missing,
 * the start of it that the rule read stands in.
 */
export function processBody(
  job: ProcessJob,
  texts: Texts,
  { zone }: { zone: string },
): ProcessBuilt {
  const { request } = job;
  const resultOf = resultFinder(job.own);
  const said = job.after.findLast(({ later }) => !later)?.message;
  return {
    id: request.id,
    startedAt: request.at,
    endedAt: job.endedAt,
    askedBy: request.actor,
    origin: request.origin === "seed" ? "seed" : "live",
    provider: request.provider,
    ended: job.ended,
    steps: job.steps.length,
    failedSteps: job.steps.filter((step) => isFailedResult(resultOf(step))).length,
    request: clip(wordsOf(request, texts), PROCESS_REQUEST_CHARS),
    body: bodyOf(job, texts, zone),
    zone,
    bodyVersion: PROCESS_BODY_VERSION,
    lastSaid: said?.id ?? 0,
    lastSaidAt: said?.at ?? 0,
    sources: processSources(job),
  };
}

/**
 * The parts at their shares, and the steps in what is left. Long names and numbers can take what
 * the steps need: then the parts that are not the person's words about the job give way.
 */
function bodyOf(job: ProcessJob, texts: Texts, zone: string): string {
  const opening = openingLines(job, zone);
  const after = afterLines(job, texts, zone);
  let lines: string[] = [];
  for (const share of SMALLER) {
    const size = (chars: number) => Math.floor(chars * share);
    const start = [
      ...opening,
      ...beforeLines(job, texts, size(BEFORE_CHARS)),
      requestLine(job, texts, size(REQUEST_CHARS)),
    ];
    const end = [
      ...saidLines(job, texts, size(SAID_CHARS)),
      resultLine(job, texts, size(RESULT_CHARS)),
      ...after,
    ];
    const steps = stepLines(job, texts, PROCESS_BODY_CHARS + 1 - sizeOf([...start, ...end]));
    lines = [...start, ...steps, ...end];
    if (sizeOf(lines) <= PROCESS_BODY_CHARS + 1) break;
  }
  return lines.join("\n");
}

/** The characters of these lines, each with its line break. */
const sizeOf = (lines: readonly string[]): number =>
  lines.reduce((size, line) => size + line.length + 1, 0);

// --- Texts ---------------------------------------------------------------------------------------

/** A text on one line. `more`: there is more of it than `start`, and `end` is its last part. */
interface Words {
  start: string;
  more: boolean;
  end: string;
}

/** The first characters of a text, whole ones, as the record counts them. */
function firstOf(text: string, count: number): string[] {
  return Array.from(text.slice(0, count * 2)).slice(0, count);
}

function wordsOf(entry: ProcessEntry, texts: Texts): Words {
  const read = texts.get(entry.id);
  const head = firstOf(read?.head ?? entry.head, PROCESS_TEXT_CHARS.headChars);
  const left = entry.length - head.length;
  if (left <= 0) return { start: noteOneLine(head.join("")), more: false, end: "" };
  const { tailChars } = PROCESS_TEXT_CHARS;
  const tail = Array.from((read?.tail ?? "").slice(-tailChars * 2)).slice(-tailChars);
  // The two ends meet: that is all of it.
  if (left <= tail.length) {
    return { start: noteOneLine([...head, ...tail.slice(-left)].join("")), more: false, end: "" };
  }
  return { start: noteOneLine(head.join("")), more: true, end: noteOneLine(tail.join("")) };
}

/** The start of a text, at most `limit` characters. */
const clip = ({ start, more }: Words, limit: number): string => cutEnd(start, limit, more);

/** Its beginning and its end, three to two. */
function clipMiddle(words: Words, limit: number): string {
  const { start, more } = words;
  if (!more && start.length <= limit) return start;
  const end = more ? words.end : start;
  const room = limit - CUT.length;
  const first = Math.ceil(room * 0.6);
  if (!end || room < 10) return clip(words, limit);
  // `more` with a short start: a text with a long run of spaces. All of the start is shown then.
  const opening = start.slice(0, first).replace(/[\uD800-\uDBFF]$/, "");
  const closing = end.slice(-(room - first)).replace(/^[\uDC00-\uDFFF]/, "");
  return `${opening.trimEnd()}${CUT}${closing.trimStart()}`;
}
const CUT = " … ";

/** The characters a text would take uncut. */
const needOf = ({ start, more }: Words): number => start.length + (more ? 1 : 0);

/** `room` shared evenly: what one text does not need goes to the others. At least 1 each. */
function shares(needs: readonly number[], room: number): number[] {
  const given = needs.map(() => 1);
  let left = room;
  const order = [...needs.keys()].sort((a, b) => needs[a] - needs[b] || a - b);
  for (const [done, index] of order.entries()) {
    const share = Math.min(needs[index], Math.floor(left / (order.length - done)));
    given[index] = Math.max(1, share);
    left -= given[index];
  }
  return given;
}

const nameOf = (name: unknown): string =>
  typeof name === "string" ? clippedText(noteOneLine(name), NAME_CHARS) : "";

/** Who sent something that the person did not say. */
function otherOf({ actor, meta }: ProcessEntry): string {
  if (actor === "routine") return "a routine";
  if (actor === "research") return "a research run";
  return `the agent ${nameOf(meta.senderName) || nameOf(meta.senderBotId) || "unknown"}`;
}

// --- Parts ---------------------------------------------------------------------------------------

const HOW_IT_ENDED: Readonly<Record<ProcessEnded, string>> = {
  finished: "the agent finished and answered.",
  failed: "NOT FINISHED: the turn failed.",
  interrupted: "NOT FINISHED: it was interrupted.",
  no_answer: "NOT FINISHED: no answer was recorded after the last step.",
};

/** An odd time must not keep a job from being remembered: a build that fails is tried for ever. */
function timed(write: () => string): string {
  try {
    return write();
  } catch {
    return "an unknown time";
  }
}

function openingLines({ request, endedAt, ended }: ProcessJob, zone: string): string[] {
  const end = timed(() => {
    const { date, time } = localTime(endedAt, zone);
    return date === localTime(request.at, zone).date ? time : `${date} ${time}`;
  });
  const by = request.actor === "person" ? "the person" : `${otherOf(request)}, not the person`;
  const provider = nameOf(request.provider) || "an unknown provider";
  return [
    `When: ${timed(() => formatMemoryStamp(request.at, zone))} to ${end} (${nameOf(zone)}), on ${provider}. Asked by ${by}.`,
    `How it ended: ${HOW_IT_ENDED[ended]}`,
  ];
}

function beforeLines({ before }: ProcessJob, texts: Texts, room: number): string[] {
  if (!before.length) return [];
  const heading = "Said before the request:";
  /** The texts of all lines, in order, and the lines with a place for each of them. */
  const words: Words[] = [];
  const lines = before.map(({ message, answer }) => {
    words.push(wordsOf(message, texts), ...(answer ? [wordsOf(answer, texts)] : []));
    return [
      `- The person (#${message.id}): `,
      ...(answer ? [` You answered (#${answer.id}): `] : []),
    ];
  });
  const fixed = sizeOf([heading, ...lines.map((openings) => openings.join('""').concat('""'))]);
  const given = shares(words.map(needOf), room - fixed);
  let next = 0;
  return [
    heading,
    ...lines.map((openings) =>
      openings
        .map((opening) => {
          const quoted = `${opening}"${clip(words[next], given[next])}"`;
          next += 1;
          return quoted;
        })
        .join(""),
    ),
  ];
}

function requestLine({ request }: ProcessJob, texts: Texts, room: number): string {
  const opening = `Request (#${request.id}): `;
  return `${opening}"${clipMiddle(wordsOf(request, texts), room - opening.length - 3)}"`;
}

/** What was said to the agent while it worked, by the person and by others. */
const saidMeanwhile = ({ own }: ProcessJob): ProcessEntry[] =>
  own.filter(({ kind }) => kind === "message");

function saidLines(job: ProcessJob, texts: Texts, room: number): string[] {
  const said = saidMeanwhile(job);
  if (!said.length) return [];
  const heading = "Said while it was being done:";
  const openingOf = (entry: ProcessEntry) => {
    if (entry.actor === "person") {
      return `- The person${isPromptEntry(entry) ? " answered you" : ""} (#${entry.id}): `;
    }
    const other = otherOf(entry);
    return `- ${other[0].toUpperCase()}${other.slice(1)} (#${entry.id}): `;
  };
  for (let shown = Math.min(said.length, SAID_SHOWN); ; shown -= 1) {
    const listed = said.slice(0, shown).map((entry) => ({
      opening: openingOf(entry),
      words: wordsOf(entry, texts),
    }));
    const count = said.length - shown;
    const more = count ? [`- ${count} more, up to #${said[said.length - 1].id}.`] : [];
    const needs = listed.map(({ words }) => needOf(words));
    const left =
      room - sizeOf([heading, ...more]) - sizeOf(listed.map(({ opening }) => `${opening}""`));
    if (shown && left < needs.reduce((sum, need) => sum + Math.min(need, SAID_LEAST), 0)) continue;
    const given = shares(needs, left);
    return [
      heading,
      ...listed.map(({ opening, words }, index) => `${opening}"${clip(words, given[index])}"`),
      ...more,
    ];
  }
}

function resultLine({ own }: ProcessJob, texts: Texts, room: number): string {
  const answer = lastAnswerOf(own);
  if (!answer) return "Result: none recorded.";
  const opening = `Result, your last answer (#${answer.id}): `;
  return `${opening}"${clipMiddle(wordsOf(answer, texts), room - opening.length - 3)}"`;
}

/** A line of what the person said afterwards: her words, and what may follow them. */
interface AfterLine {
  opening: string;
  words: Words;
  /** What the agent did, and what it answered: both can give way to words of hers. */
  did: string;
  answered: string;
  later: boolean;
  /** `did` names another job: short, and the last to go. */
  job: boolean;
}

/**
 * What the person said after the job. Her words come first: what the agent did with a message
 * goes, answers before steps and the latest messages first, as long as any of them would be cut
 * below AFTER_WORDS.
 */
function afterLines({ after }: ProcessJob, texts: Texts, zone: string): string[] {
  if (!after.length) return ["The person said nothing after it."];
  const lines = after.map((talk): AfterLine => {
    const { message, answer, steps, job, later } = talk;
    return {
      opening: `- ${timed(() => formatMemoryStamp(message.at, zone))} (#${message.id}): `,
      words: wordsOf(message, texts),
      did: didAfter(talk, texts),
      answered:
        answer && steps.length && !job
          ? ` You answered (#${answer.id}): "${clip(wordsOf(answer, texts), AFTER_ANSWER)}"`
          : "",
      later,
      job,
    };
  });
  const latestFirst = lines.toReversed();
  const giveWay = [
    ...latestFirst.map((line) => () => {
      line.answered = "";
    }),
    ...latestFirst
      .filter(({ job }) => !job)
      .map((line) => () => {
        line.did = "";
      }),
    ...latestFirst.map((line) => () => {
      line.did = "";
    }),
  ];
  const heading = "What the person said after it, oldest first:";
  const laterHeading = "Said after another job had begun (it may be about that job, not this one):";
  const headings = lines.some(({ later }) => later) ? [heading, laterHeading] : [heading];
  const needs = lines.map(({ words }) => needOf(words));
  const sharesNow = () =>
    shares(
      needs,
      AFTER_CHARS -
        sizeOf(headings) -
        sizeOf(lines.map(({ opening, did, answered }) => `${opening}""${did}${answered}`)),
    );
  let given = sharesNow();
  for (const drop of giveWay) {
    if (given.every((share, index) => share >= Math.min(needs[index], AFTER_WORDS))) break;
    drop();
    given = sharesNow();
  }
  const written = lines.map(({ opening, words, did, answered, later }, index) => ({
    line: `${opening}"${clip(words, given[index])}"${did}${answered}`,
    later,
  }));
  const next = written.filter(({ later }) => !later).map(({ line }) => line);
  const late = written.filter(({ later }) => later).map(({ line }) => line);
  return [heading, ...next, ...(late.length ? [laterHeading, ...late] : [])];
}

function didAfter({ message, steps, results, job }: ProcessTalk, texts: Texts): string {
  if (!steps.length) return "";
  if (job) return ` You then did ${steps.length} steps: ${jobName(message.id)}.`;
  // More than one step and no job: a bare "continue" after planted history. It has no number.
  if (steps.length > 1) return ` You then did ${steps.length} steps.`;
  const [step] = steps;
  const result = resultFinder(results)(step);
  return ` You then did 1 step: ${callOf(step, texts, FULL_STEP)} -> ${outcomeOf(result)} (#${step.id}).`;
}

// --- Steps ---------------------------------------------------------------------------------------

function callOf(step: ProcessEntry, texts: Texts, size: StepSize): string {
  const name = clippedText(noteOneLine(step.tool ?? ""), size.name) || "tool";
  const given = clip(wordsOf(step, texts), size.given);
  return given ? `${name} ${given}` : name;
}

function outcomeOf(result: ProcessEntry | null): string {
  if (!result) return "result unknown";
  return isFailedResult(result) ? "failed" : "done";
}

type ResultOf = ReturnType<typeof resultFinder>;

/** The first two, the last two and the first three that failed, by their place among the steps. */
function stepsAlwaysShown({ steps }: ProcessJob, resultOf: ResultOf): Set<number> {
  const shown = new Set<number>();
  let failed = 0;
  for (const [index, step] of steps.entries()) {
    const isEdge = index < FIRST_STEPS || index >= steps.length - LAST_STEPS;
    const isShownFailure = isFailedResult(resultOf(step)) && ++failed <= FAILED_STEPS;
    if (isEdge || isShownFailure) shown.add(index);
  }
  return shown;
}

/** The steps that fit in `room`, in order; whatever is left out is one line that counts it. */
function stepLines(job: ProcessJob, texts: Texts, room: number): string[] {
  const { steps } = job;
  const resultOf = resultFinder(job.own);
  /** How many of the steps before each place failed. */
  const failedBefore = [0];
  for (const step of steps) {
    failedBefore.push((failedBefore.at(-1) ?? 0) + (isFailedResult(resultOf(step)) ? 1 : 0));
  }
  const failed = failedBefore[steps.length];
  const heading = `Steps: ${steps.length}${failed ? `, ${failed} failed` : ""}`;
  const always = stepsAlwaysShown(job, resultOf);

  const stepLine = (index: number, size: StepSize): string => {
    const step = steps[index];
    const result = resultOf(step);
    const limit = isFailedResult(result) ? size.error : size.result;
    const text = result && limit ? clip(wordsOf(result, texts), limit) : "";
    return `${index + 1}. ${callOf(step, texts, size)} -> ${outcomeOf(result)}${text ? `: "${text}"` : ""} (#${step.id}${result ? `, #${result.id}` : ""})`;
  };
  const gapLine = (from: number, to: number): string => {
    const count = to - from;
    const bad = failedBefore[to] - failedBefore[from];
    return `(${count} ${count === 1 ? "step" : "steps"} left out here${bad ? `, ${bad} of them failed` : ""}: entries #${steps[from].id} to #${steps[to - 1].id})`;
  };

  for (const size of [FULL_STEP, SHORT_STEP]) {
    const written = new Map<number, string>();
    const lineOf = (index: number): string => {
      const line = written.get(index) ?? stepLine(index, size);
      written.set(index, line);
      return line;
    };
    /** With the first `count` steps shown, and those that always are. */
    const linesWith = (count: number): string[] => {
      const shown = Array.from({ length: count }, (_, index) => index);
      for (const index of always) if (index >= count) shown.push(index);
      const lines = [heading];
      let next = 0;
      for (const index of shown) {
        if (index > next) lines.push(gapLine(next, index));
        lines.push(lineOf(index));
        next = index + 1;
      }
      return lines;
    };
    let fits: string[] | null = null;
    // Not up to the first that does not fit: a step that closes a gap can take less than the line
    // that counted it. No further than the steps alone allow, whatever the gaps take.
    let taken = 0;
    for (const index of always) taken += lineOf(index).length + 1;
    for (let count = 0; count <= steps.length && taken <= room; count += 1) {
      const last = count - 1;
      if (always.has(last)) continue;
      if (count) taken += lineOf(last).length + 1;
      const lines = linesWith(count);
      if (sizeOf(lines) <= room) fits = lines;
    }
    if (fits) return fits;
    if (size === SHORT_STEP) return linesWith(0);
  }
  return [heading];
}
