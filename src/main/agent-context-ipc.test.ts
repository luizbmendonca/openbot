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
    addFiles: vi.fn(async () => ({ added: [], refused: [] })),
    describeFile: vi.fn(async () => undefined),
    acceptSuggestion: vi.fn(async () => undefined),
    dismissSuggestion: vi.fn(async () => undefined),
    filePath: vi.fn(async () => "/user-data/agent-context/lia/ctx-1/a.pdf"),
  };
  const chooseFiles = vi.fn(async () => ["/home/a.pdf", "/home/b.txt"]);
  const openPath = vi.fn(async () => "");
  registerAgentContextHandlers({
    handle: (channel, handler) => handlers.set(channel, handler),
    service: service as unknown as AgentContextIpcDependencies["service"],
    chooseFiles,
    openPath,
  });
  const call = (channel: string, ...arguments_: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return handler(...arguments_);
  };
  return { service, call, chooseFiles, openPath };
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

  it("takes the person's answer to a suggestion", async () => {
    const { service, call } = setup();
    const note = { title: "", text: "x" };
    await call(IPC_CHANNELS.agentContextAcceptSuggestion, "ctx-1", { ...note, ownerId: "rui" });
    expect(service.acceptSuggestion).toHaveBeenCalledWith("ctx-1", note);
    await call(IPC_CHANNELS.agentContextDismissSuggestion, "ctx-2");
    expect(service.dismissSuggestion).toHaveBeenCalledWith("ctx-2");
    expect(() => call(IPC_CHANNELS.agentContextAcceptSuggestion, "ctx-1")).toThrow("Invalid note");
    expect(() => call(IPC_CHANNELS.agentContextDismissSuggestion, {})).toThrow("suggestionId");
  });

  it("adds picked and dropped files by path, and opens Bastion's copy only", async () => {
    const { service, call, chooseFiles, openPath } = setup();
    await call(IPC_CHANNELS.agentContextChooseFiles, "lia");
    expect(service.addFiles).toHaveBeenLastCalledWith("lia", [
      { name: "a.pdf", path: "/home/a.pdf" },
      { name: "b.txt", path: "/home/b.txt" },
    ]);
    chooseFiles.mockClear();
    await expect(call(IPC_CHANNELS.agentContextChooseFiles, "")).rejects.toThrow("ownerId");
    expect(chooseFiles).not.toHaveBeenCalled();

    await call(IPC_CHANNELS.agentContextAddFiles, "lia", [{ name: "c", path: "", extra: 1 }]);
    expect(service.addFiles).toHaveBeenLastCalledWith("lia", [{ name: "c", path: "" }]);
    for (const files of [undefined, ["/a"], [{ name: "a" }], [null], Array(201).fill({})]) {
      expect(() => call(IPC_CHANNELS.agentContextAddFiles, "lia", files)).toThrow(/files/);
    }

    await call(IPC_CHANNELS.agentContextDescribeFile, "lia", "ctx-1", "Política");
    expect(service.describeFile).toHaveBeenCalledWith("lia", "ctx-1", "Política");
    expect(() => call(IPC_CHANNELS.agentContextDescribeFile, "lia", "ctx-1", 1)).toThrow("Invalid");

    await call(IPC_CHANNELS.agentContextOpenFile, "lia", "ctx-1");
    expect(openPath).toHaveBeenCalledWith("/user-data/agent-context/lia/ctx-1/a.pdf");
    openPath.mockResolvedValueOnce("No app opens it.");
    await expect(call(IPC_CHANNELS.agentContextOpenFile, "lia", "ctx-1")).rejects.toThrow(
      "No app opens it.",
    );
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
