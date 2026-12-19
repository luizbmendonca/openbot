import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { isRecord } from "../../protocol";
import { redactText } from "../redact";
import { isUnsafeName, parseJsonc, type RawEntry, serverBlock } from "./readers";

/** A plugin file larger than this is not read. */
export const MAX_PLUGIN_FILE_BYTES = 1024 * 1024;

/** The scope of the entries a Claude Code plugin brings: "plugin:<id>". */
export function pluginScope(id: string): string {
  return `plugin:${id}`;
}

/** Where Claude Code records its installed plugins, relative to the home folder. */
export const INSTALLED_PLUGINS = join(".claude", "plugins", "installed_plugins.json");
const SETTINGS = join(".claude", "settings.json");
const PLUGIN_ROOT = /\$\{CLAUDE_PLUGIN_ROOT\}/g;

type JsonRead =
  | { status: "missing" }
  | { status: "unreadable"; why: string }
  | { status: "ok"; json: unknown };

async function readJson(path: string): Promise<JsonRead> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return { status: "unreadable", why: "it is not a file" };
    if (info.size > MAX_PLUGIN_FILE_BYTES) return { status: "unreadable", why: "it is too large" };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { status: "missing" };
    return { status: "unreadable", why: "Bastion is not allowed to read it" };
  }
  try {
    return { status: "ok", json: parseJsonc(await readFile(path, "utf8")) };
  } catch {
    // The parser's message may quote the file: it is never shown.
    return { status: "unreadable", why: "it is not valid JSON" };
  }
}

/**
 * The real path of `path` when it is inside `root` (links resolved on both sides, so a home folder
 * reached through a link, like macOS's /var → /private/var, still holds its files), else null.
 */
async function inside(path: string, root: string): Promise<string | null> {
  try {
    const real = await realpath(path);
    const realRoot = await realpath(root);
    return real === realRoot || real.startsWith(withSep(realRoot)) ? real : null;
  } catch {
    return null;
  }
}

function withSep(folder: string): string {
  return folder.endsWith(sep) ? folder : `${folder}${sep}`;
}

function explanation(
  server: string,
  scope: string,
  reason: string,
  plugin?: RawEntry["plugin"],
): RawEntry {
  return { server, scope, explain: reason, ...(plugin ? { plugin } : {}) };
}

/** Where a plugin is installed, from the shapes Claude Code has written (v1 object, v2 list). */
function installPathOf(value: unknown): string | null {
  const installs = Array.isArray(value) ? value : [value];
  const records = installs.filter(isRecord);
  const preferred = records.find((install) => install.scope === "user") ?? records[0];
  const path = preferred?.installPath;
  return typeof path === "string" && path.trim() ? path.trim() : null;
}

/** ${CLAUDE_PLUGIN_ROOT} as the plugin's folder in every text value of a server definition. */
function expandRoot(value: unknown, root: string, depth = 0): unknown {
  if (typeof value === "string") return value.replace(PLUGIN_ROOT, () => root);
  if (depth > 4) return value;
  if (Array.isArray(value)) return value.map((item) => expandRoot(item, root, depth + 1));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, expandRoot(item, root, depth + 1)]),
    );
  }
  return value;
}

/** A servers file of a plugin: { mcpServers: {…} } or the servers themselves. */
function serversOf(json: unknown): Record<string, unknown> | null {
  if (!isRecord(json)) return null;
  if (isRecord(json.mcpServers)) return json.mcpServers;
  if (json.mcpServers !== undefined) return null;
  const values = Object.values(json);
  return values.length && values.every(isRecord) ? json : null;
}

/**
 * The MCP servers each installed Claude Code plugin brings: from ~/.claude/plugins/
 * installed_plugins.json to each plugin's .mcp.json and the mcpServers of its
 * .claude-plugin/plugin.json (inline, or a path inside the plugin). Only those MCP fields are
 * read: never a plugin's skills, commands, hooks, agents or instructions, and nothing is run or
 * installed. ${CLAUDE_PLUGIN_ROOT} becomes the plugin's folder, where its commands run. A plugin
 * turned off in ~/.claude/settings.json (enabledPlugins: false) is marked; a plugin without MCP
 * servers brings nothing; a file Bastion does not recognise is explained.
 */
export async function readClaudePlugins(home: string): Promise<RawEntry[]> {
  const listPath = join(home, INSTALLED_PLUGINS);
  const shownList = `~/${INSTALLED_PLUGINS.split(sep).join("/")}`;
  const list = await readJson(listPath);
  if (list.status === "missing") return [];
  const scope = "plugins";
  if (list.status === "unreadable") {
    return [
      explanation(
        "Claude Code plugins",
        scope,
        `Bastion could not read ${shownList}: ${list.why}. The MCP servers of Claude Code plugins are not listed.`,
      ),
    ];
  }
  const plugins = isRecord(list.json) ? list.json.plugins : undefined;
  if (!isRecord(plugins)) {
    return [
      explanation(
        "Claude Code plugins",
        scope,
        `Bastion does not recognise the format of ${shownList}, so the MCP servers of Claude Code plugins are not listed.`,
      ),
    ];
  }
  const settings = await readJson(join(home, SETTINGS));
  const enabled =
    settings.status === "ok" && isRecord(settings.json) && isRecord(settings.json.enabledPlugins)
      ? settings.json.enabledPlugins
      : {};
  const entries: RawEntry[] = [];
  for (const [id, value] of Object.entries(plugins)) {
    if (!id.trim() || isUnsafeName(id)) continue;
    const name = redactText(id.split("@")[0]?.trim() || id).slice(0, 80);
    const plugin = {
      id: redactText(id).slice(0, 200),
      name,
      disabled: Object.hasOwn(enabled, id) && enabled[id] === false,
    };
    const scopeOf = pluginScope(id);
    const installPath = installPathOf(value);
    if (!installPath || !isAbsolute(installPath)) {
      entries.push(
        explanation(
          name,
          scopeOf,
          `Bastion does not recognise how Claude Code records where the ${name} plugin is installed.`,
          plugin,
        ),
      );
      continue;
    }
    const root = await inside(installPath, home);
    if (!root) {
      // A plugin that is not installed anymore, or one outside the home folder, is not read.
      continue;
    }
    // Files are read at their real paths (checked above); the plugin's folder, its commands'
    // ${CLAUDE_PLUGIN_ROOT} and its files are shown as Claude Code records them.
    const folder = resolve(installPath);
    const shownPath = (real: string) =>
      real === root
        ? folder
        : real.startsWith(withSep(root))
          ? join(folder, real.slice(root.length))
          : real;
    const blocks: Array<{ block: Record<string, unknown>; source: string }> = [];
    let problem: string | null = null;
    const manifestPath = join(root, ".claude-plugin", "plugin.json");
    const manifest = await readJson(manifestPath);
    if (manifest.status === "unreadable") problem = `its plugin.json: ${manifest.why}`;
    if (manifest.status === "ok" && isRecord(manifest.json)) {
      // Only mcpServers is taken from the manifest.
      const declared = manifest.json.mcpServers;
      const parts = Array.isArray(declared) ? declared : declared === undefined ? [] : [declared];
      for (const part of parts) {
        if (typeof part === "string") {
          const target = await inside(resolve(root, part), root);
          if (!target) {
            problem = "its plugin.json points to an MCP file outside the plugin";
            continue;
          }
          const file = await readJson(target);
          const servers = file.status === "ok" ? serversOf(file.json) : null;
          if (servers) blocks.push({ block: servers, source: shownPath(target) });
          else if (file.status !== "missing") problem = "its MCP file is not in a known format";
        } else if (isRecord(part)) {
          const servers = serversOf(part);
          if (servers) blocks.push({ block: servers, source: shownPath(manifestPath) });
          else problem = "its plugin.json declares MCP servers in an unknown format";
        } else problem = "its plugin.json declares MCP servers in an unknown format";
      }
    }
    const mcpPath = join(root, ".mcp.json");
    const mcp = await readJson(mcpPath);
    if (mcp.status === "unreadable") problem = `its .mcp.json: ${mcp.why}`;
    if (mcp.status === "ok") {
      const servers = serversOf(mcp.json);
      if (servers) blocks.push({ block: servers, source: shownPath(mcpPath) });
      else problem = "its .mcp.json is not in a known format";
    }
    const seen = new Set<string>();
    for (const { block, source } of blocks) {
      for (const raw of serverBlock(expandRoot(block, folder), scopeOf)) {
        if (seen.has(raw.server)) continue;
        seen.add(raw.server);
        entries.push({ ...raw, cwd: raw.cwd ?? folder, source, plugin });
      }
    }
    if (problem && !seen.size) {
      entries.push(
        explanation(
          name,
          scopeOf,
          `Bastion could not read the ${name} plugin: ${problem}.`,
          plugin,
        ),
      );
    }
  }
  return entries;
}
