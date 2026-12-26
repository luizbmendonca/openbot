import { setTimeout as delay } from "node:timers/promises";
import {
  AGENT_CHANGED_ITEM_TYPE,
  type ConversationMessage,
  type ConversationSnapshot,
} from "../shared/ipc";
import { isClaudeCompactionOutput, isClaudeCompactionSummary } from "./claude-session-markers";
import { type ConversationLogEntry, isLoggedClaudeReply } from "./conversation-log-store";
import type { DeliveryContext } from "./mailbox-store";
import { stripTurnHead } from "./memory/turn-head";
import type { ThreadItem, ThreadResponse } from "./protocol";

/**
 * The conversation a runtime read back. What a turn said is timed from the message it answers, so
 * both stay together; when that message waited in the queue while the thread's agent changed (one
 * of `agentChangeTimes`), from the turn's own start, so the answer stays after the change's note.
 */
export function snapshotFromThread(
  botId: string,
  thread: ThreadResponse["thread"],
  findDelivery: (deliveryId: string) => DeliveryContext | null,
  agentChangeTimes: readonly string[] = [],
): ConversationSnapshot {
  const messages: ConversationMessage[] = [];
  for (const turn of thread.turns ?? []) {
    const items = turn.items ?? [];
    const firstUserItem = items.find(
      (item) => item.type === "userMessage" && typeof item.clientId === "string",
    );
    const firstDelivery = firstUserItem?.clientId ? findDelivery(firstUserItem.clientId) : null;
    const deliveryTime = firstDelivery ? Date.parse(firstDelivery.delivery.createdAt) : Number.NaN;
    // Bastion's own record of the start, else the runtime's, which only Codex tells (in seconds).
    const recordedStart = Date.parse(firstDelivery?.startedAt ?? "");
    const turnStartedAt = Number.isFinite(recordedStart)
      ? recordedStart
      : turn.startedAt
        ? Math.round(turn.startedAt * 1_000)
        : Number.NaN;
    const waitedThroughChange = agentChangeTimes.some((at) => {
      const time = Date.parse(at);
      return deliveryTime < time && time <= turnStartedAt;
    });
    const baseTime =
      Number.isFinite(deliveryTime) && !waitedThroughChange
        ? deliveryTime
        : Number.isFinite(turnStartedAt)
          ? turnStartedAt
          : Date.now();
    for (const [itemIndex, item] of items.entries()) {
      const createdAt = new Date(baseTime + itemIndex).toISOString();
      if (item.type === "userMessage" && typeof item.id === "string") {
        const delivery = item.clientId ? findDelivery(item.clientId) : null;
        // The provider holds the text as Bastion sent it, headed by the clock line and the blocks
        // that only the agent reads. A message shown from that copy, for want of its delivery,
        // loses them: the person never wrote them. An item that is nothing else is not shown.
        const text = stripTurnHead(userItemText(item));
        if (text) {
          messages.push({
            id: delivery?.delivery.id ?? item.id,
            turnId: turn.id,
            author: delivery?.delivery.sender.kind === "bot" ? "agent" : "user",
            source: delivery?.delivery.sender.kind === "bot" ? "agent" : "user",
            senderBotId:
              delivery?.delivery.sender.kind === "bot" ? delivery.delivery.sender.botId : undefined,
            replyToMessageId: delivery?.delivery.replyToMessageId,
            attachments: delivery?.delivery.attachments,
            delivery: delivery
              ? {
                  id: delivery.delivery.id,
                  status: delivery.delivery.status,
                  position: delivery.delivery.position,
                }
              : undefined,
            text: delivery?.delivery.text ?? text,
            createdAt: delivery?.delivery.createdAt ?? createdAt,
            status: "completed",
          });
        }
      }
      if (item.type === "agentMessage" && typeof item.id === "string" && item.text) {
        messages.push({
          id: item.id,
          turnId: turn.id,
          author: "assistant",
          text: item.text,
          createdAt,
          status: normalizeCompletionStatus(turn.status ?? "completed"),
          itemType: typeof item.phase === "string" ? item.phase : "agentMessage",
        });
      }
    }
  }
  sortConversationMessages(messages);
  return { botId, threadId: thread.id, activeTurnId: null, revision: 0, messages };
}

/**
 * A Claude session without what Claude Code wrote in it at a compaction. After the summary it also
 * keeps the latest replies, without the messages they answer, and then goes on with the turn that was
 * running. The log shows the kept ones in their own turn, so they go up to the first it does not
 * hold: a later one is new, even when it repeats an old text.
 */
export function withoutCompactionRecords(
  thread: ThreadResponse["thread"],
  findDelivery: (deliveryId: string) => DeliveryContext | null,
  logged: readonly ConversationLogEntry[],
): ThreadResponse["thread"] {
  const turns = thread.turns?.map((turn) => {
    const [first, ...rest] = turn.items ?? [];
    if (first?.type !== "userMessage" || (first.clientId && findDelivery(first.clientId))) {
      return turn;
    }
    const text = userItemText(first);
    if (isClaudeCompactionOutput(text)) return { ...turn, items: rest };
    if (!isClaudeCompactionSummary(text)) return turn;
    const firstNew = rest.findIndex(
      (item) => !item.text || !isLoggedClaudeReply(logged, item.text, turn.id),
    );
    const items = firstNew < 0 ? [] : rest.slice(firstNew);
    // Nothing tells when these were said: the time of the first read stays, or they would move to
    // the end of the conversation at every read.
    const loggedItem = logged.find((entry) => entry.id === items[0]?.id);
    return {
      ...turn,
      items,
      ...(loggedItem ? { startedAt: Date.parse(loggedItem.createdAt) / 1_000 } : {}),
    };
  });
  return { ...thread, turns };
}

function userItemText(item: ThreadItem): string {
  return (item.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

export function mergeConversationSnapshots(
  stored: ConversationSnapshot,
  live: ConversationSnapshot,
): ConversationSnapshot {
  const messages = new Map(stored.messages.map((message) => [message.id, message]));
  for (const message of live.messages) messages.set(message.id, message);
  const merged: ConversationSnapshot = {
    botId: live.botId,
    threadId: live.threadId ?? stored.threadId,
    activeTurnId: live.activeTurnId,
    revision: live.revision,
    messages: [...messages.values()],
  };
  sortConversationMessages(merged.messages);
  return merged;
}

/**
 * Keeps the text a runtime streamed before it died. A provider that persists only complete
 * messages (Copilot) has no record of that partial answer, so a stopped or failed reply the live
 * snapshot still holds is carried into the snapshot read back from the thread.
 */
export function keepStoppedReplies(
  stored: ConversationSnapshot,
  live: ConversationSnapshot | undefined,
): ConversationSnapshot {
  if (!live) return stored;
  const storedById = new Map(stored.messages.map((message) => [message.id, message]));
  let changed = false;
  for (const message of live.messages) {
    if (
      message.author !== "assistant" ||
      (message.status !== "interrupted" && message.status !== "failed") ||
      !message.text
    ) {
      continue;
    }
    const existing = storedById.get(message.id);
    if (!existing) {
      stored.messages.push(structuredClone(message));
      changed = true;
    } else if (
      existing.status !== "completed" &&
      message.text.length > existing.text.length &&
      message.text.startsWith(existing.text)
    ) {
      existing.text = message.text;
    }
  }
  if (changed) sortConversationMessages(stored.messages);
  return stored;
}

/** The id prefix of the note where the agent switched provider; it shows at its time. */
export const CONVERSATION_BREAK_ID_PREFIX = "conversation-break-";

export function isConversationBreakNote(message: ConversationMessage): boolean {
  return message.id.startsWith(CONVERSATION_BREAK_ID_PREFIX);
}

/** A note of a provider switch or of a thread's agent change. */
function isSwitchNote(message: ConversationMessage): boolean {
  return isConversationBreakNote(message) || message.itemType === AGENT_CHANGED_ITEM_TYPE;
}

export function sortConversationMessages(messages: ConversationMessage[]): void {
  messages.sort((left, right) => {
    if (left.turnId && left.turnId === right.turnId) {
      const rankDifference = turnMessageRank(left) - turnMessageRank(right);
      if (rankDifference !== 0) return rankDifference;
    }
    const leftTime = Date.parse(left.createdAt);
    const rightTime = Date.parse(right.createdAt);
    if (!Number.isFinite(leftTime) || !Number.isFinite(rightTime)) return 0;
    if (leftTime !== rightTime) return leftTime - rightTime;
    // A switch note is later than everything said before it (see `conversationBreakTime`), so a
    // message within the same millisecond was said after the switch and follows the note.
    return Number(isSwitchNote(right)) - Number(isSwitchNote(left));
  });
}

/**
 * The time of a provider switch's or an agent change's note, strictly later than every message said before the switch.
 * A switch within the millisecond of the latest message waits that millisecond out, so the time
 * stays true and whatever is said after the switch carries the note's time or a later one; a
 * message stamped further ahead (another clock) is passed by a millisecond instead.
 */
export async function conversationBreakTime(
  earlierTimes: Iterable<string>,
  now: () => number = Date.now,
): Promise<string> {
  let latest = Number.NEGATIVE_INFINITY;
  for (const time of earlierTimes) {
    const parsed = Date.parse(time);
    if (Number.isFinite(parsed) && parsed > latest) latest = parsed;
  }
  for (let waits = 0; now() <= latest && waits < BREAK_TIME_MAX_WAITS; waits += 1) {
    await delay(1);
  }
  return new Date(Math.max(now(), latest + 1)).toISOString();
}

const BREAK_TIME_MAX_WAITS = 5;

function turnMessageRank(message: ConversationMessage): number {
  if (message.exchange?.direction === "incoming" || message.author === "user") return 0;
  if (message.author === "assistant" && message.itemType === "commentary") return 1;
  if (message.exchange?.direction === "outgoing") return 2;
  if (message.author === "assistant") return 3;
  return 2;
}

export function newAssistantMessage(id: string, turnId: string): ConversationMessage {
  return {
    id,
    turnId,
    author: "assistant",
    text: "",
    createdAt: new Date().toISOString(),
    status: "streaming",
    itemType: "agentMessage",
  };
}

export function normalizeCompletionStatus(status: string): ConversationMessage["status"] {
  if (status === "failed") return "failed";
  if (status === "interrupted") return "interrupted";
  return "completed";
}

/**
 * Applies an agentMessage item (started or completed) to a snapshot. Returns the message, or null
 * when the item is not an agent message.
 */
export function applyAgentItem(
  snapshot: ConversationSnapshot,
  item: ThreadItem,
  turnId: string,
  completed: boolean,
): ConversationMessage | null {
  if (item.type !== "agentMessage" || typeof item.id !== "string") return null;
  let message = snapshot.messages.find((candidate) => candidate.id === item.id);
  if (!message) {
    message = newAssistantMessage(item.id, turnId);
    snapshot.messages.push(message);
  }
  if (typeof item.text === "string") message.text = item.text;
  if (typeof item.phase === "string") message.itemType = item.phase;
  message.status = completed ? "completed" : "streaming";
  snapshot.revision += 1;
  return message;
}

/** Appends streamed text to an agent message, creating it on the first delta. */
export function applyAgentDelta(
  snapshot: ConversationSnapshot,
  itemId: string,
  turnId: string,
  delta: string,
): ConversationMessage {
  let message = snapshot.messages.find((candidate) => candidate.id === itemId);
  if (!message) {
    message = newAssistantMessage(itemId, turnId);
    snapshot.messages.push(message);
  }
  message.text += delta;
  message.status = "streaming";
  snapshot.revision += 1;
  return message;
}

/** Item types that are tool steps, across Codex and the Claude adapter ("toolCall"). */
const TOOL_ITEM_TYPES = new Set([
  "commandExecution",
  "mcpToolCall",
  "webSearch",
  "fileChange",
  "dynamicToolCall",
  "toolCall",
]);

const MAX_TOOL_ARGUMENT = 160;

/**
 * Applies a tool item as one message with itemType "tool" and text "<namespace.tool> <short
 * argument>"; the same item id updates the same message. Returns null for other items.
 */
export function applyToolItem(
  snapshot: ConversationSnapshot,
  item: ThreadItem,
  turnId: string,
  completed: boolean,
): ConversationMessage | null {
  if (typeof item.id !== "string") return null;
  const text = toolItemText(item);
  if (text === null) return null;
  return upsertToolMessage(snapshot, item.id, turnId, text, completed);
}

/** Records a tool step by id (dedup: the same id updates the same message). */
export function upsertToolMessage(
  snapshot: ConversationSnapshot,
  id: string,
  turnId: string,
  text: string,
  completed: boolean,
): ConversationMessage {
  let message = snapshot.messages.find((candidate) => candidate.id === id);
  if (!message) {
    message = {
      id,
      turnId,
      author: "assistant",
      text,
      createdAt: new Date().toISOString(),
      status: completed ? "completed" : "streaming",
      itemType: "tool",
    };
    snapshot.messages.push(message);
  } else {
    message.text = text;
    if (message.status === "streaming") message.status = completed ? "completed" : "streaming";
  }
  snapshot.revision += 1;
  return message;
}

/** "<namespace.tool> <short argument>" for a tool item, or null when the item is not a tool. */
export function toolItemText(item: ThreadItem): string | null {
  if (!TOOL_ITEM_TYPES.has(item.type)) return null;
  switch (item.type) {
    case "commandExecution":
      return toolLabel("shell", item.command);
    case "mcpToolCall":
      return toolLabel(
        `${stringField(item.server) || "mcp"}.${stringField(item.tool) || "tool"}`,
        item.arguments,
      );
    case "webSearch":
      return toolLabel("web_search", item.query);
    case "fileChange": {
      const paths = Array.isArray(item.changes)
        ? item.changes
            .map((change) =>
              typeof change === "object" && change !== null
                ? stringField((change as Record<string, unknown>).path)
                : "",
            )
            .filter(Boolean)
        : [];
      return toolLabel("file_change", paths.join(", "));
    }
    case "dynamicToolCall": {
      const name = stringField(item.tool) || "tool";
      const namespace = stringField(item.namespace);
      return toolLabel(namespace ? `${namespace}.${name}` : name, item.arguments);
    }
    default:
      return toolLabel(claudeToolName(stringField(item.name) || "tool"), item.input);
  }
}

/** Formats a tool step label from its name and arguments. */
export function toolLabel(name: string, argument: unknown): string {
  const short = shortArgument(argument);
  return short ? `${name} ${short}` : name;
}

/** "mcp__openbot_browser__open" → "openbot_browser.open"; built-ins keep their name. */
function claudeToolName(name: string): string {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  return match ? `${match[1]}.${match[2]}` : name;
}

const ARGUMENT_KEYS = [
  "url",
  "command",
  "query",
  "path",
  "file_path",
  "pattern",
  "tabId",
  "tool",
  "question",
  "text",
];

function shortArgument(value: unknown): string {
  let text = "";
  if (typeof value === "string") text = value;
  else if (Array.isArray(value)) text = value.filter((part) => typeof part === "string").join(" ");
  else if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const key = ARGUMENT_KEYS.find((candidate) => typeof record[candidate] === "string");
    if (key) text = String(record[key]);
    else if (Object.keys(record).length) text = JSON.stringify(record);
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > MAX_TOOL_ARGUMENT ? `${text.slice(0, MAX_TOOL_ARGUMENT - 1)}…` : text;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}
