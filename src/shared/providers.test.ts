import { describe, expect, it } from "vitest";
import { isAgentModel } from "./ipc";
import {
  AGENT_PROVIDER_IDS,
  AGENT_PROVIDERS,
  isAgentProviderId,
  isCopilotModelId,
  providerOfModel,
  qualifyCopilotModel,
  unqualifyModel,
} from "./providers";

describe("agent providers", () => {
  it("routes every model to its provider without renaming existing ids", () => {
    expect(providerOfModel("gpt-5.6-luna")).toBe("codex");
    expect(providerOfModel("claude-opus-5")).toBe("claude");
    expect(providerOfModel("copilot:gpt-5.4")).toBe("copilot");
    expect(providerOfModel("copilot:claude-sonnet-4.6")).toBe("copilot");
  });

  it("qualifies and unqualifies Copilot model ids", () => {
    expect(qualifyCopilotModel("claude-sonnet-4.6")).toBe("copilot:claude-sonnet-4.6");
    expect(unqualifyModel("copilot:claude-sonnet-4.6")).toBe("claude-sonnet-4.6");
    expect(unqualifyModel("claude-opus-5")).toBe("claude-opus-5");
  });

  it("accepts well-formed Copilot ids and the static catalog only", () => {
    expect(isCopilotModelId("copilot:gpt-5.4")).toBe(true);
    expect(isCopilotModelId("copilot:")).toBe(false);
    expect(isCopilotModelId("copilot:../../etc")).toBe(false);
    expect(isCopilotModelId(`copilot:${"a".repeat(101)}`)).toBe(false);
    expect(isAgentModel("copilot:gpt-5.4")).toBe(true);
    expect(isAgentModel("gpt-5.6-sol")).toBe(true);
    expect(isAgentModel("gpt-4")).toBe(false);
  });

  it("declares capabilities for every provider", () => {
    expect(AGENT_PROVIDER_IDS).toEqual(["codex", "claude", "copilot"]);
    expect(isAgentProviderId("copilot")).toBe(true);
    expect(isAgentProviderId("gemini")).toBe(false);
    expect(AGENT_PROVIDERS.copilot.capabilities).toMatchObject({
      workspaceTools: true,
      bastionTools: true,
      askUser: true,
      nativeMemory: true,
      usage: "reported",
    });
    expect(AGENT_PROVIDERS.claude.capabilities.usage).toBe("unavailable");
  });
});
