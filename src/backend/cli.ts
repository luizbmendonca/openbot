import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join, win32 } from "node:path";
import { promisify } from "node:util";
import { providerInstallCommand, providerUpdateCommand } from "../shared/providers";

const execFileAsync = promisify(execFile);
const MINIMUM_CODEX_VERSION = [0, 144, 1] as const;

/**
 * Memory upkeep asks Codex only from this version on: the first that says of each tool server of a
 * thread whether it is off (`runtimeStatus` in mcpServerStatus/list). Before it, a server that is
 * off, one that failed and one with no tools look the same.
 */
export const CODEX_UPKEEP_VERSION = "0.150.0";
/**
 * The first version that takes `agents.enabled`, which removes the sub-agent tools from a thread.
 * 0.144.6 and older refuse a thread that has it.
 */
export const CODEX_AGENTS_SETTING_VERSION = "0.145.0";

export interface CodexCliInfo {
  executable: string;
  version: string;
}

export interface ClaudeCliInfo {
  executable: string;
  version: string;
}

export interface CopilotCliInfo {
  executable: string;
  version: string;
  /** The person's own CLI, or the runtime Bastion downloaded into its data folder. */
  source?: "installed" | "managed";
}

/**
 * An installed CLI that speaks the Agent Client Protocol (ACP) over stdio, such as Antigravity
 * CLI. `args` start it in ACP mode.
 */
export interface AcpCliInfo {
  executable: string;
  version: string;
  args: string[];
}

/**
 * Antigravity CLI loads every MCP tool a session's servers offer from this version on; before it,
 * tools past a token budget were dropped without a word (google-antigravity/antigravity-cli#1530).
 */
const MINIMUM_ANTIGRAVITY_VERSION = [1, 5, 26] as const;

/** The Copilot CLI paired with the bundled @github/copilot-sdk (its `copilotCliVersion`). */
const MINIMUM_COPILOT_VERSION = [1, 0, 112] as const;

/**
 * The SDK starts the CLI without a shell and starts a JavaScript entry point with
 * process.execPath (Electron itself), so only a directly runnable executable is usable.
 */
export function isSpawnableCopilotCandidate(path: string): boolean {
  return ![".js", ".cjs", ".mjs", ".cmd", ".bat", ".ps1"].includes(extname(path).toLowerCase());
}

/**
 * On Windows npm installs an extensionless `#!/bin/sh` shim next to its `.cmd` and `.ps1` shims;
 * `where.exe` lists it, but it cannot be started directly.
 */
export async function isWindowsNpmShellShim(
  path: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (platform !== "win32" || extname(path) !== "") return false;
  for (const extension of [".cmd", ".ps1"]) {
    try {
      await access(`${path}${extension}`, constants.F_OK);
      return true;
    } catch {
      // Try the next sibling shim.
    }
  }
  return false;
}

export class CodexCliError extends Error {
  constructor(
    message: string,
    readonly code: "missing" | "invalid" | "outdated",
  ) {
    super(message);
    this.name = "CodexCliError";
  }
}

export async function resolveCodexCli(): Promise<CodexCliInfo> {
  const candidates = await collectCandidates("codex", process.env.OPENBOT_CODEX_PATH);
  const failures: CodexCliError[] = [];

  for (const candidate of candidates) {
    if (!(await isExecutable(candidate))) continue;

    try {
      const stdout = await readCliVersion(candidate);
      const version = parseCodexVersion(stdout);
      if (!isMinimumVersion(version)) {
        throw new CodexCliError(
          `Codex CLI ${version} is too old. Bastion requires 0.144.1 or newer.`,
          "outdated",
        );
      }

      return { executable: candidate, version };
    } catch (error) {
      failures.push(
        error instanceof CodexCliError
          ? error
          : new CodexCliError("Codex CLI was found but could not be started.", "invalid"),
      );
    }
  }

  const outdated = failures.find((failure) => failure.code === "outdated");
  if (outdated) throw outdated;
  if (failures.length > 0) {
    throw new CodexCliError(
      "Codex CLI was found but could not be started. Run `codex --version` in a new terminal.",
      "invalid",
    );
  }

  throw new CodexCliError(
    `Codex CLI was not found. Install it with \`${providerInstallCommand("codex", process.platform)}\`, run \`codex login\`, then check again.`,
    "missing",
  );
}

export async function resolveClaudeCli(): Promise<ClaudeCliInfo> {
  const candidates = await collectCandidates("claude", process.env.OPENBOT_CLAUDE_PATH);
  let foundCandidate = false;

  for (const candidate of candidates) {
    if (!(await isExecutable(candidate))) continue;
    foundCandidate = true;

    try {
      const stdout = await readCliVersion(candidate);
      return { executable: candidate, version: parseClaudeVersion(stdout) };
    } catch {
      // Try the next executable candidate.
    }
  }

  if (foundCandidate) {
    throw new CodexCliError(
      "Claude CLI was found but could not be started. Run `claude --version` in a new terminal.",
      "invalid",
    );
  }

  throw new CodexCliError(
    `Claude CLI was not found. Install Claude Code with \`${providerInstallCommand("claude", process.platform)}\`, run \`claude auth login\`, then check again.`,
    "missing",
  );
}

export interface CopilotCliLookup {
  /**
   * The version already known for an executable that has not changed since it was read, or null.
   * A known version is used without starting the CLI.
   */
  knownVersion?: (executable: string) => Promise<string | null>;
}

/**
 * Finds the user's installed GitHub Copilot CLI. It never resolves to a JavaScript entry point: the
 * SDK would run it with Electron itself. When none is compatible, copilot-runtime.ts supplies the
 * pinned runtime Bastion downloads.
 */
export async function resolveCopilotCli(lookup: CopilotCliLookup = {}): Promise<CopilotCliInfo> {
  const candidates = await collectCandidates("copilot", process.env.OPENBOT_COPILOT_PATH);
  const failures: CodexCliError[] = [];
  let shellOnly = false;

  for (const candidate of candidates) {
    if (!(await isExecutable(candidate))) continue;
    if (!isSpawnableCopilotCandidate(candidate) || (await isWindowsNpmShellShim(candidate))) {
      shellOnly = true;
      continue;
    }

    try {
      const known = lookup.knownVersion
        ? await lookup.knownVersion(candidate).catch(() => null)
        : null;
      const version =
        known ?? parseCopilotVersion(await readCliVersion(candidate, copilotSpawnEnv(candidate)));
      if (!isAtLeast(version, MINIMUM_COPILOT_VERSION)) {
        throw new CodexCliError(
          `Copilot CLI ${version} is too old. Update it with \`${providerUpdateCommand("copilot", process.platform)}\`, then check again.`,
          "outdated",
        );
      }
      return { executable: candidate, version };
    } catch (error) {
      failures.push(
        error instanceof CodexCliError
          ? error
          : new CodexCliError("Copilot CLI was found but could not be started.", "invalid"),
      );
    }
  }

  const outdated = failures.find((failure) => failure.code === "outdated");
  if (outdated) throw outdated;
  if (failures.length > 0) {
    throw new CodexCliError(
      "Copilot CLI was found but could not be started. Run `copilot --version` in a new terminal.",
      "invalid",
    );
  }

  if (shellOnly) {
    throw new CodexCliError(
      `Bastion cannot start the npm script install of GitHub Copilot CLI. Install it with \`${providerInstallCommand("copilot", "win32")}\`, run \`copilot login\`, then check again.`,
      "missing",
    );
  }
  throw new CodexCliError(
    `GitHub Copilot CLI was not found. Install it with \`${providerInstallCommand("copilot", process.platform)}\`, run \`copilot login\`, then check again.`,
    "missing",
  );
}

/** How to install Antigravity CLI on this platform. */
export const ANTIGRAVITY_INSTALL_COMMAND = providerInstallCommand("gemini", process.platform);

/**
 * Finds the user's installed Antigravity CLI (`agy`), which serves Gemini over ACP (`agy acp`).
 * Bastion never installs it: the person's own CLI and Google sign-in are used.
 */
export async function resolveAntigravityCli(): Promise<AcpCliInfo> {
  const candidates = await collectCandidates("agy", process.env.OPENBOT_AGY_PATH);
  const failures: CodexCliError[] = [];

  for (const candidate of candidates) {
    if (!(await isExecutable(candidate))) continue;
    try {
      const version = parseAntigravityVersion(
        await readCliVersion(candidate, nodeCliSpawnEnv(candidate), 15_000),
      );
      if (!isAtLeast(version, MINIMUM_ANTIGRAVITY_VERSION)) {
        throw new CodexCliError(
          `Antigravity CLI ${version} is too old for Gemini. Run \`agy update\` and choose Gemini again.`,
          "outdated",
        );
      }
      return { executable: candidate, version, args: ["acp"] };
    } catch (error) {
      failures.push(
        error instanceof CodexCliError
          ? error
          : new CodexCliError("Antigravity CLI was found but could not be started.", "invalid"),
      );
    }
  }

  const outdated = failures.find((failure) => failure.code === "outdated");
  if (outdated) throw outdated;
  if (failures.length > 0) {
    throw new CodexCliError(
      "Antigravity CLI was found but could not be started. Run `agy --version` in a new terminal.",
      "invalid",
    );
  }
  throw new CodexCliError(
    `Gemini runs on Google's Antigravity CLI, which was not found. Install it with \`${ANTIGRAVITY_INSTALL_COMMAND}\`, run \`agy\` and sign in with your Google account, then choose Gemini again.`,
    "missing",
  );
}

/** How to install Grok Build, xAI's Grok CLI, on this platform. It puts `grok` in ~/.grok/bin. */
export const GROK_INSTALL_COMMAND = providerInstallCommand("grok", process.platform);

/**
 * Finds the user's installed Grok Build CLI (`grok`), which serves Grok over ACP
 * (`grok agent stdio`). Bastion never installs it: the person's own CLI and sign-in are used.
 * `--no-leader` keeps each Bastion process its own agent, so the environment it is started with
 * (such as memory turned off) applies, instead of a shared leader started elsewhere.
 */
export async function resolveGrokCli(): Promise<AcpCliInfo> {
  const candidates = await collectCandidates("grok", process.env.OPENBOT_GROK_PATH);
  const failures: CodexCliError[] = [];

  for (const candidate of candidates) {
    if (!(await isExecutable(candidate))) continue;
    try {
      const version = parseGrokVersion(
        await readCliVersion(candidate, nodeCliSpawnEnv(candidate), 15_000),
      );
      return { executable: candidate, version, args: ["agent", "--no-leader", "stdio"] };
    } catch (error) {
      failures.push(
        error instanceof CodexCliError
          ? error
          : new CodexCliError("Grok Build was found but could not be started.", "invalid"),
      );
    }
  }

  if (failures.length > 0) {
    throw new CodexCliError(
      "Grok Build was found but could not be started. Run `grok --version` in a new terminal.",
      "invalid",
    );
  }
  throw new CodexCliError(
    `Grok runs on xAI's Grok Build CLI, which was not found. Install it with \`${GROK_INSTALL_COMMAND}\`, run \`grok login\`, then check again.`,
    "missing",
  );
}

/** `grok --version` prints, for example, `grok 1.0.112 (87734434fd21)`. */
export function parseGrokVersion(output: string): string {
  const match = output.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) throw new CodexCliError("Unable to read the Grok Build version.", "invalid");
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

export function parseAntigravityVersion(output: string): string {
  const match = output.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) throw new CodexCliError("Unable to read the Antigravity CLI version.", "invalid");
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

/**
 * Environment for a CLI npm installed as a `#!/usr/bin/env node` script: a packaged macOS app has
 * a minimal PATH, so the CLI's own directory (where npm also put `node`) comes first.
 */
export function nodeCliSpawnEnv(
  executable: string,
  environment: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(environment)) {
    if (typeof value === "string") env[key] = value;
  }
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const directory = dirname(executable);
  const current = env[pathKey] ?? "";
  if (directory && directory !== "." && !current.split(delimiter).includes(directory)) {
    env[pathKey] = current ? `${directory}${delimiter}${current}` : directory;
  }
  return env;
}

/**
 * Environment for the Copilot CLI. npm installs it as a `#!/usr/bin/env node` script, and a packaged
 * macOS app has a minimal PATH, so the CLI's own directory (where npm also put `node`) comes first.
 * Auto-update stays off: a CLI that replaces itself mid-session can stop speaking the SDK protocol.
 */
export function copilotSpawnEnv(
  executable: string,
  environment: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  return { ...nodeCliSpawnEnv(executable, environment), COPILOT_AUTO_UPDATE: "false" };
}

export function parseCopilotVersion(output: string): string {
  const match = output.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) throw new CodexCliError("Unable to read the Copilot CLI version.", "invalid");
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

export function parseCodexVersion(output: string): string {
  const match = output.match(/(?:codex-cli\s+)?(\d+)\.(\d+)\.(\d+)/i);
  if (!match) throw new CodexCliError("Unable to read the Codex CLI version.", "invalid");
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

export function parseClaudeVersion(output: string): string {
  const match = output.match(/(\d+)\.(\d+)\.(\d+)(?:\s+\(Claude Code\))?/i);
  if (!match) throw new CodexCliError("Unable to read the Claude CLI version.", "invalid");
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

/** Whether a Codex is this version or newer. One whose version is not known, or no version, is not. */
export function codexIsAtLeast(version: string | null, minimum: string): boolean {
  return (
    version !== null &&
    /^\d+\.\d+\.\d+$/.test(version) &&
    isAtLeast(version, minimum.split(".").map(Number))
  );
}

function isMinimumVersion(version: string): boolean {
  return isAtLeast(version, MINIMUM_CODEX_VERSION);
}

function isAtLeast(version: string, minimum: readonly number[]): boolean {
  const parts = version.split(".").map(Number);
  for (let index = 0; index < minimum.length; index += 1) {
    if (parts[index] > minimum[index]) return true;
    if (parts[index] < minimum[index]) return false;
  }
  return true;
}

type CliCommand = "codex" | "claude" | "copilot" | "agy" | "grok";

async function collectCandidates(
  command: CliCommand,
  configuredPath: string | undefined,
): Promise<string[]> {
  const candidates: string[] = [];
  const override = configuredPath?.trim();
  if (override) return [override];

  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync("where.exe", [command], {
        timeout: 5_000,
        maxBuffer: 64 * 1024,
      });
      candidates.push(
        ...stdout
          .split(/\r?\n/u)
          .map((path) => path.trim())
          .filter(Boolean),
      );
    } catch {
      // Known Windows install locations are checked next.
    }
    candidates.push(...windowsFallbackPaths(command));
  } else {
    try {
      const { stdout } = await execFileAsync("/bin/zsh", ["-lic", `command -v ${command}`], {
        timeout: 5_000,
        maxBuffer: 64 * 1024,
      });
      if (stdout.trim()) candidates.push(stdout.trim());
    } catch {
      // Packaged macOS apps often have a restricted PATH; known locations are checked next.
    }
    candidates.push(...posixFallbackPaths(command));
  }

  return [...new Set(candidates)];
}

export function windowsFallbackPaths(
  command: CliCommand,
  userHome = homedir(),
  environment: NodeJS.ProcessEnv = process.env,
): string[] {
  const paths: string[] = [];
  const appData = environment.APPDATA?.trim();
  const localAppData = environment.LOCALAPPDATA?.trim();

  if (command === "codex" && localAppData) {
    paths.push(win32.join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe"));
  }
  if (command === "agy" && localAppData) {
    paths.push(win32.join(localAppData, "Programs", "Antigravity", "bin", "agy.exe"));
  }
  if (command === "grok") {
    const home = environment.GROK_HOME?.trim();
    const grok = home && win32.isAbsolute(home) ? home : win32.join(userHome, ".grok");
    paths.push(win32.join(grok, "bin", "grok.exe"));
  }
  if ((command === "claude" || command === "copilot") && localAppData) {
    paths.push(win32.join(localAppData, "Microsoft", "WinGet", "Links", `${command}.exe`));
  }
  if (appData) paths.push(win32.join(appData, "npm", `${command}.cmd`));
  paths.push(
    win32.join(userHome, ".local", "bin", `${command}.exe`),
    win32.join(userHome, ".bun", "bin", `${command}.exe`),
    win32.join(userHome, ".bun", "bin", `${command}.cmd`),
  );
  if (localAppData) {
    paths.push(
      win32.join(localAppData, "pnpm", `${command}.exe`),
      win32.join(localAppData, "pnpm", `${command}.cmd`),
    );
  }

  return paths;
}

function posixFallbackPaths(command: CliCommand): string[] {
  const paths = [join(homedir(), ".local", "bin", command)];
  if (command === "claude") paths.push(join(homedir(), ".claude", "local", "claude"));
  // Grok Build's installers put the binary in its home folder ($GROK_HOME, else ~/.grok).
  if (command === "grok") paths.push(join(grokHome(), "bin", "grok"));
  paths.push(`/opt/homebrew/bin/${command}`, `/usr/local/bin/${command}`);
  return paths;
}

/** Grok Build's folder: `$GROK_HOME` when it is an absolute path, else `~/.grok`. */
export function grokHome(
  userHome: string = homedir(),
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const configured = environment.GROK_HOME?.trim();
  if (configured && isAbsolute(configured)) return configured;
  return join(userHome, ".grok");
}

async function readCliVersion(
  candidate: string,
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 5_000,
): Promise<string> {
  if (process.platform === "win32" && [".bat", ".cmd"].includes(extname(candidate).toLowerCase())) {
    const commandProcessor = process.env.ComSpec?.trim() || "cmd.exe";
    const escapedCandidate = candidate.replaceAll("%", "%%");
    const { stdout } = await execFileAsync(
      commandProcessor,
      ["/d", "/s", "/c", `""${escapedCandidate}" --version"`],
      {
        timeout: timeoutMs,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        windowsVerbatimArguments: true,
        env,
      },
    );
    return stdout;
  }

  const { stdout } = await execFileAsync(candidate, ["--version"], {
    timeout: timeoutMs,
    maxBuffer: 64 * 1024,
    windowsHide: process.platform === "win32",
    env,
  });
  return stdout;
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
