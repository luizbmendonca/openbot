import type { QueueDelivery } from "../shared/ipc";
import type { ResearchBoard } from "../shared/research";
import type { Occurrence, RoutineBoard } from "../shared/routines";
import { routineSourceKey, runInputKey, type WorkflowRunInput } from "../shared/workflows";
import type { TurnResult } from "./agent-service";
import type { WorkflowService } from "./workflow-service";

/** What the observer reads from the agents: existence and the final reply of a finished turn. */
export interface WorkflowObserverAgents {
  botExists(botId: string): boolean;
  turnReply(botId: string, turnId: string): Promise<{ messageId: string; text: string } | null>;
}

export interface WorkflowObserverPorts {
  workflows: Pick<WorkflowService, "openRuns" | "settleInput" | "waitingRuns">;
  routines: { board(): RoutineBoard };
  mailbox: {
    findByIdempotencyKey(key: string): string | null;
    deliveryForMessage(messageId: string): QueueDelivery | null;
  };
  agents: WorkflowObserverAgents;
  /** Delegated research, to know a routine turn handed its work over; null when it is off. */
  research: { board(): ResearchBoard } | null;
  log?: (message: string) => void;
}

export const TRIGGER_AGAIN = "You: trigger the routine again. Its next reply starts a new run.";
export const INPUT_NO_REPLY = "The routine's agent or thread finished without a reply.";
export const INPUT_AGENT_DELETED = "The routine's agent or thread was deleted before it replied.";
export const INPUT_ENDED: Record<Exclude<TurnResult["terminal"], "completed">, string> = {
  failed: "The routine's turn failed.",
  interrupted: "The routine's turn was interrupted.",
  cancelled: "The routine's request was cancelled before it was answered.",
};
export const INPUT_DELIVERY_GONE =
  "The routine's request is no longer in its queue, so its reply can no longer be read.";
export const INPUT_RESEARCH =
  "The routine's agent or thread delegated a research in this turn, so its reply is not the result yet.";
export const INPUT_RESEARCH_WHO =
  "You: read the research result in that conversation. This run does not continue.";
const AGENT_DELETED_WHO =
  "You: choose another agent or thread for the routine and trigger it again.";

/**
 * Watches routines for the workflows: an occurrence delivered to its agent opens one run per
 * workflow observing that routine, and the end of that agent's turn settles the run's input. It
 * only observes: it never triggers a routine and changes nothing of the routine, its conversation
 * or its e-mail. The turn may end before the occurrence is recorded as delivered, or while the app
 * is closing, so a run is opened from whichever is seen first and settled from the mailbox when
 * the turn result was missed. The service keeps one run per workflow and occurrence.
 */
export class WorkflowObserver {
  readonly #ports: WorkflowObserverPorts;
  readonly #log: (message: string) => void;
  readonly #inFlight = new Set<Promise<unknown>>();

  constructor(ports: WorkflowObserverPorts) {
    this.#ports = ports;
    this.#log = ports.log ?? ((message) => console.error(message));
  }

  /** RoutinePort.onDelivered: opens the runs and settles them if the turn already ended. */
  async handleDelivered(occurrence: Occurrence): Promise<void> {
    await this.#run(async () => {
      await this.#open(occurrence);
      await this.#resolveFromMailbox(routineSourceKey(occurrence.routineId, occurrence.id));
    });
  }

  /** AgentService turn result listener: settles the runs of a routine delivery. */
  async handleTurnResult(result: TurnResult): Promise<void> {
    const key = result.idempotencyKey;
    if (!key?.startsWith("routine.")) return;
    await this.#run(async () => {
      // The turn may have ended before onDelivered opened the runs.
      const occurrence = this.#occurrenceForKey(key);
      if (occurrence) await this.#open(occurrence);
      await this.#settle(key, result.botId, result.terminal, result.turnId, {
        text: result.text,
        replyMessageId: result.replyMessageId,
      });
    });
  }

  /**
   * After a restart: opens the runs missing for delivered occurrences (only those a workflow was
   * already observing), and settles the runs waiting for a turn that ended meanwhile.
   */
  async sweep(): Promise<void> {
    await this.#run(async () => {
      const board = this.#ports.routines.board();
      for (const occurrence of board.occurrences) {
        if (occurrence.state !== "delivered") continue;
        await this.#guard(() => this.#open(occurrence, board));
      }
      const keys = new Set(this.#waitingInputs().flatMap((input) => runInputKey(input) ?? []));
      // Here a delivery that is gone is final: nothing will ever tell how its turn ended.
      for (const key of keys) await this.#guard(() => this.#resolveFromMailbox(key, true));
    });
  }

  /** Agents changed: a run waiting for the reply of a deleted agent can no longer get one. */
  ownersChanged(): void {
    const orphans = this.#waitingInputs().filter(
      (input) => !this.#ports.agents.botExists(input.botId),
    );
    if (!orphans.length) return;
    void this.#run(async () => {
      for (const key of new Set(orphans.flatMap((input) => runInputKey(input) ?? []))) {
        await this.#guard(() => this.#agentDeleted(key));
      }
    });
  }

  /** Settles every task started so far (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.#inFlight.size) await Promise.allSettled([...this.#inFlight]);
  }

  async #open(
    occurrence: Occurrence,
    board: RoutineBoard = this.#ports.routines.board(),
  ): Promise<void> {
    const routine = board.routines.find((candidate) => candidate.id === occurrence.routineId);
    // A deleted routine opens nothing; the workflow that used it asks for review.
    if (!routine) return;
    const messageId =
      occurrence.messageId ??
      this.#ports.mailbox.findByIdempotencyKey(
        routineSourceKey(occurrence.routineId, occurrence.id),
      );
    const delivery = messageId ? this.#ports.mailbox.deliveryForMessage(messageId) : null;
    await this.#ports.workflows.openRuns({
      deliveredAt: delivery?.createdAt ?? null,
      routineId: occurrence.routineId,
      routineName: routine.name,
      occurrenceId: occurrence.id,
      identity: occurrence.identity,
      trigger: occurrence.trigger,
      botId: occurrence.botId,
      createdAt: occurrence.createdAt,
    });
  }

  /** Every run input still waiting for its routine's reply. */
  #waitingInputs(): WorkflowRunInput[] {
    return this.#ports.workflows
      .waitingRuns()
      .flatMap((run) => run.inputs.filter((input) => input.state === "waiting"));
  }

  /** The run inputs waiting for the reply of this occurrence (routine.<routineId>.<occurrenceId>). */
  #waiting(key: string): WorkflowRunInput[] {
    return this.#waitingInputs().filter((input) => runInputKey(input) === key);
  }

  /** Reads how the routine's mailbox delivery ended, for runs whose turn result was missed. */
  async #resolveFromMailbox(key: string, goneIsFinal = false): Promise<void> {
    const [input] = this.#waiting(key);
    if (!input) return;
    const { mailbox, agents } = this.#ports;
    const messageId = mailbox.findByIdempotencyKey(key);
    const delivery = messageId ? mailbox.deliveryForMessage(messageId) : null;
    if (!delivery) {
      // Deliveries are removed with their agent.
      if (!agents.botExists(input.botId)) await this.#agentDeleted(key);
      else if (goneIsFinal) {
        // The agent exists but its queue no longer holds the request: the run would wait forever.
        await this.#ports.workflows.settleInput(key, {
          state: "failed",
          reason: INPUT_DELIVERY_GONE,
          whoActs: TRIGGER_AGAIN,
        });
      }
      // Otherwise the delivery is being recorded and its result is still to come.
      return;
    }
    if (
      delivery.status === "completed" ||
      delivery.status === "failed" ||
      delivery.status === "interrupted" ||
      delivery.status === "cancelled"
    ) {
      await this.#settle(key, delivery.recipientBotId, delivery.status, delivery.turnId, null);
    }
  }

  async #agentDeleted(key: string): Promise<void> {
    await this.#ports.workflows.settleInput(key, {
      state: "failed",
      reason: INPUT_AGENT_DELETED,
      whoActs: AGENT_DELETED_WHO,
    });
  }

  async #settle(
    key: string,
    botId: string,
    terminal: TurnResult["terminal"],
    turnId: string | null,
    observed: { text: string | null; replyMessageId: string | null } | null,
  ): Promise<void> {
    const { workflows, agents } = this.#ports;
    if (!this.#waiting(key).length) return;
    if (terminal !== "completed") {
      // Deleting an agent or thread first ends its requests: the deletion is the reason.
      if (!agents.botExists(botId)) return await this.#agentDeleted(key);
      await workflows.settleInput(key, {
        state: "failed",
        reason: INPUT_ENDED[terminal],
        whoActs: TRIGGER_AGAIN,
        turnId,
      });
      return;
    }
    if (turnId && this.#delegatedResearch(botId, turnId)) {
      // The reply of such a turn only says the research started: the step never receives it.
      await workflows.settleInput(key, {
        state: "needs-review",
        reason: INPUT_RESEARCH,
        whoActs: INPUT_RESEARCH_WHO,
        turnId,
      });
      return;
    }
    // The reply is the one of this turn, never "the last message of the conversation".
    let reply: { messageId: string; text: string } | null = null;
    if (observed?.text?.trim() && observed.replyMessageId) {
      reply = { messageId: observed.replyMessageId, text: observed.text };
    } else if (turnId) {
      reply = await agents.turnReply(botId, turnId);
    }
    if (!reply?.text.trim()) {
      await workflows.settleInput(key, {
        state: "failed",
        reason: INPUT_NO_REPLY,
        whoActs: TRIGGER_AGAIN,
        turnId,
      });
      return;
    }
    await workflows.settleInput(key, {
      state: "completed",
      text: reply.text,
      replyMessageId: reply.messageId,
      turnId,
    });
  }

  #delegatedResearch(botId: string, turnId: string): boolean {
    return (
      this.#ports.research
        ?.board()
        .runs.some((run) => run.botId === botId && run.originTurnId === turnId) ?? false
    );
  }

  #occurrenceForKey(key: string): Occurrence | null {
    return (
      this.#ports.routines
        .board()
        .occurrences.find(
          (candidate) => routineSourceKey(candidate.routineId, candidate.id) === key,
        ) ?? null
    );
  }

  /** One failing run never stops the others. */
  async #guard(task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      this.#log(
        `Workflow run update failed: ${error instanceof Error ? error.message : String(error)}`,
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
