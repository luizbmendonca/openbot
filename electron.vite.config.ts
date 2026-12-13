import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import solidPlugin from "vite-plugin-solid";

function buildRevision(): string | null {
  try {
    const git = (args: string[]) =>
      execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const head = git(["rev-parse", "HEAD"]);
    return git([
      "status",
      "--porcelain",
      "--",
      "src",
      "build",
      "package.json",
      "bun.lock",
      "electron.vite.config.ts",
      "electron-builder.yml",
      "scripts/package-platform.ts",
    ])
      ? head + "+working"
      : head;
  } catch {
    return null;
  }
}

export default defineConfig(({ command, mode }) => {
  const distribution = command === "build" && mode !== "pilot";
  const missingEngine = !existsSync(new URL("./vendor/siesta/src/index.ts", import.meta.url));
  return {
    main: {
      define: {
        __OPENBOT_BUILD_REVISION__: JSON.stringify(buildRevision()),
        __OPENBOT_SIESTA_CHECKOUT_MISSING__: !distribution && missingEngine,
      },
      resolve: {
        alias:
          distribution || missingEngine
            ? [
                {
                  find: /^\.\/siesta-strategy$/,
                  replacement: fileURLToPath(
                    new URL("./src/backend/siesta-distribution.ts", import.meta.url),
                  ),
                },
              ]
            : [],
      },
      plugins: [
        externalizeDepsPlugin(),
        {
          name: "verify-siesta-distribution",
          generateBundle() {
            if (
              distribution &&
              Array.from(this.getModuleIds()).some((id) =>
                id.replaceAll("\\", "/").includes("/vendor/siesta/"),
              )
            )
              this.error("The distributed bundle contains the local Siesta engine.");
          },
        },
      ],
    },
    preload: {
      plugins: [externalizeDepsPlugin()],
      build: {
        rollupOptions: {
          output: {
            format: "cjs",
            entryFileNames: "[name].cjs",
          },
        },
      },
    },
    renderer: {
      publicDir: fileURLToPath(new URL("./build/bastion/renderer", import.meta.url)),
      plugins: [solidPlugin(), tailwindcss()],
    },
  };
});
