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
    reviewOrigin: vi.fn(async () => ({ status: "nothing-new" })),
    acceptOrigin: vi.fn(async () => ({ status: "accepted" })),
    setParticipantModel: vi.fn(async () => ({ id: "g1" })),
    removeParticipant: vi.fn(async () => ({ id: "g1" })),
    preview: vi.fn(() => ({ participants: [] })),
    status: vi.fn(() => ({ notice: null })),
    start: vi.fn(async () => ({ id: "g1" })),
    say: vi.fn(async () => ({ id: "g1" })),
    pause: vi.fn(async () => ({ id: "g1" })),
    resume: vi.fn(async () => ({ id: "g1" })),
    skip: vi.fn(async () => ({ id: "g1" })),
    retry: vi.fn(async () => ({ id: "g1" })),
    decideAction: vi.fn(async () => ({ id: "g1" })),
    checkActions: vi.fn(() => ({})),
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
      origin: { kind: "conversation", id: "bia" },
      text: "ignored: the renderer never sends excerpt text",
    });
    expect(service.invite).toHaveBeenCalledWith({
      target: { groupId: "g1" },
      origin: { kind: "conversation", id: "bia" },
    });
    await call(IPC_CHANNELS.groupsSetExcerpt, "g1", "p1", { exchanges: 3, includeQuestion: false });
    expect(service.setExcerpt).toHaveBeenCalledWith("g1", "p1", {
      exchanges: 3,
      includeQuestion: false,
    });
    await call(IPC_CHANNELS.groupsSetParticipantModel, "g1", "p1", null);
    expect(service.setParticipantModel).toHaveBeenCalledWith("g1", "p1", null);
  });

  it("reviews and accepts an origin by ids and the reviewed fingerprint only", async () => {
    const { service, call } = setup();
    await call(IPC_CHANNELS.groupsReviewOrigin, "g1", "p1", { text: "dropped" });
    expect(service.reviewOrigin).toHaveBeenCalledWith("g1", "p1");
    await call(IPC_CHANNELS.groupsAcceptOrigin, "g1", "p1", "t2", { text: "dropped" });
    expect(service.acceptOrigin).toHaveBeenCalledWith("g1", "p1", "t2");
    for (const fingerprint of [undefined, null, "", {}, "x".repeat(300)]) {
      expect(() => call(IPC_CHANNELS.groupsAcceptOrigin, "g1", "p1", fingerprint)).toThrow(
        "fingerprint",
      );
    }
    expect(() => call(IPC_CHANNELS.groupsReviewOrigin, "g1", 7)).toThrow("participationId");
  });

  it("passes round controls with ids and the person's text only", async () => {
    const { service, call } = setup();
    await call(IPC_CHANNELS.groupsStart, { groupId: "g1", startKey: "k1", extra: "dropped" });
    expect(service.start).toHaveBeenCalledWith({ groupId: "g1", startKey: "k1" });
    await call(IPC_CHANNELS.groupsSay, { groupId: "g1", text: "@[Caio](p2) ok?", clientId: "c1" });
    expect(service.say).toHaveBeenCalledWith({
      groupId: "g1",
      text: "@[Caio](p2) ok?",
      clientId: "c1",
    });
    await call(IPC_CHANNELS.groupsPause, "g1");
    await call(IPC_CHANNELS.groupsResume, "g1");
    await call(IPC_CHANNELS.groupsSkip, "g1");
    await call(IPC_CHANNELS.groupsRetry, "g1", "call-1");
    expect(service.retry).toHaveBeenCalledWith("g1", "call-1");
    expect(call(IPC_CHANNELS.groupsStatus)).toEqual({ notice: null });
    expect(() =>
      call(IPC_CHANNELS.groupsSay, { groupId: "g1", text: "  ", clientId: "c" }),
    ).toThrow("Write a message");
    expect(() => call(IPC_CHANNELS.groupsStart, { groupId: "g1" })).toThrow("startKey");
  });

  it("decides an action only with the person's confirm or refuse, by ids", async () => {
    const { service, call } = setup();
    await call(IPC_CHANNELS.groupsDecideAction, {
      groupId: "g1",
      actionId: "a1",
      decision: "confirm",
      text: "dropped",
    });
    expect(service.decideAction).toHaveBeenCalledWith({
      groupId: "g1",
      actionId: "a1",
      decision: "confirm",
    });
    expect(() =>
      call(IPC_CHANNELS.groupsDecideAction, { groupId: "g1", actionId: "a1", decision: "yes" }),
    ).toThrow("Invalid decision");
    expect(call(IPC_CHANNELS.groupsCheckActions, "g1")).toEqual({});
  });

  it("refuses malformed input", () => {
    const { call } = setup();
    expect(() => call(IPC_CHANNELS.groupsGet, "")).toThrow("groupId is required");
    expect(() =>
      call(IPC_CHANNELS.groupsInvite, {
        target: { groupId: "g1" },
        origin: { kind: "thread", id: "x" },
      }),
    ).toThrow("Invalid participant kind");
    expect(() =>
      call(IPC_CHANNELS.groupsInvite, { target: { groupId: "g1" }, origin: { kind: "agent" } }),
    ).toThrow("origin.id is required");
    expect(() =>
      call(IPC_CHANNELS.groupsInvite, { target: { groupId: "g1" }, kind: "agent", botId: "x" }),
    ).toThrow("Invalid participant origin");
    expect(() =>
      call(IPC_CHANNELS.groupsSetExcerpt, "g1", "p1", { exchanges: 9, includeQuestion: true }),
    ).toThrow("between 1 and 5");
    expect(() => call(IPC_CHANNELS.groupsSetParticipantModel, "g1", "p1", "not-a-model")).toThrow(
      "Unknown model",
    );
  });
});
