import { For, type JSX, Show } from "solid-js";

/** One tab of the agent panel: Subagents and Context today. */
export interface AgentPanelTab {
  id: string;
  label: string;
  content: () => JSX.Element;
}

/**
 * The right-side panel of an agent, opened from the Subagents button of the conversation header.
 * It keeps the Subagents panel's names so the button, "Open research" and its tests stay as they
 * were; Context is a second tab of the same panel.
 */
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
    <aside
      id="subagents-side-panel"
      class="subagents-panel agent-panel"
      aria-label="Subagents"
      data-testid="subagents-panel"
      data-active-tab={active()?.id}
    >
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
          aria-label="Close subagents"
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
