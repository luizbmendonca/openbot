import {
  conversationLabel,
  EXCERPT_MAX_EXCHANGES,
  type Excerpt,
  type ExcerptEntry,
  type ExcerptSelection,
  type OriginKind,
  type OriginState,
  type ParticipantIdentity,
  participantLabel,
} from "../shared/groups";
import type {
  AgentModelId,
  BotSummary,
  ConversationMessage,
  ConversationSnapshot,
} from "../shared/ipc";
import { providerOfModel } from "../shared/providers";

/**
 * What a group participant can come from. Reading only: nothing here starts a turn, calls a model
 * or writes to the origin. describe and fingerprint answer from local state; only read (an invite
 * or a change of the selection) may open the conversation.
 */

export type BuiltExcerpt = Omit<
  Excerpt,
  "id" | "participationId" | "version" | "prev" | "createdAt"
>;

export interface OriginFacts {
  /** The label is a suggestion: the group makes it distinct among its participants. */
  identity: ParticipantIdentity;
  state: OriginState;
  /** The record that provides the voice. */
  voiceBotId: string;
  /** The model it speaks with; null uses the voice record's current one. */
  defaultModel: AgentModelId | null;
}

export interface OriginResolver {
  /** null: gone, or never this kind of origin. */
  describe(id: string): OriginFacts | null;
  /** What the origin last finished; a different value means something new. */
  fingerprint(id: string): string | null;
  /** null: this origin brings its identity only. */
  read: ((id: string, options: OriginReadOptions) => Promise<BuiltExcerpt>) | null;
}

export interface OriginReadOptions {
  selection: ExcerptSelection;
  /** Read only up to this turn; it throws when the origin's history no longer has it. */
  cutoffTurnId?: string;
}

/** What the group service reads outside its own store. */
export interface GroupPorts {
  /** False until the agents loaded: before it, a missing record says nothing about deletion. */
  ready(): boolean;
  /** Every record that can provide a voice: agents and standalone threads. */
  listBots(): BotSummary[];
  /** A kind with no resolver can't join a group. */
  origins: Partial<Record<OriginKind, OriginResolver>>;
}

/** What the conversation origin reads; the app's come from AgentService and the mailbox. */
export interface ConversationReader {
  listBots(): BotSummary[];
  /** The conversation, as its own screen shows it. */
  readConversation(botId: string): Promise<ConversationSnapshot>;
  /**
   * False while the turn's delivery has not completed (the rule AgentService.assistantReply
   * applies before a routine or workflow forwards a reply). Reads local state only.
   */
  isTurnSettled(turnId: string): boolean;
  /** The turn of the last finished delivery that has its reply in the local log. */
  lastSettledTurn(botId: string): string | null;
  isWorking(botId: string): boolean;
}

export const CUTOFF_GONE_ERROR =
  "What was shared is no longer in that conversation's history, so the excerpt stays as it is.";

/** An agent joins with its identity only: never its conversation, and never a standalone thread. */
export function agentOrigin(ports: Pick<GroupPorts, "listBots">): OriginResolver {
  return {
    describe(id) {
      const agent = ports.listBots().find((bot) => bot.id === id && bot.kind !== "thread");
      if (!agent) return null;
      return {
        identity: {
          ...profileOf(agent),
          name: agent.name,
          label: participantLabel(agent.name) || "Agent",
          byline: null,
          mark: "agent",
        },
        state: "idle",
        voiceBotId: agent.id,
        defaultModel: null,
      };
    },
    fingerprint: () => null,
    read: null,
  };
}

/** An agent's conversation, or a standalone thread: the same kind, by the same id. */
export function conversationOrigin(reader: ConversationReader): OriginResolver {
  return {
    describe(id) {
      const bots = reader.listBots();
      const bot = bots.find((candidate) => candidate.id === id);
      if (!bot) return null;
      let state: OriginState = reader.lastSettledTurn(id) ? "completed" : "idle";
      if (reader.isWorking(id)) state = "working";
      return {
        identity: bot.kind === "thread" ? threadIdentity(bot, bots) : conversationIdentity(bot),
        state,
        voiceBotId: bot.id,
        defaultModel: null,
      };
    },
    fingerprint: (id) => reader.lastSettledTurn(id),
    async read(id, { selection, cutoffTurnId }) {
      // One read: settledness comes from that snapshot and local delivery state, never a reread.
      const snapshot = await reader.readConversation(id);
      let settled = conversationExchanges(snapshot).filter((exchange) =>
        reader.isTurnSettled(exchange.turnId),
      );
      if (cutoffTurnId !== undefined) {
        const cutoff = settled.findIndex((exchange) => exchange.turnId === cutoffTurnId);
        if (cutoff < 0) throw new Error(CUTOFF_GONE_ERROR);
        settled = settled.slice(0, cutoff + 1);
      }
      settled = settled.slice(-EXCERPT_MAX_EXCHANGES);
      const entries: ExcerptEntry[] = [];
      for (const exchange of settled.slice(-selection.exchanges)) {
        if (selection.includeQuestion && exchange.question) {
          entries.push(entryOf(exchange.question, exchange.turnId, "question"));
        }
        entries.push(entryOf(exchange.reply, exchange.turnId, "reply"));
      }
      const newest = settled.at(-1)?.turnId ?? null;
      // The local answer may be a turn that finished after this read: it was not seen here.
      const local = reader.lastSettledTurn(id);
      const seen =
        local !== null &&
        local !== snapshot.activeTurnId &&
        snapshot.messages.some((message) => message.turnId === local);
      const name = reader.listBots().find((bot) => bot.id === id)?.name ?? "Reply";
      return {
        source: {
          origin: { kind: "conversation", id },
          threadId: snapshot.threadId,
          cutoffTurnId: newest,
        },
        fingerprint: seen ? local : newest,
        originState: reader.isWorking(id) ? "working" : newest ? "completed" : "idle",
        selection,
        availableExchanges: settled.length,
        entries,
        text: excerptText(entries, name),
      };
    },
  };
}

function profileOf(
  bot: BotSummary,
): Omit<ParticipantIdentity, "name" | "label" | "byline" | "mark"> {
  return {
    role: bot.role,
    description: bot.description,
    avatarShape: bot.avatarShape,
    avatarColor: bot.avatarColor,
    model: bot.model,
    provider: providerOfModel(bot.model),
  };
}

function conversationIdentity(agent: BotSummary): ParticipantIdentity {
  return {
    ...profileOf(agent),
    name: agent.name,
    label: conversationLabel(agent.name),
    byline: null,
    mark: "agent",
  };
}

/** A thread joins by its title. The agent it follows shows as its byline, avatar and profile. */
function threadIdentity(thread: BotSummary, bots: BotSummary[]): ParticipantIdentity {
  const agent = thread.agentId
    ? bots.find((bot) => bot.id === thread.agentId && bot.kind !== "thread")
    : undefined;
  return {
    ...profileOf(agent ?? thread),
    role: "",
    // Its own model: the agent gives a thread its profile only.
    model: thread.model,
    provider: providerOfModel(thread.model),
    name: thread.name,
    label: participantLabel(thread.name) || "Thread",
    byline: agent ? participantLabel(agent.name) || null : null,
    mark: "thread",
  };
}

/** A finished question-and-reply pair of a conversation. */
export interface ConversationExchange {
  turnId: string;
  question: ConversationMessage | null;
  reply: ConversationMessage;
}

/** A reply that can be shared: a finished final answer, never commentary, a tool step or a note. */
function isFinalReply(message: ConversationMessage): boolean {
  return (
    message.author === "assistant" &&
    message.status === "completed" &&
    (message.itemType === undefined ||
      message.itemType === "agentMessage" ||
      message.itemType === "final_answer") &&
    Boolean(message.turnId) &&
    Boolean(message.text.trim())
  );
}

/**
 * The finished exchanges of a conversation, oldest first: per turn, the question that opened it
 * and the last final reply. The turn still running is left out, and so are partial text,
 * commentary, tool steps and notices.
 */
export function conversationExchanges(snapshot: ConversationSnapshot): ConversationExchange[] {
  const order: string[] = [];
  const questions = new Map<string, ConversationMessage>();
  const replies = new Map<string, ConversationMessage>();
  const unfinished = new Set<string>();
  for (const message of snapshot.messages) {
    const turnId = message.turnId;
    if (!turnId) continue;
    if (!order.includes(turnId)) order.push(turnId);
    if (message.status === "streaming") unfinished.add(turnId);
    if (
      (message.author === "user" || message.author === "agent") &&
      message.text.trim() &&
      !questions.has(turnId)
    ) {
      questions.set(turnId, message);
    }
    if (isFinalReply(message)) replies.set(turnId, message);
  }
  const exchanges: ConversationExchange[] = [];
  for (const turnId of order) {
    if (turnId === snapshot.activeTurnId || unfinished.has(turnId)) continue;
    const reply = replies.get(turnId);
    if (!reply) continue;
    exchanges.push({ turnId, question: questions.get(turnId) ?? null, reply });
  }
  return exchanges;
}

function entryOf(
  message: ConversationMessage,
  turnId: string,
  author: ExcerptEntry["author"],
): ExcerptEntry {
  return {
    id: message.id,
    turnId,
    author,
    text: message.text.trim(),
    createdAt: message.createdAt,
  };
}

function excerptText(entries: ExcerptEntry[], name: string): string {
  return entries
    .map((entry) => `${entry.author === "question" ? "Question" : name}: ${entry.text}`)
    .join("\n\n");
}
