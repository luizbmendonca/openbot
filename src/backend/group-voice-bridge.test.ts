// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { BotSummary, McpConnection } from "../shared/ipc";
import type { AgentClient } from "./agent-client";
import {
  GROUP_VOICE_CODEX_CONFIG,
  GroupVoiceBridge,
  type GroupVoiceBridgeOptions,
  type GroupVoiceOutcome,
  type GroupVoiceRequest,
  VOICE_EFFECT_REFUSED,
  VOICE_NATIVE_TOOLS,
  VOICE_NATIVE_TOOLS_UNKNOWN,
  VOICE_PROVIDER_EXITED,
  VOICE_UNAVAILABLE,
} from "./group-voice-bridge";
import type { DynamicToolCallParams } from "./protocol";
import { RESEARCH_CHILD_CODEX_CONFIG } from "./research-bridge";

/** Codex's own servers, as the fake reports them in config/read and mcpServerStatus/list. */
interface NativeCodex {
  declared?: readonly string[];
  /** Server names that keep their tools whatever the thread's config says. */
  leak?: readonly string[];
  /** mcpServerStatus/list fails (an older Codex that cannot scope it to a thread). */
  listFails?: boolean;
  /** Runtime status reported for a server, whatever its tools (e.g. still "starting"). */
  status?: Readonly<Record<string, string>>;
}

/** A provider client that records requests and responses. */
function fakeClient(provider = "codex", native: NativeCodex = {}) {
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const responses = new Map<string | number, unknown>();
  const configs = new Map<string, Record<string, unknown>>();
  let threads = 0;
  const client = {
    provider,
    running: true,
    request: async (method: string, params: Record<string, unknown>) => {
      requests.push({ method, params });
      if (method === "thread/start") {
        const id = `voice-${++threads}`;
        configs.set(id, (params.config ?? {}) as Record<string, unknown>);
        return { thread: { id } };
      }
      if (method === "turn/start") return { turn: { id: `turn-${threads}` } };
      if (method === "config/read") {
        return {
          config: {
            mcp_servers: Object.fromEntries(
              (native.declared ?? []).map((name) => [name, { command: "x", env: { TOKEN: "s" } }]),
            ),
          },
        };
      }
      if (method === "mcpServerStatus/list") {
        if (native.listFails) throw new Error("unknown field threadId");
        const config = configs.get(String(params.threadId)) ?? {};
        const servers = [...(native.declared ?? []), "codex_apps"];
        return {
          data: servers.map((name) => {
            const off =
              name === "codex_apps"
                ? config["features.apps"] === false
                : config[`mcp_servers.${name}.enabled`] === false;
            const exposed = !off || (native.leak ?? []).includes(name);
            return {
              name,
              tools: exposed ? { send: { name: "send" } } : {},
              runtimeStatus: native.status?.[name] ?? (exposed ? "running" : "disabled"),
            };
          }),
          nextCursor: null,
        };
      }
      return {};
    },
    respond: (id: string | number, value: unknown) => responses.set(id, value),
    respondError: (id: string | number, error: unknown) => responses.set(id, { error }),
  } as unknown as AgentClient;
  return { client, requests, responses };
}

const BIA = {
  id: "bia",
  name: "Bia",
  model: "gpt-5.6-luna",
  reasoningEffort: "medium",
} as unknown as BotSummary;

function connection(tools: McpConnection["tools"]): McpConnection {
  return { id: "crm", name: "CRM", tools } as unknown as McpConnection;
}

function setup(client: AgentClient, groupTools?: GroupVoiceBridgeOptions["groupTools"]) {
  const voiceFolders: string[] = [];
  const browserCalls: string[] = [];
  const connectionCalls: string[] = [];
  const endedControls: string[] = [];
  const providers: string[] = [];
  const bridge = new GroupVoiceBridge({
    clientFor: async (provider) => {
      providers.push(provider);
      return client;
    },
    childThreadParams: (agent) => ({
      model: agent.model,
      effort: "medium",
      cwd: "/work/bia",
      runtimeWorkspaceRoots: ["/work/bia", "/work/shared"],
      approvalPolicy: "never",
      sandbox: "danger-full-access",
      developerInstructions: "You are Bia, the planner.",
    }),
    voiceCwd: async (groupId) => {
      voiceFolders.push(groupId);
      return `/data/group-voices/${groupId}`;
    },
    browser: {
      handleDynamicTool: async (params: DynamicToolCallParams) => {
        browserCalls.push(params.tool);
        return { success: true, contentItems: [{ type: "inputText", text: "page" }] };
      },
      endControl: (threadId, turnId) => endedControls.push(`${threadId}:${turnId}`),
    },
    connections: {
      handleTool: async (params: DynamicToolCallParams) => {
        connectionCalls.push(params.tool);
        return { success: true, contentItems: [{ type: "inputText", text: "ok" }] };
      },
      get: () =>
        connection([
          { name: "list_deals", description: "", readOnly: true },
          { name: "send_email", description: "", writes: true },
          { name: "unknown_effect", description: "" },
        ]),
    },
    ...(groupTools ? { groupTools } : {}),
  });
  return { bridge, browserCalls, connectionCalls, endedControls, providers, voiceFolders };
}

function request(overrides: Partial<GroupVoiceRequest> = {}): GroupVoiceRequest {
  return {
    callId: "call-1",
    groupId: "g1",
    agent: BIA,
    model: "gpt-5.6-luna",
    rules: "Group voice: you are Bia.",
    prompt: "Open question: plan?",
    ...overrides,
  };
}

async function started(requests: { method: string }[]): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (requests.some((item) => item.method === "turn/start")) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("The voice's turn never started.");
}

describe("GroupVoiceBridge", () => {
  it("opens one ephemeral read-only Codex thread and one turn, without the openbot tools", async () => {
    const { client, requests } = fakeClient();
    const { bridge } = setup(client);
    const outcome = bridge.speak(request());
    await started(requests);
    const start = requests.find((item) => item.method === "thread/start")?.params ?? {};
    expect(start).toMatchObject({
      ephemeral: true,
      approvalPolicy: "never",
      sandbox: "read-only",
      config: { ...GROUP_VOICE_CODEX_CONFIG },
      // The group's own empty folder: never the agent's workspace or the shared roots.
      cwd: "/data/group-voices/g1",
    });
    expect(start.runtimeWorkspaceRoots).toBeUndefined();
    expect(start.config).toMatchObject({
      ...RESEARCH_CHILD_CODEX_CONFIG,
      "features.shell_tool": false,
      "features.unified_exec": false,
      "features.apps": false,
      "features.plugins": false,
    });
    expect(start.toolProfile).toBeUndefined();
    expect(start.developerInstructions).toBe(
      "You are Bia, the planner.\nGroup voice: you are Bia.",
    );
    const tools = start.dynamicTools as Array<{ name: string; tools: Array<{ name: string }> }>;
    expect(tools.map((tool) => tool.name)).toEqual(["openbot_browser", "bastion_connections"]);
    expect(tools[0]?.tools.map((tool) => tool.name)).not.toContain("act");
    const turn = requests.find((item) => item.method === "turn/start")?.params ?? {};
    expect(turn).toMatchObject({
      threadId: "voice-1",
      approvalPolicy: "never",
      sandboxPolicy: { type: "readOnly" },
      input: [{ type: "text", text: "Open question: plan?" }],
      cwd: "/data/group-voices/g1",
    });
    expect(turn.runtimeWorkspaceRoots).toBeUndefined();
    expect(bridge.isVoiceThread("voice-1")).toBe(true);
    bridge.handleNotification({
      method: "item/completed",
      params: { threadId: "voice-1", item: { type: "webSearch", id: "w", query: "weather" } },
    });
    bridge.handleNotification({
      method: "item/completed",
      params: {
        threadId: "voice-1",
        item: { type: "agentMessage", id: "m1", text: "thinking", phase: "commentary" },
      },
    });
    bridge.handleNotification({
      method: "item/completed",
      params: {
        threadId: "voice-1",
        item: { type: "agentMessage", id: "m2", text: '{"say":"Hi"}' },
      },
    });
    bridge.handleNotification({
      method: "thread/tokenUsage/updated",
      params: { threadId: "voice-1", tokenUsage: { total: { inputTokens: 120, outputTokens: 9 } } },
    });
    bridge.handleNotification({
      method: "turn/completed",
      params: { threadId: "voice-1", turn: { id: "turn-1", status: "completed" } },
    });
    expect(await outcome).toEqual({
      status: "completed",
      text: '{"say":"Hi"}',
      toolsUsed: ["web_search weather"],
      usage: { inputTokens: 120, outputTokens: 9, costUsd: null },
    });
    expect(bridge.liveVoiceCount).toBe(0);
    // Ended, but its late events are still swallowed here.
    expect(bridge.isVoiceThread("voice-1")).toBe(true);
  });

  it("offers bastion_group.request_action and lists a proposal as 'Proposed: Send email'", async () => {
    for (const provider of ["codex", "claude"] as const) {
      const { client, requests, responses } = fakeClient(provider);
      const proposals: Array<{ callId: string; args: unknown }> = [];
      const { bridge, connectionCalls } = setup(client, {
        descriptor: { type: "namespace", name: "bastion_group", tools: [] },
        handle: async (callId, params) => {
          proposals.push({ callId, args: params.arguments });
          return { success: true, contentItems: [{ type: "inputText", text: "Proposed" }] };
        },
      });
      const outcome = bridge.speak(
        request({ model: provider === "claude" ? "claude-sonnet-5" : "gpt-5.6-luna" }),
      );
      await started(requests);
      const start = requests.find((item) => item.method === "thread/start")?.params ?? {};
      expect(JSON.stringify(start.dynamicTools)).toContain('"name":"bastion_group"');
      await bridge.handleServerRequest(client, {
        id: "p1",
        method: "item/tool/call",
        params: {
          threadId: "voice-1",
          turnId: "turn-1",
          callId: "p1",
          namespace: "bastion_group",
          tool: "request_action",
          arguments: { kind: "send_email", to: ["team@example.com"], subject: "s", body: "b" },
        },
      });
      expect(proposals).toEqual([
        { callId: "call-1", args: expect.objectContaining({ kind: "send_email" }) },
      ]);
      expect(responses.get("p1")).toMatchObject({ success: true });
      // Claude also reports the tool use as an item: it is not listed a second time.
      bridge.handleNotification({
        method: "item/completed",
        params: {
          threadId: "voice-1",
          item: {
            type: "mcpToolCall",
            server: "bastion_group",
            tool: "request_action",
            arguments: {},
          },
        },
      });
      bridge.handleNotification({
        method: "item/completed",
        params: { threadId: "voice-1", item: { type: "agentMessage", id: "m", text: "Done." } },
      });
      bridge.handleNotification({
        method: "turn/completed",
        params: { threadId: "voice-1", turn: { id: "turn-1", status: "completed" } },
      });
      const done = (await outcome) as Extract<GroupVoiceOutcome, { status: "completed" }>;
      expect(done.toolsUsed).toEqual(["Proposed: Send email"]);
      // Proposing reaches no connection and no transport.
      expect(connectionCalls).toEqual([]);
    }
  });

  it("gives Claude and Copilot the group-voice profile, and never runs an ACP provider", async () => {
    for (const [provider, model] of [
      ["claude", "claude-sonnet-5"],
      ["copilot", "copilot:gpt-5"],
    ] as const) {
      const { client, requests } = fakeClient(provider);
      const { bridge } = setup(client);
      void bridge.speak(request({ model }));
      await started(requests);
      const start = requests.find((item) => item.method === "thread/start")?.params ?? {};
      expect(start).toMatchObject({ toolProfile: "group-voice", sandbox: "read-only" });
      expect(start.config).toBeUndefined();
    }
    const { client, requests } = fakeClient("gemini");
    const { bridge, providers } = setup(client);
    const outcome = await bridge.speak(request({ model: "gemini:gemini-3-pro" }));
    expect(outcome).toMatchObject({ status: "failed", reason: VOICE_UNAVAILABLE });
    expect(providers).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("declines every approval and question, and runs only reading tools", async () => {
    const { client, requests, responses } = fakeClient();
    const { bridge, browserCalls, connectionCalls } = setup(client);
    const outcome = bridge.speak(
      request({ isRevoked: (url: string) => url === "https://a.example/prices" }),
    );
    await started(requests);
    const ask = (id: string, method: string, params: Record<string, unknown> = {}) =>
      bridge.handleServerRequest(client, {
        id,
        method,
        params: { threadId: "voice-1", turnId: "turn-1", ...params },
      });
    await ask("a1", "item/commandExecution/requestApproval");
    await ask("a2", "item/fileChange/requestApproval");
    await ask("a3", "execCommandApproval");
    await ask("a4", "item/permissions/requestApproval", { permissions: { network: {} } });
    await ask("a5", "item/tool/requestUserInput");
    expect(responses.get("a1")).toEqual({ decision: "decline" });
    expect(responses.get("a2")).toEqual({ decision: "decline" });
    expect(responses.get("a3")).toEqual({ decision: "denied" });
    expect(responses.get("a4")).toEqual({ permissions: {}, scope: "turn" });
    expect(responses.get("a5")).toEqual({ answers: {} });

    const tool = (id: string, namespace: string, name: string, args: unknown = {}) =>
      ask(id, "item/tool/call", { callId: id, namespace, tool: name, arguments: args });
    await tool("t1", "openbot_browser", "snapshot", { tabId: "1" });
    await tool("t2", "openbot_browser", "act", { tabId: "1" });
    await tool("t3", "bastion_connections", "call_connection_tool", {
      connectionId: "crm",
      tool: "list_deals",
    });
    await tool("t4", "bastion_connections", "call_connection_tool", {
      connectionId: "crm",
      tool: "send_email",
    });
    await tool("t5", "bastion_connections", "call_connection_tool", {
      connectionId: "crm",
      tool: "unknown_effect",
    });
    await tool("t6", "openbot", "send_message", { text: "hi" });
    await tool("t7", "bastion_group", "request_action", {});
    // A page the person revoked is not opened, however its address is typed.
    await tool("t8", "openbot_browser", "open", { url: " a.example/prices " });
    await tool("t9", "openbot_browser", "open", { url: "https://b.example/" });
    expect(browserCalls).toEqual(["snapshot", "open"]);
    expect(connectionCalls).toEqual(["call_connection_tool"]);
    const text = (id: string) =>
      (responses.get(id) as { contentItems: Array<{ text: string }> }).contentItems[0]?.text;
    expect(text("t2")).toBe(VOICE_EFFECT_REFUSED);
    expect(text("t4")).toBe(VOICE_EFFECT_REFUSED);
    expect(text("t5")).toBe(VOICE_EFFECT_REFUSED);
    expect(text("t6")).toContain("not available to a group voice");
    expect(text("t7")).toContain("not available yet");
    expect(text("t8")).toContain("The person revoked this page");
    bridge.handleNotification({
      method: "item/completed",
      params: { threadId: "voice-1", item: { type: "agentMessage", id: "m", text: "Done." } },
    });
    bridge.handleNotification({
      method: "turn/completed",
      params: { threadId: "voice-1", turn: { id: "turn-1", status: "completed" } },
    });
    const done = (await outcome) as Extract<GroupVoiceOutcome, { status: "completed" }>;
    expect(done.toolsUsed).toContain("openbot_browser.snapshot 1");
    expect(done.toolsUsed).toContain("openbot_browser.act 1 (refused)");
  });

  it("interrupts only the voice's own turn, ends the call at once and swallows late events", async () => {
    const { client, requests } = fakeClient();
    const { bridge, endedControls } = setup(client);
    const outcome = bridge.speak(request({ callId: "call-9" }));
    await started(requests);
    bridge.handleNotification({
      method: "turn/started",
      params: { threadId: "voice-1", turn: { id: "turn-1" } },
    });
    bridge.interrupt("call-9");
    expect(await outcome).toMatchObject({ status: "interrupted" });
    expect(requests.filter((item) => item.method === "turn/interrupt")).toEqual([
      { method: "turn/interrupt", params: { threadId: "voice-1", turnId: "turn-1" } },
    ]);
    expect(endedControls).toEqual(["voice-1:turn-1"]);
    // A late completion is swallowed: it neither resolves anything nor reaches an agent.
    bridge.handleNotification({
      method: "turn/completed",
      params: { threadId: "voice-1", turn: { id: "turn-1", status: "completed" } },
    });
    expect(bridge.isVoiceThread("voice-1")).toBe(true);
    expect(bridge.liveVoiceCount).toBe(0);
  });

  it("gives up a voice interrupted before its thread exists: no turn starts", async () => {
    const { client, requests } = fakeClient();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const bridge = new GroupVoiceBridge({
      clientFor: async () => {
        await gate;
        return client;
      },
      childThreadParams: () => ({
        model: "gpt-5.6-luna",
        cwd: "/work",
        approvalPolicy: "never",
        sandbox: "danger-full-access",
        developerInstructions: "",
      }),
      voiceCwd: async () => "/data/group-voices/g1",
      browser: {
        handleDynamicTool: async () => ({ success: true, contentItems: [] }),
        endControl: () => undefined,
      },
      connections: {
        handleTool: async () => ({ success: true, contentItems: [] }),
        get: () => null,
      },
    });
    const outcome = bridge.speak(request({ callId: "early" }));
    bridge.interrupt("early");
    expect(await outcome).toMatchObject({ status: "interrupted" });
    release();
    await bridge.settle();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(requests.map((item) => item.method)).not.toContain("turn/start");
  });

  it("turns off Codex's own MCP servers and apps, and checks the thread before its turn", async () => {
    const { client, requests } = fakeClient("codex", { declared: ["gmail", "drive.v2"] });
    const { bridge } = setup(client);
    // drive.v2 cannot be turned off by name and stays on: the voice fails closed, with no turn.
    expect(await bridge.speak(request())).toMatchObject({
      status: "failed",
      reason: VOICE_NATIVE_TOOLS,
    });
    // Declared servers are read first; the thread is checked before any turn.
    expect(requests.map((item) => item.method)).toEqual([
      "config/read",
      "thread/start",
      "mcpServerStatus/list",
    ]);
    const start = requests.find((item) => item.method === "thread/start")?.params ?? {};
    expect(start.config).toMatchObject({
      "features.apps": false,
      "mcp_servers.gmail.enabled": false,
    });
    // A name that cannot be a config key is not written (the check catches it if it stays on).
    expect(Object.keys(start.config as object)).not.toContain("mcp_servers.drive.v2.enabled");
    const list = requests.find((item) => item.method === "mcpServerStatus/list")?.params ?? {};
    expect(list).toMatchObject({ threadId: "voice-1" });
  });

  it("starts a Codex voice without an execution environment (no view_image or apply_patch)", async () => {
    const { client, requests } = fakeClient("codex");
    const { bridge } = setup(client);
    const outcome = bridge.speak(request());
    await started(requests);
    const start = requests.find((item) => item.method === "thread/start")?.params ?? {};
    expect(start.environments).toEqual([]);
    // The browser and connections still come as dynamic tools.
    expect(Array.isArray(start.dynamicTools) && start.dynamicTools.length).toBeGreaterThan(0);
    bridge.handleNotification({
      method: "item/completed",
      params: { threadId: "voice-1", item: { type: "agentMessage", id: "m", text: "Hi" } },
    });
    bridge.handleNotification({
      method: "turn/completed",
      params: { threadId: "voice-1", turn: { id: "turn-1", status: "completed" } },
    });
    expect(await outcome).toMatchObject({ status: "completed" });
  });

  it("runs a Codex voice once every native server is off", async () => {
    const { client, requests } = fakeClient("codex", { declared: ["gmail"] });
    const { bridge } = setup(client);
    const outcome = bridge.speak(request());
    await started(requests);
    expect(requests.map((item) => item.method)).toEqual([
      "config/read",
      "thread/start",
      "mcpServerStatus/list",
      "turn/start",
    ]);
    bridge.handleNotification({
      method: "item/completed",
      params: { threadId: "voice-1", item: { type: "agentMessage", id: "m", text: "Hi" } },
    });
    bridge.handleNotification({
      method: "turn/completed",
      params: { threadId: "voice-1", turn: { id: "turn-1", status: "completed" } },
    });
    expect(await outcome).toMatchObject({ status: "completed", text: "Hi" });
  });

  it("fails a Codex voice closed when a native server still exposes tools or can't be checked", async () => {
    for (const [native, reason] of [
      [{ declared: ["gmail"], leak: ["gmail"] }, VOICE_NATIVE_TOOLS],
      [{ leak: ["codex_apps"] }, VOICE_NATIVE_TOOLS],
      [{ declared: ["gmail"], listFails: true }, VOICE_NATIVE_TOOLS_UNKNOWN],
      // No tools yet, but still starting (or an unknown status): it may expose them later.
      [{ declared: ["gmail"], status: { gmail: "starting" } }, VOICE_NATIVE_TOOLS],
      [{ declared: ["gmail"], status: { gmail: "mystery" } }, VOICE_NATIVE_TOOLS],
    ] as const) {
      const { client, requests } = fakeClient("codex", native);
      const { bridge } = setup(client);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const outcome = await bridge.speak(request());
      const logged = warn.mock.calls.map((call) => call.join(" ")).join("\n");
      warn.mockRestore();
      expect(outcome).toMatchObject({ status: "failed", reason });
      // The app log names each refused server and the status it reported, never its config.
      expect(logged).toContain("Group voice refused");
      expect(logged).not.toContain("TOKEN");
      if (reason === VOICE_NATIVE_TOOLS) {
        const name = "leak" in native ? native.leak[0] : "gmail";
        const status = "status" in native ? native.status.gmail : "running";
        expect(logged).toContain(`${name} (status ${status}`);
      }
      expect(requests.map((item) => item.method)).not.toContain("turn/start");
      // The refused thread is no agent's, and none of its late events reach one.
      expect(bridge.isVoiceThread("voice-1")).toBe(true);
      expect(bridge.liveVoiceCount).toBe(0);
    }
    expect(VOICE_NATIVE_TOOLS).toContain("connected apps");
  });

  it("runs a Codex voice when an off server reports ready with no tools", async () => {
    const { client, requests } = fakeClient("codex", {
      declared: ["gmail"],
      status: { gmail: "ready" },
    });
    const { bridge } = setup(client);
    const outcome = bridge.speak(request());
    await started(requests);
    expect(requests.map((item) => item.method)).toContain("turn/start");
    bridge.handleNotification({
      method: "item/completed",
      params: { threadId: "voice-1", item: { type: "agentMessage", id: "m", text: "Hi" } },
    });
    bridge.handleNotification({
      method: "turn/completed",
      params: { threadId: "voice-1", turn: { id: "turn-1", status: "completed" } },
    });
    expect(await outcome).toMatchObject({ status: "completed" });
  });

  it("fails the voices of a provider that exits", async () => {
    const { client, requests } = fakeClient();
    const { bridge } = setup(client);
    const outcome = bridge.speak(request());
    await started(requests);
    expect(bridge.servesVoiceOn(client)).toBe(true);
    bridge.handleClientExit(client);
    expect(await outcome).toMatchObject({ status: "failed", reason: VOICE_PROVIDER_EXITED });
    expect(bridge.servesVoiceOn(client)).toBe(false);
  });
});
