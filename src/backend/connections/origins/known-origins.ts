import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { OriginProgram } from "../../../shared/ipc";
import { isRecord } from "../../protocol";

export const ORIGINS_STATE_VERSION = 1;
export const ORIGINS_FILE = "connection-origins.json";

const PROGRAMS: readonly OriginProgram[] = [
  "claude-desktop",
  "claude-code",
  "cursor",
  "vscode",
  "file",
];

/** A program Bastion found MCP servers in, and the file it reads there. Codex is implicit. */
export interface KnownOrigin {
  id: string;
  program: OriginProgram;
  path: string;
  label: string;
  addedAt: string;
}

function isKnownOrigin(value: unknown): value is KnownOrigin {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.program === "string" &&
    (PROGRAMS as readonly string[]).includes(value.program) &&
    typeof value.path === "string" &&
    typeof value.label === "string" &&
    typeof value.addedAt === "string"
  );
}

/**
 * Persists the known origins in userData/connection-origins.json. Only a discovery that found MCP
 * servers adds one; nothing here holds a definition or a secret, just where to read again.
 */
export class KnownOriginsStore {
  readonly #path: string;
  #origins: KnownOrigin[] | null = null;
  /** Set when the file is corrupt or from a newer build: it is then never overwritten. */
  #refused: string | null = null;
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataPath: string) {
    this.#path = join(userDataPath, ORIGINS_FILE);
  }

  get path(): string {
    return this.#path;
  }

  async list(): Promise<KnownOrigin[]> {
    return structuredClone(await this.#load());
  }

  async get(id: string): Promise<KnownOrigin | null> {
    return (await this.list()).find((origin) => origin.id === id) ?? null;
  }

  /** Adds the origin, or updates the one with the same id (its first addedAt stays). */
  async add(origin: Omit<KnownOrigin, "addedAt">): Promise<KnownOrigin> {
    const origins = await this.#load();
    if (this.#refused) throw new Error(this.#refused);
    const existing = origins.find((candidate) => candidate.id === origin.id);
    const record: KnownOrigin = {
      id: origin.id,
      program: origin.program,
      path: origin.path,
      label: origin.label,
      addedAt: existing?.addedAt ?? new Date().toISOString(),
    };
    this.#origins = existing
      ? origins.map((candidate) => (candidate.id === origin.id ? record : candidate))
      : [...origins, record];
    await this.#persist();
    return structuredClone(record);
  }

  async #load(): Promise<KnownOrigin[]> {
    if (this.#origins) return this.#origins;
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#path, "utf8"));
      if (
        !isRecord(parsed) ||
        parsed.version !== ORIGINS_STATE_VERSION ||
        !Array.isArray(parsed.origins) ||
        !parsed.origins.every(isKnownOrigin)
      ) {
        this.#refused =
          "The list of origins is corrupt or from a newer version; refusing to overwrite it.";
        this.#origins = [];
      } else {
        this.#origins = structuredClone(parsed.origins);
      }
    } catch (error) {
      if (!(isRecord(error) && error.code === "ENOENT")) {
        this.#refused =
          "The list of origins is corrupt or from a newer version; refusing to overwrite it.";
      }
      this.#origins = [];
    }
    return this.#origins;
  }

  async #persist(): Promise<void> {
    const serialized = `${JSON.stringify({ version: ORIGINS_STATE_VERSION, origins: this.#origins }, null, 2)}\n`;
    const temporaryPath = `${this.#path}.${process.pid}.${randomUUID()}.tmp`;
    this.#writeQueue = this.#writeQueue
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
        await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
        await rename(temporaryPath, this.#path);
      });
    await this.#writeQueue;
  }
}
