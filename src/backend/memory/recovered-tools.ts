import { isRecord, type ThreadResponse } from "../protocol";
import {
  isMemoryTime,
  type MemoryEventInput,
  type MemoryMeta,
  messageKey,
  toolCallKey,
  toolResultKey,
  visibilityFor,
} from "./events";
import type { RecordedEvent } from "./history-import";
import { BASTION_MEMORY_NAMESPACE, isMemoryToolCall, MEMORY_TOOL_NAMES } from "./memory-tools";
import { NAMING_PROVIDERS } from "./native-capture";
import {
  codexNativeToolItems,
  holdsToolName,
  isAcpTitleToolName,
  type NativeToolCallItem,
  type NativeToolItem,
  type NativeToolResultItem,
  nativeToolCall,
  nativeToolInputText,
  nativeToolResult,
} from "./native-tools";
import {
  BASTION_NOTEBOOK_NAMESPACE,
  isNotebookToolCall,
  NOTEBOOK_TOOL_NAMES,
} from "./notebook-tools";

/**
 * The tool calls and results from before Bastion kept a record, as far as the provider's stored
 * session still returns them, as entries of origin `recovered`.
 *
 * An adapter reads a stored session into `StoredTurn`s, and `recoveredEvents` says what of them the
 * record lacks. An entry has the key, the shape and the filters that live capture would have given
 * it, so recovering twice writes nothing twice.
 *
 * Pure code: adapters import the types, so nothing here may load node:sqlite.
 */

// --- What an adapter gives -----------------------------------------------------------------------

/** One tool call, or one result, of a stored turn. */
export interface StoredTool {
  /** Text only: an image is a placeholder. */
  item: NativeToolItem;
  /** One of Bastion's own tools. A result without it takes that of its call. */
  own?: { namespace: string | null; tool: string };
  /** When the provider says it happened, in epoch milliseconds. */
  at: number | null;
}

/** A turn of a stored session, its tools in the order they were used. */
export interface StoredTurn {
  /** The id live capture would know the turn by. */
  turnId: string;
  at: number | null;
  running: boolean;
  tools: StoredTool[];
}

/** `later`: it cannot be read now without disturbing the agent. */
export type StoredToolsReading =
  | { state: "read"; turns: StoredTurn[] }
  | { state: "gone" }
  | { state: "later" };

/** An adapter that can give them. Codex has none: its `thread/read` holds them. */
export interface StoredToolsClient {
  /** `current`: the session the agent is on now. */
  readStoredTools(threadId: string, options: { current: boolean }): Promise<StoredToolsReading>;
}

/*
 * These three repeat constants of ./agent-memory, which loads node:sqlite. A test keeps them equal.
 */
/** Stands for an image in a result of one of Bastion's tools. */
export const RECOVERED_IMAGE_PLACEHOLDER = "[image]";
/** Stands for an answer that may be to a question marked secret. */
export const RECOVERED_SECRET_PLACEHOLDER = "[secret]";
/** The tool name a question to the person is recorded under, whatever the provider calls its own. */
export const RECOVERED_QUESTION_TOOL = "ask_user";

// --- Codex ---------------------------------------------------------------------------------------

/**
 * The tools of a Codex session, as `thread/read` gives it with its turns. A session written by
 * 0.150.0 or older holds only MCP calls and file changes; only the newest versions date each item.
 */
export function codexStoredTurns(thread: ThreadResponse["thread"]): StoredTurn[] {
  const turns: unknown = thread?.turns;
  if (!Array.isArray(turns)) return [];
  return turns.flatMap((turn): StoredTurn[] => {
    if (!isRecord(turn) || typeof turn.id !== "string" || !turn.id) return [];
    const items: unknown[] = Array.isArray(turn.items) ? turn.items : [];
    const tools = items.flatMap(codexStoredTools);
    // An item stands where its call was made, with the result beside it: of two calls made at once,
    // the second one comes after the result of the first. Their times tell the real order.
    if (tools.every(({ at }) => at !== null)) {
      tools.sort((left, right) => Number(left.at) - Number(right.at));
    }
    return [
      {
        turnId: turn.id,
        // In seconds, where the items have milliseconds.
        at: typeof turn.startedAt === "number" ? turn.startedAt * 1_000 : null,
        running: turn.status === "inProgress",
        tools,
      },
    ];
  });
}

function codexStoredTools(item: unknown): StoredTool[] {
  if (!isRecord(item)) return [];
  const started = usableTime(item.startedAtMs);
  const completed = usableTime(item.completedAtMs);
  // Never before its call, or the order of times would put it there.
  const ended = completed === null ? null : Math.max(completed, started ?? 0);
  const timed = (tool: NativeToolItem) => ({
    item: tool,
    at: tool.type === "toolCall" ? started : ended,
  });
  if (item.type !== "dynamicToolCall") {
    // One that was cut off keeps the state it had: it has no result.
    return codexNativeToolItems(item, item.status !== "inProgress").map(timed);
  }
  if (typeof item.id !== "string" || !item.id || typeof item.tool !== "string" || !item.tool) {
    return [];
  }
  const own = {
    namespace: typeof item.namespace === "string" && item.namespace ? item.namespace : null,
    tool: item.tool,
  };
  const name = ownName(own);
  const items: NativeToolItem[] = [nativeToolCall(item.id, name, item.arguments)];
  if (Array.isArray(item.contentItems) && item.status !== "inProgress") {
    const isError = item.success === false || item.status === "failed";
    items.push(nativeToolResult(item.id, name, ownResultText(item.contentItems), isError));
  }
  return items.map((tool) => ({ ...timed(tool), own }));
}

/** What a tool of Bastion's returned, as live capture records it. */
function ownResultText(content: readonly unknown[]): string {
  return content
    .map((part) => {
      if (!isRecord(part)) return asJson(part);
      if (part.type === "inputText" && typeof part.text === "string") return part.text;
      return part.type === "inputImage" ? RECOVERED_IMAGE_PLACEHOLDER : asJson(part);
    })
    .join("\n");
}

// --- What the record lacks -----------------------------------------------------------------------

/** The tool an agent messages other agents with. The import brings its calls, without results. */
const SEND_MESSAGE_TOOL = "openbot.send_message";
/** The provider whose stored calls of Bastion's tools have the ids they had live. */
const SAME_ID_PROVIDER = "codex";

/**
 * The entries of these turns, in the session's order, that the record lacks. `recorded` is what the
 * record holds (`Registro.recorded()`), of every origin.
 */
export function recoveredEvents(
  turns: readonly StoredTurn[],
  context: {
    provider: string;
    recorded: readonly RecordedEvent[];
    now: number;
    /** The time of the record's first live entry. Null when it has none, or a clock of its own. */
    firstLiveAt: number | null;
  },
): MemoryEventInput[] {
  const { provider, now, firstLiveAt } = context;
  const known = recordedTools(context.recorded, provider);
  const times = turnTimes(turns, known.messageAt);
  const tools = new Map<string, Tool>();
  const events: MemoryEventInput[] = [];
  for (const [index, turn] of turns.entries()) {
    // From here on live capture was there.
    if (known.liveTurns.has(turn.turnId)) break;
    if (turn.running) continue;
    let previous = 0;
    for (const stored of turn.tools) {
      const { item } = stored;
      const callId = item.type === "toolCall" ? item.id : item.callId;
      const tool = item.type === "toolCall" ? calledTool(item, stored.own) : tools.get(callId);
      if (item.type === "toolCall" && tool) tools.set(callId, tool);
      const used = tool ?? unseenTool(item, stored.own);
      if (!used || used.isLookup || known.liveCalls.has(callId)) continue;
      const isImported =
        provider !== SAME_ID_PROVIDER &&
        used.own &&
        used.name === SEND_MESSAGE_TOOL &&
        known.importedTurns.has(turn.turnId);
      if (isImported) continue;
      const key =
        item.type === "toolCall"
          ? toolCallKey(turn.turnId, callId)
          : toolResultKey(turn.turnId, callId);
      if (known.keys.has(key)) continue;

      const own = usableTime(stored.at);
      const time = own === null ? times[index] : { at: own, isLatest: false };
      if (!time) continue;
      if (firstLiveAt !== null && time.at > firstLiveAt && !time.isLatest) continue;
      const latest = time.isLatest && firstLiveAt !== null ? Math.min(now, firstLiveAt) : now;
      const at = Math.max(previous, Math.min(time.at, latest));
      previous = at;
      known.keys.add(key);
      events.push({
        key,
        at,
        origin: "recovered",
        turnId: turn.turnId,
        callId,
        tool: used.name,
        provider,
        ...(item.type === "toolCall" ? callPart(item, used) : resultPart(item, used)),
        ...metaOf(item, used, provider, at !== own),
      });
    }
  }
  return events;
}

/** The time as an entry may have it, or null: a provider that knows none may say 0. */
function usableTime(at: unknown): number | null {
  return isMemoryTime(at) && at >= 1 ? Math.trunc(at) : null;
}

/** How the key of a message begins, before its id. */
const MESSAGE_KEY = messageKey("");

/** What the record tells of the tools already in it. */
function recordedTools(recorded: readonly RecordedEvent[], provider: string) {
  const keys = new Set<string>();
  const liveTurns = new Set<string>();
  const liveCalls = new Set<string>();
  const importedTurns = new Set<string>();
  const messageAt = new Map<string, number>();
  for (const event of recorded) {
    const { key, kind, origin } = event;
    keys.add(key);
    // A delivered message names no turn. Its key holds its id, which is that of the turn it opened
    // on every provider but Codex.
    const turnId =
      event.turnId ??
      (kind === "message" && key.startsWith(MESSAGE_KEY) ? key.slice(MESSAGE_KEY.length) : null);
    if (!turnId) continue;
    if (kind === "message") {
      messageAt.set(turnId, Math.min(event.at, messageAt.get(turnId) ?? event.at));
    }
    if (origin === "import" && kind === "tool_call") importedTurns.add(turnId);
    if (origin !== "live") continue;
    liveTurns.add(turnId);
    // The turn may have another id in the session: after a compaction Claude opens one that live
    // capture never saw, and it holds tools of the turn that was running.
    if (event.provider !== provider) continue;
    for (const start of [toolCallKey(turnId, ""), toolResultKey(turnId, "")]) {
      if (key.startsWith(start)) liveCalls.add(key.slice(start.length));
    }
  }
  return { keys, liveTurns, liveCalls, importedTurns, messageAt };
}

interface TurnTime {
  at: number;
  /**
   * It is the time of a later turn: this one was over by then. So it says nothing of whether live
   * capture saw this turn.
   */
  isLatest: boolean;
}

/**
 * The time of each turn, for the tools that have none: its own, else that of its recorded message,
 * else that of the nearest earlier turn that has one, else of the nearest later one.
 */
function turnTimes(
  turns: readonly StoredTurn[],
  messageAt: ReadonlyMap<string, number>,
): Array<TurnTime | null> {
  const own = turns.map(({ at, turnId }) => usableTime(at) ?? messageAt.get(turnId) ?? null);
  const first = own.find((at) => at !== null) ?? null;
  let earlier: number | null = null;
  return own.map((at) => {
    earlier = at ?? earlier;
    if (earlier !== null) return { at: earlier, isLatest: false };
    return first === null ? null : { at: first, isLatest: true };
  });
}

// --- One tool ------------------------------------------------------------------------------------

/** What a call tells of its tool, for itself and for its result. */
interface Tool {
  name: string;
  /** One of Bastion's tools. */
  own: boolean;
  /** A memory or notebook tool: what it returned is a copy of what the record or a note holds. */
  isLookup: boolean;
  /** It asks the person; `questions` null when what it asked cannot be read. */
  question: { questions: Question[] | null } | null;
}

interface Question {
  header: string;
  question: string;
  options?: unknown[];
  multiSelect?: true;
  isSecret?: true;
}

/** The names of memory and notebook tools, as a provider writes them. */
const LOOKUP_NAMES = [
  ...MEMORY_TOOL_NAMES.map((tool) => [BASTION_MEMORY_NAMESPACE, tool]),
  ...NOTEBOOK_TOOL_NAMES.map((tool) => [BASTION_NOTEBOOK_NAMESPACE, tool]),
].flatMap(([namespace, tool]) => [`${namespace}__${tool}`, `${namespace}.${tool}`]);
/** Bastion's own on ACP and Copilot, Claude's, and Codex's as a tool and as an item. */
const QUESTION_NAMES: ReadonlySet<string> = new Set([
  RECOVERED_QUESTION_TOOL,
  "AskUserQuestion",
  "request_user_input",
  "requestUserInput",
]);

function ownName({ namespace, tool }: NonNullable<StoredTool["own"]>): string {
  return namespace ? `${namespace}.${tool}` : tool;
}

function calledTool(call: NativeToolCallItem, own: StoredTool["own"]): Tool {
  // A title of an ACP call that has a kind says what it does: a name in it is only its subject.
  const isNamed = Boolean(own) || !call.nameIsTitle || isAcpTitleToolName(kindOf(call));
  return toolNamed(call.name, own, isNamed, () => readQuestions(call.input));
}

/**
 * The tool of a result whose call was not seen. Null when nothing names it: nobody can tell then
 * that it is no answer to a secret question, nor a lookup.
 */
function unseenTool(item: NativeToolItem, own: StoredTool["own"]): Tool | null {
  return own || item.type === "toolCall" || item.name
    ? toolNamed(item.type === "toolCall" ? item.name : (item.name ?? ""), own, true, () => null)
    : null;
}

function toolNamed(
  given: string,
  own: StoredTool["own"],
  isNamed: boolean,
  questions: () => Question[] | null,
): Tool {
  const name = own ? ownName(own) : given;
  // The name itself, or the start of a title: `ask_user: which one?`.
  const word = isNamed ? (/^[^\s:(]+/.exec(name)?.[0] ?? "") : "";
  if (QUESTION_NAMES.has(word)) {
    // Live, a question is Bastion's, whatever the provider calls it.
    return {
      name: RECOVERED_QUESTION_TOOL,
      own: true,
      isLookup: false,
      question: { questions: questions() },
    };
  }
  const isLookup = own
    ? isMemoryToolCall(own) || isNotebookToolCall(own)
    : holdsToolName(word, LOOKUP_NAMES);
  return { name, own: Boolean(own), isLookup, question: null };
}

/** The kind of an ACP call: beside its input, or in the description the adapter wrote for it. */
function kindOf(call: NativeToolCallItem): string | null {
  if (call.kind) return call.kind;
  const said = call.inputIsDescription && isRecord(call.input) ? call.input.kind : null;
  return typeof said === "string" && said ? said : null;
}

/**
 * What a question tool asked, as live capture writes it, or null when some of it cannot be read:
 * a list of questions (Claude, Codex), or one question with its choices (Copilot, ACP).
 */
function readQuestions(input: unknown): Question[] | null {
  const given = parsed(input);
  if (!isRecord(given)) return null;
  const list: unknown = given.questions ?? [
    { ...given, options: Array.isArray(given.choices) ? given.choices : given.options },
  ];
  if (!Array.isArray(list) || !list.length) return null;
  const questions: Question[] = [];
  for (const item of list) {
    if (!isRecord(item) || typeof item.question !== "string" || !item.question.trim()) return null;
    const isSecret = [item.isSecret, item.is_secret, item.secret].some(Boolean);
    questions.push({
      header: typeof item.header === "string" ? item.header : "Question",
      question: item.question,
      ...(Array.isArray(item.options) && item.options.length
        ? {
            options: item.options.map((option) =>
              typeof option === "string" ? { label: option, description: "" } : option,
            ),
          }
        : {}),
      ...(item.multiSelect === true ? { multiSelect: true } : {}),
      ...(isSecret ? { isSecret: true } : {}),
    });
  }
  return questions;
}

function parsed(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** What was asked. Never an answer that the provider wrote into the arguments of the call. */
function questionText(input: unknown, questions: Question[] | null): string {
  if (questions) return asJson({ questions });
  if (!isRecord(input)) return nativeToolInputText(input);
  const { answers: _, ...asked } = input;
  return asJson(asked);
}

type EventPart = Pick<MemoryEventInput, "kind" | "actor" | "visibility" | "text">;

function callPart(item: NativeToolCallItem, tool: Tool): EventPart {
  return {
    kind: "tool_call",
    actor: "agent",
    visibility: visibilityFor("tool_call"),
    text: tool.question
      ? questionText(item.input, tool.question.questions)
      : tool.own && typeof item.input !== "string"
        ? asJson(item.input)
        : nativeToolInputText(item.input),
  };
}

function resultPart(item: NativeToolResultItem, { question }: Tool): EventPart {
  const isKept = !question || question.questions?.every(({ isSecret }) => !isSecret) === true;
  return {
    kind: "tool_result",
    actor: "tool",
    visibility: visibilityFor("tool_result"),
    text: isKept ? item.output : RECOVERED_SECRET_PLACEHOLDER,
  };
}

function metaOf(
  item: NativeToolItem,
  tool: Tool,
  provider: string,
  isApproximate: boolean,
): { meta?: MemoryMeta } {
  const meta: MemoryMeta = {};
  if (!tool.own) meta.native = true;
  if (item.type === "toolResult") {
    if (item.isError) meta.isError = true;
  } else if (!tool.own) {
    const kind = kindOf(item);
    if (kind) meta.kind = kind;
    // As live: whose words the arguments of an ACP call are.
    if (item.inputIsDescription) meta.input = "description";
    else if (!NAMING_PROVIDERS.has(provider)) meta.input = "arguments";
  }
  if (isApproximate) meta.approximateTime = true;
  return Object.keys(meta).length ? { meta } : {};
}

/** A value as JSON; one that JSON cannot hold, as its string. */
function asJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return String(value);
  }
}
