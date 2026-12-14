import { createMemo, createSignal, Show } from "solid-js";
import type { RoutineBoard } from "../../../shared/routines";

type MissedRunsNoticeProps = {
  board: RoutineBoard | null;
  onReview: () => void;
};

/**
 * A non-blocking notice in the main window while any routine has missed runs to review. Dismissing
 * it hides these missed runs for the session; runs missed later show it again.
 */
export function MissedRunsNotice(props: MissedRunsNoticeProps) {
  const missed = createMemo(() =>
    (props.board?.routines ?? []).filter((routine) => routine.missed && !routine.ownerDeleted),
  );
  const count = () => missed().reduce((total, routine) => total + (routine.missed?.count ?? 0), 0);
  const signature = () =>
    missed()
      .map((routine) => `${routine.id}:${routine.missed?.identity}:${routine.missed?.count}`)
      .join("|");
  const [dismissed, setDismissed] = createSignal("");

  return (
    <Show when={count() > 0 && signature() !== dismissed()}>
      <div class="missed-runs-notice" role="status" aria-label="Missed routine runs">
        <p>
          {count() === 1
            ? "1 routine run was missed while Bastion was closed."
            : `${count()} routine runs were missed while Bastion was closed.`}
        </p>
        <button type="button" class="mac-permission-action" onClick={() => props.onReview()}>
          Review
        </button>
        <button
          type="button"
          class="missed-runs-notice-dismiss"
          aria-label="Dismiss the missed runs notice"
          onClick={() => setDismissed(signature())}
        >
          ×
        </button>
      </div>
    </Show>
  );
}
