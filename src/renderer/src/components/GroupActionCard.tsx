import { createSignal, Match, Show, Switch } from "solid-js";
import {
  GROUP_ACTION_KINDS,
  GROUP_ACTION_LABELS,
  type GroupActionKind,
  type GroupActionRequest,
  groupEmailFooter,
  type PendingAction,
} from "../../../shared/groups";

const STATE_LABELS: Record<PendingAction["state"], string> = {
  proposed: "Waiting for you",
  running: "Running…",
  done: "Done",
  failed: "Not done",
  uncertain: "Uncertain",
  refused: "Refused",
  expired: "Expired",
};

const UNKNOWN_ACTION = "Unknown action";
const UNKNOWN_REASON = "This version of Bastion can't show this action, so it can't run it.";

interface GroupActionCardProps {
  action: PendingAction;
  /** The group's title, as the email's signature will name it. */
  groupTitle: string;
  /** Why Confirm can't run now (Gmail not connected…); null when it can. */
  blockedReason: string | null;
  /** The person's decision; the only way an action runs. */
  onDecide: (decision: "confirm" | "refuse") => Promise<void>;
}

type Request<K extends GroupActionKind> = Extract<GroupActionRequest, { kind: K }>;

function isKnownKind(kind: unknown): kind is GroupActionKind {
  return (GROUP_ACTION_KINDS as readonly unknown[]).includes(kind);
}

/** The request when it has the kind and the shape this card can show in full; else null. */
function shown<K extends GroupActionKind>(
  request: GroupActionRequest | null | undefined,
  kind: K,
): Request<K> | null {
  if (!request || request.kind !== kind) return null;
  const value = request as Record<string, unknown>;
  switch (kind) {
    case "send_email":
      return Array.isArray(value.to) &&
        typeof value.subject === "string" &&
        typeof value.body === "string"
        ? (request as Request<K>)
        : null;
    case "connection_write":
      return typeof value.connectionId === "string" && typeof value.tool === "string"
        ? (request as Request<K>)
        : null;
    case "run_workflow":
      return typeof value.workflowId === "string" ? (request as Request<K>) : null;
    case "run_routine":
      return typeof value.routineId === "string" ? (request as Request<K>) : null;
    default:
      return null;
  }
}

/**
 * A voice's proposal in the group's stream: who proposed it, exactly what will happen (the whole
 * email, as sent, or the whole arguments), and the person's Confirm or Refuse. Nothing happens
 * until the person confirms; an unanswered card expires after 24 hours. A card this build can't
 * show in full can be refused, never confirmed.
 */
export function GroupActionCard(props: GroupActionCardProps) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const request = () => props.action.request as GroupActionRequest | null | undefined;
  const kind = () => request()?.kind;
  const label = () => {
    const current = kind();
    return isKnownKind(current) ? GROUP_ACTION_LABELS[current] : UNKNOWN_ACTION;
  };
  const showable = () => {
    const current = kind();
    return isKnownKind(current) && shown(request(), current) !== null;
  };
  const open = () => props.action.state === "proposed";
  const blockedReason = () => (showable() ? props.blockedReason : UNKNOWN_REASON);

  async function decide(decision: "confirm" | "refuse") {
    if (busy()) return;
    if (decision === "confirm" && blockedReason() !== null) return;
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
      aria-label={`Proposed action: ${label()}`}
      data-action-id={props.action.id}
      data-action-state={props.action.state}
    >
      <header class="group-action-head">
        <strong>{label()}</strong>
        <span class="group-action-who">Proposed by {props.action.proposedBy}</span>
        <span class="group-action-state">
          {STATE_LABELS[props.action.state] ?? String(props.action.state)}
        </span>
      </header>
      <Switch
        fallback={
          <p class="group-action-detail" role="note">
            Bastion can't show what this action would do.
          </p>
        }
      >
        <Match when={shown(request(), "send_email")}>
          {(email) => (
            <dl class="group-action-facts">
              <dt>To</dt>
              <dd>{email().to.join(", ")}</dd>
              <dt>Subject</dt>
              <dd>{email().subject}</dd>
              <dt>Body</dt>
              <dd>
                <pre class="group-action-body" title="Email body">
                  {email().body}
                </pre>
                <p class="group-action-footer">
                  Bastion adds this signature at the end:
                  <br />
                  {groupEmailFooter(
                    props.groupTitle,
                    props.action.proposedBy,
                    "date and time of sending",
                  )}
                </p>
              </dd>
              <dt>From</dt>
              <dd>Your connected Gmail account</dd>
            </dl>
          )}
        </Match>
        <Match when={shown(request(), "connection_write")}>
          {(write) => (
            <dl class="group-action-facts">
              <dt>Connection</dt>
              <dd>{props.action.target ?? write().connectionId}</dd>
              <dt>Tool</dt>
              <dd>{write().tool}</dd>
              <dt>Arguments</dt>
              <dd>
                <pre class="group-action-args" title="Arguments">
                  {JSON.stringify(write().args ?? {}, null, 2)}
                </pre>
              </dd>
            </dl>
          )}
        </Match>
        <Match when={shown(request(), "run_workflow") ?? shown(request(), "run_routine")}>
          {(run) => (
            <dl class="group-action-facts">
              <dt>{run().kind === "run_workflow" ? "Workflow" : "Routine"}</dt>
              <dd>{props.action.target ?? "Unknown"}</dd>
              <Show when={run().kind === "run_workflow"}>
                <dt>How</dt>
                <dd>Runs its routine now; the workflow continues from its reply.</dd>
              </Show>
            </dl>
          )}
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
            disabled={busy() || blockedReason() !== null}
            title={blockedReason() ?? "Do exactly this now"}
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
        <Show when={blockedReason()}>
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
