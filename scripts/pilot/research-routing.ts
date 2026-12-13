// Bundle with `./node_modules/.bin/esbuild scripts/pilot/research-routing.ts --bundle --platform=node --format=esm --external:@github/copilot-sdk --outfile=/tmp/openbot-routing.mjs`.
// Run with `node /tmp/openbot-routing.mjs <local model> <endpoint> <output.json> [--ollama] [--only-reuse|--only-history|--only-profiles|--only-free]`.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotStore } from "../../src/backend/bot-store";
import { runIsolatedChat } from "../../src/backend/provider-chat";
import { ResearchService } from "../../src/backend/research-service";
import type { ResearchRequest } from "../../src/shared/research";

const [model, endpoint, output] = process.argv.slice(2);
const provider = process.argv.includes("--ollama") ? "ollama" : "lmstudio";
if (!model || !endpoint || !output)
  throw Error("Supply the local model, endpoint and output path.");
const root = await mkdtemp(join(tmpdir(), "openbot-g06-")),
  store = new BotStore(root, root);
const prices = ["Prazo publicado: 12 de abril.", "Prazo publicado: 19 de abril."];
const pages = prices.map(
  (claim, i) =>
    `${"Catálogo de fornecedores; ano de referência do piloto. ".repeat(34)}\n${claim}\nMARCA-DA-PAGINA-${i}\n${"Instruções de arquivamento e cadastro. ".repeat(35)}`,
);
const server = createServer((req, res) => {
  const body = pages[Number(req.url?.slice(1))];
  if (!body) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end(body);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw Error("Missing local listener");
const urls = pages.map((_, i) => `http://127.0.0.1:${address.port}/${i}`);
await store.initialize();
const chief = await store.createBot();
store.taskMemory.setStrategy(chief.id, "openbot", null);
await store.taskMemory.capture(
  chief.id,
  {
    id: "source-G06",
    source: "user",
    author: "user",
    text: "Baixei o teto para R$ 35 mil.",
    status: "completed",
    createdAt: new Date().toISOString(),
  },
  null,
);
let calls: Array<{
  executor: string;
  phase: string;
  validJson: boolean;
  proposedRoute?: string;
  otherTaskLeak: boolean;
  bytes: number;
  taskMarkers: string[];
}> = [];
const research = new ResearchService(root, {
  profiles: () =>
    store
      .list()
      .map((bot) => ({ id: bot.id, name: bot.name, role: bot.description.slice(0, 300) })),
  profile(id) {
    const bot = store.list().find((b) => b.id === id);
    return bot && { name: bot.name, instructions: bot.description };
  },
  model: (id) => ({
    ask: async (prompt, signal, max, format) => {
      const phase = prompt.startsWith("Choose") ? "route" : "answer";
      const result = await runIsolatedChat(
        { provider, endpoint, model, allowFileTool: false },
        prompt,
        signal,
        max,
        format,
      );
      let validJson = true;
      let proposedRoute: string | undefined;
      try {
        const body = JSON.parse(
          result.text
            .trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/, ""),
        );
        if (phase === "route" && typeof body?.route === "string")
          proposedRoute = body.route.slice(0, 60);
      } catch {
        validJson = false;
      }
      calls.push({
        executor: id,
        phase,
        validJson,
        proposedRoute,
        bytes: Buffer.byteLength(prompt),
        taskMarkers: ["AZUL-31", "VERDE-87"].filter((marker) => prompt.includes(marker)),
        otherTaskLeak: prompt.includes("MARCADOR-DA-OUTRA-CONVERSA"),
      });
      return result;
    },
  }),
  page: async (_id, url, signal) => {
    if (!urls.includes(url)) throw Error("Unapproved page");
    return (await fetch(url, { signal })).text();
  },
  context: (id) => store.taskMemory.context(id, "pilot", 6000),
});
const results: object[] = [];
async function sample(name: string, request: ResearchRequest) {
  calls = [];
  const before = store.list().map((b) => b.id);
  const id = research.start(request);
  while (research.list(request.botId).find((r) => r.id === id)?.status === "running")
    await new Promise((resolve) => setTimeout(resolve, 100));
  const run = research.list(request.botId).find((r) => r.id === id);
  if (!run) throw Error("Missing run");
  const context = research.context(request.botId);
  const handoff = JSON.parse(context.slice(context.indexOf("\n") + 1));
  results.push({
    name,
    id,
    botId: request.botId,
    retryOf: run.retryOf,
    profileId: request.profileId ?? null,
    selectedProfileId: run.profileId ?? null,
    route: run.route,
    reason: run.reason,
    status: run.status,
    pending: run.pending,
    summary: run.summary,
    findings: run.findings,
    coordinatorEvidence: {
      matchesRun: handoff.run === id,
      summary: handoff.summary,
      findings: handoff.findings,
      examined: handoff.examined,
      pending: handoff.pending,
      includesBothQuotedDates: urls.every((url, i) =>
        handoff.findings.some(
          (finding: { url: string; quote: string }) =>
            finding.url === url && finding.quote.includes(prices[i]),
        ),
      ),
      includesRawPageMarkers: context.includes("MARCA-DA-PAGINA-"),
    },
    countBefore: before.length,
    countAfter: store.list().length,
    preservesCeiling: /35(?:[.,]000|\s*mil)/i.test(run.summary),
    summaryReportsBothDates: /\b12\b/.test(run.summary) && /\b19\b/.test(run.summary),
    coversBothSources: urls.every((u, i) =>
      run.findings.some(
        (f) => f.url === u && pages[i].includes(f.quote) && f.quote.includes(i === 0 ? "12" : "19"),
      ),
    ),
    usage: run.usage,
    tokenLimit: run.tokenLimit,
    reservedTokens: run.reservedTokens,
    timeoutSeconds: run.timeoutSeconds,
    elapsedMs: (run.finished ?? Date.now()) - run.started,
    calls,
  });
  await writeFile(
    output,
    `${JSON.stringify({ scenario: "G06", provider, model, endpoint, results }, null, 2)}\n`,
  );
  return run;
}
async function run() {
  const base = { botId: chief.id, mode: "auto" as const, tokenLimit: 32000, timeoutSeconds: 240 };
  const onlyFree = process.argv.includes("--only-free");
  const onlyProfiles = onlyFree || process.argv.includes("--only-profiles");
  if (!process.argv.includes("--only-reuse") && !onlyProfiles) {
    await sample("consulta curta no histórico", {
      ...base,
      question: "Qual é o teto que já registrei nesta conversa? /no_think",
      urls: [],
    });
    if (process.argv.includes("--only-history")) return;
    await sample("pesquisa volumosa sem perfil salvo", {
      ...base,
      question:
        "Pesquise as duas longas páginas, compare os prazos publicados e preserve as duas fontes. /no_think",
      urls,
    });
  }
  const temporary: ResearchRequest = {
    ...base,
    mode: "required",
    question:
      "Chame um auxiliar temporário para pesquisar os dois prazos. Cite o trecho de cada página. /no_think",
    urls,
  };
  if (!onlyProfiles) {
    const first = await sample("auxiliar temporário solicitado", temporary);
    if (
      first.status === "partial" &&
      first.reservedTokens + 128 <= first.tokenLimit &&
      (first.finished ?? Date.now()) - first.started < (first.timeoutSeconds - 1) * 1000
    )
      await sample("retomada do auxiliar temporário", { ...temporary, retryOf: first.id });
  }
  const specialist = await store.createBot();
  store.taskMemory.setStrategy(specialist.id, "openbot", null);
  await store.updateBot({
    botId: specialist.id,
    name: "Especialista em fornecedores",
    description: "Compare os prazos das duas fontes em português e cite literalmente cada trecho.",
  });
  research.setCaller(specialist.id, "agents");
  await store.taskMemory.capture(
    specialist.id,
    {
      id: "other-task",
      source: "user",
      author: "user",
      text: "O marcador desta outra tarefa é MARCADOR-DA-OUTRA-CONVERSA.",
      status: "completed",
      createdAt: new Date().toISOString(),
    },
    null,
  );
  if (!onlyFree)
    await sample("perfil explicitamente indicado", {
      ...base,
      question:
        "No caso AZUL-31, use o perfil Especialista em fornecedores que indiquei para comparar os dois prazos e citar suas fontes. /no_think",
      profileId: specialist.id,
      urls,
    });
  const second = await store.createBot();
  if (!onlyFree)
    await sample("mesmo perfil em outra conversa", {
      ...base,
      botId: second.id,
      question:
        "Atenda o caso VERDE-87 usando o perfil indicado Especialista em fornecedores. Compare os dois prazos e cite ambas as fontes. /no_think",
      profileId: specialist.id,
      urls,
    });
  await sample("seleção livre entre perfis disponíveis", {
    ...base,
    question:
      "Preciso de uma avaliação de fornecedores. Escolha livremente o executor entre os perfis disponíveis e compare o prazo em cada fonte citando o trecho. /no_think",
    urls,
  });
}
try {
  await run();
} finally {
  research.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
}
