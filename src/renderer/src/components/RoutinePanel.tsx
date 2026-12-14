import { createResource, createSignal, For, Index, onCleanup, onMount, Show } from "solid-js";
import type { Routine, RoutineDraft, RoutineRun, RoutinesApi } from "../../../shared/routines";

const initial = (): RoutineDraft => ({
  name: "",
  content: "",
  destination: "local:inbox",
  schedule: null,
  fileId: null,
});
export function RoutinePanel(props: { owner: string; api: RoutinesApi }) {
  const [board, { refetch }] = createResource(
    () => props.owner,
    (id) => props.api.list(id),
  );
  const [targets] = createResource(
    async () => (await window.openbot.operatorTools?.connections()) ?? [],
  );
  const [draft, setDraft] = createSignal<RoutineDraft>(initial());
  const [editing, setEditing] = createSignal<Routine | null>(null);
  const [selectedFile, setSelectedFile] = createSignal("");
  const [key, setKey] = createSignal("");
  const [receipt, setReceipt] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [deadline, setDeadline] = createSignal("");
  const [alternative, setAlternative] = createSignal("");
  const [review, setReview] = createSignal<string | null>(null);
  onMount(() => {
    const timer = setInterval(() => void refetch(), 8_000);
    onCleanup(() => clearInterval(timer));
  });
  const target = (id: string) => {
    const c = targets()?.find((x) => x.id === id);
    return id === "local:inbox"
      ? "Local test inbox"
      : c
        ? `${c.service} · ${c.account} → ${c.target}`
        : id;
  };
  function edit(flow: Routine | null) {
    setEditing(flow);
    setDraft(flow ? { ...flow } : initial());
    setSelectedFile(flow?.fileId ? "Selected file" : "");
    setKey("");
  }
  function patch(next: Partial<RoutineDraft>) {
    setDraft({ ...draft(), ...next });
  }
  function moveStep(index: number, direction: number) {
    const steps = [...(draft().steps ?? [])];
    const [step] = steps.splice(index, 1);
    steps.splice(index + direction, 0, step);
    patch({ steps });
  }
  async function act(action: () => Promise<unknown>) {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      await refetch();
      setBusy(false);
    }
  }
  async function save() {
    const flow = await props.api.save(
      props.owner,
      editing()?.id ?? null,
      editing()?.version ?? 0,
      draft(),
    );
    edit(flow);
  }
  const fromRun = (run: RoutineRun) => board()?.routines.find((f) => f.id === run.routineId);
  return (
    <section class="task-memory-panel agent-settings-model" aria-label="Workflows">
      <strong>Workflows</strong>
      <select
        aria-label="Workflow to edit"
        value={editing()?.id ?? ""}
        onChange={(e) =>
          edit(board()?.routines.find((f) => f.id === e.currentTarget.value) ?? null)
        }
      >
        <option value="">New workflow</option>
        <For each={board()?.routines}>
          {(flow) => (
            <option value={flow.id}>
              {flow.name} · v{flow.version}
            </option>
          )}
        </For>
      </select>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void act(save);
        }}
      >
        <label>
          Name{" "}
          <input
            required
            maxLength={120}
            value={draft().name}
            onInput={(e) => patch({ name: e.currentTarget.value })}
          />
        </label>
        <fieldset>
          <legend>Prepare content</legend>
          <textarea
            aria-label="Publication text"
            value={draft().content}
            onInput={(e) => patch({ content: e.currentTarget.value })}
          />
          <button
            type="button"
            disabled={busy()}
            onClick={() =>
              void act(async () => {
                const file = await props.api.chooseFile(props.owner);
                if (file) {
                  patch({ fileId: file.id });
                  setSelectedFile(file.name);
                }
              })
            }
          >
            {selectedFile() || "Select text file"}
          </button>
          <Show when={draft().fileId}>
            <button
              type="button"
              onClick={() =>
                void act(async () => {
                  const id = draft().fileId;
                  if (id) await props.api.revokeFile(props.owner, id);
                  patch({ fileId: null });
                  setSelectedFile("");
                })
              }
            >
              Revoke file access
            </button>
          </Show>
        </fieldset>
        <fieldset>
          <legend>Content steps</legend>
          <Index each={draft().steps}>
            {(step, index) => {
              const label = () => {
                const current = step();
                return current.kind === "append-file"
                  ? current.name
                  : current.kind === "append-text"
                    ? current.text
                    : current.button;
              };
              const browserStep = () => {
                const current = step();
                return current.kind === "browser-click" ? current : undefined;
              };
              const updateBrowserStep = (change: { url?: string; button?: string }) =>
                patch({
                  steps: draft().steps?.map((s, n) =>
                    n === index && s.kind === "browser-click" ? { ...s, ...change } : s,
                  ),
                });
              return (
                <div class="workflow-step">
                  <Show when={browserStep()}>
                    {(current) => (
                      <>
                        <label>
                          Page URL{" "}
                          <input
                            type="url"
                            required
                            aria-label={`Browser page ${index + 1}`}
                            value={current().url}
                            onInput={(e) => updateBrowserStep({ url: e.currentTarget.value })}
                          />
                        </label>
                        <label>
                          Button name{" "}
                          <input
                            required
                            aria-label={`Browser button ${index + 1}`}
                            value={current().button}
                            onInput={(e) => updateBrowserStep({ button: e.currentTarget.value })}
                          />
                        </label>
                      </>
                    )}
                  </Show>
                  <Show when={step().kind === "append-file"}>
                    <span>{label()}</span>
                  </Show>
                  <Show when={step().kind === "append-text"}>
                    <textarea
                      aria-label={`Text step ${index + 1}`}
                      value={label()}
                      onInput={(e) =>
                        patch({
                          steps: draft().steps?.map((v, n) =>
                            n === index ? { kind: "append-text", text: e.currentTarget.value } : v,
                          ),
                        })
                      }
                    />
                  </Show>
                  <button type="button" disabled={index === 0} onClick={() => moveStep(index, -1)}>
                    Move up
                  </button>
                  <button
                    type="button"
                    disabled={index === (draft().steps?.length ?? 0) - 1}
                    onClick={() => moveStep(index, 1)}
                  >
                    Move down
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void act(async () => {
                        const target = step();
                        if (target.kind === "append-file")
                          await props.api.revokeFile(props.owner, target.fileId);
                        patch({ steps: draft().steps?.filter((_, n) => n !== index) });
                      })
                    }
                  >
                    Remove step
                  </button>
                </div>
              );
            }}
          </Index>
          <button
            type="button"
            onClick={() =>
              patch({ steps: [...(draft().steps ?? []), { kind: "append-text", text: "" }] })
            }
          >
            Add text step
          </button>
          <button
            type="button"
            onClick={() =>
              patch({
                steps: [...(draft().steps ?? []), { kind: "browser-click", url: "", button: "" }],
              })
            }
          >
            Add browser step
          </button>
          <button
            type="button"
            onClick={() =>
              void act(async () => {
                const file = await props.api.chooseFile(props.owner);
                if (file)
                  patch({
                    steps: [
                      ...(draft().steps ?? []),
                      { kind: "append-file", fileId: file.id, name: file.name },
                    ],
                  });
              })
            }
          >
            Add file step
          </button>
        </fieldset>
        <fieldset>
          <legend>Review and deliver</legend>
          <label>
            Destination{" "}
            <select
              value={draft().destination}
              onChange={(e) => patch({ destination: e.currentTarget.value })}
            >
              <option value="local:inbox">Local test inbox</option>
              <For each={targets()?.filter((c) => c.connected || c.id === draft().destination)}>
                {(c) => (
                  <option value={c.id} disabled={!c.connected}>
                    {target(c.id)}
                  </option>
                )}
              </For>
            </select>
          </label>
        </fieldset>
        <label>
          <input
            type="checkbox"
            checked={!!draft().schedule}
            onChange={(e) =>
              patch({
                schedule: e.currentTarget.checked
                  ? {
                      time: "09:00",
                      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                      missed: "skip",
                    }
                  : null,
              })
            }
          />{" "}
          Run daily
        </label>
        <Show when={draft().schedule}>
          {(s) => (
            <>
              <label>
                Time{" "}
                <input
                  type="time"
                  required
                  value={s().time}
                  onInput={(e) => patch({ schedule: { ...s(), time: e.currentTarget.value } })}
                />
              </label>
              <label>
                Time zone{" "}
                <input
                  required
                  value={s().zone}
                  onInput={(e) => patch({ schedule: { ...s(), zone: e.currentTarget.value } })}
                />
              </label>
              <label>
                When offline{" "}
                <select
                  value={s().missed}
                  onChange={(e) =>
                    patch({
                      schedule: {
                        ...s(),
                        missed: e.currentTarget.value === "latest" ? "latest" : "skip",
                      },
                    })
                  }
                >
                  <option value="skip">Skip missed runs</option>
                  <option value="latest">Recover latest occurrence</option>
                </select>
              </label>
            </>
          )}
        </Show>
        <button type="submit" disabled={busy()}>
          Save workflow version
        </button>
      </form>
      <Show when={editing()}>
        {(flow) => (
          <>
            <button
              type="button"
              disabled={busy()}
              onClick={() =>
                void act(() => props.api.trigger(props.owner, flow().id, crypto.randomUUID()))
              }
            >
              Run saved version {flow().version}
            </button>
            <details>
              <summary>Signed webhook</summary>
              <p>
                POST JSON containing id (event UUID), routineId and destination. Sign its exact
                bytes with Ed25519. Put the hex signature in X-OpenBot-Signature.
              </p>
              <textarea
                aria-label="Ed25519 public key (PEM)"
                value={key()}
                onInput={(e) => setKey(e.currentTarget.value)}
              />
              <button
                type="button"
                disabled={busy() || !key().trim()}
                onClick={() =>
                  void act(async () => {
                    await props.api.webhook(props.owner, flow().id, key());
                    setKey("");
                  })
                }
              >
                Set public key
              </button>
              <Show when={board()?.routines.find((r) => r.id === flow().id)?.webhookEnabled}>
                <code>
                  {board()?.webhookOrigin}/routines/{flow().id}
                </code>
                <p>Destination {flow().destination}</p>
                <button
                  type="button"
                  onClick={() => void act(() => props.api.webhook(props.owner, flow().id, null))}
                >
                  Revoke key
                </button>
              </Show>
              <p>{board()?.webhookError}</p>
            </details>
          </>
        )}
      </Show>
      <For each={board()?.runs}>
        {(run) => (
          <div class="task-memory-entry">
            <button
              type="button"
              aria-expanded={review() === run.id}
              onClick={() => {
                setReview(review() === run.id ? null : run.id);
                setDeadline("");
                setAlternative("");
              }}
            >
              {run.name} · v{run.version} · {run.state}
            </button>
            <Show when={review() === run.id}>
              <small>
                {new Date(run.createdAt).toLocaleString()} · {run.trigger} · {run.id}
              </small>
              <strong>{target(run.destination)}</strong>
              <pre>{run.content}</pre>
              <small>SHA-256 {run.sha256}</small>
              <p>{run.detail}</p>
              <Show when={run.receipt}>
                <p>Receipt {run.receipt}</p>
              </Show>
              <Show when={run.state === "browser"}>
                <button
                  type="button"
                  disabled={busy()}
                  onClick={() => void act(() => props.api.advanceBrowser(props.owner, run.id))}
                >
                  {["opened", "paused"].includes(run.browserEvents?.at(-1)?.kind ?? "")
                    ? "Read page and click configured button"
                    : "Open workflow page"}
                </button>
              </Show>
              <Show when={run.state === "awaiting-approval"}>
                <label>
                  Approval deadline (optional)
                  <input
                    type="datetime-local"
                    value={deadline()}
                    onInput={(e) => setDeadline(e.currentTarget.value)}
                  />
                </label>
                <Show
                  when={board()?.runs.some(
                    (other) =>
                      other.id !== run.id &&
                      other.routineId === run.routineId &&
                      other.sha256 === run.sha256 &&
                      other.state === "awaiting-approval",
                  )}
                >
                  <label>
                    Allow one publication from either occurrence
                    <select
                      value={alternative()}
                      onChange={(e) => setAlternative(e.currentTarget.value)}
                    >
                      <option value="">This occurrence only</option>
                      <For
                        each={board()?.runs.filter(
                          (other) =>
                            other.id !== run.id &&
                            other.routineId === run.routineId &&
                            other.sha256 === run.sha256 &&
                            other.state === "awaiting-approval",
                        )}
                      >
                        {(other) => (
                          <option value={other.id}>
                            {other.trigger} · {other.id}
                          </option>
                        )}
                      </For>
                    </select>
                  </label>
                </Show>
                <button
                  disabled={busy()}
                  type="button"
                  onClick={() =>
                    void act(() =>
                      props.api.approve(props.owner, run.id, run.sha256, {
                        expiresAt: deadline() ? new Date(deadline()).getTime() : undefined,
                        alternativeRunId: alternative() || undefined,
                      }),
                    )
                  }
                >
                  Approve this content and destination
                </button>
              </Show>
              <Show when={run.state === "approved"}>
                <Show when={run.approval?.expiresAt}>
                  {(until) => <small>Approved until {new Date(until()).toLocaleString()}</small>}
                </Show>
                <button
                  type="button"
                  disabled={busy()}
                  onClick={() => void act(() => props.api.revokeApproval(props.owner, run.id))}
                >
                  Revoke approval
                </button>
                <button
                  disabled={busy()}
                  type="button"
                  onClick={() => void act(() => props.api.publish(props.owner, run.id))}
                >
                  Publish approved version
                </button>
              </Show>
              <Show when={run.state === "uncertain"}>
                <button
                  disabled={busy()}
                  type="button"
                  onClick={() => void act(() => props.api.reconcile(props.owner, run.id))}
                >
                  Look up receipt
                </button>
                <label>
                  Receipt confirmed at the destination{" "}
                  <input value={receipt()} onInput={(e) => setReceipt(e.currentTarget.value)} />
                </label>
                <button
                  type="button"
                  disabled={busy() || !receipt().trim()}
                  onClick={() =>
                    void act(async () => {
                      await props.api.recordReceipt(props.owner, run.id, receipt());
                      setReceipt("");
                    })
                  }
                >
                  Record operator confirmation
                </button>
              </Show>
              <Show
                when={
                  ["approved", "awaiting-approval", "blocked"].includes(run.state) &&
                  (fromRun(run)?.version !== run.version || run.state === "blocked")
                }
              >
                <button
                  disabled={busy()}
                  type="button"
                  onClick={() => void act(() => props.api.revise(props.owner, run.id))}
                >
                  Review current workflow version
                </button>
              </Show>
            </Show>
          </div>
        )}
      </For>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
    </section>
  );
}
