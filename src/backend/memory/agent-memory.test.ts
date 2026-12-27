// @vitest-environment node
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentPromptQuestion,
  ConversationBreak,
  ConversationMessage,
  QueueDelivery,
} from "../../shared/ipc";
import type { DynamicToolCallParams, DynamicToolResult } from "../protocol";
import { breakSearchIndex } from "../testing/damaged-record";
import {
  AgentMemory,
  type AgentMemoryOptions,
  type AgentMemoryRegistro,
  type AgentMemoryStore,
  MEMORY_IMAGE_PLACEHOLDER,
  MEMORY_PENDING_BYTES,
  MEMORY_PROMPT_TOOL,
  MEMORY_SECRET_PLACEHOLDER,
  MEMORY_SETTLE_WAIT_MS,
  MEMORY_STANDING_INSTRUCTIONS,
  MEMORY_UNAVAILABLE_CODE,
  MEMORY_UNAVAILABLE_TEXT,
  MEMORY_UPKEEP_LOOK_MS,
  MemoryUpkeep,
  type MemoryUpkeepOptions,
  type MemoryUpkeepRun,
  NOTEBOOK_KNOWN_META_KEY,
  RESUME_NOTICE_META_KEY,
  RESUME_NOTICE_STANDING_INSTRUCTIONS,
  StoredToolsTimeoutError,
  TOOLS_RECOVERY_BATCH,
  TOOLS_RECOVERY_BATCH_CHARS,
  TURN_HEAD_TIMEOUT_MS,
  type TurnHeadReceipt,
  type TurnHeadRequest,
} from "./agent-memory";
import { systemTimeZone } from "./clock";
import { MEMORY_WORK_CURSOR } from "./consolidator";
import type { MemoryEvent, MemoryEventInput } from "./events";
import { MEMORY_TOOL_UNAVAILABLE_TEXT } from "./memory-tools";
import { nativeToolCall, nativeToolResult } from "./native-tools";
import { NOTEBOOK_TOOL_UNAVAILABLE_TEXT, runNotebookTool } from "./notebook-tools";
import type { StoredToolsReading } from "./recovered-tools";
import {
  type MemoryAppendResult,
  MemoryStore,
  MemoryUnavailableError,
  type Registro,
  registroPath,
} from "./registro";
import { MEMORY_WORK_FILE, MemoryWorkStore } from "./work-store";

/** 2026-12-19 12:00 UTC. */
const NOON = Date.UTC(2026, 11, 19, 12);
const MINUTE = 60_000;

let root: string;
let store: MemoryStore;
/** The provider of each agent that exists; an agent missing here does not exist. */
let providers: Map<string, string>;
/** The agents told that their record is unavailable, one entry per warning. */
let warned: string[];
let clock: number;
let memory: AgentMemory;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-agent-memory-"));
  store = new MemoryStore(root);
  providers = new Map([
    ["chief", "codex"],
    ["scout", "claude"],
  ]);
  warned = [];
  clock = NOON;
  memory = memoryOver(store);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  await memory.close();
  await store.close();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** An AgentMemory whose clock moves one minute with each event it stamps. */
function memoryOver(
  target: AgentMemoryStore,
  options: Partial<AgentMemoryOptions> = {},
): AgentMemory {
  return new AgentMemory(target, {
    providerOf: (botId) => providers.get(botId) ?? null,
    onUnavailable: (botId) => warned.push(botId),
    now: () => {
      clock += MINUTE;
      return clock;
    },
    // What a turn is told of the notebook has tests of its own; the others read the whole head.
    notebook: false,
    ...options,
  });
}

/** `registro` with another way of writing: everything else it does as before. */
function withAppend(
  registro: AgentMemoryRegistro,
  append: AgentMemoryRegistro["append"],
): AgentMemoryRegistro {
  return {
    append,
    appendMany: (events) => registro.appendMany(events),
    recorded: (filter) => registro.recorded(filter),
    getMeta: (key) => registro.getMeta(key),
    setMeta: (key, value) => registro.setMeta(key, value),
    search: (query) => registro.search(query),
    open: (request) => registro.open(request),
    timeline: (query) => registro.timeline(query),
    summary: () => registro.summary(),
    events: (filter) => registro.events(filter),
    recentEvents: (query) => registro.recentEvents(query),
    eventsAfter: (query) => registro.eventsAfter(query),
    eventsByIds: (ids) => registro.eventsByIds(ids),
    eventId: (key) => registro.eventId(key),
    notes: () => registro.notes(),
    changeNotes: (decide) => registro.changeNotes(decide),
    lastEventId: () => registro.lastEventId(),
    notebookProblem: () => registro.notebookProblem(),
    eventParts: (...args) => registro.eventParts(...args),
    startProcesses: (first) => registro.startProcesses(first),
    processHeads: () => registro.processHeads(),
    processes: (ids) => registro.processes(ids),
    writeProcesses: (write) => registro.writeProcesses(write),
    searchProcesses: (query) => registro.searchProcesses(query),
    processesNamed: (...args) => registro.processesNamed(...args),
    processProblem: () => registro.processProblem(),
    changeLabels: (ids, decide) => registro.changeLabels(ids, decide),
  };
}

/** Everything in an agent's record, in reading order; nothing is created to read it. */
async function recorded(botId: string): Promise<MemoryEvent[]> {
  await memory.settled();
  if (!(await exists(registroPath(root, botId)))) return [];
  return (await store.registro(botId)).events();
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function delivery(overrides: Partial<QueueDelivery> = {}): QueueDelivery {
  return {
    id: "delivery-1",
    messageId: "message-1",
    recipientBotId: "chief",
    sender: { kind: "user" },
    text: "Qual era o protocolo da licitação?",
    attachments: [],
    replyToMessageId: null,
    status: "starting",
    position: null,
    turnId: null,
    error: null,
    createdAt: new Date(NOON - 5 * MINUTE).toISOString(),
    ...overrides,
  };
}

function answer(overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id: "item-1",
    turnId: "turn-1",
    author: "assistant",
    text: "O protocolo é 2026/001.234-5.",
    createdAt: new Date(NOON).toISOString(),
    status: "completed",
    itemType: "agentMessage",
    ...overrides,
  };
}

function call(overrides: Partial<DynamicToolCallParams> = {}): DynamicToolCallParams {
  return {
    threadId: "thread-1",
    turnId: "turn-1",
    callId: "call-1",
    namespace: "openbot",
    tool: "list_agents",
    arguments: { scope: "all" },
    ...overrides,
  };
}

function question(overrides: Partial<AgentPromptQuestion> = {}): AgentPromptQuestion {
  return {
    id: "q1",
    header: "Prazo",
    question: "Qual é o prazo?",
    isSecret: false,
    options: null,
    ...overrides,
  };
}

/** A call to a memory tool, in the turn and under the call id given. */
function lookupCall(
  tool: string,
  args: unknown,
  overrides: Partial<DynamicToolCallParams> = {},
): DynamicToolCallParams {
  return call({ namespace: "bastion_memory", tool, arguments: args, ...overrides });
}

/** The one text a memory tool answered with. */
function textOf(result: DynamicToolResult): string {
  expect(result.contentItems).toHaveLength(1);
  const [item] = result.contentItems;
  if (item.type !== "inputText") throw new Error("A memory tool answers with text.");
  return item.text;
}

/** A store that works like `store` until told to fail. */
function flakyStore(): AgentMemoryStore & { failing: boolean; opened: number } {
  const flaky = {
    failing: false,
    opened: 0,
    registro: (botId: string) => {
      flaky.opened += 1;
      return flaky.failing
        ? Promise.reject(new MemoryUnavailableError("cannot_open"))
        : store.registro(botId);
    },
    delete: (botId: string) => store.delete(botId),
    close: () => store.close(),
  };
  return flaky;
}

describe("AgentMemory capture", () => {
  it("records who said what, with the original text and never as the person by mistake", async () => {
    memory.message(delivery());
    memory.message(
      delivery({
        id: "delivery-2",
        text: "Relatório semanal, por favor.",
      }),
      { routineKey: "routine.r1.o1" },
    );
    memory.message(
      delivery({
        id: "delivery-3",
        sender: { kind: "bot", botId: "scout" },
        text: "Segue o levantamento.",
        replyToMessageId: "message-0",
      }),
      { senderName: "Scout" },
    );
    memory.message(
      delivery({
        id: "delivery-4",
        sender: { kind: "research", runId: "run-7", botId: "chief" },
        text: "Resultado da pesquisa.",
      }),
    );

    const events = await recorded("chief");
    expect(events.map((event) => [event.key, event.kind, event.actor, event.text])).toEqual([
      ["msg:delivery-1", "message", "person", "Qual era o protocolo da licitação?"],
      ["msg:delivery-2", "message", "routine", "Relatório semanal, por favor."],
      ["msg:delivery-3", "message", "other_agent", "Segue o levantamento."],
      ["msg:delivery-4", "message", "research", "Resultado da pesquisa."],
    ]);
    expect(events.map((event) => event.at)).toEqual([
      NOON + MINUTE,
      NOON + 2 * MINUTE,
      NOON + 3 * MINUTE,
      NOON + 4 * MINUTE,
    ]);
    for (const event of events) {
      expect(event).toMatchObject({ visibility: "search", origin: "live", provider: "codex" });
      expect(event.meta.sentAt).toBe(NOON - 5 * MINUTE);
    }
    expect(events[0].meta).toEqual({ sentAt: NOON - 5 * MINUTE });
    expect(events[1].meta).toMatchObject({ routineKey: "routine.r1.o1" });
    expect(events[2].meta).toMatchObject({
      senderBotId: "scout",
      senderName: "Scout",
      replyToMessageId: "message-0",
    });
    expect(events[3].meta).toMatchObject({ runId: "run-7" });
  });

  it("keeps an attachment-only message with its file names", async () => {
    memory.message(
      delivery({
        text: "",
        attachments: [
          {
            id: "a1",
            name: "edital.pdf",
            size: 10,
            kind: "file",
            mimeType: "application/pdf",
            previewKind: "pdf",
            previewUrl: null,
          },
        ],
      }),
    );

    const [event] = await recorded("chief");
    expect(event).toMatchObject({ key: "msg:delivery-1", actor: "person" });
    // The names are in the text, so a search finds the message by its file.
    expect(event.text).toBe("[attached: edital.pdf]");
    expect(event.meta.attachments).toEqual(["edital.pdf"]);
  });

  it("records answers with their turn, phase and status, and skips one that says nothing", async () => {
    memory.answer(
      "chief",
      "turn-1",
      answer({ id: "item-1", itemType: "commentary", text: "Vou conferir." }),
    );
    memory.answer("chief", "turn-1", answer({ id: "item-2", itemType: "final_answer" }));
    memory.answer(
      "chief",
      "turn-2",
      answer({ id: "item-3", text: "Pela met", status: "interrupted" }),
    );
    memory.answer("chief", "turn-3", answer({ id: "item-4", text: "Falh", status: "failed" }));
    memory.answer("chief", "turn-4", answer({ id: "item-5", text: "   " }));
    memory.answer("chief", "turn-4", answer({ id: "item-6", author: "user" }));

    const events = await recorded("chief");
    expect(events.map((event) => [event.key, event.turnId, event.text, event.meta])).toEqual([
      ["msg:item-1", "turn-1", "Vou conferir.", { phase: "commentary" }],
      ["msg:item-2", "turn-1", "O protocolo é 2026/001.234-5.", { phase: "final_answer" }],
      ["msg:item-3", "turn-2", "Pela met", { status: "interrupted" }],
      ["msg:item-4", "turn-3", "Falh", { status: "failed" }],
    ]);
    for (const event of events) expect(event).toMatchObject({ kind: "answer", actor: "agent" });
  });

  it("records a tool call with its full arguments and the result, an image as a placeholder", async () => {
    const big = "x".repeat(300_000);
    memory.toolCalled(
      "chief",
      call({ arguments: { query: "licitação", pages: [1, 2], note: big } }),
    );
    memory.toolAnswered("chief", call(), {
      success: true,
      contentItems: [
        { type: "inputText", text: "Protocolo 2026/001.234-5" },
        { type: "inputImage", imageUrl: "data:image/png;base64,AAAA" },
        { type: "inputText", text: big },
      ],
    });
    memory.toolCalled("chief", call({ callId: "call-2", namespace: null, tool: "plain" }));
    memory.toolAnswered("chief", call({ callId: "call-2", namespace: null, tool: "plain" }), {
      success: false,
      contentItems: [{ type: "inputText", text: "Unknown connection." }],
    });
    memory.toolCalled("chief", call({ callId: "call-3" }));
    memory.toolFailed("chief", call({ callId: "call-3" }), new Error("The recipient is unknown."));

    const events = await recorded("chief");
    expect(events.map((event) => [event.key, event.kind, event.actor, event.tool])).toEqual([
      ["tc:turn-1:call-1", "tool_call", "agent", "openbot.list_agents"],
      ["tr:turn-1:call-1", "tool_result", "tool", "openbot.list_agents"],
      ["tc:turn-1:call-2", "tool_call", "agent", "plain"],
      ["tr:turn-1:call-2", "tool_result", "tool", "plain"],
      ["tc:turn-1:call-3", "tool_call", "agent", "openbot.list_agents"],
      ["tr:turn-1:call-3", "tool_result", "tool", "openbot.list_agents"],
    ]);
    expect(JSON.parse(events[0].text)).toEqual({ query: "licitação", pages: [1, 2], note: big });
    expect(events[1].text).toBe(`Protocolo 2026/001.234-5\n${MEMORY_IMAGE_PLACEHOLDER}\n${big}`);
    expect(events[1].text).not.toContain("base64");
    expect(events[1].meta).toEqual({});
    expect(events[3]).toMatchObject({ text: "Unknown connection.", meta: { isError: true } });
    expect(events[5]).toMatchObject({
      text: "Error: The recipient is unknown.",
      meta: { isError: true },
    });
    for (const event of events) {
      expect(event).toMatchObject({ turnId: "turn-1", visibility: "search" });
      expect(event.callId).toMatch(/^call-[123]$/);
    }
  });

  it("records a prompt's question and answer, and never a secret answer", async () => {
    const prompt = {
      requestId: 7,
      turnId: "turn-1",
      questions: [
        question({
          options: [
            { label: "Hoje", description: "Até o fim do dia" },
            { label: "Amanhã", description: "" },
          ],
          multiSelect: true,
        }),
        question({
          id: "q2",
          header: "Senha",
          question: "Qual é a senha do portal?",
          isSecret: true,
        }),
        question({ id: "q3", header: "Extra", question: "Algo mais?" }),
      ],
    };
    memory.promptAsked("chief", prompt);
    memory.promptAnswered("chief", prompt, {
      q1: ["Hoje", "Amanhã"],
      q2: ["hunter2-super-secret"],
      q3: ["  "],
      unknown: ["ignored"],
    });
    // The same request id in another turn (ids restart with the provider's process) is another prompt.
    const later = { requestId: 7, turnId: "turn-9", questions: [question()] };
    memory.promptAsked("chief", later);
    memory.promptAnswered("chief", later, { q1: ["Sexta-feira"] });
    // A prompt nobody answered leaves its question only.
    const unanswered = { requestId: 8, turnId: "turn-9", questions: [question()] };
    memory.promptAsked("chief", unanswered);
    memory.promptAnswered("chief", unanswered, {});

    const events = await recorded("chief");
    expect(events.map((event) => [event.key, event.kind, event.actor])).toEqual([
      ["prompt:turn-1:7:q", "tool_call", "agent"],
      ["prompt:turn-1:7:a", "message", "person"],
      ["prompt:turn-9:7:q", "tool_call", "agent"],
      ["prompt:turn-9:7:a", "message", "person"],
      ["prompt:turn-9:8:q", "tool_call", "agent"],
    ]);
    expect(events[0].tool).toBe(MEMORY_PROMPT_TOOL);
    expect(JSON.parse(events[0].text)).toEqual({
      questions: [
        {
          header: "Prazo",
          question: "Qual é o prazo?",
          options: [
            { label: "Hoje", description: "Até o fim do dia" },
            { label: "Amanhã", description: "" },
          ],
          multiSelect: true,
        },
        { header: "Senha", question: "Qual é a senha do portal?", isSecret: true },
        { header: "Extra", question: "Algo mais?" },
      ],
    });
    expect(events[1].text).toBe(`Prazo: Hoje, Amanhã\nSenha: ${MEMORY_SECRET_PLACEHOLDER}`);
    expect(events[3].text).toBe("Sexta-feira");
    expect(JSON.stringify(events)).not.toContain("hunter2");
    expect(JSON.stringify(events)).not.toContain("ignored");
  });

  it("marks sessions, compaction and a provider switch with their time", async () => {
    memory.sessionStarted("chief", "thread-1");
    memory.sessionResumed("chief", "thread-1");
    memory.sessionResumed("chief", "thread-1");
    memory.sessionReplaced("chief", "thread-2", "thread-1");
    memory.compacted("chief", {
      turnId: "turn-5",
      itemId: "compact-1",
      usedTokens: 82_000,
      contextWindow: 100_000,
    });
    memory.compacted("chief", { turnId: "turn-6" });
    const change: ConversationBreak = {
      at: new Date(NOON + 30_000).toISOString(),
      fromModel: "gpt-5.6-luna",
      toModel: "claude-opus-5",
      carriedDeliveryIds: [],
    };
    providers.set("chief", "claude");
    memory.providerSwitched("chief", change);

    const events = await recorded("chief");
    for (const event of events) {
      expect(event).toMatchObject({ kind: "marker", actor: "bastion", visibility: "timeline" });
    }
    const byKey = new Map(events.map((event) => [event.key, event]));
    expect([...byKey.keys()].sort()).toEqual(
      [
        "mk:session_started:thread-1",
        `mk:session_resumed:thread-1:${NOON + 2 * MINUTE}`,
        `mk:session_resumed:thread-1:${NOON + 3 * MINUTE}`,
        "mk:session_replaced:thread-2",
        "mk:compaction:turn-5:compact-1",
        "mk:compaction:turn-6:context",
        `mk:provider_switch:${change.at}`,
      ].sort(),
    );
    expect(byKey.get("mk:session_started:thread-1")).toMatchObject({
      at: NOON + MINUTE,
      provider: "codex",
      text: "A new Codex session started.",
      meta: { marker: "session_started", threadId: "thread-1" },
    });
    expect(byKey.get(`mk:session_resumed:thread-1:${NOON + 2 * MINUTE}`)).toMatchObject({
      at: NOON + 2 * MINUTE,
      text: "The Codex session was resumed.",
      meta: { marker: "session_resumed", threadId: "thread-1" },
    });
    expect(byKey.get("mk:session_replaced:thread-2")).toMatchObject({
      at: NOON + 4 * MINUTE,
      meta: { marker: "session_replaced", threadId: "thread-2", previousThreadId: "thread-1" },
    });
    expect(byKey.get("mk:compaction:turn-5:compact-1")).toMatchObject({
      at: NOON + 5 * MINUTE,
      text: "Codex compacted the context of this conversation. It held 82000 of 100000 tokens.",
      meta: { marker: "compaction", usedTokens: 82_000, contextWindow: 100_000 },
    });
    expect(byKey.get("mk:compaction:turn-6:context")).toMatchObject({
      text: "Codex compacted the context of this conversation.",
      meta: { marker: "compaction" },
    });
    // The switch is marked at the time of its conversation break, on the provider switched to.
    expect(byKey.get(`mk:provider_switch:${change.at}`)).toMatchObject({
      at: NOON + 30_000,
      provider: "claude",
      text: "Switched from Codex (gpt-5.6-luna) to Claude (claude-opus-5).",
      meta: {
        marker: "provider_switch",
        fromProvider: "codex",
        toProvider: "claude",
        fromModel: "gpt-5.6-luna",
        toModel: "claude-opus-5",
      },
    });
    // No marker is ever found by a search.
    const found = await (await store.registro("chief")).search({
      query: "session compacted Switched",
    });
    expect(found.hits).toEqual([]);
  });

  it("marks a provider switch by the clock of the service when it gives its time", async () => {
    const change: ConversationBreak = {
      at: new Date(NOON + 30_000).toISOString(),
      fromModel: "gpt-5.6-luna",
      toModel: "claude-opus-5",
      carriedDeliveryIds: [],
    };
    memory.providerSwitched("chief", change, NOON - 60 * MINUTE);
    expect(await recorded("chief")).toMatchObject([
      // Its key stays the one of its break, by which an import knows it.
      { key: `mk:provider_switch:${change.at}`, at: NOON - 60 * MINUTE },
    ]);
  });

  it("writes nothing twice: the first event of a key stands", async () => {
    memory.message(delivery());
    memory.answer("chief", "turn-1", answer());
    memory.toolCalled("chief", call());
    memory.sessionStarted("chief", "thread-1");
    await memory.settled();
    memory.message(delivery({ text: "Outra coisa." }));
    memory.answer("chief", "turn-1", answer({ text: "Outra resposta." }));
    memory.toolCalled("chief", call({ arguments: { other: true } }));
    memory.sessionStarted("chief", "thread-1");

    const events = await recorded("chief");
    expect(events.map((event) => event.key)).toEqual([
      "msg:delivery-1",
      "msg:item-1",
      "tc:turn-1:call-1",
      "mk:session_started:thread-1",
    ]);
    expect(events[0].text).toBe("Qual era o protocolo da licitação?");
    expect(events[1].text).toBe("O protocolo é 2026/001.234-5.");
  });

  it("keeps each agent's events in its own record", async () => {
    memory.message(delivery());
    memory.message(
      delivery({ id: "delivery-9", recipientBotId: "scout", text: "Só para o Scout." }),
    );

    expect((await recorded("chief")).map((event) => event.text)).toEqual([
      "Qual era o protocolo da licitação?",
    ]);
    const scout = await recorded("scout");
    expect(scout.map((event) => event.text)).toEqual(["Só para o Scout."]);
    expect(scout[0].provider).toBe("claude");
  });

  it("records nothing for an agent that does not exist", async () => {
    const flaky = flakyStore();
    memory = memoryOver(flaky);
    memory.message(delivery({ recipientBotId: "ghost" }));
    memory.answer("ghost", "turn-1", answer());
    memory.sessionStarted("ghost", "thread-1");
    await memory.settled();

    expect(flaky.opened).toBe(0);
    expect(await exists(dirname(registroPath(root, "ghost")))).toBe(false);
    expect(warned).toEqual([]);
  });
});

describe("AgentMemory times", () => {
  it("never records a time before the last one, and keeps what the clock said", async () => {
    memory = memoryOver(store, { now: () => clock });
    memory.answer("chief", "turn-1", answer({ id: "item-1" }));
    // The clock is set back an hour.
    clock = NOON - 60 * MINUTE;
    memory.message(delivery({ id: "delivery-2" }));
    memory.answer("chief", "turn-2", answer({ id: "item-2" }));
    // Another agent's record has its own times.
    memory.answer("scout", "turn-9", answer({ id: "item-9" }));
    await memory.settled();
    clock = NOON + MINUTE;
    memory.answer("chief", "turn-3", answer({ id: "item-3" }));

    const behind = NOON - 60 * MINUTE;
    expect((await recorded("chief")).map(({ key, at, meta }) => [key, at, meta.sentAt])).toEqual([
      ["msg:item-1", NOON, undefined],
      ["msg:delivery-2", NOON, behind],
      ["msg:item-2", NOON, behind],
      ["msg:item-3", NOON + MINUTE, undefined],
    ]);
    expect((await recorded("scout")).map(({ at }) => at)).toEqual([behind]);
  });

  it("keeps when a message was sent when the clock was behind the record", async () => {
    memory = memoryOver(store, { now: () => clock });
    memory.answer("chief", "turn-1", answer({ id: "item-1" }));
    clock = NOON - 5 * MINUTE;
    const sentAt = NOON - 60 * MINUTE;
    // It waited in the queue: what upkeep may read goes by this time.
    memory.message(delivery({ id: "queued", createdAt: new Date(sentAt).toISOString() }));
    expect((await recorded("chief")).at(-1)).toMatchObject({
      key: "msg:queued",
      at: NOON,
      meta: { sentAt },
    });
  });

  it("lets the clock win over a time recorded more than a day ahead of it", async () => {
    memory = memoryOver(store, { now: () => clock });
    const DAY = 24 * 60 * MINUTE;
    // A clock years ahead, set right after one message.
    clock = NOON + 900 * DAY;
    memory.answer("chief", "turn-1", answer({ id: "future" }));
    await memory.settled();
    clock = NOON;
    memory.answer("chief", "turn-2", answer({ id: "right" }));
    // From here on times hold as always.
    await memory.settled();
    clock = NOON - 5 * MINUTE;
    memory.answer("chief", "turn-3", answer({ id: "behind" }));
    const expected = [
      ["msg:right", NOON, undefined],
      ["msg:behind", NOON, NOON - 5 * MINUTE],
      ["msg:future", NOON + 900 * DAY, undefined],
    ];
    const times = async () =>
      (await recorded("chief")).map(({ key, at, meta }) => [key, at, meta.sentAt]);
    expect(await times()).toEqual(expected);

    // The same after a restart, and for what a sweep adds.
    await memory.close();
    memory = memoryOver(store, { now: () => clock });
    memory.answer("chief", "turn-4", answer({ id: "restarted" }));
    const future = { ...oldEvent("future", 0), kind: "answer" as const, turnId: "turn-1" };
    memory.sweep("chief", () =>
      [future, oldEvent("swept", NOON - MINUTE)].map((event) => ({
        event,
        original: event.at,
        places: true,
        turns: [],
        fromSession: null,
      })),
    );
    expect(await times()).toEqual([
      ["msg:swept", NOON - MINUTE, undefined],
      ...expected.slice(0, 2),
      ["msg:restarted", NOON, NOON - 5 * MINUTE],
      expected[2],
    ]);
  });

  it("holds times forward up to a day ahead, no further", async () => {
    memory = memoryOver(store, { now: () => clock });
    const DAY = 24 * 60 * MINUTE;
    clock = NOON + DAY;
    memory.answer("chief", "turn-1", answer({ id: "a" }));
    memory.answer("scout", "turn-1", answer({ id: "a" }));
    await memory.settled();
    clock = NOON;
    memory.answer("chief", "turn-2", answer({ id: "b" }));
    clock = NOON - 1;
    memory.answer("scout", "turn-2", answer({ id: "b" }));
    const times = async (botId: string) =>
      Object.fromEntries((await recorded(botId)).map(({ key, at }) => [key, at]));
    expect(await times("chief")).toEqual({ "msg:a": NOON + DAY, "msg:b": NOON + DAY });
    expect(await times("scout")).toEqual({ "msg:a": NOON + DAY, "msg:b": NOON - 1 });
  });

  it("knows the last time of a record that was closed, traces included, and of its import", async () => {
    memory = memoryOver(store, { now: () => clock });
    await memory.lookup("chief", lookupCall("search", { query: "x" }));
    await memory.close();
    clock = NOON - MINUTE;
    memory.answer("chief", "turn-2", answer({ id: "item-2" }));
    expect((await recorded("chief")).at(-1)).toMatchObject({ key: "msg:item-2", at: NOON });

    memory = memoryOver(store, { now: () => clock, history: () => [oldEvent("old", NOON)] });
    memory.answer("scout", "turn-1", answer({ id: "item-3" }));
    expect((await recorded("scout")).map(({ key, at }) => [key, at])).toEqual([
      ["msg:old", NOON],
      ["msg:item-3", NOON],
    ]);
  });
});

/** A message of the import. */
function oldEvent(id: string, at: number): MemoryEventInput {
  return {
    key: `msg:${id}`,
    at,
    kind: "message",
    actor: "person",
    visibility: "search",
    origin: "import",
    provider: "codex",
    text: `Texto ${id}`,
  };
}

describe("AgentMemory import and sweep", () => {
  const keys = async (botId = "chief") => (await recorded(botId)).map(({ key }) => key);

  it("imports once, before the first live event, and marks it done last", async () => {
    let reads = 0;
    const history = () => {
      reads += 1;
      return [oldEvent("a", NOON - 2 * MINUTE), oldEvent("b", NOON - MINUTE)];
    };
    memory = memoryOver(store, { history });
    memory.message(delivery());
    memory.answer("chief", "turn-1", answer());
    const events = await recorded("chief");
    expect(events.map(({ id, key }) => [id, key])).toEqual([
      [1, "msg:a"],
      [2, "msg:b"],
      [3, "msg:delivery-1"],
      [4, "msg:item-1"],
    ]);
    await memory.importHistory("chief");
    await memory.close();
    memory.answer("chief", "turn-2", answer({ id: "item-2" }));
    await memory.importHistory("chief");
    expect(await keys()).toHaveLength(5);
    expect(reads).toBe(1);
  });

  it("lets the live event stand when the stores already hold it as the import starts", async () => {
    memory = memoryOver(store, { history: () => [oldEvent("delivery-1", NOON - MINUTE)] });
    memory.message(delivery());
    expect(await recorded("chief")).toMatchObject([
      { key: "msg:delivery-1", origin: "live", at: NOON + MINUTE },
    ]);
  });

  it("goes on capturing after an import that failed, warns once and retries at the next opening", async () => {
    let broken = true;
    memory = memoryOver(store, {
      history: () => {
        if (broken) throw new Error("PRIVATE detail");
        return [oldEvent("a", NOON - MINUTE)];
      },
    });
    memory.message(delivery());
    memory.answer("chief", "turn-1", answer());
    expect(await keys()).toEqual(["msg:delivery-1", "msg:item-1"]);
    expect(warned).toEqual(["chief"]);
    expect(vi.mocked(console.warn).mock.calls).toEqual([["Memory record unavailable (unknown)."]]);

    broken = false;
    await memory.close();
    await memory.importHistory("chief");
    expect(await keys()).toEqual(["msg:a", "msg:delivery-1", "msg:item-1"]);
    expect(warned).toEqual(["chief"]);
  });

  it("writes nothing for an agent that is gone, nor for one forgotten during its import", async () => {
    await memory.importHistory("ghost");
    memory.sweep("ghost", () => {
      throw new Error("Not asked for.");
    });
    expect(await exists(dirname(registroPath(root, "ghost")))).toBe(false);

    const events = Array.from({ length: 1_200 }, (_, index) => oldEvent(`n${index}`, NOON + index));
    let forgotten: Promise<boolean> | null = null;
    memory = memoryOver(
      {
        registro: async (botId) => {
          const registro = await store.registro(botId);
          return {
            ...withAppend(registro, (event) => registro.append(event)),
            appendMany: (batch) => {
              forgotten ??= memory.forget("chief");
              return registro.appendMany(batch);
            },
          };
        },
        delete: (botId) => store.delete(botId),
        close: () => store.close(),
      },
      { history: () => events },
    );
    await memory.importHistory("chief");
    expect(await forgotten).toBe(true);
    expect(await exists(dirname(registroPath(root, "chief")))).toBe(false);
    expect(warned).toEqual([]);
  });

  it("sweeps after the import and what was captured, once per run unless told otherwise", async () => {
    const found = (id: string) => () => [
      { event: oldEvent(id, NOON), original: NOON, places: true, turns: [], fromSession: null },
    ];
    memory = memoryOver(store, { history: () => [oldEvent("a", NOON - MINUTE)] });
    memory.message(delivery());
    memory.sweep("chief", found("b"));
    memory.sweep("chief", found("c"));
    memory.answer("chief", "turn-1", answer());
    memory.sweep("chief", found("d"), { always: true });
    const written = (await recorded("chief")).sort((left, right) => left.id - right.id);
    expect(written.map(({ key }) => key)).toEqual([
      "msg:a",
      "msg:delivery-1",
      "msg:item-1",
      "msg:b",
      "msg:d",
    ]);
    await memory.close();
    memory.sweep("chief", found("c"));
    expect(await keys()).toContain("msg:c");
  });

  it("makes no record for a conversation that shows nothing", async () => {
    memory.sweep("chief", () => []);
    expect(await recorded("chief")).toEqual([]);
    expect(await exists(registroPath(root, "chief"))).toBe(false);
  });

  it("sweeps again after a failure, its own included", async () => {
    const flaky = flakyStore();
    memory = memoryOver(flaky);
    const found = () => [
      { event: oldEvent("b", NOON), original: NOON, places: true, turns: [], fromSession: null },
    ];
    flaky.failing = true;
    memory.sweep("chief", found);
    await memory.settled();
    expect(warned).toEqual(["chief"]);
    flaky.failing = false;
    memory.sweep("chief", found);
    expect(await keys()).toEqual(["msg:b"]);
    expect(warned).toEqual(["chief"]);
  });
});

describe("AgentMemory recovery of old tool results", () => {
  const LONG_AGO = NOON - 30 * 24 * 60 * MINUTE;
  const session = { provider: "codex", threadId: "thread-1" };
  const MARK = "tools_recovered:codex:thread-1";

  /** A stored session of so many turns, one tool call with its result in each. */
  const stored =
    (turns: number, output = (turn: number) => `Resultado ${turn}`) =>
    async (): Promise<StoredToolsReading> => ({
      state: "read",
      turns: Array.from({ length: turns }, (_, turn) => ({
        turnId: `old-${turn}`,
        at: LONG_AGO + turn * 1_000,
        running: false,
        tools: [
          { item: nativeToolCall(`c${turn}`, "shell", `cat ${turn}`), at: LONG_AGO + turn * 1_000 },
          {
            item: nativeToolResult(`c${turn}`, "shell", output(turn), false),
            at: LONG_AGO + turn * 1_000 + 1,
          },
        ],
      })),
    });
  const unread = async (): Promise<StoredToolsReading> => {
    throw new Error("Not to be read.");
  };

  /** The store, telling of each batch it is given before it writes it. */
  function batchesTold(told: (events: readonly MemoryEventInput[]) => unknown): AgentMemoryStore {
    const known = new WeakMap<Registro, AgentMemoryRegistro>();
    return {
      registro: async (botId) => {
        const registro = await store.registro(botId);
        const other =
          known.get(registro) ??
          new Proxy(registro, {
            get: (target, name) => {
              if (name === "appendMany") {
                return async (events: readonly MemoryEventInput[]) => {
                  await told(events);
                  return target.appendMany(events);
                };
              }
              const value = Reflect.get(target, name, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        known.set(registro, other);
        return other;
      },
      delete: (botId, request) => store.delete(botId, request),
      close: () => store.close(),
    };
  }

  const markOf = async (botId = "chief") => {
    const value = await (await store.registro(botId)).getMeta(MARK);
    return value === null ? null : JSON.parse(value);
  };
  const recoveredKeys = async () =>
    (await recorded("chief")).filter(({ origin }) => origin === "recovered").map(({ key }) => key);

  it("writes in small steps, which give way to what is captured and to a lookup", async () => {
    const sizes: number[] = [];
    let found: Promise<string> | null = null;
    memory = memoryOver(
      batchesTold((events) => {
        sizes.push(events.length);
        if (sizes.length !== 1) return;
        memory.message(delivery());
        found = memory.lookup("chief", lookupCall("search", { query: "Resultado" })).then(textOf);
        void found.then(() => sizes.push(0));
      }),
    );
    expect(await memory.recoverTools("chief", session, stored(250))).toEqual({
      state: "done",
      calls: 250,
      results: 250,
    });
    expect(sizes.filter(Boolean)).toEqual(Array(5).fill(TOOLS_RECOVERY_BATCH));
    // Answered before the last step, with what was there by then.
    expect(sizes.at(-1)).not.toBe(0);
    expect(await found).toContain("Resultado");
    // The record numbers its entries as they are written: the message came right after that step.
    const message = (await recorded("chief")).find(({ key }) => key === "msg:delivery-1");
    expect(message?.id).toBe(TOOLS_RECOVERY_BATCH + 1);
    expect(await markOf()).toEqual({
      v: 1,
      state: "done",
      tries: 1,
      calls: 250,
      results: 250,
      at: expect.any(Number),
    });
    expect(warned).toEqual([]);
  });

  it("lets the rest of the app run between two steps", async () => {
    let others = 0;
    const seen: number[] = [];
    memory = memoryOver(
      batchesTold(() => {
        seen.push(others);
        // Anything else that waits its turn, such as an answer to the window.
        setImmediate(() => {
          others += 1;
        });
      }),
    );
    await memory.recoverTools("chief", session, stored(250));
    expect(seen).toEqual([0, 1, 2, 3, 4]);
  });

  it("puts long results in steps of their own", async () => {
    const sizes: number[] = [];
    memory = memoryOver(batchesTold((events) => sizes.push(events.length)));
    const long = "x".repeat(TOOLS_RECOVERY_BATCH_CHARS * 0.6);
    await memory.recoverTools(
      "chief",
      session,
      stored(4, (turn) => (turn === 3 ? long + long : long)),
    );
    // One that is alone more than a step is written whole, by itself.
    expect(sizes).toEqual([3, 2, 2, 1]);
    expect(await recoveredKeys()).toHaveLength(8);
  });

  it("goes on after it was cut off between two steps, and adds nothing twice", async () => {
    let batches = 0;
    let closed: Promise<void> | null = null;
    memory = memoryOver(
      batchesTold(() => {
        batches += 1;
        if (batches === 2) closed = memory.close();
      }),
    );
    expect(await memory.recoverTools("chief", session, stored(250))).toMatchObject({
      state: "later",
    });
    await closed;
    expect(batches).toBe(2);
    expect(await recoveredKeys()).toHaveLength(2 * TOOLS_RECOVERY_BATCH);
    expect(await markOf()).toBeNull();
    expect(console.warn).not.toHaveBeenCalled();

    expect(await memory.recoverTools("chief", session, stored(250))).toEqual({
      state: "done",
      calls: 150,
      results: 150,
    });
    const keys = await recoveredKeys();
    expect(keys).toHaveLength(500);
    expect(new Set(keys).size).toBe(500);
    // It is over: nothing asks for the session again.
    expect(await memory.recoverTools("chief", session, unread)).toMatchObject({ state: "done" });
  });

  it("writes nothing more for an agent deleted halfway, nor for the one that takes its id", async () => {
    let removed: Promise<boolean> | null = null;
    let batches = 0;
    memory = memoryOver(
      batchesTold(() => {
        batches += 1;
        removed ??= memory.forget("chief");
      }),
    );
    expect(await memory.recoverTools("chief", session, stored(250))).toMatchObject({
      state: "later",
    });
    expect(await removed).toBe(true);
    await memory.settled();
    expect(batches).toBe(1);
    expect(await recorded("chief")).toEqual([]);
    expect(console.warn).not.toHaveBeenCalled();
    expect(await memory.recoverTools("ghost", session, unread)).toMatchObject({ state: "later" });
    expect(await exists(dirname(registroPath(root, "ghost")))).toBe(false);
  });

  it("recovers also when a live entry has the time of a clock that was far behind", async () => {
    let time = NOON;
    const said: MemoryEventInput = {
      key: "msg:old",
      at: LONG_AGO + MINUTE,
      kind: "message",
      actor: "person",
      visibility: "search",
      origin: "import",
      turnId: "old-0",
      text: "Rode",
    };
    memory = memoryOver(store, { now: () => time, systemClock: true, history: () => [said] });
    memory.message(delivery());
    await memory.settled();
    time = Date.UTC(2020, 0, 1);
    memory.message(delivery({ id: "delivery-2", messageId: "message-2" }));
    await memory.settled();
    time = NOON + MINUTE;
    expect(await memory.recoverTools("chief", session, stored(2))).toEqual({
      state: "done",
      calls: 2,
      results: 2,
    });
  });

  it("does not count as something that happened to the agent now", async () => {
    let time = NOON;
    memory = memoryOver(store, { now: () => time });
    memory.message(delivery());
    await memory.settled();
    time += 10 * MINUTE;
    expect(memory.quietFor("chief", 10 * MINUTE)).toBe(true);
    // Its time is not known: the best that can be said is now.
    await memory.recoverTools("chief", session, async () => ({
      state: "read",
      turns: [
        {
          turnId: "old",
          at: time + 5 * MINUTE,
          running: false,
          tools: [{ item: nativeToolCall("c", "shell", "ls"), at: null }],
        },
      ],
    }));
    expect(await recoveredKeys()).toHaveLength(1);
    expect(memory.quietFor("chief", 10 * MINUTE)).toBe(true);
    // Nor does it move the time of what is captured next.
    time -= MINUTE;
    memory.answer("chief", "turn-1", answer());
    expect((await recorded("chief")).find(({ key }) => key === "msg:item-1")?.at).toBe(time);
  });

  it.each(["gone", "failed"] as const)(
    "tries a session that is %s three times in all",
    async (state) => {
      let reads = 0;
      const read = async (): Promise<StoredToolsReading> => {
        reads += 1;
        if (state === "failed") throw new Error("PRIVATE detail of thread-1");
        return { state: "gone" };
      };
      const seen: unknown[] = [];
      for (let time = 0; time < 5; time += 1) {
        seen.push(await memory.recoverTools("chief", session, read));
      }
      expect(seen).toEqual(Array(5).fill({ state, calls: 0, results: 0 }));
      expect(reads).toBe(3);
      expect(await markOf()).toMatchObject({ state, tries: 3 });
      expect(vi.mocked(console.warn).mock.calls).toEqual(
        Array(state === "failed" ? 3 : 0).fill([
          "Old tool results could not be recovered (provider_unanswered).",
        ]),
      );
      expect(warned).toEqual([]);
    },
  );

  it("does not count a reading that was not answered in time as a try", async () => {
    const late = async (): Promise<StoredToolsReading> => {
      throw new StoredToolsTimeoutError();
    };
    const failing = async (): Promise<StoredToolsReading> => {
      throw new Error("No.");
    };
    const gone = async (): Promise<StoredToolsReading> => ({ state: "gone" });
    const failed = { state: "failed", calls: 0, results: 0 };
    const lines = () => vi.mocked(console.warn).mock.calls.splice(0).flat();
    const TIMEOUT = "Old tool results could not be recovered (provider_timeout).";
    const UNANSWERED = "Old tool results could not be recovered (provider_unanswered).";

    for (let time = 0; time < 4; time += 1) {
      expect(await memory.recoverTools("chief", session, late)).toEqual(failed);
    }
    expect(await markOf()).toBeNull();
    expect(lines()).toEqual(Array(4).fill(TIMEOUT));

    // Nor does it touch what an earlier try left.
    for (const [read, state, tries, logged] of [
      [gone, "gone", 1, []],
      [failing, "failed", 2, [UNANSWERED]],
    ] as const) {
      expect(await memory.recoverTools("chief", session, read)).toMatchObject({ state });
      expect(lines()).toEqual(logged);
      const mark = await markOf();
      expect(mark).toMatchObject({ state, tries });
      expect(await memory.recoverTools("chief", session, late)).toEqual(failed);
      expect(await markOf()).toEqual(mark);
      expect(lines()).toEqual([TIMEOUT]);
    }
    expect(warned).toEqual([]);
    expect(await memory.recoverTools("chief", session, stored(1))).toMatchObject({ state: "done" });
  });

  it("writes no mark while the session cannot be read yet", async () => {
    for (let time = 0; time < 4; time += 1) {
      const recovery = memory.recoverTools("chief", session, async () => ({ state: "later" }));
      expect(await recovery).toEqual({ state: "later", calls: 0, results: 0 });
    }
    expect(await markOf()).toBeNull();
    expect(await memory.recoverTools("chief", session, stored(1))).toMatchObject({ state: "done" });
  });

  it("tries again after a step was refused, and counts what both tries wrote", async () => {
    let batches = 0;
    memory = memoryOver(
      batchesTold(() => {
        batches += 1;
        if (batches === 2) throw new MemoryUnavailableError("io");
      }),
    );
    expect(await memory.recoverTools("chief", session, stored(100))).toEqual({
      state: "failed",
      calls: 50,
      results: 50,
    });
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ["Old tool results could not be recovered (io)."],
    ]);
    // The person is not told: nothing of what she says is lost.
    expect(warned).toEqual([]);
    expect(await memory.recoverTools("chief", session, stored(100))).toEqual({
      state: "done",
      calls: 100,
      results: 100,
    });
    expect(await markOf()).toMatchObject({ state: "done", tries: 2 });
    expect(await recoveredKeys()).toHaveLength(200);
  });

  it("says nothing but one log line when the record cannot be opened", async () => {
    const flaky = flakyStore();
    flaky.failing = true;
    memory = memoryOver(flaky);
    expect(await memory.recoverTools("chief", session, stored(1))).toMatchObject({
      state: "failed",
    });
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ["Old tool results could not be recovered (cannot_open)."],
    ]);
    expect(warned).toEqual([]);
    // Once a write failed too, that is what the log says, and the person: nothing is added to it.
    memory.message(delivery());
    await memory.settled();
    expect(await memory.recoverTools("chief", session, stored(1))).toMatchObject({
      state: "failed",
    });
    expect(vi.mocked(console.warn).mock.calls.slice(1)).toEqual([
      ["Memory record unavailable (cannot_open)."],
    ]);
    expect(warned).toEqual(["chief"]);
    flaky.failing = false;
    expect(await memory.recoverTools("chief", session, stored(1))).toMatchObject({ state: "done" });
    expect(await markOf()).toMatchObject({ tries: 1 });
  });

  it("recovers into a record whose import was over long ago", async () => {
    memory = memoryOver(store, { history: () => [oldEvent("a", LONG_AGO)] });
    await memory.importHistory("chief");
    await memory.close();
    expect(await memory.recoverTools("chief", session, stored(1))).toMatchObject({ state: "done" });
    expect((await recorded("chief")).map(({ origin }) => origin)).toEqual([
      "import",
      "recovered",
      "recovered",
    ]);
  });

  it("does not read a session that began, or replaced a lost one, under live capture", async () => {
    memory.sessionStarted("chief", "thread-1");
    memory.sessionReplaced("chief", "thread-2", "thread-1");
    memory.sessionResumed("chief", "thread-3");
    for (const threadId of ["thread-1", "thread-2"]) {
      expect(await memory.recoverTools("chief", { ...session, threadId }, unread)).toEqual({
        state: "known",
        calls: 0,
        results: 0,
      });
    }
    // One that was only taken up again is older than that.
    expect(
      await memory.recoverTools("chief", { ...session, threadId: "thread-3" }, stored(1)),
    ).toMatchObject({ state: "done", calls: 1, results: 1 });
  });

  it("leaves out what is later than the first live entry only by the system's clock", async () => {
    for (const [botId, systemClock] of [
      ["chief", true],
      ["scout", false],
    ] as const) {
      memory = memoryOver(store, { now: () => LONG_AGO + 500, systemClock });
      memory.message(delivery({ recipientBotId: botId }));
      const { calls } = await memory.recoverTools(botId, session, stored(3));
      expect(calls).toBe(systemClock ? 1 : 3);
      await memory.close();
    }
  });

  it("marks a restart with the last time of what lived, not of what was recovered after it", async () => {
    let time = NOON;
    memory = memoryOver(store, { now: () => time });
    memory.runStarted("run-1");
    memory.message(delivery());
    time += MINUTE;
    memory.answer("chief", "turn-1", answer());
    await memory.settled();
    await memory.recoverTools("chief", session, stored(150));
    await memory.close();

    time += 60 * MINUTE;
    memory = memoryOver(store, { now: () => time });
    memory.runStarted("run-2");
    memory.turnComing("chief");
    const marker = (await recorded("chief")).find(({ meta }) => meta.marker === "app_restarted");
    expect(marker?.meta.lastAt).toBe(NOON + MINUTE);
  });
});

describe("AgentMemory and the turn", () => {
  it("returns before anything is opened or written, and writes in call order", async () => {
    const flaky = flakyStore();
    memory = memoryOver(flaky);
    memory.message(delivery());
    memory.answer("chief", "turn-1", answer());
    memory.toolCalled("chief", call());

    expect(flaky.opened).toBe(0);
    expect((await recorded("chief")).map((event) => event.key)).toEqual([
      "msg:delivery-1",
      "msg:item-1",
      "tc:turn-1:call-1",
    ]);
  });

  it("gives the status of a cut-off turn to the answer its provider completed with the turn", async () => {
    // Claude, Copilot and ACP complete their one answer and end the turn in the same step.
    memory.answer("scout", "turn-1", answer({ id: "turn-1:assistant", text: "Pela met" }));
    memory.answer("scout", "turn-2", answer({ id: "turn-2:assistant", text: "Outro turno." }));
    memory.turnEnded("scout", "turn-1", "interrupted");
    memory.answer("scout", "turn-3", answer({ id: "turn-3:assistant", text: "Erro no mei" }));
    memory.turnEnded("scout", "turn-3", "failed");
    memory.answer("scout", "turn-4", answer({ id: "turn-4:assistant", text: "Completa." }));
    memory.turnEnded("scout", "turn-4", "completed");

    const events = await recorded("scout");
    expect(events.map((event) => [event.key, event.text, event.meta])).toEqual([
      ["msg:turn-1:assistant", "Pela met", { status: "interrupted" }],
      ["msg:turn-2:assistant", "Outro turno.", {}],
      ["msg:turn-3:assistant", "Erro no mei", { status: "failed" }],
      ["msg:turn-4:assistant", "Completa.", {}],
    ]);
  });

  it("leaves a Codex answer as completed when its turn is interrupted later", async () => {
    // Codex completes each answer by itself: a completed one is whole, whatever the turn does.
    memory.answer("chief", "turn-1", answer({ itemType: "commentary", text: "Vou conferir." }));
    memory.turnEnded("chief", "turn-1", "interrupted");

    const events = await recorded("chief");
    expect(events.map((event) => [event.text, event.meta])).toEqual([
      ["Vou conferir.", { phase: "commentary" }],
    ]);
  });

  it("marks how a Codex turn ended when it did not complete, once and with its turn", async () => {
    // Only for the memories of jobs.
    memory = memoryOver(store, { notebook: true, processes: true });
    for (const [turn, status] of [
      ["turn-1", "failed"],
      ["turn-2", "interrupted"],
      ["turn-3", "completed"],
    ] as const) {
      const id = `delivery-${turn}`;
      memory.message(delivery({ id }));
      memory.answer("chief", turn, answer({ id: `${turn}:a`, text: "Agora vou salvar." }));
      memory.turnEnded("chief", turn, status);
      memory.turnEnded("chief", turn, status);
      memory.headSettled("chief", id, turn, status);
    }
    const marks = (await recorded("chief")).filter(({ kind }) => kind === "marker");
    expect(
      marks.map(({ key, turnId, text, meta, visibility, actor }) => ({
        key,
        turnId,
        text,
        meta,
        visibility,
        actor,
      })),
    ).toEqual([
      {
        key: "mk:turn_unfinished:turn-1",
        turnId: "turn-1",
        text: "The turn failed before it finished.",
        meta: { marker: "turn_unfinished", status: "failed" },
        visibility: "timeline",
        actor: "bastion",
      },
      {
        key: "mk:turn_unfinished:turn-2",
        turnId: "turn-2",
        text: "The turn was interrupted before it finished.",
        meta: { marker: "turn_unfinished", status: "interrupted" },
        visibility: "timeline",
        actor: "bastion",
      },
    ]);
  });

  it("leaves the record as it was without the memories of jobs, when a Codex turn does not complete", async () => {
    for (const options of [
      { notebook: true, processes: false },
      { notebook: false, processes: true },
    ]) {
      memory = memoryOver(store, options);
      for (const status of ["failed", "interrupted"]) {
        const [id, turn] = [`d-${status}`, `turn-${status}`];
        memory.message(delivery({ id, text: "Monte o relatório" }));
        memory.answer("chief", turn, answer({ id: `${turn}:a`, text: "Agora vou salvar." }));
        memory.turnEnded("chief", turn, status);
        memory.headSettled("chief", id, turn, status);
      }
      // The same ids both times: the record keeps each entry once.
      const kinds = (await recorded("chief")).map(({ kind }) => kind);
      // The lookup below is recorded too.
      expect(kinds.filter((kind) => !kind.startsWith("tool"))).toEqual([
        "message",
        "answer",
        "message",
        "answer",
      ]);
      const day = { from: "2026-01-01", to: "2030-01-01" };
      const seen = await memory.lookup(
        "chief",
        call({ namespace: "bastion_memory", tool: "timeline", arguments: day }),
      );
      expect(JSON.stringify(seen)).toContain("Agora vou salvar.");
      expect(JSON.stringify(seen)).not.toContain("before it finished");
    }
  });

  it("marks no turn of a provider whose answer tells, and none that no message began", async () => {
    memory.message(delivery({ recipientBotId: "scout" }));
    memory.turnEnded("scout", "turn-1", "failed");
    // On Codex a compaction is a turn of its own, after the turn of the message is over.
    memory.message(delivery());
    memory.turnEnded("chief", "turn-1", "completed");
    memory.headSettled("chief", "delivery-1", "turn-1", "completed");
    memory.turnEnded("chief", "compaction-1", "failed");
    for (const botId of ["scout", "chief"]) {
      expect((await recorded(botId)).map(({ kind }) => kind)).toEqual(["message"]);
    }
  });

  it("does not touch an answer that is already written when the turn ends", async () => {
    memory.answer("scout", "turn-1", answer({ id: "turn-1:assistant", text: "Já gravada." }));
    await memory.settled();
    memory.turnEnded("scout", "turn-1", "interrupted");

    expect((await recorded("scout")).map((event) => event.meta)).toEqual([{}]);
  });

  it("never throws, whatever it is given", async () => {
    const broken = new AgentMemory(
      {
        registro: () => {
          throw new Error("private path /secret/file");
        },
        delete: () => {
          throw new Error("private path /secret/file");
        },
        close: () => {
          throw new Error("private path /secret/file");
        },
      },
      {
        providerOf: (botId) => {
          if (botId === "throws") throw new Error("lookup failed");
          return "codex";
        },
        onUnavailable: () => {
          throw new Error("listener failed");
        },
      },
    );
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(() => {
      broken.message(delivery());
      broken.message(delivery({ recipientBotId: "throws" }));
      broken.message(null as unknown as QueueDelivery);
      broken.answer("chief", "turn-1", null as unknown as ConversationMessage);
      broken.turnEnded("chief", "turn-1", "interrupted");
      broken.toolCalled("chief", call({ arguments: circular }));
      broken.toolCalled("chief", null as unknown as DynamicToolCallParams);
      broken.toolAnswered("chief", call(), null as never);
      broken.toolFailed("chief", call(), undefined);
      broken.promptAsked("chief", null as never);
      broken.promptAnswered(
        "chief",
        { requestId: 1, turnId: "t", questions: [question()] },
        null as never,
      );
      broken.sessionStarted("chief", "thread-1");
      broken.sessionResumed("chief", "thread-1");
      broken.sessionReplaced("chief", "thread-2", "thread-1");
      broken.compacted("chief", null as never);
      broken.providerSwitched("chief", null as never);
    }).not.toThrow();
    await expect(broken.settled()).resolves.toBeUndefined();
    await expect(broken.forget("chief")).resolves.toBe(false);
    await expect(broken.close()).resolves.toBeUndefined();
  });
});

describe("AgentMemory when the record cannot be written", () => {
  it("warns once per failure episode and again only after a success", async () => {
    const flaky = flakyStore();
    memory = memoryOver(flaky);

    flaky.failing = true;
    memory.message(delivery({ id: "lost-1" }));
    memory.answer("chief", "turn-1", answer({ id: "lost-2" }));
    await memory.settled();
    memory.toolCalled("chief", call({ callId: "lost-3" }));
    await memory.settled();
    expect(warned).toEqual(["chief"]);

    flaky.failing = false;
    memory.message(delivery({ id: "kept-1" }));
    await memory.settled();
    expect(warned).toEqual(["chief"]);

    flaky.failing = true;
    memory.message(delivery({ id: "lost-4" }));
    memory.message(delivery({ id: "lost-5" }));
    await memory.settled();
    expect(warned).toEqual(["chief", "chief"]);

    flaky.failing = false;
    memory.message(delivery({ id: "kept-2" }));
    // What a failure lost is never written later: nothing arrives out of order.
    expect((await recorded("chief")).map((event) => event.key)).toEqual([
      "msg:kept-1",
      "msg:kept-2",
    ]);
    expect(warned).toEqual(["chief", "chief"]);
  });

  it("keeps one agent's failure to itself", async () => {
    const failingFor = new Set(["chief"]);
    memory = memoryOver({
      registro: (botId) =>
        failingFor.has(botId)
          ? Promise.reject(new MemoryUnavailableError("corrupt"))
          : store.registro(botId),
      delete: (botId) => store.delete(botId),
      close: () => store.close(),
    });
    memory.message(delivery());
    memory.message(delivery({ id: "delivery-9", recipientBotId: "scout" }));
    memory.message(delivery({ id: "delivery-10" }));

    expect((await recorded("scout")).map((event) => event.key)).toEqual(["msg:delivery-9"]);
    expect(warned).toEqual(["chief"]);
  });

  it("warns when a write fails after the record opened", async () => {
    let writes = 0;
    memory = memoryOver({
      registro: async (botId) => {
        const registro = await store.registro(botId);
        return withAppend(registro, (event: MemoryEventInput): Promise<MemoryAppendResult> => {
          writes += 1;
          return writes === 2
            ? Promise.reject(new MemoryUnavailableError("io"))
            : registro.append(event);
        });
      },
      delete: (botId) => store.delete(botId),
      close: () => store.close(),
    });
    memory.message(delivery({ id: "one" }));
    memory.message(delivery({ id: "two" }));
    memory.message(delivery({ id: "three" }));

    expect((await recorded("chief")).map((event) => event.key)).toEqual(["msg:one", "msg:three"]);
    expect(warned).toEqual(["chief"]);
  });

  it("writes again, without a warning, when the store closed the record under a write", async () => {
    let closedOnce = false;
    memory = memoryOver({
      registro: async (botId) => {
        const registro = await store.registro(botId);
        return withAppend(registro, (event: MemoryEventInput): Promise<MemoryAppendResult> => {
          if (closedOnce) return registro.append(event);
          closedOnce = true;
          return Promise.reject(new MemoryUnavailableError("closed"));
        });
      },
      delete: (botId) => store.delete(botId),
      close: () => store.close(),
    });
    memory.message(delivery());

    expect((await recorded("chief")).map((event) => event.key)).toEqual(["msg:delivery-1"]);
    expect(warned).toEqual([]);
  });

  it("warns for a real unwritable record and records again once it can", async () => {
    // A regular file where the agent's folder should be: the record cannot be opened.
    const folder = dirname(registroPath(root, "chief"));
    await store.registro("scout");
    await writeFile(folder, "not a folder");

    memory.message(delivery({ id: "lost-1", text: "segredo que não pode vazar" }));
    memory.message(delivery({ id: "lost-2" }));
    await memory.settled();
    expect(warned).toEqual(["chief"]);
    expect(MEMORY_UNAVAILABLE_CODE).toBe("memory_unavailable");
    expect(MEMORY_UNAVAILABLE_TEXT).toBe(
      "Bastion could not record this conversation in memory. The conversation continues; what is said now may not be searchable later.",
    );
    // The log line holds a code: no path, no agent, nothing that was said.
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ["Memory record unavailable (cannot_open)."],
    ]);

    await rm(folder);
    memory.message(delivery({ id: "kept-1" }));
    expect((await recorded("chief")).map((event) => event.key)).toEqual(["msg:kept-1"]);
    expect(warned).toEqual(["chief"]);
  });
});

describe("AgentMemory deletion and shutdown", () => {
  it("forgets an agent: its record, its folder and what was not written yet", async () => {
    memory.message(delivery());
    await memory.settled();
    const folder = dirname(registroPath(root, "chief"));
    expect(await exists(folder)).toBe(true);

    memory.message(delivery({ id: "delivery-2" }));
    memory.answer("chief", "turn-1", answer());
    await expect(memory.forget("chief")).resolves.toBe(true);

    expect(await exists(folder)).toBe(false);
    await memory.settled();
    expect(await exists(folder)).toBe(false);
    expect(warned).toEqual([]);
  });

  it("starts an agent that reuses an id with an empty record", async () => {
    memory.message(delivery());
    memory.answer("chief", "turn-1", answer());
    await memory.settled();
    await expect(memory.forget("chief")).resolves.toBe(true);

    memory.message(delivery({ id: "delivery-new", text: "Primeira mensagem do novo agente." }));

    expect((await recorded("chief")).map((event) => [event.id, event.key])).toEqual([
      [1, "msg:delivery-new"],
    ]);
  });

  it("forgets an agent that never had a record without creating anything", async () => {
    await expect(memory.forget("scout")).resolves.toBe(true);

    expect(await exists(join(root, "memory"))).toBe(false);
    expect(await exists(join(root, "memory.json"))).toBe(false);
  });

  it("says so when a record cannot be removed", async () => {
    memory = memoryOver({
      registro: (botId) => store.registro(botId),
      delete: () => Promise.reject(new MemoryUnavailableError("io")),
      close: () => store.close(),
    });
    memory.message(delivery());
    await memory.settled();

    await expect(memory.forget("chief")).resolves.toBe(false);
    expect(vi.mocked(console.warn).mock.calls).toEqual([["Memory record not removed (io)."]]);
    expect(warned).toEqual([]);
  });

  /** A store whose records do not open until `release` is called. */
  function stuckStore(): AgentMemoryStore & { release: () => void } {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      release: () => release(),
      registro: async (botId) => {
        await gate;
        return store.registro(botId);
      },
      delete: (botId, request) => store.delete(botId, request),
      close: () => store.close(),
    };
  }

  /** Until what was just captured asked for its record. */
  const opening = () => new Promise((resolve) => setImmediate(resolve));

  it("does not wait long for a record that is stuck, to forget it or to close", async () => {
    const stuck = stuckStore();
    memory = memoryOver(stuck, { settleWaitMs: 50 });
    memory.message(delivery());
    memory.message(delivery({ id: "delivery-9", recipientBotId: "scout" }));
    await opening();
    const started = Date.now();
    await expect(memory.forget("chief")).resolves.toBe(false);
    await memory.close();
    expect(Date.now() - started).toBeLessThan(2_000);
    // The stop says how much it left, and nothing of what or of whom.
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ["Memory record not removed (timeout)."],
      ["Memory records not closed (timeout). Events not written: 2."],
    ]);

    // The agent was not deleted: what waited and what is said to it next is recorded, and nothing
    // removes it.
    memory.message(delivery({ id: "after" }));
    stuck.release();
    expect((await recorded("chief")).map(({ key }) => key)).toEqual([
      "msg:delivery-1",
      "msg:after",
    ]);
    expect((await recorded("scout")).map(({ key }) => key)).toEqual(["msg:delivery-9"]);
  });

  it("keeps and writes, in order, what waited for a record whose removal is refused", async () => {
    let refuse: () => void = () => undefined;
    const refused = new Promise<void>((_resolve, reject) => {
      refuse = () => reject(new MemoryUnavailableError("io"));
    });
    memory = memoryOver({
      registro: (botId) => store.registro(botId),
      delete: () => refused,
      close: () => store.close(),
    });
    memory.message(delivery({ id: "one" }));
    await memory.settled();
    memory.message(delivery({ id: "two" }));
    // The first is on its way when the removal begins, the second still waits.
    await opening();
    memory.message(delivery({ id: "three" }));
    memory.sweep("chief", () => [
      {
        event: {
          key: "msg:swept",
          at: NOON,
          kind: "message",
          actor: "person",
          visibility: "search",
          origin: "sweep",
          text: "Só na sessão.",
        },
        original: NOON,
        places: true,
        turns: [],
        fromSession: null,
      },
    ]);
    const forgetting = memory.forget("chief");
    memory.message(delivery({ id: "four" }));
    await opening();
    refuse();
    await expect(forgetting).resolves.toBe(false);
    memory.message(delivery({ id: "five" }));

    const events = (await recorded("chief")).sort((a, b) => a.id - b.id);
    expect(events.map(({ key }) => key).filter((key) => key !== "msg:swept")).toEqual([
      "msg:one",
      "msg:two",
      "msg:three",
      "msg:four",
      "msg:five",
    ]);
    expect(events.filter(({ key }) => key === "msg:swept")).toHaveLength(1);
    expect(warned).toEqual([]);
  });

  it("keeps the event that was being written when a removal began that is refused", async () => {
    const stuck = stuckStore();
    memory = memoryOver({
      ...stuck,
      delete: () => Promise.reject(new MemoryUnavailableError("io")),
    });
    memory.message(delivery({ id: "one" }));
    await opening();
    const forgetting = memory.forget("chief");
    stuck.release();
    await expect(forgetting).resolves.toBe(false);
    expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:one"]);
  });

  it("does not warn of a lookup that was waiting when its agent's record was removed", async () => {
    const stuck = stuckStore();
    memory = memoryOver(stuck, { lookupTimeoutMs: 20 });
    const looking = memory.lookup("chief", lookupCall("search", { query: "x" }));
    await opening();
    const forgetting = memory.forget("chief");
    expect((await looking).success).toBe(false);
    stuck.release();
    await expect(forgetting).resolves.toBe(true);
    expect(warned).toEqual([]);
  });

  it.each([
    ["nothing was captured before", false],
    ["something was captured before", true],
  ])(
    "keeps what is said during a second removal while the first still works: %s",
    async (_case, before) => {
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      let lost = 0;
      // The moment that lost a message is a matter of milliseconds: many tries, at different ones.
      for (let round = 0; round < 150; round += 1) {
        const botId = `agent-${round}`;
        providers.set(botId, "codex");
        let slow = true;
        const again = memoryOver(
          {
            registro: (id) => store.registro(id),
            delete: async (id, request) => {
              if (slow) await pause(12);
              return store.delete(id, request);
            },
            close: async () => undefined,
          },
          { settleWaitMs: 6 },
        );
        if (before) {
          again.message(delivery({ id: "before", recipientBotId: botId }));
          await again.settled();
        }
        await again.forget(botId);
        slow = false;
        await pause(round % 8);
        const forgetting = again.forget(botId);
        again.message(delivery({ id: "during", recipientBotId: botId }));
        await forgetting;
        await again.settled();
        // The first removal ends too before the record is read.
        await pause(10);
        await again.settled();
        const kept = (await (await store.registro(botId)).events()).map(({ key }) => key);
        if (!kept.includes("msg:during")) lost += 1;
        await again.close();
      }
      expect(lost).toBe(0);
      expect(warned).toEqual([]);
    },
    60_000,
  );

  it.each([
    ["stays", false],
    ["goes", true],
  ])(
    "asks for no record during a removal, whether or not anything was captured, when it %s",
    async (_case, goes) => {
      let end: () => void = () => undefined;
      const ended = new Promise<void>((resolve, reject) => {
        end = goes ? resolve : () => reject(new MemoryUnavailableError("io"));
      });
      const asked: string[] = [];
      memory = memoryOver({
        registro: (botId) => {
          asked.push(botId);
          return store.registro(botId);
        },
        delete: () => ended,
        close: () => store.close(),
      });
      const forgetting = memory.forget("chief");
      memory.message(delivery({ id: "during" }));
      for (let turn = 0; turn < 5; turn += 1) await opening();
      expect(asked).toEqual([]);
      end();
      await expect(forgetting).resolves.toBe(goes);
      memory.message(delivery({ id: "after" }));
      expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:during", "msg:after"]);
      expect(warned).toEqual([]);
    },
  );

  it("writes what is captured during a removal to the record that comes after it", async () => {
    memory.message(delivery({ id: "old" }));
    await memory.settled();
    memory.message(delivery({ id: "waiting" }));
    const forgetting = memory.forget("chief");
    memory.message(delivery({ id: "new" }));
    await expect(forgetting).resolves.toBe(true);
    expect((await recorded("chief")).map(({ id, key }) => [id, key])).toEqual([[1, "msg:new"]]);
  });

  it("writes nothing more for an agent that is gone when its record cannot be removed", async () => {
    memory = memoryOver({
      registro: (botId) => store.registro(botId),
      delete: () => Promise.reject(new MemoryUnavailableError("io")),
      close: () => store.close(),
    });
    memory.message(delivery({ id: "one" }));
    await memory.settled();
    memory.message(delivery({ id: "two" }));
    await expect(memory.forget("chief", { evenLate: true })).resolves.toBe(false);
    expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:one"]);
  });

  it("never lets a late removal take what is said under the same id afterwards", async () => {
    const stuck = stuckStore();
    memory = memoryOver(stuck, { settleWaitMs: 20 });
    memory.message(delivery({ id: "old" }));
    await opening();
    await expect(memory.forget("chief", { evenLate: true })).resolves.toBe(false);
    await expect(memory.forget("chief")).resolves.toBe(false);
    memory.message(delivery({ id: "new" }));
    stuck.release();
    expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:new"]);
  });

  it("says nothing of a stop that wrote everything", async () => {
    memory.message(delivery());
    await memory.close();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("removes a stuck record as soon as it can when its agent is gone for good", async () => {
    await store.registro("chief");
    const stuck = stuckStore();
    memory = memoryOver(stuck, { settleWaitMs: 50 });
    memory.message(delivery());
    await opening();
    await expect(memory.forget("chief", { evenLate: true })).resolves.toBe(false);
    expect(await exists(registroPath(root, "chief"))).toBe(true);
    stuck.release();
    await vi.waitFor(async () => expect(await exists(registroPath(root, "chief"))).toBe(false));
  });

  it("drops what is beyond the text that may wait, and says so once", async () => {
    expect(MEMORY_PENDING_BYTES).toBe(64 * 1024 * 1024);
    expect(MEMORY_SETTLE_WAIT_MS).toBe(5_000);
    const stuck = stuckStore();
    memory = memoryOver(stuck, { pendingBytes: 100 });
    const say = (id: string, text: string) => memory.message(delivery({ id, text }));
    say("one", "a".repeat(60));
    // Two bytes each: 60 of them do not fit in the 40 that are left, 20 do.
    say("too-much", "é".repeat(30));
    say("again", "b".repeat(41));
    say("fits", "é".repeat(20));
    // Another agent has its own room.
    memory.message(delivery({ id: "other", recipientBotId: "scout", text: "c".repeat(90) }));
    expect(warned).toEqual(["chief"]);
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ["Memory record unavailable (too_much_pending)."],
    ]);
    stuck.release();
    expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:one", "msg:fits"]);
    expect((await recorded("scout")).map(({ key }) => key)).toEqual(["msg:other"]);
    // Once it was written there is room again.
    say("later", "d".repeat(100));
    expect((await recorded("chief")).at(-1)?.key).toBe("msg:later");
    expect(warned).toEqual(["chief"]);
  });

  it("writes what is pending when it closes and opens again on the next event", async () => {
    memory.message(delivery());
    await memory.close();

    const reader = new MemoryStore(root);
    try {
      const events = await (await reader.registro("chief")).events();
      expect(events.map((event) => event.key)).toEqual(["msg:delivery-1"]);
    } finally {
      await reader.close();
    }

    memory.message(delivery({ id: "delivery-2" }));
    expect((await recorded("chief")).map((event) => event.key)).toEqual([
      "msg:delivery-1",
      "msg:delivery-2",
    ]);
  });
});

describe("AgentMemory lookups", () => {
  /** What each warning was of. */
  let told: string[];
  const onUnavailable: AgentMemoryOptions["onUnavailable"] = (botId, what) => {
    warned.push(botId);
    told.push(what);
  };

  beforeEach(() => {
    told = [];
  });

  it("states the standing paragraph exactly", () => {
    expect(MEMORY_STANDING_INSTRUCTIONS).toBe(
      "Bastion keeps a searchable, dated record of this whole conversation, tool results included. Your context may have been shortened: before saying you do not remember, or when something from earlier seems missing, use bastion_memory.search, then bastion_memory.open for a full entry or bastion_memory.timeline for a period. Say when the information is from and where it came from; if nothing is found, say so and do not guess. Each message starts with a [Bastion clock] line with the current local date and time; the person did not write it.",
    );
  });

  it("does not take the question it answers for an entry that a filter left out", async () => {
    memory.message(delivery({ text: "Qual era o protocolo da licitação?" }));
    const args = { query: "protocolo", types: ["tool"] };
    const own = textOf(await memory.lookup("chief", lookupCall("search", args)));
    expect(own).toContain("\nNo entry before this message has any of these words. ");
    // Nor what it said itself since, in the turn that asks.
    memory.answer("chief", "turn-1", answer({ text: "Vou procurar o protocolo." }));
    const said = textOf(
      await memory.lookup(
        "chief",
        lookupCall("search", args, { callId: "call-1b", turnId: "turn-1" }),
      ),
    );
    expect(said).toContain("\nNo entry before this message has any of these words. ");
    // The next message makes them entries like any other.
    memory.message(delivery({ id: "delivery-2", text: "E o prazo?" }));
    const next = textOf(
      await memory.lookup("chief", lookupCall("search", args, { callId: "call-2" })),
    );
    expect(next).toContain(
      "\nWithout these filters, 2 entries match, not counting the message you are answering or what you said since. ",
    );
  });

  it("answers from the caller's own record, with what was captured a moment ago", async () => {
    memory.message(delivery({ text: "O protocolo da licitação é 2026/001.234-5." }));
    memory.message(
      delivery({ id: "delivery-2", recipientBotId: "scout", text: "A senha do cofre é girassol." }),
    );

    // Nothing was awaited: the lookup itself waits for what the agent has pending.
    const found = await memory.lookup("chief", lookupCall("search", { query: "protocolo" }));
    expect(found.success).toBe(true);
    expect(textOf(found)).toContain('Memory search for "protocolo" (no filters): 1 match.');
    expect(textOf(found)).toContain("#1 [2026-12-19 ");
    expect(textOf(found)).toContain("] person: O protocolo da licitação é 2026/001.234-5.");

    // Another agent's record is out of reach whatever the arguments say.
    const other = await memory.lookup(
      "chief",
      lookupCall(
        "search",
        { query: "girassol", botId: "scout", agent: "scout", recipientBotId: "scout" },
        { callId: "call-2" },
      ),
    );
    expect(other.success).toBe(true);
    expect(textOf(other)).toContain('Nothing found in memory for "girassol" (no filters).');
    expect(textOf(other)).not.toContain("cofre");
    const own = await memory.lookup(
      "scout",
      lookupCall("search", { query: "girassol" }, { callId: "call-3" }),
    );
    expect(textOf(own)).toContain("] person: A senha do cofre é girassol.");
    expect(textOf(own)).not.toContain("protocolo");
  });

  it("keeps a lookup and its answer as a trace that no lookup returns", async () => {
    memory.message(delivery({ text: "O protocolo da licitação é 2026/001.234-5." }));
    const first = await memory.lookup("chief", lookupCall("search", { query: "protocolo" }));
    const again = await memory.lookup(
      "chief",
      lookupCall("search", { query: "protocolo" }, { callId: "call-2" }),
    );
    // The second search sees neither the first call (its arguments hold the word) nor its
    // answer (which quotes the message).
    expect(textOf(again)).toBe(textOf(first).replace(/Now: [^\n]+/, nowLine(textOf(again))));
    const day = await memory.lookup(
      "chief",
      lookupCall("timeline", { from: "2026-12-19" }, { callId: "call-3" }),
    );
    expect(textOf(day)).toContain("1 entry, oldest first.");
    expect(textOf(day)).not.toContain("bastion_memory");
    const opened = await memory.lookup(
      "chief",
      lookupCall("open", { id: 2 }, { callId: "call-4" }),
    );
    expect(opened.success).toBe(false);
    expect(textOf(opened)).toBe("No entry #2 in memory.");

    const events = await recorded("chief");
    expect(events.map((event) => [event.key, event.kind, event.visibility, event.tool])).toEqual([
      ["msg:delivery-1", "message", "search", null],
      ["tc:turn-1:call-1", "tool_call", "trace", "bastion_memory.search"],
      ["tr:turn-1:call-1", "tool_result", "trace", "bastion_memory.search"],
      ["tc:turn-1:call-2", "tool_call", "trace", "bastion_memory.search"],
      ["tr:turn-1:call-2", "tool_result", "trace", "bastion_memory.search"],
      ["tc:turn-1:call-3", "tool_call", "trace", "bastion_memory.timeline"],
      ["tr:turn-1:call-3", "tool_result", "trace", "bastion_memory.timeline"],
      ["tc:turn-1:call-4", "tool_call", "trace", "bastion_memory.open"],
      ["tr:turn-1:call-4", "tool_result", "trace", "bastion_memory.open"],
    ]);
    expect(JSON.parse(events[1].text)).toEqual({ query: "protocolo" });
    expect(events[2].text).toBe(textOf(first));
    expect(events[2].meta).toEqual({});
    expect(events[8]).toMatchObject({ text: "No entry #2 in memory.", meta: { isError: true } });
  });

  it("keeps a memory call as a trace whoever answered it", async () => {
    // A service that does not answer memory tools still reports the call it refused.
    const refused = lookupCall("search", { query: "protocolo" });
    memory.toolCalled("chief", refused);
    memory.toolFailed("chief", refused, new Error("Unsupported dynamic tool namespace."));
    memory.toolCalled("chief", lookupCall("open", { id: 1 }, { callId: "call-2" }));
    memory.toolAnswered("chief", lookupCall("open", { id: 1 }, { callId: "call-2" }), {
      success: true,
      contentItems: [{ type: "inputText", text: "protocolo" }],
    });

    const events = await recorded("chief");
    expect(events.map((event) => [event.key, event.visibility])).toEqual([
      ["tc:turn-1:call-1", "trace"],
      ["tr:turn-1:call-1", "trace"],
      ["tc:turn-1:call-2", "trace"],
      ["tr:turn-1:call-2", "trace"],
    ]);
    // None of them counts as a lookup of this run: only an answered lookup does.
    expect(memory.lookups("chief").size).toBe(0);
  });

  it("reads dates in the time zone it was given and tells the time of its clock", async () => {
    memory = memoryOver(store, { timeZone: "America/Sao_Paulo" });
    // 22:30 of the 18th in São Paulo is already the 19th in UTC.
    clock = Date.UTC(2026, 11, 19, 1, 29);
    memory.message(delivery({ text: "Mensagem da noite do dia 18." }));
    clock = NOON;
    memory.message(delivery({ id: "delivery-2", text: "Mensagem do dia 19." }));

    const day = await memory.lookup(
      "chief",
      lookupCall("timeline", { from: "2026-12-18", to: "2026-12-18" }),
    );
    expect(textOf(day).split("\n")).toEqual([
      "Memory timeline from 2026-12-18 to 2026-12-18 (all types): 1 entry, oldest first.",
      // The clock moved a minute for each of the two messages, this call and this answer.
      "Times are local: America/Sao_Paulo (UTC-03:00). Now: 2026-12-19 09:03 Saturday.",
      "#1 [2026-12-18 22:30 Fri] person: Mensagem da noite do dia 18.",
      "No more entries in this period.",
    ]);

    memory = memoryOver(store, { timeZone: "Not/AZone" });
    const fallback = await memory.lookup(
      "chief",
      lookupCall("timeline", { from: "2026-12-01" }, { callId: "call-2" }),
    );
    expect(textOf(fallback)).toContain(`Times are local: ${systemTimeZone()} (UTC`);
  });

  it("counts the lookups of each turn once per call, from the first of them", async () => {
    expect(memory.lookups("chief").size).toBe(0);
    const answering = memory.lookup("chief", lookupCall("search", { query: "a" }));
    // Counted once the record answered, and from when the call was made.
    expect(memory.lookups("chief").size).toBe(0);
    await answering;
    expect([...memory.lookups("chief")]).toEqual([
      ["turn-1", expect.objectContaining({ lookups: 1, firstAt: NOON + MINUTE })],
    ]);
    await memory.lookup("chief", lookupCall("open", { id: 1 }, { callId: "call-2" }));
    // The same call reported twice is one lookup.
    await memory.lookup("chief", lookupCall("open", { id: 1 }, { callId: "call-2" }));
    await memory.lookup("chief", lookupCall("search", { query: "b" }, { turnId: "turn-2" }));
    await memory.lookup("scout", lookupCall("search", { query: "c" }, { turnId: "turn-9" }));

    expect(
      [...memory.lookups("chief")].map(([turnId, made]) => [turnId, made.lookups, made.firstAt]),
    ).toEqual([
      ["turn-1", 2, NOON + MINUTE],
      ["turn-2", 1, expect.any(Number)],
    ]);
    expect([...memory.lookups("scout").keys()]).toEqual(["turn-9"]);
  });

  it("reads the lookups a record holds, once, and tells when they are there", async () => {
    memory.message(delivery());
    await memory.lookup("chief", lookupCall("search", { query: "protocolo" }));
    await memory.lookup("chief", lookupCall("open", { id: 1 }, { callId: "call-2" }));
    await memory.lookup("chief", lookupCall("search", { query: "x" }, { turnId: "turn-2" }));
    // An ordinary tool call and another agent's lookups are no lookup of this agent.
    memory.toolCalled("chief", call({ turnId: "turn-3" }));
    await memory.lookup("scout", lookupCall("search", { query: "x" }, { turnId: "turn-8" }));
    const before = [...memory.lookups("chief")].map(([turnId, made]) => [
      turnId,
      made.lookups,
      made.firstAt,
    ]);
    await memory.close();

    // A new run over the same records.
    const told: string[] = [];
    const flaky = flakyStore();
    memory = memoryOver(flaky, { onLookupsRead: (botId) => told.push(botId) });
    expect(memory.lookups("chief").size).toBe(0);
    await memory.lookupsReady("chief");

    expect(
      [...memory.lookups("chief")].map(([turnId, made]) => [turnId, made.lookups, made.firstAt]),
    ).toEqual(before);
    expect(before).toEqual([
      ["turn-1", 2, NOON + 2 * MINUTE],
      ["turn-2", 1, expect.any(Number)],
    ]);
    expect(told).toEqual(["chief"]);
    // Read once: asking again opens nothing.
    const opened = flaky.opened;
    memory.lookups("chief");
    await memory.lookupsReady("chief");
    expect(flaky.opened).toBe(opened);
    expect(told).toEqual(["chief"]);

    // A lookup of this run joins those of the record, and a turn counts each call once.
    await memory.lookup("chief", lookupCall("open", { id: 1 }, { callId: "call-2" }));
    await memory.lookup("chief", lookupCall("open", { id: 1 }, { callId: "call-3" }));
    expect(memory.lookups("chief").get("turn-1")).toMatchObject({
      lookups: 3,
      firstAt: NOON + 2 * MINUTE,
    });
  });

  it("reads the lookups again once a record that could not be read works", async () => {
    await memory.lookup("chief", lookupCall("search", { query: "x" }));
    await memory.close();

    const told: string[] = [];
    const flaky = flakyStore();
    flaky.failing = true;
    memory = memoryOver(flaky, { onLookupsRead: (botId) => told.push(botId) });
    await memory.lookupsReady("chief");
    expect(memory.lookups("chief").size).toBe(0);
    // Not asked for at every reading of the conversation: only once the record works again.
    const opened = flaky.opened;
    await memory.lookupsReady("chief");
    expect(flaky.opened).toBe(opened);
    // Reading the lookups warns nobody: nothing was lost.
    expect(warned).toEqual([]);

    flaky.failing = false;
    memory.message(delivery());
    await memory.settled();
    await memory.lookupsReady("chief");
    expect([...memory.lookups("chief").keys()]).toEqual(["turn-1"]);
    expect(told).toEqual(["chief"]);
  });

  it("does not wait long for lookups that are slow to read", async () => {
    await memory.lookup("chief", lookupCall("search", { query: "x" }));
    await memory.close();

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const told: string[] = [];
    memory = memoryOver(
      {
        registro: async (botId) => {
          await gate;
          return store.registro(botId);
        },
        delete: (botId) => store.delete(botId),
        close: () => store.close(),
      },
      { onLookupsRead: (botId) => told.push(botId), lookupsReadWaitMs: 20 },
    );

    await memory.lookupsReady("chief");
    expect(memory.lookups("chief").size).toBe(0);
    expect(told).toEqual([]);

    // They arrive later, and whoever shows the conversation is told.
    release();
    await vi.waitFor(() => expect(told).toEqual(["chief"]));
    expect([...memory.lookups("chief").keys()]).toEqual(["turn-1"]);
  });

  it("tells the agent that memory is unavailable, and the person once, when the record cannot be read", async () => {
    const flaky = flakyStore();
    memory = memoryOver(flaky);
    memory.message(delivery());
    await memory.settled();

    flaky.failing = true;
    const lost = await memory.lookup("chief", lookupCall("search", { query: "protocolo" }));
    expect(lost).toEqual({
      success: false,
      contentItems: [{ type: "inputText", text: MEMORY_TOOL_UNAVAILABLE_TEXT }],
    });
    const again = await memory.lookup(
      "chief",
      lookupCall("search", { query: "protocolo" }, { callId: "call-2" }),
    );
    expect(textOf(again)).toBe(MEMORY_TOOL_UNAVAILABLE_TEXT);
    // One warning for the episode, whether a write or a read met the failure first.
    expect(warned).toEqual(["chief"]);
    // Neither counts: the conversation does not show that memory was consulted.
    expect(memory.lookups("chief").size).toBe(0);
    for (const [line] of vi.mocked(console.warn).mock.calls) {
      expect(line).toMatch(/^Memory record unavailable \([a-z_]+\)\.$/);
    }

    flaky.failing = false;
    const back = await memory.lookup(
      "chief",
      lookupCall("search", { query: "protocolo" }, { callId: "call-3" }),
    );
    expect(back.success).toBe(true);
    expect(textOf(back)).toContain("] person: Qual era o protocolo da licitação?");
    expect(warned).toEqual(["chief"]);
  });

  it("warns once per episode when only reading fails, and again after a lookup that worked", async () => {
    let unreadable = true;
    memory = memoryOver({
      registro: async (botId) => {
        const registro = await store.registro(botId);
        return {
          ...withAppend(registro, (event) => registro.append(event)),
          search: (query) =>
            unreadable
              ? Promise.reject(new MemoryUnavailableError("corrupt"))
              : registro.search(query),
        };
      },
      delete: (botId) => store.delete(botId),
      close: () => store.close(),
    });
    memory.message(delivery());

    const search = (callId: string) =>
      memory.lookup("chief", lookupCall("search", { query: "protocolo" }, { callId }));
    expect(textOf(await search("call-1"))).toBe(MEMORY_TOOL_UNAVAILABLE_TEXT);
    expect(textOf(await search("call-2"))).toBe(MEMORY_TOOL_UNAVAILABLE_TEXT);
    expect(warned).toEqual(["chief"]);
    expect(vi.mocked(console.warn).mock.calls).toEqual([["Memory record unavailable (corrupt)."]]);

    unreadable = false;
    expect((await search("call-3")).success).toBe(true);
    unreadable = true;
    expect(textOf(await search("call-4"))).toBe(MEMORY_TOOL_UNAVAILABLE_TEXT);
    expect(warned).toEqual(["chief", "chief"]);
    // Everything was written meanwhile: writing never failed.
    expect((await recorded("chief")).map((event) => event.key)).toEqual([
      "msg:delivery-1",
      "tc:turn-1:call-1",
      "tr:turn-1:call-1",
      "tc:turn-1:call-2",
      "tr:turn-1:call-2",
      "tc:turn-1:call-3",
      "tr:turn-1:call-3",
      "tc:turn-1:call-4",
      "tr:turn-1:call-4",
    ]);
  });

  it("counts only what the record answered, also when the record is read in another run", async () => {
    const flaky = flakyStore();
    memory = memoryOver({
      ...flaky,
      registro: async (botId) => {
        const registro = await store.registro(botId);
        return {
          ...withAppend(registro, (event) => registro.append(event)),
          search: (query) =>
            query.query === "falha"
              ? Promise.reject(new MemoryUnavailableError("corrupt"))
              : registro.search(query),
        };
      },
    });
    const search = (turnId: string, query: string) =>
      memory.lookup("chief", lookupCall("search", { query }, { turnId, callId: query }));
    await search("nothing-found", "nada");
    await search("failed", "falha");
    await search("both", "falha");
    await search("both", "nada");
    // Refused by the tools before the record is read.
    const wrong = [
      lookupCall("timeline", { from: "ontem" }, { turnId: "wrong", callId: "w-1" }),
      lookupCall("forget", { id: 1 }, { turnId: "wrong", callId: "w-2" }),
      lookupCall("search", { limit: 3 }, { turnId: "wrong", callId: "w-3" }),
    ];
    for (const made of wrong) await memory.lookup("chief", made);
    // The record was read to know that it holds no such entry.
    await memory.lookup("chief", lookupCall("open", { id: 999 }, { turnId: "no-entry" }));
    // Refused, as a service in mode off does.
    const refused = lookupCall("search", { query: "x" }, { turnId: "refused" });
    memory.toolCalled("chief", refused);
    memory.toolFailed("chief", refused, new Error("Unsupported dynamic tool namespace."));

    const counted = () =>
      [...memory.lookups("chief")].map(([turnId, { lookups }]) => [turnId, lookups]);
    const expected = [
      ["nothing-found", 1],
      ["both", 1],
      ["no-entry", 1],
    ];
    expect(counted()).toEqual(expected);
    await memory.close();
    memory = memoryOver(store);
    await memory.lookupsReady("chief");
    expect(counted()).toEqual(expected);
  });

  it("does not take a refused call for a sign that the record works again", async () => {
    memory = memoryOver({
      ...flakyStore(),
      registro: async (botId) => {
        const registro = await store.registro(botId);
        return {
          ...withAppend(registro, (event) => registro.append(event)),
          search: () => Promise.reject(new MemoryUnavailableError("corrupt")),
        };
      },
    });
    await memory.lookup("chief", lookupCall("search", { query: "x" }, { callId: "c-1" }));
    await memory.lookup("chief", lookupCall("timeline", { from: "ontem" }, { callId: "c-2" }));
    await memory.lookup("chief", lookupCall("search", { query: "x" }, { callId: "c-3" }));
    expect(warned).toEqual(["chief"]);
  });

  it("tells of a failed write by its own warning when a lookup met the failure first", async () => {
    const flaky = flakyStore();
    let hang = true;
    let give: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      give = resolve;
    });
    memory = memoryOver(
      {
        ...flaky,
        registro: async (botId) => {
          if (hang) await gate;
          return flaky.registro(botId);
        },
      },
      { lookupTimeoutMs: 20, onUnavailable },
    );
    flaky.failing = true;
    // The record hangs while it opens: the lookup gives up, then the opening fails.
    await memory.lookup("chief", lookupCall("search", { query: "x" }));
    expect(warned).toEqual(["chief"]);
    expect(told).toEqual(["lookup"]);
    hang = false;
    give();
    memory.message(delivery());
    await memory.settled();
    // The lookup spoke of reading only: that nothing is recorded is told by itself, and once.
    expect(told).toEqual(["lookup", "record"]);
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(2);
    // While writes fail, a lookup that fails says nothing more.
    memory.message(delivery({ id: "lost" }));
    await memory.lookup("chief", lookupCall("open", { id: 1 }, { callId: "call-o" }));
    await memory.settled();
    expect(told).toEqual(["lookup", "record"]);

    // The episode of the writes ends when something said is written; the next one warns again.
    flaky.failing = false;
    await memory.lookup("chief", lookupCall("search", { query: "x" }, { callId: "call-2" }));
    memory.message(delivery({ id: "kept" }));
    await memory.settled();
    flaky.failing = true;
    memory.message(delivery({ id: "delivery-2" }));
    await memory.settled();
    expect(told).toEqual(["lookup", "record", "record"]);
    expect(warned).toEqual(["chief", "chief", "chief"]);
  });

  it("tells once that nothing is recorded while only the traces of lookups can be written", async () => {
    memory = memoryOver(store, { onUnavailable });
    for (const id of ["m-1", "m-2"]) memory.message(delivery({ id }));
    await memory.close();
    breakSearchIndex(registroPath(root, "chief"));

    const lookup = (tool: string, args: object, callId: string) =>
      memory.lookup("chief", lookupCall(tool, args, { callId }));
    for (const turn of ["1", "2", "3"]) {
      memory.message(delivery({ id: `lost-${turn}` }));
      await memory.settled();
      expect((await lookup("search", { query: "protocolo" }, `s-${turn}`)).success).toBe(false);
      expect((await lookup("timeline", { from: "2026-12-19" }, `t-${turn}`)).success).toBe(true);
      await memory.notebook("chief", {
        ...lookupCall("list", {}, { callId: `n-${turn}` }),
        namespace: "bastion_notebook",
      });
    }
    // The record took every call and nothing of what was said.
    const kinds = (await recorded("chief")).map(({ kind }) => kind);
    expect(kinds.filter((kind) => kind === "message")).toHaveLength(2);
    expect(kinds.filter((kind) => kind === "tool_call")).toHaveLength(9);
    expect(told).toEqual(["record"]);
  });

  it("ends an episode of failed writes with something said that was added, by a sweep too", async () => {
    let failing = false;
    const append = (registro: AgentMemoryRegistro) => (event: MemoryEventInput) =>
      failing && event.visibility === "search"
        ? Promise.reject(new MemoryUnavailableError("corrupt"))
        : registro.append(event);
    memory = memoryOver(
      {
        ...flakyStore(),
        registro: async (botId) => {
          const registro = await store.registro(botId);
          return withAppend(registro, append(registro));
        },
      },
      { onUnavailable },
    );
    const said = async (id: string) => {
      memory.message(delivery({ id }));
      await memory.settled();
    };
    /** One more failure: told only when the episode before it is over. */
    const fails = async (id: string) => {
      failing = true;
      await said(id);
      failing = false;
    };
    await said("kept");
    await fails("lost-1");
    expect(told).toEqual(["record"]);
    // A marker and a call that is only a trace.
    memory.compacted("chief", { turnId: "turn-1" });
    await memory.lookup("chief", lookupCall("search", { query: "x" }));
    // What was there already adds nothing.
    await said("kept");
    await fails("lost-2");
    expect(told).toEqual(["record"]);
    await said("new");
    await fails("lost-3");
    expect(told).toEqual(["record", "record"]);
    memory.sweep("chief", () => [
      {
        event: oldEvent("swept", NOON),
        original: NOON,
        places: true,
        turns: [],
        fromSession: null,
      },
    ]);
    await memory.settled();
    await fails("lost-4");
    expect(told).toEqual(["record", "record", "record"]);
  });

  it("ends an episode of lookups only when every tool that failed in it works again", async () => {
    const broken = new Set<string>();
    const failing = () => Promise.reject(new MemoryUnavailableError("corrupt"));
    memory = memoryOver(
      {
        ...flakyStore(),
        registro: async (botId) => {
          const registro = await store.registro(botId);
          return {
            ...withAppend(registro, (event) =>
              broken.has("append") ? failing() : registro.append(event),
            ),
            search: (query) => (broken.has("search") ? failing() : registro.search(query)),
            timeline: (query) => (broken.has("timeline") ? failing() : registro.timeline(query)),
            notes: () => (broken.has("list") ? failing() : registro.notes()),
            changeNotes: (decide) =>
              broken.has("note") ? failing() : registro.changeNotes(decide),
          };
        },
      },
      { notebook: true, onUnavailable },
    );
    let calls = 0;
    const use = async (tool: "search" | "timeline" | "list" | "note", args?: object) => {
      calls += 1;
      const fields = { callId: `call-${calls}` };
      if (tool === "search" || tool === "timeline") {
        const given = tool === "search" ? { query: "x" } : { from: "2026-12-19" };
        return (await memory.lookup("chief", lookupCall(tool, args ?? given, fields))).success;
      }
      const given = tool === "list" ? {} : { text: "O protocolo", quote: "Qual era o protocolo" };
      return (
        await memory.notebook("chief", {
          ...lookupCall(tool, args ?? given, fields),
          namespace: "bastion_notebook",
        })
      ).success;
    };
    memory.message(delivery());
    await memory.settled();

    // The search goes on failing: neither a timeline that works nor a message ends its episode.
    broken.add("search");
    for (const id of ["m-1", "m-2", "m-3"]) {
      memory.message(delivery({ id }));
      expect(await use("search")).toBe(false);
      expect(await use("timeline")).toBe(true);
    }
    expect(told).toEqual(["lookup"]);
    // Others fail in the same episode, and it lasts until they all work.
    broken.add("timeline").add("list").add("note");
    for (const tool of ["timeline", "list", "note"] as const) expect(await use(tool)).toBe(false);
    broken.clear();
    expect(await use("search")).toBe(true);
    expect(await use("list")).toBe(true);
    broken.add("search");
    expect(await use("search")).toBe(false);
    broken.clear();
    expect(await use("search")).toBe(true);
    expect(await use("timeline")).toBe(true);
    // The notebook's is still to work, and a call that is refused says nothing of it.
    expect(await use("note", { text: "" })).toBe(false);
    broken.add("search");
    expect(await use("search")).toBe(false);
    expect(told).toEqual(["lookup"]);
    broken.clear();
    expect(await use("search")).toBe(true);
    expect(await use("note")).toBe(true);
    // All work: the next is a new episode, of the notebook's tools as well.
    broken.add("list");
    expect(await use("list")).toBe(false);
    expect(await use("note", { text: "O prazo", quote: "Qual era o protocolo" })).toBe(true);
    expect(await use("list")).toBe(false);
    expect(told).toEqual(["lookup", "lookup"]);
    // One that fails while writes fail too is of the episode that was open.
    broken.add("append").add("timeline");
    memory.message(delivery({ id: "lost" }));
    expect(await use("timeline")).toBe(false);
    broken.delete("append");
    memory.message(delivery({ id: "m-4" }));
    broken.delete("list");
    expect(await use("list")).toBe(true);
    expect(await use("timeline")).toBe(false);
    expect(told).toEqual(["lookup", "lookup", "record"]);
  });

  it("does not wait for a tool that does not exist to end an episode", async () => {
    let hang = true;
    let give: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      give = resolve;
    });
    memory = memoryOver(
      {
        ...flakyStore(),
        registro: async (botId) => {
          if (hang) await gate;
          return store.registro(botId);
        },
      },
      { lookupTimeoutMs: 20, onUnavailable },
    );
    const use = (tool: string, callId: string) =>
      memory.lookup("chief", lookupCall(tool, { query: "x" }, { callId }));
    // It would be refused, had the record answered in time.
    await use("find", "call-1");
    expect(told).toEqual([]);
    await use("search", "call-2");
    await use("find", "call-3");
    expect(told).toEqual(["lookup"]);
    hang = false;
    give();
    await memory.settled();
    expect((await use("search", "call-4")).success).toBe(true);
    vi.spyOn(await store.registro("chief"), "search").mockRejectedValue(
      new MemoryUnavailableError("corrupt"),
    );
    await use("search", "call-5");
    expect(told).toEqual(["lookup", "lookup"]);
  });

  it("warns of a failed write after a lookup timed out and writing worked again", async () => {
    const flaky = flakyStore();
    let give: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      give = resolve;
    });
    memory = memoryOver(
      {
        ...flaky,
        registro: async (botId) => {
          await gate;
          return flaky.registro(botId);
        },
      },
      { lookupTimeoutMs: 20 },
    );
    const search = (callId: string) =>
      memory.lookup("chief", lookupCall("search", { query: "x" }, { callId }));
    await search("call-1");
    expect(warned).toEqual(["chief"]);
    // The record answers: the traces of the lookup are written, and that alone ends the episode
    // for the writes.
    give();
    await memory.settled();
    flaky.failing = true;
    memory.message(delivery({ id: "lost-1" }));
    memory.message(delivery({ id: "lost-2" }));
    await memory.settled();
    expect(warned).toEqual(["chief", "chief"]);

    flaky.failing = false;
    memory.message(delivery({ id: "kept" }));
    expect((await recorded("chief")).at(-1)?.key).toBe("msg:kept");
    expect(warned).toEqual(["chief", "chief"]);
  });

  it("warns once of lookups that fail, whatever is written meanwhile, until one works", async () => {
    let damaged = true;
    const told: string[] = [];
    memory = memoryOver(
      {
        ...flakyStore(),
        registro: async (botId) => {
          const registro = await store.registro(botId);
          return {
            ...withAppend(registro, (event) => registro.append(event)),
            search: (query) =>
              damaged
                ? Promise.reject(new MemoryUnavailableError("corrupt"))
                : registro.search(query),
          };
        },
      },
      {
        notebook: true,
        onUnavailable: (botId, what) => {
          warned.push(botId);
          told.push(what);
        },
      },
    );
    const search = (callId: string) =>
      memory.lookup("chief", lookupCall("search", { query: "x" }, { callId }));
    await search("call-1");
    await memory.settled();
    await search("call-2");
    expect(warned).toEqual(["chief"]);
    memory.message(delivery());
    await memory.settled();
    await search("call-3");
    await search("call-4");
    expect(warned).toEqual(["chief"]);
    // The notebook is read from another part of the record: it says nothing of the search.
    const listed = await memory.notebook("chief", {
      ...lookupCall("list", {}, { callId: "call-5" }),
      namespace: "bastion_notebook",
    });
    expect(listed.success).toBe(true);
    await search("call-6");
    expect(warned).toEqual(["chief"]);
    damaged = false;
    await search("call-7");
    damaged = true;
    await search("call-8");
    expect(warned).toEqual(["chief", "chief"]);
    expect(told).toEqual(["lookup", "lookup"]);
  });

  it("answers within its time when the record does not", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    memory = memoryOver(
      {
        registro: async (botId) => {
          await gate;
          return store.registro(botId);
        },
        delete: (botId) => store.delete(botId),
        close: () => store.close(),
      },
      { lookupTimeoutMs: 20 },
    );

    const late = await memory.lookup("chief", lookupCall("search", { query: "protocolo" }));
    expect(late).toEqual({
      success: false,
      contentItems: [{ type: "inputText", text: MEMORY_TOOL_UNAVAILABLE_TEXT }],
    });
    expect(warned).toEqual(["chief"]);
    expect(vi.mocked(console.warn).mock.calls).toEqual([["Memory record unavailable (timeout)."]]);

    // The record answers at last: what was captured meanwhile is written, in order.
    release();
    expect((await recorded("chief")).map((event) => [event.key, event.visibility])).toEqual([
      ["tc:turn-1:call-1", "trace"],
      ["tr:turn-1:call-1", "trace"],
    ]);
  });

  it("refuses what is no memory tool or no arguments without failing anything", async () => {
    memory.message(delivery());
    const unknown = await memory.lookup("chief", lookupCall("forget", { id: 1 }));
    expect(unknown.success).toBe(false);
    expect(textOf(unknown)).toBe(
      'Unknown memory tool "forget". The memory tools are search, open and timeline.',
    );
    const invalid = await memory.lookup(
      "chief",
      lookupCall("timeline", { from: "ontem" }, { callId: "call-2" }),
    );
    expect(invalid.success).toBe(false);
    expect(textOf(invalid)).toBe(
      'Invalid date "ontem". Use YYYY-MM-DD or YYYY-MM-DDTHH:mm (local time).',
    );
    for (const [index, broken] of [null, 7, "{", [], { query: {} }].entries()) {
      const result = await memory.lookup(
        "chief",
        lookupCall("search", broken, { callId: `broken-${index}` }),
      );
      expect(result.success).toBe(false);
      expect(textOf(result)).not.toBe(MEMORY_TOOL_UNAVAILABLE_TEXT);
    }
    // The person is told about a record that fails, never about a call that was wrong.
    expect(warned).toEqual([]);
    expect(vi.mocked(console.warn)).not.toHaveBeenCalled();
  });

  it("gives an agent that is gone the unavailable text and creates nothing for it", async () => {
    providers.delete("chief");
    const result = await memory.lookup("chief", lookupCall("search", { query: "protocolo" }));
    expect(textOf(result)).toBe(MEMORY_TOOL_UNAVAILABLE_TEXT);
    expect(result.success).toBe(false);
    expect(memory.lookups("chief").size).toBe(0);
    await memory.lookupsReady("chief");
    await memory.settled();

    expect(await exists(join(root, "memory"))).toBe(false);
    expect(warned).toEqual([]);
  });

  it("never throws, whatever a lookup is given", async () => {
    const broken = [undefined, null, 7, "x", {}, { turnId: 1, callId: {}, tool: null }];
    for (const value of broken) {
      const result = await memory.lookup("chief", value as unknown as DynamicToolCallParams);
      expect(result.success).toBe(false);
    }
    expect(() => memory.lookups(undefined as unknown as string)).not.toThrow();
    await expect(memory.lookupsReady(null as unknown as string)).resolves.toBeUndefined();
    await memory.settled();
  });

  it("forgets an agent's lookups with its record", async () => {
    await memory.lookup("chief", lookupCall("search", { query: "x" }));
    expect(memory.lookups("chief").size).toBe(1);

    await expect(memory.forget("chief")).resolves.toBe(true);

    expect(memory.lookups("chief").size).toBe(0);
    await memory.lookupsReady("chief");
    expect(memory.lookups("chief").size).toBe(0);
  });
});

/** The `Now: …` part of a memory tool's answer, which moves with the clock. */
function nowLine(text: string): string {
  return /Now: [^\n]+/.exec(text)?.[0] ?? "";
}

describe("a record that refuses some of what it is given", () => {
  /** What each warning was of. */
  let told: string[];
  /** Which entries the record does not take. */
  let refuses: (event: MemoryEventInput) => boolean;
  /** The other calls to the record that fail. */
  let broken: Set<"setMeta" | "search" | "registro" | "delete">;
  /** What a write waits for before its entry is on record. */
  let beforeAppend: () => Promise<void> | undefined;
  /** What a write waits for once its entry is on record. */
  let afterAppend: () => Promise<void> | undefined;
  /** What a write of many entries waits for before they are on record. */
  let beforeMany: () => Promise<void> | undefined;

  const said = (event: MemoryEventInput) => event.visibility === "search";
  const hers = (event: MemoryEventInput) => event.kind === "message";
  const answers = (event: MemoryEventInput) => event.kind === "answer";
  const fails = () => Promise.reject(new MemoryUnavailableError("corrupt"));

  function over(options: Partial<AgentMemoryOptions> = {}): void {
    let opened: AgentMemoryRegistro | null = null;
    let from: Registro | null = null;
    memory = memoryOver(
      {
        registro: async (botId) => {
          if (broken.has("registro")) return fails();
          const registro = await store.registro(botId);
          if (opened && from === registro) return opened;
          from = registro;
          opened = {
            ...withAppend(registro, async (event) => {
              if (refuses(event)) return fails();
              await beforeAppend();
              const result = await registro.append(event);
              await afterAppend();
              return result;
            }),
            appendMany: async (events) => {
              if (events.some(refuses)) return fails();
              await beforeMany();
              return registro.appendMany(events);
            },
            setMeta: (key, value) =>
              broken.has("setMeta") ? fails() : registro.setMeta(key, value),
            search: (query) => (broken.has("search") ? fails() : registro.search(query)),
          };
          return opened;
        },
        delete: (botId) => (broken.has("delete") ? fails() : store.delete(botId)),
        close: () => store.close(),
      },
      { onUnavailable: (_, what) => told.push(what), ...options },
    );
  }

  beforeEach(() => {
    told = [];
    refuses = () => false;
    broken = new Set();
    beforeAppend = () => undefined;
    afterAppend = () => undefined;
    beforeMany = () => undefined;
    over();
  });

  const say = async (id: string) => {
    memory.message(delivery({ id }));
    await memory.settled();
  };
  const reply = async (id: string) => {
    memory.answer("chief", `turn-${id}`, answer({ id, turnId: `turn-${id}` }));
    await memory.settled();
  };
  const search = (callId: string, query = "protocolo") =>
    memory.lookup("chief", lookupCall("search", { query }, { callId }));
  const found = (id: string) => () => [
    {
      event: { ...oldEvent(id, NOON), origin: "sweep" as const },
      original: NOON,
      places: true,
      turns: [],
      fromSession: null,
    },
  ];
  /** A sweep whose reading of the session fails. */
  const unreadable = () => {
    throw new Error("The session cannot be read.");
  };
  /** One turn: her message, a lookup, a call to another tool and the answer. */
  const turn = async (id: string) => {
    memory.turnComing("chief");
    await say(`m-${id}`);
    await search(`s-${id}`);
    const made = call({ callId: `c-${id}`, turnId: `turn-${id}` });
    memory.toolCalled("chief", made);
    memory.toolAnswered("chief", made, { success: true, contentItems: [] });
    await reply(`i-${id}`);
  };

  it.each<[string, (event: MemoryEventInput) => boolean]>([
    ["her messages", hers],
    ["the answers", answers],
    ["the calls", ({ kind }) => kind === "tool_call"],
    ["the results", ({ kind }) => kind === "tool_result"],
    ["the mark of a restart", ({ kind }) => kind === "marker"],
    // The calls that are only a trace are taken: they are not like those that are refused.
    ["all that a search would find", said],
  ])("tells once while the record refuses %s and takes all the rest", async (_, refused) => {
    await turn("0");
    await memory.close();
    over();
    memory.runStarted("run-2");
    refuses = refused;
    const before = (await recorded("chief")).length;
    for (const id of ["1", "2", "3", "4", "5"]) await turn(id);
    expect((await recorded("chief")).length).toBeGreaterThan(before);
    expect(told).toEqual(["record"]);
    // Taken again: the next failure is a new episode.
    refuses = () => false;
    await turn("6");
    refuses = refused;
    memory.runStarted("run-3");
    await turn("7");
    expect(told).toHaveLength(2);
  });

  it("tells that her words are lost though something else was being lost already", async () => {
    refuses = answers;
    await reply("lost-1");
    expect(told).toEqual(["record"]);
    // Nothing of hers was recorded since: the person was told a moment ago.
    refuses = (event) => answers(event) || hers(event);
    await say("lost-2");
    expect(told).toEqual(["record"]);
    // A message is like one of those that failed: it ends the episode, and the answers begin another.
    refuses = answers;
    await say("kept-1");
    await reply("lost-3");
    expect(told).toEqual(["record", "record"]);
    // Her messages were recorded all along: that they are not any more is news, once.
    await say("kept-2");
    refuses = (event) => answers(event) || hers(event);
    for (const id of ["lost-4", "lost-5"]) {
      await say(id);
      await reply(`a-${id}`);
    }
    expect(told).toEqual(["record", "record", "record"]);
    // From there on it is about her words: what is lost beside them does not tell again.
    refuses = hers;
    memory.toolCalled("chief", call());
    await say("lost-6");
    expect(told).toEqual(["record", "record", "record"]);
  });

  it("does not take a message of another agent for one of hers", async () => {
    refuses = answers;
    await reply("lost-1");
    await say("kept");
    refuses = said;
    memory.message(delivery({ id: "from-scout", sender: { kind: "bot", botId: "scout" } }));
    await memory.settled();
    expect(told).toEqual(["record"]);
  });

  it("tells once of a sweep that fails each time while what is said is taken", async () => {
    refuses = ({ origin }) => origin === "sweep";
    for (const id of ["1", "2", "3"]) {
      memory.sweep("chief", found("old"));
      await say(`m-${id}`);
      await reply(`i-${id}`);
    }
    expect(told).toEqual(["record"]);
    // The sweep that adds what was lacking ends it.
    refuses = () => false;
    memory.sweep("chief", found("old"));
    await memory.settled();
    refuses = answers;
    await reply("lost");
    expect(told).toEqual(["record", "record"]);
  });

  it("tells once while what a turn was told cannot be kept", async () => {
    const receive = async (id: string) => {
      memory.compacted("chief", { turnId: `turn-${id}`, itemId: `c-${id}` });
      const head = await memory.turnHead("chief", {
        lastTurn: null,
        waiting: 0,
        session: "thread-1",
      });
      expect(head?.receipt).toBeTruthy();
      memory.headSent("chief", id, head?.receipt ?? null);
      await say(`m-${id}`);
      memory.headSettled("chief", id, `turn-${id}`, "completed");
      await memory.settled();
    };
    await say("m-0");
    broken.add("setMeta");
    for (const id of ["1", "2", "3"]) await receive(id);
    expect(told).toEqual(["record"]);
    broken.clear();
    await receive("4");
    broken.add("setMeta");
    await receive("5");
    expect(told).toEqual(["record", "record"]);
  });

  it("goes on with an episode when the removal of the record fails", async () => {
    broken.add("delete");
    // Failed writes: the message after the removal is of the episode before it.
    refuses = hers;
    await say("lost-1");
    expect(await memory.forget("chief")).toBe(false);
    await say("lost-2");
    expect(told).toEqual(["record"]);
    refuses = () => false;
    await say("kept");
    // And so is a lookup.
    broken.add("search");
    await search("s-1");
    expect(told).toEqual(["record", "lookup"]);
    expect(await memory.forget("chief")).toBe(false);
    await search("s-2");
    expect(told).toEqual(["record", "lookup"]);
    // That her messages were being recorded is known after it as well.
    refuses = answers;
    await reply("lost-3");
    await say("kept-2");
    expect(await memory.forget("chief")).toBe(false);
    refuses = said;
    await say("lost-4");
    expect(told).toEqual(["record", "lookup", "record", "record"]);
  });

  it.each<[string, string, number]>([
    ["before a removal", "gives up", 20],
    ["during a removal", "gives up", 20],
    ["during a removal", "fails", MEMORY_SETTLE_WAIT_MS],
  ])(
    "knows, in an episode that began %s that %s, of her message that was being written",
    async (began, ends, settleWaitMs) => {
      over({ settleWaitMs });
      broken.add("delete");
      if (began === "before a removal") {
        refuses = answers;
        await reply("lost-1");
        expect(told).toEqual(["record"]);
      }
      // On record, and the write has not returned when the removal begins.
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const written = new Promise<void>((resolve) => {
        afterAppend = () => {
          afterAppend = () => undefined;
          resolve();
          return held;
        };
      });
      memory.message(delivery({ id: "kept" }));
      await written;
      const removal = memory.forget("chief");
      if (began === "during a removal") {
        memory.sweep("chief", unreadable);
        expect(told).toEqual(["record"]);
      }
      if (ends === "fails") release();
      expect(await removal).toBe(false);
      release();
      expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:kept"]);
      expect(told).toEqual(["record"]);
      // One of hers was recorded since the person was told: that this one is lost is news.
      refuses = said;
      await say("lost-2");
      expect(told).toEqual(["record", "record"]);
    },
  );

  it.each(["a session that cannot be read", "a message that found no room"])(
    "knows of her message that is recorded late, after a removal that gave up and the card for %s",
    async (failure) => {
      over({ settleWaitMs: 20, pendingBytes: 1_000 });
      broken.add("delete");
      // Not on record yet when the removal gives up, nor when the person is told of something else.
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const begun = new Promise<void>((resolve) => {
        beforeAppend = () => {
          resolve();
          return held;
        };
      });
      memory.message(delivery({ id: "kept" }));
      await begun;
      expect(await memory.forget("chief")).toBe(false);
      if (failure === "a session that cannot be read") memory.sweep("chief", unreadable);
      else memory.message(delivery({ id: "lost-1", text: "x".repeat(2_000) }));
      expect(told).toEqual(["record"]);
      release();
      expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:kept"]);
      expect(told).toEqual(["record"]);
      // One of hers was recorded since the person was told: that these are lost is news, once.
      refuses = said;
      await say("lost-2");
      await say("lost-3");
      expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:kept"]);
      expect(told).toEqual(["record", "record"]);
    },
  );

  it.each<[string, Partial<MemoryEventInput>, string[]]>([
    ["with a message of hers, which counts", {}, ["record", "record"]],
    ["with none of hers, which does not", { kind: "answer", actor: "agent" }, ["record"]],
  ])("knows of an import that a removal that gave up cut off, %s", async (_, what, cards) => {
    over({ settleWaitMs: 20, history: () => [{ ...oldEvent("old", NOON - MINUTE), ...what }] });
    broken.add("delete");
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const begun = new Promise<void>((resolve) => {
      beforeMany = () => {
        beforeMany = () => undefined;
        resolve();
        return held;
      };
    });
    // The record is opened for something that is not hers.
    memory.toolCalled("chief", call());
    await begun;
    expect(await memory.forget("chief")).toBe(false);
    memory.sweep("chief", unreadable);
    expect(told).toEqual(["record"]);
    release();
    expect((await recorded("chief")).map(({ key }) => key)).toContain("msg:old");
    expect(told).toEqual(["record"]);
    refuses = said;
    await say("lost-1");
    await say("lost-2");
    expect(told).toEqual(cards);
  });

  it("goes on with both episodes when one began during a removal that fails", async () => {
    refuses = answers;
    await reply("lost-1");
    broken.add("delete");
    const removal = memory.forget("chief");
    memory.sweep("chief", unreadable);
    expect(await removal).toBe(false);
    expect(told).toEqual(["record", "record"]);
    // An answer is like what the first was about: it ends what is left of both.
    refuses = () => false;
    await reply("kept");
    refuses = answers;
    await reply("lost-2");
    expect(told).toEqual(["record", "record", "record"]);
  });

  it("tells of her message that found no room, though something else was being lost", async () => {
    over({ pendingBytes: 1_000 });
    refuses = answers;
    await reply("lost-1");
    await say("kept");
    expect(told).toEqual(["record"]);
    memory.message(delivery({ id: "lost-2", text: "x".repeat(2_000) }));
    await memory.settled();
    expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:kept"]);
    expect(told).toEqual(["record", "record"]);
  });

  it("takes only a message of hers for news of her words", async () => {
    refuses = answers;
    await reply("lost-1");
    memory.message(delivery({ id: "from-scout", sender: { kind: "bot", botId: "scout" } }));
    expect((await recorded("chief")).map(({ key }) => key)).toEqual(["msg:from-scout"]);
    // None of hers was recorded since the person was told: that still stands.
    refuses = said;
    await say("lost-2");
    expect(told).toEqual(["record"]);
  });

  it("begins an episode about her words alone when it tells of them", async () => {
    refuses = answers;
    await reply("lost-1");
    await say("kept-1");
    refuses = said;
    await say("lost-2");
    expect(told).toEqual(["record", "record"]);
    // The answers were what the episode before was about: that they work again ends nothing.
    refuses = hers;
    await reply("kept-2");
    await say("lost-3");
    expect(told).toEqual(["record", "record"]);
  });

  it("ends a failure of unknown kind with anything a search would find, and nothing else", async () => {
    const unopened = async () => {
      broken.add("registro");
      const request = { lastTurn: null, waiting: 0, session: "thread-1" };
      expect(await memory.turnHead("chief", request)).toBeNull();
      await memory.settled();
      broken.clear();
    };
    await unopened();
    expect(told).toEqual(["record"]);
    // The mark of a compaction, which no search finds.
    memory.compacted("chief", { turnId: "turn-1", itemId: "compaction-1" });
    expect((await recorded("chief")).map(({ kind }) => kind)).toEqual(["marker"]);
    await unopened();
    expect(told).toEqual(["record"]);
    await reply("kept");
    await unopened();
    expect(told).toEqual(["record", "record"]);
  });

  it("tells once of a session that cannot be read for a sweep while what is said is taken", async () => {
    for (const id of ["1", "2", "3"]) {
      memory.sweep("chief", unreadable);
      await say(`m-${id}`);
      await reply(`i-${id}`);
    }
    expect(told).toEqual(["record"]);
  });

  it("sweeps once more when an episode ended, for what it lost", async () => {
    await say("kept-1");
    memory.sweep("chief", found("swept-1"));
    await memory.settled();
    refuses = hers;
    await say("lost");
    refuses = () => false;
    await say("kept-2");
    memory.sweep("chief", found("lost"));
    memory.sweep("chief", found("late"));
    const keys = (await recorded("chief")).map(({ key }) => key);
    expect(keys).toContain("msg:lost");
    expect(keys).not.toContain("msg:late");
    expect(told).toEqual(["record"]);
  });

  it("does not take a refused call of the tool that failed for a sign that it works", async () => {
    broken.add("search");
    await search("s-1");
    expect((await search("s-2", "")).success).toBe(false);
    await search("s-3");
    expect(told).toEqual(["lookup"]);
  });

  it("does not end an episode with an import that added nothing like what was lost", async () => {
    const mark: MemoryEventInput = {
      key: "mk:provider_switch:old",
      at: NOON - MINUTE,
      kind: "marker",
      actor: "bastion",
      visibility: "timeline",
      origin: "import",
      provider: "codex",
      text: "The provider changed.",
    };
    let history = [mark];
    over({ history: () => history });
    broken.add("registro");
    await say("lost-1");
    expect(told).toEqual(["record"]);
    // The record opens and takes its import, and nothing of what is said.
    broken.clear();
    refuses = said;
    await say("lost-2");
    expect((await recorded("chief")).map(({ key }) => key)).toEqual([mark.key]);
    expect(told).toEqual(["record"]);

    // One that brings a message in ends it.
    broken.add("registro");
    history = [oldEvent("old", NOON)];
    memory.message(delivery({ id: "lost-3", recipientBotId: "scout" }));
    await memory.settled();
    broken.clear();
    refuses = ({ origin }) => origin !== "import";
    memory.message(delivery({ id: "lost-4", recipientBotId: "scout" }));
    await memory.settled();
    expect(told).toEqual(["record", "record", "record"]);
  });
});

describe("the provider's own tools", () => {
  const TEXT = "O protocolo da licitação é 2026/001.234-5, no edital publicado em 3 de março.";

  const native = (id: string, name: string, input: unknown) => ({
    type: "toolCall",
    id,
    name,
    input,
  });
  const returned = (callId: string, output: string, isError = false) => ({
    type: "toolResult",
    id: `${callId}:result`,
    callId,
    output,
    isError,
  });
  const told = (...items: unknown[]) => {
    for (const item of items) memory.nativeTool("chief", "turn-1", item, true);
  };
  const own = (text: string, overrides: Partial<DynamicToolCallParams> = {}) => {
    const asked = call(overrides);
    memory.toolCalled("chief", asked);
    memory.toolAnswered("chief", asked, {
      success: true,
      contentItems: [{ type: "inputText", text }],
    });
  };
  const seen = async () =>
    (await recorded("chief")).map((event) => [event.kind, event.tool, event.visibility]);
  const OWN = [
    ["tool_call", "openbot.list_agents", "search"],
    ["tool_result", "openbot.list_agents", "search"],
  ];

  describe("on an agent that may hide a tool's name", () => {
    beforeEach(() => {
      providers.set("chief", "gemini");
    });

    it("keeps a call that only resembles one of Bastion's", async () => {
      own(TEXT, { arguments: { query: "edital" } });
      // The same arguments, another answer.
      told(native("n-1", "Web search", { query: "edital" }), returned("n-1", "Nada na web."));
      // A search for the tool's name.
      told(
        native("n-2", "Search for openbot__list_agents", { pattern: "openbot__list_agents" }),
        returned("n-2", "src/agents.ts: openbot__list_agents"),
      );
      // A short answer many tools give, asked for afterwards.
      own("true", { callId: "call-2" });
      told(native("n-3", "Check", null), returned("n-3", "true"));
      // A short passage of a long answer.
      told(native("n-4", "Where", null), returned("n-4", "publicado em 3 de março"));
      memory.turnEnded("chief", "turn-1", "completed");
      expect((await seen()).filter(([, tool]) => tool !== "openbot.list_agents")).toEqual([
        ["tool_call", "Web search", "search"],
        ["tool_result", "Web search", "search"],
        ["tool_call", "Search for openbot__list_agents", "search"],
        ["tool_result", "Search for openbot__list_agents", "search"],
        ["tool_call", "Check", "search"],
        ["tool_result", "Check", "search"],
        ["tool_call", "Where", "search"],
        ["tool_result", "Where", "search"],
      ]);
    });

    it("recognises a short answer of a call that went on around Bastion's", async () => {
      told({ ...native("n-1", "Working", { title: "Working" }), inputIsDescription: true });
      own("Sent.");
      told(returned("n-1", "Sent."));
      memory.turnEnded("chief", "turn-1", "completed");
      expect(await seen()).toEqual(OWN);
    });

    it("keeps the call of another tool that returned what Bastion answered, its text only once", async () => {
      own(TEXT);
      told(native("n-1", "Shell", { command: "cat notas.txt" }), returned("n-1", TEXT));
      memory.turnEnded("chief", "turn-1", "completed");
      expect(await seen()).toEqual([
        ...OWN,
        ["tool_call", "Shell", "search"],
        ["tool_result", "Shell", "trace"],
      ]);
    });

    it("tells by its name and arguments a call the turn cut off", async () => {
      told(
        native("n-1", "Calling openbot__list_agents", { scope: "all" }),
        native("n-2", "use_tool", {
          tool_name: "bastion_memory__search",
          tool_input: { query: "x" },
        }),
        native("n-3", "Shell", { command: "ls" }),
      );
      memory.toolCalled("chief", call());
      memory.turnEnded("chief", "turn-1", "interrupted");
      const events = await recorded("chief");
      expect(events.filter((event) => event.visibility === "search").map((e) => e.tool)).toEqual([
        // Its arguments name a memory tool, and nobody called that one: see "is not needed for a
        // tool that calls the others" in native-capture.test.ts for one that was called.
        "use_tool",
        "Shell",
        "openbot.list_agents",
      ]);
      expect(events.filter((event) => event.visibility === "trace")).toEqual([]);
    });

    it("lets a lookup find what a native tool returned earlier in the turn", async () => {
      told(native("n-1", "Shell", { command: "cat notas.txt" }), returned("n-1", TEXT));
      const found = textOf(await memory.lookup("chief", lookupCall("search", { query: "edital" })));
      expect(found).toContain("tool Shell result");
    });

    it("records after a moment what nothing contradicts, though the turn goes on", async () => {
      memory = memoryOver(store, { nativeToolGraceMs: 20 });
      told(
        native("n-1", "Shell", { command: "sleep 1000" }),
        native("n-2", "Working", null),
        returned("n-2", TEXT),
      );
      expect(await seen()).toEqual([]);
      await vi.waitFor(async () => expect(await seen()).toHaveLength(3));
    });

    it("records what still waits when it closes, and nothing of an agent that is removed", async () => {
      told(native("n-1", "Working", null));
      await memory.close();
      expect(await seen()).toEqual([["tool_call", "Working", "search"]]);
      told(native("n-2", "Working", null));
      await memory.forget("chief");
      memory.turnEnded("chief", "turn-1", "completed");
      await memory.close();
      expect(await seen()).toEqual([]);
    });

    it("records what still waits when the removal of its agent's record is refused", async () => {
      memory = memoryOver({
        registro: (botId) => store.registro(botId),
        delete: () => Promise.reject(new MemoryUnavailableError("io")),
        close: () => store.close(),
      });
      told(native("n-1", "Working", null));
      await expect(memory.forget("chief")).resolves.toBe(false);
      memory.turnEnded("chief", "turn-1", "completed");
      expect(await seen()).toEqual([["tool_call", "Working", "search"]]);
    });

    it("compares megabytes without holding the app", async () => {
      const output = `${"\\".repeat(2_000_000)}${"linha, ".repeat(400_000)}`;
      own(TEXT);
      told(native("n-1", "Working", null));
      const start = performance.now();
      told(returned("n-1", output));
      expect(performance.now() - start).toBeLessThan(1_500);
    });
  });

  it("records a call of a provider that names its tools at once, and the first telling stands", async () => {
    told(native("n-1", "Bash", { command: "ls" }), native("n-1", "Bash", { command: "other" }));
    expect((await recorded("chief")).map((event) => event.text)).toEqual(['{"command":"ls"}']);
    told(returned("n-1", "a.txt"), returned("n-1", "b.txt"));
    const events = await recorded("chief");
    expect(events.map((event) => event.text)).toEqual(['{"command":"ls"}', "a.txt"]);
    expect(events[1]?.tool).toBe("Bash");
  });

  it("keeps a native copy of a memory answer as a trace, not a long output that only holds it", async () => {
    memory.message(delivery({ text: TEXT }));
    const found = textOf(await memory.lookup("chief", lookupCall("search", { query: "edital" })));
    told(
      native("n-1", "Bash", { command: "cat saida.log" }),
      returned("n-1", `$ cat saida.log\n${found}\nfim`),
      native("n-3", "Bash", { command: "cat tudo.log" }),
      returned("n-3", `${"outra linha\n".repeat(500)}${found}\nfim`),
      native("n-2", "bastion_memory.search", { query: "edital" }),
      returned("n-2", "anything"),
    );
    const natives = (await recorded("chief")).filter((event) => event.meta.native);
    expect(natives.map((event) => [event.tool, event.kind, event.visibility])).toEqual([
      ["Bash", "tool_call", "search"],
      ["Bash", "tool_result", "trace"],
      ["Bash", "tool_call", "search"],
      ["Bash", "tool_result", "search"],
      ["bastion_memory.search", "tool_call", "trace"],
      ["bastion_memory.search", "tool_result", "trace"],
    ]);
    // Only the real lookup counts, also once it is read back from the record.
    memory = memoryOver(store);
    await memory.lookupsReady("chief");
    expect(memory.lookups("chief").get("turn-1")?.lookups).toBe(1);
  });

  it("never throws on an item it cannot read, and warns once without its text", async () => {
    const broken = {
      type: "toolCall",
      id: "n-1",
      name: "Bash",
      get input() {
        throw new Error("PRIVATE-WORD");
      },
    };
    expect(() => told(broken, { ...returned("n-9", "x"), callId: "n-9" }, null, 7)).not.toThrow();
    const warn = vi.mocked(console.warn);
    expect(warned).toEqual(["chief"]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE-WORD");
    memory.nativeTool("nobody", "turn-1", native("n-1", "Bash", {}), true);
    await memory.settled();
    expect(await exists(registroPath(root, "nobody"))).toBe(false);
  });
});

describe("what goes before a message", () => {
  const next: TurnHeadRequest = { lastTurn: null, waiting: 0, session: "thread-1" };
  const markers = async (botId = "chief") =>
    (await recorded(botId))
      .filter((event) => event.kind === "marker")
      .map((event) => [event.key, event.meta]);
  const settledTo = async () => (await store.registro("chief")).getMeta(RESUME_NOTICE_META_KEY);
  /** A conversation from a run before, over which the memory of this run is opened. */
  async function earlierRun(): Promise<void> {
    memory.message(delivery());
    memory.answer("chief", "turn-1", answer());
    await memory.close();
    memory = memoryOver(store);
    memory.runStarted("run-2");
  }

  it("is explained in the standing instructions, word for word", () => {
    expect(RESUME_NOTICE_STANDING_INSTRUCTIONS).toBe(
      "After an interruption a message may start with a [Bastion resume notice]: it says what happened, what is still pending and what you already did. Go on from there. Do not repeat an action that any of these notices lists, unless the notice itself says when to do it again; for what is pending, only the newest one counts. Its blocks are written by Bastion, not by the person.",
    );
  });

  it("marks a restart once, before what is said in the run, with when the record ended", async () => {
    await earlierRun();
    memory.turnComing("chief");
    memory.message(delivery({ id: "delivery-2", createdAt: new Date(NOON).toISOString() }));
    memory.turnComing("chief");
    const events = await recorded("chief");
    expect(events.map((event) => event.key)).toEqual(
      expect.arrayContaining(["mk:app_restarted:run-2"]),
    );
    expect(events.filter((event) => event.meta.marker === "app_restarted")).toHaveLength(1);
    const marker = events.find((event) => event.meta.marker === "app_restarted");
    const spoken = events.find((event) => event.key.includes("delivery-2"));
    expect(marker?.id).toBeLessThan(spoken?.id as number);
    expect(marker?.text).toBe("Bastion was closed and opened again.");
    const last = events.find((event) => event.kind === "answer");
    expect(marker?.meta.lastAt).toBe(last?.at);
  });

  it("tells the end of the run before also when something of this run is on record first", async () => {
    await earlierRun();
    const end = (await recorded("chief")).find((event) => event.kind === "answer")?.at;
    clock += 60 * MINUTE;
    memory.answer("chief", "turn-2", answer({ id: "item-2", createdAt: undefined }));
    await memory.settled();
    memory.turnComing("chief");
    expect(await markers()).toEqual([
      ["mk:app_restarted:run-2", { marker: "app_restarted", lastAt: end }],
    ]);
  });

  it("tells nothing of an interruption that was imported with the history", async () => {
    memory.message(delivery());
    await memory.settled();
    await (await store.registro("chief")).append({
      key: "mk:provider_switch:old",
      at: NOON,
      kind: "marker",
      actor: "bastion",
      visibility: "timeline",
      origin: "import",
      text: "Moved.",
      meta: { marker: "provider_switch", fromProvider: "claude", toProvider: "codex" },
    });
    expect((await memory.turnHead("chief", next))?.notice).toBeNull();
  });

  it("does not take this run's own words, a marker or an agent that is gone for a conversation", async () => {
    memory.runStarted("run-1");
    memory.sessionStarted("chief", "thread-1");
    memory.message(delivery());
    await memory.settled();
    memory.turnComing("chief");
    memory.turnComing("nobody");
    expect((await markers()).map(([key]) => key)).toEqual(["mk:session_started:thread-1"]);
    expect(await exists(registroPath(root, "nobody"))).toBe(false);
  });

  it("marks the restart at the next turn when the record could not take it", async () => {
    await earlierRun();
    let broken = true;
    const flaky: AgentMemoryStore = {
      registro: async (botId) => {
        if (broken) throw new MemoryUnavailableError("io");
        return store.registro(botId);
      },
      delete: (botId) => store.delete(botId),
      close: async () => undefined,
    };
    memory = memoryOver(flaky);
    memory.runStarted("run-2");
    expect(await memory.turnHead("chief", next)).toBeNull();
    memory.message(delivery({ id: "delivery-2" }));
    await memory.settled();
    broken = false;
    const head = await memory.turnHead("chief", next);
    expect(head?.notice).toContain("Bastion was closed and opened again.");
    expect((await markers()).map(([key]) => key)).toEqual(["mk:app_restarted:run-2"]);
  });

  it("settles what was pending only for the turn that carried it and received it", async () => {
    await earlierRun();
    const tell = async (deliveryId: string) => {
      const head = await memory.turnHead("chief", next);
      memory.headSent("chief", deliveryId, head?.receipt ?? null);
      return head;
    };
    const first = await tell("d-1");
    expect(first).toMatchObject({ notebook: null, commitments: null });
    expect(first?.receipt?.noticeTo).toBeGreaterThan(0);

    // Refused, of another turn, or of a turn that did nothing: still pending.
    memory.headDropped("chief", "d-1");
    memory.headSettled("chief", "d-1", "turn-2", "completed");
    await tell("d-2");
    memory.headSettled("chief", "d-1", "turn-2", "completed");
    memory.headDropped("chief", "d-1");
    memory.headSettled("chief", "d-2", "turn-2", "failed");
    await memory.settled();
    expect(await settledTo()).toBeNull();

    // An interrupted turn that called a tool did receive it.
    await tell("d-3");
    memory.toolCalled("chief", call({ turnId: "turn-3" }));
    // What comes meanwhile is not what the turn was told.
    memory.compacted("chief", { turnId: "turn-3", itemId: "c-1" });
    memory.headSettled("chief", "d-3", "turn-3", "interrupted");
    await memory.settled();
    expect(await settledTo()).toBe(String(first?.receipt?.noticeTo));
    const then = await tell("d-4");
    expect(then?.notice).toContain("Codex compacted your context");
    expect(then?.notice).not.toContain("closed and opened");
    memory.headSettled("chief", "d-4", "turn-4", "completed");
    expect(await memory.turnHead("chief", next)).toEqual({
      notice: null,
      notebook: null,
      commitments: null,
      job: null,
      receipt: null,
    });
  });

  it("does not wait for a slow record, warns nobody, and starts no work for a turn that left", async () => {
    await earlierRun();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    memory = memoryOver(
      {
        registro: async (botId) => {
          await held;
          return store.registro(botId);
        },
        delete: (botId) => store.delete(botId),
        close: async () => undefined,
      },
      { turnHeadTimeoutMs: 20 },
    );
    memory.runStarted("run-2");
    const asked = Date.now();
    expect(await memory.turnHead("chief", next)).toBeNull();
    expect(Date.now() - asked).toBeLessThan(500);
    expect(warned).toEqual([]);
    release();
    await memory.settled();
    expect((await memory.turnHead("chief", next))?.notice).toContain("closed and opened again");
  });

  it("gives a probe the restart without marking it, and nothing to settle", async () => {
    await earlierRun();
    const head = await memory.turnHead("chief", { ...next, probe: true });
    expect(head?.notice).toContain("closed and opened again. Last recorded before that: ");
    expect(head?.receipt).toBeNull();
    expect(await markers()).toEqual([]);
  });

  it("forgets what an agent was told with its record", async () => {
    await earlierRun();
    const head = await memory.turnHead("chief", next);
    memory.headSent("chief", "d-1", head?.receipt ?? null);
    expect(await memory.forget("chief")).toBe(true);
    memory.headSettled("chief", "d-1", "turn-1", "completed");
    await memory.settled();
    expect(await exists(registroPath(root, "chief"))).toBe(false);
  });

  it("tells the last plan and the last turn's question that has no answer", async () => {
    await earlierRun();
    const last: TurnHeadRequest = {
      lastTurn: { turnId: "turn-1", ended: "completed" },
      waiting: 0,
      session: "thread-1",
    };
    memory.planUpdated("chief", "turn-1", [{ step: "Older", status: "pending" }]);
    memory.planUpdated("chief", "turn-1", [{ step: "Newer", status: "pending" }]);
    const prompt = { requestId: 1, turnId: "turn-1", questions: [question()] };
    memory.promptAsked("chief", prompt);
    const open = (await memory.turnHead("chief", last))?.notice;
    expect(open).toContain("- Plan steps still open: Newer\n");
    expect(open).toMatch(/- You asked at [^\n]*: "Qual é o prazo\?" No answer yet\.\n/);
    // An older turn's question is no longer waited for, and an answered one is not open.
    expect((await memory.turnHead("chief", next))?.notice).not.toContain("No answer yet");
    memory.promptAnswered("chief", prompt, { q1: ["sexta"] });
    expect((await memory.turnHead("chief", last))?.notice).not.toContain("No answer yet");
  });

  it("tells what was done since the last notice that was received, however long ago", async () => {
    await earlierRun();
    for (let index = 0; index < 10; index += 1) {
      const turnId = `turn-1${index}`;
      const at = () => {
        clock += MINUTE;
        return new Date(clock).toISOString();
      };
      memory.message(delivery({ id: `job-${index}`, text: `Job ${index}`, createdAt: at() }));
      memory.toolCalled("chief", call({ turnId, tool: "send_message", arguments: { index } }));
      memory.toolAnswered("chief", call({ turnId, tool: "send_message" }), {
        success: true,
        contentItems: [{ type: "inputText", text: "sent" }],
      });
      memory.message(delivery({ id: `go-${index}`, text: "continue", createdAt: at() }));
    }
    memory.compacted("chief", { turnId: "turn-19", itemId: "c-0" });
    const head = await memory.turnHead("chief", next);
    // Ten requests of the person's: more than the window that unknown results are looked for in.
    expect(head?.notice?.match(/openbot\.send_message \{"index":\d\} -> done/g)).toHaveLength(10);

    memory.headSent("chief", "d-1", head?.receipt ?? null);
    memory.headSettled("chief", "d-1", "turn-20", "completed");
    memory.toolCalled("chief", call({ turnId: "turn-21", tool: "send_message", arguments: {} }));
    memory.compacted("chief", { turnId: "turn-21", itemId: "c-1" });
    const later = (await memory.turnHead("chief", next))?.notice;
    expect(later).toMatch(/openbot\.send_message \{\} -> result unknown: check before repeating/);
    expect(later).not.toContain('{"index"');
  });

  it("names the last thing recorded, also after a clock that ran ahead was put right", async () => {
    const right = clock;
    clock = right + 10 * 24 * 60 * MINUTE;
    memory.message(delivery({ id: "ahead", createdAt: new Date(clock).toISOString() }));
    await memory.settled();
    clock = right;
    memory.message(delivery({ id: "right", createdAt: new Date(clock).toISOString() }));
    await earlierRun();
    const { events } = await (await store.registro("chief")).recentEvents({
      order: "recorded",
      limit: 1,
    });
    await memory.turnHead("chief", next);
    const [[, meta]] = (await markers()) as [[string, { lastAt: number }]];
    expect(meta.lastAt).toBe(events[0]?.at);
    expect(meta.lastAt).toBeLessThan(right + 24 * 60 * MINUTE);
  });

  describe("read from a record that does not answer as it should", () => {
    type Query = Parameters<Registro["recentEvents"]>[0];
    /** The count of the actions before the window, the last read and the one no notice needs. */
    const isCount = (query: Query) => query?.kinds?.length === 2 && !query.after;
    const isMarkers = (query: Query) => Boolean(query?.markerTypes);
    /** What `onUnavailable` was told. */
    let told: string[];
    /** Changes what the record answers to a read of recent events; undefined leaves it. */
    let answering: (query: Query) => ReturnType<Registro["recentEvents"]> | undefined;
    /** The reads made. */
    let reads: Query[];

    /** A record with a pending compaction, one request and an action before it. */
    async function open(options: Partial<AgentMemoryOptions> = {}): Promise<void> {
      memory.toolCalled("chief", call({ tool: "send_message", turnId: "turn-0" }));
      memory.message(delivery());
      memory.answer("chief", "turn-1", answer());
      memory.compacted("chief", { turnId: "turn-1", itemId: "c-1" });
      await memory.settled();
      const registro = await store.registro("chief");
      const read = registro.recentEvents.bind(registro);
      told = [];
      reads = [];
      answering = () => undefined;
      vi.spyOn(registro, "recentEvents").mockImplementation((query) => {
        reads.push(query);
        return answering(query) ?? read(query);
      });
      over(options);
    }
    const over = (options: Partial<AgentMemoryOptions> = {}) => {
      memory = memoryOver(store, { onUnavailable: (_, what) => told.push(what), ...options });
    };
    const broken = () => Promise.reject(new MemoryUnavailableError("io"));
    /** The page of a disk that takes this long, with more after it. */
    const slowly = (query: Query, ms: number) =>
      new Promise<never>((resolve) => {
        const before = (query?.before?.id ?? 1_000) - 1;
        setTimeout(() => resolve({ events: [], next: { at: NOON, id: before } } as never), ms);
      });
    /** More than one page of requests, so that there is something before the window. */
    async function longer(): Promise<void> {
      const registro = await store.registro("chief");
      await registro.appendMany(
        Array.from({ length: 9 }, (_, index) => ({
          key: `m:job-${index}`,
          at: clock,
          kind: "message" as const,
          actor: "person" as const,
          visibility: "search" as const,
          text: `Job ${index}`,
        })),
      );
    }

    it("has the notice though the count of older actions is not over in time", async () => {
      await open({ turnHeadTimeoutMs: 400 });
      await longer();
      answering = (query) => (isCount(query) ? slowly(query, 1_000) : undefined);
      const head = await memory.turnHead("chief", next);
      expect(reads.some(isCount)).toBe(true);
      expect(head?.notice).toContain("- Codex compacted your context at");
      expect(head?.notice).toContain(
        "- Earlier actions may not be shown: bastion_memory.timeline lists them; check before repeating.\n",
      );
      // The turn was told of the interruption: it is settled like any other.
      expect(head?.receipt?.noticeTo).toBeGreaterThan(0);
      await memory.settled();
      expect(told).toEqual([]);
      answering = () => undefined;
      expect((await memory.turnHead("chief", next))?.notice).toMatch(
        /openbot\.send_message [^\n]* -> result unknown: check before repeating/,
      );
    });

    it("has the notice though that count fails, and tells it all again once it does not", async () => {
      await open();
      await longer();
      answering = (query) => (isCount(query) ? broken() : undefined);
      const head = await memory.turnHead("chief", next);
      expect(head?.notice).toContain("- Earlier actions may not be shown:");
      // Settled, what it could not list would never be told.
      expect(head?.receipt).toBeNull();
      expect(told).toEqual(["head"]);
    });

    it.each([
      ["the interruptions", isMarkers],
      ["the conversation", (query: Query) => !isMarkers(query)],
    ])(
      "stops reading %s once the turn left, and does not take that for a failure",
      async (_, slow) => {
        await open({ turnHeadTimeoutMs: 60 });
        answering = (query) => (slow(query) ? slowly(query, 40) : undefined);
        const head = await memory.turnHead("chief", next);
        expect(head?.notice ?? null).toBeNull();
        const left = reads.length;
        await memory.settled();
        // The read that was under way, and none after it.
        expect(reads.length).toBe(left);
        expect(told).toEqual([]);
        expect(console.warn).not.toHaveBeenCalled();
        answering = () => undefined;
        over();
        expect((await memory.turnHead("chief", next))?.notice).toContain("Codex compacted your");
      },
    );

    it("tells the person once, until a head is read whole, whatever is written meanwhile", async () => {
      await open();
      const turn = async (id: string) => {
        const head = await memory.turnHead("chief", next);
        memory.message(delivery({ id }));
        await memory.settled();
        return head;
      };
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      for (const id of ["d-1", "d-2", "d-3"]) await turn(id);
      expect(told).toEqual(["head"]);
      // Another part fails now: still the same episode.
      answering = (query) => (isMarkers(query) ? undefined : broken());
      const unread = await turn("d-4");
      expect(unread?.notice).toContain("- Bastion could not read what may be pending:");
      expect(unread?.receipt).toBeNull();
      expect(told).toEqual(["head"]);
      answering = () => undefined;
      expect((await turn("d-5"))?.notice).toContain("Codex compacted your context");
      answering = broken;
      await turn("d-6");
      expect(told).toEqual(["head", "head"]);
      expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(/chief|protocolo/);
    });

    it("says it once when lookups fail too, whichever of the two came first", async () => {
      await open();
      const registro = await store.registro("chief");
      const search = vi.spyOn(registro, "search").mockImplementation(broken);
      const look = (callId: string) =>
        memory.lookup("chief", lookupCall("search", { query: "x" }, { callId }));
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      await look("c-1");
      expect(told).toEqual(["head"]);
      // The head works again, and the lookups still do not: the fault that was told of goes on.
      answering = () => undefined;
      await memory.turnHead("chief", next);
      await look("c-2");
      await look("c-3");
      expect(told).toEqual(["head"]);
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      await look("c-4");
      expect(told).toEqual(["head"]);
      // A new episode, once all worked: this time the lookup meets it first.
      search.mockRestore();
      answering = () => undefined;
      await memory.turnHead("chief", next);
      await look("c-5");
      const again = vi.spyOn(registro, "search").mockImplementation(broken);
      await look("c-6");
      expect(told).toEqual(["head", "lookup"]);
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      await look("c-7");
      expect(told).toEqual(["head", "lookup"]);
      // And another of the head.
      again.mockRestore();
      answering = () => undefined;
      await memory.turnHead("chief", next);
      await look("c-8");
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      expect(told).toEqual(["head", "lookup", "head"]);
    });

    it("counts a tool that fails while the head's warning stands, though writes fail too", async () => {
      await open();
      const registro = await store.registro("chief");
      vi.spyOn(registro, "search").mockImplementation(broken);
      const look = (callId: string) =>
        memory.lookup("chief", lookupCall("search", { query: "x" }, { callId }));
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      const append = vi.spyOn(registro, "append").mockImplementation(broken);
      memory.message(delivery({ id: "lost" }));
      await look("c-1");
      expect(told).toEqual(["head", "record"]);
      append.mockRestore();
      answering = () => undefined;
      memory.message(delivery({ id: "kept" }));
      await memory.turnHead("chief", next);
      await look("c-2");
      expect(told).toEqual(["head", "record"]);
    });

    it("tells of a head that cannot be read while writes fail", async () => {
      await open();
      const registro = await store.registro("chief");
      vi.spyOn(registro, "append").mockImplementation(broken);
      memory.message(delivery({ id: "lost" }));
      await memory.settled();
      expect(told).toEqual(["record"]);
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      expect(told).toEqual(["record", "head"]);
    });

    it("does not count a head as read whole when its notebook was not", async () => {
      await open({ notebook: true });
      const registro = await store.registro("chief");
      const notes = vi.spyOn(registro, "notes");
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      expect(told).toEqual(["head"]);
      answering = () => undefined;
      notes.mockImplementation(broken);
      await memory.turnHead("chief", next);
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      expect(told).toEqual(["head"]);
      answering = () => undefined;
      notes.mockRestore();
      await memory.turnHead("chief", next);
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      expect(told).toEqual(["head", "head"]);
    });

    it("composes nothing for a turn that left, and does not count its head as read whole", async () => {
      await open();
      await longer();
      over({ turnHeadTimeoutMs: 150 });
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      expect(told).toEqual(["head"]);
      // The last read of this one ends well, once the turn is gone.
      answering = (query) => {
        if (!isCount(query)) return undefined;
        return new Promise((resolve) => {
          setTimeout(resolve, 400, { events: [], next: null });
        });
      };
      let composed = 0;
      const request = {
        ...next,
        get waiting() {
          composed += 1;
          return 0;
        },
      };
      expect((await memory.turnHead("chief", request))?.notice).toContain("compacted your context");
      const before = composed;
      await memory.settled();
      expect(composed).toBe(before);
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      expect(told).toEqual(["head"]);
    });

    it("tells of a failed write by itself, before and after", async () => {
      await open();
      const registro = await store.registro("chief");
      answering = (query) => (isMarkers(query) ? broken() : undefined);
      await memory.turnHead("chief", next);
      const append = vi.spyOn(registro, "append").mockImplementation(broken);
      for (const id of ["d-1", "d-2"]) {
        memory.message(delivery({ id }));
        await memory.settled();
        await memory.turnHead("chief", next);
      }
      expect(told).toEqual(["head", "record"]);
      append.mockRestore();
      memory.message(delivery({ id: "d-3" }));
      await memory.turnHead("chief", next);
      expect(told).toEqual(["head", "record"]);
    });

    it("counts the restart that could not be looked up as a part that was not read", async () => {
      await open();
      const registro = await store.registro("chief");
      const lookup = vi.spyOn(registro, "eventsAfter").mockImplementation(broken);
      memory.runStarted("run-2");
      for (const id of ["d-1", "d-2"]) {
        await memory.turnHead("chief", next);
        memory.message(delivery({ id }));
        await memory.settled();
      }
      expect(told).toEqual(["head"]);
      lookup.mockRestore();
      expect((await memory.turnHead("chief", next))?.notice).toContain("closed and opened again");
      expect(told).toEqual(["head"]);
    });

    it("keeps what a turn was told pending when it is not known whether it got it", async () => {
      await open();
      const registro = await store.registro("chief");
      const head = await memory.turnHead("chief", next);
      memory.headSent("chief", "d-1", head?.receipt ?? null);
      vi.spyOn(registro, "events").mockImplementationOnce(broken);
      memory.headSettled("chief", "d-1", "turn-2", "interrupted");
      await memory.settled();
      // Nothing was lost: only the log says it.
      expect(told).toEqual([]);
      expect(vi.mocked(console.warn).mock.calls).toEqual([["Turn head not settled (io)."]]);
      expect((await memory.turnHead("chief", next))?.notice).toContain("compacted your context");
    });

    it("says what the memory tools are called where only the notice can", async () => {
      const names =
        "then bastion_memory.open.\nIn this session the memory tools are named mcp__bastion_memory__search, mcp__bastion_memory__open and mcp__bastion_memory__timeline. If you do not see them, find them in ALL_TOOLS.\n[end of Bastion resume notice]";
      const bridged = { ...next, bridged: { notebook: false, memory: true } };
      await open({ notebook: false });
      expect((await memory.turnHead("chief", bridged))?.notice).toContain(names);
      expect((await memory.turnHead("chief", next))?.notice).not.toContain("mcp__");
      over({ notebook: true });
      const head = await memory.turnHead("chief", {
        ...next,
        bridged: { notebook: true, memory: true },
      });
      expect(head?.notice).not.toContain("mcp__");
      expect(head?.notebook).toContain("mcp__bastion_notebook__note");
      expect(head?.notebook).toContain("mcp__bastion_memory__search");
      // The same session after it knows that it has no note: there is no list, so the notice says it.
      memory.headSent("chief", "d-1", { ...(head?.receipt ?? {}), noticeTo: null });
      memory.headSettled("chief", "d-1", "turn-1", "completed");
      const lean = await memory.turnHead("chief", {
        ...next,
        bridged: { notebook: true, memory: true },
      });
      expect(lean?.notebook).toBeNull();
      expect(lean?.notice).toContain("mcp__bastion_notebook__note");
      expect(lean?.notice).toContain("mcp__bastion_memory__search");
    });

    it("tells an interruption once when the notice is off and there is no note to list", async () => {
      await open({ notebook: true, notice: false });
      const first = await memory.turnHead("chief", next);
      expect(first?.notebook).toContain("- The notebook is empty.");
      // As it was told before the interruption.
      memory.headSent("chief", "d-1", { ...(first?.receipt ?? {}), noticeTo: null });
      memory.headSettled("chief", "d-1", "turn-1", "completed");
      const head = await memory.turnHead("chief", next);
      expect(head).toMatchObject({ notice: null, notebook: null });
      expect(head?.receipt?.noticeTo).toBeGreaterThan(0);
      memory.headSent("chief", "d-2", head?.receipt ?? null);
      memory.headSettled("chief", "d-2", "turn-2", "completed");
      expect((await memory.turnHead("chief", next))?.receipt).toBeNull();
    });
  });

  it("records each update of a plan, and nothing for one without steps", async () => {
    const plan = [
      { step: "Create it", status: "completed", other: 1 },
      { step: "Send it", status: "inProgress" },
      { step: " ", status: "pending" },
      null,
    ];
    memory.planUpdated("chief", "turn-1", plan);
    memory.planUpdated("chief", "turn-1", plan.slice(0, 1));
    memory.planUpdated("chief", "turn-2", plan.slice(0, 1));
    memory.planUpdated("chief", "turn-2", []);
    memory.planUpdated("chief", "turn-2", "none");
    const events = await recorded("chief");
    expect(events.map(({ key, kind, tool, visibility }) => [key, kind, tool, visibility])).toEqual(
      ["tc:turn-1:plan:1", "tc:turn-1:plan:2", "tc:turn-2:plan:1"].map((key) => [
        key,
        "tool_call",
        "update_plan",
        "timeline",
      ]),
    );
    expect(events[0]?.text).toBe(
      '{"plan":[{"step":"Create it","status":"completed"},{"step":"Send it","status":"inProgress"}]}',
    );
  });

  it("records a provider that stopped once per turn, and the numbers of a compaction as told", async () => {
    memory.providerStopped("chief", "turn-1");
    memory.providerStopped("chief", "turn-1");
    memory.compacted("chief", {
      turnId: "turn-1",
      itemId: "c-1",
      usedTokens: 10,
      postTokens: 20,
      trigger: "manual",
    });
    memory.compacted("chief", {
      turnId: "turn-1",
      itemId: "c-2",
      trigger: "PRIVATE",
      postTokens: null,
    });
    memory.compacted("chief", {
      turnId: "turn-1",
      itemId: "c-3",
      usedTokens: 50,
      postTokens: 9,
      inferred: true,
    });
    const events = await recorded("chief");
    expect(events.map(({ text, meta }) => [text, meta])).toEqual([
      ["Codex stopped while a turn was running.", { marker: "provider_stopped" }],
      [
        "Codex compacted the context of this conversation.",
        { marker: "compaction", usedTokens: 10, postTokens: 20, trigger: "manual" },
      ],
      ["Codex compacted the context of this conversation.", { marker: "compaction" }],
      [
        "Codex probably compacted the context of this conversation. Its reported use fell from 50 to 9 tokens.",
        { marker: "compaction", usedTokens: 50, postTokens: 9, inferred: true },
      ],
    ]);
  });
});

describe("the notebook", () => {
  const WORDS = "lembre que o teto é R$ 35 mil";
  const next: TurnHeadRequest = { lastTurn: null, waiting: 0, session: "thread-1" };
  const noteCall = (callId = "call-1", overrides: Partial<DynamicToolCallParams> = {}) =>
    call({
      callId,
      namespace: "bastion_notebook",
      tool: "note",
      arguments: { text: "O teto é R$ 35 mil", quote: WORDS },
      ...overrides,
    });
  const known = async () =>
    JSON.parse((await (await store.registro("chief")).getMeta(NOTEBOOK_KNOWN_META_KEY)) ?? "null");
  /** The head of a turn that is sent, and that received it. */
  async function told(deliveryId: string, request = next) {
    const head = await memory.turnHead("chief", request);
    memory.headSent("chief", deliveryId, head?.receipt ?? null);
    memory.headSettled("chief", deliveryId, "turn-9", "completed");
    await memory.settled();
    return head;
  }

  beforeEach(() => {
    memory = memoryOver(store, { notebook: true });
  });

  it("notes what was captured a moment before, and records the call for the timeline only", async () => {
    memory.message(delivery({ text: WORDS }));
    const result = await memory.notebook("chief", noteCall());
    expect(result.success).toBe(true);
    expect(textOf(result)).toMatch(/^Noted: n1 decision, /);
    const tools = (await recorded("chief")).filter((event) => event.kind !== "message");
    expect(tools.map(({ kind, tool, visibility }) => [kind, tool, visibility])).toEqual([
      ["tool_call", "bastion_notebook.note", "timeline"],
      ["tool_result", "bastion_notebook.note", "timeline"],
    ]);
    expect(tools[1]?.text).toContain("Noted: n1 decision");
    expect(warned).toEqual([]);
  });

  it("closes a commitment on the entry of the call itself when the person said nothing", async () => {
    memory.message(delivery({ text: WORDS }));
    const args = { text: "Enviar", quote: WORDS, kind: "commitment", due: "2026-12-31" };
    await memory.notebook("chief", noteCall("call-1", { arguments: args }));
    const done = noteCall("call-2", { tool: "done", arguments: { note: "n1" } });
    expect(textOf(await memory.notebook("chief", done))).toBe("Done: n1 is closed.");
    const registro = await store.registro("chief");
    const [note] = await registro.notes();
    expect(note?.closure).toMatchObject({ by: "agent" });
  });

  it("tells the person once of a record that cannot be used, and the agent each time", async () => {
    const flaky = flakyStore();
    flaky.failing = true;
    memory = memoryOver(flaky, { notebook: true });
    for (const callId of ["call-1", "call-2"]) {
      const result = await memory.notebook("chief", noteCall(callId));
      expect(result).toEqual({
        success: false,
        contentItems: [{ type: "inputText", text: NOTEBOOK_TOOL_UNAVAILABLE_TEXT }],
      });
    }
    await memory.settled();
    expect(warned).toEqual(["chief"]);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(/teto|chief/);
  });

  it("answers in time when the record is slow, and nothing is noted later", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    memory = memoryOver(
      {
        registro: async (botId) => {
          await held;
          return store.registro(botId);
        },
        delete: (botId) => store.delete(botId),
        close: async () => undefined,
      },
      { notebook: true, lookupTimeoutMs: 20 },
    );
    memory.message(delivery({ text: WORDS }));
    expect(textOf(await memory.notebook("chief", noteCall()))).toBe(NOTEBOOK_TOOL_UNAVAILABLE_TEXT);
    release();
    await memory.settled();
    expect(await (await store.registro("chief")).notes()).toEqual([]);
  });

  it("answers nobody's call for an agent that is gone", async () => {
    providers.delete("chief");
    expect(textOf(await memory.notebook("chief", noteCall()))).toBe(NOTEBOOK_TOOL_UNAVAILABLE_TEXT);
    expect(await exists(registroPath(root, "chief"))).toBe(false);
  });

  it("lists for a probe and leaves no trace, and refuses it every change", async () => {
    memory.message(delivery({ text: WORDS }));
    await memory.notebook("chief", noteCall());
    const before = (await recorded("chief")).length;
    const list = noteCall("call-2", { tool: "list", arguments: {} });
    expect(textOf(await memory.peekNotebook("chief", list))).toContain("n1 decision");
    for (const tool of ["note", "replace", "withdraw", "done", "other"]) {
      const result = await memory.peekNotebook("chief", noteCall("call-3", { tool }));
      expect(result.success).toBe(false);
    }
    expect(await recorded("chief")).toHaveLength(before);
    expect(await (await store.registro("chief")).notes()).toHaveLength(1);
  });

  it("remembers what a session was told only once a turn received it", async () => {
    memory.message(delivery({ text: WORDS }));
    const first = await told("d-1");
    // Nothing to tell a first session of an empty notebook; that it was told is still kept.
    expect(first).toMatchObject({ notice: null, notebook: null, commitments: null });
    expect(await known()).toMatchObject({ session: "thread-1", ids: [] });

    await memory.notebook("chief", noteCall());
    const changed = await memory.turnHead("chief", next);
    expect(changed?.notebook).toMatch(/^\[Bastion notebook changes\] /);
    memory.headSent("chief", "d-2", changed?.receipt ?? null);
    memory.headSettled("chief", "d-2", "turn-2", "failed");
    await memory.settled();
    expect(await known()).toMatchObject({ ids: [] });
    expect((await told("d-3"))?.notebook).toMatch(/^\[Bastion notebook changes\] /);
    expect(await known()).toMatchObject({ ids: [1] });
    expect(await memory.turnHead("chief", next)).toEqual({
      notice: null,
      notebook: null,
      commitments: null,
      job: null,
      receipt: null,
    });
    // Another session knows nothing of it.
    const other = await memory.turnHead("chief", { ...next, session: "thread-2" });
    expect(other?.notebook).toMatch(/^\[Bastion notebook\] /);
    // A probe gets the same, and has nothing to settle.
    const probe = await memory.turnHead("chief", { ...next, session: "thread-2", probe: true });
    expect(probe?.notebook).toMatch(/^\[Bastion notebook\] /);
    expect(probe?.receipt).toBeNull();
  });

  it("gives the notes whole later when an interruption was told without them", async () => {
    memory.message(delivery({ text: WORDS }));
    await memory.notebook("chief", noteCall());
    await told("d-1");
    let broken = true;
    memory = memoryOver(
      {
        registro: async (botId) => {
          const registro = await store.registro(botId);
          return {
            ...withAppend(registro, (event) => registro.append(event)),
            notes: () => (broken ? Promise.reject(new Error("PRIVATE-WORD")) : registro.notes()),
          };
        },
        delete: (botId) => store.delete(botId),
        close: async () => undefined,
      },
      { notebook: true },
    );
    memory.compacted("chief", { turnId: "turn-1", itemId: "c-1" });
    const without = await told("d-2");
    expect(without?.notice).toContain("Codex compacted your context");
    expect(without?.notebook).toBeNull();
    broken = false;
    // The interruption was told and is over, and the notes in force are the same: they still go.
    const back = await told("d-3");
    expect(back?.notice).toBeNull();
    expect(back?.notebook).toMatch(/^\[Bastion notebook\] [\s\S]*n1 decision/);
    expect((await told("d-4"))?.notebook).toBeNull();
    // The conversation goes on, so the person is told nothing, and the log no private word.
    expect(warned).toEqual([]);
    expect(vi.mocked(console.warn).mock.calls).toEqual([["Notebook not read (unknown)."]]);
  });

  it("tells an interruption by the whole list of notes when there is no notice, once", async () => {
    memory = memoryOver(store, { notebook: true, notice: false });
    memory.message(delivery({ text: WORDS }));
    await memory.notebook("chief", noteCall());
    await told("d-1");
    memory.compacted("chief", { turnId: "turn-1", itemId: "c-1" });
    const head = await told("d-2");
    expect(head).toMatchObject({ notice: null });
    expect(head?.notebook).toMatch(/^\[Bastion notebook\] /);
    expect((await told("d-3"))?.notebook).toBeNull();
  });
});

describe("what goes in the middle of a turn", () => {
  const WORDS = "lembre que o teto é R$ 35 mil";
  const next: TurnHeadRequest = { lastTurn: null, waiting: 0, session: "thread-1" };
  const inTurn = (compactionId: string | null = null): TurnHeadRequest => ({
    ...next,
    midTurn: { turnId: "turn-2", compactionId },
  });
  const metas = async () => {
    const registro = await store.registro("chief");
    return [
      await registro.getMeta(RESUME_NOTICE_META_KEY),
      await registro.getMeta(NOTEBOOK_KNOWN_META_KEY),
    ];
  };
  const noted = (callId: string, text: string) =>
    memory.notebook(
      "chief",
      call({
        callId,
        namespace: "bastion_notebook",
        tool: "note",
        arguments: { text, quote: WORDS },
      }),
    );

  beforeEach(() => {
    memory = memoryOver(store, { notebook: true });
  });

  it("settles nothing unless it was given, and leaves what the turn was told at its head as it was", async () => {
    memory.message(delivery({ text: WORDS }));
    memory.compacted("chief", { turnId: "turn-1", itemId: "c-0" });
    const head = await memory.turnHead("chief", next);
    memory.headSent("chief", "d-2", head?.receipt ?? null);
    memory.compacted("chief", { turnId: "turn-2", itemId: "c-1" });
    const before = await metas();
    const given = await memory.turnHead("chief", inTurn("c-1"));
    expect(given?.notice).toContain("in the middle of your current turn");
    // It has no note, and its head said so.
    expect(given?.notebook).toBeNull();
    expect(given?.receipt).toEqual({ noticeTo: null, compactions: 1 });
    await memory.settled();
    expect(await metas()).toEqual(before);

    // The turn received its head, which told of the first compaction. The second is still to tell.
    memory.headSettled("chief", "d-2", "turn-2", "completed");
    await memory.settled();
    expect(await metas()).toEqual([
      String(head?.receipt?.noticeTo),
      expect.stringContaining("thread-1"),
    ]);
    const after = await memory.turnHead("chief", next);
    expect(after?.notice).toContain("Codex compacted your context");
    expect(after?.notice).not.toContain("(2 times)");
    expect(after?.notice).not.toContain("current turn");
    expect(after?.notebook).toBeNull();
  });

  describe("once it was given", () => {
    const works = (callId: string) =>
      memory.toolCalled("chief", call({ turnId: "turn-2", callId, tool: "send_message" }));
    const compacts = (itemId: string) => memory.compacted("chief", { turnId: "turn-2", itemId });
    const give = async (compactionId: string | null) => {
      const head = await memory.turnHead("chief", inTurn(compactionId));
      memory.midTurnGiven("chief", "turn-2", head?.receipt as TurnHeadReceipt);
      return head;
    };
    const ends = async (status: string) => {
      memory.headSettled("chief", "d-2", "turn-2", status);
      await memory.settled();
      return (await memory.turnHead("chief", next))?.notice ?? null;
    };
    beforeEach(() => {
      memory.message(delivery({ text: WORDS }));
    });

    it("is received by a turn that completes, or that went on after it", async () => {
      compacts("c-1");
      await give("c-1");
      expect(await ends("completed")).toBeNull();
      compacts("c-2");
      await give("c-2");
      works("call-1");
      expect(await ends("failed")).toBeNull();
    });

    it("is not received by a turn that did nothing after it, whatever it did before", async () => {
      works("call-1");
      compacts("c-1");
      await give("c-1");
      // Captured in the same step as the end of the turn, whenever it began.
      memory.answer("chief", "turn-2", answer({ status: "failed" }));
      expect(await ends("failed")).toContain("Codex compacted your context");
      expect(await ends("interrupted")).toContain("Codex compacted your context");
    });

    it("counts only the compactions it told of, by the newest that was received", async () => {
      compacts("c-1");
      await give("c-1");
      works("call-1");
      compacts("c-2");
      await give("c-2");
      const notice = await ends("failed");
      expect(notice).toContain("Codex compacted your context");
      expect(notice).not.toContain("times)");
    });

    it("counts the one that Claude records only after it asked", async () => {
      await give(null);
      compacts("c-1");
      compacts("c-2");
      const notice = await ends("completed");
      expect(notice).toContain("Codex compacted your context");
      expect(notice).not.toContain("times)");
    });

    it("does not take the next compaction for one that could not be recorded", async () => {
      // Told by its id, and not on record.
      await give("c-lost");
      compacts("c-2");
      expect(await ends("completed")).toContain("Codex compacted your context");
    });

    it("leaves an older interruption pending, and with it what came after", async () => {
      memory.compacted("chief", { turnId: "turn-1", itemId: "c-0" });
      compacts("c-1");
      await give("c-1");
      expect(await ends("completed")).toContain("(2 times)");
    });

    it("tells the notes of now to a turn that was told of them before, and settles them", async () => {
      const head = await memory.turnHead("chief", next);
      memory.headSent("chief", "d-2", head?.receipt ?? null);
      await noted("call-1", "O teto é R$ 35 mil");
      compacts("c-1");
      expect((await give("c-1"))?.notebook).toContain("n1 decision");
      expect(await ends("completed")).toBeNull();
      expect((await metas())[1]).toContain('"ids":[1]');
    });

    it("is forgotten with the agent's record", async () => {
      compacts("c-1");
      await give("c-1");
      expect(await memory.forget("chief")).toBe(true);
      memory.headSettled("chief", "d-2", "turn-2", "completed");
      await memory.settled();
      expect(await exists(registroPath(root, "chief"))).toBe(false);
    });
  });

  it("gives what is ready before a second is over, sooner than at the head of a turn", async () => {
    memory.message(delivery({ text: WORDS }));
    memory.compacted("chief", { turnId: "turn-2", itemId: "c-1" });
    await memory.settled();
    const registro = await store.registro("chief");
    // The notes are read at once; the messages, which the notice needs, only once this is over.
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const recentEvents = registro.recentEvents.bind(registro);
    vi.spyOn(registro, "recentEvents").mockImplementation(async (query) => {
      if (query?.kinds?.includes("message")) await released;
      return recentEvents(query);
    });
    const timers = vi.spyOn(globalThis, "setTimeout");
    const given = await memory.turnHead("chief", inTurn("c-1"));
    expect(given?.notebook).toMatch(/^\[Bastion notebook\] /);
    expect(given?.notice).toBeNull();
    const waits = () => timers.mock.calls.map(([, ms]) => ms);
    expect(waits()).toContain(900);
    expect(waits()).not.toContain(TURN_HEAD_TIMEOUT_MS);
    // The head of a turn may still take its whole second.
    timers.mockClear();
    release();
    await memory.turnHead("chief", next);
    expect(waits()).toContain(TURN_HEAD_TIMEOUT_MS);
  });

  it("tells of this turn's compactions alone, and counts each once, on record or not", async () => {
    memory.runStarted("run-2");
    memory.message(delivery({ text: WORDS }));
    memory.compacted("chief", { turnId: "turn-1", itemId: "c-0" });
    // A turn whose id begins like this one's is another turn.
    memory.compacted("chief", { turnId: "turn-22", itemId: "c-0" });
    const times = async (compactionId: string | null) =>
      /gone\.(?: \((\d) times\))?\n/.exec(
        (await memory.turnHead("chief", inTurn(compactionId)))?.notice ?? "",
      )?.[1] ?? "1";
    // Claude asks before it tells of the compaction; Codex told of it before.
    expect(await times(null)).toBe("1");
    expect(await times("c-1")).toBe("1");
    memory.compacted("chief", { turnId: "turn-2", itemId: "c-1" });
    expect(await times("c-1")).toBe("1");
    expect(await times(null)).toBe("2");
    expect(await times("c-2")).toBe("2");
    // The one it was asked for is not put on record by it.
    const marked = (await recorded("chief")).filter((event) => event.meta.marker === "compaction");
    expect(marked).toHaveLength(3);
  });

  it("lists every note in force, whatever the running turn was told", async () => {
    memory.message(delivery({ text: WORDS }));
    const first = await memory.turnHead("chief", next);
    memory.headSent("chief", "d-1", first?.receipt ?? null);
    memory.headSettled("chief", "d-1", "turn-1", "completed");
    await noted("call-1", "O teto é R$ 35 mil");
    const head = await memory.turnHead("chief", next);
    memory.headSent("chief", "d-2", head?.receipt ?? null);
    await noted("call-2", "O teto vale para dezembro");
    const given = await memory.turnHead("chief", inTurn());
    expect(given?.notebook).toMatch(/n2 decision[\s\S]*n1 decision/);
  });

  it("is silent when the record cannot be read, and ends no episode of others", async () => {
    let broken = true;
    memory = memoryOver(
      {
        registro: async (botId) => {
          if (broken) throw new MemoryUnavailableError("io");
          return store.registro(botId);
        },
        delete: (botId) => store.delete(botId),
        close: async () => undefined,
      },
      { notebook: true },
    );
    expect(await memory.turnHead("chief", inTurn())).toBeNull();
    await memory.settled();
    expect(warned).toEqual([]);
    expect(console.warn).not.toHaveBeenCalled();
    broken = false;

    // A record whose parts cannot be read, one by one.
    memory = memoryOver(
      {
        registro: async (botId) => ({
          ...withAppend(await store.registro(botId), async () => {
            throw new Error("PRIVATE-WORD");
          }),
          getMeta: () => Promise.reject(new Error("PRIVATE-WORD")),
          notes: () => Promise.reject(new Error("PRIVATE-WORD")),
          recentEvents: () => Promise.reject(new Error("PRIVATE-WORD")),
        }),
        delete: (botId) => store.delete(botId),
        close: async () => undefined,
      },
      { notebook: true },
    );
    const given = await memory.turnHead("chief", inTurn());
    expect(given?.notebook ?? null).toBeNull();
    expect(given?.receipt ?? null).toBeNull();
    expect(warned).toEqual([]);
    expect(console.warn).not.toHaveBeenCalled();
    // The next head that fails is the first the log and the person hear of.
    await memory.turnHead("chief", next);
    expect(console.warn).toHaveBeenCalled();
  });
});

describe("what upkeep reads", () => {
  const cursorOf = async (botId = "chief") =>
    (await store.registro(botId)).getMeta(MEMORY_WORK_CURSOR);

  it("starts after the import and before the first live event", async () => {
    memory = memoryOver(store, {
      upkeep: true,
      history: () => [oldEvent("a", NOON - 2 * MINUTE), oldEvent("b", NOON - MINUTE)],
    });
    memory.message(delivery());
    expect((await recorded("chief")).map(({ id }) => id)).toEqual([1, 2, 3]);
    expect(await cursorOf()).toBe("2");
    // Only the first time.
    await memory.close();
    memory.message(delivery({ id: "delivery-2" }));
    expect(await recorded("chief")).toHaveLength(4);
    expect(await cursorOf()).toBe("2");
    expect(await memory.skipUnread("chief")).toBe(true);
    expect(await cursorOf()).toBe("4");
  });

  it("starts nowhere without upkeep", async () => {
    memory.message(delivery());
    await recorded("chief");
    expect(await cursorOf()).toBeNull();
  });

  it("is what was captured before each step, and nothing once the agent is gone", async () => {
    const record = memory.workRecord("chief");
    expect(memory.workRecord("chief")).toBe(record);
    memory.message(delivery());
    expect(await record.lastEventId()).toBe(1);
    const waiting = record.setMeta(MEMORY_WORK_CURSOR, "1");
    const forgotten = memory.forget("chief");
    // Done before the removal or given up by it: it never stays unanswered.
    await waiting.catch(() => undefined);
    expect(await forgotten).toBe(true);
    providers.delete("chief");
    await expect(record.lastEventId()).rejects.toThrow("The agent's record is gone.");
    expect(await memory.openForWork("chief")).toBe(false);
    expect(await memory.skipUnread("chief")).toBe(false);
    expect(await exists(dirname(registroPath(root, "chief")))).toBe(false);
  });

  it("skips up to what was said after the switch, however late it is asked", async () => {
    memory = memoryOver(store, { upkeep: true, now: () => clock });
    const said = (id: string, sent: number) =>
      memory.message(delivery({ id, createdAt: new Date(sent).toISOString() }));
    said("before", NOON - MINUTE);
    const switchedOn = { at: NOON + MINUTE, systemAt: NOON };
    clock = NOON + 2 * MINUTE;
    said("after", NOON + 2 * MINUTE);
    memory.answer("chief", "turn-1", answer());
    expect(await memory.skipUnread("chief", switchedOn)).toBe(true);
    expect(await cursorOf()).toBe("1");
  });

  it("is quiet when its last event is more than a day ahead, as of a clock that was wrong", async () => {
    const DAY = 24 * 60 * MINUTE;
    memory = memoryOver(store, { now: () => clock });
    memory.message(delivery());
    await memory.openForWork("chief");
    clock = NOON - DAY;
    expect(memory.quietFor("chief", 5 * MINUTE)).toBe(false);
    clock -= 1;
    expect(memory.quietFor("chief", 5 * MINUTE)).toBe(true);
  });

  it("is quiet once nothing was recorded for a while, or waits to be", async () => {
    memory = memoryOver(store, { now: () => clock });
    expect(memory.quietFor("chief", 0)).toBe(false);
    memory.message(delivery());
    expect(memory.quietFor("chief", 0)).toBe(false);
    expect(await memory.openForWork("chief")).toBe(true);
    expect(memory.quietFor("chief", 0)).toBe(true);
    expect(memory.quietFor("chief", 5 * MINUTE)).toBe(false);
    clock += 5 * MINUTE - 1;
    expect(memory.quietFor("chief", 5 * MINUTE)).toBe(false);
    clock += 1;
    expect(memory.quietFor("chief", 5 * MINUTE)).toBe(true);
    // After a restart it is the record that tells.
    await memory.close();
    memory = memoryOver(store, { now: () => clock });
    expect(memory.quietFor("chief", 5 * MINUTE)).toBe(false);
    await memory.openForWork("chief");
    expect(memory.quietFor("chief", 5 * MINUTE)).toBe(true);
  });
});

describe("MemoryUpkeep", () => {
  it("reserves no run in a pass that could not read its file, though the file works again", async () => {
    memory = memoryOver(store, { upkeep: true, now: () => clock });
    memory.message(delivery());
    await memory.settled();
    const file = join(root, MEMORY_WORK_FILE);
    const work = new MemoryWorkStore(root, { now: () => clock, timeZone: "UTC", notes: true });
    let mended = async () => undefined as undefined;
    const requests: string[] = [];
    const upkeep = new MemoryUpkeep({
      memory: {
        workRecord: (botId) => memory.workRecord(botId),
        quietFor: (botId, ms) => memory.quietFor(botId, ms),
        skipUnread: (botId, switchedOn) => memory.skipUnread(botId, switchedOn),
        // The step after the pass looked at the file, and before it reserves.
        openForWork: async (botId) => {
          await mended();
          return memory.openForWork(botId);
        },
      },
      store: work,
      now: () => clock,
      timeZone: "UTC",
      runs: true,
      target: () => ({ provider: "codex", model: { model: "small" } }),
      idle: () => true,
      generate: async (_provider, request) => {
        requests.push(request.prompt);
        return JSON.stringify({ operations: [] });
      },
      recorded: () => ["chief"],
      changed: () => undefined,
    });
    upkeep.start();
    try {
      await writeFile(file, "not a file of upkeep");
      mended = async () => {
        await rm(file);
        return undefined;
      };
      const codes: unknown[] = [];
      const ended = (code: unknown) => codes.push(code);
      // It does not know when upkeep was switched on, so it may not read what is there.
      expect(await upkeep.run("chief", { ended })).toEqual([]);
      expect(codes).toEqual(["unusable"]);
      expect(requests).toEqual([]);
      expect(await work.read()).toMatchObject({ usable: true, runs: [] });
      // The next pass reads the file, and sends.
      mended = async () => undefined;
      expect(await upkeep.run("chief", { ended })).toHaveLength(1);
      expect(requests).toHaveLength(1);
    } finally {
      await upkeep.stop();
    }
  });
});

describe("MemoryUpkeep and the labels of jobs", () => {
  type Asked = Parameters<MemoryUpkeepOptions["generate"]>[1];
  interface Listed {
    job: number;
    after: number | null;
  }

  let work: MemoryWorkStore;
  let jobs: AgentMemory;
  let upkeep: MemoryUpkeep;
  let observed: MemoryUpkeepRun[];
  /** What was asked of the model, in order: whose it was cannot be told from a request. */
  let asked: Array<{ kind: "notes" | "labels"; prompt: string }>;
  /** Answers a request for labels, and one for notes. */
  let label: (request: Asked) => Promise<string>;
  let note: (request: Asked) => Promise<string>;
  /** What each request is said to have used. */
  let generated: { inputTokens: number; outputTokens: number };
  let busy: Set<string>;
  /** Calls to the record that read or write jobs, and the builds. */
  let touched: string[];
  let onTouched: (method: string) => void | Promise<void>;
  let count: number;

  const isLabels = ({ system }: Asked) => system.startsWith("BASTION_MEMORY_WORK LABELS\n");
  const listed = (prompt: string): Listed[] =>
    prompt
      .split(/^(?=job -)/m)
      .slice(1)
      .map((text) => ({
        job: Number(/^job (-\d+)/.exec(text)?.[1]),
        after: Number(/^person after #(\d+)/m.exec(text)?.[1] ?? 0) || null,
      }));
  const labelFor = ({ job }: Listed, more: object = {}) => ({
    job,
    title: "Relatório de vendas",
    group: "relatório semanal",
    keywords: ["vendas"],
    verdict: "no_answer",
    said: [],
    ...more,
  });
  const labelling = (...labels: unknown[]) => JSON.stringify({ labels });
  const all = async ({ prompt }: Asked) => labelling(...listed(prompt).map((job) => labelFor(job)));
  const nothing = async () => JSON.stringify({ operations: [] });

  const open = (options: Partial<MemoryUpkeepOptions> = {}) => {
    const names = new Set(["processHeads", "processes", "eventParts", "changeLabels"]);
    const watched = new WeakMap<object, AgentMemoryRegistro>();
    jobs = memoryOver(
      {
        registro: async (botId) => {
          const registro = await store.registro(botId);
          const known = watched.get(registro);
          if (known) return known;
          const proxy = new Proxy(registro, {
            get: (target, key) => {
              const value = Reflect.get(target, key);
              if (typeof value !== "function") return value;
              if (!names.has(String(key))) return value.bind(target);
              return async (...args: unknown[]) => {
                touched.push(String(key));
                await onTouched(String(key));
                return value.apply(target, args);
              };
            },
          });
          watched.set(registro, proxy);
          return proxy;
        },
        delete: (botId, request) => store.delete(botId, request),
        close: () => store.close(),
      },
      { notebook: true, processes: true, upkeep: true, now: () => clock },
    );
    upkeep = new MemoryUpkeep({
      memory: jobs,
      jobs,
      store: work,
      now: () => clock,
      timeZone: "UTC",
      runs: true,
      target: (botId) =>
        providers.has(botId)
          ? { provider: providers.get(botId) as "codex", model: { model: "small" } }
          : null,
      idle: (botId) => !busy.has(botId),
      generate: async (_provider, request) => {
        const kind = isLabels(request) ? "labels" : "notes";
        asked.push({ kind, prompt: request.prompt });
        request.onUsage(generated);
        return (kind === "labels" ? label : note)(request);
      },
      recorded: () => [...providers.keys()],
      changed: () => undefined,
      observe: (run) => observed.push(run),
      ...options,
    });
    upkeep.start();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    work = new MemoryWorkStore(root, { now: () => clock, timeZone: "UTC", notes: true });
    observed = [];
    asked = [];
    label = all;
    note = nothing;
    generated = { inputTokens: 900, outputTokens: 100 };
    busy = new Set();
    touched = [];
    onTouched = () => undefined;
    count = 0;
    open();
  });
  afterEach(async () => {
    await upkeep.stop();
    await jobs.close();
    vi.useRealTimers();
  });

  const later = (minutes: number) => {
    clock += minutes * MINUTE;
  };
  /** A turn, told to upkeep when it is over: a job when it has two steps. Returns its request. */
  const turn = async (
    text: string,
    { steps = 2, botId = "chief", ends = true, routine = false } = {},
  ): Promise<number> => {
    count += 1;
    const id = `d-${count}`;
    jobs.message(
      delivery({
        id,
        text,
        recipientBotId: botId,
        createdAt: new Date().toISOString(),
        ...(routine ? { sender: { kind: "routine", name: "Resumo" } as never } : {}),
      }),
      routine ? { routineKey: `routine.r.${count}` } : undefined,
    );
    for (let step = 0; step < steps; step += 1) {
      const made = call({ turnId: `turn-${id}`, callId: `call-${step}` });
      jobs.toolCalled(botId, made);
      jobs.toolAnswered(botId, made, {
        contentItems: [{ type: "inputText", text: "SAIDA-SIGILOSA" }],
        success: true,
      });
    }
    if (ends) await end(id, botId);
    const said = (await (await store.registro(botId)).events()).filter(
      ({ kind }) => kind === "message",
    );
    return said.at(-1)?.id ?? 0;
  };
  const end = async (id: string, botId = "chief") => {
    jobs.answer(botId, `turn-${id}`, answer({ id: `answer-${id}`, text: `fim de ${id}` }));
    jobs.headSettled(botId, id, `turn-${id}`, "completed");
    await jobs.settled();
    // The end of a turn starts a build that nobody waits for: over before a test counts reads.
    await jobs.jobMemories(botId);
    upkeep.turnEnded(botId);
    await upkeep.flush();
  };
  /** Each look is over before the next. With the model held it would never be. */
  const look = async (times = 1) => {
    for (let time = 0; time < times; time += 1) {
      vi.advanceTimersByTime(MEMORY_UPKEEP_LOOK_MS);
      await upkeep.looked();
    }
  };
  const kinds = () => asked.map(({ kind }) => kind);
  const heads = async (botId = "chief") => (await store.registro(botId)).processHeads();
  const waiting = async () => {
    const view = await work.read();
    return view.usable ? view.waiting : null;
  };
  /** Holds the model until it is let go. */
  const held = () => {
    let go = () => {};
    const gone = new Promise<void>((resolve) => {
      go = resolve;
    });
    label = async (request) => {
      await gone;
      return all(request);
    };
    return { go: () => go() };
  };
  /** A run of today that is over, with what it cost: for notes, unless it says labels. */
  const pay = async (tokens: number, provider: "codex" | "copilot", kind?: "labels") => {
    const paid = await work.reserve({
      botId: "x",
      provider,
      model: "m",
      estimate: tokens,
      ...(kind ? { work: kind } : {}),
    });
    if (!paid.ok) throw new Error(paid.reason);
    await work.settle(paid.id, {
      outcome: "nothing",
      inputTokens: tokens,
      outputTokens: 0,
      estimated: false,
      accepted: 0,
      discarded: 0,
    });
  };
  /** Of 50,000 tokens 6,500 are left: on Codex labels need 8,000 now, and notes 1,000. */
  const nearlySpent = async () => {
    await work.updateSettings({ dailyLimitTokens: 50_000 });
    await pay(1_000, "codex");
    await pay(8_000, "codex", "labels");
    await pay(34_500, "copilot");
  };
  const askedForLabels = (times = 1) =>
    vi.waitFor(() => expect(kinds().filter((kind) => kind === "labels")).toHaveLength(times), {
      timeout: 4_000,
    });

  it("come after the notes in one turn of the line, and each run says what it was", async () => {
    const id = await turn("Monte o relatório sigiloso");
    const codes: unknown[] = [];
    const runs = await upkeep.run("chief", { ended: (code) => codes.push(code) });
    expect(kinds()).toEqual(["notes", "labels"]);
    expect(codes).toEqual([null]);
    expect(runs).toEqual(observed);
    const entries = (await (await store.registro("chief")).events()).map((event) => event.id);
    const common = {
      runId: expect.any(String),
      botId: "chief",
      provider: "codex",
      model: "small",
      code: null,
      inputTokens: 900,
      outputTokens: 100,
      estimated: false,
      startedAt: clock,
      endedAt: clock,
      requestChars: expect.any(Number),
      answerChars: expect.any(Number),
      more: false,
      retryAt: null,
    };
    expect(runs).toEqual([
      {
        ...common,
        work: "notes",
        outcome: "nothing",
        accepted: 0,
        discarded: {},
        entries: entries.length,
        entryIds: entries,
      },
      {
        ...common,
        work: "labels",
        outcome: "done",
        accepted: 1,
        discarded: {},
        // The request, the two calls and the answer: never a result.
        entries: 4,
        entryIds: [entries[0], entries[1], entries[3], entries[5]],
        labels: [{ job: id, verdict: "no_answer", relabel: false }],
        refused: [],
      },
    ]);
    expect(JSON.stringify(runs)).not.toMatch(/sigilos|vendas|relat/i);
    expect(asked[1]?.prompt).not.toContain("SAIDA-SIGILOSA");
    expect((await heads())[0]?.label).toMatchObject({
      title: "Relatório de vendas",
      runId: runs[1]?.runId,
    });
    expect(await work.read()).toMatchObject({
      usedTokens: 2_000,
      runs: [{ outcome: "nothing" }, { work: "labels", outcome: "done", accepted: 1 }],
      waiting: [],
    });
    // Once.
    expect(await upkeep.run("chief")).toEqual([]);
  });

  it("are given to a routine's job when there is nothing to note", async () => {
    await turn("Resumo diário", { routine: true });
    const runs = await upkeep.run("chief");
    expect(kinds()).toEqual(["labels"]);
    expect(runs.map((run) => run.work)).toEqual(["labels"]);
    expect(asked[0]?.prompt).toMatch(/^job -1, asked by a routine, finished$/m);
    expect((await heads())[0]?.label?.title).toBe("Relatório de vendas");
  });

  it("wait an hour for one job, without holding back what is said meanwhile", async () => {
    await turn("Primeiro");
    later(5);
    await look();
    expect(kinds()).toEqual(["notes"]);
    // It stays in the line, and nothing of it is read until then.
    expect(await waiting()).toEqual(["chief"]);
    touched = [];
    await look(3);
    expect(touched).toEqual([]);

    later(10);
    await turn("Lembre o teto", { steps: 0 });
    later(5);
    await look();
    expect(kinds()).toEqual(["notes", "notes"]);
    expect(asked[1]?.prompt).toContain("Lembre o teto");
    later(54);
    await look();
    expect(kinds()).toHaveLength(2);
    later(1);
    await look();
    expect(kinds()).toEqual(["notes", "notes", "labels"]);
    expect(await waiting()).toEqual([]);
  });

  it("do not wait when there are three jobs", async () => {
    for (const text of ["Um", "Dois"]) await turn(text);
    later(5);
    await look();
    expect(kinds()).toEqual(["notes"]);
    await turn("Três");
    later(5);
    await look();
    expect(kinds()).toEqual(["notes", "notes", "labels"]);
    expect(listed(asked[2]?.prompt ?? "")).toHaveLength(3);
  });

  it("are looked at again once after she says something new, and only the verdict changes", async () => {
    const id = await turn("Monte o relatório");
    await upkeep.run("chief");
    const first = (await heads())[0]?.label;
    const says = (text: string, verdict: string) => {
      label = async ({ prompt }) =>
        labelling(
          ...listed(prompt).map((job) =>
            labelFor(job, {
              title: "Outro",
              group: "outro",
              verdict,
              said: [{ source_id: job.after, quote: text }],
            }),
          ),
        );
      return turn(text, { steps: 0 });
    };
    await says("faltou uma coluna", "corrected");
    expect((await upkeep.run("chief")).at(-1)).toMatchObject({
      work: "labels",
      labels: [{ job: id, verdict: "corrected", relabel: true }],
    });
    expect((await heads())[0]?.label).toMatchObject({
      title: first?.title,
      family: first?.family,
      keywords: first?.keywords,
      verdict: "corrected",
      relabelled: true,
    });
    await says("agora sim", "accepted");
    expect((await upkeep.run("chief")).map((run) => run.work)).toEqual(["notes"]);
    expect((await heads())[0]?.label?.verdict).toBe("corrected");
  });

  it("are not asked for after upkeep off, or no file, nor when nothing at all is left of the day", async () => {
    await work.updateSettings({ dailyLimitTokens: 50_000 });
    const spent = await work.reserve({
      botId: "x",
      provider: "claude",
      model: "m",
      estimate: 49_500,
    });
    if (!spent.ok) throw new Error(spent.reason);
    await work.settle(spent.id, {
      outcome: "nothing",
      inputTokens: 49_500,
      outputTokens: 0,
      estimated: false,
      accepted: 0,
      discarded: 0,
    });
    await turn("Monte o relatório");
    const codes: unknown[] = [];
    const ended = (code: unknown) => codes.push(code);
    // The notes found the day's limit, and the labels looked for what may be left to them.
    await upkeep.run("chief", { ended });
    touched = [];
    await work.updateSettings({ enabled: false });
    await upkeep.run("chief", { ended });
    await writeFile(join(root, MEMORY_WORK_FILE), "{ no");
    await upkeep.run("chief", { ended });
    expect(codes).toEqual(["limit", "off", "unusable"]);
    expect(asked).toEqual([]);
    expect(touched).toEqual([]);
  });

  it("are not asked for while upkeep is off or its file is unusable, also with nothing to note", async () => {
    await turn("Resumo", { routine: true });
    touched = [];
    await work.updateSettings({ enabled: false });
    expect(await upkeep.run("chief")).toEqual([]);
    await writeFile(join(root, MEMORY_WORK_FILE), "{ no");
    expect(await upkeep.run("chief")).toEqual([]);
    expect(asked).toEqual([]);
    expect(touched).toEqual([]);
  });

  it("stop at their share while notes go on, and are asked for again the next day", async () => {
    // Labels take 20,000 of 50,000; the last run of theirs cost 15,000.
    await work.updateSettings({ dailyLimitTokens: 50_000 });
    const paid = await work.reserve({
      botId: "x",
      provider: "codex",
      model: "m",
      estimate: 15_000,
      work: "labels",
    });
    if (!paid.ok) throw new Error(paid.reason);
    await work.settle(paid.id, {
      outcome: "done",
      inputTokens: 15_000,
      outputTokens: 0,
      estimated: false,
      accepted: 1,
      discarded: 0,
    });
    await turn("Monte o relatório");
    const codes: unknown[] = [];
    expect(await upkeep.run("chief", { ended: (code) => codes.push(code) })).toHaveLength(1);
    expect(codes).toEqual(["share"]);
    expect(kinds()).toEqual(["notes"]);
    expect(await work.read()).toMatchObject({ limitReached: false, waiting: ["chief"] });
    // Not a read more, neither at the next looks nor after another turn, whose notes are taken.
    touched = [];
    later(61);
    await look(2);
    expect(touched).toEqual([]);
    await turn("Mais uma coisa", { steps: 0 });
    touched = [];
    later(5);
    await look(2);
    expect(kinds()).toEqual(["notes", "notes"]);
    expect(touched.filter((method) => method === "processHeads")).toEqual([]);
    later(12 * 60);
    await look();
    expect(kinds()).toEqual(["notes", "notes", "labels"]);
    expect(await waiting()).toEqual([]);
  });

  it("go on at once with a higher limit", async () => {
    await work.updateSettings({ dailyLimitTokens: 50_000 });
    const paid = await work.reserve({
      botId: "x",
      provider: "codex",
      model: "m",
      estimate: 15_000,
      work: "labels",
    });
    if (!paid.ok) throw new Error(paid.reason);
    await work.settle(paid.id, {
      outcome: "done",
      inputTokens: 15_000,
      outputTokens: 0,
      estimated: false,
      accepted: 1,
      discarded: 0,
    });
    await turn("Resumo", { routine: true });
    later(61);
    await look();
    expect(asked).toEqual([]);
    await upkeep.update({ dailyLimitTokens: 200_000 });
    await look();
    expect(kinds()).toEqual(["labels"]);
  });

  it("go on when notes reach the day's limit, which are not even read again that day", async () => {
    await work.updateSettings({ dailyLimitTokens: 50_000 });
    // 5,000 are left: notes on Codex need 9,000 now, and labels their estimate.
    await pay(1_000, "codex", "labels");
    await pay(9_000, "codex");
    await pay(35_000, "copilot");
    await turn("Monte o relatório");
    later(5);
    await look();
    expect(asked).toEqual([]);
    expect(await work.read()).toMatchObject({ limitReached: true, waiting: ["chief"] });
    const notesRead = vi.spyOn(jobs.workRecord("chief"), "eventsAfter");
    // Held until its job is due, an hour after it ended.
    touched = [];
    later(10);
    await look(3);
    expect(touched).toEqual([]);
    later(45);
    await look();
    expect(kinds()).toEqual(["labels"]);
    expect((await heads())[0]?.label?.title).toBe("Relatório de vendas");
    // The label that fitted does not make the notes fit.
    expect(await work.read()).toMatchObject({ limitReached: true, waiting: ["chief"] });
    touched = [];
    later(60);
    await look(3);
    expect(touched).toEqual([]);
    // A new job is not kept waiting for tomorrow by the notes that are.
    await turn("Traduza o contrato");
    later(61);
    await look(2);
    expect(kinds()).toEqual(["labels", "labels"]);
    expect(notesRead).not.toHaveBeenCalled();
    // Tomorrow the notes of all of it are read.
    later(12 * 60);
    await look();
    expect(kinds()).toEqual(["labels", "labels", "notes"]);
    expect(asked[2]?.prompt).toContain("Monte o relatório");
    expect(asked[2]?.prompt).toContain("Traduza o contrato");
    expect(await waiting()).toEqual([]);
  });

  it.each([
    ["with a job whose label does not fit in what is left of the day", true],
    ["with no job", false],
  ])("never keep another agent's notes that fit from being made: %s", async (_, isDue) => {
    await nearlySpent();
    if (isDue) await turn("Resumo", { routine: true });
    later(61);
    await look();
    expect(asked).toEqual([]);
    expect(await work.read()).toMatchObject({ usedTokens: 43_500, limitReached: false });
    await turn("Anote: o teto é 100", { botId: "scout", steps: 0 });
    later(6);
    await look();
    expect(kinds()).toEqual(["notes"]);
    expect(await work.read()).toMatchObject({ usedTokens: 44_500, limitReached: false });
    expect(await waiting()).toEqual(isDue ? ["chief"] : []);
  });

  it("do not tell what the first notes of a day on their provider are expected to cost", async () => {
    await work.updateSettings({ dailyLimitTokens: 50_000 });
    // On Codex only labels ran today; 6,500 tokens are left, less than those cost.
    await pay(8_000, "codex", "labels");
    await pay(35_500, "copilot");
    await turn("Anote: o prazo é sexta", { steps: 0 });
    // Refused, those would end the day for this one too, on Claude.
    await turn("Anote: o teto é 100", { botId: "scout", steps: 0 });
    later(5);
    await look();
    expect(observed.map((run) => [run.botId, run.work])).toEqual([
      ["chief", "notes"],
      ["scout", "notes"],
    ]);
    expect(await work.read()).toMatchObject({ limitReached: false, usedTokens: 45_500 });
  });

  it("that do not fit in the day are passed over in the same look, also for the agent's own notes", async () => {
    await nearlySpent();
    await turn("Resumo", { routine: true });
    await turn("Anote: o teto é 100", { botId: "scout", steps: 0 });
    later(61);
    await look();
    expect(observed.map((run) => [run.botId, run.work])).toEqual([["scout", "notes"]]);
    await turn("Anote: o prazo é sexta", { steps: 0 });
    later(6);
    await look();
    expect(observed.map((run) => [run.botId, run.work])).toEqual([
      ["scout", "notes"],
      ["chief", "notes"],
    ]);
    expect(await work.read()).toMatchObject({ limitReached: false, waiting: ["chief"] });
  });

  it.each<[string, () => unknown]>([
    ["a higher limit", () => upkeep.update({ dailyLimitTokens: 200_000 })],
    ["a new day", () => later(12 * 60)],
    ["another provider", () => providers.set("chief", "claude")],
  ])("that do not fit in the day wait, unread, for %s", async (_, change) => {
    await nearlySpent();
    await turn("Resumo", { routine: true });
    later(61);
    await look();
    touched = [];
    later(61);
    await look(2);
    expect(touched).toEqual([]);
    expect(asked).toEqual([]);
    await change();
    await look();
    expect(kinds()).toEqual(["labels"]);
    expect((await heads())[0]?.label?.title).toBe("Relatório de vendas");
  });

  it("have a share for each provider, so a switch to another asks at once", async () => {
    await work.updateSettings({ dailyLimitTokens: 50_000 });
    await pay(15_000, "codex", "labels");
    await turn("Resumo", { routine: true });
    later(61);
    await look(2);
    expect(asked).toEqual([]);
    providers.set("chief", "claude");
    await look();
    expect(observed).toMatchObject([{ work: "labels", provider: "claude", accepted: 1 }]);
  });

  it("are told as stored only when they were written", async () => {
    const taken = await turn("Resumo", { routine: true });
    const model = held();
    const running = upkeep.run("chief");
    await askedForLabels();
    // Labelled by somebody else while the model answers.
    const registro = await store.registro("chief");
    const label = {
      title: "De outro",
      family: "outra",
      familyKey: "outra",
      keywords: ["x"],
      verdict: "no_answer" as const,
      sources: [],
      saidTo: 0,
      relabelled: false,
      labelledAt: clock,
      runId: "other",
    };
    await registro.changeLabels([taken], () => ({
      value: null,
      writes: [{ type: "label", id: taken, label }],
    }));
    model.go();
    expect(await running).toMatchObject([
      { work: "labels", outcome: "nothing", code: null, accepted: 0, labels: [], refused: [] },
    ]);
    expect(observed).toMatchObject([{ accepted: 0, labels: [] }]);
    expect(await work.read()).toMatchObject({ runs: [{ outcome: "nothing", accepted: 0 }] });
    expect((await heads())[0]?.label?.title).toBe("De outro");
  });

  it("are not asked for, and no job is read, when the notebook cannot be used", async () => {
    await turn("Resumo", { routine: true });
    vi.spyOn(await store.registro("chief"), "notebookProblem").mockResolvedValue("corrupt");
    const codes: unknown[] = [];
    touched = [];
    expect(await upkeep.run("chief", { ended: (code) => codes.push(code) })).toEqual([]);
    expect(codes).toEqual(["notebook_unavailable"]);
    expect(asked).toEqual([]);
    expect(touched).toEqual([]);
  });

  it("do not keep failed notes waiting for their hour, nor wait for the half hour of those", async () => {
    await turn("Um");
    note = async () => {
      throw new Error("not now");
    };
    later(6);
    await look();
    expect(kinds()).toEqual(["notes"]);
    // The notes may be tried again at 36 minutes, the job is due at 60.
    later(29);
    await look();
    expect(kinds()).toEqual(["notes"]);
    later(1);
    await look();
    expect(kinds()).toEqual(["notes", "notes"]);
    // Now at 66 and at 60.
    later(23);
    await look();
    expect(kinds()).toHaveLength(2);
    later(1);
    await look();
    expect(kinds()).toEqual(["notes", "notes", "labels"]);
  });

  it("and notes that failed are left alone for half an hour, also when something new is said", async () => {
    await turn("Um");
    note = async () => {
      throw new Error("not now");
    };
    later(6);
    await look();
    await turn("Mais", { steps: 0 });
    touched = [];
    later(6);
    await look(2);
    expect(kinds()).toEqual(["notes"]);
    expect(touched).toEqual([]);
    note = nothing;
    later(24);
    await look();
    expect(kinds()).toEqual(["notes", "notes"]);
    // The same request again; what was said since goes in the next one.
    await look();
    expect(kinds()).toEqual(["notes", "notes", "notes"]);
    expect(asked[2]?.prompt).toContain("Mais");
  });

  it("are cut off by a message, and nothing is written, not even a try", async () => {
    await turn("Resumo", { routine: true });
    const model = held();
    const running = upkeep.run("chief");
    await askedForLabels();
    busy.add("chief");
    upkeep.interrupt("chief");
    expect(await running).toMatchObject([
      { work: "labels", outcome: "stopped", code: null, labels: [], refused: [], estimated: false },
    ]);
    model.go();
    await jobs.settled();
    expect(await heads()).toMatchObject([{ label: null, tries: null }]);
    expect(await waiting()).toEqual(["chief"]);
    busy.clear();
    label = all;
    expect(await upkeep.run("chief")).toHaveLength(1);
  });

  it("write nothing when the agent is needed as the answer comes, though nobody cut it off", async () => {
    await turn("Resumo", { routine: true });
    label = async (request) => {
      busy.add("chief");
      return all(request);
    };
    expect(await upkeep.run("chief")).toMatchObject([{ outcome: "stopped", accepted: 0 }]);
    expect(await heads()).toMatchObject([{ label: null, tries: null }]);
  });

  it("are not sent when the agent is needed while their cost is written down", async () => {
    await turn("Resumo", { routine: true });
    const reserve = work.reserve.bind(work);
    vi.spyOn(work, "reserve").mockImplementationOnce(async (run) => {
      const reserved = await reserve(run);
      upkeep.interrupt("chief");
      return reserved;
    });
    expect(await upkeep.run("chief")).toMatchObject([
      { outcome: "stopped", entryIds: [], inputTokens: 0, estimated: false },
    ]);
    expect(asked).toEqual([]);
    expect(await work.read()).toMatchObject({ usedTokens: 0 });
  });

  it("are given up after three failures, half an hour and four hours apart, and the job stays", async () => {
    await turn("Resumo", { routine: true });
    label = async () => {
      throw new Error("Resumo sigiloso");
    };
    later(61);
    for (const wait of [0, 29, 1, 239, 1, 300]) {
      later(wait);
      await look();
    }
    expect(kinds()).toEqual(["labels", "labels", "labels"]);
    expect(observed).toMatchObject([
      { outcome: "failed", code: "generation_failed", more: true, retryAt: expect.any(Number) },
      { outcome: "failed", code: "generation_failed", more: true, retryAt: expect.any(Number) },
      { outcome: "failed", code: "generation_failed", more: false, retryAt: null },
    ]);
    expect(vi.mocked(console.warn).mock.calls).toEqual(
      Array.from({ length: 3 }, () => ["Memory upkeep failed (generation_failed)."]),
    );
    expect(await heads()).toMatchObject([{ label: null, tries: { count: 3 } }]);
    expect(await waiting()).toEqual([]);
  });

  it("go on after a job that makes each of its requests fail, which ends alone", async () => {
    for (let place = 0; place < 4; place += 1) await turn(`Trabalho ${place}`, { routine: true });
    const bad = await turn("VENENO", { routine: true });
    label = async (request) =>
      request.prompt.includes("VENENO") ? "I cannot help with that." : all(request);
    const runs = await upkeep.run("chief");
    expect(runs.map(({ outcome, code, accepted }) => [outcome, code, accepted])).toEqual([
      ["failed", "answer_invalid", 0],
      // The newest first: the bad one, and each of the others, that failed with it.
      ["failed", "answer_invalid", 0],
      ["failed", "answer_invalid", 0],
      ...Array(4).fill(["done", null, 1]),
    ]);
    expect(asked.map(({ prompt }) => listed(prompt).length)).toEqual([5, 1, 1, 1, 1, 1, 1]);
    expect((await heads()).filter(({ label }) => !label)).toMatchObject([
      { id: bad, tries: { count: 3, code: "answer_invalid" } },
    ]);
    expect(await waiting()).toEqual([]);
  });

  it("keep to their share of the day when requests for one job follow each other", async () => {
    for (let place = 0; place < 5; place += 1) await turn(`Trabalho ${place}`, { routine: true });
    await work.updateSettings({ dailyLimitTokens: 50_000 });
    generated = { inputTokens: 5_500, outputTokens: 500 };
    label = async () => "I cannot help with that.";
    const codes: unknown[] = [];
    await upkeep.run("chief", { ended: (code) => codes.push(code) });
    // Of 20,000, a fourth request would need as much as the last one took.
    expect(asked.map(({ prompt }) => listed(prompt).length)).toEqual([5, 1, 1]);
    expect(codes).toEqual(["share"]);
    expect(await work.read()).toMatchObject({ usedTokens: 18_000, limitReached: false });
  });

  it("say which were refused, and count a try for each job without one", async () => {
    const first = await turn("Um");
    const second = await turn("Dois");
    label = async ({ prompt }) =>
      labelling(
        ...listed(prompt).map((job) =>
          job.job === -first ? labelFor(job, { verdict: "accepted" }) : labelFor(job),
        ),
        labelFor({ job: -9_999, after: null }),
      );
    // A second look asks for the first job alone, twice more.
    const runs = (await upkeep.run("chief")).filter((run) => run.work === "labels");
    expect(runs[0]).toMatchObject({
      outcome: "done",
      accepted: 1,
      discarded: { quote_missing: 1, job_unknown: 1 },
      labels: [{ job: second, verdict: "no_answer", relabel: false }],
      refused: expect.arrayContaining([
        { job: first, code: "quote_missing" },
        { job: null, code: "job_unknown" },
      ]),
    });
    expect(runs.map(({ outcome }) => outcome)).toEqual(["done", "nothing", "nothing"]);
    expect(await work.read()).toMatchObject({
      runs: [{}, { accepted: 1, discarded: 2 }, { discarded: 2 }, { discarded: 2 }],
    });
  });

  it("are not paid for again and again when they cannot be written", async () => {
    await turn("Resumo", { routine: true });
    onTouched = (method) => {
      if (method === "changeLabels") throw new MemoryUnavailableError("io");
    };
    const runs = await upkeep.run("chief");
    expect(runs).toHaveLength(3);
    for (const run of runs) {
      expect(run).toMatchObject({ outcome: "failed", code: "write_failed", labels: [] });
    }
    expect(await upkeep.run("chief")).toEqual([]);
  });

  it("are for the job as it was sent when it is built again, with a new message, meanwhile", async () => {
    const id = await turn("Resumo", { routine: true });
    const model = held();
    const running = upkeep.run("chief");
    await askedForLabels();
    // Nobody tells upkeep: the last moment before the write finds the agent idle.
    const createdAt = new Date().toISOString();
    jobs.message(delivery({ id: "d-new", text: "faltou uma coluna", createdAt }));
    jobs.answer("chief", "turn-new", answer({ id: "a-new", text: "ok", turnId: "turn-new" }));
    jobs.headSettled("chief", "d-new", "turn-new", "completed");
    await jobs.buildJobs("chief");
    const [rebuilt] = await heads();
    expect(rebuilt?.lastSaid).toBeGreaterThan(id);
    label = async () => {
      throw new Error("not now");
    };
    model.go();
    const [first] = await running;
    expect(first).toMatchObject({ outcome: "done", labels: [{ job: id, relabel: false }] });
    expect((await heads())[0]).toMatchObject({
      lastSaid: rebuilt?.lastSaid,
      label: { saidTo: 0, relabelled: false },
    });
  });

  describe("with notes off, as in the app until the person says", () => {
    beforeEach(async () => {
      await upkeep.stop();
      await jobs.close();
      work = new MemoryWorkStore(root, { now: () => clock, timeZone: "UTC" });
      open();
    });

    it("go by themselves an hour later, and nothing is asked for notes", async () => {
      await turn("Lembre o teto");
      later(5);
      await look();
      expect(asked).toEqual([]);
      later(54);
      await look();
      expect(asked).toEqual([]);
      later(1);
      await look();
      expect(kinds()).toEqual(["labels"]);
      expect(observed).toMatchObject([{ work: "labels", outcome: "done", accepted: 1 }]);
      expect((await heads())[0]?.label?.title).toBe("Relatório de vendas");
      expect(await waiting()).toEqual([]);
    });

    it("do not wait for something new from the person: a routine's job gets one too", async () => {
      await turn("Resumo", { routine: true });
      later(61);
      await look();
      expect(kinds()).toEqual(["labels"]);
    });

    it("an agent with nothing due is looked at once, and never read again", async () => {
      await turn("Bom dia", { steps: 0 });
      const read = vi.spyOn(jobs.workRecord("chief"), "eventsAfter");
      later(5);
      await look();
      expect(await waiting()).toEqual([]);
      const opened = vi.spyOn(jobs, "openForWork");
      const built = vi.spyOn(jobs, "buildJobs");
      touched = [];
      later(24 * 60);
      await look(5);
      expect([opened, built, read].map(({ mock }) => mock.calls.length)).toEqual([0, 0, 0]);
      expect(touched).toEqual([]);
      expect(asked).toEqual([]);
      const codes: unknown[] = [];
      expect(await upkeep.run("chief", { ended: (code) => codes.push(code) })).toEqual([]);
      expect(codes).toEqual(["notes_off"]);
    });

    it("notes switched on while labels are asked for do not cut them off", async () => {
      await turn("Monte o relatório");
      const model = held();
      const running = upkeep.run("chief");
      await askedForLabels();
      await upkeep.update({ notes: true });
      model.go();
      expect(await running).toMatchObject([{ work: "labels", outcome: "done", accepted: 1 }]);
      // What was said before it is not noted by the pass that followed.
      expect(kinds()).toEqual(["labels"]);
    });

    it("notes switched on leave a job of before with its label to come, and send none of it", async () => {
      await turn("SECRET, um trabalho");
      const first = await work.read();
      await upkeep.update({ notes: true });
      expect(await work.read()).toMatchObject({ settings: { enabled: true, notes: true } });
      expect(first).not.toHaveProperty("switchedOn");
      expect(await work.read()).not.toHaveProperty("switchedOn");
      later(1);
      const instant = Date.now();
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(instant));
      await turn("Agora pode anotar", { steps: 0 });
      later(61);
      await look();
      expect(kinds()).toEqual(["notes", "labels"]);
      expect(asked[0]?.prompt).toContain("Agora pode anotar");
      expect(asked[0]?.prompt).not.toContain("SECRET");
      expect((await heads())[0]).toMatchObject({ label: expect.any(Object), tries: null });
    });
  });

  it("notes never have what was said while a build that knows one switch had it off", async () => {
    const passed = async () => {
      later(1);
      const instant = Date.now();
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(instant));
    };
    await upkeep.update({ notes: false });
    await upkeep.update({ notes: true });
    await passed();
    await turn("SECRET", { steps: 0 });
    await passed();
    // That build moved its own mark, and left the other as it was.
    const file = join(root, MEMORY_WORK_FILE);
    const state = JSON.parse(await readFile(file, "utf8"));
    const switchedOn = { at: clock, systemAt: Date.now() };
    await writeFile(file, JSON.stringify({ ...state, switchedOn, starting: ["chief"] }));
    await passed();
    await turn("Agora pode anotar", { steps: 0 });
    later(5);
    await look();
    expect(kinds()).toEqual(["notes"]);
    expect(asked[0]?.prompt).toContain("Agora pode anotar");
    expect(asked[0]?.prompt).not.toContain("SECRET");
  });

  it("are not cut off by switching notes off, though notes under way are", async () => {
    await turn("Monte o relatório");
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    note = async () => {
      await released;
      return JSON.stringify({ operations: [] });
    };
    const notes = upkeep.run("chief");
    await vi.waitFor(() => expect(kinds()).toEqual(["notes"]));
    await upkeep.update({ notes: false });
    // The model still holds its answer.
    expect(await notes).toMatchObject([{ work: "notes", outcome: "stopped" }]);
    release();
    expect(await waiting()).toEqual(["chief"]);

    await upkeep.update({ notes: true });
    note = nothing;
    const model = held();
    const labels = upkeep.run("chief");
    await askedForLabels();
    await upkeep.update({ notes: false });
    model.go();
    expect((await labels).at(-1)).toMatchObject({ work: "labels", outcome: "done", accepted: 1 });
  });

  it("notes switched off as their cost is written down are not sent, and labels go on", async () => {
    await turn("Monte o relatório");
    const reserve = work.reserve.bind(work);
    const reasons: unknown[] = [];
    vi.spyOn(work, "reserve").mockImplementation(async (run) => {
      // In the file alone: nobody cuts the pass off.
      if (!run.work) await work.updateSettings({ notes: false });
      const reserved = await reserve(run);
      reasons.push(reserved.ok || reserved.reason);
      return reserved;
    });
    expect(await upkeep.run("chief")).toMatchObject([{ work: "labels", outcome: "done" }]);
    expect(reasons).toEqual(["notes_off", true]);
    expect(kinds()).toEqual(["labels"]);
  });

  it("are cut off by switching off and on, and what was said before is never sent", async () => {
    await turn("Resumo", { routine: true });
    const model = held();
    const running = upkeep.run("chief");
    await askedForLabels();
    await upkeep.update({ enabled: false });
    expect(await running).toMatchObject([{ outcome: "stopped" }]);
    await upkeep.update({ enabled: true });
    model.go();
    label = all;
    expect(await heads()).toMatchObject([{ label: null, tries: null }]);
    expect(await upkeep.run("chief")).toEqual([]);
    expect(asked).toHaveLength(1);
    // The rest goes on: only what was said before is withheld, for good.
    expect(await heads()).toMatchObject([{ label: null, tries: { code: "said_while_off" } }]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    later(1);
    const id = await turn("Depois", { routine: true });
    expect(await upkeep.run("chief")).toMatchObject([{ labels: [{ job: id }] }]);
    expect(asked.at(-1)?.prompt).not.toContain("Resumo");
  });

  it("count in the day they end in when midnight passes during the request", async () => {
    clock = NOON + 12 * 60 * MINUTE - 2 * MINUTE;
    await turn("Resumo", { routine: true });
    const model = held();
    const running = upkeep.run("chief");
    await askedForLabels();
    expect(await work.read()).toMatchObject({ day: "2026-12-19" });
    later(5);
    expect(await work.read()).toMatchObject({ day: "2026-12-20", runs: [{ outcome: "running" }] });
    model.go();
    expect(await running).toMatchObject([{ outcome: "done", accepted: 1 }]);
    expect(await work.read()).toMatchObject({
      day: "2026-12-20",
      usedTokens: 1_000,
      runs: [{ work: "labels", outcome: "done", accepted: 1 }],
    });
  });

  it("are given to two agents that wait, one request at a time", async () => {
    const mine = await turn("Do chefe", { routine: true });
    const other = await turn("Do batedor", { botId: "scout", routine: true });
    let running = 0;
    label = async (request) => {
      running += 1;
      expect(running).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return all(request);
    };
    later(61);
    await look(2);
    expect(observed.map((run) => [run.botId, run.provider, run.work, run.accepted])).toEqual([
      ["chief", "codex", "labels", 1],
      ["scout", "claude", "labels", 1],
    ]);
    expect([mine, other]).toEqual([1, 1]);
    expect(asked[0]?.prompt).not.toContain("batedor");
    expect(asked[1]?.prompt).not.toContain("chefe");
    expect(await waiting()).toEqual([]);
  });

  it("go on with the jobs that one request did not hold", async () => {
    for (let place = 0; place < 7; place += 1) await turn(`Trabalho ${place}`, { routine: true });
    later(5);
    await look();
    expect(observed).toMatchObject([{ accepted: 5, more: true }]);
    expect(await waiting()).toEqual(["chief"]);
    // Two are left: they wait for their hour.
    await look();
    expect(observed).toHaveLength(1);
    later(56);
    await look();
    expect(observed).toMatchObject([{ accepted: 5 }, { accepted: 2, more: false }]);
  });

  it("build first the jobs that ended while nobody looked", async () => {
    await turn("Resumo", { routine: true, ends: false });
    expect(await heads()).toEqual([]);
    jobs.answer("chief", "turn-d-1", answer({ id: "a", text: "fim" }));
    jobs.headDropped("chief", "d-1");
    expect(await upkeep.run("chief")).toMatchObject([{ work: "labels", accepted: 1 }]);
  });

  it("are left out for a turn of the line when the jobs cannot be built, and nothing else is", async () => {
    await turn("Monte o relatório");
    let code: string | null = "io";
    await upkeep.stop();
    open({
      jobs: { buildJobs: async () => ({ built: 0, rebuilt: 0, code }) },
    });
    upkeep.turnEnded("chief");
    later(61);
    await look(2);
    expect(kinds()).toEqual(["notes"]);
    expect(await waiting()).toEqual(["chief"]);
    code = null;
    later(30);
    await look();
    expect(kinds()).toEqual(["notes", "labels"]);
  });

  it("are left for later when the jobs cannot be read, with a code in the log", async () => {
    await turn("Resumo", { routine: true });
    onTouched = (method) => {
      if (method === "processHeads") throw new Error("Resumo sigiloso");
    };
    const codes: unknown[] = [];
    expect(await upkeep.run("chief", { ended: (code) => codes.push(code) })).toEqual([]);
    expect(codes).toEqual(["record_unavailable"]);
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ["Memory upkeep failed (record_unavailable)."],
    ]);
    expect(await waiting()).toEqual(["chief"]);
  });

  it("are never asked for, and no job is read, when jobs are not remembered", async () => {
    await turn("Monte o relatório");
    await upkeep.stop();
    open({ jobs: undefined });
    touched = [];
    expect((await upkeep.run("chief")).map((run) => run.work)).toEqual(["notes"]);
    expect(touched).toEqual([]);
    expect(await waiting()).toEqual([]);
  });

  describe("on a provider that cannot be asked now", () => {
    type Prepare = NonNullable<MemoryUpkeepOptions["prepare"]>;
    type Made = Exclude<Awaited<ReturnType<Prepare>>, null>;

    /** Told by the test, for Codex alone, as the service does. */
    let version: "codex_version" | null;
    let made: () => Made | Promise<Made>;
    let attempts: Array<{ model: string; labels: boolean }>;
    let released: number;
    let changes: number;
    let logged: string[];

    const ready = (): Made => ({
      seal: { servers: 2, ms: 5 },
      generate: async (request) => {
        const kind = isLabels(request as Asked) ? "labels" : "notes";
        asked.push({ kind, prompt: request.prompt });
        request.onUsage?.(generated);
        return (kind === "labels" ? label : note)(request as Asked);
      },
      release: async () => {
        released += 1;
      },
    });
    /** Upkeep again, as the service makes it. */
    const reopen = async () => {
      await upkeep.stop();
      await jobs.close();
      open({
        unsupported: (provider) => (provider === "codex" ? version : null),
        prepare: (provider, { model, system }) => {
          if (provider !== "codex") return null;
          attempts.push({ model, labels: system.startsWith("BASTION_MEMORY_WORK LABELS\n") });
          return Promise.resolve(made());
        },
        changed: () => {
          changes += 1;
        },
      });
    };
    /** What is said next is said later, by the clock of memory and by the system's. */
    const passed = async (minutes: number) => {
      later(minutes);
      const instant = Date.now();
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(instant));
    };
    const meta = async (key: string, botId = "chief") => (await store.registro(botId)).getMeta(key);
    const mark = async (botId = "chief") => JSON.parse((await meta(MARK, botId)) ?? "null");
    const MARK = "memory_work_unsupported";
    const runsToday = async () => {
      const view = await work.read();
      return view.usable ? view.runs : null;
    };

    beforeEach(async () => {
      version = null;
      made = ready;
      attempts = [];
      released = 0;
      changes = 0;
      logged = [];
      vi.spyOn(console, "warn").mockImplementation((...args) => void logged.push(args.join(" ")));
      await reopen();
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("waits five minutes for all its agents, while the others are served", async () => {
      providers.set("sales", "codex");
      providers.set("ana", "claude");
      made = () => "codex_servers";
      await turn("Segredo do chefe", { steps: 0 });
      await turn("Segredo das vendas", { steps: 0, botId: "sales" });
      await turn("Recado da Ana", { steps: 0, botId: "ana" });
      later(5);
      await look();
      expect(attempts).toEqual([{ model: "small", labels: false }]);
      expect(asked.map(({ prompt }) => prompt.includes("Recado da Ana"))).toEqual([true]);
      expect(upkeep.holding("codex")).toBe("codex_servers");
      expect(upkeep.holding("claude")).toBeNull();
      expect(await waiting()).toEqual(["chief", "sales"]);

      later(4);
      await look(3);
      expect(attempts).toHaveLength(1);
      // One more attempt, by one agent, for the same reason: nothing new to tell of.
      later(1);
      await look(3);
      expect(attempts).toHaveLength(2);
      expect(logged).toEqual(["Memory upkeep is waiting (codex_servers)."]);
      expect(await runsToday()).toMatchObject([{ botId: "ana" }]);
      expect(await meta("work.tries")).toBeNull();

      made = ready;
      later(5);
      await look();
      expect(upkeep.holding("codex")).toBeNull();
      const sent = asked.map(({ prompt }) => prompt).join("\n");
      expect(sent).toContain("Segredo do chefe");
      expect(sent).toContain("Segredo das vendas");
      expect(await waiting()).toEqual([]);
    });

    it("tells when the wait begins, changes its reason and ends, and only then", async () => {
      await turn("Bom dia", { steps: 0 });
      later(5);
      made = () => "codex_folder";
      await look();
      await vi.waitFor(() => expect(changes).toBe(1));
      later(5);
      await look();
      await upkeep.flush();
      expect(changes).toBe(1);
      made = () => "codex_unanswered";
      later(5);
      await look();
      await vi.waitFor(() => expect(changes).toBe(2));
      expect(upkeep.holding("codex")).toBe("codex_unanswered");
      expect(logged).toEqual([
        "Memory upkeep is waiting (codex_folder).",
        "Memory upkeep is waiting (codex_unanswered).",
      ]);
      made = ready;
      later(5);
      await look();
      await vi.waitFor(() => expect(changes).toBeGreaterThan(2));
      expect(upkeep.holding("codex")).toBeNull();
      expect(logged).toHaveLength(2);
    });

    it("does not wait longer when the clock is set back, nor when it is run now", async () => {
      made = () => "codex_servers";
      await turn("Bom dia", { steps: 0 });
      later(10);
      await look();
      expect(attempts).toHaveLength(1);
      later(-2);
      await look();
      expect(attempts).toHaveLength(2);
      const codes: unknown[] = [];
      expect(await upkeep.run("chief", { ended: (code) => codes.push(code) })).toEqual([]);
      expect(codes).toEqual(["codex_servers"]);
      expect(attempts).toHaveLength(3);
    });

    it("forgets the reason once nobody is left to try again", async () => {
      made = () => "codex_servers";
      await turn("Bom dia", { steps: 0 });
      later(5);
      await look();
      providers.set("chief", "claude");
      await look();
      expect(upkeep.holding("codex")).toBe("codex_servers");
      later(5);
      await look();
      expect(upkeep.holding("codex")).toBeNull();
    });

    it("forgets the reason at the day's limit, though its agent still waits", async () => {
      made = () => "codex_servers";
      providers.set("ana", "claude");
      await work.updateSettings({ dailyLimitTokens: 50_000 });
      await pay(49_900, "copilot");
      await turn("Bom dia", { steps: 0 });
      await turn("Recado da Ana", { steps: 0, botId: "ana" });
      later(5);
      // Codex cannot be asked, and what the other agent asks for does not fit in the day any more.
      await look();
      expect(await work.read()).toMatchObject({ limitReached: true });
      // Not before its five minutes are over.
      later(4);
      await look();
      expect(upkeep.holding("codex")).toBe("codex_servers");
      const before = changes;
      later(1);
      await look();
      // Nobody tries again before tomorrow, so nothing may say that somebody does.
      expect(upkeep.holding("codex")).toBeNull();
      await vi.waitFor(() => expect(changes).toBe(before + 1));
      expect(attempts).toHaveLength(1);
      expect(await waiting()).toEqual(["chief", "ana"]);
    });

    it("keeps the jobs too: no label is asked for, and none loses a try", async () => {
      const id = await turn("Monte o relatório");
      // What holds the notes holds the labels: nothing more is tried in that turn of the line.
      made = () => "codex_servers";
      expect(await upkeep.run("chief")).toEqual([]);
      expect(attempts.map(({ labels }) => labels)).toEqual([false]);
      attempts = [];
      made = () => (attempts.at(-1)?.labels ? "codex_servers" : ready());
      expect(await upkeep.run("chief")).toMatchObject([
        { work: "notes", seal: { servers: 2, ms: 5 } },
      ]);
      expect(attempts.map(({ labels }) => labels)).toEqual([false, true]);
      expect(upkeep.holding("codex")).toBe("codex_servers");
      expect(await heads()).toMatchObject([{ label: null, tries: null }]);
      expect(await runsToday()).toHaveLength(1);
      expect(await waiting()).toEqual(["chief"]);
      made = ready;
      expect(await upkeep.run("chief")).toMatchObject([
        { work: "labels", labels: [{ job: id }], seal: { servers: 2, ms: 5 } },
      ]);
      expect(upkeep.holding("codex")).toBeNull();
    });

    it("ends at once when a message comes while the request is made ready", async () => {
      await turn("Bom dia", { steps: 0 });
      let come: (request: Made) => void = () => {};
      made = () =>
        new Promise((resolve) => {
          come = resolve;
        });
      const running = upkeep.run("chief");
      await vi.waitFor(() => expect(attempts).toHaveLength(1));
      expect(upkeep.workingFor("chief")).toBe(true);
      upkeep.interrupt("chief");
      expect(await running).toEqual([]);
      come(ready());
      await vi.waitFor(() => expect(released).toBe(1));
      expect(asked).toEqual([]);
      expect(upkeep.holding("codex")).toBeNull();
      expect(await runsToday()).toEqual([]);
      expect(await waiting()).toEqual(["chief"]);
      expect(logged).toEqual([]);
    });

    it("too old, is told of when that begins and when it ends, and only then", async () => {
      // Nobody waits and nothing is held: only the version, and who uses that provider, change.
      await look(2);
      const before = changes;
      version = "codex_version";
      await look(2);
      expect(changes).toBe(before + 1);
      version = null;
      await look(2);
      expect(changes).toBe(before + 2);

      // The same when its only agent leaves that provider, and comes back to it.
      version = "codex_version";
      await look();
      expect(changes).toBe(before + 3);
      for (const id of providers.keys()) providers.set(id, "claude");
      await look(2);
      expect(changes).toBe(before + 4);
      providers.set("chief", "codex");
      await look(2);
      expect(changes).toBe(before + 5);
      expect(attempts).toEqual([]);
    });

    it("too old, never sends what was said, quoted or done until it is not", async () => {
      const forget = vi.spyOn(work, "forget");
      version = "codex_version";
      const quote = "O teto secreto é R$ 35 mil";
      const said = await turn(quote);
      const registro = await store.registro("chief");
      const noted = await runNotebookTool(
        "note",
        { text: "Há um teto combinado", quote, source_id: said, kind: "decision" },
        { registro, now: () => clock, timeZone: "UTC", turnId: "turn-d-1", callId: "n" },
      );
      expect(noted.success).toBe(true);
      later(5);
      await look();
      expect(attempts).toEqual([]);
      expect(await mark()).toEqual({
        at: clock,
        systemAt: expect.any(Number),
        through: await registro.lastEventId(),
      });
      expect(await waiting()).toEqual([]);
      const codes: unknown[] = [];
      expect(await upkeep.run("chief", { ended: (code) => codes.push(code) })).toEqual([]);
      expect(codes).toEqual(["codex_version"]);

      // Codex was updated, and Bastion opened again.
      version = null;
      await reopen();
      await passed(1);
      const id = await turn("Agora o prazo é sexta");
      expect(await upkeep.run("chief")).toMatchObject([
        { work: "notes" },
        { work: "labels", labels: [{ job: id }] },
      ]);
      const sent = asked.map(({ prompt }) => prompt).join("\n");
      expect(sent).toContain("Agora o prazo é sexta");
      expect(sent).toContain("Há um teto combinado");
      expect(sent).not.toContain("teto secreto");
      expect(sent).not.toContain("fim de d-1");
      expect(await runsToday()).toHaveLength(2);
      expect(forget).not.toHaveBeenCalled();
      expect(logged).toEqual([]);
    });

    it("too old, goes on once it is not, also when the clock was a year ahead by then", async () => {
      const YEAR = 365 * 24 * 60;
      version = "codex_version";
      later(YEAR);
      await turn("Segredo de antes", { steps: 0 });
      later(5);
      await look();
      expect(await mark()).not.toBeNull();

      // The clock was put right, Codex was updated, and Bastion opened again.
      later(-YEAR);
      version = null;
      await reopen();
      await passed(1);
      await turn("Agora o prazo é sexta", { steps: 0 });
      later(5);
      await look();
      const sent = asked.map(({ prompt }) => prompt).join("\n");
      expect(sent).toContain("Agora o prazo é sexta");
      expect(sent).not.toContain("Segredo de antes");
    });

    it("too old, never sends what was said while the clock was ahead, put right by then", async () => {
      const YEAR = 365 * 24 * 60;
      version = "codex_version";
      later(YEAR);
      // The mailbox dates it with the system's clock, which is the one that was wrong.
      const wrong = new Date(Date.now() + YEAR * 60_000).toISOString();
      const dated = vi.spyOn(Date.prototype, "toISOString").mockReturnValue(wrong);
      await turn("Segredo de antes", { steps: 0 });
      dated.mockRestore();
      later(-YEAR);
      later(5);
      await upkeep.run("chief");
      expect(await mark()).not.toBeNull();
      version = null;
      await reopen();
      await passed(1);
      await turn("Agora o prazo é sexta", { steps: 0 });
      await upkeep.run("chief");
      const sent = asked.map(({ prompt }) => prompt).join("\n");
      expect(sent).toContain("Agora o prazo é sexta");
      expect(sent).not.toContain("Segredo de antes");
    });

    it("too old, keeps what was said from going to the next provider too", async () => {
      version = "codex_version";
      await turn("Segredo de antes", { steps: 0 });
      later(5);
      await look();
      providers.set("chief", "claude");
      await passed(1);
      await turn("Agora o prazo é sexta", { steps: 0 });
      // As after a restore, which can bring an older place of the reading: the mark still holds.
      await (await store.registro("chief")).setMeta("work.cursor", "0");
      await upkeep.run("chief");
      const sent = asked.map(({ prompt }) => prompt).join("\n");
      expect(sent).toContain("Agora o prazo é sexta");
      expect(sent).not.toContain("Segredo de antes");
    });

    it("releases a request for labels that the store refuses", async () => {
      await turn("Monte o relatório");
      const reserve = work.reserve.bind(work);
      vi.spyOn(work, "reserve").mockImplementation(async (request) =>
        request.work === "labels" ? { ok: false, reason: "limit" } : reserve(request),
      );
      await upkeep.run("chief");
      expect(attempts.map(({ labels }) => labels)).toEqual([false, true]);
      expect(released).toBe(2);
    });

    it("too old, costs the other agents nothing, and is marked also on a day without budget", async () => {
      version = "codex_version";
      providers.set("ana", "claude");
      await work.updateSettings({ dailyLimitTokens: 50_000 });
      await pay(49_900, "copilot");
      await turn("Recado da Ana", { steps: 0, botId: "ana" });
      later(5);
      await look();
      expect(await work.read()).toMatchObject({ limitReached: true });
      await turn("Segredo", { steps: 0 });
      later(5);
      await look();
      expect(await mark()).not.toBeNull();
      expect(await mark("ana")).toBeNull();
      expect(await waiting()).toEqual(["ana"]);
      await work.updateSettings({ dailyLimitTokens: 100_000 });
      await look();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.prompt).toContain("Recado da Ana");
    });

    it("too old, stays in line while that cannot be written down", async () => {
      version = "codex_version";
      await turn("Segredo", { steps: 0 });
      const registro = await store.registro("chief");
      const setMeta = registro.setMeta.bind(registro);
      const failing = vi.spyOn(registro, "setMeta").mockImplementation(async (key, value) => {
        if (key === MARK) throw new Error("full");
        return setMeta(key, value);
      });
      later(5);
      await look();
      expect(await waiting()).toEqual(["chief"]);
      expect(await mark()).toBeNull();
      failing.mockRestore();
      await look();
      expect(await waiting()).toEqual([]);
      expect(await mark()).not.toBeNull();
    });

    it("sends nothing when the record cannot say from when on it may", async () => {
      await turn("Bom dia", { steps: 0 });
      const registro = await store.registro("chief");
      const getMeta = registro.getMeta.bind(registro);
      vi.spyOn(registro, "getMeta").mockImplementation(async (key) => {
        if (key === MARK) throw new Error("unreadable");
        return getMeta(key);
      });
      const codes: unknown[] = [];
      expect(await upkeep.run("chief", { ended: (code) => codes.push(code) })).toEqual([]);
      expect(codes).toEqual(["record_unavailable"]);
      expect(attempts).toEqual([]);
      expect(await waiting()).toEqual(["chief"]);
    });
  });
});

describe("AgentMemory memories of jobs", () => {
  type Method =
    | "startProcesses"
    | "eventsAfter"
    | "eventParts"
    | "processes"
    | "processHeads"
    | "processesNamed"
    | "writeProcesses";
  let calls: string[];
  /** What comes before a call to the record: it may wait, or reject. */
  let before: (method: Method, count: number) => Promise<void> | void;
  let told: string[];
  let jobs: AgentMemory;

  beforeEach(() => {
    calls = [];
    told = [];
    before = () => undefined;
    const watched = new Set<PropertyKey>([
      "startProcesses",
      "eventsAfter",
      "eventParts",
      "processes",
      "processHeads",
      "processesNamed",
      "writeProcesses",
    ]);
    // One for each open record, as the store itself gives: a new one would be opened again.
    const given = new WeakMap<Registro, Registro>();
    const watchedOver = (registro: Registro) => {
      const known = given.get(registro);
      if (known) return known;
      const proxy = new Proxy(registro, {
        get: (target, key) => {
          const value = Reflect.get(target, key);
          if (typeof value !== "function") return value;
          if (!watched.has(key)) return value.bind(target);
          return async (...args: unknown[]) => {
            calls.push(String(key));
            await before(key as Method, calls.filter((call) => call === key).length);
            return value.apply(target, args);
          };
        },
      });
      given.set(registro, proxy);
      return proxy;
    };
    jobs = memoryOver(
      {
        registro: async (botId) => watchedOver(await store.registro(botId)),
        delete: (botId, request) => store.delete(botId, request),
        close: () => store.close(),
      },
      {
        notebook: true,
        processes: true,
        now: () => clock,
        onJobsBuilt: (botId, built) =>
          told.push(...built.map(({ id, rebuilt }) => `${botId} ${id}${rebuilt ? " again" : ""}`)),
      },
    );
  });
  afterEach(() => jobs.close());

  const said = (id: string, text: string, botId = "chief") => {
    clock += MINUTE;
    jobs.message(delivery({ id, text, recipientBotId: botId }));
  };
  const worked = (id: string, steps: number, botId = "chief") => {
    for (let step = 0; step < steps; step += 1) {
      const made = call({ turnId: `turn-${id}`, callId: `call-${step}` });
      jobs.toolCalled(botId, made);
      jobs.toolAnswered(botId, made, {
        contentItems: [{ type: "inputText", text: "ok" }],
        success: true,
      });
    }
  };
  const ended = (id: string, botId = "chief") => {
    jobs.answer(botId, `turn-${id}`, answer({ id: `answer-${id}`, text: `fim de ${id}` }));
    jobs.headSettled(botId, id, `turn-${id}`, "completed");
  };
  const turn = (id: string, text: string, steps = 2, botId = "chief") => {
    said(id, text, botId);
    worked(id, steps, botId);
    ended(id, botId);
  };
  const bodies = async (botId = "chief") => (await jobs.jobMemories(botId)).map(({ body }) => body);
  const count = (method: Method) => calls.filter((made) => made === method).length;
  const logged = () => vi.mocked(console.warn).mock.calls.map((line) => line.join(" "));
  const HEAD: TurnHeadRequest = { lastTurn: null, waiting: 0, session: "thread-1" };

  it("does not build the turn under way when the end of an older one comes late", async () => {
    said("d-1", "Primeiro");
    worked("d-1", 2);
    said("d-2", "Segundo");
    worked("d-2", 2);
    ended("d-1");
    await jobs.buildJobs("chief");
    expect((await jobs.jobMemories("chief")).map(({ request }) => request)).toEqual(["Primeiro"]);
    worked("d-2", 3);
    ended("d-2");
    await jobs.buildJobs("chief");
    expect((await jobs.jobMemories("chief")).map(({ steps }) => steps)).toEqual([2, 3]);
  });

  it("lets everything else that waits run between the steps of a build", async () => {
    await jobs.settled();
    let rounds = 0;
    let isOver = false;
    const others = () => {
      rounds += 1;
      if (!isOver) setImmediate(others);
    };
    const seen: number[] = [];
    before = () => {
      seen.push(rounds);
    };
    setImmediate(others);
    turn("d-1", "Primeiro");
    turn("d-2", "Segundo");
    await jobs.buildJobs("chief");
    isOver = true;
    expect(count("eventParts")).toBe(2);
    // No two steps in the same round of the event loop. The first is the record that opens.
    const steps = seen.slice(1);
    expect(steps.length).toBeGreaterThan(4);
    expect(new Set(steps).size).toBe(steps.length);
  });

  it("does not keep the next head waiting while a build goes on", async () => {
    // A record of 3,000 entries, each read of which takes 30 ms: the build takes far longer.
    said("d-0", "Um trabalho longo");
    worked("d-0", 1_500);
    await jobs.settled();
    let slow = true;
    before = (method) =>
      slow && method === "eventsAfter"
        ? new Promise((resolve) => setTimeout(resolve, 30))
        : undefined;
    let built = false;
    ended("d-0");
    void jobs.buildJobs("chief").then(() => {
      built = true;
    });
    await vi.waitFor(() => expect(count("eventsAfter")).toBeGreaterThan(1));
    const from = performance.now();
    const head = await jobs.turnHead("chief", HEAD);
    const took = performance.now() - from;
    expect(built).toBe(false);
    // One step of the build at most stood before it.
    expect(took).toBeLessThan(200);
    expect(head === null || head.notebook === null).toBe(true);
    slow = false;
    expect((await jobs.jobMemories("chief")).map(({ steps }) => steps)).toEqual([1_500]);
  });

  it("builds once for what is asked before a build begins, and once more for all asked during it", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    before = (method, made) => (method === "processes" && made === 1 ? held : undefined);
    turn("d-1", "Monte o relatório");
    await vi.waitFor(() => expect(count("processes")).toBe(1));
    // One as the record opened, and one for the build.
    expect(count("startProcesses")).toBe(2);
    const asked = [jobs.buildJobs("chief"), jobs.buildJobs("chief"), jobs.buildJobs("chief")];
    turn("d-2", "obrigada", 0);
    release();
    expect(await Promise.all(asked)).toEqual(
      asked.map(() => ({ built: 0, rebuilt: 1, code: null })),
    );
    await jobs.settled();
    expect(count("startProcesses")).toBe(3);
    expect(told).toEqual(["chief -1", "chief -1 again"]);
  });

  it("does not build a turn that began while a build waited, until that turn ends", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The second time: the first is the opening of the record.
    before = (method, made) => (method === "startProcesses" && made === 2 ? held : undefined);
    turn("d-1", "Primeiro");
    await vi.waitFor(() => expect(count("startProcesses")).toBe(2));
    said("d-2", "Segundo");
    worked("d-2", 2);
    const second = jobs.buildJobs("chief");
    release();
    await second;
    expect(told).toEqual(["chief -1"]);
    expect((await bodies())[0]).toContain("The person said nothing after it.");
    ended("d-2");
    expect(await bodies()).toHaveLength(2);
    expect(told).toEqual(["chief -1", "chief -1 again", "chief -7"]);
  });

  it("takes up a message whose turn the provider refused with the next build", async () => {
    turn("d-1", "Primeiro");
    await jobs.buildJobs("chief");
    said("d-2", "e agora?");
    jobs.headDropped("chief", "d-2");
    await jobs.buildJobs("chief");
    expect((await bodies())[0]).toContain('"e agora?"');
  });

  it("says once per episode that it failed, with a code and no text, and is made afterwards", async () => {
    let error: Error | null = new MemoryUnavailableError("io");
    before = (method) => {
      if (method === "writeProcesses" && error) throw error;
    };
    turn("d-1", "Relatório sigiloso");
    expect(await jobs.buildJobs("chief")).toEqual({ built: 0, rebuilt: 0, code: "io" });
    error = new Error("Relatório sigiloso /home/ana");
    expect(await jobs.buildJobs("chief")).toEqual({ built: 0, rebuilt: 0, code: "internal" });
    expect(logged()).toEqual(["Job memory not made (io)."]);
    expect(await bodies()).toEqual([]);
    error = null;
    expect(await jobs.buildJobs("chief")).toEqual({ built: 1, rebuilt: 0, code: null });
    error = new Error("Relatório sigiloso");
    turn("d-2", "faltou uma coluna", 1);
    await jobs.buildJobs("chief");
    expect(logged()).toEqual(["Job memory not made (io).", "Job memory not made (internal)."]);
    expect(warned).toEqual([]);
  });

  it("keeps recording when the state cannot be set as the record opens", async () => {
    before = (method, made) => {
      if (method === "startProcesses" && made <= 1) throw new MemoryUnavailableError("io");
    };
    turn("d-1", "Primeiro");
    // The build sets it: what was said until then makes no memory.
    expect(await jobs.buildJobs("chief")).toMatchObject({ built: 0, code: null });
    turn("d-2", "Segundo");
    await jobs.buildJobs("chief");
    expect(told).toEqual(["chief -7"]);
    expect(warned).toEqual([]);
  });

  it("stops without a word when its agent is forgotten, and leaves nothing for the next", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    before = (method, made) => (method === "eventParts" && made === 1 ? held : undefined);
    turn("d-1", "Do agente que sai");
    await vi.waitFor(() => expect(count("eventParts")).toBe(1));
    const asked = jobs.buildJobs("chief");
    const forgotten = jobs.forget("chief");
    release();
    expect(await forgotten).toBe(true);
    expect(await asked).toEqual({ built: 0, rebuilt: 0, code: "gone" });
    expect(count("writeProcesses")).toBe(0);
    expect(told).toEqual([]);
    expect(logged()).toEqual([]);
    turn("d-1", "Do agente que chega");
    expect((await bodies()).map((body) => body.includes("Do agente que chega"))).toEqual([true]);
  });

  it("goes on when the removal of the record is refused", async () => {
    turn("d-1", "Primeiro");
    await jobs.buildJobs("chief");
    vi.spyOn(store, "delete").mockRejectedValueOnce(new MemoryUnavailableError("io"));
    turn("d-2", "faltou uma coluna", 1);
    expect(await jobs.forget("chief")).toBe(false);
    await jobs.buildJobs("chief");
    expect((await bodies())[0]).toContain('"faltou uma coluna"');
  });

  it("is over before the records close", async () => {
    before = () => new Promise((resolve) => setTimeout(resolve, 5));
    turn("d-1", "Primeiro");
    await jobs.close();
    const made = calls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls).toHaveLength(made);
    expect(await (await store.registro("chief")).processHeads()).toHaveLength(1);
  });

  it("does not hold a stop for long when a build is stuck", async () => {
    const stuck = memoryOver(
      {
        registro: async (botId) =>
          new Proxy(await store.registro(botId), {
            get: (target, key) => {
              if (key === "processes") return () => new Promise(() => undefined);
              const value = Reflect.get(target, key);
              return typeof value === "function" ? value.bind(target) : value;
            },
          }),
        delete: (botId) => store.delete(botId),
        close: () => store.close(),
      },
      { notebook: true, processes: true, settleWaitMs: 50 },
    );
    jobs = stuck;
    turn("d-1", "Primeiro");
    const from = performance.now();
    await stuck.close();
    expect(performance.now() - from).toBeLessThan(1_000);
  });

  it("is each agent's own, and nobody's when there is no such agent", async () => {
    turn("d-1", "Do chefe");
    turn("d-2", "Do batedor", 2, "scout");
    expect((await bodies())[0]).toContain('"Do chefe"');
    expect(await bodies("scout")).toHaveLength(1);
    expect((await bodies("scout"))[0]).toContain('"Do batedor"');
    expect(await jobs.buildJobs("nobody")).toEqual({ built: 0, rebuilt: 0, code: null });
    expect(await jobs.jobMemories("nobody")).toEqual([]);
    expect(await exists(registroPath(root, "nobody"))).toBe(false);
  });

  it("needs the notebook, and is off unless it is asked for", async () => {
    for (const options of [{ notebook: true }, { notebook: false, processes: true }]) {
      jobs = memoryOver(store, options);
      turn("d-1", "Primeiro");
      expect(await jobs.buildJobs("chief")).toEqual({ built: 0, rebuilt: 0, code: null });
      expect(await jobs.jobMemories("chief")).toEqual([]);
      expect(await (await store.registro("chief")).processState()).toMatchObject({ state: null });
    }
  });

  it("is made though whoever watches throws", async () => {
    jobs = memoryOver(store, {
      notebook: true,
      processes: true,
      onJobsBuilt: () => {
        throw new Error("no");
      },
    });
    turn("d-1", "Primeiro");
    expect(await bodies()).toHaveLength(1);
    expect(logged()).toEqual([]);
  });

  describe("in the head of a turn", () => {
    const JOBS = "Jobs you did before, by the record.";
    const AGAIN = { ...HEAD, session: "thread-2" };
    /** The head of a turn that is sent, and that ended so. */
    const told = async (id: string, request = HEAD, status = "completed") => {
      const head = await jobs.turnHead("chief", request);
      jobs.headSent("chief", id, head?.receipt ?? null);
      jobs.headSettled("chief", id, `turn-${id}`, status);
      await jobs.settled();
      return head;
    };
    const did = async (id: string, text: string) => {
      turn(id, text);
      await jobs.buildJobs("chief");
      calls.length = 0;
    };
    const known = async () =>
      JSON.parse(
        (await (await store.registro("chief")).getMeta(NOTEBOOK_KNOWN_META_KEY)) ?? "null",
      );

    it("are listed to a session that was told nothing, read once for each head", async () => {
      await did("d-1", "Monte o relatório");
      const head = await told("d-2");
      expect(count("processHeads")).toBe(1);
      expect(head?.notebook).toContain(
        '\n- not grouped yet: "Monte o relatório": done on 2026-12-19. Open -1.\n',
      );
      expect(await known()).toMatchObject({ session: "thread-1", jobsTo: 1 });
      expect((await known()).jobs).toEqual([["j:1", "1|2026-12-19|0|-1|done"]]);
      expect((await told("d-3"))?.notebook ?? null).toBeNull();
    });

    it("are told again when the turn that carried them received nothing", async () => {
      await told("d-0");
      await did("d-1", "Monte o relatório");
      clock += 11 * MINUTE;
      const line = /\nNew in your list of jobs [^\n]*\n\+ not grouped yet: "Monte o relatório"/;
      expect((await told("d-2", HEAD, "failed"))?.notebook).toMatch(line);
      expect((await told("d-3"))?.notebook).toMatch(line);
      expect((await told("d-4"))?.notebook ?? null).toBeNull();
    });

    it("are left out when they cannot be read, and nothing else is; the log says it once", async () => {
      jobs.message(delivery({ id: "d-0", text: "lembre: pague amanhã" }));
      const args = {
        text: "Pagar",
        quote: "lembre: pague amanhã",
        kind: "commitment",
        due: "2026-12-19",
      };
      const noted = call({ namespace: "bastion_notebook", tool: "note", arguments: args });
      expect((await jobs.notebook("chief", noted)).success).toBe(true);
      await did("d-1", "Relatório sigiloso");
      await (await store.registro("chief")).append({
        key: "mk:compaction:1",
        at: clock,
        kind: "marker",
        actor: "bastion",
        visibility: "timeline",
        text: "Compacted.",
        meta: { marker: "compaction" },
      });
      let error: Error | null = new MemoryUnavailableError("corrupt");
      before = (method) => {
        if (method === "processHeads" && error) throw error;
      };
      const without = await jobs.turnHead("chief", HEAD);
      expect(without?.notice).toContain("[Bastion resume notice]");
      expect(without?.notebook).toContain("- n1 commitment");
      expect(without?.notebook).not.toContain(JOBS);
      expect(without?.commitments).toContain("- n1 due 2026-12-19");
      expect(without?.receipt).toMatchObject({ noticeTo: expect.any(Number), known: { ids: [1] } });
      expect(without?.receipt?.known).not.toHaveProperty("jobs");
      error = new Error("Relatório sigiloso /home/ana");
      await jobs.turnHead("chief", HEAD);
      expect(logged()).toEqual(["Jobs not read for a turn (corrupt)."]);
      expect(warned).toEqual([]);

      error = null;
      const whole = await jobs.turnHead("chief", HEAD);
      expect(whole?.receipt?.noticeTo).toBe(without?.receipt?.noticeTo);
      const list = whole?.notebook?.split("\n").filter((line) => /^Jobs you|Open -/.test(line));
      expect(list).toHaveLength(2);
      const rest = whole?.notebook?.split("\n").filter((line) => !list?.includes(line));
      expect(rest?.join("\n")).toBe(without?.notebook);
      expect({ ...whole, notebook: null, receipt: null }).toEqual({
        ...without,
        notebook: null,
        receipt: null,
      });
      error = new Error("Relatório sigiloso");
      await jobs.turnHead("chief", HEAD);
      expect(logged()).toHaveLength(2);
      expect(logged()[1]).toMatch(/^Jobs not read for a turn \(\w+\)\.$/);
      expect(logged()[1]).not.toContain("sigiloso");
    });

    it("are not told of in the log when they cannot be read in the middle of a turn", async () => {
      await did("d-1", "Monte o relatório");
      const midTurn = { ...HEAD, midTurn: { turnId: "turn-d-2", compactionId: null } };
      let failing = true;
      before = (method) => {
        if (method === "processHeads" && failing) throw new MemoryUnavailableError("io");
      };
      await jobs.turnHead("chief", midTurn);
      expect(count("processHeads")).toBe(1);
      expect(logged()).toEqual([]);
      // Nor did it begin an episode: the head of the next turn says it.
      await jobs.turnHead("chief", HEAD);
      expect(logged()).toEqual(["Jobs not read for a turn (io)."]);
      // And one that can be read there does not end it.
      failing = false;
      await jobs.turnHead("chief", midTurn);
      failing = true;
      await jobs.turnHead("chief", HEAD);
      expect(count("processHeads")).toBe(4);
      expect(logged()).toHaveLength(1);
    });

    it("keep what a session was told of them when they cannot be read", async () => {
      await did("d-1", "Monte o relatório");
      await told("d-2");
      const before1 = await known();
      before = (method) => {
        if (method === "processHeads") throw new MemoryUnavailableError("io");
      };
      jobs.message(delivery({ id: "d-3", text: "lembre o teto" }));
      const args = { text: "O teto", quote: "lembre o teto" };
      await jobs.notebook(
        "chief",
        call({ callId: "n", namespace: "bastion_notebook", tool: "note", arguments: args }),
      );
      expect((await told("d-4"))?.notebook).toContain("+ n1 decision");
      expect(await known()).toMatchObject({ ids: [1], jobs: before1.jobs, jobsTo: 1 });
      before = () => undefined;
      clock += 60 * MINUTE;
      expect((await told("d-5"))?.notebook ?? null).toBeNull();
    });

    it("do not hold a head that has the rest, and are not settled then", async () => {
      await did("d-1", "Monte o relatório");
      jobs.message(delivery({ id: "d-2", text: "lembre o teto" }));
      const args = { text: "O teto", quote: "lembre o teto" };
      await jobs.notebook(
        "chief",
        call({ callId: "n", namespace: "bastion_notebook", tool: "note", arguments: args }),
      );
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      before = (method) => (method === "processHeads" ? held : undefined);
      const from = performance.now();
      const head = await jobs.turnHead("chief", HEAD);
      expect(performance.now() - from).toBeLessThan(TURN_HEAD_TIMEOUT_MS + 400);
      expect(head?.notebook).toContain("- n1 decision");
      expect(head?.notebook).not.toContain(JOBS);
      release();
      await jobs.settled();
      expect(head?.notebook).not.toContain(JOBS);
      expect(head?.receipt?.known).not.toHaveProperty("jobs");
      expect(logged()).toEqual([]);
      expect((await jobs.turnHead("chief", AGAIN))?.notebook).toContain(JOBS);
    });

    it("are listed in time when there are 2,000, and settle nothing for a probe", async () => {
      await did("d-1", "Monte o relatório");
      const registro = await store.registro("chief");
      const { state } = await registro.processState();
      const [first] = await registro.processes([1]);
      if (!first) throw new Error("No job.");
      const ids: number[] = [];
      await registro.appendMany(
        Array.from({ length: 1_999 }, (_, place) => ({
          key: `m:many-${place}`,
          at: NOON + place * MINUTE,
          kind: "message" as const,
          actor: "person" as const,
          visibility: "search" as const,
          text: `Trabalho ${place} ${"palavra ".repeat(20)}`,
        })),
      );
      for (const { id, key } of await registro.events())
        if (key.startsWith("m:many-")) ids.push(id);
      expect(ids).toHaveLength(1_999);
      const written = await registro.writeProcesses({
        rows: ids.map((id, place) => ({
          ...first,
          id,
          startedAt: NOON + place * MINUTE,
          endedAt: NOON + place * MINUTE,
          request: `Trabalho ${place} ${"palavra ".repeat(20)}`.slice(0, 200),
          sources: [{ eventId: id, role: "request" as const }],
        })),
        builtAt: clock,
        state: state ?? "",
        expected: state ?? "",
      });
      expect(written).toBe(true);
      // The message names them all, and the head is no slower for it.
      const asking = { ...HEAD, message: "faça o trabalho desta semana" };
      expect((await jobs.turnHead("chief", asking))?.job?.match(/ Open -\d+\.$/gm)).toHaveLength(2);
      const named: number[] = [];
      for (let run = 0; run < 9; run += 1) {
        const from = performance.now();
        await jobs.turnHead("chief", asking);
        named.push(performance.now() - from);
      }
      named.sort((left, right) => left - right);
      expect(named[4]).toBeLessThan(TURN_HEAD_TIMEOUT_MS / 4);
      const times: number[] = [];
      for (let run = 0; run < 9; run += 1) {
        const from = performance.now();
        const head = await jobs.turnHead("chief", { ...HEAD, probe: true });
        times.push(performance.now() - from);
        expect(head?.receipt).toBeNull();
        const left = /^(\d+) more jobs are not listed here/m.exec(head?.notebook ?? "");
        const shown = head?.notebook?.match(/^- not grouped yet/gm)?.length ?? 0;
        expect(shown).toBeGreaterThan(3);
        expect(Number(left?.[1]) + shown).toBe(2_000);
      }
      times.sort((left, right) => left - right);
      if (process.env.OPENBOT_SHOW_READ_TIMES) {
        console.info(`head with 2,000 jobs: ${times.map((time) => time.toFixed(1)).join(" ")} ms`);
        console.info(`and all named: ${named.map((time) => time.toFixed(1)).join(" ")} ms`);
      }
      // Far under the second a turn waits, on a busy machine too.
      expect(times[4]).toBeLessThan(TURN_HEAD_TIMEOUT_MS / 4);
    });

    it("are not read, and the head is as before them, when they are switched off", async () => {
      await did("d-1", "Monte o relatório");
      jobs.message(delivery({ id: "d-2", text: "lembre o teto" }));
      const args = { text: "O teto", quote: "lembre o teto" };
      await jobs.notebook(
        "chief",
        call({ callId: "n", namespace: "bastion_notebook", tool: "note", arguments: args }),
      );
      const read = vi.spyOn(await store.registro("chief"), "processHeads");
      const off = memoryOver(store, { notebook: true, now: () => clock });
      const head = await off.turnHead("chief", HEAD);
      expect(read).not.toHaveBeenCalled();
      expect(head?.notebook).toContain("- n1 decision");
      expect(head?.notebook).not.toContain("Jobs you did");
      expect(head?.receipt).toEqual({
        noticeTo: null,
        known: { session: "thread-1", ids: [1], at: clock, last: 1 },
      });
    });
  });

  describe("the job a message asks for again, in the head of a turn", () => {
    const LINE = '- not grouped yet: "Monte o relatório de vendas": done on 2026-12-19. Open -1.';
    const ASKING: TurnHeadRequest = { ...HEAD, message: "gera o relatório de vendas" };
    const lines = (block?: string | null) => block?.match(/^- .*$/gm) ?? [];
    /** The job she asks for again, done long enough ago. */
    const taught = async () => {
      turn("d-1", "Monte o relatório de vendas");
      await jobs.buildJobs("chief");
      clock += 11 * MINUTE;
      calls.length = 0;
    };
    /** The head of a turn that is sent and received. */
    const given = async (id: string, request: TurnHeadRequest) => {
      const head = await jobs.turnHead("chief", request);
      jobs.headSent("chief", id, head?.receipt ?? null);
      jobs.headSettled("chief", id, `turn-${id}`, "completed");
      await jobs.settled();
      return head;
    };

    it("is told each time, with the whole list, with its news and with no notebook at all", async () => {
      // This session was told of its notes, and of no job, before.
      await given("d-0", HEAD);
      await taught();
      const news = await given("d-2", ASKING);
      expect(news?.notebook).toMatch(/^\[Bastion notebook changes\]/);
      expect(lines(news?.job)).toEqual([LINE]);
      const none = await given("d-3", ASKING);
      expect(none).toMatchObject({
        notice: null,
        notebook: null,
        commitments: null,
        receipt: null,
      });
      expect(none?.job).toBe(news?.job);
      const full = await given("d-4", { ...ASKING, session: "thread-2" });
      expect(full?.notebook).toMatch(/^\[Bastion notebook\]/);
      expect(full?.job).toBe(news?.job);
      // Nothing that is kept says that it was told, and the jobs are read once for each head.
      expect(JSON.stringify([news?.receipt, full?.receipt])).not.toContain("Bastion job");
      expect(count("processHeads")).toBe(3);
      expect(logged()).toEqual([]);
    });

    it("changes nothing else of the head", async () => {
      await taught();
      const { job, ...rest } = (await jobs.turnHead("chief", ASKING)) ?? {};
      const { job: without, ...plain } = (await jobs.turnHead("chief", HEAD)) ?? {};
      expect(lines(job)).toEqual([LINE]);
      expect(without).toBeNull();
      expect(rest).toEqual(plain);
    });

    it("is none for a message that names no job, right after the job, for a probe or in the middle of a turn", async () => {
      await taught();
      const of = async (more: Partial<TurnHeadRequest>) =>
        (await jobs.turnHead("chief", { ...ASKING, ...more }))?.job ?? null;
      expect(await of({ message: "o relatório ficou ótimo" })).toBeNull();
      expect(await of({ message: "obrigada" })).toBeNull();
      expect(await of({ message: "" })).toBeNull();
      calls.length = 0;
      expect(await of({ message: undefined })).toBeNull();
      expect(await of({ probe: true })).toBeNull();
      expect(await of({ midTurn: { turnId: "turn-d-2", compactionId: null } })).toBeNull();
      expect(count("processesNamed")).toBe(0);
      expect(await of({})).not.toBeNull();
      clock -= 2 * MINUTE;
      expect(await of({})).toBeNull();
    });

    it("says how to get the tool on Claude and through the bridge", async () => {
      await taught();
      const last = async (more: Partial<TurnHeadRequest> = {}) =>
        (await jobs.turnHead("chief", { ...ASKING, ...more }))?.job?.split("\n").at(-2);
      expect(await last()).toMatch(/ignore this block\.$/);
      expect(await last({ bridged: { notebook: true, memory: true } })).toMatch(
        /ignore this block\. In this session the memory tools are named mcp__bastion_memory__search, .* find them in ALL_TOOLS\.$/,
      );
      providers.set("chief", "claude");
      expect(await last()).toMatch(
        /ignore this block\. If that tool is not loaded, load it first with ToolSearch: select:mcp__bastion_memory__open\.$/,
      );
    });

    it("is there when the notes cannot be read: it needs only the jobs", async () => {
      await taught();
      const registro = await store.registro("chief");
      vi.spyOn(registro, "notes").mockRejectedValue(new MemoryUnavailableError("io"));
      const head = await jobs.turnHead("chief", ASKING);
      expect(head?.notebook).toBeNull();
      expect(lines(head?.job)).toEqual([LINE]);
      expect(logged()).toEqual(["Notebook not read (io)."]);
    });

    it("is looked for with the agent's name, when the request gives one", async () => {
      turn("d-1", "Ana, monte o relatório de vendas da semana");
      await jobs.buildJobs("chief");
      clock += 11 * MINUTE;
      const named = vi.spyOn(await store.registro("chief"), "processesNamed");
      const of = async (message: string, agentName?: string) =>
        (await jobs.turnHead("chief", { ...HEAD, message, agentName }))?.job ?? null;
      const called = await of("Ana, manda o relatório de vendas", "Ana");
      expect(lines(called)).toHaveLength(1);
      expect(named).toHaveBeenLastCalledWith("Ana, manda o relatório de vendas", "Ana");
      expect(await of("bom dia, Ana", "Ana")).toBeNull();
      // Without a name the head is as before: the message alone tells.
      expect(await of("bom dia, Ana")).toBe(called);
      expect(named).toHaveBeenLastCalledWith("bom dia, Ana", undefined);
      expect(logged()).toEqual([]);
    });

    it("is not looked for with the memories of jobs off", async () => {
      await taught();
      const named = vi.spyOn(await store.registro("chief"), "processesNamed");
      for (const options of [{ notebook: true }, { notebook: false, processes: true }]) {
        const off = memoryOver(store, { ...options, now: () => clock });
        expect((await off.turnHead("chief", ASKING))?.job ?? null).toBeNull();
      }
      expect(named).not.toHaveBeenCalled();
    });

    it("alone is left out when it cannot be told; the log says it once for each episode", async () => {
      await taught();
      const whole = await jobs.turnHead("chief", ASKING);
      let failing = true;
      before = (method) => {
        if (method === "processesNamed" && failing) throw new Error("relatório sigiloso");
      };
      expect(await jobs.turnHead("chief", ASKING)).toEqual({ ...whole, job: null });
      await jobs.turnHead("chief", ASKING);
      expect(logged()).toHaveLength(1);
      expect(logged()[0]).toMatch(/^A message was not compared with the jobs \(\w+\)\.$/);
      expect(warned).toEqual([]);
      failing = false;
      expect(await jobs.turnHead("chief", ASKING)).toEqual(whole);
      failing = true;
      await jobs.turnHead("chief", ASKING);
      expect(logged()).toHaveLength(2);
      expect(logged().join()).not.toContain("sigiloso");
    });

    it("is left out with the list when the jobs cannot be read", async () => {
      await taught();
      before = (method) => {
        if (method === "processHeads") throw new MemoryUnavailableError("corrupt");
      };
      expect((await jobs.turnHead("chief", ASKING))?.job ?? null).toBeNull();
      expect(count("processesNamed")).toBe(0);
      expect(logged()).toEqual(["Jobs not read for a turn (corrupt)."]);
    });

    it("does not hold a head that has the rest, and joins none that left", async () => {
      await taught();
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      before = (method) => (method === "processesNamed" ? held : undefined);
      const from = performance.now();
      const head = await jobs.turnHead("chief", ASKING);
      expect(performance.now() - from).toBeLessThan(TURN_HEAD_TIMEOUT_MS + 400);
      expect(head?.notebook).toContain("Open -1.");
      expect(head?.receipt?.known).toHaveProperty("jobs");
      release();
      await jobs.settled();
      expect(head?.job).toBeNull();
      expect(logged()).toEqual([]);
    });
  });
});
