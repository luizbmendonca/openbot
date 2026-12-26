// @vitest-environment node

import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeAgentClient } from "./claude-client";
import type { MemoryEvent } from "./memory/events";
import { contextUse } from "./testing/acp-agent-fake";
import { waitFor } from "./testing/agent-service-fakes";
import { copilotCompaction, copilotTruncation } from "./testing/copilot-sdk-fake";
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
  MemoryProvider & {
    say: (message: SDKMessage) => void;
    /** The sessions Claude Code does not have. */
    missing: Set<string>;
    /** Turns with this text wait until it is released. */
    hold: Map<string, Promise<void>>;
    clients: ClaudeAgentClient[];
  }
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
  const missing = new Set<string>();
  const hold = new Map<string, Promise<void>>();
  const clients: ClaudeAgentClient[] = [];
  return {
    ...provider,
    missing,
    hold,
    clients,
    say: (message) => say(message),
    script: async (turn) => {
      scripts.push(turn);
    },
    options: {
      providers: {
        claude: {
          resolveCli: async () => ({ executable, version: "2.1.357" }),
          createClient: (cli) => {
            const client = new ClaudeAgentClient(cli, ({ prompt, options }) => {
              const waiting: SDKMessage[] = [];
              let wake: () => void = () => undefined;
              let closed = false;
              const push = (message: SDKMessage) => {
                waiting.push(message);
                wake();
              };
              say = push;
              const lost =
                options?.resume && missing.has(options.resume)
                  ? `No conversation found with session ID: ${options.resume}`
                  : null;
              void (async () => {
                if (lost) {
                  // As Claude Code 2.1.357: a failed result, whether or not a message came, and
                  // then the end of its process.
                  await new Promise((resolve) => setTimeout(resolve, 50));
                  push({
                    type: "result",
                    subtype: "error_during_execution",
                    is_error: true,
                    errors: [lost],
                  } as unknown as SDKMessage);
                  return;
                }
                for await (const sent of prompt as AsyncIterable<SDKUserMessage>) {
                  const { content } = sent.message;
                  // Changed instructions come as a text block of their own, before the message.
                  const text =
                    typeof content === "string"
                      ? content
                      : content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
                  const step = scripts.findLast((script) => text.includes(script.when));
                  for (const [words, released] of hold) if (text.includes(words)) await released;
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
                  if (message) {
                    yield message;
                    if (!lost) continue;
                    throw new Error(`Claude Code returned an error result: ${lost}`);
                  } else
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
            });
            clients.push(client);
            return client;
          },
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
      expect(record.map((event) => event.text)).toContain("Three.");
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

  it("marks older messages that Copilot dropped without a summary", async () => {
    const bastion = await bench.start(await bench.provider("copilot"));
    await bastion.agent("chief");
    await bastion.turn("chief", "Go on", {
      calls: [{ told: copilotTruncation() }],
      answer: "Two.",
    });
    await bastion.agents.stop();
    const record = await bench.record("chief");
    expect(compactions(record)).toHaveLength(1);
    const texts = record.map((event) => event.text);
    expect(texts.indexOf(compactions(record)[0]?.text as string)).toBeLessThan(
      texts.indexOf("Two."),
    );
  });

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

describe.sequential("AgentService and a Claude session that is gone, over the real adapter", () => {
  it("replaces it for the next message while another agent's turn goes on", async () => {
    const provider = await claudeOverAdapter();
    const earlier = await bench.start(provider);
    await earlier.agent("chief");
    await earlier.agent("scout");
    await earlier.turn("chief", "The code is WOMBAT", { answer: "Noted." });
    await earlier.turn("scout", "Hello", { answer: "Hi." });
    await earlier.agents.stop();
    const lost = earlier.store.find("chief")?.threadId as string;
    provider.missing.add(lost);

    const bastion = await bench.start(provider);
    const started = provider.clients.length;
    let release: () => void = () => undefined;
    provider.hold.set("Take your time", new Promise((resolve) => (release = resolve)));
    const working = await bastion.agents.sendMessage({ botId: "scout", text: "Take your time" });
    const statusOf = (botId: string, id: string | undefined) =>
      bastion.agents.listQueue(botId).deliveries.find((delivery) => delivery.id === id)?.status;
    const long = working.deliveries[0]?.id;
    await waitFor(() => statusOf("scout", long) === "running");

    const met = await bastion.agents.sendMessage({ botId: "chief", text: "Are you there?" });
    await waitFor(() => statusOf("chief", met.deliveries[0]?.id) === "failed");
    await waitFor(() => bastion.store.find("chief")?.threadId === null);
    await bastion.turn("chief", "Which code was it?", { answer: "WOMBAT." });
    expect(bastion.store.find("chief")?.threadId).not.toBe(lost);

    // The other agent's turn was never cut off, and no client was started again.
    expect(statusOf("scout", long)).toBe("running");
    release();
    await bastion.ended("scout", long);
    expect(statusOf("scout", long)).toBe("completed");
    expect(provider.clients).toHaveLength(started);
    // One card, in the conversation that lost its session.
    expect(
      bastion.events.flatMap((event) =>
        event.type === "error" ? [[event.botId, event.message]] : [],
      ),
    ).toEqual([["chief", `No conversation found with session ID: ${lost}`]]);
  });
});
