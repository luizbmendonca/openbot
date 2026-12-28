import solidPlugin from "vite-plugin-solid";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [solidPlugin()],
  test: {
    environment: "jsdom",
    globals: true,
    // `waitFor` of the service fakes waits up to 10 seconds, then says for what: let it say so.
    testTimeout: 15_000,
    setupFiles: ["./src/renderer/src/setupTests.ts"],
  },
});
