import { createSignal, onMount, Show } from "solid-js";
import type { ConversationSendPreview, EmailBoard, EmailSend } from "../../../shared/email";
import { EmailSendStatus } from "./EmailSendStatus";

interface EmailSendDialogProps {
  botId: string;
  messageId: string;
  board: EmailBoard | null;
  onOpenConnector: () => void;
  onClose: () => void;
}

/**
 * Shows exactly what will be sent (destination, subject, text) before the person confirms. The
 * confirmation is the approval of that one send.
 */
export function EmailSendDialog(props: EmailSendDialogProps) {
  const [preview, setPreview] = createSignal<ConversationSendPreview | null>(null);
  const [result, setResult] = createSignal<EmailSend | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");

  // The live record, updated by email-changed events.
  const send = (): EmailSend | null => {
    const known = result() ?? preview()?.existing ?? null;
    if (!known) return null;
    return props.board?.sends.find((item) => item.id === known.id) ?? known;
  };

  async function load(): Promise<void> {
    setError("");
    try {
      setPreview(await window.openbot.email.previewConversationSend(props.botId, props.messageId));
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not prepare this email."));
    }
  }

  onMount(() => void load());

  async function confirm(): Promise<void> {
    const current = preview();
    if (!current?.to || busy()) return;
    setBusy(true);
    setError("");
    try {
      const sent = await window.openbot.email.sendConversation({
        botId: props.botId,
        messageId: props.messageId,
        sha256: current.sha256,
        to: current.to,
      });
      setResult(sent);
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not send this email."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main class="initial-setup-screen email-send-screen">
      <section
        class="initial-setup connections-panel routines-panel email-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="email-send-title"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">Bastion</p>
          <h1 id="email-send-title">Send by email</h1>
          <p class="initial-setup-intro">
            Bastion sends this reply as it is, once, to your own Gmail address.
          </p>
        </header>

        <Show when={preview()} fallback={<p class="connections-note">Preparing…</p>}>
          {(current) => (
            <div class="email-preview">
              <Show
                when={current().to}
                fallback={
                  <p class="connections-note">
                    No Gmail account is connected.{" "}
                    <button
                      type="button"
                      class="email-link"
                      onClick={() => props.onOpenConnector()}
                    >
                      Connect Gmail
                    </button>{" "}
                    and come back to this reply.
                  </p>
                }
              >
                {(to) => (
                  <p class="connections-note">
                    <strong>To:</strong> {to()}
                  </p>
                )}
              </Show>
              <p class="connections-note">
                <strong>Subject:</strong> {current().subject}
              </p>
              <pre class="email-preview-text">{current().text}</pre>
              <p class="connections-note">
                A signature after the text says it came from this conversation.
              </p>
            </div>
          )}
        </Show>

        <Show when={preview()?.existing?.kind === "routine"}>
          <p class="connections-note">
            A routine already emails this reply; it is not sent again by hand.
          </p>
        </Show>

        <Show when={send()}>{(current) => <EmailSendStatus send={current()} />}</Show>

        <Show when={error()}>
          <p class="initial-setup-error" role="alert">
            {error()}
          </p>
        </Show>

        <div class="initial-setup-actions">
          <button type="button" class="initial-setup-secondary" onClick={() => props.onClose()}>
            {send() ? "Close" : "Cancel"}
          </button>
          <Show when={!send()}>
            <button
              type="button"
              class="initial-setup-save"
              disabled={busy() || !preview()?.to}
              onClick={() => void confirm()}
            >
              {busy() ? "Sending…" : "Send email"}
            </button>
          </Show>
        </div>
      </section>
    </main>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
