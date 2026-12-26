/**
 * The shapes the parts of the memory of jobs share: how a job ended, what the person said of it,
 * what an entry was to the job it is a source of, and a job as it is stored. Types, and the one
 * number that both the storage and the pure code that lists jobs need.
 */
import type { MemoryActor } from "./events.ts";

/** Jobs `processHeads` lists at most: with this many, there may be older ones it left out. */
export const PROCESS_HEADS_MAX = 2_000;

/** How a job ended, read from the record. */
export type ProcessEnded = "finished" | "failed" | "interrupted" | "no_answer";

/** What the person said of a job's result: a label, checked against her own words. */
export type ProcessVerdict = "accepted" | "corrected" | "refused" | "no_answer";

/**
 * What an entry was to the job it is a source of. `other_job` is what was asked, or said, for a job
 * just before or after this one: the body tells of it, but a search must not find this job by it.
 */
export type ProcessSourceRole =
  | "request"
  | "before"
  | "step"
  | "said"
  | "result"
  | "after"
  | "other_job";

export interface ProcessSource {
  eventId: number;
  role: ProcessSourceRole;
}

/** One job as a build writes it: every column of `processes` but the time it was built. */
export interface ProcessBuilt {
  /** The entry id of the request: positive. The agent sees it with a minus sign. */
  id: number;
  startedAt: number;
  endedAt: number;
  /** The actor of the request. */
  askedBy: MemoryActor;
  origin: "live" | "seed";
  provider: string | null;
  ended: ProcessEnded;
  steps: number;
  failedSteps: number;
  /** The request on one line, at most 200 characters, for lists. */
  request: string;
  body: string;
  /** The zone the body's times are written in. */
  zone: string;
  bodyVersion: number;
  /** The newest message after the job that is not `later`: its id and its time, 0 when none. */
  lastSaid: number;
  lastSaidAt: number;
  /** Every entry of the job, also those the body left out. */
  sources: ProcessSource[];
}

/** The person's words a verdict rests on. */
export interface ProcessLabelSource {
  eventId: number;
  quote: string;
}

/** What upkeep's model called a job. Never part of the body. */
export interface ProcessLabel {
  title: string;
  family: string;
  /** The family without accents, case, punctuation or repeated spaces. */
  familyKey: string;
  keywords: string[];
  verdict: ProcessVerdict;
  /** `lastSaid` of the job when the label was asked for. */
  saidTo: number;
  relabelled: boolean;
  labelledAt: number;
  runId: string | null;
  sources: ProcessLabelSource[];
}

/** The tries to label a job that failed. */
export interface ProcessTries {
  count: number;
  at: number;
  code: string;
}

/** A job without its body: what lists, groups and the label pass read. */
export interface ProcessHead extends Omit<ProcessBuilt, "body" | "sources"> {
  builtAt: number;
  label: ProcessLabel | null;
  tries: ProcessTries | null;
}

/** A whole job. */
export interface ProcessRow extends ProcessHead {
  body: string;
  sources: ProcessSource[];
}
