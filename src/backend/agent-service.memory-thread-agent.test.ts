// @vitest-environment node

import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotSummary, ConvertThreadInput } from "../shared/ipc";
import type { AgentServiceOptions, ExtraTools } from "./agent-service";
import { type MemoryEvent, MemoryStore } from "./memory";
import {
  AgentMemory,
  type JobMemory,
  MEMORY_STANDING_INSTRUCTIONS,
  NOTEBOOK_STANDING_INSTRUCTIONS,
  RESUME_NOTICE_STANDING_INSTRUCTIONS,
} from "./memory/agent-memory";
import { NOTEBOOK_TOOL_NAMES } from "./memory/notebook-tools";
import { protocolMessages, waitFor } from "./testing/agent-service-fakes";
import { type Bastion, MemoryBench } from "./testing/memory-bench";
import {
  lateMemoryNamespace,
  MEMORY_PROVIDERS,
  type MemoryProvider,
  type ScriptedCall,
  type ScriptedTurn,
  turnItems,
} from "./testing/memory-providers";

/**
 * The memory of a standalone thread that becomes an agent, that a routine writes to, and that tries
 * to message an agent. Where the memory is to do what it does for any agent, an agent that lived the
 * same is beside it.
 */

const ZONE = "America/Sao_Paulo";
const NOW = Date.parse("2027-01-04T12:00:00Z");
const NOTICE = /\[Bastion resume notice\] [\s\S]*?\n\[end of Bastion resume notice\]/;
const PARAGRAPHS = [
  MEMORY_STANDING_INSTRUCTIONS,
  RESUME_NOTICE_STANDING_INSTRUCTIONS,
  NOTEBOOK_STANDING_INSTRUCTIONS,
];
const NINA = {
  name: "Nina",
  role: "Researcher",
  description: "Nina answers in tables.",
  avatarShape: "galet",
  avatarColor: "blue",
} as const;
const JOB = "Write the weekly sales report of the store";
const DEADLINE = "remember that the deadline is Friday";

let bench: MemoryBench;
let now: number;

beforeEach(async () => {
  now = NOW;
  // The queue dates the messages with the system's clock: as in the app, it is the one of memory.
  // Timers run on.
  vi.setSystemTime(now);
  bench = await MemoryBench.open();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await bench.close();
});

const scenario: ExtraTools = {
  namespaces: [
    {
      type: "namespace",
      name: "scenario",
      description: "The scenario's tools.",
      tools: ["sales", "save_report"].map((name) => ({
        name,
        description: "A tool of the scenario.",
        inputSchema: { type: "object" },
      })),
    },
  ],
  handle: ({ tool }) => ({
    contentItems: [{ type: "inputText", text: tool === "sales" ? "store A 120" : "ok report.md" }],
    success: true,
  }),
};
const step = (tool: string): ScriptedCall => ({ namespace: "scenario", tool, arguments: {} });
const STEPS = [step("sales"), step("save_report")];
const search = (query: string, namespace?: string): ScriptedCall => ({
  ...(namespace ? { namespace } : {}),
  tool: "search",
  arguments: { query },
});
const note: ScriptedCall = {
  namespace: "bastion_notebook",
  tool: "note",
  arguments: { text: "The deadline is Friday", quote: DEADLINE },
};
const sendTo = (botId: string, text: string): ScriptedCall => ({
  namespace: "openbot",
  tool: "send_message",
  arguments: { recipientBotIds: [botId], text, paths: [] },
});

const start = (provider: MemoryProvider, more: AgentServiceOptions = {}) =>
  bench.start(provider, { clock: () => now, timeZone: ZONE, extraTools: scenario, ...more });

const later = (minutes = 1) => {
  now += minutes * 60_000;
  vi.setSystemTime(now);
};

async function restarted(bastion: Bastion): Promise<Bastion> {
  await bastion.agents.stop();
  later();
  return start(bastion.provider);
}

/**
 * Converts once Bastion is done with the last turn: the fake's can end, and its delivery
 * complete, while Bastion still records its start, and until then the conversion is refused.
 */
async function convert(bastion: Bastion, botId: string): Promise<BotSummary> {
  const input: ConvertThreadInput = { botId, ...NINA };
  let agent: BotSummary | undefined;
  await waitFor(async () => {
    try {
      agent = await bastion.agents.convertThread(input);
      return true;
    } catch (error) {
      if (!String(error).includes("Stop the current reply")) throw error;
      return false;
    }
  });
  return agent as BotSummary;
}

const routineKey = (botId: string, text: string) => `routine.${botId}.${text}`;

/** A routine writes to it, and the turn is played by `script` until its delivery has this status. */
async function routine(
  bastion: Bastion,
  botId: string,
  text: string,
  script: Omit<ScriptedTurn, "when">,
  status = "completed",
): Promise<void> {
  await bastion.provider.script({ when: text, ...script });
  await bastion.agents.enqueueRoutineMessage({
    botId,
    text,
    // One key is one message in the whole app, whoever it is for.
    idempotencyKey: routineKey(botId, text),
  });
  await waitFor(() => {
    const last = bastion.agents.listQueue(botId).deliveries.at(-1);
    return last?.text === text && last.status === status;
  });
}

async function jobsOf(bastion: Bastion, botId: string, count = 1): Promise<JobMemory[]> {
  await waitFor(async () => (await bastion.agents.jobMemories(botId)).length === count);
  return bastion.agents.jobMemories(botId);
}

/** Everything a record holds, read from its file. */
async function kept(botId: string) {
  const reader = new MemoryStore(bench.userData);
  try {
    const registro = await reader.registro(botId);
    return { events: await registro.events(), notes: await registro.notes() };
  } finally {
    await reader.close();
  }
}

const owners = () => readdir(join(bench.userData, "memory")).catch((): string[] => []);
const lastNotice = async (provider: MemoryProvider) =>
  NOTICE.exec((await provider.turnTexts()).at(-1) ?? "")?.[0] ?? null;
const times = (text: string, part: string) => text.split(part).length - 1;
/** An event without what names one conversation, turn or call. */
const plain = ({ kind, actor, visibility, origin, tool, text, meta }: MemoryEvent) => {
  const { sentAt: _sentAt, threadId: _threadId, runId: _runId, routineKey: _key, ...rest } = meta;
  return { kind, actor, visibility, origin, tool, text, meta: rest };
};

/** The instructions given to the open session beside those it was opened with, one text each time. */
async function changedInstructions(provider: MemoryProvider): Promise<string[]> {
  if (provider.provider === "claude") {
    return (await turnItems(provider)).flatMap((items) => items.slice(0, -1));
  }
  if (provider.provider !== "codex") return [];
  return (await protocolMessages(process.env.OPENBOT_FAKE_CODEX_LOG as string))
    .filter(({ method }) => method === "thread/inject_items")
    .map(({ params }) =>
      (params as { items: Array<{ content: Array<{ text: string }> }> }).items
        .flatMap((item) => item.content.map((part) => part.text))
        .join("\n"),
    );
}

describe.sequential("the memory of a thread that becomes an agent", () => {
  describe.each(MEMORY_PROVIDERS)("on %s", (name) => {
    it("stays as it is, is searched by the agent, and is explained once in its first turn", async () => {
      const provider = await bench.provider(name);
      const bastion = await start(provider);
      const thread = await bastion.thread();
      await bastion.turn(thread, DEADLINE, { calls: [note], answer: "Noted." });
      await bastion.turn(thread, JOB, { calls: STEPS, answer: "It is in report.md." });
      const jobs = await jobsOf(bastion, thread);
      const before = await kept(thread);
      expect(before.notes.map(({ text }) => text)).toEqual(["The deadline is Friday"]);
      expect(jobs.map(({ request }) => request)).toEqual([JOB]);

      const agent = await convert(bastion, thread);
      expect(agent.id).toBe(thread);
      expect(bastion.agents.isAgent(thread)).toBe(true);
      expect(await kept(thread)).toEqual(before);
      expect(await bastion.agents.jobMemories(thread)).toEqual(jobs);
      expect(await owners()).toEqual([thread]);

      const told = (await changedInstructions(provider)).length;
      const session = bastion.store.find(thread)?.threadId;
      await bastion.turn(thread, "Where is the report?", { calls: [search("report.md")] });
      const found = (await provider.answers()).at(-1);
      expect(found?.success).toBe(true);
      expect(found?.text).toContain("It is in report.md.");
      expect(bastion.store.find(thread)?.threadId).toBe(session);
      // The session is opened again with the agent's instructions; Codex and Claude, which keep the
      // first ones, are also given them once.
      const opened = (await provider.sessions()).at(-1);
      expect(opened?.how).toBe("resumed");
      const given = (await changedInstructions(provider)).slice(told);
      expect(given).toHaveLength(name === "codex" || name === "claude" ? 1 : 0);
      for (const text of [opened?.instructions ?? "", ...given]) {
        expect(text).toContain("Nina answers in tables.");
        expect(PARAGRAPHS.map((paragraph) => times(text, paragraph))).toEqual([1, 1, 1]);
      }
      await bastion.turn(thread, "Thank you");
      expect((await changedInstructions(provider)).slice(told)).toEqual(given);

      await bastion.agents.stop();
      const after = await kept(thread);
      expect(after.events.slice(0, before.events.length)).toEqual(before.events);
      expect(after.notes).toEqual(before.notes);
      // The line of the change is the screen's: nobody said it.
      expect(JSON.stringify(after.events)).not.toMatch(/became the agent|answers in tables/);
      // Gemini always says that it reaches only the agent's folder.
      expect(bastion.errors().filter((code) => code !== "agent_warning")).toEqual([]);
    });

    it("gives the resume notice after a restart, the same as to an agent that lived the same", async () => {
      const provider = await bench.provider(name);
      let bastion = await start(provider);
      await bastion.agent("chief");
      const thread = await bastion.thread();
      for (const botId of ["chief", thread]) {
        await bastion.turn(botId, JOB, { calls: STEPS, answer: "It is in report.md." });
        await jobsOf(bastion, botId);
      }
      await convert(bastion, thread);
      bastion = await restarted(bastion);
      expect(bastion.agents.isAgent(thread)).toBe(true);
      const notices: Array<string | null> = [];
      for (const botId of ["chief", thread]) {
        await bastion.turn(botId, "continue");
        notices.push(await lastNotice(provider));
      }
      expect(notices[0]).toContain("Bastion was closed and opened again.");
      expect(notices[0]).toContain(JOB);
      expect(notices[1]).toBe(notices[0]);
      // Once, as for any agent.
      await bastion.turn(thread, "Thank you");
      expect(await lastNotice(provider)).toBeNull();
    });

    it("goes when the agent is deleted, as that of a thread does", async () => {
      const provider = await bench.provider(name);
      const bastion = await start(provider);
      const [stays, thread, agent] = [
        await bastion.thread(),
        await bastion.thread(),
        await bastion.thread(),
      ];
      for (const botId of [stays, thread, agent]) {
        await bastion.turn(botId, JOB, { calls: STEPS });
        await jobsOf(bastion, botId);
      }
      await convert(bastion, agent);
      await bastion.turn(agent, "Thank you");
      expect((await owners()).sort()).toEqual([stays, thread, agent].sort());

      // What ends because its owner goes does not bring a record back.
      await routine(bastion, thread, "Weekly numbers", { calls: STEPS, hold: true }, "running");
      await bastion.agents.enqueueRoutineMessage({
        botId: thread,
        text: "Monthly numbers",
        idempotencyKey: routineKey(thread, "Monthly numbers"),
      });
      await bastion.agents.deleteThread(thread);
      await waitFor(
        () => bastion.agents.listQueue(agent).deliveries.at(-1)?.status === "completed",
      );
      await bastion.agents.deleteBot(agent);
      await bastion.agents.stop();
      expect(await owners()).toEqual([stays]);
      expect(await readdir(bench.userData)).not.toContainEqual(expect.stringMatching(/removed/));
      expect((await kept(stays)).events.map(({ text }) => text)).toContain(JOB);
    });
  });

  it("is not read for a thread and given to an agent: a start that reads it is finished first", async () => {
    const provider = await bench.provider("codex");
    const bastion = await start(provider);
    const thread = await bastion.thread();
    await bastion.turn(thread, "Good morning");
    const turnHead = AgentMemory.prototype.turnHead;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading = false;
    vi.spyOn(AgentMemory.prototype, "turnHead").mockImplementation(async function (
      this: AgentMemory,
      ...args
    ) {
      reading = true;
      await gate;
      return turnHead.apply(this, args);
    });
    const turn = bastion.turn(thread, "Good afternoon");
    await waitFor(() => reading);
    await expect(bastion.agents.convertThread({ botId: thread, ...NINA })).rejects.toThrow(
      "Stop the current reply before turning this thread into an agent.",
    );
    release();
    await turn;
    expect(bastion.agents.isAgent(thread)).toBe(false);
    expect((await convert(bastion, thread)).id).toBe(thread);
  });
});

describe.sequential.each(MEMORY_PROVIDERS)(
  "what waited while a thread became an agent, on %s",
  (name) => {
    it("is answered after the note of the change, also when the conversation is read again", async () => {
      const provider = await bench.provider(name);
      const bastion = await start(provider);
      const thread = await bastion.thread();
      await bastion.turn(thread, "Good morning", { answer: "First answer." });
      await bastion.agents.setQueuePaused(thread, true);
      later();
      await provider.script({ when: "Good afternoon", answer: "Second answer." });
      const sent = await bastion.agents.sendMessage({ botId: thread, text: "Good afternoon" });
      later();
      await convert(bastion, thread);
      later();
      await bastion.agents.setQueuePaused(thread, false);
      await bastion.ended(thread, sent.deliveries[0]?.id);
      await waitFor(() => bastion.shown(thread)?.activeTurnId === null);
      const order = (messages: ReadonlyArray<{ text: string }> = []) =>
        messages.map(({ text }) => text).filter((text) => /answer\.$|became the agent/.test(text));
      const expected = ["First answer.", "This thread became the agent Nina.", "Second answer."];
      expect(order(bastion.shown(thread)?.messages)).toEqual(expected);
      expect(order((await bastion.agents.readConversation(thread)).messages)).toEqual(expected);
    });
  },
);

describe.sequential("the memory tools of an agent that was a thread (Codex)", () => {
  it("are those its session started with", async () => {
    const provider = await bench.provider("codex");
    let bastion = await start(provider);
    const thread = await bastion.thread();
    await bastion.turn(thread, "The protocol is WOMBAT");
    await convert(bastion, thread);
    bastion = await restarted(bastion);
    await bastion.turn(thread, "What was the protocol?", { calls: [search("WOMBAT")] });
    expect((await provider.sessions()).at(-1)).toMatchObject({
      how: "resumed",
      memoryTools: ["search", "open", "timeline"],
      notebookTools: [...NOTEBOOK_TOOL_NAMES],
    });
    expect((await provider.answers()).at(-1)?.text).toContain("The protocol is WOMBAT");
  });

  it("reach it through the bridge when its session is older than them and than send_message", async () => {
    const provider = await bench.provider("codex");
    const before = await start(provider, { memory: { mode: "off" } });
    const thread = await before.thread();
    await before.turn(thread, "The protocol is WOMBAT");
    await convert(before, thread);
    await before.agents.stop();
    // As a Bastion from before threads had send_message left it.
    const path = join(bench.userData, "bots.json");
    const state = JSON.parse(await readFile(path, "utf8")) as { bots: BotSummary[] };
    for (const bot of state.bots) delete bot.codexMessagingSession;
    await writeFile(path, JSON.stringify(state));

    later();
    const bastion = await start(provider);
    await bastion.turn(thread, "What was the protocol?", {
      calls: [search("WOMBAT", lateMemoryNamespace("codex"))],
    });
    const session = (await provider.sessions()).at(-1);
    expect(session).toMatchObject({
      how: "resumed",
      memoryTools: ["search", "open", "timeline"],
      notebookTools: [...NOTEBOOK_TOOL_NAMES],
    });
    // It is told that it cannot message agents, and of its memory all the same.
    expect(session?.instructions).toContain("You cannot message other agents");
    expect(PARAGRAPHS.map((part) => times(session?.instructions ?? "", part))).toEqual([1, 1, 1]);
    const found = (await provider.answers()).at(-1);
    expect(found?.success).toBe(true);
    expect(found?.text).toContain("The protocol is WOMBAT");
  });
});

describe.sequential.each(MEMORY_PROVIDERS)("a thread's memory on %s", (name) => {
  it("keeps and tells a routine's message as an agent's does", async () => {
    const provider = await bench.provider(name);
    let bastion = await start(provider);
    await bastion.agent("chief");
    const thread = await bastion.thread();
    const jobs: JobMemory[][] = [];
    for (const botId of ["chief", thread]) {
      await routine(bastion, botId, JOB, { calls: STEPS, answer: "It is in report.md." });
      jobs.push(await jobsOf(bastion, botId));
      await routine(bastion, botId, "Weekly numbers", { hold: true }, "running");
    }
    expect(jobs[1]?.map(({ body }) => body)).toEqual(jobs[0]?.map(({ body }) => body));
    expect(jobs[1]?.[0]?.body).toContain("a routine");
    bastion = await restarted(bastion);

    const [ofAgent, ofThread] = [await kept("chief"), await kept(thread)];
    expect(ofThread.events.map(plain)).toEqual(ofAgent.events.map(plain));
    expect(
      ofThread.events
        .filter(({ kind }) => kind === "message")
        .map(({ actor, text, meta }) => [actor, text, meta.routineKey]),
    ).toEqual([
      ["routine", JOB, routineKey(thread, JOB)],
      ["routine", "Weekly numbers", routineKey(thread, "Weekly numbers")],
    ]);

    const notices: Array<string | null> = [];
    for (const botId of ["chief", thread]) {
      await bastion.turn(botId, "Good afternoon");
      notices.push(await lastNotice(provider));
    }
    expect(notices[1]).toMatch(/a routine, not fully answered: "Weekly numbers"/);
    expect(notices[1]).toBe(notices[0]);
  });

  it("keeps a message to an agent that was refused out of the notice, and gives one it sent as an agent as done", async () => {
    const provider = await bench.provider(name);
    let bastion = await start(provider);
    await bastion.agent("sales", "Sales");
    const thread = await bastion.thread();
    await bastion.turn(thread, "Ask sales for the numbers", {
      calls: [step("sales"), sendTo("sales", "Your numbers, please.")],
      answer: "I could not.",
    });
    const refused = (await provider.answers()).at(-1);
    expect(refused).toMatchObject({ success: false });
    expect(refused?.text).toMatch(/^Not sent: /);
    expect(bastion.agents.listQueue("sales").deliveries).toEqual([]);
    const [job] = await jobsOf(bastion, thread);
    expect(job?.body).toContain("Steps: 2, 1 failed");
    const results = (await kept(thread)).events.filter(({ kind }) => kind === "tool_result");
    expect(results.map(({ tool, meta }) => [tool, meta.isError === true])).toEqual([
      ["scenario.sales", false],
      ["openbot.send_message", true],
    ]);

    // The refusal had no effect: under "do not repeat", an agent would take it for a message that
    // it may not send, also once it can.
    bastion = await restarted(bastion);
    await bastion.turn(thread, "Good afternoon");
    const sends = async () =>
      ((await lastNotice(provider)) ?? "")
        .split("\n")
        .filter((line) => line.includes("openbot.send_message"));
    expect(await lastNotice(provider)).toContain("scenario.sales");
    expect(await sends()).toEqual([]);

    await convert(bastion, thread);
    await bastion.turn(thread, "Now ask sales", { calls: [sendTo("sales", "Numbers now?")] });
    expect((await provider.answers()).at(-1)).toMatchObject({ success: true });
    // Bastion passes the answer of sales on to it, in a turn that must not take the next notice.
    await waitFor(() => {
      const last = bastion.agents.listQueue(thread).deliveries.at(-1);
      return last?.sender.kind === "bot" && last.status === "completed";
    });
    bastion = await restarted(bastion);
    await bastion.turn(thread, "Good evening");
    expect(await sends()).toEqual([
      expect.stringMatching(/^- \d\d:\d\d openbot\.send_message \{.*-> done \(#\d+\)$/),
    ]);
  });
});
