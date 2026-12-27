// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  StepState,
  Workflow,
  WorkflowResearchLink,
  WorkflowRun,
  WorkflowRunInput,
  WorkflowVersion,
} from "../shared/workflows";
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

const LINK: WorkflowResearchLink = {
  runId: "research-1",
  question: "Which suppliers raised prices?",
  status: "partial",
  answer: { state: "completed", turnId: "turn-2", messageId: "message-2", text: "Two did." },
  result: "Delegated research: Which suppliers raised prices?",
};

/** A run whose input rests on a delegated research. */
function withResearch(patch: Partial<WorkflowRunInput>): WorkflowRun {
  const base = run("run-1", "pending");
  return { ...base, inputs: [{ ...base.inputs[0], research: [LINK], ...patch }] };
}

describe("WorkflowStore", () => {
  it("writes workflows.json atomically with mode 0600", async () => {
    const store = new WorkflowStore(root);
    await store.load();
    expect(store.state).toEqual({ version: 3, workflows: [], runs: [] });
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
      // A run waits for the routines of its version, in the same order.
      {
        version: 2,
        workflows: [],
        runs: [
          {
            ...run("run-1", "queued"),
            inputs: [{ ...run("run-1", "queued").inputs[0], routineId: "routine-2" }],
          },
        ],
      },
      {
        version: 2,
        workflows: [],
        runs: [
          {
            ...run("run-1", "queued"),
            inputs: [run("run-1", "queued").inputs[0], run("run-1", "queued").inputs[0]],
          },
        ],
      },
      {
        version: 3,
        workflows: [],
        runs: [{ ...run("run-1", "queued"), step: { ...run("run-1", "queued").step, phase: "x" } }],
      },
      {
        version: 3,
        workflows: [],
        runs: [withResearch({ research: [{ ...LINK, status: "odd" as never }] })],
      },
      { version: 3, workflows: [], runs: [withResearch({ partial: "maybe" as never })] },
      {
        version: 3,
        workflows: [],
        runs: [withResearch({ research: [{ ...LINK, answer: { state: "odd" as never } }] })],
      },
      // A version 1 file that is corrupt stays corrupt once read as version 3.
      { version: 1, workflows: [1], runs: [] },
      { version: 1, workflows: [{ ...v1Workflow(), paused: "no" }], runs: [] },
      { version: 1, workflows: [], runs: [{ ...v1Run("run-1"), input: { state: "odd" } }] },
      { version: 4, workflows: [], runs: [] },
    ]) {
      const serialized = JSON.stringify(content);
      await writeFile(path, serialized);
      await expect(new WorkflowStore(root).load()).rejects.toThrow("corrupt or from a newer");
      expect(await readFile(path, "utf8")).toBe(serialized);
    }
  });

  it("reads a version 1 file as one input each, and writes it as version 3 on the next change", async () => {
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
      version: 3,
      workflows: [{ ...WORKFLOW, draft: { ...DEFINITION_ONLY, emailResult: false } }],
      runs: [run("run-1", "completed")],
      prunedThrough: STAMP,
    });
    // Reading alone writes nothing.
    expect(await readFile(path, "utf8")).toBe(serialized);
    await store.update(() => undefined);
    const persisted = JSON.parse(await readFile(path, "utf8"));
    expect(persisted.version).toBe(3);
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

  it("reads a version 2 file as it is, a run that already asked for review included", async () => {
    const path = join(root, "workflows.json");
    const legacy = run("run-1", "pending");
    legacy.inputs[0] = {
      ...legacy.inputs[0],
      state: "needs-review",
      reason: "The routine's agent delegated a research in this turn.",
      whoActs: "You: read the research result in the agent's conversation.",
    };
    await writeFile(path, JSON.stringify({ version: 2, workflows: [WORKFLOW], runs: [legacy] }));
    const store = new WorkflowStore(root);
    await store.load();
    expect(store.state).toEqual({ version: 3, workflows: [WORKFLOW], runs: [legacy] });
    await store.update(() => undefined);
    expect(JSON.parse(await readFile(path, "utf8")).version).toBe(3);
  });

  it("keeps what a run waits for, and a step waiting for its research on load", async () => {
    const waiting = run("run-2", "waiting-research");
    waiting.sessions[0] = { ...waiting.sessions[0], note: "I asked.", research: [LINK] };
    const answering = run("run-3", "needs-review");
    answering.step = { ...answering.step, phase: "answer", partial: "offered" };
    answering.sessions.push({ ...answering.sessions[0], id: "run-3-answer", kind: "answer" });
    const runs = [
      withResearch({
        state: "needs-review",
        partial: "offered",
        previous: [{ occurrenceId: "before", state: "failed", researchRunIds: ["research-0"] }],
      }),
      waiting,
      answering,
    ];
    const store = new WorkflowStore(root);
    await store.load();
    await store.update((state) => {
      state.runs.push(...structuredClone(runs));
    });
    const reopened = new WorkflowStore(root);
    await reopened.load();
    expect(reopened.state.runs).toEqual(runs);
  });

  it("drops a stray single input next to the list of inputs, in any version", async () => {
    const path = join(root, "workflows.json");
    const stray = { kind: "routine-result", routineId: "routine-9" };
    for (const version of [1, 2, 3]) {
      await writeFile(
        path,
        JSON.stringify({
          version,
          workflows: [{ ...WORKFLOW, active: { ...VERSION, input: stray } }],
          runs: [{ ...run("run-1", "completed"), input: stray }],
        }),
      );
      const store = new WorkflowStore(root);
      await store.load();
      expect(store.state.workflows).toEqual([WORKFLOW]);
      expect(store.state.runs).toEqual([run("run-1", "completed")]);
    }
  });

  it("reads round settings it cannot use, and the newer reasons, for the service to review", async () => {
    const path = join(root, "workflows.json");
    const broken: Workflow = {
      ...WORKFLOW,
      active: {
        ...VERSION,
        inputs: [
          { kind: "routine-result", routineId: "routine-1" },
          { kind: "routine-result", routineId: "routine-2" },
        ],
        round: { zone: "Nowhere/Zone", deadline: "nope" },
      },
      review: { reason: "rounds-blocked", at: STAMP },
    };
    const extra = {
      routineId: "routine-1",
      occurrenceId: "occurrence-2",
      identity: "daily.UTC.2026-12-15 07:00",
      trigger: "schedule",
      at: STAMP,
      why: "other-slot",
    };
    const round = {
      ...run("run-1", "completed"),
      round: {
        date: "2026-12-14",
        zone: "UTC",
        opensAt: STAMP,
        deadlineAt: STAMP,
        cutAt: null,
        status: "archived",
        extra: [extra],
      },
    };
    await writeFile(path, JSON.stringify({ version: 2, workflows: [broken], runs: [round] }));
    const store = new WorkflowStore(root);
    await store.load();
    expect(store.state.workflows).toEqual([broken]);
    expect(store.state.runs[0].round?.extra).toEqual([extra]);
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
