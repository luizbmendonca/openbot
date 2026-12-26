import { createSignal, Show } from "solid-js";
import { EMAIL_STATE_LABELS, type EmailSend } from "../../../shared/email";

interface EmailSendStatusProps {
  send: EmailSend;
  /** A one-line chip with the details folded away, for the conversation. */
  compact?: boolean;
}

const WAITING_LABELS = {
  reply: "Waiting for the reply",
  connector: "Waiting for Gmail",
  confirmation: "Needs your confirmation",
} as const;

export function emailStateLabel(send: EmailSend): string {
  if (send.state === "waiting" && send.waitingFor) return WAITING_LABELS[send.waitingFor];
  return EMAIL_STATE_LABELS[send.state];
}

/** The state chip of one email send, its receipt, and what the person can do next. */
export function EmailSendStatus(props: EmailSendStatusProps) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [open, setOpen] = createSignal(false);

  async function act(action: () => Promise<unknown>, fallback: string): Promise<void> {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  const details = () => !props.compact || open();
  const canCheck = () =>
    props.send.state === "uncertain" ||
    (props.send.state === "sent" && props.send.receipt?.gmailId === null);

  return (
    <div class="email-send-status" classList={{ "email-send-status-compact": props.compact }}>
      <Show
        when={props.compact}
        fallback={
          <span class={`connection-state email-state-${props.send.state}`}>
            {emailStateLabel(props.send)}
          </span>
        }
      >
        <button
          type="button"
          class={`connection-state email-chip email-state-${props.send.state}`}
          aria-expanded={open()}
          aria-label={`Email: ${emailStateLabel(props.send)}`}
          onClick={() => setOpen((current) => !current)}
        >
          Email: {emailStateLabel(props.send)}
        </button>
      </Show>
      <Show when={details()}>
        <div class="email-send-details">
          <Show when={props.send.detail}>
            {(detail) => <small class="connection-reason">{detail()}</small>}
          </Show>
          <Show when={props.send.receipt}>
            {(receipt) => (
              <small class="email-receipt">
                Sent from {receipt().account} to {receipt().to} at{" "}
                {new Date(receipt().acceptedAt).toLocaleString()}
                {receipt().gmailId ? ` · Gmail id ${receipt().gmailId}` : " · Gmail id pending"}
              </small>
            )}
          </Show>
          <Show
            when={
              props.send.state === "waiting" && props.send.waitingFor === "confirmation"
                ? null
                : !props.send.receipt && props.send.to
            }
          >
            <small>To: {props.send.to}</small>
          </Show>
          <Show when={props.send.state === "waiting" && props.send.waitingFor === "confirmation"}>
            <Show when={props.send.proposedTo}>
              {(proposedTo) => (
                <small class="email-proposed-to">
                  To: {proposedTo()}
                  {props.send.to && props.send.to !== proposedTo() ? ` (was ${props.send.to})` : ""}
                </small>
              )}
            </Show>
            <Show when={props.send.proposedFrom}>
              {(proposedFrom) => (
                <small class="email-proposed-from">
                  From: {proposedFrom()}
                  {props.send.account && props.send.account !== proposedFrom()
                    ? ` (was ${props.send.account})`
                    : ""}
                </small>
              )}
            </Show>
            <pre class="email-preview-text">{props.send.text}</pre>
          </Show>
          <span class="routine-row-actions">
            <Show when={props.send.state === "failed"}>
              <button
                type="button"
                class="mac-permission-action"
                disabled={busy()}
                onClick={() =>
                  void act(
                    () => window.openbot.email.retry(props.send.id),
                    "Bastion could not send this again.",
                  )
                }
              >
                Try again
              </button>
            </Show>
            <Show when={canCheck()}>
              <button
                type="button"
                class="mac-permission-action"
                disabled={busy()}
                onClick={() =>
                  void act(
                    () => window.openbot.email.reconcile(props.send.id),
                    "Bastion could not check Gmail.",
                  )
                }
              >
                Check in Gmail
              </button>
            </Show>
            <Show when={props.send.state === "uncertain" && props.send.notFoundAt}>
              <button
                type="button"
                class="mac-permission-action"
                disabled={busy()}
                onClick={() =>
                  void act(
                    () => window.openbot.email.declareNotSent(props.send.id),
                    "Bastion could not send this again.",
                  )
                }
              >
                It didn't arrive, send again
              </button>
            </Show>
            <Show
              when={
                props.send.state === "waiting" &&
                props.send.waitingFor === "confirmation" &&
                props.send.textSha256 &&
                props.send.proposedTo
                  ? { sha256: props.send.textSha256, to: props.send.proposedTo }
                  : null
              }
            >
              {(review) => (
                <button
                  type="button"
                  class="mac-permission-action"
                  disabled={busy()}
                  onClick={() =>
                    void act(
                      () =>
                        window.openbot.email.confirm(props.send.id, review().sha256, review().to),
                      "Bastion could not send this email.",
                    )
                  }
                >
                  Send from the connected account
                </button>
              )}
            </Show>
          </span>
          <Show when={error()}>
            <small class="connection-reason" role="alert">
              {error()}
            </small>
          </Show>
        </div>
      </Show>
    </div>
  );
}
