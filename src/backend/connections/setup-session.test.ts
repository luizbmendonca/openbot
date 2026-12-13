// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectionSetupSnapshot, McpConnection } from "../../shared/ipc";
import type { AgentClient } from "../agent-client";
import { CodexOriginBridge } from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService } from "./connections-service";
import { ConnectionSetupSession, SETUP_CONFIG_OVERRIDES } from "./setup-session";

const NOTION_PAGE_ID = "0123456789abcdef0123456789abcdef";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-setup-session-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("ConnectionSetupSession proposals", () => {
  it("keeps functional test arguments verbatim through preview, store and test read", async () => {
    const { session, snapshots, calls } = await createSession();
    const args = { pageId: NOTION_PAGE_ID, maxTokens: 200 };

    const result = await session.handleTool(propose({ testTool: "get_page", testArguments: args }));

    expect(result.success).toBe(true);
    const preview = snapshots.at(-1)?.preview;
    expect(preview?.testRead).toEqual({ tool: "get_page", arguments: args });
    const saved = await session.confirm(preview?.proposalId ?? "");
    expect(saved).toMatchObject({ state: "available", testRead: { arguments: args } });
    expect(calls.at(-1)).toEqual({ server: "notion", tool: "get_page", arguments: args });
  });

  it("marks the tools that write in the preview and in the saved connection", async () => {
    const { session, snapshots } = await createSession();

    await session.handleTool(propose({ testTool: "get_page" }));

    const preview = snapshots.at(-1)?.preview;
    expect(preview?.tools).toEqual([
      { name: "get_page", description: "Read a page" },
      { name: "search", description: "Search pages" },
      { name: "update_page", description: "Change a page", writes: true },
      { name: "delete_page", description: "Delete a page", writes: true },
    ]);
    const saved = await session.confirm(preview?.proposalId ?? "");
    expect(saved.tools.filter((tool) => tool.writes).map((tool) => tool.name)).toEqual([
      "update_page",
      "delete_page",
    ]);
  });

  it("rejects credential-named test arguments with an explanation to the model", async () => {
    const { session, snapshots } = await createSession();

    const result = await session.handleTool(
      propose({ testTool: "get_page", testArguments: { api_key: "sk-TEST-0000000000000000" } }),
    );

    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toMatch(/api_key.*credential/);
    expect(JSON.stringify(result)).not.toContain("sk-TEST");
    expect(snapshots.at(-1)?.preview ?? null).toBeNull();
  });

  it("rejects a test tool annotated as writing or destructive and allows unannotated ones", async () => {
    const { session } = await createSession();

    for (const tool of ["update_page", "delete_page"]) {
      const result = await session.handleTool(propose({ testTool: tool }));
      expect(result.success).toBe(false);
      expect(JSON.stringify(result)).toContain("Choose a read-only tool");
    }
    await expect(session.handleTool(propose({ testTool: "search" }))).resolves.toMatchObject({
      success: true,
    });
  });

  it("rejects credential-looking test argument values but keeps hex ids", async () => {
    const { session, snapshots } = await createSession();
    const values = [
      "Bearer TEST-synthetic-value",
      "sk-TEST-0000000000000000",
      "ghp_TEST0123456789abcdefghijkl",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJURVNUIn0.c2lnbmF0dXJl",
    ];
    for (const value of values) {
      const result = await session.handleTool(
        propose({ testTool: "get_page", testArguments: { filter: { query: value } } }),
      );
      expect(result.success).toBe(false);
      expect(JSON.stringify(result)).toMatch(/filter\.query.*credential/);
      expect(JSON.stringify(result)).not.toContain("TEST");
      expect(snapshots.at(-1)?.preview ?? null).toBeNull();
    }
    const ok = await session.handleTool(
      propose({ testTool: "get_page", testArguments: { pageId: NOTION_PAGE_ID } }),
    );
    expect(ok.success).toBe(true);
  });

  it("keeps the preview when saving fails so the user can retry", async () => {
    const snapshots: ConnectionSetupSnapshot[] = [];
    let failures = 1;
    const added: string[] = [];
    const connections = {
      add: async (input: { server: string }) => {
        if (failures-- > 0) throw new Error("Disk is full.");
        added.push(input.server);
        return { id: "conn_synthetic" } as McpConnection;
      },
      test: async (id: string) => ({ id, state: "available" }) as McpConnection,
    } as unknown as ConnectionsService;
    const { session } = await createSession({ connections, snapshots });
    await session.handleTool(propose({ testTool: "get_page" }));
    const proposalId = snapshots.at(-1)?.preview?.proposalId ?? "";
    const emittedBefore = snapshots.length;

    await expect(session.confirm(proposalId)).rejects.toThrow("Disk is full.");
    expect(snapshots.length).toBe(emittedBefore);
    expect(session.snapshot().preview?.proposalId).toBe(proposalId);

    await expect(session.confirm(proposalId)).resolves.toMatchObject({ state: "available" });
    expect(added).toEqual(["notion"]);
    expect(snapshots.at(-1)?.preview).toBeNull();
  });
});

async function createSession(
  overrides: {
    connections?: ConnectionsService;
    snapshots?: ConnectionSetupSnapshot[];
    servers?: unknown[];
    listError?: Error;
    start?: boolean;
  } = {},
) {
  const calls: Array<{ server: string; tool: string; arguments: unknown }> = [];
  const threadStarts: Array<Record<string, unknown>> = [];
  const client = {
    provider: "codex",
    running: true,
    request: async (method: string, params: Record<string, unknown>) => {
      if (method === "thread/start") {
        if (params.developerInstructions) threadStarts.push(params);
        return { thread: { id: params.developerInstructions ? "setup-1" : "bridge-1" } };
      }
      if (method === "mcpServerStatus/list") {
        if (overrides.listError) throw overrides.listError;
        return { data: overrides.servers ?? [notionServer()], nextCursor: null };
      }
      if (method === "mcpServer/tool/call") {
        calls.push({
          server: String(params.server),
          tool: String(params.tool),
          arguments: params.arguments,
        });
        return { content: [{ type: "text", text: "DOC-SYNTH-42" }] };
      }
      throw new Error(`Unexpected ${method}`);
    },
  } as unknown as AgentClient;
  const bridge = new CodexOriginBridge(async () => client, root);
  const store = new ConnectionStore(root);
  const service = new ConnectionsService(store, bridge, () => undefined);
  await service.initialize();
  const snapshots = overrides.snapshots ?? [];
  const session = new ConnectionSetupSession({
    resolveClient: async () => client,
    bridge,
    connections: overrides.connections ?? service,
    cwd: root,
    model: () => "gpt-synthetic",
    onChanged: (snapshot) => snapshots.push(snapshot),
  });
  if (overrides.start !== false) await session.start();
  return { session, snapshots, calls, threadStarts };
}

function propose(args: Record<string, unknown>) {
  return {
    threadId: "setup-1",
    turnId: "turn-1",
    callId: "call-1",
    namespace: "bastion_setup",
    tool: "propose_connection",
    arguments: { server: "notion", ...args },
  };
}

function notionServer() {
  return {
    name: "notion",
    serverInfo: { name: "notion", title: "Notion (synthetic)" },
    authStatus: "oAuth",
    tools: {
      get_page: {
        name: "get_page",
        description: "Read a page",
        annotations: { readOnlyHint: true },
      },
      search: { name: "search", description: "Search pages" },
      update_page: {
        name: "update_page",
        description: "Change a page",
        annotations: { readOnlyHint: false },
      },
      delete_page: {
        name: "delete_page",
        description: "Delete a page",
        annotations: { destructiveHint: true },
      },
    },
  };
}

describe("ConnectionSetupSession start", () => {
  it("disables every listed Codex MCP server on the setup thread", async () => {
    const { threadStarts } = await createSession({
      servers: [notionServer(), { ...notionServer(), name: "linear_v2" }],
    });
    expect(threadStarts[0]?.config).toMatchObject({
      "mcp_servers.notion.enabled": false,
      "mcp_servers.linear_v2.enabled": false,
    });
  });

  it("starts the setup thread without shell, sub-agent, skills, file-edit or image tools", async () => {
    const { threadStarts } = await createSession();
    expect(SETUP_CONFIG_OVERRIDES).toEqual({
      "features.shell_tool": false,
      "features.unified_exec": false,
      "features.multi_agent": false,
      "orchestrator.skills.enabled": false,
    });
    expect(threadStarts[0]?.config).toMatchObject(SETUP_CONFIG_OVERRIDES);
    // No environment: Codex 0.144.1 then offers neither apply_patch nor view_image.
    expect(threadStarts[0]?.environments).toEqual([]);
  });

  it("does not start the setup thread when Codex's MCP servers cannot be listed", async () => {
    const snapshots: ConnectionSetupSnapshot[] = [];
    const { session, threadStarts } = await createSession({
      snapshots,
      start: false,
      listError: new Error("mcp list failed token=TEST-synthetic-secret"),
    });

    await expect(session.start()).rejects.toThrow("Couldn't read Codex's MCP servers");
    expect(threadStarts).toHaveLength(0);
    const snapshot = snapshots.at(-1);
    expect(snapshot?.open).toBe(false);
    expect(snapshot?.error).toMatch(/^Couldn't read Codex's MCP servers: mcp list failed/);
    expect(snapshot?.error).not.toContain("TEST-synthetic-secret");
  });

  it("refuses to start when a server name cannot be turned off by config key", async () => {
    const snapshots: ConnectionSetupSnapshot[] = [];
    const { session, threadStarts } = await createSession({
      snapshots,
      start: false,
      servers: [notionServer(), { ...notionServer(), name: "corp.tools" }],
    });

    await expect(session.start()).rejects.toThrow('"corp.tools"');
    expect(threadStarts).toHaveLength(0);
    expect(snapshots.at(-1)?.open).toBe(false);
    expect(snapshots.at(-1)?.error).toContain("can't turn off");
  });
});

describe("ConnectionSetupSession error notifications", () => {
  it("shows a Codex error masked and ignores errors Codex will retry", async () => {
    const { session, snapshots } = await createSession();

    session.handleNotification({
      method: "error",
      params: { error: { message: "stream lost" }, willRetry: true },
    } as never);
    expect(session.snapshot().error).toBeNull();

    session.handleNotification({
      method: "error",
      params: {
        error: { message: "upstream refused Authorization: Bearer TEST-synthetic-value" },
        willRetry: false,
      },
    } as never);
    expect(snapshots.at(-1)?.error).toContain("upstream refused");
    expect(snapshots.at(-1)?.error).not.toContain("TEST-synthetic-value");
  });
});
