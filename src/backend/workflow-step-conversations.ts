import type { ConversationMessage, ConversationSnapshot } from "../shared/ipc";
import { stepSessionPrompt, type WorkflowRun, type WorkflowStepSession } from "../shared/workflows";
import {
  applyAgentDelta,
  applyAgentItem,
  applyToolItem,
  normalizeCompletionStatus,
  upsertToolMessage,
} from "./conversation-snapshots";
import type { ThreadItem } from "./protocol";
import {
  boundChildSnapshot,
  MAX_CHILD_MESSAGES,
  type ResearchConversationStore,
} from "./research-store";

/** Events for the renderer: a whole step chat (throttled) or streamed text. */
export type WorkflowSessionEvent =
  | { type: "workflow-session-changed"; sessionId: string; snapshot: ConversationSnapshot }
  | {
      type: "workflow-session-delta";
      sessionId: string;
      messageId: string;
      delta: string;
      createdAt: string;
      revision: number;
    };

/** What the chats need from the workflow service: the session and the run it belongs to. */
export interface WorkflowSessionSource {
  session: (sessionId: string) => { session: WorkflowStepSession; run: WorkflowRun } | null;
}

/** Where the step chats are kept, under userData. */
export const WORKFLOW_SESSIONS_FOLDER = ["workflows", "sessions"] as const;
export const STEP_CONVERSATION_THROTTLE_MS = 100;

/** Message id of the request that opens a step chat. */
export function stepRequestMessageId(sessionId: string): string {
  return `${sessionId}:request`;
}

/**
 * The chats of workflow step sessions, kept by the app (a step's thread is ephemeral and is never
 * read back from the provider): one live snapshot per session in memory, saved under
 * userData/workflows/sessions/<sessionId>/conversation.json, and sent to the renderer as events.
 * The shared reducers fill them the same way as an agent's conversation, so a step can be
 * followed live and read again after a restart. Nothing here touches an agent's own conversation.
 */
export class WorkflowStepConversations {
  readonly #store: ResearchConversationStore | null;
  readonly #sessions: WorkflowSessionSource;
  readonly #throttleMs: number;
  readonly #live = new Map<string, ConversationSnapshot>();
  readonly #listeners = new Set<(event: WorkflowSessionEvent) => void>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    store: ResearchConversationStore | null,
    sessions: WorkflowSessionSource,
    options: { throttleMs?: number } = {},
  ) {
    this.#store = store;
    this.#sessions = sessions;
    this.#throttleMs = options.throttleMs ?? STEP_CONVERSATION_THROTTLE_MS;
  }

  onEvent(listener: (event: WorkflowSessionEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Opens the chat of a step session with what the step is sent. */
  begin(session: WorkflowStepSession, text: string): void {
    if (this.#live.has(session.id)) return;
    const snapshot = openingSnapshot(session, text);
    this.#live.set(session.id, snapshot);
    this.#changed(session.id, snapshot);
  }

  setThread(sessionId: string, threadId: string): void {
    this.#update(sessionId, (snapshot) => {
      snapshot.threadId = threadId;
      snapshot.revision += 1;
    });
  }

  turnStarted(sessionId: string, turnId: string): void {
    this.#update(sessionId, (snapshot) => {
      snapshot.activeTurnId = turnId;
      const request = snapshot.messages.find(
        (message) => message.id === stepRequestMessageId(sessionId),
      );
      if (request && !request.turnId) request.turnId = turnId;
      snapshot.revision += 1;
    });
  }

  /** An item/started or item/completed of the step: agent text or a tool step. */
  applyItem(sessionId: string, item: ThreadItem, turnId: string, completed: boolean): void {
    this.#update(sessionId, (snapshot) => {
      if (!applyAgentItem(snapshot, item, turnId, completed)) {
        applyToolItem(snapshot, item, turnId, completed);
      }
    });
  }

  /** Streamed agent text: sent at once as a delta; the snapshot follows throttled. */
  applyDelta(sessionId: string, itemId: string, turnId: string, delta: string): void {
    const snapshot = this.#live.get(sessionId);
    if (!snapshot) return;
    const message = applyAgentDelta(snapshot, itemId, turnId, delta);
    this.#emit({
      type: "workflow-session-delta",
      sessionId,
      messageId: itemId,
      delta,
      createdAt: message.createdAt,
      revision: snapshot.revision,
    });
    this.#persist(sessionId, snapshot);
  }

  /** A tool step the app itself handled (same id as the provider's item, when it has one). */
  recordTool(
    sessionId: string,
    id: string,
    turnId: string,
    text: string,
    completed: boolean,
  ): void {
    this.#update(sessionId, (snapshot) => {
      upsertToolMessage(snapshot, id, turnId, text, completed);
    });
  }

  /** A note from the app in the step chat (an error, a refused delegation). */
  recordNotice(sessionId: string, id: string, text: string, turnId?: string): void {
    this.#update(sessionId, (snapshot) => {
      if (snapshot.messages.some((message) => message.id === id)) return;
      snapshot.messages.push({
        id,
        ...(turnId ? { turnId } : {}),
        author: "system",
        text,
        createdAt: new Date().toISOString(),
        status: "completed",
        itemType: "notice",
      });
      snapshot.revision += 1;
    });
  }

  /** The step's turn ended: streaming messages take the turn's status. Saved at once. */
  turnEnded(sessionId: string, turnId: string, status: string): void {
    this.#update(sessionId, (snapshot) => {
      if (snapshot.activeTurnId === turnId) snapshot.activeTurnId = null;
      for (const message of snapshot.messages) {
        if (message.turnId === turnId && message.status === "streaming") {
          message.status = normalizeCompletionStatus(status);
        }
      }
      snapshot.revision += 1;
    });
    this.#flushSession(sessionId);
  }

  /**
   * The final reply of a turn in a live step chat: its last assistant message that is not
   * commentary and has text. Null when the turn left none.
   */
  finalReply(sessionId: string, turnId: string): string | null {
    const snapshot = this.#live.get(sessionId);
    if (!snapshot) return null;
    for (let index = snapshot.messages.length - 1; index >= 0; index -= 1) {
      const message = snapshot.messages[index];
      if (
        message?.author === "assistant" &&
        message.turnId === turnId &&
        message.itemType !== "commentary" &&
        message.itemType !== "tool" &&
        message.text.trim()
      ) {
        return message.text;
      }
    }
    return null;
  }

  /** The session ended for good: nothing streams any more. Saved at once, then dropped from memory. */
  finish(sessionId: string): void {
    this.#update(sessionId, (snapshot) => {
      endStreaming(snapshot);
      snapshot.revision += 1;
    });
    this.#flushSession(sessionId);
    this.#live.delete(sessionId);
  }

  /**
   * The chat of a step session: live, else as saved, else just what the step was sent. One that
   * is not live cannot be running: nothing in it streams.
   */
  async read(sessionId: string): Promise<ConversationSnapshot> {
    const live = this.#live.get(sessionId);
    if (live) return structuredClone(live);
    const found = this.#sessions.session(sessionId);
    if (!found) throw new Error("Step session not found.");
    const saved =
      (await this.#store?.read(sessionId)) ??
      openingSnapshot(found.session, stepSessionPrompt(found.run, found.session));
    endStreaming(saved);
    return saved;
  }

  /**
   * Deletes the saved chats of these sessions: their runs left the history. One failing never
   * stops the others, and nothing is thrown.
   */
  async forget(sessionIds: string[]): Promise<void> {
    for (const sessionId of sessionIds) {
      const timer = this.#timers.get(sessionId);
      if (timer) clearTimeout(timer);
      this.#timers.delete(sessionId);
      this.#live.delete(sessionId);
      try {
        await this.#store?.remove(sessionId);
      } catch (error) {
        console.error("Workflow step conversation could not be deleted:", error);
      }
    }
  }

  /** Saves every chat now (on quit). */
  async flush(): Promise<void> {
    for (const [sessionId, timer] of this.#timers) {
      clearTimeout(timer);
      this.#timers.delete(sessionId);
      const snapshot = this.#live.get(sessionId);
      if (snapshot) this.#emitChanged(sessionId, snapshot);
    }
    await this.#store?.flush();
  }

  #update(sessionId: string, change: (snapshot: ConversationSnapshot) => void): void {
    const snapshot = this.#live.get(sessionId);
    if (!snapshot) return;
    change(snapshot);
    if (snapshot.messages.length > MAX_CHILD_MESSAGES) {
      snapshot.messages.splice(0, snapshot.messages.length - MAX_CHILD_MESSAGES);
    }
    this.#changed(sessionId, snapshot);
  }

  #changed(sessionId: string, snapshot: ConversationSnapshot): void {
    this.#persist(sessionId, snapshot);
    if (this.#timers.has(sessionId)) return;
    const timer = setTimeout(() => {
      this.#timers.delete(sessionId);
      const current = this.#live.get(sessionId);
      if (current) this.#emitChanged(sessionId, current);
    }, this.#throttleMs);
    timer.unref?.();
    this.#timers.set(sessionId, timer);
  }

  #persist(sessionId: string, snapshot: ConversationSnapshot): void {
    try {
      this.#store?.schedule(sessionId, snapshot);
    } catch (error) {
      console.error("Workflow step conversation could not be saved:", error);
    }
  }

  /** Sends the snapshot now and saves it now. */
  #flushSession(sessionId: string): void {
    const timer = this.#timers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.#timers.delete(sessionId);
    const snapshot = this.#live.get(sessionId);
    if (snapshot) this.#emitChanged(sessionId, snapshot);
    void this.#store?.flush(sessionId);
  }

  #emitChanged(sessionId: string, snapshot: ConversationSnapshot): void {
    this.#emit({
      type: "workflow-session-changed",
      sessionId,
      snapshot: boundChildSnapshot(structuredClone(snapshot)),
    });
  }

  #emit(event: WorkflowSessionEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error("Workflow step conversation listener failed:", error);
      }
    }
  }
}

function openingSnapshot(session: WorkflowStepSession, text: string): ConversationSnapshot {
  const request: ConversationMessage = {
    id: stepRequestMessageId(session.id),
    author: "user",
    text,
    createdAt: session.createdAt,
    status: "completed",
  };
  return {
    botId: session.botId,
    threadId: null,
    activeTurnId: null,
    revision: 1,
    messages: [request],
  };
}

function endStreaming(snapshot: ConversationSnapshot): void {
  snapshot.activeTurnId = null;
  for (const message of snapshot.messages) {
    if (message.status === "streaming") message.status = "interrupted";
  }
}
