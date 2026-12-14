import { createSignal, For, onMount, Show } from "solid-js";
import type { EmailBoard, EmailSend } from "../../../shared/email";
import { EmailSendStatus } from "./EmailSendStatus";

interface EmailConnectorPanelProps {
  board: EmailBoard | null;
  onBoardChange: (board: EmailBoard) => void;
  onClose: () => void;
}

const APP_PASSWORDS_URL = "https://myaccount.google.com/apppasswords";

export function sendSourceLabel(send: EmailSend): string {
  return send.source.kind === "routine"
    ? `Routine ${send.source.routineName}`
    : `Conversation with ${send.source.botName}`;
}

/** Connects the person's own Gmail account, once, and lists what was sent through it. */
export function EmailConnectorPanel(props: EmailConnectorPanelProps) {
  const [account, setAccount] = createSignal("");
  const [appPassword, setAppPassword] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");

  const connector = () => props.board?.connector ?? null;
  // The newest sends; the full history stays in publication.json.
  const sends = () => (props.board?.sends ?? []).slice(0, 50);

  onMount(() => {
    window.openbot.email
      .board()
      .then(props.onBoardChange)
      .catch((cause) =>
        setError(errorMessage(cause, "Bastion could not load the Gmail connector.")),
      );
  });

  async function run(action: () => Promise<EmailBoard>, fallback: string): Promise<boolean> {
    if (busy()) return false;
    setBusy(true);
    setError("");
    try {
      props.onBoardChange(await action());
      return true;
    } catch (cause) {
      setError(errorMessage(cause, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function connect(): Promise<void> {
    const connected = await run(
      () => window.openbot.email.connect({ account: account(), appPassword: appPassword() }),
      "Bastion could not connect this Gmail account.",
    );
    // The password is not kept in the renderer either way.
    setAppPassword("");
    if (connected) setAccount("");
  }

  return (
    <main class="initial-setup-screen">
      <section
        class="initial-setup connections-panel routines-panel email-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="email-title"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">Bastion</p>
          <h1 id="email-title">Email</h1>
          <p class="initial-setup-intro">
            Results go to your own Gmail address, once each. Bastion keeps the credential and sends
            the email itself; agents can't use it.
          </p>
        </header>

        <Show
          when={connector()}
          fallback={
            <form
              class="routine-form"
              aria-label="Connect Gmail"
              onSubmit={(event) => {
                event.preventDefault();
                void connect();
              }}
            >
              <label>
                <span>Gmail address</span>
                <input
                  type="email"
                  autocomplete="email"
                  value={account()}
                  onInput={(event) => setAccount(event.currentTarget.value)}
                />
              </label>
              <label>
                <span>App password</span>
                <input
                  type="password"
                  autocomplete="off"
                  value={appPassword()}
                  onInput={(event) => setAppPassword(event.currentTarget.value)}
                />
              </label>
              <p class="connections-note">
                An app password needs 2-Step Verification on the Google account. Create one named
                “Bastion” in{" "}
                <button
                  type="button"
                  class="email-link"
                  onClick={() => void window.openbot.openUrl(APP_PASSWORDS_URL)}
                >
                  Google Account › App passwords
                </button>{" "}
                and paste it here. Bastion checks it with Gmail before saving it in the system
                keychain.
              </p>
              <div class="initial-setup-actions">
                <button
                  type="submit"
                  class="initial-setup-save"
                  disabled={busy() || !account().trim() || !appPassword().trim()}
                >
                  {busy() ? "Connecting…" : "Connect Gmail"}
                </button>
              </div>
            </form>
          }
        >
          {(current) => (
            <section class="connections-list" aria-label="Connected account">
              <ul>
                <li class="connection-row">
                  <span class="connection-copy">
                    <strong>{current().account}</strong>
                    <small>
                      Connected {new Date(current().verifiedAt).toLocaleString()} · emails go only
                      to this address.
                    </small>
                    <small>
                      Disconnecting deletes the saved app password. Pending sends stop, and nothing
                      is sent until you connect again.
                    </small>
                  </span>
                  <span class="connection-state connection-state-available">Connected</span>
                  <button
                    type="button"
                    class="mac-permission-action"
                    disabled={busy()}
                    onClick={() =>
                      void run(
                        () => window.openbot.email.disconnect(),
                        "Bastion could not disconnect Gmail.",
                      )
                    }
                  >
                    Disconnect
                  </button>
                </li>
              </ul>
            </section>
          )}
        </Show>

        <Show when={sends().length}>
          <section class="connections-list" aria-label="Email sends">
            <h2 class="routine-heading">Sends</h2>
            <ul>
              <For each={sends()}>
                {(send) => (
                  <li class="connection-row email-send-row">
                    <span class="connection-copy">
                      <strong>{sendSourceLabel(send)}</strong>
                      <small>{new Date(send.createdAt).toLocaleString()}</small>
                    </span>
                    <EmailSendStatus send={send} />
                  </li>
                )}
              </For>
            </ul>
          </section>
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

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
