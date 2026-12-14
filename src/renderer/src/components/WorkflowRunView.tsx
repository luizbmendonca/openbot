import { For, type JSX, Show } from "solid-js";
import type { EmailSend } from "../../../shared/email";
import {
  canRetryStep,
  runState,
  stepQueuePosition,
  WORKFLOW_INPUT_STATE_LABELS,
  WORKFLOW_RUN_STATE_LABELS,
  WORKFLOW_STEP_STATE_LABELS,
  type WorkflowRun,
} from "../../../shared/workflows";
import { EmailSendStatus } from "./EmailSendStatus";

export interface WorkflowRunViewProps {
  run: WorkflowRun;
  /** Every run on the board, to place this run's step in its agent's queue. */
  runs: readonly WorkflowRun[];
  /** The agent's name, or null when it was deleted. */
  agentName: (botId: string) => string | null;
  busy?: boolean;
  /** The send of this run's result by e-mail, once it exists. */
  emailSend?: EmailSend | null;
  onBack: () => void;
  /** Opens the routine agent's conversation at the reply this run started from. */
  onOpenSourceReply?: (run: WorkflowRun) => void;
  /** Opens a step session beside its agent. */
  onOpenStepSession?: (run: WorkflowRun, sessionId: string) => void;
  onRetryStep: (run: WorkflowRun) => void;
}

export function formatRunTime(iso: string | undefined): string {
  if (!iso) return "—";
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? "—" : time.toLocaleString();
}

/** "2nd in line", for a queued step. */
export function queueLabel(position: number): string {
  if (position <= 0) return "—";
  if (position === 1) return "Next in line";
  return `${position}${ordinalSuffix(position)} in line`;
}

function ordinalSuffix(value: number): string {
  const tens = value % 100;
  if (tens >= 11 && tens <= 13) return "th";
  return ["th", "st", "nd", "rd"][value % 10] ?? "th";
}

function Fact(props: { label: string; children: JSX.Element }) {
  return (
    <div class="workflow-run-fact">
      <dt>{props.label}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}

/**
 * One run of a workflow: a line for the input (the routine's reply) and a line for the step (the
 * agent's session), each with its times, state, reason and who has to act, and what can be opened
 * from it.
 */
export function WorkflowRunView(props: WorkflowRunViewProps) {
  const run = () => props.run;
  const state = () => runState(run());
  const agent = (botId: string) => props.agentName(botId) ?? "Deleted agent";
  const position = () => stepQueuePosition(props.runs, run());
  const stepSession = () => run().step.sessionId;
  const stepNotStarted = () => run().input.state !== "completed" && run().step.state === "pending";

  return (
    <section
      class="workflow-run"
      aria-label={`Run of ${run().workflowName}`}
      data-run-id={run().id}
    >
      <header class="workflow-run-header">
        <div>
          <h2>{run().workflowName}</h2>
          <small>
            Version {run().version.number} · opened {formatRunTime(run().createdAt)}
          </small>
        </div>
        <span
          class={`connection-state workflow-run-state-${state()}`}
          data-testid="workflow-run-state"
        >
          {WORKFLOW_RUN_STATE_LABELS[state()]}
        </span>
      </header>

      <ol class="workflow-run-lines">
        <li
          class="workflow-run-line"
          data-testid="workflow-run-input"
          data-state={run().input.state}
        >
          <div class="workflow-run-line-top">
            <h3>Input · routine “{run().input.routineName}”</h3>
            <span class={`connection-state workflow-line-state-${run().input.state}`}>
              {WORKFLOW_INPUT_STATE_LABELS[run().input.state]}
            </span>
          </div>
          <dl class="workflow-run-facts">
            <Fact label="Agent">{agent(run().input.botId)}</Fact>
            <Fact label="Trigger">{run().input.trigger}</Fact>
            <Fact label="Started">{formatRunTime(run().input.openedAt)}</Fact>
            <Fact label="Ended">{formatRunTime(run().input.endedAt)}</Fact>
          </dl>
          <Show when={run().input.reason}>
            {(reason) => (
              <p class="connection-reason workflow-run-reason" role="status">
                {reason()}
              </p>
            )}
          </Show>
          <Show when={run().input.whoActs}>
            {(who) => <p class="connections-note workflow-run-who">Who needs to act: {who()}</p>}
          </Show>
          <div class="routine-row-actions">
            <button
              type="button"
              class="mac-permission-action"
              disabled={!props.onOpenSourceReply || props.agentName(run().input.botId) === null}
              title={
                props.agentName(run().input.botId) === null
                  ? "The routine's agent was deleted."
                  : undefined
              }
              onClick={() => props.onOpenSourceReply?.(run())}
            >
              Open source reply
            </button>
          </div>
        </li>

        <li class="workflow-run-line" data-testid="workflow-run-step" data-state={run().step.state}>
          <div class="workflow-run-line-top">
            <h3>Step · ask {agent(run().step.botId)}</h3>
            <span class={`connection-state workflow-line-state-${run().step.state}`}>
              {stepNotStarted() && run().input.state !== "waiting"
                ? "Not started"
                : WORKFLOW_STEP_STATE_LABELS[run().step.state]}
            </span>
          </div>
          <dl class="workflow-run-facts">
            <Fact label="Queued">{formatRunTime(run().step.queuedAt)}</Fact>
            <Fact label="Queue">
              <span data-testid="workflow-run-queue">{queueLabel(position())}</span>
            </Fact>
            <Fact label="Started">{formatRunTime(run().step.startedAt)}</Fact>
            <Fact label="Ended">{formatRunTime(run().step.endedAt)}</Fact>
            <Fact label="Attempt">{run().step.attempt > 0 ? run().step.attempt : "—"}</Fact>
          </dl>
          <Show when={run().step.reason}>
            {(reason) => (
              <p class="connection-reason workflow-run-reason" role="status">
                {reason()}
              </p>
            )}
          </Show>
          <Show when={run().step.whoActs}>
            {(who) => <p class="connections-note workflow-run-who">Who needs to act: {who()}</p>}
          </Show>
          <div class="routine-row-actions">
            <Show when={stepSession()}>
              {(sessionId) => (
                <button
                  type="button"
                  class="mac-permission-action"
                  disabled={!props.onOpenStepSession || props.agentName(run().step.botId) === null}
                  onClick={() => props.onOpenStepSession?.(run(), sessionId())}
                >
                  Open step session
                </button>
              )}
            </Show>
            <Show when={canRetryStep(run())}>
              <button
                type="button"
                class="mac-permission-action"
                disabled={props.busy}
                title="Runs only this step again, with the same routine reply. The routine does not run again."
                onClick={() => props.onRetryStep(run())}
              >
                Retry step
              </button>
            </Show>
          </div>
          <Show when={run().sessions.length > 1}>
            <ul class="workflow-run-attempts" aria-label="Earlier attempts">
              <For each={run().sessions.filter((session) => session.id !== stepSession())}>
                {(session) => (
                  <li>
                    <span>
                      Attempt {session.attempt} · {session.status} ·{" "}
                      {formatRunTime(session.createdAt)}
                    </span>
                    <button
                      type="button"
                      class="mac-permission-action"
                      disabled={!props.onOpenStepSession || props.agentName(session.botId) === null}
                      onClick={() => props.onOpenStepSession?.(run(), session.id)}
                    >
                      Open attempt {session.attempt}
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </li>
      </ol>

      <Show when={run().result}>
        {(result) => (
          <section class="workflow-run-result" aria-label="Result">
            <h3>Result · {formatRunTime(result().at)}</h3>
            <p>{result().text}</p>
            <Show when={run().emailKey}>
              <div class="results-email" data-testid="workflow-run-email">
                <Show
                  when={props.emailSend}
                  fallback={<small class="results-meta">Email: being prepared</small>}
                >
                  {(send) => <EmailSendStatus send={send()} />}
                </Show>
              </div>
            </Show>
          </section>
        )}
      </Show>

      <div class="initial-setup-actions">
        <button type="button" class="initial-setup-secondary" onClick={() => props.onBack()}>
          Back to runs
        </button>
      </div>
    </section>
  );
}
