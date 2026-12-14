// @vitest-environment node

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import type { AgentEvent } from "../shared/ipc";
import { AgentService } from "./agent-service";
import { CodexAppServerClient } from "./app-server-client";
import { BotStore } from "./bot-store";
import type { BrowserHost } from "./browser-host";
import * as cli from "./cli";
import { MailboxStore } from "./mailbox-store";

it("keeps Codex source-checked text out of live events and raw thread reads, while ordinary replies still stream", async () => {
  const root = await mkdtemp(join(tmpdir(), "openbot-native-memory-"));
  const threadId = "test-native-thread";
  const correct = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
  const wrong = "3fa85f64-5717-4562-b3fc-2c963f66afaa";
  const freeText = "A luz está acesa.";
  const events: AgentEvent[] = [];
  const turns: { id: string; status: string; items: object[] }[] = [];
  const requests: { outputSchema?: unknown }[] = [];
  let mode: "guarded" | "invalid" | "free" = "guarded";

  vi.spyOn(cli, "resolveCodexCli").mockResolvedValue({
    executable: "test-codex",
    version: "0.171.0",
  });
  vi.spyOn(cli, "resolveClaudeCli").mockRejectedValue(new Error("Not used in this test."));
  vi.spyOn(CodexAppServerClient.prototype, "start").mockImplementation(() => {});
  vi.spyOn(CodexAppServerClient.prototype, "notify").mockImplementation(() => {});
  vi.spyOn(CodexAppServerClient.prototype, "stop").mockResolvedValue();
  vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(async function <T>(
    this: CodexAppServerClient,
    method: string,
    raw?: unknown,
  ): Promise<T> {
    let result: unknown = {};
    if (method === "account/read") result = { account: { type: "chatgpt" } };
    if (method === "model/list")
      result = {
        data: [
          {
            id: "gpt-5.6-luna",
            model: "gpt-5.6-luna",
            displayName: "Test",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
      };
    if (method === "config/read") result = { config: {} };
    if (method === "mcpServerStatus/list") result = { data: [], nextCursor: null };
    if (method === "thread/start" || method === "thread/resume" || method === "thread/read")
      result = { thread: { id: threadId, turns: structuredClone(turns) } };
    if (method === "turn/start") {
      const params = raw as { outputSchema?: unknown; clientUserMessageId: string };
      requests.push(params);
      const current = mode;
      const turnId = `turn-${turns.length + 1}`;
      const itemId = `answer-${turnId}`;
      const commentary = {
        type: "agentMessage",
        id: `comment-${turnId}`,
        phase: "commentary",
        text: `Fonte temporária ${wrong}`,
      };
      const text =
        current === "free"
          ? freeText
          : JSON.stringify({
              sources: ["mem:1"],
              explanation: current === "invalid" ? wrong : "",
              unresolved: [],
            });
      const final = { type: "agentMessage", id: itemId, phase: "final_answer", text };
      const turn = { id: turnId, status: "inProgress", items: [] as object[] };
      turns.push(turn);
      const send = (name: string, fields: object) =>
        this.emit("notification", { method: name, params: { threadId, turnId, ...fields } });
      send("turn/started", { turn: { id: turnId, status: "inProgress", items: [] } });
      if (current !== "free") {
        send("item/started", { item: { ...commentary, text: "" } });
        send("item/agentMessage/delta", { itemId: commentary.id, delta: commentary.text });
        send("item/completed", { item: commentary });
        turn.items.push(commentary);
      }
      send("item/started", { item: { ...final, text: "" } });
      send("item/agentMessage/delta", {
        itemId,
        delta: current === "free" ? "A luz" : `{"sources":["mem:1"],"explanation":"${wrong}`,
      });
      // Simulate early notifications that arrive before turn/start returns its receipt.
      await new Promise((resolve) => setImmediate(resolve));
      setTimeout(() => {
        send("item/completed", { item: final });
        // Native thread/read remains independently authoritative on its side of the transport.
        // It may replay unvalidated JSON, previous commentary, or an incorrect transcription.
        turn.items.push(
          current === "free" ? final : { ...final, text: `Evidência copiada ${wrong}` },
        );
        turn.status = "completed";
        send("turn/completed", { turn: { id: turnId, status: "completed", items: [] } });
      }, 5);
      result = { turn: { id: turnId, status: "inProgress", items: [] } };
    }
    return result as T;
  });
  const browser = {
    onChanged() {},
    onControlChanged() {},
    clearControls() {},
    endControl() {},
  } as unknown as BrowserHost;
  async function open() {
    const store = new BotStore(root, root);
    const service = new AgentService(store, new MailboxStore(root, store.sharedRoot), browser);
    service.on("event", (event) => events.push(structuredClone(event)));
    await service.initialize();
    return { store, service };
  }
  let active: Awaited<ReturnType<typeof open>> | undefined;
  try {
    active = await open();
    const { store, service } = active;
    const bot = await store.getOrCreate("chief");
    await service.setMemoryStrategy(bot.id, "openbot");
    await store.taskMemory.capture(
      bot.id,
      {
        id: correct,
        author: "user",
        source: "user",
        status: "completed",
        text: "Baixei o teto para R$ 35 mil.",
        createdAt: new Date().toISOString(),
      },
      null,
    );
    const deliver = async (text: string, expected: string) => {
      const sent = await service.sendMessage({ botId: bot.id, text });
      await vi.waitFor(
        () =>
          expect(
            service.listQueue(bot.id).deliveries.find((d) => d.id === sent.deliveries[0].id)
              ?.status,
          ).toBe(expected),
        { timeout: 4000 },
      );
    };
    const expectClean = (value: unknown) => {
      const serialized = JSON.stringify(value);
      expect(serialized).not.toContain(wrong);
      expect(serialized).not.toContain("Fonte temporária");
      expect(serialized).not.toContain("Evidência copiada");
      expect(serialized).not.toContain("mem:1");
    };
    await deliver("Qual é o teto vigente e o ID da mensagem de origem da correção?", "completed");
    expect(requests.at(-1)?.outputSchema).toBeDefined();
    expectClean(events);
    const first = await service.readConversation(bot.id);
    expectClean(first.messages);
    expect(
      first.messages
        .filter((m) => m.author === "assistant")
        .map((m) => m.text)
        .join("\n"),
    ).toContain(correct);
    await store.taskMemory.capture(
      bot.id,
      {
        id: "marker-source",
        author: "user",
        source: "user",
        status: "completed",
        text: "O marcador do projeto é IPÊ-27.",
        createdAt: new Date().toISOString(),
      },
      null,
    );
    mode = "invalid";
    await deliver("Qual foi o marcador?", "completed");
    expect(requests.at(-1)?.outputSchema).toBeDefined();
    const markerTurn = (await service.readConversation(bot.id)).messages;
    expect(
      markerTurn.some(
        (message) =>
          message.author === "assistant" &&
          message.text === "Registro do operador: O marcador do projeto é IPÊ-27. [marker-source]",
      ),
    ).toBe(true);
    expectClean(markerTurn);
    expectClean(events);
    mode = "free";
    await deliver("Conte uma história de uma frase sobre uma luz.", "completed");
    expect(requests.at(-1)?.outputSchema).toBeUndefined();
    expect(
      events.some((event) => event.type === "conversation-delta" && event.delta === "A luz"),
    ).toBe(true);
    mode = "invalid";
    await deliver("Repita a origem da correção do teto na conversa.", "failed");
    expectClean(events);
    await service.stop();
    active = await open();
    const after = await active.service.readConversation(bot.id);
    expectClean(after.messages);
    const answers = after.messages.filter((m) => m.author === "assistant").map((m) => m.text);
    expect(answers.some((text) => text.includes(correct))).toBe(true);
    expect(answers).toContain(freeText);

    // Reopen the two crash boundaries: the CLI has a completed wire answer, but the host
    // lost its validated projection, either before or after persisting the native turn ID.
    const lookup = active.service
      .listQueue(bot.id)
      .deliveries.find((row) => row.turnId === turns[0].id);
    if (!lookup) throw Error("Missing lookup delivery.");
    const mailboxPath = join(root, "mailbox.json");
    const memoryPath = join(root, "task-memory", bot.id + ".sqlite");
    for (const persistedTurn of [turns[0].id, null]) {
      await active.service.stop();
      const memory = new DatabaseSync(memoryPath);
      memory
        .prepare(
          "DELETE FROM messages WHERE json_extract(data,'$.turnId')=? AND json_extract(data,'$.author')='assistant'",
        )
        .run(turns[0].id);
      memory.close();
      const mail = JSON.parse(await readFile(mailboxPath, "utf8"));
      const row = mail.deliveries.find((d: { id: string }) => d.id === lookup.id);
      row.status = persistedTurn ? "running" : "starting";
      row.turnId = persistedTurn;
      await writeFile(mailboxPath, JSON.stringify(mail));
      active = await open();
      const recovered = await active.service.readConversation(bot.id);
      expectClean(recovered.messages);
      expect(
        recovered.messages.some((m) => m.author === "assistant" && m.turnId === turns[0].id),
      ).toBe(false);
      expect(recovered.messages.some((m) => m.text === freeText)).toBe(true);
      expect(
        active.service.listQueue(bot.id).deliveries.find((d) => d.id === lookup.id)?.status,
      ).toBe("interrupted");
    }
  } finally {
    await active?.service.stop();
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
});
