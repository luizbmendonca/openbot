// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../shared/ipc";
import {
  type AgentContextIpcDependencies,
  registerAgentContextHandlers,
} from "./agent-context-ipc";

function setup() {
  const handlers = new Map<string, (...arguments_: unknown[]) => unknown>();
  const service = {
    get: vi.fn(async () => ({ ownerId: "lia" })),
    addNote: vi.fn(async () => undefined),
    updateNote: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  };
  registerAgentContextHandlers({
    handle: (channel, handler) => handlers.set(channel, handler),
    service: service as unknown as AgentContextIpcDependencies["service"],
  });
  const call = (channel: string, ...arguments_: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return handler(...arguments_);
  };
  return { service, call };
}

describe("agent context IPC", () => {
  it("passes ids and a note's fields only", async () => {
    const { service, call } = setup();
    await call(IPC_CHANNELS.agentContextGet, "lia");
    expect(service.get).toHaveBeenCalledWith("lia");
    await call(IPC_CHANNELS.agentContextAddNote, "lia", { title: "", text: "x", id: "dropped" });
    expect(service.addNote).toHaveBeenCalledWith("lia", { title: "", text: "x" });
    await call(IPC_CHANNELS.agentContextUpdateNote, "lia", "ctx-1", { title: "t", text: "x" });
    expect(service.updateNote).toHaveBeenCalledWith("lia", "ctx-1", { title: "t", text: "x" });
    await call(IPC_CHANNELS.agentContextRemove, "lia", "ctx-1");
    expect(service.remove).toHaveBeenCalledWith("lia", "ctx-1");
  });

  it("refuses malformed arguments before the service sees them", () => {
    const { service, call } = setup();
    for (const id of [undefined, 1, " ", "x".repeat(201)]) {
      expect(() => call(IPC_CHANNELS.agentContextGet, id)).toThrow("conversationId is required.");
      expect(() => call(IPC_CHANNELS.agentContextRemove, "lia", id)).toThrow("itemId is required.");
    }
    for (const note of [null, [], "text", { title: "t" }, { title: 1, text: "x" }]) {
      expect(() => call(IPC_CHANNELS.agentContextAddNote, "lia", note)).toThrow("Invalid note.");
    }
    expect(service.get).not.toHaveBeenCalled();
    expect(service.addNote).not.toHaveBeenCalled();
    expect(service.remove).not.toHaveBeenCalled();
  });
});
