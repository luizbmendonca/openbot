import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  CONTEXT_LIMITS,
  type ContextFile,
  type ContextNote,
  type ContextNoteInput,
  formatCount,
  noteLength,
} from "../shared/agent-context";
import { isNewerStateVersion } from "../shared/state-version";
import { isRecord } from "./protocol";

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const AGENT_CONTEXT_STATE_VERSION = 1;
export const AGENT_CONTEXT_FILE = "agent-context.json";

const ITEM_ID = /^ctx-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Whether a name is one of Bastion's own item ids: nothing else is ever deleted by name. */
export function isContextItemId(name: string): boolean {
  return ITEM_ID.test(name);
}

export type StoredContextFile = Omit<ContextFile, "missing"> & { sha256: string };

export interface StoredContextOwner {
  /** In creation order. */
  notes: ContextNote[];
  files: StoredContextFile[];
}

export interface AgentContextState {
  version: typeof AGENT_CONTEXT_STATE_VERSION;
  /** By agent or standalone thread. An emptied owner stays: it once had items. */
  owners: Record<string, StoredContextOwner>;
}

/** A refusal whose message is written for the person. */
export class AgentContextError extends Error {}

function emptyState(): AgentContextState {
  return { version: AGENT_CONTEXT_STATE_VERSION, owners: {} };
}

/**
 * Keeps the notes and files of every agent and standalone thread in userData/agent-context.json.
 * Every change runs alone (one serialized queue) on a copy of the state, which becomes the state
 * only once it was written. A corrupt file, or one from a newer Bastion, is neither read nor
 * overwritten: every change is refused until it is repaired.
 */
export class AgentContextStore {
  readonly #statePath: string;
  #state: AgentContextState = emptyState();
  #queue: Promise<unknown> = Promise.resolve();
  #blocked: Error | null = null;

  constructor(userDataPath: string) {
    this.#statePath = join(userDataPath, AGENT_CONTEXT_FILE);
  }

  /** Why the store refuses to read and write, when it does. */
  get blocked(): Error | null {
    return this.#blocked;
  }

  /** What an owner has; undefined when nothing was ever added to it. Not to be changed. */
  owner(ownerId: string): Readonly<StoredContextOwner> | undefined {
    return Object.hasOwn(this.#state.owners, ownerId) ? this.#state.owners[ownerId] : undefined;
  }

  async load(): Promise<void> {
    try {
      this.#state = await this.#read();
    } catch (error) {
      this.#blocked = error instanceof Error ? error : new Error(String(error));
      throw this.#blocked;
    }
  }

  async #read(): Promise<AgentContextState> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    let raw: string;
    try {
      raw = await readFile(this.#statePath, "utf8");
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return emptyState();
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    if (isRecord(parsed) && isNewerStateVersion(parsed.version, AGENT_CONTEXT_STATE_VERSION)) {
      throw new AgentContextError(
        "Notes and files were saved by a newer version of Bastion; refusing to read or overwrite them.",
      );
    }
    if (!isStoredState(parsed)) {
      throw new AgentContextError(
        `The saved notes and files are unreadable (${AGENT_CONTEXT_FILE}); refusing to overwrite them.`,
      );
    }
    return parsed;
  }

  async addNote(ownerId: string, input: ContextNoteInput): Promise<ContextNote> {
    return this.#update((state) => {
      const { notes } = ownerOf(state, ownerId);
      if (notes.length >= CONTEXT_LIMITS.notes) {
        throw new AgentContextError(
          `There are already ${CONTEXT_LIMITS.notes} notes, the most allowed. Remove one first.`,
        );
      }
      const at = new Date().toISOString();
      const note = {
        id: newItemId(),
        ...checkedNote(input, notes),
        createdAt: at,
        updatedAt: at,
      };
      notes.push(note);
      return note;
    });
  }

  async updateNote(ownerId: string, noteId: string, input: ContextNoteInput): Promise<void> {
    await this.#update((state) => {
      const { notes } = ownerOf(state, ownerId);
      const note = notes.find((candidate) => candidate.id === noteId);
      if (!note) throw new AgentContextError("This note was already removed.");
      const next = checkedNote(
        input,
        notes.filter((candidate) => candidate !== note),
      );
      if (next.title === note.title && next.text === note.text) return;
      Object.assign(note, next, { updatedAt: new Date().toISOString() });
    });
  }

  /** Removes a note or a file. */
  async remove(ownerId: string, itemId: string): Promise<void> {
    await this.#update((state) => {
      const owner = ownerOf(state, ownerId);
      const other = (item: { id: string }) => item.id !== itemId;
      const notes = owner.notes.filter(other);
      const files = owner.files.filter(other);
      if (notes.length === owner.notes.length && files.length === owner.files.length) {
        throw new AgentContextError("This item was already removed.");
      }
      owner.notes = notes;
      owner.files = files;
    });
  }

  /** Forgets everything of a deleted agent or thread. */
  async forget(ownerId: string): Promise<void> {
    // A change still being written may be the one that creates its entry.
    await this.#queue;
    if (!this.owner(ownerId)) return;
    await this.#update((state) => {
      delete state.owners[ownerId];
    });
  }

  /** Runs one change on a copy of the state, writes it, then makes it the state. */
  #update<T>(change: (state: AgentContextState) => T | Promise<T>): Promise<T> {
    const run = this.#queue.then(async () => {
      if (this.#blocked) throw this.#blocked;
      const next = structuredClone(this.#state);
      const result = await change(next);
      await this.#write(next);
      this.#state = next;
      return result;
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #write(state: AgentContextState): Promise<void> {
    const temporaryPath = `${this.#statePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryPath, this.#statePath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

function newItemId(): string {
  return `ctx-${randomUUID()}`;
}

/** An owner's entry in a state being changed, created on first use. */
function ownerOf(state: AgentContextState, ownerId: string): StoredContextOwner {
  if (!isFolderName(ownerId)) throw new AgentContextError("Unknown agent or thread.");
  if (!Object.hasOwn(state.owners, ownerId)) state.owners[ownerId] = { notes: [], files: [] };
  return state.owners[ownerId] as StoredContextOwner;
}

/** The trimmed note, once it fits together with the owner's `others`. */
function checkedNote(input: ContextNoteInput, others: readonly ContextNote[]): ContextNoteInput {
  const note = { title: input.title.trim(), text: input.text.trim() };
  if (!note.text) throw new AgentContextError("Write the note first.");
  if (note.title.length > CONTEXT_LIMITS.noteTitle) {
    throw new AgentContextError(
      `The title has ${formatCount(note.title.length)} characters; it can have at most ${CONTEXT_LIMITS.noteTitle}.`,
    );
  }
  if (note.text.length > CONTEXT_LIMITS.noteText) {
    throw new AgentContextError(
      `The note has ${formatCount(note.text.length)} characters; it can have at most ${formatCount(CONTEXT_LIMITS.noteText)}.`,
    );
  }
  const total = others.reduce((sum, other) => sum + noteLength(other), noteLength(note));
  if (total > CONTEXT_LIMITS.notesTotal) {
    throw new AgentContextError(
      `With this note, all notes would have ${formatCount(total)} characters; together they can have at most ${formatCount(CONTEXT_LIMITS.notesTotal)}.`,
    );
  }
  return note;
}

/** A name used as one path segment: never one that leaves its folder. */
function isFolderName(value: string): boolean {
  return (
    value !== "" &&
    value !== "__proto__" &&
    !value.startsWith(".") &&
    !value.includes("\\") &&
    basename(value) === value
  );
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isStoredItem(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    isContextItemId(value.id) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.updatedAt)
  );
}

function isStoredNote(value: unknown): value is ContextNote {
  return isStoredItem(value) && typeof value.title === "string" && typeof value.text === "string";
}

function isStoredFile(value: unknown): value is StoredContextFile {
  return (
    isStoredItem(value) &&
    typeof value.name === "string" &&
    isFolderName(value.name) &&
    typeof value.size === "number" &&
    Number.isInteger(value.size) &&
    value.size >= 0 &&
    typeof value.mimeType === "string" &&
    typeof value.description === "string" &&
    typeof value.sha256 === "string"
  );
}

function isStoredState(value: unknown): value is AgentContextState {
  return (
    isRecord(value) &&
    value.version === AGENT_CONTEXT_STATE_VERSION &&
    isRecord(value.owners) &&
    Object.entries(value.owners).every(
      ([ownerId, owner]) =>
        isFolderName(ownerId) &&
        isRecord(owner) &&
        Array.isArray(owner.notes) &&
        owner.notes.every(isStoredNote) &&
        Array.isArray(owner.files) &&
        owner.files.every(isStoredFile),
    )
  );
}
