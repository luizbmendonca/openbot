import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import solidPlugin from "vite-plugin-solid";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/main/index.ts"),
          // Started as a thread of its own by src/backend/agent-context-pdf.ts.
          "agent-context-pdf-worker": resolve("src/backend/agent-context-pdf-worker.ts"),
        },
      },
    },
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
    // Verified Bastion icon from scripts/prepare-bastion-assets.ts, served next to index.html.
    // The directory is absent when the brand art was not prepared; the UI then falls back.
    publicDir: resolve("build/bastion/renderer"),
    plugins: [solidPlugin(), tailwindcss()],
  },
});
