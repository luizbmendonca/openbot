import type { MemoryUpkeepObservation } from "../../src/backend/agent-service";
import { type Exposure, estimatedTokens } from "./exposure";
import type { SplitToolCalls, TracedToolCall } from "./trace";
import type { CallUsage } from "./traffic";

interface Reported {
  inputTokens: number;
  /** The part of `inputTokens` that came from the provider's cache. */
  cachedInputTokens: number;
  outputTokens: number;
  /** Calls whose use the provider did not report: they are not in the sums. */
  callsWithoutUsage: number;
}

const nothing = (): Reported => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  callsWithoutUsage: 0,
});

/** What the agent wrote to call the tools and what it read back. */
function callTokens(calls: readonly TracedToolCall[]): number {
  return calls.reduce(
    (sum, { args, text }) => sum + estimatedTokens(JSON.stringify(args) ?? "", text ?? ""),
    0,
  );
}

/**
 * What a whole run spent: the conversation as the providers report it, and memory's own part. The
 * blocks and the lookups are inside the conversation's numbers already, and no provider tells them
 * apart, so they are estimated from their texts. Upkeep is outside the conversation.
 */
export class RunCost {
  readonly #conversation = nothing();
  readonly #probes = nothing();
  readonly #inside = { heads: 0, lookups: 0, notebookCalls: 0 };
  readonly #upkeep = { runs: 0, inputTokens: 0, outputTokens: 0, estimatedRuns: 0 };

  call(of: "conversation" | "probes", usage: CallUsage | null): void {
    const sum = of === "probes" ? this.#probes : this.#conversation;
    if (!usage) {
      sum.callsWithoutUsage += 1;
      return;
    }
    for (const name of ["inputTokens", "cachedInputTokens", "outputTokens"] as const) {
      sum[name] += usage.delta[name] ?? 0;
    }
  }

  turn(exposed: readonly Exposure[], calls: SplitToolCalls): void {
    for (const exposure of exposed) this.#inside.heads += exposure.estimatedTokens;
    this.#inside.lookups += callTokens(calls.memoryToolCalls);
    this.#inside.notebookCalls += callTokens(calls.notebookToolCalls);
  }

  upkeep({ inputTokens, outputTokens, estimated }: MemoryUpkeepObservation): void {
    this.#upkeep.runs += 1;
    this.#upkeep.inputTokens += inputTokens;
    this.#upkeep.outputTokens += outputTokens;
    if (estimated) this.#upkeep.estimatedRuns += 1;
  }

  get total() {
    const { heads, lookups, notebookCalls } = this.#inside;
    const inside = heads + lookups + notebookCalls;
    const { inputTokens, outputTokens, estimatedRuns } = this.#upkeep;
    return {
      conversation: { ...this.#conversation },
      probes: { ...this.#probes },
      memory: {
        heads: { tokens: heads, estimated: true },
        lookups: { tokens: lookups, estimated: true },
        notebookCalls: { tokens: notebookCalls, estimated: true },
        upkeep: { ...this.#upkeep, estimated: estimatedRuns > 0 },
        total: {
          tokens: inside + inputTokens + outputTokens,
          // Some of it is, unless there was nothing but upkeep that providers reported.
          estimated: inside > 0 || estimatedRuns > 0,
        },
      },
    };
  }
}
