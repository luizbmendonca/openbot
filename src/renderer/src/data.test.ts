import { describe, expect, it } from "vitest";
import {
  type ConversationMessage,
  INSTRUCTIONS_UPDATED_ITEM_TYPE,
  MEMORY_LOOKUP_ITEM_TYPE,
} from "../../shared/ipc";
import { toBotMessage, toBotMessages } from "./data";

function message(id: string, fields: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id,
    turnId: "turn-1",
    author: "assistant",
    text: id,
    createdAt: "2026-12-19T17:23:00.000Z",
    status: "completed",
    itemType: "agentMessage",
    ...fields,
  };
}

/** The line Bastion adds to a turn in which the agent looked into its memory. */
function lookupMark(text = "Consulted memory"): ConversationMessage {
  return message("memory-lookup-turn-1", {
    author: "system",
    source: "system",
    itemType: MEMORY_LOOKUP_ITEM_TYPE,
    text,
  });
}

describe("toBotMessage", () => {
  it("shows the line that says memory was consulted as a notice", () => {
    expect(toBotMessage(lookupMark())).toMatchObject({
      id: "memory-lookup-turn-1",
      turnId: "turn-1",
      kind: "notice",
      body: "Consulted memory",
      itemType: "memoryLookup",
      streaming: false,
      status: undefined,
    });
    expect(toBotMessage(lookupMark("Consulted memory (3 lookups)"))).toMatchObject({
      kind: "notice",
      body: "Consulted memory (3 lookups)",
    });
  });

  it("still shows a prompt edit as a notice, and everything else as before", () => {
    expect(
      toBotMessage(
        message("instructions-1", {
          turnId: undefined,
          author: "system",
          source: "system",
          itemType: INSTRUCTIONS_UPDATED_ITEM_TYPE,
          text: "Instructions updated",
        }),
      ),
    ).toMatchObject({ kind: "notice", body: "Instructions updated" });
    expect(toBotMessage(message("answer"))).toMatchObject({ kind: "text", author: "bot" });
    expect(
      toBotMessage(message("question", { author: "user", itemType: undefined })),
    ).toMatchObject({ kind: "text", author: "you" });
    // No item type, or one that only looks like a notice's, is an ordinary message.
    expect(toBotMessage(message("plain", { itemType: undefined })).kind).toBe("text");
    expect(toBotMessage(message("warning", { itemType: "notice" })).kind).toBe("text");
    expect(toBotMessage(message("other", { itemType: "memoryLookups" })).kind).toBe("text");
    // What agents send each other keeps its own shape.
    expect(
      toBotMessage(
        message("sent", {
          author: "system",
          source: "system",
          itemType: "agent-exchange",
          exchange: {
            direction: "outgoing",
            messageId: "message-1",
            senderBotId: "ana",
            recipientBotIds: ["scout"],
            replyToMessageId: null,
            deliveries: [],
          },
        }),
      ).kind,
    ).toBe("exchange");
  });
});

describe("toBotMessages", () => {
  it("keeps the memory line as its own entry, outside the turn's Thinking group", () => {
    const shown = toBotMessages([
      message("question", { author: "user", itemType: undefined }),
      message("note", { itemType: "commentary" }),
      lookupMark("Consulted memory (2 lookups)"),
      message("bastion_memory.search licitação", { itemType: "tool" }),
      message("answer"),
    ]);
    expect(shown.map((item) => [item.id, item.kind])).toEqual([
      ["question", "text"],
      ["thinking:turn-1", "thinking"],
      ["memory-lookup-turn-1", "notice"],
      ["answer", "text"],
    ]);
    // The steps of the turn stay together in the group, on either side of the line.
    expect(shown[1]).toMatchObject({
      items: ["note", "bastion_memory.search licitação"],
      itemKinds: ["thinking", "tool"],
    });
    expect(shown[2].items).toBeUndefined();
  });

  it("shows the line before the Thinking group of a turn that only used tools", () => {
    const shown = toBotMessages([
      message("question", { author: "user", itemType: undefined }),
      lookupMark(),
      message("bastion_memory.search licitação", { itemType: "tool" }),
      message("answer"),
    ]);
    expect(shown.map((item) => [item.id, item.kind])).toEqual([
      ["question", "text"],
      ["memory-lookup-turn-1", "notice"],
      ["thinking:turn-1", "thinking"],
      ["answer", "text"],
    ]);
  });
});
