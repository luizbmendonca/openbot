import type { ConnectionTestRead } from "../../shared/ipc";
import { type OriginTool, requiresInput } from "./codex-origin";

/** A connection keeps at most this many test reads to try in order. */
export const MAX_TEST_CANDIDATES = 3;

/**
 * Words that mark a tool as one that changes something. A tool whose name holds one of them is
 * never used for a test read, even when it carries no annotations, claims to be read-only or
 * starts with a read verb (get_and_delete). Matched as whole words of the name (snake_case,
 * kebab-case, dotted and camelCase split).
 */
const WRITE_WORDS = new Set([
  "accept",
  "activate",
  "add",
  "append",
  "apply",
  "approve",
  "archive",
  "assign",
  "authorize",
  "ban",
  "book",
  "cancel",
  "charge",
  "checkout",
  "clear",
  "close",
  "comment",
  "commit",
  "confirm",
  "connect",
  "copy",
  "create",
  "deactivate",
  "decline",
  "delete",
  "deploy",
  "destroy",
  "disable",
  "disconnect",
  "dismiss",
  "draft",
  "drop",
  "duplicate",
  "edit",
  "enable",
  "enroll",
  "execute",
  "forward",
  "generate",
  "grant",
  "hide",
  "import",
  "insert",
  "invite",
  "invoke",
  "kill",
  "label",
  "login",
  "logout",
  "mark",
  "merge",
  "modify",
  "move",
  "mute",
  "patch",
  "pay",
  "post",
  "publish",
  "purchase",
  "purge",
  "push",
  "put",
  "react",
  "redeem",
  "refresh",
  "refund",
  "register",
  "reject",
  "remove",
  "rename",
  "reply",
  "reset",
  "respond",
  "restart",
  "restore",
  "retry",
  "revert",
  "revoke",
  "rotate",
  "run",
  "save",
  "schedule",
  "send",
  "set",
  "share",
  "signin",
  "signout",
  "signup",
  "snooze",
  "start",
  "stop",
  "submit",
  "subscribe",
  "sync",
  "terminate",
  "toggle",
  "transfer",
  "trash",
  "trigger",
  "unarchive",
  "unblock",
  "unfollow",
  "unlike",
  "unlink",
  "unlock",
  "unmute",
  "unpin",
  "unstar",
  "unsubscribe",
  "update",
  "upload",
  "upsert",
  "write",
]);

/**
 * Words that change something when they lead a tool's action (follow_user, star_repo, lock_issue,
 * request_review, block_user) but are ordinary nouns elsewhere (get_pull_request, get_lock_status,
 * get_block). They veto a tool only as its first action word.
 */
const LEADING_WRITE_WORDS = new Set([
  "block",
  "claim",
  "favorite",
  "flag",
  "follow",
  "join",
  "launch",
  "leave",
  "like",
  "link",
  "lock",
  "log",
  "order",
  "pin",
  "request",
  "sign",
  "star",
  "vote",
]);

/**
 * Bastion picks a test read on its own only when the tool says it only reads (readOnlyHint true)
 * or its action (the name after the app prefix) starts with one of these words.
 */
const READ_VERBS = new Set([
  "check",
  "count",
  "current",
  "describe",
  "fetch",
  "find",
  "get",
  "list",
  "lookup",
  "me",
  "profile",
  "query",
  "read",
  "recent",
  "search",
  "show",
  "status",
  "view",
  "whoami",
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

/** Words that keep an unannotated tool from being picked by Bastion on its own. */
const UNANNOTATED_VETO_WORDS = new Set([
  "and",
  "or",
  "then",
  "token",
  "otp",
  "init",
  "provision",
  "session",
  "end",
  "logoff",
  "increment",
  "reserve",
  "renew",
  "replace",
]);

/** The words of a tool's action: its name after any dotted app prefix (google_drive.). */
function actionWords(name: string): string[] {
  const dot = name.lastIndexOf(".");
  return words(dot >= 0 ? name.slice(dot + 1) : name);
}

/**
 * Whether a tool's name says it changes something: a WRITE_WORDS word anywhere in it, or a
 * LEADING_WRITE_WORDS word first in its action.
 */
export function hasWriteName(name: string): boolean {
  if (words(name).some((word) => WRITE_WORDS.has(word))) return true;
  const first = actionWords(name)[0];
  return first !== undefined && LEADING_WRITE_WORDS.has(first);
}

/** Whether a tool may be used for a test read at all: it is not known or named to write. */
export function isSafeTestTool(tool: OriginTool): boolean {
  return !tool.writes && !hasWriteName(tool.name);
}

/** The action's words with a leading app name (github_list_repos in the GitHub app) removed. */
function appActionWords(tool: OriginTool): string[] {
  const tokens = actionWords(tool.name);
  for (const label of [tool.app?.id, tool.app?.name]) {
    const prefix = label ? words(label) : [];
    if (
      prefix.length &&
      tokens.length > prefix.length &&
      prefix.every((word, index) => tokens[index] === word)
    ) {
      return tokens.slice(prefix.length);
    }
  }
  return tokens;
}

/**
 * Whether Bastion may pick a tool as a test read on its own: it is safe (see isSafeTestTool) and
 * either says it only reads (readOnlyHint true) or its action starts with a read verb (READ_VERBS).
 * Unannotated tools with any other name (pets.logout, space.sync_now) are left to the assistant.
 */
export function isAutoTestTool(tool: OriginTool): boolean {
  if (!isSafeTestTool(tool)) return false;
  if (tool.readOnly === true) return true;
  const action = appActionWords(tool);
  // Unannotated names that chain a second action (get_and_reserve, get_or_init) or touch
  // credentials or sessions (fetch_new_token, current_session_end) are left to the assistant.
  if (action.some((word) => UNANNOTATED_VETO_WORDS.has(word))) return false;
  const [first, second] = action;
  // "check" reads only as check_status; check_in or check_out change something.
  if (first === "check") return second === "status";
  return first !== undefined && READ_VERBS.has(first);
}

function nameRank(tool: OriginTool): number {
  // An app prefix (google_drive.) carries no meaning for the rank.
  const tokens = appActionWords(tool);
  const rank = RANKS.findIndex((group) => tokens.some((token) => group.includes(token)));
  return rank === -1 ? RANKS.length : rank;
}

/**
 * Bastion's own test reads for a server or app scope, best first: tools that need no input and
 * qualify by isAutoTestTool (readOnlyHint true before unannotated read verbs), ranked by name
 * (see RANKS). Each is called with no arguments. Tools that need an id, a query or any other input are left to the assistant.
 */
export function pickTestCandidates(
  tools: readonly OriginTool[],
  limit = MAX_TEST_CANDIDATES,
): ConnectionTestRead[] {
  return tools
    .map((tool, index) => ({ tool, index }))
    .filter(({ tool }) => isAutoTestTool(tool) && !requiresInput(tool.inputSchema))
    .sort(
      (a, b) =>
        (a.tool.readOnly ? 0 : 1) - (b.tool.readOnly ? 0 : 1) ||
        nameRank(a.tool) - nameRank(b.tool) ||
        a.index - b.index,
    )
    .slice(0, limit)
    .map(({ tool }) => ({ tool: tool.name, arguments: {} }));
}
