import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  rmdir,
  unlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  CONTEXT_FOLDER,
  contextFilePath,
  contextTextPath,
  unavailableText,
} from "./agent-context-instructions";
import {
  type AgentContextStore,
  type ContextCopy,
  fileSha256,
  isContextItemId,
  PARTIAL_FILE,
  type StoredContextFile,
} from "./agent-context-store";
import { isRecord } from "./protocol";

/**
 * Copies of a context's files inside each conversation's own working folder: the one place every
 * provider can read. A copy that is missing or was changed there is made again from Bastion's own,
 * and only Bastion's items are ever replaced or deleted: whatever else is in the folder stays.
 */
export class AgentContextMirror {
  readonly #store: AgentContextStore;
  /** Per workspace: one sync at a time. */
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(store: AgentContextStore) {
    this.#store = store;
  }

  /**
   * Makes a workspace hold exactly the owner's files, as they are when it runs; none without an
   * owner. Resolves to the ids of the files that have no readable copy there, and to
   * unavailableText() of those that only lack their text; never rejects.
   */
  sync(ownerId: string | null, workspacePath: string): Promise<Set<string>> {
    const previous = this.#queues.get(workspacePath) ?? Promise.resolve();
    const run = previous.then(async () => {
      const files = (ownerId && this.#store.owner(ownerId)?.files) || [];
      try {
        return await this.#sync(ownerId ?? "", files, workspacePath);
      } catch (error) {
        console.error(`Unable to copy context files into ${workspacePath}:`, error);
        return new Set(files.map((file) => file.id));
      }
    });
    this.#queues.set(workspacePath, run);
    void run.finally(() => {
      if (this.#queues.get(workspacePath) === run) this.#queues.delete(workspacePath);
    });
    return run;
  }

  async #sync(
    ownerId: string,
    files: readonly StoredContextFile[],
    workspacePath: string,
  ): Promise<Set<string>> {
    const folder = join(workspacePath, CONTEXT_FOLDER);
    let found = await lstatOrNull(folder);
    if (found?.isSymbolicLink()) {
      // Never followed: what it points to is not Bastion's.
      await unlink(folder);
      found = null;
    }
    if (found && !found.isDirectory()) return new Set(files.map((file) => file.id));
    if (!found && files.length === 0) return new Set();
    // Not recursive: a deleted conversation's folder is not brought back.
    if (!found) await mkdir(folder, { mode: 0o700 });

    const current = new Set(files.map((file) => file.id));
    for (const name of await readdir(folder)) {
      if (!isContextItemId(name) || current.has(name)) continue;
      await rm(join(folder, name), { recursive: true, force: true });
    }
    if (files.length === 0) {
      // Fails, as wanted, when the agent or the person keeps something there.
      await rmdir(folder).catch(() => undefined);
      return new Set();
    }

    const unavailable = new Set<string>();
    for (const file of files) {
      try {
        if (!(await this.#place(ownerId, file, workspacePath))) unavailable.add(file.id);
        else if (file.text && !(await this.#placeText(ownerId, file, file.text, workspacePath))) {
          unavailable.add(unavailableText(file));
        }
      } catch (error) {
        console.error(`Unable to copy the context file ${file.name}:`, error);
        unavailable.add(file.id);
      }
    }
    return unavailable;
  }

  /** Whether the file's copy is there, made again if needed. */
  async #place(ownerId: string, file: StoredContextFile, workspacePath: string): Promise<boolean> {
    const target = contextFilePath(workspacePath, file);
    const itemFolder = dirname(target);
    if (!(await this.#store.isIntact(ownerId, file))) {
      await rm(itemFolder, { recursive: true, force: true });
      return false;
    }
    if (await isCopyOf(file, target)) return true;
    await rm(itemFolder, { recursive: true, force: true });
    await mkdir(itemFolder, { mode: 0o700 });
    try {
      await copyTo(this.#store.filePath(ownerId, file), target);
    } catch (error) {
      await rm(itemFolder, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    return true;
  }

  /** The same for a PDF's text, once the PDF itself is there. Without it the PDF still counts. */
  async #placeText(
    ownerId: string,
    file: StoredContextFile,
    text: ContextCopy,
    workspacePath: string,
  ): Promise<boolean> {
    const target = contextTextPath(workspacePath, file);
    try {
      const intact = await this.#store.isTextIntact(ownerId, file);
      if (intact && (await isCopyOf(text, target))) return true;
      await rm(target, { recursive: true, force: true });
      if (intact) await copyTo(this.#store.textPath(ownerId, file), target);
      return intact;
    } catch (error) {
      console.error(`Unable to copy the text of the context file ${file.name}:`, error);
      return false;
    }
  }
}

async function copyTo(source: string, target: string): Promise<void> {
  const partial = join(dirname(target), PARTIAL_FILE);
  // Never through a link left there.
  await rm(partial, { recursive: true, force: true });
  await copyFile(source, partial);
  await chmod(partial, 0o600);
  await rename(partial, target);
}

async function isCopyOf(file: ContextCopy, target: string): Promise<boolean> {
  if (!(await lstatOrNull(dirname(target)))?.isDirectory()) return false;
  const found = await lstatOrNull(target);
  if (!found?.isFile() || found.size !== file.size) return false;
  return (await fileSha256(target)) === file.sha256;
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (isRecord(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) return null;
    throw error;
  }
}
