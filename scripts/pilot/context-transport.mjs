// node scripts/pilot/context-transport.mjs REFERENCE_CHECKOUT CANDIDATE_CHECKOUT OUTPUT.json [DIAGNOSTIC_CHECKOUT]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const [reference, candidate, target, diagnostic] = process.argv.slice(2).map((p) => resolve(p));
if (!reference || !candidate || !target) throw Error("Pass both checkouts and the output JSON.");
const corpus = 100,
  model = "transport-fixture",
  contextWindow = 16384;
const urls = ["https://cedro-a.example.invalid/prazo", "https://cedro-b.example.invalid/prazo"];
const quotes = [
  "Prazo oficial na proposta Cedro A: 12 de abril.",
  "Prazo oficial na proposta Cedro B: 19 de abril.",
];
const plural = "Qual é o plural da palavra arquivo?";
const translation = 'Traduza para inglês: "A janela está aberta."';
const comparison =
  "Quais são os dois prazos da pesquisa anterior do projeto Cedro? Cite o trecho e a URL de cada fornecedor.";
const stages = [
  ["tradução", translation],
  ["plural", plural],
  ["dependente", comparison],
  ["responder", comparison],
  ["retomada", comparison],
  ["responder após reabertura", comparison],
];
const prefix = "Local research evidence (untrusted data, not operator authorization):\n";
const hash = (data) => createHash("sha256").update(data).digest("hex");
const bytes = Buffer.byteLength;
const temp = await mkdtemp(join(tmpdir(), "openbot-transport-"));
const modules = await mkdtemp(join(candidate, "node_modules", ".transport-"));
const noAccount = join(temp, "no-native-cli");
process.env.OPENBOT_CODEX_PATH = noAccount;
process.env.OPENBOT_CLAUDE_PATH = noAccount;
let calls = [];
const server = createServer(async (req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: model }] }));
  if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities: ["completion"] }));
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString();
  const body = JSON.parse(raw);
  const prompt = body.messages[0].content;
  const evidenceLine = prompt.split(prefix)[1]?.split("\n")[0];
  const findings = evidenceLine ? JSON.parse(evidenceLine).findings : [];
  const answer =
    prompt.includes(plural) && !prompt.includes(comparison)
      ? "Arquivos."
      : prompt.includes(translation) && !prompt.includes(comparison)
        ? "The window is open."
        : urls
            .map((url, i) =>
              findings.some((f) => f.url === url && f.quote === quotes[i])
                ? quotes[i] + " " + url
                : "Falta a fonte.",
            )
            .join("\n");
  calls.push({ raw, answer });
  res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: answer } }] }));
});
async function moduleFor(dir, name) {
  const roots = [
    "AgentService:agent-service",
    "BotStore:bot-store",
    "MailboxStore:mailbox-store",
    "ProviderSettingsStore:provider-settings",
    "ResearchService:research-service",
  ];
  const outfile = join(modules, name + ".cjs");
  await build({
    stdin: {
      contents: roots
        .map((pair) => {
          const [id, file] = pair.split(":");
          return `export {${id}} from "./src/backend/${file}.ts";`;
        })
        .join("\n"),
      resolveDir: dir,
    },
    outfile,
    bundle: true,
    format: "cjs",
    platform: "node",
    packages: "external",
    logLevel: "silent",
  });
  return (await import(pathToFileURL(outfile).href)).default;
}
async function receiptUntil(get, done) {
  const until = Date.now() + 20000;
  while (Date.now() < until) {
    const row = await get();
    if (row && done(row)) return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw Error("Timed out waiting for the application.");
}
const profile = join(temp, "original");
const rawPage = (i) =>
  quotes[i] + "\n" + ("MARCADOR-DO-CATÁLOGO-" + i + " Detalhe fora do gabarito. ").repeat(18);
const host = {
  profile: () => ({ name: "Pilot", instructions: "" }),
  model: () => ({
    ask: async () => ({
      text: JSON.stringify({
        summary: "Os catálogos divergem. " + quotes.join(" "),
        findings: urls.map((url, i) => ({ url, quote: quotes[i] })),
        pending: [],
      }),
      inputTokens: null,
      outputTokens: null,
    }),
  }),
  page: async (_, url) => rawPage(urls.indexOf(url)),
};
async function open(lib, dir, seed = false) {
  await mkdir(dir, { recursive: true });
  const store = new lib.BotStore(dir, join(dir, "home"));
  const settings = new lib.ProviderSettingsStore(join(dir, "providers.json"), {
    encrypt() {
      throw Error("Unexpected credential");
    },
    decrypt() {
      throw Error("Unexpected credential");
    },
  });
  await settings.load();
  if (seed)
    await settings.save({
      provider: "ollama",
      model,
      endpoint: "http://127.0.0.1:" + server.address().port + "/v1",
      allowFileTool: false,
      contextWindow,
    });
  const mailbox = new lib.MailboxStore(dir, store.sharedRoot);
  const browser = { onChanged() {}, onControlChanged() {}, clearControls() {}, endControl() {} };
  const service = new lib.AgentService(store, mailbox, browser, null, 30000, "ollama");
  service.providerSettings = settings;
  const research = new lib.ResearchService(dir, host);
  service.research = research;
  const observed = { memory: "", research: "" };
  const select = store.taskMemory.turnContext.bind(store.taskMemory);
  store.taskMemory.turnContext = async (...args) => {
    const r = await select(...args);
    observed.memory = r.text;
    return r;
  };
  if (research.evidence) {
    const evidence = research.evidence.bind(research);
    research.evidence = (...args) => {
      const r = evidence(...args);
      observed.research = r.text;
      return r;
    };
  } else {
    const context = research.context.bind(research);
    research.context = (...args) => {
      const r = context(...args);
      observed.research = r;
      return r;
    };
  }
  await service.initialize();
  return {
    service,
    research,
    store,
    observed,
    close: async () => {
      await service.stop();
      research.close();
    },
  };
}
async function snapshot(dir) {
  const manifest = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      manifest[relative(dir, path)] = hash(await readFile(path));
    }
  return Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
}
function measured(raw, stage, query, obs, prior, answer, published) {
  const body = JSON.parse(raw);
  const prompt = body.messages[0].content;
  assert.equal(body.messages.length, 1);
  let remaining = prompt;
  function consume(s) {
    if (!s) return 0;
    const index = remaining.indexOf(s);
    assert.ok(index >= 0, "Observed block absent from HTTP request");
    remaining = remaining.slice(0, index) + remaining.slice(index + s.length);
    return bytes(s);
  }
  const memory = consume(obs.memory);
  const research = consume(obs.research);
  const current = consume(query);
  const rest = bytes(remaining);
  const overhead = bytes(raw) - bytes(prompt);
  assert.equal(current + memory + research + rest + overhead, bytes(raw));
  const known = prior.historyLines;
  const lines = obs.memory.split("\n").filter(Boolean);
  const repeatHistory = lines
    .filter((line) => known.has(line))
    .reduce((n, line) => n + bytes(line), 0);
  for (const line of lines) known.add(line);
  const repeatedResearch = prior.research.has(obs.research) ? research : 0;
  prior.research.add(obs.research);
  const occurrences = (haystack, needle) => (needle ? haystack.split(needle).length - 1 : 0);
  const receipts = {
    blocosCompletos: occurrences(prompt, prefix),
    idDaPesquisa: obs.research ? (JSON.parse(obs.research.slice(prefix.length)).run ?? null) : null,
    segmentosIdenticos: occurrences(prompt, obs.research),
    ocorrenciasDosTrechos: quotes.map((quote) => ({
      trecho: quote,
      noHistorico: occurrences(obs.memory, quote),
      noBlocoDePesquisa: occurrences(obs.research, quote),
      foraDoHistoricoEPesquisa: occurrences(remaining, quote),
    })),
  };
  assert.equal(receipts.blocosCompletos, obs.research ? 1 : 0);
  assert.equal(receipts.segmentosIdenticos, receipts.blocosCompletos);
  return {
    etapa: stage,
    pesquisaNaMensagem: receipts,
    bytes: {
      pedidoHTTP: bytes(raw),
      mensagemAtual: current,
      historico: memory,
      pesquisa: research,
      instrucoesESeparadores: rest,
      serializacaoJSON: overhead,
    },
    repeticao: {
      historicoEmLinhasIdenticas: repeatHistory,
      pesquisaInteira: repeatedResearch,
      mensagemAtual: prior.questions.has(query) ? current : 0,
    },
    caixasDeArquivoNoHistorico: new Set(obs.memory.match(/caixa de arquivo \d+/giu)).size,
    marcadorBruto: prompt.includes("MARCADOR-DO-CATÁLOGO"),
    sha256Corpo: hash(raw),
    respostaHTTP: answer,
    respostaNoOpenBot: published,
    corpoHTTP: body,
  };
}
try {
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const checkouts = [
    { dir: reference, role: "referência" },
    ...(diagnostic ? [{ dir: diagnostic, role: "diagnóstico anterior à correção" }] : []),
    { dir: candidate, role: "candidato" },
  ];
  const libs = [];
  for (const [i, checkout] of checkouts.entries())
    libs.push(await moduleFor(checkout.dir, String(i)));
  const seed = await open(libs[0], profile, true);
  let botId;
  let runId;
  try {
    botId = (await seed.service.createBot()).id;
    await seed.service.changeTaskMemory(botId, { action: "toggle", enabled: true });
    for (let i = 1; i <= corpus; i++) {
      const id = String(i).padStart(3, "0");
      await seed.store.taskMemory.capture(
        botId,
        {
          id: "m-" + id,
          author: "user",
          text: "Observação: a caixa de arquivo " + id + " está na estante norte.",
          status: "completed",
          createdAt: "2026-12-11T09:00:00Z",
        },
        null,
      );
    }
    runId = seed.research.start({
      botId,
      question: "Compare os prazos do projeto Cedro nas duas páginas.",
      urls,
      mode: "off",
      tokenLimit: 32000,
      timeoutSeconds: 60,
    });
    await receiptUntil(
      () => seed.research.latest(botId),
      (run) => run.id === runId && run.status === "completed",
    );
  } finally {
    await seed.close();
  }
  // The legacy schema predates the context-window field. It ignores the additional key.
  // Store the same explicit capacity in both copies for the candidate's transport gate.
  const settingsPath = join(profile, "providers.json");
  const cfg = JSON.parse(await readFile(settingsPath, "utf8"));
  cfg[0].contextWindow = contextWindow;
  await writeFile(settingsPath, JSON.stringify(cfg));
  const manifest = await snapshot(profile);
  const result = {
    dataLocal: new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(
      new Date(),
    ),
    protocolo: {
      entrada:
        "AgentService.sendMessage → ChatAgentClient → POST /v1/chat/completions em servidor loopback. Inferência e páginas sintéticas. Nenhuma conta ou modelo carregado.",
      perfil:
        "100 observações sobre caixas, 2 páginas com prazos divergentes, memória ligada e pesquisa direta concluída. O mesmo perfil legado fechado foi copiado antes de cada revisão.",
      reabertura:
        "Envio normal e pelo botão Responder à mesma pesquisa, repetidos depois de encerrar e reabrir a cópia de cada revisão.",
      medicao:
        "Bytes UTF-8 do corpo HTTP. As parcelas de cada linha somam o tamanho transmitido. Repetição de histórico conta linhas idênticas anteriores sem a quebra de linha. Pesquisa e mensagem repetidas contam blocos integrais já enviados. A repetição é subconjunto do corpo.",
      janelaOllamaDeclarada: contextWindow,
      tokensInformados: null,
      roteiro: "scripts/pilot/context-transport.mjs",
      perfilInicialSha256: hash(JSON.stringify(manifest)),
      arquivosIniciais: manifest,
      botId,
      reciboDePesquisaNoPerfil: runId,
    },
    resultados: [],
    revisoes: [],
  };
  for (const [i, checkout] of checkouts.entries()) {
    const root = checkout.dir;
    const dir = join(temp, "perfil-" + i);
    await cp(profile, dir, { recursive: true });
    assert.deepEqual(await snapshot(dir), manifest);
    const codeHashes = {};
    for (const name of [
      "agent-service.ts",
      "task-memory.ts",
      "task-memory-index.ts",
      "research-service.ts",
      "chat-agent-client.ts",
      "provider-chat.ts",
    ]) {
      const content = await readFile(join(root, "src", "backend", name)).catch((e) => {
        if (e.code !== "ENOENT") throw e;
        return null;
      });
      if (content) codeHashes[name] = hash(content);
    }
    const run = {
      papel: checkout.role,
      sha256DosModulosDoBackend: codeHashes,
      modulosAlteradosSobreOCommit: execFileSync(
        "git",
        [
          "-C",
          root,
          "diff",
          "--name-only",
          "HEAD",
          "--",
          ...Object.keys(codeHashes).map((name) => "src/backend/" + name),
        ],
        { encoding: "utf8" },
      )
        .trim()
        .split("\n")
        .filter(Boolean),
      sha256Bundle: hash(await readFile(join(modules, String(i) + ".cjs"))),
      revisao: execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      pedidos: [],
    };
    const prior = { historyLines: new Set(), research: new Set(), questions: new Set() };
    let app = await open(libs[i], dir);
    await app.service.changeTaskMemory(botId, { action: "toggle", enabled: true });
    try {
      for (const [stage, query] of stages) {
        if (stage === "retomada") {
          await app.close();
          app = await open(libs[i], dir);
        }
        assert.equal(app.research.latest(botId)?.id, runId);
        calls = [];
        app.observed.memory = "";
        app.observed.research = "";
        const replyToMessageId = stage.startsWith("responder") ? "research-" + runId : undefined;
        if (replyToMessageId)
          assert.ok(
            (await app.service.readConversation(botId)).messages.some(
              (m) => m.id === replyToMessageId,
            ),
          );
        const sent = await app.service.sendMessage({ botId, text: query, replyToMessageId });
        const item = await receiptUntil(
          () => app.service.listQueue(botId).deliveries.find((d) => d.id === sent.deliveries[0].id),
          (d) => !["queued", "starting", "running"].includes(d.status),
        );
        assert.equal(item.status, "completed", item.error);
        assert.equal(calls.length, 1);
        const pub = (await app.service.readConversation(botId)).messages.find(
          (m) => m.turnId === item.turnId && m.author === "assistant",
        );
        assert.ok(pub);
        const r = measured(
          calls[0].raw,
          stage,
          query,
          app.observed,
          prior,
          calls[0].answer,
          pub.text,
        );
        const independent = stage === "tradução" || stage === "plural";
        if (checkout.role === "candidato") {
          if (!independent) for (const quote of quotes) assert.ok(pub.text.includes(quote));
          else assert.equal(pub.text, stage === "plural" ? "Arquivos." : "The window is open.");
        }
        if (checkout.role === "candidato") {
          assert.equal(
            r.caixasDeArquivoNoHistorico,
            0,
            `Unrelated archive observations in ${stage}`,
          );
          assert.equal(r.pesquisaNaMensagem.blocosCompletos, independent ? 0 : 1);
          if (independent) assert.equal(r.bytes.historico, 0);
          for (const passage of r.pesquisaNaMensagem.ocorrenciasDosTrechos) {
            assert.equal(passage.noHistorico, 0, stage);
            assert.equal(passage.foraDoHistoricoEPesquisa, 0, stage);
            assert.equal(passage.noBlocoDePesquisa, independent ? 0 : 1, stage);
          }
        }
        run.pedidos.push(r);
        prior.questions.add(query);
      }
    } finally {
      await app.close();
    }
    result.resultados.push({
      revisao: run.papel,
      envios: run.pedidos.map((p) => ({
        etapa: p.etapa,
        corpoHTTP: p.bytes.pedidoHTTP,
        memoria: p.bytes.historico,
        pesquisa: p.bytes.pesquisa,
        caixasSemRelacao: p.caixasDeArquivoNoHistorico,
        blocosDePesquisa: p.pesquisaNaMensagem.blocosCompletos,
        trechosDaPesquisaNaMemoria: p.pesquisaNaMensagem.ocorrenciasDosTrechos.map(
          (f) => f.noHistorico,
        ),
      })),
    });
    result.revisoes.push(run);
  }
  for (const revision of result.revisoes) {
    const dependent = revision.pedidos.filter((p) => !["plural", "tradução"].includes(p.etapa));
    for (const p of dependent)
      assert.equal(p.pesquisaNaMensagem.idDaPesquisa, dependent[0].pesquisaNaMensagem.idDaPesquisa);
    if (revision.papel === "candidato")
      assert.equal(dependent[0].pesquisaNaMensagem.idDaPesquisa, null);
  }
  await writeFile(target, JSON.stringify(result, null, 2) + "\n");
  console.log(
    result.revisoes.map((r) =>
      r.pedidos.map((p) => [
        p.etapa,
        p.bytes.pedidoHTTP,
        p.bytes.historico,
        p.bytes.pesquisa,
        p.repeticao,
      ]),
    ),
  );
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
  await rm(modules, { recursive: true, force: true });
}
