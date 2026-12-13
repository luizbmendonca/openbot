// macOS: node scripts/pilot/desktop-memory-growth.mjs REFERENCE_CHECKOUT CANDIDATE_CHECKOUT OUTPUT.json
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";

const exec = promisify(execFile);
const script = fileURLToPath(import.meta.url);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (s) => createHash("sha256").update(s).digest("hex");
const question = 'Traduza para inglês: "A janela está aberta."';
const response = "The window is open.";
const bot = "ram-piloto";

async function renderer(id, count, question, response) {
  const wait = async (fn, description) => {
    for (let i = 0; i < 500; i++) {
      const found = await fn();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error("Timed out waiting for " + description);
  };
  const api = window.openbot.agent;
  const row = await wait(
    () =>
      Array.from(document.querySelectorAll(".bot-row")).find((r) =>
        r.textContent.includes("Memória do piloto"),
      ),
    "conversation row",
  );
  const sidebar = Date.now();
  row.click();
  const snapshot = await api.readConversation(id);
  const records = snapshot.messages.filter((m) => m.id.startsWith("arquivo-"));
  if (records.length !== count)
    throw Error("Expected " + count + " archived messages, got " + records.length);
  const selected = Date.now();
  const sent = await api.sendMessage({ botId: id, text: question });
  const completed = await wait(async () => {
    const d = (await api.listQueue(id)).deliveries.find((d) => d.id === sent.deliveries[0].id);
    if (d?.status === "failed") throw Error(d.error ?? "Delivery failed");
    return d?.status === "completed" && d;
  }, "terminal delivery");
  const answer = await wait(
    async () =>
      (await api.readConversation(id)).messages.find(
        (m) => m.turnId === completed.turnId && m.author === "assistant",
      ),
    "assistant reply",
  );
  if (answer.text !== response) throw Error("Unexpected reply");
  await wait(
    () => document.getElementById("message-" + answer.id)?.textContent.includes(response),
    "visible reply",
  );
  return { sidebar, selected, visible: Date.now(), records: records.length };
}

async function electronMain() {
  const { app } = await import("electron");
  const [main, stats, count] = process.argv.slice(2, 5);
  const deadline = setTimeout(() => app.exit(2), 60_000);
  app.once("browser-window-created", (_, win) =>
    win.webContents.once("did-finish-load", async () => {
      try {
        const loaded = Date.now();
        const points = await win.webContents.executeJavaScript(
          `(${renderer.toString()})(${[bot, Number(count), question, response].map((v) => JSON.stringify(v)).join(",")})`,
        );
        await writeFile(stats, JSON.stringify({ loaded, ...points }));
        await delay(350);
        clearTimeout(deadline);
        app.quit();
      } catch (e) {
        console.error(e.message);
        app.exit(1);
      }
    }),
  );
  await import(pathToFileURL(main).href);
}

async function rssTree(root) {
  const { stdout } = await exec("ps", ["-axo", "pid=,ppid=,rss=,comm="], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const rows = stdout.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return m
      ? [{ pid: Number(m[1]), parent: Number(m[2]), kib: Number(m[3]), command: basename(m[4]) }]
      : [];
  });
  const tree = [],
    ids = new Set([root]);
  for (let i = ids.size; ; i = ids.size) {
    for (const r of rows) if (ids.has(r.parent)) ids.add(r.pid);
    if (i === ids.size) break;
  }
  for (const r of rows) if (ids.has(r.pid)) tree.push(r);
  return {
    time: Date.now(),
    kib: tree.reduce((v, r) => v + r.kib, 0),
    processes: tree.map((r) => ({ nome: r.command, rssKiB: r.kib })),
  };
}
async function launch(binary, main, dir, count, outputPath) {
  const start = Date.now();
  const child = spawn(binary, [script, main, outputPath, String(count), "--user-data-dir=" + dir], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      OPENBOT_CODEX_PATH: join(dir, "no-codex"),
      OPENBOT_CLAUDE_PATH: join(dir, "no-claude"),
    },
  });
  let error = "";
  child.stderr.on("data", (chunk) => {
    error = (error + chunk.toString()).slice(-2000);
  });
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code));
  });
  const samples = [];
  while (child.exitCode === null && child.signalCode === null) {
    const at = Date.now();
    samples.push(await rssTree(child.pid));
    await Promise.race([delay(Math.max(0, 125 - (Date.now() - at))), closed]);
  }
  assert.equal(await closed, 0, error);
  const stats = JSON.parse(await readFile(outputPath, "utf8"));
  const observed = samples.filter((s) => s.kib > 0 && s.time <= stats.visible + 350);
  assert.ok(observed.length > 1);
  const peak = observed.reduce((a, b) => (a.kib >= b.kib ? a : b));
  const intervals = observed.slice(1).map((x, i) => x.time - observed[i].time);
  return {
    mensagensDoCorpusNaConversa: stats.records,
    carregouPaginaMs: stats.loaded - start,
    conversaVisivelNaBarraMs: stats.sidebar - start,
    historicoRecuperadoMs: stats.selected - start,
    respostaVisivelMs: stats.visible - start,
    amostras: observed.length,
    intervaloEfetivoMinMaxMs: [Math.min(...intervals), Math.max(...intervals)],
    picoRssKiB: peak.kib,
    picoDesdeInicioMs: peak.time - start,
    processosNoPico: peak.processes,
  };
}
async function manifest(path) {
  const files = {};
  for (const e of await readdir(path, { withFileTypes: true, recursive: true }))
    if (e.isFile()) {
      const fn = join(e.parentPath, e.name);
      files[relative(path, fn)] = hash(await readFile(fn));
    }
  return hash(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))));
}
async function benchmark() {
  assert.equal(process.platform, "darwin");
  const [base, candidate, out] = process.argv.slice(2).map((p) => resolve(p));
  const temp = await mkdtemp(join(tmpdir(), "openbot-desktop-ram-"));
  const model = "ollama-ram-fixture";
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: model }] }));
    if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities: ["completion"] }));
    if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const sent = JSON.parse(Buffer.concat(chunks).toString()).messages;
    if (!sent.some((m) => m.content.includes(question))) return res.writeHead(400).end();
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: response } }] }));
  });
  try {
    const { default: binary } = await import("electron");
    await symlink(join(candidate, "node_modules"), join(temp, "node_modules"));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const revs = [];
    for (const [i, dir] of [base, candidate].entries()) {
      const dest = join(temp, "build-" + i);
      await exec(
        join(candidate, "node_modules", ".bin", "electron-vite"),
        ["build", "--outDir", dest],
        { cwd: dir, maxBuffer: 10_000_000 },
      );
      const main = join(dest, "main", "index.js");
      revs.push({
        commit: execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        main,
        sha: hash(await readFile(main)),
      });
    }
    const seedModule = join(temp, "legacy.cjs");
    await build({
      stdin: { contents: 'export {BotStore} from "./src/backend/bot-store.ts";', resolveDir: base },
      outfile: seedModule,
      platform: "node",
      format: "cjs",
      bundle: true,
      packages: "external",
    });
    const { BotStore } = (await import(pathToFileURL(seedModule).href)).default;
    const machine = execFileSync("sysctl", ["-n", "machdep.cpu.brand_string"], {
      encoding: "utf8",
    }).trim();
    const data = {
      dataLocal: "2026-12-12",
      ambiente: {
        sistema:
          "macOS " + execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(),
        cpu: machine,
        arquitetura: process.arch,
        electron: JSON.parse(
          await readFile(join(candidate, "node_modules/electron/package.json"), "utf8"),
        ).version,
      },
      protocolo: {
        roteiro: "scripts/pilot/desktop-memory-growth.mjs",
        aplicacao:
          "Build electron-vite de produção lançado pelo binário Electron de desenvolvimento, com janela e renderer reais. O pequeno roteiro de observação no processo principal entra na soma das duas revisões. Um provedor Ollama simulado atende no loopback. Nenhum modelo foi carregado.",
        estadoInicial:
          "Por tamanho, perfil legado fechado copiado byte a byte para cada revisão e conferido por SHA-256. Fontes sintéticas de arquivos; memória ligada. A segunda abertura reutiliza a cópia da primeira, com sua primeira tradução já entregue.",
        acao: "Do início do processo à seleção da mesma conversa na barra lateral e leitura de todas as mensagens arquivadas pelo IPC. O roteiro envia a tradução pelo IPC do renderer e confirma o texto na conversa visível. A medição continua por 350 ms após a apresentação.",
        rss: "Amostras nominais a cada 125 ms usando ps -axo pid=,ppid=,rss=,comm=. Somamos em KiB o processo principal e os descendentes presentes na mesma amostra. Não inclui o servidor de fixture nem o coletor. RSS inclui páginas compartilhadas em cada processo; pode contar a mesma página mais de uma vez e perder máximos entre amostras. Não equivale a memória física exclusiva.",
        condicoes:
          "Uma primeira abertura e uma reabertura por tamanho e revisão, sem limpar o cache de disco do sistema. A primeira abertura do candidato inclui migração do perfil. Ordem das revisões alternada a cada tamanho. São observações pontuais de máquina compartilhada.",
      },
      revisoes: revs.map((r, i) => ({
        papel: i ? "candidato" : "referência",
        commit: r.commit,
        sha256Main: r.sha,
      })),
      medicoes: [],
    };
    for (const [k, count] of [0, 100, 500].entries()) {
      const original = join(temp, "original-" + count);
      const store = new BotStore(original, original, "Workspace");
      await store.initialize();
      await store.getOrCreate(bot, "Memória do piloto", "Validação");
      await store.updateBot({ botId: bot, model: "ollama/" + model });
      for (let j = 1; j <= count; j++) {
        const n = String(j).padStart(3, "0");
        await store.taskMemory.capture(
          bot,
          {
            id: "arquivo-" + n,
            text: "Observação: a caixa de arquivo " + n + " está na estante norte.",
            author: "user",
            status: "completed",
            createdAt: "2026-12-11T09:00:00Z",
          },
          null,
        );
      }
      await writeFile(
        join(original, "openbot-setup-v2.json"),
        JSON.stringify({
          version: 2,
          preferredProvider: "ollama",
          completedAt: "2026-12-11T08:00:00Z",
        }),
      );
      await writeFile(
        join(original, "provider-settings.json"),
        JSON.stringify([
          {
            provider: "ollama",
            endpoint: "http://127.0.0.1:" + server.address().port + "/v1",
            model,
            allowFileTool: false,
            contextWindow: 16384,
          },
        ]),
      );
      const fingerprint = await manifest(original);
      for (const i of k % 2 ? [1, 0] : [0, 1]) {
        const userData = join(temp, "run-" + count + "-" + i);
        await cp(original, userData, { recursive: true });
        assert.equal(await manifest(userData), fingerprint);
        for (const phase of ["primeira abertura", "reabertura"]) {
          const measure = await launch(
            binary,
            revs[i].main,
            userData,
            count,
            join(temp, "result-" + i + ".json"),
          );
          const receipt = {
            registros: count,
            revisao: i ? "candidato" : "referência",
            fase: phase,
            perfilLegadoSha256: fingerprint,
            ...measure,
          };
          data.medicoes.push(receipt);
          await writeFile(out, JSON.stringify(data, null, 2) + "\n");
          console.log(count, i, phase, measure.picoRssKiB, measure.historicoRecuperadoMs);
        }
      }
    }
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(temp, { recursive: true, force: true });
  }
}
if (process.versions.electron) await electronMain();
else await benchmark();
