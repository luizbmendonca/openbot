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
