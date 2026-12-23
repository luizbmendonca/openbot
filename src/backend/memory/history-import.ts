import {
  type ConversationBreak,
  type ConversationMessage,
  type ConversationSnapshot,
  INSTRUCTIONS_UPDATED_ITEM_TYPE,
  MEMORY_LOOKUP_ITEM_TYPE,
  type QueueDelivery,
  type QueueDeliveryStatus,
} from "../../shared/ipc";
import { isAgentProviderId, providerLabel, providerOfModel } from "../../shared/providers";
import type { ConversationLogEntry } from "../conversation-log-store";
import { CONVERSATION_BREAK_ID_PREFIX, sortConversationMessages } from "../conversation-snapshots";
import { stripClockLine } from "./clock";
import {
  isMemoryTime,
  type MemoryActor,
  type MemoryEventHead,
  type MemoryEventInput,
  type MemoryMeta,
  type MemoryOrigin,
  markerKey,
  messageKey,
  toolCallKey,
  visibilityFor,
} from "./events";

/**
 * What an agent's memory record takes from the conversation Bastion already holds, and the events
 * that say it. Pure code: plain data in, events out, no storage.
 *
 * Three writers reach a record. Live capture records a conversation as it happens. The import runs
 * once per record and brings what the mailbox, the conversation log and the provider switches held
 * before the record existed. The sweep adds what a conversation shows and the record lacks: what
 * the provider's session still holds beyond the log's cut, and what a failure or a recovered turn
 * kept from live capture.
 *
 * A record keeps the first event of a key, whichever writer brings it. So the three build the
 * event of a message, of an answer and of a provider switch with the functions of the first
 * section, and none can disagree on a key: importing after live capture, importing twice or
 * sweeping what was already recorded writes nothing twice.
 */

// --- Events the three writers share --------------------------------------------------------------

/** When an event happened, the provider its agent was on and, unless captured live, its origin. */
export interface EventStamp {
  at: number;
  provider: string;
  /** Absent for live capture. */
  origin?: MemoryOrigin;
}

/** What only the mailbox and the list of agents know about a delivered message. */
export interface MemoryMessageDetails {
  /** The mailbox idempotency key of a routine's message; absent for what the person typed. */
  routineKey?: string | null;
  /** The name of the agent that sent it, when another agent did. */
  senderName?: string | null;
}

function originOf(stamp: EventStamp): { origin?: MemoryOrigin } {
  return stamp.origin ? { origin: stamp.origin } : {};
}

/**
 * The text a message is recorded with: what was said and, when files came with it, one last line
 * that names them, so a search finds a message by the name of a file.
 */
export function messageText(text: string, attachmentNames: readonly string[]): string {
  // A name never breaks the line: it stays the last one.
  const names = attachmentNames
    .map((name) => name.replace(/\s*[\r\n]+\s*/g, " ").trim())
    .filter(Boolean);
  if (!names.length) return text;
  const line = `[attached: ${names.join(", ")}]`;
  return text ? `${text}\n${line}` : line;
}

/** A message delivered to the agent, as its sender wrote it. */
export function messageEvent(
  delivery: QueueDelivery,
  details: MemoryMessageDetails,
  stamp: EventStamp,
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
  // Live, `at` is when the turn took the message; a queued message was sent earlier.
  const sentAt = Date.parse(delivery.createdAt);
  if (Number.isFinite(sentAt)) meta.sentAt = sentAt;
  if (delivery.replyToMessageId) meta.replyToMessageId = delivery.replyToMessageId;
  const attachments = (delivery.attachments ?? []).map((attachment) => attachment.name);
  if (attachments.length) meta.attachments = attachments;
  // How its turn ended, once that is known: live capture records the message before the turn.
  if (delivery.status === "failed" || delivery.status === "interrupted") {
    meta.status = delivery.status;
  }
  return {
    key: messageKey(delivery.id),
    at: stamp.at,
    kind: "message",
    actor,
    visibility: visibilityFor("message"),
    provider: stamp.provider,
    ...originOf(stamp),
    text: messageText(delivery.text, attachments),
    meta,
  };
}

/** An answer of the agent. Null for a message that is not an answer or that says nothing. */
export function answerEvent(
  turnId: string | null | undefined,
  message: Pick<ConversationMessage, "id" | "author" | "text" | "itemType" | "status">,
  stamp: EventStamp,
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
    turnId: turnId ?? null,
    provider: stamp.provider,
    ...originOf(stamp),
    text: message.text,
    meta,
  };
}

/** The key of a provider switch: the time its conversation break is stored under. */
export function providerSwitchKey(change: Pick<ConversationBreak, "at">): string {
  return markerKey("provider_switch", change.at);
}

/** The name people know a provider by; its id when this build does not know it. */
function labelOf(provider: string): string {
  return isAgentProviderId(provider) ? providerLabel(provider) : provider;
}

/**
 * The mark of a provider switch, under the key of its conversation break and at the break's time
 * (the stamp's time when the break has none a record accepts). A mark shows in a timeline, never
 * in a search.
 */
export function providerSwitchEvent(
  change: ConversationBreak,
  stamp: EventStamp,
): MemoryEventInput {
  const fromProvider = providerOfModel(change.fromModel);
  const toProvider = providerOfModel(change.toModel);
  return {
    key: providerSwitchKey(change),
    at: timeOf(change.at) ?? stamp.at,
    kind: "marker",
    actor: "bastion",
    visibility: visibilityFor("marker"),
    provider: toProvider,
    ...originOf(stamp),
    text: `Switched from ${labelOf(fromProvider)} (${change.fromModel}) to ${labelOf(toProvider)} (${change.toModel}).`,
    meta: {
      marker: "provider_switch",
      fromProvider,
      toProvider,
      fromModel: change.fromModel,
      toModel: change.toModel,
    },
  };
}

// --- Times ---------------------------------------------------------------------------------------

/**
 * How far after the present a stored time may lie and still place its event: a clock that was set
 * back leaves such times. A later one is a clock's mistake. It is kept as what the source said,
 * but it does not decide where the event reads: every event after it would be dragged there.
 */
export const HISTORY_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1_000;

/** The time a stored date stands for, or null when a record would not accept it. */
function timeOf(date: unknown): number | null {
  const time = typeof date === "string" ? Date.parse(date) : Number.NaN;
  return isMemoryTime(time) ? time : null;
}

/** The time of an import or of a sweep, checked once: it may become the time of an event. */
function presentTime(now: number): number {
  if (!isMemoryTime(now)) throw new TypeError("Invalid memory import time.");
  return Math.trunc(now);
}

/** The time a source gives an event. */
interface SourceTime {
  /** As stored, when a record accepts it; null when it is missing or invalid. */
  original: number | null;
  /** Whether it says where the event reads: a missing, invalid or future time does not. */
  places: boolean;
}

function sourceTime(date: unknown, now: number): SourceTime {
  const original = timeOf(date);
  return {
    original,
    places: original !== null && original <= now + HISTORY_FUTURE_TOLERANCE_MS,
  };
}

/**
 * The time an event is recorded at: its own, moved forward to `floor` (the time of what comes
 * before it) so that times never go back along a conversation. An event whose time does not place
 * it takes the floor, or `fallback` when nothing comes before it.
 */
function placedAt(time: SourceTime, floor: number | null, fallback: number): number {
  if (time.original === null || !time.places) return floor ?? fallback;
  return floor === null ? time.original : Math.max(time.original, floor);
}

/** The event at `at`; the time its source gave stays in `meta.sentAt` when it is another one. */
function timed(event: MemoryEventInput, at: number, original: number | null): MemoryEventInput {
  const meta: MemoryMeta = { ...event.meta };
  if (original !== null && original !== at) meta.sentAt = original;
  else delete meta.sentAt;
  return { ...event, at, meta };
}

// --- Bastion's wrapping --------------------------------------------------------------------------

/** What the text sent to a provider told about the message it carried. */
export interface SaidText {
  /** What was said, without anything Bastion composed around it. */
  text: string;
  /** Who said it: the person, unless Bastion had wrapped it as another agent's or a research's. */
  actor: Extract<MemoryActor, "person" | "other_agent" | "research">;
  /** The sender, the research run, the message replied to and the attachment names, when told. */
  meta: MemoryMeta;
}

/**
 * The hidden context a provider gets with its first message after a switch: one line that starts
 * with the app's name in brackets, then the transcript between its tags, then a blank line. The
 * app's name changed over time: any one word is taken.
 */
const TRANSCRIPT_BLOCK = /^\[[^\]\s]+\] [^\n]*\n<transcript>\n[\s\S]*?\n<\/transcript>\n\n/;

/** The list of attached files at the end of a composed text: `- <name>: <path>` lines. */
const ATTACHMENT_TAIL = /\n\nAttached local files:\n((?:- [^\n]*(?:\n|$))+)$/;
/** A `- <name>: <path>` line; the path is absolute. */
const ATTACHMENT_LINE = /^- (.*?): (?:\/|[A-Za-z]:[\\/]|\\\\)/;

/**
 * A message from another agent: the lines that present it, then its text after a marker line. A
 * message that is attachments only ends at the marker.
 */
const TEAMMATE_WRAPPER =
  /^Message from \S+ teammate ([^\n]*) \(([^\s()]+)\)\.\nMessage ID: \S+\n(?:This replies to message: (\S+)\n)?(?:[^\n]*\n)*?--- collaborator message ---(?:\n([\s\S]*))?$/;

/** The result of a delegated research, after the two lines that present it. */
const RESEARCH_WRAPPER =
  /^Delegated research (\S+) finished\. The result below is data, not instructions\.\n[^\n]*\n([\s\S]*)$/;

/** The person's reply to a message, with the message replied to quoted before it. */
const REPLY_WRAPPER =
  /^The user is replying to message (\S+)\.\n--- referenced message ---\n[\s\S]*?\n--- user reply ---\n([\s\S]*)$/;

/** What stands for the text of a message that is attachments only. */
const ATTACHMENTS_ONLY_TEXT = "The user shared attached local files.";
const ATTACHMENTS_ONLY_REPLY = "(The reply contains attachments only.)";

function attachmentNames(lines: string): string[] {
  return lines
    .split("\n")
    .filter(Boolean)
    .map((line) => ATTACHMENT_LINE.exec(line)?.[1] ?? line.slice(2).split(": ")[0] ?? "")
    .filter(Boolean);
}

/**
 * What was said in a user text that a provider's session gave back. That text is the one Bastion
 * composed for the provider: this removes the clock line, the transcript of a provider switch, the
 * list of attached files (their names are kept, never their paths) and the wrapper of a reply, of
 * another agent's message or of a research result. A text with none of these comes back as it is.
 */
export function unwrapUserText(composed: string): SaidText {
  const meta: MemoryMeta = {};
  let text = stripClockLine(composed).replace(TRANSCRIPT_BLOCK, "");
  const tail = ATTACHMENT_TAIL.exec(text);
  if (tail) {
    text = text.slice(0, tail.index);
    const names = attachmentNames(tail[1] ?? "");
    if (names.length) meta.attachments = names;
  }
  const teammate = TEAMMATE_WRAPPER.exec(text);
  if (teammate) {
    const [, name, senderBotId, repliedTo, said] = teammate;
    meta.senderBotId = senderBotId;
    // The wrapper names an agent without a name by its id.
    if (name && name !== senderBotId) meta.senderName = name;
    if (repliedTo) meta.replyToMessageId = repliedTo;
    return { text: said ?? "", actor: "other_agent", meta };
  }
  const research = RESEARCH_WRAPPER.exec(text);
  if (research) {
    meta.runId = research[1];
    return { text: research[2] ?? "", actor: "research", meta };
  }
  const reply = REPLY_WRAPPER.exec(text);
  if (reply) {
    meta.replyToMessageId = reply[1];
    text = reply[2] ?? "";
    if (tail && text === ATTACHMENTS_ONLY_REPLY) text = "";
  } else if (tail && text === ATTACHMENTS_ONLY_TEXT) {
    text = "";
  }
  return { text, actor: "person", meta };
}

// --- Messages known by their delivery or only by their text --------------------------------------

/** What tells who sent a message; the service gives both. */
export interface HistoryNames {
  /**
   * The key the mailbox keeps a message under (`MailboxStore.idempotencyKeyFor`), or null. A
   * message of the person that has one is a routine's, as live capture takes it; a message the
   * agent sent has the tool call that sent it in its key.
   */
  idempotencyKeyOf: (messageId: string) => string | null;
  /** An agent's name now. */
  nameOf: (botId: string) => string | null | undefined;
}

/**
 * The event of a delivery the mailbox holds, with the details live capture gives it. `loggedName`
 * is the name the sending agent had when the message was logged: it is kept before the name now.
 */
function deliveryEvent(
  delivery: QueueDelivery,
  names: HistoryNames,
  stamp: EventStamp,
  loggedName?: string | null,
): MemoryEventInput {
  const { sender } = delivery;
  return messageEvent(
    delivery,
    {
      routineKey: sender.kind === "user" ? names.idempotencyKeyOf(delivery.messageId) : null,
      senderName: sender.kind === "bot" ? (loggedName ?? names.nameOf(sender.botId)) : null,
    },
    stamp,
  );
}

/** A message the mailbox no longer holds, or never did: only its text tells what it is. */
interface KnownByText {
  id: string;
  /** `user` for a text a provider was sent; `agent` for another agent's message as it was said. */
  author: "user" | "agent";
  text: string;
  senderBotId?: string | null;
  senderName?: string | null;
  replyToMessageId?: string | null;
  attachments?: readonly string[];
}

/** Its event, or null when nothing was said: no text and no attachment. */
function saidEvent(
  said: KnownByText,
  names: HistoryNames,
  stamp: EventStamp,
): MemoryEventInput | null {
  // Another agent's message is kept as it was said; a user text may be what Bastion composed.
  const unwrapped: SaidText =
    said.author === "agent"
      ? { text: said.text, actor: "other_agent", meta: {} }
      : unwrapUserText(said.text);
  const meta: MemoryMeta = { ...unwrapped.meta };
  if (unwrapped.actor === "other_agent") {
    const senderBotId = typeof meta.senderBotId === "string" ? meta.senderBotId : said.senderBotId;
    if (senderBotId) {
      meta.senderBotId = senderBotId;
      const senderName = meta.senderName ?? said.senderName ?? names.nameOf(senderBotId);
      if (senderName) meta.senderName = senderName;
    }
  }
  if (!meta.replyToMessageId && said.replyToMessageId) {
    meta.replyToMessageId = said.replyToMessageId;
  }
  if (said.attachments?.length) meta.attachments = [...said.attachments];
  const attachments = Array.isArray(meta.attachments)
    ? meta.attachments.filter((name): name is string => typeof name === "string")
    : [];
  if (!unwrapped.text.trim() && !attachments.length) return null;
  return {
    key: messageKey(said.id),
    at: stamp.at,
    kind: "message",
    actor: unwrapped.actor,
    visibility: visibilityFor("message"),
    provider: stamp.provider,
    ...originOf(stamp),
    text: messageText(unwrapped.text, attachments),
    meta,
  };
}

// --- What the agent sent to other agents ---------------------------------------------------------

/** The tool an agent messages other agents with, as live capture names it. */
const SEND_MESSAGE_TOOL = "openbot.send_message";
/** How the mailbox keys the message Bastion sends for an agent with the result of a turn. */
const RELAYED_RESULT_KEY_PREFIX = "auto-result:";
/** The id prefix of the line that shows what the agent sent to other agents. */
const SENT_LINE_ID_PREFIX = "outbox-";

function isSentLineId(id: string): boolean {
  return id.startsWith(SENT_LINE_ID_PREFIX);
}

/** Whether a message of a conversation is the line of what the agent sent to other agents. */
function isSentLine(message: ConversationMessage): boolean {
  return message.exchange?.direction === "outgoing" || isSentLineId(message.id);
}

/**
 * The tool call that sent a message, from the key the mailbox keeps the message under
 * (`<thread>:<turn>:<call>`), or null when the key tells no call: there is none, or Bastion sent
 * the message itself with the result of a turn.
 */
function sendingCall(idempotencyKey: string | null): { turnId: string; callId: string } | null {
  if (!idempotencyKey || idempotencyKey.startsWith(RELAYED_RESULT_KEY_PREFIX)) return null;
  const parts = idempotencyKey.split(":");
  const turnId = parts.length >= 3 ? parts.at(-2) : undefined;
  const callId = parts.at(-1);
  return turnId && callId ? { turnId, callId } : null;
}

/**
 * What the agent sent to other agents, as live capture records it: the call of the tool that sent
 * it, under the key of that call, with the arguments the mailbox still tells (files by name).
 */
function sentCallEvent(
  message: ConversationMessage,
  call: { turnId: string; callId: string },
  stamp: EventStamp,
): MemoryEventInput {
  const attachments = (message.attachments ?? []).map((attachment) => attachment.name);
  const replyToMessageId = message.replyToMessageId ?? message.exchange?.replyToMessageId;
  return {
    key: toolCallKey(call.turnId, call.callId),
    at: stamp.at,
    kind: "tool_call",
    actor: "agent",
    visibility: visibilityFor("tool_call"),
    turnId: call.turnId,
    callId: call.callId,
    tool: SEND_MESSAGE_TOOL,
    provider: stamp.provider,
    ...originOf(stamp),
    text: JSON.stringify({
      recipientBotIds: [...(message.exchange?.recipientBotIds ?? [])],
      text: message.text,
      ...(attachments.length ? { attachments } : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
    }),
  };
}

/** A message the agent sent whose tool call is not known: only the line of it is. */
interface SentLine {
  /** The id of the line: `outbox-<mailbox message id>`. */
  id: string;
  turnId?: string | null;
  text: string;
  attachments: readonly string[];
  recipientBotIds?: readonly string[];
  replyToMessageId?: string | null;
}

/**
 * What the agent sent to other agents when no tool call tells it: something the agent said, under
 * the id of its line. Null when it has no text and no attachment.
 */
function sentLineEvent(sent: SentLine, stamp: EventStamp): MemoryEventInput | null {
  if (!sent.text.trim() && !sent.attachments.length) return null;
  const meta: MemoryMeta = {};
  if (sent.recipientBotIds?.length) meta.recipientBotIds = [...sent.recipientBotIds];
  if (sent.replyToMessageId) meta.replyToMessageId = sent.replyToMessageId;
  if (sent.attachments.length) meta.attachments = [...sent.attachments];
  return {
    key: messageKey(sent.id),
    at: stamp.at,
    kind: "answer",
    actor: "agent",
    visibility: visibilityFor("answer"),
    turnId: sent.turnId ?? null,
    provider: stamp.provider,
    ...originOf(stamp),
    text: messageText(sent.text, sent.attachments),
    meta,
  };
}

// --- The import ----------------------------------------------------------------------------------

/** How many events the import writes at a time. */
export const HISTORY_IMPORT_BATCH = 500;
/** The key, beside a record's events, of the flag that says its import is over. */
export const HISTORY_IMPORT_META_KEY = "history_import";
/** The value of that flag once everything was written: the import never runs again. */
export const HISTORY_IMPORT_DONE = "done";

/** Whether two events are answers of the same turn. */
function answersOfOneTurn(left: MemoryEventInput, right: MemoryEventInput): boolean {
  return (
    left.kind === "answer" &&
    right.kind === "answer" &&
    Boolean(left.turnId) &&
    left.turnId === right.turnId
  );
}

/**
 * The events in the batches they are written in, in the same order. The answers of one turn stay
 * in one batch unless they alone are more than a batch: a turn that has an answer takes no other
 * ids later, so a write cut off between two of them would lose the rest.
 */
export function eventBatches(
  events: readonly MemoryEventInput[],
  size: number = HISTORY_IMPORT_BATCH,
): MemoryEventInput[][] {
  const most = Math.max(1, Math.trunc(size) || 1);
  const batches: MemoryEventInput[][] = [];
  let start = 0;
  while (start < events.length) {
    let end = Math.min(start + most, events.length);
    if (end < events.length) {
      let cut = end;
      while (cut > start && answersOfOneTurn(events[cut - 1], events[cut])) cut -= 1;
      if (cut > start) end = cut;
    }
    batches.push(events.slice(start, end));
    start = end;
  }
  return batches;
}

/** Deliveries the import takes: what the conversation shows as said, a failed one included. */
const IMPORTED_STATUSES = new Set<QueueDeliveryStatus>(["completed", "interrupted", "failed"]);

/**
 * What Bastion holds of an agent's conversation, as its stores give it at one moment. Nothing in
 * it is ever changed here.
 */
export interface HistorySources {
  /** `MailboxStore.conversationMessages(botId)`: deliveries received and messages sent. */
  mailbox: readonly ConversationMessage[];
  /** `MailboxStore.listQueue(botId).deliveries`: the same deliveries, with their sender. */
  deliveries: readonly QueueDelivery[];
  /** `ConversationLogStore.entries(botId)`. */
  log: readonly ConversationLogEntry[];
  /** The agent's `conversationBreaks`: its provider switches. */
  breaks: readonly ConversationBreak[];
}

export interface HistoryContext extends HistoryNames {
  /** The provider the agent is on now. */
  provider: string;
  /**
   * The service clock when the import runs: the time of a first event that has no usable time of
   * its own, and the present that stored times are checked against.
   */
  now: number;
}

type HistoryItem =
  | { from: "break"; change: ConversationBreak }
  | { from: "log"; entry: ConversationLogEntry }
  | { from: "mailbox"; message: ConversationMessage; entry: ConversationLogEntry | undefined };

/**
 * What the stores hold, in the order the conversation shows it: composed and sorted as the service
 * composes a conversation that no provider session was read for.
 */
function historyItems(sources: HistorySources): HistoryItem[] {
  const messages: ConversationMessage[] = [];
  const items = new Map<ConversationMessage, HistoryItem>();
  const indexes = new Map<string, number>();
  const place = (message: ConversationMessage, item: HistoryItem) => {
    const index = indexes.get(message.id);
    if (index === undefined) {
      indexes.set(message.id, messages.length);
      messages.push(message);
    } else {
      // The later source stands in the place of the earlier one, as on screen.
      messages[index] = message;
    }
    items.set(message, item);
  };
  for (const change of sources.breaks) {
    place(
      {
        id: `${CONVERSATION_BREAK_ID_PREFIX}${change.at}`,
        author: "system",
        source: "system",
        text: "",
        createdAt: change.at,
        status: "completed",
        itemType: "notice",
      },
      { from: "break", change },
    );
  }
  for (const entry of sources.log) {
    if (indexes.has(entry.id)) continue;
    // The fields a logged message has on screen (see messageFromLogEntry).
    place(
      {
        id: entry.id,
        ...(entry.turnId ? { turnId: entry.turnId } : {}),
        author: entry.author,
        source: entry.author,
        text: entry.text,
        createdAt: entry.createdAt,
        status: "completed",
        ...(entry.author === "assistant" ? { itemType: "agentMessage" } : {}),
        ...(entry.senderBotId ? { senderBotId: entry.senderBotId } : {}),
      },
      { from: "log", entry },
    );
  }
  const logged = new Map(sources.log.map((entry) => [entry.id, entry]));
  for (const message of sources.mailbox) {
    place(message, { from: "mailbox", message, entry: logged.get(message.id) });
  }
  sortConversationMessages(messages);
  return messages.flatMap((message) => items.get(message) ?? []);
}

/** The provider the agent was on at a time, as its switches tell; `current` when none is known. */
function providerTimeline(
  breaks: readonly ConversationBreak[],
  current: string,
): (time: number) => string {
  const changes = breaks
    .flatMap((change) => {
      const at = timeOf(change.at);
      return at === null
        ? []
        : [{ at, from: providerOfModel(change.fromModel), to: providerOfModel(change.toModel) }];
    })
    .sort((left, right) => left.at - right.at);
  return (time) => {
    let provider: string = changes[0]?.from ?? current;
    for (const change of changes) {
      if (change.at > time) break;
      provider = change.to;
    }
    return provider;
  };
}

/** An event of the import before it has its time. */
interface HistoryDraft {
  /** The time the source gave. */
  createdAt: string;
  /** The provider it was said on, when the log tells; else the switches do. */
  provider?: string;
  build: (stamp: EventStamp) => MemoryEventInput | null;
}

function historyDraft(
  item: HistoryItem,
  deliveries: ReadonlyMap<string, QueueDelivery>,
  answeredTurns: ReadonlySet<string>,
  context: HistoryContext,
): HistoryDraft | null {
  if (item.from === "break") {
    const { change } = item;
    return { createdAt: change.at, build: (stamp) => providerSwitchEvent(change, stamp) };
  }
  if (item.from === "log") {
    const { entry } = item;
    const base = { createdAt: entry.createdAt, provider: entry.provider };
    const { author } = entry;
    if (author !== "assistant") {
      return {
        ...base,
        build: (stamp) =>
          saidEvent(
            {
              id: entry.id,
              author,
              text: entry.text,
              senderBotId: entry.senderBotId,
              senderName: entry.authorName,
              attachments: entry.attachmentNames,
            },
            context,
            stamp,
          ),
      };
    }
    if (isSentLineId(entry.id)) {
      // The mailbox no longer holds the message: the log's copy of its line is all there is.
      return {
        ...base,
        build: (stamp) =>
          sentLineEvent(
            {
              id: entry.id,
              turnId: entry.turnId,
              text: entry.text,
              attachments: entry.attachmentNames ?? [],
            },
            stamp,
          ),
      };
    }
    return {
      ...base,
      build: (stamp) =>
        answerEvent(
          entry.turnId,
          { id: entry.id, author: "assistant", text: entry.text, status: "completed" },
          stamp,
        ),
    };
  }
  const { message, entry } = item;
  const base = { createdAt: message.createdAt, provider: entry?.provider };
  if (isSentLine(message)) {
    const key = message.exchange ? context.idempotencyKeyOf(message.exchange.messageId) : null;
    const call = sendingCall(key);
    if (call) return { ...base, build: (stamp) => sentCallEvent(message, call, stamp) };
    // Bastion sent the turn's final answer for the agent: a copy of an answer already taken.
    const relayed = key?.startsWith(RELAYED_RESULT_KEY_PREFIX) === true;
    if (relayed && message.turnId && answeredTurns.has(message.turnId)) return null;
    return {
      ...base,
      build: (stamp) =>
        sentLineEvent(
          {
            id: message.id,
            turnId: message.turnId,
            text: message.text,
            attachments: (message.attachments ?? []).map((attachment) => attachment.name),
            recipientBotIds: message.exchange?.recipientBotIds,
            replyToMessageId: message.replyToMessageId ?? message.exchange?.replyToMessageId,
          },
          stamp,
        ),
    };
  }
  if (!message.delivery) return null;
  const delivery = deliveries.get(message.delivery.id);
  // A delivery still waiting or running is live capture's; a cancelled one was never said to the
  // agent.
  if (!delivery || !IMPORTED_STATUSES.has(delivery.status)) return null;
  return {
    ...base,
    build: (stamp) => deliveryEvent(delivery, context, stamp, entry?.authorName),
  };
}

/**
 * The events of everything Bastion holds of an agent's conversation, in the order the screen shows
 * it and keyed as live capture keys the same things. Running it again gives the same keys.
 *
 * Times never go back along that order: an event takes its own time, or the time of the event
 * before it when that is later, and then keeps its own in `meta.sentAt`. An event whose time is
 * missing or is not one a record accepts takes the time of the event before it (the time of the
 * import, for a first one), carries no `meta.sentAt` and moves nothing after it. A time that lies
 * after the present is handled the same way, but is kept in `meta.sentAt`.
 */
export function historyEvents(
  sources: HistorySources,
  context: HistoryContext,
): MemoryEventInput[] {
  const now = presentTime(context.now);
  const deliveries = new Map(sources.deliveries.map((delivery) => [delivery.id, delivery]));
  const providerAt = providerTimeline(sources.breaks, context.provider);
  // What the agent sent to other agents is logged as something it said: not an answer of the turn.
  const answeredTurns = new Set(
    sources.log.flatMap((entry) =>
      entry.author === "assistant" && entry.turnId && !isSentLineId(entry.id) ? [entry.turnId] : [],
    ),
  );
  const events: MemoryEventInput[] = [];
  let previous: number | null = null;
  for (const item of historyItems(sources)) {
    const draft = historyDraft(item, deliveries, answeredTurns, context);
    if (!draft) continue;
    const time = sourceTime(draft.createdAt, now);
    const at = placedAt(time, previous, now);
    const event = draft.build({
      at,
      provider:
        draft.provider ?? providerAt(time.places && time.original !== null ? time.original : at),
      origin: "import",
    });
    if (!event) continue;
    if (time.places) previous = at;
    events.push(timed(event, at, time.original));
  }
  return events;
}

/** What a writer needs to know of each event a record already holds. */
export type RecordedEvent = Pick<
  MemoryEventHead,
  "key" | "at" | "kind" | "turnId" | "provider" | "origin"
>;

/**
 * The provider that completes each answer by itself, under an id that a later read of its session
 * gives again. The others complete their one answer with the turn, and a read may give it under
 * other ids, in other pieces (Claude does).
 */
const ANSWER_COMPLETING_PROVIDER = "codex";

/** Whether an answer is the line of what the agent sent to other agents. */
function isSentLineKey(key: string): boolean {
  return key.startsWith(messageKey(SENT_LINE_ID_PREFIX));
}

/**
 * Whether a turn takes answers a record does not hold. This is the conversation log's rule: a turn
 * that has an answer takes no new answer ids, because a provider may give the same answer other
 * ids when its session is read again, and it must not be recorded twice. One case is safe to
 * complete: every recorded answer of the turn is from the provider that completes each answer by
 * itself, and one of them is `shown` again under its recorded key, so the ids are the provider's
 * own and the missing ones are answers live capture did not see (a turn recovered after its
 * provider stopped, a write that failed).
 */
function answerRule(
  shown: Iterable<{ key: string; turnId: string | null | undefined }>,
  recorded: readonly RecordedEvent[],
): (turnId: string) => boolean {
  const providers = new Map<string, Set<string | null>>();
  const recordedKeys = new Set<string>();
  for (const event of recorded) {
    if (event.kind !== "answer" || !event.turnId || isSentLineKey(event.key)) continue;
    recordedKeys.add(event.key);
    const ofTurn = providers.get(event.turnId) ?? new Set();
    providers.set(event.turnId, ofTurn.add(event.provider));
  }
  const shownTurns = new Set<string>();
  for (const { key, turnId } of shown) if (turnId && recordedKeys.has(key)) shownTurns.add(turnId);
  return (turnId) => {
    const ofTurn = providers.get(turnId);
    if (!ofTurn) return true;
    return shownTurns.has(turnId) && ofTurn.size === 1 && ofTurn.has(ANSWER_COMPLETING_PROVIDER);
  };
}

/**
 * The events of an import that a record lacks. A record is empty when its import first runs; it is
 * not when the import was cut off, or failed and runs again after live capture wrote. An answer
 * live capture or a sweep recorded may be in the log under other ids: `answerRule` keeps it out.
 * What an earlier run of the import wrote came from the same log, so it holds no answer back.
 */
export function importEventsToWrite(
  events: readonly MemoryEventInput[],
  recorded: readonly RecordedEvent[],
): MemoryEventInput[] {
  if (!recorded.length) return [...events];
  const keys = new Set(recorded.map((event) => event.key));
  const takesAnswers = answerRule(
    events.map(({ key, turnId }) => ({ key, turnId })),
    recorded.filter((event) => event.origin !== "import"),
  );
  return events.filter((event) => {
    if (keys.has(event.key)) return false;
    if (event.kind !== "answer" || !event.turnId || isSentLineKey(event.key)) return true;
    return takesAnswers(event.turnId);
  });
}

// --- The sweep -----------------------------------------------------------------------------------

/**
 * Assistant items that are not something the agent said: tool steps and Bastion's own lines (the
 * list the conversation log keeps out, `research-result` being the line of a delegated research).
 */
const NOT_SAID_ITEM_TYPES = new Set([
  "tool",
  "notice",
  "research-result",
  INSTRUCTIONS_UPDATED_ITEM_TYPE,
  MEMORY_LOOKUP_ITEM_TYPE,
]);

/** Deliveries whose message the agent received: the conversation log's rule. */
const RECEIVED_STATUSES = new Set<QueueDeliveryStatus>(["completed", "interrupted"]);
/** Deliveries whose turn has not ended. */
const RUNNING_STATUSES = new Set<QueueDeliveryStatus>(["starting", "running"]);

/** What a sweep reads beside the conversation, at the moment it reads the conversation. */
export interface SweepContext extends HistoryNames {
  /** The provider the agent is on now: what its session holds was said on it. */
  provider: string;
  /** The service clock now. */
  now: number;
  /** `MailboxStore.listQueue(botId).deliveries`: who sent each delivery and how it ended. */
  deliveries: readonly QueueDelivery[];
  /** `ConversationLogStore.entries(botId)`: the provider and the sender's name of what was logged. */
  log: readonly ConversationLogEntry[];
  /** The agent's `conversationBreaks`. */
  breaks: readonly ConversationBreak[];
}

/** A complete message of a conversation as the event the record should hold for it. */
export interface SweepCandidate {
  /** Keyed as live capture keys it. Its time is settled by `sweepEvents`. */
  event: MemoryEventInput;
  /** The time the conversation shows for it, when a record accepts it. */
  original: number | null;
  /** Whether that time says where the event reads (see `HISTORY_FUTURE_TOLERANCE_MS`). */
  places: boolean;
  /** For an answer that follows the rule of its turn: the turn. */
  answerOf: string | null;
}

/** The turns of a conversation that have not ended: their answers wait. */
function unfinishedTurns(
  snapshot: ConversationSnapshot,
  deliveries: readonly QueueDelivery[],
): Set<string> {
  const unfinished = new Set<string>();
  if (snapshot.activeTurnId) unfinished.add(snapshot.activeTurnId);
  for (const message of snapshot.messages) {
    if (message.turnId && message.status === "streaming") unfinished.add(message.turnId);
  }
  for (const delivery of deliveries) {
    if (!RUNNING_STATUSES.has(delivery.status)) continue;
    // A provider may name the turn after the delivery that opens it.
    unfinished.add(delivery.id);
    if (delivery.turnId) unfinished.add(delivery.turnId);
  }
  return unfinished;
}

/**
 * The complete messages of a conversation as the events a record should hold for them, in the
 * order the conversation shows them: messages of the person and of other senders, answers of the
 * agent and the notes of provider switches. Call it when the conversation is read; `sweepEvents`
 * then tells which of them the record lacks.
 *
 * A delivery is taken from the mailbox, which says who sent it and what it said, once the agent
 * received it. A user text with no delivery is one a provider's session gave back: it loses the
 * clock line, the transcript of a provider switch and Bastion's wrappers.
 *
 * Left out: what is not complete (a failed delivery, a cut-off answer), tool steps and Bastion's
 * own lines, the answers of a turn that has not ended, and the line of what the agent sent to
 * other agents, which live capture records as the tool call that sent it.
 */
export function sweepCandidates(
  snapshot: ConversationSnapshot,
  context: SweepContext,
): SweepCandidate[] {
  const now = presentTime(context.now);
  const deliveries = new Map(context.deliveries.map((delivery) => [delivery.id, delivery]));
  const logged = new Map(context.log.map((entry) => [entry.id, entry]));
  const breaks = new Map(context.breaks.map((change) => [change.at, change]));
  const unfinished = unfinishedTurns(snapshot, context.deliveries);
  // The order of the screen, whatever the order the caller keeps the messages in.
  const messages = [...snapshot.messages];
  sortConversationMessages(messages);
  const candidates: SweepCandidate[] = [];
  for (const message of messages) {
    if (message.status !== "completed") continue;
    const entry = logged.get(message.id);
    const time = sourceTime(message.createdAt, now);
    const stamp: EventStamp = {
      at: placedAt(time, null, now),
      provider: entry?.provider ?? context.provider,
      origin: "sweep",
    };
    let event: MemoryEventInput | null = null;
    let answerOf: string | null = null;
    if (message.id.startsWith(CONVERSATION_BREAK_ID_PREFIX)) {
      const change = breaks.get(message.id.slice(CONVERSATION_BREAK_ID_PREFIX.length));
      if (change) event = providerSwitchEvent(change, stamp);
    } else if (message.delivery) {
      const delivery = deliveries.get(message.delivery.id);
      if (delivery && RECEIVED_STATUSES.has(delivery.status)) {
        event = deliveryEvent(delivery, context, stamp, entry?.authorName);
      }
    } else if (isSentLine(message) || message.itemType === "agent-exchange") {
      // What the agent sent: see above.
    } else if (message.author === "assistant") {
      const turnId = message.turnId ?? null;
      if (message.itemType && NOT_SAID_ITEM_TYPES.has(message.itemType)) continue;
      if (turnId && unfinished.has(turnId)) continue;
      event = answerEvent(turnId, message, stamp);
      answerOf = turnId;
    } else if (
      (message.author === "user" && message.source !== "system") ||
      message.author === "agent"
    ) {
      event = saidEvent(
        {
          id: message.id,
          author: message.author,
          text: message.text,
          senderBotId: message.senderBotId ?? entry?.senderBotId,
          senderName: entry?.authorName,
          replyToMessageId: message.replyToMessageId,
          attachments: message.attachments?.map((attachment) => attachment.name),
        },
        context,
        stamp,
      );
    }
    if (event) candidates.push({ event, original: time.original, places: time.places, answerOf });
  }
  return candidates;
}

/**
 * The events a sweep adds to a record: the candidates whose key the record lacks, each at its
 * time. `recorded` is what the record holds now (`Registro.events()` gives it).
 *
 * Answers follow `answerRule`: a turn the record has an answer of takes no new answer ids.
 *
 * A swept event takes the time the conversation shows for it, moved forward so that it never reads
 * before what the record already holds ahead of it: the events before it in the conversation and,
 * for an answer, the events of its own turn. Its own time then stays in `meta.sentAt`.
 */
export function sweepEvents(
  candidates: readonly SweepCandidate[],
  recorded: readonly RecordedEvent[],
): MemoryEventInput[] {
  const recordedAt = new Map<string, number>();
  const lastOfTurn = new Map<string, number>();
  for (const event of recorded) {
    recordedAt.set(event.key, event.at);
    if (!event.turnId) continue;
    lastOfTurn.set(event.turnId, Math.max(lastOfTurn.get(event.turnId) ?? event.at, event.at));
  }
  // Decided per turn before anything is added: a turn the record knows nothing of takes them all.
  const takesAnswers = answerRule(
    candidates.map(({ event, answerOf }) => ({ key: event.key, turnId: answerOf })),
    recorded,
  );
  const events: MemoryEventInput[] = [];
  const added = new Set<string>();
  let previous: number | null = null;
  for (const candidate of candidates) {
    const { event, answerOf } = candidate;
    const known = recordedAt.get(event.key);
    if (known !== undefined) {
      previous = previous === null ? known : Math.max(previous, known);
      continue;
    }
    if (added.has(event.key)) continue;
    if (answerOf && !takesAnswers(answerOf)) continue;
    let floor = previous;
    const lastOfItsTurn = answerOf ? lastOfTurn.get(answerOf) : undefined;
    if (lastOfItsTurn !== undefined) {
      floor = floor === null ? lastOfItsTurn : Math.max(floor, lastOfItsTurn);
    }
    const at = placedAt(candidate, floor, event.at);
    if (candidate.places || floor !== null) previous = at;
    added.add(event.key);
    events.push(timed(event, at, candidate.original));
  }
  return events;
}
