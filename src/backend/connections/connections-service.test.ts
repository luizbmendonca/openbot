// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CodexOriginBridge,
  classifyCallError,
  classifyCallResult,
  type McpCallResult,
} from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService } from "./connections-service";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-connections-service-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("ConnectionsService agent tools", () => {
  it("rejects unknown connections and tools without calling the origin", async () => {
    const calls: string[] = [];
    const service = await createService(calls);
    const saved = await service.save({
      name: "Docs",
      server: "docs",
      tools: [{ name: "read_document", description: "Read a document" }],
      testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
    });
    calls.length = 0;

    const unknownConnection = await service.handleTool(
      toolCall("call_connection_tool", {
        connectionId: "conn_missing",
        tool: "read_document",
      }),
    );
    const unknownTool = await service.handleTool(
      toolCall("call_connection_tool", {
        connectionId: saved.id,
        tool: "delete_document",
      }),
    );

    expect(unknownConnection).toMatchObject({ success: false });
    expect(JSON.stringify(unknownConnection)).toContain("Unknown connection");
    expect(unknownTool).toMatchObject({ success: false });
    expect(JSON.stringify(unknownTool)).toContain("no tool named delete_document");
    expect(calls).toEqual([]);
  });

  it("lists connections for any agent and returns the requested document", async () => {
    const calls: string[] = [];
    const service = await createService(calls);
    const saved = await service.save({
      name: "Docs",
      server: "docs",
      tools: [{ name: "read_document", description: "Read a document" }],
      testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
    });
    expect(saved.state).toBe("available");

    const listed = await service.handleTool(toolCall("list_connections", {}));
    expect(JSON.parse((listed.contentItems[0] as { text: string }).text)).toEqual({
      connections: [
        expect.objectContaining({
          connectionId: saved.id,
          name: "Docs",
          origin: "codex",
          state: "available",
        }),
      ],
    });
    const read = await service.handleTool(
      toolCall("call_connection_tool", {
        connectionId: saved.id,
        tool: "read_document",
        arguments: { id: "DOC-SYNTH-42" },
      }),
    );
    expect(read).toEqual({
      success: true,
      contentItems: [{ type: "inputText", text: "DOC-SYNTH-42 body" }],
    });
  });
});

describe("ConnectionsService test reads", () => {
  it("joins a test already in flight instead of starting a second read", async () => {
    const calls: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = await createService(calls, gate);
    const saved = await service.add({
      name: "Docs",
      server: "docs",
      tools: [{ name: "read_document", description: "Read a document" }],
      testRead: { tool: "read_document", arguments: {} },
    });

    const first = service.test(saved.id);
    const second = service.test(saved.id);
    expect(second).toBe(first);
    release();
    await expect(first).resolves.toMatchObject({ state: "available" });
    expect(calls).toEqual(["docs.read_document"]);
    await expect(service.test(saved.id)).resolves.toMatchObject({ state: "available" });
    expect(calls).toHaveLength(2);
  });
});

describe("connection outcome classification", () => {
  it("does not mistake ordinary words for sign-in problems", () => {
    expect(
      classifyCallResult(
        { content: [{ type: "text", text: "No catalog in this workspace." }], isError: true },
        "docs",
      ),
    ).toMatchObject({ state: "unavailable", failure: "tool-error" });
    expect(
      classifyCallError(new Error("Failed to log in: OAuth token expired"), "docs"),
    ).toMatchObject({ state: "needs-origin-auth", failure: "authorization" });
    expect(classifyCallError(new Error("HTTP 403 Forbidden"), "docs")).toMatchObject({
      state: "needs-origin-auth",
    });
  });
});

async function createService(calls: string[], gate?: Promise<void>): Promise<ConnectionsService> {
  const bridge = {
    reset: () => undefined,
    listServers: async () => [
      {
        name: "docs",
        title: "Docs",
        tools: [{ name: "read_document", description: "Read a document" }],
        unsafeTools: [],
        needsSignIn: false,
        toolsError: null,
      },
    ],
    takeElicitation: () => false,
    callTool: async (server: string, tool: string): Promise<McpCallResult> => {
      calls.push(`${server}.${tool}`);
      await gate;
      return { content: [{ type: "text", text: "DOC-SYNTH-42 body" }] };
    },
  } as unknown as CodexOriginBridge;
  const service = new ConnectionsService(new ConnectionStore(root), bridge, () => undefined);
  await service.initialize();
  return service;
}

function toolCall(tool: string, args: Record<string, unknown>) {
  return {
    threadId: "thread-any",
    turnId: "turn-1",
    callId: "call-1",
    namespace: "bastion_connections",
    tool,
    arguments: args,
  };
}
