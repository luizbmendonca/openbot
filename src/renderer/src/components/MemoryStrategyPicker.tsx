import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import type { AgentStatus } from "../../../shared/ipc";
import type { ConversationMemoryStrategy } from "../../../shared/task-memory";
import type { BotProfile } from "../data";

export function createConversationMemory(
  bot: () => BotProfile | undefined,
  providerStatus: () => AgentStatus,
) {
  // An unrelated profile update must not reload this selection on every conversation event.
  const chat = createMemo(() => {
    const current = bot();
    return current ? JSON.stringify([current.id, current.model]) : undefined;
  });
  // Reconfigure and disconnect both publish a status, even if the model ID is unchanged.
  const key = createMemo(() => (chat() ? { chat: chat(), status: providerStatus() } : undefined));
  const [result, { mutate, refetch }] = createResource(key, async (identity) => {
    const id = bot()?.id;
    try {
      if (!id) throw new Error("Conversation unavailable.");
      const view = await window.openbot.agent.readMemoryStrategy(id);
      return { identity, view, error: "" };
    } catch (error) {
      return {
        identity,
        view: undefined,
        error: String(error instanceof Error ? error.message : error),
      };
    }
  });
  const [pending, setPending] = createSignal<Record<string, boolean>>({});
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const current = () => (result()?.identity === key() ? result() : undefined);
  const view = () => current()?.view;
  const busy = () => !!pending()[bot()?.id ?? ""];

  async function choose(id: string) {
    const owner = bot()?.id;
    const identity = key();
    if (!owner || !identity || busy() || view()?.selected === id) return;
    setPending((items) => ({ ...items, [owner]: true }));
    setErrors((items) => ({ ...items, [owner]: "" }));
    try {
      const saved = await window.openbot.agent.setMemoryStrategy(owner, id);
      if (key() === identity) mutate({ identity, view: saved, error: "" });
      else if (bot()?.id === owner) await refetch();
    } catch (error) {
      setErrors((items) => ({
        ...items,
        [owner]: error instanceof Error ? error.message : String(error),
      }));
      // The host may already have committed the choice if the response was lost.
      if (bot()?.id === owner) await refetch();
    } finally {
      setPending((items) => ({ ...items, [owner]: false }));
    }
  }

  return {
    view,
    busy,
    choose,
    blocked: () => busy() || !view()?.effective,
    error: () => current()?.error || errors()[bot()?.id ?? ""] || "",
    reload: () => refetch(),
  };
}

export function MemoryStrategyPicker(props: {
  view: ConversationMemoryStrategy | undefined;
  busy: boolean;
  onChoose: (id: string) => void;
}) {
  return (
    <label class="memory-strategy-picker">
      <span>Memory</span>
      <select
        aria-label="Conversation memory strategy"
        disabled={!props.view || props.busy}
        onChange={(event) => {
          const choice = event.currentTarget.value;
          // Keep displaying the confirmed choice until the host commits the new one.
          event.currentTarget.value = props.view?.selected ?? "";
          props.onChoose(choice);
        }}
      >
        <Show when={props.view} fallback={<option value="">…</option>}>
          {(view) => (
            <>
              <Show when={!view().choices.some((choice) => choice.id === view().selected)}>
                <option value={view().selected} selected disabled>
                  {view().selected} (unavailable)
                </option>
              </Show>
              <For each={view().choices}>
                {(choice) => (
                  <option
                    value={choice.id}
                    selected={view().selected === choice.id}
                    disabled={!choice.available}
                    title={choice.reason}
                  >
                    {choice.label}
                    {choice.available
                      ? ""
                      : ` (unavailable${choice.reason ? ` · ${choice.reason}` : ""})`}
                  </option>
                )}
              </For>
            </>
          )}
        </Show>
      </select>
    </label>
  );
}
