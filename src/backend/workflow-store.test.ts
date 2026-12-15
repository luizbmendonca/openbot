// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StepState, Workflow, WorkflowRun, WorkflowVersion } from "../shared/workflows";
import { STEP_RESTART_REASON, WorkflowStore } from "./workflow-store";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-workflow-store-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const STAMP = "2026-12-14T00:00:00.000Z";

const VERSION: WorkflowVersion = {
  input: { kind: "routine-result", routineId: "routine-1" },
  step: { kind: "ask-agent", botId: "writer", request: "Summarize WORKFLOW-SYNTH-3" },
  emailResult: true,
  number: 1,
  activatedAt: STAMP,
};

const WORKFLOW: Workflow = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "After the survey",
  revision: 2,
  draft: null,
  active: VERSION,
  paused: false,
  review: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

function run(id: string, state: StepState): WorkflowRun {
  const working = state === "starting" || state === "running";
  return {
    id,
    workflowId: WORKFLOW.id,
    workflowName: WORKFLOW.name,
    version: VERSION,
    sourceKey: `routine.routine-1.${id}`,
    input: {
      routineId: "routine-1",
      routineName: "Survey",
      occurrenceId: id,
      trigger: "manual",
      botId: "chief",
      state: "completed",
      openedAt: STAMP,
      endedAt: STAMP,
      text: "reply",
    },
    step: {
      botId: "writer",
      state,
      attempt: 1,
      sessionId: `session-${id}`,
      threadId: working ? "thread-1" : null,
      queuedAt: STAMP,
      startedAt: STAMP,
    },
    sessions: [
      {
        id: `session-${id}`,
        runId: id,
        workflowId: WORKFLOW.id,
        botId: "writer",
        attempt: 1,
        title: "After the survey",
        status: working ? "running" : "completed",
        createdAt: STAMP,
      },
    ],
    result: null,
    emailKey: `workflow.${WORKFLOW.id}.${id}`,
    createdAt: STAMP,
  };
}

describe("WorkflowStore", () => {
  it("writes workflows.json atomically with mode 0600", async () => {
    const store = new WorkflowStore(root);
    await store.load();
    expect(store.state).toEqual({ version: 1, workflows: [], runs: [] });
    await store.update((state) => {
      state.workflows.push(structuredClone(WORKFLOW));
      state.runs.push(run("run-1", "completed"));
    });
    expect(store.path).toBe(join(root, "workflows.json"));
    expect((await stat(store.path)).mode & 0o777).toBe(0o600);
    expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    const reopened = new WorkflowStore(root);
    await reopened.load();
    expect(reopened.state.workflows).toEqual([WORKFLOW]);
    expect(reopened.state.runs).toEqual([run("run-1", "completed")]);
  });

  it("refuses a corrupt file or a newer version instead of overwriting it", async () => {
    const path = join(root, "workflows.json");
    for (const content of [
      { version: 1, workflows: [1], runs: [] },
      { version: 1, workflows: [{ ...WORKFLOW, paused: "no" }], runs: [] },
      { version: 1, workflows: [{ ...WORKFLOW, active: { ...VERSION, number: 0 } }], runs: [] },
      { version: 1, workflows: [], runs: [{ ...run("run-1", "queued"), step: { state: "odd" } }] },
      { version: 2, workflows: [], runs: [] },
    ]) {
      const serialized = JSON.stringify(content);
      await writeFile(path, serialized);
      await expect(new WorkflowStore(root).load()).rejects.toThrow("corrupt or from a newer");
      expect(await readFile(path, "utf8")).toBe(serialized);
    }
  });

  it("rolls back a change that throws and keeps serving updates", async () => {
    const store = new WorkflowStore(root);
    await store.load();
    await expect(
      store.update((state) => {
        state.workflows.push(structuredClone(WORKFLOW));
        throw new Error("synthetic");
      }),
    ).rejects.toThrow("synthetic");
    expect(store.state.workflows).toEqual([]);
    await store.update((state) => {
      state.workflows.push(structuredClone(WORKFLOW));
    });
    expect(store.state.workflows).toHaveLength(1);
  });

  it("keeps a change in memory only when persist says so", async () => {
    const store = new WorkflowStore(root);
    await store.load();
    await store.update(
      (state) => {
        state.workflows.push(structuredClone(WORKFLOW));
        return false;
      },
      (changed) => changed,
    );
    expect(store.state.workflows).toHaveLength(1);
    await expect(stat(store.path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("turns a step that was starting or running into interrupted on load", async () => {
    const store = new WorkflowStore(root);
    await store.load();
    await store.update((state) => {
      state.workflows.push(structuredClone(WORKFLOW));
      state.runs.push(
        run("run-starting", "starting"),
        run("run-running", "running"),
        run("run-queued", "queued"),
        run("run-done", "completed"),
      );
    });
    const reopened = new WorkflowStore(root);
    await reopened.load();
    const [starting, running, queued, done] = reopened.state.runs;
    for (const interrupted of [starting, running]) {
      expect(interrupted.step).toMatchObject({
        state: "interrupted",
        reason: STEP_RESTART_REASON,
        threadId: null,
        attempt: 1,
      });
      expect(interrupted.step.endedAt).toEqual(expect.any(String));
      expect(interrupted.sessions[0]).toMatchObject({ status: "interrupted" });
      expect(interrupted.sessions[0].finishedAt).toEqual(expect.any(String));
      expect(interrupted.result).toBeNull();
    }
    // A queued step resumes later, and a finished one is left as it ended.
    expect(queued).toEqual(run("run-queued", "queued"));
    expect(done).toEqual(run("run-done", "completed"));
    const persisted = JSON.parse(await readFile(store.path, "utf8"));
    expect(persisted.runs.map((stored: WorkflowRun) => stored.step.state)).toEqual([
      "interrupted",
      "interrupted",
      "queued",
      "completed",
    ]);
  });
});
