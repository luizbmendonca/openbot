// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../shared/ipc";
import type { WorkflowDefinition } from "../shared/workflows";
import { registerWorkflowHandlers, type WorkflowIpcDependencies } from "./workflow-ipc";

const DEFINITION: WorkflowDefinition = {
  inputs: [{ kind: "routine-result", routineId: "routine-1" }],
  step: { kind: "ask-agent", botId: "writer", request: "Summarize" },
  emailResult: false,
};

function setup() {
  const handlers = new Map<string, (...arguments_: unknown[]) => unknown>();
  const service = {
    board: vi.fn(() => ({ workflows: [], runs: [] })),
    save: vi.fn(async () => ({ id: "w1" })),
    activate: vi.fn(async () => ({ id: "w1" })),
    discardDraft: vi.fn(async () => ({ id: "w1" })),
    setPaused: vi.fn(async () => ({ id: "w1" })),
    remove: vi.fn(async () => ({ workflows: [], runs: [] })),
    retryStep: vi.fn(async () => ({ id: "run-1" })),
    stopStep: vi.fn(async () => ({ id: "run-1" })),
    closeRound: vi.fn(async () => ({ id: "run-1" })),
    rerunSource: vi.fn(async () => ({ id: "run-1" })),
    continuePartial: vi.fn(async () => ({ id: "run-1" })),
  };
  const session = vi.fn(async (sessionId: string) => ({
    botId: "writer",
    threadId: null,
    activeTurnId: null,
    revision: 1,
    messages: [],
    sessionId,
  }));
  registerWorkflowHandlers({
    handle: (channel, handler) => handlers.set(channel, handler),
    service: service as unknown as WorkflowIpcDependencies["service"],
    session: session as unknown as WorkflowIpcDependencies["session"],
  });
  const call = (channel: string, ...arguments_: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return Promise.resolve().then(() => handler(...arguments_));
  };
  return { handlers, service, session, call };
}

describe("workflow IPC handlers", () => {
  it("registers every workflow channel", () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(
      [
        IPC_CHANNELS.workflowsBoard,
        IPC_CHANNELS.workflowsSave,
        IPC_CHANNELS.workflowsActivate,
        IPC_CHANNELS.workflowsDiscardDraft,
        IPC_CHANNELS.workflowsSetPaused,
        IPC_CHANNELS.workflowsRemove,
        IPC_CHANNELS.workflowsRetryStep,
        IPC_CHANNELS.workflowsStopStep,
        IPC_CHANNELS.workflowsCloseRound,
        IPC_CHANNELS.workflowsRerunSource,
        IPC_CHANNELS.workflowsContinuePartial,
        IPC_CHANNELS.workflowsSession,
      ].sort(),
    );
    expect(IPC_CHANNELS.workflowsDiscardDraft).toBe("workflows:discard-draft");
  });

  it("passes a new and an existing workflow to save", async () => {
    const { call, service } = setup();
    await call(IPC_CHANNELS.workflowsSave, { name: "A", definition: DEFINITION, extra: 1 });
    expect(service.save).toHaveBeenLastCalledWith({ name: "A", definition: DEFINITION });
    await call(IPC_CHANNELS.workflowsSave, {
      id: "w1",
      name: "A",
      definition: DEFINITION,
      expectedRevision: 3,
    });
    expect(service.save).toHaveBeenLastCalledWith({
      id: "w1",
      name: "A",
      definition: DEFINITION,
      expectedRevision: 3,
    });
  });

  it("rejects a malformed save before reaching the service", async () => {
    const { call, service } = setup();
    for (const bad of [
      null,
      "workflow",
      [],
      { name: "A" },
      { name: "A", definition: [] },
      { id: 7, name: "A", definition: DEFINITION, expectedRevision: 1 },
      { id: "w1", name: "A", definition: DEFINITION },
      { id: "w1", name: "A", definition: DEFINITION, expectedRevision: "1" },
      { id: "w1", name: "A", definition: DEFINITION, expectedRevision: 1.5 },
    ]) {
      await expect(call(IPC_CHANNELS.workflowsSave, bad)).rejects.toThrow();
    }
    expect(service.save).not.toHaveBeenCalled();
  });

  it("validates ids, revisions and the pause flag", async () => {
    const { call, service, session } = setup();
    await call(IPC_CHANNELS.workflowsBoard);
    expect(service.board).toHaveBeenCalledTimes(1);
    await call(IPC_CHANNELS.workflowsActivate, "w1", 2);
    expect(service.activate).toHaveBeenCalledWith("w1", 2);
    await call(IPC_CHANNELS.workflowsDiscardDraft, "w1");
    expect(service.discardDraft).toHaveBeenCalledWith("w1");
    await call(IPC_CHANNELS.workflowsSetPaused, "w1", true);
    expect(service.setPaused).toHaveBeenCalledWith("w1", true);
    await call(IPC_CHANNELS.workflowsRemove, "w1");
    expect(service.remove).toHaveBeenCalledWith("w1");
    await call(IPC_CHANNELS.workflowsRetryStep, "run-1");
    expect(service.retryStep).toHaveBeenCalledWith("run-1");
    await call(IPC_CHANNELS.workflowsStopStep, "run-1");
    expect(service.stopStep).toHaveBeenCalledWith("run-1");
    expect(IPC_CHANNELS.workflowsStopStep).toBe("workflows:stop-step");
    await expect(call(IPC_CHANNELS.workflowsStopStep, 7)).rejects.toThrow("runId");
    await expect(call(IPC_CHANNELS.workflowsStopStep, "")).rejects.toThrow("runId");
    expect(service.stopStep).toHaveBeenCalledTimes(1);
    await call(IPC_CHANNELS.workflowsCloseRound, "run-1");
    expect(service.closeRound).toHaveBeenCalledWith("run-1");
    expect(IPC_CHANNELS.workflowsCloseRound).toBe("workflows:close-round");
    await expect(call(IPC_CHANNELS.workflowsCloseRound, null)).rejects.toThrow("runId");
    expect(service.closeRound).toHaveBeenCalledTimes(1);
    await call(IPC_CHANNELS.workflowsRerunSource, "run-1", "routine-2");
    expect(service.rerunSource).toHaveBeenCalledWith("run-1", "routine-2");
    expect(IPC_CHANNELS.workflowsRerunSource).toBe("workflows:rerun-source");
    await expect(call(IPC_CHANNELS.workflowsRerunSource, "run-1")).rejects.toThrow("routineId");
    await expect(call(IPC_CHANNELS.workflowsRerunSource, 1, "routine-2")).rejects.toThrow("runId");
    expect(service.rerunSource).toHaveBeenCalledTimes(1);
    await call(IPC_CHANNELS.workflowsContinuePartial, "run-1", "routine-2");
    expect(service.continuePartial).toHaveBeenLastCalledWith("run-1", "routine-2");
    await call(IPC_CHANNELS.workflowsContinuePartial, "run-1");
    expect(service.continuePartial).toHaveBeenLastCalledWith("run-1", undefined);
    expect(IPC_CHANNELS.workflowsContinuePartial).toBe("workflows:continue-partial");
    await expect(call(IPC_CHANNELS.workflowsContinuePartial, "run-1", null)).rejects.toThrow(
      "routineId",
    );
    await expect(call(IPC_CHANNELS.workflowsContinuePartial, 3)).rejects.toThrow("runId");
    expect(service.continuePartial).toHaveBeenCalledTimes(2);
    await expect(call(IPC_CHANNELS.workflowsSession, "session-1")).resolves.toMatchObject({
      sessionId: "session-1",
    });

    await expect(call(IPC_CHANNELS.workflowsActivate, "w1")).rejects.toThrow("expectedRevision");
    await expect(call(IPC_CHANNELS.workflowsActivate, "w1", "2")).rejects.toThrow(
      "expectedRevision",
    );
    await expect(call(IPC_CHANNELS.workflowsActivate, "", 2)).rejects.toThrow("workflowId");
    await expect(call(IPC_CHANNELS.workflowsDiscardDraft, { id: "w1" })).rejects.toThrow(
      "workflowId",
    );
    await expect(call(IPC_CHANNELS.workflowsSetPaused, "w1", "yes")).rejects.toThrow("paused");
    await expect(call(IPC_CHANNELS.workflowsSetPaused, 4, true)).rejects.toThrow("workflowId");
    await expect(call(IPC_CHANNELS.workflowsRemove, "x".repeat(500))).rejects.toThrow("workflowId");
    await expect(call(IPC_CHANNELS.workflowsRetryStep, null)).rejects.toThrow("runId");
    await expect(call(IPC_CHANNELS.workflowsSession, "")).rejects.toThrow("sessionId");
    expect(service.activate).toHaveBeenCalledTimes(1);
    expect(service.discardDraft).toHaveBeenCalledTimes(1);
    expect(service.setPaused).toHaveBeenCalledTimes(1);
    expect(service.remove).toHaveBeenCalledTimes(1);
    expect(service.retryStep).toHaveBeenCalledTimes(1);
    expect(session).toHaveBeenCalledTimes(1);
  });
});
