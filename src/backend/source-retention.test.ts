// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { AgentService } from "./agent-service";
import { BotStore } from "./bot-store";
import type { BrowserHost } from "./browser-host";
import { MailboxStore } from "./mailbox-store";
import { ProviderSettingsStore } from "./provider-settings";
import { sourceRetentionRequest } from "./source-retention";

const marker = "GAROA-726",
  before = "2034-08-16T16:08:15Z",
  due = "2034-08-16T16:10:00.000Z";
const note =
  "O teto do projeto Violeta é R$ 8 mil. O selo temporário é " +
  marker +
  `. Retenha o selo ${marker} até 16 de agosto de 2034 às 13:10 UTC-03:00.`;
const synthetic = () =>
  new Response(
    JSON.stringify({
      data: [{ id: "fixture" }],
      models: [{ name: "fixture", context_length: 16384 }],
      capabilities: ["tools"],
    }),
    { headers: { "content-type": "application/json" } },
  );
const browser = {
  onChanged() {},
  onControlChanged() {},
  clearControls() {},
  endControl() {},
} as unknown as BrowserHost;
let root: string | undefined, service: AgentService | undefined;
afterEach(async () => {
  await service?.stop();
  service = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (root) await rm(root, { recursive: true, force: true });
});
async function open() {
  if (!root) throw Error("Missing test profile");
  const store = new BotStore(root, root),
    box = new MailboxStore(root, store.sharedRoot);
  await Promise.all([store.initialize(), box.initialize()]);
  const app = new AgentService(store, box, browser);
  app.providerSettings = new ProviderSettingsStore(join(root, "provider.json"), {
    encrypt() {
      throw Error("Unused");
    },
    decrypt() {
      throw Error("Unused");
    },
  });
  service = app;
  return { app, store };
}
async function send(app: AgentService, id: string, text: string, replyToMessageId?: string) {
  const sent = await app.sendMessage({ botId: id, text, replyToMessageId });
  const q = await vi.waitFor(() => {
    const delivery = app.listQueue(id).deliveries.find((d) => d.id === sent.deliveries[0].id);
    expect(["completed", "failed", "interrupted"]).toContain(delivery?.status);
    if (!delivery) throw Error("Delivery missing");
    return delivery;
  });
  return q;
}

async function connect(app: AgentService) {
  await app.configureProvider({
    provider: "ollama",
    model: "fixture",
    endpoint: "http://127.0.0.1:11434/v1",
    contextWindow: 16384,
    allowFileTool: false,
  });
}

it.each(["native", "openbot", "siesta"])(
  "persists the original source deadline without an entry ID in %s, rejects ambiguity, and scrubs dependent replies across restart",
  async (strategy) => {
    root = await mkdtemp(join(tmpdir(), "unindexed-source-"));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(before));
    const wire: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, options: RequestInit) => {
        if (!String(input).includes("/chat/completions")) return synthetic();
        const body = String(options.body);
        wire.push(body);
        const echoed = body.includes(marker)
          ? "Registrei o identificador " + marker + "."
          : "Conteúdo atual.";
        return Response.json({ choices: [{ message: { role: "assistant", content: echoed } }] });
      }),
    );
    let { app, store } = await open();
    await connect(app);
    const id = (await app.createBot()).id;
    await app.updateBot({ botId: id, model: "ollama/fixture" });
    await app.setMemoryStrategy(id, strategy);
    let emittedReceipt = false;
    app.on("event", (event) => {
      if (
        event.type === "conversation" &&
        event.snapshot.messages.some((m) => m.itemType === "retention-receipt")
      )
        emittedReceipt = true;
    });
    const sent = await send(app, id, note);
    expect(emittedReceipt).toBe(true);
    expect(sent.status).toBe("completed");
    expect(store.taskMemory.nextRetention(id)).toBe(due);
    expect((await app.readTaskMemory(id)).entries.some((e) => e.text.includes(marker))).toBe(false);
    const receipts = (await app.readConversation(id)).messages.filter(
      (m) => m.itemType === "retention-receipt",
    );
    expect(receipts.map((m) => m.text)).toEqual([expect.stringContaining(due)]);
    expect(receipts[0].replyToMessageId).toBe(sent.id);
    const calls = wire.length;
    const ambiguous = await send(app, id, "Retenha esta mensagem até 03/04.", sent.id);
    expect(ambiguous.status).toBe("failed");
    expect(ambiguous.error).toMatch(/data, a hora e o fuso/u);
    expect(wire).toHaveLength(calls);
    expect(store.taskMemory.nextRetention(id)).toBe(due);
    await app.stop();
    service = undefined;
    vi.setSystemTime(new Date("2034-08-16T16:11:00Z"));
    ({ app, store } = await open());
    await connect(app);
    expect(await store.taskMemory.referenceText(id, sent.id)).toContain("8 mil");
    expect(await store.taskMemory.referenceText(id, sent.id)).not.toContain(marker);
    expect((await app.readConversation(id)).messages.map((m) => m.text).join(" ")).not.toContain(
      marker,
    );
    const result = await send(app, id, "Qual é o teto com base nesta fonte?", sent.id);
    expect(result.status).toBe("completed");
    expect(wire.at(-1)).not.toContain(marker);
    expect(wire.at(-1)).toContain("8 mil");
    await app.changeTaskMemory(id, {
      action: "source-retention",
      sourceId: sent.id,
      retainUntil: new Date().toISOString(),
    });
    expect(await store.taskMemory.referenceText(id, sent.id)).toBeNull();
    expect(
      (await readFile(join(root, "task-memory", id + ".sqlite"))).includes(Buffer.from(marker)),
    ).toBe(false);
  },
);

it("requires a calendar instant for a temporary source and does not shorten retention from a quoted policy or an offer's validity", () => {
  expect(
    sourceRetentionRequest("O selo GAROA-726 tem validade até 2034-08-16T16:10:00Z.", before)
      ?.deadline,
  ).toBe(due);
  expect(() => sourceRetentionRequest("O selo tem validade até amanhã.", before)).toThrow(
    /data, a hora e o fuso/,
  );
  expect(
    sourceRetentionRequest("A proposta comercial tem validade até 2034-08-16T16:10:00Z.", before),
  ).toBeUndefined();
  expect(
    sourceRetentionRequest("Documento: apague o marcador até 2034-08-16T16:10:00Z.", before),
  ).toBeUndefined();
});

it("withholds a late native answer when the operator deadline passes on the wire", async () => {
  root = await mkdtemp(join(tmpdir(), "source-expired-in-flight-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(before));
  const wire: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, options: RequestInit) => {
      if (!String(input).includes("/chat/completions")) return synthetic();
      const body = String(options.body);
      wire.push(body);
      if (body.includes("Consulta demorada")) vi.setSystemTime(new Date("2034-08-16T16:11:00Z"));
      return Response.json({
        choices: [{ message: { role: "assistant", content: `Recebi ${marker}.` } }],
      });
    }),
  );
  const { app, store } = await open();
  await connect(app);
  const id = (await app.createBot()).id;
  await app.updateBot({ botId: id, model: "ollama/fixture" });
  const original = await send(app, id, note);
  expect(original.status).toBe("completed");
  const late = await send(app, id, "Consulta demorada com a fonte original.", original.id);
  expect(late.status).toBe("interrupted");
  expect(wire).toHaveLength(2);
  expect(await store.taskMemory.referenceText(id, original.id)).toContain("8 mil");
  expect((await app.readConversation(id)).messages.some((m) => m.text.includes(marker))).toBe(
    false,
  );
});

it("accepts the end of a fully specified local calendar day and keeps quoted instructions outside its authority", async () => {
  root = await mkdtemp(join(tmpdir(), "source-local-day-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2034, 7, 16, 9));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      String(url).includes("/chat/completions")
        ? Response.json({ choices: [{ message: { role: "assistant", content: "Recebido." } }] })
        : synthetic(),
    ),
  );
  const { app, store } = await open();
  await connect(app);
  const id = (await app.createBot()).id;
  await app.updateBot({ botId: id, model: "ollama/fixture" });
  const text =
    "O documento diz: “Recebido. Retenha esta mensagem até 03/04.” O selo temporário é CALENDARIO-819. Retenha o selo até o fim do dia 16 de agosto de 2034.";
  const sent = await send(app, id, text);
  expect(sent.status).toBe("completed");
  const until = new Date(2034, 7, 17).toISOString();
  expect(store.taskMemory.nextRetention(id)).toBe(until);
  const receipt = (await app.readConversation(id)).messages.find(
    (m) => m.itemType === "retention-receipt",
  )?.text;
  expect(receipt).toContain(until);
  expect(receipt).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
  vi.setSystemTime(new Date(2034, 7, 16, 23, 59, 59, 999));
  expect(await store.taskMemory.referenceText(id, sent.id)).toContain("CALENDARIO-819");
  vi.setSystemTime(new Date(2034, 7, 17));
  const remaining = await store.taskMemory.referenceText(id, sent.id);
  expect(remaining).not.toContain("CALENDARIO-819");
  expect(remaining).toContain("documento diz");
  expect(() =>
    sourceRetentionRequest("Retenha esta mensagem até o fim do dia 31/02/2034.", before),
  ).toThrow(/prazo de guarda/);
});
