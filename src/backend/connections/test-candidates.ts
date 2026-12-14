import type { ConnectionTestRead } from "../../shared/ipc";
import { type OriginTool, requiresInput } from "./codex-origin";

/** A connection keeps at most this many test reads to try in order. */
export const MAX_TEST_CANDIDATES = 3;

/**
 * Words that mark a tool as one that changes something. A tool whose name holds one of them is
 * never used for a test read, even when it carries no annotations (or claims to be read-only).
 * Matched as whole words of the name (snake_case, kebab-case, dotted and camelCase split).
 */
const WRITE_WORDS = new Set([
  "add",
  "append",
  "apply",
  "approve",
  "archive",
  "assign",
  "book",
  "cancel",
  "charge",
  "clear",
  "close",
  "comment",
  "commit",
  "copy",
  "create",
  "decline",
  "delete",
  "deploy",
  "disable",
  "draft",
  "drop",
  "duplicate",
  "edit",
  "enable",
  "execute",
  "forward",
  "grant",
  "import",
  "insert",
  "invite",
  "label",
  "mark",
  "merge",
  "modify",
  "move",
  "patch",
  "pay",
  "post",
  "publish",
  "purchase",
  "push",
  "put",
  "react",
  "refund",
  "reject",
  "remove",
  "rename",
  "reply",
  "reset",
  "respond",
  "restart",
  "revoke",
  "run",
  "save",
  "schedule",
  "send",
  "set",
  "share",
  "start",
  "stop",
  "submit",
  "subscribe",
  "transfer",
  "trash",
  "unsubscribe",
  "update",
  "upload",
  "upsert",
  "write",
]);

/** Name words ranked best first: who-am-I reads, then lists and recents, then searches, then gets. */
const RANKS: ReadonlyArray<readonly string[]> = [
  ["whoami", "me", "profile", "self", "current", "viewer"],
  ["list", "recent", "recents", "latest"],
  ["search", "find", "query"],
  ["get", "read", "fetch", "show", "view", "describe", "info", "status"],
];

function words(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Whether a tool's name says it changes something (see WRITE_WORDS). */
export function hasWriteName(name: string): boolean {
  return words(name).some((word) => WRITE_WORDS.has(word));
}

/** Whether a tool may be used for a test read at all: it is not known or named to write. */
export function isSafeTestTool(tool: OriginTool): boolean {
  return !tool.writes && !hasWriteName(tool.name);
}

function nameRank(tool: OriginTool): number {
  // An app prefix (google_drive.) carries no meaning for the rank.
  const dot = tool.name.lastIndexOf(".");
  const tokens = words(dot >= 0 ? tool.name.slice(dot + 1) : tool.name);
  const rank = RANKS.findIndex((group) => tokens.some((token) => group.includes(token)));
  return rank === -1 ? RANKS.length : rank;
}

/**
 * Bastion's own test reads for a server or app scope, best first: read-only tools (readOnlyHint
 * true before unannotated ones) that need no input, ranked by name (see RANKS). Each is called
 * with no arguments. Tools that need an id, a query or any other input are left to the assistant.
 */
export function pickTestCandidates(
  tools: readonly OriginTool[],
  limit = MAX_TEST_CANDIDATES,
): ConnectionTestRead[] {
  return tools
    .map((tool, index) => ({ tool, index }))
    .filter(({ tool }) => isSafeTestTool(tool) && !requiresInput(tool.inputSchema))
    .sort(
      (a, b) =>
        (a.tool.readOnly ? 0 : 1) - (b.tool.readOnly ? 0 : 1) ||
        nameRank(a.tool) - nameRank(b.tool) ||
        a.index - b.index,
    )
    .slice(0, limit)
    .map(({ tool }) => ({ tool: tool.name, arguments: {} }));
}
