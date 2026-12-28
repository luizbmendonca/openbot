import { formatMemoryStamp, localTime } from "./clock";
import type { MemoryEventPart } from "./events";
import { clippedText, noteOneLine } from "./notebook-block";
import { jobName } from "./process-groups";
import {
  endOf,
  isFailedResult,
  isPromptEntry,
  lastAnswerOf,
  lastSaidOf,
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
 * alone: whatever is not one of the fixed words, a date, a number, `…` or the backslash below
 * stands in an entry of the job. Pure code: the same entries and zone always give the same bytes.
 *
 * Everything quoted goes on one line after a prefix Bastion writes, so no text of a message, a
 * tool or another agent can begin a line, and with it pass for a part of the body. Nor can it end
 * its quotation and go on as words of hers: in every text that is not the person's a quotation mark
 * is written `\"` (`wordsOf`, `nameOf` and the name of a tool are the only ways into a body), and
 * the mark that closes a quotation never stands right after a backslash (`quoted`).
 */

/** The most characters (UTF-16 code units) of a body. `[ASSUMED]` */
export const PROCESS_BODY_CHARS = 4_500;
/** Goes up when the same entries would give another body. */
export const PROCESS_BODY_VERSION = 4;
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

/**
 * The most the parts with words of hers grow to, when there are so many that some would be cut below
 * HER_WORDS. Past that, the earlier of what she said inside an exchange is counted.
 */
const BEFORE_MOST = 600;
const AFTER_MOST = 1_800;
const HER_WORDS = 40;
/** What a text of the agent before the request keeps then. */
const OTHER_WORDS = 16;
/** Of what she said inside one exchange, after its first words: the latest are shown. `[ASSUMED]` */
export const PROCESS_TALK_SAID = 3;

const NAME_CHARS = 60;
const SAID_SHOWN = 6;
/** With less than this of each, fewer of the texts said meanwhile are shown. */
const SAID_LEAST = 16;
/** What the agent did with a message goes before the message itself is cut below this. */
const AFTER_WORDS = 120;
const AFTER_ANSWER = 120;
/**
 * What stays when the whole would be too long: first of the parts that can give way, then of the
 * room that her words were given beyond the share of their part.
 */
const SMALLER = [
  [1, 1],
  [0.85, 1],
  [0.7, 1],
  [0.55, 1],
  [0.4, 1],
  [0.3, 1],
  [0.3, 0.5],
  [0.3, 0],
] as const;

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
  entries.push(job.previous);
  for (const { message, said, answer } of job.before) {
    entries.push(message, ...said.slice(-PROCESS_TALK_SAID), answer);
  }
  const always = stepsAlwaysShown(job, resultOf);
  for (const [index, step] of job.steps.entries()) {
    if (index < STEPS_SHOWN || always.has(index)) entries.push(step, resultOf(step));
  }
  entries.push(...chosenOf(saidMeanwhile(job), SAID_SHOWN));
  for (const { message, said, answer, steps, job: isJob } of job.after) {
    entries.push(message, ...said.slice(-PROCESS_TALK_SAID));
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
  const said = lastSaidOf(job);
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
    // Not a part of the body: whoever shows it says whose it is.
    request: clip(literalWordsOf(request, texts), PROCESS_REQUEST_CHARS),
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
  let lines: string[] = [];
  for (const [share, more] of SMALLER) {
    const size = (chars: number) => Math.floor(chars * share);
    const most = (chars: number, grown: number) => chars + Math.floor((grown - chars) * more);
    const start = [
      ...opening,
      ...beforeLines(job, texts, size(BEFORE_CHARS), most(BEFORE_CHARS, BEFORE_MOST)),
      requestLine(job, texts, size(REQUEST_CHARS)),
    ];
    const end = [
      ...saidLines(job, texts, size(SAID_CHARS)),
      resultLine(job, texts, size(RESULT_CHARS)),
      ...afterLines(job, texts, zone, most(AFTER_CHARS, AFTER_MOST)),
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
  /** Her own words, which stay as they are. In any other text a quotation mark is marked. */
  hers: boolean;
}

/** The first characters of a text, whole ones, as the record counts them. */
function firstOf(text: string, count: number): string[] {
  return Array.from(text.slice(0, count * 2)).slice(0, count);
}

/** A quotation mark of a text that is not hers, written so that it cannot end its quotation. */
export const marked = (line: string): string => line.replaceAll('"', '\\"');

/** A text of the record as a body shows it: the one way that a text of an entry gets into one. */
function wordsOf(entry: ProcessEntry, texts: Texts): Words {
  const words = literalWordsOf(entry, texts);
  if (entry.kind === "message" && entry.actor === "person") return words;
  return { ...words, start: marked(words.start), end: marked(words.end), hers: false };
}

/**
 * A text between quotation marks. One that ends in a backslash gets a space: the closing mark would
 * else read as one more mark inside the text, and what follows as a part of it.
 */
export const quoted = (text: string): string => `"${text}${text.endsWith("\\") ? " " : ""}"`;

function literalWordsOf(entry: ProcessEntry, texts: Texts): Words {
  const read = texts.get(entry.id);
  const head = firstOf(read?.head ?? entry.head, PROCESS_TEXT_CHARS.headChars);
  const left = entry.length - head.length;
  const whole = (chars: string[]): Words => ({
    start: noteOneLine(chars.join("")),
    more: false,
    end: "",
    hers: true,
  });
  if (left <= 0) return whole(head);
  const { tailChars } = PROCESS_TEXT_CHARS;
  const tail = Array.from((read?.tail ?? "").slice(-tailChars * 2)).slice(-tailChars);
  // The two ends meet: that is all of it.
  if (left <= tail.length) return whole([...head, ...tail.slice(-left)]);
  return { ...whole(head), more: true, end: noteOneLine(tail.join("")) };
}

/** The start of a text, at most `limit` characters. */
function clip({ start, more, hers }: Words, limit: number): string {
  const cut = cutEnd(start, limit, more);
  return hers ? cut : unsplit(cut, start);
}

/** `cut`, the start of `text` and `…`, without the backslash of a mark that was left out. */
function unsplit(cut: string, text: string): string {
  const kept = cut.length - 1;
  if (cut === text || text[kept] !== '"' || text[kept - 1] !== "\\") return cut;
  return `${text.slice(0, kept - 1).trimEnd()}…`;
}

/** Its beginning and its end, three to two. */
function clipMiddle(words: Words, limit: number): string {
  const { start, more } = words;
  if (!more && start.length <= limit) return start;
  const end = more ? words.end : start;
  const room = limit - CUT.length;
  const first = Math.ceil(room * 0.6);
  if (!end || room < 10) return clip(words, limit);
  // `more` with a short start: a text with a long run of spaces. All of the start is shown then.
  let opening = start.slice(0, first).replace(/[\uD800-\uDBFF]$/, "");
  let closing = end.slice(-(room - first)).replace(/^[\uDC00-\uDFFF]/, "");
  // A mark and its backslash are cut together.
  if (!words.hers && start[first] === '"') opening = opening.replace(/\\$/, "");
  if (!words.hers) closing = closing.replace(/^"/, "");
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

/** A name on one line: of an agent, a provider, a zone or a tool. */
function nameOf(name: unknown, limit = NAME_CHARS): string {
  if (typeof name !== "string") return "";
  const line = marked(noteOneLine(name));
  return unsplit(clippedText(line, limit), line);
}

/** Who sent something that the person did not say. */
function otherOf({ actor, meta }: ProcessEntry): string {
  if (actor === "routine") return "a routine";
  if (actor === "research") return "a research run";
  return `the agent ${nameOf(meta.senderName) || nameOf(meta.senderBotId) || "unknown"}`;
}

const askerOf = (request: ProcessEntry): string =>
  request.actor === "person" ? "the person" : `${otherOf(request)}, not the person`;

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

/** Said after how the turn ended: without it, the result would read as the end of the work. */
const ANSWERED_AFTER = " You answered afterwards without another step.";

function openingLines(job: ProcessJob, zone: string): string[] {
  const { request, endedAt, ended } = job;
  const end = timed(() => {
    const { date, time } = localTime(endedAt, zone);
    return date === localTime(request.at, zone).date ? time : `${date} ${time}`;
  });
  const provider = nameOf(request.provider) || "an unknown provider";
  return [
    `When: ${timed(() => formatMemoryStamp(request.at, zone))} to ${end} (${nameOf(zone)}), on ${provider}. Asked by ${askerOf(request)}.`,
    `How it ended: ${HOW_IT_ENDED[ended]}${endOf(job).answeredAfter ? ANSWERED_AFTER : ""}`,
  ];
}

/** A text of a line with what stands around it: `opening "text" closing`. */
interface Part {
  opening: string;
  words: Words;
  closing: string;
}

const needsOf = (parts: readonly Part[]): number[] => parts.map(({ words }) => needOf(words));

/** What the parts of a line take beside their texts. */
const frameOf = (parts: readonly Part[]): string =>
  parts.map(({ opening, closing }) => `${opening}""${closing}`).join("");

const writtenPart = ({ opening, words, closing }: Part, limit: number): string =>
  `${opening}${quoted(clip(words, limit))}${closing}`;

/**
 * What the person said in one exchange: her first words, and the latest `most` of what she said
 * inside it. The others are counted.
 */
function herParts(
  opening: string,
  { message, said }: ProcessTalk,
  texts: Texts,
  most: number,
): Part[] {
  const left = Math.max(0, said.length - most);
  const closing = left
    ? ` (${left} earlier of hers left out: #${said[0].id} to #${said[left - 1].id})`
    : "";
  return [
    { opening, words: wordsOf(message, texts), closing },
    ...said.slice(left).map((entry) => ({
      opening: ` The person ${isPromptEntry(entry) ? "answered you" : "then said"} (#${entry.id}): `,
      words: wordsOf(entry, texts),
      closing: "",
    })),
  ];
}

/** The least that is shown of each text, in all, while there is room to show it. */
const leastOf = ({ hers }: Words): number => (hers ? HER_WORDS : OTHER_WORDS);

/**
 * What was said before the request, in `room`: each text gets an even share. When that would cut
 * words of hers below HER_WORDS, the other texts give way first, then the part grows, to `most`,
 * and then the earlier of what she said inside an exchange is only counted.
 */
function beforeLines(
  { before, previous }: ProcessJob,
  texts: Texts,
  room: number,
  most: number,
): string[] {
  if (!before.length && !previous) return [];
  const heading = "Said before the request:";
  for (let shown = PROCESS_TALK_SAID; ; shown -= 1) {
    const lines = before.map((talk) => {
      const parts = herParts(`- The person (#${talk.message.id}): `, talk, texts, shown);
      const { answer } = talk;
      if (answer) {
        const words = wordsOf(answer, texts);
        parts.push({ opening: ` You answered (#${answer.id}): `, words, closing: "" });
      }
      return parts;
    });
    if (previous) {
      const { id, actor } = previous;
      const by = actor === "person" ? "" : `, by ${askerOf(previous)}`;
      const opening = `- Request of the job before this one, ${jobName(id)} (#${id})${by}: `;
      lines.unshift([{ opening, words: wordsOf(previous, texts), closing: "" }]);
    }
    const parts = lines.flat();
    const needs = needsOf(parts);
    const least = parts.map(({ words }, index) => Math.min(needs[index], leastOf(words)));
    const leastSum = least.reduce((sum, chars) => sum + chars, 0);
    const fixed = sizeOf([heading, ...lines.map(frameOf)]);
    if (shown && fixed + leastSum > most) continue;
    const left = Math.max(room, Math.min(most, fixed + leastSum)) - fixed;
    let given = shares(needs, left);
    if (parts.some(({ words }, index) => words.hers && given[index] < least[index])) {
      given = shares(
        needs.map((need, index) => (parts[index].words.hers ? need : least[index])),
        left,
      );
    }
    let next = 0;
    const written = lines.map((line) =>
      line
        .map((part) => {
          next += 1;
          return writtenPart(part, given[next - 1]);
        })
        .join(""),
    );
    return [heading, ...written];
  }
}

function requestLine({ request }: ProcessJob, texts: Texts, room: number): string {
  const opening = `Request (#${request.id}): `;
  return `${opening}${quoted(clipMiddle(wordsOf(request, texts), room - opening.length - 3))}`;
}

/** What was said to the agent while it worked, by the person and by others. */
const saidMeanwhile = ({ own }: ProcessJob): ProcessEntry[] =>
  own.filter(({ kind }) => kind === "message");

/**
 * The `most` of them that are shown, in the order of the record: those of the person first, her
 * latest when she said more, then those of others.
 */
function chosenOf(said: readonly ProcessEntry[], most: number): ProcessEntry[] {
  const isHers = ({ actor }: ProcessEntry) => actor === "person";
  const hers = said.filter(isHers);
  const chosen = new Set(hers.slice(Math.max(0, hers.length - most)));
  for (const entry of said) if (!isHers(entry) && chosen.size < most) chosen.add(entry);
  return said.filter((entry) => chosen.has(entry));
}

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
    const chosen = chosenOf(said, shown);
    const listed = chosen.map((entry) => ({
      opening: openingOf(entry),
      words: wordsOf(entry, texts),
      closing: "",
    }));
    const left = said.filter((entry) => !chosen.includes(entry));
    const more = left.length
      ? [`- ${left.length} more left out: entries #${left[0].id} to #${left[left.length - 1].id}.`]
      : [];
    const needs = needsOf(listed);
    const free = room - sizeOf([heading, ...more, ...listed.map((part) => frameOf([part]))]);
    if (shown && free < needs.reduce((sum, need) => sum + Math.min(need, SAID_LEAST), 0)) continue;
    const given = shares(needs, free);
    return [heading, ...listed.map((part, index) => writtenPart(part, given[index])), ...more];
  }
}

function resultLine({ own }: ProcessJob, texts: Texts, room: number): string {
  const answer = lastAnswerOf(own);
  if (!answer) return "Result: none recorded.";
  const opening = `Result, your last answer (#${answer.id}): `;
  return `${opening}${quoted(clipMiddle(wordsOf(answer, texts), room - opening.length - 3))}`;
}

/** A line of what the person said afterwards: her words, and what may follow them. */
interface AfterLine {
  /** Her first words, and what else she said inside that exchange. */
  parts: Part[];
  /** What the agent did, and what it answered: both can give way to words of hers. */
  did: string;
  answered: string;
  later: boolean;
  /** Sent before the job ended: in a list of its own, also when it is `later`. */
  early: boolean;
  /** `did` names another job: short, and the last to go. */
  job: boolean;
}

/** The lists of what she said after a job, in order. Each message is in one of them. */
const AFTER_LISTS: ReadonlyArray<{
  heading: string;
  holds: (line: Pick<AfterLine, "early" | "later">) => boolean;
}> = [
  {
    heading:
      "Sent by the person before this job ended, taken by you after it (said without seeing the result):",
    holds: ({ early }) => early,
  },
  {
    heading: "What the person said after it, oldest first:",
    holds: ({ early, later }) => !early && !later,
  },
  {
    heading: "Said after another job had begun (it may be about that job, not this one):",
    holds: ({ early, later }) => !early && later,
  },
];

/**
 * What the person said after the job. Her words come first: what the agent did with a message
 * goes, answers before steps and the latest messages first, as long as any of them would be cut
 * below AFTER_WORDS. Then the part grows, to `most`, for as long as any would be cut below
 * HER_WORDS; and then the earlier of what she said inside an exchange is only counted.
 */
function afterLines(job: ProcessJob, texts: Texts, zone: string, most: number): string[] {
  if (!job.after.length) return ["The person said nothing after it."];
  for (let shown = PROCESS_TALK_SAID; ; shown -= 1) {
    const written = afterLinesWith(job, texts, zone, most, shown);
    if (written) return written;
  }
}

/** The lines with the latest `shown` of what she said inside each exchange; null: no room for them. */
function afterLinesWith(
  { after }: ProcessJob,
  texts: Texts,
  zone: string,
  most: number,
  shown: number,
): string[] | null {
  const lines = after.map((talk): AfterLine => {
    const { message, answer, steps, job, later, early } = talk;
    const opening = `- ${timed(() => formatMemoryStamp(message.at, zone))} (#${message.id}): `;
    return {
      parts: herParts(opening, talk, texts, shown),
      did: didAfter(talk, texts),
      answered:
        answer && steps.length && !job
          ? ` You answered (#${answer.id}): ${quoted(clip(wordsOf(answer, texts), AFTER_ANSWER))}`
          : "",
      later,
      early,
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
  // Any of them can be alone: a routine's job can come between the job and her first words after it.
  const lists = AFTER_LISTS.filter(({ holds }) => lines.some(holds));
  const headings = lists.map(({ heading }) => heading);
  const needs = needsOf(lines.flatMap(({ parts }) => parts));
  const fixedNow = () =>
    sizeOf(headings) +
    sizeOf(lines.map(({ parts, did, answered }) => `${frameOf(parts)}${did}${answered}`));
  let given = shares(needs, AFTER_CHARS - fixedNow());
  const isCutBelow = (least: number) =>
    given.some((share, index) => share < Math.min(needs[index], least));
  for (const drop of giveWay) {
    if (!isCutBelow(AFTER_WORDS)) break;
    drop();
    given = shares(needs, AFTER_CHARS - fixedNow());
  }
  if (isCutBelow(HER_WORDS)) {
    const fixed = fixedNow();
    const wanted = needs.reduce((sum, need) => sum + Math.min(need, HER_WORDS), fixed);
    if (shown && wanted > most) return null;
    given = shares(needs, Math.min(wanted, most) - fixed);
  }
  let next = 0;
  const written = lines.map(({ parts, did, answered, later, early }) => {
    const hers = parts.map((part) => {
      next += 1;
      return writtenPart(part, given[next - 1]);
    });
    return { line: `${hers.join("")}${did}${answered}`, later, early };
  });
  return lists.flatMap(({ heading, holds }) => [
    heading,
    ...written.filter(holds).map(({ line }) => line),
  ]);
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
  const name = nameOf(step.tool, size.name) || "tool";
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
    return `${index + 1}. ${callOf(step, texts, size)} -> ${outcomeOf(result)}${text ? `: ${quoted(text)}` : ""} (#${step.id}${result ? `, #${result.id}` : ""})`;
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
