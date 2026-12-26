import { describe, expect, it } from "vitest";
import { isAgentModel } from "./ipc";
import {
  AGENT_PROVIDER_IDS,
  AGENT_PROVIDERS,
  isAgentProviderId,
  isBetaProvider,
  isCopilotModelId,
  isGeminiModelId,
  isGrokModelId,
  isLazyProvider,
  providerInstallCommand,
  providerOfModel,
  providerUpdateCommand,
  qualifyCopilotModel,
  qualifyGeminiModel,
  qualifyGrokModel,
  unqualifyModel,
} from "./providers";

describe("agent providers", () => {
  it("routes every model to its provider without renaming existing ids", () => {
    expect(providerOfModel("gpt-5.6-luna")).toBe("codex");
    expect(providerOfModel("gpt-6.3-astra")).toBe("codex");
    expect(providerOfModel("claude-opus-5")).toBe("claude");
    expect(providerOfModel("copilot:gpt-5.4")).toBe("copilot");
    expect(providerOfModel("copilot:claude-sonnet-4.6")).toBe("copilot");
    expect(providerOfModel("gemini:auto")).toBe("gemini");
    expect(providerOfModel("gemini:gemini-2.5-pro")).toBe("gemini");
  });

  it("qualifies Gemini model ids and accepts only well-formed ones", () => {
    expect(qualifyGeminiModel("gemini-2.5-pro")).toBe("gemini:gemini-2.5-pro");
    expect(unqualifyModel("gemini:gemini-2.5-pro")).toBe("gemini-2.5-pro");
    expect(isGeminiModelId("gemini:auto")).toBe(true);
    expect(isGeminiModelId("gemini:")).toBe(false);
    expect(isGeminiModelId("gemini:../../etc")).toBe(false);
    expect(isAgentModel("gemini:gemini-3-pro-preview")).toBe(true);
    expect(isAgentModel("gemini:a b")).toBe(false);
    expect(isLazyProvider("gemini")).toBe(true);
    expect(isLazyProvider("codex")).toBe(false);
    expect(AGENT_PROVIDERS.gemini).toMatchObject({
      label: "Gemini",
      defaultModel: "gemini:auto",
      capabilities: { bastionTools: true, askUser: true, nativeMemory: true, usage: "unavailable" },
    });
  });

  it("qualifies Grok model ids and accepts only well-formed ones", () => {
    expect(providerOfModel("grok:auto")).toBe("grok");
    expect(providerOfModel("grok:grok-4.6")).toBe("grok");
    expect(qualifyGrokModel("grok-4.6")).toBe("grok:grok-4.6");
    expect(unqualifyModel("grok:grok-4.6")).toBe("grok-4.6");
    expect(isGrokModelId("grok:auto")).toBe(true);
    expect(isGrokModelId("grok:")).toBe(false);
    expect(isGrokModelId("grok:../../etc")).toBe(false);
    expect(isAgentModel("grok:grok-4.6")).toBe(true);
    expect(isAgentModel("grok:a b")).toBe(false);
    expect(isLazyProvider("grok")).toBe(true);
    expect(AGENT_PROVIDERS.grok).toMatchObject({
      label: "Grok",
      runtimeLabel: "Grok Build",
      defaultModel: "grok:auto",
      beta: true,
      capabilities: { bastionTools: true, askUser: true, nativeMemory: true, usage: "unavailable" },
    });
  });

  it("qualifies and unqualifies Copilot model ids", () => {
    expect(qualifyCopilotModel("claude-sonnet-4.6")).toBe("copilot:claude-sonnet-4.6");
    expect(unqualifyModel("copilot:claude-sonnet-4.6")).toBe("claude-sonnet-4.6");
    expect(unqualifyModel("claude-opus-5")).toBe("claude-opus-5");
  });

  it("accepts well-formed Copilot and Codex ids and the static catalog only", () => {
    expect(isCopilotModelId("copilot:gpt-5.4")).toBe(true);
    expect(isCopilotModelId("copilot:")).toBe(false);
    expect(isCopilotModelId("copilot:../../etc")).toBe(false);
    expect(isCopilotModelId(`copilot:${"a".repeat(101)}`)).toBe(false);
    expect(isAgentModel("copilot:gpt-5.4")).toBe(true);
    expect(isAgentModel("gpt-5.6-sol")).toBe(true);
    expect(isAgentModel("gpt-6.3-astra")).toBe(true);
    expect(isAgentModel("gpt-")).toBe(false);
    expect(isAgentModel("gpt-../../etc")).toBe(false);
    expect(isAgentModel("codex-auto-review")).toBe(false);
  });

  it("declares capabilities for every provider", () => {
    expect(AGENT_PROVIDER_IDS).toEqual(["codex", "claude", "copilot", "gemini", "grok"]);
    expect(isAgentProviderId("copilot")).toBe(true);
    expect(isAgentProviderId("gemini")).toBe(true);
    expect(isAgentProviderId("grok")).toBe(true);
    expect(isAgentProviderId("xai")).toBe(false);
    expect(AGENT_PROVIDERS.copilot.capabilities).toMatchObject({
      workspaceTools: true,
      bastionTools: true,
      askUser: true,
      nativeMemory: true,
      usage: "reported",
    });
    expect(AGENT_PROVIDERS.claude.capabilities.usage).toBe("unavailable");
  });

  it("labels the providers not yet tested with a real account as beta", () => {
    expect(isBetaProvider("gemini")).toBe(true);
    expect(isBetaProvider("grok")).toBe(true);
    expect(isBetaProvider("codex")).toBe(false);
    expect(isBetaProvider("claude")).toBe(false);
    expect(isBetaProvider("copilot")).toBe(false);
  });

  it("gives each provider an install command for macOS and Linux, and one for Windows", () => {
    expect(providerInstallCommand("codex", "darwin")).toBe("npm install -g @openai/codex");
    expect(providerInstallCommand("claude", "linux")).toBe(
      "curl -fsSL https://claude.ai/install.sh | bash",
    );
    expect(providerInstallCommand("claude", "win32")).toBe(
      "irm https://claude.ai/install.ps1 | iex",
    );
    expect(providerInstallCommand("copilot", "darwin")).toBe("npm install -g @github/copilot");
    expect(providerInstallCommand("copilot", "win32")).toBe("winget install GitHub.Copilot");
    expect(providerInstallCommand("gemini", "win32")).toBe(
      "irm https://antigravity.google/cli/install.ps1 | iex",
    );
    expect(providerInstallCommand("grok", "linux")).toBe(
      "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
    );
  });

  it("updates an outdated CLI with the install command, except where the update differs", () => {
    expect(providerUpdateCommand("copilot", "win32")).toBe("winget upgrade GitHub.Copilot");
    expect(providerUpdateCommand("copilot", "darwin")).toBe("npm install -g @github/copilot");
    expect(providerUpdateCommand("codex", "win32")).toBe("npm install -g @openai/codex");
  });
});
