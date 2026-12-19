import { createMemo, createSignal, Show } from "solid-js";
import { APP_NAME } from "../../../shared/branding";
import type {
  AgentProviderId,
  AgentStatus,
  AppSetupState,
  DesktopPlatform,
} from "../../../shared/ipc";
import { AGENT_PROVIDER_IDS, AGENT_PROVIDERS } from "../../../shared/providers";
import { errorMessage } from "../errors";
import { fallbackProviderState } from "../provider-display";
import { ProvidersPanel } from "./ProvidersPanel";

/**
 * First-run setup: add the providers the agents run on. One connected provider is enough to
 * start, and there is no upper limit. The Providers screen manages them afterwards.
 */
interface InitialSetupProps {
  state: AppSetupState;
  agentStatus: AgentStatus;
  platform: DesktopPlatform;
  /** Finishes setup with the default provider for new agents. */
  onSave: (provider: AgentProviderId) => Promise<void>;
  /** Checks a provider again, at the person's request. */
  onRetryProvider: (provider: AgentProviderId) => Promise<void>;
}

export function InitialSetup(props: InitialSetupProps) {
  /** The provider the person made the default here, if any. */
  const [chosen, setChosen] = createSignal<AgentProviderId | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");

  const stateOf = (id: AgentProviderId) =>
    props.agentStatus.providers?.find((candidate) => candidate.id === id)?.state ??
    fallbackProviderState(props.agentStatus);
  const connected = createMemo(() =>
    AGENT_PROVIDER_IDS.filter((id) => stateOf(id) === "available"),
  );

  /**
   * The default is always a connected provider: the person's choice, else the saved one, else the
   * first connected. A choice that disconnects comes back once it connects again.
   */
  const defaultProvider = createMemo<AgentProviderId | null>(() => {
    const ids = connected();
    return (
      [chosen(), props.state.preferredProvider].find(
        (candidate): candidate is AgentProviderId => candidate !== null && ids.includes(candidate),
      ) ??
      ids[0] ??
      null
    );
  });
  const ready = () => defaultProvider() !== null;

  const summary = createMemo(() => {
    const count = connected().length;
    const provider = defaultProvider();
    if (!count || !provider) return "Connect at least one provider to continue.";
    const names = count === 1 ? "1 provider connected" : `${count} providers connected`;
    return `${names}. New agents start with ${AGENT_PROVIDERS[provider].label}.`;
  });

  async function save(): Promise<void> {
    const provider = defaultProvider();
    if (!provider || !ready() || saving()) return;
    setSaving(true);
    setError("");
    try {
      await props.onSave(provider);
    } catch (cause) {
      setError(errorMessage(cause, `${APP_NAME} could not save your providers.`));
      setSaving(false);
    }
  }

  return (
    <ProvidersPanel
      variant="setup"
      agentStatus={props.agentStatus}
      preferredProvider={defaultProvider()}
      platform={props.platform}
      onSetDefault={async (provider) => {
        setChosen(provider);
      }}
      onRetryProvider={props.onRetryProvider}
      locked={saving()}
      footer={
        <>
          <Show when={error()}>
            <p class="initial-setup-error" role="alert">
              {error()}
            </p>
          </Show>
          <div class="initial-setup-actions initial-setup-actions-summary">
            <p class="initial-setup-summary" aria-live="polite">
              {summary()}
            </p>
            <button
              type="button"
              class="initial-setup-save"
              disabled={saving() || !ready()}
              onClick={() => void save()}
            >
              {saving() ? "Saving…" : "Continue"}
            </button>
          </div>
        </>
      }
    />
  );
}
