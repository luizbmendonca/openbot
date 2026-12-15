import { describe, expect, it } from "vitest";
import { fanOut } from "./fan-out";

describe("fanOut", () => {
  it("hands the event to every consumer even when one throws or rejects", async () => {
    const seen: string[] = [];
    const logged: string[] = [];
    const listener = fanOut<number>(
      "Turn result",
      [
        () => {
          throw new Error("sync");
        },
        async (event) => {
          seen.push(`first:${event}`);
        },
        async () => {
          throw new Error("async");
        },
        (event) => {
          seen.push(`last:${event}`);
        },
      ],
      (message, error) => logged.push(`${message} ${(error as Error).message}`),
    );

    await expect(listener(7)).resolves.toBeUndefined();

    expect(seen).toEqual(["first:7", "last:7"]);
    expect(logged).toEqual([
      "Turn result listener failed: sync",
      "Turn result listener failed: async",
    ]);
  });

  it("calls every consumer before waiting for a slow one", async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listener = fanOut<string>("Delivered", [
      async () => {
        await slow;
        order.push("slow");
      },
      () => {
        order.push("fast");
      },
    ]);
    const done = listener("x");
    expect(order).toEqual(["fast"]);
    release();
    await done;
    expect(order).toEqual(["fast", "slow"]);
  });
});
