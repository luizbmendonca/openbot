import { basename } from "node:path";
import type { AgentContextService, ContextFileSource } from "../backend/agent-context-service";
import type { AddContextFilesResult, ContextNoteInput } from "../shared/agent-context";
import { IPC_CHANNELS } from "../shared/ipc";

type Handler = (...arguments_: unknown[]) => unknown;

export interface AgentContextIpcDependencies {
  /** Registers a renderer-trusted handler (handleTrusted in the app). */
  handle: (channel: string, handler: Handler) => void;
  service: Pick<
    AgentContextService,
    | "get"
    | "addNote"
    | "updateNote"
    | "remove"
    | "addFiles"
    | "describeFile"
    | "filePath"
    | "acceptSuggestion"
    | "dismissSuggestion"
  >;
  /** Lets the person pick files; none when they cancel. */
  chooseFiles: () => Promise<string[]>;
  /** Opens a file in its app; resolves to an error text, empty when it opened. */
  openPath: (path: string) => Promise<string>;
}

const MAX_ID = 200;
const MAX_PATH = 4_096;
/** Per drop; far above what a context can hold. */
const MAX_DROPPED = 200;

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
  handle(IPC_CHANNELS.agentContextChooseFiles, async (ownerId): Promise<AddContextFilesResult> => {
    const owner = requireId(ownerId, "ownerId");
    const paths = await deps.chooseFiles();
    return service.addFiles(
      owner,
      paths.map((path) => ({ name: basename(path), path })),
    );
  });
  handle(IPC_CHANNELS.agentContextAddFiles, (ownerId, files) =>
    service.addFiles(requireId(ownerId, "ownerId"), requireFiles(files)),
  );
  handle(IPC_CHANNELS.agentContextDescribeFile, (ownerId, fileId, description) => {
    if (typeof description !== "string") throw new Error("Invalid description.");
    return service.describeFile(
      requireId(ownerId, "ownerId"),
      requireId(fileId, "fileId"),
      description,
    );
  });
  handle(IPC_CHANNELS.agentContextOpenFile, async (ownerId, fileId) => {
    const path = await service.filePath(requireId(ownerId, "ownerId"), requireId(fileId, "fileId"));
    const error = await deps.openPath(path);
    if (error) throw new Error(error);
  });
  handle(IPC_CHANNELS.agentContextRemove, (ownerId, itemId) =>
    service.remove(requireId(ownerId, "ownerId"), requireId(itemId, "itemId")),
  );
  handle(IPC_CHANNELS.agentContextAcceptSuggestion, (suggestionId, note) =>
    service.acceptSuggestion(requireId(suggestionId, "suggestionId"), requireNote(note)),
  );
  handle(IPC_CHANNELS.agentContextDismissSuggestion, (suggestionId) =>
    service.dismissSuggestion(requireId(suggestionId, "suggestionId")),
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

function requireFiles(value: unknown): ContextFileSource[] {
  if (!Array.isArray(value)) throw new Error("Invalid files.");
  if (value.length > MAX_DROPPED) throw new Error(`Add at most ${MAX_DROPPED} files at a time.`);
  return value.map((file: unknown) => {
    const { name, path } = (typeof file === "object" && file !== null ? file : {}) as Record<
      string,
      unknown
    >;
    if (typeof name !== "string" || typeof path !== "string" || path.length > MAX_PATH) {
      throw new Error("Invalid files.");
    }
    return { name: name.slice(0, MAX_ID), path };
  });
}
