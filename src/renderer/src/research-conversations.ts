import { untrack } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { AgentEvent, ConversationSnapshot } from "../../shared/ipc";
import { type BotMessage, formatTime, toBotMessages } from "./data";

interface ChildChat {
  revision: number;
  loaded: boolean;
  error: string | null;
  activeTurnId: string | null;
  messages: BotMessage[];
}

/**
 * Chats of sessions that are not an agent's own conversation (research children, workflow steps),
 * kept live from their events. One store per kind for the app: a panel reads the chat it shows.
 */
export interface ChildChatStore {
  messages: (id: string) => BotMessage[];
  loaded: (id: string) => boolean;
  error: (id: string) => string | null;
  /** Reads the whole chat over IPC; later events keep it current. */
  load: (id: string) => Promise<void>;
  /** Applies this kind's conversation events; returns false for any other event. */
  handleEvent: (event: AgentEvent) => boolean;
}

/** The child chats of delegated research runs, by run id. */
export type ResearchConversationStore = ChildChatStore;

/** Streamed text of one message of a chat, between two snapshots. */
export interface ChildChatDelta {
  id: string;
  messageId: string;
  delta: string;
  createdAt: string;
  revision: number;
}

/** Where a kind of child chat comes from. */
export interface ChildChatSource {
  read: (id: string) => Promise<ConversationSnapshot>;
  /** The chat and whole snapshot an event carries, or null when it is not such an event. */
  snapshotOf: (event: AgentEvent) => { id: string; snapshot: ConversationSnapshot } | null;
  /** The streamed text an event carries, or null. */
  deltaOf: (event: AgentEvent) => ChildChatDelta | null;
  loadError: string;
}

const EMPTY: BotMessage[] = [];
/** Deltas kept per chat until its first snapshot arrives, to replay over that snapshot. */
const MAX_EARLY_DELTAS = 500;

export function createResearchConversationStore(): ResearchConversationStore {
  return createChildChatStore({
    read: (runId) => window.openbot.research.conversation(runId),
    snapshotOf: (event) =>
      event.type === "research-conversation-changed"
        ? { id: event.runId, snapshot: event.snapshot }
        : null,
    deltaOf: (event) =>
      event.type === "research-conversation-delta"
        ? {
            id: event.runId,
            messageId: event.messageId,
            delta: event.delta,
            createdAt: event.createdAt,
            revision: event.revision,
          }
        : null,
    loadError: "Could not load the child session.",
  });
}

export function createChildChatStore(source: ChildChatSource): ChildChatStore {
  const [state, setState] = createStore<{ chats: Record<string, ChildChat> }>({ chats: {} });
  /** Deltas of chats not loaded yet: a snapshot older than them must not erase them. */
  const earlyDeltas = new Map<string, ChildChatDelta[]>();

  function ensure(runId: string): ChildChat {
    const existing = state.chats[runId];
    if (existing) return existing;
    const chat: ChildChat = {
      revision: -1,
      loaded: false,
      error: null,
      activeTurnId: null,
      messages: [],
    };
    setState("chats", runId, chat);
    return state.chats[runId] ?? chat;
  }

  function applySnapshot(runId: string, snapshot: ConversationSnapshot): void {
    const chat = ensure(runId);
    // Once loaded, an older snapshot adds nothing. The first one always applies, even when a
    // delta came first: the deltas newer than the snapshot are replayed over it.
    if (chat.loaded && snapshot.revision < chat.revision) return;
    const replay = (earlyDeltas.get(runId) ?? []).filter(
      (delta) => delta.revision > snapshot.revision,
    );
    earlyDeltas.delete(runId);
    setState("chats", runId, {
      revision: snapshot.revision,
      loaded: true,
      error: null,
      activeTurnId: snapshot.activeTurnId,
    });
    setState(
      "chats",
      runId,
      "messages",
      reconcile(toBotMessages(snapshot.messages), { key: "id" }),
    );
    for (const delta of replay) applyDelta(delta);
  }

  function applyDelta(event: ChildChatDelta): void {
    const chat = ensure(event.id);
    if (!chat.loaded) {
      const early = earlyDeltas.get(event.id) ?? [];
      if (early.length < MAX_EARLY_DELTAS) early.push(event);
      earlyDeltas.set(event.id, early);
    }
    if (event.revision <= chat.revision) return;
    setState("chats", event.id, "revision", event.revision);
    const index = chat.messages.findIndex((message) => message.id === event.messageId);
    if (index >= 0) {
      setState("chats", event.id, "messages", index, (message) => ({
        body: message.body + event.delta,
        streaming: true,
      }));
      return;
    }
    const message: BotMessage = {
      id: event.messageId,
      author: "bot",
      body: event.delta,
      time: formatTime(event.createdAt),
      streaming: true,
      itemType: "agentMessage",
      kind: "text",
    };
    setState("chats", event.id, "messages", (messages) => [...messages, message]);
  }

  return {
    messages: (runId) => state.chats[runId]?.messages ?? EMPTY,
    loaded: (runId) => state.chats[runId]?.loaded === true,
    error: (runId) => state.chats[runId]?.error ?? null,
    async load(runId) {
      // Untracked: an effect that loads a chat must not run again because the chat was created.
      untrack(() => ensure(runId));
      try {
        applySnapshot(runId, await source.read(runId));
      } catch (cause) {
        if (state.chats[runId]?.loaded) return;
        setState(
          "chats",
          runId,
          "error",
          cause instanceof Error ? cause.message : source.loadError,
        );
      }
    },
    handleEvent(event) {
      const changed = source.snapshotOf(event);
      if (changed) {
        applySnapshot(changed.id, changed.snapshot);
        return true;
      }
      const delta = source.deltaOf(event);
      if (delta) {
        applyDelta(delta);
        return true;
      }
      return false;
    },
  };
}
