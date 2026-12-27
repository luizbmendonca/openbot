import type { EmailSend } from "../shared/email";
import type { QueueDelivery } from "../shared/ipc";
import type { Occurrence, RoutineBoard } from "../shared/routines";
import type { TurnResult } from "./agent-service";
import { type PublicationService, routineSendKey } from "./publication-service";

/** What the bridge reads from the agents: existence and the final reply of a finished turn. */
export interface RoutineEmailAgents {
  botExists(botId: string): boolean;
  turnReply(botId: string, turnId: string): Promise<{ messageId: string; text: string } | null>;
}

export interface RoutineEmailPorts {
  publication: Pick<
    PublicationService,
    "board" | "sendByKey" | "createRoutineSend" | "replyReady" | "cancel"
  >;
  routines: { board(): RoutineBoard };
  mailbox: {
    findByIdempotencyKey(key: string): string | null;
    deliveryForMessage(messageId: string): QueueDelivery | null;
  };
  agents: RoutineEmailAgents;
  log?: (message: string) => void;
}

const ROUTINE_DELETED = "The routine was deleted before the agent replied; nothing was sent.";
const AGENT_DELETED =
  "The routine's agent or thread was deleted before it replied; nothing was sent.";
const NO_REPLY = "The agent finished without a reply to send; nothing was sent.";
const ENDED: Record<Exclude<TurnResult["terminal"], "completed">, string> = {
  failed: "The agent's turn failed; nothing was sent.",
  interrupted: "The agent's turn was interrupted; nothing was sent.",
  cancelled: "The request was cancelled before it was answered; nothing was sent.",
};

/**
 * Emails a routine's result: an occurrence with emailResult gets one send, keyed like its mailbox
 * delivery, that waits for the agent's final reply for that trigger. The turn may end before the
 * occurrence is recorded as delivered, or while the app is closed, so the send is created from
 * whichever is seen first and resolved from the mailbox when the result was missed. Every path
 * goes through PublicationService's idempotent states, so nothing is ever sent twice.
 */
export class RoutineEmailBridge {
  readonly #ports: RoutineEmailPorts;
  readonly #log: (message: string) => void;
  readonly #inFlight = new Set<Promise<unknown>>();

  constructor(ports: RoutineEmailPorts) {
    this.#ports = ports;
    this.#log = ports.log ?? ((message) => console.error(message));
  }

  /** RoutinePort.onDelivered: creates the send and resolves it if the turn already ended. */
  async handleDelivered(occurrence: Occurrence): Promise<void> {
    if (!occurrence.emailResult) return;
    await this.#run(async () => {
      const send = await this.#ensureSend(occurrence, occurrence.messageId);
      if (send) await this.#resolveFromMailbox(send);
    });
  }

  /** AgentService turn result listener: settles the send of a routine delivery. */
  async handleTurnResult(result: TurnResult): Promise<void> {
    const key = result.idempotencyKey;
    if (!key?.startsWith("routine.")) return;
    await this.#run(async () => {
      let send = this.#ports.publication.sendByKey(key);
      if (!send) {
        // The turn ended before onDelivered created the send.
        const occurrence = this.#occurrenceForKey(key);
        if (!occurrence?.emailResult) return;
        send = await this.#ensureSend(occurrence, result.mailboxMessageId);
        if (!send) return;
      }
      await this.#settle(send, result.terminal, result.turnId, {
        text: result.text,
        replyMessageId: result.replyMessageId,
      });
    });
  }

  /**
   * After a restart: creates the sends missing for delivered occurrences, cancels the ones whose
   * routine or agent is gone, and resolves what waits for a reply that already came.
   */
  async sweep(): Promise<void> {
    await this.#run(async () => {
      const { occurrences } = this.#ports.routines.board();
      for (const occurrence of occurrences) {
        if (!occurrence.emailResult || occurrence.state !== "delivered") continue;
        if (this.#ports.publication.sendByKey(sendKeyOf(occurrence))) continue;
        await this.#guard(() => this.#ensureSend(occurrence, occurrence.messageId));
      }
      await this.#cancelOrphans();
      for (const send of this.#waitingForReply()) {
        await this.#guard(() => this.#resolveFromMailbox(send));
      }
    });
  }

  /** Routines or agents changed: a send waiting for a reply that can no longer come is cancelled. */
  ownersChanged(): void {
    if (!this.#waitingForReply().length) return;
    void this.#run(() => this.#cancelOrphans());
  }

  /** Settles every task started so far (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.#inFlight.size) await Promise.allSettled([...this.#inFlight]);
  }

  async #ensureSend(
    occurrence: Occurrence,
    mailboxMessageId: string | null,
  ): Promise<EmailSend | null> {
    const existing = this.#ports.publication.sendByKey(sendKeyOf(occurrence));
    if (existing) return existing;
    const routine = this.#ports.routines
      .board()
      .routines.find((candidate) => candidate.id === occurrence.routineId);
    // A deleted routine sends nothing; its occurrence keeps its own state.
    if (!routine) return null;
    return await this.#ports.publication.createRoutineSend({
      routineId: occurrence.routineId,
      routineName: routine.name,
      occurrenceId: occurrence.id,
      trigger: occurrence.trigger,
      identity: occurrence.identity,
      botId: occurrence.botId,
      mailboxMessageId,
    });
  }

  /** Reads how the routine's mailbox delivery ended, for a send whose turn result was missed. */
  async #resolveFromMailbox(send: EmailSend): Promise<void> {
    if (!isWaitingForReply(send)) return;
    const { mailbox, agents } = this.#ports;
    const messageId = send.mailboxMessageId ?? mailbox.findByIdempotencyKey(send.key);
    const delivery = messageId ? mailbox.deliveryForMessage(messageId) : null;
    if (!delivery) {
      // Deliveries are removed with their agent; otherwise the result is still to come.
      if (!agents.botExists(send.botId))
        await this.#ports.publication.cancel(send.key, AGENT_DELETED, "reply");
      return;
    }
    if (
      delivery.status === "completed" ||
      delivery.status === "failed" ||
      delivery.status === "interrupted" ||
      delivery.status === "cancelled"
    ) {
      await this.#settle(send, delivery.status, delivery.turnId, null);
    }
  }

  async #settle(
    send: EmailSend,
    terminal: TurnResult["terminal"],
    turnId: string | null,
    observed: { text: string | null; replyMessageId: string | null } | null,
  ): Promise<void> {
    const { publication, agents } = this.#ports;
    if (!isWaitingForReply(send)) return;
    if (terminal !== "completed") {
      // Deleting an agent or thread first ends its requests: the deletion is the reason.
      const reason = agents.botExists(send.botId) ? ENDED[terminal] : AGENT_DELETED;
      await publication.cancel(send.key, reason, "reply");
      return;
    }
    let reply: { messageId: string; text: string } | null = null;
    if (observed?.text && observed.replyMessageId) {
      reply = { messageId: observed.replyMessageId, text: observed.text };
    } else if (turnId) {
      reply = await agents.turnReply(send.botId, turnId);
    }
    if (!reply) {
      await publication.cancel(send.key, NO_REPLY, "reply");
      return;
    }
    await publication.replyReady(send.key, { replyMessageId: reply.messageId, text: reply.text });
  }

  async #cancelOrphans(): Promise<void> {
    const { routines } = this.#ports.routines.board();
    for (const send of this.#waitingForReply()) {
      if (send.source.kind !== "routine") continue;
      const routineId = send.source.routineId;
      const routine = routines.find((candidate) => candidate.id === routineId);
      const reason = !routine
        ? ROUTINE_DELETED
        : !this.#ports.agents.botExists(send.botId)
          ? AGENT_DELETED
          : null;
      if (reason)
        await this.#guard(() => this.#ports.publication.cancel(send.key, reason, "reply"));
    }
  }

  #waitingForReply(): EmailSend[] {
    return this.#ports.publication
      .board()
      .sends.filter((send) => send.kind === "routine" && isWaitingForReply(send));
  }

  #occurrenceForKey(key: string): Occurrence | null {
    return (
      this.#ports.routines.board().occurrences.find((candidate) => sendKeyOf(candidate) === key) ??
      null
    );
  }

  /** One failing send never stops the others. */
  async #guard(task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      this.#log(
        `Routine email send failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async #run(task: () => Promise<void>): Promise<void> {
    const run = this.#guard(task);
    this.#inFlight.add(run);
    try {
      await run;
    } finally {
      this.#inFlight.delete(run);
    }
  }
}

function sendKeyOf(occurrence: Occurrence): string {
  return routineSendKey(occurrence.routineId, occurrence.id);
}

function isWaitingForReply(send: EmailSend): boolean {
  return send.state === "waiting" && send.waitingFor === "reply";
}
