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
  /** Files are being copied in. */
  adding: Accessor<boolean>;
  /** Why the latest files did not enter, one sentence each. */
  refused: Accessor<string[]>;
  /** Adds the dropped files, or the ones the person then picks in a dialog. */
  addFiles: (dropped?: File[]) => Promise<void>;
}

export function createAgentContext(options: {
  conversationId: Accessor<string | undefined>;
  /** The agent itself, or the one a thread follows; none in a thread without an agent. */
  ownerId: Accessor<string | undefined>;
  change: Accessor<AgentContextChange | null | undefined>;
}): AgentContextStore {
  // Memos: a refreshed agent list with the same open conversation changes nothing here.
  const conversationId = createMemo(() => options.conversationId());
  const ownerId = createMemo(() => options.ownerId());
  const [board, setBoard] = createSignal<AgentContextBoard | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(0);
  const [refused, setRefused] = createSignal<string[]>([]);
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
    on([conversationId, ownerId], ([conversation], previous) => {
      // Following another agent keeps the suggestions, and an edit open in one; what shows the
      // notes and files compares the board's owner.
      if (conversation !== previous?.[0]) setBoard(null);
      setError(null);
      setRefused([]);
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

  async function addFiles(dropped?: File[]) {
    const owner = ownerId();
    if (!owner) return;
    setAdding((count) => count + 1);
    setRefused([]);
    let reasons: string[];
    try {
      const api = window.openbot.agentContext;
      const result = await (dropped ? api.addFiles(owner, dropped) : api.chooseFiles(owner));
      reasons = result.refused.map((file) => file.reason);
    } catch (cause) {
      reasons = [errorMessage(cause, "Could not add the files.")];
    }
    setAdding((count) => count - 1);
    // Another conversation may be open by now: it is not told about these.
    if (owner === ownerId()) setRefused((current) => [...current, ...reasons]);
  }

  return { board, error, adding: () => adding() > 0, refused, addFiles };
}
