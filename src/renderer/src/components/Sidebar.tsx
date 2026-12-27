import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Portal } from "solid-js/web";
import { APP_NAME } from "../../../shared/branding";
import type { GroupState, GroupSummary } from "../../../shared/groups";
import type {
  AccountUsage,
  AccountUsageLimit,
  AgentStatus,
  AppInfo,
  ExternalDestination,
  UpdateStatus,
} from "../../../shared/ipc";
import { AGENT_PROVIDERS, isBetaProvider } from "../../../shared/providers";
import type { BotProfile } from "../data";
import { AgentAvatar } from "./AgentAvatar";
import { BastionMark } from "./BastionMark";
import { markdownPlainText } from "./MessageMarkdown";
import { choosableAgents, ThreadAgentList, threadAgentOf } from "./ThreadAgentPicker";

/** Which list the sidebar shows: the agents, or the standalone threads. */
export type SidebarMode = "agents" | "threads";

interface SidebarProps {
  /** The rows of the list shown: agents only, or threads only (most recent first). */
  bots: BotProfile[];
  /** Default "agents". */
  mode?: SidebarMode;
  activeBotId: string;
  appInfo: AppInfo | null;
  agentStatus: AgentStatus;
  accountUsage: AccountUsage | null;
  updateStatus: UpdateStatus;
  agentStates: Record<string, SidebarAgentState>;
  onSelectBot: (botId: string) => void;
  onCreateBot: () => void;
  /** Why the list's "+" failed, when there is no conversation of that list to show it in. */
  createError?: string | null;
  onEditBot: (botId: string) => void;
  onDeleteBot: (botId: string) => Promise<void>;
  /** How many routines a thread owns: deleting it stops them. */
  routineCount?: (botId: string) => number;
  onRefreshUsage: () => Promise<AccountUsage>;
  onUpdateAction: () => Promise<void>;
  onOpenExternal: (destination: ExternalDestination) => Promise<void>;
  /** Saves a complete backup; resolves once saved or cancelled. */
  onBackupData?: () => Promise<void>;
  /** Picks a backup to restore; the app restarts once the person confirms. */
  onRestoreData?: () => Promise<void>;
  onCollapse: () => void;
  /** Groups, shown with the threads (most recent first). Never in the agent list. */
  groups?: GroupSummary[];
  activeGroupId?: string | null;
  onSelectGroup?: (groupId: string) => void;
  /** With it, the threads list's "+" offers New thread and New group. */
  onCreateGroup?: () => void;
  /** "Add to group…" on an agent or thread row. */
  onAddToGroup?: (botId: string) => void;
  /** "Turn into agent…" on a thread row. */
  onTurnIntoAgent?: (threadId: string) => void;
  /** Every agent: the ones a thread can follow, and the avatars of the ones threads follow. */
  agents?: BotProfile[];
  /** "New thread with an agent…" in the threads list's "+". */
  onCreateThreadWithAgent?: (agentId: string) => void;
  /** Shown in the threads list when the groups file could not be read. */
  groupsNotice?: string | null;
}

type SidebarEntry =
  | { kind: "bot"; id: string; bot: BotProfile }
  | { kind: "group"; id: string; group: GroupSummary };

/** What the Threads list shows: everything, or only one of its two kinds of chat. */
const THREAD_FILTERS = ["all", "threads", "groups"] as const;
type ThreadFilter = (typeof THREAD_FILTERS)[number];
const THREAD_FILTER_LABELS: Record<ThreadFilter, string> = {
  all: "All",
  threads: "Threads",
  groups: "Groups",
};

export type SidebarAgentState =
  | { kind: "working" }
  | { kind: "responded" }
  | { kind: "unread"; count: number };

function providerUsageRow(limit: AccountUsageLimit): { label: string; value: string } {
  const name = limit.provider
    ? `${AGENT_PROVIDERS[limit.provider].label}${isBetaProvider(limit.provider) ? " (Beta)" : ""}`
    : "Provider";
  if (limit.state === "unavailable") {
    return { label: `Usage not reported by ${name}`, value: "—" };
  }
  if (limit.unit === "requests") {
    // Copilot Free has no premium requests; its chat quota is what limits it.
    const chat = limit.id === "copilot-chat";
    const label = chat ? `${name} chat` : `${name} premium requests`;
    if (limit.entitled === null) {
      return { label, value: limit.used == null ? "Unlimited" : `${limit.used} · unlimited` };
    }
    if (limit.entitled === 0 && !chat) return { label, value: "None on this plan" };
    const remaining = limit.primary
      ? Math.max(0, Math.round(100 - limit.primary.usedPercent))
      : null;
    if (remaining === null) return { label, value: "—" };
    const resets = chat ? resetLabel(limit.primary?.resetsAt ?? null) : null;
    return { label, value: resets ? `${remaining}% left · ${resets}` : `${remaining}% left` };
  }
  const window = limit.secondary ?? limit.primary;
  return {
    label: `${name} usage`,
    value: window ? `${Math.max(0, Math.round(100 - window.usedPercent))}% left` : "—",
  };
}

function resetLabel(resetsAt: number | null): string | null {
  if (resetsAt === null) return null;
  const date = new Date(resetsAt * 1_000);
  if (Number.isNaN(date.getTime())) return null;
  return `resets ${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

function sidebarAgentStateLabel(state: SidebarAgentState): string {
  if (state.kind === "working") return "Thinking";
  if (state.kind === "responded") return "Responded";
  return `${state.count} new ${state.count === 1 ? "reply" : "replies"}`;
}

function SidebarAgentIndicator(props: { state: SidebarAgentState }) {
  const unreadCount = () => (props.state.kind === "unread" ? props.state.count : 0);
  return (
    <span
      class={`bot-row-agent-status bot-row-agent-status-${props.state.kind}`}
      aria-hidden="true"
    >
      <Show when={props.state.kind === "working"}>
        <span class="bot-row-thinking-dots">
          <i />
          <i />
          <i />
        </span>
      </Show>
      <Show when={props.state.kind === "responded"}>
        <svg viewBox="0 0 12 12">
          <title>Responded</title>
          <path d="m3 6.2 1.8 1.8L9 3.8" />
        </svg>
      </Show>
      <Show when={props.state.kind === "unread"}>
        <span>{unreadCount()}</span>
      </Show>
    </span>
  );
}

interface BotContextMenu {
  botId: string;
  x: number;
  y: number;
}

function SearchIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="size-4 fill-none stroke-current">
      <circle cx="8.5" cy="8.5" r="5.5" stroke-width="1.6" />
      <path d="m12.7 12.7 3.6 3.6" stroke-width="1.6" stroke-linecap="round" />
    </svg>
  );
}

/** A thread's row mark: a speech bubble in place of an agent's avatar. */
export function ThreadMark(props: { class?: string }) {
  return (
    <span class={`thread-mark ${props.class ?? ""}`} aria-hidden="true">
      <svg aria-hidden="true" viewBox="0 0 20 20">
        <path d="M3.5 5.2a1.7 1.7 0 0 1 1.7-1.7h9.6a1.7 1.7 0 0 1 1.7 1.7v6.6a1.7 1.7 0 0 1-1.7 1.7H9l-3.6 3v-3h-.2a1.7 1.7 0 0 1-1.7-1.7V5.2Z" />
      </svg>
    </span>
  );
}

export function GroupMark(props: { class?: string }) {
  return (
    <span class={`thread-mark group-mark ${props.class ?? ""}`} aria-hidden="true">
      <svg aria-hidden="true" viewBox="0 0 20 20">
        <circle cx="7" cy="7.5" r="2.6" />
        <circle cx="13.4" cy="7.5" r="2.6" />
        <path d="M2.6 15.6c.5-2.4 2.3-3.9 4.4-3.9s3.9 1.5 4.4 3.9M9.6 12.3c.9-.4 1.8-.6 2.9-.6 2.1 0 3.9 1.5 4.4 3.9" />
      </svg>
    </span>
  );
}

/** A group's state; an idle group that already had rounds is "Idle", not "Not started". */
export function groupStateLabel(state: GroupState, roundCount: number): string {
  if (state === "running") return "Running";
  if (state === "paused") return "Paused";
  if (state === "waiting") return "Waiting for you";
  return roundCount > 0 ? "Idle" : "Not started";
}

/** A group's row in the Threads list: its own mark, title, preview and state. */
function GroupRow(props: { group: GroupSummary; active: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      class="bot-row group-row"
      classList={{ "bot-row-active": props.active }}
      aria-pressed={props.active}
      data-group-id={props.group.id}
      onClick={props.onSelect}
    >
      <span class="bot-row-avatar">
        <GroupMark />
      </span>
      <span class="bot-row-copy">
        <span class="bot-row-heading">
          <strong>{props.group.title}</strong>
          <span class="group-row-state">
            {groupStateLabel(props.group.state, props.group.roundCount ?? 0)}
          </span>
        </span>
        <span class="bot-row-preview">
          {props.group.previewByPerson
            ? props.group.preview
            : markdownPlainText(props.group.preview)}
        </span>
      </span>
      <span class="sr-only">Group</span>
    </button>
  );
}

function PlusIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="size-[18px] fill-none stroke-current">
      <path d="M10 4v12M4 10h12" stroke-width="1.5" stroke-linecap="round" />
    </svg>
  );
}

export function SidebarToggleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="sidebar-toggle-icon">
      <rect x="2.75" y="3.25" width="14.5" height="13.5" rx="2.25" />
      <path d="M7.25 3.75v12.5" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      class="bot-context-icon size-4 fill-none stroke-current"
    >
      <path d="m12.6 4.2 3.2 3.2-8.7 8.7-3.8.6.6-3.8 8.7-8.7Z" stroke-width="1.4" />
      <path d="m10.9 5.9 3.2 3.2" stroke-width="1.4" />
    </svg>
  );
}

function DeleteIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      class="bot-context-icon bot-context-danger-icon size-4 fill-none stroke-current"
    >
      <path
        d="M4.5 6.2h11M8 3.8h4M6.2 6.2l.7 9.3h6.2l.7-9.3M8.4 8.7v4.5M11.6 8.7v4.5"
        stroke-width="1.35"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** A person with a plus: a thread becomes an agent. */
export function TurnIntoAgentIcon(props: { class?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      class={`fill-none stroke-current ${props.class ?? ""}`}
      stroke-width="1.4"
      stroke-linecap="round"
    >
      <circle cx="8" cy="7" r="2.9" />
      <path d="M2.8 16c.6-2.8 2.7-4.4 5.2-4.4s4.6 1.6 5.2 4.4M15.3 6v5M12.8 8.5h5" />
    </svg>
  );
}

function UsageIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="account-menu-icon">
      <path d="M4.2 13.9a6.5 6.5 0 1 1 11.6 0" />
      <path d="m10 10 3.1-2.3" />
      <circle cx="10" cy="10" r="1" class="account-menu-icon-fill" />
    </svg>
  );
}

function FeedbackIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="account-menu-icon">
      <path d="M4 5.2h12v8.6H9l-3.5 2.4v-2.4H4V5.2Z" />
      <path d="M7 8.2h6M7 10.8h4" />
    </svg>
  );
}

function MessageIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="account-menu-icon">
      <path d="M3.8 4.8h12.4v10.4H3.8V4.8Z" />
      <path d="m4.5 5.6 5.5 4.2 5.5-4.2" />
    </svg>
  );
}

function UpdateIcon(props: { active: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      class="account-menu-icon"
      classList={{ "account-menu-icon-spinning": props.active }}
    >
      <path d="M15.4 6.8A6 6 0 1 0 16 10" />
      <path d="M15.4 3.8v3h-3" />
    </svg>
  );
}

function BackupIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="account-menu-icon">
      <path d="M10 3.4v8.2M6.8 8.5 10 11.8l3.2-3.3" />
      <path d="M4.4 12.5v3.1h11.2v-3.1" />
    </svg>
  );
}

function RestoreIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="account-menu-icon">
      <path d="M10 11.8V3.6M6.8 6.7 10 3.4l3.2 3.3" />
      <path d="M4.4 12.5v3.1h11.2v-3.1" />
    </svg>
  );
}

export function Sidebar(props: SidebarProps) {
  const [query, setQuery] = createSignal("");
  const [threadFilter, setThreadFilter] = createSignal<ThreadFilter>("all");
  const [contextMenu, setContextMenu] = createSignal<BotContextMenu | null>(null);
  const [deleteTargetId, setDeleteTargetId] = createSignal<string | null>(null);
  const [deleting, setDeleting] = createSignal(false);
  const [deleteError, setDeleteError] = createSignal<string | null>(null);
  const [fadeAtTop, setFadeAtTop] = createSignal(false);
  const [fadeAtBottom, setFadeAtBottom] = createSignal(false);
  const [accountMenuOpen, setAccountMenuOpen] = createSignal(false);
  const [usageLoading, setUsageLoading] = createSignal(false);
  const [accountError, setAccountError] = createSignal<string | null>(null);
  const [newMenuOpen, setNewMenuOpen] = createSignal(false);
  /** The "+" menu shows the agents to start a thread with. */
  const [newWithAgent, setNewWithAgent] = createSignal(false);
  let newButton: HTMLButtonElement | undefined;
  let firstMenuItem: HTMLButtonElement | undefined;
  let botList: HTMLElement | undefined;
  const threads = () => props.mode === "threads";
  const threadAgents = createMemo(() => choosableAgents(props.agents ?? []));
  // Each list starts unfiltered: a search typed for agents never hides threads.
  createEffect(
    on(
      () => props.mode,
      () => {
        setQuery("");
        setThreadFilter("all");
        setContextMenu(null);
        setNewMenuOpen(false);
      },
      { defer: true },
    ),
  );
  // What was just opened or created is never hidden by the filter.
  createEffect(
    on(
      () => [props.activeBotId, props.activeGroupId] as const,
      ([botId, groupId]) => {
        const hidden = groupId ? "threads" : botId ? "groups" : null;
        if (threadFilter() === hidden) setThreadFilter("all");
      },
      { defer: true },
    ),
  );
  const filteredBots = createMemo(() => {
    const normalizedQuery = query().trim().toLowerCase();
    return normalizedQuery
      ? props.bots.filter((bot) =>
          `${bot.name} ${bot.role} ${bot.preview}`.toLowerCase().includes(normalizedQuery),
        )
      : props.bots;
  });
  // One entry per bot or group object, so the rows keep their elements across updates.
  const entryCache = new WeakMap<object, SidebarEntry>();
  function entryFor(item: BotProfile | GroupSummary, kind: SidebarEntry["kind"]): SidebarEntry {
    let entry = entryCache.get(item);
    if (!entry) {
      entry =
        kind === "bot"
          ? { kind: "bot", id: item.id, bot: item as BotProfile }
          : { kind: "group", id: item.id, group: item as GroupSummary };
      entryCache.set(item, entry);
    }
    return entry;
  }
  /** The rows shown: the list's bots, and in Threads the groups too, by last activity. */
  const entries = createMemo<SidebarEntry[]>(() => {
    const shown = threads() ? threadFilter() : "threads";
    const bots = shown === "groups" ? [] : filteredBots().map((bot) => entryFor(bot, "bot"));
    if (shown === "threads" || !props.groups?.length) return bots;
    const normalizedQuery = query().trim().toLowerCase();
    const groups = props.groups
      .filter(
        (group) =>
          !normalizedQuery ||
          `${group.title} ${group.preview}`.toLowerCase().includes(normalizedQuery),
      )
      .map((group) => entryFor(group, "group"));
    const time = (entry: SidebarEntry) =>
      (entry.kind === "group" ? entry.group.updatedAt : entry.bot.updatedAt) ?? "";
    return [...bots, ...groups].sort((left, right) => time(right).localeCompare(time(left)));
  });
  /** Why the list is empty: nothing of what it shows exists yet, or the search found nothing. */
  const emptyText = createMemo(() => {
    const groups = threads() ? (props.groups?.length ?? 0) : 0;
    if (threads() && threadFilter() === "groups") return groups ? "No matches" : "No groups yet";
    if (threads() && threadFilter() === "threads") {
      return props.bots.length ? "No matches" : "No threads yet";
    }
    if (props.bots.length || groups) return "No matches";
    return threads() ? "No threads yet" : "No agents yet";
  });
  const accountEmail = createMemo(() => {
    const auth = props.agentStatus.auth;
    if (auth.kind === "copilot") return auth.login ? `@${auth.login}` : null;
    return auth.kind === "chatgpt" ||
      auth.kind === "claude" ||
      auth.kind === "gemini" ||
      auth.kind === "grok"
      ? auth.email
      : null;
  });
  const accountName = createMemo(() => accountEmail() ?? APP_NAME);
  const accountInitials = createMemo(() => {
    const localPart = accountEmail()?.replace(/^@/, "").split("@")[0] ?? APP_NAME;
    const parts = localPart.split(/[._\-\s]+/).filter(Boolean);
    return (
      parts.length > 1 ? `${parts[0]?.[0]}${parts[1]?.[0]}` : localPart.slice(0, 2)
    ).toUpperCase();
  });
  const codexLimits = createMemo(
    () =>
      props.accountUsage?.limits.filter(
        (limit) =>
          (limit.provider ?? "codex") === "codex" && (limit.state ?? "reported") === "reported",
      ) ?? [],
  );
  /** Rows for the other providers: reported usage, or an explicit "not reported", never 0. */
  const providerUsageRows = createMemo(() =>
    (props.accountUsage?.limits ?? [])
      .filter((limit) => limit.provider && limit.provider !== "codex")
      .map((limit) => ({ id: limit.id, ...providerUsageRow(limit) })),
  );
  const weeklyUsage = createMemo(() => {
    const limit = codexLimits().find((candidate) => candidate.id === "codex") ?? codexLimits()[0];
    if (!limit) return null;
    return (
      [limit.primary, limit.secondary].find((window) => window?.windowDurationMins === 10_080) ??
      limit.secondary ??
      limit.primary
    );
  });
  const weeklyUsageRemaining = createMemo(() => {
    const usage = weeklyUsage();
    return usage ? Math.max(0, Math.round(100 - usage.usedPercent)) : null;
  });
  const deleteTarget = createMemo(() => props.bots.find((bot) => bot.id === deleteTargetId()));
  const updateAvailable = createMemo(() =>
    ["available", "downloading", "ready", "installing"].includes(props.updateStatus.phase),
  );
  const updateBusy = createMemo(() =>
    ["checking", "downloading", "installing"].includes(props.updateStatus.phase),
  );
  const updateLabel = createMemo(() => {
    const status = props.updateStatus;
    const version = status.availableVersion;
    switch (status.phase) {
      case "checking":
        return "Checking for updates…";
      case "available":
        if (status.mode === "notify" && version) return `${APP_NAME} ${version} is available`;
        return "Download update";
      case "downloading":
        return version ? `Downloading ${APP_NAME} ${version}…` : "Downloading update…";
      case "ready":
        return version ? `Restart to update to ${version}` : "Restart to update";
      case "installing":
        return "Restarting…";
      case "up-to-date":
        return "Check for updates";
      case "error":
        return "Check for updates";
      default:
        return "Check for updates";
    }
  });
  const updateDetail = createMemo(() => {
    const status = props.updateStatus;
    if (status.phase === "downloading" && status.progress !== null) {
      return `${Math.round(status.progress)}%`;
    }
    if (status.phase === "available" && status.mode === "notify") return "Download";
    if (status.phase === "ready") return "";
    if (status.availableVersion) return `v${status.availableVersion}`;
    if (status.phase === "up-to-date") return "Up to date";
    return status.currentVersion ? `v${status.currentVersion}` : "";
  });
  const buildLabel = createMemo(() => {
    const info = props.appInfo;
    if (!info) return null;
    const origin = info.origin ? `${info.origin.owner}/${info.origin.repo}` : "Development build";
    return `${APP_NAME} ${info.version} · ${origin}`;
  });
  const popoverError = createMemo(
    () =>
      accountError() ?? (props.updateStatus.phase === "error" ? props.updateStatus.message : null),
  );

  function updateScrollFade() {
    if (!botList) return;
    const remaining = botList.scrollHeight - botList.scrollTop - botList.clientHeight;
    setFadeAtTop(botList.scrollTop > 2);
    setFadeAtBottom(remaining > 2);
  }

  createEffect(() => {
    filteredBots();
    requestAnimationFrame(updateScrollFade);
  });

  onMount(() => {
    const closeMenu = () => {
      setContextMenu(null);
      setNewMenuOpen(false);
      setAccountMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (deleteTargetId()) setDeleteTargetId(null);
      else if (accountMenuOpen()) setAccountMenuOpen(false);
      else closeMenu();
    };
    window.addEventListener("pointerdown", closeMenu);
    window.addEventListener("blur", closeMenu);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("keydown", closeOnEscape);
    const resizeObserver = new ResizeObserver(updateScrollFade);
    if (botList) resizeObserver.observe(botList);
    requestAnimationFrame(updateScrollFade);
    onCleanup(() => {
      resizeObserver.disconnect();
      window.removeEventListener("pointerdown", closeMenu);
      window.removeEventListener("blur", closeMenu);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("keydown", closeOnEscape);
    });
  });

  function openContextMenu(botId: string, x: number, y: number) {
    setDeleteError(null);
    setContextMenu({
      botId,
      x: Math.max(8, Math.min(x, window.innerWidth - 190)),
      y: Math.max(8, Math.min(y, window.innerHeight - 116)),
    });
    requestAnimationFrame(() => firstMenuItem?.focus());
  }

  async function confirmDelete() {
    const botId = deleteTargetId();
    if (!botId || deleting()) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await props.onDeleteBot(botId);
      setDeleteTargetId(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error));
    } finally {
      setDeleting(false);
    }
  }

  async function refreshUsage() {
    if (usageLoading() || props.agentStatus.phase !== "ready") return;
    setUsageLoading(true);
    setAccountError(null);
    try {
      await props.onRefreshUsage();
    } catch (error) {
      setAccountError(error instanceof Error ? error.message : "Usage is unavailable.");
    } finally {
      setUsageLoading(false);
    }
  }

  function toggleAccountMenu() {
    const opening = !accountMenuOpen();
    setAccountMenuOpen(opening);
    setAccountError(null);
    if (opening) void refreshUsage();
  }

  function openExternal(destination: ExternalDestination) {
    setAccountError(null);
    void props
      .onOpenExternal(destination)
      .then(() => setAccountMenuOpen(false))
      .catch((error) =>
        setAccountError(error instanceof Error ? error.message : "Could not open the link."),
      );
  }

  function runDataAction(action: () => Promise<void>, fallback: string) {
    setAccountError(null);
    setAccountMenuOpen(false);
    void action().catch((error) => {
      setAccountMenuOpen(true);
      setAccountError(error instanceof Error ? error.message : fallback);
    });
  }

  function runUpdateAction() {
    setAccountError(null);
    void props
      .onUpdateAction()
      .catch((error) =>
        setAccountError(error instanceof Error ? error.message : "Could not update Bastion."),
      );
  }

  return (
    <aside id="bot-sidebar" aria-label="Bot navigation" class="sidebar panel-edge">
      <div class="window-drag sidebar-topbar">
        <button
          type="button"
          class="sidebar-icon-button sidebar-toggle-button no-drag"
          onClick={props.onCollapse}
          aria-label="Hide sidebar"
          aria-controls="bot-sidebar"
          aria-expanded="true"
          title="Hide sidebar"
        >
          <SidebarToggleIcon />
        </button>
        <button
          ref={(element) => (newButton = element)}
          type="button"
          class="sidebar-icon-button sidebar-new-button no-drag"
          onClick={() => {
            if (threads() && props.onCreateGroup) {
              setNewWithAgent(false);
              setNewMenuOpen((open) => !open);
            } else props.onCreateBot();
          }}
          onPointerDown={(event) => {
            if (threads() && props.onCreateGroup) event.stopPropagation();
          }}
          aria-label={
            threads() ? (props.onCreateGroup ? "New thread or group" : "New thread") : "New agent"
          }
          aria-haspopup={threads() && props.onCreateGroup ? "menu" : undefined}
          aria-expanded={threads() && props.onCreateGroup ? newMenuOpen() : undefined}
          title={
            threads() ? (props.onCreateGroup ? "New thread or group" : "New thread") : undefined
          }
        >
          <PlusIcon />
        </button>
        <Show when={newMenuOpen() && newWithAgent()}>
          <div class="sidebar-new-agents" onPointerDown={(event) => event.stopPropagation()}>
            <ThreadAgentList
              agents={threadAgents()}
              label="New thread with an agent"
              onChoose={(agentId) => {
                setNewMenuOpen(false);
                if (agentId) props.onCreateThreadWithAgent?.(agentId);
              }}
              onClose={() => {
                setNewMenuOpen(false);
                newButton?.focus();
              }}
            />
          </div>
        </Show>
        <Show when={newMenuOpen() && !newWithAgent()}>
          <div
            class="bot-context-menu sidebar-new-menu no-drag"
            role="menu"
            aria-label="New"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setNewMenuOpen(false);
                props.onCreateBot();
              }}
            >
              <span>New thread</span>
            </button>
            <Show when={props.onCreateThreadWithAgent}>
              <button
                type="button"
                role="menuitem"
                disabled={threadAgents().length === 0}
                title={threadAgents().length === 0 ? "Create an agent first" : undefined}
                onClick={() => setNewWithAgent(true)}
              >
                <span>New thread with an agent…</span>
              </button>
            </Show>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setNewMenuOpen(false);
                props.onCreateGroup?.();
              }}
            >
              <span>New group</span>
            </button>
          </div>
        </Show>
      </div>

      <div class="sidebar-search-wrap">
        <label class="search-field">
          <span class="sr-only">Search chats</span>
          <SearchIcon />
          <input
            type="search"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            placeholder="Search"
            aria-label="Search chats"
          />
        </label>
        <Show when={threads() && props.groups}>
          <fieldset class="thread-filter" aria-label="Show in Threads">
            <For each={THREAD_FILTERS}>
              {(filter) => (
                <button
                  type="button"
                  aria-pressed={threadFilter() === filter}
                  onClick={() => setThreadFilter(filter)}
                >
                  {THREAD_FILTER_LABELS[filter]}
                </button>
              )}
            </For>
          </fieldset>
        </Show>
      </div>

      <nav
        ref={(element) => (botList = element)}
        aria-label={threads() ? "Thread list" : "Bot list"}
        class="bot-list"
        classList={{
          "scroll-fade-top": fadeAtTop(),
          "scroll-fade-bottom": fadeAtBottom(),
        }}
        onScroll={() => updateScrollFade()}
      >
        <Show when={props.createError}>
          <p class="sidebar-list-error" role="alert">
            {props.createError}
          </p>
        </Show>
        <Show when={threads() && props.groupsNotice}>
          <p class="sidebar-list-error" role="status">
            {props.groupsNotice}
          </p>
        </Show>
        <Show when={entries().length > 0} fallback={<p class="empty-search">{emptyText()}</p>}>
          <For each={entries()}>
            {(entry) => (
              <Show
                when={entry.kind === "bot" ? entry.bot : undefined}
                keyed
                fallback={
                  <Show when={entry.kind === "group" ? entry.group : undefined} keyed>
                    {(group) => (
                      <GroupRow
                        group={group}
                        active={props.activeGroupId === group.id}
                        onSelect={() => props.onSelectGroup?.(group.id)}
                      />
                    )}
                  </Show>
                }
              >
                {(bot) => (
                  <button
                    type="button"
                    class="bot-row"
                    classList={{
                      "bot-row-active": props.activeBotId === bot.id,
                      "bot-row-menu-open": contextMenu()?.botId === bot.id,
                    }}
                    aria-pressed={props.activeBotId === bot.id}
                    onClick={() => props.onSelectBot(bot.id)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      openContextMenu(bot.id, event.clientX, event.clientY);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) {
                        return;
                      }
                      event.preventDefault();
                      const bounds = event.currentTarget.getBoundingClientRect();
                      openContextMenu(bot.id, bounds.left + 28, bounds.top + 32);
                    }}
                  >
                    <span class="bot-row-avatar">
                      <Show when={threads()} fallback={<AgentAvatar bot={bot} />}>
                        <Show
                          when={threadAgentOf(bot, props.agents ?? [])}
                          fallback={<ThreadMark />}
                        >
                          {(agent) => <AgentAvatar bot={agent()} />}
                        </Show>
                      </Show>
                      <Show when={props.agentStates[bot.id]}>
                        {(state) => <SidebarAgentIndicator state={state()} />}
                      </Show>
                    </span>
                    <span class="bot-row-copy">
                      <span class="bot-row-heading">
                        <strong>{bot.name}</strong>
                        <span>{bot.time}</span>
                      </span>
                      <span class="bot-row-preview">{bot.preview}</span>
                    </span>
                    <Show when={props.agentStates[bot.id]}>
                      {(state) => <span class="sr-only">{sidebarAgentStateLabel(state())}</span>}
                    </Show>
                    <Show when={threadAgentOf(bot, props.agents ?? [])}>
                      {(agent) => <span class="sr-only">Follows {agent().name}</span>}
                    </Show>
                  </button>
                )}
              </Show>
            )}
          </For>
        </Show>
      </nav>

      <div class="sidebar-account">
        <Show when={accountMenuOpen()}>
          <div
            class="account-popover"
            role="menu"
            aria-label="Account menu"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <Show when={props.updateStatus.phase !== "unsupported"}>
              <button
                type="button"
                role="menuitem"
                class="account-menu-row account-update-row"
                onClick={runUpdateAction}
                disabled={updateBusy()}
              >
                <UpdateIcon active={updateBusy()} />
                <span>{updateLabel()}</span>
                <small>{updateDetail()}</small>
              </button>
              <div class="account-menu-separator" />
            </Show>
            <button
              type="button"
              role="menuitem"
              class="account-menu-row"
              onClick={() => void refreshUsage()}
              disabled={usageLoading() || props.agentStatus.phase !== "ready"}
            >
              <UsageIcon />
              <span>{usageLoading() ? "Updating usage…" : "Weekly usage"}</span>
              <small>{weeklyUsageRemaining() === null ? "—" : `${weeklyUsageRemaining()}%`}</small>
            </button>
            <For each={providerUsageRows()}>
              {(row) => (
                <button
                  type="button"
                  role="menuitem"
                  class="account-menu-row"
                  onClick={() => void refreshUsage()}
                  disabled={usageLoading() || props.agentStatus.phase !== "ready"}
                >
                  <UsageIcon />
                  <span>{row.label}</span>
                  <small>{row.value}</small>
                </button>
              )}
            </For>
            <Show when={props.onBackupData && props.onRestoreData}>
              <div class="account-menu-separator" />
              <button
                type="button"
                role="menuitem"
                class="account-menu-row"
                onClick={() =>
                  props.onBackupData &&
                  runDataAction(props.onBackupData, "Could not back up your data.")
                }
              >
                <BackupIcon />
                <span>Back up data…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="account-menu-row"
                onClick={() =>
                  props.onRestoreData &&
                  runDataAction(props.onRestoreData, "Could not restore the backup.")
                }
              >
                <RestoreIcon />
                <span>Restore from backup…</span>
              </button>
            </Show>
            <div class="account-menu-separator" />
            <button
              type="button"
              role="menuitem"
              class="account-menu-row"
              onClick={() => openExternal("feedback")}
            >
              <FeedbackIcon />
              <span>Send feedback</span>
            </button>
            <button
              type="button"
              role="menuitem"
              class="account-menu-row"
              onClick={() => openExternal("message")}
            >
              <MessageIcon />
              <span>Message</span>
            </button>
            <Show when={popoverError()}>
              {(message) => <p class="account-popover-error">{message()}</p>}
            </Show>
            <Show when={buildLabel()}>
              {(label) => (
                <p class="account-popover-build" data-testid="app-build">
                  {label()}
                </p>
              )}
            </Show>
          </div>
        </Show>

        <button
          type="button"
          class="sidebar-footer"
          aria-label="Open account menu"
          aria-expanded={accountMenuOpen()}
          onClick={toggleAccountMenu}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Show when={accountEmail()} fallback={<BastionMark class="profile-bastion-mark" />}>
            <span class="profile-dot">{accountInitials()}</span>
          </Show>
          <span class="profile-copy">
            <strong>{accountName()}</strong>
            <Show when={props.appInfo}>
              {(info) => (
                <span class="sr-only" data-testid="app-version">
                  Version {info().version} · {info().platform}
                </span>
              )}
            </Show>
          </span>
          <Show when={updateAvailable()}>
            <span class="sidebar-update-pill">Update</span>
            <span class="sr-only">Bastion update available</span>
          </Show>
        </button>
      </div>

      <Show when={contextMenu()}>
        {(menu) => (
          <Portal>
            <div
              class="bot-context-menu"
              role="menu"
              aria-label={threads() ? "Thread actions" : "Agent actions"}
              style={{ left: `${menu().x}px`, top: `${menu().y}px` }}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <button
                ref={(element) => (firstMenuItem = element)}
                type="button"
                role="menuitem"
                onClick={() => {
                  const botId = menu().botId;
                  setContextMenu(null);
                  props.onEditBot(botId);
                }}
              >
                <EditIcon />
                <span>{threads() ? "Rename thread" : "Edit agent"}</span>
              </button>
              <Show when={props.onAddToGroup}>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const botId = menu().botId;
                    setContextMenu(null);
                    props.onAddToGroup?.(botId);
                  }}
                >
                  <GroupMark class="bot-context-icon" />
                  <span>Add to group…</span>
                </button>
              </Show>
              <Show when={threads() && props.onTurnIntoAgent}>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const botId = menu().botId;
                    setContextMenu(null);
                    props.onTurnIntoAgent?.(botId);
                  }}
                >
                  <TurnIntoAgentIcon class="bot-context-icon size-4" />
                  <span>Turn into agent…</span>
                </button>
              </Show>
              <div class="bot-context-separator" />
              <button
                type="button"
                role="menuitem"
                class="bot-context-danger"
                onClick={() => {
                  const botId = menu().botId;
                  setContextMenu(null);
                  setDeleteTargetId(botId);
                }}
              >
                <DeleteIcon />
                <span>{threads() ? "Delete thread" : "Delete agent"}</span>
              </button>
            </div>
          </Portal>
        )}
      </Show>

      <Show when={deleteTarget()}>
        {(bot) => (
          <Portal>
            <div
              class="bot-delete-backdrop"
              role="presentation"
              onPointerDown={(event) => {
                if (event.currentTarget === event.target && !deleting()) setDeleteTargetId(null);
              }}
            >
              <section
                class="bot-delete-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="bot-delete-title"
                aria-describedby="bot-delete-description"
              >
                <Show
                  when={threads()}
                  fallback={
                    <AgentAvatar
                      bot={bot()}
                      style={{ width: "44px", height: "44px", "margin-bottom": "15px" }}
                    />
                  }
                >
                  <ThreadMark class="thread-mark-large" />
                </Show>
                <h2 id="bot-delete-title">Delete {bot().name}?</h2>
                <Show
                  when={threads()}
                  fallback={
                    <p id="bot-delete-description">
                      This removes the agent, its Bastion queue, and managed files used only by that
                      conversation. Its workspace and CLI history stay on your Mac.
                    </p>
                  }
                >
                  <p id="bot-delete-description">
                    This stops the thread's work and removes its conversation, its research and its
                    workspace folder.
                    <Show when={props.routineCount?.(bot().id)}>
                      {(count) =>
                        count() === 1
                          ? " Its routine stops; you can point it to another agent or thread in Routines."
                          : ` Its ${count()} routines stop; you can point them to another agent or thread in Routines.`
                      }
                    </Show>
                  </p>
                </Show>
                <Show when={deleteError()}>
                  {(message) => <p class="bot-delete-error">{message()}</p>}
                </Show>
                <div class="bot-delete-actions">
                  <button
                    type="button"
                    disabled={deleting()}
                    onClick={() => setDeleteTargetId(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="bot-delete-confirm"
                    disabled={deleting()}
                    onClick={() => void confirmDelete()}
                  >
                    {deleting() ? "Deleting…" : "Delete"}
                  </button>
                </div>
              </section>
            </div>
          </Portal>
        )}
      </Show>
    </aside>
  );
}
