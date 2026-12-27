// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BotSummary } from "../shared/ipc";
import type { AgentClient } from "./agent-client";
import type { DynamicToolCallParams } from "./protocol";
import { DELEGATION_REFUSED, RESEARCH_CHILD_CODEX_CONFIG, ResearchBridge } from "./research-bridge";
import { childResultMessageId, ResearchConversations } from "./research-conversations";
import { ResearchService } from "./research-service";
import { ResearchStore } from "./research-store";

const PAGE = "https://supplier-a.example/prices";
const OTHER = "https://supplier-d.example/prices";

/** A Codex-like client that records requests and responses; turn/start can be made to fail. */
function fakeClient(options: { failTurnStart?: boolean; provider?: string } = {}) {
  const requests: { method: string; params: unknown }[] = [];
  const responses = new Map<string | number, unknown>();
  let threads = 0;
  const client = {
    provider: options.provider ?? "codex",
    running: true,
    request: async (method: string, params: unknown) => {
      requests.push({ method, params });
      if (method === "thread/start") return { thread: { id: `child-${++threads}` } };
      if (method === "turn/start") {
        if (options.failTurnStart) throw new Error("turn refused");
        return { turn: { id: `turn-${threads}` } };
      }
      return {};
    },
    respond: (id: string | number, value: unknown) => responses.set(id, value),
    respondError: (id: string | number, error: unknown) => responses.set(id, { error }),
  } as unknown as AgentClient;
  return { client, requests, responses };
}

const EXECUTOR = {
  id: "chief",
  name: "Chief",
  model: "gpt-test",
  reasoningEffort: "medium",
  role: "",
  description: "",
} as unknown as BotSummary;

let root: string;
let service: ResearchService;
let chats: ResearchConversations;
let browserCalls: Array<{ params: DynamicToolCallParams; options: unknown }>;
let connectionCalls: DynamicToolCallParams[];
let endedControls: string[];
let clientProviders: string[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-research-bridge-"));
  browserCalls = [];
  connectionCalls = [];
  endedControls = [];
  clientProviders = [];
});

afterEach(async () => {
  await service?.stop();
  await rm(root, { recursive: true, force: true });
});

async function setup(client: AgentClient, bots: BotSummary[] = [EXECUTOR]) {
  const store = new ResearchStore(root);
  await store.load();
  let bridge: ResearchBridge | null = null;
  service = new ResearchService(store, {
    startChild: (run) => (bridge as ResearchBridge).startChild(run),
    interruptChild: (run) => (bridge as ResearchBridge).interruptChild(run),
    readPage: async () => ({ text: "Supplier A. Unit price: $12.00 per box." }),
    capturePage: async () => ({ path: join(root, "x.png") }),
    deliver: async () => ({ messageId: "message-1" }),
  });
  chats = new ResearchConversations(null, service, { throttleMs: 1 });
  bridge = new ResearchBridge({
    service,
    clientFor: async (provider) => {
      clientProviders.push(provider);
      return client;
    },
    bots: () => bots,
    childThreadParams: () => ({
      model: "gpt-test",
      effort: "medium",
      cwd: "/work/chief",
      runtimeWorkspaceRoots: ["/work/chief", "/work/shared"],
      approvalPolicy: "never",
      sandbox: "danger-full-access",
      developerInstructions: "AGENT-PROFILE-INSTRUCTIONS",
    }),
    browser: {
      handleDynamicTool: async (params, options) => {
        browserCalls.push({ params, options });
        return { success: true, contentItems: [{ type: "inputText", text: "browser ok" }] };
      },
      endControl: (threadId, turnId) => endedControls.push(`${threadId}:${turnId}`),
    },
    connections: {
      handleTool: async (params) => {
        connectionCalls.push(params);
        return { success: true, contentItems: [{ type: "inputText", text: "connections ok" }] };
      },
    },
    conversations: chats,
  });
  return bridge;
}

function request(botId = "chief", urls = [PAGE]) {
  return service.request({
    botId,
    question: "Price?",
    urls,
    route: "ephemeral",
    executorBotId: "chief",
    reason: "test",
    provider: "codex",
    model: "gpt-test",
  });
}

function toolCall(
  id: string,
  namespace: string,
  tool: string,
  args: unknown,
  threadId = "child-1",
) {
  return {
    id,
    method: "item/tool/call",
    params: { threadId, turnId: "turn-1", callId: `call-${id}`, namespace, tool, arguments: args },
  };
}

describe("ResearchBridge child session", () => {
  it("starts the child like its executor, with research tools and no openbot namespace", async () => {
    const { client, requests } = fakeClient();
    await setup(client);
    await request();
    const start = requests.find((item) => item.method === "thread/start")?.params as Record<
      string,
      unknown
    >;
    expect(start).toMatchObject({
      model: "gpt-test",
      effort: "medium",
      cwd: "/work/chief",
      runtimeWorkspaceRoots: ["/work/chief", "/work/shared"],
      approvalPolicy: "never",
      sandbox: "danger-full-access",
      ephemeral: true,
      config: RESEARCH_CHILD_CODEX_CONFIG,
    });
    expect(start.config).toEqual({ "features.multi_agent": false });
    expect(start).not.toHaveProperty("environments");
    expect(start.developerInstructions).toContain("AGENT-PROFILE-INSTRUCTIONS");
    expect(start.developerInstructions).toContain("cannot message or list");
    const tools = start.dynamicTools as Array<{ name: string; tools: Array<{ name: string }> }>;
    expect(tools.map((tool) => tool.name)).toEqual([
      "openbot_browser",
      "bastion_connections",
      "openbot_research",
    ]);
    expect(tools[2]?.tools.map((tool) => tool.name)).toEqual([
      "read_page",
      "capture_page",
      "submit_result",
    ]);
    const turn = requests.find((item) => item.method === "turn/start")?.params;
    expect(turn).toMatchObject({
      threadId: "child-1",
      cwd: "/work/chief",
      approvalPolicy: "never",
      sandboxPolicy: { type: "dangerFullAccess" },
      input: [{ type: "text", text: expect.stringContaining(`- ${PAGE}`) }],
    });
  });

  it("passes the Claude tool profile instead of a Codex config", async () => {
    const { client, requests } = fakeClient({ provider: "claude" });
    await setup(client);
    await service.request({
      botId: "chief",
      question: "Price?",
      route: "ephemeral",
      reason: "test",
      provider: "claude",
      model: "claude-test",
    });
    const start = requests.find((item) => item.method === "thread/start")?.params;
    expect(start).toMatchObject({ toolProfile: "research-child", model: "claude-test" });
    expect(start).not.toHaveProperty("config");
  });

  it("runs a Copilot executor's child on the Copilot client with the research-child profile", async () => {
    const { client, requests, responses } = fakeClient({ provider: "copilot" });
    const bridge = await setup(client);
    await service.request({
      botId: "chief",
      question: "Price?",
      urls: [PAGE],
      route: "ephemeral",
      reason: "test",
      provider: "copilot",
      model: "copilot:gpt-5.4",
    });
    expect(clientProviders).toEqual(["copilot"]);
    const start = requests.find((item) => item.method === "thread/start")?.params;
    expect(start).toMatchObject({
      toolProfile: "research-child",
      ephemeral: true,
      model: "copilot:gpt-5.4",
    });
    expect(start).not.toHaveProperty("config");

    // Copilot reports no tool items: the bridge records the child's tool steps itself.
    await bridge.handleServerRequest(
      client,
      toolCall("r1", "openbot_research", "read_page", { url: PAGE }),
    );
    expect(responses.get("r1")).toMatchObject({ success: true });
    const runId = service.board().runs[0]?.id ?? "";
    const chat = await chats.read(runId);
    expect(chat.messages.map((message) => message.id)).toContain("call-r1");
  });

  it("serves browser, connections and research tools and refuses the openbot namespace", async () => {
    const { client, responses } = fakeClient();
    const bridge = await setup(client);
    const { runId } = await request();
    await service.revoke("chief", OTHER);

    await bridge.handleServerRequest(
      client,
      toolCall("b1", "openbot_browser", "open", { url: PAGE }),
    );
    await bridge.handleServerRequest(
      client,
      toolCall("b2", "openbot_browser", "open", { url: "supplier-d.example/prices" }),
    );
    await bridge.handleServerRequest(client, toolCall("b3", "openbot_browser", "list_tabs", {}));
    await bridge.handleServerRequest(
      client,
      toolCall("c1", "bastion_connections", "list_connections", {}),
    );
    await bridge.handleServerRequest(
      client,
      toolCall("r1", "openbot_research", "read_page", { url: PAGE }),
    );
    await bridge.handleServerRequest(
      client,
      toolCall("o1", "openbot", "send_message", { recipientBotIds: ["x"], text: "hi" }),
    );
    await bridge.handleServerRequest(client, toolCall("o2", "openbot", "research", {}));
    await bridge.handleServerRequest(client, {
      id: "a1",
      method: "item/commandExecution/requestApproval",
      params: { threadId: "child-1" },
    });

    expect(browserCalls.map((call) => [call.params.tool, call.options])).toEqual([
      ["open", { ownerOnly: true }],
      ["list_tabs", { ownerOnly: true }],
    ]);
    expect(responses.get("b2")).toEqual({
      success: false,
      contentItems: [
        { type: "inputText", text: `The person revoked this page; do not use it: ${OTHER}` },
      ],
    });
    expect(connectionCalls.map((call) => call.tool)).toEqual(["list_connections"]);
    expect(responses.get("r1")).toMatchObject({ success: true });
    for (const id of ["o1", "o2"]) {
      expect(responses.get(id)).toMatchObject({
        success: false,
        contentItems: [{ text: expect.stringContaining("not available in a research session") }],
      });
    }
    expect(responses.get("a1")).toEqual({ decision: "acceptForSession" });

    // Every tool step shows in the child chat, the refused ones as failed.
    const chat = await chats.read(runId);
    const steps = chat.messages.filter((message) => message.itemType === "tool");
    expect(steps.map((message) => message.text)).toEqual([
      `openbot_browser.open ${PAGE}`,
      "openbot_browser.open supplier-d.example/prices (failed)",
      "openbot_browser.list_tabs",
      "bastion_connections.list_connections",
      `openbot_research.read_page ${PAGE}`,
      "openbot.send_message hi (failed)",
      "openbot.research (failed)",
    ]);
    expect(steps.every((message) => message.status === "completed")).toBe(true);
  });

  it("feeds the child chat, ends browser control and keeps late events away from delivery", async () => {
    const { client, responses } = fakeClient();
    const bridge = await setup(client);
    const { runId } = await request();
    bridge.handleNotification({
      method: "item/agentMessage/delta",
      params: { threadId: "child-1", turnId: "turn-1", itemId: "m1", delta: "Lendo A" },
    });
    bridge.handleNotification({
      method: "item/completed",
      params: {
        threadId: "child-1",
        turnId: "turn-1",
        item: { type: "commandExecution", id: "cmd-1", command: "curl -s example.test" },
      },
    });
    await bridge.handleServerRequest(
      client,
      toolCall("s1", "openbot_research", "submit_result", {
        findings: [{ claim: "A costs 12", url: PAGE, quote: "Unit price: $12.00 per box" }],
      }),
    );
    expect(responses.get("s1")).toMatchObject({ success: true });
    expect(service.get(runId)?.status).toBe("completed");
    bridge.handleNotification({
      method: "turn/completed",
      params: { threadId: "child-1", turn: { id: "turn-1", status: "completed" } },
    });
    await bridge.settle();
    expect(endedControls).toEqual(["child-1:turn-1"]);

    // A late event of the ended child updates its chat; a late tool call is refused.
    bridge.handleNotification({
      method: "item/completed",
      params: {
        threadId: "child-1",
        turnId: "turn-1",
        item: { type: "agentMessage", id: "late", text: "LATE TEXT" },
      },
    });
    await bridge.handleServerRequest(
      client,
      toolCall("s2", "openbot_research", "submit_result", { findings: [] }),
    );
    expect(responses.get("s2")).toMatchObject({ success: false });
    const chat = await chats.read(runId);
    expect(chat.messages.map((message) => message.id)).toEqual(
      expect.arrayContaining(["m1", "cmd-1", childResultMessageId(runId), "late"]),
    );
    expect(chat.messages.filter((message) => message.itemType === "research-result")).toHaveLength(
      1,
    );
    expect(service.get(runId)?.status).toBe("completed");
  });

  it("stops a child that starts a native sub-agent", async () => {
    const { client, requests } = fakeClient();
    const bridge = await setup(client);
    const { runId } = await request();
    bridge.handleNotification({
      method: "item/started",
      params: {
        threadId: "child-1",
        turnId: "turn-1",
        item: { type: "collabAgentToolCall", id: "spawn-1", tool: "spawnAgent" },
      },
    });
    await bridge.settle();
    expect(requests.filter((item) => item.method === "turn/interrupt")).toEqual([
      { method: "turn/interrupt", params: { threadId: "child-1", turnId: "turn-1" } },
    ]);
    const chat = await chats.read(runId);
    expect(chat.messages.some((message) => message.text === DELEGATION_REFUSED)).toBe(true);
  });
});

describe("ResearchBridge child registry", () => {
  it("retires a child once its run is final but keeps swallowing its late events", async () => {
    const { client } = fakeClient();
    const bridge = await setup(client);
    const { runId } = await request();
    expect(bridge.liveChildCount).toBe(1);
    expect(bridge.isChildThread("child-1")).toBe(true);

    await service.cancel(runId);
    expect(bridge.liveChildCount).toBe(0);
    expect(bridge.isChildThread("child-1")).toBe(true);
    bridge.handleNotification({
      method: "turn/completed",
      params: { threadId: "child-1", turn: { id: "turn-1", status: "interrupted" } },
    });
    await bridge.settle();
    expect(service.get(runId)?.status).toBe("cancelled");
    const chat = await chats.read(runId);
    expect(chat.messages.some((message) => message.itemType === "research-result")).toBe(false);
  });

  it("retires a child whose turn/start failed and reports the run partial", async () => {
    const { client } = fakeClient({ failTurnStart: true });
    const bridge = await setup(client);
    const receipt = await request();
    expect(receipt.status).toBe("partial");
    expect(bridge.liveChildCount).toBe(0);
    expect(bridge.isChildThread("child-1")).toBe(true);
    expect(service.get(receipt.runId)?.pending).toContain(
      "The child session could not start: turn refused",
    );
  });

  it("ends browser control of the children's turns when their provider exits", async () => {
    const { client } = fakeClient();
    const bridge = await setup(client);
    const first = await request("chief");
    const second = await request("sales");
    // A cancelled child is retired before its turn completes: its control still ends on exit.
    await service.cancel(first.runId);
    bridge.handleClientExit(client);
    await bridge.settle();
    expect(endedControls.sort()).toEqual(["child-1:turn-1", "child-2:turn-2"]);
    expect(service.get(second.runId)?.status).toBe("interrupted");
    expect(bridge.liveChildCount).toBe(0);
  });

  it("bounds the retired children it remembers", async () => {
    const { client } = fakeClient();
    const bridge = await setup(client);
    for (let index = 0; index < 70; index += 1) {
      const { runId } = await request(`bot-${index}`);
      await service.cancel(runId);
    }
    expect(bridge.liveChildCount).toBe(0);
    expect(bridge.isChildThread("child-70")).toBe(true);
    expect(bridge.isChildThread("child-1")).toBe(false);
  });

  it("reports a pending child start so early events can be held back", async () => {
    let release: (value: unknown) => void = () => undefined;
    let asked = false;
    const { client } = fakeClient();
    const original = client.request.bind(client);
    (client as { request: unknown }).request = async (method: string, params: unknown) => {
      if (method === "thread/start") {
        asked = true;
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      return original(method, params);
    };
    const bridge = await setup(client);
    const pending = request();
    const deadline = Date.now() + 5_000;
    while (!asked) {
      if (Date.now() > deadline) throw new Error("thread/start never sent");
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(bridge.startingChild).toBe(true);
    release(undefined);
    await pending;
    expect(bridge.startingChild).toBe(false);
  });
});

describe("ResearchBridge and the guided creation", () => {
  it("records the asking agent's turn on the run it delegates", async () => {
    const { client } = fakeClient();
    const bridge = await setup(client);
    const outcome = await bridge.handleParentTool("chief", {
      threadId: "parent",
      turnId: "parent-turn-7",
      callId: "call",
      namespace: "openbot",
      tool: "research",
      arguments: { question: "Price?", urls: [PAGE], route: "ephemeral", reason: "r" },
    } as DynamicToolCallParams);
    expect(outcome).toMatchObject({ success: true });
    expect(service.board().runs[0]).toMatchObject({
      botId: "chief",
      originTurnId: "parent-turn-7",
    });
  });

  it("refuses the agent route to an agent still being created", async () => {
    const { client, requests } = fakeClient();
    const newcomer = {
      ...EXECUTOR,
      id: "newcomer",
      name: "Newcomer",
      acceptsResearch: true,
      setup: { stage: "identity", updatedAt: "2026-12-14T10:00:00.000Z" },
    } as BotSummary;
    const bridge = await setup(client, [EXECUTOR, newcomer]);
    const outcome = await bridge.handleParentTool("chief", {
      threadId: "parent",
      turnId: "turn",
      callId: "call",
      namespace: "openbot",
      tool: "research",
      arguments: {
        question: "Price?",
        urls: [PAGE],
        route: "agent",
        agentId: "newcomer",
        reason: "r",
      },
    } as DynamicToolCallParams);
    expect(outcome).toMatchObject({ success: false });
    expect(JSON.stringify(outcome)).toContain("still being created");
    expect(service.board().runs).toEqual([]);
    expect(requests).toEqual([]);
  });
});

describe("ResearchBridge and workflow steps", () => {
  const call = (args: Record<string, unknown> = {}) =>
    ({
      threadId: "step-1",
      turnId: "turn-1",
      callId: "call",
      namespace: "openbot",
      tool: "research",
      arguments: { question: "Price?", urls: [PAGE], route: "ephemeral", reason: "r", ...args },
    }) as DynamicToolCallParams;

  it("starts a research that belongs to the step session and is never delivered", async () => {
    const { client } = fakeClient();
    const bridge = await setup(client);
    const { outcome, runId } = await bridge.handleStepTool("chief", "run-1-step-1", call());
    expect(outcome).toMatchObject({ success: true });
    expect(JSON.stringify(outcome)).toContain("End your turn now");
    const [run] = service.board().runs;
    expect(run).toMatchObject({
      id: runId,
      botId: "chief",
      executorBotId: "chief",
      route: "ephemeral",
      status: "running",
      originStepSessionId: "run-1-step-1",
    });
    expect(run.originTurnId).toBeUndefined();
    await service.childTurnEnded(run.id);
    await service.stop();
    expect(service.get(run.id)).toMatchObject({ status: "partial", deliveredMessageId: null });
  });

  it("refuses every route but the temporary helper", async () => {
    const { client, requests } = fakeClient();
    const lia = { ...EXECUTOR, id: "lia", name: "Lia", acceptsResearch: true } as BotSummary;
    const bridge = await setup(client, [EXECUTOR, lia]);
    for (const args of [{ route: "agent", agentId: "lia" }, { route: "direct" }, { route: null }]) {
      const { outcome, runId } = await bridge.handleStepTool("chief", "run-1-step-1", call(args));
      expect(outcome).toMatchObject({ success: false });
      expect(JSON.stringify(outcome)).toContain("temporary helper");
      expect(runId).toBeNull();
    }
    expect(service.board().runs).toEqual([]);
    expect(requests).toEqual([]);
  });
});

describe("ResearchBridge and standalone threads", () => {
  const THREAD = {
    ...EXECUTOR,
    id: "thread-1",
    name: "Compare suppliers",
    kind: "thread",
    acceptsResearch: true,
  } as BotSummary;
  const LIA = { ...EXECUTOR, id: "lia", name: "Lia", acceptsResearch: true } as BotSummary;

  function researchTool(args: Record<string, unknown>) {
    return {
      threadId: "parent",
      turnId: "turn",
      callId: "call",
      namespace: "openbot",
      tool: "research",
      arguments: { question: "Price?", urls: [PAGE], reason: "r", ...args },
    } as DynamicToolCallParams;
  }

  it("never routes research to a thread, even one marked as accepting it", async () => {
    const { client, requests } = fakeClient();
    const bridge = await setup(client, [EXECUTOR, THREAD]);
    const outcome = await bridge.handleParentTool(
      "chief",
      researchTool({ route: "agent", agentId: THREAD.id }),
    );
    expect(outcome).toMatchObject({ success: false });
    expect(JSON.stringify(outcome)).toContain(`Unknown agent: ${THREAD.id}`);
    expect(service.board().runs).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("lets a thread delegate to a helper and to an agent, at the same time", async () => {
    const { client } = fakeClient();
    const bridge = await setup(client, [THREAD, LIA]);
    const ephemeral = await bridge.handleParentTool(
      THREAD.id,
      researchTool({ route: "ephemeral" }),
    );
    const byLia = await bridge.handleParentTool(
      THREAD.id,
      researchTool({ route: "agent", agentId: LIA.id }),
    );
    expect(ephemeral).toMatchObject({ success: true });
    expect(byLia).toMatchObject({ success: true });
    const runs = service.board(THREAD.id).runs;
    expect(runs.map((run) => [run.route, run.executorBotId]).sort()).toEqual([
      ["agent", LIA.id],
      ["ephemeral", THREAD.id],
    ]);
  });
});
