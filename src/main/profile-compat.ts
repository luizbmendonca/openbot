import { cp, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BOT_STATE_VERSION } from "../backend/bot-store";
import { BROWSER_STATE_VERSION } from "../backend/browser-state";
import { CONNECTION_STATE_VERSION } from "../backend/connections/connection-store";
import { ORIGINS_FILE, ORIGINS_STATE_VERSION } from "../backend/connections/origins/known-origins";
import { CONVERSATION_LOG_STATE_VERSION } from "../backend/conversation-log-store";
import { GROUP_STATE_VERSION, GROUPS_FILE } from "../backend/group-store";
import { MAILBOX_STATE_VERSION } from "../backend/mailbox-store";
import {
  listRegistros,
  MEMORY_FOLDER,
  MEMORY_STATE_FILE,
  MEMORY_STATE_VERSION,
  REGISTRO_FILE,
  type RegistroFile,
  snapshotRegistro,
} from "../backend/memory/profile";
import { MEMORY_WORK_FILE, MEMORY_WORK_STATE_VERSION } from "../backend/memory/work-store";
import { PUBLICATION_STATE_VERSION } from "../backend/publication-store";
import { RESEARCH_STATE_VERSION } from "../backend/research-store";
import { ROUTINE_STATE_VERSION } from "../backend/routine-store";
import { WORKFLOW_STATE_VERSION } from "../backend/workflow-store";
import { APP_NAME } from "../shared/branding";
import { isNewerStateVersion } from "../shared/state-version";
import { SETUP_STATE_VERSION } from "./setup-store";

export const SETUP_FILE = "openbot-setup-v2.json";
export const BROWSER_STATE_FILE = "openbot-browser-state-v1.json";
/** Written after each successful boot: which build last wrote this profile, and its file versions. */
export const PROFILE_MANIFEST_FILE = "profile.json";
export const BACKUPS_FOLDER = "backups";
/**
 * userData folders that belong to the profile (besides the PROFILE_STORES files). The memory
 * folder holds SQLite databases: a backup and a snapshot copy each of them with snapshotRegistro,
 * never as the file on disk.
 */
export const PROFILE_FOLDERS = [
  "research",
  "workflows",
  "attachment-drafts",
  MEMORY_FOLDER,
] as const;
/** Snapshots taken before a new version first opens the profile; older ones are removed. */
export const SNAPSHOTS_TO_KEEP = 3;
/** The research folder joins a snapshot only while it stays below this size. */
export const RESEARCH_SNAPSHOT_LIMIT_BYTES = 50 * 1024 * 1024;
/** Agent memory joins a snapshot only while all of it stays below this size on disk. */
export const MEMORY_SNAPSHOT_LIMIT_BYTES = 200 * 1024 * 1024;
const RESEARCH_FOLDER = "research";

export interface ProfileStore {
  /** File name inside userData. */
  file: string;
  /** What the owner calls this data. */
  label: string;
  /** Highest version this build reads; taken from the store's own constant so it cannot drift. */
  supportedVersion: number;
}

/** Every versioned JSON file in userData. */
export const PROFILE_STORES: readonly ProfileStore[] = [
  { file: "bots.json", label: "Agents and conversations", supportedVersion: BOT_STATE_VERSION },
  { file: "mailbox.json", label: "Inbox", supportedVersion: MAILBOX_STATE_VERSION },
  {
    file: "conversation-log.json",
    label: "Conversation history",
    supportedVersion: CONVERSATION_LOG_STATE_VERSION,
  },
  // Speaks for the memory folder: its databases cannot be read as JSON, so this file carries
  // their version.
  { file: MEMORY_STATE_FILE, label: "Agent memory", supportedVersion: MEMORY_STATE_VERSION },
  { file: MEMORY_WORK_FILE, label: "Memory upkeep", supportedVersion: MEMORY_WORK_STATE_VERSION },
  { file: "routines.json", label: "Routines", supportedVersion: ROUTINE_STATE_VERSION },
  { file: "workflows.json", label: "Workflows", supportedVersion: WORKFLOW_STATE_VERSION },
  { file: "research.json", label: "Research", supportedVersion: RESEARCH_STATE_VERSION },
  { file: "connections.json", label: "Connectors", supportedVersion: CONNECTION_STATE_VERSION },
  { file: ORIGINS_FILE, label: "Connector origins", supportedVersion: ORIGINS_STATE_VERSION },
  {
    file: "publication.json",
    label: "Email sending",
    supportedVersion: PUBLICATION_STATE_VERSION,
  },
  { file: GROUPS_FILE, label: "Groups", supportedVersion: GROUP_STATE_VERSION },
  { file: SETUP_FILE, label: "Setup", supportedVersion: SETUP_STATE_VERSION },
  { file: BROWSER_STATE_FILE, label: "Browser tabs", supportedVersion: BROWSER_STATE_VERSION },
];

export interface NewerStore {
  file: string;
  label: string;
  foundVersion: number;
  supportedVersion: number;
}

/** Set when the profile came from a backup; kept by later manifest writes. */
export interface RestoredFrom {
  backupCreatedAt: string;
  backupAppVersion: string;
  restoredAt: string;
  /** Where the profile in use before the restore was moved. */
  previousDataFolder: string;
  previousWorkspaceFolder: string;
}

export interface ProfileManifest {
  lastWrittenBy: string;
  lastWrittenAt: string;
  stores: Record<string, number>;
  restoredFrom?: RestoredFrom;
}

export interface ProfileInspection {
  /** Files written by a newer Bastion than this one. Empty when the profile can open. */
  newerStores: NewerStore[];
  /** The profile manifest, or null when absent or unreadable. */
  manifest: ProfileManifest | null;
  /** Whether any store file exists: false on a first run. */
  hasStores: boolean;
}

/**
 * Reads only each store file's `version`. Missing files are fine; a corrupt file is left to its
 * store, which refuses to open it as before. Nothing on disk changes.
 */
export async function inspectProfile(
  userDataDir: string,
  stores: readonly ProfileStore[] = PROFILE_STORES,
): Promise<ProfileInspection> {
  const newerStores: NewerStore[] = [];
  let hasStores = false;
  for (const store of stores) {
    const read = await readStoreVersion(join(userDataDir, store.file));
    if (read.exists) hasStores = true;
    if (isNewerStateVersion(read.version, store.supportedVersion)) {
      newerStores.push({
        file: store.file,
        label: store.label,
        foundVersion: read.version as number,
        supportedVersion: store.supportedVersion,
      });
    }
  }
  return { newerStores, manifest: await readProfileManifest(userDataDir), hasStores };
}

export async function readProfileManifest(userDataDir: string): Promise<ProfileManifest | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(userDataDir, PROFILE_MANIFEST_FILE), "utf8"),
    );
    if (
      !isRecord(parsed) ||
      typeof parsed.lastWrittenBy !== "string" ||
      typeof parsed.lastWrittenAt !== "string"
    ) {
      return null;
    }
    const stores: Record<string, number> = {};
    if (isRecord(parsed.stores)) {
      for (const [file, version] of Object.entries(parsed.stores)) {
        if (typeof version === "number") stores[file] = version;
      }
    }
    const restoredFrom = parseRestoredFrom(parsed.restoredFrom);
    return {
      lastWrittenBy: parsed.lastWrittenBy,
      lastWrittenAt: parsed.lastWrittenAt,
      stores,
      ...(restoredFrom ? { restoredFrom } : {}),
    };
  } catch (error) {
    if (isMissing(error) || error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * Records which build last wrote this profile and the version of each store file on disk. A
 * `restoredFrom` already in the manifest is kept unless a new one is given.
 */
export async function writeProfileManifest(
  userDataDir: string,
  appVersion: string,
  now: Date = new Date(),
  stores: readonly ProfileStore[] = PROFILE_STORES,
  restoredFrom?: RestoredFrom,
): Promise<ProfileManifest> {
  const versions = await readStoreVersions(userDataDir, stores);
  const kept = restoredFrom ?? (await readProfileManifest(userDataDir))?.restoredFrom;
  const manifest: ProfileManifest = {
    lastWrittenBy: appVersion,
    lastWrittenAt: now.toISOString(),
    stores: versions,
    ...(kept ? { restoredFrom: kept } : {}),
  };
  const path = join(userDataDir, PROFILE_MANIFEST_FILE);
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporary, path);
  return manifest;
}

export interface NewerProfileMessage {
  title: string;
  message: string;
  detail: string;
}

/** The dialog shown instead of opening a profile that a newer Bastion wrote. */
export function newerProfileMessage(input: {
  currentVersion: string;
  lastWrittenBy: string | null;
  newerStores: readonly Pick<NewerStore, "label">[];
}): NewerProfileMessage {
  const writer =
    input.lastWrittenBy && compareVersions(input.lastWrittenBy, input.currentVersion) > 0
      ? input.lastWrittenBy
      : null;
  const savedBy = writer
    ? `This profile was saved by ${APP_NAME} ${writer}.`
    : `This profile was saved by a newer version of ${APP_NAME}.`;
  const labels = input.newerStores.map((store) => store.label).join(", ");
  const install = writer
    ? `Install ${APP_NAME} ${writer} or newer, or restore a backup.`
    : `Install the newer version of ${APP_NAME}, or restore a backup.`;
  return {
    title: `${APP_NAME} can’t open this profile`,
    message: savedBy,
    detail: `${APP_NAME} ${input.currentVersion} can’t read: ${labels}. Nothing was changed. ${install}`,
  };
}

/** Why agent memory that exists is not, or not all, in a snapshot. */
export type MemoryLeftOut =
  /** All of it together is larger than the limit: none of it was copied. */
  | "over-limit"
  /** The memory folder, or the registro of some agents, could not be copied; the others were. */
  | "unreadable";

export type SnapshotResult =
  | {
      created: true;
      path: string;
      includedResearch: boolean;
      /**
       * True when the copy holds the memory of every agent that has one. False when there is no
       * memory yet, and when memory was left out: `memoryLeftOut` then says why.
       */
      includedMemory: boolean;
      memoryLeftOut?: MemoryLeftOut;
    }
  | { created: false; reason: "first-run" | "same-version" | "not-older" };

/**
 * Copies the profile's JSON files (and the research folder and agent memory when small) into
 * userData/backups/before-<version>-<timestamp>/ when this version opens the profile for the
 * first time. Each agent's registro is copied as one complete database file, without the side
 * files SQLite keeps beside it. Keeps the newest SNAPSHOTS_TO_KEEP snapshots. Callers log a
 * failure and go on; memory left out is no failure: the result says so and `log` gets a line.
 *
 * Every launch calls this, so it is also where a copy that a crash or a kill left half made is
 * removed, whether or not this launch takes a copy of its own.
 */
export async function snapshotBeforeUpgrade(input: {
  userDataDir: string;
  currentVersion: string;
  inspection: ProfileInspection;
  now?: Date;
  stores?: readonly ProfileStore[];
  researchLimitBytes?: number;
  memoryLimitBytes?: number;
  /** Receives the line that says memory was left out. Defaults to console.warn. */
  log?: (line: string) => void;
}): Promise<SnapshotResult> {
  const { userDataDir, currentVersion, inspection } = input;
  const stores = input.stores ?? PROFILE_STORES;
  const manifest = inspection.manifest;
  const backupsRoot = join(userDataDir, BACKUPS_FOLDER);
  await removeInterruptedSnapshots(backupsRoot);
  if (!manifest && !inspection.hasStores) return { created: false, reason: "first-run" };
  if (manifest) {
    if (manifest.lastWrittenBy === currentVersion)
      return { created: false, reason: "same-version" };
    if (compareVersions(manifest.lastWrittenBy, currentVersion) >= 0) {
      return { created: false, reason: "not-older" };
    }
  }

  await mkdir(backupsRoot, { recursive: true, mode: 0o700 });
  const name = `before-${safeSegment(currentVersion)}-${compactTimestamp(input.now ?? new Date())}`;
  const partial = join(backupsRoot, `.${name}.partial`);
  const destination = join(backupsRoot, name);
  await rm(partial, { recursive: true, force: true });
  await mkdir(partial, { recursive: true, mode: 0o700 });
  try {
    for (const file of [...stores.map((store) => store.file), PROFILE_MANIFEST_FILE]) {
      await copyIfPresent(join(userDataDir, file), join(partial, file));
    }
    const researchSource = join(userDataDir, RESEARCH_FOLDER);
    const limit = input.researchLimitBytes ?? RESEARCH_SNAPSHOT_LIMIT_BYTES;
    const researchSize = await folderSize(researchSource, limit);
    const includedResearch = researchSize !== null && researchSize > 0 && researchSize <= limit;
    if (includedResearch) {
      await cp(researchSource, join(partial, RESEARCH_FOLDER), { recursive: true });
    }
    const memory = await copyMemory(
      userDataDir,
      partial,
      input.memoryLimitBytes ?? MEMORY_SNAPSHOT_LIMIT_BYTES,
    );
    // Only a complete snapshot gets its final name, so pruning never counts a partial one.
    await rename(partial, destination);
    await pruneSnapshots(backupsRoot, SNAPSHOTS_TO_KEEP);
    if (memory.note) (input.log ?? ((line: string) => console.warn(line)))(memory.note);
    return {
      created: true,
      path: destination,
      includedResearch,
      includedMemory: memory.included,
      ...(memory.leftOut ? { memoryLeftOut: memory.leftOut } : {}),
    };
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

interface MemoryCopy {
  included: boolean;
  leftOut?: MemoryLeftOut;
  /** The log line for memory left out. Sizes and counts only: no agent, no path. */
  note?: string;
}

/**
 * Copies each agent's registro into `<snapshot>/memory/<agent>/registro.sqlite`, when all of
 * memory is within `limit`. The source may still have a write-ahead log beside it (the app did
 * not close cleanly): snapshotRegistro reads through it and writes one file. Never throws: a
 * snapshot without memory is still a snapshot of everything else.
 */
async function copyMemory(
  userDataDir: string,
  snapshotDir: string,
  limit: number,
): Promise<MemoryCopy> {
  const consequence = "it was left out of the profile copy saved before this update.";
  let registros: RegistroFile[];
  try {
    registros = await listRegistros(userDataDir);
  } catch {
    return {
      included: false,
      leftOut: "unreadable",
      note: `Agent memory could not be read: ${consequence}`,
    };
  }
  if (registros.length === 0) return { included: false };
  const bytes = registros.reduce((sum, registro) => sum + registro.bytes, 0);
  if (bytes > limit) {
    return {
      included: false,
      leftOut: "over-limit",
      note: `Agent memory (${formatBytes(bytes)}) is larger than ${formatBytes(limit)}: ${consequence}`,
    };
  }
  const memoryDir = join(snapshotDir, MEMORY_FOLDER);
  let failed = 0;
  for (const registro of registros) {
    const folder = join(memoryDir, registro.botId);
    try {
      await snapshotRegistro(registro.path, join(folder, REGISTRO_FILE));
    } catch {
      failed += 1;
      // snapshotRegistro leaves no file behind; the folder it made for this agent goes as well.
      await rmdir(folder).catch(() => undefined);
    }
  }
  if (failed === 0) return { included: true };
  await rmdir(memoryDir).catch(() => undefined);
  return {
    included: false,
    leftOut: "unreadable",
    note: `The memory of ${failed} of ${registros.length} agents could not be copied: ${consequence}`,
  };
}

/** Removes all but the newest `keep` snapshot folders. Other folders are never touched. */
export async function pruneSnapshots(backupsRoot: string, keep: number): Promise<string[]> {
  const entries = await readdir(backupsRoot, { withFileTypes: true });
  const snapshots = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, stamp: SNAPSHOT_NAME.exec(entry.name)?.[1] }))
    .filter((entry): entry is { name: string; stamp: string } => Boolean(entry.stamp))
    .sort((left, right) => right.stamp.localeCompare(left.stamp));
  const removed: string[] = [];
  for (const snapshot of snapshots.slice(keep)) {
    await rm(join(backupsRoot, snapshot.name), { recursive: true, force: true });
    removed.push(snapshot.name);
  }
  return removed;
}

const SNAPSHOT_NAME = /^before-.+-(\d{8}T\d{9}Z)$/;
/** The folder a snapshot is made in until it is complete and gets its name. */
const INTERRUPTED_SNAPSHOT_NAME = /^\.before-.+\.partial$/;

/**
 * Removes the snapshots that were never completed (`.before-<version>-<time>.partial`): the app
 * crashed or was killed while it made them. Nothing reads or prunes such a folder, and it holds
 * a private copy of the profile, agent memory included. Only for a launch, when no snapshot is
 * being made. Never throws; any other folder, and anything that is not a folder, is left alone.
 */
export async function removeInterruptedSnapshots(backupsRoot: string): Promise<string[]> {
  const entries = await readdir(backupsRoot, { withFileTypes: true }).catch(() => []);
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !INTERRUPTED_SNAPSHOT_NAME.test(entry.name)) continue;
    try {
      await rm(join(backupsRoot, entry.name), { recursive: true, force: true });
      removed.push(entry.name);
    } catch {
      // Still there at the next launch, which tries again.
    }
  }
  return removed;
}

/**
 * Compares dotted numeric versions ("0.2.0" vs "0.1.11"). A pre-release sorts before its release.
 * Unparseable parts count as 0.
 */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string) => {
    const [core = "", prerelease] = value.trim().replace(/^v/, "").split("-", 2);
    return { parts: core.split(".").map((part) => Number.parseInt(part, 10) || 0), prerelease };
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.parts.length, b.parts.length); index += 1) {
    const difference = (a.parts[index] ?? 0) - (b.parts[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  if (a.prerelease && !b.prerelease) return -1;
  if (!a.prerelease && b.prerelease) return 1;
  return (a.prerelease ?? "").localeCompare(b.prerelease ?? "");
}

/** The `version` of each store file present in a folder. */
export async function readStoreVersions(
  userDataDir: string,
  stores: readonly ProfileStore[] = PROFILE_STORES,
): Promise<Record<string, number>> {
  const versions: Record<string, number> = {};
  for (const store of stores) {
    const read = await readStoreVersion(join(userDataDir, store.file));
    if (typeof read.version === "number") versions[store.file] = read.version;
  }
  return versions;
}

function parseRestoredFrom(value: unknown): RestoredFrom | undefined {
  if (!isRecord(value)) return undefined;
  const keys = [
    "backupCreatedAt",
    "backupAppVersion",
    "restoredAt",
    "previousDataFolder",
    "previousWorkspaceFolder",
  ] as const;
  if (!keys.every((key) => typeof value[key] === "string")) return undefined;
  return {
    backupCreatedAt: value.backupCreatedAt as string,
    backupAppVersion: value.backupAppVersion as string,
    restoredAt: value.restoredAt as string,
    previousDataFolder: value.previousDataFolder as string,
    previousWorkspaceFolder: value.previousWorkspaceFolder as string,
  };
}

async function readStoreVersion(path: string): Promise<{ exists: boolean; version: unknown }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return { exists: false, version: undefined };
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return { exists: true, version: isRecord(parsed) ? parsed.version : undefined };
  } catch {
    // Corrupt: the store itself decides, as it did before this check existed.
    return { exists: true, version: undefined };
  }
}

async function copyIfPresent(source: string, destination: string): Promise<void> {
  try {
    await cp(source, destination, { errorOnExist: false, force: true });
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

/** Total size of a folder, or null when it is missing. Stops counting once past `limit`. */
async function folderSize(path: string, limit: number): Promise<number | null> {
  let total = 0;
  const pending = [path];
  try {
    while (pending.length > 0) {
      const current = pending.pop() as string;
      for (const entry of await readdir(current, { withFileTypes: true })) {
        const child = join(current, entry.name);
        if (entry.isDirectory()) pending.push(child);
        else if (entry.isFile()) total += (await stat(child)).size;
        if (total > limit) return total;
      }
    }
  } catch (error) {
    if (isMissing(error) && total === 0) return null;
    throw error;
  }
  return total;
}

export function compactTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:.]/g, "");
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function safeSegment(value: string): string {
  return value.replace(/[^0-9A-Za-z.+_-]/g, "_");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissing(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
