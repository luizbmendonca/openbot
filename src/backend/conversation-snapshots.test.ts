import { describe, expect, it } from "vitest";
import type { ConversationMessage } from "../shared/ipc";
import {
  CONVERSATION_BREAK_ID_PREFIX,
  conversationBreakTime,
  snapshotFromThread,
  sortConversationMessages,
} from "./conversation-snapshots";
import type { DeliveryContext } from "./mailbox-store";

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

describe("snapshotFromThread", () => {
  const at = (ms: number) => new Date(Date.parse(AT) + ms).toISOString();
  /** As Codex 0.177.4 returns a turn: seconds on the turn, milliseconds on its items. */
  const read = (options: {
    sent: number;
    started: number;
    itemTimes?: boolean;
    heard?: number;
  }) => {
    const startedAtMs = Date.parse(AT) + options.started;
    const timed = options.heard === undefined;
    const times = !timed || options.itemTimes === false ? {} : { startedAtMs };
    const snapshot = snapshotFromThread(
      "thread",
      {
        id: "native",
        turns: [
          {
            id: "turn",
            status: "completed",
            ...(timed ? { startedAt: Math.floor(startedAtMs / 1_000) } : {}),
            items: [
              {
                type: "userMessage",
                id: "item",
                clientId: "delivery",
                content: [{ type: "text", text: "Hi" }],
                ...times,
              },
              { type: "agentMessage", id: "reply", text: "Hello", ...times },
            ],
          },
        ],
      },
      () =>
        ({
          delivery: { id: "delivery", createdAt: at(options.sent), sender: { kind: "user" } },
        }) as unknown as DeliveryContext,
      [at(5_500)],
      () => (options.heard === undefined ? undefined : at(options.heard)),
    );
    snapshot.messages.push(
      message("change", at(5_500), { author: "system", itemType: "agentChanged" }),
    );
    sortConversationMessages(snapshot.messages);
    return snapshot.messages.map((item) => item.id);
  };

  it("places the answer by when it was heard when the runtime tells no times", () => {
    const heard = (ms: number) => read({ sent: 1_000, started: 0, heard: ms });
    expect(heard(5_501)).toEqual(["delivery", "change", "reply"]);
    expect(heard(5_400)).toEqual(["delivery", "reply", "change"]);
  });

  it("keeps the answer to a message that waited through an agent change after its note", () => {
    expect(read({ sent: 1_000, started: 5_900 })).toEqual(["delivery", "change", "reply"]);
    expect(read({ sent: 1_000, started: 7_200, itemTimes: false })).toEqual([
      "delivery",
      "change",
      "reply",
    ]);
  });

  it("keeps the answer of a turn that began before the change with its message", () => {
    expect(read({ sent: 1_000, started: 1_200 })).toEqual(["delivery", "reply", "change"]);
    expect(read({ sent: 6_000, started: 6_100 })).toEqual(["change", "delivery", "reply"]);
  });
});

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
