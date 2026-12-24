// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore, registroPath } from "./memory";
import { MEMORY_UNAVAILABLE_CODE, MEMORY_UNAVAILABLE_TEXT } from "./memory/agent-memory";
import { breakMessageIndex, breakSearchIndex } from "./testing/damaged-record";
import { type Bastion, MemoryBench } from "./testing/memory-bench";
import type { ScriptedCall } from "./testing/memory-providers";

/**
 * What the person is told, in a real AgentService over a provider fake, when the file of an
 * agent's record is really damaged: once, however many messages she sends, and what is true.
 */

const MINUTE = 60_000;

let bench: MemoryBench;
let now: number;

beforeEach(async () => {
  now = Date.parse("2026-12-24T17:00:00Z");
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  bench = await MemoryBench.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.close();
});

const search: ScriptedCall = {
  namespace: "bastion_memory",
  tool: "search",
  arguments: { query: "protocolo" },
};
const timeline: ScriptedCall = {
  namespace: "bastion_memory",
  tool: "timeline",
  arguments: { from: "2026-12-24" },
};

const cards = (bastion: Bastion) =>
  bastion.events.flatMap((event) =>
    event.type === "error" && event.code === MEMORY_UNAVAILABLE_CODE ? [event.message] : [],
  );

describe("a record whose search index is damaged", () => {
  it.each<[string, ScriptedCall[], boolean[]]>([
    ["a search and a timeline", [search, timeline], [false, true]],
    ["a search", [search], [false]],
    ["no memory tool", [], []],
  ])("says once that nothing is recorded, with %s in each turn", async (_name, calls, works) => {
    const provider = await bench.provider("claude");
    const start = () => bench.start(provider, { clock: () => now, timeZone: "America/Sao_Paulo" });
    const before = await start();
    await before.agent("chief");
    await before.turn("chief", "Qual era o protocolo?");
    await before.agents.stop();

    breakSearchIndex(registroPath(bench.userData, "chief"));

    const bastion = await start();
    for (let index = 0; index < 5; index += 1) {
      now += MINUTE;
      await bastion.turn("chief", `Depois ${index}`, { calls });
    }
    const answers = (await provider.answers()).map(({ success }) => success);
    expect(answers).toEqual(Array.from({ length: 5 }, () => works).flat());
    expect(cards(bastion)).toEqual([MEMORY_UNAVAILABLE_TEXT]);
  });
});

describe("a record with one damaged page of an index", () => {
  it.each(["claude", "codex"] as const)(
    "says once that nothing is recorded while only the answers are, on %s",
    async (name) => {
      const provider = await bench.provider(name);
      const start = () =>
        bench.start(provider, { clock: () => now, timeZone: "America/Sao_Paulo" });
      const before = await start();
      await before.agent("chief");
      await before.turn("chief", "Qual era o protocolo?");
      await before.agents.stop();

      const store = new MemoryStore(bench.userData);
      const old = { visibility: "search", provider: name } as const;
      await (await store.registro("chief")).appendMany(
        Array.from({ length: 400 }, (_, index) => index).flatMap((index) => [
          {
            ...old,
            key: `msg:old-${index}`,
            at: now - 2 * MINUTE,
            kind: "message" as const,
            actor: "person" as const,
            text: `Antiga ${index}`,
          },
          {
            ...old,
            key: `msg:old-answer-${index}`,
            at: now - 2 * MINUTE,
            kind: "answer" as const,
            actor: "agent" as const,
            // Sorts before any turn of a provider, so that none shares a page with the messages.
            turnId: `!old-${String(index).padStart(4, "0")}`,
            text: `Resposta antiga ${index}`,
          },
        ]),
      );
      await store.close();
      breakMessageIndex(registroPath(bench.userData, "chief"));

      const bastion = await start();
      for (let index = 0; index < 5; index += 1) {
        now += MINUTE;
        await bastion.turn("chief", `Depois ${index}`);
      }
      await bastion.agents.stop();
      const kept = await bench.record("chief");
      expect(kept.filter(({ text }) => text.startsWith("Depois"))).toEqual([]);
      // The one of the first run too.
      expect(
        kept.filter(({ kind, origin }) => kind === "answer" && origin === "live"),
      ).toHaveLength(6 + 400);
      expect(cards(bastion)).toEqual([MEMORY_UNAVAILABLE_TEXT]);
    },
  );
});
