import { createEffect, createSignal, For, Show } from "solid-js";
import type { AttachmentSummary, BrowserTab } from "../../../shared/ipc";
import {
  FINAL_RESEARCH_STATUSES,
  type ResearchBoard,
  type ResearchPage,
  type ResearchPageState,
  type ResearchRun,
} from "../../../shared/research";
import type { BotProfile } from "../data";
import { type AddToGroupRequest, addResearchRequest } from "../groups";
import type { ResearchConversationStore } from "../research-conversations";
import { AddToGroupButton } from "./AddToGroupButton";
import { MessageList } from "./MessageList";
import { ResearchRoute, revokedFor, SubagentStatusChip } from "./ResearchResult";

const PAGE_STATE_LABELS: Record<ResearchPageState, string> = {
  available: "available",
  unavailable: "unavailable",
  revoked: "revoked",
};

export interface ChildSessionPaneProps {
  run: ResearchRun;
  board: ResearchBoard | null | undefined;
  bots: BotProfile[];
  conversations: ResearchConversationStore;
  /** Browser tabs opened by the child session, if any. */
  browserTabs?: BrowserTab[];
  onBack: () => void;
  onShowBrowserTab?: (tabId: string) => void;
  onSelectAgent: (botId: string) => void;
  onOpenLink: (url: string) => void;
  onPreview: (attachment: AttachmentSummary) => void;
  onAttachmentAction: (attachment: AttachmentSummary, action: "open" | "reveal") => void;
  onAddToGroup?: (request: AddToGroupRequest) => void;
  /** Replaces the board after an action, so the pane does not wait for the next event. */
  onBoardChange?: (board: ResearchBoard) => void;
}

/**
 * A subagent's own chat, opened beside the agent's conversation: the same message list as the
 * main chat (read-only), with the run's pages and actions above it. One level only.
 */
export function ChildSessionPane(props: ChildSessionPaneProps) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const agentName = (id: string) =>
    props.bots.find((bot) => bot.id === id)?.name ?? "Removed agent";
  const revoked = () => revokedFor(props.board, props.run.botId);
  const running = () => !FINAL_RESEARCH_STATUSES.includes(props.run.status);
  const messages = () => props.conversations.messages(props.run.id);
  const childTabs = () =>
    props.run.childThreadId
      ? (props.browserTabs ?? []).filter((tab) => tab.ownerThreadId === props.run.childThreadId)
      : [];

  createEffect(() => {
    const runId = props.run.id;
    setError("");
    void props.conversations.load(runId);
  });

  async function act(action: () => Promise<unknown>, fallback: string): Promise<void> {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      await action();
      const board = await window.openbot.research.board();
      props.onBoardChange?.(board);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  const isRevoked = (page: ResearchPage) =>
    page.state === "revoked" || revoked().includes(page.url);
  const pageState = (page: ResearchPage): ResearchPageState =>
    isRevoked(page) ? "revoked" : page.state;

  return (
    <section
      class="child-session-pane"
      aria-label={`Subagent: ${props.run.question}`}
      data-testid="child-session-pane"
      data-run-id={props.run.id}
    >
      <header class="subagents-header child-session-header">
        <button
          type="button"
          class="agent-settings-nav-button"
          aria-label="Back to subagents"
          onClick={() => props.onBack()}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            class="settings-back-icon fill-none stroke-current"
          >
            <path
              d="m12.5 4-6 6 6 6"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
        <h2 title={props.run.question}>{props.run.question}</h2>
        <SubagentStatusChip status={props.run.status} />
        <Show when={props.onAddToGroup}>
          <AddToGroupButton
            class="agent-settings-nav-button"
            onClick={() => props.onAddToGroup?.(addResearchRequest(props.run))}
          />
        </Show>
      </header>

      <div class="child-session-scroll">
        <section class="child-session-summary" aria-label="Subagent details">
          <ResearchRoute run={props.run} agentName={agentName} />
          <small class="child-session-model">
            {props.run.provider} · {props.run.model}
          </small>
          <Show when={running()}>
            <div class="child-session-actions">
              <button
                type="button"
                class="mac-permission-action"
                aria-label="Cancel research"
                disabled={busy()}
                onClick={() =>
                  void act(
                    () => window.openbot.research.cancel(props.run.id),
                    "Could not cancel the research.",
                  )
                }
              >
                Cancel
              </button>
            </div>
          </Show>
        </section>

        <section class="child-session-pages" aria-label="Pages" data-testid="subagent-pages">
          <h3>Pages</h3>
          <Show when={props.run.pages.length} fallback={<p class="research-none">None yet.</p>}>
            <ul>
              <For each={props.run.pages}>
                {(page) => (
                  <li
                    class="child-session-page"
                    data-testid="subagent-page"
                    data-page-state={pageState(page)}
                  >
                    <span class="child-session-page-copy">
                      <span class="research-source-url" title={page.title ?? page.url}>
                        {page.url}
                      </span>
                      <Show when={page.error}>
                        {(message) => <small class="connection-reason">{message()}</small>}
                      </Show>
                    </span>
                    <span class={`connection-state research-page-${pageState(page)}`}>
                      {PAGE_STATE_LABELS[pageState(page)]}
                    </span>
                    <span class="child-session-page-actions">
                      <button
                        type="button"
                        class="mac-permission-action"
                        aria-label={`Open page ${page.url}`}
                        onClick={() =>
                          void window.openbot.research.openPage(page.url).catch(() => {})
                        }
                      >
                        Open page
                      </button>
                      <Show when={page.capturePath}>
                        <button
                          type="button"
                          class="mac-permission-action"
                          aria-label={`Open capture of ${page.url}`}
                          onClick={() =>
                            void window.openbot.research
                              .openCapture(props.run.id, page.url)
                              .catch(() => {})
                          }
                        >
                          Open capture
                        </button>
                      </Show>
                      <Show when={page.state === "available" && !isRevoked(page)}>
                        <button
                          type="button"
                          class="mac-permission-action"
                          aria-label={`Revoke ${page.url}`}
                          disabled={busy()}
                          onClick={() =>
                            void act(
                              () => window.openbot.research.revoke(props.run.botId, page.url),
                              "Could not revoke the page.",
                            )
                          }
                        >
                          Revoke
                        </button>
                      </Show>
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>

        <Show when={childTabs().length}>
          <section class="child-session-pages" aria-label="Browser tabs">
            <h3>Browser tabs</h3>
            <ul>
              <For each={childTabs()}>
                {(tab) => (
                  <li class="child-session-page">
                    <span class="child-session-page-copy">
                      <span class="research-source-url">{tab.title || tab.url}</span>
                    </span>
                    <span class="child-session-page-actions">
                      <button
                        type="button"
                        class="mac-permission-action"
                        aria-label={`Show tab ${tab.title || tab.url}`}
                        onClick={() => props.onShowBrowserTab?.(tab.id)}
                      >
                        Show
                      </button>
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>

        <Show when={error()}>
          <p class="agent-settings-save-error" role="alert">
            {error()}
          </p>
        </Show>

        <div class="child-session-messages" aria-label="Child session" role="log">
          <Show when={props.run.legacyTranscript?.length && !messages().length}>
            <ol class="research-transcript" data-testid="research-transcript">
              <For each={props.run.legacyTranscript ?? []}>
                {(entry) => (
                  <li class={`research-transcript-${entry.kind}`}>
                    <small>
                      {entry.kind === "tool" ? "Tool" : "Agent"} ·{" "}
                      {new Date(entry.at).toLocaleTimeString()}
                    </small>
                    <p>{entry.text}</p>
                  </li>
                )}
              </For>
            </ol>
          </Show>
          <Show when={props.conversations.error(props.run.id)}>
            {(message) => (
              <p class="agent-settings-save-error" role="alert">
                {message()}
              </p>
            )}
          </Show>
          <Show
            when={props.conversations.loaded(props.run.id) || messages().length}
            fallback={
              <Show when={!props.conversations.error(props.run.id)}>
                <p class="research-none">Loading the child session…</p>
              </Show>
            }
          >
            <MessageList
              messages={messages()}
              bots={props.bots}
              researchBoard={props.board}
              onSelectAgent={props.onSelectAgent}
              onOpenLink={props.onOpenLink}
              onPreview={props.onPreview}
              onAttachmentAction={props.onAttachmentAction}
            />
            <Show when={running()}>
              <div class="child-session-working" role="status" aria-label="Subagent is working">
                <span class="thinking-live-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span>Working</span>
              </div>
            </Show>
          </Show>
        </div>
      </div>
    </section>
  );
}
