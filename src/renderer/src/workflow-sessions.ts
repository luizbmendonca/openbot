import { type ChildChatStore, createChildChatStore } from "./research-conversations";

/** The chats of workflow step sessions, by session id, kept live from their events. */
export type WorkflowSessionStore = ChildChatStore;

export function createWorkflowSessionStore(): WorkflowSessionStore {
  return createChildChatStore({
    read: (sessionId) => window.openbot.workflows.session(sessionId),
    snapshotOf: (event) =>
      event.type === "workflow-session-changed"
        ? { id: event.sessionId, snapshot: event.snapshot }
        : null,
    deltaOf: (event) =>
      event.type === "workflow-session-delta"
        ? {
            id: event.sessionId,
            messageId: event.messageId,
            delta: event.delta,
            createdAt: event.createdAt,
            revision: event.revision,
          }
        : null,
    loadError: "Could not load the step session.",
  });
}
