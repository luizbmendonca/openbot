// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionSetupSnapshot, McpConnection } from "../../shared/ipc";
import type { AgentClient } from "../agent-client";
import { CodexOriginBridge } from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService } from "./connections-service";
import { ConnectionSetupSession, itemRisk, SETUP_CONFIG_OVERRIDES } from "./setup-session";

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
    expect(preview?.items[0]?.testRead).toEqual({ tool: "get_page", arguments: args });
    const saved = await confirmTested(session, preview?.proposalId ?? "");
    expect(saved).toMatchObject({ state: "available", testRead: { arguments: args } });
    expect(calls.at(-1)).toEqual({ server: "notion", tool: "get_page", arguments: args });
  });

  it("marks the tools that write in the preview and in the saved connection", async () => {
    const { session, snapshots } = await createSession();

    await session.handleTool(propose({ testTool: "get_page" }));

    const preview = snapshots.at(-1)?.preview;
    expect(preview?.items[0]?.tools).toEqual([
      { name: "get_page", description: "Read a page" },
      { name: "search", description: "Search pages" },
      { name: "update_page", description: "Change a page", writes: true },
      { name: "delete_page", description: "Delete a page", writes: true },
    ]);
    const saved = await confirmTested(session, preview?.proposalId ?? "");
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

    await expect(confirmTested(session, proposalId)).resolves.toMatchObject({
      state: "available",
    });
    expect(added).toEqual(["notion"]);
    expect(snapshots.at(-1)?.preview).toBeNull();
  });
});

async function createSession(
  overrides: {
    connections?: ConnectionsService;
    snapshots?: ConnectionSetupSnapshot[];
    servers?: unknown[];
    /** Server names config/read reports; "error" makes config/read fail. */
    declared?: string[] | "error";
    /** Server entries the thread-scoped list reports for the setup thread. */
    threadServers?: unknown[];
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
      if (method === "config/read") {
        if (overrides.declared === "error") throw new Error("unknown method config/read");
        const names = overrides.declared ?? ["notion"];
        return {
          config: {
            mcp_servers: Object.fromEntries(
              names.map((name) => [name, { command: "synthetic", env: { TOKEN: "TEST" } }]),
            ),
          },
        };
      }
      if (method === "mcpServerStatus/list") {
        if (params.threadId) return { data: overrides.threadServers ?? [], nextCursor: null };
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

/** Confirms a single-item preview and waits for its test read. */
async function confirmTested(
  session: ConnectionSetupSession,
  proposalId: string,
): Promise<McpConnection> {
  const [saved] = await session.confirm(proposalId);
  const tested = (await session.testsSettled()).find((item) => item.id === saved?.id);
  if (!tested) throw new Error("The test read did not settle.");
  return tested;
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

function setupCall(tool: string, args: Record<string, unknown>) {
  return { ...propose({}), tool, arguments: args };
}

function resultText(result: { contentItems: Array<{ type: string; text?: string }> }): string {
  return result.contentItems[0]?.text ?? "";
}

function driveServer() {
  return {
    name: "drive",
    authStatus: "oAuth",
    tools: {
      get_file: {
        name: "get_file",
        description: "Read a file",
        inputSchema: {
          type: "object",
          properties: { fileId: { type: "string" }, api_key: { type: "string" } },
          required: ["fileId"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
      },
    },
  };
}

/** A synthetic Codex Apps server: tools of several apps, told apart by connector `_meta`. */
function appsServer() {
  const tool = (name: string, connector: string, label: string, writes = false) => ({
    name,
    description: `${label} ${name}`,
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, q: { type: "string" } },
    },
    annotations: { readOnlyHint: !writes },
    _meta: { connector_id: connector, connector_name: label, connector_display_name: label },
  });
  return {
    name: "codex_apps",
    authStatus: "unsupported",
    tools: {
      google_drive_search: tool("google_drive_search", "connector_drive", "Google Drive"),
      google_drive_fetch: tool("google_drive_fetch", "connector_drive", "Google Drive"),
      gmail_search: tool("gmail_search", "connector_gmail", "Gmail"),
      synthetic_pay_send: tool("synthetic_pay_send", "connector_pix", "Synthetic Pay", true),
    },
  };
}

function calendarServer() {
  return { name: "calendar", authStatus: "notLoggedIn", tools: {} };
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

describe("ConnectionSetupSession batch proposals", () => {
  const batchServers = () => [appsServer(), notionServer(), calendarServer()];
  const batchItems = [
    {
      server: "codex_apps",
      app: "Google Drive",
      testTool: "google_drive_search",
      testArguments: { query: "synthetic" },
    },
    { server: "codex_apps", app: "connector_gmail", testTool: "gmail_search" },
    // Synthetic Pay only offers a writing tool, so no test read can be chosen.
    { server: "codex_apps", app: "Synthetic Pay" },
    { server: "notion", testTool: "get_page" },
    { server: "calendar", name: "Calendar" },
    { server: "wiki", testTool: "read_page" },
    { server: "codex_apps", testTool: "gmail_search" },
  ];

  it("previews every valid item, reports invalid ones by name and saves each with its own state", async () => {
    const { session, snapshots, calls } = await createSession({
      servers: batchServers(),
      declared: [],
    });

    const result = await session.handleTool(
      setupCall("propose_connections", { items: batchItems }),
    );

    expect(result.success).toBe(true);
    const text = resultText(result);
    expect(text).toContain("Preview shown with 5 connections");
    expect(text).toContain("Need sign-in at Codex: Calendar.");
    expect(text).toContain("No test read, so they will be saved as unavailable: Synthetic Pay.");
    expect(text).toMatch(/- wiki: Codex has no MCP server named "wiki"/);
    expect(text).toMatch(/- codex_apps: codex_apps bundles apps/);
    const preview = snapshots.at(-1)?.preview;
    expect(preview?.items.map((item) => [item.name, item.app?.id ?? null])).toEqual([
      ["Google Drive", "connector_drive"],
      ["Gmail", "connector_gmail"],
      ["Synthetic Pay", "connector_pix"],
      ["Notion (synthetic)", null],
      ["Calendar", null],
    ]);
    expect(preview?.items[2]).toMatchObject({ testRead: null, needsSignIn: false });
    expect(preview?.items[2]?.tools).toEqual([
      expect.objectContaining({ name: "synthetic_pay_send", writes: true }),
    ]);
    expect(preview?.items[4]).toMatchObject({ testRead: null, needsSignIn: true });
    expect(preview?.rejected.map((item) => item.name)).toEqual(["wiki", "codex_apps"]);
    expect(snapshots.at(-1)?.error).toBeNull();

    const saved = await session.confirm(preview?.proposalId ?? "");
    expect(saved).toHaveLength(5);
    expect(new Set(saved.map((connection) => connection.id)).size).toBe(5);
    expect(saved.every((connection) => connection.state === "testing")).toBe(true);
    expect(snapshots.at(-1)?.preview).toBeNull();

    const tested = await session.testsSettled();
    expect(tested.map((connection) => [connection.name, connection.state])).toEqual([
      ["Google Drive", "available"],
      ["Gmail", "available"],
      ["Synthetic Pay", "unavailable"],
      ["Notion (synthetic)", "available"],
      ["Calendar", "needs-origin-auth"],
    ]);
    expect(tested[2]).toMatchObject({ failure: "no-test-read" });
    expect(calls.map((call) => call.tool).sort()).toEqual([
      "get_page",
      "gmail_search",
      "google_drive_search",
    ]);
    // A connection without a test read survives a reload.
    const reloaded = new ConnectionStore(root);
    await reloaded.initialize();
    expect(reloaded.list().find((item) => item.name === "Synthetic Pay")?.testRead).toBeNull();
  });

  it("saves only the items the user kept checked", async () => {
    const { session, snapshots } = await createSession({ servers: batchServers(), declared: [] });
    await session.handleTool(setupCall("propose_connections", { items: batchItems }));
    const preview = snapshots.at(-1)?.preview;
    const kept = [preview?.items[0]?.itemId ?? "", preview?.items[3]?.itemId ?? ""];

    const saved = await session.confirm(preview?.proposalId ?? "", kept);

    expect(saved.map((connection) => connection.name)).toEqual([
      "Google Drive",
      "Notion (synthetic)",
    ]);
    await session.testsSettled();
    await expect(session.confirm(preview?.proposalId ?? "", kept)).rejects.toThrow(
      "no longer current",
    );
  });

  it("refuses an empty selection or unknown item ids", async () => {
    const { session, snapshots } = await createSession({ servers: batchServers(), declared: [] });
    await session.handleTool(setupCall("propose_connections", { items: batchItems }));
    const proposalId = snapshots.at(-1)?.preview?.proposalId ?? "";

    await expect(session.confirm(proposalId, [])).rejects.toThrow("Select at least one");
    await expect(session.confirm(proposalId, ["item_unknown"])).rejects.toThrow(
      "no longer current",
    );
    expect(session.snapshot().preview?.proposalId).toBe(proposalId);
  });

  it("fails and creates no preview when no item is valid", async () => {
    const { session, snapshots } = await createSession({ servers: batchServers(), declared: [] });

    const result = await session.handleTool(
      setupCall("propose_connections", {
        items: [
          { server: "wiki", testTool: "read_page" },
          { server: "notion", testTool: "update_page" },
          { server: "notion", testTool: "get_page", testArguments: { token: "TEST-synthetic" } },
        ],
      }),
    );

    expect(result.success).toBe(false);
    expect(resultText(result)).toMatch(/- wiki:.*\n- notion: update_page.*\n- notion: The test/s);
    expect(snapshots.at(-1)?.preview ?? null).toBeNull();
    expect(snapshots.at(-1)?.error).toMatch(/^No preview was created:/);
  });

  it("keeps its own wording readable in rejection reasons and masks only quoted values", async () => {
    const { session, snapshots } = await createSession({ servers: batchServers(), declared: [] });
    const secretTool = "token=sk-TEST-0000000000000000";

    await session.handleTool(
      setupCall("propose_connections", {
        items: [
          { server: "notion", testTool: "get_page" },
          { server: "notion", testTool: "get_page", testArguments: { token: "TEST-synthetic" } },
          { server: "notion", testTool: secretTool },
        ],
      }),
    );
    const rejected = snapshots.at(-1)?.preview?.rejected ?? [];
    expect(rejected[0]?.reason).toContain(
      "Bastion never stores credentials: Codex keeps the sign-in.",
    );
    expect(rejected[1]?.reason).toMatch(/^notion has no tool named "token=•+"/);
    expect(JSON.stringify(rejected)).not.toContain("sk-TEST");

    const single = await session.handleTool(
      propose({ testTool: "get_page", testArguments: { token: "TEST-synthetic" } }),
    );
    expect(resultText(single)).toContain("Bastion never stores credentials: Codex keeps");
    expect(snapshots.at(-1)?.error).toContain("Bastion never stores credentials: Codex keeps");
    const unknown = await session.handleTool(propose({ testTool: secretTool }));
    expect(snapshots.at(-1)?.error).toContain('no tool named "token=');
    expect(JSON.stringify(unknown)).not.toContain("sk-TEST");
    expect(snapshots.at(-1)?.error).not.toContain("sk-TEST");
  });

  it("refuses a second confirm of a preview that is being saved", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const added: string[] = [];
    const connections = {
      add: async (input: { name: string }) => {
        await gate;
        added.push(input.name);
        return { id: `conn_${input.name}`, state: "testing" } as McpConnection;
      },
      test: async (id: string) => ({ id, state: "available" }) as McpConnection,
    } as unknown as ConnectionsService;
    const { session, snapshots } = await createSession({
      connections,
      servers: batchServers(),
      declared: [],
    });
    await session.handleTool(setupCall("propose_connections", { items: batchItems }));
    const proposalId = snapshots.at(-1)?.preview?.proposalId ?? "";

    const first = session.confirm(proposalId);
    const second = session.confirm(proposalId);
    release();

    await expect(second).rejects.toThrow("already being saved");
    await expect(first).resolves.toHaveLength(5);
    expect(added).toHaveLength(5);
  });

  it("runs test reads at most three at a time and lands each state", async () => {
    let running = 0;
    let peak = 0;
    const tested: string[] = [];
    const connections = {
      add: async (input: { name: string }) =>
        ({ id: `conn_${input.name}`, state: "testing" }) as McpConnection,
      test: async (id: string) => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        tested.push(id);
        if (id === "conn_Gmail") throw new Error("Codex stopped.");
        return { id, state: "available" } as McpConnection;
      },
    } as unknown as ConnectionsService;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { session, snapshots } = await createSession({
      connections,
      servers: batchServers(),
      declared: [],
    });
    await session.handleTool(setupCall("propose_connections", { items: batchItems }));

    await session.confirm(snapshots.at(-1)?.preview?.proposalId ?? "");
    const results = await session.testsSettled();

    expect(peak).toBe(3);
    expect(tested).toHaveLength(5);
    // One failing test read does not stop the others.
    expect(results.map((item) => item.id)).not.toContain("conn_Gmail");
    expect(results).toHaveLength(4);
    warn.mockRestore();
  });

  it("keeps the single proposal as a preview of one item", async () => {
    const { session, snapshots } = await createSession();
    await session.handleTool(propose({ testTool: "get_page" }));
    const preview = snapshots.at(-1)?.preview;
    expect(preview?.items).toHaveLength(1);
    expect(preview?.rejected).toEqual([]);
    // Ids are never pattern-masked, so each new preview gets its own.
    await session.handleTool(propose({ testTool: "search" }));
    const next = snapshots.at(-1)?.preview;
    expect(preview?.proposalId).toMatch(/^proposal_[0-9a-f-]{36}$/);
    expect(preview?.items[0]?.itemId).toMatch(/^item_[0-9a-f-]{36}$/);
    expect(next?.proposalId).not.toBe(preview?.proposalId);
    // The single tool still requires a test tool.
    const missing = await session.handleTool(propose({}));
    expect(missing.success).toBe(false);
  });
});

describe("ConnectionSetupSession Codex-internal servers", () => {
  const internalServers = () => [
    { ...notionServer(), name: "node_repl" },
    { ...notionServer(), name: "cua_repl", pluginId: "computer-use@openai-bundled" },
    { ...notionServer(), name: "computer-use" },
    { ...notionServer(), name: "codex_app", serverInfo: { name: "codex_app", title: "Codex App" } },
    { ...notionServer(), name: "Browser_Use" },
  ];

  it("leaves them out of the list and names them as not offered", async () => {
    const { session } = await createSession({
      servers: [notionServer(), ...internalServers()],
      declared: [],
    });

    const result = await session.handleTool(setupCall("list_codex_mcp_servers", {}));
    const listed = JSON.parse(resultText(result));

    expect(listed.servers.map((server: { name: string }) => server.name)).toEqual(["notion"]);
    expect(listed.searched).toBe("Codex App Server, 1 MCP server");
    expect(listed.notOffered).toContain(
      "node_repl, cua_repl, computer-use, codex_app, Browser_Use",
    );
    const only = JSON.parse(
      resultText(
        await session.handleTool(setupCall("list_codex_mcp_servers", { server: "node_repl" })),
      ),
    );
    expect(only.servers).toEqual([]);
    expect(only.error).toContain("node_repl is part of Codex itself");
  });

  it("rejects them in a single proposal, a batch and describe_tool", async () => {
    const { session, snapshots } = await createSession({
      servers: [notionServer(), ...internalServers()],
      declared: [],
    });

    const single = await session.handleTool(propose({ server: "cua_repl", testTool: "get_page" }));
    expect(single.success).toBe(false);
    expect(resultText(single)).toContain("cua_repl is part of Codex itself");
    expect(snapshots.at(-1)?.preview).toBeNull();
    expect(snapshots.at(-1)?.error).toContain("does not offer it as a connection");

    const described = await session.handleTool(
      setupCall("describe_tool", { server: "codex_app", tool: "get_page" }),
    );
    expect(described.success).toBe(false);
    expect(resultText(described)).toContain("codex_app is part of Codex itself");

    const batch = await session.handleTool(
      setupCall("propose_connections", {
        items: [
          { server: "notion", testTool: "get_page" },
          { server: "node_repl", testTool: "get_page" },
          { server: "computer-use" },
        ],
      }),
    );
    expect(batch.success).toBe(true);
    const preview = snapshots.at(-1)?.preview;
    expect(preview?.items.map((item) => item.server)).toEqual(["notion"]);
    expect(preview?.rejected).toEqual([
      { name: "node_repl", reason: expect.stringContaining("node_repl is part of Codex itself") },
      {
        name: "computer-use",
        reason: expect.stringContaining("computer-use is part of Codex itself"),
      },
    ]);
  });
});

describe("ConnectionSetupSession risky items", () => {
  it.each([
    ["PicPay", "Payments or finance"],
    ["Booking.com", "Payments or finance"],
    ["Synthetic Bank", "Payments or finance"],
    ["PayPal", "Payments or finance"],
    ["Pix Payments", "Payments or finance"],
    ["Investments", "Payments or finance"],
    ["Card Wallet", "Payments or finance"],
    ["Stripe", "Payments or finance"],
    ["Safety Settings", "Changes safety settings"],
    ["Computer Use REPL", "Runs code or controls the device"],
    ["Google Drive", null],
    ["Gmail", null],
    ["GitHub", null],
    ["Google Calendar", null],
    ["Sites", null],
    ["Plaud", null],
    ["Pets", null],
    ["Automations", null],
    ["Hotline", null],
    ["Plugin Creator", null],
    ["Plugin Management", null],
    ["Video Understanding", null],
    ["Codex Document Control", null],
    ["ChatGPT Space", null],
    ["Display Settings", null],
    ["Repay Notes", null],
  ])("classifies the app %j", (name, risk) => {
    expect(itemRisk({ name: "codex_apps", title: null }, { id: "connector_synthetic", name })).toBe(
      risk,
    );
  });

  it("also reads the app id and an ordinary server's name", () => {
    expect(
      itemRisk({ name: "codex_apps", title: null }, { id: "connector_safety_settings", name: "X" }),
    ).toBe("Changes safety settings");
    expect(itemRisk({ name: "stripe-mcp", title: null }, null)).toBe("Payments or finance");
    expect(itemRisk({ name: "notion", title: "Notion (synthetic)" }, null)).toBeNull();
  });

  it("leaves risky items unchecked by default and still saves them when selected", async () => {
    const servers = [appsServer(), notionServer()];
    const { session, snapshots } = await createSession({ servers, declared: [] });

    const result = await session.handleTool(
      setupCall("propose_connections", {
        items: [
          { server: "codex_apps", app: "Google Drive", testTool: "google_drive_search" },
          { server: "codex_apps", app: "Synthetic Pay" },
          { server: "notion", testTool: "get_page" },
        ],
      }),
    );

    expect(resultText(result)).toContain(
      "Unchecked by default because they are risky (the user can still check them): Synthetic Pay (Payments or finance).",
    );
    const preview = snapshots.at(-1)?.preview;
    expect(
      preview?.items.map((item) => [item.name, item.defaultSelected, item.risk ?? null]),
    ).toEqual([
      ["Google Drive", true, null],
      ["Synthetic Pay", false, "Payments or finance"],
      ["Notion (synthetic)", true, null],
    ]);
    expect(preview?.items[0]).not.toHaveProperty("risk");
    const saved = await session.confirm(preview?.proposalId ?? "", [
      preview?.items[1]?.itemId ?? "",
    ]);
    expect(saved.map((connection) => connection.name)).toEqual(["Synthetic Pay"]);
    await session.testsSettled();
  });

  it("keeps a single proposal working, with its risk shown", async () => {
    const { session, snapshots } = await createSession();
    await session.handleTool(propose({ testTool: "get_page" }));
    expect(snapshots.at(-1)?.preview?.items[0]).toMatchObject({ defaultSelected: true });
    expect(snapshots.at(-1)?.preview?.items[0]).not.toHaveProperty("risk");
    const saved = await confirmTested(session, snapshots.at(-1)?.preview?.proposalId ?? "");
    expect(saved.state).toBe("available");
  });
});

describe("ConnectionSetupSession start", () => {
  it("turns off only the servers declared in Codex's config, and plugins and apps by feature", async () => {
    const { threadStarts } = await createSession({
      declared: ["notion", "linear_v2"],
      servers: [
        notionServer(),
        { ...notionServer(), name: "linear_v2" },
        { ...notionServer(), name: "cua_repl", pluginId: "computer-use@openai-bundled" },
        { ...notionServer(), name: "codex_apps" },
      ],
    });
    const config = threadStarts[0]?.config as Record<string, unknown>;
    expect(config).toMatchObject({
      "mcp_servers.notion.enabled": false,
      "mcp_servers.linear_v2.enabled": false,
      "features.apps": false,
      "features.plugins": false,
    });
    // An override for a server that is not in config.toml makes Codex refuse the thread
    // ("invalid transport in `mcp_servers.cua_repl`").
    expect(Object.keys(config).filter((key) => key.startsWith("mcp_servers."))).toEqual([
      "mcp_servers.notion.enabled",
      "mcp_servers.linear_v2.enabled",
    ]);
  });

  it("starts the setup thread without shell, sub-agent, skills, file-edit, image, plugin or app tools", async () => {
    const { threadStarts } = await createSession();
    expect(SETUP_CONFIG_OVERRIDES).toEqual({
      "features.shell_tool": false,
      "features.unified_exec": false,
      "features.multi_agent": false,
      "orchestrator.skills.enabled": false,
      "features.apps": false,
      "features.plugins": false,
      "features.computer_use": false,
      "features.browser_use": false,
    });
    expect(threadStarts[0]?.config).toMatchObject(SETUP_CONFIG_OVERRIDES);
    // No environment: Codex 0.144.1 then offers neither apply_patch nor view_image.
    expect(threadStarts[0]?.environments).toEqual([]);
  });

  it("still starts when Codex cannot report its configuration", async () => {
    const { session, threadStarts } = await createSession({ declared: "error" });
    expect(session.snapshot()).toMatchObject({ open: true, error: null });
    expect(threadStarts[0]?.config).toEqual(SETUP_CONFIG_OVERRIDES);
  });

  it("starts anyway and records servers it could not turn off", async () => {
    const { session, threadStarts } = await createSession({
      declared: ["notion", "corp.tools"],
      threadServers: [
        { name: "notion", runtimeStatus: "disabled", tools: {} },
        { name: "corp.tools", tools: { read: { name: "read" } } },
        { name: "extension_server", runtimeStatus: "connected", tools: { x: { name: "x" } } },
      ],
    });
    expect(session.snapshot().open).toBe(true);
    const config = threadStarts[0]?.config as Record<string, unknown>;
    expect(config["mcp_servers.notion.enabled"]).toBe(false);
    expect(Object.keys(config).some((key) => key.includes("corp"))).toBe(false);
    await vi.waitFor(() =>
      expect(session.serversLeftEnabled).toEqual(["corp.tools", "extension_server"]),
    );
  });
});

describe("ConnectionSetupSession tool schemas", () => {
  it("lists each tool's masked input schema", async () => {
    const { session } = await createSession({ servers: [driveServer()], declared: [] });

    const result = await session.handleTool(setupCall("list_codex_mcp_servers", {}));

    const listed = JSON.parse(resultText(result));
    expect(listed.servers[0].tools[0]).toEqual({
      name: "get_file",
      description: "Read a file",
      inputSchema: {
        type: "object",
        properties: { fileId: { type: "string" }, api_key: "••••" },
        required: ["fileId"],
        additionalProperties: false,
      },
    });
  });

  it("rejects test arguments that miss required or use unknown keys, and tells the user", async () => {
    const { session, snapshots } = await createSession({ servers: [driveServer()], declared: [] });

    const result = await session.handleTool(
      propose({ server: "drive", testTool: "get_file", testArguments: { file_id: "SYNTH-1" } }),
    );

    expect(result.success).toBe(false);
    expect(resultText(result)).toContain("missing required fileId");
    expect(resultText(result)).toContain("unknown file_id");
    expect(snapshots.at(-1)?.preview ?? null).toBeNull();
    expect(snapshots.at(-1)?.error).toMatch(/^No preview was created: .*fileId/);

    const fixed = await session.handleTool(
      propose({ server: "drive", testTool: "get_file", testArguments: { fileId: "SYNTH-1" } }),
    );
    expect(fixed.success).toBe(true);
    expect(snapshots.at(-1)?.error).toBeNull();
    expect(snapshots.at(-1)?.preview?.items[0]?.testRead).toEqual({
      tool: "get_file",
      arguments: { fileId: "SYNTH-1" },
    });
  });

  it("describes one tool's full schema", async () => {
    const { session } = await createSession({ servers: [driveServer()], declared: [] });
    const result = await session.handleTool(
      setupCall("describe_tool", { server: "drive", tool: "get_file" }),
    );
    expect(JSON.parse(resultText(result))).toMatchObject({
      tool: "get_file",
      inputSchema: { required: ["fileId"] },
    });
  });
});

describe("ConnectionSetupSession app scopes", () => {
  it("lists a bundle server's apps instead of all its tools until an app is chosen", async () => {
    const { session } = await createSession({ servers: [appsServer()], declared: [] });

    const all = JSON.parse(
      resultText(await session.handleTool(setupCall("list_codex_mcp_servers", {}))),
    );
    expect(all.servers[0]).toMatchObject({
      name: "codex_apps",
      bundlesApps: true,
      apps: [
        { id: "connector_drive", name: "Google Drive", tools: 2 },
        { id: "connector_gmail", name: "Gmail", tools: 1 },
        { id: "connector_pix", name: "Synthetic Pay", tools: 1 },
      ],
    });
    expect(all.servers[0].tools).toBeUndefined();

    const drive = JSON.parse(
      resultText(
        await session.handleTool(
          setupCall("list_codex_mcp_servers", { server: "codex_apps", app: "google drive" }),
        ),
      ),
    );
    expect(drive.servers[0].tools.map((tool: { name: string }) => tool.name)).toEqual([
      "google_drive_search",
      "google_drive_fetch",
    ]);
  });

  it("refuses to propose a whole bundle server and scopes the preview and saved connection to one app", async () => {
    const { session, snapshots, calls } = await createSession({
      servers: [appsServer()],
      declared: [],
    });

    const unscoped = await session.handleTool(
      propose({
        server: "codex_apps",
        testTool: "google_drive_search",
        testArguments: { query: "synthetic" },
      }),
    );
    expect(unscoped.success).toBe(false);
    expect(resultText(unscoped)).toContain("bundles apps");
    expect(resultText(unscoped)).toContain("Google Drive (connector_drive)");

    const outside = await session.handleTool(
      propose({
        server: "codex_apps",
        app: "connector_drive",
        testTool: "gmail_search",
        testArguments: { q: "x" },
      }),
    );
    expect(outside.success).toBe(false);

    const scoped = await session.handleTool(
      propose({
        server: "codex_apps",
        app: "Google Drive",
        testTool: "google_drive_search",
        testArguments: { query: "synthetic" },
      }),
    );
    expect(scoped.success).toBe(true);
    const preview = snapshots.at(-1)?.preview;
    expect(preview?.items).toHaveLength(1);
    expect(preview?.items[0]).toMatchObject({
      name: "Google Drive",
      server: "codex_apps",
      app: { id: "connector_drive", name: "Google Drive" },
    });
    expect(preview?.items[0]?.tools.map((tool) => tool.name)).toEqual([
      "google_drive_search",
      "google_drive_fetch",
    ]);

    const saved = await confirmTested(session, preview?.proposalId ?? "");
    expect(saved).toMatchObject({
      state: "available",
      reference: { server: "codex_apps", app: { id: "connector_drive", name: "Google Drive" } },
    });
    expect(saved.tools.map((tool) => tool.name)).toEqual([
      "google_drive_search",
      "google_drive_fetch",
    ]);
    expect(calls.at(-1)).toMatchObject({ server: "codex_apps", tool: "google_drive_search" });
  });
});

describe("ConnectionSetupSession bundle detection", () => {
  it("requires an app scope for codex_apps even when it holds a single app", async () => {
    const single = appsServer();
    single.tools = {
      google_drive_search: single.tools.google_drive_search,
      google_drive_fetch: single.tools.google_drive_fetch,
    } as typeof single.tools;
    const { session } = await createSession({ servers: [single], declared: [] });

    const listed = JSON.parse(
      resultText(await session.handleTool(setupCall("list_codex_mcp_servers", {}))),
    );
    expect(listed.servers[0]).toMatchObject({
      bundlesApps: true,
      apps: [{ id: "connector_drive", name: "Google Drive", tools: 2 }],
    });

    const unscoped = await session.handleTool(
      propose({
        server: "codex_apps",
        testTool: "google_drive_search",
        testArguments: { query: "synthetic" },
      }),
    );
    expect(unscoped.success).toBe(false);
    expect(resultText(unscoped)).toContain("bundles apps");

    const scoped = await session.handleTool(
      propose({
        server: "codex_apps",
        app: "Google Drive",
        testTool: "google_drive_search",
        testArguments: { query: "synthetic" },
      }),
    );
    expect(scoped.success).toBe(true);
  });

  it("does not treat an ordinary server's dotted tool names as apps", async () => {
    const repo = {
      name: "repos",
      authStatus: "oAuth",
      tools: {
        "repo.list": {
          name: "repo.list",
          description: "List repositories",
          annotations: { readOnlyHint: true },
        },
        "issue.list": {
          name: "issue.list",
          description: "List issues",
          annotations: { readOnlyHint: true },
        },
      },
    };
    const { session } = await createSession({ servers: [repo], declared: [] });

    const listed = JSON.parse(
      resultText(await session.handleTool(setupCall("list_codex_mcp_servers", {}))),
    );
    expect(listed.servers[0].bundlesApps).toBeUndefined();
    expect(listed.servers[0].tools.map((tool: { name: string }) => tool.name)).toEqual([
      "repo.list",
      "issue.list",
    ]);

    const proposed = await session.handleTool(
      propose({ server: "repos", testTool: "repo.list", testArguments: {} }),
    );
    expect(proposed.success).toBe(true);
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
