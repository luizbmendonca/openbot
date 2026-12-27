import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSnapshot } from "../../../shared/ipc";
import type { ResearchBoard, ResearchRun } from "../../../shared/research";
import type { WorkflowBoard, WorkflowRun, WorkflowStepSession } from "../../../shared/workflows";
import type { BotProfile } from "../data";
import { createResearchConversationStore } from "../research-conversations";
import { createWorkflowSessionStore, type WorkflowSessionStore } from "../workflow-sessions";
import { orderSubagentEntries, SubagentsPanel } from "./SubagentsPanel";

function bot(id: string, name: string): BotProfile {
  return {
    id,
    name,
    role: "",
    description: "",
    instructionsUpdatedAt: null,
    setup: null,
    notifications: true,
    model: "gpt-5.6-luna",
    reasoningEffort: "medium",
    threadId: null,
    accent: "neutral",
    avatarShape: "cercle",
    avatarColor: "orange",
    acceptsResearch: false,
    time: "now",
    preview: "",
  };
}

const BOTS = [bot("chief", "Chief"), bot("writer", "Writer")];
const STAMP = "2026-12-14T12:00:00.000Z";

function session(patch: Partial<WorkflowStepSession> = {}): WorkflowStepSession {
  return {
    id: "run-1-step-1",
    runId: "run-1",
    workflowId: "w1",
    botId: "writer",
    attempt: 1,
    title: "After the survey",
    status: "running",
    createdAt: STAMP,
    ...patch,
  };
}

function workflowRun(
  sessions: WorkflowStepSession[],
  patch: Partial<WorkflowRun> = {},
): WorkflowRun {
  const last = sessions.at(-1);
  return {
    id: "run-1",
    workflowId: "w1",
    workflowName: "After the survey",
    version: {
      inputs: [{ kind: "routine-result", routineId: "routine-1" }],
      step: { kind: "ask-agent", botId: "writer", request: "Summarize it" },
      emailResult: false,
      number: 1,
      activatedAt: STAMP,
    },
    sourceKey: "routine.routine-1.occurrence-1",
    inputs: [
      {
        routineId: "routine-1",
        routineName: "Daily survey",
        occurrenceId: "occurrence-1",
        trigger: "manual",
        botId: "chief",
        state: "completed",
        openedAt: STAMP,
        endedAt: STAMP,
        text: "The survey.",
        replyMessageId: "reply-1",
      },
    ],
    step: {
      botId: "writer",
      state: last?.status ?? "queued",
      attempt: last?.attempt ?? 0,
      sessionId: last?.id ?? null,
      threadId: null,
    },
    sessions,
    result: null,
    emailKey: null,
    createdAt: STAMP,
    ...patch,
  };
}

function researchRun(patch: Partial<ResearchRun> = {}): ResearchRun {
  return {
    id: "research-1",
    botId: "writer",
    question: "Compare the suppliers",
    route: "ephemeral",
    executorBotId: "writer",
    reason: "long pages",
    provider: "codex",
    model: "gpt-5.6-luna",
    childThreadId: null,
    childTurnId: null,
    status: "completed",
    pages: [],
    findings: [],
    contradictions: [],
    pending: [],
    deliveredMessageId: null,
    createdAt: "2026-12-14T11:00:00.000Z",
    ...patch,
  };
}

function stepSnapshot(sessionId: string, revision = 1): ConversationSnapshot {
  return {
    botId: "writer",
    threadId: "step-thread",
    activeTurnId: "turn-1",
    revision,
    messages: [
      {
        id: `${sessionId}:request`,
        author: "user",
        text: "Summarize it\n<routine_reply>The survey.</routine_reply>",
        createdAt: STAMP,
        status: "completed",
      },
    ],
  };
}

let snapshotFor: (sessionId: string) => ConversationSnapshot = (id) => stepSnapshot(id);

beforeEach(() => {
  snapshotFor = (id) => stepSnapshot(id);
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      research: { board: vi.fn(), conversation: vi.fn(async () => stepSnapshot("x")) },
      workflows: {
        session: vi.fn(async (sessionId: string) => snapshotFor(sessionId)),
        stopStep: vi.fn(async () => undefined),
      },
    },
  });
});

function renderSubagents(
  workflows: WorkflowBoard,
  options: { research?: ResearchBoard; botId?: string; selectedSessionId?: string } = {},
) {
  const [board, setBoard] = createSignal(workflows);
  const [selected, setSelected] = createSignal<string | null>(options.selectedSessionId ?? null);
  const [selectedRun, setSelectedRun] = createSignal<string | null>(null);
  const onAddToGroup = vi.fn();
  let sessions: WorkflowSessionStore | undefined;
  render(() => {
    sessions = createWorkflowSessionStore();
    return (
      <SubagentsPanel
        botId={options.botId ?? "writer"}
        bots={BOTS}
        board={options.research ?? { runs: [], revocations: {} }}
        conversations={createResearchConversationStore()}
        selectedRunId={selectedRun()}
        onSelectRun={setSelectedRun}
        workflowBoard={board()}
        workflowSessions={sessions}
        selectedSessionId={selected()}
        onSelectSession={setSelected}
        onClose={() => {}}
        onSelectAgent={() => {}}
        onOpenLink={() => {}}
        onPreview={() => {}}
        onAttachmentAction={() => {}}
        onAddToGroup={onAddToGroup}
      />
    );
  });
  if (!sessions) throw new Error("store not created");
  return { setBoard, selected, sessions, onAddToGroup };
}

describe("workflow step sessions in the Subagents tab", () => {
  it("adds one attempt to a group from its row, which still opens it, and from its chat", async () => {
    const first = session({ status: "failed" });
    const second = session({ id: "run-1-step-2", attempt: 2, status: "completed" });
    const { selected, onAddToGroup } = renderSubagents({
      workflows: [],
      runs: [workflowRun([first, second])],
    });
    const added = (id: string, attempt: number) => ({
      origin: { kind: "step", id },
      name: `After the survey · attempt ${attempt}`,
    });
    const name = (attempt: number) =>
      `Add workflow step After the survey, attempt ${attempt} to group…`;
    await fireEvent.click(screen.getByRole("button", { name: name(2) }));
    expect(onAddToGroup).toHaveBeenLastCalledWith(added("run-1-step-2", 2));
    expect(selected()).toBeNull();
    const row = screen
      .getAllByTestId("workflow-session-row")
      .find((item) => item.dataset.sessionId === "run-1-step-1") as HTMLElement;
    await fireEvent.click(row);
    const pane = await screen.findByTestId("workflow-session-pane");
    await fireEvent.click(within(pane).getByRole("button", { name: "Add to group…" }));
    expect(onAddToGroup).toHaveBeenLastCalledWith(added("run-1-step-1", 1));
  });

  it("adds the attempt, not its second session, when the answer to its research is added", async () => {
    const first = session({ status: "completed" });
    const answer = session({ id: "run-1-step-1-answer", kind: "answer", status: "completed" });
    const { onAddToGroup } = renderSubagents({
      workflows: [],
      runs: [workflowRun([first, answer])],
    });
    for (const button of screen.getAllByRole("button", { name: /^Add workflow step / })) {
      await fireEvent.click(button);
      expect(onAddToGroup).toHaveBeenLastCalledWith({
        origin: { kind: "step", id: "run-1-step-1" },
        name: "After the survey · attempt 1",
      });
    }
    expect(onAddToGroup).toHaveBeenCalledTimes(2);
  });

  it("lists the agent's step sessions next to its research sessions, labelled Workflow step", () => {
    const first = session({ status: "interrupted", createdAt: "2026-12-14T10:00:00.000Z" });
    const second = session({
      id: "run-1-step-2",
      attempt: 2,
      status: "running",
      createdAt: "2026-12-14T12:30:00.000Z",
    });
    renderSubagents(
      { workflows: [], runs: [workflowRun([first, second])] },
      { research: { runs: [researchRun()], revocations: {} } },
    );

    const rows = within(screen.getByTestId("subagents-list")).getAllByRole("button", {
      name: /^Open /,
    });
    // Running first, then the newest: the running step, the research, the older attempt.
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Open workflow step After the survey",
      "Open subagent Compare the suppliers",
      "Open workflow step After the survey",
    ]);
    expect(rows[0]).toHaveTextContent("Workflow step · attempt 2");
    expect(within(rows[0]).getByTestId("workflow-session-status")).toHaveTextContent("running");
    expect(rows[2]).toHaveTextContent("Workflow step");
    expect(within(rows[2]).getByTestId("workflow-session-status")).toHaveTextContent("interrupted");
    expect(rows[1]).not.toHaveTextContent("Workflow step");
  });

  it("lists a step session only under the agent that ran it", () => {
    renderSubagents({ workflows: [], runs: [workflowRun([session()])] }, { botId: "chief" });
    expect(screen.getByText(/No subagents yet/)).toBeInTheDocument();
    expect(screen.queryByTestId("workflow-session-row")).not.toBeInTheDocument();
  });

  it("opens a step session and follows it live, then shows how it ended", async () => {
    const { setBoard, selected, sessions } = renderSubagents({
      workflows: [],
      runs: [workflowRun([session()])],
    });
    await fireEvent.click(screen.getByTestId("workflow-session-row"));
    expect(selected()).toBe("run-1-step-1");

    const pane = await screen.findByTestId("workflow-session-pane");
    await waitFor(() =>
      expect(window.openbot.workflows.session).toHaveBeenCalledWith("run-1-step-1"),
    );
    expect(await within(pane).findByText(/Summarize it/)).toBeInTheDocument();
    expect(pane).toHaveTextContent("Workflow step · attempt 1 · routine “Daily survey”");
    expect(pane).toHaveTextContent("main conversation receives nothing");
    expect(within(pane).getByRole("status", { name: "Step is working" })).toBeInTheDocument();

    for (const [delta, revision] of [
      ["Three ", 2],
      ["lines.", 3],
    ] as const) {
      sessions.handleEvent({
        type: "workflow-session-delta",
        sessionId: "run-1-step-1",
        messageId: "agent-live",
        delta,
        createdAt: "2026-12-14T12:00:01.000Z",
        revision,
      });
    }
    expect(await within(pane).findByText("Three lines.")).toBeInTheDocument();
    // Events of another session do not land in this chat.
    sessions.handleEvent({
      type: "workflow-session-delta",
      sessionId: "other-session",
      messageId: "agent-live",
      delta: "ELSEWHERE",
      createdAt: "2026-12-14T12:00:02.000Z",
      revision: 9,
    });
    expect(within(pane).queryByText(/ELSEWHERE/)).not.toBeInTheDocument();

    const failed = session({ status: "failed" });
    setBoard({
      workflows: [],
      runs: [
        workflowRun([failed], {
          step: {
            botId: "writer",
            state: "failed",
            attempt: 1,
            sessionId: failed.id,
            threadId: null,
            reason: "The step's turn failed.",
          },
        }),
      ],
    });
    await waitFor(() =>
      expect(within(pane).getByTestId("workflow-session-status")).toHaveTextContent("failed"),
    );
    expect(pane).toHaveTextContent("The step's turn failed.");
    expect(within(pane).queryByRole("status", { name: "Step is working" })).not.toBeInTheDocument();

    await fireEvent.click(within(pane).getByRole("button", { name: "Back to subagents" }));
    expect(selected()).toBeNull();
    expect(await screen.findByTestId("subagents-list")).toBeInTheDocument();
  });

  it("stops the working step from its session, and offers it only while it works", async () => {
    const { setBoard } = renderSubagents(
      { workflows: [], runs: [workflowRun([session()])] },
      { selectedSessionId: "run-1-step-1" },
    );
    const pane = await screen.findByTestId("workflow-session-pane");
    vi.mocked(window.openbot.workflows.stopStep).mockRejectedValueOnce(
      new Error("This step is not working now."),
    );
    await fireEvent.click(within(pane).getByRole("button", { name: "Stop step" }));
    expect(await within(pane).findByRole("alert")).toHaveTextContent("not working now");

    await fireEvent.click(within(pane).getByRole("button", { name: "Stop step" }));
    await waitFor(() => expect(window.openbot.workflows.stopStep).toHaveBeenCalledTimes(2));
    expect(window.openbot.workflows.stopStep).toHaveBeenLastCalledWith("run-1");

    setBoard({ workflows: [], runs: [workflowRun([session({ status: "interrupted" })])] });
    await waitFor(() =>
      expect(within(pane).queryByRole("button", { name: "Stop step" })).toBeNull(),
    );
    expect(within(pane).getByTestId("workflow-session-status")).toHaveTextContent("interrupted");
  });

  it("says so when a step session cannot be read", async () => {
    vi.mocked(window.openbot.workflows.session).mockRejectedValueOnce(
      new Error("Step session not found."),
    );
    renderSubagents(
      { workflows: [], runs: [workflowRun([session({ status: "completed" })])] },
      { selectedSessionId: "run-1-step-1" },
    );
    const pane = await screen.findByTestId("workflow-session-pane");
    expect(await within(pane).findByRole("alert")).toHaveTextContent("Step session not found.");
    // Opening a session reads its chat once.
    expect(window.openbot.workflows.session).toHaveBeenCalledTimes(1);
  });
});

describe("orderSubagentEntries", () => {
  it("puts what is running first, then the newest of either kind", () => {
    const entries = orderSubagentEntries(
      [
        researchRun({ id: "r-old", createdAt: "2026-12-14T08:00:00.000Z" }),
        researchRun({ id: "r-live", status: "running", createdAt: "2026-12-14T09:00:00.000Z" }),
      ],
      [
        session({ id: "s-done", status: "completed", createdAt: "2026-12-14T10:00:00.000Z" }),
        session({ id: "s-live", status: "running", createdAt: "2026-12-14T07:00:00.000Z" }),
      ],
    );
    expect(entries.map((entry) => entry.id)).toEqual(["r-live", "s-live", "s-done", "r-old"]);
  });
});
