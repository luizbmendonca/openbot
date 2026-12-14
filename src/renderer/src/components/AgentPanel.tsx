import { For, type JSX, Show } from "solid-js";

/** One tab of the agent panel. Context is the only tab today; Subagents can join it. */
export interface AgentPanelTab {
  id: string;
  label: string;
  content: () => JSX.Element;
}

/** The right-side panel of an agent, opened from the conversation header. */
export function AgentPanel(props: {
  tabs: AgentPanelTab[];
  activeTab: string;
  onSelectTab: (id: string) => void;
  onClose: () => void;
  /** The shared right-panel resizer, owned by the conversation that sizes the panel. */
  resizer?: JSX.Element;
}) {
  const active = () => props.tabs.find((tab) => tab.id === props.activeTab) ?? props.tabs[0];
  return (
    <aside id="agent-side-panel" class="agent-settings-panel agent-panel" aria-label="Agent panel">
      {props.resizer}
      <header class="agent-panel-header">
        <div class="agent-panel-tabs" role="tablist" aria-label="Agent panel tabs">
          <For each={props.tabs}>
            {(tab) => (
              <button
                type="button"
                role="tab"
                id={`agent-panel-tab-${tab.id}`}
                class="agent-panel-tab"
                aria-selected={active()?.id === tab.id}
                aria-controls="agent-panel-tabpanel"
                onClick={() => props.onSelectTab(tab.id)}
              >
                {tab.label}
              </button>
            )}
          </For>
        </div>
        <button
          type="button"
          class="agent-settings-nav-button"
          aria-label="Close agent panel"
          onClick={() => props.onClose()}
        >
          <svg aria-hidden="true" viewBox="0 0 20 20" class="size-[14px] fill-none stroke-current">
            <path d="m5 5 10 10M15 5 5 15" stroke-width="1.4" stroke-linecap="round" />
          </svg>
        </button>
      </header>
      <Show when={active()}>
        {(tab) => (
          <div
            id="agent-panel-tabpanel"
            class="agent-panel-content"
            role="tabpanel"
            aria-labelledby={`agent-panel-tab-${tab().id}`}
          >
            {tab().content()}
          </div>
        )}
      </Show>
    </aside>
  );
}

export function AgentPanelIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="size-[14px] fill-none stroke-current">
      <rect x="2.5" y="3.5" width="15" height="13" rx="2" stroke-width="1.3" />
      <path d="M12 3.5v13" stroke-width="1.3" />
    </svg>
  );
}
