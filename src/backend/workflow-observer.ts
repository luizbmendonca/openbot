import type { QueueDelivery } from "../shared/ipc";
import {
  hasResearchContent,
  type ResearchBoard,
  type ResearchRun,
  researchCarryTexts,
} from "../shared/research";
import type { Occurrence, RoutineBoard } from "../shared/routines";
import {
  RESEARCH_INPUT_PARTIAL_WHO,
  RESEARCH_INPUT_WHO,
  RESEARCH_STOPPED,
  researchAnswerReason,
  routineSourceKey,
  runInputKey,
  type WorkflowResearchLink,
  type WorkflowRunInput,
} from "../shared/workflows";
import type { TurnResult } from "./agent-service";
import { researchIdempotencyKey } from "./research-service";
import type { WorkflowService } from "./workflow-service";

/** What the observer reads from the agents: existence and the final reply of a finished turn. */
export interface WorkflowObserverAgents {
  botExists(botId: string): boolean;
  turnReply(botId: string, turnId: string): Promise<{ messageId: string; text: string } | null>;
}

export interface WorkflowObserverPorts {
  workflows: Pick<WorkflowService, "openRuns" | "settleInput" | "linkResearch" | "waitingRuns">;
  routines: { board(): RoutineBoard };
  mailbox: {
    findByIdempotencyKey(key: string): string | null;
    deliveryForMessage(messageId: string): QueueDelivery | null;
  };
  agents: WorkflowObserverAgents;
  /** Delegated research, which a routine turn may hand its work over to; null when it is off. */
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
const AGENT_DELETED_WHO =
  "You: choose another agent or thread for the routine and trigger it again.";

/** A turn of the agent's queue; `hint` when its end was just observed. */
interface ObservedTurn {
  status: QueueDelivery["status"];
  turnId: string | null;
  hint: TurnResult | null;
}

type ResearchAnswer = NonNullable<WorkflowResearchLink["answer"]>;

/** A research a run depends on, with its record on the board; null when that is gone. */
interface LinkedResearch {
  link: WorkflowResearchLink;
  run: ResearchRun | null;
}

const withoutRun = ({ link }: LinkedResearch): WorkflowResearchLink => link;

function isEnded(status: QueueDelivery["status"]): status is TurnResult["terminal"] {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "cancelled"
  );
}

/**
 * Watches routines for the workflows: an occurrence delivered to its agent opens one run per
 * workflow observing that routine, and the end of that agent's turn settles the run's input. It
 * only observes: it never triggers a routine and changes nothing of the routine, its conversation
 * or its e-mail. The turn may end before the occurrence is recorded as delivered, or while the app
 * is closing, so a run is opened from whichever is seen first and settled from the mailbox when
 * the turn result was missed. A turn that delegated a research is not the reply yet: the input
 * waits for the research and for the agent's turn with its result (delivery research.<runId>).
 * The service keeps one run per workflow and occurrence.
 */
export class WorkflowObserver {
  readonly #ports: WorkflowObserverPorts;
  readonly #log: (message: string) => void;
  readonly #inFlight = new Set<Promise<unknown>>();
  /** Per occurrence: the last reconcile asked for, which the next one waits for. */
  readonly #queues = new Map<string, Promise<void>>();

  constructor(ports: WorkflowObserverPorts) {
    this.#ports = ports;
    this.#log = ports.log ?? ((message) => console.error(message));
  }

  /** RoutinePort.onDelivered: opens the runs and settles them if the turn already ended. */
  async handleDelivered(occurrence: Occurrence): Promise<void> {
    await this.#run(async () => {
      await this.#open(occurrence);
      await this.#reconcile(routineSourceKey(occurrence.routineId, occurrence.id));
    });
  }

  /**
   * AgentService turn result listener: settles the runs of a routine delivery, or those waiting
   * for the research whose result this turn received.
   */
  async handleTurnResult(result: TurnResult): Promise<void> {
    const key = result.idempotencyKey;
    if (key?.startsWith("research.")) {
      await this.#reconcileKeys((input) => input.botId === result.botId, result);
      return;
    }
    if (!key?.startsWith("routine.")) return;
    await this.#run(async () => {
      // The turn may have ended before onDelivered opened the runs.
      const occurrence = this.#occurrenceForKey(key);
      if (occurrence) await this.#open(occurrence);
      await this.#reconcile(key, result);
    });
  }

  /**
   * ResearchService.onChanged: a research started, ended or was delivered. Looks again only at the
   * inputs whose researches are not as recorded: a research tells of every page it reads.
   */
  async researchChanged(board: ResearchBoard): Promise<void> {
    await this.#reconcileKeys((input) => {
      const key = runInputKey(input);
      if (!key) return false;
      const recorded = new Map((input.research ?? []).map((link) => [link.runId, link.status]));
      return this.#linked(key, board, null).some(
        ({ link }) => recorded.get(link.runId) !== link.status,
      );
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
      for (const key of keys) await this.#guard(() => this.#reconcile(key, null, true));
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

  /** Looks again at every waiting input that `matches`; one failing never stops the others. */
  async #reconcileKeys(
    matches: (input: WorkflowRunInput) => boolean,
    hint: TurnResult | null = null,
  ): Promise<void> {
    const keys = new Set(
      this.#waitingInputs()
        .filter(matches)
        .flatMap((input) => runInputKey(input) ?? []),
    );
    if (!keys.size) return;
    await this.#run(async () => {
      for (const key of keys) await this.#guard(() => this.#reconcile(key, hint));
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

  /**
   * Works out where the inputs waiting for this occurrence stand and records it. The queue, the
   * research board and the stored links are read again each time, whatever event asked: events
   * lost, repeated or out of order change nothing. One at a time per occurrence. `hint` is a turn
   * result just observed, which the queue or the conversation may not show yet.
   */
  #reconcile(key: string, hint: TurnResult | null = null, goneIsFinal = false): Promise<void> {
    const previous = this.#queues.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.#reconcileNow(key, hint, goneIsFinal));
    this.#queues.set(key, next);
    const clear = () => {
      if (this.#queues.get(key) === next) this.#queues.delete(key);
    };
    next.then(clear, clear);
    return next;
  }

  async #reconcileNow(key: string, hint: TurnResult | null, goneIsFinal: boolean): Promise<void> {
    const [input] = this.#waiting(key);
    if (!input) return;
    const { workflows, agents } = this.#ports;
    const origin = this.#turnOf(key, hint);
    if (!origin) {
      // Deliveries are removed with their agent.
      if (!agents.botExists(input.botId)) await this.#agentDeleted(key);
      else if (goneIsFinal) {
        // The agent exists but its queue no longer holds the request: the run would wait forever.
        await workflows.settleInput(key, {
          state: "failed",
          reason: INPUT_DELIVERY_GONE,
          whoActs: TRIGGER_AGAIN,
        });
      }
      // Otherwise the delivery is being recorded and its result is still to come.
      return;
    }
    const { turnId } = origin;
    const board = this.#ports.research?.board() ?? null;
    const linked = this.#linked(key, board, hint);
    if (!isEnded(origin.status)) {
      if (linked.length) await workflows.linkResearch(key, linked.map(withoutRun));
      return;
    }
    // Deleting an agent or thread first ends its requests: the deletion is the reason.
    if ((origin.status !== "completed" || linked.length) && !agents.botExists(input.botId)) {
      await this.#agentDeleted(key);
      return;
    }
    if (origin.status !== "completed") {
      await workflows.settleInput(key, {
        state: "failed",
        reason: INPUT_ENDED[origin.status],
        whoActs: TRIGGER_AGAIN,
        turnId,
        ...(linked.length ? { research: linked.map(withoutRun) } : {}),
      });
      return;
    }
    if (linked.length) {
      // The reply of a turn that delegated only says the research started: the step never gets it.
      await this.#settleResearch(key, input.botId, turnId, linked, board, hint);
      return;
    }
    const reply = await this.#replyOf(input.botId, turnId, origin.hint);
    if (!reply) {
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

  /** The queue's turn for a message key, or how it ended when that was just observed. */
  #turnOf(key: string, hint: TurnResult | null): ObservedTurn | null {
    if (hint?.idempotencyKey === key) return { status: hint.terminal, turnId: hint.turnId, hint };
    const { mailbox } = this.#ports;
    const messageId = mailbox.findByIdempotencyKey(key);
    const delivery = messageId ? mailbox.deliveryForMessage(messageId) : null;
    return delivery ? { status: delivery.status, turnId: delivery.turnId, hint: null } : null;
  }

  /**
   * The researches the reply of an occurrence depends on, oldest first: those delegated in the
   * routine's turn, those delegated in the turn that received one of them, and those already
   * recorded. A recorded one that is no longer on the board can never end: it was interrupted.
   */
  #linked(key: string, board: ResearchBoard | null, hint: TurnResult | null): LinkedResearch[] {
    const inputs = this.#waiting(key);
    const stored = new Map(
      inputs.flatMap((input) => (input.research ?? []).map((link) => [link.runId, link] as const)),
    );
    // A step's research goes back to the step, never to this conversation.
    const candidates = (board?.runs ?? []).filter(
      (run) => run.botId === inputs[0]?.botId && !run.originStepSessionId,
    );
    const found = new Map<string, ResearchRun>();
    const turns = new Set<string>();
    const addTurn = (turnKey: string) => {
      const turnId = this.#turnOf(turnKey, hint)?.turnId;
      if (turnId) turns.add(turnId);
    };
    addTurn(key);
    for (let grew = true; grew; ) {
      grew = false;
      for (const run of candidates) {
        if (found.has(run.id)) continue;
        if (!stored.has(run.id) && !(run.originTurnId && turns.has(run.originTurnId))) continue;
        found.set(run.id, run);
        addTurn(researchIdempotencyKey(run.id));
        grew = true;
      }
    }
    return [
      ...[...stored.values()]
        .filter((link) => !found.has(link.runId))
        .map((link) => ({ link: { ...link, status: "interrupted" as const }, run: null })),
      ...[...found.values()]
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
        .map((run) => {
          const answer = stored.get(run.id)?.answer;
          return {
            link: {
              runId: run.id,
              question: run.question,
              status: run.status,
              ...(answer ? { answer } : {}),
            },
            run,
          };
        }),
    ];
  }

  /**
   * The routine's turn delegated: the input is ready once every research ended and the agent
   * answered with each result. The worst of them decides: cancelled, interrupted, an answer that
   * never came, partial, completed.
   */
  async #settleResearch(
    key: string,
    botId: string,
    turnId: string | null,
    linked: LinkedResearch[],
    board: ResearchBoard | null,
    hint: TurnResult | null,
  ): Promise<void> {
    const { workflows } = this.#ports;
    const delegatingTurns = new Set(linked.flatMap(({ run }) => run?.originTurnId ?? []));
    for (const { link, run } of linked) {
      const answer = run && (await this.#answerOf(botId, run, delegatingTurns, link.answer, hint));
      if (answer) link.answer = answer;
    }
    const links = linked.map(withoutRun);
    const has = (status: ResearchRun["status"]) => links.some((link) => link.status === status);
    const fail = (reason: string) =>
      workflows.settleInput(key, {
        state: "failed",
        reason,
        whoActs: RESEARCH_INPUT_WHO,
        turnId,
        research: links,
      });
    if (!has("running")) {
      // Nothing is delivered for these: there is no answer to wait for.
      if (has("cancelled")) return await fail(RESEARCH_STOPPED.cancelled);
      if (has("interrupted")) return await fail(RESEARCH_STOPPED.interrupted);
    }
    if (has("running") || links.some((link) => !link.answer)) {
      await workflows.linkResearch(key, links);
      return;
    }
    for (const state of ["cancelled", "interrupted", "failed", "no-reply", "gone"] as const) {
      if (links.some((link) => link.answer?.state === state)) {
        return await fail(researchAnswerReason(state));
      }
    }
    const runs = linked.flatMap(({ run }) => run ?? []);
    if (has("partial") && !runs.some(hasResearchContent)) return await fail(RESEARCH_STOPPED.empty);
    const answers = links.flatMap(({ answer }) =>
      answer?.state === "completed" && answer.text ? [answer] : [],
    );
    const results = researchCarryTexts(runs, board?.revocations[botId] ?? []);
    links.forEach((link, index) => {
      link.result = results[index];
    });
    const settled = {
      text: answers.map((answer) => answer.text).join("\n\n"),
      replyMessageId: answers.at(-1)?.messageId ?? "",
      turnId,
      research: links,
    };
    await workflows.settleInput(
      key,
      has("partial")
        ? {
            ...settled,
            state: "needs-review",
            reason: RESEARCH_STOPPED.partial,
            whoActs: RESEARCH_INPUT_PARTIAL_WHO,
          }
        : { ...settled, state: "completed" },
    );
  }

  /** How the agent's turn with a research's result ended; what was known when it did not yet. */
  async #answerOf(
    botId: string,
    run: ResearchRun,
    delegatingTurns: ReadonlySet<string>,
    known: ResearchAnswer | undefined,
    hint: TurnResult | null,
  ): Promise<ResearchAnswer | undefined> {
    if (run.status !== "completed" && run.status !== "partial") return known;
    const turn = this.#turnOf(researchIdempotencyKey(run.id), hint);
    if (!turn) {
      // Not in the agent's queue yet: the delivery is on its way, or is tried again on start.
      return known ?? (run.deliveredMessageId === null ? undefined : { state: "gone" });
    }
    if (!isEnded(turn.status)) return known;
    const turnId = turn.turnId ?? undefined;
    const ended = { ...(turnId ? { turnId } : {}) };
    if (turn.status !== "completed") return { state: turn.status, ...ended };
    if (turnId && delegatingTurns.has(turnId)) return { state: "delegated", ...ended };
    if (known?.state === "completed") return known;
    const reply = await this.#replyOf(botId, turn.turnId, turn.hint);
    return reply
      ? { state: "completed", ...ended, messageId: reply.messageId, text: reply.text }
      : { state: "no-reply", ...ended };
  }

  /** The reply of this very turn, never "the last message of the conversation". */
  async #replyOf(
    botId: string,
    turnId: string | null,
    hint: TurnResult | null,
  ): Promise<{ messageId: string; text: string } | null> {
    if (hint?.text?.trim() && hint.replyMessageId) {
      return { messageId: hint.replyMessageId, text: hint.text };
    }
    const reply = turnId ? await this.#ports.agents.turnReply(botId, turnId) : null;
    return reply?.text.trim() ? reply : null;
  }

  async #agentDeleted(key: string): Promise<void> {
    await this.#ports.workflows.settleInput(key, {
      state: "failed",
      reason: INPUT_AGENT_DELETED,
      whoActs: AGENT_DELETED_WHO,
    });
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
