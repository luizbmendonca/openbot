// @vitest-environment node
import { describe, expect, it } from "vitest";
import { type ConversationMessage, MEMORY_LOOKUP_ITEM_TYPE } from "../../shared/ipc";
import { sortConversationMessages } from "../conversation-snapshots";
import {
  MEMORY_LOOKUP_ID_PREFIX,
  MEMORY_LOOKUP_TEXT,
  memoryLookupMessage,
  memoryLookupMessageId,
  memoryLookupText,
  memoryLookupTime,
} from "./lookup-mark";

/** Saturday 19 December 2026, 14:23 in São Paulo. */
const NOW = Date.parse("2026-12-19T17:23:00.000Z");
const SECOND = 1_000;

function mark(turnId: string, lookups: number, firstAt: number): ConversationMessage {
  const message = memoryLookupMessage(turnId, lookups, firstAt);
  if (!message) throw new Error("The turn made a lookup: it has a line.");
  return message;
}

describe("memoryLookupMessage", () => {
  it("builds the line of a turn that looked into memory once", () => {
    expect(MEMORY_LOOKUP_ITEM_TYPE).toBe("memoryLookup");
    expect(memoryLookupMessage("turn-1", 1, NOW)).toEqual({
      id: "memory-lookup-turn-1",
      turnId: "turn-1",
      author: "system",
      source: "system",
      itemType: "memoryLookup",
      text: "Consulted memory",
      createdAt: "2026-12-19T17:23:00.000Z",
      status: "completed",
    });
  });

  it("counts the lookups when the turn made more than one", () => {
    expect(MEMORY_LOOKUP_TEXT).toBe("Consulted memory");
    expect(memoryLookupText(1)).toBe("Consulted memory");
    expect(memoryLookupText(2)).toBe("Consulted memory (2 lookups)");
    expect(memoryLookupText(3)).toBe("Consulted memory (3 lookups)");
    expect(mark("turn-1", 3, NOW).text).toBe("Consulted memory (3 lookups)");
    expect(mark("turn-1", 12, NOW).text).toBe("Consulted memory (12 lookups)");
    // A count is a whole number, whatever arithmetic produced it.
    expect(mark("turn-1", 2.9, NOW).text).toBe("Consulted memory (2 lookups)");
    expect(mark("turn-1", 1.9, NOW).text).toBe("Consulted memory");
  });

  it("has one id per turn, so the line is found again and never doubled", () => {
    expect(MEMORY_LOOKUP_ID_PREFIX).toBe("memory-lookup-");
    expect(memoryLookupMessageId("turn-1")).toBe("memory-lookup-turn-1");
    // The second lookup of a turn rewrites the same line: same id, same time, new count.
    const first = mark("turn-1", 1, NOW);
    const second = mark("turn-1", 2, NOW);
    expect(second.id).toBe(first.id);
    expect(second.createdAt).toBe(first.createdAt);
    expect(mark("turn-2", 1, NOW).id).not.toBe(first.id);
    expect(first.id.startsWith(MEMORY_LOOKUP_ID_PREFIX)).toBe(true);
  });

  it("makes no line for a turn without lookups, without an id or without a time", () => {
    expect(memoryLookupMessage("turn-1", 0, NOW)).toBeNull();
    expect(memoryLookupMessage("turn-1", -1, NOW)).toBeNull();
    expect(memoryLookupMessage("turn-1", 0.5, NOW)).toBeNull();
    expect(memoryLookupMessage("turn-1", Number.NaN, NOW)).toBeNull();
    expect(memoryLookupMessage("turn-1", Number.POSITIVE_INFINITY, NOW)).toBeNull();
    expect(memoryLookupMessage("turn-1", "2" as never, NOW)).toBeNull();
    expect(memoryLookupMessage("", 1, NOW)).toBeNull();
    expect(memoryLookupMessage(undefined as never, 1, NOW)).toBeNull();
    expect(memoryLookupMessage("turn-1", 1, Number.NaN)).toBeNull();
    expect(memoryLookupMessage("turn-1", 1, 8_640_000_000_000_001)).toBeNull();
    expect(memoryLookupMessage("turn-1", 1, "2026-12-19" as never)).toBeNull();
    expect(memoryLookupMessage("turn-1", 1, undefined as never)).toBeNull();
  });
});

// --- Where the line shows ------------------------------------------------------------------------

/** A message of a conversation, by the fields that decide its place. */
function message(
  id: string,
  at: number,
  fields: Partial<ConversationMessage> = {},
): ConversationMessage {
  return {
    id,
    turnId: "turn-1",
    author: "assistant",
    text: id,
    createdAt: new Date(at).toISOString(),
    status: "completed",
    itemType: "agentMessage",
    ...fields,
  };
}

const person = (id: string, at: number, fields: Partial<ConversationMessage> = {}) =>
  message(id, at, { author: "user", source: "user", itemType: undefined, ...fields });

const exchange = (direction: "incoming" | "outgoing") => ({
  direction,
  messageId: "message-1",
  senderBotId: direction === "incoming" ? "scout" : "ana",
  recipientBotIds: direction === "incoming" ? ["ana"] : ["scout"],
  replyToMessageId: null,
  deliveries: [],
});

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

/**
 * The order a conversation shows these messages in. They may reach the sort in any order (a
 * snapshot is merged from several sources): every one of them must give the same result.
 */
function shownOrder(messages: readonly ConversationMessage[]): string[] {
  let order: string[] | null = null;
  for (const arrangement of permutations(messages)) {
    sortConversationMessages(arrangement);
    const ids = arrangement.map((item) => item.id);
    if (order === null) order = ids;
    else expect(ids).toEqual(order);
  }
  return order ?? [];
}

describe("where the line shows in its turn", () => {
  it("stands between what the person wrote and what the agent answered", () => {
    expect(
      shownOrder([
        person("question", NOW),
        mark("turn-1", 1, NOW + 5 * SECOND),
        message("answer", NOW + 9 * SECOND),
      ]),
    ).toEqual(["question", "memory-lookup-turn-1", "answer"]);
  });

  it("stays there whatever the times say", () => {
    // The answer began to be written before the lookup: the line still comes first.
    expect(
      shownOrder([
        person("question", NOW),
        message("answer", NOW + 2 * SECOND),
        mark("turn-1", 2, NOW + 5 * SECOND),
      ]),
    ).toEqual(["question", "memory-lookup-turn-1", "answer"]);
    // The same instant for the three of them.
    expect(
      shownOrder([person("question", NOW), mark("turn-1", 1, NOW), message("answer", NOW)]),
    ).toEqual(["question", "memory-lookup-turn-1", "answer"]);
    // A message that waited in the queue is older than its turn; one stamped after the lookup
    // (two clocks that disagree) still shows first.
    expect(
      shownOrder([
        person("question", NOW + 60 * SECOND),
        mark("turn-1", 1, NOW),
        message("answer", NOW + 9 * SECOND),
      ]),
    ).toEqual(["question", "memory-lookup-turn-1", "answer"]);
  });

  it("comes after the agent's notes and before its tool steps and answers", () => {
    const turn = [
      person("question", NOW),
      message("note", NOW + 1 * SECOND, { itemType: "commentary" }),
      message("step", NOW + 2 * SECOND, { itemType: "tool" }),
      mark("turn-1", 1, NOW + 3 * SECOND),
      message("first answer", NOW + 4 * SECOND),
      message("later note", NOW + 5 * SECOND, { itemType: "commentary" }),
      message("last answer", NOW + 6 * SECOND),
    ];
    expect(shownOrder(turn)).toEqual([
      "question",
      "note",
      "later note",
      "memory-lookup-turn-1",
      "step",
      "first answer",
      "last answer",
    ]);
  });

  it("follows a message from another agent or a routine as it follows the person's", () => {
    expect(
      shownOrder([
        message("from scout", NOW, {
          author: "agent",
          source: "agent",
          senderBotId: "scout",
          itemType: undefined,
          exchange: exchange("incoming"),
        }),
        message("answer", NOW + 2 * SECOND),
        mark("turn-1", 1, NOW + 5 * SECOND),
      ]),
    ).toEqual(["from scout", "memory-lookup-turn-1", "answer"]);
    // A routine's message is the person's own, sent by Bastion at its hour.
    expect(
      shownOrder([
        person("routine", NOW),
        message("answer", NOW + 2 * SECOND),
        mark("turn-1", 1, NOW + 5 * SECOND),
      ]),
    ).toEqual(["routine", "memory-lookup-turn-1", "answer"]);
  });

  it("is placed by its time against a research result and against what the agent sent out", () => {
    // Neither is the person's nor the agent's answer, like the line itself: time decides. The
    // research result that starts a turn is older than any lookup of that turn, so it stays first.
    const research = message("research result", NOW, {
      author: "system",
      source: "system",
      itemType: "research-result",
    });
    expect(
      shownOrder([
        research,
        message("answer", NOW + 9 * SECOND),
        mark("turn-1", 1, NOW + 5 * SECOND),
      ]),
    ).toEqual(["research result", "memory-lookup-turn-1", "answer"]);
    // A message the agent sent another agent before it looked shows before the line, one sent
    // after it shows after: both before the answer.
    const sent = (id: string, at: number) =>
      message(id, at, {
        author: "system",
        source: "system",
        itemType: "agent-exchange",
        exchange: exchange("outgoing"),
      });
    expect(
      shownOrder([
        person("question", NOW),
        sent("sent before", NOW + 2 * SECOND),
        mark("turn-1", 1, NOW + 5 * SECOND),
        sent("sent after", NOW + 7 * SECOND),
        message("answer", NOW + 1 * SECOND),
      ]),
    ).toEqual(["question", "sent before", "memory-lookup-turn-1", "sent after", "answer"]);
  });

  it("keeps each turn's line in its own turn", () => {
    const second = (id: string, at: number, fields: Partial<ConversationMessage> = {}) =>
      message(id, at, { turnId: "turn-2", ...fields });
    expect(
      shownOrder([
        person("first question", NOW),
        mark("turn-1", 1, NOW + 5 * SECOND),
        message("first answer", NOW + 9 * SECOND),
        second("second question", NOW + 60 * SECOND, { author: "user", itemType: undefined }),
        mark("turn-2", 4, NOW + 65 * SECOND),
        second("second answer", NOW + 69 * SECOND),
      ]),
    ).toEqual([
      "first question",
      "memory-lookup-turn-1",
      "first answer",
      "second question",
      "memory-lookup-turn-2",
      "second answer",
    ]);
  });

  it("is placed by time alone against a message that does not carry its turn", () => {
    // Only the turn's id ties the line to its turn: a message without it is just older or newer.
    expect(
      shownOrder([
        person("question", NOW, { turnId: undefined }),
        mark("turn-1", 1, NOW + 5 * SECOND),
        message("answer", NOW + 9 * SECOND),
      ]),
    ).toEqual(["question", "memory-lookup-turn-1", "answer"]);
    expect(
      shownOrder([
        mark("turn-1", 1, NOW + 5 * SECOND),
        message("answer", NOW + 9 * SECOND),
        message("instructions", NOW + 7 * SECOND, {
          turnId: undefined,
          author: "system",
          source: "system",
          itemType: "instructionsUpdated",
        }),
      ]),
    ).toEqual(["memory-lookup-turn-1", "instructions", "answer"]);
  });
});

describe("memoryLookupTime", () => {
  const message = (
    id: string,
    turnId: string,
    author: ConversationMessage["author"],
    at: number,
    more: Partial<ConversationMessage> = {},
  ): ConversationMessage => ({
    id,
    turnId,
    author,
    text: id,
    createdAt: new Date(at).toISOString(),
    status: "completed",
    ...more,
  });

  it("is the first lookup's own time when that falls between the question and the answer", () => {
    const messages = [
      message("asked", "turn-1", "user", NOW),
      message("answered", "turn-1", "assistant", NOW + 9 * SECOND),
      message("other", "turn-2", "assistant", NOW + SECOND),
    ];
    expect(memoryLookupTime("turn-1", NOW + 5 * SECOND, messages)).toBe(NOW + 5 * SECOND);
    expect(memoryLookupTime("turn-3", NOW, messages)).toBe(NOW);
  });

  it("stays inside the turn when a re-read dates the answer before the lookup, so nothing queued meanwhile splits them", () => {
    const messages = [
      message("asked", "turn-1", "user", NOW),
      message("answered", "turn-1", "assistant", NOW + 1),
      message("queued", "turn-2", "user", NOW + SECOND),
      message("answered 2", "turn-2", "assistant", NOW + SECOND + 1),
    ];
    for (const turnId of ["turn-1", "turn-2"]) {
      messages.push(mark(turnId, 1, memoryLookupTime(turnId, NOW + 5 * SECOND, messages)));
    }
    const expected = [
      "asked",
      "memory-lookup-turn-1",
      "answered",
      "queued",
      "memory-lookup-turn-2",
      "answered 2",
    ];
    // Whatever order they come in: an order that satisfies every pair is the only one.
    for (let turn = 0; turn < messages.length; turn += 1) {
      messages.push(messages.shift() as ConversationMessage);
      const sorted = [...messages];
      sortConversationMessages(sorted);
      expect(sorted.map((each) => each.id)).toEqual(expected);
    }
  });

  it("comes after a teammate's message and the agent's notes", () => {
    const messages = [
      message("teammate", "turn-1", "agent", NOW + SECOND, {
        exchange: { direction: "incoming" } as ConversationMessage["exchange"],
      }),
      message("note", "turn-1", "assistant", NOW + 3 * SECOND, { itemType: "commentary" }),
    ];
    expect(memoryLookupTime("turn-1", NOW, messages)).toBe(NOW + 3 * SECOND);
    expect(memoryLookupTime("turn-1", NOW, messages.slice(0, 1))).toBe(NOW + SECOND);
  });
});
