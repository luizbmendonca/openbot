import { createResource, createSignal, For, Show } from "solid-js";
import { type MemoryKind, memoryKinds, type TaskMemoryChange } from "../../../shared/task-memory";
import type { BotMessage } from "../data";

export function TaskMemoryPanel(props: { botId: string; messages: BotMessage[] }) {
  const [view, { refetch }] = createResource(
    () => ({ id: props.botId, count: props.messages.length }),
    ({ id }) => window.openbot.agent.readTaskMemory(id),
  );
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
      <Show when={view()}>
        {(memory) => (
          <>
            <label>
              <input
                type="checkbox"
                checked={memory().enabled}
                disabled={busy()}
                onChange={(event) =>
                  void apply({ action: "toggle", enabled: event.currentTarget.checked })
                }
              />{" "}
              Use memory in this conversation
            </label>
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
              each={memory().entries.filter((entry) =>
                [entry.text, entry.sourceId, entry.kind].some((value) =>
                  value.toLocaleLowerCase().includes(search().trim().toLocaleLowerCase()),
                ),
              )}
            >
              {(entry) => (
                <div class="task-memory-entry">
                  <strong>{entry.kind}</strong>
                  <p>{entry.text}</p>
                  <details>
                    <summary>Source · {entry.author}</summary>
                    <p>
                      {props.messages.find((message) => message.id === entry.sourceId)?.body ??
                        "Source unavailable in this conversation."}
                    </p>
                    <small>{entry.sourceId}</small>
                  </details>
                  <Show
                    when={editing() === entry.id}
                    fallback={
                      <div>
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
            <small>
              Forgetting excludes the item from future context. The original stays in the local
              history unless you select erasure.
            </small>
          </>
        )}
      </Show>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
    </section>
  );
}
