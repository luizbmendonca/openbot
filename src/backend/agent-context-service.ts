import { basename } from "node:path";
import type {
  AddContextFilesResult,
  AgentContextBoard,
  ContextFile,
  ContextNoteInput,
} from "../shared/agent-context";
import type { BotSummary } from "../shared/ipc";
import { contextInstructions } from "./agent-context-instructions";
import { AgentContextMirror } from "./agent-context-mirror";
import {
  AgentContextError,
  type AgentContextStore,
  type StoredContextFile,
} from "./agent-context-store";
import { isRecord } from "./protocol";

export interface AgentContextPorts {
  /** Every agent and standalone thread. */
  conversations: () => BotSummary[];
}

/** A file the person picked or dropped; an empty path is one that is not on the disk. */
export interface ContextFileSource {
  name: string;
  path: string;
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
  readonly #mirror: AgentContextMirror;
  /** Per workspace: the files the latest sync could not give it, and whose files they are. */
  readonly #unavailable = new Map<string, { ownerId: string; files: Set<string> }>();
  readonly #listeners = new Set<(ownerId: string) => void>();

  constructor(store: AgentContextStore, ports: AgentContextPorts) {
    this.#store = store;
    this.#mirror = new AgentContextMirror(store);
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
      files: await Promise.all(
        (owner?.files ?? []).map(async (file) => ({
          ...publicFile(file),
          ...((await this.#store.isIntact(ownerId, file)) ? {} : { missing: true as const }),
        })),
      ),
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
    // The copies go now, not only with the next message.
    await this.#syncAll(ownerId);
  }

  async addFiles(
    ownerId: string,
    sources: readonly ContextFileSource[],
  ): Promise<AddContextFilesResult> {
    this.#conversation(ownerId);
    if (this.#store.blocked) throw this.#store.blocked;
    const added: ContextFile[] = [];
    const refused: AddContextFilesResult["refused"] = [];
    for (const { name, path } of sources) {
      try {
        if (!path) {
          throw new AgentContextError(
            `"${name}" is not a file on this computer; save it first, then add it.`,
          );
        }
        added.push(publicFile(await this.#store.addFile(ownerId, path)));
      } catch (error) {
        refused.push({ name, reason: refusal(name || basename(path), error) });
      }
    }
    if (added.length > 0) {
      this.#changed(ownerId);
      await this.#syncAll(ownerId);
    }
    return { added, refused };
  }

  async describeFile(ownerId: string, fileId: string, description: string): Promise<void> {
    this.#conversation(ownerId);
    await this.#store.describeFile(ownerId, fileId, description);
    this.#changed(ownerId);
  }

  /** The path of Bastion's copy, to open it. */
  async filePath(ownerId: string, fileId: string): Promise<string> {
    const file = this.#store.owner(ownerId)?.files.find((candidate) => candidate.id === fileId);
    if (!file) throw new AgentContextError("This file was already removed.");
    if (!(await this.#store.isIntact(ownerId, file))) {
      throw new AgentContextError("The copy is missing. Remove it and add the file again.");
    }
    return this.#store.filePath(ownerId, file);
  }

  /**
   * Puts the files a conversation follows into its working folder, before its instructions name
   * them. Never rejects: a file that could not be copied is told as unavailable.
   */
  async sync(conversation: Conversation): Promise<void> {
    await this.#syncWorkspace(this.#ownerOf(conversation), conversation.workspacePath);
  }

  async #syncWorkspace(ownerId: string, workspacePath: string): Promise<void> {
    const files = await this.#mirror.sync(ownerId, workspacePath);
    this.#unavailable.set(workspacePath, { ownerId, files });
  }

  /** Every conversation that follows this context: its owner and, for an agent, its threads. */
  async #syncAll(ownerId: string): Promise<void> {
    await Promise.all(
      this.#ports
        .conversations()
        .filter((conversation) => this.#ownerOf(conversation) === ownerId)
        .map((conversation) => this.sync(conversation)),
    );
  }

  /** What a conversation's instructions say about its context; empty when it never had any. */
  instructions(conversation: Conversation): string {
    const ownerId = this.#ownerOf(conversation);
    const owner = this.#store.owner(ownerId);
    if (!owner) return "";
    const synced = this.#unavailable.get(conversation.workspacePath);
    return contextInstructions({
      notes: owner.notes,
      files: owner.files,
      unavailable: synced?.ownerId === ownerId ? synced.files : new Set(),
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
    const workspaces = this.#ports
      .conversations()
      .filter((bot) => bot.id === ownerId || this.#ownerOf(bot) === ownerId)
      .map((bot) => bot.workspacePath);
    await this.#store.forget(ownerId);
    // Nothing is left to copy: this only takes the copies away.
    await Promise.all(workspaces.map((workspace) => this.#mirror.sync(ownerId, workspace)));
    for (const workspace of workspaces) this.#unavailable.delete(workspace);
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

function publicFile({ sha256: _, ...file }: StoredContextFile): ContextFile {
  return file;
}

/** Why a file was not added, for the person: a system error's own text holds paths. */
function refusal(name: string, error: unknown): string {
  if (error instanceof AgentContextError) return error.message;
  console.error("Unable to add a context file:", error);
  const code = isRecord(error) && typeof error.code === "string" ? ` (${error.code})` : "";
  return `"${name}" could not be copied${code}.`;
}
