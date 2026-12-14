// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Occurrence, Routine } from "../shared/routines";
import { RESTART_DETAIL, RoutineStore } from "./routine-store";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-routine-store-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ROUTINE: Routine = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Daily summary",
  botId: "chief",
  text: "Summarize ROUTINE-SYNTH-7",
  schedule: null,
  requiresApproval: false,
  emailResult: false,
  endsAt: null,
  version: 1,
  checkedAt: 0,
  webhookKey: null,
  createdAt: "2026-12-14T00:00:00.000Z",
  updatedAt: "2026-12-14T00:00:00.000Z",
};

function occurrence(state: Occurrence["state"]): Occurrence {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    routineId: ROUTINE.id,
    identity: "manual.33333333-3333-4333-8333-333333333333",
    trigger: "manual",
    version: 1,
    botId: "chief",
    text: ROUTINE.text,
    sha256: "x",
    emailResult: false,
    state,
    messageId: null,
    detail: null,
    createdAt: ROUTINE.createdAt,
    updatedAt: ROUTINE.createdAt,
  };
}

describe("RoutineStore", () => {
  it("writes routines.json atomically with mode 0600", async () => {
    const store = new RoutineStore(root);
    await store.load();
    await store.update((state) => {
      state.routines.push(structuredClone(ROUTINE));
    });
    const info = await stat(store.path);
    expect(info.mode & 0o777).toBe(0o600);
    expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    const reopened = new RoutineStore(root);
    await reopened.load();
    expect(reopened.state.routines).toEqual([ROUTINE]);
  });

  it("refuses a corrupt file instead of overwriting it", async () => {
    await writeFile(join(root, "routines.json"), JSON.stringify({ version: 1, routines: [1] }));
    await expect(new RoutineStore(root).load()).rejects.toThrow("corrupt");
    expect(await readFile(join(root, "routines.json"), "utf8")).toContain("[1]");
  });

  it("rolls back a change that throws", async () => {
    const store = new RoutineStore(root);
    await store.load();
    await expect(
      store.update((state) => {
        state.routines.push(structuredClone(ROUTINE));
        throw new Error("synthetic");
      }),
    ).rejects.toThrow("synthetic");
    expect(store.state.routines).toEqual([]);
  });

  it("turns an interrupted delivery into uncertain on load", async () => {
    const store = new RoutineStore(root);
    await store.load();
    await store.update((state) => {
      state.routines.push(structuredClone(ROUTINE));
      state.occurrences.push(occurrence("delivering"));
    });
    const reopened = new RoutineStore(root);
    await reopened.load();
    expect(reopened.state.occurrences[0]).toMatchObject({
      state: "uncertain",
      detail: RESTART_DETAIL,
    });
    const persisted = JSON.parse(await readFile(store.path, "utf8"));
    expect(persisted.occurrences[0].state).toBe("uncertain");
  });

  it("reads data stored before e-mail results and end dates existed as defaults", async () => {
    const { emailResult: _routineFlag, endsAt: _endsAt, ...legacyRoutine } = ROUTINE;
    const { emailResult: _occurrenceFlag, ...legacyOccurrence } = occurrence("delivered");
    await writeFile(
      join(root, "routines.json"),
      JSON.stringify({
        version: 1,
        port: null,
        routines: [legacyRoutine],
        occurrences: [legacyOccurrence],
        webhookEvents: {},
      }),
    );
    const store = new RoutineStore(root);
    await store.load();
    expect(store.state.routines[0]).toEqual(ROUTINE);
    expect(store.state.occurrences[0]).toEqual(occurrence("delivered"));
  });

  it("reads a single-time daily schedule as one time, and keeps a random schedule", async () => {
    const random = {
      kind: "random",
      count: 3,
      window: { start: "22:00", end: "02:00" },
      zone: "UTC",
      days: [1, 2, 3, 4, 5],
      missed: "ask",
    };
    await writeFile(
      join(root, "routines.json"),
      JSON.stringify({
        version: 1,
        port: null,
        routines: [
          { ...ROUTINE, schedule: { kind: "daily", time: "07:15", zone: "UTC", missed: "ask" } },
          { ...ROUTINE, id: "r2", schedule: { time: "08:00", zone: "UTC", missed: "skip" } },
          { ...ROUTINE, id: "r3", schedule: random },
        ],
        occurrences: [],
        webhookEvents: {},
      }),
    );
    const store = new RoutineStore(root);
    await store.load();
    expect(store.state.routines.map((routine) => routine.schedule)).toEqual([
      { kind: "daily", times: ["07:15"], zone: "UTC", missed: "ask" },
      { kind: "daily", times: ["08:00"], zone: "UTC", missed: "skip" },
      random,
    ]);
  });

  it("refuses a non-boolean e-mail flag instead of overwriting it", async () => {
    await writeFile(
      join(root, "routines.json"),
      JSON.stringify({
        version: 1,
        port: null,
        routines: [{ ...ROUTINE, emailResult: "yes" }],
        occurrences: [],
        webhookEvents: {},
      }),
    );
    await expect(new RoutineStore(root).load()).rejects.toThrow("corrupt");
  });
});
