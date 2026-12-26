import { type ConversationMessage, MEMORY_LOOKUP_ITEM_TYPE } from "../../shared/ipc";

/**
 * The line a conversation shows when the agent looked into its memory during a turn: one per
 * turn, however many lookups the turn made. It is Bastion's line, like "Instructions updated":
 * never part of the conversation log or of a transcript, and nothing the agent said. Pure code.
 */

/** The id of a turn's line starts with this, so the line is found again and never doubled. */
export const MEMORY_LOOKUP_ID_PREFIX = "memory-lookup-";

/** What the line says for one lookup. */
export const MEMORY_LOOKUP_TEXT = "Consulted memory";

export function memoryLookupMessageId(turnId: string): string {
  return `${MEMORY_LOOKUP_ID_PREFIX}${turnId}`;
}

/** `Consulted memory`, or `Consulted memory (3 lookups)` when the turn looked more than once. */
export function memoryLookupText(lookups: number): string {
  return lookups > 1 ? `${MEMORY_LOOKUP_TEXT} (${lookups} lookups)` : MEMORY_LOOKUP_TEXT;
}

/**
 * The time a turn's line shows at: that of its first lookup, kept after what the person wrote and
 * not after what the agent answered in that turn. A conversation read back from its provider dates
 * an answer by when its message was sent, which is before any lookup. The line would then have a
 * place by its turn and another by its time, and with a message queued meanwhile between the two
 * no order would satisfy both: the line could end up under another turn.
 */
export function memoryLookupTime(
  turnId: string,
  firstAt: number,
  messages: readonly ConversationMessage[],
): number {
  let after = Number.NEGATIVE_INFINITY;
  let before = Number.POSITIVE_INFINITY;
  for (const message of messages) {
    if (message.turnId !== turnId) continue;
    const at = Date.parse(message.createdAt);
    if (Number.isNaN(at)) continue;
    const comesFirst =
      message.author === "user" ||
      message.exchange?.direction === "incoming" ||
      message.itemType === "commentary";
    if (comesFirst) after = Math.max(after, at);
    else if (message.author === "assistant") before = Math.min(before, at);
  }
  return Math.min(before, Math.max(after, firstAt));
}

/**
 * The line of a turn that made `lookups` memory lookups, the first of them at `firstAt` (epoch
 * milliseconds). Null when the turn made none or the time is not one: then there is no line.
 *
 * It carries the turn's id and is nobody's message, so within its turn it sorts after what the
 * person wrote and before what the agent answered, whatever the times (see
 * sortConversationMessages); against the rest of the conversation it sorts by its time.
 */
export function memoryLookupMessage(
  turnId: string,
  lookups: number,
  firstAt: number,
): ConversationMessage | null {
  if (typeof turnId !== "string" || !turnId) return null;
  if (typeof lookups !== "number" || !Number.isFinite(lookups) || lookups < 1) return null;
  const at = new Date(firstAt);
  if (typeof firstAt !== "number" || Number.isNaN(at.getTime())) return null;
  return {
    id: memoryLookupMessageId(turnId),
    turnId,
    author: "system",
    source: "system",
    itemType: MEMORY_LOOKUP_ITEM_TYPE,
    text: memoryLookupText(Math.trunc(lookups)),
    createdAt: at.toISOString(),
    status: "completed",
  };
}
