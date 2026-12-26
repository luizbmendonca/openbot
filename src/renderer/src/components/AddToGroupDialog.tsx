import { createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { GroupSummary, InviteTarget, ParticipationKind } from "../../../shared/groups";

interface AddToGroupDialogProps {
  agentName: string;
  /** Which participation the person started from: the agent, or its conversation. */
  kind: ParticipationKind;
  groups: GroupSummary[];
  onConfirm: (target: InviteTarget, kind: ParticipationKind) => Promise<void>;
  onClose: () => void;
}

const NEW_GROUP = "__new__";

/** "Add to group…": an existing group or a new one, for the agent or its conversation. */
export function AddToGroupDialog(props: AddToGroupDialogProps) {
  const [kind, setKind] = createSignal<ParticipationKind>(props.kind);
  const [choice, setChoice] = createSignal<string>(props.groups[0]?.id ?? NEW_GROUP);
  const [title, setTitle] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  async function confirm(event: Event) {
    event.preventDefault();
    if (busy()) return;
    setBusy(true);
    setError(null);
    try {
      const target: InviteTarget =
        choice() === NEW_GROUP ? { newGroupTitle: title() } : { groupId: choice() };
      await props.onConfirm(target, kind());
      props.onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Portal>
      <div
        class="bot-delete-backdrop"
        role="presentation"
        onPointerDown={(event) => {
          if (event.currentTarget === event.target && !busy()) props.onClose();
        }}
      >
        <form
          class="bot-delete-dialog group-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-to-group-title"
          onSubmit={(event) => void confirm(event)}
        >
          <h2 id="add-to-group-title">Add {props.agentName} to a group</h2>
          <fieldset class="group-dialog-fieldset">
            <legend>Bring</legend>
            <label class="group-dialog-option">
              <input
                type="radio"
                name="group-kind"
                checked={kind() === "agent"}
                onChange={() => setKind("agent")}
              />
              <span>
                The agent
                <small>Name, avatar, role and model. Not its private conversation.</small>
              </span>
            </label>
            <label class="group-dialog-option">
              <input
                type="radio"
                name="group-kind"
                checked={kind() === "agent-conversation"}
                onChange={() => setKind("agent-conversation")}
              />
              <span>
                This conversation
                <small>Continues it with the last question and reply, which you review.</small>
              </span>
            </label>
          </fieldset>
          <fieldset class="group-dialog-fieldset">
            <legend>Group</legend>
            <For each={props.groups}>
              {(group) => (
                <label class="group-dialog-option">
                  <input
                    type="radio"
                    name="group-target"
                    checked={choice() === group.id}
                    onChange={() => setChoice(group.id)}
                  />
                  <span>{group.title}</span>
                </label>
              )}
            </For>
            <label class="group-dialog-option">
              <input
                type="radio"
                name="group-target"
                checked={choice() === NEW_GROUP}
                onChange={() => setChoice(NEW_GROUP)}
              />
              <span>New group</span>
            </label>
            <Show when={choice() === NEW_GROUP}>
              <input
                class="group-dialog-title"
                type="text"
                aria-label="Group title"
                placeholder="Group title"
                maxLength={120}
                value={title()}
                onInput={(event) => setTitle(event.currentTarget.value)}
              />
            </Show>
          </fieldset>
          <Show when={error()}>{(message) => <p class="bot-delete-error">{message()}</p>}</Show>
          <div class="bot-delete-actions">
            <button type="button" disabled={busy()} onClick={() => props.onClose()}>
              Cancel
            </button>
            <button type="submit" class="group-dialog-confirm" disabled={busy()}>
              {busy() ? "Adding…" : "Add to group"}
            </button>
          </div>
        </form>
      </div>
    </Portal>
  );
}
