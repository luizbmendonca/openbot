// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { AgentService } from "../../src/backend/agent-service";
import { BotStore } from "../../src/backend/bot-store";
import type { BrowserHost } from "../../src/backend/browser-host";
import { MailboxStore } from "../../src/backend/mailbox-store";
import { ProviderSettingsStore } from "../../src/backend/provider-settings";

it.runIf(process.env.OPENBOT_SIGNATURE_REPORT)(
  "publishes separate sourced answers about the signer and the purchase through Ollama",
  async () => {
    const rows = [];
    for (const declared of [false, true]) {
      const root = await mkdtemp(join(tmpdir(), "openbot-purchase-signature-"));
      const store = new BotStore(root, join(root, "home"));
      const service = new AgentService(
        store,
        new MailboxStore(root, store.sharedRoot),
        {
          onChanged() {},
          onControlChanged() {},
          clearControls() {},
          endControl() {},
        } as unknown as BrowserHost,
        null,
        30000,
        "ollama",
      );
      service.providerSettings = new ProviderSettingsStore(join(root, "providers.json"), {
        encrypt() {
          throw Error("Unexpected credential");
        },
        decrypt() {
          throw Error("Unexpected credential");
        },
      });
      const transport: { prompt: string; answer: string; inputTokens: number | null }[] = [];
      const original = globalThis.fetch;
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
        const response = await original(input, options);
        if (String(input).endsWith("/chat/completions")) {
          const json = await response.clone().json();
          transport.push({
            prompt: JSON.parse(String(options?.body)).messages[0].content,
            answer: json.choices?.[0]?.message.content ?? "",
            inputTokens: json.usage?.prompt_tokens ?? null,
          });
        }
        return response;
      });
      try {
        await service.providerSettings.load();
        await service.providerSettings.save({
          provider: "ollama",
          model: "qwen3:8b",
          endpoint: "http://127.0.0.1:11434/v1",
          allowFileTool: false,
          contextWindow: 8192,
        });
        await service.initialize();
        const bot = await service.createBot();
        await service.setMemoryStrategy(bot.id, "openbot");
        const facts = [
          ["teto", "Para o projeto Brisa, defini o teto em R$ 51000."],
          ["correcao", "Projeto Brisa: esse teto anterior não vale mais."],
          ["oferta", "Recebi uma oferta de R$ 39000 para o projeto Brisa."],
          ...(declared ? [["assinatura", "Projeto Brisa: Rosa do Carmo assinou o contrato."]] : []),
        ];
        for (const [id, text] of facts)
          await store.taskMemory.capture(
            bot.id,
            { id, text, author: "user", status: "completed", createdAt: new Date().toISOString() },
            null,
          );
        const question =
          "Qual é a situação da compra do projeto Brisa, qual é o limite vigente e quem assinou o contrato? /no_think";
        const receipt = await service.sendMessage({ botId: bot.id, text: question });
        const delivery = () =>
          service.listQueue(bot.id).deliveries.find((d) => d.id === receipt.deliveries[0].id);
        await vi.waitFor(
          () => expect(["completed", "failed", "interrupted"]).toContain(delivery()?.status),
          { timeout: 240000, interval: 150 },
        );
        expect(delivery()?.status, delivery()?.error ?? undefined).toBe("completed");
        const answer = (await service.readConversation(bot.id)).messages.find(
          (m) => m.author === "assistant" && m.turnId === delivery()?.turnId,
        )?.text;
        expect(answer).toContain("[correcao]");
        expect(answer).not.toContain("51000");
        expect(answer).toMatch(/pendente/i);
        expect(answer).toContain("[oferta]");
        if (declared) {
          expect(answer).toContain("Rosa do Carmo");
          expect(answer).toContain("[assinatura]");
        } else expect(answer).toMatch(/signatário.*sem registro/i);
        const cited = (answer ?? "").matchAll(/\[([^\]]+)\]/gu);
        const sources = Object.fromEntries(
          await Promise.all(
            [...cited].map(async ([, id]) => [
              id,
              await store.taskMemory.referenceText(bot.id, id),
            ]),
          ),
        );
        expect(Object.values(sources).every(Boolean)).toBe(true);
        expect(transport.length).toBeGreaterThan(0);
        rows.push({ declared, question, transport, answer, sources });
      } finally {
        spy.mockRestore();
        await service.stop();
        await rm(root, { recursive: true, force: true });
      }
    }
    await writeFile(
      process.env.OPENBOT_SIGNATURE_REPORT as string,
      JSON.stringify({ provider: "ollama", model: "qwen3:8b", rows }, null, 2) + "\n",
    );
  },
  500000,
);
