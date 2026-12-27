// @vitest-environment node

import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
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
import { afterEach, describe, expect, it, vi } from "vitest";
import { BASTION_CONTEXT_DYNAMIC_TOOLS } from "./agent-context-tool";
import {
  ClaudeAgentClient,
  GROUP_VOICE_DISALLOWED_TOOLS,
  RESEARCH_CHILD_DISALLOWED_TOOLS,
} from "./claude-client";
import { getRecord, getString, type ThreadResponse } from "./protocol";
import {
  OPENBOT_RESEARCH_TOOL,
  RESEARCH_CHILD_DYNAMIC_TOOLS,
  STEP_RESEARCH_TOOL,
} from "./research-bridge";

let root: string | null = null;

afterEach(async () => {
  vi.unstubAllEnvs();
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

  it("sends several texts as separate blocks, so a command keeps the start of its own", async () => {
    const { client, queries, threadId } = await createMultiQueryHarness();
    const start = (...texts: string[]) =>
      client.request("turn/start", {
        threadId,
        clientUserMessageId: randomUUID(),
        input: texts.map((text) => ({ type: "text", text })),
      });
    const sent = (queries[0].prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();

    await start("Instructions", "/compact");
    expect((await sent.next()).value?.message.content).toEqual([
      { type: "text", text: "Instructions" },
      { type: "text", text: "/compact" },
    ]);
    queries[0].output.push(resultMessage(threadId, randomUUID(), ""));
    await start("/compact");
    expect((await sent.next()).value?.message.content).toBe("/compact");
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

describe("ClaudeAgentClient API errors", () => {
  const TURN = "11111111-1111-4111-8111-111111111111";

  async function runTurn(messages: (threadId: string) => SDKMessage[]) {
    const { client, notifications, output, threadId } = await createHarness();
    await startTurn(client, threadId, TURN);
    for (const message of messages(threadId)) output.push(message);
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));
    await client.stop();
    return {
      said: completedText(notifications),
      deltas: notificationDeltas(notifications),
      errors: notifications
        .filter((event) => event.method === "error")
        .map((event) => event.params),
      status: getString(getRecord(notifications.at(-1)?.params, "turn"), "status"),
    };
  }

  it.each([
    ["rate_limit", "API Error: Request rejected (429)", "API Error: Request rejected (429)"],
    ["authentication_failed", "Invalid API key", "Invalid API key"],
    ["billing_error", "Credit balance is too low", "Credit balance is too low"],
    ["server_error", "API Error: 500 Internal", "API Error: 500 Internal"],
    ["rate_limit", "No response requested.", "Claude could not answer."],
  ])("ends the turn failed on %s (%s), never as a reply", async (kind, text, reason) => {
    const turn = await runTurn((threadId) => apiFailure(threadId, TURN, kind, text));
    expect(turn).toMatchObject({ said: "", deltas: [], status: "failed" });
    expect(turn.errors).toEqual([
      expect.objectContaining({
        turnId: TURN,
        message: reason,
        error: { message: reason, codexErrorInfo: kind },
      }),
    ]);
  });

  it("ends the turn failed on an API error without a kind", async () => {
    const text = "The model's tool call could not be parsed (retry also failed).";
    const turn = await runTurn((threadId) => apiFailure(threadId, TURN, undefined, text));
    expect(turn).toMatchObject({ said: "", deltas: [], status: "failed" });
    expect(turn.errors).toEqual([{ threadId: expect.any(String), turnId: TURN, message: text }]);
  });

  it("keeps what the model said before the error", async () => {
    const turn = await runTurn((threadId) => [
      assistantMessage(threadId, "m1", "Let me look."),
      ...apiFailure(threadId, TURN, "server_error", "API Error: 500 Internal"),
    ]);
    expect(turn).toMatchObject({ said: "Let me look.", status: "failed" });
  });

  it("completes a turn that went on after the error", async () => {
    const turn = await runTurn((threadId) => [
      apiFailure(threadId, TURN, "server_error", "API Error: 500 Internal")[0],
      assistantMessage(threadId, "m1", "Done."),
      resultMessage(threadId, TURN, "Done."),
    ]);
    expect(turn).toMatchObject({ said: "Done.", errors: [], status: "completed" });
  });

  it("forgets the kind of an error the model went on after", async () => {
    const turn = await runTurn((threadId) => [
      apiFailure(threadId, TURN, "rate_limit", "Rate limited")[0],
      assistantMessage(threadId, "m1", "Going on."),
      { ...resultMessage(threadId, TURN, "Too many turns."), is_error: true } as SDKMessage,
    ]);
    expect(turn).toMatchObject({ said: "Going on.", status: "failed" });
    expect(turn.errors).toEqual([
      { threadId: expect.any(String), turnId: TURN, message: "Too many turns." },
    ]);
  });

  it("keeps a stopped turn stopped", async () => {
    const turn = await runTurn((threadId) => {
      const [error, result] = apiFailure(threadId, TURN, "server_error", "API Error");
      return [error, { ...result, terminal_reason: "aborted_streaming" } as SDKMessage];
    });
    expect(turn).toMatchObject({ errors: [], status: "interrupted" });
  });

  it("shows what a local command answers, which Claude Code also writes itself", async () => {
    const text = "Unknown command: /x";
    const turn = await runTurn((threadId) => [
      syntheticMessage(threadId, text),
      resultMessage(threadId, TURN, text),
    ]);
    expect(turn).toMatchObject({ said: text, errors: [], status: "completed" });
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
      "describe_connection_tool",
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

describe("ClaudeAgentClient standing instructions", () => {
  it("recreates the query with resume and the new instructions when they change", async () => {
    const { client, queries, threadId } = await createMultiQueryHarness();
    expect(queries).toHaveLength(1);
    expect(queries[0]?.options).toMatchObject({
      sessionId: threadId,
      systemPrompt: { append: "Be concise." },
    });

    await client.request("thread/resume", resumeParams(threadId, "Be concise."));
    expect(queries).toHaveLength(1);
    expect(queries[0]?.closed).toBe(false);

    await client.request("thread/resume", resumeParams(threadId, "Always cite the fine clause."));
    expect(queries).toHaveLength(2);
    expect(queries[0]?.closed).toBe(true);
    expect(queries[1]?.options).toMatchObject({
      resume: threadId,
      systemPrompt: { append: "Always cite the fine clause." },
    });
    expect(queries[1]?.options).not.toHaveProperty("sessionId");
    await client.stop();
  });

  it("does not fail the client when the replaced query stream ends", async () => {
    const { client, queries, threadId, exits } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(threadId, "New prompt."));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(exits).toEqual([]);
    expect(queries).toHaveLength(2);
    await client.stop();
  });

  it("applies instructions changed during a turn before the next turn", async () => {
    const { client, queries, threadId, notifications } = await createMultiQueryHarness();
    const turnId = "0f7ec6f9-7a39-4e8a-9a3c-2f6d6f1f0b11";
    await startTurn(client, threadId, turnId);

    await client.request("thread/resume", resumeParams(threadId, "New prompt."));
    expect(queries).toHaveLength(1);
    expect(queries[0]?.closed).toBe(false);

    queries[0]?.output.push(resultMessage(threadId, turnId, "Done"));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));
    expect(queries).toHaveLength(1);

    await startTurn(client, threadId, "6a1d0c43-5b8e-4f4e-9d0a-3c2b1a0f9e88");
    expect(queries).toHaveLength(2);
    expect(queries[0]?.closed).toBe(true);
    expect(queries[1]?.options).toMatchObject({
      resume: threadId,
      systemPrompt: { append: "New prompt." },
    });
    await client.stop();
  });
});

describe("ClaudeAgentClient replacing a runtime", () => {
  it("lets a resume that arrives during a restart wait for the new runtime", async () => {
    const { client, queries, threadId } = await createMultiQueryHarness();
    const first = client.request("thread/resume", resumeParams(threadId, "Second prompt."));
    const second = client.request("thread/resume", resumeParams(threadId, "Second prompt."));
    await Promise.all([first, second]);
    expect(queries).toHaveLength(2);
    expect(queries[0]?.closed).toBe(true);
    expect(queries[1]?.closed).toBe(false);

    // A resume with yet other instructions during a restart replaces the new runtime once more,
    // and every replaced query is closed.
    const third = client.request("thread/resume", resumeParams(threadId, "Third prompt."));
    const fourth = client.request("thread/resume", resumeParams(threadId, "Fourth prompt."));
    await Promise.all([third, fourth]);
    expect(queries).toHaveLength(4);
    expect(queries.slice(0, 3).every((query) => query.closed)).toBe(true);
    expect(queries[3]?.closed).toBe(false);
    expect(queries[3]?.options).toMatchObject({ systemPrompt: { append: "Fourth prompt." } });
    await client.stop();
  });

  it("starts a turn that arrives during a restart on the new runtime", async () => {
    const { client, queries, threadId, exits } = await createMultiQueryHarness();
    const resume = client.request("thread/resume", resumeParams(threadId, "New prompt."));
    const turnId = "0f7ec6f9-7a39-4e8a-9a3c-2f6d6f1f0b11";
    const turn = startTurn(client, threadId, turnId);
    await Promise.all([resume, turn]);
    expect(queries).toHaveLength(2);
    const prompt = queries[1]?.prompt as AsyncIterable<SDKUserMessage>;
    const iterator = prompt[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ uuid: turnId });
    expect(exits).toEqual([]);
    await client.stop();
  });

  it("fails only the thread when a restarted runtime's stream fails, then resumes it", async () => {
    const { client, queries, threadId, notifications, exits } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(threadId, "New prompt."));
    const turnId = "0f7ec6f9-7a39-4e8a-9a3c-2f6d6f1f0b11";
    await startTurn(client, threadId, turnId);
    queries[1]?.output.fail(new Error("No conversation found with session ID"));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));
    expect(exits).toEqual([]);
    expect(client.running).toBe(true);
    expect(notifications.find((event) => event.method === "turn/completed")?.params).toMatchObject({
      threadId,
      turn: { id: turnId, status: "failed" },
    });
    expect(
      notifications.filter((event) => event.method === "error").map((event) => event.params),
    ).toEqual([expect.objectContaining({ threadId, message: expect.stringContaining("session") })]);

    await startTurn(client, threadId, "6a1d0c43-5b8e-4f4e-9d0a-3c2b1a0f9e88");
    expect(queries).toHaveLength(3);
    expect(queries[2]?.options).toMatchObject({
      resume: threadId,
      systemPrompt: { append: "New prompt." },
    });
    await client.stop();
  });

  it("still stops the client when an original runtime's stream fails", async () => {
    const { client, queries, exits } = await createMultiQueryHarness();
    queries[0]?.output.fail(new Error("Claude process crashed"));
    await waitFor(() => exits.length === 1);
    expect(client.running).toBe(false);
  });
});

describe("ClaudeAgentClient generateOnce", () => {
  it("answers once with no tools, no MCP servers and no persisted session", async () => {
    const { client, queries } = await createMultiQueryHarness();
    const answer = client.generateOnce({
      model: "claude-sonnet-5",
      effort: "medium",
      system: "BASTION_AGENT_SETUP_DRAFT\nDraft.",
      prompt: "Task: ask questions.",
      cwd: root as string,
    });
    await waitFor(() => queries.length === 2);
    const query = queries[1] as RecordedQuery;
    expect(query.prompt).toBe("Task: ask questions.");
    expect(query.options).toMatchObject({
      model: "claude-sonnet-5",
      effort: "medium",
      systemPrompt: "BASTION_AGENT_SETUP_DRAFT\nDraft.",
      tools: [],
      allowedTools: [],
      mcpServers: {},
      strictMcpConfig: true,
      settingSources: ["user"],
      maxTurns: 1,
      persistSession: false,
    });
    expect(query.options.tools).toEqual([]);
    expect(query.options.allowedTools).toEqual([]);
    expect(query.options.mcpServers).toEqual({});
    expect(query.options.settingSources).toEqual(["user"]);
    expect(query.options).not.toHaveProperty("resume");
    expect(query.options).not.toHaveProperty("sessionId");
    expect(query.options).not.toHaveProperty("permissionMode");
    const canUseTool = query.options.canUseTool as (...args: unknown[]) => Promise<unknown>;
    expect(await canUseTool("Bash", {}, {})).toMatchObject({ behavior: "deny" });

    query.output.push(assistantMessage("s", "m1", '{"questions":[]}'));
    query.output.push(resultMessage("s", "t1", '{"questions":[]}'));
    expect(await answer).toBe('{"questions":[]}');
    expect(query.closed).toBe(true);
    await client.stop();
  });

  it("lists Haiku and sends it no effort level, which the model does not take", async () => {
    const { client, queries } = await createMultiQueryHarness();
    const models = await client.request<{ data: Array<{ model: string }> }>("model/list", {});
    expect(models.data.map((entry) => entry.model)).toContain("claude-haiku-4-5");

    const answer = client.generateOnce({
      model: "claude-haiku-4-5",
      effort: "medium",
      system: "s",
      prompt: "p",
      cwd: root as string,
    });
    await waitFor(() => queries.length === 2);
    const query = queries[1] as RecordedQuery;
    expect(query.options).toMatchObject({ model: "claude-haiku-4-5" });
    expect(query.options).not.toHaveProperty("effort");
    query.output.push(resultMessage("s", "t1", "ok"));
    expect(await answer).toBe("ok");
    await client.stop();
  });

  it("rejects an unsuccessful result and stops on abort", async () => {
    const { client, queries } = await createMultiQueryHarness();
    const failed = client.generateOnce({
      model: "claude-opus-5",
      system: "s",
      prompt: "p",
      cwd: "/",
    });
    await waitFor(() => queries.length === 2);
    queries[1]?.output.push({
      type: "result",
      subtype: "error_max_turns",
      errors: ["Reached max turns"],
    } as unknown as SDKMessage);
    await expect(failed).rejects.toThrow("Reached max turns");

    for (const [index, kind] of ["rate_limit", undefined].entries()) {
      const refused = client.generateOnce({
        model: "claude-opus-5",
        system: "s",
        prompt: "p",
        cwd: "/",
      });
      await waitFor(() => queries.length === 3 + index);
      const [error, result] = apiFailure("s", "t1", kind, "It failed");
      queries[2 + index]?.output.push(error);
      queries[2 + index]?.output.push(result);
      await expect(refused).rejects.toThrow("It failed");
    }

    const controller = new AbortController();
    const aborted = client.generateOnce({
      model: "claude-opus-5",
      system: "s",
      prompt: "p",
      cwd: "/",
      signal: controller.signal,
    });
    await waitFor(() => queries.length === 5);
    const abortController = queries[4]?.options.abortController as AbortController;
    controller.abort();
    expect(abortController.signal.aborted).toBe(true);
    queries[4]?.output.close();
    await expect(aborted).rejects.toThrow("stopped");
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

  it("makes a server from each namespace it does not know, for an agent only", async () => {
    const harness = await createProfileHarness();
    const { client, options, requests } = harness;
    const base = { cwd: harness.root, model: "claude-sonnet-5", developerInstructions: "" };
    const own = { type: "namespace", name: "openbot", tools: [{ name: "list_agents" }] };
    const started = { ...base, dynamicTools: [own, BASTION_CONTEXT_DYNAMIC_TOOLS] };
    const { thread } = await client.request<{ thread: { id: string } }>("thread/start", started);
    expect(Object.keys(options[0].mcpServers as object)).toEqual([
      "openbot_browser",
      "openbot",
      "bastion_connections",
      "bastion_context",
    ]);
    const mcp = await connect(options[0], "bastion_context");
    const [listed] = (await mcp.listTools()).tools;
    expect(listed).toMatchObject({
      name: "suggest_note",
      description: BASTION_CONTEXT_DYNAMIC_TOOLS.tools[0].description,
      inputSchema: { required: ["text"] },
    });
    await mcp.callTool({ name: "suggest_note", arguments: { text: "Em tópicos." } });
    expect(requests).toMatchObject([
      {
        method: "item/tool/call",
        params: {
          threadId: thread.id,
          namespace: "bastion_context",
          tool: "suggest_note",
          arguments: { text: "Em tópicos." },
        },
      },
    ]);
    await mcp.close();

    // The same tools keep the running query; other ones need a new one.
    await client.request("thread/resume", { ...started, threadId: thread.id });
    expect(options).toHaveLength(1);
    await client.request("thread/resume", { ...base, threadId: thread.id, dynamicTools: [own] });
    expect(options).toHaveLength(2);
    expect(options[1].mcpServers).not.toHaveProperty("bastion_context");

    for (const toolProfile of ["research-child", "workflow-step", "group-voice"]) {
      await client.request("thread/start", { ...started, toolProfile });
      expect(options.at(-1)?.mcpServers).not.toHaveProperty("bastion_context");
    }
    await client.stop();
  });

  it("gives a workflow step the agent's tools without the openbot and research servers, sub-agents or questions", async () => {
    const harness = await createProfileHarness();
    const { client, options } = harness;
    await client.request("thread/start", {
      cwd: harness.root,
      model: "claude-sonnet-5",
      developerInstructions: "Summarize.",
      ephemeral: true,
      toolProfile: "workflow-step",
    });

    const started = options[0];
    expect(Object.keys(started.mcpServers as object)).toEqual([
      "openbot_browser",
      "bastion_connections",
    ]);
    expect(started.settingSources).toEqual(["user", "project", "local"]);
    expect(started.permissionMode).toBe("bypassPermissions");
    expect(started.disallowedTools).toEqual(["Task", "Agent"]);
    const canUseTool = started.canUseTool as NonNullable<Options["canUseTool"]>;
    const context = { signal: new AbortController().signal } as never;
    for (const refused of ["Task", "mcp__openbot__send_message", "AskUserQuestion"]) {
      await expect(canUseTool(refused, {}, context)).resolves.toMatchObject({
        behavior: "deny",
        message: expect.stringContaining("workflow step session"),
      });
    }
    await expect(canUseTool("Bash", { command: "ls" }, context)).resolves.toMatchObject({
      behavior: "allow",
    });
    await client.stop();
  });

  it("gives a workflow step that may research an openbot server with that one tool", async () => {
    const harness = await createProfileHarness();
    const { client, options, requests } = harness;
    const base = {
      cwd: harness.root,
      model: "claude-sonnet-5",
      developerInstructions: "Summarize.",
      ephemeral: true,
      // More than the bridge ever sends: only research may come through.
      dynamicTools: [
        {
          type: "namespace",
          name: "openbot",
          tools: [{ name: "list_agents" }, { name: "send_message" }, STEP_RESEARCH_TOOL],
        },
      ],
    };
    const step = await client.request<{ thread: { id: string } }>("thread/start", {
      ...base,
      toolProfile: "workflow-step",
    });
    await client.request("thread/start", { ...base, toolProfile: "research-child" });

    const [started, child] = options;
    expect(Object.keys(started.mcpServers as object).sort()).toEqual([
      "bastion_connections",
      "openbot",
      "openbot_browser",
    ]);
    expect(Object.keys(child.mcpServers as object)).not.toContain("openbot");
    expect(started.disallowedTools).toEqual(["Task", "Agent"]);
    const mcp = await connect(started, "openbot");
    const { tools } = await mcp.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["research"]);
    expect(tools[0].description).toBe(STEP_RESEARCH_TOOL.description);
    expect(Object.keys(tools[0].inputSchema.properties ?? {})).not.toContain("agentId");
    const args = { question: "Price?", route: "ephemeral", reason: "long pages" };
    await mcp.callTool({ name: "research", arguments: args });
    expect(requests).toEqual([
      expect.objectContaining({
        method: "item/tool/call",
        params: expect.objectContaining({
          threadId: step.thread.id,
          namespace: "openbot",
          tool: "research",
          arguments: args,
        }),
      }),
    ]);

    const canUseTool = started.canUseTool as NonNullable<Options["canUseTool"]>;
    const context = { signal: new AbortController().signal } as never;
    await expect(canUseTool("mcp__openbot__research", args, context)).resolves.toMatchObject({
      behavior: "allow",
    });
    for (const refused of [
      "Task",
      "Agent",
      "mcp__openbot__send_message",
      "mcp__openbot__list_agents",
      "AskUserQuestion",
    ]) {
      await expect(canUseTool(refused, {}, context)).resolves.toMatchObject({ behavior: "deny" });
    }
    const childCanUse = child.canUseTool as NonNullable<Options["canUseTool"]>;
    await expect(childCanUse("mcp__openbot__research", args, context)).resolves.toMatchObject({
      behavior: "deny",
    });
    await mcp.close();
    await client.stop();
  });

  it("gives a group voice web and connection reading only: default permissions, no settings, shell, writes or file reads", async () => {
    const harness = await createProfileHarness();
    const { client, options } = harness;
    await client.request("thread/start", {
      cwd: harness.root,
      model: "claude-sonnet-5",
      developerInstructions: "Group voice.",
      ephemeral: true,
      toolProfile: "group-voice",
    });

    const started = options[0];
    // Its own bastion_group server carries request_action (a proposal, never an effect).
    expect(Object.keys(started.mcpServers as object)).toEqual([
      "openbot_browser",
      "bastion_connections",
      "bastion_group",
    ]);
    expect(started.settingSources).toEqual([]);
    expect(started.permissionMode).toBe("default");
    expect(started.allowDangerouslySkipPermissions).toBeUndefined();
    expect(started.disallowedTools).toEqual([...GROUP_VOICE_DISALLOWED_TOOLS]);
    // No shell, writes, sub-agents, and no reading the person's files: Read, Glob and Grep too.
    for (const tool of [
      "Bash",
      "Write",
      "Edit",
      "NotebookEdit",
      "Task",
      "Agent",
      "Read",
      "Glob",
      "Grep",
    ]) {
      expect(started.disallowedTools).toContain(tool);
    }
    const canUseTool = started.canUseTool as NonNullable<Options["canUseTool"]>;
    const context = { signal: new AbortController().signal } as never;
    for (const refused of [
      "Bash",
      "Write",
      "AskUserQuestion",
      "mcp__openbot__send_message",
      "mcp__openbot_browser__act",
      "mcp__other_server__delete",
      "Read",
      "Glob",
      "Grep",
      // Only request_action of the group's server, by its exact name.
      "mcp__bastion_group__confirm_action",
      "mcp__bastion_group__",
    ]) {
      await expect(canUseTool(refused, {}, context)).resolves.toMatchObject({ behavior: "deny" });
    }
    for (const allowed of [
      "WebSearch",
      "WebFetch",
      "mcp__openbot_browser__snapshot",
      "mcp__bastion_connections__call_connection_tool",
      "mcp__bastion_group__request_action",
    ]) {
      await expect(canUseTool(allowed, {}, context)).resolves.toMatchObject({ behavior: "allow" });
    }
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

  it("leaves Claude Code's own stop markers and API errors out of a conversation read back", async () => {
    const { client, threadId } = await createMultiQueryHarness();
    const model = "claude-sonnet-5";
    const synthetic = "<synthetic>";
    await writeSession(threadId, [
      { type: "user", text: "Tell me a story" },
      { type: "assistant", model, text: "Once upon" },
      { type: "user", text: "[Request interrupted by user]" },
      { type: "user", text: "Run the tests" },
      { type: "assistant", model, text: "Running them." },
      { type: "user", text: "[Request interrupted by user for tool use]" },
      { type: "assistant", model: synthetic, text: "No response requested." },
      { type: "user", text: "Why do I see [Request interrupted by user]?" },
      { type: "assistant", model: synthetic, text: "API Error: 529 Overloaded" },
      { type: "user", text: "Say it" },
      { type: "assistant", model, text: "No response requested." },
      { type: "user", text: "Look it up" },
      { type: "assistant", model, text: "Looking." },
      { type: "assistant", model: synthetic, text: "Credit balance is too low" },
    ]);

    const { thread } = await client.request<ThreadResponse>("thread/read", { threadId });

    expect(thread.turns?.map((turn) => turn.error?.message)).toEqual([
      undefined,
      undefined,
      "API Error: 529 Overloaded",
      undefined,
      "Credit balance is too low",
    ]);
    const texts = thread.turns?.map((turn) => [
      turn.status,
      ...(turn.items ?? []).map((item) =>
        item.type === "userMessage" ? (item.content as Array<{ text: string }>)[0].text : item.text,
      ),
    ]);
    expect(texts).toEqual([
      ["completed", "Tell me a story", "Once upon"],
      ["completed", "Run the tests", "Running them."],
      ["failed", "Why do I see [Request interrupted by user]?"],
      ["completed", "Say it", "No response requested."],
      ["failed", "Look it up", "Looking."],
    ]);
    await client.stop();
  });
});

/** Writes a session file where Claude Code keeps it, under a config folder of this test. */
async function writeSession(
  threadId: string,
  messages: Array<{ type: "user" | "assistant"; model?: string; text: string }>,
): Promise<void> {
  const cwd = await realpath(root as string);
  const configDir = join(cwd, "claude-config");
  vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
  const project = join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(project, { recursive: true });
  let parentUuid: string | null = null;
  const lines = messages.map(({ type, model, text }) => {
    const uuid = randomUUID();
    const line = JSON.stringify({
      parentUuid,
      isSidechain: false,
      type,
      uuid,
      timestamp: "2026-12-26T14:19:03.119Z",
      cwd,
      sessionId: threadId,
      message: { role: type, ...(model ? { model } : {}), content: [{ type: "text", text }] },
    });
    parentUuid = uuid;
    return line;
  });
  await writeFile(join(project, `${threadId}.jsonl`), `${lines.join("\n")}\n`);
}

interface RecordedQuery {
  options: Record<string, unknown>;
  prompt: unknown;
  output: TestQueue<SDKMessage>;
  closed: boolean;
}

async function createMultiQueryHarness(): Promise<{
  client: ClaudeAgentClient;
  queries: RecordedQuery[];
  notifications: Array<{ method: string; params: unknown }>;
  exits: unknown[];
  threadId: string;
}> {
  root = await mkdtemp(join(tmpdir(), "openbot-claude-client-"));
  const queries: RecordedQuery[] = [];
  const client = new ClaudeAgentClient(
    { executable: "/bin/true", version: "2.1.231" },
    (params) => {
      const output = new TestQueue<SDKMessage>();
      const recorded: RecordedQuery = {
        options: (params.options ?? {}) as Record<string, unknown>,
        prompt: params.prompt,
        output,
        closed: false,
      };
      const generator = output[Symbol.asyncIterator]() as Query;
      Object.assign(generator, {
        [Symbol.asyncIterator]: () => generator,
        interrupt: async () => undefined,
        setModel: async () => undefined,
        setMaxThinkingTokens: async () => undefined,
        close: () => {
          recorded.closed = true;
          output.close();
        },
      });
      queries.push(recorded);
      return generator;
    },
  );
  const notifications: Array<{ method: string; params: unknown }> = [];
  const exits: unknown[] = [];
  client.on("notification", (notification) => notifications.push(notification));
  client.on("exit", (error) => exits.push(error));
  client.start();
  const thread = await client.request<{ thread: { id: string } }>("thread/start", {
    cwd: root,
    model: "claude-sonnet-5",
    developerInstructions: "Be concise.",
    runtimeWorkspaceRoots: [root],
  });
  return { client, queries, notifications, exits, threadId: thread.thread.id };
}

function resumeParams(threadId: string, developerInstructions: string): Record<string, unknown> {
  return {
    threadId,
    cwd: root,
    model: "claude-sonnet-5",
    developerInstructions,
    runtimeWorkspaceRoots: [root],
  };
}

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

/** A message Claude Code wrote itself, such as a local command's output. */
function syntheticMessage(threadId: string, text: string): SDKMessage {
  return {
    ...assistantMessage(threadId, randomUUID(), text),
    message: { model: "<synthetic>", content: [{ type: "text", text }] },
  } as unknown as SDKMessage;
}

/** What Claude Code emits when the API fails a turn: the error as a message, then the result. */
function apiFailure(
  threadId: string,
  turnId: string,
  kind: string | undefined,
  text: string,
): [SDKMessage, SDKMessage] {
  return [
    {
      ...syntheticMessage(threadId, text),
      ...(kind ? { error: kind } : {}),
      is_api_error_message: true,
    } as unknown as SDKMessage,
    {
      ...resultMessage(threadId, turnId, text),
      is_error: true,
      terminal_reason: "api_error",
    } as SDKMessage,
  ];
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
  readonly #waiters: Array<{
    resolve: (result: IteratorResult<T>) => void;
    reject: (error: Error) => void;
  }> = [];
  #closed = false;
  #error: Error | null = null;

  /** Makes the stream throw, like a query whose process failed. */
  fail(error: Error): void {
    this.#error = error;
    for (const waiter of this.#waiters.splice(0)) waiter.reject(error);
  }

  push(value: T): void {
    const waiter = this.#waiters.shift();
    if (waiter) waiter.resolve({ done: false, value });
    else this.#values.push(value);
  }

  close(): void {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter.resolve({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const value = this.#values.shift();
        if (value) return Promise.resolve({ done: false, value });
        if (this.#error) return Promise.reject(this.#error);
        if (this.#closed) return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }));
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
