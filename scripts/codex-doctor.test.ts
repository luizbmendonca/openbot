// @vitest-environment node

import { expect, it, vi } from "vitest";

vi.mock("../src/backend/cli", () => ({
  resolveCodexCli: async () => ({ executable: "fixture-codex", version: "test" }),
}));

vi.mock("../src/backend/app-server-client", () => ({
  CodexAppServerClient: class {
    start() {}
    stop() {}
    notify() {}
    async request(method: string) {
      if (method === "initialize") return {};
      if (method === "account/read") return { account: { type: "chatgpt" } };
      throw Error(`Codex request timed out: ${method}`);
    }
  },
}));

it("reports the authenticated connection when the optional plugin catalog times out", async () => {
  const previous = process.exitCode;
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const failure = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await import("./codex-doctor");
    expect(failure).not.toHaveBeenCalled();
    expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({
      ok: true,
      appServer: "ready",
      auth: { type: "chatgpt" },
      computerUse: "unknown",
    });
  } finally {
    process.exitCode = previous;
    vi.restoreAllMocks();
  }
});
