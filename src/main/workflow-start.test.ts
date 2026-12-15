// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { WorkflowStartGate } from "./workflow-start";

describe("WorkflowStartGate", () => {
  it("reviews nothing and starts nothing while the agents are not loaded", async () => {
    const start = vi.fn(async () => undefined);
    const ownersChanged = vi.fn(async () => undefined);
    const gate = new WorkflowStartGate({ start, ownersChanged });

    // Agent initialization failed: only owner changes arrive (an empty agent list).
    await gate.ownersChanged();
    await gate.ownersChanged();

    expect(gate.started).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(ownersChanged).not.toHaveBeenCalled();
  });

  it("starts once when the agents load, also after a failed first load, then reviews changes", async () => {
    const start = vi.fn(async () => undefined);
    const ownersChanged = vi.fn(async () => undefined);
    const gate = new WorkflowStartGate({ start, ownersChanged });

    await gate.ownersChanged();
    await gate.agentsLoaded();
    await gate.agentsLoaded();
    await gate.ownersChanged();

    expect(start).toHaveBeenCalledOnce();
    expect(ownersChanged).toHaveBeenCalledOnce();
  });

  it("keeps going when starting or reviewing fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const gate = new WorkflowStartGate({
      start: async () => {
        throw new Error("disk full");
      },
      ownersChanged: async () => {
        throw new Error("disk full");
      },
    });

    await expect(gate.agentsLoaded()).resolves.toBeUndefined();
    await expect(gate.ownersChanged()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });
});
