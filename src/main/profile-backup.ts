import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  isRegistroSideFile,
  MEMORY_FOLDER,
  REGISTRO_FILE,
  snapshotRegistro,
} from "../backend/memory/profile";
import { APP_NAME } from "../shared/branding";
import {
  compactTimestamp,
  formatBytes,
  inspectProfile,
  PROFILE_FOLDERS,
  PROFILE_MANIFEST_FILE,
  PROFILE_STORES,
  type ProfileStore,
  readProfileManifest,
  readStoreVersions,
  writeProfileManifest,
} from "./profile-compat";
import {
  extractZip,
  readZipEntries,
  readZipEntry,
  ZIP_MAX_ENTRIES,
  ZipError,
  ZipWriter,
} from "./zip-archive";

/**
 * Complete profile backups (format 2) and their restore.
 *
 * A backup is a ZIP with `manifest.json`, `userData/` (the profile's JSON stores, profile.json,
 * research/, workflows/, attachment-drafts/ and memory/) and `workspace/` (~/OpenBot/Bots,
 * ~/OpenBot/Threads and ~/OpenBot/Shared). The Gmail app password is removed. Restoring never
 * deletes the profile in use: it is moved aside to `<userData>.before-restore-<time>` and
 * `~/OpenBot.before-restore-<time>`.
 *
 * memory/ holds one SQLite database per agent (its registro), open and written while the app
 * runs. A backup never copies that file as it is on disk: it archives a copy made by
 * snapshotRegistro, one complete file that opens alone, and never the `-wal` and `-shm` files
 * SQLite keeps beside the original.
 */

export const BACKUP_SCHEMA_VERSION = 2;
export const BACKUP_FORMAT = "bastion-profile-backup";
export const BACKUP_MANIFEST_ENTRY = "manifest.json";
const USER_DATA_PREFIX = "userData";
const WORKSPACE_PREFIX = "workspace";
/**
 * ~/OpenBot folders a backup carries. Downloads stays out: the browser's files, not the agents'.
 * A backup from before Threads has no Threads folder: restoring it leaves none.
 */
export const WORKSPACE_FOLDERS = ["Bots", "Threads", "Shared"] as const;
export const RESTORE_PENDING_FILE = "restore-pending.json";
const RESTORE_STAGING_PREFIX = "restore-staging-";
const RESTORE_FAILED_PREFIX = "restore-failed-";
/**
 * userData/backup-snapshots-<id>/: the registro copies of a backup being written. Private, inside
 * the profile so that no conversation text reaches a shared temporary folder, and removed when
 * the backup ends, however it ends.
 */
export const BACKUP_SNAPSHOTS_PREFIX = "backup-snapshots-";
const PUBLICATION_FILE = "publication.json";
/** Direct connections' keys and sign-ins (see DirectSecretStore): never part of a backup. */
const CONNECTION_SECRETS_FILE = "connection-secrets.json";
/**
 * Folders never part of a backup, with the reason the manifest records. node_modules is rebuilt by
 * `bun install`/`npm install`; a git history is reproducible from its remote. Both can hold tens of
 * thousands of files, more than a backup can hold.
 */
const SKIPPED_FOLDER_NAMES = new Map([
  ["node_modules", "rebuilt by its tools"],
  [".git", "git history, reproducible from its remote"],
]);

export interface BackupLimits {
  /** A larger single file is left out and listed in `skipped`. */
  maxFileBytes: number;
  /** A larger backup is refused before anything is written. */
  maxTotalBytes: number;
  /** Files and folders a backup may hold, the manifest included; more is refused before writing. */
  maxEntries?: number;
}

export const DEFAULT_BACKUP_LIMITS: BackupLimits = {
  maxFileBytes: 1024 * 1024 * 1024,
  maxTotalBytes: 3.5 * 1024 * 1024 * 1024,
};

export const BACKUP_INCLUDES = [
  "Agents, their settings and conversation snapshots (bots.json)",
  "Conversation history kept across model changes (conversation-log.json)",
  "Agent memory: each agent's searchable record of its whole conversation (memory.json, memory/)",
  "Inbox, queues and attachment drafts",
  "Routines, research and connectors",
  "Email sends and the connected Gmail address's history (without its app password)",
  "Setup and browser tabs",
  "Agent workspaces (~/OpenBot/Bots), thread workspaces (~/OpenBot/Threads) and shared files (~/OpenBot/Shared)",
] as const;

export const BACKUP_EXCLUDES = [
  "Gmail app password: enter it again after a restore",
  "Access of servers configured directly in Bastion (keys, sign-ins and secret values, connection-secrets.json): connect them again after a restore",
  "Full conversation history kept by the provider CLIs (~/.codex, ~/.claude, Copilot, ~/.gemini, ~/.grok) and their sign-ins",
  "Browser cookies, sign-ins and cache",
  "Browser downloads (~/OpenBot/Downloads)",
  "Automatic copies (backups/), node_modules and .git folders",
  "Links (symlinks) and files over 1 GB",
] as const;

export class BackupError extends Error {}

export interface BackupFile {
  path: string;
  size: number;
  sha256: string;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  schemaVersion: typeof BACKUP_SCHEMA_VERSION;
  appName: string;
  appVersion: string;
  createdAt: string;
  platform: string;
  /** The `version` of each store file in the backup. */
  stores: Record<string, number>;
  includes: string[];
  excludes: string[];
  secretsRemoved: string[];
  skipped: { path: string; reason: string }[];
  directories: string[];
  files: BackupFile[];
}

export interface BackupSource {
  userDataDir: string;
  /** ~/OpenBot */
  workspaceRoot: string;
  appVersion: string;
  platform: string;
  now?: Date;
  stores?: readonly ProfileStore[];
  limits?: BackupLimits;
  /** Tests: the copy of a registro to use. Defaults to snapshotRegistro. */
  snapshotRegistro?: RegistroCopier;
}

/** Writes a complete copy of the registro at `sourcePath` to `destinationPath`, or rejects. */
export type RegistroCopier = (sourcePath: string, destinationPath: string) => Promise<unknown>;

export interface BackupSummary {
  fileCount: number;
  totalBytes: number;
  skipped: { path: string; reason: string }[];
}

/** The userData entries a backup carries and a restore swaps; Chromium's own files never are. */
export function profileItems(stores: readonly ProfileStore[] = PROFILE_STORES): string[] {
  return [...stores.map((store) => store.file), PROFILE_MANIFEST_FILE, ...PROFILE_FOLDERS];
}

interface PlannedFile {
  archivePath: string;
  sourcePath: string;
  size: number;
  modified: Date;
}

/** A registro found under userData/memory: archived as a copy of it, never as it is on disk. */
interface PlannedRegistro {
  archivePath: string;
  sourcePath: string;
  /** Size of the database file on disk; its write-ahead log may hold more. */
  size: number;
}

interface BackupPlan {
  files: PlannedFile[];
  directories: string[];
  skipped: { path: string; reason: string }[];
  /**
   * Set while collecting userData/memory: a registro found there is listed here instead of in
   * `files`, and the side files SQLite keeps beside it are not listed at all.
   */
  registros?: PlannedRegistro[];
}

/** Writes a complete backup to `destination` (replaced only once the archive is complete). */
export async function writeProfileBackup(
  destination: string,
  source: BackupSource,
): Promise<BackupSummary> {
  const snapshotsDir = join(source.userDataDir, `${BACKUP_SNAPSHOTS_PREFIX}${randomUUID()}`);
  try {
    return await writeBackup(destination, source, snapshotsDir);
  } finally {
    // The registro copies leave with the backup, whether it was written, refused or failed.
    await rm(snapshotsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
      () => undefined,
    );
  }
}

async function writeBackup(
  destination: string,
  source: BackupSource,
  snapshotsDir: string,
): Promise<BackupSummary> {
  const stores = source.stores ?? PROFILE_STORES;
  const limits = source.limits ?? DEFAULT_BACKUP_LIMITS;
  const files: PlannedFile[] = [];
  const directories: string[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const registros: PlannedRegistro[] = [];
  const plan: BackupPlan = { files, directories, skipped };
  const collect = async (diskPath: string, archivePath: string, into: BackupPlan = plan) =>
    collectEntry(diskPath, archivePath, limits, into);

  for (const item of profileItems(stores)) {
    await collect(
      join(source.userDataDir, item),
      `${USER_DATA_PREFIX}/${item}`,
      item === MEMORY_FOLDER ? { ...plan, registros } : plan,
    );
  }
  for (const folder of WORKSPACE_FOLDERS) {
    await collect(join(source.workspaceRoot, folder), `${WORKSPACE_PREFIX}/${folder}`);
  }
  // Without ZIP64 an archive holds at most 65,534 entries: refuse now rather than fail midway.
  const maxEntries = limits.maxEntries ?? ZIP_MAX_ENTRIES;
  const refuseOverLimits = () => {
    const entryCount = files.length + directories.length + 1;
    if (entryCount > maxEntries) {
      throw new BackupError(
        `This backup would hold ${formatCount(entryCount)} files; the limit is ${formatCount(maxEntries)}. Move large repositories out of ~/OpenBot/Bots, Threads or Shared and try again.`,
      );
    }
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > limits.maxTotalBytes) {
      throw new BackupError(
        `Your ${APP_NAME} data is ${formatBytes(totalBytes)}, more than a backup can hold (${formatBytes(limits.maxTotalBytes)}). Move large files out of ~/OpenBot/Bots, ~/OpenBot/Threads and ~/OpenBot/Shared, then try again.`,
      );
    }
  };
  // Checked before any registro is copied, and again as each copy joins the plan: a backup that
  // is already too large is refused without copying anything, and one that becomes too large
  // stops copying at once.
  refuseOverLimits();
  await planRegistroCopies(
    registros,
    snapshotsDir,
    limits,
    plan,
    source.snapshotRegistro ?? snapshotRegistro,
    refuseOverLimits,
  );

  const candidate = join(dirname(destination), `.${basename(destination)}.${randomUUID()}.partial`);
  const writer = await ZipWriter.create(candidate);
  try {
    const written: BackupFile[] = [];
    const secretsRemoved: string[] = [];
    // The file is never collected; the note tells a restore why those servers need connecting.
    if (await exists(join(source.userDataDir, CONNECTION_SECRETS_FILE))) {
      secretsRemoved.push(
        `${CONNECTION_SECRETS_FILE}: access of servers configured directly in Bastion (connect them again)`,
      );
    }
    for (const directory of directories) await writer.addDirectory(directory);
    for (const file of files) {
      if (file.archivePath === `${USER_DATA_PREFIX}/${PUBLICATION_FILE}`) {
        const stripped = await withoutSecrets(file.sourcePath);
        if (stripped.removed) secretsRemoved.push(`${PUBLICATION_FILE}: Gmail app password`);
        if (!stripped.data) {
          skipped.push({ path: file.archivePath, reason: "unreadable, left out" });
          continue;
        }
        const added = await writer.addBuffer(file.archivePath, stripped.data, file.modified);
        written.push({ path: file.archivePath, ...added });
        continue;
      }
      try {
        const added = await writer.addFile(file.archivePath, file.sourcePath, file.modified);
        written.push({ path: file.archivePath, ...added });
      } catch (error) {
        // A file removed while the backup runs (an agent cleaning up) is not an error.
        if (!isMissing(error)) throw error;
        skipped.push({ path: file.archivePath, reason: "removed during the backup" });
      }
    }
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      appName: APP_NAME,
      appVersion: source.appVersion,
      createdAt: (source.now ?? new Date()).toISOString(),
      platform: source.platform,
      stores: await readStoreVersions(source.userDataDir, stores),
      includes: [...BACKUP_INCLUDES],
      excludes: [...BACKUP_EXCLUDES],
      secretsRemoved,
      skipped,
      directories,
      files: written,
    };
    await writer.addBuffer(
      BACKUP_MANIFEST_ENTRY,
      Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
    );
    await writer.close();
    await rename(candidate, destination);
    return {
      fileCount: written.length,
      totalBytes: written.reduce((sum, file) => sum + file.size, 0),
      skipped,
    };
  } catch (error) {
    await writer.abort();
    await rm(candidate, { force: true });
    throw error;
  }
}

/**
 * Plans each registro as a copy made by `copy` (snapshotRegistro): one complete database file,
 * also while the app has the registro open and its last writes are only in the write-ahead log.
 * The copies go to `folder`, which the caller removes. A registro over the per-file limit, or one
 * that cannot be copied, is listed in `skipped` and the backup goes on without it.
 */
async function planRegistroCopies(
  registros: readonly PlannedRegistro[],
  folder: string,
  limits: BackupLimits,
  plan: BackupPlan,
  copy: RegistroCopier,
  refuseOverLimits: () => void,
): Promise<void> {
  const tooLarge = `larger than ${formatBytes(limits.maxFileBytes)}`;
  for (const [index, registro] of registros.entries()) {
    // The limit every file has, on the file as it is on disk: no copy is made of one over it.
    if (registro.size > limits.maxFileBytes) {
      plan.skipped.push({ path: registro.archivePath, reason: tooLarge });
      continue;
    }
    const copyPath = join(folder, `${index}-${REGISTRO_FILE}`);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await copy(registro.sourcePath, copyPath);
      info = await lstat(copyPath);
    } catch {
      await rm(copyPath, { force: true }).catch(() => undefined);
      // An agent deleted while the backup runs took its registro with it: not an error.
      const present = await exists(registro.sourcePath).catch(() => true);
      plan.skipped.push({
        path: registro.archivePath,
        reason: present ? "could not be copied, left out" : "removed during the backup",
      });
      continue;
    }
    // The copy also holds what was only in the write-ahead log: it can be larger than the file.
    if (info.size > limits.maxFileBytes) {
      await rm(copyPath, { force: true }).catch(() => undefined);
      plan.skipped.push({ path: registro.archivePath, reason: tooLarge });
      continue;
    }
    plan.files.push({
      archivePath: registro.archivePath,
      sourcePath: copyPath,
      size: info.size,
      modified: info.mtime,
    });
    refuseOverLimits();
  }
}

async function collectEntry(
  diskPath: string,
  archivePath: string,
  limits: BackupLimits,
  into: BackupPlan,
): Promise<void> {
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(diskPath);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  if (info.isSymbolicLink()) {
    into.skipped.push({ path: archivePath, reason: "link" });
    return;
  }
  if (info.isFile()) {
    if (into.registros) {
      const name = basename(diskPath);
      // SQLite's side files are never archived: the copy of the registro holds what they hold.
      if (isRegistroSideFile(name)) return;
      if (name === REGISTRO_FILE) {
        into.registros.push({ archivePath, sourcePath: diskPath, size: info.size });
        return;
      }
    }
    if (info.size > limits.maxFileBytes) {
      into.skipped.push({
        path: archivePath,
        reason: `larger than ${formatBytes(limits.maxFileBytes)}`,
      });
      return;
    }
    into.files.push({ archivePath, sourcePath: diskPath, size: info.size, modified: info.mtime });
    return;
  }
  if (!info.isDirectory()) {
    into.skipped.push({ path: archivePath, reason: "not a regular file" });
    return;
  }
  into.directories.push(archivePath);
  const children = await readdir(diskPath).catch((error: unknown) => {
    if (isMissing(error)) return [] as string[];
    throw error;
  });
  for (const name of children.sort()) {
    const childArchivePath = `${archivePath}/${name}`;
    const skipReason = SKIPPED_FOLDER_NAMES.get(name);
    if (skipReason) {
      into.skipped.push({ path: childArchivePath, reason: skipReason });
      continue;
    }
    if (name.includes("\\") || name === "." || name === "..") {
      into.skipped.push({ path: childArchivePath, reason: "unsupported name" });
      continue;
    }
    await collectEntry(join(diskPath, name), childArchivePath, limits, into);
  }
}

/**
 * The publication state without the connected Gmail account: its app password is encrypted with
 * this computer's keychain and must not travel. The restored profile shows Gmail as not connected,
 * and waiting sends wait for a connection, as after Disconnect.
 */
async function withoutSecrets(path: string): Promise<{ data: Buffer | null; removed: boolean }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch {
    // Unreadable: it could still hold the secret, so it stays out of the backup.
    return { data: null, removed: false };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { data: null, removed: false };
  }
  const state = parsed as Record<string, unknown>;
  const removed = state.connector !== null && state.connector !== undefined;
  const copy = { ...state, connector: null };
  return { data: Buffer.from(`${JSON.stringify(copy, null, 2)}\n`, "utf8"), removed };
}

/**
 * The detail of the "Backup saved" dialog: what was saved and, when something was left out, the
 * first five items. An agent's memory left out is named before anything else, so it is never
 * among the items the dialog only counts.
 */
export function backupSavedDetail(summary: BackupSummary): string {
  const skipped = summary.skipped.filter((item) => item.reason !== "rebuilt by its tools");
  const memoryPrefix = `${USER_DATA_PREFIX}/${MEMORY_FOLDER}/`;
  const leftOut = [
    ...skipped.filter((item) => item.path.startsWith(memoryPrefix)),
    ...skipped.filter((item) => !item.path.startsWith(memoryPrefix)),
  ];
  return [
    `${summary.fileCount} files (${formatBytes(summary.totalBytes)}). The Gmail app password is never included: enter it again after a restore.`,
    leftOut.length > 0
      ? `Left out: ${leftOut
          .slice(0, 5)
          .map((item) => `${item.path} (${item.reason})`)
          .join(", ")}${leftOut.length > 5 ? ` and ${leftOut.length - 5} more` : ""}.`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

// ---------------------------------------------------------------------------------------------
// Restore

export class RestoreRefusal extends Error {
  readonly detail: string;
  constructor(message: string, detail: string) {
    super(message);
    this.detail = detail;
  }
}

export interface StagedRestore {
  /** Extracted, checked backup inside userData (same volume as the profile). */
  stagingDir: string;
  manifest: BackupManifest;
  /** Where the profile in use will be moved: a sibling of userData. */
  asideUserDataDir: string;
  /** Where ~/OpenBot/Bots, Threads and Shared will be moved. */
  asideWorkspaceDir: string;
}

export interface StageRestoreInput {
  zipPath: string;
  userDataDir: string;
  workspaceRoot: string;
  currentVersion: string;
  now?: Date;
  stores?: readonly ProfileStore[];
  /** Largest total size a backup may expand to. */
  maxExpandedBytes?: number;
}

/**
 * Extracts a backup into userData/restore-staging-<time> and checks it: safe paths only, every
 * file listed in the manifest with a matching SHA-256, and no store newer than this build reads.
 * Nothing in the profile changes; a refused backup leaves no staging folder.
 */
export async function stageRestore(input: StageRestoreInput): Promise<StagedRestore> {
  const stores = input.stores ?? PROFILE_STORES;
  const stamp = compactTimestamp(input.now ?? new Date());
  if (await exists(join(input.userDataDir, RESTORE_PENDING_FILE))) {
    throw new RestoreRefusal(
      "A restore is already waiting",
      `Quit and reopen ${APP_NAME} to finish it before restoring another backup.`,
    );
  }
  let entries: Awaited<ReturnType<typeof readZipEntries>>;
  try {
    entries = await readZipEntries(input.zipPath, {
      maxTotalBytes: input.maxExpandedBytes ?? 8 * 1024 * 1024 * 1024,
    });
  } catch (error) {
    if (error instanceof ZipError) throw notABackup(error.message);
    throw error;
  }
  const manifestEntry = entries.find((entry) => entry.name === BACKUP_MANIFEST_ENTRY);
  if (!manifestEntry) {
    if (entries.some((entry) => basename(entry.name) === "openbot-data.json")) {
      throw new RestoreRefusal(
        "This backup is in an older format",
        `It was exported by an earlier ${APP_NAME} (format 1), which saved only agents and conversation snapshots. It can't be restored. Its files stay readable in the ZIP.`,
      );
    }
    throw notABackup(`The file has no ${BACKUP_MANIFEST_ENTRY}.`);
  }
  if (manifestEntry.size > 64 * 1024 * 1024) throw notABackup("The manifest is too large.");
  const manifest = parseManifest(await readZipEntry(input.zipPath, manifestEntry));
  const allowed = profileItems(stores);
  const listed = new Map(manifest.files.map((file) => [file.path, file]));
  for (const entry of entries) {
    if (entry.name === BACKUP_MANIFEST_ENTRY) continue;
    if (!isRestorablePath(entry.name, allowed, entry.directory)) {
      throw notABackup(`"${entry.name}" is not part of a ${APP_NAME} profile.`);
    }
    if (!entry.directory && !listed.has(entry.name)) {
      throw notABackup(`"${entry.name}" is not listed in the manifest.`);
    }
  }
  const present = new Set(entries.filter((entry) => !entry.directory).map((entry) => entry.name));
  for (const file of manifest.files) {
    if (!present.has(file.path)) throw notABackup(`"${file.path}" is missing from the backup.`);
  }

  const stagingDir = join(input.userDataDir, `${RESTORE_STAGING_PREFIX}${stamp}`);
  const partial = `${stagingDir}.partial`;
  await rm(partial, { recursive: true, force: true });
  await mkdir(partial, { recursive: true, mode: 0o700 });
  try {
    try {
      await extractZip(input.zipPath, partial, entries);
    } catch (error) {
      if (error instanceof ZipError) throw notABackup(error.message);
      throw error;
    }
    for (const file of manifest.files) {
      const actual = await sha256Of(join(partial, ...file.path.split("/")));
      if (actual !== file.sha256) {
        throw new RestoreRefusal(
          "This backup is damaged",
          `${file.path} doesn't match its checksum. Nothing was changed.`,
        );
      }
    }
    const inspection = await inspectProfile(join(partial, USER_DATA_PREFIX), stores);
    if (inspection.newerStores.length > 0) {
      const labels = inspection.newerStores.map((store) => store.label).join(", ");
      throw new RestoreRefusal(
        `This backup is from a newer ${APP_NAME}`,
        `It was made by ${APP_NAME} ${manifest.appVersion}. ${APP_NAME} ${input.currentVersion} can't read: ${labels}. Install ${APP_NAME} ${manifest.appVersion} or newer, then restore it. Nothing was changed.`,
      );
    }
    await rm(stagingDir, { recursive: true, force: true });
    await rename(partial, stagingDir);
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return {
    stagingDir,
    manifest,
    asideUserDataDir: asideFolderFor(input.userDataDir, stamp),
    asideWorkspaceDir: asideFolderFor(input.workspaceRoot, stamp),
  };
}

/** `/x/OpenBot` → `/x/OpenBot.before-restore-<stamp>` */
export function asideFolderFor(folder: string, stamp: string): string {
  return join(dirname(folder), `${basename(folder)}.before-restore-${stamp}`);
}

function isRestorablePath(path: string, allowed: readonly string[], directory: boolean): boolean {
  const [prefix, first, ...rest] = path.split("/");
  if (prefix === USER_DATA_PREFIX) {
    if (!first) return directory;
    if (!allowed.includes(first)) return false;
    const isFolderItem = (PROFILE_FOLDERS as readonly string[]).includes(first);
    if (rest.length === 0 && directory !== isFolderItem) return false;
    // A backup holds each registro as one complete file. A write-ahead log restored beside it
    // would be replayed over the database: no backup made here has one, and none is accepted.
    if (first === MEMORY_FOLDER && rest.some(isRegistroSideFile)) return false;
    // Store files and profile.json are single files; folders may hold anything below them.
    return rest.length === 0 || (PROFILE_FOLDERS as readonly string[]).includes(first);
  }
  if (prefix === WORKSPACE_PREFIX) {
    if (!first) return directory;
    return (
      (WORKSPACE_FOLDERS as readonly string[]).includes(first) && (rest.length > 0 || directory)
    );
  }
  return false;
}

function parseManifest(data: Buffer): BackupManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString("utf8"));
  } catch {
    throw notABackup("Its manifest is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw notABackup("Its manifest is not valid.");
  }
  const value = parsed as Record<string, unknown>;
  if (typeof value.schemaVersion === "number" && value.schemaVersion > BACKUP_SCHEMA_VERSION) {
    throw new RestoreRefusal(
      `This backup is from a newer ${APP_NAME}`,
      `It uses backup format ${value.schemaVersion}${typeof value.appVersion === "string" ? ` (${APP_NAME} ${value.appVersion})` : ""}. Install a newer ${APP_NAME} to restore it. Nothing was changed.`,
    );
  }
  if (value.format !== BACKUP_FORMAT || value.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw notABackup("Its manifest is not a profile backup.");
  }
  if (
    typeof value.appVersion !== "string" ||
    typeof value.createdAt !== "string" ||
    !Array.isArray(value.files) ||
    !value.files.every(
      (file: unknown) =>
        typeof file === "object" &&
        file !== null &&
        typeof (file as BackupFile).path === "string" &&
        typeof (file as BackupFile).size === "number" &&
        typeof (file as BackupFile).sha256 === "string" &&
        /^[0-9a-f]{64}$/.test((file as BackupFile).sha256),
    )
  ) {
    throw notABackup("Its manifest is incomplete.");
  }
  return value as unknown as BackupManifest;
}

function notABackup(reason: string): RestoreRefusal {
  return new RestoreRefusal(
    `This file isn't a ${APP_NAME} backup`,
    `${reason} Choose a backup made with “Back up data…”. Nothing was changed.`,
  );
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

// ---------------------------------------------------------------------------------------------
// The swap at the next launch
//
// restore-pending.json records the restore and its phase. Each phase only moves (renames)
// entries, one at a time, and every move is idempotent, so a launch that finds the file runs
// the remaining moves again from its phase:
//
//   staged        Written by the running app after the person confirmed; nothing moved yet.
//   moving-aside  Each profile item (PROFILE_STORES files, profile.json, research/, workflows/,
//                 attachment-drafts/, memory/) moves from userData to
//                 <userData>.before-restore-<time>, then ~/OpenBot/Bots, Threads and Shared to
//                 ~/OpenBot.before-restore-<time>. An item still at its source was not moved yet.
//                 memory/ moves whole, with any write-ahead log a registro still had, so no log
//                 of the replaced profile is ever left beside a restored database; a backup
//                 without memory leaves no memory/ and no memory.json behind.
//   moving-in     Each item moves from the staging folder into userData and ~/OpenBot. Anything
//                 at a target in this phase came from the staging folder: the originals already
//                 left and nothing else runs before the swap.
//   (finish)      profile.json gets `restoredFrom`; the empty staging folder, any aside folder
//                 that stayed empty and restore-pending.json are removed.
//
// Chromium's own files in userData (Local Storage, Cookies, …) and backups/ never move: Electron
// holds them open. A move between volumes (staging → ~/OpenBot) copies to `<target>.restore-partial`,
// removes the staged copy, then renames; a launch finding only the partial renames it.
//
// When a move fails with an error (not a crash), the swap rolls back, and records that first:
//
//   rolling-back  `rollback.step` says where the rollback is. moving-out (only when the failure
//                 came in moving-in): each moved-in item returns to the staging folder; anything
//                 at a target came from there, as the originals are all aside. returning: each
//                 original returns from the aside folders to where it was. The step is saved
//                 before returning starts, so a resumed rollback never takes a returned original
//                 for a moved-in item.
//   (finish)      The pending file becomes restore-failed-<time>.json and the profile is as before
//                 the restore; the staging folder and empty aside folders are removed.
//
// When the rollback itself fails (or the app crashes during it), the error is thrown and the
// pending file stays in rolling-back, so the next launch resumes the rollback, never the restore;
// nothing is deleted.

export type RestorePhase = "staged" | "moving-aside" | "moving-in" | "rolling-back";

export type RollbackStep = "moving-out" | "returning";

const RESTORE_PHASES: readonly RestorePhase[] = [
  "staged",
  "moving-aside",
  "moving-in",
  "rolling-back",
];

export interface RestorePending {
  version: 1;
  phase: RestorePhase;
  /** Folder name inside userData. */
  staging: string;
  asideUserDataDir: string;
  asideWorkspaceDir: string;
  backupCreatedAt: string;
  backupAppVersion: string;
  requestedAt: string;
  /** Present in rolling-back: where the rollback is and the error that started it. */
  rollback?: { step: RollbackStep; error: string };
}

export async function writeRestorePending(
  userDataDir: string,
  staged: StagedRestore,
  now: Date = new Date(),
): Promise<RestorePending> {
  const pending: RestorePending = {
    version: 1,
    phase: "staged",
    staging: basename(staged.stagingDir),
    asideUserDataDir: staged.asideUserDataDir,
    asideWorkspaceDir: staged.asideWorkspaceDir,
    backupCreatedAt: staged.manifest.createdAt,
    backupAppVersion: staged.manifest.appVersion,
    requestedAt: now.toISOString(),
  };
  await savePending(userDataDir, pending);
  return pending;
}

export async function readRestorePending(userDataDir: string): Promise<RestorePending | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(userDataDir, RESTORE_PENDING_FILE), "utf8"));
  } catch (error) {
    if (isMissing(error)) return null;
    throw new Error(`${RESTORE_PENDING_FILE} is unreadable.`);
  }
  const value = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<
    string,
    unknown
  >;
  const strings = [
    "staging",
    "asideUserDataDir",
    "asideWorkspaceDir",
    "backupCreatedAt",
    "backupAppVersion",
    "requestedAt",
  ];
  if (
    value.version !== 1 ||
    !RESTORE_PHASES.includes(value.phase as RestorePhase) ||
    !strings.every((key) => typeof value[key] === "string") ||
    (value.phase === "rolling-back" && !isRollbackState(value.rollback))
  ) {
    throw new Error(`${RESTORE_PENDING_FILE} is not valid.`);
  }
  return value as unknown as RestorePending;
}

function isRollbackState(value: unknown): value is RestorePending["rollback"] {
  if (typeof value !== "object" || value === null) return false;
  const rollback = value as Record<string, unknown>;
  return (
    (rollback.step === "moving-out" || rollback.step === "returning") &&
    typeof rollback.error === "string"
  );
}

export type RestoreOutcome =
  | { kind: "none" }
  | { kind: "restored"; pending: RestorePending }
  | { kind: "discarded"; reason: string }
  | { kind: "rolled-back"; error: string };

export interface ApplyRestoreInput {
  userDataDir: string;
  workspaceRoot: string;
  /** This build: written to profile.json only when the backup had none. */
  appVersion: string;
  now?: Date;
  stores?: readonly ProfileStore[];
  /** Tests: the moves to use. Defaults to fs.rename. */
  rename?: (from: string, to: string) => Promise<void>;
  /**
   * Tests: called after each step; throwing SimulatedCrash stops without a rollback (or, during a
   * rollback, stops it the same way).
   */
  afterStep?: (step: string) => void;
}

/** Thrown by a test's afterStep to stop the swap the way a crash would. */
export class SimulatedCrash extends Error {}

/**
 * Runs or resumes a restore recorded in restore-pending.json. Must run before the profile check
 * and before any store opens. Being the first thing a launch does with the profile, it also
 * removes the registro copies a backup left behind when the app did not live to finish it.
 */
export async function applyPendingRestore(input: ApplyRestoreInput): Promise<RestoreOutcome> {
  const now = input.now ?? new Date();
  await removeStaleBackupSnapshots(input.userDataDir);
  let pending: RestorePending | null;
  try {
    pending = await readRestorePending(input.userDataDir);
  } catch (error) {
    // Written atomically, so this is not a half-written file: keep it aside and open as is.
    await markFailed(input.userDataDir, now);
    return { kind: "discarded", reason: error instanceof Error ? error.message : String(error) };
  }
  if (!pending) {
    await removeStaleStaging(input.userDataDir);
    return { kind: "none" };
  }
  const staging = join(input.userDataDir, pending.staging);
  const items = profileItems(input.stores ?? PROFILE_STORES);
  const move = input.rename ?? rename;
  const step = (name: string) => input.afterStep?.(name);

  const validNames =
    pending.staging.startsWith(RESTORE_STAGING_PREFIX) &&
    !pending.staging.includes("/") &&
    !pending.staging.includes("\\") &&
    dirname(pending.asideUserDataDir) === dirname(input.userDataDir) &&
    basename(pending.asideUserDataDir).startsWith(
      `${basename(input.userDataDir)}.before-restore-`,
    ) &&
    dirname(pending.asideWorkspaceDir) === dirname(input.workspaceRoot) &&
    basename(pending.asideWorkspaceDir).startsWith(
      `${basename(input.workspaceRoot)}.before-restore-`,
    );
  if (!validNames || (pending.phase === "staged" && !(await exists(staging)))) {
    // Nothing moved yet: forget the request and open the profile as it is.
    await markFailed(input.userDataDir, now);
    return {
      kind: "discarded",
      reason: validNames ? "The prepared backup was not found." : "The restore request is invalid.",
    };
  }

  const pairs = {
    userDataAside: items.map((item) => ({
      name: item,
      live: join(input.userDataDir, item),
      aside: join(pending.asideUserDataDir, item),
      staged: join(staging, USER_DATA_PREFIX, item),
    })),
    workspaceAside: WORKSPACE_FOLDERS.map((folder) => ({
      name: `workspace/${folder}`,
      live: join(input.workspaceRoot, folder),
      aside: join(pending.asideWorkspaceDir, folder),
      staged: join(staging, WORKSPACE_PREFIX, folder),
    })),
  };
  const all = [...pairs.userDataAside, ...pairs.workspaceAside];

  if (pending.phase === "rolling-back") {
    // An earlier launch started rolling back: finish that, never the restore.
    return await finishRollback(input.userDataDir, pending, all, move, step, staging, now);
  }

  try {
    if (pending.phase === "staged" || pending.phase === "moving-aside") {
      if (pending.phase === "staged") {
        pending.phase = "moving-aside";
        await savePending(input.userDataDir, pending);
        step("phase:moving-aside");
      }
      await mkdir(pending.asideUserDataDir, { recursive: true, mode: 0o700 });
      await mkdir(pending.asideWorkspaceDir, { recursive: true, mode: 0o700 });
      for (const pair of all) {
        if (!(await exists(pair.live))) continue;
        if (await exists(pair.aside)) {
          throw new Error(`${pair.aside} already exists; nothing was overwritten.`);
        }
        await move(pair.live, pair.aside);
        step(`aside:${pair.name}`);
      }
      pending.phase = "moving-in";
      await savePending(input.userDataDir, pending);
      step("phase:moving-in");
    }
    await mkdir(input.workspaceRoot, { recursive: true, mode: 0o700 });
    for (const pair of all) {
      await moveAcrossVolumes(pair.staged, pair.live, move);
      step(`in:${pair.name}`);
    }
  } catch (error) {
    if (error instanceof SimulatedCrash) throw error;
    const message = error instanceof Error ? error.message : String(error);
    // Only moving-in put backup items at the targets; before that, everything there is original.
    pending.rollback = {
      step: pending.phase === "moving-in" ? "moving-out" : "returning",
      error: message,
    };
    pending.phase = "rolling-back";
    // Best effort: if this write fails too, the next launch resumes from the earlier phase.
    await savePending(input.userDataDir, pending).catch(() => undefined);
    step("phase:rolling-back");
    return await finishRollback(input.userDataDir, pending, all, move, step, staging, now);
  }

  const restoredManifest = await readProfileManifest(input.userDataDir);
  await writeProfileManifest(
    input.userDataDir,
    restoredManifest?.lastWrittenBy ?? pending.backupAppVersion,
    now,
    input.stores ?? PROFILE_STORES,
    {
      backupCreatedAt: pending.backupCreatedAt,
      backupAppVersion: pending.backupAppVersion,
      restoredAt: now.toISOString(),
      previousDataFolder: pending.asideUserDataDir,
      previousWorkspaceFolder: pending.asideWorkspaceDir,
    },
  );
  step("manifest");
  // Only empty folders (and the manifest copy) are left in the staging folder.
  await rm(staging, { recursive: true, force: true });
  // An aside folder that received nothing (no profile or workspace before the restore) would only
  // be clutter; one holding anything stays.
  await removeIfEmpty(pending.asideUserDataDir);
  await removeIfEmpty(pending.asideWorkspaceDir);
  await rm(join(input.userDataDir, RESTORE_PENDING_FILE), { force: true });
  return { kind: "restored", pending };
}

/** Runs or resumes a rollback recorded in `pending`, then marks the restore failed. */
async function finishRollback(
  userDataDir: string,
  pending: RestorePending,
  pairs: readonly { live: string; aside: string; staged: string }[],
  move: (from: string, to: string) => Promise<void>,
  step: (name: string) => void,
  staging: string,
  now: Date,
): Promise<RestoreOutcome> {
  const rollback = pending.rollback ?? { step: "returning", error: "The restore failed." };
  if (rollback.step === "moving-out") {
    for (const pair of pairs) {
      if ((await exists(pair.live)) && !(await exists(pair.staged))) {
        await mkdir(dirname(pair.staged), { recursive: true, mode: 0o700 });
        await moveAcrossVolumes(pair.live, pair.staged, move);
        step(`out:${pair.live}`);
      }
    }
    rollback.step = "returning";
    pending.rollback = rollback;
    await savePending(userDataDir, pending);
    step("rollback:returning");
  }
  for (const pair of pairs) {
    if ((await exists(pair.aside)) && !(await exists(pair.live))) {
      await mkdir(dirname(pair.live), { recursive: true, mode: 0o700 });
      await moveAcrossVolumes(pair.aside, pair.live, move);
      step(`back:${pair.live}`);
    }
  }
  await markFailed(userDataDir, now);
  await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  await removeIfEmpty(pending.asideUserDataDir);
  await removeIfEmpty(pending.asideWorkspaceDir);
  return { kind: "rolled-back", error: rollback.error };
}

/**
 * Moves `from` to `to` when `from` exists. Across volumes: copy to `<to>.restore-partial`, remove
 * `from` (a staged copy), rename. Safe to run again after an interruption at any point.
 */
async function moveAcrossVolumes(
  from: string,
  to: string,
  move: (from: string, to: string) => Promise<void>,
): Promise<void> {
  const partial = `${to}.restore-partial`;
  const source = await exists(from);
  if (!source) {
    if (await exists(partial)) await move(partial, to);
    return;
  }
  if (await exists(to)) throw new Error(`${to} already exists; nothing was overwritten.`);
  try {
    await move(from, to);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EXDEV")) throw error;
    await rm(partial, { recursive: true, force: true });
    await cp(from, partial, { recursive: true, errorOnExist: true, verbatimSymlinks: true });
    await rm(from, { recursive: true, force: true });
    await move(partial, to);
  }
}

async function savePending(userDataDir: string, pending: RestorePending): Promise<void> {
  const path = join(userDataDir, RESTORE_PENDING_FILE);
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(pending, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporary, path);
}

async function markFailed(userDataDir: string, now: Date): Promise<void> {
  await rename(
    join(userDataDir, RESTORE_PENDING_FILE),
    join(userDataDir, `${RESTORE_FAILED_PREFIX}${compactTimestamp(now)}.json`),
  ).catch((error: unknown) => {
    if (!isMissing(error)) throw error;
  });
}

/** Staging folders without a pending restore: a cancelled or refused restore's leftovers. */
async function removeStaleStaging(userDataDir: string): Promise<void> {
  const names = await readdir(userDataDir).catch(() => [] as string[]);
  for (const name of names) {
    if (name.startsWith(RESTORE_STAGING_PREFIX)) {
      await rm(join(userDataDir, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * Registro copies of a backup that never ended (the app crashed or was killed while writing it).
 * Only for the launch: there no backup is being written, so nothing owns such a folder.
 */
async function removeStaleBackupSnapshots(userDataDir: string): Promise<void> {
  const names = await readdir(userDataDir).catch(() => [] as string[]);
  for (const name of names) {
    if (name.startsWith(BACKUP_SNAPSHOTS_PREFIX)) {
      await rm(join(userDataDir, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** Removes a staging folder the person chose not to restore. */
export async function discardStagedRestore(staged: StagedRestore): Promise<void> {
  if (!basename(staged.stagingDir).startsWith(RESTORE_STAGING_PREFIX)) return;
  await rm(staged.stagingDir, { recursive: true, force: true });
}

async function removeIfEmpty(path: string): Promise<void> {
  await rmdir(path).catch(() => undefined);
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export { formatBytes };

function formatCount(count: number): string {
  return count.toLocaleString("en-US");
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

// ---------------------------------------------------------------------------------------------
// The restore flow, with its dialogs injected

export interface RestoreFlowPorts {
  chooseBackup: () => Promise<string | null>;
  /** Returns true when the person confirms. */
  confirm: (text: { message: string; detail: string }) => Promise<boolean>;
  showRefusal: (text: { message: string; detail: string }) => Promise<void>;
  /** Stops the services and relaunches the app. */
  relaunch: () => Promise<void>;
}

export type RestoreFlowResult =
  | { started: true }
  | { started: false; reason: "cancelled" | "refused" | "declined" };

export async function runRestoreFlow(
  input: Omit<StageRestoreInput, "zipPath">,
  ports: RestoreFlowPorts,
): Promise<RestoreFlowResult> {
  const zipPath = await ports.chooseBackup();
  if (!zipPath) return { started: false, reason: "cancelled" };
  let staged: StagedRestore;
  try {
    staged = await stageRestore({ ...input, zipPath });
  } catch (error) {
    if (!(error instanceof RestoreRefusal)) throw error;
    await ports.showRefusal({ message: error.message, detail: error.detail });
    return { started: false, reason: "refused" };
  }
  const confirmed = await ports
    .confirm(restoreConfirmation(staged, input.workspaceRoot))
    .catch(async (error: unknown) => {
      await discardStagedRestore(staged);
      throw error;
    });
  if (!confirmed) {
    await discardStagedRestore(staged);
    return { started: false, reason: "declined" };
  }
  await writeRestorePending(input.userDataDir, staged, input.now);
  await ports.relaunch();
  return { started: true };
}

export function restoreConfirmation(
  staged: StagedRestore,
  workspaceRoot: string,
): { message: string; detail: string } {
  const created = staged.manifest.createdAt.slice(0, 16).replace("T", " ");
  return {
    message: `Restore the backup from ${created}?`,
    detail: [
      `${APP_NAME} will restart and replace your agents, conversations, routines, research and email history with the backup (${APP_NAME} ${staged.manifest.appVersion}), and ${basename(workspaceRoot)}/Bots, Threads and Shared with its files.`,
      `Your current data will be kept in ${staged.asideUserDataDir} and ${staged.asideWorkspaceDir}. Nothing is deleted.`,
      "After the restore, connect Gmail again: backups never carry its app password.",
    ].join("\n\n"),
  };
}
