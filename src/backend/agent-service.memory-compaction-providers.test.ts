// @vitest-environment node

import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeAgentClient } from "./claude-client";
import type { MemoryEvent } from "./memory/events";
import { contextUse } from "./testing/acp-agent-fake";
import { copilotCompaction } from "./testing/copilot-sdk-fake";
import { MemoryBench } from "./testing/memory-bench";
import type { MemoryProvider, ScriptedTurn } from "./testing/memory-providers";

/**
 * A compaction by the provider itself, from what the provider says to the marker in the agent's
 * record: the real adapters under the real AgentService. Codex has its own tests.
 */

let bench: MemoryBench;

beforeEach(async () => {
  bench = await MemoryBench.open();
});

afterEach(async () => {
  await bench.close();
});

const compactions = (events: MemoryEvent[]) =>
  events.filter((event) => event.kind === "marker" && event.meta?.marker === "compaction");

/** What the agent is told of in the turn: its provider compacted the context. */
const COMPACTED: Record<"claude" | "copilot" | "gemini", ScriptedTurn["calls"]> = {
  claude: [{ told: claudeBoundary("boundary-1") }],
  copilot: [{ told: copilotCompaction() }],
  gemini: [{ told: contextUse(50_000) }, { told: contextUse(9_000) }],
};

function claudeBoundary(uuid: string): SDKMessage {
  return {
    type: "system",
    subtype: "compact_boundary",
    session_id: "s",
    uuid,
    compact_metadata: { trigger: "auto", pre_tokens: 195_591, post_tokens: 3_428 },
  } as unknown as SDKMessage;
}

/**
 * Claude through the real adapter, over a query that plays the scripts: the bench's own Claude
 * stands in for the adapter, which is what is tested here.
 */
async function claudeOverAdapter(): Promise<
  MemoryProvider & { say: (message: SDKMessage) => void }
> {
  const executable = join(bench.root, "claude");
  await writeFile(
    executable,
    `#!/bin/sh\nprintf '%s' '{"loggedIn":true,"email":"claude@example.com","subscriptionType":"max"}'\n`,
  );
  await chmod(executable, 0o755);
  const scripts: ScriptedTurn[] = [];
  let say: (message: SDKMessage) => void = () => undefined;
  const provider = await bench.provider("claude");
  return {
    ...provider,
    say: (message) => say(message),
    script: async (turn) => {
      scripts.push(turn);
    },
    options: {
      providers: {
        claude: {
          resolveCli: async () => ({ executable, version: "2.1.357" }),
          createClient: (cli) =>
            new ClaudeAgentClient(cli, ({ prompt }) => {
              const waiting: SDKMessage[] = [];
              let wake: () => void = () => undefined;
              let closed = false;
              const push = (message: SDKMessage) => {
                waiting.push(message);
                wake();
              };
              say = push;
              void (async () => {
                for await (const sent of prompt as AsyncIterable<SDKUserMessage>) {
                  const text = String(sent.message.content);
                  const step = scripts.findLast((script) => text.includes(script.when));
                  for (const call of step?.calls ?? []) {
                    if ("told" in call) push(call.told as SDKMessage);
                  }
                  push({
                    type: "result",
                    subtype: "success",
                    result: step?.answer ?? "Ok.",
                    uuid: sent.uuid,
                  } as unknown as SDKMessage);
                }
              })();
              const stream = (async function* () {
                while (!closed) {
                  const message = waiting.shift();
                  if (message) yield message;
                  else
                    await new Promise<void>((resolve) => {
                      wake = resolve;
                    });
                }
              })();
              return Object.assign(stream, {
                interrupt: async () => undefined,
                setModel: async () => undefined,
                setMaxThinkingTokens: async () => undefined,
                close: () => {
                  closed = true;
                  wake();
                },
              }) as unknown as Query;
            }),
        },
      },
    },
  };
}

describe.sequential("AgentService and a compaction by the provider", () => {
  it.each(["claude", "copilot", "gemini"] as const)(
    "marks it in the agent's record, between the words around it, on %s",
    async (name) => {
      const provider = name === "claude" ? await claudeOverAdapter() : await bench.provider(name);
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      await bastion.agent("scout");
      await bastion.turn("chief", "Before", { answer: "One." });
      await bastion.turn("chief", "Go on", { calls: COMPACTED[name], answer: "Two." });
      await bastion.turn("chief", "After", { answer: "Three." });
      await bastion.turn("scout", "Hello", { answer: "Hi." });
      await bastion.agents.stop();

      const record = await bench.record("chief");
      const found = compactions(record);
      expect(found).toHaveLength(1);
      const [marker] = found;
      expect(marker).toMatchObject({ provider: name, visibility: "timeline" });
      expect(marker?.text).toMatch(/compacted the context of this conversation/);
      // It belongs to the turn it happened in (a marker says so in its key), and stands before
      // that turn's answer.
      const turnId = record.find((event) => event.text === "Two.")?.turnId;
      expect(turnId).toBeTruthy();
      expect(marker?.key.startsWith(`mk:compaction:${turnId}:`)).toBe(true);
      const order = record.map((event) => (event === marker ? "compaction" : event.text));
      expect(order.indexOf("compaction")).toBeGreaterThan(order.indexOf("Go on"));
      expect(order.indexOf("compaction")).toBeLessThan(order.indexOf("Two."));
      expect(compactions(await bench.record("scout"))).toEqual([]);
      // Nothing of it, nor of a compaction by Bastion, is an error to the person.
      expect(bastion.errors().filter((code) => code !== "agent_warning")).toEqual([]);
      expect(JSON.stringify(record)).not.toContain("What was said so far.");
    },
  );

  it("marks one that comes with no turn running", async () => {
    const provider = await claudeOverAdapter();
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", "Before", { answer: "One." });
    provider.say(claudeBoundary("boundary-2"));
    // The next turn starts after the adapter read it, as the stream is read in order.
    await bastion.turn("chief", "After", { answer: "Two." });
    await bastion.agents.stop();
    const found = compactions(await bench.record("chief"));
    expect(found.map((event) => event.key)).toEqual([
      "mk:compaction:between:boundary-2:boundary-2",
    ]);
  });
});
