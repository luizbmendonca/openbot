import { createSignal, For, Show } from "solid-js";
import {
  FINAL_RESEARCH_STATUSES,
  type ResearchBoard,
  type ResearchPage,
  type ResearchRun,
} from "../../../shared/research";

interface PendingApproval {
  run: ResearchRun;
  page: ResearchPage;
}

/** Pages waiting for the person's decision in the active research runs this agent asked for. */
export function pendingApprovals(
  board: ResearchBoard | null | undefined,
  botId: string | undefined,
): PendingApproval[] {
  if (!board || !botId) return [];
  return board.runs
    .filter((run) => run.botId === botId && !FINAL_RESEARCH_STATUSES.includes(run.status))
    .flatMap((run) =>
      run.pages.filter((page) => page.state === "pending_approval").map((page) => ({ run, page })),
    );
}

/**
 * Shown above the composer of the agent's conversation while any of its research runs waits for
 * page approvals, so the person sees the request where they are working. Same decisions as the
 * research panel; it disappears when the board no longer has a pending page.
 */
export function ResearchApprovalNotice(props: {
  board: ResearchBoard | null | undefined;
  botId: string | undefined;
  onOpenResearch: (runId: string) => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const pending = () => pendingApprovals(props.board, props.botId);

  async function decide(action: () => Promise<unknown>, fallback: string): Promise<void> {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Show when={pending().length}>
      <section
        class="research-approval-notice"
        aria-label="Research approval"
        data-testid="research-approval-notice"
      >
        <strong>Research is waiting for your approval</strong>
        <ul>
          <For each={pending()}>
            {(item) => (
              <li class="research-approval-item" data-testid="research-approval-item">
                <span class="connection-copy">
                  <span class="research-source-url">{item.page.url}</span>
                  <Show when={item.page.why}>{(why) => <small>Reason: {why()}</small>}</Show>
                </span>
                <span class="routine-row-actions">
                  <button
                    type="button"
                    class="mac-permission-action"
                    aria-label={`Approve ${item.page.url}`}
                    disabled={busy()}
                    onClick={() =>
                      void decide(
                        () => window.openbot.research.approve(item.run.id, item.page.url),
                        "Could not approve the page.",
                      )
                    }
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    class="mac-permission-action"
                    aria-label={`Deny ${item.page.url}`}
                    disabled={busy()}
                    onClick={() =>
                      void decide(
                        () => window.openbot.research.deny(item.run.id, item.page.url),
                        "Could not deny the page.",
                      )
                    }
                  >
                    Deny
                  </button>
                  <button
                    type="button"
                    class="mac-permission-action research-approval-open"
                    onClick={() => props.onOpenResearch(item.run.id)}
                  >
                    Open research
                  </button>
                </span>
              </li>
            )}
          </For>
        </ul>
        <Show when={error()}>
          <p class="composer-error" role="alert">
            {error()}
          </p>
        </Show>
      </section>
    </Show>
  );
}
