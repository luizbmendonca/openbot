import { createEffect, createSignal, on, Show } from "solid-js";
import { AGENT_INSTRUCTIONS_MAX_LENGTH } from "../../../shared/ipc";
import { errorMessage } from "../errors";
import { MemoryUpkeep } from "./MemoryUpkeep";

/** The agent's initial prompt: read it, see when it last changed, and edit it. */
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
  onSave: (prompt: string) => Promise<void>;
}) {
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let textarea: HTMLTextAreaElement | undefined;

  // Another agent's prompt is never edited with this one's draft.
  createEffect(
    on(
      () => props.botId,
      () => {
        setEditing(false);
        setError(null);
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    if (props.settingUp) setEditing(false);
  });

  function startEditing() {
    setDraft(props.prompt);
    setError(null);
    setEditing(true);
    requestAnimationFrame(() => textarea?.focus());
  }

  async function save() {
    if (saving()) return;
    setSaving(true);
    setError(null);
    try {
      await props.onSave(draft());
      setEditing(false);
    } catch (cause) {
      setError(errorMessage(cause, "Could not save the instructions."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section class="context-tab" aria-label="Context">
      <div class="context-tab-heading">
        <strong>{props.thread ? "Thread prompt" : "Initial prompt"}</strong>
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
                {props.thread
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
          aria-label={props.thread ? "Edit thread prompt" : "Edit initial prompt"}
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
                setEditing(false);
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
      <p class="context-tab-hint">
        {props.thread
          ? "Sent with every message of this thread only. Changes apply from the next message."
          : "Sent to the agent with every message. Changes apply from the next message."}
      </p>
      <Show when={!props.settingUp}>
        <MemoryUpkeep
          botId={props.botId}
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
