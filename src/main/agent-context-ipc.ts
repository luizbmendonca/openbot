import type { AgentContextService } from "../backend/agent-context-service";
import type { ContextNoteInput } from "../shared/agent-context";
import { IPC_CHANNELS } from "../shared/ipc";

type Handler = (...arguments_: unknown[]) => unknown;

export interface AgentContextIpcDependencies {
  /** Registers a renderer-trusted handler (handleTrusted in the app). */
  handle: (channel: string, handler: Handler) => void;
  service: Pick<AgentContextService, "get" | "addNote" | "updateNote" | "remove">;
}

const MAX_ID = 200;

/** Every change of a context comes from here, by the person's own hand. */
export function registerAgentContextHandlers(deps: AgentContextIpcDependencies): void {
  const { handle, service } = deps;
  handle(IPC_CHANNELS.agentContextGet, (conversationId) =>
    service.get(requireId(conversationId, "conversationId")),
  );
  handle(IPC_CHANNELS.agentContextAddNote, (ownerId, note) =>
    service.addNote(requireId(ownerId, "ownerId"), requireNote(note)),
  );
  handle(IPC_CHANNELS.agentContextUpdateNote, (ownerId, noteId, note) =>
    service.updateNote(
      requireId(ownerId, "ownerId"),
      requireId(noteId, "noteId"),
      requireNote(note),
    ),
  );
  handle(IPC_CHANNELS.agentContextRemove, (ownerId, itemId) =>
    service.remove(requireId(ownerId, "ownerId"), requireId(itemId, "itemId")),
  );
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_ID) {
    throw new Error(`${field} is required.`);
  }
  return value;
}

/** Its shape only: the store says which limit a note passes. */
function requireNote(value: unknown): ContextNoteInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid note.");
  }
  const { title, text } = value as Record<string, unknown>;
  if (typeof title !== "string" || typeof text !== "string") throw new Error("Invalid note.");
  return { title, text };
}
