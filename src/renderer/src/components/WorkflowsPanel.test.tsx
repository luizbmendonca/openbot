import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailSend } from "../../../shared/email";
import type { Routine, RoutineBoard } from "../../../shared/routines";
import type {
  Workflow,
  WorkflowBoard,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowSaveInput,
} from "../../../shared/workflows";
import { describeVersion, WorkflowsPanel } from "./WorkflowsPanel";

const BOTS = [
  { id: "chief", name: "Chief" },
  { id: "writer", name: "Writer" },
];

const STAMP = "2026-12-14T12:00:00.000Z";

function routine(id: string, name: string): Routine {
  return {
    id,
    name,
    botId: "chief",
    text: "Survey WORKFLOW-SYNTH-11",
    schedule: null,
    requiresApproval: false,
    emailResult: false,
    endsAt: null,
    version: 1,
    checkedAt: 0,
    webhookKey: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

const ROUTINES = [routine("routine-1", "Daily survey"), routine("routine-2", "Weekly digest")];

const DEFINITION: WorkflowDefinition = {
  inputs: [{ kind: "routine-result", routineId: "routine-1" }],
  step: { kind: "ask-agent", botId: "writer", request: "Summarize it" },
  emailResult: false,
};

function workflow(patch: Partial<Workflow> = {}): Workflow {
  return {
    id: "w1",
    name: "After the survey",
    revision: 2,
    draft: null,
    active: { ...DEFINITION, number: 1, activatedAt: STAMP },
    paused: false,
    review: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...patch,
  };
}

/** A small stand-in for the service: enough to follow save, activate, pause and remove. */
let stored: Workflow[] = [];
let runs: WorkflowRun[] = [];
const board = (): WorkflowBoard => structuredClone({ workflows: stored, runs });

function find(id: string): Workflow {
  const found = stored.find((candidate) => candidate.id === id);
  if (!found) throw new Error("Unknown workflow.");
  return found;
}

function renderPanel(
  options: {
    initial?: WorkflowBoard | null;
    emailAccount?: string | null;
    startFromRoutineId?: string;
    startFromRunId?: string;
    emailSends?: Record<string, EmailSend>;
    routines?: Routine[];
    routineBoard?: RoutineBoard | null;
    bots?: typeof BOTS;
    /** Agents and threads by id; the agents alone by default. */
    owners?: Record<string, string>;
  } = {},
) {
  const onClose = vi.fn();
  const onOpenSourceReply = vi.fn();
  const onOpenStepSession = vi.fn();
  const onOpenResearch = vi.fn();
  let setBoard: (board: WorkflowBoard) => void = () => undefined;
  render(() => {
    const [value, setValue] = createSignal<WorkflowBoard | null>(options.initial ?? null);
    setBoard = setValue;
    return (
      <WorkflowsPanel
        bots={options.bots ?? BOTS}
        ownerName={(botId) =>
          options.owners?.[botId] ??
          (options.bots ?? BOTS).find((bot) => bot.id === botId)?.name ??
          null
        }
        routines={options.routines ?? ROUTINES}
        routineBoard={options.routineBoard ?? null}
        board={value()}
        onBoardChange={setValue}
        emailAccount={options.emailAccount ?? null}
        startFromRoutineId={options.startFromRoutineId}
        startFromRunId={options.startFromRunId}
        emailSends={options.emailSends}
        onOpenSourceReply={onOpenSourceReply}
        onOpenStepSession={onOpenStepSession}
        onOpenResearch={onOpenResearch}
        onClose={onClose}
      />
    );
  });
  return {
    onClose,
    onOpenSourceReply,
    onOpenStepSession,
    onOpenResearch,
    setBoard: (next: WorkflowBoard) => setBoard(next),
  };
}

beforeEach(() => {
  stored = [];
  runs = [];
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      workflows: {
        board: vi.fn(async () => board()),
        save: vi.fn(async (input: WorkflowSaveInput) => {
          if (!input.id) {
            const created = workflow({
              id: `w${stored.length + 1}`,
              name: input.name,
              revision: 1,
              draft: input.definition,
              active: null,
            });
            stored = [created, ...stored];
            return structuredClone(created);
          }
          const existing = find(input.id);
          if (existing.revision !== input.expectedRevision) throw new Error("stale");
          existing.name = input.name;
          existing.draft = input.definition;
          existing.revision += 1;
          return structuredClone(existing);
        }),
        activate: vi.fn(async (id: string, expectedRevision: number) => {
          const existing = find(id);
          if (existing.revision !== expectedRevision || !existing.draft) throw new Error("stale");
          existing.active = {
            ...existing.draft,
            number: (existing.active?.number ?? 0) + 1,
            activatedAt: STAMP,
          };
          existing.draft = null;
          existing.revision += 1;
          return structuredClone(existing);
        }),
        discardDraft: vi.fn(async (id: string) => {
          const existing = find(id);
          existing.draft = null;
          existing.revision += 1;
          return structuredClone(existing);
        }),
        setPaused: vi.fn(async (id: string, paused: boolean) => {
          const existing = find(id);
          existing.paused = paused;
          existing.revision += 1;
          return structuredClone(existing);
        }),
        remove: vi.fn(async (id: string) => {
          stored = stored.filter((candidate) => candidate.id !== id);
          return board();
        }),
        retryStep: vi.fn(),
        stopStep: vi.fn(),
        closeRound: vi.fn(async () => ({})),
        rerunSource: vi.fn(async () => ({})),
        continuePartial: vi.fn(async () => ({})),
        session: vi.fn(),
      },
    },
  });
});

async function fillNewWorkflow(): Promise<HTMLElement> {
  await fireEvent.click(await screen.findByRole("button", { name: "New workflow" }));
  const form = screen.getByRole("form", { name: "New workflow" });
  await fireEvent.input(within(form).getByLabelText("Name"), {
    target: { value: "After the survey" },
  });
  await fireEvent.change(within(form).getByLabelText("Routine"), {
    target: { value: "routine-1" },
  });
  await fireEvent.change(within(form).getByLabelText("Agent"), { target: { value: "writer" } });
  await fireEvent.input(within(form).getByLabelText("Request"), {
    target: { value: "Summarize it" },
  });
  return form;
}

describe("WorkflowsPanel", () => {
  it("says that workflows run only while Bastion is open, and lists none at first", async () => {
    const { onClose } = renderPanel();
    expect(screen.getByRole("heading", { name: "Workflows" })).toBeInTheDocument();
    expect(screen.getByText(/Workflows run only while Bastion is open/)).toBeInTheDocument();
    expect(await screen.findByText("No workflows yet.")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("builds a workflow from its three blocks, previews the plan and activates it", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "New workflow" }));
    const form = screen.getByRole("form", { name: "New workflow" });
    for (const block of ["Use routine result", "Ask the agent", "Results"]) {
      expect(within(form).getByRole("heading", { name: block })).toBeInTheDocument();
    }
    // Exactly one input and one step: there is nothing to add a step with.
    expect(within(form).queryByRole("button", { name: /step/i })).not.toBeInTheDocument();
    const activate = within(form).getByRole("button", { name: "Activate" });
    expect(activate).toBeDisabled();
    expect(within(form).getByText(/Nothing runs until Activate/)).toBeInTheDocument();

    await fireEvent.input(within(form).getByLabelText("Name"), {
      target: { value: "After the survey" },
    });
    expect(within(form).getByText(/To activate: Choose the routine/)).toBeInTheDocument();
    await fireEvent.change(within(form).getByLabelText("Routine"), {
      target: { value: "routine-1" },
    });
    expect(within(form).getByText(/To activate: Choose the agent/)).toBeInTheDocument();
    await fireEvent.change(within(form).getByLabelText("Agent"), { target: { value: "writer" } });
    expect(within(form).getByText(/To activate: Write what to ask/)).toBeInTheDocument();
    expect(activate).toBeDisabled();
    await fireEvent.input(within(form).getByLabelText("Request"), {
      target: { value: "Summarize it" },
    });
    expect(within(form).queryByText(/To activate:/)).not.toBeInTheDocument();

    const plan = within(form).getByRole("region", { name: "Plan preview" });
    expect(within(plan).getByText(/the routine “Daily survey”/)).toHaveTextContent(
      "never triggers it",
    );
    expect(within(plan).getByText(/The agent “Writer” receives your request/)).toHaveTextContent(
      "“Summarize it”",
    );
    expect(within(plan).getByText(/The result appears in Results/)).toBeInTheDocument();
    expect(within(plan).getByText("The result is not sent by e-mail.")).toBeInTheDocument();

    await fireEvent.click(activate);
    await waitFor(() => expect(window.openbot.workflows.activate).toHaveBeenCalledWith("w1", 1));
    expect(window.openbot.workflows.save).toHaveBeenCalledWith({
      name: "After the survey",
      definition: DEFINITION,
    });

    const list = await screen.findByRole("region", { name: "Workflows" });
    expect(within(list).getByText("After the survey")).toBeInTheDocument();
    expect(within(list).getByTestId("workflow-state-w1")).toHaveTextContent("Active");
    expect(within(list).getByText("Version 1 active")).toBeInTheDocument();
    expect(within(list).getByText("After routine: Daily survey · Ask: Writer")).toBeInTheDocument();
    expect(within(list).getByText("No runs yet")).toBeInTheDocument();
  });

  it("saves a draft without activating it", async () => {
    renderPanel();
    const form = await fillNewWorkflow();
    await fireEvent.click(within(form).getByRole("button", { name: "Save draft" }));
    const list = await screen.findByRole("region", { name: "Workflows" });
    expect(window.openbot.workflows.activate).not.toHaveBeenCalled();
    expect(within(list).getByTestId("workflow-state-w1")).toHaveTextContent("Draft");
    expect(within(list).getByText("Not activated yet")).toBeInTheDocument();
    // A draft never activated can be neither paused nor discarded, only edited or removed.
    expect(within(list).queryByRole("button", { name: /Pause/ })).not.toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: /Discard/ })).not.toBeInTheDocument();
  });

  it("warns that Gmail is not connected when the result goes by email, and still activates", async () => {
    renderPanel({ emailAccount: null });
    const form = await fillNewWorkflow();
    // Nothing to warn about until the option is ticked.
    expect(within(form).queryByText(/Gmail is not connected/)).not.toBeInTheDocument();
    await fireEvent.click(within(form).getByLabelText("Send the result by email"));
    // Right under the checkbox, and again in the plan.
    const beside = within(form).getByTestId("workflow-email-warning");
    expect(beside).toBeVisible();
    expect(beside).toHaveTextContent(/Gmail is not connected\. You can activate now/);
    expect(beside.previousElementSibling).toContainElement(
      within(form).getByLabelText("Send the result by email"),
    );
    const plan = within(form).getByRole("region", { name: "Plan preview" });
    expect(within(plan).getByText(/to your own Gmail account\./)).toBeInTheDocument();
    expect(within(plan).getByText(/Gmail is not connected\. You can activate now/)).toBeVisible();
    const activate = within(form).getByRole("button", { name: "Activate" });
    expect(activate).toBeEnabled();
    await fireEvent.click(activate);
    await waitFor(() => expect(window.openbot.workflows.activate).toHaveBeenCalledTimes(1));
    expect(vi.mocked(window.openbot.workflows.save).mock.calls[0][0].definition.emailResult).toBe(
      true,
    );
    expect(
      await screen.findByText("After routine: Daily survey · Ask: Writer · result by e-mail"),
    ).toBeInTheDocument();
  });

  it("names the connected Gmail account in the plan, without a warning", async () => {
    renderPanel({ emailAccount: "person@example.com" });
    const form = await fillNewWorkflow();
    await fireEvent.click(within(form).getByLabelText("Send the result by email"));
    const plan = within(form).getByRole("region", { name: "Plan preview" });
    expect(within(plan).getByText(/person@example\.com/)).toBeInTheDocument();
    expect(within(form).queryByText(/Gmail is not connected/)).not.toBeInTheDocument();
    expect(within(form).queryByTestId("workflow-email-warning")).not.toBeInTheDocument();
  });

  it("edits an active workflow as a draft while the active version keeps running", async () => {
    stored = [workflow()];
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Edit After the survey" }));
    const form = screen.getByRole("form", { name: "Edit workflow" });
    expect(within(form).getByText("Version 1 active.")).toBeInTheDocument();
    expect(within(form).getByLabelText("Routine")).toHaveValue("routine-1");
    expect(within(form).getByLabelText("Agent")).toHaveValue("writer");
    // Nothing changed yet: there is nothing to activate.
    expect(within(form).getByRole("button", { name: "Activate" })).toBeDisabled();

    await fireEvent.input(within(form).getByLabelText("Request"), {
      target: { value: "Rewrite it" },
    });
    expect(within(form).getByText(/Version 1 active, draft not activated/)).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Activate" })).toBeEnabled();
    await fireEvent.click(within(form).getByRole("button", { name: "Save draft" }));

    const list = await screen.findByRole("region", { name: "Workflows" });
    expect(window.openbot.workflows.save).toHaveBeenCalledWith({
      id: "w1",
      expectedRevision: 2,
      name: "After the survey",
      definition: { ...DEFINITION, step: { ...DEFINITION.step, request: "Rewrite it" } },
    });
    expect(within(list).getByText("Version 1 active, draft not activated")).toBeInTheDocument();
    expect(within(list).getByTestId("workflow-state-w1")).toHaveTextContent("Active");
    expect(stored[0].active?.step.request).toBe("Summarize it");

    await fireEvent.click(
      within(list).getByRole("button", { name: "Discard the draft of After the survey" }),
    );
    await waitFor(() => expect(window.openbot.workflows.discardDraft).toHaveBeenCalledWith("w1"));
    expect(await within(list).findByText("Version 1 active")).toBeInTheDocument();
  });

  it("activates a changed e-mail option as version 2", async () => {
    stored = [workflow()];
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Edit After the survey" }));
    const form = screen.getByRole("form", { name: "Edit workflow" });
    expect(within(form).getByText(/takes effect only after you activate again/)).toBeVisible();
    await fireEvent.click(within(form).getByLabelText("Send the result by email"));
    await fireEvent.click(within(form).getByRole("button", { name: "Activate" }));
    await waitFor(() => expect(window.openbot.workflows.activate).toHaveBeenCalledWith("w1", 3));
    expect(await screen.findByText("Version 2 active")).toBeInTheDocument();
    expect(stored[0].active).toMatchObject({ number: 2, emailResult: true });
  });

  it("pauses and resumes", async () => {
    stored = [workflow()];
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Pause After the survey" }));
    await waitFor(() =>
      expect(window.openbot.workflows.setPaused).toHaveBeenCalledWith("w1", true),
    );
    expect(await screen.findByTestId("workflow-state-w1")).toHaveTextContent("Paused");
    const resume = screen.getByRole("button", { name: "Resume After the survey" });
    await waitFor(() => expect(resume).toBeEnabled());
    await fireEvent.click(resume);
    await waitFor(() =>
      expect(window.openbot.workflows.setPaused).toHaveBeenLastCalledWith("w1", false),
    );
    await waitFor(() =>
      expect(screen.getByTestId("workflow-state-w1")).toHaveTextContent("Active"),
    );
  });

  it("removes a workflow only after confirming", async () => {
    stored = [workflow()];
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Remove After the survey" }));
    const confirm = screen.getByRole("group", { name: "Remove workflow After the survey?" });
    await fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(window.openbot.workflows.remove).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole("button", { name: "Remove After the survey" }));
    await fireEvent.click(
      within(screen.getByRole("group", { name: "Remove workflow After the survey?" })).getByRole(
        "button",
        { name: "Remove" },
      ),
    );
    await waitFor(() => expect(window.openbot.workflows.remove).toHaveBeenCalledWith("w1"));
    expect(await screen.findByText("No workflows yet.")).toBeInTheDocument();
  });

  it("shows Needs review with the reason, and asks for another agent in the editor", async () => {
    stored = [workflow({ review: { reason: "agent-deleted", at: STAMP } })];
    renderPanel({ bots: [BOTS[0]] });
    expect(await screen.findByTestId("workflow-state-w1")).toHaveTextContent("Needs review");
    expect(screen.getByText(/The agent this workflow asks was deleted/)).toBeInTheDocument();
    expect(screen.getByText("After routine: Daily survey · Ask: Deleted agent")).toBeVisible();

    await fireEvent.click(screen.getByRole("button", { name: "Edit After the survey" }));
    const form = screen.getByRole("form", { name: "Edit workflow" });
    expect(within(form).getByRole("alert")).toHaveTextContent("Needs review");
    expect(within(form).getByLabelText("Agent")).toHaveValue("");
    expect(within(form).getByText(/To activate: Choose the agent/)).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Activate" })).toBeDisabled();
    await fireEvent.change(within(form).getByLabelText("Agent"), { target: { value: "chief" } });
    expect(within(form).getByRole("button", { name: "Activate" })).toBeEnabled();
  });

  it("opens the editor prefilled from a routine's “Use in workflow”", async () => {
    renderPanel({ startFromRoutineId: "routine-2" });
    const form = await screen.findByRole("form", { name: "New workflow" });
    expect(within(form).getByLabelText("Routine")).toHaveValue("routine-2");
    expect(within(form).getByLabelText("Name")).toHaveValue("After Weekly digest");
    expect(within(form).getByLabelText("Agent")).toHaveValue("");
    expect(
      within(within(form).getByRole("region", { name: "Plan preview" })).getByText(
        /the routine “Weekly digest”/,
      ),
    ).toBeInTheDocument();
  });

  it("shows the last run of each workflow", async () => {
    stored = [workflow()];
    runs = [
      {
        id: "run-1",
        workflowId: "w1",
        workflowName: "After the survey",
        version: { ...DEFINITION, number: 1, activatedAt: STAMP },
        sourceKey: "routine.routine-1.o1",
        inputs: [
          {
            routineId: "routine-1",
            routineName: "Daily survey",
            occurrenceId: "o1",
            trigger: "manual",
            botId: "chief",
            state: "completed",
            openedAt: STAMP,
          },
        ],
        step: { botId: "writer", state: "completed", attempt: 1, sessionId: "s1", threadId: null },
        sessions: [],
        result: { text: "Done", at: STAMP, sessionId: "s1" },
        emailKey: null,
        createdAt: STAMP,
      },
    ];
    renderPanel();
    expect(
      await screen.findByText(`Last run: Completed · ${new Date(STAMP).toLocaleString()}`),
    ).toBeInTheDocument();
  });

  it("shows why activating was refused and keeps the editor open", async () => {
    renderPanel();
    const form = await fillNewWorkflow();
    vi.mocked(window.openbot.workflows.activate).mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'workflows:activate': Error: The agent this workflow asks no longer exists. Choose another.",
      ),
    );
    await fireEvent.click(within(form).getByRole("button", { name: "Activate" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The agent this workflow asks no longer exists. Choose another.",
    );
    expect(screen.getByRole("form", { name: "Edit workflow" })).toBeInTheDocument();
    // What was typed is kept as a draft, and a second try saves against the stored revision.
    await fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    await waitFor(() =>
      expect(window.openbot.workflows.activate).toHaveBeenLastCalledWith("w1", 2),
    );
    expect(vi.mocked(window.openbot.workflows.save).mock.calls[1][0]).toMatchObject({
      id: "w1",
      expectedRevision: 1,
    });
  });

  it("closes the editor with a notice when its workflow was removed elsewhere", async () => {
    stored = [workflow()];
    const { setBoard } = renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Edit After the survey" }));
    setBoard({ workflows: [], runs: [] });
    expect(await screen.findByText(/was removed elsewhere, so the editor closed/)).toBeVisible();
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
  });
});

function run(patch: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: "run-1",
    workflowId: "w1",
    workflowName: "After the survey",
    version: { ...DEFINITION, number: 1, activatedAt: STAMP },
    sourceKey: "routine.routine-1.occurrence-1",
    inputs: [
      {
        routineId: "routine-1",
        routineName: "Daily survey",
        occurrenceId: "occurrence-1",
        trigger: "manual",
        botId: "chief",
        state: "completed",
        triggeredAt: "2026-12-14T11:59:58.000Z",
        deliveredAt: "2026-12-14T11:59:59.000Z",
        openedAt: "2026-12-14T12:00:00.000Z",
        endedAt: "2026-12-14T12:01:00.000Z",
        turnId: "turn-1",
        replyMessageId: "reply-1",
        text: "The survey.",
      },
    ],
    step: {
      botId: "writer",
      state: "queued",
      attempt: 0,
      sessionId: null,
      threadId: null,
      queuedAt: "2026-12-14T12:01:00.000Z",
    },
    sessions: [],
    result: null,
    emailKey: null,
    createdAt: "2026-12-14T12:00:00.000Z",
    ...patch,
  };
}

describe("WorkflowsPanel with several routines", () => {
  const zone = "America/Sao_Paulo";
  const daily = (time: string, days?: number[]) => ({
    kind: "daily" as const,
    times: [time],
    zone,
    ...(days ? { days } : {}),
    missed: "ask" as const,
  });
  const SCHEDULED = [
    { ...routine("routine-1", "Morning news"), schedule: daily("07:00") },
    { ...routine("routine-2", "Inbox digest"), schedule: daily("08:00", [1, 3, 5]) },
    {
      ...routine("routine-3", "Hourly check"),
      schedule: { kind: "interval" as const, everyMinutes: 60, zone, missed: "ask" as const },
    },
  ];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Monday Dec 21 2026, 06:00 in São Paulo.
    vi.setSystemTime(new Date("2026-12-21T09:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function twoRoutines(): Promise<HTMLElement> {
    renderPanel({ routines: SCHEDULED });
    await fireEvent.click(await screen.findByRole("button", { name: "New workflow" }));
    const form = screen.getByRole("form", { name: "New workflow" });
    await fireEvent.input(within(form).getByLabelText("Name"), { target: { value: "Morning" } });
    await fireEvent.change(within(form).getByLabelText("Routine"), {
      target: { value: "routine-1" },
    });
    expect(within(form).queryByRole("listitem", { name: "Wait for all" })).toBeNull();
    await fireEvent.click(within(form).getByRole("button", { name: "+ Add routine" }));
    await fireEvent.change(within(form).getByLabelText("Routine 2"), {
      target: { value: "routine-2" },
    });
    await fireEvent.change(within(form).getByLabelText("Agent"), { target: { value: "writer" } });
    await fireEvent.input(within(form).getByLabelText("Request"), {
      target: { value: "Combine them" },
    });
    return form;
  }

  it("names each routine select and the agent select exactly by their visible label", async () => {
    const form = await twoRoutines();
    const selects = within(form).getAllByRole("combobox");
    // A label that wraps a select also holds the text of its options, and Playwright's getByLabel
    // reads that whole text. The select names itself so an exact match finds each one.
    expect(selects[0]).toHaveAttribute("aria-label", "Routine");
    expect(selects[1]).toHaveAttribute("aria-label", "Routine 2");
    expect(within(form).getByRole("combobox", { name: "Routine" })).toBe(selects[0]);
    expect(within(form).getByRole("combobox", { name: "Routine 2" })).toBe(selects[1]);
    const agent = within(form).getByRole("combobox", { name: "Agent" });
    expect(agent).toHaveAttribute("aria-label", "Agent");
    expect(agent).toHaveValue("writer");
    expect(within(form).getByLabelText("Routine", { exact: true })).toBe(selects[0]);
    expect(within(form).getByLabelText("Routine 2", { exact: true })).toBe(selects[1]);
  });

  it("adds a routine, waits for all with default zone and deadline, previews the next round and activates", async () => {
    const form = await twoRoutines();
    expect(within(form).getAllByRole("heading", { name: "Use routine result" })).toHaveLength(2);
    const wait = within(form).getByRole("listitem", { name: "Wait for all" });
    expect(within(wait).getByRole("heading", { name: "Wait for all" })).toBeInTheDocument();
    // The first routine's zone; the latest time plus an hour.
    expect(within(wait).getByLabelText("Reference time zone")).toHaveValue(zone);
    expect(within(wait).getByLabelText("Deadline")).toHaveValue("09:00");
    expect(within(wait).getByText(/^Next round:/)).toHaveTextContent(
      "Next round: Mon, Dec 21 — “Morning news” 07:00, “Inbox digest” 08:00 · deadline 09:00",
    );
    expect(within(wait).getByText(/do not run on the same days/)).toHaveTextContent(
      "Mon, Wed and Fri",
    );
    const plan = within(form).getByRole("region", { name: "Plan preview" });
    expect(plan).toHaveTextContent(
      "waits for all of the routines “Morning news” and “Inbox digest”",
    );
    expect(within(form).queryByText(/To activate:/)).not.toBeInTheDocument();

    await fireEvent.click(within(form).getByRole("button", { name: "Activate" }));
    await waitFor(() => expect(window.openbot.workflows.activate).toHaveBeenCalled());
    expect(window.openbot.workflows.save).toHaveBeenCalledWith({
      name: "Morning",
      definition: {
        inputs: [
          { kind: "routine-result", routineId: "routine-1" },
          { kind: "routine-result", routineId: "routine-2" },
        ],
        step: { kind: "ask-agent", botId: "writer", request: "Combine them" },
        emailResult: false,
        round: { zone, deadline: "09:00" },
      },
    });
    const list = await screen.findByRole("region", { name: "Workflows" });
    expect(
      within(list).getByText("After routines: Morning news, Inbox digest · Ask: Writer"),
    ).toBeInTheDocument();
  });

  it("shows why a routine cannot be waited for, a repeated routine and a deadline too early", async () => {
    const form = await twoRoutines();
    await fireEvent.change(within(form).getByLabelText("Routine 2"), {
      target: { value: "routine-3" },
    });
    const second = within(form).getAllByTestId("workflow-input-block")[1];
    expect(
      within(second).getByText(/“Hourly check” cannot be one of several routines to wait for/),
    ).toHaveTextContent("It runs at intervals");
    expect(within(form).getByText(/To activate: “Hourly check” cannot be/)).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Activate" })).toBeDisabled();

    await fireEvent.change(within(form).getByLabelText("Routine 2"), {
      target: { value: "routine-1" },
    });
    expect(
      within(within(form).getAllByTestId("workflow-input-block")[1]).getByText(/is chosen twice/),
    ).toBeInTheDocument();
    expect(
      within(form).getByText(/To activate: “Morning news” is chosen twice/),
    ).toBeInTheDocument();

    await fireEvent.change(within(form).getByLabelText("Routine 2"), {
      target: { value: "routine-2" },
    });
    await fireEvent.change(within(form).getByLabelText("Deadline"), {
      target: { value: "06:30" },
    });
    expect(
      within(form).getByText(
        "To activate: The deadline (06:30) must be after the first scheduled time (07:00).",
      ),
    ).toBeInTheDocument();
    await fireEvent.change(within(form).getByLabelText("Deadline"), {
      target: { value: "08:00" },
    });
    expect(
      within(form).getByText(/“Inbox digest” runs at 08:00, at or after the deadline/),
    ).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Activate" })).toBeEnabled();

    await fireEvent.click(within(form).getByRole("button", { name: "Remove routine 2" }));
    expect(within(form).queryByLabelText("Routine 2")).toBeNull();
    expect(within(form).queryByRole("listitem", { name: "Wait for all" })).toBeNull();
  });

  it("saves no round settings before every routine is chosen, then proposes those of all", async () => {
    renderPanel({ routines: SCHEDULED });
    await fireEvent.click(await screen.findByRole("button", { name: "New workflow" }));
    let form = screen.getByRole("form", { name: "New workflow" });
    await fireEvent.input(within(form).getByLabelText("Name"), { target: { value: "Morning" } });
    await fireEvent.change(within(form).getByLabelText("Routine"), {
      target: { value: "routine-1" },
    });
    await fireEvent.click(within(form).getByRole("button", { name: "+ Add routine" }));
    // Routine 2 still unset: the routine of 07:00 alone would propose 08:00.
    expect(within(form).getByLabelText("Deadline")).toHaveValue("");
    await fireEvent.click(within(form).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(window.openbot.workflows.save).toHaveBeenCalled());
    expect(
      vi.mocked(window.openbot.workflows.save).mock.calls[0][0].definition.round,
    ).toBeUndefined();

    await fireEvent.click(await screen.findByRole("button", { name: "Edit Morning" }));
    form = screen.getByRole("form", { name: "Edit workflow" });
    await fireEvent.change(within(form).getByLabelText("Routine 2"), {
      target: { value: "routine-3" },
    });
    // A routine that cannot wait for the others: nothing to propose yet.
    expect(within(form).getByLabelText("Reference time zone")).toHaveValue("");
    await fireEvent.change(within(form).getByLabelText("Routine 2"), {
      target: { value: "routine-2" },
    });
    expect(within(form).getByLabelText("Reference time zone")).toHaveValue(zone);
    expect(within(form).getByLabelText("Deadline")).toHaveValue("09:00");
    expect(within(form).queryByText(/at or after the deadline/)).not.toBeInTheDocument();
  });

  it("lets saved settings equal to the defaults follow the routines", async () => {
    stored = [
      workflow({
        active: null,
        draft: {
          inputs: [
            { kind: "routine-result", routineId: "routine-1" },
            { kind: "routine-result", routineId: "routine-2" },
          ],
          step: { kind: "ask-agent", botId: "writer", request: "Combine them" },
          emailResult: false,
          round: { zone, deadline: "09:00" },
        },
      }),
    ];
    renderPanel({
      routines: [
        ...SCHEDULED,
        { ...routine("routine-4", "Late report"), schedule: daily("10:00") },
      ],
    });
    await fireEvent.click(await screen.findByRole("button", { name: "Edit After the survey" }));
    const form = screen.getByRole("form", { name: "Edit workflow" });
    expect(within(form).getByLabelText("Deadline")).toHaveValue("09:00");
    // Never set by the person: it follows the routine chosen now, the latest at 10:00.
    await fireEvent.change(within(form).getByLabelText("Routine 2"), {
      target: { value: "routine-4" },
    });
    expect(within(form).getByLabelText("Deadline")).toHaveValue("11:00");
    expect(within(form).queryByText(/at or after the deadline/)).not.toBeInTheDocument();
  });

  it("edits a saved multi-input workflow with its zone and deadline as saved", async () => {
    stored = [
      workflow({
        active: {
          inputs: [
            { kind: "routine-result", routineId: "routine-1" },
            { kind: "routine-result", routineId: "routine-2" },
          ],
          step: { kind: "ask-agent", botId: "writer", request: "Combine them" },
          emailResult: false,
          round: { zone: "UTC", deadline: "13:00" },
          number: 1,
          activatedAt: STAMP,
        },
      }),
    ];
    renderPanel({ routines: SCHEDULED });
    await fireEvent.click(await screen.findByRole("button", { name: "Edit After the survey" }));
    const form = screen.getByRole("form", { name: "Edit workflow" });
    expect(within(form).getByLabelText("Routine")).toHaveValue("routine-1");
    expect(within(form).getByLabelText("Routine 2")).toHaveValue("routine-2");
    expect(within(form).getByLabelText("Reference time zone")).toHaveValue("UTC");
    expect(within(form).getByLabelText("Deadline")).toHaveValue("13:00");
    expect(within(form).getByRole("button", { name: "Activate" })).toBeDisabled();
    expect(within(form).getByText("Version 1 active.")).toBeInTheDocument();
  });
});

function stepSession(attempt: number, status: "running" | "completed" | "failed" | "interrupted") {
  return {
    id: `run-1-step-${attempt}`,
    runId: "run-1",
    workflowId: "w1",
    botId: "writer",
    attempt,
    title: "After the survey",
    status,
    createdAt: STAMP,
  };
}

async function openRun(name = "After the survey"): Promise<HTMLElement> {
  await fireEvent.click(await screen.findByRole("button", { name: `Runs of ${name}` }));
  await fireEvent.click(await screen.findByRole("button", { name: /^Open the run of / }));
  return screen.findByRole("region", { name: `Run of ${name}` });
}

describe("WorkflowsPanel runs", () => {
  it("lists a workflow's runs, newest first, with their state, and goes back", async () => {
    stored = [workflow(), workflow({ id: "w2", name: "Other" })];
    runs = [
      run({ id: "run-2", createdAt: "2026-12-14T13:00:00.000Z" }),
      run({
        id: "run-1",
        inputs: [{ ...run().inputs[0], state: "needs-review", reason: "Delegated a research." }],
        step: { botId: "writer", state: "pending", attempt: 0, sessionId: null, threadId: null },
      }),
      run({ id: "run-other", workflowId: "w2", workflowName: "Other" }),
    ];
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Runs of After the survey" }));

    const list = screen.getByRole("region", { name: "Runs" });
    expect(within(list).getByRole("heading", { name: "Runs of After the survey" })).toBeVisible();
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("data-run-id"))).toEqual(["run-2", "run-1"]);
    expect(screen.getByTestId("workflow-run-state-run-2")).toHaveTextContent("Queued");
    expect(screen.getByTestId("workflow-run-state-run-1")).toHaveTextContent("Needs review");
    expect(rows[1]).toHaveTextContent("Delegated a research.");
    expect(screen.queryByRole("button", { name: "New workflow" })).not.toBeInTheDocument();

    await fireEvent.click(within(list).getByRole("button", { name: "Back to workflows" }));
    expect(await screen.findByRole("button", { name: "New workflow" })).toBeVisible();
  });

  it("says a workflow has no runs yet", async () => {
    stored = [workflow()];
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Runs of After the survey" }));
    expect(screen.getByText(/No runs yet\. A run opens when the routine gets/)).toBeVisible();
  });

  it("shows one line for the input and one for the step, with the queue, and opens the source reply", async () => {
    stored = [workflow()];
    const queued = run();
    const ahead = run({
      id: "run-0",
      createdAt: "2026-12-14T11:00:00.000Z",
      step: { ...run().step, queuedAt: "2026-12-14T11:30:00.000Z" },
    });
    runs = [queued, ahead];
    const { onOpenSourceReply } = renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Runs of After the survey" }));
    await fireEvent.click(
      within(
        screen
          .getByRole("region", { name: "Runs" })
          .querySelector('[data-run-id="run-1"]') as HTMLElement,
      ).getByRole("button", { name: /^Open the run of / }),
    );

    const view = await screen.findByRole("region", { name: "Run of After the survey" });
    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent("Queued");
    expect(view).toHaveTextContent("Version 1");
    const input = within(view).getByTestId("workflow-run-input");
    expect(input).toHaveTextContent("Input · routine “Daily survey”");
    expect(input).toHaveTextContent("Reply received");
    expect(input).toHaveTextContent("Chief");
    expect(input).toHaveTextContent("manual");
    // Each time is named for what it is; none is passed off as the start of the turn.
    const fact = (label: string) =>
      [...input.querySelectorAll(".workflow-run-fact")]
        .find((item) => item.querySelector("dt")?.textContent === label)
        ?.querySelector("dd")?.textContent;
    const at = (iso: string) => new Date(iso).toLocaleString();
    expect(fact("Triggered")).toBe(at("2026-12-14T11:59:58.000Z"));
    expect(fact("Queued")).toBe(at("2026-12-14T11:59:59.000Z"));
    expect(fact("Run opened")).toBe(at("2026-12-14T12:00:00.000Z"));
    expect(fact("Reply received")).toBe(at("2026-12-14T12:01:00.000Z"));
    expect(fact("Started")).toBeUndefined();
    expect(input).toHaveTextContent("When the agent's turn started is not recorded.");
    const step = within(view).getByTestId("workflow-run-step");
    expect(step).toHaveTextContent("Step · ask Writer");
    expect(step).toHaveTextContent("Queued");
    // Another step of the same agent was queued before this one.
    expect(within(step).getByTestId("workflow-run-queue")).toHaveTextContent("2nd in line");
    expect(within(step).queryByRole("button", { name: "Open step session" })).toBeNull();
    expect(within(step).queryByRole("button", { name: "Retry step" })).toBeNull();

    await fireEvent.click(within(input).getByRole("button", { name: "Open source reply" }));
    expect(onOpenSourceReply).toHaveBeenCalledWith(
      expect.objectContaining({ id: "run-1" }),
      expect.objectContaining({ replyMessageId: "reply-1" }),
    );

    await fireEvent.click(within(view).getByRole("button", { name: "Back to runs" }));
    expect(await screen.findByRole("region", { name: "Runs" })).toBeVisible();
  });

  it("shows one input line per routine of a run with several inputs, each with its reply", async () => {
    stored = [workflow()];
    const first = run().inputs[0];
    runs = [
      run({
        inputs: [
          first,
          {
            ...first,
            routineId: "routine-2",
            routineName: "Inbox",
            occurrenceId: "occurrence-2",
            state: "waiting",
            replyMessageId: undefined,
            endedAt: undefined,
            text: undefined,
          },
        ],
        step: { botId: "writer", state: "pending", attempt: 0, sessionId: null, threadId: null },
      }),
    ];
    const { onOpenSourceReply } = renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Runs of After the survey" }));
    const row = screen
      .getByRole("region", { name: "Runs" })
      .querySelector('[data-run-id="run-1"]') as HTMLElement;
    expect(row).toHaveTextContent("Routines “Daily survey” and “Inbox” · version 1");
    expect(within(row).getByTestId("workflow-run-state-run-1")).toHaveTextContent(
      "Waiting for the routine",
    );
    await fireEvent.click(within(row).getByRole("button", { name: /^Open the run of / }));

    const view = await screen.findByRole("region", { name: "Run of After the survey" });
    const inputs = within(view).getAllByTestId("workflow-run-input");
    expect(inputs.map((input) => input.dataset.state)).toEqual(["completed", "waiting"]);
    expect(inputs[1]).toHaveTextContent("Input · routine “Inbox”");
    // Each source reply is named by its routine, in the visible text and the accessible name.
    const inbox = within(view).getByRole("button", { name: "Open “Inbox” reply" });
    expect(inbox).toHaveTextContent("Open “Inbox” reply");
    expect(inbox).not.toHaveAttribute("aria-label");
    expect(inbox).toBeDisabled();
    expect(within(view).queryByRole("button", { name: "Open source reply" })).toBeNull();
    await fireEvent.click(within(view).getByRole("button", { name: "Open “Daily survey” reply" }));
    expect(onOpenSourceReply).toHaveBeenCalledWith(
      expect.objectContaining({ id: "run-1" }),
      expect.objectContaining({ routineId: "routine-1", replyMessageId: "reply-1" }),
    );
    expect(within(view).getByTestId("workflow-run-step")).toHaveTextContent(
      "Waiting for the routine's reply",
    );
  });

  it("shows why the step did not run and who needs to act when the routine failed", async () => {
    stored = [workflow()];
    runs = [
      run({
        inputs: [
          {
            ...run().inputs[0],
            state: "failed",
            reason: "The routine's turn was interrupted.",
            whoActs: "You: trigger the routine again. Its next reply starts a new run.",
            text: undefined,
            replyMessageId: undefined,
          },
        ],
        step: { botId: "writer", state: "pending", attempt: 0, sessionId: null, threadId: null },
      }),
    ];
    renderPanel();
    const view = await openRun();

    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent("Failed");
    const input = within(view).getByTestId("workflow-run-input");
    expect(input).toHaveTextContent("The routine's turn was interrupted.");
    expect(input).toHaveTextContent("Who needs to act: You: trigger the routine again.");
    const step = within(view).getByTestId("workflow-run-step");
    expect(step).toHaveTextContent("Not started");
    expect(within(step).queryByRole("button", { name: "Retry step" })).toBeNull();
    expect(within(step).queryByRole("button", { name: "Open step session" })).toBeNull();
  });

  it("shows Needs review when the routine's agent delegated a research", async () => {
    stored = [workflow()];
    runs = [
      run({
        inputs: [
          {
            ...run().inputs[0],
            state: "needs-review",
            reason: "The routine's agent delegated a research in this turn.",
            whoActs: "You: read the research result in the agent's conversation.",
            text: undefined,
          },
        ],
        step: { botId: "writer", state: "pending", attempt: 0, sessionId: null, threadId: null },
      }),
    ];
    renderPanel();
    const view = await openRun();
    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent("Needs review");
    expect(within(view).getByTestId("workflow-run-input")).toHaveTextContent(
      "delegated a research in this turn",
    );
    expect(screen.getByTestId("workflow-run-step")).toHaveTextContent("Not started");
  });

  /** A run whose routine's agent delegated a research. */
  const researched = (patch: Partial<WorkflowRun["inputs"][number]>) =>
    run({
      inputs: [
        {
          ...run().inputs[0],
          research: [{ runId: "research-1", question: "Which suppliers?", status: "running" }],
          ...patch,
        },
      ],
      step: { botId: "writer", state: "pending", attempt: 0, sessionId: null, threadId: null },
    });

  it("shows that an input waits for its research, and opens it", async () => {
    stored = [workflow()];
    runs = [researched({ state: "waiting", replyMessageId: undefined })];
    const { onOpenResearch } = renderPanel();
    const view = await openRun();
    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent(
      "Waiting for research",
    );
    expect(within(view).getByTestId("workflow-run-input-state")).toHaveTextContent(
      "Waiting for research",
    );
    expect(within(view).getByTestId("workflow-run-research")).toHaveTextContent("running");
    expect(within(view).queryByRole("button", { name: /Continue with partial/ })).toBeNull();
    await fireEvent.click(within(view).getByRole("button", { name: /^Open research/ }));
    expect(onOpenResearch).toHaveBeenCalledWith("chief", "research-1");
  });

  it("cannot open the research of a deleted agent", async () => {
    stored = [workflow()];
    runs = [researched({ state: "failed", reason: "Deleted." })];
    renderPanel({ bots: [BOTS[1]] });
    const view = await openRun();
    expect(within(view).getByRole("button", { name: /^Open research/ })).toBeDisabled();
    // The run stopped following a research left running.
    expect(within(view).getByTestId("workflow-run-research")).not.toHaveTextContent("running");
  });

  it("offers to continue with a partial result, or says why it no longer can", async () => {
    stored = [workflow()];
    runs = [
      researched({
        state: "needs-review",
        partial: "offered",
        reason: "The delegated research ended partial.",
        whoActs: "You: continue with the partial result, or run the routine again.",
      }),
    ];
    const { setBoard } = renderPanel();
    const view = await openRun();
    expect(view).toHaveTextContent("Who needs to act: You: continue with the partial result");
    const button = within(view).getByRole("button", { name: "Continue with partial result" });
    await fireEvent.click(button);
    await waitFor(() =>
      expect(window.openbot.workflows.continuePartial).toHaveBeenCalledWith("run-1", "routine-1"),
    );
    setBoard({
      workflows: [workflow({ review: { reason: "agent-deleted", at: STAMP } })],
      runs: structuredClone(runs),
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Continue with partial result" })).toBeNull(),
    );
    const again = screen.getByRole("region", { name: "Run of After the survey" });
    expect(again).toHaveTextContent("this run cannot continue yet");
    expect(again).not.toHaveTextContent("Who needs to act");
  });

  it("offers no continue when the research was cancelled", async () => {
    stored = [workflow()];
    runs = [
      researched({ state: "failed", reason: "A research this result depends on was cancelled." }),
    ];
    renderPanel();
    const view = await openRun();
    expect(view).toHaveTextContent("was cancelled");
    expect(within(view).queryByRole("button", { name: /Continue with partial/ })).toBeNull();
  });

  it("shows a step that waits for its research, stops it, and tells its two sessions apart", async () => {
    stored = [workflow()];
    const asking = {
      ...stepSession(1, "completed"),
      research: [{ runId: "research-2", question: "Which prices?", status: "running" as const }],
    };
    const step = {
      botId: "writer",
      state: "waiting-research" as const,
      attempt: 1,
      sessionId: asking.id,
      threadId: null,
    };
    runs = [run({ step, sessions: [asking], result: null })];
    const { setBoard, onOpenResearch } = renderPanel();
    const view = await openRun();
    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent(
      "Waiting for research",
    );
    const line = within(view).getByTestId("workflow-run-step");
    expect(line).toHaveTextContent("Waiting for research");
    await fireEvent.click(within(line).getByRole("button", { name: /^Open research/ }));
    expect(onOpenResearch).toHaveBeenCalledWith("writer", "research-2");
    const stop = within(line).getByRole("button", { name: "Stop step" });
    expect(stop).toHaveAttribute("title", expect.stringContaining("Cancels the research"));
    await fireEvent.click(stop);
    await waitFor(() => expect(window.openbot.workflows.stopStep).toHaveBeenCalledWith("run-1"));

    const answer = {
      ...stepSession(1, "running"),
      id: "run-1-step-1-answer",
      kind: "answer" as const,
    };
    // The answer works: the session before it is the same attempt, not an earlier one.
    setBoard({
      workflows: structuredClone(stored),
      runs: [
        run({
          step: { ...step, state: "running", sessionId: answer.id },
          sessions: [asking, answer],
          result: null,
        }),
      ],
    });
    await screen.findByRole("button", { name: "Open first session" });
    const earlier = screen.getByRole("list", { name: "Earlier attempts" });
    expect(earlier).toHaveTextContent("Asked for the research ·");
    expect(earlier).not.toHaveTextContent("Attempt 1");

    setBoard({
      workflows: structuredClone(stored),
      runs: [
        run({
          step: { ...step, state: "failed", attempt: 2, sessionId: "run-1-step-2" },
          sessions: [asking, { ...answer, status: "failed" }, stepSession(2, "failed")],
          result: null,
        }),
      ],
    });
    await screen.findByRole("button", { name: "Open attempt 1 answer" });
    expect(screen.getByRole("button", { name: "Open attempt 1" })).toBeInTheDocument();
  });

  it("opens the step session and retries only a failed or interrupted step", async () => {
    stored = [workflow()];
    const interrupted = run({
      step: {
        botId: "writer",
        state: "interrupted",
        attempt: 2,
        sessionId: "run-1-step-2",
        threadId: null,
        queuedAt: "2026-12-14T12:01:00.000Z",
        startedAt: "2026-12-14T12:02:00.000Z",
        endedAt: "2026-12-14T12:03:00.000Z",
        reason: "The app restarted while this step was working.",
        whoActs: "You: retry the step. The routine does not run again.",
      },
      sessions: [stepSession(1, "failed"), stepSession(2, "interrupted")],
    });
    runs = [interrupted];
    vi.mocked(window.openbot.workflows.retryStep).mockImplementation(async () => {
      runs = [
        run({
          step: {
            botId: "writer",
            state: "running",
            attempt: 3,
            sessionId: "run-1-step-3",
            threadId: "t",
            startedAt: "2026-12-14T12:05:00.000Z",
          },
          sessions: [
            stepSession(1, "failed"),
            stepSession(2, "interrupted"),
            stepSession(3, "running"),
          ],
        }),
      ];
      return runs[0];
    });
    const { onOpenStepSession } = renderPanel();
    // In the lists too, a run whose step can be retried asks for an action.
    expect(await screen.findByText(/^Last run: Needs action · /)).toBeInTheDocument();
    await fireEvent.click(await screen.findByRole("button", { name: "Runs of After the survey" }));
    expect(await screen.findByTestId("workflow-run-state-run-1")).toHaveTextContent("Needs action");
    await fireEvent.click(await screen.findByRole("button", { name: /^Open the run of / }));
    const view = await screen.findByRole("region", { name: "Run of After the survey" });
    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent("Needs action");

    const step = within(view).getByTestId("workflow-run-step");
    expect(step).toHaveTextContent("Interrupted");
    expect(step).toHaveTextContent("The app restarted while this step was working.");
    expect(step).toHaveTextContent("Who needs to act: You: retry the step.");
    expect(step).toHaveTextContent(new Date("2026-12-14T12:02:00.000Z").toLocaleString());
    expect(step).toHaveTextContent(new Date("2026-12-14T12:03:00.000Z").toLocaleString());

    await fireEvent.click(within(step).getByRole("button", { name: "Open step session" }));
    expect(onOpenStepSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "run-1" }),
      "run-1-step-2",
    );
    await fireEvent.click(within(step).getByRole("button", { name: "Open attempt 1" }));
    expect(onOpenStepSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "run-1" }),
      "run-1-step-1",
    );

    await fireEvent.click(within(step).getByRole("button", { name: "Retry step" }));
    await waitFor(() => expect(window.openbot.workflows.retryStep).toHaveBeenCalledWith("run-1"));
    // The run view follows the board: the step runs again as attempt 3, and cannot be retried.
    await waitFor(() =>
      expect(screen.getByTestId("workflow-run-step")).toHaveTextContent("Running"),
    );
    expect(screen.getByTestId("workflow-run-state")).toHaveTextContent("Running");
    expect(screen.queryByRole("button", { name: "Retry step" })).not.toBeInTheDocument();
  });

  it("shows the result of a completed run and why a retry was refused", async () => {
    stored = [workflow()];
    runs = [
      run({
        step: {
          botId: "writer",
          state: "failed",
          attempt: 1,
          sessionId: "run-1-step-1",
          threadId: null,
          reason: "The step's turn failed.",
        },
        sessions: [stepSession(1, "failed")],
      }),
    ];
    vi.mocked(window.openbot.workflows.retryStep).mockRejectedValue(
      new Error("This step cannot be retried."),
    );
    const { setBoard } = renderPanel();
    const view = await openRun();
    // The step failed and can be retried: the run asks for an action, it did not end as failed.
    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent("Needs action");
    await fireEvent.click(within(view).getByRole("button", { name: "Retry step" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This step cannot be retried.");

    setBoard({
      workflows: stored,
      runs: [
        run({
          step: {
            botId: "writer",
            state: "completed",
            attempt: 1,
            sessionId: "run-1-step-1",
            threadId: null,
          },
          sessions: [stepSession(1, "completed")],
          result: { text: "Three lines.", at: STAMP, sessionId: "run-1-step-1" },
        }),
      ],
    });
    await waitFor(() =>
      expect(screen.getByTestId("workflow-run-state")).toHaveTextContent("Completed"),
    );
    expect(screen.getByRole("region", { name: "Result" })).toHaveTextContent("Three lines.");
  });

  it("stops a working step from its run", async () => {
    stored = [workflow()];
    const working = run({
      step: {
        botId: "writer",
        state: "running",
        attempt: 1,
        sessionId: "run-1-step-1",
        threadId: "thread-1",
      },
      sessions: [stepSession(1, "running")],
    });
    runs = [working];
    vi.mocked(window.openbot.workflows.stopStep).mockImplementation(async () => {
      runs = [
        run({
          step: {
            ...working.step,
            state: "interrupted",
            reason: "You stopped this step. It left no result and sent no e-mail.",
            whoActs: "You: retry the step. The routine does not run again.",
          },
          sessions: [stepSession(1, "interrupted")],
        }),
      ];
      return runs[0];
    });
    renderPanel();
    const view = await openRun();
    const step = within(view).getByTestId("workflow-run-step");
    expect(within(step).queryByRole("button", { name: "Retry step" })).toBeNull();

    await fireEvent.click(within(step).getByRole("button", { name: "Stop step" }));

    await waitFor(() => expect(window.openbot.workflows.stopStep).toHaveBeenCalledWith("run-1"));
    await waitFor(() => expect(step).toHaveAttribute("data-state", "interrupted"));
    expect(step).toHaveTextContent("You stopped this step.");
    expect(within(step).queryByRole("button", { name: "Stop step" })).toBeNull();
    await waitFor(() =>
      expect(within(step).getByRole("button", { name: "Retry step" })).toBeEnabled(),
    );
    expect(screen.queryByRole("region", { name: "Result" })).toBeNull();
  });

  it("does not offer Retry step, and says why, when the workflow was removed or needs review", async () => {
    const failed = run({
      step: {
        botId: "writer",
        state: "failed",
        attempt: 1,
        sessionId: "run-1-step-1",
        threadId: null,
        reason: "The step's turn failed.",
      },
      sessions: [stepSession(1, "failed")],
    });
    stored = [workflow({ review: { reason: "routine-deleted", at: STAMP } })];
    runs = [failed];
    const { setBoard } = renderPanel();
    const view = await openRun();
    const step = within(view).getByTestId("workflow-run-step");
    expect(within(step).queryByRole("button", { name: "Retry step" })).toBeNull();
    // No retry is offered, so the run reads as failed, not as waiting for an action.
    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent("Failed");
    expect(step).toHaveTextContent(
      "This workflow needs review, so its step cannot be retried yet.",
    );
    expect(step).toHaveTextContent("The routine this workflow uses was deleted.");

    // The workflow is removed while its run is open.
    setBoard({ workflows: [], runs: [failed] });
    await waitFor(() =>
      expect(step).toHaveTextContent("This workflow was removed, so its step cannot be retried."),
    );
    expect(within(step).queryByRole("button", { name: "Retry step" })).toBeNull();
    expect(window.openbot.workflows.retryStep).not.toHaveBeenCalled();
  });

  it("lists the runs of a removed workflow and opens a failed one with its reason", async () => {
    stored = [workflow({ id: "w2", name: "Other" })];
    runs = [
      run({
        id: "run-gone-2",
        workflowId: "gone",
        workflowName: "Old digest",
        createdAt: "2026-12-14T13:00:00.000Z",
        step: {
          botId: "writer",
          state: "failed",
          attempt: 0,
          sessionId: null,
          threadId: null,
          reason: "The workflow was removed before this step started.",
        },
      }),
      run({ id: "run-gone-1", workflowId: "gone", workflowName: "Old digest" }),
      run({ id: "run-other", workflowId: "w2", workflowName: "Other" }),
    ];
    renderPanel();

    const removed = await screen.findByRole("region", { name: "Removed workflows" });
    expect(within(removed).getAllByRole("listitem")).toHaveLength(1);
    expect(removed).toHaveTextContent("Old digest");
    expect(removed).toHaveTextContent("2 runs kept.");
    await fireEvent.click(
      within(removed).getByRole("button", { name: "Runs of removed workflow Old digest" }),
    );

    const list = screen.getByRole("region", { name: "Runs" });
    expect(within(list).getByRole("heading", { name: "Runs of Old digest" })).toBeVisible();
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("data-run-id"))).toEqual([
      "run-gone-2",
      "run-gone-1",
    ]);
    await fireEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: /^Open/ }));
    const view = await screen.findByRole("region", { name: "Run of Old digest" });
    const step = within(view).getByTestId("workflow-run-step");
    expect(step).toHaveTextContent("The workflow was removed before this step started.");
    expect(within(step).queryByRole("button", { name: "Retry step" })).toBeNull();
  });

  it("shows no removed group when every run belongs to a workflow", async () => {
    stored = [workflow()];
    runs = [run()];
    renderPanel();
    await screen.findByRole("button", { name: "Runs of After the survey" });
    expect(screen.queryByRole("region", { name: "Removed workflows" })).toBeNull();
  });

  it("flags a draft that names a deleted agent apart, while the active version stays active", async () => {
    stored = [
      workflow({
        draft: { ...DEFINITION, step: { ...DEFINITION.step, botId: "gone" } },
      }),
    ];
    renderPanel();
    expect(await screen.findByTestId("workflow-state-w1")).toHaveTextContent("Active");
    expect(screen.getByText(/Draft: The agent this draft asks was deleted/)).toBeInTheDocument();
    expect(screen.queryByText(/Needs review/)).toBeNull();

    await fireEvent.click(screen.getByRole("button", { name: "Edit After the survey" }));
    const form = screen.getByRole("form", { name: "Edit workflow" });
    expect(within(form).getByRole("alert")).toHaveTextContent(
      "Draft: The agent this draft asks was deleted. Choose another before activating; the active version is not affected.",
    );
    expect(within(form).getByText(/To activate: Choose the agent/)).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Activate" })).toBeDisabled();
    await fireEvent.change(within(form).getByLabelText("Agent"), { target: { value: "chief" } });
    expect(within(form).queryByRole("alert")).toBeNull();
    expect(within(form).getByRole("button", { name: "Activate" })).toBeEnabled();
  });

  it("disables the source reply of a run without one, and still opens the session of a deleted agent", async () => {
    stored = [workflow()];
    runs = [
      run({
        inputs: [
          {
            ...run().inputs[0],
            state: "failed",
            reason: "The routine's turn was interrupted.",
            replyMessageId: undefined,
            text: undefined,
          },
        ],
        step: { botId: "writer", state: "pending", attempt: 0, sessionId: null, threadId: null },
      }),
    ];
    const { onOpenSourceReply } = renderPanel();
    const view = await openRun();
    const source = within(view).getByRole("button", { name: "Open source reply" });
    expect(source).toBeDisabled();
    expect(source).toHaveAttribute(
      "title",
      "This run has no reply from the routine's agent or thread.",
    );
    await fireEvent.click(source);
    expect(onOpenSourceReply).not.toHaveBeenCalled();
    const input = within(view).getByTestId("workflow-run-input");
    expect(input).toHaveTextContent("Ended");
    expect(input).not.toHaveTextContent("Reply received");
  });

  it("cannot open the conversation of a deleted agent, and opens its saved step session", async () => {
    stored = [workflow()];
    runs = [
      run({
        step: {
          botId: "writer",
          state: "completed",
          attempt: 1,
          sessionId: "run-1-step-1",
          threadId: null,
        },
        sessions: [stepSession(1, "completed")],
      }),
    ];
    const { onOpenStepSession } = renderPanel({ bots: [] });
    const view = await openRun();
    expect(within(view).getByRole("button", { name: "Open source reply" })).toBeDisabled();
    const session = within(view).getByRole("button", { name: "Open step session" });
    expect(session).toBeEnabled();
    expect(session).toHaveAttribute(
      "title",
      "The step's agent was deleted. The session opens as it was saved.",
    );
    await fireEvent.click(session);
    expect(onOpenStepSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "run-1" }),
      "run-1-step-1",
    );
    expect(view).toHaveTextContent("Step · ask Deleted agent");
  });

  it("names a thread that owns the routine, opens its reply, and never offers it for the step", async () => {
    stored = [workflow()];
    runs = [run({ inputs: [{ ...run().inputs[0], botId: "thread-1" }] })];
    const { onOpenSourceReply } = renderPanel({ owners: { "thread-1": "Trip plan" } });
    const view = await openRun();
    expect(within(view).getByTestId("workflow-run-input")).toHaveTextContent("Trip plan");
    await fireEvent.click(within(view).getByRole("button", { name: "Open source reply" }));
    expect(onOpenSourceReply).toHaveBeenCalledTimes(1);
    cleanup();

    renderPanel({ owners: { "thread-1": "Trip plan" } });
    await fireEvent.click(await screen.findByRole("button", { name: "New workflow" }));
    expect(screen.queryByRole("option", { name: "Trip plan" })).not.toBeInTheDocument();
  });

  it("says the input's owner is gone once it was deleted", async () => {
    stored = [workflow()];
    runs = [run({ inputs: [{ ...run().inputs[0], botId: "thread-1" }] })];
    renderPanel();
    const view = await openRun();
    const source = within(view).getByRole("button", { name: "Open source reply" });
    expect(source).toBeDisabled();
    expect(source).toHaveAttribute("title", "The routine's agent or thread was deleted.");
  });

  it("opens directly on a run linked from elsewhere", async () => {
    stored = [workflow()];
    runs = [run()];
    renderPanel({ startFromRunId: "run-1" });
    expect(await screen.findByRole("region", { name: "Run of After the survey" })).toBeVisible();
  });

  it("shows no e-mail line on a run whose version does not send by e-mail", async () => {
    const done = run({
      step: { botId: "writer", state: "completed", attempt: 1, sessionId: "s1", threadId: "t1" },
      result: { text: "Three lines.", at: STAMP, sessionId: "s1" },
    });
    stored = [workflow()];
    // A run whose version does not send by e-mail shows no e-mail line.
    runs = [done];
    renderPanel({ startFromRunId: "run-1" });
    const plain = await screen.findByRole("region", { name: "Run of After the survey" });
    expect(within(plain).getByRole("region", { name: "Result" })).toHaveTextContent("Three lines.");
    expect(within(plain).queryByTestId("workflow-run-email")).not.toBeInTheDocument();
  });

  it("shows the e-mail as being prepared, then its state and receipt", async () => {
    const key = "workflow.w1.run-1";
    stored = [workflow()];
    runs = [
      run({
        step: { botId: "writer", state: "completed", attempt: 1, sessionId: "s1", threadId: "t1" },
        result: { text: "Three lines.", at: STAMP, sessionId: "s1" },
        emailKey: key,
      }),
    ];
    const send: EmailSend = {
      id: "send-1",
      key,
      kind: "workflow",
      source: {
        kind: "workflow",
        workflowId: "w1",
        workflowName: "After the survey",
        runId: "run-1",
      },
      botId: "writer",
      mailboxMessageId: null,
      replyMessageId: null,
      text: "Three lines.",
      textSha256: "digest",
      account: "owner@gmail.com",
      to: "owner@gmail.com",
      proposedTo: null,
      rfcMessageId: "<bastion.1@gmail.com>",
      state: "sent",
      waitingFor: null,
      detail: null,
      attempts: 1,
      lastAttemptAt: STAMP,
      notFoundAt: null,
      receipt: {
        account: "owner@gmail.com",
        to: "owner@gmail.com",
        acceptedAt: STAMP,
        gmailId: "42",
      },
      createdAt: STAMP,
      updatedAt: STAMP,
    };
    renderPanel({ startFromRunId: "run-1", emailSends: { [key]: send } });
    const view = await screen.findByRole("region", { name: "Run of After the survey" });
    const email = within(view).getByTestId("workflow-run-email");
    expect(email).toHaveTextContent("Sent");
    expect(email).toHaveTextContent("Sent from owner@gmail.com to owner@gmail.com");
    expect(email).toHaveTextContent("Gmail id 42");
  });
});

function cleanupRender(): void {
  cleanup();
}

describe("WorkflowsPanel rounds", () => {
  const HOUR = 3_600_000;
  const iso = (offset: number) => new Date(Date.now() + offset).toISOString();
  const TWO: WorkflowDefinition = {
    ...DEFINITION,
    inputs: [
      { kind: "routine-result", routineId: "routine-1" },
      { kind: "routine-result", routineId: "routine-2" },
    ],
    round: { zone: "UTC", deadline: "09:00" },
  };

  /** A round of today: “Daily survey” replied, “Weekly digest” not arrived. */
  function round(
    options: { deadline?: number; second?: number; patch?: Partial<WorkflowRun> } = {},
  ): WorkflowRun {
    const first = run().inputs[0];
    return run({
      id: "round-1",
      sourceKey: "round.2026-12-21",
      version: { ...TWO, number: 1, activatedAt: STAMP },
      inputs: [
        { ...first, slot: { identity: "daily.UTC.2026-12-21 07:00", at: iso(-2 * HOUR) } },
        {
          routineId: "routine-2",
          routineName: "Weekly digest",
          occurrenceId: null,
          botId: "chief",
          state: "expected",
          openedAt: iso(-2 * HOUR),
          slot: {
            identity: "daily.UTC.2026-12-21 08:00",
            at: iso(options.second ?? -HOUR),
          },
        },
      ],
      step: { botId: "writer", state: "pending", attempt: 0, sessionId: null, threadId: null },
      round: {
        date: "2026-12-21",
        zone: "UTC",
        opensAt: iso(-2 * HOUR),
        deadlineAt: iso(options.deadline ?? -HOUR / 2),
        cutAt: iso(20 * HOUR),
        status: "open",
        gapDates: ["2026-12-19", "2026-12-20"],
        extra: [],
      },
      ...options.patch,
    });
  }

  function routineBoard(missed: "skip" | "latest" | "ask"): RoutineBoard {
    const scheduled = (id: string, name: string, time: string): Routine => ({
      ...routine(id, name),
      schedule: { kind: "daily", times: [time], zone: "UTC", missed },
    });
    return {
      routines: [
        scheduled("routine-1", "Daily survey", "07:00"),
        scheduled("routine-2", "Weekly digest", "08:00"),
      ],
      occurrences: [],
      webhook: { origin: null, error: null },
      started: true,
      revision: 1,
    };
  }

  async function openRound(): Promise<HTMLElement> {
    await fireEvent.click(await screen.findByRole("button", { name: "Runs of After the survey" }));
    await fireEvent.click(await screen.findByRole("button", { name: "Open the round dec 21" }));
    return screen.findByRole("region", { name: "Run of After the survey" });
  }

  it("lists a round with what is missing, and closes it without step after the deadline", async () => {
    stored = [workflow({ active: { ...TWO, number: 1, activatedAt: STAMP } })];
    runs = [round()];
    renderPanel({ routineBoard: routineBoard("skip") });
    expect(await screen.findByText(/Last round: Dec 21 · Incomplete · 1 of 2/)).toBeVisible();
    await fireEvent.click(await screen.findByRole("button", { name: "Runs of After the survey" }));
    const row = screen
      .getByRole("region", { name: "Runs" })
      .querySelector('[data-run-id="round-1"]') as HTMLElement;
    expect(row).toHaveTextContent("Round Dec 21");
    expect(within(row).getByTestId("workflow-round-progress-round-1")).toHaveTextContent(
      "1 of 2 — missing “Weekly digest” · version 1",
    );
    expect(within(row).getByTestId("workflow-run-state-round-1")).toHaveTextContent("Incomplete");

    await fireEvent.click(within(row).getByRole("button", { name: "Open the round dec 21" }));
    const view = await screen.findByRole("region", { name: "Run of After the survey" });
    expect(within(view).getByTestId("workflow-round-progress")).toHaveTextContent(
      "1 of 2 — missing “Weekly digest”",
    );
    expect(within(view).getByTestId("workflow-round-incomplete")).toHaveTextContent(
      /Incomplete — waiting until the next round opens/,
    );
    expect(within(view).getByTestId("workflow-round-gap")).toHaveTextContent(
      "No round on Sat, Dec 19 or Sun, Dec 20: Bastion was closed when they were due.",
    );
    const inputs = within(view).getAllByTestId("workflow-run-input");
    expect(within(inputs[1]).getByTestId("workflow-run-input-state")).toHaveTextContent(
      "Missed while Bastion was closed",
    );
    expect(inputs[1]).toHaveTextContent("skips runs missed while Bastion is closed");
    expect(inputs[1]).toHaveTextContent(/Scheduled\d{2}:\d{2} \(UTC\)/);

    await fireEvent.click(within(view).getByRole("button", { name: "Close without step" }));
    await waitFor(() =>
      expect(window.openbot.workflows.closeRound).toHaveBeenCalledWith("round-1"),
    );
  });

  it("shows the effect of each missed-run policy, and a source still scheduled", async () => {
    stored = [workflow({ active: { ...TWO, number: 1, activatedAt: STAMP } })];
    runs = [round()];
    renderPanel({ routineBoard: routineBoard("latest") });
    let view = await openRound();
    expect(view).toHaveTextContent("runs only its most recent missed run");
    cleanupRender();

    runs = [round()];
    const asked = routineBoard("ask");
    asked.routines[1].missed = {
      count: 1,
      from: Date.parse(runs[0].inputs[1].slot?.at ?? ""),
      to: Date.parse(runs[0].inputs[1].slot?.at ?? ""),
      identity: "daily.UTC.2026-12-21 08:00",
    };
    renderPanel({ routineBoard: asked });
    view = await openRound();
    expect(view).toHaveTextContent("choose Run now in Routines");
    cleanupRender();

    // Before the deadline, with B still to come: waiting, nothing to close.
    runs = [round({ deadline: 2 * HOUR, second: HOUR })];
    renderPanel({ routineBoard: routineBoard("skip") });
    view = await openRound();
    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent(
      "Waiting for the routines",
    );
    expect(within(view).queryByRole("button", { name: "Close without step" })).toBeNull();
    expect(within(view).getAllByTestId("workflow-run-input-state")[1]).toHaveTextContent(
      /^Scheduled \d{2}:\d{2}$/,
    );
  });

  it("offers Run again on a source that never arrived or failed, never on one that replied", async () => {
    stored = [workflow({ active: { ...TWO, number: 1, activatedAt: STAMP } })];
    runs = [round()];
    renderPanel({ routineBoard: routineBoard("skip") });
    let view = await openRound();
    expect(
      within(view).queryByRole("button", { name: "Run “Daily survey” again for this round" }),
    ).toBeNull();
    const again = within(view).getByRole("button", {
      name: "Run “Weekly digest” again for this round",
    });
    await fireEvent.click(again);
    await waitFor(() =>
      expect(window.openbot.workflows.rerunSource).toHaveBeenCalledWith("round-1", "routine-2"),
    );
    cleanupRender();

    // A Run again that could not start says why and is offered again.
    const failed = round();
    failed.inputs[1].rerun = {
      requestId: "11111111-2222-4333-8444-555555555555",
      at: iso(0),
      error: "Run again did not start: Routines are starting.",
    };
    runs = [failed];
    renderPanel({ routineBoard: routineBoard("skip") });
    view = await openRound();
    const source = within(view).getAllByTestId("workflow-run-input")[1];
    expect(within(source).getByTestId("workflow-run-input-state")).toHaveTextContent(
      "Run again did not start",
    );
    expect(source).toHaveTextContent("Routines are starting.");
    expect(
      within(source).getByRole("button", { name: "Run “Weekly digest” again for this round" }),
    ).toBeEnabled();
    cleanupRender();

    // One on its way is not offered twice.
    const asked = round();
    asked.inputs[1].rerun = { requestId: "11111111-2222-4333-8444-555555555555", at: iso(0) };
    runs = [asked];
    renderPanel({ routineBoard: routineBoard("skip") });
    view = await openRound();
    expect(within(view).getAllByTestId("workflow-run-input-state")[1]).toHaveTextContent(
      "Run again requested",
    );
    expect(within(view).queryByRole("button", { name: /again for this round/ })).toBeNull();
  });

  it("shows an archived round with what arrived too late", async () => {
    stored = [workflow({ active: { ...TWO, number: 1, activatedAt: STAMP } })];
    const archived = round();
    archived.round = {
      ...(archived.round as NonNullable<WorkflowRun["round"]>),
      status: "archived",
      closedAt: iso(0),
      gapDates: undefined,
      extra: [
        {
          routineId: "routine-2",
          occurrenceId: "late",
          identity: "daily.UTC.2026-12-21 08:00",
          trigger: "schedule",
          at: iso(0),
          why: "archived",
        },
      ],
    };
    runs = [archived];
    renderPanel({ routineBoard: routineBoard("skip") });
    const view = await openRound();
    expect(view).toHaveTextContent("Archived as incomplete");
    expect(view).toHaveTextContent("No step ran and no e-mail was sent.");
    expect(view).toHaveTextContent("“Weekly digest” also arrived (schedule, ");
    expect(view).toHaveTextContent("only recorded: the round was archived");
    expect(within(view).queryByRole("button", { name: "Close without step" })).toBeNull();
    expect(within(view).queryByTestId("workflow-round-gap")).toBeNull();
  });

  it("shows a reply that came once the round was closed as only recorded, not counted", async () => {
    stored = [workflow({ active: { ...TWO, number: 1, activatedAt: STAMP } })];
    const closed = round();
    closed.round = {
      ...(closed.round as NonNullable<WorkflowRun["round"]>),
      status: "closed",
      closedAt: iso(-HOUR / 4),
      gapDates: undefined,
    };
    closed.inputs[1] = {
      ...closed.inputs[1],
      occurrenceId: "occurrence-2",
      trigger: "schedule",
      state: "completed",
      endedAt: iso(0),
      replyMessageId: "reply-2",
      text: "Too late.",
      afterRound: "closed",
    };
    runs = [closed];
    renderPanel({ routineBoard: routineBoard("skip") });
    const view = await openRound();
    expect(within(view).getByTestId("workflow-round-progress")).toHaveTextContent(
      "1 of 2 — missing “Weekly digest”",
    );
    expect(within(view).getByTestId("workflow-run-after-round")).toHaveTextContent(
      "This reply came after the round was closed. It is only recorded: it did not count for this round.",
    );
    expect(within(view).queryByTestId("workflow-run-after-deadline")).toBeNull();
    expect(within(view).getByTestId("workflow-run-step")).toHaveTextContent("Not started");
    expect(within(view).queryByRole("button", { name: /again for this round/ })).toBeNull();
  });

  it("says a reply after the deadline will count while it waits, and that it counted once it came", async () => {
    stored = [workflow({ active: { ...TWO, number: 1, activatedAt: STAMP } })];
    const rerun = { requestId: "11111111-2222-4333-8444-555555555555", at: iso(-HOUR / 4) };
    const waiting = round();
    waiting.inputs[1] = {
      ...waiting.inputs[1],
      occurrenceId: "occurrence-2",
      trigger: "manual",
      state: "waiting",
      rerun,
      afterDeadline: true,
    };
    runs = [waiting];
    renderPanel({ routineBoard: routineBoard("skip") });
    let view = await openRound();
    expect(within(view).getByTestId("workflow-run-after-deadline-waiting")).toHaveTextContent(
      "Run again after the deadline. The round is still waiting, so this reply will count, once.",
    );
    expect(within(view).queryByTestId("workflow-run-after-deadline")).toBeNull();
    cleanupRender();

    const counted = round({ patch: { step: { ...waiting.step, state: "queued" } } });
    counted.round = { ...(counted.round as NonNullable<WorkflowRun["round"]>), status: "ready" };
    counted.inputs[1] = {
      ...waiting.inputs[1],
      state: "completed",
      endedAt: iso(0),
      replyMessageId: "reply-2",
      text: "Late but counted.",
    };
    runs = [counted];
    renderPanel({ routineBoard: routineBoard("skip") });
    view = await openRound();
    expect(within(view).getByTestId("workflow-run-after-deadline")).toHaveTextContent(
      "This reply came after the deadline. The round was still waiting, so it counted, once.",
    );
    expect(within(view).queryByTestId("workflow-run-after-deadline-waiting")).toBeNull();
    cleanupRender();

    // A re-run that failed claims neither.
    const failed = round();
    failed.inputs[1] = {
      ...waiting.inputs[1],
      state: "failed",
      endedAt: iso(0),
      reason: "The routine's turn failed.",
    };
    runs = [failed];
    renderPanel({ routineBoard: routineBoard("skip") });
    view = await openRound();
    expect(within(view).queryByTestId("workflow-run-after-deadline")).toBeNull();
    expect(within(view).queryByTestId("workflow-run-after-deadline-waiting")).toBeNull();
  });

  it("does not call a late run that was not run again a Run again", async () => {
    stored = [workflow({ active: { ...TWO, number: 1, activatedAt: STAMP } })];
    // A missed slot run late by the routine's own schedule, past the round's deadline.
    const late = round();
    late.inputs[1] = {
      ...late.inputs[1],
      occurrenceId: "occurrence-2",
      trigger: "schedule",
      state: "waiting",
      afterDeadline: true,
    };
    runs = [late];
    renderPanel({ routineBoard: routineBoard("latest") });
    const view = await openRound();
    const note = within(view).getByTestId("workflow-run-after-deadline-waiting");
    expect(note).toHaveTextContent(
      "This run started after the deadline. The round is still waiting, so its reply will count, once.",
    );
    expect(note).not.toHaveTextContent("Run again after the deadline");
    expect(view).not.toHaveTextContent("Run again after the deadline");
  });

  it("words a round's waiting step for several routines", async () => {
    stored = [workflow({ active: { ...TWO, number: 1, activatedAt: STAMP } })];
    const working = round({ deadline: 2 * HOUR });
    working.inputs[1] = {
      ...working.inputs[1],
      occurrenceId: "occurrence-2",
      trigger: "schedule",
      state: "waiting",
    };
    runs = [working];
    renderPanel({ routineBoard: routineBoard("skip") });
    const view = await openRound();
    expect(within(view).getByTestId("workflow-run-state")).toHaveTextContent(
      "Waiting for the routines",
    );
    expect(within(view).getByTestId("workflow-run-step")).toHaveTextContent(
      "Waiting for the routines' replies",
    );
  });

  it("never says Missed while Bastion was closed of a routine whose agent was deleted", async () => {
    stored = [workflow({ active: { ...TWO, number: 1, activatedAt: STAMP } })];
    runs = [round()];
    const board = routineBoard("skip");
    board.routines[1].ownerDeleted = true;
    renderPanel({ routineBoard: board });
    const view = await openRound();
    const source = within(view).getAllByTestId("workflow-run-input")[1];
    expect(within(source).getByTestId("workflow-run-input-state")).toHaveTextContent(
      "Agent or thread deleted",
    );
    expect(source).not.toHaveTextContent("Missed while Bastion was closed");
    expect(within(view).queryByRole("button", { name: /again for this round/ })).toBeNull();
  });
});

describe("describeVersion", () => {
  it("says which version runs and whether a draft waits", () => {
    const active = { ...DEFINITION, number: 3, activatedAt: STAMP };
    expect(describeVersion({ active: null, draft: DEFINITION })).toBe("Not activated yet");
    expect(describeVersion({ active, draft: null })).toBe("Version 3 active");
    expect(describeVersion({ active, draft: DEFINITION })).toBe(
      "Version 3 active, draft not activated",
    );
  });
});
