// @vitest-environment node

import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../shared/ipc";
import type { ResearchRun } from "../shared/research";
import { isInside, type ResearchIpcDependencies, registerResearchHandlers } from "./research-ipc";

const ROOT = join("/data", "research");
const PAGE = "https://supplier.example/price";

function run(capturePath?: string): ResearchRun {
  return {
    id: "run-1",
    botId: "bot-1",
    question: "q",
    route: "ephemeral",
    executorBotId: "bot-1",
    reason: "r",
    provider: "codex",
    model: "m",
    childThreadId: null,
    childTurnId: null,
    status: "running",
    pages: [{ url: PAGE, state: "available", origin: "request", capturePath }],
    findings: [],
    contradictions: [],
    pending: [],
    deliveredMessageId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function setup(capturePath?: string) {
  const handlers = new Map<string, (...arguments_: unknown[]) => unknown>();
  const service = {
    board: vi.fn(() => ({ runs: [run(capturePath)], revocations: {} })),
    get: vi.fn((id: string) => (id === "run-1" ? run(capturePath) : null)),
    revoke: vi.fn(async () => undefined),
    cancel: vi.fn(async () => run()),
  };
  const conversation = vi.fn(async (runId: string) => ({
    botId: "bot-1",
    threadId: null,
    activeTurnId: null,
    revision: 1,
    messages: [],
    runId,
  }));
  const openPath = vi.fn(async () => "");
  const openExternal = vi.fn(async () => undefined);
  registerResearchHandlers({
    handle: (channel, handler) => handlers.set(channel, handler),
    service: service as unknown as ResearchIpcDependencies["service"],
    conversation,
    researchRoot: ROOT,
    openPath,
    openExternal,
  });
  const call = (channel: string, ...arguments_: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return Promise.resolve().then(() => handler(...arguments_));
  };
  return { handlers, service, conversation, openPath, openExternal, call };
}

describe("research IPC handlers", () => {
  it("registers every research channel", () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(
      [
        IPC_CHANNELS.researchBoard,
        IPC_CHANNELS.researchConversation,
        IPC_CHANNELS.researchRevoke,
        IPC_CHANNELS.researchCancel,
        IPC_CHANNELS.researchOpenCapture,
        IPC_CHANNELS.researchOpenPage,
      ].sort(),
    );
  });

  it("lists the whole board or one agent's", async () => {
    const { call, service } = setup();
    await call(IPC_CHANNELS.researchBoard, null);
    await call(IPC_CHANNELS.researchBoard, "bot-1");
    expect(service.board.mock.calls).toEqual([[undefined], ["bot-1"]]);
    await expect(call(IPC_CHANNELS.researchBoard, 4)).rejects.toThrow("botId");
  });

  it("validates ids and normalizes URLs before reaching the service", async () => {
    const { call, service, conversation } = setup();
    await call(IPC_CHANNELS.researchRevoke, "bot-1", " https://supplier.example/price#top ");
    expect(service.revoke).toHaveBeenCalledWith("bot-1", PAGE);
    await expect(call(IPC_CHANNELS.researchConversation, "run-1")).resolves.toMatchObject({
      runId: "run-1",
    });
    await expect(call(IPC_CHANNELS.researchConversation, "")).rejects.toThrow("runId");
    expect(conversation).toHaveBeenCalledTimes(1);
    expect(service.revoke).toHaveBeenCalledWith("bot-1", PAGE);
    await call(IPC_CHANNELS.researchCancel, "run-1");
    expect(service.cancel).toHaveBeenCalledWith("run-1");

    await expect(call(IPC_CHANNELS.researchRevoke, "bot-1", 7)).rejects.toThrow("URL");
    await expect(
      call(IPC_CHANNELS.researchRevoke, "bot-1", "file:///etc/passwd"),
    ).rejects.toThrow();
    await expect(
      call(IPC_CHANNELS.researchRevoke, "bot-1", "https://user:pw@supplier.example/"),
    ).rejects.toThrow();
    await expect(call(IPC_CHANNELS.researchRevoke, { id: "bot-1" }, PAGE)).rejects.toThrow("botId");
    await expect(call(IPC_CHANNELS.researchCancel, "x".repeat(500))).rejects.toThrow("runId");
    expect(service.revoke).toHaveBeenCalledTimes(1);
  });

  it("opens externally only http(s) pages held by a stored research run", async () => {
    const { call, openExternal } = setup();
    await call(IPC_CHANNELS.researchOpenPage, `${PAGE}#top`);
    expect(openExternal).toHaveBeenCalledWith(PAGE);
    await expect(
      call(IPC_CHANNELS.researchOpenPage, "https://elsewhere.example/phish"),
    ).rejects.toThrow("not part of any research");
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "smb://host/share", ""]) {
      await expect(call(IPC_CHANNELS.researchOpenPage, bad)).rejects.toThrow();
    }
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it("opens a capture only when it is the run's PNG inside userData/research", async () => {
    const inside = join(ROOT, "run-1", "abc.png");
    const ok = setup(inside);
    await ok.call(IPC_CHANNELS.researchOpenCapture, "run-1", PAGE);
    expect(ok.openPath).toHaveBeenCalledWith(inside);

    const outside = setup(join("/data", "other", "abc.png"));
    await expect(outside.call(IPC_CHANNELS.researchOpenCapture, "run-1", PAGE)).rejects.toThrow(
      "outside",
    );
    const traversal = setup(join(ROOT, "..", "secret.png"));
    await expect(traversal.call(IPC_CHANNELS.researchOpenCapture, "run-1", PAGE)).rejects.toThrow();
    const notPng = setup(join(ROOT, "run-1", "abc.sh"));
    await expect(notPng.call(IPC_CHANNELS.researchOpenCapture, "run-1", PAGE)).rejects.toThrow();
    const none = setup();
    await expect(none.call(IPC_CHANNELS.researchOpenCapture, "run-1", PAGE)).rejects.toThrow(
      "no capture",
    );
    await expect(none.call(IPC_CHANNELS.researchOpenCapture, "nope", PAGE)).rejects.toThrow(
      "not found",
    );
    for (const item of [outside, traversal, notPng, none]) {
      expect(item.openPath).not.toHaveBeenCalled();
    }
  });

  it("reports an openPath failure", async () => {
    const failing = setup(join(ROOT, "run-1", "abc.png"));
    failing.openPath.mockResolvedValueOnce("no handler");
    await expect(failing.call(IPC_CHANNELS.researchOpenCapture, "run-1", PAGE)).rejects.toThrow(
      "no handler",
    );
  });
});

describe("isInside", () => {
  it("accepts only strict descendants", () => {
    expect(isInside(ROOT, join(ROOT, "a", "b.png"))).toBe(true);
    expect(isInside(ROOT, ROOT)).toBe(false);
    expect(isInside(ROOT, join(ROOT, "..", "x.png"))).toBe(false);
    expect(isInside(ROOT, `${ROOT}-other/x.png`)).toBe(false);
    expect(isInside(ROOT, "relative/x.png")).toBe(false);
  });
});
