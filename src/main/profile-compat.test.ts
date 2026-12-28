// @vitest-environment node

import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BOT_STATE_VERSION } from "../backend/bot-store";
import { BROWSER_STATE_VERSION } from "../backend/browser-state";
import { CONNECTION_STATE_VERSION } from "../backend/connections/connection-store";
import { ORIGINS_STATE_VERSION } from "../backend/connections/origins/known-origins";
import { CONVERSATION_LOG_STATE_VERSION } from "../backend/conversation-log-store";
import { GROUP_STATE_VERSION } from "../backend/group-store";
import { MAILBOX_STATE_VERSION } from "../backend/mailbox-store";
import {
  MEMORY_FOLDER,
  MEMORY_STATE_FILE,
  MEMORY_STATE_VERSION,
  type MemoryEventInput,
  MemoryStore,
  messageKey,
  REGISTRO_FILE,
  registroPath,
  snapshotRegistro,
} from "../backend/memory";
import { MEMORY_WORK_FILE, MEMORY_WORK_STATE_VERSION } from "../backend/memory/work-store";
import { PUBLICATION_STATE_VERSION } from "../backend/publication-store";
import { RESEARCH_STATE_VERSION } from "../backend/research-store";
import { ROUTINE_STATE_VERSION } from "../backend/routine-store";
import { WORKFLOW_STATE_VERSION } from "../backend/workflow-store";
import {
  BACKUPS_FOLDER,
  compareVersions,
  inspectProfile,
  MEMORY_SNAPSHOT_LIMIT_BYTES,
  newerProfileMessage,
  PROFILE_FOLDERS,
  PROFILE_MANIFEST_FILE,
  PROFILE_STORES,
  pruneSnapshots,
  readProfileManifest,
  snapshotBeforeUpgrade,
  writeProfileManifest,
} from "./profile-compat";
import { SETUP_STATE_VERSION } from "./setup-store";

const roots: string[] = [];
const memoryStores: MemoryStore[] = [];

afterEach(async () => {
  await Promise.all(memoryStores.splice(0).map((store) => store.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "openbot-profile-"));
  roots.push(root);
  return root;
}

/** Agent memory of a profile, closed when the test ends. */
function openMemory(userData: string): MemoryStore {
  const store = new MemoryStore(userData);
  memoryStores.push(store);
  return store;
}

const NOON = Date.UTC(2026, 11, 19, 12);

function said(index: number, text = `mensagem ${index} sobre a licitação`): MemoryEventInput {
  return {
    key: messageKey(`m${index}`),
    at: NOON + index * 1_000,
    kind: "message",
    actor: "person",
    visibility: "search",
    text,
  };
}

async function listing(folder: string): Promise<string[]> {
  return (await readdir(folder)).sort();
}

async function snapshotOfDisk(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of await readdir(root)) {
    const path = join(root, name);
    const info = await stat(path);
    result[name] = info.isDirectory() ? "<dir>" : `${info.mtimeMs}:${await readFile(path, "utf8")}`;
  }
  return result;
}

describe("PROFILE_STORES", () => {
  it("takes each supported version from the store's own constant", () => {
    const supported = Object.fromEntries(
      PROFILE_STORES.map((store) => [store.file, store.supportedVersion]),
    );
    expect(supported).toEqual({
      "bots.json": BOT_STATE_VERSION,
      "mailbox.json": MAILBOX_STATE_VERSION,
      "conversation-log.json": CONVERSATION_LOG_STATE_VERSION,
      "memory.json": MEMORY_STATE_VERSION,
      "memory-work.json": MEMORY_WORK_STATE_VERSION,
      "routines.json": ROUTINE_STATE_VERSION,
      "workflows.json": WORKFLOW_STATE_VERSION,
      "research.json": RESEARCH_STATE_VERSION,
      "connections.json": CONNECTION_STATE_VERSION,
      "connection-origins.json": ORIGINS_STATE_VERSION,
      "publication.json": PUBLICATION_STATE_VERSION,
      "groups.json": GROUP_STATE_VERSION,
      "openbot-setup-v2.json": SETUP_STATE_VERSION,
      "openbot-browser-state-v1.json": BROWSER_STATE_VERSION,
    });
    expect(new Set(PROFILE_STORES.map((store) => store.label)).size).toBe(PROFILE_STORES.length);
  });

  it("lists what memory work may spend, and refuses a newer one without touching it", async () => {
    expect(PROFILE_STORES).toContainEqual({
      file: "memory-work.json",
      label: "Memory upkeep",
      supportedVersion: MEMORY_WORK_STATE_VERSION,
    });
    const root = await temporaryRoot();
    const newer = `{"version":${MEMORY_WORK_STATE_VERSION + 1}}\n`;
    await writeFile(join(root, MEMORY_WORK_FILE), newer);
    expect((await inspectProfile(root)).newerStores).toEqual([
      {
        file: MEMORY_WORK_FILE,
        label: "Memory upkeep",
        foundVersion: MEMORY_WORK_STATE_VERSION + 1,
        supportedVersion: MEMORY_WORK_STATE_VERSION,
      },
    ]);
    expect(await readFile(join(root, MEMORY_WORK_FILE), "utf8")).toBe(newer);
  });

  it("lists agent memory: its version file as a store, its folder as a profile folder", () => {
    expect(PROFILE_STORES).toContainEqual({
      file: MEMORY_STATE_FILE,
      label: "Agent memory",
      supportedVersion: MEMORY_STATE_VERSION,
    });
    expect(PROFILE_FOLDERS).toEqual(["research", "workflows", "attachment-drafts", MEMORY_FOLDER]);
  });
});

describe("inspectProfile", () => {
  it("reports stores written by a newer version and changes nothing on disk", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "bots.json"), `{"version":${BOT_STATE_VERSION + 1},"bots":[]}\n`);
    await writeFile(join(root, "routines.json"), `{"version":${ROUTINE_STATE_VERSION + 4}}\n`);
    await writeFile(join(root, "mailbox.json"), `{"version":${MAILBOX_STATE_VERSION}}\n`);
    await writeFile(join(root, "research.json"), "{corrupt");
    const before = await snapshotOfDisk(root);

    const inspection = await inspectProfile(root);

    expect(inspection.newerStores).toEqual([
      {
        file: "bots.json",
        label: "Agents and conversations",
        foundVersion: BOT_STATE_VERSION + 1,
        supportedVersion: BOT_STATE_VERSION,
      },
      {
        file: "routines.json",
        label: "Routines",
        foundVersion: ROUTINE_STATE_VERSION + 4,
        supportedVersion: ROUTINE_STATE_VERSION,
      },
    ]);
    expect(inspection.hasStores).toBe(true);
    expect(inspection.manifest).toBeNull();
    expect(await snapshotOfDisk(root)).toEqual(before);
  });

  it("accepts an empty profile and current or older versions", async () => {
    const empty = await temporaryRoot();
    expect(await inspectProfile(empty)).toEqual({
      newerStores: [],
      manifest: null,
      hasStores: false,
    });

    const current = await temporaryRoot();
    await writeFile(join(current, "research.json"), '{"version":1}\n');
    await writeFile(join(current, "bots.json"), '{"version":"9"}\n');
    const inspection = await inspectProfile(current);
    expect(inspection.newerStores).toEqual([]);
    expect(inspection.hasStores).toBe(true);
  });

  it("reports agent memory written by a newer version and opens no registro", async () => {
    const root = await temporaryRoot();
    const store = openMemory(root);
    await (await store.registro("chief")).append(said(1, "o protocolo é 2026/001.234-5"));
    await store.close();
    // What this build wrote is accepted, and counts as a profile that exists.
    expect(await inspectProfile(root)).toEqual({
      newerStores: [],
      manifest: null,
      hasStores: true,
    });

    await writeFile(join(root, MEMORY_STATE_FILE), `{"version":${MEMORY_STATE_VERSION + 1}}\n`);
    const registro = registroPath(root, "chief");
    const before = { disk: await snapshotOfDisk(root), registro: await readFile(registro) };

    const inspection = await inspectProfile(root);

    expect(inspection.newerStores).toEqual([
      {
        file: MEMORY_STATE_FILE,
        label: "Agent memory",
        foundVersion: MEMORY_STATE_VERSION + 1,
        supportedVersion: MEMORY_STATE_VERSION,
      },
    ]);
    // The refusal the boot shows for it.
    expect(
      newerProfileMessage({
        currentVersion: "0.5.0",
        lastWrittenBy: "0.6.0",
        newerStores: inspection.newerStores,
      }).detail,
    ).toBe(
      "Bastion 0.5.0 can’t read: Agent memory. Nothing was changed. Install Bastion 0.6.0 or newer, or restore a backup.",
    );
    // Nothing changed, and the database was not opened: no side file appeared beside it.
    expect(await snapshotOfDisk(root)).toEqual(before.disk);
    expect(await listing(dirname(registro))).toEqual([REGISTRO_FILE]);
    expect((await readFile(registro)).equals(before.registro)).toBe(true);
  });
});

describe("profile manifest", () => {
  it("records the writer and the version of each store on disk", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "bots.json"), '{"version":1,"bots":[]}\n');
    await writeFile(join(root, "research.json"), '{"version":2,"runs":[]}\n');

    const written = await writeProfileManifest(root, "0.2.0", new Date("2026-12-14T10:00:00Z"));

    expect(written).toEqual({
      lastWrittenBy: "0.2.0",
      lastWrittenAt: "2026-12-14T10:00:00.000Z",
      stores: { "bots.json": 1, "research.json": 2 },
    });
    expect(await readProfileManifest(root)).toEqual(written);
    expect(await readdir(root)).not.toContain(expect.stringMatching(/\.tmp$/));
  });

  it("records the version of agent memory once an agent has a registro", async () => {
    const root = await temporaryRoot();
    const store = openMemory(root);
    await (await store.registro("chief")).append(said(1));

    const written = await writeProfileManifest(root, "0.5.0", new Date("2026-12-19T12:00:00Z"));

    expect(written.stores).toEqual({ [MEMORY_STATE_FILE]: MEMORY_STATE_VERSION });
  });

  it("reads a missing or corrupt manifest as absent", async () => {
    const root = await temporaryRoot();
    expect(await readProfileManifest(root)).toBeNull();
    await writeFile(join(root, PROFILE_MANIFEST_FILE), "{nope");
    expect(await readProfileManifest(root)).toBeNull();
  });
});

describe("newerProfileMessage", () => {
  it("names the newer writer, the current version and each unreadable store", () => {
    expect(
      newerProfileMessage({
        currentVersion: "0.2.0",
        lastWrittenBy: "0.3.1",
        newerStores: [{ label: "Agents and conversations" }, { label: "Routines" }],
      }),
    ).toEqual({
      title: "Bastion can’t open this profile",
      message: "This profile was saved by Bastion 0.3.1.",
      detail:
        "Bastion 0.2.0 can’t read: Agents and conversations, Routines. Nothing was changed. Install Bastion 0.3.1 or newer, or restore a backup.",
    });
  });

  it("falls back to a newer version when the writer is unknown or not newer", () => {
    for (const lastWrittenBy of [null, "0.1.0"]) {
      const text = newerProfileMessage({
        currentVersion: "0.2.0",
        lastWrittenBy,
        newerStores: [{ label: "Inbox" }],
      });
      expect(text.message).toBe("This profile was saved by a newer version of Bastion.");
      expect(text.detail).toBe(
        "Bastion 0.2.0 can’t read: Inbox. Nothing was changed. Install the newer version of Bastion, or restore a backup.",
      );
    }
  });
});

describe("compareVersions", () => {
  it.each([
    ["0.2.0", "0.1.11", 1],
    ["0.1.11", "0.1.9", 1],
    ["0.2.0", "0.2.0", 0],
    ["0.2.0-beta.1", "0.2.0", -1],
    ["v1.0.0", "0.9.0", 1],
  ] as const)("compares %s with %s", (left, right, expected) => {
    expect(compareVersions(left, right)).toBe(expected);
  });
});

describe("snapshotBeforeUpgrade", () => {
  it("takes no snapshot on a first run", async () => {
    const root = await temporaryRoot();
    const inspection = await inspectProfile(root);
    await expect(
      snapshotBeforeUpgrade({ userDataDir: root, currentVersion: "0.2.0", inspection }),
    ).resolves.toEqual({ created: false, reason: "first-run" });
    expect(await readdir(root)).toEqual([]);
  });

  it("takes no snapshot when the same or a newer version wrote the profile", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "bots.json"), '{"version":1,"bots":[]}\n');
    await writeProfileManifest(root, "0.2.0");
    const inspection = await inspectProfile(root);
    await expect(
      snapshotBeforeUpgrade({ userDataDir: root, currentVersion: "0.2.0", inspection }),
    ).resolves.toEqual({ created: false, reason: "same-version" });
    await expect(
      snapshotBeforeUpgrade({ userDataDir: root, currentVersion: "0.1.11", inspection }),
    ).resolves.toEqual({ created: false, reason: "not-older" });
    expect(await readdir(root)).not.toContain(BACKUPS_FOLDER);
  });

  it("copies the profile before a newer version opens it, even without a manifest", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "bots.json"), '{"version":1,"bots":["a"]}\n');
    await writeFile(join(root, "openbot-setup-v2.json"), '{"version":2}\n');
    await mkdir(join(root, "research", "run-1"), { recursive: true });
    await writeFile(join(root, "research", "run-1", "conversation.json"), "{}\n");
    const inspection = await inspectProfile(root);

    const result = await snapshotBeforeUpgrade({
      userDataDir: root,
      currentVersion: "0.2.0",
      inspection,
      now: new Date("2026-12-14T10:30:00.123Z"),
    });

    const expectedPath = join(root, BACKUPS_FOLDER, "before-0.2.0-20261214T103000123Z");
    // No agent has memory yet: none to include, and none left out.
    expect(result).toEqual({
      created: true,
      path: expectedPath,
      includedResearch: true,
      includedMemory: false,
    });
    expect(await readFile(join(expectedPath, "bots.json"), "utf8")).toBe(
      '{"version":1,"bots":["a"]}\n',
    );
    expect(await readFile(join(expectedPath, "openbot-setup-v2.json"), "utf8")).toBe(
      '{"version":2}\n',
    );
    expect(
      await readFile(join(expectedPath, "research", "run-1", "conversation.json"), "utf8"),
    ).toBe("{}\n");
    expect((await readdir(join(root, BACKUPS_FOLDER))).sort()).toEqual([
      "before-0.2.0-20261214T103000123Z",
    ]);
  });

  it("leaves a large research folder out and still copies the JSON files", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "bots.json"), '{"version":1,"bots":[]}\n');
    await writeProfileManifest(root, "0.1.11");
    await mkdir(join(root, "research"), { recursive: true });
    await writeFile(join(root, "research", "big.bin"), "x".repeat(200));
    const inspection = await inspectProfile(root);

    const result = await snapshotBeforeUpgrade({
      userDataDir: root,
      currentVersion: "0.2.0",
      inspection,
      researchLimitBytes: 100,
    });

    expect(result).toMatchObject({ created: true, includedResearch: false });
    if (!result.created) throw new Error("expected a snapshot");
    expect((await readdir(result.path)).sort()).toEqual(["bots.json", PROFILE_MANIFEST_FILE]);
  });

  it("keeps only the newest three snapshots and never touches other folders", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "bots.json"), '{"version":1,"bots":[]}\n');
    const backups = join(root, BACKUPS_FOLDER);
    await mkdir(join(backups, "my-own-copy"), { recursive: true });
    for (const [version, stamp] of [
      ["0.1.9", "20260101T000000000Z"],
      ["0.1.10", "20260201T000000000Z"],
      ["0.1.11", "20260301T000000000Z"],
    ]) {
      await mkdir(join(backups, `before-${version}-${stamp}`));
    }
    const inspection = await inspectProfile(root);

    await snapshotBeforeUpgrade({
      userDataDir: root,
      currentVersion: "0.2.0",
      inspection,
      now: new Date("2026-12-14T00:00:00.000Z"),
    });

    expect((await readdir(backups)).sort()).toEqual([
      "before-0.1.10-20260201T000000000Z",
      "before-0.1.11-20260301T000000000Z",
      "before-0.2.0-20261214T000000000Z",
      "my-own-copy",
    ]);
    expect(await pruneSnapshots(backups, 3)).toEqual([]);
  });
});

describe("snapshotBeforeUpgrade with agent memory", () => {
  /**
   * A profile an older version wrote, with the memory of two agents. scout was closed cleanly:
   * one file. chief was not (the app crashed): no process has it open, and its 40 events are
   * still only in the write-ahead log beside the database.
   */
  async function profileWithMemory(): Promise<string> {
    const root = await temporaryRoot();
    await writeFile(join(root, "bots.json"), '{"version":1,"bots":[]}\n');
    await writeProfileManifest(root, "0.1.11");
    const closed = openMemory(root);
    await (await closed.registro("scout")).append(said(1, "o protocolo é 2026/001.234-5"));
    await closed.close();
    const live = openMemory(root);
    const chief = await live.registro("chief");
    await chief.appendMany(Array.from({ length: 40 }, (_, index) => said(index)));
    const folder = dirname(registroPath(root, "chief"));
    const image = join(await temporaryRoot(), "chief");
    await cp(folder, image, { recursive: true });
    // A clean close would move the log into the database and remove it.
    await live.close();
    await rm(folder, { recursive: true });
    await cp(image, folder, { recursive: true });
    return root;
  }

  it("copies each agent's registro as one file that opens alone with every event", async () => {
    const root = await profileWithMemory();
    const chiefFolder = dirname(registroPath(root, "chief"));
    expect(await listing(chiefFolder)).toEqual([
      "registro.sqlite",
      "registro.sqlite-shm",
      "registro.sqlite-wal",
    ]);
    expect((await stat(join(chiefFolder, "registro.sqlite-wal"))).size).toBeGreaterThan(
      (await stat(join(chiefFolder, "registro.sqlite"))).size,
    );
    const lines: string[] = [];

    const result = await snapshotBeforeUpgrade({
      userDataDir: root,
      currentVersion: "0.2.0",
      inspection: await inspectProfile(root),
      now: new Date("2026-12-19T12:00:00.000Z"),
      log: (line) => lines.push(line),
    });

    const copy = join(root, BACKUPS_FOLDER, "before-0.2.0-20261219T120000000Z");
    expect(result).toEqual({
      created: true,
      path: copy,
      includedResearch: false,
      includedMemory: true,
    });
    expect(lines).toEqual([]);
    expect(MEMORY_SNAPSHOT_LIMIT_BYTES).toBe(200 * 1024 * 1024);
    expect(await listing(copy)).toEqual([
      "bots.json",
      MEMORY_FOLDER,
      MEMORY_STATE_FILE,
      PROFILE_MANIFEST_FILE,
    ]);
    expect(await listing(join(copy, MEMORY_FOLDER))).toEqual(["chief", "scout"]);
    // One database file per agent: no write-ahead log, no partial copy.
    expect(await listing(join(copy, MEMORY_FOLDER, "chief"))).toEqual([REGISTRO_FILE]);
    expect(await listing(join(copy, MEMORY_FOLDER, "scout"))).toEqual([REGISTRO_FILE]);
    if (process.platform !== "win32") {
      expect((await stat(join(copy, MEMORY_FOLDER, "chief", REGISTRO_FILE))).mode & 0o777).toBe(
        0o600,
      );
    }

    // Put back by hand into an empty profile, the copy opens alone and can be searched.
    const restored = await temporaryRoot();
    await cp(join(copy, MEMORY_FOLDER), join(restored, MEMORY_FOLDER), { recursive: true });
    await cp(join(copy, MEMORY_STATE_FILE), join(restored, MEMORY_STATE_FILE));
    const memory = openMemory(restored);
    const chief = await memory.registro("chief");
    expect(await chief.events()).toHaveLength(40);
    expect((await chief.search({ query: "licitacao" })).total).toBe(40);
    const scout = await memory.registro("scout");
    expect((await scout.search({ query: '"2026/001.234-5"' })).total).toBe(1);

    // The profile's own memory was only read: the log is still there, and the version that
    // opens the profile next finds every event and goes on.
    expect(await listing(chiefFolder)).toEqual([
      "registro.sqlite",
      "registro.sqlite-shm",
      "registro.sqlite-wal",
    ]);
    const live = await openMemory(root).registro("chief");
    expect(await live.events()).toHaveLength(40);
    await live.append(said(99));
    expect(await live.events()).toHaveLength(41);
  });

  it("leaves memory out above its limit, says so in the result and in the log", async () => {
    const root = await profileWithMemory();
    const lines: string[] = [];

    const result = await snapshotBeforeUpgrade({
      userDataDir: root,
      currentVersion: "0.2.0",
      inspection: await inspectProfile(root),
      memoryLimitBytes: 16 * 1024,
      log: (line) => lines.push(line),
    });

    expect(result).toMatchObject({
      created: true,
      includedMemory: false,
      memoryLeftOut: "over-limit",
    });
    if (!result.created) throw new Error("expected a snapshot");
    // The JSON files are copied all the same; nothing of memory is, not even part of it.
    expect(await listing(result.path)).toEqual([
      "bots.json",
      MEMORY_STATE_FILE,
      PROFILE_MANIFEST_FILE,
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^Agent memory \(\d+ KB\) is larger than 16 KB: it was left out of the profile copy saved before this update\.$/,
    );
    // Sizes only: no agent, no path.
    for (const secret of [root, "chief", "scout", "registro"]) {
      expect(lines[0]).not.toContain(secret);
    }
  });

  it("logs to the console when no log is given", async () => {
    const root = await profileWithMemory();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const result = await snapshotBeforeUpgrade({
        userDataDir: root,
        currentVersion: "0.2.0",
        inspection: await inspectProfile(root),
        memoryLimitBytes: 16 * 1024,
      });
      expect(result).toMatchObject({ created: true, includedMemory: false });
      expect(warn.mock.calls).toEqual([
        [expect.stringMatching(/^Agent memory \(\d+ KB\) is larger than 16 KB: it was left out/)],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("copies the registros it can and reports the one it cannot", async () => {
    const root = await profileWithMemory();
    const broken = join(root, MEMORY_FOLDER, "broken", REGISTRO_FILE);
    await mkdir(dirname(broken));
    await writeFile(broken, "this is not a database ".repeat(20));
    const lines: string[] = [];

    const result = await snapshotBeforeUpgrade({
      userDataDir: root,
      currentVersion: "0.2.0",
      inspection: await inspectProfile(root),
      log: (line) => lines.push(line),
    });

    expect(result).toMatchObject({
      created: true,
      includedMemory: false,
      memoryLeftOut: "unreadable",
    });
    if (!result.created) throw new Error("expected a snapshot");
    // The agents whose memory could be read have it; nothing is left of the one that could not.
    expect(await listing(join(result.path, MEMORY_FOLDER))).toEqual(["chief", "scout"]);
    expect(await listing(join(result.path, MEMORY_FOLDER, "chief"))).toEqual([REGISTRO_FILE]);
    expect(lines).toEqual([
      "The memory of 1 of 3 agents could not be copied: it was left out of the profile copy saved before this update.",
    ]);
    // The file at fault is never changed.
    expect(await readFile(broken, "utf8")).toBe("this is not a database ".repeat(20));
    expect(await listing(dirname(broken))).toEqual([REGISTRO_FILE]);
  });

  it("removes at a later launch a copy that a crash left half made", async () => {
    const root = await profileWithMemory();
    const backups = join(root, BACKUPS_FOLDER);
    // What a kill during the copy leaves: backups/.before-<version>-<time>.partial, memory in it.
    const interrupted = join(backups, ".before-0.2.0-20261201T080000000Z.partial");
    const copied = join(interrupted, MEMORY_FOLDER, "scout", REGISTRO_FILE);
    await snapshotRegistro(registroPath(root, "scout"), copied);
    expect((await readFile(copied)).includes("2026/001.234-5")).toBe(true);
    // Never touched: a complete copy, the person's own folder, a file that only has the name.
    await mkdir(join(backups, "before-0.1.9-20260101T000000000Z"));
    await mkdir(join(backups, "my-own-copy.partial"));
    await writeFile(join(backups, ".before-notes.partial"), "a file, not a folder");

    // The next launch takes its copy: the older version still wrote the profile last.
    const result = await snapshotBeforeUpgrade({
      userDataDir: root,
      currentVersion: "0.2.0",
      inspection: await inspectProfile(root),
      now: new Date("2026-12-02T08:00:00.000Z"),
    });
    expect(result).toMatchObject({ created: true, includedMemory: true });
    expect(await listing(backups)).toEqual([
      ".before-notes.partial",
      "before-0.1.9-20260101T000000000Z",
      "before-0.2.0-20261202T080000000Z",
      "my-own-copy.partial",
    ]);

    // A launch that takes no copy removes one too: this version already wrote the profile.
    const again = join(backups, ".before-0.2.0-20261203T080000000Z.partial");
    await mkdir(join(again, MEMORY_FOLDER), { recursive: true });
    await writeProfileManifest(root, "0.2.0");
    await expect(
      snapshotBeforeUpgrade({
        userDataDir: root,
        currentVersion: "0.2.0",
        inspection: await inspectProfile(root),
      }),
    ).resolves.toEqual({ created: false, reason: "same-version" });
    expect(await listing(backups)).toEqual([
      ".before-notes.partial",
      "before-0.1.9-20260101T000000000Z",
      "before-0.2.0-20261202T080000000Z",
      "my-own-copy.partial",
    ]);
  });

  it("still copies the JSON files when the memory folder cannot be read", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "bots.json"), '{"version":1,"bots":[]}\n');
    await writeProfileManifest(root, "0.1.11");
    await writeFile(join(root, MEMORY_FOLDER), "a file where the folder should be");
    const lines: string[] = [];

    const result = await snapshotBeforeUpgrade({
      userDataDir: root,
      currentVersion: "0.2.0",
      inspection: await inspectProfile(root),
      log: (line) => lines.push(line),
    });

    expect(result).toMatchObject({
      created: true,
      includedMemory: false,
      memoryLeftOut: "unreadable",
    });
    if (!result.created) throw new Error("expected a snapshot");
    expect(await listing(result.path)).toEqual(["bots.json", PROFILE_MANIFEST_FILE]);
    expect(lines).toEqual([
      "Agent memory could not be read: it was left out of the profile copy saved before this update.",
    ]);
  });
});
