// @vitest-environment node

import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_CONTEXT_STATE_VERSION } from "../backend/agent-context-store";
import { BOT_STATE_VERSION } from "../backend/bot-store";
import { BROWSER_STATE_VERSION } from "../backend/browser-state";
import { CONNECTION_STATE_VERSION } from "../backend/connections/connection-store";
import { ORIGINS_STATE_VERSION } from "../backend/connections/origins/known-origins";
import { CONVERSATION_LOG_STATE_VERSION } from "../backend/conversation-log-store";
import { GROUP_STATE_VERSION } from "../backend/group-store";
import { MAILBOX_STATE_VERSION } from "../backend/mailbox-store";
import { PUBLICATION_STATE_VERSION } from "../backend/publication-store";
import { RESEARCH_STATE_VERSION } from "../backend/research-store";
import { ROUTINE_STATE_VERSION } from "../backend/routine-store";
import { WORKFLOW_STATE_VERSION } from "../backend/workflow-store";
import {
  BACKUPS_FOLDER,
  compareVersions,
  inspectProfile,
  newerProfileMessage,
  PROFILE_MANIFEST_FILE,
  PROFILE_STORES,
  pruneSnapshots,
  readProfileManifest,
  snapshotBeforeUpgrade,
  writeProfileManifest,
} from "./profile-compat";
import { SETUP_STATE_VERSION } from "./setup-store";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "openbot-profile-"));
  roots.push(root);
  return root;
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
      "routines.json": ROUTINE_STATE_VERSION,
      "workflows.json": WORKFLOW_STATE_VERSION,
      "research.json": RESEARCH_STATE_VERSION,
      "connections.json": CONNECTION_STATE_VERSION,
      "connection-origins.json": ORIGINS_STATE_VERSION,
      "publication.json": PUBLICATION_STATE_VERSION,
      "agent-context.json": AGENT_CONTEXT_STATE_VERSION,
      "groups.json": GROUP_STATE_VERSION,
      "openbot-setup-v2.json": SETUP_STATE_VERSION,
      "openbot-browser-state-v1.json": BROWSER_STATE_VERSION,
    });
    expect(new Set(PROFILE_STORES.map((store) => store.label)).size).toBe(PROFILE_STORES.length);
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
    expect(result).toEqual({ created: true, path: expectedPath, includedResearch: true });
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
