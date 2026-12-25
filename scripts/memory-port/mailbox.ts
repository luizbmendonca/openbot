import { type DeliveryContext, MailboxStore } from "../../src/backend/mailbox-store";
import type { QueuedMessageReceipt } from "../../src/shared/ipc";

/** How far the scenario's time was ahead of the computer's when each message was sent. */
export type SentAhead = Map<string, number>;

/**
 * Bastion's queue, for a scenario whose clock is ahead of the computer's.
 *
 * The queue dates a message with the computer's clock and the memory of a job is dated with the
 * scenario's. The memory asks whether a message was sent before the job ended. In a scenario of next
 * year that would be true of every message, and no correction would count as one. A scenario of the
 * past has no such problem.
 *
 * Only the memory gets the scenario's date. The conversation keeps the computer's, as in every arm:
 * it is put in order by them, the answers' included.
 */
export class ScenarioMailbox extends MailboxStore {
  readonly #now: () => number;
  readonly #ahead: SentAhead;
  /** The message given out last for each agent, as the service holds it. */
  readonly #given = new Map<string, DeliveryContext["delivery"]>();

  constructor(userData: string, sharedRoot: string, now: () => number, ahead: SentAhead) {
    super(userData, sharedRoot);
    this.#now = now;
    this.#ahead = ahead;
  }

  override async enqueue(
    input: Parameters<MailboxStore["enqueue"]>[0],
  ): Promise<QueuedMessageReceipt> {
    const ahead = this.#now() - Date.now();
    const receipt = await super.enqueue(input);
    if (ahead > 0) this.#ahead.set(receipt.messageId, ahead);
    return receipt;
  }

  override nextQueued(botId: string): DeliveryContext | null {
    const next = super.nextQueued(botId);
    if (next) this.#given.set(botId, next.delivery);
    return next;
  }

  /**
   * The service asks this as it hands the message to the memory, once the conversation has it: from
   * here on the message it holds has the scenario's date.
   */
  override idempotencyKeyFor(messageId: string): string | null {
    for (const delivery of this.#given.values()) {
      const ahead = this.#ahead.get(messageId);
      if (delivery.messageId !== messageId || !ahead) continue;
      delivery.createdAt = new Date(Date.parse(delivery.createdAt) + ahead).toISOString();
      this.#given.delete(delivery.recipientBotId);
    }
    return super.idempotencyKeyFor(messageId);
  }
}
