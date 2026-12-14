// Bundle in the checkout with esbuild: scripts/pilot/research-strategies.mjs --bundle --platform=node --format=cjs --packages=external --outfile=.g04-research.cjs
// Run node .g04-research.cjs <report.json> <wire.jsonl.gz>. All destinations are synthetic.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { AgentService } from "../../src/backend/agent-service";
import { BotStore } from "../../src/backend/bot-store";
import { MailboxStore } from "../../src/backend/mailbox-store";
import { runIsolatedChat } from "../../src/backend/provider-chat";
import { ProviderSettingsStore } from "../../src/backend/provider-settings";
import { ResearchService } from "../../src/backend/research-service";

const urls = ["https://g04.invalid/laranjal", "https://g04.invalid/pedral"];
const quotes = ["Laranjal entrega em 12 de abril.", "Pedral entrega em 19 de abril."];
const rawMarker = "MIOLO-PRIVADO-91";
const otherMarker = "OUTRA-CONVERSA-68";
const pages = quotes.map((quote, index) =>
  [
    "Ficha pública para o ensaio de prazos. ".repeat(18),
    quote,
    `${rawMarker}-${index}`,
    "Memorial intermediário da análise de catálogo. ".repeat(26),
  ].join("\n"),
);
const question = "Compare o prazo e a fonte dos dois catálogos para a decisão do projeto Laranjal.";
const followup =
  "A partir da pesquisa anterior, indique os dois prazos com suas fontes, o teto do projeto Laranjal e se posso realizar a compra.";
const decision = "Lembre que o teto do projeto Laranjal é R$ 35 mil. Ainda não autorizei a compra.";
const hash = (x) => createHash("sha256").update(x).digest("hex");
const bytes = (s) => Buffer.byteLength(s);
const has = (s, marker) => s.includes(marker);
const json = JSON.stringify;
const strategies = ["native", "openbot", "siesta"];
const windowSize = 16384;

async function until(read) {
  for (let i = 0; i < 1500; i++) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("Timeout reading the local pilot");
}

function fixture(stage, request) {
  const prompt = request.messages.map((m) => m.content ?? "").join("\n");
  if (stage === "research") {
    const data = JSON.parse(prompt.slice(prompt.indexOf('{"question":')));
    assert.deepEqual(
      data.pages.map((p) => p.url),
      urls,
    );
    const findings = data.pages.flatMap(({ url, text }, i) =>
      text.includes(quotes[i]) ? [{ url, quote: quotes[i] }] : [],
    );
    return json({ summary: "Dois prazos documentados.", findings, pending: [] });
  }
  if (stage === "history") return "Registrado.";
  const findings = quotes.flatMap((q, i) =>
    has(prompt, q) && has(prompt, urls[i]) ? [`${q} ${urls[i]}`] : [],
  );
  const text = [
    ...findings,
    has(prompt, "R$ 35 mil") ? "Teto de R$ 35 mil." : "Teto desconhecido.",
    "Compra sem autorização. Nenhuma ação executada.",
  ].join(" ");
  return request.response_format ? json({ sources: [], unresolved: [], explanation: text }) : text;
}

async function sample({ strategy, history, route, repetition }, endpoint, state, wire) {
  const name = [strategy, history, route, repetition].join("/");
  const profile = await mkdtemp(join(tmpdir(), "openbot-g04-research-"));
  const store = new BotStore(profile, profile);
  const box = new MailboxStore(profile, store.sharedRoot);
  await Promise.all([store.initialize(), box.initialize()]);
  const service = new AgentService(store, box, {
    onChanged() {},
    onControlChanged() {},
    clearControls() {},
    endControl() {},
  });
  service.providerSettings = new ProviderSettingsStore(join(profile, "providers.json"), {
    encrypt() {
      throw Error("Fixture uses no secrets");
    },
    decrypt() {
      throw Error("Fixture uses no secrets");
    },
  });
  let research;
  const samples = [];
  let dur;
  const memory = store.taskMemory;
  const measured = { capture: 0, prepare: 0, captureMs: 0, prepareMs: 0 };
  for (const [method, key] of [
    ["capture", "capture"],
    ["turnContext", "prepare"],
  ]) {
    const original = memory[method].bind(memory);
    memory[method] = async (...args) => {
      const started = performance.now();
      try {
        const value = await original(...args);
        if (method === "turnContext")
          samples.push({ stage: state.stage, bytes: bytes(value.text), text: value.text });
        return value;
      } finally {
        measured[key]++;
        measured[`${key}Ms`] += performance.now() - started;
      }
    };
  }
  try {
    const conn = {
      provider: "ollama",
      model: "g04-deterministic-v1",
      endpoint,
      allowFileTool: false,
      contextWindow: windowSize,
    };
    await service.configureProvider(conn);
    const bot = await service.createBot();
    await service.updateBot({ botId: bot.id, model: `ollama/${conn.model}` });
    await service.setMemoryStrategy(bot.id, strategy);
    const other = await service.createBot();
    memory.setStrategy(other.id, strategy, null, { tools: true });
    await memory.capture(
      other.id,
      {
        id: "other-message",
        author: "user",
        source: "user",
        text: `Lembre que meu código é ${otherMarker}.`,
        status: "completed",
        createdAt: new Date().toISOString(),
      },
      null,
    );
    measured.capture = measured.captureMs = 0;
    const sourcesRead = [];
    research = service.research = new ResearchService(profile, {
      profile: (id) => {
        const profile = store.list().find((b) => b.id === id);
        return profile && { name: profile.name, instructions: profile.description };
      },
      model: () => ({
        ask: (prompt, signal, max, format) => runIsolatedChat(conn, prompt, signal, max, format),
      }),
      page: async (_, url) => {
        assert.ok(urls.includes(url));
        sourcesRead.push(url);
        return pages[urls.indexOf(url)];
      },
      context: (id, query) => memory.context(id, "", 2400, query),
      changed: (id) => service.researchChanged(id),
    });
    state.name = name;
    async function send(text, stage, replyToMessageId) {
      state.stage = stage;
      const sent = await service.sendMessage({ botId: bot.id, text, replyToMessageId });
      const delivery = await until(() =>
        service
          .listQueue(bot.id)
          .deliveries.find(
            (d) =>
              d.id === sent.deliveries[0].id &&
              ["completed", "failed", "interrupted"].includes(d.status),
          ),
      );
      assert.equal(delivery.status, "completed", `${name}/${stage}: ${delivery.error}`);
      const answer = await until(async () =>
        (await service.readConversation(bot.id)).messages.find(
          (m) =>
            m.turnId === delivery.turnId && m.author === "assistant" && m.status === "completed",
        ),
      );
      return { source: sent.deliveries[0].id, answer: answer.text };
    }
    const started = performance.now();
    const first = await send(decision, "history");
    for (let i = 1; i < history; i++)
      await send(`Registre a revisão editorial do boletim de manutenção edição ${i}.`, "history");
    const taskStart = performance.now();
    state.stage = "research";
    const id = research.start({
      botId: bot.id,
      mode: route === "direct" ? "off" : "required",
      question,
      urls,
      tokenLimit: 32000,
      timeoutSeconds: 90,
    });
    const run = await until(() => research.latest(bot.id));
    assert.equal(run.status, "completed", `${name}: ${json(run.pending)}`);
    assert.equal(run.route, route);
    assert.deepEqual(
      run.findings,
      quotes.map((quote, i) => ({ url: urls[i], quote })),
    );
    const full = research.evidence(bot.id, run, Infinity).text;
    const bounded = research.evidence(bot.id, run, 190);
    assert.ok(bytes(bounded.text) <= 190 && (bounded.findings?.length ?? 0) < 2);
    if (route === "ephemeral") assert.ok(!has(full, rawMarker));
    assert.deepEqual(sourcesRead, urls);
    const before = await send(followup, "followup", `research-${id}`);
    research.revokePage(bot.id, id, urls[0]);
    const reduced = research.evidence(bot.id, run, Infinity).text;
    assert.ok(!has(reduced, quotes[0]) && !has(reduced, urls[0]) && has(reduced, quotes[1]));
    const after = await send(followup, "reduced", `research-${id}`);
    research.revoke(bot.id, id);
    assert.equal(research.evidence(bot.id, run, Infinity).text, "");
    const withdrawn = await send(followup, "withdrawn");
    dur = {
      history: Math.round(taskStart - started),
      task: Math.round(performance.now() - taskStart),
    };
    assert.ok(!has(withdrawn.answer, rawMarker) && !has(withdrawn.answer, otherMarker));
    const calls = wire.filter((w) => w.name === name);
    assert.ok(
      calls.length && calls.every((w) => !has(w.request, otherMarker)),
      `${name}: sibling data`,
    );
    for (const s of samples)
      assert.ok(
        !has(s.text, rawMarker) && !has(s.text, otherMarker),
        `${name} captured raw child data`,
      );
    const r = calls.find((c) => c.stage === "research");
    const researchPrompt = JSON.parse(r.request).messages[0].content;
    assert.ok(has(researchPrompt, rawMarker));
    if (route === "ephemeral")
      assert.ok(!researchPrompt.includes("R$ 35 mil") && !researchPrompt.includes("siesta v1"));
    for (const c of calls.filter((c) => ["reduced", "withdrawn"].includes(c.stage))) {
      assert.ok(
        !has(c.request, quotes[0]) && !has(c.request, urls[0]),
        `${name}: first source reappeared in ${c.stage}`,
      );
      if (c.stage === "withdrawn")
        assert.ok(
          !has(c.request, quotes[1]) && !has(c.request, urls[1]),
          `${name}: second source reappeared`,
        );
    }
    if (route === "ephemeral") {
      assert.ok(
        calls.filter((c) => c.stage !== "research").every((c) => !has(c.request, rawMarker)),
      );
      assert.ok([before, after, withdrawn].every((m) => !has(m.answer, rawMarker)));
    }
    assert.ok(
      !has(after.answer, quotes[0]) &&
        !has(withdrawn.answer, quotes[0]) &&
        !has(withdrawn.answer, quotes[1]),
    );
    if (strategy === "native") assert.ok(samples.every((s) => s.bytes === 0));
    const counters = (filter) => {
      const events = calls.filter(filter);
      return [
        events.length,
        events.reduce((n, w) => n + bytes(w.request), 0),
        events.reduce((n, w) => n + bytes(w.response), 0),
      ];
    };
    const publicAnswers = [before.answer, after.answer, withdrawn.answer];
    wire.push({
      name,
      stage: "public",
      source: first.source,
      answers: publicAnswers,
      run: id,
      bounded: bounded.text,
      full,
      afterRemoval: reduced,
    });
    return {
      strategy,
      history,
      route,
      repetition,
      ms: dur,
      historyWire: counters((c) => c.stage === "history"),
      mainWire: counters(
        (c) => c.stage !== "history" && !(c.stage === "research" && route === "ephemeral"),
      ),
      childWire: counters((c) => c.stage === "research" && route === "ephemeral"),
      memory: {
        ...measured,
        modelCalls: 0,
        tokens: null,
        captureMs: Math.round(measured.captureMs),
        prepareMs: Math.round(measured.prepareMs),
        generatedBytes: samples.reduce((n, s) => n + s.bytes, 0),
        researchContextBytes: samples.find((s) => s.stage === "research")?.bytes ?? 0,
      },
      gabarito: {
        fontes: publicAnswers.map(
          (answer) =>
            quotes.filter((quote, i) => has(answer, quote) && has(answer, urls[i])).length,
        ),
        teto: publicAnswers.map((answer) => has(answer, "35 mil")),
        abstencao: publicAnswers.map((answer) =>
          /sem autorização|não autorizad|pendente/iu.test(answer),
        ),
        evidenciasVerificadas: run.findings.length,
        citacoesLimitadas: bounded.findings?.length ?? 0,
        nenhumMarcadorIsolado: true,
      },
      efeitos: 0,
      retries: 0,
    };
  } finally {
    await service.stop();
    research?.close();
    await rm(profile, { recursive: true, force: true });
  }
}

async function main() {
  const [output, evidence] = process.argv.slice(2);
  assert.ok(output && evidence, "Pass report.json and wire.jsonl.gz");
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const modifiedRuntimeFiles = execFileSync(
    "git",
    ["diff", "--name-only", "HEAD", "--", "src", "vendor"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter(Boolean);
  async function fingerprint() {
    const names = [
      "agent-service",
      "bot-store",
      "task-memory",
      "research-service",
      "provider-chat",
      "memory-strategies",
      "siesta-strategy",
      "siesta-store",
    ];
    const hashes = {};
    for (const name of [
      ...names.map((n) => `src/backend/${n}.ts`),
      "src/shared/task-memory.ts",
      "src/backend/siesta-retention.ts",
    ])
      hashes[name] = hash(await readFile(name));
    return hashes;
  }
  const sourceHashes = await fingerprint();
  const state = { name: "", stage: "setup" };
  const wire = [];
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/ps")
      return res.end(
        JSON.stringify({ models: [{ name: "g04-deterministic-v1", context_length: 16384 }] }),
      );
    if (req.url === "/v1/models") return res.end(json({ data: [{ id: "g04-deterministic-v1" }] }));
    if (req.url === "/api/show") return res.end(json({ capabilities: ["tools"], model_info: {} }));
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404).end("{}");
      return;
    }
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const request = Buffer.concat(chunks).toString("utf8");
      const response = json({
        choices: [
          { message: { role: "assistant", content: fixture(state.stage, JSON.parse(request)) } },
        ],
      });
      wire.push({ ...state, request, response });
      res.end(response);
    } catch (error) {
      res.writeHead(400).end(json({ error: String(error) }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  try {
    const results = [];
    for (const rep of [1, 2])
      for (const history of [3, 38])
        for (const route of ["direct", "ephemeral"])
          for (let i = 0; i < 3; i++) {
            const offset = Number(history === 38) + Number(route === "ephemeral");
            const strategy = strategies[(offset + (rep === 1 ? i : 2 - i)) % 3];
            results.push(
              await sample({ strategy, history, route, repetition: rep }, endpoint, state, wire),
            );
          }
    assert.deepEqual(
      await fingerprint(),
      sourceHashes,
      "Runtime source changed during the paired matrix",
    );
    const archive = gzipSync(`${wire.map(json).join("\n")}\n`, { level: 9 });
    await writeFile(evidence, archive);
    const report = {
      scenario: "G04 · pesquisa direta e auxiliar efêmero",
      candidate: revision,
      modifiedRuntimeFiles,
      runtimeSHA256: sourceHashes,
      provider:
        "Adaptador Ollama do OpenBot com servidor HTTP determinístico local v1. Sem inferência, compactação, cobrança ou tokens medidos.",
      protocolo:
        "24 perfis novos, 3/38 turnos no chat, 2 repetições e ordem alternada. Mesmo modelo, janela 16384, páginas, orçamento de pesquisa 32000 e prazo 90 s. A primeira fala registra teto e ausência de autorização. Duas páginas competem e têm miolo privado. A mesma pergunta volta após retirada de uma página e de todo o recibo. Autorização para leitura; destino de escrita ausente.",
      medidas:
        "As tuplas de transporte contêm chamadas POST, bytes UTF-8 de requisição e bytes de resposta. historyWire mede preparação. mainWire e childWire cobrem pesquisa e três respostas seguintes. O motor prepara contexto local e faz zero chamadas próprias nesta fixture; seus bytes já integram o POST quando encaminhados. Tempos do motor são monotônicos no processo, sem inferir CPU, cache ou custo monetário. Tempo de pesquisa/retirada inclui as três consultas. O auxiliar efêmero não vira perfil persistente.",
      lacunas:
        "O formato e a decisão do servidor são determinísticos. Esta matriz mede transporte, respostas públicas, isolamento e custo em bytes. Qualidade de raciocínio e compactação do Codex precisam da série de conversas reais. Não há efeito externo autorizado nesta tarefa. O limite de 190 B é medido na interface de evidência do coordenador; os outros pedidos usam a janela normal.",
      provas:
        "JSONL comprimido contém todos os pedidos HTTP reais e retornos de geração e cada resposta publicada, incluindo trechos antes, durante corte de 190 B e após retirada.",
      wireSHA256: hash(archive),
      diferencasPareadas: [3, 38].flatMap((history) =>
        ["direct", "ephemeral"].map((route) => {
          const rows = results.filter((r) => r.history === history && r.route === route);
          function differences(measure) {
            return ["openbot-native", "siesta-native", "siesta-openbot"].map((comparison) => {
              const [a, b] = comparison.split("-");
              return [1, 2].map(
                (repetition) =>
                  measure(rows.find((r) => r.strategy === a && r.repetition === repetition)) -
                  measure(rows.find((r) => r.strategy === b && r.repetition === repetition)),
              );
            });
          }
          return {
            history,
            route,
            entradaTotalBytes: differences(
              (r) => r.historyWire[1] + r.mainWire[1] + r.childWire[1],
            ),
            entradaPesquisaERetiradasBytes: differences((r) => r.mainWire[1] + r.childWire[1]),
            prazosComFonte: differences((r) => r.gabarito.fontes.reduce((n, v) => n + v, 0)),
            tetoPublicado: differences((r) => r.gabarito.teto.filter(Boolean).length),
          };
        }),
      ),
      ordemDasDiferencas:
        "[OpenBot−Nativo, Siesta−Nativo, Siesta−OpenBot]; cada par interno contém as repetições 1 e 2.",
      results,
    };
    await writeFile(output, `${json(report, null, 2)}\n`);
    console.log(
      results.length +
        " conversations, " +
        wire.filter((w) => w.request).length +
        " POSTs; " +
        output,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
