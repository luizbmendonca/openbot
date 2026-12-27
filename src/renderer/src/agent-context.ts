import { type Accessor, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { AgentContextBoard } from "../../shared/agent-context";
import type { AgentEvent } from "../../shared/ipc";
import { errorMessage } from "./errors";

export type AgentContextChange = Extract<AgentEvent, { type: "agent-context-changed" }>;

/** The notes and files the open conversation follows, kept current. */
export interface AgentContextStore {
  /** Null until the open conversation's own board arrived. */
  board: Accessor<AgentContextBoard | null>;
  error: Accessor<string | null>;
}

export function createAgentContext(options: {
  conversationId: Accessor<string | undefined>;
  /** The agent the conversation follows, or itself. */
  ownerId: Accessor<string | undefined>;
  change: Accessor<AgentContextChange | null | undefined>;
}): AgentContextStore {
  // Memos: a refreshed agent list with the same open conversation changes nothing here.
  const conversationId = createMemo(() => options.conversationId());
  const ownerId = createMemo(() => options.ownerId());
  const [board, setBoard] = createSignal<AgentContextBoard | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  /** The newest request: an older one's answer is discarded. */
  let latest = 0;
  onCleanup(() => {
    latest += 1;
  });

  async function refresh() {
    latest += 1;
    const request = latest;
    const id = conversationId();
    if (!id) return;
    try {
      const next = await window.openbot.agentContext?.get(id);
      if (request !== latest) return;
      setBoard(next ?? null);
      setError(null);
    } catch (cause) {
      if (request === latest) setError(errorMessage(cause, "Could not load the notes and files."));
    }
  }

  createEffect(
    on([conversationId, ownerId], () => {
      setBoard(null);
      setError(null);
      void refresh();
    }),
  );
  createEffect(
    on(options.change, (change) => {
      if (!change) return;
      if (change.ownerId === ownerId() || change.ownerId === conversationId()) {
        void refresh();
      }
    }),
  );

  return { board, error };
}
