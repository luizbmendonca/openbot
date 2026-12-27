import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { FINAL_RESEARCH_STATUSES, type ResearchStatus } from "../shared/research";
import type {
  InputState,
  ResearchAnswerState,
  StepState,
  Workflow,
  WorkflowDefinition,
  WorkflowResearchLink,
  WorkflowReviewReason,
  WorkflowRound,
  WorkflowRoundArrival,
  WorkflowRun,
  WorkflowRunAttempt,
  WorkflowRunInput,
  WorkflowStepSession,
  WorkflowVersion,
} from "../shared/workflows";
import { isRecord } from "./protocol";

/**
 * Highest state file version this build reads and writes; listed in src/main/profile-compat.ts.
 * Version 2 holds a list of inputs on definitions and runs (`inputs`), where version 1 held one
 * (`input`), so a workflow can wait for several routines. A version 1 file is read as the same
 * workflows with one input each. Version 3 adds the delegated researches an input or a step waits
 * for, and the person's choice on a partial one. An older file is written as version 3 from the
 * first change on, and an older build refuses it: it would drop those waits, or run a multi-input
 * workflow as a single-input one.
 */
export const WORKFLOW_STATE_VERSION = 3;

export interface WorkflowStoreState {
  version: typeof WORKFLOW_STATE_VERSION;
  /** In creation order. */
  workflows: Workflow[];
  /** In creation order: newest last. */
  runs: WorkflowRun[];
  /**
   * When the newest run dropped from the history was created. An occurrence created up to then
   * opens no run: its run may be one of those dropped.
   */
  prunedThrough?: string;
}

/** Why a step that was working when the app closed shows as interrupted. */
export const STEP_RESTART_REASON = "The app restarted while this step was working.";

/** Who acts on a step that did not complete. */
export const STEP_RETRY_WHO = "You: retry the step. The routine does not run again.";

const INPUT_STATES: readonly InputState[] = [
  "expected",
  "waiting",
  "completed",
  "failed",
  "needs-review",
];
const ROUND_STATUSES: readonly WorkflowRound["status"][] = ["open", "ready", "closed", "archived"];
const ARRIVAL_REASONS: readonly WorkflowRoundArrival["why"][] = [
  "source-filled",
  "ready",
  "closed",
  "archived",
  "other-slot",
];
const STEP_STATES: readonly StepState[] = [
  "pending",
  "queued",
  "starting",
  "running",
  "waiting-research",
  "needs-review",
  "completed",
  "failed",
  "interrupted",
];
const RESEARCH_STATUSES: readonly ResearchStatus[] = ["running", ...FINAL_RESEARCH_STATUSES];
const ANSWER_STATES: readonly ResearchAnswerState[] = [
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "no-reply",
  "gone",
  "delegated",
];
const SESSION_STATUSES: readonly WorkflowStepSession["status"][] = [
  "running",
  "completed",
  "failed",
  "interrupted",
];
const REVIEW_REASONS: readonly WorkflowReviewReason[] = [
  "routine-deleted",
  "agent-deleted",
  "routine-ineligible",
  "rounds-blocked",
];

function emptyState(): WorkflowStoreState {
  return { version: WORKFLOW_STATE_VERSION, workflows: [], runs: [] };
}

/**
 * Persists workflows and their runs in userData/workflows.json. Every update runs alone: the next
 * one starts only after the previous one was written, and a failed write restores the state it
 * started from.
 */
export class WorkflowStore {
  readonly #statePath: string;
  #state: WorkflowStoreState = emptyState();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(userDataPath: string) {
    this.#statePath = join(userDataPath, "workflows.json");
  }

  get path(): string {
    return this.#statePath;
  }

  /** The live state. Callers must not mutate it outside update(). */
  get state(): Readonly<WorkflowStoreState> {
    return this.#state;
  }

  async load(): Promise<void> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    this.#state = await this.#readState();
    // A step session cannot survive a restart: its thread ended with the provider process. The
    // step shows as interrupted and waits for the person; it is never run again on its own. One
    // that waits for a research has no session working: it keeps waiting.
    const stamp = new Date().toISOString();
    let interrupted = false;
    for (const run of this.#state.runs) {
      if (run.step.state !== "starting" && run.step.state !== "running") continue;
      run.step.state = "interrupted";
      run.step.reason = STEP_RESTART_REASON;
      run.step.whoActs = STEP_RETRY_WHO;
      run.step.endedAt = stamp;
      run.step.threadId = null;
      for (const session of run.sessions) {
        if (session.status !== "running") continue;
        session.status = "interrupted";
        session.finishedAt = stamp;
      }
      interrupted = true;
    }
    if (interrupted) await this.#write(this.#state);
  }

  /**
   * Runs one change against the state and persists it; rolls back if either fails. When
   * `persist` returns false the change stays in memory only and is written with the next update.
   */
  update<T>(
    change: (state: WorkflowStoreState) => T,
    persist?: (result: T) => boolean,
  ): Promise<T> {
    const run = this.#queue.then(async () => {
      const previous = structuredClone(this.#state);
      try {
        const result = change(this.#state);
        if (!persist || persist(result)) await this.#write(this.#state);
        return result;
      } catch (error) {
        this.#state = previous;
        throw error;
      }
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #readState(): Promise<WorkflowStoreState> {
    try {
      const parsed = fromOlderVersion(JSON.parse(await readFile(this.#statePath, "utf8")));
      if (!isStoredState(parsed)) {
        throw new Error(
          "Workflow state is corrupt or from a newer version; refusing to overwrite it.",
        );
      }
      return structuredClone(parsed);
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return emptyState();
      throw error;
    }
  }

  async #write(state: WorkflowStoreState): Promise<void> {
    const serialized = `${JSON.stringify(state, null, 2)}\n`;
    const temporaryPath = `${this.#statePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, this.#statePath);
  }
}

/**
 * An older file as the current version. Version 2 lacks only fields that are optional. In version
 * 1 the single `input` of each definition, version and run becomes
 * the only entry of `inputs`. A holder that already has `inputs` keeps them and loses a stray
 * `input`, in any version. Anything else is returned as it is, for isStoredState to judge; a
 * version 1 file that is corrupt stays corrupt.
 */
function fromOlderVersion(value: unknown): unknown {
  if (!isRecord(value) || ![1, 2, WORKFLOW_STATE_VERSION].includes(value.version as number)) {
    return value;
  }
  const version1 = value.version === 1;
  const toInputs = (holder: unknown): unknown => {
    if (!isRecord(holder) || !("input" in holder)) return holder;
    const { input, ...rest } = holder;
    if ("inputs" in holder) return rest;
    return version1 ? { ...rest, inputs: [input] } : holder;
  };
  const workflows = Array.isArray(value.workflows)
    ? value.workflows.map((workflow) =>
        isRecord(workflow)
          ? { ...workflow, draft: toInputs(workflow.draft), active: toInputs(workflow.active) }
          : workflow,
      )
    : value.workflows;
  const runs = Array.isArray(value.runs)
    ? value.runs.map((run) =>
        isRecord(run) ? { ...(toInputs(run) as object), version: toInputs(run.version) } : run,
      )
    : value.runs;
  return { ...value, version: WORKFLOW_STATE_VERSION, workflows, runs };
}

function isStoredState(value: unknown): value is WorkflowStoreState {
  return (
    isRecord(value) &&
    value.version === WORKFLOW_STATE_VERSION &&
    Array.isArray(value.workflows) &&
    value.workflows.every(isStoredWorkflow) &&
    Array.isArray(value.runs) &&
    value.runs.every(isStoredRun) &&
    optionalString(value.prunedThrough)
  );
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function nullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isInputDefinition(value: unknown): boolean {
  return isRecord(value) && value.kind === "routine-result" && typeof value.routineId === "string";
}

function isDefinition(value: unknown): value is WorkflowDefinition {
  return (
    isRecord(value) &&
    Array.isArray(value.inputs) &&
    value.inputs.length > 0 &&
    value.inputs.every(isInputDefinition) &&
    (value.round === undefined ||
      (isRecord(value.round) &&
        typeof value.round.zone === "string" &&
        typeof value.round.deadline === "string")) &&
    isRecord(value.step) &&
    value.step.kind === "ask-agent" &&
    typeof value.step.botId === "string" &&
    typeof value.step.request === "string" &&
    typeof value.emailResult === "boolean"
  );
}

function isVersion(value: unknown): value is WorkflowVersion {
  return (
    isRecord(value) &&
    isCount(value.number) &&
    value.number >= 1 &&
    typeof value.activatedAt === "string" &&
    isDefinition(value)
  );
}

function isStoredWorkflow(value: unknown): value is Workflow {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    isCount(value.revision) &&
    (value.draft === null || isDefinition(value.draft)) &&
    (value.active === null || isVersion(value.active)) &&
    typeof value.paused === "boolean" &&
    (value.review === null ||
      (isRecord(value.review) &&
        REVIEW_REASONS.includes(value.review.reason as WorkflowReviewReason) &&
        typeof value.review.at === "string")) &&
    optionalString(value.resumedAt) &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

function isStoredSession(value: unknown): value is WorkflowStepSession {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.runId === "string" &&
    typeof value.workflowId === "string" &&
    typeof value.botId === "string" &&
    isCount(value.attempt) &&
    typeof value.title === "string" &&
    SESSION_STATUSES.includes(value.status as WorkflowStepSession["status"]) &&
    typeof value.createdAt === "string" &&
    optionalString(value.finishedAt) &&
    (value.kind === undefined || value.kind === "answer") &&
    optionalLinks(value.research) &&
    optionalString(value.note)
  );
}

function isStoredLink(value: unknown): value is WorkflowResearchLink {
  if (!isRecord(value)) return false;
  const { answer } = value;
  return (
    typeof value.runId === "string" &&
    typeof value.question === "string" &&
    RESEARCH_STATUSES.includes(value.status as ResearchStatus) &&
    optionalString(value.result) &&
    (answer === undefined ||
      (isRecord(answer) &&
        ANSWER_STATES.includes(answer.state as ResearchAnswerState) &&
        optionalString(answer.turnId) &&
        optionalString(answer.messageId) &&
        optionalString(answer.text)))
  );
}

function optionalLinks(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(isStoredLink));
}

function optionalPartial(value: unknown): boolean {
  return value === undefined || value === "offered" || value === "accepted";
}

function optionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

function isStoredAttempt(value: unknown): value is WorkflowRunAttempt {
  return (
    isRecord(value) &&
    typeof value.occurrenceId === "string" &&
    optionalString(value.trigger) &&
    INPUT_STATES.includes(value.state as InputState) &&
    optionalString(value.reason) &&
    optionalString(value.endedAt) &&
    optionalString(value.replyMessageId) &&
    optionalString(value.requestId) &&
    (value.researchRunIds === undefined ||
      (Array.isArray(value.researchRunIds) &&
        value.researchRunIds.every((id) => typeof id === "string")))
  );
}

function isStoredRunInput(input: unknown): input is WorkflowRunInput {
  return (
    isRecord(input) &&
    typeof input.routineId === "string" &&
    typeof input.routineName === "string" &&
    nullableString(input.occurrenceId) &&
    // Only a source of a round waits for its occurrence; every other input has one.
    (input.occurrenceId !== null || input.state === "expected") &&
    optionalString(input.trigger) &&
    typeof input.botId === "string" &&
    INPUT_STATES.includes(input.state as InputState) &&
    optionalString(input.reason) &&
    optionalString(input.whoActs) &&
    typeof input.openedAt === "string" &&
    optionalString(input.triggeredAt) &&
    optionalString(input.deliveredAt) &&
    optionalString(input.endedAt) &&
    optionalString(input.turnId) &&
    optionalString(input.replyMessageId) &&
    optionalString(input.text) &&
    optionalLinks(input.research) &&
    optionalPartial(input.partial) &&
    (input.slot === undefined ||
      (isRecord(input.slot) &&
        typeof input.slot.identity === "string" &&
        typeof input.slot.at === "string")) &&
    (input.rerun === undefined ||
      (isRecord(input.rerun) &&
        typeof input.rerun.requestId === "string" &&
        typeof input.rerun.at === "string" &&
        optionalString(input.rerun.error))) &&
    (input.previous === undefined ||
      (Array.isArray(input.previous) && input.previous.every(isStoredAttempt))) &&
    optionalBoolean(input.afterDeadline) &&
    (input.afterRound === undefined ||
      input.afterRound === "closed" ||
      input.afterRound === "archived")
  );
}

function isStoredArrival(value: unknown): value is WorkflowRoundArrival {
  return (
    isRecord(value) &&
    typeof value.routineId === "string" &&
    typeof value.occurrenceId === "string" &&
    typeof value.identity === "string" &&
    typeof value.trigger === "string" &&
    typeof value.at === "string" &&
    ARRIVAL_REASONS.includes(value.why as WorkflowRoundArrival["why"])
  );
}

function isStoredRound(value: unknown): value is WorkflowRound {
  return (
    isRecord(value) &&
    typeof value.date === "string" &&
    typeof value.zone === "string" &&
    typeof value.opensAt === "string" &&
    typeof value.deadlineAt === "string" &&
    nullableString(value.cutAt) &&
    ROUND_STATUSES.includes(value.status as WorkflowRound["status"]) &&
    optionalString(value.closedAt) &&
    optionalString(value.reason) &&
    (value.gapDates === undefined ||
      (Array.isArray(value.gapDates) &&
        value.gapDates.every((date) => typeof date === "string"))) &&
    Array.isArray(value.extra) &&
    value.extra.every(isStoredArrival)
  );
}

function isStoredRun(value: unknown): value is WorkflowRun {
  if (!isRecord(value) || !Array.isArray(value.inputs) || !isRecord(value.step)) return false;
  const { inputs, step, result } = value;
  return (
    typeof value.id === "string" &&
    typeof value.workflowId === "string" &&
    typeof value.workflowName === "string" &&
    isVersion(value.version) &&
    typeof value.sourceKey === "string" &&
    inputs.length > 0 &&
    inputs.every(isStoredRunInput) &&
    // A run waits for the routines of its version, in the same order.
    inputs.length === value.version.inputs.length &&
    value.version.inputs.every(
      (input, index) => input.routineId === (inputs[index] as WorkflowRunInput).routineId,
    ) &&
    // Only a round has a source still expected.
    (value.round === undefined
      ? inputs.every((input) => input.state !== "expected")
      : isStoredRound(value.round)) &&
    typeof step.botId === "string" &&
    STEP_STATES.includes(step.state as StepState) &&
    isCount(step.attempt) &&
    nullableString(step.sessionId) &&
    nullableString(step.threadId) &&
    optionalString(step.queuedAt) &&
    optionalString(step.startedAt) &&
    optionalString(step.endedAt) &&
    optionalString(step.reason) &&
    optionalString(step.whoActs) &&
    (step.phase === undefined || step.phase === "answer") &&
    optionalPartial(step.partial) &&
    Array.isArray(value.sessions) &&
    value.sessions.every(isStoredSession) &&
    (result === null ||
      (isRecord(result) &&
        typeof result.text === "string" &&
        typeof result.at === "string" &&
        typeof result.sessionId === "string")) &&
    nullableString(value.emailKey) &&
    optionalString(value.emailHandedAt) &&
    typeof value.createdAt === "string"
  );
}
