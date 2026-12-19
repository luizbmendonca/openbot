// @vitest-environment node
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentPromptQuestion,
  ConversationBreak,
  ConversationMessage,
  QueueDelivery,
} from "../../shared/ipc";
import type { DynamicToolCallParams } from "../protocol";
import {
  AgentMemory,
  type AgentMemoryStore,
  MEMORY_IMAGE_PLACEHOLDER,
  MEMORY_PROMPT_TOOL,
  MEMORY_SECRET_PLACEHOLDER,
  MEMORY_UNAVAILABLE_CODE,
  MEMORY_UNAVAILABLE_TEXT,
} from "./agent-memory";
import type { MemoryEvent, MemoryEventInput } from "./events";
import {
  type MemoryAppendResult,
  MemoryStore,
  MemoryUnavailableError,
  registroPath,
} from "./registro";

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
function memoryOver(target: AgentMemoryStore): AgentMemory {
  return new AgentMemory(target, {
    providerOf: (botId) => providers.get(botId) ?? null,
    onUnavailable: (botId) => warned.push(botId),
    now: () => {
      clock += MINUTE;
      return clock;
    },
  });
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
    expect(event).toMatchObject({ key: "msg:delivery-1", actor: "person", text: "" });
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
        return {
          append: (event: MemoryEventInput): Promise<MemoryAppendResult> => {
            writes += 1;
            return writes === 2
              ? Promise.reject(new MemoryUnavailableError("io"))
              : registro.append(event);
          },
        };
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
        return {
          append: (event: MemoryEventInput): Promise<MemoryAppendResult> => {
            if (closedOnce) return registro.append(event);
            closedOnce = true;
            return Promise.reject(new MemoryUnavailableError("closed"));
          },
        };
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
