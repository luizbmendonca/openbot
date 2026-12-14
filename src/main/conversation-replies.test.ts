// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { ConversationMessage } from "../shared/ipc";
import { conversationReplies } from "./conversation-replies";

function message(overrides: Partial<ConversationMessage>): ConversationMessage {
  return {
    id: "m",
    turnId: "t",
    author: "assistant",
    text: "Resultado",
    createdAt: "2026-12-14T08:00:00.000Z",
    status: "completed",
    itemType: "agentMessage",
    ...overrides,
  };
}

function port(messages: ConversationMessage[]) {
  const reads: string[] = [];
  const replies = conversationReplies({
    listBots: () => [{ id: "bot-1", name: "Ada" }],
    readConversation: async (botId) => {
      reads.push(botId);
      return { botId, threadId: null, activeTurnId: null, revision: 0, messages };
    },
  });
  return { replies, reads };
}

describe("conversationReplies", () => {
  it("returns only a completed, non-commentary assistant reply", async () => {
    const { replies } = port([
      message({ id: "ok" }),
      message({ id: "commentary", itemType: "commentary" }),
      message({ id: "streaming", status: "streaming" }),
      message({ id: "user", author: "user" }),
      message({ id: "empty", text: "  " }),
    ]);
    expect(await replies.assistantReply("bot-1", "ok")).toEqual({ text: "Resultado", turnId: "t" });
    for (const id of ["commentary", "streaming", "user", "empty", "missing"]) {
      expect(await replies.assistantReply("bot-1", id)).toBeNull();
    }
    expect(replies.botName("bot-1")).toBe("Ada");
  });

  it("never reads (and so never creates) an unknown agent", async () => {
    const { replies, reads } = port([message({ id: "ok" })]);
    expect(await replies.assistantReply("ghost", "ok")).toBeNull();
    expect(reads).toEqual([]);
  });
});
