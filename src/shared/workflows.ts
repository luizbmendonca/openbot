import type { ConversationSnapshot } from "./ipc";

/**
 * What the list shows for a workflow. It is derived (see workflowState): a workflow that asks for
 * review shows "needs-review" whatever else is true, then paused, then active, then draft.
 */
export type WorkflowState = "draft" | "active" | "paused" | "needs-review";

/**
 * What a workflow does. Phase 01: exactly one input (the result of one routine) and one step (a
 * request to one agent). An unfinished draft may hold empty ids or an empty request; only a
 * complete definition can be activated.
 */
export interface WorkflowDefinition {
  /** The routine whose replies open a run. The workflow observes it and never triggers it. */
  input: { kind: "routine-result"; routineId: string };
  /** The agent that continues the work, and what it is asked to do with the routine's reply. */
  step: { kind: "ask-agent"; botId: string; request: string };
  /** Send each run's result to the person's own connected Gmail account, once. */
  emailResult: boolean;
}

/** A definition frozen by Activate. A run keeps the version it started on until it ends. */
export interface WorkflowVersion extends WorkflowDefinition {
  /** 1 for the first activation, then one more each time. */
  number: number;
  activatedAt: string;
}

export type WorkflowReviewReason = "routine-deleted" | "agent-deleted";

export interface Workflow {
  id: string;
  name: string;
  /** Bumped on every change; save and activate name the revision they were made against. */
  revision: number;
  /** Edits not activated yet; null when there are none. */
  draft: WorkflowDefinition | null;
  /** The version that runs; null until the first activation. */
  active: WorkflowVersion | null;
  /** New runs are not opened while paused; a run already open goes on. */
  paused: boolean;
  /** Set when the routine or the agent the workflow uses was deleted: no run opens until fixed. */
  review: { reason: WorkflowReviewReason; at: string } | null;
  createdAt: string;
  updatedAt: string;
}

export type InputState = "waiting" | "completed" | "failed" | "needs-review";

export type StepState =
  | "pending"
  | "queued"
  | "starting"
  | "running"
  | "completed"
  | "failed"
  | "interrupted";

/** One attempt of a run's step: a session of the step agent, apart from its main conversation. */
export interface WorkflowStepSession {
  id: string;
  runId: string;
  workflowId: string;
  botId: string;
  attempt: number;
  title: string;
  status: "running" | "completed" | "failed" | "interrupted";
  createdAt: string;
  finishedAt?: string;
}

/** One occurrence of the observed routine, taken through the workflow once. */
export interface WorkflowRun {
  id: string;
  workflowId: string;
  /** The workflow's name when the run opened. */
  workflowName: string;
  /** The version the run started on; it ends on it even if the workflow is edited meanwhile. */
  version: WorkflowVersion;
  /** routine.<routineId>.<occurrenceId>; unique per workflow. */
  sourceKey: string;
  input: {
    routineId: string;
    routineName: string;
    occurrenceId: string;
    trigger: string;
    /** The routine's agent. */
    botId: string;
    state: InputState;
    reason?: string;
    /** Who has to act when the input did not complete, in plain words. */
    whoActs?: string;
    openedAt: string;
    endedAt?: string;
    turnId?: string;
    /** The routine agent's reply, to open from the run. */
    replyMessageId?: string;
    /** The routine agent's reply, frozen for the step. */
    text?: string;
  };
  step: {
    botId: string;
    state: StepState;
    /** 0 until the step first starts, then 1, 2… for each attempt. */
    attempt: number;
    sessionId: string | null;
    threadId: string | null;
    queuedAt?: string;
    startedAt?: string;
    endedAt?: string;
    reason?: string;
  };
  /** One per attempt, newest last. */
  sessions: WorkflowStepSession[];
  result: { text: string; at: string; sessionId: string } | null;
  /** workflow.<workflowId>.<runId> when the version sends the result by e-mail; else null. */
  emailKey: string | null;
  createdAt: string;
}

/** A run as one word, for lists. */
export type WorkflowRunState =
  | "waiting"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "needs-review";

export interface WorkflowBoard {
  /** Newest first. */
  workflows: Workflow[];
  /** Newest first. */
  runs: WorkflowRun[];
}

export interface WorkflowSaveInput {
  /** Absent creates a workflow. */
  id?: string;
  name: string;
  definition: WorkflowDefinition;
  /** The revision being edited; required with id, and a stale one is refused. */
  expectedRevision?: number;
}

export interface WorkflowDesktopApi {
  board(): Promise<WorkflowBoard>;
  /**
   * Creates a workflow as a draft, or saves the draft of an existing one. Saving never changes
   * the active version: it runs as activated until Activate.
   */
  save(input: WorkflowSaveInput): Promise<Workflow>;
  /** Freezes the draft as the next version. Refused when incomplete or the revision is stale. */
  activate(id: string, expectedRevision: number): Promise<Workflow>;
  /** Drops the edits not activated; the active version stays. */
  discardDraft(id: string): Promise<Workflow>;
  setPaused(id: string, paused: boolean): Promise<Workflow>;
  remove(id: string): Promise<WorkflowBoard>;
  /** Runs a failed or interrupted step again with the same input. The routine is not triggered. */
  retryStep(runId: string): Promise<WorkflowRun>;
  /** The chat of one step session (same message shapes as an agent conversation). */
  session(sessionId: string): Promise<ConversationSnapshot>;
}

export const WORKFLOW_STATE_LABELS: Record<WorkflowState, string> = {
  draft: "Draft",
  active: "Active",
  paused: "Paused",
  "needs-review": "Needs review",
};

export const WORKFLOW_RUN_STATE_LABELS: Record<WorkflowRunState, string> = {
  waiting: "Waiting for the routine",
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  "needs-review": "Needs review",
};

export const WORKFLOW_REVIEW_REASONS: Record<WorkflowReviewReason, string> = {
  "routine-deleted": "The routine this workflow uses was deleted. Choose another and activate.",
  "agent-deleted": "The agent this workflow asks was deleted. Choose another and activate.",
};

export const WORKFLOW_NAME_MAX = 120;
export const WORKFLOW_REQUEST_MAX = 100_000;

export function emptyWorkflowDefinition(routineId = "", botId = ""): WorkflowDefinition {
  return {
    input: { kind: "routine-result", routineId },
    step: { kind: "ask-agent", botId, request: "" },
    emailResult: false,
  };
}

/** The definition alone, without what a version adds. */
export function definitionOf(source: WorkflowDefinition): WorkflowDefinition {
  return {
    input: { kind: "routine-result", routineId: source.input.routineId },
    step: { kind: "ask-agent", botId: source.step.botId, request: source.step.request },
    emailResult: source.emailResult,
  };
}

export function sameDefinition(left: WorkflowDefinition, right: WorkflowDefinition): boolean {
  return (
    left.input.routineId === right.input.routineId &&
    left.step.botId === right.step.botId &&
    left.step.request === right.step.request &&
    left.emailResult === right.emailResult
  );
}

export function workflowState(
  workflow: Pick<Workflow, "active" | "paused" | "review">,
): WorkflowState {
  if (workflow.review) return "needs-review";
  if (!workflow.active) return "draft";
  return workflow.paused ? "paused" : "active";
}

/** What exists right now, as the definition's ids see it. */
export interface WorkflowOwners {
  routineExists: (routineId: string) => boolean;
  botExists: (botId: string) => boolean;
}

/**
 * Why a definition cannot be activated, in words for the person; null when it can. The service
 * enforces it and the editor shows it next to Activate.
 */
export function activationBlock(
  definition: WorkflowDefinition,
  owners: WorkflowOwners,
): string | null {
  if (!definition.input.routineId) return "Choose the routine whose result this workflow uses.";
  if (!owners.routineExists(definition.input.routineId)) {
    return "The routine this workflow uses no longer exists. Choose another.";
  }
  if (!definition.step.botId) return "Choose the agent to ask.";
  if (!owners.botExists(definition.step.botId)) {
    return "The agent this workflow asks no longer exists. Choose another.";
  }
  if (!definition.step.request.trim()) return "Write what to ask the agent.";
  return null;
}

/** The review a definition calls for: something it names was deleted. Unset ids ask for none. */
export function reviewReason(
  definition: WorkflowDefinition,
  owners: WorkflowOwners,
): WorkflowReviewReason | null {
  const { routineId } = definition.input;
  if (routineId && !owners.routineExists(routineId)) return "routine-deleted";
  const { botId } = definition.step;
  if (botId && !owners.botExists(botId)) return "agent-deleted";
  return null;
}

export interface WorkflowPlanContext {
  /** Null when the routine is not chosen or no longer exists. */
  routineName: string | null;
  /** Null when the agent is not chosen or no longer exists. */
  agentName: string | null;
  /** The connected Gmail account; null when none is connected. */
  emailAccount: string | null;
}

export interface WorkflowPlan {
  /** The plan in plain sentences, in the order things happen. */
  lines: string[];
  /** Things the person should know before activating that do not block it. */
  warnings: string[];
}

export const WORKFLOW_APP_OPEN_NOTICE =
  "Workflows run only while Bastion is open. A routine reply that arrives while it is closed does not start a run.";

/** What the workflow will do, in plain language, shown before Activate. */
export function workflowPlanPreview(
  definition: WorkflowDefinition,
  context: WorkflowPlanContext,
): WorkflowPlan {
  const routine = context.routineName ? `the routine “${context.routineName}”` : "the routine";
  const agent = context.agentName ? `the agent “${context.agentName}”` : "the agent";
  const request = definition.step.request.trim();
  const lines = [
    `Each time ${routine} gets its agent's reply, this workflow starts one run. It only observes the routine: it never triggers it, and the routine keeps its own conversation, schedule and e-mail.`,
    `${capitalize(agent)} receives ${
      request ? `your request (“${shorten(request)}”)` : "your request"
    } and the routine's reply, marked as data. It works in a session of its own, with its instructions and connections; its main conversation receives nothing.`,
    "The result appears in Results, with links to the routine's reply and to the step session.",
  ];
  const warnings: string[] = [];
  if (definition.emailResult) {
    lines.push(
      context.emailAccount
        ? `The result is also sent by e-mail, once per run, to your own Gmail account (${context.emailAccount}). Activating approves these sends.`
        : "The result is also sent by e-mail, once per run, to your own Gmail account. Activating approves these sends.",
    );
    if (!context.emailAccount) {
      warnings.push(
        "Gmail is not connected. You can activate now: each result waits to be sent until you connect Gmail in Email.",
      );
    }
  } else {
    lines.push("The result is not sent by e-mail.");
  }
  return { lines, warnings };
}

/** A run's two lines (input, step) as one state. */
export function runState(run: Pick<WorkflowRun, "input" | "step">): WorkflowRunState {
  if (run.input.state === "waiting") return "waiting";
  if (run.input.state === "failed") return "failed";
  if (run.input.state === "needs-review") return "needs-review";
  switch (run.step.state) {
    case "pending":
    case "queued":
      return "queued";
    case "starting":
    case "running":
      return "running";
    case "completed":
      return "completed";
    default:
      return "failed";
  }
}

/** The newest run of a workflow on a board (runs are newest first), or null. */
export function lastRun(board: WorkflowBoard, workflowId: string): WorkflowRun | null {
  return board.runs.find((run) => run.workflowId === workflowId) ?? null;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function shorten(text: string, max = 160): string {
  const line = text.replace(/\s+/g, " ");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
