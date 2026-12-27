// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAgentProviderId } from "../../shared/providers";
import { isRecord } from "../protocol";
import {
  MEMORY_WORK_FILE,
  type MemoryWorkSettlement,
  MemoryWorkStore,
  type MemoryWorkView,
  notesSince,
} from "./work-store";

const ZONE = "America/Sao_Paulo";
/** 2026-12-24 23:30 in ZONE, already the 25th in UTC. */
const EVENING = Date.UTC(2026, 11, 25, 2, 30);
const HOUR = 3_600_000;

let root: string;
let now: number;
let store: MemoryWorkStore;

/** The account is mostly tested with notes, which these stores propose until somebody says not to. */
const open = () => new MemoryWorkStore(root, { now: () => now, timeZone: ZONE, notes: true });
/** As the app opens it. */
const openDefault = () => new MemoryWorkStore(root, { now: () => now, timeZone: ZONE });
const path = () => join(root, MEMORY_WORK_FILE);
const onDisk = async () => JSON.parse(await readFile(path(), "utf8"));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-work-store-"));
  now = EVENING;
  store = open();
});
afterEach(() => rm(root, { recursive: true, force: true }));

const request = (
  estimate: number,
  fields: { botId?: string; provider?: "codex" | "claude" } = {},
) => ({ botId: "chief", provider: "codex", model: "gpt-5.6-luna", estimate, ...fields }) as const;
const cost = (inputTokens: number, fields: Partial<MemoryWorkSettlement> = {}) => ({
  outcome: "done" as const,
  inputTokens,
  outputTokens: 0,
  estimated: false,
  accepted: 1,
  discarded: 2,
  ...fields,
});

async function begun(estimate: number, fields = {}, on = store): Promise<string> {
  const reserved = await on.reserve(request(estimate, fields));
  if (!reserved.ok) throw new Error(reserved.reason);
  return reserved.id;
}
async function usable(on = store): Promise<Extract<MemoryWorkView, { usable: true }>> {
  const view = await on.read();
  if (!view.usable) throw new Error("unusable");
  return view;
}
/** What a crash leaves: the file as it is, opened by a process that knows of no run. */
async function afterCrash(): Promise<void> {
  const text = await readFile(path(), "utf8");
  const other = await mkdtemp(join(tmpdir(), "openbot-work-store-"));
  await writeFile(join(other, MEMORY_WORK_FILE), text);
  await rm(root, { recursive: true, force: true });
  root = other;
  store = open();
}

describe("the day's account", () => {
  it("starts on, without notes, with 100,000 tokens a day, and writes no file until something changes", async () => {
    expect(await openDefault().read()).toEqual({
      usable: true,
      settings: { enabled: true, notes: false, dailyLimitTokens: 100_000 },
      day: "2026-12-24",
      runs: [],
      waiting: [],
      usedTokens: 0,
      estimated: false,
      limitReached: false,
    });
    expect(await readdir(root)).toEqual([]);
  });

  it("writes a run as spent before its call and what it cost after it", async () => {
    const id = await begun(9_000.2);
    expect(await onDisk()).toEqual({
      version: 1,
      settings: { enabled: true, dailyLimitTokens: 100_000 },
      day: "2026-12-24",
      runs: [
        {
          id,
          botId: "chief",
          provider: "codex",
          model: "gpt-5.6-luna",
          startedAt: EVENING,
          endedAt: null,
          inputTokens: 9_001,
          outputTokens: 0,
          estimated: true,
          accepted: 0,
          discarded: 0,
          outcome: "running",
        },
      ],
      waiting: [],
    });
    now += 5_000;
    expect(await store.settle(id, cost(1_000, { outputTokens: 50 }))).toBe(true);
    expect((await onDisk()).runs[0]).toMatchObject({
      endedAt: EVENING + 5_000,
      inputTokens: 1_000,
      outputTokens: 50,
      estimated: false,
      accepted: 1,
      discarded: 2,
      outcome: "done",
    });
    expect(await usable()).toMatchObject({ usedTokens: 1_050, estimated: false });
    expect(await readdir(root)).toEqual([MEMORY_WORK_FILE]);
  });

  it("writes no cost that would make the file unusable, and keeps what was set aside", async () => {
    for (const wrong of [
      { inputTokens: 1e17 },
      { outputTokens: Number.NaN },
      { inputTokens: -1 },
      { accepted: 0.5 },
    ]) {
      const id = await begun(100);
      expect(await store.settle(id, cost(1_000, wrong))).toBe(false);
      expect((await usable()).runs.at(-1)).toMatchObject({
        outcome: "stopped",
        inputTokens: 100,
        estimated: true,
      });
    }
    expect(await usable(open())).toMatchObject({ usedTokens: 400 });
  });

  it("keeps what was set aside for a run that a crash cut", async () => {
    await begun(9_000);
    await afterCrash();
    const view = await usable();
    expect(view).toMatchObject({ usedTokens: 9_000, estimated: true });
    expect(view.runs[0]).toMatchObject({ outcome: "stopped", endedAt: null, inputTokens: 9_000 });
    // It is not under way any more: another one can start.
    await begun(1_000);
  });

  it("makes no run that does not fit, and says so until one fits or the limit changes", async () => {
    await store.settle(await begun(1), cost(60_000, { outputTokens: 30_000 }));
    // Exactly what is left fits, on a provider whose last run says nothing.
    expect(await store.reserve(request(10_001, { provider: "claude" }))).toEqual({
      ok: false,
      reason: "limit",
    });
    expect(await usable()).toMatchObject({ limitReached: true, usedTokens: 90_000 });
    const id = await begun(10_000, { provider: "claude" });
    expect(await usable()).toMatchObject({ limitReached: false, usedTokens: 100_000 });
    await store.settle(id, cost(10_000));
    expect((await store.reserve(request(1, { provider: "claude" }))).ok).toBe(false);
    expect(await store.updateSettings({ dailyLimitTokens: 200_000 })).toMatchObject({
      limitReached: false,
    });
    await begun(1, { provider: "claude" });
  });

  it("asks for what the last run on that provider cost, when that is more", async () => {
    await store.settle(await begun(2_000), cost(45_000));
    await store.settle(await begun(2_000, { provider: "claude" }), cost(20_000));
    expect((await usable()).usedTokens).toBe(65_000);
    expect(await store.reserve(request(2_000))).toEqual({ ok: false, reason: "limit" });
    const id = await begun(2_000, { provider: "claude" });
    expect((await usable()).runs.find((run) => run.id === id)?.inputTokens).toBe(20_000);
  });

  it("asks for that also after a run that sent nothing", async () => {
    await store.updateSettings({ dailyLimitTokens: 50_000 });
    await store.settle(await begun(2_000), cost(20_000));
    await store.settle(await begun(2_000), cost(0, { outcome: "stopped" }));
    await store.settle(await begun(2_000, { provider: "claude" }), cost(26_000));
    expect(await store.reserve(request(2_000))).toEqual({ ok: false, reason: "limit" });
    expect((await usable()).usedTokens).toBe(46_000);
  });

  it("begins the next day with the local date, and not when the clock goes back", async () => {
    await store.settle(await begun(1), cost(100_000));
    now += HOUR / 4;
    expect((await store.reserve(request(1))).ok).toBe(false);
    now = EVENING - 48 * HOUR;
    expect(await usable()).toMatchObject({ day: "2026-12-24", usedTokens: 100_000 });
    expect((await store.reserve(request(1))).ok).toBe(false);
    now = EVENING + HOUR / 2;
    expect(await usable()).toMatchObject({ day: "2026-12-25", runs: [], usedTokens: 0 });
    await begun(1);
    expect(await onDisk()).toMatchObject({ day: "2026-12-25", runs: [{ inputTokens: 1 }] });
  });

  it("takes a run under way at midnight into the new day, but not one a crash cut", async () => {
    const id = await begun(4_000);
    now += HOUR;
    expect(await usable()).toMatchObject({ day: "2026-12-25", usedTokens: 4_000 });
    expect(await store.settle(id, cost(3_000))).toBe(true);
    expect(await usable()).toMatchObject({ day: "2026-12-25", usedTokens: 3_000 });
    await begun(5_000);
    await afterCrash();
    now += 24 * HOUR;
    expect(await usable()).toMatchObject({ day: "2026-12-26", usedTokens: 0 });
  });
});

describe("runs for labels", () => {
  const labels = (estimate: number, fields: { botId?: string; provider?: "claude" } = {}) => ({
    ...request(estimate, fields),
    work: "labels" as const,
    share: 0.4,
  });
  const labelled = async (estimate: number, inputTokens: number) => {
    const reserved = await store.reserve(labels(estimate));
    if (!reserved.ok) throw new Error(reserved.reason);
    await store.settle(reserved.id, cost(inputTokens));
  };

  it("are in the day's one sum, and say what they were", async () => {
    await store.settle(await begun(1), cost(5_000));
    await labelled(1, 7_000);
    const view = await usable();
    expect(view.usedTokens).toBe(12_000);
    expect(view.runs.map(({ work }) => work)).toEqual([undefined, "labels"]);
    expect(Object.keys((await onDisk()).runs[0])).not.toContain("work");
    expect((await onDisk()).runs[1]).toMatchObject({ work: "labels", outcome: "done" });
  });

  it("stop at their share, which is not the day's limit, and notes go on", async () => {
    await labelled(1, 30_000);
    // What the last one cost is needed again: 10,000 are left of 40,000.
    const share = { ok: false, reason: "share" };
    expect(await store.reserve(labels(1))).toEqual(share);
    expect(await store.reserve(labels(10_001, { provider: "claude" }))).toEqual({
      ok: false,
      reason: "share",
    });
    expect((await usable()).limitReached).toBe(false);
    // Exactly what is left of it fits.
    const last = await store.reserve(labels(10_000, { provider: "claude" }));
    if (!last.ok) throw new Error(last.reason);
    await store.settle(last.id, cost(10_000));
    await store.settle(await begun(60_000, { provider: "claude" }), cost(50_000));
    expect(await usable()).toMatchObject({ limitReached: false, usedTokens: 90_000 });
    expect(await store.reserve(labels(1, { provider: "claude" }))).toEqual(share);
    expect((await usable()).limitReached).toBe(false);
  });

  it("do not end the day when what is left of it is too little for them: notes that fit go on", async () => {
    await store.settle(await begun(1), cost(95_000));
    // Well within their share, and one token more than the day has left.
    expect(await store.reserve(labels(5_001, { provider: "claude" }))).toEqual({
      ok: false,
      reason: "share",
    });
    expect((await usable()).limitReached).toBe(false);
    await store.settle(await begun(5_000, { provider: "claude" }), cost(1_000));
    expect(await usable()).toMatchObject({ limitReached: false, usedTokens: 96_000 });
    // Only notes that do not fit end it.
    expect(await store.reserve(request(4_001, { provider: "claude" }))).toEqual({
      ok: false,
      reason: "limit",
    });
    expect((await usable()).limitReached).toBe(true);
  });

  it("set aside what the last one of their own cost, or else the last of any", async () => {
    const setAside = async (run: Parameters<MemoryWorkStore["reserve"]>[0]) => {
      const reserved = await store.reserve(run);
      if (!reserved.ok) throw new Error(reserved.reason);
      const tokens = (await usable()).runs.at(-1)?.inputTokens;
      await store.settle(reserved.id, cost(0));
      return tokens;
    };
    await store.settle(await begun(1), cost(9_000));
    expect(await setAside(labels(1))).toBe(9_000);
    await labelled(1, 3_000);
    expect(await setAside(labels(1))).toBe(3_000);
    expect(await setAside(request(1))).toBe(9_000);
  });

  it("say nothing of what notes cost, which go by their own when no notes ran today", async () => {
    await store.updateSettings({ dailyLimitTokens: 50_000 });
    await store.settle(await begun(1, { provider: "claude" }), cost(35_500));
    await labelled(1, 8_000);
    // 6,500 are left: less than those labels cost, and more than these notes need.
    const id = await begun(1_000);
    expect(await usable()).toMatchObject({ limitReached: false, usedTokens: 44_500 });
    expect((await usable()).runs.find((run) => run.id === id)?.inputTokens).toBe(1_000);
    await store.settle(id, cost(1_200));
    // Labels still go by the last labels, and notes by the last notes.
    expect(await store.reserve(labels(1))).toEqual({ ok: false, reason: "share" });
    const next = await begun(1);
    expect((await usable()).runs.find((run) => run.id === next)?.inputTokens).toBe(1_200);
  });

  it("are refused as any other when switched off or while another runs", async () => {
    await begun(1);
    expect(await store.reserve(labels(90_000))).toEqual({ ok: false, reason: "busy" });
    await store.updateSettings({ enabled: false });
    expect(await store.reserve(labels(90_000))).toEqual({ ok: false, reason: "off" });
  });

  it("leave a file that the version before them reads", async () => {
    await labelled(1, 3_000);
    await store.setWaiting("chief", true);
    const state = await onDisk();
    expect(state.version).toBe(1);
    expect(state.runs[0].work).toBe("labels");
    expect(isStoredStateBefore(state)).toBe(true);
    expect(isStoredStateBefore({ ...state, runs: [{ work: "labels" }] })).toBe(false);
  });
});

describe("switch, waiting and deleted agents", () => {
  it("runs nothing when switched off, and takes only the limits offered", async () => {
    await store.updateSettings({ enabled: false });
    expect(await store.reserve(request(1))).toEqual({ ok: false, reason: "off" });
    const before = await readFile(path(), "utf8");
    for (const change of [
      { dailyLimitTokens: 1e9 },
      { dailyLimitTokens: "50000" },
      { enabled: 1 },
      { notes: "false" },
      { notes: null },
      { enabled: true, notes: 1 },
    ]) {
      await expect(store.updateSettings(change as never)).rejects.toThrow(TypeError);
    }
    expect(await readFile(path(), "utf8")).toBe(before);
    expect(await store.updateSettings({ enabled: true, dailyLimitTokens: 50_000 })).toMatchObject({
      settings: { enabled: true, dailyLimitTokens: 50_000 },
    });
  });

  it("keeps who is waiting, and the cost of a deleted agent without its id", async () => {
    await store.setWaiting("chief", true);
    await store.setWaiting("chief", true);
    await store.setWaiting("scout", true);
    await store.setWaiting("gone", false);
    expect((await usable(open())).waiting).toEqual(["chief", "scout"]);
    const id = await begun(500);
    await store.forget("chief");
    // Its run ends after it was deleted.
    await store.settle(id, cost(700, { outcome: "stopped" }));
    expect(await usable()).toMatchObject({
      waiting: ["scout"],
      runs: [{ botId: null, inputTokens: 700 }],
      usedTokens: 700,
    });
    expect(await readFile(path(), "utf8")).not.toContain("chief");
  });
});

describe("the order of who waits", () => {
  it("changes only for one that was served and has more", async () => {
    for (const botId of ["chief", "scout", "third"]) await store.setWaiting(botId, true);
    await store.setWaiting("chief", true);
    expect((await usable()).waiting).toEqual(["chief", "scout", "third"]);
    await store.setWaiting("chief", true, { last: true });
    expect((await usable(open())).waiting).toEqual(["scout", "third", "chief"]);
    await store.setWaiting("scout", false, { last: true });
    expect((await usable()).waiting).toEqual(["third", "chief"]);
  });
});

describe("when upkeep was last switched on", () => {
  it("is written with the switch, on both clocks, and only by turning it on", async () => {
    now += 0.5;
    await store.setWaiting("chief", true);
    await store.updateSettings({ enabled: true, dailyLimitTokens: 50_000 }, ["chief"]);
    await store.updateSettings({ enabled: false });
    expect(await onDisk()).not.toHaveProperty("switchedOn");
    expect(await usable()).not.toHaveProperty("switchedOn");
    const from = Date.now();
    const { switchedOn } = (await store.updateSettings({ enabled: true }, ["chief"])) as {
      switchedOn?: { at: number; systemAt: number };
    };
    expect(switchedOn?.at).toBe(EVENING);
    expect(switchedOn?.systemAt).toBeGreaterThanOrEqual(from);
    expect(switchedOn?.systemAt).toBeLessThanOrEqual(Date.now());
    expect(await onDisk()).toMatchObject({ switchedOn, starting: ["chief"] });
    // It stays with everything that comes later, until the next time.
    now += HOUR;
    await store.setStarted("chief");
    await store.updateSettings({ enabled: true });
    await store.updateSettings({ enabled: false });
    expect(await usable(open())).toMatchObject({ switchedOn });
    await store.updateSettings({ enabled: true });
    expect(await usable()).toMatchObject({ switchedOn: { at: EVENING + HOUR } });
  });

  it("is when it was asked, not when its turn to be written came", async () => {
    await store.updateSettings({ enabled: false });
    const written = store.updateSettings({ enabled: true });
    now += HOUR;
    expect(await written).toMatchObject({ switchedOn: { at: EVENING } });
  });

  it("is part of what makes a file unusable", async () => {
    await store.updateSettings({ enabled: false });
    await writeFile(path(), JSON.stringify({ ...(await onDisk()), switchedOn: { at: 5 } }));
    expect(await store.read()).toEqual({ usable: false });
  });
});

describe("notes, a setting of their own", () => {
  const HOUR_LATER = EVENING + HOUR;
  const labels = { ...request(1), work: "labels" } as const;
  /** The file of a profile in use, with these settings and nothing else of the switches. */
  const profile = async (settings: object, more: object = {}) => {
    await writeFile(
      path(),
      JSON.stringify({ version: 1, settings, day: "2026-12-24", runs: [], waiting: [], ...more }),
    );
    store = openDefault();
  };
  const OLD = { at: 1, systemAt: 1 };
  const reasonFor = async (run: Parameters<MemoryWorkStore["reserve"]>[0]) => {
    const reserved = await store.reserve(run);
    if (!reserved.ok) return reserved.reason;
    await store.settle(reserved.id, cost(0));
    return "ok";
  };

  it("are off in a profile that never heard of them, whose labels go on", async () => {
    await profile({ enabled: true, dailyLimitTokens: 100_000 });
    expect((await usable()).settings).toEqual({
      enabled: true,
      notes: false,
      dailyLimitTokens: 100_000,
    });
    expect([await reasonFor(request(1)), await reasonFor(labels)]).toEqual(["notes_off", "ok"]);
    // Using it writes no choice that nobody made.
    expect((await onDisk()).settings).toEqual({ enabled: true, dailyLimitTokens: 100_000 });
    expect(await onDisk()).not.toHaveProperty("notesOn");
  });

  it.each([{}, { notes: true }])("run nothing at all where upkeep is off (%j)", async (chosen) => {
    await profile({ enabled: false, dailyLimitTokens: 100_000, ...chosen });
    expect([await reasonFor(request(1)), await reasonFor(labels)]).toEqual(["off", "off"]);
  });

  it("switched on with upkeep on, mark their own time and leave the rest", async () => {
    await profile({ enabled: true, dailyLimitTokens: 100_000 }, { switchedOn: OLD });
    await store.setWaiting("chief", true);
    now = HOUR_LATER;
    const view = await store.updateSettings({ notes: true }, ["chief", "scout"]);
    expect(view).toMatchObject({
      settings: { enabled: true, notes: true },
      switchedOn: OLD,
      notesOn: { at: HOUR_LATER },
      waiting: ["chief"],
      starting: ["chief", "scout"],
    });
    expect(await onDisk()).toMatchObject({
      settings: { notes: true },
      notesOn: { at: HOUR_LATER },
    });
    expect([await reasonFor(request(1)), await reasonFor(labels)]).toEqual(["ok", "ok"]);
    // On already: nothing begins.
    now += HOUR;
    await store.setStarted("chief");
    await store.setStarted("scout");
    await store.updateSettings({ notes: true, enabled: true }, ["chief"]);
    expect(await usable()).toMatchObject({ notesOn: { at: HOUR_LATER }, waiting: ["chief"] });
    expect(await usable()).not.toHaveProperty("starting");
  });

  it("begin again with upkeep when they were on, and what waited is dropped", async () => {
    await profile(
      { enabled: false, notes: true, dailyLimitTokens: 100_000 },
      { switchedOn: OLD, notesOn: OLD, waiting: ["chief"] },
    );
    const view = await store.updateSettings({ enabled: true }, ["chief"]);
    expect(view).toMatchObject({
      switchedOn: { at: EVENING },
      notesOn: { at: EVENING },
      waiting: [],
      starting: ["chief"],
    });
  });

  it("do not begin with upkeep when they are off", async () => {
    await profile(
      { enabled: false, notes: false, dailyLimitTokens: 100_000 },
      { switchedOn: OLD, notesOn: OLD, waiting: ["chief"] },
    );
    const view = await store.updateSettings({ enabled: true }, ["chief"]);
    expect(view).toMatchObject({ switchedOn: { at: EVENING }, notesOn: OLD, waiting: [] });
  });

  it("chosen while upkeep is off, begin only once it is on", async () => {
    await profile({ enabled: false, dailyLimitTokens: 100_000 });
    await store.updateSettings({ notes: true }, ["chief"]);
    expect(await onDisk()).not.toHaveProperty("notesOn");
    expect(await onDisk()).not.toHaveProperty("starting");
    now = HOUR_LATER;
    expect(await store.updateSettings({ enabled: true })).toMatchObject({
      notesOn: { at: HOUR_LATER },
    });
  });

  it("mark no time when anything is switched off", async () => {
    const marks = { switchedOn: OLD, notesOn: OLD, waiting: ["chief"] };
    for (const change of [{ notes: false }, { enabled: false }, { enabled: false, notes: false }]) {
      await profile({ enabled: true, notes: true, dailyLimitTokens: 100_000 }, marks);
      await store.updateSettings(change, ["chief"]);
      expect(await onDisk()).toMatchObject(marks);
      expect(await onDisk()).not.toHaveProperty("starting");
    }
  });

  it("go by the later of the two times, which an older build can have moved alone", () => {
    const [early, late] = [
      { at: 5, systemAt: 7 },
      { at: 9, systemAt: 11 },
    ];
    expect(notesSince({})).toBeNull();
    expect(notesSince({ switchedOn: late })).toEqual(late);
    expect(notesSince({ notesOn: early })).toEqual(early);
    expect(notesSince({ switchedOn: early, notesOn: late })).toEqual(late);
    expect(notesSince({ switchedOn: late, notesOn: early })).toEqual(late);
  });

  it("that did not fit today are not shown as the limit once they are off, nor by labels that fit", async () => {
    await profile({ enabled: true, notes: true, dailyLimitTokens: 50_000 });
    expect(await reasonFor(request(50_001))).toBe("limit");
    expect(await reasonFor(labels)).toBe("ok");
    expect((await usable()).limitReached).toBe(true);
    await store.updateSettings({ notes: false });
    expect((await usable()).limitReached).toBe(false);
    await store.updateSettings({ notes: true });
    expect((await usable()).limitReached).toBe(true);
  });

  it("leave a file that the version before them reads, and keep what they do not know", async () => {
    await profile({ enabled: true, dailyLimitTokens: 100_000, tone: "dry" }, { later: { a: [1] } });
    await store.updateSettings({ notes: true }, ["chief"]);
    const state = await onDisk();
    expect(isStoredStateBefore(state)).toBe(true);
    expect(state).toMatchObject({ version: 1, settings: { tone: "dry" }, later: { a: [1] } });
  });

  it.each([
    { settings: { enabled: true, notes: "yes", dailyLimitTokens: 100_000 } },
    { settings: { enabled: true, notes: null, dailyLimitTokens: 100_000 } },
    { notesOn: { at: 5 } },
    { notesOn: null },
  ])("make a file unusable when they are of another type (%j)", async (more) => {
    await profile({ enabled: true, dailyLimitTokens: 100_000 }, more);
    const before = await readFile(path(), "utf8");
    expect((await store.read()).usable).toBe(false);
    expect(await reasonFor(labels)).toBe("unusable");
    expect(await readFile(path(), "utf8")).toBe(before);
  });
});

describe("who still has to start after upkeep was switched on", () => {
  it("is written with the switch, and only by turning it on", async () => {
    await store.setWaiting("chief", true);
    await store.updateSettings({ enabled: true }, ["chief"]);
    expect(await onDisk()).toMatchObject({ waiting: ["chief"] });
    expect(await onDisk()).not.toHaveProperty("starting");
    await store.updateSettings({ enabled: false }, ["chief"]);
    expect(await onDisk()).not.toHaveProperty("starting");
    expect(await usable()).toMatchObject({ waiting: ["chief"] });

    // What waited was said before or while it was off.
    expect(await store.updateSettings({ enabled: true }, ["chief", "scout"])).toMatchObject({
      settings: { enabled: true },
      waiting: [],
      starting: ["chief", "scout"],
    });
    await store.setStarted("scout");
    store = open();
    expect(await usable()).toMatchObject({ starting: ["chief"] });
  });

  it("stays until each one started or was deleted, also over another switch", async () => {
    await store.updateSettings({ enabled: false });
    await store.updateSettings({ enabled: true }, ["chief", "scout"]);
    await store.updateSettings({ enabled: false });
    await store.updateSettings({ enabled: true }, ["chief", "third"]);
    expect((await usable()).starting?.toSorted()).toEqual(["chief", "scout", "third"]);
    await store.forget("scout");
    await store.setStarted("third");
    await store.setStarted("chief");
    expect(await usable()).not.toHaveProperty("starting");
    expect(await onDisk()).not.toHaveProperty("starting");
  });

  it("is part of what makes a file unusable", async () => {
    await store.updateSettings({ enabled: false });
    await writeFile(path(), JSON.stringify({ ...(await onDisk()), starting: [5] }));
    expect(await store.read()).toEqual({ usable: false });
  });
});

describe("a file whose last write failed", () => {
  it("is usable again with the first write that works, a change by the person among them", async () => {
    const folder = join(root, "later");
    await symlink(join(root, "missing", "deep"), folder);
    const late = new MemoryWorkStore(join(folder, "data"), { now: () => now, timeZone: ZONE });
    await expect(late.updateSettings({ enabled: false })).rejects.toThrow();
    expect(await late.read()).toMatchObject({ usable: false, settings: { enabled: true } });
    await mkdir(join(root, "missing", "deep"), { recursive: true });
    expect(await late.updateSettings({ enabled: false })).toMatchObject({
      usable: true,
      settings: { enabled: false },
    });
  });
});

describe("two stores on one file", () => {
  it("share one account and never run together", async () => {
    const other = open();
    const both = await Promise.all([
      store.reserve(request(1_000)),
      other.reserve(request(1_000, { botId: "scout" })),
    ]);
    expect(both.map((reserved) => (reserved.ok ? "ok" : reserved.reason))).toEqual(["ok", "busy"]);
    const [first] = both;
    if (!first.ok) throw new Error("not reserved");
    // The other one does not take the run for one that a crash cut.
    expect((await usable(other)).runs).toMatchObject([{ outcome: "running" }]);
    await Promise.all([
      other.updateSettings({ dailyLimitTokens: 50_000 }),
      store.settle(first.id, cost(800)),
      other.setWaiting("scout", true),
    ]);
    expect(await usable()).toMatchObject({
      settings: { dailyLimitTokens: 50_000 },
      usedTokens: 800,
      waiting: ["scout"],
    });
  });
});

describe("a file that cannot be used", () => {
  const good = {
    version: 1,
    settings: { enabled: true, dailyLimitTokens: 100_000 },
    day: "2026-12-24",
    runs: [],
    waiting: [],
  };
  it.each([
    ["not JSON", "{"],
    ["empty", ""],
    ["newer", JSON.stringify({ ...good, version: 2 })],
    ["without settings", JSON.stringify({ ...good, settings: undefined })],
    ["with a negative cost", JSON.stringify({ ...good, runs: [{ inputTokens: -5 }] })],
    ["with a day that is none", JSON.stringify({ ...good, day: "tomorrow" })],
  ])("runs nothing and leaves it as it is: %s", async (_, text) => {
    await writeFile(path(), text);
    expect(await store.read()).toEqual({ usable: false });
    expect(await store.reserve(request(1))).toEqual({ ok: false, reason: "unusable" });
    expect(await store.setWaiting("chief", true)).toBe(false);
    expect(await store.forget("chief")).toBe(false);
    const failure = await store.updateSettings({ enabled: false }).catch((error) => error);
    expect(String(failure)).toBe("MemoryWorkUnusableError: The memory upkeep file cannot be used.");
    expect(await readFile(path(), "utf8")).toBe(text);
  });

  it("runs nothing when it cannot be written, and keeps the reservation of a run then under way", async () => {
    // A file where the folder should be: neither read nor written.
    await writeFile(join(root, "blocked"), "");
    const blocked = new MemoryWorkStore(join(root, "blocked"), { now: () => now, timeZone: ZONE });
    expect(await blocked.reserve(request(1))).toEqual({ ok: false, reason: "unusable" });

    // A link to nothing: there is no file to read, and none can be made.
    await symlink(join(root, "nowhere", "deep"), join(root, "dangling"));
    const unwritable = new MemoryWorkStore(join(root, "dangling", "data"), {
      now: () => now,
      timeZone: ZONE,
      notes: true,
    });
    expect(await unwritable.read()).toMatchObject({ usable: true });
    expect(await unwritable.reserve(request(1))).toEqual({ ok: false, reason: "unusable" });
    // Nothing can run now, and the person is told so, with what she had set.
    const settings = { enabled: true, notes: true, dailyLimitTokens: 100_000 };
    expect(await unwritable.read()).toEqual({ usable: false, settings });
    expect(await unwritable.retried()).toEqual({ usable: false, settings });
    await mkdir(join(root, "nowhere", "deep"), { recursive: true });
    expect(await unwritable.read()).toMatchObject({ usable: false });
    expect(await unwritable.retried()).toMatchObject({ usable: true, runs: [], settings });

    const id = await begun(3_000);
    const text = await readFile(path(), "utf8");
    await rm(path());
    await mkdir(path());
    expect(await store.settle(id, cost(1))).toBe(false);
    await rm(path(), { recursive: true });
    await writeFile(path(), text);
    expect(await usable()).toMatchObject({ usedTokens: 3_000, runs: [{ outcome: "stopped" }] });
  });
});

// --- The checks of the file as they were at 86a2c9f58, before a run said what it was for -------------

const RUN_OUTCOMES = ["running", "done", "nothing", "failed", "stopped"] as const;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isStoredStateBefore(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    value.version === 1 &&
    isRecord(value.settings) &&
    typeof value.settings.enabled === "boolean" &&
    isCount(value.settings.dailyLimitTokens) &&
    typeof value.day === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value.day) &&
    Array.isArray(value.runs) &&
    value.runs.every(isStoredRunBefore) &&
    Array.isArray(value.waiting) &&
    value.waiting.every((id) => typeof id === "string") &&
    (value.starting === undefined ||
      (Array.isArray(value.starting) && value.starting.every((id) => typeof id === "string"))) &&
    (value.switchedOn === undefined ||
      (isRecord(value.switchedOn) &&
        Number.isFinite(value.switchedOn.at) &&
        Number.isFinite(value.switchedOn.systemAt)))
  );
}

function isStoredRunBefore(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.botId === null || typeof value.botId === "string") &&
    isAgentProviderId(value.provider) &&
    typeof value.model === "string" &&
    typeof value.startedAt === "number" &&
    (value.endedAt === null || typeof value.endedAt === "number") &&
    isCount(value.inputTokens) &&
    isCount(value.outputTokens) &&
    typeof value.estimated === "boolean" &&
    isCount(value.accepted) &&
    isCount(value.discarded) &&
    (RUN_OUTCOMES as readonly unknown[]).includes(value.outcome)
  );
}
