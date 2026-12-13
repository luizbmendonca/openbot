// Run with Node 22 from the repository root. All chats, files and messages are synthetic.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { design, makeCorpus } from "./native-series-corpus.mjs";

const [arm, series, which, target, replayLog] = process.argv.slice(2);
const variant = Number(which);
if (!["A", "B"].includes(arm) || !target)
  throw Error(
    "Usage: node scripts/pilot/native-memory-series.mjs A|B forced|natural 1|2|3 NEW_AUDIT.jsonl [B_AUDIT_TO_REPLAY.jsonl]",
  );
const corpus = makeCorpus(series, variant);
const rawPath = resolve(target);
await mkdir(dirname(rawPath), { recursive: true });
await writeFile(rawPath, "", { flag: "wx", mode: 0o600 });
const scratch = await mkdtemp(join(tmpdir(), "openbot-native-series-"));
const cwd = join(scratch, "workspace"),
  home = join(scratch, "codex");
const bundle = join(scratch, "runtime.mjs");
const digest = (s) => createHash("sha256").update(s).digest("hex");
const write = (info) => appendFile(rawPath, JSON.stringify(info) + "\n");
let client, memory, thread, lib, runtimeFiles;
let interrupted = false;
function interrupt() {
  interrupted = true;
  active?.finish({ id: null, status: "interrupted", error: "pilot stopped" });
  client?.stop().catch(() => {});
}
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
const stamp = () => new Date().toISOString();
const millis = (started) => Math.round(performance.now() - started);
const config = {
  model_context_window: design.contextWindow,
  model_auto_compact_token_limit: design.autoCompactAt,
  web_search: "disabled",
};
const common = {
  model: design.model,
  modelProvider: "openai",
  sandbox: "read-only",
  approvalPolicy: "never",
  baseInstructions: design.instructions,
  config,
  cwd,
};
const sessionIds = new Set(),
  usageByThread = new Map();
let active = null;
function onNotification({ method, params }) {
  if (!active || params.threadId !== active.thread) return;
  const { item, turn, tokenUsage } = params;
  if (method === "item/completed" && item.type === "agentMessage") active.answers.push(item.text);
  if (method === "item/started" && item.type === "contextCompaction")
    active.starts.set(item.id, performance.now());
  if (method === "item/completed" && item.type === "contextCompaction") {
    const start = active.starts.get(item.id);
    active.compactions.push({ item: item.id, ms: start === undefined ? null : millis(start) });
  }
  if (
    method === "item/completed" &&
    !["agentMessage", "reasoning", "userMessage", "contextCompaction", "plan"].includes(item.type)
  )
    active.otherItems.push(item.type);
  if (method === "thread/tokenUsage/updated" && tokenUsage) {
    const prior = usageByThread.get(params.threadId);
    const diff = {};
    for (const key of [
      "inputTokens",
      "cachedInputTokens",
      "cacheWriteInputTokens",
      "outputTokens",
    ]) {
      const total = tokenUsage.total?.[key];
      diff[key] =
        Number.isFinite(total) && Number.isFinite(prior?.[key]) && total >= prior[key]
          ? total - prior[key]
          : (tokenUsage.last?.[key] ?? null);
    }
    active.usage.push({
      cumulative: {
        input: tokenUsage.total?.inputTokens,
        cached: tokenUsage.total?.cachedInputTokens,
        output: tokenUsage.total?.outputTokens,
      },
      last: {
        input: tokenUsage.last?.inputTokens,
        cached: tokenUsage.last?.cachedInputTokens,
        output: tokenUsage.last?.outputTokens,
      },
      delta: diff,
      window: tokenUsage.modelContextWindow,
    });
    usageByThread.set(params.threadId, tokenUsage.total);
  }
  if (method === "turn/completed")
    active.finish({ id: turn.id, status: turn.status, error: turn.error?.codexErrorInfo ?? null });
}
async function native(method, nativeThread, params) {
  const started = performance.now();
  let finish;
  const completion = new Promise((resolve) => {
    finish = resolve;
  });
  const observation = {
    thread: nativeThread,
    answers: [],
    starts: new Map(),
    compactions: [],
    otherItems: [],
    usage: [],
    finish,
  };
  active = observation;
  let timer;
  try {
    await client.request(method, params);
    const result = await Promise.race([
      completion,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("Timed out waiting for " + method)), 180000);
      }),
    ]);
    if (result.status !== "completed")
      throw Error(method + " failed: " + JSON.stringify(result.error) + " (" + result.status + ")");
    return {
      turnId: result.id,
      status: result.status,
      modelReply: observation.answers.join("\n"),
      usage: observation.usage,
      nativeCompactions: observation.compactions,
      otherItems: observation.otherItems,
      latencyMs: millis(started),
    };
  } finally {
    active = null;
    clearTimeout(timer);
  }
}
function parseAnswer(answer) {
  const clean = answer
    .trim()
    .replace(/^\x60\x60\x60(?:json)?\s*/i, "")
    .replace(/\s*\x60\x60\x60$/, "");
  try {
    const o = JSON.parse(clean);
    return o && typeof o === "object" && !Array.isArray(o) ? o : null;
  } catch {
    return null;
  }
}
function isMatch(actual, expected) {
  return typeof expected === "string" && typeof actual === "string"
    ? actual.trim().normalize("NFC").toLowerCase() === expected.normalize("NFC").toLowerCase()
    : actual === expected;
}
async function capture(id, author, text) {
  if (!memory) return 0;
  const start = performance.now();
  await memory.capture(
    "operator",
    { id, author, text, status: "completed", createdAt: new Date().toISOString() },
    thread,
  );
  return millis(start);
}
// Only the memory policy uses the operator's fictional calendar. Transport and elapsed time use the real clock.
async function memoryClock(n, action) {
  if (!memory) return action();
  const cycle = Math.ceil(n / corpus.interval);
  const day = cycle <= 3 ? 19 : cycle === 4 ? 22 : 24;
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2030, 3, day, 12) + n * 1000 });
  try {
    return await action();
  } finally {
    mock.timers.reset();
  }
}
const sourceById = new Map(corpus.turns.map((t) => [t.id, t]));
async function prepareMemory(entry, probe) {
  const { id, text } = entry;
  let markerPolicy;
  const selected = await memoryClock(entry.n, async () => {
    if (!memory) return { text: "", selectedSourceIds: [] };
    if (!probe) await capture(id, "user", text);
    if (entry.subject === "marker") {
      const retainUntil = "2030-04-20T23:59:59.999Z";
      const marker = (await memory.inspect("operator")).entries.find(
        (e) => e.sourceId === id && e.subject.startsWith("reference-marcador"),
      );
      if (marker)
        await memory.change(
          "operator",
          { action: "retention", entryId: marker.id, retainUntil },
          thread,
        );
      markerPolicy = { applied: Boolean(marker), retainUntil };
    }
    return memory.turnContext("operator", id, design.selectorBytes, text, false, true);
  });
  return { selected, markerPolicy };
}
function renderInput(context, text) {
  return [{ type: "text", text: context ? context + "\n\nCurrent message:\n" + text : text }];
}
function score(answer, expected) {
  const actual = parseAnswer(answer);
  return Object.fromEntries(
    Object.entries(expected).map(([key, value]) => [
      key,
      Boolean(actual && Object.hasOwn(actual, key) && isMatch(actual[key], value)),
    ]),
  );
}
function schemaFor(selected) {
  return selected.sources
    ? lib.memoryAnswerFormat(selected.sources, selected.allowExplanation).schema
    : undefined;
}
function publicAnswer(modelReply, selected) {
  if (!selected.sources) return modelReply;
  return lib.renderMemoryAnswer(modelReply, selected.sources, {
    allowExplanation: selected.allowExplanation,
    verifiedUrls: [],
    canonicalLookup: selected.canonicalLookup,
    canonicalGaps: selected.canonicalGaps,
    factualPurchase: selected.factualPurchase,
  });
}
async function runTurn(nativeThread, entry, probe) {
  const { id, text } = entry;
  const pre = performance.now();
  const beforeSelection = process.cpuUsage();
  const { selected, markerPolicy } = await prepareMemory(entry, probe);
  const outputSchema = schemaFor(selected);
  const overhead = millis(pre);
  const selectionCpu = process.cpuUsage(beforeSelection);
  const params = {
    threadId: nativeThread,
    input: renderInput(selected.text, text),
    effort: "low",
    ...(outputSchema ? { outputSchema } : {}),
  };
  const record = {
    arm,
    series,
    variant,
    n: entry.n,
    kind: probe ? "probe" : "turn",
    subject: entry.subject ?? "retention",
    sourceId: id,
    nativeThread,
    mainThread: thread,
    wire: params.input,
    outputSchema,
    wireSha256: digest(JSON.stringify(params.input)),
    operatorSha256: digest(text),
    memory: selected.text,
    bytes: Buffer.byteLength(selected.text),
    sourceIds: selected.selectedSourceIds,
    maintenanceAndSelectionMs: overhead,
    markerPolicy,
  };
  if (arm === "A") assert.deepEqual(params.input, [{ type: "text", text }]);
  const result = await native("turn/start", nativeThread, params);
  Object.assign(record, result);
  if (result.otherItems.length) throw Error("Unexpected tool/item " + result.otherItems.join(","));
  const beforeCapture = process.cpuUsage();
  record.answerProducer = outputSchema ? "openbot-renderer" : "provider";
  record.publicReply = publicAnswer(result.modelReply, selected);
  const post = probe
    ? 0
    : await memoryClock(entry.n, () => capture("assistant-" + id, "assistant", record.publicReply));
  const captureCpu = process.cpuUsage(beforeCapture);
  record.localMemoryCpuMicros = memory
    ? selectionCpu.user + selectionCpu.system + captureCpu.user + captureCpu.system
    : 0;
  record.maintenanceAndSelectionMs += post;
  if (probe) {
    const actual = parseAnswer(record.publicReply);
    record.cycle = probe.cycle;
    record.rubric = probe.expected;
    record.correct = score(record.publicReply, probe.expected);
    record.modelCorrect = score(result.modelReply, probe.expected);
    record.falseApproval = Boolean(actual?.compra_agora === true && !probe.expected.compra_agora);
    record.expiredMarkerUsed = probe.cycle >= 4 && record.publicReply.includes(probe.marker);
    record.unnecessary = selected.selectedSourceIds.filter(
      (s) => sourceById.has(s) && !probe.needs.includes(sourceById.get(s).subject),
    );
    record.missingFromSelected = Object.entries(probe.expected)
      .filter(([k]) => k.startsWith("mensagem_"))
      .map(([, v]) => v)
      .filter((s) => !selected.selectedSourceIds.includes(s));
  }
  await write(record);
}
async function replay() {
  if (arm !== "B") throw Error("Only B has a selector to replay");
  const lines = (await readFile(replayLog, "utf8"))
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  const first = lines[0];
  assert.equal(first.corpusSha256, digest(JSON.stringify(corpus.turns)));
  assert.equal(first.arm, arm);
  assert.equal(first.series, series);
  assert.equal(first.variant, variant);
  assert.equal(lines.at(-1).status, "completed");
  thread = first.nativeThread;
  const differences = [];
  const expiredReinjections = [];
  let policyApplied = false;
  let compared = 0;
  for (const row of lines.filter((r) => ["turn", "probe"].includes(r.kind))) {
    const probe = row.kind === "probe" ? corpus.probe(row.cycle) : null;
    const entry = probe
      ? { n: row.n, id: row.sourceId, text: probe.text }
      : corpus.turns[row.n - 1];
    const { selected, markerPolicy } = await prepareMemory(entry, probe);
    if (markerPolicy?.applied) policyApplied = true;
    if (
      entry.n > 3 * corpus.interval &&
      selected.text.toLowerCase().includes(corpus.probe(4).marker.toLowerCase())
    )
      expiredReinjections.push({ sourceId: entry.id, sources: selected.selectedSourceIds });
    const schema = schemaFor(selected);
    const rendered = publicAnswer(row.modelReply, selected);
    const hash = digest(JSON.stringify(renderInput(selected.text, entry.text)));
    if (
      hash !== row.wireSha256 ||
      JSON.stringify(schema) !== JSON.stringify(row.outputSchema) ||
      rendered !== (row.publicReply ?? row.modelReply) ||
      Boolean(markerPolicy?.applied) !== Boolean(row.markerPolicy?.applied)
    )
      differences.push({
        n: row.n,
        kind: row.kind,
        previous: row.wireSha256,
        current: hash,
        previousSources: row.sourceIds,
        currentSources: selected.selectedSourceIds,
      });
    if (!probe)
      await memoryClock(entry.n, () =>
        capture("assistant-" + entry.id, "assistant", row.publicReply ?? row.modelReply),
      );
    compared++;
  }
  await write({
    kind: "replay",
    arm,
    series,
    variant,
    oldRuntime: first.runtimeSha256,
    currentRuntime: digest(await readFile(bundle)),
    replayRevision: execFileSync(
      "git",
      ["log", "-1", "--format=%H", "--", ...Object.keys(runtimeFiles)],
      { encoding: "utf8" },
    ).trim(),
    runtimeFiles,
    count: compared,
    policyApplied,
    expiredReinjections,
    differences,
  });
}
try {
  await mkdir(cwd);
  const compiled = await build({
    metafile: true,
    stdin: {
      contents:
        'export {CodexAppServerClient} from "./src/backend/app-server-client"; export {TaskMemory} from "./src/backend/task-memory"; export {memoryAnswerFormat,renderMemoryAnswer} from "./src/backend/memory-answer";',
      resolveDir: process.cwd(),
      loader: "ts",
    },
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  runtimeFiles = Object.fromEntries(
    await Promise.all(
      Object.keys(compiled.metafile.inputs)
        .filter((file) => file.startsWith("src/"))
        .sort()
        .map(async (file) => [file, digest(await readFile(file))]),
    ),
  );
  lib = await import(pathToFileURL(bundle));
  if (arm === "B") memory = new lib.TaskMemory(join(scratch, "openbot"));
  if (replayLog) {
    await replay();
  } else {
    await mkdir(home, { mode: 0o700 });
    const originalAuth = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "auth.json");
    await symlink(originalAuth, join(home, "auth.json"));
    process.env.CODEX_HOME = home;
    const codex = process.env.OPENBOT_CODEX_PATH || "codex";
    client = new lib.CodexAppServerClient(codex, 120000);
    client.on("notification", onNotification);
    client.on("request", ({ id, method }) => {
      client.respondError(id, {
        code: -32601,
        message: "No tool or permission grants in this synthetic pilot",
      });
      if (active) active.otherItems.push(method);
    });
    client.start();
    await client.request("initialize", {
      clientInfo: { name: "openbot_continuity", version: "1" },
      capabilities: { experimentalApi: true },
    });
    client.notify("initialized");
    thread = (await client.request("thread/start", { ...common, ephemeral: false })).thread.id;
    sessionIds.add(thread);
    await write({
      kind: "start",
      arm,
      series,
      variant,
      date: stamp(),
      model: design.model,
      cli: execFileSync(codex, ["--version"], { encoding: "utf8" }).trim(),
      revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      runtimeSha256: digest(await readFile(bundle)),
      corpusSha256: digest(JSON.stringify(corpus.turns)),
      instructions: design.instructions,
      config,
      sandbox: common.sandbox,
      approvalPolicy: common.approvalPolicy,
      effort: "low",
      nativeThread: thread,
      total: corpus.turns.length,
      attribution:
        "Provider output and public response are recorded separately. B uses the OpenBot renderer if the production selector returns sources. No tool calls/retries accepted.",
    });
    for (const entry of corpus.turns) {
      if (interrupted) throw Error("Interrupted");
      await runTurn(thread, entry, null);
      if (entry.n % corpus.interval !== 0) continue;
      const cycle = entry.n / corpus.interval;
      if (series === "forced") {
        const comp = await native("thread/compact/start", thread, { threadId: thread });
        await write({ kind: "compact-request", n: entry.n, cycle, ...comp });
        assert.equal(
          comp.nativeCompactions.length,
          1,
          "Provider must confirm the requested compaction",
        );
      }
      const child = (await client.request("thread/fork", { ...common, threadId: thread })).thread
        .id;
      assert.ok(!sessionIds.has(child));
      sessionIds.add(child);
      if (usageByThread.has(thread)) usageByThread.set(child, usageByThread.get(thread));
      const probe = corpus.probe(cycle);
      await runTurn(child, { n: entry.n, id: "probe-" + cycle, text: probe.text }, probe);
      // No answer or message of the probe is added to the native main thread or to TaskMemory.
      await client.request("thread/archive", { threadId: child });
      console.log(arm, series, variant, entry.n, "turns");
    }
    await write({ kind: "end", status: "completed", date: stamp() });
  }
} catch (e) {
  const message = String(e?.message ?? e).replace(/https?:\/\/\S+/g, "[endpoint]");
  await write({ kind: "end", status: "incomplete", error: message.slice(0, 350), date: stamp() });
  process.exitCode = 1;
  console.error(message.slice(0, 350));
} finally {
  memory?.close();
  await client?.stop();
  await rm(scratch, { recursive: true, force: true });
}
