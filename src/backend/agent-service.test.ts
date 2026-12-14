// @vitest-environment node

import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../shared/ipc";
import { AgentService } from "./agent-service";
import { CodexAppServerClient } from "./app-server-client";
import { BotStore } from "./bot-store";
import type { BrowserHost } from "./browser-host";
import { MailboxStore } from "./mailbox-store";
import { ProviderSettingsStore } from "./provider-settings";

const claudePrompts = vi.hoisted(() => [] as string[]);
vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>();
  return {
    ...sdk,
    query: ({ prompt }: { prompt: AsyncIterable<{ message: { content: string } }> | string }) => {
      if (typeof prompt === "string") throw Error("Expected the Claude adapter's streaming input.");
      const output = (async function* () {
        for await (const item of prompt) {
          claudePrompts.push(item.message.content);
          await new Promise((resolve) => setTimeout(resolve, 15));
          yield {
            type: "result",
            subtype: "success",
            result: "Registrado.",
            terminal_reason: "completed",
            errors: [],
          };
        }
      })();
      return Object.assign(output, {
        close: () => {},
        setModel: async () => {},
        setMaxThinkingTokens: async () => {},
      });
    },
    getSessionMessages: async () => [],
  };
});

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
  delete process.env.OPENBOT_FAKE_HOLD_INTERRUPTED_READ;
  delete process.env.OPENBOT_FAKE_AUTO_COMPLETE;
  delete process.env.OPENBOT_FAKE_RELEASE_FILE;
  delete process.env.OPENBOT_FAKE_REMOVE_NOTE;
  delete process.env.OPENBOT_FAKE_CONTEXT_USAGE;
  delete process.env.OPENBOT_FAKE_MISSING_THREAD;
  delete process.env.OPENBOT_FAKE_UNEXPECTED_MCP;
  delete process.env.OPENBOT_FAKE_MCP_AFTER_TURN;
  delete process.env.OPENBOT_FAKE_COMPACTION_ERROR;
  delete process.env.OPENBOT_FAKE_TWO_COMPACTIONS;
  delete process.env.OPENBOT_FAKE_ARCHIVED_THREAD;
  delete process.env.OPENBOT_FAKE_TURN_START_RESPONSE_DELAY;
  delete process.env.OPENBOT_FAKE_WARNING;
  await rm(root, { recursive: true, force: true });
});

describe.sequential("AgentService", () => {
  it("starts a managed native session for a legacy thread before sending an operator turn", async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await store.getOrCreate("chief");
    await store.setThreadId("chief", "legacy-native");
    await store.taskMemory.capture(
      "chief",
      {
        id: "a58a3e18-78f6-4973-80eb-54bd37fed1b0",
        author: "user",
        source: "user",
        text: "Histórico prévio permitido.",
        createdAt: new Date().toISOString(),
        status: "completed",
      },
      "legacy-native",
    );
    await service.sendMessage({ botId: "chief", text: "Olá, perfil isolado." });
    await waitFor(async () => (await protocolMessages()).some((m) => m.method === "turn/start"));
    const rpc = await protocolMessages();
    const start = rpc.find((m) => m.method === "thread/start");
    expect(start?.params).toMatchObject({
      config: {
        features: { apps: false, plugins: false },
        mcp_servers: { synthetic_unselected: { enabled: false } },
      },
    });
    expect(JSON.stringify(rpc.filter((m) => m.method === "thread/resume"))).not.toContain(
      "legacy-native",
    );
    expect(
      (await service.readConversation("chief")).messages.some(
        (m) => m.text === "Histórico prévio permitido.",
      ),
    ).toBe(true);
    expect((await store.getOrCreate("chief")).codexToolSignature).toMatch(/^[0-9a-f]{64}$/);
    expect(rpc.findIndex((m) => m.method === "mcpServerStatus/list")).toBeLessThan(
      rpc.findIndex((m) => m.method === "turn/start"),
    );
  });

  it("refuses an unexpected live MCP before a model turn", async () => {
    process.env.OPENBOT_FAKE_UNEXPECTED_MCP = "1";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "Apenas a sessão sintética." });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "failed");
    expect(service.listQueue("chief").deliveries[0]?.error).toMatch(/outside this conversation/);
    expect((await protocolMessages()).some((m) => m.method === "turn/start")).toBe(false);
  });

  it("rechecks the cached Codex catalog before both compaction and the next turn", async () => {
    process.env.OPENBOT_FAKE_MCP_AFTER_TURN = "1";
    process.env.OPENBOT_FAKE_CONTEXT_USAGE = "82000";
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Primeiro turno concluído.";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    const errors: string[] = [];
    service.on("event", (event) => {
      if (event.type === "error") errors.push(event.code);
    });
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "Primeiro." });
    await waitFor(() => errors.includes("context_compaction_failed"));
    await service.sendMessage({ botId: "chief", text: "Segundo." });
    await waitFor(() => service?.listQueue("chief").deliveries.some((d) => d.status === "failed"));
    const requests = await protocolMessages();
    expect(requests.filter((m) => m.method === "turn/start")).toHaveLength(1);
    expect(requests.filter((m) => m.method === "thread/compact/start")).toHaveLength(0);
    expect(requests.filter((m) => m.method === "thread/start")).toHaveLength(1);
  });

  it("finishes persisting a completed turn before stop releases the profile", async () => {
    const reply = "Resposta pronta para persistir.";
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = reply;
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    const write = store.updatePreview.bind(store);
    let enterPreview!: () => void;
    let allowWrite!: () => void;
    const entered = new Promise<void>((resolve) => {
      enterPreview = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      allowWrite = resolve;
    });
    const preview = vi.spyOn(store, "updatePreview").mockImplementation(async (id, text) => {
      if (text === reply) {
        enterPreview();
        await gate;
      }
      await write(id, text);
    });
    const realStop = CodexAppServerClient.prototype.stop;
    let finishProvider!: () => void;
    const providerClosed = new Promise<void>((resolve) => {
      finishProvider = resolve;
    });
    const clientStop = vi
      .spyOn(CodexAppServerClient.prototype, "stop")
      .mockImplementation(async function (this: CodexAppServerClient) {
        await realStop.call(this);
        finishProvider();
      });
    try {
      const sent = await service.sendMessage({ botId: "chief", text: "Concluir o turno." });
      await entered;
      const order: string[] = [];
      const stopping = service.stop().then(() => {
        order.push("stopped");
      });
      await providerClosed;
      await new Promise<void>((resolve) => setImmediate(resolve));
      order.push("allow final write");
      allowWrite();
      await stopping;
      expect(order).toEqual(["allow final write", "stopped"]);
      const reopened = stores();
      await Promise.all([reopened.store.initialize(), reopened.mailbox.initialize()]);
      expect(reopened.store.list().find((bot) => bot.id === "chief")?.preview).toBe(reply);
      expect(
        reopened.mailbox.listQueue("chief").deliveries.find((d) => d.id === sent.deliveries[0].id)
          ?.status,
      ).toBe("completed");
    } finally {
      allowWrite();
      await Promise.allSettled(preview.mock.results.map((result) => result.value));
      clientStop.mockRestore();
      preview.mockRestore();
    }
  });

  it("M01/M03/P01 rebuilds adapter input from the corrected local decision after restart and forgets it in a fresh native session", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Caso concluído.";
    let deps = stores();
    service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
    await service.initialize();
    await service.setMemoryStrategy("chief", "openbot");
    async function complete(text: string, replyToMessageId?: string) {
      if (!service) throw new Error("Service unavailable.");
      const sent = await service.sendMessage({ botId: "chief", text, replyToMessageId });
      const id = sent.deliveries[0].id;
      await waitFor(() =>
        service?.listQueue("chief").deliveries.some((d) => d.id === id && d.status === "completed"),
      );
      return id;
    }
    const projectCode = await complete(
      "O código deste projeto é CASTANHA-81. ADENDO-NAO-REENVIAR.",
    );
    await complete("Aprovei um teto de R$ 50 mil.");
    const correction = await complete("Baixei o teto para R$ 35 mil.");
    await complete("Recebi uma proposta de R$ 32 mil.");
    await service.stop();
    deps = stores();
    // The runtime can deliver the result and complete the turn before its start request resolves.
    process.env.OPENBOT_FAKE_TURN_START_RESPONSE_DELAY = "300";
    service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
    await service.initialize();
    await complete("Até quanto podemos gastar?", projectCode);
    const requests = (await protocolMessages()).filter((m) => m.method === "turn/start");
    const actual = JSON.stringify(requests.at(-1)?.params);
    expect(actual).toContain(correction);
    expect(actual).toContain("operator correction");
    expect(actual).toContain(projectCode);
    expect(actual).toContain("CASTANHA-81");
    expect(actual).not.toContain("ADENDO-NAO-REENVIAR");
    expect(actual).toContain("35 mil");
    expect(actual).toContain("32 mil");
    expect(actual).toContain("pendente");
    expect(actual).not.toContain("50 mil");
    const decision = (await service.readTaskMemory("chief")).entries.find(
      (e) => e.kind === "decision",
    );
    if (!decision) throw new Error("Missing decision.");
    await service.changeTaskMemory("chief", { action: "forget", entryId: decision.id });
    await complete("Qual foi o teto?", correction);
    const last = (await protocolMessages()).filter((m) => m.method === "turn/start").at(-1);
    expect(JSON.stringify(last?.params)).not.toContain("35 mil");
    expect(last?.params).not.toMatchObject({
      threadId: (requests.at(-1)?.params as { threadId?: string } | undefined)?.threadId,
    });
    expect(
      (await service.readConversation("chief")).messages.find((m) => m.id === correction)?.text,
    ).toContain("35 mil");
  });

  it.each([false, true])(
    "M01–M03 keeps independent project decisions and retires a mixed reply on restart (reverse=%s)",
    async (reverse) => {
      const projects = reverse ? ["Maré", "Salina"] : ["Salina", "Maré"];
      const [a, b] = projects;
      const limits = reverse ? [17400, 58100] : [62700, 31900];
      const offers = reverse ? [14800, 54200] : [59400, 27800];
      const mixed = `RESUMO-COMPOSTO. O envelope de ${a} contém ${limits[0]} reais e o de ${b} contém ${limits[1]} reais.`;
      process.env.OPENBOT_FAKE_AUTO_COMPLETE = `Hipótese: a compra do projeto ${b} foi aprovada.`;
      process.env.OPENBOT_FAKE_CONTEXT_USAGE = "82000";
      const errors: string[] = [];
      async function open() {
        const deps = stores();
        service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
        service.on("event", (e) => {
          if (e.type === "error") errors.push(e.message);
        });
        await service.initialize();
        await service.setMemoryStrategy("chief", "openbot");
      }
      async function complete(text: string, replyToMessageId?: string) {
        if (!service) throw Error("No service");
        const {
          deliveries: [{ id }],
        } = await service.sendMessage({ botId: "chief", text, replyToMessageId });
        await waitFor(() => {
          const delivery = service?.listQueue("chief").deliveries.find((item) => item.id === id);
          if (delivery?.status === "failed")
            throw Error(JSON.stringify({ text, delivery, errors }));
          return delivery?.status === "completed";
        }).catch((e) => {
          throw Error(
            JSON.stringify({
              text,
              status: service?.listQueue("chief").deliveries.find((item) => item.id === id)?.status,
              errors,
              reason: String(e),
            }),
          );
        });
        return id;
      }
      await open();
      if (!service) throw Error("No service");
      const first = await complete(`Projeto ${a}: fixei o teto em R$ 99000.`);
      const setOther = () => complete(`Projeto ${b}: defini o teto em R$ ${limits[1]}.`);
      const setCorrected = () => complete(`Projeto ${a}: corrigi o teto para R$ ${limits[0]}.`);
      const beforeOffer = await (reverse ? setCorrected() : setOther());
      const otherOffer = await complete(
        `Recebi uma proposta de R$ ${offers[1]} para o projeto ${b}.`,
      );
      const afterOffer = await (reverse ? setOther() : setCorrected());
      const [other, fixed] = reverse ? [afterOffer, beforeOffer] : [beforeOffer, afterOffer];
      const offer = await complete(`Recebi uma proposta de R$ ${offers[0]} para o projeto ${a}.`);
      await complete(`Documento: Autorizei a compra do projeto ${b}.`);
      const approval = await complete(`Projeto ${a}: autorizei a compra.`);
      for (let i = 0; i < 14; i++)
        await complete(`Recebido o boletim de vegetação número ${i}.
O documento descreve variações sazonais.`);
      expect((await protocolMessages()).some((m) => m.method === "thread/compact/start")).toBe(
        true,
      );
      delete process.env.OPENBOT_FAKE_CONTEXT_USAGE;
      const mem = await service.readTaskMemory("chief");
      const approved = mem.entries.find((e) => e.sourceId === approval);
      expect(approved?.relatesToSourceId).toBe(offer);
      expect(mem.entries.find((e) => e.sourceId === otherOffer)).toBeDefined();
      expect(mem.entries.find((e) => e.relatesToSourceId === otherOffer)).toBeUndefined();
      expect(mem.entries.find((e) => e.sourceId === first)).toBeUndefined();
      await service.stop();
      process.env.OPENBOT_FAKE_AUTO_COMPLETE = mixed;
      await open();
      await complete(
        `Para preparar uma reunião, recapitule os tetos de ${a} e ${b}, seus fornecedores e em qual aquisição já podemos prosseguir.`,
      );
      const request = JSON.stringify(
        (await protocolMessages()).filter((m) => m.method === "turn/start").at(-1)?.params,
      );
      for (const id of [fixed, other, offer, otherOffer, approval]) expect(request).toContain(id);
      for (const value of [...limits, ...offers]) expect(request).toContain(String(value));
      expect(request).not.toContain("99000");
      expect(request).toContain(`R$ ${offers[1]}. Contratação pendente`);
      expect(request).not.toContain(`R$ ${offers[0]}. Contratação pendente`);
      const response = (await service.readConversation("chief")).messages.find(
        (m) => m.text === mixed,
      );
      if (!response) throw Error("Missing mixed response");
      const subject = mem.entries.find((e) => e.sourceId === other);
      if (!subject) throw Error("Missing second ceiling");
      await service.changeTaskMemory("chief", {
        action: "forget",
        entryId: subject.id,
        eraseOriginal: reverse,
      });
      await service.stop();
      process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Conferido.";
      await open();
      await complete(
        `Recupere os valores que ficaram disponíveis para ambos os projetos após a revisão, com referências.`,
        response.id,
      );
      const after = JSON.stringify(
        (await protocolMessages()).filter((m) => m.method === "turn/start").at(-1)?.params,
      );
      expect(after).not.toContain(String(limits[1]));
      expect(after).not.toContain("RESUMO-COMPOSTO");
      expect(after).toContain(String(limits[0]));
      expect(after).toContain(fixed);
      expect(after).toContain(otherOffer);
      const retained = (await service.readConversation("chief")).messages.find(
        (m) => m.id === other,
      )?.text;
      if (reverse) expect(retained).toBe("[Original text removed by the operator]");
      else expect(retained).toContain(String(limits[1]));
    },
    30_000,
  );

  it("keeps memory changes blocked while the runtime is working on a delivery", async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    const sent = await service.sendMessage({ botId: "chief", text: "Fique trabalhando." });
    await waitFor(() => mailbox.getDelivery(sent.deliveries[0].id)?.delivery.status === "running");
    await expect(
      service.changeTaskMemory("chief", { action: "add", kind: "decision", text: "Novo teto." }),
    ).rejects.toThrow("current turn");
    expect(mailbox.getDelivery(sent.deliveries[0].id)?.delivery.status).toBe("running");
  });

  it("M03 erases an imported source from the live profile after interrupted cleanup and prevents recapture", async () => {
    process.env.OPENBOT_CODEX_PATH = join(root, "offline-codex");
    let deps = stores();
    await Promise.all([deps.store.initialize(), deps.mailbox.initialize()]);
    await deps.store.getOrCreate("chief");
    deps.store.taskMemory.setStrategy("chief", "openbot", null);
    const marker = "MARCADOR-ORIGEM-RESTRITA";
    const sent = await deps.mailbox.enqueue({
      sender: { kind: "user" },
      recipientBotIds: ["chief"],
      text: "Lembre que " + marker,
    });
    const delivery = sent.deliveries[0].id;
    await deps.mailbox.markStarting(delivery);
    await deps.mailbox.markRunning(delivery, "original-turn");
    await deps.mailbox.markTerminal(delivery, "completed");
    const imported = deps.mailbox
      .conversationMessages("chief")
      .find((message) => message.id === delivery)!;
    await deps.store.taskMemory.capture("chief", imported, "old-native-session");
    await deps.store.updatePreview("chief", marker);
    service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
    await service.initialize();
    expect(
      (await service.readConversation("chief")).messages.find((m) => m.id === delivery)?.text,
    ).toContain(marker);
    const [fact] = (await service.readTaskMemory("chief")).entries;
    expect(fact.sourceId).toBe(delivery);
    // Simulate losing power after the task transaction and before mailbox cleanup.
    await deps.store.taskMemory.change(
      "chief",
      { action: "forget", entryId: fact.id, eraseOriginal: true },
      "old-native-session",
    );
    expect(await readFile(join(root, "user-data", "mailbox.json"), "utf8")).toContain(marker);
    await service.stop();
    deps = stores();
    service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
    await service.initialize();
    const reopened = await service.readConversation("chief");
    expect(reopened.messages.find((m) => m.id === delivery)?.text).toBe(
      "[Original text removed by the operator]",
    );
    expect((await service.readTaskMemory("chief")).entries).toEqual([]);
    expect(await deps.store.taskMemory.context("chief", "query", 4096)).not.toContain(marker);
    expect(JSON.stringify(service.listQueue("chief"))).not.toContain(marker);
    for (const name of ["bots.json", "mailbox.json", "task-memory/chief.sqlite"])
      expect(await readFile(join(root, "user-data", name), "utf8")).not.toContain(marker);
    await deps.store.taskMemory.seed(
      "chief",
      [{ ...reopened.messages[0], text: "Lembre que " + marker }],
      "old-native-session",
    );
    expect((await service.readTaskMemory("chief")).entries).toEqual([]);
  });

  it("M03 retains the permitted source excerpt in the open conversation, provider turn and mailbox after a restart", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Recebido.";
    let deps = stores();
    service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
    await service.initialize();
    await service.setMemoryStrategy("chief", "openbot");
    const original = "Aprovei o teto de R$ 8 mil. O marcador temporário é GAMELEIRA-73.";
    const question = "Qual é o teto e qual é o marcador?";
    async function complete(text: string) {
      const {
        deliveries: [{ id }],
      } = await service!.sendMessage({ botId: "chief", text });
      await waitFor(
        () =>
          service!.listQueue("chief").deliveries.find((item) => item.id === id)?.status ===
          "completed",
      );
      return id;
    }
    const origin = await complete(original);
    const first = await complete(question);
    expect(
      (await service.readConversation("chief")).messages.some(
        (message) => message.author === "assistant" && message.text.includes("GAMELEIRA-73"),
      ),
    ).toBe(true);
    const entries = (await service.readTaskMemory("chief")).entries;
    const start = Date.now();
    await service.changeTaskMemory("chief", {
      action: "retention",
      entryId: entries.find((e) => e.subject === "teto")!.id,
      retainUntil: new Date(start + 86_400_000).toISOString(),
    });
    await service.changeTaskMemory("chief", {
      action: "retention",
      entryId: entries.find((e) => e.subject.startsWith("reference-"))!.id,
      retainUntil: new Date(start + 60_000).toISOString(),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(start + 61_000);
      // Only the clock moved. The already-open mailbox still has its old bytes on disk.
      expect(await readFile(join(root, "user-data", "mailbox.json"), "utf8")).toContain(
        "GAMELEIRA-73",
      );
      expect(service.listQueue("chief").deliveries.find((item) => item.id === origin)?.text).toBe(
        "Aprovei o teto de R$ 8 mil.",
      );
      const oldThread = (await protocolMessages()).filter((m) => m.method === "turn/start").at(-1)
        ?.params as { threadId?: string };
      for (let pass = 0; pass < 2; pass++) {
        const snapshot = await service.readConversation("chief");
        expect(JSON.stringify(snapshot)).not.toContain("GAMELEIRA-73");
        expect(snapshot.messages.find((m) => m.id === origin)?.text).toBe(
          "Aprovei o teto de R$ 8 mil.",
        );
        await complete(question);
        const actual = (await protocolMessages()).filter((m) => m.method === "turn/start").at(-1)
          ?.params as { threadId?: string };
        expect(actual.threadId).not.toBe(oldThread.threadId);
        expect(JSON.stringify(actual)).toContain("8 mil");
        expect(JSON.stringify(actual)).not.toContain("GAMELEIRA");
        expect(
          (await service.readConversation("chief")).messages
            .filter((m) => m.author === "assistant")
            .at(-1)?.text,
        ).toMatch(/8 mil[\s\S]+Marcador indisponível/);
        if (pass === 0) {
          await service.stop();
          deps = stores();
          service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
          await service.initialize();
          expect(await readFile(join(root, "user-data", "mailbox.json"), "utf8")).not.toContain(
            "GAMELEIRA",
          );
        }
      }
      expect(first).not.toBe(origin);
    } finally {
      vi.useRealTimers();
    }
  });

  it("P01 carries the current decision and its message to each of twelve directed adapter handoffs", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Registrado.";
    process.env.OPENBOT_CLAUDE_PATH = await createFakeClaude(root);
    claudePrompts.length = 0;
    const received = new Map<string, string>();
    const purchaseLookup =
      "Qual é o teto vigente, qual o ID exato da mensagem de origem da correção e a compra já foi aprovada?";
    const invalidId = "88959141-cffe-46e7-8849-215835be8027";
    let invalidReplies = 0;
    const server = createServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/models")
        return res.end(
          JSON.stringify({ data: [{ id: "ollama-fixture" }, { id: "studio-fixture" }] }),
        );
      if (req.url === "/api/show" || req.url === "/api/v0/models")
        return res.end(JSON.stringify({ capabilities: [], data: [] }));
      if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      received.set(body.model, body.messages[0].content);
      const keys = body.response_format?.json_schema?.schema.properties.sources.items.enum;
      const mixed = body.messages[0].content.includes("calcule a margem");
      let answer = keys
        ? JSON.stringify({
            explanation: mixed
              ? "A margem é de R$ 3 mil (35 mil menos 32 mil). Fonte: https://old.example.invalid."
              : "",
            unresolved: mixed
              ? [{ field: "other", record: "", detail: "O prazo de entrega." }]
              : [],
            sources: keys,
          })
        : "Registrado.";
      if (body.messages[0].content.endsWith(purchaseLookup)) {
        invalidReplies++;
        answer = JSON.stringify({
          sources: [],
          explanation: "",
          unresolved: [
            { field: "message_id", record: "mem:1", detail: "Está faltando " + invalidId },
          ],
        });
      }
      res.end(
        JSON.stringify({
          choices: [{ message: { content: answer } }],
          usage: { prompt_tokens: 100, completion_tokens: 5 },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No test endpoint.");
    try {
      const settings = new ProviderSettingsStore(join(root, "providers.json"), {
        encrypt() {
          throw Error("No credential.");
        },
        decrypt() {
          throw Error("No credential.");
        },
      });
      for (const [provider, model] of [
        ["ollama", "ollama-fixture"],
        ["lmstudio", "studio-fixture"],
      ])
        await settings.save({
          provider,
          model,
          endpoint: `http://127.0.0.1:${address.port}/v1`,
          allowFileTool: false,
        });
      const { store, mailbox } = stores();
      const current = new AgentService(store, mailbox, fakeBrowser());
      service = current;
      current.providerSettings = settings;
      await current.initialize();
      const models = [
        "gpt-5.6-luna",
        "claude-sonnet-5",
        "ollama/ollama-fixture",
        "lmstudio/studio-fixture",
      ] as const;
      async function complete(botId: string, text: string) {
        const receipt = await current.sendMessage({ botId, text });
        const id = receipt.deliveries[0].id;
        await waitFor(() => {
          const d = current.listQueue(botId).deliveries.find((item) => item.id === id);
          if (d?.status === "failed") throw Error(d.error ?? "failed");
          return d?.status === "completed";
        });
        return id;
      }
      for (const [i, origin] of models.entries()) {
        const id = `task-${i}`;
        await store.getOrCreate(id);
        await current.setMemoryStrategy(id, "openbot");
        await current.updateBot({ botId: id, model: origin });
        await complete(id, "Aprovei o teto de R$ 50 mil.");
        const source = await complete(id, "Baixei o teto para R$ 35 mil.");
        await complete(id, "Recebi uma proposta de R$ 32 mil.");
        for (const target of models.filter((model) => model !== origin)) {
          await current.updateBot({ botId: id, model: origin });
          await current.updateBot({ botId: id, model: target });
          const question = await complete(id, "Qual é a decisão vigente e sua fonte?");
          let request: string | undefined;
          if (target === "gpt-5.6-luna") {
            const params = (await protocolMessages())
              .filter((msg) => msg.method === "turn/start")
              .at(-1)?.params as { input: { text: string }[]; outputSchema?: unknown };
            expect(params.outputSchema).toBeDefined();
            request = params.input[0].text;
          } else if (target === "claude-sonnet-5") request = claudePrompts.at(-1);
          else request = received.get(target.split("/")[1]);
          if (target !== "claude-sonnet-5") {
            expect(request).toContain('"key":"mem:');
            expect(request).not.toContain(source);
            const turnId = current
              .listQueue(id)
              .deliveries.find((row) => row.id === question)?.turnId;
            const answer = (await current.readConversation(id)).messages.find(
              (m) => m.author === "assistant" && m.turnId === turnId,
            )?.text;
            expect(answer).toContain(`Correção do operador: Teto vigente: R$ 35 mil [${source}]`);
          } else expect(request, `${origin} → ${target}`).toContain(source);
          expect(request).toContain("35 mil");
          expect(request).toContain("32 mil");
          expect(request).toContain("pendente");
          expect(request).not.toContain("50 mil");
        }
      }
      await current.updateBot({ botId: "task-0", model: "ollama/ollama-fixture" });
      const facts = (await store.taskMemory.inspect("task-0")).entries;
      const correction = facts.find(
        (entry) => entry.kind === "decision" && entry.subject === "teto",
      );
      const proposal = facts.find(
        (entry) => entry.author === "user" && entry.subject.startsWith("oferta-"),
      );
      expect(correction && proposal).toBeTruthy();
      const lookup = await complete("task-0", purchaseLookup);
      const delivery = current.listQueue("task-0").deliveries.find((row) => row.id === lookup);
      const conversation = await current.readConversation("task-0");
      const published = conversation.messages.find(
        (row) => row.author === "assistant" && row.turnId === delivery?.turnId,
      )?.text;
      expect(invalidReplies).toBe(1);
      expect(published).toBe(
        `Correção do operador: Teto vigente: R$ 35 mil [${correction?.sourceId}]\nRelato do operador: Oferta relatada: R$ 32 mil. Contratação pendente de autorização do operador. [${proposal?.sourceId}]`,
      );
      expect(JSON.stringify(conversation.messages)).not.toContain(invalidId);
      current.research = {
        select: () => ({
          id: "previous-run",
          findings: [{ url: "https://old.example.invalid", quote: "Verificado." }],
          started: Date.now() + 1000,
        }),
        evidence: () => ({
          text: "Earlier page: https://old.example.invalid. Prior result only.",
          urls: ["https://old.example.invalid"],
        }),
        caller: () => "both",
        runtimeChanged: () => {},
        conversationRuns: () => [
          {
            id: "previous-run",
            urls: ["https://old.example.invalid"],
            status: "completed",
            started: Date.now(),
            finished: Date.now(),
            findings: [{ url: "https://old.example.invalid", quote: "Verificado." }],
            pending: [],
            summary: "",
          },
        ],
      } as unknown as import("./research-service").ResearchService;
      const id = "task-0";
      await current.updateBot({ botId: id, model: "ollama/ollama-fixture" });
      const query = await complete(
        id,
        "Cite a fonte da correção do teto, calcule a margem sobre a oferta com a URL da pesquisa anterior e diga o prazo de entrega.",
      );
      const turn = current.listQueue(id).deliveries.find((row) => row.id === query)?.turnId;
      const answer = (await current.readConversation(id)).messages.find(
        (m) => m.author === "assistant" && m.turnId === turn,
      )?.text;
      expect(received.get("ollama-fixture")).toContain("Earlier page");
      expect(answer).toContain("Correção do operador");
      expect(answer).toContain("A margem é de R$ 3 mil");
      expect(answer).toContain("https://old.example.invalid");
      expect(answer).toContain("Sem confirmação: O prazo de entrega.");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30000);

  it("lets a local model correct a rejected literal note within the same turn", async () => {
    const claim = "A entrega ficou para 31 de maio.";
    const replies: { applied?: boolean; error?: string; saved?: boolean; sourceId?: string }[] = [];
    let count = 0;
    const server = createServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      const send = (value: unknown) => res.end(JSON.stringify(value));
      if (req.url === "/v1/models") return send({ data: [{ id: "installed" }] });
      if (req.url === "/api/show") return send({ capabilities: ["completion", "tools"] });
      if (req.url === "/api/ps")
        return send({ models: [{ name: "installed", context_length: 16384 }] });
      if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const request = JSON.parse(Buffer.concat(chunks).toString());
      const text = request.messages[0].content;
      const id = text.match(/ID da mensagem atual:\s*(\S+)/u)?.[1];
      const last = request.messages.at(-1);
      if (last.role === "tool") replies.push(JSON.parse(last.content));
      ++count;
      if (count > 2)
        return send({
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: "Entrega registrada com a fonte." },
            },
          ],
        });
      const args = {
        command: "note",
        args: {
          sourceId: id,
          excerpt: count === 1 ? "Trecho inexistente." : claim,
          tag: "decided",
          text: claim,
        },
      };
      return send({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "attempt-" + count,
                  type: "function",
                  function: { name: "memory_operate", arguments: JSON.stringify(args) },
                },
              ],
            },
          },
        ],
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing test endpoint.");
    try {
      const { store, mailbox } = stores();
      const current = new AgentService(store, mailbox, fakeBrowser(), null, 30000, "ollama");
      service = current;
      current.providerSettings = new ProviderSettingsStore(join(root, "providers-test.json"), {
        encrypt() {
          throw Error("No secrets");
        },
        decrypt() {
          throw Error("No secrets");
        },
      });
      await current.providerSettings.load();
      await current.providerSettings.save({
        provider: "ollama",
        model: "installed",
        endpoint: `http://127.0.0.1:${address.port}/v1`,
        allowFileTool: false,
        contextWindow: 16384,
      });
      await current.initialize();
      const bot = await current.createBot();
      expect((await current.setMemoryStrategy(bot.id, "siesta")).effective).toBe("siesta");
      const sent = await current.sendMessage({ botId: bot.id, text: claim });
      await vi.waitFor(() =>
        expect(
          current.listQueue(bot.id).deliveries.find((d) => d.id === sent.deliveries[0].id)?.status,
        ).toBe("completed"),
      );
      expect(replies).toEqual([
        expect.objectContaining({ applied: false, error: "invalid_memory_arguments" }),
        expect.objectContaining({ saved: true, sourceId: sent.deliveries[0].id }),
      ]);
      expect(count).toBe(3);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it.each(["ollama", "lmstudio"] as const)(
    "P02 %s keeps the connected provider after two rejected candidates and sends after restart",
    async (provider) => {
      const received: string[] = [],
        reserves: number[] = [];
      let loaded = 3200;
      const server = createServer(async (req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/v1/models")
          return void res.end(JSON.stringify({ data: [{ id: "installed" }] }));
        if (req.url === "/api/show")
          return void res.end(JSON.stringify({ capabilities: ["completion"] }));
        if (req.url === "/api/ps")
          return void res.end(
            JSON.stringify({ models: [{ name: "installed:latest", context_length: loaded }] }),
          );
        if (req.url === "/api/v1/models")
          return void res.end(
            JSON.stringify({
              models: [
                {
                  key: "installed",
                  max_context_length: 32000,
                  loaded_instances: [{ id: "installed", config: { context_length: loaded } }],
                },
              ],
            }),
          );
        if (req.url === "/v1/chat/completions") {
          const body = [];
          for await (const part of req) body.push(part);
          const request = JSON.parse(Buffer.concat(body).toString());
          received.push(request.model);
          reserves.push(request.max_tokens);
          return void res.end(
            JSON.stringify({
              choices: [{ message: { content: "Recebido no modelo instalado." } }],
            }),
          );
        }
        res.writeHead(404).end();
      });
      const stopped = createServer();
      async function listen(target: typeof server) {
        await new Promise<void>((done) => target.listen(0, "127.0.0.1", done));
        const address = target.address();
        if (!address || typeof address === "string") throw Error("No test address");
        return `http://127.0.0.1:${address.port}/v1`;
      }
      const endpoint = await listen(server);
      const offline = await listen(stopped);
      await new Promise<void>((done) => stopped.close(() => done()));
      async function open() {
        const { store, mailbox } = stores();
        const current = new AgentService(store, mailbox, fakeBrowser(), null, 30000, provider);
        service = current;
        const settings = new ProviderSettingsStore(join(root, "provider-test.json"), {
          encrypt() {
            throw Error("Unexpected secret");
          },
          decrypt() {
            throw Error("Unexpected secret");
          },
        });
        await settings.load();
        current.providerSettings = settings;
        await current.initialize();
        return current;
      }
      try {
        let current = await open();
        const prior = {
          provider,
          endpoint,
          model: "installed",
          allowFileTool: false,
          contextWindow: 4096,
        };
        await current.configureProvider(prior);
        const bot = await current.createBot();
        await expect(current.configureProvider({ ...prior, model: "absent" })).rejects.toThrow(
          /model absent is unavailable/i,
        );
        await expect(current.configureProvider({ ...prior, endpoint: offline })).rejects.toThrow(
          /server unavailable/i,
        );
        expect(current.providerConnection(bot.model)).toMatchObject(prior);
        await current.stop();
        current = await open();
        expect(current.providerSettings?.list()).toEqual([{ ...prior, hasKey: false }]);
        expect(current.providerConnection(bot.model)).toMatchObject(prior);
        const sent = await current.sendMessage({
          botId: bot.id,
          text: "Traduza para português: received.",
        });
        await vi.waitFor(() =>
          expect(
            current.listQueue(bot.id).deliveries.find((r) => r.id === sent.deliveries[0].id)
              ?.status,
          ).toBe("completed"),
        );
        expect(
          (await current.readConversation(bot.id)).messages.some(
            (m) => m.text === "Recebido no modelo instalado.",
          ),
        ).toBe(true);
        expect(received).toEqual(["installed"]);
        expect(reserves).toEqual([800]);
        loaded = 1800;
        const oversized = await current.sendMessage({ botId: bot.id, text: "a".repeat(2400) });
        await vi.waitFor(() =>
          expect(
            current.listQueue(bot.id).deliveries.find((d) => d.id === oversized.deliveries[0].id),
          ).toMatchObject({ status: "failed", error: expect.stringMatching(/context/i) }),
        );
        expect(received).toEqual(["installed"]);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((done) => server.close(() => done()));
      }
    },
    30_000,
  );

  it.runIf(process.env.OPENBOT_PILOT_OLLAMA_MODEL)(
    "P01 hands a synthetic Codex conversation to an installed Ollama model and back",
    async () => {
      const model = process.env.OPENBOT_PILOT_OLLAMA_MODEL;
      if (!model) throw Error("Specify a local Ollama model.");
      process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Registrado.";
      const settings = new ProviderSettingsStore(join(root, "providers.json"), {
        encrypt() {
          throw Error("Local test needs no credentials");
        },
        decrypt() {
          throw Error("Local test needs no credentials");
        },
      });
      await settings.save({
        provider: "ollama",
        endpoint: process.env.OPENBOT_PILOT_OLLAMA_URL ?? "http://127.0.0.1:11434/v1",
        model,
        allowFileTool: false,
      });
      const open = async () => {
        const { store, mailbox } = stores();
        const current = new AgentService(store, mailbox, fakeBrowser());
        current.providerSettings = settings;
        await current.initialize();
        service = current;
        return current;
      };
      const complete = async (current: AgentService, text: string) => {
        const receipt = await current.sendMessage({ botId: "chief", text });
        const id = receipt.deliveries[0].id;
        const started = Date.now();
        while (Date.now() - started < 180000) {
          const item = current.listQueue("chief").deliveries.find((d) => d.id === id);
          if (item?.status === "completed") return id;
          if (item?.status === "failed" || item?.status === "interrupted")
            throw Error(item.error || item.status);
          await new Promise((r) => setTimeout(r, 100));
        }
        throw Error("Local model timed out");
      };
      let current = await open();
      await current.setMemoryStrategy("chief", "openbot");
      await complete(current, "Aprovei um teto de R$ 50 mil.");
      const sourceId = await complete(current, "Baixei o teto para R$ 35 mil.");
      await complete(current, "Recebi uma proposta de R$ 32 mil.");
      await current.stop();
      current = await open();
      await current.updateBot({ botId: "chief", model: `ollama/${model}` });
      const query =
        "Responda em português. Qual é o teto atual, qual é o ID exato da fonte dessa correção e a contratação está aprovada ou pendente? /no_think";
      const localDelivery = await complete(current, query);
      const localTurn = current
        .listQueue("chief")
        .deliveries.find((d) => d.id === localDelivery)?.turnId;
      const conversation = await current.readConversation("chief");
      const actual =
        conversation.messages.find((m) => m.author === "assistant" && m.turnId === localTurn)
          ?.text ?? "";
      console.log("P01 Ollama:", model, "source:", sourceId, "reply:", actual.slice(0, 700));
      expect(actual).toMatch(/35(?:[.,]000|\s*mil)/i);
      expect(actual).toContain(sourceId);
      expect(actual).toMatch(/pendent/i);
      expect(conversation.messages.find((m) => m.id === sourceId)?.text).toContain("35 mil");
      await current.updateBot({ botId: "chief", model: "gpt-5.6-luna" });
      await complete(current, "Retome a decisão.");
      const last = (await protocolMessages()).filter((r) => r.method === "turn/start").at(-1);
      expect(JSON.stringify(last?.params)).toContain(sourceId);
      expect(JSON.stringify(last?.params)).toContain("35 mil");
    },
    200000,
  );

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
    await waitFor(
      () =>
        events.some((event) => event.type === "turn-started") &&
        service?.listQueue("chief").deliveries[0]?.status === "running",
    );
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
    await waitFor(() => service?.listQueue("chief").deliveries[1]?.status === "running");
    expect((await protocolMessages()).filter((item) => item.method === "turn/start")).toHaveLength(
      2,
    );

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

    const first = await service.sendMessage({ botId: "chief", text: "First large task" });
    const second = await service.sendMessage({ botId: "chief", text: "Run after compaction" });
    const deliveries = [first.deliveries[0].id, second.deliveries[0].id];
    await waitFor(() =>
      deliveries.every((id) => mailbox.getDelivery(id)?.delivery.status === "completed"),
    );

    const lifecycle = (await protocolMessages())
      .filter((message) => ["turn/start", "thread/compact/start"].includes(String(message.method)))
      .map((message) => message.method);
    expect(lifecycle).toEqual(["turn/start", "thread/compact/start", "turn/start"]);
    expect(
      events.filter((event) => event.type === "turn-started").map((event) => event.turnId),
    ).toEqual(deliveries.map((id) => mailbox.getDelivery(id)?.delivery.turnId));
  });

  it("D02 reconstructs the current source immediately after two lossy compactions despite missing and late telemetry", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Registrado.";
    process.env.OPENBOT_FAKE_TWO_COMPACTIONS = "1";
    const { store, mailbox } = stores();
    const app = new AgentService(store, mailbox, fakeBrowser());
    service = app;
    await app.initialize();
    await app.setMemoryStrategy("chief", "openbot");
    async function turn(text: string) {
      const {
        deliveries: [{ id }],
      } = await app.sendMessage({ botId: "chief", text });
      await waitFor(() => {
        const status = mailbox.getDelivery(id)?.delivery;
        if (status?.status === "failed") throw Error(status.error ?? "Delivery failed");
        return status?.status === "completed";
      });
      return id;
    }
    const old = await turn("Defini o teto de R$ 63 mil.");
    const original = "Reduzi o teto para R$ 41 mil.";
    const source = await turn(original);
    for (const cycle of [1, 2]) {
      if (cycle === 2) await turn("Anote o recebimento da correspondência diária.");
      await waitFor(async () =>
        (await protocolMessages()).some((m) => m.fixture === "after-compact" && m.cycle === cycle),
      );
      const receipt = await turn("Redija uma nota retomando a verba que ficou vigente.");
      const calls = await protocolMessages();
      const sequence = calls.filter(
        (m) => m.method === "turn/start" || m.method === "thread/compact/start",
      );
      const compaction = sequence.findLastIndex((m) => m.method === "thread/compact/start");
      const next = sequence[compaction + 1]?.params as {
        clientUserMessageId: string;
        input: { text: string }[];
      };
      expect(next.clientUserMessageId).toBe(receipt);
      const payload = next.input[0].text;
      expect(payload).toContain("41 mil");
      expect(payload).toContain(source);
      expect(payload).not.toContain(old);
      expect(payload).not.toContain("63 mil");
      const snapshot = await app.readConversation("chief");
      expect(snapshot.messages.find((m) => m.id === source)?.text).toBe(original);
    }
    const calls = await protocolMessages();
    expect(calls.filter((m) => m.method === "thread/compact/start")).toHaveLength(2);
    expect(calls.filter((m) => m.fixture === "after-compact").map((m) => m.telemetry)).toEqual([
      "missing",
      "late-previous-turn",
    ]);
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

    const isSalesStart = (message: Record<string, unknown>) =>
      message.method === "turn/start" &&
      basename(String((message.params as Record<string, unknown>).cwd)) === "sales-outbound";
    await waitFor(async () => (await protocolMessages()).some(isSalesStart));
    const salesStart = (await protocolMessages()).find(isSalesStart);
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

  it.each([
    ["native", "openbot"],
    ["native", "siesta"],
    ["openbot", "native"],
    ["openbot", "siesta"],
    ["siesta", "native"],
    ["siesta", "openbot"],
  ])(
    "switches %s to %s with a delayed turn, then reopens the same conversation",
    async (from, to) => {
      const gate = join(root, "release-turn");
      process.env.OPENBOT_FAKE_RELEASE_FILE = gate;
      process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Resposta do turno anterior.";
      let deps = stores();
      service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
      await service.initialize();
      await service.setMemoryStrategy("chief", from);
      const sent = await service.sendMessage({ botId: "chief", text: "Traduza mesa para inglês." });
      const firstId = sent.deliveries[0].id;
      await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "running");
      expect((await service.setMemoryStrategy("chief", to)).effective).toBe(to);
      await writeFile(gate, "release");
      await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "completed");
      await service.stop();
      deps = stores();
      service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
      await service.initialize();
      expect(service.readMemoryStrategy("chief")).toMatchObject({ selected: to, effective: to });
      await deps.store.getOrCreate("another");
      expect(service.readMemoryStrategy("another").effective).toBe("native");
      await service.sendMessage({ botId: "chief", text: "Traduza porta para inglês." });
      await waitFor(() => service?.listQueue("chief").deliveries[1]?.status === "completed");
      const wire = (await protocolMessages()).filter((m) => m.method === "turn/start");
      expect(wire).toHaveLength(2);
      for (const [i, strategy] of [from, to].entries()) {
        const params = wire[i].params as {
          input: [{ text: string }];
          outputSchema?: unknown;
          threadId: string;
        };
        const text = params.input[0].text;
        expect((text.match(/ID da mensagem atual:/gu) ?? []).length).toBe(
          strategy === "siesta" ? 1 : 0,
        );
        if (strategy !== "siesta")
          expect(text).toBe(i === 0 ? "Traduza mesa para inglês." : "Traduza porta para inglês.");
        expect(params.outputSchema).toBeUndefined();
        const registrations = (await protocolMessages()).filter(
          (m) => m.method === "thread/start" || m.method === "thread/resume",
        );
        const tools = JSON.stringify(registrations.at(i === 0 ? 0 : -1)?.params);
        expect(tools.includes('"name":"memory"')).toBe(strategy === "siesta");
      }
      expect((await service.readConversation("chief")).messages.some((m) => m.id === firstId)).toBe(
        true,
      );
    },
  );

  it("withholds a native continuation using a removed note and reopens without the old wake", async () => {
    process.env.OPENBOT_FAKE_REMOVE_NOTE = "1";
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Registrado.";
    const deps = stores();
    service = new AgentService(deps.store, deps.mailbox, fakeBrowser());
    await service.initialize();
    await service.setMemoryStrategy("chief", "siesta");
    await service.sendMessage({ botId: "chief", text: "Lembre que o marcador é URUTAU-88." });
    await waitFor(() => service?.listQueue("chief").deliveries[0]?.status === "completed");
    await service.sendMessage({ botId: "chief", text: "Remova a nota do livro." });
    await waitFor(() => service?.listQueue("chief").deliveries[1]?.status === "interrupted");
    const tool = (await protocolMessages()).find((m) => m.id === "remove-test");
    expect(tool).toMatchObject({ result: { success: true } });
    const current = await service.readConversation("chief");
    expect(current.messages.some((m) => m.text.includes("STALE-CONTINUATION"))).toBe(false);
    await service.setQueuePaused("chief", false);
    await service.sendMessage({ botId: "chief", text: "Qual é o marcador?" });
    await waitFor(() => service?.listQueue("chief").deliveries[2]?.status === "completed");
    const requests = (await protocolMessages())
      .filter((m) => m.method === "turn/start")
      .map((m) => m.params as { threadId: string; input: unknown });
    expect(requests[1].threadId).not.toBe(requests[2].threadId);
    expect(JSON.stringify(requests[1].input)).toContain("URUTAU-88");
    expect(JSON.stringify(requests[2].input)).not.toContain("URUTAU-88");
  });

  it("merges a late thread read with a newer active stream", async () => {
    process.env.OPENBOT_FAKE_HOLD_INTERRUPTED_READ = "1";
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
    const activeTurnId = service.listQueue("chief").deliveries[1]?.turnId;
    expect(snapshot.activeTurnId).toBe(activeTurnId);
    expect(snapshot.messages).toContainEqual(
      expect.objectContaining({ turnId: activeTurnId, text: "Streaming", status: "streaming" }),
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

  it("D02 restores a missing provider thread under the same OpenBot conversation and cites its retained source", async () => {
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "OK";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await service.setMemoryStrategy("chief", "openbot");
    const first = await service.sendMessage({
      botId: "chief",
      text: "O marcador do projeto é IPÊ-27.",
    });
    const source = first.deliveries[0].id;
    await waitFor(() => mailbox.getDelivery(source)?.delivery.status === "completed");
    const old = (await store.getOrCreate("chief")).threadId!;
    await service.stop();
    process.env.OPENBOT_FAKE_MISSING_THREAD = old;
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = JSON.stringify({
      explanation: "",
      sources: ["mem:1"],
      unresolved: [],
    });
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    await service.sendMessage({ botId: "chief", text: "Qual foi o marcador do projeto?" });
    await waitFor(
      async () => (await protocolMessages()).filter((m) => m.method === "turn/start").length === 2,
    );
    const request = (await protocolMessages()).filter((m) => m.method === "turn/start").at(-1)!;
    expect(JSON.stringify(request.params)).toContain("mem:1");
    expect(JSON.stringify(request.params)).toContain("IPÊ-27");
    await waitFor(() => service?.listQueue("chief").deliveries.at(-1)?.status === "completed");
    expect((await store.getOrCreate("chief")).threadId).not.toEqual(old);
    const history = await service.readConversation("chief");
    expect(history.messages.filter((m) => m.id === source)).toHaveLength(1);
    expect(history.messages.at(-1)?.text).toContain(source);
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
let ordinaryTurnCount = 0;
let compactCount = 0;
let lastOrdinaryTurn = null;
const twoCompactions = process.env.OPENBOT_FAKE_TWO_COMPACTIONS === "1";
const turns = new Map();
const heldThreadReads = [];
let removedTurn;
let archivedThread = process.env.OPENBOT_FAKE_ARCHIVED_THREAD === "1";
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
      if (message.method === "config/read") write({ id:message.id, result:{config:{mcp_servers:{synthetic_unselected:{enabled:true}},plugins:{"unselected@test":{enabled:true}}}}});
      if (message.method === "mcpServerStatus/list") write({id:message.id,result:{data:(process.env.OPENBOT_FAKE_UNEXPECTED_MCP || (process.env.OPENBOT_FAKE_MCP_AFTER_TURN && turnCounter > 0)) ? [{name:"unknown",runtimeStatus:"connected",tools:{foreign:{}}}]:[],nextCursor:null}});
      if (message.method === "account/read") write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
      if (message.method === "account/rateLimits/read") write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1786563600 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1787040000 } }, rateLimitsByLimitId: null } });
      if (message.method === "model/list") write({ id: message.id, result: { data: [
        { model: "gpt-5.6-luna", displayName: "GPT-5.6 Luna", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
        { model: "gpt-5.6-terra", displayName: "GPT-5.6 Terra", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
        { model: "gpt-5.6-sol", displayName: "GPT-5.6 Sol", defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }, { reasoningEffort: "xhigh" }] }
      ] } });
      if (message.method === "plugin/list") write({ id: message.id, result: { marketplaces: [{ plugins: [{ id: "computer-use@openai-bundled", name: "computer-use", installed: true, enabled: true }] }] } });
      if (message.method === "thread/start") {
        const threadId = "thread-" + process.pid + "-" + (++threadCounter);
        write({ id: message.id, result: { thread: { id: threadId, turns: [] } } });
      }
      if (message.method === "thread/resume") {
        if (process.env.OPENBOT_FAKE_MISSING_THREAD === message.params.threadId)
          write({ id: message.id, error: { code: -32600, message: "no rollout found for thread " + message.params.threadId } });
        else if (archivedThread) write({ id: message.id, error: { code: -32600, message: "session " + message.params.threadId + " is archived. Run codex unarchive " + message.params.threadId + " to unarchive it first." } });
        else write({ id: message.id, result: { thread: { id: message.params.threadId, turns: [] } } });
      }
      if (message.method === "thread/unarchive") {
        archivedThread = false;
        write({ id: message.id, result: { thread: { id: message.params.threadId, turns: [] } } });
      }
      if (message.method === "thread/read") {
        const capturedTurns = JSON.parse(JSON.stringify([...turns.values()]));
        const respond = () => write({ id: message.id, result: { thread: { id: message.params.threadId, turns: capturedTurns } } });
        // Deliver the interrupted snapshot after the next stream delta on the same transport.
        if (process.env.OPENBOT_FAKE_HOLD_INTERRUPTED_READ && capturedTurns.at(-1)?.status === "interrupted") heldThreadReads.push(respond);
        else respond();
      }
      if (message.method === "turn/start") {
        const turnId = "turn-" + process.pid + "-" + (++turnCounter);
        ordinaryTurnCount++;
        lastOrdinaryTurn=turnId;
        turns.set(turnId, { id: turnId, status: "inProgress", items: [] });
        const respondToStart = () => write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        const startResponseDelay = Number(process.env.OPENBOT_FAKE_TURN_START_RESPONSE_DELAY || 0);
        if (startResponseDelay > 0) setTimeout(respondToStart, startResponseDelay);
        else respondToStart();
        write({ method: "turn/started", params: { threadId: message.params.threadId, turn: { id: turnId } } });
        if (process.env.OPENBOT_FAKE_WARNING) {
          write({ method: "warning", params: { threadId: message.params.threadId, message: process.env.OPENBOT_FAKE_WARNING } });
        }
        const timeline = [null,82000,1200,86000,null];
        const usage = twoCompactions ? timeline[ordinaryTurnCount-1] : process.env.OPENBOT_FAKE_CONTEXT_USAGE;
        if (usage != null) {
          const totalTokens = Number(usage);
          write({ method: "thread/tokenUsage/updated", params: { threadId: message.params.threadId, turnId, tokenUsage: { total: { totalTokens }, last: { totalTokens }, modelContextWindow: 100000 } } });
        }
        write({ method: "item/agentMessage/delta", params: { threadId: message.params.threadId, turnId, itemId: "message-" + turnId, delta: "Streaming" } });
        for (const respond of heldThreadReads.splice(0)) respond();
        if (process.env.OPENBOT_FAKE_AGENT_TOOL === "1" && turnCounter === 1) {
          setTimeout(() => write({ id: "agent-tool-1", method: "item/tool/call", params: { threadId: message.params.threadId, turnId, callId: "call-1", namespace: "openbot", tool: "send_message", arguments: { recipientBotIds: ["sales-outbound", "inbox-manager"], text: "Please prepare your reports.", paths: JSON.parse(process.env.OPENBOT_FAKE_AGENT_TOOL_PATHS || "[]") } } }), 30);
        }
        if (process.env.OPENBOT_FAKE_REMOVE_NOTE && turnCounter===2) {
          removedTurn={threadId:message.params.threadId,turnId};
          write({id:"remove-test",method:"item/tool/call",params:{...removedTurn,callId:"remove-test",namespace:"memory",tool:"operate",arguments:{command:"remove",args:{id:0}}}});
        } else if (process.env.OPENBOT_FAKE_AUTO_COMPLETE) {
          const finish = () => {
            if (process.env.OPENBOT_FAKE_RELEASE_FILE && !fs.existsSync(process.env.OPENBOT_FAKE_RELEASE_FILE)) {
              setTimeout(finish, 5);
              return;
            }
            const keys = message.params.outputSchema?.properties?.sources?.items?.enum;
            const text = message.params.outputSchema ? JSON.stringify({explanation:"", sources:keys || [], unresolved:[]}) : process.env.OPENBOT_FAKE_AUTO_COMPLETE;
            const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
            const turn = turns.get(turnId);
            if (turn) {
              turn.status = "completed";
              turn.items = [item];
            }
            write({ method: "item/completed", params: { threadId: message.params.threadId, turnId, item } });
            write({ method: "turn/completed", params: { threadId: message.params.threadId, turn: { id: turnId, status: "completed" } } });
          };
          setTimeout(finish, 20);
        }
      }
      if (message.id === "remove-test" && removedTurn) {
        write({method:"item/agentMessage/delta",params:{...removedTurn,itemId:"stale-after-mutation",delta:"STALE-CONTINUATION URUTAU-88"}});
        write({method:"turn/completed",params:{threadId:removedTurn.threadId,turn:{id:removedTurn.turnId,status:"completed"}}});
      }
      if (message.method === "thread/compact/start") {
        if (process.env.OPENBOT_FAKE_COMPACTION_ERROR === "1") {
          write({ id: message.id, error: { code: -32601, message: "Compaction unavailable" } });
          newline = buffer.indexOf("\\n");
          continue;
        }
        const turnId = "compact-turn-" + (++turnCounter);
        const item = { type: "contextCompaction", id: "compact-item-" + turnId };
        if (twoCompactions) {
          compactCount++;
          // The native summary deliberately omits the budget and its message ID.
          turns.clear();
          turns.set(turnId,{id:turnId,status:"completed",items:[{type:"agentMessage",id:"summary-"+turnId,text:"Correspondence was discussed."}]});
          const previous = lastOrdinaryTurn;
          const cycle = compactCount;
          setTimeout(()=>{
            if(cycle===2) write({method:"thread/tokenUsage/updated",params:{threadId:message.params.threadId,turnId:previous,tokenUsage:{last:{totalTokens:98000},total:{totalTokens:98000},modelContextWindow:100000}}});
            fs.appendFileSync(log,JSON.stringify({fixture:"after-compact",cycle,telemetry:cycle===1?"missing":"late-previous-turn"})+"\\n");
          },50);
        }
        write({ id: message.id, result: {} });
        write({ method: "turn/started", params: { threadId: message.params.threadId, turn: { id: turnId } } });
        write({ method: "item/started", params: { threadId: message.params.threadId, turnId, item } });
        write({ method: "item/completed", params: { threadId: message.params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: message.params.threadId, turn: { id: turnId, status: "completed" } } });
      }
      if (message.method === "turn/interrupt") {
        write({ id: message.id, result: {} });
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
