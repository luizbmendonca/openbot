import type { ConversationReplyPort } from "../backend/publication-service";
import type { ConversationSnapshot } from "../shared/ipc";

/** The part of the agent service the email sends read replies from. */
export interface ConversationSource {
  listBots(): Array<{ id: string; name: string }>;
  readConversation(botId: string): Promise<ConversationSnapshot>;
  /** The agent service's own check: a final reply of a turn that is no longer running. */
  assistantReply(
    botId: string,
    messageId: string,
  ): Promise<{ text: string; turnId: string } | null>;
}

/**
 * Finds a completed reply of an agent in its conversation: an assistant message that is not
 * commentary, not an agent exchange and not empty, of a turn that has finished (as the agent
 * service decides). Anything else cannot be sent by email.
 */
export function conversationReplies(source: ConversationSource): ConversationReplyPort {
  return {
    async assistantReply(botId, messageId) {
      // readConversation creates a missing agent; an unknown id must not.
      if (!source.listBots().some((bot) => bot.id === botId)) return null;
      const snapshot = await source.readConversation(botId);
      const message = snapshot.messages.find((item) => item.id === messageId);
      if (
        message?.author !== "assistant" ||
        message.status !== "completed" ||
        message.itemType === "commentary" ||
        message.exchange ||
        !message.text.trim()
      ) {
        return null;
      }
      // A reply whose turn is still running may yet change or be superseded.
      const reply = await source.assistantReply(botId, messageId);
      return reply ? { text: reply.text, turnId: reply.turnId } : null;
    },
    botName: (botId) => source.listBots().find((bot) => bot.id === botId)?.name ?? null,
  };
}
