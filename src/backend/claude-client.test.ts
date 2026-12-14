// @vitest-environment node

import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  McpSdkServerConfigWithInstance,
  Options,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeAgentClient, RESEARCH_CHILD_DISALLOWED_TOOLS } from "./claude-client";
import { OPENBOT_RESEARCH_TOOL, RESEARCH_CHILD_DYNAMIC_TOOLS } from "./research-bridge";

let root: string | null = null;

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = null;
});

describe("ClaudeAgentClient", () => {
  it("streams a Claude SDK turn through the App Server event contract", async () => {
    root = await mkdtemp(join(tmpdir(), "openbot-claude-client-"));
    const executable = join(root, "claude");
    await writeFile(
      executable,
      `#!/bin/sh
if [ "$1" = "auth" ]; then
  printf '%s' '{"loggedIn":true,"email":"claude@example.com","subscriptionType":"max"}'
fi
`,
    );
    await chmod(executable, 0o755);

    const output = new TestQueue<SDKMessage>();
    let prompt: AsyncIterable<SDKUserMessage> | null = null;
    const generator = output[Symbol.asyncIterator]() as Query;
    Object.assign(generator, {
      [Symbol.asyncIterator]: () => generator,
      interrupt: async () => undefined,
      setModel: async () => undefined,
      setMaxThinkingTokens: async () => undefined,
      close: () => output.close(),
    });
    const client = new ClaudeAgentClient({ executable, version: "2.1.231" }, (params) => {
      prompt = params.prompt as AsyncIterable<SDKUserMessage>;
      return generator;
    });
    const notifications: Array<{ method: string; params: unknown }> = [];
    client.on("notification", (notification) => notifications.push(notification));
    client.start();

    await expect(client.request("account/read", {})).resolves.toMatchObject({
      account: { type: "claude", email: "claude@example.com", planType: "max" },
    });
    const thread = await client.request<{ thread: { id: string } }>("thread/start", {
      cwd: root,
      model: "claude-sonnet-5",
      developerInstructions: "Be concise.",
      runtimeWorkspaceRoots: [root],
    });
    const deliveryId = "8bf58506-96a8-4d96-837c-3ab807b79d1f";
    await client.request("turn/start", {
      threadId: thread.thread.id,
      clientUserMessageId: deliveryId,
      input: [{ type: "text", text: "Hello" }],
    });

    expect(prompt).not.toBeNull();
    const sent = await (prompt as unknown as AsyncIterable<SDKUserMessage>)
      [Symbol.asyncIterator]()
      .next();
    expect(sent?.value).toMatchObject({ uuid: deliveryId, message: { content: "Hello" } });
    output.push({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: thread.thread.id,
      uuid: deliveryId,
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
    } as SDKMessage);
    output.push({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Hi",
      terminal_reason: "completed",
      errors: [],
      session_id: thread.thread.id,
      uuid: deliveryId,
    } as unknown as SDKMessage);
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "turn/started" }),
        expect.objectContaining({
          method: "item/agentMessage/delta",
          params: expect.objectContaining({ turnId: deliveryId, delta: "Hi" }),
        }),
        expect.objectContaining({
          method: "turn/completed",
          params: expect.objectContaining({ turn: { id: deliveryId, status: "completed" } }),
        }),
      ]),
    );
    await client.stop();
  });

  it("uses a complete assistant message when Claude omits stream deltas", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "11111111-1111-4111-8111-111111111111";
    await startTurn(client, threadId, turnId);

    output.push(assistantMessage(threadId, "child-message", "Hidden child response", "tool-use-1"));
    output.push(assistantMessage(threadId, "main-message", "Visible without a refresh"));
    output.push(resultMessage(threadId, turnId, ""));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(notificationDeltas(notifications)).toEqual(["Visible without a refresh"]);
    expect(completedText(notifications)).toBe("Visible without a refresh");
    expect(JSON.stringify(notifications)).not.toContain("Hidden child response");
    await client.stop();
  });

  it("adds only the missing suffix from a complete assistant message", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "22222222-2222-4222-8222-222222222222";
    await startTurn(client, threadId, turnId);

    output.push(streamDelta(threadId, turnId, "Hel"));
    output.push(assistantMessage(threadId, "main-message", "Hello"));
    output.push(resultMessage(threadId, turnId, "Hello"));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(notificationDeltas(notifications)).toEqual(["Hel", "lo"]);
    expect(completedText(notifications)).toBe("Hello");
    await client.stop();
  });

  it("does not duplicate a fully streamed assistant message", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "33333333-3333-4333-8333-333333333333";
    await startTurn(client, threadId, turnId);

    output.push(streamDelta(threadId, turnId, "Hello"));
    output.push(assistantMessage(threadId, "main-message", "Hello"));
    output.push(resultMessage(threadId, turnId, "Hello"));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(notificationDeltas(notifications)).toEqual(["Hello"]);
    expect(completedText(notifications)).toBe("Hello");
    await client.stop();
  });
});

describe("ClaudeAgentClient tool steps", () => {
  it("reports each main tool use as a toolCall item, never a sub-agent's", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "66666666-6666-4666-8666-666666666666";
    await startTurn(client, threadId, turnId);

    output.push({
      type: "assistant",
      parent_tool_use_id: null,
      session_id: threadId,
      uuid: "message-tool",
      message: {
        content: [
          { type: "text", text: "Opening the page." },
          {
            type: "tool_use",
            id: "toolu_1",
            name: "mcp__openbot_browser__open",
            input: { url: "https://a.example/" },
          },
        ],
      },
    } as unknown as SDKMessage);
    output.push({
      type: "assistant",
      parent_tool_use_id: "toolu_parent",
      session_id: threadId,
      uuid: "message-nested",
      message: { content: [{ type: "tool_use", id: "toolu_nested", name: "Bash", input: {} }] },
    } as unknown as SDKMessage);
    output.push(resultMessage(threadId, turnId, "Opening the page."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    const tools = notifications.filter(
      (event) =>
        event.method === "item/completed" &&
        (event.params as { item: { type: string } }).item.type === "toolCall",
    );
    expect(tools.map((event) => event.params)).toEqual([
      {
        threadId,
        turnId,
        item: {
          id: "toolu_1",
          type: "toolCall",
          name: "mcp__openbot_browser__open",
          input: { url: "https://a.example/" },
        },
      },
    ]);
    expect(completedText(notifications)).toBe("Opening the page.");
    await client.stop();
  });
});

describe("ClaudeAgentClient text across blocks and messages", () => {
  it("separates assistant messages around a tool call instead of gluing them", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "44444444-4444-4444-8444-444444444444";
    await startTurn(client, threadId, turnId);

    output.push(assistantMessage(threadId, "message-1", "Let me check first."));
    output.push(assistantMessage(threadId, "message-2", "Connection found."));
    output.push(resultMessage(threadId, turnId, "Connection found."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(completedText(notifications)).toBe("Let me check first.\n\nConnection found.");
    expect(notificationDeltas(notifications).join("")).toBe(
      "Let me check first.\n\nConnection found.",
    );
    await client.stop();
  });

  it("separates streamed text blocks the same way as the complete messages", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "55555555-5555-4555-8555-555555555555";
    await startTurn(client, threadId, turnId);

    output.push(blockStart(threadId, turnId));
    output.push(streamDelta(threadId, turnId, "Let me check first."));
    output.push(assistantMessage(threadId, "message-1", "Let me check first."));
    output.push(blockStart(threadId, turnId));
    output.push(streamDelta(threadId, turnId, "Connection found."));
    output.push(assistantMessage(threadId, "message-2", "Connection found."));
    output.push(resultMessage(threadId, turnId, "Connection found."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(notificationDeltas(notifications)).toEqual([
      "Let me check first.",
      "\n\nConnection found.",
    ]);
    expect(completedText(notifications)).toBe("Let me check first.\n\nConnection found.");
    await client.stop();
  });
});

describe("ClaudeAgentClient bastion_connections", () => {
  it("routes connection tools through the same host dynamic-tool dispatch as Codex", async () => {
    root = await mkdtemp(join(tmpdir(), "openbot-claude-client-"));
    const output = new TestQueue<SDKMessage>();
    const generator = output[Symbol.asyncIterator]() as Query;
    Object.assign(generator, {
      [Symbol.asyncIterator]: () => generator,
      interrupt: async () => undefined,
      close: () => output.close(),
    });
    let servers: Record<string, unknown> = {};
    const client = new ClaudeAgentClient(
      { executable: "/bin/true", version: "2.1.231" },
      (params) => {
        servers = (params.options?.mcpServers ?? {}) as Record<string, unknown>;
        return generator;
      },
    );
    const requests: Array<{ id: string | number; method: string; params: unknown }> = [];
    client.on("request", (request) => {
      requests.push(request);
      client.respond(request.id, {
        success: true,
        contentItems: [
          { type: "inputText", text: '{"id":"DOC-SYNTH-42"}' },
          { type: "inputText", text: "DOC-SYNTH-42: synthetic document" },
        ],
      });
    });
    client.start();
    const thread = await client.request<{ thread: { id: string } }>("thread/start", {
      cwd: root,
      model: "claude-sonnet-5",
      developerInstructions: "Be concise.",
    });

    expect(Object.keys(servers)).toEqual(["openbot_browser", "openbot", "bastion_connections"]);
    const server = servers.bastion_connections as McpSdkServerConfigWithInstance;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(serverTransport);
    const mcp = new Client({ name: "test", version: "0.0.0" });
    await mcp.connect(clientTransport);

    expect((await mcp.listTools()).tools.map((tool) => tool.name)).toEqual([
      "list_connections",
      "call_connection_tool",
    ]);
    const result = await mcp.callTool({
      name: "call_connection_tool",
      arguments: {
        connectionId: "conn_synthetic",
        tool: "read_document",
        arguments: { id: "DOC-SYNTH-42" },
      },
    });

    // Structured data and text stay separate content items, never concatenated.
    expect(result).toMatchObject({
      content: [
        { type: "text", text: '{"id":"DOC-SYNTH-42"}' },
        { type: "text", text: "DOC-SYNTH-42: synthetic document" },
      ],
      isError: false,
    });
    expect(requests).toEqual([
      expect.objectContaining({
        method: "item/tool/call",
        params: expect.objectContaining({
          threadId: thread.thread.id,
          namespace: "bastion_connections",
          tool: "call_connection_tool",
          arguments: {
            connectionId: "conn_synthetic",
            tool: "read_document",
            arguments: { id: "DOC-SYNTH-42" },
          },
        }),
      }),
    ]);
    await mcp.close();
    await client.stop();
  });
});

describe("ClaudeAgentClient tool profiles", () => {
  it("gives a research child the agent's tools and settings, the research server and no openbot server", async () => {
    const harness = await createProfileHarness();
    const { client, options, requests } = harness;
    const thread = await client.request<{ thread: { id: string } }>("thread/start", {
      cwd: harness.root,
      model: "claude-sonnet-5",
      developerInstructions: "Research only.",
      ephemeral: true,
      dynamicTools: [RESEARCH_CHILD_DYNAMIC_TOOLS],
      toolProfile: "research-child",
    });

    const started = options[0];
    expect(Object.keys(started.mcpServers as object)).toEqual([
      "openbot_browser",
      "bastion_connections",
      "openbot_research",
    ]);
    // Same settings and permissions as an agent; only the sub-agent tools are removed.
    expect(started.tools).toBeUndefined();
    expect(started.settingSources).toEqual(["user", "project", "local"]);
    expect(started.strictMcpConfig).toBeUndefined();
    expect(started.permissionMode).toBe("bypassPermissions");
    expect(started.allowDangerouslySkipPermissions).toBe(true);
    expect(started.allowedTools).toBeUndefined();
    expect(started.disallowedTools).toEqual(["Task", "Agent"]);
    expect(RESEARCH_CHILD_DISALLOWED_TOOLS).toEqual(["Task", "Agent"]);

    const mcp = await connect(started, "openbot_research");
    const listed = (await mcp.listTools()).tools;
    expect(listed.map((tool) => tool.name)).toEqual(["read_page", "capture_page", "submit_result"]);
    for (const spec of RESEARCH_CHILD_DYNAMIC_TOOLS.tools) {
      // The MCP listing drops length limits; the call validation below still enforces them.
      const schema = listed.find((tool) => tool.name === spec.name)?.inputSchema;
      expect(Object.keys(schema?.properties ?? {})).toEqual(
        Object.keys(spec.inputSchema.properties),
      );
      expect(schema?.required).toEqual(spec.inputSchema.required);
    }
    await expect(
      mcp.callTool({ name: "read_page", arguments: { url: "" } }),
    ).resolves.toMatchObject({ isError: true });
    await mcp.callTool({ name: "read_page", arguments: { url: "https://a.example/p" } });
    expect(requests).toEqual([
      expect.objectContaining({
        method: "item/tool/call",
        params: expect.objectContaining({
          threadId: thread.thread.id,
          namespace: "openbot_research",
          tool: "read_page",
          arguments: { url: "https://a.example/p" },
        }),
      }),
    ]);

    const canUseTool = started.canUseTool as NonNullable<Options["canUseTool"]>;
    const signal = new AbortController().signal;
    const decide = (name: string, input: Record<string, unknown> = {}) =>
      canUseTool(name, input, { signal, toolUseID: name } as never);
    for (const allowed of [
      "Bash",
      "WebFetch",
      "mcp__openbot_browser__open",
      "mcp__bastion_connections__list_connections",
      "mcp__openbot_research__read_page",
    ]) {
      await expect(decide(allowed)).resolves.toMatchObject({ behavior: "allow" });
    }
    for (const refused of [
      "Task",
      "Agent",
      "mcp__openbot__send_message",
      "mcp__openbot__research",
      "mcp__openbot__list_agents",
      "AskUserQuestion",
    ]) {
      await expect(decide(refused)).resolves.toMatchObject({ behavior: "deny" });
    }
    await mcp.close();
    await client.stop();
  });

  it("exposes openbot.research to an agent only when it is attached", async () => {
    const harness = await createProfileHarness();
    const { client, options, requests } = harness;
    const base = { cwd: harness.root, model: "claude-sonnet-5", developerInstructions: "" };
    await client.request("thread/start", {
      ...base,
      dynamicTools: [{ type: "namespace", name: "openbot", tools: [{ name: "list_agents" }] }],
    });
    const attached = await client.request<{ thread: { id: string } }>("thread/start", {
      ...base,
      dynamicTools: [
        {
          type: "namespace",
          name: "openbot",
          tools: [{ name: "list_agents" }, OPENBOT_RESEARCH_TOOL],
        },
      ],
    });

    const [plain, research] = options;
    expect(Object.keys(plain.mcpServers as object)).toEqual([
      "openbot_browser",
      "openbot",
      "bastion_connections",
    ]);
    expect(plain.settingSources).toEqual(["user", "project", "local"]);
    expect(plain.strictMcpConfig).toBeUndefined();
    expect(plain.tools).toBeUndefined();
    const plainMcp = await connect(plain, "openbot");
    expect((await plainMcp.listTools()).tools.map((tool) => tool.name)).toEqual([
      "list_agents",
      "send_message",
    ]);

    const researchMcp = await connect(research, "openbot");
    const tools = (await researchMcp.listTools()).tools;
    expect(tools.map((tool) => tool.name)).toEqual(["list_agents", "send_message", "research"]);
    const researchSchema = tools.find((tool) => tool.name === "research")?.inputSchema;
    expect(Object.keys(researchSchema?.properties ?? {})).toEqual(
      Object.keys(OPENBOT_RESEARCH_TOOL.inputSchema.properties),
    );
    expect(researchSchema?.required).toEqual(OPENBOT_RESEARCH_TOOL.inputSchema.required);
    const args = {
      question: "Qual o preço?",
      urls: ["https://a.example/p"],
      route: "ephemeral",
      reason: "páginas longas",
    };
    await researchMcp.callTool({ name: "research", arguments: args });
    expect(requests).toEqual([
      expect.objectContaining({
        method: "item/tool/call",
        params: expect.objectContaining({
          threadId: attached.thread.id,
          namespace: "openbot",
          tool: "research",
          arguments: args,
        }),
      }),
    ]);
    await plainMcp.close();
    await researchMcp.close();
    await client.stop();
  });

  it("keeps a thread's tool profile when it is resumed", async () => {
    const harness = await createProfileHarness();
    const { client, options } = harness;
    const thread = await client.request<{ thread: { id: string } }>("thread/start", {
      cwd: harness.root,
      model: "claude-sonnet-5",
      developerInstructions: "Research only.",
      toolProfile: "research-child",
    });
    await client.stop();
    client.start();
    // The resume does not repeat the profile; the adapter remembers it.
    await client.request("thread/resume", {
      threadId: thread.thread.id,
      cwd: harness.root,
      model: "claude-sonnet-5",
      developerInstructions: "Research only.",
    });

    const resumed = options[1];
    expect(resumed.resume).toBe(thread.thread.id);
    expect(Object.keys(resumed.mcpServers as object)).toEqual([
      "openbot_browser",
      "bastion_connections",
      "openbot_research",
    ]);
    expect(resumed.disallowedTools).toEqual(["Task", "Agent"]);
    await client.stop();
  });
});

async function createProfileHarness(): Promise<{
  client: ClaudeAgentClient;
  options: Options[];
  requests: Array<{ id: string | number; method: string; params: unknown }>;
  root: string;
}> {
  root = await mkdtemp(join(tmpdir(), "openbot-claude-client-"));
  const options: Options[] = [];
  const client = new ClaudeAgentClient(
    { executable: "/bin/true", version: "2.1.231" },
    (params) => {
      options.push(params.options ?? {});
      const output = new TestQueue<SDKMessage>();
      const generator = output[Symbol.asyncIterator]() as Query;
      Object.assign(generator, {
        [Symbol.asyncIterator]: () => generator,
        interrupt: async () => undefined,
        close: () => output.close(),
      });
      return generator;
    },
  );
  const requests: Array<{ id: string | number; method: string; params: unknown }> = [];
  client.on("request", (request) => {
    requests.push(request);
    client.respond(request.id, {
      success: true,
      contentItems: [{ type: "inputText", text: "ok" }],
    });
  });
  client.start();
  return { client, options, requests, root };
}

async function connect(options: Options, name: string): Promise<Client> {
  const servers = options.mcpServers as Record<string, McpSdkServerConfigWithInstance>;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await servers[name].instance.connect(serverTransport);
  const mcp = new Client({ name: "test", version: "0.0.0" });
  await mcp.connect(clientTransport);
  return mcp;
}

async function createHarness(): Promise<{
  client: ClaudeAgentClient;
  notifications: Array<{ method: string; params: unknown }>;
  output: TestQueue<SDKMessage>;
  threadId: string;
}> {
  root = await mkdtemp(join(tmpdir(), "openbot-claude-client-"));
  const output = new TestQueue<SDKMessage>();
  const generator = output[Symbol.asyncIterator]() as Query;
  Object.assign(generator, {
    [Symbol.asyncIterator]: () => generator,
    interrupt: async () => undefined,
    setModel: async () => undefined,
    setMaxThinkingTokens: async () => undefined,
    close: () => output.close(),
  });
  const client = new ClaudeAgentClient(
    { executable: "/bin/true", version: "2.1.231" },
    () => generator,
  );
  const notifications: Array<{ method: string; params: unknown }> = [];
  client.on("notification", (notification) => notifications.push(notification));
  client.start();
  const thread = await client.request<{ thread: { id: string } }>("thread/start", {
    cwd: root,
    model: "claude-sonnet-5",
    developerInstructions: "Be concise.",
    runtimeWorkspaceRoots: [root],
  });
  return { client, notifications, output, threadId: thread.thread.id };
}

function startTurn(client: ClaudeAgentClient, threadId: string, turnId: string): Promise<unknown> {
  return client.request("turn/start", {
    threadId,
    clientUserMessageId: turnId,
    input: [{ type: "text", text: "Hello" }],
  });
}

function streamDelta(threadId: string, turnId: string, text: string): SDKMessage {
  return {
    type: "stream_event",
    parent_tool_use_id: null,
    session_id: threadId,
    uuid: turnId,
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  } as SDKMessage;
}

function blockStart(threadId: string, turnId: string): SDKMessage {
  return {
    type: "stream_event",
    parent_tool_use_id: null,
    session_id: threadId,
    uuid: turnId,
    event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  } as SDKMessage;
}

function assistantMessage(
  threadId: string,
  messageId: string,
  text: string,
  parentToolUseId: string | null = null,
): SDKMessage {
  return {
    type: "assistant",
    parent_tool_use_id: parentToolUseId,
    session_id: threadId,
    uuid: messageId,
    message: { content: [{ type: "text", text }] },
  } as unknown as SDKMessage;
}

function resultMessage(threadId: string, turnId: string, result: string): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result,
    terminal_reason: "completed",
    errors: [],
    session_id: threadId,
    uuid: turnId,
  } as unknown as SDKMessage;
}

function notificationDeltas(notifications: Array<{ method: string; params: unknown }>): string[] {
  return notifications
    .filter((event) => event.method === "item/agentMessage/delta")
    .map((event) => (event.params as { delta: string }).delta);
}

function completedText(notifications: Array<{ method: string; params: unknown }>): string {
  const completed = notifications.find(
    (event) =>
      event.method === "item/completed" &&
      (event.params as { item?: { type?: string } }).item?.type === "agentMessage",
  );
  return (completed?.params as { item?: { text?: string } } | undefined)?.item?.text ?? "";
}

class TestQueue<T> implements AsyncIterable<T> {
  readonly #values: T[] = [];
  readonly #waiters: Array<(result: IteratorResult<T>) => void> = [];
  #closed = false;

  push(value: T): void {
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ done: false, value });
    else this.#values.push(value);
  }

  close(): void {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const value = this.#values.shift();
        if (value) return Promise.resolve({ done: false, value });
        if (this.#closed) return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
    };
  }
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for Claude adapter events.");
}
