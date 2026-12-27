// @vitest-environment node

import { describe, expect, it } from "vitest";
import { AGENT_INSTRUCTIONS_MAX_LENGTH } from "../shared/ipc";
import { parseConvertThread, parseCreateThread, parseSetThreadAgent } from "./thread-input";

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

describe("parseConvertThread", () => {
  const input = {
    botId: "t",
    name: "Nina",
    role: "",
    description: "",
    avatarShape: "galet",
    avatarColor: "blue",
  };

  it("takes the whole agent, and refuses what is missing or invalid", () => {
    expect(parseConvertThread({ ...input, kind: "thread" })).toEqual(input);
    for (const field of Object.keys(input)) {
      expect(() => parseConvertThread({ ...input, [field]: undefined })).toThrow();
    }
    expect(() => parseConvertThread({ ...input, name: " " })).toThrow("name is required.");
    expect(() => parseConvertThread({ ...input, avatarShape: "star" })).toThrow("avatar shape");
    expect(() => parseConvertThread({ ...input, avatarColor: "#fff" })).toThrow("avatar color");
    expect(() => parseConvertThread(null)).toThrow("Invalid thread conversion request.");
  });

  it("refuses a prompt over the limit instead of cutting it", () => {
    const max = "x".repeat(AGENT_INSTRUCTIONS_MAX_LENGTH);
    expect(parseConvertThread({ ...input, description: max }).description).toBe(max);
    expect(() => parseConvertThread({ ...input, description: `${max}x` })).toThrow("too long");
  });
});
