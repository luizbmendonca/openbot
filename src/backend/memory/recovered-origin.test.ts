// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentMemory } from "./agent-memory";
import { type MemoryWorkGenerator, runMemoryWork, startWorkCursor } from "./consolidator";
import { type MemoryEventInput, messageKey, toolCallKey, toolResultKey } from "./events";
import {
  acpNativeToolCall,
  acpNativeToolResult,
  type NativeToolItem,
  nativeToolCall,
  nativeToolResult,
} from "./native-tools";
import { buildProcesses, firstProcessState } from "./process-builder";
import { labelRequest, labelsDue } from "./process-labels";
import { codexStoredTurns, recoveredEvents, type StoredTurn } from "./recovered-tools";
import { MemoryStore, type Registro } from "./registro";
import { MemoryWorkStore } from "./work-store";

/**
 * A recovered entry over a real record: it is what live capture would have written, and nothing
 * that acts by itself is born from it. Memory has a clock of its own here, and so has everything
 * that is asked of it: the system's date plays no part.
 */

const ZONE = "America/Sao_Paulo";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 2027-01-04 09:00, a Monday, in ZONE. */
const NINE = Date.parse("2027-01-04T12:00:00Z");
/** What only a recovered entry says. */
const OLD = "PROTOCOL-7731-QX";

let root: string;
let store: MemoryStore;
let registro: Registro;
let now: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-recovered-origin-"));
  store = new MemoryStore(root);
  registro = await store.registro("chief");
  now = NINE;
});
afterEach(async () => {
  await store.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** A turn of the time before the record, with these steps. */
const oldTurn = (turnId: string, steps = 3): StoredTurn => ({
  turnId,
  at: NINE - 30 * DAY,
  running: false,
  tools: Array.from({ length: steps }, (_, step) => [
    { item: nativeToolCall(`c${step}`, "shell", { command: OLD }), at: null },
    { item: nativeToolResult(`c${step}`, "shell", OLD, false), at: null },
  ]).flat(),
});
const recovered = async (...turns: StoredTurn[]) =>
  recoveredEvents(turns, {
    provider: "codex",
    recorded: await registro.recorded(),
    now,
    firstLiveAt: null,
  });
/** Brings them into the record, and says how many there were. */
const recover = async (...turns: StoredTurn[]): Promise<number> => {
  const events = await recovered(...turns);
  await registro.appendMany(events);
  return events.length;
};

/** A live turn: what she asks, two steps and the answer. */
async function job(turnId: string, text: string): Promise<void> {
  const event = (more: Partial<MemoryEventInput>): MemoryEventInput => {
    now += MINUTE;
    return {
      key: `${turnId}:${now}`,
      at: now,
      kind: "message",
      actor: "person",
      visibility: "search",
      provider: "codex",
      turnId,
      text,
      ...more,
    };
  };
  const step = (callId: string) => [
    event({
      key: toolCallKey(turnId, callId),
      kind: "tool_call",
      actor: "agent",
      tool: "scenario.sales",
      callId,
      text: '{"week":1}',
    }),
    event({
      key: toolResultKey(turnId, callId),
      kind: "tool_result",
      actor: "tool",
      tool: "scenario.sales",
      callId,
      text: "120",
    }),
  ];
  await registro.appendMany([
    event({ key: messageKey(turnId) }),
    ...step("l1"),
    ...step("l2"),
    event({ kind: "answer", actor: "agent", text: "Pronto, o relatório está em report.md." }),
  ]);
}

describe("nothing is born from a recovered entry", () => {
  it("no upkeep request, and no line of one that other entries make", async () => {
    await startWorkCursor(registro);
    const requests: string[] = [];
    const work = new MemoryWorkStore(root, { now: () => now, timeZone: ZONE, notes: true });
    const generate: MemoryWorkGenerator = async (request) => {
      requests.push(JSON.stringify(request));
      request.onUsage({ inputTokens: 1_500, outputTokens: 60 });
      return JSON.stringify({ operations: [] });
    };
    const pass = () =>
      runMemoryWork({
        botId: "chief",
        registro,
        provider: "codex",
        model: { model: "gpt-5.6-luna", effort: "low" },
        generate,
        store: work,
        now: () => now,
        timeZone: ZONE,
        stillIdle: () => true,
      });
    expect(await recover(oldTurn("t1"), oldTurn("t2"))).toBe(12);
    expect(await pass()).toMatchObject({ outcome: "skipped", code: "no_material", more: false });
    expect(requests).toEqual([]);

    await job("live", "O teto do projeto fica em R$ 35 mil, pode registrar isso.");
    await recover(oldTurn("t3"));
    now += DAY;
    expect(await pass()).toMatchObject({ outcome: "nothing", entries: 6 });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("R$ 35 mil");
    expect(requests[0]).not.toContain(OLD);
  });

  it("no memory of a job, and no change in those of other jobs", async () => {
    await registro.startProcesses(firstProcessState);
    const build = () =>
      buildProcesses({
        registro,
        start: async () => ({
          ...(await registro.startProcesses(firstProcessState)),
          underWay: null,
        }),
        now: () => now,
        timeZone: ZONE,
      });
    await recover(oldTurn("t1", 20));
    expect(await build()).toEqual([]);
    expect(await registro.processHeads()).toEqual([]);

    await job("live", "Faça o relatório de vendas");
    expect(await build()).toHaveLength(1);
    const memories = async () =>
      registro.processes((await registro.processHeads()).map(({ id }) => id));
    const before = await memories();
    expect(before).toHaveLength(1);
    // Also when the entries stand in that very turn, which `recoveredEvents` never gives.
    expect(await recovered(oldTurn("live"))).toEqual([]);
    await registro.appendMany(
      (await recovered(oldTurn("t2"))).map((event) => ({
        ...event,
        key: `live:${event.key}`,
        turnId: "live",
        at: now,
      })),
    );
    await recover(oldTurn("t3"));
    expect(await build()).toEqual([]);
    expect(await memories()).toEqual(before);
    expect(JSON.stringify(before)).not.toContain(OLD);
  });

  it("no label, and no line of the request for one", async () => {
    await registro.startProcesses(firstProcessState);
    const start = async () => ({
      ...(await registro.startProcesses(firstProcessState)),
      underWay: null,
    });
    const build = () => buildProcesses({ registro, start, now: () => now, timeZone: ZONE });
    const due = () => labelsDue(registro, { now, ignoreWaits: true });
    await recover(oldTurn("t1"));
    await build();
    expect((await due()).jobs).toEqual([]);

    await job("live", "Faça o relatório de vendas");
    await recover(oldTurn("t2"));
    await build();
    const jobs = await due();
    expect(jobs.jobs).toHaveLength(1);
    const request = await labelRequest(registro, jobs, {
      provider: "codex",
      now,
      timeZone: ZONE,
      switchedOn: null,
    });
    expect(request.prompt).toContain("relatório de vendas");
    expect(`${request.system}${request.prompt}`).not.toContain(OLD);
    const origins = new Set(
      (await registro.eventsByIds(request.entryIds)).map(({ origin }) => origin),
    );
    expect([...origins]).toEqual(["live"]);
  });
});

describe("a recovered entry", () => {
  /** What live capture records of these, and what recovery makes of them, by key. */
  const compared = async (
    provider: string,
    capture: (memory: AgentMemory) => void,
    turn: StoredTurn,
  ) => {
    const memory = new AgentMemory(store, {
      providerOf: () => provider,
      onUnavailable: () => undefined,
      now: () => now,
      notebook: false,
    });
    capture(memory);
    memory.nativeToolsEnded("scout", turn.turnId);
    const live = await memory.recordedEvents("scout");
    await memory.close();
    const again = await store.registro("other");
    await again.appendMany(
      recoveredEvents([turn], { provider, recorded: [], now, firstLiveAt: null }),
    );
    const plain = (events: typeof live) =>
      events
        .map(({ id: _, origin: __, ...event }) => event)
        .sort((left, right) => left.key.localeCompare(right.key));
    return { live: plain(live), recovered: plain(await again.events()) };
  };

  it("is what live capture writes of the same Codex items, but for its origin", async () => {
    const times = { startedAtMs: NINE, completedAtMs: NINE };
    const command = {
      ...times,
      type: "commandExecution",
      id: "exec-1",
      command: "/bin/bash -lc 'echo NUMBER-2026-001; exit 3'",
      cwd: "/ws",
      status: "failed",
      aggregatedOutput: "NUMBER-2026-001\n",
      exitCode: 3,
    };
    const own = {
      ...times,
      type: "dynamicToolCall",
      id: "exec-2",
      namespace: "openbot",
      tool: "send_message",
      arguments: { recipientBotIds: ["scout"], text: "Olá\nvocê" },
      status: "completed",
      contentItems: [
        { type: "inputText", text: "Sent." },
        { type: "inputImage", imageUrl: "data:image/png;base64,AAAA" },
      ],
      success: true,
    };
    const { live, recovered } = await compared(
      "codex",
      (memory) => {
        memory.nativeTool("scout", "t1", command, true);
        const call = {
          threadId: "th",
          turnId: "t1",
          callId: own.id,
          namespace: own.namespace,
          tool: own.tool,
          arguments: own.arguments,
        };
        memory.toolCalled("scout", call);
        memory.toolAnswered("scout", call, {
          contentItems: own.contentItems as never,
          success: own.success,
        });
      },
      codexStoredTurns({ id: "th", turns: [{ id: "t1", items: [command, own] }] })[0],
    );
    expect(live).toHaveLength(4);
    expect(recovered).toEqual(live);
  });

  it.each(["claude", "gemini"])(
    "is that also for %s, with the kind of an ACP call",
    async (provider) => {
      const items: NativeToolItem[] = [
        nativeToolCall("a", "Bash", { command: "ls" }),
        nativeToolResult("a", "Bash", "x", true),
      ];
      if (provider === "gemini") {
        for (const more of [{ rawInput: { path: "/ws/a" } }, {}]) {
          const state = {
            toolCallId: `b${Object.keys(more).length}`,
            title: "Reads a file",
            kind: "read",
            status: "completed",
            rawOutput: "text of the file",
            ...more,
          };
          const result = acpNativeToolResult(state);
          items.push(acpNativeToolCall(state), ...(result ? [result] : []));
        }
      }
      const { live, recovered } = await compared(
        provider,
        (memory) => {
          for (const item of items) memory.nativeTool("scout", "t1", item, true);
        },
        {
          turnId: "t1",
          at: null,
          running: false,
          tools: items.map((item) => ({ item, at: NINE })),
        },
      );
      expect(live).toHaveLength(items.length);
      expect(recovered).toEqual(live);
    },
  );
});
