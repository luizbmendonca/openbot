import { formatClockLine, stripClockLine, withClockLine } from "./clock";

/**
 * Everything Bastion puts before a message, in one place: the order, the delimiters, and the
 * removal. The agent reads it; the person never does. Whatever is composed here is taken away
 * again by `stripTurnHead` when a provider's session gives a turn back. Pure code.
 *
 *   <bastion_instructions>          (only on Claude, when they changed: an item of its own)
 *   ...
 *   </bastion_instructions>
 *
 *   <clock line>
 *
 *   [Bastion resume notice] ...
 *   ...
 *   [end of Bastion resume notice]
 *
 *   [Bastion notebook] ...          (or [Bastion notebook changes])
 *   ...
 *   [end of Bastion notebook]
 *
 *   [Bastion commitments] ...
 *   ...
 *   [end of Bastion commitments]
 *
 *   [Bastion job] ...
 *   ...
 *   [end of Bastion job]
 *
 *   <the transcript of a provider switch, then the message>
 *
 * The same head, with nothing after it and without the job, is what an agent is given in the middle
 * of a turn.
 */

/** The name each block carries in its first and last line. */
export const TURN_HEAD_BLOCK_NAMES = {
  notice: "resume notice",
  notebook: "notebook",
  notebookChanges: "notebook changes",
  commitments: "commitments",
  job: "job",
} as const;
export type TurnHeadBlockName = (typeof TURN_HEAD_BLOCK_NAMES)[keyof typeof TURN_HEAD_BLOCK_NAMES];

/** The blocks of one turn, each as `turnHeadBlock` made it, or null when it has none. */
export interface TurnHeadBlocks {
  notice: string | null;
  /** The whole notebook or its changes, never both. */
  notebook: string | null;
  commitments: string | null;
  /** The job that the message asks for again. It speaks of "the message below", so it is the last. */
  job: string | null;
}

const startOf = (name: TurnHeadBlockName) => `[Bastion ${name}]`;
const endOf = (name: TurnHeadBlockName) => `[end of Bastion ${name}]`;

/**
 * A block: `opening` follows its mark on the first line. Every line but the marks is Bastion's own
 * text or a prefix of Bastion's followed by what `oneLine` gave, so nothing quoted can begin a
 * line, and with it open or close a block.
 */
export function turnHeadBlock(
  name: TurnHeadBlockName,
  opening: string,
  lines: readonly string[],
): string {
  return [`${startOf(name)} ${opening}`, ...lines, endOf(name)].join("\n");
}

/** Whether a text may be a command of the provider's own: it then goes exactly as it is. */
export function isCommandText(text: string): boolean {
  return text.startsWith("/");
}

/**
 * The text as the agent gets it: the clock line, the blocks there are, then the text. One that
 * starts with "/" comes back untouched, because a command only runs at the start of its message.
 */
export function composeTurnHead(
  text: string,
  instant: number,
  zone: string,
  blocks: Partial<TurnHeadBlocks> | null = null,
): string {
  if (isCommandText(text)) return text;
  return withClockLine([...presentBlocks(blocks), text].join("\n\n"), instant, zone);
}

/**
 * What an agent is given in the middle of a turn, after its provider compacted: the same head with
 * no message after it, and so without the job that a message names. Null when there is no block: the
 * time alone is not worth an interruption.
 */
export function composeMidTurnHead(
  instant: number,
  zone: string,
  blocks: Partial<TurnHeadBlocks> | null,
): string | null {
  const present = presentBlocks({ ...blocks, job: null });
  return present.length ? [formatClockLine(instant, zone), ...present].join("\n\n") : null;
}

/** The blocks there are, in their order. */
function presentBlocks(blocks: Partial<TurnHeadBlocks> | null): string[] {
  return [blocks?.notice, blocks?.notebook, blocks?.commitments, blocks?.job].filter(
    (block): block is string => Boolean(block),
  );
}

/** A line break and the blank line after it, or the end of the text. */
const BLOCK_END = /^(?:(?:\r?\n){1,2}|$)/;

/** The text after the block of this name at its head; null when it does not start with a whole one. */
function withoutBlock(text: string, name: TurnHeadBlockName): string | null {
  if (!text.startsWith(startOf(name))) return null;
  const end = `\n${endOf(name)}`;
  for (let at = text.indexOf(end); at >= 0; at = text.indexOf(end, at + 1)) {
    const rest = text.slice(at + end.length);
    const gap = BLOCK_END.exec(rest);
    if (gap) return rest.slice(gap[0].length);
  }
  return null;
}

/** The line that opens an agent's changed instructions, whatever way its provider gets them. */
export const REPLACED_INSTRUCTIONS_HEADER =
  "These instructions replace all earlier Bastion instructions in this conversation:";

/** An agent's changed instructions, as a provider that takes them only in a message gets them. */
export function instructionsBlock(instructions: string): string {
  return `<bastion_instructions>\n${REPLACED_INSTRUCTIONS_HEADER}\n${instructions}\n</bastion_instructions>\n\n`;
}

const INSTRUCTIONS_START = new RegExp(
  `^<bastion_instructions>\\r?\\n${REPLACED_INSTRUCTIONS_HEADER}\\r?\\n`,
);
/** The closing mark alone on its line, then a blank line or the end of the text. */
const INSTRUCTIONS_END = /\r?\n<\/bastion_instructions>(?:(?:\r?\n){2}|$)/;

/**
 * What stands between two text items of one message when Claude's session is read back: the
 * `TEXT_SEPARATOR` of ../claude-client, which joins them. The block goes as an item of its own, so
 * it comes back with this after the blank line that ends its own text.
 */
const ITEM_SEPARATOR = /^(?:\r?\n){2}/;

/**
 * The text after the instructions block it starts with, and after the separator of the items when
 * there is one; the same text when there is no whole block.
 */
function withoutInstructions(text: string): string {
  const start = INSTRUCTIONS_START.exec(text);
  if (!start) return text;
  const rest = text.slice(start[0].length);
  const end = INSTRUCTIONS_END.exec(rest);
  return end ? rest.slice(end.index + end[0].length).replace(ITEM_SEPARATOR, "") : text;
}

/**
 * The text without what Bastion put at its head. First one block of changed instructions, only at
 * the very start of the text, with the separator of the items after it. Then the clock line and
 * the known blocks right after it, in any order, each once; without a clock line in its exact
 * shape none of those is removed. A block without its last line stays whole. A text that was
 * nothing but Bastion's comes back empty.
 */
export function stripTurnHead(text: string): string {
  const message = withoutInstructions(text);
  let rest = stripClockLine(message);
  if (rest === message) return message;
  const left = new Set<TurnHeadBlockName>(Object.values(TURN_HEAD_BLOCK_NAMES));
  for (let found = true; found; ) {
    found = false;
    for (const name of left) {
      const after = withoutBlock(rest, name);
      if (after === null) continue;
      rest = after;
      left.delete(name);
      found = true;
      break;
    }
  }
  return rest;
}

// --- Quoting -------------------------------------------------------------------------------------

/**
 * What is quoted inside a block, on one line: white space and control characters, together,
 * become one space, and half of a broken character becomes the replacement character. The controls
 * that change the direction of a text are dropped: they could make the line read as another.
 */
export function oneLine(text: string): string {
  return text
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .replace(/\p{Cs}/gu, "\ufffd")
    .trim();
}

const ELLIPSIS = "…";
const isHighHalf = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowHalf = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * At most `limit` characters from the start, an ellipsis included when something is left out (also
 * when `more` says that the text itself was the start of a longer one). Never half a character.
 */
export function cutEnd(text: string, limit: number, more = false): string {
  if (text.length <= limit && !more) return text;
  return `${cutAt(text, limit - 1)}${ELLIPSIS}`;
}

function cutAt(text: string, length: number): string {
  if (text.length <= length) return text;
  const end = isHighHalf(text.charCodeAt(length - 1)) ? length - 1 : length;
  return text.slice(0, Math.max(0, end)).trimEnd();
}

/** The same from the end: at most `limit` characters, an ellipsis before them. */
export function cutStart(text: string, limit: number, more = false): string {
  if (text.length <= limit && !more) return text;
  let start = Math.max(0, text.length - (limit - 1));
  if (isLowHalf(text.charCodeAt(start))) start += 1;
  return `${ELLIPSIS}${text.slice(start).trimStart()}`;
}
