import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
if (!existsSync(new URL("../vendor/siesta/src/index.ts", import.meta.url))) {
  execFileSync("git", ["submodule", "update", "--init", "--", "vendor/siesta"], {
    cwd: root,
    stdio: "inherit",
  });
}
