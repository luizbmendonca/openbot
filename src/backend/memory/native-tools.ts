import { isRecord } from "../protocol";

/**
 * Provider-native tool calls and their results (shell, files, web, MCP servers a provider runs
 * itself) as one pair of items, whatever the provider calls them:
 *
 *   { type: "toolCall",   id: <callId>, name, input }
 *   { type: "toolResult", id: "<callId>:result", callId, name?, output, isError }
 *
 * The Claude, Copilot and ACP adapters emit the pair in `item/completed`; Codex items are mapped
 * where they arrive. Pure code (types and functions): adapters import it, so nothing here may load
 * node:sqlite. A payload that is not what its provider documents never throws: it maps to nothing,
 * or is kept as JSON.
 */

export const NATIVE_TOOL_CALL_TYPE = "toolCall";
export const NATIVE_TOOL_RESULT_TYPE = "toolResult";

/** What a provider-native tool was asked. */
export interface NativeToolCallItem {
  type: typeof NATIVE_TOOL_CALL_TYPE;
  /** The provider's id of the call. */
  id: string;
  name: string;
  /** The arguments as the provider gave them; null when it gave none. */
  input: unknown;
}

/** What a provider-native tool returned. An interrupted call has none. */
export interface NativeToolResultItem {
  type: typeof NATIVE_TOOL_RESULT_TYPE;
  /** `<callId>:result`. */
  id: string;
  /** The `id` of the call it answers. */
  callId: string;
  /** Absent when the provider names the tool only in the call and the call was not seen. */
  name?: string;
  /** The whole output as text; an image or another binary part is a short placeholder. */
  output: string;
  /** The tool failed; `output` is then the error text. */
  isError: boolean;
}

export type NativeToolItem = NativeToolCallItem | NativeToolResultItem;

const MAX_TOOL_NAME = 80;
const DEFAULT_TOOL_NAME = "tool";

export function nativeToolResultId(callId: string): string {
  return `${callId}:result`;
}

export function nativeToolCall(callId: string, name: unknown, input: unknown): NativeToolCallItem {
  return { type: NATIVE_TOOL_CALL_TYPE, id: callId, name: toolName(name), input: input ?? null };
}

/** `output` that is not yet text follows the rules of `nativeToolOutputText`. */
export function nativeToolResult(
  callId: string,
  name: unknown,
  output: unknown,
  isError: boolean,
): NativeToolResultItem {
  return {
    type: NATIVE_TOOL_RESULT_TYPE,
    id: nativeToolResultId(callId),
    callId,
    ...(typeof name === "string" && name.trim() ? { name: toolName(name) } : {}),
    output: nativeToolOutputText(output),
    isError,
  };
}

export function isNativeToolCallItem(item: unknown): item is NativeToolCallItem {
  return (
    isRecord(item) &&
    item.type === NATIVE_TOOL_CALL_TYPE &&
    typeof item.id === "string" &&
    typeof item.name === "string"
  );
}

export function isNativeToolResultItem(item: unknown): item is NativeToolResultItem {
  return (
    isRecord(item) &&
    item.type === NATIVE_TOOL_RESULT_TYPE &&
    typeof item.id === "string" &&
    typeof item.callId === "string" &&
    typeof item.output === "string" &&
    typeof item.isError === "boolean"
  );
}

/** One line, at most 80 characters: a provider may give a whole sentence as the name. */
function toolName(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_TOOL_NAME;
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) return DEFAULT_TOOL_NAME;
  const characters = [...name];
  return characters.length > MAX_TOOL_NAME
    ? `${characters.slice(0, MAX_TOOL_NAME - 1).join("")}…`
    : name;
}

// --- Text ----------------------------------------------------------------------------------------

/**
 * A tool's arguments as the text to record: text stays as it is, anything else is JSON in which
 * binary data is a placeholder and line breaks inside strings are kept (see `jsonText`).
 */
export function nativeToolInputText(input: unknown): string {
  if (input === undefined || input === null) return "";
  return typeof input === "string" ? input : jsonText(input);
}

/**
 * A tool's output as text, in full:
 * - text stays exactly as it is, whatever its length;
 * - content blocks (MCP, ACP, Claude, Copilot) give their text, one block per line; an image,
 *   audio or binary resource is a placeholder such as `[image image/png]`, never its base64;
 * - an MCP result (`content`, `structuredContent`) gives its blocks, or its structured content
 *   when no block has text;
 * - anything else is kept as JSON (see `jsonText`).
 */
export function nativeToolOutputText(output: unknown): string {
  if (output === undefined || output === null) return "";
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    if (output.length === 0) return "";
    return output.every(isBlock) ? blocksText(output) : jsonText(output);
  }
  if (!isRecord(output)) return String(output);
  if (typeof output.type === "string" && BLOCK_TYPES.has(output.type)) return blockText(output);
  if (isMcpResult(output)) {
    const text = blocksText(output.content as Record<string, unknown>[]);
    const structured = output.structuredContent ?? output.structured_content;
    return text || (structured === undefined || structured === null ? "" : jsonText(structured));
  }
  return jsonText(output);
}

const BLOCK_TYPES = new Set([
  "text",
  "image",
  "audio",
  "resource",
  "resource_link",
  // ACP wraps the content of a tool call: content, diff, terminal, session.
  "content",
  "diff",
  "terminal",
  "session",
  // Copilot: how a shell command ended.
  "shell_exit",
]);

const MCP_RESULT_KEYS = new Set([
  "content",
  "structuredContent",
  "structured_content",
  "isError",
  "is_error",
  "_meta",
]);

function isBlock(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && typeof value.type === "string";
}

function isMcpResult(value: Record<string, unknown>): boolean {
  return (
    Array.isArray(value.content) &&
    value.content.every(isBlock) &&
    Object.keys(value).every((key) => MCP_RESULT_KEYS.has(key))
  );
}

function blocksText(blocks: Record<string, unknown>[]): string {
  return blocks
    .map(blockText)
    .filter((text) => text !== "")
    .join("\n");
}

function blockText(block: Record<string, unknown>): string {
  return knownBlockText(block) ?? jsonText(block);
}

/** Null for a block that is not what its type says (or of an unknown type): it is kept as JSON. */
function knownBlockText(block: Record<string, unknown>): string | null {
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : null;
    case "image":
    case "audio": {
      const source = isRecord(block.source) ? block.source : {};
      const url = stringOf(block.url) || stringOf(block.uri) || stringOf(source.url);
      const given = typeof block.data === "string" || typeof source.data === "string" || url;
      return given ? placeholder(block.type, mediaType(block), url) : null;
    }
    case "resource": {
      const resource = isRecord(block.resource) ? block.resource : block;
      const uri = stringOf(resource.uri);
      if (typeof resource.text === "string") {
        return uri ? `${placeholder("resource", uri)}\n${resource.text}` : resource.text;
      }
      return uri || typeof resource.blob === "string"
        ? placeholder("resource", uri, mediaType(resource))
        : null;
    }
    case "resource_link": {
      const target = stringOf(block.uri) || stringOf(block.name);
      return target ? placeholder("resource link", target) : null;
    }
    case "content":
      return hasValue(block.content) ? nativeToolOutputText(block.content) : null;
    case "diff": {
      if (typeof block.oldText !== "string" && typeof block.newText !== "string") return null;
      const lines = [placeholder("diff", stringOf(block.path))];
      if (typeof block.oldText === "string") lines.push("--- before", block.oldText);
      if (typeof block.newText === "string") lines.push("+++ after", block.newText);
      return lines.join("\n");
    }
    case "terminal":
      // Copilot gives the terminal's text; ACP only the id of a terminal Bastion does not run.
      if (typeof block.text === "string") return withExitCode(block.text, block.exitCode);
      return typeof block.terminalId === "string"
        ? placeholder("terminal", block.terminalId)
        : null;
    case "session":
      return typeof block.sessionId === "string" ? placeholder("session", block.sessionId) : null;
    case "shell_exit": {
      if (typeof block.exitCode !== "number" && typeof block.outputPreview !== "string")
        return null;
      const preview = typeof block.outputPreview === "string" ? block.outputPreview : "";
      const file = stringOf(block.outputFilePath);
      return [withExitCode(preview, block.exitCode), file ? placeholder("full output", file) : ""]
        .filter((text) => text !== "")
        .join("\n");
    }
    default:
      return null;
  }
}

/** `[image image/png]`: what stands for a part that is not text. */
function placeholder(kind: string, ...details: string[]): string {
  return `[${[kind, ...details].filter((part) => part !== "").join(" ")}]`;
}

function mediaType(block: Record<string, unknown>): string {
  const source = isRecord(block.source) ? block.source : {};
  return (
    stringOf(block.mimeType) ||
    stringOf(block.mime_type) ||
    stringOf(block.media_type) ||
    stringOf(source.media_type) ||
    stringOf(source.mimeType)
  );
}

function withExitCode(text: string, exitCode: unknown): string {
  if (typeof exitCode !== "number" || exitCode === 0) return text;
  const line = placeholder("exit code", String(exitCode));
  return text ? `${text}\n${line}` : line;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const DATA_URL = /^data:([^;,]*)[^,]*;base64,/i;
const BASE64_MIN_LENGTH = 2_048;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
const BASE64_SAMPLE_LENGTH = 512;
const BASE64_MIN_SYMBOLS = 24;

/**
 * Unbroken base64 of some length is encoded binary data (an image a tool generated), not text.
 * Encoded data uses most of the base64 alphabet; a long run of a few characters (a number, hex,
 * one repeated letter) does not, and stays as it is.
 */
function isEncodedBinary(value: string): boolean {
  if (value.length < BASE64_MIN_LENGTH || !BASE64.test(value)) return false;
  return new Set(value.slice(0, BASE64_SAMPLE_LENGTH)).size >= BASE64_MIN_SYMBOLS;
}

/**
 * JSON for a value that has no text form of its own, made to be read and searched rather than
 * parsed: binary data (a data URL, an image or audio block, a blob, encoded data) is a placeholder,
 * and a line break or tab inside a string stays a real one. JSON's `\n` would glue an "n" to the
 * word that follows, and that word would never be found by a search.
 */
function jsonText(value: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value, binaryAsPlaceholder);
  } catch {
    // A cycle: a provider payload never has one, but nothing here may throw.
    const seen = new WeakSet<object>();
    try {
      json = JSON.stringify(value, (key, item: unknown) => {
        const replaced = binaryAsPlaceholder(key, item);
        if (typeof replaced !== "object" || replaced === null) return replaced;
        if (seen.has(replaced)) return "[repeated]";
        seen.add(replaced);
        return replaced;
      });
    } catch {
      return "";
    }
  }
  if (json === undefined) return "";
  return json.replace(/\\(.)/gs, (sequence, character: string) =>
    character === "n" ? "\n" : character === "t" ? "\t" : character === "r" ? "\r" : sequence,
  );
}

function binaryAsPlaceholder(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") {
    const dataUrl = DATA_URL.exec(value);
    if (dataUrl) {
      const kind = /^(image|audio|video)\//i.exec(dataUrl[1])?.[1].toLowerCase();
      return placeholder(kind ?? "binary data", dataUrl[1]);
    }
    if (isEncodedBinary(value)) return placeholder("binary data", `${value.length} characters`);
    return value;
  }
  if (!isRecord(value)) return value;
  if ((value.type === "image" || value.type === "audio") && typeof value.data === "string") {
    return placeholder(value.type, mediaType(value));
  }
  // An image's source (Claude) or an embedded binary resource (MCP, ACP).
  if (value.type === "base64" && typeof value.data === "string") {
    return placeholder("binary data", mediaType(value));
  }
  if (typeof value.blob === "string") {
    return placeholder("resource", stringOf(value.uri), mediaType(value));
  }
  return value;
}

// --- Codex ---------------------------------------------------------------------------------------

/** Codex items that are not tools. Any other type is a tool, also one this code does not know. */
const CODEX_NON_TOOL_ITEM_TYPES = new Set([
  "agentMessage",
  "userMessage",
  "reasoning",
  "contextCompaction",
  "plan",
]);
/** Bastion's own tools on Codex: recorded where Bastion answers them (`item/tool/call`). */
const CODEX_BASTION_TOOL_ITEM_TYPE = "dynamicToolCall";

interface CodexToolShape {
  name: string;
  input: unknown;
  /** Whether a started item already says what was asked. */
  asked: boolean;
  /** What the completed item returned; null when it carries nothing to return. */
  result: () => { output: string; isError: boolean } | null;
}

/**
 * A Codex thread item as native tool items: the call when the item starts (`item/started`), the
 * call and its result when it completes (`item/completed`, same id). The call comes again at
 * completion because the started item may not say what was asked yet (a web search has no query
 * then) or may have been missed; the record keeps the first one it gets for a call id.
 *
 * Returns nothing for a message, reasoning, plan or compaction item, for `dynamicToolCall`
 * (Bastion's own tools) and for an item without an id. Only `type`, `id`, `command`, `server`,
 * `tool`, `arguments`, `query` and `changes` are fields Bastion already reads; the rest of what is
 * read here (`cwd`, `aggregatedOutput`, `exitCode`, `status`, `result`, `error`, `action`) is what
 * the Codex app server is expected to send. An item of an unknown type, or without those fields,
 * is kept whole as JSON.
 */
export function codexNativeToolItems(item: unknown, completed: boolean): NativeToolItem[] {
  if (!isRecord(item) || typeof item.id !== "string" || !item.id) return [];
  if (typeof item.type !== "string" || !item.type) return [];
  if (CODEX_NON_TOOL_ITEM_TYPES.has(item.type) || item.type === CODEX_BASTION_TOOL_ITEM_TYPE) {
    return [];
  }
  const shape = codexToolShape(item);
  const call = nativeToolCall(item.id, shape.name, shape.input);
  if (!completed) return shape.asked ? [call] : [];
  const result = shape.result();
  return result
    ? [call, nativeToolResult(item.id, call.name, result.output, result.isError)]
    : [call];
}

/**
 * The native tool items of an `item/started` or `item/completed` item, whatever its provider: a
 * call or result an adapter already built (Claude, Copilot, ACP) as it is, a Codex item mapped by
 * `codexNativeToolItems`. Nothing for any other item, or for a malformed one.
 */
export function nativeToolItems(item: unknown, completed: boolean): NativeToolItem[] {
  if (!isRecord(item)) return [];
  if (item.type === NATIVE_TOOL_CALL_TYPE) return isNativeToolCallItem(item) ? [item] : [];
  if (item.type === NATIVE_TOOL_RESULT_TYPE) return isNativeToolResultItem(item) ? [item] : [];
  return codexNativeToolItems(item, completed);
}

function codexToolShape(item: Record<string, unknown>): CodexToolShape {
  const failed = isFailedStatus(item.status);
  switch (item.type) {
    case "commandExecution":
      return {
        name: "shell",
        input: pick(item, ["command", "cwd"]),
        asked: true,
        result: () => ({
          output:
            typeof item.aggregatedOutput === "string"
              ? withExitCode(item.aggregatedOutput, item.exitCode)
              : jsonText(without(item, ["id", "type", "command", "cwd"])),
          isError: failed || (typeof item.exitCode === "number" && item.exitCode !== 0),
        }),
      };
    case "mcpToolCall":
      return {
        name: `${stringOf(item.server) || "mcp"}.${stringOf(item.tool) || DEFAULT_TOOL_NAME}`,
        input: item.arguments,
        asked: true,
        result: () => {
          if (hasValue(item.error)) return { output: errorText(item.error), isError: true };
          if (hasValue(item.result)) {
            const isError = isRecord(item.result) && item.result.isError === true;
            return { output: nativeToolOutputText(item.result), isError: failed || isError };
          }
          const rest = without(item, ["id", "type", "server", "tool", "arguments"]);
          return { output: jsonText(rest), isError: failed };
        },
      };
    case "webSearch": {
      const query = stringOf(item.query).trim();
      return {
        name: "web_search",
        input: { ...(query ? { query: item.query } : {}), ...pick(item, ["action"]) },
        // Codex starts a search before it reports the query.
        asked: query !== "",
        // Codex reports what was searched, never what was found.
        result: () => {
          const rest = without(item, ["id", "type", "query", "action"]);
          return Object.keys(rest).length ? { output: jsonText(rest), isError: failed } : null;
        },
      };
    }
    case "fileChange":
      return {
        name: "file_change",
        input: pick(item, ["changes"]),
        asked: true,
        // The item says how the change ended (completed, failed, declined), nothing else.
        result: () => ({
          output:
            typeof item.status === "string"
              ? item.status
              : jsonText(without(item, ["id", "type", "changes"])),
          isError: failed,
        }),
      };
    default: {
      const rest = without(item, ["id", "type"]);
      return {
        name: item.type as string,
        input: rest,
        asked: true,
        result: () => ({
          output: jsonText(rest),
          isError: failed || item.success === false || hasValue(item.error),
        }),
      };
    }
  }
}

function isFailedStatus(status: unknown): boolean {
  return status === "failed" || status === "declined";
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/** The message of an error given as text or as `{ message }`; any other shape as JSON. */
function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (isRecord(error) && typeof error.message === "string" && error.message) return error.message;
  return nativeToolOutputText(error);
}

function pick(record: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of keys) if (hasValue(record[key])) picked[key] = record[key];
  return picked;
}

/** The record without the given keys and without empty fields. */
function without(record: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!keys.includes(key) && value !== undefined && value !== null) rest[key] = value;
  }
  return rest;
}

// --- Claude --------------------------------------------------------------------------------------

/**
 * The `tool_use` blocks of a Claude Agent SDK `assistant` message as calls. Top level only
 * (`parent_tool_use_id === null`): a sub-agent's own calls are its internals.
 */
export function claudeNativeToolCalls(message: unknown): NativeToolCallItem[] {
  if (!isTopLevelClaudeMessage(message, "assistant")) return [];
  const calls: NativeToolCallItem[] = [];
  for (const block of claudeContent(message)) {
    if (block.type !== "tool_use" || typeof block.id !== "string" || !block.id) continue;
    calls.push(nativeToolCall(block.id, block.name, block.input));
  }
  return calls;
}

/**
 * The `tool_result` blocks of a Claude Agent SDK `user` message as results. Top level only, and
 * never a message replayed when a session resumes. A block carries no tool name: `nameOf` gives
 * the name of the call it answers (kept by the caller from the `tool_use` blocks), so the caller
 * can leave Bastion's own tools out of results as well. The output is what the model was given:
 * the block's content.
 */
export function claudeNativeToolResults(
  message: unknown,
  nameOf?: (callId: string) => string | undefined,
): NativeToolResultItem[] {
  if (!isTopLevelClaudeMessage(message, "user") || message.isReplay === true) return [];
  const results: NativeToolResultItem[] = [];
  for (const block of claudeContent(message)) {
    const callId = block.tool_use_id;
    if (block.type !== "tool_result" || typeof callId !== "string" || !callId) continue;
    results.push(
      nativeToolResult(callId, nameOf?.(callId), block.content, block.is_error === true),
    );
  }
  return results;
}

function isTopLevelClaudeMessage(
  message: unknown,
  type: "assistant" | "user",
): message is Record<string, unknown> {
  return isRecord(message) && message.type === type && message.parent_tool_use_id === null;
}

function claudeContent(message: Record<string, unknown>): Record<string, unknown>[] {
  const content = isRecord(message.message) ? message.message.content : null;
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

/**
 * `mcp__<server>__<tool>` as its parts; null for a built-in tool. Claude calls every MCP tool by
 * that name, Bastion's own servers included.
 */
export function claudeMcpToolName(name: unknown): { server: string; tool: string } | null {
  const match = typeof name === "string" ? /^mcp__(.+?)__(.+)$/s.exec(name) : null;
  return match ? { server: match[1], tool: match[2] } : null;
}

/**
 * Whether a Claude tool name is a tool of one of these MCP servers. With Bastion's servers it
 * tells Bastion's own tools, which are recorded where Bastion answers them, from native ones.
 */
export function isClaudeMcpToolOf(name: unknown, servers: Iterable<string>): boolean {
  if (typeof name !== "string") return false;
  for (const server of servers) {
    const prefix = `mcp__${server}__`;
    if (server && name.startsWith(prefix) && name.length > prefix.length) return true;
  }
  return false;
}

// --- Copilot -------------------------------------------------------------------------------------

/** The data of a Copilot `tool.execution_start` event as a call. */
export function copilotNativeToolCall(data: unknown): NativeToolCallItem | null {
  if (!isRecord(data) || typeof data.toolCallId !== "string" || !data.toolCallId) return null;
  return nativeToolCall(data.toolCallId, data.toolName, data.arguments);
}

/**
 * The data of a Copilot `tool.execution_complete` event as a result. The event has no tool name:
 * the caller passes the one from the start event. The output is the text the model was given
 * (`result.content`), then, when that is empty, the detailed text, the content blocks or the
 * structured content; binary results follow as placeholders. A failed tool gives its error
 * message, after any text it returned.
 */
export function copilotNativeToolResult(data: unknown, name?: string): NativeToolResultItem | null {
  if (!isRecord(data) || typeof data.toolCallId !== "string" || !data.toolCallId) return null;
  const failed = data.success === false || (data.success !== true && hasValue(data.error));
  const text = copilotResultText(data.result);
  if (!failed) return nativeToolResult(data.toolCallId, name, text, false);
  const error = isRecord(data.error)
    ? stringOf(data.error.message) || stringOf(data.error.code)
    : stringOf(data.error);
  const output = [text, text.includes(error) ? "" : error].filter((part) => part !== "");
  return nativeToolResult(data.toolCallId, name, output.join("\n"), true);
}

function copilotResultText(result: unknown): string {
  if (!isRecord(result)) return nativeToolOutputText(result);
  const text =
    stringOf(result.content) ||
    stringOf(result.detailedContent) ||
    (Array.isArray(result.contents) ? nativeToolOutputText(result.contents) : "") ||
    (hasValue(result.structuredContent) ? jsonText(result.structuredContent) : "");
  const binaries = Array.isArray(result.binaryResultsForLlm)
    ? result.binaryResultsForLlm
        .filter(isRecord)
        .map((binary) => placeholder(stringOf(binary.type) || "binary data", mediaType(binary)))
    : [];
  return [text, ...binaries].filter((part) => part !== "").join("\n");
}

// --- ACP (Gemini, Grok) --------------------------------------------------------------------------

/**
 * What an ACP agent has said so far about one tool call. A `tool_call` announces it and each
 * `tool_call_update` sends only the fields that changed, so the call and its result are read from
 * the merged state.
 */
export interface AcpToolCallState {
  toolCallId: string;
  /** The tool's programmatic name; most agents give only a title. */
  name?: string;
  title?: string;
  kind?: string;
  /** `pending` (input still streaming, or awaiting approval), `in_progress`, `completed`, `failed`. */
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: unknown[];
  locations?: unknown[];
}

/**
 * Merges a `tool_call`, a `tool_call_update` or the `toolCall` of a permission request into what
 * is known of the call. An absent or null field leaves the earlier value; `content` replaces the
 * earlier content. Null when the update names no tool call, or another one.
 */
export function mergeAcpToolCall(
  previous: AcpToolCallState | undefined,
  update: unknown,
): AcpToolCallState | null {
  if (!isRecord(update) || typeof update.toolCallId !== "string" || !update.toolCallId) return null;
  if (previous && previous.toolCallId !== update.toolCallId) return null;
  const state: AcpToolCallState = { ...previous, toolCallId: update.toolCallId };
  if (typeof update.name === "string" && update.name) state.name = update.name;
  if (typeof update.title === "string" && update.title) state.title = update.title;
  if (typeof update.kind === "string" && update.kind) state.kind = update.kind;
  if (typeof update.status === "string" && update.status) state.status = update.status;
  if (hasValue(update.rawInput)) state.rawInput = update.rawInput;
  if (hasValue(update.rawOutput)) state.rawOutput = update.rawOutput;
  if (Array.isArray(update.content)) state.content = update.content;
  if (Array.isArray(update.locations)) state.locations = update.locations;
  return state;
}

/** The agent reported the tool as running: its input is complete. */
export function isAcpToolCallRunning(state: AcpToolCallState): boolean {
  return state.status === "in_progress";
}

/** The agent reported how the tool ended. */
export function isAcpToolCallFinished(state: AcpToolCallState): boolean {
  return state.status === "completed" || state.status === "failed";
}

/**
 * An ACP tool call as a call. The name is the programmatic name when the agent gives one, else
 * the title, else the kind. The input is `rawInput`; an agent that sends none is recorded by what
 * it does say: the title, the kind and the files it touches.
 */
export function acpNativeToolCall(state: AcpToolCallState): NativeToolCallItem {
  const input = hasValue(state.rawInput)
    ? state.rawInput
    : {
        ...(state.title ? { title: state.title } : {}),
        ...(state.kind ? { kind: state.kind } : {}),
        ...(state.locations?.length ? { locations: state.locations } : {}),
      };
  return nativeToolCall(state.toolCallId, state.name || state.title || state.kind, input);
}

/**
 * The result of a finished ACP tool call, null while it has not ended. The output is the text of
 * its content (a diff in full, an image as a placeholder), else `rawOutput`.
 */
export function acpNativeToolResult(state: AcpToolCallState): NativeToolResultItem | null {
  if (!isAcpToolCallFinished(state)) return null;
  const content = state.content?.length ? nativeToolOutputText(state.content) : "";
  return nativeToolResult(
    state.toolCallId,
    acpNativeToolCall(state).name,
    content || nativeToolOutputText(state.rawOutput),
    state.status === "failed",
  );
}

/** How Bastion's own tools look in an ACP session. */
export interface AcpOwnTools {
  /** The names of the tools Bastion serves in the session (`openbot__send_message`, `ask_user`). */
  names: Iterable<string>;
  /** The name of Bastion's MCP server in the session. */
  server: string;
  /** What the agent puts before a tool of that server (`mcp_bastion_`, `bastion__`). */
  prefixes: Iterable<string>;
}

/**
 * Whether an ACP tool call is one of Bastion's own tools, which are recorded where Bastion
 * answers them. The programmatic name decides when the agent gives one. Without it the tool is
 * read from the call's id (Gemini: `<tool>-<time>-<n>`) and from the title: the word a title
 * starts with (`openbot__send_message: …`), Gemini's `<tool> (<server> MCP Server)`, or, for a
 * call the agent gives no kind (or `other`), a tool name anywhere in it. The title of a call of
 * another kind (execute, read, edit, …) is its subject: a command line that mentions a Bastion
 * tool is still a native call. An agent that names the tool nowhere is not recognised.
 */
export function isOwnAcpToolCall(state: AcpToolCallState, own: AcpOwnTools): boolean {
  const names = [...own.names];
  const prefixes = [...own.prefixes].filter((prefix) => prefix !== "");
  const namesOwnTool = (text: string) =>
    holdsToolName(text, names) || prefixes.some((prefix) => text.startsWith(prefix));
  if (state.name) return namesOwnTool(state.name);
  if (namesOwnTool(state.toolCallId)) return true;
  const title = state.title?.trim() ?? "";
  if (!title) return false;
  if (own.server && title.includes(`(${own.server} MCP Server)`)) return true;
  if (namesOwnTool(title.split(/\s/, 1)[0])) return true;
  return (state.kind === undefined || state.kind === "other") && holdsToolName(title, names);
}

/**
 * Whether the text holds one of the names as a whole tool name: `openbot__open` counts inside
 * `mcp_bastion_openbot__open-1765`, not inside `openbot__open_all` or `myopenbot__open`.
 */
export function holdsToolName(text: unknown, names: Iterable<string>): boolean {
  if (typeof text !== "string" || !text) return false;
  for (const name of names) {
    if (!name) continue;
    for (let index = text.indexOf(name); index >= 0; index = text.indexOf(name, index + 1)) {
      const before = text[index - 1] ?? "";
      const after = text[index + name.length] ?? "";
      if (!/[A-Za-z0-9]/.test(before) && !/[A-Za-z0-9_]/.test(after)) return true;
    }
  }
  return false;
}
