import { createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js";
import type { BotProfile } from "../data";
import { AgentAvatar } from "./AgentAvatar";
import { CheckIcon, ChevronDownIcon } from "./ProviderModelPicker";

/** With more agents than this, the list gets a search field. */
const SEARCH_ABOVE = 8;

/** What a thread can follow: agents only, and only once their guided creation is finished. */
export function choosableAgents(bots: BotProfile[]): BotProfile[] {
  return bots.filter((bot) => bot.kind !== "thread" && !bot.setup);
}

/** The agent a thread follows, when it is among `bots`. */
export function threadAgentOf(
  thread: BotProfile | undefined,
  bots: BotProfile[],
): BotProfile | undefined {
  const agentId = thread?.kind === "thread" ? thread.agentId : null;
  return agentId ? bots.find((bot) => bot.id === agentId && bot.kind !== "thread") : undefined;
}

/** The agent a thread's turn started with; `undefined` when it followed none. */
export interface TurnAgent {
  turnId: string;
  agent: BotProfile | undefined;
}

/**
 * The agents to choose from, with the keyboard focus on the current one (or on the search).
 * Used by the thread's header and by the thread list's "New thread with an agent…".
 */
export function ThreadAgentList(props: {
  agents: BotProfile[];
  label: string;
  /** The current choice; `undefined` leaves "No agent" out: there is nothing chosen yet. */
  value?: string | null;
  onChoose: (agentId: string | null) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = createSignal("");
  let root: HTMLDivElement | undefined;
  let search: HTMLInputElement | undefined;
  const listId = createUniqueId();
  const searchable = () => props.agents.length > SEARCH_ABOVE;
  const matches = createMemo(() => {
    const text = searchable() ? query().trim().toLowerCase() : "";
    return text
      ? props.agents.filter((agent) => `${agent.name} ${agent.role}`.toLowerCase().includes(text))
      : props.agents;
  });
  const showNone = () => props.value !== undefined && !(searchable() && query().trim());
  const options = () => [...(root?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];

  onMount(() => {
    requestAnimationFrame(() => {
      const current = options().find((option) => option.getAttribute("aria-selected") === "true");
      (search ?? current ?? options()[0] ?? root)?.focus();
      current?.scrollIntoView?.({ block: "nearest" });
    });
  });

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
      return;
    }
    const inSearch = event.target === search;
    if (event.key === "Enter" && inSearch) {
      event.preventDefault();
      const first = matches()[0];
      if (query().trim() && first) props.onChoose(first.id);
      return;
    }
    if (inSearch && (event.key === "Home" || event.key === "End")) return;
    const items = options();
    const current = items.indexOf(event.target as HTMLElement);
    let next: HTMLElement | undefined;
    if (event.key === "ArrowDown") next = items[(current + 1) % items.length];
    else if (event.key === "ArrowUp") next = items.at(current <= 0 ? -1 : current - 1);
    else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items.at(-1);
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  return (
    <div
      ref={(element) => (root = element)}
      class="thread-agent-popover no-drag"
      role="dialog"
      aria-label={props.label}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <Show when={searchable()}>
        <input
          ref={(element) => (search = element)}
          class="thread-agent-search"
          type="search"
          placeholder="Search agents"
          aria-label="Search agents"
          aria-controls={listId}
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
        />
      </Show>
      <div id={listId} class="provider-model-list" role="listbox" aria-label="Agents">
        <Show when={showNone()}>
          <button
            type="button"
            role="option"
            class="provider-model-option"
            classList={{ "provider-model-option-selected": props.value === null }}
            aria-selected={props.value === null}
            onClick={() => props.onChoose(null)}
          >
            <span class="provider-model-option-name">
              <span>No agent</span>
            </span>
            <Show when={props.value === null}>
              <CheckIcon />
            </Show>
          </button>
        </Show>
        <For each={matches()}>
          {(agent) => (
            <button
              type="button"
              role="option"
              class="provider-model-option"
              classList={{ "provider-model-option-selected": props.value === agent.id }}
              aria-selected={props.value === agent.id}
              title={agent.role || undefined}
              onClick={() => props.onChoose(agent.id)}
            >
              <span class="provider-model-option-name">
                <AgentAvatar bot={agent} />
                <span>{agent.name}</span>
              </span>
              <Show when={props.value === agent.id}>
                <CheckIcon />
              </Show>
            </button>
          )}
        </For>
      </div>
      <Show when={matches().length === 0}>
        <p class="thread-agent-empty">{props.agents.length ? "No matches" : "No agents yet"}</p>
      </Show>
    </div>
  );
}

/**
 * The agent a thread follows, beside its title. It stays available while the thread works: the
 * choice applies from the next message. It always shows the stored choice.
 */
export function ThreadAgentPicker(props: {
  agent: BotProfile | undefined;
  /** Every agent; the ones still being created are left out here. */
  agents: BotProfile[];
  onChange: (agentId: string | null) => void;
}) {
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  let trigger: HTMLButtonElement | undefined;
  const agents = createMemo(() => choosableAgents(props.agents));

  onMount(() => {
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (open() && !root?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    onCleanup(() => window.removeEventListener("pointerdown", closeOnOutsidePointer));
  });

  function close() {
    setOpen(false);
    trigger?.focus();
  }

  return (
    <div
      ref={(element) => (root = element)}
      class="provider-model-picker thread-agent-picker no-drag"
      onFocusOut={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next && !root?.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={(element) => (trigger = element)}
        type="button"
        class="provider-model-trigger"
        aria-label={`Thread agent: ${props.agent?.name ?? "No agent"}`}
        aria-haspopup="dialog"
        aria-expanded={open()}
        title={`${props.agent?.name ?? "No agent"}. Applies from the next message`}
        onClick={() => setOpen(!open())}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open()) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span class="provider-model-trigger-value">
          <Show when={props.agent}>{(agent) => <AgentAvatar bot={agent()} />}</Show>
          <span class="provider-model-trigger-name">{props.agent?.name ?? "No agent"}</span>
        </span>
        <ChevronDownIcon />
      </button>
      <Show when={open()}>
        <ThreadAgentList
          agents={agents()}
          label="Choose thread agent"
          value={props.agent?.id ?? null}
          onChoose={(agentId) => {
            const changed = agentId !== (props.agent?.id ?? null);
            close();
            if (changed) props.onChange(agentId);
          }}
          onClose={close}
        />
      </Show>
    </div>
  );
}
