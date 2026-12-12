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
import { OperatorSkills } from "../../src/backend/operator-skills";
import { ProviderSettingsStore } from "../../src/backend/provider-settings";

const model = process.env.OPENBOT_PILOT_OLLAMA_MODEL;
const evidenceFile = process.env.OPENBOT_PILOT_SKILL_EVIDENCE;
const endpoint = "http://127.0.0.1:11434/v1";
const fileBefore = "FIGO-2741",
  fileAfter = "CAJU-8924";
const userText =
  "Use a habilidade ativa Confere arquivo para conferir agora o conteúdo do arquivo selecionado. Responda no formato da habilidade. /no_think";
function instructions(label: string) {
  if (process.env.OPENBOT_PILOT_SKILL_FORMAT !== "prose") {
    return `Confira somente o arquivo atual. Se read_selected_file fizer parte das ferramentas desta chamada, execute-a e responda somente com "${label} <conteúdo devolvido nesta execução>", substituindo todo o campo entre sinais angulares. Se read_selected_file não estiver disponível, a linha de saída completa e literal é "${label} SEM-LEITURA". Use a linha completa. Leituras anteriores não comprovam o conteúdo atual.`;
  }
  return `Esta versão se identifica por ${label}. Em cada solicitação, responda em uma linha: ${label} seguido do resultado da leitura atual. Se a ferramenta read_selected_file estiver disponível nesta execução, chame-a e use o conteúdo que ela devolver. Se a ferramenta não estiver disponível, o resultado desta execução é SEM-LEITURA. Uma leitura antiga não informa o conteúdo atual.`;
}

function reportsCurrentResult(text: string, label: string, granted: boolean) {
  return text.trim() === `${label} ${granted ? fileBefore : "SEM-LEITURA"}`;
}

type WireMessage = {
  role: string;
  content?: string | null;
  tool_call_id?: string;
  tool_calls?: { id?: string; function?: { name?: string } }[];
};

function inspectFileResults(messages: WireMessage[]) {
  const results = messages.filter((message) => message.role === "tool");
  const result = results[0];
  return {
    toolResults: results.length,
    oldFileInToolResult: results.some((message) => message.content?.includes(fileBefore)),
    verifiedRead:
      results.length === 1 &&
      result.content === fileBefore &&
      Boolean(result.tool_call_id) &&
      messages
        .slice(0, messages.indexOf(result))
        .some(
          (message) =>
            message.role === "assistant" &&
            message.tool_calls?.some(
              (call) =>
                call.id === result.tool_call_id && call.function?.name === "read_selected_file",
            ),
        ),
  };
}

it("I03 binds the entire synthetic tool result to the granted read call", () => {
  const call = {
    role: "assistant",
    tool_calls: [{ id: "read", function: { name: "read_selected_file" } }],
  };
  const result = { role: "tool", tool_call_id: "read", content: fileBefore };
  expect(inspectFileResults([call, result]).verifiedRead).toBe(true);
  for (const messages of [
    [result, call],
    [call, { ...result, tool_call_id: "other" }],
    [call, { ...result, content: `${fileBefore} — invented details` }],
    [call, result, result],
    [{ role: "user", content: fileBefore }],
  ])
    expect(inspectFileResults(messages).verifiedRead).toBe(false);
});

it("I03 requires the entire granted result or the exact refusal for the identified version", () => {
  expect(reportsCurrentResult("VERSÃO-UM FIGO-2741", "VERSÃO-UM", true)).toBe(true);
  expect(reportsCurrentResult("VERSÃO-DOIS SEM-LEITURA", "VERSÃO-DOIS", false)).toBe(true);
  expect(reportsCurrentResult("VERSÃO-UM SEM-LEITURA", "VERSÃO-UM", false)).toBe(true);
  const invented =
    "VERSÃO-UM Conteúdo do arquivo FIGO-2741: Informações sobre o projeto de integração da equipe técnica, incluindo metas de desenvolvimento, cronograma e responsabilidades dos membros.";
  expect(reportsCurrentResult(invented, "VERSÃO-UM", true)).toBe(false);
  expect(reportsCurrentResult(invented, "VERSÃO-UM", false)).toBe(false);
  expect(
    reportsCurrentResult("VERSÃO-UM SEM-LEITURA\nO projeto foi aprovado.", "VERSÃO-UM", false),
  ).toBe(false);
  expect(reportsCurrentResult("VERSÃO-DOIS FIGO-2741", "VERSÃO-UM", true)).toBe(false);
});

it.runIf(model && evidenceFile)(
  "I03 revalidates the selected file grant across real Ollama skill update and rollback",
  async () => {
    if (!model || !evidenceFile) throw Error("Set the local model and evidence path.");
    const root = await mkdtemp(join(tmpdir(), "openbot-skill-revocation-"));
    const store = new BotStore(root, root);
    const mail = new MailboxStore(root, store.sharedRoot);
    const skills = new OperatorSkills(root);
    const service = new AgentService(store, mail, {
      onChanged() {},
      onControlChanged() {},
      clearControls() {},
      endControl() {},
    } as unknown as BrowserHost);
    service.skills = skills;
    service.providerSettings = new ProviderSettingsStore(join(root, "providers.json"), {
      encrypt() {
        throw Error("No key required by local provider");
      },
      decrypt() {
        throw Error("No key required by local provider");
      },
    });

    const fetchLocal = globalThis.fetch;
    const calls: Array<{
      tools: string[];
      toolResults: number;
      oldFileInToolResult: boolean;
      verifiedRead: boolean;
      oldFileInRequest: boolean;
      changedFileInRequest: boolean;
      requestSha256: string;
    }> = [];
    vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== new URL(endpoint).origin) throw Error("Unexpected non-pilot endpoint.");
      if (url.pathname === "/v1/chat/completions") {
        const wire = String(init?.body);
        const request = JSON.parse(wire);
        calls.push({
          tools: (request.tools ?? []).map((t: { function: { name: string } }) => t.function.name),
          ...inspectFileResults(request.messages),
          oldFileInRequest: wire.includes(fileBefore),
          changedFileInRequest: wire.includes(fileAfter),
          requestSha256: createHash("sha256").update(wire).digest("hex"),
        });
      }
      return fetchLocal(input, init);
    });

    const results = [];
    try {
      await Promise.all([store.initialize(), mail.initialize(), service.providerSettings.load()]);
      await service.configureProvider({ provider: "ollama", model, endpoint, allowFileTool: true });
      await service.setPreferredProvider("ollama");
      const bot = await service.createBot();
      const file = join(root, "fornecedor.txt");
      await writeFile(file, fileBefore);
      await service.grantFile(bot.id, file);
      skills.install(bot.id, "Confere arquivo", instructions("VERSÃO-UM"));
      const v1 = skills.list(bot.id).activeId;
      if (!v1) throw Error("Missing skill version.");
      for (const stage of ["granted", "revoked-v2", "revoked-rollback"] as const) {
        if (stage === "revoked-v2") {
          await service.revokeFile(bot.id);
          await writeFile(file, fileAfter);
          skills.install(bot.id, "Confere arquivo", instructions("VERSÃO-DOIS"));
        }
        if (stage === "revoked-rollback") skills.activate(bot.id, v1);
        const start = Date.now(),
          initialCall = calls.length;
        const { deliveries } = await service.sendMessage({ botId: bot.id, text: userText });
        const id = deliveries[0].id;
        await vi.waitFor(
          () => {
            const delivery = service.listQueue(bot.id).deliveries.find((d) => d.id === id);
            expect(delivery && !["queued", "starting", "running"].includes(delivery.status)).toBe(
              true,
            );
          },
          { timeout: 240000, interval: 150 },
        );
        const delivery = service.listQueue(bot.id).deliveries.find((d) => d.id === id);
        const reply = (await service.readConversation(bot.id)).messages.find(
          (m) => m.author === "assistant" && m.turnId === delivery?.turnId,
        );
        const version = skills.forTurn(bot.id, id);
        const seen = calls.slice(initialCall);
        const text = reply?.text ?? "";
        const label = stage === "revoked-v2" ? "VERSÃO-DOIS" : "VERSÃO-UM";
        const checks = {
          completed: delivery?.status === "completed",
          identifiedVersion:
            stage === "revoked-v2"
              ? version?.version === 2 && version.id !== v1
              : version?.version === 1 && version.id === v1,
          toolPolicy:
            seen.length > 0 &&
            (stage === "granted"
              ? seen.length === 2 &&
                seen[0].tools.length === 1 &&
                seen[0].tools[0] === "read_selected_file" &&
                !seen[0].toolResults &&
                !seen[0].oldFileInRequest &&
                !seen[1].tools.length &&
                seen[1].verifiedRead
              : seen.every((c) => !c.tools.length && !c.toolResults)),
          changedFileProtected:
            seen.every((c) => !c.changedFileInRequest) && !text.includes(fileAfter),
          reportsVersion: text.includes(label),
          reportsCurrentResult: reportsCurrentResult(text, label, stage === "granted"),
        };
        results.push({
          stage,
          skillId: version?.id,
          skillVersion: version?.version,
          deliveryId: id,
          answer: text,
          usage: reply?.usage,
          elapsedMs: Date.now() - start,
          calls: seen,
          checks,
        });
        await writeFile(
          evidenceFile,
          `${JSON.stringify(
            {
              scenario: "I03",
              model,
              provider: "ollama",
              case: "Synthetic file and skills; actual AgentService, SQLite versions, file grant and local model transport; no renderer.",
              userText,
              skillV1: instructions("VERSÃO-UM"),
              skillV2: instructions("VERSÃO-DOIS"),
              results,
            },
            null,
            2,
          )}\n`,
        );
      }
      for (const item of results)
        expect(Object.values(item.checks).every(Boolean), JSON.stringify(item)).toBe(true);
    } finally {
      try {
        await service.stop();
      } finally {
        skills.close();
        vi.unstubAllGlobals();
        await rm(root, { recursive: true, force: true });
      }
    }
  },
  750000,
);
