import type { WorkflowService } from "../backend/workflow-service";
import { type ConversationSnapshot, IPC_CHANNELS } from "../shared/ipc";
import type { WorkflowSaveInput } from "../shared/workflows";

type Handler = (...arguments_: unknown[]) => unknown;

export interface WorkflowIpcDependencies {
  /** Registers a renderer-trusted handler (handleTrusted in the app). */
  handle: (channel: string, handler: Handler) => void;
  service: Pick<
    WorkflowService,
    | "board"
    | "save"
    | "activate"
    | "discardDraft"
    | "setPaused"
    | "remove"
    | "retryStep"
    | "stopStep"
    | "closeRound"
    | "rerunSource"
    | "continuePartial"
  >;
  /** The chat of one step session. */
  session: (sessionId: string) => Promise<ConversationSnapshot>;
}

const MAX_ID = 200;

export function registerWorkflowHandlers(deps: WorkflowIpcDependencies): void {
  const { handle, service } = deps;
  handle(IPC_CHANNELS.workflowsBoard, () => service.board());
  handle(IPC_CHANNELS.workflowsSave, (input) => service.save(requireSaveInput(input)));
  handle(IPC_CHANNELS.workflowsActivate, (id, expectedRevision) =>
    service.activate(requireId(id, "workflowId"), requireRevision(expectedRevision)),
  );
  handle(IPC_CHANNELS.workflowsDiscardDraft, (id) =>
    service.discardDraft(requireId(id, "workflowId")),
  );
  handle(IPC_CHANNELS.workflowsSetPaused, (id, paused) => {
    if (typeof paused !== "boolean") throw new Error("paused must be true or false.");
    return service.setPaused(requireId(id, "workflowId"), paused);
  });
  handle(IPC_CHANNELS.workflowsRemove, (id) => service.remove(requireId(id, "workflowId")));
  handle(IPC_CHANNELS.workflowsRetryStep, (runId) => service.retryStep(requireId(runId, "runId")));
  handle(IPC_CHANNELS.workflowsStopStep, (runId) => service.stopStep(requireId(runId, "runId")));
  handle(IPC_CHANNELS.workflowsCloseRound, (runId) =>
    service.closeRound(requireId(runId, "runId")),
  );
  handle(IPC_CHANNELS.workflowsRerunSource, (runId, routineId) =>
    service.rerunSource(requireId(runId, "runId"), requireId(routineId, "routineId")),
  );
  // Without a routine it is the step's partial result.
  handle(IPC_CHANNELS.workflowsContinuePartial, (runId, routineId) =>
    service.continuePartial(
      requireId(runId, "runId"),
      routineId === undefined ? undefined : requireId(routineId, "routineId"),
    ),
  );
  handle(IPC_CHANNELS.workflowsSession, (sessionId) =>
    deps.session(requireId(sessionId, "sessionId")),
  );
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_ID) {
    throw new Error(`${field} is required.`);
  }
  return value;
}

function requireRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error("expectedRevision is required.");
  }
  return value;
}

/** The outer shape only; the service validates the name and the definition. */
function requireSaveInput(value: unknown): WorkflowSaveInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid workflow.");
  }
  const input = value as Record<string, unknown>;
  const definition = input.definition;
  if (typeof definition !== "object" || definition === null || Array.isArray(definition)) {
    throw new Error("Invalid workflow.");
  }
  if (input.id === undefined || input.id === null) {
    return {
      name: input.name as string,
      definition: definition as WorkflowSaveInput["definition"],
    };
  }
  return {
    id: requireId(input.id, "workflowId"),
    name: input.name as string,
    definition: definition as WorkflowSaveInput["definition"],
    expectedRevision: requireRevision(input.expectedRevision),
  };
}
