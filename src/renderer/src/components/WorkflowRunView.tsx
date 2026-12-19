import { For, type JSX, Show } from "solid-js";
import type { EmailSend } from "../../../shared/email";
import {
  allInputsCompleted,
  canRetryStep,
  canStopStep,
  runState,
  stepQueuePosition,
  WORKFLOW_INPUT_STATE_LABELS,
  WORKFLOW_RUN_STATE_LABELS,
  WORKFLOW_STEP_STATE_LABELS,
  type WorkflowRun,
  type WorkflowRunInput,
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
  /** Opens the routine agent's conversation at the reply of one of this run's inputs. */
  onOpenSourceReply?: (run: WorkflowRun, input: WorkflowRunInput) => void;
  /** Opens a step session beside its agent. */
  onOpenStepSession?: (run: WorkflowRun, sessionId: string) => void;
  onRetryStep: (run: WorkflowRun) => void;
  /**
   * Why this run's step cannot be retried although it failed or was interrupted (its workflow was
   * removed or needs review); null or absent when it can. "Retry step" is then not offered.
   */
  retryBlocked?: string | null;
  /** Stops the step working now: it ends interrupted and can be retried. */
  onStopStep?: (run: WorkflowRun) => void;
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
 * One run of a workflow: a line for each input (a routine's reply) and a line for the step (the
 * agent's session), each with its times, state, reason and who has to act, and what can be opened
 * from it.
 */
export function WorkflowRunView(props: WorkflowRunViewProps) {
  const run = () => props.run;
  const state = () => runState(run(), Boolean(props.retryBlocked));
  const agent = (botId: string) => props.agentName(botId) ?? "Deleted agent";
  const position = () => stepQueuePosition(props.runs, run());
  const stepSession = () => run().step.sessionId;
  /** Why the routine's reply cannot be opened; null when it can. */
  const sourceReplyBlock = (input: WorkflowRunInput) => {
    if (!input.replyMessageId) {
      return input.state === "waiting" || input.state === "expected"
        ? "The routine's agent has not replied yet."
        : "This run has no reply from the routine's agent.";
    }
    if (props.agentName(input.botId) === null) return "The routine's agent was deleted.";
    return null;
  };
  const anyWaiting = () => run().inputs.some((input) => input.state === "waiting");
  const stepNotStarted = () => !allInputsCompleted(run()) && run().step.state === "pending";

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
        <For each={run().inputs}>
          {(input) => (
            <li
              class="workflow-run-line"
              data-testid="workflow-run-input"
              data-routine-id={input.routineId}
              data-state={input.state}
            >
              <div class="workflow-run-line-top">
                <h3>Input · routine “{input.routineName}”</h3>
                <span class={`connection-state workflow-line-state-${input.state}`}>
                  {WORKFLOW_INPUT_STATE_LABELS[input.state]}
                </span>
              </div>
              <dl class="workflow-run-facts">
                <Fact label="Agent">{agent(input.botId)}</Fact>
                <Fact label="Trigger">{input.trigger ?? "—"}</Fact>
                <Fact label="Triggered">{formatRunTime(input.triggeredAt)}</Fact>
                <Fact label="Queued for the agent">{formatRunTime(input.deliveredAt)}</Fact>
                <Fact label="Run opened">{formatRunTime(input.openedAt)}</Fact>
                <Fact label={input.state === "completed" ? "Reply received" : "Ended"}>
                  {formatRunTime(input.endedAt)}
                </Fact>
              </dl>
              <p class="connections-note workflow-run-note">
                When the agent's turn started is not recorded. The last time is when this workflow
                learned how the routine's turn ended.
              </p>
              <Show when={input.reason}>
                {(reason) => (
                  <p class="connection-reason workflow-run-reason" role="status">
                    {reason()}
                  </p>
                )}
              </Show>
              <Show when={input.whoActs}>
                {(who) => (
                  <p class="connections-note workflow-run-who">Who needs to act: {who()}</p>
                )}
              </Show>
              <div class="routine-row-actions">
                <button
                  type="button"
                  class="mac-permission-action"
                  aria-label={
                    run().inputs.length > 1
                      ? `Open the reply of the routine “${input.routineName}”`
                      : undefined
                  }
                  disabled={!props.onOpenSourceReply || sourceReplyBlock(input) !== null}
                  title={sourceReplyBlock(input) ?? undefined}
                  onClick={() => props.onOpenSourceReply?.(run(), input)}
                >
                  Open source reply
                </button>
              </div>
            </li>
          )}
        </For>

        <li class="workflow-run-line" data-testid="workflow-run-step" data-state={run().step.state}>
          <div class="workflow-run-line-top">
            <h3>Step · ask {agent(run().step.botId)}</h3>
            <span class={`connection-state workflow-line-state-${run().step.state}`}>
              {stepNotStarted() && !anyWaiting()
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
                  disabled={!props.onOpenStepSession}
                  title={
                    props.agentName(run().step.botId) === null
                      ? "The step's agent was deleted. The session opens as it was saved."
                      : undefined
                  }
                  onClick={() => props.onOpenStepSession?.(run(), sessionId())}
                >
                  Open step session
                </button>
              )}
            </Show>
            <Show when={canStopStep(run()) && props.onStopStep}>
              <button
                type="button"
                class="mac-permission-action"
                disabled={props.busy}
                title="Ends this step as interrupted: no result and no e-mail. You can retry it afterwards."
                onClick={() => props.onStopStep?.(run())}
              >
                Stop step
              </button>
            </Show>
            <Show when={canRetryStep(run()) && !props.retryBlocked}>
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
          <Show when={canRetryStep(run()) && props.retryBlocked}>
            {(blocked) => (
              <p class="connections-note workflow-run-retry-blocked" role="status">
                {blocked()}
              </p>
            )}
          </Show>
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
                      disabled={!props.onOpenStepSession}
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
