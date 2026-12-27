import { For, type JSX, Show } from "solid-js";
import type { EmailSend } from "../../../shared/email";
import { RESEARCH_STATUS_LABELS } from "../../../shared/research";
import type { RoutineBoard } from "../../../shared/routines";
import {
  canCloseRound,
  canRerunSource,
  gapNote,
  incompleteRoundNote,
  roundProgressLabel,
  roundSourceView,
  roundState,
  roundTitle,
  timeIn,
} from "../../../shared/workflow-rounds";
import {
  canRetryStep,
  canStopStep,
  inputStateLabel,
  isPartialResult,
  partialOffered,
  runState,
  runStateLabel,
  stepQueuePosition,
  stepResearch,
  stepStateLabel,
  WORKFLOW_INPUT_STATE_LABELS,
  type WorkflowResearchLink,
  type WorkflowRound,
  type WorkflowRun,
  type WorkflowRunInput,
  type WorkflowStepSession,
} from "../../../shared/workflows";
import { EmailSendStatus } from "./EmailSendStatus";

export interface WorkflowRunViewProps {
  run: WorkflowRun;
  /** Every run on the board, to place this run's step in its agent's queue. */
  runs: readonly WorkflowRun[];
  /** The name of an agent or thread, or null when it was deleted. */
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
  /** The routines and their occurrences: what a round shows of a source not arrived yet. */
  routineBoard?: RoutineBoard | null;
  /** Closes an incomplete round without its step. */
  onCloseRound?: (run: WorkflowRun) => void;
  /** "Run again" for one source of an open round: triggers that routine once, by hand. */
  onRerunSource?: (run: WorkflowRun, input: WorkflowRunInput) => void;
  /** Opens a delegated research beside the agent that asked for it. */
  onOpenResearch?: (botId: string, runId: string) => void;
  /** Goes on with a partial research, for one input or (without it) for the step. */
  onContinuePartial?: (run: WorkflowRun, routineId?: string) => void;
  /** Why a partial result can no longer be continued with; null when it can. */
  continueBlocked?: (routineId?: string) => string | null;
  /** The clock, for the deadline (tests). */
  now?: () => number;
}

const ARRIVAL_WHY: Record<WorkflowRound["extra"][number]["why"], string> = {
  "source-filled": "not used: this source already had its occurrence",
  ready: "not used: the round already had every reply",
  closed: "only recorded: the round was closed",
  archived: "only recorded: the round was archived",
  "other-slot": "not used: not the run this round expects of the routine",
};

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
  const now = () => props.now?.() ?? Date.now();
  const state = () => runState(run(), Boolean(props.retryBlocked), now());
  const round = () => run().round ?? null;
  const zone = () => round()?.zone ?? "UTC";
  const view = (input: WorkflowRunInput) =>
    roundSourceView(input, props.routineBoard ?? null, round(), now());
  const routineName = (routineId: string) =>
    run().inputs.find((input) => input.routineId === routineId)?.routineName ?? "a routine";
  const agent = (botId: string) => props.agentName(botId) ?? "Deleted agent";
  const position = () => stepQueuePosition(props.runs, run());
  const stepSession = () => run().step.sessionId;
  /** The current attempt's session that delegated: not an earlier attempt, but its first half. */
  const askedForResearch = (session: WorkflowStepSession) =>
    session.attempt === run().step.attempt &&
    session.kind !== "answer" &&
    Boolean(session.research?.length);
  /** Why the routine's reply cannot be opened; null when it can. */
  const sourceReplyBlock = (input: WorkflowRunInput) => {
    if (!input.replyMessageId) {
      return input.state === "waiting" || input.state === "expected"
        ? "The routine's agent or thread has not replied yet."
        : "This run has no reply from the routine's agent or thread.";
    }
    if (props.agentName(input.botId) === null) return "The routine's agent or thread was deleted.";
    return null;
  };

  /** The delegated researches of an input or of the step, each with a way to open it. */
  const researchList = (
    links: () => readonly WorkflowResearchLink[],
    botId: () => string,
    waiting: () => boolean,
  ) => (
    <Show when={links().length}>
      <ul class="workflow-run-attempts" aria-label="Delegated research">
        <For each={links()}>
          {(link) => (
            <li data-testid="workflow-run-research" data-research-id={link.runId}>
              <span>
                Research: {link.question}
                {/* Once settled the run no longer follows a research left running. */}
                {link.status !== "running" || waiting()
                  ? ` · ${RESEARCH_STATUS_LABELS[link.status]}`
                  : ""}
              </span>
              <button
                type="button"
                class="mac-permission-action"
                aria-label={`Open research: ${link.question}`}
                disabled={!props.onOpenResearch || props.agentName(botId()) === null}
                title={
                  props.agentName(botId()) === null ? "The agent or thread was deleted." : undefined
                }
                onClick={() => props.onOpenResearch?.(botId(), link.runId)}
              >
                Open research
              </button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
  /** Why a partial result still offered cannot be continued with; null when it can, or is not. */
  const partialBlocked = (routineId?: string) =>
    partialOffered(run(), routineId) ? (props.continueBlocked?.(routineId) ?? null) : null;
  /** Who has to act; when continuing is no longer possible, why. */
  const whoActs = (who: string | undefined, routineId?: string) => {
    const blocked = partialBlocked(routineId);
    if (blocked) return <p class="connections-note workflow-run-who">{blocked}</p>;
    return (
      <Show when={who}>
        <p class="connections-note workflow-run-who">Who needs to act: {who}</p>
      </Show>
    );
  };
  const continueButton = (routineId?: string, name?: string) => (
    <Show
      when={
        props.onContinuePartial && partialOffered(run(), routineId) && !partialBlocked(routineId)
      }
    >
      <button
        type="button"
        class="mac-permission-action"
        aria-label={name ? `Continue with partial result of “${name}”` : undefined}
        disabled={props.busy}
        title="Goes on with what the research found. The result and its e-mail are marked as partial."
        onClick={() => props.onContinuePartial?.(run(), routineId)}
      >
        Continue with partial result
      </button>
    </Show>
  );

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
            <Show when={round()}>{(current) => `${roundTitle(current())} · `}</Show>
            Version {run().version.number} · opened {formatRunTime(run().createdAt)}
          </small>
        </div>
        <span
          class={`connection-state workflow-run-state-${state()}`}
          data-testid="workflow-run-state"
        >
          {runStateLabel(run(), state())}
        </span>
      </header>

      <Show when={round()}>
        {(current) => (
          <section class="workflow-round" aria-label="Round" data-testid="workflow-round">
            <p class="workflow-round-progress" data-testid="workflow-round-progress">
              {roundProgressLabel(run())}
            </p>
            <Show when={roundState(run(), now()) === "waiting"}>
              <p class="connections-note">
                Waiting for every reply until the deadline,{" "}
                {timeIn(current().deadlineAt, current().zone)} ({current().zone}). The step starts
                as soon as the last one arrives.
              </p>
            </Show>
            <Show when={canCloseRound(run(), now())}>
              <p class="connections-note" role="status" data-testid="workflow-round-incomplete">
                {incompleteRoundNote(run())}
              </p>
              <div class="routine-row-actions">
                <button
                  type="button"
                  class="mac-permission-action"
                  disabled={props.busy || !props.onCloseRound}
                  title="Ends this round without the step: no step runs and no e-mail is sent. A reply that arrives later is only recorded."
                  onClick={() => props.onCloseRound?.(run())}
                >
                  Close without step
                </button>
              </div>
            </Show>
            <Show when={current().status === "archived"}>
              <p class="connections-note" role="status">
                Archived as incomplete at {formatRunTime(current().closedAt)}, when the next round
                opened. No step ran and no e-mail was sent.
              </p>
            </Show>
            <Show when={current().status === "closed"}>
              <p class="connections-note" role="status">
                Closed without step at {formatRunTime(current().closedAt)}. {current().reason ?? ""}
              </p>
            </Show>
            <Show when={gapNote(current())}>
              {(note) => (
                <p class="connections-note" data-testid="workflow-round-gap">
                  {note()}
                </p>
              )}
            </Show>
            <Show when={current().extra.length}>
              <ul class="workflow-run-attempts" aria-label="Other arrivals">
                <For each={current().extra}>
                  {(arrival) => (
                    <li>
                      <span>
                        “{routineName(arrival.routineId)}” also arrived ({arrival.trigger},{" "}
                        {formatRunTime(arrival.at)}) — {ARRIVAL_WHY[arrival.why]}.
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </section>
        )}
      </Show>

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
                <span
                  class={`connection-state workflow-line-state-${input.state}`}
                  data-testid="workflow-run-input-state"
                >
                  {view(input)?.label ?? inputStateLabel(input)}
                </span>
              </div>
              <Show when={view(input)?.detail}>
                {(detail) => (
                  <p class="connections-note workflow-round-source" role="status">
                    {detail()}
                  </p>
                )}
              </Show>
              <dl class="workflow-run-facts">
                <Show when={input.slot}>
                  {(slot) => (
                    <Fact label="Scheduled">
                      {timeIn(slot().at, zone())} ({zone()})
                    </Fact>
                  )}
                </Show>
                <Fact label="Agent or thread">
                  {input.botId ? (props.agentName(input.botId) ?? "Deleted agent or thread") : "—"}
                </Fact>
                <Fact label="Trigger">{input.trigger ?? "—"}</Fact>
                <Fact label="Triggered">{formatRunTime(input.triggeredAt)}</Fact>
                <Fact label="Queued">{formatRunTime(input.deliveredAt)}</Fact>
                <Fact label="Run opened">{formatRunTime(input.openedAt)}</Fact>
                <Fact label={input.state === "completed" ? "Reply received" : "Ended"}>
                  {formatRunTime(input.endedAt)}
                </Fact>
              </dl>
              <p class="connections-note workflow-run-note">
                When the agent's turn started is not recorded. The last time is when this workflow
                learned how the routine's turn ended.
              </p>
              <Show
                when={
                  input.afterDeadline &&
                  !input.afterRound &&
                  input.state === "waiting" &&
                  round()?.status === "open"
                }
              >
                <p class="connections-note" data-testid="workflow-run-after-deadline-waiting">
                  {input.rerun && !input.rerun.error
                    ? "Run again after the deadline. The round is still waiting, so this reply will count, once."
                    : "This run started after the deadline. The round is still waiting, so its reply will count, once."}
                </p>
              </Show>
              <Show when={input.afterDeadline && !input.afterRound && input.state === "completed"}>
                <p class="connections-note" data-testid="workflow-run-after-deadline">
                  This reply came after the deadline. The round was still waiting, so it counted,
                  once.
                </p>
              </Show>
              <Show when={input.afterRound}>
                {(over) => (
                  <p class="connections-note" data-testid="workflow-run-after-round">
                    This reply came after the round was {over()}. It is only recorded: it did not
                    count for this round.
                  </p>
                )}
              </Show>
              {researchList(
                () => input.research ?? [],
                () => input.botId,
                () => input.state === "waiting",
              )}
              <Show when={input.partial === "accepted"}>
                <p class="connections-note" data-testid="workflow-run-partial">
                  You chose to continue with this partial result.
                </p>
              </Show>
              <Show when={input.previous?.length}>
                <ul class="workflow-run-attempts" aria-label="Earlier attempts of this routine">
                  <For each={input.previous}>
                    {(attempt) => (
                      <li>
                        <span>
                          Earlier attempt ({attempt.trigger ?? "—"}) ·{" "}
                          {WORKFLOW_INPUT_STATE_LABELS[attempt.state]}
                          {attempt.reason ? ` · ${attempt.reason}` : ""} ·{" "}
                          {formatRunTime(attempt.endedAt)}
                        </span>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <Show when={input.reason}>
                {(reason) => (
                  <p class="connection-reason workflow-run-reason" role="status">
                    {reason()}
                  </p>
                )}
              </Show>
              {whoActs(input.whoActs, input.routineId)}
              <div class="routine-row-actions">
                {continueButton(
                  input.routineId,
                  run().inputs.length > 1 ? input.routineName : undefined,
                )}
                <button
                  type="button"
                  class="mac-permission-action"
                  disabled={!props.onOpenSourceReply || sourceReplyBlock(input) !== null}
                  title={sourceReplyBlock(input) ?? undefined}
                  onClick={() => props.onOpenSourceReply?.(run(), input)}
                >
                  {run().inputs.length > 1
                    ? `Open “${input.routineName}” reply`
                    : "Open source reply"}
                </button>
                <Show
                  when={
                    round() &&
                    props.onRerunSource &&
                    canRerunSource(run(), input.routineId, props.routineBoard ?? null, now())
                  }
                >
                  <button
                    type="button"
                    class="mac-permission-action"
                    aria-label={`Run “${input.routineName}” again for this round`}
                    disabled={props.busy}
                    title="Triggers this routine once now, as Run now does in Routines; its reply counts for this round. Its approval, conversation and e-mail apply as usual."
                    onClick={() => props.onRerunSource?.(run(), input)}
                  >
                    Run again
                  </button>
                </Show>
              </div>
            </li>
          )}
        </For>

        <li class="workflow-run-line" data-testid="workflow-run-step" data-state={run().step.state}>
          <div class="workflow-run-line-top">
            <h3>Step · ask {agent(run().step.botId)}</h3>
            <span class={`connection-state workflow-line-state-${run().step.state}`}>
              {stepStateLabel(run())}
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
          {researchList(
            () => stepResearch(run()),
            () => run().step.botId,
            () => run().step.state === "waiting-research",
          )}
          <Show when={run().step.partial === "accepted"}>
            <p class="connections-note" data-testid="workflow-run-partial">
              You chose to continue with this partial result.
            </p>
          </Show>
          {whoActs(run().step.whoActs)}
          <div class="routine-row-actions">
            {continueButton()}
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
                title={
                  run().step.state === "waiting-research"
                    ? "Cancels the research and ends this step as interrupted: no result and no e-mail. You can retry it afterwards."
                    : "Ends this step as interrupted: no result and no e-mail. You can retry it afterwards."
                }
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
                      {askedForResearch(session)
                        ? "Asked for the research"
                        : `Attempt ${session.attempt}${session.kind === "answer" ? ", answer with the research" : ""} · ${session.status}`}{" "}
                      · {formatRunTime(session.createdAt)}
                    </span>
                    <button
                      type="button"
                      class="mac-permission-action"
                      disabled={!props.onOpenStepSession}
                      onClick={() => props.onOpenStepSession?.(run(), session.id)}
                    >
                      {askedForResearch(session)
                        ? "Open first session"
                        : `Open attempt ${session.attempt}${session.kind === "answer" ? " answer" : ""}`}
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
            <Show when={isPartialResult(run())}>
              <span class="connection-state workflow-run-state-needs-action">Partial result</span>
            </Show>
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
