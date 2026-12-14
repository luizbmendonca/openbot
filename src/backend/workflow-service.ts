import { randomUUID } from "node:crypto";
import {
  activationBlock,
  definitionOf,
  reviewReason,
  sameDefinition,
  WORKFLOW_NAME_MAX,
  WORKFLOW_REQUEST_MAX,
  type Workflow,
  type WorkflowBoard,
  type WorkflowDefinition,
  type WorkflowRun,
  type WorkflowSaveInput,
} from "../shared/workflows";
import { isRecord } from "./protocol";
import type { WorkflowStore, WorkflowStoreState } from "./workflow-store";

/** What the workflow service needs to know about the things a workflow names. */
export interface WorkflowPorts {
  /** Whether a routine with this id exists now. */
  routineExists: (routineId: string) => boolean;
  /** Whether an agent with this id exists now. */
  botExists: (botId: string) => boolean;
}

export interface WorkflowServiceOptions {
  clock?: () => number;
}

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
  #started = false;

  constructor(store: WorkflowStore, ports: WorkflowPorts, options: WorkflowServiceOptions = {}) {
    this.#store = store;
    this.#ports = ports;
    this.#clock = options.clock ?? Date.now;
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
      const blocked = activationBlock(workflow.draft, this.#ports);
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
        this.#touch(found, stamp);
      }
      return structuredClone(found);
    });
    this.#changed();
    return workflow;
  }

  /** Removes the workflow. Its past runs stay, with the name they ran under. */
  async remove(id: string): Promise<WorkflowBoard> {
    requireId(id, "workflow id");
    await this.#store.update((state) => {
      const index = state.workflows.findIndex((candidate) => candidate.id === id);
      if (index < 0) throw new Error("Unknown workflow.");
      state.workflows.splice(index, 1);
    });
    this.#changed();
    return this.board();
  }

  /** Runs a failed or interrupted step again. Steps do not run yet in this build. */
  async retryStep(runId: string): Promise<WorkflowRun> {
    requireId(runId, "run id");
    throw new Error("This step cannot be retried.");
  }

  /**
   * Applies what exists now (call when routines or agents changed): a workflow whose active
   * version or draft names a deleted routine or agent asks for review, and one whose names all
   * exist again stops asking. Changes nothing, and tells no one, when nothing differs or
   * before start().
   */
  async ownersChanged(): Promise<void> {
    if (!this.#started) return;
    const differs = (workflow: Workflow) =>
      (this.#reviewOf(workflow) ?? null) !== (workflow.review?.reason ?? null);
    if (!this.#store.state.workflows.some(differs)) return;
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
        return any;
      },
      (any) => any,
    );
    if (changed) this.#changed();
  }

  /** The active version decides first: it is what runs. */
  #reviewOf(workflow: Workflow) {
    return (
      (workflow.active ? reviewReason(workflow.active, this.#ports) : null) ??
      (workflow.draft ? reviewReason(workflow.draft, this.#ports) : null)
    );
  }

  #applyReview(workflow: Workflow, stamp: string): void {
    if (!this.#started) return;
    const reason = this.#reviewOf(workflow);
    if (!reason) workflow.review = null;
    else if (workflow.review?.reason !== reason) workflow.review = { reason, at: stamp };
  }

  #touch(workflow: Workflow, stamp: string): void {
    this.#applyReview(workflow, stamp);
    workflow.revision += 1;
    workflow.updatedAt = stamp;
  }

  #stamp(): string {
    return new Date(this.#clock()).toISOString();
  }

  #changed(): void {
    if (!this.#listeners.size) return;
    const board = this.board();
    for (const listener of this.#listeners) listener(board);
  }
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

function validateDefinition(value: unknown): WorkflowDefinition {
  if (!isRecord(value) || !isRecord(value.input) || !isRecord(value.step)) {
    throw new Error("Invalid workflow.");
  }
  if (value.input.kind !== "routine-result") {
    throw new Error("A workflow uses the result of one routine.");
  }
  if (value.step.kind !== "ask-agent") throw new Error("A workflow has one “Ask the agent” step.");
  if (typeof value.step.request !== "string") throw new Error("Invalid request.");
  const request = value.step.request.trim();
  if (request.length > WORKFLOW_REQUEST_MAX) throw new Error("The request is too long.");
  if (typeof value.emailResult !== "boolean") throw new Error("Invalid e-mail option.");
  return {
    input: { kind: "routine-result", routineId: optionalId(value.input.routineId, "routine") },
    step: { kind: "ask-agent", botId: optionalId(value.step.botId, "agent"), request },
    emailResult: value.emailResult,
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
