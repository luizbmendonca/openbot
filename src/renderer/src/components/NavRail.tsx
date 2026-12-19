import { createUniqueId, For, type JSX, Show } from "solid-js";

export type NavSection =
  | "agents"
  | "threads"
  | "workflows"
  | "routines"
  | "results"
  | "connections"
  | "providers"
  | "email";

interface NavRailProps {
  /** The section on screen, or null when none of them is. */
  active: NavSection | null;
  onOpenAgents: () => void;
  /** Whether the agent sidebar the Agents item shows and hides is on screen. */
  agentsSidebarOpen?: boolean;
  /** Shows the thread list in the same sidebar; absent hides the Threads item. */
  onOpenThreads?: () => void;
  /** Whether the sidebar is on screen showing the thread list. */
  threadsSidebarOpen?: boolean;
  onOpenWorkflows?: () => void;
  /** Workflows waiting for the person; 0 shows no badge. */
  workflowsAttention?: number;
  onOpenRoutines: () => void;
  /** Routines waiting for the person (missed runs to run or dismiss); 0 shows no badge. */
  routinesAttention?: number;
  onOpenResults?: () => void;
  onOpenConnections: () => void;
  onOpenProviders: () => void;
  onOpenEmail?: () => void;
}

interface NavRailItem {
  section: NavSection;
  label: string;
  /** Tooltip, when the name alone does not say what the section holds. */
  hint?: string;
  icon: () => JSX.Element;
  onOpen: () => (() => void) | undefined;
  attention?: () => number | undefined;
  attentionLabel?: string;
}

/** Two people: the agents list. */
function AgentsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="nav-rail-icon">
      <circle cx="7.5" cy="7" r="2.8" />
      <path d="M2.8 16c.4-2.7 2.3-4.4 4.7-4.4s4.3 1.7 4.7 4.4" />
      <path d="M12.6 4.4a2.8 2.8 0 0 1 0 5.3" />
      <path d="M14.4 11.9c1.6.5 2.6 1.9 2.8 4.1" />
    </svg>
  );
}

/** A speech bubble: standalone threads, conversations without an agent. */
function ThreadsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="nav-rail-icon">
      <path d="M3.5 5.2a1.7 1.7 0 0 1 1.7-1.7h9.6a1.7 1.7 0 0 1 1.7 1.7v6.6a1.7 1.7 0 0 1-1.7 1.7H9l-3.6 3v-3h-.2a1.7 1.7 0 0 1-1.7-1.7V5.2Z" />
      <path d="M7 7.4h6M7 10h4" />
    </svg>
  );
}

/** Connected nodes: steps that run one after another. */
function WorkflowsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="nav-rail-icon">
      <rect x="2.75" y="3.5" width="5" height="4.5" rx="1" />
      <rect x="12.25" y="3.5" width="5" height="4.5" rx="1" />
      <rect x="7.5" y="12" width="5" height="4.5" rx="1" />
      <path d="M7.75 5.75h4.5M14.75 8v1.5a1 1 0 0 1-1 1H10v1.5" />
    </svg>
  );
}

function RoutinesIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="nav-rail-icon">
      <circle cx="10" cy="10" r="6.5" />
      <path d="M10 6.5V10l2.4 1.6" />
    </svg>
  );
}

/** A tray: what agents delivered. */
function ResultsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="nav-rail-icon">
      <path d="M3.2 11.2 5.3 4.6h9.4l2.1 6.6v4.2H3.2v-4.2Z" />
      <path d="M3.2 11.2h4l.9 1.8h3.8l.9-1.8h4" />
    </svg>
  );
}

function ConnectionsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="nav-rail-icon">
      <path d="M8.2 11.8 11.8 8.2" />
      <path d="M9.4 6.2 10.8 4.8a3 3 0 0 1 4.3 4.3l-1.4 1.4" />
      <path d="M10.6 13.8 9.2 15.2a3 3 0 0 1-4.3-4.3l1.4-1.4" />
    </svg>
  );
}

/** A chip: the AI providers agents run on. */
function ProvidersIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="nav-rail-icon">
      <rect x="5.5" y="5.5" width="9" height="9" rx="1.5" />
      <path d="M8.5 8.5h3v3h-3z" />
      <path d="M8 3v2.5M12 3v2.5M8 14.5V17M12 14.5V17M3 8h2.5M3 12h2.5M14.5 8H17M14.5 12H17" />
    </svg>
  );
}

function EmailIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="nav-rail-icon">
      <rect x="3" y="5" width="14" height="10.5" rx="1.5" />
      <path d="m3.5 6 6.5 5 6.5-5" />
    </svg>
  );
}

/** Agents and Threads show and hide the same left sidebar, each with its own list. */
function sidebarItem(section: NavSection): boolean {
  return section === "agents" || section === "threads";
}

/** The always-visible column of icons at the window's left edge. */
export function NavRail(props: NavRailProps) {
  // Accessors keep each button mounted while the props change.
  const items: NavRailItem[] = [
    { section: "agents", label: "Agents", icon: AgentsIcon, onOpen: () => props.onOpenAgents },
    { section: "threads", label: "Threads", icon: ThreadsIcon, onOpen: () => props.onOpenThreads },
    {
      section: "workflows",
      label: "Workflows",
      icon: WorkflowsIcon,
      onOpen: () => props.onOpenWorkflows,
      attention: () => props.workflowsAttention,
      attentionLabel: "workflows need you",
    },
    {
      section: "routines",
      label: "Routines",
      icon: RoutinesIcon,
      onOpen: () => props.onOpenRoutines,
      attention: () => props.routinesAttention,
      attentionLabel: "missed runs to review",
    },
    { section: "results", label: "Results", icon: ResultsIcon, onOpen: () => props.onOpenResults },
    {
      section: "connections",
      label: "Connections",
      hint: "Connections (MCP servers)",
      icon: ConnectionsIcon,
      onOpen: () => props.onOpenConnections,
    },
    {
      section: "providers",
      label: "Providers",
      icon: ProvidersIcon,
      onOpen: () => props.onOpenProviders,
    },
    { section: "email", label: "Email", icon: EmailIcon, onOpen: () => props.onOpenEmail },
  ];

  return (
    <nav aria-label="Main navigation" class="nav-rail panel-edge">
      <div class="window-drag nav-rail-drag" />
      <div class="nav-rail-items">
        <For each={items}>
          {(item) => {
            const badgeId = createUniqueId();
            return (
              <Show when={item.onOpen()}>
                {(onOpen) => (
                  <button
                    type="button"
                    class="nav-rail-item"
                    aria-label={item.label}
                    title={item.hint ?? item.label}
                    aria-current={props.active === item.section ? "page" : undefined}
                    aria-controls={sidebarItem(item.section) ? "bot-sidebar" : undefined}
                    aria-expanded={
                      item.section === "agents"
                        ? Boolean(props.agentsSidebarOpen)
                        : item.section === "threads"
                          ? Boolean(props.threadsSidebarOpen)
                          : undefined
                    }
                    aria-describedby={item.attention?.() ? badgeId : undefined}
                    onClick={() => onOpen()()}
                  >
                    <item.icon />
                    <Show when={item.attention?.()}>
                      {(count) => (
                        <span id={badgeId} class="nav-rail-badge">
                          <span aria-hidden="true">{count()}</span>
                          <span class="sr-only">
                            {count()} {item.attentionLabel}
                          </span>
                        </span>
                      )}
                    </Show>
                  </button>
                )}
              </Show>
            );
          }}
        </For>
      </div>
    </nav>
  );
}
