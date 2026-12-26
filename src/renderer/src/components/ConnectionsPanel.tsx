import {
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { connectionLabel, directAddress, PROGRAM_LABELS } from "../../../shared/connections";
import type {
  AgentStatus,
  ConnectionPreview,
  ConnectionPreviewItem,
  ConnectionSetupSnapshot,
  ConnectionState,
  ConnectionTool,
  DirectAddSnapshot,
  McpConnection,
  OriginEntry,
  OriginPlugin,
  OriginSearch,
  OriginSummary,
  OriginsSnapshot,
} from "../../../shared/ipc";
import { DirectAddDialog } from "./DirectAddDialog";

interface ConnectionsPanelProps {
  agentStatus: AgentStatus;
  connections: McpConnection[];
  setup: ConnectionSetupSnapshot | null;
  /**
   * The current connection preview, from the screen or the assistant (connection-preview events).
   * When omitted, the assistant's snapshot carries it.
   */
  preview?: ConnectionPreview | null;
  onConnectionsChange: (connections: McpConnection[]) => void;
  onSetupChange: (setup: ConnectionSetupSnapshot | null) => void;
  /** The add-a-server flow in progress; direct-add events keep it current. */
  directFlow: DirectAddSnapshot | null;
  onDirectFlowChange: (flow: DirectAddSnapshot | null) => void;
  /**
   * A catalog entry the setup assistant asked to open (catalog-open): the add dialog opens on
   * its details. Cleared through onCatalogEntryChange once the dialog closes.
   */
  catalogEntry?: string | null;
  onCatalogEntryChange?: (entryId: string | null) => void;
  onClose: () => void;
}

// No access control yet: every agent can call every linked tool, so writing tools are only labeled.
const WRITE_TOOLS_NOTE = "Every agent can call these tools, including the ones that write.";

const TOOL_LIST_LIMIT = 30;

/** A window focus reads the origins again at most this often. */
export const ORIGINS_FOCUS_MS = 15_000;

function toolList(tools: readonly ConnectionTool[]): string {
  const names = tools
    .slice(0, TOOL_LIST_LIMIT)
    .map((tool) => (tool.writes ? `${tool.name} (writes)` : tool.name))
    .join(", ");
  const more = tools.length - TOOL_LIST_LIMIT;
  return more > 0 ? `${names} and ${more} more` : names;
}

function originLabel(
  server: string,
  app: { name: string } | null | undefined,
  plugin?: OriginPlugin | null,
  origin = "Codex",
): string {
  const base = app ? `${origin} · ${server} · only ${app.name}` : `${origin} · ${server}`;
  return plugin ? `${base} · plugin ${plugin.name}` : base;
}

/** Whether a Codex origin entry is already linked (the list may be older than the links). */
function isEntryLinked(entry: OriginEntry, connections: readonly McpConnection[]): boolean {
  return connections.some(
    (connection) =>
      connection.origin === "codex" &&
      connection.reference.kind === "origin-app-server" &&
      connection.reference.server === entry.server &&
      (connection.reference.app?.id ?? null) === (entry.app?.id ?? null),
  );
}

function hasWriteTools(tools: readonly ConnectionTool[]): boolean {
  return tools.some((tool) => tool.writes);
}

function testArguments(args: Record<string, unknown>): string {
  return Object.keys(args).length ? JSON.stringify(args) : "None";
}

function toolCount(tools: readonly ConnectionTool[]): string {
  const writes = tools.filter((tool) => tool.writes).length;
  const count = `${tools.length} tool${tools.length === 1 ? "" : "s"}`;
  return writes ? `${count} (${writes} write${writes === 1 ? "" : "s"})` : count;
}

const NO_TEST_READ = "No read-only tool without required inputs; ask the assistant to pick one.";

function testReadLabel(item: ConnectionPreviewItem): string {
  if (!item.testRead) return "None";
  const picked = item.testReadSource === "bastion" ? " · picked by Bastion" : "";
  return `${item.testRead.tool} ${testArguments(item.testRead.arguments)}${picked}`;
}

/** The test reads Bastion tries after the first one fails with a tool error. */
function fallbackLabel(item: ConnectionPreviewItem): string {
  return (item.testCandidates ?? [])
    .slice(1)
    .map((candidate) => candidate.tool)
    .join(", ");
}

function itemHint(item: ConnectionPreviewItem): string {
  if (item.needsSignIn) return `Needs sign-in at ${item.originLabel ?? "origin"}`;
  if (!item.testRead) return `No test read: it will be saved as Unavailable. ${NO_TEST_READ}`;
  return "Ready to test";
}

const STATE_LABELS: Record<ConnectionState, string> = {
  testing: "Testing…",
  available: "Available",
  "needs-origin-auth": "Needs sign-in at origin",
  "needs-connect": "Needs to connect",
  unavailable: "Unavailable",
};

/** The state a connection shows; a changed origin has its own label, next to Review. */
function stateLabel(connection: McpConnection): string {
  if (connection.failure === "origin-changed") return "Origin changed";
  return STATE_LABELS[connection.state];
}

function stateClass(connection: McpConnection): string {
  const base = `connection-state connection-state-${connection.state}`;
  return connection.failure === "origin-changed" ? `${base} connection-state-origin-changed` : base;
}

export function ConnectionsPanel(props: ConnectionsPanelProps) {
  const [error, setError] = createSignal("");
  const [starting, setStarting] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal("");
  // The connections the user just saved, looked up live so the note follows their test reads.
  // listed: saved one after another by the add dialog (a catalog queue), named in the note.
  const [savedBatch, setSavedBatch] = createSignal<SavedBatch | null>(null);
  // The connections a catalog queue saved so far, while the add dialog goes on.
  let queueSaved: string[] = [];
  // Preview items the user checked or unchecked, per proposal; the others follow defaultSelected.
  const [choices, setChoices] = createSignal<Map<string, boolean>>(new Map());
  const [dismissedProposal, setDismissedProposal] = createSignal<string | null>(null);
  const [retesting, setRetesting] = createSignal<string | null>(null);
  const [reviewing, setReviewing] = createSignal<string | null>(null);
  // The add dialog is open before any flow exists (while the person types the address).
  const [adding, setAdding] = createSignal(false);
  const [reconnecting, setReconnecting] = createSignal<string | null>(null);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [confirmRemove, setConfirmRemove] = createSignal<string | null>(null);
  const [removing, setRemoving] = createSignal(false);
  const [removedNote, setRemovedNote] = createSignal("");
  const [origins, setOrigins] = createSignal<OriginsSnapshot | null>(null);
  const [originsError, setOriginsError] = createSignal("");
  const [discovering, setDiscovering] = createSignal(false);
  const [searched, setSearched] = createSignal<OriginSearch[] | null>(null);
  // The origin entry (or "all:<origin>") being turned into a preview or a direct flow.
  const [linking, setLinking] = createSignal<string | null>(null);
  // A preview the screen opened, until the shared preview (connection-preview) reports it.
  const [screenPreview, setScreenPreview] = createSignal<ConnectionPreview | null>(null);
  const directOpen = () => adding() || props.directFlow !== null;
  // The assistant opened a catalog entry: the add dialog shows it, over the chat.
  createEffect(
    on(
      () => props.catalogEntry,
      (entryId) => {
        if (!entryId) return;
        setError("");
        setSavedBatch(null);
        setRemovedNote("");
        if (!adding()) queueSaved = [];
        setAdding(true);
      },
    ),
  );
  const codexConnections = createMemo(() =>
    props.connections.filter((connection) => connection.origin !== "direct"),
  );
  const directConnections = createMemo(() =>
    props.connections.filter((connection) => connection.origin === "direct"),
  );
  /** Names two or more direct connections share: their rows add the host to tell them apart. */
  const sharedNames = createMemo(() => {
    const seen = new Set<string>();
    const shared = new Set<string>();
    for (const connection of directConnections()) {
      if (seen.has(connection.name)) shared.add(connection.name);
      seen.add(connection.name);
    }
    return shared;
  });

  const codexBlocker = createMemo(() => {
    const codex = props.agentStatus.providers?.find((provider) => provider.id === "codex");
    if (codex?.state === "available") return null;
    return codex?.message
      ? `Configure needs Codex: ${codex.message}`
      : "Configure needs Codex installed and signed in.";
  });
  const chatOpen = () => props.setup?.open === true;
  const savedConnections = createMemo(() => {
    const batch = savedBatch();
    if (!batch) return null;
    const connections = batch.ids
      .map((id) => props.connections.find((candidate) => candidate.id === id))
      .filter((connection): connection is McpConnection => Boolean(connection));
    return connections.length
      ? { single: batch.single, connections, ...(batch.listed ? { listed: true } : {}) }
      : null;
  });
  const sharedPreview = () =>
    props.preview !== undefined ? props.preview : (props.setup?.preview ?? null);
  // The current proposal is always shown; only the one the user cancelled or saved is hidden, and
  // any newer proposal replaces it. It does not need the assistant's chat.
  const preview = () => {
    const current = sharedPreview() ?? screenPreview();
    return current && current.proposalId !== dismissedProposal() ? current : null;
  };
  createEffect(
    on(
      () => sharedPreview()?.proposalId,
      (proposalId) => {
        // A newer proposal (from the assistant, say) replaced the one the screen opened.
        if (proposalId && proposalId !== screenPreview()?.proposalId) setScreenPreview(null);
      },
    ),
  );
  const pluginOf = (connection: McpConnection): OriginPlugin | null => {
    if (connection.reference.kind !== "origin-app-server") return null;
    const codex = origins()?.origins.find((origin) => origin.originId === connection.origin);
    return codex?.plugins[connection.reference.server] ?? null;
  };
  const programLabel = (originId: string): string | undefined =>
    origins()?.origins.find((origin) => origin.originId === originId)?.label;
  const offered = (origin: OriginSummary): OriginEntry[] =>
    origin.kind === "codex"
      ? origin.entries.filter((entry) => !isEntryLinked(entry, props.connections))
      : origin.entries;
  let previewCard: HTMLElement | undefined;
  createEffect(
    on(
      () => preview()?.proposalId,
      (proposalId) => {
        if (!proposalId) return;
        setSaveError("");
        setChoices(new Map<string, boolean>());
        // A long chat can push the card below the fold; bring each new one into view.
        queueMicrotask(() => previewCard?.scrollIntoView?.({ block: "nearest" }));
      },
    ),
  );

  // One origins read at a time; a focus reads them again at most every ORIGINS_FOCUS_MS.
  let originsLoading: Promise<void> | null = null;
  let originsLoadedAt = 0;
  let originsAgain = false;
  function loadOrigins(): Promise<void> {
    if (originsLoading) {
      // Something changed while a read runs (a link saved): read once more after it.
      originsAgain = true;
      return originsLoading;
    }
    originsLoadedAt = Date.now();
    originsLoading = (async () => {
      try {
        setOrigins(await window.openbot.connections.listOrigins());
        setOriginsError("");
      } catch (cause) {
        setOriginsError(errorMessage(cause, "Bastion could not look at the origins."));
      } finally {
        originsLoading = null;
        if (originsAgain) {
          originsAgain = false;
          void loadOrigins();
        }
      }
    })();
    return originsLoading;
  }

  onMount(() => {
    window.openbot.connections
      .list()
      .then((connections) => {
        props.onConnectionsChange(connections);
        linkBaseline = linkKey();
      })
      .catch((cause) => setError(errorMessage(cause, "Bastion could not load connections.")));
    void loadOrigins();
    // Origins change outside Bastion (a sign-in at Codex, a new server): read them again on focus,
    // but not on every switch between windows (each read lists every Codex server).
    const refresh = () => {
      if (originsLoading || Date.now() - originsLoadedAt < ORIGINS_FOCUS_MS) return;
      void loadOrigins();
    };
    window.addEventListener("focus", refresh);
    onCleanup(() => window.removeEventListener("focus", refresh));
  });

  // A link saved or removed changes what the origins still offer and how many are linked. The
  // first list load is the baseline: the origins read at mount already know those links.
  const linkKey = () =>
    props.connections
      .filter((connection) => connection.origin !== "direct")
      .map((connection) => connection.id)
      .sort()
      .join(" ");
  let linkBaseline: string | null = null;
  createEffect(
    on(linkKey, (key) => {
      if (linkBaseline === null || key === linkBaseline) return;
      linkBaseline = key;
      void loadOrigins();
    }),
  );

  // The assistant saved a new origin (find_origin): its card appears without another search.
  createEffect(
    on(
      () => props.setup?.originsRevision ?? 0,
      (revision, previous) => {
        if (previous === undefined || revision === previous) return;
        void loadOrigins();
      },
    ),
  );

  /** "Look in other programs": the programs that declare MCP servers join the origins. */
  async function discover(): Promise<void> {
    if (discovering()) return;
    setDiscovering(true);
    setError("");
    try {
      const result = await window.openbot.connections.discoverOrigins();
      setOrigins(result.snapshot);
      setOriginsError("");
      setSearched(result.searched);
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not look in other programs."));
    } finally {
      setDiscovering(false);
    }
  }

  /** Opens a preview for one entry, or for every entry of an origin ("Link all"). */
  async function link(origin: OriginSummary, entry?: OriginEntry): Promise<void> {
    if (linking()) return;
    setLinking(entry ? entry.key : `all:${origin.originId}`);
    setError("");
    setSavedBatch(null);
    setRemovedNote("");
    try {
      const opened = await window.openbot.connections.previewOrigin(
        origin.originId,
        entry ? [entry.key] : undefined,
      );
      setScreenPreview(opened);
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not prepare this link."));
    } finally {
      setLinking(null);
    }
  }

  /** Opens the add dialog prefilled with the address the origin declares for the entry. */
  async function setUpDirectly(origin: OriginSummary, entry: OriginEntry): Promise<void> {
    if (linking()) return;
    setLinking(entry.key);
    setError("");
    setSavedBatch(null);
    setRemovedNote("");
    try {
      props.onDirectFlowChange(
        await window.openbot.connections.directFromOrigin(origin.originId, entry.key),
      );
      setAdding(true);
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not open the add dialog."));
    } finally {
      setLinking(null);
    }
  }

  /** Drops the preview; nothing it held is saved. */
  function cancelPreview(proposalId: string): void {
    setDismissedProposal(proposalId);
    setScreenPreview(null);
    void Promise.resolve()
      .then(() => window.openbot.connections.cancelProposal(proposalId))
      .catch(() => undefined);
  }

  /** Step 1 for another program's entries: every command and address, before anything runs. */
  const commandReview = (current: ConnectionPreview): JSX.Element => (
    <section ref={previewCard} class="connection-preview" aria-label="Review commands">
      <h2>
        {current.reviewOf
          ? "Review the changed command"
          : `Review ${current.commands?.length === 1 ? "the command" : `${current.commands?.length ?? 0} commands`} before Bastion runs ${current.commands?.length === 1 ? "it" : "them"}`}
      </h2>
      <p class="connections-note">
        {current.reviewOf
          ? "The program changed what this connection runs. Bastion runs nothing until you continue."
          : "Bastion runs each command (or contacts each address) only after you continue, to list its tools. Nothing is saved until you save the preview."}
      </p>
      <ul class="connection-preview-items" aria-label="Commands to review">
        <For each={current.commands ?? []}>
          {(command) => (
            <li class="connection-preview-item">
              <strong>{command.name}</strong>
              <code class="connection-command">{command.command}</code>
              <small>
                {command.transport === "stdio" ? "Command" : "Address"} from {command.source}
                {command.plugin ? ` · plugin ${command.plugin.name}` : ""}
                {command.scope ? ` · project ${command.scope}` : ""}
              </small>
              <Show when={command.cwd}>{(cwd) => <small>Runs in {cwd()}</small>}</Show>
            </li>
          )}
        </For>
      </ul>
      <Show when={current.rejected.length}>
        <div class="connection-preview-rejected">
          <p>Not included:</p>
          <ul>
            <For each={current.rejected}>
              {(item) => (
                <li>
                  {item.name}: {item.reason}
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
      <Show when={saveError()}>
        <p class="initial-setup-error" role="alert">
          {saveError()}
        </p>
      </Show>
      <div class="initial-setup-actions">
        <button
          type="button"
          class="initial-setup-secondary"
          onClick={() => cancelPreview(current.proposalId)}
        >
          Cancel
        </button>
        <button
          type="button"
          class="initial-setup-save"
          disabled={saving()}
          onClick={() => void confirmCommands(current)}
        >
          {saving()
            ? current.reviewOf
              ? "Testing…"
              : "Starting…"
            : current.reviewOf
              ? "Run it and retest"
              : "Run and list tools"}
        </button>
      </div>
    </section>
  );

  /** The person reviewed the commands: Bastion starts them and shows the preview to save. */
  async function confirmCommands(current: ConnectionPreview): Promise<void> {
    if (saving()) return;
    setSaving(true);
    setSaveError("");
    try {
      const next = await window.openbot.connections.confirmCommands(current.proposalId);
      if (next) setScreenPreview(next);
      else {
        setDismissedProposal(current.proposalId);
        setScreenPreview(null);
      }
    } catch (cause) {
      // The review is dropped on both sides: Bastion keeps nothing the screen no longer shows.
      cancelPreview(current.proposalId);
      setError(errorMessage(cause, "Bastion could not start these commands."));
    } finally {
      setSaving(false);
    }
  }

  const previewSection = (): JSX.Element => (
    <Show when={preview()}>
      {(current) => (
        <Show when={current().phase !== "review-commands"} fallback={commandReview(current())}>
          <section ref={previewCard} class="connection-preview" aria-label="Connection preview">
            <Show
              when={current().items.length === 1 ? current().items[0] : null}
              fallback={
                <>
                  <h2>
                    {current().items.length} connections from{" "}
                    {current().items[0]?.originLabel ?? "Codex"}
                  </h2>
                  <p class="connections-note">How Bastion reaches them: {current().via}</p>
                  <ul class="connection-preview-items">
                    <For each={current().items}>
                      {(item) => (
                        <li class="connection-preview-item">
                          <label>
                            <input
                              type="checkbox"
                              checked={isChecked(item)}
                              disabled={saving()}
                              onChange={(event) =>
                                toggleItem(item.itemId, event.currentTarget.checked)
                              }
                            />
                            <strong>{item.name}</strong>
                          </label>
                          <Show when={item.risk}>
                            {(risk) => (
                              <small class="connection-risk">
                                Risky: {risk()}. Unchecked by default.
                              </small>
                            )}
                          </Show>
                          <small>
                            Origin:{" "}
                            {originLabel(item.server, item.app, item.plugin, item.originLabel)}
                          </small>
                          <small>Test read: {testReadLabel(item)}</small>
                          <Show when={fallbackLabel(item)}>
                            {(fallbacks) => <small>If it fails, then: {fallbacks()}</small>}
                          </Show>
                          <small class="connection-tools">Tools: {toolCount(item.tools)}</small>
                          <small class="connection-reason">{itemHint(item)}</small>
                        </li>
                      )}
                    </For>
                  </ul>
                  <Show when={current().items.some((item) => hasWriteTools(item.tools))}>
                    <small class="connection-tools-note">{WRITE_TOOLS_NOTE}</small>
                  </Show>
                </>
              }
            >
              {(item) => (
                <>
                  <h2>{item().name}</h2>
                  <Show when={item().risk}>
                    {(risk) => (
                      <p class="connection-risk" role="note">
                        Risky: {risk()}. Check it before you save.
                      </p>
                    )}
                  </Show>
                  <dl>
                    <dt>Origin</dt>
                    <dd>
                      {originLabel(item().server, item().app, item().plugin, item().originLabel)}
                    </dd>
                    <dt>How Bastion reaches it</dt>
                    <dd>{current().via}</dd>
                    <dt>Test read</dt>
                    <dd>
                      {item().testRead?.tool ?? "None"}
                      <Show when={item().testReadSource === "bastion"}> (picked by Bastion)</Show>
                    </dd>
                    <Show when={fallbackLabel(item())}>
                      {(fallbacks) => (
                        <>
                          <dt>If it fails, then</dt>
                          <dd>{fallbacks()}</dd>
                        </>
                      )}
                    </Show>
                    <dt>Test arguments</dt>
                    <dd>
                      <code>{testArguments(item().testRead?.arguments ?? {})}</code>
                    </dd>
                    <dt>Tools</dt>
                    <dd>
                      {toolList(item().tools) || "None listed"}
                      <Show when={hasWriteTools(item().tools)}>
                        <small class="connection-tools-note">{WRITE_TOOLS_NOTE}</small>
                      </Show>
                    </dd>
                    <Show when={item().risk}>
                      {(risk) => (
                        <>
                          <dt>Risk</dt>
                          <dd class="connection-risk">{risk()}</dd>
                        </>
                      )}
                    </Show>
                    <Show when={item().needsSignIn || !item().testRead}>
                      <dt>Status</dt>
                      <dd>{itemHint(item())}</dd>
                    </Show>
                  </dl>
                </>
              )}
            </Show>
            <Show when={current().rejected.length}>
              <div class="connection-preview-rejected">
                <p>Not included:</p>
                <ul>
                  <For each={current().rejected}>
                    {(item) => (
                      <li>
                        {item.name}: {item.reason}
                      </li>
                    )}
                  </For>
                </ul>
              </div>
            </Show>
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
                onClick={() => cancelPreview(current().proposalId)}
              >
                Cancel
              </button>
              <button
                type="button"
                class="initial-setup-save"
                disabled={saving() || selectedItems().length === 0}
                onClick={() => void save()}
              >
                {saving()
                  ? "Saving…"
                  : current().items.length === 1
                    ? "Save"
                    : `Save ${selectedItems().length} connection${selectedItems().length === 1 ? "" : "s"}`}
              </button>
            </div>
          </section>
        </Show>
      )}
    </Show>
  );

  async function configure(): Promise<void> {
    if (starting() || codexBlocker()) return;
    setStarting(true);
    setError("");
    setSavedBatch(null);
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

  const isChecked = (item: ConnectionPreviewItem) =>
    choices().get(item.itemId) ?? item.defaultSelected;

  // A single proposal has no checkbox: Save saves its one item, risky or not.
  const selectedItems = () => {
    const items = preview()?.items ?? [];
    return items.length === 1 ? items : items.filter(isChecked);
  };

  function toggleItem(itemId: string, checked: boolean): void {
    const next = new Map(choices());
    next.set(itemId, checked);
    setChoices(next);
  }

  async function save(): Promise<void> {
    const current = preview();
    if (!current || saving()) return;
    const single = current.items.length === 1;
    const selected = selectedItems();
    if (!selected.length) return;
    setSaving(true);
    setSaveError("");
    setSavedBatch(null);
    try {
      const saved = single
        ? await window.openbot.connections.confirmProposal(current.proposalId)
        : await window.openbot.connections.confirmProposal(
            current.proposalId,
            selected.map((item) => item.itemId),
          );
      setSavedBatch({ ids: saved.map((connection) => connection.id), single });
      setDismissedProposal(current.proposalId);
      setScreenPreview(null);
      // Test reads land through connections-changed; merge what Save returned meanwhile.
      const byId = new Map(props.connections.map((connection) => [connection.id, connection]));
      for (const connection of saved) {
        const known = byId.get(connection.id);
        // A test result that already arrived is newer than the "testing" record Save returned.
        if (!known || known.state === "testing" || connection.state !== "testing") {
          byId.set(connection.id, connection);
        }
      }
      props.onConnectionsChange([...byId.values()]);
      void loadOrigins();
    } catch (cause) {
      setSaveError(errorMessage(cause, "Bastion could not save this connection."));
    } finally {
      setSaving(false);
    }
  }

  /** Opens command review again for a linked program entry its origin changed. */
  async function review(connectionId: string): Promise<void> {
    if (reviewing()) return;
    setReviewing(connectionId);
    setError("");
    setSavedBatch(null);
    try {
      setScreenPreview(await window.openbot.connections.reviewOrigin(connectionId));
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not open this review."));
    } finally {
      setReviewing(null);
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

  /** Opens the add dialog. Direct connections do not need Codex. */
  function openAdd(): void {
    setError("");
    setSavedBatch(null);
    setRemovedNote("");
    queueSaved = [];
    setAdding(true);
  }

  function closeAdd(): void {
    setAdding(false);
    props.onCatalogEntryChange?.(null);
    // A queue cancelled part way: the servers it saved stay, and the note names them.
    if (queueSaved.length) setSavedBatch(queuedBatch(queueSaved));
    queueSaved = [];
  }

  function directSaved(connection: McpConnection, options?: { keepOpen?: boolean }): void {
    const ids = [...queueSaved.filter((id) => id !== connection.id), connection.id];
    // The dialog goes on with the next server of a catalog entry: it stays open meanwhile, and the
    // note names every server the queue saved.
    if (options?.keepOpen) {
      queueSaved = ids;
    } else {
      queueSaved = [];
      setAdding(false);
      props.onCatalogEntryChange?.(null);
    }
    setSavedBatch(queuedBatch(ids));
    const known = props.connections.find((candidate) => candidate.id === connection.id);
    // A test result that already arrived is newer than the "testing" record the save returned.
    if (known && known.state !== "testing" && connection.state === "testing") return;
    props.onConnectionsChange([
      ...props.connections.filter((candidate) => candidate.id !== connection.id),
      connection,
    ]);
  }

  async function reconnect(connectionId: string): Promise<void> {
    if (reconnecting()) return;
    setReconnecting(connectionId);
    setError("");
    setSavedBatch(null);
    setRemovedNote("");
    try {
      props.onDirectFlowChange(await window.openbot.connections.reconnect(connectionId));
      setAdding(true);
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not start connecting again."));
    } finally {
      setReconnecting(null);
    }
  }

  async function edit(connectionId: string): Promise<void> {
    if (editingId()) return;
    setEditingId(connectionId);
    setError("");
    setSavedBatch(null);
    setRemovedNote("");
    try {
      props.onDirectFlowChange(await window.openbot.connections.editDirect(connectionId));
      setAdding(true);
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not open this connection to edit."));
    } finally {
      setEditingId(null);
    }
  }

  async function remove(connection: McpConnection): Promise<void> {
    if (removing()) return;
    setRemoving(true);
    setError("");
    setSavedBatch(null);
    try {
      const result = await window.openbot.connections.remove(connection.id);
      setConfirmRemove(null);
      props.onConnectionsChange(
        props.connections.filter((candidate) => candidate.id !== connection.id),
      );
      setRemovedNote(
        result.revokeHint
          ? `Removed ${connection.name}. ${result.revokeHint}`
          : `Removed ${connection.name}.`,
      );
    } catch (cause) {
      setError(errorMessage(cause, "Bastion could not remove this connection."));
    } finally {
      setRemoving(false);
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
    const flow = props.directFlow;
    if (flow) {
      props.onDirectFlowChange(null);
      await window.openbot.connections.cancelDirect(flow.flowId).catch(() => undefined);
    }
    props.onClose();
  }

  return (
    <main class="initial-setup-screen">
      <section
        class="initial-setup connections-panel"
        role="dialog"
        aria-labelledby="connections-title"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">Bastion</p>
          <h1 id="connections-title">Connections</h1>
          <p class="initial-setup-intro">
            MCP servers already signed in on another app, available to every agent. Link them from
            their origin, which keeps the sign-in (Bastion stores only a link), or add a server
            directly by its address or command.
          </p>
          <Show when={!directOpen() && !chatOpen()}>
            <div class="connections-add-top">
              <button type="button" class="mac-permission-action" onClick={openAdd}>
                Add a connection
              </button>
            </div>
          </Show>
        </header>

        <Show
          when={!directOpen()}
          fallback={
            <DirectAddDialog
              flow={props.directFlow}
              onFlowChange={props.onDirectFlowChange}
              onClose={closeAdd}
              onSaved={directSaved}
              initialEntryId={props.catalogEntry ?? null}
            />
          }
        >
          <Show
            when={chatOpen()}
            fallback={
              <section class="connections-list" aria-label="Connections by group">
                {previewSection()}
                <h2 class="connections-group-title">Linked to Bastion</h2>
                <Show
                  when={codexConnections().length}
                  fallback={
                    <p class="connections-empty">
                      {props.connections.length
                        ? "Nothing linked from an origin yet."
                        : "No connections yet."}
                    </p>
                  }
                >
                  <ul aria-label="Linked to Bastion">
                    <For each={codexConnections()}>
                      {(connection) => (
                        <li class="connection-row">
                          <span class="connection-copy">
                            <strong>{connection.name}</strong>
                            <small>
                              Origin:{" "}
                              {connection.reference.kind === "origin-app-server"
                                ? originLabel(
                                    connection.reference.server,
                                    connection.reference.app,
                                    pluginOf(connection),
                                  )
                                : connection.reference.kind === "origin-definition"
                                  ? originLabel(
                                      connection.reference.server,
                                      null,
                                      connection.reference.plugin,
                                      programLabel(connection.reference.originId) ??
                                        PROGRAM_LABELS[connection.reference.program],
                                    )
                                  : connectionLabel(connection)}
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
                          <span class={stateClass(connection)}>{stateLabel(connection)}</span>
                          <Show
                            when={connection.failure === "origin-changed"}
                            fallback={
                              <button
                                type="button"
                                class="mac-permission-action"
                                aria-label={`Retest ${connection.name}`}
                                disabled={retesting() !== null}
                                onClick={() => void retest(connection.id)}
                              >
                                {retesting() === connection.id ? "Testing…" : "Retest"}
                              </button>
                            }
                          >
                            <button
                              type="button"
                              class="mac-permission-action"
                              aria-label={`Review ${connection.name}`}
                              disabled={reviewing() !== null}
                              onClick={() => void review(connection.id)}
                            >
                              {reviewing() === connection.id ? "Opening…" : "Review"}
                            </button>
                          </Show>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>

                <div class="connections-group-header">
                  <h2 class="connections-group-title">Available at origins</h2>
                  <button
                    type="button"
                    class="mac-permission-action"
                    disabled={discovering()}
                    onClick={() => void discover()}
                  >
                    {discovering() ? "Looking…" : "Look in other programs"}
                  </button>
                </div>
                <Show when={searched()}>
                  {(places) => (
                    <ul class="connection-searched" aria-label="Places Bastion looked">
                      <For each={places()}>
                        {(place) => (
                          <li>
                            <small>
                              {place.label}: {searchResult(place)} · {place.path}
                            </small>
                          </li>
                        )}
                      </For>
                    </ul>
                  )}
                </Show>
                <Show
                  when={origins()}
                  fallback={
                    <p class="connections-empty">{originsError() || "Looking at the origins…"}</p>
                  }
                >
                  {(snapshot) => (
                    <For each={snapshot().origins}>
                      {(origin) => (
                        <OriginCard
                          origin={origin}
                          entries={offered(origin)}
                          linking={linking()}
                          onLink={(entry) => void link(origin, entry)}
                          onLinkAll={() => void link(origin)}
                          onSetUpDirectly={(entry) => void setUpDirectly(origin, entry)}
                          onConfigure={codexBlocker() ? null : () => void configure()}
                        />
                      )}
                    </For>
                  )}
                </Show>

                <h2 class="connections-group-title">Configured directly in Bastion</h2>
                <Show
                  when={directConnections().length}
                  fallback={<p class="connections-empty">No servers added directly yet.</p>}
                >
                  <ul aria-label="Configured directly in Bastion">
                    <For each={directConnections()}>
                      {(connection) => (
                        <DirectRow
                          connection={connection}
                          sharedName={sharedNames().has(connection.name)}
                          retesting={retesting()}
                          reconnecting={reconnecting()}
                          editing={editingId()}
                          confirmingRemove={confirmRemove() === connection.id}
                          removing={removing()}
                          onRetest={() => void retest(connection.id)}
                          onReconnect={() => void reconnect(connection.id)}
                          onEdit={() => void edit(connection.id)}
                          onAskRemove={() => {
                            setRemovedNote("");
                            setConfirmRemove(connection.id);
                          }}
                          onKeep={() => setConfirmRemove(null)}
                          onRemove={() => void remove(connection)}
                        />
                      )}
                    </For>
                  </ul>
                </Show>
                <SavedNote saved={savedConnections()} />
                <Show when={removedNote()}>
                  <p class="connections-note" role="status">
                    {removedNote()}
                  </p>
                </Show>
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
                    Tell me which MCP you want to use, for example “use the documents MCP from
                    Codex”.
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

              {previewSection()}

              <SavedNote saved={savedConnections()} />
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
        </Show>

        <Show when={error()}>
          <p class="initial-setup-error" role="alert">
            {error()}
          </p>
        </Show>

        <Show when={!directOpen()}>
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
                  <button type="button" class="initial-setup-secondary" onClick={openAdd}>
                    Add a connection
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
              <button
                type="button"
                class="initial-setup-secondary"
                onClick={() => void closeChat()}
              >
                Back to connections
              </button>
            </Show>
          </div>
        </Show>
      </section>
    </main>
  );
}

function searchResult(place: OriginSearch): string {
  switch (place.result) {
    case "found":
      return place.servers === 1 ? "1 MCP server" : `${place.servers} MCP servers`;
    case "empty":
      return "no MCP servers";
    case "missing":
      return "not found";
    case "unreadable":
      return "could not be read";
  }
}

interface OriginCardProps {
  origin: OriginSummary;
  /** The entries still offered (already linked ones are left out). */
  entries: OriginEntry[];
  linking: string | null;
  onLink: (entry: OriginEntry) => void;
  onLinkAll: () => void;
  onSetUpDirectly: (entry: OriginEntry) => void;
  /** Opens the setup assistant (to choose a test read); null when it cannot open now. */
  onConfigure: (() => void) | null;
}

/** One origin app and the MCP servers it offers that Bastion has not linked yet. */
function OriginCard(props: OriginCardProps) {
  const isProgram = () => props.origin.kind === "program";
  const linkable = () => props.entries.filter((entry) => entry.action === "link");
  const status = () => {
    if (props.origin.status !== "ok") {
      return props.origin.reason ?? `${props.origin.label} cannot be read right now.`;
    }
    if (isProgram()) {
      const count = props.entries.length;
      const servers = count === 1 ? "1 MCP server" : `${count} MCP servers`;
      const linked = props.origin.linked ? ` · ${props.origin.linked} already linked` : "";
      return `${count ? servers : "No new MCP servers"} in ${props.origin.source ?? "its configuration"}${linked}`;
    }
    const count = linkable().length;
    const linked = props.origin.linked;
    const offered = count
      ? `${count} ready to link`
      : props.entries.length
        ? "Nothing ready to link"
        : "Nothing new to link";
    return linked ? `${offered} · ${linked} already linked` : offered;
  };
  return (
    <section class="connection-origin" aria-label={`Available at ${props.origin.label}`}>
      <div class="connection-origin-header">
        <span class="connection-copy">
          <strong>{props.origin.label}</strong>
          <small class={props.origin.status === "ok" ? undefined : "connection-reason"}>
            {status()}
          </small>
        </span>
        <Show when={props.origin.status === "ok" && linkable().length > 0}>
          <button
            type="button"
            class="mac-permission-action"
            aria-label={`Link all from ${props.origin.label}`}
            disabled={props.linking !== null}
            onClick={() => props.onLinkAll()}
          >
            {props.linking === `all:${props.origin.originId}` ? "Preparing…" : "Link all"}
          </button>
        </Show>
      </div>
      <Show when={props.entries.length}>
        <ul aria-label={`Offered by ${props.origin.label}`}>
          <For each={props.entries}>
            {(entry) => (
              <li class="connection-row">
                <span class="connection-copy">
                  <strong>{entry.name}</strong>
                  <small>
                    {isProgram()
                      ? `${props.origin.label}${entry.plugin ? ` · plugin ${entry.plugin.name}${entry.pluginDisabled ? " (turned off)" : ""}` : entry.scope ? ` · project ${entry.scope}` : ""}${entry.display ? ` · ${entry.display}` : ""}`
                      : originLabel(entry.server, entry.app, entry.plugin, props.origin.label)}
                  </small>
                  <Show when={entry.risk}>
                    {(risk) => (
                      <small class="connection-risk">
                        Risky: {risk()}. Unchecked by default in a preview.
                      </small>
                    )}
                  </Show>
                  <Show when={entry.action !== "link" && entry.reason}>
                    {(reason) => <small class="connection-reason">{reason()}</small>}
                  </Show>
                </span>
                <Show when={entry.action === "link"}>
                  <button
                    type="button"
                    class="mac-permission-action"
                    aria-label={`Link ${entry.name}`}
                    disabled={props.linking !== null}
                    onClick={() => props.onLink(entry)}
                  >
                    {props.linking === entry.key ? "Preparing…" : "Link"}
                  </button>
                </Show>
                <Show when={!isProgram() && entry.action === "explain" && props.onConfigure}>
                  {(configure) => (
                    <button
                      type="button"
                      class="mac-permission-action"
                      aria-label={`Configure ${entry.name}`}
                      disabled={props.linking !== null}
                      onClick={() => configure()()}
                    >
                      Configure
                    </button>
                  )}
                </Show>
                <Show when={isProgram() && entry.canSetUpDirectly}>
                  <button
                    type="button"
                    class="mac-permission-action"
                    aria-label={`Set up ${entry.name} directly`}
                    disabled={props.linking !== null}
                    onClick={() => props.onSetUpDirectly(entry)}
                  >
                    {props.linking === entry.key ? "Opening…" : "Set up directly"}
                  </button>
                </Show>
                <Show when={entry.action === "sign-in"}>
                  <span class="connection-state connection-state-needs-origin-auth">
                    Sign in at {props.origin.label}
                  </span>
                  <Show when={entry.canSetUpDirectly}>
                    <button
                      type="button"
                      class="mac-permission-action"
                      aria-label={`Set up ${entry.name} directly`}
                      disabled={props.linking !== null}
                      onClick={() => props.onSetUpDirectly(entry)}
                    >
                      {props.linking === entry.key ? "Opening…" : "Set up directly"}
                    </button>
                  </Show>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}

interface DirectRowProps {
  connection: McpConnection;
  /** Another direct connection has the same name: the host is added to it. */
  sharedName?: boolean;
  retesting: string | null;
  reconnecting: string | null;
  editing: string | null;
  confirmingRemove: boolean;
  removing: boolean;
  onRetest: () => void;
  onReconnect: () => void;
  onEdit: () => void;
  onAskRemove: () => void;
  onKeep: () => void;
  onRemove: () => void;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** A connection configured directly in Bastion: its address or command, state and actions. */
function DirectRow(props: DirectRowProps) {
  const name = () => {
    const reference = props.connection.reference;
    if (!props.sharedName || reference.kind !== "direct") return props.connection.name;
    const where = reference.transport === "stdio" ? reference.command : hostOf(reference.url);
    return where ? `${props.connection.name} (${where})` : props.connection.name;
  };
  const address = () =>
    props.connection.reference.kind === "direct" ? directAddress(props.connection.reference) : "";
  const needsConnect = () => props.connection.state === "needs-connect";
  const isAddress = () =>
    props.connection.reference.kind === "direct" &&
    props.connection.reference.transport !== "stdio";
  const access = () => {
    const reference = props.connection.reference;
    if (reference.kind !== "direct" || reference.transport === "stdio") return null;
    const parts: string[] = [];
    if (reference.headers?.length) parts.push(`Headers: ${reference.headers.join(", ")}`);
    const login = reference.login;
    if (login?.client === "own") parts.push(`Signs in with your app ${login.clientId}`);
    if (login?.authorizationServer) parts.push(`Provider: ${login.authorizationServer}`);
    if (login?.scopes) parts.push(`Scopes: ${login.scopes}`);
    return parts.length ? parts.join(" · ") : null;
  };
  return (
    <li class="connection-row direct-connection-row">
      <span class="connection-copy">
        <strong>{name()}</strong>
        <small class="direct-connection-address">
          <code>{address()}</code>
        </small>
        <Show when={access()}>
          {(text) => <small class="direct-connection-access">{text()}</small>}
        </Show>
        <Show when={props.connection.tools.length}>
          <small class="connection-tools">Tools: {toolList(props.connection.tools)}</small>
        </Show>
        <Show when={hasWriteTools(props.connection.tools)}>
          <small class="connection-tools-note">{WRITE_TOOLS_NOTE}</small>
        </Show>
        <Show when={props.connection.reason}>
          {(reason) => <small class="connection-reason">{reason()}</small>}
        </Show>
        <Show when={props.confirmingRemove}>
          <span class="direct-remove-confirm" role="alertdialog" aria-label={`Remove ${name()}?`}>
            <small>
              Remove {name()}? Bastion deletes its saved access from this computer. Agents stop
              using it.
            </small>
            <span class="direct-remove-actions">
              <button
                type="button"
                class="initial-setup-secondary"
                disabled={props.removing}
                onClick={props.onKeep}
              >
                Keep
              </button>
              <button
                type="button"
                class="mac-permission-action direct-remove-button"
                disabled={props.removing}
                onClick={props.onRemove}
              >
                {props.removing ? "Removing…" : "Remove"}
              </button>
            </span>
          </span>
        </Show>
      </span>
      <span class={`connection-state connection-state-${props.connection.state}`}>
        {STATE_LABELS[props.connection.state]}
      </span>
      <span class="direct-connection-actions">
        <button
          type="button"
          class="mac-permission-action"
          aria-label={`Retest ${name()}`}
          disabled={props.retesting !== null}
          onClick={props.onRetest}
        >
          {props.retesting === props.connection.id ? "Testing…" : "Retest"}
        </button>
        <button
          type="button"
          classList={{ "mac-permission-action": true, "direct-reconnect-needed": needsConnect() }}
          aria-label={`${needsConnect() ? "Connect again" : "Reconnect"} ${name()}`}
          disabled={props.reconnecting !== null}
          onClick={props.onReconnect}
        >
          {props.reconnecting === props.connection.id
            ? "Opening…"
            : needsConnect()
              ? "Connect again"
              : "Reconnect"}
        </button>
        <Show when={isAddress()}>
          <button
            type="button"
            class="mac-permission-action"
            aria-label={`Edit ${name()}`}
            disabled={props.editing !== null || props.reconnecting !== null}
            onClick={props.onEdit}
          >
            {props.editing === props.connection.id ? "Opening…" : "Edit"}
          </button>
        </Show>
        <button
          type="button"
          class="mac-permission-action"
          aria-label={`Remove ${name()}`}
          disabled={props.removing || props.confirmingRemove}
          onClick={props.onAskRemove}
        >
          Remove
        </button>
      </span>
    </li>
  );
}

interface SavedBatch {
  ids: string[];
  single: boolean;
  listed?: boolean;
}

/** The note for the add dialog's saves: one connection, or each one a catalog queue saved. */
function queuedBatch(ids: string[]): SavedBatch {
  return ids.length > 1 ? { ids, single: false, listed: true } : { ids, single: true };
}

/** "A", "A and B", "A, B and C". */
function listNames(names: string[]): string {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function SavedNote(props: {
  saved: { single: boolean; listed?: boolean; connections: McpConnection[] } | null;
}) {
  return (
    <Show when={props.saved}>
      {(saved) => (
        <Show
          when={saved().single ? saved().connections[0] : null}
          fallback={
            <BatchNote connections={saved().connections} listed={saved().listed === true} />
          }
        >
          {(connection) => <SingleNote connection={connection()} />}
        </Show>
      )}
    </Show>
  );
}

function SingleNote(props: { connection: McpConnection }) {
  const name = () => props.connection.name;
  return (
    <p class="connections-note" role="status">
      <Show
        when={props.connection.state !== "testing"}
        fallback={<>Saved {name()}. Testing the connection…</>}
      >
        <Show
          when={props.connection.state === "available"}
          fallback={
            <Show
              when={
                props.connection.failure !== "invalid-arguments" &&
                props.connection.failure !== "no-test-read"
              }
              fallback={
                <>
                  Saved {name()}, but the test read did not succeed. {props.connection.reason ?? ""}
                </>
              }
            >
              Saved {name()}, but the test read did not succeed:{" "}
              {STATE_LABELS[props.connection.state]}. {props.connection.reason ?? ""} Fix it at the
              origin, then use Retest.
            </Show>
          }
        >
          Saved {name()}. The test read succeeded and it is available to every agent. Agents with an
          open conversation may need a new or resumed conversation to see it.
        </Show>
      </Show>
    </p>
  );
}

function BatchNote(props: { connections: McpConnection[]; listed?: boolean }) {
  const count = (state: ConnectionState) =>
    props.connections.filter((connection) => connection.state === state).length;
  return (
    <p class="connections-note" role="status">
      <Show when={props.listed} fallback={<>{props.connections.length} saved: </>}>
        Saved {listNames(props.connections.map((connection) => connection.name))}.{" "}
      </Show>
      {count("available")} available, {count("needs-origin-auth")} need sign-in,{" "}
      {count("unavailable")} unavailable
      <Show when={count("testing")}>{(testing) => <>, {testing()} testing…</>}</Show>.
      <Show when={count("available")}>
        {" "}
        Agents with an open conversation may need a new or resumed conversation to see them.
      </Show>
    </p>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
