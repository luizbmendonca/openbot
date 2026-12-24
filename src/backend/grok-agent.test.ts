// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACP_ACCOUNT_REFUSED, AcpAgentClient, type AcpAgentProfile } from "./acp-client";
import {
  GROK_ACP_PROFILE,
  grokAcpProfile,
  grokAuthenticateWith,
  grokMcpToolName,
  grokMemoryRefusal,
  grokNoAccessMessage,
  isGrokMissingSession,
  readGrokAccount,
  readGrokMcpServerNames,
} from "./grok-agent";
import type { AppServerNotification } from "./protocol";
import { FakeAcpAgent, textChunk } from "./testing/acp-agent-fake";

const CLI = {
  executable: "/Users/person/.grok/bin/grok",
  version: "1.0.112",
  args: ["agent", "--no-leader", "stdio"],
};
/** What Grok Build 1.0.112 advertised to an unauthenticated `initialize`. */
const SIGNED_OUT_METHODS = [{ id: "grok.com", name: "Grok", description: "Sign in with Grok" }];
const SIGNED_IN_METHODS = [
  { id: "cached_token", name: "Cached token" },
  { id: "xai.api_key", name: "xAI API key" },
  ...SIGNED_OUT_METHODS,
];
/** What Grok Build 1.0.112 advertised in `initialize`, apart from auth. */
const GROK_CAPABILITIES = {
  loadSession: true,
  promptCapabilities: { image: true, audio: false, embeddedContext: true },
  mcpCapabilities: { http: true, sse: true },
  sessionCapabilities: { list: {}, resume: {}, close: {} },
};

let root: string;
const clients: AcpAgentClient[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-grok-"));
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.stop()));
  await rm(root, { recursive: true, force: true });
});

function grokAgent(authMethods = SIGNED_IN_METHODS): FakeAcpAgent {
  const agent = new FakeAcpAgent();
  agent.initialize = { authMethods, agentCapabilities: GROK_CAPABILITIES };
  agent.models = {
    availableModels: [
      { modelId: "grok-4.6", name: "Grok 4.6" },
      { modelId: "grok-4.5", name: "Grok 4.5" },
    ],
    currentModelId: "grok-4.6",
  };
  return agent;
}

async function harness(agent: FakeAcpAgent, profile: Partial<AcpAgentProfile> = {}) {
  const spawned: Array<{ args: string[]; env: Record<string, string> | undefined }> = [];
  const client = new AcpAgentClient(
    CLI,
    // Never the configuration of the machine running the tests.
    { ...GROK_ACP_PROFILE, configuredMcpServerNames: async () => [], ...profile },
    {
      transportFactory: (cli, env) => {
        spawned.push({ args: cli.args, env });
        return agent.transport();
      },
      stateDirectory: join(root, "acp-sessions"),
      includeDirectories: [join(root, "shared")],
    },
  );
  clients.push(client);
  const notifications: AppServerNotification[] = [];
  client.on("notification", (notification) => notifications.push(notification));
  client.start();
  await client.request("initialize", {});
  return { client, spawned, notifications };
}

async function startThread(client: AcpAgentClient): Promise<string> {
  const response = await client.request<{ thread: { id: string } }>("thread/start", {
    cwd: root,
    model: "grok:auto",
    developerInstructions: "You are Chief.",
    runtimeWorkspaceRoots: [root, join(root, "shared")],
    dynamicTools: [
      {
        type: "namespace",
        name: "openbot",
        tools: [{ name: "send_message", inputSchema: { type: "object", properties: {} } }],
      },
    ],
  });
  return response.thread.id;
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out.");
}

function completed(notifications: AppServerNotification[], turnId: string): boolean {
  return notifications.some(
    (notification) =>
      notification.method === "turn/completed" &&
      (notification.params as { turn: { id: string } }).turn.id === turnId,
  );
}

describe("grokAuthenticateWith", () => {
  it("signs in headlessly with the cached sign-in, else an API key, never the browser", () => {
    expect(grokAuthenticateWith(SIGNED_IN_METHODS, {})).toEqual({
      methodId: "cached_token",
      _meta: { headless: true },
    });
    expect(
      grokAuthenticateWith([{ id: "xai.api_key" }, ...SIGNED_OUT_METHODS], { XAI_API_KEY: "set" }),
    ).toEqual({ methodId: "xai.api_key", _meta: { headless: true } });
    expect(grokAuthenticateWith([{ id: "xai.api_key" }], {})).toBeNull();
    expect(grokAuthenticateWith(SIGNED_OUT_METHODS, { XAI_API_KEY: "set" })).toBeNull();
  });
});

describe("readGrokAccount", () => {
  it("names the account by how authenticate succeeded", async () => {
    await expect(
      readGrokAccount(CLI, { authMethods: [], authenticatedWith: "cached_token" }),
    ).resolves.toEqual({ email: null, label: "Grok account" });
    await expect(
      readGrokAccount(CLI, { authMethods: [], authenticatedWith: "xai.api_key" }),
    ).resolves.toEqual({ email: null, label: "xAI API key" });
    await expect(
      readGrokAccount(CLI, { authMethods: SIGNED_OUT_METHODS, authenticatedWith: null }),
    ).resolves.toBeNull();
  });
});

describe("grokNoAccessMessage", () => {
  it("shows Grok Build's own refusal and ignores other errors", () => {
    const limit =
      "You’ve reached your free Grok Build usage limit for now. Get SuperGrok for much higher limits, or try again later: https://grok.com/supergrok?referrer=grok-build";
    const message = grokNoAccessMessage(limit, { email: null, label: "Grok account" });
    expect(message).toContain("Grok refused your Grok account");
    expect(message).toContain(limit);
    expect(message).toContain("Run `grok`");
    expect(
      grokNoAccessMessage("out of credits or over your spending limit. Add credits and retry.", {
        email: null,
        label: "xAI API key",
      }),
    ).toContain("Grok refused your xAI API key");
    expect(grokNoAccessMessage("Authentication required", null)).toBeNull();
    expect(grokNoAccessMessage("fetch failed: ECONNRESET", null)).toBeNull();
  });

  it("does not read a tool's own limit or a file it may not read as a refused account", () => {
    expect(
      grokNoAccessMessage("web_search: API usage limit is 10 calls per turn", null),
    ).toBeNull();
    expect(grokNoAccessMessage("FS_PERMISSION_DENIED: /etc/shadow", null)).toBeNull();
    expect(
      grokNoAccessMessage("This model is not available for your region yet.", null),
    ).toBeNull();
  });
});

describe("readGrokMcpServerNames", () => {
  it("lists the MCP servers `grok inspect` reports for the folder", async () => {
    const calls: string[] = [];
    await expect(
      readGrokMcpServerNames(CLI, root, async (_cli, cwd) => {
        calls.push(cwd);
        return { mcpServers: [{ name: "bastion" }, { name: "docs" }, { other: true }] };
      }),
    ).resolves.toEqual(["bastion", "docs"]);
    expect(calls).toEqual([root]);
    await expect(readGrokMcpServerNames(CLI, root, async () => null)).resolves.toEqual([]);
  });

  it("runs `grok inspect` once per folder for the life of a client's profile", async () => {
    const calls: string[] = [];
    const profile = grokAcpProfile(CLI, async (_cli, cwd) => {
      calls.push(cwd);
      return { mcpServers: [{ name: "docs" }] };
    });
    const other = join(root, "other");
    await expect(profile.configuredMcpServerNames?.(root)).resolves.toEqual(["docs"]);
    await expect(profile.configuredMcpServerNames?.(root)).resolves.toEqual(["docs"]);
    await expect(profile.configuredMcpServerNames?.(other)).resolves.toEqual(["docs"]);
    expect(calls).toEqual([root, other]);
  });

  it("does not keep a failed or timed-out `grok inspect`: the next open reads again", async () => {
    const answers: unknown[] = [null, { mcpServers: [{ name: "docs" }] }];
    let calls = 0;
    const profile = grokAcpProfile(CLI, async () => {
      calls += 1;
      return answers.shift() ?? null;
    });
    await expect(profile.configuredMcpServerNames?.(root)).resolves.toEqual([]);
    await expect(profile.configuredMcpServerNames?.(root)).resolves.toEqual(["docs"]);
    await expect(profile.configuredMcpServerNames?.(root)).resolves.toEqual(["docs"]);
    expect(calls).toBe(2);
  });
});

describe("grokMcpToolName", () => {
  it("names a tool as Grok Build shows it to its model", () => {
    expect(grokMcpToolName("bastion", "openbot__send_message")).toBe(
      "bastion__openbot__send_message",
    );
  });
});

describe("grokMemoryRefusal", () => {
  it("refuses writes to Grok Build's home folder, nothing else", () => {
    const home = join(root, ".grok");
    for (const path of [
      join(home, "memory-v2", "global", "topic.md"),
      join(home, "memory", "MEMORY.md"),
      join(home, "AGENTS.md"),
      join(home, "config.toml"),
    ]) {
      expect(
        grokMemoryRefusal({ toolCallId: "edit-1", kind: "edit", locations: [{ path }] }, home),
      ).toContain("refused");
    }
    expect(grokMemoryRefusal({ toolCallId: "save_memory-1", title: "Save" }, home)).toContain(
      "refused",
    );
    // The tool's name may come only in the title.
    expect(grokMemoryRefusal({ toolCallId: "call_7", title: "memory_write" }, home)).toContain(
      "refused",
    );
    expect(
      grokMemoryRefusal({ toolCallId: "call_8", title: "save_memory: topic" }, home),
    ).toContain("refused");
    // A free-text title that only starts with "Remember" is not a memory tool.
    expect(
      grokMemoryRefusal({ toolCallId: "call_9", title: "Remember to run tests" }, home),
    ).toBeNull();
    expect(
      grokMemoryRefusal(
        { toolCallId: "read-1", kind: "read", locations: [{ path: join(home, "AGENTS.md") }] },
        home,
      ),
    ).toBeNull();
    expect(
      grokMemoryRefusal(
        { toolCallId: "edit-2", kind: "edit", locations: [{ path: join(root, "notes.md") }] },
        home,
      ),
    ).toBeNull();
  });
});

describe("grokMemoryRefusal and Bastion's tools", () => {
  it("lets Bastion's own memory and notebook tools pass", () => {
    const home = join(root, ".grok");
    for (const title of [
      "bastion_notebook.note",
      "bastion_notebook.replace",
      "mcp__bastion_notebook__replace",
      "bastion__bastion_notebook__note",
      "bastion_notebook__withdraw",
      "bastion_memory.search",
    ]) {
      expect(grokMemoryRefusal({ toolCallId: `${title}-1`, title, kind: "other" }, home)).toBe(
        null,
      );
    }
    // Its own memory tools are still refused, by id or by title.
    for (const call of [
      { toolCallId: "memory_write-1", title: "Write" },
      { toolCallId: "remember-1", title: "Note" },
      { toolCallId: "call_1", title: "Save_Memory" },
    ]) {
      expect(grokMemoryRefusal(call, home)).toContain("refused");
    }
  });
});

describe("isGrokMissingSession", () => {
  const notFound = {
    message: "Path not found.",
    data: { detail: "No such file or directory (os error 2)", code: "FS_NOT_FOUND" },
  };

  it("recognizes Grok Build's answer to session/load for an unknown session", () => {
    expect(isGrokMissingSession(notFound, { cwd: root })).toBe(true);
    expect(isGrokMissingSession({ message: "Internal error" }, { cwd: root })).toBe(false);
  });

  it("does not take a missing working folder for a lost session, and says the folder is gone", () => {
    const gone = join(root, "removed");
    expect(() => isGrokMissingSession(notFound, { cwd: gone })).toThrow(
      `The agent's working folder ${gone} no longer exists.`,
    );
    // A `sessionId` key elsewhere in the data does not name the session.
    expect(() =>
      isGrokMissingSession(
        { message: "Path not found.", data: { code: "FS_NOT_FOUND", sessionId: "abc" } },
        { cwd: gone },
      ),
    ).toThrow("no longer exists");
    expect(
      isGrokMissingSession(
        { message: "Path not found.", data: { code: "FS_NOT_FOUND", path: "sessions/abc" } },
        { cwd: gone },
      ),
    ).toBe(true);
    expect(isGrokMissingSession(notFound, { cwd: gone }, () => true)).toBe(true);
  });
});

describe("AcpAgentClient with the Grok profile", () => {
  it("starts `grok --add-dir <shared> agent --no-leader stdio` with memory off and signs in headlessly", async () => {
    const agent = grokAgent();
    const { client, spawned } = await harness(agent);
    expect(spawned).toEqual([
      {
        args: ["--add-dir", join(root, "shared"), "agent", "--no-leader", "stdio"],
        env: { GROK_MEMORY: "0" },
      },
    ]);
    expect(agent.requests.find((request) => request.method === "authenticate")?.params).toEqual({
      methodId: "cached_token",
      _meta: { headless: true },
    });
    await expect(client.request("account/read", {})).resolves.toMatchObject({
      account: { type: "grok", email: null, planType: "Grok account" },
    });
  });

  it("reports a signed-out Grok Build without trying the browser sign-in", async () => {
    const agent = grokAgent(SIGNED_OUT_METHODS);
    const { client } = await harness(agent);
    expect(agent.requests.some((request) => request.method === "authenticate")).toBe(false);
    await expect(client.request("account/read", {})).resolves.toMatchObject({ account: null });
  });

  it("reports a cached sign-in that Grok Build refuses as signed out", async () => {
    const agent = grokAgent();
    agent.authenticateError = { code: -32000, message: "Token expired." };
    const { client } = await harness(agent);
    await expect(client.request("account/read", {})).resolves.toMatchObject({ account: null });
  });

  it("gives Bastion's tools over HTTP MCP and names them as Grok shows them", async () => {
    const agent = grokAgent();
    const { client, notifications } = await harness(agent);
    const threadId = await startThread(client);
    const created = agent.requests.find((request) => request.method === "session/new");
    expect(created?.params).toMatchObject({
      cwd: root,
      mcpServers: [{ type: "http", name: "bastion" }],
    });
    await client.request("turn/start", {
      threadId,
      clientUserMessageId: "turn-1",
      input: [{ type: "text", text: "Hi" }],
    });
    await waitFor(() => completed(notifications, "turn-1"));
    const prompt = agent.requests.find((request) => request.method === "session/prompt")
      ?.params as {
      prompt: Array<{ text: string }>;
    };
    expect(prompt.prompt[0].text).toContain("bastion__openbot__send_message");
    expect(prompt.prompt[0].text).toContain("~/.grok");
  });

  it("continues a conversation Grok Build no longer has in a new session, and says so", async () => {
    const agent = grokAgent();
    agent.missingSession = {
      code: -32603,
      message: "Path not found.",
      data: { detail: "No such file or directory (os error 2)", code: "FS_NOT_FOUND" },
    };
    const first = await harness(agent);
    const threadId = await startThread(first.client);
    await first.client.stop();
    agent.sessions.clear();

    const second = await harness(agent);
    await second.client.request("thread/resume", {
      threadId,
      cwd: root,
      model: "grok:auto",
      developerInstructions: "You are Chief.",
      runtimeWorkspaceRoots: [root],
      dynamicTools: [],
    });
    expect(second.notifications).toContainEqual({
      method: "warning",
      params: {
        threadId,
        message: expect.stringContaining("Grok no longer had this conversation"),
      },
    });
  });

  it("shows Grok Build's refusal of the account in its own words", async () => {
    const agent = grokAgent();
    const limit =
      "You’ve reached your free Grok Build usage limit for now. Get SuperGrok for much higher limits, or try again later: https://grok.com/supergrok?referrer=grok-build";
    agent.onPrompt = async () => {
      throw new RequestError(-32000, limit);
    };
    const { client, notifications } = await harness(agent);
    await client.request("account/read", {});
    const threadId = await startThread(client);
    await client.request("turn/start", {
      threadId,
      clientUserMessageId: "turn-1",
      input: [{ type: "text", text: "Hi" }],
    });
    await waitFor(() => notifications.some((n) => n.method === ACP_ACCOUNT_REFUSED));
    expect(notifications.find((n) => n.method === ACP_ACCOUNT_REFUSED)?.params).toMatchObject({
      provider: "grok",
      signInRequired: false,
      message: expect.stringContaining(limit),
    });
  });

  it("runs a model Grok reports, qualified as grok:<id>", async () => {
    const agent = grokAgent();
    agent.onPrompt = async (context) => {
      await context.update(textChunk("ok"));
      return "end_turn";
    };
    const { client } = await harness(agent);
    await startThread(client);
    const models = await client.request<{ data: Array<{ model: string }> }>("model/list", {});
    expect(models.data.map((model) => model.model)).toEqual([
      "grok:auto",
      "grok:grok-4.6",
      "grok:grok-4.5",
    ]);
  });
});
