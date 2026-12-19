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
  inputs: [{ kind: "routine-result", routineId: "routine-1" }],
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
    inputs: [
      {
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
    ],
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

const DEFINITION_ONLY = {
  inputs: [{ kind: "routine-result" as const, routineId: "routine-1" }],
  step: VERSION.step,
  emailResult: true,
};

/** A workflow as a version 1 file stored it: one `input`. */
function v1Workflow() {
  const { inputs: _active, ...active } = VERSION;
  return {
    ...WORKFLOW,
    draft: {
      input: { kind: "routine-result", routineId: "routine-1" },
      step: VERSION.step,
      emailResult: false,
    },
    active: { ...active, input: { kind: "routine-result", routineId: "routine-1" } },
  };
}

/** A run as a version 1 file stored it. */
function v1Run(id: string) {
  const { inputs, version, ...rest } = run(id, "completed");
  const { inputs: _versionInputs, ...versionRest } = version;
  return {
    ...rest,
    version: { ...versionRest, input: { kind: "routine-result", routineId: "routine-1" } },
    input: inputs[0],
  };
}

describe("WorkflowStore", () => {
  it("writes workflows.json atomically with mode 0600", async () => {
    const store = new WorkflowStore(root);
    await store.load();
    expect(store.state).toEqual({ version: 2, workflows: [], runs: [] });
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
      { version: 2, workflows: [1], runs: [] },
      { version: 2, workflows: [{ ...WORKFLOW, paused: "no" }], runs: [] },
      { version: 2, workflows: [{ ...WORKFLOW, active: { ...VERSION, number: 0 } }], runs: [] },
      { version: 2, workflows: [], runs: [{ ...run("run-1", "queued"), step: { state: "odd" } }] },
      { version: 2, workflows: [{ ...WORKFLOW, active: { ...VERSION, inputs: [] } }], runs: [] },
      { version: 2, workflows: [], runs: [{ ...run("run-1", "queued"), inputs: [] }] },
      {
        version: 2,
        workflows: [{ ...WORKFLOW, active: { ...VERSION, round: { zone: 1, deadline: "09:00" } } }],
        runs: [],
      },
      // Only a round has a source still expected, and a round must be whole.
      {
        version: 2,
        workflows: [],
        runs: [
          {
            ...run("run-1", "queued"),
            inputs: [
              { ...run("run-1", "queued").inputs[0], occurrenceId: null, state: "expected" },
            ],
          },
        ],
      },
      {
        version: 2,
        workflows: [],
        runs: [{ ...run("run-1", "queued"), round: { date: "2026-12-14", status: "odd" } }],
      },
      // A version 1 file that is corrupt stays corrupt once read as version 2.
      { version: 1, workflows: [1], runs: [] },
      { version: 1, workflows: [{ ...v1Workflow(), paused: "no" }], runs: [] },
      { version: 1, workflows: [], runs: [{ ...v1Run("run-1"), input: { state: "odd" } }] },
      { version: 3, workflows: [], runs: [] },
    ]) {
      const serialized = JSON.stringify(content);
      await writeFile(path, serialized);
      await expect(new WorkflowStore(root).load()).rejects.toThrow("corrupt or from a newer");
      expect(await readFile(path, "utf8")).toBe(serialized);
    }
  });

  it("reads a version 1 file as one input each, and writes it as version 2 on the next change", async () => {
    const path = join(root, "workflows.json");
    const v1 = {
      version: 1,
      workflows: [v1Workflow()],
      runs: [v1Run("run-1")],
      prunedThrough: STAMP,
    };
    const serialized = `${JSON.stringify(v1, null, 2)}\n`;
    await writeFile(path, serialized);
    const store = new WorkflowStore(root);
    await store.load();
    expect(store.state).toEqual({
      version: 2,
      workflows: [{ ...WORKFLOW, draft: { ...DEFINITION_ONLY, emailResult: false } }],
      runs: [run("run-1", "completed")],
      prunedThrough: STAMP,
    });
    // Reading alone writes nothing.
    expect(await readFile(path, "utf8")).toBe(serialized);
    await store.update(() => undefined);
    const persisted = JSON.parse(await readFile(path, "utf8"));
    expect(persisted.version).toBe(2);
    expect(persisted.workflows[0].active.inputs).toEqual([
      { kind: "routine-result", routineId: "routine-1" },
    ]);
    expect(persisted.workflows[0].active.input).toBeUndefined();
    expect(persisted.runs[0].inputs[0]).toMatchObject({
      routineId: "routine-1",
      state: "completed",
    });
    expect(persisted.runs[0].version.inputs).toHaveLength(1);
    expect(persisted.runs[0].input).toBeUndefined();
    const reopened = new WorkflowStore(root);
    await reopened.load();
    expect(reopened.state).toEqual(store.state);
  });

  it("keeps a workflow's inputs and round settings", async () => {
    const store = new WorkflowStore(root);
    await store.load();
    const twoInputs: Workflow = {
      ...WORKFLOW,
      draft: {
        inputs: [
          { kind: "routine-result", routineId: "routine-1" },
          { kind: "routine-result", routineId: "routine-2" },
        ],
        step: VERSION.step,
        emailResult: false,
        round: { zone: "America/Sao_Paulo", deadline: "09:00" },
      },
    };
    await store.update((state) => {
      state.workflows.push(structuredClone(twoInputs));
    });
    const reopened = new WorkflowStore(root);
    await reopened.load();
    expect(reopened.state.workflows).toEqual([twoInputs]);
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
