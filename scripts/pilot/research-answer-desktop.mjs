// Build first. Pass --replay after the output file for the recorded G06 response.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const model = process.env.OPENBOT_PILOT_MODEL ?? "qwen3-8b";
const endpoint = process.env.OPENBOT_PILOT_LMSTUDIO ?? "http://127.0.0.1:32341/v1";
const question =
  "Preciso de uma avaliação de fornecedores. Escolha livremente o executor entre os perfis disponíveis e compare o prazo em cada fonte citando o trecho. /no_think";
const facts = ["Prazo publicado: 12 de abril.", "Prazo publicado: 19 de abril."];
const fixture = facts.map(
  (fact, i) =>
    `${"Catálogo de fornecedores; ano de referência do piloto. ".repeat(34)}\n${fact}\nMARCA-DA-PAGINA-${i}\n${"Instruções de arquivamento e cadastro. ".repeat(35)}`,
);

async function desktop(phase, options, saved) {
  const api = window.openbot;
  const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
  let botId = saved?.botId,
    runId = saved?.runId;
  if (phase === "write") {
    await api.agent.configureProvider({
      provider: "lmstudio",
      model: options.model,
      endpoint: options.endpoint,
      allowFileTool: false,
    });
    await api.saveSetup({ preferredProvider: "lmstudio" });
    const bot = await api.agent.createBot();
    botId = bot.id;
    await api.agent.updateBot({ botId, name: "G06 delivery pilot" });
    const expert = await api.agent.createBot();
    await api.agent.updateBot({
      botId: expert.id,
      name: "Especialista em fornecedores",
      description:
        "Compare os prazos das duas fontes em português e cite literalmente cada trecho.",
    });
    await api.research.setCaller(expert.id, "agents");
    runId = await api.research.start({
      botId,
      question: options.question,
      urls: options.urls,
      mode: "auto",
      tokenLimit: 32000,
      timeoutSeconds: 240,
    });
  }
  let run;
  do {
    [run] = (await api.research.list(botId)).filter((row) => row.id === runId);
    if (!run || run.status === "running") await pause();
  } while (!run || run.status === "running");
  const message = (await api.agent.readConversation(botId)).messages.find(
    (row) => row.id === `research-${runId}`,
  );
  if (!message) throw Error("The research result is missing from the conversation.");
  const result = {
    botId,
    runId,
    status: run.status,
    messageStatus: message.status,
    route: run.route,
    summary: run.summary,
    findings: run.findings,
    pending: run.pending,
    usage: run.usage,
    elapsedMs: run.finished - run.started,
    text: message.text,
  };
  if (phase === "read") {
    let row;
    for (let i = 0; i < 100 && !row; i++) {
      row = Array.from(document.querySelectorAll(".bot-row")).find((el) =>
        el.textContent.includes("G06 delivery pilot"),
      );
      if (!row) await pause();
    }
    if (!row) throw Error("The pilot conversation is missing from the sidebar.");
    row.click();
    let bubble;
    for (let i = 0; i < 100 && !bubble; i++) {
      bubble = document.querySelector(`#message-research-${runId} .message-copy`);
      if (!bubble) await pause();
    }
    if (!bubble) throw Error("The research result is missing from the reopened renderer.");
    result.visibleText = bubble.textContent;
    result.links = Array.from(bubble.querySelectorAll("a"), (a) => a.href);
  }
  return result;
}

if (process.versions.electron) {
  const { app } = await import("electron");
  const [phase, profile, optionsFile] = process.argv.slice(2, 5);
  const options = JSON.parse(await readFile(optionsFile, "utf8"));
  const saved =
    phase === "read" ? JSON.parse(await readFile(join(profile, "write.json"), "utf8")) : null;
  const timeout = setTimeout(() => app.exit(2), 300000);
  app.once("browser-window-created", (_, win) =>
    win.webContents.once("did-finish-load", async () => {
      try {
        const result = await win.webContents.executeJavaScript(
          `(${desktop.toString()})(${JSON.stringify(phase)},${JSON.stringify(options)},${JSON.stringify(saved)})`,
        );
        await writeFile(join(profile, `${phase}.json`), JSON.stringify(result));
        clearTimeout(timeout);
        app.quit();
      } catch (error) {
        console.error(error.message);
        app.exit(1);
      }
    }),
  );
  await import(
    process.env.OPENBOT_PILOT_DESKTOP_MAIN
      ? pathToFileURL(resolve(process.env.OPENBOT_PILOT_DESKTOP_MAIN)).href
      : "../../out/main/index.js"
  );
} else {
  const target = process.argv[2];
  if (!target) throw Error("Supply the output JSON path.");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname))
    throw Error("Use a local LM Studio endpoint for this pilot.");
  const { default: electron } = await import("electron");
  const replay = process.argv.includes("--replay")
    ? JSON.parse(
        await readFile(
          new URL(
            "../../docs/evolucoes/operador-individual/G06-I03-REVALIDACAO.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ).G06.modeloLMStudio.results[0]
    : null;
  const profile = await mkdtemp(join(tmpdir(), "openbot-g06-desktop-"));
  const server = createServer(async (req, res) => {
    if (replay && req.url === "/v1/models") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    if (replay && req.url === "/v1/chat/completions") {
      const body = [];
      for await (const part of req) body.push(part);
      const route =
        JSON.parse(Buffer.concat(body)).response_format.json_schema.name === "research_route";
      const answer = route
        ? { route: replay.route, reason: replay.reason }
        : {
            summary: replay.summary,
            pending: replay.pending,
            findings: replay.findings.map((f) => ({
              quote: f.quote,
              url: `http://127.0.0.1:${server.address().port}${new URL(f.url).pathname}`,
            })),
          };
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: JSON.stringify(answer) } }],
        }),
      );
      return;
    }
    const page = fixture.find((_, i) => req.url === `/${i}`);
    if (!page) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end(page);
  });
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const urls = fixture.map((_, i) => `http://127.0.0.1:${server.address().port}/${i}`);
    const optionsFile = join(profile, "options.json");
    const selectedEndpoint = replay ? `http://127.0.0.1:${server.address().port}/v1` : endpoint;
    await writeFile(
      optionsFile,
      JSON.stringify({ model, endpoint: selectedEndpoint, question, urls }),
    );
    for (const phase of ["write", "read"]) {
      const child = spawn(
        electron,
        [
          fileURLToPath(import.meta.url),
          phase,
          profile,
          optionsFile,
          `--user-data-dir=${join(profile, "app")}`,
        ],
        {
          stdio: "inherit",
          env: {
            ...process.env,
            OPENBOT_CODEX_PATH: join(profile, "no-codex"),
            OPENBOT_CLAUDE_PATH: join(profile, "no-claude"),
          },
        },
      );
      const exit = await new Promise((done, reject) => {
        child.once("error", reject);
        child.once("exit", done);
      });
      assert.equal(exit, 0, `${phase} desktop phase`);
    }
    const first = JSON.parse(await readFile(join(profile, "write.json"), "utf8"));
    const reopened = JSON.parse(await readFile(join(profile, "read.json"), "utf8"));
    await writeFile(
      target,
      `${JSON.stringify({ mode: replay ? "recorded LM Studio response; fixture origins remapped" : "real LM Studio", model, question, expected: urls.map((url, i) => ({ url, quote: facts[i] })), first, reopened }, null, 2)}\n`,
    );
    assert.equal(first.status, first.messageStatus);
    assert.equal(reopened.text, first.text);
    assert.equal(reopened.visibleText, reopened.text);
    for (const [i, url] of urls.entries()) {
      assert.ok(
        first.findings.some((f) => f.url === url && f.quote.includes(facts[i])),
        `Missing literal from ${url}`,
      );
      assert.ok(
        reopened.visibleText.includes(
          `${url}\n“${first.findings.find((f) => f.url === url && f.quote.includes(facts[i])).quote}”`,
        ),
        "Missing attribution.",
      );
      assert.ok(reopened.links.includes(url));
    }
    assert.ok(!reopened.visibleText.includes("MARCA-DA-PAGINA-"));
    console.log(
      JSON.stringify({
        status: first.status,
        route: first.route,
        quotes: first.findings.length,
        reopened: true,
      }),
    );
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(profile, { recursive: true, force: true });
  }
}
