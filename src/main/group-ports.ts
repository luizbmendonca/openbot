import type { AgentService } from "../backend/agent-service";
import {
  agentOrigin,
  type ConversationReader,
  conversationOrigin,
  type GroupPorts,
} from "../backend/group-origins";
import type { MailboxStore } from "../backend/mailbox-store";

/**
 * The production ports of the group service: the agents and threads, and one resolver per kind of
 * origin. Nothing here starts a turn: inviting, excerpts and the preview only read.
 */
export function createGroupPorts(
  agents: Pick<
    AgentService,
    "loaded" | "listBots" | "readConversation" | "lastSettledTurn" | "isConversationWorking"
  >,
  mailbox: Pick<MailboxStore, "findDeliveryByTurn">,
): GroupPorts {
  const reader: ConversationReader = {
    listBots: () => agents.listBots(),
    readConversation: (botId) => agents.readConversation(botId),
    // A turn whose delivery has not completed is not settled (AgentService.assistantReply's rule).
    isTurnSettled: (turnId) => {
      const delivery = mailbox.findDeliveryByTurn(turnId);
      return !delivery || delivery.delivery.status === "completed";
    },
    lastSettledTurn: (botId) => agents.lastSettledTurn(botId),
    isWorking: (botId) => agents.isConversationWorking(botId),
  };
  return {
    ready: () => agents.loaded,
    listBots: () => agents.listBots(),
    origins: { agent: agentOrigin(reader), conversation: conversationOrigin(reader) },
  };
}
