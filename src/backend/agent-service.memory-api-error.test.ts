// @vitest-environment node

import { randomUUID } from "node:crypto";
import { appendFile, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Options, Query, query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnResult } from "./agent-service";
import { ClaudeAgentClient } from "./claude-client";
import type { MemoryEvent } from "./memory";
import { createFakeClaude, waitFor } from "./testing/agent-service-fakes";
import { type Bastion, MemoryBench } from "./testing/memory-bench";
import type { MemoryProvider } from "./testing/memory-providers";

/**
 * What an agent's memory makes of a turn the Claude API refused. The real adapter runs over a
 * made-up Claude Code, which reports the error as the real one does (a reply of the model
 * "<synthetic>", then a "success" that is an error) and keeps its session on disk.
 */

const LIMIT = "You've hit your weekly limit · resets Monday";
const REQUEST = "Write the weekly report";
const PARTIAL = "I started the report.";
const EARLIER = "The meeting is on Thursday.";
const COMMAND = "cat sales.csv";

/** What Claude Code does in a turn, in order. */
interface Scripted {
  /** The turn whose message ends with this. */
  when: string;
  does: Array<{ says: string } | { runs: string } | { refuses: string }>;
  /** Bastion hears nothing of it: it is only in the session. */
  unheard?: boolean;
}

let bench: MemoryBench;
let turns: Scripted[];
/** The text of every turn, as Claude Code got it. */
let sent: string[];
/** The prompts of the one-shots of memory upkeep, all of them refused by the API. */
let oneShots: string[];
/** The turns that are in the session, by the end of their message. */
let written: string[];
let logged: string[];
/** The end of each session, which its next line names. */
let tails: Map<string, string>;

beforeEach(async () => {
  turns = [];
  sent = [];
  oneShots = [];
  written = [];
  logged = [];
  tails = new Map();
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...said) => void logged.push(said.join(" ")));
  }
  bench = await MemoryBench.open();
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(await realpath(bench.root), "claude-config"));
});

afterEach(async () => {
  await bench.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const refusal = (text: string) => ({
  type: "result",
  subtype: "success",
  is_error: true,
  api_error_status: 429,
  terminal_reason: "api_error",
  result: text,
});

const reply = (content: unknown[], error?: string) => ({
  type: "assistant",
  uuid: randomUUID(),
  message: { role: "assistant", model: error ? "<synthetic>" : "claude-opus-5", content },
  ...(error ? { error } : {}),
});

/** The messages of a turn, as they are in the session and as Bastion hears them. */
function messagesOf({ does }: Scripted) {
  return does.flatMap((step) => {
    if ("says" in step) return [reply([{ type: "text", text: step.says }])];
    if ("refuses" in step) return [reply([{ type: "text", text: step.refuses }], "rate_limit")];
    const id = `toolu_${randomUUID()}`;
    const result = { type: "tool_result", tool_use_id: id, content: "loja A 120" };
    return [
      reply([{ type: "tool_use", id, name: "Bash", input: { command: step.runs } }]),
      { type: "user", uuid: randomUUID(), message: { role: "user", content: [result] } },
    ];
  });
}

async function keep(options: Options, messages: Array<{ uuid?: string }>): Promise<void> {
  const sessionId = (options.sessionId ?? options.resume) as string;
  const project = join(
    String(process.env.CLAUDE_CONFIG_DIR),
    "projects",
    (await realpath(String(options.cwd))).replace(/[^a-zA-Z0-9]/g, "-"),
  );
  await mkdir(project, { recursive: true });
  for (const message of messages) {
    const line = {
      ...message,
      parentUuid: tails.get(sessionId) ?? null,
      isSidechain: false,
      sessionId,
      timestamp: new Date().toISOString(),
    };
    tails.set(sessionId, message.uuid as string);
    await appendFile(join(project, `${sessionId}.jsonl`), `${JSON.stringify(line)}\n`);
  }
}

function createQuery({ prompt, options = {} }: Parameters<typeof query>[0]): Query {
  const answers = async function* () {
    if (typeof prompt === "string") {
      oneShots.push(prompt);
      yield { ...reply([{ type: "text", text: LIMIT }], "rate_limit"), parent_tool_use_id: null };
      yield refusal(LIMIT);
      return;
    }
    for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
      const { content } = message.message;
      const text =
        typeof content === "string"
          ? content
          : content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
      sent.push(text);
      const turn = turns.findLast(({ when }) => text.endsWith(when));
      if (!turn) throw new Error("No script for this turn.");
      const messages = messagesOf(turn);
      await keep(options, [
        { type: "user", uuid: message.uuid, message: message.message } as { uuid?: string },
        ...messages,
      ]);
      written.push(turn.when);
      if (turn.unheard) continue;
      for (const said of messages) yield { ...said, parent_tool_use_id: null };
      const last = turn.does.at(-1);
      if (last && "refuses" in last) yield refusal(last.refuses);
      else {
        const result = last && "says" in last ? last.says : "";
        yield { type: "result", subtype: "success", is_error: false, result };
      }
    }
  };
  return Object.assign(answers(), {
    setModel: async () => undefined,
    setMaxThinkingTokens: async () => undefined,
    close: () => undefined,
  }) as unknown as Query;
}

/** Bastion on this bench with the agent "chief" on Claude; again for a restart. */
async function start(): Promise<{ bastion: Bastion; results: TurnResult[] }> {
  process.env.OPENBOT_CLAUDE_PATH = await createFakeClaude(bench.root);
  const results: TurnResult[] = [];
  const provider = {
    provider: "claude",
    model: "claude-opus-5",
    options: {
      providers: {
        claude: {
          resolveCli: async () => ({ executable: join(bench.root, "claude"), version: "2.1.231" }),
          createClient: (cli) => new ClaudeAgentClient(cli, createQuery),
        },
      },
    },
  } as Pick<MemoryProvider, "provider" | "model" | "options"> as MemoryProvider;
  const bastion = await bench.start(provider, {}, ({ agents }) => {
    agents.setTurnResultListener((result) => void results.push(result));
  });
  await bastion.agent("chief");
  return { bastion, results };
}

const send = async (bastion: Bastion, turn: Scripted): Promise<string> => {
  turns.push(turn);
  const { deliveries } = await bastion.agents.sendMessage({ botId: "chief", text: turn.when });
  return deliveries[0]?.id as string;
};

/** Sends a message whose turn ends with this status, once the record can tell of it. */
async function play(bastion: Bastion, turn: Scripted, status: string): Promise<void> {
  const id = await send(bastion, turn);
  await waitFor(
    () =>
      bastion.agents.listQueue("chief").deliveries.find((delivery) => delivery.id === id)
        ?.status === status,
  );
}

const refused = (partial = ""): Scripted => ({
  when: REQUEST,
  does: [...(partial ? [{ says: partial }] : []), { refuses: LIMIT }],
});
const NEXT: Scripted = { when: "continue", does: [{ says: "Here it is." }] };

const record = (bastion: Bastion) => bastion.agents.memoryEvents("chief");
const told = (events: MemoryEvent[]) =>
  events
    .filter(({ kind }) => kind !== "marker")
    .map(({ kind, text, meta }) => [kind, text, meta.status]);

describe.sequential("the memory of an agent whose turn the Claude API refused", () => {
  it.each(["", PARTIAL])("records the request and only what was said: %j", async (partial) => {
    const { bastion } = await start();
    await play(bastion, refused(partial), "failed");
    const events = await record(bastion);
    expect(told(events)).toEqual([
      ["message", REQUEST, undefined],
      // What it left of an answer says how its turn ended.
      ...(partial ? [["answer", partial, "failed"]] : []),
    ]);
    expect(JSON.stringify(events)).not.toContain(LIMIT);
  });

  it("tells the next turn of the same session nothing more, as after any failed turn", async () => {
    const { bastion } = await start();
    await play(bastion, refused(PARTIAL), "failed");
    await play(bastion, NEXT, "completed");
    expect(sent.at(-1)).toMatch(/^\[Bastion clock\] .*\n\ncontinue$/);
  });

  it.each(["", PARTIAL])(
    "tells the request as not answered after a restart, and no error as its last answer (after %j)",
    async (partial) => {
      const { bastion } = await start();
      const question = "When is the meeting?";
      await play(bastion, { when: question, does: [{ says: EARLIER }] }, "completed");
      await play(bastion, refused(partial), "failed");
      await bastion.agents.stop();
      const again = (await start()).bastion;
      // The session is read, and what the record lacks is taken from it.
      await again.agents.readConversation("chief");
      await play(again, NEXT, "completed");
      const head = sent.at(-1);
      expect(head).toMatch(new RegExp(`the person, not fully answered: "${REQUEST}"`));
      expect(head).toContain("That turn ended with an error.");
      expect(head).toContain(`Your last answer ended: "${partial || EARLIER}"`);
      expect(head).not.toContain(LIMIT);
      expect(told(await record(again))).toEqual([
        ["message", question, undefined],
        ["answer", EARLIER, undefined],
        ["message", REQUEST, undefined],
        ...(partial ? [["answer", partial, "failed"]] : []),
        ["message", "continue", undefined],
        ["answer", "Here it is.", undefined],
      ]);
    },
  );

  it.each([
    ["", "NOT FINISHED: no answer was recorded after the last step."],
    [PARTIAL, "NOT FINISHED: the turn failed."],
  ])("makes no finished job of it, and names none by the error (after %j)", async (said, how) => {
    const { bastion } = await start();
    const steps = [{ runs: COMMAND }, { runs: "wc -l sales.csv" }];
    const turn = refused(said);
    await play(bastion, { ...turn, does: [...steps, ...turn.does] }, "failed");
    await waitFor(async () => (await bastion.agents.jobMemories("chief")).length > 0);
    const [job] = await bastion.agents.jobMemories("chief");
    expect(job?.body).toContain(COMMAND);
    expect(job?.body).toContain(`How it ended: ${how}`);
    expect(job?.body).not.toContain(LIMIT);

    // The API refuses the request for its label too: a code says so, and nothing is kept of it.
    const runs = await bastion.agents.runUpkeep("chief");
    expect(runs.find(({ work }) => work === "labels")).toMatchObject({
      outcome: "failed",
      code: "generation_failed",
    });
    expect(oneShots.some((prompt) => prompt.includes(REQUEST))).toBe(true);
    expect(oneShots.join("\n")).not.toContain(LIMIT);
    expect(JSON.stringify(await bastion.agents.jobMemories("chief"))).not.toContain(LIMIT);
    expect(JSON.stringify(await record(bastion))).not.toContain(LIMIT);
    expect(logged.join("\n")).not.toContain(LIMIT);
  });

  it("takes nothing for said from a refused turn that ended while Bastion was closed", async () => {
    const { bastion } = await start();
    await send(bastion, { ...refused(PARTIAL), unheard: true });
    await waitFor(
      () =>
        written.length === 1 &&
        bastion.agents.listQueue("chief").deliveries[0]?.status === "running",
    );
    await bastion.agents.stop();
    const again = await start();
    await waitFor(() => again.results.length > 0);
    expect(again.results[0]).toMatchObject({ terminal: "failed", text: null });
    await again.bastion.agents.readConversation("chief");
    await play(again.bastion, NEXT, "completed");
    expect(told(await record(again.bastion))).toEqual([
      ["message", REQUEST, undefined],
      ["message", "continue", undefined],
      ["answer", "Here it is.", undefined],
    ]);
    expect(sent.at(-1)).toContain("That turn ended with an error.");
    expect(sent.at(-1)).not.toContain(LIMIT);
  });

  it("records the answer of a recovered turn in which the model went on after the error", async () => {
    const { bastion } = await start();
    const does = [{ refuses: LIMIT }, { says: "The report is ready." }];
    await send(bastion, { when: REQUEST, does, unheard: true });
    await waitFor(
      () =>
        written.length === 1 &&
        bastion.agents.listQueue("chief").deliveries[0]?.status === "running",
    );
    await bastion.agents.stop();
    const again = await start();
    await waitFor(() => again.results.length > 0);
    expect(again.results[0]).toMatchObject({ terminal: "completed", text: "The report is ready." });
    await waitFor(async () => (await record(again.bastion)).some(({ kind }) => kind === "answer"));
    expect(told(await record(again.bastion))).toEqual([
      ["message", REQUEST, undefined],
      ["answer", "The report is ready.", undefined],
    ]);
  });
});
