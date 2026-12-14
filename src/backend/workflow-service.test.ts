// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowBoard, WorkflowDefinition } from "../shared/workflows";
import { STALE_REVISION_MESSAGE, WorkflowService } from "./workflow-service";
import { WorkflowStore } from "./workflow-store";

let root: string;
let now: number;
let routines: Set<string>;
let bots: Set<string>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-workflow-service-"));
  now = Date.parse("2026-12-14T10:00:00.000Z");
  routines = new Set(["routine-1", "routine-2"]);
  bots = new Set(["writer", "editor"]);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup(options: { started?: boolean } = {}) {
  const store = new WorkflowStore(root);
  await store.load();
  const service = new WorkflowService(
    store,
    { routineExists: (id) => routines.has(id), botExists: (id) => bots.has(id) },
    { clock: () => now },
  );
  if (options.started !== false) await service.start();
  const boards: WorkflowBoard[] = [];
  service.onChanged((board) => boards.push(board));
  return { store, service, boards };
}

function definition(patch: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    input: { kind: "routine-result", routineId: "routine-1" },
    step: { kind: "ask-agent", botId: "writer", request: "Summarize WORKFLOW-SYNTH-9" },
    emailResult: false,
    ...patch,
  };
}

async function activated(service: WorkflowService, patch: Partial<WorkflowDefinition> = {}) {
  const saved = await service.save({ name: "After the survey", definition: definition(patch) });
  return service.activate(saved.id, saved.revision);
}

describe("WorkflowService definitions", () => {
  it("creates a workflow as a draft that is not active", async () => {
    const { service, boards, store } = await setup();
    const saved = await service.save({
      name: "  After the survey  ",
      definition: definition({
        step: { kind: "ask-agent", botId: "writer", request: "  Summarize it  " },
      }),
    });
    expect(saved).toMatchObject({
      name: "After the survey",
      revision: 1,
      active: null,
      paused: false,
      review: null,
      createdAt: "2026-12-14T10:00:00.000Z",
    });
    expect(saved.draft?.step.request).toBe("Summarize it");
    expect(boards).toHaveLength(1);
    expect(boards[0].workflows).toEqual([saved]);
    expect(service.board()).toEqual({ workflows: [saved], runs: [] });
    const persisted = JSON.parse(await readFile(store.path, "utf8"));
    expect(persisted).toMatchObject({ version: 1, workflows: [{ id: saved.id }], runs: [] });
  });

  it("saves an unfinished draft but refuses to activate it, with the reason", async () => {
    const { service } = await setup();
    const empty = definition({
      input: { kind: "routine-result", routineId: "" },
      step: { kind: "ask-agent", botId: "", request: "" },
    });
    const saved = await service.save({ name: "Unfinished", definition: empty });
    await expect(service.activate(saved.id, saved.revision)).rejects.toThrow("Choose the routine");

    const cases: [Partial<WorkflowDefinition>, string][] = [
      [{ input: { kind: "routine-result", routineId: "gone" } }, "routine this workflow uses no"],
      [{ step: { kind: "ask-agent", botId: "", request: "x" } }, "Choose the agent"],
      [{ step: { kind: "ask-agent", botId: "gone", request: "x" } }, "agent this workflow asks no"],
      [{ step: { kind: "ask-agent", botId: "writer", request: "   " } }, "Write what to ask"],
    ];
    let revision = saved.revision;
    for (const [patch, reason] of cases) {
      const next = await service.save({
        id: saved.id,
        expectedRevision: revision,
        name: "Unfinished",
        definition: definition(patch),
      });
      revision = next.revision;
      await expect(service.activate(saved.id, revision)).rejects.toThrow(reason);
      expect(service.get(saved.id)).toMatchObject({ active: null, revision });
    }
  });

  it("rejects invalid input before storing anything", async () => {
    const { service, boards } = await setup();
    await expect(service.save({ name: "   ", definition: definition() })).rejects.toThrow("name");
    await expect(service.save({ name: "x".repeat(121), definition: definition() })).rejects.toThrow(
      "too long",
    );
    await expect(
      service.save({ name: "A", definition: { ...definition(), emailResult: "yes" } as never }),
    ).rejects.toThrow("e-mail");
    await expect(
      service.save({
        name: "A",
        definition: { ...definition(), input: { kind: "webhook", routineId: "r" } } as never,
      }),
    ).rejects.toThrow("result of one routine");
    await expect(
      service.save({
        name: "A",
        definition: { ...definition(), step: { kind: "run-script" } } as never,
      }),
    ).rejects.toThrow("Ask the agent");
    await expect(
      service.save({ id: "some-id", name: "A", definition: definition() }),
    ).rejects.toThrow("revision");
    await expect(
      service.save({ id: "missing", expectedRevision: 1, name: "A", definition: definition() }),
    ).rejects.toThrow("Unknown workflow");
    expect(service.board().workflows).toEqual([]);
    expect(boards).toEqual([]);
  });

  it("freezes a version on activate and numbers the next one", async () => {
    const { service } = await setup();
    const first = await activated(service, { emailResult: true });
    expect(first).toMatchObject({
      draft: null,
      revision: 2,
      active: {
        number: 1,
        activatedAt: "2026-12-14T10:00:00.000Z",
        emailResult: true,
        input: { routineId: "routine-1" },
        step: { botId: "writer", request: "Summarize WORKFLOW-SYNTH-9" },
      },
    });

    now += 60_000;
    const edited = await service.save({
      id: first.id,
      expectedRevision: first.revision,
      name: "After the survey",
      definition: definition({
        step: { kind: "ask-agent", botId: "editor", request: "Rewrite it" },
        emailResult: true,
      }),
    });
    // The active version keeps running exactly as activated while the draft waits.
    expect(edited.active).toEqual(first.active);
    expect(edited.draft?.step).toEqual({
      kind: "ask-agent",
      botId: "editor",
      request: "Rewrite it",
    });

    const second = await service.activate(edited.id, edited.revision);
    expect(second.draft).toBeNull();
    expect(second.active).toMatchObject({
      number: 2,
      activatedAt: "2026-12-14T10:01:00.000Z",
      step: { botId: "editor", request: "Rewrite it" },
    });
    await expect(service.activate(second.id, second.revision)).rejects.toThrow("no changes");
  });

  it("makes a change of the e-mail option a draft that needs activating again", async () => {
    const { service } = await setup();
    const first = await activated(service);
    const edited = await service.save({
      id: first.id,
      expectedRevision: first.revision,
      name: first.name,
      definition: definition({ emailResult: true }),
    });
    expect(edited.active?.emailResult).toBe(false);
    expect(edited.draft?.emailResult).toBe(true);
    const second = await service.activate(edited.id, edited.revision);
    expect(second.active).toMatchObject({ number: 2, emailResult: true });
  });

  it("keeps no draft when what is saved is what already runs", async () => {
    const { service } = await setup();
    const first = await activated(service);
    const renamed = await service.save({
      id: first.id,
      expectedRevision: first.revision,
      name: "Renamed",
      definition: definition(),
    });
    expect(renamed).toMatchObject({ name: "Renamed", draft: null, revision: 3 });
    expect(renamed.active).toEqual(first.active);
  });

  it("rejects a stale revision on save and on activate", async () => {
    const { service } = await setup();
    const saved = await service.save({ name: "After the survey", definition: definition() });
    const newer = await service.save({
      id: saved.id,
      expectedRevision: saved.revision,
      name: "Newer",
      definition: definition(),
    });
    await expect(
      service.save({
        id: saved.id,
        expectedRevision: saved.revision,
        name: "Stale",
        definition: definition(),
      }),
    ).rejects.toThrow(STALE_REVISION_MESSAGE);
    await expect(service.activate(saved.id, saved.revision)).rejects.toThrow(
      STALE_REVISION_MESSAGE,
    );
    expect(service.get(saved.id)).toEqual(newer);
  });

  it("discards a draft and leaves the active version", async () => {
    const { service } = await setup();
    const draftOnly = await service.save({ name: "Never activated", definition: definition() });
    await expect(service.discardDraft(draftOnly.id)).rejects.toThrow("Remove it instead");

    const first = await activated(service);
    const edited = await service.save({
      id: first.id,
      expectedRevision: first.revision,
      name: first.name,
      definition: definition({ emailResult: true }),
    });
    const discarded = await service.discardDraft(edited.id);
    expect(discarded.draft).toBeNull();
    expect(discarded.active).toEqual(first.active);
    expect(discarded.revision).toBe(edited.revision + 1);
  });

  it("pauses and resumes an activated workflow, and activating resumes it", async () => {
    const { service } = await setup();
    const draftOnly = await service.save({ name: "Never activated", definition: definition() });
    await expect(service.setPaused(draftOnly.id, true)).rejects.toThrow("Activate this workflow");

    const first = await activated(service);
    const paused = await service.setPaused(first.id, true);
    expect(paused).toMatchObject({ paused: true, revision: first.revision + 1 });
    expect(paused.active).toEqual(first.active);
    // The same value again changes nothing.
    expect((await service.setPaused(first.id, true)).revision).toBe(paused.revision);
    expect((await service.setPaused(first.id, false)).paused).toBe(false);

    const repaused = await service.setPaused(first.id, true);
    const edited = await service.save({
      id: first.id,
      expectedRevision: repaused.revision,
      name: first.name,
      definition: definition({ emailResult: true }),
    });
    expect(edited.paused).toBe(true);
    expect((await service.activate(edited.id, edited.revision)).paused).toBe(false);
  });

  it("removes a workflow and returns the board", async () => {
    const { service, boards } = await setup();
    const first = await activated(service);
    const kept = await service.save({ name: "Kept", definition: definition() });
    const board = await service.remove(first.id);
    expect(board.workflows.map((workflow) => workflow.id)).toEqual([kept.id]);
    expect(boards.at(-1)).toEqual(board);
    await expect(service.remove(first.id)).rejects.toThrow("Unknown workflow");
  });

  it("lists the newest workflow first", async () => {
    const { service } = await setup();
    const older = await service.save({ name: "Older", definition: definition() });
    now += 1_000;
    const newer = await service.save({ name: "Newer", definition: definition() });
    expect(service.board().workflows.map((workflow) => workflow.id)).toEqual([newer.id, older.id]);
  });

  it("does not retry a step yet", async () => {
    const { service } = await setup();
    await expect(service.retryStep("run-1")).rejects.toThrow("cannot be retried");
  });
});

describe("WorkflowService review", () => {
  it("asks for review when the observed routine is deleted, until a valid version is activated", async () => {
    const { service, boards } = await setup();
    const first = await activated(service);
    boards.length = 0;

    await service.ownersChanged();
    expect(boards).toEqual([]);

    routines.delete("routine-1");
    now += 5_000;
    await service.ownersChanged();
    const reviewed = service.get(first.id);
    expect(reviewed?.review).toEqual({
      reason: "routine-deleted",
      at: "2026-12-14T10:00:05.000Z",
    });
    // Not an edit: an editor open on the workflow can still save.
    expect(reviewed?.revision).toBe(first.revision);
    expect(reviewed?.active).toEqual(first.active);
    expect(boards).toHaveLength(1);

    // Again with nothing new: no write, no event, same time.
    now += 5_000;
    await service.ownersChanged();
    expect(boards).toHaveLength(1);
    expect(service.get(first.id)?.review?.at).toBe("2026-12-14T10:00:05.000Z");

    // A valid draft alone does not clear it: the active version still names the deleted routine.
    const fixed = await service.save({
      id: first.id,
      expectedRevision: first.revision,
      name: first.name,
      definition: definition({ input: { kind: "routine-result", routineId: "routine-2" } }),
    });
    expect(fixed.review?.reason).toBe("routine-deleted");
    const reactivated = await service.activate(fixed.id, fixed.revision);
    expect(reactivated.review).toBeNull();
    expect(reactivated.active).toMatchObject({ number: 2, input: { routineId: "routine-2" } });
  });

  it("asks for review when the step agent is deleted, in the active version or in the draft", async () => {
    const { service } = await setup();
    const active = await activated(service);
    const drafted = await activated(service, {
      step: { kind: "ask-agent", botId: "editor", request: "Keep" },
    });
    const withDraft = await service.save({
      id: drafted.id,
      expectedRevision: drafted.revision,
      name: drafted.name,
      definition: definition(),
    });
    const untouched = await activated(service, {
      input: { kind: "routine-result", routineId: "routine-2" },
      step: { kind: "ask-agent", botId: "editor", request: "Other" },
    });

    bots.delete("writer");
    await service.ownersChanged();
    expect(service.get(active.id)?.review?.reason).toBe("agent-deleted");
    expect(service.get(withDraft.id)?.review?.reason).toBe("agent-deleted");
    expect(service.get(untouched.id)?.review).toBeNull();

    // Dropping the draft that named the deleted agent ends the review.
    expect((await service.discardDraft(withDraft.id)).review).toBeNull();
    // A workflow in review cannot be activated while its agent is still missing.
    const stuck = service.get(active.id);
    await expect(
      service
        .save({
          id: active.id,
          expectedRevision: stuck?.revision,
          name: active.name,
          definition: definition({ emailResult: true }),
        })
        .then((saved) => service.activate(saved.id, saved.revision)),
    ).rejects.toThrow("agent this workflow asks no longer exists");
    expect(service.get(active.id)?.review?.reason).toBe("agent-deleted");
  });

  it("reviews nothing before start, when the agent list is not loaded yet", async () => {
    const seeded = await setup();
    const first = await activated(seeded.service);

    bots.clear();
    const { service, boards, store } = await setup({ started: false });
    const write = vi.spyOn(store, "update");
    await service.ownersChanged();
    expect(service.get(first.id)?.review).toBeNull();
    expect(write).not.toHaveBeenCalled();
    expect(boards).toEqual([]);

    // Once the agents loaded, what was deleted while the app was closed shows.
    await service.start();
    expect(service.get(first.id)?.review?.reason).toBe("agent-deleted");
    expect(boards).toHaveLength(1);

    bots.add("writer");
    await service.ownersChanged();
    expect(service.get(first.id)?.review).toBeNull();
  });
});
