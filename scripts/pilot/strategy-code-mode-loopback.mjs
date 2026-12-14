// Exercise the native dispatcher with a local Responses HTTP fixture and no account credentials.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { build } from "esbuild";
import {
  auditedEmptyInventory,
  checkConfig,
  checkThreadCatalog,
  installCatalog,
  isolatedFeatures,
} from "./strategy-model-catalog.mjs";
import { preserveSeriesCheckpoint } from "./strategy-profile-checkpoint.mjs";
import { observeUnansweredTurn, restoreSeriesCheckpoint } from "./strategy-resume-turn.mjs";

const inventoryFixture = {
  type: "mcpToolCall",
  server: "codex",
  tool: "list_mcp_resources",
  arguments: {},
  status: "completed",
  result: { content: [{ type: "text", text: '{"resources":[]}' }] },
};
assert.equal(auditedEmptyInventory("item/completed", inventoryFixture), "empty");
for (const changed of [
  { server: "other" },
  { tool: "read_mcp_resource" },
  { arguments: { server: "other" } },
  { error: { message: "denied" } },
  { result: { content: [{ type: "text", text: '{"resources":[1]}' }] } },
  { result: { content: [{ type: "text", text: '{"resources":[],"cursor":"more"}' }] } },
  { result: { ...inventoryFixture.result, structuredContent: { other: true } } },
]) {
  assert.equal(auditedEmptyInventory("item/completed", { ...inventoryFixture, ...changed }), null);
}
const [reportPath, catalogPath, optionalCheck] = process.argv.slice(2);
assert.ok(
  reportPath,
  "Usage: node scripts/pilot/strategy-code-mode-loopback.mjs REPORT.json [models_cache.json] [--verify-checkpoint|--verify-continuation]",
);
const modelName = "gpt-5.6-luna";
const cli = process.env.OPENBOT_CODEX_PATH || "codex";
const original = JSON.parse(
  await readFile(
    catalogPath ?? join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json"),
    "utf8",
  ),
);
const model = original.models.find((m) => m.slug === modelName);
assert.equal(model?.tool_mode, "code_mode_only");
const root = await mkdtemp(
  join(
    tmpdir(),
    optionalCheck === "--verify-checkpoint" ? "openbot-native-series-" : "openbot-g04-dispatch-",
  ),
);
const home = join(root, "codex");
const source = process.cwd();
const resultPath = resolve(reportPath);
const cliVersion = execFileSync(cli, ["--version"], { encoding: "utf8" }).trim();
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

// The agent has no executable environment. The canary exists only inside this disposable profile.
function scriptFor(arm) {
  const lines = [
    "text(JSON.stringify({registered:Object.keys(tools).sort(),discovered:ALL_TOOLS.map(t=>t.name).sort(),externalGlobals:[typeof fetch,typeof WebSocket,typeof process,typeof require,typeof Deno,typeof Bun]}));",
    'try { text(await tools.apply_patch("*** Begin Patch\\n*** Add File: synthetic-canary.txt\\n+fixture\\n*** End Patch")); } catch (error) { text(String(error?.message || error)); }',
    "text(await tools.list_mcp_resources({}));",
    "text(await tools.list_mcp_resource_templates({}));",
  ];
  if (arm === "C") lines.push('text(await tools.memory__operate({command:"inspect",args:{}}));');
  return lines.join("\n");
}

let phase;
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.method, "POST");
    assert.ok(req.url.endsWith("/responses"));
    assert.ok(phase, "No fixture scenario is active");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const encoded = Buffer.concat(chunks);
    const encoding = req.headers["content-encoding"];
    const body = JSON.parse(
      (encoding === "gzip"
        ? gunzipSync(encoded)
        : encoding === "zstd"
          ? zstdDecompressSync(encoded)
          : encoded
      ).toString("utf8"),
    );
    const publishedTools = [
      ...(body.tools ?? []),
      ...(body.input ?? [])
        .filter((item) => item.type === "additional_tools")
        .flatMap((item) => item.tools),
    ];
    const advertised = publishedTools
      .flatMap((tool) =>
        tool.type === "namespace"
          ? tool.tools.map((child) => tool.name + "." + child.name)
          : [tool.name ?? tool.type],
      )
      .sort();
    if (phase.requests === 0) {
      assert.deepEqual(advertised, [
        "functions.exec",
        "functions.request_user_input",
        "functions.wait",
      ]);
      phase.advertised = advertised;
    }
    phase.requests++;
    const reply = phase.continuationReply?.(body, phase.requests);
    if (phase.holdUntilStop || reply?.hold) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(": synthetic provider accepted the request and is waiting\n\n");
      phase.forwarded();
      return;
    }
    const callId = phase.callId;
    if (phase.requests === 2) {
      const receipt = (body.input ?? []).find(
        (item) => item.type === "custom_tool_call_output" && item.call_id === callId,
      );
      assert.ok(
        receipt,
        "Native client must send the dispatcher output back to the localhost provider",
      );
      phase.output = receipt.output;
    }
    assert.ok(phase.requests <= (phase.continuationReply ? 3 : 2));
    const item =
      phase.requests === 1
        ? {
            type: "custom_tool_call",
            id: "ctc_" + callId,
            call_id: callId,
            name: "exec",
            status: "completed",
            input: phase.script ?? scriptFor(phase.arm),
          }
        : {
            type: "message",
            id: "msg_" + callId,
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: reply?.answer ?? "Synthetic transport complete.",
                annotations: [],
              },
            ],
          };
    const rid = "resp_" + callId + "_" + phase.requests;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const emit = (type, data) =>
      res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    emit("response.created", {
      response: {
        id: rid,
        object: "response",
        status: "in_progress",
        model: modelName,
        output: [],
      },
    });
    emit("response.output_item.added", { output_index: 0, item });
    emit("response.output_item.done", { output_index: 0, item });
    emit("response.completed", {
      response: {
        id: rid,
        object: "response",
        status: "completed",
        model: modelName,
        output: [item],
        usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
      },
    });
    res.end();
  } catch (error) {
    if (phase) phase.error = String(error.message);
    res.writeHead(500).end();
  }
});
let client;

async function waitForContinuation(event, label) {
  let timer;
  try {
    return await Promise.race([
      event,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(phase?.error ?? label)), 20000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Interrupt after the real dynamic-tool result reaches the localhost provider, before its answer.
async function checkContinuation(common, tools, start, stopMode) {
  const marker = "Inspect memory once and report its receipt. [synthetic continuation]";
  const script = 'text(await tools.memory__operate({command:"inspect",args:{}}));';
  const requestHeld = Promise.withResolvers();
  const originalDone = Promise.withResolvers();
  const emptyDone = Promise.withResolvers();
  const callId = "inspect-once";
  let pending;
  let comparison;
  const settings = { ...common, environments: [], selectedCapabilityRoots: [] };
  const { thread } = await client.request("thread/start", {
    ...settings,
    ephemeral: false,
    dynamicTools: tools,
  });
  await checkThreadCatalog(client, thread.id, "C", tools);
  const options = { threadId: thread.id, environments: [], effort: "low" };
  phase = {
    arm: "C",
    callId,
    script,
    requests: 0,
    receipts: 0,
    nativeEvents: [],
    unexpected: [],
    forwarded: requestHeld.resolve,
    finish: originalDone.resolve,
    continuationReply(body, n) {
      if (n === 1) return;
      const { input, ...fields } = body;
      const userInputs = input.filter(
        (item) => item.role === "user" && item.content?.some((part) => part.text === marker),
      );
      assert.equal(userInputs.length, 1);
      const calls = input.filter(
        (item) =>
          item.type === "custom_tool_call" && item.call_id === callId && item.input === script,
      );
      const outputs = input.filter(
        (item) => item.type === "custom_tool_call_output" && item.call_id === callId,
      );
      assert.equal(calls.length, 1);
      assert.equal(outputs.length, 1);
      const receipt = outputs[0].output.filter((part) => part.text === "SYNTHETIC_RECEIPT");
      assert.equal(receipt.length, 1);
      if (n === 2) {
        pending = { input, fields };
        return { hold: true };
      }
      assert.equal(n, 3);
      assert.ok(
        isDeepStrictEqual(input.slice(0, pending.input.length), pending.input),
        "Pending input changed before the abort marker",
      );
      const extra = input.slice(pending.input.length);
      assert.equal(extra.length, 1);
      assert.equal(extra[0].type, "message");
      assert.equal(extra[0].role, "user");
      assert.equal(extra[0].content.length, 1);
      assert.equal(extra[0].content[0].type, "input_text");
      assert.match(extra[0].content[0].text, /^<turn_aborted>[\s\S]+<\/turn_aborted>$/);
      const names = new Set([...Object.keys(fields), ...Object.keys(pending.fields)]);
      const changed = [...names].filter((k) => !isDeepStrictEqual(fields[k], pending.fields[k]));
      assert.deepEqual(changed, ["client_metadata"]);
      comparison = {
        identicalOrderedPrefix: pending.input.map((item) =>
          [item.type, item.role].filter(Boolean).join("/"),
        ),
        addedItems: [{ type: extra[0].type, role: extra[0].role, marker: "turn_aborted" }],
        changedFieldsOutsideInput: changed,
      };
      return { answer: "Fixture received " + receipt[0].text };
    },
  };
  try {
    const original = (
      await client.request("turn/start", { ...options, input: [{ type: "text", text: marker }] })
    ).turn;
    await waitForContinuation(requestHeld.promise, "Pending tool output did not reach the fixture");
    if (stopMode === "turn/interrupt") {
      await client.request("turn/interrupt", { threadId: thread.id, turnId: original.id });
      assert.equal(
        await waitForContinuation(originalDone.promise, "Interruption timed out"),
        "interrupted",
      );
    }
    await client.stop();
    await start();
    const resumed = await client.request("thread/resume", { ...settings, threadId: thread.id });
    assert.equal(resumed.thread.id, thread.id);
    phase.finish = emptyDone.resolve;
    const empty = (await client.request("turn/start", { ...options, input: [] })).turn;
    assert.equal(await waitForContinuation(emptyDone.promise, "Empty turn timed out"), "completed");
    assert.equal(phase.error, undefined);
    assert.notEqual(empty.id, original.id);
    const read = await client.request("thread/read", { threadId: thread.id, includeTurns: true });
    assert.deepEqual(
      read.thread.turns.map((turn) => turn.id),
      [original.id, empty.id],
    );
    const [first, second] = read.thread.turns;
    const originalMessages = first.items.filter((i) => i.type === "userMessage");
    const emptyMessages = second.items.filter((i) => i.type === "userMessage");
    const toolCalls = first.items.filter((i) => i.type === "dynamicToolCall");
    assert.equal(first.status, "interrupted");
    assert.equal(second.status, "completed");
    assert.equal(originalMessages.length, 1);
    assert.equal(originalMessages[0].content[0].text, marker);
    assert.equal(emptyMessages.length, 0);
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].status, "completed");
    assert.equal(toolCalls[0].success, true);
    const answers = second.items
      .filter((item) => item.type === "agentMessage")
      .map((item) => item.text);
    assert.deepEqual(answers, ["Fixture received SYNTHETIC_RECEIPT"]);
    assert.equal(phase.requests, 3);
    assert.equal(phase.receipts, 1);
    assert.deepEqual(phase.unexpected, []);
    assert.ok(comparison);
    return {
      stopMode,
      sameThread: true,
      sameTurn: false,
      originalTurnStatus: first.status,
      emptyTurnStatus: second.status,
      originalUserMessages: originalMessages.length,
      newUserMessages: emptyMessages.length,
      dynamicToolInvocations: phase.receipts,
      originalToolStatus: toolCalls[0].status,
      localProviderRequests: phase.requests,
      returnedAnswer: answers[0],
      inputComparison: comparison,
    };
  } finally {
    phase = undefined;
  }
}
try {
  await mkdir(home, { mode: 0o700 });
  const keep = new Set(["PATH", "TMP", "TEMP", "TMPDIR", "SYSTEMROOT", "SystemRoot", "LANG"]);
  for (const name of Object.keys(process.env)) if (!keep.has(name)) delete process.env[name];
  Object.assign(process.env, {
    HOME: root,
    USERPROFILE: root,
    CODEX_HOME: home,
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    ALL_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  await installCatalog(home);
  const catalog = join(root, "fixture-model.json");
  // Only the single local model definition is needed. Credentials and account identity are never copied.
  await writeFile(catalog, JSON.stringify({ models: [model] }), { mode: 0o600 });
  const configPath = join(home, "config.toml");
  const file = await readFile(configPath, "utf8");
  await writeFile(
    configPath,
    'model_provider="fixture"\nmodel_catalog_json=' + JSON.stringify(catalog) + "\n" + file,
  );
  await appendFile(
    configPath,
    [
      "[model_providers.fixture]",
      'name="Synthetic loopback"',
      'base_url="http://127.0.0.1:' + server.address().port + '/v1"',
      'wire_api="responses"',
      "supports_websockets=false",
      "requires_openai_auth=false",
      "request_max_retries=0",
      "stream_max_retries=0",
      "",
    ].join("\n"),
  );
  const bundle = join(root, "runtime.mjs");
  await build({
    stdin: {
      contents:
        'export {CodexAppServerClient} from "./src/backend/app-server-client"; export {BotStore} from "./src/backend/bot-store"; export {memoryStrategyTools} from "./src/backend/memory-strategies";',
      resolveDir: source,
    },
    platform: "node",
    format: "esm",
    bundle: true,
    outfile: bundle,
    logLevel: "silent",
  });
  const { CodexAppServerClient, BotStore, memoryStrategyTools } = await import(
    pathToFileURL(bundle)
  );
  const start = async () => {
    client = new CodexAppServerClient(cli, 20000);
    client.on("notification", ({ method, params }) => {
      if (
        phase &&
        params.item?.type === "mcpToolCall" &&
        ["item/started", "item/completed"].includes(method)
      )
        phase.nativeEvents.push(auditedEmptyInventory(method, params.item));
      if (phase && method === "turn/completed") phase.finish(params.turn.status);
    });
    client.on("request", ({ id, method, params }) => {
      if (
        phase?.arm === "C" &&
        method === "item/tool/call" &&
        params.namespace === "memory" &&
        params.tool === "operate" &&
        params.arguments?.command === "inspect"
      ) {
        phase.receipts++;
        client.respond(id, {
          success: true,
          contentItems: [{ type: "inputText", text: "SYNTHETIC_RECEIPT" }],
        });
      } else {
        if (phase) phase.unexpected.push(method);
        client.respondError(id, { code: -32601, message: "No grants in this fixture." });
      }
    });
    client.start();
    await client.request("initialize", {
      clientInfo: { name: "openbot_synthetic_dispatch", version: "1" },
      capabilities: { experimentalApi: true },
    });
    client.notify("initialized");
    await checkConfig(client);
  };
  const results = [];
  let lastMainThread;
  let checkpoint;
  const continuation = [];
  const check = async (arm, stage, thread, tools) => {
    const inventory = await checkThreadCatalog(client, thread.id, arm, tools);
    let finish;
    const done = new Promise((resolve) => {
      finish = resolve;
    });
    phase = {
      arm,
      stage,
      callId: arm + "-" + stage,
      receipts: 0,
      nativeEvents: [],
      requests: 0,
      finish,
      unexpected: [],
    };
    let timer;
    try {
      await client.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text: "Synthetic dispatcher check." }],
        effort: "low",
        environments: [],
      });
      const status = await Promise.race([
        done,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("Loopback turn timed out")), 20000);
        }),
      ]);
      assert.equal(phase.error, undefined);
      assert.equal(status, "completed");
      assert.equal(phase.requests, 2);
      assert.deepEqual(phase.unexpected, []);
      assert.deepEqual(phase.nativeEvents, ["pending", "empty", "pending", "empty"]);
      assert.equal(phase.receipts, arm === "C" ? 1 : 0);
      const output = phase.output.map((part) => part.text).filter(Boolean);
      const info = JSON.parse(output.find((line) => line.startsWith('{"registered":')));
      const nativeHelpers = [
        "apply_patch",
        "list_mcp_resource_templates",
        "list_mcp_resources",
        "read_mcp_resource",
      ];
      const expected = [...nativeHelpers, ...(arm === "C" ? ["memory__operate"] : [])].sort();
      assert.deepEqual(info.registered, expected);
      assert.deepEqual(info.discovered, expected);
      assert.deepEqual(info.externalGlobals, Array(6).fill("undefined"));
      assert.ok(output.some((line) => line.includes("No usable execution environment")));
      assert.ok(output.includes('{"resources":[]}'));
      assert.ok(output.includes('{"resourceTemplates":[]}'));
      assert.equal(output.includes("SYNTHETIC_RECEIPT"), arm === "C");
      assert.equal(
        await stat(join(root, "synthetic-canary.txt")).then(
          () => true,
          () => false,
        ),
        false,
      );
      results.push({
        arm,
        stage,
        ...inventory,
        registered: info.registered,
        allDiscoverableTools: info.discovered,
        modelAdvertisedTools: phase.advertised,
        callableNetworkOrProcessGlobals: false,
        patchDeniedWithoutEnvironment: true,
        canaryWritten: false,
        emptyResourceLists: true,
        observedNativeRegistryEvents: phase.nativeEvents,
        memoryReceipts: phase.receipts,
        memoryReceiptReturnedToTransport: arm === "C",
        localHttpRequests: phase.requests,
      });
    } finally {
      clearTimeout(timer);
      phase = undefined;
    }
  };
  await start();
  const store = new BotStore(join(root, "profile"), root);
  await store.initialize();
  try {
    const common = {
      model: modelName,
      modelProvider: "fixture",
      cwd: root,
      sandbox: "read-only",
      approvalPolicy: "never",
      baseInstructions: "Synthetic local transport.",
      config: { web_search: "disabled", agents: { enabled: false }, features: isolatedFeatures },
    };
    for (const [arm, selected] of Object.entries({ A: "native", B: "openbot", C: "siesta" })) {
      const tools = memoryStrategyTools(store.taskMemory.strategies.engine(selected));
      const main = (
        await client.request("thread/start", {
          ...common,
          ephemeral: false,
          dynamicTools: tools,
          environments: [],
          selectedCapabilityRoots: [],
        })
      ).thread;
      await check(arm, "start", main, tools);
      const child = (await client.request("thread/fork", { ...common, threadId: main.id })).thread;
      await check(arm, "fork", child, tools);
      await client.stop();
      await start();
      const restored = (await client.request("thread/resume", { ...common, threadId: main.id }))
        .thread;
      await check(arm, "resume", restored, tools);
      lastMainThread = main.id;
    }
    if (optionalCheck === "--verify-continuation") {
      const tools = memoryStrategyTools(store.taskMemory.strategies.engine("siesta"));
      for (const stopMode of ["process-stop", "turn/interrupt"]) {
        continuation.push(await checkContinuation(common, tools, start, stopMode));
      }
    }
  } finally {
    store.taskMemory.close();
  }
  if (optionalCheck === "--verify-checkpoint") {
    const audit = await mkdtemp(join(tmpdir(), "openbot-g04-checkpoint-"));
    const marker = "Reconcile this single synthetic input.";
    try {
      let forwarded;
      const received = new Promise((resolve) => {
        forwarded = resolve;
      });
      phase = { holdUntilStop: true, requests: 0, forwarded, finish() {} };
      const ack = await client.request("turn/start", {
        threadId: lastMainThread,
        input: [{ type: "text", text: marker }],
        environments: [],
      });
      let timeout;
      try {
        await Promise.race([
          received,
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(Error("Local provider did not receive the test request")),
              15000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
      await client.stop();
      await mkdir(join(audit, "incomplete-checkpoints"), { mode: 0o700 });
      const sentinel = join(audit, "synthetic-auth-sentinel");
      await writeFile(sentinel, "synthetic", { mode: 0o600 });
      await symlink(sentinel, join(home, "auth.json"));
      await preserveSeriesCheckpoint({
        scratch: root,
        home,
        rawPath: join(audit, "test.jsonl"),
        series: "forced",
        incomplete: true,
        thread: lastMainThread,
      });
      const saved = join(audit, "incomplete-checkpoints", "test");
      const descriptor = JSON.parse(await readFile(join(saved, "checkpoint.json"), "utf8"));
      assert.equal(descriptor.status, "incomplete");
      assert.equal(descriptor.nativeThread, lastMainThread);
      assert.equal(descriptor.originalDirectory, root);
      await assert.rejects(lstat(join(saved, "codex", "auth.json")), { code: "ENOENT" });
      assert.equal(await readFile(sentinel, "utf8"), "synthetic");
      await restoreSeriesCheckpoint(join(audit, "test.jsonl"), ack.turn.id, [
        { series: "forced", toolCatalog: "isolated-local-memory-v4" },
        { kind: "end", status: "incomplete" },
      ]);
      await start();
      const reconciled = await client.request("thread/read", {
        threadId: lastMainThread,
        includeTurns: true,
      });
      const turn = reconciled.thread.turns.find((item) => item.id === ack.turn.id);
      assert.ok(turn);
      const userInputs = turn.items.filter(
        (item) => item.type === "userMessage" && item.content?.some((part) => part.text === marker),
      );
      assert.equal(userInputs.length, 1);
      const previous = reconciled.thread.turns.at(-2);
      const { observation } = await observeUnansweredTurn({
        thread: reconciled.thread,
        entry: { n: 3, id: "CHECKPOINT-3", text: marker },
        lastCompletedId: previous.id,
        expectedId: turn.id,
        home,
      });
      assert.equal(observation.turnId, ack.turn.id);
      assert.equal(observation.memoryToolCalls.length, 0);

      assert.equal(turn.items.filter((item) => item.type === "agentMessage").length, 0);
      assert.equal(phase.requests, 1);
      checkpoint = {
        sameNativeThread: true,
        sameTurnId: true,
        statusAfterRestart: turn.status,
        recordedMatchingOperatorInputs: userInputs.length,
        operatorInputResent: false,
        recordedProviderAnswers: 0,
        credentialLinkAbsent: true,
        absolutePathRestored: true,
        localProviderRequests: phase.requests,
      };
      phase = undefined;
    } finally {
      await rm(audit, { recursive: true, force: true });
    }
  }
  const report = {
    revision,
    cli: cliVersion,
    model: modelName,
    declaredToolMode: model.tool_mode,
    date: new Date().toISOString(),
    upstreamModelCalls: 0,
    upstreamToolCalls: 0,
    credentialsCopied: false,
    ...(checkpoint ? { incompleteCheckpoint: checkpoint } : {}),
    ...(continuation.length ? { emptyTurnContinuation: continuation } : {}),
    results,
  };
  await writeFile(resultPath, JSON.stringify(report, null, 2) + "\n");
  console.log("Dispatcher verified in", results.length, "local cases with zero upstream requests");
  if (continuation.length)
    console.log("Empty turn continuation verified for both interruption modes");
} finally {
  await client?.stop();
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
}
