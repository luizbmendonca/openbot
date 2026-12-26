// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ConversationMessage, QueueDelivery } from "../shared/ipc";
import {
  mergeConversationSnapshots,
  snapshotFromThread,
  sortConversationMessages,
} from "./conversation-snapshots";
import type { DeliveryContext } from "./mailbox-store";
import { formatClockLine, withClockLine } from "./memory/clock";
import { memoryLookupMessage } from "./memory/lookup-mark";
import { composeTurnHead, instructionsBlock, turnHeadBlock } from "./memory/turn-head";
import type { ThreadItem, ThreadRecord } from "./protocol";

const ZONE = "America/Sao_Paulo";
/** Saturday 19 December 2026, 14:23 in São Paulo. */
const NOW = Date.parse("2026-12-19T17:23:00.000Z");
const CLOCK_LINE = "[Bastion clock] 2026-12-19 14:23 Saturday, America/Sao_Paulo (UTC-03:00)";
const QUESTION = "Qual era o protocolo da licitação?";

/** A message of the person as the provider keeps it: the text Bastion sent, in parts. */
function userItem(text: string | string[], fields: Partial<ThreadItem> = {}): ThreadItem {
  return {
    type: "userMessage",
    id: "item-user",
    content: (Array.isArray(text) ? text : [text]).map((part) => ({ type: "text", text: part })),
    ...fields,
  };
}

function thread(...items: ThreadItem[]): ThreadRecord {
  return {
    id: "thread-1",
    turns: [{ id: "turn-1", status: "completed", startedAt: NOW / 1_000, items }],
  };
}

const answerItem: ThreadItem = {
  type: "agentMessage",
  id: "item-answer",
  text: "O protocolo é 2026/001.234-5.",
};

function delivery(overrides: Partial<QueueDelivery> = {}): DeliveryContext {
  return {
    delivery: {
      id: "delivery-1",
      messageId: "message-1",
      recipientBotId: "ana",
      sender: { kind: "user" },
      text: QUESTION,
      attachments: [],
      replyToMessageId: null,
      status: "completed",
      position: null,
      turnId: "turn-1",
      error: null,
      createdAt: new Date(NOW - 60_000).toISOString(),
      ...overrides,
    },
    managedAttachments: [],
  };
}

const noDelivery = () => null;

/** The texts shown for a thread read back without any delivery to tell what the person wrote. */
function shownTexts(...items: ThreadItem[]): string[] {
  return snapshotFromThread("ana", thread(...items), noDelivery).messages.map(
    (message) => message.text,
  );
}

describe("snapshotFromThread", () => {
  it("shows a message read back from the provider without the clock line that headed it", () => {
    // What Bastion sends: the line, a blank line, then the person's text.
    const sent = withClockLine(QUESTION, NOW, ZONE);
    expect(sent).toBe(`${CLOCK_LINE}\n\n${QUESTION}`);
    const snapshot = snapshotFromThread("ana", thread(userItem(sent), answerItem), noDelivery);
    expect(snapshot.messages).toEqual([
      {
        id: "item-user",
        turnId: "turn-1",
        author: "user",
        source: "user",
        senderBotId: undefined,
        replyToMessageId: undefined,
        attachments: undefined,
        delivery: undefined,
        text: QUESTION,
        createdAt: new Date(NOW).toISOString(),
        status: "completed",
      },
      {
        id: "item-answer",
        turnId: "turn-1",
        author: "assistant",
        text: "O protocolo é 2026/001.234-5.",
        createdAt: new Date(NOW + 1).toISOString(),
        status: "completed",
        itemType: "agentMessage",
      },
    ]);
    // The same when the message names a delivery that Bastion no longer has.
    const orphan = snapshotFromThread(
      "ana",
      thread(userItem(sent, { clientId: "delivery-gone" })),
      noDelivery,
    );
    expect(orphan.messages.map((message) => [message.id, message.text])).toEqual([
      ["item-user", QUESTION],
    ]);
  });

  it("takes the line off in every zone and at every hour it is written for", () => {
    for (const [instant, zone] of [
      [NOW, "UTC"],
      [NOW, "Asia/Kolkata"],
      [NOW, "America/St_Johns"],
      [Date.parse("2026-03-08T07:30:00Z"), "America/New_York"],
      [Date.parse("2027-01-01T02:59:00Z"), ZONE],
      [0, "Pacific/Kiritimati"],
    ] as const) {
      expect(shownTexts(userItem(withClockLine(QUESTION, instant, zone))), zone).toEqual([
        QUESTION,
      ]);
    }
    // A text of several lines keeps all of them, and its own blank lines.
    const long = `${QUESTION}\n\nSegundo parágrafo.\n  recuado\n`;
    expect(shownTexts(userItem(withClockLine(long, NOW, ZONE)))).toEqual([long]);
    // Parts are joined by a line break, as before: the line heads the first of them.
    expect(shownTexts(userItem([withClockLine(QUESTION, NOW, ZONE), "segunda parte"]))).toEqual([
      `${QUESTION}\nsegunda parte`,
    ]);
    expect(shownTexts(userItem([formatClockLine(NOW, ZONE), QUESTION]))).toEqual([QUESTION]);
    // What is not text is no part of what is shown.
    const withImage: ThreadItem = {
      type: "userMessage",
      id: "item-user",
      content: [
        { type: "text", text: withClockLine(QUESTION, NOW, ZONE) },
        { type: "localImage", path: "/tmp/edital.png" } as never,
      ],
    };
    expect(shownTexts(withImage)).toEqual([QUESTION]);
  });

  it("shows the text of the delivery, untouched, when Bastion still has it", () => {
    // The person may have written a line like Bastion's: what the person wrote is never edited.
    const pasted = `${CLOCK_LINE}\n\nO que é esta linha?`;
    const snapshot = snapshotFromThread(
      "ana",
      thread(userItem(withClockLine(pasted, NOW, ZONE), { clientId: "delivery-1" }), answerItem),
      (id) => (id === "delivery-1" ? delivery({ text: pasted }) : null),
    );
    expect(snapshot.messages[0]).toMatchObject({
      id: "delivery-1",
      turnId: "turn-1",
      author: "user",
      text: pasted,
      createdAt: new Date(NOW - 60_000).toISOString(),
      delivery: { id: "delivery-1", status: "completed", position: null },
    });
    // Without the delivery, the line Bastion added goes and the one the person wrote stays.
    expect(shownTexts(userItem(withClockLine(pasted, NOW, ZONE)))).toEqual([pasted]);
  });

  it("takes off one whole line at the head, and nothing else", () => {
    const untouched = [
      // Sent with memory off, or before Bastion wrote the line at all.
      QUESTION,
      "Bom dia!\n\nTudo bem?",
      // The line anywhere but at the head.
      `${QUESTION}\n\n${CLOCK_LINE}`,
      `${QUESTION}\n${CLOCK_LINE}\n\nmais texto`,
      ` ${CLOCK_LINE}\n\n${QUESTION}`,
      // Something that begins like the line and is not one.
      "[Bastion clock] que horas são?",
      "[Bastion clock] 2026-12-19 14:23 Saturday",
      `${CLOCK_LINE} e mais texto na mesma linha`,
      "[Bastion] This conversation was moved to you from another model.",
    ];
    for (const text of untouched) expect(shownTexts(userItem(text)), text).toEqual([text]);
  });

  it("shows no message when the provider holds the line alone", () => {
    expect(shownTexts(userItem(withClockLine("", NOW, ZONE)), answerItem)).toEqual([
      "O protocolo é 2026/001.234-5.",
    ]);
    expect(shownTexts(userItem(formatClockLine(NOW, ZONE)))).toEqual([]);
    // As before the line existed: a message without text shows nothing.
    expect(shownTexts(userItem(""))).toEqual([]);
  });

  it("shows neither the blocks after the line, nor an item that is nothing else", () => {
    const notice = turnHeadBlock("resume notice", "x", [`- "${QUESTION}"`]);
    const notebook = turnHeadBlock("notebook changes", "x", ["+ n1"]);
    const head = { notice, notebook, commitments: null };
    expect(shownTexts(userItem(composeTurnHead(QUESTION, NOW, ZONE, head)))).toEqual([QUESTION]);
    expect(shownTexts(userItem(composeTurnHead("", NOW, ZONE, head)), answerItem)).toEqual([
      "O protocolo é 2026/001.234-5.",
    ]);
  });

  it("shows a message whose delivery is gone without the instructions sent before it", () => {
    const instructions = instructionsBlock("You are Ana.\n\nAnswer in Portuguese.");
    const notice = turnHeadBlock("resume notice", "x", ["- a"]);
    for (const text of [
      // An item of its own, first: the session gives the items back with a blank line between.
      // With memory off, or before it, the message has no head.
      `${instructions}\n\n${QUESTION}`,
      `${instructions}\n\n${withClockLine(QUESTION, NOW, ZONE)}`,
      `${instructions}\n\n${composeTurnHead(QUESTION, NOW, ZONE, { notice })}`,
      // Block and message in one text.
      `${instructions}${QUESTION}`,
    ]) {
      const item = userItem(text, { clientId: "delivery-gone" });
      expect(shownTexts(item, answerItem)).toEqual([QUESTION, "O protocolo é 2026/001.234-5."]);
    }
  });

  it("never edits what the agent said", () => {
    const said = `${CLOCK_LINE}\n\nEsta é a linha que recebo em cada mensagem.`;
    expect(
      shownTexts(userItem(withClockLine(QUESTION, NOW, ZONE)), { ...answerItem, text: said }),
    ).toEqual([QUESTION, said]);
  });
});

describe("the line that says memory was consulted, among the messages of a thread", () => {
  function mark(lookups: number, at: number): ConversationMessage {
    const message = memoryLookupMessage("turn-1", lookups, at);
    if (!message) throw new Error("The turn made a lookup: it has a line.");
    return message;
  }

  it("sorts between the person's message and the answer of its turn", () => {
    const snapshot = snapshotFromThread(
      "ana",
      thread(userItem(withClockLine(QUESTION, NOW, ZONE)), answerItem),
      noDelivery,
    );
    // Read back from a thread, the answer is stamped a millisecond after the question: the lookup
    // happened later by the clock, and still shows before the answer.
    snapshot.messages.push(mark(2, NOW + 5_000));
    sortConversationMessages(snapshot.messages);
    expect(snapshot.messages.map((message) => [message.id, message.text])).toEqual([
      ["item-user", QUESTION],
      ["memory-lookup-turn-1", "Consulted memory (2 lookups)"],
      ["item-answer", "O protocolo é 2026/001.234-5."],
    ]);
  });

  it("is kept, once and in its place, when a thread read again is merged with the live one", () => {
    const stored = snapshotFromThread(
      "ana",
      thread(userItem(withClockLine(QUESTION, NOW, ZONE)), answerItem),
      noDelivery,
    );
    const live = structuredClone(stored);
    live.messages.push(mark(1, NOW + 5_000));
    // The stored side may already carry the line of an earlier count: the live one replaces it.
    stored.messages.push(mark(3, NOW + 5_000));
    const merged = mergeConversationSnapshots(stored, live);
    expect(merged.messages.map((message) => [message.id, message.text])).toEqual([
      ["item-user", QUESTION],
      ["memory-lookup-turn-1", "Consulted memory"],
      ["item-answer", "O protocolo é 2026/001.234-5."],
    ]);
  });
});
