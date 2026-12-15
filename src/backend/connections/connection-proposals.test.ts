// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionPreview, McpConnection } from "../../shared/ipc";
import type { AgentClient } from "../agent-client";
import { CodexOriginBridge, OriginUnavailableError } from "./codex-origin";
import { ConnectionProposals } from "./connection-proposals";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService } from "./connections-service";
import { ConnectionSetupSession } from "./setup-session";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-proposals-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const readTool = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `Synthetic ${name}`,
  annotations: { readOnlyHint: true },
  ...extra,
});

function appTool(name: string, connector: string, label: string, writes = false) {
  return {
    name,
    description: `${label} ${name}`,
    annotations: { readOnlyHint: !writes },
    _meta: { connector_id: connector, connector_name: label, connector_display_name: label },
  };
}

/** Synthetic Codex listing: ordinary, plugin, bundle, sign-in, risky and internal servers. */
function codexServers() {
  return [
    {
      name: "notion",
      serverInfo: { name: "notion", title: "Notion (synthetic)" },
      authStatus: "oAuth",
      tools: {
        get_page: readTool("get_page"),
        update_page: { name: "update_page", annotations: { readOnlyHint: false } },
      },
    },
    {
      name: "github",
      pluginId: "github@openai-curated",
      authStatus: "oAuth",
      tools: { list_repos: readTool("list_repos") },
    },
    {
      name: "codex_apps",
      authStatus: "unsupported",
      tools: {
        gmail_list_labels: appTool("gmail_list_labels", "connector_gmail", "Gmail"),
        drive_recent: appTool("drive_list_recent", "connector_drive", "Google Drive"),
        bank_list_accounts: appTool("bank_list_accounts", "connector_bank", "Synthetic Bank"),
      },
    },
    { name: "calendar", authStatus: "notLoggedIn", tools: {} },
    {
      name: "notes",
      authStatus: "oAuth",
      tools: { update_note: { name: "update_note", annotations: { readOnlyHint: false } } },
    },
    { name: "node_repl", authStatus: "unsupported", tools: { run: readTool("run") } },
    {
      name: "cua_repl",
      pluginId: "computer-use@openai-bundled",
      authStatus: "unsupported",
      tools: { list_windows: readTool("list_windows") },
    },
  ];
}

function fakeClient(options: { servers?: unknown[]; urls?: Record<string, string> } = {}) {
  return {
    provider: "codex",
    running: true,
    request: async (method: string, params: Record<string, unknown>) => {
      if (method === "thread/start") {
        return { thread: { id: params.developerInstructions ? "setup-1" : "bridge-1" } };
      }
      if (method === "config/read") {
        return {
          config: {
            mcp_servers: Object.fromEntries(
              Object.entries(options.urls ?? {}).map(([name, url]) => [
                name,
                { url, http_headers: { Authorization: "Bearer TEST-canary-header" } },
              ]),
            ),
          },
        };
      }
      if (method === "mcpServerStatus/list") {
        if (params.threadId) return { data: [], nextCursor: null };
        return { data: options.servers ?? codexServers(), nextCursor: null };
      }
      if (method === "mcpServer/tool/call") return { content: [{ type: "text", text: "SYNTH" }] };
      throw new Error(`Unexpected ${method}`);
    },
  } as unknown as AgentClient;
}

async function setup(
  options: { servers?: unknown[]; urls?: Record<string, string>; dir?: string } = {},
) {
  const dir = options.dir ?? root;
  const client = fakeClient(options);
  const bridge = new CodexOriginBridge(async () => client, dir);
  const store = new ConnectionStore(dir);
  const connections = new ConnectionsService(store, bridge, () => undefined);
  await connections.initialize();
  const proposals = new ConnectionProposals({ bridge, connections, cwd: dir });
  const previews: Array<ConnectionPreview | null> = [];
  proposals.onChanged((preview) => previews.push(preview));
  const session = new ConnectionSetupSession({
    proposals,
    resolveClient: async () => client,
    bridge,
    connections,
    cwd: dir,
    model: () => "gpt-synthetic",
    onChanged: () => undefined,
  });
  return { proposals, connections, session, previews, client };
}

/** A saved record without what differs between two saves of the same item. */
function comparable(connection: McpConnection) {
  const { id: _id, createdAt: _created, testedAt: _tested, ...rest } = connection;
  return rest;
}

function toolCall(tool: string, args: Record<string, unknown>) {
  return {
    threadId: "setup-1",
    turnId: "turn-1",
    callId: "call-1",
    namespace: "bastion_setup",
    tool,
    arguments: args,
  };
}

describe("ConnectionProposals origins", () => {
  it("lists Codex entries per server and per app, never Codex's internal servers", async () => {
    const { proposals } = await setup({ urls: { calendar: "https://calendar.example.test/mcp" } });

    const { origins } = await proposals.listOrigins();

    expect(origins).toHaveLength(1);
    const [codex] = origins;
    expect(codex).toMatchObject({ originId: "codex", label: "Codex", status: "ok", linked: 0 });
    expect(codex?.entries.map((entry) => [entry.name, entry.action])).toEqual([
      ["Notion (synthetic)", "link"],
      ["github", "link"],
      ["Gmail", "link"],
      ["Google Drive", "link"],
      ["Synthetic Bank", "link"],
      ["calendar", "sign-in"],
      ["notes", "explain"],
    ]);
    const serialized = JSON.stringify(origins);
    for (const internal of ["node_repl", "cua_repl", "computer-use"]) {
      expect(serialized).not.toContain(internal);
    }
    expect(serialized).not.toContain("TEST-canary-header");
    expect(serialized).not.toContain("calendar.example.test");
    const github = codex?.entries.find((entry) => entry.server === "github");
    expect(github?.plugin).toEqual({ id: "github@openai-curated", name: "github" });
    expect(codex?.plugins).toEqual({ github: { id: "github@openai-curated", name: "github" } });
    const calendar = codex?.entries.find((entry) => entry.server === "calendar");
    expect(calendar).toMatchObject({ canSetUpDirectly: true });
    expect(calendar?.reason).toContain("Sign in at Codex");
    expect(codex?.entries.find((entry) => entry.name === "Synthetic Bank")?.risk).toBe(
      "Payments or finance",
    );
  });

  it("explains the Codex origin when Codex is unavailable", async () => {
    const bridge = new CodexOriginBridge(async () => {
      throw new OriginUnavailableError("Codex is not available.", {
        state: "unavailable",
        failure: "transport",
        reason: "Codex is not available. Check that the Codex CLI is installed and running.",
      });
    }, root);
    const connections = new ConnectionsService(new ConnectionStore(root), bridge, () => undefined);
    await connections.initialize();
    const proposals = new ConnectionProposals({ bridge, connections, cwd: root });

    const { origins } = await proposals.listOrigins();

    expect(origins[0]).toMatchObject({
      originId: "codex",
      status: "unavailable",
      reason: "Codex is not available. Check that the Codex CLI is installed and running.",
      entries: [],
    });
    await expect(proposals.previewOrigin("codex")).rejects.toThrow("Codex is not available.");
    expect(proposals.current()).toBeNull();
  });
});

describe("ConnectionProposals from the screen", () => {
  it("saves the same records for Link all as the assistant's propose_connections", async () => {
    const screen = await setup();
    const preview = await screen.proposals.previewOrigin("codex");
    expect(preview.items.map((item) => item.name)).toEqual([
      "Notion (synthetic)",
      "github",
      "Gmail",
      "Google Drive",
      "Synthetic Bank",
    ]);
    // Risky items start unchecked; Codex plugin servers carry their plugin.
    expect(preview.items.find((item) => item.name === "Synthetic Bank")?.defaultSelected).toBe(
      false,
    );
    expect(preview.items.find((item) => item.server === "github")?.plugin).toEqual({
      id: "github@openai-curated",
      name: "github",
    });
    const fromScreen = await screen.proposals.confirm(preview.proposalId);

    await screen.proposals.testsSettled();
    const chat = await setup({ dir: join(root, "chat") });
    await chat.session.start();
    const result = await chat.session.handleTool(
      toolCall("propose_connections", {
        items: [
          { server: "notion" },
          { server: "github" },
          { server: "codex_apps", app: "connector_gmail" },
          { server: "codex_apps", app: "connector_drive" },
          { server: "codex_apps", app: "connector_bank" },
        ],
      }),
    );
    expect(result.success).toBe(true);
    const chatPreview = chat.proposals.current() as ConnectionPreview;
    const fromChat = await chat.proposals.confirm(chatPreview.proposalId);

    await chat.proposals.testsSettled();
    expect(fromScreen.map(comparable)).toEqual(fromChat.map(comparable));
    expect(screen.connections.list().map(comparable)).toEqual(
      chat.connections.list().map(comparable),
    );
    expect(fromScreen.every((connection) => connection.origin === "codex")).toBe(true);
  });

  it("works with the assistant closed and keeps the screen's preview when the chat closes", async () => {
    const { proposals, session, connections } = await setup();
    const preview = await proposals.previewOrigin("codex", [
      JSON.stringify(["codex_apps", "connector_gmail"]),
    ]);
    expect(preview.items).toHaveLength(1);
    expect(session.snapshot().preview?.proposalId).toBe(preview.proposalId);

    await session.start();
    await session.close();
    expect(proposals.current()?.proposalId).toBe(preview.proposalId);

    const [saved] = await proposals.confirm(preview.proposalId);
    expect(saved).toMatchObject({
      origin: "codex",
      reference: {
        kind: "origin-app-server",
        server: "codex_apps",
        app: { id: "connector_gmail" },
      },
    });
    await proposals.testsSettled();
    expect(connections.list()[0]?.state).toBe("available");

    // A linked entry is counted, not offered again.
    const { origins } = await proposals.listOrigins();
    expect(origins[0]?.linked).toBe(1);
    expect(origins[0]?.entries.some((entry) => entry.name === "Gmail")).toBe(false);
    await expect(
      proposals.previewOrigin("codex", [JSON.stringify(["codex_apps", "connector_gmail"])]),
    ).rejects.toThrow("Nothing to link");
  });

  it("clears an assistant preview when its chat closes", async () => {
    const { proposals, session } = await setup();
    await session.start();
    await session.handleTool(toolCall("propose_connection", { server: "notion" }));
    const proposalId = proposals.current()?.proposalId ?? "";
    expect(proposalId).not.toBe("");

    await session.close();

    expect(proposals.current()).toBeNull();
    await expect(proposals.confirm(proposalId)).rejects.toThrow("no longer current");
  });

  it("saves nothing when the preview is cancelled", async () => {
    const { proposals, connections, previews } = await setup();
    const preview = await proposals.previewOrigin("codex");

    proposals.cancel(preview.proposalId);

    expect(previews.at(-1)).toBeNull();
    await expect(proposals.confirm(preview.proposalId)).rejects.toThrow("no longer current");
    expect(connections.list()).toEqual([]);
  });

  it("refuses entries that need sign-in, cannot be tested or are internal", async () => {
    const { proposals } = await setup();

    await expect(proposals.previewOrigin("codex", [JSON.stringify(["calendar"])])).rejects.toThrow(
      "Sign in at Codex",
    );
    await expect(proposals.previewOrigin("codex", [JSON.stringify(["notes"])])).rejects.toThrow(
      "safe test read",
    );
    await expect(proposals.previewOrigin("codex", [JSON.stringify(["node_repl"])])).rejects.toThrow(
      "no longer offers it",
    );
    const mixed = await proposals.previewOrigin("codex", [
      JSON.stringify(["notion"]),
      JSON.stringify(["calendar"]),
    ]);
    expect(mixed.items.map((item) => item.server)).toEqual(["notion"]);
    expect(mixed.rejected.map((item) => item.name)).toEqual(["calendar"]);
    await expect(proposals.previewOrigin("claude-desktop")).rejects.toThrow("does not know");
  });

  it("Link all saves only the items the person kept checked", async () => {
    const { proposals, connections } = await setup();
    const preview = await proposals.previewOrigin("codex");
    const checked = preview.items.filter((item) => item.defaultSelected);
    expect(checked.map((item) => item.name)).not.toContain("Synthetic Bank");

    await proposals.confirm(
      preview.proposalId,
      checked.map((item) => item.itemId),
    );
    await proposals.testsSettled();

    expect(connections.list().map((connection) => connection.name)).toEqual(
      checked.map((item) => item.name),
    );
  });

  it("never offers an internal server, even one that bundles apps", async () => {
    const internalBundle = {
      name: "computer_use",
      pluginId: "computer-use@openai-bundled",
      authStatus: "unsupported",
      tools: { screen_list: appTool("screen_list", "connector_screen", "Screen") },
    };
    const { proposals } = await setup({ servers: [...codexServers(), internalBundle] });

    const { origins } = await proposals.listOrigins();
    expect(JSON.stringify(origins)).not.toContain("connector_screen");
    const keys = [
      JSON.stringify(["computer_use", "connector_screen"]),
      JSON.stringify(["node_repl"]),
    ];
    await expect(proposals.previewOrigin("codex", keys)).rejects.toThrow(/Nothing to link/);
    await expect(proposals.directFromOrigin("codex", keys[1] as string)).rejects.toThrow(
      "no longer offers",
    );
  });

  it("does not set up directly a server already linked", async () => {
    const client = fakeClient({ urls: { calendar: "https://calendar.example.test/mcp" } });
    const bridge = new CodexOriginBridge(async () => client, root);
    const start = vi.fn().mockResolvedValue({ flowId: "flow-1", stage: "probing" });
    const linked = [
      {
        id: "conn_calendar",
        origin: "codex",
        reference: { kind: "origin-app-server", server: "calendar" },
      },
    ];
    const connections = { list: () => linked, direct: { start } } as unknown as ConnectionsService;
    const proposals = new ConnectionProposals({ bridge, connections, cwd: root });

    await expect(proposals.directFromOrigin("codex", JSON.stringify(["calendar"]))).rejects.toThrow(
      "already linked",
    );
    expect(start).not.toHaveBeenCalled();
  });

  it("opens the add dialog with the address Codex declares, never its headers", async () => {
    const client = fakeClient({ urls: { calendar: "https://calendar.example.test/mcp" } });
    const bridge = new CodexOriginBridge(async () => client, root);
    const start = vi.fn().mockResolvedValue({ flowId: "flow-1", stage: "probing" });
    const connections = {
      list: () => [],
      direct: { start },
    } as unknown as ConnectionsService;
    const proposals = new ConnectionProposals({ bridge, connections, cwd: root });

    await proposals.directFromOrigin("codex", JSON.stringify(["calendar"]));

    expect(start).toHaveBeenCalledWith("https://calendar.example.test/mcp", null, {
      confirmLocal: true,
    });
    expect(JSON.stringify(start.mock.calls)).not.toContain("TEST-canary");
    // A server that does not need sign-in, an internal one and an unknown key are refused.
    await expect(proposals.directFromOrigin("codex", JSON.stringify(["notion"]))).rejects.toThrow(
      "needs sign-in",
    );
    await expect(
      proposals.directFromOrigin("codex", JSON.stringify(["node_repl"])),
    ).rejects.toThrow("no longer offers");
    await expect(proposals.directFromOrigin("codex", JSON.stringify(["nope"]))).rejects.toThrow(
      "no longer offers",
    );
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("a Codex plugin's server that needs sign-in: Set up directly with its address, else Sign in at Codex", async () => {
    const servers = [
      { name: "linear", pluginId: "linear@openai-curated", authStatus: "notLoggedIn", tools: {} },
      { name: "figma", pluginId: "figma@openai-curated", authStatus: "notLoggedIn", tools: {} },
    ];
    const { proposals } = await setup({
      servers,
      urls: { linear: "https://linear.example.test/mcp" },
    });

    const snapshot = await proposals.listOrigins();

    const entries = snapshot.origins[0]?.entries ?? [];
    const linear = entries.find((entry) => entry.server === "linear");
    const figma = entries.find((entry) => entry.server === "figma");
    expect(linear).toMatchObject({
      action: "sign-in",
      canSetUpDirectly: true,
      plugin: { id: "linear@openai-curated", name: "linear" },
    });
    expect(linear?.reason).toMatch(/linear plugin of Codex.*Set up directly/);
    expect(figma).toMatchObject({ action: "sign-in", canSetUpDirectly: false });
    expect(figma?.reason).toMatch(/Sign in at Codex/);
    expect(figma?.reason).toMatch(/declares no address/);
    expect(JSON.stringify(snapshot)).not.toContain("TEST-canary");
  });
});
