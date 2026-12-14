import type {
  AgentModelId,
  AgentProviderCapabilities,
  AgentProviderId,
  CopilotModelId,
} from "./ipc";

/** Static facts about each agent provider. Its runtime state lives in AgentProviderStatus. */
export interface AgentProviderDefinition {
  id: AgentProviderId;
  /** Short name shown in pickers and labels. */
  label: string;
  /** The local runtime Bastion drives for this provider. */
  runtimeLabel: string;
  /** Command the user runs to sign in to the provider's CLI. */
  signInCommand: string;
  /** Model new agents of this provider start with; null when the catalog decides. */
  defaultModel: AgentModelId | null;
  capabilities: AgentProviderCapabilities;
}

export const AGENT_PROVIDER_IDS = [
  "codex",
  "claude",
  "copilot",
] as const satisfies readonly AgentProviderId[];

export const AGENT_PROVIDERS: Record<AgentProviderId, AgentProviderDefinition> = {
  codex: {
    id: "codex",
    label: "Codex",
    runtimeLabel: "Codex CLI",
    signInCommand: "codex login",
    defaultModel: "gpt-5.6-luna",
    capabilities: {
      workspaceTools: true,
      bastionTools: true,
      askUser: true,
      browser: true,
      computerUse: true,
      nativeMemory: true,
      usage: "reported",
    },
  },
  claude: {
    id: "claude",
    label: "Claude",
    runtimeLabel: "Claude Code",
    signInCommand: "claude auth login",
    defaultModel: "claude-opus-5",
    capabilities: {
      workspaceTools: true,
      bastionTools: true,
      askUser: true,
      browser: true,
      computerUse: false,
      nativeMemory: true,
      usage: "unavailable",
    },
  },
  copilot: {
    id: "copilot",
    label: "GitHub Copilot",
    runtimeLabel: "Copilot CLI",
    signInCommand: "copilot login",
    defaultModel: "copilot:auto",
    capabilities: {
      workspaceTools: true,
      bastionTools: true,
      askUser: true,
      browser: true,
      computerUse: false,
      nativeMemory: true,
      usage: "reported",
    },
  },
};

export const COPILOT_MODEL_PREFIX = "copilot:";
const COPILOT_MODEL_PATTERN = /^copilot:[A-Za-z0-9._-]{1,100}$/;

export function isAgentProviderId(value: unknown): value is AgentProviderId {
  return typeof value === "string" && (AGENT_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isCopilotModelId(value: unknown): value is CopilotModelId {
  return typeof value === "string" && COPILOT_MODEL_PATTERN.test(value);
}

/** Which provider runs a model. Codex and Claude ids are unchanged; Copilot ids are prefixed. */
export function providerOfModel(model: string): AgentProviderId {
  if (model.startsWith(COPILOT_MODEL_PREFIX)) return "copilot";
  if (model.startsWith("claude-")) return "claude";
  return "codex";
}

/** Bastion model id for a model id reported by the Copilot SDK. */
export function qualifyCopilotModel(sdkModelId: string): CopilotModelId {
  return `${COPILOT_MODEL_PREFIX}${sdkModelId}`;
}

/** Model id as its provider knows it (strips the Copilot prefix). */
export function unqualifyModel(model: string): string {
  return model.startsWith(COPILOT_MODEL_PREFIX) ? model.slice(COPILOT_MODEL_PREFIX.length) : model;
}

export function providerLabel(provider: AgentProviderId): string {
  return AGENT_PROVIDERS[provider].label;
}
