import type { AgentContextBoard, ContextNoteInput } from "../shared/agent-context";
import type { BotSummary } from "../shared/ipc";
import { contextInstructions } from "./agent-context-instructions";
import { AgentContextError, type AgentContextStore } from "./agent-context-store";

export interface AgentContextPorts {
  /** Every agent and standalone thread. */
  conversations: () => BotSummary[];
}

type Conversation = Pick<BotSummary, "id" | "kind" | "agentId" | "workspacePath">;

/**
 * The notes and files the person adds to an agent or a standalone thread. Only the person's own
 * actions change them. A thread that follows an agent uses the agent's, and keeps its own for when
 * it stops following it.
 */
export class AgentContextService {
  readonly #store: AgentContextStore;
  readonly #ports: AgentContextPorts;
  readonly #listeners = new Set<(ownerId: string) => void>();

  constructor(store: AgentContextStore, ports: AgentContextPorts) {
    this.#store = store;
    this.#ports = ports;
  }

  /** Tells whose context changed. */
  onChanged(listener: (ownerId: string) => void): void {
    this.#listeners.add(listener);
  }

  async get(conversationId: string): Promise<AgentContextBoard> {
    if (this.#store.blocked) throw this.#store.blocked;
    const ownerId = this.#ownerOf(this.#conversation(conversationId));
    const owner = this.#store.owner(ownerId);
    return {
      conversationId,
      ownerId,
      notes: structuredClone(owner?.notes ?? []),
      files: (owner?.files ?? []).map(({ sha256: _, ...file }) => ({ ...file })),
    };
  }

  async addNote(ownerId: string, note: ContextNoteInput): Promise<void> {
    this.#conversation(ownerId);
    await this.#store.addNote(ownerId, note);
    this.#changed(ownerId);
  }

  async updateNote(ownerId: string, noteId: string, note: ContextNoteInput): Promise<void> {
    this.#conversation(ownerId);
    await this.#store.updateNote(ownerId, noteId, note);
    this.#changed(ownerId);
  }

  async remove(ownerId: string, itemId: string): Promise<void> {
    this.#conversation(ownerId);
    await this.#store.remove(ownerId, itemId);
    this.#changed(ownerId);
  }

  /** What a conversation's instructions say about its context; empty when it never had any. */
  instructions(conversation: Conversation): string {
    const owner = this.#store.owner(this.#ownerOf(conversation));
    if (!owner) return "";
    return contextInstructions({
      notes: owner.notes,
      files: owner.files,
      unavailable: new Set(),
      workspacePath: conversation.workspacePath,
    });
  }

  /**
   * Forgets a deleted agent's or thread's context; call it while the threads that follow the agent
   * still do. A store that cannot be read or written never keeps an agent from being deleted.
   */
  async forgetOwner(ownerId: string): Promise<void> {
    if (this.#store.blocked) {
      console.error(`Kept the deleted ${ownerId}'s notes and files:`, this.#store.blocked);
      return;
    }
    await this.#store.forget(ownerId);
  }

  /** The agent a thread follows, or the conversation itself. */
  #ownerOf(conversation: Conversation): string {
    const { agentId } = conversation;
    if (conversation.kind !== "thread" || !agentId) return conversation.id;
    return this.#ports.conversations().some((bot) => bot.id === agentId)
      ? agentId
      : conversation.id;
  }

  #conversation(id: string): Conversation {
    const conversation = this.#ports.conversations().find((bot) => bot.id === id);
    if (!conversation) throw new AgentContextError("This agent or thread no longer exists.");
    return conversation;
  }

  #changed(ownerId: string): void {
    for (const listener of this.#listeners) listener(ownerId);
  }
}
