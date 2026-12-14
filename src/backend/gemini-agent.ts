import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { GEMINI_MODEL_PREFIX } from "../shared/providers";
import type { AcpAccount, AcpAgentProfile } from "./acp-client";
import { type AcpCliInfo, nodeCliSpawnEnv } from "./cli";
import { isRecord } from "./protocol";

/**
 * Gemini runs on Google's Antigravity CLI (`agy acp`). Google stopped serving Gemini CLI to
 * personal accounts (Google AI Pro, Ultra and free Gemini Code Assist) on 2026-06-18; Antigravity
 * CLI is its successor and speaks the same Agent Client Protocol.
 * https://antigravity.google/docs/cli/acp.md
 */
export const ANTIGRAVITY_SIGN_IN_MESSAGE =
  "Run `agy` in a terminal and sign in with your Google account (or run `agy acp --login`), then choose Gemini again.";

/** Antigravity CLI's folder: `~/.gemini` (shared with Gemini CLI). */
export function antigravityDirectory(home: string = homedir()): string {
  return join(home, ".gemini");
}

/** What `agy login --status` printed and how it exited; null when it could not run. */
export interface LoginStatusResult {
  exitCode: number | null;
  output: string;
}

export type LoginStatusRunner = (cli: AcpCliInfo) => Promise<LoginStatusResult | null>;

/**
 * Runs `agy login --status`, which "exits 0 if signed in, 1 otherwise"
 * (https://antigravity.google/docs/install?tab=cli). It only reads the sign-in the CLI keeps in
 * the system keyring; Bastion never sees a credential.
 */
export const runAgyLoginStatus: LoginStatusRunner = (cli) =>
  new Promise((resolvePromise) => {
    const child = execFile(
      cli.executable,
      ["login", "--status"],
      {
        timeout: 15_000,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        env: nodeCliSpawnEnv(cli.executable),
      },
      (error, stdout, stderr) => {
        const output = `${String(stdout ?? "")}\n${String(stderr ?? "")}`;
        if (!error) {
          resolvePromise({ exitCode: 0, output });
          return;
        }
        const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
        // Killed by the timeout, or not started at all: nothing is known.
        if (typeof code !== "number" || (error as { killed?: boolean }).killed) {
          resolvePromise(null);
          return;
        }
        resolvePromise({ exitCode: code, output });
      },
    );
    // It must never wait for input (a sign-in flow); the person signs in in their own terminal.
    child.stdin?.end();
  });

/**
 * The account Antigravity CLI uses. A Gemini API key (with `modelProvider: "gemini"`) or Google
 * Cloud credentials (`AGY_ADC_AUTH=true`) are named by their environment; otherwise
 * `agy login --status` says whether a Google account is signed in. Null when it is signed out;
 * undefined when that cannot be known, so the first session decides.
 */
export async function readAntigravityAccount(
  cli: AcpCliInfo,
  options: {
    environment?: NodeJS.ProcessEnv;
    home?: string;
    runLoginStatus?: LoginStatusRunner;
  } = {},
): Promise<AcpAccount | null | undefined> {
  const environment = options.environment ?? process.env;
  if (environment.AGY_ADC_AUTH === "true") {
    return { email: null, label: "Google Cloud credentials" };
  }
  if (environment.GEMINI_API_KEY?.trim()) {
    const settings = await readJson(
      join(antigravityDirectory(options.home), "antigravity-cli", "settings.json"),
    );
    if (isRecord(settings) && settings.modelProvider === "gemini") {
      return { email: null, label: "Gemini API key" };
    }
  }
  const status = await (options.runLoginStatus ?? runAgyLoginStatus)(cli);
  if (!status) return undefined;
  if (status.exitCode === 0) {
    const email = status.output.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0] ?? null;
    return { email, label: "Google account" };
  }
  // A CLI that does not know the flag is not a signed-out one.
  if (
    status.exitCode !== 1 ||
    /unknown|usage:|invalid|not (?:a )?(?:valid|recognized)/i.test(status.output)
  ) {
    return undefined;
  }
  return null;
}

/**
 * The provider's refusal of a signed-in account. Gemini CLI 0.73 answers a personal account with
 * "This client is no longer supported for Gemini Code Assist for individuals. To continue using
 * Gemini, please migrate to the Antigravity suite of products."; Antigravity may refuse an
 * account without the plan or entitlement it needs. Anchored to the account: a retired model
 * ("Model … is no longer supported") or a disabled MCP or other API is not a refused account.
 */
const NO_ACCESS_WORDING =
  /no longer supported for Gemini Code Assist|migrate to the Antigravity|replaced by Antigravity|not eligible|not (?:authorized|permitted) to use|PERMISSION_DENIED|Gemini Code Assist .*(?:not|no longer) (?:available|enabled)|(?:Cloud|Gemini|Generative Language) API has been disabled|service has been disabled for (?:this|your) account|account (?:has been )?(?:disabled|suspended)|violation of (?:the )?terms of service/i;

/** The refusal in the person's words, with the provider's own text; null for other errors. */
export function geminiNoAccessMessage(error: string, account: AcpAccount | null): string | null {
  if (!NO_ACCESS_WORDING.test(error)) return null;
  const who = account?.email ? `your Google account (${account.email})` : "your Google account";
  const reason = error.trim().replace(/[.\s]*$/, ".");
  return `Gemini refused ${who}: ${reason} Run \`agy\` in a terminal to check your sign-in and plan, or choose another provider.`;
}

/**
 * The MCP server names the person configured for Antigravity CLI in this folder (its global
 * `~/.gemini/config/mcp_config.json` and the workspace `.agents/mcp_config.json`). Antigravity
 * runs a session's server with the name of a configured one as a second, renamed copy, so
 * Bastion's takes another name.
 */
export async function readAntigravityMcpServerNames(
  cwd: string,
  home: string = homedir(),
): Promise<string[]> {
  const files = [
    join(antigravityDirectory(home), "config", "mcp_config.json"),
    join(cwd, ".agents", "mcp_config.json"),
  ];
  const names = new Set<string>();
  for (const file of files) {
    const config = await readJson(file);
    const servers = isRecord(config) && isRecord(config.mcpServers) ? config.mcpServers : {};
    for (const name of Object.keys(servers)) names.add(name);
  }
  return [...names];
}

/**
 * How Antigravity names an MCP tool for its model: `mcp_<server>_<tool>`. Names must match
 * `^[a-zA-Z0-9_-]{1,64}$`; Antigravity drops a longer tool rather than shorten it, so Bastion's
 * tool names stay well under that.
 */
export function geminiMcpToolName(server: string, tool: string): string {
  return `mcp_${server}_${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * Bastion agents remember only within their own Gemini session. Antigravity keeps global rules
 * and settings in ~/.gemini (GEMINI.md, config/, knowledge); a session's own working notes stay
 * in its brain folder. ACP cannot turn the global ones off for a session, so writes there are
 * refused. Null for any other request.
 */
export function geminiMemoryRefusal(
  toolCall: Record<string, unknown>,
  home: string = homedir(),
): string | null {
  const id = typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : "";
  const title = typeof toolCall.title === "string" ? toolCall.title : "";
  const refusal =
    "Gemini tried to save a memory outside this conversation. Bastion agents keep memory only in their own Gemini session, so the change was refused.";
  if (/^save_memory\b/.test(id) || /\bsave_memory\b/.test(title)) return refusal;
  // Known gap: a shell command that writes there reports no locations, so it is not seen here.
  if (toolCall.kind === "read" || toolCall.kind === "search") return null;
  const directory = resolve(antigravityDirectory(home));
  const brain = join(directory, "antigravity-cli", "brain");
  const locations = Array.isArray(toolCall.locations) ? toolCall.locations : [];
  for (const location of locations) {
    if (!isRecord(location) || typeof location.path !== "string") continue;
    const target = resolve(location.path);
    if (isInside(brain, target)) continue;
    if (isInside(directory, target)) return refusal;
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
    description: "Antigravity CLI uses its default model.",
  },
  // Antigravity reports its models with each session; until then only its default is offered.
  defaultModels: [],
  signInMessage: ANTIGRAVITY_SIGN_IN_MESSAGE,
  readAccount: (cli) => readAntigravityAccount(cli),
  noAccessMessage: geminiNoAccessMessage,
  // `agy acp` runs `type: "http"` servers from session/new but does not advertise
  // mcpCapabilities.http in initialize (google-antigravity/antigravity-cli#1604).
  httpMcpWithoutCapability: true,
  // One process serves every agent, so only folders shared by all (Bastion's shared folder) are
  // given at start; each session also gets its own in session/new (additionalDirectories).
  includeDirectoryArgs: (directory) => ["--add-dir", directory],
  configuredMcpServerNames: (cwd) => readAntigravityMcpServerNames(cwd),
  mcpToolName: geminiMcpToolName,
  refusePermission: (toolCall) => geminiMemoryRefusal(toolCall),
  sessionInstructions:
    "Your memory is this conversation. Do not save memories elsewhere: do not edit GEMINI.md, knowledge or settings files in Antigravity's own folder (~/.gemini); such changes are refused.",
};

function isInside(directory: string, target: string): boolean {
  const path = relative(directory, target);
  return Boolean(path) && !path.startsWith("..") && !isAbsolute(path);
}

/** A JSON file that may hold comments and trailing commas; null when missing or unreadable. */
async function readJson(path: string): Promise<unknown> {
  try {
    return parseJsonc(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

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
