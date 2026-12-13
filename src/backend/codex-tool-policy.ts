import { createHash } from "node:crypto";
import type { AgentClient } from "./agent-client";
import { AppServerError } from "./app-server-client";
import { isRecord } from "./protocol";

export const COMPUTER_USE_PLUGIN = "computer-use@openai-bundled";

// OpenBot supplies its own browser, agent messaging, skills and selected memory tools.
// The desktop consent still covers native command, filesystem and network access.
const webSearch = "disabled";
const disabledFeatures = [
  "apps",
  "enable_mcp_apps",
  "code_mode",
  "goals",
  "image_generation",
  "in_app_browser",
  "in_app_local_automation",
  "tool_suggest",
  "skill_search",
  "remote_plugin",
  "hooks",
  "browser_use",
  "browser_use_external",
  "multi_agent",
  "multi_agent_v2",
];
// Some Codex models present dynamic tools only through a local JavaScript dispatcher.
// Keep that transport available while the host continues to own delegation and tool grants.
// Leave local plugin metadata discoverable for setup. Thread configuration below
// disables the execution of plugins unless Computer Use is installed and permitted.
export const desktopCodexArgs = [
  "-c",
  `web_search="${webSearch}"`,
  "-c",
  "agents.enabled=false",
  "--enable",
  "code_mode_host",
  ...[...disabledFeatures, "computer_use"].flatMap((feature) => ["--disable", feature]),
];

async function catalogRequest(client: AgentClient, method: string, params: unknown) {
  try {
    return await client.request<unknown>(method, params);
  } catch (error) {
    if (error instanceof AppServerError && error.code === -32601)
      throw Error(
        `This Codex CLI does not support ${method}. Update the Codex CLI to verify conversation tools, then retry.`,
        { cause: error },
      );
    throw error;
  }
}

export function codexToolSignature(dynamicTools: unknown, allowComputerUse: boolean) {
  return createHash("sha256")
    .update(JSON.stringify([4, disabledFeatures, webSearch, dynamicTools, allowComputerUse]))
    .digest("hex");
}

export async function desktopCodexConfig(
  client: AgentClient,
  cwd: string,
  allowComputerUse: boolean,
) {
  const result = await catalogRequest(client, "config/read", { cwd, includeLayers: false });
  if (!isRecord(result) || !isRecord(result.config))
    throw Error(
      "Codex did not report its effective configuration. The conversation cannot be started.",
    );
  const config = result.config;
  const mcp = isRecord(config.mcp_servers) ? Object.keys(config.mcp_servers) : [];
  const plugins = new Set(isRecord(config.plugins) ? Object.keys(config.plugins) : []);
  if (allowComputerUse) {
    const local = await catalogRequest(client, "plugin/list", {
      cwds: [cwd],
      marketplaceKinds: ["local"],
      forceRefetch: false,
    });
    if (!isRecord(local) || !Array.isArray(local.marketplaces))
      throw Error("Codex did not verify its local plugin catalog.");
    let found = false;
    for (const marketplace of local.marketplaces) {
      if (!isRecord(marketplace) || !Array.isArray(marketplace.plugins)) continue;
      for (const plugin of marketplace.plugins) {
        if (!isRecord(plugin) || typeof plugin.id !== "string") continue;
        plugins.add(plugin.id);
        if (
          plugin.id === COMPUTER_USE_PLUGIN &&
          plugin.installed === true &&
          plugin.enabled === true
        )
          found = true;
      }
    }
    allowComputerUse = found;
  }
  const features = Object.fromEntries(disabledFeatures.map((name) => [name, false]));
  // Map overrides merge with lower-priority configuration. Mask each named server,
  // including entries discovered for this workspace, before the thread opens.
  return {
    web_search: webSearch,
    agents: { enabled: false },
    features: {
      ...features,
      code_mode_host: true,
      plugins: allowComputerUse,
      computer_use: allowComputerUse,
    },
    mcp_servers: Object.fromEntries(mcp.map((name) => [name, { enabled: false }])),
    plugins: Object.fromEntries(
      [...plugins].map((id) => [id, { enabled: id === COMPUTER_USE_PLUGIN && allowComputerUse }]),
    ),
  };
}

export async function verifyCodexTools(
  client: AgentClient,
  threadId: string,
  allowComputerUse: boolean,
) {
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const result = await catalogRequest(client, "mcpServerStatus/list", {
      threadId,
      detail: "full",
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    if (!isRecord(result) || !Array.isArray(result.data))
      throw Error("Codex did not verify the thread's MCP catalog.");
    for (const server of result.data) {
      if (!isRecord(server)) throw Error("Codex returned an invalid tool catalog.");
      if (
        server.runtimeStatus === "disabled" &&
        isRecord(server.tools) &&
        !Object.keys(server.tools).length &&
        Array.isArray(server.resources) &&
        !server.resources.length &&
        Array.isArray(server.resourceTemplates) &&
        !server.resourceTemplates.length
      )
        continue;
      if (
        allowComputerUse &&
        server.pluginId === COMPUTER_USE_PLUGIN &&
        server.name === "computer-use"
      )
        continue;
      throw Error(
        "Codex offered a tool outside this conversation's permissions. No turn was started.",
      );
    }
    if (
      result.nextCursor != null &&
      (typeof result.nextCursor !== "string" || seen.has(result.nextCursor))
    )
      throw Error("Codex returned an incomplete MCP catalog.");
    cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
    if (cursor) seen.add(cursor);
  } while (cursor);
}
