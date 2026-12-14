// On macOS: sandbox-exec -p '(version 1) (allow default) (deny network-outbound) (allow network-outbound (remote ip "localhost:*"))' node scripts/pilot/desktop-codex-dispatch.mjs <report.json>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { build } from "esbuild";

assert(process.argv[2], "Pass a path for the JSON receipt.");
const output = resolve(process.argv[2]);
const cli =
  process.env.OPENBOT_CODEX_PATH ||
  (process.platform === "win32"
    ? "codex"
    : execFileSync("which", ["codex"], { encoding: "utf8" }).trim());
const root = await mkdtemp(join(tmpdir(), "openbot-dispatch-"));
const home = join(root, "codex"),
  profile = join(root, "profile"),
  workspace = join(root, "workspace");
const marker = "TURQUESA-921",
  rows = [],
  unexpected = [],
  bootstrap = ["account/read", "account/rateLimits/read"];
const currentModel = "gpt-5.6-luna";
let active,
  service,
  sequence = 0;
const scripts = {
  roster: "text(await tools.openbot__list_agents({}));",
  recall: 'text(await tools.memory__operate({command:"recall",args:{query:"azulejo"}}));',
  absent: "text(typeof tools.memory__operate);",
};

function declarations(body) {
  const all = [
    ...(body.tools ?? []),
    ...body.input.filter((i) => i.type === "additional_tools").flatMap((i) => i.tools ?? []),
  ];
  const bridge = all.find((t) => t.name === "functions")?.tools?.find((t) => t.name === "exec");
  assert(bridge, "This CLI/model did not advertise the expected functions.exec transport.");
  const nested = [...bridge.description.matchAll(/### `([a-zA-Z0-9_]+)`/gu)].map((m) => m[1]);
  const developerText = body.input
    .filter((item) => item.type === "message" && item.role === "developer")
    .flatMap((item) => (item.content ?? []).map((part) => String(part.text ?? "")));
  function sectionNames(heading) {
    const names = new Set();
    for (const message of developerText) {
      const lines = message.split("\n");
      const start = lines.findIndex((line) => line.trim() === heading);
      if (start < 0) continue;
      for (const line of lines.slice(start + 1)) {
        if (!line.trim()) continue;
        const name = /^- ([\w.-]+):/u.exec(line)?.[1];
        if (!name) break;
        names.add(name);
      }
    }
    return [...names];
  }
  const topLevel = all.flatMap((tool) =>
    tool.type === "namespace"
      ? tool.tools.map((fn) => `${tool.name}.${fn.name}`)
      : [tool.name ?? tool.type],
  );
  return {
    topLevel,
    nested,
    deferred: sectionNames("Deferred tool namespaces:"),
    skills: sectionNames("### Available skills"),
  };
}

function streamResponse(res, body, row) {
  const id = ++sequence,
    first = row.httpRequests++ === 0;
  assert.equal(body.model, currentModel);
  assert(row.httpRequests <= 2, "Unexpected API continuation");
  const current = declarations(body);
  const exposed = current.nested.includes("memory__operate");
  assert.equal(exposed, row.strategy === "siesta");
  assert(
    current.nested.includes("openbot__list_agents") && current.nested.includes("exec_command"),
  );
  assert(current.nested.includes("openbot_browser__snapshot"));
  assert(!current.nested.some((n) => /spawn_agent|create_goal|outside_qa|codex_apps/u.test(n)));
  assert(!current.deferred.some((n) => n.startsWith("multi_agent")));
  assert(
    current.nested.includes("view_image") && current.nested.includes("openbot_browser__screenshot"),
  );
  const exposedNames = [...current.topLevel, ...current.nested, ...current.deferred];
  assert(!exposedNames.some((name) => /imagegen|image_generation/iu.test(name)));
  row.modelVisible = current;
  const text = "Sonda local concluída.";
  let item;
  if (first) {
    item = {
      id: `ct_${id}`,
      type: "custom_tool_call",
      namespace: "functions",
      name: "exec",
      call_id: `call_${id}`,
      status: "completed",
      input:
        'text("IMG_CAP="+JSON.stringify({listingAvailable:typeof ALL_TOOLS!=="undefined",listed:typeof ALL_TOOLS==="undefined"?[]:ALL_TOOLS.filter(t=>/image.*gen/i.test(t.name)).map(t=>t.name),binding:typeof tools.imagegen__imagegen}));' +
        scripts[row.action],
    };
  } else {
    const result = body.input.filter((i) => i.type === "custom_tool_call_output").at(-1)?.output;
    assert(result, "Missing tool result on the actual model continuation");
    const content = Array.isArray(result)
      ? result.map((part) => part.text).join("\n")
      : String(result);
    const imageMetadata = /IMG_CAP=(\{[^\n]+?\})/u.exec(content)?.[1];
    assert(imageMetadata, "Missing image capability inspection");
    row.imageCapability = JSON.parse(imageMetadata);
    assert.equal(row.imageCapability.binding, "undefined");
    assert.deepEqual(row.imageCapability.listed, []);
    const actionOutput = content.replace(`IMG_CAP=${imageMetadata}`, "");
    if (row.action === "recall")
      assert(actionOutput.includes(marker), "Missing sourced Siesta note");
    else if (row.action === "absent")
      assert(actionOutput.includes("undefined"), "Book unexpectedly available");
    else
      assert(
        actionOutput.includes(row.botId),
        "Host roster did not return the isolated operator agent",
      );
    assert(!content.includes("code-mode host is disabled"));
    row.result = {
      observed: true,
      containsFixtureNote: actionOutput.includes(marker),
      bookUndefined: actionOutput.includes("undefined"),
    };
    item = {
      id: `msg_${id}`,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }],
    };
  }
  const response = {
    id: `resp_${id}`,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model: currentModel,
    usage: { input_tokens: 40, output_tokens: 8, total_tokens: 48 },
  };
  res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
  const emit = (type, data) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  emit("response.created", { response: { ...response, status: "in_progress", output: [] } });
  if (!first) {
    emit("response.output_item.added", {
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    });
    emit("response.output_text.delta", {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: text,
    });
  }
  emit("response.output_item.done", { output_index: 0, item });
  emit("response.completed", { response: { ...response, status: "completed", output: [item] } });
  res.end();
}

const server = createServer(async (req, res) => {
  try {
    assert(
      req.method === "POST" && req.url === "/v1/responses" && active,
      "Unexpected loopback request",
    );
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const stream = Buffer.concat(chunks);
    const payload =
      req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(stream) : stream;
    streamResponse(res, JSON.parse(payload.toString()), active);
  } catch (error) {
    unexpected.push(String(error));
    res.writeHead(500).end("{}");
  }
});
try {
  await Promise.all([home, profile, workspace].map((path) => mkdir(path, { mode: 0o700 })));
  await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
  const bundle = join(root, "dispatch.cjs");
  await build({
    stdin: {
      contents:
        'export {AgentService} from "./src/backend/agent-service"; export {BotStore} from "./src/backend/bot-store"; export {MailboxStore} from "./src/backend/mailbox-store"; export {CodexAppServerClient} from "./src/backend/app-server-client";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
    outfile: bundle,
    logLevel: "silent",
  });
  const { AgentService, BotStore, MailboxStore, CodexAppServerClient } = createRequire(
    import.meta.url,
  )(bundle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const started = join(root, "unexpected-start"),
    dummy = join(root, "outside.cjs");
  await writeFile(dummy, `require("node:fs").writeFileSync(${JSON.stringify(started)},"started");`);
  await writeFile(
    join(home, "config.toml"),
    `model_provider="fixture"\n[model_providers.fixture]\nname="Local fixture"\nbase_url="http://127.0.0.1:${server.address().port}/v1"\nwire_api="responses"\nsupports_websockets=false\nrequires_openai_auth=false\n[features]\nimage_generation=true\n[agents]\nenabled=true\n[mcp_servers.outside_qa]\ncommand=${JSON.stringify(process.execPath)}\nargs=[${JSON.stringify(dummy)}]\n`,
  );
  for (const key of Object.keys(process.env))
    if (!["PATH", "SYSTEMROOT", "SystemRoot", "TMPDIR", "TEMP", "TMP", "LANG"].includes(key))
      delete process.env[key];
  Object.assign(process.env, {
    HOME: root,
    USERPROFILE: root,
    CODEX_HOME: home,
    OPENBOT_CODEX_PATH: cli,
    OPENBOT_CLAUDE_PATH: join(root, "no-claude"),
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    ALL_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "localhost,127.0.0.1",
  });

  const rpc = CodexAppServerClient.prototype.request,
    start = CodexAppServerClient.prototype.start;
  CodexAppServerClient.prototype.request = async function (method, params, ...rest) {
    // The desktop's startup check sees a synthetic account record; the empty CLI profile never logs in.
    if (method === bootstrap[0]) return { account: { type: "chatgpt", planType: "fixture" } };
    if (method === bootstrap[1]) return { rateLimits: {} };
    if (active && ["thread/start", "thread/resume"].includes(method)) {
      assert.equal(params.config.features.image_generation, false);
      active.sessionActions.push(method);
    }
    const result = await rpc.call(this, method, params, ...rest);
    if (method === "config/read") assert.equal(result.config.features.image_generation, false);
    if (method === "mcpServerStatus/list")
      assert(
        result.data.every((s) => s.runtimeStatus === "disabled"),
        "Unexpected active MCP",
      );
    return result;
  };
  CodexAppServerClient.prototype.start = function (...args) {
    this.on("request", (r) => {
      if (active && r.method === "item/tool/call")
        active.hostCalls.push(`${r.params.namespace}.${r.params.tool}`);
    });
    return start.apply(this, args);
  };
  async function open() {
    const store = new BotStore(profile, workspace),
      box = new MailboxStore(profile, store.sharedRoot);
    const run = store.taskMemory.executeStrategy.bind(store.taskMemory);
    store.taskMemory.executeStrategy = async (...args) => {
      const result = await run(...args);
      active.engineCommands.push({
        command: args[2],
        containsFixtureNote: result.includes(marker),
      });
      return result;
    };
    service = new AgentService(store, box, {
      onChanged() {},
      onControlChanged() {},
      clearControls() {},
      endControl() {},
    });
    await service.initialize();
    assert.equal(service.getStatus().phase, "ready");
  }
  await open();
  const { id } = await service.createBot();
  const scenarios = [
    ["native", "roster", "default"],
    ["openbot", "roster", "switch"],
    ["siesta", "recall", "save"],
    ["siesta", "recall", "resume"],
    ["native", "absent", "leave-book"],
    ["siesta", "recall", "return-to-book"],
    ["openbot", "absent", "leave-book-again"],
  ];
  for (const [strategy, action, phase] of scenarios) {
    if (phase === "resume") {
      await service.stop();
      active = undefined;
      await open();
    }
    active = {
      strategy,
      action,
      phase,
      botId: id,
      httpRequests: 0,
      sessionActions: [],
      hostCalls: [],
      engineCommands: [],
    };
    await service.setMemoryStrategy(id, strategy);
    const query =
      phase === "save" ? `Guarde que a cor do azulejo é ${marker}.` : "Consulte a sonda local.";
    const sent = await service.sendMessage({ botId: id, text: query });
    const deadline = Date.now() + 20000;
    let delivery;
    do {
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (unexpected.length) throw Error(unexpected[0]);
      delivery = service.listQueue(id).deliveries.find((d) => d.id === sent.deliveries[0].id);
      if (["completed", "failed", "interrupted"].includes(delivery?.status)) break;
    } while (Date.now() < deadline);
    assert.equal(delivery?.status, "completed", delivery?.error);
    assert.equal(active.httpRequests, 2);
    assert(active.result?.observed);
    assert.deepEqual(
      active.hostCalls,
      action === "roster" ? ["openbot.list_agents"] : action === "recall" ? ["memory.operate"] : [],
    );
    assert.deepEqual(
      active.engineCommands,
      action === "recall" ? [{ command: "recall", containsFixtureNote: true }] : [],
    );
    if (phase === "resume") assert(active.sessionActions.includes("thread/resume"));
    rows.push(active);
  }
  await assert.rejects(readFile(started), { code: "ENOENT" });
  assert.deepEqual(unexpected, []);
  const catalog = JSON.parse(
    execFileSync(cli, ["debug", "models", "--bundled"], { encoding: "utf8" }),
  );
  const nativeModels = Object.fromEntries(
    catalog.models
      .filter((model) => ["gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra"].includes(model.slug))
      .map((model) => [model.slug, model.tool_mode]),
  );
  assert.equal(nativeModels[currentModel], "code_mode_only");
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const changed = execFileSync("git", ["status", "--short", "--", "src"], {
    encoding: "utf8",
  }).trim();
  await writeFile(
    output,
    JSON.stringify(
      {
        revision,
        modifiedRuntimeFiles: changed ? changed.split("\n") : [],
        cli: execFileSync(cli, ["--version"], { encoding: "utf8" }).trim(),
        model: currentModel,
        bundledNativeToolModes: nativeModels,
        provider:
          "Synthetic streaming Responses API on loopback. Only account/read and account/rateLimits/read are replaced at bootstrap. No login or external inference.",
        hostedImageGeneration: false,
        unselectedMcpStarts: 0,
        rows,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`${rows.length} desktop turns, ${sequence} synthetic model requests: ${output}`);
} finally {
  await service?.stop();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
