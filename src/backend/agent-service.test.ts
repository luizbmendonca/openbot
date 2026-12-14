// @vitest-environment node

import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent, ConnectionSetupSnapshot } from "../shared/ipc";
import { AgentService, type TurnResult } from "./agent-service";
import { BotStore } from "./bot-store";
import type { BrowserHost } from "./browser-host";
import { MailboxStore } from "./mailbox-store";
import { ResearchConversations } from "./research-conversations";
import { ResearchService } from "./research-service";
import { ResearchStore } from "./research-store";

let root: string;
let logPath: string;
let service: AgentService | null = null;
const originalCodexPath = process.env.OPENBOT_CODEX_PATH;
const originalClaudePath = process.env.OPENBOT_CLAUDE_PATH;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-agent-test-"));
  logPath = join(root, "protocol.jsonl");
  process.env.OPENBOT_FAKE_CODEX_LOG = logPath;
  process.env.OPENBOT_CODEX_PATH = await createFakeCodex(root);
  process.env.OPENBOT_CLAUDE_PATH = join(root, "missing-claude");
});

afterEach(async () => {
  await service?.stop();
  service = null;
  if (originalCodexPath === undefined) delete process.env.OPENBOT_CODEX_PATH;
  else process.env.OPENBOT_CODEX_PATH = originalCodexPath;
  if (originalClaudePath === undefined) delete process.env.OPENBOT_CLAUDE_PATH;
  else process.env.OPENBOT_CLAUDE_PATH = originalClaudePath;
  delete process.env.OPENBOT_FAKE_CODEX_LOG;
  delete process.env.OPENBOT_FAKE_AGENT_TOOL;
  delete process.env.OPENBOT_FAKE_AGENT_TOOL_PATHS;
  delete process.env.OPENBOT_FAKE_THREAD_READ_DELAY;
  delete process.env.OPENBOT_FAKE_AUTO_COMPLETE;
  delete process.env.OPENBOT_FAKE_TURN_STATUS;
  delete process.env.OPENBOT_FAKE_EXTERNAL_TURN_MS;
  delete process.env.OPENBOT_FAKE_CONTEXT_USAGE;
  delete process.env.OPENBOT_FAKE_COMPACTION_ERROR;
  delete process.env.OPENBOT_FAKE_ARCHIVED_THREAD;
  delete process.env.OPENBOT_FAKE_TURN_START_RESPONSE_DELAY;
  delete process.env.OPENBOT_FAKE_WARNING;
  delete process.env.OPENBOT_FAKE_MCP_SERVERS;
  delete process.env.OPENBOT_FAKE_MCP_CALL;
  delete process.env.OPENBOT_FAKE_DYNAMIC_CALL;
  delete process.env.OPENBOT_FAKE_SETUP_TOOL;
  delete process.env.OPENBOT_FAKE_SETUP_PROPOSAL;
  delete process.env.OPENBOT_FAKE_RESEARCH;
  delete process.env.OPENBOT_FAKE_RESEARCH_CALLS;
  delete process.env.OPENBOT_FAKE_RESEARCH_LATE_SUBMIT;
  delete process.env.OPENBOT_FAKE_RESEARCH_EARLY_WARNING;
  delete process.env.OPENBOT_FAKE_THREAD_MCP_SERVERS;
  await rm(root, { recursive: true, force: true });
});

describe.sequential("AgentService", () => {
  it("does not surface the skills context-budget notice as an agent error", async () => {
    process.env.OPENBOT_FAKE_WARNING =
      "Skill descriptions were shortened to fit the skills context budget.";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    await service.initialize();

    await service.sendMessage({ botId: "chief", text: "First task" });
    await waitFor(() => events.some((event) => event.type === "turn-started"));

    expect(events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "error",
          message: expect.stringContaining("Skill descriptions were shortened"),
        }),
      ]),
    );
  });

  it("creates independent full-access threads with browser and OpenBot tools", async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser(), () => ({
      screenRecording: true,
      accessibility: true,
    }));
    await service.initialize();

    expect(service.getStatus()).toMatchObject({
      phase: "ready",
      auth: { kind: "chatgpt", email: "codex@example.com" },
      providers: [
        {
          id: "codex",
          state: "available",
          version: "0.144.1",
          email: "codex@example.com",
        },
        { id: "claude", state: "not-installed", version: null },
      ],
      capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
    });
    await expect(service.getUsage()).resolves.toMatchObject({
      limits: [
        {
          id: "codex",
          primary: { usedPercent: 25, windowDurationMins: 300 },
          secondary: { usedPercent: 40, windowDurationMins: 10_080 },
        },
      ],
    });
    await service.sendMessage({ botId: "chief", text: "First task" });
    await service.sendMessage({ botId: "sales-outbound", text: "Second task" });
    await waitFor(
      async () =>
        (await protocolMessages()).filter((item) => item.method === "turn/start").length === 2,
    );

    const requests = await protocolMessages();
    const starts = requests.filter((message) => message.method === "thread/start");
    expect(starts).toHaveLength(2);
    for (const start of starts) {
      const params = start.params as Record<string, unknown>;
      expect(params).toMatchObject({
        model: "gpt-5.6-luna",
        approvalPolicy: "never",
        sandbox: "danger-full-access",
        ephemeral: false,
        serviceName: "openbot",
      });
      expect(params.dynamicTools).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "namespace", name: "openbot_browser" }),
          expect.objectContaining({ type: "namespace", name: "openbot" }),
        ]),
      );
    }
    for (const turn of requests.filter((message) => message.method === "turn/start")) {
      expect(turn.params).toMatchObject({ model: "gpt-5.6-luna", effort: "medium" });
    }
    expect((await store.getOrCreate("chief")).threadId).not.toBe(
      (await store.getOrCreate("sales-outbound")).threadId,
    );
  });

  it("updates the active account and new-agent defaults with the preferred provider", async () => {
    process.env.OPENBOT_CLAUDE_PATH = await createFakeClaude(root);
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser(), null, 30_000, "claude");

    await service.initialize();

    expect(service.getStatus()).toMatchObject({
      phase: "ready",
      auth: { kind: "claude", email: "claude@example.com" },
      providers: [
        {
          id: "codex",
          state: "available",
          version: "0.144.1",
          email: "codex@example.com",
        },
        {
          id: "claude",
          state: "available",
          version: "2.1.231",
          email: "claude@example.com",
        },
      ],
    });
    await service.setPreferredProvider("codex");
    expect(service.getStatus()).toMatchObject({
      auth: { kind: "chatgpt", email: "codex@example.com" },
      cliVersion: "0.144.1",
    });
    await expect(service.createBot()).resolves.toMatchObject({
      model: "gpt-5.6-luna",
      reasoningEffort: "medium",
    });
  });

  it("keeps the agent model and thread when a lazy provider cannot start", async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await store.getOrCreate("chief");
    await store.setThreadId("chief", "thread-codex");

    await expect(service.updateBot({ botId: "chief", model: "claude-sonnet-5" })).rejects.toThrow(
      "Claude CLI was not found",
    );
    expect(service.listBots().find((bot) => bot.id === "chief")).toMatchObject({
      model: "gpt-5.6-luna",
      threadId: "thread-codex",
    });
  });

  it("starts the second provider when an agent selects its model", async () => {
    process.env.OPENBOT_CLAUDE_PATH = await createFakeClaude(root);
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await store.getOrCreate("chief");

    await expect(
      service.updateBot({ botId: "chief", model: "claude-sonnet-5", reasoningEffort: "high" }),
    ).resolves.toMatchObject({ model: "claude-sonnet-5", reasoningEffort: "high" });
    expect(service.getStatus().providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "codex", state: "available" }),
        expect.objectContaining({ id: "claude", state: "available" }),
      ]),
    );
  });

  it("starts a new thread with the persisted onboarding remit", async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await store.getOrCreate("chief");
    await service.updateBot({
      botId: "chief",
      role: "Research & writing",
      description: "Researches topics and turns findings into clear writing.",
    });

    await service.sendMessage({
      botId: "chief",
      text: "Focus on research and writing.",
    });
    await waitFor(async () =>
      (await protocolMessages()).some((message) => message.method === "thread/start"),
    );

    const start = (await protocolMessages()).find((message) => message.method === "thread/start");
    const instructions = String(
      (start?.params as Record<string, unknown> | undefined)?.developerInstructions ?? "",
    );
    expect(instructions).toContain('"title": "Research & writing"');
    expect(instructions).toContain(
      '"description": "Researches topics and turns findings into clear writing."',
    );
    expect(instructions).toContain("standing remit");
  });

  it("queues FIFO instead of steering and pause/resume controls draining", async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    await service.initialize();

    await service.sendMessage({ botId: "chief", text: "Start" });
    await waitFor(() => events.some((event) => event.type === "turn-started"));
    const active = events.find((event) => event.type === "turn-started");
    if (active?.type !== "turn-started") throw new Error("Turn did not start.");
    await service.sendMessage({ botId: "chief", text: "Run after the first task" });

    let queue = service.listQueue("chief");
    expect(queue.deliveries.map((item) => item.status)).toEqual(["running", "queued"]);
    expect((await protocolMessages()).some((message) => message.method === "turn/steer")).toBe(
      false,
    );

    await service.interrupt("chief", active.turnId);
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "interrupted");
    queue = service.listQueue("chief");
    expect(queue.paused).toBe(true);
    expect(queue.deliveries[1]?.status).toBe("queued");

    await service.setQueuePaused("chief", false);
    await waitFor(
      async () =>
        (await protocolMessages()).filter((item) => item.method === "turn/start").length === 2,
    );
    // The start request is logged before its response marks the delivery running.
    await waitFor(() => service?.listQueue("chief").deliveries[1]?.status === "running");
    expect(service.listQueue("chief").deliveries[1]?.status).toBe("running");

    const conversationSignatures = events
      .filter((event) => event.type === "conversation" && event.snapshot.botId === "chief")
      .map((event) =>
        event.type === "conversation"
          ? JSON.stringify({
              threadId: event.snapshot.threadId,
              activeTurnId: event.snapshot.activeTurnId,
              messages: event.snapshot.messages,
            })
          : "",
      );
    for (let index = 1; index < conversationSignatures.length; index += 1) {
      expect(conversationSignatures[index]).not.toBe(conversationSignatures[index - 1]);
    }
  });

  it("does not spin while a queued message waits for a turn without a running delivery", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "DONE";
    process.env.OPENBOT_FAKE_EXTERNAL_TURN_MS = "300";
    const { store, mailbox } = stores();
    const nextQueued = mailbox.nextQueued.bind(mailbox);
    let lookups = 0;
    let measuring = false;
    // A spinning drain starves timers and I/O; cap lookups so a regression fails instead of hanging.
    mailbox.nextQueued = (botId) => {
      if (measuring) lookups += 1;
      return lookups > 500 ? null : nextQueued(botId);
    };
    service = new AgentService(store, mailbox, fakeBrowser());
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    await service.initialize();

    await service.sendMessage({ botId: "chief", text: "First task" });
    await waitFor(
      () =>
        service?.listQueue("chief").deliveries[0]?.status === "completed" &&
        events.some((event) => event.type === "turn-started" && event.turnId === "external-turn"),
    );
    measuring = true;
    await service.sendMessage({ botId: "chief", text: "Routine delivery while busy" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    measuring = false;

    expect(lookups).toBeLessThan(10);
    expect(service.listQueue("chief").deliveries[1]?.status).toBe("queued");

    await waitFor(() => service?.listQueue("chief").deliveries[1]?.status === "completed");
    expect(
      (await protocolMessages()).filter((message) => message.method === "turn/start"),
    ).toHaveLength(2);
  });

  it("waits for active queue drains before shutdown completes", async () => {
    process.env.OPENBOT_FAKE_TURN_START_RESPONSE_DELAY = "2000";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();

    await service.sendMessage({ botId: "chief", text: "Stop during startup" });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "starting");
    await service.stop();

    expect(["failed", "interrupted"]).toContain(service.listQueue("chief").deliveries[0]?.status);
  });

  it("compacts a pressured agent context before draining its next queued message", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "DONE";
    process.env.OPENBOT_FAKE_CONTEXT_USAGE = "82000";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    await service.initialize();

    await service.sendMessage({ botId: "chief", text: "First large task" });
    await service.sendMessage({ botId: "chief", text: "Run after compaction" });
    await waitFor(async () => {
      const messages = await protocolMessages();
      return messages.filter((message) => message.method === "turn/start").length === 2;
    });

    const lifecycle = (await protocolMessages())
      .filter((message) => ["turn/start", "thread/compact/start"].includes(String(message.method)))
      .map((message) => message.method);
    expect(lifecycle.slice(0, 3)).toEqual(["turn/start", "thread/compact/start", "turn/start"]);
    expect(lifecycle.filter((method) => method === "thread/compact/start")).toHaveLength(1);
    expect(events.filter((event) => event.type === "turn-started")).toHaveLength(2);
  });

  it("does not compact context below the safety threshold", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "DONE";
    process.env.OPENBOT_FAKE_CONTEXT_USAGE = "79000";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "Normal task" });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "completed");

    expect(
      (await protocolMessages()).some((message) => message.method === "thread/compact/start"),
    ).toBe(false);
  });

  it("continues queued work when context compaction is unavailable", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "DONE";
    process.env.OPENBOT_FAKE_CONTEXT_USAGE = "82000";
    process.env.OPENBOT_FAKE_COMPACTION_ERROR = "1";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    await service.initialize();

    await service.sendMessage({ botId: "chief", text: "First task" });
    await service.sendMessage({ botId: "chief", text: "Must still run" });
    await waitFor(async () => {
      const messages = await protocolMessages();
      return messages.filter((message) => message.method === "turn/start").length === 2;
    });

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "error", code: "context_compaction_failed" }),
      ]),
    );
  });

  it("fans out an idempotent agent tool message with referenced files", async () => {
    process.env.OPENBOT_FAKE_AGENT_TOOL = "1";
    const notePath = join(root, "generated-note.txt");
    const imagePath = join(root, "generated-image.png");
    await Promise.all([
      writeFile(notePath, "OPENBOT_SHARED_FILE_OK\n"),
      writeFile(imagePath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    ]);
    process.env.OPENBOT_FAKE_AGENT_TOOL_PATHS = JSON.stringify([notePath, imagePath]);
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await Promise.all([store.getOrCreate("sales-outbound"), store.getOrCreate("inbox-manager")]);
    await service.sendMessage({ botId: "chief", text: "Coordinate the team" });

    await waitFor(async () => {
      const messages = await protocolMessages();
      return messages.some((message) => message.id === "agent-tool-1" && message.result);
    });
    await waitFor(() => service?.listQueue("sales-outbound").deliveries.length === 1);
    await waitFor(() => service?.listQueue("inbox-manager").deliveries.length === 1);

    const sales = service.listQueue("sales-outbound").deliveries[0];
    const inbox = service.listQueue("inbox-manager").deliveries[0];
    expect(sales.messageId).toBe(inbox.messageId);
    expect(sales.sender).toEqual({ kind: "bot", botId: "chief" });
    expect(sales.text).toBe("Please prepare your reports.");
    expect(sales.attachments.map((item) => item.name)).toEqual([
      "generated-note.txt",
      "generated-image.png",
    ]);
    const managedNote = await mailbox.resolveAttachment(sales.attachments[0]?.id ?? "");
    const managedImage = await mailbox.resolveAttachment(sales.attachments[1]?.id ?? "");
    expect(managedNote?.path).not.toBe(notePath);
    expect(managedImage?.path).not.toBe(imagePath);
    await expect(readFile(managedNote?.path ?? "", "utf8")).resolves.toBe(
      "OPENBOT_SHARED_FILE_OK\n",
    );

    const chiefMessages = (await service.readConversation("chief")).messages;
    expect(chiefMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ exchange: expect.objectContaining({ direction: "outgoing" }) }),
      ]),
    );
    expect(
      chiefMessages.findIndex((message) => message.exchange?.direction === "outgoing"),
    ).toBeLessThan(chiefMessages.findIndex((message) => message.author === "assistant"));
    await waitFor(async () =>
      (await service?.readConversation("sales-outbound"))?.messages.some(
        (message) => message.exchange?.direction === "incoming",
      ),
    );
    expect((await service.readConversation("sales-outbound")).messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          senderBotId: "chief",
          exchange: expect.objectContaining({ direction: "incoming" }),
        }),
      ]),
    );

    const findSalesStart = async () =>
      (await protocolMessages()).find(
        (message) =>
          message.method === "turn/start" &&
          String((message.params as Record<string, unknown>).cwd).endsWith("/sales-outbound"),
      );
    // The incoming exchange is recorded before the delivery's turn/start reaches Codex.
    await waitFor(async () => Boolean(await findSalesStart()));
    const salesStart = await findSalesStart();
    const salesInput = (salesStart?.params as Record<string, unknown> | undefined)?.input as
      | Array<Record<string, unknown>>
      | undefined;
    expect(salesInput?.[0]?.text).toContain(
      "After completing the request, send a concise result back to Chief",
    );
    expect(salesInput?.[0]?.text).toContain(`replyToMessageId "${sales.messageId}"`);
    expect(salesInput).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "mention",
          name: "generated-note.txt",
          path: expect.stringContaining("generated-note.txt"),
        }),
        expect.objectContaining({
          type: "localImage",
          path: expect.stringContaining("generated-image.png"),
        }),
      ]),
    );
  });

  it("reliably relays a completed teammate result back through a reply chain without loops", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "AUTO_WEATHER_RESULT";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();

    const rootMessage = await mailbox.enqueue({
      sender: { kind: "bot", botId: "chief" },
      recipientBotIds: ["sales-outbound"],
      text: "Check the weather.",
    });
    const clarification = await mailbox.enqueue({
      sender: { kind: "bot", botId: "sales-outbound" },
      recipientBotIds: ["chief"],
      text: "Which city?",
      replyToMessageId: rootMessage.messageId,
    });
    const location = await mailbox.enqueue({
      sender: { kind: "bot", botId: "chief" },
      recipientBotIds: ["sales-outbound"],
      text: "Kraków.",
      replyToMessageId: clarification.messageId,
    });

    await service.setQueuePaused("sales-outbound", false);
    await waitFor(() =>
      service
        ?.listQueue("chief")
        .deliveries.some(
          (delivery) =>
            delivery.sender.kind === "bot" &&
            delivery.sender.botId === "sales-outbound" &&
            delivery.replyToMessageId === location.messageId,
        ),
    );
    await waitFor(() =>
      (service?.listQueue("chief").deliveries ?? []).every(
        (delivery) => delivery.status === "completed",
      ),
    );

    expect(await service.readConversation("chief")).toMatchObject({
      messages: expect.arrayContaining([
        expect.objectContaining({
          author: "agent",
          senderBotId: "sales-outbound",
          text: "AUTO_WEATHER_RESULT",
          replyToMessageId: location.messageId,
        }),
      ]),
    });
    expect(service.listQueue("sales-outbound").deliveries).toHaveLength(2);
    expect(service.listQueue("chief").deliveries).toHaveLength(2);
  });

  it("merges a late thread read with a newer active stream", async () => {
    process.env.OPENBOT_FAKE_THREAD_READ_DELAY = "80";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "First turn" });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "running");
    const firstTurnId = service.listQueue("chief").deliveries[0]?.turnId;
    if (!firstTurnId) throw new Error("First turn did not start.");
    await service.interrupt("chief", firstTurnId);
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "interrupted");
    await service.setQueuePaused("chief", false);

    const readsBefore = (await protocolMessages()).filter(
      (message) => message.method === "thread/read",
    ).length;
    const refresh = service.readConversation("chief");
    await waitFor(
      async () =>
        (await protocolMessages()).filter((message) => message.method === "thread/read").length >
        readsBefore,
    );
    await service.sendMessage({ botId: "chief", text: "New live turn" });
    await waitFor(() => service?.listQueue("chief").deliveries[1]?.status === "running");

    const snapshot = await refresh;
    expect(snapshot.activeTurnId).toBe(service.listQueue("chief").deliveries[1]?.turnId);
    expect(snapshot.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: "Streaming", status: "streaming" })]),
    );
  });

  it("does not fail or replay a turn whose start response times out after lifecycle events", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Finished despite the late response";
    process.env.OPENBOT_FAKE_TURN_START_RESPONSE_DELAY = "2000";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser(), null, 1000);
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    await service.initialize();

    await service.sendMessage({ botId: "chief", text: "Run exactly once" });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "completed");
    await waitFor(() =>
      events.some((event) => event.type === "error" && event.code === "delivery_start_unconfirmed"),
    );

    expect(service.listQueue("chief").deliveries[0]).toMatchObject({
      status: "completed",
      error: null,
    });
    expect(
      (await protocolMessages()).filter((message) => message.method === "turn/start"),
    ).toHaveLength(1);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "error", code: "delivery_start_unconfirmed" }),
    );
  });

  it("resumes stored threads and does not replay an uncertain running delivery", async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "Remember this" });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "running");
    const threadId = (await store.getOrCreate("chief")).threadId;
    await service.stop();

    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    expect(service.listQueue("chief").deliveries[0]?.status).toBe("interrupted");
    await service.sendMessage({ botId: "chief", text: "Continue" });
    await waitFor(async () =>
      (await protocolMessages()).some((message) => message.method === "thread/resume"),
    );
    const resume = (await protocolMessages()).find((message) => message.method === "thread/resume");
    expect(resume?.params).toMatchObject({
      dynamicTools: expect.arrayContaining([
        expect.objectContaining({ type: "namespace", name: "openbot_browser" }),
        expect.objectContaining({ type: "namespace", name: "openbot" }),
      ]),
    });
    expect((await store.getOrCreate("chief")).threadId).toBe(threadId);
  });

  it("unarchives a stored Codex thread and resumes the queued delivery", async () => {
    process.env.OPENBOT_FAKE_ARCHIVED_THREAD = "1";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "Remember this" });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "running");
    const threadId = (await store.getOrCreate("chief")).threadId;
    await service.stop();

    service = new AgentService(store, mailbox, fakeBrowser());
    service.on("event", (event) => events.push(event));
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "Continue" });
    await waitFor(() => service?.listQueue("chief").deliveries[1]?.status === "running");

    const requests = await protocolMessages();
    expect(requests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "thread/unarchive", params: { threadId } }),
      ]),
    );
    expect(
      requests.filter(
        (message) =>
          message.method === "thread/resume" &&
          (message.params as Record<string, unknown>).threadId === threadId,
      ),
    ).toHaveLength(2);
    expect(events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "error",
          message: expect.stringContaining("is archived"),
        }),
      ]),
    );
  });

  it("deletes idle bots and refuses to orphan active work", async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();

    await store.getOrCreate("sales-outbound");
    await service.deleteBot("sales-outbound");
    expect(service.listBots().some((bot) => bot.id === "sales-outbound")).toBe(false);

    await service.sendMessage({ botId: "chief", text: "Keep working" });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "running");
    await expect(service.deleteBot("chief")).rejects.toThrow(
      "Stop the agent and cancel its queued messages before deleting it.",
    );
    expect(service.listBots().some((bot) => bot.id === "chief")).toBe(true);
  });
});

describe.sequential("AgentService routine messages", () => {
  it("queues a routine message once per key without a ready provider", async () => {
    const { store, mailbox } = stores();
    await store.initialize();
    await mailbox.initialize();
    await store.getOrCreate("chief");
    service = new AgentService(store, mailbox, fakeBrowser());

    const input = {
      botId: "chief",
      text: "Routine ROUTINE-SYNTH-9",
      idempotencyKey: "routine.r.o",
    };
    const first = await service.enqueueRoutineMessage(input);
    const again = await service.enqueueRoutineMessage(input);

    expect(again.messageId).toBe(first.messageId);
    expect(mailbox.findByIdempotencyKey("routine.r.o")).toBe(first.messageId);
    expect(service.listQueue("chief").deliveries).toHaveLength(1);
    expect(service.listQueue("chief").deliveries[0]).toMatchObject({ status: "queued" });
  });

  it("returns the queued message even when refreshing the agent view fails", async () => {
    const { store, mailbox } = stores();
    await store.initialize();
    await mailbox.initialize();
    await store.getOrCreate("chief");
    service = new AgentService(store, mailbox, fakeBrowser());
    store.updatePreview = async () => {
      throw new Error("Preview disk full.");
    };
    const error = console.error;
    console.error = () => undefined;
    try {
      const receipt = await service.enqueueRoutineMessage({
        botId: "chief",
        text: "Routine ROUTINE-SYNTH-10",
        idempotencyKey: "routine.r.preview",
      });
      expect(mailbox.findByIdempotencyKey("routine.r.preview")).toBe(receipt.messageId);
    } finally {
      console.error = error;
    }
  });

  it("does not resurrect a deleted agent", async () => {
    const { store, mailbox } = stores();
    await store.initialize();
    await mailbox.initialize();
    await store.getOrCreate("sales-outbound");
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.deleteBot("sales-outbound");

    await expect(
      service.enqueueRoutineMessage({
        botId: "sales-outbound",
        text: "Routine",
        idempotencyKey: "routine.r.deleted",
      }),
    ).rejects.toThrow("no longer exists");
    expect(store.list().some((bot) => bot.id === "sales-outbound")).toBe(false);
    expect(mailbox.findByIdempotencyKey("routine.r.deleted")).toBeNull();
  });

  it("reports a completed routine turn's final reply to the turn result listener once", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "ROUTINE_RESULT_TEXT";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const results: TurnResult[] = [];
    service.setTurnResultListener((result) => {
      results.push(result);
    });
    await service.initialize();
    await store.getOrCreate("chief");

    const receipt = await service.enqueueRoutineMessage({
      botId: "chief",
      text: "Routine ROUTINE-SYNTH-11",
      idempotencyKey: "routine.r.email",
    });
    await waitFor(() => results.length > 0);
    const delivery = mailbox.deliveryForMessage(receipt.messageId);
    expect(delivery).toMatchObject({ status: "completed", messageId: receipt.messageId });
    expect(mailbox.idempotencyKeyFor(receipt.messageId)).toBe("routine.r.email");
    expect(results).toEqual([
      {
        botId: "chief",
        turnId: delivery?.turnId,
        mailboxMessageId: receipt.messageId,
        idempotencyKey: "routine.r.email",
        terminal: "completed",
        text: "ROUTINE_RESULT_TEXT",
        replyMessageId: `message-${delivery?.turnId}`,
      },
    ]);

    const turnId = delivery?.turnId ?? "";
    expect(await service.turnReply("chief", turnId)).toEqual({
      messageId: `message-${turnId}`,
      text: "ROUTINE_RESULT_TEXT",
    });
    expect(await service.turnReply("chief", "missing-turn")).toBeNull();
    expect(await service.turnReply("nobody", turnId)).toBeNull();
    expect(await service.assistantReply("chief", `message-${turnId}`)).toEqual({
      text: "ROUTINE_RESULT_TEXT",
      turnId,
    });
    // The user's own message, an unknown message and an unknown agent have no reply to send.
    expect(await service.assistantReply("chief", delivery?.id ?? "")).toBeNull();
    expect(await service.assistantReply("chief", "missing")).toBeNull();
    expect(await service.assistantReply("nobody", `message-${turnId}`)).toBeNull();
    expect(results).toHaveLength(1);
  });

  it("does not wait for a slow turn result listener before the next delivery", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "ROUTINE_RESULT_TEXT";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const results: TurnResult[] = [];
    const completed: string[] = [];
    // An email send that never ends (SMTP hanging) must not hold the agent.
    service.setTurnResultListener((result) => {
      results.push(result);
      return new Promise<void>(() => undefined);
    });
    service.on("event", (event: AgentEvent) => {
      if (event.type === "turn-completed") completed.push(event.turnId);
    });
    await service.initialize();
    await store.getOrCreate("chief");

    const first = await service.enqueueRoutineMessage({
      botId: "chief",
      text: "Routine ROUTINE-SYNTH-13",
      idempotencyKey: "routine.r.slow1",
    });
    const second = await service.enqueueRoutineMessage({
      botId: "chief",
      text: "Routine ROUTINE-SYNTH-14",
      idempotencyKey: "routine.r.slow2",
    });
    await waitFor(() => results.length === 2 && completed.length === 2);
    expect(results.map((result) => result.mailboxMessageId)).toEqual([
      first.messageId,
      second.messageId,
    ]);
    expect(mailbox.deliveryForMessage(second.messageId)?.status).toBe("completed");
  });

  it("reports a failed turn without text, even when it streamed a reply", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "PARTIAL_TEXT";
    process.env.OPENBOT_FAKE_TURN_STATUS = "failed";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const results: TurnResult[] = [];
    service.setTurnResultListener((result) => {
      results.push(result);
    });
    await service.initialize();

    const receipt = await service.sendMessage({ botId: "chief", text: "Will fail" });
    await waitFor(() => results.length > 0);
    const delivery = mailbox.deliveryForMessage(receipt.messageId);
    expect(delivery?.status).toBe("failed");
    expect(results).toEqual([
      {
        botId: "chief",
        turnId: delivery?.turnId,
        mailboxMessageId: receipt.messageId,
        idempotencyKey: null,
        terminal: "failed",
        text: null,
        replyMessageId: null,
      },
    ]);
    expect(await service.assistantReply("chief", `message-${delivery?.turnId ?? ""}`)).toBeNull();
    expect(await service.turnReply("chief", delivery?.turnId ?? "")).toBeNull();
  });

  it("reports interrupted and cancelled deliveries, and a listener failure changes nothing", async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const results: TurnResult[] = [];
    service.setTurnResultListener((result) => {
      results.push(result);
      throw new Error("synthetic listener failure");
    });
    const error = console.error;
    console.error = () => undefined;
    try {
      await service.initialize();
      const first = await service.sendMessage({ botId: "chief", text: "Start" });
      await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "running");
      const second = await service.sendMessage({ botId: "chief", text: "Never runs" });
      const running = mailbox.deliveryForMessage(first.messageId);
      await service.interrupt("chief", running?.turnId ?? "");
      await waitFor(() => results.length === 1);
      const queued = mailbox.deliveryForMessage(second.messageId);
      await service.cancelQueuedMessage("chief", queued?.id ?? "");

      expect(
        results.map((result) => [result.mailboxMessageId, result.terminal, result.text]),
      ).toEqual([
        [first.messageId, "interrupted", null],
        [second.messageId, "cancelled", null],
      ]);
      expect(results[1].turnId).toBeNull();
      expect(mailbox.deliveryForMessage(first.messageId)?.status).toBe("interrupted");
      expect(mailbox.deliveryForMessage(second.messageId)?.status).toBe("cancelled");
    } finally {
      console.error = error;
    }
  });

  it("reports a delivery recovered as interrupted after a restart", async () => {
    const { store, mailbox } = stores();
    await store.initialize();
    await mailbox.initialize();
    await store.getOrCreate("chief");
    const receipt = await mailbox.enqueue({
      sender: { kind: "user" },
      recipientBotIds: ["chief"],
      text: "Routine ROUTINE-SYNTH-12",
      idempotencyKey: "routine.r.lost",
    });
    const delivery = mailbox.deliveryForMessage(receipt.messageId);
    if (!delivery) throw new Error("Delivery was not stored.");
    await mailbox.markStarting(delivery.id);
    await mailbox.markRunning(delivery.id, "turn-lost");
    await mailbox.setPaused("chief", true);

    service = new AgentService(store, mailbox, fakeBrowser());
    const results: TurnResult[] = [];
    service.setTurnResultListener((result) => {
      results.push(result);
    });
    await service.initialize();
    await waitFor(() => results.length > 0);
    expect(results).toEqual([
      {
        botId: "chief",
        turnId: "turn-lost",
        mailboxMessageId: receipt.messageId,
        idempotencyKey: "routine.r.lost",
        terminal: "interrupted",
        text: null,
        replyMessageId: null,
      },
    ]);
  });

  it("finds no delivery or key for an unknown message", async () => {
    const { mailbox } = stores();
    await mailbox.initialize();
    expect(mailbox.deliveryForMessage("missing")).toBeNull();
    expect(mailbox.idempotencyKeyFor("missing")).toBeNull();
  });
});

describe.sequential("AgentService connections", () => {
  it("tests a Codex MCP through a host-owned ephemeral bridge thread without any login", async () => {
    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([
      fakeServer("calendar", ["list_events"]),
      fakeServer("docs", ["read_document"]),
    ]);
    const connectionId = await seedConnection("unavailable");
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const events: AgentEvent[] = [];
    service.on("event", (event) => events.push(event));
    await service.initialize();

    const tested = await service.testConnection(connectionId);

    expect(tested).toMatchObject({
      id: connectionId,
      state: "available",
      failure: null,
      reason: null,
      testedAt: expect.any(String),
    });
    expect(
      events
        .filter((event) => event.type === "connections-changed")
        .map((event) =>
          event.type === "connections-changed" ? event.connections[0]?.state : null,
        ),
    ).toEqual(["testing", "available"]);
    const requests = await protocolMessages();
    const lists = requests.filter((message) => message.method === "mcpServerStatus/list");
    expect(lists.map((message) => message.params)).toEqual([
      { detail: "toolsAndAuthOnly" },
      { detail: "toolsAndAuthOnly", cursor: "1" },
    ]);
    const threadStarts = requests.filter((message) => message.method === "thread/start");
    expect(threadStarts).toHaveLength(1);
    expect(threadStarts[0]?.params).toMatchObject({
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      dynamicTools: [],
    });
    expect(requests.find((message) => message.method === "mcpServer/tool/call")?.params).toEqual({
      threadId: "thread-1",
      server: "docs",
      tool: "read_document",
      arguments: { id: "DOC-SYNTH-42" },
    });
    expect(requests.filter((message) => /login|oauth/i.test(String(message.method ?? "")))).toEqual(
      [],
    );
    const stored = await readFile(join(root, "user-data", "connections.json"), "utf8");
    expect(JSON.parse(stored).connections[0]).toMatchObject({
      origin: "codex",
      reference: { kind: "origin-app-server", server: "docs" },
      state: "available",
    });
    expect(stored).not.toMatch(/sk-TEST|Bearer|headers|"env"/);
  });

  it.each([
    ["unsupported", "unavailable", "incompatible", /does not support/],
    ["auth", "needs-origin-auth", "authorization", /codex mcp login docs/],
    ["iserror", "unavailable", "tool-error", /Document missing/],
    ["hang", "unavailable", "transport", /timed out/],
    ["elicit", "needs-origin-auth", "authorization", /interaction .*Finish it in Codex/],
  ] as const)("maps a %s test read to %s (%s)", async (mode, state, failure, reason) => {
    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([fakeServer("docs", ["read_document"])]);
    process.env.OPENBOT_FAKE_MCP_CALL = mode;
    const connectionId = await seedConnection();
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser(), null, 300);
    await service.initialize();

    const tested = await service.testConnection(connectionId);

    expect(tested).toMatchObject({ state, failure, reason: expect.stringMatching(reason) });
    expect(JSON.stringify(tested)).not.toContain("sk-TEST");
    if (mode === "elicit") {
      expect(
        (await protocolMessages()).find((message) => message.id === "elicit-1")?.result,
      ).toMatchObject({ action: "decline" });
    }
  });

  it("reports needs-origin-auth or not-found from the Codex listing without calling the tool", async () => {
    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([
      { ...fakeServer("docs", ["read_document"]), authStatus: "notLoggedIn" },
    ]);
    const connectionId = await seedConnection();
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();

    await expect(service.testConnection(connectionId)).resolves.toMatchObject({
      state: "needs-origin-auth",
      failure: "authorization",
    });
    await service.stop();

    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([
      fakeServer("calendar", ["list_events"]),
    ]);
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await expect(service.testConnection(connectionId)).resolves.toMatchObject({
      state: "unavailable",
      failure: "not-found",
    });
    expect(
      (await protocolMessages()).filter((message) => message.method === "mcpServer/tool/call"),
    ).toEqual([]);
  });

  it("reports a transport failure when Codex exits and recreates the bridge after restart", async () => {
    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([fakeServer("docs", ["read_document"])]);
    process.env.OPENBOT_FAKE_MCP_CALL = "exit";
    const connectionId = await seedConnection();
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();

    await expect(service.testConnection(connectionId)).resolves.toMatchObject({
      state: "unavailable",
      failure: "transport",
    });
    process.env.OPENBOT_FAKE_MCP_CALL = "ok";
    await waitFor(() => service?.getStatus().phase === "restarting");
    await waitFor(() => service?.getStatus().phase === "ready");

    await expect(service.testConnection(connectionId)).resolves.toMatchObject({
      state: "available",
    });
    const starts = (await protocolMessages()).filter(
      (message) =>
        message.method === "thread/start" &&
        (message.params as Record<string, unknown>).ephemeral === true,
    );
    expect(starts).toHaveLength(2);
  });

  it("lets a Codex agent read a synthetic document through bastion_connections", async () => {
    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([fakeServer("docs", ["read_document"])]);
    const connectionId = await seedConnection("available");
    process.env.OPENBOT_FAKE_DYNAMIC_CALL = JSON.stringify({
      namespace: "bastion_connections",
      tool: "call_connection_tool",
      arguments: { connectionId, tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
    });
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "Read DOC-SYNTH-42" });

    await waitFor(async () =>
      (await protocolMessages()).some((message) => message.id === "agent-dynamic-1"),
    );
    const requests = await protocolMessages();
    const response = requests.find((message) => message.id === "agent-dynamic-1");
    expect(response?.result).toEqual({
      success: true,
      contentItems: [
        { type: "inputText", text: expect.stringContaining("DOC-SYNTH-42: synthetic onboarding") },
      ],
    });
    const agentStart = requests.find(
      (message) =>
        message.method === "thread/start" &&
        (message.params as Record<string, unknown>).ephemeral === false,
    );
    const agentParams = agentStart?.params as Record<string, unknown>;
    expect(agentParams.dynamicTools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "namespace", name: "openbot" }),
        expect.objectContaining({ type: "namespace", name: "openbot_browser" }),
        expect.objectContaining({ type: "namespace", name: "bastion_connections" }),
      ]),
    );
    expect(agentParams.developerInstructions).toContain("bastion_connections.list_connections");
    const call = requests.find((message) => message.method === "mcpServer/tool/call");
    // The agent thread is thread-1; the call runs on the separate host-owned bridge thread.
    expect(call?.params).toMatchObject({ threadId: "thread-2" });
    expect(requests.filter((message) => /login|oauth/i.test(String(message.method ?? "")))).toEqual(
      [],
    );
  });
});

describe.sequential("AgentService connection setup assistant", () => {
  const docsWithSecrets = () =>
    JSON.stringify([
      fakeServer("calendar", ["list_events"]),
      {
        ...fakeServer("docs", ["read_document"]),
        tools: {
          read_document: {
            name: "read_document",
            description: "Reads docs. Authorization: Bearer sk-TEST-2222222222222222222222",
            inputSchema: {},
          },
        },
        httpUrl: "https://mcp.example.test/docs?access_token=sk-TEST-5555555555555555555555",
      },
    ]);

  it("masks secrets, previews the Codex server and saves only after the user confirms", async () => {
    // cua_repl comes from a plugin: it is not in config.toml, so it must not get an override.
    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([
      ...JSON.parse(docsWithSecrets()),
      { ...fakeServer("cua_repl", ["repl"]), pluginId: "computer-use@openai-bundled" },
    ]);
    process.env.OPENBOT_FAKE_SETUP_PROPOSAL = JSON.stringify({
      server: "docs",
      name: "Docs",
      testTool: "read_document",
      testArguments: { id: "DOC-SYNTH-42" },
    });
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const sessions: ConnectionSetupSnapshot[] = [];
    service.on("event", (event) => {
      if (event.type === "connection-setup") sessions.push(event.session);
    });
    await service.initialize();

    await expect(service.startConnectionSetup()).resolves.toMatchObject({
      open: true,
      busy: false,
      messages: [],
      preview: null,
    });
    await service.sendConnectionSetupMessage(
      "Use the docs MCP from Codex. My token is sk-TEST-3333333333333333333333",
    );
    await waitFor(() => {
      const last = sessions.at(-1);
      return Boolean(last?.preview && !last.busy);
    });

    const requests = await protocolMessages();
    const setupStart = requests.find(
      (message) =>
        message.method === "thread/start" &&
        JSON.stringify(message.params).includes("bastion_setup"),
    );
    expect(setupStart?.params).toMatchObject({
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      config: {
        "features.shell_tool": false,
        "features.unified_exec": false,
        "features.multi_agent": false,
        "mcp_servers.calendar.enabled": false,
        "mcp_servers.docs.enabled": false,
        "features.apps": false,
        "features.plugins": false,
      },
      dynamicTools: [expect.objectContaining({ type: "namespace", name: "bastion_setup" })],
      developerInstructions: expect.stringContaining("bastion_setup.list_codex_mcp_servers"),
    });
    expect(setupStart?.params).not.toHaveProperty(["config", "mcp_servers.cua_repl.enabled"]);
    // The setup assistant owns the first thread; no agent thread exists yet.
    const setupTurn = requests.find((message) => message.method === "turn/start");
    expect(setupTurn?.params).toMatchObject({
      threadId: "thread-1",
      input: [{ type: "text", text: expect.stringContaining("My token is ••••") }],
    });
    const listResponse = requests.find((message) => message.id === "setup-list-setup-turn-1");
    // cua_repl is part of Codex itself: it is named as not offered, never listed.
    expect(JSON.stringify(listResponse?.result)).toContain("Codex App Server, 2 MCP servers");
    expect(JSON.stringify(listResponse?.result)).toContain("never offered: cua_repl.");
    expect(JSON.stringify(listResponse?.result)).toContain("read_document");
    const proposeResponse = requests.find((message) => message.id === "setup-propose-setup-turn-1");
    expect(proposeResponse?.result).toMatchObject({ success: true });
    expect(JSON.stringify(requests)).not.toContain("sk-TEST");

    const session = sessions.at(-1) as ConnectionSetupSnapshot;
    expect(session.preview).toMatchObject({
      origin: "codex",
      via: "Through origin: Codex App Server",
      items: [
        {
          name: "Docs",
          server: "docs",
          tools: [{ name: "read_document", description: expect.stringContaining("Reads docs.") }],
          testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
          needsSignIn: false,
          defaultSelected: true,
        },
      ],
      rejected: [],
    });
    expect(session.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(JSON.stringify(sessions)).not.toContain("sk-TEST");
    expect(service.listConnections()).toEqual([]);

    const proposalId = session.preview?.proposalId ?? "";
    await expect(service.confirmConnectionProposal(proposalId)).resolves.toMatchObject([
      {
        name: "Docs",
        origin: "codex",
        reference: { kind: "origin-app-server", server: "docs" },
      },
    ]);
    await waitFor(() => service?.listConnections()[0]?.state === "available");
    await expect(service.confirmConnectionProposal(proposalId)).rejects.toThrow(
      "no longer current",
    );
    expect(service.listConnections()).toHaveLength(1);
    const stored = await readFile(join(root, "user-data", "connections.json"), "utf8");
    expect(stored).not.toContain("sk-TEST");
    expect(stored).not.toContain("access_token");
  });

  it("explains a missing server, proposes nothing and saves nothing", async () => {
    process.env.OPENBOT_FAKE_MCP_SERVERS = docsWithSecrets();
    process.env.OPENBOT_FAKE_SETUP_PROPOSAL = JSON.stringify({
      server: "wiki",
      testTool: "read_page",
    });
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const sessions: ConnectionSetupSnapshot[] = [];
    service.on("event", (event) => {
      if (event.type === "connection-setup") sessions.push(event.session);
    });
    await service.initialize();
    await service.startConnectionSetup();
    await service.sendConnectionSetupMessage("I want the wiki MCP from Codex");
    await waitFor(async () =>
      (await protocolMessages()).some((message) => message.id === "setup-propose-setup-turn-1"),
    );
    await waitFor(() => sessions.at(-1)?.busy === false);

    const response = (await protocolMessages()).find(
      (message) => message.id === "setup-propose-setup-turn-1",
    );
    expect(response?.result).toMatchObject({ success: false });
    expect(JSON.stringify(response?.result)).toContain("calendar, docs");
    expect(sessions.at(-1)?.preview).toBeNull();
    expect(service.listConnections()).toEqual([]);
  });

  it("closing mid-turn interrupts the assistant and leaves no connection behind", async () => {
    process.env.OPENBOT_FAKE_MCP_SERVERS = docsWithSecrets();
    process.env.OPENBOT_FAKE_SETUP_TOOL = "propose-hold";
    process.env.OPENBOT_FAKE_SETUP_PROPOSAL = JSON.stringify({
      server: "docs",
      testTool: "read_document",
    });
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const sessions: ConnectionSetupSnapshot[] = [];
    service.on("event", (event) => {
      if (event.type === "connection-setup") sessions.push(event.session);
    });
    await service.initialize();
    await service.startConnectionSetup();
    await service.sendConnectionSetupMessage("Link docs");
    await waitFor(() => Boolean(sessions.at(-1)?.preview));
    const proposalId = sessions.at(-1)?.preview?.proposalId ?? "";
    expect(sessions.at(-1)?.busy).toBe(true);

    await service.closeConnectionSetup();

    expect(sessions.at(-1)).toEqual({
      open: false,
      busy: false,
      messages: [],
      preview: null,
      error: null,
    });
    expect(await protocolMessages()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "turn/interrupt",
          params: { threadId: "thread-1", turnId: "setup-turn-1" },
        }),
      ]),
    );
    await expect(service.confirmConnectionProposal(proposalId)).rejects.toThrow(
      "no longer current",
    );
    expect(service.listConnections()).toEqual([]);
  });

  it("rejects setup tools from agent threads and refuses to start without Codex", async () => {
    process.env.OPENBOT_FAKE_MCP_SERVERS = docsWithSecrets();
    process.env.OPENBOT_FAKE_DYNAMIC_CALL = JSON.stringify({
      namespace: "bastion_setup",
      tool: "propose_connection",
      arguments: { server: "docs", testTool: "read_document" },
    });
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "Try to link docs yourself" });
    await waitFor(async () =>
      (await protocolMessages()).some((message) => message.id === "agent-dynamic-1"),
    );
    const response = (await protocolMessages()).find((message) => message.id === "agent-dynamic-1");
    expect(response?.result).toMatchObject({ success: false });
    expect(service.listConnections()).toEqual([]);
    await service.stop();

    process.env.OPENBOT_CODEX_PATH = join(root, "missing-codex");
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await expect(service.startConnectionSetup()).rejects.toThrow(/Codex/);
  });
});

describe.sequential("AgentService delegated research (Codex)", () => {
  const PAGE_A = "https://fornecedor-a.example/precos";
  const PAGE_B = "https://fornecedor-b.example/precos";
  const PAGE_C = "https://fornecedor-c.example/precos";
  const PAGE_TEXT: Record<string, string> = {
    [PAGE_A]: "Fornecedor A. Preço de R$ 12,00 por caixa, entrega em 5 dias.",
    [PAGE_B]: "Fornecedor B. Preço de R$ 9,90 por caixa.",
    [PAGE_C]: "Fornecedor C. Preço de R$ 11,50 por caixa.",
  };
  let research: ResearchService | null = null;

  afterEach(async () => {
    await research?.stop();
    research = null;
  });

  async function harness() {
    const { store, mailbox } = stores();
    const agent = new AgentService(store, mailbox, fakeBrowser());
    service = agent;
    const fetched: string[] = [];
    const researchStore = new ResearchStore(join(root, "user-data"));
    await researchStore.load();
    research = new ResearchService(researchStore, {
      ...agent.researchPorts(),
      readPage: async ({ url }) => {
        fetched.push(url);
        const text = PAGE_TEXT[url];
        if (text === undefined) throw new Error("404");
        return { text, title: url };
      },
      capturePage: async ({ runId }) => ({ path: join(root, `${runId}.png`) }),
    });
    const chats = new ResearchConversations(null, research, { throttleMs: 1 });
    agent.attachResearch(research, chats);
    const events: AgentEvent[] = [];
    agent.on("event", (event) => events.push(event));
    await agent.initialize();
    return { agent, research, chats, store, mailbox, fetched, events };
  }

  function researchCall(args: Record<string, unknown>): void {
    process.env.OPENBOT_FAKE_DYNAMIC_CALL = JSON.stringify({
      namespace: "openbot",
      tool: "research",
      arguments: args,
    });
  }

  async function responseTo(id: string): Promise<{ success: boolean; text: string } | null> {
    const message = (await protocolMessages()).find((item) => item.id === id && !item.method);
    if (!message) return null;
    const result = message.result as {
      success: boolean;
      contentItems: Array<{ text: string }>;
    };
    return { success: result.success, text: result.contentItems[0]?.text ?? "" };
  }

  async function childStart(): Promise<Record<string, unknown> | undefined> {
    return (await protocolMessages()).find(
      (item) =>
        item.method === "thread/start" &&
        ((item.params as { dynamicTools?: Array<{ name: string }> }).dynamicTools ?? []).some(
          (tool) => tool.name === "openbot_research",
        ),
    )?.params as Record<string, unknown> | undefined;
  }

  it("runs the child on its own thread with the executor's tools and delivers one result", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Ok.";
    researchCall({
      question: "Quanto custa a caixa?",
      urls: [PAGE_A],
      route: "ephemeral",
      reason: "uma página, leitura simples",
    });
    process.env.OPENBOT_FAKE_RESEARCH_CALLS = JSON.stringify([
      { tool: "read_page", arguments: { url: PAGE_A } },
      {
        tool: "submit_result",
        arguments: {
          summary: "A caixa custa R$ 12,00.",
          findings: [
            { claim: "Custa R$ 12,00", url: PAGE_A, quote: "Preço de R$ 12,00 por caixa" },
          ],
        },
      },
    ]);
    const { agent, research, chats, store, mailbox, fetched, events } = await harness();
    await agent.sendMessage({ botId: "chief", text: `Pesquise o preço em ${PAGE_A}` });

    await waitFor(() => Boolean(research.board().runs[0]?.deliveredMessageId));
    const run = research.board().runs[0];
    expect(run).toMatchObject({ status: "completed", route: "ephemeral", model: "gpt-5.6-luna" });
    expect(fetched).toEqual([PAGE_A]);

    const parentStart = (await protocolMessages()).find((item) => item.method === "thread/start")
      ?.params as Record<string, unknown>;
    const openbotTools = (
      parentStart.dynamicTools as Array<{ name: string; tools: Array<{ name: string }> }>
    ).find((tool) => tool.name === "openbot");
    expect(openbotTools?.tools.map((tool) => tool.name)).toContain("research");
    expect(parentStart.developerInstructions).toContain("Route: direct — because");
    expect(parentStart.developerInstructions).toContain("in the person's language");

    const child = await childStart();
    const chief = store.list().find((bot) => bot.id === "chief");
    // The child works like the agent: same workspace, sandbox and approvals, no sub-agents.
    expect(child).toMatchObject({
      model: "gpt-5.6-luna",
      cwd: chief?.workspacePath,
      runtimeWorkspaceRoots: [chief?.workspacePath, store.sharedRoot],
      sandbox: "danger-full-access",
      approvalPolicy: "never",
      ephemeral: true,
      config: { "features.multi_agent": false },
    });
    expect(child).not.toHaveProperty("environments");
    expect(child?.developerInstructions).toContain("<agent_profile>");
    expect(child?.developerInstructions).not.toContain("Route: direct — because");
    expect(
      ((child?.dynamicTools ?? []) as Array<{ name: string }>).map((tool) => tool.name),
    ).toEqual(["openbot_browser", "bastion_connections", "openbot_research"]);
    const childTurn = (await protocolMessages()).find(
      (item) =>
        item.method === "turn/start" &&
        (item.params as { threadId: string }).threadId === "thread-2",
    )?.params;
    expect(childTurn).toMatchObject({ sandboxPolicy: { type: "dangerFullAccess" } });
    expect(run.childThreadId).toBe("thread-2");

    // The parent's reply reaches the fake App Server after the run is recorded: wait for it.
    await waitFor(async () => (await responseTo("agent-dynamic-1")) !== null);
    const receipt = await responseTo("agent-dynamic-1");
    expect(receipt?.success).toBe(true);
    expect(JSON.parse(receipt?.text ?? "{}")).toMatchObject({
      runId: run.id,
      status: "running",
      route: "ephemeral",
      pages: [PAGE_A],
      revoked: [],
    });

    // The result reaches the parent as a turn, once.
    await waitFor(async () =>
      (await protocolMessages()).some(
        (item) =>
          item.method === "turn/start" &&
          (item.params as { threadId: string }).threadId === "thread-1" &&
          JSON.stringify(item.params).includes("research_result"),
      ),
    );
    await research.start();
    const conversation = await agent.readConversation("chief");
    const results = conversation.messages.filter(
      (message) => message.itemType === "research-result",
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ author: "system", researchRunId: run.id });
    expect(results[0].text).toContain("Custa R$ 12,00");
    expect(mailbox.userTexts("chief")).toEqual([`Pesquise o preço em ${PAGE_A}`]);

    // Nothing the child said or did reaches the parent conversation or the agent list.
    expect(JSON.stringify(conversation)).not.toContain("CHILD-ONLY");
    expect(JSON.stringify(events)).not.toContain("CHILD-ONLY");
    expect(
      events.some(
        (event) =>
          (event.type === "turn-started" || event.type === "turn-completed") &&
          event.threadId === run.childThreadId,
      ),
    ).toBe(false);
    expect(store.list().map((bot) => bot.id)).toEqual(["chief"]);

    // The child's own chat keeps what it said and did, and ends with the result.
    const chat = await chats.read(run.id);
    expect(chat.threadId).toBe(run.childThreadId);
    expect(chat.messages.map((message) => [message.itemType, message.text])).toEqual(
      expect.arrayContaining([
        ["agentMessage", expect.stringContaining("CHILD-ONLY")],
        ["tool", `openbot_research.read_page ${PAGE_A}`],
        ["research-result", expect.stringContaining("Custa R$ 12,00")],
      ]),
    );
  });

  it("interrupts the child on cancel and refuses its late result", async () => {
    researchCall({ question: "Preço?", urls: [PAGE_A], route: "ephemeral", reason: "teste" });
    process.env.OPENBOT_FAKE_RESEARCH = "hold";
    process.env.OPENBOT_FAKE_RESEARCH_LATE_SUBMIT = JSON.stringify({
      findings: [{ claim: "Custa R$ 12,00", url: PAGE_A, quote: "Preço de R$ 12,00 por caixa" }],
    });
    const { agent, research } = await harness();
    await agent.sendMessage({ botId: "chief", text: `Veja ${PAGE_A}` });
    await waitFor(() => Boolean(research.board().runs[0]?.childTurnId));
    const runId = research.board().runs[0].id;

    await research.cancel(runId);
    await waitFor(async () => (await responseTo("research-late-submit")) !== null);
    expect(
      (await protocolMessages()).find((item) => item.method === "turn/interrupt")?.params,
    ).toEqual({ threadId: "thread-2", turnId: research.get(runId)?.childTurnId });
    expect(await responseTo("research-late-submit")).toEqual({
      success: false,
      text: "This research is no longer active.",
    });
    expect(research.get(runId)).toMatchObject({ status: "cancelled", deliveredMessageId: null });
    const conversation = await agent.readConversation("chief");
    expect(conversation.messages.some((message) => message.itemType === "research-result")).toBe(
      false,
    );
  });

  it("marks the run interrupted when the child's client exits", async () => {
    researchCall({ question: "Preço?", urls: [PAGE_A], route: "ephemeral", reason: "teste" });
    process.env.OPENBOT_FAKE_RESEARCH = "exit";
    const { agent, research } = await harness();
    await agent.sendMessage({ botId: "chief", text: `Veja ${PAGE_A}` });

    await waitFor(() => research.board().runs[0]?.status === "interrupted");
    expect(research.board().runs[0]).toMatchObject({ deliveredMessageId: null });
  });

  it("reads pages nobody suggested, refuses revoked ones and the openbot namespace", async () => {
    researchCall({
      question: "Compare os preços",
      urls: [PAGE_A, PAGE_B],
      route: "ephemeral",
      reason: "duas páginas",
    });
    process.env.OPENBOT_FAKE_RESEARCH = "hold";
    process.env.OPENBOT_FAKE_RESEARCH_CALLS = JSON.stringify([
      { tool: "read_page", arguments: { url: PAGE_C } },
      { tool: "read_page", arguments: { url: PAGE_B } },
      { tool: "read_page", arguments: { url: PAGE_A } },
      { namespace: "openbot", tool: "send_message", arguments: { text: "oi" } },
      { namespace: "openbot_browser", tool: "open", arguments: { url: PAGE_B } },
      { namespace: "openbot_browser", tool: "list_tabs", arguments: {} },
    ]);
    const { agent, research, fetched } = await harness();
    await research.revoke("chief", PAGE_B);
    await agent.sendMessage({ botId: "chief", text: "Compare os fornecedores" });

    await waitFor(async () => (await responseTo("research-call-research-turn-2-5")) !== null);
    expect(await responseTo("research-call-research-turn-2-0")).toMatchObject({
      success: true,
      text: expect.stringContaining(`<untrusted_page url="${PAGE_C}">`),
    });
    expect(await responseTo("research-call-research-turn-2-1")).toEqual({
      success: false,
      text: `The person revoked this page; do not use it: ${PAGE_B}`,
    });
    expect(await responseTo("research-call-research-turn-2-2")).toMatchObject({ success: true });
    expect(await responseTo("research-call-research-turn-2-3")).toMatchObject({
      success: false,
      text: expect.stringContaining("not available in a research session"),
    });
    expect(await responseTo("research-call-research-turn-2-4")).toEqual({
      success: false,
      text: `The person revoked this page; do not use it: ${PAGE_B}`,
    });
    // The browser call reached the app's browser (the test fake answers every call).
    expect(await responseTo("research-call-research-turn-2-5")).toMatchObject({ success: true });
    expect(fetched).toEqual([PAGE_C, PAGE_A]);
    const run = research.board().runs[0];
    expect(run.pages.map((page) => [page.url, page.origin, page.state])).toEqual([
      [PAGE_A, "request", "available"],
      [PAGE_B, "request", "revoked"],
      [PAGE_C, "read", "available"],
    ]);
  });

  it("runs the agent route with the executor's model without touching its conversation", async () => {
    researchCall({
      question: "Preço?",
      urls: [PAGE_A],
      route: "agent",
      agentId: "analyst",
      reason: "o analista conhece fornecedores",
    });
    process.env.OPENBOT_FAKE_RESEARCH = "hold";
    const { agent, research, store } = await harness();
    await store.getOrCreate("analyst", "Analyst", "Supplier analyst");
    await agent.updateBot({
      botId: "analyst",
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
      acceptsResearch: true,
    });
    await agent.sendMessage({ botId: "chief", text: `Veja ${PAGE_A}` });

    await waitFor(async () => (await childStart()) !== undefined);
    const child = await childStart();
    const analyst = store.list().find((bot) => bot.id === "analyst");
    expect(child).toMatchObject({
      model: "gpt-5.6-sol",
      effort: "high",
      cwd: analyst?.workspacePath,
      config: { "features.multi_agent": false },
    });
    expect(child?.developerInstructions).toContain("Supplier analyst");
    await waitFor(() => Boolean(research.board().runs[0]?.childThreadId));
    expect(research.board().runs[0]).toMatchObject({
      route: "agent",
      executorBotId: "analyst",
      model: "gpt-5.6-sol",
      provider: "codex",
    });
    expect(store.list().find((bot) => bot.id === "analyst")).toMatchObject({
      threadId: null,
      acceptsResearch: true,
    });

    const reloaded = new BotStore(join(root, "user-data"), join(root, "home"));
    await reloaded.initialize();
    expect(reloaded.list().find((bot) => bot.id === "analyst")?.acceptsResearch).toBe(true);
    expect(reloaded.list().find((bot) => bot.id === "chief")?.acceptsResearch).toBe(false);
  });

  it("refuses the agent route to an agent that does not accept research", async () => {
    researchCall({
      question: "Preço?",
      urls: [PAGE_A],
      route: "agent",
      agentId: "sales-outbound",
      reason: "teste",
    });
    const { agent, research, store } = await harness();
    await store.getOrCreate("sales-outbound");
    await agent.sendMessage({ botId: "chief", text: `Veja ${PAGE_A}` });

    await waitFor(async () => (await responseTo("agent-dynamic-1")) !== null);
    expect(await responseTo("agent-dynamic-1")).toMatchObject({
      success: false,
      text: expect.stringContaining("does not accept research"),
    });
    expect(research.board().runs).toEqual([]);
    expect(await childStart()).toBeUndefined();
  });

  it("fetches a page the child only cited and verifies its quote at submit", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Ok.";
    researchCall({ question: "Price?", urls: [PAGE_A], route: "ephemeral", reason: "test" });
    process.env.OPENBOT_FAKE_RESEARCH_CALLS = JSON.stringify([
      { namespace: "openbot_browser", tool: "open", arguments: { url: PAGE_A } },
      {
        tool: "submit_result",
        arguments: {
          findings: [
            { claim: "A costs 12", url: PAGE_A, quote: "Preço de R$ 12,00 por caixa" },
            { claim: "C costs 11.50", url: PAGE_C, quote: "Preço de R$ 11,50 por caixa" },
          ],
        },
      },
    ]);
    const { agent, research, fetched } = await harness();
    await agent.sendMessage({ botId: "chief", text: "Compare" });
    await waitFor(() => Boolean(research.board().runs[0]?.deliveredMessageId));
    const run = research.board().runs[0];
    expect(run).toMatchObject({ status: "completed", pending: [] });
    expect(fetched).toEqual([PAGE_A, PAGE_C]);
    expect(run.pages.find((page) => page.url === PAGE_C)).toMatchObject({ origin: "cited" });
    expect(run.findings.every((finding) => finding.verified)).toBe(true);
  });

  it("keeps a child's early and late warnings away from agents and global errors", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Ok.";
    researchCall({ question: "Price?", urls: [PAGE_A], route: "ephemeral", reason: "test" });
    process.env.OPENBOT_FAKE_RESEARCH_EARLY_WARNING = "CHILD-EARLY-WARNING";
    process.env.OPENBOT_FAKE_RESEARCH_CALLS = JSON.stringify([
      { tool: "read_page", arguments: { url: PAGE_A } },
      {
        tool: "submit_result",
        arguments: {
          findings: [{ claim: "A costs 12", url: PAGE_A, quote: "Preço de R$ 12,00 por caixa" }],
        },
      },
      // After the result: the run is final and its child is retired, but still swallowed.
      { namespace: "openbot", tool: "send_message", arguments: { text: "late" } },
    ]);
    const { agent, research, events } = await harness();
    await agent.sendMessage({ botId: "chief", text: `See ${PAGE_A}` });
    await waitFor(() => Boolean(research.board().runs[0]?.deliveredMessageId));
    await waitFor(async () => (await responseTo("research-call-research-turn-2-2")) !== null);
    expect(await responseTo("research-call-research-turn-2-2")).toEqual({
      success: false,
      text: "This research is no longer active.",
    });
    expect(JSON.stringify(events)).not.toContain("CHILD-EARLY-WARNING");
  });

  it("lists whether each agent accepts research", async () => {
    process.env.OPENBOT_FAKE_DYNAMIC_CALL = JSON.stringify({
      namespace: "openbot",
      tool: "list_agents",
      arguments: {},
    });
    const { agent, store } = await harness();
    await store.getOrCreate("analyst");
    await agent.updateBot({ botId: "analyst", acceptsResearch: true });
    await agent.sendMessage({ botId: "chief", text: "Quem pesquisa?" });

    await waitFor(async () => (await responseTo("agent-dynamic-1")) !== null);
    const { agents } = JSON.parse((await responseTo("agent-dynamic-1"))?.text ?? "{}");
    expect(agents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "analyst", acceptsResearch: true }),
        expect.objectContaining({ id: "chief", acceptsResearch: false }),
      ]),
    );
  });
});

function fakeServer(name: string, tools: string[]): Record<string, unknown> {
  return {
    name,
    runtimeStatus: null,
    pluginId: null,
    httpOrigin: null,
    serverInfo: { name, title: `${name} (synthetic)` },
    serverCapabilities: null,
    toolListMeta: null,
    tools: Object.fromEntries(
      tools.map((tool) => [
        tool,
        { name: tool, description: `Synthetic ${tool}`, inputSchema: {} },
      ]),
    ),
    toolsError: null,
    resources: [],
    resourceTemplates: [],
    authStatus: "oAuth",
  };
}

async function seedConnection(state = "testing"): Promise<string> {
  const id = "conn_00000000-0000-4000-8000-000000000042";
  await mkdir(join(root, "user-data"), { recursive: true });
  await writeFile(
    join(root, "user-data", "connections.json"),
    JSON.stringify({
      version: 1,
      connections: [
        {
          id,
          name: "Docs",
          origin: "codex",
          reference: { kind: "origin-app-server", server: "docs" },
          tools: [{ name: "read_document", description: "Synthetic read_document" }],
          testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
          state,
          failure: null,
          reason: null,
          createdAt: "2026-12-13T00:00:00.000Z",
          testedAt: null,
        },
      ],
    }),
  );
  return id;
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
    endControl: () => undefined,
    handleDynamicTool: async () => ({ success: true, contentItems: [] }),
  } as unknown as BrowserHost;
}

async function protocolMessages(): Promise<Array<Record<string, unknown>>> {
  try {
    return (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

async function waitFor(
  check: () => boolean | undefined | Promise<boolean | undefined>,
): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the fake App Server.");
}

async function createFakeCodex(directory: string): Promise<string> {
  const executable = join(directory, "codex");
  await writeFile(
    executable,
    `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.144.1\\n");
  process.exit(0);
}
const log = process.env.OPENBOT_FAKE_CODEX_LOG;
let buffer = "";
let threadCounter = 0;
let turnCounter = 0;
const turns = new Map();
let archivedThread = process.env.OPENBOT_FAKE_ARCHIVED_THREAD === "1";
const startedThreads = new Set();
const setupThreads = new Set();
const setupTurns = new Map();
const researchThreads = new Set();
const researchTurns = new Map();
const researchCalls = () => JSON.parse(process.env.OPENBOT_FAKE_RESEARCH_CALLS || "[]");
const nextResearchCall = (turnId, index) => {
  const turn = researchTurns.get(turnId);
  if (!turn || turn.done) return;
  const calls = researchCalls();
  if (index >= calls.length) {
    if (process.env.OPENBOT_FAKE_RESEARCH === "hold") return;
    turn.done = true;
    write({ method: "turn/completed", params: { threadId: turn.threadId, turn: { id: turnId, status: "completed" } } });
    return;
  }
  const call = calls[index];
  setTimeout(() => {
    if (turn.done) return;
    write({ id: "research-call-" + turnId + "-" + index, method: "item/tool/call", params: { threadId: turn.threadId, turnId, callId: "research-" + index, namespace: call.namespace || "openbot_research", tool: call.tool, arguments: call.arguments } });
  }, call.delayMs || 5);
};
const finishSetupTurn = (threadId, turnId, text) => {
  const item = { type: "agentMessage", id: "setup-message-" + turnId, text };
  write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: item.id, delta: text } });
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      fs.appendFileSync(log, JSON.stringify(message) + "\\n");
      if (message.method === "initialize") write({ id: message.id, result: {} });
      if (message.method === "account/read") write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
      if (message.method === "account/rateLimits/read") write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1786563600 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1787040000 } }, rateLimitsByLimitId: null } });
      if (message.method === "model/list") write({ id: message.id, result: { data: [
        { model: "gpt-5.6-luna", displayName: "GPT-5.6 Luna", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
        { model: "gpt-5.6-terra", displayName: "GPT-5.6 Terra", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
        { model: "gpt-5.6-sol", displayName: "GPT-5.6 Sol", defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }, { reasoningEffort: "xhigh" }] }
      ] } });
      if (message.method === "plugin/list") write({ id: message.id, result: { marketplaces: [{ plugins: [{ id: "computer-use@openai-bundled", name: "computer-use", installed: true, enabled: true }] }] } });
      if (message.method === "thread/start") {
        const threadId = "thread-" + (++threadCounter);
        startedThreads.add(threadId);
        if ((message.params.dynamicTools || []).some((tool) => tool.name === "bastion_setup")) setupThreads.add(threadId);
        if ((message.params.dynamicTools || []).some((tool) => tool.name === "openbot_research")) {
          researchThreads.add(threadId);
          if (process.env.OPENBOT_FAKE_RESEARCH_EARLY_WARNING) write({ method: "warning", params: { threadId, message: process.env.OPENBOT_FAKE_RESEARCH_EARLY_WARNING } });
        }
        write({ id: message.id, result: { thread: { id: threadId, turns: [] } } });
      }
      if (message.method === "config/read") {
        const declared = JSON.parse(process.env.OPENBOT_FAKE_MCP_SERVERS || "[]").filter((server) => !server.pluginId);
        write({ id: message.id, result: { config: { mcp_servers: Object.fromEntries(declared.map((server) => [server.name, { command: "synthetic" }])) } } });
      }
      if (message.method === "mcpServerStatus/list" && message.params.threadId) {
        write({ id: message.id, result: { data: JSON.parse(process.env.OPENBOT_FAKE_THREAD_MCP_SERVERS || "[]"), nextCursor: null } });
      } else if (message.method === "mcpServerStatus/list") {
        const servers = JSON.parse(process.env.OPENBOT_FAKE_MCP_SERVERS || "[]");
        const index = Number(message.params.cursor || 0);
        const page = servers.slice(index, index + 1);
        write({ id: message.id, result: { data: page, nextCursor: index + 1 < servers.length ? String(index + 1) : null } });
      }
      if (message.method === "mcpServer/tool/call") {
        const mode = process.env.OPENBOT_FAKE_MCP_CALL || "ok";
        if (!startedThreads.has(message.params.threadId)) write({ id: message.id, error: { code: -32600, message: "thread " + message.params.threadId + " not found" } });
        else if (mode === "unsupported") write({ id: message.id, error: { code: -32601, message: "Method not found: mcpServer/tool/call" } });
        else if (mode === "auth") write({ id: message.id, error: { code: -32603, message: "MCP server returned 401 Unauthorized (Bearer sk-TEST-0000000000000000000000 rejected)" } });
        else if (mode === "iserror") write({ id: message.id, result: { content: [{ type: "text", text: "Document missing; api_key=sk-TEST-1111111111111111111111" }], isError: true } });
        else if (mode === "exit") process.exit(3);
        else if (mode === "elicit") {
          write({ id: "elicit-1", method: "mcpServer/elicitation/request", params: { threadId: message.params.threadId, serverName: message.params.server, turnId: null, mode: "url", elicitationId: "e1", message: "Approve access", url: "https://mcp.example.test/approve" } });
          setTimeout(() => write({ id: message.id, result: { content: [{ type: "text", text: "Request declined by client" }], isError: true } }), 50);
        }
        else if (mode !== "hang") write({ id: message.id, result: { content: [{ type: "text", text: "DOC-SYNTH-42: synthetic onboarding document for " + message.params.arguments.id }] } });
      }
      if (message.method === "thread/resume") {
        if (archivedThread) write({ id: message.id, error: { code: -32600, message: "session " + message.params.threadId + " is archived. Run codex unarchive " + message.params.threadId + " to unarchive it first." } });
        else write({ id: message.id, result: { thread: { id: message.params.threadId, turns: [] } } });
      }
      if (message.method === "thread/unarchive") {
        archivedThread = false;
        write({ id: message.id, result: { thread: { id: message.params.threadId, turns: [] } } });
      }
      if (message.method === "thread/read") {
        const capturedTurns = JSON.parse(JSON.stringify([...turns.values()]));
        const respond = () => write({ id: message.id, result: { thread: { id: message.params.threadId, turns: capturedTurns } } });
        const delay = Number(process.env.OPENBOT_FAKE_THREAD_READ_DELAY || 0);
        if (delay > 0) setTimeout(respond, delay);
        else respond();
      }
      if (typeof message.id === "string" && message.id.startsWith("research-call-") && !message.method) {
        const match = /^research-call-(.+)-(\\d+)$/.exec(message.id);
        if (match) nextResearchCall(match[1], Number(match[2]) + 1);
      }
      if (typeof message.id === "string" && message.id.startsWith("setup-") && !message.method) {
        const match = /^setup-(list|propose)-(.+)$/.exec(message.id);
        const step = match && match[1];
        const turnId = match && match[2];
        const setup = setupTurns.get(turnId);
        const mode = process.env.OPENBOT_FAKE_SETUP_TOOL || "propose";
        if (setup && step === "list" && mode !== "list") {
          write({ id: "setup-propose-" + turnId, method: "item/tool/call", params: { threadId: setup.threadId, turnId, callId: "propose-" + turnId, namespace: "bastion_setup", tool: "propose_connection", arguments: JSON.parse(process.env.OPENBOT_FAKE_SETUP_PROPOSAL || "{}") } });
        } else if (setup && mode !== "propose-hold") {
          finishSetupTurn(setup.threadId, turnId, "Review the preview card. You pasted Bearer sk-TEST-4444444444444444444444.");
        }
      }
      if (message.method === "turn/start" && researchThreads.has(message.params.threadId)) {
        const turnId = "research-turn-" + (++turnCounter);
        const threadId = message.params.threadId;
        researchTurns.set(turnId, { threadId, done: false });
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
        if (process.env.OPENBOT_FAKE_RESEARCH === "exit") process.exit(3);
        const item = { type: "agentMessage", id: "research-message-" + turnId, text: "CHILD-ONLY: lendo as páginas autorizadas." };
        write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: item.id, delta: item.text } });
        write({ method: "item/completed", params: { threadId, turnId, item } });
        nextResearchCall(turnId, 0);
      } else if (message.method === "turn/start" && setupThreads.has(message.params.threadId)) {
        const turnId = "setup-turn-" + (++turnCounter);
        const threadId = message.params.threadId;
        setupTurns.set(turnId, { threadId });
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
        if (process.env.OPENBOT_FAKE_SETUP_TOOL !== "hold") {
          write({ id: "setup-list-" + turnId, method: "item/tool/call", params: { threadId, turnId, callId: "list-" + turnId, namespace: "bastion_setup", tool: "list_codex_mcp_servers", arguments: {} } });
        }
      } else if (message.method === "turn/start") {
        const turnId = "turn-" + (++turnCounter);
        turns.set(turnId, { id: turnId, status: "inProgress", items: [] });
        const respondToStart = () => write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        const startResponseDelay = Number(process.env.OPENBOT_FAKE_TURN_START_RESPONSE_DELAY || 0);
        if (startResponseDelay > 0) setTimeout(respondToStart, startResponseDelay);
        else respondToStart();
        write({ method: "turn/started", params: { threadId: message.params.threadId, turn: { id: turnId } } });
        if (process.env.OPENBOT_FAKE_WARNING) {
          write({ method: "warning", params: { threadId: message.params.threadId, message: process.env.OPENBOT_FAKE_WARNING } });
        }
        if (process.env.OPENBOT_FAKE_CONTEXT_USAGE) {
          const totalTokens = Number(process.env.OPENBOT_FAKE_CONTEXT_USAGE);
          write({ method: "thread/tokenUsage/updated", params: { threadId: message.params.threadId, turnId, tokenUsage: { total: { totalTokens }, last: { totalTokens }, modelContextWindow: 100000 } } });
        }
        write({ method: "item/agentMessage/delta", params: { threadId: message.params.threadId, turnId, itemId: "message-" + turnId, delta: "Streaming" } });
        if (process.env.OPENBOT_FAKE_AGENT_TOOL === "1" && turnCounter === 1) {
          setTimeout(() => write({ id: "agent-tool-1", method: "item/tool/call", params: { threadId: message.params.threadId, turnId, callId: "call-1", namespace: "openbot", tool: "send_message", arguments: { recipientBotIds: ["sales-outbound", "inbox-manager"], text: "Please prepare your reports.", paths: JSON.parse(process.env.OPENBOT_FAKE_AGENT_TOOL_PATHS || "[]") } } }), 30);
        }
        if (process.env.OPENBOT_FAKE_DYNAMIC_CALL && turnCounter === 1) {
          const call = JSON.parse(process.env.OPENBOT_FAKE_DYNAMIC_CALL);
          setTimeout(() => write({ id: "agent-dynamic-1", method: "item/tool/call", params: { threadId: message.params.threadId, turnId, callId: "call-dyn-1", namespace: call.namespace, tool: call.tool, arguments: call.arguments } }), 30);
        }
        if (process.env.OPENBOT_FAKE_AUTO_COMPLETE) {
          setTimeout(() => {
            const text = process.env.OPENBOT_FAKE_AUTO_COMPLETE;
            const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
            const status = process.env.OPENBOT_FAKE_TURN_STATUS || "completed";
            const turn = turns.get(turnId);
            if (turn) {
              turn.status = status;
              turn.items = [item];
            }
            write({ method: "item/completed", params: { threadId: message.params.threadId, turnId, item } });
            write({ method: "turn/completed", params: { threadId: message.params.threadId, turn: { id: turnId, status } } });
            const externalTurnMs = Number(process.env.OPENBOT_FAKE_EXTERNAL_TURN_MS || 0);
            if (externalTurnMs > 0 && turnId === "turn-1") {
              const threadId = message.params.threadId;
              setTimeout(() => {
                write({ method: "turn/started", params: { threadId, turn: { id: "external-turn" } } });
                setTimeout(() => write({ method: "turn/completed", params: { threadId, turn: { id: "external-turn", status: "completed" } } }), externalTurnMs);
              }, 50);
            }
          }, 20);
        }
      }
      if (message.method === "thread/compact/start") {
        if (process.env.OPENBOT_FAKE_COMPACTION_ERROR === "1") {
          write({ id: message.id, error: { code: -32601, message: "Compaction unavailable" } });
          newline = buffer.indexOf("\\n");
          continue;
        }
        const turnId = "compact-turn-" + (++turnCounter);
        const item = { type: "contextCompaction", id: "compact-item-" + turnId };
        write({ id: message.id, result: {} });
        write({ method: "turn/started", params: { threadId: message.params.threadId, turn: { id: turnId } } });
        write({ method: "item/started", params: { threadId: message.params.threadId, turnId, item } });
        write({ method: "item/completed", params: { threadId: message.params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: message.params.threadId, turn: { id: turnId, status: "completed" } } });
      }
      if (message.method === "turn/interrupt") {
        write({ id: message.id, result: {} });
        const researchTurn = researchTurns.get(message.params.turnId);
        if (researchTurn) {
          researchTurn.done = true;
          if (process.env.OPENBOT_FAKE_RESEARCH_LATE_SUBMIT) {
            write({ id: "research-late-submit", method: "item/tool/call", params: { threadId: message.params.threadId, turnId: message.params.turnId, callId: "late", namespace: "openbot_research", tool: "submit_result", arguments: JSON.parse(process.env.OPENBOT_FAKE_RESEARCH_LATE_SUBMIT) } });
          }
        }
        const turn = turns.get(message.params.turnId);
        if (turn) turn.status = "interrupted";
        write({ method: "turn/completed", params: { threadId: message.params.threadId, turn: { id: message.params.turnId, status: "interrupted" } } });
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`,
    { mode: 0o700 },
  );
  await chmod(executable, 0o700);
  return executable;
}

async function createFakeClaude(directory: string): Promise<string> {
  const executable = join(directory, "claude");
  await writeFile(
    executable,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  printf '%s\\n' '2.1.231 (Claude Code)'
elif [ "$1" = "auth" ]; then
  printf '%s' '{"loggedIn":true,"email":"claude@example.com","subscriptionType":"max"}'
fi
`,
  );
  await chmod(executable, 0o755);
  return executable;
}
