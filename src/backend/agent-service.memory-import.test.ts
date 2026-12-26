// @vitest-environment node

import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSnapshot } from "../shared/ipc";
import { CodexAppServerClient } from "./app-server-client";
import {
  CONVERSATION_LOG_MAX_ENTRIES,
  type ConversationLogEntry,
  ConversationLogStore,
} from "./conversation-log-store";
import {
  HISTORY_IMPORT_BATCH,
  HISTORY_IMPORT_DONE,
  HISTORY_IMPORT_META_KEY,
  type MemoryEvent,
  MemoryStore,
  MemoryUnavailableError,
  type Registro,
} from "./memory";
import { AgentMemory, MEMORY_UNAVAILABLE_CODE } from "./memory/agent-memory";
import { createFakeCodex, fakeClaudeRuntime, waitFor } from "./testing/agent-service-fakes";
import { type Bastion, MemoryBench } from "./testing/memory-bench";
import {
  conversationLogText,
  lateMemoryNamespace,
  type MemoryProvider,
} from "./testing/memory-providers";

/**
 * What an agent that existed before its memory record gets in it: the history Bastion holds, at
 * the first start, and what only the provider's session still holds, at the first reading of the
 * conversation. The mapping itself is tested in ./memory/history-import.test.ts.
 */

const DAY = 24 * 60 * 60 * 1_000;
/** How long before the import the old conversations of these tests happened. */
const AGO = 30 * DAY;
const STATE_FILES = ["bots.json", "mailbox.json", "conversation-log.json"];

let bench: MemoryBench;

beforeEach(async () => {
  bench = await MemoryBench.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.close();
});

/** The profile's conversations go a month back and lose their memory records. */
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
  await forgetRecords();
}

const forgetRecords = () => rm(join(bench.userData, "memory"), { recursive: true, force: true });

const turnsPath = () => join(bench.root, "codex-script.json.turns");

interface HeldTurn {
  status: string;
  items: unknown[];
}

/** Changes the first turn Codex holds while Bastion is closed. */
async function editFirstTurn(edit: (turn: HeldTurn) => void): Promise<void> {
  const turns: HeldTurn[] = JSON.parse(await readFile(turnsPath(), "utf8"));
  if (turns[0]) edit(turns[0]);
  await writeFile(turnsPath(), JSON.stringify(turns));
}

const stateFiles = () =>
  Promise.all(STATE_FILES.map((name) => readFile(join(bench.userData, name), "utf8")));

async function importOver(botId: string): Promise<boolean> {
  const reader = new MemoryStore(bench.userData);
  try {
    const registro = await reader.registro(botId);
    return (await registro.getMeta(HISTORY_IMPORT_META_KEY)) === HISTORY_IMPORT_DONE;
  } finally {
    await reader.close();
  }
}

/** The record once its import is over. */
async function imported(botId: string): Promise<MemoryEvent[]> {
  // Only a record that is there: looking for one would make it.
  await waitFor(async () => (await bench.record(botId)).length > 0 && (await importOver(botId)));
  return bench.record(botId);
}

const said = (events: MemoryEvent[]) => events.filter((event) => event.kind !== "marker");
const texts = (events: MemoryEvent[]) => said(events).map((event) => event.text);
const answers = (events: MemoryEvent[]) => events.filter((event) => event.kind === "answer");
const screen = (snapshot: ConversationSnapshot) =>
  snapshot.messages.map(({ id, author, text, createdAt }) => ({ id, author, text, createdAt }));

function expectNothingTwice(events: MemoryEvent[]): void {
  expect(new Set(events.map((event) => event.key)).size).toBe(events.length);
  expect(new Set(texts(events)).size).toBe(said(events).length);
}

/** An agent on Codex with a conversation of a month ago and no memory record. */
async function oldAgent(codex: MemoryProvider): Promise<void> {
  const before = await bench.start(codex);
  await before.agent("chief");
  await before.turn("chief", "Teto da compra: R$ 35 mil", { answer: "Anotado, 35 mil." });
  await before.turn("chief", "Qual o protocolo?", { answer: "Protocolo 2026/001.234-5." });
  await before.agents.readConversation("chief");
  await before.agents.stop();
  await makeItOld();
}

/** Log entries of an agent that only the conversation log holds. */
function logged(count: number): Array<Omit<ConversationLogEntry, "loggedAt">> {
  return Array.from({ length: count }, (_, index) => ({
    id: `old-${index}`,
    author: "user" as const,
    text: `Nota antiga ${index}.`,
    createdAt: new Date(Date.UTC(2026, 0, 1) + index * 1_000).toISOString(),
    provider: "codex" as const,
  }));
}

async function writeLog(entries: Record<string, number>): Promise<void> {
  const log = new ConversationLogStore(bench.userData);
  await log.initialize();
  for (const [botId, count] of Object.entries(entries)) {
    log.upsert(botId, logged(count), new Date().toISOString());
  }
  await log.flush();
}

/** Every record works but for how it writes batches. */
function writeBatchesWith(
  appendMany: (registro: Registro, events: Parameters<Registro["appendMany"]>[0]) => unknown,
): void {
  const open = MemoryStore.prototype.registro;
  const wrapped = new WeakMap<Registro, Registro>();
  vi.spyOn(MemoryStore.prototype, "registro").mockImplementation(async function (
    this: MemoryStore,
    botId: string,
  ) {
    const registro = await open.call(this, botId);
    const known = wrapped.get(registro);
    if (known) return known;
    const other = new Proxy(registro, {
      get: (target, name) => {
        if (name === "appendMany") {
          return (events: Parameters<Registro["appendMany"]>[0]) => appendMany(target, events);
        }
        const value = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    wrapped.set(registro, other);
    return other;
  });
}

const memoryWarnings = (bastion: Bastion) =>
  bastion.errors().filter((code) => code === MEMORY_UNAVAILABLE_CODE);

describe.sequential("AgentService memory import", () => {
  it("makes an existing agent's history searchable at the start, with its dates and authors, and changes nothing else", async () => {
    const codex = await bench.provider("codex");
    const before = await bench.start(codex);
    await before.agent("chief");
    await before.turn("chief", "Teto da compra: R$ 35 mil", { answer: "Anotado, 35 mil." });
    await before.agents.enqueueRoutineMessage({
      botId: "chief",
      text: "Resumo semanal",
      idempotencyKey: "routine.r.o1",
    });
    await waitFor(() =>
      before.agents.listQueue("chief").deliveries.every(({ status }) => status === "completed"),
    );
    const live = await before.agents.readConversation("chief");
    await before.agents.stop();
    await makeItOld();
    const files = await stateFiles();

    const bastion = await bench.start(codex);
    const record = await imported("chief");
    expect(await stateFiles()).toEqual(files);
    expect(said(record).map(({ actor, text, origin }) => [actor, text, origin])).toEqual([
      ["person", "Teto da compra: R$ 35 mil", "import"],
      ["agent", "Anotado, 35 mil.", "import"],
      ["routine", "Resumo semanal", "import"],
      ["agent", "Ok.", "import"],
    ]);
    // Each at the time Bastion stored for it, a month before the import.
    const log: ConversationLogEntry[] = JSON.parse(files[2] ?? "").bots.chief.entries;
    const storedAt = new Map(log.map(({ text, createdAt }) => [text, Date.parse(createdAt)]));
    for (const event of said(record)) {
      const own = Number(event.meta.sentAt ?? event.at);
      expect(own).toBe(storedAt.get(event.text));
      expect(event.at).toBeLessThan(Date.now() - AGO + DAY);
    }

    const after = await bastion.agents.readConversation("chief");
    expect(after.messages.map(({ author, text }) => [author, text])).toEqual(
      live.messages.map(({ author, text }) => [author, text]),
    );
    // The agent finds it with its own tool.
    await bastion.turn("chief", "Procure o teto", {
      calls: [{ tool: "search", arguments: { query: "teto compra" } }],
    });
    expect((await codex.answers()).at(-1)?.text).toContain("person: Teto da compra: R$ 35 mil");
    expect(bastion.errors()).toEqual([]);
  });

  it("adds nothing twice when Bastion restarts or the conversation goes on", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    const first = await bench.start(codex);
    // Said at once: the history comes first all the same.
    await first.turn("chief", "E o prazo?", { answer: "Dia 10." });
    await first.agents.readConversation("chief");
    await first.agents.stop();
    const record = await bench.record("chief");
    expectNothingTwice(record);
    expect(texts(record)).toEqual([
      "Teto da compra: R$ 35 mil",
      "Anotado, 35 mil.",
      "Qual o protocolo?",
      "Protocolo 2026/001.234-5.",
      "E o prazo?",
      "Dia 10.",
    ]);
    expect(said(record).map(({ origin }) => origin)).toEqual([
      ...Array(4).fill("import"),
      "live",
      "live",
    ]);

    const second = await bench.start(codex);
    await second.agents.readConversation("chief");
    await second.agents.stop();
    expect(said(await bench.record("chief"))).toEqual(said(record));
  });

  it("goes on with an import that a stop cut off, and adds nothing twice", async () => {
    const codex = await bench.provider("codex");
    const total = 3 * HISTORY_IMPORT_BATCH;
    const created = await bench.start(codex);
    await created.agent("chief");
    await created.agents.stop();
    await forgetRecords();
    await writeLog({ chief: total });
    let stopped: Promise<void> | null = null;
    let first = null as Bastion | null;
    writeBatchesWith(async (registro, events) => {
      const results = await registro.appendMany(events);
      stopped ??= first?.agents.stop() ?? null;
      return results;
    });
    await bench.start(codex, {}, (bastion) => {
      first = bastion;
    });
    await stopped;
    expect(stopped).not.toBeNull();
    expect(await bench.record("chief")).toHaveLength(HISTORY_IMPORT_BATCH);
    expect(await importOver("chief")).toBe(false);

    vi.restoreAllMocks();
    await bench.start(codex);
    const record = await imported("chief");
    expect(record).toHaveLength(total);
    expectNothingTwice(record);
  });

  it("adds the history to a record live capture began, without repeating what it holds", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    const first = await bench.start(codex);
    await first.turn("chief", "E o prazo?", { answer: "Dia 10." });
    await first.agents.stop();
    // As a record made before imports existed: only what was captured live, and no flag.
    const live = said(await bench.record("chief")).filter(({ origin }) => origin === "live");
    await forgetRecords();
    const writer = new MemoryStore(bench.userData);
    const registro = await writer.registro("chief");
    for (const { id: _id, length: _length, ...event } of live) await registro.append(event);
    await writer.close();

    await bench.start(codex);
    const record = await imported("chief");
    expectNothingTwice(record);
    expect(texts(record)).toHaveLength(6);
    expect(said(record).filter(({ origin }) => origin === "live")).toHaveLength(live.length);
  });

  it("recovers what the session holds beyond the log's cut at the first reading, also after one with the provider down", async () => {
    const codex = await bench.provider("codex");
    const created = await bench.start(codex);
    await created.agent("chief");
    await created.turn("chief", "Primeira", { answer: "Primeira resposta" });
    await created.agents.stop();
    // The session holds 1,150 turns, 2,300 messages, that Bastion's mailbox knows nothing of.
    const [bot] = JSON.parse(await readFile(join(bench.userData, "bots.json"), "utf8")).bots.filter(
      ({ id }: { id: string }) => id === "chief",
    );
    const started = Math.trunc((Date.now() - AGO) / 1_000);
    const turns = Array.from({ length: 1_150 }, (_, index) => ({
      id: `past-${index}`,
      threadId: bot.threadId,
      status: "completed",
      startedAt: started + index * 60,
      items: [
        {
          type: "userMessage",
          id: `past-user-${index}`,
          content: [{ type: "text", text: `Pedido ${index}` }],
        },
        { type: "agentMessage", id: `past-answer-${index}`, text: `Resposta ${index}` },
      ],
    }));
    await writeFile(join(bench.root, "codex-script.json.turns"), JSON.stringify(turns));
    // Reading it once fills the log to its cap; then the agent is one from before the records.
    const reader = await bench.start(codex);
    await reader.agents.readConversation("chief");
    await reader.agents.stop();
    await forgetRecords();
    const { bots } = JSON.parse(await conversationLogText(bench.userData));
    expect(bots.chief.entries).toHaveLength(CONVERSATION_LOG_MAX_ENTRIES);

    process.env.OPENBOT_CODEX_PATH = join(bench.root, "missing");
    const bastion = await bench.start(codex);
    await bastion.agents.readConversation("chief");
    const oldest = () =>
      bench.record("chief").then((events) => events.some(({ text }) => text === "Pedido 0"));
    expect((await imported("chief")).length).toBeGreaterThanOrEqual(CONVERSATION_LOG_MAX_ENTRIES);
    expect(await oldest()).toBe(false);

    process.env.OPENBOT_CODEX_PATH = await createFakeCodex(bench.root);
    await bastion.agents.checkProvider("codex");
    await bastion.agents.readConversation("chief");
    await waitFor(oldest);
    await bastion.agents.stop();
    const record = await bench.record("chief");
    expectNothingTwice(record);
    expect(texts(record).filter((text) => /^(Pedido|Resposta) \d+$/.test(text))).toHaveLength(
      2_300,
    );
    const first = record.find(({ text }) => text === "Pedido 0");
    expect(first).toMatchObject({ actor: "person", origin: "sweep", at: started * 1_000 });
    const search = new MemoryStore(bench.userData);
    const { hits } = await (await search.registro("chief")).search({ query: '"Resposta 1"' });
    await search.close();
    expect(hits.map(({ excerpt }) => excerpt)).toEqual(["Resposta 1"]);
  });

  it("brings back nothing of a lookup made through the bridge, which the session holds as a tool item", async () => {
    const codex = await bench.provider("codex");
    const before = await bench.start(codex, { memory: { mode: "off" } });
    await before.agent("chief");
    await before.turn("chief", "Teto da compra: R$ 35 mil", { answer: "Anotado." });
    await before.agents.stop();
    const looking = await bench.start(codex);
    const lookup = {
      namespace: lateMemoryNamespace("codex"),
      tool: "search",
      arguments: { query: "compra" },
    };
    await looking.turn("chief", "Qual era o teto?", { calls: [lookup], answer: "35 mil." });
    await looking.agents.stop();
    const [found] = await codex.answers();
    expect(found).toMatchObject({ success: true });
    expect(found?.text).toMatch(/^Memory search for "compra"/);

    // Without its record, the agent gets it back from what Bastion holds; without the log too, the
    // sweep of the session is all there is for the answers.
    await forgetRecords();
    await rm(join(bench.userData, "conversation-log.json"));
    const request = vi.spyOn(CodexAppServerClient.prototype, "request");
    const bastion = await bench.start(codex);
    await bastion.agents.readConversation("chief");
    await waitFor(async () => texts(await bench.record("chief")).includes("35 mil."));
    await bastion.agents.stop();

    // The session was read with the call and its answer in it, as Codex keeps them.
    const read = request.mock.calls.findIndex(([method]) => method === "thread/read");
    const { thread } = (await request.mock.results[read].value) as {
      thread: { turns: Array<{ items: Array<Record<string, unknown>> }> };
    };
    expect(thread.turns.map(({ items }) => items.map(({ type }) => type))).toEqual([
      ["userMessage", "agentMessage"],
      ["userMessage", "mcpToolCall", "agentMessage"],
    ]);
    expect(thread.turns[1]?.items[1]).toMatchObject({
      server: "bastion_memory",
      tool: "search",
      status: "completed",
      arguments: { query: "compra" },
      result: { content: [{ type: "text", text: found?.text }] },
    });
    const record = await bench.record("chief");
    expect(texts(record).sort()).toEqual(
      ["Teto da compra: R$ 35 mil", "Anotado.", "Qual era o teto?", "35 mil."].sort(),
    );
    expect(record.filter(({ kind }) => kind.startsWith("tool"))).toEqual([]);
    expect(JSON.stringify(record)).not.toContain("Memory search for");
  });

  it("adds nothing when Claude's session gives an answer under other ids", async () => {
    const fake = fakeClaudeRuntime(bench.root);
    fake.onTurn = async (turnId) => {
      const { client, threadId } = fake;
      const item = { id: `${turnId}:assistant`, type: "agentMessage", text: "Vejo.\n\nÉ 42." };
      client?.emit("notification", {
        method: "item/completed",
        params: { threadId, turnId, item },
      });
      client?.emit("notification", {
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
    };
    const claude: MemoryProvider = {
      ...(await bench.provider("claude")),
      options: { providers: { claude: fake.runtime } },
      script: async () => undefined,
    };
    const bastion = await bench.start(claude);
    await bastion.agent("chief");
    await bastion.turn("chief", "Quanto é?");
    const [delivery] = bastion.agents.listQueue("chief").deliveries;
    fake.readTurns.push({
      id: "claude-turn-1",
      status: "completed",
      items: [
        { type: "userMessage", id: "u", clientId: delivery?.id, content: [] },
        { type: "agentMessage", id: "re-read-1", text: "Vejo." },
        { type: "agentMessage", id: "re-read-2", text: "É 42." },
      ],
    });
    await bastion.agents.readConversation("chief");
    await bastion.agents.stop();
    expect(answers(await bench.record("chief")).map(({ text }) => text)).toEqual([
      "Vejo.\n\nÉ 42.",
    ]);

    // Nor when the record is made from the log, and the session gives
    // the answer under yet another id.
    fake.readTurns.push({
      ...(fake.readTurns.pop() as object),
      items: [{ type: "agentMessage", id: "re-read-3", text: "Vejo.\n\nÉ 42." }],
    });
    await forgetRecords();
    const again = await bench.start(claude);
    await again.agents.readConversation("chief");
    await again.agents.stop();
    // Whichever of the two the log took first, it alone is in the record.
    const log: ConversationLogEntry[] = JSON.parse(await conversationLogText(bench.userData)).bots
      .chief.entries;
    const inLog = log.filter(({ author }) => author === "assistant").map(({ text }) => text);
    expect(inLog.join("\n\n")).toBe("Vejo.\n\nÉ 42.");
    expect(answers(await bench.record("chief")).map(({ text }) => text)).toEqual(inLog);
  });

  it("holds an answer that ended while Bastion was closed exactly once, without a reading", async () => {
    const codex = await bench.provider("codex");
    const first = await bench.start(codex);
    await first.agent("chief");
    await codex.script({ when: "Demora", hold: true });
    await first.agents.sendMessage({ botId: "chief", text: "Demora" });
    await waitFor(() => first.agents.listQueue("chief").deliveries[0]?.status === "running");
    await waitFor(async () => (await codex.turnTexts()).length === 1);
    await first.agents.stop();
    const path = join(bench.root, "codex-script.json.turns");
    const turns = JSON.parse(await readFile(path, "utf8"));
    turns[0].status = "completed";
    turns[0].items.push({ type: "agentMessage", id: "late", text: "Terminei sozinho." });
    await writeFile(path, JSON.stringify(turns));

    const second = await bench.start(codex);
    await waitFor(async () => answers(await bench.record("chief")).length > 0);
    await second.agents.readConversation("chief");
    await second.agents.stop();
    const record = await bench.record("chief");
    expect(texts(record)).toEqual(["Demora", "Terminei sozinho."]);
    expectNothingTwice(record);
  });

  it.each(["completed", "failed", "interrupted"])(
    "holds a message whose turn was running when an earlier Bastion stopped, then found %s",
    async (ending) => {
      const codex = await bench.provider("codex");
      const first = await bench.start(codex);
      await first.agent("chief");
      await codex.script({ when: "Demora", hold: true });
      await first.agents.sendMessage({ botId: "chief", text: "Demora" });
      await waitFor(() => first.agents.listQueue("chief").deliveries[0]?.status === "running");
      await waitFor(async () => (await codex.turnTexts()).length === 1);
      await first.agents.stop();
      await forgetRecords();
      await editFirstTurn((turn) => {
        turn.status = ending;
      });
      const second = await bench.start(codex);
      await imported("chief");
      await second.agents.readConversation("chief");
      await second.agents.stop();
      const [delivery] = second.agents.listQueue("chief").deliveries;
      expect(delivery?.status).toBe(ending);
      expect(said(await bench.record("chief"))).toMatchObject([
        { key: `msg:${delivery?.id}`, actor: "person", text: "Demora" },
      ]);
    },
  );

  it("holds the final answer of a turn that had already spoken when Bastion closed", async () => {
    const codex = await bench.provider("codex");
    const first = await bench.start(codex);
    await first.agent("chief");
    const commentary = {
      id: "msg_live",
      type: "agentMessage",
      phase: "commentary",
      text: "Vou olhar o edital.",
    };
    await codex.script({
      when: "Demora",
      calls: [{ told: { method: "item/completed", item: commentary } }],
      hold: true,
    });
    await first.agents.sendMessage({ botId: "chief", text: "Demora" });
    await waitFor(async () => answers(await bench.record("chief")).length === 1);
    await first.agents.stop();
    await editFirstTurn((turn) => {
      turn.status = "completed";
      turn.items.push(commentary, {
        type: "agentMessage",
        id: "msg_late",
        text: "O teto é 35 mil.",
      });
    });
    // Recovered without a reading, then read in two runs.
    for (let run = 0; run < 2; run += 1) {
      const bastion = await bench.start(codex);
      await waitFor(async () => answers(await bench.record("chief")).length === 2);
      await bastion.agents.readConversation("chief");
      await bastion.agents.stop();
      const record = await bench.record("chief");
      expect(texts(record)).toEqual(["Demora", "Vou olhar o edital.", "O teto é 35 mil."]);
      expectNothingTwice(record);
    }
  });

  it("holds both sessions of an agent whose Codex session was lost and replaced", async () => {
    const codex = await bench.provider("codex");
    const first = await bench.start(codex);
    await first.agent("chief");
    await first.turn("chief", "Um", { answer: "Primeira" });
    await first.agents.stop();
    await forgetRecords();
    const botsPath = join(bench.userData, "bots.json");
    const { bots } = JSON.parse(await readFile(botsPath, "utf8"));
    const old = bots.find(({ id }: { id: string }) => id === "chief").threadId;
    // Said in Codex itself: no delivery tells these messages.
    const session = (threadId: string, tag: string) =>
      [0, 1, 2].map((index) => ({
        id: `${tag}-${index}`,
        threadId,
        status: "completed",
        startedAt: 1_700_000_000 + index,
        items: [
          {
            type: "userMessage",
            id: "",
            content: [{ type: "text", text: `${tag} pede ${index}` }],
          },
          { type: "agentMessage", id: "", text: `${tag} responde ${index}` },
        ],
      }));
    await writeFile(turnsPath(), JSON.stringify(session(old, "A")));
    const second = await bench.start(codex);
    await second.agents.readConversation("chief");
    await second.agents.stop();
    await writeFile(botsPath, (await readFile(botsPath, "utf8")).replaceAll(old, `${old}-new`));
    await writeFile(turnsPath(), JSON.stringify(session(`${old}-new`, "B")));
    for (let run = 0; run < 2; run += 1) {
      const bastion = await bench.start(codex);
      await bastion.agents.readConversation("chief");
      await bastion.agents.stop();
      const record = await bench.record("chief");
      expectNothingTwice(record);
      for (const tag of ["A", "B"]) {
        expect(texts(record).filter((text) => text.startsWith(`${tag} `))).toHaveLength(6);
      }
    }
  });

  it("never holds Claude's own lines as the person's, nor what was said after one twice", async () => {
    const fake = fakeClaudeRuntime(bench.root);
    fake.onTurn = async (turnId) => {
      const { client, threadId } = fake;
      const item = { id: `${turnId}:assistant`, type: "agentMessage", text: "Vou ler.\n\nFim." };
      const turn = { id: turnId, status: "completed" };
      client?.emit("notification", {
        method: "item/completed",
        params: { threadId, turnId, item },
      });
      client?.emit("notification", { method: "turn/completed", params: { threadId, turn } });
    };
    const claude: MemoryProvider = {
      ...(await bench.provider("claude")),
      options: { providers: { claude: fake.runtime } },
      script: async () => undefined,
    };
    const bastion = await bench.start(claude);
    await bastion.agent("chief");
    await bastion.turn("chief", "Pedido real");
    const [delivery] = bastion.agents.listQueue("chief").deliveries;
    const turn = (id: string, lineId: string, line: string, answer?: string) => ({
      id,
      status: "completed",
      items: [
        {
          type: "userMessage",
          id: lineId,
          clientId: lineId,
          content: [{ type: "text", text: line }],
        },
        ...(answer ? [{ type: "agentMessage", id: `${id}-answer`, text: answer }] : []),
      ],
    });
    fake.readTurns.push(
      turn(
        "s1",
        "s1",
        "This session is being continued from a previous conversation that ran out…",
      ),
      turn(delivery?.turnId ?? "", delivery?.id ?? "", "Pedido real", "Vou ler."),
      turn("n1", "n1", "<task-notification>done</task-notification>", "Fim."),
    );
    await bastion.agents.readConversation("chief");
    await bastion.agents.stop();
    const expected = ["Pedido real", "Vou ler.\n\nFim."];
    expect(texts(await bench.record("chief"))).toEqual(expected);

    // The log took those lines from the conversation: a record made from it leaves them out too.
    const logPath = join(bench.userData, "conversation-log.json");
    expect(await readFile(logPath, "utf8")).toContain("task-notification");
    // The log keeps the answer as it was heard, or as the session tells it when nothing else
    // happened while the session was read: a record is made from each.
    const heard = { id: `${delivery?.turnId}:assistant`, text: "Vou ler.\n\nFim." };
    const told = { id: `${delivery?.turnId}-answer`, text: "Vou ler." };
    const made = [
      { answer: heard, record: expected },
      { answer: told, record: ["Pedido real", "Vou ler.", "Fim."] },
    ];
    for (const { answer, record } of made) {
      const log = JSON.parse(await readFile(logPath, "utf8"));
      const entries: ConversationLogEntry[] = log.bots.chief.entries;
      const logged = entries.filter(
        (entry) => entry.turnId === delivery?.turnId && entry.author === "assistant",
      );
      expect(logged).toHaveLength(1);
      Object.assign(logged[0] ?? {}, answer);
      await writeFile(logPath, JSON.stringify(log));
      await forgetRecords();
      const again = await bench.start(claude);
      // The import first: reading the session writes the log again.
      expect(texts(await imported("chief"))).toEqual(record);
      await again.agents.readConversation("chief");
      await again.agents.stop();
      expect(texts(await bench.record("chief"))).toEqual(record);
    }
  });

  it("holds nothing Claude Code wrote at a compaction, nor a reply it kept, twice", async () => {
    const replies = ["Um.\n\nPrimeira.", "Segunda.", null];
    const fake = fakeClaudeRuntime(bench.root);
    fake.onTurn = async (turnId) => {
      const { client, threadId } = fake;
      const text = replies[fake.turns.length - 1];
      const turn = { id: turnId, status: "completed" };
      if (text) {
        const item = { id: `${turnId}:assistant`, type: "agentMessage", text };
        client?.emit("notification", {
          method: "item/completed",
          params: { threadId, turnId, item },
        });
      }
      client?.emit("notification", { method: "turn/completed", params: { threadId, turn } });
    };
    const claude: MemoryProvider = {
      ...(await bench.provider("claude")),
      options: { providers: { claude: fake.runtime } },
      script: async () => undefined,
    };
    const bastion = await bench.start(claude);
    await bastion.agent("chief");
    await bastion.turn("chief", "Pedido um");
    await bastion.turn("chief", "Pedido dois");
    await bastion.turn("chief", "/compact");
    const summary =
      "This session is being continued from a previous conversation that ran out of context. Mais.";
    const output = "<local-command-stdout>Compacted </local-command-stdout>";
    const kept = ["Primeira.", "Segunda."];
    const turn = (id: string, line: string, ...answers: string[]) => ({
      id,
      status: "completed",
      items: [
        { type: "userMessage", id, clientId: id, content: [{ type: "text", text: line }] },
        ...answers.map((text, index) => ({ type: "agentMessage", id: `${id}-${index}`, text })),
      ],
    });
    fake.readTurns.push(turn("s1", summary, ...kept), turn("o1", output));
    await bastion.agents.readConversation("chief");
    await bastion.agents.stop();
    const expected = ["Pedido um", replies[0], "Pedido dois", replies[1], "/compact"];
    expect(texts(await bench.record("chief"))).toEqual(expected);

    // Nor when the record is made from a log in which an older build kept them all.
    const logPath = join(bench.userData, "conversation-log.json");
    const log = JSON.parse(await readFile(logPath, "utf8"));
    const entries: ConversationLogEntry[] = log.bots.chief.entries;
    const last = entries.at(-1) as ConversationLogEntry;
    const old = { createdAt: last.createdAt, loggedAt: last.loggedAt, provider: last.provider };
    entries.push(
      { ...old, id: "s1", turnId: "s1", author: "user", text: summary },
      ...kept.map((text, index) => ({
        ...old,
        id: `s1-${index}`,
        turnId: "s1",
        author: "assistant" as const,
        text,
      })),
      { ...old, id: "o1", turnId: "o1", author: "user", text: output },
    );
    await writeFile(logPath, JSON.stringify(log));
    await forgetRecords();
    const again = await bench.start(claude);
    expect(texts(await imported("chief"))).toEqual(expected);
    await again.agents.readConversation("chief");
    await again.agents.stop();
    expect(texts(await bench.record("chief"))).toEqual(expected);
  });

  it("keeps, once, what was said after a compaction whose summary the log lost", async () => {
    const fake = fakeClaudeRuntime(bench.root);
    const said = "Um.\n\nPronto.";
    fake.onTurn = async (turnId) => {
      const { client, threadId } = fake;
      const item = { id: `${turnId}:assistant`, type: "agentMessage", text: said };
      const turn = { id: turnId, status: "completed" };
      client?.emit("notification", {
        method: "item/completed",
        params: { threadId, turnId, item },
      });
      client?.emit("notification", { method: "turn/completed", params: { threadId, turn } });
    };
    const claude: MemoryProvider = {
      ...(await bench.provider("claude")),
      options: { providers: { claude: fake.runtime } },
      script: async () => undefined,
    };
    const bastion = await bench.start(claude);
    await bastion.agent("chief");
    await bastion.turn("chief", "Pedido um");
    const [delivery] = bastion.agents.listQueue("chief").deliveries;
    await bastion.agents.stop();

    // An older build logged the turn of the summary; the summary itself is gone. Its first reply is
    // one the compaction kept, its last says old words again. The live answer is put in the log
    // here: whether it got there before the stop is not what this test is about.
    const logPath = join(bench.userData, "conversation-log.json");
    const log = JSON.parse(await readFile(logPath, "utf8"));
    const asked = delivery?.createdAt ?? "";
    const logEntry = (id: string, turnId: string, text: string): ConversationLogEntry => ({
      id,
      turnId,
      author: "assistant",
      text,
      createdAt: asked,
      loggedAt: asked,
      provider: "claude",
    });
    const turnId = delivery?.turnId ?? "";
    const entries: ConversationLogEntry[] = log.bots.chief.entries;
    log.bots.chief.entries = [
      ...entries.filter(({ author }) => author !== "assistant"),
      logEntry(`${turnId}:assistant`, turnId, said),
      logEntry("s1-0", "s1", "Um."),
      logEntry("s1-1", "s1", "Passo B."),
      logEntry("s1-2", "s1", "Pronto."),
    ];
    await writeFile(logPath, JSON.stringify(log));
    await forgetRecords();
    const again = await bench.start(claude);
    const expected = ["Pedido um", said, "Passo B.", "Pronto."];
    const record = await imported("chief");
    expect(texts(record)).toEqual(expected);
    // The first reading of a run sweeps: the messages are on screen, from the log alone.
    const shown = await again.agents.readConversation("chief");
    expect(shown.messages.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["s1-0", "s1-1", "s1-2"]),
    );
    await again.agents.stop();
    expect(await bench.record("chief")).toEqual(record);
    // And so does the first one of the next run.
    const later = await bench.start(claude);
    await later.agents.readConversation("chief");
    await later.agents.stop();
    expect(await bench.record("chief")).toEqual(record);
  });

  it("starts without waiting for the import", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const importHistory = vi
      .spyOn(AgentMemory.prototype, "importHistory")
      .mockImplementation(() => held);
    const started = bench.start(codex);
    try {
      const outcome = await Promise.race([
        started.then(() => "started"),
        new Promise((resolve) => setTimeout(resolve, 10_000, "still waiting")),
      ]);
      expect(outcome).toBe("started");
      expect(importHistory).toHaveBeenCalledWith("chief");
    } finally {
      release();
      await started;
    }
  }, 20_000);

  it("sweeps once per run, and again after a failure kept something out", async () => {
    const codex = await bench.provider("codex");
    const bastion = await bench.start(codex);
    await bastion.agent("chief");
    await bastion.turn("chief", "Um", { answer: "Primeira" });
    const sweep = vi.spyOn(AgentMemory.prototype, "sweep");
    await bastion.agents.readConversation("chief");
    await bastion.agents.readConversation("chief");
    // A reading never asks for more than its one sweep of the run.
    expect(sweep.mock.calls.map(([botId, , options]) => [botId, options])).toEqual([
      ["chief", { always: false }],
      ["chief", { always: false }],
    ]);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = vi
      .spyOn(MemoryStore.prototype, "registro")
      .mockRejectedValue(new MemoryUnavailableError("io"));
    await bastion.turn("chief", "Dois", { answer: "Segunda" });
    await waitFor(() => memoryWarnings(bastion).length === 1);
    broken.mockRestore();
    await bastion.turn("chief", "Tres", { answer: "Terceira" });
    expect(texts(await bench.record("chief"))).not.toContain("Segunda");
    await bastion.agents.readConversation("chief");
    await waitFor(async () => texts(await bench.record("chief")).includes("Segunda"));
    await bastion.agents.stop();
    const record = await bench.record("chief");
    // In its place in the conversation, not where it was recovered.
    expect(texts(record)).toEqual(["Um", "Primeira", "Dois", "Segunda", "Tres", "Terceira"]);
    expectNothingTwice(record);
    expect(memoryWarnings(bastion)).toHaveLength(1);
  });

  it("starts, warns once and shows the conversation when the import fails, and imports at the next start", async () => {
    const codex = await bench.provider("codex");
    await oldAgent(codex);
    const files = await stateFiles();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    writeBatchesWith(() => Promise.reject(new MemoryUnavailableError("io")));
    process.env.OPENBOT_CODEX_PATH = join(bench.root, "missing");
    const first = await bench.start(codex);
    await waitFor(() => memoryWarnings(first).length > 0);
    const shown = await first.agents.readConversation("chief");
    expect(shown.messages.map(({ text }) => text)).toEqual([
      "Teto da compra: R$ 35 mil",
      "Anotado, 35 mil.",
      "Qual o protocolo?",
      "Protocolo 2026/001.234-5.",
    ]);
    await first.agents.stop();
    expect(memoryWarnings(first)).toHaveLength(1);
    expect(warned.mock.calls).toEqual([["Memory record unavailable (io)."]]);
    expect(await bench.record("chief")).toEqual([]);
    expect(await stateFiles()).toEqual(files);

    vi.restoreAllMocks();
    const second = await bench.start(codex);
    expect(texts(await imported("chief"))).toHaveLength(4);
    expect(screen(await second.agents.readConversation("chief"))).toEqual(screen(shown));
  });

  it("imports a standalone thread like an agent, and makes no record for an agent nobody talked to", async () => {
    const codex = await bench.provider("codex");
    const before = await bench.start(codex);
    const thread = await before.thread();
    await before.agent("silent");
    await before.turn(thread, "Conversa solta", { answer: "Solta mesmo." });
    await before.agents.stop();
    await makeItOld();

    const bastion = await bench.start(codex);
    const record = await imported(thread);
    expect(texts(record)).toEqual(["Conversa solta", "Solta mesmo."]);
    await bastion.agents.stop();
    await expect(readFile(join(bench.userData, "memory", "silent"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("gives an agent deleted during its import no record back", async () => {
    const codex = await bench.provider("codex");
    const created = await bench.start(codex);
    await created.agent("chief");
    await created.agent("other");
    await created.agents.stop();
    await forgetRecords();
    await writeLog({ chief: 3 * HISTORY_IMPORT_BATCH, other: 1 });
    let current = null as Bastion | null;
    let deleted: Promise<void> | null = null;
    let batches = 0;
    writeBatchesWith((registro, events) => {
      if (events.length > 1) {
        batches += 1;
        deleted ??= current?.agents.deleteBot("chief") ?? null;
      }
      return registro.appendMany(events);
    });
    const bastion = await bench.start(codex, {}, (starting) => {
      current = starting;
    });
    await deleted;
    // The import went on with the others.
    expect(await imported("other")).toHaveLength(1);
    await bastion.agents.stop();
    expect(batches).toBe(1);
    await expect(readFile(join(bench.userData, "memory", "chief"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(memoryWarnings(bastion)).toEqual([]);
  });
});
