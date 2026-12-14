// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createResearchLoadQueue, LOAD_CANCELLED, LOAD_TIMED_OUT } from "./research-load-queue";

/** A load that only ends when its signal aborts. */
function hang(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

describe("research load queue", () => {
  it("times a load from its own start, not from when it was queued", async () => {
    const queue = createResearchLoadQueue(50);
    const started: string[] = [];
    const slow = queue.run("run", undefined, (signal) => {
      started.push("A");
      return hang(signal);
    });
    const next = queue.run("run", undefined, async () => {
      started.push("B");
      return "B text";
    });
    await expect(slow).rejects.toThrow(LOAD_TIMED_OUT);
    await expect(next).resolves.toBe("B text");
    expect(started).toEqual(["A", "B"]);
  });

  it("runs one load per run at a time, and runs of different ids in parallel", async () => {
    const queue = createResearchLoadQueue(1_000);
    let inFlight = 0;
    let most = 0;
    const load = async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
    };
    await Promise.all([queue.run("a", undefined, load), queue.run("a", undefined, load)]);
    expect(most).toBe(1);
    most = 0;
    await Promise.all([queue.run("a", undefined, load), queue.run("b", undefined, load)]);
    expect(most).toBe(2);
  });

  it("aborts the in-flight load and never starts the queued ones of a cancelled run", async () => {
    const queue = createResearchLoadQueue(5_000);
    const controller = new AbortController();
    const started: string[] = [];
    let inner: AbortSignal | null = null;
    const first = queue.run("run", controller.signal, (signal) => {
      started.push("A");
      inner = signal;
      return hang(signal);
    });
    const second = queue.run("run", controller.signal, async () => {
      started.push("B");
      return "B";
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(first).rejects.toThrow(LOAD_CANCELLED);
    await expect(second).rejects.toThrow(LOAD_CANCELLED);
    expect(started).toEqual(["A"]);
    expect((inner as AbortSignal | null)?.aborted).toBe(true);
  });
});
