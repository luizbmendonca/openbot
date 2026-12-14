import { createSignal, For, onMount, Show } from "solid-js";
import {
  AGENT_NAME_MAX_LENGTH,
  AGENT_PURPOSE_MAX_LENGTH,
  AGENT_PURPOSE_SHORTCUTS,
  templatePrompt,
} from "../../../shared/agent-setup";
import {
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  type AgentModelId,
  type AgentModelOption,
  type AgentSetupDraft,
  type AgentStatus,
} from "../../../shared/ipc";
import { PromptProposalCard } from "./ConversationPrompts";
import { ProviderModelPicker } from "./ProviderModelPicker";

/** How the person wants the initial prompt written: proposed for them, or by themselves. */
export type AgentWritingMode = "help" | "self";

/**
 * The guided creation of a new agent, in its main conversation. Every stage is driven by the
 * persisted `setup`, so closing the app resumes where the person stopped. Nothing becomes the
 * agent's prompt until the person saves the proposal.
 */
export function AgentSetupFlow(props: {
  setup: AgentSetupDraft;
  model: AgentModelId;
  agentStatus: AgentStatus;
  modelOptions: AgentModelOption[];
  onSelectModel: (model: AgentModelId) => void;
  onSaveIdentity: (name: string, purpose: string) => Promise<void>;
  onChooseWritingMode: (mode: AgentWritingMode) => Promise<void>;
  onSavePrompt: (prompt: string) => Promise<void>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const identity = () =>
    props.setup.name && props.setup.purpose
      ? { name: props.setup.name, purpose: props.setup.purpose }
      : null;
  const proposal = () => {
    const given = identity();
    if (props.setup.stage !== "review" || !given) return null;
    return props.setup.proposal ?? templatePrompt({ ...given, answers: props.setup.answers });
  };

  async function run(action: () => Promise<void>): Promise<boolean> {
    if (busy()) return false;
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      class="message-entry message-entry-animated message-entry-bot onboarding-message"
      aria-label="Create agent"
    >
      <div class="bot-bubble">
        <p class="message-copy">Choose a model to get started.</p>
      </div>
      <div class="onboarding-model-picker">
        <ProviderModelPicker
          ariaLabel="Onboarding model"
          value={props.model}
          agentStatus={props.agentStatus}
          modelOptions={props.modelOptions}
          disabled={busy()}
          onChange={props.onSelectModel}
        />
      </div>
      <Show
        when={identity()}
        fallback={
          <IdentityStep
            busy={busy()}
            onSubmit={(name, purpose) => run(() => props.onSaveIdentity(name, purpose))}
          />
        }
      >
        {(given) => (
          <>
            <div class="bot-bubble message-entry-animated">
              <p class="message-copy">
                I'm <strong>{given().name}</strong>. {given().purpose}
              </p>
            </div>
            <Show
              when={proposal()}
              keyed
              fallback={
                <WritingModeStep
                  busy={busy()}
                  name={given().name}
                  onChoose={(mode) => void run(() => props.onChooseWritingMode(mode))}
                />
              }
            >
              {(text) => (
                <div class="onboarding-specialty-step message-entry-animated">
                  <PromptProposalCard
                    proposal={text}
                    maxLength={AGENT_INSTRUCTIONS_MAX_LENGTH}
                    onSave={(prompt) => run(() => props.onSavePrompt(prompt))}
                  />
                </div>
              )}
            </Show>
          </>
        )}
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class="agent-settings-save-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </article>
  );
}

function IdentityStep(props: {
  busy: boolean;
  onSubmit: (name: string, purpose: string) => Promise<boolean>;
}) {
  const [name, setName] = createSignal("");
  const [purpose, setPurpose] = createSignal("");
  let nameInput: HTMLInputElement | undefined;
  const ready = () => Boolean(name().trim() && purpose().trim());
  const submit = () => {
    if (ready() && !props.busy) void props.onSubmit(name().trim(), purpose().trim());
  };
  onMount(() => requestAnimationFrame(() => nameInput?.focus()));
  return (
    <div class="onboarding-specialty-step message-entry-animated">
      <div class="choice-card agent-identity-card">
        <div class="choice-card-heading">
          <div>
            <strong>Name your agent and say what it's for</strong>
            <span>The purpose becomes its title. You can change both later in Settings.</span>
          </div>
        </div>
        <input
          ref={(element) => (nameInput = element)}
          class="choice-input"
          aria-label="New agent name"
          placeholder="Name, e.g. Contract reviewer"
          maxLength={AGENT_NAME_MAX_LENGTH}
          value={name()}
          disabled={props.busy}
          onInput={(event) => setName(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
        />
        <input
          class="choice-input"
          aria-label="What it's for"
          placeholder="In one line, what it's for"
          maxLength={AGENT_PURPOSE_MAX_LENGTH}
          value={purpose()}
          disabled={props.busy}
          onInput={(event) => setPurpose(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
        />
        <div class="choice-options">
          <For each={AGENT_PURPOSE_SHORTCUTS}>
            {(shortcut) => (
              <button
                type="button"
                class="choice-option"
                classList={{ "choice-option-selected": purpose() === shortcut.purpose }}
                aria-pressed={purpose() === shortcut.purpose}
                disabled={props.busy}
                onClick={() => setPurpose(shortcut.purpose)}
              >
                <span>{shortcut.label}</span>
              </button>
            )}
          </For>
        </div>
        <button
          type="button"
          class="prompt-submit"
          disabled={!ready() || props.busy}
          onClick={submit}
        >
          {props.busy ? "Saving…" : "Continue"}
        </button>
      </div>
    </div>
  );
}

function WritingModeStep(props: {
  busy: boolean;
  name: string;
  onChoose: (mode: AgentWritingMode) => void;
}) {
  const modes: Array<{ mode: AgentWritingMode; label: string }> = [
    { mode: "help", label: "Help me write it" },
    { mode: "self", label: "Write it myself" },
  ];
  return (
    <div class="onboarding-specialty-step message-entry-animated">
      <div class="choice-card">
        <div class="choice-card-heading">
          <div>
            <strong>How do you want to write {props.name}'s instructions?</strong>
            <span>They are sent with every message. Nothing is saved until you review them.</span>
          </div>
        </div>
        <div class="choice-options">
          <For each={modes}>
            {(item, index) => (
              <button
                type="button"
                class="choice-option"
                disabled={props.busy}
                onClick={() => props.onChoose(item.mode)}
              >
                <span class="choice-key">{String.fromCharCode(65 + index())}</span>
                <span>{item.label}</span>
              </button>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
