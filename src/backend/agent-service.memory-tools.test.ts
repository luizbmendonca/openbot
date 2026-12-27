// @vitest-environment node

import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INSTRUCTIONS_UPDATED_ITEM_TYPE } from "../shared/ipc";
import type { ExtraTools } from "./agent-service";
import { MEMORY_UNAVAILABLE_CODE, MEMORY_UNAVAILABLE_TEXT } from "./memory/agent-memory";
import { formatMemoryStamp, localTime } from "./memory/clock";
import {
  BASTION_MEMORY_NAMESPACE,
  MEMORY_OUTPUT_MAX_CHARS,
  MEMORY_TOOL_UNAVAILABLE_TEXT,
  memoryDynamicTools,
} from "./memory/memory-tools";
import { protocolMessages, waitFor } from "./testing/agent-service-fakes";
import {
  attachHelpers,
  type Bastion,
  lookupLines,
  MemoryBench,
  PAGE_TEXT,
  runWorkflowStep,
} from "./testing/memory-bench";
import {
  conversationLogText,
  lateMemoryNamespace,
  MEMORY_PROVIDERS,
  type ScriptedCall,
} from "./testing/memory-providers";
import { runningTurn, screenAtRest } from "./testing/screen";

/**
 * The memory tools in a real AgentService over the four provider fakes: who gets them, what they
 * answer, and the line the conversation shows when an agent used them.
 */

const TOOLS = ["search", "open", "timeline"];
const ZONE = "America/Sao_Paulo";
/** 2026-12-19 14:23, a Saturday, in São Paulo. */
const NOW = Date.parse("2026-12-19T17:23:00Z");
const PROTOCOL = "2026/001.234-5";

let bench: MemoryBench;
let now: number;
const clock = () => now;
const fixed = { clock, timeZone: ZONE };

beforeEach(async () => {
  now = NOW;
  bench = await MemoryBench.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.close();
});

const search = (query: string, more: object = {}): ScriptedCall => ({
  tool: "search",
  arguments: { query, ...more },
});
/** A Bastion tool whose result names every agent: a tool result to look for later. */
const listAgents: ScriptedCall = { namespace: "openbot", tool: "list_agents", arguments: {} };

/** Two tools that do a job: what an agent did with them is remembered. */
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
    contentItems: [{ type: "inputText", text: tool === "sales" ? "loja A 120" : "ok report.md" }],
    success: true,
  }),
};
const step = (tool: string): ScriptedCall => ({ namespace: "scenario", tool, arguments: {} });
const open = (id: unknown): ScriptedCall => ({ tool: "open", arguments: { id } });

const idIn = (line: string | undefined) => Number(/#(\d+) \[/.exec(line ?? "")?.[1]);
const lastAnswer = async (bastion: Bastion) => (await bastion.provider.answers()).at(-1);

async function blockRecord(botId: string): Promise<void> {
  await mkdir(join(bench.userData, "memory"), { recursive: true });
  await writeFile(join(bench.userData, "memory", botId), "not a folder");
}

describe.sequential("AgentService memory tools", () => {
  describe.each(MEMORY_PROVIDERS)("on %s", (name) => {
    it("gives the three tools to an agent and to a standalone thread, none to a research child or a workflow step", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, fixed, attachHelpers);
      await bastion.agent("chief");
      await bastion.turn("chief", "Good morning");
      const thread = await bastion.thread();
      await bastion.turn(thread, "Good afternoon");
      expect((await provider.sessions()).map((session) => session.memoryTools)).toEqual([
        TOOLS,
        TOOLS,
      ]);

      await runWorkflowStep(bastion, "chief", "Summarize the survey.");
      expect((await provider.sessions()).map((session) => session.memoryTools)).toEqual([
        TOOLS,
        TOOLS,
        [],
      ]);

      await bastion.turn("chief", "Research the price", {
        calls: [
          {
            namespace: "openbot",
            tool: "research",
            arguments: { question: "How much?", route: "ephemeral", reason: "one page" },
          },
        ],
      });
      expect(await lastAnswer(bastion)).toMatchObject({ success: true });
      await waitFor(async () => (await provider.sessions()).length === 4);
      expect((await provider.sessions()).at(-1)?.memoryTools).toEqual([]);
    });

    it("gives none to a workflow step that delegates a research, and keeps nothing of either", async () => {
      const url = "https://shop.example/box";
      const submit = {
        tool: "submit_result",
        arguments: { findings: [{ claim: "It costs CLAIM-MARK ten", url, quote: PAGE_TEXT }] },
      };
      // The fake Codex plays a research child by this, which it reads as it starts, and not by the script.
      process.env.OPENBOT_FAKE_RESEARCH_CALLS = JSON.stringify([submit]);
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, fixed, attachHelpers);
      await bastion.agent("chief");
      await bastion.turn("chief", "Good morning");
      const said = async () =>
        (await bench.record("chief")).filter(({ kind }) => kind !== "marker");
      await waitFor(async () => (await said()).length === 2);
      const own = await said();

      const request = "Report the STEP-MARK price.";
      const question = "How much is the QUESTION-MARK box?";
      await provider.script({
        when: request,
        calls: [
          {
            namespace: "openbot",
            tool: "research",
            arguments: { question, urls: [url], route: "ephemeral", reason: "one page" },
          },
        ],
        answer: "I asked for a research.",
      });
      await provider.script({
        when: question,
        calls: [{ namespace: "openbot_research", ...submit }],
        answer: "Submitted.",
      });
      // The session that answers has the request too, and the result: the last script wins.
      await provider.script({ when: "CLAIM-MARK", answer: "The report is done." });
      await runWorkflowStep(bastion, "chief", request);

      const [run] = bastion.helpers?.workflows.board().runs ?? [];
      expect(run?.result?.text).toBe("The report is done.");
      const [research] = bastion.helpers?.research.board().runs ?? [];
      expect(research).toMatchObject({ question, status: "completed", deliveredMessageId: null });
      expect((await provider.answers())[0]).toMatchObject({ success: true });
      // The agent's own, the step's, the child's and the one of the step that answers.
      const sessions = await provider.sessions();
      expect(sessions.map(({ memoryTools }) => memoryTools)).toEqual([TOOLS, [], [], []]);
      expect(sessions.slice(1).flatMap(({ notebookTools }) => notebookTools)).toEqual([]);
      for (const { instructions } of sessions.slice(1)) {
        expect(instructions).not.toMatch(/bastion_memory|bastion_notebook/);
      }

      await bastion.agents.stop();
      expect(await said()).toEqual(own);
      expect(JSON.stringify(await bench.record("chief"))).not.toMatch(/(STEP|QUESTION|CLAIM)-MARK/);
      expect(await readdir(join(bench.userData, "memory"))).toEqual(["chief"]);
    });

    it("finds after a restart what a tool returned, opens it, and lists the day", async () => {
      const provider = await bench.provider(name);
      const first = await bench.start(provider, fixed);
      await first.agent("chief");
      await first.store.getOrCreate("edital", `Edital ${PROTOCOL}`);
      await first.turn("chief", "Who is there?", { calls: [listAgents], answer: "Listed." });
      expect(await lastAnswer(first)).toMatchObject({ text: expect.stringContaining(PROTOCOL) });
      await first.agents.stop();

      now += 2 * 24 * 60 * 60_000;
      const bastion = await bench.start(provider, fixed);
      await bastion.turn("chief", "What was the protocol?", { calls: [search(PROTOCOL)] });
      const found = await lastAnswer(bastion);
      expect(found?.success).toBe(true);
      const hits = found?.text.split("\n").filter((line) => line.startsWith("#")) ?? [];
      expect(hits).toHaveLength(1);
      expect(hits[0]).toContain(
        `[${formatMemoryStamp(NOW, ZONE)}] tool openbot.list_agents result`,
      );
      expect(hits[0]).toContain(PROTOCOL);

      await bastion.turn("chief", "Open that entry", {
        calls: [
          { tool: "open", arguments: { id: idIn(hits[0]) } },
          { tool: "timeline", arguments: { from: "2026-12-19", to: "2026-12-19" } },
        ],
      });
      const [opened, listed] = (await provider.answers()).slice(-2);
      expect(opened?.success).toBe(true);
      expect(opened?.text).toContain(PROTOCOL);
      expect(opened?.text).toContain("tool openbot.list_agents call");
      expect(opened?.text).toContain("Listed.");
      const lines = listed?.text.split("\n").filter((line) => line.startsWith("#")) ?? [];
      expect(lines.map((line) => line.replace(/^#\d+ \[[^\]]+\] /, "").split(":")[0])).toEqual([
        "bastion",
        "person",
        "tool openbot.list_agents call",
        "tool openbot.list_agents result",
        "agent",
      ]);
      expect(bastion.errors()).not.toContain(MEMORY_UNAVAILABLE_CODE);
    });

    it("keeps an agent, a teammate and a thread to their own conversation, whatever the arguments", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, fixed);
      await bastion.agent("chief");
      await bastion.agent("sales");
      const thread = await bastion.thread();
      await bastion.turn("sales", "The margin is ZEBRA forty");
      const [entry] = await bench
        .record("sales")
        .then((events) => events.filter((event) => event.text.includes("ZEBRA")));
      const others = [
        search("ZEBRA", { botId: "sales", agent: "sales", threadId: "x", userId: "sales" }),
        { tool: "open", arguments: { id: entry?.id, botId: "sales" } },
        { tool: "timeline", arguments: { from: "2026-12-01", botId: "../sales" } },
      ];
      for (const [index, botId] of ["chief", thread].entries()) {
        await bastion.turn(botId, `Look around ${index}`, { calls: others });
        const answers = (await provider.answers()).slice(-3).map((answer) => answer.text);
        expect(answers[0]).toContain('Nothing found in memory for "ZEBRA"');
        for (const answer of answers) expect(answer).not.toContain("ZEBRA forty");
      }
      await bastion.turn("sales", "And your own?", { calls: [search("forty")] });
      expect((await lastAnswer(bastion))?.text).toContain("ZEBRA forty");
    });

    it("shows one line per turn while it runs, and shows it again after a re-read and a restart", async () => {
      const provider = await bench.provider(name);
      // The real clock, which dates the messages too: a line sorts among them by its time.
      const bastion = await bench.start(provider, { timeZone: ZONE });
      await bastion.agent("chief");
      await bastion.turn("chief", "Look once", { calls: [search("ceiling")], answer: "Once." });
      await bastion.turn("chief", "No need to look", { answer: "Right." });
      await bastion.turn("chief", "Look three times", {
        calls: [search("a"), search("b"), { tool: "timeline", arguments: { from: "2026-12-01" } }],
        answer: "Thrice.",
      });

      await screenAtRest(bastion, "chief");
      // While each turn ran, the line stood after the person's message, before the answer came.
      const running = bastion.events.flatMap((event) =>
        event.type === "conversation" && event.snapshot.activeTurnId
          ? lookupLines(event.snapshot.messages).filter(
              (line) => line.turnId === event.snapshot.activeTurnId,
            )
          : [],
      );
      expect([...new Set(running.map((line) => line.text))]).toEqual([
        "Consulted memory",
        "Consulted memory (2 lookups)",
        "Consulted memory (3 lookups)",
      ]);

      const expected = [
        ["user", "Look once"],
        ["system", "Consulted memory"],
        ["assistant", "Once."],
        ["user", "No need to look"],
        ["assistant", "Right."],
        ["user", "Look three times"],
        ["system", "Consulted memory (3 lookups)"],
        ["assistant", "Thrice."],
      ];
      const seen = (messages: Array<{ author: string; text: string }> = []) =>
        messages.map((message) => [message.author, message.text]);
      expect(seen(bastion.shown("chief")?.messages)).toEqual(expected);
      const read = await bastion.agents.readConversation("chief");
      expect(seen(read.messages)).toEqual(expected);
      const lines = lookupLines(read.messages);
      await bastion.agents.stop();

      const again = await bench.start(provider, { timeZone: ZONE });
      expect(seen((await again.agents.readConversation("chief")).messages)).toEqual(expected);
      expect(seen((await again.agents.readConversation("chief")).messages)).toEqual(expected);
      await again.agents.stop();
      // Each line has its turn's id, and a time from the person's message to the first lookup.
      const calls = (await bench.record("chief")).filter((event) => event.visibility === "trace");
      for (const line of lines) {
        const first = calls.find((event) => event.turnId === line.turnId);
        const asked = read.messages.find(
          (message) => message.turnId === line.turnId && message.author === "user",
        );
        expect(line.id).toBe(`memory-lookup-${first?.turnId}`);
        expect(line.createdAt >= (asked?.createdAt ?? "9")).toBe(true);
        expect(Date.parse(line.createdAt)).toBeLessThanOrEqual(first?.at ?? 0);
      }
      const log = await conversationLogText(bench.userData);
      expect(log).toContain("Thrice.");
      expect(log).not.toContain("Consulted memory");
      expect(log).not.toContain("memory-lookup");
    });

    it("keeps the line in its own turn when other messages were queued while it ran", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, { timeZone: ZONE });
      await bastion.agent("chief");
      const texts = ["First", "Second", "Third"];
      for (const text of texts) {
        await provider.script({ when: text, calls: [search("x")], answer: `${text} answered` });
      }
      let last: string | undefined;
      for (const text of texts) {
        const sent = await bastion.agents.sendMessage({ botId: "chief", text });
        last = sent.deliveries[0]?.id;
        await new Promise((resolve) => setTimeout(resolve, 3));
      }
      await bastion.ended("chief", last);
      // Read back, an answer is dated by when its message was sent: before the lookup was made.
      const { messages } = await bastion.agents.readConversation("chief");
      const said = messages.map((message) => message.text);
      for (const text of texts) {
        const line = said.indexOf(`${text} answered`) - 1;
        expect(messages[line]).toMatchObject({
          text: "Consulted memory",
          turnId: messages[line + 1]?.turnId,
        });
        expect(said.indexOf(text)).toBeLessThan(line);
      }
    });

    it("shows no line for a call that was refused before the record was read", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, fixed);
      await bastion.agent("chief");
      const refused = { tool: "timeline", arguments: { from: "ontem" } };
      await bastion.turn("chief", "Look badly", { calls: [refused] });
      await bastion.turn("chief", "Look again", { calls: [refused, search("x")] });
      expect((await provider.answers())[0]?.text).toContain('Invalid date "ontem"');
      const lines = async (running: Bastion) =>
        lookupLines((await running.agents.readConversation("chief")).messages).map(
          (line) => line.text,
        );
      expect(await lines(bastion)).toEqual(["Consulted memory"]);
      await bastion.agents.stop();
      expect(await lines(await bench.start(provider, fixed))).toEqual(["Consulted memory"]);
    });

    it("never returns a lookup from a later one", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, fixed);
      await bastion.agent("chief");
      await bastion.turn("chief", "Look for it", { calls: [search("QUOKKA")] });
      await bastion.turn("chief", "Again", {
        calls: [
          search("QUOKKA"),
          search("bastion_memory"),
          { tool: "timeline", arguments: { from: "2026-12-19" } },
        ],
      });
      const [again, tools, day] = (await provider.answers()).slice(-3);
      expect(again?.text).toContain('Nothing found in memory for "QUOKKA"');
      expect(tools?.text).toContain('Nothing found in memory for "bastion_memory"');
      expect(day?.text).toContain("Look for it");
      expect(day?.text).not.toContain("QUOKKA");
      await bastion.agents.stop();
      const lookups = (await bench.record("chief")).filter((event) =>
        event.tool?.startsWith("bastion_memory."),
      );
      expect(lookups).toHaveLength(8);
      expect(new Set(lookups.map((event) => event.visibility))).toEqual(new Set(["trace"]));
      expect(new Set(lookups.map((event) => event.provider))).toEqual(new Set([provider.provider]));
    });

    it("gives an agent that already has a session the tools without a reset", async () => {
      const provider = await bench.provider(name);
      const before = await bench.start(provider, { ...fixed, memory: { mode: "off" } });
      await before.agent("chief");
      await before.turn("chief", "The code is WOMBAT");
      const threadId = before.store.find("chief")?.threadId;
      expect(threadId).toBeTruthy();
      expect((await provider.sessions()).map((session) => session.memoryTools)).toEqual([[]]);
      await before.agents.stop();

      const bastion = await bench.start(provider, fixed);
      await bastion.turn("chief", "Which code?", {
        calls: [
          { ...search("WOMBAT", { types: ["person"] }), namespace: lateMemoryNamespace(name) },
        ],
      });
      expect(await provider.sessions()).toMatchObject([
        { how: "started", memoryTools: [] },
        { how: "resumed", id: threadId, memoryTools: TOOLS },
      ]);
      expect(bastion.store.find("chief")?.threadId).toBe(threadId);
      expect((await lastAnswer(bastion))?.text).toContain("The code is WOMBAT");
      const { messages } = await bastion.agents.readConversation("chief");
      expect(messages.map((message) => message.itemType)).not.toContain(
        INSTRUCTIONS_UPDATED_ITEM_TYPE,
      );
    });

    it("finds a job it did before and opens it by its number, as a lookup and never as a step", async () => {
      const provider = await bench.provider(name);
      const first = await bench.start(provider, { ...fixed, extraTools: scenario });
      await first.agent("chief");
      await first.turn("chief", "Monte o relatório semanal de vendas", {
        calls: [step("sales"), step("save_report")],
        answer: "Está em report.md.",
      });
      await waitFor(async () => (await first.agents.jobMemories("chief")).length === 1);
      const [job] = await first.agents.jobMemories("chief");
      if (!job) throw new Error("No job.");
      await first.agents.stop();

      now += 7 * 24 * 60 * 60_000;
      const bastion = await bench.start(provider, { ...fixed, extraTools: scenario });
      await bastion.turn("chief", "Faz de novo, por favor", {
        calls: [
          search("relatório semanal"),
          open(job.number),
          open(`job ${job.number}`),
          open(String(job.number)),
          open(job.id),
          open(-999_999),
        ],
        answer: "Fiz.",
      });
      const [found, opened, named, digits, entry, unknown] = (await provider.answers()).slice(-6);
      expect(found?.text.split("\n")[3]).toBe(
        `job ${job.number} [2026-12-19 14:23 Sat] not grouped yet: "Monte o relatório semanal de vendas"`,
      );
      expect(opened?.success).toBe(true);
      expect(opened?.text).toMatch(
        /^A job you did before, on 2026-12-19\. Bastion wrote it from the record\.\n/,
      );
      // The body as it was stored: the turn that asks is under way and not in it yet.
      expect(opened?.text).toContain(`\n${job.body}\n=== end of the jobs ===\n`);
      // As text too, where the provider lets it through: the real Claude refuses it by its schema.
      expect(named).toEqual(opened);
      expect(digits).toEqual(opened);
      expect(entry?.text).toContain(
        `This entry began a job: bastion_memory.open with id ${job.number} shows how it was done.`,
      );
      expect(unknown).toMatchObject({
        success: false,
        text: expect.stringMatching(/^No job -999999 in memory\. Tell the person/),
      });

      // One line for the turn, that counts each lookup once.
      const { messages } = await bastion.agents.readConversation("chief");
      const lines = lookupLines(messages).map(({ text }) => text);
      expect(lines).toEqual(["Consulted memory (6 lookups)"]);
      const calls = (await bench.record("chief")).filter((event) =>
        event.tool?.startsWith("bastion_memory."),
      );
      expect(new Set(calls.map(({ visibility }) => visibility))).toEqual(new Set(["trace"]));

      // Many lookups and one step make no job, whoever asks for the build.
      await bastion.turn("chief", "E agora só olhe", {
        calls: [search("relatório"), open(job.number), step("sales")],
      });
      await bastion.agents.buildJobMemories("chief");
      const jobs = await bastion.agents.jobMemories("chief");
      expect(jobs.map(({ number, steps }) => [number, steps])).toEqual([[job.number, 2]]);
      expect(bastion.errors()).not.toContain(MEMORY_UNAVAILABLE_CODE);
    });

    it("answers as before the jobs when they are switched off", async () => {
      const provider = await bench.provider(name);
      const options = { ...fixed, extraTools: scenario };
      const first = await bench.start(provider, options);
      await first.agent("chief");
      await first.turn("chief", "Monte o relatório", {
        calls: [step("sales"), step("save_report")],
      });
      await waitFor(async () => (await first.agents.jobMemories("chief")).length === 1);
      const [job] = await first.agents.jobMemories("chief");
      await first.agents.stop();
      const bastion = await bench.start(provider, { ...options, memory: { processes: false } });
      await bastion.turn("chief", "Look", {
        calls: [search("relatório"), open(job?.number), open(job?.id)],
      });
      const [found, opened, entry] = (await provider.answers()).slice(-3);
      expect(found?.text).not.toContain("Jobs you did");
      expect(opened).toEqual({ success: false, text: `No entry #${job?.number} in memory.` });
      expect(entry?.text).not.toContain("began a job");
    });

    it("answers softly, ends the turn and warns once when the record cannot be read", async () => {
      const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const provider = await bench.provider(name);
      await blockRecord("chief");
      const bastion = await bench.start(provider, fixed);
      await bastion.agent("chief");
      await bastion.turn("chief", "Look for the PRIVATE-WORD", {
        calls: [search("PRIVATE-WORD"), { tool: "open", arguments: { id: 1 } }],
        answer: "I could not check.",
      });
      expect(await provider.answers()).toEqual([
        { text: MEMORY_TOOL_UNAVAILABLE_TEXT, success: false },
        { text: MEMORY_TOOL_UNAVAILABLE_TEXT, success: false },
      ]);
      await screenAtRest(bastion, "chief");
      expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("I could not check.");
      // Memory was not consulted: no line said so, not even for a moment.
      const everShown = bastion.events.flatMap((event) =>
        event.type === "conversation" ? lookupLines(event.snapshot.messages) : [],
      );
      expect(everShown).toEqual([]);
      await bastion.agents.stop();
      expect(
        bastion.events.filter(
          (event) => event.type === "error" && event.code === MEMORY_UNAVAILABLE_CODE,
        ),
      ).toEqual([
        {
          type: "error",
          botId: "chief",
          code: MEMORY_UNAVAILABLE_CODE,
          message: MEMORY_UNAVAILABLE_TEXT,
        },
      ]);
      expect(JSON.stringify(warned.mock.calls)).not.toMatch(/PRIVATE-WORD|chief/);
    });

    it("offers nothing and shows nothing in mode off, and still records", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, { ...fixed, memory: { mode: "off" } });
      await bastion.agent("chief");
      await bastion.turn("chief", "Remember the ceiling", { answer: "Noted." });
      const thread = await bastion.thread();
      await bastion.turn(thread, "Good afternoon");
      expect((await provider.sessions()).flatMap((session) => session.memoryTools)).toEqual([]);
      const { messages } = await bastion.agents.readConversation("chief");
      expect(messages.map((message) => message.text)).toEqual(["Remember the ceiling", "Noted."]);
      await bastion.agents.stop();
      const said = (await bench.record("chief")).filter((event) => event.kind !== "marker");
      expect(said.map((event) => event.text)).toEqual(["Remember the ceiling", "Noted."]);
    });
  });

  it("gives none to the connection setup assistant (Codex)", async () => {
    process.env.OPENBOT_FAKE_SETUP_TOOL = "list";
    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([
      { name: "docs", pluginId: null, tools: {}, serverInfo: { name: "docs" }, authStatus: "none" },
    ]);
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider, fixed);
    await bastion.agents.startConnectionSetup();
    await bastion.agents.sendConnectionSetupMessage("Use the docs MCP from Codex");
    await waitFor(async () => (await provider.turnTexts()).length === 1);
    expect(await provider.sessions()).toMatchObject([{ how: "started", memoryTools: [] }]);
    expect((await provider.sessions())[0]?.instructions).not.toContain("bastion_memory");
    expect((await provider.turnTexts())[0]).not.toContain("[Bastion clock]");
  });

  // Memories of jobs are kept only with a notebook: without one the tools say nothing of them.
  it.each([
    [{}, true],
    [{ processes: false }, false],
    [{ notebook: false }, false],
  ])(
    "tells of the jobs in the tools it hands over as the options say: %j (Codex)",
    async (memory, processes) => {
      const provider = await bench.provider("codex");
      // One session older than the tools, which gets them over the bridge, and one that starts now.
      const before = await bench.start(provider, { ...fixed, memory: { mode: "off" } });
      await before.agent("chief");
      await before.turn("chief", "Good morning");
      await before.agents.stop();
      const bastion = await bench.start(provider, { ...fixed, memory });
      await bastion.turn("chief", "Good afternoon", { calls: [] });
      await bastion.agent("sales");
      await bastion.turn("sales", "Good evening");

      const expected = JSON.parse(JSON.stringify(memoryDynamicTools({ processes })));
      const requests = await protocolMessages(process.env.OPENBOT_FAKE_CODEX_LOG as string);
      const paramsOf = (method: string) =>
        requests.filter((request) => request.method === method).at(-1)?.params as {
          dynamicTools?: Array<{ name: string }>;
          config?: {
            mcp_servers?: Record<string, { url: string; http_headers: Record<string, string> }>;
          };
        };
      expect(
        paramsOf("thread/start").dynamicTools?.find(
          ({ name }) => name === BASTION_MEMORY_NAMESPACE,
        ),
      ).toEqual(expected);

      const server = paramsOf("thread/resume").config?.mcp_servers?.[BASTION_MEMORY_NAMESPACE];
      if (!server) throw new Error("No bridge.");
      const listed = await fetch(server.url, {
        method: "POST",
        headers: { ...server.http_headers, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      const { result } = (await listed.json()) as {
        result: { tools: Array<{ name: string; description: string; inputSchema: unknown }> };
      };
      expect(
        result.tools.map(({ name, description, inputSchema }) => ({
          type: "function",
          name,
          description,
          inputSchema,
        })),
      ).toEqual(expected.tools);
    },
  );

  it("shows the line while a turn is still running, and refuses to invent one for others (Codex)", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider, fixed);
    await bastion.agent("chief");
    await provider.script({ when: "Keep going", calls: [search("ceiling")], hold: true });
    const sent = await bastion.agents.sendMessage({ botId: "chief", text: "Keep going" });
    await waitFor(async () => (await provider.answers()).length === 1);
    const live = await bastion.agents.readConversation("chief");
    expect(live.activeTurnId).toBe("turn-1");
    expect(lookupLines(live.messages)).toMatchObject([
      { id: "memory-lookup-turn-1", turnId: "turn-1", text: "Consulted memory" },
    ]);
    expect(sent.deliveries).toHaveLength(1);
    // The screen has the turn before it is stopped: what it shows next is the end of it.
    expect(await runningTurn(bastion, "chief")).toBe("turn-1");
    await bastion.agents.interrupt("chief", "turn-1");
    await waitFor(() => !bastion.shown("chief")?.activeTurnId);
    expect(lookupLines(bastion.shown("chief")?.messages)).toHaveLength(1);
  });

  it("answers what is not there, no date and no entry with the fixed texts, never over the cap (Codex)", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider, fixed);
    await bastion.agent("chief");
    const long = `LONG ${"palavra ".repeat(8_000)}FIM`;
    await bastion.turn("chief", long);
    const entry = (await bench.record("chief")).find((event) => event.text === long);
    await bastion.turn("chief", "Try everything", {
      calls: [
        search("inexistente"),
        search("palavra", { from: "19/12/2026" }),
        { tool: "open", arguments: { id: 999_999 } },
        { tool: "timeline", arguments: { from: "2020-01-01", to: "2020-01-02" } },
        { tool: "open", arguments: { id: entry?.id } },
        { tool: "open", arguments: { id: entry?.id, offset: 64_000 } },
        { tool: "forget", arguments: {} },
      ],
    });
    const answers = await provider.answers();
    expect(answers[0]?.text).toMatch(/^Nothing found in memory for "inexistente"/);
    expect(answers[1]).toEqual({
      success: false,
      text: 'Invalid date "19/12/2026". Use YYYY-MM-DD or YYYY-MM-DDTHH:mm (local time).',
    });
    expect(answers[2]).toEqual({ success: false, text: "No entry #999999 in memory." });
    expect(answers[3]?.text).toContain("Nothing in memory between 2020-01-01 and 2020-01-02.");
    expect(answers[4]?.text).toContain("LONG palavra");
    expect(answers[4]?.text).toMatch(/offset/);
    expect(answers[5]?.text).toContain("FIM");
    expect(answers[6]?.success).toBe(false);
    for (const answer of answers) {
      expect(answer.text.length).toBeLessThanOrEqual(MEMORY_OUTPUT_MAX_CHARS);
    }
    // Every one of them was answered as a tool, never refused as a request.
    expect(answers).toHaveLength(7);
  });

  it("refuses a memory call in mode off as main does, and shows no line for lookups made before (Codex)", async () => {
    const provider = await bench.provider("codex");
    const first = await bench.start(provider, fixed);
    await first.agent("chief");
    await first.turn("chief", "Look once", { calls: [search("x")] });
    await first.agents.stop();
    const bastion = await bench.start(provider, { ...fixed, memory: { mode: "off" } });
    await bastion.turn("chief", "Look anyway", { calls: [search("Look")] });
    expect(await lastAnswer(bastion)).toMatchObject({ success: false });
    expect((await lastAnswer(bastion))?.text).not.toContain("Memory is unavailable");
    const { messages } = await bastion.agents.readConversation("chief");
    expect(messages.map((message) => message.text)).toEqual([
      "Look once",
      "Ok.",
      "Look anyway",
      "Ok.",
    ]);
    await bastion.agents.stop();
    // Back in mode search, the refused call is still no lookup; the one that was answered is.
    const again = await bench.start(provider, fixed);
    const lines = lookupLines((await again.agents.readConversation("chief")).messages);
    expect(lines.map(({ turnId }) => turnId)).toEqual(["turn-1"]);
  });

  it("lets Claude find after a switch what a tool returned on Codex, with the switch in the timeline", async () => {
    const codex = await bench.provider("codex");
    const claude = await bench.provider("claude");
    const bastion = await bench.start(codex, { ...claude.options, ...fixed });
    await bastion.agent("chief");
    await bastion.store.getOrCreate("edital", `Edital ${PROTOCOL}`);
    await bastion.turn("chief", "Who is there?", {
      calls: [listAgents, search("nothing yet")],
      answer: "Listed.",
    });
    await bastion.agents.updateBot({ botId: "chief", model: claude.model });
    await bastion.turn(
      "chief",
      "What was the protocol?",
      {
        calls: [
          search(PROTOCOL),
          { tool: "timeline", arguments: { from: localTime(NOW, ZONE).date } },
        ],
      },
      claude,
    );
    const [found, day] = await claude.answers();
    expect(found?.text).toMatch(/tool openbot\.list_agents result: .*2026\/001\.234-5/);
    expect(day?.text).toContain("Switched from Codex");
    // The transcript Claude was handed says what was said, not that memory was consulted.
    const [handed] = await claude.turnTexts();
    expect(handed).toContain("<transcript>");
    expect(handed).toContain("Listed.");
    expect(handed).not.toContain("Consulted memory");
    const { messages } = await bastion.agents.readConversation("chief");
    expect(lookupLines(messages).map((line) => line.text)).toEqual([
      "Consulted memory",
      "Consulted memory (2 lookups)",
    ]);
  });
});
