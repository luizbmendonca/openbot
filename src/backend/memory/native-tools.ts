import { isRecord } from "../protocol";
import { BASTION_MEMORY_NAMESPACE } from "./memory-tools";
import { BASTION_NOTEBOOK_NAMESPACE } from "./notebook-tools";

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
  /**
   * The ACP agent did not say what the tool was given: `input` is what the adapter wrote of the call
   * itself (its title, its kind, the files it touches). It cannot be told from the fields: a real
   * tool may take a `title` too.
   */
  inputIsDescription?: true;
  /**
   * The ACP agent gave no programmatic name: `name` is the title it shows, on one line and
   * shortened, so it cannot be told by comparing the two.
   */
  nameIsTitle?: true;
  /**
   * What an ACP agent says the call does (`execute`, `read`), when the input is not the adapter's
   * description, which holds it. See `isAcpTitleToolName`.
   */
  kind?: string;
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

/** The MCP servers Bastion runs for a Codex session that was started without their tools. */
const BRIDGED_SERVERS: ReadonlySet<unknown> = new Set([
  BASTION_MEMORY_NAMESPACE,
  BASTION_NOTEBOOK_NAMESPACE,
]);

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
 * - an MCP result (`content`, `structuredContent`) gives its blocks, then its structured content
 *   unless a block already says it;
 * - anything else is kept as JSON (see `jsonText`), also a record that has a field its block type
 *   does not define: the short form would lose it.
 */
export function nativeToolOutputText(output: unknown): string {
  return outputText(output, 0);
}

/** `depth`: how many `content` wrappers were opened to get here. */
function outputText(output: unknown, depth: number): string {
  if (output === undefined || output === null) return "";
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    if (output.length === 0) return "";
    return output.every(isBlock) ? blocksText(output, depth) : jsonText(output);
  }
  if (!isRecord(output)) return String(output);
  if (typeof output.type === "string" && BLOCK_FIELDS.has(output.type)) {
    return blockText(output, depth);
  }
  if (isMcpResult(output)) {
    const blocks = output.content as Record<string, unknown>[];
    return withStructuredContent(
      blocksText(blocks, depth),
      output.structuredContent ?? output.structured_content,
      blocks.map((block) => block.text),
    );
  }
  return jsonText(output);
}

/**
 * The text of a result followed by its structured content. MCP asks a tool that returns a
 * structure to repeat it as JSON text, and some servers wrap a plain text as `{ result: text }`:
 * a structure one of the texts already says is not repeated.
 */
function withStructuredContent(text: string, structured: unknown, texts: unknown[]): string {
  if (!hasValue(structured)) return text;
  if (texts.some((part) => typeof part === "string" && saysStructure(part, structured))) {
    return text;
  }
  const json = jsonText(structured);
  return text && json ? `${text}\n${json}` : text || json;
}

function saysStructure(text: string, structured: unknown): boolean {
  if (isRecord(structured) && structured.result === text && Object.keys(structured).length === 1) {
    return true;
  }
  try {
    return JSON.stringify(JSON.parse(text)) === JSON.stringify(structured);
  } catch {
    return false;
  }
}

/** Wrappers opened before the rest is kept as JSON: no agent nests more than one or two. */
const MAX_BLOCK_DEPTH = 32;

/** Notes for the client, not something the tool returned: a block is read without them. */
const CLIENT_NOTE_FIELDS = ["annotations", "_meta", "icons"];

/** The fields each block type defines (MCP, ACP v1, Claude, Copilot). */
const BLOCK_FIELDS = new Map<string, string[]>([
  ["text", ["text"]],
  ["image", ["data", "mimeType", "mime_type", "media_type", "uri", "url", "source"]],
  ["audio", ["data", "mimeType", "mime_type", "media_type", "uri", "url", "source"]],
  ["resource", ["resource", "uri", "text", "blob", "mimeType"]],
  ["resource_link", ["uri", "name", "mimeType"]],
  // ACP wraps the content of a tool call: content, diff, terminal, session.
  ["content", ["content"]],
  ["diff", ["path", "oldText", "newText"]],
  ["terminal", ["terminalId", "text", "exitCode", "cwd"]],
  ["session", ["sessionId"]],
  // Copilot: how a shell command ended.
  [
    "shell_exit",
    ["shellId", "exitCode", "cwd", "outputPreview", "outputFilePath", "outputTruncated"],
  ],
]);
const SOURCE_FIELDS = ["type", "data", "url", "media_type", "mimeType"];
const RESOURCE_FIELDS = ["uri", "text", "blob", "mimeType", "mime_type"];

/** Whether the record has no field with a value beyond these and the notes for the client. */
function hasOnly(record: Record<string, unknown>, fields: string[]): boolean {
  return Object.keys(record).every(
    (key) => fields.includes(key) || CLIENT_NOTE_FIELDS.includes(key) || !hasValue(record[key]),
  );
}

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

function blocksText(blocks: Record<string, unknown>[], depth: number): string {
  return blocks
    .map((block) => blockText(block, depth))
    .filter((text) => text !== "")
    .join("\n");
}

function blockText(block: Record<string, unknown>, depth: number): string {
  return knownBlockText(block, depth) ?? jsonText(block);
}

/** Null for a block that is not what its type says (or of an unknown type): it is kept as JSON. */
function knownBlockText(block: Record<string, unknown>, depth: number): string | null {
  const fields = BLOCK_FIELDS.get(block.type as string);
  if (!fields || !hasOnly(block, ["type", ...fields])) return null;
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : null;
    case "image":
    case "audio": {
      const source = isRecord(block.source) ? block.source : {};
      if (!hasOnly(source, SOURCE_FIELDS)) return null;
      const data = [block.data, source.data].filter(hasValue);
      if (!data.every(isPayload)) return null;
      const url = stringOf(block.url) || stringOf(block.uri) || stringOf(source.url);
      const embedded = dataUrlType(url);
      if (embedded !== null) return placeholder(block.type, mediaType(block) || embedded);
      return data.length || url ? placeholder(block.type, mediaType(block), url) : null;
    }
    case "resource": {
      const resource = isRecord(block.resource) ? block.resource : block;
      if (resource !== block && !hasOnly(resource, RESOURCE_FIELDS)) return null;
      const uri = stringOf(resource.uri);
      if (hasValue(resource.blob)) {
        if (!isPayload(resource.blob) || hasValue(resource.text)) return null;
        return placeholder("resource", uri, mediaType(resource));
      }
      if (typeof resource.text === "string") {
        return uri ? `${placeholder("resource", uri)}\n${resource.text}` : resource.text;
      }
      return uri ? placeholder("resource", uri, mediaType(resource)) : null;
    }
    case "resource_link": {
      const uri = stringOf(block.uri);
      const name = stringOf(block.name);
      if (!uri && !name) return null;
      return placeholder("resource link", uri, uri.includes(name) ? "" : name, mediaType(block));
    }
    case "content":
      return hasValue(block.content) && depth < MAX_BLOCK_DEPTH
        ? outputText(block.content, depth + 1)
        : null;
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
      return [withExitCode(stringOf(block.outputPreview), block.exitCode), shellOutputNote(block)]
        .filter((text) => text !== "")
        .join("\n");
    }
    default:
      return null;
  }
}

/** What Copilot says of a command's output it cut short or moved to a file; "" when neither. */
function shellOutputNote(block: Record<string, unknown>): string {
  const file = stringOf(block.outputFilePath);
  const notes = [
    block.outputTruncated === true ? "output cut short" : "",
    file ? `full output ${file}` : "",
  ].filter((note) => note !== "");
  return notes.length ? `[${notes.join("; ")}]` : "";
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

const NOT_BASE64 = /[^A-Za-z0-9+/_=\r\n-]/;
/** The smallest image there is takes more; anything shorter is kept as it is. */
const PAYLOAD_MIN_LENGTH = 32;
const BASE64_MIN_LENGTH = 2_048;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
const BASE64_SAMPLE_LENGTH = 512;
const BASE64_MIN_SYMBOLS = 24;
/** Encoded data has each symbol about once in 64; words have a separator every few letters. */
const BASE64_MAX_SEPARATORS = BASE64_SAMPLE_LENGTH / 16;

/** Whether a field that should hold base64 (an image's data, a resource's blob) really does. */
function isPayload(value: unknown): boolean {
  return typeof value === "string" && value.length >= PAYLOAD_MIN_LENGTH && !NOT_BASE64.test(value);
}

const DATA_URL_START = "data:";
const DATA_URL_ENCODING = ";base64";

/**
 * The media type of a `data:` URL that holds base64 and nothing else, else null. Read up to its
 * first comma without a pattern: one that looks for `;base64,` tries every length of a long text
 * that merely starts with `data:` (an event stream), and holds the app for minutes.
 */
function dataUrlType(value: string): string | null {
  if (value.slice(0, DATA_URL_START.length).toLowerCase() !== DATA_URL_START) return null;
  const comma = value.indexOf(",");
  if (comma < 0) return null;
  const header = value.slice(DATA_URL_START.length, comma);
  if (header.slice(-DATA_URL_ENCODING.length).toLowerCase() !== DATA_URL_ENCODING) return null;
  return NOT_BASE64.test(value.slice(comma + 1)) ? null : header.slice(0, header.indexOf(";"));
}

/**
 * Unbroken base64 of some length is encoded binary data (an image a tool generated), not text.
 * Encoded data uses most of the base64 alphabet, evenly; a long run of a few characters (a number,
 * hex, one repeated letter) does not, nor do words joined by one symbol (a path, a slug): they
 * stay as they are.
 */
function isEncodedBinary(value: string): boolean {
  if (value.length < BASE64_MIN_LENGTH || !BASE64.test(value)) return false;
  const sample = value.slice(0, BASE64_SAMPLE_LENGTH);
  return (
    new Set(sample).size >= BASE64_MIN_SYMBOLS &&
    ["-", "_", "/", "+"].every((symbol) => sample.split(symbol).length <= BASE64_MAX_SEPARATORS)
  );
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
    // Nested deeper than JSON.stringify can follow, or a cycle (no provider payload has one).
    try {
      json = deepJson(value);
    } catch {
      return "";
    }
  }
  return json === undefined ? "" : withRealBreaks(json);
}

/**
 * `\n`, `\t` and `\r` escapes as the characters they stand for; every other escape stays. A scan,
 * not a replace with a callback: megabytes of quotes and backslashes must not hold the app.
 */
function withRealBreaks(json: string): string {
  let text = "";
  let copied = 0;
  let index = json.indexOf("\\");
  while (index >= 0) {
    const real = REAL_BREAKS[json[index + 1]];
    if (real !== undefined) {
      text += json.slice(copied, index) + real;
      copied = index + 2;
    }
    index = json.indexOf("\\", index + 2);
  }
  return copied === 0 ? json : text + json.slice(copied);
}

const REAL_BREAKS: Record<string, string | undefined> = { n: "\n", t: "\t", r: "\r" };

/** The JSON `jsonText` writes, without recursion; an object met again is `"[repeated]"`. */
function deepJson(root: unknown): string {
  const parts: string[] = [];
  const seen = new WeakSet<object>();
  // What is left to write, last first: text as it is, or a value with its key.
  const rest: Array<string | { key: string; value: unknown }> = [{ key: "", value: root }];
  while (rest.length > 0) {
    const next = rest.pop() as (typeof rest)[number];
    if (typeof next === "string") {
      parts.push(next);
      continue;
    }
    const given = ownJson(next.value, next.key);
    // Told by the object given: a placeholder inside a record makes a copy of it.
    if (typeof given === "object" && given !== null) {
      if (seen.has(given)) {
        parts.push('"[repeated]"');
        continue;
      }
      seen.add(given);
    }
    const value = binaryAsPlaceholder(next.key, given);
    if (typeof value !== "object" || value === null) {
      parts.push(JSON.stringify(value) ?? "null");
      continue;
    }
    const inner: typeof rest = [];
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        if (index > 0) inner.push(",");
        inner.push({ key: String(index), value: item });
      }
    } else {
      for (const [key, item] of Object.entries(value)) {
        // As JSON.stringify: a field without a JSON value is left out.
        if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
        inner.push(`${inner.length ? "," : ""}${JSON.stringify(key)}:`, { key, value: item });
      }
    }
    parts.push(Array.isArray(value) ? "[" : "{");
    rest.push(Array.isArray(value) ? "]" : "}");
    for (let index = inner.length - 1; index >= 0; index -= 1) rest.push(inner[index]);
  }
  return parts.join("");
}

/** A value as its own `toJSON` gives it (a date), as JSON.stringify does. */
function ownJson(value: unknown, key: string): unknown {
  return isRecord(value) && typeof value.toJSON === "function" ? value.toJSON(key) : value;
}

/**
 * Puts a placeholder where a real binary payload is. A record that is nothing but the payload (an
 * image block, an embedded resource) becomes the placeholder; with other fields beside it only the
 * payload does, and a field that is merely named like one stays.
 */
function binaryAsPlaceholder(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") {
    const embedded = dataUrlType(value);
    if (embedded !== null) {
      const kind = /^(image|audio|video)\//i.exec(embedded)?.[1].toLowerCase();
      return placeholder(kind ?? "binary data", embedded);
    }
    if (isEncodedBinary(value)) return placeholder("binary data", `${value.length} characters`);
    return value;
  }
  if (!isRecord(value)) return value;
  if ((value.type === "image" || value.type === "audio") && isPayload(value.data)) {
    return (
      knownBlockText(value, 0) ?? { ...value, data: placeholder(value.type, mediaType(value)) }
    );
  }
  // An image's source (Claude).
  if (value.type === "base64" && isPayload(value.data)) {
    const data = placeholder("binary data", mediaType(value));
    return hasOnly(value, SOURCE_FIELDS) && !hasValue(value.url) ? data : { ...value, data };
  }
  // An embedded binary resource (MCP, ACP). Nothing says its type, so the blob has to look encoded.
  if (
    typeof value.blob === "string" &&
    isEncodedBinary(value.blob) &&
    hasOnly(value, ["uri", "blob", "mimeType", "mime_type"])
  ) {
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
 * (Bastion's own tools), for a call to Bastion's own memory or notebook server and for an item without an id. Only `type`, `id`, `command`, `server`,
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
  // A tool that the session has through Bastion's bridge: recorded where it is answered.
  if (item.type === "mcpToolCall" && BRIDGED_SERVERS.has(item.server)) return [];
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
 * can leave Bastion's own tools out of results as well.
 *
 * The output is what the model was given, the block's content. Claude Code shortens a large one to
 * a preview and may keep more of it in the message's `tool_use_result`: the longer text is
 * recorded, with where Claude Code saved the whole output (Bastion does not read that file).
 */
export function claudeNativeToolResults(
  message: unknown,
  nameOf?: (callId: string) => string | undefined,
): NativeToolResultItem[] {
  if (!isTopLevelClaudeMessage(message, "user") || message.isReplay === true) return [];
  const results: NativeToolResultItem[] = [];
  const blocks = claudeContent(message).filter((block) => block.type === "tool_result");
  for (const block of blocks) {
    const callId = block.tool_use_id;
    if (typeof callId !== "string" || !callId) continue;
    const given = nativeToolOutputText(block.content);
    // `tool_use_result` does not say which block it belongs to: it is read only beside a single one.
    const output = blocks.length === 1 ? claudeFullerText(given, message.tool_use_result) : given;
    results.push(nativeToolResult(callId, nameOf?.(callId), output, block.is_error === true));
  }
  return results;
}

/** The text given to the model or the tool's own one, the longer, and the file with all of it. */
function claudeFullerText(given: string, toolUseResult: unknown): string {
  const own = claudeOwnText(toolUseResult);
  // Claude Code trims what it gives the model: blank lines at the ends say nothing more.
  const text = own.trim().length > given.trim().length ? own : given;
  const saved = claudeSavedOutput(given, toolUseResult);
  if (!saved || text.includes(saved.path)) return text;
  const note = placeholder("full output", saved.path, saved.size ? `(${saved.size})` : "");
  return text ? `${text.trimEnd()}\n${note}` : note;
}

/**
 * The text a tool returned, from its structured result (`tool_use_result`); "" for a result that
 * holds none, or that holds something else beside it: the `content` of a written file is what the
 * tool was asked, and the `stdout` of an image is its data.
 */
function claudeOwnText(result: unknown): string {
  // An error, which Claude Code gives the model without this word.
  if (typeof result === "string") return result.replace(/^Error: /, "");
  // An MCP tool: its blocks.
  if (Array.isArray(result)) return result.every(isBlock) ? nativeToolOutputText(result) : "";
  if (!isRecord(result)) return "";
  // A shell.
  if (typeof result.stdout === "string" || typeof result.stderr === "string") {
    if (result.isImage === true) return "";
    return [stringOf(result.stdout).trimEnd(), stringOf(result.stderr)]
      .filter((part) => part !== "")
      .join("\n");
  }
  // An MCP tool or a sub-agent, a file search, a web page.
  if (Array.isArray(result.content)) {
    return result.content.every(isBlock) ? nativeToolOutputText(result.content) : "";
  }
  if (typeof result.mode === "string" && typeof result.content === "string") return result.content;
  return stringOf(result.result);
}

const CLAUDE_SAVED_OUTPUT = "<persisted-output>";
/** More than the two lines that say where the output was saved, before its preview. */
const CLAUDE_SAVED_NOTICE_LENGTH = 8_192;

/** The file Claude Code saved a large output to, from the tool's result or the text it gave. */
function claudeSavedOutput(given: string, result: unknown): { path: string; size: string } | null {
  if (isRecord(result) && stringOf(result.persistedOutputPath)) {
    const size = result.persistedOutputSize;
    return {
      path: stringOf(result.persistedOutputPath),
      size: typeof size === "number" ? `${size} bytes` : "",
    };
  }
  if (!given.startsWith(CLAUDE_SAVED_OUTPUT)) return null;
  const notice = given.slice(0, CLAUDE_SAVED_NOTICE_LENGTH);
  const match = /^Output too large \(([^)\n]*)\)\. Full output saved to: (.+)$/m.exec(notice);
  return match ? { path: match[2].trim(), size: match[1] } : null;
}

/**
 * Why the tools answered in a Claude `user` message did not return an output of their own, by call
 * id (`tool_result_meta`, Claude Code 2.1.228 and later): `user-rejected`, `interrupted`,
 * `permission-rule`... A tool that ran to its end, or an older Claude Code, has none.
 */
export function claudeNonExecutionKinds(message: unknown): Map<string, string> {
  const kinds = new Map<string, string>();
  if (!isRecord(message) || !Array.isArray(message.tool_result_meta)) return kinds;
  for (const meta of message.tool_result_meta) {
    if (!isRecord(meta) || typeof meta.id !== "string") continue;
    if (typeof meta.non_execution_kind === "string") kinds.set(meta.id, meta.non_execution_kind);
  }
  return kinds;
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
 * the caller passes the one from the start event. Copilot may shorten the text it gives the model
 * (`result.content`), so the detailed text is recorded when it is the longer one; without either,
 * the content blocks. Then come the structured content, what Copilot says of an output it cut
 * short or moved to a file (Bastion does not read that file), and binary results as placeholders.
 * A failed tool gives its error message, after any text it returned.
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
  const content = stringOf(result.content);
  const detailed = stringOf(result.detailedContent);
  const text = detailed.length > content.length ? detailed : content;
  const blocks = Array.isArray(result.contents) ? result.contents : [];
  // The blocks say themselves that an output was cut, when they are the result.
  const notes = text
    ? blocks
        .filter((block) => isRecord(block) && block.type === "shell_exit")
        .filter((block) => !stringOf(block.outputFilePath) || !text.includes(block.outputFilePath))
        .map(shellOutputNote)
    : [];
  const binaries = Array.isArray(result.binaryResultsForLlm)
    ? result.binaryResultsForLlm
        .filter(isRecord)
        .map((binary) =>
          placeholder(
            stringOf(binary.type) || "binary data",
            mediaType(binary),
            stringOf(binary.description),
          ),
        )
    : [];
  return [
    withStructuredContent(text || nativeToolOutputText(blocks), result.structuredContent, [
      content,
      detailed,
      ...blocks.map((block) => (isRecord(block) ? block.text : null)),
    ]),
    ...notes,
    ...binaries,
  ]
    .filter((part) => part !== "")
    .join("\n");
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
 * it does say: the title, the kind and the files it touches, and that input is marked as such. So is
 * a name that is only the title. The kind, when there is one, is always told: in that description, or
 * beside the arguments.
 */
export function acpNativeToolCall(state: AcpToolCallState): NativeToolCallItem {
  const given = hasValue(state.rawInput);
  const input = given
    ? state.rawInput
    : {
        ...(state.title ? { title: state.title } : {}),
        ...(state.kind ? { kind: state.kind } : {}),
        ...(state.locations?.length ? { locations: state.locations } : {}),
      };
  const call: NativeToolCallItem = {
    ...nativeToolCall(state.toolCallId, state.name || state.title || state.kind, input),
    ...(given ? {} : { inputIsDescription: true }),
    ...(given && state.kind ? { kind: state.kind } : {}),
  };
  return state.name || !state.title ? call : { ...call, nameIsTitle: true };
}

/**
 * Whether the title of an ACP call may be the name of its tool: a call the agent gives a kind is
 * titled by what it does (`grep -rn name src/`), and a name in it is only its subject.
 */
export function isAcpTitleToolName(kind: unknown): boolean {
  return kind === undefined || kind === null || kind === "other";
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
 * answers them. Only the exact forms a call to Bastion's server takes count; a text that merely
 * mentions a tool is a native call's subject (a search for its name, a file called like it):
 * - the programmatic name, which decides when the agent gives one: the tool's own, alone or after
 *   what the agent puts before it (`mcp_bastion_ask_user`);
 * - the call's id: that name, alone or as `<name>-<time>-<n>` (Gemini);
 * - for a call the agent gives no kind (or `other`), the title: that name, alone or as
 *   `<name>: ...` or `<name>(...)`, or Gemini's `<tool> (<server> MCP Server)`.
 * An agent that names the tool in none of these is not recognised.
 */
export function isOwnAcpToolCall(state: AcpToolCallState, own: AcpOwnTools): boolean {
  const names = new Set(own.names);
  const prefixes = [...own.prefixes].filter((prefix) => prefix !== "");
  const isOwnName = (text: string) =>
    names.has(text) ||
    prefixes.some((prefix) => text.startsWith(prefix) && names.has(text.slice(prefix.length)));
  if (state.name) return isOwnName(state.name);
  if (isOwnName(state.toolCallId.replace(/(?:-\d+){1,2}$/, ""))) return true;
  if (!isAcpTitleToolName(state.kind)) return false;
  const title = state.title?.trim() ?? "";
  if (!title) return false;
  const mark = ` (${own.server} MCP Server)`;
  if (own.server && title.endsWith(mark) && /^\S+$/.test(title.slice(0, -mark.length))) return true;
  return isOwnName(/^[^\s:(]+(?=$|[:(])/.exec(title)?.[0] ?? "");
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
