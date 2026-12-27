import type { AgentService } from "../backend/agent-service";
import {
  agentOrigin,
  type ConversationReader,
  conversationOrigin,
  type GroupPorts,
  researchOrigin,
  stepOrigin,
} from "../backend/group-origins";
import type { MailboxStore } from "../backend/mailbox-store";
import type { ResearchService } from "../backend/research-service";
import type { WorkflowService } from "../backend/workflow-service";
import { isAgentModel } from "../shared/ipc";

/**
 * The production ports of the group service: the agents and threads, and one resolver per kind of
 * origin. Nothing here starts a turn: inviting, excerpts and the preview only read.
 */
export function createGroupPorts(
  agents: Pick<
    AgentService,
    | "loaded"
    | "listBots"
    | "listModels"
    | "readConversation"
    | "lastSettledTurn"
    | "isConversationWorking"
  >,
  mailbox: Pick<MailboxStore, "findDeliveryByTurn">,
  research: Pick<ResearchService, "view" | "revokedUrls">,
  workflows: Pick<WorkflowService, "session">,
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
  const shared: Omit<GroupPorts, "origins"> = {
    ready: () => agents.loaded,
    listBots: () => agents.listBots(),
    revokedUrls: (botId) => research.revokedUrls(botId),
    usableModel: (model) => {
      if (!isAgentModel(model)) return null;
      // Until a provider answers, its models are not listed: a valid id is enough.
      const models = agents.listModels();
      return models.length === 0 || models.some((option) => option.id === model) ? model : null;
    },
  };
  return {
    ...shared,
    origins: {
      agent: agentOrigin(reader),
      conversation: conversationOrigin(reader),
      research: researchOrigin({ ...shared, run: (runId) => research.view(runId) }),
      step: stepOrigin({ ...shared, step: (sessionId) => workflows.session(sessionId) }),
    },
  };
}
