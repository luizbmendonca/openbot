// The probe starts empty local threads, appends one synthetic history item and never starts a model turn.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

export const catalogId = "isolated-local-memory-v4";
export const isolatedFeatures = Object.freeze(
  Object.fromEntries(
    [
      "apps",
      "plugins",
      "remote_plugin",
      "enable_mcp_apps",
      "hooks",
      "shell_tool",
      "unified_exec",
      "view_image",
      "image_generation",
      "browser_use",
      "browser_use_external",
      "in_app_browser",
      "computer_use",
      "in_app_local_automation",
      "multi_agent",
      "multi_agent_v2",
      "skill_search",
      "tool_suggest",
      "goals",
      "code_mode",
      "code_mode_host",
      "standalone_web_search",
    ].map((name) => [name, name === "code_mode_host"]),
  ),
);
export async function installCatalog(home) {
  await writeFile(
    join(home, "config.toml"),
    [
      'web_search = "disabled"',
      "[agents]",
      "enabled = false",
      "[features]",
      ...Object.entries(isolatedFeatures).map(([name, value]) => name + " = " + value),
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
}
// A Code Mode client can list the empty internal registry even with zero MCP servers.
export function auditedEmptyInventory(method, item) {
  if (
    item?.type !== "mcpToolCall" ||
    item.server !== "codex" ||
    !Object.hasOwn({ list_mcp_resources: true, list_mcp_resource_templates: true }, item.tool) ||
    !item.arguments ||
    Array.isArray(item.arguments) ||
    typeof item.arguments !== "object" ||
    Object.keys(item.arguments).length
  )
    return null;
  if (method === "item/started" && item.status === "inProgress" && !item.result && !item.error)
    return "pending";
  if (method !== "item/completed" || item.status !== "completed" || item.error || !item.result)
    return null;
  const { content } = item.result;
  if (
    Object.entries(item.result).some(([k, v]) => k !== "content" && v != null) ||
    !Array.isArray(content) ||
    content.length !== 1
  )
    return null;
  const [part] = content;
  if (
    !part ||
    part.type !== "text" ||
    typeof part.text !== "string" ||
    Object.keys(part).some((k) => k !== "type" && k !== "text")
  )
    return null;
  try {
    const value = JSON.parse(part.text);
    const field = item.tool === "list_mcp_resources" ? "resources" : "resourceTemplates";
    return value &&
      Object.keys(value).length === 1 &&
      Array.isArray(value[field]) &&
      value[field].length === 0
      ? "empty"
      : null;
  } catch {
    return null;
  }
}
export function checkDynamic(arm, tools) {
  const actions = tools.flatMap((spec) =>
    spec.type === "namespace" ? spec.tools.map((tool) => spec.name + "." + tool.name) : [spec.name],
  );
  assert.deepEqual(actions, arm === "C" ? ["memory.operate"] : []);
  return actions;
}
export async function checkConfig(client) {
  const { config } = await client.request("config/read", { includeLayers: false });
  assert.equal(config.web_search, "disabled");
  for (const [k, value] of Object.entries(isolatedFeatures))
    assert.equal(config.features?.[k], value, k);
  assert.equal(config.agents?.enabled, false);
  assert.deepEqual(Object.keys(config.mcp_servers ?? {}), []);
}
export async function checkThreadCatalog(client, threadId, arm, tools) {
  const actions = checkDynamic(arm, tools);
  await client.request("thread/settings/update", { threadId, environments: [] });
  let cursor;
  let servers = 0,
    count = 0;
  do {
    const page = await client.request("mcpServerStatus/list", {
      threadId,
      detail: "toolsAndAuthOnly",
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    for (const server of page.data) {
      servers++;
      count += Object.keys(server.tools ?? {}).length;
    }
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(servers, 0, "External MCP server exposed; benchmark stopped before next turn");
  assert.equal(count, 0, "External MCP tool exposed");
  return { catalogId, mcpServers: servers, mcpTools: count, declaredDynamicTools: actions };
}

async function confirmPersistedTools(thread, arm) {
  assert.ok(thread.path);
  for (let retry = 0; retry < 25; retry++) {
    let file;
    try {
      file = await open(thread.path, "r");
      const first = Buffer.alloc(65536);
      const { bytesRead } = await file.read(first, 0, first.length, 0);
      const line = first.subarray(0, bytesRead).toString("utf8").split("\n")[0];
      if (line) {
        const row = JSON.parse(line);
        assert.equal(row.type, "session_meta");
        assert.equal(row.payload.id, thread.id);
        return checkDynamic(arm, row.payload.dynamic_tools ?? []);
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    } finally {
      await file?.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw Error("No persisted native catalog found for synthetic thread");
}

async function preflight(destination, useSession) {
  const scratch = await mkdtemp(join(tmpdir(), "openbot-catalog-"));
  const home = join(scratch, "codex");
  const cli = process.env.OPENBOT_CODEX_PATH || "codex";
  const previous = process.env.CODEX_HOME;
  let client;
  try {
    await mkdir(home, { mode: 0o700 });
    await installCatalog(home);
    if (useSession)
      await symlink(
        join(previous || join(homedir(), ".codex"), "auth.json"),
        join(home, "auth.json"),
      );
    process.env.CODEX_HOME = home;
    const bundle = join(scratch, "runtime.mjs");
    await build({
      stdin: {
        contents:
          'export {CodexAppServerClient} from "./src/backend/app-server-client"; export {BotStore} from "./src/backend/bot-store"; export {memoryStrategyTools} from "./src/backend/memory-strategies";',
        resolveDir: process.cwd(),
      },
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: bundle,
      logLevel: "silent",
    });
    const { CodexAppServerClient, BotStore, memoryStrategyTools } = await import(
      pathToFileURL(bundle)
    );
    const initialize = async () => {
      client = new CodexAppServerClient(cli, 20000);
      client.start();
      await client.request("initialize", {
        clientInfo: { name: "openbot_catalog_preflight", version: "1" },
        capabilities: { experimentalApi: true },
      });
      client.notify("initialized");
      await checkConfig(client);
    };
    const results = [];
    await initialize();
    const store = new BotStore(join(scratch, "profile"), scratch);
    await store.initialize();
    try {
      for (const [arm, strategy] of Object.entries({ A: "native", B: "openbot", C: "siesta" })) {
        const tools = memoryStrategyTools(store.taskMemory.strategies.engine(strategy));
        const common = {
          model: "gpt-5.6-luna",
          modelProvider: "openai",
          cwd: scratch,
          sandbox: "read-only",
          approvalPolicy: "never",
          config: {
            agents: { enabled: false },
            features: isolatedFeatures,
            web_search: "disabled",
          },
        };
        const started = await client.request("thread/start", {
          ...common,
          ephemeral: false,
          dynamicTools: tools,
          environments: [],
          selectedCapabilityRoots: [],
        });
        const id = started.thread.id;
        const check = async (phase, threadId) =>
          results.push({ arm, phase, ...(await checkThreadCatalog(client, threadId, arm, tools)) });

        await client.request("thread/inject_items", {
          threadId: id,
          items: [
            {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: "Fixture local sem destino externo." }],
            },
          ],
        });
        await check("start", id);
        results.at(-1).persistedDynamicTools = await confirmPersistedTools(started.thread, arm);
        const fork = await client.request("thread/fork", { ...common, threadId: id });
        await check("fork", fork.thread.id);
        results.at(-1).persistedDynamicTools = await confirmPersistedTools(fork.thread, arm);
        await client.stop();
        await initialize();
        const resumed = await client.request("thread/resume", { ...common, threadId: id });
        await check("resume-after-process-restart", resumed.thread.id);
        results.at(-1).persistedDynamicTools = await confirmPersistedTools(resumed.thread, arm);
      }
    } finally {
      store.taskMemory.close();
    }
    const report = {
      catalogId,
      cli: execFileSync(cli, ["--version"], { encoding: "utf8" }).trim(),
      testedAt: new Date().toISOString(),
      revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      modelTurns: 0,
      toolInvocations: 0,
      usesAuthorizedSession: useSession,
      webSearch: "disabled",
      disabledFeatures: Object.keys(isolatedFeatures).filter((k) => !isolatedFeatures[k]),
      codeModeHost: true,
      agentsEnabled: false,
      turnEnvironments: [],
      results,
    };
    await writeFile(resolve(destination), JSON.stringify(report, null, 2) + "\n");
    console.log("Catalog coverage", results.length, "checks, no model turns");
  } finally {
    await client?.stop();
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    await rm(scratch, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.ok(process.argv[2], "Pass a report filename");
  await preflight(process.argv[2], process.argv[3] === "--with-session");
}
