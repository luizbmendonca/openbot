import type { MemoryHeadObservation } from "../../src/backend/agent-service";
import { listedJobs, pointedJobs } from "./jobs";

/*
 * What a turn received from Bastion's memory, in sizes: a trace never repeats the texts. Tokens are
 * always an estimate here, because no provider tells what part of a request a text was.
 */

/** Characters to a token, as memory upkeep itself estimates what a provider does not report. */
const CHARS_PER_TOKEN = 3;

export function estimatedTokens(...texts: string[]): number {
  return Math.ceil(texts.reduce((sum, text) => sum + text.length, 0) / CHARS_PER_TOKEN);
}

/** How each kind of notebook block begins; any other is the full one. */
const CHANGES_OPENING = "[Bastion notebook changes]";
const LEAN_OPENING = "[Bastion notebook] Written by Bastion;";

/** The blocks one turn got. `null` is a block it did not get; a number is the block's bytes. */
export interface Exposure {
  /** Given in the middle of the turn, not at its head. */
  midTurn: boolean;
  notice: number | null;
  notebook: number | null;
  /**
   * `full`: every note in force, how to use them and the list of jobs. `lean`: what a session that
   * goes on after an interruption gets, the notes in force again and how many jobs there are.
   * `changes`: only what changed since the session was last told.
   */
  notebookBlock: "full" | "lean" | "changes" | null;
  /** The part of `notebook` that lists the jobs the agent did, or counts them, in bytes. */
  jobs: number | null;
  /** The jobs it tells the agent to open, by their numbers, in its order; none when it counts. */
  jobsListed: number[];
  /** That part alone, which `estimatedTokens` holds too. */
  jobsEstimatedTokens: number;
  commitments: number | null;
  /** The block that names the job the message asks for again. Never in the middle of a turn. */
  job: number | null;
  /** The jobs it tells the agent to open first, by their numbers, in its order. */
  jobsPointed: number[];
  /** That block alone, which `estimatedTokens` holds too. */
  jobEstimatedTokens: number;
  /** The blocks together. */
  bytes: number;
  estimatedTokens: number;
}

function notebookBlockOf(notebook: string | null): Exposure["notebookBlock"] {
  if (notebook === null) return null;
  if (notebook.startsWith(CHANGES_OPENING)) return "changes";
  return notebook.startsWith(LEAN_OPENING) ? "lean" : "full";
}

/** The sizes of what a turn was given, or null when it was given no block. */
export function exposureOf(
  head: Pick<MemoryHeadObservation, "midTurn" | "notice" | "notebook" | "commitments" | "job">,
): Exposure | null {
  const { midTurn, notice, notebook, commitments, job } = head;
  const texts = [notice, notebook, commitments, job].filter((text) => text !== null);
  if (!texts.length) return null;
  const listed = listedJobs(notebook);
  const size = (text: string | null) => (text === null ? null : Buffer.byteLength(text));
  return {
    midTurn,
    notice: size(notice),
    notebook: size(notebook),
    notebookBlock: notebookBlockOf(notebook),
    jobs: size(listed?.text ?? null),
    jobsListed: listed?.jobs ?? [],
    jobsEstimatedTokens: listed ? estimatedTokens(listed.text) : 0,
    commitments: size(commitments),
    job: size(job),
    jobsPointed: pointedJobs(job),
    jobEstimatedTokens: job === null ? 0 : estimatedTokens(job),
    bytes: texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0),
    estimatedTokens: estimatedTokens(...texts),
  };
}
