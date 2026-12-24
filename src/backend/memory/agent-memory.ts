import type {
  AgentPromptQuestion,
  ConversationBreak,
  ConversationMessage,
  QueueDelivery,
} from "../../shared/ipc";
import { isAgentProviderId, providerLabel } from "../../shared/providers";
import {
  type DynamicToolCallParams,
  type DynamicToolResult,
  isRecord,
  type RequestId,
} from "../protocol";
import { CLOCK_LINE_PREFIX, isTimeZone, systemTimeZone } from "./clock";
import {
  type MemoryEvent,
  type MemoryEventInput,
  type MemoryMarkerType,
  type MemoryMeta,
  markerKey,
  promptKey,
  toolCallKey,
  toolResultKey,
  visibilityFor,
} from "./events";
import {
  answerEvent,
  type EventStamp,
  eventBatches,
  HISTORY_FUTURE_TOLERANCE_MS,
  HISTORY_IMPORT_DONE,
  HISTORY_IMPORT_META_KEY,
  importEventsToWrite,
  type MemoryMessageDetails,
  messageEvent,
  providerSwitchEvent,
  type RecordedEvent,
  type SweepCandidate,
  sweepEvents,
  turnsToCompare,
} from "./history-import";
import {
  BASTION_MEMORY_NAMESPACE,
  isMemoryToolCall,
  MEMORY_TOOL_UNAVAILABLE_TEXT,
  type MemoryToolOutcome,
  runMemoryTool,
} from "./memory-tools";
import { type CapturedNativeTool, NativeToolCapture } from "./native-capture";
import { nativeToolInputText, nativeToolItems } from "./native-tools";
import {
  type MemoryEventFilter,
  type MemoryRemoval,
  MemoryUnavailableError,
  type Registro,
} from "./registro";

/**
 * What the agent service calls to keep each agent's memory record as its conversation happens:
 * every method takes what was just said or done and records it as one event. When a record is
 * first opened it also gets what Bastion already held of the conversation (the import), and later
 * what a reading of the provider's session shows and the record lacks (the sweep).
 *
 * A turn never waits for memory and never fails because of it. A capture method builds its event,
 * queues it and returns; the event is written afterwards, in call order. No method throws. When a
 * record cannot be written, the events of that moment are lost, the person is told once, and the
 * turn goes on as if memory did not exist.
 *
 * It also answers the memory tools an agent calls (`lookup`), always from that agent's own record,
 * and tells which turns looked into memory (`lookups`), for the line the conversation shows. A
 * lookup is the one thing of a turn that waits for memory: for its own answer, and not for long.
 */

/** The code of the error event that says an agent's memory record cannot be written. */
export const MEMORY_UNAVAILABLE_CODE = "memory_unavailable";
/** Its text: always the same, with nothing of the conversation or of the failure in it. */
export const MEMORY_UNAVAILABLE_TEXT =
  "Bastion could not record this conversation in memory. The conversation continues; what is said now may not be searchable later.";
/**
 * The text of the same event when only the memory tools cannot be given to the agent's session:
 * the conversation is still recorded.
 */
export const MEMORY_SEARCH_UNAVAILABLE_TEXT =
  "Bastion could not give this agent its memory search right now. The conversation continues; the agent may not find what was said earlier.";
/** In the details of a memory tool's result: the record did not answer it. */
const NOT_CONSULTED = "notConsulted";
/** How many turns' texts are read from a record at a time. */
const COMPARED_TURNS = 200;
/** Stands for an image in a recorded tool result. */
export const MEMORY_IMAGE_PLACEHOLDER = "[image]";
/** Stands for the answer to a prompt question marked secret. */
export const MEMORY_SECRET_PLACEHOLDER = "[secret]";
/** The tool name a prompt question is recorded under, whatever the provider calls its own. */
export const MEMORY_PROMPT_TOOL = "ask_user";

/**
 * What the standing instructions of an agent, and of a standalone thread, say about its memory
 * and about the clock line that heads each message. Sessions that are neither (a research child,
 * a workflow step, a setup assistant) have no memory tools and never get it.
 */
export const MEMORY_STANDING_INSTRUCTIONS = `Bastion keeps a searchable, dated record of this whole conversation, tool results included. Your context may have been shortened: before saying you do not remember, or when something from earlier seems missing, use ${BASTION_MEMORY_NAMESPACE}.search, then ${BASTION_MEMORY_NAMESPACE}.open for a full entry or ${BASTION_MEMORY_NAMESPACE}.timeline for a period. Say when the information is from and where it came from; if nothing is found, say so and do not guess. Each message starts with a ${CLOCK_LINE_PREFIX} line with the current local date and time; the person did not write it.`;

/**
 * The longest a memory tool waits for its answer. A record answers in milliseconds; one that does
 * not open in this time counts as unavailable, so a lookup never holds its turn for long.
 */
export const MEMORY_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * The longest the reading of a conversation waits for the lookups its record holds. They are
 * read in milliseconds; when they are not, the conversation is shown without them and gets their
 * lines once they are read.
 */
export const MEMORY_LOOKUPS_READ_WAIT_MS = 2_000;

/**
 * The longest a stop, a deletion or a creation waits for memory. A record that is stuck (a disk or
 * a synced folder that does not answer) must not keep Bastion from quitting.
 */
export const MEMORY_SETTLE_WAIT_MS = 5_000;

/**
 * How much text an agent may have waiting to be written, in bytes of UTF-8. Events are written in
 * milliseconds: this much waits only for a record that is stuck, and what comes after it is lost
 * instead of filling the memory of the app.
 */
export const MEMORY_PENDING_BYTES = 64 * 1024 * 1024;

/**
 * The provider that completes each answer by itself. The others complete their one answer in the
 * same step as the turn, whatever the turn's status: see `turnEnded`.
 */
const ANSWER_COMPLETING_PROVIDER = "codex";

/**
 * What AgentMemory needs of an agent's record: it writes events, answers the memory tools, reads
 * back which turns looked into memory and what is recorded, and keeps the flag of the import.
 */
export type AgentMemoryRegistro = Pick<
  Registro,
  | "append"
  | "appendMany"
  | "search"
  | "open"
  | "timeline"
  | "summary"
  | "events"
  | "recorded"
  | "getMeta"
  | "setMeta"
>;

/** What AgentMemory needs of the memory store; MemoryStore provides it. */
export interface AgentMemoryStore {
  registro(botId: string): Promise<AgentMemoryRegistro>;
  /** See `MemoryStore.delete`: `request` calls the removal off, and tells when the record left. */
  delete(botId: string, request?: MemoryRemoval): Promise<void>;
  close(): Promise<void>;
  /** Removes the files that earlier deletions could not. */
  removeLeftovers?(): Promise<void>;
}

export interface AgentMemoryOptions {
  /** The provider an agent is on, or null when there is no such agent: nothing is recorded then. */
  providerOf: (botId: string) => string | null;
  /** Called once per failure episode of an agent, at its first write that fails. */
  onUnavailable: (botId: string) => void;
  /**
   * The events of what Bastion already holds of an agent's conversation (see `historyEvents`),
   * read when its record is opened and the import is not over. Called with the time of the import
   * and answered in the same step. Nothing is imported when absent.
   */
  history?: (botId: string, now: number) => MemoryEventInput[];
  /** The clock of event times and of the periods a memory tool reads; `Date.now` when absent. */
  now?: () => number;
  /**
   * The IANA time zone that memory tools read and show dates in; the system's when absent or
   * unknown.
   */
  timeZone?: string;
  /**
   * Called when the lookups an agent's record holds were read and there are some to show: what
   * `lookups` returns for that agent has grown.
   */
  onLookupsRead?: (botId: string) => void;
  /** The longest a memory tool waits for its answer; MEMORY_LOOKUP_TIMEOUT_MS when absent. */
  lookupTimeoutMs?: number;
  /** The longest `lookupsReady` waits; MEMORY_LOOKUPS_READ_WAIT_MS when absent. */
  lookupsReadWaitMs?: number;
  /** The longest `forget` and `close` wait; MEMORY_SETTLE_WAIT_MS when absent. */
  settleWaitMs?: number;
  /** The text an agent may have waiting to be written; MEMORY_PENDING_BYTES when absent. */
  pendingBytes?: number;
  /** How long a native tool item may wait to be told from Bastion's; NATIVE_TOOL_GRACE_MS when absent. */
  nativeToolGraceMs?: number;
}

/**
 * The memory lookups of one turn, for the line its conversation shows: those the record answered,
 * be it that it holds nothing. One that found no usable record, or that was refused, is no lookup.
 */
export interface MemoryTurnLookups {
  /** How many lookups of the turn were answered. */
  lookups: number;
  /** When the first of them was made, in epoch milliseconds. */
  firstAt: number;
}

export type { MemoryMessageDetails };

/** A prompt as it was asked: enough to record the question and, later, its answer. */
export interface MemoryPrompt {
  requestId: RequestId;
  turnId: string;
  questions: readonly AgentPromptQuestion[];
}

/** A compaction of the provider's context, with the numbers the provider reported before it. */
export interface MemoryCompaction {
  turnId: string;
  itemId?: string | null;
  usedTokens?: number | null;
  contextWindow?: number | null;
}

/** The events of one agent on their way to its record. */
interface Lane {
  /** Captured and not written yet, oldest first. */
  pending: MemoryEventInput[];
  /** The size of the texts of what is pending. */
  pendingBytes: number;
  /** What readings of the provider's session showed, to be added after what is pending. */
  sweeps: SweepCandidate[][];
  /** The record is to be opened, and its import to run, even with nothing to write. */
  opening: boolean;
  /** The open record whose import was attempted and whose last time is known; null before. */
  opened: AgentMemoryRegistro | null;
  /**
   * The time no event is recorded before: that of the latest one, or null for an empty record.
   * One recorded far in the future, by a clock that was wrong, does not count.
   */
  last: number | null;
  /** A reading of the session was swept in this run, and nothing failed since. */
  swept: boolean;
  /** Settles when everything pending is written; null while nothing is. */
  writing: Promise<void> | null;
  /** A write failed and none succeeded since: the person was already told. */
  failing: boolean;
  /**
   * A lookup could not read the record, and since then no lookup could and nothing but the traces
   * of lookups was written: the person was already told, and another lookup says nothing.
   */
  unreadable: boolean;
  /** A lookup told the person and nothing was written since: a failed write says nothing. */
  told: boolean;
  /** The agent's record is being removed: nothing more of this lane is written. */
  forgotten: boolean;
  /**
   * Settles when it is known whether the record that was there goes or stays: this lane took the
   * place of a forgotten one and writes nothing before that. Null when nothing was being removed.
   */
  after: Promise<unknown> | null;
}

function newLane(after: Promise<unknown> | null = null): Lane {
  return {
    pending: [],
    pendingBytes: 0,
    sweeps: [],
    opening: false,
    opened: null,
    last: null,
    swept: false,
    writing: null,
    failing: false,
    unreadable: false,
    told: false,
    forgotten: false,
    after,
  };
}

function emptyLane(lane: Lane): void {
  lane.pending.length = 0;
  lane.pendingBytes = 0;
  lane.sweeps.length = 0;
  lane.opening = false;
}

/** The lane of an agent whose record is being removed, until it is known how that ends. */
interface LeavingLane {
  /** Settles when nothing of the lane is being written any more. */
  written: Promise<void>;
  /** The record is gone, and what waited for it goes too. Only the first of the two calls counts. */
  removed: () => void;
  /** The record stays: what waited for it is written, before what was captured since. */
  kept: () => void;
}

/** Which turns of one agent looked into memory. */
interface LookupLog {
  /** By turn id: the lookups answered, each known by the key of its recorded call. */
  turns: Map<string, MemoryTurnLookups & { calls: Set<string> }>;
  /**
   * `unread` until the lookups the record holds were read into `turns`, `failed` when they could
   * not be: they are then read again once the record works.
   */
  state: "unread" | "reading" | "read" | "failed";
  /** Settles when the reading under way ended, or took too long to wait for. Never rejects. */
  ready: Promise<void> | null;
}

const NO_LOOKUPS: ReadonlyMap<string, MemoryTurnLookups> = new Map();

// --- Events --------------------------------------------------------------------------------------

/** A value as JSON; one that JSON cannot hold, as its string. */
function asJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return String(value);
  }
}

function toolName(call: DynamicToolCallParams): string {
  return call.namespace ? `${call.namespace}.${call.tool}` : call.tool;
}

/**
 * A memory tool's own call and its result are a trace, which no memory tool returns: a lookup
 * must never find earlier lookups. That holds whoever answers the call.
 */
function toolCallEvent(call: DynamicToolCallParams, stamp: EventStamp): MemoryEventInput {
  return {
    key: toolCallKey(call.turnId, call.callId),
    at: stamp.at,
    kind: "tool_call",
    actor: "agent",
    visibility: visibilityFor("tool_call", { memoryTool: isMemoryToolCall(call) }),
    turnId: call.turnId,
    callId: call.callId,
    tool: toolName(call),
    provider: stamp.provider,
    text: asJson(call.arguments),
  };
}

function toolResultEvent(
  call: DynamicToolCallParams,
  text: string,
  isError: boolean,
  stamp: EventStamp,
  /** A memory tool was answered from the agent's record. */
  consulted = false,
): MemoryEventInput {
  const memoryTool = isMemoryToolCall(call);
  return {
    key: toolResultKey(call.turnId, call.callId),
    at: stamp.at,
    kind: "tool_result",
    actor: "tool",
    visibility: visibilityFor("tool_result", { memoryTool }),
    turnId: call.turnId,
    callId: call.callId,
    tool: toolName(call),
    provider: stamp.provider,
    text,
    meta: {
      ...(isError ? { isError: true } : {}),
      // Kept so that the conversation shows the same after a restart: see `#readLookups`.
      ...(memoryTool && !consulted ? { [NOT_CONSULTED]: true } : {}),
    },
  };
}

/**
 * A call to one of the provider's own tools, or its result. `native` in the details tells it from
 * a tool of Bastion's: a trace of it is not a lookup, whatever its name.
 */
function nativeToolEvent({
  item,
  name,
  visibility,
  turnId,
  stamp,
}: CapturedNativeTool): MemoryEventInput {
  const common = { at: stamp.at, visibility, turnId, tool: name, provider: stamp.provider };
  if (item.type === "toolCall") {
    return {
      ...common,
      key: toolCallKey(turnId, item.id),
      kind: "tool_call",
      actor: "agent",
      callId: item.id,
      text: nativeToolInputText(item.input),
      meta: { native: true },
    };
  }
  return {
    ...common,
    key: toolResultKey(turnId, item.callId),
    kind: "tool_result",
    actor: "tool",
    callId: item.callId,
    text: item.output,
    meta: { native: true, ...(item.isError ? { isError: true } : {}) },
  };
}

/** The text of a tool result as the agent got it, with a placeholder for each image. */
function resultText(result: DynamicToolResult): string {
  const items: unknown[] = Array.isArray(result?.contentItems) ? result.contentItems : [];
  return items
    .map((item) => {
      if (!isRecord(item)) return asJson(item);
      if (item.type === "inputText" && typeof item.text === "string") return item.text;
      return item.type === "inputImage" ? MEMORY_IMAGE_PLACEHOLDER : asJson(item);
    })
    .join("\n");
}

/** Request ids restart with the provider's process; the turn id tells two prompts apart. */
function promptId(prompt: MemoryPrompt): string {
  return `${prompt.turnId}:${prompt.requestId}`;
}

function promptQuestionEvent(prompt: MemoryPrompt, stamp: EventStamp): MemoryEventInput {
  const questions = prompt.questions.map((question) => ({
    header: question.header,
    question: question.question,
    ...(question.options ? { options: question.options } : {}),
    ...(question.multiSelect ? { multiSelect: true } : {}),
    ...(question.isSecret ? { isSecret: true } : {}),
  }));
  return {
    key: promptKey(promptId(prompt), "q"),
    at: stamp.at,
    kind: "tool_call",
    actor: "agent",
    visibility: visibilityFor("tool_call"),
    turnId: prompt.turnId,
    tool: MEMORY_PROMPT_TOOL,
    provider: stamp.provider,
    text: asJson({ questions }),
  };
}

/**
 * What the person answered, one line per question answered, in the order asked. A secret answer
 * is never kept: its line holds the placeholder. Null when nothing was answered.
 */
function promptAnswerEvent(
  prompt: MemoryPrompt,
  answers: Record<string, string[]>,
  stamp: EventStamp,
): MemoryEventInput | null {
  const lines: string[] = [];
  for (const question of prompt.questions) {
    const given: unknown = isRecord(answers) ? answers[question.id] : undefined;
    const values = (Array.isArray(given) ? given : []).filter(
      (value): value is string => typeof value === "string" && value.trim() !== "",
    );
    if (!values.length) continue;
    const said = question.isSecret ? MEMORY_SECRET_PLACEHOLDER : values.join(", ");
    lines.push(prompt.questions.length > 1 ? `${question.header}: ${said}` : said);
  }
  if (!lines.length) return null;
  return {
    key: promptKey(promptId(prompt), "a"),
    at: stamp.at,
    kind: "message",
    actor: "person",
    visibility: visibilityFor("message"),
    turnId: prompt.turnId,
    provider: stamp.provider,
    text: lines.join("\n"),
  };
}

function markerEvent(
  type: MemoryMarkerType,
  discriminator: string | number,
  text: string,
  details: MemoryMeta,
  stamp: EventStamp,
): MemoryEventInput {
  return {
    key: markerKey(type, discriminator),
    at: stamp.at,
    kind: "marker",
    actor: "bastion",
    visibility: visibilityFor("marker"),
    provider: stamp.provider,
    text,
    meta: { marker: type, ...details },
  };
}

/** The name people know a provider by; its id when this build does not know it. */
function labelOf(provider: string): string {
  return isAgentProviderId(provider) ? providerLabel(provider) : provider;
}

function wholeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function compactionEvent(compaction: MemoryCompaction, stamp: EventStamp): MemoryEventInput {
  const usedTokens = wholeNumber(compaction.usedTokens);
  const contextWindow = wholeNumber(compaction.contextWindow);
  const numbers =
    usedTokens !== null && contextWindow !== null
      ? ` It held ${usedTokens} of ${contextWindow} tokens.`
      : "";
  return markerEvent(
    "compaction",
    `${compaction.turnId}:${compaction.itemId ?? "context"}`,
    `${labelOf(stamp.provider)} compacted the context of this conversation.${numbers}`,
    {
      ...(usedTokens !== null ? { usedTokens } : {}),
      ...(contextWindow !== null ? { contextWindow } : {}),
    },
    stamp,
  );
}

/** An event was dropped because too much already waits to be written. */
class PendingLimitError extends Error {}

function textBytes(event: MemoryEventInput): number {
  return Buffer.byteLength(event.text);
}

/** What a log line may say about a failure: a code, never a path or anything said. */
function failureCode(error: unknown): string {
  if (error instanceof PendingLimitError) return "too_much_pending";
  if (error instanceof MemoryUnavailableError) return error.code;
  return error instanceof TypeError ? "invalid_event" : "unknown";
}

/** Whether the store closed the record while it was used. */
function isClosed(error: unknown): boolean {
  return error instanceof MemoryUnavailableError && error.code === "closed";
}

/** How the recorded name of every memory tool starts: `bastion_memory.search`. */
const MEMORY_TOOL_PREFIX = `${BASTION_MEMORY_NAMESPACE}.`;

/** What a memory tool answers when its record cannot be read. */
function unavailableResult(): DynamicToolResult {
  return {
    contentItems: [{ type: "inputText", text: MEMORY_TOOL_UNAVAILABLE_TEXT }],
    success: false,
  };
}

/** A captured event as the import counts it: recorded already, though it is still on its way. */
function recordedLive(event: MemoryEventInput): RecordedEvent {
  return {
    key: event.key,
    at: event.at,
    kind: event.kind,
    actor: event.actor,
    turnId: event.turnId ?? null,
    provider: event.provider ?? null,
    origin: event.origin ?? "live",
    text: event.text,
  };
}

/** Lets everything else that is waiting run before a long piece of work goes on. */
function breathe(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** A wait or a size as an option gives it; `fallback` when it gives none that can be used. */
function waitOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

// --- Capture -------------------------------------------------------------------------------------

export class AgentMemory {
  readonly #store: AgentMemoryStore;
  readonly #providerOf: (botId: string) => string | null;
  readonly #onUnavailable: (botId: string) => void;
  readonly #onLookupsRead: ((botId: string) => void) | null;
  readonly #history: ((botId: string, now: number) => MemoryEventInput[]) | null;
  readonly #now: () => number;
  readonly #timeZone: string;
  readonly #lookupTimeoutMs: number;
  readonly #lookupsReadWaitMs: number;
  readonly #settleWaitMs: number;
  readonly #pendingBytes: number;
  readonly #lanes = new Map<string, Lane>();
  /** Every writer still running, also of a lane that was forgotten meanwhile. */
  readonly #writers = new Set<Promise<void>>();
  /** Tells the provider's own tool calls from Bastion's seen again through the provider. */
  readonly #native: NativeToolCapture;
  /** Which turns of each agent looked into memory. */
  readonly #lookups = new Map<string, LookupLog>();
  /** The records are being closed: an import or a sweep under way stops and runs again later. */
  #closing = false;

  constructor(store: AgentMemoryStore, options: AgentMemoryOptions) {
    this.#store = store;
    this.#providerOf = options.providerOf;
    this.#onUnavailable = options.onUnavailable;
    this.#onLookupsRead = options.onLookupsRead ?? null;
    this.#history = options.history ?? null;
    this.#now = options.now ?? Date.now;
    this.#timeZone = isTimeZone(options.timeZone) ? options.timeZone : systemTimeZone();
    this.#lookupTimeoutMs = waitOf(options.lookupTimeoutMs, MEMORY_LOOKUP_TIMEOUT_MS);
    this.#lookupsReadWaitMs = waitOf(options.lookupsReadWaitMs, MEMORY_LOOKUPS_READ_WAIT_MS);
    this.#settleWaitMs = waitOf(options.settleWaitMs, MEMORY_SETTLE_WAIT_MS);
    this.#pendingBytes = waitOf(options.pendingBytes, MEMORY_PENDING_BYTES);
    this.#native = new NativeToolCapture({
      write: (botId, captured) => this.#record(botId, () => nativeToolEvent(captured)),
      failed: (botId, error) => this.#failed(botId, this.#lane(botId), error),
      graceMs: options.nativeToolGraceMs,
    });
  }

  /**
   * A message delivered to an agent, as its sender wrote it: never the text composed for the
   * provider. Call it before the turn starts, so it comes before what the turn says.
   */
  message(delivery: QueueDelivery, details: MemoryMessageDetails = {}): void {
    this.#record(delivery?.recipientBotId, (stamp) => messageEvent(delivery, details, stamp));
  }

  /**
   * An answer of the agent, commentary included: a complete one, or what an interrupted or failed
   * turn left of it (the message's status tells). An answer that says nothing is not kept.
   */
  answer(botId: string, turnId: string, message: ConversationMessage): void {
    // An answer that comes in the same step as the end of the turn stands after its tools.
    this.#guarded(botId, () => {
      if (this.#providerOf(botId) !== ANSWER_COMPLETING_PROVIDER) {
        this.#native.turnEnded(botId, turnId);
      }
    });
    this.#record(botId, (stamp) => answerEvent(turnId, message, stamp));
  }

  /**
   * The turn ended with this status. Claude, Copilot and ACP complete their one answer in the same
   * step as the turn, also when the turn was interrupted or failed: such an answer, captured a
   * moment ago and not written yet, is a partial one and takes the turn's status. Call it in the
   * same step as the turn's completion arrives. Codex completes each answer by itself, so its
   * completed answers stay as they are.
   */
  turnEnded(botId: string, turnId: string, status: string): void {
    this.nativeToolsEnded(botId, turnId);
    try {
      if (status !== "interrupted" && status !== "failed") return;
      for (const event of this.#lanes.get(botId)?.pending ?? []) {
        if (
          event.kind !== "answer" ||
          event.turnId !== turnId ||
          event.provider === ANSWER_COMPLETING_PROVIDER
        ) {
          continue;
        }
        event.meta = { ...event.meta, status };
      }
    } catch {
      // Memory never fails a turn.
    }
  }

  /**
   * An item of the agent's turn that started or completed: a call to one of the provider's own
   * tools (shell, files, web, its MCP servers) and its result are recorded in full, any other item
   * is not. One of Bastion's own tools seen again through the provider is not recorded a second
   * time: see NativeToolCapture. An item that is not what its provider documents never throws.
   */
  nativeTool(botId: string, turnId: string, item: unknown, completed: boolean): void {
    this.#guarded(botId, () => {
      const provider = this.#providerOf(botId);
      if (provider === null) return;
      const items = nativeToolItems(item, completed);
      if (items.length) this.#native.items(botId, turnId, items, { at: this.#now(), provider });
    });
  }

  /** The turn's tools are over, also when its provider died and never says that the turn ended. */
  nativeToolsEnded(botId: string, turnId: string): void {
    this.#guarded(botId, () => this.#native.turnEnded(botId, turnId));
  }

  /** A Bastion tool the agent called, with its full arguments. Call it before the tool runs. */
  toolCalled(botId: string, call: DynamicToolCallParams): void {
    this.#ownCalled(botId, call);
    this.#record(botId, (stamp) => toolCallEvent(call, stamp));
  }

  /** What the tool answered, in full. A result the tool marked as failed is an error result. */
  toolAnswered(botId: string, call: DynamicToolCallParams, result: DynamicToolResult): void {
    this.#record(botId, (stamp) =>
      toolResultEvent(call, resultText(result), result?.success === false, stamp),
    );
    this.#ownAnswered(botId, call, () => resultText(result));
  }

  /** The tool threw: the agent got this error, recorded as an error result. */
  toolFailed(botId: string, call: DynamicToolCallParams, error: unknown): void {
    this.#record(botId, (stamp) => toolResultEvent(call, String(error), true, stamp));
    this.#ownAnswered(botId, call, () => String(error));
  }

  /**
   * Answers a memory tool the agent called (a search, an opened entry or a period), always from
   * that agent's own record: `botId` is whose turn called, and no argument of the call can name
   * another agent. The lookup sees everything captured for the agent so far: it waits until that
   * is written. The call and its answer are kept as a trace, which no memory tool returns.
   *
   * It never throws and never waits long. When the record cannot be read, the agent gets the text
   * that says so, its turn goes on and the person is told once.
   */
  async lookup(botId: string, call: DynamicToolCallParams): Promise<DynamicToolResult> {
    let result = unavailableResult();
    let consulted = false;
    this.#ownCalled(botId, call);
    try {
      let made = null as { log: LookupLog; key: string; at: number } | null;
      // Kept before anything is waited for.
      this.#record(botId, (stamp) => {
        const event: MemoryEventInput = { ...toolCallEvent(call, stamp), visibility: "trace" };
        made = { log: this.#lookupLog(botId), key: event.key, at: stamp.at };
        return event;
      });
      // An agent forgotten meanwhile has another: what the lookup met says nothing about that one.
      const lane = this.#lanes.get(botId);
      const outcome = await this.#inTime(this.#answer(botId, call), this.#lookupTimeoutMs);
      if (outcome) result = outcome.result;
      consulted = outcome?.consulted === true;
      // Counted in the log the call was made under: an agent forgotten meanwhile has another.
      if (consulted && made) this.#noteLookup(made.log, call.turnId, made.key, made.at);
      this.#lookedUp(botId, lane, outcome);
    } catch {
      // Memory never fails a turn: the agent is told that memory could not be checked.
    }
    this.#record(botId, (stamp) => ({
      ...toolResultEvent(call, resultText(result), result.success === false, stamp, consulted),
      visibility: "trace",
    }));
    this.#ownAnswered(botId, call, () => resultText(result));
    return result;
  }

  /**
   * The turns of an agent that looked into memory, by turn id: those its record holds and those
   * of this run. It returns at once with what is known so far; the record is read once, in the
   * background, and `onLookupsRead` tells when that added turns.
   */
  lookups(botId: string): ReadonlyMap<string, MemoryTurnLookups> {
    try {
      // An agent that is gone has no record to read and gets no log.
      if (this.#providerOf(botId) === null) return this.#lookups.get(botId)?.turns ?? NO_LOOKUPS;
      const log = this.#lookupLog(botId);
      if (log.state === "unread") this.#readLookups(botId, log);
      return log.turns;
    } catch {
      return NO_LOOKUPS;
    }
  }

  /**
   * Settles once `lookups` knows what the agent's record holds: when it was read, when it could
   * not be, or when reading it took too long to wait for. Never rejects. For whoever puts a
   * conversation together outside a turn; a turn never waits for it.
   */
  async lookupsReady(botId: string): Promise<void> {
    try {
      this.lookups(botId);
      await this.#lookups.get(botId)?.ready;
    } catch {
      // The conversation is shown without the lines.
    }
  }

  // --- Test seams: used by the test port only (scripts/memory-port) -------------------------------

  /**
   * Test seam: records events given by a test script as if they had been said long ago, after
   * everything captured so far. Unlike the capture methods it rejects when they cannot be written.
   * Returns how many were new.
   */
  async seed(botId: string, events: readonly MemoryEventInput[]): Promise<number> {
    const provider = this.#providerOf(botId);
    if (provider === null) throw new Error("There is no such agent to seed.");
    const lane = this.#lane(botId);
    await lane.writing;
    let added = 0;
    for (const batch of eventBatches(events)) {
      const results = await this.#withRecord(botId, lane, (registro) =>
        registro.appendMany(
          batch.map((event) => ({ ...event, provider, origin: "seed" as const })),
        ),
      );
      added += results?.filter((result) => result.added).length ?? 0;
      for (const event of batch) this.#reached(lane, event.at);
      await breathe();
    }
    return added;
  }

  /**
   * Test seam: answers a memory tool as `lookup` does and leaves nothing behind: no trace in the
   * record, no line in the conversation. For a probe, which must not change what it asks about.
   */
  async peek(botId: string, call: DynamicToolCallParams): Promise<DynamicToolResult> {
    const outcome = await this.#inTime(this.#answer(botId, call), this.#lookupTimeoutMs);
    return outcome?.result ?? unavailableResult();
  }

  /** Test seam: what the record holds, traces included, once everything captured is written. */
  async recordedEvents(botId: string, filter: MemoryEventFilter = {}): Promise<MemoryEvent[]> {
    await this.settled();
    if (this.#providerOf(botId) === null) return [];
    return (await this.#store.registro(botId)).events(filter);
  }

  /** A question the agent asked the person through a prompt. */
  promptAsked(botId: string, prompt: MemoryPrompt): void {
    this.#record(botId, (stamp) => promptQuestionEvent(prompt, stamp));
  }

  /** What the person answered to a prompt; the answer to a secret question is never kept. */
  promptAnswered(botId: string, prompt: MemoryPrompt, answers: Record<string, string[]>): void {
    this.#record(botId, (stamp) => promptAnswerEvent(prompt, answers, stamp));
  }

  /** The agent got its first session on its provider. */
  sessionStarted(botId: string, threadId: string): void {
    this.#record(botId, (stamp) =>
      markerEvent(
        "session_started",
        threadId,
        `A new ${labelOf(stamp.provider)} session started.`,
        { threadId },
        stamp,
      ),
    );
  }

  /** The provider took the agent's existing session up again. */
  sessionResumed(botId: string, threadId: string): void {
    this.#record(botId, (stamp) =>
      markerEvent(
        "session_resumed",
        `${threadId}:${stamp.at}`,
        `The ${labelOf(stamp.provider)} session was resumed.`,
        { threadId },
        stamp,
      ),
    );
  }

  /** The agent's session was lost and a new one, which has seen nothing, took its place. */
  sessionReplaced(botId: string, threadId: string, previousThreadId: string): void {
    this.#record(botId, (stamp) =>
      markerEvent(
        "session_replaced",
        threadId,
        `The earlier ${labelOf(stamp.provider)} session could not be resumed; a new session replaced it.`,
        { threadId, previousThreadId },
        stamp,
      ),
    );
  }

  /** The provider compacted the context of the agent's session. */
  compacted(botId: string, compaction: MemoryCompaction): void {
    this.#record(botId, (stamp) => compactionEvent(compaction, stamp));
  }

  /** The agent moved to another provider: `change` is the conversation break as it was stored. */
  providerSwitched(botId: string, change: ConversationBreak): void {
    this.#record(botId, (stamp) => providerSwitchEvent(change, stamp));
  }

  /**
   * Opens an agent's record so that its import runs, unless it is over: for agents nothing is
   * being said to. Settles once that ended, however it ended. Never rejects.
   */
  async importHistory(botId: string): Promise<void> {
    try {
      if (this.#closing || this.#providerOf(botId) === null) return;
      const lane = this.#lane(botId);
      lane.opening = true;
      this.#start(botId, lane);
      await lane.writing;
    } catch {
      // The next opening of the record tries again.
    }
  }

  /**
   * Adds what a reading of the agent's session shows and its record lacks. Call it in the step
   * that read the session, only when that succeeded: `candidates` is called at once, and what it
   * gives is added after the import and after everything captured so far.
   *
   * It does so once per agent and run, and again after a failure; `always` is for a turn that was
   * recovered, whose answer nothing captured.
   */
  sweep(botId: string, candidates: () => SweepCandidate[], { always = false } = {}): void {
    try {
      if (this.#providerOf(botId) === null) return;
      const lane = this.#lane(botId);
      if (!always) {
        if (lane.swept && !lane.failing) return;
        lane.swept = true;
      }
      const found = candidates();
      // A conversation that shows nothing makes no record.
      if (!found.length) return;
      lane.sweeps.push(found);
      this.#start(botId, lane);
    } catch (error) {
      this.#failed(botId, this.#lane(botId), error);
    }
  }

  /**
   * Removes an agent's record, with what was captured for it and not written yet: for a deleted
   * agent, and before a new agent uses an id. False when the record could not be removed: it is
   * then as it was, and what waited for it is still written.
   *
   * It waits for memory for a bounded time. A record that is still there then stays, and is not
   * removed behind the back of an agent that was not deleted; with `evenLate`, for an agent that
   * is already gone, it is removed whenever that becomes possible, and nothing more is written.
   */
  async forget(botId: string, { evenLate = false } = {}): Promise<boolean> {
    const request: MemoryRemoval = { wanted: true, gone: false };
    const leaving = this.#setAside(botId, evenLate);
    const removed = await this.#inTime(this.#forget(botId, request, leaving), this.#settleWaitMs);
    if (removed !== null) return removed;
    if (request.gone) {
      leaving.removed();
      return true;
    }
    if (!evenLate) {
      request.wanted = false;
      leaving.kept();
    }
    console.warn("Memory record not removed (timeout).");
    return false;
  }

  /** Removes the files that earlier deletions could not. Never rejects. */
  async removeLeftovers(): Promise<void> {
    try {
      await this.#store.removeLeftovers?.();
    } catch {
      // Tried again at the next start.
    }
  }

  async #forget(botId: string, request: MemoryRemoval, leaving: LeavingLane): Promise<boolean> {
    try {
      await leaving.written;
      if (!request.wanted) return false;
      await this.#store.delete(botId, request);
      leaving.removed();
      return true;
    } catch (error) {
      leaving.kept();
      if (!request.wanted) return false;
      console.warn(`Memory record not removed (${failureCode(error)}).`);
      return false;
    }
  }

  /**
   * Stops writing what an agent's lane holds, because its record is to be removed. What is captured
   * from now on belongs to a new lane, and to the record that comes after: it waits until it is
   * known whether there is one. That holds also for an agent nothing was captured for in this run:
   * an earlier removal may still be closing its record, and a write would be lost under it.
   * `gone`: the agent is, so what waited is lost whatever happens.
   */
  #setAside(botId: string, gone: boolean): LeavingLane {
    const forgetTurns = () => {
      this.#native.forget(botId);
      this.#lookups.delete(botId);
    };
    if (gone) forgetTurns();
    const lane = this.#lane(botId);
    let decide: () => void = () => undefined;
    const decided = new Promise<void>((resolve) => {
      decide = resolve;
    });
    lane.forgotten = true;
    if (gone) emptyLane(lane);
    const next = newLane(Promise.all([lane.after, decided]));
    this.#lanes.set(botId, next);
    let over = false;
    return {
      written: Promise.all([lane.after, lane.writing]).then(() => undefined),
      removed: () => {
        if (over) return;
        over = true;
        if (!gone) forgetTurns();
        emptyLane(lane);
        if (!next.writing && this.#lanes.get(botId) === next) this.#lanes.delete(botId);
        decide();
      },
      kept: () => {
        if (over) return;
        over = true;
        // One that is being written at this moment is written again: its key makes that nothing.
        next.pending.unshift(...lane.pending);
        next.pendingBytes += lane.pendingBytes;
        next.sweeps.unshift(...lane.sweeps);
        next.opening ||= lane.opening || lane.writing !== null;
        next.swept ||= lane.swept;
        next.failing ||= lane.failing;
        next.unreadable ||= lane.unreadable;
        next.told ||= lane.told;
        emptyLane(lane);
        if (next.pending.length || next.sweeps.length || next.opening) this.#start(botId, next);
        decide();
      },
    };
  }

  /**
   * Settles once everything captured so far is written, or lost to a failure. A native tool item
   * that still waits to be told from Bastion's own is not captured yet: see NativeToolCapture.
   */
  async settled(): Promise<void> {
    try {
      while (this.#writers.size) await Promise.all(this.#writers);
    } catch {
      // A writer never rejects.
    }
  }

  /**
   * Writes what is pending and closes every record, for a bounded time: what a stuck record keeps
   * from being written by then is written, and the records are closed, if it ever answers. The log
   * then says how many events were left. Records open again on their next use.
   */
  async close(): Promise<void> {
    if ((await this.#inTime(this.#close(), this.#settleWaitMs)) !== null) return;
    let left = 0;
    for (const lane of this.#lanes.values()) left += lane.pending.length;
    console.warn(`Memory records not closed (timeout). Events not written: ${left}.`);
  }

  /** True once it ended. Never rejects. */
  async #close(): Promise<true> {
    this.#closing = true;
    try {
      this.#native.endAll();
    } catch {
      // What waited is lost; what was captured is still written.
    }
    try {
      await this.settled();
      await this.#store.close();
    } catch {
      // Closing memory never fails a stop.
    } finally {
      this.#closing = false;
      for (const lane of this.#lanes.values()) lane.swept = false;
    }
    return true;
  }

  #lane(botId: string): Lane {
    let lane = this.#lanes.get(botId);
    if (!lane) {
      lane = newLane();
      this.#lanes.set(botId, lane);
    }
    return lane;
  }

  /** Runs a step of the capture; a failure counts as one of the agent's record. Never throws. */
  #guarded(botId: string, step: () => void): void {
    try {
      step();
    } catch (error) {
      this.#failed(botId, this.#lane(botId), error);
    }
  }

  #ownCalled(botId: string, call: DynamicToolCallParams): void {
    this.#guarded(botId, () => {
      if (this.#providerOf(botId) === null) return;
      this.#native.ownCalled(botId, {
        turnId: call.turnId,
        callId: call.callId,
        namespace: call.namespace,
        tool: call.tool,
        arguments: call.arguments,
        memory: isMemoryToolCall(call),
      });
    });
  }

  #ownAnswered(botId: string, call: DynamicToolCallParams, answer: () => string): void {
    this.#guarded(botId, () => this.#native.ownAnswered(botId, call.turnId, call.callId, answer()));
  }

  /** Builds an event and queues it for the agent's record. Never throws. */
  #record(botId: string, build: (stamp: EventStamp) => MemoryEventInput | null): void {
    try {
      const provider = this.#providerOf(botId);
      // An agent that is gone gets no record back, whatever still arrives for it.
      if (provider === null) return;
      const event = build({ at: this.#now(), provider });
      if (!event) return;
      const lane = this.#lane(botId);
      const bytes = textBytes(event);
      if (lane.pendingBytes + bytes > this.#pendingBytes) throw new PendingLimitError();
      lane.pending.push(event);
      lane.pendingBytes += bytes;
      this.#start(botId, lane);
    } catch (error) {
      this.#failed(botId, this.#lane(botId), error);
    }
  }

  /** Starts the lane's writer unless it is already at work. */
  #start(botId: string, lane: Lane): void {
    if (lane.writing) return;
    const writing = this.#write(botId, lane);
    lane.writing = writing;
    this.#writers.add(writing);
    void writing.then(() => this.#writers.delete(writing));
  }

  /** Writes what a lane holds: its pending events, oldest first, then its sweeps. Never rejects. */
  async #write(botId: string, lane: Lane): Promise<void> {
    // The call that captured the event returns before anything is opened or written.
    await Promise.resolve();
    try {
      // The record that is being removed goes, or stays, before anything is written after it.
      if (lane.after) await lane.after;
      while (!lane.forgotten && (lane.pending.length || lane.sweeps.length || lane.opening)) {
        const { opening } = lane;
        // Opening the record comes first in any case.
        lane.opening = false;
        const [event] = lane.pending;
        const sweep = event ? undefined : lane.sweeps[0];
        let wrote: boolean | undefined = false;
        try {
          if (event) {
            wrote = await this.#withRecord(botId, lane, (registro) =>
              this.#append(registro, lane, event),
            );
          } else if (sweep) {
            wrote = await this.#withRecord(botId, lane, (registro) =>
              this.#addSwept(registro, lane, sweep),
            );
          } else {
            await this.#withRecord(botId, lane, async () => undefined);
          }
          if (wrote) this.#succeeded(botId, lane, event?.visibility === "trace");
        } catch (error) {
          // What failed is lost: it is never retried, so nothing is ever written out of order. A
          // later sweep brings back the messages and answers the session still holds.
          this.#failed(botId, lane, error);
        }
        // Being removed: what was not written is kept until it is known whether the record goes.
        if (lane.forgotten && !(event && wrote)) {
          lane.opening ||= opening;
          break;
        }
        // Only now: while the record opened, the import had to know that this event was coming.
        if (event && lane.pending[0] === event) {
          lane.pending.shift();
          lane.pendingBytes -= textBytes(event);
        }
        if (sweep && lane.sweeps[0] === sweep) lane.sweeps.shift();
      }
    } finally {
      lane.writing = null;
    }
  }

  /** Runs `work` on the agent's open record; undefined when the record is being removed. */
  async #withRecord<T>(
    botId: string,
    lane: Lane,
    work: (registro: AgentMemoryRegistro) => Promise<T>,
  ): Promise<T | undefined> {
    for (let attempt = 0; ; attempt += 1) {
      if (lane.forgotten) return undefined;
      try {
        const registro = await this.#store.registro(botId);
        if (!lane.forgotten && lane.opened !== registro) await this.#opened(botId, lane, registro);
        if (lane.forgotten) return undefined;
        return await work(registro);
      } catch (error) {
        // The store closed the record under this write: it hands out an open one the next time.
        if (!isClosed(error) || attempt > 0) throw error;
      }
    }
  }

  /**
   * What comes before the first write to a record that was just opened: its import, unless it is
   * over, and then the time of its latest event. An import that fails keeps nothing else from
   * being written, and is tried again the next time the record is opened.
   */
  async #opened(botId: string, lane: Lane, registro: AgentMemoryRegistro): Promise<void> {
    lane.opened = null;
    try {
      await this.#import(botId, lane, registro);
    } catch (error) {
      if (isClosed(error)) throw error;
      this.#failed(botId, lane, error);
    }
    if (lane.forgotten) return;
    const present = lane.pending[0]?.at ?? this.#now();
    const until = present + HISTORY_FUTURE_TOLERANCE_MS;
    const [latest] = await registro.recorded({ last: 1, until });
    lane.last = latest?.at ?? null;
    lane.opened = registro;
  }

  /** Brings what Bastion already held of the conversation into the record, once per record. */
  async #import(botId: string, lane: Lane, registro: AgentMemoryRegistro): Promise<void> {
    if (!this.#history || this.#closing) return;
    if ((await registro.getMeta(HISTORY_IMPORT_META_KEY)) === HISTORY_IMPORT_DONE) return;
    const heads = await registro.recorded();
    if (lane.forgotten) return;
    const history = this.#history(botId, this.#now());
    const recorded = await this.#withTexts(registro, lane, history, heads);
    if (lane.forgotten || this.#closing) return;
    // Read last: what was captured and is still to be written is the live event of what the
    // stores held a moment ago, and it stands.
    const events = importEventsToWrite(history, [...recorded, ...lane.pending.map(recordedLive)]);
    if (!(await this.#appendBatches(registro, lane, events))) return;
    // Last: an import cut off before this runs again, and adds only what is missing.
    await registro.setMeta(HISTORY_IMPORT_META_KEY, HISTORY_IMPORT_DONE);
    this.#succeeded(botId, lane);
  }

  /** Adds what a reading of the session showed and the record lacks. True when it added some. */
  async #addSwept(
    registro: AgentMemoryRegistro,
    lane: Lane,
    candidates: readonly SweepCandidate[],
  ): Promise<boolean> {
    const recorded = await this.#withTexts(registro, lane, candidates, await registro.recorded());
    if (lane.forgotten || this.#closing) return false;
    const events = sweepEvents(candidates, recorded, this.#now());
    await this.#appendBatches(registro, lane, events);
    return events.length > 0;
  }

  /**
   * What a record holds, with the texts that tell what of `found` it lacks. They are read some
   * turns at a time, letting the app breathe: a long session is compared turn by turn.
   */
  async #withTexts(
    registro: AgentMemoryRegistro,
    lane: Lane,
    found: Parameters<typeof turnsToCompare>[0],
    recorded: readonly RecordedEvent[],
  ): Promise<RecordedEvent[]> {
    const turns = turnsToCompare(found, recorded);
    const read = new Map<string, RecordedEvent>();
    for (let start = 0; start < turns.length; start += COMPARED_TURNS) {
      if (lane.forgotten || this.#closing) break;
      const turnIds = turns.slice(start, start + COMPARED_TURNS);
      for (const event of await registro.recorded({ turnIds })) read.set(event.key, event);
      await breathe();
    }
    return recorded.map((event) => read.get(event.key) ?? event);
  }

  /**
   * Writes many events, letting the app breathe between batches. False when it stopped halfway,
   * because the record is being removed or closed.
   */
  async #appendBatches(
    registro: AgentMemoryRegistro,
    lane: Lane,
    events: readonly MemoryEventInput[],
  ): Promise<boolean> {
    for (const batch of eventBatches(events)) {
      if (lane.forgotten || this.#closing) return false;
      await registro.appendMany(batch);
      for (const event of batch) this.#reached(lane, event.at);
      await breathe();
    }
    return !lane.forgotten;
  }

  /**
   * Writes one captured event. Times never go back in a record: when the clock is behind the
   * latest event, this one takes that event's time and keeps the clock's in `meta.sentAt`. When it
   * is far behind, the clock was wrong then and is right now: it wins, and holds from here on. A
   * provider switch does not read the clock: it is marked at the time of its conversation break.
   */
  async #append(
    registro: AgentMemoryRegistro,
    lane: Lane,
    event: MemoryEventInput,
  ): Promise<boolean> {
    if (lane.last !== null && lane.last - event.at > HISTORY_FUTURE_TOLERANCE_MS) {
      if (event.meta?.marker !== "provider_switch") lane.last = event.at;
    }
    const placed =
      lane.last !== null && event.at < lane.last && event.meta?.marker !== "provider_switch"
        ? { ...event, at: lane.last, meta: { ...event.meta, sentAt: event.at } }
        : event;
    const { added } = await registro.append(placed);
    if (added) this.#reached(lane, placed.at);
    return true;
  }

  #reached(lane: Lane, at: number): void {
    if (lane.last === null || at > lane.last) lane.last = at;
  }

  /**
   * A write worked: a failure episode ends, and what it lost may be swept again. The `trace` of a
   * lookup ends it for the writes only: each lookup leaves one, also when it could not read the
   * record, so the person would be told again at every lookup.
   */
  #succeeded(botId: string, lane: Lane, trace = false): void {
    lane.told = false;
    if (!trace) lane.unreadable = false;
    if (lane.failing) {
      lane.failing = false;
      lane.swept = false;
    }
    // The record works: the lookups it holds, if they could not be read, are read again.
    const log = this.#lookups.get(botId);
    if (log?.state === "failed") log.state = "unread";
  }

  /**
   * A write failed: the first failure of an episode tells the person, the others say nothing, nor
   * does this one when a lookup already told and nothing was written since.
   */
  #failed(botId: string, lane: Lane, error: unknown): void {
    if (lane.failing || lane.forgotten) return;
    lane.failing = true;
    if (lane.told) return;
    try {
      console.warn(`Memory record unavailable (${failureCode(error)}).`);
      this.#onUnavailable(botId);
    } catch {
      // Telling about a failure never fails a turn.
    }
  }

  // --- Lookups -----------------------------------------------------------------------------------

  /** What a memory tool answers from the agent's record. Never rejects. */
  async #answer(botId: string, call: DynamicToolCallParams): Promise<MemoryToolOutcome> {
    // Everything captured so far, this call included, is written before the record is read.
    await this.#lanes.get(botId)?.writing;
    let registro: Promise<AgentMemoryRegistro> | null = null;
    try {
      // An agent that is gone has no record, and asking for one would make it.
      if (this.#providerOf(botId) !== null) registro = this.#store.registro(botId);
    } catch (error) {
      registro = Promise.reject(error);
    }
    return runMemoryTool(call.tool, call.arguments, {
      registro,
      now: this.#now,
      timeZone: this.#timeZone,
    });
  }

  /** What `work` gives, or null when it does not come within `ms`. `work` must never reject. */
  async #inTime<T>(work: Promise<T>, ms: number): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(resolve, ms, null);
      timer.unref?.();
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Takes note of how a lookup went; `outcome` is null when its answer did not come in time. */
  #lookedUp(botId: string, lane: Lane | undefined, outcome: MemoryToolOutcome | null): void {
    if (!outcome) {
      this.#unreadable(botId, lane, "timeout");
    } else if (outcome.unavailable) {
      this.#unreadable(botId, lane, outcome.code ?? "unknown");
    } else if (outcome.code) {
      // The tool failed, not the record: the agent was told, and the person has nothing to do.
      console.warn(`Memory lookup failed (${outcome.code}).`);
    } else if (lane && outcome.consulted) {
      // A call that was refused says nothing about the record.
      lane.unreadable = false;
      lane.told = false;
    }
  }

  /**
   * A lookup could not read the record: the first of an episode tells the person, with the same
   * warning as a failed write. It says nothing when a failed write already told, and for an agent
   * that is gone.
   */
  #unreadable(botId: string, lane: Lane | undefined, code: string): void {
    if (!lane || lane.forgotten || lane.failing || lane.unreadable) return;
    if (this.#providerOf(botId) === null) return;
    lane.unreadable = true;
    lane.told = true;
    try {
      console.warn(`Memory record unavailable (${code}).`);
      this.#onUnavailable(botId);
    } catch {
      // Telling about a failure never fails a turn.
    }
  }

  #lookupLog(botId: string): LookupLog {
    let log = this.#lookups.get(botId);
    if (!log) {
      log = { turns: new Map(), state: "unread", ready: null };
      this.#lookups.set(botId, log);
    }
    return log;
  }

  /**
   * Counts a lookup of a turn, once however often its call is reported: `key` is the key its call
   * is recorded under. True when it was not counted before.
   */
  #noteLookup(log: LookupLog, turnId: string, key: string, at: number): boolean {
    if (typeof turnId !== "string" || !turnId) return false;
    let turn = log.turns.get(turnId);
    if (!turn) {
      turn = { lookups: 0, firstAt: at, calls: new Set() };
      log.turns.set(turnId, turn);
    }
    if (turn.calls.has(key)) return false;
    turn.calls.add(key);
    turn.lookups = turn.calls.size;
    if (at < turn.firstAt) turn.firstAt = at;
    return true;
  }

  /**
   * Reads, in the background, the lookups the agent's record holds: the calls to a memory tool
   * that were kept as a trace and whose result says the record answered. Never throws.
   */
  #readLookups(botId: string, log: LookupLog): void {
    let registro: Promise<AgentMemoryRegistro>;
    try {
      // An agent that is gone has no record, and asking for one would make it.
      if (this.#providerOf(botId) === null) return;
      // Asked for in this very step, so that closing or removing the record waits for this read.
      registro = this.#store.registro(botId);
    } catch {
      log.state = "failed";
      return;
    }
    log.state = "reading";
    const reading = registro
      .then((record) =>
        record.events({
          kinds: ["tool_call", "tool_result"],
          visibility: ["trace"],
          withoutText: true,
        }),
      )
      .then(
        (events) => {
          let found = false;
          // What a provider told of a lookup is not another one.
          const own = events.filter(
            (event) => event.tool?.startsWith(MEMORY_TOOL_PREFIX) && event.meta.native !== true,
          );
          const answered = new Set(
            own.flatMap(({ kind, turnId, callId, meta }) =>
              kind === "tool_result" && turnId && callId && meta[NOT_CONSULTED] !== true
                ? [toolCallKey(turnId, callId)]
                : [],
            ),
          );
          for (const event of own) {
            if (event.kind !== "tool_call" || !event.turnId || !answered.has(event.key)) continue;
            if (this.#noteLookup(log, event.turnId, event.key, event.at)) found = true;
          }
          log.state = "read";
          if (!found || this.#lookups.get(botId) !== log) return;
          try {
            this.#onLookupsRead?.(botId);
          } catch {
            // Showing what was read never fails anything.
          }
        },
        () => {
          // Tried again once the record works: see #write.
          log.state = "failed";
        },
      );
    log.ready = this.#inTime(reading, this.#lookupsReadWaitMs).then(() => undefined);
  }
}
