// @vitest-environment node

import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registroPath } from "./memory";
import { MEMORY_UNAVAILABLE_CODE, MEMORY_UNAVAILABLE_TEXT } from "./memory/agent-memory";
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

    const file = new DatabaseSync(registroPath(bench.userData, "chief"));
    const damaged = file.prepare("UPDATE events_fts_data SET block = ? WHERE id = 10");
    expect(damaged.run(Buffer.alloc(64, 0xff)).changes).toBe(1);
    file.close();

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
