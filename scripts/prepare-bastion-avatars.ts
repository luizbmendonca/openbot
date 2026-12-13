import { fileURLToPath } from "node:url";
import { prepareBastionAvatarPack } from "./lib/bastion-brand";

// Writes the verified avatar pack to build/bastion/avatar-pack.generated.json (gitignored), or
// `null` with --optional when no BASTION_AVATAR_PACK/BASTION_AVATAR_PACK_URL source is set.
await prepareBastionAvatarPack({
  destination: fileURLToPath(
    new URL("../build/bastion/avatar-pack.generated.json", import.meta.url),
  ),
  optional: process.argv.includes("--optional"),
  env: process.env,
});
