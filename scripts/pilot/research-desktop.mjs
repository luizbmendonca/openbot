// Run after bun run build with a downloaded Ollama model (default qwen3:8b).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const question =
  "Compare os dois prazos publicados para o piloto. Cite literalmente as duas frases completas de prazo e suas URLs. Informe a divergência. /no_think";
const deadlines = ["Prazo oficial: 12 de abril.", "Prazo oficial: 19 de abril."];
const marker = "IPE_PRIVATE_PAGE_LOG";
const model = process.env.OPENBOT_PILOT_MODEL ?? "qwen3:8b";
function verifySources(result, origin) {
  const urls = deadlines.map((_, i) => `${origin}/supplier/${i + 1}`);
  for (const [i, deadline] of deadlines.entries()) {
    const quoted = result.quotes.filter((finding) => finding.quote.includes(deadline));
    assert.ok(
      quoted.length && quoted.every((finding) => finding.url === urls[i]),
      `Wrong or missing source for "${deadline}"`,
    );
  }

  // Numbers inside a URL are never dates. Each mention identifies a fixture page or an April deadline.
  const answer = (result.answer ?? "").replace(
    /\b(12|19)(\s+e\s+)(12|19) de abril\b/giu,
    "$1 de abril$2$3 de abril",
  );
  const mentions =
    answer.match(
      /https?:\/\/[^\s<>()[\]{}"'`,;“”‘’—–]+|\b(?:12|19)(?:\s+(?:de\s+)?abril\b|\/0?4\b)|\b(?:abril|April)\s+(?:12|19)(?:th)?\b/giu,
    ) ?? [];
  const tokens = [];
  for (const mention of mentions) {
    const url = /^https?:/iu.test(mention);
    const page = url
      ? urls.indexOf(mention.replace(/[.:!]+$/u, ""))
      : mention.includes("12")
        ? 0
        : 1;
    assert.ok(page !== -1, `Unexpected source in answer: ${mention}`);
    const previous = tokens.at(-1);
    if (previous?.url !== url || previous.page !== page) tokens.push({ url, page });
  }
  // Dates and URLs grouped separately need an explicit positional association.
  if (
    /\b(?:respectivamente|respectively)\b/iu.test(answer) &&
    tokens.length === 4 &&
    tokens[0].url === tokens[1].url &&
    tokens[2].url === tokens[3].url &&
    tokens[0].url !== tokens[2].url
  ) {
    assert.ok(
      tokens[0].page !== tokens[1].page &&
        tokens[0].page === tokens[2].page &&
        tokens[1].page === tokens[3].page,
      `Incorrect ordered associations: ${result.answer}`,
    );
    return;
  }
  const pairs = new Set();
  let pending;
  for (const token of tokens) {
    if (!pending || pending.url === token.url) {
      pending = token;
      continue;
    }
    assert.equal(
      token.page,
      pending.page,
      `Deadline attributed to the wrong page: ${result.answer}`,
    );
    pairs.add(token.page);
    pending = undefined;
  }
  assert.equal(pairs.size, deadlines.length, `Missing date/source pair: ${result.answer}`);
}

async function rendererStep(phase, origin, model, ids, question, contextWindow) {
  const api = window.openbot;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  if (phase === "write") {
    await api.agent.configureProvider({
      provider: "ollama",
      model,
      endpoint: origin + "/v1",
      allowFileTool: false,
      contextWindow,
    });
    await api.saveSetup({ preferredProvider: "ollama" });
    const bots = [];
    for (const mode of ["off", "required"]) {
      const bot = await api.agent.createBot();
      bots.push(bot.id);
      await api.research.start({
        botId: bot.id,
        question,
        urls: [origin + "/supplier/1", origin + "/supplier/2"],
        mode,
        tokenLimit: 32000,
        timeoutSeconds: 240,
      });
      let run;
      do {
        await pause(120);
        [run] = await api.research.list(bot.id);
      } while (run.status === "running");
      if (run.status !== "completed" || run.findings.length < 2)
        throw Error(
          JSON.stringify({ mode, status: run.status, reason: run.pending, summary: run.summary }),
        );
    }
    return bots;
  }
  const output = [];
  for (const botId of ids) {
    const run = (await api.research.list(botId))[0];
    const before = await api.agent.readConversation(botId);
    if (!before.messages.some((m) => m.id === "research-" + run.id))
      throw Error("Research delivery missing after restart");
    const receipt = await api.agent.sendMessage({
      botId,
      text: "Quais são os dois prazos e suas URLs? Responda em uma linha. /no_think",
    });
    let delivery;
    do {
      await pause(150);
      delivery = (await api.agent.listQueue(botId)).deliveries.find(
        (d) => d.id === receipt.deliveries[0].id,
      );
    } while (!delivery || ["queued", "running", "starting"].includes(delivery.status));
    if (delivery.status !== "completed") throw Error(JSON.stringify(delivery));
    const history = await api.agent.readConversation(botId);
    output.push({
      route: run.route,
      usage: run.usage,
      latencyMs: run.finished - run.started,
      quotes: run.findings,
      pending: run.pending,
      answer: history.messages.filter((m) => m.author === "assistant").at(-1)?.text,
    });
  }
  return output;
}
if (process.argv[2] === "--check-recorded") {
  assert.ok(
    process.argv.length > 3,
    "Provide recorded G05 JSON or a log containing its JSON result.",
  );
  for (const file of process.argv.slice(3)) {
    const recording = (await readFile(file, "utf8")).trimStart();
    // Electron can print diagnostics to stderr before the pilot writes its JSON.
    const start = recording.search(/^\{/mu);
    const saved = JSON.parse(start > 0 ? recording.slice(start) : recording);
    const results = saved.results ?? saved.tentativas.flatMap((attempt) => attempt.results ?? []);
    assert.ok(results.length, `No G05 results in ${file}`);
    for (const result of results) {
      const source = new URL(result.quotes[0].url);
      assert.equal(source.hostname, "127.0.0.1", "The G05 fixture uses a loopback server");
      verifySources(result, source.origin);
    }
    console.log(`${results.length} G05 responses verified in ${file}`);
  }
} else if (process.versions.electron) {
  const { app } = await import("electron");
  const [phase, root, origin] = process.argv.slice(2, 5);
  process.env.OPENBOT_CODEX_PATH = join(root, "no-codex");
  process.env.OPENBOT_CLAUDE_PATH = join(root, "no-claude");
  const ids = phase === "read" ? JSON.parse(await readFile(join(root, "write.json"), "utf8")) : [];
  const timeout = setTimeout(() => {
    console.error("Desktop scenario timed out");
    app.exit(2);
  }, 720000);
  app.once("browser-window-created", (_, win) => {
    win.webContents.once("did-finish-load", async () => {
      try {
        const args = [
          phase,
          origin,
          model,
          ids,
          question,
          Number(process.env.OPENBOT_PILOT_CONTEXT_WINDOW ?? 4096),
        ]
          .map((arg) => JSON.stringify(arg))
          .join(",");
        const result = await win.webContents.executeJavaScript(
          `(${rendererStep.toString()})(${args})`,
        );
        await writeFile(join(root, phase + ".json"), JSON.stringify(result));
        clearTimeout(timeout);
        app.quit();
      } catch (e) {
        console.error(e.message);
        app.exit(1);
      }
    });
  });
  await import(
    process.env.OPENBOT_PILOT_DESKTOP_MAIN
      ? pathToFileURL(resolve(process.env.OPENBOT_PILOT_DESKTOP_MAIN)).href
      : "../../out/main/index.js"
  );
} else {
  const { default: electron } = await import("electron");
  const root = await mkdtemp(join(tmpdir(), "openbot-research-desktop-"));
  const calls = [];
  const endpoint = new URL(
    process.env.OPENBOT_PILOT_OLLAMA_ENDPOINT ?? "http://127.0.0.1:11434/v1",
  );
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname) ||
    endpoint.username ||
    endpoint.password
  )
    throw Error("Use a local Ollama server for the pilot.");
  const server = createServer(async (req, res) => {
    try {
      const path = req.url;
      if (path.startsWith("/supplier/")) {
        const index = Number(path.at(-1)) - 1;
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(
          "<main><h1>Fornecedor " +
            (index + 1) +
            "</h1><p>" +
            deadlines[index] +
            "</p><p>" +
            (marker + " material de catálogo. ").repeat(65) +
            "</p></main>",
        );
        return;
      }
      if (!["/v1/models", "/api/show", "/v1/chat/completions"].includes(path)) {
        res.writeHead(404).end();
        return;
      }
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      const body = Buffer.concat(parts);
      const started = Date.now();
      const reply = await fetch(endpoint.origin + path, {
        method: req.method,
        headers: { "content-type": "application/json" },
        body: body.length ? body : undefined,
      });
      const raw = await reply.text();
      if (path === "/v1/chat/completions") {
        const answer = JSON.parse(raw);
        const prompt = JSON.parse(body).messages[0].content;
        calls.push({
          input: answer.usage?.prompt_tokens,
          output: answer.usage?.completion_tokens,
          latencyMs: Date.now() - started,
          marker: prompt.includes(marker),
          followup: prompt.includes("Quais são os dois prazos"),
        });
      }
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(raw);
    } catch (e) {
      res.writeHead(502).end();
      console.error(e.message);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  try {
    for (const phase of ["write", "read"]) {
      const child = spawn(
        electron,
        [
          fileURLToPath(import.meta.url),
          phase,
          root,
          origin,
          "--user-data-dir=" + join(root, "profile"),
        ],
        {
          stdio: "inherit",
          env: {
            ...process.env,
            OPENBOT_CODEX_PATH: join(root, "no-codex"),
            OPENBOT_CLAUDE_PATH: join(root, "no-claude"),
          },
        },
      );
      const code = await new Promise((resolve) => child.once("exit", resolve));
      assert.equal(code, 0, "Desktop phase " + phase);
    }
    const results = JSON.parse(await readFile(join(root, "read.json"), "utf8"));
    const next = calls.filter((c) => c.followup);

    console.log(
      JSON.stringify(
        {
          model,
          results,
          calls,
          smallerCoordinator: next.length === 2 && next[1].input < next[0].input,
        },
        null,
        2,
      ),
    );
    for (const result of results) verifySources(result, origin);
    assert.equal(next.length, 2);
    assert.ok(next[0].marker && !next[1].marker, "child-only page text");
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}
