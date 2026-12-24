import { describe, expect, it } from "vitest";
import type { ConversationMessage } from "../shared/ipc";
import {
  CONVERSATION_BREAK_ID_PREFIX,
  conversationBreakTime,
  sortConversationMessages,
} from "./conversation-snapshots";

const AT = "2026-12-19T13:00:00.000Z";

function message(id: string, createdAt: string, extra: Partial<ConversationMessage> = {}) {
  return {
    id,
    author: "user",
    text: id,
    createdAt,
    status: "completed",
    ...extra,
  } satisfies ConversationMessage;
}

function note(at: string): ConversationMessage {
  return message(`${CONVERSATION_BREAK_ID_PREFIX}${at}`, at, {
    author: "system",
    source: "system",
    itemType: "notice",
  });
}

describe("sortConversationMessages", () => {
  it("puts a switch note before a message of the same millisecond, wherever it was added", () => {
    for (const order of [
      [message("after", AT), note(AT)],
      [note(AT), message("after", AT)],
    ]) {
      sortConversationMessages(order);
      expect(order.map((item) => item.id)).toEqual([
        `${CONVERSATION_BREAK_ID_PREFIX}${AT}`,
        "after",
      ]);
    }
  });

  it("keeps time order and the order of same-time messages that are not notes", () => {
    const messages = [
      message("later", "2026-12-19T13:00:00.002Z"),
      message("first", AT),
      message("second", AT),
      note("2026-12-19T13:00:00.001Z"),
    ];
    sortConversationMessages(messages);
    expect(messages.map((item) => item.id)).toEqual([
      "first",
      "second",
      `${CONVERSATION_BREAK_ID_PREFIX}2026-12-19T13:00:00.001Z`,
      "later",
    ]);
  });
});

describe("conversationBreakTime", () => {
  it("is now when everything said before is older", async () => {
    const now = Date.parse(AT);
    await expect(conversationBreakTime(["2026-12-19T12:59:59.999Z"], () => now)).resolves.toBe(AT);
  });

  it("waits out the millisecond of a message said in it, so the time stays true", async () => {
    let now = Date.parse(AT);
    const clock = () => now++;
    const at = await conversationBreakTime([AT, "bad time"], clock);
    expect(Date.parse(at)).toBeGreaterThan(Date.parse(AT));
    expect(Date.parse(at)).toBeLessThan(now);
  });

  it("passes a message stamped ahead of the clock by a millisecond", async () => {
    const now = Date.parse(AT);
    await expect(conversationBreakTime(["2026-12-19T13:00:05.000Z"], () => now)).resolves.toBe(
      "2026-12-19T13:00:05.001Z",
    );
  });
});
