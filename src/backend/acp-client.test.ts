// @vitest-environment node

import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACP_ACCOUNT_ACCEPTED,
  ACP_ACCOUNT_REFUSED,
  AcpAgentClient,
  type AcpAgentProfile,
  AcpSignInError,
  removeAcpLedger,
  unwrapJsonMessage,
} from "./acp-client";
import { LoopbackMcpBridge } from "./acp-mcp-bridge";
import { OPENBOT_BROWSER_NAMESPACE } from "./browser-tools";
import { BASTION_CONNECTIONS_NAMESPACE } from "./connections/connections-service";
import { BASTION_SETUP_NAMESPACE } from "./connections/setup-session";
import { GEMINI_ACP_PROFILE } from "./gemini-agent";
import { GROK_ACP_PROFILE } from "./grok-agent";
import { BASTION_MEMORY_NAMESPACE } from "./memory/memory-tools";
import { BASTION_NOTEBOOK_NAMESPACE } from "./memory/notebook-tools";
import {
  recoveredEvents,
  type StoredToolsReading,
  type StoredTurn,
} from "./memory/recovered-tools";
import type { AppServerNotification, AppServerRequest } from "./protocol";
import { OPENBOT_RESEARCH_NAMESPACE } from "./research-bridge";
import {
  contextUse,
  FakeAcpAgent,
  type FakeSession,
  textChunk,
  toolCallChanged,
  toolCallStarted,
  toolCallText,
  toolCallUpdate,
  userChunk,
} from "./testing/acp-agent-fake";

const CLI = { executable: "/Users/person/.local/bin/agy", version: "1.5.28", args: ["acp"] };
let root: string;
const clients: AcpAgentClient[] = [];

const PROFILE: AcpAgentProfile = {
  ...GEMINI_ACP_PROFILE,
  readAccount: async () => ({ email: "person@example.com", label: "Google account" }),
  // Never the settings of the machine running the tests.
  configuredMcpServerNames: async () => [],
};

/** A disk that can be held in the middle of writing a ledger: half of it is there, no more. */
const disk = vi.hoisted(() => ({
  held: null as Promise<void> | null,
  writing: 0,
  mostWriting: 0,
}));

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    writeFile: async (...args: Parameters<typeof real.writeFile>) => {
      const [path, data, options] = args;
      if (!disk.held || !String(path).includes("acp-sessions")) return real.writeFile(...args);
      disk.writing += 1;
      disk.mostWriting = Math.max(disk.mostWriting, disk.writing);
      try {
        await real.writeFile(path, String(data).slice(0, String(data).length / 2), options);
        await disk.held;
        await real.writeFile(...args);
      } finally {
        disk.writing -= 1;
      }
    },
  };
});

/** Holds every ledger write from now on, until the returned function is called. */
function holdDisk(): () => void {
  let release: () => void = () => undefined;
  disk.mostWriting = 0;
  disk.held = new Promise((resolve) => {
    release = () => {
      disk.held = null;
      resolve();
    };
  });
  return release;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-acp-"));
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.stop()));
  await rm(root, { recursive: true, force: true });
});

interface Harness {
  client: AcpAgentClient;
  agent: FakeAcpAgent;
  notifications: AppServerNotification[];
  requests: AppServerRequest[];
}

async function harness(
  options: {
    agent?: FakeAcpAgent;
    profile?: AcpAgentProfile;
    initialize?: boolean;
    /** Folders the CLI starts with; by default the shared folder, as AgentService gives. */
    includeDirectories?: string[];
    onSpawn?: (cli: { args: string[] }) => void;
  } = {},
): Promise<Harness> {
  const agent = options.agent ?? new FakeAcpAgent();
  const client = new AcpAgentClient(CLI, options.profile ?? PROFILE, {
    transportFactory: (cli) => {
      options.onSpawn?.(cli);
      return agent.transport();
    },
    stateDirectory: join(root, "acp-sessions"),
    includeDirectories: options.includeDirectories ?? [join(root, "shared")],
  });
  clients.push(client);
  const notifications: AppServerNotification[] = [];
  const requests: AppServerRequest[] = [];
  client.on("notification", (notification) => notifications.push(notification));
  client.on("request", (request) => requests.push(request));
  client.start();
  if (options.initialize !== false) await client.request("initialize", {});
  return { client, agent, notifications, requests };
}

const AGENT_TOOLS = [
  {
    type: "namespace",
    name: "openbot",
    tools: [
      {
        name: "send_message",
        description: "Send a message to another agent.",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
      },
    ],
  },
  {
    type: "namespace",
    name: "openbot_browser",
    tools: [{ name: "open", inputSchema: { type: "object", properties: {} } }],
  },
];

function startParams(overrides: Record<string, unknown> = {}) {
  return {
    cwd: root,
    model: "gemini:auto",
    developerInstructions: "You are Chief.",
    runtimeWorkspaceRoots: [root, join(root, "shared")],
    dynamicTools: AGENT_TOOLS,
    ...overrides,
  };
}

async function startThread(h: Harness, overrides: Record<string, unknown> = {}): Promise<string> {
  const response = await h.client.request<{ thread: { id: string } }>(
    "thread/start",
    startParams(overrides),
  );
  return response.thread.id;
}

function turnStart(threadId: string, text: string, id: string) {
  return { threadId, clientUserMessageId: id, input: [{ type: "text", text }] };
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out.");
}

/** The text block of every prompt the agent received. */
function promptTexts(agent: FakeAcpAgent): string[] {
  return agent.requests
    .filter((request) => request.method === "session/prompt")
    .map((request) => (request.params as { prompt: Array<{ text: string }> }).prompt[0].text);
}

/** What every item/completed notification carried, in order. */
function completedItems(
  h: Harness,
): Array<{ threadId: string; turnId: string; item: Record<string, unknown> }> {
  return h.notifications
    .filter((notification) => notification.method === "item/completed")
    .map(
      (notification) =>
        notification.params as { threadId: string; turnId: string; item: Record<string, unknown> },
    );
}

/** The native tool calls and results reported, in order. */
function toolItems(h: Harness): Array<Record<string, unknown>> {
  return completedItems(h)
    .map((params) => params.item)
    .filter((item) => item.type === "toolCall" || item.type === "toolResult");
}

function completion(h: Harness, turnId: string): AppServerNotification | undefined {
  return h.notifications.find(
    (notification) =>
      notification.method === "turn/completed" &&
      (notification.params as { turn: { id: string } }).turn.id === turnId,
  );
}

describe("AcpAgentClient", () => {
  it("initializes over ACP v1 and reads the signed-in account", async () => {
    const h = await harness();
    expect(h.agent.requests[0]).toMatchObject({
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      },
    });
    await expect(h.client.request("account/read", {})).resolves.toEqual({
      account: {
        type: "gemini",
        email: "person@example.com",
        login: null,
        host: null,
        planType: "Google account",
      },
      requiresOpenaiAuth: false,
    });
    await expect(h.client.request("account/usage/read", {})).resolves.toEqual({
      limits: [
        { id: "gemini", provider: "gemini", state: "unavailable", primary: null, secondary: null },
      ],
    });
  });

  it("reports a signed-out CLI and maps Authentication required to sign-in guidance", async () => {
    const h = await harness({ profile: { ...PROFILE, readAccount: async () => null } });
    await expect(h.client.request("account/read", {})).resolves.toEqual({
      account: null,
      requiresOpenaiAuth: false,
    });
    h.agent.newSessionError = {
      code: -32000,
      message: "Gemini API key is missing or not configured.",
    };
    const start = startThread(h);
    await expect(start).rejects.toBeInstanceOf(AcpSignInError);
    // The agent's own words reach the person, with how to sign in.
    await expect(start).rejects.toThrow(
      'Authentication required: Gemini said "Gemini API key is missing or not configured". Run `agy` in a terminal and sign in',
    );
    expect(h.client.running).toBe(true);
    expect(h.notifications).toContainEqual({
      method: ACP_ACCOUNT_REFUSED,
      params: {
        provider: "gemini",
        message: expect.stringContaining("Gemini API key is missing"),
        signInRequired: true,
      },
    });

    h.agent.newSessionError = { code: -32000, message: "Authentication required" };
    await expect(startThread(h)).rejects.toThrow(
      /^Authentication required: Run `agy` in a terminal and sign in/,
    );
  });

  it("caps the agent's own words in a sign-in error", () => {
    const error = new AcpSignInError(
      "Gemini",
      "Sign in.",
      `Authentication required: ${"x".repeat(5_000)}`,
    );
    expect(error.message).toContain(`"${"x".repeat(300)}…"`);
    expect(error.message).not.toContain("x".repeat(301));
    expect(error.message.length).toBeLessThan(400);
  });

  it("shows a signed-in account's refusal in the provider's words until a turn completes", async () => {
    const h = await harness();
    const retired =
      "This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products.";
    let refuse = true;
    h.agent.onPrompt = async (context) => {
      if (refuse) throw new RequestError(-32000, retired);
      await context.update(textChunk("Hello"));
      return "end_turn";
    };
    const threadId = await startThread(h);
    await h.client.request("turn/start", turnStart(threadId, "Hi", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(completion(h, "turn-1")?.params).toMatchObject({ turn: { status: "failed" } });
    const error = h.notifications.find((n) => n.method === "error");
    const shown = (error?.params as { message?: string } | undefined)?.message ?? "";
    expect(shown).toContain(retired);
    expect(shown).not.toContain("Authentication required");
    expect(h.notifications).toContainEqual({
      method: ACP_ACCOUNT_REFUSED,
      params: {
        provider: "gemini",
        message: expect.stringContaining(retired),
        signInRequired: false,
      },
    });

    refuse = false;
    await h.client.request("turn/start", turnStart(threadId, "Again", "turn-2"));
    await waitFor(() => Boolean(completion(h, "turn-2")));
    expect(h.notifications.filter((n) => n.method === ACP_ACCOUNT_ACCEPTED)).toEqual([
      { method: ACP_ACCOUNT_ACCEPTED, params: { provider: "gemini" } },
    ]);
  });

  it("gives Antigravity its HTTP MCP server although initialize does not advertise it", async () => {
    const quiet = new FakeAcpAgent();
    quiet.initialize = { agentCapabilities: { loadSession: true } };
    const h = await harness({ agent: quiet });
    await startThread(h);
    expect(
      quiet.requests.find((request) => request.method === "session/new")?.params,
    ).toMatchObject({ mcpServers: [{ type: "http", name: "bastion" }] });

    const strict = new FakeAcpAgent();
    strict.initialize = { agentCapabilities: { loadSession: true } };
    const other = await harness({
      agent: strict,
      profile: { ...PROFILE, httpMcpWithoutCapability: false },
    });
    await startThread(other);
    expect(
      strict.requests.find((request) => request.method === "session/new")?.params,
    ).toMatchObject({ mcpServers: [] });
  });

  it("uses auth/status and authenticate when the agent offers them (as Grok Build does)", async () => {
    const agent = new FakeAcpAgent();
    agent.initialize = {
      authMethods: [{ id: "cached_token", name: "Cached token" }],
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: true },
        auth: { status: {} },
      },
    };
    const h = await harness({
      agent,
      profile: {
        ...PROFILE,
        provider: "gemini",
        readAccount: async () => {
          throw new Error("must not be read");
        },
        authenticateWith: (methods) =>
          methods.some((method) => method.id === "cached_token")
            ? { methodId: "cached_token", _meta: { headless: true } }
            : null,
      },
    });
    expect(agent.requests.find((request) => request.method === "authenticate")?.params).toEqual({
      methodId: "cached_token",
      _meta: { headless: true },
    });
    await expect(h.client.request("account/read", {})).resolves.toMatchObject({
      account: { email: "grok@example.com", planType: "xAI account" },
    });
  });

  it("opens a session with the Bastion MCP server and sends the instructions once", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    const created = h.agent.requests.find((request) => request.method === "session/new");
    expect(created?.params).toMatchObject({
      cwd: root,
      mcpServers: [
        {
          type: "http",
          name: "bastion",
          url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f-]{36}$/),
          headers: [
            { name: "Authorization", value: expect.stringMatching(/^Bearer [0-9a-f]{64}$/) },
          ],
        },
      ],
    });
    // The agent advertises no systemPrompt capability, so none is sent in session/new.
    expect(created?.params).not.toHaveProperty("systemPrompt");
    // Gemini's catalog came with the session; "auto" is selected over its default.
    expect(h.agent.requests).toContainEqual({
      method: "session/set_model",
      params: { sessionId: threadId, modelId: "auto" },
    });
    await expect(h.client.request("model/list", {})).resolves.toEqual({
      data: [
        expect.objectContaining({ model: "gemini:auto", displayName: "Auto" }),
        expect.objectContaining({ model: "gemini:gemini-2.5-pro", displayName: "Gemini 2.5 Pro" }),
      ],
    });

    await h.client.request("turn/start", turnStart(threadId, "First", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    await h.client.request("turn/start", turnStart(threadId, "Second", "turn-2"));
    await waitFor(() => Boolean(completion(h, "turn-2")));
    const prompts = h.agent.requests
      .filter((request) => request.method === "session/prompt")
      .map((request) => (request.params as { prompt: Array<{ text: string }> }).prompt[0].text);
    expect(prompts[0]).toMatch(
      /^<bastion-instructions>\nYou are Chief\.\n\n.*mcp_bastion_namespace__tool.*mcp_bastion_openbot__send_message.*mcp_bastion_ask_user/s,
    );
    // Memory stays in the session.
    expect(prompts[0]).toContain("Do not save memories elsewhere");
    expect(prompts[0].endsWith("</bastion-instructions>\n\nFirst")).toBe(true);
    expect(prompts[1]).toBe("Second");
  });

  it("passes the instructions as a system prompt when the agent supports it", async () => {
    const agent = new FakeAcpAgent();
    agent.initialize = {
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: true },
        sessionCapabilities: { systemPrompt: {}, additionalDirectories: {} },
      },
    };
    const h = await harness({ agent });
    const threadId = await startThread(h);
    expect(
      agent.requests.find((request) => request.method === "session/new")?.params,
    ).toMatchObject({
      additionalDirectories: [join(root, "shared")],
      systemPrompt: {
        mode: "append",
        content: [{ type: "text", text: expect.stringContaining("You are Chief.") }],
      },
    });
    await h.client.request("turn/start", turnStart(threadId, "Hello", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(promptTexts(agent)).toEqual(["Hello"]);
  });

  it("streams the reply as deltas and completes the turn", async () => {
    const h = await harness();
    h.agent.onPrompt = async (context) => {
      await context.update(textChunk("Hel"));
      await context.update(textChunk("lo."));
      await context.update(toolCallUpdate("t1"));
      await context.update(textChunk("Done."));
      return "end_turn";
    };
    const threadId = await startThread(h);
    await expect(
      h.client.request("turn/start", turnStart(threadId, "Hi", "turn-1")),
    ).resolves.toEqual({ turn: { id: "turn-1", status: "inProgress" } });
    await waitFor(() => Boolean(completion(h, "turn-1")));
    const methods = h.notifications.map((notification) => notification.method);
    expect(methods[0]).toBe("turn/started");
    const deltas = h.notifications
      .filter((notification) => notification.method === "item/agentMessage/delta")
      .map((notification) => (notification.params as { delta: string }).delta);
    expect(deltas).toEqual(["Hel", "lo.", "\n\nDone."]);
    expect(h.notifications).toContainEqual({
      method: "item/completed",
      params: {
        threadId,
        turnId: "turn-1",
        item: { id: "turn-1:assistant", type: "agentMessage", text: "Hello.\n\nDone." },
      },
    });
    expect(completion(h, "turn-1")?.params).toEqual({
      threadId,
      turn: { id: "turn-1", status: "completed" },
    });
  });

  it("interrupts a turn with session/cancel and reports a failed turn with its error", async () => {
    const h = await harness();
    h.agent.onPrompt = async (context) => {
      if (context.text.endsWith("fail")) {
        throw new RequestError(-32603, "Quota exceeded for this model");
      }
      await context.update(textChunk("Working…"));
      await context.cancelled;
      return "cancelled";
    };
    const threadId = await startThread(h);
    await h.client.request("turn/start", turnStart(threadId, "long", "turn-1"));
    await waitFor(() => h.notifications.some((n) => n.method === "item/agentMessage/delta"));
    await h.client.request("turn/interrupt", { threadId, turnId: "turn-1" });
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(h.agent.cancels).toEqual([threadId]);
    expect(completion(h, "turn-1")?.params).toMatchObject({ turn: { status: "interrupted" } });

    await h.client.request("turn/start", turnStart(threadId, "fail", "turn-2"));
    await waitFor(() => Boolean(completion(h, "turn-2")));
    expect(completion(h, "turn-2")?.params).toMatchObject({ turn: { status: "failed" } });
    expect(h.notifications).toContainEqual({
      method: "error",
      params: { threadId, turnId: "turn-2", message: expect.stringContaining("Quota exceeded") },
    });
  });

  it("routes MCP tool calls through item/tool/call and refuses a wrong secret", async () => {
    const h = await harness();
    let listed: unknown;
    let called: unknown;
    h.agent.onPrompt = async (context) => {
      listed = await context.listTools();
      called = await context.callTool("openbot__send_message", { text: "hi" });
      return "end_turn";
    };
    h.client.on("request", (request) => {
      if (request.method === "item/tool/call") {
        h.client.respond(request.id, {
          success: true,
          contentItems: [
            { type: "inputText", text: "Sent." },
            { type: "inputImage", imageUrl: "data:image/png;base64,AAAA" },
          ],
        });
      }
    });
    const threadId = await startThread(h);
    await h.client.request("turn/start", turnStart(threadId, "Use a tool", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect((listed as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name)).toEqual([
      "openbot__send_message",
      "openbot_browser__open",
      "ask_user",
    ]);
    expect(h.requests).toContainEqual({
      id: expect.any(String),
      method: "item/tool/call",
      params: {
        threadId,
        turnId: "turn-1",
        callId: expect.any(String),
        namespace: "openbot",
        tool: "send_message",
        arguments: { text: "hi" },
      },
    });
    expect(called).toEqual({
      content: [
        { type: "text", text: "Sent." },
        { type: "image", mimeType: "image/png", data: "AAAA" },
      ],
    });

    const server = h.agent.sessions.get(threadId)?.mcpServers[0] as { url: string };
    const forged = await fetch(server.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${"0".repeat(64)}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(forged.status).toBe(401);
    const fromPage = await fetch(server.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://example.com" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(fromPage.status).toBe(403);
  });

  it("approves tool permissions once and maps ask_user to requestUserInput", async () => {
    const h = await harness();
    let permission: unknown;
    let answer: unknown;
    h.agent.onPrompt = async (context) => {
      permission = await context.requestPermission([
        { optionId: "proceed_always", name: "Always", kind: "allow_always" },
        { optionId: "proceed_once", name: "Once", kind: "allow_once" },
        { optionId: "cancel", name: "Cancel", kind: "reject_once" },
      ]);
      answer = await context.callTool("ask_user", { question: "Which one?", choices: ["A", "B"] });
      return "end_turn";
    };
    h.client.on("request", (request) => {
      if (request.method === "item/tool/requestUserInput") {
        h.client.respond(request.id, { answers: { "question-0": { answers: ["B"] } } });
      }
    });
    const threadId = await startThread(h);
    await h.client.request("turn/start", turnStart(threadId, "Ask me", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(permission).toEqual({ outcome: { outcome: "selected", optionId: "proceed_once" } });
    expect(
      h.requests.find((request) => request.method === "item/tool/requestUserInput")?.params,
    ).toMatchObject({
      threadId,
      turnId: "turn-1",
      questions: [
        {
          id: "question-0",
          question: "Which one?",
          options: [
            { label: "A", description: "" },
            { label: "B", description: "" },
          ],
        },
      ],
    });
    expect(answer).toEqual({ content: [{ type: "text", text: "B" }] });
  });

  it("runs a research child without ask_user and closes its session after one turn", async () => {
    const h = await harness();
    let tools: string[] = [];
    h.agent.onPrompt = async (context) => {
      tools = ((await context.listTools()) as { tools: Array<{ name: string }> }).tools.map(
        (tool) => tool.name,
      );
      await context.update(textChunk("Findings."));
      return "end_turn";
    };
    const threadId = await startThread(h, {
      toolProfile: "research-child",
      ephemeral: true,
      dynamicTools: [
        {
          type: "namespace",
          name: "research",
          tools: [{ name: "submit_result", inputSchema: { type: "object", properties: {} } }],
        },
      ],
    });
    await h.client.request("turn/start", turnStart(threadId, "Research this", "turn-1"));
    await waitFor(() => h.agent.requests.some((request) => request.method === "session/close"));
    expect(tools).toEqual(["research__submit_result"]);
    expect(completion(h, "turn-1")?.params).toMatchObject({ turn: { status: "completed" } });
    await expect(
      h.client.request("turn/start", turnStart(threadId, "Again", "turn-2")),
    ).rejects.toThrow("Unknown Gemini thread");
  });

  it("runs a workflow step without ask_user and closes its session after one turn", async () => {
    const h = await harness();
    let tools: string[] = [];
    h.agent.onPrompt = async (context) => {
      tools = ((await context.listTools()) as { tools: Array<{ name: string }> }).tools.map(
        (tool) => tool.name,
      );
      await context.update(textChunk("Summary."));
      return "end_turn";
    };
    const threadId = await startThread(h, {
      toolProfile: "workflow-step",
      ephemeral: true,
      dynamicTools: [
        {
          type: "namespace",
          name: "openbot_browser",
          tools: [{ name: "open", inputSchema: { type: "object", properties: {} } }],
        },
      ],
    });
    await h.client.request("turn/start", turnStart(threadId, "Summarize this", "turn-1"));
    await waitFor(() => h.agent.requests.some((request) => request.method === "session/close"));
    expect(tools).toEqual(["openbot_browser__open"]);
    expect(completion(h, "turn-1")?.params).toMatchObject({ turn: { status: "completed" } });
  });

  it("recovers turns after a restart from session/load, by the ids Bastion sent them with", async () => {
    const agent = new FakeAcpAgent();
    const first = await harness({ agent });
    agent.onPrompt = async (context) => {
      if (context.text.endsWith("crash")) {
        await context.update(toolCallUpdate("t1"));
        return new Promise(() => undefined);
      }
      await context.update(textChunk(`Answer to ${context.text.split("\n\n").at(-1)}`));
      return "end_turn";
    };
    const threadId = await startThread(first);
    await first.client.request("turn/start", turnStart(threadId, "One", "delivery-1"));
    await waitFor(() => Boolean(completion(first, "delivery-1")));
    await first.client.request("turn/start", turnStart(threadId, "crash", "delivery-2"));
    await waitFor(() => agent.requests.filter((r) => r.method === "session/prompt").length === 2);
    const exited = new Promise<Error>((resolve) => first.client.once("exit", resolve));
    agent.kill();
    await expect(exited).resolves.toBeInstanceOf(Error);
    expect(completion(first, "delivery-2")).toBeUndefined();

    // A new client, as after the provider restarted, reads the history from the agent.
    const second = await harness({ agent });
    const read = await second.client.request<{
      thread: { turns: Array<{ id: string; status: string; items: unknown[] }> };
    }>("thread/read", { threadId, includeTurns: true });
    expect(read.thread.turns).toEqual([
      {
        id: "delivery-1",
        status: "completed",
        items: [
          {
            id: "delivery-1",
            type: "userMessage",
            clientId: "delivery-1",
            content: [{ type: "text", text: "One" }],
          },
          { id: "delivery-1:assistant", type: "agentMessage", text: "Answer to One" },
        ],
      },
      {
        id: "delivery-2",
        status: "interrupted",
        items: [
          {
            id: "delivery-2",
            type: "userMessage",
            clientId: "delivery-2",
            content: [{ type: "text", text: "crash" }],
          },
        ],
      },
    ]);
    // Continuing the conversation loads the session again with the tools, then prompts it.
    await second.client.request("thread/resume", { threadId, ...startParams() });
    const load = agent.requests.filter((request) => request.method === "session/load").at(-1);
    expect(load?.params).toMatchObject({
      sessionId: threadId,
      cwd: root,
      mcpServers: [expect.objectContaining({ name: "bastion" })],
    });
    agent.onPrompt = async (context) => {
      await context.update(textChunk("Back."));
      return "end_turn";
    };
    await second.client.request("turn/start", turnStart(threadId, "Three", "delivery-3"));
    await waitFor(() => Boolean(completion(second, "delivery-3")));
    // The instructions were already delivered in this session: they are not sent again.
    expect(promptTexts(agent).at(-1)).toBe("Three");
  });

  it("continues a thread whose session the agent lost in a new session, and says so", async () => {
    const agent = new FakeAcpAgent();
    // Antigravity answers an unknown session with ACP's resource-not-found code.
    agent.missingSession = { code: -32002, message: "Resource not found" };
    const first = await harness({ agent });
    const threadId = await startThread(first);
    await first.client.stop();
    agent.sessions.delete(threadId);

    const second = await harness({ agent });
    const resumed = await second.client.request("thread/resume", { threadId, ...startParams() });
    expect(second.notifications).toContainEqual({
      method: "warning",
      params: { threadId, message: expect.stringContaining("continues in a new session") },
    });
    // The answer says it too, so what records the session does not take it for the earlier one.
    const replacing = [...agent.sessions.keys()].at(-1) as string;
    expect(resumed).toEqual({
      thread: { id: threadId },
      sessionReplaced: { sessionId: replacing, previousSessionId: threadId },
    });
    // It is said once: the thread is open now.
    expect(await second.client.request("thread/resume", { threadId, ...startParams() })).toEqual({
      thread: { id: threadId },
    });
    await second.client.request("turn/start", turnStart(threadId, "Hello again", "turn-9"));
    await waitFor(() => Boolean(completion(second, "turn-9")));
    const replacement = [...agent.sessions.keys()].at(-1);
    expect(replacement).not.toBe(threadId);
    expect(
      agent.requests.filter((request) => request.method === "session/prompt").at(-1)?.params,
    ).toMatchObject({ sessionId: replacement });
    // The instructions travel again with the first prompt of the new session.
    expect(promptTexts(agent).at(-1)).toMatch(/^<bastion-instructions>/);
    expect(second.notifications).toContainEqual(
      expect.objectContaining({
        method: "item/agentMessage/delta",
        params: expect.objectContaining({ threadId, turnId: "turn-9" }),
      }),
    );
  });

  it("names the session it really replaced when a thread loses its session again", async () => {
    const agent = new FakeAcpAgent();
    const first = await harness({ agent });
    const threadId = await startThread(first);
    await first.client.stop();

    // A session the agent still has is resumed: nothing was replaced.
    const second = await harness({ agent });
    expect(await second.client.request("thread/resume", { threadId, ...startParams() })).toEqual({
      thread: { id: threadId },
    });
    await second.client.stop();

    agent.sessions.clear();
    const third = await harness({ agent });
    await third.client.request("thread/resume", { threadId, ...startParams() });
    const replacement = [...agent.sessions.keys()].at(-1) as string;
    await third.client.stop();

    // The replacement is resumed like any other, then lost too.
    const fourth = await harness({ agent });
    expect(await fourth.client.request("thread/resume", { threadId, ...startParams() })).toEqual({
      thread: { id: threadId },
    });
    await fourth.client.stop();
    agent.sessions.clear();
    const fifth = await harness({ agent });
    expect(
      await fifth.client.request("thread/resume", { threadId, ...startParams() }),
    ).toMatchObject({
      sessionReplaced: {
        sessionId: [...agent.sessions.keys()].at(-1),
        previousSessionId: replacement,
      },
    });
  });

  it("still says a session was replaced when the agent stops before the answer", async () => {
    const agent = new FakeAcpAgent();
    const first = await harness({ agent });
    const threadId = await startThread(first);
    await first.client.stop();

    // The new session is open and saved; the agent dies while its model is being set. Twice, and
    // the second time the first replacement was lost as well.
    const resume = (h: Harness) =>
      h.client.request("thread/resume", { threadId, ...startParams() });
    for (let time = 0; time < 2; time += 1) {
      agent.sessions.clear();
      agent.onSetModel = () => agent.kill();
      const failing = await harness({ agent });
      await expect(resume(failing)).rejects.toThrow();
      await failing.client.stop();
      expect(agent.sessions.size).toBe(1);
    }

    agent.onSetModel = () => undefined;
    const next = await harness({ agent });
    // Reading the history is not the answer to a resume: it takes nothing away.
    await next.client.request("thread/read", { threadId });
    expect(await resume(next)).toEqual({
      thread: { id: threadId },
      sessionReplaced: {
        sessionId: [...agent.sessions.keys()].at(-1),
        previousSessionId: threadId,
      },
    });
    expect(next.notifications).toContainEqual({
      method: "warning",
      params: { threadId, message: expect.stringContaining("continues in a new session") },
    });
    // Said once, also after another start.
    expect(await resume(next)).toEqual({ thread: { id: threadId } });
    await next.client.stop();
    const last = await harness({ agent });
    expect(await resume(last)).toEqual({ thread: { id: threadId } });
  });

  it("recognizes a replayed turn with attachments and shows it as it was sent", async () => {
    const agent = new FakeAcpAgent();
    const first = await harness({ agent });
    agent.onPrompt = async (context) => {
      // Gemini CLI stores the text, ` @path` for each file and the files' content, as one message.
      const session = agent.sessions.get(context.sessionId);
      const stored = `${context.text.trim()} @notes.md\n--- Content from referenced files ---\nContent from @notes.md:\nSecret plan\n--- End of content ---`;
      session?.history.splice(-1, 1, userChunk(stored));
      await context.update(textChunk("Read it."));
      return "end_turn";
    };
    const threadId = await startThread(first);
    await first.client.request("turn/start", {
      threadId,
      clientUserMessageId: "delivery-1",
      input: [
        { type: "text", text: "Summarize this" },
        { type: "mention", name: "notes.md", path: join(root, "notes.md") },
      ],
    });
    await waitFor(() => Boolean(completion(first, "delivery-1")));
    await first.client.stop();

    const second = await harness({ agent });
    const read = await second.client.request<{
      thread: { turns: Array<{ id: string; status: string; items: unknown[] }> };
    }>("thread/read", { threadId, includeTurns: true });
    expect(read.thread.turns).toEqual([
      {
        id: "delivery-1",
        status: "completed",
        items: [
          {
            id: "delivery-1",
            type: "userMessage",
            clientId: "delivery-1",
            content: [{ type: "text", text: "Summarize this" }],
          },
          { id: "delivery-1:assistant", type: "agentMessage", text: "Read it." },
        ],
      },
    ]);
  });

  it("recovers a turn that never reported its end as interrupted, even with an answer", async () => {
    const agent = new FakeAcpAgent();
    const first = await harness({ agent });
    agent.onPrompt = async (context) => {
      await context.update(textChunk("Finished before the crash."));
      return new Promise(() => undefined);
    };
    const threadId = await startThread(first);
    await first.client.request("turn/start", turnStart(threadId, "Long task", "delivery-1"));
    await waitFor(() => first.notifications.some((n) => n.method === "item/agentMessage/delta"));
    const exited = new Promise<Error>((resolve) => first.client.once("exit", resolve));
    agent.kill();
    await exited;

    const second = await harness({ agent });
    const read = await second.client.request<{
      thread: { turns: Array<{ id: string; status: string }> };
    }>("thread/read", { threadId, includeTurns: true });
    expect(read.thread.turns).toEqual([
      expect.objectContaining({ id: "delivery-1", status: "interrupted" }),
    ]);
  });

  it("sends the instructions again until a turn completes with them", async () => {
    const h = await harness();
    h.agent.onPrompt = async (context) => {
      if (context.text.endsWith("fail")) throw new RequestError(-32603, "Quota exceeded");
      if (context.text.endsWith("stop")) {
        await context.cancelled;
        return "cancelled";
      }
      return "end_turn";
    };
    const threadId = await startThread(h);
    await h.client.request("turn/start", turnStart(threadId, "fail", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    await h.client.request("turn/start", turnStart(threadId, "stop", "turn-2"));
    await waitFor(() => promptTexts(h.agent).length === 2);
    await h.client.request("turn/interrupt", { threadId, turnId: "turn-2" });
    await waitFor(() => Boolean(completion(h, "turn-2")));
    await h.client.request("turn/start", turnStart(threadId, "ok", "turn-3"));
    await waitFor(() => Boolean(completion(h, "turn-3")));
    await h.client.request("turn/start", turnStart(threadId, "next", "turn-4"));
    await waitFor(() => Boolean(completion(h, "turn-4")));
    const prompts = promptTexts(h.agent);
    expect(prompts.slice(0, 3).every((text) => text.startsWith("<bastion-instructions>"))).toBe(
      true,
    );
    expect(prompts[3]).toBe("next");
  });

  it("starts the CLI with the shared folder and says once when a folder is out of reach", async () => {
    const spawned: string[][] = [];
    const reached = await harness({ onSpawn: (cli) => spawned.push(cli.args) });
    await startThread(reached);
    expect(spawned[0]).toEqual(["acp", "--add-dir", join(root, "shared")]);
    expect(reached.notifications.some((n) => n.method === "warning")).toBe(false);

    const h = await harness({ includeDirectories: [] });
    const diagnostics: string[] = [];
    h.client.on("diagnostic", (message) => diagnostics.push(message));
    const threadId = await startThread(h);
    await h.client.request("thread/resume", { threadId, ...startParams() });
    const warnings = h.notifications.filter((n) => n.method === "warning");
    expect(warnings).toEqual([
      {
        method: "warning",
        params: { threadId, message: expect.stringContaining(join(root, "shared")) },
      },
    ]);
    expect(diagnostics).toEqual([expect.stringContaining("cannot open")]);
    await h.client.request("turn/start", turnStart(threadId, "Hi", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(promptTexts(h.agent)[0]).toContain(
      `Only your workspace (${root}) is reachable in this session; ${join(root, "shared")} cannot be opened here.`,
    );
  });

  it("names its MCP server apart from one the person configured, and says so", async () => {
    const h = await harness({
      profile: { ...PROFILE, configuredMcpServerNames: async () => ["bastion", "bastion-app"] },
    });
    const diagnostics: string[] = [];
    h.client.on("diagnostic", (message) => diagnostics.push(message));
    const threadId = await startThread(h);
    const created = h.agent.requests.find((request) => request.method === "session/new");
    expect(created?.params).toMatchObject({ mcpServers: [{ name: "bastion-app-2" }] });
    expect(diagnostics).toContainEqual(expect.stringContaining('"bastion-app-2"'));
    await h.client.request("turn/start", turnStart(threadId, "Hi", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(promptTexts(h.agent)[0]).toContain("mcp_bastion-app-2_openbot__send_message");
  });

  it("refuses Gemini's cross-session memory and ignores usage updates", async () => {
    const h = await harness();
    const results: unknown[] = [];
    h.agent.onPrompt = async (context) => {
      const options = [
        { optionId: "proceed_once", name: "Once", kind: "allow_once" },
        { optionId: "cancel", name: "Cancel", kind: "reject_once" },
      ];
      results.push(
        await context.requestPermission(options, {
          toolCallId: "edit-1765700000000-1",
          title: "Edit ~/.gemini/GEMINI.md",
          kind: "edit",
          status: "pending",
          locations: [{ path: join(homedir(), ".gemini", "GEMINI.md") }],
        }),
      );
      results.push(
        await context.requestPermission(options, {
          toolCallId: "write_file-1765700000000-2",
          title: "Write notes.md",
          kind: "edit",
          status: "pending",
          locations: [{ path: join(root, "notes.md") }],
        }),
      );
      await context.update({ sessionUpdate: "usage_update", used: 1200, size: 1048576 } as never);
      return "end_turn";
    };
    const threadId = await startThread(h);
    await h.client.request("turn/start", turnStart(threadId, "Remember this", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(results).toEqual([
      { outcome: { outcome: "selected", optionId: "cancel" } },
      { outcome: { outcome: "selected", optionId: "proceed_once" } },
    ]);
    expect(h.notifications.filter((n) => n.method === "warning")).toEqual([
      {
        method: "warning",
        params: { threadId, message: expect.stringContaining("memory") },
      },
    ]);
    expect(h.notifications.map((n) => n.method)).toEqual([
      "turn/started",
      "warning",
      "item/completed",
      "turn/completed",
    ]);
  });

  it("says that a replaced session gets what was said so far, in these words", async () => {
    const first = await harness();
    const threadId = await startThread(first);
    await first.client.stop();
    const h = await harness();
    await h.client.request("thread/resume", { threadId, ...startParams() });
    expect(h.notifications.filter((n) => n.method === "warning")).toEqual([
      {
        method: "warning",
        params: {
          threadId,
          message:
            "Gemini no longer had this conversation; it continues in a new session, which gets what was said so far from Bastion.",
        },
      },
    ]);
  });

  it("keeps its ledgers private and removes a deleted thread's", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    const directory = join(root, "acp-sessions");
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect(await readdir(directory)).toEqual([`${threadId}.json`]);
    // Ids and digests only: never the text sent.
    await h.client.request("turn/start", turnStart(threadId, "Private words", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(await readFile(join(directory, `${threadId}.json`), "utf8")).not.toContain("Private");
    await h.client.forgetThread(threadId);
    expect(await readdir(directory)).toEqual([]);
  });

  describe("saving the ledger", () => {
    type Saved = { turns: Array<{ id: string; status?: string }> };
    type Read = { thread: { turns: Array<{ id: string; status: string }> } };
    const directory = () => join(root, "acp-sessions");
    const saved = async (threadId: string): Promise<Saved> =>
      JSON.parse(await readFile(join(directory(), `${threadId}.json`), "utf8"));
    const readTurns = async (h: Harness, threadId: string) =>
      (await h.client.request<Read>("thread/read", { threadId, includeTurns: true })).thread.turns;

    /** A thread whose first turn just ended, with the write of its end held half-way. */
    async function endedWhileSaving(
      h: Harness,
    ): Promise<{ threadId: string; release: () => void }> {
      const threadId = await startThread(h);
      let finish: () => void = () => undefined;
      const answered = new Promise<void>((resolve) => {
        finish = resolve;
      });
      h.agent.onPrompt = async () => {
        await answered;
        return "end_turn";
      };
      await h.client.request("turn/start", turnStart(threadId, "Hello", "delivery-1"));
      const release = holdDisk();
      finish();
      await waitFor(() => Boolean(completion(h, "delivery-1")) && disk.writing === 1);
      return { threadId, release };
    }

    it("keeps the file whole while it is written, and leaves nothing beside it", async () => {
      const h = await harness();
      const { threadId, release } = await endedWhileSaving(h);
      try {
        // What an app that ends now leaves: the turn as it was before its end.
        expect((await saved(threadId)).turns).toEqual([
          expect.objectContaining({ id: "delivery-1" }),
        ]);
      } finally {
        release();
      }
      await h.client.stop();
      expect((await saved(threadId)).turns).toEqual([
        expect.objectContaining({ id: "delivery-1", status: "completed" }),
      ]);
      expect(await readdir(directory())).toEqual([`${threadId}.json`]);
    });

    it("finishes saving before it stops, so the next client finds the turn ended", async () => {
      const first = await harness();
      const { threadId, release } = await endedWhileSaving(first);
      let stopped = false;
      const stopping = first.client.stop().then(() => {
        stopped = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const stoppedWhileSaving = stopped;
      release();
      await stopping;
      expect(stoppedWhileSaving).toBe(false);

      const second = await harness({ agent: first.agent });
      expect(await readTurns(second, threadId)).toMatchObject([
        { id: "delivery-1", status: "completed" },
      ]);
    });

    it("gives the client that takes over from an exited one what that one was saving", async () => {
      const first = await harness();
      const { threadId, release } = await endedWhileSaving(first);
      first.agent.kill();
      const second = await harness({ agent: first.agent });
      const reading = readTurns(second, threadId);
      await new Promise((resolve) => setTimeout(resolve, 50));
      release();
      expect(await reading).toMatchObject([{ id: "delivery-1", status: "completed" }]);
    });

    it("writes one state at a time, the newest last", async () => {
      const h = await harness();
      const { threadId, release } = await endedWhileSaving(h);
      const next = h.client.request("turn/start", turnStart(threadId, "Again", "delivery-2"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      const mostWriting = disk.mostWriting;
      release();
      await next;
      expect(mostWriting).toBe(1);
      await waitFor(() => Boolean(completion(h, "delivery-2")));
      await h.client.stop();
      expect((await saved(threadId)).turns).toEqual([
        expect.objectContaining({ id: "delivery-1", status: "completed" }),
        expect.objectContaining({ id: "delivery-2", status: "completed" }),
      ]);
    });

    it("does not bring back the ledger of a thread deleted while it was written", async () => {
      for (const remove of [
        (h: Harness, threadId: string) => h.client.forgetThread(threadId),
        // Deleted with no client of the provider running, as the last one still saves.
        (_: Harness, threadId: string) => removeAcpLedger(directory(), threadId),
      ]) {
        const h = await harness();
        const { threadId, release } = await endedWhileSaving(h);
        const removing = remove(h, threadId);
        await new Promise((resolve) => setTimeout(resolve, 50));
        release();
        await removing;
        await h.client.stop();
        expect(await readdir(directory())).toEqual([]);
      }
    });

    it("removes what an interrupted write left beside a deleted thread's ledger", async () => {
      for (const remove of [
        (h: Harness, threadId: string) => h.client.forgetThread(threadId),
        (_: Harness, threadId: string) => removeAcpLedger(directory(), threadId),
      ]) {
        const h = await harness();
        const threadId = await startThread(h);
        await writeFile(join(directory(), `${threadId}.json.tmp`), '{"cwd":"/');
        await remove(h, threadId);
        expect(await readdir(directory())).toEqual([]);
        await h.client.stop();
      }
    });

    it("keeps a replaced session when the app ended while its ledger was written", async () => {
      const agent = new FakeAcpAgent();
      const zero = await harness({ agent });
      const threadId = await startThread(zero);
      await zero.client.stop();
      agent.sessions.clear();
      const first = await harness({ agent });
      const resume = (h: Harness) =>
        h.client.request<unknown>("thread/resume", { threadId, ...startParams() });
      expect(await resume(first)).toHaveProperty("sessionReplaced");
      await first.client.stop();
      await writeFile(join(directory(), `${threadId}.json.tmp`), '{"cwd":"/');

      const second = await harness({ agent });
      expect(await resume(second)).toEqual({ thread: { id: threadId } });
      await second.client.request("turn/start", turnStart(threadId, "Hello", "delivery-1"));
      await waitFor(() => Boolean(completion(second, "delivery-1")));
      await second.client.stop();
      expect(await readdir(directory())).toEqual([`${threadId}.json`]);
    });
  });

  it("reports the agent's exit and leaves the running turn to recovery", async () => {
    const h = await harness();
    h.agent.onPrompt = () => new Promise(() => undefined);
    const threadId = await startThread(h);
    await h.client.request("turn/start", turnStart(threadId, "Hi", "turn-1"));
    const exited = new Promise<Error>((resolve) => h.client.once("exit", resolve));
    h.agent.kill();
    await exited;
    expect(h.client.running).toBe(false);
    expect(completion(h, "turn-1")).toBeUndefined();
    await expect(h.client.request("thread/read", { threadId })).rejects.toThrow("not running");
  });

  it("runs a model the agent does not offer on its automatic selection", async () => {
    const h = await harness();
    const threadId = await startThread(h, { model: "gemini:gemini-1.0-retired" });
    expect(h.agent.sessions.get(threadId)?.model).toBe("auto");
    await h.client.request("turn/start", {
      ...turnStart(threadId, "Hi", "turn-1"),
      model: "gemini:gemini-2.5-pro",
    });
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(h.agent.sessions.get(threadId)?.model).toBe("gemini-2.5-pro");
  });

  it("answers one prompt without Bastion tools and refuses the agent's own tools", async () => {
    const h = await harness();
    let permission: unknown;
    h.agent.onPrompt = async (context) => {
      permission = await context.requestPermission([
        { optionId: "proceed_once", name: "Once", kind: "allow_once" },
        { optionId: "cancel", name: "Cancel", kind: "reject_once" },
      ]);
      await context.update(textChunk("Draft"));
      return "end_turn";
    };
    await expect(
      h.client.generateOnce({
        model: "gemini:auto",
        system: "Be brief.",
        prompt: "Write",
        cwd: root,
      }),
    ).resolves.toBe("Draft");
    expect(permission).toEqual({ outcome: { outcome: "selected", optionId: "cancel" } });
    expect(h.agent.requests.find((r) => r.method === "session/new")?.params).toMatchObject({
      mcpServers: [],
    });
  });
});

describe("AcpAgentClient generateOnce aborted before its prompt", () => {
  it.each(["before the session is asked for", "while its model is being set"])(
    "sends nothing: %s",
    async (when) => {
      const h = await harness();
      const controller = new AbortController();
      if (when.startsWith("before")) controller.abort();
      else h.agent.onSetModel = () => controller.abort();
      const prompted = vi.fn();
      h.agent.onPrompt = async () => {
        prompted();
        return "end_turn";
      };
      await expect(
        h.client.generateOnce({
          model: "gemini:auto",
          system: "s",
          prompt: "p",
          cwd: root,
          signal: controller.signal,
        }),
      ).rejects.toThrow("generation was stopped.");
      expect(prompted).not.toHaveBeenCalled();
      expect(h.agent.requests.map(({ method }) => method)).toContain("session/new");
      expect(h.agent.requests.map(({ method }) => method)).not.toContain("session/prompt");
    },
  );
});

describe("AcpAgentClient native tools", () => {
  const SHELL = "run_shell_command-1765700000000-1";
  const PERMISSION_OPTIONS = [
    { optionId: "proceed_once", name: "Once", kind: "allow_once" },
    { optionId: "cancel", name: "Cancel", kind: "reject_once" },
  ];

  /** Runs one turn of a person's agent with this script and waits for its end. */
  async function runTurn(
    h: Harness,
    script: FakeAcpAgent["onPrompt"],
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    h.agent.onPrompt = script;
    const threadId = await startThread(h, overrides);
    await h.client.request("turn/start", turnStart(threadId, "Go", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    return threadId;
  }

  it("reports one of the agent's own tool calls and its result as two linked items", async () => {
    const h = await harness();
    const threadId = await runTurn(h, async (context) => {
      await context.update(
        toolCallStarted(SHELL, {
          title: "ls -la",
          kind: "execute",
          rawInput: { command: "ls -la", description: "List files" },
        }),
      );
      await context.update(
        toolCallChanged(SHELL, { status: "completed", content: [toolCallText("file-a\nfile-b")] }),
      );
      await context.update(textChunk("Two files."));
      return "end_turn";
    });
    // In the order they happened: the call, its result, then the answer.
    expect(completedItems(h)).toEqual([
      {
        threadId,
        turnId: "turn-1",
        item: {
          type: "toolCall",
          id: SHELL,
          name: "ls -la",
          nameIsTitle: true,
          input: { command: "ls -la", description: "List files" },
          kind: "execute",
        },
      },
      {
        threadId,
        turnId: "turn-1",
        item: {
          type: "toolResult",
          id: `${SHELL}:result`,
          callId: SHELL,
          name: "ls -la",
          output: "file-a\nfile-b",
          isError: false,
        },
      },
      {
        threadId,
        turnId: "turn-1",
        item: { id: "turn-1:assistant", type: "agentMessage", text: "Two files." },
      },
    ]);
    expect(completion(h, "turn-1")?.params).toMatchObject({ turn: { status: "completed" } });
  });

  it("records an agent that sends no raw input by its title, kind and files", async () => {
    const h = await harness();
    const file = join(root, "notes.md");
    await runTurn(h, async (context) => {
      await context.update(
        toolCallStarted("replace-1765700000000-2", {
          title: "Edit notes.md",
          kind: "edit",
          locations: [{ path: file }],
          content: [],
        }),
      );
      await context.update(
        toolCallChanged("replace-1765700000000-2", {
          status: "completed",
          content: [{ type: "diff", path: file, oldText: "milk", newText: "oat milk" }],
        }),
      );
      return "end_turn";
    });
    expect(toolItems(h)).toEqual([
      {
        type: "toolCall",
        id: "replace-1765700000000-2",
        name: "Edit notes.md",
        nameIsTitle: true,
        input: { title: "Edit notes.md", kind: "edit", locations: [{ path: file }] },
        inputIsDescription: true,
      },
      {
        type: "toolResult",
        id: "replace-1765700000000-2:result",
        callId: "replace-1765700000000-2",
        name: "Edit notes.md",
        output: `[diff ${file}]\n--- before\nmilk\n+++ after\noat milk`,
        isError: false,
      },
    ]);
  });

  it("waits for the input of a call that is still pending, and names it as the agent does", async () => {
    const h = await harness();
    await runTurn(h, async (context) => {
      // The input is still streaming: nothing to record yet.
      await context.update(
        toolCallStarted("call_1", {
          name: "bash",
          title: "Run a command",
          kind: "execute",
          status: "pending",
          rawInput: {},
        }),
      );
      await context.update(
        toolCallChanged("call_1", {
          status: "in_progress",
          title: "npm test",
          rawInput: { command: "npm test" },
        }),
      );
      // No content: the raw output is the result.
      await context.update(
        toolCallChanged("call_1", {
          status: "completed",
          rawOutput: { exitCode: 0, stdout: "12 passed\n" },
        }),
      );
      return "end_turn";
    });
    expect(toolItems(h)).toEqual([
      {
        type: "toolCall",
        id: "call_1",
        name: "bash",
        input: { command: "npm test" },
        kind: "execute",
      },
      {
        type: "toolResult",
        id: "call_1:result",
        callId: "call_1",
        name: "bash",
        output: '{"exitCode":0,"stdout":"12 passed\n"}',
        isError: false,
      },
    ]);
  });

  it("names a call that asked for permission by what the request said of it", async () => {
    const h = await harness();
    const file = join(root, "notes.md");
    const call = "write_file-1765700000000-1";
    let permission: unknown;
    await runTurn(h, async (context) => {
      // Antigravity asks first, and tells of the call itself only when it ends.
      permission = await context.requestPermission(PERMISSION_OPTIONS, {
        toolCallId: call,
        title: "Write notes.md",
        kind: "edit",
        status: "pending",
        locations: [{ path: file }],
      });
      await context.update(
        toolCallChanged(call, {
          status: "completed",
          content: [{ type: "diff", path: file, oldText: null, newText: "remember the milk" }],
        }),
      );
      return "end_turn";
    });
    expect(permission).toEqual({ outcome: { outcome: "selected", optionId: "proceed_once" } });
    expect(toolItems(h)).toEqual([
      {
        type: "toolCall",
        id: call,
        name: "Write notes.md",
        nameIsTitle: true,
        input: { title: "Write notes.md", kind: "edit", locations: [{ path: file }] },
        inputIsDescription: true,
      },
      {
        type: "toolResult",
        id: `${call}:result`,
        callId: call,
        name: "Write notes.md",
        output: `[diff ${file}]\n+++ after\nremember the milk`,
        isError: false,
      },
    ]);
  });

  it("records a call the agent tells of only when it ends", async () => {
    const h = await harness();
    await runTurn(h, async (context) => {
      await context.update(
        toolCallChanged("call_9", {
          status: "completed",
          title: "Search the web",
          kind: "fetch",
          rawInput: { query: "bastion memory" },
          content: [toolCallText("3 results")],
        }),
      );
      return "end_turn";
    });
    expect(toolItems(h)).toEqual([
      {
        type: "toolCall",
        id: "call_9",
        name: "Search the web",
        nameIsTitle: true,
        input: { query: "bastion memory" },
        kind: "fetch",
      },
      {
        type: "toolResult",
        id: "call_9:result",
        callId: "call_9",
        name: "Search the web",
        output: "3 results",
        isError: false,
      },
    ]);
  });

  it("reports a failing tool as an error result with its error text", async () => {
    const h = await harness();
    await runTurn(h, async (context) => {
      await context.update(toolCallStarted(SHELL, { title: "ls missing", kind: "execute" }));
      await context.update(
        toolCallChanged(SHELL, {
          status: "failed",
          content: [toolCallText("ls: cannot access 'missing': No such file or directory")],
        }),
      );
      return "end_turn";
    });
    expect(toolItems(h)[1]).toEqual({
      type: "toolResult",
      id: `${SHELL}:result`,
      callId: SHELL,
      name: "ls missing",
      output: "ls: cannot access 'missing': No such file or directory",
      isError: true,
    });
  });

  it("passes a 300,000-character output through in full", async () => {
    const h = await harness();
    const output = `${"a line of the log with words\n".repeat(11_000)}last line`;
    expect(output.length).toBeGreaterThan(300_000);
    await runTurn(h, async (context) => {
      await context.update(toolCallStarted(SHELL, { title: "cat build.log", kind: "execute" }));
      await context.update(
        toolCallChanged(SHELL, { status: "completed", content: [toolCallText(output)] }),
      );
      return "end_turn";
    });
    const result = toolItems(h)[1] as { output: string; isError: boolean };
    expect(result.output).toBe(output);
    expect(result.isError).toBe(false);
  });

  it("keeps an image a tool returns as a placeholder, never as its data", async () => {
    const h = await harness();
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ".repeat(60);
    await runTurn(h, async (context) => {
      await context.update(toolCallStarted("call_1", { title: "Take a screenshot" }));
      await context.update(
        toolCallChanged("call_1", {
          status: "completed",
          content: [
            toolCallText("Screenshot taken."),
            { type: "content", content: { type: "image", data, mimeType: "image/png" } },
          ],
        }),
      );
      return "end_turn";
    });
    expect(toolItems(h)[1]).toMatchObject({
      output: "Screenshot taken.\n[image image/png]",
      isError: false,
    });
    expect(JSON.stringify(h.notifications)).not.toContain(data.slice(0, 40));
  });

  it("reports each call and each result once, whatever the agent repeats", async () => {
    const h = await harness();
    await runTurn(h, async (context) => {
      await context.update(toolCallStarted(SHELL, { title: "npm test", kind: "execute" }));
      // Progress while it runs, then its end, told twice.
      await context.update(
        toolCallChanged(SHELL, { status: "in_progress", content: [toolCallText("1 of 12")] }),
      );
      await context.update(
        toolCallChanged(SHELL, { status: "completed", content: [toolCallText("12 passed")] }),
      );
      await context.update(
        toolCallChanged(SHELL, { status: "completed", content: [toolCallText("12 passed")] }),
      );
      await context.update(
        toolCallStarted(SHELL, { title: "npm test", kind: "execute", status: "completed" }),
      );
      return "end_turn";
    });
    expect(toolItems(h)).toEqual([
      {
        type: "toolCall",
        id: SHELL,
        name: "npm test",
        nameIsTitle: true,
        input: { title: "npm test", kind: "execute" },
        inputIsDescription: true,
      },
      {
        type: "toolResult",
        id: `${SHELL}:result`,
        callId: SHELL,
        name: "npm test",
        output: "12 passed",
        isError: false,
      },
    ]);
  });

  it("does not report Bastion's own tools, which reach it through item/tool/call", async () => {
    const h = await harness();
    h.client.on("request", (request) => {
      if (request.method === "item/tool/call") {
        h.client.respond(request.id, {
          success: true,
          contentItems: [{ type: "inputText", text: "Sent." }],
        });
      }
      if (request.method === "item/tool/requestUserInput") {
        h.client.respond(request.id, { answers: { "question-0": { answers: ["B"] } } });
      }
    });
    await runTurn(h, async (context) => {
      // Antigravity: the call's id starts with the name its model called; the title is the input.
      const send = "mcp_bastion_openbot__send_message-1765700000000-1";
      await context.update(toolCallStarted(send, { title: '{"text":"hi"}', kind: "other" }));
      await context.callTool("openbot__send_message", { text: "hi" });
      await context.update(
        toolCallChanged(send, { status: "completed", content: [toolCallText("Sent.")] }),
      );
      // Grok Build: the name may come only in the title.
      await context.update(toolCallStarted("call_7", { title: "bastion__openbot_browser__open" }));
      await context.update(
        toolCallChanged("call_7", { status: "failed", content: [toolCallText("No page.")] }),
      );
      // The question tool Bastion serves: the prompt records the question and the answer.
      const ask = "mcp_bastion_ask_user-1765700000000-2";
      await context.update(toolCallStarted(ask, { title: "Which one?", status: "pending" }));
      await context.callTool("ask_user", { question: "Which one?" });
      await context.update(
        toolCallChanged(ask, { status: "completed", content: [toolCallText("B")] }),
      );
      // Asked for, never run: not reported at the end of the turn either.
      await context.update(
        toolCallStarted("mcp_bastion_openbot_browser__open-1765700000000-3", {
          title: "{}",
          status: "pending",
        }),
      );
      // One of the agent's own is still reported, also when its command mentions such a tool.
      const grep = "run_shell_command-1765700000000-4";
      await context.update(
        toolCallStarted(grep, { title: "grep -rn ask_user src", kind: "execute" }),
      );
      await context.update(
        toolCallChanged(grep, { status: "completed", content: [toolCallText("src/a.ts:3")] }),
      );
      return "end_turn";
    });
    expect(toolItems(h).map((item) => item.id)).toEqual([
      "run_shell_command-1765700000000-4",
      "run_shell_command-1765700000000-4:result",
    ]);
    // Bastion's own tools went the way they are recorded.
    expect(h.requests.map((request) => request.method)).toEqual([
      "item/tool/call",
      "item/tool/requestUserInput",
    ]);
  });

  it("tells a call to the question tool by its bare name", async () => {
    const h = await harness();
    await runTurn(h, async (context) => {
      for (const [id, fields] of [
        ["call_1", { name: "ask_user", title: "Which one?" }],
        ["call_2", { title: "ask_user" }],
        ["ask_user-1765700000000-3", { title: "Which one?" }],
      ] as const) {
        await context.update(toolCallStarted(id, fields));
        await context.update(
          toolCallChanged(id, { status: "completed", content: [toolCallText("B")] }),
        );
      }
      return "end_turn";
    });
    expect(toolItems(h)).toEqual([]);
  });

  it("reports a search, a file or another server's tool named like one of Bastion's", async () => {
    const h = await harness();
    const calls = [
      ["grep_search-1765700000000-1", { title: "'ask_user' within src", kind: "search" }],
      ["read_file-1765700000000-2", { title: "openbot__send_message.md", kind: "read" }],
      ["run_shell_command-1765700000000-3", { title: "./ask_user.sh", kind: "execute" }],
      ["call_4", { title: "grep -rn ask_user src" }],
      ["mcp_helpdesk_ask_user-1765700000000-5", { title: "{}", kind: "other" }],
      ["call_6", { name: "mcp_bastion_tools_lookup", title: "Lookup" }],
    ] as const;
    await runTurn(h, async (context) => {
      for (const [id, fields] of calls) {
        await context.update(toolCallStarted(id, fields));
        await context.update(
          toolCallChanged(id, { status: "completed", content: [toolCallText("found")] }),
        );
      }
      return "end_turn";
    });
    expect(toolItems(h).map((item) => item.id)).toEqual(
      calls.flatMap(([id]) => [id, `${id}:result`]),
    );
  });

  it("gives a reported call its result whatever its later title says", async () => {
    const h = await harness();
    await runTurn(h, async (context) => {
      await context.update(toolCallStarted("call_1", { title: "Run command" }));
      await context.update(toolCallChanged("call_1", { title: "ask_user" }));
      await context.update(
        toolCallChanged("call_1", { status: "completed", content: [toolCallText("done")] }),
      );
      return "end_turn";
    });
    expect(toolItems(h).map((item) => item.id)).toEqual(["call_1", "call_1:result"]);
  });

  it("makes no call of an update that only says how an unknown one ended", async () => {
    const h = await harness();
    await runTurn(h, async (context) => {
      await context.update(
        toolCallChanged("call_9", { status: "completed", content: [toolCallText("orphan")] }),
      );
      return "end_turn";
    });
    expect(toolItems(h)).toEqual([]);
  });

  it("does not take the late end of an earlier turn's call for the next turn's", async () => {
    const h = await harness();
    const own = "call_own";
    h.agent.onPrompt = async (context) => {
      if (context.text.includes("Wait")) {
        await context.update(toolCallStarted(SHELL, { title: "sleep 600", kind: "execute" }));
        // One of Bastion's own, known only by its title.
        await context.update(toolCallStarted(own, { title: "openbot__send_message" }));
        await context.cancelled;
        return "cancelled";
      }
      // They end only now, with words that would describe a call of this turn.
      await context.update(
        toolCallChanged(SHELL, {
          title: "sleep 600",
          kind: "execute",
          status: "failed",
          content: [toolCallText("Command was cancelled")],
        }),
      );
      await context.update(
        toolCallChanged(own, {
          kind: "other",
          status: "completed",
          content: [toolCallText("Sent.")],
        }),
      );
      if (context.text.includes("Again")) {
        // The same id announced anew is a call of this turn.
        await context.update(toolCallStarted(SHELL, { title: "pwd", kind: "execute" }));
        await context.update(
          toolCallChanged(SHELL, { status: "completed", content: [toolCallText("/w")] }),
        );
      }
      return "end_turn";
    };
    const threadId = await startThread(h);
    await h.client.request("turn/start", turnStart(threadId, "Wait", "turn-1"));
    await waitFor(() => toolItems(h).length === 1);
    await h.client.request("turn/interrupt", { threadId, turnId: "turn-1" });
    await waitFor(() => Boolean(completion(h, "turn-1")));
    await h.client.request("turn/start", turnStart(threadId, "Next", "turn-2"));
    await waitFor(() => Boolean(completion(h, "turn-2")));
    expect(toolItems(h).map((item) => item.id)).toEqual([SHELL]);

    await h.client.request("turn/start", turnStart(threadId, "Again", "turn-3"));
    await waitFor(() => Boolean(completion(h, "turn-3")));
    expect(
      completedItems(h)
        .filter(({ turnId, item }) => turnId === "turn-3" && item.type !== "agentMessage")
        .map(({ item }) => item.output ?? item.name),
    ).toEqual(["pwd", "/w"]);
  });

  it("does not take the late end of a call it saw replayed for news", async () => {
    const agent = new FakeAcpAgent();
    const first = await harness({ agent });
    const threadId = await runTurn(first, async (context) => {
      await context.update(toolCallStarted(SHELL, { title: "sleep 600", kind: "execute" }));
      return "end_turn";
    });
    await first.client.stop();
    const second = await harness({ agent });
    await second.client.request("thread/resume", { threadId, ...startParams() });
    agent.onPrompt = async (context) => {
      await context.update(
        toolCallChanged(SHELL, {
          title: "sleep 600",
          status: "completed",
          content: [toolCallText("slept")],
        }),
      );
      return "end_turn";
    };
    await second.client.request("turn/start", turnStart(threadId, "Next", "turn-2"));
    await waitFor(() => Boolean(completion(second, "turn-2")));
    expect(toolItems(second)).toEqual([]);
  });

  it("does not take the late end of an earlier call for news after a resume without a replay", async () => {
    const agent = new FakeAcpAgent();
    // It resumes a session without replaying it, and takes no tools: each resume opens it again.
    agent.initialize = {
      agentCapabilities: {
        loadSession: false,
        sessionCapabilities: { resume: {}, close: {} },
        mcpCapabilities: { http: false, sse: false },
      },
    };
    const h = await harness({ agent, profile: { ...PROFILE, httpMcpWithoutCapability: false } });
    const threadId = await runTurn(h, async (context) => {
      await context.update(toolCallStarted(SHELL, { title: "sleep 600", kind: "execute" }));
      return "end_turn";
    });
    expect(toolItems(h).map((item) => item.id)).toEqual([SHELL]);
    await h.client.request("thread/resume", { threadId, ...startParams() });
    expect(agent.requests.map((request) => request.method)).toContain("session/resume");
    agent.onPrompt = async (context) => {
      await context.update(
        toolCallChanged(SHELL, {
          title: "sleep 600",
          status: "completed",
          content: [toolCallText("slept")],
        }),
      );
      return "end_turn";
    };
    await h.client.request("turn/start", turnStart(threadId, "Next", "turn-2"));
    await waitFor(() => Boolean(completion(h, "turn-2")));
    expect(toolItems(h).map((item) => item.id)).toEqual([SHELL]);
  });

  it("answers a permission and ends the turn although recording a tool call fails", async () => {
    const h = await harness();
    const diagnostics: string[] = [];
    h.client.on("diagnostic", (message) => diagnostics.push(message));
    h.client.on("notification", (notification) => {
      const { item } = (notification.params ?? {}) as { item?: { type: string } };
      if (item?.type === "toolCall") throw new Error("private words");
    });
    let answer: unknown;
    await runTurn(h, async (context) => {
      const waiting = { title: "ls", kind: "execute", status: "pending" } as const;
      await context.update(toolCallStarted(SHELL, waiting));
      await context.update(toolCallStarted("read_file-1765700000000-2", waiting));
      answer = await context.requestPermission(PERMISSION_OPTIONS, {
        toolCallId: SHELL,
        title: "ls",
        status: "in_progress",
      });
      return "end_turn";
    });
    expect(answer).toEqual({ outcome: { outcome: "selected", optionId: "proceed_once" } });
    expect(completion(h, "turn-1")?.params).toMatchObject({ turn: { status: "completed" } });
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics.join()).not.toContain("private words");
  });

  it("reports nothing for a research child or a workflow step, one-turn session or not", async () => {
    for (const profile of [
      { toolProfile: "research-child" },
      { toolProfile: "workflow-step" },
      { toolProfile: "research-child", ephemeral: true },
      { toolProfile: "workflow-step", ephemeral: true },
      { ephemeral: true },
    ]) {
      const h = await harness();
      const threadId = await runTurn(
        h,
        async (context) => {
          await context.update(toolCallStarted(SHELL, { title: "ls", kind: "execute" }));
          await context.update(
            toolCallChanged(SHELL, { status: "completed", content: [toolCallText("file-a")] }),
          );
          // Still waiting when the turn ends.
          await context.update(
            toolCallStarted("read_file-1765700000000-2", {
              title: "Read a.md",
              kind: "read",
              status: "pending",
            }),
          );
          await context.update(textChunk("Done."));
          return "end_turn";
        },
        profile,
      );
      expect(completedItems(h)).toEqual([
        {
          threadId,
          turnId: "turn-1",
          item: { id: "turn-1:assistant", type: "agentMessage", text: "Done." },
        },
      ]);
    }
  });

  it("reports nothing while session/load replays a history", async () => {
    const agent = new FakeAcpAgent();
    const first = await harness({ agent });
    const threadId = await runTurn(first, async (context) => {
      await context.update(toolCallStarted(SHELL, { title: "ls", kind: "execute" }));
      await context.update(
        toolCallChanged(SHELL, { status: "completed", content: [toolCallText("file-a")] }),
      );
      await context.update(textChunk("One file."));
      return "end_turn";
    });
    expect(toolItems(first).map((item) => item.id)).toEqual([SHELL, `${SHELL}:result`]);
    await first.client.stop();

    // After a restart the agent replays the conversation, tool calls included: history, not news.
    const second = await harness({ agent });
    expect(agent.sessions.get(threadId)?.history.map((update) => update.sessionUpdate)).toEqual([
      "user_message_chunk",
      "tool_call",
      "tool_call_update",
      "agent_message_chunk",
    ]);
    await second.client.request("thread/read", { threadId, includeTurns: true });
    await second.client.request("thread/resume", { threadId, ...startParams() });
    expect(agent.requests.filter((request) => request.method === "session/load")).toHaveLength(2);
    expect(completedItems(second)).toEqual([]);

    // A tool call of the next turn is reported as usual.
    const next = "run_shell_command-1765700000000-9";
    agent.onPrompt = async (context) => {
      await context.update(toolCallStarted(next, { title: "pwd", kind: "execute" }));
      await context.update(
        toolCallChanged(next, { status: "completed", content: [toolCallText(root)] }),
      );
      return "end_turn";
    };
    await second.client.request("turn/start", turnStart(threadId, "Where", "turn-2"));
    await waitFor(() => Boolean(completion(second, "turn-2")));
    expect(toolItems(second).map((item) => item.id)).toEqual([next, `${next}:result`]);
  });

  it("leaves a call without a result when the turn is interrupted", async () => {
    const h = await harness();
    h.agent.onPrompt = async (context) => {
      await context.update(toolCallStarted(SHELL, { title: "sleep 600", kind: "execute" }));
      // Announced, and still waiting for its turn to run.
      await context.update(
        toolCallStarted("read_file-1765700000000-2", {
          title: "Read notes.md",
          kind: "read",
          status: "pending",
        }),
      );
      await context.cancelled;
      return "cancelled";
    };
    const threadId = await startThread(h);
    await h.client.request("turn/start", turnStart(threadId, "Wait", "turn-1"));
    await waitFor(() => toolItems(h).length === 1);
    await h.client.request("turn/interrupt", { threadId, turnId: "turn-1" });
    await waitFor(() => Boolean(completion(h, "turn-1")));
    expect(completion(h, "turn-1")?.params).toMatchObject({ turn: { status: "interrupted" } });
    // The running call as soon as it ran, the waiting one when the turn ended; no result.
    expect(completedItems(h).map((params) => params.item)).toEqual([
      {
        type: "toolCall",
        id: SHELL,
        name: "sleep 600",
        nameIsTitle: true,
        input: { title: "sleep 600", kind: "execute" },
        inputIsDescription: true,
      },
      {
        type: "toolCall",
        id: "read_file-1765700000000-2",
        name: "Read notes.md",
        nameIsTitle: true,
        input: { title: "Read notes.md", kind: "read" },
        inputIsDescription: true,
      },
      { id: "turn-1:assistant", type: "agentMessage", text: "" },
    ]);
  });

  it("ignores tool call updates that are not what ACP documents", async () => {
    const h = await harness();
    await runTurn(h, async (context) => {
      await context.update({ sessionUpdate: "tool_call_update" } as never);
      await context.update({ sessionUpdate: "tool_call_update", toolCallId: 7 } as never);
      await context.update({
        sessionUpdate: "tool_call",
        toolCallId: "",
        title: "No id",
        status: "completed",
      } as never);
      await context.update(textChunk("Fine."));
      return "end_turn";
    });
    expect(completedItems(h).map((params) => params.item)).toEqual([
      { id: "turn-1:assistant", type: "agentMessage", text: "Fine." },
    ]);
    expect(completion(h, "turn-1")?.params).toMatchObject({ turn: { status: "completed" } });
  });
});

describe("AcpAgentClient stored tools", () => {
  const LS = "run_shell_command-1765700000000-1";
  const EARLIER = { current: false };
  const CURRENT = { current: true };

  /** An agent that has a session from before this process, with this history. */
  function agentWith(history: FakeSession["history"]) {
    const agent = new FakeAcpAgent();
    agent.sessions.set("old", {
      id: "old",
      cwd: root,
      mcpServers: [],
      systemPrompt: null,
      history,
      model: "auto",
    });
    return agent;
  }

  const small = () =>
    agentWith([
      userChunk("List the files"),
      toolCallStarted(LS, { title: "ls", kind: "execute", rawInput: { command: "ls" } }),
      toolCallChanged(LS, { status: "completed", content: [toolCallText("file-a")] }),
      textChunk("One file."),
      userChunk("Thanks"),
      textChunk("You are welcome."),
    ]);

  const SMALL: StoredTurn[] = [
    {
      turnId: "old:turn:0",
      at: null,
      running: false,
      tools: [
        {
          item: {
            type: "toolCall",
            id: LS,
            name: "ls",
            nameIsTitle: true,
            input: { command: "ls" },
            kind: "execute",
          },
          at: null,
        },
        {
          item: {
            type: "toolResult",
            id: `${LS}:result`,
            callId: LS,
            name: "ls",
            output: "file-a",
            isError: false,
          },
          at: null,
        },
      ],
    },
    { turnId: "old:turn:1", at: null, running: false, tools: [] },
  ];

  function turnsOf(reading: StoredToolsReading): StoredTurn[] {
    if (reading.state !== "read") throw new Error(`Not read: ${reading.state}`);
    return reading.turns;
  }

  const methods = (agent: FakeAcpAgent) => agent.requests.map((request) => request.method);

  it("reads an earlier session without tools, a config, a prompt or a word to anyone", async () => {
    const agent = small();
    const h = await harness({ agent });
    const models = await h.client.request("model/list", {});
    await expect(h.client.readStoredTools("old", EARLIER)).resolves.toEqual({
      state: "read",
      turns: SMALL,
    });
    expect(methods(agent)).toEqual(["initialize", "session/load"]);
    expect(agent.requests.at(-1)?.params).toEqual({
      sessionId: "old",
      cwd: homedir(),
      mcpServers: [],
    });
    expect(h.notifications).toEqual([]);
    expect(h.requests).toEqual([]);
    expect(await h.client.request("model/list", {})).toEqual(models);
    // It left no open thread behind: a read of the conversation loads it as it always did.
    await h.client.request("thread/read", { threadId: "old" });
    expect(methods(agent).filter((method) => method === "session/load")).toHaveLength(2);
  });

  it("gives of the current session only what an opening replayed, once", async () => {
    const agent = small();
    const h = await harness({ agent });
    await expect(h.client.readStoredTools("old", CURRENT)).resolves.toEqual({ state: "later" });
    expect(methods(agent)).toEqual(["initialize"]);

    await h.client.request("thread/resume", { threadId: "old", ...startParams() });
    await expect(h.client.readStoredTools("old", CURRENT)).resolves.toEqual({
      state: "read",
      turns: SMALL,
    });
    await expect(h.client.readStoredTools("old", CURRENT)).resolves.toEqual({ state: "later" });
    // Nor is an open session loaded again as an earlier one: it would lose its tools.
    await expect(h.client.readStoredTools("old", EARLIER)).resolves.toEqual({ state: "later" });
    expect(methods(agent).filter((method) => method === "session/load")).toHaveLength(1);
  });

  it("leaves the conversation on screen as it is without the tools", async () => {
    const agent = small();
    const h = await harness({ agent });
    const read = await h.client.request("thread/read", { threadId: "old" });
    expect(read).toEqual({
      thread: {
        id: "old",
        turns: [
          ["old:turn:0", "List the files", "One file."],
          ["old:turn:1", "Thanks", "You are welcome."],
        ].map(([id, asked, answered]) => ({
          id,
          status: "completed",
          items: [
            { id, type: "userMessage", clientId: null, content: [{ type: "text", text: asked }] },
            { id: `${id}:assistant`, type: "agentMessage", text: answered },
          ],
        })),
      },
    });
    // The reading was an opening too, and gives its tools.
    expect(turnsOf(await h.client.readStoredTools("old", CURRENT))).toEqual(SMALL);
    expect(await h.client.request("thread/read", { threadId: "old" })).toEqual(read);
  });

  it("lets go of what nobody read after ten minutes", async () => {
    const h = await harness({ agent: small() });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await h.client.request("thread/read", { threadId: "old" });
      vi.advanceTimersByTime(10 * 60_000 - 1);
      expect((await h.client.readStoredTools("old", CURRENT)).state).toBe("read");
      await h.client.request("thread/resume", { threadId: "old", ...startParams() });
      vi.advanceTimersByTime(10 * 60_000);
      expect(await h.client.readStoredTools("old", CURRENT)).toEqual({ state: "later" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives nothing of a thread that was forgotten, nor of a step's session", async () => {
    const h = await harness({ agent: small() });
    await h.client.request("thread/read", { threadId: "old" });
    await h.client.forgetThread("old");
    await expect(h.client.readStoredTools("old", CURRENT)).resolves.toEqual({ state: "later" });
    await h.client.request("thread/resume", {
      threadId: "old",
      ...startParams({ toolProfile: "workflow-step" }),
    });
    await expect(h.client.readStoredTools("old", CURRENT)).resolves.toEqual({ state: "later" });
  });

  it("answers later for an agent that replays nothing", async () => {
    const agent = small();
    agent.initialize = {
      agentCapabilities: { loadSession: false, sessionCapabilities: { resume: {} } },
    };
    const h = await harness({ agent });
    await expect(h.client.readStoredTools("old", EARLIER)).resolves.toEqual({ state: "later" });
    await h.client.request("thread/resume", { threadId: "old", ...startParams() });
    await expect(h.client.readStoredTools("old", CURRENT)).resolves.toEqual({ state: "later" });
    expect(methods(agent)).toContain("session/resume");
    expect(methods(agent)).not.toContain("session/load");

    const silent = await harness({ agent: agentWith([]) });
    await expect(silent.client.readStoredTools("old", EARLIER)).resolves.toEqual({
      state: "later",
    });
    await silent.client.stop();
    await expect(silent.client.readStoredTools("old", EARLIER)).resolves.toEqual({
      state: "later",
    });
  });

  it("tells a session that is gone from an error, and reports neither to the person", async () => {
    const agent = new FakeAcpAgent();
    const h = await harness({ agent });
    await expect(h.client.readStoredTools("old", EARLIER)).resolves.toEqual({ state: "gone" });
    agent.missingSession = { code: -32000, message: "Authentication required" };
    await expect(h.client.readStoredTools("old", EARLIER)).rejects.toThrow(
      "Authentication required",
    );
    expect(h.notifications).toEqual([]);
    // Nothing is left under way that an opening would wait for.
    agent.sessions.set("old", small().sessions.get("old") as FakeSession);
    expect(turnsOf(await h.client.readStoredTools("old", EARLIER))).toEqual(SMALL);
  });

  it("names each turn as live capture does, and keeps a call the turn cut off without a result", async () => {
    const agent = new FakeAcpAgent();
    const first = await harness({ agent });
    agent.onPrompt = async (context) => {
      await context.update(toolCallStarted(LS, { title: "sleep 600", kind: "execute" }));
      await context.update(
        toolCallStarted("read_file-2", { title: "Read a.md", kind: "read", status: "pending" }),
      );
      if (!context.text.endsWith("One")) return "end_turn";
      await context.cancelled;
      return "cancelled";
    };
    const threadId = await startThread(first);
    await first.client.request("turn/start", turnStart(threadId, "One", "delivery-1"));
    await waitFor(() => toolItems(first).length === 1);
    await first.client.request("turn/interrupt", { threadId, turnId: "delivery-1" });
    await waitFor(() => Boolean(completion(first, "delivery-1")));
    // The agent gives the same ids again in its next turn.
    await first.client.request("turn/start", turnStart(threadId, "Two", "delivery-2"));
    await waitFor(() => Boolean(completion(first, "delivery-2")));
    const live = completedItems(first).filter(({ item }) => item.type === "toolCall");
    expect(live).toHaveLength(4);
    await first.client.stop();

    const second = await harness({ agent });
    const turns = turnsOf(await second.client.readStoredTools(threadId, EARLIER));
    expect(turns.map(({ turnId }) => turnId)).toEqual(["delivery-1", "delivery-2"]);
    expect(
      turns.flatMap(({ turnId, tools }) => tools.map(({ item }) => ({ threadId, turnId, item }))),
    ).toEqual(live);
    expect(agent.requests.at(-1)).toMatchObject({ method: "session/load", params: { cwd: root } });
  });

  it("keeps a late end with the call it belongs to, and no update that does not say what ran", async () => {
    const h = await harness({
      agent: agentWith([
        toolCallStarted("before", { title: "No turn yet" }),
        userChunk("Start"),
        toolCallStarted(LS, { title: "sleep 600", kind: "execute" }),
        toolCallChanged("unknown", { status: "completed", content: [toolCallText("orphan")] }),
        { sessionUpdate: "tool_call_update", toolCallId: 7 } as never,
        userChunk("Next"),
        toolCallChanged(LS, { status: "failed", content: [toolCallText("killed")] }),
        toolCallChanged(LS, { status: "completed", content: [toolCallText("again")] }),
      ]),
    });
    const [first, second] = turnsOf(await h.client.readStoredTools("old", EARLIER));
    expect(first.tools.map(({ item }) => item)).toMatchObject([
      { type: "toolCall", id: LS },
      { type: "toolResult", callId: LS, output: "killed", isError: true },
    ]);
    expect(second.tools).toEqual([]);
  });

  it("keeps a placeholder of an image and a long output whole", async () => {
    const data = Buffer.alloc(3_000, 7).toString("base64");
    const long = "x".repeat(300_000);
    const h = await harness({
      agent: agentWith([
        userChunk("Look"),
        toolCallStarted("shot", {
          title: "screenshot",
          status: "completed",
          content: [{ type: "content", content: { type: "image", mimeType: "image/png", data } }],
        }),
        toolCallStarted("cat", {
          title: "cat",
          status: "completed",
          content: [toolCallText(long)],
        }),
      ]),
    });
    const [{ tools }] = turnsOf(await h.client.readStoredTools("old", EARLIER));
    const outputs = tools.flatMap(({ item }) => (item.type === "toolResult" ? [item.output] : []));
    expect(outputs[0]).toMatch(/image/);
    expect(outputs[0]).not.toContain(data.slice(0, 50));
    expect(outputs[1]).toBe(long);
  });

  it("names Bastion's own tools in every form an agent gives them, and no other tool", async () => {
    const ask = { namespace: null, tool: "ask_user" };
    const send = { namespace: "openbot", tool: "send_message" };
    const cases = [
      ["mcp_bastion_openbot__send_message-1765700000000-1", { title: "{}", kind: "other" }, send],
      ["mcp_bastion-app_openbot__send_message-1765700000000-2", { title: "{}" }, send],
      ["mcp_bastion-app-2_ask_user-1765700000000-3", { title: "Which one?" }, ask],
      ["c4", { title: "bastion__openbot__send_message" }, send],
      ["c5", { title: "openbot__send_message (bastion MCP Server)" }, send],
      ["c6", { title: "ask_user (bastion-app MCP Server)", kind: "other" }, ask],
      ["c7", { name: "mcp__bastion__ask_user", title: "Which one?" }, ask],
      ["c8", { title: "ask_user: which one?" }, ask],
      ...[
        OPENBOT_BROWSER_NAMESPACE,
        OPENBOT_RESEARCH_NAMESPACE,
        BASTION_CONNECTIONS_NAMESPACE,
        BASTION_MEMORY_NAMESPACE,
        BASTION_NOTEBOOK_NAMESPACE,
        BASTION_SETUP_NAMESPACE,
      ].map(
        (namespace) =>
          [
            `mcp_bastion_${namespace}__do_it-1-1`,
            { title: "{}" },
            { namespace, tool: "do_it" },
          ] as const,
      ),
      ["mcp_helpdesk_ask_user-1765700000000-5", { title: "{}", kind: "other" }, undefined],
      ["c10", { title: "grep -rn openbot__send_message src", kind: "execute" }, undefined],
      ["c11", { title: "openbot__send_message.md", kind: "read" }, undefined],
      ["c12", { title: "lookup (bastion MCP Server)" }, undefined],
      ["c13", { name: "mcp_bastion_tools_lookup", title: "openbot__send_message" }, undefined],
    ] as const;
    for (const profile of [PROFILE, { ...PROFILE, mcpToolName: GROK_ACP_PROFILE.mcpToolName }]) {
      const h = await harness({
        profile,
        agent: agentWith([
          userChunk("Go"),
          ...cases.flatMap(([id, fields]) => [
            toolCallStarted(id, { ...fields, status: "pending" }),
            toolCallChanged(id, { status: "completed", content: [toolCallText("ok")] }),
          ]),
        ]),
      });
      const [{ tools }] = turnsOf(await h.client.readStoredTools("old", EARLIER));
      const geminiOnly = /^mcp_bastion(?:-app(?:-2)?)?_/;
      for (const [id, , own] of cases) {
        // Grok never writes Gemini's prefix.
        if (profile !== PROFILE && geminiOnly.test(id)) continue;
        const both = tools.filter(({ item }) => item.id === id || item.id === `${id}:result`);
        expect(both.map((tool) => [id, tool.own])).toEqual([
          [id, own],
          [id, own],
        ]);
      }
    }
  });

  it("never lets an answer that may be secret into the record, however late the tool is named", async () => {
    const h = await harness({
      agent: agentWith([
        userChunk("Go"),
        toolCallStarted("mcp_bastion_ask_user-1-1", { title: "Your password?" }),
        toolCallChanged("mcp_bastion_ask_user-1-1", {
          status: "completed",
          content: [toolCallText("hunter2")],
        }),
        toolCallStarted("c2", { title: "Asking" }),
        toolCallChanged("c2", {
          name: "bastion__ask_user",
          status: "completed",
          content: [toolCallText("hunter3")],
        }),
        toolCallStarted("c3", { title: "bastion_memory__search", status: "completed" }),
        toolCallStarted("c4", { title: "ls", kind: "execute", status: "completed" }),
      ]),
    });
    const events = recoveredEvents(turnsOf(await h.client.readStoredTools("old", EARLIER)), {
      provider: "gemini",
      recorded: [
        { key: "m", kind: "message", at: 1_000, turnId: "old:turn:0", origin: "import" } as never,
      ],
      now: 5_000,
      firstLiveAt: null,
    });
    expect(events.map(({ tool, kind }) => [tool, kind])).toEqual([
      ["ask_user", "tool_call"],
      ["ask_user", "tool_result"],
      ["ask_user", "tool_call"],
      ["ask_user", "tool_result"],
      ["ls", "tool_call"],
      ["ls", "tool_result"],
    ]);
    expect(events.filter(({ text }) => text === "[secret]")).toHaveLength(2);
    expect(JSON.stringify(events)).not.toMatch(/hunter/);
    expect(events.every(({ at, meta }) => at === 1_000 && meta?.approximateTime)).toBe(true);
  });

  it("lets the person go back to a session while it is read, each opening on its own", async () => {
    const agent = small();
    // What the agent says can be held on its way.
    let held: Promise<void> | null = null;
    const connect = agent.transport.bind(agent);
    agent.transport = () => {
      const transport = connect();
      const gate = new TransformStream<Uint8Array, Uint8Array>({
        transform: async (chunk, controller) => {
          await held;
          controller.enqueue(chunk);
        },
      });
      return { ...transport, readable: transport.readable.pipeThrough(gate) };
    };
    const h = await harness({ agent });
    const loads = () => agent.requests.filter((request) => request.method === "session/load");
    let release: () => void = () => undefined;
    held = new Promise((resolve) => {
      release = resolve;
    });
    const reading = h.client.readStoredTools("old", EARLIER);
    // The turn's opening is first in line, and the screen reads the same conversation.
    const resumed = h.client.request("thread/resume", { threadId: "old", ...startParams() });
    const screen = h.client.request<{ thread: { turns: Array<{ id: string; items: unknown[] }> } }>(
      "thread/read",
      {
        threadId: "old",
      },
    );
    await waitFor(() => loads().length === 1);
    // A pause only to see that no second load starts: its updates would mix with the first one's.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(loads()).toHaveLength(1);
    release();
    expect(turnsOf(await reading)).toEqual(SMALL);
    await resumed;
    const { turns } = (await screen).thread;
    expect(turns.map(({ id }) => id)).toEqual(["old:turn:0", "old:turn:1"]);
    // Read, then opened with its tools; reading it for the screen did not take them away.
    expect(
      loads().map(({ params }) => (params as { mcpServers: unknown[] }).mcpServers.length),
    ).toEqual([0, 1]);
    agent.onPrompt = async (context) => {
      await context.listTools();
      return "end_turn";
    };
    await h.client.request("turn/start", turnStart("old", "Go on", "delivery-9"));
    await waitFor(() => Boolean(completion(h, "delivery-9")));
    expect(completion(h, "delivery-9")?.params).toMatchObject({ turn: { status: "completed" } });
  });

  it("makes an opening wait thirty seconds at most for a load made only for old tools", async () => {
    const agent = small();
    const loads = () => agent.requests.filter((request) => request.method === "session/load");
    let wake: () => void = () => undefined;
    agent.loadGate = new Promise((resolve) => {
      wake = resolve;
    });
    const h = await harness({ agent });
    const reading = h.client.readStoredTools("old", EARLIER);
    await waitFor(() => loads().length === 1);
    // Only that load hangs.
    agent.loadGate = null;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const resumed = h.client.request("thread/resume", { threadId: "old", ...startParams() });
      // It reads its ledger first, on the disk. The date is the real one.
      const deadline = Date.now() + 3_000;
      while (vi.getTimerCount() === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(29_999);
      expect(vi.getTimerCount()).toBe(1);
      expect(loads()).toHaveLength(1);
      vi.advanceTimersByTime(1);
      await resumed;
    } finally {
      vi.useRealTimers();
    }
    expect(
      loads().map(({ params }) => (params as { mcpServers: unknown[] }).mcpServers.length),
    ).toEqual([0, 1]);
    // What the agent replayed went to the opening, not to the load that was given up.
    const screen = await h.client.request<{ thread: { turns: Array<{ id: string }> } }>(
      "thread/read",
      { threadId: "old" },
    );
    expect(screen.thread.turns.map(({ id }) => id)).toEqual(["old:turn:0", "old:turn:1"]);
    expect(turnsOf(await h.client.readStoredTools("old", CURRENT))).toEqual(SMALL);

    // The one given up ends after all, with no turn running: it changes nothing.
    wake();
    await expect(reading).resolves.toEqual({ state: "later" });
    expect(await h.client.request("thread/read", { threadId: "old" })).toEqual(screen);
    expect(h.notifications).toEqual([]);
    await h.client.request("turn/start", turnStart("old", "Go on", "delivery-9"));
    await waitFor(() => Boolean(completion(h, "delivery-9")));
    expect(completion(h, "delivery-9")?.params).toMatchObject({ turn: { status: "completed" } });
  });
});

describe("AcpAgentClient memory instructions", () => {
  it.each([
    [
      GEMINI_ACP_PROFILE,
      "Do not save memories elsewhere: do not edit GEMINI.md, knowledge or settings files in Antigravity's own folder (~/.gemini); such changes are refused.",
    ],
    [
      GROK_ACP_PROFILE,
      "Do not save memories elsewhere: do not edit AGENTS.md, memory, skills or settings files in Grok Build's own folder (~/.grok); such changes are refused.",
    ],
  ])(
    "tells $label of Bastion's memory tools only where the session has them",
    async (profile, rest) => {
      const namespace = (name: string) => ({
        type: "namespace",
        name,
        tools: [{ name: "search", inputSchema: { type: "object", properties: {} } }],
      });
      const own = (names: string) =>
        `Your memory is this conversation and Bastion's own ${names} tools.`;
      for (const [tools, memory] of [
        [[namespace("bastion_memory")], own("bastion_memory")],
        [
          [namespace("bastion_memory"), namespace("bastion_notebook")],
          own("bastion_memory and bastion_notebook"),
        ],
        [[namespace("bastion_notebook")], own("bastion_notebook")],
        [AGENT_TOOLS, "Your memory is this conversation."],
      ] as const) {
        const h = await harness({
          profile: {
            ...PROFILE,
            sessionInstructions: profile.sessionInstructions,
          },
        });
        const threadId = await startThread(h, { dynamicTools: tools });
        await h.client.request("turn/start", turnStart(threadId, "Hi", "turn-1"));
        await waitFor(() => Boolean(completion(h, "turn-1")));
        expect(promptTexts(h.agent)[0]).toContain(`\n\n${memory} ${rest}\n`);
      }
    },
  );
});

describe("AcpAgentClient context use", () => {
  type Update = Parameters<Parameters<FakeAcpAgent["onPrompt"]>[0]["update"]>[0];
  let turns = 0;

  /** One turn in which the agent sends these updates; answers with the turn's id. */
  async function turnWith(h: Harness, threadId: string, updates: Update[]): Promise<string> {
    turns += 1;
    const id = `use-turn-${turns}`;
    h.agent.onPrompt = async (context) => {
      for (const update of updates) await context.update(update);
      return "end_turn";
    };
    await h.client.request("turn/start", turnStart(threadId, "Go", id));
    await waitFor(() => Boolean(completion(h, id)));
    // Every update was sent: the fake agent fails the turn on one it cannot send.
    expect(completion(h, id)?.params).toMatchObject({ turn: { status: "completed" } });
    return id;
  }
  const uses = (...used: number[]) => used.map((value) => contextUse(value));
  const compactions = (h: Harness) =>
    completedItems(h).filter(({ item }) => item.type === "contextCompaction");
  const falls = (h: Harness) =>
    compactions(h).map(({ item }) => [item.usedTokens, item.postTokens]);

  it("takes a deep fall for a compaction of the agent, told as inferred", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    const turnId = await turnWith(h, threadId, uses(20_000, 50_000, 9_000, 9_500));
    expect(compactions(h)).toEqual([
      {
        threadId,
        turnId,
        item: {
          type: "contextCompaction",
          id: expect.any(String),
          usedTokens: 50_000,
          postTokens: 9_000,
          inferred: true,
        },
      },
    ]);
    // Bastion's own compaction must never start for this provider.
    expect(h.notifications.map(({ method }) => method)).not.toContain("thread/tokenUsage/updated");
  });

  it("keeps the readings from one turn to the next, across a resume of the open session", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    await turnWith(h, threadId, uses(50_000));
    await h.client.request("thread/resume", { threadId, ...startParams() });
    const turnId = await turnWith(h, threadId, uses(9_000));
    expect(compactions(h).map((params) => params.turnId)).toEqual([turnId]);
  });

  it("tells two falls apart and takes no shallow fall, small context or rise for one", async () => {
    const cases: Array<[number[], number[][]]> = [
      [[50_000, 45_000], []],
      [
        [50_000, 9_000, 60_000, 10_000],
        [
          [50_000, 9_000],
          [60_000, 10_000],
        ],
      ],
      // 60% of the highest is not below it; around that line only the reading below counts, and
      // from there the count begins again.
      [[50_000, 30_000, 31_000, 30_000], []],
      [[50_000, 30_001, 29_999, 30_001, 29_999], [[50_000, 29_999]]],
      // The highest since the last fall, not the one just before.
      [[50_000, 40_000, 29_000], [[50_000, 29_000]]],
      [[7_999, 100], []],
      [[8_000, 100], [[8_000, 100]]],
      [[9_000, 50_000, 100_000], []],
    ];
    for (const [readings, expected] of cases) {
      const h = await harness();
      await turnWith(h, await startThread(h), uses(...readings));
      expect(falls(h), readings.join()).toEqual(expected);
    }
  });

  it("takes a reading of 0 for none", async () => {
    const cases: Array<[number[], number[][]]> = [
      [[50_000, 0], []],
      [[50_000, 0, 50_000, 0, 50_000], []],
      // The next real reading shows the fall, with its own number.
      [[50_000, 0, 20_000], [[50_000, 20_000]]],
      [[0, 50_000, 9_000], [[50_000, 9_000]]],
    ];
    for (const [readings, expected] of cases) {
      const h = await harness();
      await turnWith(h, await startThread(h), uses(...readings));
      expect(falls(h), readings.join()).toEqual(expected);
    }
    // Whatever window it names, it is no reading of it.
    const h = await harness();
    await turnWith(h, await startThread(h), [
      contextUse(50_000),
      contextUse(0, 0),
      contextUse(9_000),
    ]);
    expect(falls(h)).toEqual([[50_000, 9_000]]);
  });

  it("starts again when the context window's size or the model changes", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    await turnWith(h, threadId, [contextUse(50_000, 200_000), contextUse(9_000, 100_000)]);
    expect(compactions(h)).toEqual([]);
    // The new size's readings count from there.
    await turnWith(h, threadId, [contextUse(40_000, 100_000), contextUse(5_000, 100_000)]);
    expect(falls(h)).toEqual([[40_000, 5_000]]);

    await turnWith(h, threadId, [contextUse(80_000, 100_000)]);
    await h.client.request("thread/resume", {
      threadId,
      ...startParams({ model: "gemini:gemini-2.5-pro" }),
    });
    expect(h.agent.sessions.get(threadId)?.model).toBe("gemini-2.5-pro");
    await turnWith(h, threadId, [contextUse(5_000, 100_000)]);
    expect(falls(h)).toHaveLength(1);
  });

  it("infers nothing from a reading that comes while the model is being changed", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    let say: (update: Update) => Promise<void> = async () => undefined;
    h.agent.onPrompt = async (context) => {
      say = context.update;
      await context.update(contextUse(50_000));
      return "end_turn";
    };
    await h.client.request("turn/start", turnStart(threadId, "Go", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    // The new model's own count of the same context, before the change is answered.
    h.agent.onSetModel = () => void say(contextUse(9_000));
    await h.client.request("thread/resume", {
      threadId,
      ...startParams({ model: "gemini:gemini-2.5-pro" }),
    });
    await turnWith(h, threadId, uses(9_100));
    expect(compactions(h)).toEqual([]);
  });

  it("starts again when the agent says it changed the model, not when it repeats it", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    const model = (currentValue: string) =>
      ({
        sessionUpdate: "config_option_update",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue,
            options: [],
          },
        ],
      }) as never;
    await turnWith(h, threadId, [...uses(50_000), model("auto"), ...uses(9_000)]);
    expect(falls(h)).toEqual([[50_000, 9_000]]);
    await turnWith(h, threadId, [...uses(50_000), model("gemini-2.5-pro"), ...uses(9_000)]);
    // And back to the first one.
    await turnWith(h, threadId, [...uses(50_000), model("auto"), ...uses(9_000)]);
    expect(falls(h)).toHaveLength(1);
  });

  it("keeps the readings when the agent refuses another model", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    await turnWith(h, threadId, uses(50_000));
    h.agent.onSetModel = () => {
      throw new RequestError(-32000, "Not this model.");
    };
    await h.client.request("thread/resume", {
      threadId,
      ...startParams({ model: "gemini:gemini-2.5-pro" }),
    });
    await turnWith(h, threadId, uses(9_000));
    expect(falls(h)).toEqual([[50_000, 9_000]]);
  });

  it("infers nothing from a replay, a loaded session, a replaced one or another thread", async () => {
    const agent = new FakeAcpAgent();
    const first = await harness({ agent });
    const threadId = await startThread(first);
    await turnWith(first, threadId, uses(50_000));
    await turnWith(first, await startThread(first), uses(9_000));
    await first.client.stop();
    expect(compactions(first)).toEqual([]);

    // The history holds a whole fall, and ends high.
    agent.sessions.get(threadId)?.history.push(...uses(90_000, 9_000, 90_000));
    const second = await harness({ agent });
    await second.client.request("thread/resume", { threadId, ...startParams() });
    await turnWith(second, threadId, uses(9_000, 80_000));
    expect(compactions(second)).toEqual([]);
    await second.client.stop();

    // The agent lost the session: the new one starts small.
    agent.sessions.delete(threadId);
    const third = await harness({ agent });
    await expect(
      third.client.request("thread/resume", { threadId, ...startParams() }),
    ).resolves.toHaveProperty("sessionReplaced");
    await turnWith(third, threadId, uses(9_000));
    expect(compactions(third)).toEqual([]);
  });

  it("reports a fall with no turn running, and none after the client stopped", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    let say: (update: Update) => Promise<void> = async () => undefined;
    h.agent.onPrompt = async (context) => {
      say = context.update;
      await context.update(contextUse(50_000));
      return "end_turn";
    };
    await h.client.request("turn/start", turnStart(threadId, "Go", "turn-1"));
    await waitFor(() => Boolean(completion(h, "turn-1")));
    await say(contextUse(9_000));
    await waitFor(() => compactions(h).length === 1);
    const [found] = compactions(h);
    expect(found?.turnId).toBe(`between:${String(found?.item.id)}`);
    await say(contextUse(50_000));
    const stopped = h.client.stop();
    await say(contextUse(9_000)).catch(() => undefined);
    await stopped;
    expect(compactions(h)).toHaveLength(1);
  });

  it("ignores readings that are not numbers", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    const reading = (used: unknown, size: unknown) =>
      ({ sessionUpdate: "usage_update", used, size }) as never;
    await turnWith(h, threadId, [
      contextUse(50_000),
      reading("9000", 1_048_576),
      reading(null, 1_048_576),
      reading(-1, 1_048_576),
      reading(9_000, null),
      { sessionUpdate: "usage_update" } as never,
      contextUse(45_000),
    ]);
    expect(compactions(h)).toEqual([]);
    // They did not disturb what was known either.
    await turnWith(h, threadId, uses(9_000));
    expect(falls(h)).toEqual([[50_000, 9_000]]);
  });

  it("reports no fall and no plan for a child, a step or a one-off session", async () => {
    for (const overrides of [
      { toolProfile: "research-child" },
      { toolProfile: "workflow-step" },
      { toolProfile: "research-child", ephemeral: true },
      { ephemeral: true },
    ]) {
      const h = await harness();
      await turnWith(h, await startThread(h, overrides), [
        ...uses(50_000, 9_000),
        { sessionUpdate: "plan", entries: [] },
      ]);
      expect(compactions(h)).toEqual([]);
      expect(h.notifications.map(({ method }) => method)).not.toContain("turn/plan/updated");
    }
  });

  it("reports nothing of a one-shot generation, which never tells its use", async () => {
    const h = await harness();
    h.agent.onPrompt = async (context) => {
      for (const update of uses(50_000, 9_000)) await context.update(update);
      await context.update(textChunk("Draft"));
      return "end_turn";
    };
    const onUsage = vi.fn();
    // As the service calls it: with whatever the request carries.
    const request = { model: "gemini:auto", system: "s", prompt: "p", cwd: root, onUsage };
    await expect(h.client.generateOnce(request)).resolves.toBe("Draft");
    expect(onUsage).not.toHaveBeenCalled();
    expect(h.notifications).toEqual([]);
  });

  it("passes the agent's plan on in the shape Codex uses", async () => {
    const h = await harness();
    const threadId = await startThread(h);
    const entry = (content: string, status: string) => ({ content, status, priority: "medium" });
    const turnId = await turnWith(h, threadId, [
      {
        sessionUpdate: "plan",
        entries: [
          entry("Read", "completed"),
          entry("Write", "in_progress"),
          entry("Send", "pending"),
        ],
      } as never,
      { sessionUpdate: "plan", entries: [] },
      // Not what ACP documents: such an entry is left out, such a plan is no plan.
      { sessionUpdate: "plan", entries: [entry("", "pending"), entry("Odd", "later"), 7] } as never,
      { sessionUpdate: "plan", entries: "none" } as never,
    ]);
    const plans = h.notifications.filter(({ method }) => method === "turn/plan/updated");
    expect(plans.map(({ params }) => params)).toEqual([
      {
        threadId,
        turnId,
        plan: [
          { step: "Read", status: "completed" },
          { step: "Write", status: "inProgress" },
          { step: "Send", status: "pending" },
        ],
      },
      { threadId, turnId, plan: [] },
    ]);
  });
});

describe("unwrapJsonMessage", () => {
  it("reads the reason out of an API error relayed as JSON text", () => {
    const api = JSON.stringify({
      error: {
        message: JSON.stringify({ error: { code: 400, message: "API key not valid." } }),
      },
    });
    expect(unwrapJsonMessage(api)).toBe("API key not valid.");
    expect(unwrapJsonMessage("Plain failure")).toBe("Plain failure");
  });
});

describe("LoopbackMcpBridge", () => {
  it("answers MCP initialize and ping, and forgets a disposed session", async () => {
    const bridge = new LoopbackMcpBridge();
    try {
      const registration = await bridge.register([], async () => ({ content: [] }));
      const headers = {
        "Content-Type": "application/json",
        Authorization: registration.server.headers[0].value,
      };
      const init = await fetch(registration.server.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x" } },
        }),
      });
      expect(await init.json()).toMatchObject({
        result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
      });
      const notified = await fetch(registration.server.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      expect(notified.status).toBe(202);
      expect((await fetch(registration.server.url, { headers })).status).toBe(405);
      registration.dispose();
      const gone = await fetch(registration.server.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      });
      expect(gone.status).toBe(401);
    } finally {
      await bridge.close();
    }
  });
});
