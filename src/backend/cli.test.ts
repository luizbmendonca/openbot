// @vitest-environment node

import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CODEX_AGENTS_SETTING_VERSION,
  CODEX_UPKEEP_VERSION,
  CodexCliError,
  codexIsAtLeast,
  copilotSpawnEnv,
  grokHome,
  isSpawnableCopilotCandidate,
  isWindowsNpmShellShim,
  parseAntigravityVersion,
  parseClaudeVersion,
  parseCodexVersion,
  parseCopilotVersion,
  parseGrokVersion,
  resolveAntigravityCli,
  resolveClaudeCli,
  resolveCodexCli,
  resolveCopilotCli,
  resolveGrokCli,
  windowsFallbackPaths,
} from "./cli";

const originalAppData = process.env.APPDATA;
const originalLocalAppData = process.env.LOCALAPPDATA;
const originalPath = process.env.PATH;
const originalCopilotPath = process.env.OPENBOT_COPILOT_PATH;
const originalAgyPath = process.env.OPENBOT_AGY_PATH;
const originalGrokPath = process.env.OPENBOT_GROK_PATH;
const temporaryPaths: string[] = [];

afterEach(async () => {
  restoreEnvironment("APPDATA", originalAppData);
  restoreEnvironment("LOCALAPPDATA", originalLocalAppData);
  restoreEnvironment("PATH", originalPath);
  restoreEnvironment("OPENBOT_COPILOT_PATH", originalCopilotPath);
  restoreEnvironment("OPENBOT_AGY_PATH", originalAgyPath);
  restoreEnvironment("OPENBOT_GROK_PATH", originalGrokPath);
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("Codex CLI version parsing", () => {
  it("reads the installed CLI version format", () => {
    expect(parseCodexVersion("codex-cli 0.144.1\n")).toBe("0.144.1");
  });

  it("fails closed on an unknown format", () => {
    expect(() => parseCodexVersion("Codex development build")).toThrow(CodexCliError);
  });
});

describe("codexIsAtLeast", () => {
  it.each([
    ["0.149.9", CODEX_UPKEEP_VERSION, false],
    ["0.150.0", CODEX_UPKEEP_VERSION, true],
    ["0.150.1", CODEX_UPKEEP_VERSION, true],
    ["1.0.0", CODEX_UPKEEP_VERSION, true],
    ["0.99.0", CODEX_UPKEEP_VERSION, false],
    ["0.144.6", CODEX_AGENTS_SETTING_VERSION, false],
    ["0.145.0", CODEX_AGENTS_SETTING_VERSION, true],
  ])("%s against %s: %s", (version, minimum, expected) => {
    expect(codexIsAtLeast(version, minimum)).toBe(expected);
  });

  it("is false for a version nobody knows", () => {
    for (const version of [null, "", "fake", "0.180", "0.180.x"]) {
      expect(codexIsAtLeast(version, "0.0.1")).toBe(false);
    }
  });
});

describe("Claude CLI version parsing", () => {
  it("reads the installed CLI version format", () => {
    expect(parseClaudeVersion("2.1.231 (Claude Code)\n")).toBe("2.1.231");
  });

  it("fails closed on an unknown format", () => {
    expect(() => parseClaudeVersion("Claude development build")).toThrow(CodexCliError);
  });
});

describe("Copilot CLI", () => {
  it("reads the installed CLI version format", () => {
    expect(parseCopilotVersion("GitHub Copilot CLI 1.0.112.\nRun 'copilot update'")).toBe(
      "1.0.112",
    );
    expect(() => parseCopilotVersion("Copilot development build")).toThrow(CodexCliError);
  });

  it.runIf(process.platform !== "win32")("resolves the configured executable", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-cli-test-"));
    temporaryPaths.push(root);
    const executable = join(root, "copilot");
    await writeFile(executable, "#!/bin/sh\necho 'GitHub Copilot CLI 1.0.112.'\n");
    await chmod(executable, 0o755);
    process.env.OPENBOT_COPILOT_PATH = executable;

    await expect(resolveCopilotCli()).resolves.toEqual({ executable, version: "1.0.112" });
  });

  it.runIf(process.platform !== "win32")("reports an outdated CLI", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-cli-test-"));
    temporaryPaths.push(root);
    const executable = join(root, "copilot");
    await writeFile(executable, "#!/bin/sh\necho 'GitHub Copilot CLI 1.0.111.'\n");
    await chmod(executable, 0o755);
    process.env.OPENBOT_COPILOT_PATH = executable;

    // 1.0.112 is the CLI paired with the bundled SDK; anything older is outdated.
    const outdated = resolveCopilotCli();
    await expect(outdated).rejects.toMatchObject({ code: "outdated" });
    await expect(outdated).rejects.toThrow(
      "Copilot CLI 1.0.111 is too old. Update it with `npm install -g @github/copilot`, then check again.",
    );
  });

  it("only accepts candidates the SDK can start without a shell or Electron", () => {
    expect(isSpawnableCopilotCandidate("/usr/local/bin/copilot")).toBe(true);
    expect(isSpawnableCopilotCandidate("C:\\Links\\copilot.exe")).toBe(true);
    for (const path of [
      "C:\\Users\\Jane\\AppData\\Roaming\\npm\\copilot.cmd",
      "C:\\tools\\copilot.BAT",
      "C:\\tools\\copilot.ps1",
      "/opt/copilot/index.js",
      "/opt/copilot/index.mjs",
    ]) {
      expect(isSpawnableCopilotCandidate(path), path).toBe(false);
    }
  });

  it.runIf(process.platform !== "win32")(
    "reports an npm command shim as not installed with an install hint",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "openbot-cli-test-"));
      temporaryPaths.push(root);
      const shim = join(root, "copilot.cmd");
      await writeFile(shim, "@echo 1.0.112\n");
      await chmod(shim, 0o755);
      process.env.OPENBOT_COPILOT_PATH = shim;

      await expect(resolveCopilotCli()).rejects.toMatchObject({
        code: "missing",
        message: expect.stringContaining("winget install GitHub.Copilot"),
      });
    },
  );

  it("skips npm's extensionless Windows shell shim next to its .cmd shim", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-cli-test-"));
    temporaryPaths.push(root);
    const shim = join(root, "copilot");
    await writeFile(shim, "#!/bin/sh\n");
    await expect(isWindowsNpmShellShim(shim, "win32")).resolves.toBe(false);
    await writeFile(`${shim}.cmd`, "@echo off\n");
    await expect(isWindowsNpmShellShim(shim, "win32")).resolves.toBe(true);
    await expect(isWindowsNpmShellShim(`${shim}.cmd`, "win32")).resolves.toBe(false);
    await expect(isWindowsNpmShellShim(shim, "linux")).resolves.toBe(false);

    const ps1Only = join(root, "other");
    await writeFile(`${ps1Only}.ps1`, "\n");
    await expect(isWindowsNpmShellShim(ps1Only, "win32")).resolves.toBe(true);
  });

  it.runIf(process.platform === "win32")(
    "reports npm's shell shims as not installed with the winget hint",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "openbot-cli-test-"));
      temporaryPaths.push(root);
      const shim = join(root, "copilot");
      await writeFile(shim, "#!/bin/sh\n");
      await writeFile(`${shim}.cmd`, "@echo 1.0.112\n");
      process.env.OPENBOT_COPILOT_PATH = shim;
      await expect(resolveCopilotCli()).rejects.toMatchObject({
        code: "missing",
        message: expect.stringContaining("winget install GitHub.Copilot"),
      });
    },
  );

  it("reports a missing CLI and never resolves to a JavaScript entry point", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-cli-test-"));
    temporaryPaths.push(root);
    const script = join(root, "index.js");
    await writeFile(script, "console.log('1.0.112')\n");
    await chmod(script, 0o755);

    process.env.OPENBOT_COPILOT_PATH = join(root, "missing-copilot");
    await expect(resolveCopilotCli()).rejects.toMatchObject({ code: "missing" });
    process.env.OPENBOT_COPILOT_PATH = script;
    await expect(resolveCopilotCli()).rejects.toMatchObject({ code: "missing" });
  });

  it("puts the CLI directory first on PATH so its node shim can start", () => {
    const env = copilotSpawnEnv(join("/opt", "tools", "bin", "copilot"), {
      PATH: ["/usr/bin", "/bin"].join(delimiter),
      HOME: "/home/test",
    });
    expect(env.PATH).toBe([join("/opt", "tools", "bin"), "/usr/bin", "/bin"].join(delimiter));
    expect(env.HOME).toBe("/home/test");
  });

  it("keeps the Copilot CLI from updating itself", () => {
    const env = copilotSpawnEnv("/opt/copilot", { PATH: "/usr/bin", COPILOT_AUTO_UPDATE: "true" });
    expect(env.COPILOT_AUTO_UPDATE).toBe("false");
  });
});

describe("Antigravity CLI (Gemini)", () => {
  it("reads its version", () => {
    expect(parseAntigravityVersion("agy 1.5.28\n")).toBe("1.5.28");
    expect(() => parseAntigravityVersion("agy")).toThrow(CodexCliError);
  });

  it.skipIf(process.platform === "win32")(
    "finds an installed agy, refuses an old one and explains how to install a missing one",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "bastion-agy-cli-"));
      temporaryPaths.push(directory);
      const executable = join(directory, "agy");
      await writeFile(executable, "#!/bin/sh\necho 1.5.28\n");
      await chmod(executable, 0o755);
      process.env.OPENBOT_AGY_PATH = executable;
      await expect(resolveAntigravityCli()).resolves.toEqual({
        executable,
        version: "1.5.28",
        args: ["acp"],
      });

      await writeFile(executable, "#!/bin/sh\necho 1.5.20\n");
      const outdated = resolveAntigravityCli();
      await expect(outdated).rejects.toMatchObject({ code: "outdated" });
      await expect(outdated).rejects.toThrow("agy update");

      process.env.OPENBOT_AGY_PATH = join(directory, "missing");
      const missing = resolveAntigravityCli();
      await expect(missing).rejects.toMatchObject({ code: "missing" });
      await expect(missing).rejects.toThrow("https://antigravity.google/cli/install.sh");
    },
  );
});

describe("Grok Build CLI (Grok)", () => {
  it("reads its version and its home folder", () => {
    expect(parseGrokVersion("grok 1.0.112 (87734434fd21)\n")).toBe("1.0.112");
    expect(() => parseGrokVersion("grok")).toThrow(CodexCliError);
    expect(grokHome("/home/person", {})).toBe(join("/home/person", ".grok"));
    expect(grokHome("/home/person", { GROK_HOME: "/data/grok" })).toBe("/data/grok");
    expect(grokHome("/home/person", { GROK_HOME: "relative" })).toBe(join("/home/person", ".grok"));
  });

  it.skipIf(process.platform === "win32")(
    "finds an installed grok, starts it as its own ACP agent and explains how to install it",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "bastion-grok-cli-"));
      temporaryPaths.push(directory);
      const executable = join(directory, "grok");
      await writeFile(executable, "#!/bin/sh\necho 'grok 1.0.112 (87734434fd21)'\n");
      await chmod(executable, 0o755);
      process.env.OPENBOT_GROK_PATH = executable;
      await expect(resolveGrokCli()).resolves.toEqual({
        executable,
        version: "1.0.112",
        args: ["agent", "--no-leader", "stdio"],
      });

      await writeFile(executable, "#!/bin/sh\nexit 3\n");
      await expect(resolveGrokCli()).rejects.toMatchObject({ code: "invalid" });

      process.env.OPENBOT_GROK_PATH = join(directory, "missing");
      const missing = resolveGrokCli();
      await expect(missing).rejects.toMatchObject({ code: "missing" });
      await expect(missing).rejects.toThrow("https://x.ai/cli/unified/install.sh");
      await expect(missing).rejects.toThrow("grok login");
    },
  );
});

describe("Windows CLI fallback paths", () => {
  it("includes current installer paths", () => {
    const environment = {
      APPDATA: "C:\\Users\\Jane Doe\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\Jane Doe\\AppData\\Local",
    };

    expect(windowsFallbackPaths("codex", "C:\\Users\\Jane Doe", environment)).toContain(
      "C:\\Users\\Jane Doe\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe",
    );
    expect(windowsFallbackPaths("claude", "C:\\Users\\Jane Doe", environment)).toEqual(
      expect.arrayContaining([
        "C:\\Users\\Jane Doe\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe",
        "C:\\Users\\Jane Doe\\.local\\bin\\claude.exe",
        "C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\\claude.cmd",
      ]),
    );
    expect(windowsFallbackPaths("grok", "C:\\Users\\Jane Doe", environment)).toEqual(
      expect.arrayContaining([
        "C:\\Users\\Jane Doe\\.grok\\bin\\grok.exe",
        "C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\\grok.cmd",
      ]),
    );
    expect(windowsFallbackPaths("copilot", "C:\\Users\\Jane Doe", environment)).toEqual(
      expect.arrayContaining([
        "C:\\Users\\Jane Doe\\AppData\\Local\\Microsoft\\WinGet\\Links\\copilot.exe",
        "C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\\copilot.cmd",
      ]),
    );
  });

  it.runIf(process.platform === "win32")(
    "runs npm command shims when the user profile contains a space",
    async () => {
      await createWindowsNpmShims();
      await expect(resolveCodexCli()).resolves.toMatchObject({ version: "0.144.1" });
      await expect(resolveClaudeCli()).resolves.toMatchObject({ version: "2.1.231" });
    },
  );

  it.runIf(process.platform === "win32")("reports a CLI that exists but cannot start", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-cli-test-"));
    temporaryPaths.push(root);
    const appData = join(root, "User Name", "AppData", "Roaming");
    await mkdir(join(appData, "npm"), { recursive: true });
    await writeFile(join(appData, "npm", "codex.cmd"), "@echo off\r\nexit /b 1\r\n");
    useIsolatedWindowsEnvironment(appData, join(root, "missing-local-app-data"));

    await expect(resolveCodexCli()).rejects.toMatchObject({
      code: "invalid",
      message:
        "Codex CLI was found but could not be started. Run `codex --version` in a new terminal.",
    });
  });
});

async function createWindowsNpmShims(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "openbot-cli-test-"));
  temporaryPaths.push(root);
  const appData = join(root, "User Name", "AppData", "Roaming");
  const npmDirectory = join(appData, "npm");
  await mkdir(npmDirectory, { recursive: true });
  await Promise.all([
    writeFile(join(npmDirectory, "codex.cmd"), "@echo off\r\necho codex-cli 0.144.1\r\n"),
    writeFile(join(npmDirectory, "claude.cmd"), "@echo off\r\necho 2.1.231 (Claude Code)\r\n"),
  ]);
  useIsolatedWindowsEnvironment(appData, join(root, "missing-local-app-data"));
}

function useIsolatedWindowsEnvironment(appData: string, localAppData: string): void {
  process.env.APPDATA = appData;
  process.env.LOCALAPPDATA = localAppData;
  process.env.PATH = "";
}

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
