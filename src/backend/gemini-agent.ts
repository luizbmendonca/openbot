import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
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
