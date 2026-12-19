import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  copyRegistro,
  countRegistroEvents,
  isMemoryBotId,
  MEMORY_FOLDER,
  MEMORY_STATE_FILE,
  MEMORY_STATE_VERSION,
  MemoryUnavailableError,
  REGISTRO_FILE,
  type RegistroCopyMethod,
} from "./registro";

/**
 * What the profile code in src/main needs from agent memory: the names and the version of what
 * memory keeps in userData, a copy of a registro that is safe to archive, and counts for the
 * diagnostics. Nothing here opens a registro for writing or changes one.
 */
export { MEMORY_FOLDER, MEMORY_STATE_FILE, MEMORY_STATE_VERSION, REGISTRO_FILE };

/** What SQLite keeps beside a database while it is open; never part of a backup. */
const SIDE_FILE_SUFFIXES = ["-wal", "-shm", "-journal"] as const;

/** Whether a file name is a side file of a registro (`registro.sqlite-wal`, `-shm`, `-journal`). */
export function isRegistroSideFile(name: string): boolean {
  return SIDE_FILE_SUFFIXES.some((suffix) => name === `${REGISTRO_FILE}${suffix}`);
}

export interface RegistroFile {
  botId: string;
  /** The database file. */
  path: string;
  /** What the database and its side files take on disk. */
  bytes: number;
}

async function fileSize(path: string): Promise<number | null> {
  try {
    const info = await lstat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

/**
 * The registro of every agent that has one, by agent id. Rejects with a MemoryUnavailableError
 * when the memory folder exists and cannot be listed.
 */
export async function listRegistros(userDataPath: string): Promise<RegistroFile[]> {
  const root = join(userDataPath, MEMORY_FOLDER);
  let names: string[];
  try {
    names = await readdir(root);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return [];
    throw new MemoryUnavailableError("cannot_open", { cause: error });
  }
  const files: RegistroFile[] = [];
  for (const botId of names.sort()) {
    if (!isMemoryBotId(botId)) continue;
    const path = join(root, botId, REGISTRO_FILE);
    const size = await fileSize(path);
    if (size === null) continue;
    let bytes = size;
    for (const suffix of SIDE_FILE_SUFFIXES) bytes += (await fileSize(`${path}${suffix}`)) ?? 0;
    files.push({ botId, path, bytes });
  }
  return files;
}

export interface RegistroSnapshot {
  /** Events in the copy. */
  events: number;
  /** Size of the copy. */
  bytes: number;
}

/**
 * Copies a registro to `destinationPath` as one complete file that opens alone, with every event
 * recorded when the copy was taken, also while the store has the registro open and its last
 * writes are still in the write-ahead log. The source is only read. The destination appears whole
 * or not at all: nothing is left behind on failure.
 *
 * Rejects with a MemoryUnavailableError when the source cannot be read as a registro. `method` is
 * for tests: `vacuum` forces the path used where node:sqlite has no backup().
 */
export async function snapshotRegistro(
  sourcePath: string,
  destinationPath: string,
  options: { method?: RegistroCopyMethod } = {},
): Promise<RegistroSnapshot> {
  const folder = dirname(destinationPath);
  const partial = join(folder, `.${basename(destinationPath)}.${randomUUID()}.partial`);
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    // Created here so that the copy is private from its first byte.
    await writeFile(partial, "", { flag: "wx", mode: 0o600 });
    const { events } = await copyRegistro(sourcePath, partial, options.method);
    const bytes = (await lstat(partial)).size;
    await rename(partial, destinationPath);
    return { events, bytes };
  } catch (error) {
    for (const suffix of ["", ...SIDE_FILE_SUFFIXES]) {
      await rm(`${partial}${suffix}`, { force: true }).catch(() => undefined);
    }
    if (error instanceof MemoryUnavailableError) throw error;
    throw new MemoryUnavailableError("io", { cause: error });
  }
}

/** Numbers only: no agent id, name, text or path. */
export interface MemoryStats {
  /** Agents that have a registro. */
  agents: number;
  /** Events in the registros that could be read. */
  events: number;
  /** What the registros and their side files take on disk. */
  bytes: number;
  /** Registros that could not be read (or 1 when the memory folder itself could not). */
  unreadable: number;
}

/**
 * Counts for the diagnostics export. Reads each registro on a connection of its own, changes
 * nothing and never rejects: what cannot be read is counted in `unreadable`.
 */
export async function memoryStats(userDataPath: string): Promise<MemoryStats> {
  const stats: MemoryStats = { agents: 0, events: 0, bytes: 0, unreadable: 0 };
  let files: RegistroFile[];
  try {
    files = await listRegistros(userDataPath);
  } catch {
    return { ...stats, unreadable: 1 };
  }
  for (const file of files) {
    stats.agents += 1;
    stats.bytes += file.bytes;
    try {
      stats.events += await countRegistroEvents(file.path);
    } catch {
      stats.unreadable += 1;
    }
  }
  return stats;
}
