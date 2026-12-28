import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { OneShotRequest } from "./agent-setup-drafter";

// What a sealed request of memory upkeep is: one that leaves for Codex from an empty folder of its
// own, once Codex said that every tool server is off. CodexSetupDrafter.prepareSealed makes one.
// The scripts run by bun reach this file, so it never imports the memory record (node:sqlite).

/** In the application's data folder. Neither a backup nor a restore carries it. */
export const UPKEEP_REQUESTS_FOLDER = "upkeep-requests";
const REQUEST_PREFIX = "request-";

/**
 * Why nothing was sent. A code and nothing else: a server's name or Codex's own words could be
 * private. `codex_servers`: Codex lists a server that is not off. `codex_unanswered`: Codex did not
 * say that they are off. `codex_folder`: the folder could not be made.
 */
export type SealRefusal = "codex_servers" | "codex_unanswered" | "codex_folder";

/** A request that is ready to leave. Whoever does not call `generate` calls `release`. */
export interface PreparedRequest {
  /** Sends it, once, and releases it when it ends, however it ends. */
  generate(request: OneShotRequest): Promise<string>;
  /** Removes the folder. It can be called again and never rejects. */
  release(): Promise<void>;
  /** How many servers Codex listed, all of them off, and how long it took to know. */
  seal: { servers: number; ms: number };
}

/**
 * The folders requests of upkeep run in: a new one for each. Nothing could be left in it before
 * by an agent, which can write anywhere on this computer. It is not in the system's temporary
 * folder, where on Linux another user can put a `.git` and a `.codex` above it, which Codex reads.
 */
export class UpkeepFolders {
  readonly #home: string;

  constructor(userDataPath: string) {
    this.#home = join(userDataPath, UPKEEP_REQUESTS_FOLDER);
  }

  /** A new empty folder. Rejects when `upkeep-requests` is a link, a file or cannot be made. */
  async create(): Promise<string> {
    await mkdir(this.#home, { recursive: true, mode: 0o700 });
    if (!(await this.#isOwnFolder())) throw new Error("The folder for requests is not a folder.");
    const path = join(this.#home, `${REQUEST_PREFIX}${randomUUID()}`);
    // Not recursive: it fails if something is there already.
    await mkdir(path, { mode: 0o700 });
    return path;
  }

  /** Removes a folder `create` made, and nothing else. Never rejects: a later launch tries again. */
  async remove(path: string): Promise<void> {
    if (dirname(path) !== this.#home || !basename(path).startsWith(REQUEST_PREFIX)) return;
    if (await this.#isOwnFolder()) await removeTree(path);
  }

  /** Removes what a crash left. Only before the first request. Never rejects. */
  async removeLeftovers(): Promise<void> {
    if (!(await this.#isOwnFolder())) return;
    for (const name of await readdir(this.#home).catch(() => [])) {
      if (name.startsWith(REQUEST_PREFIX)) await removeTree(join(this.#home, name));
    }
  }

  /** Through a link, what is removed could be anybody's. */
  async #isOwnFolder(): Promise<boolean> {
    return lstat(this.#home).then(
      (home) => home.isDirectory(),
      () => false,
    );
  }
}

/** Of a link, `rm` removes the link and not what it leads to. */
async function removeTree(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(
    () => undefined,
  );
}
