import { describe, expect, it } from "vitest";
import { parseUpdateMemoryUpkeep } from "./memory-upkeep-input";

describe("parseUpdateMemoryUpkeep", () => {
  it("takes the switches, a limit that is a choice, and whose use to answer with", () => {
    for (const input of [
      {},
      { enabled: false },
      { notes: true },
      { enabled: true, notes: false },
      { enabled: true, dailyLimitTokens: 50_000 },
      { dailyLimitTokens: 500_000, botId: "chief" },
    ]) {
      expect(parseUpdateMemoryUpkeep(input)).toEqual(input);
    }
    expect(parseUpdateMemoryUpkeep({ enabled: undefined, notes: undefined })).toEqual({});
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["a list", [true]],
    ["a text", "off"],
    ["an unknown key", { enabled: true, runs: [] }],
    ["an unknown key alone", { limit: 50_000 }],
    ["a switch that is a text", { enabled: "false" }],
    ["a switch that is null", { enabled: null }],
    ["a switch for notes that is a text", { notes: "true" }],
    ["a switch for notes that is a number", { notes: 1 }],
    ["a switch for notes that is null", { enabled: true, notes: null }],
    ["a limit that is no choice", { dailyLimitTokens: 100_001 }],
    ["a limit that is a text", { dailyLimitTokens: "100000" }],
    ["no limit", { dailyLimitTokens: Number.POSITIVE_INFINITY }],
    ["a limit of zero", { dailyLimitTokens: 0 }],
    ["an agent that is no id", { botId: 7 }],
    ["an empty id", { botId: " " }],
  ])("refuses %s", (_name, input) => {
    expect(() => parseUpdateMemoryUpkeep(input)).toThrow(/^Invalid /);
  });
});
