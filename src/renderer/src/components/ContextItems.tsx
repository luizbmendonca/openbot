import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import {
  CONTEXT_LIMITS,
  type ContextNote,
  formatCount,
  noteLength,
} from "../../../shared/agent-context";
import type { AgentContextStore } from "../agent-context";
import { errorMessage } from "../errors";
import { formatChange } from "./ContextTab";

/** What is open in the list: a form, or the question before a removal. */
interface OpenAction {
  kind: "edit" | "remove";
  /** Whose item it is: a draft is only ever shown for, and saved to, that one. */
  ownerId: string;
  /** Null for a new note. */
  itemId: string | null;
}

/** The notes the person adds to the context, below the prompt in the Context tab. */
export function ContextItems(props: {
  /** Whose items these are: the agent's, the standalone thread's, or the followed agent's. */
  ownerId: string;
  context: AgentContextStore;
  /** The agent is still being created: nothing can be added or changed yet. */
  settingUp?: boolean;
}) {
  const [open, setOpen] = createSignal<OpenAction | null>(null);
  const [title, setTitle] = createSignal("");
  const [text, setText] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let firstField: HTMLElement | undefined;

  const board = () => {
    const current = props.context.board();
    return current?.ownerId === props.ownerId ? current : null;
  };
  const notes = () => board()?.notes ?? [];
  const noteCharacters = () => notes().reduce((sum, note) => sum + noteLength(note), 0);
  const isOpen = (kind: OpenAction["kind"], itemId: string | null) => {
    const action = open();
    return action?.kind === kind && action.itemId === itemId && action.ownerId === props.ownerId;
  };
  const disabled = () => props.settingUp || !board() || busy();

  function close() {
    setOpen(null);
    setBusy(false);
    setError(null);
  }
  // Another owner's items never get this one's draft; nor does an agent still being created.
  const editable = createMemo(() => (props.settingUp ? null : props.ownerId));
  createEffect(on(editable, close, { defer: true }));

  function start(kind: OpenAction["kind"], note: ContextNote | null) {
    setError(null);
    setTitle(note?.title ?? "");
    setText(note?.text ?? "");
    setOpen({ kind, ownerId: props.ownerId, itemId: note?.id ?? null });
    requestAnimationFrame(() => firstField?.focus());
  }

  /** Runs what the open form or question asks. One that ends after it was closed changes nothing. */
  async function run(work: (action: OpenAction) => Promise<void>, failure: string) {
    const action = open();
    if (busy() || !action) return;
    setBusy(true);
    setError(null);
    try {
      await work(action);
      if (open() === action) close();
    } catch (cause) {
      if (open() !== action) return;
      setBusy(false);
      setError(errorMessage(cause, failure));
    }
  }

  const saveNote = () =>
    run(({ ownerId, itemId }) => {
      const note = { title: title(), text: text() };
      return itemId === null
        ? window.openbot.agentContext.addNote(ownerId, note)
        : window.openbot.agentContext.updateNote(ownerId, itemId, note);
    }, "Could not save the note.");
  const removeItem = () =>
    run(
      ({ ownerId, itemId }) => window.openbot.agentContext.remove(ownerId, itemId ?? ""),
      "Could not remove it.",
    );

  const failure = () => (
    <Show when={error()}>
      {(message) => (
        <p class="agent-settings-save-error context-tab-error" role="alert">
          {message()}
        </p>
      )}
    </Show>
  );

  const noteForm = (label: string) => (
    <form
      class="context-item-form"
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        void saveNote();
      }}
    >
      <input
        type="text"
        class="context-item-input"
        aria-label="Note title"
        placeholder="Title (optional)"
        value={title()}
        onInput={(event) => setTitle(event.currentTarget.value)}
      />
      <textarea
        ref={(element) => (firstField = element)}
        class="context-tab-editor context-item-text"
        aria-label="Note text"
        rows="4"
        value={text()}
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <div class="context-tab-footer">
        <span class="context-tab-count">
          Title {formatCount(title().trim().length)} / {CONTEXT_LIMITS.noteTitle}, text{" "}
          {formatCount(text().trim().length)} / {formatCount(CONTEXT_LIMITS.noteText)}
        </span>
        <FormButtons busy={busy()} onCancel={close} disabled={!text().trim()} />
      </div>
      {failure()}
    </form>
  );

  /** Edit and Remove, or the question Remove asks first. */
  const itemActions = (name: string, id: string, onEdit: () => void, onRemove: () => void) => (
    <Show
      when={isOpen("remove", id)}
      fallback={
        <div class="context-tab-actions">
          <button
            type="button"
            class="context-tab-button"
            aria-label={`Edit ${name}`}
            disabled={disabled()}
            onClick={onEdit}
          >
            Edit
          </button>
          <button
            type="button"
            class="context-tab-button"
            aria-label={`Remove ${name}`}
            disabled={disabled()}
            onClick={onRemove}
          >
            Remove
          </button>
        </div>
      }
    >
      <fieldset class="context-item-confirm" aria-label={`Remove ${name}?`}>
        <span>Remove it?</span>
        <div class="context-tab-actions">
          <button
            type="button"
            ref={(element) => (firstField = element)}
            class="context-tab-button"
            disabled={busy()}
            onClick={close}
          >
            Keep
          </button>
          <button
            type="button"
            class="context-tab-button context-tab-button-primary"
            disabled={busy()}
            onClick={() => void removeItem()}
          >
            {busy() ? "Removing…" : "Remove"}
          </button>
        </div>
      </fieldset>
      {failure()}
    </Show>
  );

  return (
    <>
      <section class="context-items" aria-label="Notes">
        <SectionHeading
          title="Notes"
          usage={`${notes().length} of ${CONTEXT_LIMITS.notes} notes, ${formatCount(noteCharacters())} / ${formatCount(CONTEXT_LIMITS.notesTotal)} characters`}
        >
          <button
            type="button"
            class="context-tab-button"
            disabled={disabled()}
            onClick={() => start("edit", null)}
          >
            Add note
          </button>
        </SectionHeading>
        <Show when={isOpen("edit", null)}>{noteForm("New note")}</Show>
        <ul class="context-item-list">
          {/* By id: a refreshed board never rebuilds the form someone is typing in. */}
          <For each={notes().map((note) => note.id)}>
            {(id) => (
              <Show when={notes().find((note) => note.id === id)}>
                {(note) => (
                  <li class="context-item">
                    <Show when={!isOpen("edit", id)} fallback={noteForm("Edit note")}>
                      <Show when={note().title}>
                        <strong class="context-item-title">{note().title}</strong>
                      </Show>
                      <p class="context-item-body">{note().text}</p>
                      <ItemDates item={note()} />
                      {itemActions(
                        note().title || "note",
                        id,
                        () => start("edit", note()),
                        () => start("remove", note()),
                      )}
                    </Show>
                  </li>
                )}
              </Show>
            )}
          </For>
        </ul>
      </section>
      <Show when={props.context.error()}>
        {(message) => (
          <p class="agent-settings-save-error context-tab-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
      <p class="context-tab-hint">
        Notes go with every message. Removing applies from the next message; earlier replies stay in
        the conversation.
      </p>
    </>
  );
}

function SectionHeading(props: { title: string; usage: string; children: JSX.Element }) {
  return (
    <>
      <div class="context-tab-heading">
        <strong>{props.title}</strong>
        {props.children}
      </div>
      <p class="context-tab-meta">{props.usage}</p>
    </>
  );
}

function FormButtons(props: { busy: boolean; disabled?: boolean; onCancel: () => void }) {
  return (
    <div class="context-tab-actions">
      <button
        type="button"
        class="context-tab-button"
        disabled={props.busy}
        onClick={() => props.onCancel()}
      >
        Cancel
      </button>
      <button
        type="submit"
        class="context-tab-button context-tab-button-primary"
        disabled={props.busy || props.disabled}
      >
        {props.busy ? "Saving…" : "Save"}
      </button>
    </div>
  );
}

function ItemDates(props: { item: { createdAt: string; updatedAt: string } }) {
  return (
    <p class="context-tab-meta context-item-dates">
      Added {formatChange(props.item.createdAt)}
      <Show when={props.item.updatedAt !== props.item.createdAt}>
        {" · "}Changed {formatChange(props.item.updatedAt)}
      </Show>
    </p>
  );
}
