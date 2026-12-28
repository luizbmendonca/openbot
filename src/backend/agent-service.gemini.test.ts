// @vitest-environment node

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../shared/ipc";
import { AcpAgentClient, type AcpAgentProfile } from "./acp-client";
import type { AgentService, AgentServiceOptions } from "./agent-service";
import { BotStore } from "./bot-store";
import type { BrowserHost } from "./browser-host";
import { ConversationLogStore } from "./conversation-log-store";
import { GEMINI_ACP_PROFILE } from "./gemini-agent";
import { MailboxStore } from "./mailbox-store";
import { ResearchConversations } from "./research-conversations";
import { ResearchService } from "./research-service";
import { ResearchStore } from "./research-store";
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
  root = await mkdtemp(join(tmpdir(), "bastion-gemini-service-"));
  // Only Gemini can run: every other provider is missing.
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

function fakeGemini(profile: Partial<AcpAgentProfile> = {}): {
  agent: FakeAcpAgent;
  clients: AcpAgentClient[];
  options: AgentServiceOptions;
} {
  const agent = new FakeAcpAgent();
  const clients: AcpAgentClient[] = [];
  return {
    agent,
    clients,
    options: {
      providers: {
        gemini: {
          resolveCli: async () => ({
            executable: join(root, "agy"),
            version: "1.5.28",
            args: ["acp"],
          }),
          createClient: (cli) => {
            const client = new AcpAgentClient(
              cli as { executable: string; version: string; args: string[] },
              {
                ...GEMINI_ACP_PROFILE,
                readAccount: async () => ({ email: "person@example.com", label: "Google account" }),
                configuredMcpServerNames: async () => [],
                ...profile,
              },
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
  throw new Error("Timed out waiting for the fake Gemini agent.");
}

describe.sequential("AgentService with Gemini", () => {
  it("reports Gemini as not installed, with how to install it, without starting anything", async () => {
    const { store, mailbox } = stores();
    service = memoryOffService(store, mailbox, fakeBrowser());
    await service.initialize();
    expect(service.getStatus().providers).toContainEqual(
      expect.objectContaining({
        id: "gemini",
        state: "not-installed",
        message: expect.stringContaining("Antigravity CLI"),
        capabilities: expect.objectContaining({ usage: "unavailable", bastionTools: true }),
      }),
    );
  });

  it("asks a signed-out person to sign in with Google and never runs agents on Gemini", async () => {
    const gemini = fakeGemini({ readAccount: async () => null });
    const { store, mailbox } = stores();
    service = memoryOffService(
      store,
      mailbox,
      fakeBrowser(),
      null,
      30_000,
      "codex",
      gemini.options,
    );
    await service.initialize();
    await expect(service.checkProvider("gemini")).resolves.toMatchObject({
      state: "sign-in-required",
      message:
        "Run `agy` in a terminal and sign in with your Google account (or run `agy acp --login`), then choose Gemini again.",
    });
    expect(gemini.agent.requests.some((request) => request.method === "session/new")).toBe(false);
  });

  it("runs a Gemini agent turn with Bastion tools over MCP and ask-user", async () => {
    const gemini = fakeGemini();
    const { store, mailbox } = stores();
    service = memoryOffService(
      store,
      mailbox,
      fakeBrowser(),
      null,
      30_000,
      "gemini",
      gemini.options,
    );
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    let listed: string[] = [];
    let agents: unknown;
    let answer: unknown;
    gemini.agent.onPrompt = async (context) => {
      listed = ((await context.listTools()) as { tools: Array<{ name: string }> }).tools.map(
        (tool) => tool.name,
      );
      agents = await context.callTool("openbot__list_agents", {});
      answer = await context.callTool("ask_user", {
        question: "Which market?",
        choices: ["BR", "US"],
      });
      await context.update(toolCallUpdate("t1"));
      await context.update(textChunk("Done"));
      return "end_turn";
    };
    await service.initialize();
    expect(service.getStatus()).toMatchObject({
      phase: "ready",
      auth: { kind: "gemini", email: "person@example.com" },
    });
    expect(service.getStatus().providers).toContainEqual(
      expect.objectContaining({
        id: "gemini",
        state: "available",
        version: "1.5.28",
        account: "person@example.com",
      }),
    );
    expect(service.listModels().map((model) => model.id)).toEqual(
      expect.arrayContaining(["gemini:auto"]),
    );
    await store.getOrCreate("chief");
    await service.updateBot({ botId: "chief", model: "gemini:auto" });
    await service.sendMessage({ botId: "chief", text: "Plan the launch" });

    await waitFor(() => events.some((event) => event.type === "prompt"));
    const prompt = events.find((event) => event.type === "prompt");
    if (prompt?.type !== "prompt") throw new Error("Missing prompt event.");
    expect(prompt.questions[0]).toMatchObject({ question: "Which market?" });
    await service.respondToPrompt({
      requestId: prompt.requestId,
      answers: { "question-0": ["BR"] },
    });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "completed");

    expect(listed).toEqual(
      expect.arrayContaining([
        "openbot_browser__open",
        "openbot__list_agents",
        "openbot__send_message",
        "bastion_connections__call_connection_tool",
        "ask_user",
      ]),
    );
    expect(JSON.stringify(agents)).toContain("chief");
    expect(answer).toEqual({ content: [{ type: "text", text: "BR" }] });
    const conversation = await service.readConversation("chief");
    expect(conversation.messages.at(-1)).toMatchObject({ author: "assistant", text: "Done" });
    await expect(service.getUsage()).resolves.toEqual({
      limits: [expect.objectContaining({ provider: "gemini", state: "unavailable" })],
    });
  });

  it("shows Gemini's refusal of a signed-in account instead of ready, and checks it again", async () => {
    const gemini = fakeGemini();
    const retired =
      "This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products.";
    let refuse = true;
    gemini.agent.onPrompt = async (context) => {
      if (refuse) throw new RequestError(-32000, retired);
      await context.update(textChunk("Hello"));
      return "end_turn";
    };
    const { store, mailbox } = stores();
    service = memoryOffService(
      store,
      mailbox,
      fakeBrowser(),
      null,
      30_000,
      "gemini",
      gemini.options,
    );
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    const gemStatus = () => service?.getStatus().providers?.find((p) => p.id === "gemini");
    await service.initialize();
    expect(gemStatus()?.state).toBe("available");
    await store.getOrCreate("chief");
    await service.updateBot({ botId: "chief", model: "gemini:auto" });
    await service.sendMessage({ botId: "chief", text: "Hi" });
    await waitFor(() => gemStatus()?.state === "error");
    // The provider's own words, never a sign-in request for a signed-in account.
    expect(gemStatus()?.message).toContain(retired);
    expect(gemStatus()?.message).not.toContain("Authentication required");
    expect(gemStatus()?.account).toBe("person@example.com");
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "failed");
    // The conversation shows the same words.
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "error",
        botId: "chief",
        message: expect.stringContaining(retired),
      }),
    );

    // Checking again starts a new CLI process, which reads its sign-in afresh. The person asked
    // for it: it is not reported as a crash.
    refuse = false;
    await expect(service.checkProvider("gemini")).resolves.toMatchObject({ state: "available" });
    expect(gemini.clients).toHaveLength(2);
    expect(gemini.clients[0].running).toBe(false);
    expect(events.some((event) => event.type === "error" && event.code === "gemini_exited")).toBe(
      false,
    );
    expect(service.getStatus().phase).toBe("ready");

    // A completed turn after a refusal also restores it.
    refuse = true;
    await service.sendMessage({ botId: "chief", text: "Again" });
    await waitFor(() => gemStatus()?.state === "error");
    refuse = false;
    await service.sendMessage({ botId: "chief", text: "Once more" });
    await waitFor(() => gemStatus()?.state === "available");
  });

  it("keeps a refused Gemini running while another agent's turn is answering", async () => {
    const gemini = fakeGemini();
    const retired =
      "This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products.";
    let refuse = true;
    let started = false;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    gemini.agent.onPrompt = async (context) => {
      if (refuse) throw new RequestError(-32000, retired);
      started = true;
      await held;
      await context.update(textChunk("Hello"));
      return "end_turn";
    };
    const { store, mailbox } = stores();
    service = memoryOffService(
      store,
      mailbox,
      fakeBrowser(),
      null,
      30_000,
      "gemini",
      gemini.options,
    );
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    const gemStatus = () => service?.getStatus().providers?.find((p) => p.id === "gemini");
    await service.initialize();
    await store.getOrCreate("chief");
    await service.updateBot({ botId: "chief", model: "gemini:auto" });
    await store.getOrCreate("writer");
    await service.updateBot({ botId: "writer", model: "gemini:auto" });
    await service.sendMessage({ botId: "chief", text: "Hi" });
    await waitFor(() => gemStatus()?.state === "error");

    refuse = false;
    await service.sendMessage({ botId: "writer", text: "Draft it" });
    await waitFor(() => started);
    // The process serves the answering agent too: it is not cut, and the refusal stays shown.
    await expect(service.checkProvider("gemini")).resolves.toMatchObject({
      state: "error",
      message: expect.stringContaining(retired),
    });
    expect(gemini.clients).toHaveLength(1);
    expect(gemini.clients[0].running).toBe(true);
    expect(events.some((event) => event.type === "error" && event.code === "gemini_exited")).toBe(
      false,
    );

    release();
    await waitFor(() => service?.listQueue("writer").deliveries[0]?.status === "completed");
    await waitFor(() => gemStatus()?.state === "available");
    const conversation = await service.readConversation("writer");
    expect(conversation.messages.at(-1)).toMatchObject({ author: "assistant", text: "Hello" });
  });

  it("keeps a refused Gemini running while another agent's delivery is still opening its session", async () => {
    let holdOpen = false;
    let opening = false;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Reading the folder's MCP names happens while the session opens, before the turn is active.
    const gemini = fakeGemini({
      configuredMcpServerNames: async () => {
        if (holdOpen) {
          opening = true;
          await held;
        }
        return [];
      },
    });
    const retired =
      "This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products.";
    let refuse = true;
    gemini.agent.onPrompt = async (context) => {
      if (refuse) throw new RequestError(-32000, retired);
      await context.update(textChunk("Hello"));
      return "end_turn";
    };
    const { store, mailbox } = stores();
    service = memoryOffService(
      store,
      mailbox,
      fakeBrowser(),
      null,
      30_000,
      "gemini",
      gemini.options,
    );
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    const gemStatus = () => service?.getStatus().providers?.find((p) => p.id === "gemini");
    await service.initialize();
    await store.getOrCreate("chief");
    await service.updateBot({ botId: "chief", model: "gemini:auto" });
    await store.getOrCreate("writer");
    await service.updateBot({ botId: "writer", model: "gemini:auto" });
    await service.sendMessage({ botId: "chief", text: "Hi" });
    await waitFor(() => gemStatus()?.state === "error");

    refuse = false;
    holdOpen = true;
    await service.sendMessage({ botId: "writer", text: "Draft it" });
    await waitFor(() => opening);
    expect(gemini.clients[0].hasActiveTurn).toBe(false);
    await expect(service.checkProvider("gemini")).resolves.toMatchObject({ state: "error" });
    expect(gemini.clients).toHaveLength(1);
    expect(gemini.clients[0].running).toBe(true);

    release();
    await waitFor(() => {
      const status = service?.listQueue("writer").deliveries[0]?.status;
      return status === "completed" || status === "failed";
    });
    expect(service.listQueue("writer").deliveries[0]?.status).toBe("completed");
    expect(events.some((event) => event.type === "error" && event.code === "gemini_exited")).toBe(
      false,
    );
    await waitFor(() => gemStatus()?.state === "available");
  });

  it("delegates research from a Gemini agent to a Gemini research child", async () => {
    const PAGE = "https://fornecedor-a.example/precos";
    const gemini = fakeGemini();
    const { store, mailbox } = stores();
    const agent = memoryOffService(store, mailbox, fakeBrowser(), null, 30_000, "gemini", {
      ...gemini.options,
    });
    service = agent;
    const researchStore = new ResearchStore(join(root, "user-data"));
    await researchStore.load();
    const research = new ResearchService(researchStore, {
      ...agent.researchPorts(),
      readPage: async ({ url }) => ({ text: "Preço de R$ 12,00 por caixa.", title: url }),
      capturePage: async ({ runId }) => ({ path: join(root, `${runId}.png`) }),
    });
    let childTools: string[] = [];
    let receipt: unknown;
    let parentSession: string | null = null;
    gemini.agent.onPrompt = async (context) => {
      parentSession ??= context.sessionId;
      if (context.sessionId === parentSession) {
        if (!context.text.includes("Pesquise")) return "end_turn";
        receipt = await context.callTool("openbot__research", {
          question: "Quanto custa a caixa?",
          urls: [PAGE],
          route: "ephemeral",
          reason: "simples",
        });
        await context.update(textChunk("Delegated."));
        return "end_turn";
      }
      // The research child.
      childTools = ((await context.listTools()) as { tools: Array<{ name: string }> }).tools.map(
        (tool) => tool.name,
      );
      await context.callTool("openbot_research__read_page", { url: PAGE });
      await context.callTool("openbot_research__submit_result", {
        summary: "A caixa custa R$ 12,00.",
        findings: [{ claim: "Custa R$ 12,00", url: PAGE, quote: "Preço de R$ 12,00 por caixa" }],
      });
      await context.update(textChunk("CHILD-ONLY"));
      return "end_turn";
    };
    try {
      agent.attachResearch(research, new ResearchConversations(null, research, { throttleMs: 1 }));
      await agent.initialize();
      await store.getOrCreate("chief");
      await agent.updateBot({ botId: "chief", model: "gemini:auto" });
      await agent.sendMessage({ botId: "chief", text: `Pesquise o preço em ${PAGE}` });
      await waitFor(() => Boolean(research.board().runs[0]?.deliveredMessageId));
      expect(JSON.stringify(receipt)).toContain("running");
      expect(research.board().runs[0]).toMatchObject({
        status: "completed",
        provider: "gemini",
        model: "gemini:auto",
      });
      expect(childTools).toEqual(
        expect.arrayContaining(["openbot_research__read_page", "openbot_research__submit_result"]),
      );
      expect(childTools).not.toContain("ask_user");
      expect(childTools.some((name) => name.startsWith("openbot__"))).toBe(false);
      // The ephemeral child session is closed; the agent keeps its own.
      const childId = research.board().runs[0]?.childThreadId;
      await waitFor(() =>
        gemini.agent.requests.some(
          (request) =>
            request.method === "session/close" &&
            (request.params as { sessionId: string }).sessionId === childId,
        ),
      );
      const conversation = await agent.readConversation("chief");
      expect(JSON.stringify(conversation)).not.toContain("CHILD-ONLY");
    } finally {
      await research.stop();
    }
  });

  it("settles a delivery cut off by a dying Gemini CLI as interrupted, without resending it", async () => {
    const gemini = fakeGemini();
    const { store, mailbox } = stores();
    service = memoryOffService(
      store,
      mailbox,
      fakeBrowser(),
      null,
      30_000,
      "gemini",
      gemini.options,
    );
    gemini.agent.onPrompt = async (context) => {
      await context.update(textChunk("Finished before the crash."));
      // The answer is recorded, but the CLI dies before it reports the end of the turn.
      return new Promise(() => undefined);
    };
    await service.initialize();
    await store.getOrCreate("chief");
    await service.updateBot({ botId: "chief", model: "gemini:auto" });
    await service.sendMessage({ botId: "chief", text: "Long task" });
    await waitFor(() =>
      gemini.agent.requests.some((request) => request.method === "session/prompt"),
    );
    gemini.agent.kill();
    await waitFor(() => gemini.clients.length === 2 && gemini.clients[1]?.running);
    await waitFor(() => {
      const status = service?.listQueue("chief").deliveries[0]?.status;
      return status !== undefined && !["queued", "starting", "running"].includes(status);
    });
    // It never reported its end, so it was not finished: interrupted, even though it had text.
    expect(service?.listQueue("chief").deliveries[0]).toMatchObject({ status: "interrupted" });
    // Recovered from session/load; the prompt was never sent again.
    expect(gemini.agent.requests.some((request) => request.method === "session/load")).toBe(true);
    expect(
      gemini.agent.requests.filter((request) => request.method === "session/prompt"),
    ).toHaveLength(1);
  });

  /** A message whose CLI died in the middle of its turn, once the restarted CLI is there. */
  async function cutOffByDyingCli() {
    const gemini = fakeGemini();
    const { store, mailbox } = stores();
    const started = memoryOffService(
      store,
      mailbox,
      fakeBrowser(),
      null,
      30_000,
      "gemini",
      gemini.options,
    );
    service = started;
    gemini.agent.onPrompt = async (context) => {
      await context.update(textChunk("Finished before the crash."));
      return new Promise(() => undefined);
    };
    await started.initialize();
    await store.getOrCreate("chief");
    await started.updateBot({ botId: "chief", model: "gemini:auto" });
    await started.sendMessage({ botId: "chief", text: "Long task" });
    await waitFor(() =>
      gemini.agent.requests.some((request) => request.method === "session/prompt"),
    );
    return { gemini, mailbox, started };
  }

  it("writes nothing after a stop that comes while the end of a cut-off delivery is recorded", async () => {
    const { gemini, mailbox, started } = await cutOffByDyingCli();
    const markTerminal = mailbox.markTerminal.bind(mailbox);
    // The change is seen at once and its writing ends late, as on a slow disk.
    mailbox.markTerminal = async (...args: Parameters<typeof markTerminal>) => {
      await markTerminal(...args);
      await new Promise((resolve) => setTimeout(resolve, 150));
    };
    const upsert = vi.spyOn(ConversationLogStore.prototype, "upsert");
    gemini.agent.kill();
    await waitFor(() => started.listQueue("chief").deliveries[0]?.status === "interrupted");
    await started.stop();
    const written = upsert.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(upsert.mock.calls.length).toBe(written);
    upsert.mockRestore();
  });

  it("leaves a cut-off delivery to the next start when the stop comes before it was read", async () => {
    const { gemini, mailbox, started } = await cutOffByDyingCli();
    const results = vi.fn();
    started.setTurnResultListener(results);
    const request = AcpAgentClient.prototype.request;
    let cutOff: (() => void) | null = null;
    const reading = vi.spyOn(AcpAgentClient.prototype, "request").mockImplementation(function (
      this: AcpAgentClient,
      ...args
    ) {
      if (args[0] !== "thread/read") return request.apply(this, args);
      return new Promise<never>((_resolve, reject) => {
        cutOff = () => reject(new Error("Gemini stopped."));
      });
    });
    gemini.agent.kill();
    await waitFor(() => cutOff !== null);
    // A reading that did not answer does not hold the stop, and once cut off settles nothing.
    await started.stop();
    (cutOff as unknown as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 50));
    reading.mockRestore();
    expect(mailbox.unresolvedDeliveries()).toHaveLength(1);
    expect(results).not.toHaveBeenCalled();
  });

  it("removes a deleted agent's Gemini turn ledger", async () => {
    const gemini = fakeGemini();
    const { store, mailbox } = stores();
    service = memoryOffService(
      store,
      mailbox,
      fakeBrowser(),
      null,
      30_000,
      "gemini",
      gemini.options,
    );
    await service.initialize();
    await store.getOrCreate("scout");
    await service.updateBot({ botId: "scout", model: "gemini:auto" });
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
