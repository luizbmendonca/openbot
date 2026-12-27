// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Group, PendingAction } from "../shared/groups";
import { GroupService } from "./group-service";
import { GROUP_STATE_VERSION, GROUPS_V1_BACKUP_FILE, GroupStore, takeSeq } from "./group-store";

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
    const newer = '{"version":3,"groups":[]}\n';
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

/** A phase 01 file: an agent, its conversation, one who left, an empty excerpt, a round, a card. */
function versionOne() {
  const identity = {
    name: "Bia",
    role: "Planning",
    description: "Plan well.",
    avatarShape: "cercle",
    avatarColor: "orange",
    model: "gpt-5.6-luna",
    provider: "codex",
  };
  const participation = (id: string, kind: string, botId: string, extra: object = {}) => ({
    id,
    kind,
    botId,
    inviteKey: `g1:${kind}:${botId}`,
    identity: { ...identity, name: botId === "bia" ? "Bia" : "Caio" },
    modelOverride: null,
    excerptId: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    removedAt: null,
    ...extra,
  });
  const source = (botId: string, messageIds: string[]) => ({
    kind: "agent-conversation",
    botId,
    threadId: `thread-${botId}`,
    messageIds,
  });
  const card = {
    id: "a1",
    roundId: "r1",
    callId: "c1",
    participationId: "p1",
    proposedBy: "Bia",
    request: { kind: "run_routine", routineId: "x" },
    target: "Daily",
    state: "proposed",
    detail: null,
    resultRef: null,
    createdAt: STAMP,
    expiresAt: STAMP,
    decidedAt: null,
    resolvedAt: null,
  };
  const round = {
    id: "r1",
    seq: 1,
    question: "Plan?",
    questionUtteranceId: null,
    startKey: "k",
    generation: 2,
    eligibleParticipationIds: ["p1", "p2"],
    mentionOnly: false,
    questionVersion: 1,
    maxUtterances: 4,
    state: "completed",
    callId: null,
    failedCallId: null,
    usage: { utterances: 1, inputTokens: 5, outputTokens: 1, costUsd: null, unreportedCalls: 0 },
    stopReason: "all-passed",
    createdAt: STAMP,
    endedAt: STAMP,
  };
  const utterance = {
    id: "c1",
    seq: 1,
    author: { kind: "participant", participationId: "p1", name: "Bia" },
    text: "Plan A.",
    quoteUtteranceId: null,
    roundId: "r1",
    generation: 2,
    excerptIds: ["e2"],
    toolsUsed: [],
    state: "published",
    callId: "c1",
    mentions: [],
    nextParticipationId: null,
    error: null,
    createdAt: STAMP,
  };
  const selection = { exchanges: 1, includeQuestion: true };
  return {
    version: 1,
    groups: [
      {
        ...group(),
        nextSeq: 2,
        revision: 7,
        generation: 2,
        participations: [
          participation("p1", "agent-conversation", "bia", { excerptId: "e2" }),
          participation("p2", "agent", "caio"),
          participation("p3", "agent-conversation", "caio", { excerptId: "e3", removedAt: STAMP }),
        ],
        excerpts: [
          {
            id: "e2",
            participationId: "p1",
            version: 2,
            prev: "e1",
            source: source("bia", ["m1", "m2"]),
            selection,
            availableExchanges: 3,
            entries: [
              {
                messageId: "m1",
                turnId: "t9",
                author: "question",
                text: "Plan?",
                createdAt: STAMP,
              },
              { messageId: "m2", turnId: "t9", author: "reply", text: "A.", createdAt: STAMP },
            ],
            text: "Question: Plan?\n\nBia: A.",
            createdAt: STAMP,
          },
          {
            id: "e3",
            participationId: "p3",
            version: 1,
            prev: null,
            source: source("caio", []),
            selection,
            availableExchanges: 0,
            entries: [],
            text: "",
            createdAt: STAMP,
          },
        ],
        utterances: [utterance],
        rounds: [round],
        actions: [card],
      },
    ],
  };
}

describe("GroupStore from version 1", () => {
  const path = () => join(root, "groups.json");
  const backupPath = () => join(root, GROUPS_V1_BACKUP_FILE);

  it("converts every group without losing anything, and keeps a private copy of the file", async () => {
    const old = versionOne();
    const raw = `${JSON.stringify(old, null, 2)}\n`;
    await writeFile(path(), raw);
    const store = new GroupStore(root);
    await store.load();
    expect(store.blocked).toBeNull();
    expect(store.quarantinedPath).toBeNull();
    const [before] = old.groups;
    const [after] = store.state.groups;
    const { participations, excerpts, ...rest } = after as Group;
    const { participations: oldParticipations, excerpts: oldExcerpts, ...oldRest } = before ?? {};
    expect(rest).toEqual(oldRest);
    expect(
      participations.map((item) => [item.origin, item.inviteKey, item.identity.label]),
    ).toEqual([
      [{ kind: "conversation", id: "bia" }, "g1:conversation:bia", "Bia · conversation"],
      [{ kind: "agent", id: "caio" }, "g1:agent:caio", "Caio"],
      [{ kind: "conversation", id: "caio" }, "g1:conversation:caio", "Caio · conversation"],
    ]);
    participations.forEach((item, index) => {
      expect(item).not.toHaveProperty("kind");
      expect(item.identity).toMatchObject(oldParticipations?.[index]?.identity ?? {});
      expect(item).toMatchObject({
        id: oldParticipations?.[index]?.id,
        excerptId: oldParticipations?.[index]?.excerptId,
        removedAt: oldParticipations?.[index]?.removedAt,
      });
    });
    expect(excerpts[0]).toEqual({
      ...oldExcerpts?.[0],
      source: {
        origin: { kind: "conversation", id: "bia" },
        threadId: "thread-bia",
        cutoffTurnId: "t9",
      },
      fingerprint: "t9",
      originState: "completed",
      entries: [
        { id: "m1", turnId: "t9", author: "question", text: "Plan?", createdAt: STAMP },
        { id: "m2", turnId: "t9", author: "reply", text: "A.", createdAt: STAMP },
      ],
    });
    expect(excerpts[1]).toMatchObject({
      source: { cutoffTurnId: null },
      fingerprint: null,
      entries: [],
    });
    expect(await readFile(backupPath(), "utf8")).toBe(raw);
    expect((await stat(backupPath())).mode & 0o777).toBe(0o600);
    // Saved as version 2: the next start reads it as it is.
    const reread = new GroupStore(root);
    await reread.load();
    expect(reread.state).toEqual(store.state);
    expect(JSON.parse(await readFile(path(), "utf8")).version).toBe(2);
  });

  it("keeps an earlier different copy and adds a dated one; the same copy is not repeated", async () => {
    const raw = JSON.stringify(versionOne());
    await writeFile(backupPath(), raw);
    await writeFile(path(), raw);
    await new GroupStore(root).load();
    const copies = async () =>
      (await readdir(root)).filter((name) => name.startsWith("groups.v1.bak"));
    expect(await copies()).toEqual([GROUPS_V1_BACKUP_FILE]);

    await writeFile(backupPath(), "an older copy");
    await writeFile(path(), raw);
    await new GroupStore(root).load();
    expect(await readFile(backupPath(), "utf8")).toBe("an older copy");
    const dated = (await copies()).filter((name) => name !== GROUPS_V1_BACKUP_FILE);
    expect(dated).toHaveLength(1);
    expect(await readFile(join(root, dated[0] as string), "utf8")).toBe(raw);
  });

  it.each([
    ["the copy", (target: string) => target.includes("groups.v1.bak")],
    ["the converted file", (target: string) => target.endsWith(".tmp")],
  ])(
    "blocks and leaves the version 1 file as it was when %s can't be written",
    async (_, fails) => {
      const raw = JSON.stringify(versionOne());
      await writeFile(path(), raw);
      const store = new GroupStore(root, {
        writeFile: (async (target: string, ...rest: [string, object]) => {
          if (fails(target))
            throw Object.assign(new Error("ENOSPC: disk full"), { code: "ENOSPC" });
          await writeFile(target, ...rest);
        }) as typeof writeFile,
      });
      await expect(store.load()).rejects.toThrow("ENOSPC");
      expect(store.blocked?.message).toContain("ENOSPC");
      expect(store.quarantinedPath).toBeNull();
      expect(store.state.groups).toEqual([]);
      await expect(store.update(() => undefined)).rejects.toThrow("ENOSPC");
      expect(await readFile(path(), "utf8")).toBe(raw);
    },
  );

  it("drops only the excerpts it can't read, as version 1 tolerated them", async () => {
    const old = versionOne();
    const first = old.groups[0] as { excerpts: unknown[] };
    first.excerpts = [{ id: "e2", entries: [] }, null, first.excerpts[1]];
    await writeFile(path(), JSON.stringify(old));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const store = new GroupStore(root);
    await store.load();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("2 saved excerpt(s)"));
    warn.mockRestore();
    const [after] = store.state.groups;
    expect(after?.excerpts.map((item) => item.id)).toEqual(["e3"]);
    expect(after?.participations.map((item) => item.excerptId)).toEqual([null, null, "e3"]);
    expect(after?.utterances).toHaveLength(1);
  });

  it("tells same-name agents apart", async () => {
    const old = versionOne();
    const [, second, third] = old.groups[0]?.participations ?? [];
    if (second) second.identity.name = "Bia";
    if (third) third.identity.name = "Bia";
    await writeFile(path(), JSON.stringify(old));
    const store = new GroupStore(root);
    await store.load();
    expect(store.state.groups[0]?.participations.map((item) => item.identity.label)).toEqual([
      "Bia · conversation",
      "Bia",
      "Bia · conversation (2)",
    ]);
  });

  it("deletes its copies, dated ones too, when the person deletes a group", async () => {
    await writeFile(path(), JSON.stringify(versionOne()));
    await writeFile(backupPath(), "an earlier copy");
    const store = new GroupStore(root);
    await store.load();
    const copies = async () =>
      (await readdir(root)).filter((name) => name.startsWith("groups.v1.bak"));
    expect(await copies()).toHaveLength(2);
    const unused = {} as ConstructorParameters<typeof GroupService>[1];
    await new GroupService(store, unused).remove("g1");
    expect(await copies()).toEqual([]);
    expect(await readdir(root)).toEqual(["groups.json"]);
  });

  it("blocks, never quarantines, a version 1 file it can't convert", async () => {
    const old = versionOne();
    // Version 1 accepted any identity; this one has no name to carry over.
    (old.groups[0]?.participations[0] as { identity: unknown }).identity = {};
    const raw = JSON.stringify(old);
    await writeFile(path(), raw);
    const store = new GroupStore(root);
    await expect(store.load()).rejects.toThrow();
    expect(store.blocked).not.toBeNull();
    expect(store.quarantinedPath).toBeNull();
    expect(await readFile(path(), "utf8")).toBe(raw);
  });
});
