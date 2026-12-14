import { fileURLToPath } from "node:url";
import { prepareBastionAssets } from "./lib/bastion-brand";

// Writes the verified launcher icons to build/bastion/ (gitignored).
// --optional: skip quietly when nothing is cached and no BASTION_BRAND_DIR/BASTION_BRAND_URL is set.
await prepareBastionAssets({
  outputDir: fileURLToPath(new URL("../build/bastion/", import.meta.url)),
  optional: process.argv.includes("--optional"),
  env: process.env,
});
