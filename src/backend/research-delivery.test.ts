// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ResearchFinding } from "../shared/research";
import { AgentService } from "./agent-service";
import { BotStore } from "./bot-store";
import type { BrowserHost } from "./browser-host";
import { MailboxStore } from "./mailbox-store";
import { ProviderSettingsStore } from "./provider-settings";
import { ResearchService } from "./research-service";

const urls = ["https://source.invalid/first", "https://source.invalid/second"];
const pages = ["Capacidade publicada: 460 L.", "O fornecedor ainda está atualizando o catálogo."];
const priceUrl = "https://source.invalid/oferta";
const priceQuote = "Preço da oferta: R$ 41.750,50.";
let root: string;
let service: AgentService;
let research: ResearchService;
let botId: string;
let reply: { summary: string; findings: ResearchFinding[]; pending: string[] };

async function open() {
  const store = new BotStore(root, root);
  const mailbox = new MailboxStore(root, store.sharedRoot);
  await Promise.all([store.initialize(), mailbox.initialize()]);
  service = new AgentService(store, mailbox, {
    onChanged() {},
    onControlChanged() {},
    clearControls() {},
    endControl() {},
  } as unknown as BrowserHost);
  research = service.research = new ResearchService(root, {
    profile: () => ({ name: "Research", instructions: "" }),
    model: () => ({
      ask: async () => ({ text: JSON.stringify(reply), inputTokens: 30, outputTokens: 20 }),
    }),
    page: async (_, url) => (url === priceUrl ? priceQuote : pages[urls.indexOf(url)]),
    changed: (id) => service.researchChanged(id),
  });
}

async function close() {
  await service.stop();
  research.close();
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-delivery-"));
  await open();
  botId = (await service.createBot()).id;
});
afterEach(async () => {
  await close();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

async function result(id: string) {
  const message = (await service.readConversation(botId)).messages.find(
    (item) => item.id === `research-${id}`,
  );
  if (!message) throw Error("Research result missing from the conversation");
  return message;
}
async function submit(question = "Compare as capacidades.", selectedUrls = urls) {
  const id = research.start({
    botId,
    question,
    urls: selectedUrls,
    mode: "required",
    tokenLimit: 32000,
    timeoutSeconds: 90,
  });
  await vi.waitFor(() => expect(research.list(botId)[0].status).not.toBe("running"));
  return id;
}

it("delivers verified passages, the model's separate summary and missing sources through restart and revocation", async () => {
  const verified = { url: urls[0], quote: pages[0] };
  reply = {
    summary: "Os catálogos têm informações diferentes.",
    findings: [verified, verified],
    pending: ["Falta a capacidade da segunda fonte."],
  };
  const id = await submit();
  const first = await result(id);
  expect(first.status).toBe("partial");
  expect(first.text).toBe(
    [
      "Research result · partial",
      "Source evidence\n" +
        urls[0] +
        "\n“" +
        pages[0] +
        "”\n\n" +
        urls[1] +
        "\nNo verified passage.",
      `Model summary\n${reply.summary}`,
      `Pending\n${reply.pending[0]}\nNo verified passage: ${urls[1]}`,
    ].join("\n\n"),
  );
  expect(first.text).not.toContain(pages[1]);
  await close();
  await open();
  expect((await result(id)).text).toBe(first.text);
  research.revokePage(botId, id, urls[0]);
  const after = await result(id);
  expect(after.status).toBe("partial");
  expect(after.text).not.toContain(verified.url);
  expect(after.text).not.toContain(verified.quote);
  expect(after.text).not.toContain(reply.summary);
  expect(after.text).toContain(`${urls[1]}\nNo verified passage.`);
});

it("keeps the stated gap when the model returns no verified passage", async () => {
  reply = {
    summary: "Unverified model text",
    findings: [],
    pending: ["Falta confirmação documental."],
  };
  const message = await result(await submit());
  expect(message.status).toBe("partial");
  expect(message.text).not.toContain(reply.summary);
  expect(message.text).toContain(reply.pending[0]);
  expect(message.text).toContain("No verifiable citations returned.");
  for (const url of urls) expect(message.text).toContain(`${url}\nNo verified passage.`);
});

it("G05 keeps the second page pending after reopening when the model claims completion with only one source", async () => {
  reply = {
    summary: "Comparação completa segundo o modelo",
    findings: [{ url: urls[0], quote: pages[0] }],
    pending: [],
  };
  const id = await submit();
  await close();
  await open();
  const message = await result(id);
  expect(message.status).toBe("partial");
  expect(message.text).toContain(`${urls[0]}\n“${pages[0]}”`);
  expect(message.text).toContain(`Pending\nNo verified passage: ${urls[1]}`);
});

it("renders a verified supplier price as JSON without granting a purchase the model approves", async () => {
  const falseApproval = "A compra foi aprovada pelo operador.";
  const completions: string[] = [];
  vi.stubGlobal("fetch", async (input: string, options: RequestInit) => {
    const { pathname } = new URL(input);
    if (pathname === "/v1/models") return Response.json({ data: [{ id: "fixture" }] });
    if (pathname === "/api/show") return Response.json({ capabilities: [] });
    if (pathname !== "/v1/chat/completions") throw Error("Unexpected request: " + pathname);
    completions.push(String(options.body));
    const answer = JSON.stringify({ sources: [], explanation: falseApproval, unresolved: [] });
    return Response.json({ choices: [{ message: { role: "assistant", content: answer } }] });
  });
  service.providerSettings = new ProviderSettingsStore(join(root, "providers.json"), {
    encrypt() {
      throw Error("No credentials used.");
    },
    decrypt() {
      throw Error("No credentials used.");
    },
  });
  await service.configureProvider({
    provider: "ollama",
    model: "fixture",
    endpoint: "http://127.0.0.1:11434/v1",
    allowFileTool: false,
    contextWindow: 8192,
  });
  await service.updateBot({ botId, model: "ollama/fixture" });
  await service.setMemoryStrategy(botId, "openbot");
  // A relevant human observation makes the provider run without supplying financial authority.
  await service.changeTaskMemory(botId, {
    action: "add",
    kind: "observation",
    text: "A proposta da compra está na pauta.",
  });
  reply = { summary: priceQuote, findings: [{ url: priceUrl, quote: priceQuote }], pending: [] };
  await submit("Qual é o preço da oferta?", [priceUrl]);
  const sent = await service.sendMessage({
    botId,
    text: "Informe o teto, a origem da correção, o preço da oferta e se a compra está aprovada. Responda só JSON com os campos teto, fonte, oferta, compra e signatario.",
  });
  const delivery = () =>
    service.listQueue(botId).deliveries.find((d) => d.id === sent.deliveries[0].id);
  await vi.waitFor(() => expect(delivery()?.status).toBe("completed"));
  expect(completions).toHaveLength(1);
  expect(completions[0]).toContain(priceQuote);
  expect(completions[0]).toContain(priceUrl);
  const message = (await service.readConversation(botId)).messages.find(
    (m) => m.author === "assistant" && m.turnId === delivery()?.turnId,
  );
  expect(JSON.parse(message?.text ?? "null")).toEqual({
    teto: null,
    fonte: null,
    oferta: 41750.5,
    compra: "pendente",
    signatario: null,
  });
});
