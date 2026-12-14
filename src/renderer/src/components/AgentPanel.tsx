import { createMemo, For, type JSX, Show, untrack } from "solid-js";

/** One tab of the agent panel: Subagents, Context and Routines today. */
export interface AgentPanelTab {
  id: string;
  label: string;
  content: () => JSX.Element;
  /** A count beside the label, read inside the tab so a change never rebuilds the content. */
  badge?: () => number;
  /** Highlights the count: something in the tab waits for the person. */
  attention?: () => boolean;
  /** The tab's tooltip, for example what the count means. */
  title?: () => string | undefined;
  /** Read after the count in the tab's accessible name, for example "1 with missed runs". */
  badgeDetail?: () => string | undefined;
}

/** "Routines", "Routines (2)" or "Routines (2, 1 with missed runs)": the badge is aria-hidden. */
export function agentPanelTabName(tab: AgentPanelTab): string {
  const count = tab.badge?.();
  if (!count) return tab.label;
  const detail = tab.badgeDetail?.();
  return `${tab.label} (${count}${detail ? `, ${detail}` : ""})`;
}

/**
 * The right-side panel of an agent, opened from the Subagents button of the conversation header.
 * It keeps the Subagents panel's names so the button, "Open research" and its tests stay as they
 * were; Context and Routines are further tabs of the same panel.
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
  // The content is built once per selected tab: new tab objects (a changed badge, a re-render of
  // the conversation) never rebuild it and lose what the person was typing.
  const activeId = createMemo(() => active()?.id);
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
                title={tab.title?.()}
                aria-label={agentPanelTabName(tab)}
                onClick={() => props.onSelectTab(tab.id)}
              >
                {tab.label}
                <Show when={tab.badge?.()}>
                  {(count) => (
                    <span
                      class="agent-panel-tab-badge"
                      classList={{ "agent-panel-tab-badge-attention": tab.attention?.() === true }}
                      aria-hidden="true"
                      data-testid={`agent-panel-tab-badge-${tab.id}`}
                    >
                      {count()}
                    </span>
                  )}
                </Show>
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
      <Show when={activeId()} keyed>
        {(id) => (
          <div
            id="agent-panel-tabpanel"
            class="agent-panel-content"
            role="tabpanel"
            aria-labelledby={`agent-panel-tab-${id}`}
          >
            {untrack(() => props.tabs.find((tab) => tab.id === id)?.content())}
          </div>
        )}
      </Show>
    </aside>
  );
}
