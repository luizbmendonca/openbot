// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailSend } from "../shared/email";
import type { WorkflowRun, WorkflowStepSession } from "../shared/workflows";
import type {
  SentMailbox,
  SentMatch,
  SmtpAccepted,
  SmtpPort,
  SmtpSendInput,
} from "./gmail-transport";
import { SmtpSendError } from "./gmail-transport";
import { PublicationService, routineSendKey, workflowSendKey } from "./publication-service";
import { PublicationStore } from "./publication-store";
import type { SecretVault } from "./secret-vault";
import { WorkflowEmailBridge } from "./workflow-email";
import { MAX_FINISHED_RUNS, WorkflowService, type WorkflowStepOutcome } from "./workflow-service";
import { WorkflowStore } from "./workflow-store";

const ACCOUNT = "owner@gmail.com";
const SECRET = "abcdefghijklmnop";
const RESULT = "Three suppliers raised prices WORKFLOW-SYNTH-31.\nSecond line ✓";

const vault: SecretVault = {
  kind: () => "os",
  encrypt: (plain) => Buffer.from(`sealed:${plain}`).toString("base64"),
  decrypt: (cipher) => Buffer.from(cipher, "base64").toString("utf8").slice(7),
};

/** Stands in for Gmail across app runs: what SMTP accepted is what IMAP finds afterwards. */
class FakeGmail implements SmtpPort {
  accepted: SmtpSendInput[] = [];
  /** "hold" accepts the next send and never answers (the app dies first); "drop" loses the answer. */
  next: "ok" | "hold" | "drop" | "refuse" = "ok";

  async verify(): Promise<void> {}

  async send(input: SmtpSendInput): Promise<SmtpAccepted> {
    const mode = this.next;
    this.next = "ok";
    if (mode === "refuse") throw new SmtpSendError("not-sent", "send", "550 no", 550);
    this.accepted.push(input);
    if (mode === "hold") await new Promise<never>(() => undefined);
    if (mode === "drop") {
      throw new SmtpSendError("uncertain", "send", "Connection closed unexpectedly.", null);
    }
    return { acceptedAt: "2026-12-14T10:00:05.000Z", response: "250 OK" };
  }

  mailbox = (): SentMailbox => ({
    verify: async () => undefined,
    findByMessageId: async (messageId: string): Promise<SentMatch[]> =>
      this.accepted
        .filter((message) => message.messageId === messageId)
        .map((message, index) => ({
          gmailId: String(100 + index),
          internalDate: "2026-12-14T10:00:06.000Z",
          messageId: message.messageId,
          from: [message.account],
          to: [message.to],
        })),
  });
}

let root: string;
let gmail: FakeGmail;
let now: number;
let occurrences: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-workflow-email-"));
  gmail = new FakeGmail();
  now = Date.parse("2026-12-14T10:00:00.000Z");
  occurrences = 0;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** One app run over the data in `root`: real stores and services, the fake Gmail, fake steps. */
async function open(
  options: {
    listen?: boolean;
    /** How many createWorkflowSend calls fail before they work again. */
    failCreates?: { left: number; calls: number };
    retryBaseMs?: number;
    maxRetries?: number;
  } = {},
) {
  let ended: (sessionId: string, outcome: WorkflowStepOutcome) => void = () => undefined;
  const workflowStore = new WorkflowStore(root);
  await workflowStore.load();
  const workflows = new WorkflowService(
    workflowStore,
    {
      routineExists: () => true,
      botExists: () => true,
      steps: {
        start: async (input: { session: WorkflowStepSession }) => ({
          threadId: `thread-${input.session.id}`,
        }),
        onEnded: (listener) => {
          ended = listener;
        },
        interruptStep: () => undefined,
      },
    },
    { clock: () => now },
  );
  const publicationStore = new PublicationStore(root);
  await publicationStore.load();
  const publication = new PublicationService(publicationStore, {
    vault,
    smtp: gmail,
    sentMailbox: gmail.mailbox,
    replies: { assistantReply: async () => null, botName: () => null },
    clock: () => now++,
    log: () => undefined,
  });
  const failCreates = options.failCreates;
  const bridge = new WorkflowEmailBridge({
    publication: failCreates
      ? {
          sendByKey: (key) => publication.sendByKey(key),
          createWorkflowSend: async (input) => {
            failCreates.calls += 1;
            if (failCreates.left > 0) {
              failCreates.left -= 1;
              throw new Error("disk full");
            }
            return publication.createWorkflowSend(input);
          },
        }
      : publication,
    workflows,
    log: () => undefined,
    // Timed retries stay out of the tests that do not ask for them.
    retryBaseMs: options.retryBaseMs ?? 3_600_000,
    ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
  });
  // listen: false loses the completion event (a crash right after the result was saved).
  if (options.listen !== false) workflows.onRunCompleted((run) => bridge.handleRunCompleted(run));
  await workflows.start();
  await publication.start();
  const settle = async () => {
    await workflows.idle();
    await bridge.idle();
    await publication.idle();
  };
  return {
    workflows,
    publication,
    publicationStore,
    bridge,
    settle,
    end: (run: WorkflowRun, outcome: WorkflowStepOutcome) =>
      ended(run.step.sessionId as string, outcome),
    /** As main does after a start. */
    sweep: async () => {
      await bridge.sweep();
      await settle();
    },
  };
}

type App = Awaited<ReturnType<typeof open>>;

async function activate(app: App, emailResult = true) {
  const saved = await app.workflows.save({
    name: "After the survey",
    definition: {
      inputs: [{ kind: "routine-result", routineId: "routine-1" }],
      step: { kind: "ask-agent", botId: "writer", request: "Summarize it" },
      emailResult,
    },
  });
  return app.workflows.activate(saved.id, saved.revision);
}

/** A routine occurrence whose reply arrived: the run's step is now working. */
async function stepRunning(app: App): Promise<WorkflowRun> {
  now += 1_000;
  occurrences += 1;
  const [run] = await app.workflows.openRuns({
    routineId: "routine-1",
    routineName: "Supplier survey",
    occurrenceId: `occurrence-${occurrences}`,
    trigger: "manual",
    botId: "chief",
    createdAt: new Date(now).toISOString(),
  });
  await app.workflows.settleInput(run.sourceKey, {
    state: "completed",
    text: "The survey.",
    replyMessageId: "reply-1",
    turnId: "turn-1",
  });
  await app.workflows.idle();
  return app.workflows.getRun(run.id) as WorkflowRun;
}

async function completed(app: App, text = RESULT): Promise<WorkflowRun> {
  const run = await stepRunning(app);
  app.end(run, { status: "completed", text });
  await app.settle();
  return app.workflows.getRun(run.id) as WorkflowRun;
}

const connect = (app: App) => app.publication.connect({ account: ACCOUNT, appPassword: SECRET });

describe("WorkflowEmailBridge", () => {
  it("sends the result once to the connected account, with a receipt", async () => {
    const app = await open();
    await connect(app);
    await activate(app);
    const run = await completed(app);

    expect(run.emailKey).toBe(workflowSendKey(run.workflowId, run.id));
    expect(gmail.accepted).toHaveLength(1);
    expect(gmail.accepted[0]).toMatchObject({ account: ACCOUNT, to: ACCOUNT });
    expect(gmail.accepted[0].subject).toContain("After the survey");
    expect(gmail.accepted[0].text.startsWith(`${RESULT}\n\n-- \n`)).toBe(true);
    expect(gmail.accepted[0].text).toContain('result of a run of the workflow "After the survey"');
    const send = app.publication.sendByKey(run.emailKey as string) as EmailSend;
    expect(send).toMatchObject({
      kind: "workflow",
      source: { kind: "workflow", workflowId: run.workflowId, runId: run.id },
      botId: "writer",
      text: RESULT,
      replyMessageId: null,
      state: "sent",
      attempts: 1,
      receipt: { account: ACCOUNT, to: ACCOUNT, gmailId: "100" },
    });
  });

  it("sends one e-mail when the completion is told again and again, and swept", async () => {
    const app = await open();
    await connect(app);
    await activate(app);
    const run = await completed(app);

    await Promise.all([
      app.bridge.handleRunCompleted(run),
      app.bridge.handleRunCompleted(run),
      app.bridge.sweep(),
    ]);
    app.end(run, { status: "completed", text: "Another text." });
    await app.sweep();

    expect(gmail.accepted).toHaveLength(1);
    expect(app.publication.board().sends).toHaveLength(1);
    expect(app.publication.board().sends[0]).toMatchObject({ text: RESULT, attempts: 1 });
  });

  it("creates on the next start the send a crash left out, once", async () => {
    const first = await open({ listen: false });
    await connect(first);
    await activate(first);
    const run = await completed(first);
    expect(first.publication.board().sends).toEqual([]);

    const second = await open();
    await second.sweep();
    expect(gmail.accepted).toHaveLength(1);
    expect(second.publication.sendByKey(run.emailKey as string)).toMatchObject({ state: "sent" });

    const third = await open();
    await third.sweep();
    await third.sweep();
    expect(gmail.accepted).toHaveLength(1);
    expect(third.publication.board().sends).toHaveLength(1);
  });

  it("checks Gmail for a send cut by a restart instead of sending again", async () => {
    const first = await open();
    await connect(first);
    await activate(first);
    gmail.next = "hold";
    const run = await stepRunning(first);
    first.end(run, { status: "completed", text: RESULT });
    await first.workflows.idle();
    await first.bridge.idle();
    // Gmail took the message; the app dies before it hears the answer.
    await expect.poll(() => gmail.accepted.length).toBe(1);
    const persisted = JSON.parse(await readFile(first.publicationStore.path, "utf8"));
    expect(persisted.sends).toMatchObject([{ key: run.emailKey, state: "sending", attempts: 1 }]);

    const store = new PublicationStore(root);
    await store.load();
    expect(store.state.sends[0]).toMatchObject({ state: "uncertain" });

    const second = await open();
    await second.sweep();
    expect(second.publication.sendByKey(run.emailKey as string)).toMatchObject({
      state: "sent",
      attempts: 1,
      detail: "Found in Gmail; not sent again.",
      receipt: { account: ACCOUNT, to: ACCOUNT, gmailId: "100" },
    });
    expect(gmail.accepted).toHaveLength(1);
  });

  it("keeps an ambiguous send uncertain until Gmail was checked", async () => {
    const app = await open();
    await connect(app);
    await activate(app);
    gmail.next = "drop";
    const run = await completed(app);
    const send = app.publication.sendByKey(run.emailKey as string) as EmailSend;
    expect(send.state).toBe("uncertain");
    await expect(app.publication.declareNotSent(send.id)).rejects.toThrow("Check Gmail first");
    await app.sweep();

    expect(await app.publication.reconcile(send.id)).toMatchObject({ state: "sent", attempts: 1 });
    expect(gmail.accepted).toHaveLength(1);
  });

  it("waits for a Gmail account, then sends once when one is connected", async () => {
    const app = await open();
    await activate(app);
    const run = await completed(app);
    expect(app.publication.sendByKey(run.emailKey as string)).toMatchObject({
      state: "waiting",
      waitingFor: "connector",
      text: RESULT,
      account: null,
    });
    expect(gmail.accepted).toEqual([]);

    await connect(app);
    await app.sweep();
    expect(gmail.accepted).toHaveLength(1);
    expect(app.publication.sendByKey(run.emailKey as string)).toMatchObject({
      state: "sent",
      account: ACCOUNT,
    });
  });

  it("says first that a result rests on a partial research", async () => {
    const app = await open();
    await connect(app);
    await activate(app);
    now += 1_000;
    const [run] = await app.workflows.openRuns({
      routineId: "routine-1",
      routineName: "Supplier survey",
      occurrenceId: "occurrence-partial",
      trigger: "manual",
      botId: "chief",
      createdAt: new Date(now).toISOString(),
    });
    await app.workflows.settleInput(run.sourceKey, {
      state: "needs-review",
      reason: "Partial.",
      whoActs: "You",
      text: "Half an answer.",
      replyMessageId: "reply-partial",
    });
    await app.workflows.continuePartial(run.id, "routine-1");
    await app.workflows.idle();
    app.end(app.workflows.getRun(run.id) as WorkflowRun, { status: "completed", text: RESULT });
    await app.settle();
    expect(app.publication.sendByKey(run.emailKey as string)?.text).toBe(
      `Partial result: part of the delegated research is still pending.\n\n${RESULT}`,
    );
    expect(gmail.accepted).toHaveLength(1);
    // The result itself is what the agent wrote.
    expect(app.workflows.getRun(run.id)?.result?.text).toBe(RESULT);
  });

  it("sends nothing for a run that failed, was interrupted or needs review", async () => {
    const app = await open();
    await connect(app);
    await activate(app);

    const failed = await stepRunning(app);
    app.end(failed, { status: "failed", reason: "The turn failed." });
    const empty = await stepRunning(app);
    app.end(empty, { status: "completed", text: "   " });
    const interrupted = await stepRunning(app);
    app.end(interrupted, { status: "interrupted", reason: "Stopped." });
    now += 1_000;
    const [review] = await app.workflows.openRuns({
      routineId: "routine-1",
      routineName: "Supplier survey",
      occurrenceId: "occurrence-review",
      trigger: "manual",
      botId: "chief",
      createdAt: new Date(now).toISOString(),
    });
    await app.workflows.settleInput(review.sourceKey, {
      state: "needs-review",
      reason: "Delegated a research.",
      whoActs: "You",
      text: "Partial.",
      replyMessageId: "reply-review",
    });
    const [routineFailed] = await app.workflows.openRuns({
      routineId: "routine-1",
      routineName: "Supplier survey",
      occurrenceId: "occurrence-failed",
      trigger: "manual",
      botId: "chief",
      createdAt: new Date(now).toISOString(),
    });
    await app.workflows.settleInput(routineFailed.sourceKey, {
      state: "failed",
      reason: "The routine's turn failed.",
      whoActs: "You",
    });
    await app.sweep();
    // A run handed over without a result is ignored too.
    await app.bridge.handleRunCompleted(app.workflows.getRun(failed.id) as WorkflowRun);
    await app.settle();

    expect(app.publication.board().sends).toEqual([]);
    expect(gmail.accepted).toEqual([]);
  });

  it("sends one e-mail when a retried step completes", async () => {
    const app = await open();
    await connect(app);
    await activate(app);
    const run = await stepRunning(app);
    app.end(run, { status: "failed", reason: "The turn failed." });
    await app.settle();
    expect(app.publication.board().sends).toEqual([]);

    await app.workflows.retryStep(run.id);
    await app.workflows.idle();
    const retried = app.workflows.getRun(run.id) as WorkflowRun;
    expect(retried.step.attempt).toBe(2);
    app.end(retried, { status: "completed", text: RESULT });
    await app.settle();
    await app.sweep();

    expect(gmail.accepted).toHaveLength(1);
    expect(app.publication.sendByKey(run.emailKey as string)).toMatchObject({
      state: "sent",
      text: RESULT,
    });
  });

  it("sends nothing when the version does not ask for the e-mail", async () => {
    const app = await open();
    await connect(app);
    await activate(app, false);
    const run = await completed(app);
    await app.sweep();

    expect(run.result?.text).toBe(RESULT);
    expect(run.emailKey).toBeNull();
    expect(app.publication.board().sends).toEqual([]);
    expect(gmail.accepted).toEqual([]);
  });

  it("follows the version the run started on, not a later edit", async () => {
    const app = await open();
    await connect(app);
    const workflow = await activate(app, true);
    const withEmail = await stepRunning(app);
    // The option is switched off and activated while the run is working.
    const edited = await app.workflows.save({
      id: workflow.id,
      expectedRevision: workflow.revision,
      name: workflow.name,
      definition: {
        inputs: [{ kind: "routine-result", routineId: "routine-1" }],
        step: { kind: "ask-agent", botId: "writer", request: "Summarize it" },
        emailResult: false,
      },
    });
    await app.workflows.activate(edited.id, edited.revision);
    const withoutEmail = await stepRunning(app);
    app.end(withEmail, { status: "completed", text: RESULT });
    await app.settle();
    app.end(withoutEmail, { status: "completed", text: "Not mailed." });
    await app.settle();
    await app.sweep();

    expect(gmail.accepted).toHaveLength(1);
    expect(gmail.accepted[0].text).toContain(RESULT);
    expect(app.publication.board().sends).toHaveLength(1);
  });

  it("still sends the result of a run whose workflow was removed while it worked", async () => {
    const app = await open();
    await connect(app);
    const workflow = await activate(app);
    const run = await stepRunning(app);
    await app.workflows.remove(workflow.id);
    app.end(run, { status: "completed", text: RESULT });
    await app.settle();

    expect(gmail.accepted).toHaveLength(1);
    expect(app.publication.board().sends[0].source).toMatchObject({
      kind: "workflow",
      workflowName: "After the survey",
    });
  });

  it("leaves the routine's own e-mail alone: each is its own send", async () => {
    const app = await open();
    await connect(app);
    await activate(app);
    const routineSend = await app.publication.createRoutineSend({
      routineId: "routine-1",
      routineName: "Supplier survey",
      occurrenceId: "occurrence-1",
      trigger: "manual",
      identity: "by hand",
      botId: "chief",
      mailboxMessageId: null,
    });
    const run = await completed(app);
    await app.publication.replyReady(routineSend.key, {
      replyMessageId: "reply-1",
      text: "The survey.",
    });
    await app.sweep();

    expect(routineSend.key).toBe(routineSendKey("routine-1", "occurrence-1"));
    expect(gmail.accepted).toHaveLength(2);
    expect(new Set(gmail.accepted.map((message) => message.messageId)).size).toBe(2);
    expect(app.publication.sendByKey(routineSend.key)).toMatchObject({
      kind: "routine",
      state: "sent",
      text: "The survey.",
    });
    expect(app.publication.sendByKey(run.emailKey as string)).toMatchObject({
      kind: "workflow",
      state: "sent",
      text: RESULT,
    });
  });

  it("lets a refused send be retried by the person, once", async () => {
    const app = await open();
    await connect(app);
    await activate(app);
    gmail.next = "refuse";
    const run = await completed(app);
    const send = app.publication.sendByKey(run.emailKey as string) as EmailSend;
    expect(send.state).toBe("failed");
    await app.sweep();
    expect(gmail.accepted).toEqual([]);

    expect(await app.publication.retry(send.id)).toMatchObject({ state: "sent", attempts: 2 });
    expect(gmail.accepted).toHaveLength(1);
  });

  it("keeps a completed run past the history cap until its send exists, then sends once", async () => {
    // The completion event is lost, and the history overflows before the next start.
    const first = await open({ listen: false });
    await connect(first);
    await activate(first);
    const run = await completed(first);
    expect(first.publication.board().sends).toEqual([]);
    for (let index = 0; index < MAX_FINISHED_RUNS + 5; index += 1) {
      now += 1_000;
      occurrences += 1;
      const [other] = await first.workflows.openRuns({
        routineId: "routine-1",
        routineName: "Supplier survey",
        occurrenceId: `occurrence-${occurrences}`,
        trigger: "manual",
        botId: "chief",
        createdAt: new Date(now).toISOString(),
      });
      await first.workflows.settleInput(other.sourceKey, {
        state: "failed",
        reason: "The routine's turn failed.",
        whoActs: "You",
      });
    }
    expect(first.workflows.getRun(run.id)).toMatchObject({ result: { text: RESULT } });

    const second = await open();
    await second.sweep();
    expect(gmail.accepted).toHaveLength(1);
    expect(second.publication.sendByKey(run.emailKey as string)).toMatchObject({
      state: "sent",
      text: RESULT,
    });
    // Handed over: it stays only as the workflow's last complete result, and nothing is sent again.
    expect(second.workflows.getRun(run.id)).toMatchObject({ result: { text: RESULT } });
    const third = await open();
    await third.sweep();
    expect(gmail.accepted).toHaveLength(1);
    expect(third.publication.board().sends).toHaveLength(1);
  }, 30_000);

  it("creates a send that failed when the next run completes, one e-mail per run", async () => {
    const failCreates = { left: 1, calls: 0 };
    const app = await open({ failCreates });
    await connect(app);
    await activate(app);
    const first = await completed(app, "First result");
    expect(app.publication.sendByKey(first.emailKey as string)).toBeNull();
    expect(first.emailHandedAt).toBeUndefined();
    expect(gmail.accepted).toEqual([]);

    const second = await completed(app, "Second result");
    expect(gmail.accepted.map((message) => message.text.split("\n")[0]).sort()).toEqual([
      "First result",
      "Second result",
    ]);
    expect(app.publication.sendByKey(first.emailKey as string)).toMatchObject({ state: "sent" });
    expect(app.publication.sendByKey(second.emailKey as string)).toMatchObject({ state: "sent" });
    expect(app.workflows.getRun(first.id)?.emailHandedAt).toBeTruthy();
    expect(app.bridge.retryScheduled).toBe(false);
    // Nothing is sent again, by a sweep or by a restart.
    await app.sweep();
    await (await open()).sweep();
    expect(gmail.accepted).toHaveLength(2);
    app.bridge.stop();
  });

  it("tries a failed send again on a timer, without a restart, and sends once", async () => {
    const failCreates = { left: 2, calls: 0 };
    const app = await open({ failCreates, retryBaseMs: 5 });
    await connect(app);
    await activate(app);
    const run = await completed(app);
    expect(app.publication.sendByKey(run.emailKey as string)).toBeNull();
    expect(app.bridge.retryScheduled).toBe(true);

    await vi.waitFor(async () => {
      await app.settle();
      expect(app.publication.sendByKey(run.emailKey as string)).toMatchObject({ state: "sent" });
    });
    expect(failCreates.calls).toBe(3);
    expect(gmail.accepted).toHaveLength(1);
    expect(app.bridge.retryScheduled).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 40));
    await app.settle();
    expect(failCreates.calls).toBe(3);
    expect(gmail.accepted).toHaveLength(1);
  });

  it("gives up timed retries after a bounded number, until the next completion", async () => {
    const failCreates = { left: Number.POSITIVE_INFINITY, calls: 0 };
    const app = await open({ failCreates, retryBaseMs: 2, maxRetries: 2 });
    await connect(app);
    await activate(app);
    const run = await completed(app);
    await vi.waitFor(async () => {
      await app.settle();
      expect(failCreates.calls).toBe(3);
      expect(app.bridge.retryScheduled).toBe(false);
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(failCreates.calls).toBe(3);
    expect(gmail.accepted).toEqual([]);

    // It works again: the next completion creates both sends, one e-mail each.
    failCreates.left = 0;
    await completed(app, "Later result");
    expect(app.publication.sendByKey(run.emailKey as string)).toMatchObject({ state: "sent" });
    expect(gmail.accepted).toHaveLength(2);
    expect(app.bridge.retryScheduled).toBe(false);
  });

  it("records the handover of a run whose send already exists", async () => {
    const app = await open();
    await connect(app);
    await activate(app);
    const run = await completed(app);
    expect(app.workflows.getRun(run.id)?.emailHandedAt).toBeTruthy();
    expect(gmail.accepted).toHaveLength(1);
  });
});
