import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { AttachmentSummary, BrowserTab } from "../../../shared/ipc";
import {
  RESEARCH_ROUTE_LABELS,
  type ResearchBoard,
  type ResearchRun,
} from "../../../shared/research";
import {
  stepSessionsOf,
  type WorkflowBoard,
  type WorkflowRun,
  type WorkflowStepSession,
} from "../../../shared/workflows";
import type { BotProfile } from "../data";
import { type AddToGroupRequest, addResearchRequest, addStepRequest } from "../groups";
import type { ResearchConversationStore } from "../research-conversations";
import type { WorkflowSessionStore } from "../workflow-sessions";
import { AddToGroupButton } from "./AddToGroupButton";
import { ChildSessionPane } from "./ChildSessionPane";
import { SubagentStatusChip } from "./ResearchResult";
import { WorkflowSessionPane, WorkflowSessionStatusChip } from "./WorkflowSessionPane";

/** Running first, then the newest. */
export function orderSubagentRuns(runs: readonly ResearchRun[]): ResearchRun[] {
  return [...runs].sort((left, right) => {
    const running = Number(right.status === "running") - Number(left.status === "running");
    return running || right.createdAt.localeCompare(left.createdAt);
  });
}

/** A row of the list: a research child session or a workflow step session. */
export type SubagentEntry =
  | { kind: "research"; id: string; createdAt: string; running: boolean; run: ResearchRun }
  | {
      kind: "workflow-step";
      id: string;
      createdAt: string;
      running: boolean;
      session: WorkflowStepSession;
    };

/** Research and step sessions in one list: running first, then the newest. */
export function orderSubagentEntries(
  runs: readonly ResearchRun[],
  sessions: readonly WorkflowStepSession[],
): SubagentEntry[] {
  const entries: SubagentEntry[] = [
    ...runs.map(
      (run): SubagentEntry => ({
        kind: "research",
        id: run.id,
        createdAt: run.createdAt,
        running: run.status === "running",
        run,
      }),
    ),
    ...sessions.map(
      (session): SubagentEntry => ({
        kind: "workflow-step",
        id: session.id,
        createdAt: session.createdAt,
        running: session.status === "running",
        session,
      }),
    ),
  ];
  return entries.sort(
    (left, right) =>
      Number(right.running) - Number(left.running) || right.createdAt.localeCompare(left.createdAt),
  );
}

export function relativeTime(iso: string, now: number): string {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "";
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(time);
}

export interface SubagentsPanelProps {
  /** The agent whose subagents are listed (runs it asked for). */
  botId: string;
  bots: BotProfile[];
  board: ResearchBoard | null | undefined;
  conversations: ResearchConversationStore;
  selectedRunId: string | null;
  /** Workflows board: the sessions of the steps this agent ran are listed with the research. */
  workflowBoard?: WorkflowBoard | null;
  workflowSessions?: WorkflowSessionStore;
  selectedSessionId?: string | null;
  onSelectSession?: (sessionId: string | null) => void;
  browserTabs?: BrowserTab[];
  onSelectRun: (runId: string | null) => void;
  onClose: () => void;
  onShowBrowserTab?: (tabId: string) => void;
  onSelectAgent: (botId: string) => void;
  onOpenLink: (url: string) => void;
  onPreview: (attachment: AttachmentSummary) => void;
  onAttachmentAction: (attachment: AttachmentSummary, action: "open" | "reveal") => void;
  onBoardChange?: (board: ResearchBoard) => void;
  /** "Add to group…" for one of the listed sessions. */
  onAddToGroup?: (request: AddToGroupRequest) => void;
  /** Inside the tabbed agent panel, whose tab strip already names the list and closes it. */
  embedded?: boolean;
}

/**
 * The agent's subagents: one row per research child session and per workflow step session, its
 * chat one click away.
 */
export function SubagentsPanel(props: SubagentsPanelProps) {
  const [now, setNow] = createSignal(Date.now());
  onMount(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    onCleanup(() => window.clearInterval(timer));
  });
  const runs = createMemo(() =>
    orderSubagentRuns((props.board?.runs ?? []).filter((run) => run.botId === props.botId)),
  );
  const selectedRun = createMemo(() =>
    props.selectedRunId ? runs().find((run) => run.id === props.selectedRunId) : undefined,
  );
  const agentName = (id: string) =>
    props.bots.find((bot) => bot.id === id)?.name ?? "Removed agent";
  const stepSessions = createMemo(() =>
    props.workflowBoard && props.workflowSessions
      ? stepSessionsOf(props.workflowBoard, props.botId)
      : [],
  );
  const entries = createMemo(() => orderSubagentEntries(runs(), stepSessions()));
  const selectedSession = createMemo(() =>
    props.selectedSessionId
      ? stepSessions().find((session) => session.id === props.selectedSessionId)
      : undefined,
  );
  const runOfSession = (session: WorkflowStepSession): WorkflowRun | undefined =>
    props.workflowBoard?.runs.find((run) => run.id === session.runId);

  return (
    <Show
      when={!selectedSession() && selectedRun()}
      fallback={
        <Show when={selectedSession()} fallback={list()}>
          {(session) => (
            <Show when={props.workflowSessions}>
              {(sessions) => (
                <WorkflowSessionPane
                  session={session()}
                  run={runOfSession(session())}
                  bots={props.bots}
                  sessions={sessions()}
                  onBack={() => props.onSelectSession?.(null)}
                  onSelectAgent={props.onSelectAgent}
                  onOpenLink={props.onOpenLink}
                  onPreview={props.onPreview}
                  onAttachmentAction={props.onAttachmentAction}
                  onAddToGroup={props.onAddToGroup}
                />
              )}
            </Show>
          )}
        </Show>
      }
    >
      {(run) => (
        <ChildSessionPane
          run={run()}
          board={props.board}
          bots={props.bots}
          conversations={props.conversations}
          browserTabs={props.browserTabs}
          onBack={() => props.onSelectRun(null)}
          onShowBrowserTab={props.onShowBrowserTab}
          onSelectAgent={props.onSelectAgent}
          onOpenLink={props.onOpenLink}
          onPreview={props.onPreview}
          onAttachmentAction={props.onAttachmentAction}
          onBoardChange={props.onBoardChange}
          onAddToGroup={props.onAddToGroup}
        />
      )}
    </Show>
  );

  function list() {
    return (
      <section class="subagents-list-view" aria-label="Subagents list">
        <Show when={!props.embedded}>
          <header class="subagents-header">
            <h2>Subagents</h2>
            <button
              type="button"
              class="agent-settings-nav-button"
              aria-label="Close subagents"
              onClick={() => props.onClose()}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                class="size-[14px] fill-none stroke-current"
              >
                <path d="m5 5 10 10M15 5 5 15" stroke-width="1.4" stroke-linecap="round" />
              </svg>
            </button>
          </header>
        </Show>
        <Show
          when={entries().length}
          fallback={
            <p class="subagents-empty">
              No subagents yet. When this agent delegates research or runs a workflow step, each
              session shows up here.
            </p>
          }
        >
          <ul class="subagents-list" data-testid="subagents-list">
            <For each={entries()}>
              {(entry) => (
                <Show when={entry.kind === "research" ? entry.run : null} fallback={stepRow(entry)}>
                  {(shown) => researchRow(shown())}
                </Show>
              )}
            </For>
          </ul>
        </Show>
      </section>
    );
  }

  function stepRow(entry: SubagentEntry) {
    if (entry.kind !== "workflow-step") return null;
    const { session } = entry;
    return (
      <li class="subagent-item">
        <button
          type="button"
          class="subagent-row"
          data-testid="workflow-session-row"
          data-session-id={session.id}
          data-status={session.status}
          aria-label={`Open workflow step ${session.title}`}
          onClick={() => props.onSelectSession?.(session.id)}
        >
          <span class="subagent-row-top">
            <strong class="subagent-row-title">{session.title}</strong>
            <WorkflowSessionStatusChip status={session.status} />
          </span>
          <span class="subagent-row-meta">
            <span>
              Workflow step
              {session.attempt > 1 ? ` · attempt ${session.attempt}` : ""}
            </span>
            <time dateTime={session.createdAt}>{relativeTime(session.createdAt, now())}</time>
          </span>
        </button>
        <Show when={props.onAddToGroup}>
          <AddToGroupButton
            class="agent-settings-nav-button subagent-row-group"
            label={`Add workflow step ${session.title}, attempt ${session.attempt} to group…`}
            onClick={() => props.onAddToGroup?.(addStepRequest(session))}
          />
        </Show>
      </li>
    );
  }

  function researchRow(run: ResearchRun) {
    return (
      <li class="subagent-item">
        <button
          type="button"
          class="subagent-row"
          data-testid="subagent-row"
          data-run-id={run.id}
          data-status={run.status}
          aria-label={`Open subagent ${run.question}`}
          onClick={() => props.onSelectRun(run.id)}
        >
          <span class="subagent-row-top">
            <strong class="subagent-row-title">{run.question}</strong>
            <SubagentStatusChip status={run.status} />
          </span>
          <span class="subagent-row-meta">
            <span>
              {RESEARCH_ROUTE_LABELS[run.route]}
              {run.route === "agent" ? ` · ${agentName(run.executorBotId)}` : ""}
            </span>
            <time dateTime={run.createdAt}>{relativeTime(run.createdAt, now())}</time>
          </span>
        </button>
        <Show when={props.onAddToGroup}>
          <AddToGroupButton
            class="agent-settings-nav-button subagent-row-group"
            label={`Add research ${run.question} to group…`}
            onClick={() => props.onAddToGroup?.(addResearchRequest(run))}
          />
        </Show>
      </li>
    );
  }
}
