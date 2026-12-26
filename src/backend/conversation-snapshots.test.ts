import { describe, expect, it } from "vitest";
import type { ConversationMessage } from "../shared/ipc";
import type { ConversationLogEntry } from "./conversation-log-store";
import {
  CONVERSATION_BREAK_ID_PREFIX,
  conversationBreakTime,
  snapshotFromThread,
  sortConversationMessages,
  withoutCompactionRecords,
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
  /** A turn as a runtime that tells no times returns it. */
  const read = (options: { sent: number; started?: number }) => {
    const snapshot = snapshotFromThread(
      "thread",
      {
        id: "native",
        turns: [
          {
            id: "turn",
            status: "completed",
            items: [
              {
                type: "userMessage",
                id: "item",
                clientId: "delivery",
                content: [{ type: "text", text: "Hi" }],
              },
              { type: "agentMessage", id: "reply", text: "Hello" },
            ],
          },
        ],
      },
      () =>
        ({
          delivery: { id: "delivery", createdAt: at(options.sent), sender: { kind: "user" } },
          startedAt: options.started === undefined ? undefined : at(options.started),
        }) as unknown as DeliveryContext,
      [at(5_500)],
    );
    snapshot.messages.push(
      message("change", at(5_500), { author: "system", itemType: "agentChanged" }),
    );
    sortConversationMessages(snapshot.messages);
    return snapshot.messages.map((item) => item.id);
  };

  it("keeps the answer to a message that waited through an agent change after its note", () => {
    expect(read({ sent: 1_000, started: 5_501 })).toEqual(["delivery", "change", "reply"]);
  });

  it("keeps the answer of a turn that began before the change with its message", () => {
    expect(read({ sent: 1_000, started: 5_400 })).toEqual(["delivery", "reply", "change"]);
    expect(read({ sent: 6_000, started: 6_100 })).toEqual(["change", "delivery", "reply"]);
    expect(read({ sent: 1_000 })).toEqual(["delivery", "reply", "change"]);
  });
});

describe("withoutCompactionRecords", () => {
  it("changes no turn of a message Bastion delivered, whatever its text", () => {
    const turn = (text: string) => ({
      id: "turn",
      items: [
        { type: "userMessage", id: "sent", clientId: "sent", content: [{ type: "text", text }] },
        { type: "agentMessage", id: "reply", text: "Done." },
      ],
    });
    const thread = {
      id: "native",
      turns: [
        turn(
          "This session is being continued from a previous conversation that ran out of context.",
        ),
        turn("<local-command-stdout>Compacted </local-command-stdout>"),
      ],
    };
    const logged: ConversationLogEntry = {
      id: "earlier:assistant",
      turnId: "earlier",
      author: "assistant",
      text: "Done.",
      createdAt: AT,
      loggedAt: AT,
      provider: "claude",
    };
    const delivered = () => ({}) as DeliveryContext;
    expect(withoutCompactionRecords(thread, delivered, [logged])).toEqual(thread);
    expect(
      withoutCompactionRecords(thread, () => null, [logged]).turns?.map((item) => item.items),
    ).toEqual([[], [thread.turns[1]?.items[1]]]);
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
