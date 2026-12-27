import { createEffect, createMemo, createSignal, For, Index, onMount, Show } from "solid-js";
import type { EmailSend } from "../../../shared/email";
import type { DailySchedule, Routine, RoutineBoard } from "../../../shared/routines";
import {
  defaultRoundSettings,
  describeNextRound,
  type NamedRoundSource,
  roundPlan,
  roundProgressLabel,
  roundSourceIssue,
  roundTitle,
} from "../../../shared/workflow-rounds";
import {
  activationBlock,
  continuePartialBlock,
  draftProblem,
  lastRun,
  retryStepBlock,
  runRoutinesLabel,
  runState,
  runStateLabel,
  sameDefinition,
  WORKFLOW_APP_OPEN_NOTICE,
  WORKFLOW_DRAFT_PROBLEMS,
  WORKFLOW_EMAIL_NOT_CONNECTED,
  WORKFLOW_INPUTS_MAX,
  WORKFLOW_NAME_MAX,
  WORKFLOW_REVIEW_REASONS,
  WORKFLOW_STATE_LABELS,
  type Workflow,
  type WorkflowBoard,
  type WorkflowDefinition,
  type WorkflowRun,
  type WorkflowRunInput,
  workflowPlanPreview,
  workflowState,
} from "../../../shared/workflows";
import { errorMessage } from "../errors";
import { formatRunTime, WorkflowRunView } from "./WorkflowRunView";

interface WorkflowAgent {
  id: string;
  name: string;
  /** Still being created: it cannot work yet, so it is not offered for the step. */
  settingUp?: boolean;
}

interface WorkflowsPanelProps {
  /** Agents only: what a step can ask. */
  bots: WorkflowAgent[];
  /** The name of an agent or thread, which can own a routine; null when it was deleted. */
  ownerName: (botId: string) => string | null;
  /** Every routine; null while they load. */
  routines: Routine[] | null;
  /**
   * The routines with their occurrences: what a round shows of a source that has not arrived
   * (scheduled, awaiting approval, missed while Bastion was closed…).
   */
  routineBoard?: RoutineBoard | null;
  board: WorkflowBoard | null;
  onBoardChange: (board: WorkflowBoard) => void;
  /** The connected Gmail account; null when none is connected. */
  emailAccount: string | null;
  /** Email sends by key, to show the send of a run's result on the run. */
  emailSends?: Readonly<Record<string, EmailSend>>;
  /** Opens the editor on a new workflow that uses this routine ("Use in workflow"). */
  startFromRoutineId?: string | null;
  /** Opens the panel on this run (a link from elsewhere in the app). */
  startFromRunId?: string | null;
  /** Opens the routine agent's conversation at the reply of one of a run's inputs. */
  onOpenSourceReply?: (run: WorkflowRun, input: WorkflowRunInput) => void;
  /** Opens a step session beside its agent. */
  onOpenStepSession?: (run: WorkflowRun, sessionId: string) => void;
  /** Opens a delegated research beside the agent that asked for it. */
  onOpenResearch?: (botId: string, runId: string) => void;
  onClose: () => void;
}

interface Form {
  /** Null for a workflow not saved yet. */
  id: string | null;
  revision: number;
  name: string;
  /** One per input, in order; "" for one not chosen yet. */
  routineIds: string[];
  /** With two or more routines: the reference zone and deadline of each round. */
  zone: string;
  deadline: string;
  /**
   * The person set the zone or the deadline (or they were saved): they stay as set. Until then
   * they follow the routines chosen: the first one's zone, the latest time plus an hour.
   */
  roundEdited: boolean;
  botId: string;
  request: string;
  emailResult: boolean;
}

function definitionOfForm(
  form: Form,
  round: WorkflowDefinition["round"] | undefined,
): WorkflowDefinition {
  return {
    inputs: form.routineIds.map((routineId) => ({ kind: "routine-result", routineId })),
    step: { kind: "ask-agent", botId: form.botId, request: form.request.trim() },
    emailResult: form.emailResult,
    ...(form.routineIds.length > 1 && round ? { round } : {}),
  };
}

/** Every IANA zone this runtime knows, for the reference zone's suggestions. */
function knownZones(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  try {
    return intl.supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
}

/** What the workflow would do next: its draft, else its active version. */
function editable(workflow: Workflow): WorkflowDefinition | null {
  return workflow.draft ?? workflow.active;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "Routine", then "Routine 2", "Routine 3"… */
function routineLabel(index: number): string {
  return index === 0 ? "Routine" : `Routine ${index + 1}`;
}

/** "Version 2 active, draft not activated", "Version 1 active" or "Not activated yet". */
export function describeVersion(workflow: Pick<Workflow, "active" | "draft">): string {
  if (!workflow.active) return "Not activated yet";
  return `Version ${workflow.active.number} active${workflow.draft ? ", draft not activated" : ""}`;
}

export function WorkflowsPanel(props: WorkflowsPanelProps) {
  const [form, setForm] = createSignal<Form | null>(null);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  /** The workflow whose Remove asks to confirm. */
  const [confirmingRemove, setConfirmingRemove] = createSignal<string | null>(null);
  /** The workflow whose runs are listed, and the run opened from that list. */
  const [runsOf, setRunsOf] = createSignal<string | null>(null);
  const [openRunId, setOpenRunId] = createSignal<string | null>(null);

  const workflows = () => props.board?.workflows ?? [];
  const allRuns = () => props.board?.runs ?? [];
  const listedRuns = createMemo(() => {
    const id = runsOf();
    return id ? allRuns().filter((run) => run.workflowId === id) : [];
  });
  /** Workflows that were removed and still have runs, newest run first: their runs stay readable. */
  const removedWorkflows = createMemo(() => {
    const existing = new Set(workflows().map((workflow) => workflow.id));
    const groups = new Map<string, { id: string; name: string; count: number }>();
    for (const run of allRuns()) {
      if (existing.has(run.workflowId)) continue;
      const group = groups.get(run.workflowId);
      if (group) group.count += 1;
      else groups.set(run.workflowId, { id: run.workflowId, name: run.workflowName, count: 1 });
    }
    return [...groups.values()];
  });
  /** A run as one word; "Failed", not "Needs action", when its step can no longer be retried. */
  const stateOf = (run: WorkflowRun) => runState(run, retryStepBlock(run, workflows()) !== null);
  const openRun = createMemo(() => {
    const id = openRunId();
    return id ? (allRuns().find((run) => run.id === id) ?? null) : null;
  });
  /** The listed workflow waits for several routines: its runs are rounds. */
  const listedWaitsForAll = () => {
    const listed = workflows().find((workflow) => workflow.id === runsOf());
    const definition = listed?.active ?? listed?.draft;
    return Boolean(definition && definition.inputs.length > 1);
  };
  const runsTitle = () => {
    const id = runsOf();
    return (
      workflows().find((workflow) => workflow.id === id)?.name ??
      listedRuns()[0]?.workflowName ??
      "this workflow"
    );
  };

  function showRuns(workflowId: string, runId: string | null = null): void {
    setNotice("");
    setError("");
    setConfirmingRemove(null);
    setRunsOf(workflowId);
    setOpenRunId(runId);
  }

  const routines = () => props.routines ?? [];
  const routineName = (routineId: string) =>
    routines().find((routine) => routine.id === routineId)?.name ?? null;
  const agentName = (botId: string) => props.bots.find((bot) => bot.id === botId)?.name ?? null;
  const routineOf = (routineId: string) =>
    routines().find((routine) => routine.id === routineId) ?? null;
  const owners = {
    routineExists: (routineId: string) => routineName(routineId) !== null,
    botExists: (botId: string) => agentName(botId) !== null,
    routineOf,
  };
  /** The chosen routines that can wait for each other, with their names, in order. */
  const roundSources = (routineIds: readonly string[]): NamedRoundSource[] | null => {
    const sources: NamedRoundSource[] = [];
    for (const routineId of routineIds) {
      const routine = routineOf(routineId);
      if (!routine || roundSourceIssue(routine, Date.now()) || routine.schedule?.kind !== "daily") {
        return null;
      }
      sources.push({ routineId, name: routine.name, schedule: routine.schedule as DailySchedule });
    }
    return sources;
  };
  /**
   * The defaults of the round settings once every routine is chosen and can wait for the others;
   * null before. Defaults from part of the routines would be wrong once the rest are chosen.
   */
  const roundDefaults = (routineIds: readonly string[]): WorkflowDefinition["round"] | null => {
    if (routineIds.length < 2 || routineIds.some((routineId) => !routineId)) return null;
    const sources = roundSources(routineIds);
    return sources ? defaultRoundSettings(sources, Date.now()) : null;
  };
  /**
   * The round settings a form stands for: as set, else the defaults of its routines. Until the
   * person sets them and while not every routine qualifies, there are none: nothing is saved that
   * the routines still to be chosen would change.
   */
  const roundOfForm = (current: Form): WorkflowDefinition["round"] | undefined => {
    if (current.routineIds.length < 2) return undefined;
    if (current.roundEdited) return { zone: current.zone, deadline: current.deadline };
    return roundDefaults(current.routineIds) ?? undefined;
  };
  const editing = createMemo(() => {
    const id = form()?.id;
    return id ? (workflows().find((workflow) => workflow.id === id) ?? null) : null;
  });

  function newForm(routineId = ""): Form {
    const name = routineId ? routineName(routineId) : null;
    return {
      id: null,
      revision: 0,
      name: name ? `After ${name}`.slice(0, WORKFLOW_NAME_MAX) : "",
      routineIds: [routineId],
      zone: "",
      deadline: "",
      roundEdited: false,
      botId: "",
      request: "",
      emailResult: false,
    };
  }

  function formFor(workflow: Workflow): Form {
    const definition = editable(workflow);
    // A deleted routine or agent shows as not chosen, so the person picks another.
    const routineIds = (definition?.inputs.map((input) => input.routineId) ?? [""]).map(
      (routineId) => (owners.routineExists(routineId) ? routineId : ""),
    );
    const botId = definition?.step.botId ?? "";
    const saved = definition?.round;
    // Saved settings equal to the defaults of the routines go on following them.
    const defaults = saved ? roundDefaults(routineIds) : null;
    const followsRoutines =
      defaults?.zone === saved?.zone && defaults?.deadline === saved?.deadline;
    return {
      id: workflow.id,
      revision: workflow.revision,
      name: workflow.name,
      routineIds,
      zone: saved?.zone ?? "",
      deadline: saved?.deadline ?? "",
      roundEdited: Boolean(saved) && !followsRoutines,
      botId: owners.botExists(botId) ? botId : "",
      request: definition?.step.request ?? "",
      emailResult: definition?.emailResult ?? false,
    };
  }

  function openForm(next: Form | null): void {
    setNotice("");
    setError("");
    setConfirmingRemove(null);
    setForm(next);
  }

  function update(patch: Partial<Form>): void {
    const current = form();
    if (current) setForm({ ...current, ...patch });
  }

  /** The ids offered in a select, stable while the list is rebuilt with the same ids. */
  const sameIds = (a: string[], b: string[]) =>
    a.length === b.length && a.every((id, index) => id === b[index]);
  const routineOptions = createMemo(() => routines().map((routine) => routine.id), undefined, {
    equals: sameIds,
  });
  const agentOptions = createMemo(
    () =>
      props.bots.filter((bot) => !bot.settingUp || bot.id === form()?.botId).map((bot) => bot.id),
    undefined,
    { equals: sameIds },
  );

  const routineSelects: HTMLSelectElement[] = [];
  let agentSelect: HTMLSelectElement | undefined;
  // After any change to the options, each select shows the form's choice again.
  createEffect(() => {
    const current = form();
    routineOptions();
    agentOptions();
    if (!current) return;
    current.routineIds.forEach((routineId, index) => {
      const select = routineSelects[index];
      if (select?.isConnected && select.value !== routineId) select.value = routineId;
    });
    if (agentSelect?.isConnected && agentSelect.value !== current.botId) {
      agentSelect.value = current.botId;
    }
  });

  // A form whose workflow was removed elsewhere closes with a notice instead of failing on Save.
  createEffect(() => {
    const current = form();
    if (!current?.id || !props.board || editing()) return;
    const name = current.name.trim() || "This workflow";
    openForm(null);
    setNotice(`${name} was removed elsewhere, so the editor closed.`);
  });

  onMount(() => {
    if (props.startFromRoutineId) setForm(newForm(props.startFromRoutineId));
    window.openbot.workflows
      .board()
      .then((board) => {
        props.onBoardChange(board);
        const linked = board.runs.find((run) => run.id === props.startFromRunId);
        if (linked && !form()) showRuns(linked.workflowId, linked.id);
      })
      .catch((cause) => setError(errorMessage(cause, "Bastion could not load workflows.")));
  });

  async function run<T>(action: () => Promise<T>, fallback: string): Promise<T | undefined> {
    if (busy()) return undefined;
    setBusy(true);
    setError("");
    try {
      return await action();
    } catch (cause) {
      setError(errorMessage(cause, fallback));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function refresh(): Promise<void> {
    props.onBoardChange(await window.openbot.workflows.board());
  }

  async function act(action: () => Promise<unknown>, fallback: string): Promise<void> {
    await run(async () => {
      try {
        await action();
      } finally {
        // Also after a refusal: a stale revision means the list here is old.
        await refresh().catch(() => undefined);
      }
    }, fallback);
  }

  function saveForm(current: Form): Promise<Workflow> {
    return window.openbot.workflows.save({
      ...(current.id ? { id: current.id, expectedRevision: current.revision } : {}),
      name: current.name,
      definition: definitionOfForm(current, roundOfForm(current)),
    });
  }

  async function saveDraft(): Promise<void> {
    const current = form();
    if (!current) return;
    const saved = await run(async () => {
      const workflow = await saveForm(current);
      await refresh();
      return workflow;
    }, "Bastion could not save this workflow.");
    if (saved) openForm(null);
  }

  async function activate(): Promise<void> {
    const current = form();
    if (!current) return;
    const activated = await run(async () => {
      const saved = await saveForm(current);
      // Saved as a draft even if activating is refused: the form follows the stored revision.
      // The board first, so the form finds the workflow it now edits.
      await refresh();
      setForm({ ...current, id: saved.id, revision: saved.revision });
      try {
        return await window.openbot.workflows.activate(saved.id, saved.revision);
      } finally {
        await refresh().catch(() => undefined);
      }
    }, "Bastion could not activate this workflow.");
    if (activated) openForm(null);
  }

  async function remove(workflow: Workflow): Promise<void> {
    setConfirmingRemove(null);
    await run(async () => {
      props.onBoardChange(await window.openbot.workflows.remove(workflow.id));
    }, "Bastion could not remove this workflow.");
  }

  /** One line for the list: what the workflow would do, in the fewest words. */
  function describe(workflow: Workflow): string {
    const definition = editable(workflow);
    if (!definition) return "";
    const routine =
      definition.inputs
        .map(({ routineId }) =>
          routineId ? (routineName(routineId) ?? "Deleted routine") : "no routine chosen",
        )
        .join(", ") || "no routine chosen";
    const agent = definition.step.botId
      ? (agentName(definition.step.botId) ?? "Deleted agent")
      : "no agent chosen";
    return `After routine${definition.inputs.length > 1 ? "s" : ""}: ${routine} · Ask: ${agent}${
      definition.emailResult ? " · result by e-mail" : ""
    }`;
  }

  function describeLastRun(workflow: Workflow): string {
    const run = props.board ? lastRun(props.board, workflow.id) : null;
    if (!run) return "No runs yet";
    if (run.round) {
      return `Last round: ${roundTitle(run.round).replace(/^Round /, "")} · ${runStateLabel(
        run,
        stateOf(run),
      )} · ${roundProgressLabel(run)}`;
    }
    return `Last run: ${runStateLabel(run, stateOf(run))} · ${new Date(
      run.createdAt,
    ).toLocaleString()}`;
  }

  /** Triggers one routine of an open round once, by hand; its reply counts for the round. */
  async function rerunSource(target: WorkflowRun, input: WorkflowRunInput): Promise<void> {
    await act(
      () => window.openbot.workflows.rerunSource(target.id, input.routineId),
      `Bastion could not run “${input.routineName}” again.`,
    );
  }

  /** Goes on with what a partial research left, for one input or for the step. */
  async function continuePartial(target: WorkflowRun, routineId?: string): Promise<void> {
    await act(
      () => window.openbot.workflows.continuePartial(target.id, routineId),
      "Bastion could not continue with the partial result.",
    );
  }

  /** Ends an incomplete round without its step: no step, no e-mail. */
  async function closeRound(target: WorkflowRun): Promise<void> {
    await act(
      () => window.openbot.workflows.closeRound(target.id),
      "Bastion could not close this round.",
    );
  }

  /** Retries only the step: the routine is not triggered. */
  async function retryStep(target: WorkflowRun): Promise<void> {
    await act(
      () => window.openbot.workflows.retryStep(target.id),
      "Bastion could not retry this step.",
    );
  }

  /** Stops the step working now: interrupted, retryable; the run is not cancelled. */
  async function stopStep(target: WorkflowRun): Promise<void> {
    await act(
      () => window.openbot.workflows.stopStep(target.id),
      "Bastion could not stop this step.",
    );
  }

  return (
    <main class="initial-setup-screen">
      <section
        class="initial-setup connections-panel routines-panel workflows-panel"
        role="dialog"
        aria-labelledby="workflows-title"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">Bastion</p>
          <h1 id="workflows-title">Workflows</h1>
          <p class="initial-setup-intro">
            When a routine gets its reply, another agent continues the work with it, and the result
            appears in Results. {WORKFLOW_APP_OPEN_NOTICE}
          </p>
        </header>

        <Show when={notice()}>
          <p class="connections-note routine-notice" role="status">
            {notice()}
          </p>
        </Show>

        <Show when={!form() && !runsOf()}>
          <div class="routine-new">
            <button
              type="button"
              class="initial-setup-save"
              disabled={busy()}
              onClick={() => openForm(newForm())}
            >
              New workflow
            </button>
          </div>
        </Show>

        <Show
          when={form()}
          fallback={
            <Show when={runsOf()} fallback={workflowList()}>
              <Show
                when={openRun()}
                fallback={
                  <section class="connections-list workflow-runs" aria-label="Runs">
                    <h2 class="workflow-runs-title">Runs of {runsTitle()}</h2>
                    <Show
                      when={listedRuns().length}
                      fallback={
                        <p class="connections-empty">
                          {listedWaitsForAll()
                            ? "No rounds yet. A round opens at the first scheduled time of a day all the routines run."
                            : "No runs yet. A run opens when the routine gets its agent's reply."}
                        </p>
                      }
                    >
                      <ul>
                        <For each={listedRuns()}>
                          {(run) => (
                            <li class="connection-row routine-row" data-run-id={run.id}>
                              <span class="connection-copy">
                                <Show
                                  when={run.round}
                                  fallback={
                                    <>
                                      <strong>{formatRunTime(run.createdAt)}</strong>
                                      <small>
                                        {capitalized(runRoutinesLabel(run))} · version{" "}
                                        {run.version.number}
                                      </small>
                                    </>
                                  }
                                >
                                  {(round) => (
                                    <>
                                      <strong>{roundTitle(round())}</strong>
                                      <small data-testid={`workflow-round-progress-${run.id}`}>
                                        {roundProgressLabel(run)} · version {run.version.number}
                                      </small>
                                    </>
                                  )}
                                </Show>
                                <Show
                                  when={
                                    run.round?.reason ??
                                    run.inputs.find((input) => input.reason)?.reason ??
                                    run.step.reason
                                  }
                                >
                                  {(reason) => <small class="connection-reason">{reason()}</small>}
                                </Show>
                              </span>
                              <span
                                class={`connection-state workflow-run-state-${stateOf(run)}`}
                                data-testid={`workflow-run-state-${run.id}`}
                              >
                                {runStateLabel(run, stateOf(run))}
                              </span>
                              <span class="routine-row-actions">
                                <button
                                  type="button"
                                  class="mac-permission-action"
                                  aria-label={
                                    run.round
                                      ? `Open the ${roundTitle(run.round).toLowerCase()}`
                                      : `Open the run of ${formatRunTime(run.createdAt)}`
                                  }
                                  onClick={() => setOpenRunId(run.id)}
                                >
                                  Open run
                                </button>
                              </span>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>
                    <div class="initial-setup-actions">
                      <button
                        type="button"
                        class="initial-setup-secondary"
                        onClick={() => setRunsOf(null)}
                      >
                        Back to workflows
                      </button>
                    </div>
                  </section>
                }
              >
                {(run) => (
                  <WorkflowRunView
                    run={run()}
                    runs={allRuns()}
                    agentName={props.ownerName}
                    busy={busy()}
                    emailSend={
                      (run().emailKey ? props.emailSends?.[run().emailKey as string] : null) ?? null
                    }
                    onBack={() => setOpenRunId(null)}
                    onOpenSourceReply={props.onOpenSourceReply}
                    onOpenStepSession={props.onOpenStepSession}
                    onRetryStep={(target) => void retryStep(target)}
                    retryBlocked={retryStepBlock(run(), workflows())}
                    onStopStep={(target) => void stopStep(target)}
                    routineBoard={props.routineBoard ?? null}
                    onCloseRound={(target) => void closeRound(target)}
                    onRerunSource={(target, input) => void rerunSource(target, input)}
                    onOpenResearch={props.onOpenResearch}
                    onContinuePartial={(target, routineId) =>
                      void continuePartial(target, routineId)
                    }
                    continueBlocked={(routineId) =>
                      continuePartialBlock(run(), routineId, workflows())
                    }
                  />
                )}
              </Show>
            </Show>
          }
        >
          {(current) => editor(current)}
        </Show>

        <Show when={error()}>
          <p class="initial-setup-error" role="alert">
            {error()}
          </p>
        </Show>

        <Show when={!form() && !runsOf()}>
          <div class="initial-setup-actions">
            <button type="button" class="initial-setup-secondary" onClick={() => props.onClose()}>
              Close
            </button>
          </div>
        </Show>
      </section>
    </main>
  );

  function workflowList() {
    return (
      <>
        {existingWorkflows()}
        <Show when={removedWorkflows().length}>
          <section class="connections-list workflow-removed" aria-label="Removed workflows">
            <h2 class="workflow-runs-title">Removed workflows</h2>
            <ul>
              <For each={removedWorkflows()}>
                {(removed) => (
                  <li class="connection-row routine-row" data-removed-workflow-id={removed.id}>
                    <span class="connection-copy">
                      <strong>{removed.name}</strong>
                      <small>
                        Removed. {removed.count === 1 ? "1 run" : `${removed.count} runs`} kept.
                      </small>
                    </span>
                    <span class="routine-row-actions">
                      <button
                        type="button"
                        class="mac-permission-action"
                        aria-label={`Runs of removed workflow ${removed.name}`}
                        onClick={() => showRuns(removed.id)}
                      >
                        Runs
                      </button>
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>
      </>
    );
  }

  function existingWorkflows() {
    return (
      <section class="connections-list" aria-label="Workflows">
        <Show
          when={workflows().length}
          fallback={<p class="connections-empty">No workflows yet.</p>}
        >
          <ul>
            <For each={workflows()}>
              {(workflow) => (
                <li class="connection-row routine-row">
                  <span class="connection-copy">
                    <strong>{workflow.name}</strong>
                    <small>{describe(workflow)}</small>
                    <small>{describeVersion(workflow)}</small>
                    <small data-testid={`workflow-last-run-${workflow.id}`}>
                      {describeLastRun(workflow)}
                    </small>
                    <Show when={workflow.review}>
                      {(review) => (
                        <small class="connection-reason workflow-review">
                          {WORKFLOW_REVIEW_REASONS[review().reason]}
                        </small>
                      )}
                    </Show>
                    <Show when={workflow.active && draftProblem(workflow, owners)}>
                      {(problem) => (
                        <small class="connection-reason workflow-draft-problem">
                          Draft: {WORKFLOW_DRAFT_PROBLEMS[problem()]}
                        </small>
                      )}
                    </Show>
                  </span>
                  <span
                    class={`connection-state workflow-state-${workflowState(workflow)}`}
                    data-testid={`workflow-state-${workflow.id}`}
                  >
                    {WORKFLOW_STATE_LABELS[workflowState(workflow)]}
                  </span>
                  <span class="routine-row-actions">
                    <button
                      type="button"
                      class="mac-permission-action"
                      aria-label={`Runs of ${workflow.name}`}
                      onClick={() => showRuns(workflow.id)}
                    >
                      Runs
                    </button>
                    <button
                      type="button"
                      class="mac-permission-action"
                      aria-label={`Edit ${workflow.name}`}
                      disabled={busy()}
                      onClick={() => openForm(formFor(workflow))}
                    >
                      Edit
                    </button>
                    <Show when={workflow.active}>
                      <button
                        type="button"
                        class="mac-permission-action"
                        aria-label={`${workflow.paused ? "Resume" : "Pause"} ${workflow.name}`}
                        disabled={busy()}
                        onClick={() =>
                          void act(
                            () => window.openbot.workflows.setPaused(workflow.id, !workflow.paused),
                            "Bastion could not change this workflow.",
                          )
                        }
                      >
                        {workflow.paused ? "Resume" : "Pause"}
                      </button>
                    </Show>
                    <Show when={workflow.active && workflow.draft}>
                      <button
                        type="button"
                        class="mac-permission-action"
                        aria-label={`Discard the draft of ${workflow.name}`}
                        disabled={busy()}
                        onClick={() =>
                          void act(
                            () => window.openbot.workflows.discardDraft(workflow.id),
                            "Bastion could not discard this draft.",
                          )
                        }
                      >
                        Discard draft
                      </button>
                    </Show>
                    <button
                      type="button"
                      class="mac-permission-action"
                      aria-label={`Remove ${workflow.name}`}
                      aria-expanded={confirmingRemove() === workflow.id}
                      disabled={busy()}
                      onClick={() => setConfirmingRemove(workflow.id)}
                    >
                      Remove
                    </button>
                  </span>
                  <Show when={confirmingRemove() === workflow.id}>
                    <fieldset
                      class="routine-delete-confirm"
                      aria-label={`Remove workflow ${workflow.name}?`}
                    >
                      <p>
                        Remove workflow “{workflow.name}”? It stops running. Its routine and its
                        past results stay.
                      </p>
                      <span class="routine-row-actions">
                        <button
                          type="button"
                          class="mac-permission-action"
                          disabled={busy()}
                          onClick={() => setConfirmingRemove(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          class="mac-permission-action routine-delete-action"
                          disabled={busy()}
                          onClick={() => void remove(workflow)}
                        >
                          Remove
                        </button>
                      </span>
                    </fieldset>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
    );
  }

  function editor(current: () => Form) {
    const round = createMemo(() => roundOfForm(current()));
    const definition = createMemo(() => definitionOfForm(current(), round()));
    const blocked = createMemo(() => activationBlock(definition(), owners, Date.now()));
    const plan = createMemo(() =>
      workflowPlanPreview(definition(), {
        routineName: routineName(current().routineIds[0] ?? ""),
        routineNames: current().routineIds.map((routineId) => routineName(routineId)),
        agentName: agentName(current().botId),
        emailAccount: props.emailAccount,
      }),
    );
    const multi = () => current().routineIds.length > 1;
    /** Why a chosen routine cannot be one of several; null when it can or is not chosen. */
    const issueOf = (routineId: string) => {
      const routine = routineId ? routineOf(routineId) : null;
      return routine ? roundSourceIssue(routine, Date.now()) : null;
    };
    const duplicated = (routineId: string, index: number) =>
      Boolean(routineId) && current().routineIds.indexOf(routineId) !== index;
    /** The next round and its warnings, once every routine chosen can wait for the others. */
    const rounds = createMemo(() => {
      const settings = round();
      if (!multi() || !settings?.zone || !settings.deadline) return null;
      const ids = current().routineIds;
      if (ids.some((id) => !id) || new Set(ids).size !== ids.length) return null;
      const sources = roundSources(ids);
      if (!sources) return null;
      try {
        const result = roundPlan(sources, settings, Date.now());
        return {
          ...result,
          preview: result.next
            ? describeNextRound(
                result.next,
                sources.map((source) => source.name),
                settings,
              )
            : null,
        };
      } catch {
        // An unknown zone typed by hand: activationBlock names it.
        return null;
      }
    });
    function setRoutine(index: number, routineId: string): void {
      const routineIds = [...current().routineIds];
      routineIds[index] = routineId;
      update({ routineIds });
    }
    function addRoutine(): void {
      update({ routineIds: [...current().routineIds, ""] });
    }
    function removeRoutine(index: number): void {
      const routineIds = current().routineIds.filter((_, at) => at !== index);
      update({ routineIds: routineIds.length ? routineIds : [""] });
    }
    function setRound(patch: { zone?: string; deadline?: string }): void {
      const settings = round();
      update({
        zone: settings?.zone ?? current().zone,
        deadline: settings?.deadline ?? current().deadline,
        ...patch,
        roundEdited: true,
      });
    }
    const zoneOptions = createMemo(() => [
      ...new Set([
        ...routines().flatMap((routine) => (routine.schedule ? [routine.schedule.zone] : [])),
        ...knownZones(),
      ]),
    ]);
    /** The form matches what already runs: there is nothing to activate. */
    const unchanged = createMemo(() => {
      const active = editing()?.active;
      return Boolean(active && sameDefinition(active, definition()));
    });
    const status = createMemo(() => {
      const workflow = editing();
      if (!workflow?.active) return "Draft: not activated yet. Nothing runs until Activate.";
      return unchanged()
        ? `Version ${workflow.active.number} active.`
        : `Version ${workflow.active.number} active, draft not activated. The active version keeps running until you activate this one.`;
    });
    /**
     * The saved draft names something deleted, and the form has not replaced it yet. With an
     * active version this stops nothing; it only blocks activating the draft.
     */
    const editingDraftProblem = createMemo(() => {
      const workflow = editing();
      if (!workflow?.draft) return null;
      const problem = draftProblem(workflow, owners);
      if (problem === "routine-deleted" && current().routineIds.every(Boolean)) return null;
      if (problem === "agent-deleted" && current().botId) return null;
      return problem;
    });
    return (
      <form
        class="routine-form workflow-form"
        aria-label={current().id ? "Edit workflow" : "New workflow"}
        onSubmit={(event) => {
          event.preventDefault();
          void activate();
        }}
      >
        <p class="connections-note workflow-version" role="status">
          {status()}
        </p>
        <Show when={editing()?.review}>
          {(review) => (
            <p class="connection-reason workflow-review" role="alert">
              Needs review: {WORKFLOW_REVIEW_REASONS[review().reason]}
            </p>
          )}
        </Show>
        <Show when={editingDraftProblem()}>
          {(problem) => (
            <p class="connection-reason workflow-draft-problem" role="alert">
              Draft: {WORKFLOW_DRAFT_PROBLEMS[problem()]}
            </p>
          )}
        </Show>
        <label>
          <span>Name</span>
          <input
            value={current().name}
            maxLength={WORKFLOW_NAME_MAX}
            onInput={(event) => update({ name: event.currentTarget.value })}
          />
        </label>

        <ol class="workflow-blocks">
          <Index each={current().routineIds}>
            {(routineId, index) => (
              <li class="workflow-block" data-testid="workflow-input-block">
                <h2>Use routine result</h2>
                <label>
                  <span>{routineLabel(index)}</span>
                  <select
                    aria-label={routineLabel(index)}
                    ref={(element) => {
                      routineSelects[index] = element;
                    }}
                    value={routineId()}
                    onChange={(event) => setRoutine(index, event.currentTarget.value)}
                  >
                    <option value="" disabled>
                      Choose a routine
                    </option>
                    <For each={routineOptions()}>
                      {(option) => (
                        <option value={option} selected={option === routineId()}>
                          {routineName(option)}
                        </option>
                      )}
                    </For>
                  </select>
                </label>
                <Show when={multi() && issueOf(routineId())}>
                  {(issue) => (
                    <p class="connection-reason workflow-input-issue" role="status">
                      “{routineName(routineId())}” cannot be one of several routines to wait for.{" "}
                      {issue()}
                    </p>
                  )}
                </Show>
                <Show when={multi() && duplicated(routineId(), index)}>
                  <p class="connection-reason workflow-input-issue" role="status">
                    “{routineName(routineId())}” is chosen twice. Each routine can be waited for
                    once.
                  </p>
                </Show>
                <Show when={multi()}>
                  <div class="routine-row-actions">
                    <button
                      type="button"
                      class="mac-permission-action"
                      aria-label={`Remove routine ${index + 1}`}
                      onClick={() => removeRoutine(index)}
                    >
                      Remove
                    </button>
                  </div>
                </Show>
              </li>
            )}
          </Index>
          <li class="workflow-block-add">
            <p class="connections-note">
              <Show
                when={multi()}
                fallback={
                  <>
                    Any run of the routine counts: by hand, on schedule or from its webhook. The
                    workflow only observes the routine and never triggers it.
                  </>
                }
              >
                Only the run scheduled for the round's day counts for each routine. The workflow
                only observes the routines and never triggers them.
              </Show>
            </p>
            <Show when={props.routines !== null && routines().length === 0}>
              <p class="connection-reason">
                There are no routines yet. Create one in Routines first.
              </p>
            </Show>
            <button
              type="button"
              class="mac-permission-action"
              disabled={current().routineIds.length >= WORKFLOW_INPUTS_MAX}
              onClick={addRoutine}
            >
              + Add routine
            </button>
          </li>
          <Show when={multi()}>
            <li class="workflow-block workflow-wait-all" aria-label="Wait for all">
              <h2>Wait for all</h2>
              <p class="connections-note">
                A round gathers the reply each routine gets on the same day, in the reference time
                zone. It opens at the first scheduled time, and the step runs once all replies
                arrived. Past the deadline the round shows as incomplete.
              </p>
              <label>
                <span>Reference time zone</span>
                <input
                  value={round()?.zone ?? ""}
                  list="workflow-zones"
                  onChange={(event) => setRound({ zone: event.currentTarget.value.trim() })}
                />
              </label>
              <datalist id="workflow-zones">
                <For each={zoneOptions()}>{(zone) => <option value={zone} />}</For>
              </datalist>
              <label>
                <span>Deadline</span>
                <input
                  type="time"
                  value={round()?.deadline ?? ""}
                  onChange={(event) => setRound({ deadline: event.currentTarget.value })}
                />
              </label>
              <Show when={rounds()}>
                {(result) => (
                  <>
                    <Show when={result().preview}>
                      {(preview) => (
                        <p class="connections-note workflow-next-round" role="status">
                          {preview()}
                        </p>
                      )}
                    </Show>
                    <For each={result().warnings}>
                      {(warning) => (
                        <p class="connection-reason workflow-warning" role="status">
                          {warning}
                        </p>
                      )}
                    </For>
                  </>
                )}
              </Show>
            </li>
          </Show>
          <li class="workflow-block">
            <h2>Ask the agent</h2>
            <label>
              <span>Agent</span>
              <select
                aria-label="Agent"
                ref={agentSelect}
                value={current().botId}
                onChange={(event) => update({ botId: event.currentTarget.value })}
              >
                <option value="" disabled>
                  Choose an agent
                </option>
                <For each={agentOptions()}>
                  {(botId) => (
                    <option value={botId} selected={botId === current().botId}>
                      {agentName(botId)}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <label>
              <span>Request</span>
              <textarea
                rows={4}
                value={current().request}
                onInput={(event) => update({ request: event.currentTarget.value })}
              />
            </label>
            <p class="connections-note">
              The agent gets this request with the routine's reply, in a session of its own.
            </p>
          </li>
          <li class="workflow-block">
            <h2>Results</h2>
            <p class="connections-note">Each run's result is kept in Results.</p>
            <label class="routine-check">
              <input
                type="checkbox"
                checked={current().emailResult}
                onChange={(event) => update({ emailResult: event.currentTarget.checked })}
              />
              <span>Send the result by email</span>
            </label>
            <Show when={current().emailResult && !props.emailAccount}>
              <p
                class="connection-reason workflow-warning"
                role="status"
                data-testid="workflow-email-warning"
              >
                {WORKFLOW_EMAIL_NOT_CONNECTED}
              </p>
            </Show>
            <Show when={editing()?.active}>
              <p class="connections-note">
                Changing this option takes effect only after you activate again.
              </p>
            </Show>
          </li>
        </ol>

        <section class="workflow-plan" aria-label="Plan preview">
          <h2>What this workflow will do</h2>
          <ol>
            <For each={plan().lines}>{(line) => <li>{line}</li>}</For>
          </ol>
          <For each={plan().warnings}>
            {(warning) => (
              <p class="connection-reason workflow-warning" role="status">
                {warning}
              </p>
            )}
          </For>
          <p class="connections-note">{WORKFLOW_APP_OPEN_NOTICE}</p>
        </section>

        <Show when={blocked()}>
          {(reason) => (
            <p class="connections-note workflow-blocked" role="status">
              To activate: {reason()}
            </p>
          )}
        </Show>

        <div class="initial-setup-actions">
          <button
            type="button"
            class="initial-setup-secondary"
            disabled={busy()}
            onClick={() => openForm(null)}
          >
            Cancel
          </button>
          <button
            type="button"
            class="initial-setup-secondary"
            disabled={busy() || !current().name.trim()}
            onClick={() => void saveDraft()}
          >
            Save draft
          </button>
          <button
            type="submit"
            class="initial-setup-save"
            disabled={busy() || !current().name.trim() || blocked() !== null || unchanged()}
          >
            {busy() ? "Working…" : "Activate"}
          </button>
        </div>
      </form>
    );
  }
}
