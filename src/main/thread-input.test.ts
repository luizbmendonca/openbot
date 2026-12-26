// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseCreateThread, parseSetThreadAgent } from "./thread-input";

describe("parseCreateThread", () => {
  it("accepts no input or an agent, and nothing else", () => {
    expect(parseCreateThread(undefined)).toEqual({});
    expect(parseCreateThread({ extra: true })).toEqual({});
    expect(parseCreateThread({ agentId: "lia" })).toEqual({ agentId: "lia" });
    expect(() => parseCreateThread({ agentId: " " })).toThrow("agentId is required.");
    expect(() => parseCreateThread({ agentId: null })).toThrow("agentId is required.");
    expect(() => parseCreateThread("lia")).toThrow("Invalid thread request.");
  });
});

describe("parseSetThreadAgent", () => {
  it("takes an agent, or an explicit null to remove it", () => {
    expect(parseSetThreadAgent({ botId: "t", agentId: "lia", x: 1 })).toEqual({
      botId: "t",
      agentId: "lia",
    });
    expect(parseSetThreadAgent({ botId: "t", agentId: null })).toEqual({
      botId: "t",
      agentId: null,
    });
    expect(() => parseSetThreadAgent({ botId: "t" })).toThrow("agentId is required.");
    expect(() => parseSetThreadAgent({ agentId: "lia" })).toThrow("botId is required.");
    expect(() => parseSetThreadAgent([])).toThrow("Invalid thread agent request.");
  });
});
