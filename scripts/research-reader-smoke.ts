import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Runs the isolated research reader in real Electron against a local fixture.
// On a headless Linux host run it under `xvfb-run -a`.
const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(scriptsRoot);
const outputRoot = await mkdtemp(join(tmpdir(), "openbot-research-reader-build-"));
try {
  const outputPath = join(outputRoot, "research-reader-smoke.mjs");
  const buildCode = await run(process.execPath, [
    "build",
    join(scriptsRoot, "research-reader-smoke-electron.ts"),
    "--target=node",
    "--format=esm",
    "--external=electron",
    `--outfile=${outputPath}`,
  ]);
  if (buildCode !== 0) throw new Error("Unable to build the research reader smoke test.");

  const electron = join(projectRoot, "node_modules", ".bin", "electron");
  const extra = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
  const exitCode = await run(electron, [outputPath, ...extra]);
  if (exitCode !== 0) process.exitCode = exitCode;
} finally {
  await rm(outputRoot, { recursive: true, force: true });
}

function run(executable: string, arguments_: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, arguments_, { stdio: "inherit", env: process.env });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}
