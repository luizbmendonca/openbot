import { createEffect, createResource, createSignal, For, onCleanup, Show } from "solid-js";
import { type MemoryKind, memoryKinds, type TaskMemoryChange } from "../../../shared/task-memory";
import type { BotMessage } from "../data";

export function TaskMemoryPanel(props: {
  botId: string;
  messages: BotMessage[];
  activeStrategy: string | null | undefined;
  openSourceId?: string;
}) {
  const [inspectSaved, setInspectSaved] = createSignal(false);
  const reading = () =>
    props.activeStrategy === "openbot" || !!props.openSourceId || inspectSaved();
  const [view, { refetch }] = createResource(
    () => reading() && { id: props.botId, count: props.messages.length },
    ({ id }) => window.openbot.agent.readTaskMemory(id),
  );
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    const current = Date.now();
    const deadlines = [...(view()?.entries ?? []), ...(view()?.sharedReferences ?? [])].flatMap(
      (item) => (item.retainUntil ? [Date.parse(item.retainUntil)] : []),
    );
    if (!deadlines.length) return;
    const timer = setTimeout(
      () => {
        setNow(Date.now());
        void refetch();
      },
      Math.max(0, Math.min(2_147_483_647, Math.min(...deadlines) - current)),
    );
    onCleanup(() => clearTimeout(timer));
  });
  const [search, setSearch] = createSignal("");
  const [kind, setKind] = createSignal<MemoryKind>("decision");
  const [text, setText] = createSignal("");
  const [editing, setEditing] = createSignal<string | null>(null);
  const [replacement, setReplacement] = createSignal("");
  const [error, setError] = createSignal("");
  const [eraseOriginal, setEraseOriginal] = createSignal(false);
  const [busy, setBusy] = createSignal(false);

  async function apply(change: TaskMemoryChange) {
    const botId = props.botId;
    setBusy(true);
    setError("");
    try {
      await window.openbot.agent.changeTaskMemory(botId, change);
      if (botId === props.botId) {
        setEditing(null);
        setText("");
        await refetch();
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="agent-settings-model task-memory-panel" aria-label="Task memory">
      <div class="agent-settings-section-heading">
        <strong>Task memory</strong>
      </div>
      <Show when={!reading()}>
        <button type="button" onClick={() => setInspectSaved(true)}>
          View saved OpenBot sources
        </button>
      </Show>
      <Show when={reading() && view()}>
        {(memory) => (
          <>
            <Show
              when={
                props.openSourceId &&
                !memory().sharedReferences?.some((ref) => ref.sourceId === props.openSourceId)
              }
            >
              <p role="status">This source is unavailable in this conversation.</p>
            </Show>
            <Show when={memory().entries.length > 0}>
              <input
                type="search"
                aria-label="Find a memory or source ID"
                value={search()}
                onInput={(e) => setSearch(e.currentTarget.value)}
              />
            </Show>
            <Show when={memory().entries.length > 0}>
              <label>
                <input
                  type="checkbox"
                  checked={eraseOriginal()}
                  onChange={(e) => setEraseOriginal(e.currentTarget.checked)}
                />{" "}
                Also erase linked original text from this conversation when forgetting
              </label>
              <Show when={eraseOriginal()}>
                <small>
                  This removes linked message text and its saved derivatives on this device.
                  Attachments, other conversations, previous backups and provider histories may
                  retain copies.
                </small>
              </Show>
            </Show>
            <For
              each={memory().entries.filter(
                (entry) =>
                  (!entry.retainUntil || Date.parse(entry.retainUntil) > now()) &&
                  [entry.text, entry.sourceId, entry.kind].some((value) =>
                    value.toLocaleLowerCase().includes(search().trim().toLocaleLowerCase()),
                  ),
              )}
            >
              {(entry) => (
                <div class="task-memory-entry">
                  <strong>{entry.kind}</strong>
                  <p>{entry.text}</p>
                  <label>
                    Keep until{" "}
                    <input
                      type="datetime-local"
                      aria-label="Retention deadline"
                      disabled={busy()}
                      value={
                        entry.retainUntil
                          ? new Date(
                              Date.parse(entry.retainUntil) -
                                new Date(entry.retainUntil).getTimezoneOffset() * 60000,
                            )
                              .toISOString()
                              .slice(0, 16)
                          : ""
                      }
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        void apply({
                          action: "retention",
                          entryId: entry.id,
                          retainUntil: value ? new Date(value).toISOString() : null,
                        });
                      }}
                    />
                  </label>
                  <Show
                    when={entry.authority && entry.relatesToOfferId && !entry.authority.revoked}
                  >
                    <button
                      type="button"
                      disabled={busy()}
                      onClick={() => void apply({ action: "consume-purchase", entryId: entry.id })}
                    >
                      Record synthetic purchase
                    </button>
                  </Show>
                  <details>
                    <summary>Source · {entry.author}</summary>
                    <p>
                      {props.messages.find((message) => message.id === entry.sourceId)?.body ??
                        "Source unavailable in this conversation."}
                    </p>
                    <small>{entry.sourceId}</small>
                  </details>
                  <Show
                    when={props.activeStrategy === "openbot" && editing() === entry.id}
                    fallback={
                      <div>
                        <Show when={props.activeStrategy === "openbot"}>
                          <button
                            type="button"
                            disabled={busy()}
                            onClick={() => {
                              setEditing(entry.id);
                              setReplacement(entry.text);
                            }}
                          >
                            Correct
                          </button>
                        </Show>
                        <button
                          type="button"
                          disabled={busy()}
                          onClick={() =>
                            void apply({
                              action: "forget",
                              entryId: entry.id,
                              eraseOriginal: eraseOriginal(),
                            })
                          }
                        >
                          {eraseOriginal() ? "Forget and erase original text" : "Forget"}
                        </button>
                      </div>
                    }
                  >
                    <textarea
                      aria-label="Corrected memory"
                      value={replacement()}
                      maxLength={2000}
                      onInput={(e) => setReplacement(e.currentTarget.value)}
                    />
                    <button
                      type="button"
                      disabled={!replacement().trim() || busy()}
                      onClick={() =>
                        void apply({ action: "correct", entryId: entry.id, text: replacement() })
                      }
                    >
                      Save correction
                    </button>
                    <button type="button" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </Show>
                </div>
              )}
            </For>
            <For
              each={memory().sharedReferences?.filter(
                (ref) => !ref.retainUntil || Date.parse(ref.retainUntil) > now(),
              )}
            >
              {(reference) => (
                <details
                  open={reference.sourceId === props.openSourceId}
                  ref={(element) => {
                    if (reference.sourceId === props.openSourceId)
                      queueMicrotask(() => element.scrollIntoView?.({ block: "center" }));
                  }}
                >
                  <summary>Shared operator source · {reference.sourceId}</summary>
                  <p>{reference.text}</p>
                </details>
              )}
            </For>
            <Show when={props.activeStrategy === "openbot"}>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void apply({ action: "add", kind: kind(), text: text() });
                }}
              >
                <label>
                  Remember as{" "}
                  <select
                    value={kind()}
                    onChange={(e) => setKind(e.currentTarget.value as MemoryKind)}
                  >
                    <For each={memoryKinds}>
                      {(option) => <option value={option}>{option}</option>}
                    </For>
                  </select>
                </label>
                <textarea
                  aria-label="Memory to save"
                  value={text()}
                  maxLength={2000}
                  onInput={(e) => setText(e.currentTarget.value)}
                />
                <button type="submit" disabled={!text().trim() || busy()}>
                  Save memory
                </button>
              </form>
            </Show>
            <Show when={memory().entries.length > 0}>
              <small>
                Forgetting excludes the item from future context. The original stays in the local
                history unless you select erasure.
              </small>
            </Show>
          </>
        )}
      </Show>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
    </section>
  );
}
