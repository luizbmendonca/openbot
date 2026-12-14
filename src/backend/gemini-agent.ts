import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { GEMINI_MODEL_PREFIX } from "../shared/providers";
import type { AcpAccount, AcpAgentProfile } from "./acp-client";
import { isRecord } from "./protocol";

export const GEMINI_SIGN_IN_MESSAGE =
  "Run `gemini` in a terminal and sign in with Google, then choose Gemini again.";

/** How Gemini CLI names its sign-in types (settings.json `security.auth.selectedType`). */
const AUTH_TYPE_LABELS: Record<string, string> = {
  "oauth-personal": "Google account",
  "gemini-api-key": "Gemini API key",
  "vertex-ai": "Vertex AI",
  "compute-default-credentials": "Google Cloud credentials",
  "cloud-shell": "Cloud Shell",
  gateway: "AI API gateway",
};

/** Gemini CLI's folder: `$GEMINI_CLI_HOME/.gemini`, else `~/.gemini`. */
export function geminiDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return join(environment.GEMINI_CLI_HOME?.trim() || homedir(), ".gemini");
}

/**
 * The account Gemini CLI signed in with, read from its settings and its cached Google account
 * (the email only; the credentials file is never opened). Null when nothing is configured;
 * undefined when the settings cannot be read, so the first session decides.
 */
export async function readGeminiAccount(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<AcpAccount | null | undefined> {
  const directory = geminiDirectory(environment);
  let selectedType: string | null = null;
  try {
    const settings = parseJsonc(await readFile(join(directory, "settings.json"), "utf8"));
    const security = isRecord(settings) && isRecord(settings.security) ? settings.security : null;
    const auth = security && isRecord(security.auth) ? security.auth : null;
    selectedType = auth && typeof auth.selectedType === "string" ? auth.selectedType : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
  }
  if (!selectedType) {
    // Without a chosen sign-in, Gemini CLI falls back to these environment variables.
    if (environment.GEMINI_API_KEY?.trim()) return { email: null, label: "Gemini API key" };
    if (environment.GOOGLE_GENAI_USE_VERTEXAI === "true") {
      return { email: null, label: "Vertex AI" };
    }
    if (environment.GOOGLE_GEMINI_BASE_URL?.trim()) return { email: null, label: "AI API gateway" };
    // Its own .env file may hold a key: the first session decides.
    if (await exists(join(directory, ".env"))) return undefined;
    return null;
  }
  const label = AUTH_TYPE_LABELS[selectedType] ?? selectedType;
  if (selectedType !== "oauth-personal") return { email: null, label };
  let email: string | null = null;
  try {
    const accounts: unknown = JSON.parse(
      await readFile(join(directory, "google_accounts.json"), "utf8"),
    );
    if (
      isRecord(accounts) &&
      typeof accounts.active === "string" &&
      accounts.active.includes("@")
    ) {
      email = accounts.active;
    }
  } catch {
    // The email is for display only.
  }
  return { email, label };
}

const NO_ACCESS_WORDING =
  /replaced by Antigravity|not eligible|not (?:authorized|permitted) to use|PERMISSION_DENIED|Gemini Code Assist .*(?:not|no longer) (?:available|enabled)/i;

/** Gemini's refusal of a signed-in account, in the person's words; null for other errors. */
export function geminiNoAccessMessage(error: string, account: AcpAccount | null): string | null {
  if (!NO_ACCESS_WORDING.test(error)) return null;
  const who = account?.email ? `Your Google account (${account.email})` : "Your Google account";
  return `${who} does not have access to Gemini CLI: ${error.trim()} Run \`gemini\` to check your sign-in, or choose another provider.`;
}

/** Gemini CLI's system settings file (`GEMINI_CLI_SYSTEM_SETTINGS_PATH`, else per platform). */
function geminiSystemSettingsPath(environment: NodeJS.ProcessEnv): string {
  if (environment.GEMINI_CLI_SYSTEM_SETTINGS_PATH)
    return environment.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
  if (process.platform === "darwin") return "/Library/Application Support/GeminiCli/settings.json";
  if (process.platform === "win32") return "C:\\ProgramData\\gemini-cli\\settings.json";
  return "/etc/gemini-cli/settings.json";
}

/**
 * The MCP server names the person configured for Gemini CLI in this folder: in its system,
 * system defaults, user and workspace settings. Gemini lets a session's server replace one of
 * these by name, so Bastion's takes another.
 */
export async function readGeminiMcpServerNames(
  cwd: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const system = geminiSystemSettingsPath(environment);
  const files = [
    system,
    environment.GEMINI_CLI_SYSTEM_DEFAULTS_PATH || join(dirname(system), "system-defaults.json"),
    join(geminiDirectory(environment), "settings.json"),
    join(cwd, ".gemini", "settings.json"),
  ];
  const names = new Set<string>();
  for (const file of files) {
    try {
      const settings = parseJsonc(await readFile(file, "utf8"));
      const servers =
        isRecord(settings) && isRecord(settings.mcpServers) ? settings.mcpServers : {};
      for (const name of Object.keys(servers)) names.add(name);
    } catch {
      // Missing or unreadable: it configures nothing.
    }
  }
  return [...names];
}

/**
 * How Gemini CLI names an MCP tool for its model: `mcp_<server>_<tool>`, other characters as
 * `_`, cut in the middle past 63 characters.
 */
export function geminiMcpToolName(server: string, tool: string): string {
  let name = `mcp_${server}_${tool}`.replace(/[^a-zA-Z0-9_\-.:]/g, "_");
  if (name.length > 63) name = `${name.slice(0, 30)}...${name.slice(-30)}`;
  return name;
}

/**
 * Bastion agents remember only within their own Gemini session, as with Copilot (whose memory is
 * off). Gemini CLI saves cross-session memory with save_memory (before 0.73) or by editing its
 * GEMINI.md and memory files under ~/.gemini (0.73 on); ACP cannot turn either off for a session,
 * so those permission requests are refused. Null for any other request.
 */
export function geminiMemoryRefusal(
  toolCall: Record<string, unknown>,
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  const id = typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : "";
  const title = typeof toolCall.title === "string" ? toolCall.title : "";
  const refusal =
    "Gemini tried to save a memory outside this conversation. Bastion agents keep memory only in their own Gemini session, so the change was refused.";
  if (/^save_memory\b/.test(id) || /\bsave_memory\b/.test(title)) return refusal;
  if (toolCall.kind === "read" || toolCall.kind === "search") return null;
  const directory = resolve(geminiDirectory(environment));
  const locations = Array.isArray(toolCall.locations) ? toolCall.locations : [];
  for (const location of locations) {
    if (!isRecord(location) || typeof location.path !== "string") continue;
    const path = relative(directory, resolve(location.path));
    if (path && !path.startsWith("..") && !isAbsolute(path)) return refusal;
  }
  return null;
}

export const GEMINI_ACP_PROFILE: AcpAgentProfile = {
  provider: "gemini",
  label: "Gemini",
  modelPrefix: GEMINI_MODEL_PREFIX,
  autoModel: {
    id: "auto",
    name: "Auto",
    description: "Gemini CLI picks the model for each request.",
  },
  defaultModels: [
    { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", description: "Gemini model." },
    { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", description: "Gemini model." },
  ],
  signInMessage: GEMINI_SIGN_IN_MESSAGE,
  // Gemini CLI starts MCP servers (Bastion's tools among them) only in a trusted folder. Agents
  // work in their own Bastion folders with full access, as on the other providers.
  env: { GEMINI_CLI_TRUST_WORKSPACE: "true" },
  readAccount: () => readGeminiAccount(),
  noAccessMessage: geminiNoAccessMessage,
  // One Gemini process serves every agent, so only folders shared by all (Bastion's shared
  // folder) can be given at start; Gemini CLI takes no additionalDirectories in session/new.
  includeDirectoryArgs: (directory) => ["--include-directories", directory],
  configuredMcpServerNames: (cwd) => readGeminiMcpServerNames(cwd),
  mcpToolName: geminiMcpToolName,
  refusePermission: (toolCall) => geminiMemoryRefusal(toolCall),
  sessionInstructions:
    "Your memory is this conversation. Do not save memories elsewhere: do not use save_memory, and do not edit GEMINI.md or memory files in Gemini's own folder (~/.gemini); such changes are refused.",
};

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** settings.json may hold comments and trailing commas (JSONC). */
function parseJsonc(text: string): unknown {
  let output = "";
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      output += char;
      if (char === "\\") {
        output += text[index + 1] ?? "";
        index += 1;
      } else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
    } else if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      output += "\n";
    } else if (char === "/" && text[index + 1] === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
      index += 1;
    } else {
      output += char;
    }
  }
  return JSON.parse(output.replace(/,(\s*[}\]])/g, "$1"));
}
