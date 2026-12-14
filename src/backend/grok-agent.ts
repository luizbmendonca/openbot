import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { GROK_MODEL_PREFIX } from "../shared/providers";
import type { AcpAccount, AcpAgentProfile, AcpAuthContext } from "./acp-client";
import { type AcpCliInfo, grokHome, nodeCliSpawnEnv } from "./cli";
import { isRecord } from "./protocol";

/**
 * Grok runs on xAI's Grok Build CLI (`grok agent stdio`), which speaks the Agent Client Protocol.
 * https://docs.x.ai/build/cli/headless-scripting
 *
 * Beta: written from Grok Build 1.0.112's documentation and an unauthenticated ACP handshake; it
 * has not been tried with a signed-in account yet.
 */
export const GROK_SIGN_IN_MESSAGE =
  "Run `grok login` in a terminal and sign in with your Grok account (or `grok login --device-auth` without a browser), then choose Grok again.";

/** ACP auth method ids Grok Build advertises in initialize. */
const CACHED_TOKEN_METHOD = "cached_token";
const API_KEY_METHOD = "xai.api_key";

/**
 * The method that signs this process in without a browser: the sign-in `grok login` cached, or
 * an `XAI_API_KEY` in the environment. Grok Build's own headless example picks the same way and
 * passes `_meta.headless` so it never opens a browser
 * (https://docs.x.ai/build/cli/headless-scripting). `grok.com`, the interactive sign-in, is never
 * chosen: the person signs in in their own terminal.
 */
export function grokAuthenticateWith(
  methods: Array<{ id: string }>,
  environment: NodeJS.ProcessEnv = process.env,
): { methodId: string; _meta: Record<string, unknown> } | null {
  const ids = new Set(methods.map((method) => method.id));
  const methodId = ids.has(CACHED_TOKEN_METHOD)
    ? CACHED_TOKEN_METHOD
    : ids.has(API_KEY_METHOD) && environment.XAI_API_KEY?.trim()
      ? API_KEY_METHOD
      : null;
  return methodId ? { methodId, _meta: { headless: true } } : null;
}

/**
 * The account Grok Build signed this process in with. Grok Build has no ACP auth/status, and
 * Bastion never reads its credentials file (~/.grok/auth.json), so the account is named by how
 * `authenticate` succeeded, without an email. Null when it did not: signed out (initialize then
 * advertises only the interactive `grok.com` method) or the cached sign-in was refused.
 */
export async function readGrokAccount(
  _cli: AcpCliInfo,
  context: AcpAuthContext,
): Promise<AcpAccount | null> {
  if (context.authenticatedWith === CACHED_TOKEN_METHOD) {
    return { email: null, label: "Grok account" };
  }
  if (context.authenticatedWith === API_KEY_METHOD) return { email: null, label: "xAI API key" };
  return null;
}

/**
 * A refusal of a signed-in account, in Grok Build's words: no plan for Grok Build, used-up free
 * usage or credits, or a sign-in an administrator blocked. Anchored to the account: a tool's
 * own limit or a file it may not read is not a refused account.
 */
const NO_ACCESS_WORDING =
  /(?:reached|hit|exceeded|over) (?:your|the) [\w ]{0,40}usage limit|SuperGrok (?:subscription )?required|free-usage-exhausted|out of credits|over your spending limit|Login is blocked by your administrator|not available (?:on|for) (?:the free (?:tier|plan)|your (?:plan|account|subscription|team))|account (?:has been )?(?:disabled|suspended|banned)|(?<!FS_)PERMISSION_DENIED/i;

/** The refusal in the person's words, with the provider's own text; null for other errors. */
export function grokNoAccessMessage(error: string, account: AcpAccount | null): string | null {
  if (!NO_ACCESS_WORDING.test(error)) return null;
  const who = account?.label === "xAI API key" ? "your xAI API key" : "your Grok account";
  const reason = error.trim().replace(/[.\s]*$/, ".");
  return `Grok refused ${who}: ${reason} Run \`grok\` in a terminal to check your sign-in and plan, or choose another provider.`;
}

/** What `grok inspect --json` printed; null when it could not run. */
export type GrokInspectRunner = (cli: AcpCliInfo, cwd: string) => Promise<unknown>;

/**
 * Runs `grok inspect --json` in the folder: the configuration Grok Build discovers there, from
 * its own config.toml and the Claude, Cursor and `.mcp.json` files it imports. Read-only.
 */
export const runGrokInspect: GrokInspectRunner = (cli, cwd) =>
  new Promise((resolvePromise) => {
    const child = execFile(
      cli.executable,
      ["inspect", "--json"],
      {
        cwd,
        timeout: 15_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: { ...nodeCliSpawnEnv(cli.executable), ...GROK_ENV },
      },
      (error, stdout) => {
        if (error) {
          resolvePromise(null);
          return;
        }
        try {
          resolvePromise(JSON.parse(String(stdout)));
        } catch {
          resolvePromise(null);
        }
      },
    );
    child.stdin?.end();
  });

/**
 * The MCP server names Grok Build already has in this folder. Bastion's server takes another name
 * rather than replace one of the person's.
 */
export async function readGrokMcpServerNames(
  cli: AcpCliInfo,
  cwd: string,
  runInspect: GrokInspectRunner = runGrokInspect,
): Promise<string[]> {
  const report = await runInspect(cli, cwd);
  return grokMcpServerNamesFrom(report);
}

function grokMcpServerNamesFrom(report: unknown): string[] {
  const servers = isRecord(report) && Array.isArray(report.mcpServers) ? report.mcpServers : [];
  const names = new Set<string>();
  for (const server of servers) {
    if (isRecord(server) && typeof server.name === "string") names.add(server.name);
  }
  return [...names];
}

/** How Grok Build names an MCP tool for its model: `<server>__<tool>`. */
export function grokMcpToolName(server: string, tool: string): string {
  return `${server}__${tool}`;
}

/**
 * Bastion agents remember only within their own Grok session. Grok Build keeps cross-session
 * memory (`~/.grok/memory-v2`, the older `~/.grok/memory`), global rules, skills and settings in
 * its home folder. Bastion starts it with memory off; any write there is still refused. Null for
 * any other request.
 */
export function grokMemoryRefusal(
  toolCall: Record<string, unknown>,
  home: string = grokHome(),
): string | null {
  const refusal =
    "Grok tried to save a memory outside this conversation. Bastion agents keep memory only in their own Grok session, so the change was refused.";
  const id = typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : "";
  const title = typeof toolCall.title === "string" ? toolCall.title : "";
  if (
    /^(?:save_memory|memory_write|remember)\b/.test(id) ||
    /\b(?:save_memory|memory_write)\b/i.test(title)
  ) {
    return refusal;
  }
  // Known gap: a shell command that writes there reports no locations, so it is not seen here;
  // Grok Build runs with GROK_MEMORY=0, which keeps its own memory off.
  if (toolCall.kind === "read" || toolCall.kind === "search") return null;
  const directory = resolve(home);
  const locations = Array.isArray(toolCall.locations) ? toolCall.locations : [];
  for (const location of locations) {
    if (!isRecord(location) || typeof location.path !== "string") continue;
    if (isInside(directory, resolve(location.path))) return refusal;
  }
  return null;
}

/**
 * Grok Build answers session/load for a session it has no files for with -32603 "Path not found."
 * and `data.code: "FS_NOT_FOUND"` (seen on 1.0.112). The same answer for a missing working folder
 * is not a lost session: the folder is checked first, and unless the error's message or path names
 * the session, a removed folder surfaces as itself (a clear error is thrown) instead of silently
 * starting a new session.
 */
export function isGrokMissingSession(
  error: { message: string; data?: unknown },
  context: { cwd: string },
  folderExists: (path: string) => boolean = existsSync,
): boolean {
  const notFound =
    (isRecord(error.data) && error.data.code === "FS_NOT_FOUND") ||
    /^Path not found\.?$/i.test(error.message.trim());
  if (!notFound) return false;
  if (folderExists(context.cwd)) return true;
  const data = isRecord(error.data) ? error.data : {};
  const named = [error.message, data.path, data.message]
    .filter((part): part is string => typeof part === "string")
    .join("\n");
  if (/session/i.test(named)) return true;
  throw new Error(`The agent's working folder ${context.cwd} no longer exists.`);
}

/** Cross-session memory off for the process (Grok Build's `GROK_MEMORY=0`). */
const GROK_ENV: Record<string, string> = { GROK_MEMORY: "0" };

export const GROK_ACP_PROFILE: AcpAgentProfile = {
  provider: "grok",
  label: "Grok",
  modelPrefix: GROK_MODEL_PREFIX,
  autoModel: {
    id: "auto",
    name: "Auto",
    description: "Grok Build uses its default model.",
  },
  // Grok Build reports its models with each session; until then only its default is offered.
  defaultModels: [],
  signInMessage: GROK_SIGN_IN_MESSAGE,
  env: GROK_ENV,
  authenticateWith: (methods) => grokAuthenticateWith(methods),
  readAccount: readGrokAccount,
  noAccessMessage: grokNoAccessMessage,
  // initialize advertises mcpCapabilities.http, loadSession and session close, but no
  // additionalDirectories: the shared folder is given with Grok Build's global --add-dir flag.
  includeDirectoryArgs: (directory) => ["--add-dir", directory],
  directoryArgsFirst: true,
  isMissingSession: isGrokMissingSession,
  mcpToolName: grokMcpToolName,
  refusePermission: (toolCall) => grokMemoryRefusal(toolCall),
  sessionInstructions:
    "Your memory is this conversation. Do not save memories elsewhere: do not edit AGENTS.md, memory, skills or settings files in Grok Build's own folder (~/.grok); such changes are refused.",
};

/** The profile with the MCP names read through this CLI (it runs `grok inspect`). */
export function grokAcpProfile(
  cli: AcpCliInfo,
  runInspect: GrokInspectRunner = runGrokInspect,
): AcpAgentProfile {
  // `grok inspect` takes up to 15 s: each folder is read once for the life of this CLI's profile.
  // A failed or timed-out read is not kept, so the next session in that folder tries again.
  const names = new Map<string, Promise<string[]>>();
  return {
    ...GROK_ACP_PROFILE,
    configuredMcpServerNames: (cwd) => {
      const cached = names.get(cwd);
      if (cached) return cached;
      const forget = () => {
        if (names.get(cwd) === read) names.delete(cwd);
      };
      const read: Promise<string[]> = Promise.resolve()
        .then(() => runInspect(cli, cwd))
        .then(
          (report) => {
            if (report === null || report === undefined) forget();
            return grokMcpServerNamesFrom(report);
          },
          () => {
            forget();
            return [];
          },
        );
      names.set(cwd, read);
      return read;
    },
  };
}

function isInside(directory: string, target: string): boolean {
  const path = relative(directory, target);
  return Boolean(path) && !path.startsWith("..") && !isAbsolute(path);
}
