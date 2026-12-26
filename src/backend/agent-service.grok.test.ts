// @vitest-environment node

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "../shared/ipc";
import { AcpAgentClient, type AcpAgentProfile } from "./acp-client";
import type { AgentService, AgentServiceOptions } from "./agent-service";
import { BotStore } from "./bot-store";
import type { BrowserHost } from "./browser-host";
import { GROK_ACP_PROFILE } from "./grok-agent";
import { MailboxStore } from "./mailbox-store";
import { FakeAcpAgent, textChunk, toolCallUpdate } from "./testing/acp-agent-fake";
import { memoryOffService } from "./testing/memory-off-service";

let root: string;
let service: AgentService | null = null;
const saved = {
  codex: process.env.OPENBOT_CODEX_PATH,
  claude: process.env.OPENBOT_CLAUDE_PATH,
  copilot: process.env.OPENBOT_COPILOT_PATH,
  gemini: process.env.OPENBOT_AGY_PATH,
  grok: process.env.OPENBOT_GROK_PATH,
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-grok-service-"));
  // Only Grok can run: every other provider is missing.
  process.env.OPENBOT_CODEX_PATH = join(root, "missing-codex");
  process.env.OPENBOT_CLAUDE_PATH = join(root, "missing-claude");
  process.env.OPENBOT_COPILOT_PATH = join(root, "missing-copilot");
  process.env.OPENBOT_AGY_PATH = join(root, "missing-agy");
  process.env.OPENBOT_GROK_PATH = join(root, "missing-grok");
});

afterEach(async () => {
  await service?.stop();
  service = null;
  for (const [key, value] of Object.entries({
    OPENBOT_CODEX_PATH: saved.codex,
    OPENBOT_CLAUDE_PATH: saved.claude,
    OPENBOT_COPILOT_PATH: saved.copilot,
    OPENBOT_AGY_PATH: saved.gemini,
    OPENBOT_GROK_PATH: saved.grok,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function fakeGrok(
  profile: Partial<AcpAgentProfile> = {},
  authMethods: Array<{ id: string; name: string }> = [
    { id: "cached_token", name: "Cached token" },
    { id: "grok.com", name: "Grok" },
  ],
): { agent: FakeAcpAgent; clients: AcpAgentClient[]; options: AgentServiceOptions } {
  const agent = new FakeAcpAgent();
  agent.initialize = {
    authMethods,
    agentCapabilities: {
      loadSession: true,
      mcpCapabilities: { http: true, sse: true },
      sessionCapabilities: { list: {}, resume: {}, close: {} },
    },
  };
  agent.models = {
    availableModels: [{ modelId: "grok-4.6", name: "Grok 4.6" }],
    currentModelId: "grok-4.6",
  };
  const clients: AcpAgentClient[] = [];
  return {
    agent,
    clients,
    options: {
      providers: {
        grok: {
          resolveCli: async () => ({
            executable: join(root, "grok"),
            version: "1.0.112",
            args: ["agent", "--no-leader", "stdio"],
          }),
          createClient: (cli) => {
            const client = new AcpAgentClient(
              cli as { executable: string; version: string; args: string[] },
              { ...GROK_ACP_PROFILE, configuredMcpServerNames: async () => [], ...profile },
              { transportFactory: () => agent.transport(), stateDirectory: join(root, "acp") },
            );
            clients.push(client);
            return client;
          },
        },
      },
    },
  };
}

function stores(): { store: BotStore; mailbox: MailboxStore } {
  const store = new BotStore(join(root, "user-data"), join(root, "home"));
  return { store, mailbox: new MailboxStore(join(root, "user-data"), store.sharedRoot) };
}

function fakeBrowser(): BrowserHost {
  return {
    onChanged: () => () => undefined,
    onControlChanged: () => () => undefined,
    clearControls: () => undefined,
    getControlState: () => ({ sessions: [] }),
    endControl: () => undefined,
    handleDynamicTool: async () => ({ success: true, contentItems: [] }),
  } as unknown as BrowserHost;
}

async function waitFor(check: () => boolean | undefined): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the fake Grok agent.");
}

describe.sequential("AgentService with Grok", () => {
  it("reports Grok as not installed, with how to install it, without starting anything", async () => {
    const { store, mailbox } = stores();
    service = memoryOffService(store, mailbox, fakeBrowser());
    await service.initialize();
    expect(service.getStatus().providers).toContainEqual(
      expect.objectContaining({
        id: "grok",
        state: "not-installed",
        message: expect.stringContaining("Grok Build"),
        capabilities: expect.objectContaining({ usage: "unavailable", bastionTools: true }),
      }),
    );
  });

  it("asks a signed-out person to run `grok login` and never runs agents on Grok", async () => {
    const grok = fakeGrok({}, [{ id: "grok.com", name: "Grok" }]);
    const { store, mailbox } = stores();
    service = memoryOffService(store, mailbox, fakeBrowser(), null, 30_000, "codex", grok.options);
    await service.initialize();
    await expect(service.checkProvider("grok")).resolves.toMatchObject({
      state: "sign-in-required",
      message: expect.stringContaining("grok login"),
    });
    expect(grok.agent.requests.some((request) => request.method === "authenticate")).toBe(false);
    expect(grok.agent.requests.some((request) => request.method === "session/new")).toBe(false);
  });

  it("runs a Grok agent turn with Bastion tools over MCP and ask-user", async () => {
    const grok = fakeGrok();
    const { store, mailbox } = stores();
    service = memoryOffService(store, mailbox, fakeBrowser(), null, 30_000, "grok", grok.options);
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    let listed: string[] = [];
    let answer: unknown;
    grok.agent.onPrompt = async (context) => {
      listed = ((await context.listTools()) as { tools: Array<{ name: string }> }).tools.map(
        (tool) => tool.name,
      );
      answer = await context.callTool("ask_user", { question: "Which market?", choices: ["BR"] });
      await context.update(toolCallUpdate("t1"));
      await context.update(textChunk("Done"));
      return "end_turn";
    };
    await service.initialize();
    expect(service.getStatus()).toMatchObject({
      phase: "ready",
      auth: { kind: "grok", email: null },
    });
    expect(service.getStatus().providers).toContainEqual(
      expect.objectContaining({
        id: "grok",
        state: "available",
        version: "1.0.112",
        account: "Grok account",
      }),
    );
    expect(service.listModels().map((model) => model.id)).toEqual(
      expect.arrayContaining(["grok:auto"]),
    );
    await store.getOrCreate("chief");
    await service.updateBot({ botId: "chief", model: "grok:auto" });
    await service.sendMessage({ botId: "chief", text: "Plan the launch" });

    await waitFor(() => events.some((event) => event.type === "prompt"));
    const prompt = events.find((event) => event.type === "prompt");
    if (prompt?.type !== "prompt") throw new Error("Missing prompt event.");
    await service.respondToPrompt({
      requestId: prompt.requestId,
      answers: { "question-0": ["BR"] },
    });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "completed");

    expect(listed).toEqual(expect.arrayContaining(["openbot__list_agents", "ask_user"]));
    expect(answer).toEqual({ content: [{ type: "text", text: "BR" }] });
    expect(
      grok.agent.requests.find((request) => request.method === "authenticate")?.params,
    ).toEqual({ methodId: "cached_token", _meta: { headless: true } });
    const conversation = await service.readConversation("chief");
    expect(conversation.messages.at(-1)).toMatchObject({ author: "assistant", text: "Done" });
    await expect(service.getUsage()).resolves.toEqual({
      limits: [expect.objectContaining({ provider: "grok", state: "unavailable" })],
    });
  });

  it("shows Grok's refusal of a signed-in account instead of ready", async () => {
    const grok = fakeGrok();
    const limit =
      "You’ve reached your free Grok Build usage limit for now. Get SuperGrok for much higher limits, or try again later: https://grok.com/supergrok?referrer=grok-build";
    grok.agent.onPrompt = async () => {
      throw new RequestError(-32000, limit);
    };
    const { store, mailbox } = stores();
    service = memoryOffService(store, mailbox, fakeBrowser(), null, 30_000, "grok", grok.options);
    const grokStatus = () => service?.getStatus().providers?.find((p) => p.id === "grok");
    await service.initialize();
    await store.getOrCreate("chief");
    await service.updateBot({ botId: "chief", model: "grok:auto" });
    await service.sendMessage({ botId: "chief", text: "Hi" });
    await waitFor(() => grokStatus()?.state === "error");
    expect(grokStatus()?.message).toContain(limit);
    expect(grokStatus()?.message).not.toContain("grok login");
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "failed");
  });

  it("settles a delivery cut off by a dying Grok CLI as interrupted, without resending it", async () => {
    const grok = fakeGrok();
    const { store, mailbox } = stores();
    service = memoryOffService(store, mailbox, fakeBrowser(), null, 30_000, "grok", grok.options);
    grok.agent.onPrompt = async (context) => {
      await context.update(textChunk("Finished before the crash."));
      return new Promise(() => undefined);
    };
    await service.initialize();
    await store.getOrCreate("chief");
    await service.updateBot({ botId: "chief", model: "grok:auto" });
    await service.sendMessage({ botId: "chief", text: "Long task" });
    await waitFor(() => grok.agent.requests.some((request) => request.method === "session/prompt"));
    grok.agent.kill();
    await waitFor(() => grok.clients.length === 2 && grok.clients[1]?.running);
    await waitFor(() => {
      const status = service?.listQueue("chief").deliveries[0]?.status;
      return status !== undefined && !["queued", "starting", "running"].includes(status);
    });
    expect(service?.listQueue("chief").deliveries[0]).toMatchObject({ status: "interrupted" });
    expect(grok.agent.requests.some((request) => request.method === "session/load")).toBe(true);
    expect(
      grok.agent.requests.filter((request) => request.method === "session/prompt"),
    ).toHaveLength(1);
  });

  it("removes a deleted agent's Grok turn ledger", async () => {
    const grok = fakeGrok();
    const { store, mailbox } = stores();
    service = memoryOffService(store, mailbox, fakeBrowser(), null, 30_000, "grok", grok.options);
    await service.initialize();
    await store.getOrCreate("scout");
    await service.updateBot({ botId: "scout", model: "grok:auto" });
    await service.sendMessage({ botId: "scout", text: "Hello" });
    await waitFor(() => service?.listQueue("scout").deliveries[0]?.status === "completed");
    const threadId = store.list().find((bot) => bot.id === "scout")?.threadId;
    // The end of the turn is told before its ledger is saved: until then a temporary file is there.
    await expect
      .poll(() => readdir(join(root, "acp")), { interval: 10, timeout: 3_000 })
      .toEqual([`${threadId}.json`]);
    await service.deleteBot("scout");
    expect(await readdir(join(root, "acp"))).toEqual([]);
  });
});
