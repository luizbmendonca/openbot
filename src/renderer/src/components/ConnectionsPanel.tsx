import { createEffect, createMemo, createSignal, For, on, onMount, Show } from "solid-js";
import type {
  AgentStatus,
  ConnectionSetupSnapshot,
  ConnectionState,
  ConnectionTool,
  McpConnection,
} from "../../../shared/ipc";

interface ConnectionsPanelProps {
  agentStatus: AgentStatus;
  connections: McpConnection[];
  setup: ConnectionSetupSnapshot | null;
  onConnectionsChange: (connections: McpConnection[]) => void;
  onSetupChange: (setup: ConnectionSetupSnapshot | null) => void;
  onClose: () => void;
}

// No access control yet: every agent can call every linked tool, so writing tools are only labeled.
const WRITE_TOOLS_NOTE = "Every agent can call these tools, including the ones that write.";

const TOOL_LIST_LIMIT = 30;

function toolList(tools: readonly ConnectionTool[]): string {
  const names = tools
    .slice(0, TOOL_LIST_LIMIT)
    .map((tool) => (tool.writes ? `${tool.name} (writes)` : tool.name))
    .join(", ");
  const more = tools.length - TOOL_LIST_LIMIT;
  return more > 0 ? `${names} and ${more} more` : names;
}

function originLabel(server: string, app: { name: string } | null | undefined): string {
  return app ? `Codex · ${server} · only ${app.name}` : `Codex · ${server}`;
}

function hasWriteTools(tools: readonly ConnectionTool[]): boolean {
  return tools.some((tool) => tool.writes);
}

function testArguments(args: Record<string, unknown>): string {
  return Object.keys(args).length ? JSON.stringify(args) : "None";
}

const STATE_LABELS: Record<ConnectionState, string> = {
  testing: "Testing…",
  available: "Available",
  "needs-origin-auth": "Needs sign-in at origin",
  unavailable: "Unavailable",
};

export function ConnectionsPanel(props: ConnectionsPanelProps) {
  const [error, setError] = createSignal("");
  const [starting, setStarting] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal("");
  // The connection the user just saved, looked up live so the note follows its test read.
  const [savedTarget, setSavedTarget] = createSignal<{
    name: string;
    server: string;
    appId: string | null;
  } | null>(null);
  const [dismissedProposal, setDismissedProposal] = createSignal<string | null>(null);
  const [retesting, setRetesting] = createSignal<string | null>(null);

  const codexBlocker = createMemo(() => {
    const codex = props.agentStatus.providers?.find((provider) => provider.id === "codex");
    if (codex?.state === "available") return null;
    return codex?.message
      ? `Configure needs Codex: ${codex.message}`
      : "Configure needs Codex installed and signed in.";
  });
  const chatOpen = () => props.setup?.open === true;
  const savedConnection = createMemo(() => {
    const target = savedTarget();
    if (!target) return null;
    const connection = props.connections.find(
      (candidate) =>
        candidate.reference.server === target.server &&
        (candidate.reference.app?.id ?? null) === target.appId,
    );
    return connection ? { name: target.name, connection } : null;
  });
  // The current proposal is always shown; only the one the user cancelled or saved is hidden, and
  // any newer proposal replaces it.
  const preview = () => {
    const current = props.setup?.preview ?? null;
    return current && current.proposalId !== dismissedProposal() ? current : null;
  };
  let previewCard: HTMLElement | undefined;
  createEffect(
    on(
      () => preview()?.proposalId,
      (proposalId) => {
        if (!proposalId) return;
        setSaveError("");
        // A long chat can push the card below the fold; bring each new one into view.
        queueMicrotask(() => previewCard?.scrollIntoView?.({ block: "nearest" }));
      },
    ),
  );

  onMount(() => {
    window.openbot.connections
      .list()
      .then(props.onConnectionsChange)
      .catch((cause) => setError(errorMessage(cause, "Bastion could not load connections.")));
  });

  async function configure(): Promise<void> {
    if (starting() || codexBlocker()) return;
    setStarting(true);
    setError("");
    setSavedTarget(null);
    try {
      props.onSetupChange(await window.openbot.connections.startSetup());
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not open the setup assistant."));
    } finally {
      setStarting(false);
    }
  }

  async function send(): Promise<void> {
    const text = draft().trim();
    if (!text || sending() || props.setup?.busy) return;
    setSending(true);
    setError("");
    try {
      props.onSetupChange(await window.openbot.connections.sendSetupMessage(text));
      setDraft("");
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not send your message."));
    } finally {
      setSending(false);
    }
  }

  async function save(): Promise<void> {
    const current = preview();
    if (!current || saving()) return;
    setSaving(true);
    setSaveError("");
    setSavedTarget(null);
    try {
      const tested = await window.openbot.connections.confirmProposal(current.proposalId);
      setSavedTarget({
        name: current.name,
        server: current.server,
        appId: current.app?.id ?? null,
      });
      setDismissedProposal(current.proposalId);
      props.onConnectionsChange(
        props.connections.some((candidate) => candidate.id === tested.id)
          ? props.connections.map((candidate) => (candidate.id === tested.id ? tested : candidate))
          : [...props.connections, tested],
      );
    } catch (cause) {
      setSaveError(errorMessage(cause, "Bastion could not save this connection."));
    } finally {
      setSaving(false);
    }
  }

  async function retest(connectionId: string): Promise<void> {
    if (retesting()) return;
    setRetesting(connectionId);
    setError("");
    try {
      await window.openbot.connections.test(connectionId);
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not test this connection."));
    } finally {
      setRetesting(null);
    }
  }

  async function closeChat(): Promise<void> {
    setDraft("");
    setSaveError("");
    props.onSetupChange(null);
    await window.openbot.connections.closeSetup().catch(() => undefined);
  }

  async function closePanel(): Promise<void> {
    if (props.setup?.open) await closeChat();
    props.onClose();
  }

  return (
    <main class="initial-setup-screen">
      <section
        class="initial-setup connections-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="connections-title"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">Bastion</p>
          <h1 id="connections-title">Connections</h1>
          <p class="initial-setup-intro">
            MCP servers already signed in on another app, available to every agent. The origin app
            keeps the sign-in; Bastion stores only a link.
          </p>
        </header>

        <Show
          when={chatOpen()}
          fallback={
            <section class="connections-list" aria-label="Linked connections">
              <Show
                when={props.connections.length}
                fallback={<p class="connections-empty">No connections yet.</p>}
              >
                <ul>
                  <For each={props.connections}>
                    {(connection) => (
                      <li class="connection-row">
                        <span class="connection-copy">
                          <strong>{connection.name}</strong>
                          <small>
                            Origin:{" "}
                            {originLabel(connection.reference.server, connection.reference.app)}
                          </small>
                          <Show when={connection.tools.length}>
                            <small class="connection-tools">
                              Tools: {toolList(connection.tools)}
                            </small>
                          </Show>
                          <Show when={hasWriteTools(connection.tools)}>
                            <small class="connection-tools-note">{WRITE_TOOLS_NOTE}</small>
                          </Show>
                          <Show when={connection.reason}>
                            {(reason) => <small class="connection-reason">{reason()}</small>}
                          </Show>
                        </span>
                        <span class={`connection-state connection-state-${connection.state}`}>
                          {STATE_LABELS[connection.state]}
                        </span>
                        <button
                          type="button"
                          class="mac-permission-action"
                          aria-label={`Retest ${connection.name}`}
                          disabled={retesting() !== null}
                          onClick={() => void retest(connection.id)}
                        >
                          {retesting() === connection.id ? "Testing…" : "Retest"}
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <SavedNote saved={savedConnection()} />
              <Show when={codexBlocker()}>
                {(reason) => <p class="connections-note">{reason()}</p>}
              </Show>
            </section>
          }
        >
          <section class="connections-chat" aria-label="Setup assistant">
            <ol class="connections-messages" aria-live="polite">
              <Show when={!props.setup?.messages.length}>
                <li class="connections-message connections-message-assistant">
                  Tell me which MCP you want to use, for example “use the documents MCP from Codex”.
                </li>
              </Show>
              <For each={props.setup?.messages ?? []}>
                {(message) => (
                  <li class={`connections-message connections-message-${message.role}`}>
                    {message.text}
                  </li>
                )}
              </For>
              <Show when={props.setup?.busy}>
                <li class="connections-message connections-message-assistant">Working…</li>
              </Show>
            </ol>

            <Show when={preview()}>
              {(current) => (
                <section
                  ref={previewCard}
                  class="connection-preview"
                  aria-label="Connection preview"
                >
                  <h2>{current().name}</h2>
                  <dl>
                    <dt>Origin</dt>
                    <dd>{originLabel(current().server, current().app)}</dd>
                    <dt>How Bastion reaches it</dt>
                    <dd>{current().via}</dd>
                    <dt>Test read</dt>
                    <dd>{current().testRead.tool}</dd>
                    <dt>Test arguments</dt>
                    <dd>
                      <code>{testArguments(current().testRead.arguments)}</code>
                    </dd>
                    <dt>Tools</dt>
                    <dd>
                      {toolList(current().tools) || "None listed"}
                      <Show when={hasWriteTools(current().tools)}>
                        <small class="connection-tools-note">{WRITE_TOOLS_NOTE}</small>
                      </Show>
                    </dd>
                  </dl>
                  <Show when={saveError()}>
                    <p class="initial-setup-error" role="alert">
                      {saveError()}
                    </p>
                  </Show>
                  <div class="initial-setup-actions">
                    <button
                      type="button"
                      class="initial-setup-secondary"
                      disabled={saving()}
                      onClick={() => setDismissedProposal(current().proposalId)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      class="initial-setup-save"
                      disabled={saving()}
                      onClick={() => void save()}
                    >
                      {saving() ? "Saving…" : "Save"}
                    </button>
                  </div>
                </section>
              )}
            </Show>

            <SavedNote saved={savedConnection()} />
            <Show when={!preview() && saveError()}>
              <p class="initial-setup-error" role="alert">
                {saveError()}
              </p>
            </Show>
            <Show when={props.setup?.error}>
              {(message) => (
                <p class="initial-setup-error" role="alert">
                  {message()}
                </p>
              )}
            </Show>

            <form
              class="connections-composer"
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <textarea
                aria-label="Message the setup assistant"
                value={draft()}
                rows={2}
                onInput={(event) => setDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              <button
                type="submit"
                class="initial-setup-save"
                disabled={!draft().trim() || sending() || props.setup?.busy === true}
              >
                Send
              </button>
            </form>
          </section>
        </Show>

        <Show when={error()}>
          <p class="initial-setup-error" role="alert">
            {error()}
          </p>
        </Show>

        <div class="initial-setup-actions">
          <Show
            when={chatOpen()}
            fallback={
              <>
                <button
                  type="button"
                  class="initial-setup-secondary"
                  onClick={() => void closePanel()}
                >
                  Close
                </button>
                <button
                  type="button"
                  class="initial-setup-save"
                  disabled={starting() || codexBlocker() !== null}
                  onClick={() => void configure()}
                >
                  {starting() ? "Opening…" : "Configure"}
                </button>
              </>
            }
          >
            <button type="button" class="initial-setup-secondary" onClick={() => void closeChat()}>
              Back to connections
            </button>
          </Show>
        </div>
      </section>
    </main>
  );
}

function SavedNote(props: { saved: { name: string; connection: McpConnection } | null }) {
  return (
    <Show when={props.saved}>
      {(saved) => (
        <p class="connections-note" role="status">
          <Show
            when={saved().connection.state !== "testing"}
            fallback={<>Saved {saved().name}. Testing the connection…</>}
          >
            <Show
              when={saved().connection.state === "available"}
              fallback={
                <Show
                  when={saved().connection.failure !== "invalid-arguments"}
                  fallback={
                    <>
                      Saved {saved().name}, but the test read did not succeed.{" "}
                      {saved().connection.reason ?? ""}
                    </>
                  }
                >
                  Saved {saved().name}, but the test read did not succeed:{" "}
                  {STATE_LABELS[saved().connection.state]}. {saved().connection.reason ?? ""} Fix it
                  at the origin, then use Retest.
                </Show>
              }
            >
              Saved {saved().name}. The test read succeeded and it is available to every agent.
              Agents with an open conversation may need a new or resumed conversation to see it.
            </Show>
          </Show>
        </p>
      )}
    </Show>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
