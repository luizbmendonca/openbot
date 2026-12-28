import {
  AGENT_CHANGED_ITEM_TYPE,
  type AgentExchangeSummary,
  type AgentModelId,
  type AgentReasoningEffort,
  type AgentSetupDraft,
  type AttachmentSummary,
  BOT_AVATAR_COLORS,
  BOT_AVATAR_SHAPES,
  type BotAvatarColor,
  type BotAvatarShape,
  type ConversationMessage,
  INSTRUCTIONS_UPDATED_ITEM_TYPE,
  MEMORY_LOOKUP_ITEM_TYPE,
  type MessageReaction,
} from "../../shared/ipc";

export type BotAccent = "teal" | "orange" | "purple" | "blue" | "violet" | "coral" | "neutral";

export const AVATAR_SHAPES: BotAvatarShape[] = [...BOT_AVATAR_SHAPES];

export const AVATAR_COLORS: BotAvatarColor[] = [...BOT_AVATAR_COLORS];

/**
 * `notice` is a discreet centered line, such as "Instructions updated", "Now following Lia" or
 * "Consulted memory".
 */
export type MessageKind = "text" | "thinking" | "exchange" | "notice";

/** Item types of Bastion's own lines about a conversation: each shows as a `notice`. */
const NOTICE_ITEM_TYPES = new Set<string>([
  AGENT_CHANGED_ITEM_TYPE,
  INSTRUCTIONS_UPDATED_ITEM_TYPE,
  MEMORY_LOOKUP_ITEM_TYPE,
]);

export interface BotMessage {
  id: string;
  turnId?: string;
  author: "you" | "bot";
  body: string;
  time: string;
  streaming?: boolean;
  animate?: boolean;
  itemType?: string;
  kind?: MessageKind;
  status?: string;
  /** Why the message failed, shown after its "Failed" status. */
  failureReason?: string;
  senderBotId?: string;
  replyToMessageId?: string | null;
  attachments?: AttachmentSummary[];
  exchange?: AgentExchangeSummary;
  reaction?: MessageReaction | null;
  items?: string[];
  /** Per entry of `items`: a thinking note or a tool step (research child chats show tools). */
  itemKinds?: Array<"thinking" | "tool">;
  /** Set on a delegated research result (itemType "research-result"). */
  researchRunId?: string;
}

export interface BotProfile {
  id: string;
  name: string;
  role: string;
  /** The agent's initial prompt, shown and edited in the Context tab. */
  description: string;
  instructionsUpdatedAt: string | null;
  /** Guided creation in progress; `null` once the prompt is saved, or for older agents. */
  setup: AgentSetupDraft | null;
  notifications: boolean;
  model: AgentModelId;
  reasoningEffort: AgentReasoningEffort;
  threadId: string | null;
  accent: BotAccent;
  avatarShape: BotAvatarShape;
  avatarColor: BotAvatarColor;
  /** Runs delegated research for other agents ("Accepts research from other agents"). */
  acceptsResearch: boolean;
  /** Model offered, and used only after confirmation, when this agent's provider fails. */
  fallbackModel?: AgentModelId | null;
  time: string;
  preview: string;
  /** "thread": a standalone thread (Threads), never offered as an agent. Absent: an agent. */
  kind?: "thread";
  /** The agent a thread follows; `null` or absent for a standalone thread and for an agent. */
  agentId?: string | null;
  /** A thread still titled "New thread": its first message names it. */
  titlePending?: boolean;
  /** ISO time of the last activity, for ordering threads (most recent first). */
  updatedAt?: string | null;
}

export function accentForAvatarColor(color: BotAvatarColor): BotAccent {
  const accents: Record<BotAvatarColor, BotAccent> = {
    auto: "neutral",
    black: "neutral",
    brown: "coral",
    red: "coral",
    orange: "orange",
    yellow: "orange",
    green: "teal",
    cyan: "teal",
    blue: "blue",
    violet: "violet",
    magenta: "purple",
    gray: "neutral",
  };
  return accents[color];
}

export function accentForBot(id: string): BotAccent {
  const accents: BotAccent[] = ["teal", "orange", "purple", "blue", "violet", "coral"];
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return accents[hash % accents.length] ?? "neutral";
}

export function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "now";
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
}

export function toBotMessage(message: ConversationMessage): BotMessage {
  const exchangeSenderId = message.senderBotId ?? message.exchange?.senderBotId;
  return {
    id: message.id,
    turnId: message.turnId,
    author: message.author === "user" ? "you" : "bot",
    body: message.text,
    time: formatTime(message.createdAt),
    streaming: message.status === "streaming",
    itemType: message.itemType,
    kind: message.exchange
      ? "exchange"
      : message.itemType && NOTICE_ITEM_TYPES.has(message.itemType)
        ? "notice"
        : "text",
    senderBotId: exchangeSenderId,
    replyToMessageId: message.replyToMessageId,
    attachments: message.attachments,
    exchange: message.exchange,
    reaction: message.reaction,
    researchRunId: message.researchRunId,
    status: message.exchange
      ? undefined
      : message.delivery?.status === "queued"
        ? `Queued #${message.delivery.position}`
        : message.delivery?.status === "cancelled"
          ? "Cancelled"
          : message.status === "failed"
            ? "Failed"
            : message.status === "interrupted"
              ? "Stopped"
              : undefined,
    failureReason: message.exchange ? undefined : message.delivery?.error,
  };
}

/** Assistant steps folded into one "Thinking" disclosure: commentary notes and tool calls. */
function isStepMessage(message: ConversationMessage): boolean {
  return (
    message.author === "assistant" &&
    (message.itemType === "commentary" || message.itemType === "tool")
  );
}

/**
 * Conversation messages as rendered: the assistant's commentary and tool steps of a turn are
 * grouped into one Thinking entry (steps without a turn group with the steps right before them).
 */
export function toBotMessages(messages: ConversationMessage[]): BotMessage[] {
  const result: BotMessage[] = [];
  const thinkingByTurn = new Map<string, BotMessage>();
  for (const message of messages) {
    if (!isStepMessage(message)) {
      result.push(toBotMessage(message));
      continue;
    }

    const kind = message.itemType === "tool" ? ("tool" as const) : ("thinking" as const);
    const previous = result.at(-1);
    const existing = message.turnId
      ? thinkingByTurn.get(message.turnId)
      : previous?.kind === "thinking" && !previous.turnId
        ? previous
        : undefined;
    if (existing) {
      if (message.text.trim()) {
        existing.items = [...(existing.items ?? []), message.text];
        existing.itemKinds = [...(existing.itemKinds ?? []), kind];
      }
      existing.streaming = existing.streaming || message.status === "streaming";
      continue;
    }

    const key = message.turnId ?? message.id;
    const thinking: BotMessage = {
      id: `thinking:${key}`,
      turnId: message.turnId,
      author: "bot",
      body: "",
      time: formatTime(message.createdAt),
      streaming: message.status === "streaming",
      itemType: "commentary",
      kind: "thinking",
      items: message.text.trim() ? [message.text] : [],
      itemKinds: message.text.trim() ? [kind] : [],
    };
    if (message.turnId) thinkingByTurn.set(message.turnId, thinking);
    result.push(thinking);
  }
  return result;
}
