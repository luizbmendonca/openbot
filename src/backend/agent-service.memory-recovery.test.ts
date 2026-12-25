// @vitest-environment node

import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSnapshot } from "../shared/ipc";
import type { AgentServiceOptions, MemoryRecoveryObservation } from "./agent-service";
import type { MemoryEvent } from "./memory";
import { nativeToolCall, nativeToolResult } from "./memory/native-tools";
import type { StoredToolsReading } from "./memory/recovered-tools";
import { fakeClaudeRuntime, protocolMessages, waitFor } from "./testing/agent-service-fakes";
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
  await bench.close();
});

const turnsPath = () => join(bench.root, "codex-script.json.turns");
const forgetRecords = () => rm(join(bench.userData, "memory"), { recursive: true, force: true });

/** The profile, and what Codex holds of it, go a month back and lose their memory records. */
async function makeItOld(): Promise<void> {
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
  const turns = await readFile(turnsPath(), "utf8");
  await writeFile(
    turnsPath(),
    turns.replace(/"(startedAtMs|completedAtMs)":(\d+)/g, (_, name, at) => {
      return `"${name}":${Number(at) - AGO}`;
    }),
  );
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
async function claudeWithTools(
  read: (threadId: string, options: { current: boolean }) => Promise<StoredToolsReading>,
) {
  const fake = fakeClaudeRuntime(bench.root);
  fake.onTurn = async (turnId) => {
    const { client, threadId } = fake;
    const item = { id: `${turnId}:assistant`, type: "agentMessage", text: "Visto." };
    client?.emit("notification", { method: "item/completed", params: { threadId, turnId, item } });
    client?.emit("notification", {
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
  };
  const { runtime } = fake;
  if (!runtime) throw new Error("The fake has no runtime.");
  const calls: Array<{ threadId: string; current: boolean }> = [];
  const provider: MemoryProvider = {
    ...(await bench.provider("claude")),
    options: {
      providers: {
        claude: {
          ...runtime,
          createClient: (...args) =>
            Object.assign(runtime.createClient(...args), {
              readStoredTools: (threadId: string, options: { current: boolean }) => {
                calls.push({ threadId, ...options });
                return read(threadId, options);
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
    expect(calls).toEqual([{ threadId: "claude-thread", current: true }]);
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

async function threadOf(botId: string): Promise<string> {
  const { bots } = JSON.parse(await readFile(join(bench.userData, "bots.json"), "utf8"));
  const list: Array<{ id: string; threadId: string }> = Array.isArray(bots)
    ? bots
    : Object.values(bots);
  const bot = list.find(({ id }) => id === botId);
  if (!bot) throw new Error("No such agent.");
  return bot.threadId;
}
