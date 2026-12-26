import { APP_NAME } from "../shared/branding";
import type {
  AgentProviderId,
  ConversationMessage,
  ConversationSnapshot,
  QueueDeliveryStatus,
} from "../shared/ipc";
import {
  AGENT_CHANGED_ITEM_TYPE,
  INSTRUCTIONS_UPDATED_ITEM_TYPE,
  MEMORY_LOOKUP_ITEM_TYPE,
} from "../shared/ipc";
import { AGENT_PROVIDERS } from "../shared/providers";
import {
  byCreatedAt,
  type ConversationLogEntry,
  type ConversationLogInput,
} from "./conversation-log-store";
import { RESEARCH_RESULT_ITEM_TYPE } from "./research-conversations";

/** The most characters of conversation a transcript carries to a provider; the newest win. */
export const TRANSCRIPT_MAX_CHARS = 60_000;

/** Assistant items that are not something the agent said: tool steps and Bastion's own lines. */
const NOT_SAID_ITEM_TYPES = new Set([
  "tool",
  "notice",
  RESEARCH_RESULT_ITEM_TYPE,
  INSTRUCTIONS_UPDATED_ITEM_TYPE,
  MEMORY_LOOKUP_ITEM_TYPE,
  AGENT_CHANGED_ITEM_TYPE,
]);

/** Deliveries whose message the agent received: a failed or cancelled one never was. */
const RECEIVED_STATUSES = new Set<QueueDeliveryStatus>(["completed", "interrupted"]);

/**
 * The messages of a snapshot that belong in the conversation log: what the person, the agent and
 * other agents said, once complete. A turn still running is left for later. An agent reply read
 * back from the provider under other ids than the live one (Claude) is not logged twice: a turn
 * already logged takes no new reply ids. `speakerOf` names who answered a turn, when that is not
 * simply the conversation's own name: a thread's agent may change while a turn runs.
 */
export function logInputsFromSnapshot(
  snapshot: ConversationSnapshot,
  provider: AgentProviderId,
  logged: readonly ConversationLogEntry[],
  nameOf: (botId: string) => string | undefined,
  speakerOf: (turnId: string) => string | undefined = () => undefined,
): ConversationLogInput[] {
  const loggedIds = new Set(logged.map((entry) => entry.id));
  const loggedReplyTurns = new Set(
    logged.flatMap((entry) => (entry.author === "assistant" && entry.turnId ? [entry.turnId] : [])),
  );
  const unfinishedTurns = new Set(
    snapshot.messages.flatMap((message) =>
      message.turnId && message.status === "streaming" ? [message.turnId] : [],
    ),
  );
  if (snapshot.activeTurnId) unfinishedTurns.add(snapshot.activeTurnId);
  const inputs: ConversationLogInput[] = [];
  for (const message of snapshot.messages) {
    const input = logInputFromMessage(message, provider, nameOf);
    if (!input) continue;
    if (input.author === "assistant" && message.itemType !== "agent-exchange" && input.turnId) {
      if (unfinishedTurns.has(input.turnId)) continue;
      if (!loggedIds.has(input.id) && loggedReplyTurns.has(input.turnId)) continue;
    }
    const speaker =
      input.author === "assistant" && input.turnId ? speakerOf(input.turnId) : undefined;
    inputs.push(speaker ? { ...input, authorName: speaker } : input);
  }
  return inputs;
}

function logInputFromMessage(
  message: ConversationMessage,
  provider: AgentProviderId,
  nameOf: (botId: string) => string | undefined,
): ConversationLogInput | null {
  if (message.status !== "completed" || !message.text.trim()) return null;
  if (message.delivery && !RECEIVED_STATUSES.has(message.delivery.status)) return null;
  const base = {
    id: message.id,
    text: message.text,
    createdAt: message.createdAt,
    provider,
    ...(message.turnId ? { turnId: message.turnId } : {}),
    ...(message.attachments?.length
      ? { attachmentNames: message.attachments.map((attachment) => attachment.name) }
      : {}),
  };
  if (message.author === "user" && message.source !== "system") {
    return { ...base, author: "user" };
  }
  if (message.author === "agent") {
    const senderBotId = message.senderBotId ?? message.exchange?.senderBotId;
    const authorName = senderBotId ? nameOf(senderBotId) : undefined;
    return {
      ...base,
      author: "agent",
      ...(senderBotId ? { senderBotId } : {}),
      ...(authorName ? { authorName } : {}),
    };
  }
  if (message.author === "assistant") {
    if (message.itemType && NOT_SAID_ITEM_TYPES.has(message.itemType)) return null;
    return { ...base, author: "assistant" };
  }
  // What this agent sent other agents is something it said.
  if (message.exchange?.direction === "outgoing") return { ...base, author: "assistant" };
  return null;
}

/** A logged message shown in the conversation again, such as one another provider answered. */
export function messageFromLogEntry(entry: ConversationLogEntry): ConversationMessage {
  const author = entry.author;
  return {
    id: entry.id,
    ...(entry.turnId ? { turnId: entry.turnId } : {}),
    author,
    source: author,
    text: entry.text,
    createdAt: entry.createdAt,
    status: "completed",
    ...(author === "assistant" ? { itemType: "agentMessage" } : {}),
    ...(entry.senderBotId ? { senderBotId: entry.senderBotId } : {}),
  };
}

export interface Transcript {
  /** The hidden context that goes before the message, or null when there is nothing to carry. */
  text: string | null;
  /** Messages that did not fit under the cap. */
  omitted: number;
  /** The newest message alone was over the cap: only its end is in the transcript. */
  cut: boolean;
}

export interface TranscriptOptions {
  /** The provider about to receive the transcript. */
  provider: AgentProviderId;
  /** Until when it has seen what other providers logged; absent when it has seen none of it. */
  seenUntil?: string;
  /** Its session was replaced by a new one: what was said on it before goes too. */
  includeOwn?: boolean;
  /** Messages it must not carry: the one being sent and those still waiting. */
  excludedIds: Set<string>;
  /** The agent's name, for its own messages; by time when a thread changed agents. */
  agentName: string | ((at: string) => string);
  nameOf: (botId: string) => string | undefined;
  maxChars?: number;
}

/**
 * The literal transcript of what other providers saw of this conversation and `provider` has not:
 * who said what and when, oldest first. Under the cap the newest messages win, whole; when even
 * the newest alone is too long, its end is kept. Nothing is summarized or rewritten.
 */
export function buildTranscript(
  entries: readonly ConversationLogEntry[],
  options: TranscriptOptions,
): Transcript {
  const seen = options.seenUntil ? Date.parse(options.seenUntil) : Number.NEGATIVE_INFINITY;
  const candidates = entries.filter(
    (entry) => !options.excludedIds.has(entry.id) && Date.parse(entry.loggedAt) > seen,
  );
  const unseen = candidates
    .filter((entry) => options.includeOwn || entry.provider !== options.provider)
    .sort(byCreatedAt);
  // Only another provider's messages make a transcript, or the provider's own when its session
  // was replaced: the new one has seen nothing.
  if (!unseen.length) {
    return { text: null, omitted: 0, cut: false };
  }
  const maxChars = options.maxChars ?? TRANSCRIPT_MAX_CHARS;
  const lines: string[] = [];
  let used = 0;
  let cut = false;
  for (let index = unseen.length - 1; index >= 0; index -= 1) {
    const entry = unseen[index] as ConversationLogEntry;
    const line = transcriptLine(entry, options);
    if (used + line.length + 1 > maxChars) {
      if (!lines.length) {
        lines.unshift(`…${line.slice(line.length - (maxChars - 1))}`);
        cut = true;
      }
      break;
    }
    lines.unshift(line);
    used += line.length + 1;
  }
  const omitted = unseen.length - lines.length;
  const header = [
    `[${APP_NAME}] ${options.includeOwn ? "Your earlier session of this conversation was lost, so it continues in a new one." : "This conversation was moved to you from another model."} Below is the literal transcript of the part you have not seen, oldest first: who said it and when. Tool results and attachment contents are not included, only attachment names.`,
    omitted > 0
      ? `The beginning was cut: ${omitted} earlier ${omitted === 1 ? "message is" : "messages are"} not included.`
      : null,
    cut
      ? "The newest message was too long: only its end is included, and its beginning is cut."
      : null,
    "If the person refers to something that is not in this transcript or in your own history, do not guess: say you do not have that source and ask them to point to the message with Reply.",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    text: `${header}\n<transcript>\n${lines.join("\n")}\n</transcript>\n\n`,
    omitted,
    cut,
  };
}

function transcriptLine(entry: ConversationLogEntry, options: TranscriptOptions): string {
  const { agentName } = options;
  const speaker =
    entry.author === "user"
      ? "Person"
      : entry.author === "assistant"
        ? `${entry.authorName ?? (typeof agentName === "string" ? agentName : agentName(entry.createdAt))} (${AGENT_PROVIDERS[entry.provider].label})`
        : `${entry.authorName ?? (entry.senderBotId ? options.nameOf(entry.senderBotId) : undefined) ?? entry.senderBotId ?? "Another agent"} (agent)`;
  const attachments = entry.attachmentNames?.length
    ? ` [attachments: ${entry.attachmentNames.join(", ")}]`
    : "";
  return `[${formatTime(entry.createdAt)}] ${speaker}: ${entry.text}${attachments}`;
}

/** "2026-12-14 15:30 UTC" */
function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
