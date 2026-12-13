import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FuseV1Options, getCurrentFuseWire } from "@electron/fuses";
import { verifyCopilotMacRuntime, verifyMachO } from "./macos-runtime-architecture";
import { waitForPackageProfile } from "./package-profile-ready";

const FUSE_DISABLED = 48;
const FUSE_ENABLED = 49;

const appPath = resolve(process.argv[2] ?? "dist/mac-arm64/Bastion.app");
const expectedArch = process.argv.includes("--x64") ? "x86_64" : "arm64";
const translatedLaunch = expectedArch === "x86_64" && process.arch === "arm64";
const contentsPath = resolve(appPath, "Contents");
const executablePath = resolve(contentsPath, "MacOS/Bastion");
const resourcesPath = resolve(contentsPath, "Resources");
const plistPath = resolve(contentsPath, "Info.plist");

await Promise.all([
  access(executablePath),
  access(resolve(resourcesPath, "app.asar")),
  verifyCopilotMacRuntime(resourcesPath, expectedArch),
  access(resolve(resourcesPath, "icon.icns")),
  access(resolve(resourcesPath, "licenses/Electron-LICENSE")),
  access(resolve(resourcesPath, "licenses/LICENSES.chromium.html")),
]);

const plist = JSON.parse(run("plutil", ["-convert", "json", "-o", "-", plistPath])) as Record<
  string,
  unknown
>;
expectEqual(plist.CFBundleDisplayName, "Bastion", "display name");
expectEqual(plist.CFBundleExecutable, "Bastion", "executable name");
expectEqual(plist.CFBundleIdentifier, "br.com.luizbmendonca.openbot.operador", "bundle identifier");
expectEqual(plist.CFBundleIconFile, "icon.icns", "application icon");
assert.deepEqual(
  await readFile(resolve(resourcesPath, "icon.icns")),
  await readFile("build/bastion/icon.icns"),
);
assert.deepEqual(
  await readFile(resolve(resourcesPath, "bastion/icon.png")),
  await readFile("build/bastion/renderer/icon.png"),
);
expectEqual(plist.LSMinimumSystemVersion, "12.0", "minimum macOS version");
if (!plist.ElectronAsarIntegrity) throw new Error("ASAR integrity metadata is missing.");

const packageJson = JSON.parse(await readFile("package.json", "utf8")) as { version?: unknown };
expectEqual(plist.CFBundleShortVersionString, packageJson.version, "application version");

const feed = await readFile(join(resourcesPath, "app-update.yml"), "utf8");
for (const setting of [
  "provider: github",
  "owner: luizbmendonca",
  "repo: openbot",
  `channel: ${expectedArch === "x86_64" ? "operador-intel" : "operador"}`,
]) {
  if (!feed.split(/\r?\n/).includes(setting)) throw new Error("Unexpected fork update feed.");
}
verifyMachO(executablePath, expectedArch);

const fuses = await getCurrentFuseWire(executablePath);
const expectedFuses: Array<[FuseV1Options, number]> = [
  [FuseV1Options.RunAsNode, FUSE_DISABLED],
  [FuseV1Options.EnableCookieEncryption, FUSE_ENABLED],
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable, FUSE_DISABLED],
  [FuseV1Options.EnableNodeCliInspectArguments, FUSE_DISABLED],
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FUSE_ENABLED],
  [FuseV1Options.OnlyLoadAppFromAsar, FUSE_ENABLED],
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot, FUSE_DISABLED],
  [FuseV1Options.GrantFileProtocolExtraPrivileges, FUSE_DISABLED],
];
for (const [fuse, expected] of expectedFuses) {
  if (fuses[fuse] !== expected) {
    throw new Error(`Unexpected Electron fuse ${FuseV1Options[fuse]}: ${String(fuses[fuse])}`);
  }
}

await verifyLaunch(executablePath);

console.log(`Verified ${appPath}`);
console.log(
  `Bastion ${String(packageJson.version)} · ${expectedArch} · Copilot runtime · icon · licenses · ASAR integrity · hardened fuses · launch`,
);

function expectEqual(actual: unknown, expected: unknown, label: string): void {
  if (actual !== expected) {
    throw new Error(`Unexpected ${label}: ${String(actual)} (expected ${String(expected)})`);
  }
}

function run(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: "utf8" }).trim();
}

async function verifyLaunch(executable: string): Promise<void> {
  const userDataPath = await mkdtemp(join(tmpdir(), "openbot-package-smoke-"));
  const child = spawn(executable, [`--user-data-dir=${userDataPath}`], {
    env: {
      ...process.env,
      OPENBOT_CODEX_PATH: join(userDataPath, "missing-codex"),
      OPENBOT_CLAUDE_PATH: join(userDataPath, "missing-claude"),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-4_000);
  });

  const ready = new AbortController();
  try {
    await Promise.race([
      new Promise<never>((_, reject) => {
        child.once("exit", (code, signal) => {
          reject(
            new Error(
              `Packaged Bastion exited during launch (${signal ?? `code ${String(code)}`}): ${stderr.trim()}`,
            ),
          );
        });
      }),
      waitForPackageProfile(userDataPath, ready.signal, translatedLaunch ? 120_000 : 45_000),
    ]);
    await verifySecondInstanceExits(executable, userDataPath);
    if (child.exitCode !== null || child.signalCode)
      throw new Error("Primary instance exited during the second launch.");
  } finally {
    ready.abort();
    child.kill("SIGTERM");
    await Promise.race([
      new Promise<void>((resolveExit) => child.once("exit", () => resolveExit())),
      new Promise<void>((resolveDelay) =>
        setTimeout(() => {
          child.kill("SIGKILL");
          resolveDelay();
        }, 2_000),
      ),
    ]);
    await rm(userDataPath, { recursive: true, force: true });
  }
}

async function verifySecondInstanceExits(executable: string, userDataPath: string): Promise<void> {
  const second = spawn(executable, [`--user-data-dir=${userDataPath}`], {
    env: {
      ...process.env,
      OPENBOT_CODEX_PATH: join(userDataPath, "missing-codex"),
      OPENBOT_CLAUDE_PATH: join(userDataPath, "missing-claude"),
    },
    stdio: "ignore",
  });
  const result = await Promise.race([
    new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
      second.once("exit", (code, signal) => resolveExit({ code, signal }));
    }),
    new Promise<null>((resolveDelay) =>
      setTimeout(() => resolveDelay(null), translatedLaunch ? 60_000 : 20_000).unref(),
    ),
  ]);
  if (!result) {
    second.kill("SIGKILL");
    throw new Error("A second OpenBot instance did not exit.");
  }
  if (result.code !== 0 || result.signal) {
    throw new Error(
      `A second OpenBot instance exited unexpectedly (${result.signal ?? `code ${String(result.code)}`}).`,
    );
  }
}
