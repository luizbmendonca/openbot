import type { AgentService } from "../backend/agent-service";
import type { GroupAgentPorts } from "../backend/group-service";
import type { MailboxStore } from "../backend/mailbox-store";

/**
 * The production ports of the group service: reading an agent's conversation and its local
 * delivery state. Nothing here starts a turn: inviting, excerpts and the preview only read.
 */
export function createGroupAgentPorts(
  agents: Pick<AgentService, "listAgents" | "readConversation">,
  mailbox: Pick<MailboxStore, "findDeliveryByTurn">,
): GroupAgentPorts {
  return {
    listAgents: () => agents.listAgents(),
    readConversation: (botId) => agents.readConversation(botId),
    // A turn whose delivery has not completed is not settled (AgentService.assistantReply's rule).
    isTurnSettled: (_botId, turnId) => {
      const delivery = mailbox.findDeliveryByTurn(turnId);
      return !delivery || delivery.delivery.status === "completed";
    },
  };
}
