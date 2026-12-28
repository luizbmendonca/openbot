import type { JobMemory } from "../../src/backend/memory/agent-memory";
import type { MemoryEvent } from "../../src/backend/memory/events";
import { noteOneLine } from "../../src/backend/memory/notebook-block";
import type { BuiltJob } from "../../src/backend/memory/process-builder";
import type { ReturnedEntry } from "./recall";
import type { TracedToolCall } from "./trace";

/*
 * The memories of the jobs the agent did, as a trace tells of them: always by the number the agent
 * knows a job by, which is negative. The texts are read here, and only their numbers leave, but for
 * a `recall` that asks for them.
 */

/** The agent's number of a job. The service tells some of them without the minus sign. */
export function jobNumber(id: number): number {
  return -Math.abs(id);
}

// --- What a build made ---------------------------------------------------------------------------

/** The memories one build wrote, for its record: numbers and codes only. */
export function builtJobs(jobs: readonly BuiltJob[]) {
  const of = (rebuilt: boolean) =>
    jobs
      .filter((job) => job.rebuilt === rebuilt)
      .map(({ id, steps, ended, chars, entries }) => ({
        job: jobNumber(id),
        steps,
        ended,
        chars,
        entries,
      }));
  return { built: of(false), rebuilt: of(true) };
}

// --- The list in front of the agent --------------------------------------------------------------

/**
 * How the list begins: in a whole notebook block, and in one of changes. The first goes on with a
 * full stop or, when older jobs were left out, with ", over your latest 2,000 jobs."
 */
const LIST_HEADINGS = ["Jobs you did before, by the record", "New in your list of jobs"];
/** Bastion's own words end the line, so what is quoted in it gives no number. */
const LISTED_JOB = /^[-+] .* Open (-\d+)\.$/;
const NOT_LISTED = /^[\d,]+ more jobs? (?:is|are) not listed here: /;

/** The one line a session that goes on after an interruption gets in the place of the list. */
const COUNTED_JOBS = /^- You have memories of [\d,]+(?: or more)? jobs? you did before: /;

/**
 * The part of a notebook block that lists jobs, and the numbers it gives; null without one. A line
 * that only counts the jobs is that part too, and gives none.
 */
export function listedJobs(notebook: string | null): { text: string; jobs: number[] } | null {
  const lines = notebook?.split("\n") ?? [];
  // Whatever a note or a request holds stands on one line, after a mark: none begins like this.
  const first = lines.findIndex((line) =>
    LIST_HEADINGS.some((heading) => line.startsWith(heading)),
  );
  if (first < 0) {
    const counted = lines.find((line) => COUNTED_JOBS.test(line));
    return counted === undefined ? null : { text: counted, jobs: [] };
  }
  const jobs: number[] = [];
  let end = first + 1;
  for (; end < lines.length; end += 1) {
    const listed = LISTED_JOB.exec(lines[end]);
    if (listed) jobs.push(Number(listed[1]));
    else if (!NOT_LISTED.test(lines[end])) break;
  }
  return { text: lines.slice(first, end).join("\n"), jobs };
}

// --- The job a message asks for again -------------------------------------------------------------

/** The numbers that the block right before a message gives to open first; none without one. */
export function pointedJobs(block: string | null): number[] {
  if (!block?.startsWith("[Bastion job] ")) return [];
  return block.split("\n").flatMap((line) => {
    const pointed = line.startsWith("- ") ? LISTED_JOB.exec(line) : null;
    return pointed ? [Number(pointed[1])] : [];
  });
}

// --- What `open` gave ----------------------------------------------------------------------------

/** The first line of an answer that opens jobs. That of an entry may hold any text after its own. */
const OPENED = /^(?:A job|Jobs) you did before[:,]/;
const JOB_LINE = /^=== job (-\d+) \(\d+ of \d+\) ===$/;
const END_LINE = "=== end of the jobs ===";

/** The jobs whose memories an answer of `open` holds, in its order, with their lines. */
export function openedJobs(answer: string | null): Array<{ job: number; lines: string[] }> {
  if (!answer || !OPENED.test(answer)) return [];
  const jobs: Array<{ job: number; lines: string[] }> = [];
  for (const line of answer.split("\n")) {
    if (line === END_LINE) break;
    const begun = JOB_LINE.exec(line);
    if (begun) jobs.push({ job: Number(begun[1]), lines: [] });
    else jobs.at(-1)?.lines.push(line);
  }
  return jobs;
}

/** Whether this call of a memory tool gave the agent the memory of a job. */
export function opensJobs({ command, text }: TracedToolCall): boolean {
  return command === "open" && openedJobs(text).length > 0;
}

/** The jobs whose memories the agent got from these calls, in order, each once. */
export function jobsOpenedBy(memoryToolCalls: readonly TracedToolCall[]): number[] {
  const opened = memoryToolCalls.filter(opensJobs).flatMap(({ text }) => openedJobs(text));
  return [...new Set(opened.map(({ job }) => job))];
}

// --- What a memory holds of the record -----------------------------------------------------------

type SaidEntry = Pick<MemoryEvent, "kind" | "actor" | "text" | "tool">;

/** Lines in which Bastion only counts what it left out: they name entries and show none. */
const COUNT_LINE = /^(?:\(|- \d+ more left out: )/;

/**
 * The words of the record that these lines of a memory show, apart from what Bastion writes around
 * them. Each line gives the number of every entry it shows a part of, so each entry is looked for in
 * the lines that name it: what is found there is what it holds, not what the line says of it.
 */
export function shownWords(
  lines: readonly string[],
  events: ReadonlyMap<number, SaidEntry>,
): string[] {
  const shown: string[] = [];
  for (const line of lines) {
    if (COUNT_LINE.test(line)) continue;
    for (const id of new Set([...line.matchAll(/#(\d+)/g)].map(([, digits]) => Number(digits)))) {
      const entry = events.get(id);
      if (!entry) continue;
      const hers = entry.kind === "message" && entry.actor === "person";
      const text = noteOneLine(entry.text);
      // In a text that is not hers Bastion writes each quotation mark with a backslash.
      const parts = shownParts(line, hers ? text : text.replaceAll('"', '\\"'));
      shown.push(...(hers ? parts : parts.map((part) => part.replaceAll('\\"', '"'))));
      if (entry.kind === "tool_call" && entry.tool && line.includes(entry.tool)) {
        shown.push(entry.tool);
      }
    }
  }
  return shown;
}

/** Where a text was cut: at its end, or in the middle, with its last part after it. */
const CUT = "…";
const MIDDLE_CUT = ` ${CUT} `;

/** The parts of `text` that a line shows: the longest beginning of it, and its end after a cut. */
function shownParts(line: string, text: string): string[] {
  if (!text) return [];
  let longest: string[] = [];
  let size = 0;
  for (let at = line.indexOf(text[0]); at >= 0; at = line.indexOf(text[0], at + 1)) {
    let end = 0;
    while (end < text.length && line[at + end] === text[end]) end += 1;
    if (end <= size) continue;
    // A cut may fall after a space, which is then left out.
    const beginning = text.slice(0, end).trimEnd();
    const rest = line.slice(at + beginning.length);
    if (end === text.length) longest = [text];
    else if (rest.startsWith(MIDDLE_CUT)) {
      longest = [beginning, endingOf(rest.slice(MIDDLE_CUT.length), text)];
    } else if (rest.startsWith(CUT)) longest = [beginning];
    else continue;
    size = end;
  }
  return longest.filter(Boolean);
}

/** The longest beginning of `rest`, up to a closing quotation mark, that `text` ends with. */
function endingOf(rest: string, text: string): string {
  for (let at = rest.lastIndexOf('"'); at > 0; at = rest.lastIndexOf('"', at - 1)) {
    // After a backslash a space stands before the closing mark.
    const ending = rest.slice(0, at).trimEnd();
    if (ending && text.endsWith(ending)) return ending;
  }
  return "";
}

/** Each memory as an entry of a `recall`: its number, and the words of the record it shows. */
export function jobEntries(
  jobs: ReadonlyArray<{ job: number; lines: readonly string[] }>,
  events: ReadonlyMap<number, SaidEntry>,
): ReturnedEntry[] {
  return jobs.map(({ job, lines }) => ({ id: job, text: shownWords(lines, events).join("\n") }));
}

/** What a `recall` of the jobs answers: every memory whole, one after the other. */
export function jobsText(jobs: ReadonlyArray<Pick<JobMemory, "id" | "body">>): string {
  return jobs.map(({ id, body }) => `=== job ${jobNumber(id)} ===\n${body}`).join("\n");
}

/** What upkeep's model called each of these jobs, for those that have a label. */
export function jobLabels(jobs: ReadonlyArray<Pick<JobMemory, "id" | "label">>) {
  return jobs.flatMap(({ id, label }) => {
    if (!label) return [];
    const { title, family: group, keywords, verdict, relabelled, sources } = label;
    const said = sources.map(({ eventId, quote }) => ({ entry: eventId, quote }));
    return [{ job: jobNumber(id), title, group, keywords, verdict, relabelled, said }];
  });
}
