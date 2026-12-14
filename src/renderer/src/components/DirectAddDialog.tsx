import { createEffect, createSignal, For, on, Show } from "solid-js";
import { editableCommandText } from "../../../shared/connections";
import type {
  ConnectionPreviewItem,
  DirectAddSnapshot,
  DirectCommandView,
  DirectSecretInput,
  McpConnection,
} from "../../../shared/ipc";

interface DirectAddDialogProps {
  /** The flow in progress, as the last snapshot or direct-add event left it. */
  flow: DirectAddSnapshot | null;
  /** Text to start with in the address field (for example when editing a command). */
  initialTarget?: string;
  onFlowChange: (flow: DirectAddSnapshot | null) => void;
  /** The flow ended without saving (cancelled or closed). */
  onClose: () => void;
  /** The flow saved a connection, which is now testing. */
  onSaved: (connection: McpConnection) => void;
}

const DEFAULT_HEADER_HINT = "Authorization: Bearer";

const AUTH_LABELS: Record<string, string> = {
  oauth: "Sign-in in the browser",
  key: "Access key",
  open: "No sign-in",
  command: "Local command",
};

/** Masked addresses keep their bullets; they are not worth putting back in the field. */
function editableTarget(target: string): string {
  return target.includes("•") ? "" : target;
}

function isWriteTool(item: ConnectionPreviewItem, name: string, writes?: boolean): boolean {
  return writes === true || (item.writeTools ?? []).includes(name);
}

export function DirectAddDialog(props: DirectAddDialogProps) {
  // Null while a flow stage is shown; the address or command text while the person types it.
  const [editing, setEditing] = createSignal<string | null>(
    props.flow ? null : (props.initialTarget ?? ""),
  );
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [useKey, setUseKey] = createSignal(false);
  const [keyFilled, setKeyFilled] = createSignal(false);
  // Names of the env fields that hold a value; the values themselves stay in the DOM fields only.
  const [envFilled, setEnvFilled] = createSignal<ReadonlySet<string>>(new Set());

  // Each request bumps this; a sign-in that ends after a newer request leaves the flow alone.
  let latest = 0;
  let keyInput: HTMLInputElement | undefined;
  let headerInput: HTMLInputElement | undefined;
  const envInputs = new Map<string, HTMLInputElement>();

  // Each new stage starts without the key path open and without a stale local error.
  createEffect(
    on(
      () => props.flow?.stage,
      () => {
        setUseKey(false);
        setKeyFilled(false);
        setError("");
      },
    ),
  );

  const view = () => {
    if (editing() !== null || !props.flow) return "enter" as const;
    return props.flow.stage;
  };

  async function run(task: () => Promise<void>, fallback: string): Promise<void> {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  function start(): Promise<void> {
    const text = (editing() ?? "").trim();
    if (!text) return Promise.resolve();
    return run(async () => {
      props.onFlowChange(await window.openbot.connections.startDirect(text));
      setEditing(null);
    }, "Bastion could not check this address or command.");
  }

  async function cancel(): Promise<void> {
    const flow = props.flow;
    latest += 1;
    setEditing(null);
    props.onFlowChange(null);
    props.onClose();
    if (flow) await window.openbot.connections.cancelDirect(flow.flowId).catch(() => undefined);
  }

  function submitKey(): Promise<void> {
    const flow = props.flow;
    if (!flow || !keyInput) return Promise.resolve();
    latest += 1;
    const value = keyInput.value;
    const header = headerInput?.value.trim() ?? "";
    // The key leaves the field at once: it is never kept in state or shown again.
    keyInput.value = "";
    setKeyFilled(false);
    if (!value) return Promise.resolve();
    const input: DirectSecretInput = header ? { value, header } : { value };
    return run(async () => {
      props.onFlowChange(await window.openbot.connections.submitDirectSecret(flow.flowId, input));
    }, "Bastion could not use this key.");
  }

  /** Reads and clears the filled env fields; null when none holds a value. */
  function takeEnvValues(): Record<string, string> | null {
    const values: Record<string, string> = {};
    for (const name of props.flow?.command?.envNames ?? []) {
      const input = envInputs.get(name);
      if (!input) continue;
      if (input.value) values[name] = input.value;
      input.value = "";
    }
    setEnvFilled(new Set<string>());
    return Object.keys(values).length ? values : null;
  }

  function confirm(): Promise<void> {
    const flow = props.flow;
    if (!flow) return Promise.resolve();
    const env = flow.stage === "confirm-command" ? takeEnvValues() : null;
    return run(async () => {
      let current = flow;
      if (env) {
        current = await window.openbot.connections.submitDirectSecret(flow.flowId, { env });
        props.onFlowChange(current);
        if (current.error || current.stage !== "confirm-command") return;
      }
      const result = await window.openbot.connections.confirmDirect(current.flowId);
      if (result.connection) {
        props.onFlowChange(null);
        props.onSaved(result.connection);
        return;
      }
      props.onFlowChange(result.flow);
    }, "Bastion could not continue.");
  }

  /**
   * Opens the sign-in in the browser. It does not hold the dialog busy while the browser is open:
   * the person can open it again, switch to a key or cancel meanwhile.
   */
  async function login(): Promise<void> {
    const flow = props.flow;
    if (!flow || busy()) return;
    const request = ++latest;
    setError("");
    try {
      const next = await window.openbot.connections.loginDirect(flow.flowId);
      if (request === latest) props.onFlowChange(next);
    } catch (cause) {
      if (request === latest) {
        setError(cause instanceof Error ? cause.message : "Bastion could not open the sign-in.");
      }
    }
  }

  function setEnvField(name: string, filled: boolean): void {
    const next = new Set(envFilled());
    if (filled) next.add(name);
    else next.delete(name);
    setEnvFilled(next);
  }

  const shownError = () => error() || props.flow?.error || "";
  const storageBlocked = () => props.flow?.secretStorageUnavailable === true;

  const KeyForm = () => (
    <form
      class="direct-add-key"
      onSubmit={(event) => {
        event.preventDefault();
        void submitKey();
      }}
    >
      <label>
        <span>Access key</span>
        <input
          ref={keyInput}
          type="password"
          autocomplete="off"
          spellcheck={false}
          aria-label="Access key"
          disabled={busy() || storageBlocked()}
          onInput={(event) => setKeyFilled(event.currentTarget.value.length > 0)}
        />
      </label>
      <label>
        <span>Header (optional)</span>
        <input
          ref={headerInput}
          type="text"
          autocomplete="off"
          spellcheck={false}
          aria-label="Header name"
          placeholder={DEFAULT_HEADER_HINT}
          disabled={busy() || storageBlocked()}
        />
      </label>
      <small class="connections-note">
        Empty header sends the key as {DEFAULT_HEADER_HINT}. Use a name such as X-API-Key if the
        service asks for one. The key is stored encrypted on this computer and never shown again.
      </small>
      <StorageWarning blocked={storageBlocked()} />
      <div class="initial-setup-actions">
        <button
          type="button"
          class="initial-setup-secondary"
          disabled={busy()}
          onClick={() => void cancel()}
        >
          Cancel
        </button>
        <button
          type="submit"
          class="initial-setup-save"
          disabled={busy() || storageBlocked() || !keyFilled()}
        >
          {busy() ? "Checking…" : "Use key"}
        </button>
      </div>
    </form>
  );

  const KeyOffer = () => (
    <Show when={props.flow?.canUseKey && !useKey()}>
      <button
        type="button"
        class="initial-setup-secondary"
        disabled={busy()}
        onClick={() => setUseKey(true)}
      >
        I have an access key
      </button>
    </Show>
  );

  const Waiting = (waitingProps: { text: string; cancellable: boolean }) => (
    <>
      <p class="direct-add-waiting" role="status">
        <span class="direct-add-spinner" aria-hidden="true" />
        {waitingProps.text}
      </p>
      <Show when={waitingProps.cancellable}>
        <div class="initial-setup-actions">
          <button type="button" class="initial-setup-secondary" onClick={() => void cancel()}>
            Cancel
          </button>
        </div>
      </Show>
    </>
  );

  return (
    <section class="direct-add" aria-label="Add a server">
      <h2>{props.flow?.reconnectOf ? "Connect again" : "Add a server"}</h2>
      <Show when={view() !== "enter" && view() !== "confirm-command" && props.flow?.target}>
        {(target) => <p class="direct-add-target">{target()}</p>}
      </Show>

      <Show when={view() === "enter"}>
        <form
          class="direct-add-enter"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <label>
            <span>Address or command</span>
            <textarea
              aria-label="Address or command"
              rows={2}
              spellcheck={false}
              placeholder="https://example.com/mcp or npx -y @scope/server@1.2.3"
              value={editing() ?? ""}
              onInput={(event) => setEditing(event.currentTarget.value)}
            />
          </label>
          <small class="connections-note">
            Paste the server's address or the command that starts it. Keys go in a secure field on
            the next step, never here.
          </small>
          <div class="initial-setup-actions">
            <button
              type="button"
              class="initial-setup-secondary"
              disabled={busy()}
              onClick={() => void cancel()}
            >
              Cancel
            </button>
            <button
              type="submit"
              class="initial-setup-save"
              disabled={busy() || !(editing() ?? "").trim()}
            >
              {busy() ? "Checking…" : "Continue"}
            </button>
          </div>
        </form>
      </Show>

      <Show when={view() === "probing"}>
        <Waiting text="Checking what this server needs…" cancellable />
      </Show>

      <Show when={view() === "confirm-open"}>
        <p class="connections-note">
          This server needs no sign-in or key. Continue to list its tools; nothing is saved until
          you connect.
        </p>
        <div class="initial-setup-actions">
          <button
            type="button"
            class="initial-setup-secondary"
            disabled={busy()}
            onClick={() => void cancel()}
          >
            Cancel
          </button>
          <button
            type="button"
            class="initial-setup-save"
            disabled={busy()}
            onClick={() => void confirm()}
          >
            Continue
          </button>
        </div>
      </Show>

      <Show when={view() === "confirm-address"}>
        <p class="connections-note">
          {props.flow?.explanation ??
            "This address is on this computer or your local network. Bastion contacts it only after you continue."}
        </p>
        <div class="initial-setup-actions">
          <button
            type="button"
            class="initial-setup-secondary"
            disabled={busy()}
            onClick={() => void cancel()}
          >
            Cancel
          </button>
          <button
            type="button"
            class="initial-setup-secondary"
            disabled={busy()}
            onClick={() => setEditing(props.flow?.target ?? "")}
          >
            Edit address
          </button>
          <button
            type="button"
            class="initial-setup-save"
            disabled={busy()}
            onClick={() => void confirm()}
          >
            {busy() ? "Checking…" : "Check this address"}
          </button>
        </div>
      </Show>

      <Show when={view() === "needs-key"}>
        <p class="connections-note">This server needs an access key.</p>
        <KeyForm />
      </Show>

      <Show when={view() === "needs-login"}>
        <p class="connections-note">
          This server signs you in through the browser. Bastion opens the service's sign-in page;
          after you approve, come back here.
        </p>
        <Show
          when={useKey()}
          fallback={
            <div class="initial-setup-actions">
              <button
                type="button"
                class="initial-setup-secondary"
                disabled={busy()}
                onClick={() => void cancel()}
              >
                Cancel
              </button>
              <KeyOffer />
              <button
                type="button"
                class="initial-setup-save"
                disabled={busy()}
                onClick={() => void login()}
              >
                Sign in in browser
              </button>
            </div>
          }
        >
          <KeyForm />
        </Show>
      </Show>

      <Show when={view() === "waiting-browser"}>
        <Show
          when={useKey()}
          fallback={
            <>
              <Waiting
                text="Waiting for you to finish signing in in the browser…"
                cancellable={false}
              />
              <div class="initial-setup-actions">
                <button
                  type="button"
                  class="initial-setup-secondary"
                  disabled={busy()}
                  onClick={() => void cancel()}
                >
                  Cancel
                </button>
                <KeyOffer />
                <button
                  type="button"
                  class="initial-setup-secondary"
                  disabled={busy()}
                  onClick={() => void login()}
                >
                  Open the sign-in again
                </button>
              </div>
            </>
          }
        >
          <KeyForm />
        </Show>
      </Show>

      <Show when={view() === "confirm-command" ? props.flow?.command : null}>
        {(command) => (
          <CommandConfirm
            command={command()}
            busy={busy()}
            storageBlocked={storageBlocked()}
            envFilled={envFilled()}
            registerEnv={(name, input) => envInputs.set(name, input)}
            onEnvInput={setEnvField}
            onEdit={() => setEditing(editableCommandText(command()))}
            onCancel={() => void cancel()}
            onRun={() => void confirm()}
          />
        )}
      </Show>

      <Show when={view() === "explained"}>
        <Show when={props.flow?.explanation}>
          {(explanation) => <p class="direct-add-explanation">{explanation()}</p>}
        </Show>
        <p class="connections-note">Nothing was saved.</p>
        <Show
          when={useKey()}
          fallback={
            <div class="initial-setup-actions">
              <KeyOffer />
              <button type="button" class="initial-setup-save" onClick={() => void cancel()}>
                Close
              </button>
            </div>
          }
        >
          <KeyForm />
        </Show>
      </Show>

      <Show when={view() === "listing"}>
        <Waiting text="Listing the server's tools…" cancellable />
      </Show>

      <Show when={view() === "preview" ? props.flow?.preview?.items[0] : null}>
        {(item) => (
          <DirectPreview
            item={item()}
            busy={busy()}
            onCancel={() => void cancel()}
            onConnect={() => void confirm()}
          />
        )}
      </Show>

      <Show when={view() === "saving"}>
        <Waiting text="Saving and testing the connection…" cancellable={false} />
      </Show>

      <Show when={view() === "failed"}>
        <Show when={props.flow?.explanation}>
          {(explanation) => <p class="direct-add-explanation">{explanation()}</p>}
        </Show>
        <p class="connections-note">Nothing was saved.</p>
        <div class="initial-setup-actions">
          <button
            type="button"
            class="initial-setup-secondary"
            onClick={() => setEditing(editableTarget(props.flow?.target ?? ""))}
          >
            Edit
          </button>
          <button type="button" class="initial-setup-save" onClick={() => void cancel()}>
            Close
          </button>
        </div>
      </Show>

      <Show when={shownError()}>
        <p class="initial-setup-error" role="alert">
          {shownError()}
        </p>
      </Show>
    </section>
  );
}

function StorageWarning(props: { blocked: boolean }) {
  return (
    <Show when={props.blocked}>
      <p class="initial-setup-error" role="alert">
        This computer offers no secure storage, so Bastion will not keep keys or secret values here.
      </p>
    </Show>
  );
}

interface CommandConfirmProps {
  command: DirectCommandView;
  busy: boolean;
  storageBlocked: boolean;
  envFilled: ReadonlySet<string>;
  registerEnv: (name: string, input: HTMLInputElement) => void;
  onEnvInput: (name: string, filled: boolean) => void;
  onEdit: () => void;
  onCancel: () => void;
  onRun: () => void;
}

function CommandConfirm(props: CommandConfirmProps) {
  const packageLabel = () => {
    const pkg = props.command.package;
    if (!pkg) return null;
    return pkg.version ? `${pkg.name}@${pkg.version}` : `${pkg.name} (no version)`;
  };
  return (
    <div class="direct-add-command">
      <p class="connections-note">
        Bastion runs this command on this computer only after you confirm. Check it before running.
      </p>
      <pre class="direct-add-command-line">
        <code>{props.command.commandLine}</code>
      </pre>
      <dl>
        <Show when={props.command.runner}>
          {(runner) => (
            <>
              <dt>Runner</dt>
              <dd>{runner()}</dd>
            </>
          )}
        </Show>
        <Show when={packageLabel()}>
          {(label) => (
            <>
              <dt>Package</dt>
              <dd>{label()}</dd>
            </>
          )}
        </Show>
      </dl>
      <Show when={!props.command.pinned}>
        <p class="connection-risk direct-add-unpinned">
          Version not pinned: each run may fetch a different version. Edit the command to pin one
          (for example name@1.2.3, or image:1.2.3).
        </p>
      </Show>
      <Show when={props.command.envNames.length}>
        <fieldset class="direct-add-env">
          <legend>Values the command needs</legend>
          <For each={props.command.envNames}>
            {(name) => (
              <label>
                <span>{name}</span>
                <input
                  ref={(input) => props.registerEnv(name, input)}
                  type="password"
                  autocomplete="off"
                  spellcheck={false}
                  aria-label={name}
                  disabled={props.busy || props.storageBlocked}
                  onInput={(event) => props.onEnvInput(name, event.currentTarget.value.length > 0)}
                />
              </label>
            )}
          </For>
          <small class="connections-note">
            Values are stored encrypted on this computer and never shown again. Leave a field empty
            to keep a value given before.
          </small>
          <StorageWarning blocked={props.storageBlocked} />
        </fieldset>
      </Show>
      <div class="initial-setup-actions">
        <button
          type="button"
          class="initial-setup-secondary"
          disabled={props.busy}
          onClick={props.onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          class="initial-setup-secondary"
          disabled={props.busy}
          onClick={props.onEdit}
        >
          Edit command
        </button>
        <button
          type="button"
          class="initial-setup-save"
          disabled={props.busy || (props.storageBlocked && props.envFilled.size > 0)}
          onClick={props.onRun}
        >
          {props.busy ? "Starting…" : "Run and list tools"}
        </button>
      </div>
    </div>
  );
}

interface DirectPreviewProps {
  item: ConnectionPreviewItem;
  busy: boolean;
  onCancel: () => void;
  onConnect: () => void;
}

function DirectPreview(props: DirectPreviewProps) {
  const writeCount = () =>
    props.item.tools.filter((tool) => isWriteTool(props.item, tool.name, tool.writes)).length;
  return (
    <section class="connection-preview" aria-label="Connection preview">
      <h2>{props.item.name}</h2>
      <dl>
        <Show when={props.item.direct}>
          {(direct) => (
            <>
              <dt>{direct().auth === "command" ? "Command" : "Address"}</dt>
              <dd>
                <code>{direct().address}</code>
              </dd>
              <dt>Access</dt>
              <dd>{AUTH_LABELS[direct().auth] ?? direct().auth}</dd>
            </>
          )}
        </Show>
        <dt>Test read</dt>
        <dd>
          {props.item.testRead?.tool ??
            "None: no read-only tool without required inputs, so it will be saved as Unavailable."}
        </dd>
      </dl>
      <p class="connections-note">
        Bastion connects the whole server: every agent can call all {props.item.tools.length} tools
        <Show when={writeCount()}> below, including the {writeCount()} that write or delete</Show>.
      </p>
      <ul class="direct-add-tools" aria-label="Tools">
        <For each={props.item.tools}>
          {(tool) => (
            <li
              classList={{
                "direct-add-tool": true,
                "direct-add-tool-writes": isWriteTool(props.item, tool.name, tool.writes),
              }}
            >
              <strong>{tool.name}</strong>
              <Show when={isWriteTool(props.item, tool.name, tool.writes)}>
                <span class="direct-add-tool-badge">writes or deletes</span>
              </Show>
              <Show when={tool.description}>
                <small>{tool.description}</small>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <div class="initial-setup-actions">
        <button
          type="button"
          class="initial-setup-secondary"
          disabled={props.busy}
          onClick={props.onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          class="initial-setup-save"
          disabled={props.busy}
          onClick={props.onConnect}
        >
          {props.busy ? "Connecting…" : "Connect"}
        </button>
      </div>
    </section>
  );
}
