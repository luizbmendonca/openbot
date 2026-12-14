import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const engine = new URL("vendor/siesta/src/index.ts", root);
if (!existsSync(engine) && existsSync(new URL(".git", root))) {
  spawnSync("git", ["submodule", "update", "--init", "--", "vendor/siesta"], {
    cwd: fileURLToPath(root),
    stdio: "inherit",
  });
}
if (!existsSync(engine)) {
  console.warn(
    "The optional Siesta checkout is missing. Native and OpenBot remain available. To run the full pilot, initialize vendor/siesta in a Git checkout.",
  );
}
