// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../shared/ipc";
import { type GroupIpcDependencies, registerGroupHandlers } from "./group-ipc";

function setup() {
  const handlers = new Map<string, (...arguments_: unknown[]) => unknown>();
  const service = {
    list: vi.fn(() => []),
    get: vi.fn(() => ({ id: "g1" })),
    create: vi.fn(async () => ({ id: "g1" })),
    rename: vi.fn(async () => ({ id: "g1" })),
    remove: vi.fn(async () => []),
    invite: vi.fn(async () => ({ review: false })),
    setExcerpt: vi.fn(async () => ({ id: "g1" })),
    setParticipantModel: vi.fn(async () => ({ id: "g1" })),
    removeParticipant: vi.fn(async () => ({ id: "g1" })),
    preview: vi.fn(() => ({ participants: [] })),
  };
  registerGroupHandlers({
    handle: (channel, handler) => handlers.set(channel, handler),
    service: service as unknown as GroupIpcDependencies["service"],
  });
  const call = (channel: string, ...arguments_: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return handler(...arguments_);
  };
  return { service, call };
}

describe("group IPC", () => {
  it("passes ids and selections only, validated", async () => {
    const { service, call } = setup();
    await call(IPC_CHANNELS.groupsCreate, null);
    expect(service.create).toHaveBeenCalledWith(undefined);
    await call(IPC_CHANNELS.groupsInvite, {
      target: { groupId: "g1" },
      kind: "agent-conversation",
      botId: "bia",
      text: "ignored: the renderer never sends excerpt text",
    });
    expect(service.invite).toHaveBeenCalledWith({
      target: { groupId: "g1" },
      kind: "agent-conversation",
      botId: "bia",
    });
    await call(IPC_CHANNELS.groupsSetExcerpt, "g1", "p1", { exchanges: 3, includeQuestion: false });
    expect(service.setExcerpt).toHaveBeenCalledWith("g1", "p1", {
      exchanges: 3,
      includeQuestion: false,
    });
    await call(IPC_CHANNELS.groupsSetParticipantModel, "g1", "p1", null);
    expect(service.setParticipantModel).toHaveBeenCalledWith("g1", "p1", null);
  });

  it("refuses malformed input", () => {
    const { call } = setup();
    expect(() => call(IPC_CHANNELS.groupsGet, "")).toThrow("groupId is required");
    expect(() =>
      call(IPC_CHANNELS.groupsInvite, { target: { groupId: "g1" }, kind: "thread", botId: "x" }),
    ).toThrow("Invalid participant kind");
    expect(() =>
      call(IPC_CHANNELS.groupsSetExcerpt, "g1", "p1", { exchanges: 9, includeQuestion: true }),
    ).toThrow("between 1 and 5");
    expect(() => call(IPC_CHANNELS.groupsSetParticipantModel, "g1", "p1", "not-a-model")).toThrow(
      "Unknown model",
    );
  });
});
