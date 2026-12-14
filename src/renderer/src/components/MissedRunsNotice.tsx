import { Show } from "solid-js";
import type { RoutineBoard } from "../../../shared/routines";

type MissedRunsNoticeProps = {
  board: RoutineBoard | null;
  /** The missed set the person dismissed; kept by the caller so it outlives this notice. */
  dismissed: string;
  onDismiss: (signature: string) => void;
  onReview: () => void;
};

/** Identifies the current missed runs: it changes when runs are missed later. Empty: none. */
export function missedRunsSignature(board: RoutineBoard | null): string {
  return (board?.routines ?? [])
    .filter((routine) => routine.missed && !routine.ownerDeleted)
    .map((routine) => `${routine.id}:${routine.missed?.identity}:${routine.missed?.count}`)
    .join("|");
}

/**
 * A non-blocking notice in the main window while any routine has missed runs to review. Dismissing
 * it hides these missed runs for the session; runs missed later show it again.
 */
export function MissedRunsNotice(props: MissedRunsNoticeProps) {
  const count = () =>
    (props.board?.routines ?? [])
      .filter((routine) => !routine.ownerDeleted)
      .reduce((total, routine) => total + (routine.missed?.count ?? 0), 0);
  const signature = () => missedRunsSignature(props.board);

  return (
    <Show when={count() > 0 && signature() !== props.dismissed}>
      <div class="missed-runs-notice" role="status" aria-label="Missed routine runs">
        <p>
          {count() === 1
            ? "1 routine run didn't run while Bastion was closed or asleep."
            : `${count()} routine runs didn't run while Bastion was closed or asleep.`}
        </p>
        <button type="button" class="mac-permission-action" onClick={() => props.onReview()}>
          Review
        </button>
        <button
          type="button"
          class="missed-runs-notice-dismiss"
          aria-label="Dismiss the missed runs notice"
          onClick={() => props.onDismiss(signature())}
        >
          ×
        </button>
      </div>
    </Show>
  );
}
