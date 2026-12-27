// @vitest-environment node

import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentContextMirror } from "../backend/agent-context-mirror";
import { AgentContextStore } from "../backend/agent-context-store";
import { BOT_STATE_VERSION } from "../backend/bot-store";
import { CONVERSATION_LOG_STATE_VERSION } from "../backend/conversation-log-store";
import { PUBLICATION_STATE_VERSION } from "../backend/publication-store";
import { ROUTINE_STATE_VERSION } from "../backend/routine-store";
import {
  applyPendingRestore,
  BACKUP_MANIFEST_ENTRY,
  type BackupManifest,
  RESTORE_PENDING_FILE,
  RestoreRefusal,
  readRestorePending,
  runRestoreFlow,
  SimulatedCrash,
  stageRestore,
  writeProfileBackup,
  writeRestorePending,
} from "./profile-backup";
import { PROFILE_MANIFEST_FILE, readProfileManifest, writeProfileManifest } from "./profile-compat";
import { readZipEntries, readZipEntry, ZipWriter } from "./zip-archive";
import { rawZip } from "./zip-archive.test-helpers";

const roots: string[] = [];

afterEach(async () => {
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

  it("round-trips an agent's notes and files", async () => {
    const paths = await layout();
    await seedProfile(paths);
    const context = async () => {
      const store = new AgentContextStore(paths.userData, async () => "PDF TEXT");
      await store.load();
      return store;
    };
    const original = join(paths.root, "politica.pdf");
    await writeFile(original, "PDF");
    const before = await context();
    await before.addNote("chief", { title: "", text: "Kept note" });
    const file = await before.addFile("chief", original);
    const workspace = join(paths.workspace, "Bots", "chief");
    await new AgentContextMirror(before).sync("chief", workspace);
    await writeFile(join(workspace, "bastion-context", "own.md"), "OWN");
    const zipPath = await backup(paths);
    await before.forget("chief");

    await writeRestorePending(paths.userData, await stage(paths, zipPath), LATER);
    const outcome = await applyPendingRestore({
      userDataDir: paths.userData,
      workspaceRoot: paths.workspace,
      appVersion: "0.1.12",
      now: LATER,
    });
    expect(outcome.kind).toBe("restored");
    const after = await context();
    expect(after.owner("chief")).toMatchObject({ notes: [{ text: "Kept note" }], files: [file] });
    expect(await after.isIntact("chief", file)).toBe(true);
    expect(await after.isTextIntact("chief", file)).toBe(true);
    // The workspace's copy is not in the backup: it is made again. The agent's own file is.
    expect(await names(join(workspace, "bastion-context"))).toEqual(["own.md"]);
    expect(await new AgentContextMirror(after).sync("chief", workspace)).toEqual(new Set());
    expect(
      await readFile(join(workspace, "bastion-context", file.id, "politica.pdf"), "utf8"),
    ).toBe("PDF");
    expect(
      await readFile(join(workspace, "bastion-context", file.id, "politica.pdf.txt"), "utf8"),
    ).toBe("PDF TEXT");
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
