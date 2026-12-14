export const PROVIDERS = {
  codex: "Codex",
  claude: "Claude",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  gemini: "Gemini",
  grok: "Grok",
  copilot: "GitHub Copilot",
} as const;

export type ProviderId = keyof typeof PROVIDERS;
export type ChatProvider = Exclude<ProviderId, "codex" | "claude">;
export const CHAT_PROVIDERS: ChatProvider[] = ["ollama", "lmstudio", "gemini", "grok", "copilot"];
export const DEFAULT_ENDPOINTS = {
  ollama: "http://127.0.0.1:11434/v1",
  lmstudio: "http://127.0.0.1:1234/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  grok: "https://api.x.ai/v1",
  copilot: "GitHub Copilot SDK",
} as const;
export function isProvider(value: unknown): value is ProviderId {
  return typeof value === "string" && Object.hasOwn(PROVIDERS, value);
}
export function isChatProvider(value: unknown): value is ChatProvider {
  return isProvider(value) && value !== "codex" && value !== "claude";
}
export function isLocalProvider(value: unknown): value is "ollama" | "lmstudio" {
  return value === "ollama" || value === "lmstudio";
}
export type ChatModelId = `${ChatProvider}/${string}`;
export function providerForModel(model: string): ProviderId {
  const prefix = model.split("/", 1)[0];
  if (isChatProvider(prefix)) return prefix;
  return model.startsWith("claude-") ? "claude" : "codex";
}
export function chatModelId(config: ProviderSettings): ChatModelId {
  return `${config.provider}/${config.model}`;
}
export interface ProviderSettings {
  provider: ChatProvider;
  endpoint: string;
  model: string;
  allowFileTool: boolean;
  contextWindow?: number;
}
export interface ProviderSettingsInput extends ProviderSettings {
  apiKey?: string;
}
export interface ProviderSettingsView extends ProviderSettings {
  hasKey: boolean;
}

// Configurations created before a window was supplied use a conservative estimate.
export function providerWindow(connection: ProviderSettings): number {
  return connection.contextWindow ?? (isLocalProvider(connection.provider) ? 4096 : 32768);
}
