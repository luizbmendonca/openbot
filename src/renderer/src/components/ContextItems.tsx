import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import {
  CONTEXT_LIMITS,
  type ContextFile,
  type ContextNote,
  formatCount,
  formatMegabytes,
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

/** The notes and files the person adds to an agent's context, below the prompt in the Context tab. */
export function ContextItems(props: {
  /** Whose items these are: the open agent's, or the one the open thread follows. */
  ownerId: string;
  context: AgentContextStore;
  /** The agent is still being created: nothing can be added or changed yet. */
  settingUp?: boolean;
}) {
  const [open, setOpen] = createSignal<OpenAction | null>(null);
  const [title, setTitle] = createSignal("");
  const [text, setText] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let firstField: HTMLElement | undefined;

  const board = () => {
    const current = props.context.board();
    return current?.ownerId === props.ownerId ? current : null;
  };
  const notes = () => board()?.notes ?? [];
  const noteCharacters = () => notes().reduce((sum, note) => sum + noteLength(note), 0);
  const files = () => board()?.files ?? [];
  const fileBytes = () => files().reduce((sum, file) => sum + file.size, 0);
  const isOpen = (kind: OpenAction["kind"], itemId: string | null) => {
    const action = open();
    return action?.kind === kind && action.itemId === itemId && action.ownerId === props.ownerId;
  };
  const disabled = () => props.settingUp || !board() || busy();
  /** A form is open: nothing else may take its place, and what is typed in it, until it closes. */
  const editing = () => {
    const action = open();
    if (action?.kind !== "edit" || action.ownerId !== props.ownerId) return false;
    const { itemId } = action;
    return itemId === null || [...notes(), ...files()].some((item) => item.id === itemId);
  };

  function close() {
    setOpen(null);
    setBusy(false);
    setError(null);
    setOpenError(null);
  }
  // Another owner's items never get this one's draft; nor does an agent still being created.
  const editable = createMemo(() => (props.settingUp ? null : props.ownerId));
  createEffect(on(editable, close, { defer: true }));

  function start(kind: OpenAction["kind"], item: ContextNote | ContextFile | null) {
    setError(null);
    setTitle(item && "text" in item ? item.title : "");
    setText(item && "text" in item ? item.text : "");
    setDescription(item && "description" in item ? item.description : "");
    setOpen({ kind, ownerId: props.ownerId, itemId: item?.id ?? null });
    firstField?.focus();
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
  const saveDescription = () =>
    run(
      ({ ownerId, itemId }) =>
        window.openbot.agentContext.describeFile(ownerId, itemId ?? "", description()),
      "Could not save the description.",
    );
  const removeItem = () =>
    run(
      ({ ownerId, itemId }) => window.openbot.agentContext.remove(ownerId, itemId ?? ""),
      "Could not remove it.",
    );

  /** Opens Bastion's copy. A copy found missing shows as such with the next read of the list. */
  const [openError, setOpenError] = createSignal<string | null>(null);
  async function openFile(file: ContextFile) {
    const { ownerId } = props;
    setOpenError(null);
    try {
      await window.openbot.agentContext.openFile(ownerId, file.id);
    } catch (cause) {
      if (ownerId === props.ownerId) {
        setOpenError(errorMessage(cause, `Could not open ${file.name}.`));
      }
    }
  }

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

  const fileForm = (file: ContextFile) => (
    <form
      class="context-item-form"
      aria-label={`Describe ${file.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        void saveDescription();
      }}
    >
      <strong class="context-item-title">{file.name}</strong>
      <input
        ref={(element) => (firstField = element)}
        type="text"
        class="context-item-input"
        aria-label="File description"
        placeholder="What is in it (optional)"
        value={description()}
        onInput={(event) => setDescription(event.currentTarget.value)}
      />
      <div class="context-tab-footer">
        <span class="context-tab-count">
          {formatCount(description().trim().length)} / {CONTEXT_LIMITS.fileDescription}
        </span>
        <FormButtons busy={busy()} onCancel={close} />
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
            disabled={disabled() || editing()}
            onClick={onEdit}
          >
            Edit
          </button>
          <button
            type="button"
            class="context-tab-button"
            aria-label={`Remove ${name}`}
            disabled={disabled() || editing()}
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
            disabled={disabled() || editing()}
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
      <section class="context-items" aria-label="Files">
        <SectionHeading
          title="Files"
          usage={`${files().length} of ${CONTEXT_LIMITS.files} files, ${formatMegabytes(fileBytes())} / ${formatMegabytes(CONTEXT_LIMITS.filesTotalBytes)}, up to ${formatMegabytes(CONTEXT_LIMITS.fileBytes)} each`}
        >
          <button
            type="button"
            class="context-tab-button"
            disabled={disabled() || props.context.adding()}
            onClick={() => void props.context.addFiles()}
          >
            {props.context.adding() ? "Adding…" : "Add file"}
          </button>
        </SectionHeading>
        <For each={[...props.context.refused(), ...(openError() ? [openError()] : [])]}>
          {(message) => (
            <p class="agent-settings-save-error context-tab-error" role="alert">
              {message}
            </p>
          )}
        </For>
        <ul class="context-item-list">
          <For each={files().map((file) => file.id)}>
            {(id) => (
              <Show when={files().find((file) => file.id === id)}>
                {(file) => (
                  <li class="context-item">
                    <Show when={!isOpen("edit", id)} fallback={fileForm(file())}>
                      <Show
                        when={!file().missing}
                        fallback={
                          <>
                            <strong class="context-item-title">{file().name}</strong>
                            <p class="agent-settings-save-error context-item-missing">
                              The copy is missing. Remove it and add the file again.
                            </p>
                          </>
                        }
                      >
                        <button
                          type="button"
                          class="context-item-title context-item-open"
                          title={`Open ${file().name}`}
                          onClick={() => void openFile(file())}
                        >
                          {file().name}
                        </button>
                      </Show>
                      <Show when={file().description}>
                        <p class="context-item-body">{file().description}</p>
                      </Show>
                      <ItemDates item={file()} size={file().size} />
                      {itemActions(
                        file().name,
                        id,
                        () => start("edit", file()),
                        () => start("remove", file()),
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
        Notes go with every message. Files are read when a task needs them. Removing applies from
        the next message; earlier replies stay in the conversation.
      </p>
    </>
  );
}

/**
 * The Context tab's scrolling area. Files dropped anywhere on it join the context, and never the
 * message being written: the drop goes no further than here. In a thread without an agent there is
 * no context to join, and a drop is left to the conversation.
 */
export function ContextDropZone(props: {
  context: AgentContextStore;
  /** A thread that follows no agent: files dropped here attach to the message, as anywhere. */
  disabled?: boolean;
  settingUp?: boolean;
  /** Files are over the tab: the conversation's own drop message goes away. */
  onEnter: () => void;
  children: JSX.Element;
}) {
  const [over, setOver] = createSignal(false);
  const claim = (event: DragEvent) => {
    if (props.disabled || !event.dataTransfer?.types.includes("Files")) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: "Add file" does the same by keyboard.
    <div
      class="agent-panel-scroll"
      classList={{ "context-drop-active": over() && !props.settingUp && !props.disabled }}
      data-testid="context-drop-zone"
      onDragEnter={(event) => {
        if (!claim(event)) return;
        props.onEnter();
        setOver(true);
      }}
      onDragOver={claim}
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node && event.currentTarget.contains(next))) setOver(false);
      }}
      onDrop={(event) => {
        if (!claim(event)) return;
        props.onEnter();
        setOver(false);
        const files = [...(event.dataTransfer?.files ?? [])];
        // Still being created: swallowed, neither added here nor attached to a message.
        if (files.length > 0 && !props.settingUp) void props.context.addFiles(files);
      }}
    >
      {props.children}
    </div>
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

function ItemDates(props: { item: { createdAt: string; updatedAt: string }; size?: number }) {
  return (
    <p class="context-tab-meta context-item-dates">
      <Show when={props.size !== undefined}>{formatMegabytes(props.size ?? 0)} · </Show>
      Added {formatChange(props.item.createdAt)}
      <Show when={props.item.updatedAt !== props.item.createdAt}>
        {" · "}Changed {formatChange(props.item.updatedAt)}
      </Show>
    </p>
  );
}
