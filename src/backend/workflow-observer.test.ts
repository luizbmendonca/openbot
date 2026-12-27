// @vitest-environment node

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ResearchBoard, ResearchRun } from "../shared/research";
import type { Occurrence, RoutineDraft } from "../shared/routines";
import { roundProgressLabel } from "../shared/workflow-rounds";
import {
  RESEARCH_INPUT_PARTIAL_WHO,
  RESEARCH_INPUT_WHO,
  RESEARCH_STOPPED,
  researchAnswerReason,
  runState,
  runStateLabel,
  type Workflow,
  type WorkflowDefinition,
  type WorkflowRun,
  type WorkflowStepSession,
} from "../shared/workflows";
import type { TurnResult } from "./agent-service";
import { fanOut } from "./fan-out";
import { MailboxStore } from "./mailbox-store";
import { RoutineService } from "./routine-service";
import { RoutineStore } from "./routine-store";
import {
  INPUT_AGENT_DELETED,
  INPUT_DELIVERY_GONE,
  INPUT_ENDED,
  INPUT_NO_REPLY,
  TRIGGER_AGAIN,
  WorkflowObserver,
} from "./workflow-observer";
import { WorkflowService, type WorkflowStepOutcome } from "./workflow-service";
import { STEP_RESTART_REASON, WorkflowStore } from "./workflow-store";

const REPLY = "Survey WORKFLOW-SYNTH-7: three suppliers answered.";
const RESEARCH_NOTICE = "Route: temporary helper. The research started; the result comes later.";

let root: string;
let now: number;
let app: App | null = null;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-workflow-observer-"));
  now = Date.parse("2026-12-14T10:00:00.000Z");
});

afterEach(async () => {
  await app?.close();
  app = null;
  await rm(root, { recursive: true, force: true });
});

/** Every read moves the clock: what happens later always has a later time. */
const tick = () => {
  now += 1_000;
  return now;
};

interface Turn {
  messageId: string;
  text: string;
}

/**
 * One app run over the data in `root`: real routine, mailbox and workflow stores and services,
 * a fake agent whose routine turns the test ends by hand, and a fake step runner that records
 * every session it is asked to start.
 */
class App {
  /** The routine's request is no longer in its agent's queue. */
  deliveryGone = false;
  readonly bots = new Set(["chief", "writer"]);
  readonly turns = new Map<string, Turn>();
  readonly mailbox = new MailboxStore(join(root, "user-data"), join(root, "shared"));
  /** The research board; shared with the next app run (see reopen). */
  research: ResearchRun[] = [];
  readonly started: Array<{ session: WorkflowStepSession; prompt: string }> = [];
  routines!: RoutineService;
  workflows!: WorkflowService;
  observer!: WorkflowObserver;
  /** Set to end a turn inside enqueue, before the routine records the delivery. */
  completeOnEnqueue: string | null = null;
  /** Unset to lose onDelivered (a crash between the delivery and the listener). */
  notifyDelivered = true;
  /** What else heard the same events (the routine's own e-mail stands here). */
  readonly other: string[] = [];
  #stepEnded: (sessionId: string, outcome: WorkflowStepOutcome) => void = () => undefined;

  async open(): Promise<this> {
    await this.mailbox.initialize();
    const routineStore = new RoutineStore(join(root, "user-data"));
    await routineStore.load();
    const workflowStore = new WorkflowStore(join(root, "user-data"));
    await workflowStore.load();
    this.routines = new RoutineService(
      routineStore,
      {
        botExists: (botId) => this.bots.has(botId),
        enqueue: async (input) => {
          const receipt = await this.mailbox.enqueue({
            sender: { kind: "user" },
            recipientBotIds: [input.botId],
            text: input.text,
            idempotencyKey: input.idempotencyKey,
          });
          if (this.completeOnEnqueue !== null) {
            await this.finishTurn(receipt.messageId, "completed", this.completeOnEnqueue);
          }
          return { messageId: receipt.messageId };
        },
        findDelivered: (key) => this.mailbox.findByIdempotencyKey(key),
        // As in main: the routine's own consumer first, then the workflows, each guarded.
        onDelivered: fanOut(
          "Routine delivery",
          [
            (occurrence: Occurrence) => {
              this.other.push(`delivered:${occurrence.id}`);
              throw new Error("the other consumer failed");
            },
            (occurrence: Occurrence) =>
              this.notifyDelivered ? this.observer.handleDelivered(occurrence) : undefined,
          ],
          () => undefined,
        ),
      },
      { clock: tick },
    );
    this.workflows = new WorkflowService(
      workflowStore,
      {
        routineExists: (id) => routineStore.state.routines.some((routine) => routine.id === id),
        routineOf: (id) => routineStore.state.routines.find((routine) => routine.id === id) ?? null,
        routines: {
          board: () => this.routines.board(),
          fire: (routineId, requestId) => this.routines.fire(routineId, requestId),
        },
        botExists: (botId) => this.bots.has(botId),
        steps: {
          start: async (input) => {
            this.started.push(input);
            return { threadId: `thread-${input.session.id}` };
          },
          onEnded: (listener) => {
            this.#stepEnded = listener;
          },
          interruptStep: () => undefined,
        },
      },
      { clock: tick },
    );
    this.observer = new WorkflowObserver({
      workflows: this.workflows,
      routines: this.routines,
      mailbox: {
        findByIdempotencyKey: (key) =>
          this.deliveryGone ? null : this.mailbox.findByIdempotencyKey(key),
        deliveryForMessage: (messageId) =>
          this.deliveryGone ? null : this.mailbox.deliveryForMessage(messageId),
      },
      agents: {
        botExists: (botId) => this.bots.has(botId),
        turnReply: async (_botId, turnId) => this.turns.get(turnId) ?? null,
      },
      research: { board: (): ResearchBoard => ({ runs: this.research, revocations: {} }) },
      log: () => undefined,
    });
    await this.routines.start();
    await this.workflows.start();
    await this.observer.sweep();
    await this.settle();
    return this;
  }

  async createRoutine(patch: Partial<RoutineDraft> = {}): Promise<string> {
    const routine = await this.routines.save(null, 0, {
      name: "Supplier survey",
      botId: "chief",
      text: "Survey WORKFLOW-SYNTH-7",
      schedule: null,
      requiresApproval: false,
      emailResult: false,
      ...patch,
    });
    return routine.id;
  }

  async createWorkflow(
    routineId: string,
    patch: Partial<WorkflowDefinition> = {},
    activate = true,
  ): Promise<Workflow> {
    const saved = await this.workflows.save({
      name: "After the survey",
      definition: {
        inputs: [{ kind: "routine-result", routineId }],
        step: { kind: "ask-agent", botId: "writer", request: "Summarize it in three lines." },
        emailResult: false,
        ...patch,
      },
    });
    return activate ? this.workflows.activate(saved.id, saved.revision) : saved;
  }

  /**
   * Moves the clock to `target` a few minutes at a time, ticking the routines and the rounds at
   * each step as the running app does (a bigger jump would read as the computer sleeping).
   */
  async advanceTo(target: number): Promise<void> {
    while (now < target) {
      now = Math.min(now + 4 * 60_000, target);
      await this.routines.tick();
      await this.workflows.tickRounds();
      await this.settle();
    }
  }

  /** The occurrence of a routine for a slot identity, once it exists. */
  slotOccurrence(routineId: string, identity: string): Occurrence {
    const found = this.routines
      .board()
      .occurrences.find((item) => item.routineId === routineId && item.identity === identity);
    if (!found) throw new Error(`No occurrence for ${identity}.`);
    return found;
  }

  async fire(routineId: string): Promise<Occurrence> {
    const occurrence = await this.routines.fire(routineId, randomUUID());
    await this.settle();
    return this.occurrence(occurrence.id);
  }

  occurrence(id: string): Occurrence {
    const stored = this.routines.board().occurrences.find((item) => item.id === id);
    if (!stored) throw new Error("No occurrence.");
    return stored;
  }

  messageOf(occurrence: Occurrence): string {
    const { messageId } = this.occurrence(occurrence.id);
    if (!messageId) throw new Error("The occurrence was not delivered.");
    return messageId;
  }

  /** Runs the routine message's turn to its end in the mailbox; returns the turn result. */
  async finishTurn(
    mailboxMessageId: string,
    terminal: "completed" | "failed" | "interrupted",
    text: string | null = null,
    report = true,
  ): Promise<TurnResult> {
    const delivery = this.mailbox.deliveryForMessage(mailboxMessageId);
    if (!delivery) throw new Error("No delivery.");
    const turnId = `turn-${delivery.id}`;
    await this.mailbox.markStarting(delivery.id);
    await this.mailbox.markRunning(delivery.id, turnId);
    const reply =
      terminal === "completed" && text ? { messageId: `message-${turnId}`, text } : null;
    if (reply) this.turns.set(turnId, reply);
    await this.mailbox.markTerminal(delivery.id, terminal);
    const result: TurnResult = {
      botId: delivery.recipientBotId,
      turnId,
      mailboxMessageId,
      idempotencyKey: this.mailbox.idempotencyKeyFor(mailboxMessageId),
      terminal,
      text: reply?.text ?? null,
      replyMessageId: reply?.messageId ?? null,
    };
    if (report) await this.observer.handleTurnResult(result);
    await this.settle();
    return result;
  }

  async endStep(sessionId: string, outcome: WorkflowStepOutcome): Promise<void> {
    this.#stepEnded(sessionId, outcome);
    await this.settle();
  }

  runs(): WorkflowRun[] {
    return this.workflows.board().runs;
  }

  async settle(): Promise<void> {
    await this.observer.idle();
    await this.workflows.idle();
  }

  async close(): Promise<void> {
    await this.routines.stop();
    await this.settle();
    await this.workflows.stop();
  }
}

async function open(): Promise<App> {
  app = await new App().open();
  return app;
}

async function restart(current: App): Promise<App> {
  await current.close();
  app = null;
  return await open();
}

const PAGE = "https://suppliers.example/prices";

function researchRun(id: string, originTurnId: string, patch: Partial<ResearchRun> = {}) {
  now += 1_000;
  return {
    id,
    botId: "chief",
    question: `Question of ${id}`,
    route: "ephemeral",
    executorBotId: "chief",
    reason: "long",
    provider: "codex",
    model: "m",
    childThreadId: null,
    childTurnId: null,
    originTurnId,
    status: "running",
    pages: [],
    findings: [],
    contradictions: [],
    pending: [],
    deliveredMessageId: null,
    createdAt: new Date(now).toISOString(),
    ...patch,
  } satisfies ResearchRun as ResearchRun;
}

/** What a research that ended leaves: one finding of its own. */
const found = (id: string): Partial<ResearchRun> => ({
  status: "completed",
  findings: [
    { claim: `Finding of ${id}`, url: PAGE, quote: "Prices went up by 4%", verified: true },
  ],
});

describe.sequential("an input whose routine delegated a research", () => {
  const turnOf = (current: App, messageId: string) =>
    `turn-${current.mailbox.deliveryForMessage(messageId)?.id}`;

  const changed = async (current: App) => {
    await current.observer.researchChanged({ runs: current.research, revocations: {} });
    await current.settle();
  };

  const update = async (current: App, id: string, patch: Partial<ResearchRun>) => {
    const run = current.research.find((item) => item.id === id);
    if (!run) throw new Error("No research.");
    Object.assign(run, patch);
    await changed(current);
  };

  /** Puts a finished research's result in the agent's queue; returns its message id. */
  const deliver = async (current: App, id: string) => {
    const { messageId } = await current.mailbox.enqueue({
      sender: { kind: "user" },
      recipientBotIds: ["chief"],
      text: `Result of ${id}`,
      idempotencyKey: `research.${id}`,
    });
    await update(current, id, { deliveredMessageId: messageId });
    return messageId;
  };

  /** A run waiting for research "r-1", whose turn already announced it. */
  async function delegated(ids = ["r-1"]) {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);
    const messageId = current.messageOf(occurrence);
    for (const id of ids) current.research.push(researchRun(id, turnOf(current, messageId)));
    const result = await current.finishTurn(messageId, "completed", RESEARCH_NOTICE);
    return { current, routineId, messageId, result };
  }

  /** The next app run over the same data, with the same research board and finished turns. */
  async function reopen(current: App): Promise<App> {
    await current.close();
    app = null;
    const next = new App();
    next.research = current.research;
    for (const [id, turn] of current.turns) next.turns.set(id, turn);
    app = next;
    return await next.open();
  }

  const input = (current: App) => current.runs()[0].inputs[0];

  it("waits for the research and for the agent's answer, then starts the step once with both", async () => {
    const { current } = await delegated();
    let [run] = current.runs();
    expect(run.inputs[0]).toMatchObject({
      state: "waiting",
      research: [{ runId: "r-1", question: "Question of r-1", status: "running" }],
    });
    expect(runStateLabel(run, runState(run))).toBe("Waiting for research");
    expect(JSON.stringify(run)).not.toContain(RESEARCH_NOTICE);
    expect(current.started).toEqual([]);

    await update(current, "r-1", { ...found("r-1") });
    const messageId = await deliver(current, "r-1");
    expect(input(current)).toMatchObject({ state: "waiting", research: [{ status: "completed" }] });
    expect(current.started).toEqual([]);

    const answer = await current.finishTurn(messageId, "completed", "Prices rose 4%.");
    [run] = current.runs();
    expect(run.inputs[0]).toMatchObject({
      state: "completed",
      text: "Prices rose 4%.",
      replyMessageId: answer.replyMessageId,
      research: [{ runId: "r-1", answer: { state: "completed", turnId: answer.turnId } }],
    });
    expect(run.inputs[0].partial).toBeUndefined();
    expect(current.started).toHaveLength(1);
    const { prompt } = current.started[0];
    expect(prompt).toContain("Prices rose 4%.");
    expect(prompt).toContain("Finding of r-1");
    expect(prompt).toContain(PAGE);
    expect(prompt).toContain("Cite the source URL");
    expect(prompt).not.toContain(RESEARCH_NOTICE);
  });

  it("starts one step when events repeat, come in reverse and together", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);
    const origin = current.messageOf(occurrence);
    // The research ended and was answered before the first turn's end was heard.
    current.research.push(researchRun("r-1", turnOf(current, origin), found("r-1")));
    await changed(current);
    const first = await current.finishTurn(origin, "completed", RESEARCH_NOTICE, false);
    const messageId = await deliver(current, "r-1");
    const second = await current.finishTurn(messageId, "completed", "Prices rose 4%.", false);
    const stored = current.occurrence(occurrence.id);
    await Promise.all([
      current.observer.handleTurnResult(second),
      current.observer.handleTurnResult(first),
      current.observer.handleTurnResult(second),
      current.observer.handleDelivered(stored),
      changed(current),
      current.observer.sweep(),
    ]);
    await current.observer.handleTurnResult(first);
    await current.settle();

    expect(current.runs()).toHaveLength(1);
    expect(input(current)).toMatchObject({ state: "completed", text: "Prices rose 4%." });
    expect(current.started).toHaveLength(1);
  });

  it("takes a turn's result while its queue still shows the turn working", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);
    /** Reports the end of a message's turn before the queue records it. */
    const report = async (messageId: string, text: string) => {
      const delivery = current.mailbox.deliveryForMessage(messageId);
      if (!delivery) throw new Error("No delivery.");
      const turnId = `turn-${delivery.id}`;
      await current.mailbox.markStarting(delivery.id);
      await current.mailbox.markRunning(delivery.id, turnId);
      // Heard while the turn works: the queue alone decides nothing yet.
      await changed(current);
      expect(input(current).state).toBe("waiting");
      await current.observer.handleTurnResult({
        botId: delivery.recipientBotId,
        turnId,
        mailboxMessageId: messageId,
        idempotencyKey: current.mailbox.idempotencyKeyFor(messageId),
        terminal: "completed",
        text,
        replyMessageId: `message-${turnId}`,
      });
      await current.settle();
      expect(current.mailbox.deliveryForMessage(messageId)?.status).toBe("running");
      return delivery.id;
    };
    const origin = current.messageOf(occurrence);
    current.research.push(researchRun("r-1", turnOf(current, origin)));
    const first = await report(origin, RESEARCH_NOTICE);
    expect(input(current)).toMatchObject({ state: "waiting", research: [{ runId: "r-1" }] });
    await current.mailbox.markTerminal(first, "completed");

    await update(current, "r-1", found("r-1"));
    const second = await report(await deliver(current, "r-1"), "Prices rose 4%.");
    expect(input(current)).toMatchObject({ state: "completed", text: "Prices rose 4%." });
    expect(current.started).toHaveLength(1);

    // The queue catches up later: nothing starts again.
    await current.mailbox.markTerminal(second, "completed");
    await changed(current);
    await current.observer.sweep();
    await current.settle();
    expect(current.started).toHaveLength(1);
  });

  it("links the research while the routine's turn still works", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);
    const messageId = current.messageOf(occurrence);
    const delivery = current.mailbox.deliveryForMessage(messageId);
    if (!delivery) throw new Error("No delivery.");
    await current.mailbox.markStarting(delivery.id);
    await current.mailbox.markRunning(delivery.id, "turn-live");
    current.research.push(
      researchRun("r-1", "turn-live"),
      // Another agent's, another turn's and a step's own research are not this input's.
      researchRun("r-2", "turn-live", { botId: "writer" }),
      researchRun("r-3", "turn-other"),
      researchRun("r-4", "turn-live", { originStepSessionId: "run-9-step-1" }),
    );
    await changed(current);
    expect(input(current).state).toBe("waiting");
    expect(input(current).research?.map((link) => link.runId)).toEqual(["r-1"]);
  });

  it("waits for two researches in parallel and carries both", async () => {
    const { current } = await delegated(["r-1", "r-2"]);
    await update(current, "r-2", found("r-2"));
    await current.finishTurn(await deliver(current, "r-2"), "completed", "Second answer.");
    expect(input(current).state).toBe("waiting");
    await update(current, "r-1", found("r-1"));
    await current.finishTurn(await deliver(current, "r-1"), "completed", "First answer.");

    expect(input(current)).toMatchObject({
      state: "completed",
      text: "First answer.\n\nSecond answer.",
    });
    expect(current.started).toHaveLength(1);
    expect(current.started[0].prompt).toContain("Finding of r-1");
    expect(current.started[0].prompt).toContain("Finding of r-2");
  });

  it("follows a research delegated in the turn that received another", async () => {
    const { current } = await delegated();
    await update(current, "r-1", found("r-1"));
    const first = await deliver(current, "r-1");
    current.research.push(researchRun("r-2", turnOf(current, first)));
    await current.finishTurn(first, "completed", "I asked for one more.");
    expect(input(current)).toMatchObject({
      state: "waiting",
      research: [{ runId: "r-1", answer: { state: "delegated" } }, { runId: "r-2" }],
    });
    await update(current, "r-2", found("r-2"));
    await current.finishTurn(await deliver(current, "r-2"), "completed", "Final answer.");
    expect(input(current)).toMatchObject({ state: "completed", text: "Final answer." });
    expect(current.started[0].prompt).not.toContain("I asked for one more.");
    expect(current.started[0].prompt).toContain("Finding of r-1");
  });

  it("does not take a message the person exchanged meanwhile for the answer", async () => {
    const { current } = await delegated();
    const { messageId } = await current.mailbox.enqueue({
      sender: { kind: "user" },
      recipientBotIds: ["chief"],
      text: "Hello?",
    });
    await current.finishTurn(messageId, "completed", "Hi there.");
    await update(current, "r-1", found("r-1"));
    const result = await deliver(current, "r-1");
    expect(input(current).state).toBe("waiting");
    await current.finishTurn(result, "completed", "Prices rose 4%.");
    expect(input(current).text).toBe("Prices rose 4%.");
  });

  it.each(["cancelled", "interrupted"] as const)(
    "stops with the reason when a research is %s, without waiting for the others' answers",
    async (status) => {
      const { current } = await delegated(["r-1", "r-2"]);
      await update(current, "r-1", { status });
      // The other one still works: nothing is decided yet.
      expect(input(current).state).toBe("waiting");
      await update(current, "r-2", found("r-2"));
      expect(input(current)).toMatchObject({
        state: "failed",
        reason: RESEARCH_STOPPED[status],
        whoActs: RESEARCH_INPUT_WHO,
      });
      expect(input(current).partial).toBeUndefined();
      expect(runState(current.runs()[0])).toBe("failed");
      expect(current.started).toEqual([]);
    },
  );

  it("stops on a partial research and keeps the answer for the person to decide on", async () => {
    const { current } = await delegated();
    await update(current, "r-1", {
      ...found("r-1"),
      status: "partial",
      pending: ["Page could not be read: https://closed.example/"],
    });
    await current.finishTurn(await deliver(current, "r-1"), "completed", "Only one page.");
    expect(input(current)).toMatchObject({
      state: "needs-review",
      partial: "offered",
      reason: RESEARCH_STOPPED.partial,
      whoActs: RESEARCH_INPUT_PARTIAL_WHO,
      text: "Only one page.",
    });
    expect(input(current).research?.[0].result).toContain("https://closed.example/");
    expect(current.started).toEqual([]);

    await current.workflows.continuePartial(current.runs()[0].id, input(current).routineId);
    await current.settle();
    expect(current.started).toHaveLength(1);
    expect(current.started[0].prompt).toContain("https://closed.example/");
    expect(current.started[0].prompt).toContain("chose to continue with a partial research");
  });

  it("fails on a partial research that left nothing to use", async () => {
    const { current } = await delegated();
    await update(current, "r-1", { status: "partial", pending: ["The child session ended."] });
    await current.finishTurn(await deliver(current, "r-1"), "completed", "Nothing came back.");
    expect(input(current)).toMatchObject({ state: "failed", reason: RESEARCH_STOPPED.empty });
  });

  it.each([
    ["failed", null, "failed"],
    ["interrupted", null, "interrupted"],
    ["completed", null, "no-reply"],
  ] as const)(
    "fails when the turn with the result is %s with %s",
    async (terminal, text, state) => {
      const { current } = await delegated();
      await update(current, "r-1", found("r-1"));
      await current.finishTurn(await deliver(current, "r-1"), terminal, text);
      expect(input(current)).toMatchObject({
        state: "failed",
        reason: researchAnswerReason(state),
        whoActs: RESEARCH_INPUT_WHO,
      });
      expect(current.started).toEqual([]);
    },
  );

  it("fails when the result's message was cancelled in the queue", async () => {
    const { current } = await delegated();
    await update(current, "r-1", found("r-1"));
    const messageId = await deliver(current, "r-1");
    const delivery = current.mailbox.deliveryForMessage(messageId);
    await current.mailbox.cancel("chief", delivery?.id as string);
    await current.observer.sweep();
    expect(input(current)).toMatchObject({
      state: "failed",
      reason: researchAnswerReason("cancelled"),
    });
  });

  it("fails when the result was delivered and its turn can no longer be read", async () => {
    const { current } = await delegated();
    await update(current, "r-1", { ...found("r-1"), deliveredMessageId: "lost" });
    expect(input(current)).toMatchObject({ state: "failed", reason: researchAnswerReason("gone") });
  });

  it("keeps waiting on restart for a result not delivered yet, then goes on once", async () => {
    const { current } = await delegated();
    await update(current, "r-1", found("r-1"));
    // The delivery failed, or the app closed before it: the sweep decides nothing.
    const next = await reopen(current);
    expect(input(next)).toMatchObject({ state: "waiting", research: [{ status: "completed" }] });
    await next.finishTurn(await deliver(next, "r-1"), "completed", "Prices rose 4%.");
    expect(input(next).state).toBe("completed");
    expect(next.started).toHaveLength(1);
    const last = await reopen(next);
    expect(last.started).toEqual([]);
  });

  it("goes on after a restart when the answer came while nobody listened", async () => {
    const { current } = await delegated();
    await update(current, "r-1", found("r-1"));
    await current.finishTurn(await deliver(current, "r-1"), "completed", "Prices rose 4%.", false);
    expect(input(current).state).toBe("waiting");
    const next = await reopen(current);
    expect(input(next)).toMatchObject({ state: "completed", text: "Prices rose 4%." });
    expect(next.started).toHaveLength(1);
  });

  it("counts a linked research that left the board as interrupted", async () => {
    const { current } = await delegated();
    current.research.length = 0;
    await current.observer.sweep();
    expect(input(current)).toMatchObject({
      state: "failed",
      reason: RESEARCH_STOPPED.interrupted,
      research: [{ runId: "r-1", status: "interrupted" }],
    });
  });

  it("gives the deletion as the reason when deleting ends the research or its answer first", async () => {
    const { current } = await delegated();
    current.bots.delete("chief");
    await update(current, "r-1", { status: "cancelled" });
    expect(input(current)).toMatchObject({ state: "failed", reason: INPUT_AGENT_DELETED });

    await current.close();
    const second = (await delegated()).current;
    await update(second, "r-1", found("r-1"));
    const messageId = await deliver(second, "r-1");
    second.bots.delete("chief");
    await second.finishTurn(messageId, "interrupted");
    expect(input(second)).toMatchObject({ state: "failed", reason: INPUT_AGENT_DELETED });
  });

  it("fails when the routine's agent is deleted while its research works, and when its turn failed", async () => {
    const { current, routineId } = await delegated();
    current.bots.delete("chief");
    current.observer.ownersChanged();
    await current.settle();
    expect(input(current)).toMatchObject({
      state: "failed",
      reason: INPUT_AGENT_DELETED,
      research: [{ runId: "r-1" }],
    });

    current.bots.add("chief");
    const occurrence = await current.fire(routineId);
    const messageId = current.messageOf(occurrence);
    current.research.push(researchRun("r-2", turnOf(current, messageId)));
    await current.finishTurn(messageId, "failed");
    expect(input(current)).toMatchObject({
      state: "failed",
      reason: INPUT_ENDED.failed,
      research: [{ runId: "r-2" }],
    });
  });
});

describe.sequential("a routine occurrence opens one workflow run", () => {
  it("opens one run when the routine is delivered and queues the step with the turn's reply", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    const workflow = await current.createWorkflow(routineId, { emailResult: true });
    const occurrence = await current.fire(routineId);

    const [waiting] = current.runs();
    expect(current.runs()).toHaveLength(1);
    expect(waiting).toMatchObject({
      workflowId: workflow.id,
      workflowName: "After the survey",
      sourceKey: `routine.${routineId}.${occurrence.id}`,
      version: { number: 1, step: { botId: "writer", request: "Summarize it in three lines." } },
      inputs: [
        {
          routineId,
          routineName: "Supplier survey",
          occurrenceId: occurrence.id,
          trigger: "manual",
          botId: "chief",
          state: "waiting",
        },
      ],
      step: { botId: "writer", state: "pending", attempt: 0, sessionId: null },
      result: null,
      emailKey: `workflow.${workflow.id}.${waiting.id}`,
    });
    expect(runState(waiting)).toBe("waiting");
    expect(current.started).toEqual([]);
    // The other consumer of the same event failed; the workflows still heard it.
    expect(current.other).toEqual([`delivered:${occurrence.id}`]);

    const result = await current.finishTurn(current.messageOf(occurrence), "completed", REPLY);
    const [run] = current.runs();
    expect(run.inputs[0]).toMatchObject({
      state: "completed",
      text: REPLY,
      replyMessageId: result.replyMessageId,
      turnId: result.turnId,
    });
    expect(run.inputs[0].endedAt).toBeTruthy();
    expect(run.step).toMatchObject({ state: "running", attempt: 1 });
    expect(current.started).toHaveLength(1);
  });

  it("keeps one run under repeated, simultaneous and out-of-order events", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);
    const result = await current.finishTurn(
      current.messageOf(occurrence),
      "completed",
      REPLY,
      false,
    );
    const stored = current.occurrence(occurrence.id);

    await Promise.all([
      current.observer.handleTurnResult(result),
      current.observer.handleDelivered(stored),
      current.observer.handleTurnResult(result),
      current.observer.handleDelivered(stored),
      current.observer.sweep(),
    ]);
    await current.observer.handleTurnResult({ ...result, terminal: "failed", text: null });
    await current.observer.handleDelivered(stored);
    await current.settle();

    expect(current.runs()).toHaveLength(1);
    expect(current.runs()[0].inputs[0]).toMatchObject({ state: "completed", text: REPLY });
    // One step session, however many times the reply was seen.
    expect(current.started).toHaveLength(1);
    expect(current.runs()[0].sessions).toHaveLength(1);
  });

  it("opens the run from the turn result when the turn ended before the delivery was recorded", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    current.completeOnEnqueue = REPLY;

    const occurrence = await current.fire(routineId);

    expect(current.runs()).toHaveLength(1);
    expect(current.runs()[0]).toMatchObject({
      sourceKey: `routine.${routineId}.${occurrence.id}`,
      inputs: [{ state: "completed", text: REPLY }],
    });
    expect(current.started).toHaveLength(1);
  });

  it("opens and settles on restart the run whose events were lost", async () => {
    const first = await open();
    const routineId = await first.createRoutine();
    await first.createWorkflow(routineId);
    first.notifyDelivered = false;
    const occurrence = await first.fire(routineId);
    const turn = await first.finishTurn(first.messageOf(occurrence), "completed", REPLY, false);
    expect(first.runs()).toEqual([]);

    const second = await restart(first);
    // The fake agent's memory of the turn is gone with the first run of the app.
    expect(second.runs()).toHaveLength(1);
    expect(second.runs()[0].inputs[0]).toMatchObject({
      state: "failed",
      reason: INPUT_NO_REPLY,
      turnId: turn.turnId,
    });

    const third = await restart(second);
    expect(third.runs()).toHaveLength(1);
  });

  it("settles on restart, with the turn's reply, a run that was waiting when the app closed", async () => {
    const first = await open();
    const routineId = await first.createRoutine();
    await first.createWorkflow(routineId);
    const occurrence = await first.fire(routineId);
    const turn = await first.finishTurn(first.messageOf(occurrence), "completed", REPLY, false);
    expect(first.runs()[0].inputs[0].state).toBe("waiting");
    await first.close();
    app = null;

    const second = new App();
    second.turns.set(turn.turnId as string, {
      messageId: turn.replyMessageId as string,
      text: REPLY,
    });
    app = await second.open();

    expect(second.runs()).toHaveLength(1);
    expect(second.runs()[0].inputs[0]).toMatchObject({
      state: "completed",
      text: REPLY,
      replyMessageId: turn.replyMessageId,
      turnId: turn.turnId,
    });
    expect(second.started).toHaveLength(1);
  });

  it.each([
    ["failed", INPUT_ENDED.failed],
    ["interrupted", INPUT_ENDED.interrupted],
  ] as const)("does not run the step when the routine's turn %s", async (terminal, reason) => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);

    await current.finishTurn(current.messageOf(occurrence), terminal);

    const [run] = current.runs();
    expect(run.inputs[0]).toMatchObject({ state: "failed", reason, whoActs: TRIGGER_AGAIN });
    expect(run.inputs[0].text).toBeUndefined();
    expect(run.step).toMatchObject({ state: "pending", attempt: 0 });
    expect(runState(run)).toBe("failed");
    expect(current.started).toEqual([]);
  });

  it("does not run the step when the routine's request was cancelled before the agent answered", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);
    const messageId = current.messageOf(occurrence);
    const delivery = current.mailbox.deliveryForMessage(messageId);
    if (!delivery) throw new Error("No delivery.");
    await current.mailbox.cancel("chief", delivery.id);

    await current.observer.handleTurnResult({
      botId: "chief",
      turnId: null,
      mailboxMessageId: messageId,
      idempotencyKey: current.mailbox.idempotencyKeyFor(messageId),
      terminal: "cancelled",
      text: null,
      replyMessageId: null,
    });
    await current.settle();

    expect(current.runs()[0].inputs[0]).toMatchObject({
      state: "failed",
      reason: INPUT_ENDED.cancelled,
      whoActs: TRIGGER_AGAIN,
    });
    expect(current.started).toEqual([]);
  });

  it("does not run the step when the routine's agent ended without a reply", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);

    await current.finishTurn(current.messageOf(occurrence), "completed", null);

    expect(current.runs()[0].inputs[0]).toMatchObject({
      state: "failed",
      reason: INPUT_NO_REPLY,
      whoActs: TRIGGER_AGAIN,
    });
    expect(current.started).toEqual([]);
  });

  it("does not take another turn's research for this one", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);
    current.research.push(
      { id: "r-1", botId: "chief", originTurnId: "another-turn" } as ResearchRun,
      { id: "r-2", botId: "writer", originTurnId: "x" } as ResearchRun,
    );

    await current.finishTurn(current.messageOf(occurrence), "completed", REPLY);

    expect(current.runs()[0].inputs[0]).toMatchObject({ state: "completed", text: REPLY });
  });

  it("opens no run for a draft, a paused workflow or an occurrence from before the activation", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    const otherRoutine = await current.createRoutine({ name: "Other" });
    const draft = await current.createWorkflow(routineId, {}, false);

    const before = await current.fire(routineId);
    expect(current.runs()).toEqual([]);

    const active = await current.workflows.activate(draft.id, draft.revision);
    // The occurrence from before the activation ends now: still no run, and no catching up.
    await current.finishTurn(current.messageOf(before), "completed", REPLY);
    await current.observer.handleDelivered(current.occurrence(before.id));
    await current.observer.sweep();
    expect(current.runs()).toEqual([]);

    await current.workflows.setPaused(active.id, true);
    const paused = await current.fire(routineId);
    await current.finishTurn(current.messageOf(paused), "completed", REPLY);
    expect(current.runs()).toEqual([]);

    // Resuming does not catch up on what the routine did while paused, now or after a restart.
    await current.workflows.setPaused(active.id, false);
    await current.observer.sweep();
    const reopened = await restart(current);
    expect(reopened.runs()).toEqual([]);

    // Another routine is not this workflow's input.
    await reopened.fire(otherRoutine);
    expect(reopened.runs()).toEqual([]);

    const after = await reopened.fire(routineId);
    expect(reopened.runs()).toHaveLength(1);
    expect(reopened.runs()[0].inputs[0].occurrenceId).toBe(after.id);
  });

  it("lets a run already open go on while the workflow is paused", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    const workflow = await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);
    await current.workflows.setPaused(workflow.id, true);

    await current.finishTurn(current.messageOf(occurrence), "completed", REPLY);

    expect(current.runs()[0].inputs[0].state).toBe("completed");
    expect(current.started).toHaveLength(1);
  });

  it("ends a run on the version it started on when the workflow is edited and activated meanwhile", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    const workflow = await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);

    const edited = await current.workflows.save({
      id: workflow.id,
      name: "After the survey, renamed",
      definition: {
        inputs: [{ kind: "routine-result", routineId }],
        step: { kind: "ask-agent", botId: "chief", request: "NEW REQUEST" },
        emailResult: true,
      },
      expectedRevision: workflow.revision,
    });
    await current.workflows.activate(edited.id, edited.revision);
    await current.finishTurn(current.messageOf(occurrence), "completed", REPLY);

    const [run] = current.runs();
    expect(run.version).toMatchObject({
      number: 1,
      step: { botId: "writer", request: "Summarize it in three lines." },
      emailResult: false,
    });
    expect(run.workflowName).toBe("After the survey");
    expect(run.emailKey).toBeNull();
    expect(run.step.botId).toBe("writer");
    // The step is asked the request of the version the run started on.
    expect(current.started).toHaveLength(1);
    expect(current.started[0].session.botId).toBe("writer");
    expect(current.started[0].prompt).toContain("Summarize it in three lines.");
    expect(current.started[0].prompt).not.toContain("NEW REQUEST");

    // The next occurrence runs on the new version.
    const next = await current.fire(routineId);
    const newest = current.runs()[0];
    expect(newest.inputs[0].occurrenceId).toBe(next.id);
    expect(newest.version).toMatchObject({ number: 2, step: { request: "NEW REQUEST" } });
    expect(newest.emailKey).toBe(`workflow.${workflow.id}.${newest.id}`);
  });

  it("opens one run per workflow observing the same routine", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    const first = await current.createWorkflow(routineId);
    const second = await current.createWorkflow(routineId, {
      step: { kind: "ask-agent", botId: "chief", request: "Translate it." },
    });
    const occurrence = await current.fire(routineId);
    await current.finishTurn(current.messageOf(occurrence), "completed", REPLY);
    await current.observer.handleDelivered(current.occurrence(occurrence.id));
    await current.settle();

    const runs = current.runs();
    expect(runs.map((run) => run.workflowId).sort()).toEqual([first.id, second.id].sort());
    expect(runs.every((run) => run.inputs[0].state === "completed")).toBe(true);
    expect(current.started).toHaveLength(2);
  });

  it("fails on the next start a waiting run whose delivery is gone while its agent exists", async () => {
    const first = await open();
    const routineId = await first.createRoutine();
    await first.createWorkflow(routineId);
    const occurrence = await first.fire(routineId);
    expect(first.runs()[0].inputs[0]).toMatchObject({
      state: "waiting",
      triggeredAt: occurrence.createdAt,
      deliveredAt: first.mailbox.deliveryForMessage(first.messageOf(occurrence))?.createdAt,
    });
    // While the app runs, a delivery not found yet is not final: the run keeps waiting.
    first.deliveryGone = true;
    await first.observer.handleDelivered(occurrence);
    await first.settle();
    expect(first.runs()[0].inputs[0].state).toBe("waiting");
    await first.close();
    app = null;

    // The queue no longer holds the request, and the agent is still there.
    const second = new App();
    second.deliveryGone = true;
    app = await second.open();

    const [run] = second.runs();
    expect(second.runs()).toHaveLength(1);
    expect(run.inputs[0]).toMatchObject({
      state: "failed",
      reason: INPUT_DELIVERY_GONE,
      whoActs: TRIGGER_AGAIN,
    });
    expect(run.inputs[0].endedAt).toBeTruthy();
    expect(runState(run)).toBe("failed");
    expect(second.started).toEqual([]);
  });

  it("fails a waiting run when the routine's agent is deleted before it replies", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    await current.fire(routineId);

    current.bots.delete("chief");
    current.observer.ownersChanged();
    await current.settle();

    expect(current.runs()[0].inputs[0]).toMatchObject({
      state: "failed",
      reason: INPUT_AGENT_DELETED,
    });
    expect(current.started).toEqual([]);
  });

  it("changes nothing of the routine: one delivery, its own conversation message, no extra trigger", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    await current.createWorkflow(routineId);
    const occurrence = await current.fire(routineId);
    const routineBefore = current.routines.board().routines.find((item) => item.id === routineId);
    await current.finishTurn(current.messageOf(occurrence), "completed", REPLY);
    const [run] = current.runs();
    await current.endStep(run.step.sessionId as string, { status: "completed", text: "Done." });

    const board = current.routines.board();
    expect(board.occurrences).toHaveLength(1);
    expect(board.routines.find((item) => item.id === routineId)).toEqual(routineBefore);
    // Nothing was enqueued for the step agent, nor a second message for the routine's agent.
    expect(current.mailbox.conversationMessages("writer")).toEqual([]);
    expect(current.mailbox.listQueue("writer").deliveries).toEqual([]);
    expect(current.mailbox.conversationMessages("chief")).toHaveLength(1);
  });

  it("shows a step that was working when the app closed as interrupted, and runs it again only on retry", async () => {
    const first = await open();
    const routineId = await first.createRoutine();
    await first.createWorkflow(routineId);
    const occurrence = await first.fire(routineId);
    await first.finishTurn(first.messageOf(occurrence), "completed", REPLY);
    expect(first.runs()[0].step).toMatchObject({ state: "running", attempt: 1 });

    const second = await restart(first);
    const [interrupted] = second.runs();
    expect(interrupted.step).toMatchObject({
      state: "interrupted",
      attempt: 1,
      reason: STEP_RESTART_REASON,
    });
    expect(interrupted.sessions).toMatchObject([{ attempt: 1, status: "interrupted" }]);
    // Never a silent rerun, and the routine is not triggered again.
    expect(second.started).toEqual([]);
    expect(second.routines.board().occurrences).toHaveLength(1);

    await second.workflows.retryStep(interrupted.id);
    await second.settle();
    expect(second.started).toHaveLength(1);
    expect(second.started[0].session).toMatchObject({ attempt: 2, runId: interrupted.id });
    expect(second.started[0].prompt).toContain(REPLY);
    await second.endStep(second.started[0].session.id, { status: "completed", text: "Summary." });

    const [run] = second.runs();
    expect(run.step).toMatchObject({ state: "completed", attempt: 2 });
    expect(run.sessions.map((session) => session.status)).toEqual(["interrupted", "completed"]);
    expect(run.result).toMatchObject({ text: "Summary.", sessionId: run.sessions[1].id });
    expect(second.runs()).toHaveLength(1);
    expect(second.routines.board().occurrences).toHaveLength(1);
  });
});

describe.sequential("a workflow that waits for two routines", () => {
  const zone = "America/Sao_Paulo";
  const daily = (time: string) => ({
    kind: "daily" as const,
    times: [time],
    zone,
    missed: "skip" as const,
  });

  /** Two daily routines (07:00 and 07:05 in São Paulo) and a workflow that waits for both. */
  async function morning(current: App) {
    const prices = await current.createRoutine({ name: "Prices", schedule: daily("07:00") });
    const stock = await current.createRoutine({ name: "Stock", schedule: daily("07:05") });
    const workflow = await current.createWorkflow(prices, {
      inputs: [
        { kind: "routine-result", routineId: prices },
        { kind: "routine-result", routineId: stock },
      ],
      round: { zone, deadline: "08:00" },
      emailResult: true,
    });
    return { prices, stock, workflow };
  }

  it("owner check A: the routines finish in reverse order, one step gets both replies once", async () => {
    now = Date.parse("2026-12-21T09:50:00.000Z"); // 06:50 in São Paulo
    const current = await open();
    const { prices, stock, workflow } = await morning(current);

    await current.advanceTo(Date.parse("2026-12-21T10:00:30.000Z"));
    let [round] = current.runs();
    expect(round).toMatchObject({ workflowId: workflow.id, sourceKey: "round.2026-12-21" });
    expect(round.inputs.map((input) => input.state)).toEqual(["waiting", "expected"]);

    await current.advanceTo(Date.parse("2026-12-21T10:05:30.000Z"));
    const a = current.slotOccurrence(prices, `daily.${zone}.2026-12-21 07:00`);
    const b = current.slotOccurrence(stock, `daily.${zone}.2026-12-21 07:05`);
    // Stock finishes first, then Prices.
    await current.finishTurn(current.messageOf(b), "completed", "Stock is low.");
    expect(current.started).toEqual([]);
    await current.finishTurn(current.messageOf(a), "completed", "Prices are up.");
    expect(current.started).toHaveLength(1);
    const { prompt, session } = current.started[0];
    expect(prompt.indexOf("Prices are up.")).toBeLessThan(prompt.indexOf("Stock is low."));

    await current.endStep(session.id, { status: "completed", text: "Combined." });
    // Again on restart: nothing runs twice.
    const after = await restart(current);
    expect(after.started).toEqual([]);
    expect(after.runs()).toHaveLength(1);
    [round] = after.runs();
    expect(round.sessions).toHaveLength(1);
    expect(round.result?.text).toBe("Combined.");
    expect(round.inputs.map((input) => input.occurrenceId)).toEqual([a.id, b.id]);
    expect(round.inputs.every((input) => input.replyMessageId)).toBe(true);
    expect(round.emailKey).toBe(`workflow.${workflow.id}.${round.id}`);
    expect(after.workflows.completedRuns()).toHaveLength(1);
    // Each routine ran once, on its schedule: the workflow triggered nothing.
    expect(after.routines.board().occurrences).toHaveLength(2);
  });

  it("owner checks B, C and D: a source that stopped reads 1 of 2 across a restart, and Run again finishes the same round once", async () => {
    now = Date.parse("2026-12-22T09:50:00.000Z"); // Tuesday 06:50 in São Paulo
    const current = await open();
    const { prices, stock, workflow } = await morning(current);
    await current.advanceTo(Date.parse("2026-12-22T10:05:30.000Z"));
    const a = current.slotOccurrence(prices, `daily.${zone}.2026-12-22 07:00`);
    const b = current.slotOccurrence(stock, `daily.${zone}.2026-12-22 07:05`);
    await current.finishTurn(current.messageOf(a), "completed", "Prices are up.");
    // Stock's run stops without a reply.
    await current.finishTurn(current.messageOf(b), "failed");
    let [round] = current.runs();
    expect(roundProgressLabel(round)).toBe("1 of 2 — missing “Stock”");
    expect(current.started).toEqual([]);

    // After a restart past the deadline it still reads 1 of 2, and nothing fills it.
    now = Date.parse("2026-12-22T11:30:00.000Z");
    const after = await restart(current);
    [round] = after.runs();
    expect(roundProgressLabel(round)).toBe("1 of 2 — missing “Stock”");
    expect(runState(round, false, now)).toBe("incomplete");
    expect(after.started).toEqual([]);

    // Run again on the missing source: the same round goes ahead, once.
    await after.workflows.rerunSource(round.id, stock);
    await after.settle();
    const rerun = after.routines
      .board()
      .occurrences.find((item) => item.routineId === stock && item.trigger === "manual");
    if (!rerun) throw new Error("Run again did not trigger the routine.");
    [round] = after.runs();
    expect(round.inputs[1]).toMatchObject({ occurrenceId: rerun.id, state: "waiting" });
    await after.finishTurn(after.messageOf(rerun), "completed", "Stock is low.");
    expect(after.started).toHaveLength(1);
    expect(after.started[0].prompt).toContain("Stock is low.");
    await after.endStep(after.started[0].session.id, { status: "completed", text: "Combined." });
    [round] = after.runs();
    expect(after.runs()).toHaveLength(1);
    expect(round.sessions).toHaveLength(1);
    expect(round.result?.text).toBe("Combined.");
    expect(round.emailKey).toBe(`workflow.${workflow.id}.${round.id}`);
    expect(after.workflows.completedRuns()).toHaveLength(1);
    // One extra occurrence of Stock: the person's Run again, nothing else.
    expect(after.routines.board().occurrences).toHaveLength(3);
  });
});
