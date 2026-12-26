/**
 * Texts Claude Code writes into its own session after a stop. Nobody said them, so they are never
 * messages. Whole texts only: a message may quote them.
 */
const INTERRUPTED_TEXTS = [
  "[Request interrupted by user]",
  "[Request interrupted by user for tool use]",
];
const NO_RESPONSE_TEXT = "No response requested.";

/** Says whether a message holds only such a text, as "user" or "assistant" wrote it. */
export function isClaudeSessionMarker(author: string, text: string): boolean {
  if (author === "user") return INTERRUPTED_TEXTS.includes(text);
  return author === "assistant" && text === NO_RESPONSE_TEXT;
}

/** Between text blocks and assistant messages of one turn, so they never run together. */
export const TEXT_SEPARATOR = "\n\n";

/**
 * What Claude Code writes into its session as the user at a compaction: the summary it goes on
 * from, and the output of `/compact`. A person may paste either, so only the caller, who knows the
 * messages sent, can tell that nobody said it.
 */
const COMPACTION_SUMMARY_START =
  "This session is being continued from a previous conversation that ran out of context.";
const COMPACTION_OUTPUT = /^<local-command-stdout>\s*Compacted\b[\s\S]*<\/local-command-stdout>$/;

export function isClaudeCompactionSummary(text: string): boolean {
  return text.startsWith(COMPACTION_SUMMARY_START);
}

export function isClaudeCompactionOutput(text: string): boolean {
  return COMPACTION_OUTPUT.test(text);
}

/**
 * Whether a logged reply holds `text` as one of its messages: a live turn is logged as one reply,
 * while the session keeps its messages apart.
 */
export function replyHolds(reply: string, text: string): boolean {
  const separated = (value: string) => `${TEXT_SEPARATOR}${value}${TEXT_SEPARATOR}`;
  return separated(reply).includes(separated(text));
}
