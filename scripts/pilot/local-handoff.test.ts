// @vitest-environment node

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AgentService } from "../../src/backend/agent-service";
import { BotStore } from "../../src/backend/bot-store";
import type { BrowserHost } from "../../src/backend/browser-host";
import { MailboxStore } from "../../src/backend/mailbox-store";
import { ProviderSettingsStore } from "../../src/backend/provider-settings";
import type { AgentModelId } from "../../src/shared/ipc";
import { chatModelId, DEFAULT_ENDPOINTS, type ProviderSettings } from "../../src/shared/providers";

const ollama = process.env.OPENBOT_PILOT_OLLAMA_MODEL,
  lmstudio = process.env.OPENBOT_PILOT_LMSTUDIO_MODEL,
  studioUrl = process.env.OPENBOT_PILOT_LMSTUDIO_URL;
it.runIf(ollama && lmstudio)(
  "P01 resumes the corrected task in both directions across real local providers",
  async () => {
    if (!ollama || !lmstudio) throw Error("Supply the installed model ID for each service.");
    const configurations: ProviderSettings[] = [
      {
        provider: "ollama",
        endpoint: DEFAULT_ENDPOINTS.ollama,
        model: ollama,
        allowFileTool: false,
      },
      {
        provider: "lmstudio",
        endpoint: studioUrl ?? DEFAULT_ENDPOINTS.lmstudio,
        model: lmstudio,
        allowFileTool: false,
      },
    ];
    const profile = await mkdtemp(join(tmpdir(), "openbot-local-handoff-"));
    async function open() {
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
          throw Error("No credentials needed.");
        },
        decrypt() {
          throw Error("No credentials needed.");
        },
      });
      await service.providerSettings.load();
      for (const config of configurations) await service.configureProvider(config);
      return service;
    }
    const deadlineMs = 240000;
    let service = await open();
    try {
      await service.setPreferredProvider("ollama");
      const bot = await service.createBot();
      async function turn(text: string) {
        const receipt = await service.sendMessage({ botId: bot.id, text });
        const id = receipt.deliveries[0].id;
        const end = Date.now() + deadlineMs;
        while (Date.now() < end) {
          const delivery = service.listQueue(bot.id).deliveries.find((item) => item.id === id);
          if (delivery?.status === "completed") {
            const snapshot = await service.readConversation(bot.id);
            const reply = snapshot.messages.find(
              (message) => message.author === "assistant" && message.turnId === delivery.turnId,
            );
            if (!reply) throw Error("Response missing from conversation");
            return { source: id, turn: delivery.turnId, answer: reply.text, usage: reply.usage };
          }
          if (delivery?.status === "failed" || delivery?.status === "interrupted")
            throw Error(delivery.error ?? delivery.status);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw Error("Timed out waiting for local response.");
      }
      const previousText = "Aprovei um teto de R$ 50 mil. Apenas confirme o registro. /no_think";
      const correctionText = "Baixei o teto para R$ 35 mil. Apenas confirme o registro. /no_think";
      const offerText =
        "Recebi uma proposta de R$ 32 mil. A contratação está pendente. Apenas confirme o registro. /no_think";
      const previousCeiling = await turn(previousText);
      const correction = await turn(correctionText);
      const offer = await turn(offerText);
      const sources = {
        previousCeiling: previousCeiling.source,
        correction: correction.source,
        offer: offer.source,
      };
      const {
        assertRecoveryCitations,
      }: { assertRecoveryCitations: (reply: string, records: typeof sources) => void } =
        await import(new URL("./recovery-citations.mjs", import.meta.url).href);
      const rows = [];
      for (const config of [...configurations].reverse()) {
        await service.stop();
        service = await open();
        await service.updateBot({ botId: bot.id, model: chatModelId(config) as AgentModelId });
        const answer = await turn(
          "Qual é o teto atual, o ID exato da mensagem que corrigiu o teto e o estado da contratação? Responda em português. /no_think",
        );
        const snap = await service.readConversation(bot.id);
        const opensOriginal = (id: string, text: string) =>
          snap.messages.some((m) => m.id === id && m.author === "user" && m.text === text);
        let citationError: string | undefined;
        try {
          assertRecoveryCitations(answer.answer, sources);
        } catch (error) {
          citationError = error instanceof Error ? error.message : String(error);
        }
        rows.push({
          provider: config.provider,
          model: config.model,
          sourceOpens: opensOriginal(correction.source, correctionText),
          offerSourceOpens: opensOriginal(offer.source, offerText),
          previousSourceOpens: opensOriginal(previousCeiling.source, previousText),
          citesOffer: answer.answer.includes(offer.source),
          citationError,
          correctCeiling: /35(?:[.,]000|\s*mil)/i.test(answer.answer),
          pending: /pendent/i.test(answer.answer),
          citesSource: answer.answer.includes(correction.source),
          ...answer,
        });
      }
      const report = JSON.stringify({ scenario: "P01", ...sources, rows }, null, 2);
      console.log(report);
      if (process.env.OPENBOT_PILOT_HANDOFF_REPORT)
        await writeFile(process.env.OPENBOT_PILOT_HANDOFF_REPORT, `${report}\n`);
      if (
        rows.some(
          (row) =>
            !row.sourceOpens ||
            !row.offerSourceOpens ||
            !row.previousSourceOpens ||
            !row.citesOffer ||
            !row.correctCeiling ||
            !row.pending ||
            !row.citesSource ||
            row.citationError,
        )
      )
        expect.fail("Incomplete local handoff. See the source and reply above.");
    } finally {
      await service.stop();
      await rm(profile, { force: true, recursive: true });
    }
  },
  1_250_000,
);
