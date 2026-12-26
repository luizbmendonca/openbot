import type {
  AgentModelId,
  AgentProviderCapabilities,
  AgentProviderId,
  CopilotModelId,
  GeminiModelId,
  GrokModelId,
} from "./ipc";

/** Static facts about each agent provider. Its runtime state lives in AgentProviderStatus. */
export interface AgentProviderDefinition {
  id: AgentProviderId;
  /** Short name shown in pickers and labels. */
  label: string;
  /** The local runtime Bastion drives for this provider. */
  runtimeLabel: string;
  /**
   * How Bastion talks to the runtime: Codex's App Server, an SDK adapter (Claude, Copilot) or the
   * Agent Client Protocol (Gemini, Grok).
   */
  transport: "app-server" | "sdk" | "acp";
  /** Command the user runs to sign in to the provider's CLI. */
  signInCommand: string;
  /** A short note the screen shows under signInCommand, such as another way to sign in. */
  signInNote?: string;
  /** Command that installs the provider's CLI, per platform family. */
  installCommands: ProviderInstallCommands;
  /** Command that updates an outdated CLI, where it differs from the install command. */
  updateCommands?: Partial<ProviderInstallCommands>;
  /** Model new agents of this provider start with; null when the catalog decides. */
  defaultModel: AgentModelId | null;
  capabilities: AgentProviderCapabilities;
  /** Shipped without being tried on a real account yet; pickers label it Beta. */
  beta?: boolean;
}

/** Install commands: `unix` runs on macOS and Linux, `windows` in PowerShell. */
export interface ProviderInstallCommands {
  unix: string;
  windows: string;
}

/** Why a provider is labelled Beta, shown next to the label. */
export const BETA_PROVIDER_NOTE = "Beta: not yet tested with a real account.";

export const AGENT_PROVIDER_IDS = [
  "codex",
  "claude",
  "copilot",
  "gemini",
  "grok",
] as const satisfies readonly AgentProviderId[];

export const AGENT_PROVIDERS: Record<AgentProviderId, AgentProviderDefinition> = {
  codex: {
    id: "codex",
    label: "Codex",
    runtimeLabel: "Codex CLI",
    transport: "app-server",
    signInCommand: "codex login",
    installCommands: {
      unix: "npm install -g @openai/codex",
      windows: "npm install -g @openai/codex",
    },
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
    transport: "sdk",
    signInCommand: "claude auth login",
    installCommands: {
      unix: "curl -fsSL https://claude.ai/install.sh | bash",
      windows: "irm https://claude.ai/install.ps1 | iex",
    },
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
    transport: "sdk",
    signInCommand: "copilot login",
    installCommands: {
      unix: "npm install -g @github/copilot",
      windows: "winget install GitHub.Copilot",
    },
    // winget only updates an installed package with `upgrade`; npm reinstalls the latest.
    updateCommands: { windows: "winget upgrade GitHub.Copilot" },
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
  gemini: {
    id: "gemini",
    label: "Gemini",
    // Google ended Gemini CLI for personal accounts; Antigravity CLI (`agy acp`) serves Gemini.
    runtimeLabel: "Antigravity CLI",
    transport: "acp",
    // https://antigravity.google/docs/cli/acp.md: `agy acp --login` for a personal Google account.
    signInCommand: "agy acp --login",
    signInNote: "Or run `agy` and sign in with your Google account when it asks.",
    // https://antigravity.google/docs/getting-started?tab=cli
    installCommands: {
      unix: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
      windows: "irm https://antigravity.google/cli/install.ps1 | iex",
    },
    defaultModel: "gemini:auto",
    beta: true,
    capabilities: {
      workspaceTools: true,
      bastionTools: true,
      askUser: true,
      browser: true,
      computerUse: false,
      // Antigravity CLI keeps each conversation and loads it again (ACP session/load).
      nativeMemory: true,
      usage: "unavailable",
    },
  },
  grok: {
    id: "grok",
    label: "Grok",
    // xAI's Grok Build CLI, driven over ACP (`grok agent stdio`).
    runtimeLabel: "Grok Build",
    transport: "acp",
    signInCommand: "grok login",
    // https://docs.x.ai/build/overview; `npm install -g @xai-official/grok` does the same.
    installCommands: {
      unix: "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
      windows: "irm https://x.ai/cli/unified/install.ps1 | iex",
    },
    defaultModel: "grok:auto",
    beta: true,
    capabilities: {
      workspaceTools: true,
      bastionTools: true,
      askUser: true,
      browser: true,
      computerUse: false,
      // Grok Build keeps each conversation and loads it again (ACP session/load).
      nativeMemory: true,
      usage: "unavailable",
    },
  },
};

/**
 * Providers that connect only when used (preferred, or running a stored agent), with a retry
 * cooldown after a failed start and a model catalog they discover at runtime.
 */
export const LAZY_AGENT_PROVIDERS = [
  "copilot",
  "gemini",
  "grok",
] as const satisfies readonly AgentProviderId[];

export function isLazyProvider(provider: AgentProviderId): boolean {
  return (LAZY_AGENT_PROVIDERS as readonly string[]).includes(provider);
}

export const COPILOT_MODEL_PREFIX = "copilot:";
const COPILOT_MODEL_PATTERN = /^copilot:[A-Za-z0-9._-]{1,100}$/;
export const GEMINI_MODEL_PREFIX = "gemini:";
const GEMINI_MODEL_PATTERN = /^gemini:[A-Za-z0-9._-]{1,100}$/;
export const GROK_MODEL_PREFIX = "grok:";
const GROK_MODEL_PATTERN = /^grok:[A-Za-z0-9._-]{1,100}$/;
/** Prefixes of the providers whose model ids Bastion qualifies (`<prefix><provider model id>`). */
const QUALIFIED_MODEL_PREFIXES: ReadonlyArray<[string, AgentProviderId]> = [
  [COPILOT_MODEL_PREFIX, "copilot"],
  [GEMINI_MODEL_PREFIX, "gemini"],
  [GROK_MODEL_PREFIX, "grok"],
];

export function isAgentProviderId(value: unknown): value is AgentProviderId {
  return typeof value === "string" && (AGENT_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isCopilotModelId(value: unknown): value is CopilotModelId {
  return typeof value === "string" && COPILOT_MODEL_PATTERN.test(value);
}

export function isGeminiModelId(value: unknown): value is GeminiModelId {
  return typeof value === "string" && GEMINI_MODEL_PATTERN.test(value);
}

export function isGrokModelId(value: unknown): value is GrokModelId {
  return typeof value === "string" && GROK_MODEL_PATTERN.test(value);
}

/** Which provider runs a model. Codex and Claude ids are unchanged; Copilot and Gemini ids are prefixed. */
export function providerOfModel(model: string): AgentProviderId {
  for (const [prefix, provider] of QUALIFIED_MODEL_PREFIXES) {
    if (model.startsWith(prefix)) return provider;
  }
  if (model.startsWith("claude-")) return "claude";
  return "codex";
}

/** Bastion model id for a model id reported by the Copilot SDK. */
export function qualifyCopilotModel(sdkModelId: string): CopilotModelId {
  return `${COPILOT_MODEL_PREFIX}${sdkModelId}`;
}

/** Bastion model id for a model id an ACP agent reports, such as Gemini's. */
export function qualifyGeminiModel(modelId: string): GeminiModelId {
  return `${GEMINI_MODEL_PREFIX}${modelId}`;
}

/** Bastion model id for a model id Grok Build reports. */
export function qualifyGrokModel(modelId: string): GrokModelId {
  return `${GROK_MODEL_PREFIX}${modelId}`;
}

/** Model id as its provider knows it (strips the Copilot, Gemini or Grok prefix). */
export function unqualifyModel(model: string): string {
  for (const [prefix] of QUALIFIED_MODEL_PREFIXES) {
    if (model.startsWith(prefix)) return model.slice(prefix.length);
  }
  return model;
}

export function isBetaProvider(provider: AgentProviderId): boolean {
  return AGENT_PROVIDERS[provider].beta === true;
}

export function providerLabel(provider: AgentProviderId): string {
  return AGENT_PROVIDERS[provider].label;
}

/** The command that installs the provider's CLI on a platform (`process.platform` values). */
export function providerInstallCommand(provider: AgentProviderId, platform: string): string {
  const commands = AGENT_PROVIDERS[provider].installCommands;
  return platform === "win32" ? commands.windows : commands.unix;
}

/** The command that updates an outdated provider CLI on a platform (`process.platform` values). */
export function providerUpdateCommand(provider: AgentProviderId, platform: string): string {
  const commands = AGENT_PROVIDERS[provider].updateCommands;
  const update = platform === "win32" ? commands?.windows : commands?.unix;
  return update ?? providerInstallCommand(provider, platform);
}
