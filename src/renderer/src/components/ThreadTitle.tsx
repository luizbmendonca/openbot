import { createEffect, createSignal, on, Show } from "solid-js";
import { errorMessage } from "../errors";
import { ThreadMark } from "./Sidebar";

/**
 * A standalone thread's title in the conversation header, renamed in place: a click (or the
 * sidebar's "Rename thread") turns it into a field; Enter or leaving it saves, Escape cancels.
 */
export function ThreadTitle(props: {
  botId: string;
  name: string;
  /** The sidebar's "Rename thread" asked to rename it: the field opens, then onRenameStarted. */
  renamePending?: boolean;
  onRenameStarted?: () => void;
  onRename: (name: string) => Promise<void>;
}) {
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let input: HTMLInputElement | undefined;

  // Another thread's title is never saved with this one's draft.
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
    if (!props.renamePending) return;
    startEditing();
    props.onRenameStarted?.();
  });

  function startEditing() {
    setDraft(props.name);
    setError(null);
    setEditing(true);
    requestAnimationFrame(() => {
      input?.focus();
      input?.select();
    });
  }

  async function save() {
    if (!editing() || saving()) return;
    const name = draft().trim();
    if (!name || name === props.name) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await props.onRename(name);
      setEditing(false);
    } catch (cause) {
      setError(errorMessage(cause, "Could not rename the thread."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div class="thread-title no-drag">
      <Show
        when={editing()}
        fallback={
          <button
            type="button"
            class="conversation-title"
            aria-label="Rename thread"
            title="Rename thread"
            onClick={startEditing}
          >
            <ThreadMark />
            <h1>{props.name}</h1>
          </button>
        }
      >
        <input
          ref={(element) => (input = element)}
          class="thread-title-input"
          aria-label="Thread title"
          maxLength={80}
          value={draft()}
          disabled={saving()}
          onInput={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void save();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setEditing(false);
              setError(null);
            }
          }}
          onBlur={() => void save()}
        />
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class="thread-title-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </div>
  );
}
