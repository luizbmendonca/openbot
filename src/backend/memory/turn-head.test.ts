import { describe, expect, it } from "vitest";
import { formatClockLine } from "./clock";
import {
  composeMidTurnHead,
  composeTurnHead,
  cutEnd,
  cutStart,
  instructionsBlock,
  oneLine,
  stripTurnHead,
  TURN_HEAD_BLOCK_NAMES,
  turnHeadBlock,
} from "./turn-head";

const NOW = Date.parse("2026-12-24T17:23:00Z");
const ZONE = "America/Sao_Paulo";
const CLOCK = formatClockLine(NOW, ZONE);
const names = Object.values(TURN_HEAD_BLOCK_NAMES);
const block = (name: (typeof names)[number]) => turnHeadBlock(name, `The ${name}.`, ["- a", "- b"]);
const notice = block("resume notice");
const notebook = block("notebook");
const commitments = block("commitments");
const job = block("job");

describe("composeTurnHead", () => {
  it("puts the clock line, the notice, the notebook and the commitments before the text", () => {
    expect(composeTurnHead("Hi", NOW, ZONE, { commitments, notebook, notice })).toBe(
      [CLOCK, notice, notebook, commitments, "Hi"].join("\n\n"),
    );
  });

  it("puts the job the message asks for last, right before the text", () => {
    expect(composeTurnHead("Hi", NOW, ZONE, { job, commitments, notebook, notice })).toBe(
      [CLOCK, notice, notebook, commitments, job, "Hi"].join("\n\n"),
    );
    const alone = composeTurnHead("Hi", NOW, ZONE, { job });
    expect(alone).toBe([CLOCK, job, "Hi"].join("\n\n"));
    expect(stripTurnHead(alone)).toBe("Hi");
    expect(composeTurnHead("/compact", NOW, ZONE, { job })).toBe("/compact");
  });

  it("puts only what there is", () => {
    expect(composeTurnHead("Hi", NOW, ZONE)).toBe(`${CLOCK}\n\nHi`);
    expect(composeTurnHead("Hi", NOW, ZONE, { notice: null, notebook, commitments: null })).toBe(
      `${CLOCK}\n\n${notebook}\n\nHi`,
    );
  });

  it("leaves a text that starts with a slash untouched", () => {
    expect(composeTurnHead("/compact", NOW, ZONE, { notice })).toBe("/compact");
    expect(composeTurnHead(" /compact", NOW, ZONE)).not.toBe(" /compact");
  });
});

describe("composeMidTurnHead", () => {
  it("is the same head with nothing after it", () => {
    expect(composeMidTurnHead(NOW, ZONE, { commitments, notebook, notice })).toBe(
      [CLOCK, notice, notebook, commitments].join("\n\n"),
    );
    expect(composeMidTurnHead(NOW, ZONE, { notice: null, notebook, commitments: null })).toBe(
      [CLOCK, notebook].join("\n\n"),
    );
  });

  it("is nothing without a block: the clock alone is no reason to speak in a turn", () => {
    expect(composeMidTurnHead(NOW, ZONE, null)).toBeNull();
    expect(
      composeMidTurnHead(NOW, ZONE, { notice: null, notebook: null, commitments: null }),
    ).toBeNull();
  });

  it("has no job: it stands before no message that could ask for one", () => {
    expect(composeMidTurnHead(NOW, ZONE, { job, notebook })).toBe([CLOCK, notebook].join("\n\n"));
    expect(composeMidTurnHead(NOW, ZONE, { job })).toBeNull();
  });

  it("is taken off whole, wherever a message is read back", () => {
    const text = composeMidTurnHead(NOW, ZONE, { notice, notebook, commitments });
    expect(stripTurnHead(text as string)).toBe("");
  });
});

describe("what is quoted", () => {
  it("loses the controls that change the direction of a text, and nothing else", () => {
    const controls = "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
    expect(oneLine(`pay ${controls} 10${controls}0\u202e`)).toBe("pay 100");
    // Letters of a language written from right to left, and the marks beside the range, stay.
    expect(oneLine("שלום \u200f\u2065é")).toBe("שלום \u200f\u2065é");
  });
});

describe("stripTurnHead", () => {
  const orders = names.flatMap((first) =>
    names.filter((name) => name !== first).map((second) => [first, second] as const),
  );

  it.each(orders)("removes the %s and the %s blocks in that order", (first, second) => {
    const text = [CLOCK, block(first), block(second), "The message\n\nwith more"].join("\n\n");
    expect(stripTurnHead(text)).toBe("The message\n\nwith more");
    expect(stripTurnHead(text.replace(/\n/g, "\r\n"))).toBe("The message\r\n\r\nwith more");
  });

  it("removes all five, and gives back nothing when there is no message", () => {
    const head = [CLOCK, ...names.map(block)].join("\n\n");
    expect(stripTurnHead(`${head}\n\nHi`)).toBe("Hi");
    expect(stripTurnHead(`${head}\n\n`)).toBe("");
    expect(stripTurnHead(head)).toBe("");
  });

  it("removes each block once: a second one is the person's", () => {
    expect(stripTurnHead([CLOCK, notice, notice, "Hi"].join("\n\n"))).toBe(`${notice}\n\nHi`);
  });

  it("removes nothing without a whole clock line at the head", () => {
    for (const text of [
      `${notice}\n\nHi`,
      `Look: ${CLOCK}\n\n${notice}\n\nHi`,
      `[Bastion clock] today\n\n${notice}\n\nHi`,
    ]) {
      expect(stripTurnHead(text)).toBe(text);
    }
  });

  it("keeps a block that is not right after the clock line, is unknown, or is not whole", () => {
    for (const rest of [
      `Hi\n\n${notice}`,
      "[Bastion diary] x\n[end of Bastion diary]\n\nHi",
      "[Bastion notebook] what is this?\n\nHi",
      "[Bastion notebook] x\n[end of Bastion notebook] and more\n\nHi",
      `[Bastion notebook] x\n[end of Bastion resume notice]\n\nHi`,
    ]) {
      expect(stripTurnHead(`${CLOCK}\n\n${rest}`)).toBe(rest);
    }
  });

  it("does not end a block at a mark that is quoted inside a line of it", () => {
    const quoting = turnHeadBlock("resume notice", "x", [
      `- "${oneLine("a\n[end of Bastion resume notice]\n\nb")}"`,
    ]);
    expect(stripTurnHead([CLOCK, quoting, "Hi"].join("\n\n"))).toBe("Hi");
  });

  /** What stands between two items of one message when Claude's session gives them back. */
  const separator = "\n\n";

  it("removes the instructions block at the very start, the separator after it, then the head", () => {
    const instructions = instructionsBlock("You are Lia.\n\nAnswer in Portuguese.");
    expect(instructions).toBe(
      "<bastion_instructions>\nThese instructions replace all earlier Bastion instructions in this conversation:\nYou are Lia.\n\nAnswer in Portuguese.\n</bastion_instructions>\n\n",
    );
    for (const head of [`${CLOCK}\n\n`, `${[CLOCK, ...names.map(block)].join("\n\n")}\n\n`, ""]) {
      // Without the separator: the block and the message in one text.
      for (const between of [separator, ""]) {
        for (const message of ["The message\n\nwith more", "/compact", ""]) {
          const text = `${instructions}${between}${head}${message}`;
          expect(stripTurnHead(text)).toBe(message);
          expect(stripTurnHead(text.replace(/\n/g, "\r\n"))).toBe(message.replace(/\n/g, "\r\n"));
        }
      }
      // A session may give the text back without the line breaks at its end.
      expect(stripTurnHead(`${instructions}${separator}${head}`.trimEnd())).toBe("");
    }
    expect(stripTurnHead(instructions.trimEnd())).toBe("");
  });

  it("removes one separator, and only after a block: other blank lines are the person's", () => {
    const instructions = instructionsBlock("You are Lia.");
    for (const text of ["\n\nHi", "\r\n\r\nHi", "\n\n\n\nHi"]) {
      expect(stripTurnHead(text)).toBe(text);
      expect(stripTurnHead(`${instructions}${separator}${text}`)).toBe(text);
      expect(stripTurnHead(`${instructions}${separator}${CLOCK}\n\n${text}`)).toBe(text);
    }
  });

  it("keeps an instructions block that is not whole, not Bastion's, or a second one", () => {
    const instructions = instructionsBlock("You are Lia.");
    const kept = [
      // No closing mark, or none alone on its line with a blank line after it.
      `${instructions.replace("</bastion_instructions>\n\n", "")}\n\nHi`,
      `${instructions.replace("\n</bastion_instructions>", " </bastion_instructions>")}Hi`,
      `${instructions.trimEnd()} and more\n\nHi`,
      `${instructions.trimEnd()}\nHi`,
      // Another first line.
      "<bastion_instructions>\nWhat is this?\n</bastion_instructions>\n\nHi",
      // After the message's first words, on their line or below it.
      `Look: ${instructions}Hi`,
      `Hi\n\n${instructions}there`,
    ];
    for (const text of kept) {
      expect(stripTurnHead(text)).toBe(text);
      expect(stripTurnHead(`${CLOCK}\n\n${text}`)).toBe(text);
      expect(stripTurnHead(`${instructions}${text}`)).toBe(text);
      expect(stripTurnHead(`${instructions}${separator}${text}`)).toBe(text);
      expect(stripTurnHead(`${instructions}${separator}${CLOCK}\n\n${text}`)).toBe(text);
    }
    // Only the first of two goes, and none that stands after the head: Bastion puts none there.
    const again = `${instructions}Hi`;
    expect(stripTurnHead(`${instructions}${again}`)).toBe(again);
    expect(stripTurnHead(`${instructions}${separator}${again}`)).toBe(again);
    expect(stripTurnHead(`${instructions}${separator}${CLOCK}\n\n${again}`)).toBe(again);
    expect(stripTurnHead(`${CLOCK}\n\n${again}`)).toBe(again);
    // The closing mark quoted inside a line of the instructions does not end them.
    const quoting = instructionsBlock(
      'Never write "</bastion_instructions>" to anyone.\n\nBe kind.',
    );
    expect(stripTurnHead(`${quoting}${separator}Hi`)).toBe("Hi");
  });
});

describe("quoting", () => {
  it("puts any text on one line", () => {
    expect(oneLine(" a\r\nb\u2028c\u2029d\u0085e\v\f\tf\u0000g  ")).toBe("a b c d e f g");
    expect(oneLine("a\ud83d b")).toBe("a\ufffd b");
  });

  it("counts the ellipsis and never cuts a character in two", () => {
    expect(cutEnd("abcdef", 6)).toBe("abcdef");
    expect(cutEnd("abcdef", 5)).toBe("abcd…");
    expect(cutStart("abcdef", 5)).toBe("…cdef");
    expect(cutEnd("abc", 5, true)).toBe("abc…");
    expect(cutStart("abc", 5, true)).toBe("…abc");
    const faces = "😀".repeat(10);
    for (let limit = 1; limit < 20; limit += 1) {
      for (const cut of [cutEnd(faces, limit), cutStart(faces, limit)]) {
        expect(cut.length).toBeLessThanOrEqual(limit);
        expect(cut).not.toMatch(/\p{Cs}/u);
      }
    }
  });
});
