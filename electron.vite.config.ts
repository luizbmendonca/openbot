import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import solidPlugin from "vite-plugin-solid";

export default defineConfig({
  main: {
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
    // Verified Bastion icon from scripts/prepare-bastion-assets.ts, served next to index.html.
    // The directory is absent when the brand art was not prepared; the UI then falls back.
    publicDir: resolve("build/bastion/renderer"),
    plugins: [solidPlugin(), tailwindcss()],
  },
});
