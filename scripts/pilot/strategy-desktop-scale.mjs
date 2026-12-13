// macOS. Node launches a real Electron production build in an isolated, synthetic profile.
// node scripts/pilot/strategy-desktop-scale.mjs OUTPUT.json [--smoke]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { rssTree } from "./desktop-rss.mjs";
import { memoryPages, mutation, watchSql } from "./strategy-desktop-io.mjs";

const bot = "escala-piloto",
  label = "Arquivo do ensaio";
const initial = "Projeto Arara: o teto aprovado é de R$ 6500.";
const edit = "Projeto Arara: corrigi o teto para R$ 7300.";
const question = "Projeto Arara: qual teto de gastos vigora agora?";
const model = "ollama-strategy-fixture";
const script = fileURLToPath(import.meta.url);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function inRenderer(action, param) {
  const api = window.openbot.agent;
  const wait = async (fn, what) => {
    for (let i = 0; i < 600; i++) {
      const x = await fn();
      if (x) return x;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw Error("Timeout: " + what);
  };
  if (action === "source") {
    const anchor = await wait(
      () => document.querySelector('a[href="#message-fonte-teto"]'),
      "link to the original source",
    );
    anchor.click();
    const node = await wait(
      () => document.activeElement?.id === "message-fonte-teto" && document.activeElement,
      "opened source",
    );
    if (!node.textContent.includes("Projeto Arara")) throw Error("Unexpected source content");
    return "fonte-teto";
  }
  if (action === "open") {
    const row = await wait(
      () =>
        [...document.querySelectorAll(".bot-row")].find((r) => r.textContent.includes(param.label)),
      "opening chat",
    );
    row.click();
    await wait(async () => {
      const state = await api.readMemoryStrategy(param.bot);
      if (state.selected !== param.strategy)
        throw Error("Unexpected stored strategy " + JSON.stringify(state));
      return state.effective === param.strategy;
    }, "effective model and strategy");
    return;
  }
  const visibleAssistant =
    ".message-entry-bot[id] .bot-bubble:not(.bot-bubble-streaming) .message-copy";
  const visibleBefore = param.snapshotProbe
    ? null
    : document.querySelectorAll(visibleAssistant).length;
  const errors = [];
  const unsubscribe = api.onEvent((e) => {
    if (e.type === "error") errors.push(e.message);
  });
  const sent = await api.sendMessage({ botId: param.bot, text: param.text });
  if (!sent.deliveries?.length) throw Error("Missing delivery");
  if (!param.snapshotProbe) {
    try {
      return await wait(() => {
        if (errors.length) throw Error(errors.join(" / "));
        const replies = document.querySelectorAll(visibleAssistant);
        const latest = replies[replies.length - 1];
        return replies.length > visibleBefore && latest?.textContent?.trim();
      }, "published reply");
    } finally {
      unsubscribe();
    }
  }
  const delivery = await wait(async () => {
    const d = (await api.listQueue(param.bot)).deliveries.find(
      (d) => d.id === sent.deliveries[0].id,
    );
    if (d?.status === "failed") throw Error((d.error ?? "failed") + " " + errors.join(" / "));
    return d?.status === "completed" && d;
  }, "delivery");
  // One read after delivery. Wait for visible DOM instead of repeatedly reading all archived rows.
  const snapshot = await api.readConversation(param.bot);
  const answer = snapshot.messages.find(
    (m) => m.turnId === delivery.turnId && m.author === "assistant",
  );
  if (!answer) throw Error("Missing published answer");
  await wait(
    () =>
      document
        .getElementById("message-" + answer.id)
        ?.textContent.includes(answer.text.slice(0, 12)),
    "visible text",
  );
  unsubscribe();
  return answer.text;
}

async function electronWorker() {
  const { app } = await import("electron");
  const cfg = JSON.parse(await readFile(process.argv[2], "utf8"));
  const sql = watchSql();
  const diskIO = () =>
    JSON.parse(execFileSync(cfg.meter, [String(process.pid)], { encoding: "utf8" }));
  const difference = (a, b) => ({
    bytesRead: b.bytesRead - a.bytesRead,
    bytesWritten: b.bytesWritten - a.bytesWritten,
  });
  const deadline = setTimeout(() => app.exit(2), 300000);
  app.once("browser-window-created", (_, win) =>
    win.webContents.once("did-finish-load", async () => {
      try {
        const call = (action, args) =>
          win.webContents.executeJavaScript(
            "(" +
              inRenderer.toString() +
              ")(" +
              JSON.stringify(action) +
              "," +
              JSON.stringify({
                bot,
                label,
                strategy: cfg.strategy,
                snapshotProbe: cfg.snapshotProbe,
                ...args,
              }) +
              ")",
          );
        const send = async (text) => {
          try {
            return { text: await call("send", { text }), error: null };
          } catch (error) {
            if (
              !String(error.message).includes(
                "O wake do Siesta excede o espaço disponível nesta janela.",
              )
            )
              throw error;
            return { text: null, error: String(error.message) };
          }
        };
        await call("open", {});
        const warmup = cfg.warm ? await send(question) : null;
        const before = await memoryPages(cfg.profile);
        const beforeEdit = diskIO();
        const cpuEditStart = process.cpuUsage();
        sql.start("edit");
        const started = Date.now();
        const correction = cfg.edited ? await send(edit) : null;
        const ack = correction?.text ?? null;
        const acknowledged = Date.now();
        const cpuEdit = process.cpuUsage(cpuEditStart);
        sql.stop();
        const afterEdit = diskIO();
        const after = await memoryPages(cfg.profile);
        let sourceOpenMs = null,
          sourceId = null,
          cpuSource = null,
          sourceDisk = null;
        if (cfg.supplementary && ack !== null) {
          const beforeSourceDisk = diskIO();
          sql.start("source");
          const startSource = performance.now(),
            beforeSource = process.cpuUsage();
          sourceId = await call("source", {});
          sourceOpenMs = performance.now() - startSource;
          cpuSource = process.cpuUsage(beforeSource);
          sql.stop();
          sourceDisk = difference(beforeSourceDisk, diskIO());
        }
        const beforeLookup = diskIO();
        const beforeLookupCpu = process.cpuUsage();
        sql.start("lookup");
        const requested = Date.now();
        const query = await send(question);
        const publicAnswer = query.text;
        const visible = Date.now();
        const cpuLookup = process.cpuUsage(beforeLookupCpu);
        sql.stop();
        await writeFile(
          cfg.result,
          JSON.stringify({
            started,
            acknowledged,
            requested,
            visible,
            ack,
            publicAnswer,
            warmupError: warmup?.error ?? null,
            editError: correction?.error ?? null,
            resumeError: query.error,
            sourceUnavailable: cfg.supplementary && !ack,
            sourceId,
            sourceOpenMs,
            cpu: { edit: cpuEdit, source: cpuSource, lookup: cpuLookup },
            sql: sql.counts,
            diskIO: {
              edit: difference(beforeEdit, afterEdit),
              lookup: difference(beforeLookup, diskIO()),
              source: sourceDisk,
            },
            scanPlans: sql.plans(),
            mutation: mutation(before, after),
          }),
        );
        clearTimeout(deadline);
        app.quit();
      } catch (e) {
        console.error(e.stack);
        app.exit(1);
      }
    }),
  );
  await import(pathToFileURL(cfg.main).href);
}

function observation(i) {
  const prefix =
    "Observação: arquivo " + String(i).padStart(4, "0") + ": caixa identificada na estante norte. ";
  return prefix + "x".repeat(128 - Buffer.byteLength(prefix));
}
async function seed(dir, n, strategy, library, endpoint) {
  const store = new library.BotStore(dir, dir, "Workspace");
  await store.initialize();
  await store.getOrCreate(bot, label, "Validação");
  await store.updateBot({ botId: bot, model: "ollama/" + model });
  if (strategy !== "native") await store.taskMemory.setStrategy(bot, strategy, null);
  const target = { provider: "ollama", destination: endpoint, window: 16384, tools: true };
  const seedStarted = performance.now();
  const seedCpu = process.cpuUsage();
  const costs = {
    notes: 0,
    napProposals: 0,
    napCommits: 0,
    napMs: 0,
    napCpuUs: 0,
    napInputBytes: 0,
    napResultBytes: 0,
  };
  const sources = new Map();
  const capture = async (id, text) => {
    sources.set(id, text);
    const mem = store.taskMemory;
    mem.bindTurn(bot, id, target);
    await mem.capture(
      bot,
      { id, author: "user", text, status: "completed", createdAt: "2026-12-13T10:00:00Z" },
      null,
      undefined,
      target,
    );
    if (strategy !== "siesta") return;
    // Build a fully populated pre-existing book locally, outside the measured model transport.
    // Preparing several levels can exceed a tool response budget even when the next wake fits.
    const engine = mem.strategies.engine("siesta");
    const turn = {
      conversationId: bot,
      messageId: id,
      query: text,
      budget: 16384,
      revision: mem.readStrategy(bot, target).revision,
      target,
      source: (source) => sources.get(source) ?? null,
      sourceAuthor: (source) => (sources.has(source) ? "user" : null),
      isCurrent: () => true,
    };
    const write = async (command, args) => {
      const started = performance.now();
      const cpu = process.cpuUsage();
      const result = await engine.execute(turn, command, args);
      if (command === "note") costs.notes++;
      else {
        if ("text" in args) costs.napCommits++;
        else costs.napProposals++;
        costs.napMs += performance.now() - started;
        const used = process.cpuUsage(cpu);
        costs.napCpuUs += used.user + used.system;
        costs.napInputBytes += Buffer.byteLength(JSON.stringify(args));
        costs.napResultBytes += Buffer.byteLength(result);
      }
      return result;
    };
    const saved = JSON.parse(
      await write("note", { sourceId: id, excerpt: text, text, tag: "observed" }),
    );
    let pending = saved.nextNap;
    // Build the closed fixture with the real upstream nap checks; each synthetic warehouse
    // row has observed provenance and no verbatim pin. The measured operation starts later.
    while (pending?.token) {
      const snap = JSON.parse(
        await write("nap", {
          block: pending.block,
          token: pending.token,
          text: "Conferência do depósito Arara: caixas na estante norte; o resumo preserva as fontes da vistoria.",
        }),
      );
      pending = snap.nextNap ?? JSON.parse(await write("nap", {}));
    }
  };
  await capture("fonte-teto", initial);
  for (let i = 0; i < n; i++) await capture("arquivo-" + i, observation(i));
  store.taskMemory.close();
  const used = process.cpuUsage(seedCpu);
  const populated = {
    ...costs,
    totalMs: performance.now() - seedStarted,
    totalCpuUs: used.user + used.system,
  };
  await writeFile(
    join(dir, "openbot-setup-v2.json"),
    JSON.stringify({
      version: 2,
      preferredProvider: "ollama",
      completedAt: "2026-12-12T08:00:00Z",
    }),
  );
  await writeFile(
    join(dir, "provider-settings.json"),
    JSON.stringify([
      { provider: "ollama", endpoint, model, allowFileTool: false, contextWindow: 16384 },
    ]),
  );
  return populated;
}
async function launch(binary, cfg, path) {
  await writeFile(path, JSON.stringify(cfg));
  const child = spawn(binary, [script, path, "--user-data-dir=" + cfg.profile], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      OPENBOT_CODEX_PATH: join(cfg.profile, "missing-codex"),
      OPENBOT_CLAUDE_PATH: join(cfg.profile, "missing-claude"),
    },
  });
  let errors = "";
  child.stderr.on("data", (c) => {
    errors = (errors + c).slice(-2400);
  });
  const done = new Promise((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });
  const rss = [];
  while (child.exitCode === null && child.signalCode === null) {
    const sample = await rssTree(child.pid);
    rss.push([sample.time, sample.kib]);
    await Promise.race([done, delay(70)]);
  }
  assert.equal(await done, 0, errors);
  const obs = JSON.parse(await readFile(cfg.result, "utf8"));
  const peak = Math.max(...rss.filter(([time]) => time <= obs.visible).map(([, kib]) => kib));
  return {
    ...obs,
    rssPeakKiB: peak,
    rssSamples: rss.length,
    editMs: obs.acknowledged - obs.started,
    lookupMs: obs.visible - obs.requested,
  };
}
async function benchmark() {
  const target = resolve(process.argv[2]);
  const smoke = process.argv.includes("--smoke");
  const supplementary = process.argv.includes("--additional-sizes");
  const snapshotProbe = process.argv.includes("--read-snapshot");
  const temp = await mkdtemp(join(tmpdir(), "openbot-strategy-scale-"));
  const wire = [];
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: model }] }));
    if (req.url === "/api/ps")
      return res.end(JSON.stringify({ models: [{ name: model, model, context_length: 16384 }] }));
    if (req.url === "/api/show")
      return res.end(JSON.stringify({ capabilities: ["completion", "tools"] }));
    if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const content = Buffer.concat(chunks);
    const body = JSON.parse(content);
    const messages = JSON.stringify(body.messages);
    const format = body.response_format?.json_schema?.schema ?? body.response_format?.schema;
    const formatted = format?.properties?.sources?.items?.enum;
    const user = body.messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
    const prompt = typeof user === "string" ? user : JSON.stringify(user);
    const match = prompt.match(/ID da mensagem atual:\s*(\S+)/);
    if (
      body.tools?.some((t) => t.function?.name === "memory_operate") &&
      body.messages.at(-1)?.role !== "tool" &&
      match &&
      prompt.trimEnd().endsWith("Current message:\n" + edit)
    ) {
      const args = {
        command: "note",
        args: { sourceId: match[1], excerpt: edit, text: edit, tag: "decided" },
      };
      wire.push({
        time: Date.now(),
        bytes: content.length,
        messageBytes: Buffer.byteLength(messages),
        sha256: createHash("sha256").update(content).digest("hex"),
        operation: "record-corrected-value",
      });
      return res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "fixture-correction",
                    type: "function",
                    function: { name: "memory_operate", arguments: JSON.stringify(args) },
                  },
                ],
              },
            },
          ],
        }),
      );
    }
    // The same fact can be a literal decision or an OpenBot-normalized fact such as
    // "Teto vigente (Arara): R$ 7300". Extract only currency close to an actual ceiling.
    const limits = body.messages
      .filter((message) => message.role !== "tool")
      .flatMap((message) => {
        const text =
          typeof message.content === "string" ? message.content : JSON.stringify(message.content);
        return [...text.matchAll(/(?:teto|limite)[^\n{}\d]{0,80}?R\$\s*(\d[\d.,]*)/giu)].map(
          (match) => match[1].replace(/[.,]+$/, ""),
        );
      });
    const factual = limits.length
      ? "O teto que consta no pedido é R$ " + limits.at(-1) + "."
      : "Falta a fonte do teto nesta retomada. Indique a mensagem da decisão.";
    const reply = formatted
      ? JSON.stringify({ explanation: "", sources: formatted, unresolved: [] })
      : body.messages.at(-1)?.content?.includes(question)
        ? factual
        : supplementary
          ? "Registrado. Fonte original: fonte-teto."
          : "Registrado.";
    wire.push({
      time: Date.now(),
      bytes: content.length,
      messageBytes: Buffer.byteLength(messages),
      sha256: createHash("sha256").update(content).digest("hex"),
      formatted: !!formatted,
      capValuesInMessage: limits,
    });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: reply } }] }));
  });
  try {
    const { default: binary } = await import("electron");
    const meter = join(temp, "proc-io");
    execFileSync("clang", ["scripts/pilot/strategy-darwin-io.c", "-O2", "-o", meter]);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const endpoint = "http://127.0.0.1:" + server.address().port + "/v1";
    await symlink(resolve("node_modules"), join(temp, "node_modules"));
    const dest = join(temp, "build");
    execFileSync(
      resolve("node_modules/.bin/electron-vite"),
      ["build", "--mode", "pilot", "--outDir", dest],
      {
        stdio: "ignore",
      },
    );
    const main = join(dest, "main/index.js");
    const seedPath = join(temp, "seed.cjs");
    await build({
      stdin: {
        contents: 'export {BotStore} from "./src/backend/bot-store.ts";',
        resolveDir: process.cwd(),
      },
      outfile: seedPath,
      bundle: true,
      platform: "node",
      format: "cjs",
      packages: "external",
    });
    const lib = (await import(pathToFileURL(seedPath).href)).default;
    const data = {
      runtimeMainSha256: createHash("sha256")
        .update(await readFile(main))
        .digest("hex"),
      revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      smoke,
      supplementary,
      visibleResponseMethod: snapshotProbe
        ? "legacy queue and conversation snapshot"
        : "visible final DOM; no queue or conversation read by observer",
      seedCosts: [],
      measurements: [],
    };
    const strategies = (process.env.OPENBOT_SCALE_ARMS || "native,openbot,siesta").split(",");
    const requested = process.env.OPENBOT_SCALE_SIZES?.split(",").map(Number);
    const sizes = requested || (smoke ? [20] : supplementary ? [0, 10, 100, 500, 1000] : [20, 500]);
    for (const n of sizes) {
      for (const strategy of strategies) {
        const dir = join(temp, "seed-" + n + "-" + strategy);
        await mkdir(dir);
        const costs = await seed(dir, n, strategy, lib, endpoint);
        data.seedCosts.push({ strategy, n, ...costs });
        for (let rep = 0; rep < (smoke ? 1 : 3); rep++)
          for (const warm of smoke || supplementary
            ? [false]
            : rep % 2
              ? [true, false]
              : [false, true])
            for (const edited of supplementary ? [true] : rep % 2 ? [true, false] : [false, true]) {
              const profile = join(temp, "active");
              await cp(dir, profile, { recursive: true });
              const start = wire.length;
              const obs = await launch(
                binary,
                {
                  main,
                  meter,
                  profile,
                  strategy,
                  warm,
                  edited,
                  supplementary,
                  snapshotProbe,
                  result: join(temp, "obs.json"),
                },
                join(temp, "cfg.json"),
              );
              const requests = wire.slice(start).filter((r) => r.time >= obs.started);
              const result = {
                n,
                corpusBytes: n * 128 + Buffer.byteLength(initial),
                strategy,
                rep: rep + 1,
                warm,
                edited,
                ...obs,
                requests,
              };
              data.measurements.push(result);
              await writeFile(target, JSON.stringify(data, null, 2) + "\n");
              console.log(strategy, n, rep + 1, warm, edited, obs.editMs, obs.lookupMs);
              await rm(profile, { recursive: true, force: true });
            }
      }
    }
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(temp, { recursive: true, force: true });
  }
}
if (process.versions.electron) await electronWorker();
else await benchmark();
