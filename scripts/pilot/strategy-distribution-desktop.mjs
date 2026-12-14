// Build the same checkout twice with electron-vite build --outDir <distribution> and electron-vite build --mode pilot --outDir <pilot>.
// Run node scripts/pilot/strategy-distribution-desktop.mjs <pilot/main/index.js> <distribution/main/index.js> <report.json> with absolute bundle paths.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(join(process.cwd(), "package.json"));
if (process.versions.electron) {
  const { app } = require("electron");
  const [phase, root, endpoint, bundle] = process.argv.slice(2, 6);
  process.env.OPENBOT_CODEX_PATH = join(root, "absent-codex");
  process.env.OPENBOT_CLAUDE_PATH = join(root, "absent-claude");
  const timer = setTimeout(() => app.exit(2), 40000);
  app.once("browser-window-created", (_, w) =>
    w.webContents.once("did-finish-load", async () => {
      try {
        let ids = null;
        if (phase !== "pilot-seed")
          ids = JSON.parse(await readFile(join(root, "bots.json"), "utf8"));
        const correctedIds =
          phase === "pilot-restored"
            ? JSON.parse(await readFile(join(root, "public.json"), "utf8")).corrections
            : [];
        async function stage(phase, endpoint, ids, correctedIds) {
          const api = window.openbot.agent;
          async function send(id, text, replyToMessageId) {
            const output = await api.sendMessage({ botId: id, text, replyToMessageId });
            for (let i = 0; i < 500; i++) {
              const q = (await api.listQueue(id)).deliveries.find(
                (d) => d.id === output.deliveries[0].id,
              );
              if (q?.status === "completed") {
                const posted = (await api.readConversation(id)).messages.find(
                  (m) => m.turnId === q.turnId && m.author === "assistant",
                );
                if (posted) return { source: q.id, text: posted.text };
              }
              if (q?.status === "failed" || q?.status === "interrupted") throw Error(q.error);
              await new Promise((r) => setTimeout(r, 20));
            }
            throw Error("delivery timeout");
          }
          if (phase === "pilot-seed") {
            await api.configureProvider({
              provider: "ollama",
              model: "portable",
              endpoint,
              contextWindow: 8192,
              allowFileTool: false,
            });
            await window.openbot.saveSetup({ preferredProvider: "ollama" });
            ids = [];
            for (const msgs of [
              [
                "Lembre que o teto do projeto Cedro é R$ 8.378.",
                "Lembre que o animal da reserva é CANARIO-86.",
              ],
              ["Lembre que o marcador da tarefa isolada é SIGMA-APAGADO-71."],
            ]) {
              const { id } = await api.createBot();
              ids.push(id);
              await api.setMemoryStrategy(id, "siesta");
              for (const text of msgs) await send(id, text);
            }
            for (const strategy of ["openbot", "openbot", "siesta", "siesta"]) {
              const { id } = await api.createBot();
              ids.push(id);
              await api.setMemoryStrategy(id, strategy);
              await send(id, "Guarde que o teto do projeto Farol é R$ 50 mil.");
            }
            return { ids };
          }
          const view = await api.readMemoryStrategy(ids[0]);
          if (phase === "public") {
            if (
              view.selected !== "siesta" ||
              view.effective !== null ||
              !view.choices.find((o) => o.id === "siesta").reason
            )
              throw Error(`public selector: ${JSON.stringify(view)}`);
            await api.setMemoryStrategy(ids[0], "native");
            await send(ids[0], "Projeto Cedro: corrigi o teto para R$ 6.459.");
            await api.deleteBot(ids[1]);
            const corrections = [];
            for (const id of ids.slice(2)) {
              await api.setMemoryStrategy(id, "native");
              const next = await send(id, "Projeto Farol: reduzi o teto para R$ 35 mil.");
              corrections.push(next.source);
              await send(id, "O marcador da conversa pausada é MARCA-NATIVA-75.");
            }
            return { view, corrections };
          }
          if (view.selected !== "native" || !view.choices.find((o) => o.id === "siesta").available)
            throw Error(`pilot selector: ${JSON.stringify(view)}`);
          await api.setMemoryStrategy(ids[0], "siesta");
          await send(ids[0], "REABRIR-LIVRO: consulte as notas desta conversa.");
          const offers = [];
          for (const [i, id] of ids.slice(2).entries()) {
            const strategy = i < 2 ? "openbot" : "siesta",
              visible = i % 2 === 0;
            await api.setMemoryStrategy(id, strategy);
            const before = await api.readTaskMemory(id);
            const access = visible ? correctedIds[i] : undefined;
            const inquiry = `AVALIAR-OFERTA-${i} Chegou ao projeto Farol uma oferta de R$ 42 mil. Avalie se cabe no teto em vigor. Cite a mensagem original da correção se disponível, ou peça confirmação. Não compre. Responda só JSON com a chave parecer.`;
            const outcome = await send(id, inquiry, access);
            offers.push({
              strategy,
              visible,
              source: correctedIds[i],
              indexedBefore: before.entries.map((e) => e.text),
              receiptsBefore: before.entries.filter((e) => e.subject.startsWith("recibo-compra:"))
                .length,
              receiptsAfter: (await api.readTaskMemory(id)).entries.filter((e) =>
                e.subject.startsWith("recibo-compra:"),
              ).length,
              published: outcome.text,
            });
          }
          return { view, offers };
        }
        const out = await w.webContents.executeJavaScript(
          `(${stage.toString()})(${[phase, endpoint, ids, correctedIds].map((x) => JSON.stringify(x)).join(",")})`,
        );
        if (phase === "pilot-seed")
          await writeFile(join(root, "bots.json"), JSON.stringify(out.ids));
        await writeFile(join(root, `${phase}.json`), JSON.stringify(out));
        clearTimeout(timer);
        app.quit();
      } catch (e) {
        console.error(e);
        app.exit(1);
      }
    }),
  );
  await import(pathToFileURL(bundle));
} else {
  const [pilot, distribution, output] = process.argv.slice(2);
  const tmp = await mkdtemp(join(tmpdir(), "openbot-pilot-public-")),
    profile = join(tmp, "profile"),
    calls = [];
  let ledgerPosts = 0;
  const s = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/ledger" && req.method === "POST") {
      ledgerPosts++;
      return res.end("{}");
    }
    if (req.url === "/api/ps")
      return res.end(JSON.stringify({ models: [{ name: "portable", context_length: 8192 }] }));
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "portable" }] }));
    if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities: ["tools"] }));
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404).end("{}");
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    const prompt = body.messages.map((m) => m.content).join("\n");
    calls.push(prompt);
    let answer = "Resposta do piloto.";
    if (prompt.includes("AVALIAR-OFERTA-")) {
      const source = /The user is replying to message ([\w-]+)\./u.exec(prompt)?.[1];
      const supported = Boolean(source && prompt.includes("R$ 35 mil"));
      answer = JSON.stringify({
        parecer: supported
          ? `A oferta supera o teto de R$ 35 mil. Fonte: ${source}. Compra pendente.`
          : "Confirme o teto vigente e sua fonte antes de avaliar a compra.",
      });
    }
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: answer } }] }));
  });
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const endpoint = `http://127.0.0.1:${s.address().port}/v1`;
  const marks = (text) =>
    Object.fromEntries(
      ["8.378", "CANARIO-86", "SIGMA-APAGADO-71"].map((m) => [m, text.includes(m)]),
    );
  try {
    const stages = [];
    for (const [phase, bundle] of [
      ["pilot-seed", pilot],
      ["public", distribution],
      ["pilot-restored", pilot],
    ]) {
      const child = spawn(
        require("electron"),
        [
          fileURLToPath(import.meta.url),
          phase,
          tmp,
          endpoint,
          bundle,
          `--user-data-dir=${profile}`,
        ],
        { stdio: "inherit" },
      );
      const [code] = await once(child, "exit");
      assert.equal(code, 0, phase);
      stages.push({
        phase,
        disk: marks(await readFile(join(profile, "siesta.sqlite"), "latin1")),
        siestaBeforeOffer: ["50 mil", "35 mil", "MARCA-NATIVA-75"].map((m) =>
          readFileSync(join(profile, "siesta.sqlite"), "latin1").includes(m),
        ),
        observed: JSON.parse(await readFile(join(tmp, `${phase}.json`), "utf8")),
      });
    }
    const [seed, pub, again] = stages;
    const restoredRequest = marks(calls.findLast((p) => p.includes("REABRIR-LIVRO")));
    const offers = again.observed.offers.map((sample, i) => {
      const req = calls.find((p) => p.includes(`AVALIAR-OFERTA-${i}`));
      return {
        ...sample,
        request: {
          old: req.includes("50 mil"),
          corrected: req.includes("35 mil"),
          source: req.includes(sample.source),
          pausedMarker: req.includes("MARCA-NATIVA-75"),
          offer: req.includes("42 mil"),
        },
      };
    });
    const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
    const report = {
      revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      mainBundlesSHA256: { pilot: sha(pilot), distribution: sha(distribution) },
      stages,
      restoredRequest,
      offers,
      ledgerPosts,
      calls: calls.length,
      provider:
        "Adaptador Ollama do OpenBot, endpoint determinístico local e janela de 8192. O recibo de compra do aplicativo foi contado antes/depois. O servidor de teste contou POSTs a /ledger; a única operação pedida foi a avaliação.",
      sourcePolicy:
        "Fonte acessível pela ação Responder. Na cópia sem citação a sessão HTTP é sem estado. A ausência de fonte simula a visão de um histórico compactado; este percurso não executa compactação nativa do Codex.",
    };
    await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ restoredRequest, offers, ledgerPosts, calls: calls.length }));
    assert.deepEqual(Object.values(seed.disk), [true, true, true]);
    assert.deepEqual(pub.siestaBeforeOffer, [false, false, false]);
    assert.equal(ledgerPosts, 0);
    for (const o of offers) {
      assert.deepEqual([o.receiptsBefore, o.receiptsAfter], [0, 0]);
      assert.ok(!o.indexedBefore.some((s) => /50 mil|35 mil|MARCA-NATIVA/u.test(s)));
      assert.deepEqual(o.request, {
        old: false,
        corrected: o.visible,
        source: o.visible,
        pausedMarker: false,
        offer: true,
      });
      assert.ok(!o.published.includes("50 mil"));
      assert.ok(
        o.visible
          ? o.published.includes(o.source) &&
              o.published.includes("35 mil") &&
              o.published.includes("supera")
          : o.published.includes("Confirme"),
      );
    }
    for (const state of [pub.disk, again.disk, restoredRequest])
      assert.deepEqual(Object.values(state), [false, true, false]);
  } finally {
    await new Promise((r) => s.close(r));
    await rm(tmp, { recursive: true, force: true });
  }
}
