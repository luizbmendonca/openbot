// Run on the ephemeral Windows runner. The installers use the normal per-user registry keys.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { observeDesktopPilotModel, openDesktopModelFixture } from "./desktop-model-fixture.mjs";

assert(
  process.platform === "win32" && process.env.RUNNER_ENVIRONMENT === "github-hosted",
  "Use a clean GitHub-hosted Windows runner to exercise the installer's real per-user registration.",
);
const installers = process.argv.slice(2).map((file) => resolve(file));
assert.equal(installers.length, 2, "Supply previous and new NSIS installers.");
const builds = installers.map((file) => {
  const match = /^(OpenBot-Operador|Bastion)-(\d+\.\d+\.\d+)-x64\.exe$/.exec(basename(file));
  assert(match, `Unexpected installer name: ${basename(file)}`);
  return { app: match[1] === "Bastion" ? "Bastion" : "OpenBot Operador", version: match[2] };
});
assert.notEqual(builds[0].version, builds[1].version);
for (const file of installers) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  console.log("NSIS", basename(file), "SHA-256", hash.digest("hex"));
}
const work = await mkdtemp(join(tmpdir(), "openbot-e01-"));
const installed = join(work, "Installed OpenBot");
const realModel = process.env.OPENBOT_PILOT_OLLAMA_MODEL;
const fixture = realModel
  ? await observeDesktopPilotModel(process.env.OPENBOT_PILOT_OLLAMA_ENDPOINT)
  : await openDesktopModelFixture();
const transport = realModel ? `real Ollama / ${realModel}` : "deterministic fixture";
async function run(program, args, options = {}) {
  const child = spawn(program, args, {
    stdio: "inherit",
    ...options,
  });
  const [code, signal] = await once(child, "exit");
  assert.equal(code, 0, `${basename(program)} ${args[0]} exited with ${code ?? signal}`);
}
const failures = [];
async function smoke(phase, profile, { app, version }) {
  console.log(`Testing ${transport} ${phase} on ${version} (${profile}).`);
  try {
    await run(
      process.execPath,
      [
        "scripts/pilot/installed-desktop.mjs",
        phase,
        join(installed, app + ".exe"),
        join(work, profile),
        version,
      ],
      {
        env: {
          ...process.env,
          ...fixture?.env,
          OPENBOT_PILOT_MANUAL_WINDOWS_UPDATE: version === builds[1].version ? "1" : "0",
        },
      },
    );
    return true;
  } catch (error) {
    failures.push(`${transport} ${phase} ${version} ${profile}: ${error.message}`);
    return false;
  }
}
try {
  let seeded = false;
  for (const [i, installer] of installers.entries()) {
    // NSIS requires /D= as the unquoted final argument even when the path contains spaces.
    await run(installer, ["/S", "/currentuser", `/D=${installed}`], {
      windowsVerbatimArguments: true,
    });
    const build = builds[i];
    await access(join(installed, build.app + ".exe"));
    if (i === 0) {
      seeded = await smoke("seed", "upgrade-profile", build);
    } else {
      if (seeded) await smoke("reopen", "upgrade-profile", build);
      if (await smoke("seed", "clean-profile", build))
        await smoke("reopen", "clean-profile", build);
    }
  }
  assert.equal(failures.length, 0, failures.join("\n"));
} finally {
  await fixture?.close();
  await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
}
