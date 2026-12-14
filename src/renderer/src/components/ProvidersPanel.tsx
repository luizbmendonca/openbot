import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { APP_NAME } from "../../../shared/branding";
import type {
  AgentProviderId,
  AgentProviderState,
  AgentProviderStatus,
  AgentStatus,
  DesktopPlatform,
} from "../../../shared/ipc";
import {
  AGENT_PROVIDER_IDS,
  AGENT_PROVIDERS,
  type AgentProviderDefinition,
  BETA_PROVIDER_NOTE,
  isLazyProvider,
  providerInstallCommand,
} from "../../../shared/providers";
import { errorMessage } from "../errors";
import {
  capabilitySummary,
  fallbackProviderState,
  providerAccountLabel,
} from "../provider-display";
import { MacPermissions } from "./MacPermissions";
import { BetaBadge, providerStatusLabel } from "./ProviderPicker";

interface ProvidersPanelProps {
  agentStatus: AgentStatus;
  /** The provider new agents start with. */
  preferredProvider: AgentProviderId | null;
  platform: DesktopPlatform;
  /** Saves the default provider for new agents. */
  onSetDefault: (provider: AgentProviderId) => Promise<void>;
  /** Checks a provider again, bypassing its retry cooldown. */
  onRetryProvider: (provider: AgentProviderId) => Promise<void>;
  onClose: () => void;
}

interface ProviderEntry {
  id: AgentProviderId;
  definition: AgentProviderDefinition;
  status: AgentProviderStatus | undefined;
  state: AgentProviderState;
}

/** Window focus re-checks the providers being connected at most this often. */
const FOCUS_CHECK_INTERVAL_MS = 5_000;

const COPY_FEEDBACK_MS = 1_400;

/**
 * Every agent provider: the connected ones, and the others with the exact steps to connect them.
 * Each section is a list of provider cards, so other kinds of provider can get their own section.
 */
export function ProvidersPanel(props: ProvidersPanelProps) {
  const [expanded, setExpanded] = createSignal<ReadonlySet<AgentProviderId>>(new Set());
  const [checking, setChecking] = createSignal<ReadonlySet<AgentProviderId>>(new Set());
  const [cardErrors, setCardErrors] = createSignal<Partial<Record<AgentProviderId, string>>>({});
  const [savingDefault, setSavingDefault] = createSignal<AgentProviderId | null>(null);
  const [copied, setCopied] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal("");
  const [error, setError] = createSignal("");
  let dialog: HTMLElement | undefined;
  let lastFocusCheck = 0;

  const entries = createMemo<ProviderEntry[]>(() =>
    AGENT_PROVIDER_IDS.map((id) => {
      const status = props.agentStatus.providers?.find((candidate) => candidate.id === id);
      return {
        id,
        definition: AGENT_PROVIDERS[id],
        status,
        state: status?.state ?? fallbackProviderState(props.agentStatus),
      };
    }),
  );
  // Ids, not entries, so a status update keeps each card (and its focus) in place.
  const connected = createMemo(() =>
    entries()
      .filter((entry) => entry.state === "available")
      .map((entry) => entry.id),
  );
  const notConnected = createMemo(() =>
    entries()
      .filter((entry) => entry.state !== "available")
      .map((entry) => entry.id),
  );
  const entryOf = (id: AgentProviderId) =>
    entries().find((entry) => entry.id === id) as ProviderEntry;
  const stateOf = (id: AgentProviderId) => entryOf(id).state;

  function toggle(id: AgentProviderId): void {
    const next = new Set(expanded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpanded(next);
  }

  async function check(id: AgentProviderId): Promise<void> {
    if (checking().has(id)) return;
    setChecking(new Set([...checking(), id]));
    setCardErrors((current) => ({ ...current, [id]: undefined }));
    setNotice("");
    try {
      await props.onRetryProvider(id);
      if (stateOf(id) === "available") {
        setNotice(`${AGENT_PROVIDERS[id].label} is connected.`);
        const next = new Set(expanded());
        next.delete(id);
        setExpanded(next);
      }
    } catch (cause) {
      setCardErrors((current) => ({
        ...current,
        [id]: errorMessage(cause, `${APP_NAME} could not check ${AGENT_PROVIDERS[id].label}.`),
      }));
    } finally {
      const next = new Set(checking());
      next.delete(id);
      setChecking(next);
    }
  }

  async function makeDefault(id: AgentProviderId): Promise<void> {
    if (savingDefault()) return;
    setSavingDefault(id);
    setError("");
    setNotice("");
    try {
      await props.onSetDefault(id);
      setNotice(`New agents will use ${AGENT_PROVIDERS[id].label}.`);
    } catch (cause) {
      setError(errorMessage(cause, `${APP_NAME} could not save your default provider.`));
    } finally {
      setSavingDefault(null);
    }
  }

  async function copy(key: string, text: string): Promise<void> {
    try {
      await writeClipboard(text);
      setCopied(key);
      window.setTimeout(() => {
        if (copied() === key) setCopied(null);
      }, COPY_FEEDBACK_MS);
    } catch (cause) {
      setError(errorMessage(cause, `${APP_NAME} could not copy the command.`));
    }
  }

  onMount(() => {
    dialog?.focus();
    // Back from a terminal: check the providers whose steps are open, once per focus burst.
    const handleFocus = () => {
      const now = Date.now();
      if (now - lastFocusCheck < FOCUS_CHECK_INTERVAL_MS) return;
      const targets = [...expanded()].filter(
        (id) => stateOf(id) !== "available" && stateOf(id) !== "checking" && !checking().has(id),
      );
      if (!targets.length) return;
      lastFocusCheck = now;
      for (const id of targets) void check(id);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onClose();
    };
    window.addEventListener("focus", handleFocus);
    window.addEventListener("keydown", handleKeyDown);
    onCleanup(() => {
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("keydown", handleKeyDown);
    });
  });

  const terminal = () => (props.platform === "win32" ? "PowerShell" : "Terminal");

  function ProviderCard(cardProps: { id: AgentProviderId }) {
    const id = cardProps.id;
    const entry = () => entryOf(id);
    const label = AGENT_PROVIDERS[id].label;
    const isConnected = () => entry().state === "available";
    const isDefault = () => props.preferredProvider === id;
    const open = () => !isConnected() && expanded().has(id);
    const busy = () => checking().has(id) || entry().state === "checking";
    const runtime = () => {
      const status = entry().status;
      return [
        entry().definition.runtimeLabel,
        status?.version ? `version ${status.version}` : null,
        status?.runtime ?? null,
      ]
        .filter(Boolean)
        .join(" · ");
    };
    const lazyNote = () =>
      entry().state === "not-started" && isLazyProvider(id)
        ? `${APP_NAME} checks ${label} when you choose it. Use Check again to check it now.`
        : null;
    const steps = () => {
      const definition = entry().definition;
      return [
        {
          key: `${id}-install`,
          title: `${entry().state === "outdated" ? "Update" : "Install"} ${definition.runtimeLabel} in ${terminal()}`,
          command: providerInstallCommand(id, props.platform),
          copyLabel: `Copy ${label} install command`,
          note: null as string | null,
        },
        {
          key: `${id}-sign-in`,
          title: definition.signInNote ? `Run it and sign in` : "Sign in",
          command: definition.signInCommand,
          copyLabel: `Copy ${label} sign-in command`,
          note: definition.signInNote ?? null,
        },
      ];
    };

    const checkButton = () => (
      <button
        type="button"
        class="provider-card-action"
        aria-label={`Check ${label} again`}
        disabled={busy()}
        onClick={() => void check(id)}
      >
        {busy() ? "Checking…" : "Check again"}
      </button>
    );

    return (
      <li
        class="provider-card"
        classList={{ "provider-card-default": isDefault() }}
        aria-labelledby={`provider-${id}-name`}
      >
        <div class="provider-card-main">
          <span class="provider-card-copy">
            <strong class="provider-card-name">
              <span id={`provider-${id}-name`}>{label}</span>
              <Show when={entry().definition.beta}>
                <BetaBadge />
              </Show>
            </strong>
            <Show when={entry().definition.beta}>
              <small class="provider-card-beta-note">{BETA_PROVIDER_NOTE}</small>
            </Show>
            <small>{runtime()}</small>
            <Show when={providerAccountLabel(entry().status)}>
              {(account) => <small>{account()}</small>}
            </Show>
            <small class="provider-card-capabilities">
              {capabilitySummary(entry().status?.capabilities ?? entry().definition.capabilities)}
            </small>
            <Show when={!isConnected() && entry().status?.message}>
              {(message) => <small class="provider-card-message">{message()}</small>}
            </Show>
            <Show when={lazyNote()}>
              {(note) => <small class="provider-card-message">{note()}</small>}
            </Show>
          </span>
          <span class={`provider-picker-status provider-picker-status-${entry().state}`}>
            <i aria-hidden="true" />
            {isConnected() ? "Connected" : providerStatusLabel(entry().state)}
          </span>
        </div>

        <div class="provider-card-actions">
          <Show
            when={isDefault()}
            fallback={
              <Show when={isConnected()}>
                <button
                  type="button"
                  class="provider-card-action"
                  aria-label={`Make ${label} the default for new agents`}
                  disabled={savingDefault() !== null}
                  onClick={() => void makeDefault(id)}
                >
                  {savingDefault() === id ? "Saving…" : "Make default"}
                </button>
              </Show>
            }
          >
            <span class="provider-default-marker">Default for new agents</span>
          </Show>
          <Show when={!isConnected()}>
            <button
              type="button"
              class="provider-card-action provider-card-connect"
              aria-expanded={open()}
              aria-controls={`provider-${id}-steps`}
              aria-label={open() ? `Hide steps to connect ${label}` : `Connect ${label}`}
              onClick={() => toggle(id)}
            >
              {open() ? "Hide steps" : "Connect"}
            </button>
            <Show when={!open()}>{checkButton()}</Show>
          </Show>
        </div>

        <Show when={open()}>
          <ol
            id={`provider-${id}-steps`}
            class="provider-connect-steps"
            aria-label={`Steps to connect ${label}`}
          >
            <For each={steps()}>
              {(step) => (
                <li class="provider-connect-step">
                  <span class="provider-connect-step-title">{step.title}</span>
                  <span class="provider-command">
                    <code>{step.command}</code>
                    <button
                      type="button"
                      class="provider-card-action"
                      aria-label={step.copyLabel}
                      onClick={() => void copy(step.key, step.command)}
                    >
                      {copied() === step.key ? "Copied" : "Copy"}
                    </button>
                  </span>
                  <Show when={step.note}>
                    {(note) => <small class="provider-connect-step-note">{note()}</small>}
                  </Show>
                </li>
              )}
            </For>
            <li class="provider-connect-step">
              <span class="provider-connect-step-title">Check the connection</span>
              <small class="provider-connect-step-note">
                {APP_NAME} checks again when you come back to this window.
              </small>
              <div>{checkButton()}</div>
            </li>
          </ol>
        </Show>

        <Show when={cardErrors()[id]}>
          {(message) => (
            <p class="initial-setup-error" role="alert">
              {message()}
            </p>
          )}
        </Show>
      </li>
    );
  }

  return (
    <main class="initial-setup-screen">
      <section
        ref={dialog}
        class="initial-setup providers-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="providers-title"
        aria-describedby="providers-description"
        tabIndex={-1}
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">{APP_NAME}</p>
          <h1 id="providers-title">Providers</h1>
          <p id="providers-description" class="initial-setup-intro">
            The AI providers your agents run on. {APP_NAME} uses each provider's own app on this
            computer and the account you signed in with there.
          </p>
        </header>

        <section class="providers-section" aria-labelledby="providers-connected-title">
          <h2 id="providers-connected-title">Connected</h2>
          <Show
            when={connected().length}
            fallback={
              <p class="connections-empty">No provider is connected yet. Connect one below.</p>
            }
          >
            <ul class="provider-card-list">
              <For each={connected()}>{(id) => <ProviderCard id={id} />}</For>
            </ul>
          </Show>
        </section>

        <section class="providers-section" aria-labelledby="providers-add-title">
          <h2 id="providers-add-title">Add a provider</h2>
          <Show
            when={notConnected().length}
            fallback={<p class="connections-empty">Every provider is connected.</p>}
          >
            <ul class="provider-card-list">
              <For each={notConnected()}>{(id) => <ProviderCard id={id} />}</For>
            </ul>
          </Show>
        </section>

        <Show when={props.platform === "darwin"}>
          <MacPermissions />
        </Show>

        <Show when={notice()}>
          <p class="connections-note" role="status">
            {notice()}
          </p>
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

async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const input = document.createElement("textarea");
  input.value = text;
  input.style.position = "fixed";
  input.style.opacity = "0";
  document.body.append(input);
  input.select();
  document.execCommand("copy");
  input.remove();
}
