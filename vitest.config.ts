import solidPlugin from "vite-plugin-solid";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [solidPlugin()],
  test: {
    environment: "jsdom",
    globals: true,
    exclude: [...configDefaults.exclude, "vendor/**"],
    setupFiles: ["./src/renderer/src/setupTests.ts"],
  },
});
