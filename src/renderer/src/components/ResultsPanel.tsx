import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import type { EmailSend } from "../../../shared/email";
import { roundProgressLabel, roundState, roundTitle } from "../../../shared/workflow-rounds";
import {
  isPartialResult,
  retryStepBlock,
  runState,
  runStateLabel,
  type WorkflowBoard,
  type WorkflowRun,
  type WorkflowRunInput,
} from "../../../shared/workflows";
import { errorMessage } from "../errors";
import { EmailSendStatus } from "./EmailSendStatus";
import { formatRunTime } from "./WorkflowRunView";

interface ResultsPanelProps {
  board: WorkflowBoard | null;
  onBoardChange: (board: WorkflowBoard) => void;
  /** Email sends by key, to show each result's send and receipt. */
  emailSends?: Readonly<Record<string, EmailSend>>;
  /** The name of an agent or thread, or null when it was deleted. */
  agentName: (botId: string) => string | null;
  /** Opens the routine agent's conversation at the reply of one of a run's inputs. */
  onOpenSourceReply?: (run: WorkflowRun, input: WorkflowRunInput) => void;
  /** Opens a step session beside its agent. */
  onOpenStepSession?: (run: WorkflowRun, sessionId: string) => void;
  /** Opens the run in Workflows. */
  onOpenRun?: (run: WorkflowRun) => void;
  onClose: () => void;
}

/** True for a round that ended, or is past its deadline, without every reply. */
export function isIncompleteRound(run: WorkflowRun, now: number = Date.now()): boolean {
  const state = roundState(run, now);
  return state === "incomplete" || state === "archived" || state === "closed";
}

/** When a listed run counts: its result, else when its round ended or passed its deadline. */
function listedAt(run: WorkflowRun): string {
  return run.result?.at ?? run.round?.closedAt ?? run.round?.deadlineAt ?? run.createdAt;
}

/**
 * The runs that have a result, and the rounds left incomplete, newest first. An incomplete round
 * never hides the last complete result: both are listed.
 */
export function resultsOf(board: WorkflowBoard | null, now: number = Date.now()): WorkflowRun[] {
  return (board?.runs ?? [])
    .filter((run) => run.result !== null || isIncompleteRound(run, now))
    .sort((left, right) => listedAt(right).localeCompare(listedAt(left)));
}

/**
 * Results: what each workflow run produced, outside the chats. Newest first, with the history of
 * one workflow behind the filter. A result stays here after its workflow is removed.
 */
export function ResultsPanel(props: ResultsPanelProps) {
  const [filter, setFilter] = createSignal("");
  const [error, setError] = createSignal("");

  const results = createMemo(() => resultsOf(props.board));
  /** Every workflow that has a result, by the name it has now, else the name its last run had. */
  const options = createMemo(() => {
    const seen = new Map<string, { id: string; name: string; removed: boolean }>();
    for (const run of results()) {
      if (seen.has(run.workflowId)) continue;
      const current = props.board?.workflows.find((workflow) => workflow.id === run.workflowId);
      seen.set(run.workflowId, {
        id: run.workflowId,
        name: current?.name ?? run.workflowName,
        removed: !current,
      });
    }
    return [...seen.values()];
  });
  // A filter on a workflow that has no result left shows everything again.
  const activeFilter = () => (options().some((option) => option.id === filter()) ? filter() : "");
  const listed = createMemo(() => {
    const id = activeFilter();
    return id ? results().filter((run) => run.workflowId === id) : results();
  });
  const removed = (run: WorkflowRun) =>
    !props.board?.workflows.some((workflow) => workflow.id === run.workflowId);

  /** As in Workflows: "Failed", not "Needs action", when the step can no longer be retried. */
  const stateOf = (run: WorkflowRun) =>
    runState(run, retryStepBlock(run, props.board?.workflows ?? []) !== null);

  onMount(() => {
    window.openbot.workflows
      .board()
      .then(props.onBoardChange)
      .catch((cause) => setError(errorMessage(cause, "Bastion could not load the results.")));
  });

  return (
    <main class="initial-setup-screen">
      <section
        class="initial-setup connections-panel routines-panel workflows-panel results-panel"
        role="dialog"
        aria-labelledby="results-title"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">Bastion</p>
          <h1 id="results-title">Results</h1>
          <p class="initial-setup-intro">
            What each workflow run produced, newest first. Every result links to the routine reply
            it started from and to the session of the agent that wrote it. A round that missed a
            reply is listed as incomplete; the last complete result stays below it.
          </p>
        </header>

        <Show
          when={results().length}
          fallback={
            <p class="connections-empty">
              No results yet. A result appears here when a run of an active workflow completes.
            </p>
          }
        >
          <label class="results-filter">
            <span>Workflow</span>
            <select
              aria-label="Filter by workflow"
              value={activeFilter()}
              onChange={(event) => setFilter(event.currentTarget.value)}
            >
              <option value="">All workflows</option>
              <For each={options()}>
                {(option) => (
                  <option value={option.id} selected={option.id === activeFilter()}>
                    {option.removed ? `${option.name} (removed)` : option.name}
                  </option>
                )}
              </For>
            </select>
          </label>

          <ul class="results-list" aria-label="Results">
            <For each={listed()}>
              {(run) => (
                <li class="workflow-run-result results-item" data-run-id={run.id}>
                  <div class="workflow-run-line-top">
                    <div>
                      <h3>{run.workflowName}</h3>
                      <small class="results-meta">
                        {run.round ? `${roundTitle(run.round)} · ` : ""}
                        {formatRunTime(listedAt(run))} · version {run.version.number} · by{" "}
                        {props.agentName(run.step.botId) ?? "a deleted agent"}
                        {removed(run) ? " · workflow removed" : ""}
                      </small>
                    </div>
                    <Show when={run.result && isPartialResult(run)}>
                      <span
                        class="connection-state workflow-run-state-needs-action"
                        data-testid="result-partial"
                        title="Part of the research this result depends on was still pending."
                      >
                        Partial result
                      </span>
                    </Show>
                    <span class={`connection-state workflow-run-state-${stateOf(run)}`}>
                      {runStateLabel(run, stateOf(run))}
                    </span>
                  </div>
                  <Show
                    when={run.result}
                    fallback={
                      <p class="connection-reason" data-testid="result-incomplete">
                        {roundProgressLabel(run)}. No step ran and no e-mail was sent for this
                        round.
                      </p>
                    }
                  >
                    {(result) => <p>{result().text}</p>}
                  </Show>
                  <Show when={run.result && run.emailKey}>
                    {(key) => (
                      <div class="results-email" data-testid="result-email">
                        <Show
                          when={props.emailSends?.[key()]}
                          fallback={<small class="results-meta">Email: being prepared</small>}
                        >
                          {(send) => <EmailSendStatus send={send()} />}
                        </Show>
                      </div>
                    )}
                  </Show>
                  <div class="routine-row-actions">
                    <For each={run.inputs}>
                      {(input) => (
                        <button
                          type="button"
                          class="mac-permission-action"
                          disabled={
                            !props.onOpenSourceReply ||
                            !input.replyMessageId ||
                            props.agentName(input.botId) === null
                          }
                          title={
                            props.agentName(input.botId) === null
                              ? "The routine's agent or thread was deleted."
                              : !input.replyMessageId
                                ? "This run has no reply from the routine's agent or thread."
                                : undefined
                          }
                          onClick={() => props.onOpenSourceReply?.(run, input)}
                        >
                          {run.inputs.length > 1
                            ? `Open “${input.routineName}” reply`
                            : "Open source reply"}
                        </button>
                      )}
                    </For>
                    <button
                      type="button"
                      class="mac-permission-action"
                      disabled={!props.onOpenStepSession || !run.result}
                      title={
                        props.agentName(run.step.botId) === null
                          ? "The step's agent was deleted. The session opens as it was saved."
                          : undefined
                      }
                      onClick={() =>
                        run.result && props.onOpenStepSession?.(run, run.result.sessionId)
                      }
                    >
                      Open step session
                    </button>
                    <Show when={props.onOpenRun}>
                      {(onOpenRun) => (
                        <button
                          type="button"
                          class="mac-permission-action"
                          onClick={() => onOpenRun()(run)}
                        >
                          Open run
                        </button>
                      )}
                    </Show>
                  </div>
                </li>
              )}
            </For>
          </ul>
        </Show>

        <Show when={error()}>
          <p class="initial-setup-error" role="alert">
            {error()}
          </p>
        </Show>

        <div class="initial-setup-actions">
          <button type="button" class="initial-setup-secondary" onClick={() => props.onClose()}>
            Close
          </button>
        </div>
      </section>
    </main>
  );
}
