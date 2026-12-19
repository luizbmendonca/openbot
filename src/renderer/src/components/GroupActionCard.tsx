import { createSignal, Match, Show, Switch } from "solid-js";
import { GROUP_ACTION_LABELS, type PendingAction } from "../../../shared/groups";

const BODY_PREVIEW = 600;

const STATE_LABELS: Record<PendingAction["state"], string> = {
  proposed: "Waiting for you",
  running: "Running…",
  done: "Done",
  failed: "Not done",
  uncertain: "Uncertain",
  refused: "Refused",
  expired: "Expired",
};

interface GroupActionCardProps {
  action: PendingAction;
  /** Why Confirm can't run now (Gmail not connected…); null when it can. */
  blockedReason: string | null;
  /** The person's decision; the only way an action runs. */
  onDecide: (decision: "confirm" | "refuse") => Promise<void>;
}

/**
 * A voice's proposal in the group's stream: who proposed it, exactly what will happen, and the
 * person's Confirm or Refuse. Nothing happens until the person confirms; an unanswered card
 * expires after 24 hours.
 */
export function GroupActionCard(props: GroupActionCardProps) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const request = () => props.action.request;
  const open = () => props.action.state === "proposed";

  async function decide(decision: "confirm" | "refuse") {
    if (busy()) return;
    setBusy(true);
    setError(null);
    try {
      await props.onDecide(decision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      class="group-action-card"
      classList={{ [`group-action-${props.action.state}`]: true }}
      aria-label={`Proposed action: ${GROUP_ACTION_LABELS[request().kind]}`}
      data-action-id={props.action.id}
      data-action-state={props.action.state}
    >
      <header class="group-action-head">
        <strong>{GROUP_ACTION_LABELS[request().kind]}</strong>
        <span class="group-action-who">Proposed by {props.action.proposedBy}</span>
        <span class="group-action-state">{STATE_LABELS[props.action.state]}</span>
      </header>
      <Switch>
        <Match when={request().kind === "send_email" && request()}>
          {(current) => {
            const email = current() as Extract<PendingAction["request"], { kind: "send_email" }>;
            return (
              <dl class="group-action-facts">
                <dt>To</dt>
                <dd>{email.to.join(", ")}</dd>
                <dt>Subject</dt>
                <dd>{email.subject}</dd>
                <dt>Body</dt>
                <dd class="group-action-body">
                  {email.body.length > BODY_PREVIEW
                    ? `${email.body.slice(0, BODY_PREVIEW)}…`
                    : email.body}
                </dd>
                <dt>From</dt>
                <dd>Your connected Gmail account</dd>
              </dl>
            );
          }}
        </Match>
        <Match when={request().kind === "connection_write" && request()}>
          {(current) => {
            const write = current() as Extract<
              PendingAction["request"],
              { kind: "connection_write" }
            >;
            return (
              <dl class="group-action-facts">
                <dt>Connection</dt>
                <dd>{props.action.target ?? write.connectionId}</dd>
                <dt>Tool</dt>
                <dd>{write.tool}</dd>
                <dt>Arguments</dt>
                <dd>
                  <pre class="group-action-args">{JSON.stringify(write.args, null, 2)}</pre>
                </dd>
              </dl>
            );
          }}
        </Match>
        <Match when={request().kind === "run_workflow" || request().kind === "run_routine"}>
          <dl class="group-action-facts">
            <dt>{request().kind === "run_workflow" ? "Workflow" : "Routine"}</dt>
            <dd>{props.action.target ?? "Unknown"}</dd>
            <Show when={request().kind === "run_workflow"}>
              <dt>How</dt>
              <dd>Runs its routine now; the workflow continues from its reply.</dd>
            </Show>
          </dl>
        </Match>
      </Switch>
      <Show when={props.action.detail}>
        {(detail) => <p class="group-action-detail">{detail()}</p>}
      </Show>
      <Show when={open()}>
        <div class="group-action-buttons">
          <button
            type="button"
            class="group-action-confirm"
            disabled={busy() || props.blockedReason !== null}
            title={props.blockedReason ?? "Do exactly this now"}
            onClick={() => void decide("confirm")}
          >
            Confirm
          </button>
          <button
            type="button"
            class="group-action-refuse"
            disabled={busy()}
            onClick={() => void decide("refuse")}
          >
            Refuse
          </button>
          <span class="group-action-expiry">
            Expires {expiryText(props.action.expiresAt)} if you don't answer; nothing happens.
          </span>
        </div>
        <Show when={props.blockedReason}>
          {(reason) => <p class="group-action-blocked">{reason()}</p>}
        </Show>
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class="group-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}

function expiryText(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "in 24 hours";
  return date.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
}
