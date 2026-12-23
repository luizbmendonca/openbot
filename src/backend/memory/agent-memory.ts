import type {
  AgentPromptQuestion,
  ConversationBreak,
  ConversationMessage,
  QueueDelivery,
} from "../../shared/ipc";
import { isAgentProviderId, providerLabel, providerOfModel } from "../../shared/providers";
import {
  type DynamicToolCallParams,
  type DynamicToolResult,
  isRecord,
  type RequestId,
} from "../protocol";
import { CLOCK_LINE_PREFIX, isTimeZone, systemTimeZone } from "./clock";
import {
  type MemoryActor,
  type MemoryEventInput,
  type MemoryMarkerType,
  type MemoryMeta,
  markerKey,
  messageKey,
  promptKey,
  toolCallKey,
  toolResultKey,
  visibilityFor,
} from "./events";
import {
  BASTION_MEMORY_NAMESPACE,
  isMemoryToolCall,
  MEMORY_TOOL_UNAVAILABLE_TEXT,
  type MemoryToolOutcome,
  runMemoryTool,
} from "./memory-tools";
import { MemoryUnavailableError, type Registro } from "./registro";

/**
 * What the agent service calls to keep each agent's memory record as its conversation happens:
 * every method takes what was just said or done and records it as one event.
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
 * The provider that completes each answer by itself. The others complete their one answer in the
 * same step as the turn, whatever the turn's status: see `turnEnded`.
 */
const ANSWER_COMPLETING_PROVIDER = "codex";

/**
 * What AgentMemory needs of an agent's record: it writes events, answers the memory tools and
 * reads back which turns looked into memory.
 */
export type AgentMemoryRegistro = Pick<
  Registro,
  "append" | "search" | "open" | "timeline" | "summary" | "events"
>;

/** What AgentMemory needs of the memory store; MemoryStore provides it. */
export interface AgentMemoryStore {
  registro(botId: string): Promise<AgentMemoryRegistro>;
  delete(botId: string): Promise<void>;
  close(): Promise<void>;
}

export interface AgentMemoryOptions {
  /** The provider an agent is on, or null when there is no such agent: nothing is recorded then. */
  providerOf: (botId: string) => string | null;
  /** Called once per failure episode of an agent, at its first write that fails. */
  onUnavailable: (botId: string) => void;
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
}

/** The memory lookups of one turn, for the line its conversation shows. */
export interface MemoryTurnLookups {
  /** How many lookups the turn made. */
  lookups: number;
  /** When the first was made, in epoch milliseconds. */
  firstAt: number;
}

/** What only the service knows about a delivered message. */
export interface MemoryMessageDetails {
  /** The mailbox idempotency key of a routine's message; absent for what the person typed. */
  routineKey?: string | null;
  /** The name of the agent that sent it, when another agent did. */
  senderName?: string | null;
}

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

/** When an event was captured and the provider its agent was on. */
interface Stamp {
  at: number;
  provider: string;
}

/** The events of one agent on their way to its record. */
interface Lane {
  /** Captured and not written yet, oldest first. */
  pending: MemoryEventInput[];
  /** Settles when everything pending is written; null while nothing is. */
  writing: Promise<void> | null;
  /** A write failed and none succeeded since: the person was already told. */
  failing: boolean;
  /** A lookup could not read the record and none could since: the person was already told. */
  unreadable: boolean;
  /** The agent's record is being removed: nothing more of this lane is written. */
  forgotten: boolean;
}

/** Which turns of one agent looked into memory. */
interface LookupLog {
  /** By turn id: the lookups made, each known by the key of its recorded call. */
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

function messageEvent(
  delivery: QueueDelivery,
  details: MemoryMessageDetails,
  stamp: Stamp,
): MemoryEventInput {
  const { sender } = delivery;
  let actor: MemoryActor = "person";
  const meta: MemoryMeta = {};
  if (sender.kind === "bot") {
    actor = "other_agent";
    meta.senderBotId = sender.botId;
    if (details.senderName) meta.senderName = details.senderName;
  } else if (sender.kind === "research") {
    actor = "research";
    meta.runId = sender.runId;
  } else if (details.routineKey) {
    actor = "routine";
    meta.routineKey = details.routineKey;
  }
  // `at` is when the turn took the message; a queued message was sent earlier.
  const sentAt = Date.parse(delivery.createdAt);
  if (Number.isFinite(sentAt)) meta.sentAt = sentAt;
  if (delivery.replyToMessageId) meta.replyToMessageId = delivery.replyToMessageId;
  if (delivery.attachments?.length) {
    meta.attachments = delivery.attachments.map((attachment) => attachment.name);
  }
  return {
    key: messageKey(delivery.id),
    at: stamp.at,
    kind: "message",
    actor,
    visibility: visibilityFor("message"),
    provider: stamp.provider,
    text: delivery.text,
    meta,
  };
}

/** Null for a message that is not an answer or that says nothing. */
function answerEvent(
  turnId: string,
  message: ConversationMessage,
  stamp: Stamp,
): MemoryEventInput | null {
  if (message.author !== "assistant" || !message.text.trim()) return null;
  const meta: MemoryMeta = {};
  if (message.itemType && message.itemType !== "agentMessage") meta.phase = message.itemType;
  if (message.status === "interrupted" || message.status === "failed") {
    meta.status = message.status;
  }
  return {
    key: messageKey(message.id),
    at: stamp.at,
    kind: "answer",
    actor: "agent",
    visibility: visibilityFor("answer"),
    turnId,
    provider: stamp.provider,
    text: message.text,
    meta,
  };
}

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
function toolCallEvent(call: DynamicToolCallParams, stamp: Stamp): MemoryEventInput {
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
  stamp: Stamp,
): MemoryEventInput {
  return {
    key: toolResultKey(call.turnId, call.callId),
    at: stamp.at,
    kind: "tool_result",
    actor: "tool",
    visibility: visibilityFor("tool_result", { memoryTool: isMemoryToolCall(call) }),
    turnId: call.turnId,
    callId: call.callId,
    tool: toolName(call),
    provider: stamp.provider,
    text,
    meta: isError ? { isError: true } : {},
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

function promptQuestionEvent(prompt: MemoryPrompt, stamp: Stamp): MemoryEventInput {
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
  stamp: Stamp,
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
  stamp: Stamp,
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

function compactionEvent(compaction: MemoryCompaction, stamp: Stamp): MemoryEventInput {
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

/** The marker of a provider switch, at the time and under the key of its conversation break. */
function providerSwitchEvent(change: ConversationBreak, stamp: Stamp): MemoryEventInput {
  const fromProvider = providerOfModel(change.fromModel);
  const toProvider = providerOfModel(change.toModel);
  const switchedAt = Date.parse(change.at);
  return markerEvent(
    "provider_switch",
    change.at,
    `Switched from ${labelOf(fromProvider)} (${change.fromModel}) to ${labelOf(toProvider)} (${change.toModel}).`,
    { fromProvider, toProvider, fromModel: change.fromModel, toModel: change.toModel },
    { at: Number.isFinite(switchedAt) ? switchedAt : stamp.at, provider: toProvider },
  );
}

/** What a log line may say about a failure: a code, never a path or anything said. */
function failureCode(error: unknown): string {
  if (error instanceof MemoryUnavailableError) return error.code;
  return error instanceof TypeError ? "invalid_event" : "unknown";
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

/** A wait in milliseconds as an option gives it; `fallback` when it gives none that can be used. */
function waitOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

// --- Capture -------------------------------------------------------------------------------------

export class AgentMemory {
  readonly #store: AgentMemoryStore;
  readonly #providerOf: (botId: string) => string | null;
  readonly #onUnavailable: (botId: string) => void;
  readonly #onLookupsRead: ((botId: string) => void) | null;
  readonly #now: () => number;
  readonly #timeZone: string;
  readonly #lookupTimeoutMs: number;
  readonly #lookupsReadWaitMs: number;
  readonly #lanes = new Map<string, Lane>();
  /** Every writer still running, also of a lane that was forgotten meanwhile. */
  readonly #writers = new Set<Promise<void>>();
  /** Which turns of each agent looked into memory. */
  readonly #lookups = new Map<string, LookupLog>();

  constructor(store: AgentMemoryStore, options: AgentMemoryOptions) {
    this.#store = store;
    this.#providerOf = options.providerOf;
    this.#onUnavailable = options.onUnavailable;
    this.#onLookupsRead = options.onLookupsRead ?? null;
    this.#now = options.now ?? Date.now;
    this.#timeZone = isTimeZone(options.timeZone) ? options.timeZone : systemTimeZone();
    this.#lookupTimeoutMs = waitOf(options.lookupTimeoutMs, MEMORY_LOOKUP_TIMEOUT_MS);
    this.#lookupsReadWaitMs = waitOf(options.lookupsReadWaitMs, MEMORY_LOOKUPS_READ_WAIT_MS);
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

  /** A Bastion tool the agent called, with its full arguments. Call it before the tool runs. */
  toolCalled(botId: string, call: DynamicToolCallParams): void {
    this.#record(botId, (stamp) => toolCallEvent(call, stamp));
  }

  /** What the tool answered, in full. A result the tool marked as failed is an error result. */
  toolAnswered(botId: string, call: DynamicToolCallParams, result: DynamicToolResult): void {
    this.#record(botId, (stamp) =>
      toolResultEvent(call, resultText(result), result?.success === false, stamp),
    );
  }

  /** The tool threw: the agent got this error, recorded as an error result. */
  toolFailed(botId: string, call: DynamicToolCallParams, error: unknown): void {
    this.#record(botId, (stamp) => toolResultEvent(call, String(error), true, stamp));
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
    try {
      // Kept, and counted for the conversation's line, before anything is waited for.
      this.#record(botId, (stamp) => {
        const event: MemoryEventInput = { ...toolCallEvent(call, stamp), visibility: "trace" };
        this.#noteLookup(this.#lookupLog(botId), call.turnId, event.key, stamp.at);
        return event;
      });
      const outcome = await this.#inTime(this.#answer(botId, call), this.#lookupTimeoutMs);
      if (outcome) result = outcome.result;
      this.#lookedUp(botId, outcome);
    } catch {
      // Memory never fails a turn: the agent is told that memory could not be checked.
    }
    this.#record(botId, (stamp) => ({
      ...toolResultEvent(call, resultText(result), result.success === false, stamp),
      visibility: "trace",
    }));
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
   * Removes an agent's record, with what was captured for it and not written yet: for a deleted
   * agent, and before a new agent uses an id. False when the record could not be removed.
   */
  async forget(botId: string): Promise<boolean> {
    try {
      this.#lookups.delete(botId);
      const lane = this.#lanes.get(botId);
      if (lane) {
        // What is captured from now on belongs to a new lane, and to the record that comes after.
        this.#lanes.delete(botId);
        lane.forgotten = true;
        lane.pending.length = 0;
        await lane.writing;
      }
      await this.#store.delete(botId);
      return true;
    } catch (error) {
      console.warn(`Memory record not removed (${failureCode(error)}).`);
      return false;
    }
  }

  /** Settles once everything captured so far is written, or lost to a failure. */
  async settled(): Promise<void> {
    try {
      while (this.#writers.size) await Promise.all(this.#writers);
    } catch {
      // A writer never rejects.
    }
  }

  /** Writes what is pending and closes every record. Records open again on their next use. */
  async close(): Promise<void> {
    try {
      await this.settled();
      await this.#store.close();
    } catch {
      // Closing memory never fails a stop.
    }
  }

  #lane(botId: string): Lane {
    let lane = this.#lanes.get(botId);
    if (!lane) {
      lane = { pending: [], writing: null, failing: false, unreadable: false, forgotten: false };
      this.#lanes.set(botId, lane);
    }
    return lane;
  }

  /** Builds an event and queues it for the agent's record. Never throws. */
  #record(botId: string, build: (stamp: Stamp) => MemoryEventInput | null): void {
    try {
      const provider = this.#providerOf(botId);
      // An agent that is gone gets no record back, whatever still arrives for it.
      if (provider === null) return;
      const event = build({ at: this.#now(), provider });
      if (!event) return;
      const lane = this.#lane(botId);
      lane.pending.push(event);
      if (lane.writing) return;
      const writing = this.#write(botId, lane);
      lane.writing = writing;
      this.#writers.add(writing);
      void writing.then(() => this.#writers.delete(writing));
    } catch (error) {
      this.#failed(botId, this.#lane(botId), error);
    }
  }

  /** Writes a lane's pending events, oldest first. Never rejects. */
  async #write(botId: string, lane: Lane): Promise<void> {
    // The call that captured the event returns before anything is opened or written.
    await Promise.resolve();
    try {
      for (let event = lane.pending.shift(); event; event = lane.pending.shift()) {
        try {
          if (await this.#append(botId, lane, event)) {
            lane.failing = false;
            // The record works: the lookups it holds, if they could not be read, are read again.
            const log = this.#lookups.get(botId);
            if (log?.state === "failed") log.state = "unread";
          }
        } catch (error) {
          // The event is lost: it is never retried, so nothing is ever written out of order.
          this.#failed(botId, lane, error);
        }
      }
    } finally {
      lane.writing = null;
    }
  }

  /** Writes one event. False when the agent's record is being removed: nothing was written. */
  async #append(botId: string, lane: Lane, event: MemoryEventInput): Promise<boolean> {
    for (let attempt = 0; ; attempt += 1) {
      const registro = await this.#store.registro(botId);
      if (lane.forgotten) return false;
      try {
        await registro.append(event);
        return true;
      } catch (error) {
        // The store closed the record under this write: it hands out an open one the next time.
        const closed = error instanceof MemoryUnavailableError && error.code === "closed";
        if (!closed || attempt > 0) throw error;
      }
    }
  }

  /** A write failed: the first failure of an episode tells the person, the others say nothing. */
  #failed(botId: string, lane: Lane, error: unknown): void {
    if (lane.failing || lane.forgotten) return;
    lane.failing = true;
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
  #lookedUp(botId: string, outcome: MemoryToolOutcome | null): void {
    const lane = this.#lanes.get(botId);
    if (!outcome) {
      this.#unreadable(botId, lane, "timeout");
    } else if (outcome.unavailable) {
      this.#unreadable(botId, lane, outcome.code ?? "unknown");
    } else if (outcome.code) {
      // The tool failed, not the record: the agent was told, and the person has nothing to do.
      console.warn(`Memory lookup failed (${outcome.code}).`);
    } else if (lane) {
      lane.unreadable = false;
    }
  }

  /**
   * A lookup could not read the record: the first of an episode tells the person, with the same
   * warning as a failed write. It says nothing when a failed write already told, and for an agent
   * that is gone.
   */
  #unreadable(botId: string, lane: Lane | undefined, code: string): void {
    if (!lane || lane.forgotten || lane.failing || lane.unreadable) return;
    lane.unreadable = true;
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
   * that were kept as a trace. Never throws.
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
      .then((record) => record.events({ kinds: ["tool_call"], visibility: ["trace"] }))
      .then(
        (events) => {
          let found = false;
          for (const event of events) {
            if (!event.turnId || !event.tool?.startsWith(MEMORY_TOOL_PREFIX)) continue;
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
