import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import { AGENT_INSTRUCTIONS_MAX_LENGTH } from "../../../shared/ipc";
import { errorMessage } from "../errors";
import { MemoryUpkeep } from "./MemoryUpkeep";

/**
 * The agent's initial prompt: read it, see when it last changed, and edit it. In a thread, the
 * thread's own prompt, or the prompt of the agent it follows: `botId` names whose prompt it is.
 */
export function ContextTab(props: {
  botId: string;
  prompt: string;
  updatedAt: string | null;
  /** The agent is still being created: its prompt is written in the creation flow, not here. */
  settingUp?: boolean;
  /** A standalone thread's Context: its prompt, for this thread only. Default an agent's. */
  thread?: boolean;
  /** Counts the changes of memory upkeep, which its section below the prompt reads again. */
  memoryUpkeepRevision?: number;
  /** Whose memory upkeep is shown: the conversation's own, also when it follows an agent. */
  upkeepBotId: string;
  /** Set in a thread that follows an agent: the prompt shown is that agent's. */
  followedAgent?: { name: string; threadHasPrompt: boolean };
  onSave: (botId: string, prompt: string) => Promise<void>;
}) {
  /** Whose prompt is being edited: a draft is only ever shown for, and saved to, that one. */
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const editing = () => editingId() !== null && editingId() === props.botId;
  const [draft, setDraft] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  /** Which edit is open: a save that ends after a newer edit began leaves that one alone. */
  let lastEdit = 0;
  let textarea: HTMLTextAreaElement | undefined;

  // Another agent's prompt is never edited with this one's draft, nor that of the agent a thread
  // became, which keeps its id.
  const owner = createMemo(() => `${props.thread ? "thread" : "agent"}:${props.botId}`);
  createEffect(
    on(
      owner,
      () => {
        setEditingId(null);
        setSaving(false);
        setError(null);
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    if (props.settingUp) setEditingId(null);
  });

  function startEditing() {
    lastEdit += 1;
    setSaving(false);
    setDraft(props.prompt);
    setError(null);
    setEditingId(props.botId);
    requestAnimationFrame(() => textarea?.focus());
  }

  async function save() {
    const target = editingId();
    if (saving() || !target) return;
    const edit = lastEdit;
    // The person may have moved to another prompt meanwhile: that one's draft is left alone.
    const current = () => edit === lastEdit && editingId() === target;
    setSaving(true);
    setError(null);
    try {
      await props.onSave(target, draft());
      if (current()) setEditingId(null);
    } catch (cause) {
      if (current()) setError(errorMessage(cause, "Could not save the instructions."));
    } finally {
      if (edit === lastEdit) setSaving(false);
    }
  }

  const heading = () => {
    if (props.followedAgent) return `${props.followedAgent.name}'s prompt`;
    return props.thread ? "Thread prompt" : "Initial prompt";
  };
  const hint = () => {
    const agent = props.followedAgent;
    if (agent) {
      return `Sent with every message to ${agent.name}, here and everywhere else. Changes apply from the next message.`;
    }
    return props.thread
      ? "Sent with every message of this thread only. Changes apply from the next message."
      : "Sent to the agent with every message. Changes apply from the next message.";
  };

  return (
    <section class="context-tab" aria-label="Context">
      <div class="context-tab-heading">
        <strong>{heading()}</strong>
        <Show when={!editing()}>
          <button
            type="button"
            class="context-tab-button"
            disabled={props.settingUp}
            aria-describedby={props.settingUp ? `context-setup-${props.botId}` : undefined}
            onClick={startEditing}
          >
            Edit
          </button>
        </Show>
      </div>
      <Show when={props.followedAgent}>
        {(agent) => (
          <div class="context-tab-warning" role="note">
            <p>
              This thread follows {agent().name}. Editing here changes {agent().name} everywhere.
            </p>
            <Show when={agent().threadHasPrompt}>
              <p>This thread's own prompt is kept and returns when you remove the agent.</p>
            </Show>
          </div>
        )}
      </Show>
      <Show when={props.settingUp}>
        <p class="context-tab-meta" id={`context-setup-${props.botId}`}>
          Finish creating this agent to edit its prompt.
        </p>
      </Show>
      <Show when={props.updatedAt}>
        {(updatedAt) => <p class="context-tab-meta">Last changed {formatChange(updatedAt())}</p>}
      </Show>
      <Show
        when={editing()}
        fallback={
          <Show
            when={props.prompt.trim()}
            fallback={
              <p class="context-tab-empty">
                {props.thread && !props.followedAgent
                  ? "No prompt yet. Add instructions or background for this thread."
                  : "No instructions yet."}
              </p>
            }
          >
            <div class="context-tab-prompt">{props.prompt}</div>
          </Show>
        }
      >
        <textarea
          ref={(element) => (textarea = element)}
          class="context-tab-editor"
          aria-label={
            props.followedAgent
              ? `Edit ${heading()}`
              : props.thread
                ? "Edit thread prompt"
                : "Edit initial prompt"
          }
          rows="14"
          maxLength={AGENT_INSTRUCTIONS_MAX_LENGTH}
          value={draft()}
          onInput={(event) => setDraft(event.currentTarget.value)}
        />
        <div class="context-tab-footer">
          <span class="context-tab-count">
            {draft().length.toLocaleString("en-US")} /{" "}
            {AGENT_INSTRUCTIONS_MAX_LENGTH.toLocaleString("en-US")}
          </span>
          <div class="context-tab-actions">
            <button
              type="button"
              class="context-tab-button"
              disabled={saving()}
              onClick={() => {
                setEditingId(null);
                setError(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              class="context-tab-button context-tab-button-primary"
              disabled={saving() || draft().length > AGENT_INSTRUCTIONS_MAX_LENGTH}
              onClick={() => void save()}
            >
              {saving() ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class="agent-settings-save-error context-tab-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
      <p class="context-tab-hint">{hint()}</p>
      <Show when={!props.settingUp}>
        <MemoryUpkeep
          botId={props.upkeepBotId}
          thread={props.thread}
          revision={props.memoryUpkeepRevision}
        />
      </Show>
    </section>
  );
}

function formatChange(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "recently";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
