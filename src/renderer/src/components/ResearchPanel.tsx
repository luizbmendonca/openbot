import { createEffect, createSignal, For, onMount, Show } from "solid-js";
import {
  FINAL_RESEARCH_STATUSES,
  type ResearchBoard,
  type ResearchPage,
  type ResearchPageState,
  type ResearchRun,
} from "../../../shared/research";
import { ResearchRoute, ResearchSections, ResearchStatusBadge, revokedFor } from "./ResearchResult";

interface ResearchAgent {
  id: string;
  name: string;
}

interface ResearchPanelProps {
  bots: ResearchAgent[];
  board: ResearchBoard | null;
  /** The agent shown first: the focused run's agent, else the active agent. */
  botId?: string;
  /** A run to bring into view and open, e.g. from "Abrir pesquisa" in the conversation. */
  focusRunId?: string | null;
  onBoardChange: (board: ResearchBoard) => void;
  onClose: () => void;
}

const PAGE_STATE_LABELS: Record<ResearchPageState, string> = {
  authorized: "autorizada",
  pending_approval: "aguardando aprovação",
  denied: "negada",
  revoked: "revogada",
};

export function ResearchPanel(props: ResearchPanelProps) {
  const focusedRun = () =>
    props.focusRunId ? props.board?.runs.find((run) => run.id === props.focusRunId) : undefined;
  const [botId, setBotId] = createSignal(
    focusedRun()?.botId ?? props.botId ?? props.bots[0]?.id ?? "",
  );
  const [openTranscripts, setOpenTranscripts] = createSignal<Record<string, boolean>>(
    props.focusRunId ? { [props.focusRunId]: true } : {},
  );
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);

  const agentName = (id: string) =>
    props.bots.find((bot) => bot.id === id)?.name ?? "Agente removido";
  const runs = () =>
    (props.board?.runs ?? [])
      .filter((run) => run.botId === botId())
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const revoked = () => revokedFor(props.board, botId());

  onMount(() => {
    window.openbot.research
      .board()
      .then(props.onBoardChange)
      .catch((cause) => setError(errorMessage(cause, "Não foi possível carregar as pesquisas.")));
  });

  // The focused run may arrive with the first board load.
  let focusApplied = false;
  createEffect(() => {
    const run = focusedRun();
    if (!run || focusApplied) return;
    focusApplied = true;
    setBotId(run.botId);
    queueMicrotask(() =>
      document
        .querySelector(`[data-research-run="${CSS.escape(run.id)}"]`)
        ?.scrollIntoView?.({ block: "nearest" }),
    );
  });

  async function act(action: () => Promise<unknown>, fallback: string): Promise<void> {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      await action();
      props.onBoardChange(await window.openbot.research.board());
    } catch (cause) {
      setError(errorMessage(cause, fallback));
    } finally {
      setBusy(false);
    }
  }

  const isRevoked = (page: ResearchPage) =>
    page.state === "revoked" || revoked().includes(page.url);
  const pageState = (page: ResearchPage): ResearchPageState =>
    isRevoked(page) ? "revoked" : page.state;

  return (
    <main class="initial-setup-screen">
      <section
        class="initial-setup connections-panel routines-panel research-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="research-title"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">Bastion</p>
          <h1 id="research-title">Pesquisas</h1>
          <p class="initial-setup-intro">
            Cada pesquisa roda numa sessão filha que lê só as páginas autorizadas. A conversa do
            agente recebe só o resultado: achados com fonte, contradições e pendências.
          </p>
        </header>

        <label class="research-agent">
          <span>Agente</span>
          <select
            aria-label="Agente"
            value={botId()}
            onChange={(event) => setBotId(event.currentTarget.value)}
          >
            <For each={props.bots}>{(bot) => <option value={bot.id}>{bot.name}</option>}</For>
          </select>
        </label>

        <section class="connections-list" aria-label="Pesquisas do agente">
          <Show
            when={runs().length}
            fallback={<p class="connections-empty">Nenhuma pesquisa deste agente.</p>}
          >
            <ul>
              <For each={runs()}>
                {(run) => (
                  <li
                    class="connection-row research-run"
                    classList={{ "research-run-focused": run.id === props.focusRunId }}
                    data-testid="research-run"
                    data-research-run={run.id}
                  >
                    <span class="connection-copy">
                      <strong class="research-question">{run.question}</strong>
                      <ResearchRoute run={run} agentName={agentName} />
                      <small>
                        {run.provider} · {run.model} · {new Date(run.createdAt).toLocaleString()}
                      </small>
                    </span>
                    <ResearchStatusBadge run={run} />
                    <span class="routine-row-actions">
                      <Show when={!FINAL_RESEARCH_STATUSES.includes(run.status)}>
                        <button
                          type="button"
                          class="mac-permission-action"
                          aria-label={`Cancelar pesquisa ${run.question}`}
                          disabled={busy()}
                          onClick={() =>
                            void act(
                              () => window.openbot.research.cancel(run.id),
                              "Não foi possível cancelar a pesquisa.",
                            )
                          }
                        >
                          Cancelar
                        </button>
                      </Show>
                    </span>

                    <div class="research-run-detail">
                      <section aria-label="Páginas" class="research-pages">
                        <h3>Páginas</h3>
                        <Show
                          when={run.pages.length}
                          fallback={<p class="research-none">Nenhuma.</p>}
                        >
                          <ul>
                            <For each={run.pages}>
                              {(page) => (
                                <li class="research-page" data-testid="research-page">
                                  <span class="connection-copy">
                                    <span class="research-source-url">{page.url}</span>
                                    <Show when={page.why}>
                                      {(why) => <small>Motivo: {why()}</small>}
                                    </Show>
                                    <Show when={page.error}>
                                      {(message) => (
                                        <small class="connection-reason">{message()}</small>
                                      )}
                                    </Show>
                                  </span>
                                  <span class={`connection-state research-page-${pageState(page)}`}>
                                    {PAGE_STATE_LABELS[pageState(page)]}
                                  </span>
                                  <span class="routine-row-actions">
                                    <Show
                                      when={
                                        page.state === "pending_approval" &&
                                        !isRevoked(page) &&
                                        !FINAL_RESEARCH_STATUSES.includes(run.status)
                                      }
                                    >
                                      <button
                                        type="button"
                                        class="mac-permission-action"
                                        aria-label={`Aprovar ${page.url}`}
                                        disabled={busy()}
                                        onClick={() =>
                                          void act(
                                            () => window.openbot.research.approve(run.id, page.url),
                                            "Não foi possível aprovar a página.",
                                          )
                                        }
                                      >
                                        Aprovar
                                      </button>
                                      <button
                                        type="button"
                                        class="mac-permission-action"
                                        aria-label={`Negar ${page.url}`}
                                        disabled={busy()}
                                        onClick={() =>
                                          void act(
                                            () => window.openbot.research.deny(run.id, page.url),
                                            "Não foi possível negar a página.",
                                          )
                                        }
                                      >
                                        Negar
                                      </button>
                                    </Show>
                                    <Show when={page.state === "authorized" && !isRevoked(page)}>
                                      <button
                                        type="button"
                                        class="mac-permission-action"
                                        aria-label={`Revogar ${page.url}`}
                                        disabled={busy()}
                                        onClick={() =>
                                          void act(
                                            () =>
                                              window.openbot.research.revoke(run.botId, page.url),
                                            "Não foi possível revogar a página.",
                                          )
                                        }
                                      >
                                        Revogar
                                      </button>
                                    </Show>
                                    <Show when={page.capturePath}>
                                      <button
                                        type="button"
                                        class="mac-permission-action"
                                        aria-label={`Abrir captura de ${page.url}`}
                                        onClick={() =>
                                          void window.openbot.research
                                            .openCapture(run.id, page.url)
                                            .catch(() => {})
                                        }
                                      >
                                        Abrir captura
                                      </button>
                                    </Show>
                                  </span>
                                </li>
                              )}
                            </For>
                          </ul>
                        </Show>
                      </section>

                      <ResearchSections
                        run={run}
                        revoked={revoked()}
                        onOpenPage={(url) =>
                          void window.openbot.research.openPage(url).catch(() => {})
                        }
                        onOpenCapture={(runId, url) =>
                          void window.openbot.research.openCapture(runId, url).catch(() => {})
                        }
                      />

                      <ChildSession
                        run={run}
                        open={openTranscripts()[run.id] === true}
                        onToggle={() =>
                          setOpenTranscripts((current) => ({
                            ...current,
                            [run.id]: !current[run.id],
                          }))
                        }
                      />
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>

        <Show when={error()}>
          <p class="initial-setup-error" role="alert">
            {error()}
          </p>
        </Show>

        <div class="initial-setup-actions">
          <button type="button" class="initial-setup-secondary" onClick={() => props.onClose()}>
            Fechar
          </button>
        </div>
      </section>
    </main>
  );
}

/** The child session's own record: what it read and said, kept out of the main conversation. */
function ChildSession(props: { run: ResearchRun; open: boolean; onToggle: () => void }) {
  return (
    <section class="research-child" aria-label="Sessão filha">
      <button
        type="button"
        class="mac-permission-action"
        aria-expanded={props.open}
        aria-label={`Sessão filha de ${props.run.question}`}
        onClick={() => props.onToggle()}
      >
        {props.open ? "Ocultar sessão filha" : "Ver sessão filha"}
      </button>
      <Show when={props.open}>
        <Show
          when={props.run.transcript.length}
          fallback={<p class="research-none">A sessão filha ainda não registrou nada.</p>}
        >
          <ol class="research-transcript" data-testid="research-transcript">
            <For each={props.run.transcript}>
              {(entry) => (
                <li class={`research-transcript-${entry.kind}`}>
                  <small>
                    {entry.kind === "tool" ? "Ferramenta" : "Agente"} ·{" "}
                    {new Date(entry.at).toLocaleTimeString()}
                  </small>
                  <p>{entry.text}</p>
                </li>
              )}
            </For>
          </ol>
        </Show>
      </Show>
    </section>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
