import type { OriginProgram } from "../../../shared/ipc";
import { isRecord } from "../../protocol";

/**
 * One MCP server as another program declares it, values included. It never leaves the reader
 * layer: classify() turns it into what may be shown (names, masked command or address).
 */
export interface RawEntry {
  server: string;
  /**
   * Where the entry is declared: a Claude Code project path, "plugin:<id>" for a Claude Code
   * plugin's server, or null for the user's own servers.
   */
  scope: string | null;
  /** The folder the program runs the command in (declared cwd, a plugin's folder), if known. */
  cwd?: string;
  /** The file the entry comes from when it is not the origin's own file (a plugin's .mcp.json). */
  source?: string;
  /** Set when Bastion can only explain why it cannot list the entry (a plugin it cannot read). */
  explain?: string;
  /** The Claude Code plugin that brings the entry. */
  plugin?: { id: string; name: string; disabled: boolean };
  command?: unknown;
  args?: unknown;
  env?: unknown;
  url?: unknown;
  headers?: unknown;
  type?: unknown;
}

export interface ReadConfig {
  entries: RawEntry[];
  /** VS Code `inputs`: ids the program asks the person for (often passwords). */
  inputs: string[];
}

/** Reads a block of servers ({ name: definition }) as raw entries; anything else is skipped. */
export function serverBlock(block: unknown, scope: string | null): RawEntry[] {
  if (!isRecord(block)) return [];
  const entries: RawEntry[] = [];
  for (const [server, definition] of Object.entries(block)) {
    if (!server.trim() || isUnsafeName(server) || !isRecord(definition)) continue;
    entries.push({
      server,
      scope,
      ...(typeof definition.cwd === "string" && definition.cwd.trim()
        ? { cwd: definition.cwd.trim() }
        : {}),
      ...(definition.command !== undefined ? { command: definition.command } : {}),
      ...(definition.args !== undefined ? { args: definition.args } : {}),
      ...(definition.env !== undefined ? { env: definition.env } : {}),
      ...(definition.url !== undefined ? { url: definition.url } : {}),
      ...(definition.serverUrl !== undefined && definition.url === undefined
        ? { url: definition.serverUrl }
        : {}),
      ...(definition.headers !== undefined ? { headers: definition.headers } : {}),
      ...(definition.type !== undefined ? { type: definition.type } : {}),
    });
  }
  return entries;
}

/** Names that would reach an object's prototype: never used as a server, variable or header. */
export const UNSAFE_NAMES: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export function isUnsafeName(name: string): boolean {
  return UNSAFE_NAMES.has(name.trim());
}

/** Claude Desktop (claude_desktop_config.json) and Cursor (mcp.json): `mcpServers`. */
export function readMcpServers(json: unknown): ReadConfig | null {
  if (!isRecord(json) || !isRecord(json.mcpServers)) return null;
  return { entries: serverBlock(json.mcpServers, null), inputs: [] };
}

/** Claude Code (~/.claude.json): user `mcpServers` and each project's `mcpServers`. */
export function readClaudeCode(json: unknown): ReadConfig | null {
  if (!isRecord(json)) return null;
  const entries = serverBlock(json.mcpServers, null);
  if (isRecord(json.projects)) {
    for (const [project, settings] of Object.entries(json.projects)) {
      if (isUnsafeName(project)) continue;
      if (isRecord(settings)) entries.push(...serverBlock(settings.mcpServers, project));
    }
  }
  if (!isRecord(json.mcpServers) && !isRecord(json.projects)) return null;
  return { entries, inputs: [] };
}

/** VS Code user mcp.json: `servers` and the `inputs` it prompts for. */
export function readVsCode(json: unknown): ReadConfig | null {
  if (!isRecord(json) || !isRecord(json.servers)) return null;
  const inputs = Array.isArray(json.inputs)
    ? json.inputs
        .filter(isRecord)
        .map((input) => (typeof input.id === "string" ? input.id : ""))
        .filter(Boolean)
    : [];
  return { entries: serverBlock(json.servers, null), inputs };
}

/** A file the person names (a corporate tool's): `mcpServers` or VS Code's `servers`. */
export function readGeneric(json: unknown): ReadConfig | null {
  return readMcpServers(json) ?? readVsCode(json);
}

export function readerOf(program: OriginProgram): (json: unknown) => ReadConfig | null {
  switch (program) {
    case "claude-code":
      return readClaudeCode;
    case "claude-desktop":
    case "cursor":
      return readMcpServers;
    case "vscode":
      return readVsCode;
    case "file":
      return readGeneric;
  }
}

/**
 * Parses JSON that may carry comments and trailing commas (VS Code's mcp.json is JSONC). Strings
 * are kept as written; throws like JSON.parse when the text is not valid.
 */
export function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Fall through to the lenient read.
  }
  // Comments and trailing commas are dropped outside strings only: a string keeps every
  // character as written ("a,}b" stays "a,}b").
  let out = "";
  let inString = false;
  /** Where in `out` a comma waits: dropped when the next token closes an object or array. */
  let pendingComma = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if (inString) {
      out += char;
      if (char === "\\") {
        out += text[index + 1] ?? "";
        index += 1;
      } else if (char === '"') inString = false;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      out += "\n";
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 1;
      continue;
    }
    if (/\s/.test(char)) {
      out += char;
      continue;
    }
    if ((char === "}" || char === "]") && pendingComma >= 0) {
      out = `${out.slice(0, pendingComma)} ${out.slice(pendingComma + 1)}`;
    }
    pendingComma = -1;
    if (char === ",") pendingComma = out.length;
    if (char === '"') inString = true;
    out += char;
  }
  return JSON.parse(out);
}
