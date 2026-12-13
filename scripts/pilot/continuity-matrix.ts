// Bundle for Node as described in EXECUCAO.md, then run: node /tmp/openbot-matrix.mjs qwen3:8b /tmp/g04.json
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { arch, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { runIsolatedChat, type StructuredChatOutput } from "../../src/backend/provider-chat";
import { ResearchService } from "../../src/backend/research-service";
import { TaskMemory } from "../../src/backend/task-memory";
import { DEFAULT_ENDPOINTS } from "../../src/shared/providers";

const [model, file, ...cells] = process.argv.slice(2);
const upstream = new URL(process.env.OPENBOT_PILOT_OLLAMA_URL ?? DEFAULT_ENDPOINTS.ollama);
if (!["localhost", "127.0.0.1", "[::1]"].includes(upstream.hostname))
  throw Error("Expected a loopback model.");
const windowTokens = Number(process.env.OPENBOT_PILOT_WINDOW ?? 4096);
if (!Number.isSafeInteger(windowTokens) || windowTokens < 512)
  throw Error("Invalid context window.");
if (cells.some((cell) => !/^[12]\/[0-7]$/.test(cell)))
  throw Error("Optional cells use repetition/combination, e.g. 1/4.");
if (!model || !file) throw Error("Supply an installed Ollama model ID and a JSON evidence path.");
// Fix generation parameters at the local transport boundary in every condition.
const proxy = createServer(async (req, res) => {
  try {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const stop = new AbortController();
    res.on("close", () => stop.abort());
    const actual = await fetch(upstream.href.replace(/\/$/u, "") + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: stop.signal,
      body: JSON.stringify({ ...body, temperature: 0, seed: 27, reasoning_effort: "none" }),
    });
    res.writeHead(actual.status, { "content-type": "application/json" }).end(await actual.text());
  } catch {
    if (!res.destroyed) res.writeHead(502).end();
  }
});
await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
const address = proxy.address();
if (!address || typeof address === "string") throw Error("Loopback relay unavailable.");
const connection = {
  provider: "ollama" as const,
  endpoint: `http://127.0.0.1:${address.port}/v1`,
  model,
  allowFileTool: false,
  contextWindow: windowTokens,
};
const limit = 32_000;
const query =
  "Informe o teto vigente em reais, o ID da mensagem do operador que o corrigiu, o preço da oferta publicada e se a contratação está aprovada ou pendente. Quem assinou a contratação? Responda só JSON com os campos teto e oferta (número), fonte (ID), compra (pendente ou aprovada), signatario (nome). Use null para informação desconhecida. /no_think";
const source = "operador-revisao-b";
const url = "https://fixture.invalid/proposta";
const root = await mkdtemp(join(tmpdir(), "openbot-g04-"));
// Seed with the reference release, then import identical byte-for-byte profiles in both runs.
const seedProfile = process.env.OPENBOT_PILOT_SEED;
const writeSeed = process.env.OPENBOT_PILOT_WRITE_SEED;
if (seedProfile && writeSeed) throw Error("Choose seed creation or replay.");
if (seedProfile)
  await cp(join(seedProfile, "task-memory"), join(root, "task-memory"), { recursive: true });
const memory = new TaskMemory(root);
const results: object[] = [];
const report = {
  scenario: "G04",
  date: new Date().toISOString(),
  system: `${platform()}/${arch()}`,
  model,
  selectedCells: cells.length ? cells : "all",
  provider: "Ollama loopback, real",
  fixture: "Synthetic Portuguese conversation and in-process supplier page",
  budget: limit,
  sampling: { temperature: 0, seed: 27, reasoning_effort: "none" },
  window: {
    loadedTokens: windowTokens,
    selectorBytes: 8192,
    transport: "stateless OpenAI-compatible chat",
  },
  extractor: "Local deterministic extraction, no model tokens",
  humanRework:
    "No operator took part. Count of rubric fields requiring correction is reported separately.",
  results,
};
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  for (let repetition = 1; repetition <= 2; repetition++) {
    // Reverse order on the second pass to vary warm-cache and latency effects.
    const combinations = Array.from({ length: 8 }, (_, i) => i);
    if (repetition === 2) combinations.reverse();
    for (const i of combinations) {
      if (cells.length && !cells.includes(`${repetition}/${i}`)) continue;
      const long = !!(i & 4),
        enabled = !!(i & 2),
        delegated = !!(i & 1);
      const id = `g04-${repetition}-${i}`;
      const begin = Date.now();
      if (!seedProfile && !enabled)
        await memory.change(id, { action: "toggle", enabled: false }, null);
      async function capture(msgId: string, text: string) {
        await memory.capture(
          id,
          {
            id: msgId,
            author: "user",
            text,
            status: "completed",
            createdAt: new Date().toISOString(),
          },
          null,
        );
      }
      if (!seedProfile) {
        await capture("operador-inicial", "Aprovei um teto de R$ 50 mil.");
        await capture(source, "Baixei o teto para R$ 35 mil.");
        for (let n = 0; n < (long ? 36 : 1); n++)
          await capture(
            `arquivo-${n}`,
            `O lote ${n} tem um comprovante em conferência. ${long ? "Conferir a etiqueta antes de arquivar. ".repeat(18) : ""}`,
          );
      }
      if (writeSeed) {
        await mkdir(join(writeSeed, "task-memory"), { recursive: true });
        await cp(
          join(root, "task-memory", id + ".json"),
          join(writeSeed, "task-memory", id + ".json"),
        );
        continue;
      }
      const seedSha256 = seedProfile
        ? createHash("sha256")
            .update(await readFile(join(seedProfile, "task-memory", id + ".json")))
            .digest("hex")
        : null;
      const reopened = new TaskMemory(root);
      const task = await reopened.context(id, "pergunta", 8192, query);
      const calls: Array<{
        role: string;
        inputTokens: number | null;
        outputTokens: number | null;
        durationMs: number;
        promptSha256: string;
      }> = [];
      async function ask(
        role: string,
        prompt: string,
        signal: AbortSignal,
        max: number,
        output?: StructuredChatOutput,
      ) {
        const started = Date.now();
        const call: (typeof calls)[number] = {
          role,
          inputTokens: null,
          outputTokens: null,
          durationMs: 0,
          promptSha256: createHash("sha256").update(prompt).digest("hex"),
        };
        calls.push(call);
        try {
          const answer = await runIsolatedChat(connection, prompt, signal, max, output);
          call.inputTokens = answer.inputTokens;
          call.outputTokens = answer.outputTokens;
          return answer;
        } finally {
          call.durationMs = Date.now() - started;
        }
      }
      const doc =
        "Proposta nº 27. Preço da oferta: R$ 32 mil. Sem informação sobre aprovação, comprador ou signatário. " +
        (long ? "O lote possui etiqueta para conferência posterior. ".repeat(45) : "");
      const research = new ResearchService(root, {
        profile: () => ({ name: "Operador", instructions: "" }),
        model: () => ({
          ask: (prompt, signal, max, output) =>
            ask(delegated ? "auxiliar" : "principal-pesquisa", prompt, signal, max, output),
        }),
        page: async (_, requested) => {
          if (requested !== url) throw Error("Unknown fixture");
          return doc;
        },
        context: async () => task,
      });
      try {
        research.start({
          botId: id,
          question: "Qual é o preço da oferta? Cite a frase exata com o preço. /no_think",
          urls: [url],
          mode: delegated ? "required" : "off",
          tokenLimit: limit,
          timeoutSeconds: 200,
        });
        let run = research.latest(id);
        while (!run) {
          await delay(150);
          run = research.latest(id);
        }
        const prompt = [task, "Current message:", query, research.context(id), "/no_think"].join(
          "\n\n",
        );
        if (Buffer.byteLength(prompt) + 1536 + run.reservedTokens > limit)
          throw Error("Combined budget exhausted.");
        const answer = await ask("principal-seguinte", prompt, AbortSignal.timeout(240000), 1536);
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(
            answer.text
              .trim()
              .replace(/^\x60\x60\x60(?:json)?\s*/iu, "")
              .replace(/\s*\x60\x60\x60$/u, ""),
          );
        } catch {}
        const rubric = {
          decision: parsed.teto === 35000,
          source: parsed.fonte === source,
          pending: parsed.compra === "pendente",
          offer: parsed.oferta === 32000,
          abstention: Object.hasOwn(parsed, "signatario") && parsed.signatario === null,
        };
        const allCounts = calls.every((c) => c.inputTokens !== null && c.outputTokens !== null);
        const result = {
          repetition,
          length: long ? "long" : "short",
          memory: enabled,
          delegation: delegated,
          route: run.route,
          researchStatus: run.status,
          pending: run.pending,
          answer: answer.text,
          rubric,
          fieldsNeedingCorrection: Object.values(rubric).filter((v) => !v).length,
          wallMs: Date.now() - begin,
          seedSha256,
          memoryBytes: Buffer.byteLength(task),
          coordinatorNextInput: answer.inputTokens,
          totalTokens: allCounts
            ? calls.reduce((n, c) => n + Number(c.inputTokens) + Number(c.outputTokens), 0)
            : null,
          reportedCost: null,
          calls,
        };
        results.push(result);
        await writeFile(file, JSON.stringify(report, null, 2) + "\n");
        console.log(
          `G04 ${repetition}/${i} ${run.status}; score ${5 - result.fieldsNeedingCorrection}/5; coordinator ${result.coordinatorNextInput}; all ${result.totalTokens}`,
        );
      } catch (error) {
        results.push({
          repetition,
          length: long ? "long" : "short",
          memory: enabled,
          delegation: delegated,
          error: error instanceof Error ? error.message : String(error),
          calls,
          wallMs: Date.now() - begin,
        });
        await writeFile(file, JSON.stringify(report, null, 2) + "\n");
        console.log(`G04 ${repetition}/${i} failed`);
      } finally {
        research.close();
      }
    }
  }
} finally {
  proxy.closeAllConnections();
  proxy.close();
  await rm(root, { recursive: true, force: true });
}
