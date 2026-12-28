// @vitest-environment node

import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSnapshot } from "../shared/ipc";
import { AcpAgentClient } from "./acp-client";
import type { AgentServiceOptions, MemoryRecoveryObservation } from "./agent-service";
import { CodexAppServerClient } from "./app-server-client";
import { CopilotAgentClient } from "./copilot-client";
import { type MemoryEvent, MemoryStore } from "./memory";
import { AgentMemory } from "./memory/agent-memory";
import { messageKey } from "./memory/events";
import { nativeToolCall, nativeToolResult } from "./memory/native-tools";
import type { StoredToolsReading } from "./memory/recovered-tools";
import { fakeClaudeRuntime, protocolMessages, waitFor } from "./testing/agent-service-fakes";
import { claudeCode } from "./testing/claude-code-fake";
import { type Bastion, MemoryBench } from "./testing/memory-bench";
import type { MemoryProvider, ScriptedTurn } from "./testing/memory-providers";

/**
 * What tools returned before an agent had a memory record, as far as the provider's stored sessions
 * still hold it: it enters the record in the background, once, and the conversation on screen stays
 * as it is. What an entry is, is tested in ./memory/recovered-tools.test.ts; how it is written, in
 * ./memory/agent-memory.test.ts. Here: when the service asks for it, and of which session.
 */

const DAY = 24 * 60 * 60 * 1_000;
/** How long before the update the old conversations of these tests happened. */
const AGO = 30 * DAY;
const STATE_FILES = ["bots.json", "mailbox.json", "conversation-log.json"];

let bench: MemoryBench;
let recoveries: MemoryRecoveryObservation[];

beforeEach(async () => {
  bench = await MemoryBench.open();
  recoveries = [];
  process.env.OPENBOT_FAKE_STORED_TOOLS = "1";
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await bench.close();
});

const turnsPath = () => join(bench.root, "codex-script.json.turns");
const forgetRecords = () => rm(join(bench.userData, "memory"), { recursive: true, force: true });

/** The profile, and what the provider holds of it, go a month back and lose their memory records. */
async function makeItOld(provider?: MemoryProvider): Promise<void> {
  for (const name of STATE_FILES) {
    const path = join(bench.userData, name);
    const text = await readFile(path, "utf8");
    await writeFile(
      path,
      text.replace(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g, (_, date: string) =>
        JSON.stringify(new Date(Date.parse(date) - AGO).toISOString()),
      ),
    );
  }
  if (provider?.stored) await provider.stored.age(AGO);
  else {
    const turns = await readFile(turnsPath(), "utf8");
    await writeFile(
      turnsPath(),
      turns.replace(/"(startedAtMs|completedAtMs)":(\d+)/g, (_, name, at) => {
        return `"${name}":${Number(at) - AGO}`;
      }),
    );
  }
  await forgetRecords();
}

/** Bastion on this bench, with what it tells of each recovery kept in `recoveries`. */
const start = (provider: MemoryProvider, options: AgentServiceOptions = {}): Promise<Bastion> =>
  bench.start(provider, {
    observeMemory: (event) => {
      if (event.kind === "recovery") recoveries.push(event);
    },
    ...options,
  });

const shell = (codex: MemoryProvider, id: string, command: string, output: string) => [
  codex.native.called(id, command),
  codex.native.returned(id, command, output),
];

const crmItem = {
  type: "mcpToolCall",
  id: "mcp-1",
  server: "crm",
  tool: "find",
  arguments: { client: "Acme" },
  status: "completed",
  result: { content: [{ type: "text", text: "Contrato CT-5519" }] },
  error: null,
};

/** An agent on Codex whose tools were used a month ago, and that has no memory record. */
async function oldAgent(
  codex: MemoryProvider,
  calls: ScriptedTurn["calls"] = shell(codex, "exec-1", "./protocolo.sh", "Protocolo 7731-QX\n"),
): Promise<ConversationSnapshot> {
  const before = await start(codex);
  await before.agent("chief");
  await before.agent("scout", "Scout");
  await before.turn("chief", "Rode o protocolo", { calls, answer: "Feito." });
  await before.turn("chief", "Obrigado", { answer: "De nada." });
  const isAsked = calls?.some((call) => "tool" in call && call.tool === "send_message");
  // What one agent answers the other comes as one more message, a moment after its turn ended: one
  // still waiting would keep the next Bastion from reading the session at once.
  await waitFor(
    () =>
      !isAsked ||
      before.agents
        .listQueue("chief")
        .deliveries.some(({ sender }) => sender.kind === "bot" && sender.botId === "scout"),
  );
  await waitFor(() =>
    ["chief", "scout"].every((botId) =>
      before.agents.listQueue(botId).deliveries.every(({ status }) => status === "completed"),
    ),
  );
  const screen = await before.agents.readConversation("chief");
  await before.agents.stop();
  await makeItOld();
  recoveries = [];
  return screen;
}

const recovered = (events: MemoryEvent[]) => events.filter(({ origin }) => origin === "recovered");
const tools = (events: MemoryEvent[]) =>
  events
    .filter(({ kind }) => kind === "tool_call" || kind === "tool_result")
    .map(({ kind, tool, text, origin }) => [kind, tool, text, origin]);
const messages = (snapshot: ConversationSnapshot) =>
  snapshot.messages.map(({ id, author, text, status, itemType, turnId }) => ({
    id,
    author,
    text,
    status,
    itemType,
    turnId,
  }));

/** The reads of a thread Codex got so far. */
const reads = async (threadId?: string) =>
  (await protocolMessages(process.env.OPENBOT_FAKE_CODEX_LOG as string)).filter(
    ({ method, params }) =>
      method === "thread/read" &&
      (threadId === undefined || (params as { threadId?: string }).threadId === threadId),
  ).length;

/** The Claude fake, with a way to give the tools of its sessions, as an adapter has one. */
async function claudeWithTools(read: (threadId: string) => Promise<StoredToolsReading>) {
  const fake = fakeClaudeRuntime(bench.root);
  fake.onTurn = async (turnId, params) => {
    const { client } = fake;
    const { threadId } = params as { threadId: string };
    const item = { id: `${turnId}:assistant`, type: "agentMessage", text: "Visto." };
    client?.emit("notification", { method: "item/completed", params: { threadId, turnId, item } });
    client?.emit("notification", {
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
  };
  const { runtime } = fake;
  if (!runtime) throw new Error("The fake has no runtime.");
  const calls: Array<{ threadId: string }> = [];
  const provider: MemoryProvider = {
    ...(await bench.provider("claude")),
    options: {
      providers: {
        claude: {
          ...runtime,
          createClient: (...args) =>
            Object.assign(runtime.createClient(...args), {
              readStoredTools: (threadId: string) => {
                calls.push({ threadId });
                return read(threadId);
              },
            }),
        },
      },
    },
    script: async () => undefined,
  };
  return { fake, provider, calls };
}

const storedProtocol = (turnId: string): StoredToolsReading => ({
  state: "read",
  turns: [
    {
      turnId,
      at: Date.now() - AGO,
      running: false,
      tools: [
        { item: nativeToolCall("t1", "Bash", { command: "./p.sh" }), at: Date.now() - AGO },
        { item: nativeToolResult("t1", "Bash", "Protocolo 4410-CL", false), at: Date.now() - AGO },
      ],
    },
  ],
});

describe.sequential("AgentService: tool results from before the memory record", () => {
  it("recovers commands, MCP calls and Bastion's own tools once, and leaves the screen as it is", async () => {
    const codex = await bench.provider("codex");
    const before = await oldAgent(codex, [
      ...shell(codex, "exec-1", "./protocolo.sh", "Protocolo 7731-QX\n"),
      { told: { method: "item/completed", item: crmItem } },
      {
        namespace: "openbot",
        tool: "send_message",
        arguments: { recipientBotIds: ["scout"], text: "Prepare a lista." },
      },
    ]);

    const bastion = await start(codex);
    await bastion.agents.toolsRecovered();
    const record = await bench.record("chief");
    const sent = record.find(({ kind, tool }) => kind === "tool_result" && tool?.includes("send"));
    expect(tools(record)).toEqual([
      ["tool_call", "shell", expect.stringContaining("./protocolo.sh"), "recovered"],
      ["tool_result", "shell", "Protocolo 7731-QX\n", "recovered"],
      ["tool_call", "crm.find", '{"client":"Acme"}', "recovered"],
      ["tool_result", "crm.find", "Contrato CT-5519", "recovered"],
      // The import had the call already: only what it returned was missing.
      ["tool_call", "openbot.send_message", expect.any(String), "import"],
      ["tool_result", "openbot.send_message", sent?.text, "recovered"],
    ]);
    for (const { at } of recovered(record)) expect(at).toBeLessThan(Date.now() - AGO + DAY);
    // The other agent used no tool: it was read all the same, and has nothing.
    expect(recoveries).toEqual([
      { kind: "recovery", botId: "chief", provider: "codex", state: "done", calls: 2, results: 3 },
      { kind: "recovery", botId: "scout", provider: "codex", state: "done", calls: 0, results: 0 },
    ]);

    const after = await bastion.agents.readConversation("chief");
    expect(messages(after)).toEqual(messages(before));
    await bastion.agents.toolsRecovered();
    await bastion.turn("chief", "Qual era o protocolo?", {
      calls: [{ tool: "search", arguments: { query: "7731-QX" } }],
    });
    expect((await codex.answers()).at(-1)?.text).toContain("Protocolo 7731-QX");
    expect(bastion.errors()).toEqual([]);
    await bastion.agents.stop();

    // Twice more: nothing is asked of Codex, and nothing is added.
    const kept = tools(await bench.record("chief"));
    for (let time = 0; time < 2; time += 1) {
      const asked = await reads();
      const again = await start(codex);
      await again.agents.toolsRecovered();
      expect(await reads()).toBe(asked);
      await again.agents.stop();
      expect(tools(await bench.record("chief"))).toEqual(kept);
    }
  });

  it("does not read a session that began under memory, nor of an agent nobody talked to", async () => {
    const codex = await bench.provider("codex");
    const first = await start(codex);
    await first.agent("chief");
    await first.agent("scout");
    await first.turn("chief", "Rode", { calls: shell(codex, "exec-1", "ls", "a.txt") });
    await first.agents.toolsRecovered();
    await first.agents.stop();
    const asked = await reads();
    const second = await start(codex);
    await second.agents.toolsRecovered();
    expect(await reads()).toBe(asked);
    // Neither is told: nothing was asked for.
    expect(recoveries).toEqual([]);
    expect(await bench.record("scout")).toEqual([]);
  });

  it("answers a turn at once while the read hangs, and recovers at a later start", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    // Longer than the test may take: only a turn that does not wait for it can end.
    process.env.OPENBOT_FAKE_THREAD_READ_DELAY = "600000";
    const asked = await reads();
    const bastion = await start(codex);
    await waitFor(async () => (await reads()) > asked);
    await bastion.turn("chief", "E agora?", { answer: "Agora sim." });
    expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("Agora sim.");
    const warned = vi.spyOn(console, "warn");
    await bastion.agents.stop();
    // Bastion stopped it: that is no failure, and no try.
    expect(warned.mock.calls.flat().join(" ")).not.toContain("Old tool results");
    expect(recovered(await bench.record("chief"))).toEqual([]);

    delete process.env.OPENBOT_FAKE_THREAD_READ_DELAY;
    const again = await start(codex);
    await again.agents.toolsRecovered();
    const record = await bench.record("chief");
    expect(recovered(record).map(({ text }) => text)).toContain("Protocolo 7731-QX\n");
    // What was said meanwhile was captured live, and stays the last of the record.
    expect(record.filter(({ kind }) => kind === "answer").at(-1)?.text).toBe("Agora sim.");
  });

  it("leaves the current session alone while a message waits, and reads it when the turn ended", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    const paused = await start(codex);
    await paused.agents.setQueuePaused("chief", true);
    await paused.agents.sendMessage({ botId: "chief", text: "Espere" });
    await paused.agents.stop();
    await forgetRecords();
    recoveries = [];
    const asked = await reads();
    const bastion = await start(codex);
    await bastion.agents.toolsRecovered();
    expect(await reads()).toBe(asked);
    expect(recoveries).toEqual([]);

    await bastion.agents.setQueuePaused("chief", false);
    await waitFor(() => recoveries.some(({ botId }) => botId === "chief"));
    await bastion.agents.toolsRecovered();
    expect(recovered(await bench.record("chief"))).toHaveLength(2);
  });

  it("keeps a session that is gone as gone, asks three times in all, and tells the person nothing", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    const threadId = await threadOf("chief");
    process.env.OPENBOT_FAKE_THREAD_READ_ERROR = `thread not loaded: ${threadId}`;
    const asked: number[] = [];
    for (let time = 0; time < 5; time += 1) {
      const before = await reads(threadId);
      const bastion = await start(codex);
      await bastion.agents.toolsRecovered();
      asked.push((await reads(threadId)) - before);
      expect(bastion.errors()).toEqual([]);
      await bastion.agents.stop();
    }
    expect(asked).toEqual([1, 1, 1, 0, 0]);
    const chief = recoveries.filter(({ botId }) => botId === "chief");
    expect(chief.map(({ state }) => state)).toEqual(["gone", "gone", "gone"]);
    expect(recovered(await bench.record("chief"))).toEqual([]);
  });

  it("says in one log line, with no private text, that a session could not be read, and tries again", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    const threadId = await threadOf("chief");
    process.env.OPENBOT_FAKE_THREAD_READ_ERROR = `failed to read ${threadId} at /home/ana`;
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bastion = await start(codex);
    await bastion.agents.toolsRecovered();
    expect(warned.mock.calls.filter(([line]) => String(line).includes("Old tool"))).toEqual([
      ["Old tool results could not be recovered (provider_unanswered)."],
    ]);
    expect(bastion.errors()).toEqual([]);
    expect(recoveries.find(({ botId }) => botId === "chief")?.state).toBe("failed");
    await bastion.turn("chief", "Tudo bem?", { answer: "Tudo." });
    await bastion.agents.stop();

    delete process.env.OPENBOT_FAKE_THREAD_READ_ERROR;
    const again = await start(codex);
    await again.agents.toolsRecovered();
    expect(recovered(await bench.record("chief"))).toHaveLength(2);
  });

  it("recovers a session that Codex takes longer to give than an ordinary request may take", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    // Codex also has to start within this limit, on a slow machine too.
    bench.requestTimeoutMs = 2_000;
    process.env.OPENBOT_FAKE_THREAD_READ_DELAY = "2300";
    const bastion = await start(codex);
    await bastion.agents.toolsRecovered();
    expect(recoveries).toMatchObject([{ botId: "chief", state: "done", calls: 1, results: 1 }]);
    expect(recovered(await bench.record("chief")).map(({ text }) => text)).toContain(
      "Protocolo 7731-QX\n",
    );
  });

  it("reads a session that Codex never gives in time again at each connection", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    const threadId = await threadOf("chief");
    process.env.OPENBOT_FAKE_THREAD_READ_DELAY = "6000000";
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const lines = () => warned.mock.calls.filter(([line]) => String(line).includes("Old tool"));
    let asked = gate();
    const { request } = CodexAppServerClient.prototype;
    const requested = vi.spyOn(CodexAppServerClient.prototype, "request");
    requested.mockImplementation(function (
      this: CodexAppServerClient,
      method: string,
      params: unknown,
      timeoutMs?: number,
    ): Promise<unknown> {
      if (method === "thread/read") {
        // Before the limits of this reading are set: both are timers of this process.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        asked.release();
      }
      return request.call(this, method, params, timeoutMs);
    } as typeof request);
    for (let time = 1; time <= 5; time += 1) {
      asked = gate();
      recoveries = [];
      warned.mockClear();
      try {
        const bastion = await start(codex);
        await asked.held;
        await vi.advanceTimersByTimeAsync(READ_LIMIT - 1_000);
        expect(recoveries).toEqual([]);
        await vi.advanceTimersByTimeAsync(1_000);
        vi.useRealTimers();
        await bastion.agents.toolsRecovered();
        expect(bastion.errors()).toEqual([]);
        await bastion.agents.stop();
      } finally {
        vi.useRealTimers();
      }
      expect(recoveries).toMatchObject([{ botId: "chief", state: "failed", calls: 0, results: 0 }]);
      expect(lines()).toEqual([["Old tool results could not be recovered (provider_timeout)."]]);
      expect(await recoveryMark("chief", "codex", threadId)).toBeNull();
    }

    requested.mockRestore();
    delete process.env.OPENBOT_FAKE_THREAD_READ_DELAY;
    recoveries = [];
    const again = await start(codex);
    await again.agents.toolsRecovered();
    expect(recoveries).toMatchObject([{ botId: "chief", state: "done", calls: 1, results: 1 }]);
  });

  it("reads the session of an earlier provider, and the current one through its adapter", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    const { provider, calls } = await claudeWithTools(async () => storedProtocol("old-claude"));
    const both = await start(provider);
    await both.agents.updateBot({ botId: "chief", model: provider.model });
    await both.turn("chief", "Você viu?");
    await both.agents.stop();
    // Also this conversation is from before the update.
    await forgetRecords();
    recoveries = [];
    calls.length = 0;

    const bastion = await start(provider);
    await bastion.agents.toolsRecovered();
    expect(recoveries.filter(({ botId }) => botId === "chief")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provider: "codex", state: "done", calls: 1, results: 1 }),
        expect.objectContaining({ provider: "claude", state: "done", calls: 1, results: 1 }),
      ]),
    );
    expect(calls).toEqual([{ threadId: "claude-thread" }]);
    const texts = recovered(await bench.record("chief")).map(({ provider: from, text }) => [
      from,
      text,
    ]);
    expect(texts).toContainEqual(["codex", "Protocolo 7731-QX\n"]);
    expect(texts).toContainEqual(["claude", "Protocolo 4410-CL"]);
  });

  it("asks an adapter again after a reading or a turn while it cannot give the session yet", async () => {
    let isOpen = false;
    const { provider, calls } = await claudeWithTools(async () =>
      isOpen ? storedProtocol("old-claude") : { state: "later" },
    );
    const before = await start(provider);
    await before.agent("chief");
    await before.turn("chief", "Oi");
    await before.agents.stop();
    await forgetRecords();
    recoveries = [];
    calls.length = 0;

    const bastion = await start(provider);
    await bastion.agents.toolsRecovered();
    expect(recoveries.map(({ state }) => state)).toEqual(["later"]);
    isOpen = true;
    await bastion.agents.readConversation("chief");
    await bastion.agents.toolsRecovered();
    expect(recoveries.map(({ state }) => state)).toEqual(["later", "done"]);
    await bastion.agents.readConversation("chief");
    await bastion.agents.toolsRecovered();
    expect(calls).toHaveLength(2);
    expect(recovered(await bench.record("chief"))).toHaveLength(2);
  });

  it("asks Codex again after the next turn when it gave the session without any turn", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    // As 0.177.4 and 0.180.0 answer for a session missing from their history database, until it is
    // resumed: no turns, and no error.
    let isResumed = false;
    const { request } = CodexAppServerClient.prototype;
    vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(async function (
      this: CodexAppServerClient,
      method: string,
      params: unknown,
      timeoutMs?: number,
    ): Promise<unknown> {
      const given = await request.call(this, method, params, timeoutMs);
      if (method === "turn/start") isResumed = true;
      return method === "thread/read" && !isResumed ? { thread: { id: "any", turns: [] } } : given;
    } as typeof request);
    const bastion = await start(codex);
    await bastion.agents.toolsRecovered();
    const states = () =>
      recoveries.filter(({ botId }) => botId === "chief").map(({ state }) => state);
    expect(states()).toEqual(["later"]);
    await bastion.turn("chief", "Tudo bem?", { answer: "Tudo." });
    await waitFor(() => states().includes("done"));
    const texts = recovered(await bench.record("chief")).map(({ text }) => text);
    expect(texts).toContain("Protocolo 7731-QX\n");
  });

  it("names the last live time after a restart, not that of what was recovered", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    const first = await start(codex);
    await first.turn("chief", "Bom dia", { answer: "Bom dia!" });
    await first.agents.toolsRecovered();
    await first.agents.stop();
    const lived = (await bench.record("chief")).filter(({ kind }) => kind === "answer").at(-1);
    const second = await start(codex);
    await second.turn("chief", "Voltei", { answer: "Olá." });
    await second.agents.stop();
    const marks = (await bench.record("chief")).filter(
      ({ meta }) => meta.marker === "app_restarted",
    );
    expect(marks.at(-1)?.meta.lastAt).toBe(lived?.at);
  });

  it("writes nothing for an agent deleted while its session is read", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    process.env.OPENBOT_FAKE_THREAD_READ_DELAY = "300";
    const asked = await reads();
    const bastion = await start(codex);
    await waitFor(async () => (await reads()) > asked);
    await bastion.agents.deleteBot("chief");
    await bastion.agents.toolsRecovered();
    expect(await bench.record("chief")).toEqual([]);
    expect(bastion.errors()).toEqual([]);
  });
});

/** As the service has it: how long the session of an adapter may take to be read. */
const READ_LIMIT = 2 * 60_000;

describe.sequential("AgentService: when a stored session is read, and when again", () => {
  type Claude = Awaited<ReturnType<typeof claudeWithTools>>;

  /** These agents talked on Claude, each once, and have no record of it. */
  async function talkedOnClaude({ fake, provider, calls }: Claude, ...botIds: string[]) {
    // Each agent has a session of its own.
    fake.ownThreads = true;
    const before = await start(provider);
    for (const botId of botIds) {
      await before.agent(botId);
      await before.turn(botId, "Oi");
    }
    await before.agents.stop();
    await forgetRecords();
    recoveries = [];
    calls.length = 0;
  }

  const states = () => recoveries.map(({ state }) => state);
  const texts = async (botId: string) =>
    recovered(await bench.record(botId)).map(({ text }) => text);

  /** The conversation is read, which asks for what is left to recover, and that is over. */
  async function askedAgain(bastion: Bastion, botId = "chief") {
    await bastion.agents.readConversation(botId);
    await bastion.agents.toolsRecovered();
  }

  /** Claude exits, and Bastion connects it again in the same run. */
  async function claudeConnectsAgain({ fake }: Claude) {
    const clients = fake.clients.length;
    fake.client?.emit("exit", new Error("It crashed."));
    await waitFor(() => fake.clients.length > clients);
  }

  const silent = () => vi.spyOn(console, "warn").mockImplementation(() => undefined);

  it("keeps nothing of a reading during which a turn began, and reads again when it ended", async () => {
    const reading = gate();
    const turn = gate();
    const claude = await claudeWithTools(async () => {
      await reading.held;
      return storedProtocol("old-claude");
    });
    await talkedOnClaude(claude, "chief");
    const { fake, calls } = claude;
    const play = fake.onTurn;
    fake.onTurn = async (...given) => {
      await turn.held;
      await play?.(...given);
    };
    const bastion = await start(claude.provider);
    await waitFor(() => calls.length === 1);
    const { deliveries } = await bastion.agents.sendMessage({ botId: "chief", text: "E agora?" });
    reading.release();
    await bastion.agents.toolsRecovered();
    expect(states()).toEqual(["later"]);
    expect(await texts("chief")).toEqual([]);

    turn.release();
    await bastion.ended("chief", deliveries[0]?.id);
    await waitFor(() => recoveries.length > 1);
    expect(states()).toEqual(["later", "done"]);
    expect(calls).toHaveLength(2);
    expect(await texts("chief")).toContain("Protocolo 4410-CL");
  });

  it("recovers what is later than the first live entry of a memory with a clock of its own", async () => {
    let old: StoredToolsReading | null = null;
    const claude = await claudeWithTools(async () => old ?? { state: "later" });
    await talkedOnClaude(claude, "chief");
    // After every message of the old conversation, so that none of them says that it is old.
    const usedAt = Date.now();
    // Years behind the real date, on purpose: by this clock the tools were used after all of it.
    const bastion = await start(claude.provider, { clock: () => Date.now() - 5 * 365 * DAY });
    await bastion.turn("chief", "E agora?");
    await bastion.agents.toolsRecovered();
    const lived = (await bench.record("chief")).filter(({ origin }) => origin === "live");
    expect(lived.length).toBeGreaterThan(0);
    for (const { at } of lived) expect(at).toBeLessThan(usedAt - DAY);
    expect(await texts("chief")).toEqual([]);

    const reading = storedProtocol("old-claude");
    if (reading.state !== "read") throw new Error("Nothing is stored.");
    old = {
      state: "read",
      turns: reading.turns.map((turn) => ({
        ...turn,
        at: usedAt,
        tools: turn.tools.map((tool) => ({ ...tool, at: usedAt })),
      })),
    };
    await askedAgain(bastion);
    expect(recoveries.at(-1)).toMatchObject({ state: "done", calls: 1, results: 1 });
    expect(await texts("chief")).toContain("Protocolo 4410-CL");
  });

  it("tries a failed reading again when the provider connects again in the same run", async () => {
    let fails = true;
    const claude = await claudeWithTools(async () => {
      if (fails) throw new Error("No.");
      return storedProtocol("old-claude");
    });
    await talkedOnClaude(claude, "chief");
    silent();
    const bastion = await start(claude.provider);
    await bastion.agents.toolsRecovered();
    expect(states()).toEqual(["failed"]);
    fails = false;
    await claudeConnectsAgain(claude);
    await waitFor(() => recoveries.length > 1);
    expect(states()).toEqual(["failed", "done"]);
    expect(claude.calls).toHaveLength(2);
    expect(await texts("chief")).toContain("Protocolo 4410-CL");
  });

  it("tries a failed reading once, whatever turns follow it", async () => {
    const claude = await claudeWithTools(async () => {
      throw new Error("No.");
    });
    await talkedOnClaude(claude, "chief");
    silent();
    const bastion = await start(claude.provider);
    await bastion.agents.toolsRecovered();
    for (const text of ["Um", "Dois"]) {
      await bastion.turn("chief", text);
      await askedAgain(bastion);
    }
    expect(states()).toEqual(["failed"]);
    expect(claude.calls).toHaveLength(1);
  });

  it("does not read an agent in guided creation, nor when that ends while the queue waits", async () => {
    const reading = gate();
    const claude = await claudeWithTools(async () => {
      await reading.held;
      return storedProtocol("old-claude");
    });
    await talkedOnClaude(claude, "chief", "scout");
    const [chief, scout] = [await threadOf("chief"), await threadOf("scout")];
    const path = join(bench.userData, "bots.json");
    const saved = JSON.parse(await readFile(path, "utf8")) as { bots: Array<{ id: string }> };
    const setup = { stage: "review", name: "Scout", purpose: "Protocols", proposal: "Help." };
    const bots = saved.bots.map((bot) =>
      bot.id === "scout"
        ? { ...bot, setup: { ...setup, updatedAt: new Date().toISOString() } }
        : bot,
    );
    await writeFile(path, JSON.stringify({ ...saved, bots }));

    const bastion = await start(claude.provider);
    expect(bastion.store.find("scout")?.setup).toMatchObject({ stage: "review" });
    // The queue has reached the other agent, and what is asked for now would wait behind it.
    await waitFor(() => claude.calls.length === 1);
    await bastion.agents.confirmSetup({ botId: "scout", prompt: "Help." });
    reading.release();
    await bastion.agents.toolsRecovered();
    expect(claude.calls.map(({ threadId }) => threadId)).toEqual([chief]);
    expect(await texts("scout")).toEqual([]);

    // Its creation is over: the next reading of its conversation asks.
    await askedAgain(bastion, "scout");
    expect(claude.calls.map(({ threadId }) => threadId)).toEqual([chief, scout]);
    expect(await texts("scout")).toContain("Protocolo 4410-CL");
  });

  it("does not read a session that the agent lost while it waited", async () => {
    const reading = gate();
    const claude = await claudeWithTools(async () => {
      await reading.held;
      return storedProtocol("old-claude");
    });
    await talkedOnClaude(claude, "chief", "scout");
    const threads = { chief: await threadOf("chief"), scout: await threadOf("scout") };
    const bastion = await start(claude.provider);
    await waitFor(() => claude.calls.length === 1);
    const first = claude.calls[0]?.threadId;
    const waiting = first === threads.chief ? "scout" : "chief";
    expect(await bastion.agents.dropSession(waiting)).toBe(threads[waiting]);
    reading.release();
    await bastion.agents.toolsRecovered();
    expect(claude.calls.map(({ threadId }) => threadId)).toEqual([first]);
    expect(await texts(waiting)).toEqual([]);
  });

  /** An agent that left Claude for Codex before it had a record. */
  async function leftClaude(claude: Claude) {
    const codex = await bench.provider("codex");
    await talkedOnClaude(claude, "chief");
    const threadId = await threadOf("chief");
    const moved = await start(claude.provider);
    await moved.agents.updateBot({ botId: "chief", model: codex.model });
    await moved.turn("chief", "Agora no Codex", { answer: "Aqui." }, codex);
    await moved.agents.stop();
    await forgetRecords();
    recoveries = [];
    claude.calls.length = 0;
    return { codex, threadId };
  }

  const ofClaude = () =>
    recoveries.filter(({ provider }) => provider === "claude").map(({ state }) => state);

  it("reads an earlier session on Claude at the start, with the agent on Codex", async () => {
    const claude = await claudeWithTools(async () => storedProtocol("old-claude"));
    const { threadId } = await leftClaude(claude);
    const bastion = await start(claude.provider);
    await bastion.agents.toolsRecovered();
    expect(claude.calls).toEqual([{ threadId }]);
    expect(ofClaude()).toEqual(["done"]);
    expect(await texts("chief")).toContain("Protocolo 4410-CL");
  });

  it("asks for an earlier session that cannot be read yet once per connection, not per turn", async () => {
    const claude = await claudeWithTools(async () => ({ state: "later" }));
    const { codex, threadId } = await leftClaude(claude);
    const bastion = await start(claude.provider);
    await bastion.agents.toolsRecovered();
    expect(ofClaude()).toEqual(["later"]);
    for (const text of ["Um", "Dois"]) {
      await bastion.turn("chief", text, { answer: "Certo." }, codex);
      await askedAgain(bastion);
    }
    expect(claude.calls).toEqual([{ threadId }]);

    await claudeConnectsAgain(claude);
    await waitFor(() => ofClaude().length > 1);
    expect(claude.calls).toHaveLength(2);
  });

  it("asks again for an earlier session that the agent went back to, and left, while it was read", async () => {
    const reading = gate();
    let isSlow = false;
    const claude = await claudeWithTools(async () => {
      if (!isSlow) return { state: "later" };
      await reading.held;
      return storedProtocol("old-claude");
    });
    const { codex } = await leftClaude(claude);
    isSlow = true;
    const bastion = await start(claude.provider);
    await waitFor(() => claude.calls.length === 1);
    // Back on Claude with a message that waits: what is read meanwhile is not taken.
    await bastion.agents.setQueuePaused("chief", true);
    await bastion.agents.updateBot({ botId: "chief", model: claude.provider.model });
    await codex.script({ when: "Espere", answer: "Pronto." });
    const { deliveries } = await bastion.agents.sendMessage({ botId: "chief", text: "Espere" });
    reading.release();
    await bastion.agents.toolsRecovered();
    expect(ofClaude()).toEqual(["later"]);

    // It leaves with that message, and no turn ran on Claude. The end of the turn on Codex asks.
    await bastion.agents.updateBot({ botId: "chief", model: codex.model });
    await bastion.agents.setQueuePaused("chief", false);
    await bastion.ended("chief", deliveries[0]?.id);
    await waitFor(
      () => ofClaude().length > 1,
      () => "the session to be asked for again",
    );
    await bastion.agents.toolsRecovered();
    expect(ofClaude()).toEqual(["later", "done"]);
    expect(await texts("chief")).toContain("Protocolo 4410-CL");
  });

  it("gives up a reading that never ends after two minutes, and goes on to the next session", async () => {
    const asked = gate();
    let isOpen = false;
    let hanging: string | null = null;
    const claude = await claudeWithTools(async (threadId) => {
      if (!isOpen) return { state: "later" };
      if (hanging !== null) return storedProtocol("old-claude");
      hanging = threadId;
      // From here on, before the service sets the limit of this reading: only that is waited for.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      asked.release();
      return new Promise<never>(() => undefined);
    });
    await talkedOnClaude(claude, "chief", "scout");
    const chief = await threadOf("chief");
    silent();
    try {
      const bastion = await start(claude.provider);
      await bastion.agents.toolsRecovered();
      isOpen = true;
      recoveries = [];
      claude.calls.length = 0;
      await Promise.all(["chief", "scout"].map((botId) => bastion.agents.readConversation(botId)));
      await asked.held;
      await vi.advanceTimersByTimeAsync(READ_LIMIT - 1_000);
      expect(claude.calls).toHaveLength(1);
      expect(recoveries).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_000);
      vi.useRealTimers();
      await waitFor(() => recoveries.length > 1);
      await bastion.agents.toolsRecovered();
      await bastion.agents.stop();
    } finally {
      vi.useRealTimers();
    }
    const [hung, next] = hanging === chief ? ["chief", "scout"] : ["scout", "chief"];
    expect(recoveries.map(({ botId, state }) => [botId, state])).toEqual([
      [hung, "failed"],
      [next, "done"],
    ]);
    expect(await texts(hung)).toEqual([]);
    expect(await texts(next)).toContain("Protocolo 4410-CL");
    // It is not one of the three tries.
    expect(await recoveryMark(hung, "claude", String(hanging))).toBeNull();
  });
});

/**
 * The same with the other providers, each through its real adapter: from its stored session, or what
 * its agent replays, to the search of the agent's memory. Gemini and Grok are one adapter with two
 * profiles, that name Bastion's tools in two ways.
 */
const OTHER_PROVIDERS = [
  // A session is a file, which is read whether or not the session is open.
  { name: "claude", shell: "Bash", atStart: "done", isDated: true },
  // A session is never opened for this: it is read once Bastion opened it for its own reasons.
  { name: "copilot", shell: "bash", atStart: "later", isDated: true },
  { name: "gemini", shell: "Shell", atStart: "later", isDated: false },
  { name: "grok", shell: "Shell", atStart: "later", isDated: false },
] as const;
/** Those whose old tools reach the record: all of them. */
const RECOVERING = OTHER_PROVIDERS;
/** ACP dates nothing: an old tool of Gemini or Grok takes the time of the message of its turn. */
const UNDATED = OTHER_PROVIDERS.filter(({ isDated }) => !isDated);
/** Those that give a session only when Bastion opened it for its own reasons. */
const WHEN_OPENED = OTHER_PROVIDERS.filter(({ atStart }) => atStart === "later");
type OtherProvider = (typeof OTHER_PROVIDERS)[number]["name"];

const CODE = "Protocolo 7731-QX";
const FROM_COPY = "recovered from the provider's copy of the conversation, which may be shortened";

/** A provider that keeps the tools of its sessions. */
async function storing(name: OtherProvider) {
  if (name === "claude") {
    const folder = join(bench.root, "claude-config");
    vi.stubEnv("CLAUDE_CONFIG_DIR", folder);
    return claudeCode(bench.root, folder);
  }
  const provider = await bench.provider(name);
  const { stored } = provider;
  if (!stored) throw new Error("This fake keeps no tools.");
  return { ...provider, stored };
}

/** What an old session on another provider is recovered as, whoever reads it. */
const oldTools = (shellName: string) => [
  ["tool_call", shellName, expect.stringContaining("./protocolo.sh"), "recovered"],
  ["tool_result", shellName, CODE, "recovered"],
  ["tool_call", "openbot.list_agents", "{}", "recovered"],
  ["tool_result", "openbot.list_agents", expect.stringContaining("chief"), "recovered"],
];

/** The agent "chief", which used a command and one of Bastion's tools a month ago. */
async function oldAgentOn(provider: MemoryProvider): Promise<ConversationSnapshot> {
  const before = await start(provider);
  await before.agent("chief");
  await before.turn("chief", "Rode o protocolo", {
    calls: [
      provider.native.called("old-1", "./protocolo.sh"),
      provider.native.returned("old-1", "./protocolo.sh", CODE),
      { namespace: "openbot", tool: "list_agents", arguments: {} },
    ],
    // The code is only in what the command returned.
    answer: "Feito.",
  });
  expect((await provider.answers()).at(-1)).toMatchObject({ success: true });
  await before.turn("chief", "Obrigado", { answer: "De nada." });
  const screen = await before.agents.readConversation("chief");
  await before.agents.stop();
  await makeItOld(provider);
  recoveries = [];
  return screen;
}

/** The agent looks for the code in its memory and opens what it returned. */
async function findsTheCode(bastion: Bastion, provider: MemoryProvider): Promise<string> {
  const found = (await bench.record("chief")).find(
    ({ kind, text }) => kind === "tool_result" && text === CODE,
  );
  await bastion.turn(
    "chief",
    "Qual era o protocolo?",
    {
      calls: [
        { tool: "search", arguments: { query: "7731-QX" } },
        { tool: "open", arguments: { id: found?.id } },
      ],
    },
    provider,
  );
  const [searched, opened] = (await provider.answers()).slice(-2);
  expect(searched?.text).toContain(CODE);
  expect(searched?.text).toContain(`#${found?.id}`);
  expect(opened?.text).toContain(CODE);
  expect(opened?.text).toContain(FROM_COPY);
  return opened?.text ?? "";
}

/** What an agent's record keeps of the recovery of a session. */
async function recoveryMark(botId: string, provider: string, threadId: string) {
  const store = new MemoryStore(bench.userData);
  try {
    return await (await store.registro(botId)).getMeta(`tools_recovered:${provider}:${threadId}`);
  } finally {
    await store.close();
  }
}

/** A promise and what settles it. */
function gate() {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

const doneFor = (provider: string) => ({
  kind: "recovery",
  botId: "chief",
  provider,
  state: "done",
  calls: 2,
  results: 2,
});

/** An ACP agent tells once per session that it cannot reach the shared folder: that is no failure. */
const failures = (bastion: Bastion) => bastion.errors().filter((code) => code !== "agent_warning");

describe.sequential("AgentService: old tool results through each provider's adapter", () => {
  it.each(RECOVERING)(
    "finds in memory what a command returned before the update, on $name",
    async ({ name, shell: shellName, atStart, isDated }) => {
      const provider = await storing(name);
      const before = await oldAgentOn(provider);

      const bastion = await start(provider);
      await bastion.agents.toolsRecovered();
      expect(recoveries.map(({ state }) => state)).toEqual([atStart]);
      if (atStart === "later") expect(recovered(await bench.record("chief"))).toEqual([]);
      // The screen reads the conversation, which opens the session where it was not.
      const after = await bastion.agents.readConversation("chief");
      await bastion.agents.toolsRecovered();
      expect(recoveries.at(-1)).toEqual(doneFor(name));
      expect(messages(after)).toEqual(messages(before));
      // Nor does what was recovered show at the next reading.
      expect(messages(await bastion.agents.readConversation("chief"))).toEqual(messages(before));

      const record = await bench.record("chief");
      expect(tools(record)).toEqual(oldTools(shellName));
      const asked = record.find(({ text }) => text === "Rode o protocolo");
      for (const { at, turnId, meta } of recovered(record)) {
        // The turn is that of its message, which has the id of the delivery here.
        expect(messageKey(String(turnId))).toBe(asked?.key);
        expect(meta.approximateTime).toBe(isDated ? undefined : true);
        if (!isDated) expect(at).toBe(asked?.at);
        expect(Math.abs(at - (asked?.at ?? 0))).toBeLessThan(DAY);
      }
      const opened = await findsTheCode(bastion, provider);
      expect(opened.includes("its time is approximate")).toBe(!isDated);
      expect(failures(bastion)).toEqual([]);
      await bastion.agents.stop();

      const kept = tools(await bench.record("chief"));
      recoveries = [];
      const again = await start(provider);
      await again.agents.toolsRecovered();
      await again.agents.readConversation("chief");
      await again.agents.toolsRecovered();
      expect(recoveries).toEqual([]);
      expect(tools(await bench.record("chief"))).toEqual(kept);
    },
  );

  it("answers a turn on Claude while the session's file is read", async () => {
    const provider = await storing("claude");
    await oldAgentOn(provider);
    const { held, release } = gate();
    provider.stored.hold(held);
    const bastion = await start(provider);
    await waitFor(() => provider.stored.reads() > 0);
    await bastion.turn("chief", "E agora?", { answer: "Agora sim." });
    expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("Agora sim.");
    expect(recovered(await bench.record("chief"))).toEqual([]);
    release();
    await bastion.agents.toolsRecovered();
    expect(tools(await bench.record("chief"))).toEqual(oldTools("Bash"));
  });

  it("answers a turn on Copilot while the session it opened is read", async () => {
    const provider = await storing("copilot");
    await oldAgentOn(provider);
    const bastion = await start(provider);
    await bastion.agents.toolsRecovered();
    expect(provider.stored.reads()).toBe(1);
    const { held, release } = gate();
    provider.stored.hold(held);
    // This turn opens the session, and its end has it read.
    await bastion.turn("chief", "Bom dia", { answer: "Bom dia!" });
    await waitFor(() => provider.stored.reads() > 1);
    await bastion.turn("chief", "E agora?", { answer: "Agora sim." });
    expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("Agora sim.");
    expect(recovered(await bench.record("chief"))).toEqual([]);
    release();
    await bastion.agents.toolsRecovered();
    expect(recoveries.at(-1)).toEqual(doneFor("copilot"));
    expect(tools(await bench.record("chief"))).toEqual(oldTools("bash"));
  });

  it.each(WHEN_OPENED)(
    "opens no earlier session on $name, and recovers it once the agent went back to it",
    async ({ name, shell: shellName, isDated }) => {
      const { provider, codex, threadId, openings } = await leftForCodex(name);
      const openedBefore = await openings();
      const bastion = await start(provider);
      await bastion.agents.toolsRecovered();
      for (const text of ["E agora?", "E depois?"]) {
        await bastion.turn("chief", text, { answer: `${text} Sim.` }, codex);
        expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe(`${text} Sim.`);
        await bastion.agents.readConversation("chief");
        await bastion.agents.toolsRecovered();
      }
      // Asked once, and never opened: nothing says that it was read.
      expect(statesOf(name)).toEqual(["later"]);
      expect(await openings()).toBe(openedBefore);
      expect(recovered(await bench.record("chief"))).toEqual([]);
      expect(await markOf(name, threadId)).toBeNull();

      await bastion.agents.updateBot({ botId: "chief", model: provider.model });
      await bastion.turn("chief", "De volta", { answer: "Oi de novo." });
      // Not for one more state: the end of a turn on Codex may ask once more before this turn opens
      // the session, and that finds nothing at hand.
      await waitFor(() => statesOf(name).includes("done"));
      await bastion.agents.toolsRecovered();
      expect(recoveries.at(-1)).toEqual(doneFor(name));
      expect(statesOf(name).filter((state) => state !== "later")).toEqual(["done"]);
      // The turn's opening, and no other.
      expect(await openings()).toBe(openedBefore + 1);
      expect(JSON.parse(String(await markOf(name, threadId)))).toMatchObject({ state: "done" });
      const record = await bench.record("chief");
      expect(tools(record)).toEqual(oldTools(shellName));
      for (const { meta, provider: from } of recovered(record)) {
        expect(from).toBe(name);
        expect(meta.approximateTime).toBe(isDated ? undefined : true);
      }
      await findsTheCode(bastion, provider);
      // Another provider reaches what this one kept.
      await bastion.agents.updateBot({ botId: "chief", model: codex.model });
      await findsTheCode(bastion, codex);
      expect(failures(bastion)).toEqual([]);
    },
  );

  it.each(WHEN_OPENED)(
    "reads an earlier session on $name that is at hand, because the agent was on it in the same run",
    async ({ name, shell: shellName }) => {
      const { provider, codex, openings } = await leftForCodex(name);
      const bastion = await start(provider);
      await bastion.agents.toolsRecovered();
      expect(statesOf(name)).toEqual(["later"]);

      // Back on it, the screen opens it, but it is not read while a message waits; and the agent
      // leaves it again, with that message.
      await bastion.agents.setQueuePaused("chief", true);
      await bastion.agents.updateBot({ botId: "chief", model: provider.model });
      await codex.script({ when: "Espere", answer: "Pronto." });
      const { deliveries } = await bastion.agents.sendMessage({ botId: "chief", text: "Espere" });
      await bastion.agents.readConversation("chief");
      await bastion.agents.toolsRecovered();
      expect(statesOf(name)).toEqual(["later"]);
      const opened = await openings();
      await bastion.agents.updateBot({ botId: "chief", model: codex.model });
      await bastion.agents.setQueuePaused("chief", false);
      await bastion.ended("chief", deliveries[0]?.id);

      await waitFor(() => statesOf(name).length > 1);
      await bastion.agents.toolsRecovered();
      expect(recoveries.at(-1)).toEqual(doneFor(name));
      expect(await openings()).toBe(opened);
      expect(tools(await bench.record("chief"))).toEqual(oldTools(shellName));
      expect(failures(bastion)).toEqual([]);
    },
  );

  it.each(WHEN_OPENED)(
    "recovers an earlier session on $name that a turn opened, when the provider refused that turn",
    async ({ name, shell: shellName }) => {
      const { provider, codex, threadId, openings } = await leftForCodex(name);
      const bastion = await start(provider);
      await bastion.agents.toolsRecovered();
      expect(statesOf(name)).toEqual(["later"]);

      // Back on it, the turn opens the session, and the provider does not take the turn.
      const openedBefore = await openings();
      refuseTurns(name);
      await bastion.agents.updateBot({ botId: "chief", model: provider.model });
      const { deliveries } = await bastion.agents.sendMessage({ botId: "chief", text: "De volta" });
      await waitFor(
        () =>
          bastion.agents.listQueue("chief").deliveries.find(({ id }) => id === deliveries[0]?.id)
            ?.status === "failed",
      );
      expect(await openings()).toBe(openedBefore + 1);
      // No turn ended, so nothing asked for it while the agent was there.
      expect(statesOf(name)).toEqual(["later"]);

      await bastion.agents.updateBot({ botId: "chief", model: codex.model });
      await bastion.turn("chief", "Segue", { answer: "Certo." }, codex);
      await waitFor(
        () => statesOf(name).length > 1,
        () => "the session to be asked for again",
      );
      await bastion.agents.toolsRecovered();
      expect(statesOf(name)).toEqual(["later", "done"]);
      expect(recoveries.at(-1)).toEqual(doneFor(name));
      expect(await openings()).toBe(openedBefore + 1);
      expect(JSON.parse(String(await markOf(name, threadId)))).toMatchObject({ state: "done" });
      expect(tools(await bench.record("chief"))).toEqual(oldTools(shellName));
      await findsTheCode(bastion, codex);
      expect(failures(bastion)).toEqual(["delivery_start_failed"]);
    },
  );

  it.each(WHEN_OPENED)(
    "recovers an earlier session on $name that a turn opened, when a move during that turn is refused",
    async ({ name, shell: shellName }) => {
      const { provider, codex, openings } = await leftForCodex(name);
      const bastion = await start(provider);
      await bastion.agents.toolsRecovered();
      expect(statesOf(name)).toEqual(["later"]);

      const openedBefore = await openings();
      await bastion.agents.updateBot({ botId: "chief", model: provider.model });
      await provider.script({ when: "De volta", hold: true });
      // The last thing that the start of a turn waits for, after a switch: once it is over, the turn
      // is on the conversation and running.
      const started = vi.spyOn(bastion.store, "setProviderSeenUntil");
      const { deliveries } = await bastion.agents.sendMessage({ botId: "chief", text: "De volta" });
      await waitFor(() => started.mock.settledResults[0]?.type === "fulfilled");
      const status = () =>
        bastion.agents.listQueue("chief").deliveries.find(({ id }) => id === deliveries[0]?.id)
          ?.status;
      expect(status()).toBe("running");
      expect(await openings()).toBe(openedBefore + 1);

      await expect(
        bastion.agents.updateBot({ botId: "chief", model: codex.model }),
      ).rejects.toThrow("Stop the current reply before switching models.");
      // The turn still runs there, and nothing asks before it ends.
      expect(status()).toBe("running");
      expect(statesOf(name)).toEqual(["later"]);
      const turnId = bastion.shown("chief")?.activeTurnId;
      await bastion.agents.interrupt("chief", turnId ?? "");
      await waitFor(() => status() === "interrupted");
      await waitFor(() => statesOf(name).length > 1);
      await bastion.agents.toolsRecovered();
      expect(statesOf(name)).toEqual(["later", "done"]);
      // Stopped, the agent can leave, and what was recovered is there from Codex too.
      await bastion.agents.updateBot({ botId: "chief", model: codex.model });
      expect(bastion.store.find("chief")?.model).toBe(codex.model);
      expect(recoveries.at(-1)).toEqual(doneFor(name));
      expect(await openings()).toBe(openedBefore + 1);
      expect(tools(await bench.record("chief"))).toEqual(oldTools(shellName));
      expect(failures(bastion)).toEqual([]);
    },
  );

  it.each(UNDATED)(
    "never opens the current session on $name, and reads it once a turn opened it",
    async ({ name }) => {
      const provider = await storing(name);
      await oldAgentOn(provider);
      const readBefore = provider.stored.reads();
      const bastion = await start(provider);
      await bastion.agents.toolsRecovered();
      expect(recoveries.map(({ state }) => state)).toEqual(["later"]);
      expect(provider.stored.reads()).toBe(readBefore);
      await bastion.turn("chief", "E agora?", { answer: "Agora sim." });
      await waitFor(() => recoveries.length > 1);
      expect(recoveries.map(({ state }) => state)).toEqual(["later", "done"]);
      // From what that opening replayed: it was loaded once.
      expect(provider.stored.reads()).toBe(readBefore + 1);
      expect(failures(bastion)).toEqual([]);
    },
  );

  it("does not take what an opening replayed when a message comes just before it is read", async () => {
    const provider = await storing("gemini");
    await oldAgentOn(provider);
    const bastion = await start(provider);
    await bastion.agents.toolsRecovered();
    const readBefore = provider.stored.reads();
    // The queue found no turn, and memory is about to read: here the next message comes.
    const { recoverTools } = AgentMemory.prototype;
    let isSent = false;
    vi.spyOn(AgentMemory.prototype, "recoverTools").mockImplementation(function (
      this: AgentMemory,
      botId,
      session,
      read,
    ) {
      return recoverTools.call(this, botId, session, async () => {
        if (!isSent) {
          isSent = true;
          await bastion.agents.sendMessage({ botId, text: "Mais uma" });
        }
        return read();
      });
    });
    // This turn opens the session, which replays its tools once.
    await bastion.turn("chief", "E agora?", { answer: "Agora sim." });
    // Not read then, and all of it is still there when the turn of that message ended.
    await waitFor(() => recoveries.length > 2);
    expect(recoveries.map(({ state }) => state)).toEqual(["later", "later", "done"]);
    expect(recoveries.at(-1)).toEqual(doneFor("gemini"));
    expect(tools(await bench.record("chief"))).toEqual(oldTools("Shell"));
    expect(provider.stored.reads()).toBe(readBefore + 1);
  });

  /** The agent moved from this provider to Codex before the update. */
  async function leftForCodex(name: OtherProvider) {
    const provider = await storing(name);
    await oldAgentOn(provider);
    const threadId = await threadOf("chief");
    const codex = await bench.provider("codex");
    const moved = await start(provider);
    await moved.agents.updateBot({ botId: "chief", model: codex.model });
    await moved.turn("chief", "Agora no Codex", { answer: "Aqui." }, codex);
    await moved.agents.stop();
    // Also this conversation is from before the update.
    await forgetRecords();
    recoveries = [];
    /** How often a session of the provider was opened: the fake of ACP counts the loads as reads. */
    const openings = async () =>
      name === "copilot" ? (await provider.sessions()).length : provider.stored.reads();
    return { provider, codex, threadId, openings };
  }

  /** The provider opens its sessions as ever, and takes no turn from now on. */
  function refuseTurns(name: OtherProvider) {
    const client: { request: CopilotAgentClient["request"] } =
      name === "copilot" ? CopilotAgentClient.prototype : AcpAgentClient.prototype;
    const { request } = client;
    vi.spyOn(client, "request").mockImplementation(async function (
      this: typeof client,
      method: string,
      params: unknown,
    ): Promise<unknown> {
      if (method === "turn/start") throw new Error("The quota is used up.");
      return request.call(this, method, params);
    } as typeof request);
  }

  const statesOf = (name: OtherProvider) =>
    recoveries.filter(({ provider }) => provider === name).map(({ state }) => state);

  /** What the agent's record says of the recovery of this session, if it says anything. */
  async function markOf(name: OtherProvider, threadId: string) {
    return recoveryMark("chief", name, threadId);
  }
});

async function threadOf(botId: string): Promise<string> {
  const { bots } = JSON.parse(await readFile(join(bench.userData, "bots.json"), "utf8"));
  const list: Array<{ id: string; threadId: string }> = Array.isArray(bots)
    ? bots
    : Object.values(bots);
  const bot = list.find(({ id }) => id === botId);
  if (!bot) throw new Error("No such agent.");
  return bot.threadId;
}
