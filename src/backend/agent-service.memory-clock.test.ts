// @vitest-environment node

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ConversationSnapshot, INSTRUCTIONS_UPDATED_ITEM_TYPE } from "../shared/ipc";
import { MEMORY_STANDING_INSTRUCTIONS } from "./memory/agent-memory";
import { systemTimeZone } from "./memory/clock";
import { instructionsBlock } from "./memory/turn-head";
import { fakeClaudeRuntime, waitFor } from "./testing/agent-service-fakes";
import { attachHelpers, type Bastion, MemoryBench, runWorkflowStep } from "./testing/memory-bench";
import { conversationLogText, MEMORY_PROVIDERS, turnItems } from "./testing/memory-providers";
import { screenAtRest } from "./testing/screen";

/**
 * What tells an agent the time and that it has a memory, in a real AgentService over the four
 * provider fakes: the clock line at the head of each turn and the paragraph of its instructions.
 * The agent reads both; the person sees neither.
 */

const ZONE = "America/Sao_Paulo";
/** 2026-12-19 14:23, a Saturday, in São Paulo. */
const NOW = Date.parse("2026-12-19T17:23:00Z");
const DAY = 24 * 60 * 60_000;
const LINE = "[Bastion clock] 2026-12-19 14:23 Saturday, America/Sao_Paulo (UTC-03:00)";
const PARAGRAPH =
  "Bastion keeps a searchable, dated record of this whole conversation, tool results included. Your context may have been shortened: before saying you do not remember, or when something from earlier seems missing, use bastion_memory.search, then bastion_memory.open for a full entry or bastion_memory.timeline for a period. Say when the information is from and where it came from; if nothing is found, say so and do not guess. Each message starts with a [Bastion clock] line with the current local date and time; the person did not write it.";

let bench: MemoryBench;
let now: number;
/**
 * The resume notice and the notebook are off: they came in phase 02, stand between the clock line
 * and the message, and would change the exact texts these tests are about.
 */
const fixed = {
  clock: () => now,
  timeZone: ZONE,
  memory: { notice: false, notebook: false },
};

beforeEach(async () => {
  now = NOW;
  bench = await MemoryBench.open();
});

afterEach(async () => {
  await bench.close();
});

const times = (text: string, part: string) => text.split(part).length - 1;

/** Every conversation the screen ever got, as one text. */
const everShown = (bastion: Bastion) =>
  JSON.stringify(
    bastion.events.flatMap((event) => (event.type === "conversation" ? [event.snapshot] : [])),
  );
const texts = (snapshot: ConversationSnapshot) => snapshot.messages.map((message) => message.text);

/** Waits until an agent's queue holds this many deliveries, all completed. */
async function idle(bastion: Bastion, botId: string, deliveries: number): Promise<void> {
  await waitFor(() => {
    const queue = bastion.agents.listQueue(botId).deliveries;
    return queue.length === deliveries && queue.every((item) => item.status === "completed");
  });
}

describe.sequential("AgentService clock line and standing paragraph", () => {
  describe.each(MEMORY_PROVIDERS)("on %s", (name) => {
    it("heads every turn with the line, whoever wrote: the person, a routine, research, a teammate", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, fixed);
      await bastion.agent("chief");
      await bastion.agent("sales");
      await bastion.turn("chief", "Good morning");
      now += 60_000;
      await bastion.agents.enqueueRoutineMessage({
        botId: "chief",
        text: "Weekly numbers",
        idempotencyKey: "routine.r.1",
      });
      await idle(bastion, "chief", 2);
      await bastion.agents.researchPorts().deliver({
        botId: "chief",
        runId: "run-1",
        text: "It costs R$ 12,00.",
        idempotencyKey: "research.run-1",
      });
      await idle(bastion, "chief", 3);
      await bastion.turn("chief", "Ask sales", {
        calls: [
          {
            namespace: "openbot",
            tool: "send_message",
            arguments: { recipientBotIds: ["sales"], text: "Your report, please.", paths: [] },
          },
        ],
      });
      await idle(bastion, "sales", 1);
      // Bastion brings the teammate's answer back as a message of its own.
      await idle(bastion, "chief", 5);
      const thread = await bastion.thread();
      now += DAY;
      await bastion.turn(thread, "Good afternoon");

      const sent = await provider.turnTexts();
      const later = LINE.replace("14:23", "14:24");
      const nextDay = later.replace("2026-12-19", "2026-12-20").replace("Saturday", "Sunday");
      expect(sent).toEqual([
        `${LINE}\n\nGood morning`,
        `${later}\n\nWeekly numbers`,
        expect.stringMatching(/^\[Bastion clock\] .*\n\nDelegated research run-1 finished\./),
        `${later}\n\nAsk sales`,
        expect.stringMatching(/^\[Bastion clock\] .*\n\nMessage from .* teammate Chief /),
        expect.stringMatching(/^\[Bastion clock\] .*\n\nMessage from .* teammate Sales /),
        `${nextDay}\n\nGood afternoon`,
      ]);
      for (const text of sent) expect(times(text, "[Bastion clock]")).toBe(1);

      // The paragraph stands once in the instructions, and the time never does.
      const sessions = await provider.sessions();
      expect(sessions.map((session) => session.how)).toEqual(["started", "started", "started"]);
      for (const { instructions } of sessions) {
        expect(times(instructions, PARAGRAPH)).toBe(1);
        expect(instructions).not.toContain("2026-12-");
      }

      // Neither shows, and neither is what anybody said.
      for (const botId of ["chief", "sales", thread]) await screenAtRest(bastion, botId);
      const seen = everShown(bastion);
      expect(seen).toContain("Weekly numbers");
      for (const botId of ["chief", "sales", thread]) {
        const { messages } = await bastion.agents.readConversation(botId);
        expect(JSON.stringify(messages)).not.toMatch(/Bastion clock|searchable, dated record/);
        expect(messages.map((message) => message.itemType)).not.toContain(
          INSTRUCTIONS_UPDATED_ITEM_TYPE,
        );
      }
      expect(seen).not.toMatch(/Bastion clock|searchable, dated record/);
      await bastion.agents.stop();
      for (const botId of ["chief", "sales", thread]) {
        const record = JSON.stringify(await bench.record(botId));
        expect(record).toContain('"kind":"message"');
        expect(record).not.toContain("Bastion clock");
      }
    });

    it("sends a text that starts with a slash as it is, and heads the next one", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, fixed);
      await bastion.agent("chief");
      await bastion.turn("chief", "/compact keep the numbers");
      await bastion.turn("chief", "What does /compact do?");
      expect(await provider.turnTexts()).toEqual([
        "/compact keep the numbers",
        `${LINE}\n\nWhat does /compact do?`,
      ]);
      const { messages } = await bastion.agents.readConversation("chief");
      expect(messages[0]?.text).toBe("/compact keep the numbers");
      await bastion.agents.stop();
      const said = (await bench.record("chief")).filter((event) => event.kind === "message");
      expect(said.map((event) => event.text)).toEqual([
        "/compact keep the numbers",
        "What does /compact do?",
      ]);
    });

    it("never shows the line when the conversation is read again, also after a restart", async () => {
      const provider = await bench.provider(name);
      const first = await bench.start(provider, fixed);
      await first.agent("chief");
      await first.turn("chief", "The ceiling is 35", { answer: "Noted." });
      await first.turn("chief", "And the floor is 10", { answer: "Noted too." });
      const expected = ["The ceiling is 35", "Noted.", "And the floor is 10", "Noted too."];
      expect(texts(await first.agents.readConversation("chief"))).toEqual(expected);
      await first.agents.stop();

      const bastion = await bench.start(provider, fixed);
      expect(texts(await bastion.agents.readConversation("chief"))).toEqual(expected);
      await bastion.turn("chief", "Which is it?", { answer: "35 and 10." });
      const read = await bastion.agents.readConversation("chief");
      expect(texts(read)).toEqual([...expected, "Which is it?", "35 and 10."]);
      // Each turn read back is the one Bastion sent: its message is known by its delivery.
      const asked = read.messages.filter((message) => message.author === "user");
      expect(asked.map((message) => message.delivery?.status)).toEqual([
        "completed",
        "completed",
        "completed",
      ]);
      await screenAtRest(bastion, "chief");
      expect(everShown(bastion)).not.toContain("Bastion clock");
      await bastion.agents.stop();
      const log = await conversationLogText(bench.userData);
      expect(log).toContain("35 and 10.");
      expect(log).not.toContain("Bastion clock");
    });

    it("gives an existing session the paragraph without a reset or an Instructions updated line", async () => {
      const provider = await bench.provider(name);
      const before = await bench.start(provider, { ...fixed, memory: { mode: "off" } });
      await before.agent("chief");
      await before.turn("chief", "Good morning");
      const threadId = before.store.find("chief")?.threadId;
      await before.agents.stop();

      const bastion = await bench.start(provider, fixed);
      await bastion.turn("chief", "Good afternoon");
      const sessions = await provider.sessions();
      expect(sessions.map((session) => times(session.instructions, PARAGRAPH))).toEqual([0, 1]);
      expect(sessions[1]).toMatchObject({ how: "resumed", id: threadId });
      expect(bastion.store.find("chief")?.threadId).toBe(threadId);
      const { messages } = await bastion.agents.readConversation("chief");
      expect(messages.map((message) => [message.author, message.text])).toEqual([
        ["user", "Good morning"],
        ["assistant", "Ok."],
        ["user", "Good afternoon"],
        ["assistant", "Ok."],
      ]);
      // Claude takes the paragraph only in a message: its new instructions go once, before it.
      const changed = name === "claude" ? [instructionsBlock(sessions[1]?.instructions ?? "")] : [];
      expect(await turnItems(provider)).toEqual([
        ["Good morning"],
        [...changed, `${LINE}\n\nGood afternoon`],
      ]);
    });

    it("gives neither to a workflow step or a research child", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, fixed, attachHelpers);
      await bastion.agent("chief");
      await bastion.turn("chief", "Research the price", {
        calls: [
          {
            namespace: "openbot",
            tool: "research",
            arguments: { question: "How much?", route: "ephemeral", reason: "one page" },
          },
        ],
      });
      await waitFor(async () => (await provider.sessions()).length === 2);
      await waitFor(async () => (await provider.turnTexts()).length >= 2);
      await runWorkflowStep(bastion, "chief", "Summarize the survey.");

      const [own, ...children] = await provider.sessions();
      // The agent's own session has the paragraph beside the rules of research.
      expect(times(own?.instructions ?? "", PARAGRAPH)).toBe(1);
      expect(own?.instructions).toContain("Delegated research:");
      expect(children).toHaveLength(2);
      for (const child of children) {
        expect(child.instructions).not.toMatch(/bastion_memory|Bastion clock/);
      }
      const sent = await provider.turnTexts();
      const foreign = sent.filter(
        (text) => text.includes("How much?") || text.includes("Summarize the survey."),
      );
      expect(foreign.length).toBeGreaterThanOrEqual(2);
      const childTurns = foreign.filter((text) => !text.includes("Delegated research"));
      for (const text of childTurns) expect(text).not.toContain("Bastion clock");
      expect(childTurns.length).toBeGreaterThanOrEqual(2);
    });

    it("has neither in mode off", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, { ...fixed, memory: { mode: "off" } });
      await bastion.agent("chief");
      await bastion.turn("chief", "Good morning");
      const thread = await bastion.thread();
      await bastion.turn(thread, "Good afternoon");
      expect(await provider.turnTexts()).toEqual(["Good morning", "Good afternoon"]);
      for (const { instructions } of await provider.sessions()) {
        expect(instructions).not.toMatch(/bastion_memory|Bastion clock|searchable, dated/);
      }
    });

    it("lists the day before yesterday of the injected clock as that local day", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, fixed);
      await bastion.agent("chief");
      // 23:30 of the 17th and 00:30 of the 18th in São Paulo: both are the 18th in UTC.
      now = Date.parse("2026-12-18T02:30:00Z");
      await bastion.turn("chief", "Late on the 17th");
      now = Date.parse("2026-12-18T03:30:00Z");
      await bastion.turn("chief", "Early on the 18th");
      now = NOW;
      await bastion.turn("chief", "What did I ask the day before yesterday?", {
        calls: [{ tool: "timeline", arguments: { from: "2026-12-17", to: "2026-12-17" } }],
      });
      const [listed] = await provider.answers();
      expect(listed?.text).toContain("[2026-12-17 23:30 Thu] person: Late on the 17th");
      expect(listed?.text).not.toContain("Early on the 18th");
    });
  });

  it("states the paragraph of the execution map, word for word", () => {
    expect(MEMORY_STANDING_INSTRUCTIONS).toBe(PARAGRAPH);
  });

  it("puts the line before the transcript a new provider gets, which is still sent, and not in it", async () => {
    const codex = await bench.provider("codex");
    const claude = await bench.provider("claude");
    const bastion = await bench.start(codex, { ...claude.options, ...fixed });
    await bastion.agent("chief");
    await bastion.turn("chief", "The ceiling is 35", { answer: "Noted." });
    // Read back from Codex first: what it holds is headed by the line.
    await bastion.agents.readConversation("chief");
    await bastion.agents.updateBot({ botId: "chief", model: claude.model });
    await bastion.turn("chief", "What is the ceiling?", { answer: "35." }, claude);
    const [handed] = await claude.turnTexts();
    expect(handed?.startsWith(`${LINE}\n\n[Bastion]`)).toBe(true);
    expect(handed).toContain("<transcript>");
    expect(handed).toContain("The ceiling is 35");
    expect(handed?.endsWith("What is the ceiling?")).toBe(true);
    expect(times(handed ?? "", "[Bastion clock]")).toBe(1);
    expect(times((await claude.sessions())[0]?.instructions ?? "", PARAGRAPH)).toBe(1);
    expect(JSON.stringify(await bastion.agents.readConversation("chief"))).not.toMatch(
      /Bastion clock|<transcript>/,
    );
  });

  it("sends a command alone in its item after changed instructions, and the instructions again with the next message (Claude)", async () => {
    const provider = await bench.provider("claude");
    const bastion = await bench.start(provider, fixed);
    await bastion.agent("chief");
    await bastion.turn("chief", "Good morning");
    await bastion.agents.updateBot({ botId: "chief", description: "Looks after the numbers." });
    // The screen puts both in order by the millisecond, and no person edits and sends within one:
    // when the message is dated in the edit's own, the line of the edit can stand after it.
    const edited = Date.parse(bastion.store.find("chief")?.instructionsUpdatedAt ?? "");
    await waitFor(() => Date.now() > edited);
    await bastion.turn("chief", "/compact");
    await bastion.turn("chief", "Good afternoon");
    await bastion.turn("chief", "Good evening");

    const items = await turnItems(provider);
    const instructions = (await provider.sessions()).at(-1)?.instructions ?? "";
    expect(instructions).toContain("Looks after the numbers.");
    const block = instructionsBlock(instructions);
    expect(items).toEqual([
      [`${LINE}\n\nGood morning`],
      // Claude Code runs a command only at the start of its text: it has no clock line either.
      [block, "/compact"],
      // It may have run without the model reading the instructions.
      [block, `${LINE}\n\nGood afternoon`],
      [`${LINE}\n\nGood evening`],
    ]);
    // The person sees none of it, only that the instructions changed.
    const { messages } = await bastion.agents.readConversation("chief");
    expect(messages.map((message) => message.text)).toEqual([
      ...["Good morning", "Ok.", "Instructions updated"],
      ...["/compact", "Good afternoon", "Good evening"].flatMap((text) => [text, "Ok."]),
    ]);
  });

  /** Memory as an app has it, on the system's clock: the one that dates what is said. */
  const everything = { clock: Date.now, timeZone: ZONE };
  const CEILING = "remember that the ceiling is 35";
  const NOTE = {
    namespace: "bastion_notebook",
    tool: "note",
    arguments: { text: "The ceiling is 35", quote: CEILING },
  };

  it("sends changed instructions as an item of their own, and the transcript after the blocks (Claude)", async () => {
    const claude = await bench.provider("claude");
    const codex = await bench.provider("codex");
    const bastion = await bench.start(claude, {
      ...codex.options,
      ...claude.options,
      ...everything,
    });
    const instructed = async () => (await claude.sessions()).at(-1)?.instructions ?? "";
    await bastion.agent("chief");
    await bastion.turn("chief", CEILING, { calls: [NOTE], answer: "Noted." });
    await bastion.agents.updateBot({ botId: "chief", description: "Looks after the numbers." });
    await bastion.turn("chief", "Good afternoon");
    expect(await instructed()).toContain("Looks after the numbers.");
    expect((await turnItems(claude)).at(-1)).toEqual([
      instructionsBlock(await instructed()),
      expect.stringMatching(
        /^\[Bastion clock\] [^\n]*\n\n\[Bastion notebook changes\] (?:(?!<transcript>)[\s\S])*\n\[end of Bastion notebook changes\]\n\nGood afternoon$/,
      ),
    ]);

    await bastion.agents.updateBot({ botId: "chief", model: codex.model });
    await bastion.turn("chief", "Said on Codex", {}, codex);
    await bastion.agents.updateBot({ botId: "chief", description: "Looks after the letters." });
    await bastion.agents.updateBot({ botId: "chief", model: claude.model });
    await bastion.turn("chief", "Back on Claude", {}, claude);
    expect(await instructed()).toContain("Looks after the letters.");
    expect((await turnItems(claude)).at(-1)).toEqual([
      instructionsBlock(await instructed()),
      // Another session was told of the notebook last, so this one gets it whole.
      expect.stringMatching(
        /^\[Bastion clock\] [^\n]*\n\n\[Bastion resume notice\] [\s\S]*\n\[end of Bastion resume notice\]\n\n\[Bastion notebook\] (?:(?!<transcript>)[\s\S])*\n\[end of Bastion notebook\]\n\n\[Bastion\] [^\n]*\n<transcript>\n[\s\S]*Said on Codex\n[\s\S]*\n<\/transcript>\n\nBack on Claude$/,
      ),
    ]);
    expect(bastion.errors()).toEqual([]);
  });

  it.each([
    ["after a clock line and blocks", {}],
    // As every Claude session from before memory: no clock line follows the instructions.
    ["with nothing else before the message", { memory: { mode: "off" as const } }],
  ])(
    "reads back only what the person said after changed instructions, %s (Claude)",
    async (_, mode) => {
      const provider = await bench.provider("claude");
      const first = await bench.start(provider, { ...everything, ...mode });
      await first.agent("chief");
      const calls = "memory" in mode ? [] : [NOTE];
      await first.turn("chief", CEILING, { calls, answer: "Noted." });
      await first.agents.updateBot({ botId: "chief", description: "Looks after the numbers." });
      await first.turn("chief", "Good afternoon", { answer: "Hello." });
      const [block, message] = (await turnItems(provider)).at(-1) ?? [];
      expect(block).toBe(instructionsBlock((await provider.sessions()).at(-1)?.instructions ?? ""));
      if ("memory" in mode) expect(message).toBe("Good afternoon");
      else expect(message).toMatch(/^\[Bastion clock\] [\s\S]*\[end of Bastion notebook changes\]/);
      await first.agents.stop();

      // With all that Bastion kept of the conversation gone, what is left is the session.
      await rm(join(bench.userData, "memory"), { recursive: true, force: true });
      await rm(join(bench.userData, "mailbox.json"));
      await rm(join(bench.userData, "conversation-log.json"), { force: true });
      const bastion = await bench.start(provider, everything);
      const words = [CEILING, "Noted.", "Good afternoon", "Hello."];
      const said = async () =>
        (await bastion.agents.memoryEvents("chief"))
          .filter(({ kind }) => kind === "message" || kind === "answer")
          .map(({ text }) => text);
      const { messages } = await bastion.agents.readConversation("chief");
      // Claude dates nothing it gives back, and the queue that did is gone: only the order is lost.
      const inAnyOrder = (all: string[]) => [...all].sort();
      const shown = messages.filter(({ itemType }) => itemType !== INSTRUCTIONS_UPDATED_ITEM_TYPE);
      expect(inAnyOrder(shown.map(({ text }) => text))).toEqual(inAnyOrder(words));
      await waitFor(async () => (await said()).length >= words.length);
      expect(inAnyOrder(await said())).toEqual(inAnyOrder(words));
      await bastion.agents.stop();

      const log = await conversationLogText(bench.userData);
      for (const text of words) expect(log).toContain(text);
      const record = JSON.stringify(await bench.record("chief"));
      for (const kept of [JSON.stringify(messages), everShown(bastion), record, log]) {
        expect(kept).not.toMatch(/bastion_instructions|Looks after the numbers|Bastion clock/);
      }
    },
  );

  it("tells an agent that asks for the time the same time as the line (Claude)", async () => {
    const provider = await bench.provider("codex");
    const claude = fakeClaudeRuntime(bench.root);
    const bastion = await bench.start(
      { ...provider, provider: "claude", options: { providers: { claude: claude.runtime } } },
      fixed,
    );
    claude.client?.emit("request", { id: "time", method: "currentTime/read", params: {} });
    await waitFor(() => claude.responses.length > 0);
    expect(claude.responses).toEqual([{ id: "time", result: { currentTimeAt: NOW / 1_000 } }]);
    expect(bastion.errors()).toEqual([]);
  });

  it("takes the system's zone and time for a zone or a clock that cannot be used (Codex)", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider, {
      timeZone: "Mars/Olympus",
      clock: () => Number.NaN,
    });
    await bastion.agent("chief");
    await bastion.turn("chief", "Good morning");
    const [sent] = await provider.turnTexts();
    expect(sent).toMatch(/^\[Bastion clock\] \d{4}-\d{2}-\d{2} \d{2}:\d{2} [A-Z][a-z]+day, /);
    expect(sent).toContain(`, ${systemTimeZone()} (UTC`);
  });
});
