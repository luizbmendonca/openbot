// The memory test port: runs a scripted conversation through the real AgentService, with no
// screen, on a temporary profile, and writes a trace of every call.
//
//   bun run memory:port -- --script <jsonl> --arm busca --provider codex --model <id> --trace <jsonl>
//
// See scripts/memory-port/README.md. This file only builds scripts/memory-port/main.ts and runs it
// on the Node inside the development Electron: the same Node and SQLite as the app. bun itself
// cannot load node:sqlite.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const electronFolder = join(repository, "node_modules", "electron");
const electronPath = join(electronFolder, "path.txt");
const electron = existsSync(electronPath)
  ? join(electronFolder, "dist", readFileSync(electronPath, "utf8").trim())
  : null;
if (!electron || !existsSync(electron)) {
  console.error("Electron is not installed here. Run `bun install` in the repository first.");
  process.exit(1);
}

// Built beside its final name, then moved over it: runs that start together never read half a file.
const folder = join(repository, "out", "memory-port");
const bundle = join(folder, "main.mjs");
const building = join(folder, `main-${process.pid}.mjs`);
const built = spawnSync(
  process.execPath,
  [
    "build",
    join(repository, "scripts", "memory-port", "main.ts"),
    "--target=node",
    "--format=esm",
    `--outfile=${building}`,
  ],
  { cwd: repository, encoding: "utf8" },
);
if (built.status !== 0) {
  console.error(built.stderr || built.stdout || "The test port could not be built.");
  rmSync(building, { force: true });
  process.exit(1);
}
renameSync(building, bundle);

const port = spawn(electron, ["--no-warnings", bundle, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    BASTION_MEMORY_PORT_REPOSITORY: repository,
  },
});
// The terminal tells the port itself of Ctrl-C; this only waits for it to clean up.
process.on("SIGINT", () => {});
process.on("SIGTERM", () => port.kill("SIGTERM"));
port.once("error", (error) => {
  console.error(`The test port could not start: ${error.message}`);
  process.exit(1);
});
port.once("exit", (code) => process.exit(code ?? 1));
