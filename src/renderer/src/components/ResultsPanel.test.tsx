import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailSend } from "../../../shared/email";
import type { Workflow, WorkflowBoard, WorkflowRun } from "../../../shared/workflows";
import { ResultsPanel, resultsOf } from "./ResultsPanel";

const ACCOUNT = "owner@gmail.com";
const STAMP = "2026-12-14T12:00:00.000Z";
const VERSION = {
  inputs: [{ kind: "routine-result" as const, routineId: "routine-1" }],
  step: { kind: "ask-agent" as const, botId: "writer", request: "Summarize it" },
  emailResult: false,
  number: 1,
  activatedAt: STAMP,
};
const BOTS: Record<string, string> = { chief: "Chief", writer: "Writer" };

function workflow(id: string, name: string): Workflow {
  return {
    id,
    name,
    revision: 2,
    draft: null,
    active: VERSION,
    paused: false,
    review: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** A completed run with its result; `minute` orders the results. */
function result(
  id: string,
  workflowId: string,
  workflowName: string,
  minute: number,
  patch: Partial<WorkflowRun> = {},
): WorkflowRun {
  const at = `2026-12-14T12:${String(minute).padStart(2, "0")}:00.000Z`;
  const sessionId = `${id}-step-1`;
  return {
    id,
    workflowId,
    workflowName,
    version: VERSION,
    sourceKey: `routine.routine-1.occurrence-${id}`,
    inputs: [
      {
        routineId: "routine-1",
        routineName: "Daily survey",
        occurrenceId: `occurrence-${id}`,
        trigger: "manual",
        botId: "chief",
        state: "completed",
        openedAt: STAMP,
        endedAt: STAMP,
        replyMessageId: `reply-${id}`,
        text: "The survey.",
      },
    ],
    step: {
      botId: "writer",
      state: "completed",
      attempt: 1,
      sessionId,
      threadId: "thread",
      startedAt: STAMP,
      endedAt: at,
    },
    sessions: [
      {
        id: sessionId,
        runId: id,
        workflowId,
        botId: "writer",
        attempt: 1,
        title: workflowName,
        status: "completed",
        createdAt: STAMP,
        finishedAt: at,
      },
    ],
    result: { text: `Result of ${id}`, at, sessionId },
    emailKey: null,
    createdAt: STAMP,
    ...patch,
  };
}

function emailSend(patch: Partial<EmailSend> = {}): EmailSend {
  return {
    id: "send-1",
    key: "workflow.w1.run-b",
    kind: "workflow",
    source: {
      kind: "workflow",
      workflowId: "w1",
      workflowName: "After the survey",
      runId: "run-b",
    },
    botId: "writer",
    mailboxMessageId: null,
    replyMessageId: null,
    text: "Result of run-b",
    textSha256: "digest",
    account: ACCOUNT,
    to: ACCOUNT,
    proposedTo: null,
    rfcMessageId: "<bastion.1@gmail.com>",
    state: "sent",
    waitingFor: null,
    detail: null,
    attempts: 1,
    lastAttemptAt: STAMP,
    notFoundAt: null,
    receipt: { account: ACCOUNT, to: ACCOUNT, acceptedAt: STAMP, gmailId: "179001" },
    createdAt: STAMP,
    updatedAt: STAMP,
    ...patch,
  };
}

let stored: WorkflowBoard;

function renderPanel(
  options: { emailSends?: Record<string, EmailSend>; bots?: Record<string, string> } = {},
) {
  const handlers = {
    onClose: vi.fn(),
    onOpenSourceReply: vi.fn(),
    onOpenStepSession: vi.fn(),
    onOpenRun: vi.fn(),
  };
  const bots = options.bots ?? BOTS;
  let setBoard: (board: WorkflowBoard) => void = () => undefined;
  let setSends: (sends: Record<string, EmailSend>) => void = () => undefined;
  render(() => {
    const [board, changeBoard] = createSignal<WorkflowBoard | null>(null);
    const [sends, changeSends] = createSignal(options.emailSends ?? {});
    setBoard = changeBoard;
    setSends = changeSends;
    return (
      <ResultsPanel
        board={board()}
        onBoardChange={changeBoard}
        emailSends={sends()}
        agentName={(botId) => bots[botId] ?? null}
        {...handlers}
      />
    );
  });
  return { ...handlers, setBoard, setSends };
}

const items = async () => {
  const list = await screen.findByRole("list", { name: "Results" });
  return within(list).getAllByRole("listitem");
};

beforeEach(() => {
  stored = {
    workflows: [workflow("w1", "After the survey"), workflow("w2", "Weekly digest")],
    runs: [
      result("run-a", "w1", "After the survey", 1),
      result("run-b", "w1", "After the survey", 5, { emailKey: "workflow.w1.run-b" }),
      result("run-c", "w2", "Weekly digest", 3),
      // A run still working, and a failed one: neither has a result.
      result("run-d", "w1", "After the survey", 9, {
        result: null,
        step: { botId: "writer", state: "running", attempt: 1, sessionId: "s", threadId: "t" },
      }),
      result("run-e", "w2", "Weekly digest", 8, {
        result: null,
        step: { botId: "writer", state: "failed", attempt: 1, sessionId: "s", threadId: null },
      }),
    ],
  };
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      workflows: { board: vi.fn(async () => structuredClone(stored)) },
      email: { retry: vi.fn(), reconcile: vi.fn(), declareNotSent: vi.fn(), confirm: vi.fn() },
    },
  });
});

describe("ResultsPanel", () => {
  it("marks a result that rests on a partial research", async () => {
    const partial = stored.runs[0];
    partial.inputs[0].partial = "accepted";
    renderPanel();
    await items();
    const marked = screen.getAllByTestId("result-partial");
    expect(marked).toHaveLength(1);
    expect(marked[0]).toHaveTextContent("Partial result");
    expect(marked[0].closest("[data-run-id]")).toHaveAttribute("data-run-id", "run-a");
  });

  it("lists each run's result, newest first, with its workflow, time and state", async () => {
    renderPanel();
    expect(await screen.findByRole("dialog", { name: "Results" })).toBeVisible();
    const rows = await items();
    expect(rows.map((row) => row.dataset.runId)).toEqual(["run-b", "run-c", "run-a"]);
    expect(rows[0]).toHaveTextContent("After the survey");
    expect(rows[0]).toHaveTextContent("Result of run-b");
    expect(rows[0]).toHaveTextContent("Completed");
    expect(rows[0]).toHaveTextContent(new Date("2026-12-14T12:05:00.000Z").toLocaleString());
    expect(rows[0]).toHaveTextContent("by Writer");
    expect(rows[1]).toHaveTextContent("Weekly digest");
    expect(screen.queryByText("Result of run-d")).not.toBeInTheDocument();
  });

  it("says so when there is no result yet", async () => {
    stored = { workflows: stored.workflows, runs: [] };
    renderPanel();
    expect(await screen.findByText(/No results yet/)).toBeVisible();
    expect(screen.queryByLabelText("Filter by workflow")).not.toBeInTheDocument();
    expect(window.openbot.workflows.board).toHaveBeenCalledTimes(1);
  });

  it("shows the history of one workflow behind the filter", async () => {
    renderPanel();
    await items();
    const filter = screen.getByLabelText("Filter by workflow") as HTMLSelectElement;
    expect([...filter.options].map((option) => option.textContent)).toEqual([
      "All workflows",
      "After the survey",
      "Weekly digest",
    ]);
    await fireEvent.change(filter, { target: { value: "w1" } });
    expect((await items()).map((row) => row.dataset.runId)).toEqual(["run-b", "run-a"]);
    await fireEvent.change(filter, { target: { value: "w2" } });
    expect((await items()).map((row) => row.dataset.runId)).toEqual(["run-c"]);
    await fireEvent.change(filter, { target: { value: "" } });
    expect(await items()).toHaveLength(3);
  });

  it("keeps the results of a removed workflow, under the name its runs had", async () => {
    stored.workflows = [workflow("w1", "After the survey")];
    const { setBoard } = renderPanel();
    const rows = await items();
    expect(rows.map((row) => row.dataset.runId)).toEqual(["run-b", "run-c", "run-a"]);
    expect(rows[1]).toHaveTextContent("Weekly digest");
    expect(rows[1]).toHaveTextContent("workflow removed");
    expect(rows[0]).not.toHaveTextContent("workflow removed");
    const filter = screen.getByLabelText("Filter by workflow") as HTMLSelectElement;
    expect([...filter.options].map((option) => option.textContent)).toContain(
      "Weekly digest (removed)",
    );
    await fireEvent.change(filter, { target: { value: "w2" } });
    expect((await items()).map((row) => row.dataset.runId)).toEqual(["run-c"]);

    // The filtered workflow loses its last result (old runs are dropped): everything shows again.
    setBoard({ ...stored, runs: stored.runs.filter((run) => run.id !== "run-c") });
    expect((await items()).map((row) => row.dataset.runId)).toEqual(["run-b", "run-a"]);
  });

  it("opens the source reply, the step session and the run of a result", async () => {
    const handlers = renderPanel();
    const [first] = await items();
    await fireEvent.click(within(first).getByRole("button", { name: "Open source reply" }));
    await fireEvent.click(within(first).getByRole("button", { name: "Open step session" }));
    await fireEvent.click(within(first).getByRole("button", { name: "Open run" }));
    expect(handlers.onOpenSourceReply).toHaveBeenCalledWith(
      expect.objectContaining({ id: "run-b" }),
      expect.objectContaining({ botId: "chief" }),
    );
    expect(handlers.onOpenStepSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "run-b" }),
      "run-b-step-1",
    );
    expect(handlers.onOpenRun).toHaveBeenCalledWith(expect.objectContaining({ id: "run-b" }));
  });

  it("does not offer the conversation of a deleted agent, but opens its saved session and the run", async () => {
    renderPanel({ bots: {} });
    const [first] = await items();
    expect(within(first).getByRole("button", { name: "Open source reply" })).toBeDisabled();
    // The saved session of a deleted agent still opens.
    const session = within(first).getByRole("button", { name: "Open step session" });
    expect(session).toBeEnabled();
    expect(session).toHaveAttribute(
      "title",
      "The step's agent was deleted. The session opens as it was saved.",
    );
    expect(within(first).getByRole("button", { name: "Open run" })).toBeEnabled();
    expect(first).toHaveTextContent("by a deleted agent");
  });

  it("shows the e-mail state and receipt only for a result that is sent by e-mail", async () => {
    const { setSends } = renderPanel();
    const rows = await items();
    // The send is created right after the result: until then the row says it is on its way.
    expect(within(rows[0]).getByTestId("result-email")).toHaveTextContent("Email: being prepared");
    expect(within(rows[1]).queryByTestId("result-email")).not.toBeInTheDocument();

    setSends({
      "workflow.w1.run-b": emailSend({
        state: "waiting",
        waitingFor: "connector",
        receipt: null,
        to: null,
        detail: "Waiting for a connected Gmail account.",
      }),
    });
    const waiting = within((await items())[0]).getByTestId("result-email");
    expect(waiting).toHaveTextContent("Waiting for Gmail");

    setSends({ "workflow.w1.run-b": emailSend() });
    const sent = within((await items())[0]).getByTestId("result-email");
    expect(sent).toHaveTextContent("Sent");
    expect(sent).toHaveTextContent(`Sent from ${ACCOUNT} to ${ACCOUNT}`);
    expect(sent).toHaveTextContent("Gmail id 179001");
  });

  it("offers checking Gmail for an uncertain send, and trying a failed one again", async () => {
    const { setSends } = renderPanel({
      emailSends: {
        "workflow.w1.run-b": emailSend({
          state: "uncertain",
          receipt: null,
          detail: "App restarted during send; check Gmail before sending again.",
        }),
      },
    });
    const uncertain = within((await items())[0]).getByTestId("result-email");
    expect(uncertain).toHaveTextContent("Uncertain");
    expect(uncertain).toHaveTextContent("check Gmail before sending again");
    expect(within(uncertain).queryByRole("button", { name: /send again/ })).not.toBeInTheDocument();
    await fireEvent.click(within(uncertain).getByRole("button", { name: "Check in Gmail" }));
    expect(window.openbot.email.reconcile).toHaveBeenCalledWith("send-1");

    setSends({
      "workflow.w1.run-b": emailSend({ state: "failed", receipt: null, detail: "Not sent: 550" }),
    });
    const failed = within((await items())[0]).getByTestId("result-email");
    await fireEvent.click(within(failed).getByRole("button", { name: "Try again" }));
    expect(window.openbot.email.retry).toHaveBeenCalledWith("send-1");
  });
});

describe("resultsOf", () => {
  it("lists an incomplete round, and keeps the last complete result of its workflow below it", async () => {
    const complete = result("round-1", "w1", "After the survey", 1, {
      sourceKey: "round.2026-12-13",
      round: {
        date: "2026-12-13",
        zone: "UTC",
        opensAt: "2026-12-13T07:00:00.000Z",
        deadlineAt: "2026-12-13T09:00:00.000Z",
        cutAt: "2026-12-14T07:00:00.000Z",
        status: "ready",
        extra: [],
      },
    });
    const incomplete = result("round-2", "w1", "After the survey", 0, {
      sourceKey: "round.2026-12-14",
      result: null,
      step: { botId: "writer", state: "pending", attempt: 0, sessionId: null, threadId: null },
      sessions: [],
      emailKey: "workflow.w1.round-2",
      inputs: [
        complete.inputs[0],
        {
          routineId: "routine-2",
          routineName: "Inbox",
          occurrenceId: null,
          botId: "chief",
          state: "expected",
          openedAt: STAMP,
        },
      ],
      round: {
        date: "2026-12-14",
        zone: "UTC",
        opensAt: "2026-12-14T07:00:00.000Z",
        deadlineAt: "2026-12-14T09:00:00.000Z",
        cutAt: "2026-12-15T07:00:00.000Z",
        status: "archived",
        closedAt: "2026-12-15T07:00:00.000Z",
        extra: [],
      },
    });
    // Still open before its deadline: not listed yet.
    const waiting = result("round-3", "w1", "After the survey", 0, {
      result: null,
      round: {
        ...(incomplete.round as NonNullable<WorkflowRun["round"]>),
        status: "open",
        deadlineAt: "2999-01-01T00:00:00.000Z",
        date: "2026-12-15",
      },
      inputs: incomplete.inputs,
    });
    stored = { workflows: stored.workflows, runs: [waiting, incomplete, complete] };
    const { onOpenSourceReply } = renderPanel();
    const rows = await items();
    expect(rows.map((row) => row.dataset.runId)).toEqual(["round-2", "round-1"]);
    expect(rows[0]).toHaveTextContent("Round Dec 14");
    expect(rows[0]).toHaveTextContent("Incomplete");
    expect(within(rows[0]).getByTestId("result-incomplete")).toHaveTextContent(
      "1 of 2 — missing “Inbox”. No step ran and no e-mail was sent",
    );
    expect(within(rows[0]).queryByTestId("result-email")).toBeNull();
    expect(within(rows[0]).getByRole("button", { name: "Open step session" })).toBeDisabled();
    // Each source reply is named by its routine, in the visible text and the accessible name.
    const inbox = within(rows[0]).getByRole("button", { name: "Open “Inbox” reply" });
    const survey = within(rows[0]).getByRole("button", { name: "Open “Daily survey” reply" });
    expect(inbox).toHaveTextContent("Open “Inbox” reply");
    expect(survey).toHaveTextContent("Open “Daily survey” reply");
    expect(inbox).not.toHaveAttribute("aria-label");
    expect(within(rows[0]).queryByRole("button", { name: "Open source reply" })).toBeNull();
    expect(inbox).toBeDisabled();
    await fireEvent.click(survey);
    expect(onOpenSourceReply).toHaveBeenCalledWith(
      expect.objectContaining({ id: "round-2" }),
      expect.objectContaining({ routineId: "routine-1" }),
    );
    expect(rows[1]).toHaveTextContent("Result of round-1");
    expect(rows[1]).toHaveTextContent("Round Dec 13");
    expect(resultsOf(stored, Date.parse("2999-01-02T00:00:00.000Z")).map((run) => run.id)).toEqual([
      "round-3",
      "round-2",
      "round-1",
    ]);
  });

  it("is empty without a board", () => {
    expect(resultsOf(null)).toEqual([]);
  });
});
