// @vitest-environment node

import { createHash } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BOT_STATE_VERSION } from "../backend/bot-store";
import { CONVERSATION_LOG_STATE_VERSION } from "../backend/conversation-log-store";
import {
  MEMORY_FOLDER,
  MEMORY_STATE_FILE,
  MEMORY_STATE_VERSION,
  type MemoryEventInput,
  MemoryStore,
  memoryStats,
  messageKey,
  REGISTRO_FILE,
  type Registro,
  registroPath,
  snapshotRegistro,
  toolResultKey,
} from "../backend/memory";
import {
  MEMORY_WORK_FILE,
  MEMORY_WORK_STATE_VERSION,
  MemoryWorkStore,
} from "../backend/memory/work-store";
import { PUBLICATION_STATE_VERSION } from "../backend/publication-store";
import { ROUTINE_STATE_VERSION } from "../backend/routine-store";
import {
  applyPendingRestore,
  BACKUP_MANIFEST_ENTRY,
  BACKUP_SNAPSHOTS_PREFIX,
  type BackupLimits,
  type BackupManifest,
  type BackupSummary,
  backupSavedDetail,
  RESTORE_PENDING_FILE,
  type RegistroCopier,
  RestoreRefusal,
  readRestorePending,
  restoreConfirmation,
  runRestoreFlow,
  SimulatedCrash,
  stageRestore,
  writeProfileBackup,
  writeRestorePending,
} from "./profile-backup";
import { PROFILE_MANIFEST_FILE, readProfileManifest, writeProfileManifest } from "./profile-compat";
import { readZipEntries, readZipEntry, type ZipEntry, ZipWriter } from "./zip-archive";
import { rawZip } from "./zip-archive.test-helpers";

const roots: string[] = [];
const memoryStores: MemoryStore[] = [];

afterEach(async () => {
  await Promise.all(memoryStores.splice(0).map((store) => store.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const NOW = new Date("2026-12-14T10:00:00.000Z");
const LATER = new Date("2026-12-15T09:30:00.000Z");

interface Layout {
  root: string;
  userData: string;
  workspace: string;
  output: string;
}

async function layout(): Promise<Layout> {
  const root = await mkdtemp(join(tmpdir(), "openbot-backup-"));
  roots.push(root);
  const paths = {
    root,
    userData: join(root, "Application Support", "OpenBot"),
    workspace: join(root, "home", "OpenBot"),
    output: join(root, "Documents"),
  };
  await Promise.all(
    [paths.userData, paths.workspace, paths.output].map((path) => mkdir(path, { recursive: true })),
  );
  return paths;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value)}\n`);
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

/** The owner's profile: an agent with a provider thread, a routine, research, a Gmail connector. */
async function seedProfile(paths: Layout, label = "original"): Promise<void> {
  await writeJson(join(paths.userData, "bots.json"), {
    version: BOT_STATE_VERSION,
    examplesInitialized: true,
    bots: [{ id: "chief", name: `Chief ${label}`, threadId: `thread-${label}` }],
  });
  await writeJson(join(paths.userData, "routines.json"), {
    version: ROUTINE_STATE_VERSION,
    routines: [{ id: "daily", name: `Daily ${label}` }],
  });
  await writeJson(join(paths.userData, "conversation-log.json"), {
    version: CONVERSATION_LOG_STATE_VERSION,
    bots: {},
  });
  await writeJson(join(paths.userData, "publication.json"), {
    version: PUBLICATION_STATE_VERSION,
    connector: {
      account: "owner@example.com",
      secretCipher: "ENCRYPTED-APP-PASSWORD",
      vaultKind: "os",
      verifiedAt: "2026-12-01T00:00:00.000Z",
    },
    sends: [],
  });
  await writeJson(join(paths.userData, "research", "run-1", "report.json"), { label });
  await mkdir(join(paths.userData, "attachment-drafts"), { recursive: true });
  await writeProfileManifest(paths.userData, "0.1.11", NOW);
  // Chromium's own files: never part of a backup, never moved by a restore.
  await writeFile(join(paths.userData, "Cookies"), "chromium");
  await mkdir(join(paths.userData, "Local Storage"), { recursive: true });
  await writeFile(join(paths.userData, "Local Storage", "leveldb"), "chromium");
  await writeJson(join(paths.userData, "backups", "before-0.1.11-x", "bots.json"), {});
  await writeJson(join(paths.workspace, "Bots", "chief", "notes.md"), label);
  await writeJson(join(paths.workspace, "Shared", "Transfers", "m1", "file.txt"), label);
  await mkdir(join(paths.workspace, "Bots", "chief", "node_modules", "x"), { recursive: true });
  await writeFile(join(paths.workspace, "Bots", "chief", "node_modules", "x", "index.js"), "x");
  await mkdir(join(paths.workspace, "Bots", "chief", "repo", ".git", "objects"), {
    recursive: true,
  });
  await writeFile(join(paths.workspace, "Bots", "chief", "repo", ".git", "objects", "ab"), "git");
  await writeFile(join(paths.workspace, "Bots", "chief", "repo", "README.md"), label);
  await writeJson(join(paths.workspace, "Downloads", "big.bin"), "download");
}

async function backup(paths: Layout, name = "backup.zip"): Promise<string> {
  const destination = join(paths.output, name);
  await writeProfileBackup(destination, {
    userDataDir: paths.userData,
    workspaceRoot: paths.workspace,
    appVersion: "0.1.11",
    platform: "darwin",
    now: NOW,
  });
  return destination;
}

function stage(paths: Layout, zipPath: string, now = LATER) {
  return stageRestore({
    zipPath,
    userDataDir: paths.userData,
    workspaceRoot: paths.workspace,
    currentVersion: "0.1.11",
    now,
  });
}

async function names(path: string): Promise<string[]> {
  return (await readdir(path)).sort();
}

describe("profile backup", () => {
  it("writes a format 2 archive with the profile, the workspace and checksums", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await symlink(join(paths.root, "home"), join(paths.workspace, "Bots", "chief", "escape"));
    const zipPath = await backup(paths);

    const entries = await readZipEntries(zipPath);
    const names = entries.map((entry) => entry.name);
    const manifestEntry = entries.find((entry) => entry.name === BACKUP_MANIFEST_ENTRY);
    const manifest = JSON.parse(
      (await readZipEntry(zipPath, manifestEntry as (typeof entries)[number])).toString(),
    ) as BackupManifest;
    expect(manifest).toMatchObject({
      format: "bastion-profile-backup",
      schemaVersion: 2,
      appVersion: "0.1.11",
      createdAt: NOW.toISOString(),
      platform: "darwin",
      stores: {
        "bots.json": BOT_STATE_VERSION,
        "routines.json": ROUTINE_STATE_VERSION,
        "publication.json": PUBLICATION_STATE_VERSION,
        "conversation-log.json": CONVERSATION_LOG_STATE_VERSION,
      },
      secretsRemoved: ["publication.json: Gmail app password"],
    });
    expect(manifest.includes.join(" ")).toContain("conversation-log.json");
    expect(manifest.excludes.join(" ")).toMatch(/Gmail app password/);
    expect(names).toEqual(
      expect.arrayContaining([
        "userData/bots.json",
        "userData/routines.json",
        "userData/publication.json",
        "userData/conversation-log.json",
        "userData/profile.json",
        "userData/research/run-1/report.json",
        "userData/attachment-drafts",
        "workspace/Bots/chief/notes.md",
        "workspace/Shared/Transfers/m1/file.txt",
      ]),
    );
    expect(names).toContain("workspace/Bots/chief/repo/README.md");
    for (const excluded of [
      "Cookies",
      "Local Storage",
      "backups",
      "Downloads",
      "node_modules",
      ".git",
    ]) {
      expect(names.some((name) => name.includes(excluded))).toBe(false);
    }
    expect(manifest.skipped).toEqual(
      expect.arrayContaining([
        { path: "workspace/Bots/chief/escape", reason: "link" },
        { path: "workspace/Bots/chief/node_modules", reason: "rebuilt by its tools" },
        {
          path: "workspace/Bots/chief/repo/.git",
          reason: "git history, reproducible from its remote",
        },
      ]),
    );
    expect(manifest.files.map((file) => file.path).sort()).toEqual(
      entries
        .filter((entry) => !entry.directory && entry.name !== BACKUP_MANIFEST_ENTRY)
        .map((entry) => entry.name)
        .sort(),
    );
    expect(manifest.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256))).toBe(true);
  });

  it("strips the Gmail app password from the copy only", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const zipPath = await backup(paths);
    const entries = await readZipEntries(zipPath);
    const publication = entries.find((entry) => entry.name === "userData/publication.json");
    const copy = (await readZipEntry(zipPath, publication as (typeof entries)[number])).toString();
    expect(copy).not.toContain("ENCRYPTED-APP-PASSWORD");
    expect(copy).not.toContain("owner@example.com");
    expect(JSON.parse(copy)).toEqual({
      version: PUBLICATION_STATE_VERSION,
      connector: null,
      sends: [],
    });
    expect(await readFile(join(paths.userData, "publication.json"), "utf8")).toContain(
      "ENCRYPTED-APP-PASSWORD",
    );
  });

  it("leaves direct connections' access out and notes it", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await writeFile(
      join(paths.userData, "connection-secrets.json"),
      '{"version":1,"entries":{"conn_1":{"vaultKind":"os","cipher":"cipher-SYNTH"}}}\n',
    );
    const zipPath = await backup(paths);
    const entries = await readZipEntries(zipPath);
    expect(entries.map((entry) => entry.name)).not.toContain("userData/connection-secrets.json");
    const manifestEntry = entries.find((entry) => entry.name === BACKUP_MANIFEST_ENTRY);
    const manifest = JSON.parse(
      (await readZipEntry(zipPath, manifestEntry as (typeof entries)[number])).toString(),
    ) as BackupManifest;
    expect(manifest.secretsRemoved).toContainEqual(
      expect.stringMatching(/^connection-secrets\.json: .*directly in Bastion/),
    );
    expect(manifest.excludes.join(" ")).toMatch(/configured directly in Bastion/);
    expect((await readFile(zipPath)).toString("latin1")).not.toContain("cipher-SYNTH");
  });

  it("refuses a backup larger than the limit and leaves no file", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await expect(
      writeProfileBackup(join(paths.output, "big.zip"), {
        userDataDir: paths.userData,
        workspaceRoot: paths.workspace,
        appVersion: "0.1.11",
        platform: "darwin",
        limits: { maxFileBytes: 1024, maxTotalBytes: 10 },
      }),
    ).rejects.toThrow(/more than a backup can hold/);
    expect(await readdir(paths.output)).toEqual([]);
  });

  it("refuses a backup with more entries than a ZIP holds before writing anything", async () => {
    const paths = await layout();
    await seedProfile(paths);
    for (let index = 0; index < 5; index += 1) {
      await writeFile(join(paths.workspace, "Shared", `file-${index}.txt`), "x");
    }
    const attempt = writeProfileBackup(join(paths.output, "many.zip"), {
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.11",
      platform: "darwin",
      limits: { maxFileBytes: 1024 * 1024, maxTotalBytes: 1024 * 1024 * 1024, maxEntries: 20 },
    });
    await expect(attempt).rejects.toThrow(
      /^This backup would hold \d+ files; the limit is 20\. Move large repositories out of ~\/OpenBot\/Bots, Threads or Shared and try again\.$/,
    );
    expect(await readdir(paths.output)).toEqual([]);
  });
});

describe("profile restore", () => {
  it("carries the threads' workspaces, and a backup without them restores none", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const withoutThreads = await backup(paths, "without-threads.zip");
    await writeJson(join(paths.workspace, "Threads", "thread-1", "notes.md"), "thread original");
    const withThreads = await backup(paths, "with-threads.zip");
    const archived = (await readZipEntries(withThreads)).map((entry) => entry.name);
    expect(archived).toContain("workspace/Threads/thread-1/notes.md");
    expect((await readZipEntries(withoutThreads)).map((entry) => entry.name)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^workspace\/Threads/)]),
    );

    // Restoring the backup with threads brings them back, the replaced ones go aside.
    await writeJson(join(paths.workspace, "Threads", "thread-1", "notes.md"), "thread changed");
    await writeJson(join(paths.workspace, "Threads", "thread-2", "x.md"), "new");
    const staged = await stage(paths, withThreads);
    await writeRestorePending(paths.userData, staged, LATER);
    const restored = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(restored.kind).toBe("restored");
    expect(
      await readFile(join(paths.workspace, "Threads", "thread-1", "notes.md"), "utf8"),
    ).toContain("thread original");
    expect(await names(join(paths.workspace, "Threads"))).toEqual(["thread-1"]);
    expect(await names(join(staged.asideWorkspaceDir, "Threads"))).toEqual([
      "thread-1",
      "thread-2",
    ]);

    // A backup from before Threads still restores: the current threads go aside, none come in.
    const later = new Date(LATER.getTime() + 60_000);
    const old = await stage(paths, withoutThreads, later);
    await writeRestorePending(paths.userData, old, later);
    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: later,
    });
    expect(outcome.kind).toBe("restored");
    await expect(lstat(join(paths.workspace, "Threads"))).rejects.toThrow();
    expect(await names(join(old.asideWorkspaceDir, "Threads"))).toEqual(["thread-1"]);
    expect(await readFile(join(paths.workspace, "Bots", "chief", "notes.md"), "utf8")).toContain(
      "original",
    );
  });

  it("round-trips: restores the backup and keeps the replaced data aside", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const zipPath = await backup(paths);
    // The owner keeps working after the backup.
    await seedProfile(paths, "changed");
    await writeJson(join(paths.workspace, "Bots", "newbot", "x.md"), "new");

    const staged = await stage(paths, zipPath);
    expect(staged.stagingDir.startsWith(paths.userData)).toBe(true);
    expect(staged.asideUserDataDir).toBe(
      join(paths.root, "Application Support", "OpenBot.before-restore-20261215T093000000Z"),
    );
    expect(staged.asideWorkspaceDir).toBe(
      join(paths.root, "home", "OpenBot.before-restore-20261215T093000000Z"),
    );
    await writeRestorePending(paths.userData, staged, LATER);

    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome.kind).toBe("restored");

    const bots = await readJson(join(paths.userData, "bots.json"));
    expect(bots.bots).toEqual([
      { id: "chief", name: "Chief original", threadId: "thread-original" },
    ]);
    const routines = await readJson(join(paths.userData, "routines.json"));
    expect(routines.routines).toEqual([{ id: "daily", name: "Daily original" }]);
    expect(await readJson(join(paths.userData, "research", "run-1", "report.json"))).toEqual({
      label: "original",
    });
    expect(await readFile(join(paths.workspace, "Bots", "chief", "notes.md"), "utf8")).toContain(
      "original",
    );
    expect(await names(join(paths.workspace, "Bots"))).toEqual(["chief"]);
    // The restored connector needs the password again; the sends survive.
    expect(await readJson(join(paths.userData, "publication.json"))).toEqual({
      version: PUBLICATION_STATE_VERSION,
      connector: null,
      sends: [],
    });

    // Nothing was deleted: the replaced profile and workspace sit next to the originals.
    const aside = staged.asideUserDataDir;
    expect((await readJson(join(aside, "bots.json"))).bots as { name: string }[]).toEqual([
      { id: "chief", name: "Chief changed", threadId: "thread-changed" },
    ]);
    expect(await readFile(join(aside, "publication.json"), "utf8")).toContain(
      "ENCRYPTED-APP-PASSWORD",
    );
    expect(await names(join(staged.asideWorkspaceDir, "Bots"))).toEqual(["chief", "newbot"]);
    expect(await names(staged.asideWorkspaceDir)).toEqual(["Bots", "Shared"]);

    // Chromium files, the automatic copies and Downloads stayed where they were.
    expect(await readFile(join(paths.userData, "Cookies"), "utf8")).toBe("chromium");
    expect(await names(join(paths.userData, "backups"))).toEqual(["before-0.1.11-x"]);
    expect(await names(join(paths.workspace, "Downloads"))).toEqual(["big.bin"]);

    const manifest = await readProfileManifest(paths.userData);
    expect(manifest?.restoredFrom).toEqual({
      backupCreatedAt: NOW.toISOString(),
      backupAppVersion: "0.1.11",
      restoredAt: LATER.toISOString(),
      previousDataFolder: staged.asideUserDataDir,
      previousWorkspaceFolder: staged.asideWorkspaceDir,
    });
    expect(manifest?.lastWrittenBy).toBe("0.1.11");
    // A later manifest write keeps where the profile came from.
    await writeProfileManifest(paths.userData, "0.1.12", LATER);
    expect((await readProfileManifest(paths.userData))?.restoredFrom).toEqual(
      manifest?.restoredFrom,
    );

    const left = await names(paths.userData);
    expect(left.some((name) => name.startsWith("restore-"))).toBe(false);
    expect(await readRestorePending(paths.userData)).toBeNull();
    await expect(
      applyPendingRestore({
        userDataDir: paths.userData,
        workspaceRoot: paths.workspace,
        appVersion: "0.1.12",
      }),
    ).resolves.toEqual({ kind: "none" });
  });

  it("refuses an archive with a zip-slip path and leaves no staging folder", async () => {
    const paths = await layout();
    const zipPath = join(paths.output, "evil.zip");
    await writeFile(
      zipPath,
      rawZip([
        { name: "manifest.json", data: Buffer.from("{}") },
        { name: "userData/../../../evil.txt", data: Buffer.from("x") },
      ]),
    );
    await expect(stage(paths, zipPath)).rejects.toThrow(RestoreRefusal);
    expect(await readdir(paths.userData)).toEqual([]);
  });

  it("refuses an entry outside the profile items", async () => {
    const paths = await layout();
    const zipPath = join(paths.output, "other.zip");
    const writer = await ZipWriter.create(zipPath);
    const added = await writer.addBuffer("userData/Cookies", Buffer.from("x"));
    await writer.addBuffer(
      BACKUP_MANIFEST_ENTRY,
      Buffer.from(JSON.stringify(manifestFor([{ path: "userData/Cookies", ...added }]))),
    );
    await writer.close();
    await expect(stage(paths, zipPath)).rejects.toThrow(/isn't a Bastion backup/);
  });

  it("refuses a file whose checksum does not match", async () => {
    const paths = await layout();
    const zipPath = join(paths.output, "tampered.zip");
    const writer = await ZipWriter.create(zipPath);
    const added = await writer.addBuffer("userData/bots.json", Buffer.from('{"version":1}'));
    await writer.addBuffer(
      BACKUP_MANIFEST_ENTRY,
      Buffer.from(
        JSON.stringify(
          manifestFor([{ path: "userData/bots.json", size: added.size, sha256: "0".repeat(64) }]),
        ),
      ),
    );
    await writer.close();
    const refusal = await stage(paths, zipPath).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(RestoreRefusal);
    expect((refusal as RestoreRefusal).message).toBe("This backup is damaged");
    expect(await readdir(paths.userData)).toEqual([]);
  });

  it("refuses a backup whose stores are newer than this build", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await writeJson(join(paths.userData, "bots.json"), {
      version: BOT_STATE_VERSION + 1,
      bots: [],
    });
    const zipPath = await backup(paths);
    const refusal = (await stage(paths, zipPath).catch(
      (error: unknown) => error,
    )) as RestoreRefusal;
    expect(refusal).toBeInstanceOf(RestoreRefusal);
    expect(refusal.message).toBe("This backup is from a newer Bastion");
    expect(refusal.detail).toContain("Agents and conversations");
    expect((await names(paths.userData)).some((name) => name.startsWith("restore-"))).toBe(false);
  });

  it("refuses a newer backup format and the old format 1 export", async () => {
    const paths = await layout();
    const newer = join(paths.output, "newer.zip");
    const writer = await ZipWriter.create(newer);
    await writer.addBuffer(
      BACKUP_MANIFEST_ENTRY,
      Buffer.from(JSON.stringify({ ...manifestFor([]), schemaVersion: 3, appVersion: "0.9.0" })),
    );
    await writer.close();
    await expect(stage(paths, newer)).rejects.toThrow("This backup is from a newer Bastion");

    const old = join(paths.output, "old.zip");
    await writeFile(
      old,
      rawZip([{ name: "Bastion Backup/openbot-data.json", data: Buffer.from("{}") }]),
    );
    await expect(stage(paths, old)).rejects.toThrow("This backup is in an older format");
  });

  it.each([
    "phase:moving-aside",
    "aside:bots.json",
    "aside:research",
    "aside:workspace/Bots",
    "phase:moving-in",
    "in:bots.json",
    "in:attachment-drafts",
    "in:workspace/Bots",
    "in:workspace/Shared",
    "manifest",
  ])("resumes a swap interrupted after %s", async (crashPoint) => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const zipPath = await backup(paths);
    await seedProfile(paths, "changed");
    const staged = await stage(paths, zipPath);
    await writeRestorePending(paths.userData, staged, LATER);

    await expect(
      applyPendingRestore({
        userDataDir: paths.userData,
        workspaceRoot: paths.workspace,
        appVersion: "0.1.12",
        now: LATER,
        afterStep: (step) => {
          if (step === crashPoint) throw new SimulatedCrash(step);
        },
      }),
    ).rejects.toThrow(SimulatedCrash);

    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome.kind).toBe("restored");
    expect(
      ((await readJson(join(paths.userData, "bots.json"))).bots as { name: string }[])[0]?.name,
    ).toBe("Chief original");
    expect(
      ((await readJson(join(staged.asideUserDataDir, "bots.json"))).bots as { name: string }[])[0]
        ?.name,
    ).toBe("Chief changed");
    expect(await readFile(join(paths.workspace, "Bots", "chief", "notes.md"), "utf8")).toContain(
      "original",
    );
    expect(
      await readFile(join(staged.asideWorkspaceDir, "Bots", "chief", "notes.md"), "utf8"),
    ).toContain("changed");
    expect((await readProfileManifest(paths.userData))?.restoredFrom?.backupAppVersion).toBe(
      "0.1.11",
    );
    expect(await readRestorePending(paths.userData)).toBeNull();
  });

  it("rolls back when a move fails and leaves the profile as it was", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const zipPath = await backup(paths);
    await seedProfile(paths, "changed");
    const staged = await stage(paths, zipPath);
    await writeRestorePending(paths.userData, staged, LATER);
    const { rename } = await import("node:fs/promises");

    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
      rename: async (from, to) => {
        // The restored Shared folder can't move in; the rollback's own moves succeed.
        if (to === join(paths.workspace, "Shared") && from.includes("restore-staging-")) {
          throw new Error("disk full");
        }
        await rename(from, to);
      },
    });
    expect(outcome).toEqual({ kind: "rolled-back", error: "disk full" });
    expect(
      ((await readJson(join(paths.userData, "bots.json"))).bots as { name: string }[])[0]?.name,
    ).toBe("Chief changed");
    expect(await readFile(join(paths.workspace, "Bots", "chief", "notes.md"), "utf8")).toContain(
      "changed",
    );
    expect(await readFile(join(paths.userData, "publication.json"), "utf8")).toContain(
      "ENCRYPTED-APP-PASSWORD",
    );
    await expect(lstat(staged.asideUserDataDir)).rejects.toThrow();
    await expect(lstat(staged.asideWorkspaceDir)).rejects.toThrow();
    const left = await names(paths.userData);
    expect(left).not.toContain(RESTORE_PENDING_FILE);
    expect(left.some((name) => name.startsWith("restore-failed-"))).toBe(true);
    expect(left.some((name) => name.startsWith("restore-staging-"))).toBe(false);
    expect(left).toContain(PROFILE_MANIFEST_FILE);
  });

  it("resumes an interrupted rollback at the next launch instead of the restore", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const zipPath = await backup(paths);
    await seedProfile(paths, "changed");
    const staged = await stage(paths, zipPath);
    await writeRestorePending(paths.userData, staged, LATER);
    const { rename } = await import("node:fs/promises");
    let rollbackFailures = 0;

    await expect(
      applyPendingRestore({
        userDataDir: paths.userData,
        workspaceRoot: paths.workspace,
        appVersion: "0.1.12",
        now: LATER,
        rename: async (from, to) => {
          if (to === join(paths.workspace, "Shared") && from.includes("restore-staging-")) {
            throw new Error("disk full");
          }
          // The rollback fails once, while returning the original agents.
          if (from === join(staged.asideUserDataDir, "bots.json") && rollbackFailures === 0) {
            rollbackFailures += 1;
            throw new Error("device busy");
          }
          await rename(from, to);
        },
      }),
    ).rejects.toThrow("device busy");
    expect(await readRestorePending(paths.userData)).toMatchObject({
      phase: "rolling-back",
      rollback: { step: "returning", error: "disk full" },
    });

    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome).toEqual({ kind: "rolled-back", error: "disk full" });
    expect(
      ((await readJson(join(paths.userData, "bots.json"))).bots as { name: string }[])[0]?.name,
    ).toBe("Chief changed");
    expect(await readFile(join(paths.workspace, "Bots", "chief", "notes.md"), "utf8")).toContain(
      "changed",
    );
    expect(
      await readFile(join(paths.workspace, "Shared", "Transfers", "m1", "file.txt"), "utf8"),
    ).toContain("changed");
    expect(await readFile(join(paths.userData, "publication.json"), "utf8")).toContain(
      "ENCRYPTED-APP-PASSWORD",
    );
    await expect(lstat(staged.asideUserDataDir)).rejects.toThrow();
    await expect(lstat(staged.asideWorkspaceDir)).rejects.toThrow();
    const left = await names(paths.userData);
    expect(left).not.toContain(RESTORE_PENDING_FILE);
    expect(left.some((name) => name.startsWith("restore-failed-"))).toBe(true);
    expect(left.some((name) => name.startsWith("restore-staging-"))).toBe(false);
  });

  it("resumes a rollback interrupted while moving restored items out", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const zipPath = await backup(paths);
    await seedProfile(paths, "changed");
    const staged = await stage(paths, zipPath);
    await writeRestorePending(paths.userData, staged, LATER);
    const { rename } = await import("node:fs/promises");

    await expect(
      applyPendingRestore({
        userDataDir: paths.userData,
        workspaceRoot: paths.workspace,
        appVersion: "0.1.12",
        now: LATER,
        rename: async (from, to) => {
          if (to === join(paths.workspace, "Shared") && from.includes("restore-staging-")) {
            throw new Error("disk full");
          }
          await rename(from, to);
        },
        afterStep: (name) => {
          if (name.startsWith("out:")) throw new SimulatedCrash(name);
        },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await readRestorePending(paths.userData)).toMatchObject({
      phase: "rolling-back",
      rollback: { step: "moving-out", error: "disk full" },
    });

    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome).toEqual({ kind: "rolled-back", error: "disk full" });
    expect(
      ((await readJson(join(paths.userData, "bots.json"))).bots as { name: string }[])[0]?.name,
    ).toBe("Chief changed");
    expect(await readFile(join(paths.workspace, "Bots", "chief", "notes.md"), "utf8")).toContain(
      "changed",
    );
    await expect(lstat(staged.asideUserDataDir)).rejects.toThrow();
    await expect(lstat(staged.asideWorkspaceDir)).rejects.toThrow();
  });

  it("leaves no empty aside folder after restoring into an empty profile", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const zipPath = await backup(paths);
    // A fresh computer: nothing of Bastion's yet besides the staged backup.
    const fresh = await layout();
    const staged = await stage(fresh, zipPath);
    await writeRestorePending(fresh.userData, staged, LATER);
    const outcome = await applyPendingRestore({
      userDataDir: fresh.userData,
      workspaceRoot: fresh.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome.kind).toBe("restored");
    expect(await readFile(join(fresh.workspace, "Bots", "chief", "notes.md"), "utf8")).toContain(
      "original",
    );
    await expect(lstat(staged.asideUserDataDir)).rejects.toThrow();
    await expect(lstat(staged.asideWorkspaceDir)).rejects.toThrow();
  });

  it("copies across volumes when the workspace is on another disk", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const zipPath = await backup(paths);
    await seedProfile(paths, "changed");
    const staged = await stage(paths, zipPath);
    await writeRestorePending(paths.userData, staged, LATER);
    const { rename } = await import("node:fs/promises");
    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
      rename: async (from, to) => {
        if (from.includes("restore-staging-") && to.startsWith(paths.workspace)) {
          throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
        }
        await rename(from, to);
      },
    });
    expect(outcome.kind).toBe("restored");
    expect(await readFile(join(paths.workspace, "Bots", "chief", "notes.md"), "utf8")).toContain(
      "original",
    );
    expect((await names(paths.workspace)).filter((name) => name.includes("partial"))).toEqual([]);
  });

  it("sets aside an unreadable restore request and opens the profile as it is", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await writeFile(join(paths.userData, RESTORE_PENDING_FILE), "{ not json");
    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
    });
    expect(outcome.kind).toBe("discarded");
    const left = await names(paths.userData);
    expect(left).not.toContain(RESTORE_PENDING_FILE);
    expect(left.some((name) => name.startsWith("restore-failed-"))).toBe(true);
  });

  it("discards a pending restore whose staging folder is gone", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const zipPath = await backup(paths);
    const staged = await stage(paths, zipPath);
    await writeRestorePending(paths.userData, staged, LATER);
    await rm(staged.stagingDir, { recursive: true });
    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
    });
    expect(outcome.kind).toBe("discarded");
    expect(
      ((await readJson(join(paths.userData, "bots.json"))).bots as { name: string }[])[0]?.name,
    ).toBe("Chief original");
  });

  it("runs the flow: confirm writes the request and relaunches; decline discards", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const zipPath = await backup(paths);
    const input = {
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      currentVersion: "0.1.11",
      now: LATER,
    };
    const confirmations: { message: string; detail: string }[] = [];
    let relaunched = 0;
    const ports = (answer: boolean) => ({
      chooseBackup: async () => zipPath,
      confirm: async (text: { message: string; detail: string }) => {
        confirmations.push(text);
        return answer;
      },
      showRefusal: async () => {
        throw new Error("unexpected refusal");
      },
      relaunch: async () => {
        relaunched += 1;
      },
    });

    await expect(runRestoreFlow(input, ports(false))).resolves.toEqual({
      started: false,
      reason: "declined",
    });
    expect((await names(paths.userData)).some((name) => name.startsWith("restore-"))).toBe(false);
    expect(confirmations[0]?.detail).toContain(
      `Your current data will be kept in ${join(paths.root, "Application Support", "OpenBot.before-restore-20261215T093000000Z")}`,
    );

    const refusals: string[] = [];
    await expect(
      runRestoreFlow(input, {
        ...ports(true),
        chooseBackup: async () => join(paths.output, "missing.zip"),
      }).catch((error: unknown) => (error as Error).message),
    ).resolves.toMatch(/ENOENT/);
    await expect(
      runRestoreFlow(input, { ...ports(true), chooseBackup: async () => null }),
    ).resolves.toEqual({ started: false, reason: "cancelled" });
    const notZip = join(paths.output, "notes.zip");
    await writeFile(notZip, "hello");
    await expect(
      runRestoreFlow(input, {
        ...ports(true),
        chooseBackup: async () => notZip,
        showRefusal: async (text) => {
          refusals.push(text.message);
        },
      }),
    ).resolves.toEqual({ started: false, reason: "refused" });
    expect(refusals).toEqual(["This file isn't a Bastion backup"]);

    await expect(runRestoreFlow(input, ports(true))).resolves.toEqual({ started: true });
    expect(relaunched).toBe(1);
    expect((await readRestorePending(paths.userData))?.phase).toBe("staged");

    // A second restore before the restart is refused; the first one stays prepared.
    refusals.length = 0;
    await expect(
      runRestoreFlow(input, {
        ...ports(true),
        showRefusal: async (text) => {
          refusals.push(text.message);
        },
      }),
    ).resolves.toEqual({ started: false, reason: "refused" });
    expect(refusals).toEqual(["A restore is already waiting"]);
    expect((await readRestorePending(paths.userData))?.phase).toBe("staged");
  });
});

// ---------------------------------------------------------------------------------------------
// Agent memory: userData/memory.json and userData/memory/<agent>/registro.sqlite

const NOON_MS = Date.UTC(2026, 11, 19, 12);
/** A number nobody could guess, as a document read by a tool would hold. */
const PROTOCOL = "2026/001.234-5";
const CHIEF_REGISTRO = `userData/${MEMORY_FOLDER}/chief/${REGISTRO_FILE}`;
const SCOUT_REGISTRO = `userData/${MEMORY_FOLDER}/scout/${REGISTRO_FILE}`;
/** What an open registro is on disk: the database and what SQLite keeps beside it. */
const OPEN_REGISTRO_FILES = [REGISTRO_FILE, `${REGISTRO_FILE}-shm`, `${REGISTRO_FILE}-wal`];

/** Agent memory of a profile, closed when the test ends. */
function openMemory(userData: string): MemoryStore {
  const store = new MemoryStore(userData);
  memoryStores.push(store);
  return store;
}

function said(index: number, text = `mensagem ${index} sobre a licitação`): MemoryEventInput {
  return {
    key: messageKey(`m${index}`),
    at: NOON_MS + index * 1_000,
    kind: "message",
    actor: "person",
    visibility: "search",
    text,
  };
}

function toolReturned(index: number): MemoryEventInput {
  return {
    key: toolResultKey("turn-1", `call-${index}`),
    at: NOON_MS + index * 1_000,
    kind: "tool_result",
    actor: "tool",
    visibility: "search",
    tool: "read_document",
    text: `Edital da licitação, protocolo ${PROTOCOL}.`,
  };
}

/** Lists more agents in a profile's bots.json: only a listed agent's memory is restored. */
async function addAgents(
  userData: string,
  ...agents: { id: string; name?: string; kind?: string }[]
): Promise<void> {
  const path = join(userData, "bots.json");
  const state = await readJson(path);
  await writeJson(path, { ...state, bots: [...(state.bots as unknown[]), ...agents] });
}

/**
 * Gives a profile the memory of two agents. `scout` was closed: one file, 3 events. `chief` is
 * open, as in the running app: its 30 events are still only in the write-ahead log.
 */
async function seedMemory(userData: string): Promise<{ live: MemoryStore; chief: Registro }> {
  const closed = openMemory(userData);
  await (await closed.registro("scout")).appendMany([said(1), said(2), said(3)]);
  await closed.close();
  await addAgents(userData, { id: "scout", name: "Scout" });
  const live = openMemory(userData);
  const chief = await live.registro("chief");
  await chief.appendMany([
    ...Array.from({ length: 29 }, (_, index) => said(index)),
    toolReturned(100),
  ]);
  return { live, chief };
}

/**
 * Leaves an agent's registro as a crash of the app would: no process has it open, and what was
 * said last is only in the write-ahead log beside the database.
 */
async function crashWithOpenLog(
  userData: string,
  live: MemoryStore,
  botId = "chief",
): Promise<void> {
  const folder = dirname(registroPath(userData, botId));
  const image = join(dirname(userData), `crash-image-${botId}`);
  await cp(folder, image, { recursive: true });
  // A clean close would move the log into the database and remove it.
  await live.close();
  await rm(folder, { recursive: true });
  await cp(image, folder, { recursive: true });
  await rm(image, { recursive: true });
  expect(await names(folder)).toEqual(OPEN_REGISTRO_FILES);
  expect((await stat(join(folder, `${REGISTRO_FILE}-wal`))).size).toBeGreaterThan(
    (await stat(join(folder, REGISTRO_FILE))).size,
  );
}

async function archiveOf(
  zipPath: string,
): Promise<{ entries: ZipEntry[]; names: string[]; manifest: BackupManifest }> {
  const entries = await readZipEntries(zipPath);
  const manifestEntry = entries.find((entry) => entry.name === BACKUP_MANIFEST_ENTRY);
  if (!manifestEntry) throw new Error("the archive has no manifest");
  const manifest = JSON.parse(
    (await readZipEntry(zipPath, manifestEntry)).toString(),
  ) as BackupManifest;
  return { entries, names: entries.map((entry) => entry.name), manifest };
}

async function entryData(zipPath: string, name: string): Promise<Buffer> {
  const entry = (await readZipEntries(zipPath)).find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`${name} is not in the archive`);
  return await readZipEntry(zipPath, entry);
}

/** The registro copies a backup has in the profile right now: none once it has ended. */
async function snapshotFolders(userData: string): Promise<string[]> {
  return (await names(userData)).filter((name) => name.startsWith(BACKUP_SNAPSHOTS_PREFIX));
}

function backupWith(
  paths: Layout,
  options: { name?: string; limits?: BackupLimits; snapshotRegistro?: RegistroCopier } = {},
): Promise<BackupSummary> {
  return writeProfileBackup(join(paths.output, options.name ?? "backup.zip"), {
    userDataDir: paths.userData,
    workspaceRoot: paths.workspace,
    appVersion: "0.1.11",
    platform: "darwin",
    now: NOW,
    limits: options.limits,
    snapshotRegistro: options.snapshotRegistro,
  });
}

/** Moves a folder elsewhere and leaves a link to it in its place. */
async function moveBehindLink(folder: string, elsewhere: string): Promise<void> {
  await cp(folder, elsewhere, { recursive: true });
  await rm(folder, { recursive: true });
  await symlink(elsewhere, folder);
}

describe("agent memory in a backup", () => {
  it("holds one complete registro per agent, taken while it is open, and no side file", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const { live, chief } = await seedMemory(paths.userData);
    const chiefFolder = dirname(registroPath(paths.userData, "chief"));
    // The precondition: what was said is in the write-ahead log, not in the database file.
    expect(await names(chiefFolder)).toEqual(OPEN_REGISTRO_FILES);
    expect((await stat(join(chiefFolder, `${REGISTRO_FILE}-wal`))).size).toBeGreaterThan(
      (await stat(join(chiefFolder, REGISTRO_FILE))).size,
    );
    // Anything else under memory/ travels as the file it is.
    await writeFile(join(paths.userData, MEMORY_FOLDER, "notes.txt"), "kept as it is");

    const summary = await backupWith(paths);
    const zipPath = join(paths.output, "backup.zip");

    const { names: archived, manifest } = await archiveOf(zipPath);
    expect(archived.filter((name) => name.startsWith(`userData/${MEMORY_FOLDER}`)).sort()).toEqual([
      `userData/${MEMORY_FOLDER}`,
      `userData/${MEMORY_STATE_FILE}`,
      `userData/${MEMORY_FOLDER}/chief`,
      CHIEF_REGISTRO,
      `userData/${MEMORY_FOLDER}/notes.txt`,
      `userData/${MEMORY_FOLDER}/scout`,
      SCOUT_REGISTRO,
    ]);
    expect(archived.some((name) => /-(wal|shm|journal)$/.test(name))).toBe(false);
    expect(summary.skipped.filter((item) => item.path.includes(MEMORY_FOLDER))).toEqual([]);
    expect(manifest.stores[MEMORY_STATE_FILE]).toBe(MEMORY_STATE_VERSION);
    expect(manifest.includes.join(" ")).toContain("memory/");

    // Each registro is listed with the checksum of the bytes the archive holds.
    for (const [path, events] of [
      [CHIEF_REGISTRO, 30],
      [SCOUT_REGISTRO, 3],
    ] as const) {
      const data = await entryData(zipPath, path);
      expect(manifest.files).toContainEqual({
        path,
        size: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
      });
      // Alone in an empty profile, it opens with every event and can be searched.
      const agent = basename(dirname(path));
      const alone = await layout();
      const target = registroPath(alone.userData, agent);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
      const copy = await openMemory(alone.userData).registro(agent);
      expect(await copy.events()).toHaveLength(events);
      expect((await copy.search({ query: "licitacao" })).total).toBe(events);
      if (agent === "chief") {
        const found = await copy.search({ query: PROTOCOL, types: ["tool"] });
        expect(found.total).toBe(1);
        expect(found.hits[0]?.excerpt).toContain(PROTOCOL);
      }
    }

    // The profile's registro was only read: its log is still there and the agent goes on.
    expect(await names(chiefFolder)).toEqual(OPEN_REGISTRO_FILES);
    await chief.append(said(500, "dito depois do backup"));
    expect(await (await live.registro("chief")).events()).toHaveLength(31);
    expect(await snapshotFolders(paths.userData)).toEqual([]);
  });

  it("copies registros into a private folder inside the profile and removes it", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await seedMemory(paths.userData);
    const copies: { destination: string; folderMode: number; alreadyThere: string[] }[] = [];

    const summary = await backupWith(paths, {
      snapshotRegistro: async (sourcePath, destinationPath) => {
        const folder = dirname(destinationPath);
        copies.push({
          destination: destinationPath,
          folderMode: (await stat(folder)).mode & 0o777,
          alreadyThere: await names(folder),
        });
        return await snapshotRegistro(sourcePath, destinationPath);
      },
    });

    expect(copies).toHaveLength(2);
    const folder = dirname(copies[0]?.destination ?? "");
    // One folder for the whole backup, directly in the profile, for the owner only.
    expect(dirname(folder)).toBe(paths.userData);
    expect(basename(folder)).toMatch(/^backup-snapshots-[0-9a-f-]{36}$/);
    expect(dirname(copies[1]?.destination ?? "")).toBe(folder);
    if (process.platform !== "win32") {
      expect(copies.map((copy) => copy.folderMode)).toEqual([0o700, 0o700]);
    }
    // The first copy is one file, with nothing beside it, when the second starts.
    expect(copies[0]?.alreadyThere).toEqual([]);
    expect(copies[1]?.alreadyThere).toEqual([basename(copies[0]?.destination ?? "")]);
    // Nothing of it is in the archive under its own name, and it is gone when the backup ends.
    expect(summary.skipped).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ path: CHIEF_REGISTRO })]),
    );
    const { names: archived } = await archiveOf(join(paths.output, "backup.zip"));
    expect(archived.some((name) => name.includes(BACKUP_SNAPSHOTS_PREFIX))).toBe(false);
    expect(await snapshotFolders(paths.userData)).toEqual([]);
  });

  it("removes the copies when the backup is refused or fails", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await seedMemory(paths.userData);
    let copied = 0;
    const counting: RegistroCopier = async (sourcePath, destinationPath) => {
      copied += 1;
      return await snapshotRegistro(sourcePath, destinationPath);
    };

    // Too large only once the first registro copy joins: refused then, before a second copy.
    await expect(
      backupWith(paths, {
        limits: { maxFileBytes: 1024 * 1024, maxTotalBytes: 20_000 },
        snapshotRegistro: counting,
      }),
    ).rejects.toThrow(/more than a backup can hold/);
    expect(copied).toBe(1);
    expect(await snapshotFolders(paths.userData)).toEqual([]);
    expect(await readdir(paths.output)).toEqual([]);

    // The archive cannot be created: the copies made for it are removed all the same.
    copied = 0;
    await expect(
      writeProfileBackup(join(paths.output, "no-such-folder", "backup.zip"), {
        userDataDir: paths.userData,
        workspaceRoot: paths.workspace,
        appVersion: "0.1.11",
        platform: "darwin",
        snapshotRegistro: counting,
      }),
    ).rejects.toThrow(/ENOENT/);
    expect(copied).toBe(2);
    expect(await snapshotFolders(paths.userData)).toEqual([]);
    expect(await readdir(paths.output)).toEqual([]);

    // Already too large without memory: refused before any registro is copied.
    copied = 0;
    await expect(
      backupWith(paths, {
        limits: { maxFileBytes: 1024 * 1024, maxTotalBytes: 10 },
        snapshotRegistro: counting,
      }),
    ).rejects.toThrow(/more than a backup can hold/);
    expect(copied).toBe(0);
    expect(await snapshotFolders(paths.userData)).toEqual([]);
  });

  it("leaves a registro over the per-file limit out, says so, and saves the rest", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await seedMemory(paths.userData);
    const limit = 16 * 1024;
    // scout's file is over the limit as it is on disk. chief's is not yet: what makes it large
    // is still in the write-ahead log, so only its complete copy shows it.
    expect((await stat(registroPath(paths.userData, "scout"))).size).toBeGreaterThan(limit);
    expect((await stat(registroPath(paths.userData, "chief"))).size).toBeLessThan(limit);
    const copied: string[] = [];

    const summary = await backupWith(paths, {
      limits: { maxFileBytes: limit, maxTotalBytes: 1024 * 1024 },
      snapshotRegistro: async (sourcePath, destinationPath) => {
        copied.push(basename(dirname(sourcePath)));
        return await snapshotRegistro(sourcePath, destinationPath);
      },
    });

    const leftOut = [
      { path: CHIEF_REGISTRO, reason: "larger than 16 KB" },
      { path: SCOUT_REGISTRO, reason: "larger than 16 KB" },
    ];
    expect(summary.skipped.filter((item) => item.path.includes(MEMORY_FOLDER))).toEqual(leftOut);
    expect(copied).toEqual(["chief"]);
    // The dialog names them.
    expect(backupSavedDetail(summary)).toContain(
      "\n\nAgent memory left out: “Chief original” and “Scout” (larger than 16 KB).",
    );
    // The backup was written, with everything else, and says in itself what it lacks.
    const { names: archived, manifest } = await archiveOf(join(paths.output, "backup.zip"));
    expect(archived).toEqual(
      expect.arrayContaining([
        "userData/bots.json",
        `userData/${MEMORY_STATE_FILE}`,
        `userData/${MEMORY_FOLDER}/chief`,
        "workspace/Bots/chief/notes.md",
      ]),
    );
    expect(archived).not.toContain(CHIEF_REGISTRO);
    expect(archived).not.toContain(SCOUT_REGISTRO);
    expect(archived.some((name) => /-(wal|shm|journal)$/.test(name))).toBe(false);
    expect(manifest.skipped).toEqual(expect.arrayContaining(leftOut));
    expect(summary.fileCount).toBe(manifest.files.length);
    expect(await snapshotFolders(paths.userData)).toEqual([]);
    // It restores: the agents are back, without a registro until they speak again.
    const staged = await stage(paths, join(paths.output, "backup.zip"));
    expect(await names(join(staged.stagingDir, "userData", MEMORY_FOLDER, "chief"))).toEqual([]);
  });

  it("leaves out a registro that cannot be copied and saves the others", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await seedMemory(paths.userData);
    await addAgents(paths.userData, { id: "broken", name: "Edital 12", kind: "thread" });
    const broken = join(paths.userData, MEMORY_FOLDER, "broken", REGISTRO_FILE);
    await mkdir(dirname(broken));
    await writeFile(broken, "this is not a database ".repeat(20));

    const summary = await backupWith(paths, {
      snapshotRegistro: async (sourcePath, destinationPath) => {
        // scout is deleted while the backup runs: its folder goes before the copy is made.
        if (sourcePath === registroPath(paths.userData, "scout")) {
          await rm(dirname(sourcePath), { recursive: true });
        }
        return await snapshotRegistro(sourcePath, destinationPath);
      },
    });

    expect(summary.skipped.filter((item) => item.path.includes(MEMORY_FOLDER))).toEqual([
      {
        path: `userData/${MEMORY_FOLDER}/broken/${REGISTRO_FILE}`,
        reason: "could not be copied, left out",
      },
      { path: SCOUT_REGISTRO, reason: "removed during the backup" },
    ]);
    const zipPath = join(paths.output, "backup.zip");
    const { names: archived } = await archiveOf(zipPath);
    expect(archived).toContain(CHIEF_REGISTRO);
    expect(archived).not.toContain(`userData/${MEMORY_FOLDER}/broken/${REGISTRO_FILE}`);
    expect(archived).not.toContain(SCOUT_REGISTRO);
    expect(backupSavedDetail(summary)).toContain(
      "\n\nAgent memory left out: thread “Edital 12” (could not be copied); “Scout” (removed during the backup).",
    );
    // The file at fault is never changed, and nothing is left of the attempt.
    expect(await readFile(broken, "utf8")).toBe("this is not a database ".repeat(20));
    expect(await names(dirname(broken))).toEqual([REGISTRO_FILE]);
    expect(await snapshotFolders(paths.userData)).toEqual([]);
    // The backup restores: the agent whose memory was copied has it, the others start empty.
    const staged = await stage(paths, zipPath);
    const stagedMemory = join(staged.stagingDir, "userData", MEMORY_FOLDER);
    expect(await names(join(stagedMemory, "chief"))).toEqual([REGISTRO_FILE]);
    expect(await names(join(stagedMemory, "broken"))).toEqual([]);
  });

  it("names memory left out before anything else in the Backup saved dialog", () => {
    const saved =
      "12 files (3 MB). The Gmail app password is never included: enter it again after a restore.";
    const summary: BackupSummary = { fileCount: 12, totalBytes: 3 * 1024 * 1024, skipped: [] };
    expect(backupSavedDetail(summary)).toBe(saved);
    // As before for what is not memory: in order, five at most, node_modules never listed.
    const links = ["a", "b", "c", "d", "e", "f"].map((name) => ({
      path: `workspace/Shared/${name}`,
      reason: "link",
    }));
    summary.skipped = [
      { path: "workspace/Bots/chief/node_modules", reason: "rebuilt by its tools" },
      ...links,
    ];
    expect(backupSavedDetail(summary)).toBe(
      `${saved}\n\nLeft out: workspace/Shared/a (link), workspace/Shared/b (link), workspace/Shared/c (link), workspace/Shared/d (link), workspace/Shared/e (link) and 1 more.`,
    );
    summary.skipped.push({ path: CHIEF_REGISTRO, reason: "larger than 1.0 GB" });
    summary.memoryLeftOut = [{ label: "“Chief”", reason: "larger than 1.0 GB" }];
    const rest =
      "Left out: workspace/Shared/a (link), workspace/Shared/b (link), workspace/Shared/c (link), workspace/Shared/d (link), workspace/Shared/e (link) and 1 more.";
    expect(backupSavedDetail(summary)).toBe(
      `${saved}\n\nAgent memory left out: “Chief” (larger than 1.0 GB).\n\n${rest}`,
    );
    // Without a name to give, it is counted, and the id in the path is never shown.
    summary.memoryLeftOut = undefined;
    expect(backupSavedDetail(summary)).toBe(
      `${saved}\n\nAgent memory left out: 1 agent or thread (larger than 1.0 GB).\n\n${rest}`,
    );
    // More than five are all named; past ten the rest is counted.
    const many = (count: number) =>
      backupSavedDetail({
        fileCount: 12,
        totalBytes: 3 * 1024 * 1024,
        skipped: [],
        memoryLeftOut: Array.from({ length: count }, (_, index) => ({
          label: `“A${index + 1}”`,
          reason: "could not be copied, left out",
        })),
      });
    expect(many(7)).toBe(
      `${saved}\n\nAgent memory left out: “A1”, “A2”, “A3”, “A4”, “A5”, “A6” and “A7” (could not be copied).`,
    );
    expect(many(12)).toContain("“A9”, “A10” and 2 more (could not be copied).");
  });

  it("leaves out the memory of an agent deleted after its copy was made", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await seedMemory(paths.userData);

    const summary = await backupWith(paths, {
      snapshotRegistro: async (sourcePath, destinationPath) => {
        const result = await snapshotRegistro(sourcePath, destinationPath);
        // What deleting an agent does: its record goes first, then its entry in bots.json.
        if (sourcePath === registroPath(paths.userData, "scout")) {
          await rm(dirname(sourcePath), { recursive: true });
          await seedProfile(paths);
        }
        return result;
      },
    });

    const { names: archived } = await archiveOf(join(paths.output, "backup.zip"));
    expect(archived).toContain(CHIEF_REGISTRO);
    expect(archived).not.toContain(SCOUT_REGISTRO);
    expect(summary.skipped).toContainEqual({
      path: SCOUT_REGISTRO,
      reason: "removed during the backup",
    });
    // The person deleted it: the dialog has nothing to say about it.
    expect(backupSavedDetail(summary)).not.toMatch(/memory|scout/i);
  });

  it("saves an empty registro file as an empty record", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await mkdir(dirname(registroPath(paths.userData, "chief")), { recursive: true });
    await writeFile(registroPath(paths.userData, "chief"), "");

    const summary = await backupWith(paths);

    expect(summary.skipped.filter((item) => item.path.includes(MEMORY_FOLDER))).toEqual([]);
    const staged = await stage(paths, join(paths.output, "backup.zip"));
    expect(await memoryStats(join(staged.stagingDir, "userData"))).toEqual({
      agents: 1,
      events: 0,
      notes: 0,
      bytes: 0,
      unreadable: 0,
    });
  });

  it("saves nothing under memory that its own restore would refuse", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const { live } = await seedMemory(paths.userData);
    await live.close();
    const state = join(paths.userData, MEMORY_STATE_FILE);
    await writeFile(state, "{}");
    await mkdir(join(paths.userData, MEMORY_FOLDER, "odd"));
    await writeFile(join(paths.userData, MEMORY_FOLDER, "odd", "REGISTRO.SQLITE"), "x");
    await mkdir(join(paths.userData, MEMORY_FOLDER, "odd", `${REGISTRO_FILE}-wal`));

    const summary = await backupWith(paths);

    expect(summary.skipped).toEqual(
      expect.arrayContaining([
        { path: `userData/${MEMORY_STATE_FILE}`, reason: "unreadable, left out" },
        { path: `userData/${MEMORY_FOLDER}/odd/REGISTRO.SQLITE`, reason: "unsupported name" },
        { path: `userData/${MEMORY_FOLDER}/odd/${REGISTRO_FILE}-wal`, reason: "unsupported name" },
      ]),
    );
    expect(await readFile(state, "utf8")).toBe("{}");
    // It restores, and the records in it open: the store writes the version file it lacks.
    const staged = await stage(paths, join(paths.output, "backup.zip"));
    const memory = openMemory(join(staged.stagingDir, "userData"));
    expect(await (await memory.registro("chief")).events()).toHaveLength(30);
  });

  it("names whose memory is behind a link, and neither follows nor archives the link", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const { live } = await seedMemory(paths.userData);
    await live.close();
    // The person moved one agent's memory to another disk and left a link in its place.
    const elsewhere = join(paths.root, "other disk");
    await moveBehindLink(dirname(registroPath(paths.userData, "scout")), elsewhere);
    // Of a thread's memory, only the file is behind a link.
    await addAgents(paths.userData, { id: "thread-1", name: "Edital", kind: "thread" });
    await mkdir(dirname(registroPath(paths.userData, "thread-1")));
    await symlink(join(elsewhere, REGISTRO_FILE), registroPath(paths.userData, "thread-1"));

    const summary = await backupWith(paths);

    expect(summary.skipped).toContainEqual({
      path: `userData/${MEMORY_FOLDER}/scout`,
      reason: "link",
    });
    const zipPath = join(paths.output, "backup.zip");
    const { names: archived } = await archiveOf(zipPath);
    expect(archived).toContain(CHIEF_REGISTRO);
    expect(archived.some((name) => name.includes("scout"))).toBe(false);
    const detail = backupSavedDetail(summary);
    expect(detail).toContain(
      "\n\nAgent memory left out: “Scout” and thread “Edital” (behind a link).",
    );
    expect(detail).not.toContain(`userData/${MEMORY_FOLDER}`);
    const staged = await stage(paths, zipPath);
    expect(restoreConfirmation(staged, paths.workspace).detail).toContain(
      "\n\nThis backup was saved without the memory of “Scout” and thread “Edital”.\n\n",
    );
    expect(await names(elsewhere)).toEqual([REGISTRO_FILE]);
  });

  it("names everyone when the whole memory folder is behind a link", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const { live } = await seedMemory(paths.userData);
    await live.close();
    await addAgents(paths.userData, { id: "thread-1", name: "Edital", kind: "thread" });
    await moveBehindLink(join(paths.userData, MEMORY_FOLDER), join(paths.root, "other disk"));

    const summary = await backupWith(paths);

    const zipPath = join(paths.output, "backup.zip");
    const { names: archived } = await archiveOf(zipPath);
    expect(archived.some((name) => name.startsWith(`userData/${MEMORY_FOLDER}/`))).toBe(false);
    expect(archived).not.toContain(`userData/${MEMORY_FOLDER}`);
    const everyone = "“Chief original”, “Scout” and thread “Edital”";
    const detail = backupSavedDetail(summary);
    expect(detail).toContain(`\n\nAgent memory left out: ${everyone} (behind a link).`);
    expect(detail).not.toContain(`userData/${MEMORY_FOLDER}`);
    expect(restoreConfirmation(await stage(paths, zipPath), paths.workspace).detail).toContain(
      `\n\nThis backup was saved without the memory of ${everyone}.\n\n`,
    );

    // With a bots.json nobody can read there are no names, but it is still said.
    await writeFile(join(paths.userData, "bots.json"), "not json");
    const unnamed = await backupWith(paths);
    expect(backupSavedDetail(unnamed)).toContain(
      "\n\nAgent memory left out: all agents and threads (behind a link).",
    );
    expect(restoreConfirmation(await stage(paths, zipPath), paths.workspace).detail).toContain(
      "\n\nThis backup was saved without the memory of all agents and threads.\n\n",
    );
  });

  it("does not archive a folder that is where a registro should be, and names the agent", async () => {
    const paths = await layout();
    await seedProfile(paths);
    await mkdir(registroPath(paths.userData, "chief"), { recursive: true });
    await writeFile(join(registroPath(paths.userData, "chief"), "x"), "x");

    const summary = await backupWith(paths);

    expect(backupSavedDetail(summary)).toContain(
      "\n\nAgent memory left out: “Chief original” (not a regular file).",
    );
    // A restore refuses such a folder: the backup must not carry it.
    const staged = await stage(paths, join(paths.output, "backup.zip"));
    expect(staged.memoryLeftOut).toEqual(["“Chief original”"]);
  });

  it("says how large memory is when it makes the backup too large, and what helps", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const { live } = await seedMemory(paths.userData);
    await live.close();
    await backupWith(paths, { name: "whole.zip" });
    const { manifest } = await archiveOf(join(paths.output, "whole.zip"));
    const sizeOf = (prefix: string) =>
      manifest.files
        .filter((file) => file.path.startsWith(prefix))
        .reduce((sum, file) => sum + file.size, 0);
    const memoryBytes = sizeOf(`userData/${MEMORY_FOLDER}/`);
    const refusal = async (maxTotalBytes: number) =>
      (
        (await backupWith(paths, { limits: { maxFileBytes: 1024 * 1024, maxTotalBytes } }).catch(
          (error: unknown) => error,
        )) as Error
      ).message;
    const memory = `Agent memory is ${Math.round(memoryBytes / 1024)} KB of it`;

    // Moving workspace files cannot help: nobody is sent to move them.
    const alone = await refusal(memoryBytes - 1);
    expect(alone).toContain("more than a backup can hold");
    expect(alone).toContain(`${memory}, and moving files out of ~/OpenBot would not make enough`);
    expect(alone).toContain(`copy ${paths.userData} and ~/OpenBot yourself.`);
    expect(alone).not.toContain("Move large files");
    // Large workspace files beside it: moving them is enough, and memory is still named.
    await writeFile(join(paths.workspace, "Shared", "large.bin"), Buffer.alloc(100_000));
    const together = await refusal(memoryBytes + 50_000);
    expect(together).toContain(`${memory}. Move large files out of ~/OpenBot/Bots,`);
    // Too large before memory is counted: memory is not blamed.
    expect(await refusal(50_000)).not.toMatch(/memory/i);
    expect(await names(paths.output)).toEqual(["whole.zip"]);
  });

  it("removes at the next launch the copies of a backup that never ended", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const stale = join(paths.userData, `${BACKUP_SNAPSHOTS_PREFIX}6f1c0d3e`);
    await mkdir(stale);
    await writeFile(join(stale, `0-${REGISTRO_FILE}`), "a copy the app did not live to remove");

    await expect(
      applyPendingRestore({
        userDataDir: paths.userData,
        workspaceRoot: paths.workspace,
        appVersion: "0.1.12",
      }),
    ).resolves.toEqual({ kind: "none" });

    expect(await snapshotFolders(paths.userData)).toEqual([]);
    expect(await names(join(paths.userData, "backups"))).toEqual(["before-0.1.11-x"]);

    // Also when that launch has a restore to run: the copies are no part of either profile.
    const staged = await stage(paths, await backup(paths));
    await writeRestorePending(paths.userData, staged, LATER);
    await mkdir(stale);
    await writeFile(join(stale, `0-${REGISTRO_FILE}`), "left again");
    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome.kind).toBe("restored");
    expect(await snapshotFolders(paths.userData)).toEqual([]);
    await expect(lstat(join(staged.asideUserDataDir, basename(stale)))).rejects.toThrow();
  });
});

describe("memory upkeep in a backup", () => {
  const clock = { now: () => NOW.getTime(), timeZone: "UTC" };

  it("brings back its settings and what was used", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const upkeep = new MemoryWorkStore(paths.userData, clock);
    await upkeep.updateSettings({ dailyLimitTokens: 50_000 });
    const run = await upkeep.reserve({
      botId: "chief",
      provider: "codex",
      model: "gpt-5.6-luna",
      estimate: 5_000,
      work: "labels",
    });
    if (!run.ok) throw new Error(run.reason);
    await upkeep.settle(run.id, {
      outcome: "done",
      inputTokens: 1_200,
      outputTokens: 34,
      estimated: false,
      accepted: 1,
      discarded: 0,
    });
    const zipPath = await backup(paths);
    const { names: archived, manifest } = await archiveOf(zipPath);
    expect(archived).toContain(`userData/${MEMORY_WORK_FILE}`);
    expect(manifest.stores[MEMORY_WORK_FILE]).toBe(MEMORY_WORK_STATE_VERSION);

    await upkeep.updateSettings({ enabled: false, dailyLimitTokens: 500_000 });
    await writeRestorePending(paths.userData, await stage(paths, zipPath), LATER);
    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome.kind).toBe("restored");
    expect(await new MemoryWorkStore(paths.userData, clock).read()).toMatchObject({
      usable: true,
      settings: { enabled: true, dailyLimitTokens: 50_000 },
      usedTokens: 1_234,
    });
  });

  it("starts with its default settings after a backup from before it", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const zipPath = await backup(paths);
    const upkeep = new MemoryWorkStore(paths.userData, clock);
    await upkeep.updateSettings({ enabled: false });
    await writeRestorePending(paths.userData, await stage(paths, zipPath), LATER);
    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome.kind).toBe("restored");
    expect(await names(paths.userData)).not.toContain(MEMORY_WORK_FILE);
    expect(await new MemoryWorkStore(paths.userData, clock).read()).toMatchObject({
      usable: true,
      settings: { enabled: true, dailyLimitTokens: 100_000 },
      usedTokens: 0,
    });
  });
});

describe("agent memory in a restore", () => {
  it("brings memory back: the record is there and can be searched", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const { live, chief } = await seedMemory(paths.userData);
    const zipPath = await backup(paths);
    // The owner keeps working after the backup: more is said, and another agent starts.
    await chief.append(said(900, "dito depois do backup"));
    await (await live.registro("newbot")).append(said(1, "agente criado depois do backup"));
    await seedProfile(paths, "changed");

    const staged = await stage(paths, zipPath);
    await writeRestorePending(paths.userData, staged, LATER);
    // The app did not close cleanly: the registro being replaced still has its log beside it.
    await crashWithOpenLog(paths.userData, live);
    const chiefFolder = dirname(registroPath(paths.userData, "chief"));

    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome.kind).toBe("restored");

    // What the backup held and nothing else: one file per agent, no log of the replaced profile
    // beside a restored database.
    expect(await names(join(paths.userData, MEMORY_FOLDER))).toEqual(["chief", "scout"]);
    expect(await names(chiefFolder)).toEqual([REGISTRO_FILE]);
    expect(await names(dirname(registroPath(paths.userData, "scout")))).toEqual([REGISTRO_FILE]);
    expect(await readJson(join(paths.userData, MEMORY_STATE_FILE))).toEqual({
      version: MEMORY_STATE_VERSION,
    });
    expect((await readProfileManifest(paths.userData))?.stores[MEMORY_STATE_FILE]).toBe(
      MEMORY_STATE_VERSION,
    );
    // The replaced memory is kept aside whole: each registro with its log, which still reads.
    const asideMemory = join(staged.asideUserDataDir, MEMORY_FOLDER);
    expect(await names(asideMemory)).toEqual(["chief", "newbot", "scout"]);
    expect(await names(join(asideMemory, "chief"))).toEqual(OPEN_REGISTRO_FILES);
    expect(await readJson(join(staged.asideUserDataDir, MEMORY_STATE_FILE))).toEqual({
      version: MEMORY_STATE_VERSION,
    });
    expect(await memoryStats(staged.asideUserDataDir)).toMatchObject({
      agents: 3,
      events: 31 + 1 + 3,
      unreadable: 0,
    });

    // The launch goes on and opens the restored record: the backup's, searchable, and it grows.
    const memory = openMemory(paths.userData);
    const record = await memory.registro("chief");
    expect(await record.events()).toHaveLength(30);
    const found = await record.search({ query: PROTOCOL });
    expect(found.total).toBe(1);
    expect(found.hits[0]).toMatchObject({ kind: "tool_result", tool: "read_document" });
    expect(found.hits[0]?.excerpt).toContain(PROTOCOL);
    expect((await record.search({ query: "licitacao" })).total).toBe(30);
    expect((await record.search({ query: "depois" })).total).toBe(0);
    expect(await (await memory.registro("scout")).events()).toHaveLength(3);
    await record.append(said(901, "dito depois da restauração"));
    expect((await record.search({ query: "restauracao" })).total).toBe(1);
  });

  it("leaves no memory behind when the backup has none", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const zipPath = await backup(paths);
    const { names: archived } = await archiveOf(zipPath);
    expect(archived.some((name) => name.includes(MEMORY_FOLDER))).toBe(false);
    // Memory starts after the backup was made.
    const { live } = await seedMemory(paths.userData);
    await seedProfile(paths, "changed");

    const staged = await stage(paths, zipPath);
    await writeRestorePending(paths.userData, staged, LATER);
    await crashWithOpenLog(paths.userData, live);
    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome.kind).toBe("restored");

    const left = await names(paths.userData);
    expect(left).not.toContain(MEMORY_FOLDER);
    expect(left).not.toContain(MEMORY_STATE_FILE);
    expect((await readProfileManifest(paths.userData))?.stores).not.toHaveProperty(
      MEMORY_STATE_FILE,
    );
    // Nothing was deleted: the memory in use before the restore is aside, whole.
    expect(await names(join(staged.asideUserDataDir, MEMORY_FOLDER))).toEqual(["chief", "scout"]);
    expect(await readJson(join(staged.asideUserDataDir, MEMORY_STATE_FILE))).toEqual({
      version: MEMORY_STATE_VERSION,
    });
    expect(await memoryStats(staged.asideUserDataDir)).toMatchObject({
      agents: 2,
      events: 33,
      unreadable: 0,
    });
    // An agent that speaks again starts a new, empty record.
    const record = await openMemory(paths.userData).registro("chief");
    expect(await record.events()).toEqual([]);
  });

  it("puts memory back whole, with its log, when the restore is rolled back", async () => {
    const paths = await layout();
    await seedProfile(paths, "original");
    const { live, chief } = await seedMemory(paths.userData);
    const zipPath = await backup(paths);
    await chief.append(said(900, "dito depois do backup"));
    await seedProfile(paths, "changed");
    const staged = await stage(paths, zipPath);
    await writeRestorePending(paths.userData, staged, LATER);
    await crashWithOpenLog(paths.userData, live);
    const { rename: move } = await import("node:fs/promises");

    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
      rename: async (from, to) => {
        // The backup's memory is already in place when its Shared folder cannot move in.
        if (to === join(paths.workspace, "Shared") && from.includes("restore-staging-")) {
          expect(await names(dirname(registroPath(paths.userData, "chief")))).toEqual([
            REGISTRO_FILE,
          ]);
          throw new Error("disk full");
        }
        await move(from, to);
      },
    });

    expect(outcome).toEqual({ kind: "rolled-back", error: "disk full" });
    await expect(lstat(staged.asideUserDataDir)).rejects.toThrow();
    // The memory in use is back as it was, log included: nothing said after the backup is lost.
    expect(await names(join(paths.userData, MEMORY_FOLDER))).toEqual(["chief", "scout"]);
    expect(await names(dirname(registroPath(paths.userData, "chief")))).toEqual(
      OPEN_REGISTRO_FILES,
    );
    const record = await openMemory(paths.userData).registro("chief");
    expect(await record.events()).toHaveLength(31);
    expect((await record.search({ query: "depois" })).total).toBe(1);
    expect((await record.search({ query: PROTOCOL })).total).toBe(1);
  });

  it("refuses a backup whose memory a newer version wrote", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const { live } = await seedMemory(paths.userData);
    await live.close();
    await writeJson(join(paths.userData, MEMORY_STATE_FILE), {
      version: MEMORY_STATE_VERSION + 1,
    });
    const zipPath = await backup(paths);
    const before = await readFile(registroPath(paths.userData, "chief"));

    const refusal = (await stage(paths, zipPath).catch(
      (error: unknown) => error,
    )) as RestoreRefusal;

    expect(refusal).toBeInstanceOf(RestoreRefusal);
    expect(refusal.message).toBe("This backup is from a newer Bastion");
    expect(refusal.detail).toContain("can't read: Agent memory.");
    expect(refusal.detail).toContain("Nothing was changed.");
    expect((await names(paths.userData)).some((name) => name.startsWith("restore-"))).toBe(false);
    expect((await readFile(registroPath(paths.userData, "chief"))).equals(before)).toBe(true);
  });

  it("refuses an archive with a write-ahead log beside a registro", async () => {
    const paths = await layout();
    const zipPath = join(paths.output, "with-log.zip");
    const writer = await ZipWriter.create(zipPath);
    const files: { path: string; size: number; sha256: string }[] = [];
    for (const path of [CHIEF_REGISTRO, `${CHIEF_REGISTRO}-wal`]) {
      files.push({ path, ...(await writer.addBuffer(path, Buffer.from("x"))) });
    }
    await writer.addBuffer(BACKUP_MANIFEST_ENTRY, Buffer.from(JSON.stringify(manifestFor(files))));
    await writer.close();

    const refusal = (await stage(paths, zipPath).catch(
      (error: unknown) => error,
    )) as RestoreRefusal;

    expect(refusal).toBeInstanceOf(RestoreRefusal);
    expect(refusal.message).toBe("This file isn't a Bastion backup");
    expect(refusal.detail).toContain(`"${CHIEF_REGISTRO}-wal" is not part of a Bastion profile.`);
    expect(await readdir(paths.userData)).toEqual([]);
  });

  it.each([
    `${REGISTRO_FILE}-WAL`,
    `${REGISTRO_FILE}-Shm`,
    `${REGISTRO_FILE}-JOURNAL`,
    "REGISTRO.SQLITE",
    "REGISTRO.SQLITE-WAL",
    `${REGISTRO_FILE}-wal.`,
    `${REGISTRO_FILE}-wal `,
    `${REGISTRO_FILE}-wal::$DATA`,
  ])("refuses an archive with %j in memory", async (name) => {
    const paths = await layout();
    const path = `userData/${MEMORY_FOLDER}/chief/${name}`;
    const refusal = await refusalOf(paths, { [path]: "x" });
    expect(refusal.message).toBe("This file isn't a Bastion backup");
    expect(refusal.detail).toContain(`"${path}" is not part of a Bastion profile.`);
    expect(await readdir(paths.userData)).toEqual([]);
  });

  it.each(['{"version":0}', "{}", "not json", '{"version":"1"}', '{"version":1.5}', "[]", ""])(
    "refuses as damaged a backup whose memory.json is %j",
    async (text) => {
      const paths = await layout();
      const refusal = await refusalOf(paths, { [`userData/${MEMORY_STATE_FILE}`]: text });
      expect(refusal.message).toBe("This backup is damaged");
      expect(refusal.detail).toBe(
        "userData/memory.json (agent memory) has no valid version. Nothing was changed.",
      );
      expect(await readdir(paths.userData)).toEqual([]);
    },
  );

  it.each([
    `${REGISTRO_FILE}-wal/x`,
    `chief/${REGISTRO_FILE}-wal/x`,
    `chief/${REGISTRO_FILE}-SHM/deeper/x`,
  ])("refuses an archive with a side file's name as a folder: %j in memory", async (name) => {
    const paths = await layout();
    const path = `userData/${MEMORY_FOLDER}/${name}`;
    const refusal = await refusalOf(paths, { [path]: "x" });
    expect(refusal.message).toBe("This file isn't a Bastion backup");
    expect(refusal.detail).toContain(`"${path}" is not part of a Bastion profile.`);
    expect(await readdir(paths.userData)).toEqual([]);
  });

  it.each([
    ["text", CHIEF_REGISTRO, "half a database"],
    ["the start of the header", CHIEF_REGISTRO, "SQLite format 3"],
    ["another header of the same length", CHIEF_REGISTRO, `SQLite format 4\0${"x".repeat(500)}`],
    ["a folder", `${CHIEF_REGISTRO}/x`, "x"],
  ])("refuses as damaged a backup whose registro is %s", async (_what, path, text) => {
    const paths = await layout();
    await seedProfile(paths);
    const { live } = await seedMemory(paths.userData);
    await live.close();
    const before = await contentsOf(paths);

    const refusal = await refusalOf(paths, { [path]: text });

    expect(refusal.message).toBe("This backup is damaged");
    expect(refusal.detail).toBe(
      `${CHIEF_REGISTRO} (agent memory) is not a database. Nothing was changed.`,
    );
    // No staging folder is left, and the profile in use is as it was.
    expect(await contentsOf(paths)).toEqual(before);
  });

  it("does not restore the memory of an agent the backup does not have", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const { live } = await seedMemory(paths.userData);
    await addAgents(paths.userData, { id: "thread-1", name: "Edital", kind: "thread" });
    await (await live.registro("thread-1")).append(said(1));
    // A record its agent's deletion left behind: bots.json does not know it.
    await (await live.registro("ghost")).append(said(1, "dito a um agente apagado"));
    await writeFile(join(paths.userData, MEMORY_FOLDER, "notes.txt"), "kept as it is");
    const zipPath = await backup(paths);
    expect((await archiveOf(zipPath)).names).toContain(
      `userData/${MEMORY_FOLDER}/ghost/${REGISTRO_FILE}`,
    );

    const staged = await stage(paths, zipPath);

    expect(await names(join(staged.stagingDir, "userData", MEMORY_FOLDER))).toEqual([
      "chief",
      "notes.txt",
      "scout",
      "thread-1",
    ]);
    // The profile in use is not touched.
    expect(await names(join(paths.userData, MEMORY_FOLDER))).toContain("ghost");

    // With a bots.json nobody can read, whose a record is cannot be told: all of it stays.
    await writeFile(join(paths.userData, "bots.json"), '{"version":1,"bots":"?"}');
    const unknown = await stage(paths, await backup(paths));
    expect(await names(join(unknown.stagingDir, "userData", MEMORY_FOLDER))).toContain("ghost");
  });

  it("says before a restore that memory is replaced, and whose the backup lacks", async () => {
    const paths = await layout();
    await seedProfile(paths);
    // A backup from before agent memory.
    const before = restoreConfirmation(await stage(paths, await backup(paths)), paths.workspace);
    expect(before.detail).toContain("replace your agents, conversations, agent memory, routines,");
    expect(before.detail).not.toContain("saved without");

    await seedMemory(paths.userData);
    await addAgents(paths.userData, { id: "thread-1", name: "Edital", kind: "thread" });
    const threadRegistro = registroPath(paths.userData, "thread-1");
    await mkdir(dirname(threadRegistro));
    await writeFile(threadRegistro, "this is not a database ".repeat(20));
    await backupWith(paths, {
      snapshotRegistro: async (sourcePath, destinationPath) => {
        if (sourcePath === registroPath(paths.userData, "chief")) throw new Error("ENOSPC");
        return await snapshotRegistro(sourcePath, destinationPath);
      },
    });
    const staged = await stage(paths, join(paths.output, "backup.zip"));
    expect(restoreConfirmation(staged, paths.workspace).detail).toContain(
      "\n\nThis backup was saved without the memory of “Chief original” and thread “Edital”.\n\n",
    );
  });

  it.each(["aside:memory.json", "aside:memory", "in:memory.json", "in:memory"])(
    "resumes a swap interrupted after %s with memory whole",
    async (crashPoint) => {
      const paths = await layout();
      await seedProfile(paths, "original");
      const { live, chief } = await seedMemory(paths.userData);
      const zipPath = await backup(paths);
      await chief.append(said(900, "dito depois do backup"));
      await live.close();
      await seedProfile(paths, "changed");
      const staged = await stage(paths, zipPath);
      await writeRestorePending(paths.userData, staged, LATER);
      const steps: string[] = [];

      await expect(
        applyPendingRestore({
          userDataDir: paths.userData,
          workspaceRoot: paths.workspace,
          appVersion: "0.1.12",
          now: LATER,
          afterStep: (step) => {
            steps.push(step);
            if (step === crashPoint) throw new SimulatedCrash(step);
          },
        }),
      ).rejects.toThrow(SimulatedCrash);
      expect(steps).toContain(crashPoint);

      const outcome = await applyPendingRestore({
        userDataDir: paths.userData,
        workspaceRoot: paths.workspace,
        appVersion: "0.1.12",
        now: LATER,
      });
      expect(outcome.kind).toBe("restored");
      // The backup's memory is in place and the replaced one aside, each exactly once.
      expect(await memoryStats(paths.userData)).toMatchObject({
        agents: 2,
        events: 33,
        unreadable: 0,
      });
      expect(await memoryStats(staged.asideUserDataDir)).toMatchObject({
        agents: 2,
        events: 34,
        unreadable: 0,
      });
      expect(await names(dirname(registroPath(paths.userData, "chief")))).toEqual([REGISTRO_FILE]);
      expect(await readRestorePending(paths.userData)).toBeNull();
    },
  );

  it("finishes a swap interrupted after any step, with both memories whole", async () => {
    const swap = await swapWithOpenLog();
    const steps: string[] = [];
    await applyPendingRestore({ ...swap.input, afterStep: (step) => steps.push(step) });
    expect(steps).toEqual(
      expect.arrayContaining(["aside:memory", "phase:moving-in", "in:memory", "manifest"]),
    );

    for (const crashPoint of steps) {
      await swap.reset();
      await expect(
        applyPendingRestore({
          ...swap.input,
          afterStep: (step) => {
            if (step === crashPoint) throw new SimulatedCrash(step);
          },
        }),
      ).rejects.toThrow(SimulatedCrash);

      expect((await applyPendingRestore(swap.input)).kind, crashPoint).toBe("restored");

      expect(await readRestorePending(swap.paths.userData), crashPoint).toBeNull();
      // No log of the replaced record beside the restored one; it is aside, with its own.
      expect(await names(dirname(registroPath(swap.paths.userData, "chief"))), crashPoint).toEqual([
        REGISTRO_FILE,
      ]);
      expect(await names(dirname(registroPath(swap.aside, "chief"))), crashPoint).toEqual(
        OPEN_REGISTRO_FILES,
      );
      // Both open and can be searched; only the one set aside has what was said after the backup.
      expect(await searched(swap.paths.userData), crashPoint).toEqual({
        events: 30,
        protocol: 1,
        afterBackup: 0,
      });
      expect(await searched(swap.aside), crashPoint).toEqual({
        events: 31,
        protocol: 1,
        afterBackup: 1,
      });
    }
  }, 60_000);

  it("leaves the profile byte for byte as it was when any move fails", async () => {
    const swap = await swapWithOpenLog();
    const { rename: move } = await import("node:fs/promises");
    const moves: string[] = [];
    await applyPendingRestore({
      ...swap.input,
      rename: async (from, to) => {
        moves.push(from);
        await move(from, to);
      },
    });
    // Memory leaves the profile and memory arrives from the backup.
    expect(moves.filter((from) => basename(from) === MEMORY_FOLDER)).toHaveLength(2);

    for (const [failing, from] of moves.entries()) {
      await swap.reset();
      let made = 0;
      const outcome = await applyPendingRestore({
        ...swap.input,
        rename: async (source, target) => {
          made += 1;
          // Only this one fails: the moves that put everything back succeed.
          if (made === failing + 1) throw new Error("disk full");
          await move(source, target);
        },
      });
      expect(outcome, from).toEqual({ kind: "rolled-back", error: "disk full" });
      expect(await contentsOf(swap.paths), from).toEqual(swap.before);
      await expect(lstat(swap.aside), from).rejects.toThrow();
    }
    // What came back opens, with what was only in its log.
    expect(await searched(swap.paths.userData)).toEqual({
      events: 31,
      protocol: 1,
      afterBackup: 1,
    });
  }, 60_000);
});

/**
 * A restore ready for the next launch, over a profile whose `chief` crashed with its last words
 * only in the write-ahead log. `reset` puts the disk back to that moment.
 */
async function swapWithOpenLog() {
  const paths = await layout();
  await seedProfile(paths, "original");
  const { live, chief } = await seedMemory(paths.userData);
  const zipPath = await backup(paths);
  await chief.append(said(900, "dito depois do backup"));
  await seedProfile(paths, "changed");
  await crashWithOpenLog(paths.userData, live);
  const before = await contentsOf(paths);
  const staged = await stage(paths, zipPath);
  await writeRestorePending(paths.userData, staged, LATER);
  const image = await mkdtemp(join(tmpdir(), "openbot-backup-image-"));
  roots.push(image);
  await cp(paths.root, image, { recursive: true });
  return {
    paths,
    before,
    aside: staged.asideUserDataDir,
    input: {
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    },
    reset: async () => {
      await rm(paths.root, { recursive: true });
      await cp(image, paths.root, { recursive: true });
    },
  };
}

/** What chief's record in a profile answers, opened as the app opens it. */
async function searched(userData: string) {
  const store = new MemoryStore(userData);
  try {
    const record = await store.registro("chief");
    return {
      events: (await record.events()).length,
      protocol: (await record.search({ query: PROTOCOL })).total,
      afterBackup: (await record.search({ query: "depois" })).total,
    };
  } finally {
    await store.close();
  }
}

/**
 * Every file of the profile and the workspace with its checksum, and every folder. The note a
 * rolled back restore leaves (restore-failed-<time>.json) is not part of the profile.
 */
async function contentsOf(paths: Layout): Promise<Record<string, string>> {
  const contents: Record<string, string> = {};
  for (const [label, root] of [
    ["userData", paths.userData],
    ["workspace", paths.workspace],
  ] as const) {
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (entry.name.startsWith("restore-failed-")) continue;
      const path = join(entry.parentPath, entry.name);
      contents[`${label}${path.slice(root.length)}`] = entry.isDirectory()
        ? "folder"
        : createHash("sha256")
            .update(await readFile(path))
            .digest("hex");
    }
  }
  return contents;
}

/** The refusal of an archive that holds these files and nothing else. */
async function refusalOf(paths: Layout, contents: Record<string, string>): Promise<RestoreRefusal> {
  const zipPath = join(paths.output, "made.zip");
  const writer = await ZipWriter.create(zipPath);
  const files: { path: string; size: number; sha256: string }[] = [];
  for (const [path, text] of Object.entries(contents)) {
    files.push({ path, ...(await writer.addBuffer(path, Buffer.from(text))) });
  }
  await writer.addBuffer(BACKUP_MANIFEST_ENTRY, Buffer.from(JSON.stringify(manifestFor(files))));
  await writer.close();
  const refusal = await stage(paths, zipPath).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(RestoreRefusal);
  return refusal as RestoreRefusal;
}

function manifestFor(files: { path: string; size: number; sha256: string }[]): BackupManifest {
  return {
    format: "bastion-profile-backup",
    schemaVersion: 2,
    appName: "Bastion",
    appVersion: "0.1.11",
    createdAt: NOW.toISOString(),
    platform: "darwin",
    stores: {},
    includes: [],
    excludes: [],
    secretsRemoved: [],
    skipped: [],
    directories: [],
    files,
  };
}
