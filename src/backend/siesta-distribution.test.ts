// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MemoryStrategyRegistry, type MemoryTurn } from "./memory-strategies";
import { createSiestaStrategy as distributed } from "./siesta-distribution";
import { createSiestaStrategy as localPilot } from "./siesta-strategy";

it("preserves the local book choice and applies an erasure across pilot and distribution builds", async () => {
  const profile = mkdtempSync(join(tmpdir(), "openbot-distribution-"));
  const values = new Map([
    ["private", "O marcador é CERAMICA-942."],
    ["public", "Escolhi Cedro."],
  ]);
  const turn: MemoryTurn = {
    conversationId: "cedro",
    messageId: "now",
    revision: 1,
    target: {},
    budget: 4096,
    query: "",
    isCurrent: () => true,
    source: (id) => values.get(id) ?? null,
    sourceAuthor: () => "user",
  };
  let engine = localPilot(profile);
  try {
    for (const [sourceId, excerpt] of values) {
      await engine.execute!(turn, "note", {
        sourceId,
        excerpt,
        text: '"' + excerpt + '"',
        tag: "said",
      });
    }
    engine.close?.();
    engine = distributed(profile);
    const state = new MemoryStrategyRegistry([engine]).describe("siesta", 1, {});
    expect(state).toMatchObject({ selected: "siesta", effective: null });
    expect(state.choices.filter((c) => c.available).map((c) => c.id)).toEqual([
      "native",
      "openbot",
    ]);
    expect(state.choices.find((c) => c.id === "siesta")?.reason).toContain("redistribute");
    await expect(engine.prepare(turn)).rejects.toThrow("local pilot");
    values.delete("private");
    engine.withdraw!({
      conversationId: turn.conversationId,
      sourceIds: ["private"],
      reason: "erase",
      source: turn.source,
    });
    engine.close?.();
    expect(readFileSync(join(profile, "siesta.sqlite")).includes(Buffer.from("CERAMICA-942"))).toBe(
      false,
    );
    engine = localPilot(profile);
    const view = await engine.prepare(turn);
    expect(view.text).toContain("Escolhi Cedro.");
    expect(view.sourceIds).toEqual(["public"]);
  } finally {
    engine.close?.();
    rmSync(profile, { recursive: true, force: true });
  }
});
