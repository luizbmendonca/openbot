import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_ENDPOINTS } from "../shared/providers";
import { probeProvider, runProviderChat } from "./provider-chat";

const sdk = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  getAuthStatus: vi.fn(),
  listModels: vi.fn(),
  createSession: vi.fn(),
  sendAndWait: vi.fn(),
  on: vi.fn(),
  abort: vi.fn(),
  disconnect: vi.fn(),
  options: vi.fn(),
}));
vi.mock("@github/copilot-sdk", () => ({
  CopilotClient: class {
    constructor(options: unknown) {
      sdk.options(options);
    }
    start = sdk.start;
    stop = sdk.stop;
    getAuthStatus = sdk.getAuthStatus;
    listModels = sdk.listModels;
    createSession = sdk.createSession;
  },
  RuntimeConnection: { forStdio: vi.fn() },
}));
const c = {
  provider: "copilot" as const,
  endpoint: DEFAULT_ENDPOINTS.copilot,
  model: "synthetic-model",
  allowFileTool: false,
  apiKey: "synthetic",
};
beforeEach(() => {
  vi.resetAllMocks();
  sdk.getAuthStatus.mockResolvedValue({ isAuthenticated: true });
  sdk.listModels.mockResolvedValue([{ id: c.model }]);
  sdk.on.mockReturnValue(() => undefined);
  sdk.createSession.mockResolvedValue({
    on: sdk.on,
    sendAndWait: sdk.sendAndWait,
    abort: sdk.abort,
    disconnect: sdk.disconnect,
  });
  sdk.abort.mockResolvedValue(undefined);
});
it("I01 Copilot uses the SDK with explicit credentials, a temporary context and no model tools", async () => {
  expect(await probeProvider(c)).toBe(false);
  sdk.sendAndWait.mockResolvedValue({ data: { content: "IPÊ-27" } });
  const result = await runProviderChat(c, "IPÊ-27", new AbortController().signal, 60);
  expect(result).toEqual({ text: "IPÊ-27", inputTokens: null, outputTokens: null });
  expect(sdk.options).toHaveBeenCalledWith(
    expect.objectContaining({ gitHubToken: "synthetic", useLoggedInUser: false, mode: "empty" }),
  );
  const opts = sdk.createSession.mock.calls[0][0];
  expect(opts).toMatchObject({
    availableTools: [],
    excludedTools: ["*"],
    enableConfigDiscovery: false,
    enableSkills: false,
  });
  expect(opts.onPermissionRequest({})).toMatchObject({ kind: "reject" });
  expect(sdk.disconnect).toHaveBeenCalledOnce();
});
it("I01 Copilot distinguishes credentials, entitlement and quota and sanitizes upstream diagnostics", async () => {
  sdk.getAuthStatus.mockResolvedValueOnce({ isAuthenticated: false });
  await expect(probeProvider(c)).rejects.toThrow("credential rejected");
  for (const [status, kind] of [
    [403, "entitlement"],
    [429, "quota"],
  ] as const) {
    sdk.sendAndWait.mockRejectedValueOnce(new Error(`${status} private diagnostic string`));
    await expect(runProviderChat(c, "test", new AbortController().signal, 60)).rejects.toThrow(
      kind,
    );
  }
  expect(sdk.stop).toHaveBeenCalledTimes(3);
});
it("I01 Copilot aborts the active SDK session and allows a new invocation", async () => {
  const controller = new AbortController();
  sdk.sendAndWait.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        sdk.abort.mockImplementationOnce(async () => {
          resolve(undefined);
        });
        controller.abort();
      }),
  );
  await expect(runProviderChat(c, "test", controller.signal, 60)).rejects.toThrow();
  expect(sdk.abort).toHaveBeenCalledOnce();
  sdk.sendAndWait.mockResolvedValueOnce({ data: { content: "next" } });
  expect((await runProviderChat(c, "retry", new AbortController().signal, 60)).text).toBe("next");
});

it("I01 sums SDK usage events and preserves a missing measurement per field", async () => {
  for (const [second, expected] of [
    [
      { inputTokens: 0, outputTokens: 3 },
      { inputTokens: 7, outputTokens: 5 },
    ],
    [{ outputTokens: 0 }, { inputTokens: null, outputTokens: 2 }],
  ] as const) {
    sdk.sendAndWait.mockImplementationOnce(async () => {
      const [kind, record] = sdk.on.mock.lastCall!;
      expect(kind).toBe("assistant.usage");
      record({ data: { inputTokens: 7, outputTokens: 2 } });
      record({ data: second });
      return { data: { content: "OK" } };
    });
    expect(await runProviderChat(c, "test", new AbortController().signal, 60)).toEqual({
      text: "OK",
      ...expected,
    });
  }
});
