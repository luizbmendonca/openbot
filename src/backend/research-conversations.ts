import type { ConversationMessage, ConversationSnapshot } from "../shared/ipc";
import { type ResearchRun, researchResultText } from "../shared/research";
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

/** Events for the renderer: a whole child snapshot (throttled) or streamed text. */
export type ResearchConversationEvent =
  | { type: "research-conversation-changed"; runId: string; snapshot: ConversationSnapshot }
  | {
      type: "research-conversation-delta";
      runId: string;
      messageId: string;
      delta: string;
      createdAt: string;
      revision: number;
    };

/** What the conversations need from the research service. */
export interface ResearchRunSource {
  get: (runId: string) => ResearchRun | null;
  revokedUrls: (botId: string) => string[];
}

export const CHILD_CONVERSATION_THROTTLE_MS = 100;
export const RESEARCH_RESULT_ITEM_TYPE = "research-result";

/** Message id of the question that opens a child chat. */
export function childRequestMessageId(runId: string): string {
  return `${runId}:request`;
}

/** Message id of the result at the end of a child chat. */
export function childResultMessageId(runId: string): string {
  return `${runId}:result`;
}

/**
 * The research child chats, kept by the app (not read back from the provider): one live snapshot
 * per run in memory, saved to the ResearchConversationStore, and sent to the renderer as events.
 * The shared reducers fill them the same way as an agent's conversation.
 */
export class ResearchConversations {
  readonly #store: ResearchConversationStore | null;
  readonly #runs: ResearchRunSource;
  readonly #throttleMs: number;
  readonly #live = new Map<string, ConversationSnapshot>();
  readonly #listeners = new Set<(event: ResearchConversationEvent) => void>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    store: ResearchConversationStore | null,
    runs: ResearchRunSource,
    options: { throttleMs?: number } = {},
  ) {
    this.#store = store;
    this.#runs = runs;
    this.#throttleMs = options.throttleMs ?? CHILD_CONVERSATION_THROTTLE_MS;
  }

  onEvent(listener: (event: ResearchConversationEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Opens the child chat of a run with its question (the child's first turn text). */
  begin(run: ResearchRun, text: string): void {
    if (this.#live.has(run.id)) return;
    const snapshot: ConversationSnapshot = {
      botId: run.botId,
      threadId: run.childThreadId,
      activeTurnId: null,
      revision: 1,
      messages: [
        {
          id: childRequestMessageId(run.id),
          author: "user",
          source: "agent",
          senderBotId: run.botId,
          text,
          createdAt: run.createdAt,
          status: "completed",
        },
      ],
    };
    this.#live.set(run.id, snapshot);
    this.#changed(run.id, snapshot);
  }

  setThread(runId: string, threadId: string): void {
    this.#update(runId, (snapshot) => {
      snapshot.threadId = threadId;
      snapshot.revision += 1;
    });
  }

  turnStarted(runId: string, turnId: string): void {
    this.#update(runId, (snapshot) => {
      snapshot.activeTurnId = turnId;
      const request = snapshot.messages.find(
        (message) => message.id === childRequestMessageId(runId),
      );
      if (request && !request.turnId) request.turnId = turnId;
      snapshot.revision += 1;
    });
  }

  /** An item/started or item/completed of the child: agent text or a tool step. */
  applyItem(runId: string, item: ThreadItem, turnId: string, completed: boolean): void {
    this.#update(runId, (snapshot) => {
      if (!applyAgentItem(snapshot, item, turnId, completed)) {
        applyToolItem(snapshot, item, turnId, completed);
      }
    });
  }

  /** Streamed agent text: sent at once as a delta; the snapshot follows throttled. */
  applyDelta(runId: string, itemId: string, turnId: string, delta: string): void {
    const snapshot = this.#live.get(runId);
    if (!snapshot) return;
    const message = applyAgentDelta(snapshot, itemId, turnId, delta);
    this.#emit({
      type: "research-conversation-delta",
      runId,
      messageId: itemId,
      delta,
      createdAt: message.createdAt,
      revision: snapshot.revision,
    });
    this.#persist(runId, snapshot);
  }

  /** A tool step the app itself handled (same id as the provider's item, when it has one). */
  recordTool(runId: string, id: string, turnId: string, text: string, completed: boolean): void {
    this.#update(runId, (snapshot) => {
      upsertToolMessage(snapshot, id, turnId, text, completed);
    });
  }

  /** A note from the app in the child chat (an error, a refused delegation). */
  recordNotice(runId: string, id: string, text: string, turnId?: string): void {
    this.#update(runId, (snapshot) => {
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

  /** The child's turn ended: streaming messages take the turn's status. Saved at once. */
  turnEnded(runId: string, turnId: string, status: string): void {
    this.#update(runId, (snapshot) => {
      if (snapshot.activeTurnId === turnId) snapshot.activeTurnId = null;
      for (const message of snapshot.messages) {
        if (message.turnId === turnId && message.status === "streaming") {
          message.status = normalizeCompletionStatus(status);
        }
      }
      snapshot.revision += 1;
    });
    this.#flushRun(runId);
  }

  /**
   * The run is final. Nothing streams any more; a completed or partial run ends its chat with the
   * result (once). Saved at once.
   */
  finish(run: ResearchRun): void {
    this.#update(run.id, (snapshot) => {
      endStreaming(snapshot);
      addResult(snapshot, run, this.#runs.revokedUrls(run.botId));
      snapshot.revision += 1;
    });
    this.#flushRun(run.id);
  }

  /**
   * The child chat of a run: live, else as saved, else rebuilt from a version 1 transcript, else
   * just the question. One that is not live cannot be running: nothing in it streams.
   */
  async read(runId: string): Promise<ConversationSnapshot> {
    const live = this.#live.get(runId);
    if (live) return structuredClone(live);
    const run = this.#runs.get(runId);
    if (!run) throw new Error("Research not found.");
    const saved = (await this.#store?.read(runId)) ?? legacySnapshot(run);
    endStreaming(saved);
    if (run.status === "completed" || run.status === "partial") {
      addResult(saved, run, this.#runs.revokedUrls(run.botId));
    }
    return saved;
  }

  /** Saves every chat now (on quit). */
  async flush(): Promise<void> {
    for (const [runId, timer] of this.#timers) {
      clearTimeout(timer);
      this.#timers.delete(runId);
      const snapshot = this.#live.get(runId);
      if (snapshot) this.#emitChanged(runId, snapshot);
    }
    await this.#store?.flush();
  }

  /** Drops a run's live chat from memory (it stays saved). */
  release(runId: string): void {
    const timer = this.#timers.get(runId);
    if (timer) clearTimeout(timer);
    this.#timers.delete(runId);
    this.#live.delete(runId);
  }

  #update(runId: string, change: (snapshot: ConversationSnapshot) => void): void {
    const snapshot = this.#live.get(runId);
    if (!snapshot) return;
    change(snapshot);
    if (snapshot.messages.length > MAX_CHILD_MESSAGES) {
      snapshot.messages.splice(0, snapshot.messages.length - MAX_CHILD_MESSAGES);
    }
    this.#changed(runId, snapshot);
  }

  #changed(runId: string, snapshot: ConversationSnapshot): void {
    this.#persist(runId, snapshot);
    if (this.#timers.has(runId)) return;
    const timer = setTimeout(() => {
      this.#timers.delete(runId);
      const current = this.#live.get(runId);
      if (current) this.#emitChanged(runId, current);
    }, this.#throttleMs);
    timer.unref?.();
    this.#timers.set(runId, timer);
  }

  #persist(runId: string, snapshot: ConversationSnapshot): void {
    try {
      this.#store?.schedule(runId, snapshot);
    } catch (error) {
      console.error("Research conversation could not be saved:", error);
    }
  }

  /** Sends the snapshot now and saves it now. */
  #flushRun(runId: string): void {
    const timer = this.#timers.get(runId);
    if (timer) clearTimeout(timer);
    this.#timers.delete(runId);
    const snapshot = this.#live.get(runId);
    if (snapshot) this.#emitChanged(runId, snapshot);
    void this.#store?.flush(runId);
  }

  #emitChanged(runId: string, snapshot: ConversationSnapshot): void {
    this.#emit({
      type: "research-conversation-changed",
      runId,
      snapshot: boundChildSnapshot(structuredClone(snapshot)),
    });
  }

  #emit(event: ResearchConversationEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error("Research conversation listener failed:", error);
      }
    }
  }
}

function endStreaming(snapshot: ConversationSnapshot): void {
  snapshot.activeTurnId = null;
  for (const message of snapshot.messages) {
    if (message.status === "streaming") message.status = "interrupted";
  }
}

function addResult(snapshot: ConversationSnapshot, run: ResearchRun, revoked: string[]): void {
  if (run.status !== "completed" && run.status !== "partial") return;
  const id = childResultMessageId(run.id);
  const text = researchResultText(run, revoked);
  const existing = snapshot.messages.find((message) => message.id === id);
  if (existing) {
    existing.text = text;
    return;
  }
  snapshot.messages.push({
    id,
    author: "system",
    text,
    createdAt: run.finishedAt ?? new Date().toISOString(),
    status: "completed",
    itemType: RESEARCH_RESULT_ITEM_TYPE,
    researchRunId: run.id,
  });
}

/** A version 1 run kept a short transcript instead of a chat: show it as one. */
function legacySnapshot(run: ResearchRun): ConversationSnapshot {
  const messages: ConversationMessage[] = [
    {
      id: childRequestMessageId(run.id),
      author: "user",
      source: "agent",
      senderBotId: run.botId,
      text: `Question: ${run.question}`,
      createdAt: run.createdAt,
      status: "completed",
    },
  ];
  for (const [index, entry] of (run.legacyTranscript ?? []).entries()) {
    messages.push({
      id: `${run.id}:legacy-${index}`,
      author: "assistant",
      text: entry.text,
      createdAt: entry.at,
      status: "completed",
      itemType: entry.kind === "tool" ? "tool" : "agentMessage",
    });
  }
  return {
    botId: run.botId,
    threadId: run.childThreadId,
    activeTurnId: null,
    revision: 1,
    messages,
  };
}
