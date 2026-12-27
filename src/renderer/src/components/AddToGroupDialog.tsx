import { createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import {
  GROUP_TITLE_MAX,
  type GroupSummary,
  type InviteTarget,
  type OriginRef,
} from "../../../shared/groups";

interface AddToGroupDialogProps {
  /** The agent's name, the thread's title or what the research or step is called; a new group starts with it. */
  name: string;
  /** What the person started from: the agent, its conversation, a thread, a research or a step. */
  origin: OriginRef;
  /** A thread has no agent of its own to bring: only its conversation joins. */
  isThread: boolean;
  groups: GroupSummary[];
  onConfirm: (target: InviteTarget, origin: OriginRef) => Promise<void>;
  onClose: () => void;
}

const NEW_GROUP = "__new__";

/** What joins when there is nothing to choose. */
const JOINS_WITH: Record<"thread" | "research" | "step", string> = {
  thread: "Joins with its last question and reply, which you review. The thread stays as it is.",
  research:
    "Joins with its findings, contradictions and gaps, which you review. Its full request is not shared, and the research stays as it is.",
  step: "Joins with what this attempt answered, which you review. The step is not run again.",
};

/** "Add to group…": an existing group or a new one, for whatever can join one. */
export function AddToGroupDialog(props: AddToGroupDialogProps) {
  const [kind, setKind] = createSignal<OriginRef["kind"]>(props.origin.kind);
  const [choice, setChoice] = createSignal<string>(props.groups[0]?.id ?? NEW_GROUP);
  const [title, setTitle] = createSignal(props.name.slice(0, GROUP_TITLE_MAX));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  /** What joins, when there is nothing to choose; null for an agent or its conversation. */
  const joinsWith = () => {
    const { kind: origin } = props.origin;
    if (origin === "research" || origin === "step") return JOINS_WITH[origin];
    return props.isThread ? JOINS_WITH.thread : null;
  };

  async function confirm(event: Event) {
    event.preventDefault();
    if (busy()) return;
    setBusy(true);
    setError(null);
    try {
      const target: InviteTarget =
        choice() === NEW_GROUP ? { newGroupTitle: title() } : { groupId: choice() };
      await props.onConfirm(target, { kind: kind(), id: props.origin.id });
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
          <h2 id="add-to-group-title">Add {props.name} to a group</h2>
          <Show when={!joinsWith()} fallback={<p class="group-muted">{joinsWith()}</p>}>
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
                  checked={kind() === "conversation"}
                  onChange={() => setKind("conversation")}
                />
                <span>
                  This conversation
                  <small>Continues it with the last question and reply, which you review.</small>
                </span>
              </label>
            </fieldset>
          </Show>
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
                maxLength={GROUP_TITLE_MAX}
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
