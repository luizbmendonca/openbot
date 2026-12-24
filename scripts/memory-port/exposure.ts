import type { MemoryHeadObservation } from "../../src/backend/agent-service";

/*
 * What a turn received from Bastion's memory, in sizes: a trace never repeats the texts. Tokens are
 * always an estimate here, because no provider tells what part of a request a text was.
 */

/** Characters to a token, as memory upkeep itself estimates what a provider does not report. */
const CHARS_PER_TOKEN = 3;

export function estimatedTokens(...texts: string[]): number {
  return Math.ceil(texts.reduce((sum, text) => sum + text.length, 0) / CHARS_PER_TOKEN);
}

/** The blocks one turn got. `null` is a block it did not get; a number is the block's bytes. */
export interface Exposure {
  /** Given in the middle of the turn, not at its head. */
  midTurn: boolean;
  notice: number | null;
  notebook: number | null;
  /** `full`: every note in force. `changes`: only what changed since the session was last told. */
  notebookBlock: "full" | "changes" | null;
  commitments: number | null;
  /** The blocks together. */
  bytes: number;
  estimatedTokens: number;
}

/** The sizes of what a turn was given, or null when it was given no block. */
export function exposureOf(
  head: Pick<MemoryHeadObservation, "midTurn" | "notice" | "notebook" | "commitments">,
): Exposure | null {
  const { midTurn, notice, notebook, commitments } = head;
  const texts = [notice, notebook, commitments].filter((text) => text !== null);
  if (!texts.length) return null;
  const size = (text: string | null) => (text === null ? null : Buffer.byteLength(text));
  return {
    midTurn,
    notice: size(notice),
    notebook: size(notebook),
    notebookBlock:
      notebook === null
        ? null
        : notebook.startsWith("[Bastion notebook changes]")
          ? "changes"
          : "full",
    commitments: size(commitments),
    bytes: texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0),
    estimatedTokens: estimatedTokens(...texts),
  };
}
