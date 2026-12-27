import { createHash } from "node:crypto";
import { basename } from "node:path";
import type {
  AddContextFilesResult,
  AgentContextBoard,
  ContextFile,
  ContextNoteInput,
} from "../shared/agent-context";
import type { BotSummary } from "../shared/ipc";
import {
  contextInstructions,
  FORMER_CONTEXT_INSTRUCTIONS,
  SUGGEST_NOTE_INSTRUCTIONS,
} from "./agent-context-instructions";
import { AgentContextMirror } from "./agent-context-mirror";
import {
  AgentContextError,
  type AgentContextStore,
  comparableText,
  type StoredContextFile,
  type StoredContextSuggestion,
} from "./agent-context-store";
import { NOTE_SUGGESTED, readSuggestedNote } from "./agent-context-tool";
import { isRecord } from "./protocol";

export interface AgentContextPorts {
  /** Every agent and thread. */
  conversations: () => BotSummary[];
}

/** A file the person picked or dropped; an empty path is one that is not on the disk. */
export interface ContextFileSource {
  name: string;
  path: string;
}

type Conversation = Pick<BotSummary, "id" | "kind" | "agentId" | "agentChanges" | "workspacePath">;

/**
 * The notes and files the person adds to an agent. Only the person's own actions change them: what
 * an agent suggests waits for the person's answer. A thread has none of its own: it uses those of
 * the agent it follows, and none when it follows no agent.
 */
export class AgentContextService {
  readonly #store: AgentContextStore;
  readonly #ports: AgentContextPorts;
  readonly #mirror: AgentContextMirror;
  /** Per workspace: the files the latest sync could not give it, and whose files they are. */
  readonly #unavailable = new Map<string, { ownerId: string | null; files: Set<string> }>();
  /** Digests of the texts declined during this run, by owner. Nothing about them is stored. */
  readonly #declined = new Set<string>();
  readonly #listeners = new Set<(ownerId: string) => void>();

  constructor(store: AgentContextStore, ports: AgentContextPorts) {
    this.#store = store;
    this.#mirror = new AgentContextMirror(store);
    this.#ports = ports;
  }

  /** Tells whose context changed, or which conversation's suggestions did. */
  onChanged(listener: (ownerId: string) => void): void {
    this.#listeners.add(listener);
  }

  async get(conversationId: string): Promise<AgentContextBoard> {
    if (this.#store.blocked) throw this.#store.blocked;
    const ownerId = this.#ownerOf(this.#conversation(conversationId));
    const owner = ownerId === null ? undefined : this.#store.owner(ownerId);
    const names = new Map(this.#ports.conversations().map((bot) => [bot.id, bot.name]));
    return {
      conversationId,
      ownerId,
      notes: structuredClone(owner?.notes ?? []),
      files: await Promise.all(
        (owner?.files ?? []).map(async (file) => ({
          ...publicFile(file),
          ...((await this.#store.isIntact(ownerId ?? "", file)) ? {} : { missing: true as const }),
        })),
      ),
      suggestions: this.#store.suggestions
        .filter((suggestion) => suggestion.conversationId === conversationId)
        .map((suggestion) => ({ ...suggestion, ownerName: names.get(suggestion.ownerId) ?? "" })),
    };
  }

  /**
   * What an agent's `suggest_note` call does: shows the person a card, and returns at once what to
   * tell the agent. A refusal is an answer too. Whose note it would be is fixed here.
   */
  async suggestNote(conversation: Conversation, input: unknown): Promise<string> {
    const ownerId = this.#ownerOf(conversation);
    if (ownerId === null) {
      return "Not suggested: only agents keep notes, and this conversation follows none.";
    }
    try {
      const note = readSuggestedNote(input);
      if (this.#declined.has(declinedKey(ownerId, note.text))) {
        throw new AgentContextError("The person declined this note. Do not suggest it again.");
      }
      await this.#store.suggest(conversation.id, ownerId, note);
    } catch (error) {
      if (error instanceof AgentContextError) return `Not suggested: ${error.message}`;
      console.error("Unable to keep a suggested note:", error);
      return "Not suggested: it could not be kept.";
    }
    this.#changed(conversation.id);
    return NOTE_SUGGESTED;
  }

  /** Saves a suggestion, as the person left it, in the context it was made for. */
  async acceptSuggestion(suggestionId: string, note: ContextNoteInput): Promise<void> {
    const { ownerId } =
      this.#store.suggestions.find((suggestion) => suggestion.id === suggestionId) ?? {};
    if (ownerId) this.#requireAgent(ownerId);
    this.#answered(await this.#store.acceptSuggestion(suggestionId, note));
  }

  async dismissSuggestion(suggestionId: string): Promise<void> {
    const suggestion = await this.#store.dismissSuggestion(suggestionId);
    this.#declined.add(declinedKey(suggestion.ownerId, suggestion.text));
    this.#answered(suggestion);
  }

  /** The conversation may follow another agent by now: both hear of it. */
  #answered({ ownerId, conversationId }: StoredContextSuggestion): void {
    this.#changed(ownerId);
    if (conversationId !== ownerId) this.#changed(conversationId);
  }

  async addNote(ownerId: string, note: ContextNoteInput): Promise<void> {
    this.#requireAgent(ownerId);
    await this.#store.addNote(ownerId, note);
    this.#changed(ownerId);
  }

  async updateNote(ownerId: string, noteId: string, note: ContextNoteInput): Promise<void> {
    this.#requireAgent(ownerId);
    await this.#store.updateNote(ownerId, noteId, note);
    this.#changed(ownerId);
  }

  async remove(ownerId: string, itemId: string): Promise<void> {
    this.#requireAgent(ownerId);
    await this.#store.remove(ownerId, itemId);
    this.#changed(ownerId);
    // The copies go now, not only with the next message.
    await this.#syncAll(ownerId);
  }

  async addFiles(
    ownerId: string,
    sources: readonly ContextFileSource[],
  ): Promise<AddContextFilesResult> {
    this.#requireAgent(ownerId);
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

  /** Finishes, in the background, the PDFs whose text a former run did not read to the end. */
  async readMissingTexts(): Promise<void> {
    const syncs: Promise<void>[] = [];
    await this.#store.readMissingTexts((ownerId) => syncs.push(this.#syncAll(ownerId)));
    await Promise.all(syncs);
  }

  async describeFile(ownerId: string, fileId: string, description: string): Promise<void> {
    this.#requireAgent(ownerId);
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

  async #syncWorkspace(ownerId: string | null, workspacePath: string): Promise<void> {
    const files = await this.#mirror.sync(ownerId, workspacePath);
    this.#unavailable.set(workspacePath, { ownerId, files });
  }

  /** Every conversation that uses this context: the agent's own and the threads that follow it. */
  async #syncAll(ownerId: string): Promise<void> {
    await Promise.all(
      this.#ports
        .conversations()
        .filter((conversation) => this.#ownerOf(conversation) === ownerId)
        .map((conversation) => this.sync(conversation)),
    );
  }

  /** Codex sessions that started with the suggestion tool: they keep it on every resume. */
  get toolSessions(): Pick<
    AgentContextStore,
    "hasToolSession" | "addToolSession" | "forgetToolSession"
  > {
    return this.#store;
  }

  /**
   * What a conversation's instructions say about its context: nothing when it never had any, then
   * with `suggest`, when to suggest a note. A thread that follows no agent has no context; one that
   * followed another agent before is told that agent's no longer applies.
   */
  instructions(conversation: Conversation, suggest = false): string {
    const ownerId = this.#ownerOf(conversation);
    return [
      conversation.agentChanges?.some(({ from }) => from && from.id !== ownerId)
        ? FORMER_CONTEXT_INSTRUCTIONS
        : "",
      this.#items(conversation),
      suggest && ownerId !== null ? SUGGEST_NOTE_INSTRUCTIONS : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  #items(conversation: Conversation): string {
    const ownerId = this.#ownerOf(conversation);
    const owner = ownerId === null ? undefined : this.#store.owner(ownerId);
    if (!owner) return "";
    const synced = this.#unavailable.get(conversation.workspacePath);
    return contextInstructions({
      notes: owner.notes,
      files: owner.files,
      removed: owner.removed,
      unavailable: synced?.ownerId === ownerId ? synced.files : new Set(),
      workspacePath: conversation.workspacePath,
    });
  }

  /**
   * Forgets a deleted agent's context, or the suggestions of a deleted thread; call it while the
   * threads that follow the agent still do. A store that cannot be read or written never keeps an agent from being deleted.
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
    await Promise.all(workspaces.map((workspace) => this.#mirror.sync(null, workspace)));
    for (const workspace of workspaces) this.#unavailable.delete(workspace);
  }

  /** The agent itself, or the one a thread follows. Null in a thread that follows none. */
  #ownerOf({ id, kind, agentId }: Conversation): string | null {
    if (kind !== "thread") return id;
    return this.#ports.conversations().find((bot) => bot.id === agentId)?.id ?? null;
  }

  #requireAgent(id: string): void {
    if (this.#conversation(id).kind === "thread") {
      throw new AgentContextError("Only agents keep notes and files, not threads.");
    }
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

function declinedKey(ownerId: string, text: string): string {
  return createHash("sha256")
    .update(`${ownerId}\n${comparableText(text)}`)
    .digest("hex");
}

function publicFile({
  sha256: _,
  text: __,
  textTries: ___,
  ...file
}: StoredContextFile): ContextFile {
  return file;
}

/** Why a file was not added, for the person: a system error's own text holds paths. */
function refusal(name: string, error: unknown): string {
  if (error instanceof AgentContextError) return error.message;
  console.error("Unable to add a context file:", error);
  const code = isRecord(error) && typeof error.code === "string" ? ` (${error.code})` : "";
  return `"${name}" could not be copied${code}.`;
}
