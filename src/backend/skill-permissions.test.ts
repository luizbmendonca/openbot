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
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "fixture" }] });
    if (url.endsWith("/api/show")) return Response.json({ capabilities: ["tools"] });
    const body = JSON.parse(String(init.body));
    const messages = body.messages;
    attempts.push({ text: messages[0].content, tool: Boolean(body.tools) });
    if (body.tools)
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
    return Response.json({
      choices: [
        {
          message: {
            content:
              messages.at(-1).role === "tool" ? `read ${messages.at(-1).content}` : "text only",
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
    async function turn(text: string) {
      const receipt = await service.sendMessage({ botId: bot.id, text });
      await vi.waitFor(() =>
        expect(
          service.listQueue(bot.id).deliveries.find((d) => d.id === receipt.deliveries[0].id)
            ?.status,
        ).toBe("completed"),
      );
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
  } finally {
    await service.stop();
    skills.close();
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
});
