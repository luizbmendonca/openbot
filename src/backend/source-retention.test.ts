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

it.each(["native", "openbot", "siesta"])(
  "schedules an explicit retention setting on the replied-to source in %s without model generation",
  async (strategy) => {
    root = await mkdtemp(join(tmpdir(), "reply-source-deadline-"));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(before));
    const generate = vi.fn(() =>
      Response.json({ choices: [{ message: { role: "assistant", content: "Recebido." } }] }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/chat/completions") ? generate() : synthetic(),
      ),
    );
    const { app, store } = await open();
    await connect(app);
    const id = (await app.createBot()).id;
    await app.updateBot({ botId: id, model: "ollama/fixture" });
    await app.setMemoryStrategy(id, strategy);
    const original = await send(app, id, "O rascunho da feira fica no arquivo LIMEIRA-407.");
    const independent = await send(app, id, "O relatório de abril fica na gaveta.");
    const fragments = await send(app, id, "O teto é R$ 3 mil. O código de sequência é ACERO-918.");
    const ambiguousSource = await send(
      app,
      id,
      "O selo azul está na pasta. O selo verde está na caixa.",
    );
    const calls = generate.mock.calls.length;
    const refusal = await send(
      app,
      id,
      "Quero configurar o prazo de guarda desta fonte até 03/04.",
      original.id,
    );
    expect(refusal.status).toBe("failed");
    expect(refusal.error).toContain(original.id);
    expect(refusal.error).toContain("data, a hora e o fuso");
    expect(store.taskMemory.nextRetention(id)).toBeFalsy();
    const ambiguousPart = await send(
      app,
      id,
      "Configure a retenção do selo até " + due + ".",
      ambiguousSource.id,
    );
    expect(ambiguousPart.status).toBe("failed");
    expect(ambiguousPart.error).toContain(ambiguousSource.id);
    const segment = await send(
      app,
      id,
      "Defina o prazo de guarda do código desta anotação até " + due + ".",
      fragments.id,
    );
    expect(segment.status).toBe("completed");
    const applied = await send(
      app,
      id,
      "Quero definir a retenção desta mensagem até " + due + ".",
      original.id,
    );
    expect(applied.status).toBe("completed");
    expect(generate).toHaveBeenCalledTimes(calls);
    expect(store.taskMemory.nextRetention(id)).toBe(due);
    const receipt = (await app.readConversation(id)).messages.find(
      (m) => m.itemType === "retention-receipt" && m.replyToMessageId === original.id,
    );
    expect(receipt).toMatchObject({ author: "system", replyToMessageId: original.id });
    expect(receipt?.text).toContain(original.id);
    expect(receipt?.text).toContain(due);
    vi.setSystemTime(new Date(due));
    expect(await store.taskMemory.referenceText(id, original.id)).toBeNull();
    expect(await store.taskMemory.referenceText(id, independent.id)).toContain("gaveta");
    expect(await store.taskMemory.referenceText(id, fragments.id)).toContain("3 mil");
    expect(await store.taskMemory.referenceText(id, fragments.id)).not.toContain("ACERO-918");
    expect(await store.taskMemory.referenceText(id, ambiguousSource.id)).toContain("selo verde");
  },
);

it("only treats an operator's explicit reply about source retention as a setting", () => {
  const scope = "human-source-2034";
  const request = "Configure a retenção desta mensagem até " + due;
  for (const text of [
    request + "?",
    "Não " + request,
    "Se necessário, " + request,
    "Como configurar a retenção desta mensagem até " + due + "?",
    "No documento está escrito: “" + request + ".”",
    "Quero definir a validade da proposta até " + due + ".",
    "Quero configurar a retenção do contrato até " + due + ".",
  ])
    expect(sourceRetentionRequest(text, before, scope)).toBeUndefined();
  expect(sourceRetentionRequest(request, before)).toBeUndefined();
  for (const text of [
    "Quero definir a retenção desta mensagem.",
    request + ", mas só para o selo.",
    request + ". Aplique somente a primeira frase.",
  ])
    expect(() => sourceRetentionRequest(text, before, scope)).toThrow(scope);
});

it.each(["native", "openbot", "siesta"])(
  "enforces a declared source deadline in ordinary chat before and after reopening in %s",
  async (strategy) => {
    root = await mkdtemp(join(tmpdir(), "ordinary-custody-"));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2036-06-12T13:00:00Z"));
    const stamp = "AMORA-681";
    const wire: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, opts: RequestInit) => {
        if (!String(url).includes("/chat/completions")) return synthetic();
        wire.push(String(opts.body));
        const text = wire.at(-1)?.includes(stamp) ? "O código é " + stamp + "." : "Recebido.";
        return Response.json({ choices: [{ message: { role: "assistant", content: text } }] });
      }),
    );
    let { app, store } = await open();
    await connect(app);
    const id = (await app.createBot()).id;
    await app.updateBot({ botId: id, model: "ollama/fixture" });
    await app.setMemoryStrategy(id, strategy);

    const refused = await send(
      app,
      id,
      "A referência é RECADO-106; amanhã vence a guarda dessa referência.",
    );
    expect(refused.status).toBe("failed");
    expect(refused.error).toContain(refused.id);
    expect(refused.error).toMatch(/data, a hora e o fuso/u);
    const vague = await send(
      app,
      id,
      "O código de entrada é AZUL-541; o código de saída é LIMA-320; em 2036-06-13T12:30:00Z termina a retenção do código.",
    );
    expect(vague.status).toBe("failed");
    expect(vague.error).toContain(vague.id);
    expect(wire).toHaveLength(0);
    expect(store.taskMemory.nextRetention(id)).toBeFalsy();
    const original = await send(
      app,
      id,
      "A estação fica na sala Canela; o código de acesso é " +
        stamp +
        "; no fim do dia 12 de junho de 2036 vence a guarda desse código de acesso.",
    );
    const due = new Date(2036, 5, 13).toISOString();
    expect(original.status).toBe("completed");
    expect(store.taskMemory.nextRetention(id)).toBe(due);
    const receipt = (await app.readConversation(id)).messages.find(
      (m) => m.itemType === "retention-receipt",
    );
    expect(receipt).toMatchObject({ author: "system", replyToMessageId: original.id });
    expect(receipt?.text).toContain(due);
    expect(await store.taskMemory.referenceText(id, original.id)).toContain(stamp);
    expect(wire.at(-1)).not.toContain("RECADO-106");
    vi.setSystemTime(new Date(due));
    expect(await store.taskMemory.referenceText(id, original.id)).not.toContain(stamp);
    await app.stop();
    service = undefined;
    ({ app, store } = await open());
    await connect(app);
    const resumed = await send(app, id, "Qual era a sala da estação?", original.id);
    expect(resumed.status).toBe("completed");
    expect(wire.at(-1)).toContain("Canela");
    expect(wire.at(-1)).not.toContain(stamp);
    expect((await app.readConversation(id)).messages.map((m) => m.text).join(" ")).not.toContain(
      stamp,
    );
  },
);

it("binds both orders to explicit custody, handles a prefixed imperative and ignores external validity", () => {
  const when = "2037-01-28T09:30:00-03:00",
    until = "2037-01-28T12:30:00.000Z";
  for (const instruction of [
    "A guarda da chave de acesso vence em " + when + ".",
    "Em " + when + ", termina o prazo de guarda dessa chave de acesso.",
    "Até " + when + ", guarde a chave de acesso.",
  ])
    expect(
      sourceRetentionRequest("A chave de acesso é ENSAIO-312; " + instruction, before),
    ).toMatchObject({ noun: "chave de acesso", whole: false, deadline: until });
  expect(
    sourceRetentionRequest(
      "O arquivo está na sala Cedro; a retenção desta mensagem expira em " + when,
      before,
    ),
  ).toMatchObject({ whole: true, deadline: until });
  for (const text of [
    "Em " + when + " vence a autorização dessa compra.",
    "A proposta de guarda terceirizada vence em " + when + ".",
    "A guarda do código vence em " + when + "?",
    "Foi dito que em " + when + " vence a guarda desse código.",
    "Segundo o contrato, em " + when + " vence a guarda desse código.",
    "O fornecedor escreveu: “Dados temporários; em " + when + " vence a guarda desse código.”",
    "Se em " + when + " vence a guarda desse código, consulte o fornecedor.",
    "A guarda desse código não vence em " + when + ".",
  ])
    expect(sourceRetentionRequest(text, before)).toBeUndefined();
  expect(() =>
    sourceRetentionRequest("O código é AZUL-426; a guarda desse código vence.", before),
  ).toThrow(/data, a hora e o fuso/);
});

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
