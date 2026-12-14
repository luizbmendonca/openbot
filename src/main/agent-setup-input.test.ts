// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseConfirmSetup, parseDraftSetup, parseSaveSetupStep } from "./agent-setup-input";

describe("parseSaveSetupStep", () => {
  it("accepts a stage with a trimmed identity and answers", () => {
    expect(
      parseSaveSetupStep({
        botId: "bot-1",
        stage: "identity",
        name: " Contract reviewer ",
        purpose: " Reviews supplier contracts ",
        answers: { scope: ["Supplier contracts"] },
      }),
    ).toEqual({
      botId: "bot-1",
      stage: "identity",
      name: "Contract reviewer",
      purpose: "Reviews supplier contracts",
      answers: { scope: ["Supplier contracts"] },
    });
    expect(parseSaveSetupStep({ botId: "bot-1", stage: "review" })).toEqual({
      botId: "bot-1",
      stage: "review",
    });
  });

  it("rejects malformed requests", () => {
    expect(() => parseSaveSetupStep(null)).toThrow("Invalid agent setup request.");
    expect(() => parseSaveSetupStep({ stage: "review" })).toThrow("botId is required.");
    expect(() => parseSaveSetupStep({ botId: "bot-1", stage: "done" })).toThrow(
      "Invalid setup stage.",
    );
    expect(() => parseSaveSetupStep({ botId: "bot-1", stage: "identity", name: "  " })).toThrow(
      "Agent name is required.",
    );
    expect(() =>
      parseSaveSetupStep({ botId: "bot-1", stage: "identity", name: "x".repeat(81) }),
    ).toThrow("Agent name is too long");
    expect(() =>
      parseSaveSetupStep({ botId: "bot-1", stage: "identity", purpose: "x".repeat(201) }),
    ).toThrow("Purpose is too long");
    expect(() => parseSaveSetupStep({ botId: "bot-1", stage: "identity", purpose: 3 })).toThrow(
      "Purpose is required.",
    );
    expect(() =>
      parseSaveSetupStep({ botId: "bot-1", stage: "review", answers: { scope: "yes" } }),
    ).toThrow("Invalid answers.");
    expect(() =>
      parseSaveSetupStep({
        botId: "bot-1",
        stage: "review",
        answers: { a: [], b: [], c: [], d: [] },
      }),
    ).toThrow("Too many answers.");
  });

  it("rejects reserved and overlong answer ids", () => {
    for (const id of ["__proto__", "constructor", "prototype"]) {
      expect(() =>
        parseSaveSetupStep({
          botId: "bot-1",
          stage: "review",
          answers: JSON.parse(`{"${id}":["x"]}`) as unknown,
        }),
      ).toThrow("Invalid answers.");
    }
    expect(() =>
      parseSaveSetupStep({ botId: "bot-1", stage: "review", answers: { ["x".repeat(41)]: ["x"] } }),
    ).toThrow("Invalid answers.");
    expect(
      parseSaveSetupStep({ botId: "bot-1", stage: "review", answers: { ["x".repeat(40)]: ["x"] } })
        .answers,
    ).toEqual({ ["x".repeat(40)]: ["x"] });
  });
});

describe("parseConfirmSetup", () => {
  it("accepts a prompt up to the instructions cap", () => {
    expect(parseConfirmSetup({ botId: "bot-1", prompt: "Review contracts." })).toEqual({
      botId: "bot-1",
      prompt: "Review contracts.",
    });
    expect(parseConfirmSetup({ botId: "bot-1", prompt: "x".repeat(8_000) }).prompt).toHaveLength(
      8_000,
    );
  });

  it("rejects empty, oversized and malformed prompts", () => {
    expect(() => parseConfirmSetup({ botId: "bot-1", prompt: "   " })).toThrow(
      "The prompt is required.",
    );
    expect(() => parseConfirmSetup({ botId: "bot-1", prompt: "x".repeat(8_001) })).toThrow(
      "max 8,000 characters",
    );
    expect(() => parseConfirmSetup({ botId: "", prompt: "Hi" })).toThrow("botId is required.");
    expect(() => parseConfirmSetup("prompt")).toThrow("Invalid agent setup request.");
  });
});

describe("parseDraftSetup", () => {
  it("accepts the two drafting phases", () => {
    expect(parseDraftSetup({ botId: "bot-1", phase: "questions" })).toEqual({
      botId: "bot-1",
      phase: "questions",
    });
    expect(parseDraftSetup({ botId: "bot-1", phase: "prompt", extra: 1 })).toEqual({
      botId: "bot-1",
      phase: "prompt",
    });
  });

  it("rejects malformed requests", () => {
    expect(() => parseDraftSetup(null)).toThrow("Invalid agent setup request.");
    expect(() => parseDraftSetup({ phase: "questions" })).toThrow("botId is required.");
    expect(() => parseDraftSetup({ botId: "bot-1", phase: "answers" })).toThrow(
      "Invalid draft phase.",
    );
  });
});

describe("parseSaveSetupStep useTemplate", () => {
  it("accepts only true", () => {
    expect(parseSaveSetupStep({ botId: "bot-1", stage: "review", useTemplate: true })).toEqual({
      botId: "bot-1",
      stage: "review",
      useTemplate: true,
    });
    expect(() =>
      parseSaveSetupStep({ botId: "bot-1", stage: "review", useTemplate: "yes" }),
    ).toThrow("Invalid agent setup request.");
  });
});
