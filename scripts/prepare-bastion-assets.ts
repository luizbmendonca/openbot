import { fileURLToPath } from "node:url";
import { prepareBastionAssets } from "./lib/bastion-brand";

// Writes the verified launcher icons to build/bastion/ (gitignored).
// Strict (`bun run brand:prepare`, release builds). --optional: fall back to the built-in mark when
// the default catalog is unreachable; local runs use scripts/prepare-bastion-brand.ts instead.
await prepareBastionAssets({
  outputDir: fileURLToPath(new URL("../build/bastion/", import.meta.url)),
  optional: process.argv.includes("--optional"),
  env: process.env,
});
