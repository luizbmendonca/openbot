import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareBastionAssets, prepareBastionAvatarPack } from "./lib/bastion-brand";
import { brandDevElectron } from "./lib/brand-dev-electron";
import { runBastionBrand } from "./lib/run-bastion-brand";

// Local runs (dev, build, e2e, postinstall): downloads and verifies the Bastion art into
// build/bastion/ (falling back to the built-in art when the catalog is unreachable), then on macOS
// brands node_modules/electron/dist/Electron.app with the Bastion name and icon.
// --postinstall: never fails, so `bun install` is not broken by a misconfigured brand source.
// Release builds use the strict `bun run brand:prepare` instead.
const brandDir = fileURLToPath(new URL("../build/bastion/", import.meta.url));

await runBastionBrand({
  neverFail: process.argv.includes("--postinstall"),
  icons: () => prepareBastionAssets({ outputDir: brandDir, optional: true, env: process.env }),
  avatarPack: () =>
    prepareBastionAvatarPack({
      destination: `${brandDir}avatar-pack.generated.json`,
      optional: true,
      env: process.env,
    }),
  brandElectron: async () => {
    const electronPackage = createRequire(import.meta.url).resolve("electron/package.json");
    await brandDevElectron({
      distDir: `${dirname(electronPackage)}/dist`,
      icnsPath: `${brandDir}icon.icns`,
    });
  },
});
