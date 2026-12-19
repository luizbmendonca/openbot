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
import { MemoryUnavailableError, type Registro } from "./registro";

/**
 * What the agent service calls to keep each agent's memory record as its conversation happens:
 * every method takes what was just said or done and records it as one event.
 *
 * A turn never waits for memory and never fails because of it. A capture method builds its event,
 * queues it and returns; the event is written afterwards, in call order. No method throws. When a
 * record cannot be written, the events of that moment are lost, the person is told once, and the
 * turn goes on as if memory did not exist.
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
 * The provider that completes each answer by itself. The others complete their one answer in the
 * same step as the turn, whatever the turn's status: see `turnEnded`.
 */
const ANSWER_COMPLETING_PROVIDER = "codex";

/** What AgentMemory needs of the memory store; MemoryStore provides it. */
export interface AgentMemoryStore {
  registro(botId: string): Promise<Pick<Registro, "append">>;
  delete(botId: string): Promise<void>;
  close(): Promise<void>;
}

export interface AgentMemoryOptions {
  /** The provider an agent is on, or null when there is no such agent: nothing is recorded then. */
  providerOf: (botId: string) => string | null;
  /** Called once per failure episode of an agent, at its first write that fails. */
  onUnavailable: (botId: string) => void;
  /** The clock of event times; `Date.now` when absent. */
  now?: () => number;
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
  /** The agent's record is being removed: nothing more of this lane is written. */
  forgotten: boolean;
}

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

function toolCallEvent(call: DynamicToolCallParams, stamp: Stamp): MemoryEventInput {
  return {
    key: toolCallKey(call.turnId, call.callId),
    at: stamp.at,
    kind: "tool_call",
    actor: "agent",
    visibility: visibilityFor("tool_call"),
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
    visibility: visibilityFor("tool_result"),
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

// --- Capture -------------------------------------------------------------------------------------

export class AgentMemory {
  readonly #store: AgentMemoryStore;
  readonly #providerOf: (botId: string) => string | null;
  readonly #onUnavailable: (botId: string) => void;
  readonly #now: () => number;
  readonly #lanes = new Map<string, Lane>();
  /** Every writer still running, also of a lane that was forgotten meanwhile. */
  readonly #writers = new Set<Promise<void>>();

  constructor(store: AgentMemoryStore, options: AgentMemoryOptions) {
    this.#store = store;
    this.#providerOf = options.providerOf;
    this.#onUnavailable = options.onUnavailable;
    this.#now = options.now ?? Date.now;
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
      lane = { pending: [], writing: null, failing: false, forgotten: false };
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
          if (await this.#append(botId, lane, event)) lane.failing = false;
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
}
