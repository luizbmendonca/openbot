// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Group, PendingAction } from "../shared/groups";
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
      mentionOnly: false,
      questionVersion: 1,
      maxUtterances: 3,
      state: "running",
      callId: "c2",
      failedCallId: null,
      usage: {
        utterances: 0,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        unreportedCalls: 0,
      },
      stopReason: null,
      createdAt: STAMP,
      endedAt: null,
    });
    const call = (id: string): Group["calls"][number] => ({
      id,
      roundId: "r1",
      participationId: "p1",
      generation: 0,
      questionVersion: 1,
      state: "running",
      quoteUtteranceId: null,
      nextParticipationId: null,
      error: null,
      usage: { inputTokens: null, outputTokens: null, costUsd: null },
      startedAt: STAMP,
      endedAt: null,
    });
    // c1 was published before the crash (its utterance is there); c2 never answered.
    running.calls.push(call("c1"), call("c2"));
    running.utterances.push({
      id: "c1",
      seq: 1,
      author: { kind: "participant", participationId: "p1", name: "Bia" },
      text: "Plan A.",
      quoteUtteranceId: null,
      roundId: "r1",
      generation: 0,
      excerptIds: [],
      toolsUsed: [],
      state: "published",
      callId: "c1",
      mentions: [],
      nextParticipationId: null,
      error: null,
      createdAt: STAMP,
    });
    running.nextSeq = 2;
    await writeFile(
      join(root, "groups.json"),
      JSON.stringify({ version: GROUP_STATE_VERSION, groups: [running] }),
    );
    const store = new GroupStore(root);
    await store.load();
    const loaded = store.state.groups[0];
    expect(loaded?.state).toBe("paused");
    expect(loaded?.rounds[0]).toMatchObject({ state: "paused", callId: null });
    // Reconciled by id: no duplicate utterance, and the unanswered call is not published later.
    expect(loaded?.calls.map((item) => [item.id, item.state])).toEqual([
      ["c1", "published"],
      ["c2", "discarded"],
    ]);
    expect(loaded?.utterances.map((item) => item.id)).toEqual(["c1"]);
    const saved = JSON.parse(await readFile(join(root, "groups.json"), "utf8"));
    expect(saved.groups[0].rounds[0].state).toBe("paused");
  });

  it("blocks writes when the file cannot be read for any reason but its absence", async () => {
    // A directory where the file should be: reading fails with EISDIR, not ENOENT.
    await mkdir(join(root, "groups.json"));
    const store = new GroupStore(root);
    await expect(store.load()).rejects.toThrow();
    expect(store.blocked).not.toBeNull();
    await expect(
      store.update((state) => {
        state.groups.push(group());
      }),
    ).rejects.toThrow();
  });

  it("blocks writes when a corrupt file cannot be moved aside", async () => {
    await writeFile(join(root, "groups.json"), "{corrupt");
    const store = new GroupStore(root, {
      rename: async () => {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      },
    });
    await expect(store.load()).rejects.toThrow("EACCES");
    expect(store.quarantinedPath).toBeNull();
    expect(store.blocked?.message).toContain("EACCES");
    await expect(
      store.update((state) => {
        state.groups.push(group());
      }),
    ).rejects.toThrow("EACCES");
    expect(await readFile(join(root, "groups.json"), "utf8")).toBe("{corrupt");
  });

  it("drops saved action cards of an unknown shape with a warning, keeping the rest", async () => {
    const valid: PendingAction = {
      id: "a1",
      roundId: "r1",
      callId: "c1",
      participationId: "p1",
      proposedBy: "Bia",
      request: { kind: "send_email", to: ["team@example.com"], subject: "Plan", body: "Text" },
      target: null,
      state: "proposed",
      detail: null,
      resultRef: null,
      createdAt: STAMP,
      expiresAt: STAMP,
      decidedAt: null,
      resolvedAt: null,
    };
    const stored = group();
    stored.actions = [
      valid,
      { ...valid, id: "a2", request: { kind: "wire_money", amount: 10 } },
      { ...valid, id: "a3", state: "approved" },
      { ...valid, id: "a4", createdAt: "yesterday" },
      { ...valid, id: "a5", request: { kind: "send_email", to: "x@example.com" } },
      { ...valid, id: "a6", decidedAt: 12 },
      {
        ...valid,
        id: "a7",
        request: { kind: "run_workflow", workflowId: "w1", routineId: "r1" },
        state: "done",
        decidedAt: STAMP,
        resolvedAt: STAMP,
      },
    ] as unknown as PendingAction[];
    await writeFile(
      join(root, "groups.json"),
      JSON.stringify({ version: GROUP_STATE_VERSION, groups: [stored] }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const store = new GroupStore(root);
      await store.load();
      expect(store.blocked).toBeNull();
      expect(store.quarantinedPath).toBeNull();
      expect(store.state.groups[0]?.actions.map((action) => action.id)).toEqual(["a1", "a7"]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("5 saved action card(s)"));
    } finally {
      warn.mockRestore();
    }
  });
});
