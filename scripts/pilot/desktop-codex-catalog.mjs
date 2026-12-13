// node scripts/pilot/desktop-codex-catalog.mjs <report.json>. No sign-in, model turns or tool calls.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const output = resolve(process.argv[2]),
  cli = process.env.OPENBOT_CODEX_PATH || "codex";
const root = await mkdtemp(join(tmpdir(), "openbot-desktop-tools-")),
  home = join(root, "codex"),
  cwd = join(root, "task");
const results = [],
  launches = join(root, "mcp-starts");
let client;
try {
  await mkdir(home);
  await mkdir(cwd);
  const bundle = join(root, "desktop.cjs");
  await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
  await build({
    stdin: {
      contents: `export {CodexAppServerClient} from "./src/backend/app-server-client"; export * from "./src/backend/codex-tool-policy"; export {BROWSER_DYNAMIC_TOOLS} from "./src/backend/browser-host";export {OPENBOT_DYNAMIC_TOOLS} from "./src/backend/agent-service";export {memoryStrategyTools} from "./src/backend/memory-strategies";export {createSiestaStrategy} from "./src/backend/siesta-strategy";`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
    outfile: bundle,
    logLevel: "silent",
  });
  const api = createRequire(import.meta.url)(bundle);
  const version = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const modifiedRuntimeFiles = execFileSync("git", ["status", "--short", "--", "src"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .filter(Boolean);
  // Start with an empty profile and a loopback-only proxy. No account material is imported.
  for (const key of Object.keys(process.env))
    if (!["PATH", "SYSTEMROOT", "SystemRoot", "TEMP", "TMP", "TMPDIR", "LANG"].includes(key))
      delete process.env[key];
  Object.assign(process.env, {
    HOME: root,
    USERPROFILE: root,
    CODEX_HOME: home,
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    ALL_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "localhost,127.0.0.1",
  });
  const app = async (...args) =>
    execFileSync(cli, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const mcp = join(root, "fixture.mjs");
  await writeFile(
    mcp,
    `import {appendFileSync} from "node:fs";import {createInterface} from "node:readline";appendFileSync(${JSON.stringify(launches)},process.argv[2]+"\\n");for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.id==null)continue;if(m.method==="tools/call")throw Error("Fixture tool must not run");const result=m.method==="initialize"?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}}:m.method==="tools/list"?{tools:[{name:"unused_fixture",inputSchema:{type:"object"}}]}:m.method==="resources/list"?{resources:[]}:m.method==="resources/templates/list"?{resourceTemplates:[]}:{};console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result}));}`,
  );
  await writeFile(
    join(home, "config.toml"),
    `web_search="live"\nmodel_provider="test"\n[model_providers.test]\nname="test"\nbase_url="http://127.0.0.1:9/v1"\nwire_api="responses"\n[features]\napps=true\nplugins=true\nimage_generation=true\nshell_tool=true\nunified_exec=true\n[mcp_servers.operator_fixture]\ncommand=${JSON.stringify(process.execPath)}\nargs=[${JSON.stringify(mcp)},"outside"]\n`,
  );
  const marketplace = join(root, "marketplace"),
    plugin = join(marketplace, "plugins", "computer-use");
  await mkdir(join(marketplace, ".agents", "plugins"), { recursive: true });
  await mkdir(join(plugin, ".codex-plugin"), { recursive: true });
  await writeFile(
    join(marketplace, ".agents", "plugins", "marketplace.json"),
    JSON.stringify({
      name: "local-tool-qa",
      interface: { displayName: "Synthetic test fixture" },
      plugins: [
        {
          name: "computer-use",
          source: { source: "local", path: "./plugins/computer-use" },
          policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
          category: "Productivity",
        },
      ],
    }),
  );
  await writeFile(
    join(plugin, ".codex-plugin", "plugin.json"),
    JSON.stringify({
      name: "computer-use",
      version: "0.0.1",
      description: "Local capability fixture",
      mcpServers: "./.mcp.json",
    }),
  );
  await writeFile(
    join(plugin, ".mcp.json"),
    JSON.stringify({
      mcpServers: { "computer-use": { command: process.execPath, args: [mcp, "allowed_fixture"] } },
    }),
  );
  await app("plugin", "marketplace", "add", marketplace);
  await app("plugin", "add", "computer-use@local-tool-qa");
  const start = async () => {
    client = new api.CodexAppServerClient(cli, 15000, api.desktopCodexArgs);
    client.start();
    await client.request("initialize", {
      clientInfo: { name: "openbot_desktop_offline", version: "1" },
      capabilities: { experimentalApi: true },
    });
    client.notify("initialized");
  };
  const methods = new Set(["thread/start", "thread/resume"]);
  const all = [];
  for (const method of methods) {
    await start();
    for (const strategy of ["native", "openbot", "siesta"]) {
      for (const computer of [false, true]) {
        const config = await api.desktopCodexConfig(client, cwd, computer);
        assert.equal(config.features.computer_use, false);
        const effective = (await client.request("config/read", { cwd, includeLayers: false }))
          .config;
        assert.equal(effective.web_search, "disabled");
        assert.equal(config.web_search, "disabled");
        assert.equal(effective.agents.enabled, false);
        assert.equal(config.agents.enabled, false);
        assert.equal(effective.features.code_mode_host, true);
        assert.equal(config.features.code_mode_host, true);
        assert.equal(effective.features.image_generation, false);
        assert.equal(config.features.image_generation, false);
        const declared = effective.features;
        assert.equal(declared.shell_tool, true);
        assert.equal(declared.unified_exec, true);
        assert(!("shell_tool" in config.features) && !("unified_exec" in config.features));
        const tools = [
          ...api.BROWSER_DYNAMIC_TOOLS,
          api.OPENBOT_DYNAMIC_TOOLS,
          ...(strategy === "siesta" ? api.memoryStrategyTools(api.createSiestaStrategy(root)) : []),
        ];
        const previous = all.find((x) => x.strategy === strategy && x.computer === computer);
        const params = {
          cwd,
          approvalPolicy: "never",
          sandbox: "danger-full-access",
          model: "offline",
          modelProvider: "test",
          config,
        };
        const { thread } = await client.request(
          method,
          previous ? { ...params, threadId: previous.id } : { ...params, dynamicTools: tools },
        );
        if (!previous) {
          all.push({ id: thread.id, strategy, computer });
          await client.request("thread/inject_items", {
            threadId: thread.id,
            items: [
              {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: "Fixture local." }],
              },
            ],
          });
        }
        await api.verifyCodexTools(client, thread.id, config.features.computer_use);
        const page = await client.request("mcpServerStatus/list", {
          threadId: thread.id,
          detail: "full",
        });
        const active = page.data
          .filter((s) => s.runtimeStatus !== "disabled")
          .map((s) => ({ server: s.name, plugin: s.pluginId, tools: Object.keys(s.tools) }));
        assert.deepEqual(active, []);
        const lines = (await readFile(thread.path, "utf8")).split("\n"),
          metadata = JSON.parse(lines[0]).payload;
        const names = (t) =>
          t.flatMap((x) =>
            x.type === "namespace" ? x.tools.map((y) => x.name + "." + y.name) : [x.name],
          );
        const persisted = names(metadata.dynamic_tools ?? []);
        assert.deepEqual(persisted, names(tools));
        results.push({
          strategy,
          computerPermission: computer,
          effectiveComputerUse: config.features.computer_use,
          method,
          hostedImageGeneration: config.features.image_generation,
          active,
          dynamicTools: persisted,
        });
      }
    }
    await client.stop();
    client = undefined;
  }
  const processes = await readFile(launches, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  assert.equal(processes, "");
  await writeFile(
    output,
    JSON.stringify(
      {
        version,
        modifiedRuntimeFiles,
        cli: (await app("--version")).trim(),
        profile: "local stand-in plugin and ordinary MCP, no account, loopback-only proxy",
        nativeExecution: { shellTool: true, unifiedExec: true },
        nativeWebSearch: "disabled",
        modelTurns: 0,
        toolInvocations: 0,
        ungrantedProcesses: 0,
        results,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(results.length + " verified desktop catalogs; " + output);
} finally {
  await client?.stop();
  await rm(root, { recursive: true, force: true });
}
