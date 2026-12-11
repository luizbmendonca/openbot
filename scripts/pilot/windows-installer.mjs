// Run on the ephemeral Windows runner. The installers use the normal per-user registry keys.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { openDesktopModelFixture } from "./desktop-model-fixture.mjs";

assert(
  process.platform === "win32" && process.env.RUNNER_ENVIRONMENT === "github-hosted",
  "Use a clean GitHub-hosted Windows runner to exercise the installer's real per-user registration.",
);
const installers = process.argv.slice(2).map((file) => resolve(file));
assert.equal(installers.length, 2, "Supply previous and new NSIS installers.");
const versions = installers.map((file) => {
  const match = /^OpenBot-Operador-(\d+\.\d+\.\d+)-x64\.exe$/.exec(basename(file));
  assert(match, `Unexpected installer name: ${basename(file)}`);
  return match[1];
});
assert.notEqual(versions[0], versions[1]);
for (const file of installers) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  console.log("NSIS", basename(file), "SHA-256", hash.digest("hex"));
}
const work = await mkdtemp(join(tmpdir(), "openbot-e01-"));
const installed = join(work, "Installed OpenBot");
const exe = join(installed, "OpenBot Operador.exe");
const fixture = await openDesktopModelFixture();
async function run(program, args, options = {}) {
  const child = spawn(program, args, {
    stdio: "inherit",
    env: { ...process.env, ...fixture.env },
    ...options,
  });
  const [code, signal] = await once(child, "exit");
  assert.equal(code, 0, `${basename(program)} ${args[0]} exited with ${code ?? signal}`);
}
const smoke = (phase, profile, version) =>
  run(process.execPath, [
    "scripts/pilot/installed-desktop.mjs",
    phase,
    exe,
    join(work, profile),
    version,
  ]);
try {
  for (const [i, installer] of installers.entries()) {
    // NSIS requires /D= as the unquoted final argument even when the path contains spaces.
    await run(installer, ["/S", "/currentuser", `/D=${installed}`], {
      windowsVerbatimArguments: true,
    });
    await access(exe);
    if (i === 0) {
      await smoke("seed", "upgrade-profile", versions[i]);
    } else {
      await smoke("reopen", "upgrade-profile", versions[i]);
      await smoke("seed", "clean-profile", versions[i]);
      await smoke("reopen", "clean-profile", versions[i]);
    }
  }
} finally {
  await fixture.close();
  await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
}
