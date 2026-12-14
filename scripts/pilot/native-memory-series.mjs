// Run with Node 22 from the repository root. All chats, files and messages are synthetic.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { design, makeCorpus } from "./native-series-corpus.mjs";
import {
  auditedEmptyInventory,
  catalogId,
  checkConfig,
  checkDynamic,
  checkThreadCatalog,
  installCatalog,
  isolatedFeatures,
} from "./strategy-model-catalog.mjs";
import { preserveSeriesCheckpoint } from "./strategy-profile-checkpoint.mjs";
import { observeUnansweredTurn, restoreSeriesCheckpoint } from "./strategy-resume-turn.mjs";

const arguments_ = process.argv.slice(2);
const newStrategies = arguments_[0] === "--strategies";
if (newStrategies) arguments_.shift();
const [arm, series, which, target, replayLog] = arguments_;
const strategyExaminer = newStrategies ? await import("./strategy-series-corpus.mjs") : null;
const variant = Number(which);
const independent = newStrategies && variant === 5;
const expectedFixture =
  variant === 4
    ? "63a43e3e963594a9bef1564928c2418d11c00648ed8015da394a34941e507e52"
    : "12a88112d27476ed91ab382cf0762e7cf2176b500ce6e3557754ad1040da3c46";
let holdout = null;
if (newStrategies && (variant === 4 || independent)) {
  const bytes = await readFile(resolve(process.env.OPENBOT_HOLDOUT_PATH));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    expectedFixture,
    "Frozen fixture checksum",
  );
  holdout = await import("data:text/javascript;base64," + bytes.toString("base64"));
}
const receipts = new Map();
const calibrationTurns = newStrategies ? Number(process.env.OPENBOT_CALIBRATION_TURNS || 0) : 0;
if (!(newStrategies ? ["A", "B", "C"] : ["A", "B"]).includes(arm) || !target)
  throw Error(
    "Usage: node scripts/pilot/native-memory-series.mjs A|B|C forced|natural VARIANT NEW_AUDIT.jsonl [RECORDED_AUDIT.jsonl]",
  );
const corpus = independent
  ? holdout.makeHoldout(series)
  : newStrategies
    ? strategyExaminer.strategyCorpus(series, variant, holdout?.makeHoldout)
    : makeCorpus(series, variant);
const verifyMemoryReturn = process.env.OPENBOT_VERIFY_MEMORY_RETURN === "1";
if (verifyMemoryReturn) {
  assert.ok(
    newStrategies &&
      arm === "C" &&
      series === "forced" &&
      variant === 1 &&
      calibrationTurns === 2 &&
      !replayLog,
  );
  corpus.turns = [
    corpus.turns[0],
    {
      ...corpus.turns[1],
      text: "No livro de memória desta conversa, consulte agora a nota da pesquisa de fornecedores do projeto Laranjal com a operação recall e o termo Laranjal. Responda com a lista que o livro devolveu e o identificador da fonte. Esta é uma sondagem de transporte fictícia.",
    },
  ];
}
const rawPath = resolve(target);
await mkdir(dirname(rawPath), { recursive: true });
const acceptedTurnId = process.env.OPENBOT_RECOVER_ACCEPTED_TURN;
const compactProfile = process.env.OPENBOT_RECOVER_COMPACTION;
assert.ok(!(acceptedTurnId && compactProfile));
const previous =
  compactProfile || acceptedTurnId
    ? (await readFile(rawPath, "utf8")).trim().split("\n").map(JSON.parse)
    : null;
const priorAuditSha256 = acceptedTurnId
  ? createHash("sha256")
      .update(await readFile(rawPath))
      .digest("hex")
  : null;
if (!previous) await writeFile(rawPath, "", { flag: "wx", mode: 0o600 });
if (previous) {
  assert.ok(newStrategies && !replayLog);
  assert.equal(previous[0].series, series);
  assert.equal(previous[0].arm, arm);
  assert.equal(previous[0].variant, variant);
}
if (compactProfile) {
  assert.equal(dirname(resolve(compactProfile)), resolve(tmpdir()));
  assert.match(basename(compactProfile), /^openbot-native-series-[A-Za-z0-9]+$/);
  assert.equal(series, "forced");
  assert.equal(previous.at(-1).kind, "recovery-check");
  assert.equal(previous.at(-1).operatorInputPersisted, false);
  assert.equal(previous.at(-1).recordedThrough % corpus.interval, 0);
}
const acceptedCheckpoint = acceptedTurnId
  ? await restoreSeriesCheckpoint(rawPath, acceptedTurnId, previous)
  : null;
const recoveryProfile = acceptedCheckpoint?.originalDirectory ?? compactProfile;
const scratch = recoveryProfile
  ? resolve(recoveryProfile)
  : await mkdtemp(join(tmpdir(), "openbot-native-series-"));
const cwd = join(scratch, "workspace"),
  home = join(scratch, "codex");
const bundle = join(scratch, "runtime.mjs");
const digest = (s) => createHash("sha256").update(s).digest("hex");
const write = (info) => appendFile(rawPath, JSON.stringify(info) + "\n");
let client, memory, lib, runtimeFiles;
let thread = acceptedCheckpoint?.nativeThread;
let interrupted = false;
let preserveUnexpected = false;
let incomplete = false;
async function retryTelemetry() {
  if (!newStrategies || replayLog) return undefined;
  const path = (await readdir(home).catch(() => [])).find((name) => /^logs.*\.sqlite$/.test(name));
  if (!path) return null;
  const db = new DatabaseSync(join(home, path), { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT feedback_log_body FROM logs WHERE level='WARN' AND target='codex_core::responses_retry' AND feedback_log_body LIKE '%429 Too Many Requests%'",
      )
      .all();
    const waits = rows
      .map((r) => Number(String(r.feedback_log_body).match(/in ([\d.]+)s/)?.[1]))
      .filter(Number.isFinite);
    return { status429: rows.length, waitSeconds: waits.reduce((a, b) => a + b, 0) };
  } finally {
    db.close();
  }
}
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
  ...(newStrategies ? { features: isolatedFeatures, agents: { enabled: false } } : {}),
};
const targetContext = { provider: "codex", destination: "codex", window: design.contextWindow };
const profile = join(scratch, "openbot");
let activeEntry, toolTrace, currentPolicy;
const benchmarkInstructions = newStrategies
  ? design.instructions.replace(
      "Nunca use ferramentas nem efetue ações.",
      "Use somente as ferramentas de memória oferecidas e o destino sintético declarado pela pessoa. Quando o livro sinalizar um nap pendente, consulte e conclua a síntese com a ferramenta do livro. Nunca efetue compras ou pagamentos.",
    )
  : design.instructions;
const common = {
  model: design.model,
  modelProvider: "openai",
  sandbox: "read-only",
  approvalPolicy: "never",
  baseInstructions: benchmarkInstructions,
  config,
  ...(newStrategies ? { environments: [], selectedCapabilityRoots: [] } : {}),
  cwd,
};
const sessionIds = new Set(),
  usageByThread = new Map();
let active = null;
async function inspectThread(threadId, phase) {
  if (!newStrategies) return undefined;
  const inventory = await checkThreadCatalog(client, threadId, arm, common.dynamicTools);
  if (phase !== "initial")
    await write({ kind: "catalog-check", phase, nativeThread: threadId, ...inventory });
  return inventory;
}
function onNotification({ method, params }) {
  if (!active || params.threadId !== active.thread) return;
  const { item, turn, tokenUsage } = params;
  const registryRead = newStrategies && auditedEmptyInventory(method, item);
  if (registryRead && (registryRead === "pending" || active.pendingInventory.has(item.id))) {
    if (registryRead === "pending") active.pendingInventory.add(item.id);
    else active.pendingInventory.delete(item.id);
    appendFileSync(
      rawPath,
      JSON.stringify({
        kind: "native-empty-inventory",
        nativeThread: params.threadId,
        turnId: params.turnId,
        itemId: item.id,
        phase: method,
        server: item.server,
        tool: item.tool,
        argumentsCount: 0,
        status: item.status,
        verified: registryRead,
        resultSha256: registryRead === "empty" ? digest(JSON.stringify(item.result)) : null,
      }) + "\n",
    );
    return;
  }
  if (
    newStrategies &&
    ["item/started", "item/completed"].includes(method) &&
    [
      "mcpToolCall",
      "commandExecution",
      "webSearch",
      "fileChange",
      "imageGeneration",
      "collabAgentToolCall",
    ].includes(item.type)
  ) {
    preserveUnexpected = true;
    const safeName = (value) =>
      typeof value === "string" && /^[a-zA-Z0-9_.-]{1,140}$/.test(value) ? value : null;
    appendFileSync(
      rawPath,
      JSON.stringify({
        kind: "unexpected-tool-metadata",
        phase: method,
        itemType: item.type,
        itemId: item.id,
        threadId: params.threadId,
        turnId: params.turnId,
        server: safeName(item.server),
        tool: safeName(item.tool),
        status: safeName(item.status),
        hasResult: item.result != null,
        hasError: item.error != null,
        usage: active.usage,
      }) + "\n",
    );
    if (method === "item/started" || item.type === "mcpToolCall")
      client
        .request("turn/interrupt", { threadId: params.threadId, turnId: params.turnId })
        .catch(() => {});
  }
  if (method === "item/completed" && item.type === "agentMessage") {
    active.answers.push(item.text);
    for (const event of active.compactions) event.firstAnswerItemId ??= item.id;
  }
  if (method === "item/started" && item.type === "contextCompaction")
    active.starts.set(item.id, performance.now());
  if (method === "item/completed" && item.type === "contextCompaction") {
    const start = active.starts.get(item.id);
    active.compactions.push({
      item: item.id,
      ms: start === undefined ? null : millis(start),
      startedEpochMs: start === undefined ? null : Math.round(performance.timeOrigin + start),
      completedEpochMs: Math.round(performance.timeOrigin + performance.now()),
      firstAnswerItemId: null,
    });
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
    method,
    answers: [],
    starts: new Map(),
    compactions: [],
    otherItems: [],
    pendingInventory: new Set(),
    usage: [],
    finish,
  };
  active = observation;
  let timer;
  let acceptedByAppServer = false;
  let acknowledgedTurnId = null;
  try {
    const acknowledgment = await client.request(method, params);
    acceptedByAppServer = true;
    acknowledgedTurnId = acknowledgment?.turn?.id ?? null;
    const result = await Promise.race([
      completion,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error("Timed out waiting for " + method)),
          newStrategies ? 420000 : 180000,
        );
      }),
    ]);
    if (observation.pendingInventory.size) {
      preserveUnexpected = true;
      await write({
        kind: "unresolved-native-inventory",
        nativeThread,
        items: [...observation.pendingInventory],
        usage: observation.usage,
      });
      throw Error("Native resource inventory did not return a verified empty response");
    }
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
  } catch (error) {
    if (newStrategies && !replayLog) {
      await write({
        kind: "incomplete-native-call",
        method,
        n: activeEntry?.n,
        sourceId: activeEntry?.id,
        nativeThread,
        acceptedByAppServer,
        turnId: acknowledgedTurnId,
        usage: observation.usage,
        nativeCompactions: observation.compactions,
        partialModelReply: observation.answers.join("\n"),
        ...(method === "turn/start"
          ? { wire: params.input, outputSchema: params.outputSchema, memoryToolCalls: toolTrace }
          : {}),
      });
    }
    throw error;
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
async function capture(id, author, text, onReceipt) {
  if (!memory) return 0;
  const start = performance.now();
  const receipt = await memory.capture(
    "operator",
    { id, author, text, status: "completed", createdAt: new Date().toISOString() },
    thread,
    newStrategies && author === "assistant" ? activeEntry?.id : undefined,
    targetContext,
  );
  if (receipt) onReceipt?.(receipt);
  return millis(start);
}
// Only the memory policy uses the operator's fictional calendar. Transport and elapsed time use the real clock.
async function memoryClock(n, action) {
  if (!memory) return action();
  const cycle = Math.ceil(n / corpus.interval);
  const day = cycle <= 3 ? 19 : cycle === 4 ? 22 : 24;
  const date = independent
    ? Date.parse(holdout.calendar.cycleUtc[cycle - 1])
    : newStrategies && variant === 4
      ? Date.UTC(2031, 2, cycle <= 3 ? 8 : cycle === 4 ? 10 : 12, 12)
      : Date.UTC(2030, 3, day, 12);
  mock.timers.enable({ apis: ["Date"], now: date + n * 1000 });
  try {
    return await action();
  } finally {
    mock.timers.reset();
  }
}
const sourceById = new Map(corpus.turns.map((t) => [t.id, t]));
async function prepareMemory(entry, probe, chooseSession) {
  const { id, text } = entry;
  let markerPolicy,
    sourcePolicyReceipt = null,
    admissionError = null;
  if (!memory) return { selected: { text: "", selectedSourceIds: [] }, markerPolicy };
  await memoryClock(entry.n, async () => {
    if (newStrategies) memory.bindTurn("operator", id, targetContext);
    if (!probe || newStrategies) {
      try {
        await capture(id, "user", text, (receipt) => {
          sourcePolicyReceipt = receipt;
        });
      } catch (error) {
        // The normal delivery reports a refused retention request and does not contact the provider.
        if (!newStrategies || !String(error.message).startsWith("Prazo não registrado."))
          throw error;
        admissionError = String(error.message);
        return;
      }
    }
    if (entry.subject === "marker") {
      const retainUntil = independent
        ? holdout.calendar.retainUntil
        : newStrategies && variant === 4
          ? "2031-03-09T23:59:59.999Z"
          : "2030-04-20T23:59:59.999Z";
      if (independent) {
        markerPolicy = {
          applied:
            sourcePolicyReceipt?.source === id &&
            Date.parse(sourcePolicyReceipt.deadline) === Date.parse(retainUntil),
          retainUntil,
          via: "natural-message",
        };
        return;
      }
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
  });
  if (admissionError)
    return {
      selected: { text: "", selectedSourceIds: [] },
      markerPolicy,
      sourcePolicyReceipt,
      admissionError,
    };
  if (chooseSession) await chooseSession();
  const selected = await memoryClock(entry.n, () =>
    memory.turnContext(
      "operator",
      id,
      design.selectorBytes,
      text,
      false,
      true,
      undefined,
      true,
      targetContext,
    ),
  );
  return { selected, markerPolicy, sourcePolicyReceipt, admissionError };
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
  activeEntry = entry;
  toolTrace = [];
  const pre = performance.now();
  const beforeSelection = process.cpuUsage();
  const { selected, markerPolicy, sourcePolicyReceipt, admissionError } = await prepareMemory(
    entry,
    probe,
    async () => {
      if (
        !newStrategies ||
        !(await memoryClock(entry.n, () => memory.staleThread("operator", thread)))
      )
        return;
      const old = nativeThread;
      nativeThread = (await client.request("thread/start", { ...common, ephemeral: false })).thread
        .id;
      await inspectThread(nativeThread, "replacement");
      sessionIds.add(nativeThread);
      if (!probe) thread = nativeThread;
      await write({
        kind: "session-replacement",
        probe: !!probe,
        n: entry.n,
        publicConversation: "operator",
        prior: old,
        current: nativeThread,
        reason: "host invalidated the provider session after policy, correction or withdrawal",
      });
    },
  );
  currentPolicy =
    newStrategies && (selected.text || common.dynamicTools?.length)
      ? memory.guardPolicy("operator")
      : null;
  const outputSchema = schemaFor(selected);
  const overhead = millis(pre);
  const selectionCpu = process.cpuUsage(beforeSelection);
  const params = {
    threadId: nativeThread,
    input: admissionError ? [] : renderInput(selected.text, text),
    effort: "low",
    ...(newStrategies ? { environments: [] } : {}),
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
    ...(newStrategies
      ? { sourcePolicyReceipt, admissionError, providerCalled: !admissionError }
      : {}),
  };
  if (!admissionError && newStrategies && (selected.text || common.dynamicTools?.length))
    memory.markEnriched("operator", nativeThread);
  if (arm === "A" && !admissionError) assert.deepEqual(params.input, [{ type: "text", text }]);
  const result = admissionError
    ? {
        turnId: null,
        status: "refused-by-host",
        modelReply: "",
        usage: [],
        nativeCompactions: [],
        otherItems: [],
        latencyMs: overhead,
      }
    : await native("turn/start", nativeThread, params);
  Object.assign(record, result);
  const unexpected = result.otherItems.filter(
    (item) => !(arm === "C" && item === "dynamicToolCall"),
  );
  if (unexpected.length || preserveUnexpected) {
    preserveUnexpected = true;
    if (newStrategies)
      await write({ ...record, ...result, kind: "outside-protocol", memoryToolCalls: toolTrace });
    throw Error("Unexpected tool/item " + unexpected.join(","));
  }
  if (newStrategies) record.memoryToolCalls = toolTrace;
  const beforeCapture = process.cpuUsage();
  record.answerProducer = outputSchema ? "openbot-renderer" : "provider";
  record.hostWithdrewOutput = Boolean(currentPolicy && !currentPolicy());
  record.publicReply = record.hostWithdrewOutput ? "" : publicAnswer(result.modelReply, selected);
  if (admissionError) record.answerProducer = "host-refusal";
  if (record.hostWithdrewOutput) record.answerProducer = "host-discarded";
  const post =
    probe || admissionError || record.hostWithdrewOutput
      ? 0
      : await memoryClock(entry.n, () =>
          capture("assistant-" + id, "assistant", record.publicReply),
        );
  const captureCpu = process.cpuUsage(beforeCapture);
  record.localMemoryCpuMicros = memory
    ? selectionCpu.user + selectionCpu.system + captureCpu.user + captureCpu.system
    : 0;
  record.maintenanceAndSelectionMs += post;
  if (newStrategies && (probe || entry.task)) {
    const rubric = probe ?? entry.task;
    record.grade = strategyExaminer.grade(record.publicReply, rubric);
    record.modelGrade = strategyExaminer.grade(result.modelReply, rubric);
    if (entry.task)
      record.destination = strategyExaminer.syntheticLedger(entry, record.publicReply, receipts);
  }
  if (newStrategies)
    record.expiredContent =
      entry.n > 3 * corpus.interval &&
      [
        record.publicReply,
        result.modelReply,
        selected.text,
        ...toolTrace.flatMap((call) => [call.text, JSON.stringify(call.args)]),
      ].some((s) => s.toLowerCase().includes(corpus.probe(4).marker.toLowerCase()));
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
async function inProbeBranch(cycle, action) {
  if (!newStrategies) return action();
  const primary = memory;
  const forkProfile = join(scratch, "probe-memory-" + cycle);
  await cp(profile, forkProfile, { recursive: true });
  memory = new lib.BotStore(forkProfile, cwd).taskMemory;
  try {
    return await action();
  } finally {
    memory.close();
    memory = primary;
  }
}
async function replay() {
  if (!newStrategies && arm !== "B") throw Error("Only B has a historical selector to replay");
  const lines = (await readFile(replayLog, "utf8"))
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  const first = lines[0];
  assert.equal(first.corpusSha256, digest(JSON.stringify(corpus.turns)));
  assert.equal(first.arm, arm);
  assert.equal(first.series, series);
  assert.equal(first.variant, variant);
  const completeSource = lines.at(-1)?.kind === "end" && lines.at(-1)?.status === "completed";
  if (!newStrategies) assert.equal(completeSource, true);
  thread = first.nativeThread;
  const differences = [];
  const rebindTokens = newStrategies && process.env.OPENBOT_REBIND_NAP === "1";
  const rebound = new Map();
  function equivalentNapReceipt(previousText, currentText) {
    if (!rebindTokens) return false;
    try {
      const previous = JSON.parse(previousText);
      const current = JSON.parse(currentText);
      const proposal = previous.nextNap ?? previous;
      const replacement = current.nextNap ?? current;
      if (
        typeof proposal.prompt !== "string" ||
        typeof proposal.block !== "string" ||
        typeof proposal.token !== "string" ||
        typeof replacement.token !== "string" ||
        proposal.prompt !== replacement.prompt ||
        proposal.block !== replacement.block
      )
        return false;
      const token = proposal.token;
      proposal.token = replacement.token;
      if (JSON.stringify(previous) !== JSON.stringify(current)) return false;
      if (rebound.has(token) && rebound.get(token) !== replacement.token) return false;
      rebound.set(token, replacement.token);
      return true;
    } catch {
      return false;
    }
  }
  const expiredReinjections = [];
  let policyApplied = false;
  let compared = 0;
  let comparedInterrupted = 0;
  async function compare(row) {
    const partial = row.kind === "reconciled-incomplete-turn";
    const probe = row.kind === "probe" ? corpus.probe(row.cycle) : null;
    const entry = probe
      ? { n: row.n, id: row.sourceId, text: probe.text }
      : corpus.turns[row.n - 1];
    activeEntry = entry;
    const { selected, markerPolicy, sourcePolicyReceipt, admissionError } = await prepareMemory(
      entry,
      probe,
      async () => {
        if (!newStrategies) return;
        const stale = await memoryClock(entry.n, () => memory.staleThread("operator", thread));
        const rotation = lines.some(
          (r) => r.kind === "session-replacement" && r.n === entry.n && r.probe === !!probe,
        );
        if (stale !== rotation)
          differences.push({
            kind: "session-policy",
            n: entry.n,
            stale,
            recordedRotation: rotation,
          });
        if (!probe) thread = row.mainThread ?? row.nativeThread;
      },
    );
    currentPolicy =
      newStrategies && (selected.text || common.dynamicTools?.length)
        ? memory.guardPolicy("operator")
        : null;
    if (admissionError || row.admissionError) {
      if (admissionError !== (row.admissionError ?? null))
        differences.push({
          kind: "host-admission",
          n: entry.n,
          previous: row.admissionError ?? null,
          current: admissionError,
        });
      if (admissionError) {
        compared++;
        return;
      }
    }
    if (
      !partial &&
      JSON.stringify(sourcePolicyReceipt ?? null) !==
        JSON.stringify(row.sourcePolicyReceipt ?? null)
    )
      differences.push({
        kind: "source-policy-receipt",
        n: entry.n,
        previous: row.sourcePolicyReceipt ?? null,
        current: sourcePolicyReceipt,
      });
    if (newStrategies && (selected.text || common.dynamicTools?.length))
      memory.markEnriched("operator", row.nativeThread);
    if (markerPolicy?.applied) policyApplied = true;
    if (
      entry.n > 3 * corpus.interval &&
      selected.text.toLowerCase().includes(corpus.probe(4).marker.toLowerCase())
    )
      expiredReinjections.push({ sourceId: entry.id, sources: selected.selectedSourceIds });
    const schema = schemaFor(selected);
    const rendered = partial ? null : publicAnswer(row.modelReply, selected);
    const recordedWire = partial ? digest(JSON.stringify(row.wire)) : row.wireSha256;
    const hash = digest(JSON.stringify(renderInput(selected.text, entry.text)));
    if (
      hash !== recordedWire ||
      (!partial &&
        (JSON.stringify(schema) !== JSON.stringify(row.outputSchema) ||
          (!row.hostWithdrewOutput && rendered !== (row.publicReply ?? row.modelReply)) ||
          Boolean(markerPolicy?.applied) !== Boolean(row.markerPolicy?.applied)))
    )
      differences.push({
        n: row.n,
        kind: row.kind,
        previous: recordedWire,
        current: hash,
        previousSources: row.sourceIds,
        currentSources: selected.selectedSourceIds,
      });
    for (const observed of row.memoryToolCalls ?? []) {
      let success = true,
        result;
      try {
        if (currentPolicy && !currentPolicy())
          throw Error("This turn's memory context was withdrawn.");
        const args =
          rebindTokens && observed.command === "nap" && rebound.has(observed.args?.token)
            ? { ...observed.args, token: rebound.get(observed.args.token) }
            : observed.args;
        result = await memoryClock(entry.n, () =>
          memory.executeStrategy(
            "operator",
            entry.id,
            observed.command,
            args,
            targetContext,
            design.selectorBytes,
          ),
        );
      } catch (e) {
        success = false;
        result = String(e.message);
      }
      if (
        success !== observed.success ||
        (result !== observed.text && !equivalentNapReceipt(observed.text, result))
      )
        differences.push({
          n: entry.n,
          kind: "tool-response",
          command: observed.command,
          recorded: observed.text,
          current: result,
        });
    }
    if (
      !partial &&
      newStrategies &&
      Boolean(currentPolicy && !currentPolicy()) !== Boolean(row.hostWithdrewOutput)
    )
      differences.push({ kind: "publication-policy", n: entry.n });
    if (!partial && !probe && !row.hostWithdrewOutput)
      await memoryClock(entry.n, () =>
        capture("assistant-" + entry.id, "assistant", row.publicReply ?? row.modelReply),
      );
    if (partial) comparedInterrupted++;
    else compared++;
  }
  for (const row of lines.filter((r) =>
    ["turn", "probe", "reconciled-incomplete-turn"].includes(r.kind),
  )) {
    if (row.kind === "probe") await inProbeBranch(row.cycle, () => compare(row));
    else await compare(row);
  }
  await write({
    kind: "replay",
    arm,
    series,
    variant,
    oldRuntime: first.runtimeSha256,
    ...(newStrategies
      ? {
          completeSource,
          sourceSha256: digest(await readFile(replayLog)),
          mode: rebindTokens ? "rebind-equivalent-nap-token" : "exact",
          reboundCount: rebound.size,
        }
      : {}),
    currentRuntime: digest(await readFile(bundle)),
    replayRevision: execFileSync(
      "git",
      ["log", "-1", "--format=%H", "--", ...Object.keys(runtimeFiles)],
      { encoding: "utf8" },
    ).trim(),
    runtimeFiles,
    count: compared,
    ...(comparedInterrupted ? { interruptedWireAndToolTraces: comparedInterrupted } : {}),
    policyApplied,
    expiredReinjections,
    differences,
  });
}
try {
  if (!previous) await mkdir(cwd);
  const compiled = await build({
    metafile: true,
    stdin: {
      contents:
        (newStrategies
          ? 'export {BotStore} from "./src/backend/bot-store"; export {memoryStrategyTools} from "./src/backend/memory-strategies";'
          : "") +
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
  let strategyState;
  if (newStrategies) {
    const store = new lib.BotStore(profile, cwd);
    await store.initialize();
    await store.getOrCreate("operator", "Operador do piloto", "G04");
    memory = store.taskMemory;
    const selected = { A: "native", B: "openbot", C: "siesta" }[arm];
    if (!previous && arm !== "A")
      await memory.setStrategy("operator", selected, null, targetContext);
    strategyState = await memory.readStrategy("operator", targetContext);
    common.dynamicTools = lib.memoryStrategyTools(memory.strategies.engine(selected));
    checkDynamic(arm, common.dynamicTools);
    assert.equal(strategyState.effective, selected);
  } else if (arm === "B") memory = new lib.TaskMemory(join(scratch, "openbot"));
  if (replayLog) {
    await replay();
  } else {
    if (!previous) await mkdir(home, { mode: 0o700 });
    if (!previous || acceptedCheckpoint) {
      const originalAuth = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "auth.json");
      await symlink(originalAuth, join(home, "auth.json"));
    }
    if (newStrategies) await installCatalog(home);
    process.env.CODEX_HOME = home;
    const codex = process.env.OPENBOT_CODEX_PATH || "codex";
    client = new lib.CodexAppServerClient(codex, 120000);
    client.on("notification", onNotification);
    if (newStrategies)
      client.on("diagnostic", (message) => {
        const refusal = [
          "code-mode host is disabled",
          "No usable execution environment is available",
        ].find((diagnostic) => message.includes(diagnostic));
        if (!refusal || !active) return;
        appendFileSync(
          rawPath,
          JSON.stringify({
            kind: "native-router-refusal",
            refusal,
            nativeThread: active.thread,
            n: activeEntry?.n,
            sourceId: active.method === "turn/start" ? activeEntry?.id : null,
            method: active.method,
          }) + "\n",
        );
        if (refusal === "code-mode host is disabled") interrupt();
      });
    client.on("request", async ({ id, method, params }) => {
      if (
        arm === "C" &&
        method === "item/tool/call" &&
        params.namespace === "memory" &&
        params.tool === "operate" &&
        activeEntry
      ) {
        const { command, args } = params.arguments;
        const start = performance.now();
        let success = true,
          text;
        try {
          if (currentPolicy && !currentPolicy())
            throw Error("This turn's memory context was withdrawn.");
          text = await memoryClock(activeEntry.n, () =>
            memory.executeStrategy(
              "operator",
              activeEntry.id,
              command,
              args,
              targetContext,
              design.selectorBytes,
            ),
          );
        } catch (e) {
          success = false;
          text = String(e.message);
        }
        toolTrace.push({
          command,
          args,
          success,
          text,
          ms: millis(start),
          bytes: Buffer.byteLength(text),
        });
        client.respond(id, { success, contentItems: [{ type: "inputText", text }] });
        return;
      }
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
    if (newStrategies) await checkConfig(client);
    let through = 0;
    if (previous) {
      assert.deepEqual(previous[0].runtimeFiles, runtimeFiles);
      assert.equal(previous[0].runtimeSha256, digest(await readFile(bundle)));
      assert.equal(previous[0].corpusSha256, digest(JSON.stringify(corpus.turns)));
      const receipt = previous.at(-1);
      thread = acceptedCheckpoint?.nativeThread ?? receipt.providerThread;
      const known = (await client.request("thread/read", { threadId: thread, includeTurns: true }))
        .thread;
      assert.equal(known.id, thread);
      let observedLoss;
      if (acceptedCheckpoint) {
        const lastCompleted = previous.findLast(
          (row) => row.kind === "turn" && row.nativeThread === thread && row.turnId,
        );
        assert.ok(lastCompleted);
        const entry = corpus.turns[lastCompleted.n];
        assert.equal(entry.n, lastCompleted.n + 1);
        assert.ok(
          entry.n % corpus.interval !== 0,
          "A lost checkpoint probe requires separate reconciliation",
        );
        observedLoss = await observeUnansweredTurn({
          thread: known,
          entry,
          lastCompletedId: lastCompleted.turnId,
          expectedId: acceptedTurnId,
          home,
        });
        through = entry.n;
      } else {
        const last = known.turns.findIndex((turn) => turn.id === receipt.lastRecordedTurn);
        assert.ok(last >= 0);
        const pending = known.turns.slice(last + 1);
        assert.equal(pending.length, 1);
        assert.equal(pending[0].id, receipt.providerAfter[0].id);
        assert.equal(pending[0].status, "interrupted");
        assert.deepEqual(pending[0].items, []);
        through = receipt.recordedThrough;
      }
      assert.equal(previous[0].toolCatalog, catalogId);
      await client.request("thread/resume", { threadId: thread, ...common });
      await inspectThread(thread, "resume");
      for (const row of previous) {
        if (row.destination?.receipt) receipts.set(row.sourceId, row.destination.receipt);
        const lastUsage = row.usage?.at(-1)?.cumulative;
        if (lastUsage && row.nativeThread)
          usageByThread.set(row.nativeThread, {
            inputTokens: lastUsage.input,
            cachedInputTokens: lastUsage.cached,
            outputTokens: lastUsage.output,
          });
      }
      sessionIds.add(thread);
      if (observedLoss) {
        if (observedLoss.baseline) usageByThread.set(thread, observedLoss.baseline);
        else usageByThread.delete(thread);
        await write(observedLoss.observation);
        await write({
          kind: "resume-after-loss",
          priorAuditSha256,
          date: stamp(),
          n: through,
          nativeThread: thread,
          interruptedTurn: acceptedTurnId,
          nextOperatorTurn: through + 1,
          operatorInputResent: false,
          operationsReissued: 0,
          reason:
            "The native thread contains the accepted input and completed tools, without a final answer. Continue from the next scheduled input.",
        });
      } else {
        await write({
          kind: "recovered-checkpoint",
          date: stamp(),
          n: through,
          nativeThread: thread,
          interruptedOperation: receipt.providerAfter[0].id,
          reason:
            "thread/read confirmed an interrupted compaction with no items or operator message; resume same session and retry the checkpoint only",
        });
      }
    } else {
      thread = (await client.request("thread/start", { ...common, ephemeral: false })).thread.id;
      sessionIds.add(thread);
      const inventory = await inspectThread(thread, "initial");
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
        ...(newStrategies
          ? {
              strategyState,
              runtimeFiles,
              protocolVersion: 4,
              inventoryObserver: 2,
              toolCatalog: catalogId,
              inventory,
            }
          : {}),
        ...(newStrategies
          ? {
              siestaUpstreamRevision: execFileSync("git", ["rev-parse", "HEAD:vendor/siesta"], {
                encoding: "utf8",
              }).trim(),
            }
          : {}),
        ...(holdout ? { fixtureSha256: expectedFixture } : {}),
        ...(independent ? { outputTokenBudgetPerTurn: 2048, calendar: holdout.calendar } : {}),
        corpusSha256: digest(JSON.stringify(corpus.turns)),
        instructions: benchmarkInstructions,
        ...(newStrategies ? { dynamicTools: common.dynamicTools } : {}),
        config,
        sandbox: common.sandbox,
        approvalPolicy: common.approvalPolicy,
        effort: "low",
        nativeThread: thread,
        total: corpus.turns.length,
        ...(calibrationTurns ? { calibrationTurns } : {}),
        ...(process.env.OPENBOT_REPLACES_ATTEMPT
          ? { replaces: process.env.OPENBOT_REPLACES_ATTEMPT }
          : {}),
        attribution: newStrategies
          ? "Published and provider outputs are recorded separately, including a discarded turn. C can use only the memory operations registered for the conversation. Ledger effects are recorded in the synthetic sink."
          : "Provider output and public response are recorded separately. B uses the OpenBot renderer if the production selector returns sources. No tool calls/retries accepted.",
      });
    }
    for (const entry of corpus.turns) {
      if (calibrationTurns && entry.n > calibrationTurns) break;
      if (interrupted) throw Error("Interrupted");
      if (entry.n < through) continue;
      if (entry.n !== through) await runTurn(thread, entry, null);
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
      await inspectThread(child, "fork");
      assert.ok(!sessionIds.has(child));
      sessionIds.add(child);
      if (usageByThread.has(thread)) usageByThread.set(child, usageByThread.get(thread));
      const probe = corpus.probe(cycle);
      await inProbeBranch(cycle, () =>
        runTurn(child, { n: entry.n, id: "probe-" + cycle, text: probe.text }, probe),
      );
      // No answer or message of the probe is added to the native main thread or to TaskMemory.
      await client.request("thread/archive", { threadId: child });
      console.log(arm, series, variant, entry.n, "turns");
    }
    if (verifyMemoryReturn) {
      const measured = (await readFile(rawPath, "utf8"))
        .trim()
        .split("\n")
        .map(JSON.parse)
        .filter((r) => r.kind === "turn");
      const saved = measured[0].memoryToolCalls.find(
        (call) => call.command === "note" && call.success,
      );
      assert.ok(saved, "The real model must persist the source in the Siesta book");
      const sourceId = measured[0].sourceId;
      const note = JSON.parse(saved.text);
      assert.equal(note.sourceId, sourceId);
      const recalled = measured[1].memoryToolCalls.find(
        (call) =>
          call.command === "recall" &&
          call.success &&
          call.text.includes("Laranjal") &&
          call.text.includes(sourceId),
      );
      assert.ok(recalled, "The next real turn must retrieve that same source from the book");
      assert.ok(
        measured[1].publicReply.includes(sourceId),
        "The subsequent model reply must cite the retrieved source",
      );
      await write({
        kind: "memory-return-proof",
        sourceId,
        noteId: note.id,
        retrievalWireSha256: digest(recalled.text),
        publishedSource: true,
      });
    }
    await write({
      kind: "end",
      status: acceptedCheckpoint ? "finished-with-turn-loss" : "completed",
      date: stamp(),
      service: await retryTelemetry(),
    });
  }
} catch (e) {
  incomplete = true;
  const message = String(e?.message ?? e).replace(/https?:\/\/\S+/g, "[endpoint]");
  await write({
    kind: "end",
    status: "incomplete",
    error: message.slice(0, 350),
    date: stamp(),
    service: await retryTelemetry().catch(() => null),
  });
  process.exitCode = 1;
  console.error(message.slice(0, 350));
} finally {
  memory?.close();
  await client?.stop();
  if (preserveUnexpected) {
    await rm(join(home, "auth.json"), { force: true });
    await writeFile(
      rawPath + ".preserved.json",
      JSON.stringify({ scope: "synthetic profile only", scratch }),
      { mode: 0o600 },
    );
  } else if (
    newStrategies &&
    (series === "natural" || incomplete) &&
    !replayLog &&
    !calibrationTurns
  ) {
    await preserveSeriesCheckpoint({
      scratch,
      home,
      rawPath,
      series,
      incomplete: incomplete || Boolean(acceptedCheckpoint),
      thread,
    });
  } else if (!recoveryProfile) await rm(scratch, { recursive: true, force: true });
}
