import { For, Show } from "solid-js";
import {
  RESEARCH_ROUTE_LABELS,
  RESEARCH_STATUS_LABELS,
  type ResearchBoard,
  type ResearchRun,
  type ResearchStatus,
  resultSections,
  type SupportedFinding,
  UNSUPPORTED_LABEL,
} from "../../../shared/research";

/**
 * The delivered result text without its <research_result> frame tags, for when the run is not on
 * the board: the plain sections (Question, Route, Findings, Contradictions, Pending) remain.
 */
export function plainResearchText(text: string): string {
  return text
    .replace(/<\/?\s*research_result\b[^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Revoked URLs for the agent that asked for the run. */
export function revokedFor(board: ResearchBoard | null | undefined, botId: string): string[] {
  return board?.revocations[botId] ?? [];
}

/**
 * A subagent's state as its row shows it. "waiting" is for a child that waits for the person;
 * no research state uses it yet, but anything that waits for the person belongs on the row.
 */
export type SubagentStatus = ResearchStatus | "waiting";

export const SUBAGENT_STATUS_LABELS: Record<SubagentStatus, string> = {
  ...RESEARCH_STATUS_LABELS,
  waiting: "waiting for you",
};

export function SubagentStatusChip(props: { status: SubagentStatus }) {
  return (
    <span
      class={`subagent-status subagent-status-${props.status}`}
      data-testid="subagent-status"
      data-status={props.status}
    >
      <Show when={props.status === "running"}>
        <span class="subagent-status-dot" aria-hidden="true" />
      </Show>
      {SUBAGENT_STATUS_LABELS[props.status]}
    </span>
  );
}

export function ResearchStatusBadge(props: { run: ResearchRun }) {
  return (
    <span
      class={`connection-state research-state research-state-${props.run.status}`}
      data-testid="research-status"
    >
      {RESEARCH_STATUS_LABELS[props.run.status]}
    </span>
  );
}

export function ResearchRoute(props: { run: ResearchRun; agentName?: (botId: string) => string }) {
  return (
    <small class="research-route" data-testid="research-route">
      Route: {RESEARCH_ROUTE_LABELS[props.run.route]}
      {props.run.route === "agent" && props.agentName
        ? ` (${props.agentName(props.run.executorBotId)})`
        : ""}{" "}
      — because {props.run.reason}
    </small>
  );
}

function FindingSource(props: {
  finding: SupportedFinding;
  run: ResearchRun;
  onOpenPage: (url: string) => void;
  onOpenCapture: (runId: string, url: string) => void;
}) {
  const page = () => props.run.pages.find((candidate) => candidate.url === props.finding.url);
  return (
    <>
      <Show when={!props.finding.supported}>
        <span class="research-unsupported" data-testid="research-unsupported">
          {UNSUPPORTED_LABEL}
        </span>
      </Show>
      <blockquote class="research-quote">“{props.finding.quote}”</blockquote>
      <span class="research-source">
        <span class="research-source-url" title={page()?.title ?? props.finding.url}>
          Source: {props.finding.url}
        </span>
        <button
          type="button"
          class="mac-permission-action"
          aria-label={`Open page ${props.finding.url}`}
          onClick={() => props.onOpenPage(props.finding.url)}
        >
          Open page
        </button>
        <Show when={page()?.capturePath}>
          <button
            type="button"
            class="mac-permission-action"
            aria-label={`Open capture of ${props.finding.url}`}
            onClick={() => props.onOpenCapture(props.run.id, props.finding.url)}
          >
            Open capture
          </button>
        </Show>
      </span>
    </>
  );
}

/** Summary, Findings, Contradictions and Pending as they stand now (revocations included). */
export function ResearchSections(props: {
  run: ResearchRun;
  revoked: readonly string[];
  onOpenPage: (url: string) => void;
  onOpenCapture: (runId: string, url: string) => void;
}) {
  const sections = () => resultSections(props.run, props.revoked);
  return (
    <div class="research-sections">
      <Show when={sections().summary}>
        <p class="research-summary">{sections().summary}</p>
      </Show>
      <section aria-label="Findings" data-testid="research-findings">
        <h3>Findings</h3>
        <Show when={sections().findings.length} fallback={<p class="research-none">None.</p>}>
          <ul>
            <For each={sections().findings}>
              {(finding) => (
                <li
                  class="research-finding"
                  classList={{ "research-finding-unsupported": !finding.supported }}
                  data-testid="research-finding"
                >
                  <strong>{finding.claim}</strong>
                  <FindingSource
                    finding={finding}
                    run={props.run}
                    onOpenPage={props.onOpenPage}
                    onOpenCapture={props.onOpenCapture}
                  />
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
      <section aria-label="Contradictions" data-testid="research-contradictions">
        <h3>Contradictions</h3>
        <Show when={sections().contradictions.length} fallback={<p class="research-none">None.</p>}>
          <ul>
            <For each={sections().contradictions}>
              {(contradiction) => (
                <li class="research-contradiction">
                  <strong>{contradiction.topic}</strong>
                  <ul>
                    <For each={contradiction.sides}>
                      {(side) => (
                        <li
                          class="research-finding"
                          classList={{ "research-finding-unsupported": !side.supported }}
                        >
                          <span>{side.claim}</span>
                          <FindingSource
                            finding={side}
                            run={props.run}
                            onOpenPage={props.onOpenPage}
                            onOpenCapture={props.onOpenCapture}
                          />
                        </li>
                      )}
                    </For>
                  </ul>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
      <section aria-label="Pending" data-testid="research-pending">
        <h3>Pending</h3>
        <Show when={sections().pending.length} fallback={<p class="research-none">None.</p>}>
          <ul>
            <For each={sections().pending}>{(item) => <li>{item}</li>}</For>
          </ul>
        </Show>
      </section>
    </div>
  );
}

/**
 * A research result in the conversation, built from the live run so revocations and late state
 * changes show up. Falls back to the delivered text when the run is not on the board.
 */
export function ResearchResultCard(props: {
  runId: string;
  board: ResearchBoard | null | undefined;
  fallback: string;
  agentName?: (botId: string) => string;
  /** Shows "Open research" (the run in the subagents panel); left out inside that panel. */
  onOpenResearch?: (runId: string) => void;
}) {
  const run = () => props.board?.runs.find((candidate) => candidate.id === props.runId);
  const openPage = (url: string) => void window.openbot.research.openPage(url).catch(() => {});
  const openCapture = (runId: string, url: string) =>
    void window.openbot.research.openCapture(runId, url).catch(() => {});
  return (
    <Show
      when={run()}
      fallback={
        <p class="message-copy research-result-fallback" data-testid="research-result-fallback">
          {plainResearchText(props.fallback)}
        </p>
      }
    >
      {(current) => (
        <article
          class="research-card"
          aria-label="Research result"
          data-testid="research-result-card"
          data-run-id={current().id}
        >
          <header class="research-card-header">
            <strong>Research</strong>
            <ResearchStatusBadge run={current()} />
          </header>
          <p class="research-question">{current().question}</p>
          <ResearchRoute run={current()} agentName={props.agentName} />
          <ResearchSections
            run={current()}
            revoked={revokedFor(props.board, current().botId)}
            onOpenPage={openPage}
            onOpenCapture={openCapture}
          />
          <Show when={props.onOpenResearch}>
            {(open) => (
              <div class="research-card-actions">
                <button
                  type="button"
                  class="mac-permission-action"
                  onClick={() => open()(current().id)}
                >
                  Open research
                </button>
              </div>
            )}
          </Show>
        </article>
      )}
    </Show>
  );
}
