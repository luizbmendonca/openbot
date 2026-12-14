import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Routine } from "../../../shared/routines";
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
  input: { kind: "routine-result", routineId: "routine-1" },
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
    routines?: Routine[];
    bots?: typeof BOTS;
  } = {},
) {
  const onClose = vi.fn();
  let setBoard: (board: WorkflowBoard) => void = () => undefined;
  render(() => {
    const [value, setValue] = createSignal<WorkflowBoard | null>(options.initial ?? null);
    setBoard = setValue;
    return (
      <WorkflowsPanel
        bots={options.bots ?? BOTS}
        routines={options.routines ?? ROUTINES}
        board={value()}
        onBoardChange={setValue}
        emailAccount={options.emailAccount ?? null}
        startFromRoutineId={options.startFromRoutineId}
        onClose={onClose}
      />
    );
  });
  return { onClose, setBoard: (next: WorkflowBoard) => setBoard(next) };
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
    await fireEvent.click(within(form).getByLabelText("Send the result by email"));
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
    expect(within(plan).queryByText(/Gmail is not connected/)).not.toBeInTheDocument();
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
        input: {
          routineId: "routine-1",
          routineName: "Daily survey",
          occurrenceId: "o1",
          trigger: "manual",
          botId: "chief",
          state: "completed",
          openedAt: STAMP,
        },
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
