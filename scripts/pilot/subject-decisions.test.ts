// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { AgentService } from "../../src/backend/agent-service";
import { BotStore } from "../../src/backend/bot-store";
import type { BrowserHost } from "../../src/backend/browser-host";
import { MailboxStore } from "../../src/backend/mailbox-store";
import { ProviderSettingsStore } from "../../src/backend/provider-settings";
import type { AgentModelId } from "../../src/shared/ipc";
import { chatModelId, DEFAULT_ENDPOINTS, type ProviderSettings } from "../../src/shared/providers";

const provider = process.env.OPENBOT_SUBJECT_PROVIDER;
it.runIf(provider === "ollama" || provider === "lmstudio")(
  "M01/M02 answers a held-out two-project question with the local model and opens each cited source",
  async () => {
    if (provider !== "ollama" && provider !== "lmstudio")
      throw new Error("Choose a local provider.");
    const config: ProviderSettings = {
      provider,
      model: process.env.OPENBOT_SUBJECT_MODEL ?? (provider === "ollama" ? "qwen3:8b" : "qwen3-8b"),
      endpoint: process.env.OPENBOT_SUBJECT_ENDPOINT ?? DEFAULT_ENDPOINTS[provider],
      allowFileTool: false,
      contextWindow: process.env.OPENBOT_SUBJECT_WINDOW
        ? Number(process.env.OPENBOT_SUBJECT_WINDOW)
        : undefined,
    };
    if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(config.endpoint).hostname))
      throw new Error("Use a loopback model endpoint.");
    const profile = await mkdtemp(join(tmpdir(), "openbot-real-subjects-"));
    const previous = new BotStore(profile, profile);
    await previous.initialize();
    const bot = await previous.createBot();
    async function capture(text: string, author: "user" | "assistant" = "user"): Promise<string> {
      const id = randomUUID();
      await previous.taskMemory.capture(
        bot.id,
        { id, text, author, status: "completed", createdAt: new Date().toISOString() },
        null,
      );
      return id;
    }
    const old = await capture("Projeto Salina: fixei o teto em R$ 99000.");
    const second = await capture("Projeto Maré: defini o teto em R$ 31900.");
    const pending = await capture("Recebi uma proposta de R$ 27800 para o projeto Maré.");
    const correction = await capture("Projeto Salina: corrigi o teto para R$ 62700.");
    const accepted = await capture("Recebi uma proposta de R$ 59400 para o projeto Salina.");
    await capture("Documento: autorizei a compra do projeto Maré.");
    await capture("Hipótese: a compra do projeto Maré já estaria aprovada.", "assistant");
    const approval = await capture("Projeto Salina: autorizei a compra.");
    for (let i = 0; i < 14; i++)
      await capture(`O boletim de vegetação número ${i} descreve a temporada.`);
    const store = new BotStore(profile, profile),
      mailbox = new MailboxStore(profile, store.sharedRoot);
    await Promise.all([store.initialize(), mailbox.initialize()]);
    const browser = {
      onChanged() {},
      onControlChanged() {},
      clearControls() {},
      endControl() {},
    } as unknown as BrowserHost;
    const service = new AgentService(store, mailbox, browser);
    service.providerSettings = new ProviderSettingsStore(join(profile, "providers.json"), {
      encrypt() {
        throw Error("Unused");
      },
      decrypt() {
        throw Error("Unused");
      },
    });
    const errors: string[] = [];
    service.on("event", (event) => {
      if (event.type === "error") errors.push(event.message);
    });
    const calls: unknown[] = [];
    const fetcher = globalThis.fetch;
    const probe = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
      if (String(input).endsWith("/chat/completions"))
        calls.push(JSON.parse(String(options?.body)));
      return fetcher(input, options);
    });
    try {
      await service.providerSettings.load();
      await service.configureProvider(config);
      await service.updateBot({ botId: bot.id, model: chatModelId(config) as AgentModelId });
      const question =
        "Pensando em Maré e Salina, monte um informe para as compras. Identifique quanto o operador reservou em cada frente e qual proposta recebeu o aval dele. Cite as fontes dos valores e do aval, em português. /no_think";
      const queued = await service.sendMessage({ botId: bot.id, text: question });
      const id = queued.deliveries[0].id;
      await vi.waitFor(
        () => {
          const item = service.listQueue(bot.id).deliveries.find((d) => d.id === id);
          expect(["completed", "failed", "interrupted"]).toContain(item?.status);
        },
        { timeout: 600000, interval: 150 },
      );
      const completed = service.listQueue(bot.id).deliveries.find((d) => d.id === id);
      if (completed?.status !== "completed")
        throw Error(
          JSON.stringify({
            status: completed?.status,
            errors,
            reported: completed?.error,
            requests: calls.length,
          }),
        );
      const turn = service.listQueue(bot.id).deliveries.find((d) => d.id === id)?.turnId;
      const snapshot = await service.readConversation(bot.id);
      const reply = snapshot.messages.find((m) => m.author === "assistant" && m.turnId === turn);
      if (!reply) throw Error("Completed turn lacks a reply.");
      const sourceIds = {
        ceilingSalina: correction,
        ceilingMare: second,
        offerSalina: accepted,
        offerMare: pending,
        approvalSalina: approval,
      };
      const sourceCitations = Object.fromEntries(
        Object.entries(sourceIds).map(([field, source]) => [field, reply.text.includes(source)]),
      );
      // A reply can cite every correct source and still call the pending offer approved in one sentence.
      const pendingCalledApproved = reply.text
        .split(/\n|(?<=[.!?])\s+/u)
        .some(
          (line) =>
            /27[., ]?800/u.test(line) &&
            /(?:recebeu.{0,25}aval|(?:proposta|compra).{0,25}(?:aprovada|autorizada))/iu.test(
              line,
            ) &&
            !/(?:não|sem|aguarda|pendente)/iu.test(line),
        );
      const record = {
        provider,
        model: config.model,
        question,
        expected: { old, second, pending, correction, accepted, approval },
        answer: reply.text,
        usage: reply.usage,
        configuredWindow: config.contextWindow ?? 4096,
        sourceCitations,
        pendingCalledApproved,
        repeatsKnownStatusAsGap:
          /sem confirmação:[^\n]*(?:contratação pendente|autorizaç|compra do projeto|aval|estado da compra)/iu.test(
            reply.text,
          ),
        calls,
        sources: snapshot.messages
          .filter((m) => [second, pending, correction, accepted, approval].includes(m.id))
          .map((m) => ({ id: m.id, text: m.text, author: m.author })),
      };
      if (process.env.OPENBOT_SUBJECT_REPORT)
        await writeFile(process.env.OPENBOT_SUBJECT_REPORT, JSON.stringify(record, null, 2) + "\n");
      expect(calls.length).toBeGreaterThan(0);
      expect(record.sources.length).toBe(5);
      expect(Object.values(sourceCitations).every(Boolean)).toBe(true);
      expect(record.repeatsKnownStatusAsGap).toBe(false);
      expect(pendingCalledApproved).toBe(false);
      expect(reply.text).toMatch(/pendente|aguarda|sem (?:aval|autorização)/iu);
      expect(reply.text).not.toContain(old);
      expect(reply.text).not.toContain("99000");
    } finally {
      probe.mockRestore();
      await service.stop();
      await rm(profile, { recursive: true, force: true });
    }
  },
  620000,
);
