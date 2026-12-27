import { randomUUID } from "node:crypto";
import {
  hasResearchContent,
  type ResearchBoard,
  type ResearchRun,
  researchCarryTexts,
} from "../shared/research";
import type { RoutineBoard } from "../shared/routines";
import { minuteOfDay } from "../shared/schedule-time";
import {
  canCloseRound,
  dueRound,
  RERUN_NOT_TRIGGERED,
  ROUND_CLOSED_BY_YOU,
  ROUND_MISSED_GRACE_MS,
  type RoundMeeting,
  type RoundSource,
  rerunSourceBlock,
  roundOfOccurrence,
  roundSourceIssue,
  slotOnReferenceDate,
} from "../shared/workflow-rounds";
import {
  activationBlock,
  allInputsCompleted,
  canRetryStep,
  canStopStep,
  continuePartialBlock,
  definitionOf,
  isMultiInput,
  isRunFinished,
  observingSince,
  partialOffered,
  RESEARCH_STEP_PARTIAL_WHO,
  RESEARCH_STEP_WHO,
  RESEARCH_STOPPED,
  retryStepBlock,
  reviewReason,
  roundSourceKey,
  routineSourceKey,
  runInputKey,
  sameDefinition,
  stepQueueOrder,
  stepResearch,
  stepSessionId,
  stepSessionPrompt,
  WORKFLOW_INPUTS_MAX,
  WORKFLOW_NAME_MAX,
  WORKFLOW_REQUEST_MAX,
  WORKFLOW_REVIEW_REASONS,
  type Workflow,
  type WorkflowBoard,
  type WorkflowDefinition,
  type WorkflowInputDefinition,
  type WorkflowPartialChoice,
  type WorkflowResearchLink,
  type WorkflowRound,
  type WorkflowRoundArrival,
  type WorkflowRoutineInfo,
  type WorkflowRun,
  type WorkflowRunInput,
  type WorkflowSaveInput,
  type WorkflowStepSession,
  workflowEmailKey,
} from "../shared/workflows";
import { isRecord } from "./protocol";
import { STEP_RETRY_WHO, type WorkflowStore, type WorkflowStoreState } from "./workflow-store";

/** Longest text of a session that delegated a research kept for the one that answers. */
const STEP_NOTE_MAX = 8_000;

/**
 * How a step session ended. A completed one without a text is a failure, unless it delegated a
 * research: then a later session of the same attempt answers.
 */
export type WorkflowStepOutcome =
  | { status: "completed"; text: string }
  | { status: "failed" | "interrupted"; reason: string };

/** Runs step sessions: one ephemeral session of the step agent per attempt. */
export interface WorkflowStepRunner {
  /**
   * Starts the session of one attempt and resolves once its turn started. The service calls it
   * once per attempt, after it persisted the attempt; a rejection fails the step.
   */
  start(input: { session: WorkflowStepSession; prompt: string }): Promise<{ threadId: string }>;
  /** Tells how a started session ended, once. */
  onEnded(listener: (sessionId: string, outcome: WorkflowStepOutcome) => void): void;
  /**
   * Stops the session of an attempt, started or still starting: its turn is asked to stop and the
   * session ends here at once, whether or not the provider ever answers.
   */
  interruptStep(sessionId: string): void;
}

/** What the workflow service needs to know about the things a workflow names. */
export interface WorkflowPorts {
  /** Whether a routine with this id exists now. */
  routineExists: (routineId: string) => boolean;
  /** Whether an agent with this id exists now. */
  botExists: (botId: string) => boolean;
  /**
   * A routine's name, schedule and end, or null when it does not exist: what a workflow that
   * waits for several routines checks. Without it such a workflow cannot be activated.
   */
  routineOf?: (routineId: string) => WorkflowRoutineInfo | null;
  /**
   * The routines, for "Run again" on a source of a round: their occurrences, and firing one by
   * hand with a request id the round recorded first. The workflow fires only on that click.
   */
  routines?: {
    board(): Pick<RoutineBoard, "routines" | "occurrences">;
    fire(routineId: string, requestId: string): Promise<unknown>;
  };
  /** Runs the steps. Without it a step stays queued. */
  steps?: WorkflowStepRunner;
  /**
   * The researches step sessions delegate, each with its originStepSessionId. Without it a step
   * that delegated is not told apart from any other.
   */
  research?: {
    board(): ResearchBoard;
    cancel(runId: string): Promise<unknown>;
  };
  /**
   * Deletes what is kept of these step sessions: their runs left the history. Best effort: a
   * failure here never fails, or undoes, the update that dropped the runs.
   */
  forgetSessions?: (sessionIds: string[]) => void | Promise<void>;
}

/** One occurrence of a routine, as the workflows that observe the routine see it. */
export interface WorkflowRunSource {
  routineId: string;
  routineName: string;
  occurrenceId: string;
  /**
   * The occurrence's identity (daily.<zone>.<date time>, manual.<requestId>…): what tells a
   * workflow that waits for several routines which round it belongs to. Without it the occurrence
   * fills no round.
   */
  identity?: string;
  trigger: string;
  /** The routine's agent. */
  botId: string;
  /** When the occurrence was created; one created before a workflow observed opens no run. */
  createdAt: string;
  /** When the routine's request entered its agent's queue, when known. */
  deliveredAt?: string | null;
}

/**
 * How the routine's turn for an occurrence ended, for the runs waiting on it. `research` replaces
 * the input's links: the researches the turn delegated, with what each left.
 */
export type WorkflowInputOutcome = { research?: WorkflowResearchLink[] } & (
  | { state: "completed"; text: string; replyMessageId: string; turnId: string | null }
  | { state: "failed"; reason: string; whoActs: string; turnId?: string | null }
  | {
      /** The research ended partial: the answer is kept, for the person to decide on. */
      state: "needs-review";
      reason: string;
      whoActs: string;
      text: string;
      replyMessageId: string;
      turnId?: string | null;
    }
);

/** Finished runs kept; older ones are dropped. A run still open is always kept. */
export const MAX_FINISHED_RUNS = 200;

export const STEP_AGENT_DELETED = "The agent this step asks was deleted before the step started.";
export const STEP_AGENT_DELETED_WAITING =
  "The agent this step asks was deleted while the step waited for its research.";
export const WORKFLOW_REMOVED = "The workflow was removed before this step started.";
export const STEP_NO_REPLY = "The agent finished the step without a reply.";
export const STEP_STOPPED = "You stopped this step. It left no result and sent no e-mail.";
const REVIEW_WHO =
  "You: fix the workflow and activate it. The routine's next reply starts a new run.";

export interface WorkflowServiceOptions {
  clock?: () => number;
  /** How often the rounds are moved along the clock (see tickRounds); 30 s by default. */
  roundTickMs?: number;
}

/** How often, by default, rounds open, are archived at their cut and show their deadline. */
export const ROUND_TICK_MS = 30_000;

const MAX_ID = 200;
export const STALE_REVISION_MESSAGE = "This workflow changed elsewhere. Reload before saving.";

/**
 * Workflows: what continues after a routine replies. This part owns the definitions: a draft the
 * person edits, the version Activate freezes, pause, and the review a deleted routine or agent
 * asks for. Electron-free; the clock and what exists are injected.
 */
export class WorkflowService {
  readonly #store: WorkflowStore;
  readonly #ports: WorkflowPorts;
  readonly #clock: () => number;
  readonly #listeners = new Set<(board: WorkflowBoard) => void>();
  readonly #completedListeners = new Set<(run: WorkflowRun) => void | Promise<void>>();
  readonly #tasks = new Set<Promise<unknown>>();
  /** Sessions of runs dropped from the history, until their folders are asked to be deleted. */
  #droppedSessions: string[] = [];
  #started = false;
  readonly #roundTickMs: number;
  #roundTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * Moments of open rounds already announced as passed: a deadline, a source's slot coming due, and
   * the end of its grace for a missed run (see roundMoments). Only a board event tells them.
   */
  readonly #passedMoments = new Set<string>();
  /** "Run again" requests whose routine is being fired now. */
  readonly #firing = new Set<string>();

  constructor(store: WorkflowStore, ports: WorkflowPorts, options: WorkflowServiceOptions = {}) {
    this.#store = store;
    this.#ports = ports;
    this.#clock = options.clock ?? Date.now;
    this.#roundTickMs = options.roundTickMs ?? ROUND_TICK_MS;
    ports.steps?.onEnded((sessionId, outcome) => {
      this.#track(this.#endStep(sessionId, outcome));
    });
  }

  /**
   * Called once for each run whose step completed, with its `result` set (and `emailKey` when its
   * version sends the result by e-mail). A listener that missed one finds it in completedRuns().
   */
  onRunCompleted(listener: (run: WorkflowRun) => void | Promise<void>): () => void {
    this.#completedListeners.add(listener);
    return () => this.#completedListeners.delete(listener);
  }

  /** The runs that have a result, oldest first. */
  completedRuns(): WorkflowRun[] {
    return structuredClone(this.#store.state.runs.filter((run) => run.result !== null));
  }

  /**
   * Records that the e-mail send of a run's result exists. Only then may the run leave the
   * history: a completed run that sends its result is kept until this was called for it.
   */
  async emailHandedOver(runId: string): Promise<void> {
    const pending = (run: WorkflowRun) => run.id === runId && !run.emailHandedAt;
    if (!this.#store.state.runs.some(pending)) return;
    const stamp = this.#stamp();
    await this.#store.update(
      (state) => {
        const run = state.runs.find(pending);
        if (!run) return false;
        run.emailHandedAt = stamp;
        this.#prune(state);
        return true;
      },
      (changed) => changed,
    );
    this.#forgetDropped();
  }

  /** The runs that wait for the reply of at least one of their routines, oldest first. */
  waitingRuns(): WorkflowRun[] {
    return structuredClone(this.#store.state.runs.filter(isWaitingForInput));
  }

  getRun(runId: string): WorkflowRun | null {
    const run = this.#store.state.runs.find((candidate) => candidate.id === runId);
    return run ? structuredClone(run) : null;
  }

  /** One step session and the run it belongs to, or null. */
  session(sessionId: string): { session: WorkflowStepSession; run: WorkflowRun } | null {
    for (const run of this.#store.state.runs) {
      const session = run.sessions.find((candidate) => candidate.id === sessionId);
      if (session) return structuredClone({ session, run });
    }
    return null;
  }

  /** Settles everything started so far (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.#tasks.size) await Promise.allSettled([...this.#tasks]);
  }

  onChanged(listener: (board: WorkflowBoard) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Call once the agents finished loading: before that the agent list is empty, and every
   * workflow would look like its agent was deleted. Applies what exists now.
   */
  async start(): Promise<void> {
    this.#started = true;
    await this.ownersChanged();
    // The round due now opens, and rounds whose cut passed while the app was closed are archived.
    // Nothing is caught up: no routine is triggered, and no older round opens.
    await this.tickRounds();
    await this.#reconcileReruns();
    // A research that ended while the app was closed, or with it, moves its step on now.
    await this.#reconcileStepResearch();
    if (!this.#roundTimer) {
      this.#roundTimer = setInterval(() => {
        void this.tickRounds().catch((error) =>
          console.error("Workflow round tick failed:", error),
        );
      }, this.#roundTickMs);
      this.#roundTimer.unref?.();
    }
    // Steps queued when the app closed run now. One that was working then shows as interrupted
    // (see WorkflowStore.load) and waits for the person.
    this.#pump();
  }

  /**
   * On quit: starts no further step and waits for the state being written. A step working now
   * is not waited for: its session ends with the provider, and it shows as interrupted next time.
   */
  async stop(): Promise<void> {
    this.#started = false;
    if (this.#roundTimer) clearInterval(this.#roundTimer);
    this.#roundTimer = null;
    await this.#store
      .update(
        () => undefined,
        () => false,
      )
      .catch(() => undefined);
  }

  /** Workflows and runs, newest first. */
  board(): WorkflowBoard {
    const state = this.#store.state;
    return structuredClone({
      workflows: [...state.workflows].reverse(),
      runs: [...state.runs].reverse(),
    });
  }

  get(id: string): Workflow | null {
    const workflow = this.#store.state.workflows.find((candidate) => candidate.id === id);
    return workflow ? structuredClone(workflow) : null;
  }

  /**
   * Creates a workflow as a draft, or saves the draft of an existing one. An unfinished
   * definition is accepted: only Activate requires it complete. The active version is untouched.
   */
  async save(input: WorkflowSaveInput): Promise<Workflow> {
    const { id, name, definition, expectedRevision } = validateSave(input);
    const stamp = this.#stamp();
    const saved = await this.#store.update((state) => {
      if (id === undefined) {
        const created: Workflow = {
          id: randomUUID(),
          name,
          revision: 1,
          draft: definition,
          active: null,
          paused: false,
          review: null,
          createdAt: stamp,
          updatedAt: stamp,
        };
        this.#applyReview(created, stamp);
        state.workflows.push(created);
        return structuredClone(created);
      }
      const workflow = requireWorkflow(state, id);
      if (workflow.revision !== expectedRevision) throw new Error(STALE_REVISION_MESSAGE);
      workflow.name = name;
      // Saving what is already active leaves no draft to activate.
      workflow.draft =
        workflow.active && sameDefinition(workflow.active, definition) ? null : definition;
      this.#touch(workflow, stamp);
      return structuredClone(workflow);
    });
    this.#changed();
    return saved;
  }

  /**
   * Freezes the draft as the next version and makes it the one that runs. Refused, with the
   * reason, when the routine or the agent is missing or the request is empty.
   */
  async activate(id: string, expectedRevision: number): Promise<Workflow> {
    requireId(id, "workflow id");
    const stamp = this.#stamp();
    const activated = await this.#store.update((state) => {
      const workflow = requireWorkflow(state, id);
      if (workflow.revision !== expectedRevision) throw new Error(STALE_REVISION_MESSAGE);
      if (!workflow.draft) throw new Error("This workflow has no changes to activate.");
      const blocked = activationBlock(workflow.draft, this.#ports, this.#clock());
      if (blocked) throw new Error(blocked);
      workflow.active = {
        ...definitionOf(workflow.draft),
        number: (workflow.active?.number ?? 0) + 1,
        activatedAt: stamp,
      };
      workflow.draft = null;
      // Activating is asking it to run: a paused workflow resumes on the new version.
      workflow.paused = false;
      this.#touch(workflow, stamp);
      return structuredClone(workflow);
    });
    this.#changed();
    return activated;
  }

  /** Drops the edits not activated. A workflow never activated has only its draft: remove it. */
  async discardDraft(id: string): Promise<Workflow> {
    requireId(id, "workflow id");
    const stamp = this.#stamp();
    const workflow = await this.#store.update((state) => {
      const found = requireWorkflow(state, id);
      if (!found.active) {
        throw new Error("This workflow was never activated. Remove it instead.");
      }
      if (found.draft) {
        found.draft = null;
        this.#touch(found, stamp);
      }
      return structuredClone(found);
    });
    this.#changed();
    return workflow;
  }

  /** Paused: no new run opens; a run already open goes on. */
  async setPaused(id: string, paused: boolean): Promise<Workflow> {
    requireId(id, "workflow id");
    if (typeof paused !== "boolean") throw new Error("Invalid pause value.");
    const stamp = this.#stamp();
    const workflow = await this.#store.update((state) => {
      const found = requireWorkflow(state, id);
      if (!found.active) throw new Error("Activate this workflow before pausing it.");
      if (found.paused !== paused) {
        found.paused = paused;
        // What the routine did while paused is not caught up.
        if (!paused) found.resumedAt = stamp;
        this.#touch(found, stamp);
      }
      return structuredClone(found);
    });
    this.#changed();
    return workflow;
  }

  /**
   * Removes the workflow. Its runs stay, with the name they ran under: one whose step has not
   * started ends here with the reason, and a step already working finishes.
   */
  async remove(id: string): Promise<WorkflowBoard> {
    requireId(id, "workflow id");
    const stamp = this.#stamp();
    await this.#store.update((state) => {
      const index = state.workflows.findIndex((candidate) => candidate.id === id);
      if (index < 0) throw new Error("Unknown workflow.");
      state.workflows.splice(index, 1);
      for (const run of state.runs) {
        if (run.workflowId === id) failUnstarted(run, WORKFLOW_REMOVED, undefined, stamp);
      }
      this.#prune(state);
    });
    this.#changed();
    return this.board();
  }

  /**
   * Opens one run per single-input workflow that observes the routine of this occurrence: active,
   * not paused, not asking for review, and observing since before the occurrence was created. A
   * workflow that already has a run for the occurrence gets no other, however often and in
   * whatever order this is called. A workflow that waits for several routines never opens a run
   * per occurrence: the occurrence fills the source of its round (see #roundArrivals), and only
   * then. Returns the runs opened, and the rounds filled, by this call.
   */
  async openRuns(source: WorkflowRunSource): Promise<WorkflowRun[]> {
    const sourceKey = routineSourceKey(source.routineId, source.occurrenceId);
    const created = Date.parse(source.createdAt);
    const eligible = (state: WorkflowStoreState) =>
      state.workflows.filter((workflow) => {
        if (!observesAlone(workflow.active?.inputs, source.routineId)) return false;
        const since = observingSince(workflow);
        if (since === null || !(created >= Date.parse(since))) return false;
        if (state.prunedThrough && !(created > Date.parse(state.prunedThrough))) return false;
        return !state.runs.some(
          (run) => run.workflowId === workflow.id && run.sourceKey === sourceKey,
        );
      });
    // The round of this occurrence may be due and not opened yet: the tick runs first.
    if (source.identity && this.#waitsInRounds(source.routineId)) await this.tickRounds();
    // The common case (no workflow observes this routine) writes nothing.
    if (
      !eligible(this.#store.state).length &&
      !roundArrivals(this.#store.state, source, this.#ports.routineOf).length
    ) {
      return [];
    }
    const stamp = this.#stamp();
    const now = this.#clock();
    const opened = await this.#store.update(
      (state) => {
        const runs: WorkflowRun[] = [];
        for (const workflow of eligible(state)) {
          if (!workflow.active) continue;
          const id = randomUUID();
          const run: WorkflowRun = {
            id,
            workflowId: workflow.id,
            workflowName: workflow.name,
            version: structuredClone(workflow.active),
            sourceKey,
            inputs: [
              {
                routineId: source.routineId,
                routineName: source.routineName,
                occurrenceId: source.occurrenceId,
                trigger: source.trigger,
                botId: source.botId,
                state: "waiting",
                triggeredAt: source.createdAt,
                openedAt: stamp,
                ...(source.deliveredAt ? { deliveredAt: source.deliveredAt } : {}),
              },
            ],
            step: {
              botId: workflow.active.step.botId,
              state: "pending",
              attempt: 0,
              sessionId: null,
              threadId: null,
            },
            sessions: [],
            result: null,
            emailKey: workflow.active.emailResult ? workflowEmailKey(workflow.id, id) : null,
            createdAt: stamp,
          };
          state.runs.push(run);
          runs.push(structuredClone(run));
        }
        let recorded = false;
        for (const { run, input, why } of roundArrivals(state, source, this.#ports.routineOf)) {
          if (why) {
            // The first valid occurrence of a source wins; a later one, or one reaching a round
            // that is over, is only recorded.
            run.round?.extra.push({
              routineId: source.routineId,
              occurrenceId: source.occurrenceId,
              identity: source.identity ?? "",
              trigger: source.trigger,
              at: stamp,
              why,
            });
            recorded = true;
            continue;
          }
          input.occurrenceId = source.occurrenceId;
          input.trigger = source.trigger;
          input.botId = source.botId;
          input.state = "waiting";
          input.triggeredAt = source.createdAt;
          input.openedAt = stamp;
          if (source.deliveredAt) input.deliveredAt = source.deliveredAt;
          else delete input.deliveredAt;
          if (run.round && Date.parse(run.round.deadlineAt) <= now) input.afterDeadline = true;
          runs.push(structuredClone(run));
        }
        return { runs, recorded };
      },
      ({ runs, recorded }) => runs.length > 0 || recorded,
    );
    if (opened.runs.length || opened.recorded) this.#changed();
    return opened.runs;
  }

  /**
   * Moves the rounds along the clock, for the workflows that wait for several routines: a round
   * open at its cut is archived (no step, no e-mail), and the round due now opens with every
   * source expected, recording as gaps the meeting dates before it that never had a round. A round
   * only opens for a workflow that observes now (active, not paused, not asking for review); one
   * already open goes on to its end on its version. Called on start, every ROUND_TICK_MS, when the
   * routines change and before an occurrence is matched to a round. Crossing a deadline, a source's
   * slot coming due and the end of its grace for a missed run change nothing stored: the board is
   * only sent again, so the round shows as incomplete and "Run again" is offered when it applies.
   */
  async tickRounds(): Promise<void> {
    if (!this.#started) return;
    // Time alone can call for review (a routine's schedule ended), and a workflow asking for
    // review opens no round.
    await this.#reviewChanged();
    const now = this.#clock();
    const routineOf = this.#ports.routineOf;
    let changed = false;
    if (hasRoundActions(roundActions(this.#store.state, now, routineOf))) {
      const stamp = new Date(now).toISOString();
      changed = await this.#store.update(
        (state) => {
          const actions = roundActions(state, now, routineOf);
          if (!hasRoundActions(actions)) return false;
          applyRoundActions(state, actions, stamp);
          this.#prune(state);
          return true;
        },
        (any) => any,
      );
    }
    const crossed = this.#noticeMoments(now);
    if (changed || crossed) this.#changed();
  }

  /**
   * True when a moment of an open round newly passed since the last look: what the round shows
   * then changes with no other event (incomplete, "Due at", Run again offered).
   */
  #noticeMoments(now: number): boolean {
    let crossed = false;
    const passed = new Set<string>();
    for (const run of this.#store.state.runs) {
      if (run.round?.status !== "open") continue;
      for (const [key, at] of roundMoments(run, this.#ports.routineOf)) {
        if (!(at <= now)) continue;
        passed.add(key);
        if (this.#passedMoments.has(key)) continue;
        this.#passedMoments.add(key);
        crossed = true;
      }
    }
    for (const key of this.#passedMoments) if (!passed.has(key)) this.#passedMoments.delete(key);
    return crossed;
  }

  /** True when a workflow that waits for several routines has this one among them. */
  #waitsInRounds(routineId: string): boolean {
    return this.#store.state.workflows.some(
      (workflow) =>
        workflow.active !== null &&
        isMultiInput(workflow.active) &&
        workflow.active.inputs.some((input) => input.routineId === routineId),
    );
  }

  /**
   * Records the researches the runs waiting for this occurrence depend on, without settling
   * them. Writes nothing when the links are the ones already there.
   */
  async linkResearch(sourceKey: string, links: WorkflowResearchLink[]): Promise<void> {
    const stored = JSON.stringify(links);
    const stale = (input: WorkflowRunInput) =>
      input.state === "waiting" &&
      runInputKey(input) === sourceKey &&
      JSON.stringify(input.research ?? []) !== stored;
    if (!this.#store.state.runs.some((run) => run.inputs.some(stale))) return;
    await this.#store.update((state) => {
      for (const input of state.runs.flatMap((run) => run.inputs)) {
        if (stale(input)) input.research = structuredClone(links);
      }
    });
    this.#changed();
  }

  /**
   * Records how the routine's turn ended on every run input still waiting for this occurrence
   * (`sourceKey` is the occurrence's key, routine.<routineId>.<occurrenceId>). An input already
   * settled keeps what it has. The reply that completes the last input of a run queues its step,
   * in the same write; anything else ends the input with the reason and who has to act, and the
   * step does not start. A partial research keeps its answer for the person to decide on (see
   * continuePartial).
   */
  async settleInput(sourceKey: string, outcome: WorkflowInputOutcome): Promise<void> {
    const waiting = (input: WorkflowRunInput) =>
      input.state === "waiting" && runInputKey(input) === sourceKey;
    if (!this.#store.state.runs.some((run) => run.inputs.some(waiting))) return;
    const stamp = this.#stamp();
    const settled = await this.#store.update(
      (state) => {
        let any = false;
        for (const run of state.runs) {
          const input = run.inputs.find(waiting);
          if (!input) continue;
          any = true;
          input.state = outcome.state;
          input.endedAt = stamp;
          if (outcome.turnId) input.turnId = outcome.turnId;
          if (outcome.research) input.research = structuredClone(outcome.research);
          if (outcome.state !== "failed") {
            input.text = outcome.text;
            input.replyMessageId = outcome.replyMessageId;
            // A reply to a round still open counts, even past its deadline. One to a round closed
            // or archived meanwhile is only recorded: it never fills the round.
            if (run.round?.status === "closed" || run.round?.status === "archived") {
              input.afterRound = run.round.status;
            } else if (run.round && Date.parse(run.round.deadlineAt) <= Date.parse(stamp)) {
              input.afterDeadline = true;
            }
          }
          if (outcome.state === "completed") releaseStep(run, stamp);
          else {
            input.reason = outcome.reason;
            input.whoActs = outcome.whoActs;
            if (outcome.state === "needs-review") input.partial = "offered";
          }
        }
        if (any) this.#prune(state);
        return any;
      },
      (any) => any,
    );
    if (!settled) return;
    this.#changed();
    this.#pump();
  }

  /**
   * "Continue with partial result": the person accepts what a partial research left, for one input
   * (`routineId`) or for the step (without it). The input then counts as replied and releases the
   * step like any other; the step answers with the partial research. Refused, with the reason,
   * when it is not offered: a second click finds it accepted (see continuePartialBlock).
   */
  async continuePartial(runId: string, routineId?: string): Promise<WorkflowRun> {
    requireId(runId, "run id");
    if (routineId !== undefined) requireId(routineId, "routine id");
    const stamp = this.#stamp();
    const run = await this.#store.update((state) => {
      const found = state.runs.find((candidate) => candidate.id === runId);
      if (!found) throw new Error("Unknown run.");
      const blocked = continuePartialBlock(found, routineId, state.workflows);
      if (blocked) throw new Error(blocked);
      const accept = (target: { partial?: WorkflowPartialChoice } & Partial<StopReason>) => {
        target.partial = "accepted";
        delete target.reason;
        delete target.whoActs;
      };
      if (routineId === undefined) {
        accept(found.step);
        found.step.state = "queued";
        found.step.phase = "answer";
        found.step.queuedAt = stamp;
        delete found.step.endedAt;
      } else {
        for (const input of found.inputs) {
          if (input.routineId !== routineId) continue;
          accept(input);
          input.state = "completed";
        }
        releaseStep(found, stamp);
      }
      return structuredClone(found);
    });
    this.#changed();
    this.#pump();
    return run;
  }

  /**
   * Runs a failed or interrupted step again, or one stopped on a partial research: a new attempt in a new session, with the same input
   * and the version the run started on. The routine is not triggered.
   */
  async retryStep(runId: string): Promise<WorkflowRun> {
    requireId(runId, "run id");
    const stamp = this.#stamp();
    const run = await this.#store.update((state) => {
      const found = state.runs.find((candidate) => candidate.id === runId);
      if (!found) throw new Error("Unknown run.");
      if (!canRetryStep(found)) throw new Error("This step cannot be retried.");
      // A removed workflow runs nothing more; one asking for review runs nothing until fixed.
      const blocked = retryStepBlock(found, state.workflows);
      if (blocked) throw new Error(blocked);
      found.step.state = "queued";
      found.step.queuedAt = stamp;
      found.step.threadId = null;
      delete found.step.phase;
      delete found.step.partial;
      delete found.step.startedAt;
      delete found.step.endedAt;
      delete found.step.reason;
      delete found.step.whoActs;
      return structuredClone(found);
    });
    this.#changed();
    this.#pump();
    return run;
  }

  /**
   * Closes a round still missing a reply after its deadline, without its step: no step runs and no
   * e-mail is sent. A reply that arrives later is only recorded. Refused for anything else.
   */
  async closeRound(runId: string): Promise<WorkflowRun> {
    requireId(runId, "run id");
    const stamp = this.#stamp();
    const now = this.#clock();
    const run = await this.#store.update((state) => {
      const found = state.runs.find((candidate) => candidate.id === runId);
      if (!found) throw new Error("Unknown run.");
      if (!found.round) throw new Error("Only a round of several routines can be closed.");
      if (!canCloseRound(found, now)) {
        throw new Error(
          found.round.status === "open"
            ? "This round can be closed once its deadline has passed."
            : "This round is no longer waiting.",
        );
      }
      found.round.status = "closed";
      found.round.closedAt = stamp;
      found.round.reason = ROUND_CLOSED_BY_YOU;
      const copy = structuredClone(found);
      this.#prune(state);
      return copy;
    });
    this.#changed();
    return run;
  }

  /**
   * "Run again" for one source of an open round: the person's explicit trigger of that routine,
   * which then counts for this round. The intent is written first, in one update: the attempt it
   * replaces moves to `previous`, the source is expected again, and the request id is recorded.
   * Only then is the routine fired, with that request id, so its occurrence (manual.<requestId>)
   * fills this source and no other. If firing fails, the reason is recorded and Run again is
   * offered again. Refused, with the reason, when the source cannot be run again (see
   * rerunSourceBlock): a second click while the first is on its way is refused there.
   */
  async rerunSource(runId: string, routineId: string): Promise<WorkflowRun> {
    requireId(runId, "run id");
    requireId(routineId, "routine id");
    const routines = this.#ports.routines;
    if (!this.#started || !routines) {
      throw new Error("Workflows are starting. Try again in a moment.");
    }
    const board = routines.board();
    const requestId = randomUUID();
    const stamp = this.#stamp();
    const now = this.#clock();
    await this.#store.update((state) => {
      const run = state.runs.find((candidate) => candidate.id === runId);
      if (!run) throw new Error("Unknown run.");
      const blocked = rerunSourceBlock(run, routineId, board, now);
      if (blocked) throw new Error(blocked);
      const input = run.inputs.find((candidate) => candidate.routineId === routineId);
      if (!input) throw new Error("This round does not wait for that routine.");
      if (input.occurrenceId !== null) {
        input.previous = [
          ...(input.previous ?? []),
          {
            occurrenceId: input.occurrenceId,
            ...(input.trigger ? { trigger: input.trigger } : {}),
            state: input.state,
            ...(input.reason ? { reason: input.reason } : {}),
            ...(input.endedAt ? { endedAt: input.endedAt } : {}),
            ...(input.replyMessageId ? { replyMessageId: input.replyMessageId } : {}),
            ...(input.rerun ? { requestId: input.rerun.requestId } : {}),
            ...(input.research?.length
              ? { researchRunIds: input.research.map((link) => link.runId) }
              : {}),
          },
        ];
      }
      input.occurrenceId = null;
      input.state = "expected";
      for (const field of [
        "trigger",
        "reason",
        "whoActs",
        "triggeredAt",
        "deliveredAt",
        "endedAt",
        "turnId",
        "replyMessageId",
        "text",
        "research",
        "partial",
        "afterDeadline",
        "afterRound",
      ] as const) {
        delete input[field];
      }
      input.rerun = { requestId, at: stamp };
    });
    this.#changed();
    this.#firing.add(requestId);
    try {
      await routines.fire(routineId, requestId);
    } catch (error) {
      await this.#store.update(
        (state) => {
          for (const run of state.runs) {
            const input = run.inputs.find((candidate) => candidate.rerun?.requestId === requestId);
            if (!input?.rerun || input.state !== "expected") continue;
            input.rerun.error = `Run again did not start: ${errorText(error)}`;
            return true;
          }
          return false;
        },
        (changed) => changed,
      );
      this.#changed();
      throw error;
    } finally {
      this.#firing.delete(requestId);
    }
    const run = this.getRun(runId);
    if (!run) throw new Error("Unknown run.");
    return run;
  }

  /**
   * On start: a "Run again" recorded before Bastion closed whose routine has no occurrence for it
   * was never triggered. It is marked so, and offered again; it is never fired by itself.
   */
  async #reconcileReruns(): Promise<void> {
    const routines = this.#ports.routines;
    if (!routines) return;
    const occurrences = new Set(
      routines.board().occurrences.map((item) => `${item.routineId} ${item.identity}`),
    );
    const lost = (input: WorkflowRunInput) =>
      input.state === "expected" &&
      input.rerun !== undefined &&
      !input.rerun.error &&
      !this.#firing.has(input.rerun.requestId) &&
      !occurrences.has(`${input.routineId} manual.${input.rerun.requestId}`);
    const open = (run: WorkflowRun) => run.round?.status === "open";
    if (!this.#store.state.runs.some((run) => open(run) && run.inputs.some(lost))) return;
    await this.#store.update((state) => {
      for (const run of state.runs) {
        if (!open(run)) continue;
        for (const input of run.inputs) {
          if (lost(input) && input.rerun) input.rerun.error = RERUN_NOT_TRIGGERED;
        }
      }
    });
    this.#changed();
  }

  /**
   * Stops the step working now, or waiting for a research it delegated, which is cancelled. It ends interrupted at once, even if the provider never answers:
   * no result, no e-mail, the next step queued for its agent starts, and the step can be retried.
   * This is not a cancellation of the run.
   */
  async stopStep(runId: string): Promise<WorkflowRun> {
    requireId(runId, "run id");
    const run = this.#store.state.runs.find((candidate) => candidate.id === runId);
    if (!run) throw new Error("Unknown run.");
    const sessionId = run.step.sessionId;
    if (!canStopStep(run) || !sessionId) throw new Error("This step is not working now.");
    if (run.step.state === "waiting-research") return await this.#stopWaitingStep(runId);
    try {
      this.#ports.steps?.interruptStep(sessionId);
    } catch (error) {
      console.error("Workflow step could not be interrupted:", error);
    }
    // The end is recorded here whatever the provider does; a later end of this session is ignored.
    await this.#endStep(sessionId, { status: "interrupted", reason: STEP_STOPPED });
    const stopped = this.getRun(runId);
    if (!stopped) throw new Error("Unknown run.");
    return stopped;
  }

  /** Its session already ended: only the step does, and the researches it waited for. */
  async #stopWaitingStep(runId: string): Promise<WorkflowRun> {
    const stamp = this.#stamp();
    const stopped = await this.#store.update((state) => {
      const found = state.runs.find((candidate) => candidate.id === runId);
      if (found?.step.state !== "waiting-research") {
        throw new Error("This step is not working now.");
      }
      stopStepOn(found, "interrupted", STEP_STOPPED, STEP_RETRY_WHO, stamp);
      const copy = structuredClone(found);
      this.#prune(state);
      return copy;
    });
    this.#changed();
    const links = new Set(stepResearch(stopped).map((link) => link.runId));
    this.#cancelResearch((run) => links.has(run.id));
    return this.getRun(runId) ?? stopped;
  }

  /**
   * Applies what exists now (call when routines or agents changed): a workflow whose active
   * version names a deleted routine or agent asks for review, and one whose names all exist
   * again stops asking. A draft that names something deleted asks for none: the active version
   * goes on, and the draft cannot be activated. Changes nothing, and tells no one, when nothing differs or
   * before start().
   */
  async ownersChanged(): Promise<void> {
    // The tick applies the reviews first; a routine's schedule may have changed, so the round due
    // now may differ.
    await this.tickRounds();
    await this.#reconcileStepResearch();
  }

  /**
   * Call when the research board changed: a step whose researches all ended goes on, or stops
   * with the reason.
   */
  researchChanged(): Promise<void> {
    const task = this.#reconcileStepResearch();
    this.#track(task);
    return task;
  }

  /**
   * Works out where every step waiting for its research stands, from the research board and the
   * stored links, and records it, however often it is called: once all of a step's researches
   * ended, the step is queued to answer with them, waits for the person to decide on a partial
   * one, or fails with the reason. A research the board no longer has counts as interrupted. A
   * step whose agent was deleted fails at once.
   */
  async #reconcileStepResearch(): Promise<void> {
    const research = this.#ports.research;
    if (!this.#started || !research) return;
    const waiting = (run: WorkflowRun) => run.step.state === "waiting-research";
    if (!this.#store.state.runs.some(waiting)) return;
    const stamp = this.#stamp();
    const orphaned: string[] = [];
    const changed = await this.#store.update(
      (state) => {
        const board = research.board();
        let any = false;
        for (const run of state.runs.filter(waiting)) {
          if (!this.#ports.botExists(run.step.botId)) {
            orphaned.push(...stepResearch(run).map((link) => link.runId));
            stopStepOn(run, "failed", STEP_AGENT_DELETED_WAITING, REVIEW_WHO, stamp);
            any = true;
          } else if (settleStepResearch(run, board, stamp)) any = true;
        }
        if (any) this.#prune(state);
        return any;
      },
      (any) => any,
    );
    if (!changed) return;
    this.#changed();
    this.#pump();
    this.#cancelResearch((run) => orphaned.includes(run.id));
  }

  /**
   * Cancels the researches still running among these; one that ended meanwhile is left as is. In
   * the background: a provider that never answers holds neither the step nor its agent's queue.
   */
  #cancelResearch(matches: (run: ResearchRun) => boolean): void {
    const research = this.#ports.research;
    if (!research) return;
    const running = () =>
      research.board().runs.filter((run) => run.status === "running" && matches(run));
    const cancel = async (id: string) => {
      try {
        await research.cancel(id);
      } catch (error) {
        if (running().some((run) => run.id === id)) {
          console.error("Workflow step research could not be cancelled:", error);
        }
      }
    };
    for (const { id } of running()) this.#track(cancel(id));
  }

  /**
   * Asks for review, or stops asking, where what exists now says so, and ends the runs whose step
   * has not started in a workflow that asks for review. Writes nothing when nothing differs.
   */
  async #reviewChanged(): Promise<void> {
    const differs = (workflow: Workflow) =>
      (this.#reviewOf(workflow) ?? null) !== (workflow.review?.reason ?? null);
    const inReview = (state: Readonly<WorkflowStoreState>) =>
      new Map(
        state.workflows.flatMap((workflow) =>
          workflow.review ? [[workflow.id, workflow.review.reason] as const] : [],
        ),
      );
    const stranded = (state: Readonly<WorkflowStoreState>) => {
      const reviews = inReview(state);
      return state.runs.some((run) => reviews.has(run.workflowId) && isUnstarted(run));
    };
    if (!this.#store.state.workflows.some(differs) && !stranded(this.#store.state)) return;
    const stamp = this.#stamp();
    const changed = await this.#store.update(
      (state) => {
        let any = false;
        for (const workflow of state.workflows) {
          if (!differs(workflow)) continue;
          // Not an edit: the revision stays, so a form open on this workflow still saves.
          this.#applyReview(workflow, stamp);
          any = true;
        }
        // A run whose step has not started cannot go on with a workflow that asks for review.
        const reviews = inReview(state);
        for (const run of state.runs) {
          const reason = reviews.get(run.workflowId);
          if (!reason) continue;
          if (failUnstarted(run, WORKFLOW_REVIEW_REASONS[reason], REVIEW_WHO, stamp)) any = true;
        }
        if (any) this.#prune(state);
        return any;
      },
      (any) => any,
    );
    if (changed) this.#changed();
  }

  /** Starts the next queued step of every agent that has no step working. */
  #pump(): void {
    if (!this.#started || !this.#ports.steps) return;
    this.#track(this.#startQueued());
  }

  async #startQueued(): Promise<void> {
    const steps = this.#ports.steps;
    if (!steps) return;
    const queued = (run: WorkflowRun) => run.step.state === "queued";
    if (!this.#store.state.runs.some(queued)) return;
    const stamp = this.#stamp();
    // The attempt and its session are persisted before the session is asked for: whatever
    // happens next, this attempt is never started twice.
    const claim = await this.#store.update(
      (state) => {
        const busy = new Set(
          state.runs
            .filter((run) => run.step.state === "starting" || run.step.state === "running")
            .map((run) => run.step.botId),
        );
        const starting: Array<{ run: WorkflowRun; session: WorkflowStepSession }> = [];
        let changed = false;
        const waiting = state.runs
          .filter(queued)
          .sort(
            (left, right) =>
              stepQueueOrder(left).localeCompare(stepQueueOrder(right)) ||
              left.id.localeCompare(right.id),
          );
        for (const run of waiting) {
          if (busy.has(run.step.botId)) continue;
          changed = true;
          if (!this.#ports.botExists(run.step.botId)) {
            run.step.state = "failed";
            run.step.reason =
              run.step.phase === "answer" ? STEP_AGENT_DELETED_WAITING : STEP_AGENT_DELETED;
            run.step.whoActs = REVIEW_WHO;
            run.step.endedAt = stamp;
            continue;
          }
          busy.add(run.step.botId);
          // The answer to a finished research is a second session of the same attempt.
          const kind = run.step.phase;
          const attempt = kind ? run.step.attempt : run.step.attempt + 1;
          const session: WorkflowStepSession = {
            id: stepSessionId(run.id, attempt, kind),
            runId: run.id,
            workflowId: run.workflowId,
            botId: run.step.botId,
            attempt,
            title: run.workflowName,
            status: "running",
            createdAt: stamp,
            ...(kind ? { kind } : {}),
          };
          run.step.state = "starting";
          run.step.attempt = attempt;
          run.step.sessionId = session.id;
          run.step.threadId = null;
          run.step.startedAt = stamp;
          delete run.step.endedAt;
          delete run.step.reason;
          delete run.step.whoActs;
          run.sessions.push(session);
          starting.push(structuredClone({ run, session }));
        }
        if (changed) this.#prune(state);
        return { starting, changed };
      },
      (result) => result.changed,
    );
    if (!claim.changed) return;
    this.#changed();
    for (const { run, session } of claim.starting) {
      this.#track(this.#launch(steps, run, session));
    }
  }

  async #launch(
    steps: WorkflowStepRunner,
    run: WorkflowRun,
    session: WorkflowStepSession,
  ): Promise<void> {
    let threadId: string;
    try {
      ({ threadId } = await steps.start({ session, prompt: stepSessionPrompt(run, session) }));
    } catch (error) {
      await this.#endStep(session.id, {
        status: "failed",
        reason: `The step session could not start: ${errorText(error)}`,
      });
      return;
    }
    // The session may have ended already (a turn can complete before its start is answered):
    // then the step is no longer starting, and only the thread it ran on is still recorded.
    const running = await this.#store.update(
      (state) => {
        const found = state.runs.find((candidate) => candidate.id === run.id);
        if (found?.step.sessionId !== session.id) return false;
        if (found.step.state === "starting") found.step.state = "running";
        else if (found.step.threadId !== null || found.step.state === "queued") return false;
        found.step.threadId = threadId;
        return true;
      },
      (changed) => changed,
    );
    if (running) this.#changed();
  }

  /**
   * Records how a step session ended, once; a second end for the same session changes nothing. A
   * session that completed after delegating a research leaves no result: the step waits for it,
   * its agent free for other steps. One that did not complete takes its researches with it.
   */
  async #endStep(sessionId: string, outcome: WorkflowStepOutcome): Promise<void> {
    const working = (run: WorkflowRun) =>
      run.step.sessionId === sessionId &&
      (run.step.state === "starting" || run.step.state === "running");
    if (!this.#store.state.runs.some(working)) return;
    const stamp = this.#stamp();
    const ended = await this.#store.update(
      (state) => {
        const run = state.runs.find(working);
        if (!run) return null;
        const links = outcome.status === "completed" ? this.#delegatedBy(sessionId) : [];
        const result: WorkflowStepOutcome =
          outcome.status === "completed" && !outcome.text.trim() && !links.length
            ? { status: "failed", reason: STEP_NO_REPLY }
            : outcome;
        run.step.state = result.status;
        run.step.endedAt = stamp;
        const session = run.sessions.find((candidate) => candidate.id === sessionId);
        if (session) {
          session.status = result.status;
          session.finishedAt = stamp;
        }
        if (result.status === "completed" && session && links.length) {
          const note = result.text.trim();
          run.step.state = "waiting-research";
          delete run.step.endedAt;
          session.research = links;
          if (note) session.note = note.slice(0, STEP_NOTE_MAX);
        } else if (result.status === "completed") {
          // The result and the step's end are one write: a completed step always has its result.
          run.result = { text: result.text, at: stamp, sessionId };
        } else {
          run.step.reason = result.reason;
          run.step.whoActs = STEP_RETRY_WHO;
        }
        const copy = structuredClone(run);
        this.#prune(state);
        return copy;
      },
      (run) => run !== null,
    );
    if (!ended) return;
    this.#changed();
    if (ended.step.state === "waiting-research") {
      // A research may have ended before the session did.
      await this.#reconcileStepResearch();
    } else if (!ended.result) {
      this.#cancelResearch((run) => run.originStepSessionId === sessionId);
    }
    if (ended.result) {
      for (const listener of this.#completedListeners) {
        try {
          const pending = listener(structuredClone(ended));
          if (pending) this.#track(Promise.resolve(pending));
        } catch (error) {
          console.error("Workflow result listener failed:", error);
        }
      }
    }
    this.#pump();
  }

  #track(task: Promise<unknown>): void {
    const tracked = task.catch((error) => console.error("Workflow run update failed:", error));
    this.#tasks.add(tracked);
    void tracked.finally(() => this.#tasks.delete(tracked));
  }

  /** The researches a step session delegated, oldest first. */
  #delegatedBy(sessionId: string): WorkflowResearchLink[] {
    return (this.#ports.research?.board().runs ?? [])
      .filter((run) => run.originStepSessionId === sessionId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((run) => ({ runId: run.id, question: run.question, status: run.status }));
  }

  /**
   * Only the active version can ask for review: it is what runs. A draft naming something
   * deleted stops nothing; activationBlock refuses to activate it, with the reason.
   */
  #reviewOf(workflow: Workflow) {
    return workflow.active ? reviewReason(workflow.active, this.#ports, this.#clock()) : null;
  }

  #applyReview(workflow: Workflow, stamp: string): void {
    if (!this.#started) return;
    const reason = this.#reviewOf(workflow);
    if (!reason) {
      // What the routine did while the workflow asked for review is not caught up.
      if (workflow.review) workflow.resumedAt = stamp;
      workflow.review = null;
    } else if (workflow.review?.reason !== reason) workflow.review = { reason, at: stamp };
  }

  #touch(workflow: Workflow, stamp: string): void {
    this.#applyReview(workflow, stamp);
    workflow.revision += 1;
    workflow.updatedAt = stamp;
  }

  #stamp(): string {
    return new Date(this.#clock()).toISOString();
  }

  #prune(state: WorkflowStoreState): void {
    for (const run of prune(state)) {
      this.#droppedSessions.push(...run.sessions.map((session) => session.id));
    }
  }

  /**
   * After the store write: asks for the sessions of dropped runs to be deleted. A session whose
   * run is still there (the write failed and the drop was undone) is kept.
   */
  #forgetDropped(): void {
    if (!this.#droppedSessions.length) return;
    const dropped = this.#droppedSessions.filter((id) => !this.session(id));
    this.#droppedSessions = [];
    const forget = this.#ports.forgetSessions;
    if (!forget || !dropped.length) return;
    this.#track(
      (async () => {
        try {
          await forget(dropped);
        } catch (error) {
          console.error("Workflow step sessions could not be deleted:", error);
        }
      })(),
    );
  }

  #changed(): void {
    this.#forgetDropped();
    if (!this.#listeners.size) return;
    const board = this.board();
    for (const listener of this.#listeners) listener(board);
  }
}

/** True while some input of the run still waits for its routine's reply. */
function isWaitingForInput(run: WorkflowRun): boolean {
  return run.inputs.some((input) => input.state === "waiting");
}

/**
 * True when these active inputs are exactly one, on this routine: a run opens per occurrence. A
 * workflow that waits for several routines collects their occurrences in rounds instead.
 */
function observesAlone(
  inputs: readonly WorkflowInputDefinition[] | undefined,
  routineId: string,
): boolean {
  return inputs?.length === 1 && inputs[0].routineId === routineId;
}

interface StopReason {
  reason: string;
  whoActs: string;
}

/**
 * Queues the step once every input has its reply, in the write that completed the last one: the
 * round is ready and its step queued, once. A round that is over never queues it.
 */
function releaseStep(run: WorkflowRun, stamp: string): void {
  if (!allInputsCompleted(run) || run.step.state !== "pending") return;
  if (run.round && run.round.status !== "open") return;
  if (run.round) run.round.status = "ready";
  run.step.state = "queued";
  run.step.queuedAt = stamp;
}

/** Ends a step without a result, with the reason and who has to act. */
function stopStepOn(
  run: WorkflowRun,
  state: "failed" | "interrupted" | "needs-review",
  reason: string,
  whoActs: string,
  stamp: string,
): void {
  run.step.state = state;
  run.step.reason = reason;
  run.step.whoActs = whoActs;
  run.step.endedAt = stamp;
}

/**
 * Updates the researches a waiting step depends on and, once all of them ended, the step: the
 * worst of them decides (cancelled, interrupted, partial, completed). What they left is frozen
 * with the decision. False when nothing changed.
 */
function settleStepResearch(run: WorkflowRun, board: ResearchBoard, stamp: string): boolean {
  const links = stepResearch(run);
  const found = links.map((link) => board.runs.find((item) => item.id === link.runId));
  let changed = false;
  links.forEach((link, index) => {
    const status = found[index]?.status ?? "interrupted";
    if (link.status === status) return;
    link.status = status;
    changed = true;
  });
  const has = (status: ResearchRun["status"]) => links.some((link) => link.status === status);
  if (has("running")) return changed;
  const researches = found.flatMap((item) => item ?? []);
  const bad = has("cancelled")
    ? RESEARCH_STOPPED.cancelled
    : has("interrupted") || !links.length
      ? RESEARCH_STOPPED.interrupted
      : has("partial") && !researches.some(hasResearchContent)
        ? RESEARCH_STOPPED.empty
        : null;
  if (bad) {
    stopStepOn(run, "failed", bad, RESEARCH_STEP_WHO, stamp);
    return true;
  }
  const results = researchCarryTexts(researches, board.revocations[run.step.botId] ?? []);
  links.forEach((link, index) => {
    link.result = results[index];
  });
  if (has("partial")) {
    stopStepOn(run, "needs-review", RESEARCH_STOPPED.partial, RESEARCH_STEP_PARTIAL_WHO, stamp);
    run.step.partial = "offered";
  } else {
    run.step.state = "queued";
    run.step.phase = "answer";
    run.step.queuedAt = stamp;
  }
  return true;
}

/**
 * True while the run's step has not started: a routine has not replied, or the step is queued. A
 * step queued to answer with its research did start: it finishes, as one that is working.
 */
function isUnstarted(run: WorkflowRun): boolean {
  if (run.round?.status === "open") return true;
  if (run.round && run.round.status !== "ready") return false;
  if (isWaitingForInput(run)) return true;
  return allInputsCompleted(run) && run.step.state === "queued" && !run.step.phase;
}

/** Ends a run whose step has not started, with the reason. False when the step did start. */
function failUnstarted(
  run: WorkflowRun,
  reason: string,
  whoActs: string | undefined,
  stamp: string,
): boolean {
  if (!isUnstarted(run)) return false;
  if (run.round?.status === "open") {
    // The round ends here without its step; a reply that comes later is only recorded.
    run.round.status = "closed";
    run.round.closedAt = stamp;
    run.round.reason = reason;
    return true;
  }
  if (isWaitingForInput(run)) {
    for (const input of run.inputs) {
      if (input.state !== "waiting") continue;
      input.state = "failed";
      input.reason = reason;
      if (whoActs) input.whoActs = whoActs;
      input.endedAt = stamp;
    }
    return true;
  }
  run.step.state = "failed";
  run.step.reason = reason;
  if (whoActs) run.step.whoActs = whoActs;
  run.step.endedAt = stamp;
  return true;
}

/** True while the person can still choose to go on with a partial research of this run. */
function awaitsPartialChoice(run: WorkflowRun): boolean {
  if (partialOffered(run)) return true;
  if (run.round && run.round.status !== "open") return false;
  return run.inputs.some((input) => partialOffered(run, input.routineId));
}

/** True for a finished run that may leave the history. */
function isPrunable(run: WorkflowRun): boolean {
  if (!isRunFinished(run)) return false;
  // Its result is still to be handed to the e-mail: dropping the run would lose that e-mail.
  return !(run.result && run.emailKey && !run.emailHandedAt);
}

/**
 * The newest run with a result of each workflow that still exists: its last complete result, kept
 * for Results. A removed workflow's runs age out of the history like any other finished run, so
 * removed workflows do not pile up kept results.
 */
function lastResults(state: Readonly<WorkflowStoreState>): Set<string> {
  const existing = new Set(state.workflows.map((workflow) => workflow.id));
  const newest = new Map<string, { id: string; at: string }>();
  for (const run of state.runs) {
    if (run.result === null || !existing.has(run.workflowId)) continue;
    const kept = newest.get(run.workflowId);
    if (!kept || run.result.at >= kept.at)
      newest.set(run.workflowId, { id: run.id, at: run.result.at });
  }
  return new Set([...newest.values()].map((kept) => kept.id));
}

/**
 * Keeps every open run, every completed run whose e-mail send is not known to exist yet, every run
 * of an existing workflow with a partial result the person has not decided on, the last
 * complete result of each existing workflow (however many runs other workflows or its incomplete
 * rounds add), and the newest MAX_FINISHED_RUNS of the other finished ones. Returns the runs
 * dropped.
 */
function prune(state: WorkflowStoreState): WorkflowRun[] {
  const last = lastResults(state);
  const existing = new Set(state.workflows.map((workflow) => workflow.id));
  const prunable = (run: WorkflowRun) =>
    isPrunable(run) &&
    !last.has(run.id) &&
    !(existing.has(run.workflowId) && awaitsPartialChoice(run));
  let finished = state.runs.filter(prunable).length;
  const dropped: WorkflowRun[] = [];
  if (finished <= MAX_FINISHED_RUNS) return dropped;
  state.runs = state.runs.filter((run) => {
    if (finished <= MAX_FINISHED_RUNS || !prunable(run)) return true;
    finished -= 1;
    if (!state.prunedThrough || run.createdAt > state.prunedThrough) {
      state.prunedThrough = run.createdAt;
    }
    dropped.push(run);
    return false;
  });
  return dropped;
}

/** One round to open: the meeting due now for a workflow, with the dates it missed. */
interface RoundOpening {
  workflow: Workflow;
  meeting: RoundMeeting;
  gapDates: string[];
  /** Per input, in order: the routine's name and agent now. */
  routines: Array<{ name: string; botId: string }>;
}

interface RoundActions {
  /** Open rounds to archive: their cut passed, or a newer round of their workflow opens. */
  archive: string[];
  open: RoundOpening[];
}

function hasRoundActions(actions: RoundActions): boolean {
  return actions.archive.length > 0 || actions.open.length > 0;
}

/** What the clock asks of the rounds now; reads the state only. */
function roundActions(
  state: Readonly<WorkflowStoreState>,
  now: number,
  routineOf: WorkflowPorts["routineOf"],
): RoundActions {
  const archive = new Set<string>();
  for (const run of state.runs) {
    const cut = run.round?.status === "open" ? run.round.cutAt : null;
    if (cut !== null && Date.parse(cut) <= now) archive.add(run.id);
  }
  const open: RoundOpening[] = [];
  for (const workflow of state.workflows) {
    let opening: RoundOpening | null = null;
    try {
      opening = dueOpening(state, workflow, now, routineOf);
    } catch (error) {
      // Settings this runtime cannot read (an unknown zone) stop this workflow's rounds only; it
      // asks for review (see reviewReason).
      console.error(`Workflow ${workflow.id}: its rounds cannot be worked out:`, error);
    }
    if (!opening) continue;
    open.push(opening);
    // One round at a time per workflow: the one still open is over.
    for (const run of state.runs) {
      if (run.workflowId === workflow.id && run.round?.status === "open") archive.add(run.id);
    }
  }
  return { archive: [...archive], open };
}

/**
 * The round a workflow should open now, or null: it observes, waits for several routines that
 * all still qualify, a round came due since it observes, and no round of that date (or a later
 * one) exists or was dropped from the history.
 */
function dueOpening(
  state: Readonly<WorkflowStoreState>,
  workflow: Workflow,
  now: number,
  routineOf: WorkflowPorts["routineOf"],
): RoundOpening | null {
  const version = workflow.active;
  if (!version || !isMultiInput(version) || !version.round || !routineOf) return null;
  const since = observingSince(workflow);
  if (since === null) return null;
  const sources: RoundSource[] = [];
  const routines: RoundOpening["routines"] = [];
  for (const { routineId } of version.inputs) {
    const routine = routineOf(routineId);
    // One that no longer qualifies asks for review (see reviewReason); nothing opens meanwhile.
    if (routine?.schedule?.kind !== "daily" || roundSourceIssue(routine, now)) {
      return null;
    }
    sources.push({ routineId, schedule: routine.schedule });
    routines.push({ name: routine.name, botId: routine.botId ?? "" });
  }
  const due = dueRound(sources, version.round, now, Date.parse(since));
  if (!due) return null;
  const meeting = due.round;
  const dates = new Set<string>();
  for (const run of state.runs) {
    if (run.workflowId === workflow.id && run.round) dates.add(run.round.date);
  }
  if ([...dates].some((date) => date >= meeting.date)) return null;
  // A round dropped from the history never opens again.
  if (state.prunedThrough && !(meeting.opensAt > Date.parse(state.prunedThrough))) return null;
  return {
    workflow,
    meeting,
    gapDates: due.earlier.filter((date) => !dates.has(date)),
    routines,
  };
}

function applyRoundActions(state: WorkflowStoreState, actions: RoundActions, stamp: string): void {
  const archive = new Set(actions.archive);
  for (const run of state.runs) {
    if (!archive.has(run.id) || run.round?.status !== "open") continue;
    run.round.status = "archived";
    run.round.closedAt = stamp;
  }
  for (const { workflow, meeting, gapDates, routines } of actions.open) {
    const version = workflow.active;
    if (!version?.round) continue;
    const id = randomUUID();
    const iso = (instant: number) => new Date(instant).toISOString();
    state.runs.push({
      id,
      workflowId: workflow.id,
      workflowName: workflow.name,
      version: structuredClone(version),
      sourceKey: roundSourceKey(meeting.date),
      inputs: version.inputs.map((input, index) => {
        const slot = meeting.slots[index];
        return {
          routineId: input.routineId,
          routineName: routines[index]?.name ?? "",
          occurrenceId: null,
          botId: routines[index]?.botId ?? "",
          state: "expected" as const,
          openedAt: stamp,
          ...(slot ? { slot: { identity: slot.identity, at: iso(slot.instant) } } : {}),
        };
      }),
      round: {
        date: meeting.date,
        zone: version.round.zone,
        opensAt: iso(meeting.opensAt),
        deadlineAt: iso(meeting.deadlineAt),
        cutAt: meeting.cutAt === null ? null : iso(meeting.cutAt),
        status: "open",
        ...(gapDates.length ? { gapDates } : {}),
        extra: [],
      },
      step: {
        botId: version.step.botId,
        state: "pending",
        attempt: 0,
        sessionId: null,
        threadId: null,
      },
      sessions: [],
      result: null,
      emailKey: version.emailResult ? workflowEmailKey(workflow.id, id) : null,
      createdAt: stamp,
    });
  }
}

interface RoundArrival {
  run: WorkflowRun;
  input: WorkflowRunInput;
  why: WorkflowRoundArrival["why"] | null;
}

/**
 * The rounds an occurrence reaches (matching rules 1 and 2), each with what it does there: fill
 * the source (why null), or only be recorded (why set). A daily slot reaches the round that
 * expects that very identity of its routine: the slot recorded when the round opened, or the one
 * the routine's schedule gives that date now (its time was changed meanwhile). Another daily slot
 * falling on a round's date (a clock change gave the routine two that day) is only recorded there
 * ("other-slot"). A manual occurrence reaches the source whose "Run again" asked for it. Anything
 * else, and an occurrence a round already saw, reaches none.
 */
function roundArrivals(
  state: Readonly<WorkflowStoreState>,
  source: WorkflowRunSource,
  routineOf: WorkflowPorts["routineOf"],
): RoundArrival[] {
  const identity = source.identity;
  if (!identity) return [];
  const found: RoundArrival[] = [];
  for (const run of state.runs as WorkflowRun[]) {
    const round = run.round;
    const input = round && run.inputs.find((candidate) => candidate.routineId === source.routineId);
    if (!round || !input) continue;
    const reruns = new Set(run.inputs.flatMap((candidate) => candidate.rerun?.requestId ?? []));
    let where: ReturnType<typeof roundOfOccurrence>;
    try {
      where = roundOfOccurrence(
        { routineId: source.routineId, identity },
        run.inputs.map((candidate) => candidate.routineId),
        round.zone,
        reruns,
      );
    } catch {
      // A zone this runtime cannot read: the occurrence reaches no round of it.
      continue;
    }
    if (!where) continue;
    let other = false;
    if (where.kind === "rerun") {
      if (input.rerun?.requestId !== where.requestId) continue;
    } else if (!expectsSlot(round, input, where.identity, routineOf)) {
      if (where.date !== round.date) continue;
      other = true;
    }
    const seen =
      input.occurrenceId === source.occurrenceId ||
      input.previous?.some((attempt) => attempt.occurrenceId === source.occurrenceId) ||
      round.extra.some((arrival) => arrival.occurrenceId === source.occurrenceId);
    if (seen) continue;
    const why = other
      ? "other-slot"
      : round.status !== "open"
        ? round.status
        : input.state === "expected"
          ? null
          : "source-filled";
    found.push({ run, input, why });
  }
  return found;
}

/**
 * The moments at which an open round shows otherwise with nothing stored changing, each with its
 * key: its deadline, and for each source not arrived yet its slot's time (Scheduled → Due) and the
 * end of the grace after it (Due → missed, Run again offered). The slot is the one recorded and,
 * when the routine's time changed since, the one its schedule gives the round's date now.
 */
function roundMoments(
  run: WorkflowRun,
  routineOf: WorkflowPorts["routineOf"],
): Array<[string, number]> {
  const round = run.round;
  if (!round) return [];
  const moments: Array<[string, number]> = [[`${run.id} deadline`, Date.parse(round.deadlineAt)]];
  for (const input of run.inputs) {
    if (input.state !== "expected" || !input.slot || input.rerun) continue;
    const slots = new Map([[input.slot.identity, Date.parse(input.slot.at)]]);
    const schedule = routineOf?.(input.routineId)?.schedule;
    if (schedule?.kind === "daily") {
      try {
        const current = slotOnReferenceDate(
          { routineId: input.routineId, schedule },
          round.date,
          round.zone,
        );
        if (current) slots.set(current.identity, current.instant);
      } catch {
        // A zone this runtime cannot read: only the recorded slot.
      }
    }
    for (const [identity, at] of slots) {
      const key = `${run.id} ${input.routineId} ${identity}`;
      moments.push([`${key} due`, at], [`${key} grace`, at + ROUND_MISSED_GRACE_MS]);
    }
  }
  return moments;
}

/** True when a round expects this daily slot identity of a source (see roundArrivals). */
function expectsSlot(
  round: WorkflowRound,
  input: WorkflowRunInput,
  identity: string,
  routineOf: WorkflowPorts["routineOf"],
): boolean {
  if (input.slot?.identity === identity) return true;
  const schedule = routineOf?.(input.routineId)?.schedule;
  if (schedule?.kind !== "daily") return false;
  try {
    const current = slotOnReferenceDate(
      { routineId: input.routineId, schedule },
      round.date,
      round.zone,
    );
    return current?.identity === identity;
  } catch {
    return false;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requireWorkflow(state: WorkflowStoreState, id: string): Workflow {
  const workflow = state.workflows.find((candidate) => candidate.id === id);
  if (!workflow) throw new Error("Unknown workflow.");
  return workflow;
}

function requireId(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_ID) {
    throw new Error(`The ${label} is required.`);
  }
  return value;
}

/** An id a draft may leave unset. */
function optionalId(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > MAX_ID) throw new Error(`Invalid ${label}.`);
  return value.trim();
}

/**
 * A definition from the renderer. A draft may leave ids unset, repeat a routine or miss its round
 * settings: activationBlock refuses to activate it, with the reason. Round settings are kept only
 * with two or more inputs, so a single-input definition stays what it was in phase 01.
 */
function validateDefinition(value: unknown): WorkflowDefinition {
  if (!isRecord(value) || !Array.isArray(value.inputs) || !isRecord(value.step)) {
    throw new Error("Invalid workflow.");
  }
  if (
    !value.inputs.length ||
    !value.inputs.every((input) => isRecord(input) && input.kind === "routine-result")
  ) {
    throw new Error("A workflow uses the results of routines.");
  }
  if (value.inputs.length > WORKFLOW_INPUTS_MAX) {
    throw new Error(`A workflow waits for at most ${WORKFLOW_INPUTS_MAX} routines.`);
  }
  const inputs = (value.inputs as Record<string, unknown>[]).map((input) => ({
    kind: "routine-result" as const,
    routineId: optionalId(input.routineId, "routine"),
  }));
  let round: WorkflowDefinition["round"];
  if (inputs.length > 1 && value.round !== undefined) {
    if (
      !isRecord(value.round) ||
      typeof value.round.zone !== "string" ||
      value.round.zone.length > MAX_ID ||
      typeof value.round.deadline !== "string" ||
      (value.round.deadline !== "" && Number.isNaN(minuteOfDay(value.round.deadline)))
    ) {
      throw new Error("Invalid round settings.");
    }
    round = { zone: value.round.zone.trim(), deadline: value.round.deadline };
  }
  if (value.step.kind !== "ask-agent") throw new Error("A workflow has one “Ask the agent” step.");
  if (typeof value.step.request !== "string") throw new Error("Invalid request.");
  const request = value.step.request.trim();
  if (request.length > WORKFLOW_REQUEST_MAX) throw new Error("The request is too long.");
  if (typeof value.emailResult !== "boolean") throw new Error("Invalid e-mail option.");
  return {
    inputs,
    step: { kind: "ask-agent", botId: optionalId(value.step.botId, "agent"), request },
    emailResult: value.emailResult,
    ...(round ? { round } : {}),
  };
}

function validateSave(input: unknown): WorkflowSaveInput {
  if (!isRecord(input)) throw new Error("Invalid workflow.");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) throw new Error("The name is required.");
  if (name.length > WORKFLOW_NAME_MAX) throw new Error("The name is too long.");
  const definition = validateDefinition(input.definition);
  if (input.id === undefined) return { name, definition };
  const id = requireId(input.id, "workflow id");
  if (typeof input.expectedRevision !== "number" || !Number.isInteger(input.expectedRevision)) {
    throw new Error("Invalid workflow revision.");
  }
  return { id, name, definition, expectedRevision: input.expectedRevision };
}
