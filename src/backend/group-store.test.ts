// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Group } from "../shared/groups";
import { GROUP_STATE_VERSION, GroupStore, takeSeq } from "./group-store";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-group-store-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const STAMP = "2026-12-19T10:00:00.000Z";

function group(id = "g1", state: Group["state"] = "idle"): Group {
  return {
    id,
    title: "Pilot",
    state,
    nextSeq: 1,
    revision: 1,
    generation: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
    participations: [],
    excerpts: [],
    utterances: [],
    rounds: [],
    actions: [],
    calls: [],
  };
}

describe("GroupStore", () => {
  it("starts empty and round-trips groups through groups.json", async () => {
    const store = new GroupStore(root);
    await store.load();
    expect(store.state.groups).toEqual([]);
    await store.update((state) => {
      state.groups.push(group());
    });
    const reread = new GroupStore(root);
    await reread.load();
    expect(reread.state.groups).toEqual([group()]);
    const raw = JSON.parse(await readFile(join(root, "groups.json"), "utf8"));
    expect(raw.version).toBe(GROUP_STATE_VERSION);
  });

  it("writes atomically: no temporary file is left and a failed change rolls back", async () => {
    const store = new GroupStore(root);
    await store.load();
    await store.update((state) => {
      state.groups.push(group());
    });
    await expect(
      store.update((state) => {
        state.groups[0].title = "Broken";
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(store.state.groups[0]?.title).toBe("Pilot");
    expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(JSON.parse(await readFile(join(root, "groups.json"), "utf8")).groups[0].title).toBe(
      "Pilot",
    );
  });

  it("refuses a file from a newer version and never overwrites it", async () => {
    const newer = '{"version":2,"groups":[]}\n';
    await writeFile(join(root, "groups.json"), newer);
    const store = new GroupStore(root);
    await expect(store.load()).rejects.toThrow("newer version");
    await expect(
      store.update((state) => {
        state.groups.push(group());
      }),
    ).rejects.toThrow("newer version");
    expect(await readFile(join(root, "groups.json"), "utf8")).toBe(newer);
  });

  it("quarantines a corrupt file and starts empty", async () => {
    await writeFile(join(root, "groups.json"), "{corrupt");
    const store = new GroupStore(root);
    await store.load();
    expect(store.state.groups).toEqual([]);
    expect(store.quarantinedPath).toMatch(/groups\.json\.corrupt-/);
    const names = await readdir(root);
    const moved = names.find((name) => name.startsWith("groups.json.corrupt-"));
    expect(moved).toBeDefined();
    expect(await readFile(join(root, moved as string), "utf8")).toBe("{corrupt");
  });

  it("hands out a monotonic sequence per group, even for concurrent updates", async () => {
    const store = new GroupStore(root);
    await store.load();
    await store.update((state) => {
      state.groups.push(group("g1"), group("g2"));
    });
    const seqs = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        store.update((state) => {
          const target = state.groups[index % 2] as Group;
          return { id: target.id, seq: takeSeq(target) };
        }),
      ),
    );
    for (const id of ["g1", "g2"]) {
      const own = seqs.filter((entry) => entry.id === id).map((entry) => entry.seq);
      expect(own).toEqual(Array.from({ length: 10 }, (_, index) => index + 1));
    }
    const reread = new GroupStore(root);
    await reread.load();
    expect(reread.state.groups.map((item) => item.nextSeq)).toEqual([11, 11]);
  });

  it("brings a running group back paused after a restart", async () => {
    const running = group("g1", "running");
    running.rounds.push({
      id: "r1",
      seq: 1,
      question: "Plan?",
      questionUtteranceId: null,
      startKey: "k",
      generation: 0,
      eligibleParticipationIds: [],
      maxUtterances: 3,
      state: "running",
      callId: null,
      usage: { utterances: 0, inputTokens: null, outputTokens: null, costUsd: null },
      createdAt: STAMP,
      endedAt: null,
    });
    await writeFile(
      join(root, "groups.json"),
      JSON.stringify({ version: GROUP_STATE_VERSION, groups: [running] }),
    );
    const store = new GroupStore(root);
    await store.load();
    expect(store.state.groups[0]?.state).toBe("paused");
    expect(store.state.groups[0]?.rounds[0]?.state).toBe("paused");
  });
});
