// @vitest-environment node

import { describe, expect, it } from "vitest";
import { LEGACY_BOT_AVATAR_SHAPES } from "../shared/ipc";
import { parseUpdateBot } from "./update-bot-input";

describe("parseUpdateBot", () => {
  it.each(Object.entries(LEGACY_BOT_AVATAR_SHAPES))(
    "accepts the legacy shape %s and normalizes it to %s",
    (legacy, bastion) => {
      expect(parseUpdateBot({ botId: "chief", avatarShape: legacy })).toEqual({
        botId: "chief",
        avatarShape: bastion,
      });
    },
  );

  it("keeps Bastion shapes and explicit colors as sent", () => {
    expect(
      parseUpdateBot({ botId: "chief", avatarShape: "poulpe", avatarColor: "magenta" }),
    ).toEqual({ botId: "chief", avatarShape: "poulpe", avatarColor: "magenta" });
    expect(parseUpdateBot({ botId: "chief", avatarColor: "auto" })).toEqual({
      botId: "chief",
      avatarColor: "auto",
    });
  });

  it("accepts the research opt-in as a boolean only", () => {
    expect(parseUpdateBot({ botId: "chief", acceptsResearch: true })).toEqual({
      botId: "chief",
      acceptsResearch: true,
    });
    expect(() => parseUpdateBot({ botId: "chief", acceptsResearch: "yes" })).toThrow(
      "Invalid acceptsResearch.",
    );
  });

  it("accepts a well-formed fallback model or null, and nothing else", () => {
    expect(parseUpdateBot({ botId: "chief", fallbackModel: "copilot:gpt-5.4" })).toEqual({
      botId: "chief",
      fallbackModel: "copilot:gpt-5.4",
    });
    expect(parseUpdateBot({ botId: "chief", fallbackModel: null })).toEqual({
      botId: "chief",
      fallbackModel: null,
    });
    expect(() => parseUpdateBot({ botId: "chief", fallbackModel: "o3" })).toThrow(
      "Invalid fallback model.",
    );
  });

  it("rejects unknown shapes, colors and malformed requests", () => {
    expect(() => parseUpdateBot({ botId: "chief", avatarShape: "star" })).toThrow(
      "Invalid avatar shape.",
    );
    expect(() => parseUpdateBot({ botId: "chief", avatarShape: "toString" })).toThrow(
      "Invalid avatar shape.",
    );
    expect(() => parseUpdateBot({ botId: "chief", avatarColor: "pink" })).toThrow(
      "Invalid avatar color.",
    );
    expect(() => parseUpdateBot({ avatarShape: "blob" })).toThrow("botId is required.");
    expect(() => parseUpdateBot(null)).toThrow("Invalid bot update request.");
  });

  it("accepts prompts up to 8000 characters and rejects longer ones", () => {
    expect(parseUpdateBot({ botId: "chief", description: "a".repeat(8_000) })).toEqual({
      botId: "chief",
      description: "a".repeat(8_000),
    });
    expect(() => parseUpdateBot({ botId: "chief", description: "a".repeat(8_001) })).toThrow(
      "max 8,000 characters",
    );
  });
});
