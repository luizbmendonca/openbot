import { createEffect, createSignal, For, Match, on, onMount, Show, Switch } from "solid-js";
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
  type AgentSetupDraftPhase,
  type AgentStatus,
  type BotAvatarShape,
} from "../../../shared/ipc";
import { AVATAR_SHAPE_NAMES } from "../avatar-art";
import { AVATAR_SHAPES, type BotProfile } from "../data";
import { errorMessage } from "../errors";
import { AgentAvatar } from "./AgentAvatar";
import { PromptCard, PromptProposalCard } from "./ConversationPrompts";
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
  /** The agent being created, for its avatar's color and accent. */
  bot?: Pick<BotProfile, "avatarShape" | "avatarColor" | "accent">;
  /** The character shown as selected; it follows the agent's saved avatar. */
  avatarShape: BotAvatarShape;
  onSelectModel: (model: AgentModelId) => void;
  /** Saves the chosen character at once, like the avatar editor in Settings. */
  onSelectAvatarShape: (shape: BotAvatarShape) => void;
  onSaveIdentity: (name: string, purpose: string) => Promise<void>;
  onChooseWritingMode: (mode: AgentWritingMode) => Promise<void>;
  /** Asks the agent's model for the questions or the prompt; the result arrives in `setup`. */
  onDraft: (phase: AgentSetupDraftPhase) => Promise<void>;
  /** Saves the answers (an empty list for a skipped question), then drafts the prompt. */
  onAnswerQuestions: (answers: Record<string, string[]>) => Promise<void>;
  /** Drops the drafted proposal and starts from the template. */
  onWriteMyself: () => Promise<void>;
  onSavePrompt: (prompt: string) => Promise<void>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [drafting, setDrafting] = createSignal<AgentSetupDraftPhase | null>(null);
  const [draftFailed, setDraftFailed] = createSignal(false);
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
      setError(errorMessage(cause, "Something went wrong. Try again."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /**
   * Runs a draft without holding the other actions: "Write it myself" stays available while the
   * model works, and a draft that ends after the person moved on is ignored (the backend drops it).
   */
  async function draft(phase: AgentSetupDraftPhase, action: () => Promise<void>): Promise<boolean> {
    if (drafting()) return false;
    setDrafting(phase);
    setDraftFailed(false);
    setError(null);
    try {
      await action();
      return true;
    } catch (cause) {
      if (props.setup.stage === "questions") {
        setError(errorMessage(cause, "Something went wrong. Try again."));
        setDraftFailed(true);
      }
      return false;
    } finally {
      setDrafting(null);
    }
  }

  const writeMyself = () => void run(() => props.onWriteMyself());

  // The questions stage drafts what it is missing: the questions first, then, with none to ask,
  // the prompt. It runs again on resume, and only once until the person retries after a failure.
  createEffect(
    on(
      () =>
        [
          props.setup.stage,
          props.setup.questions,
          identity(),
          busy() || drafting() !== null,
          draftFailed(),
        ] as const,
      ([stage, questions, given, isBusy, failed]) => {
        if (stage !== "questions" || !given || isBusy || failed) return;
        if (questions === undefined) void draft("questions", () => props.onDraft("questions"));
        else if (questions.length === 0) void draft("prompt", () => props.onDraft("prompt"));
      },
    ),
  );

  const retryDraft = () => {
    const phase = props.setup.questions === undefined ? "questions" : "prompt";
    setDraftFailed(false);
    void draft(phase, () => props.onDraft(phase));
  };

  return (
    <article
      class="message-entry message-entry-animated message-entry-bot onboarding-message"
      aria-label="Create agent"
    >
      <Show
        when={identity()}
        fallback={
          <>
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
          </>
        }
      >
        {/* Once the agent has a name, the model is a quiet line that can still be changed. */}
        <div class="onboarding-model-picker onboarding-model-summary">
          <span class="onboarding-model-summary-label">Model</span>
          <ProviderModelPicker
            ariaLabel="Onboarding model"
            value={props.model}
            agentStatus={props.agentStatus}
            modelOptions={props.modelOptions}
            disabled={busy() || drafting() !== null}
            onChange={props.onSelectModel}
          />
        </div>
      </Show>
      <Show
        when={identity()}
        fallback={
          <IdentityStep
            busy={busy()}
            bot={props.bot}
            avatarShape={props.avatarShape}
            onSelectAvatarShape={props.onSelectAvatarShape}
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
            <Switch
              fallback={
                <WritingModeStep
                  busy={busy()}
                  name={given().name}
                  onChoose={(mode) => void run(() => props.onChooseWritingMode(mode))}
                />
              }
            >
              <Match when={proposal()} keyed>
                {(text) => (
                  <div class="onboarding-specialty-step message-entry-animated">
                    <PromptProposalCard
                      proposal={text}
                      maxLength={AGENT_INSTRUCTIONS_MAX_LENGTH}
                      note={
                        props.setup.proposalFallback
                          ? "I couldn't draft this one, so here is a starting point to edit."
                          : undefined
                      }
                      onSave={(prompt) => run(() => props.onSavePrompt(prompt))}
                      onWriteMyself={props.setup.questions !== undefined ? writeMyself : undefined}
                    />
                  </div>
                )}
              </Match>
              <Match when={props.setup.stage === "questions"}>
                <Show
                  when={
                    !drafting() && props.setup.questions?.length ? props.setup.questions : undefined
                  }
                  fallback={
                    <Show
                      when={draftFailed()}
                      fallback={
                        <>
                          <div class="bot-bubble message-entry-animated onboarding-drafting">
                            <p class="message-copy" role="status">
                              {drafting() === "prompt" ||
                              (props.setup.questions !== undefined && !drafting())
                                ? "Writing a first draft of the instructions…"
                                : "Thinking of a few questions…"}
                            </p>
                          </div>
                          <div class="onboarding-specialty-step onboarding-setup-actions">
                            <WriteMyselfButton busy={busy()} onClick={writeMyself} />
                          </div>
                        </>
                      }
                    >
                      <div class="onboarding-specialty-step message-entry-animated onboarding-setup-actions">
                        <button type="button" class="prompt-submit" onClick={retryDraft}>
                          Try again
                        </button>
                        <WriteMyselfButton busy={busy()} onClick={writeMyself} />
                      </div>
                    </Show>
                  }
                >
                  {(questions) => (
                    <div class="onboarding-specialty-step message-entry-animated">
                      <div class="bot-bubble">
                        <p class="message-copy">
                          A few questions to write better instructions. Answer or skip each one.
                        </p>
                      </div>
                      <PromptCard
                        questions={questions()}
                        allowSkip
                        initialAnswers={props.setup.answers}
                        submitLabel="Continue"
                        onSubmit={(answers) =>
                          draft("prompt", () => props.onAnswerQuestions(answers))
                        }
                      />
                      <div class="onboarding-setup-actions">
                        <WriteMyselfButton busy={busy()} onClick={writeMyself} />
                      </div>
                    </div>
                  )}
                </Show>
              </Match>
            </Switch>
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
  bot?: Pick<BotProfile, "avatarShape" | "avatarColor" | "accent">;
  avatarShape: BotAvatarShape;
  onSelectAvatarShape: (shape: BotAvatarShape) => void;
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
        <fieldset class="agent-identity-faces" aria-label="Pick a face">
          <legend>Pick a face</legend>
          <div class="agent-identity-face-row">
            <For each={AVATAR_SHAPES}>
              {(shape) => (
                <button
                  type="button"
                  class="avatar-shape-choice"
                  classList={{ "avatar-choice-selected": props.avatarShape === shape }}
                  aria-label={`${AVATAR_SHAPE_NAMES[shape]} character`}
                  title={AVATAR_SHAPE_NAMES[shape]}
                  aria-pressed={props.avatarShape === shape}
                  disabled={props.busy}
                  onClick={() => {
                    if (props.avatarShape !== shape) props.onSelectAvatarShape(shape);
                  }}
                >
                  <AgentAvatar shape={shape} bot={props.bot} />
                </button>
              )}
            </For>
          </div>
        </fieldset>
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
            <strong>How do you want to write the instructions for {props.name}?</strong>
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

/** Leaves the model's help at any point of the questions stage, for the editable template. */
function WriteMyselfButton(props: { busy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      class="prompt-proposal-secondary"
      disabled={props.busy}
      onClick={() => props.onClick()}
    >
      Write it myself
    </button>
  );
}
