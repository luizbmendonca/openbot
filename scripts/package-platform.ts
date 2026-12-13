// Cross-build with the target architecture's SDKs, keeping the development install usable.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const target = process.argv[2];
if (target !== "darwin" && target !== "linux" && target !== "win32")
  throw new Error("Choose darwin, linux or win32 (x64).");
execFileSync(process.execPath, [resolve("scripts/prepare-bastion-assets.ts")], {
  stdio: "inherit",
});
const stage = await mkdtemp(join(tmpdir(), "openbot-package-"));
try {
  for (const item of ["out", "package.json", "bun.lock", "LICENSE", "NOTICE"])
    await cp(item, join(stage, item), { recursive: true });
  execFileSync(
    process.execPath,
    [
      "install",
      "--frozen-lockfile",
      "--production",
      "--ignore-scripts",
      "--cpu=x64",
      `--os=${target}`,
    ],
    { cwd: stage, stdio: "inherit" },
  );
  const platformSDK = join(
    stage,
    "node_modules",
    "@github",
    `copilot-sdk-${target}-x64`,
    "package.json",
  );
  const meta = JSON.parse(await readFile(platformSDK, "utf8"));
  if (!meta.cpu?.includes("x64")) throw new Error("Missing target Copilot runtime.");
  const args =
    target === "darwin"
      ? [
          "--mac",
          "--config.publish.channel=operador-intel",
          ...(process.argv.includes("--signed")
            ? []
            : ["--config.mac.identity=null", "--config.mac.notarize=false"]),
        ]
      : target === "linux"
        ? ["--linux", "AppImage"]
        : ["--win", "nsis"];
  const output = target === "darwin" ? "dist/macos-intel" : `dist/${target}-x64`;
  execFileSync(
    resolve("node_modules/.bin/electron-builder"),
    [
      ...args,
      "--x64",
      "--publish",
      "never",
      `--config.directories.output=${output}`,
      "--config.npmRebuild=false",
      `--config.directories.app=${stage}`,
    ],
    { stdio: "inherit", env: { ...process.env, WINEPREFIX: join(stage, "wine") } },
  );
} finally {
  await rm(stage, { recursive: true, force: true });
}
