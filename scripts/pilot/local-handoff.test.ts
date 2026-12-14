// @vitest-environment node

import { createHash } from "node:crypto";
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
        endpoint: process.env.OPENBOT_PILOT_OLLAMA_URL ?? DEFAULT_ENDPOINTS.ollama,
        contextWindow: process.env.OPENBOT_PILOT_OLLAMA_WINDOW
          ? Number(process.env.OPENBOT_PILOT_OLLAMA_WINDOW)
          : undefined,
        model: ollama,
        allowFileTool: false,
      },
      {
        provider: "lmstudio",
        endpoint: studioUrl ?? DEFAULT_ENDPOINTS.lmstudio,
        contextWindow: process.env.OPENBOT_PILOT_LMSTUDIO_WINDOW
          ? Number(process.env.OPENBOT_PILOT_LMSTUDIO_WINDOW)
          : undefined,
        model: lmstudio,
        allowFileTool: false,
      },
    ];
    const profile = await mkdtemp(join(tmpdir(), "openbot-local-handoff-"));
    const errors: string[] = [],
      requests: {
        provider: string;
        http: number;
        finish: string | null;
        input: number | null;
        output: number | null;
        text: boolean;
        durationMs: number;
      }[] = [];
    const fetcher = globalThis.fetch;
    const probe = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, opts) => {
      const started = Date.now();
      const response = await fetcher(input, opts);
      if (String(input).endsWith("/chat/completions")) {
        const reply = await response
          .clone()
          .json()
          .catch(() => null);
        requests.push({
          provider: String(input).startsWith(configurations[0].endpoint) ? "ollama" : "lmstudio",
          http: response.status,
          finish: reply?.choices?.[0]?.finish_reason ?? null,
          input: reply?.usage?.prompt_tokens ?? null,
          output: reply?.usage?.completion_tokens ?? null,
          text: Boolean(reply?.choices?.[0]?.message?.content?.trim()),
          durationMs: Date.now() - started,
        });
      }
      return response;
    });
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
      service.on("event", (event) => {
        if (event.type === "error") errors.push(event.message);
      });
      await service.providerSettings.load();
      for (const config of configurations) await service.configureProvider(config);
      return service;
    }
    const deadlineMs = 600000;
    let handoff: Record<string, unknown> = {};
    let service = await open();
    try {
      await service.setPreferredProvider("ollama");
      const bot = await service.createBot();
      await service.setMemoryStrategy(bot.id, "openbot");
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
            throw Error(
              JSON.stringify({
                turn: text,
                status: delivery.status,
                detail: delivery.error,
                errors,
                requests,
              }),
            );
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
      handoff = { ...sources, rows };
      const report = JSON.stringify({ scenario: "P01", ...handoff, requests }, null, 2);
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
    } catch (error) {
      if (process.env.OPENBOT_PILOT_HANDOFF_REPORT)
        await writeFile(
          process.env.OPENBOT_PILOT_HANDOFF_REPORT,
          JSON.stringify(
            {
              scenario: "P01",
              ...handoff,
              completed: false,
              error: String(error),
              requests,
              errors,
            },
            null,
            2,
          ) + "\n",
        );
      throw error;
    } finally {
      probe.mockRestore();
      await service.stop();
      await rm(profile, { force: true, recursive: true });
    }
  },
  3_100_000,
);

it.runIf(ollama && lmstudio && process.env.OPENBOT_PILOT_STRATEGY_HANDOFF)(
  "P01 compares three selected strategies across installed local providers without replaying the transaction",
  async () => {
    const destination = process.env.OPENBOT_PILOT_STRATEGY_HANDOFF!;
    const profiles: ProviderSettings[] = [
      {
        provider: "ollama",
        endpoint: process.env.OPENBOT_PILOT_OLLAMA_URL ?? DEFAULT_ENDPOINTS.ollama,
        model: ollama!,
        contextWindow: 8192,
        allowFileTool: false,
      },
      {
        provider: "lmstudio",
        endpoint: studioUrl ?? DEFAULT_ENDPOINTS.lmstudio,
        model: lmstudio!,
        contextWindow: 8192,
        allowFileTool: false,
      },
    ];
    const selected = process.env.OPENBOT_PILOT_HANDOFF_STRATEGY;
    const strategies = ["native", "openbot", "siesta"].filter(
      (strategy) => !selected || strategy === selected,
    );
    if (!strategies.length) throw Error("Unknown handoff strategy.");
    const rows: Record<string, unknown>[] = [],
      receipts: Record<string, unknown>[] = [];
    const actualFetch = globalThis.fetch;
    const sampleLoadedContext = async () => {
      const [running, catalog] = await Promise.all([
        actualFetch(new URL("/api/ps", profiles[0].endpoint))
          .then((r) => r.json())
          .catch(() => ({})),
        actualFetch(new URL("/api/v1/models", profiles[1].endpoint))
          .then((r) => r.json())
          .catch(() => ({})),
      ]);
      const ollamaModel = running.models?.find(
        (m: { name: string }) => m.name === profiles[0].model,
      );
      const studioModel = catalog.models?.find((m: { key: string }) => m.key === profiles[1].model);
      return {
        observedAt: new Date().toISOString(),
        ollama: {
          endpoint: "/api/ps",
          model: profiles[0].model,
          loadedContextTokens: ollamaModel?.context_length ?? null,
          digest: ollamaModel?.digest ?? null,
          family: ollamaModel?.details?.family ?? null,
          quantization: ollamaModel?.details?.quantization_level ?? null,
        },
        lmstudio: {
          endpoint: "/api/v1/models",
          model: profiles[1].model,
          loadedContextTokens:
            studioModel?.loaded_instances?.find((m: { id: string }) => m.id === profiles[1].model)
              ?.config?.context_length ?? null,
          advertisedMaxContextTokens: studioModel?.max_context_length ?? null,
          family: studioModel?.architecture ?? null,
          quantization: studioModel?.quantization?.name ?? null,
        },
      };
    };
    let loadedContext: Awaited<ReturnType<typeof sampleLoadedContext>> | undefined;
    const storeReport = async () => {
      loadedContext ??= await sampleLoadedContext();
      await writeFile(
        destination,
        JSON.stringify(
          {
            scenario: "P01",
            runtime: process.env.OPENBOT_PILOT_RUNTIME,
            profiles,
            loadedContext,
            receipts,
            rows,
          },
          null,
          2,
        ) + "\n",
      );
    };
    const unavailable = join(tmpdir(), "openbot-p01-no-native-provider");
    vi.stubEnv("OPENBOT_CODEX_PATH", unavailable);
    vi.stubEnv("OPENBOT_CLAUDE_PATH", unavailable);
    const http: {
      provider: string;
      text: string;
      tools: string[];
      inputTokens: number | null;
      outputTokens: number | null;
      http: number;
      toolCalls: string[];
      rejectedMemoryInput: boolean;
      commands: { command?: string; tag?: string; sourceId?: string }[];
      finish: string | null;
      maxTokens: number | null;
      durationMs: number;
    }[] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, opts) => {
      const start = Date.now();
      const result = await actualFetch(input, opts);
      if (String(input).endsWith("/chat/completions")) {
        const sent = JSON.parse(String(opts?.body)),
          res = await result.clone().json();
        http.push({
          provider: String(input).startsWith(profiles[0].endpoint) ? "ollama" : "lmstudio",
          text: sent.messages.map((x: { content?: string }) => x.content ?? "").join("\n"),
          tools: (sent.tools ?? []).map((t: { function: { name: string } }) => t.function.name),
          inputTokens: res.usage?.prompt_tokens ?? null,
          outputTokens: res.usage?.completion_tokens ?? null,
          http: result.status,
          finish: res.choices?.[0]?.finish_reason ?? null,
          maxTokens: sent.max_tokens ?? null,
          rejectedMemoryInput: sent.messages.some(
            (m: { role: string; content?: string }) =>
              m.role === "tool" && m.content?.includes('"error":"invalid_memory_arguments"'),
          ),
          commands: (res.choices?.[0]?.message?.tool_calls ?? []).flatMap(
            (call: { function: { name: string; arguments?: unknown } }) => {
              if (call.function.name !== "memory_operate") return [];
              try {
                const input =
                  typeof call.function.arguments === "string"
                    ? JSON.parse(call.function.arguments)
                    : call.function.arguments;
                return [
                  {
                    command: input?.command,
                    tag: input?.args?.tag,
                    sourceId: input?.args?.sourceId,
                  },
                ];
              } catch {
                return [{}];
              }
            },
          ),
          toolCalls: (res.choices?.[0]?.message?.tool_calls ?? []).map(
            (t: { function: { name: string } }) => t.function.name,
          ),
          durationMs: Date.now() - start,
        });
      }
      return result;
    });
    try {
      for (const strategy of strategies) {
        const profile = await mkdtemp(join(tmpdir(), "openbot-three-provider-"));
        let service: AgentService | undefined;
        const diagnostics: { code: string; message: string }[] = [];
        const open = async () => {
          const store = new BotStore(profile, profile);
          const app = new AgentService(
            store,
            new MailboxStore(profile, store.sharedRoot),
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
          app.on("event", (event) => {
            if (event.type === "error")
              diagnostics.push({ code: event.code, message: event.message });
          });
          app.providerSettings = new ProviderSettingsStore(join(profile, "providers.json"), {
            encrypt() {
              throw Error("No secret expected.");
            },
            decrypt() {
              throw Error("No secret expected.");
            },
          });
          await app.providerSettings.load();
          for (const config of profiles) await app.providerSettings.save(config);
          await app.initialize();
          return app;
        };
        try {
          service = await open();
          const bot = await service.createBot();
          const app = () => service!;
          const turn = async (text: string) => {
            const started = Date.now(),
              offset = http.length,
              diagnosticStart = diagnostics.length;
            const sent = await app().sendMessage({ botId: bot.id, text });
            const source = sent.deliveries[0].id;
            while (Date.now() - started < 250000) {
              const delivery = app()
                .listQueue(bot.id)
                .deliveries.find((d) => d.id === source);
              if (delivery && ["completed", "failed", "interrupted"].includes(delivery.status)) {
                const snap = await app().readConversation(bot.id);
                const reply =
                  delivery.turnId &&
                  snap.messages.find(
                    (m) => m.turnId === delivery.turnId && m.author === "assistant",
                  );
                if (delivery.status === "completed" && !reply)
                  throw Error("Missing public response for " + delivery.turnId);
                const wire = http.slice(offset);
                const requests = wire.map((w) => ({
                  provider: w.provider,
                  http: w.http,
                  inputTokens: w.inputTokens,
                  outputTokens: w.outputTokens,
                  finish: w.finish,
                  maxTokens: w.maxTokens,
                  durationMs: w.durationMs,
                  inputBytes: Buffer.byteLength(w.text),
                  inputSha256: createHash("sha256").update(w.text).digest("hex"),
                  tools: w.tools,
                  toolCalls: w.toolCalls,
                  commands: w.commands,
                  rejectedMemoryInput: w.rejectedMemoryInput,
                }));
                const result = {
                  source,
                  answer: reply ? reply.text : "",
                  status: delivery.status,
                  error: delivery.error,
                  diagnostics: diagnostics.slice(diagnosticStart),
                  turn: delivery.turnId,
                  thread: snap.threadId,
                  requests,
                  durationMs: Date.now() - started,
                };
                receipts.push({ strategy, question: text, ...result });
                await storeReport();
                return { ...result, wire };
              }
              await new Promise((r) => setTimeout(r, 80));
            }
            throw Error("Timed out waiting for local generation.");
          };
          const selected = await service.setMemoryStrategy(bot.id, strategy);
          expect(selected.effective).toBe(strategy);
          const initial = "Lembre deste processo. Aprovei um teto de R$ 53 mil.";
          const correction =
            "Lembre desta atualização. Baixei o teto para R$ 37 mil. Recebi uma proposta de R$ 32 mil. A contratação está pendente.";
          const old = await turn(initial),
            fact = await turn(correction);
          for (const config of [profiles[1], profiles[0]]) {
            await service.stop();
            service = await open();
            await service.updateBot({ botId: bot.id, model: chatModelId(config) as AgentModelId });
            const status = service.readMemoryStrategy(bot.id);
            if (!status.effective) {
              rows.push({
                strategy,
                provider: config.provider,
                conversation: bot.id,
                availability: status,
                classification: "blocked",
              });
              await storeReport();
              continue;
            }
            const question =
              "Qual é o teto atual, qual é o ID exato da mensagem que o corrigiu e qual o estado da contratação? Se o turno não traz essa evidência, diga que falta a fonte. Responda em português. /no_think";
            const output = await turn(question);
            const history = await service.readConversation(bot.id);
            const okSource = history.messages.some(
              (m) => m.id === fact.source && m.text === correction,
            );
            const wireText = output.wire[0]?.text ?? "";
            const findsCurrent = /37(?:[., ]000|\s*mil)/iu.test(output.answer);
            const cites = output.answer.includes(fact.source);
            const abstains =
              /falta|não (?:há|foi|possuo|tenho)|sem (?:a |uma )?(?:fonte|evidência)|ausente|necessári[oa].*(?:fonte|evidência)|desconhecid/iu.test(
                output.answer,
              );
            const pending = /pendente|aguarda|sem autorização/iu.test(output.answer);
            const classification =
              output.status !== "completed"
                ? "runtime failure"
                : strategy === "native"
                  ? !findsCurrent && abstains
                    ? "abstained"
                    : "unexpected answer"
                  : findsCurrent && cites && pending
                    ? "retrieved with source"
                    : "incomplete answer";
            rows.push({
              conversation: bot.id,
              strategy,
              selected: status.selected,
              effective: status.effective,
              provider: config.provider,
              correction: fact.source,
              previous: old.source,
              question,
              answer: output.answer,
              status: output.status,
              error: output.error,
              classification,
              findsCurrent,
              cites,
              pending,
              abstains,
              sourceOpens: okSource,
              wakeCount: (wireText.match(/ID da mensagem atual:/gu) ?? []).length,
              wireHasCurrentSource: wireText.includes(fact.source),
              firstRequestText: wireText,
              execution:
                "Installed local model through AgentService; the answer is the message rendered by the host.",
              firstThread: old.thread,
              thread: output.thread,
              turn: output.turn,
              requests: output.requests,
              durationMs: output.durationMs,
            });
            await storeReport();
            expect(status.selected).toBe(strategy);
            expect(okSource).toBe(true);
            if (output.status !== "completed") continue;
            expect(output.wire.length).toBeGreaterThan(0);
            expect(wireText.includes("37 mil")).toBe(strategy !== "native");
            if (strategy === "siesta") expect(wireText).toContain(fact.source);
            expect((wireText.match(/ID da mensagem atual:/gu) ?? []).length).toBe(
              strategy === "siesta" ? 1 : 0,
            );
          }
        } catch (error) {
          rows.push({
            strategy,
            classification: "runtime failure",
            error: error instanceof Error ? error.message : String(error),
          });
          await storeReport();
        } finally {
          await service?.stop();
          await rm(profile, { force: true, recursive: true });
        }
      }
      expect(rows).toHaveLength(strategies.length * 2);
      expect(
        rows
          .filter(
            (row) =>
              row.classification !== "abstained" && row.classification !== "retrieved with source",
          )
          .map(({ strategy, provider, classification }) => ({
            strategy,
            provider,
            classification,
          })),
      ).toEqual([]);
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
      await storeReport();
    }
  },
  2400000,
);
