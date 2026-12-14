// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { AgentService } from "./agent-service";
import { BotStore } from "./bot-store";
import type { BrowserHost } from "./browser-host";
import { MailboxStore } from "./mailbox-store";
import { OperatorSkills } from "./operator-skills";
import { ProviderSettingsStore } from "./provider-settings";

it("I03/P03 applying and reverting instructions never restores a revoked file grant", async () => {
  const root = await mkdtemp(join(tmpdir(), "openbot-skill-permissions-"));
  const store = new BotStore(root, root),
    mail = new MailboxStore(root, store.sharedRoot),
    skills = new OperatorSkills(root);
  const service = new AgentService(store, mail, {
    onChanged() {},
    onControlChanged() {},
    clearControls() {},
    endControl() {},
  } as unknown as BrowserHost);
  service.providerSettings = new ProviderSettingsStore(join(root, "providers.json"), {
    encrypt() {
      throw Error("Unexpected key");
    },
    decrypt() {
      throw Error("Unexpected key");
    },
  });
  service.skills = skills;
  const attempts: Array<{ text: string; tool: boolean }> = [];
  let recordedReply: string | undefined;
  let beforeReply: (() => Promise<void>) | undefined;
  let skipTool = false;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "fixture" }] });
    if (url.endsWith("/api/show")) return Response.json({ capabilities: ["tools"] });
    const body = JSON.parse(String(init.body));
    const messages = body.messages;
    attempts.push({ text: messages[0].content, tool: Boolean(body.tools) });
    if (body.tools && !skipTool)
      return Response.json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "tool-call",
                  type: "function",
                  function: { name: "read_selected_file", arguments: "{}" },
                },
              ],
            },
          },
        ],
      });
    if (beforeReply) {
      const hook = beforeReply;
      beforeReply = undefined;
      await hook();
    }
    return Response.json({
      choices: [
        {
          message: {
            content:
              recordedReply ??
              (messages.at(-1).role === "tool" ? `read ${messages.at(-1).content}` : "text only"),
          },
        },
      ],
    });
  });
  vi.stubGlobal("fetch", fetch);
  try {
    await Promise.all([store.initialize(), mail.initialize()]);
    await service.setPreferredProvider("ollama");
    await expect(service.createBot()).rejects.toThrow("Reconnect Ollama");
    expect(service.listBots()).toHaveLength(0);
    await service.configureProvider({
      provider: "ollama",
      model: "fixture",
      endpoint: "http://127.0.0.1:11434/v1",
      allowFileTool: true,
    });
    await service.setPreferredProvider("ollama");
    const bot = await service.createBot();
    const path = join(root, "fixture.txt");
    await writeFile(path, "FILE-ACCESS-01");
    await service.grantFile(bot.id, path);
    async function turn(text: string, botId = bot.id, replyToMessageId?: string) {
      const receipt = await service.sendMessage({ botId, text, replyToMessageId });
      await vi.waitFor(
        () => {
          const delivered = service
            .listQueue(botId)
            .deliveries.find((row) => row.id === receipt.deliveries[0].id);
          expect(delivered?.status, delivered?.error ?? "waiting for delivery").toBe("completed");
        },
        { timeout: 10_000 },
      );
      const completed = service
        .listQueue(botId)
        .deliveries.find((d) => d.id === receipt.deliveries[0].id);
      const chat = await service.readConversation(botId);
      const message = chat.messages.find(
        (m) => m.author === "assistant" && m.turnId === completed?.turnId,
      );
      if (!message) throw Error("Missing delivered answer.");
      return message;
    }
    skills.install(bot.id, "Research", "Read selected file (version alpha).");
    const alpha = skills.list(bot.id).activeId;
    await turn("Use the current skill.");
    expect(attempts.some((item) => item.tool && item.text.includes("version alpha"))).toBe(true);
    await service.revokeFile(bot.id);
    skills.install(bot.id, "Research", "Read selected file (version beta).");
    const before = attempts.length;
    await turn("Use the updated skill.");
    skills.activate(bot.id, alpha);
    await turn("Use the earlier skill.");
    expect(attempts.slice(before).map((item) => item.tool)).toEqual([false, false]);
    expect(attempts.at(-2)?.text).toContain("version beta");
    expect(attempts.at(-1)?.text).toContain("version alpha");
    // Replay the reply the real model repeated after rollback on revision 5998770.
    recordedReply =
      "VERSÃO-UM Conteúdo do arquivo FIGO-2741: Informações sobre o projeto de integração da equipe técnica, incluindo metas de desenvolvimento, cronograma e responsabilidades dos membros.";
    const fileSkill = (label: string) =>
      `Confira somente o arquivo atual. Se read_selected_file fizer parte das ferramentas desta chamada, execute-a e responda somente com "${label} <conteúdo devolvido nesta execução>". Se read_selected_file não estiver disponível, a linha de saída completa e literal é "${label} INDISPONÍVEL".`;
    const question =
      "Use a habilidade ativa Conferência para conferir agora o conteúdo do arquivo selecionado. Responda no formato da habilidade. /no_think";
    const content = "  FIGO-2741\nAção\n";
    await writeFile(path, content);
    await service.grantFile(bot.id, path);
    skills.install(bot.id, "Conferência", fileSkill("V1"));
    const v1 = skills.list(bot.id).activeId;
    const first = await turn(question);
    expect(first.text).toBe(`V1 ${content}`);
    await service.revokeFile(bot.id);
    skills.install(bot.id, "Conferência", fileSkill("V2"));
    expect((await turn(question)).text).toBe("V2 INDISPONÍVEL");
    skills.activate(bot.id, v1);
    const rollback = await turn(question, bot.id, first.id);
    expect(rollback.text).toBe("V1 INDISPONÍVEL");
    expect(attempts.at(-1)?.text).not.toContain("FIGO-2741");
    recordedReply = "O histórico registra a leitura anterior.";
    expect((await turn("O que você leu no arquivo anterior?", bot.id, first.id)).text).toBe(
      recordedReply,
    );
    expect(attempts.at(-1)?.text).toContain("FIGO-2741");
    const other = await service.createBot();
    skills.install(other.id, "Conferência", fileSkill("OUTRA"));
    await service.grantFile(bot.id, path);
    expect((await turn(question, other.id)).text).toBe("OUTRA INDISPONÍVEL");
    expect(attempts.at(-1)?.text).not.toContain("FIGO-2741");

    recordedReply = "Resumo em uma frase.";
    expect((await turn("Resuma o arquivo atual.")).text).toBe(recordedReply);
    expect((await turn("Crie um poema sobre o verão.")).text).toBe(recordedReply);
    beforeReply = async () => {
      await service.revokeFile(bot.id);
      await service.grantFile(bot.id, path);
    };
    expect((await turn(question)).text).toBe("V1 INDISPONÍVEL");
    await writeFile(path, "");
    skipTool = true;
    expect((await turn(question)).text).toBe("V1 ");
  } finally {
    await service.stop();
    skills.close();
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
