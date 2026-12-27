// @vitest-environment node

import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  HookCallback,
  HookInput,
  McpSdkServerConfigWithInstance,
  Options,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isMissingSession } from "./agent-service";
import {
  ClaudeAgentClient,
  GROUP_VOICE_DISALLOWED_TOOLS,
  RESEARCH_CHILD_DISALLOWED_TOOLS,
} from "./claude-client";
import { snapshotFromThread } from "./conversation-snapshots";
import { recoveredEvents } from "./memory/recovered-tools";
import { composeTurnHead, instructionsBlock, turnHeadBlock } from "./memory/turn-head";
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
    // In a research child, whose chat shows each tool use as a step, Bastion's tools included.
    // An agent's own conversation reports only Claude's own tools: see "native tools" below.
    const { client, notifications, output, threadId } = await createHarness({
      toolProfile: "research-child",
    });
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

  /** How Claude Code 2.1.357 ends a query that resumes a session it does not have. */
  const lostText = (threadId: string) => `No conversation found with session ID: ${threadId}`;
  const lostResult = (threadId: string) =>
    ({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: [lostText(threadId)],
    }) as unknown as SDKMessage;
  function lose(query: RecordedQuery | undefined, threadId: string): void {
    query?.output.push(lostResult(threadId));
    query?.output.fail(new Error(`Claude Code returned an error result: ${lostText(threadId)}`));
  }
  const LOST = "77777777-7777-4777-8777-777777777777";
  const turnA = "0f7ec6f9-7a39-4e8a-9a3c-2f6d6f1f0b11";
  const turnB = "6a1d0c43-5b8e-4f4e-9d0a-3c2b1a0f9e88";
  const turnC = "8c0b1d52-0f1e-4c55-8a53-1f6a9ad0c7f3";
  type Told = Array<{ method: string; params: unknown }>;
  const ofThread = (told: Told, threadId: string, method: string) =>
    told
      .filter((event) => event.method === method)
      .map((event) => event.params as Record<string, unknown>)
      .filter((params) => params.threadId === threadId);

  it("fails only the thread whose session is lost, with one error, while another works", async () => {
    const { client, queries, threadId, notifications, exits } = await createMultiQueryHarness();
    await startTurn(client, threadId, turnA);
    // Twice: the id is resumed again after its loss, and fails again.
    for (const [index, turnId] of [turnB, turnC].entries()) {
      notifications.length = 0;
      await client.request("thread/resume", resumeParams(LOST, "Be concise."));
      const query = queries[index + 1];
      expect(query?.options).toMatchObject({ resume: LOST });
      await startTurn(client, LOST, turnId);
      lose(query, LOST);
      await waitFor(() => ofThread(notifications, LOST, "turn/completed").length > 0);
      await settled();
      expect(ofThread(notifications, LOST, "turn/completed")).toEqual([
        { threadId: LOST, turn: { id: turnId, status: "failed" } },
      ]);
      expect(ofThread(notifications, LOST, "error")).toEqual([
        { threadId: LOST, turnId, message: lostText(LOST) },
      ]);
      expect(query?.closed).toBe(true);
    }
    expect(exits).toEqual([]);
    expect(client.running).toBe(true);

    // The other thread's turn goes on, and a new thread starts.
    expect(queries[0]?.closed).toBe(false);
    queries[0]?.output.push(resultMessage(threadId, turnA, "Done."));
    await waitFor(() => ofThread(notifications, threadId, "turn/completed").length === 1);
    expect(ofThread(notifications, threadId, "turn/completed")).toEqual([
      { threadId, turn: { id: turnA, status: "completed" } },
    ]);
    expect(ofThread(notifications, threadId, "error")).toEqual([]);
    await expect(
      client.request("thread/start", { cwd: root, developerInstructions: "x" }),
    ).resolves.toMatchObject({ thread: { id: expect.any(String) } });
    expect(queries).toHaveLength(4);
    await client.stop();
  });

  it("tells a loss from a success that is an error, but not once the API was asked", async () => {
    for (const asked of [false, true]) {
      const { client, queries, notifications, exits } = await createMultiQueryHarness();
      await client.request("thread/resume", resumeParams(LOST, "Be concise."));
      await startTurn(client, LOST, turnA);
      const [error, result] = apiFailure(LOST, turnA, "server_error", lostText(LOST));
      if (asked) queries[1]?.output.push(error);
      queries[1]?.output.push(result);
      await waitFor(() => ofThread(notifications, LOST, "turn/completed").length > 0);
      expect(ofThread(notifications, LOST, "turn/completed")).toEqual([
        { threadId: LOST, turn: { id: turnA, status: "failed" } },
      ]);
      expect(queries[1]?.closed).toBe(!asked);
      expect(exits).toEqual([]);
      await client.stop();
    }
  });

  it.each(["Be concise.", "New prompt."])(
    "gives a new query to a resume (%s) that answers the loss before the old process ended",
    async (prompt) => {
      const { client, queries, notifications, exits } = await createMultiQueryHarness();
      await client.request("thread/resume", resumeParams(LOST, "Be concise."));
      await startTurn(client, LOST, turnA);
      let next: Promise<unknown> | null = null;
      client.on("notification", ({ method }) => {
        if (method !== "turn/completed" || next) return;
        next = client
          .request("thread/resume", resumeParams(LOST, prompt))
          .then(() => startTurn(client, LOST, turnB));
      });
      // Claude Code tells the loss some 10 ms before its process ends.
      queries[1]?.output.push(lostResult(LOST));
      await waitFor(() => next !== null);
      await next;
      expect(queries).toHaveLength(3);
      expect(queries[2]?.options).toMatchObject({
        resume: LOST,
        systemPrompt: { append: prompt },
      });
      expect(ofThread(notifications, LOST, "error")).toHaveLength(1);
      expect(exits).toEqual([]);
      await client.stop();
    },
  );

  it("tells a loss that shows with no turn running in the next turn, once", async () => {
    const { client, queries, notifications, exits } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(LOST, "Be concise."));
    lose(queries[1], LOST);
    await waitFor(() => queries[1]?.closed === true);
    await settled();
    expect(notifications).toEqual([]);

    await startTurn(client, LOST, turnA);
    expect(queries).toHaveLength(3);
    lose(queries[2], LOST);
    await waitFor(() => ofThread(notifications, LOST, "turn/completed").length > 0);
    await settled();
    expect(ofThread(notifications, LOST, "error")).toEqual([
      { threadId: LOST, turnId: turnA, message: lostText(LOST) },
    ]);
    expect(exits).toEqual([]);
    await client.stop();
  });

  it("tells a loss that shows while a turn sets its model in that turn", async () => {
    const { client, queries, notifications, exits } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(LOST, "Be concise."));
    // The CLI is gone before it takes the setting, each time it is asked.
    const setModel = vi.fn(async () => {
      lose(queries[1], LOST);
      await waitFor(() => queries[1]?.closed === true);
      throw new Error("Query closed before response received");
    });
    Object.assign(queries[1]?.generator as Query, { setModel });
    await client.request("turn/start", {
      threadId: LOST,
      model: "claude-opus-5",
      clientUserMessageId: turnA,
      input: [{ type: "text", text: "Hello" }],
    });
    expect(setModel).toHaveBeenCalledTimes(1);
    expect(queries).toHaveLength(3);
    expect(queries[2]?.options).toMatchObject({ resume: LOST, model: "claude-opus-5" });
    lose(queries[2], LOST);
    await waitFor(() => ofThread(notifications, LOST, "turn/completed").length > 0);
    expect(ofThread(notifications, LOST, "error")).toHaveLength(1);
    expect(exits).toEqual([]);
    await client.stop();
  });

  it("keeps nothing of sessions that were lost and replaced", async () => {
    const lostIds = Array.from(
      { length: 20 },
      (_, index) => `77777777-7777-4777-8777-${String(index).padStart(12, "0")}`,
    );
    // Every collection that was given one of the ids, whoever owns it.
    const holders = new Set<Map<unknown, unknown> | Set<unknown>>();
    const { set } = Map.prototype;
    const { add } = Set.prototype;
    const setSpy = vi.spyOn(Map.prototype, "set").mockImplementation(function (
      this: Map<unknown, unknown>,
      key,
      value,
    ) {
      if (lostIds.includes(key as string)) add.call(holders, this);
      return set.call(this, key, value);
    });
    const addSpy = vi.spyOn(Set.prototype, "add").mockImplementation(function (
      this: Set<unknown>,
      value,
    ) {
      if (lostIds.includes(value as string)) add.call(holders, this);
      return add.call(this, value);
    });
    try {
      const { client, queries, notifications, exits } = await createMultiQueryHarness();
      for (const id of lostIds) {
        await client.request("thread/resume", {
          ...resumeParams(id, "Be concise."),
          ephemeral: true,
        });
        const query = queries.at(-1);
        await startTurn(client, id, turnA);
        lose(query, id);
        await waitFor(() => ofThread(notifications, id, "turn/completed").length > 0);
        // What the service does next.
        await client.request("thread/start", { cwd: root, developerInstructions: "x" });
      }
      await settled();
      expect(holders.size).toBeGreaterThan(0);
      expect(lostIds.filter((id) => [...holders].some((held) => held.has(id)))).toEqual([]);
      await expect(startTurn(client, lostIds[0] as string, turnB)).rejects.toThrow(
        "Unknown Claude thread",
      );
      expect(exits).toEqual([]);
      await client.stop();
    } finally {
      setSpy.mockRestore();
      addSpy.mockRestore();
    }
  });

  it("gives the turn after a loss that no turn told the last instructions", async () => {
    const { client, queries, notifications } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(LOST, "Be concise."));
    await startTurn(client, LOST, turnA);
    // They wait for the end of the turn that runs.
    await client.request("thread/resume", resumeParams(LOST, "New prompt."));
    queries[1]?.output.push(resultMessage(LOST, turnA, "Done."));
    lose(queries[1], LOST);
    await waitFor(() => queries[1]?.closed === true);
    expect(ofThread(notifications, LOST, "error")).toEqual([]);
    await startTurn(client, LOST, turnB);
    expect(queries[2]?.options).toMatchObject({
      resume: LOST,
      systemPrompt: { append: "New prompt." },
    });
    await client.stop();
  });

  it("goes on with the new runtime when the lost session is resumed while a turn sets its model", async () => {
    const { client, queries, notifications, exits } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(LOST, "Be concise."));
    const setModel = vi.fn(async () => {
      lose(queries[1], LOST);
      await waitFor(() => queries[1]?.closed === true);
      await client.request("thread/resume", resumeParams(LOST, "Be concise."));
      throw new Error("ProcessTransport is not ready for writing");
    });
    Object.assign(queries[1]?.generator as Query, { setModel });
    await client.request("turn/start", {
      threadId: LOST,
      model: "claude-opus-5",
      clientUserMessageId: turnA,
      input: [{ type: "text", text: "Hello" }],
    });
    expect(setModel).toHaveBeenCalledTimes(1);
    expect(queries).toHaveLength(3);
    lose(queries[2], LOST);
    await waitFor(() => ofThread(notifications, LOST, "turn/completed").length > 0);
    expect(ofThread(notifications, LOST, "error")).toEqual([
      { threadId: LOST, turnId: turnA, message: lostText(LOST) },
    ]);
    expect(exits).toEqual([]);
    await client.stop();
  });

  it("carries the effort over to the runtime that replaces a lost one, as the model", async () => {
    const { client, queries } = await createMultiQueryHarness();
    await client.request("thread/resume", {
      ...resumeParams(LOST, "Be concise."),
      effort: "low",
    });
    const setMaxThinkingTokens = vi.fn(async () => {
      lose(queries[1], LOST);
      await waitFor(() => queries[1]?.closed === true);
      throw new Error("Query closed before response received");
    });
    Object.assign(queries[1]?.generator as Query, { setMaxThinkingTokens });
    await client.request("turn/start", {
      threadId: LOST,
      model: "claude-opus-5",
      effort: "max",
      clientUserMessageId: turnA,
      input: [{ type: "text", text: "Hello" }],
    });
    expect(setMaxThinkingTokens).toHaveBeenCalledTimes(1);
    expect(queries[2]?.options).toMatchObject({
      resume: LOST,
      model: "claude-opus-5",
      effort: "max",
    });
    await client.stop();
  });

  it("refuses a turn whose model a healthy session does not take, once", async () => {
    const { client, queries, threadId, exits } = await createMultiQueryHarness();
    // Taken in the end, so that a turn tried again and again ends as a failure of this test.
    const setModel = vi
      .fn(async () => undefined)
      .mockRejectedValueOnce(new Error("Model not available"));
    Object.assign(queries[0]?.generator as Query, { setModel });
    const turn = (turnId: string) =>
      client.request("turn/start", {
        threadId,
        model: "claude-opus-5",
        clientUserMessageId: turnId,
        input: [{ type: "text", text: "Hello" }],
      });
    await expect(turn(turnA)).rejects.toThrow("Model not available");
    expect(setModel).toHaveBeenCalledTimes(1);
    await turn(turnB);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.closed).toBe(false);
    expect(exits).toEqual([]);
    await client.stop();
  });

  it("fails only the thread when just the thrown error tells the loss, in the service's words", async () => {
    const { client, queries, notifications, exits } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(LOST, "Be concise."));
    await startTurn(client, LOST, turnA);
    queries[1]?.output.fail(new Error(`Claude Code returned an error result: ${lostText(LOST)}`));
    await waitFor(() => ofThread(notifications, LOST, "turn/completed").length > 0);
    await settled();
    const errors = ofThread(notifications, LOST, "error");
    expect(errors).toEqual([
      {
        threadId: LOST,
        turnId: turnA,
        message: `Claude Code returned an error result: ${lostText(LOST)}`,
      },
    ]);
    expect(isMissingSession("claude", errors[0]?.message, LOST)).toBe(true);
    expect(ofThread(notifications, LOST, "turn/completed")).toEqual([
      { threadId: LOST, turn: { id: turnA, status: "failed" } },
    ]);
    expect(exits).toEqual([]);
    expect(client.running).toBe(true);
    await client.stop();
  });

  // The adapter forgets a lost thread, so it must take for a loss what the service does: no more,
  // or the service would send turns to a thread that is gone; and no less.
  const OTHER = "77777777-7777-4777-8777-777777777778";
  it.each([
    ["another failure", "API Error: 500", false],
    ["the sentence about another session", lostText(OTHER), false],
    [
      "a quote about another session",
      `Error: Command failed: claude --resume ${OTHER}\n${lostText(OTHER)}`,
      false,
    ],
    ["this session's id with more behind it", lostText(`${LOST}-2`), false],
    ["the sentence in the middle of a line", `The tool said: ${lostText(LOST)}`, false],
    ["the sentence without an id", "No conversation found with session ID", false],
    ["the bare words in a longer text", "MCP server: session not found", false],
    ["this session's sentence", lostText(LOST), true],
    ["this session's sentence after another error", `Exit code 1\n${lostText(LOST)}`, true],
    ["the bare words alone", "session not found", true],
  ])("a turn that fails with %s: lost only if the service says so", async (_name, says, lost) => {
    const { client, queries, notifications, exits } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(LOST, "Be concise."));
    await startTurn(client, LOST, turnA);
    // The query stays open.
    queries[1]?.output.push({
      ...lostResult(LOST),
      errors: says.split("\n"),
    } as unknown as SDKMessage);
    await waitFor(() => ofThread(notifications, LOST, "turn/completed").length > 0);
    expect(ofThread(notifications, LOST, "error")).toEqual([
      { threadId: LOST, turnId: turnA, message: says },
    ]);
    expect(isMissingSession("claude", says, LOST)).toBe(lost);
    expect(queries[1]?.closed).toBe(lost);
    if (!lost) {
      await startTurn(client, LOST, turnB);
      expect(queries).toHaveLength(2);
      queries[1]?.output.push(resultMessage(LOST, turnB, "Done."));
      await waitFor(() => ofThread(notifications, LOST, "turn/completed").length === 2);
      expect(ofThread(notifications, LOST, "turn/completed")[1]).toMatchObject({
        turn: { id: turnB, status: "completed" },
      });
    }
    expect(exits).toEqual([]);
    await client.stop();
  });

  it("takes no turn that had already answered for the proof of a loss", async () => {
    const { client, queries, notifications, exits } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(LOST, "Be concise."));
    await startTurn(client, LOST, turnA);
    queries[1]?.output.push(assistantMessage(LOST, "m1", "Working."));
    queries[1]?.output.push(lostResult(LOST));
    await waitFor(() => ofThread(notifications, LOST, "turn/completed").length === 1);
    expect(queries[1]?.closed).toBe(false);

    // The service keeps such a session and sends the next turn without a resume: also when the
    // process ended, that turn is taken.
    await startTurn(client, LOST, turnB);
    expect(queries).toHaveLength(2);
    queries[1]?.output.push(assistantMessage(LOST, "m2", "Working."));
    queries[1]?.output.fail(new Error(lostText(LOST)));
    await waitFor(() => ofThread(notifications, LOST, "turn/completed").length === 2);
    await startTurn(client, LOST, turnC);
    expect(queries).toHaveLength(3);
    expect(queries[2]?.options).toMatchObject({ resume: LOST });
    expect(exits).toEqual([]);
    await client.stop();
  });

  it("still stops the client when a resumed first runtime fails in another way", async () => {
    const { client, queries, notifications, exits } = await createMultiQueryHarness();
    await client.request("thread/resume", resumeParams(LOST, "Be concise."));
    await startTurn(client, LOST, turnA);
    queries[1]?.output.fail(new Error("Claude process crashed"));
    await waitFor(() => exits.length === 1);
    expect(client.running).toBe(false);
    expect(ofThread(notifications, LOST, "error")).toHaveLength(1);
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

describe("ClaudeAgentClient one-shot that is no answer", () => {
  async function generate(
    result: Record<string, unknown>,
    before: (abort: AbortController, query: RecordedQuery) => void = () => undefined,
  ) {
    const { client, queries, exits } = await createMultiQueryHarness();
    const abort = new AbortController();
    const used: unknown[] = [];
    const answer = client.generateOnce({
      model: "claude-haiku-4-5",
      system: "s",
      prompt: "p",
      cwd: "/",
      signal: abort.signal,
      onUsage: (usage) => used.push(usage),
    });
    await waitFor(() => queries.length === 2);
    const query = queries[1] as RecordedQuery;
    before(abort, query);
    query.output.push({
      ...resultMessage("s", "t1", "Answer."),
      usage: { input_tokens: 100, output_tokens: 5 },
      ...result,
    } as unknown as SDKMessage);
    const outcome = await answer.catch((error: Error) => error);
    expect(query.closed).toBe(true);
    expect(exits).toEqual([]);
    await client.stop();
    return { outcome, used };
  }

  it("rejects a result that is an error, with the provider's text", async () => {
    const { outcome, used } = await generate({ is_error: true, result: "API Error: 400 bad" });
    expect(outcome).toBeInstanceOf(Error);
    expect(outcome).toMatchObject({ message: "API Error: 400 bad" });
    expect(used).toEqual([{ inputTokens: 100, outputTokens: 5 }]);
    // Without a text of its own, a plain one. An API error is never gathered with the texts, so what
    // came before is what the model itself said, and that is not why it failed.
    expect(
      (
        await generate({ is_error: true, result: "" }, (_abort, { output }) =>
          output.push(assistantMessage("s", "m1", "API Error: 500")),
        )
      ).outcome,
    ).toMatchObject({ message: "Claude could not answer." });
    expect((await generate({ is_error: true, result: "" })).outcome).toMatchObject({
      message: "Claude could not answer.",
    });
    expect((await generate({ is_error: false })).outcome).toBe("Answer.");
  });

  it.each(["", "No response requested."])(
    "gives a plain reason for an API error whose result says nothing: %j",
    async (result) => {
      const { outcome, used } = await generate({ is_error: true, result }, (_abort, { output }) => {
        output.push(apiFailure("s", "t1", "rate_limit", "It failed")[0]);
      });
      expect(outcome).toBeInstanceOf(Error);
      expect(outcome).toMatchObject({ message: "Claude could not answer." });
      expect(used).toEqual([{ inputTokens: 100, outputTokens: 5 }]);
    },
  );

  it("gives only what the model said when it went on after an API error", async () => {
    const { outcome } = await generate({ is_error: false, result: "" }, (_abort, { output }) => {
      output.push(apiFailure("s", "t1", "server_error", "API Error: 500")[0]);
      output.push(assistantMessage("s", "m1", "The label."));
    });
    expect(outcome).toBe("The label.");
  });

  it("rejects when no result came, whatever was said before", async () => {
    for (const before of [["API Error: 500"], ["Half an", "answer"], []]) {
      const { client, queries, exits } = await createMultiQueryHarness();
      const outcome = client
        .generateOnce({ model: "claude-haiku-4-5", system: "s", prompt: "p", cwd: "/" })
        .catch((error: Error) => error);
      await waitFor(() => queries.length === 2);
      for (const [index, text] of before.entries()) {
        queries[1]?.output.push(assistantMessage("s", `m${index}`, text));
      }
      queries[1]?.output.close();
      expect(await outcome).toBeInstanceOf(Error);
      expect(await outcome).toMatchObject({ message: "Claude could not answer." });
      expect(queries[1]?.closed).toBe(true);
      expect(exits).toEqual([]);
      await client.stop();
    }
  });

  it("returns an empty answer that is a success as it is", async () => {
    expect((await generate({ is_error: false, result: "" })).outcome).toBe("");
  });

  it("rejects an answer that comes after the abort, and still tells its use", async () => {
    const { outcome, used } = await generate({}, (abort, { output }) => {
      abort.abort();
      output.push(assistantMessage("s", "m1", "Answer."));
    });
    expect(outcome).toBeInstanceOf(Error);
    expect(outcome).toMatchObject({ message: "Claude generation was stopped." });
    expect(used).toEqual([{ inputTokens: 100, outputTokens: 5 }]);
  });
});

describe("ClaudeAgentClient one-shot use", () => {
  async function generate(end: (query: RecordedQuery) => void) {
    const { client, queries } = await createMultiQueryHarness();
    const used: unknown[] = [];
    const answer = client.generateOnce({
      model: "claude-haiku-4-5",
      system: "s",
      prompt: "p",
      cwd: "/",
      onUsage: (usage) => {
        used.push(usage);
        throw new Error("a listener's own failure");
      },
    });
    await waitFor(() => queries.length === 2);
    end(queries[1] as RecordedQuery);
    const outcome = await answer.catch((error: Error) => error);
    await client.stop();
    return { used, outcome };
  }
  const usage = {
    input_tokens: 100,
    cache_creation_input_tokens: 20,
    cache_read_input_tokens: 3_000,
    output_tokens: 5,
  };

  it("tells the result's tokens once, with what the cache held as input", async () => {
    const { used, outcome } = await generate(({ output }) =>
      output.push({ ...resultMessage("s", "t1", "ok"), usage } as unknown as SDKMessage),
    );
    expect(outcome).toBe("ok");
    expect(used).toEqual([{ inputTokens: 3_120, outputTokens: 5 }]);
  });

  it("tells the tokens of a generation that failed", async () => {
    const { used, outcome } = await generate(({ output }) =>
      output.push({
        type: "result",
        subtype: "error_max_turns",
        errors: ["Reached max turns"],
        usage,
      } as unknown as SDKMessage),
    );
    expect(outcome).toMatchObject({ message: "Reached max turns" });
    expect(used).toEqual([{ inputTokens: 3_120, outputTokens: 5 }]);
  });

  it("tells nothing when the result counts nothing or no result came", async () => {
    for (const nothing of [
      undefined,
      null,
      { input_tokens: "100", output_tokens: 5 },
      { input_tokens: Number.NaN, output_tokens: 5 },
      // Claude Code's result when the API refused the request.
      { input_tokens: 0, output_tokens: 0 },
    ]) {
      const { used } = await generate(({ output }) =>
        output.push({
          ...resultMessage("s", "t1", "ok"),
          usage: nothing,
        } as unknown as SDKMessage),
      );
      expect(used).toEqual([]);
    }
    expect((await generate(({ output }) => output.close())).used).toEqual([]);
  });
});

describe("ClaudeAgentClient compaction", () => {
  const turnId = "33333333-3333-4333-8333-333333333333";

  /** As Claude Code 2.1.357 sends it; `metadata` undefined leaves it out. */
  function boundary(uuid: string, metadata: unknown, extra: object = {}): SDKMessage {
    return {
      type: "system",
      subtype: "compact_boundary",
      session_id: "s",
      uuid,
      compact_metadata: metadata,
      ...extra,
    } as unknown as SDKMessage;
  }
  const automatic = {
    trigger: "auto",
    pre_tokens: 195_591,
    post_tokens: 3_428,
    cumulative_dropped_tokens: 192_163,
    duration_ms: 19,
  };
  const compactions = (notifications: Array<{ method: string; params: unknown }>) =>
    completedItems(notifications).filter(({ item }) => item.type === "contextCompaction");

  it("reports a manual and an automatic compaction in their turn, with numbers and trigger", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    await startTurn(client, threadId, turnId);
    output.push(boundary("b-1", { trigger: "manual", pre_tokens: 105, post_tokens: 2_704 }));
    output.push(boundary("b-2", automatic));
    output.push(resultMessage(threadId, turnId, "Done"));
    await waitFor(() => turnStatuses(notifications).length === 1);
    expect(compactions(notifications)).toEqual([
      {
        threadId,
        turnId,
        item: {
          type: "contextCompaction",
          id: "b-1",
          usedTokens: 105,
          postTokens: 2_704,
          trigger: "manual",
        },
      },
      {
        threadId,
        turnId,
        item: {
          type: "contextCompaction",
          id: "b-2",
          usedTokens: 195_591,
          postTokens: 3_428,
          trigger: "auto",
        },
      },
    ]);
    expect(notifications.map(({ method }) => method)).not.toContain("thread/tokenUsage/updated");
    await client.stop();
  });

  it("reports a compaction with no turn running", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    output.push(boundary("b-1", automatic));
    await waitFor(() => compactions(notifications).length === 1);
    expect(compactions(notifications)[0]).toMatchObject({
      threadId,
      turnId: "between:b-1",
      item: { id: "b-1", trigger: "auto" },
    });
    await client.stop();
  });

  it("leaves out numbers that are not numbers and an unknown trigger", async () => {
    const { client, notifications, output } = await createHarness();
    output.push(boundary("b-1", undefined));
    output.push(boundary("b-2", null));
    output.push(boundary("b-3", { trigger: "other", pre_tokens: "105", post_tokens: Number.NaN }));
    output.push(boundary("b-4", { trigger: 7, pre_tokens: -1, post_tokens: 12 }));
    await waitFor(() => compactions(notifications).length === 4);
    expect(compactions(notifications).map(({ item }) => item)).toEqual([
      { type: "contextCompaction", id: "b-1" },
      { type: "contextCompaction", id: "b-2" },
      { type: "contextCompaction", id: "b-3" },
      { type: "contextCompaction", id: "b-4", postTokens: 12 },
    ]);
    await client.stop();
  });

  it("reports none for a child, a step, a one-off session or a sub-agent, nor for other system messages", async () => {
    for (const params of [
      { toolProfile: "research-child" },
      { toolProfile: "workflow-step" },
      { toolProfile: "research-child", ephemeral: true },
      { ephemeral: true },
    ]) {
      const { client, notifications, output, threadId } = await createHarness(params);
      await startTurn(client, threadId, turnId);
      output.push(boundary("b-1", automatic));
      output.push(resultMessage(threadId, turnId, "Done"));
      await waitFor(() => turnStatuses(notifications).length === 1);
      expect(compactions(notifications)).toEqual([]);
      await client.stop();
    }
    const { client, notifications, output, threadId } = await createHarness();
    await startTurn(client, threadId, turnId);
    output.push(boundary("b-1", automatic, { parent_tool_use_id: "toolu_1" }));
    output.push({ type: "system", subtype: "status", status: "compacting" } as never);
    output.push({ type: "system", subtype: "not_known_yet", compact_metadata: automatic } as never);
    output.push(resultMessage(threadId, turnId, "Done"));
    await waitFor(() => turnStatuses(notifications).length === 1);
    expect(compactions(notifications)).toEqual([]);
    await client.stop();
  });

  it("reports none of a one-shot generation", async () => {
    const { client, queries, notifications } = await createMultiQueryHarness();
    const answer = client.generateOnce({
      model: "claude-haiku-4-5",
      system: "s",
      prompt: "p",
      cwd: "/",
    });
    await waitFor(() => queries.length === 2);
    queries[1]?.output.push(boundary("b-1", automatic));
    queries[1]?.output.push(resultMessage("s", "t1", "ok"));
    expect(await answer).toBe("ok");
    expect(compactions(notifications)).toEqual([]);
    await client.stop();
  });

  it("drops a compaction that comes after the client stopped", async () => {
    const { client, notifications, output } = await createHarness();
    const stopped = client.stop();
    output.push(boundary("b-1", automatic));
    await stopped;
    expect(compactions(notifications)).toEqual([]);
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

describe("ClaudeAgentClient dynamic namespaces", () => {
  it("offers an agent the tools of a namespace the service passes, beside its own servers", async () => {
    const harness = await createProfileHarness();
    const { client, options } = harness;
    await client.request("thread/start", agentThread(harness.root, AGENT_TOOLS));

    const started = options[0];
    expect(Object.keys(started.mcpServers as object)).toEqual([
      "openbot_browser",
      "openbot",
      "bastion_connections",
      "bastion_memory",
    ]);
    const mcp = await connect(started, "bastion_memory");
    const listed = (await mcp.listTools()).tools;
    expect(listed.map((tool) => [tool.name, tool.description])).toEqual([
      ["search", "Search the record of this conversation."],
      ["open", "Read one entry in full."],
      ["timeline", "List what happened in a period."],
    ]);
    for (const spec of MEMORY_NAMESPACE.tools) {
      const schema = listed.find((tool) => tool.name === spec.name)?.inputSchema;
      expect(Object.keys(schema?.properties ?? {})).toEqual(
        Object.keys(spec.inputSchema.properties),
      );
      expect(schema?.required).toEqual(spec.inputSchema.required);
    }
    // Every argument is described to the model, the optional ones too.
    const search = listed.find((tool) => tool.name === "search")?.inputSchema.properties;
    expect(search).toMatchObject({
      query: { type: "string", description: "Words to look for." },
      from: { type: "string", description: "First day, as YYYY-MM-DD." },
      types: {
        type: "array",
        description: "Who said it.",
        items: { type: "string", enum: ["person", "agent", "tool", "other"] },
      },
      limit: { description: "How many entries." },
    });
    // Always in the prompt, not behind Claude Code's tool search.
    expect(listed.map((tool) => tool._meta)).toEqual(
      listed.map(() => ({ "anthropic/alwaysLoad": true })),
    );

    // The adapter's own servers stay as they were: nothing in them comes from the declaration.
    const openbot = await connect(started, "openbot");
    const ownTools = (await openbot.listTools()).tools;
    expect(ownTools.map((tool) => tool.name)).toEqual(["list_agents", "send_message"]);
    expect(ownTools.map((tool) => tool._meta)).toEqual([undefined, undefined]);
    await mcp.close();
    await openbot.close();
    await client.stop();
  });

  it("gives none to a workflow step that may research: its openbot server has that tool alone", async () => {
    const { client, options, root } = await createProfileHarness();
    await client.request("thread/start", {
      ...agentThread(root, [
        ...AGENT_TOOLS,
        { type: "namespace", name: "openbot", description: "", tools: [STEP_RESEARCH_TOOL] },
      ]),
      toolProfile: "workflow-step",
      ephemeral: true,
    });
    expect(serverNames(options[0]).sort()).toEqual([
      "bastion_connections",
      "openbot",
      "openbot_browser",
    ]);
    const openbot = await connect(options[0], "openbot");
    expect((await openbot.listTools()).tools.map((tool) => tool.name)).toEqual(["research"]);
    await openbot.close();
    await client.stop();
  });

  it("gives none to a research child, a workflow step or a setup session", async () => {
    const harness = await createProfileHarness();
    const { client, options } = harness;
    const started = async (session: Record<string, unknown>) => {
      const thread = await client.request<{ thread: { id: string } }>("thread/start", {
        ...agentThread(harness.root, AGENT_TOOLS),
        ...session,
      });
      return { threadId: thread.thread.id, servers: serverNames(options.at(-1)) };
    };

    expect((await started({ toolProfile: "research-child", ephemeral: true })).servers).toEqual([
      "openbot_browser",
      "bastion_connections",
      "openbot_research",
    ]);
    expect((await started({ toolProfile: "workflow-step", ephemeral: true })).servers).toEqual([
      "openbot_browser",
      "bastion_connections",
    ]);
    // A child is one by its profile, whatever else its start says.
    expect((await started({ toolProfile: "research-child", ephemeral: false })).servers).toEqual([
      "openbot_browser",
      "bastion_connections",
      "openbot_research",
    ]);
    // A setup session has no profile of its own: it is a one-off session, not an agent's.
    const setup = await started({ ephemeral: true });
    expect(setup.servers).toEqual(["openbot_browser", "openbot", "bastion_connections"]);

    // It stays one when it is resumed without saying so again.
    await client.request("thread/resume", {
      ...agentThread(harness.root, AGENT_TOOLS),
      ephemeral: undefined,
      threadId: setup.threadId,
      developerInstructions: "Other instructions.",
    });
    expect(options).toHaveLength(5);
    expect(options[4].resume).toBe(setup.threadId);
    expect(serverNames(options[4])).toEqual(["openbot_browser", "openbot", "bastion_connections"]);

    // So does a one-off session that is first seen when it is resumed.
    const unseen = "0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e";
    await client.request("thread/resume", {
      ...agentThread(harness.root, AGENT_TOOLS),
      ephemeral: true,
      threadId: unseen,
    });
    expect(serverNames(options[5])).toEqual(OWN_SERVERS);
    await client.request("thread/resume", {
      ...agentThread(harness.root, AGENT_TOOLS),
      ephemeral: undefined,
      threadId: unseen,
      developerInstructions: "Other instructions.",
    });
    expect(options).toHaveLength(7);
    expect(options[6].resume).toBe(unseen);
    expect(serverNames(options[6])).toEqual(OWN_SERVERS);
    await client.stop();
  });

  it("sends a call to the service like one of its own tools and returns the result to the model", async () => {
    const found = [
      '1 entry for "licitacao".',
      "#12 [2026-12-01 09:30 Tue] person: A licitação 2026/001.234-5 abre amanhã.",
    ];
    const harness = await createProfileHarness((client, requestId) =>
      client.respond(requestId, {
        success: true,
        contentItems: found.map((text) => ({ type: "inputText", text })),
      }),
    );
    const { client, options, requests } = harness;
    const thread = await client.request<{ thread: { id: string } }>(
      "thread/start",
      agentThread(harness.root, AGENT_TOOLS),
    );
    const turnId = "7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a";
    await startTurn(client, thread.thread.id, turnId);
    const mcp = await connect(options[0], "bastion_memory");

    const result = await mcp.callTool({
      name: "search",
      arguments: { query: "licitacao", types: ["person", "tool"], limit: 5 },
    });

    expect(result).toMatchObject({
      content: found.map((text) => ({ type: "text", text })),
      isError: false,
    });
    // The same request as a tool of the adapter's own servers, with nothing added.
    expect(requests).toEqual([
      {
        id: expect.any(String),
        method: "item/tool/call",
        params: {
          threadId: thread.thread.id,
          turnId,
          callId: expect.any(String),
          namespace: "bastion_memory",
          tool: "search",
          arguments: { query: "licitacao", types: ["person", "tool"], limit: 5 },
        },
      },
    ]);
    await mcp.close();
    await client.stop();
  });

  it("takes null for an optional argument as the argument being absent", async () => {
    const harness = await createProfileHarness((client, requestId) =>
      client.respond(requestId, { success: true, contentItems: [] }),
    );
    const { client, options, requests } = harness;
    const nullable = {
      type: "object",
      properties: { note: { type: ["string", "null"] }, text: { type: "string" } },
      required: ["text"],
    };
    await client.request(
      "thread/start",
      agentThread(harness.root, [
        ...AGENT_TOOLS,
        {
          type: "namespace",
          name: "bastion_notes",
          tools: [{ type: "function", name: "add", inputSchema: nullable }],
        },
      ]),
    );
    const mcp = await connect(options[0], "bastion_memory");
    const sent = () => (requests.at(-1)?.params as { arguments: unknown } | undefined)?.arguments;

    const nulls = { query: "x", from: null, types: null, limit: null };
    expect(await mcp.callTool({ name: "search", arguments: nulls })).toMatchObject({
      isError: false,
    });
    expect(JSON.parse(JSON.stringify(sent()))).toEqual({ query: "x" });
    expect(Object.values(sent() as object)).not.toContain(null);
    // A required one is still required, and a value is still checked.
    for (const badArguments of [{ query: null }, { query: "x", limit: 99 }]) {
      expect(await mcp.callTool({ name: "search", arguments: badArguments })).toMatchObject({
        isError: true,
      });
    }
    expect(requests).toHaveLength(1);
    // An argument declared to take null gets it.
    const notes = await connect(options[0], "bastion_notes");
    await notes.callTool({ name: "add", arguments: { text: "hi", note: null } });
    expect(sent()).toEqual({ text: "hi", note: null });

    // What the model is told of the arguments does not change.
    const listed = (await mcp.listTools()).tools.find((tool) => tool.name === "search");
    expect(listed?.inputSchema.required).toEqual(["query"]);
    expect(listed?.inputSchema.properties?.from).toEqual({
      type: "string",
      description: "First day, as YYYY-MM-DD.",
    });
    await mcp.close();
    await notes.close();
    await client.stop();
  });

  it("gives an optional argument its declared default when it is absent or null", async () => {
    const harness = await createProfileHarness((client, requestId) =>
      client.respond(requestId, { success: true, contentItems: [] }),
    );
    const { client, options, requests } = harness;
    const inputSchema = {
      type: "object",
      properties: {
        text: { type: "string" },
        limit: { type: "integer", default: 10, maximum: 50, description: "How many." },
        order: { enum: ["newest", "oldest"], default: "newest" },
        note: { type: "string" },
      },
      required: ["text"],
    };
    await client.request(
      "thread/start",
      agentThread(harness.root, [
        ...AGENT_TOOLS,
        {
          type: "namespace",
          name: "bastion_notes",
          tools: [{ type: "function", name: "add", inputSchema }],
        },
      ]),
    );
    const mcp = await connect(options[0], "bastion_notes");
    const sent = async (args: Record<string, unknown>) => {
      expect(await mcp.callTool({ name: "add", arguments: args })).toMatchObject({
        isError: false,
      });
      const params = requests.at(-1)?.params as { arguments: unknown };
      return JSON.parse(JSON.stringify(params.arguments));
    };

    const defaults = { text: "hi", limit: 10, order: "newest" };
    expect(await sent({ text: "hi" })).toEqual(defaults);
    expect(await sent({ text: "hi", limit: null, order: null, note: null })).toEqual(defaults);
    expect(await sent({ text: "hi", limit: 5, order: "oldest" })).toEqual({
      text: "hi",
      limit: 5,
      order: "oldest",
    });
    expect(await mcp.callTool({ name: "add", arguments: { text: "hi", limit: 51 } })).toMatchObject(
      { isError: true },
    );

    // The model is told of the default, and that it may leave the argument out.
    const listed = (await mcp.listTools()).tools[0]?.inputSchema;
    expect(listed?.required).toEqual(["text"]);
    expect(listed?.properties?.limit).toMatchObject({
      default: 10,
      description: "How many.",
    });
    await mcp.close();
    await client.stop();
  });

  it("returns a failing result to the model as an error, with its text", async () => {
    const unavailable =
      "Memory is unavailable right now. Answer from what you can see and tell the person you could not check memory.";
    const harness = await createProfileHarness((client, requestId) =>
      client.respond(requestId, {
        success: false,
        contentItems: [{ type: "inputText", text: unavailable }],
      }),
    );
    const { client, options, requests } = harness;
    await client.request("thread/start", agentThread(harness.root, AGENT_TOOLS));
    const mcp = await connect(options[0], "bastion_memory");

    const result = await mcp.callTool({ name: "open", arguments: { id: 12 } });

    expect(result).toMatchObject({ content: [{ type: "text", text: unavailable }], isError: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.params).toMatchObject({
      namespace: "bastion_memory",
      tool: "open",
      arguments: { id: 12 },
    });
    await mcp.close();
    await client.stop();
  });

  it("tells the model when the service refuses the call or the arguments are not the declared ones", async () => {
    const harness = await createProfileHarness((client, requestId) =>
      client.respondError(requestId, {
        code: -32603,
        message: "Unsupported dynamic tool namespace: bastion_memory",
      }),
    );
    const { client, options, requests } = harness;
    await client.request("thread/start", agentThread(harness.root, AGENT_TOOLS));
    const mcp = await connect(options[0], "bastion_memory");

    // Refused by the service: the model gets the refusal as an error result.
    const refused = await mcp.callTool({ name: "timeline", arguments: { from: "2026-12-01" } });
    expect(refused).toMatchObject({
      content: [{ type: "text", text: expect.stringContaining("Unsupported dynamic tool") }],
      isError: true,
    });
    expect(requests).toHaveLength(1);

    // Arguments of another type, or a required one missing, never reach the service.
    for (const badArguments of [{ query: "x", limit: 99 }, { query: 7 }, { limit: 3 }]) {
      await expect(
        mcp.callTool({ name: "search", arguments: badArguments }),
      ).resolves.toMatchObject({ isError: true });
    }
    expect(requests).toHaveLength(1);
    await mcp.close();
    await client.stop();
  });

  it("leaves out a tool it cannot offer and anything that is not a namespace, and starts with the rest", async () => {
    const harness = await createProfileHarness();
    const { client, options, requests } = harness;
    const diagnostics: string[] = [];
    client.on("diagnostic", (message) => diagnostics.push(message));
    const text = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };

    await client.request(
      "thread/start",
      agentThread(harness.root, [
        {
          type: "namespace",
          name: "bastion_notes",
          tools: [
            // Declared without a schema: it takes no arguments.
            { type: "function", name: "list", description: "List the notes." },
            { type: "function", name: "count", inputSchema: null },
            { type: "function", name: "add", description: "Add a note.", inputSchema: text },
            // A schema that is not an object, and one that cannot be built.
            { type: "function", name: "broken", inputSchema: { type: "string" } },
            {
              type: "function",
              name: "unresolved",
              inputSchema: { type: "object", properties: { note: { $ref: "#/missing" } } },
            },
            // Declared twice: the first one stands.
            { type: "function", name: "list", description: "Declared again.", inputSchema: text },
            { type: "function", description: "No name." },
            null,
            "text",
          ],
        },
        // The same namespace again adds what is new in it.
        {
          type: "namespace",
          name: "bastion_notes",
          tools: [
            { type: "function", name: "add", description: "Declared again." },
            { type: "function", name: "remove", description: "Remove a note.", inputSchema: text },
          ],
        },
        // Nothing Claude can be offered: no server.
        { type: "namespace", name: "bastion_empty", tools: [] },
        {
          type: "namespace",
          name: "bastion_refused",
          tools: [{ type: "function", name: "only", inputSchema: { type: "array" } }],
        },
        { type: "namespace", name: "bastion_toolless" },
        { type: "namespace", name: "", tools: [{ name: "nameless" }] },
        { type: "namespace", tools: [{ name: "nameless" }] },
        { type: "function", name: "bare", description: "A tool outside any namespace." },
        { name: "bastion_untyped", tools: [{ name: "only" }] },
        null,
        "text",
      ]),
    );

    expect(serverNames(options[0])).toEqual([...OWN_SERVERS, "bastion_notes"]);
    const mcp = await connect(options[0], "bastion_notes");
    expect((await mcp.listTools()).tools.map((tool) => [tool.name, tool.description])).toEqual([
      ["list", "List the notes."],
      ["count", ""],
      ["add", "Add a note."],
      ["remove", "Remove a note."],
    ]);
    await mcp.callTool({ name: "list", arguments: {} });
    await mcp.callTool({ name: "add", arguments: { text: "Buy paper." } });
    expect(requests.map((request) => request.params)).toEqual([
      expect.objectContaining({ namespace: "bastion_notes", tool: "list", arguments: {} }),
      expect.objectContaining({
        namespace: "bastion_notes",
        tool: "add",
        arguments: { text: "Buy paper." },
      }),
    ]);
    // Said once, as a count, and not in words the service shows the person as an error.
    expect(diagnostics).toEqual([
      "Claude was not offered 3 Bastion tools: the input schema is not one the adapter converts.",
    ]);
    expect(diagnostics[0]).not.toMatch(/error|failed|warning/i);
    await mcp.close();
    await client.stop();
  });

  it("says nothing when every declared tool can be offered", async () => {
    const harness = await createProfileHarness();
    const diagnostics: string[] = [];
    harness.client.on("diagnostic", (message) => diagnostics.push(message));
    await harness.client.request("thread/start", agentThread(harness.root, AGENT_TOOLS));
    expect(diagnostics).toEqual([]);
    await harness.client.stop();
  });
});

describe("ClaudeAgentClient after a compaction in a turn", () => {
  const TURN = "11111111-1111-4111-8111-111111111111";

  /** An agent's session, and its hooks as Claude Code runs them. */
  async function agentSession(threadParams: Record<string, unknown> = {}) {
    const harness = await createMultiQueryHarness({
      dynamicTools: AGENT_NAMESPACES,
      ...threadParams,
    });
    const { client, threadId, queries } = harness;
    const hooks = (queries[0]?.options as Options | undefined)?.hooks;
    const run = (
      event: "PreCompact" | "SessionStart" | "SubagentStart",
      input: Record<string, unknown>,
    ) =>
      Promise.all(
        (hooks?.[event] ?? [])
          .flatMap((matcher) => matcher.hooks)
          .map((hook: HookCallback) =>
            hook(
              { hook_event_name: event, session_id: threadId, ...input } as HookInput,
              undefined,
              {
                signal: new AbortController().signal,
              },
            ),
          ),
      );
    /** The stream says what the session does, which it never does for a sub-agent. */
    const tells = async (
      status: "compacting" | "requesting" | null,
      more: Record<string, unknown> = {},
    ) => {
      queries[0]?.output.push({ type: "system", subtype: "status", status, ...more } as never);
      await settled();
    };
    /** The agent's own compaction begins, as Claude Code 2.1.228 to 2.1.357 tell it. */
    const compacts = async (trigger: "auto" | "manual" = "auto") => {
      const answers = await run("PreCompact", { trigger });
      await tells("compacting");
      return answers;
    };
    const asked: string[] = [];
    const given: string[] = [];
    client.afterCompaction = async (id) => {
      asked.push(id);
      return { text: "What the agent is given.", given: () => void given.push(id) };
    };
    return { ...harness, hooks, run, tells, compacts, asked, given };
  }
  /** What Claude Code puts before the model of what the hooks answered. */
  const added = (answers: unknown[]) =>
    answers
      .map(
        (answer) =>
          (answer as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput
            ?.additionalContext,
      )
      .filter((text) => text !== undefined);
  const NOTHING = [{}, {}];

  it("gives the agent what the service has, once, before it goes on", async () => {
    const { client, threadId, run, tells, compacts, asked, given } = await agentSession();
    await startTurn(client, threadId, TURN);
    expect(await compacts()).toEqual([{}]);
    expect(await run("SessionStart", { source: "compact" })).toEqual([
      {
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: "What the agent is given.",
        },
      },
      {},
    ]);
    expect(asked).toEqual([threadId]);
    // Each compaction of the turn is asked for anew.
    for (const times of [2, 3]) {
      await tells(null, { compact_result: "success" });
      await compacts();
      expect(added(await run("SessionStart", { source: "compact" }))).toHaveLength(1);
      expect(asked).toHaveLength(times);
    }
    expect(given).toEqual(asked);
    await client.stop();
  });

  it("gives a sub-agent nothing, though its hooks do not tell that they are a sub-agent's", async () => {
    // Claude Code 2.1.228 and 2.1.308: the same hooks and session as the agent's, no `agent_id`.
    const { client, threadId, run, tells, compacts, asked } = await agentSession();
    await startTurn(client, threadId, TURN);
    const sub = async () => {
      // Said before each request of the agent, the one that began the sub-agent among them.
      await tells("requesting");
      await run("PreCompact", { trigger: "auto" });
      expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    };
    await sub();
    expect(asked).toEqual([]);
    // The agent's own has its text all the same, and what comes after it is a sub-agent's again,
    // also before the stream says that the agent's is over.
    await compacts();
    expect(added(await run("SessionStart", { source: "compact" }))).toHaveLength(1);
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    await sub();
    await tells(null);
    await sub();
    expect(asked).toHaveLength(1);
    await client.stop();
  });

  it("gives nobody anything while a sub-agent compacts beside the agent", async () => {
    const { client, threadId, run, tells, compacts, asked } = await agentSession();
    await startTurn(client, threadId, TURN);
    // Whichever began first, neither of the two that end can be told from the other.
    await run("PreCompact", { trigger: "auto" });
    await compacts();
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    await tells(null);
    await compacts();
    await run("PreCompact", { trigger: "auto" });
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    await tells(null);
    // The sub-agent's still goes on while the agent compacts again.
    await compacts();
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    await tells(null);
    expect(asked).toEqual([]);
    // With both over, the agent's next one is its own again.
    await compacts();
    expect(added(await run("SessionStart", { source: "compact" }))).toHaveLength(1);
    await client.stop();
  });

  it("still knows the agent's own after one that failed", async () => {
    const { client, threadId, queries, run, tells, compacts } = await agentSession();
    await startTurn(client, threadId, TURN);
    const own = async () => {
      await compacts();
      const texts = added(await run("SessionStart", { source: "compact" }));
      await tells(null);
      return texts.length;
    };
    // The agent's: the stream says that it is over, and no `SessionStart` came.
    await compacts();
    await tells(null, { compact_result: "failed" });
    expect(await own()).toBe(1);
    // One that was cut off with the turn, after which the stream may say nothing.
    await compacts();
    queries[0]?.output.push(resultMessage(threadId, TURN, "Done"));
    await settled();
    await startTurn(client, threadId, "22222222-2222-4222-8222-222222222222");
    expect(await own()).toBe(1);
    // A sub-agent's: nothing says that it is over, so it counts for as long as one can take.
    await run("PreCompact", { trigger: "auto" });
    expect(await own()).toBe(0);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
    expect(await own()).toBe(1);
    vi.restoreAllMocks();
    await client.stop();
  });

  /** Minutes on the clock that the client reads; nothing waits. */
  function clock() {
    const start = Date.now();
    let minutes = 0;
    vi.spyOn(Date, "now").mockImplementation(() => start + minutes * 60_000);
    return (at: number) => {
      minutes = at;
    };
  }

  it("gives the agent its text again 30 minutes after a compaction that never ended began", async () => {
    const { client, threadId, compacts, run, tells, asked } = await agentSession();
    await startTurn(client, threadId, TURN);
    const at = clock();
    const own = async () => {
      await compacts();
      const texts = added(await run("SessionStart", { source: "compact" }));
      await tells(null, { compact_result: "success" });
      return texts.length;
    };
    try {
      await run("PreCompact", { trigger: "auto" });
      const texts: number[] = [];
      for (const minute of [5, 15, 29, 31, 32]) {
        at(minute);
        texts.push(await own());
      }
      expect(texts).toEqual([0, 0, 0, 1, 1]);
      expect(asked).toHaveLength(2);
    } finally {
      vi.restoreAllMocks();
    }
    await client.stop();
  });

  /** A session with what its stream tells of a sub-agent's life, as the real programs send it. */
  async function sessionWithSubs() {
    const session = await agentSession();
    const says = async (message: Record<string, unknown>) => {
      session.queries[0]?.output.push({ type: "system", ...message } as never);
      await settled();
    };
    const begins = (id: string, task_type = "local_agent") =>
      says({ subtype: "task_started", task_id: id, task_type, description: "" });
    const goesOn = (id: string) => says({ subtype: "task_progress", task_id: id, usage: {} });
    const ends = (id: string, status: "completed" | "failed" | "killed" = "completed") =>
      says({ subtype: "task_updated", task_id: id, patch: { status } });
    /** The hook that Claude Code runs before a sub-agent's first request, whoever it is. */
    const hooked = (id: string, agent_type = "general-purpose") =>
      session.run("SubagentStart", { agent_id: id, agent_type });
    const pre = () => session.run("PreCompact", { trigger: "auto" });
    const start = async () =>
      added(await session.run("SessionStart", { source: "compact" })).length;
    const own = async () => {
      await session.compacts();
      const texts = await start();
      await session.tells(null, { compact_result: "success" });
      return texts;
    };
    await startTurn(session.client, session.threadId, TURN);
    return { ...session, says, begins, goesOn, ends, hooked, pre, start, own };
  }

  it("gives the agent its text as soon as the sub-agent whose compaction failed is over", async () => {
    const { client, says, begins, goesOn, ends, pre, own } = await sessionWithSubs();
    for (const status of ["completed", "failed", "killed"] as const) {
      await begins("sub-1");
      await pre();
      expect(await own()).toBe(0);
      await ends("sub-1", status);
      expect(await own()).toBe(1);
      // It is forgotten then, and another sub-agent that does not compact changes nothing.
      await begins("sub-2");
      expect(await own()).toBe(1);
      await ends("sub-2");
    }
    // Told by the notice alone.
    await begins("sub-1");
    await pre();
    await says({ subtype: "task_notification", task_id: "sub-1", status: "stopped" });
    expect(await own()).toBe(1);
    // A command in the background is nobody who compacts.
    await begins("shell-1", "local_bash");
    await goesOn("shell-1");
    await begins("sub-1");
    await pre();
    await ends("sub-1", "failed");
    expect(await own()).toBe(1);
    await client.stop();
  });

  it("gives a sub-agent nothing, however long ago its compaction began", async () => {
    const { client, begins, goesOn, ends, pre, start, own, tells, compacts, asked } =
      await sessionWithSubs();
    const at = clock();
    try {
      await begins("sub-1");
      await pre();
      at(31);
      // The agent goes without too: nobody can tell which of the two this one is for.
      await compacts();
      expect(await start()).toBe(0);
      expect(await start()).toBe(0);
      await tells(null, { compact_result: "success" });
      expect(asked).toEqual([]);
      expect(await own()).toBe(1);
      // One that works again is over with it, though nothing told how it ended. What it did just
      // before may be told a little after it began.
      await pre();
      await goesOn("sub-1");
      at(60);
      await goesOn("sub-1");
      expect(await own()).toBe(0);
      at(62);
      expect(await own()).toBe(0);
      await goesOn("sub-1");
      expect(await own()).toBe(1);
      await ends("sub-1");
      expect(await own()).toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
    await client.stop();
  });

  it("gives two sub-agents nothing, in whichever order they and the agent compact", async () => {
    const { client, begins, ends, pre, start, own, tells, compacts, asked } =
      await sessionWithSubs();
    await begins("sub-1");
    await begins("sub-2");
    // One before the agent's own and one after it, and the three that end.
    await pre();
    await compacts();
    await pre();
    for (let i = 0; i < 3; i += 1) expect(await start()).toBe(0);
    await tells(null, { compact_result: "success" });
    expect(asked).toEqual([]);
    expect(await own()).toBe(1);
    // Of two that began, one failed with its sub-agent: the other may still be under way.
    await pre();
    await pre();
    await ends("sub-1", "failed");
    expect(await own()).toBe(0);
    await ends("sub-2", "failed");
    expect(await own()).toBe(1);
    await client.stop();
  });

  it("gives nobody anything while a sub-agent at work could be the one that compacts", async () => {
    const { client, begins, ends, pre, start, own, tells, compacts, asked } =
      await sessionWithSubs();
    await begins("sub-1");
    // The stream came first: the hook after it may be the sub-agent's.
    await tells("compacting");
    await pre();
    expect(await start()).toBe(0);
    await tells(null);
    await ends("sub-1");
    // The first may be the agent's own, which goes on, and the second that of the other sub-agent.
    await begins("sub-1");
    await pre();
    await ends("sub-1", "failed");
    await begins("sub-2");
    expect(await own()).toBe(0);
    expect(asked).toEqual([]);
    // Which of the two was the agent's shows when the other sub-agent is gone as well.
    expect(await own()).toBe(0);
    await ends("sub-2");
    expect(await own()).toBe(1);
    // A sub-agent begins, and compacts, between the agent's hook and what the stream says of it.
    for (const others of [[], ["sub-3"]]) {
      for (const id of others) await begins(id);
      asked.length = 0;
      await pre();
      await begins("sub-4");
      await pre();
      await tells("compacting");
      expect(await start()).toBe(0);
      for (const id of others) await ends(id);
      await tells(null);
      for (let i = 0; i < 2; i += 1) expect(await own()).toBe(0);
      expect(asked).toEqual([]);
      await ends("sub-4");
      expect(await own()).toBe(1);
    }
    // It is said again after the agent has its text: what comes then is not for the agent.
    await compacts();
    expect(await start()).toBe(1);
    await tells("compacting");
    expect(await start()).toBe(0);
    await tells(null);
    await client.stop();
  });

  it("counts a compaction that a sub-agent begins while the agent's own is not over yet", async () => {
    const { client, begins, ends, pre, start, own, tells, compacts, asked } =
      await sessionWithSubs();
    const at = clock();
    try {
      // Before it another one ended, whose sub-agent is gone since, or whose time has passed.
      for (const gone of [true, false]) {
        at(0);
        if (gone) await begins("sub-1");
        await pre();
        at(20);
        await compacts();
        for (let i = 0; i < 2; i += 1) expect(await start()).toBe(0);
        if (gone) await ends("sub-1");
        else at(40);
        await pre();
        await tells(null, { compact_result: "success" });
        expect(await own()).toBe(0);
        expect(asked).toEqual([]);
        await tells(null);
        at(80);
        expect(await own()).toBe(1);
        asked.length = 0;
      }
    } finally {
      vi.restoreAllMocks();
    }
    await client.stop();
  });

  it("still counts a sub-agent's compaction after the agent's own failed beside it", async () => {
    const { client, threadId, queries, begins, ends, pre, start, own, tells, compacts, asked } =
      await sessionWithSubs();
    await begins("sub-1");
    // The sub-agent's is under way when the agent's fails, and when it compacts again.
    await pre();
    await compacts();
    await tells(null, { compact_result: "failed" });
    await compacts();
    expect(await start()).toBe(0);
    await tells(null, { compact_result: "failed" });
    // What ended meanwhile may have been the agent's own, which failed after it.
    await compacts();
    expect(await start()).toBe(0);
    // The turn is cut off, the sub-agent goes on.
    queries[0]?.output.push(resultMessage(threadId, TURN, "Done"));
    await settled();
    await startTurn(client, threadId, "22222222-2222-4222-8222-222222222222");
    expect(await own()).toBe(0);
    expect(asked).toEqual([]);
    await ends("sub-1", "killed");
    expect(await own()).toBe(1);
    await client.stop();
  });

  it("gives the agent its text after a short sub-agent that began to compact and only went on", async () => {
    // As Claude Code 2.1.308 tells it: no summary and no `SessionStart` follow the hook.
    const { client, says, begins, goesOn, ends, pre, own, tells, asked } = await sessionWithSubs();
    for (const times of [1, 2]) {
      await tells("requesting");
      await begins("sub-1");
      await goesOn("sub-1");
      await pre();
      await goesOn("sub-1");
      await ends("sub-1");
      await says({ subtype: "task_notification", task_id: "sub-1", status: "completed" });
      await tells("requesting");
      expect(await own()).toBe(1);
      expect(asked).toHaveLength(times);
    }
    await client.stop();
  });

  it("gives the agent its text after a turn stopped while a sub-agent in the background compacts", async () => {
    const {
      client,
      threadId,
      queries,
      says,
      begins,
      ends,
      pre,
      start,
      own,
      tells,
      compacts,
      asked,
    } = await sessionWithSubs();
    const stopped = async (turn: number) => {
      queries[0]?.output.push(interruptedResult(threadId, TURN));
      await settled();
      await startTurn(client, threadId, `22222222-2222-4222-8222-22222222222${turn}`);
      await tells("requesting");
    };
    const over = async () => {
      await ends("sub-1", "killed");
      await says({ subtype: "task_notification", task_id: "sub-1", status: "stopped" });
    };
    // Claude Code tells that it stopped the sub-agent before it tells that the turn is over. The
    // agent may be compacting too when the person stops the turn, or not.
    for (const [turn, both] of [true, false].entries()) {
      await begins("sub-1");
      await pre();
      await tells("requesting");
      if (both) await compacts();
      await over();
      if (both) await tells(null);
      await stopped(turn);
      asked.length = 0;
      for (const times of [1, 2]) {
        expect(await own()).toBe(1);
        expect(asked).toHaveLength(times);
      }
    }
    // Until it is told, the sub-agent may still compact, and its hook is not the agent's.
    asked.length = 0;
    await begins("sub-1");
    await pre();
    await stopped(3);
    expect(await own()).toBe(0);
    await compacts();
    expect(await start()).toBe(0);
    expect(await start()).toBe(0);
    await tells(null);
    // It compacts again, and the next turn is stopped too.
    await pre();
    await stopped(4);
    expect(await own()).toBe(0);
    expect(asked).toEqual([]);
    await over();
    expect(await own()).toBe(1);
    await client.stop();
  });

  it("goes without after the agent's own failed, while a sub-agent whose compaction ended meanwhile lives", async () => {
    const { client, begins, goesOn, ends, pre, start, own, tells, compacts, asked } =
      await sessionWithSubs();
    await begins("sub-1");
    await compacts();
    await pre();
    expect(await start()).toBe(0);
    await tells(null, { compact_result: "failed" });
    // The one that ended may have been the agent's own, so the sub-agent's still counts: for longer
    // than it lasts, never for shorter.
    await goesOn("sub-1");
    await tells("requesting");
    for (let i = 0; i < 2; i += 1) expect(await own()).toBe(0);
    expect(asked).toEqual([]);
    await ends("sub-1");
    for (let i = 0; i < 2; i += 1) expect(await own()).toBe(1);
    await client.stop();
  });

  /**
   * Random orders in one session. With `observer`, one more sub-agent is in each of them, of which
   * the stream never says that it began or ended. One that "works" calls a tool before it first
   * compacts, and the stream tells of that. One that "watches" calls none, so nothing but the hook
   * tells of it; the real programs run that hook for every sub-agent, before the stream is read.
   * For one that "works" it is left out here, so that what the stream tells is tested by itself.
   */
  async function randomOrders(
    { client, threadId, queries, run, asked }: Awaited<ReturnType<typeof sessionWithSubs>>,
    { orders, seed, observer }: { orders: number; seed: number; observer?: "works" | "watches" },
  ) {
    /** The stream says something, and the client has read it: without a real pause, for speed. */
    const streams = async (message: Record<string, unknown>) => {
      queries[0]?.output.push(message as never);
      await new Promise((resolve) => setImmediate(resolve));
    };
    const says = (message: Record<string, unknown>) => streams({ type: "system", ...message });
    const tells = (status: "compacting" | null) => says({ subtype: "status", status });
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
    const chance = (of: number) => random() < of;
    let minutes = 0;
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + minutes * 60_000);
    let turns = 0;
    const seen = { own: 0, given: 0, clean: 0, cleanGiven: 0, sub: 0, late: 0, subGiven: 0 };
    /** `SessionStart` of whom the order says, and whether it was answered. */
    const start = async () => {
      const before = asked.length;
      const texts = added(await run("SessionStart", { source: "compact" })).length;
      expect(texts).toBe(asked.length - before);
      return texts > 0;
    };
    try {
      for (let order = 0; order < orders; order += 1) {
        // Without word of the sub-agents' lives, one that ends does so within half an hour.
        const told = chance(0.7) || observer !== undefined;
        const subs = Array.from({ length: Math.floor(random() * 3) }, (_, i) => ({
          id: `sub-${order}-${i}`,
          told,
          alive: true,
          began: undefined as number | undefined,
        }));
        if (observer) {
          subs.push({ id: `observer-${order}`, told: false, alive: true, began: undefined });
        }
        const begins = async (sub: { id: string; told: boolean }) => {
          if (sub.told || observer === "watches") {
            await run("SubagentStart", { agent_id: sub.id, agent_type: "general-purpose" });
          }
          if (sub.told) {
            await says({ subtype: "task_started", task_id: sub.id, task_type: "local_agent" });
          } else if (observer === "works") {
            await says({ subtype: "task_progress", task_id: sub.id });
          }
        };
        for (const sub of subs) await begins(sub);
        // Whether a sub-agent compacted at all in this order: without one, the agent is sure.
        let clean = true;
        let own: "none" | "hook" | "stream" | "started" = "none";
        for (let step = 0; step < 14; step += 1) {
          // No time passes between the agent's hook and what the stream tells of it.
          if (own !== "hook" && chance(0.4)) minutes += Math.floor(random() * 25);
          const sub = subs[Math.floor(random() * subs.length)];
          if (sub && !sub.alive && chance(0.3)) {
            // Another one takes its place.
            sub.id = `${sub.id}+`;
            sub.alive = true;
            await begins(sub);
          }
          if (sub?.alive && chance(0.6)) {
            const { id } = sub;
            if (sub.began === undefined) {
              if (chance(0.8)) {
                await run("PreCompact", { trigger: "auto" });
                sub.began = minutes;
                clean = false;
              } else if (chance(0.5)) {
                if (sub.told || observer === "works") {
                  await says({ subtype: "task_progress", task_id: id });
                }
              } else {
                sub.alive = false;
                if (sub.told) {
                  await says({ subtype: "task_notification", task_id: id, status: "completed" });
                }
              }
            } else if (chance(0.6) && (told || minutes - sub.began < 30)) {
              seen.sub += 1;
              if (minutes - sub.began >= 30) seen.late += 1;
              if (await start()) seen.subGiven += 1;
              sub.began = undefined;
            } else if (chance(0.5)) {
              // It fails, which nothing tells: the sub-agent goes on, or ends with it.
              sub.began = undefined;
              if (chance(0.5)) {
                sub.alive = false;
                const status = chance(0.5) ? "failed" : "killed";
                if (sub.told)
                  await says({ subtype: "task_updated", task_id: id, patch: { status } });
              }
            }
          } else if (own === "none") {
            await run("PreCompact", { trigger: "auto" });
            own = "hook";
          } else if (own === "hook") {
            await tells("compacting");
            own = "stream";
          } else if (own === "stream" && chance(0.8)) {
            seen.own += 1;
            const given = await start();
            if (given) seen.given += 1;
            if (clean) seen.clean += 1;
            if (clean && given) seen.cleanGiven += 1;
            own = "started";
          } else {
            if (chance(0.8)) await tells(null);
            else {
              turns += 1;
              await streams(resultMessage(threadId, TURN, "Done") as never);
              await startTurn(client, threadId, `22222222-2222-4222-8222-${turns}`.padEnd(36, "0"));
            }
            own = "none";
          }
        }
        // The next order begins with nothing left of this one.
        if (own === "hook") await tells("compacting");
        if (own !== "none") await tells(null);
        for (const { id, told } of subs) {
          if (told) await says({ subtype: "task_notification", task_id: id, status: "stopped" });
        }
        minutes += 31;
      }
    } finally {
      vi.restoreAllMocks();
    }
    return seen;
  }

  it("never gives a sub-agent the text, in thousands of orders", async () => {
    const session = await sessionWithSubs();
    const seen = await randomOrders(session, { orders: 3000, seed: 20261224 });
    // How often the agent went without: read it here when the rule changes.
    console.info("Compactions in random orders:", seen);
    expect(seen.subGiven).toBe(0);
    expect(seen.late).toBeGreaterThan(50);
    expect(seen.cleanGiven).toBe(seen.clean);
    expect(seen.given).toBeGreaterThan(seen.clean);
    await session.client.stop();
  }, 30_000);

  it.each(["works", "watches"] as const)(
    "never gives it to one that the stream does not tell of and that %s, alone or beside others",
    async (observer) => {
      const seen = { own: 0, given: 0, clean: 0, cleanGiven: 0, sub: 0, late: 0, subGiven: 0 };
      // What was seen of it counts for the rest of its session, so each order has its own.
      for (let seed = 1; seed <= 1000; seed += 1) {
        const session = await sessionWithSubs();
        const one = await randomOrders(session, { orders: 1, seed, observer });
        for (const key of Object.keys(seen) as (keyof typeof seen)[]) seen[key] += one[key];
        await session.client.stop();
      }
      console.info(`Compactions beside one that is not told of and ${observer}:`, seen);
      expect(seen.subGiven).toBe(0);
      expect(seen.late).toBeGreaterThan(50);
      expect(seen.cleanGiven).toBe(seen.clean);
      expect(seen.given).toBeGreaterThan(seen.clean);
    },
    60_000,
  );

  it("gives a sub-agent nothing that is seen at work but was never told of", async () => {
    // As Claude Code 2.1.228 and 2.1.308 tell of an "observer" agent: no `task_started`, no end.
    // It compacts beside the sub-agent that it observes, which ends meanwhile, or beside nobody.
    for (const beside of [true, false]) {
      const { client, begins, goesOn, ends, pre, start, own, tells, compacts, asked } =
        await sessionWithSubs();
      const at = clock();
      try {
        if (beside) await begins("sub-1");
        await goesOn("observer-1");
        // While nobody else compacts, the agent has its text.
        expect(await own()).toBe(1);
        asked.length = 0;
        await pre();
        if (beside) await ends("sub-1");
        await compacts();
        for (let i = 0; i < 2; i += 1) expect(await start()).toBe(0);
        await tells(null, { compact_result: "success" });
        expect(await own()).toBe(1);
        // Its compaction may take longer than any other's: nothing would tell.
        asked.length = 0;
        await pre();
        at(31);
        await compacts();
        for (let i = 0; i < 2; i += 1) expect(await start()).toBe(0);
        await tells(null, { compact_result: "success" });
        expect(asked).toEqual([]);
        expect(await own()).toBe(1);
      } finally {
        vi.restoreAllMocks();
      }
      await client.stop();
    }
  });

  it("gives an observer that only watches nothing, though no message of the stream names it", async () => {
    // As Claude Code 2.1.228 and 2.1.308 do with one that calls no tool: only the hook tells of it.
    // There may be two, each beside the sub-agent that it observes.
    for (const count of [1, 2]) {
      const { client, hooked, begins, ends, pre, start, own, tells, compacts, asked } =
        await sessionWithSubs();
      const at = clock();
      const all = Array.from({ length: count }, (_, i) => i);
      try {
        for (const i of all) {
          await hooked(`sub-${i}`, "worker");
          await begins(`sub-${i}`);
          await hooked(`observer-${i}`, "watcher");
        }
        // While nobody else compacts, the agent has its text.
        expect(await own()).toBe(1);
        for (const minutes of [0, 31]) {
          asked.length = 0;
          for (const _ of all) await pre();
          if (minutes === 0) for (const i of all) await ends(`sub-${i}`);
          at(minutes);
          await compacts();
          for (let i = 0; i <= count; i += 1) expect(await start()).toBe(0);
          await tells(null, { compact_result: "success" });
          expect(asked).toEqual([]);
          expect(await own()).toBe(1);
        }
      } finally {
        vi.restoreAllMocks();
      }
      await client.stop();
    }
  });

  it("gives an observer nothing after another sub-agent began and ended", async () => {
    // Only the hook tells of the observer. The other ends while the observer compacts, or before,
    // and then the observer's compaction is a long one: with nobody at work it would count as over.
    for (const ended of ["meanwhile", "before"]) {
      const { client, hooked, begins, ends, pre, start, own, tells, compacts, asked } =
        await sessionWithSubs();
      const at = clock();
      try {
        await hooked("observer-1", "watcher");
        await hooked("sub-1");
        await begins("sub-1");
        if (ended === "before") await ends("sub-1");
        // While nobody else compacts, the agent has its text.
        expect(await own()).toBe(1);
        asked.length = 0;
        await pre();
        if (ended === "before") at(31);
        else await ends("sub-1");
        await compacts();
        for (let i = 0; i < 2; i += 1) expect(await start()).toBe(0);
        await tells(null, { compact_result: "success" });
        expect(asked).toEqual([]);
        expect(await own()).toBe(1);
      } finally {
        vi.restoreAllMocks();
      }
      await client.stop();
    }
  });

  it("gives it nothing either when it begins, and compacts, while the agent compacts", async () => {
    // The agent's hook came before all of it, or comes after what the stream says.
    for (const first of ["hook", "stream"]) {
      const { client, hooked, pre, start, own, tells, asked } = await sessionWithSubs();
      if (first === "hook") await pre();
      await tells("compacting");
      await hooked("observer-1", "watcher");
      await pre();
      expect(await start()).toBe(0);
      if (first === "stream") await pre();
      expect(await start()).toBe(0);
      await tells(null, { compact_result: "success" });
      expect(asked).toEqual([]);
      // Which of the hooks was the agent's shows only when it came before the stream.
      expect(await own()).toBe(first === "hook" ? 1 : 0);
      await client.stop();
    }
  });

  it("gives the agent its text once those are over that the stream does tell of, late as it may", async () => {
    const { client, hooked, begins, ends, pre, start, own, tells, compacts, asked } =
      await sessionWithSubs();
    // The hook of one comes just before another compacts, or it does itself, and the stream is read
    // only then. Neither compaction ends.
    await hooked("sub-1");
    await begins("sub-1");
    await hooked("sub-2");
    await pre();
    await pre();
    await begins("sub-2");
    await ends("sub-1", "failed");
    // It may be that of the second, which is at work.
    await compacts();
    expect(await start()).toBe(0);
    await tells(null, { compact_result: "failed" });
    expect(asked).toEqual([]);
    await ends("sub-2", "failed");
    for (let i = 0; i < 2; i += 1) expect(await own()).toBe(1);
    // An agent of a workflow is never told of by itself: it is over with the workflow.
    await begins("flow-1", "local_workflow");
    await hooked("agent-1", "workflow-subagent");
    await pre();
    expect(await own()).toBe(0);
    await ends("flow-1");
    for (let i = 0; i < 2; i += 1) expect(await own()).toBe(1);
    // With all of them over, one that nothing ends counts for half an hour, as in any session.
    const at = clock();
    try {
      await pre();
      expect(await own()).toBe(0);
      at(31);
      expect(await own()).toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
    await client.stop();
  });

  it("gives it nothing either when it is first seen at work after it began to compact", async () => {
    // Its compaction looked like one that is over, because the sub-agent beside it is. The agent
    // compacts already when the observer is seen, or not yet.
    for (const already of [true, false]) {
      const { client, begins, goesOn, ends, pre, start, tells, compacts, asked } =
        await sessionWithSubs();
      await begins("sub-1");
      await pre();
      await ends("sub-1");
      if (!already) await goesOn("observer-1");
      await compacts();
      if (already) await goesOn("observer-1");
      expect(await start()).toBe(0);
      // Only one of the two is over, so the other still counts beside the agent's next.
      await tells(null);
      await compacts();
      for (let i = 0; i < 2; i += 1) expect(await start()).toBe(0);
      expect(asked).toEqual([]);
      await client.stop();
    }
  });

  it("gives nobody anything when the stream comes first and one it does not tell of works", async () => {
    const { client, goesOn, pre, start, tells, asked } = await sessionWithSubs();
    await goesOn("observer-1");
    // The hook that follows may be the observer's.
    await tells("compacting");
    await pre();
    expect(await start()).toBe(0);
    expect(asked).toEqual([]);
    await client.stop();
  });

  it("gives the agent its text after a `/compact` beside sub-agents at work", async () => {
    // Claude Code 2.1.228 and 2.1.308 tell of that one in the stream before the hook.
    const { client, run, begins, goesOn, pre, start, own, tells } = await sessionWithSubs();
    await begins("sub-1");
    await goesOn("observer-1");
    for (const beside of [false, true]) {
      await tells("compacting");
      await run("PreCompact", { trigger: "manual" });
      if (beside) await pre();
      expect(await start()).toBe(0);
      if (beside) expect(await start()).toBe(0);
      await tells(null, { compact_result: "success" });
      expect(await own()).toBe(1);
    }
    await client.stop();
  });

  it("gives an agent of a workflow nothing while the others of that workflow go on", async () => {
    // Claude Code tells of a workflow as one task, whose progress is that of any of its agents.
    const { client, begins, goesOn, ends, pre, start, own, tells, compacts, asked } =
      await sessionWithSubs();
    const at = clock();
    try {
      await begins("flow-1", "local_workflow");
      await goesOn("flow-1");
      await pre();
      // The computer slept meanwhile, say.
      at(31);
      await goesOn("flow-1");
      await compacts();
      for (let i = 0; i < 2; i += 1) expect(await start()).toBe(0);
      await tells(null, { compact_result: "success" });
      expect(asked).toEqual([]);
      expect(await own()).toBe(1);
      // One whose compaction failed counts until the workflow is over.
      await pre();
      at(62);
      await goesOn("flow-1");
      expect(await own()).toBe(0);
      await ends("flow-1");
      expect(await own()).toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
    await client.stop();
  });

  it("gives it nothing however long ago its compaction began, whatever its workflow goes on with", async () => {
    const { client, begins, goesOn, pre, start, own, tells, compacts, asked } =
      await sessionWithSubs();
    const at = clock();
    try {
      await begins("flow-1", "local_workflow");
      let minutes = 0;
      for (const longer of [61, 6 * 60, 48 * 60]) {
        asked.length = 0;
        await pre();
        minutes += longer;
        at(minutes);
        await goesOn("flow-1");
        await compacts();
        for (let i = 0; i < 2; i += 1) expect(await start()).toBe(0);
        await tells(null, { compact_result: "success" });
        expect(asked).toEqual([]);
        expect(await own()).toBe(1);
      }
    } finally {
      vi.restoreAllMocks();
    }
    await client.stop();
  });

  it("knows the agent's own whichever comes first, the hook or the stream", async () => {
    const { client, threadId, run, tells, asked } = await agentSession();
    await startTurn(client, threadId, TURN);
    await tells("compacting");
    await run("PreCompact", { trigger: "auto" });
    // It may be said again, and a change of the permission mode is not its end.
    await tells("compacting");
    await tells(null, { permissionMode: "default" });
    // Nor is the start of a request.
    await tells("requesting");
    expect(added(await run("SessionStart", { source: "compact" }))).toHaveLength(1);
    await tells(null);
    await tells("compacting");
    await run("PreCompact", { trigger: "manual" });
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    expect(asked).toHaveLength(1);
    await client.stop();
  });

  it("gives a text longer than one hook may in two, which put together are that text", async () => {
    const { client, threadId, run, tells, compacts } = await agentSession();
    await startTurn(client, threadId, TURN);
    const line = `- ${"x".repeat(97)}`;
    for (const length of [100, 101, 124]) {
      const text = Array.from({ length }, () => line).join("\n");
      client.afterCompaction = async () => ({ text, given: () => undefined });
      await compacts();
      const parts = added(await run("SessionStart", { source: "compact" }));
      expect(parts).toHaveLength(length === 100 ? 1 : 2);
      for (const part of parts) expect(part?.length).toBeLessThanOrEqual(10_000);
      expect(parts.join("\n")).toBe(text);
      await tells(null);
    }
    await client.stop();
  });

  it("gives a text that just fits in its hooks, and of a longer one the first blocks, not as received", async () => {
    const { client, threadId, run, tells, compacts } = await agentSession();
    await startTurn(client, threadId, TURN);
    const full = "x".repeat(10_000);
    const fits = `${full}\n${full}`;
    const notice = "[clock]\n\n[notice]\n- done\n[end of notice]";
    const notebook = `[notebook]\n${fits}\n[end of notebook]`;
    for (const [text, parts] of [
      [fits, [full, full]],
      // Without a block to leave out, none of it.
      [`${fits}\nx`, null],
      [`${notice}\n\n${notebook}`, [notice]],
      [`${notice}\n\n${notebook}\n\n[commitments]`, [notice]],
      [`${notice}\n\n[notebook]\n\n${notebook}`, [`${notice}\n\n[notebook]`]],
    ] as const) {
      const given = vi.fn();
      client.afterCompaction = async () => ({ text, given });
      await compacts();
      const answers = await run("SessionStart", { source: "compact" });
      if (parts) expect(added(answers)).toEqual(parts);
      else expect(answers).toEqual(NOTHING);
      // Otherwise the next turn is told all of it.
      expect(given).toHaveBeenCalledTimes(text === fits ? 1 : 0);
      await tells(null);
    }
    await client.stop();
  });

  it("gives nothing when a session starts or resumes, is compacted by hand, or has no turn", async () => {
    const { client, threadId, run, tells, compacts, asked } = await agentSession();
    // Claude Code may compact before a turn of Bastion's is there.
    await compacts();
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    await tells(null);
    await startTurn(client, threadId, TURN);
    await compacts();
    for (const source of ["startup", "resume", "clear"]) {
      expect(await run("SessionStart", { source })).toEqual(NOTHING);
    }
    await tells(null);
    await compacts("manual");
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    await tells(null);
    // Those of a sub-agent are not the agent's.
    await run("PreCompact", { trigger: "auto", agent_id: "sub-1" });
    expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
    await compacts();
    expect(await run("SessionStart", { source: "compact", agent_id: "sub-1" })).toEqual(NOTHING);
    expect(asked).toEqual([]);
    // Nor do they count among those that may be the agent's.
    await run("PreCompact", { trigger: "auto", agent_id: "sub-1" });
    expect(added(await run("SessionStart", { source: "compact" }))).toHaveLength(1);
    await client.stop();
  });

  it("goes on without it when there is nothing, or it cannot be had", async () => {
    const { client, threadId, run, tells, compacts } = await agentSession();
    await startTurn(client, threadId, TURN);
    const answers: Array<ClaudeAgentClient["afterCompaction"]> = [
      undefined,
      async () => null,
      async () => {
        throw new Error("PRIVATE-WORD");
      },
      () => {
        throw new Error("PRIVATE-WORD");
      },
    ];
    for (const answer of answers) {
      client.afterCompaction = answer;
      await compacts();
      expect(await run("SessionStart", { source: "compact" })).toEqual(NOTHING);
      await tells(null);
    }
    await client.stop();
  });

  it("does not hold Claude for longer than a second", async () => {
    const { client, threadId, run, compacts } = await agentSession();
    await startTurn(client, threadId, TURN);
    const given = vi.fn();
    let answer: (text: { text: string; given: () => void }) => void = () => undefined;
    client.afterCompaction = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    await compacts();
    vi.useFakeTimers();
    try {
      let answers: unknown;
      void run("SessionStart", { source: "compact" }).then((given) => {
        answers = given;
      });
      await vi.advanceTimersByTimeAsync(990);
      expect(answers).toBeUndefined();
      await vi.advanceTimersByTimeAsync(20);
      expect(answers).toEqual(NOTHING);
      expect(vi.getTimerCount()).toBe(0);
      // What comes later was not given, and is not told to have been.
      answer({ text: "Late.", given });
      await vi.advanceTimersByTimeAsync(20);
      expect(given).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
    await client.stop();
  });

  it("is only for a person's agents", async () => {
    expect((await agentSession()).hooks).toBeDefined();
    for (const other of [
      { ephemeral: true },
      { toolProfile: "research-child" },
      { toolProfile: "workflow-step" },
    ]) {
      const { client, hooks } = await agentSession(other);
      expect(hooks).toBeUndefined();
      await client.stop();
    }
  });
});

describe("ClaudeAgentClient dynamic namespaces of a running session", () => {
  it("restarts the session and resumes it under the same id when a namespace is added or removed", async () => {
    const { client, queries, threadId, exits } = await createMultiQueryHarness({
      dynamicTools: AGENT_NAMESPACES,
    });
    expect(serverNames(queries[0]?.options)).toEqual(OWN_SERVERS);

    // Added: the same instructions, one more namespace.
    await client.request("thread/resume", resumeWithTools(threadId, AGENT_TOOLS));
    expect(queries).toHaveLength(2);
    expect(queries[0]?.closed).toBe(true);
    expect(queries[1]?.options).toMatchObject({
      resume: threadId,
      systemPrompt: { append: "Be concise." },
    });
    expect(queries[1]?.options).not.toHaveProperty("sessionId");
    expect(serverNames(queries[1]?.options)).toEqual([...OWN_SERVERS, "bastion_memory"]);

    // Removed: the session restarts again, still the same one.
    await client.request("thread/resume", resumeWithTools(threadId, AGENT_NAMESPACES));
    expect(queries).toHaveLength(3);
    expect(queries[1]?.closed).toBe(true);
    expect(queries[2]?.closed).toBe(false);
    expect(queries[2]?.options).toMatchObject({ resume: threadId });
    expect(queries[2]?.options).not.toHaveProperty("sessionId");
    expect(serverNames(queries[2]?.options)).toEqual(OWN_SERVERS);
    expect(exits).toEqual([]);
    await client.stop();
  });

  it("keeps the running session when the namespaces stay the same", async () => {
    const notes = {
      type: "namespace",
      name: "bastion_notes",
      tools: [{ type: "function", name: "list", description: "List the notes." }],
    };
    const { client, queries, threadId } = await createMultiQueryHarness({
      dynamicTools: [...AGENT_NAMESPACES, MEMORY_NAMESPACE, notes],
    });
    expect(serverNames(queries[0]?.options)).toEqual([
      ...OWN_SERVERS,
      "bastion_memory",
      "bastion_notes",
    ]);

    // Declared anew, in another order, with a change in a namespace the adapter builds itself
    // and with a namespace that has nothing to offer: what the running session offers is what
    // was asked for.
    await client.request(
      "thread/resume",
      resumeWithTools(threadId, [
        structuredClone(notes),
        structuredClone(MEMORY_NAMESPACE),
        { type: "namespace", name: "openbot_browser", tools: [{ name: "other" }] },
        { type: "namespace", name: "bastion_empty", tools: [] },
      ]),
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]?.closed).toBe(false);

    // A namespace that offers something else is another set of tools.
    const changed = structuredClone(MEMORY_NAMESPACE);
    changed.tools[0].description = "Search the whole record.";
    await client.request("thread/resume", resumeWithTools(threadId, [changed, notes]));
    expect(queries).toHaveLength(2);
    expect(queries[0]?.closed).toBe(true);
    expect(queries[1]?.options).toMatchObject({ resume: threadId });
    const mcp = await connect(queries[1]?.options as Options, "bastion_memory");
    expect((await mcp.listTools()).tools[0]?.description).toBe("Search the whole record.");
    await mcp.close();
    await client.stop();
  });

  it("applies a namespace added during a turn before the next turn", async () => {
    const { client, queries, threadId, notifications } = await createMultiQueryHarness();
    const turnId = "0f7ec6f9-7a39-4e8a-9a3c-2f6d6f1f0b11";
    await startTurn(client, threadId, turnId);

    await client.request("thread/resume", resumeWithTools(threadId, AGENT_TOOLS));
    expect(queries).toHaveLength(1);
    expect(queries[0]?.closed).toBe(false);

    queries[0]?.output.push(resultMessage(threadId, turnId, "Done"));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));
    expect(queries).toHaveLength(1);

    const nextTurnId = "6a1d0c43-5b8e-4f4e-9d0a-3c2b1a0f9e88";
    await startTurn(client, threadId, nextTurnId);
    expect(queries).toHaveLength(2);
    expect(queries[0]?.closed).toBe(true);
    expect(queries[1]?.options).toMatchObject({ resume: threadId });
    expect(serverNames(queries[1]?.options)).toEqual([...OWN_SERVERS, "bastion_memory"]);
    // The turn runs in the resumed session.
    const prompt = queries[1]?.prompt as AsyncIterable<SDKUserMessage>;
    expect((await prompt[Symbol.asyncIterator]().next()).value).toMatchObject({
      uuid: nextTurnId,
      session_id: threadId,
    });
    await client.stop();
  });
});

describe("ClaudeAgentClient native tools", () => {
  it("reports one of Claude's own tool calls and its result as two linked items", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
    await startTurn(client, threadId, turnId);

    output.push(
      assistantBlocks(threadId, "message-1", [
        { type: "text", text: "Let me look." },
        toolUse("toolu_1", "Bash", { command: "ls -la", description: "List files" }),
      ]),
    );
    output.push(
      toolResults(threadId, [toolResult("toolu_1", "file-a\nfile-b")], {
        // The SDK's own copy of the output is not what the model was given.
        tool_use_result: { stdout: "file-a\nfile-b", stderr: "", interrupted: false },
      }),
    );
    output.push(assistantMessage(threadId, "message-2", "Two files."));
    output.push(resultMessage(threadId, turnId, "Two files."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    // In the order they happened: the call, its result, then the answer.
    expect(completedItems(notifications)).toStrictEqual([
      {
        threadId,
        turnId,
        item: {
          type: "toolCall",
          id: "toolu_1",
          name: "Bash",
          input: { command: "ls -la", description: "List files" },
        },
      },
      {
        threadId,
        turnId,
        item: {
          type: "toolResult",
          id: "toolu_1:result",
          callId: "toolu_1",
          name: "Bash",
          output: "file-a\nfile-b",
          isError: false,
        },
      },
      {
        threadId,
        turnId,
        item: {
          id: `${turnId}:assistant`,
          type: "agentMessage",
          text: "Let me look.\n\nTwo files.",
        },
      },
    ]);
    await client.stop();
  });

  it("links each result to its call when tools run at the same time", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2";
    await startTurn(client, threadId, turnId);

    output.push(
      assistantBlocks(threadId, "message-1", [
        toolUse("toolu_1", "Read", { file_path: "/work/agent/a.md" }),
        toolUse("toolu_2", "Grep", { pattern: "TODO" }),
      ]),
    );
    // A tool of an MCP server the person set up in Claude Code is Claude's own tool too.
    output.push(
      assistantBlocks(threadId, "message-2", [
        toolUse("toolu_3", "mcp__github__list_issues", { state: "open" }),
      ]),
    );
    output.push(
      toolResults(threadId, [
        toolResult("toolu_2", "a.md:3: TODO"),
        toolResult("toolu_1", [{ type: "text", text: "# A" }]),
      ]),
    );
    output.push(toolResults(threadId, [toolResult("toolu_3", "No open issues.")]));
    output.push(resultMessage(threadId, turnId, "Done."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(toolItems(notifications)).toStrictEqual([
      { type: "toolCall", id: "toolu_1", name: "Read", input: { file_path: "/work/agent/a.md" } },
      { type: "toolCall", id: "toolu_2", name: "Grep", input: { pattern: "TODO" } },
      {
        type: "toolCall",
        id: "toolu_3",
        name: "mcp__github__list_issues",
        input: { state: "open" },
      },
      {
        type: "toolResult",
        id: "toolu_2:result",
        callId: "toolu_2",
        name: "Grep",
        output: "a.md:3: TODO",
        isError: false,
      },
      {
        type: "toolResult",
        id: "toolu_1:result",
        callId: "toolu_1",
        name: "Read",
        output: "# A",
        isError: false,
      },
      {
        type: "toolResult",
        id: "toolu_3:result",
        callId: "toolu_3",
        name: "mcp__github__list_issues",
        output: "No open issues.",
        isError: false,
      },
    ]);
    await client.stop();
  });

  it("passes a 300,000-character input and output through in full", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3";
    await startTurn(client, threadId, turnId);
    const log = `${"a line of the log with words\n".repeat(11_000)}last line`;
    const written = `${"a line of the file with words\n".repeat(11_000)}last line`;
    expect(log.length).toBeGreaterThan(300_000);
    expect(written.length).toBeGreaterThan(300_000);

    output.push(
      assistantBlocks(threadId, "message-1", [
        toolUse("toolu_1", "Bash", { command: "cat build.log" }),
        toolUse("toolu_2", "Write", { file_path: "/work/agent/copy.log", content: written }),
      ]),
    );
    output.push(
      toolResults(threadId, [
        toolResult("toolu_1", log),
        toolResult("toolu_2", [{ type: "text", text: log }]),
      ]),
    );
    output.push(resultMessage(threadId, turnId, "Done."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    const [, write, asText, asBlocks] = toolItems(notifications);
    expect(write).toMatchObject({ id: "toolu_2", input: { content: written } });
    expect(asText).toStrictEqual({
      type: "toolResult",
      id: "toolu_1:result",
      callId: "toolu_1",
      name: "Bash",
      output: log,
      isError: false,
    });
    expect((asBlocks as { output: string }).output).toBe(log);
    await client.stop();
  });

  it("reports a failing tool as an error result with what it returned", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "a4a4a4a4-a4a4-4a4a-8a4a-a4a4a4a4a4a4";
    await startTurn(client, threadId, turnId);
    const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ".repeat(60);

    output.push(
      assistantBlocks(threadId, "message-1", [
        toolUse("toolu_1", "Read", { file_path: "/work/agent/missing.md" }),
        toolUse("toolu_2", "Bash", { command: "screencapture shot.png" }),
        toolUse("toolu_3", "Bash", { command: "true" }),
      ]),
    );
    output.push(
      toolResults(threadId, [
        toolResult("toolu_1", "File does not exist: missing.md", true),
        toolResult(
          "toolu_2",
          [
            { type: "text", text: "Could not save all of it." },
            { type: "image", source: { type: "base64", media_type: "image/png", data: image } },
          ],
          true,
        ),
        // A tool that returned nothing.
        { type: "tool_result", tool_use_id: "toolu_3" },
      ]),
    );
    output.push(resultMessage(threadId, turnId, "Done."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(toolItems(notifications).slice(3)).toStrictEqual([
      {
        type: "toolResult",
        id: "toolu_1:result",
        callId: "toolu_1",
        name: "Read",
        output: "File does not exist: missing.md",
        isError: true,
      },
      {
        type: "toolResult",
        id: "toolu_2:result",
        callId: "toolu_2",
        name: "Bash",
        // An image is a placeholder, never its data.
        output: "Could not save all of it.\n[image image/png]",
        isError: true,
      },
      {
        type: "toolResult",
        id: "toolu_3:result",
        callId: "toolu_3",
        name: "Bash",
        output: "",
        isError: false,
      },
    ]);
    expect(JSON.stringify(notifications)).not.toContain(image.slice(0, 40));
    await client.stop();
  });

  it("does not report Bastion's own tools or the question to the person", async () => {
    const { client, notifications, output, threadId } = await createHarness({
      dynamicTools: AGENT_TOOLS,
    });
    const turnId = "a5a5a5a5-a5a5-4a5a-8a5a-a5a5a5a5a5a5";
    await startTurn(client, threadId, turnId);

    // They are recorded where Bastion answers them (item/tool/call and the prompt).
    const own: Array<[string, string]> = [
      ["toolu_1", "mcp__openbot__send_message"],
      ["toolu_2", "mcp__openbot_browser__open"],
      ["toolu_3", "mcp__bastion_connections__list_connections"],
      ["toolu_4", "mcp__bastion_memory__search"],
      ["toolu_5", "AskUserQuestion"],
    ];
    output.push(
      assistantBlocks(
        threadId,
        "message-1",
        own.map(([id, name]) => toolUse(id, name, { query: "licitacao" })),
      ),
    );
    output.push(
      toolResults(
        threadId,
        own.map(([id]) => toolResult(id, '1 entry for "licitacao".')),
      ),
    );
    // A tool of Claude's own between them is still reported, and so is a tool whose name only
    // looks like one of Bastion's.
    output.push(
      assistantBlocks(threadId, "message-2", [
        toolUse("toolu_6", "Bash", { command: "git status" }),
        toolUse("toolu_7", "mcp__bastion_memory_export__search", {}),
        toolUse("toolu_8", "mcp__openbot_browser__open", { url: "https://a.example/" }),
      ]),
    );
    output.push(
      toolResults(threadId, [
        toolResult("toolu_8", "Opened."),
        toolResult("toolu_7", "No such tool available.", true),
        toolResult("toolu_6", "clean"),
      ]),
    );
    output.push(resultMessage(threadId, turnId, "Done."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(toolItems(notifications).map((item) => [item.id, item.name])).toEqual([
      ["toolu_6", "Bash"],
      ["toolu_7", "mcp__bastion_memory_export__search"],
      ["toolu_7:result", "mcp__bastion_memory_export__search"],
      ["toolu_6:result", "Bash"],
    ]);
    expect(JSON.stringify(completedItems(notifications))).not.toContain("licitacao");
    await client.stop();
  });

  it("reports nothing new for a research child, a workflow step or a setup session", async () => {
    for (const session of [
      { toolProfile: "research-child", ephemeral: true },
      { toolProfile: "workflow-step", ephemeral: true },
      // A setup session has no profile of its own: it is a one-off session, not an agent's.
      { ephemeral: true },
    ]) {
      const { client, notifications, output, threadId } = await createHarness({
        ...session,
        dynamicTools: AGENT_TOOLS,
      });
      const turnId = "a6a6a6a6-a6a6-4a6a-8a6a-a6a6a6a6a6a6";
      await startTurn(client, threadId, turnId);

      output.push(
        assistantBlocks(threadId, "message-1", [
          toolUse("toolu_1", "Bash", { command: "ls" }),
          toolUse("toolu_2", "mcp__openbot_browser__open", { url: "https://a.example/" }),
        ]),
      );
      output.push(
        toolResults(threadId, [toolResult("toolu_1", "file-a"), toolResult("toolu_2", "Opened.")]),
      );
      output.push(assistantMessage(threadId, "message-2", "Done."));
      output.push(resultMessage(threadId, turnId, "Done."));
      await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

      // Every tool use as the step its chat shows, as before; no result.
      expect(completedItems(notifications)).toStrictEqual([
        {
          threadId,
          turnId,
          item: { id: "toolu_1", type: "toolCall", name: "Bash", input: { command: "ls" } },
        },
        {
          threadId,
          turnId,
          item: {
            id: "toolu_2",
            type: "toolCall",
            name: "mcp__openbot_browser__open",
            input: { url: "https://a.example/" },
          },
        },
        {
          threadId,
          turnId,
          item: { id: `${turnId}:assistant`, type: "agentMessage", text: "Done." },
        },
      ]);
      await client.stop();
    }
  });

  it("leaves out what a sub-agent calls and gets, and what a resumed session replays", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "a7a7a7a7-a7a7-4a7a-8a7a-a7a7a7a7a7a7";
    await startTurn(client, threadId, turnId);

    output.push(
      assistantBlocks(threadId, "message-1", [
        toolUse("toolu_task", "Task", { description: "Count files", prompt: "Count them." }),
      ]),
    );
    // The sub-agent's own call and result: internals of the Task call.
    output.push(
      assistantBlocks(
        threadId,
        "message-2",
        [toolUse("toolu_nested", "Bash", { command: "ls | wc -l" })],
        "toolu_task",
      ),
    );
    output.push(
      toolResults(threadId, [toolResult("toolu_nested", "42")], {
        parent_tool_use_id: "toolu_task",
      }),
    );
    // Not even a result that names the main call, when a sub-agent or a replay carries it.
    output.push(
      toolResults(threadId, [toolResult("toolu_task", "From the sub-agent.")], {
        parent_tool_use_id: "toolu_task",
      }),
    );
    output.push(toolResults(threadId, [toolResult("toolu_task", "Replayed.")], { isReplay: true }));
    output.push(toolResults(threadId, [toolResult("toolu_task", "42 files.")]));
    output.push(resultMessage(threadId, turnId, "42 files."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(toolItems(notifications)).toStrictEqual([
      {
        type: "toolCall",
        id: "toolu_task",
        name: "Task",
        input: { description: "Count files", prompt: "Count them." },
      },
      {
        type: "toolResult",
        id: "toolu_task:result",
        callId: "toolu_task",
        name: "Task",
        output: "42 files.",
        isError: false,
      },
    ]);
    await client.stop();
  });

  it("leaves the call without a result when the turn is interrupted", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "a8a8a8a8-a8a8-4a8a-8a8a-a8a8a8a8a8a8";
    await startTurn(client, threadId, turnId);

    output.push(
      assistantBlocks(threadId, "message-1", [
        toolUse("toolu_1", "Bash", { command: "git status" }),
        toolUse("toolu_2", "Bash", { command: "sleep 600" }),
      ]),
    );
    // One tool had ended; the other was running when the person stopped the turn.
    output.push(toolResults(threadId, [toolResult("toolu_1", "clean")]));
    await waitFor(() => toolItems(notifications).length === 3);
    await client.request("turn/interrupt", { threadId, turnId });
    // What Claude Code sends then: its own notice in place of the result of the tool it stopped,
    // a line for the person, and the end of the turn.
    output.push(toolResults(threadId, [toolResult("toolu_2", STOPPED_TOOL_NOTICE, true)]));
    output.push(
      toolResults(threadId, [{ type: "text", text: "[Request interrupted by user for tool use]" }]),
    );
    output.push(interruptedResult(threadId, turnId));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(turnStatuses(notifications)).toEqual([[turnId, "interrupted"]]);
    expect(completedItems(notifications).map((params) => params.item)).toStrictEqual([
      { type: "toolCall", id: "toolu_1", name: "Bash", input: { command: "git status" } },
      { type: "toolCall", id: "toolu_2", name: "Bash", input: { command: "sleep 600" } },
      {
        type: "toolResult",
        id: "toolu_1:result",
        callId: "toolu_1",
        name: "Bash",
        output: "clean",
        isError: false,
      },
      { id: `${turnId}:assistant`, type: "agentMessage", text: "" },
    ]);

    // An end that arrives late, after the turn and during the next one, belongs to neither;
    // the next turn reports its own tools as usual.
    output.push(toolResults(threadId, [toolResult("toolu_2", "Interrupted.", true)]));
    const nextTurnId = "b8b8b8b8-b8b8-4b8b-8b8b-b8b8b8b8b8b8";
    await startTurn(client, threadId, nextTurnId);
    output.push(toolResults(threadId, [toolResult("toolu_2", "Interrupted.", true)]));
    output.push(
      assistantBlocks(threadId, "message-2", [toolUse("toolu_3", "Bash", { command: "ls" })]),
    );
    output.push(toolResults(threadId, [toolResult("toolu_3", "file-a")]));
    output.push(resultMessage(threadId, nextTurnId, "Stopped."));
    await waitFor(() => turnStatuses(notifications).length === 2);

    expect(turnStatuses(notifications)).toEqual([
      [turnId, "interrupted"],
      [nextTurnId, "completed"],
    ]);
    expect(toolItems(notifications).map((item) => item.id)).toEqual([
      "toolu_1",
      "toolu_2",
      "toolu_1:result",
      "toolu_3",
      "toolu_3:result",
    ]);
    expect(JSON.stringify(notifications)).not.toContain("want to proceed");
    await client.stop();
  });

  it("records more than the preview of a large output, and where the rest is", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const turnId = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
    await startTurn(client, threadId, turnId);
    output.push(
      assistantBlocks(threadId, "message-1", [toolUse("toolu_1", "Bash", { command: "seq 9e4" })]),
    );
    const stdout = "0123456789".repeat(3_000);
    const path = "/home/person/.claude/projects/w/tool-results/b1.txt";
    const preview = `<persisted-output>\nOutput too large (321.2KB). Full output saved to: ${path}\n\nPreview (first 2KB):\n0123456789\n...\n</persisted-output>`;
    output.push(
      toolResults(threadId, [toolResult("toolu_1", preview)], {
        tool_use_result: {
          stdout,
          stderr: "",
          interrupted: false,
          persistedOutputPath: path,
          persistedOutputSize: 328_894,
        },
      }),
    );
    output.push(resultMessage(threadId, turnId, "Done."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(toolItems(notifications)[1]?.output).toBe(
      `${stdout}\n[full output ${path} (328894 bytes)]`,
    );
    await client.stop();
  });

  it("keeps reporting results when Claude Code refuses to stop the turn", async () => {
    const { client, notifications, output, generator, threadId } = await createHarness();
    const turnId = "a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2";
    generator.interrupt = async () => {
      throw new Error("Not now.");
    };
    await startTurn(client, threadId, turnId);
    output.push(
      assistantBlocks(threadId, "message-1", [
        toolUse("toolu_1", "Bash", { command: "ls" }),
        toolUse("toolu_2", "Bash", { command: "ls /none" }),
      ]),
    );
    await waitFor(() => toolItems(notifications).length === 2);
    await expect(client.request("turn/interrupt", { threadId, turnId })).rejects.toThrow(
      "Not now.",
    );
    output.push(toolResults(threadId, [toolResult("toolu_1", "file-a")]));
    output.push(toolResults(threadId, [toolResult("toolu_2", "No such file", true)]));
    output.push(resultMessage(threadId, turnId, "Done."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(turnStatuses(notifications)).toEqual([[turnId, "completed"]]);
    expect(
      toolItems(notifications)
        .slice(2)
        .map((item) => [item.callId, item.output, item.isError]),
    ).toEqual([
      ["toolu_1", "file-a", false],
      ["toolu_2", "No such file", true],
    ]);
    await client.stop();
  });

  it("tells the notice for a stopped tool from a result that comes after the stop", async () => {
    const { client, notifications, output, generator, threadId } = await createHarness();
    const turnId = "a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3";
    await startTurn(client, threadId, turnId);
    output.push(
      assistantBlocks(threadId, "message-1", [
        toolUse("toolu_1", "Bash", { command: "ls" }),
        toolUse("toolu_2", "Bash", { command: "sleep 600" }),
        toolUse("toolu_3", "Bash", { command: "sleep 700" }),
      ]),
    );
    await waitFor(() => toolItems(notifications).length === 3);
    const notice = (callId: string, kind: string) =>
      toolResults(threadId, [toolResult(callId, STOPPED_TOOL_NOTICE, true)], {
        tool_use_result: "User rejected tool use",
        tool_result_meta: [{ id: callId, non_execution_kind: kind }],
      });
    await client.request("turn/interrupt", { threadId, turnId });
    // It ended as the person asked to stop.
    output.push(toolResults(threadId, [toolResult("toolu_1", "file-a")]));
    output.push(notice("toolu_2", "cancelled"));
    // A second request fails: the notice is told by its mark, not by the request.
    generator.interrupt = async () => {
      throw new Error("Already stopping.");
    };
    await waitFor(() => toolItems(notifications).length === 4);
    await expect(client.request("turn/interrupt", { threadId, turnId })).rejects.toThrow();
    output.push(notice("toolu_3", "user-rejected"));
    output.push(interruptedResult(threadId, turnId));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(toolItems(notifications).map((item) => item.id)).toEqual([
      "toolu_1",
      "toolu_2",
      "toolu_3",
      "toolu_1:result",
    ]);
    await client.stop();
  });

  it("still takes an unmarked notice for one when only another stop request is refused", async () => {
    // An older Claude Code, which does not mark its notices. The refused request comes after the
    // accepted one, or while it is still waiting for its answer.
    for (const overlapping of [false, true]) {
      const { client, notifications, output, generator, threadId } = await createHarness();
      const turnId = "a4a4a4a4-a4a4-4a4a-8a4a-a4a4a4a4a4a4";
      await startTurn(client, threadId, turnId);
      output.push(
        assistantBlocks(threadId, "message-1", [
          toolUse("toolu_1", "Bash", { command: "sleep 9" }),
        ]),
      );
      await waitFor(() => toolItems(notifications).length === 1);

      let accept: () => void = () => undefined;
      const answer = new Promise<void>((resolve) => {
        accept = resolve;
      });
      generator.interrupt = async () => {
        await answer;
        return undefined;
      };
      const accepted = client.request("turn/interrupt", { threadId, turnId });
      if (!overlapping) {
        accept();
        await accepted;
      }
      generator.interrupt = async () => {
        throw new Error("Already stopping.");
      };
      await expect(client.request("turn/interrupt", { threadId, turnId })).rejects.toThrow(
        "Already stopping.",
      );
      accept();
      await accepted;

      output.push(toolResults(threadId, [toolResult("toolu_1", STOPPED_TOOL_NOTICE, true)]));
      output.push(interruptedResult(threadId, turnId));
      await waitFor(() => notifications.some((event) => event.method === "turn/completed"));
      expect(toolItems(notifications).map((item) => item.id)).toEqual(["toolu_1"]);
      await client.stop();
    }
  });

  it("reports a call and its result once, and nothing outside a turn", async () => {
    const { client, notifications, output, threadId } = await createHarness();
    const call = assistantBlocks(threadId, "message-1", [
      toolUse("toolu_1", "Bash", { command: "ls" }),
    ]);
    const result = toolResults(threadId, [toolResult("toolu_1", "file-a")]);
    // No turn yet.
    output.push(call);
    output.push(result);

    const turnId = "a9a9a9a9-a9a9-4a9a-8a9a-a9a9a9a9a9a9";
    await startTurn(client, threadId, turnId);
    // A result without a call, then the call and its result, each told twice.
    output.push(toolResults(threadId, [toolResult("toolu_0", "orphan")]));
    output.push(call);
    output.push(call);
    output.push(result);
    output.push(result);
    // Messages that are not what the SDK documents.
    output.push(assistantBlocks(threadId, "message-2", [null, { type: "tool_use" }, "text"]));
    output.push(toolResults(threadId, [null, { type: "tool_result" }, "text"]));
    output.push({
      type: "user",
      parent_tool_use_id: null,
      message: "text",
    } as unknown as SDKMessage);
    output.push(resultMessage(threadId, turnId, "Done."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(toolItems(notifications).map((item) => item.id)).toEqual(["toolu_1", "toolu_1:result"]);
    expect(turnStatuses(notifications)).toEqual([[turnId, "completed"]]);
    await client.stop();
  });

  it("reports them in a resumed session too, the one a new namespace restarted included", async () => {
    const { client, queries, notifications } = await createMultiQueryHarness();
    const threadId = "5e55105e-5510-4e55-8e55-105e55105e55";
    await client.request("thread/resume", resumeWithTools(threadId, AGENT_NAMESPACES));
    await client.request("thread/resume", resumeWithTools(threadId, AGENT_TOOLS));
    expect(queries).toHaveLength(3);
    const resumed = queries[2]?.output as TestQueue<SDKMessage>;
    const turnId = "b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1";
    await startTurn(client, threadId, turnId);

    resumed.push(
      assistantBlocks(threadId, "message-1", [
        toolUse("toolu_1", "Bash", { command: "ls" }),
        toolUse("toolu_2", "mcp__bastion_memory__open", { id: 12 }),
      ]),
    );
    resumed.push(
      toolResults(threadId, [toolResult("toolu_1", "file-a"), toolResult("toolu_2", "#12 …")]),
    );
    resumed.push(resultMessage(threadId, turnId, "Done."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));

    expect(toolItems(notifications).map((item) => item.id)).toEqual(["toolu_1", "toolu_1:result"]);
    await client.stop();
  });
});

describe("ClaudeAgentClient stored tools", () => {
  const SESSION = "5e5e5e5e-5e5e-4e5e-8e5e-5e5e5e5e5e5e";
  const START = Date.parse("2026-03-02T09:00:00.000Z");

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives the tools of a session that is not open, by the turns and ids they had live", async () => {
    const { client, queries } = await storedClient();
    const session = new StoredSession(SESSION);
    const first = session.user("Which number?");
    session.assistant("m1", [
      { type: "text", text: "Let me look." },
      toolUse("toolu_1", "Bash", { command: "cat number.txt" }),
    ]);
    session.user([toolResult("toolu_1", "7731-QX")], {
      // The SDK does not give this part.
      toolUseResult: { stdout: "7731-QX and more", stderr: "" },
    });
    session.assistant("m2", [
      toolUse("toolu_2", "mcp__openbot__send_message", { recipientBotIds: ["b"], text: "Hi" }),
    ]);
    session.user([toolResult("toolu_2", [{ type: "text", text: "Sent." }])]);
    session.assistant("m3", [{ type: "text", text: "It is 7731-QX." }]);
    const second = session.user("Thanks.");
    session.assistant("m4", [{ type: "text", text: "Any time." }]);
    const file = await session.save();
    const stored = await readFile(file, "utf8");
    const screen = await client.request("thread/read", { threadId: SESSION });

    await expect(client.readStoredTools(SESSION)).resolves.toStrictEqual({
      state: "read",
      turns: [
        {
          turnId: first,
          at: START,
          running: false,
          tools: [
            {
              item: {
                type: "toolCall",
                id: "toolu_1",
                name: "Bash",
                input: { command: "cat number.txt" },
              },
              at: START + 1_000,
            },
            {
              item: {
                type: "toolResult",
                id: "toolu_1:result",
                callId: "toolu_1",
                name: "Bash",
                output: "7731-QX",
                isError: false,
              },
              at: START + 2_000,
            },
            {
              item: {
                type: "toolCall",
                id: "toolu_2",
                name: "mcp__openbot__send_message",
                input: { recipientBotIds: ["b"], text: "Hi" },
              },
              own: { namespace: "openbot", tool: "send_message" },
              at: START + 3_000,
            },
            {
              item: {
                type: "toolResult",
                id: "toolu_2:result",
                callId: "toolu_2",
                name: "mcp__openbot__send_message",
                output: "Sent.",
                isError: false,
              },
              own: { namespace: "openbot", tool: "send_message" },
              at: START + 4_000,
            },
          ],
        },
        // Without tools, and given: live capture may have seen it, and recovery stops there.
        { turnId: second, at: START + 6_000, running: false, tools: [] },
      ],
    });

    // What the screen reads is as before, and nothing was started or written.
    await expect(client.request("thread/read", { threadId: SESSION })).resolves.toEqual(screen);
    expect(screen).toMatchObject({
      thread: {
        turns: [
          {
            id: first,
            items: [
              { type: "userMessage" },
              { type: "agentMessage", text: "Let me look." },
              { type: "agentMessage", text: "It is 7731-QX." },
            ],
          },
          { id: second, items: [{ type: "userMessage" }, { type: "agentMessage" }] },
        ],
      },
    });
    expect(JSON.stringify(screen)).not.toContain("toolu_");
    expect(queries).toHaveLength(0);
    await expect(readFile(file, "utf8")).resolves.toBe(stored);
    await client.stop();
  });

  it("names each of Bastion's tools, and only those", async () => {
    const { client } = await storedClient();
    const session = new StoredSession(SESSION);
    session.user("Go on.");
    const names = [
      "mcp__openbot__list_agents",
      "mcp__openbot_browser__open",
      "mcp__bastion_connections__call_connection_tool",
      "mcp__openbot_research__report",
      "mcp__bastion_memory__search",
      "mcp__bastion_notebook__write",
      "mcp__github__list_issues",
      "mcp__openbot_other__open",
      "openbot",
    ];
    session.assistant(
      "m1",
      names.map((name, index) => toolUse(`toolu_${index}`, name, {})),
    );
    await session.save();

    const turns = await readTurns(client, SESSION);
    expect(turns[0].tools.map(({ own }) => own && `${own.namespace}.${own.tool}`)).toEqual([
      "openbot.list_agents",
      "openbot_browser.open",
      "bastion_connections.call_connection_tool",
      "openbot_research.report",
      "bastion_memory.search",
      "bastion_notebook.write",
      undefined,
      undefined,
      undefined,
    ]);
    await client.stop();
  });

  it("keeps no image and no secret answer once recovered", async () => {
    const { client } = await storedClient();
    const session = new StoredSession(SESSION);
    const image = "iVBORw0KGgo".repeat(20);
    session.user("Set it up.");
    session.assistant("m1", [
      toolUse("toolu_1", "mcp__openbot_browser__screenshot", { tabId: "1" }),
    ]);
    session.user([
      toolResult("toolu_1", [
        { type: "text", text: "The page." },
        { type: "image", source: { type: "base64", media_type: "image/png", data: image } },
      ]),
    ]);
    session.assistant("m2", [
      toolUse("toolu_2", "AskUserQuestion", {
        questions: [{ header: "Key", question: "Which key?", isSecret: true }],
      }),
    ]);
    session.user([toolResult("toolu_2", 'User answered: "Which key?"="hunter2"')]);
    session.assistant("m3", [
      toolUse("toolu_3", "AskUserQuestion", {
        questions: [{ header: "Colour", question: "Which colour?" }],
      }),
    ]);
    session.user([toolResult("toolu_3", 'User answered: "Which colour?"="green"')]);
    await session.save();

    const turns = await readTurns(client, SESSION);
    expect(JSON.stringify(turns)).not.toContain(image);
    const events = recoveredEvents(turns, {
      provider: "claude",
      recorded: [],
      now: START + 60_000,
      firstLiveAt: null,
    });
    expect(
      events.filter(({ kind }) => kind === "tool_result").map(({ tool, text }) => [tool, text]),
    ).toEqual([
      ["openbot_browser.screenshot", "The page.\n[image image/png]"],
      ["ask_user", "[secret]"],
      ["ask_user", 'User answered: "Which colour?"="green"'],
    ]);
    expect(JSON.stringify(events)).not.toContain("hunter2");
    await client.stop();
  });

  it("gives tools used at once in the order they ended, without those of a sub-agent", async () => {
    const { client } = await storedClient();
    const session = new StoredSession(SESSION);
    session.user("Compare them.");
    const slow = session.assistant("m1", [toolUse("toolu_slow", "Task", { prompt: "Read" })]);
    const quick = session.assistant("m1", [toolUse("toolu_quick", "Read", { file_path: "b" })]);
    const early = session.assistant("m1", [toolUse("toolu_early", "Read", { file_path: "c" })]);
    session.assistant("m9", [toolUse("toolu_inner", "Bash", { command: "ls" })], {
      isSidechain: true,
      parentUuid: slow,
    });
    session.last = early;
    // Written as they ended, each one after its own call; the SDK puts them after both calls.
    const quickEnd = session.user([toolResult("toolu_quick", "B")], { parentUuid: quick });
    session.user([toolResult("toolu_slow", "A", true)], { parentUuid: slow });
    // The clock went back while it ran: its end is dated before every call.
    session.user([toolResult("toolu_early", "C")], {
      parentUuid: early,
      timestamp: new Date(START - 60_000).toISOString(),
    });
    session.last = quickEnd;
    session.assistant("m2", [{ type: "text", text: "Done." }]);
    await session.save();

    const turns = await readTurns(client, SESSION);
    expect(turns).toHaveLength(1);
    expect(
      turns[0].tools.map(({ item }) =>
        item.type === "toolCall" ? item.id : [item.id, item.output, item.isError],
      ),
    ).toEqual([
      "toolu_slow",
      "toolu_quick",
      "toolu_early",
      ["toolu_early:result", "C", false],
      ["toolu_quick:result", "B", false],
      ["toolu_slow:result", "A", true],
    ]);
    // Held at its call's time, not before it.
    expect(turns[0].tools[3].at).toBe(turns[0].tools[2].at);
    await client.stop();
  });

  it("gives no result for a tool that a stop or the end of the app cut short", async () => {
    const { client } = await storedClient();
    const session = new StoredSession(SESSION);
    session.user("Run them.");
    session.assistant("m1", [toolUse("toolu_failed", "Bash", { command: "false" })]);
    session.user([toolResult("toolu_failed", "Exit code 1", true)]);
    session.assistant("m2", [
      toolUse("toolu_ended", "Bash", { command: "git status" }),
      toolUse("toolu_aborted", "Bash", { command: "sleep 600" }),
      toolUse("toolu_refused", "Write", { file_path: "a", content: "b" }),
    ]);
    session.user([
      toolResult("toolu_ended", "clean"),
      toolResult("toolu_aborted", "Command was aborted before completion", true),
    ]);
    session.user([toolResult("toolu_refused", STOPPED_TOOL_NOTICE, true)]);
    session.user([{ type: "text", text: "[Request interrupted by user for tool use]" }]);
    session.user("Again.");
    session.assistant("m3", [toolUse("toolu_real", "Bash", { command: "exit 2" })]);
    session.user([toolResult("toolu_real", "Exit code 2", true)]);
    // A stop while the model was writing: the tool had failed by itself.
    session.user([{ type: "text", text: "[Request interrupted by user]" }]);
    session.user("Once more.");
    // The notice alone says it too.
    session.assistant("m4", [toolUse("toolu_noticed", "Bash", { command: "sleep 60" })]);
    session.user([toolResult("toolu_noticed", STOPPED_TOOL_NOTICE, true)]);
    session.user("And now?");
    session.assistant("m5", [toolUse("toolu_cut", "Bash", { command: "make" })]);
    await session.save();

    const items = (await readTurns(client, SESSION)).flatMap(({ tools }) =>
      tools.map(({ item }) => item.id),
    );
    expect(items).toEqual([
      "toolu_failed",
      "toolu_failed:result",
      "toolu_ended",
      "toolu_aborted",
      "toolu_refused",
      "toolu_ended:result",
      "toolu_real",
      "toolu_real:result",
      "toolu_noticed",
      "toolu_cut",
    ]);
    await client.stop();
  });

  it("gives after a compaction only what came later, as Claude Code keeps it", async () => {
    const { client } = await storedClient();
    const session = new StoredSession(SESSION);
    session.user("Which number?");
    session.assistant("m1", [toolUse("toolu_1", "Bash", { command: "cat x" })]);
    session.user([toolResult("toolu_1", "OLDNUMBER-7")]);
    session.compact();
    const summary = session.user("This session is being continued from a previous conversation", {
      isCompactSummary: true,
    });
    session.assistant("m2", [toolUse("toolu_2", "Bash", { command: "cat y" })]);
    session.user([toolResult("toolu_2", "NEWNUMBER-8")]);
    await session.save();

    const turns = await readTurns(client, SESSION);
    expect(turns.map(({ turnId }) => turnId)).toEqual([summary]);
    expect(turns[0].tools.map(({ item }) => item.id)).toEqual(["toolu_2", "toolu_2:result"]);
    await client.stop();
  });

  it("gives no time for a message whose time cannot be read", async () => {
    const { client } = await storedClient();
    const session = new StoredSession(SESSION);
    session.user("Look.", { timestamp: undefined });
    session.assistant("m1", [toolUse("toolu_1", "Bash", { command: "ls" })], { timestamp: "?" });
    session.user([toolResult("toolu_1", "a")]);
    await session.save();

    const turns = await readTurns(client, SESSION);
    expect(turns[0].at).toBeNull();
    expect(turns[0].tools.map(({ at }) => at)).toEqual([null, START + 2_000]);
    await client.stop();
  });

  it("says that a session without a file, or without messages, is gone", async () => {
    const { client } = await storedClient();
    await expect(client.readStoredTools(SESSION)).resolves.toEqual({
      state: "gone",
    });
    await new StoredSession(SESSION).save();
    await expect(client.readStoredTools(SESSION)).resolves.toEqual({
      state: "gone",
    });
    await client.stop();
  });

  it("marks the turn that is running, and waits when it is not in the file", async () => {
    const { client, output, notifications, threadId } = await createHarness();
    vi.stubEnv("CLAUDE_CONFIG_DIR", root as string);
    const session = new StoredSession(threadId);
    const before = session.user("Before.");
    await session.save();
    const turnId = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
    await startTurn(client, threadId, turnId);

    await expect(client.readStoredTools(threadId)).resolves.toEqual({
      state: "later",
    });

    session.user("Hello", { uuid: turnId });
    session.assistant("m1", [toolUse("toolu_1", "Bash", { command: "ls" })]);
    await session.save();
    const states = async () =>
      (await readTurns(client, threadId)).map((turn) => [turn.turnId, turn.running]);
    await expect(states()).resolves.toEqual([
      [before, false],
      [turnId, true],
    ]);

    // Over by the time the file was read: what was read of it may be only a part.
    const reading = states();
    output.push(resultMessage(threadId, turnId, "Done."));
    await waitFor(() => notifications.some((event) => event.method === "turn/completed"));
    await expect(reading).resolves.toEqual([
      [before, false],
      [turnId, true],
    ]);
    await expect(states()).resolves.toEqual([
      [before, false],
      [turnId, false],
    ]);
    await client.stop();
  });

  const says = (text: string) => ({ type: "text", text });
  const calls = (id = "toolu_1") => toolUse(id, "Bash", { command: "ls" });
  const returns = (id = "toolu_1") => [toolResult(id, "file-a")];
  const API_ERROR = "API Error: 529 Overloaded";
  type Line = { user: unknown[] } | { assistant: unknown[]; model?: string; id?: string };

  /** What the screen reads never tells of a turn that shows no answer; `unanswered` does. */
  it.each<[string, Line[], { said: string[]; unanswered: boolean; failed?: string }]>([
    ["nothing yet", [], { said: [], unanswered: true }],
    ["an answer alone", [{ assistant: [says("Hi.")] }], { said: ["Hi."], unanswered: false }],
    ["a call without a result", [{ assistant: [calls()] }], { said: [], unanswered: true }],
    [
      "a text and then a call, each a message",
      [{ assistant: [says("Let me look.")] }, { assistant: [calls()] }, { user: returns() }],
      { said: ["Let me look."], unanswered: true },
    ],
    [
      "a text and a call in one message",
      [{ assistant: [says("Let me look."), calls()] }, { user: returns() }],
      { said: ["Let me look."], unanswered: true },
    ],
    [
      "a call and a text in one message",
      [{ assistant: [calls(), says("Let me look.")] }, { user: returns() }],
      { said: ["Let me look."], unanswered: true },
    ],
    [
      "a call and then a text of the same reply, each stored apart",
      [
        { assistant: [calls()], id: "reply" },
        { user: returns() },
        { assistant: [says("Let me look.")], id: "reply" },
      ],
      { said: ["Let me look."], unanswered: true },
    ],
    [
      "an answer after its calls",
      [
        { assistant: [says("Let me look."), calls()] },
        { user: returns() },
        { assistant: [calls("toolu_2")] },
        { user: returns("toolu_2") },
        { assistant: [says("One file.")] },
      ],
      { said: ["Let me look.", "One file."], unanswered: false },
    ],
    [
      "a result that comes after the answer",
      [{ assistant: [calls()] }, { assistant: [says("It runs.")] }, { user: returns() }],
      { said: ["It runs."], unanswered: false },
    ],
    [
      "an API error after a call",
      [
        { assistant: [calls()] },
        { user: returns() },
        { assistant: [says(API_ERROR)], model: "<synthetic>" },
      ],
      { said: [], unanswered: true, failed: API_ERROR },
    ],
    [
      "an API error after an answer",
      [{ assistant: [says("Hi.")] }, { assistant: [says(API_ERROR)], model: "<synthetic>" }],
      { said: ["Hi."], unanswered: false, failed: API_ERROR },
    ],
  ])(
    "says apart from its status whether a turn shows its answer: %s",
    async (_, lines, expected) => {
      const { client } = await storedClient();
      const session = new StoredSession(SESSION);
      const id = session.user("Look.");
      const texts: string[] = [];
      for (const [index, line] of lines.entries()) {
        if ("user" in line) {
          session.user(line.user);
          continue;
        }
        const { assistant, model = "claude-sonnet-5", id: reply = `m${index}` } = line;
        const message = { role: "assistant", id: reply, model, content: assistant };
        const uuid = session.assistant(reply, assistant, { message });
        if (model !== "<synthetic>" && assistant.some((block) => isText(block))) texts.push(uuid);
      }
      const next = session.user("Thanks.");
      await session.save();

      const { thread } = await client.request<ThreadResponse>("thread/read", { threadId: SESSION });

      const turns = thread.turns ?? [];
      const { failed, said, unanswered } = expected;
      const person = (uuid: string, text: string) => ({
        id: uuid,
        type: "userMessage",
        clientId: uuid,
        content: [says(text)],
      });
      expect(turns.map(({ status, error, items }) => ({ status, error, items }))).toEqual([
        {
          status: failed ? "failed" : "completed",
          error: failed ? { message: failed } : undefined,
          items: [
            person(id, "Look."),
            ...said.map((text, index) => ({ id: texts[index], type: "agentMessage", text })),
          ],
        },
        { status: "completed", error: undefined, items: [person(next, "Thanks.")] },
      ]);
      // The message of another turn takes nothing from this one.
      expect(turns.map((turn) => turn.unanswered)).toEqual([unanswered, true]);
      await client.stop();
    },
  );

  const isText = (block: unknown) => (block as { type: string }).type === "text";

  /** A client with a folder of its own for Claude Code's sessions, and none open. */
  async function storedClient() {
    root = await mkdtemp(join(tmpdir(), "openbot-claude-client-"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", root);
    const queries: unknown[] = [];
    const client = new ClaudeAgentClient(
      { executable: "/bin/true", version: "2.1.231" },
      (params) => {
        queries.push(params);
        throw new Error("No query is expected.");
      },
    );
    client.start();
    return { client, queries };
  }

  async function readTurns(client: ClaudeAgentClient, threadId: string) {
    const reading = await client.readStoredTools(threadId);
    if (reading.state !== "read") throw new Error(`The session was not read: ${reading.state}`);
    return reading.turns;
  }

  /** A session's file as Claude Code writes it, one message a second. */
  class StoredSession {
    readonly #lines: Array<Record<string, unknown>> = [];
    /** The message that the next one follows. */
    last: string | null = null;

    constructor(readonly id: string) {}

    user(content: unknown, extra: Record<string, unknown> = {}): string {
      return this.#add({ type: "user", message: { role: "user", content }, ...extra });
    }

    assistant(id: string, content: unknown[], extra: Record<string, unknown> = {}): string {
      return this.#add({
        type: "assistant",
        message: { role: "assistant", id, content },
        ...extra,
      });
    }

    compact(): void {
      this.#add({
        type: "system",
        subtype: "compact_boundary",
        content: "Conversation compacted",
        parentUuid: null,
        logicalParentUuid: this.last,
        compactMetadata: { trigger: "auto", preTokens: 9 },
      });
    }

    async save(): Promise<string> {
      const folder = join(root as string, "projects", "-work-agent");
      await mkdir(folder, { recursive: true });
      const file = join(folder, `${this.id}.jsonl`);
      // Claude Code writes lines that are no message too.
      const lines = [{ type: "mode", sessionId: this.id }, ...this.#lines];
      await writeFile(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
      return file;
    }

    #add(line: Record<string, unknown>): string {
      const index = this.#lines.length;
      const uuid = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      const added = {
        parentUuid: this.last,
        isSidechain: false,
        sessionId: this.id,
        uuid,
        timestamp: new Date(START + index * 1_000).toISOString(),
        ...line,
      };
      this.#lines.push(added);
      this.last = added.uuid;
      return added.uuid;
    }
  }
});

/** The memory tools as the service declares a namespace: JSON Schema, not Zod. */
const MEMORY_NAMESPACE = {
  type: "namespace",
  name: "bastion_memory",
  description: "Search the dated record of this conversation.",
  tools: [
    {
      type: "function",
      name: "search",
      description: "Search the record of this conversation.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words to look for." },
          from: { type: "string", description: "First day, as YYYY-MM-DD." },
          types: {
            type: "array",
            description: "Who said it.",
            items: { type: "string", enum: ["person", "agent", "tool", "other"] },
          },
          limit: { type: "integer", minimum: 1, maximum: 20, description: "How many entries." },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "open",
      description: "Read one entry in full.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "integer", description: "The entry's number." } },
        required: ["id"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "timeline",
      description: "List what happened in a period.",
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string", description: "First day, as YYYY-MM-DD." },
          to: { type: "string", description: "Last day, as YYYY-MM-DD." },
        },
        required: ["from"],
        additionalProperties: false,
      },
    },
  ],
};

/**
 * The namespaces the service passes for every agent. The adapter has its own servers for them,
 * so a tool that only this declaration names (`declared_only`) is never offered.
 */
const AGENT_NAMESPACES = ["openbot_browser", "openbot", "bastion_connections"].map((name) => ({
  type: "namespace",
  name,
  tools: [
    {
      type: "function",
      name: "declared_only",
      description: "In the declaration only.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
  ],
}));

/** What an agent with memory tools is started and resumed with. */
const AGENT_TOOLS = [...AGENT_NAMESPACES, MEMORY_NAMESPACE];

const OWN_SERVERS = ["openbot_browser", "openbot", "bastion_connections"];

/** The thread/start of an agent's own conversation, as the service sends it. */
function agentThread(cwd: string, dynamicTools: unknown[]): Record<string, unknown> {
  return {
    cwd,
    model: "claude-sonnet-5",
    developerInstructions: "",
    ephemeral: false,
    serviceName: "openbot",
    dynamicTools,
  };
}

/** A thread/resume with the instructions the harness started with and these dynamic tools. */
function resumeWithTools(threadId: string, dynamicTools: unknown[]): Record<string, unknown> {
  return { ...resumeParams(threadId, "Be concise."), dynamicTools };
}

function serverNames(options: unknown): string[] {
  return Object.keys((options as Options | undefined)?.mcpServers ?? {});
}

describe("ClaudeAgentClient changed instructions", () => {
  it("gives back a turn sent with them so that only what the person wrote is left", async () => {
    const { client, queries, threadId } = await createMultiQueryHarness();
    const instructions = instructionsBlock("You are Lia.\n\nAnswer in Portuguese.");
    const notice = turnHeadBlock("resume notice", "x", ["- a"]);
    const now = Date.parse("2026-12-24T17:23:00Z");
    const written = ["Good morning\n\nand more", "\n\nAfter a blank line", "/compact"];
    const sent = (queries[0].prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
    const stored: Parameters<typeof writeSession>[1] = [];
    for (const text of written) {
      const message = composeTurnHead(text, now, "America/Sao_Paulo", { notice });
      await client.request("turn/start", {
        threadId,
        clientUserMessageId: randomUUID(),
        input: [instructions, message].map((item) => ({ type: "text", text: item })),
      });
      const { content } = (await sent.next()).value?.message ?? {};
      // Claude Code keeps the blocks of a message as it was given them.
      stored.push({ type: "user", text: content as Array<{ type: "text"; text: string }> });
      queries[0].output.push(resultMessage(threadId, randomUUID(), ""));
    }
    await writeSession(threadId, stored);

    const { thread } = await client.request<ThreadResponse>("thread/read", { threadId });

    const { messages } = snapshotFromThread("lia", thread, () => null);
    expect(messages.map(({ text }) => text)).toEqual(written);
    await client.stop();
  });
});

/** Writes a session file where Claude Code keeps it, under a config folder of this test. */
async function writeSession(
  threadId: string,
  messages: Array<{
    type: "user" | "assistant";
    model?: string;
    text: string | Array<{ type: "text"; text: string }>;
  }>,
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
      message: {
        role: type,
        ...(model ? { model } : {}),
        content: typeof text === "string" ? [{ type: "text", text }] : text,
      },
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
  generator: Query;
  closed: boolean;
}

/** `threadParams`: what the thread/start adds or replaces (dynamic tools). */
async function createMultiQueryHarness(threadParams: Record<string, unknown> = {}): Promise<{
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
      const generator = output[Symbol.asyncIterator]() as Query;
      const recorded: RecordedQuery = {
        options: (params.options ?? {}) as Record<string, unknown>,
        prompt: params.prompt,
        output,
        generator,
        closed: false,
      };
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
    ...threadParams,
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

/** `answer`: how the service answers a tool call; by default it succeeds with "ok". */
async function createProfileHarness(
  answer: (client: ClaudeAgentClient, requestId: string | number) => void = (client, requestId) =>
    client.respond(requestId, {
      success: true,
      contentItems: [{ type: "inputText", text: "ok" }],
    }),
): Promise<{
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
    answer(client, request.id);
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

/** `threadParams`: what the thread/start adds or replaces (a tool profile, dynamic tools). */
async function createHarness(threadParams: Record<string, unknown> = {}): Promise<{
  client: ClaudeAgentClient;
  notifications: Array<{ method: string; params: unknown }>;
  output: TestQueue<SDKMessage>;
  generator: Query;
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
    ...threadParams,
  });
  return { client, notifications, output, generator, threadId: thread.thread.id };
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

/** What Claude Code gives the model as the result of a tool the person stopped. */
const STOPPED_TOOL_NOTICE =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

/** The result of a turn the person stopped while a tool was running, as Claude Code sends it. */
function interruptedResult(threadId: string, turnId: string): SDKMessage {
  return {
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    terminal_reason: "aborted_tools",
    result: "",
    errors: ["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],
    session_id: threadId,
    uuid: turnId,
  } as unknown as SDKMessage;
}

/** An assistant message with these content blocks; a sub-agent's has the call that started it. */
function assistantBlocks(
  threadId: string,
  messageId: string,
  content: unknown[],
  parentToolUseId: string | null = null,
): SDKMessage {
  return {
    type: "assistant",
    parent_tool_use_id: parentToolUseId,
    session_id: threadId,
    uuid: messageId,
    message: { role: "assistant", content },
  } as unknown as SDKMessage;
}

function toolUse(id: string, name: string, input: unknown): Record<string, unknown> {
  return { type: "tool_use", id, name, input };
}

/** The user message the SDK sends once tools ran: what each one returned to the model. */
function toolResults(
  threadId: string,
  content: unknown[],
  extra: Record<string, unknown> = {},
): SDKMessage {
  return {
    type: "user",
    parent_tool_use_id: null,
    session_id: threadId,
    message: { role: "user", content },
    ...extra,
  } as unknown as SDKMessage;
}

function toolResult(toolUseId: string, content: unknown, isError = false): Record<string, unknown> {
  return {
    type: "tool_result",
    tool_use_id: toolUseId,
    content,
    ...(isError ? { is_error: true } : {}),
  };
}

interface CompletedItem {
  threadId: string;
  turnId: string;
  item: Record<string, unknown>;
}

/** The params of every item/completed, in the order they were emitted. */
function completedItems(
  notifications: Array<{ method: string; params: unknown }>,
): CompletedItem[] {
  return notifications
    .filter((event) => event.method === "item/completed")
    .map((event) => event.params as CompletedItem);
}

/** The tool calls and results reported, in the order they were emitted. */
function toolItems(
  notifications: Array<{ method: string; params: unknown }>,
): Array<Record<string, unknown>> {
  return completedItems(notifications)
    .map((params) => params.item)
    .filter((item) => item.type === "toolCall" || item.type === "toolResult");
}

function turnStatuses(
  notifications: Array<{ method: string; params: unknown }>,
): Array<[string, string]> {
  return notifications
    .filter((event) => event.method === "turn/completed")
    .map((event) => {
      const turn = (event.params as { turn: { id: string; status: string } }).turn;
      return [turn.id, turn.status];
    });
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

/** What the client still had to say of what already happened has been said. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for Claude adapter events.");
}
