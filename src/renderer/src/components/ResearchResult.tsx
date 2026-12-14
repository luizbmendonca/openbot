import { For, Show } from "solid-js";
import {
  RESEARCH_ROUTE_LABELS,
  RESEARCH_STATUS_LABELS,
  type ResearchBoard,
  type ResearchRun,
  resultSections,
  type SupportedFinding,
} from "../../../shared/research";

/** Revoked URLs for the agent that asked for the run. */
export function revokedFor(board: ResearchBoard | null | undefined, botId: string): string[] {
  return board?.revocations[botId] ?? [];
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
      Rota: {RESEARCH_ROUTE_LABELS[props.run.route]}
      {props.run.route === "agent" && props.agentName
        ? ` (${props.agentName(props.run.executorBotId)})`
        : ""}{" "}
      — porque {props.run.reason}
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
          não sustentado
        </span>
      </Show>
      <blockquote class="research-quote">“{props.finding.quote}”</blockquote>
      <span class="research-source">
        <span class="research-source-url" title={page()?.title ?? props.finding.url}>
          Fonte: {props.finding.url}
        </span>
        <button
          type="button"
          class="mac-permission-action"
          aria-label={`Abrir página ${props.finding.url}`}
          onClick={() => props.onOpenPage(props.finding.url)}
        >
          Abrir página
        </button>
        <Show when={page()?.capturePath}>
          <button
            type="button"
            class="mac-permission-action"
            aria-label={`Abrir captura de ${props.finding.url}`}
            onClick={() => props.onOpenCapture(props.run.id, props.finding.url)}
          >
            Abrir captura
          </button>
        </Show>
      </span>
    </>
  );
}

/** Summary, Achados, Contradições and Pendências as they stand now (revocations included). */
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
      <section aria-label="Achados" data-testid="research-findings">
        <h3>Achados</h3>
        <Show when={sections().findings.length} fallback={<p class="research-none">Nenhum.</p>}>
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
      <section aria-label="Contradições" data-testid="research-contradictions">
        <h3>Contradições</h3>
        <Show
          when={sections().contradictions.length}
          fallback={<p class="research-none">Nenhuma.</p>}
        >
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
      <section aria-label="Pendências" data-testid="research-pending">
        <h3>Pendências</h3>
        <Show when={sections().pending.length} fallback={<p class="research-none">Nenhuma.</p>}>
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
  onOpenResearch: (runId: string) => void;
}) {
  const run = () => props.board?.runs.find((candidate) => candidate.id === props.runId);
  const openPage = (url: string) => void window.openbot.research.openPage(url).catch(() => {});
  const openCapture = (runId: string, url: string) =>
    void window.openbot.research.openCapture(runId, url).catch(() => {});
  return (
    <Show
      when={run()}
      fallback={<p class="message-copy research-result-fallback">{props.fallback}</p>}
    >
      {(current) => (
        <article
          class="research-card"
          aria-label="Resultado de pesquisa"
          data-testid="research-result-card"
          data-run-id={current().id}
        >
          <header class="research-card-header">
            <strong>Pesquisa</strong>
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
          <div class="research-card-actions">
            <button
              type="button"
              class="mac-permission-action"
              onClick={() => props.onOpenResearch(current().id)}
            >
              Abrir pesquisa
            </button>
          </div>
        </article>
      )}
    </Show>
  );
}
