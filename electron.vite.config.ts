import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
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

export default defineConfig({
  main: {
    define: { __OPENBOT_BUILD_REVISION__: JSON.stringify(buildRevision()) },
    plugins: [externalizeDepsPlugin()],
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
    publicDir: resolve("build/bastion/renderer"),
    plugins: [solidPlugin(), tailwindcss()],
  },
});
