// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DailySchedule, Occurrence, Routine } from "../shared/routines";
import {
  canRerunSource,
  RERUN_NOT_TRIGGERED,
  ROUND_CLOSED_BY_YOU,
  roundProgressLabel,
} from "../shared/workflow-rounds";
import {
  roundProgress,
  runState,
  type WorkflowDefinition,
  type WorkflowRun,
  type WorkflowStepSession,
} from "../shared/workflows";
import {
  MAX_FINISHED_RUNS,
  type WorkflowPorts,
  type WorkflowRunSource,
  WorkflowService,
  type WorkflowServiceOptions,
  type WorkflowStepOutcome,
} from "./workflow-service";
import { WorkflowStore } from "./workflow-store";

const zone = "America/Sao_Paulo";
const DAY = 24 * 3_600_000;

let root: string;
let now: number;
let routines: Set<string>;
let bots: Set<string>;
let schedules: Record<string, DailySchedule>;

/** 06:00 in São Paulo (UTC-3) on Monday, Dec 21: before both routines (07:00 and 08:00). */
const MONDAY_0600 = Date.parse("2026-12-21T09:00:00.000Z");
const at = (iso: string) => Date.parse(iso);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-workflow-rounds-"));
  now = MONDAY_0600;
  routines = new Set(["routine-a", "routine-b"]);
  bots = new Set(["writer", "chief"]);
  schedules = {
    "routine-a": { kind: "daily", times: ["07:00"], zone, missed: "skip" },
    "routine-b": { kind: "daily", times: ["08:00"], zone, missed: "skip" },
  };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A step runner the test drives: records each start; the test ends sessions by hand. */
function fakeSteps() {
  const started: Array<{ session: WorkflowStepSession; prompt: string }> = [];
  let ended: (sessionId: string, outcome: WorkflowStepOutcome) => void = () => undefined;
  return {
    started,
    end: (sessionId: string, outcome: WorkflowStepOutcome) => ended(sessionId, outcome),
    runner: {
      start: async (input: { session: WorkflowStepSession; prompt: string }) => {
        started.push(input);
        return { threadId: `thread-${input.session.id}` };
      },
      onEnded: (listener: typeof ended) => {
        ended = listener;
      },
      interruptStep: () => undefined,
    },
  };
}

async function setup(
  options: WorkflowServiceOptions & { start?: boolean; routines?: WorkflowPorts["routines"] } = {},
) {
  const store = new WorkflowStore(root);
  await store.load();
  const steps = fakeSteps();
  const service = new WorkflowService(
    store,
    {
      routineExists: (id) => routines.has(id),
      botExists: (id) => bots.has(id),
      routineOf: (id) =>
        routines.has(id)
          ? {
              name: id === "routine-a" ? "Prices" : "Stock",
              schedule: schedules[id],
              endsAt: null,
              botId: "chief",
            }
          : null,
      steps: steps.runner,
      ...(options.routines ? { routines: options.routines } : {}),
    },
    { clock: () => now, roundTickMs: 60 * 60_000, ...options },
  );
  if (options.start !== false) await service.start();
  return { store, service, steps };
}

function both(patch: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    inputs: [
      { kind: "routine-result", routineId: "routine-a" },
      { kind: "routine-result", routineId: "routine-b" },
    ],
    step: { kind: "ask-agent", botId: "writer", request: "Combine ROUND-SYNTH-7" },
    emailResult: true,
    round: { zone, deadline: "09:00" },
    ...patch,
  };
}

async function activated(service: WorkflowService, patch: Partial<WorkflowDefinition> = {}) {
  const saved = await service.save({ name: "Morning", definition: both(patch) });
  return service.activate(saved.id, saved.revision);
}

/** The occurrence of a routine's daily slot ("YYYY-MM-DD HH:mm" in São Paulo). */
function slot(routineId: string, wall: string, patch: Partial<WorkflowRunSource> = {}) {
  return {
    routineId,
    routineName: routineId === "routine-a" ? "Prices" : "Stock",
    occurrenceId: `${routineId}-${wall.replace(/\D/g, "")}`,
    identity: `daily.${zone}.${wall}`,
    trigger: "schedule",
    botId: "chief",
    createdAt: new Date(now).toISOString(),
    ...patch,
  } satisfies WorkflowRunSource;
}

async function reply(service: WorkflowService, occurrence: WorkflowRunSource, text: string) {
  await service.settleInput(`routine.${occurrence.routineId}.${occurrence.occurrenceId}`, {
    state: "completed",
    text,
    replyMessageId: `reply-${occurrence.occurrenceId}`,
    turnId: `turn-${occurrence.occurrenceId}`,
  });
  await service.idle();
}

function rounds(service: WorkflowService): WorkflowRun[] {
  return service.board().runs.filter((run) => run.round);
}

describe("WorkflowService rounds (several routines)", () => {
  it("opens the round at the first scheduled time with every source expected: 0 of 2", async () => {
    const { service, store } = await setup();
    const workflow = await activated(service);
    await service.tickRounds();
    expect(rounds(service)).toEqual([]);

    now = at("2026-12-21T10:00:00.000Z"); // 07:00 in São Paulo
    await service.tickRounds();
    await service.tickRounds();
    const [round] = rounds(service);
    expect(rounds(service)).toHaveLength(1);
    expect(round).toMatchObject({
      workflowId: workflow.id,
      sourceKey: "round.2026-12-21",
      round: {
        date: "2026-12-21",
        zone,
        opensAt: "2026-12-21T10:00:00.000Z",
        deadlineAt: "2026-12-21T12:00:00.000Z",
        cutAt: "2026-12-22T10:00:00.000Z",
        status: "open",
        extra: [],
      },
      step: { state: "pending" },
      emailKey: `workflow.${workflow.id}.${round.id}`,
    });
    expect(round.inputs).toMatchObject([
      {
        routineId: "routine-a",
        routineName: "Prices",
        occurrenceId: null,
        state: "expected",
        slot: { identity: `daily.${zone}.2026-12-21 07:00`, at: "2026-12-21T10:00:00.000Z" },
      },
      {
        routineId: "routine-b",
        occurrenceId: null,
        state: "expected",
        slot: { identity: `daily.${zone}.2026-12-21 08:00`, at: "2026-12-21T11:00:00.000Z" },
      },
    ]);
    expect(roundProgress(round)).toEqual({ received: 0, total: 2, missing: ["Prices", "Stock"] });
    expect(runState(round, false, now)).toBe("waiting");
    // Written as it opened, and read back the same.
    const persisted = JSON.parse(await readFile(store.path, "utf8"));
    expect(persisted.runs[0].round.status).toBe("open");
    const reloaded = new WorkflowStore(root);
    await reloaded.load();
    expect(reloaded.state.runs[0]).toEqual(round);
  });

  it("owner check A: replies in reverse order release one step with both replies, once", async () => {
    const { service, steps, store } = await setup();
    const completed: WorkflowRun[] = [];
    service.onRunCompleted((run) => {
      completed.push(run);
    });
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    await service.tickRounds();

    // The routine of 08:00 answers first.
    now = at("2026-12-21T11:00:30.000Z");
    const b = slot("routine-b", "2026-12-21 08:00");
    await service.openRuns(b);
    await service.openRuns(b); // the same delivery seen twice
    await reply(service, b, "Stock is low.");
    let [round] = rounds(service);
    expect(roundProgress(round)).toMatchObject({ received: 1, missing: ["Prices"] });
    expect(round.step.state).toBe("pending");
    expect(steps.started).toEqual([]);

    // A's reply comes later still (its agent was busy): it releases the step at once.
    const a = slot("routine-a", "2026-12-21 07:00", { createdAt: "2026-12-21T10:00:00.000Z" });
    now = at("2026-12-21T11:10:00.000Z");
    const write = vi.spyOn(store, "update");
    await service.openRuns(a);
    write.mockClear();
    await service.settleInput(`routine.routine-a.${a.occurrenceId}`, {
      state: "completed",
      text: "Prices are up.",
      replyMessageId: "reply-a",
      turnId: "turn-a",
    });
    // Ready and queued in the one write that recorded the last reply.
    const persisted = JSON.parse(await readFile(store.path, "utf8"));
    expect(persisted.runs[0].round.status).toBe("ready");
    expect(persisted.runs[0].step.state).toBe("queued");
    await service.idle();
    // A duplicate event later changes nothing.
    await service.openRuns(a);
    await reply(service, a, "Again.");

    expect(steps.started).toHaveLength(1);
    const { prompt, session } = steps.started[0];
    expect(prompt.startsWith("Combine ROUND-SYNTH-7\n")).toBe(true);
    // In the definition's order, whatever the order of arrival, each with its scheduled time.
    expect(prompt.indexOf("Prices are up.")).toBeLessThan(prompt.indexOf("Stock is low."));
    expect(prompt.match(/<routine_reply /g)).toHaveLength(2);
    expect(prompt).toContain('occurrence="routine-a-202612210700"');
    expect(prompt).toContain("scheduled at 2026-12-21T10:00:00.000Z");
    expect(prompt).toContain("scheduled at 2026-12-21T11:00:00.000Z");
    expect(prompt).not.toContain("Again.");

    steps.end(session.id, { status: "completed", text: "Combined." });
    await service.idle();
    [round] = rounds(service);
    expect(service.board().runs).toHaveLength(1);
    expect(round.sessions).toHaveLength(1);
    expect(round.result?.text).toBe("Combined.");
    expect(round.inputs.map((input) => input.replyMessageId)).toEqual([
      "reply-a",
      `reply-${b.occurrenceId}`,
    ]);
    expect(completed).toHaveLength(1);
    expect(completed[0].emailKey).toBe(`workflow.${round.workflowId}.${round.id}`);
    expect(runState(round, false, now)).toBe("completed");
  });

  it("opens the due round when an occurrence arrives before the tick", async () => {
    const { service } = await setup();
    await activated(service);
    now = at("2026-12-21T10:00:05.000Z");
    const a = slot("routine-a", "2026-12-21 07:00");
    const [filled] = await service.openRuns(a);
    expect(filled.round?.date).toBe("2026-12-21");
    expect(filled.inputs[0]).toMatchObject({
      occurrenceId: a.occurrenceId,
      trigger: "schedule",
      state: "waiting",
      botId: "chief",
    });
    expect(filled.inputs[1].state).toBe("expected");
    expect(rounds(service)).toHaveLength(1);
  });

  it("ignores manual, webhook and other runs of the routines started elsewhere", async () => {
    const { service, store } = await setup();
    await activated(service);
    now = at("2026-12-21T10:30:00.000Z");
    await service.tickRounds();
    const write = vi.spyOn(store, "update");
    for (const identity of [
      "manual.0b8f2a8e-4b9e-4d5e-9a51-1d6a0f2c3b4d",
      "webhook.event-1",
      `interval.${zone}.2026-12-21 07:30`,
    ]) {
      expect(await service.openRuns(slot("routine-a", "x", { identity }))).toEqual([]);
    }
    // A routine no round waits for, and an occurrence without identity, reach nothing either.
    expect(await service.openRuns(slot("routine-c", "2026-12-21 07:00"))).toEqual([]);
    expect(
      await service.openRuns({ ...slot("routine-a", "2026-12-21 07:00"), identity: undefined }),
    ).toEqual([]);
    expect(write).not.toHaveBeenCalled();
    expect(rounds(service)[0].inputs.map((input) => input.state)).toEqual(["expected", "expected"]);
  });

  it("records a second occurrence of a filled source without using it", async () => {
    const { service, steps } = await setup();
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    const a = slot("routine-a", "2026-12-21 07:00");
    await service.openRuns(a);
    // The same slot cannot give two occurrences, but a schedule edit can give another identity
    // on the same date: the round expects it now, and the first valid one wins.
    schedules["routine-a"] = { ...schedules["routine-a"], times: ["07:30"] };
    const other = slot("routine-a", "2026-12-21 07:30");
    await service.openRuns(other);
    await service.openRuns(other);
    const [round] = rounds(service);
    expect(round.inputs[0].occurrenceId).toBe(a.occurrenceId);
    expect(round.round?.extra).toMatchObject([
      { routineId: "routine-a", occurrenceId: other.occurrenceId, why: "source-filled" },
    ]);
    await reply(service, other, "Not used.");
    expect(rounds(service)[0].inputs[0].state).toBe("waiting");
    expect(steps.started).toEqual([]);
  });

  it("leaves the round open when a source fails, and archives it at the cut without a step", async () => {
    const { service, steps } = await setup();
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    const a = slot("routine-a", "2026-12-21 07:00");
    await service.openRuns(a);
    await service.settleInput(`routine.routine-a.${a.occurrenceId}`, {
      state: "failed",
      reason: "The routine's turn failed.",
      whoActs: "You",
    });
    const [round] = rounds(service);
    expect(round.round?.status).toBe("open");
    expect(runState(round, false, now)).toBe("waiting");

    const b = slot("routine-b", "2026-12-21 08:00");
    now = at("2026-12-21T11:00:00.000Z");
    await service.openRuns(b);
    await reply(service, b, "Stock.");
    expect(steps.started).toEqual([]);

    // The next round opens at Tuesday 07:00: Monday's is archived, with no step and no e-mail.
    now = at("2026-12-22T10:00:00.000Z");
    await service.tickRounds();
    const [tuesday, monday] = rounds(service);
    expect(monday.round).toMatchObject({
      status: "archived",
      closedAt: "2026-12-22T10:00:00.000Z",
    });
    expect(monday.step.state).toBe("pending");
    expect(runState(monday, false, now)).toBe("incomplete");
    expect(tuesday.round).toMatchObject({ date: "2026-12-22", status: "open" });
    expect(steps.started).toEqual([]);
  });

  it("keeps the round on the version it opened with; a pause stops only new rounds", async () => {
    const { service } = await setup();
    const workflow = await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    await service.tickRounds();
    // Edited and activated again during the round: the round keeps version 1 and its deadline.
    const saved = await service.save({
      id: workflow.id,
      expectedRevision: workflow.revision,
      name: "Morning",
      definition: both({ round: { zone, deadline: "10:30" } }),
    });
    const second = await service.activate(saved.id, saved.revision);
    expect(second.active?.number).toBe(2);
    let [round] = rounds(service);
    expect(round.version.number).toBe(1);
    expect(round.round?.deadlineAt).toBe("2026-12-21T12:00:00.000Z");

    await service.setPaused(workflow.id, true);
    const a = slot("routine-a", "2026-12-21 07:00");
    await service.openRuns(a);
    [round] = rounds(service);
    expect(round.inputs[0].state).toBe("waiting");

    now = at("2026-12-22T10:00:00.000Z");
    await service.tickRounds();
    // Paused: Monday's round is archived at its cut, and Tuesday's does not open.
    expect(rounds(service)).toHaveLength(1);
    expect(rounds(service)[0].round?.status).toBe("archived");
    await service.openRuns(slot("routine-a", "2026-12-22 07:00"));
    expect(rounds(service)).toHaveLength(1);
  });

  it("closes a round whose step has not started when the workflow asks for review", async () => {
    const { service } = await setup();
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    await service.tickRounds();
    routines.delete("routine-b");
    await service.ownersChanged();
    const [round] = rounds(service);
    expect(round.round).toMatchObject({ status: "closed" });
    expect(round.round?.reason).toContain("was deleted");
    expect(runState(round, false, now)).toBe("closed");
    // A reply that comes after is only recorded.
    const a = slot("routine-a", "2026-12-21 07:00");
    await service.openRuns(a);
    expect(rounds(service)[0].round?.extra).toMatchObject([{ why: "closed" }]);
    expect(rounds(service)[0].inputs[0].state).toBe("expected");
  });

  it("records another slot that a clock change puts on the round's date, and fills only its own", async () => {
    // Prices at 00:00 in London, Stock at 06:00 in UTC, rounds dated in UTC. On Mar 29 London
    // moves its clocks: 00:00 of Mar 29 (GMT) and 00:00 of Mar 30 (BST, 23:00 UTC) both fall on
    // Mar 29 in UTC. That date's round expects the first; the other is not its slot.
    schedules["routine-a"] = {
      kind: "daily",
      times: ["00:00"],
      zone: "Europe/London",
      missed: "skip",
    };
    schedules["routine-b"] = { kind: "daily", times: ["06:00"], zone: "UTC", missed: "skip" };
    now = at("2026-03-28T12:00:00.000Z");
    const { service } = await setup();
    await activated(service, { round: { zone: "UTC", deadline: "07:00" } });
    now = at("2026-03-29T06:30:00.000Z");
    await service.tickRounds();
    const london = (wall: string) => ({
      ...slot("routine-a", wall),
      identity: `daily.Europe/London.${wall}`,
    });
    let [round] = rounds(service);
    expect(round.round?.date).toBe("2026-03-29");
    expect(round.inputs[0].slot?.identity).toBe("daily.Europe/London.2026-03-29 00:00");

    now = at("2026-03-29T23:00:30.000Z");
    const other = london("2026-03-30 00:00");
    await service.openRuns(other);
    [round] = rounds(service);
    expect(round.inputs[0]).toMatchObject({ state: "expected", occurrenceId: null });
    expect(round.round?.extra).toMatchObject([
      { routineId: "routine-a", occurrenceId: other.occurrenceId, why: "other-slot" },
    ]);
    // Its own slot, arriving late, still fills it.
    const own = london("2026-03-29 00:00");
    await service.openRuns(own);
    expect(rounds(service)[0].inputs[0]).toMatchObject({
      state: "waiting",
      occurrenceId: own.occurrenceId,
    });
  });

  it("asks for review when a schedule change leaves the rounds unable to run", async () => {
    const { service } = await setup();
    const workflow = await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    await service.tickRounds();
    // Stock now runs only on Sundays, Prices only on Mondays: they never meet.
    schedules["routine-a"] = { ...schedules["routine-a"], days: [1] };
    schedules["routine-b"] = { ...schedules["routine-b"], days: [0] };
    await service.ownersChanged();
    let listed = service.board().workflows.find((candidate) => candidate.id === workflow.id);
    expect(listed?.review?.reason).toBe("rounds-blocked");
    expect(rounds(service)[0].round).toMatchObject({ status: "closed" });
    expect(rounds(service)[0].round?.reason).toContain("can no longer meet in a round");
    now = at("2026-12-28T12:00:00.000Z");
    await service.tickRounds();
    expect(rounds(service)).toHaveLength(1);

    // Back to every day, but Prices now after the deadline of 09:00: still nothing can run.
    schedules["routine-a"] = { kind: "daily", times: ["09:30"], zone, missed: "skip" };
    schedules["routine-b"] = { kind: "daily", times: ["10:00"], zone, missed: "skip" };
    await service.ownersChanged();
    listed = service.board().workflows.find((candidate) => candidate.id === workflow.id);
    expect(listed?.review?.reason).toBe("rounds-blocked");

    // Sound again: it stops asking, and the next round opens.
    schedules["routine-a"] = { kind: "daily", times: ["07:00"], zone, missed: "skip" };
    schedules["routine-b"] = { kind: "daily", times: ["08:00"], zone, missed: "skip" };
    await service.ownersChanged();
    listed = service.board().workflows.find((candidate) => candidate.id === workflow.id);
    expect(listed?.review).toBeNull();
    now = at("2026-12-29T10:00:00.000Z");
    await service.tickRounds();
    expect(rounds(service).map((run) => run.round?.date)).toEqual(["2026-12-29", "2026-12-21"]);
  });

  it("stays active through a pause of the rounds that a clock change makes part of the year", async () => {
    // Prices at 00:30 London and Stock at 05:00 UTC, on Mondays: they share Mondays in UTC only
    // while London is on GMT (not from Mar 28 to Oct 31, 2027).
    schedules["routine-a"] = {
      kind: "daily",
      times: ["00:30"],
      zone: "Europe/London",
      days: [1],
      missed: "skip",
    };
    schedules["routine-b"] = {
      kind: "daily",
      times: ["05:00"],
      zone: "UTC",
      days: [1],
      missed: "skip",
    };
    now = at("2027-03-10T00:00:00.000Z");
    const { service } = await setup();
    const workflow = await activated(service, { round: { zone: "UTC", deadline: "06:00" } });
    const review = () =>
      service.board().workflows.find((candidate) => candidate.id === workflow.id)?.review ?? null;
    now = at("2027-03-15T00:30:10.000Z");
    await service.tickRounds();
    // The season's last round opens like any other, and nothing asks for review.
    now = at("2027-03-22T00:30:10.000Z");
    await service.tickRounds();
    expect(review()).toBeNull();
    expect(rounds(service).map((run) => [run.round?.date, run.round?.status])).toEqual([
      ["2027-03-22", "open"],
      ["2027-03-15", "archived"],
    ]);
    expect(rounds(service)[0].round?.cutAt).toBe("2027-11-01T00:30:00.000Z");
    // In the pause: no round opens and the workflow stays as it is.
    for (const instant of ["2027-03-29T06:00:00.000Z", "2027-06-07T12:00:00.000Z"]) {
      now = at(instant);
      await service.tickRounds();
      expect(review()).toBeNull();
      expect(rounds(service)).toHaveLength(2);
    }
    // After it, the rounds resume by themselves.
    now = at("2027-11-01T00:30:10.000Z");
    await service.tickRounds();
    expect(review()).toBeNull();
    expect(rounds(service).map((run) => [run.round?.date, run.round?.status])).toEqual([
      ["2027-11-01", "open"],
      ["2027-03-22", "archived"],
      ["2027-03-15", "archived"],
    ]);
  });

  it("puts in review, without failing, a stored workflow whose round settings cannot be read", async () => {
    const { service, store } = await setup();
    const sound = await activated(service);
    const broken = await activated(service);
    const missing = await activated(service);
    await store.update((state) => {
      const [, two, three] = state.workflows;
      if (two.active) two.active.round = { zone: "Nowhere/Zone", deadline: "nope" };
      if (three.active) delete three.active.round;
    });
    await service.stop();
    const reloaded = new WorkflowStore(root);
    await reloaded.load();
    const restarted = new WorkflowService(
      reloaded,
      {
        routineExists: (id) => routines.has(id),
        botExists: (id) => bots.has(id),
        routineOf: (id) => ({ name: id, schedule: schedules[id], endsAt: null, botId: "chief" }),
      },
      { clock: () => now, roundTickMs: 60 * 60_000 },
    );
    await restarted.start();
    now = at("2026-12-21T10:00:00.000Z");
    await expect(restarted.tickRounds()).resolves.toBeUndefined();
    const reasons = Object.fromEntries(
      restarted.board().workflows.map((workflow) => [workflow.id, workflow.review?.reason ?? null]),
    );
    expect(reasons).toEqual({
      [sound.id]: null,
      [broken.id]: "rounds-blocked",
      [missing.id]: "rounds-blocked",
    });
    // The sound one goes on; the others open nothing.
    expect(restarted.board().runs.map((run) => run.workflowId)).toEqual([sound.id]);
    await restarted.stop();
  });

  it("opens nothing that came due before the workflow observed, and catches nothing up", async () => {
    now = at("2026-12-21T10:30:00.000Z"); // after A's 07:00
    const { service } = await setup();
    await activated(service);
    await service.tickRounds();
    expect(rounds(service)).toEqual([]);
    expect(await service.openRuns(slot("routine-b", "2026-12-21 08:00"))).toEqual([]);
    now = at("2026-12-22T10:00:00.000Z");
    await service.tickRounds();
    expect(rounds(service).map((run) => run.round?.date)).toEqual(["2026-12-22"]);
  });

  it("ticks on its own timer while started, and stops with stop()", async () => {
    const { service } = await setup({ roundTickMs: 5 });
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    await vi.waitFor(() => expect(rounds(service)).toHaveLength(1));
    await service.stop();
    now += DAY;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(rounds(service)).toHaveLength(1);
  });

  it("tells the board once when a round passes its deadline, writing nothing", async () => {
    const { service, store } = await setup();
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    await service.tickRounds();
    const boards: unknown[] = [];
    service.onChanged((board) => boards.push(board));
    const write = vi.spyOn(store, "update");
    now = at("2026-12-21T12:00:00.000Z");
    await service.tickRounds();
    await service.tickRounds();
    expect(boards).toHaveLength(1);
    expect(write).not.toHaveBeenCalled();
    expect(runState(rounds(service)[0], false, now)).toBe("incomplete");
  });

  it("tells the board when a source comes due and when its grace for a missed run ends", async () => {
    const { service, store } = await setup();
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    await service.tickRounds();
    const boards: unknown[] = [];
    service.onChanged((board) => boards.push(board));
    const write = vi.spyOn(store, "update");
    now = at("2026-12-21T10:02:00.000Z");
    await service.tickRounds();
    expect(boards).toHaveLength(0);
    // Prices' grace ends at 07:03: "Run again" may be offered now, and nothing else tells it.
    now = at("2026-12-21T10:03:00.000Z");
    await service.tickRounds();
    await service.tickRounds();
    expect(boards).toHaveLength(1);
    // Stock comes due at 08:00: "Scheduled" turns into "Due at".
    now = at("2026-12-21T11:00:00.000Z");
    await service.tickRounds();
    expect(boards).toHaveLength(2);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("WorkflowService incomplete rounds", () => {
  /** Monday's round complete, then Tuesday's with only Prices. */
  async function mondayDone(service: WorkflowService, steps: ReturnType<typeof fakeSteps>) {
    now = at("2026-12-21T10:00:00.000Z");
    const a = slot("routine-a", "2026-12-21 07:00");
    await service.openRuns(a);
    await reply(service, a, "Monday prices.");
    now = at("2026-12-21T11:00:00.000Z");
    const b = slot("routine-b", "2026-12-21 08:00");
    await service.openRuns(b);
    await reply(service, b, "Monday stock.");
    steps.end(steps.started[0].session.id, { status: "completed", text: "Monday." });
    await service.idle();
    return { a, b };
  }

  it("owner checks B and C: yesterday's reply never fills today; after a reload it still reads 1 of 2", async () => {
    const { service, steps } = await setup();
    await activated(service);
    const monday = await mondayDone(service, steps);

    now = at("2026-12-22T10:00:00.000Z");
    const a = slot("routine-a", "2026-12-22 07:00");
    await service.openRuns(a);
    await reply(service, a, "Tuesday prices.");
    // Monday's Stock occurrence is seen again on Tuesday (a late event): it fills nothing today.
    await service.openRuns({ ...monday.b, createdAt: new Date(now).toISOString() });
    // Neither does any run of Stock started by hand.
    await service.openRuns(
      slot("routine-b", "x", { identity: "manual.4c1d3b9a-7f2e-4a51-8c3d-2b1e0f9a8d7c" }),
    );
    now = at("2026-12-22T12:30:00.000Z"); // past Tuesday's 09:00 deadline
    await service.tickRounds();
    let [tuesday, mondayRound] = rounds(service);
    expect(roundProgressLabel(tuesday)).toBe("1 of 2 — missing “Stock”");
    expect(runState(tuesday, false, now)).toBe("incomplete");
    expect(tuesday.inputs[1]).toMatchObject({ state: "expected", occurrenceId: null });
    expect(mondayRound.round?.status).toBe("ready");
    expect(mondayRound.result?.text).toBe("Monday.");

    // The app restarts: the round is read back the same and nothing fills it.
    await service.stop();
    const again = await setup();
    [tuesday] = rounds(again.service);
    expect(roundProgressLabel(tuesday)).toBe("1 of 2 — missing “Stock”");
    expect(runState(tuesday, false, now)).toBe("incomplete");
    expect(again.steps.started).toEqual([]);
    expect(rounds(again.service)).toHaveLength(2);
  });

  it("lets a late reply to a round still waiting go ahead once, and only records one to a closed round", async () => {
    const { service, steps } = await setup();
    const completed: WorkflowRun[] = [];
    service.onRunCompleted((run) => {
      completed.push(run);
    });
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    const a = slot("routine-a", "2026-12-21 07:00");
    await service.openRuns(a);
    await reply(service, a, "Prices.");

    // Before the deadline a round cannot be closed.
    await expect(service.closeRound(rounds(service)[0].id)).rejects.toThrow("once its deadline");

    // Stock replies at 10:00, an hour after the deadline: the round still waits, so it counts.
    now = at("2026-12-21T13:00:00.000Z");
    const b = slot("routine-b", "2026-12-21 08:00", { createdAt: "2026-12-21T11:00:00.000Z" });
    await service.openRuns(b);
    await reply(service, b, "Stock, late.");
    expect(steps.started).toHaveLength(1);
    expect(rounds(service)[0].inputs[1]).toMatchObject({ state: "completed", afterDeadline: true });
    steps.end(steps.started[0].session.id, { status: "completed", text: "Combined." });
    await service.idle();
    expect(completed).toHaveLength(1);

    // Tuesday: only Prices; the person closes the round after the deadline.
    now = at("2026-12-22T10:00:00.000Z");
    const a2 = slot("routine-a", "2026-12-22 07:00");
    await service.openRuns(a2);
    await reply(service, a2, "Prices again.");
    now = at("2026-12-22T12:05:00.000Z");
    const [tuesday] = rounds(service);
    const closed = await service.closeRound(tuesday.id);
    expect(closed.round).toMatchObject({
      status: "closed",
      closedAt: "2026-12-22T12:05:00.000Z",
      reason: ROUND_CLOSED_BY_YOU,
    });
    expect(runState(closed, false, now)).toBe("closed");
    await expect(service.closeRound(tuesday.id)).rejects.toThrow("no longer waiting");
    await expect(service.closeRound(completed[0].id)).rejects.toThrow("no longer waiting");

    // Stock's Tuesday reply arrives after that: recorded, no step, no e-mail.
    const b2 = slot("routine-b", "2026-12-22 08:00");
    await service.openRuns(b2);
    await reply(service, b2, "Too late.");
    const [after] = rounds(service);
    expect(after.round?.extra).toMatchObject([{ occurrenceId: b2.occurrenceId, why: "closed" }]);
    expect(after.inputs[1].state).toBe("expected");
    expect(steps.started).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(service.completedRuns()).toHaveLength(1);
  });

  it("only records a reply that ends once its round was closed or archived, and never counts it", async () => {
    const { service, steps } = await setup();
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    const a = slot("routine-a", "2026-12-21 07:00");
    await service.openRuns(a);
    await reply(service, a, "Prices.");
    // Stock's agent is still working when the person closes the round after its deadline.
    now = at("2026-12-21T11:00:00.000Z");
    const b = slot("routine-b", "2026-12-21 08:00");
    await service.openRuns(b);
    now = at("2026-12-21T12:05:00.000Z");
    await service.closeRound(rounds(service)[0].id);
    await reply(service, b, "Stock, after the close.");
    const [closed] = rounds(service);
    expect(closed.round?.status).toBe("closed");
    expect(closed.inputs[1]).toMatchObject({ state: "completed", afterRound: "closed" });
    expect(closed.inputs[1].afterDeadline).toBeUndefined();
    expect(roundProgressLabel(closed)).toBe("1 of 2 — missing “Stock”");
    expect(roundProgress(closed)).toEqual({ received: 1, total: 2, missing: ["Stock"] });

    // Tuesday: Stock is still working when Wednesday's round opens and archives Tuesday's.
    now = at("2026-12-22T10:00:00.000Z");
    const a2 = slot("routine-a", "2026-12-22 07:00");
    await service.openRuns(a2);
    await reply(service, a2, "Prices again.");
    now = at("2026-12-22T11:00:00.000Z");
    const b2 = slot("routine-b", "2026-12-22 08:00");
    await service.openRuns(b2);
    now = at("2026-12-23T10:00:00.000Z");
    await service.tickRounds();
    await reply(service, b2, "Stock, after the archive.");
    const tuesday = rounds(service).find((run) => run.round?.date === "2026-12-22");
    expect(tuesday?.round?.status).toBe("archived");
    expect(tuesday?.inputs[1]).toMatchObject({ state: "completed", afterRound: "archived" });
    expect(tuesday?.inputs[1].afterDeadline).toBeUndefined();
    expect(roundProgressLabel(tuesday as WorkflowRun)).toBe("1 of 2 — missing “Stock”");
    expect(steps.started).toEqual([]);
    expect(service.completedRuns()).toEqual([]);
    // Read back the same after a reload.
    const reloaded = new WorkflowStore(root);
    await reloaded.load();
    const stored = reloaded.state.runs.find((run) => run.id === closed.id);
    expect(stored?.inputs[1].afterRound).toBe("closed");
  });

  it("keeps the last complete result however many incomplete rounds follow it", async () => {
    const { service, steps } = await setup();
    await activated(service, { emailResult: false });
    await mondayDone(service, steps);
    const [complete] = service.completedRuns();
    // A round a day for longer than the history keeps, none complete: each archives the one before.
    for (let day = 1; day <= MAX_FINISHED_RUNS + 2; day += 1) {
      now = at("2026-12-21T10:00:00.000Z") + day * DAY;
      await service.tickRounds();
    }
    expect(service.getRun(complete.id)).toMatchObject({ result: { text: "Monday." } });
    const archived = rounds(service).filter((run) => run.round?.status === "archived");
    expect(archived).toHaveLength(MAX_FINISHED_RUNS);
    expect(rounds(service)).toHaveLength(MAX_FINISHED_RUNS + 2);
    // The round dropped from the history (Tuesday's) never opens again.
    await service.openRuns(slot("routine-a", "2026-12-22 07:00"));
    expect(rounds(service).filter((run) => run.round?.date === "2026-12-22")).toEqual([]);
  }, 60_000);

  it("archives on start a round whose cut passed while the app was closed, and shows the gap", async () => {
    const first = await setup();
    await activated(first.service);
    now = at("2026-12-21T10:00:00.000Z");
    await first.service.tickRounds();
    await first.service.stop();

    // Closed until Thursday 07:30 in São Paulo: Tuesday and Wednesday never had a round.
    now = at("2026-12-24T10:30:00.000Z");
    const { service, steps } = await setup();
    const [thursday, monday] = rounds(service);
    expect(monday.round).toMatchObject({
      status: "archived",
      closedAt: "2026-12-24T10:30:00.000Z",
    });
    expect(thursday.round).toMatchObject({
      date: "2026-12-24",
      status: "open",
      gapDates: ["2026-12-22", "2026-12-23"],
    });
    expect(rounds(service)).toHaveLength(2);
    expect(steps.started).toEqual([]);
    // A Wednesday slot run late by its routine fills nothing: Wednesday has no round.
    await service.openRuns(slot("routine-a", "2026-12-23 07:00"));
    expect(rounds(service)).toHaveLength(2);
    expect(rounds(service)[0].inputs[0].state).toBe("expected");
  });

  it("never opens again a round dropped from the history", async () => {
    const { service, store } = await setup();
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    await service.tickRounds();
    const [round] = rounds(service);
    await store.update((state) => {
      state.runs = [];
      state.prunedThrough = round.createdAt;
    });
    now = at("2026-12-21T10:30:00.000Z");
    await service.tickRounds();
    await service.openRuns(slot("routine-a", "2026-12-21 07:00"));
    expect(rounds(service)).toEqual([]);
    now = at("2026-12-22T10:00:00.000Z");
    await service.tickRounds();
    expect(rounds(service).map((run) => run.round?.date)).toEqual(["2026-12-22"]);
  });
});

/** The routines as "Run again" sees them: their occurrences, and fire() recorded. */
function fakeRoutines() {
  const occurrences: Occurrence[] = [];
  const fired: Array<{ routineId: string; requestId: string }> = [];
  const failures: string[] = [];
  let hold: Promise<void> | null = null;
  const routineList = () =>
    ["routine-a", "routine-b"].map(
      (id) => ({ id, name: id, schedule: schedules[id], botId: "chief" }) as unknown as Routine,
    );
  return {
    occurrences,
    fired,
    failNext: (message: string) => failures.push(message),
    holdNext: () => {
      let release: () => void = () => undefined;
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => release();
    },
    port: {
      board: () => ({ routines: routineList(), occurrences }),
      fire: async (routineId: string, requestId: string) => {
        fired.push({ routineId, requestId });
        if (hold) {
          const waiting = hold;
          hold = null;
          await waiting;
        }
        const failure = failures.shift();
        if (failure) throw new Error(failure);
        const occurrence = {
          id: `rerun-${fired.length}`,
          routineId,
          identity: `manual.${requestId}`,
          trigger: "manual",
          state: "delivered",
          detail: null,
        } as Occurrence;
        occurrences.unshift(occurrence);
        return occurrence;
      },
    },
  };
}

describe("WorkflowService rounds and delegated research", () => {
  const link = { runId: "r-1", question: "Q?", status: "partial" as const };
  const partial = {
    state: "needs-review" as const,
    reason: "Partial.",
    whoActs: "You",
    text: "Half the stock.",
    replyMessageId: "reply-partial",
    turnId: "turn-origin",
    research: [{ ...link, result: "Records of r-1" }],
  };

  /** Monday's round: Stock's agent delegated a research; Prices has not run. */
  async function waitingStock(routinesFake = fakeRoutines()) {
    const env = await setup({ routines: routinesFake.port });
    const workflow = await activated(env.service);
    now = at("2026-12-21T11:00:00.000Z");
    const a = slot("routine-a", "2026-12-21 07:00");
    const b = slot("routine-b", "2026-12-21 08:00");
    await env.service.openRuns(a);
    await env.service.openRuns(b);
    const key = `routine.routine-b.${b.occurrenceId}`;
    await env.service.linkResearch(key, [{ ...link, status: "running" }]);
    return { ...env, workflow, a, b, key, routinesFake };
  }

  it("goes on waiting past the deadline, and the answer that comes then counts", async () => {
    const { service, steps, a, b } = await waitingStock();
    await reply(service, a, "Prices.");
    now = at("2026-12-21T12:30:00.000Z");
    await service.tickRounds();
    const [round] = rounds(service);
    expect(runState(round, false, now)).toBe("incomplete");
    expect(round.inputs[1]).toMatchObject({ state: "waiting", research: [{ runId: "r-1" }] });
    await reply(service, b, "Stock.");
    expect(steps.started).toHaveLength(1);
    expect(rounds(service)[0].inputs[1].afterDeadline).toBe(true);
  });

  it("writes and tells nothing when the links did not change", async () => {
    const { service, key } = await waitingStock();
    const heard = vi.fn();
    service.onChanged(heard);
    await service.linkResearch(key, [{ ...link, status: "running" }]);
    expect(heard).not.toHaveBeenCalled();
    await service.linkResearch(key, [{ ...link, status: "completed" as const }]);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("only records an answer to a round closed meanwhile, and offers nothing on it", async () => {
    const { service, steps, a, key } = await waitingStock();
    await reply(service, a, "Prices.");
    now = at("2026-12-21T12:30:00.000Z");
    const [round] = rounds(service);
    await service.closeRound(round.id);
    await service.settleInput(key, partial);
    expect(rounds(service)[0].inputs[1]).toMatchObject({ afterRound: "closed" });
    await expect(service.continuePartial(round.id, "routine-b")).rejects.toThrow(
      "no longer waiting",
    );
    expect(steps.started).toEqual([]);
  });

  it("continues with a partial source and still waits for the other one", async () => {
    const { service, steps, a, key } = await waitingStock();
    await service.settleInput(key, partial);
    const [round] = rounds(service);
    await service.continuePartial(round.id, "routine-b");
    await service.idle();
    expect(rounds(service)[0]).toMatchObject({
      round: { status: "open" },
      step: { state: "pending" },
    });
    expect(steps.started).toEqual([]);
    await reply(service, a, "Prices.");
    expect(steps.started).toHaveLength(1);
    expect(steps.started[0].prompt).toContain("Records of r-1");
  });

  it("runs a partial source again instead: the choice is gone and the old answer is ignored", async () => {
    const { service, steps, a, key, routinesFake } = await waitingStock();
    await reply(service, a, "Prices.");
    await service.settleInput(key, partial);
    const [round] = rounds(service);
    const rerun = await service.rerunSource(round.id, "routine-b");
    expect(rerun.inputs[1]).toMatchObject({
      state: "expected",
      previous: [{ state: "needs-review", researchRunIds: ["r-1"] }],
    });
    expect(rerun.inputs[1].research).toBeUndefined();
    expect(rerun.inputs[1].partial).toBeUndefined();
    await expect(service.continuePartial(round.id, "routine-b")).rejects.toThrow(
      "no partial result",
    );
    const arrival = rerunArrival(routinesFake.occurrences[0]);
    await service.openRuns(arrival);
    await service.settleInput(key, partial);
    expect(rounds(service)[0].inputs[1].state).toBe("waiting");
    await reply(service, arrival, "Whole stock.");
    expect(steps.started).toHaveLength(1);
    expect(steps.started[0].prompt).not.toContain("Records of r-1");
  });
});

/** What the observer passes on when a "Run again" occurrence is delivered. */
function rerunArrival(occurrence: Occurrence): WorkflowRunSource {
  return {
    routineId: occurrence.routineId,
    routineName: occurrence.routineId === "routine-a" ? "Prices" : "Stock",
    occurrenceId: occurrence.id,
    identity: occurrence.identity,
    trigger: "manual",
    botId: "chief",
    createdAt: new Date(now).toISOString(),
  };
}

describe("WorkflowService Run again", () => {
  /** Monday's round with Prices replied and Stock's run failed. */
  async function failedStock(routinesFake = fakeRoutines()) {
    const env = await setup({ routines: routinesFake.port });
    await activated(env.service);
    now = at("2026-12-21T10:00:00.000Z");
    const a = slot("routine-a", "2026-12-21 07:00");
    await env.service.openRuns(a);
    await reply(env.service, a, "Prices.");
    now = at("2026-12-21T11:00:00.000Z");
    const b = slot("routine-b", "2026-12-21 08:00");
    await env.service.openRuns(b);
    await env.service.settleInput(`routine.routine-b.${b.occurrenceId}`, {
      state: "failed",
      reason: "The routine's turn failed.",
      whoActs: "You",
    });
    routinesFake.occurrences.push({
      id: b.occurrenceId,
      routineId: "routine-b",
      identity: b.identity,
      state: "delivered",
    } as Occurrence);
    return { ...env, routinesFake, b, round: rounds(env.service)[0] };
  }

  it("owner check D: the source that failed runs again and the same round goes ahead once", async () => {
    const { service, steps, routinesFake, b, round } = await failedStock();
    const completed: WorkflowRun[] = [];
    service.onRunCompleted((run) => {
      completed.push(run);
    });
    now = at("2026-12-21T12:30:00.000Z"); // after the deadline: still allowed while open
    expect(canRerunSource(round, "routine-b", routinesFake.port.board(), now)).toBe(true);
    expect(canRerunSource(round, "routine-a", routinesFake.port.board(), now)).toBe(false);

    const rerun = await service.rerunSource(round.id, "routine-b");
    expect(routinesFake.fired).toHaveLength(1);
    const { requestId } = routinesFake.fired[0];
    expect(rerun.inputs[1]).toMatchObject({
      state: "expected",
      occurrenceId: null,
      rerun: { requestId, at: "2026-12-21T12:30:00.000Z" },
      previous: [{ occurrenceId: b.occurrenceId, state: "failed" }],
    });
    // Asked again while it is on its way: refused, nothing fired twice.
    await expect(service.rerunSource(round.id, "routine-b")).rejects.toThrow(
      "already running again",
    );
    // Its occurrence (manual.<requestId>) fills this source, and only this one.
    const [occurrence] = routinesFake.occurrences;
    await service.openRuns(rerunArrival(occurrence));
    await service.openRuns(rerunArrival(occurrence));
    await reply(service, rerunArrival(occurrence), "Stock, run again.");

    expect(steps.started).toHaveLength(1);
    expect(steps.started[0].prompt).toContain("Stock, run again.");
    expect(steps.started[0].prompt).not.toContain(b.occurrenceId);
    steps.end(steps.started[0].session.id, { status: "completed", text: "Combined." });
    await service.idle();
    const [done] = rounds(service);
    expect(done.inputs[1]).toMatchObject({
      state: "completed",
      occurrenceId: occurrence.id,
      trigger: "manual",
      afterDeadline: true,
    });
    expect(done.sessions).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(completed[0].emailKey).toBe(`workflow.${done.workflowId}.${done.id}`);
    expect(service.board().runs).toHaveLength(1);
    // Once the round has its replies, nothing more runs again.
    await expect(service.rerunSource(done.id, "routine-b")).rejects.toThrow("no longer waiting");
    expect(routinesFake.fired).toHaveLength(1);
  });

  it("records why the routine did not start, and offers Run again again", async () => {
    const routinesFake = fakeRoutines();
    const { service, round } = await failedStock(routinesFake);
    routinesFake.failNext("Routines are starting.");
    await expect(service.rerunSource(round.id, "routine-b")).rejects.toThrow(
      "Routines are starting.",
    );
    let [current] = rounds(service);
    expect(current.inputs[1].rerun?.error).toBe("Run again did not start: Routines are starting.");
    expect(canRerunSource(current, "routine-b", routinesFake.port.board(), now)).toBe(true);
    await service.rerunSource(round.id, "routine-b");
    [current] = rounds(service);
    expect(current.inputs[1].rerun?.error).toBeUndefined();
    expect(routinesFake.fired).toHaveLength(2);
  });

  it("refuses a double click while the routine is being fired", async () => {
    const routinesFake = fakeRoutines();
    const { service, round } = await failedStock(routinesFake);
    const release = routinesFake.holdNext();
    const first = service.rerunSource(round.id, "routine-b");
    await vi.waitFor(() => expect(routinesFake.fired).toHaveLength(1));
    await expect(service.rerunSource(round.id, "routine-b")).rejects.toThrow("just asked");
    release();
    await first;
    expect(routinesFake.fired).toHaveLength(1);
  });

  it("marks on start a Run again that never fired, and never fires it by itself", async () => {
    const routinesFake = fakeRoutines();
    const { service, store, round } = await failedStock(routinesFake);
    // A crash between the intent and the fire: the intent is on disk, no occurrence exists.
    await store.update((state) => {
      const input = state.runs[0].inputs[1];
      input.previous = [{ occurrenceId: input.occurrenceId ?? "", state: input.state }];
      input.occurrenceId = null;
      input.state = "expected";
      input.rerun = { requestId: "11111111-2222-4333-8444-555555555555", at: "x" };
    });
    await service.stop();
    const again = await setup({ routines: routinesFake.port });
    const [current] = rounds(again.service);
    expect(current.inputs[1].rerun?.error).toBe(RERUN_NOT_TRIGGERED);
    expect(routinesFake.fired).toEqual([]);
    expect(canRerunSource(current, "routine-b", routinesFake.port.board(), now)).toBe(true);
    expect(current.id).toBe(round.id);
  });

  it("never offers Run again while the routine's changed time is still to come: it runs once", async () => {
    const routinesFake = fakeRoutines();
    const { service, steps } = await setup({ routines: routinesFake.port });
    await activated(service);
    now = at("2026-12-21T10:00:00.000Z");
    const a = slot("routine-a", "2026-12-21 07:00");
    await service.openRuns(a);
    await reply(service, a, "Prices.");
    // Stock's time changes from 08:00 to 08:30 during the round; at 08:10 nothing ran yet.
    schedules["routine-b"] = { ...schedules["routine-b"], times: ["08:30"] };
    now = at("2026-12-21T11:10:00.000Z");
    await service.ownersChanged();
    const [round] = rounds(service);
    expect(canRerunSource(round, "routine-b", routinesFake.port.board(), now)).toBe(false);
    await expect(service.rerunSource(round.id, "routine-b")).rejects.toThrow("scheduled at 08:30");
    expect(routinesFake.fired).toEqual([]);
    // Its run at 08:30 fills the source: one run of the routine, one step.
    now = at("2026-12-21T11:30:00.000Z");
    const b = slot("routine-b", "2026-12-21 08:30");
    await service.openRuns(b);
    await reply(service, b, "Stock at 08:30.");
    expect(steps.started).toHaveLength(1);
    expect(rounds(service)[0].round?.extra).toEqual([]);
  });

  it("refuses Run again for a source that replied, one still running, or a round that is over", async () => {
    const routinesFake = fakeRoutines();
    const { service, round } = await failedStock(routinesFake);
    await expect(service.rerunSource(round.id, "routine-a")).rejects.toThrow(
      "already has its reply",
    );
    await expect(service.rerunSource(round.id, "routine-x")).rejects.toThrow("does not wait");
    await expect(service.rerunSource("nope", "routine-b")).rejects.toThrow("Unknown run");
    now = at("2026-12-21T12:30:00.000Z");
    await service.closeRound(round.id);
    await expect(service.rerunSource(round.id, "routine-b")).rejects.toThrow("no longer waiting");
    expect(routinesFake.fired).toEqual([]);

    // A source still running, or not due yet, on Tuesday's round.
    now = at("2026-12-22T10:00:00.000Z");
    const a = slot("routine-a", "2026-12-22 07:00");
    await service.openRuns(a);
    const [tuesday] = rounds(service);
    await expect(service.rerunSource(tuesday.id, "routine-a")).rejects.toThrow("still working");
    await expect(service.rerunSource(tuesday.id, "routine-b")).rejects.toThrow(
      "scheduled at 08:00",
    );
    // Its slot just passed: the scheduler may be firing it now.
    now = at("2026-12-22T11:01:00.000Z");
    await expect(service.rerunSource(tuesday.id, "routine-b")).rejects.toThrow("due now");
    routinesFake.occurrences.push({
      id: "approval",
      routineId: "routine-b",
      identity: `daily.${zone}.2026-12-22 08:00`,
      state: "awaiting-approval",
    } as Occurrence);
    now = at("2026-12-22T11:30:00.000Z");
    await expect(service.rerunSource(tuesday.id, "routine-b")).rejects.toThrow("approval");
    expect(routinesFake.fired).toEqual([]);
  });

  it("only records a Run again that arrives after the round was archived", async () => {
    const routinesFake = fakeRoutines();
    const { service, round } = await failedStock(routinesFake);
    const release = routinesFake.holdNext();
    const pending = service.rerunSource(round.id, "routine-b");
    await vi.waitFor(() => expect(routinesFake.fired).toHaveLength(1));
    now = at("2026-12-22T10:00:00.000Z");
    await service.tickRounds();
    release();
    await pending;
    const [occurrence] = routinesFake.occurrences;
    await service.openRuns(rerunArrival(occurrence));
    const monday = rounds(service).find((run) => run.id === round.id) as WorkflowRun;
    expect(monday.round?.status).toBe("archived");
    expect(monday.round?.extra).toMatchObject([{ occurrenceId: occurrence.id, why: "archived" }]);
    expect(monday.inputs[1].state).toBe("expected");
    // Tuesday's round is not filled by Monday's Run again either.
    const tuesday = rounds(service).find((run) => run.id !== round.id) as WorkflowRun;
    expect(tuesday.inputs[1].state).toBe("expected");
  });
});
