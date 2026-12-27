import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import {
  CONTEXT_LIMITS,
  type ContextFile,
  type ContextNote,
  type ContextNoteInput,
  type ContextSuggestion,
  formatCount,
  formatMegabytes,
  noteLength,
} from "../shared/agent-context";
import { isNewerStateVersion } from "../shared/state-version";
import type { PdfTextReader } from "./agent-context-pdf";
import { attachmentMetadata } from "./mailbox-store";
import { isRecord } from "./protocol";

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const AGENT_CONTEXT_STATE_VERSION = 1;
export const AGENT_CONTEXT_FILE = "agent-context.json";
/**
 * Holds `<ownerId>/<itemId>/<name>`: Bastion's own copy of each file. The text of a PDF is next to
 * it, as contextTextName() names it.
 */
export const AGENT_CONTEXT_FOLDER = "agent-context";
/** A copy being written. No file is ever stored under a name that starts with a dot. */
export const PARTIAL_FILE = ".partial";

const MAX_FILE_NAME = 180;
/** What file systems accept in one name. */
const MAX_NAME_BYTES = 255;
const MAX_EXTENSION = 20;
/** A reading that quitting cut short is done again at the next start, up to this many in all. */
const MAX_TEXT_TRIES = 3;
/** Per owner: how many removed items the agent is told by name. */
const MAX_REMOVED = 20;

const ITEM_ID = /^ctx-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Whether a name is one of Bastion's own item ids: nothing else is ever deleted by name. */
export function isContextItemId(name: string): boolean {
  return ITEM_ID.test(name);
}

/** What a copy must still be, wherever it is. */
export interface ContextCopy {
  size: number;
  sha256: string;
}

export type StoredContextFile = Omit<ContextFile, "missing"> &
  ContextCopy & {
    /** The text read from a PDF when it was added, for agents that cannot open one. */
    text?: ContextCopy;
    /**
     * While a PDF has no text: how often reading it began, counted before each time, so that one
     * that takes Bastion down with it is not read at every start. MAX_TEXT_TRIES once it is known
     * to give none.
     */
    textTries?: number;
  };

/** An item the person removed: its file name or note title ("" for none), never what it said. */
export interface RemovedContextItem {
  kind: "note" | "file";
  name: string;
}

export interface StoredContextOwner {
  /** In creation order. */
  notes: ContextNote[];
  files: StoredContextFile[];
  /** The latest ones, in removal order: what they said may still be in the conversations. */
  removed: RemovedContextItem[];
}

/** The owner's name is read when it is shown: it may have changed. */
export type StoredContextSuggestion = Omit<ContextSuggestion, "ownerName">;

export interface AgentContextState {
  version: typeof AGENT_CONTEXT_STATE_VERSION;
  /** By agent. An emptied owner stays: it once had items. */
  owners: Record<string, StoredContextOwner>;
  /** In creation order. */
  suggestions: StoredContextSuggestion[];
  /** Codex sessions that started with the suggestion tool. */
  toolSessions: string[];
}

/** A refusal whose message is written for the person. */
export class AgentContextError extends Error {}

function emptyState(): AgentContextState {
  return { version: AGENT_CONTEXT_STATE_VERSION, owners: {}, suggestions: [], toolSessions: [] };
}

/**
 * Keeps the notes and files of every agent in userData/agent-context.json,
 * and a copy of each file in userData/agent-context/. The originals are never touched.
 * Every change runs alone (one serialized queue) on a copy of the state, which becomes the state
 * only once it was written. A corrupt file, or one from a newer Bastion, is neither read nor
 * overwritten: every change is refused until it is repaired.
 */
export class AgentContextStore {
  readonly #statePath: string;
  readonly #filesRoot: string;
  readonly #readPdf: PdfTextReader | undefined;
  /** The hash of each copy as last read, for as long as its size and date stay the same. */
  readonly #hashes = new Map<string, { size: number; mtimeMs: number; sha256: string }>();
  /** Deleted agents and threads: a change that ends after its owner went never brings it back. */
  readonly #forgotten = new Set<string>();
  #state: AgentContextState = emptyState();
  #queue: Promise<unknown> = Promise.resolve();
  #blocked: Error | null = null;

  constructor(userDataPath: string, readPdf?: PdfTextReader) {
    this.#readPdf = readPdf;
    this.#statePath = join(userDataPath, AGENT_CONTEXT_FILE);
    this.#filesRoot = join(userDataPath, AGENT_CONTEXT_FOLDER);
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
    await this.#removeLeftovers().catch((error) =>
      console.error("Unable to remove leftover context files:", error),
    );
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
    if (isRecord(parsed)) parsed = withDefaults(parsed);
    if (!isStoredState(parsed)) {
      throw new AgentContextError(
        `The saved notes and files are unreadable (${AGENT_CONTEXT_FILE}); refusing to overwrite them.`,
      );
    }
    return parsed;
  }

  async addNote(ownerId: string, input: ContextNoteInput): Promise<ContextNote> {
    return this.#update((state) => insertNote(this.#ownerOf(state, ownerId), input));
  }

  async updateNote(ownerId: string, noteId: string, input: ContextNoteInput): Promise<void> {
    await this.#update((state) => {
      const owner = this.#ownerOf(state, ownerId);
      const { notes } = owner;
      const note = notes.find((candidate) => candidate.id === noteId);
      if (!note) throw new AgentContextError("This note was already removed.");
      const next = checkedNote(
        input,
        notes.filter((candidate) => candidate !== note),
      );
      if (next.title === note.title && next.text === note.text) return;
      Object.assign(note, next, { updatedAt: new Date().toISOString() });
      isBack(owner, { kind: "note", name: note.title });
    });
  }

  /** The suggestions waiting for the person's answer. Not to be changed. */
  get suggestions(): readonly Readonly<StoredContextSuggestion>[] {
    return this.#state.suggestions;
  }

  /** Keeps a suggestion for the person to answer; nothing becomes a note here. */
  async suggest(
    conversationId: string,
    ownerId: string,
    input: ContextNoteInput,
  ): Promise<StoredContextSuggestion> {
    return this.#update((state) => {
      this.#refuseForgotten(conversationId);
      this.#refuseForgotten(ownerId);
      // Alone: whether it still fits with the other notes is judged when it is accepted.
      const note = checkedNote(input, []);
      const same = sameText(note.text);
      if (this.owner(ownerId)?.notes.some(same)) {
        throw new AgentContextError("This is already one of the notes.");
      }
      if (state.suggestions.some((other) => other.ownerId === ownerId && same(other))) {
        throw new AgentContextError("This is already waiting for the person's answer.");
      }
      const pending = state.suggestions.filter((other) => other.conversationId === conversationId);
      if (pending.length >= CONTEXT_LIMITS.pendingSuggestions) {
        throw new AgentContextError(
          `${CONTEXT_LIMITS.pendingSuggestions} suggestions already wait for the person's answer. Do not suggest more until they answer.`,
        );
      }
      const suggestion = {
        id: newItemId(),
        conversationId,
        ownerId,
        ...note,
        createdAt: new Date().toISOString(),
      };
      state.suggestions.push(suggestion);
      return suggestion;
    });
  }

  /** One write adds the note and drops the suggestion: neither happens without the other. */
  async acceptSuggestion(id: string, input: ContextNoteInput): Promise<StoredContextSuggestion> {
    return this.#update((state) => {
      const suggestion = takeSuggestion(state, id);
      insertNote(this.#ownerOf(state, suggestion.ownerId), input);
      return suggestion;
    });
  }

  async dismissSuggestion(id: string): Promise<StoredContextSuggestion> {
    return this.#update((state) => takeSuggestion(state, id));
  }

  /** Whether a Codex session started with the suggestion tool. */
  hasToolSession(threadId: string): boolean {
    return this.#state.toolSessions.includes(threadId);
  }

  async addToolSession(threadId: string): Promise<void> {
    await this.#update((state) => {
      if (!state.toolSessions.includes(threadId)) state.toolSessions.push(threadId);
    });
  }

  async forgetToolSession(threadId: string): Promise<void> {
    // The one still being written may be this one.
    await this.#queue;
    if (!this.hasToolSession(threadId)) return;
    await this.#update((state) => {
      state.toolSessions = state.toolSessions.filter((other) => other !== threadId);
    });
  }

  /** Where Bastion's own copy of a file is. */
  filePath(ownerId: string, file: Pick<StoredContextFile, "id" | "name">): string {
    return join(this.#filesRoot, ownerId, file.id, file.name);
  }

  /** Where the text of a PDF is, when it has one. */
  textPath(ownerId: string, file: Pick<StoredContextFile, "id" | "name">): string {
    return join(this.#filesRoot, ownerId, file.id, contextTextName(file.name));
  }

  /** Whether Bastion's copy is there and is what was added. */
  async isIntact(ownerId: string, file: StoredContextFile): Promise<boolean> {
    return this.#isIntact(this.filePath(ownerId, file), file);
  }

  /** Whether the text of a PDF is there and is what was read from it. */
  async isTextIntact(ownerId: string, file: StoredContextFile): Promise<boolean> {
    return file.text !== undefined && this.#isIntact(this.textPath(ownerId, file), file.text);
  }

  async #isIntact(path: string, copy: ContextCopy): Promise<boolean> {
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.size !== copy.size) return false;
      const { size, mtimeMs } = info;
      const known = this.#hashes.get(path);
      if (known?.size === size && known.mtimeMs === mtimeMs) return known.sha256 === copy.sha256;
      const sha256 = await fileSha256(path);
      this.#hashes.set(path, { size, mtimeMs, sha256 });
      return sha256 === copy.sha256;
    } catch {
      return false;
    }
  }

  /** Copies a file of the person's into an owner's context, with its text if it is a PDF. */
  async addFile(ownerId: string, sourcePath: string): Promise<StoredContextFile> {
    const file = await this.#addCopy(ownerId, sourcePath);
    return file.textTries === undefined ? file : this.#readText(ownerId, file);
  }

  /**
   * Reads the PDFs whose text was never read to the end: Bastion was closed meanwhile, or did not
   * read them yet when they were added. One at a time; tells whose got one. Never rejects.
   */
  async readMissingTexts(found: (ownerId: string) => void): Promise<void> {
    if (!this.#readPdf || this.#blocked) return;
    const missing = Object.entries(this.#state.owners).flatMap(([ownerId, { files }]) =>
      files
        .filter((file) => isPdf(file) && !file.text && (file.textTries ?? 0) < MAX_TEXT_TRIES)
        .map((file) => ({ ownerId, file })),
    );
    for (const { ownerId, file } of missing) {
      try {
        if (!(await this.isIntact(ownerId, file))) continue;
        const trying = await this.#update((state) => {
          const current = this.#fileOf(state, ownerId, file.id);
          current.textTries = (current.textTries ?? 0) + 1;
          return current;
        });
        if ((await this.#readText(ownerId, trying)).text) found(ownerId);
      } catch (error) {
        console.error("Unable to read the text of a PDF again:", error);
      }
    }
  }

  async #readText(ownerId: string, file: StoredContextFile): Promise<StoredContextFile> {
    // Outside the queue: a slow PDF holds up no other change.
    const text = (await this.#readPdf?.(this.filePath(ownerId, file)).catch(() => null)) || null;
    try {
      return await this.#keepText(ownerId, file, text);
    } catch (error) {
      console.error("Unable to keep the text of a PDF:", error);
      return file;
    }
  }

  /** Keeps a PDF's text, or that it has none, unless the PDF was removed while it was read. */
  async #keepText(
    ownerId: string,
    { id }: StoredContextFile,
    text: string | null,
  ): Promise<StoredContextFile> {
    return this.#update(async (state) => {
      const file = this.#fileOf(state, ownerId, id);
      if (text === null) {
        file.textTries = MAX_TEXT_TRIES;
        return file;
      }
      const path = this.textPath(ownerId, file);
      const partial = join(dirname(path), PARTIAL_FILE);
      try {
        await writeFile(partial, text, { encoding: "utf8", mode: 0o600 });
        const { size } = await stat(partial);
        const sha256 = await fileSha256(partial);
        await rename(partial, path);
        file.text = { size, sha256 };
        delete file.textTries;
      } catch (error) {
        await rm(partial, { force: true }).catch(() => undefined);
        throw error;
      }
      return file;
    });
  }

  /** A failure leaves nothing behind. */
  async #addCopy(ownerId: string, sourcePath: string): Promise<StoredContextFile> {
    const id = newItemId();
    let folder: string | null = null;
    try {
      return await this.#update(async (state) => {
        const owner = this.#ownerOf(state, ownerId);
        const { files } = owner;
        const source = await realpath(sourcePath);
        const name = contextFileName(source);
        const info = await stat(source);
        if (!info.isFile()) {
          throw new AgentContextError(
            `"${name}" is ${info.isDirectory() ? "a folder" : "not a regular file"}; only files can be added.`,
          );
        }
        checkFile(name, info.size, files);
        folder = join(this.#filesRoot, ownerId, id);
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const partial = join(folder, PARTIAL_FILE);
        await copyFile(source, partial);
        await chmod(partial, 0o600);
        // The original may have grown while it was copied: what counts is the copy.
        const { size } = await stat(partial);
        checkFile(name, size, files);
        const sha256 = await fileSha256(partial);
        await rename(partial, join(folder, name));
        const at = new Date().toISOString();
        const file: StoredContextFile = {
          id,
          name,
          size,
          mimeType: attachmentMetadata(name).mimeType,
          description: "",
          createdAt: at,
          updatedAt: at,
          sha256,
        };
        // Recorded with the file: a reading cut short is known at the next start.
        if (this.#readPdf && isPdf(file)) file.textTries = 1;
        files.push(file);
        isBack(owner, { kind: "file", name });
        return file;
      });
    } catch (error) {
      if (folder) await removeFolder(folder);
      throw error;
    }
  }

  async describeFile(ownerId: string, fileId: string, description: string): Promise<void> {
    const next = description.replace(/\s+/g, " ").trim();
    if (next.length > CONTEXT_LIMITS.fileDescription) {
      throw new AgentContextError(
        `The description has ${formatCount(next.length)} characters; it can have at most ${CONTEXT_LIMITS.fileDescription}.`,
      );
    }
    await this.#update((state) => {
      const file = this.#fileOf(state, ownerId, fileId);
      if (file.description === next) return;
      file.description = next;
      file.updatedAt = new Date().toISOString();
    });
  }

  /** Removes a note, or a file with Bastion's copy of it. */
  async remove(ownerId: string, itemId: string): Promise<void> {
    await this.#update((state) => {
      const owner = this.#ownerOf(state, ownerId);
      const note = owner.notes.find((item) => item.id === itemId);
      const file = owner.files.find((item) => item.id === itemId);
      if (!note && !file) throw new AgentContextError("This item was already removed.");
      owner.notes = owner.notes.filter((item) => item !== note);
      owner.files = owner.files.filter((item) => item !== file);
      if (note) isGone(owner, { kind: "note", name: note.title });
      if (file) isGone(owner, { kind: "file", name: file.name });
    });
    // Always one of Bastion's ids here: the item was found.
    await removeFolder(join(this.#filesRoot, ownerId, itemId));
  }

  /**
   * Forgets everything of an agent or thread that is being deleted. From now on every change for
   * it is refused, also one that already waits its turn.
   */
  async forget(ownerId: string): Promise<void> {
    this.#forgotten.add(ownerId);
    try {
      await this.#forget(ownerId);
    } catch (error) {
      // It was not deleted, then: it goes on as it was.
      this.#forgotten.delete(ownerId);
      throw error;
    }
  }

  async #forget(ownerId: string): Promise<void> {
    // A change still being written may be the one that creates its entry.
    await this.#queue;
    const gone = (suggestion: StoredContextSuggestion) =>
      suggestion.ownerId === ownerId || suggestion.conversationId === ownerId;
    if (!this.owner(ownerId) && !this.#state.suggestions.some(gone)) return;
    await this.#update((state) => {
      delete state.owners[ownerId];
      state.suggestions = state.suggestions.filter((suggestion) => !gone(suggestion));
    });
    await removeFolder(join(this.#filesRoot, ownerId));
  }

  /** Removes what a crash left: item folders that no record names. */
  async #removeLeftovers(): Promise<void> {
    for (const ownerId of await readdir(this.#filesRoot).catch(() => [])) {
      const ownerFolder = join(this.#filesRoot, ownerId);
      if (!(await lstat(ownerFolder)).isDirectory()) continue;
      const kept = new Set(this.owner(ownerId)?.files.map((file) => file.id));
      for (const name of await readdir(ownerFolder)) {
        if (isContextItemId(name) && !kept.has(name)) await removeFolder(join(ownerFolder, name));
      }
      if (kept.size === 0) await rmdir(ownerFolder).catch(() => undefined);
    }
  }

  #refuseForgotten(id: string): void {
    if (this.#forgotten.has(id)) {
      throw new AgentContextError("This agent or thread no longer exists.");
    }
  }

  /** An owner's entry in a state being changed, unless the owner is being deleted. */
  #ownerOf(state: AgentContextState, ownerId: string): StoredContextOwner {
    this.#refuseForgotten(ownerId);
    return ownerOf(state, ownerId);
  }

  #fileOf(state: AgentContextState, ownerId: string, fileId: string): StoredContextFile {
    const file = this.#ownerOf(state, ownerId).files.find((candidate) => candidate.id === fileId);
    if (!file) throw new AgentContextError("This file was already removed.");
    return file;
  }

  /** Runs one change on a copy of the state, writes it, then makes it the state. */
  #update<T>(change: (state: AgentContextState) => T | Promise<T>): Promise<T> {
    const run = this.#queue.then(async () => {
      if (this.#blocked) throw this.#blocked;
      const next = structuredClone(this.#state);
      const result = await change(next);
      // Never saved as something the next start would refuse to read.
      if (!isStoredState(next)) throw new Error("Refusing to save unreadable notes and files.");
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

function isPdf(file: Pick<StoredContextFile, "mimeType">): boolean {
  return file.mimeType === "application/pdf";
}

function newItemId(): string {
  return `ctx-${randomUUID()}`;
}

/** An owner's entry in a state being changed, created on first use. */
function ownerOf(state: AgentContextState, ownerId: string): StoredContextOwner {
  if (!isFolderName(ownerId)) throw new AgentContextError("Unknown agent or thread.");
  if (!Object.hasOwn(state.owners, ownerId)) {
    state.owners[ownerId] = { notes: [], files: [], removed: [] };
  }
  return state.owners[ownerId] as StoredContextOwner;
}

function insertNote(owner: StoredContextOwner, input: ContextNoteInput): ContextNote {
  const { notes } = owner;
  if (notes.length >= CONTEXT_LIMITS.notes) {
    throw new AgentContextError(
      `There are already ${CONTEXT_LIMITS.notes} notes, the most allowed. Remove one first.`,
    );
  }
  const at = new Date().toISOString();
  const note = { id: newItemId(), ...checkedNote(input, notes), createdAt: at, updatedAt: at };
  notes.push(note);
  isBack(owner, { kind: "note", name: note.title });
  return note;
}

/** Records a removed item, unless another one still goes by its name. */
function isGone(owner: StoredContextOwner, item: RemovedContextItem): void {
  const left =
    item.kind === "note"
      ? owner.notes.map(({ title }) => title)
      : owner.files.map(({ name }) => name);
  if (item.name && left.includes(item.name)) return;
  const others = owner.removed.filter((other) => !isSameItem(other, item));
  owner.removed = [...others, item].slice(-MAX_REMOVED);
}

/** An item by that name is there now. An untitled note is not another untitled one come back. */
function isBack(owner: StoredContextOwner, item: RemovedContextItem): void {
  if (!item.name) return;
  owner.removed = owner.removed.filter((other) => !isSameItem(other, item));
}

function isSameItem(one: RemovedContextItem, other: RemovedContextItem): boolean {
  return one.kind === other.kind && one.name === other.name;
}

/** Takes a suggestion out of a state being changed: it is answered only once. */
function takeSuggestion(state: AgentContextState, id: string): StoredContextSuggestion {
  const index = state.suggestions.findIndex((suggestion) => suggestion.id === id);
  if (index < 0) throw new AgentContextError("This suggestion was already handled.");
  return state.suggestions.splice(index, 1)[0] as StoredContextSuggestion;
}

/** Two texts that differ only in spacing or case say the same. */
export function comparableText(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

function sameText(text: string): (other: { text: string }) => boolean {
  const comparable = comparableText(text);
  return (other) => comparableText(other.text) === comparable;
}

/** Refuses a file that does not fit together with the owner's `others`. */
function checkFile(name: string, size: number, others: readonly StoredContextFile[]): void {
  if (others.length >= CONTEXT_LIMITS.files) {
    throw new AgentContextError(
      `"${name}" does not fit: there are already ${CONTEXT_LIMITS.files} files, the most allowed.`,
    );
  }
  if (size > CONTEXT_LIMITS.fileBytes) {
    throw new AgentContextError(
      `"${name}" is ${formatMegabytes(size)}; a context file can have at most ${formatMegabytes(CONTEXT_LIMITS.fileBytes)}.`,
    );
  }
  const total = others.reduce((sum, other) => sum + other.size, size);
  if (total > CONTEXT_LIMITS.filesTotalBytes) {
    throw new AgentContextError(
      `With "${name}", all files would have ${formatMegabytes(total)}; together they can have at most ${formatMegabytes(CONTEXT_LIMITS.filesTotalBytes)}.`,
    );
  }
}

export async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Best effort: what stays is removed at the next start. */
async function removeFolder(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true }).catch((error) =>
    console.error(`Unable to remove ${path}:`, error),
  );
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

/** The name a copy is kept under: always one that `isFolderName` accepts, with its extension. */
export function contextFileName(path: string): string {
  // A name from macOS comes decomposed: its accents would be lost.
  const name = basename(path)
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}._ -]+/gu, "-")
    .replace(/^[.\s]+/, "")
    .trim();
  const found = extname(name);
  const extension = found.length <= MAX_EXTENSION ? found : "";
  const stem = name
    .slice(0, name.length - extension.length)
    .slice(0, MAX_FILE_NAME - extension.length)
    // Half of a character that takes two units.
    .replace(/[\uD800-\uDBFF]$/, "");
  const kept = `${stem}${extension}`.trim();
  return isFolderName(kept) ? kept : "attachment";
}

/** The name of a PDF's text, next to it: never the PDF's own, which does not end in .txt. */
export function contextTextName(name: string): string {
  const extension = ".txt";
  const kept = [...name];
  while (Buffer.byteLength(kept.join("")) + extension.length > MAX_NAME_BYTES) kept.pop();
  return `${kept.join("")}${extension}`;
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

function isStoredCopy(value: Record<string, unknown>): boolean {
  return (
    typeof value.size === "number" &&
    Number.isInteger(value.size) &&
    value.size >= 0 &&
    typeof value.sha256 === "string"
  );
}

function isStoredFile(value: unknown): value is StoredContextFile {
  return (
    isStoredItem(value) &&
    typeof value.name === "string" &&
    isFolderName(value.name) &&
    isStoredCopy(value) &&
    typeof value.mimeType === "string" &&
    typeof value.description === "string" &&
    (value.text === undefined || (isRecord(value.text) && isStoredCopy(value.text))) &&
    (value.textTries === undefined || Number.isInteger(value.textTries))
  );
}

function isStoredSuggestion(value: unknown): value is StoredContextSuggestion {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    isContextItemId(value.id) &&
    typeof value.conversationId === "string" &&
    typeof value.ownerId === "string" &&
    isFolderName(value.ownerId) &&
    typeof value.title === "string" &&
    typeof value.text === "string" &&
    isTimestamp(value.createdAt)
  );
}

function isStoredRemoval(value: unknown): value is RemovedContextItem {
  return (
    isRecord(value) &&
    (value.kind === "note" || value.kind === "file") &&
    typeof value.name === "string"
  );
}

/** What a file saved before suggestions or removed names existed does not have. */
function withDefaults(state: Record<string, unknown>): Record<string, unknown> {
  const owners = isRecord(state.owners)
    ? Object.fromEntries(
        Object.entries(state.owners).map(([ownerId, owner]) => [
          ownerId,
          isRecord(owner) ? { removed: [], ...owner } : owner,
        ]),
      )
    : state.owners;
  return { suggestions: [], toolSessions: [], ...state, owners };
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
        owner.files.every(isStoredFile) &&
        Array.isArray(owner.removed) &&
        owner.removed.every(isStoredRemoval),
    ) &&
    Array.isArray(value.suggestions) &&
    value.suggestions.every(isStoredSuggestion) &&
    Array.isArray(value.toolSessions) &&
    value.toolSessions.every((threadId) => typeof threadId === "string")
  );
}
