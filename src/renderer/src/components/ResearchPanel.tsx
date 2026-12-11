import { createResource, createSignal, For, onCleanup, Show } from "solid-js";
import type { Caller, ResearchMode } from "../../../shared/research";
import { researchResultSections } from "../../../shared/research";

export function ResearchPanel(props: {
  botId: string;
  selectedRun?: string;
  profiles: { id: string; name: string }[];
}) {
  const api = window.openbot?.research;
  if (!api) return null;
  const [runs, { refetch }] = createResource(
    () => ({ botId: props.botId, selectedRun: props.selectedRun }),
    ({ botId }) => api.list(botId),
  );
  const [caller, { refetch: readCaller }] = createResource(
    () => (api ? props.botId : null),
    (id) => api.getCaller(id),
  );
  const [question, setQuestion] = createSignal("");
  const [urls, setUrls] = createSignal("");
  const [mode, setMode] = createSignal<ResearchMode>("auto");
  const [profile, setProfile] = createSignal("");
  const [error, setError] = createSignal("");
  const [budget, setBudget] = createSignal(32000);
  const [seconds, setSeconds] = createSignal(90);
  const timer = setInterval(() => {
    if (runs()?.some((run) => run.status === "running")) void refetch();
  }, 750);
  onCleanup(() => clearInterval(timer));
  async function action(work: () => Promise<unknown>) {
    try {
      setError("");
      await work();
      await refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <Show when={api}>
      <details class="operator-panel" open={Boolean(props.selectedRun)}>
        <summary>Research and delegation</summary>
        <label>
          Who can call this profile
          <select
            value={caller() ?? "both"}
            onChange={(e) =>
              void action(async () => {
                await api.setCaller(props.botId, e.currentTarget.value as Caller);
                await readCaller();
              })
            }
          >
            <option value="both">People and agents</option>
            <option value="people">People</option>
            <option value="agents">Agents</option>
          </select>
        </label>
        <label>
          Research question
          <textarea value={question()} onInput={(e) => setQuestion(e.currentTarget.value)} />
        </label>
        <label>
          Authorized pages, one URL per line
          <textarea value={urls()} onInput={(e) => setUrls(e.currentTarget.value)} />
        </label>
        <label>
          Delegation
          <select value={mode()} onChange={(e) => setMode(e.currentTarget.value as ResearchMode)}>
            <option value="auto">Automatic</option>
            <option value="off">Off</option>
            <option value="required">Required</option>
          </select>
        </label>
        <label>
          Specialist
          <select value={profile()} onChange={(e) => setProfile(e.currentTarget.value)}>
            <option value="">
              {mode() === "auto" ? "Let the agent choose" : "Temporary assistant"}
            </option>
            <For each={props.profiles.filter((p) => p.id !== props.botId)}>
              {(p) => <option value={p.id}>{p.name}</option>}
            </For>
          </select>
        </label>
        <label>
          Combined token budget
          <input
            type="number"
            min="128"
            max="100000"
            value={budget()}
            onInput={(e) => setBudget(e.currentTarget.valueAsNumber)}
          />
        </label>
        <label>
          Time limit (seconds)
          <input
            type="number"
            min="1"
            max="300"
            value={seconds()}
            onInput={(e) => setSeconds(e.currentTarget.valueAsNumber)}
          />
        </label>
        <button
          type="button"
          disabled={!question().trim() || runs()?.some((r) => r.status === "running")}
          onClick={() =>
            void action(() =>
              api.start({
                botId: props.botId,
                question: question(),
                urls: urls()
                  .split(/\r?\n/)
                  .map((s) => s.trim())
                  .filter(Boolean),
                mode: mode(),
                profileId: profile() || undefined,
                tokenLimit: budget(),
                timeoutSeconds: seconds(),
              }),
            )
          }
        >
          Run research
        </button>
        <Show when={error()}>
          <p role="alert">{error()}</p>
        </Show>
        <For each={runs()}>
          {(r) => (
            <details open={r.id === props.selectedRun}>
              <summary>
                {r.status} · {r.question}
              </summary>
              <p>
                {r.route} · {r.reason}
              </p>
              <Show when={r.status !== "running"}>
                <For each={researchResultSections(r)}>
                  {(section) => (
                    <section>
                      <h4>{section.title}</h4>
                      <p class="message-copy">{section.body}</p>
                    </section>
                  )}
                </For>
              </Show>
              <For each={r.urls}>
                {(url) => (
                  <button
                    type="button"
                    onClick={() => void action(() => api.revokePage(props.botId, r.id, url))}
                  >
                    Revoke page · {url}
                  </button>
                )}
              </For>
              <For each={r.sources}>
                {(s) => (
                  <details>
                    <summary>{s.url}</summary>
                    <pre>{s.text}</pre>
                  </details>
                )}
              </For>
              <p>
                Reserved budget {r.reservedTokens} / {r.tokenLimit}. Measured input / output{" "}
                {r.usage
                  .map(
                    (u) => `${u.inputTokens ?? "unavailable"} / ${u.outputTokens ?? "unavailable"}`,
                  )
                  .join(", ") || "unavailable"}
                .
              </p>
              <Show when={["partial", "cancelled"].includes(r.status)}>
                <button
                  type="button"
                  onClick={() =>
                    void action(() => api.start({ ...r, retryOf: r.id, urls: r.urls }))
                  }
                >
                  Retry with remaining budget
                </button>
              </Show>
              <Show when={r.status === "running"}>
                <button
                  type="button"
                  onClick={() => void action(() => api.cancel(props.botId, r.id))}
                >
                  Cancel research
                </button>
              </Show>
              <button
                type="button"
                onClick={() => void action(() => api.revoke(props.botId, r.id))}
              >
                Revoke access and remove evidence
              </button>
            </details>
          )}
        </For>
      </details>
    </Show>
  );
}
