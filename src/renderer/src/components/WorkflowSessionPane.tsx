import { createEffect, createSignal, Show } from "solid-js";
import type { AttachmentSummary } from "../../../shared/ipc";
import {
  canStopStep,
  runRoutinesLabel,
  WORKFLOW_SESSION_STATUS_LABELS,
  type WorkflowRun,
  type WorkflowStepSession,
} from "../../../shared/workflows";
import type { BotProfile } from "../data";
import { errorMessage } from "../errors";
import { type AddToGroupRequest, addStepRequest } from "../groups";
import type { WorkflowSessionStore } from "../workflow-sessions";
import { AddToGroupButton } from "./AddToGroupButton";
import { MessageList } from "./MessageList";

/** A step session's state, as its row and its pane show it. */
export function WorkflowSessionStatusChip(props: { status: WorkflowStepSession["status"] }) {
  return (
    <span
      class={`subagent-status subagent-status-${props.status}`}
      data-testid="workflow-session-status"
      data-status={props.status}
    >
      <Show when={props.status === "running"}>
        <span class="subagent-status-dot" aria-hidden="true" />
      </Show>
      {WORKFLOW_SESSION_STATUS_LABELS[props.status]}
    </span>
  );
}

export interface WorkflowSessionPaneProps {
  session: WorkflowStepSession;
  /** The run the session belongs to; undefined once the run left the history. */
  run: WorkflowRun | undefined;
  bots: BotProfile[];
  sessions: WorkflowSessionStore;
  onBack: () => void;
  /** What the back button is called; "Back to subagents" beside an agent. */
  backLabel?: string;
  onSelectAgent: (botId: string) => void;
  onOpenLink: (url: string) => void;
  onPreview: (attachment: AttachmentSummary) => void;
  onAttachmentAction: (attachment: AttachmentSummary, action: "open" | "reveal") => void;
  onAddToGroup?: (request: AddToGroupRequest) => void;
}

/**
 * The chat of one workflow step, opened beside the agent's conversation: what the step was sent
 * and what the agent did and answered, live while it works. Read-only: nobody writes to a step.
 */
export function WorkflowSessionPane(props: WorkflowSessionPaneProps) {
  const messages = () => props.sessions.messages(props.session.id);
  const running = () => props.session.status === "running";

  const [stopping, setStopping] = createSignal(false);
  const [stopError, setStopError] = createSignal("");
  /** This session is the attempt its run's step is working on now. */
  const stoppable = () =>
    Boolean(props.run && props.run.step.sessionId === props.session.id && canStopStep(props.run));

  createEffect(() => {
    void props.sessions.load(props.session.id);
  });

  /** Ends the step as interrupted (retryable from its run); the run itself is not cancelled. */
  async function stopStep(): Promise<void> {
    const run = props.run;
    if (!run || stopping()) return;
    setStopping(true);
    setStopError("");
    try {
      await window.openbot.workflows.stopStep(run.id);
    } catch (cause) {
      setStopError(errorMessage(cause, "Bastion could not stop this step."));
    } finally {
      setStopping(false);
    }
  }

  return (
    <section
      class="child-session-pane"
      aria-label={`Workflow step: ${props.session.title}`}
      data-testid="workflow-session-pane"
      data-session-id={props.session.id}
    >
      <header class="subagents-header child-session-header">
        <button
          type="button"
          class="agent-settings-nav-button"
          aria-label={props.backLabel ?? "Back to subagents"}
          onClick={() => props.onBack()}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            class="settings-back-icon fill-none stroke-current"
          >
            <path
              d="m12.5 4-6 6 6 6"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
        <h2 title={props.session.title}>{props.session.title}</h2>
        <WorkflowSessionStatusChip status={props.session.status} />
        <Show when={props.onAddToGroup}>
          <AddToGroupButton
            class="agent-settings-nav-button"
            onClick={() => props.onAddToGroup?.(addStepRequest(props.session))}
          />
        </Show>
        <Show when={stoppable()}>
          <button
            type="button"
            class="mac-permission-action"
            disabled={stopping()}
            title="Ends this step as interrupted: no result and no e-mail. You can retry it from its run."
            onClick={() => void stopStep()}
          >
            Stop step
          </button>
        </Show>
      </header>

      <div class="child-session-scroll">
        <section class="child-session-summary" aria-label="Step details">
          <span>
            Workflow step · attempt {props.session.attempt}
            {props.session.kind === "answer" ? ", answer with the research" : ""}
            <Show when={props.run}>{(run) => <> · {runRoutinesLabel(run())}</>}</Show>
          </span>
          <small class="child-session-model">
            A session of its own: this agent's main conversation receives nothing from it.
          </small>
          <Show when={props.run?.step.sessionId === props.session.id && props.run?.step.reason}>
            {(reason) => <small class="connection-reason">{reason()}</small>}
          </Show>
          <Show when={stopError()}>
            <small class="connection-reason" role="alert">
              {stopError()}
            </small>
          </Show>
        </section>

        <div class="child-session-messages" aria-label="Step session" role="log">
          <Show when={props.sessions.error(props.session.id)}>
            {(message) => (
              <p class="agent-settings-save-error" role="alert">
                {message()}
              </p>
            )}
          </Show>
          <Show
            when={props.sessions.loaded(props.session.id) || messages().length}
            fallback={
              <Show when={!props.sessions.error(props.session.id)}>
                <p class="research-none">Loading the step session…</p>
              </Show>
            }
          >
            <MessageList
              messages={messages()}
              bots={props.bots}
              onSelectAgent={props.onSelectAgent}
              onOpenLink={props.onOpenLink}
              onPreview={props.onPreview}
              onAttachmentAction={props.onAttachmentAction}
            />
            <Show when={running()}>
              <div class="child-session-working" role="status" aria-label="Step is working">
                <span class="thinking-live-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span>Working</span>
              </div>
            </Show>
          </Show>
        </div>
      </div>
    </section>
  );
}
