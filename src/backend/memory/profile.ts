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

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown }).code === "ENOENT";
}

/** What a registro and its side files take on disk; `size` is the database file's own. */
async function registroBytes(path: string, size: number): Promise<number> {
  let bytes = size;
  for (const suffix of SIDE_FILE_SUFFIXES) bytes += (await fileSize(`${path}${suffix}`)) ?? 0;
  return bytes;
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
    if (isMissing(error)) return [];
    throw new MemoryUnavailableError("cannot_open", { cause: error });
  }
  const files: RegistroFile[] = [];
  for (const botId of names.sort()) {
    if (!isMemoryBotId(botId)) continue;
    const path = join(root, botId, REGISTRO_FILE);
    const size = await fileSize(path);
    if (size === null) continue;
    files.push({ botId, path, bytes: await registroBytes(path, size) });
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
  /** Agents that have a registro, or something else where their registro should be. */
  agents: number;
  /** Events in the registros that could be read. */
  events: number;
  /** What the registros that are files, and their side files, take on disk. */
  bytes: number;
  /**
   * Registros that could not be read: a damaged one, one a newer version wrote, and anything that
   * is not a file to read (a link, a folder, a FIFO, whatever is in an agent's folder that cannot
   * be entered). Or 1 when the memory folder itself could not be listed.
   */
  unreadable: number;
}

/**
 * What is where an agent's registro should be: the file to read, null when nothing is there, or
 * `blocked` for anything that cannot be read as a registro. Only looks: lstat follows no link and
 * opens nothing, so a link is never followed out of the profile and a FIFO, which would make
 * whoever opens it wait for a writer, is never opened.
 */
async function registroAt(root: string, botId: string): Promise<RegistroFile | "blocked" | null> {
  const folder = join(root, botId);
  const path = join(folder, REGISTRO_FILE);
  try {
    // Something that is not a folder is in the agent's place: no registro can be made or read.
    if (!(await lstat(folder)).isDirectory()) return "blocked";
    const info = await lstat(path);
    if (!info.isFile()) return "blocked";
    return { botId, path, bytes: await registroBytes(path, info.size) };
  } catch (error) {
    // A folder with no registro in it is no registro; one that cannot be entered may hide one.
    return isMissing(error) ? null : "blocked";
  }
}

/**
 * Counts for the diagnostics export. Reads each registro on a connection of its own, changes
 * nothing and never rejects: what cannot be read is counted in `unreadable`.
 */
export async function memoryStats(userDataPath: string): Promise<MemoryStats> {
  const stats: MemoryStats = { agents: 0, events: 0, bytes: 0, unreadable: 0 };
  const root = join(userDataPath, MEMORY_FOLDER);
  let names: string[];
  try {
    // A link in place of the memory folder is not followed either.
    if (!(await lstat(root)).isDirectory()) return { ...stats, unreadable: 1 };
    names = await readdir(root);
  } catch (error) {
    return isMissing(error) ? stats : { ...stats, unreadable: 1 };
  }
  for (const botId of names.sort()) {
    if (!isMemoryBotId(botId)) continue;
    const found = await registroAt(root, botId);
    if (found === null) continue;
    stats.agents += 1;
    if (found === "blocked") {
      stats.unreadable += 1;
      continue;
    }
    stats.bytes += found.bytes;
    try {
      stats.events += await countRegistroEvents(found.path);
    } catch {
      stats.unreadable += 1;
    }
  }
  return stats;
}
