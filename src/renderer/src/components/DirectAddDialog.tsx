import { createEffect, createSignal, For, type JSX, on, Show } from "solid-js";
import { editableCommandText } from "../../../shared/connections";
import type {
  ConnectionPreviewItem,
  DirectAddSnapshot,
  DirectCommandView,
  DirectConfigForm,
  DirectConfigureInput,
  DirectConfigView,
  DirectErrorStep,
  DirectSecretInput,
  McpConnection,
} from "../../../shared/ipc";
import { findCatalogServer, SERVICE_CATALOG } from "../../../shared/service-catalog";
import { CatalogGuide, CatalogPicker } from "./CatalogPicker";
import { RedirectUrl } from "./RedirectUrl";

interface DirectAddDialogProps {
  /** The flow in progress, as the last snapshot or direct-add event left it. */
  flow: DirectAddSnapshot | null;
  /** Text to start with in the address field (for example when editing a command). */
  initialTarget?: string;
  onFlowChange: (flow: DirectAddSnapshot | null) => void;
  /** The flow ended without saving (cancelled or closed). */
  onClose: () => void;
  /**
   * The flow saved a connection, which is now testing. keepOpen: the dialog goes on (the next
   * server of a catalog entry, or its details to retry it), so it is not closed.
   */
  onSaved: (connection: McpConnection, options?: { keepOpen?: boolean }) => void;
  /** A catalog entry to open on its details (the setup assistant's catalog-open). */
  initialEntryId?: string | null;
}

const DEFAULT_HEADER_HINT = "Authorization: Bearer";

const AUTH_LABELS: Record<string, string> = {
  oauth: "Sign-in in the browser",
  key: "Access key",
  headers: "Headers",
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
  // The person opened "Set up manually" from an automatic outcome.
  const [manual, setManual] = createSignal(false);
  // The catalog of known services shows above the address field, unless an address is edited.
  const [catalogShown, setCatalogShown] = createSignal(!props.initialTarget);
  const [catalogSelected, setCatalogSelected] = createSignal<string | null>(null);
  // The servers of an entry still to connect after a queued one could not start (to retry).
  const [retryServers, setRetryServers] = createSignal<readonly string[] | null>(null);
  const [riskAccepted, setRiskAccepted] = createSignal(false);
  // Several servers of one catalog entry, connected one after another; cancel stops it.
  const [queue, setQueue] = createSignal<CatalogQueue | null>(null);
  // Between a queued save and the next server's start.
  const [advancing, setAdvancing] = createSignal(false);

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
        setManual(false);
        setRiskAccepted(false);
        setError("");
      },
    ),
  );

  // A catalog entry the assistant opened while the queue was between two servers: it waits until
  // the queue settles, so the next server's flow is never hidden behind the catalog.
  let pendingEntry: string | null = null;

  /** Shows the catalog on an entry's details; a flow in progress stays shown. */
  function openEntry(entryId: string): void {
    if (advancing()) {
      pendingEntry = entryId;
      return;
    }
    setCatalogShown(true);
    setRetryServers(null);
    if (!props.flow) setEditing((text) => text ?? "");
    setCatalogSelected(entryId);
  }

  // The assistant opened a catalog entry: the dialog shows the catalog on its details.
  createEffect(
    on(
      () => props.initialEntryId,
      (entryId) => {
        if (!entryId || !SERVICE_CATALOG.some((entry) => entry.id === entryId)) return;
        openEntry(entryId);
      },
    ),
  );

  /** The catalog entry and server the flow connects, for its guide; null otherwise. */
  const catalogOf = () => {
    const ref = props.flow?.catalog;
    if (!ref) return null;
    return findCatalogServer(ref.entryId, ref.serverId, SERVICE_CATALOG);
  };

  /** Back to the address field with a text to edit (the catalog stays out of the way). */
  function editTarget(text: string): void {
    setCatalogShown(false);
    setEditing(text);
  }

  /** The queue's progress while its current server's flow is shown; null otherwise. */
  const queueProgress = () => {
    const current = queue();
    const ref = props.flow?.catalog;
    if (!current || !ref || ref.entryId !== current.entryId) return null;
    if (ref.serverId !== current.serverIds[current.position]) return null;
    const entry = SERVICE_CATALOG.find((candidate) => candidate.id === current.entryId);
    const name = (id: string) => entry?.servers.find((server) => server.id === id)?.name ?? id;
    return {
      position: current.position + 1,
      total: current.serverIds.length,
      name: name(ref.serverId),
      saved: current.serverIds.slice(0, current.position).map(name),
    };
  };

  const view = () => {
    if (advancing() && !props.flow) return "probing" as const;
    if (editing() !== null || !props.flow) return "enter" as const;
    if (manual() && props.flow.canChooseMethod) return "choose-method" as const;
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
    setQueue(null);
    return run(async () => {
      props.onFlowChange(await window.openbot.connections.startDirect(text));
      setEditing(null);
    }, "Bastion could not check this address or command.");
  }

  /**
   * Starts the add flow for a catalog server; only its ids and a non-secret answer leave. queued:
   * the entry's other servers the person checked, each started after the previous one is saved.
   */
  function startCatalog(
    entryId: string,
    serverId: string,
    answer?: string,
    queued?: readonly string[],
  ): Promise<void> {
    const rest = (queued ?? []).filter((id) => id !== serverId);
    setRetryServers(null);
    setQueue(
      rest.length
        ? {
            entryId,
            serverIds: [serverId, ...rest],
            position: 0,
            ...(answer === undefined ? {} : { answer }),
          }
        : null,
    );
    return run(async () => {
      props.onFlowChange(
        answer === undefined
          ? await window.openbot.connections.startDirectCatalog(entryId, serverId)
          : await window.openbot.connections.startDirectCatalog(entryId, serverId, answer),
      );
      setEditing(null);
      setCatalogSelected(null);
    }, "Bastion could not start connecting this service.");
  }

  async function cancel(): Promise<void> {
    const flow = props.flow;
    latest += 1;
    // The queue stops; the servers it already saved stay.
    setQueue(null);
    setAdvancing(false);
    pendingEntry = null;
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
      // A risky catalog server is saved only with the risk accepted (the backend checks it too).
      const risky = current.stage === "preview" && Boolean(current.preview?.items[0]?.risk);
      const result = risky
        ? await window.openbot.connections.confirmDirect(current.flowId, riskAccepted())
        : await window.openbot.connections.confirmDirect(current.flowId);
      if (result.connection) {
        if (await startQueued(current)) {
          props.onSaved(result.connection, { keepOpen: true });
          return;
        }
        props.onFlowChange(null);
        props.onSaved(result.connection);
        return;
      }
      props.onFlowChange(result.flow);
    }, "Bastion could not continue.");
  }

  /**
   * After a queued server is saved, starts the queue's next one (its app is offered again, so the
   * person only signs in). When it cannot start, the dialog stays on the entry's details with the
   * servers still to connect, and says why. Returns false when the queue is over (the dialog may
   * close), true when the dialog goes on.
   */
  async function startQueued(saved: DirectAddSnapshot): Promise<boolean> {
    const current = queue();
    const ref = saved.catalog;
    if (
      !current ||
      ref?.entryId !== current.entryId ||
      ref.serverId !== current.serverIds[current.position]
    ) {
      setQueue(null);
      return false;
    }
    const position = current.position + 1;
    const nextId = current.serverIds[position];
    if (nextId === undefined) {
      setQueue(null);
      return false;
    }
    setQueue({ ...current, position });
    setAdvancing(true);
    const entry = SERVICE_CATALOG.find((candidate) => candidate.id === current.entryId);
    const name = (id: string) => entry?.servers.find((server) => server.id === id)?.name ?? id;
    /** Back to the entry, with the servers not yet connected checked: the saved ones stay. */
    const stop = (reason: string): true => {
      setQueue(null);
      props.onFlowChange(null);
      setRetryServers(current.serverIds.slice(position));
      setCatalogShown(true);
      setEditing("");
      setCatalogSelected(current.entryId);
      setError(
        `Saved ${current.serverIds.slice(0, position).map(name).join(", ")}. Bastion could not start ${name(nextId)}: ${reason}`,
      );
      return true;
    };
    try {
      const next =
        current.answer === undefined
          ? await window.openbot.connections.startDirectCatalog(current.entryId, nextId)
          : await window.openbot.connections.startDirectCatalog(
              current.entryId,
              nextId,
              current.answer,
            );
      if (queue() === null) {
        // Cancelled meanwhile: the started flow is cancelled too.
        await window.openbot.connections.cancelDirect(next.flowId).catch(() => undefined);
        return false;
      }
      if (next.stage === "failed") {
        // The next server answered but cannot connect: the queue stops there, like an error.
        await window.openbot.connections.cancelDirect(next.flowId).catch(() => undefined);
        return stop(next.explanation ?? next.error ?? "it could not be reached.");
      }
      props.onFlowChange(next);
      return true;
    } catch (cause) {
      return stop(cause instanceof Error ? cause.message : "it did not answer.");
    } finally {
      setAdvancing(false);
      const pending = pendingEntry;
      pendingEntry = null;
      if (pending) openEntry(pending);
    }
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

  /** Sends the chosen method; its secret values left their fields before this is called. */
  function configure(input: DirectConfigureInput): Promise<void> {
    const flow = props.flow;
    if (!flow) return Promise.resolve();
    latest += 1;
    return run(async () => {
      const next = await window.openbot.connections.configureDirect(flow.flowId, input);
      setManual(false);
      props.onFlowChange(next);
    }, "Bastion could not use this method.");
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

  const ManualOffer = () => (
    <Show when={props.flow?.canChooseMethod && view() !== "choose-method"}>
      <p class="direct-add-manual">
        <button
          type="button"
          class="direct-add-link"
          disabled={busy()}
          onClick={() => {
            setUseKey(false);
            setManual(true);
          }}
        >
          Set up manually
        </button>
      </p>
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
      <h2>
        {props.flow?.editOf
          ? "Edit connection"
          : props.flow?.reconnectOf
            ? "Connect again"
            : "Add a server"}
      </h2>
      <Show
        when={
          view() !== "enter" &&
          view() !== "confirm-command" &&
          !(view() === "choose-method" && props.flow?.editOf) &&
          props.flow?.target
        }
      >
        {(target) => <p class="direct-add-target">{target()}</p>}
      </Show>
      <Show when={view() !== "enter" ? queueProgress() : null}>
        {(progress) => (
          <p class="direct-add-queue" role="status" data-testid="direct-add-queue">
            <strong>
              {progress().position} of {progress().total}
            </strong>
            : {progress().name}
            <Show when={progress().saved.length}>
              {" "}
              <small class="connections-note">Saved: {progress().saved.join(", ")}.</small>
            </Show>
          </p>
        )}
      </Show>
      <Show when={view() !== "enter" ? props.flow?.warning : null}>
        {(warning) => (
          <p class="direct-add-warning" role="note" data-testid="direct-add-warning">
            {warning()}
          </p>
        )}
      </Show>

      <Show when={view() === "enter" && catalogShown()}>
        <CatalogPicker
          busy={busy()}
          selected={catalogSelected()}
          onSelect={setCatalogSelected}
          onCancel={() => void cancel()}
          initialEntryId={props.initialEntryId ?? null}
          initialServerIds={retryServers()}
          onStart={(
            entryId: string,
            serverId: string,
            answer?: string,
            queued?: readonly string[],
          ) => void startCatalog(entryId, serverId, answer, queued)}
        />
      </Show>

      <Show when={view() === "enter" && catalogSelected() === null}>
        <form
          class="direct-add-enter"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <label>
            <span>{catalogShown() ? "Or paste an address or command" : "Address or command"}</span>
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
            onClick={() => editTarget(props.flow?.target ?? "")}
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

      <Show
        when={
          (view() === "choose-method" ||
            view() === "needs-login" ||
            view() === "waiting-browser") &&
          !useKey()
            ? catalogOf()
            : null
        }
      >
        {(found) => <CatalogGuide entry={found().entry} servers={[found().server]} />}
      </Show>

      <Show when={view() === "choose-method" ? props.flow : null}>
        {(flow) => (
          <MethodForm
            config={flow().config}
            address={props.flow?.editOf ? props.flow.target : null}
            sharedApp={Boolean(props.flow?.editOf && catalogOf()?.entry.clientGroup)}
            secretRequired={Boolean(catalogOf()?.entry.ownApp?.secretRequired)}
            explanation={flow().explanation}
            redirectUrl={flow().redirectUrl}
            busy={busy()}
            storageBlocked={storageBlocked()}
            canUseKey={flow().canUseKey && flow().stage === "choose-method"}
            onKey={() => setUseKey(true)}
            useKey={useKey()}
            keyForm={<KeyForm />}
            onCancel={() => void cancel()}
            onSubmit={(input) => void configure(input)}
          />
        )}
      </Show>

      <Show when={view() === "needs-login"}>
        <Show
          when={props.flow?.config?.clientId}
          fallback={
            <p class="connections-note">
              This server signs you in through the browser. Bastion opens the service's sign-in
              page; after you approve, come back here.
            </p>
          }
        >
          {(clientId) => (
            <>
              <p class="connections-note">
                Bastion signs in with your app <code>{clientId()}</code>. Register this redirect URL
                in that app on the service, then sign in.
              </p>
              <RedirectUrl url={props.flow?.redirectUrl ?? ""} />
            </>
          )}
        </Show>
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
              <Show when={props.flow?.config?.clientId ? props.flow.redirectUrl : null}>
                {(url) => (
                  <small class="connections-note">
                    If the browser shows an error about the redirect address, register exactly{" "}
                    <code>{url()}</code> in your app on the service and sign in again.
                  </small>
                )}
              </Show>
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
            onEdit={() => editTarget(editableCommandText(command()))}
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
            riskAccepted={riskAccepted()}
            onRiskAccepted={setRiskAccepted}
            editing={Boolean(props.flow?.editOf)}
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
            onClick={() => editTarget(editableTarget(props.flow?.target ?? ""))}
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
          <Show when={!error() && props.flow?.errorStep ? props.flow.errorStep : null}>
            {(step) => (
              <span class="direct-add-step" data-testid="direct-add-step">
                Stopped at: {ERROR_STEP_LABELS[step()]}
              </span>
            )}
          </Show>
          {shownError()}
        </p>
      </Show>

      <ManualOffer />
    </section>
  );
}

/** Servers of one catalog entry connected one after another. */
interface CatalogQueue {
  entryId: string;
  serverIds: string[];
  /** The index of the server whose flow is shown. */
  position: number;
  /** The entry's non-secret answer, when it asks one. */
  answer?: string;
}

/** Short names of the step an error stopped at. */
const ERROR_STEP_LABELS: Record<DirectErrorStep, string> = {
  address: "address",
  certificate: "certificate",
  headers: "headers",
  redirect: "redirect URL",
  client: "client",
  scope: "scopes",
  "sign-in": "sign-in",
  unsupported: "unsupported",
};

interface MethodFormProps {
  config: DirectConfigView | null;
  /** Editing a saved connection: its address, which the person may change; null otherwise. */
  address: string | null;
  explanation: string | null;
  redirectUrl: string | null;
  busy: boolean;
  storageBlocked: boolean;
  canUseKey: boolean;
  useKey: boolean;
  keyForm: JSX.Element;
  onKey: () => void;
  onCancel: () => void;
  onSubmit: (input: DirectConfigureInput) => void;
  /** Editing a connection whose app other catalog servers share (each keeps its own copy). */
  sharedApp?: boolean;
  /** The catalog's own-app guide says the service requires the client secret (Google, Slack). */
  secretRequired?: boolean;
}

interface HeaderRow {
  id: number;
  /** The name Bastion gave the row; what the person types is kept apart (see names). */
  name: string;
  /** Bastion already holds a value for this name: an empty field keeps it. */
  hasValue: boolean;
}

const METHOD_LABELS: Record<DirectConfigForm, string> = {
  open: "No sign-in",
  headers: "Headers",
  login: "Sign in through the browser",
};

/** Header names Bastion checks before anything leaves the form (the backend checks them again). */
const HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const RESERVED_HEADERS = new Set([
  "accept",
  "content-type",
  "content-length",
  "host",
  "connection",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
  "cookie",
  "transfer-encoding",
]);

/**
 * Checks the header rows before their values leave the fields: a mistake in a name keeps the
 * values the person typed. Returns the error, or null.
 */
function checkHeaderRows(
  rows: Array<{ name: string; value: string; hasValue: boolean }>,
  withLogin: boolean,
): string | null {
  const seen = new Set<string>();
  for (const row of rows) {
    const name = row.name.trim();
    if (!name && !row.value) continue;
    // With a sign-in the headers are optional: a row left without a value is not sent.
    if (withLogin && !row.value && !row.hasValue) continue;
    if (!HEADER_NAME.test(name) || RESERVED_HEADERS.has(name.toLowerCase())) {
      return `Enter a valid header name, such as X-API-Key${name ? ` (not ${name.slice(0, 64)})` : ""}.`;
    }
    if (withLogin && name.toLowerCase() === "authorization") {
      return "With a browser sign-in, Authorization carries the sign-in; remove that header.";
    }
    if (seen.has(name.toLowerCase())) return `The header ${name} is listed twice.`;
    seen.add(name.toLowerCase());
    if (!row.value && !row.hasValue) return `Enter a value for ${name}.`;
  }
  return null;
}

/**
 * How the server connects, chosen by the person: no sign-in, one or more headers, or a browser
 * sign-in (with their own app's Client ID, a provider address and pinned scopes when they give
 * them, and optional headers that gate the server). Header values and the client secret go only
 * through password fields, which are cleared as soon as they are sent; a mistake found before
 * sending keeps them.
 */
function MethodForm(props: MethodFormProps) {
  let nextId = 0;
  const rowsOf = (config: DirectConfigView | null): HeaderRow[] => {
    const headers = config?.headers ?? [];
    const rows = headers.map((header) => ({
      id: nextId++,
      name: header.name,
      hasValue: header.hasValue,
    }));
    return rows.length ? rows : [{ id: nextId++, name: "", hasValue: false }];
  };
  const [form, setForm] = createSignal<DirectConfigForm>(props.config?.form ?? "headers");
  const [rows, setRows] = createSignal<HeaderRow[]>(rowsOf(props.config));
  // Typed names by row id, apart from the rows: renaming must not re-create a row (and its value
  // field, which holds what the person typed).
  const [names, setNames] = createSignal<Record<number, string>>({});
  const nameOf = (row: HeaderRow) => names()[row.id] ?? row.name;
  const [clientId, setClientId] = createSignal(props.config?.clientId ?? "");
  const [provider, setProvider] = createSignal(props.config?.authorizationServer ?? "");
  const [scopes, setScopes] = createSignal(props.config?.scopes ?? "");
  const [address, setAddress] = createSignal(props.address ?? "");
  const [localError, setLocalError] = createSignal("");
  const valueInputs = new Map<number, HTMLInputElement>();
  /** The suggested Authorization row(s) switching to the sign-in dropped, to restore on return. */
  let droppedAuthorization: {
    rows: Array<{ index: number; row: HeaderRow }>;
    placeholder: number | null;
  } | null = null;
  let secretInput: HTMLInputElement | undefined;

  // A new method from Bastion (after a check) replaces the form: names, which values it holds.
  createEffect(
    on(
      () => props.config,
      (config) => {
        valueInputs.clear();
        droppedAuthorization = null;
        setForm(config?.form ?? "headers");
        setRows(rowsOf(config));
        setNames({});
        setClientId(config?.clientId ?? "");
        setProvider(config?.authorizationServer ?? "");
        setScopes(config?.scopes ?? "");
        setLocalError("");
      },
      { defer: true },
    ),
  );

  // The address Bastion holds now (after a check); what the person typed stays on a mistake.
  createEffect(
    on(
      () => props.address,
      (value) => setAddress(value ?? ""),
      { defer: true },
    ),
  );

  /**
   * A browser sign-in carries Authorization itself: the row Bastion suggested for an access key,
   * still without a value (typed or saved), would only be refused, so switching to the sign-in
   * drops it. A row the person filled stays, and the check explains it.
   */
  function dropUntouchedAuthorization(): void {
    const dropped: Array<{ index: number; row: HeaderRow }> = [];
    const kept = rows().filter((row, index) => {
      const untouched =
        nameOf(row).trim().toLowerCase() === "authorization" &&
        !row.hasValue &&
        !(valueInputs.get(row.id)?.value ?? "");
      if (untouched) {
        valueInputs.delete(row.id);
        dropped.push({ index, row: { ...row, name: nameOf(row) } });
      }
      return !untouched;
    });
    if (!dropped.length) return;
    const placeholder = kept.length ? null : { id: nextId++, name: "", hasValue: false };
    droppedAuthorization = { rows: dropped, placeholder: placeholder?.id ?? null };
    setRows(placeholder ? [placeholder] : kept);
  }

  /**
   * Back to access keys: the Authorization row the sign-in dropped by itself comes back where it
   * was, unless the person already added one. The empty row left in its place goes.
   */
  function restoreDroppedAuthorization(): void {
    const dropped = droppedAuthorization;
    droppedAuthorization = null;
    if (!dropped) return;
    const hasAuthorization = rows().some(
      (row) => nameOf(row).trim().toLowerCase() === "authorization",
    );
    if (hasAuthorization) return;
    const next = rows().filter(
      (row) =>
        row.id !== dropped.placeholder ||
        Boolean(nameOf(row).trim() || row.hasValue || valueInputs.get(row.id)?.value),
    );
    for (const { index, row } of dropped.rows) {
      next.splice(Math.min(index, next.length), 0, { ...row, id: nextId++ });
    }
    setRows(next);
  }

  function rename(id: number, name: string): void {
    setNames({ ...names(), [id]: name });
  }

  /** The header rows with what their fields hold; nothing is cleared yet. */
  function readRows() {
    return rows().map((row) => ({
      ...row,
      name: nameOf(row),
      input: valueInputs.get(row.id),
      value: valueInputs.get(row.id)?.value ?? "",
    }));
  }

  /** Takes the headers out of their fields (cleared at once); rows left empty are skipped. */
  function takeHeaders(
    read: ReturnType<typeof readRows>,
    withLogin: boolean,
  ): NonNullable<DirectConfigureInput["headers"]> {
    const headers: NonNullable<DirectConfigureInput["headers"]> = [];
    for (const row of read) {
      // The value leaves the field at once: it is never kept in state or shown again.
      if (row.input) row.input.value = "";
      const name = row.name.trim();
      if (!name && !row.value) continue;
      if (withLogin && !row.value && !row.hasValue) continue;
      headers.push(row.value ? { name, value: row.value } : { name });
    }
    return headers;
  }

  function submit(): void {
    setLocalError("");
    const typed = address().trim();
    const changed = props.address !== null && typed !== props.address ? { address: typed } : {};
    if (props.address !== null && !typed) {
      setLocalError("Enter the server's address.");
      return;
    }
    if (form() === "open") {
      props.onSubmit({ form: "open", ...changed });
      return;
    }
    const read = readRows();
    const problem = checkHeaderRows(read, form() === "login");
    if (problem) {
      setLocalError(problem);
      return;
    }
    if (form() === "headers") {
      props.onSubmit({ form: "headers", ...changed, headers: takeHeaders(read, false) });
      return;
    }
    const headers = takeHeaders(read, true);
    const secret = secretInput?.value ?? "";
    if (secretInput) secretInput.value = "";
    const id = clientId().trim();
    const server = provider().trim();
    const pinned = scopes().trim();
    props.onSubmit({
      form: "login",
      ...changed,
      ...(headers.length ? { headers } : {}),
      ...(id ? { clientId: id } : {}),
      ...(secret ? { clientSecret: secret } : {}),
      ...(server ? { authorizationServer: server } : {}),
      ...(pinned ? { scopes: pinned } : {}),
    });
  }

  // One set of header rows for both methods that send headers: switching keeps what was typed.
  const headerLegend = () =>
    form() === "login"
      ? "Headers in front of the sign-in (optional)"
      : "Headers Bastion sends on every request";
  const headerNote = () =>
    form() === "login"
      ? "For a server behind an access proxy: these headers go with every request to the server's own address, never to another one. Values are stored encrypted on this computer and never shown again."
      : "Values are stored encrypted on this computer and never shown again. For an access key in Authorization, a value without a scheme is sent as Bearer.";
  const headerRows = (
    <fieldset class="direct-add-headers" hidden={form() === "open"}>
      <legend>{headerLegend()}</legend>
      <For each={rows()}>
        {(row, index) => (
          <div class="direct-add-header-row">
            <label>
              <span>Name</span>
              <input
                type="text"
                autocomplete="off"
                spellcheck={false}
                aria-label={`Header ${index() + 1} name`}
                placeholder="X-API-Key"
                value={nameOf(row)}
                disabled={props.busy || props.storageBlocked}
                onInput={(event) => rename(row.id, event.currentTarget.value)}
              />
            </label>
            <label>
              <span>Value</span>
              <input
                ref={(input) => valueInputs.set(row.id, input)}
                type="password"
                autocomplete="off"
                spellcheck={false}
                aria-label={`Header ${index() + 1} value`}
                placeholder={row.hasValue ? "Saved; leave empty to keep" : ""}
                disabled={props.busy || props.storageBlocked}
              />
            </label>
            <Show when={rows().length > 1}>
              <button
                type="button"
                class="initial-setup-secondary"
                aria-label={`Remove header ${index() + 1}`}
                disabled={props.busy}
                onClick={() => {
                  valueInputs.delete(row.id);
                  setRows(rows().filter((other) => other.id !== row.id));
                }}
              >
                Remove
              </button>
            </Show>
          </div>
        )}
      </For>
      <button
        type="button"
        class="initial-setup-secondary"
        disabled={props.busy || props.storageBlocked || rows().length >= 20}
        onClick={() => setRows([...rows(), { id: nextId++, name: "", hasValue: false }])}
      >
        Add header
      </button>
      <small class="connections-note">{headerNote()}</small>
      <StorageWarning blocked={props.storageBlocked} />
    </fieldset>
  );

  return (
    <Show when={!props.useKey} fallback={props.keyForm}>
      <form
        class="direct-add-method"
        aria-label="How this server connects"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Show when={props.explanation}>
          {(explanation) => <p class="direct-add-explanation">{explanation()}</p>}
        </Show>
        <Show when={props.address !== null}>
          <label class="direct-add-address">
            <span>Address</span>
            <input
              type="text"
              autocomplete="off"
              spellcheck={false}
              aria-label="Server address"
              value={address()}
              disabled={props.busy}
              onInput={(event) => setAddress(event.currentTarget.value)}
            />
          </label>
        </Show>
        <fieldset class="direct-add-method-choice">
          <legend>How this server connects</legend>
          <For each={["open", "headers", "login"] as DirectConfigForm[]}>
            {(option) => (
              <label>
                <input
                  type="radio"
                  name="direct-method"
                  value={option}
                  checked={form() === option}
                  disabled={props.busy}
                  onChange={() => {
                    setLocalError("");
                    if (option === "login") dropUntouchedAuthorization();
                    if (option === "headers") restoreDroppedAuthorization();
                    setForm(option);
                  }}
                />
                <span>{METHOD_LABELS[option]}</span>
              </label>
            )}
          </For>
        </fieldset>

        <Show when={form() === "open"}>
          <p class="connections-note">
            Anyone who can reach this server can use it. Bastion lists its tools before you save.
          </p>
        </Show>

        <Show when={form() === "login"}>
          <fieldset class="direct-add-login">
            <legend>Your app at the service</legend>
            <label>
              <span>Client ID</span>
              <input
                type="text"
                autocomplete="off"
                spellcheck={false}
                aria-label="Client ID"
                value={clientId()}
                disabled={props.busy}
                onInput={(event) => setClientId(event.currentTarget.value)}
              />
            </label>
            <label>
              <span>{props.secretRequired ? "Client secret" : "Client secret (optional)"}</span>
              <input
                ref={secretInput}
                type="password"
                autocomplete="off"
                spellcheck={false}
                aria-label="Client secret"
                placeholder={props.config?.hasClientSecret ? "Saved; leave empty to keep" : ""}
                disabled={props.busy || props.storageBlocked}
              />
            </label>
            <Show when={props.sharedApp}>
              <small class="connections-note" data-testid="direct-add-shared-app">
                Other connections that use this app keep their own copy; update them too.
              </small>
            </Show>
            <Show when={props.redirectUrl}>{(url) => <RedirectUrl url={url()} />}</Show>
            <small class="connections-note">
              Create an app on the service and register the redirect URL above exactly. Leave the
              Client ID empty to let Bastion register itself, if the service allows it. The secret
              is stored encrypted on this computer and never shown again.
            </small>
            <StorageWarning blocked={props.storageBlocked} />
            <label>
              <span>Provider address (optional)</span>
              <input
                type="url"
                autocomplete="off"
                spellcheck={false}
                aria-label="Provider address"
                placeholder="https://login.example.com"
                value={provider()}
                disabled={props.busy}
                onInput={(event) => setProvider(event.currentTarget.value)}
              />
            </label>
            <label>
              <span>Scopes (optional)</span>
              <input
                type="text"
                autocomplete="off"
                spellcheck={false}
                aria-label="Scopes"
                placeholder="read write"
                value={scopes()}
                disabled={props.busy}
                onInput={(event) => setScopes(event.currentTarget.value)}
              />
            </label>
            <small class="connections-note">
              Enter the provider's issuer or the address of its metadata when the server does not
              name one. Scopes, separated by spaces, are the only ones Bastion asks for; leave them
              empty to ask for what the server suggests.
            </small>
          </fieldset>
        </Show>

        {headerRows}

        <Show when={localError()}>
          <p class="initial-setup-error" role="alert">
            {localError()}
          </p>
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
          <Show when={props.canUseKey}>
            <button
              type="button"
              class="initial-setup-secondary"
              disabled={props.busy}
              onClick={props.onKey}
            >
              I have an access key
            </button>
          </Show>
          <button
            type="submit"
            class="initial-setup-save"
            disabled={props.busy || (form() === "headers" && props.storageBlocked)}
          >
            {props.busy ? "Checking…" : "Continue"}
          </button>
        </div>
      </form>
    </Show>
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
  /** A risky item (catalog) is connected only once the person ticks its risk. */
  riskAccepted: boolean;
  onRiskAccepted: (accepted: boolean) => void;
  /** Saving changes to an existing connection. */
  editing: boolean;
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
              <dd>
                {AUTH_LABELS[direct().auth] ?? direct().auth}
                <Show when={direct().headers?.length}> ({direct().headers?.join(", ")})</Show>
              </dd>
              <Show when={direct().authorizationServer}>
                {(provider) => (
                  <>
                    <dt>Provider</dt>
                    <dd>
                      <code>{provider()}</code>
                    </dd>
                  </>
                )}
              </Show>
              <Show when={direct().scopes}>
                {(scopes) => (
                  <>
                    <dt>Scopes</dt>
                    <dd>
                      <code>{scopes()}</code>
                    </dd>
                  </>
                )}
              </Show>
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
      <Show when={props.item.risk}>
        {(risk) => (
          <label class="connection-risk direct-add-risk">
            <input
              type="checkbox"
              aria-label="I accept this risk"
              checked={props.riskAccepted}
              disabled={props.busy}
              onChange={(event) => props.onRiskAccepted(event.currentTarget.checked)}
            />
            <span>{risk()} I accept this risk.</span>
          </label>
        )}
      </Show>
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
          disabled={props.busy || (Boolean(props.item.risk) && !props.riskAccepted)}
          onClick={props.onConnect}
        >
          {props.busy
            ? props.editing
              ? "Saving…"
              : "Connecting…"
            : props.editing
              ? "Save changes"
              : "Connect"}
        </button>
      </div>
    </section>
  );
}
