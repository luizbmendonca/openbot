// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CodexOriginBridge, McpCallResult } from "./codex-origin";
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

async function createService(calls: string[]): Promise<ConnectionsService> {
  const bridge = {
    reset: () => undefined,
    listServers: async () => [
      {
        name: "docs",
        title: "Docs",
        tools: [{ name: "read_document", description: "Read a document" }],
        needsSignIn: false,
        toolsError: null,
      },
    ],
    callTool: async (server: string, tool: string): Promise<McpCallResult> => {
      calls.push(`${server}.${tool}`);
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
