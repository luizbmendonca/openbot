import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { APP_NAME } from "../../../shared/branding";
import type {
  AgentProviderCapabilities,
  AgentProviderId,
  AgentProviderState,
  AgentStatus,
  AppSetupState,
  DesktopPlatform,
  MacPermissionId,
  MacPermissionsState,
} from "../../../shared/ipc";
import {
  AGENT_PROVIDER_IDS,
  AGENT_PROVIDERS,
  LAZY_AGENT_PROVIDERS,
} from "../../../shared/providers";
import { BastionMark } from "./BastionMark";
import { ProviderPicker, type ProviderPickerOption } from "./ProviderPicker";

interface InitialSetupProps {
  reviewing?: boolean;
  state: AppSetupState;
  agentStatus: AgentStatus;
  platform: DesktopPlatform;
  onSave: (provider: AgentProviderId) => Promise<void>;
  /** Retries a provider that failed, at the person's request. */
  onRetryProvider?: (provider: AgentProviderId) => Promise<void>;
  onClose?: () => void;
}

/** Provider states a Retry can fix once the cause is gone. */
const RETRYABLE_STATES = new Set<AgentProviderState>([
  "error",
  "sign-in-required",
  "not-installed",
  "outdated",
]);

const PROVIDERS: Array<{
  id: AgentProviderId;
  name: string;
  beta: boolean;
}> = AGENT_PROVIDER_IDS.map((id) => ({
  id,
  name: AGENT_PROVIDERS[id].label,
  beta: AGENT_PROVIDERS[id].beta === true,
}));

/** Providers that start only on use; choosing one as the default checks it first. */
const VERIFIED_ON_SAVE = new Set<AgentProviderId>(LAZY_AGENT_PROVIDERS);

const PERMISSIONS: Array<{
  id: MacPermissionId;
  title: string;
  description: string;
}> = [
  {
    id: "screen-recording",
    title: "Screen Recording",
    description: "Let Computer Use see what is on your screen.",
  },
  {
    id: "accessibility",
    title: "Accessibility",
    description: "Let Computer Use control apps on your Mac.",
  },
];

const EMPTY_PERMISSIONS: MacPermissionsState = {
  screenRecording: "unknown",
  accessibility: "unknown",
};

export function InitialSetup(props: InitialSetupProps) {
  const [selectedProvider, setSelectedProvider] = createSignal<AgentProviderId | null>(
    props.state.preferredProvider,
  );
  const [permissions, setPermissions] = createSignal(EMPTY_PERMISSIONS);
  const [saving, setSaving] = createSignal(false);
  const [retrying, setRetrying] = createSignal(false);
  const [permissionBusy, setPermissionBusy] = createSignal<MacPermissionId | null>(null);
  const [error, setError] = createSignal("");
  const providerOptions = createMemo<ProviderPickerOption[]>(() =>
    PROVIDERS.map((provider) => {
      const status = props.agentStatus.providers?.find((candidate) => candidate.id === provider.id);
      return {
        ...provider,
        state: status?.state ?? fallbackProviderState(props.agentStatus),
        message: status?.message,
        // GitHub accounts are a login, not an email: say which account authorized Copilot.
        email:
          status?.account && status.account !== status.email
            ? `Authorized by ${status.account}`
            : status?.email,
        detail: capabilitySummary(
          status?.capabilities ?? AGENT_PROVIDERS[provider.id].capabilities,
        ),
      };
    }),
  );
  const selectedOption = createMemo(() =>
    providerOptions().find((provider) => provider.id === selectedProvider()),
  );
  /** Copilot, Gemini and Grok connect lazily: before one is the default, say whether it works. */
  const verificationNote = createMemo(() => {
    const option = selectedOption();
    if (!option || !VERIFIED_ON_SAVE.has(option.id) || option.state === "available") return null;
    // While Copilot is checking, its message is the progress, such as the runtime download.
    if (option.state === "checking" && option.message) {
      return { text: option.message, unverified: true };
    }
    if (option.state === "not-started" || option.state === "checking") {
      // Before Continue, say when choosing it downloads a runtime (the probe's message).
      const download = option.state === "not-started" && option.message ? ` ${option.message}` : "";
      return {
        text: `${option.name} is not verified yet. ${APP_NAME} checks it when you continue.${download}`,
        unverified: true,
      };
    }
    return { text: option.message ?? `${option.name} is unavailable.`, unverified: false };
  });
  const availableProviders = createMemo(() =>
    providerOptions().filter((provider) => provider.state === "available"),
  );

  createEffect(() => {
    const options = providerOptions();
    const available = availableProviders();
    const selected = selectedProvider();
    if (selected && options.some((provider) => provider.id === selected)) return;
    const preferred = options.find((provider) => provider.id === props.state.preferredProvider);
    setSelectedProvider(preferred?.id ?? available[0]?.id ?? null);
  });

  async function refreshPermissions(): Promise<void> {
    if (props.platform !== "darwin") return;
    try {
      setPermissions(await window.openbot.getMacPermissions());
    } catch (cause) {
      setError(errorMessage(cause, `${APP_NAME} could not read macOS permissions.`));
    }
  }

  onMount(() => {
    void refreshPermissions();
    const handleFocus = () => void refreshPermissions();
    window.addEventListener("focus", handleFocus);
    onCleanup(() => window.removeEventListener("focus", handleFocus));
  });

  async function requestPermission(permission: MacPermissionId): Promise<void> {
    if (permissionBusy()) return;
    setPermissionBusy(permission);
    setError("");
    try {
      setPermissions(await window.openbot.requestMacPermission(permission));
    } catch (cause) {
      setError(errorMessage(cause, `${APP_NAME} could not open this macOS permission.`));
    } finally {
      setPermissionBusy(null);
    }
  }

  /** The selected provider failed: the person may retry it once its cause is fixed. */
  const retryableOption = createMemo(() => {
    const option = selectedOption();
    return option && props.onRetryProvider && RETRYABLE_STATES.has(option.state) ? option : null;
  });

  async function retry(): Promise<void> {
    const option = retryableOption();
    if (!option || retrying()) return;
    setRetrying(true);
    setError("");
    try {
      await props.onRetryProvider?.(option.id);
    } catch (cause) {
      setError(ipcErrorMessage(errorMessage(cause, `${APP_NAME} could not retry ${option.name}.`)));
    } finally {
      setRetrying(false);
    }
  }

  async function save(): Promise<void> {
    const provider = selectedProvider();
    if (!provider || saving()) return;
    setSaving(true);
    setError("");
    try {
      await props.onSave(provider);
    } catch (cause) {
      setError(ipcErrorMessage(errorMessage(cause, `${APP_NAME} could not save your provider.`)));
      setSaving(false);
    }
  }

  return (
    <main class="initial-setup-screen">
      <section
        class="initial-setup"
        role="dialog"
        aria-modal="true"
        aria-labelledby="initial-setup-title"
        aria-describedby="initial-setup-description"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">
            <BastionMark />
            {APP_NAME} setup
          </p>
          <h1 id="initial-setup-title">
            {props.reviewing ? "Providers & permissions" : "Choose your provider"}
          </h1>
          <p id="initial-setup-description" class="initial-setup-intro">
            {props.reviewing
              ? "Choose the default provider for new agents and review macOS permissions."
              : "New agents will use this provider by default. Each agent can use a different provider later."}
          </p>
        </header>

        <ProviderPicker
          value={selectedProvider()}
          options={providerOptions()}
          ariaLabel="Default provider"
          label="Default provider"
          hint="Used for new agents. You can change it for each agent later."
          disabled={saving()}
          allowUnavailableSelection
          focusFirst
          onChange={setSelectedProvider}
        />

        <Show when={props.platform === "darwin"}>
          <section class="mac-permissions" aria-labelledby="mac-permissions-title">
            <div class="mac-permissions-heading">
              <div>
                <h2 id="mac-permissions-title">Mac permissions</h2>
                <p>Optional. Computer Use needs both permissions.</p>
              </div>
            </div>
            <div class="mac-permission-list">
              <For each={PERMISSIONS}>
                {(permission) => {
                  const state = () => permissionState(permissions(), permission.id);
                  return (
                    <div class="mac-permission-row">
                      <span class="mac-permission-copy">
                        <strong>{permission.title}</strong>
                        <small>{permission.description}</small>
                      </span>
                      <button
                        type="button"
                        class="mac-permission-action"
                        classList={{ "mac-permission-allowed": state() === "granted" }}
                        disabled={
                          permissionBusy() !== null ||
                          state() === "granted" ||
                          state() === "restricted"
                        }
                        onClick={() => void requestPermission(permission.id)}
                      >
                        {permissionBusy() === permission.id
                          ? "Checking…"
                          : permissionLabel(state())}
                      </button>
                    </div>
                  );
                }}
              </For>
            </div>
          </section>
        </Show>

        <Show when={!error() && verificationNote()}>
          {(note) => (
            <p
              class="initial-setup-error"
              classList={{ "initial-setup-note": note().unverified }}
              role="note"
            >
              {note().text}
            </p>
          )}
        </Show>

        <Show when={error()}>
          <p class="initial-setup-error" role="alert">
            {error()}
          </p>
        </Show>

        <div class="initial-setup-actions">
          <Show when={retryableOption()}>
            {(option) => (
              <button
                type="button"
                class="initial-setup-secondary"
                disabled={retrying() || saving()}
                onClick={() => void retry()}
              >
                {retrying() ? `Retrying ${option().name}…` : `Retry ${option().name}`}
              </button>
            )}
          </Show>
          <Show when={props.reviewing}>
            <button type="button" class="initial-setup-secondary" onClick={props.onClose}>
              Cancel
            </button>
          </Show>
          <button
            type="button"
            class="initial-setup-save"
            disabled={saving() || !selectedProvider()}
            onClick={() => void save()}
          >
            {saving()
              ? selectedOption() && verificationNote()
                ? `Checking ${selectedOption()?.name}…`
                : "Saving…"
              : props.reviewing
                ? "Save changes"
                : selectedProvider()
                  ? `Continue with ${providerName(selectedProvider())}`
                  : "Choose a provider"}
          </button>
        </div>
      </section>
    </main>
  );
}

function permissionState(
  permissions: MacPermissionsState,
  permission: MacPermissionId,
): MacPermissionsState["screenRecording"] {
  return permission === "screen-recording"
    ? permissions.screenRecording
    : permissions.accessibility;
}

function permissionLabel(state: MacPermissionsState["screenRecording"]): string {
  if (state === "granted") return "Allowed";
  if (state === "denied" || state === "unknown") return "Open Settings";
  if (state === "restricted") return "Restricted";
  return "Allow";
}

function providerName(provider: AgentProviderId | null): string {
  return AGENT_PROVIDERS[provider ?? "codex"].label;
}

function capabilitySummary(capabilities: AgentProviderCapabilities): string {
  return [
    capabilities.workspaceTools ? "Files & commands" : null,
    capabilities.bastionTools ? "Bastion tools" : null,
    capabilities.askUser ? "Asks you" : null,
    capabilities.usage === "reported" ? "Usage reported" : "Usage not reported",
  ]
    .filter(Boolean)
    .join(" · ");
}

function fallbackProviderState(status: AgentStatus): AgentProviderState {
  return status.phase === "starting" || status.phase === "restarting" ? "checking" : "error";
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Electron prefixes errors thrown in the main process; show the person only the reason. */
function ipcErrorMessage(message: string): string {
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, "");
}
