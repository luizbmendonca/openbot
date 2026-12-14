import { createStore, reconcile } from "solid-js/store";
import type { AgentEvent, ConversationSnapshot } from "../../shared/ipc";
import { type BotMessage, formatTime, toBotMessages } from "./data";

interface ResearchChat {
  revision: number;
  loaded: boolean;
  error: string | null;
  activeTurnId: string | null;
  messages: BotMessage[];
}

/**
 * The child chats of delegated research runs, kept live from the research conversation events.
 * One store for the app: the subagents panel reads the chat of the run it shows.
 */
export interface ResearchConversationStore {
  messages: (runId: string) => BotMessage[];
  loaded: (runId: string) => boolean;
  error: (runId: string) => string | null;
  /** Reads the whole chat over IPC; later events keep it current. */
  load: (runId: string) => Promise<void>;
  /** Applies research conversation events; returns false for any other event. */
  handleEvent: (event: AgentEvent) => boolean;
}

const EMPTY: BotMessage[] = [];

export function createResearchConversationStore(): ResearchConversationStore {
  const [state, setState] = createStore<{ chats: Record<string, ResearchChat> }>({ chats: {} });

  function ensure(runId: string): ResearchChat {
    const existing = state.chats[runId];
    if (existing) return existing;
    const chat: ResearchChat = {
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
    if (snapshot.revision < chat.revision) return;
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
  }

  function applyDelta(event: Extract<AgentEvent, { type: "research-conversation-delta" }>): void {
    const chat = ensure(event.runId);
    if (event.revision <= chat.revision) return;
    setState("chats", event.runId, "revision", event.revision);
    const index = chat.messages.findIndex((message) => message.id === event.messageId);
    if (index >= 0) {
      setState("chats", event.runId, "messages", index, (message) => ({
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
    setState("chats", event.runId, "messages", (messages) => [...messages, message]);
  }

  return {
    messages: (runId) => state.chats[runId]?.messages ?? EMPTY,
    loaded: (runId) => state.chats[runId]?.loaded === true,
    error: (runId) => state.chats[runId]?.error ?? null,
    async load(runId) {
      ensure(runId);
      try {
        applySnapshot(runId, await window.openbot.research.conversation(runId));
      } catch (cause) {
        if (state.chats[runId]?.loaded) return;
        setState(
          "chats",
          runId,
          "error",
          cause instanceof Error ? cause.message : "Could not load the child session.",
        );
      }
    },
    handleEvent(event) {
      if (event.type === "research-conversation-changed") {
        applySnapshot(event.runId, event.snapshot);
        return true;
      }
      if (event.type === "research-conversation-delta") {
        applyDelta(event);
        return true;
      }
      return false;
    },
  };
}
