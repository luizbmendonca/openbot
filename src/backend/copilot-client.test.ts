// @vitest-environment node

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CopilotClient,
  RuntimeConnection,
  type SessionConfig,
  type SessionEvent,
} from "@github/copilot-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerUpdateCommand } from "../shared/providers";
import { isMissingSession } from "./agent-service";
import { OPENBOT_BROWSER_NAMESPACE } from "./browser-tools";
import { BASTION_CONNECTIONS_NAMESPACE } from "./connections/connections-service";
import { BASTION_SETUP_NAMESPACE } from "./connections/setup-session";
import {
  COPILOT_OWN_NAMESPACES,
  COPILOT_RESEARCH_CHILD_EXCLUDED_TOOLS,
  CopilotAccessError,
  CopilotAgentClient,
  copilotNoAccessReason,
  copilotPremiumUsage,
  copilotSignInMessage,
  copilotUsage,
  isConnectionClosed,
  isCopilotNoAccess,
  isMissingCopilotSession,
} from "./copilot-client";
import { BASTION_MEMORY_NAMESPACE } from "./memory/memory-tools";
import { BASTION_NOTEBOOK_NAMESPACE } from "./memory/notebook-tools";
import { recoveredEvents, type StoredTurn } from "./memory/recovered-tools";
import type { AppServerNotification, AppServerRequest } from "./protocol";
import { OPENBOT_RESEARCH_NAMESPACE } from "./research-bridge";
import {
  copilotCompaction as compaction,
  copilotEvent as event,
  FakeCopilotSdk as FakeSdk,
  FakeCopilotSession as FakeSession,
  copilotModelCall as modelCall,
  copilotToolComplete as toolComplete,
  copilotToolStart as toolStart,
  copilotTruncation as truncation,
} from "./testing/copilot-sdk-fake";

/** The protocol version the bundled SDK speaks; the fake runtime below reports it. */
const SDK_PROTOCOL_VERSION = 3;
const CLI = { executable: "/usr/local/bin/copilot", version: "1.0.112" };
const clients: CopilotAgentClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.stop()));
});

describe("CopilotAgentClient", () => {
  it("reads the signed-in account and reports a signed-out CLI", async () => {
    const { client, sdk } = await createHarness();
    await expect(client.request("account/read", {})).resolves.toEqual({
      account: {
        type: "copilot",
        email: null,
        login: "octocat",
        host: "https://github.com",
        authType: "user",
        planType: null,
      },
      requiresOpenaiAuth: false,
    });

    sdk.auth = { isAuthenticated: false, statusMessage: "Not logged in" };
    await expect(client.request("account/read", {})).resolves.toEqual({
      account: null,
      requiresOpenaiAuth: false,
    });
  });

  it("refuses a signed-in account without Copilot access, naming the account", async () => {
    const { client, sdk } = await createHarness();
    sdk.listModelsError = rpcError(
      -32603,
      'Failed to list models: 403 {"message":"You are not authorized to use this Copilot feature."}',
    );
    const read = client.request("account/read", {});
    await expect(read).rejects.toBeInstanceOf(CopilotAccessError);
    await expect(read).rejects.toThrow(
      "Your GitHub account (@octocat) has no Copilot access. Turn on Copilot Free or a plan at github.com/settings/copilot.",
    );
    expect(client.running).toBe(true);
  });

  it("does not mistake a network failure for missing Copilot access", async () => {
    const { client, sdk } = await createHarness();
    sdk.listModelsError = rpcError(-32603, "fetch failed: getaddrinfo ENOTFOUND api.github.com");
    await expect(client.request("account/read", {})).resolves.toMatchObject({
      account: { type: "copilot", login: "octocat" },
    });
    for (const message of [
      "fetch failed: read ECONNRESET",
      "Request timed out after 30000ms",
      "HTTP 503 Service Unavailable",
      "HTTP 502 while listing models",
      "Connection is closed.",
      // A proxy's bare refusal says nothing about the Copilot entitlement.
      "403 Forbidden",
      "Request failed with status code 403",
      "Request to https://api.githubcopilot.com failed: 403 Forbidden",
      "copilot-proxy.corp.example: 403 Forbidden",
      "403 Forbidden from copilot-proxy",
      "Copilot request failed with status code 403",
    ]) {
      expect(isCopilotNoAccess(rpcError(-32603, message)), message).toBe(false);
    }
    for (const message of [
      "HTTP 403: not authorized to use this Copilot feature",
      "copilot_internal access no_access",
      "Failed to list models: 403",
      "list models: 403 Forbidden",
      "You are not licensed to use Copilot.",
      "Copilot Pro trials have been temporarily paused.",
    ]) {
      expect(copilotNoAccessReason(rpcError(-32603, message)), message).toBe("entitlement");
    }
    expect(
      copilotNoAccessReason(
        rpcError(-32603, "Personal Access Token does not have Copilot Requests permission"),
      ),
    ).toBe("token");
    expect(
      copilotNoAccessReason(
        rpcError(
          -32603,
          "You are not authorized to use this Copilot feature, it requires an enterprise or organization policy to be enabled.",
        ),
      ),
    ).toBe("policy");
    expect(
      isCopilotNoAccess(Object.assign(new Error("Request failed"), { data: { status: 403 } })),
    ).toBe(false);
    expect(
      isCopilotNoAccess(
        Object.assign(new Error("Request failed"), {
          data: { status: 403, message: "Copilot is disabled for this account" },
        }),
      ),
    ).toBe(true);
    expect(
      isCopilotNoAccess(
        Object.assign(new Error("Request failed"), {
          data: { status: 403, message: "Forbidden by copilot-proxy" },
        }),
      ),
    ).toBe(false);
  });

  it("points an account blocked by an organization policy to its admin", async () => {
    const { client, sdk } = await createHarness();
    sdk.listModelsError = rpcError(
      -32603,
      "Failed to list models: 403 You are not authorized to use this Copilot feature, it requires an enterprise or organization policy to be enabled.",
    );
    const read = client.request("account/read", {});
    await expect(read).rejects.toMatchObject({ name: "CopilotAccessError", reason: "policy" });
    await expect(read).rejects.toThrow(
      "Your GitHub account (@octocat) cannot use Copilot here: an enterprise or organization policy must allow it. Ask your organization admin to enable Copilot for your account.",
    );
  });

  it("explains sign-in for the managed runtime, which has no copilot command", () => {
    expect(copilotSignInMessage("installed")).toBe("Run `copilot login` to use GitHub Copilot.");
    expect(copilotSignInMessage("managed")).toContain("or sign in with `gh auth login`");
    expect(copilotSignInMessage("managed")).toContain(
      "Bastion keeps using its own compatible runtime.",
    );
  });

  it("qualifies model ids, drops disabled models and keeps reasoning only where supported", async () => {
    const { client } = await createHarness();
    const response = await client.request<{ data: Array<Record<string, unknown>> }>(
      "model/list",
      {},
    );
    expect(response.data).toEqual([
      {
        model: "copilot:gpt-5.4",
        displayName: "GPT-5.4",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [
          { reasoningEffort: "low" },
          { reasoningEffort: "medium" },
          { reasoningEffort: "high" },
        ],
        billingMultiplier: 1,
      },
      {
        model: "copilot:claude-sonnet-4.6",
        displayName: "Claude Sonnet 4.6",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
        billingMultiplier: 1,
      },
    ]);
  });

  it("creates a native session with Bastion tools, instructions and no Copilot Memory", async () => {
    const { client, sdk } = await createHarness();
    await client.request("model/list", {});
    const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {
      cwd: "/work/agent",
      runtimeWorkspaceRoots: ["/work/agent", "/work/shared"],
      model: "copilot:gpt-5.4",
      effort: "high",
      developerInstructions: "Use openbot.send_message to reply.",
      dynamicTools: DYNAMIC_TOOLS,
    });

    const config = sdk.created[0] as SessionConfig;
    expect(config).toMatchObject({
      sessionId: thread.id,
      model: "gpt-5.4",
      reasoningEffort: "high",
      workingDirectory: "/work/agent",
      additionalDirectories: ["/work/shared"],
      streaming: true,
      memory: { enabled: false },
      systemMessage: { mode: "append" },
    });
    expect(String(config.systemMessage?.content)).toContain("Use openbot.send_message to reply.");
    expect(String(config.systemMessage?.content)).toContain("openbot__send_message");
    expect(config.tools?.map((tool) => tool.name)).toEqual([
      "openbot_browser__open",
      "openbot__send_message",
      "bastion_connections__list_connections",
    ]);
    expect(config.tools?.every((tool) => tool.skipPermission)).toBe(true);
    expect(config.tools?.[0]?.parameters).toEqual(DYNAMIC_TOOLS[0].tools[0].inputSchema);
    await expect(
      Promise.resolve(config.onPermissionRequest?.({ kind: "shell" } as never, { sessionId: "x" })),
    ).resolves.toEqual({ kind: "approve-once" });
  });

  it("starts a research child without sub-agents and deletes its session once its turn ends", async () => {
    const { client, sdk, notifications } = await createHarness();
    await client.request("model/list", {});
    const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {
      cwd: "/work/agent",
      model: "copilot:gpt-5.4",
      developerInstructions: "",
      ephemeral: true,
      toolProfile: "research-child",
      dynamicTools: [
        {
          type: "namespace",
          name: "openbot_research",
          tools: [{ name: "read_page", description: "Read", inputSchema: { type: "object" } }],
        },
      ],
    });
    const config = sdk.created[0] as SessionConfig;
    expect(config).toMatchObject({
      sessionId: thread.id,
      excludedTools: [...COPILOT_RESEARCH_CHILD_EXCLUDED_TOOLS],
      includedBuiltinAgents: [],
      customAgents: [],
    });
    expect(config.tools?.map((tool) => tool.name)).toEqual(["openbot_research__read_page"]);

    await client.request("turn/start", {
      threadId: thread.id,
      clientUserMessageId: "t1",
      input: [],
    });
    sdk.sessions[0]?.emit(event("session.idle", {}));
    expect(turnStatuses(notifications)).toEqual([["t1", "completed"]]);
    await waitFor(() => sdk.deleted.length === 1);
    expect(sdk.deleted).toEqual([thread.id]);
    expect(sdk.sessions[0]?.disconnected).toBe(true);
  });

  it("starts a workflow step without sub-agents or questions, with only the tools it is given", async () => {
    const { client, sdk } = await createHarness();
    await client.request("model/list", {});
    const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {
      cwd: "/work/agent",
      model: "copilot:gpt-5.4",
      developerInstructions: "",
      ephemeral: true,
      toolProfile: "workflow-step",
      dynamicTools: [
        {
          type: "namespace",
          name: "openbot_browser",
          tools: [{ name: "open", description: "Open", inputSchema: { type: "object" } }],
        },
      ],
    });
    const config = sdk.created[0] as SessionConfig;
    expect(config).toMatchObject({
      sessionId: thread.id,
      excludedTools: [...COPILOT_RESEARCH_CHILD_EXCLUDED_TOOLS],
      includedBuiltinAgents: [],
      customAgents: [],
    });
    expect(config.tools?.map((tool) => tool.name)).toEqual(["openbot_browser__open"]);
  });

  it("keeps an agent's session and its sub-agents", async () => {
    const { client, sdk, session, threadId } = await startedThread();
    const config = sdk.created[0] as SessionConfig;
    expect(config).not.toHaveProperty("excludedTools");
    expect(config).not.toHaveProperty("includedBuiltinAgents");
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    session().emit(event("session.idle", {}));
    await client.request("turn/start", { threadId, clientUserMessageId: "t2", input: [] });
    expect(sdk.deleted).toEqual([]);
    expect(session().disconnected).toBe(false);
  });

  it("does not send reasoning effort to a model without reasoning support", async () => {
    const { client, sdk } = await createHarness();
    await client.request("model/list", {});
    await client.request("thread/start", {
      cwd: "/work/agent",
      model: "copilot:claude-sonnet-4.6",
      effort: "high",
    });
    expect(sdk.created[0]).toMatchObject({ model: "claude-sonnet-4.6" });
    expect(sdk.created[0]).not.toHaveProperty("reasoningEffort");
  });

  it("streams deltas, reconciles the final message and completes on idle", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    const turnId = "delivery-1";
    await client.request("turn/start", {
      threadId,
      clientUserMessageId: turnId,
      input: [{ type: "text", text: "Hello" }],
    });
    expect(session().sent[0]).toMatchObject({
      prompt: "Hello",
      clientTurnId: turnId,
      mode: "enqueue",
    });

    session().emit(event("assistant.message_delta", { messageId: "m1", deltaContent: "Hi" }));
    session().emit(
      event("assistant.message_delta", { messageId: "c1", deltaContent: "child" }, "sub-agent"),
    );
    session().emit(event("assistant.message", { messageId: "m1", content: "Hi there" }));
    session().emit(event("assistant.message", { messageId: "m2", content: "Done." }));
    session().emit(event("session.idle", {}));

    const deltas = notifications
      .filter((item) => item.method === "item/agentMessage/delta")
      .map((item) => (item.params as { delta: string }).delta);
    expect(deltas.join("")).toBe("Hi there\n\nDone.");
    expect(notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "turn/started",
          params: { threadId, turn: { id: turnId, status: "inProgress" } },
        }),
        expect.objectContaining({
          method: "item/completed",
          params: expect.objectContaining({
            item: { id: `${turnId}:assistant`, type: "agentMessage", text: "Hi there\n\nDone." },
          }),
        }),
        expect.objectContaining({
          method: "turn/completed",
          params: { threadId, turn: { id: turnId, status: "completed" } },
        }),
        expect.objectContaining({ method: "account/rateLimits/updated" }),
      ]),
    );
  });

  it("reports interrupted and failed turns", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    await client.request("turn/interrupt", { threadId, turnId: "t1" });
    expect(session().aborted).toBe(1);
    session().emit(event("abort", { reason: "user_initiated" }));
    session().emit(event("session.idle", { aborted: true }));

    await client.request("turn/start", { threadId, clientUserMessageId: "t2", input: [] });
    session().emit(event("session.error", { errorType: "model", message: "Rate limited" }));
    session().emit(event("session.idle", {}));

    expect(turnStatuses(notifications)).toEqual([
      ["t1", "interrupted"],
      ["t2", "failed"],
    ]);
    expect(notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "error",
          params: { threadId, turnId: "t2", message: "Rate limited" },
        }),
      ]),
    );
  });

  it("never lets a late idle from a failed turn complete the next turn", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    session().emit(
      event("session.error", {
        errorType: "model",
        message: "Rate limited",
        originatingMessageId: "message-1",
      }),
    );

    session().consumeOnSend = false;
    await client.request("turn/start", { threadId, clientUserMessageId: "t2", input: [] });
    // t1's idle arrives after t2 was sent but before the runtime consumed t2's prompt.
    session().emit(event("session.idle", {}));
    // An error for t1 must not fail t2 either.
    session().emit(
      event("session.error", {
        errorType: "model",
        message: "late",
        originatingMessageId: "message-1",
      }),
    );
    expect(turnStatuses(notifications)).toEqual([["t1", "failed"]]);

    session().emit(
      event("user.message", { content: "", messageId: "message-2", clientTurnId: "t2" }),
    );
    session().emit(event("assistant.message", { messageId: "m2", content: "Second answer" }));
    session().emit(event("session.idle", {}));
    expect(turnStatuses(notifications)).toEqual([
      ["t1", "failed"],
      ["t2", "completed"],
    ]);
    expect(notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "item/completed",
          params: expect.objectContaining({
            turnId: "t2",
            item: { id: "t2:assistant", type: "agentMessage", text: "Second answer" },
          }),
        }),
      ]),
    );
  });

  it("fails a turn on an unattributed error only after its prompt was consumed", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    session().consumeOnSend = false;
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    // Before the runtime consumed t1's prompt, an error naming no message is not t1's.
    session().emit(event("session.error", { errorType: "model", message: "earlier work" }));
    expect(turnStatuses(notifications)).toEqual([]);

    session().emit(
      event("user.message", { content: "", messageId: "message-1", clientTurnId: "t1" }),
    );
    session().emit(event("session.error", { errorType: "model", message: "Rate limited" }));
    expect(turnStatuses(notifications)).toEqual([["t1", "failed"]]);
    expect(notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "error",
          params: { threadId, turnId: "t1", message: "Rate limited" },
        }),
      ]),
    );
  });

  it("interrupts a turn whose prompt the runtime never consumed", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    session().consumeOnSend = false;
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    await client.request("turn/interrupt", { threadId, turnId: "t1" });
    expect(turnStatuses(notifications)).toEqual([["t1", "interrupted"]]);
  });

  it("recognizes closed and disposed JSON-RPC connections", () => {
    for (const message of [
      "Connection is closed.",
      "Pending response rejected since connection got disposed",
      "Connection got disposed.",
      "Connection was disposed",
      "CLI server exited unexpectedly with code 1",
      "Client not connected",
      "Session is disconnected",
    ]) {
      expect(isConnectionClosed(new Error(message)), message).toBe(true);
    }
    expect(isConnectionClosed(rpcError(1, "Connection is closed."))).toBe(true);
    expect(isConnectionClosed(rpcError(2, "Connection is disposed."))).toBe(true);
    expect(isConnectionClosed(rpcError(-32097, "Pending response rejected"))).toBe(true);
    expect(isConnectionClosed(rpcError(-32099, "write EPIPE"))).toBe(true);
    expect(isConnectionClosed(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }))).toBe(
      true,
    );
    expect(isConnectionClosed(Object.assign(new Error("read"), { code: "ECONNRESET" }))).toBe(true);
  });

  it("never treats an upstream network failure the CLI reports as a dead runtime", () => {
    for (const message of [
      "Rate limited",
      "request to https://api.githubcopilot.com failed: read ECONNRESET",
      "write EPIPE",
      "Upstream connection lost",
      "connection terminated by peer",
    ]) {
      expect(isConnectionClosed(new Error(message)), message).toBe(false);
      expect(isConnectionClosed(rpcError(-32603, message)), message).toBe(false);
    }
    // A server error that merely quotes the local wording keeps its own JSON-RPC code.
    expect(isConnectionClosed(rpcError(-32603, "Connection is closed."))).toBe(false);
    expect(isConnectionClosed(Object.assign(new Error("x"), { code: "ENOTFOUND" }))).toBe(false);
  });

  it("keeps running when model/list fails upstream, and exits when the connection is disposed", async () => {
    const { client, sdk } = await createHarness();
    const exits: Error[] = [];
    client.on("exit", (error) => exits.push(error));

    sdk.listModelsError = rpcError(-32603, "fetch failed: read ECONNRESET (connection lost)");
    await expect(client.request("model/list", {})).rejects.toThrow("ECONNRESET");
    expect(exits).toEqual([]);
    expect(client.running).toBe(true);

    sdk.listModelsError = rpcError(2, "Connection is disposed.");
    await expect(client.request("model/list", {})).rejects.toThrow("disposed");
    expect(exits.map((error) => error.message)).toEqual(["Connection is disposed."]);
    expect(client.running).toBe(false);
  });

  it("switches models inside the native session", async () => {
    const { client, session, threadId } = await startedThread();
    await client.request("turn/start", {
      threadId,
      model: "copilot:claude-sonnet-4.6",
      effort: "medium",
      clientUserMessageId: "t1",
      input: [],
    });
    expect(session().models).toEqual([["claude-sonnet-4.6", undefined]]);
  });

  it("runs on automatic selection when the plan lists no models or not the stored one", async () => {
    // Copilot Free: the catalog is empty, chat works with "auto".
    const free = await createHarness();
    free.sdk.models = [];
    await expect(free.client.request("model/list", {})).resolves.toEqual({ data: [] });
    await free.client.request("thread/start", {
      cwd: "/w",
      model: "copilot:gpt-5.4",
      effort: "high",
      dynamicTools: [],
    });
    expect(free.sdk.created[0]).toMatchObject({ model: "auto" });
    expect(free.sdk.created[0]).not.toHaveProperty("reasoningEffort");

    // A paid plan whose catalog no longer offers the stored model.
    const { client, session, threadId } = await startedThread();
    await client.request("turn/start", {
      threadId,
      model: "copilot:gpt-9-preview",
      clientUserMessageId: "t1",
      input: [],
    });
    expect(session().models).toEqual([["auto", undefined]]);
  });

  it("exits as soon as the runtime process dies, without waiting for a ping", async () => {
    const { client, sdk, notifications, session, threadId } = await startedThread();
    const exits: Error[] = [];
    client.once("exit", (error) => exits.push(error));
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    session().emit(event("assistant.message_delta", { messageId: "m", deltaContent: "Half" }));

    sdk.exit();
    expect(exits.map((error) => error.message)).toEqual([
      "The Copilot runtime exited unexpectedly (signal SIGKILL).",
    ]);
    expect(client.running).toBe(false);
    // The turn is left for AgentService to settle from the session history, never resent.
    expect(turnStatuses(notifications)).toEqual([]);
    expect(session().sent).toHaveLength(1);
  });

  it("can watch the SDK's spawned runtime process, which the SDK keeps private", async () => {
    // defaultCopilotClientFactory reads this field to notice a crash at once; an SDK bump that
    // renames it or stores something else there must fail here rather than silently fall back to
    // the slow ping.
    const directory = await mkdtemp(join(tmpdir(), "openbot-copilot-guard-"));
    const runtime = join(directory, "fake-runtime.js");
    // A minimal stdio runtime: answers every JSON-RPC request with the SDK's protocol version.
    await writeFile(
      runtime,
      `let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf("\\r\\n\\r\\n");
    if (end === -1) return;
    const length = Number(/Content-Length: (\\d+)/i.exec(buffer.subarray(0, end).toString())[1]);
    if (buffer.length < end + 4 + length) return;
    const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString());
    buffer = buffer.subarray(end + 4 + length);
    if (message.id === undefined) continue;
    const body = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: ${SDK_PROTOCOL_VERSION} } });
    process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body);
  }
});
`,
    );
    const client = new CopilotClient({
      connection: RuntimeConnection.forStdio({ path: runtime }),
      useLoggedInUser: true,
      workingDirectory: directory,
    });
    try {
      await client.start();
      const child = (client as unknown as { cliProcess?: unknown }).cliProcess as
        | { pid?: unknown; on?: unknown }
        | null
        | undefined;
      expect(typeof child?.pid).toBe("number");
      expect(typeof child?.on).toBe("function");
    } finally {
      await client.forceStop();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("ignores the exit of a runtime it stopped itself", async () => {
    const { client, sdk } = await createHarness();
    const exits: Error[] = [];
    client.on("exit", (error) => exits.push(error));
    await client.stop();
    sdk.exit();
    expect(exits).toEqual([]);
  });

  it("routes Bastion tool calls and returns text, images and failures", async () => {
    const { client, sdk, requests, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    const tools = (sdk.created[0] as SessionConfig).tools ?? [];
    const invocation = { sessionId: threadId, toolCallId: "c", toolName: "x", arguments: {} };

    const browser = tools.find((tool) => tool.name === "openbot_browser__open");
    const pending = browser?.handler?.({ url: "https://example.com" }, invocation);
    await waitFor(() => requests.length === 1);
    expect(requests[0]).toMatchObject({
      method: "item/tool/call",
      params: {
        threadId,
        turnId: "t1",
        namespace: "openbot_browser",
        tool: "open",
        arguments: { url: "https://example.com" },
      },
    });
    client.respond(requests[0].id, {
      success: true,
      contentItems: [
        { type: "inputText", text: "Opened" },
        { type: "inputImage", imageUrl: "data:image/png;base64,AAAA" },
      ],
    });
    await expect(pending).resolves.toEqual({
      textResultForLlm: "Opened",
      binaryResultsForLlm: [{ type: "image", mimeType: "image/png", data: "AAAA" }],
      resultType: "success",
    });

    const send = tools.find((tool) => tool.name === "openbot__send_message");
    const failed = send?.handler?.({ recipientBotIds: ["x"], text: "hi" }, invocation);
    await waitFor(() => requests.length === 2);
    client.respondError(requests[1].id, { code: -32603, message: "Unknown Bastion agent: x" });
    await expect(failed).resolves.toMatchObject({
      resultType: "failure",
      textResultForLlm: "Unknown Bastion agent: x",
    });

    const list = tools.find((tool) => tool.name === "bastion_connections__list_connections");
    const unsuccessful = list?.handler?.({}, invocation);
    await waitFor(() => requests.length === 3);
    client.respond(requests[2].id, {
      success: false,
      contentItems: [{ type: "inputText", text: "No connections" }],
    });
    await expect(unsuccessful).resolves.toMatchObject({
      resultType: "failure",
      textResultForLlm: "No connections",
    });
  });

  it("asks the user through the Bastion prompt", async () => {
    const { client, sdk, requests, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    const ask = (sdk.created[0] as SessionConfig).onUserInputRequest;
    const answer = ask?.(
      { question: "Which branch?", choices: ["main", "dev"], requestId: "ask-1" },
      { sessionId: threadId },
    );
    await waitFor(() => requests.length === 1);
    expect(requests[0]).toMatchObject({
      method: "item/tool/requestUserInput",
      params: {
        threadId,
        turnId: "t1",
        itemId: "ask-1",
        questions: [
          {
            id: "question-0",
            header: "Question",
            question: "Which branch?",
            options: [
              { label: "main", description: "" },
              { label: "dev", description: "" },
            ],
          },
        ],
      },
    });
    client.respond(requests[0].id, { answers: { "question-0": { answers: ["dev"] } } });
    await expect(answer).resolves.toEqual({ answer: "dev", wasFreeform: false });
  });

  it("resumes without continuing pending work and reads history by client turn id", async () => {
    const { client, sdk } = await createHarness();
    sdk.history = [
      event("session.start", {}),
      event("user.message", { content: "First", clientTurnId: "delivery-1" }),
      event("assistant.message", {
        messageId: "m1",
        content: "",
        toolRequests: [{ toolCallId: "x", name: "bash" }],
      }),
      event("assistant.message", { messageId: "c", content: "child", parentToolCallId: "x" }),
      event("assistant.message", { messageId: "m2", content: "Answer one" }),
      event("user.message", { content: "Second", clientTurnId: "delivery-2" }),
      event("abort", { reason: "user_initiated" }),
      event("user.message", { content: "Third", clientTurnId: "delivery-3" }),
      event("assistant.message", {
        messageId: "m3",
        content: "Working",
        toolRequests: [{ toolCallId: "y", name: "bash" }],
      }),
    ];

    await client.request("thread/resume", {
      threadId: "session-1",
      cwd: "/work/agent",
      dynamicTools: DYNAMIC_TOOLS,
    });
    expect(sdk.resumed[0]).toMatchObject({
      id: "session-1",
      config: { continuePendingWork: false, memory: { enabled: false } },
    });

    const read = await client.request<{
      thread: { turns: Array<{ id: string; status: string; items: unknown[] }> };
    }>("thread/read", { threadId: "session-1" });
    expect(read.thread.turns).toEqual([
      {
        id: "delivery-1",
        status: "completed",
        items: [
          {
            id: "delivery-1",
            type: "userMessage",
            clientId: "delivery-1",
            content: [{ type: "text", text: "First" }],
          },
          { id: "delivery-1:assistant", type: "agentMessage", text: "Answer one" },
        ],
      },
      expect.objectContaining({ id: "delivery-2", status: "interrupted" }),
      expect.objectContaining({ id: "delivery-3", status: "interrupted" }),
    ]);
  });

  it("opens a stored session read-only to read it before any resume", async () => {
    const { client, sdk } = await createHarness();
    sdk.history = [
      event("user.message", { content: "Hi", clientTurnId: "d1" }),
      event("assistant.message", { messageId: "m1", content: "Hello" }),
    ];
    const read = await client.request<{ thread: { turns: Array<{ status: string }> } }>(
      "thread/read",
      { threadId: "stored" },
    );
    expect(read.thread.turns).toMatchObject([{ status: "completed" }]);
    expect(sdk.resumed[0]?.config).toMatchObject({
      continuePendingWork: false,
      suppressResumeEvent: true,
    });
    expect(sdk.resumed[0]?.config).not.toHaveProperty("tools");

    await client.request("thread/resume", { threadId: "stored", cwd: "/w", dynamicTools: [] });
    expect(sdk.sessions[0]?.disconnected).toBe(true);
    expect(sdk.resumed).toHaveLength(2);
    expect(sdk.resumed[1]?.config).not.toHaveProperty("suppressResumeEvent");
  });

  it("reports premium usage, unlimited entitlements and unavailable quota", async () => {
    const { client, sdk } = await createHarness();
    await expect(client.request("account/usage/read", {})).resolves.toEqual({
      limits: [
        {
          id: "copilot-premium",
          provider: "copilot",
          state: "reported",
          unit: "requests",
          used: 120,
          entitled: 300,
          primary: { usedPercent: 40, windowDurationMins: null, resetsAt: 1_798_761_600 },
          secondary: null,
        },
      ],
    });

    expect(
      copilotPremiumUsage({
        isUnlimitedEntitlement: true,
        entitlementRequests: 0,
        usedRequests: 12,
        remainingPercentage: 100,
      }),
    ).toMatchObject({ state: "reported", entitled: null, used: 12, primary: null });

    sdk.quotaError = new Error("quota endpoint unavailable");
    await expect(client.request("account/usage/read", {})).resolves.toEqual({
      limits: [
        {
          id: "copilot-premium",
          provider: "copilot",
          state: "unavailable",
          primary: null,
          secondary: null,
        },
      ],
    });
  });

  it("shows the chat quota on a plan without premium requests", async () => {
    const free = {
      isUnlimitedEntitlement: false,
      entitlementRequests: 0,
      usedRequests: 0,
      remainingPercentage: 0,
      resetDate: "2027-01-01T00:00:00Z",
    };
    const chat = {
      isUnlimitedEntitlement: false,
      entitlementRequests: 2_000,
      usedRequests: 8,
      remainingPercentage: 99.6,
      resetDate: "2027-01-01T00:00:00Z",
    };
    const { client, sdk } = await createHarness();
    sdk.quota = { premium_interactions: free, chat };
    await expect(client.request("account/usage/read", {})).resolves.toEqual({
      limits: [
        {
          id: "copilot-chat",
          provider: "copilot",
          state: "reported",
          unit: "requests",
          used: 8,
          entitled: 2_000,
          primary: { usedPercent: 100 - 99.6, windowDurationMins: null, resetsAt: 1_798_761_600 },
          secondary: null,
        },
      ],
    });
    // No chat quota either: a reported entitlement of zero, never "0% left" of something.
    expect(copilotUsage({ premium_interactions: free })).toMatchObject({
      id: "copilot-premium",
      state: "reported",
      entitled: 0,
    });
    // A plan with premium requests keeps showing them.
    expect(
      copilotUsage({
        premium_interactions: { ...free, entitlementRequests: 300, remainingPercentage: 60 },
        chat,
      }),
    ).toMatchObject({ id: "copilot-premium", entitled: 300 });
    // Unlimited premium requests are not "zero".
    expect(
      copilotUsage({
        premium_interactions: { ...free, isUnlimitedEntitlement: true, entitlementRequests: -1 },
        chat,
      }),
    ).toMatchObject({ id: "copilot-premium", entitled: null });
    expect(copilotUsage({})).toMatchObject({ id: "copilot-premium", state: "unavailable" });
  });

  it("exits when the runtime connection closes", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    const exits: Error[] = [];
    client.once("exit", (error) => exits.push(error));
    session().sendError = new Error("Connection is closed.");

    await expect(
      client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] }),
    ).rejects.toThrow("Connection is closed.");
    expect(exits.map((error) => error.message)).toEqual(["Connection is closed."]);
    expect(client.running).toBe(false);
    expect(turnStatuses(notifications)).toEqual([["t1", "failed"]]);
  });

  it("reports a CLI that speaks an older SDK protocol as outdated", async () => {
    const sdk = new FakeSdk();
    sdk.startError = new Error(
      "SDK protocol version mismatch: SDK supports versions 3-4, but server reports version 2. Please update your SDK or server to ensure compatibility.",
    );
    const client = new CopilotAgentClient(CLI, () => sdk, { healthCheckIntervalMs: 0 });
    clients.push(client);
    client.start();
    await expect(client.request("initialize", {})).rejects.toMatchObject({
      name: "CodexCliError",
      code: "outdated",
      message: expect.stringContaining(
        `Update it with \`${providerUpdateCommand("copilot", process.platform)}\``,
      ),
    });
  });

  it("reports a CLI that speaks a newer SDK protocol as needing a Bastion update", async () => {
    const sdk = new FakeSdk();
    sdk.startError = new Error(
      "SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4. Please update your SDK or server to ensure compatibility.",
    );
    const client = new CopilotAgentClient({ ...CLI, version: "1.2.0" }, () => sdk, {
      healthCheckIntervalMs: 0,
    });
    clients.push(client);
    client.start();
    const error = await client.request("initialize", {}).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      name: "CodexCliError",
      code: "outdated",
      message: expect.stringContaining("Copilot CLI 1.2.0 is newer than this Bastion version"),
    });
    expect((error as Error).message).not.toContain("Update it with");
  });

  it("exits when the health check cannot reach the runtime", async () => {
    const sdk = new FakeSdk();
    const client = new CopilotAgentClient(CLI, () => sdk, { healthCheckIntervalMs: 5 });
    clients.push(client);
    client.start();
    await client.request("initialize", {});
    const exited = new Promise<Error>((resolve) => client.once("exit", resolve));
    sdk.pingError = new Error("CLI server exited unexpectedly with code 1");
    await expect(exited).resolves.toMatchObject({
      message: "CLI server exited unexpectedly with code 1",
    });
  });
});

const DYNAMIC_TOOLS = [
  {
    type: "namespace",
    name: "openbot_browser",
    tools: [
      {
        type: "function",
        name: "open",
        description: "Open a URL.",
        inputSchema: { type: "object", properties: { url: { type: "string" } } },
      },
    ],
  },
  {
    type: "namespace",
    name: "openbot",
    tools: [{ type: "function", name: "send_message", inputSchema: { type: "object" } }],
  },
  {
    type: "namespace",
    name: "bastion_connections",
    tools: [{ type: "function", name: "list_connections", inputSchema: { type: "object" } }],
  },
];

function rpcError(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

describe("CopilotAgentClient native tools", () => {
  it("reports one of Copilot's own tool calls and its result as two linked items", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    session().emit(toolStart("call_1", "bash", { command: "ls -la", description: "List files" }));
    session().emit(toolComplete("call_1", { content: "file-a\nfile-b" }));
    // Its end told twice is reported once.
    session().emit(toolComplete("call_1", { content: "file-a\nfile-b" }));
    session().emit(event("assistant.message", { messageId: "m1", content: "Two files." }));
    session().emit(event("session.idle", {}));

    // In the order they happened: the call, its result, then the answer.
    expect(completedItems(notifications)).toEqual([
      {
        threadId,
        turnId: "t1",
        item: {
          type: "toolCall",
          id: "call_1",
          name: "bash",
          input: { command: "ls -la", description: "List files" },
        },
      },
      {
        threadId,
        turnId: "t1",
        item: {
          type: "toolResult",
          id: "call_1:result",
          callId: "call_1",
          name: "bash",
          output: "file-a\nfile-b",
          isError: false,
        },
      },
      {
        threadId,
        turnId: "t1",
        item: { id: "t1:assistant", type: "agentMessage", text: "Two files." },
      },
    ]);
    expect(turnStatuses(notifications)).toEqual([["t1", "completed"]]);
  });

  it("links each result to its call when tools run at the same time", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    session().emit(toolStart("call_1", "view", { path: "/work/agent/a.md" }));
    session().emit(toolStart("call_2", "grep", { pattern: "TODO" }));
    session().emit(toolComplete("call_2", { content: "a.md:3: TODO" }));
    session().emit(toolComplete("call_1", { content: "# A" }));
    expect(toolItems(notifications)).toEqual([
      { type: "toolCall", id: "call_1", name: "view", input: { path: "/work/agent/a.md" } },
      { type: "toolCall", id: "call_2", name: "grep", input: { pattern: "TODO" } },
      {
        type: "toolResult",
        id: "call_2:result",
        callId: "call_2",
        name: "grep",
        output: "a.md:3: TODO",
        isError: false,
      },
      {
        type: "toolResult",
        id: "call_1:result",
        callId: "call_1",
        name: "view",
        output: "# A",
        isError: false,
      },
    ]);
  });

  it("reports a failing tool as an error result with its error text", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    session().emit(toolStart("call_1", "view", { path: "/work/agent/missing.md" }));
    session().emit(toolComplete("call_1", { error: "Path does not exist: missing.md" }));
    expect(toolItems(notifications)).toEqual([
      { type: "toolCall", id: "call_1", name: "view", input: { path: "/work/agent/missing.md" } },
      {
        type: "toolResult",
        id: "call_1:result",
        callId: "call_1",
        name: "view",
        output: "Path does not exist: missing.md",
        isError: true,
      },
    ]);
  });

  it("passes a 300,000-character output through in full", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    const output = `${"a line of the log with words\n".repeat(11_000)}last line`;
    expect(output.length).toBeGreaterThan(300_000);
    session().emit(toolStart("call_1", "bash", { command: "cat build.log" }));
    session().emit(toolComplete("call_1", { content: output }));
    const result = toolItems(notifications)[1] as { output: string; isError: boolean };
    expect(result.output).toBe(output);
    expect(result.isError).toBe(false);
  });

  it("keeps an image a tool returns as a placeholder, never as its data", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ".repeat(60);
    session().emit(toolStart("call_1", "screenshot", {}));
    session().emit(
      toolComplete(
        "call_1",
        { content: "Screenshot taken." },
        {
          result: {
            content: "Screenshot taken.",
            binaryResultsForLlm: [{ type: "image", mimeType: "image/png", data }],
          },
        },
      ),
    );
    expect(toolItems(notifications)[1]).toMatchObject({
      output: "Screenshot taken.\n[image image/png]",
      isError: false,
    });
    expect(JSON.stringify(notifications)).not.toContain(data.slice(0, 40));
  });

  it("does not report Bastion's own tools or questions to the person", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    // They are recorded where Bastion answers them (item/tool/call and the prompt).
    session().emit(toolStart("call_1", "openbot__send_message", { text: "hi" }));
    session().emit(toolComplete("call_1", { content: "Sent." }));
    session().emit(toolStart("call_2", "bastion_connections__list_connections", {}));
    session().emit(toolComplete("call_2", { error: "No connections" }));
    session().emit(toolStart("call_3", "ask_user", { question: "Which branch?" }));
    session().emit(toolComplete("call_3", { content: "dev" }));
    // A tool of its own between them is still reported.
    session().emit(toolStart("call_4", "bash", { command: "git status" }));
    session().emit(toolComplete("call_4", { content: "clean" }));
    session().emit(event("session.idle", {}));
    expect(toolItems(notifications).map((item) => item.id)).toEqual(["call_4", "call_4:result"]);
  });

  it("records the whole text of a tool when the one for the model was cut short", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    const whole = `${"a line of the document\n".repeat(4_000)}protocol 2026/001.234-5`;
    const content = `${whole.slice(0, 2_000)}\n[truncated]`;
    session().emit(toolStart("call_1", "view", { path: "/work/agent/notice.md" }));
    session().emit(
      toolComplete("call_1", { content }, { result: { content, detailedContent: whole } }),
    );
    expect(toolItems(notifications)[1]?.output).toBe(whole);
  });

  it("reports a start told twice once, and never ends a call with a sub-agent's end", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    session().emit(toolStart("call_1", "bash", { command: "ls" }));
    session().emit(toolStart("call_1", "bash", { command: "ls" }));
    session().emit(toolComplete("call_1", { content: "child" }, { parentToolCallId: "task-1" }));
    session().emit(toolComplete("call_1", { content: "file-a" }));
    // The id used again after its call ended is another call.
    session().emit(toolStart("call_1", "bash", { command: "pwd" }));
    session().emit(toolComplete("call_1", { content: "/work/agent" }));
    expect(toolItems(notifications).map((item) => item.output ?? item.input)).toEqual([
      { command: "ls" },
      "file-a",
      { command: "pwd" },
      "/work/agent",
    ]);
  });

  it("reports nothing for a research child or a workflow step, one-turn session or not", async () => {
    for (const profile of [
      { toolProfile: "research-child" },
      { toolProfile: "workflow-step" },
      { toolProfile: "research-child", ephemeral: true },
      { toolProfile: "workflow-step", ephemeral: true },
      { ephemeral: true },
    ]) {
      const { client, sdk, notifications } = await createHarness();
      await client.request("model/list", {});
      const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {
        cwd: "/work/agent",
        model: "copilot:gpt-5.4",
        developerInstructions: "",
        ...profile,
        dynamicTools: DYNAMIC_TOOLS,
      });
      await client.request("turn/start", {
        threadId: thread.id,
        clientUserMessageId: "t1",
        input: [],
      });
      const session = sdk.sessions[0] as FakeSession;
      session.emit(toolStart("call_1", "bash", { command: "ls" }));
      session.emit(toolComplete("call_1", { content: "file-a" }));
      session.emit(event("assistant.message", { messageId: "m1", content: "Done." }));
      session.emit(event("session.idle", {}));
      expect(completedItems(notifications)).toEqual([
        {
          threadId: thread.id,
          turnId: "t1",
          item: { id: "t1:assistant", type: "agentMessage", text: "Done." },
        },
      ]);
    }
  });

  it("leaves the call without a result when the turn is interrupted", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    session().emit(toolStart("call_1", "bash", { command: "sleep 600" }));
    await client.request("turn/interrupt", { threadId, turnId: "t1" });
    session().emit(event("abort", { reason: "user_initiated" }));
    session().emit(event("session.idle", { aborted: true }));
    expect(turnStatuses(notifications)).toEqual([["t1", "interrupted"]]);
    expect(completedItems(notifications).map((params) => params.item)).toEqual([
      { type: "toolCall", id: "call_1", name: "bash", input: { command: "sleep 600" } },
      { id: "t1:assistant", type: "agentMessage", text: "" },
    ]);

    // Its end arrives late, after the turn or during the next one: it belongs to neither.
    session().emit(toolComplete("call_1", { error: "The operation was aborted." }));
    await client.request("turn/start", { threadId, clientUserMessageId: "t2", input: [] });
    session().emit(toolComplete("call_1", { error: "The operation was aborted." }));
    session().emit(event("session.idle", {}));
    expect(toolItems(notifications)).toHaveLength(1);
  });

  it("leaves out what a sub-agent or a program calls, and anything outside a running turn", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    // No turn yet.
    session().emit(toolStart("call_0", "bash", { command: "ls" }));
    session().emit(toolComplete("call_0", { content: "file-a" }));

    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    // A sub-agent's own calls, by its agent id or (older events) by the call that started it.
    session().emit(
      event("tool.execution_start", { toolCallId: "c1", toolName: "bash" }, "agent-1"),
    );
    session().emit(
      event("tool.execution_complete", { toolCallId: "c1", success: true }, "agent-1"),
    );
    session().emit(toolStart("c2", "bash", { command: "ls" }, { parentToolCallId: "task-1" }));
    session().emit(toolComplete("c2", { content: "file-a" }, { parentToolCallId: "task-1" }));
    // What a program calls is the program's input, not the model's.
    session().emit(toolStart("c3", "view", { path: "a" }, { programToolCallId: "program-1" }));
    session().emit(toolComplete("c3", { content: "# A" }, { programToolCallId: "program-1" }));
    // A result without a call, and events that are not what the SDK documents.
    session().emit(toolComplete("c4", { content: "orphan" }));
    session().emit(event("tool.execution_start", {}));
    session().emit(event("tool.execution_complete", {}));
    session().emit(event("session.idle", {}));
    expect(toolItems(notifications)).toEqual([]);
    expect(turnStatuses(notifications)).toEqual([["t1", "completed"]]);
  });

  it("waits for the turn's prompt to run before taking a tool call as the turn's", async () => {
    const { client, notifications, session, threadId } = await startedThread();
    session().consumeOnSend = false;
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    // Still an earlier turn's tool.
    session().emit(toolStart("call_old", "bash", { command: "ls" }));
    session().emit(event("user.message", { content: "", messageId: "message-1" }));
    session().emit(toolStart("call_1", "bash", { command: "pwd" }));
    session().emit(toolComplete("call_old", { content: "file-a" }));
    session().emit(toolComplete("call_1", { content: "/work/agent" }));
    expect(toolItems(notifications).map((item) => item.id)).toEqual(["call_1", "call_1:result"]);
  });

  it("reports them in a resumed session too", async () => {
    const { client, sdk, notifications } = await createHarness();
    await client.request("thread/resume", {
      threadId: "session-1",
      cwd: "/work/agent",
      dynamicTools: DYNAMIC_TOOLS,
    });
    await client.request("turn/start", {
      threadId: "session-1",
      clientUserMessageId: "t1",
      input: [],
    });
    const session = sdk.sessions[0] as FakeSession;
    session.emit(toolStart("call_1", "bash", { command: "ls" }));
    session.emit(toolComplete("call_1", { content: "file-a" }));
    session.emit(toolStart("call_2", "openbot__send_message", { text: "hi" }));
    session.emit(toolComplete("call_2", { content: "Sent." }));
    expect(toolItems(notifications).map((item) => item.id)).toEqual(["call_1", "call_1:result"]);
  });
});

describe("CopilotAgentClient generateOnce", () => {
  it("answers once in a tool-less session and deletes it", async () => {
    const { client, sdk, notifications } = await createHarness();
    const answer = client.generateOnce({
      model: "copilot:auto",
      effort: "medium",
      system: "BASTION_AGENT_SETUP_DRAFT\nDraft.",
      prompt: "Task: ask questions.",
      cwd: "/tmp/shared",
    });
    await waitFor(() => sdk.sessions.length === 1);
    const config = sdk.created[0] as SessionConfig;
    expect(config).toMatchObject({
      workingDirectory: "/tmp/shared",
      systemMessage: { mode: "append", content: "BASTION_AGENT_SETUP_DRAFT\nDraft." },
      tools: [],
      availableTools: [],
      mcpServers: {},
      includedBuiltinAgents: [],
      customAgents: [],
      memory: { enabled: false },
      model: "auto",
    });
    expect(
      await config.onPermissionRequest?.({ kind: "shell" } as never, { sessionId: "s" }),
    ).toMatchObject({ kind: "reject" });
    const session = sdk.sessions[0] as FakeSession;
    await waitFor(() => session.sent.length === 1);
    expect(session.sent[0]?.prompt).toBe("Task: ask questions.");
    session.emit(event("assistant.message", { messageId: "m1", content: '{"questions":[]}' }));
    session.emit(event("session.idle", {}));
    await expect(answer).resolves.toBe('{"questions":[]}');
    expect(session.disconnected).toBe(true);
    expect(sdk.deleted).toEqual([config.sessionId]);
    // Nothing of the draft reaches a conversation.
    expect(notifications).toEqual([]);
  });

  it("rejects a session error and stops on abort", async () => {
    const { client, sdk } = await createHarness();
    const failed = client.generateOnce({
      model: "copilot:auto",
      system: "s",
      prompt: "p",
      cwd: "/",
    });
    await waitFor(() => sdk.sessions[0]?.sent.length === 1);
    sdk.sessions[0]?.emit(event("session.error", { message: "Rate limited", errorType: "quota" }));
    await expect(failed).rejects.toThrow("Rate limited");

    const controller = new AbortController();
    const aborted = client.generateOnce({
      model: "copilot:auto",
      system: "s",
      prompt: "p",
      cwd: "/",
      signal: controller.signal,
    });
    await waitFor(() => sdk.sessions[1]?.sent.length === 1);
    controller.abort();
    await expect(aborted).rejects.toThrow("stopped");
    expect(sdk.sessions[1]?.aborted).toBe(1);
    expect(sdk.deleted).toHaveLength(2);
  });

  it("sends nothing when it is aborted while its session opens", async () => {
    const { client, sdk } = await createHarness();
    const controller = new AbortController();
    const createSession = sdk.createSession.bind(sdk);
    sdk.createSession = async (config) => {
      const session = await createSession(config);
      controller.abort();
      return session;
    };
    const used: unknown[] = [];
    await expect(
      client.generateOnce({
        model: "copilot:auto",
        system: "s",
        prompt: "p",
        cwd: "/",
        signal: controller.signal,
        onUsage: (usage) => used.push(usage),
      }),
    ).rejects.toThrow("Copilot generation was stopped.");
    const session = sdk.sessions[0] as FakeSession;
    expect(session.sent).toEqual([]);
    expect(session.disconnected).toBe(true);
    expect(sdk.deleted).toHaveLength(1);
    expect(used).toEqual([]);
  });

  it("rejects an already aborted request without an unhandled rejection", async () => {
    const { client, sdk } = await createHarness();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    // A slow session creation leaves the early rejection waiting across a macrotask.
    const createSession = sdk.createSession.bind(sdk);
    sdk.createSession = async (config) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return createSession(config);
    };
    try {
      const controller = new AbortController();
      controller.abort();
      const aborted = client.generateOnce({
        model: "copilot:auto",
        system: "s",
        prompt: "p",
        cwd: "/",
        signal: controller.signal,
      });
      const outcome = expect(aborted).rejects.toThrow("stopped");
      await outcome;
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("CopilotAgentClient one-shot use", () => {
  async function generate(end: (session: FakeSession, stop: () => void) => void) {
    const { client, sdk } = await createHarness();
    const used: unknown[] = [];
    const controller = new AbortController();
    const answer = client.generateOnce({
      model: "copilot:auto",
      system: "s",
      prompt: "p",
      cwd: "/",
      signal: controller.signal,
      onUsage: (usage) => used.push(usage),
    });
    await waitFor(() => sdk.sessions[0]?.sent.length === 1);
    end(sdk.sessions[0] as FakeSession, () => controller.abort());
    return { used, outcome: await answer.catch((error: Error) => error) };
  }

  it("tells the sum of the model calls once", async () => {
    const { used, outcome } = await generate((session) => {
      session.emit(modelCall(1_000, 7));
      session.emit(event("assistant.message", { messageId: "m1", content: "ok" }));
      session.emit(modelCall(500, 3));
      // A call that says nothing usable changes nothing.
      session.emit(modelCall("many", Number.NaN));
      session.emit(event("session.idle", {}));
    });
    expect(outcome).toBe("ok");
    expect(used).toEqual([{ inputTokens: 1_500, outputTokens: 10 }]);
  });

  it("tells the use of a generation that failed or was stopped after a model call", async () => {
    const failed = await generate((session) => {
      session.emit(modelCall(1_000, 7));
      session.emit(event("session.error", { message: "Rate limited", errorType: "quota" }));
    });
    expect(failed.outcome).toMatchObject({ message: "Rate limited" });
    expect(failed.used).toEqual([{ inputTokens: 1_000, outputTokens: 7 }]);
    const stopped = await generate((session, stop) => {
      session.emit(modelCall(1_000, 7));
      stop();
    });
    expect(stopped.outcome).toBeInstanceOf(Error);
    expect(stopped.used).toEqual([{ inputTokens: 1_000, outputTokens: 7 }]);
  });

  it("tells nothing when Copilot told nothing", async () => {
    const { used, outcome } = await generate((session) =>
      session.emit(event("session.error", { message: "400 bad", errorType: "query" })),
    );
    expect(outcome).toMatchObject({ message: "400 bad" });
    expect(used).toEqual([]);
  });
});

describe("CopilotAgentClient compaction", () => {
  const compactions = (notifications: AppServerNotification[]) =>
    completedItems(notifications).filter(({ item }) => item.type === "contextCompaction");
  const send = (client: CopilotAgentClient, threadId: string, id: string) =>
    client.request("turn/start", {
      threadId,
      clientUserMessageId: id,
      input: [{ type: "text", text: "Go" }],
    });

  it("reports a successful compaction in its turn, with its numbers and nothing of its summary", async () => {
    const { client, notifications, threadId, session } = await startedThread();
    await send(client, threadId, "turn-1");
    const done = compaction();
    session().emit(done);
    expect(compactions(notifications)).toEqual([
      {
        threadId,
        turnId: "turn-1",
        item: {
          type: "contextCompaction",
          id: done.id,
          usedTokens: 124_454,
          postTokens: 14_011,
          trigger: "auto",
        },
      },
    ]);
    expect(notifications.map(({ method }) => method)).not.toContain("thread/tokenUsage/updated");
  });

  it("reports one that ends in the background after the turn", async () => {
    const { client, notifications, threadId, session } = await startedThread();
    await send(client, threadId, "turn-1");
    session().emit(event("session.idle", {}));
    expect(turnStatuses(notifications)).toEqual([["turn-1", "completed"]]);
    const done = compaction({ trigger: "manual" });
    session().emit(done);
    expect(compactions(notifications)).toEqual([
      {
        threadId,
        turnId: `between:${done.id}`,
        item: expect.objectContaining({ id: done.id, trigger: "manual" }),
      },
    ]);
  });

  it("reports none that failed, none of a sub-agent and none after the client stopped", async () => {
    const { client, notifications, threadId, session } = await startedThread();
    await send(client, threadId, "turn-1");
    session().emit(compaction({ success: false }));
    session().emit(compaction({ success: "true" }));
    session().emit(compaction({}, "sub-agent-1"));
    session().emit({ ...compaction(), data: undefined } as never);
    session().emit(event("session.compaction_start", { trigger: "threshold" }));
    const open = session();
    await client.stop();
    open.emit(compaction());
    expect(compactions(notifications)).toEqual([]);
  });

  it("leaves out numbers that are not numbers and a trigger it does not know", async () => {
    const { notifications, session } = await startedThread();
    const done = compaction({
      preCompactionTokens: "many",
      postCompactionTokens: Number.POSITIVE_INFINITY,
      trigger: "a later reason",
    });
    session().emit(done);
    expect(compactions(notifications).map(({ item }) => item)).toEqual([
      { type: "contextCompaction", id: done.id },
    ]);
  });

  it("reports older messages it dropped without a summary like a compaction", async () => {
    const { client, notifications, threadId, session } = await startedThread();
    await send(client, threadId, "turn-1");
    session().emit(compaction({ success: false, compactionAttemptId: "attempt-1" }));
    const during = truncation();
    session().emit(during);
    session().emit(event("session.idle", {}));
    const after = truncation({
      preTruncationTokensInMessages: "many",
      postTruncationTokensInMessages: undefined,
    });
    session().emit(after);
    expect(compactions(notifications)).toEqual([
      {
        threadId,
        turnId: "turn-1",
        item: {
          type: "contextCompaction",
          id: during.id,
          usedTokens: 164_303,
          postTokens: 87_881,
          trigger: "auto",
        },
      },
      {
        threadId,
        turnId: `between:${after.id}`,
        item: { type: "contextCompaction", id: after.id, trigger: "auto" },
      },
    ]);
  });

  it("reports a compaction and the truncation that belongs to it once", async () => {
    const { client, notifications, threadId, session } = await startedThread();
    await send(client, threadId, "turn-1");
    const done = compaction({ compactionAttemptId: "attempt-1" });
    session().emit(done);
    session().emit(truncation({ compactionAttemptId: "attempt-1" }));
    // Also when the truncation is told first.
    session().emit(truncation({ compactionAttemptId: "attempt-2" }));
    expect(compactions(notifications).map(({ item }) => item.id)).toEqual([done.id]);

    // An attempt that failed gives no item of its own.
    session().emit(compaction({ success: false, compactionAttemptId: "attempt-3" }));
    const cut = truncation({ compactionAttemptId: "attempt-3" });
    session().emit(cut);
    expect(compactions(notifications).map(({ item }) => item.id)).toEqual([done.id, cut.id]);
  });

  it("reports no truncation that removed nothing, of a sub-agent or after the client stopped", async () => {
    const { client, notifications, threadId, session } = await startedThread();
    await send(client, threadId, "turn-1");
    for (const removed of [0, -1, "7", undefined, Number.NaN]) {
      session().emit(truncation({ messagesRemovedDuringTruncation: removed }));
    }
    session().emit({ ...truncation(), data: undefined } as never);
    session().emit(truncation({}, "sub-agent-1"));
    const open = session();
    await client.stop();
    open.emit(truncation());
    expect(compactions(notifications)).toEqual([]);
  });

  it("reports none for a child, a step, a one-off session or a session opened to be read", async () => {
    const { client, sdk, notifications } = await createHarness();
    for (const params of [
      { toolProfile: "research-child" },
      { toolProfile: "workflow-step" },
      { ephemeral: true },
    ]) {
      await client.request("thread/start", { cwd: "/work", dynamicTools: [], ...params });
    }
    await client.request("thread/read", { threadId: "an-old-thread", includeTurns: true });
    expect(sdk.sessions).toHaveLength(4);
    for (const session of sdk.sessions) {
      session.emit(compaction());
      session.emit(truncation());
    }
    const answer = client.generateOnce({
      model: "copilot:auto",
      system: "s",
      prompt: "p",
      cwd: "/",
    });
    await waitFor(() => sdk.sessions[4]?.sent.length === 1);
    sdk.sessions[4]?.emit(compaction());
    sdk.sessions[4]?.emit(truncation());
    sdk.sessions[4]?.emit(event("session.idle", {}));
    await answer;
    expect(compactions(notifications)).toEqual([]);
  });
});

/** An event as a stored session has it, with its time. */
function storedAt(at: number, stored: SessionEvent): SessionEvent {
  return { ...stored, timestamp: new Date(at).toISOString() };
}

const T0 = Date.UTC(2026, 10, 3, 12, 0, 0);

describe("CopilotAgentClient stored tools", () => {
  it("reads the calls and results of a stored session with their turn and time", async () => {
    const { client, sdk } = await createHarness();
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ".repeat(60);
    sdk.history = [
      event("session.start", {}),
      storedAt(T0, event("user.message", { content: "First", clientTurnId: "d1" })),
      storedAt(T0 + 1, toolStart("c1", "bash", { command: "git status" })),
      storedAt(T0 + 2, toolStart("c2", "bastion_connections__list_connections", {})),
      storedAt(
        T0 + 3,
        toolComplete(
          "c2",
          { content: "" },
          {
            result: {
              content: "None.",
              binaryResultsForLlm: [{ type: "image", mimeType: "image/png", data }],
            },
          },
        ),
      ),
      storedAt(T0 + 4, toolComplete("c1", { error: "not a repository" })),
      storedAt(T0 + 5, event("user.message", { content: "Second", clientTurnId: "d2" })),
      event("assistant.message", { messageId: "m", content: "Nothing to do." }),
      storedAt(T0 + 6, event("user.message", { content: "Third", clientTurnId: "d3" })),
      { ...toolStart("c3", "ask_user", { question: "Which?" }), timestamp: "not a time" },
    ] as SessionEvent[];

    const own = { namespace: "bastion_connections", tool: "list_connections" };
    const name = "bastion_connections__list_connections";
    const reading = await client.readStoredTools("old", { current: false });
    expect(reading).toEqual({
      state: "read",
      turns: [
        {
          turnId: "d1",
          at: T0,
          running: false,
          tools: [
            {
              at: T0 + 1,
              item: { type: "toolCall", id: "c1", name: "bash", input: { command: "git status" } },
            },
            { at: T0 + 2, own, item: { type: "toolCall", id: "c2", name, input: {} } },
            {
              at: T0 + 3,
              own,
              item: {
                type: "toolResult",
                id: "c2:result",
                callId: "c2",
                name,
                output: "None.\n[image image/png]",
                isError: false,
              },
            },
            {
              at: T0 + 4,
              item: {
                type: "toolResult",
                id: "c1:result",
                callId: "c1",
                name: "bash",
                output: "not a repository",
                isError: true,
              },
            },
          ],
        },
        { turnId: "d2", at: T0 + 5, running: false, tools: [] },
        {
          turnId: "d3",
          at: T0 + 6,
          running: false,
          // Interrupted: only the call.
          tools: [
            {
              at: null,
              own: { namespace: null, tool: "ask_user" },
              item: {
                type: "toolCall",
                id: "c3",
                name: "ask_user",
                input: { question: "Which?" },
              },
            },
          ],
        },
      ],
    });
  });

  it("gives Copilot's own tools the turn and the items live capture gave them", async () => {
    const { client, sdk, notifications, session, threadId } = await startedThread();
    await client.request("turn/start", { threadId, clientUserMessageId: "t1", input: [] });
    const events = [
      toolStart("late", "bash", { command: "sleep 9" }),
      toolStart("late", "bash", { command: "sleep 9" }),
      // A skill or a sub-agent that speaks does not end the turn.
      event("user.message", { content: "How to", source: "skill-pdf" }),
      event("user.message", { content: "Go on", isAutopilotContinuation: true }),
      toolStart("task", "task", { prompt: "look" }),
      toolStart("child", "bash", {}, { parentToolCallId: "task" }),
      toolComplete("task", { content: "a child's end" }, { parentToolCallId: "task" }),
      event("tool.execution_start", { toolCallId: "agent", toolName: "bash" }, "sub-1"),
      event("tool.execution_complete", { toolCallId: "late", success: true }, "sub-1"),
      toolStart("program", "bash", {}, { programToolCallId: "late" }),
      toolComplete("program", { content: "for the program" }),
      toolComplete("child", { content: "for the task" }, { parentToolCallId: "task" }),
      toolComplete("task", { content: "Looked." }),
      toolComplete("task", { content: "Told twice." }),
      toolComplete("never-started", { content: "whose?" }),
    ];
    for (const one of events) session().emit(one);
    session().emit(event("session.idle", {}));
    await client.request("turn/start", { threadId, clientUserMessageId: "t2", input: [] });
    // The end of a call of the turn before.
    session().emit(toolComplete("late", { content: "too late" }));
    session().emit(event("session.idle", {}));

    sdk.history = [
      event("user.message", { content: "", clientTurnId: "t1" }),
      ...events,
      event("user.message", { content: "", clientTurnId: "t2" }),
      toolComplete("late", { content: "too late" }),
    ];
    const live = completedItems(notifications)
      .filter(({ item }) => item.type === "toolCall" || item.type === "toolResult")
      .map(({ turnId, item }) => ({ turnId, item }));
    expect(live.map(({ item }) => item.id)).toEqual(["late", "task", "task:result"]);
    const turns = await storedTurns(client, threadId, true);
    expect(
      turns.flatMap(({ turnId, tools }) => tools.map(({ item }) => ({ turnId, item }))),
    ).toEqual(live);
  });

  it("opens a turn for a message sent outside Bastion, as the conversation does", async () => {
    const { client, sdk } = await createHarness();
    sdk.history = [
      toolStart("c0", "bash", {}),
      event("user.message", { content: "First", clientTurnId: "d1" }),
      event("user.message", { content: "In a terminal", source: "user" }),
      toolStart("c1", "bash", {}),
      event("user.message", { content: "Older runtime" }),
      toolStart("c2", "bash", {}),
    ];
    const turns = await storedTurns(client, "old");
    const { thread } = await client.request<{ thread: { turns: Array<{ id: string }> } }>(
      "thread/read",
      { threadId: "old" },
    );
    expect(turns.map(({ turnId }) => turnId)).toEqual(thread.turns.map(({ id }) => id));
    expect(turns.map(({ tools }) => tools.map(({ item }) => item.id))).toEqual([
      [],
      ["c1"],
      ["c2"],
    ]);
  });

  it("gives what the record needs: Bastion's names, no lookups, no answer it cannot judge", async () => {
    const { client, sdk } = await createHarness();
    sdk.history = [
      storedAt(T0, event("user.message", { content: "First", clientTurnId: "d1" })),
      storedAt(T0 + 1, toolStart("c1", "openbot_browser__open", { url: "https://a.example" })),
      storedAt(T0 + 2, toolComplete("c1", { content: "Opened." })),
      storedAt(T0 + 3, toolStart("c2", "bastion_memory__search", { query: "x" })),
      storedAt(T0 + 4, toolComplete("c2", { content: "found" })),
      storedAt(T0 + 5, toolStart("c3", "ask_user", { question: "Which?", choices: ["a", "b"] })),
      storedAt(T0 + 6, toolComplete("c3", { content: "User selected: a" })),
      storedAt(T0 + 7, toolStart("c4", "ask_user", { message: "Key?", requestedSchema: {} })),
      storedAt(T0 + 8, toolComplete("c4", { content: "hunter2" })),
      storedAt(T0 + 9, toolStart("c5", "bash", { command: "date" })),
      storedAt(T0 + 10, toolComplete("c5", { content: "Tuesday" })),
    ];
    const events = recoveredEvents(await storedTurns(client, "old"), {
      provider: client.provider,
      recorded: [],
      now: T0 + 1_000,
      firstLiveAt: null,
    });
    expect(events.map(({ key, at, tool, text }) => [key, at - T0, tool, text])).toEqual([
      ["tc:d1:c1", 1, "openbot_browser.open", '{"url":"https://a.example"}'],
      ["tr:d1:c1", 2, "openbot_browser.open", "Opened."],
      ["tc:d1:c3", 5, "ask_user", expect.stringContaining('"question":"Which?"')],
      ["tr:d1:c3", 6, "ask_user", "User selected: a"],
      ["tc:d1:c4", 7, "ask_user", expect.stringContaining("Key?")],
      ["tr:d1:c4", 8, "ask_user", "[secret]"],
      ["tc:d1:c5", 9, "bash", '{"command":"date"}'],
      ["tr:d1:c5", 10, "bash", "Tuesday"],
    ]);
  });

  it("opens an earlier session only to read it, sends nothing and closes it", async () => {
    const { client, sdk, notifications, requests } = await createHarness();
    sdk.history = [
      event("user.message", { content: "First", clientTurnId: "d1" }),
      toolStart("c1", "bash", {}),
      toolComplete("c1", { content: "out" }),
      event("assistant.message", { messageId: "m1", content: "Done" }),
    ];
    const screen = await client.request("thread/read", { threadId: "other" });
    const turns = await storedTurns(client, "old");
    expect(turns[0]?.tools).toHaveLength(2);
    expect(sdk.resumed).toHaveLength(2);
    expect(sdk.resumed[1]).toMatchObject({
      id: "old",
      config: { continuePendingWork: false, suppressResumeEvent: true, memory: { enabled: false } },
    });
    expect(sdk.resumed[1]?.config).not.toHaveProperty("tools");
    await vi.waitFor(() => expect(sdk.sessions[1]?.disconnected).toBe(true));
    // What is on screen is as before, and its session stays open.
    expect(await client.request("thread/read", { threadId: "other" })).toEqual(screen);
    expect(sdk.sessions[0]?.disconnected).toBe(false);
    expect(sdk.sessions.flatMap(({ sent }) => sent)).toEqual([]);
    expect(sdk.created).toEqual([]);
    expect(sdk.deleted).toEqual([]);
    expect([...notifications, ...requests]).toEqual([]);
  });

  it("never opens the agent's current session, nor waits for its opening", async () => {
    const { client, sdk } = await createHarness();
    const later = { state: "later" };
    await expect(client.readStoredTools("now", { current: true })).resolves.toEqual(later);
    expect(sdk.resumed).toEqual([]);

    const opening = deferred<void>();
    const resume = sdk.resumeSession.bind(sdk);
    sdk.resumeSession = async (id, config) => {
      await opening.promise;
      return resume(id, config);
    };
    const resumed = client.request("thread/resume", { threadId: "now", cwd: "/w" });
    await expect(client.readStoredTools("now", { current: true })).resolves.toEqual(later);
    opening.resolve();
    await resumed;

    await expect(client.readStoredTools("now", { current: true })).resolves.toMatchObject({
      state: "read",
    });
    expect(sdk.resumed).toHaveLength(1);
    // The session was not opened by the read: it stays open.
    await client.request("turn/start", { threadId: "now", clientUserMessageId: "t1", input: [] });
    expect(sdk.sessions[0]?.disconnected).toBe(false);
    sdk.history = [
      event("user.message", { content: "", clientTurnId: "t0" }),
      event("user.message", { content: "", clientTurnId: "t1" }),
      toolStart("c1", "bash", {}),
    ];
    const turns = await storedTurns(client, "now", true);
    expect(turns.map(({ running }) => running)).toEqual([false, true]);
  });

  it("says a session is gone only when the runtime says so, and passes on any other error", async () => {
    const { client, sdk } = await createHarness();
    const refuse = (message: string) => {
      sdk.resumeSession = async () => {
        throw new Error(message);
      };
      return client.readStoredTools("old", { current: false });
    };
    const prefix = "Request session.resume failed with message: ";
    await expect(refuse(`${prefix}Session not found: old`)).resolves.toEqual({ state: "gone" });
    await expect(refuse(`${prefix}MCP server: Session not found`)).rejects.toThrow("MCP server");
    expect(client.running).toBe(true);
  });

  it("knows a missing session by the sentences the service knows", () => {
    const id = "0b6f9a52-7c1e-4d0c-9b61-3f1d2c5e8a47";
    const verdicts = [
      "Session not found",
      "Session not found.",
      `Session not found: ${id}`,
      `Session not found: ${id}. Try again`,
      `Session not found: ${id}-2`,
      "Session not found: another",
      `Request session.getMessages failed with message: Session not found: ${id}`,
      `Request session.send failed with message: Session not found for sessionId: ${id}`,
      `Request session.resume failed with message: Failed to load session events: Session not found: ${id}`,
      `MCP server: Session not found: ${id}`,
      "Session not found on the server",
      "Session file is corrupted or incompatible",
      "Connection is closed.",
    ].map((message) => {
      const isMissing = isMissingCopilotSession(new Error(message), id);
      expect(isMissing, message).toBe(isMissingSession("copilot", new Error(message), id));
      return isMissing;
    });
    expect(verdicts.filter(Boolean)).toHaveLength(7);
  });

  it("fails when the runtime dies during the read, and the client exits", async () => {
    const { client, sdk } = await createHarness();
    const exits: Error[] = [];
    client.on("exit", (error) => exits.push(error));
    const read = heldRead(sdk);
    const reading = client.readStoredTools("old", { current: false });
    reading.catch(() => undefined);
    await read.started;
    read.reject(rpcError(-32097, "Pending response rejected since connection got disposed"));
    await expect(reading).rejects.toThrow("disposed");
    expect(exits).toHaveLength(1);
    // Until it runs again there is nothing to read from.
    await expect(client.readStoredTools("old", { current: false })).resolves.toEqual({
      state: "later",
    });
  });

  it("fails too when the death was reported, and the client stopped, before the read ended", async () => {
    const { client, sdk } = await createHarness();
    const read = heldRead(sdk);
    const reading = client.readStoredTools("old", { current: false });
    reading.catch(() => undefined);
    await read.started;
    sdk.exit();
    await client.stop();
    read.reject(new Error("Connection is disposed."));
    // Not "later": a session that kills the runtime would be read again at every connection.
    await expect(reading).rejects.toThrow("disposed");
  });

  it("is told later when the client stops or the session is opened again during the read", async () => {
    for (const interrupt of [
      (client: CopilotAgentClient) => client.stop(),
      (client: CopilotAgentClient) =>
        client.request("thread/resume", { threadId: "old", cwd: "/w" }),
    ]) {
      const { client, sdk } = await createHarness();
      const read = heldRead(sdk);
      const reading = client.readStoredTools("old", { current: false });
      await read.started;
      await interrupt(client);
      read.reject(
        new Error("Request session.getMessages failed with message: Session not found: old"),
      );
      await expect(reading).resolves.toEqual({ state: "later" });
      // The session that took its place is not closed.
      expect(sdk.sessions[1]?.disconnected ?? false).toBe(false);
    }
  });

  it("leaves the session open for a read of the conversation that is under way", async () => {
    const { client, sdk } = await createHarness();
    const read = heldRead(sdk);
    const reading = client.readStoredTools("old", { current: false });
    await read.started;
    const screen = heldRead(sdk);
    const shown = client.request("thread/read", { threadId: "old" });
    await screen.started;
    read.resolve([]);
    await expect(reading).resolves.toEqual({ state: "read", turns: [] });
    expect(sdk.sessions[0]?.disconnected).toBe(false);
    screen.resolve([]);
    await shown;
    expect(sdk.sessions).toHaveLength(1);
    expect(sdk.sessions[0]?.disconnected).toBe(false);
  });

  it("does not close it either under a turn's opening that is under way", async () => {
    const h = await createHarness();
    const { client, sdk } = h;
    const read = heldRead(sdk);
    const openings = holdOpenings(sdk, 2);
    const reading = client.readStoredTools("old", { current: false });
    await goOn();
    const resumed = client.request("thread/resume", RESUME);
    openings.letThrough(0);
    await read.started;
    await goOn();
    read.resolve([]);
    await expect(reading).resolves.toEqual({ state: "read", turns: [] });
    // The runtime knows both by one id: closing the first now could close the turn's.
    expect(openings.asked).toHaveLength(2);
    expect(sdk.sessions).toHaveLength(1);
    expect(sdk.sessions[0]?.disconnected).toBe(false);
    openings.letThrough(1);
    await resumed;
    await expectTurnWithTools(h);
  });

  it("opens the session again only after the read has closed it", async () => {
    const { client, sdk } = await createHarness();
    const closed = deferred<void>();
    const closing = deferred<void>();
    const disconnect = vi
      .spyOn(FakeSession.prototype, "disconnect")
      .mockImplementationOnce(async () => {
        closing.resolve();
        await closed.promise;
      });
    try {
      await storedTurns(client, "old");
      await closing.promise;
      const resumed = client.request("thread/resume", { threadId: "old", cwd: "/w" });
      // Only to see that it does not open meanwhile.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sdk.resumed).toHaveLength(1);
      closed.resolve();
      await resumed;
      expect(sdk.resumed).toHaveLength(2);
      await client.request("turn/start", { threadId: "old", clientUserMessageId: "t", input: [] });
      expect(sdk.sessions[1]?.sent).toHaveLength(1);
    } finally {
      closed.resolve();
      disconnect.mockRestore();
    }
  });

  it.each(["opened", "closed"])(
    "makes a turn wait five seconds at most for a session being %s only for its old tools",
    async (phase) => {
      const h = await createHarness();
      const { client, sdk } = h;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        // The first is never let through; the count of the openings asked for goes on.
        const { asked } = holdOpenings(sdk, phase === "opened" ? 1 : 0);
        if (phase === "opened") {
          void client.readStoredTools("old", { current: false });
          await goOn();
        } else {
          holdClosing(sdk);
          await storedTurns(client, "old");
        }
        const resumed = client.request("thread/resume", RESUME);
        await goOn();
        vi.advanceTimersByTime(4_999);
        await goOn();
        expect(asked).toHaveLength(1);
        vi.advanceTimersByTime(1);
        await resumed;
        expect(asked).toHaveLength(2);
        await expectTurnWithTools(h);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  // The screen and the turn both wait for the opening, or the closing, of the read.
  it.each(
    ["opened", "closed"].flatMap((phase) =>
      ["turn", "screen"].flatMap((first) =>
        ["turn", "screen"].map((slower) => ({ phase, first, slower })),
      ),
    ),
  )(
    "opens one at a time, and the turn has its tools: being $phase, $first first, $slower slower",
    async ({ phase, first, slower }) => {
      const h = await createHarness();
      const { client, sdk } = h;
      let release: () => void;
      let reading: Promise<unknown>;
      if (phase === "opened") {
        const { letThrough } = holdOpenings(sdk, 1);
        release = () => letThrough(0);
        reading = client.readStoredTools("old", { current: false });
        await goOn();
      } else {
        release = holdClosing(sdk);
        reading = storedTurns(client, "old");
        await reading;
      }
      const opened: string[] = [];
      let underWay = 0;
      let mostUnderWay = 0;
      const resume = sdk.resumeSession.bind(sdk);
      sdk.resumeSession = async (id, config) => {
        underWay += 1;
        mostUnderWay = Math.max(mostUnderWay, underWay);
        const kind = config.tools ? "turn" : "screen";
        opened.push(kind);
        // Were both under way, the slower one would end last.
        for (let step = kind === slower ? 10 : 2; step > 0; step -= 1) await goOn();
        underWay -= 1;
        return resume(id, config);
      };
      const asks = [
        () => client.request("thread/resume", RESUME),
        () => client.request("thread/read", { threadId: "old" }),
      ];
      if (first === "screen") asks.reverse();
      const answers = asks.map((ask) => ask());
      await goOn();
      release();
      await Promise.all([...answers, reading]);
      expect(mostUnderWay).toBe(1);
      // After the turn's, the screen reads that one: another opening would take the tools away.
      expect(opened).toEqual(first === "turn" ? ["turn"] : ["screen", "turn"]);
      await expectTurnWithTools(h);
    },
  );

  it("does not let a session that comes late, only to be read, replace the turn's", async () => {
    const h = await createHarness();
    const { client, sdk } = h;
    const { letThrough } = holdOpenings(sdk, 1);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const reading = client.readStoredTools("old", { current: false });
      await goOn();
      const resumed = client.request("thread/resume", RESUME);
      await goOn();
      vi.advanceTimersByTime(5_000);
      await resumed;
      expect(sdk.sessions).toHaveLength(1);
      letThrough(0);
      await expect(reading).resolves.toEqual({ state: "read", turns: [] });
      expect(sdk.sessions).toHaveLength(2);
      await expectTurnWithTools(h);
    } finally {
      vi.useRealTimers();
    }
  });

  it("knows every namespace of Bastion's tools", () => {
    expect([...COPILOT_OWN_NAMESPACES].sort()).toEqual(
      [
        "openbot",
        OPENBOT_BROWSER_NAMESPACE,
        OPENBOT_RESEARCH_NAMESPACE,
        BASTION_CONNECTIONS_NAMESPACE,
        BASTION_MEMORY_NAMESPACE,
        BASTION_NOTEBOOK_NAMESPACE,
        BASTION_SETUP_NAMESPACE,
      ].sort(),
    );
  });
});

async function storedTurns(
  client: CopilotAgentClient,
  threadId: string,
  current = false,
): Promise<StoredTurn[]> {
  const reading = await client.readStoredTools(threadId, { current });
  if (reading.state !== "read") throw new Error(`The session was not read: ${reading.state}`);
  return reading.turns;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/**
 * Lets everything go on as far as it can: the fake SDK has no disk, network or timers, so what has
 * not happened after this waits for the test.
 */
function goOn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Holds the next openings of a session, each until the test lets it through. */
function holdOpenings(sdk: FakeSdk, count: number) {
  const gates = Array.from({ length: count }, () => deferred<void>());
  const asked: string[] = [];
  const resume = sdk.resumeSession.bind(sdk);
  sdk.resumeSession = async (id, config) => {
    asked.push(id);
    await gates[asked.length - 1]?.promise;
    return resume(id, config);
  };
  return { asked, letThrough: (index: number) => gates[index]?.resolve() };
}

/** Holds the closing of the next session that is opened, until the returned function is called. */
function holdClosing(sdk: FakeSdk): () => void {
  const closed = deferred<void>();
  const resume = sdk.resumeSession.bind(sdk);
  let isFirst = true;
  sdk.resumeSession = async (id, config) => {
    const session = await resume(id, config);
    if (!isFirst) return session;
    isFirst = false;
    session.disconnect = () => closed.promise;
    return session;
  };
  return closed.resolve;
}

const RESUME = {
  threadId: "old",
  cwd: "/w",
  developerInstructions: "Be brief.",
  dynamicTools: DYNAMIC_TOOLS,
};

/** Runs a turn, and expects it on a session with Bastion's tools, instructions and capture. */
async function expectTurnWithTools({
  client,
  sdk,
  notifications,
}: Awaited<ReturnType<typeof createHarness>>): Promise<void> {
  await client.request("turn/start", { threadId: "old", clientUserMessageId: "t9", input: [] });
  const used = sdk.sessions.findIndex(({ sent }) => sent.length > 0);
  const config = sdk.resumed[used]?.config;
  expect(config?.tools?.map(({ name }) => name)).toContain("openbot__send_message");
  expect(config?.systemMessage?.content).toContain("Be brief.");
  expect(sdk.sessions[used]?.disconnected).toBe(false);
  sdk.sessions[used]?.emit(toolStart("call_9", "bash", { command: "ls" }));
  expect(toolItems(notifications)).toMatchObject([{ id: "call_9" }]);
}

/** Holds the next read of a session's history until the test settles it. */
function heldRead(sdk: FakeSdk) {
  const started = deferred<void>();
  const answer = deferred<SessionEvent[]>();
  let isHeld = false;
  const hold = (session: FakeSession) => {
    const getEvents = session.getEvents.bind(session);
    session.getEvents = () => {
      if (isHeld) return getEvents();
      isHeld = true;
      started.resolve();
      return answer.promise;
    };
  };
  for (const session of sdk.sessions) hold(session);
  const resume = sdk.resumeSession.bind(sdk);
  sdk.resumeSession = async (id, config) => {
    const session = await resume(id, config);
    hold(session as FakeSession);
    return session;
  };
  return { started: started.promise, resolve: answer.resolve, reject: answer.reject };
}

async function createHarness() {
  const sdk = new FakeSdk();
  const client = new CopilotAgentClient(CLI, () => sdk, { healthCheckIntervalMs: 0 });
  clients.push(client);
  const notifications: AppServerNotification[] = [];
  const requests: AppServerRequest[] = [];
  client.on("notification", (notification) => notifications.push(notification));
  client.on("request", (request) => requests.push(request));
  client.start();
  await client.request("initialize", {});
  return { client, sdk, notifications, requests };
}

async function startedThread() {
  const harness = await createHarness();
  await harness.client.request("model/list", {});
  const { thread } = await harness.client.request<{ thread: { id: string } }>("thread/start", {
    cwd: "/work/agent",
    model: "copilot:gpt-5.4",
    effort: "medium",
    developerInstructions: "",
    dynamicTools: DYNAMIC_TOOLS,
  });
  return { ...harness, threadId: thread.id, session: () => harness.sdk.sessions[0] as FakeSession };
}

/** What every item/completed notification carried, in order. */
function completedItems(
  notifications: AppServerNotification[],
): Array<{ threadId: string; turnId: string; item: Record<string, unknown> }> {
  return notifications
    .filter((notification) => notification.method === "item/completed")
    .map(
      (notification) =>
        notification.params as { threadId: string; turnId: string; item: Record<string, unknown> },
    );
}

/** The native tool calls and results reported, in order. */
function toolItems(notifications: AppServerNotification[]): Array<Record<string, unknown>> {
  return completedItems(notifications)
    .map((params) => params.item)
    .filter((item) => item.type === "toolCall" || item.type === "toolResult");
}

function turnStatuses(notifications: AppServerNotification[]): Array<[string, string]> {
  return notifications
    .filter((item) => item.method === "turn/completed")
    .map((item) => {
      const turn = (item.params as { turn: { id: string; status: string } }).turn;
      return [turn.id, turn.status];
    });
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
