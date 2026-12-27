import { createMemo, createSignal, For, Show } from "solid-js";
import {
  type AgentContextBoard,
  CONTEXT_LIMITS,
  type ContextSuggestion,
  formatCount,
} from "../../../shared/agent-context";
import { errorMessage } from "../errors";

/** The notes the agent suggested in this conversation, each waiting for the person's answer. */
export function ContextSuggestions(props: { board: AgentContextBoard | null; isThread: boolean }) {
  // By id: a refreshed list never rebuilds a card, so an open edit stays.
  const ids = createMemo(() => props.board?.suggestions.map(({ id }) => id) ?? []);
  return (
    <For each={ids()}>
      {(id) => (
        <Show when={props.board?.suggestions.find((suggestion) => suggestion.id === id)}>
          {(suggestion) => (
            <ContextSuggestionCard suggestion={suggestion()} isThread={props.isThread} />
          )}
        </Show>
      )}
    </For>
  );
}

/** One suggested note. Nothing is saved until the person adds it. */
function ContextSuggestionCard(props: {
  suggestion: ContextSuggestion;
  /** The conversation is a thread; the note is its own unless it followed an agent. */
  isThread: boolean;
}) {
  const [editing, setEditing] = createSignal(false);
  const [title, setTitle] = createSignal("");
  const [text, setText] = createSignal("");
  const [busy, setBusy] = createSignal<"accept" | "dismiss" | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  let textField: HTMLTextAreaElement | undefined;

  const elsewhere = () => props.suggestion.ownerId !== props.suggestion.conversationId;
  const question = () =>
    props.isThread && !elsewhere()
      ? "Add this to this thread's context?"
      : `Add this to ${props.suggestion.ownerName}'s context?`;

  function edit() {
    setTitle(props.suggestion.title);
    setText(props.suggestion.text);
    setError(null);
    setEditing(true);
    requestAnimationFrame(() => textField?.focus());
  }

  /** Once answered, the buttons stay locked until the card goes with the next list. */
  async function answer(kind: "accept" | "dismiss") {
    if (busy()) return;
    const { id } = props.suggestion;
    const note = editing()
      ? { title: title(), text: text() }
      : { title: props.suggestion.title, text: props.suggestion.text };
    setBusy(kind);
    setError(null);
    try {
      const api = window.openbot.agentContext;
      await (kind === "accept" ? api.acceptSuggestion(id, note) : api.dismissSuggestion(id));
    } catch (cause) {
      setBusy(null);
      setError(
        errorMessage(
          cause,
          kind === "accept" ? "Could not add the note." : "Could not dismiss the suggestion.",
        ),
      );
    }
  }

  return (
    <section class="prompt-card context-suggestion" aria-label={question()}>
      <strong class="context-item-title">{question()}</strong>
      <Show
        when={editing()}
        fallback={
          <div>
            <Show when={props.suggestion.title}>
              <strong class="context-item-title">{props.suggestion.title}</strong>
            </Show>
            <p class="context-item-body">{props.suggestion.text}</p>
          </div>
        }
      >
        <div>
          <input
            type="text"
            class="context-item-input"
            aria-label="Note title"
            placeholder="Title (optional)"
            value={title()}
            disabled={busy() !== null}
            onInput={(event) => setTitle(event.currentTarget.value)}
          />
          <textarea
            ref={(element) => (textField = element)}
            class="context-tab-editor context-item-text"
            aria-label="Note text"
            rows="4"
            value={text()}
            disabled={busy() !== null}
            onInput={(event) => setText(event.currentTarget.value)}
          />
          <span class="context-tab-count">
            Title {formatCount(title().trim().length)} / {CONTEXT_LIMITS.noteTitle}, text{" "}
            {formatCount(text().trim().length)} / {formatCount(CONTEXT_LIMITS.noteText)}
          </span>
        </div>
      </Show>
      <Show when={elsewhere()}>
        <span class="context-tab-count">Applies to {props.suggestion.ownerName} everywhere.</span>
      </Show>
      <div class="context-tab-actions">
        <button
          type="button"
          class="context-tab-button context-tab-button-primary"
          disabled={busy() !== null || (editing() && !text().trim())}
          onClick={() => void answer("accept")}
        >
          {busy() === "accept" ? "Adding…" : "Add to context"}
        </button>
        <button
          type="button"
          class="context-tab-button"
          disabled={busy() !== null}
          onClick={() => (editing() ? setEditing(false) : edit())}
        >
          {editing() ? "Cancel" : "Edit"}
        </button>
        <button
          type="button"
          class="context-tab-button"
          disabled={busy() !== null}
          onClick={() => void answer("dismiss")}
        >
          Dismiss
        </button>
      </div>
      <Show when={error()}>
        {(message) => (
          <p class="agent-settings-save-error context-suggestion-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}
