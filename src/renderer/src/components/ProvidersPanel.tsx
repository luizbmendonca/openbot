import {
  children,
  createMemo,
  createSignal,
  For,
  type JSX,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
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
  providerInstallCommand,
  providerUpdateCommand,
} from "../../../shared/providers";
import { errorMessage } from "../errors";
import {
  capabilitySummary,
  fallbackProviderState,
  providerAccountLabel,
} from "../provider-display";
import { BastionMark } from "./BastionMark";
import { MacPermissions } from "./MacPermissions";
import { BetaBadge, providerStatusLabel } from "./ProviderBadges";

interface ProvidersPanelProps {
  agentStatus: AgentStatus;
  /** The provider new agents start with. */
  preferredProvider: AgentProviderId | null;
  platform: DesktopPlatform;
  /** Saves the default provider for new agents. */
  onSetDefault: (provider: AgentProviderId) => Promise<void>;
  /** Checks a provider again, bypassing its retry cooldown. */
  onRetryProvider: (provider: AgentProviderId) => Promise<void>;
  /**
   * "manage" is the Providers screen. "setup" is first-run setup: the person adds one or more
   * providers before starting, and `footer` holds its Continue button.
   */
  variant?: "manage" | "setup";
  /** Closes the Providers screen; Escape calls it too. Setup has no close. */
  onClose?: () => void;
  /** Replaces the Close button. */
  footer?: JSX.Element;
  /** While the owner of the panel saves, the cards take no action. */
  locked?: boolean;
}

/** Where a provider's card is listed. */
type ProviderSection = "connected" | "checking" | "not-checked" | "add";

interface ProviderEntry {
  id: AgentProviderId;
  definition: AgentProviderDefinition;
  status: AgentProviderStatus | undefined;
  state: AgentProviderState;
}

/** Window focus re-checks the providers being connected at most this often. */
const FOCUS_CHECK_INTERVAL_MS = 5_000;

const COPY_FEEDBACK_MS = 1_400;

function sectionOf(state: AgentProviderState): ProviderSection {
  if (state === "available") return "connected";
  // Bastion is checking these now, at start or because an agent uses one.
  if (state === "checking") return "checking";
  // Installed or not, Bastion has not looked at these yet: it checks them when an agent uses one.
  if (state === "not-started") return "not-checked";
  return "add";
}

/**
 * Every agent provider: the connected ones, the ones not checked yet this session, and the others
 * with the exact steps to connect them.
 * Each section is a list of provider cards, so other kinds of provider can get their own section.
 */
export function ProvidersPanel(props: ProvidersPanelProps) {
  const setup = () => props.variant === "setup";
  const footer = children(() => props.footer);
  const [expanded, setExpanded] = createSignal<ReadonlySet<AgentProviderId>>(new Set());
  const [checking, setChecking] = createSignal<ReadonlySet<AgentProviderId>>(new Set());
  const [cardErrors, setCardErrors] = createSignal<Partial<Record<AgentProviderId, string>>>({});
  const [savingDefault, setSavingDefault] = createSignal<AgentProviderId | null>(null);
  // While the person checks a provider, its card stays in the section it was in.
  const [heldSections, setHeldSections] = createSignal<
    Partial<Record<AgentProviderId, ProviderSection>>
  >({});
  const [copied, setCopied] = createSignal<string | null>(null);
  const [copyErrors, setCopyErrors] = createSignal<Record<string, string>>({});
  const [notice, setNotice] = createSignal("");
  const [error, setError] = createSignal("");
  let dialog: HTMLElement | undefined;
  /** When window focus last checked each provider. */
  const lastFocusChecks = new Map<AgentProviderId, number>();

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
  const sectionOfEntry = (entry: ProviderEntry): ProviderSection => {
    const held = heldSections()[entry.id];
    return held && entry.state === "checking" ? held : sectionOf(entry.state);
  };
  // Ids, not entries, so a status update keeps each card (and its focus) in place.
  const idsIn = (section: ProviderSection) =>
    createMemo(() =>
      entries()
        .filter((entry) => sectionOfEntry(entry) === section)
        .map((entry) => entry.id),
    );
  const connected = idsIn("connected");
  const checkingNow = idsIn("checking");
  const notChecked = idsIn("not-checked");
  const toAdd = idsIn("add");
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
    const section = sectionOf(stateOf(id));
    setHeldSections((current) => ({ ...current, [id]: section }));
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
      setHeldSections((current) => ({ ...current, [id]: undefined }));
    }
  }

  async function makeDefault(id: AgentProviderId): Promise<void> {
    if (savingDefault()) return;
    setSavingDefault(id);
    setError("");
    setNotice("");
    try {
      await props.onSetDefault(id);
      // Setup states the default in its own summary.
      if (!setup()) setNotice(`New agents will use ${AGENT_PROVIDERS[id].label}.`);
    } catch (cause) {
      setError(errorMessage(cause, `${APP_NAME} could not save your default provider.`));
    } finally {
      setSavingDefault(null);
    }
  }

  async function copy(key: string, text: string): Promise<void> {
    try {
      await writeClipboard(text);
      setCopyErrors((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      setCopied(key);
      window.setTimeout(() => {
        if (copied() === key) setCopied(null);
      }, COPY_FEEDBACK_MS);
    } catch {
      if (copied() === key) setCopied(null);
      setCopyErrors((current) => ({
        ...current,
        [key]: `${APP_NAME} could not copy the command. Select it and copy it yourself.`,
      }));
    }
  }

  onMount(() => {
    dialog?.focus();
    // Back from a terminal: check the providers whose steps are open, each once per focus burst.
    const handleFocus = () => {
      const now = Date.now();
      for (const id of expanded()) {
        if (stateOf(id) === "available" || stateOf(id) === "checking" || checking().has(id)) {
          continue;
        }
        if (now - (lastFocusChecks.get(id) ?? 0) < FOCUS_CHECK_INTERVAL_MS) continue;
        lastFocusChecks.set(id, now);
        void check(id);
      }
    };
    // Escape closes this panel only: caught first, it never reaches the window's other handlers
    // (the conversation's browser panel, the sidebar's menus).
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !props.onClose) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      props.onClose?.();
    };
    window.addEventListener("focus", handleFocus);
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    onCleanup(() => {
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    });
  });

  const terminal = () => (props.platform === "win32" ? "PowerShell" : "Terminal");

  function ProviderCard(cardProps: { id: AgentProviderId }) {
    const id = cardProps.id;
    const entry = () => entryOf(id);
    const label = AGENT_PROVIDERS[id].label;
    const isConnected = () => entry().state === "available";
    const notCheckedYet = () => sectionOfEntry(entry()) === "not-checked";
    const inChecking = () => sectionOfEntry(entry()) === "checking";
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
    const steps = () => {
      const definition = entry().definition;
      const outdated = entry().state === "outdated";
      return [
        {
          key: `${id}-install`,
          title: `${outdated ? "Update" : "Install"} ${definition.runtimeLabel} in ${terminal()}`,
          command: outdated
            ? providerUpdateCommand(id, props.platform)
            : providerInstallCommand(id, props.platform),
          copyLabel: `Copy ${label} ${outdated ? "update" : "install"} command`,
          note: null as string | null,
        },
        {
          key: `${id}-sign-in`,
          title: "Sign in",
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
        classList={{ "provider-card-connect": notCheckedYet() }}
        aria-label={notCheckedYet() ? `Check ${label} now` : `Check ${label} again`}
        disabled={busy() || props.locked}
        onClick={() => void check(id)}
      >
        {busy() ? "Checking…" : notCheckedYet() ? "Check now" : "Check again"}
      </button>
    );
    const statusLabel = () => {
      if (isConnected()) return "Connected";
      if (entry().state === "not-started") return "Not checked";
      return providerStatusLabel(entry().state);
    };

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
              {(message) => (
                <small class="provider-card-message">
                  <MessageWithCode text={message()} />
                </small>
              )}
            </Show>
            <Show when={inChecking() && !entry().status?.message}>
              <small class="provider-card-message">
                {APP_NAME} is checking {label}. This can take up to 30 seconds. You can open the
                steps meanwhile.
              </small>
            </Show>
            <Show when={notCheckedYet()}>
              <small class="provider-card-message">
                {busy()
                  ? `${APP_NAME} is checking ${label}…`
                  : setup()
                    ? `Check ${label} now to add it.`
                    : `${APP_NAME} checks ${label} when an agent uses it.`}
              </small>
            </Show>
          </span>
          <span class={`provider-picker-status provider-picker-status-${entry().state}`}>
            <i aria-hidden="true" />
            {statusLabel()}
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
                  disabled={savingDefault() !== null || props.locked}
                  onClick={() => void makeDefault(id)}
                >
                  {savingDefault() === id ? "Saving…" : "Make default"}
                </button>
              </Show>
            }
          >
            <span class="provider-default-marker">Default for new agents</span>
          </Show>
          <Show when={notCheckedYet()}>
            <Show when={!open()}>{checkButton()}</Show>
            <button
              type="button"
              class="provider-card-action provider-card-secondary"
              aria-expanded={open()}
              aria-controls={`provider-${id}-steps`}
              aria-label={open() ? `Hide how to connect ${label}` : `How to connect ${label}`}
              onClick={() => toggle(id)}
            >
              {open() ? "Hide steps" : "How to connect"}
            </button>
          </Show>
          <Show when={inChecking()}>
            <button
              type="button"
              class="provider-card-action provider-card-secondary"
              aria-expanded={open()}
              aria-controls={`provider-${id}-steps`}
              aria-label={open() ? `Hide how to connect ${label}` : `How to connect ${label}`}
              onClick={() => toggle(id)}
            >
              {open() ? "Hide steps" : "How to connect"}
            </button>
          </Show>
          <Show when={!isConnected() && !notCheckedYet() && !inChecking()}>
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
                  <Show when={copyErrors()[step.key]}>
                    {(message) => (
                      <p class="initial-setup-error" role="alert">
                        {message()}
                      </p>
                    )}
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
        aria-labelledby="providers-title"
        aria-describedby="providers-description"
        tabIndex={-1}
      >
        <header class="initial-setup-header">
          <Show when={setup()} fallback={<p class="initial-setup-eyebrow">{APP_NAME}</p>}>
            <p class="initial-setup-eyebrow">
              <BastionMark />
              {APP_NAME} setup
            </p>
          </Show>
          <h1 id="providers-title">{setup() ? "Add your providers" : "Providers"}</h1>
          <Show
            when={setup()}
            fallback={
              <p id="providers-description" class="initial-setup-intro">
                The AI providers your agents run on. {APP_NAME} uses each provider's own app on this
                computer and the account you signed in with there.
              </p>
            }
          >
            <p id="providers-description" class="initial-setup-intro">
              The AI providers your agents run on. Connect at least one to start. You can add as
              many as you like, now or later from Providers, and each agent can use a different one.
            </p>
          </Show>
        </header>

        <section class="providers-section" aria-labelledby="providers-connected-title">
          <h2>
            <span id="providers-connected-title">Connected</span>
            <Show when={connected().length}>
              <span class="providers-section-count" aria-hidden="true">
                {connected().length}
              </span>
            </Show>
          </h2>
          <Show
            when={connected().length}
            fallback={
              <p class="connections-empty">
                {setup()
                  ? "No provider is connected yet. Connect at least one below to continue."
                  : "No provider is connected yet. Connect one below."}
              </p>
            }
          >
            <ul class="provider-card-list">
              <For each={connected()}>{(id) => <ProviderCard id={id} />}</For>
            </ul>
          </Show>
        </section>

        <Show when={checkingNow().length}>
          <section class="providers-section" aria-labelledby="providers-checking-title">
            <h2 id="providers-checking-title">Checking</h2>
            <ul class="provider-card-list">
              <For each={checkingNow()}>{(id) => <ProviderCard id={id} />}</For>
            </ul>
          </section>
        </Show>

        <Show when={notChecked().length}>
          <section class="providers-section" aria-labelledby="providers-not-checked-title">
            <h2 id="providers-not-checked-title">Not checked yet</h2>
            <ul class="provider-card-list">
              <For each={notChecked()}>{(id) => <ProviderCard id={id} />}</For>
            </ul>
          </section>
        </Show>

        <section class="providers-section" aria-labelledby="providers-add-title">
          <h2 id="providers-add-title">
            {connected().length ? "Add more providers" : "Add a provider"}
          </h2>
          <Show
            when={toAdd().length}
            fallback={
              <p class="connections-empty">
                {notChecked().length || checkingNow().length
                  ? "Every other provider is connected or not checked yet."
                  : "Every provider is connected."}
              </p>
            }
          >
            <ul class="provider-card-list">
              <For each={toAdd()}>{(id) => <ProviderCard id={id} />}</For>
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

        <div class="initial-setup-footer">
          <Show
            when={footer()}
            fallback={
              <div class="initial-setup-actions">
                <button
                  type="button"
                  class="initial-setup-secondary"
                  onClick={() => props.onClose?.()}
                >
                  Close
                </button>
              </div>
            }
          >
            {footer()}
          </Show>
        </div>
      </section>
    </main>
  );
}

/** A provider message, with its `quoted` commands shown as code. */
function MessageWithCode(props: { text: string }) {
  const parts = () => props.text.split("`");
  return (
    <Show when={parts().length % 2 === 1} fallback={props.text}>
      <For each={parts()}>{(part, index) => (index() % 2 === 1 ? <code>{part}</code> : part)}</For>
    </Show>
  );
}

/** Copies text, or throws when neither the Clipboard API nor the copy command could. */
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
  try {
    input.select();
    if (!document.execCommand("copy")) throw new Error("The copy command was refused.");
  } finally {
    input.remove();
  }
}
