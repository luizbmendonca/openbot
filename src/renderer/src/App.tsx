import { batch, createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { createMutable } from "solid-js/store";
import { APP_NAME } from "../../shared/branding";
import type { EmailBoard, EmailSend } from "../../shared/email";
import type {
  AccountUsage,
  AgentEvent,
  AgentModelOption,
  AgentProviderId,
  AgentSetupDraftPhase,
  AgentStatus,
  AppInfo,
  AppSetupState,
  BotSummary,
  BrowserControlState,
  BrowserTab,
  ConnectionPreview,
  ConnectionSetupSnapshot,
  ConversationSnapshot,
  ConvertThreadInput,
  DirectAddSnapshot,
  McpConnection,
  QueueSnapshot,
  UpdateBotInput,
  UpdateStatus,
} from "../../shared/ipc";
import { DEFAULT_AVATAR_SHAPE, normalizeAvatarShape } from "../../shared/ipc";
import { AGENT_PROVIDER_IDS, providerOfModel } from "../../shared/providers";
import type { ResearchBoard } from "../../shared/research";
import type { RoutineBoard } from "../../shared/routines";
import type { WorkflowBoard, WorkflowRun, WorkflowRunInput } from "../../shared/workflows";
import { AddToGroupDialog } from "./components/AddToGroupDialog";
import type { AgentWritingMode } from "./components/AgentSetupFlow";
import { ConnectionsPanel } from "./components/ConnectionsPanel";
import { Conversation } from "./components/Conversation";
import { EmailConnectorPanel } from "./components/EmailConnectorPanel";
import { EmailSendDialog } from "./components/EmailSendDialog";
import { EmailSendStatus } from "./components/EmailSendStatus";
import { GroupPane } from "./components/GroupPane";
import { InitialSetup } from "./components/InitialSetup";
import { MissedRunsNotice } from "./components/MissedRunsNotice";
import { NavRail, type NavSection } from "./components/NavRail";
import { PanelResizer, readPanelWidth, savePanelWidth } from "./components/PanelResizer";
import { ProvidersPanel } from "./components/ProvidersPanel";
import { ResultsPanel } from "./components/ResultsPanel";
import { RoutinesPanel } from "./components/RoutinesPanel";
import { Sidebar, type SidebarAgentState, type SidebarMode } from "./components/Sidebar";
import { type TurnAgent, threadAgentOf } from "./components/ThreadAgentPicker";
import { TurnIntoAgentDialog } from "./components/TurnIntoAgentDialog";
import { WorkflowSessionPane } from "./components/WorkflowSessionPane";
import { WorkflowsPanel } from "./components/WorkflowsPanel";
import {
  accentForAvatarColor,
  accentForBot,
  type BotMessage,
  type BotProfile,
  formatTime,
  toBotMessages,
} from "./data";
import { createGroupsState } from "./groups";
import { createResearchConversationStore } from "./research-conversations";
import { revealMessage } from "./reveal-message";
import { createWorkflowSessionStore } from "./workflow-sessions";

const FALLBACK_STATUS: AgentStatus = {
  phase: "starting",
  cliVersion: null,
  auth: { kind: "unknown" },
  providers: AGENT_PROVIDER_IDS.map((id) => ({
    id,
    state: "not-started",
    version: null,
    message: null,
  })),
  capabilities: { chat: "unavailable", browser: "unavailable", computerUse: "unavailable" },
  message: "Starting local agent CLIs…",
  fullAccess: true,
};

const FALLBACK_UPDATE_STATUS: UpdateStatus = {
  phase: "unsupported",
  mode: "notify",
  currentVersion: "",
  availableVersion: null,
  progress: null,
  checkedAt: null,
  message: null,
  downloadUrl: null,
};

type PromptEvent = Extract<AgentEvent, { type: "prompt" }>;

/**
 * After a conversation failed to load, it is read again by itself no sooner than this: a failing
 * read never turns into a request loop.
 */
const CONVERSATION_RETRY_MS = 5_000;

interface ConversationLoad {
  inFlight: boolean;
  /** Asked again while a read was in flight: read once more when it ends. */
  again: boolean;
  failedAt: number | null;
  timer?: ReturnType<typeof setTimeout>;
}

const LEFT_PANEL_STORAGE_KEY = "openbot:left-panel-width";
const LEFT_PANEL_COLLAPSED_STORAGE_KEY = "openbot:left-panel-collapsed";
const LEFT_PANEL_DEFAULT = 275;
const LEFT_PANEL_MIN = 220;
const LEFT_PANEL_MAX = 360;

export function App() {
  const [botList, setBotList] = createSignal<BotProfile[]>([]);
  const [modelOptions, setModelOptions] = createSignal<AgentModelOption[]>([]);
  const [activeBotId, setActiveBotId] = createSignal("");
  const [liveMessages, setLiveMessages] = createSignal<Record<string, BotMessage[]>>({});
  const [uiErrors, setUiErrors] = createSignal<Record<string, BotMessage[]>>({});
  const [conversationLoaded, setConversationLoaded] = createSignal<Record<string, boolean>>({});
  const [conversationRevisions, setConversationRevisions] = createSignal<Record<string, number>>(
    {},
  );
  const [activeTurns, setActiveTurns] = createSignal<Record<string, string | null>>({});
  /** The agent each thread's latest turn started with, also for threads not open now. */
  const [turnAgents, setTurnAgents] = createSignal<Record<string, TurnAgent>>({});
  const [unreadReplies, setUnreadReplies] = createSignal<Record<string, number>>({});
  const [recentReplies, setRecentReplies] = createSignal<Record<string, boolean>>({});
  const [queues, setQueues] = createSignal<Record<string, QueueSnapshot>>({});
  const [browserTabs, setBrowserTabs] = createSignal<BrowserTab[]>([]);
  const [activeBrowserTabId, setActiveBrowserTabId] = createSignal<string | null>(null);
  const [browserControlState, setBrowserControlState] = createSignal<BrowserControlState>({
    sessions: [],
  });
  const [agentPickerOpen, setAgentPickerOpen] = createSignal(false);
  const [creatingAgent, setCreatingAgent] = createSignal(false);
  const [creatingThread, setCreatingThread] = createSignal(false);
  /** Why "New thread" failed while no thread was open to show it in. */
  const [threadCreateError, setThreadCreateError] = createSignal<string | null>(null);
  /** The list the left sidebar shows: agents, or standalone threads (Threads in the rail). */
  /** "Turn into agent": the thread, and the agent it follows, as they were when it opened. */
  const [turningThread, setTurningThread] = createSignal<{
    thread: BotProfile;
    agent?: BotProfile;
  } | null>(null);
  const [sidebarMode, setSidebarMode] = createSignal<SidebarMode>("agents");
  const [settingsRequest, setSettingsRequest] = createSignal<{
    botId: string;
    nonce: number;
  } | null>(null);
  const [pendingPrompts, setPendingPrompts] = createSignal<Record<string, PromptEvent | undefined>>(
    {},
  );
  const [appInfo, setAppInfo] = createSignal<AppInfo | null>(null);
  const [agentStatus, setAgentStatus] = createSignal<AgentStatus>(FALLBACK_STATUS);
  const [accountUsage, setAccountUsage] = createSignal<AccountUsage | null>(null);
  const [updateStatus, setUpdateStatus] = createSignal<UpdateStatus>(FALLBACK_UPDATE_STATUS);
  const [leftPanelWidth, setLeftPanelWidth] = createSignal(
    readPanelWidth(LEFT_PANEL_STORAGE_KEY, LEFT_PANEL_DEFAULT, LEFT_PANEL_MIN, LEFT_PANEL_MAX),
  );
  const [leftPanelCollapsed, setLeftPanelCollapsed] = createSignal(
    window.localStorage.getItem(LEFT_PANEL_COLLAPSED_STORAGE_KEY) === "true",
  );
  const [setupState, setSetupState] = createSignal<AppSetupState | null>(null);
  const [setupLoaded, setSetupLoaded] = createSignal(false);
  const [providersOpen, setProvidersOpen] = createSignal(false);
  const [connectionsOpen, setConnectionsOpen] = createSignal(false);
  const [connections, setConnections] = createSignal<McpConnection[]>([]);
  const [connectionSetup, setConnectionSetup] = createSignal<ConnectionSetupSnapshot | null>(null);
  // The connection preview the screen or the assistant opened; it works with the chat closed.
  const [connectionPreview, setConnectionPreview] = createSignal<ConnectionPreview | null>(null);
  const [directFlow, setDirectFlow] = createSignal<DirectAddSnapshot | null>(null);
  // The catalog entry the setup assistant asked to open in the add dialog (catalog-open).
  const [catalogEntry, setCatalogEntry] = createSignal<string | null>(null);
  const [routinesOpen, setRoutinesOpen] = createSignal(false);
  const [routineBoard, setRoutineBoard] = createSignal<RoutineBoard | null>(null);
  // The missed runs whose notice was dismissed: kept here, since the notice unmounts while the
  // Routines panel is open.
  const [dismissedMissedRuns, setDismissedMissedRuns] = createSignal("");
  /**
   * Shows a routine board unless a newer one is already shown: a board the window fetched can
   * arrive after a change the service pushed, and must not hide what that change showed.
   */
  const applyRoutineBoard = (board: RoutineBoard) =>
    setRoutineBoard((current) => (current && board.revision < current.revision ? current : board));
  const [workflowsOpen, setWorkflowsOpen] = createSignal(false);
  const [workflowBoard, setWorkflowBoard] = createSignal<WorkflowBoard | null>(null);
  /** The routine "Use in workflow" was clicked on: the Workflows editor opens prefilled with it. */
  const [workflowRoutineId, setWorkflowRoutineId] = createSignal<string | null>(null);
  /** The run "Open run" was clicked on in Results: Workflows opens on it. */
  const [workflowRunId, setWorkflowRunId] = createSignal<string | null>(null);
  const [resultsOpen, setResultsOpen] = createSignal(false);
  const researchConversations = createResearchConversationStore();
  const workflowSessions = createWorkflowSessionStore();
  const [stepSessionRequest, setStepSessionRequest] = createSignal<{
    botId: string;
    sessionId: string;
    nonce: number;
  } | null>(null);
  /** The research "Open research" was clicked on in a run: its agent's Subagents tab opens on it. */
  const [researchRequest, setResearchRequest] = createSignal<{
    botId: string;
    runId: string;
    nonce: number;
  } | null>(null);
  /**
   * A step session opened after its agent was deleted: there is no agent to open it beside, so
   * it shows on its own, as saved. `fromResults` tells where Back returns to.
   */
  const [savedStepSession, setSavedStepSession] = createSignal<{
    runId: string;
    sessionId: string;
    fromResults: boolean;
  } | null>(null);
  const savedStepSessionShown = createMemo(() => {
    const request = savedStepSession();
    const run = request ? workflowBoard()?.runs.find((item) => item.id === request.runId) : null;
    const session = run?.sessions.find((item) => item.id === request?.sessionId);
    return run && session ? { run, session } : null;
  });
  const [researchBoard, setResearchBoard] = createSignal<ResearchBoard | null>(null);
  const [emailOpen, setEmailOpen] = createSignal(false);
  const [emailBoard, setEmailBoard] = createSignal<EmailBoard | null>(null);
  const [emailDialog, setEmailDialog] = createSignal<{ botId: string; messageId: string } | null>(
    null,
  );
  /** Groups: their own list and pane, shown with the threads; never bots. */
  const groups = createGroupsState();
  /** The open group, while the Threads list is shown. */
  const shownGroupId = () => (sidebarMode() === "threads" ? groups.activeGroupId() : null);
  const pendingConversationSnapshots = new Map<string, ConversationSnapshot>();
  const recentReplyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const conversationLoads = new Map<string, ConversationLoad>();
  let conversationFrame: number | undefined;

  /** Every agent: the records that are not standalone threads, in the stored order. */
  const agents = createMemo(() => botList().filter((bot) => bot.kind !== "thread"));
  /** The standalone threads, most recent first. */
  const threads = createMemo(() =>
    botList()
      .filter((bot) => bot.kind === "thread")
      .sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "")),
  );
  /** The name of an agent or thread; null once it was deleted. */
  const botName = (botId: string) => botList().find((bot) => bot.id === botId)?.name ?? null;
  const activeBot = createMemo(
    () => botList().find((bot) => bot.id === activeBotId()) ?? agents()[0],
  );
  // The conversation last open in each list, to come back to it when the list is shown again.
  let lastAgentId = "";
  let lastThreadId = "";
  createEffect(() => {
    const bot = activeBot();
    if (!bot) return;
    if (bot.kind === "thread") lastThreadId = bot.id;
    else lastAgentId = bot.id;
  });
  const activeEmailSends = createMemo(() => {
    const botId = activeBot()?.id;
    const sends: Record<string, EmailSend> = {};
    for (const send of emailBoard()?.sends ?? []) {
      if (send.botId === botId && send.replyMessageId) sends[send.replyMessageId] ??= send;
    }
    return sends;
  });
  /** Routine sends by occurrence id, for the email chip of each occurrence. */
  const routineEmailSends = createMemo(() => {
    const sends: Record<string, EmailSend> = {};
    for (const send of emailBoard()?.sends ?? []) {
      if (send.source.kind === "routine") sends[send.source.occurrenceId] ??= send;
    }
    return sends;
  });
  /** Workflow result sends by key (a run's emailKey), for the chip on a run and in Results. */
  const workflowEmailSends = createMemo(() => {
    const sends: Record<string, EmailSend> = {};
    for (const send of emailBoard()?.sends ?? []) {
      if (send.source.kind === "workflow") sends[send.key] ??= send;
    }
    return sends;
  });
  const activeMessages = createMemo(() => {
    const bot = activeBot();
    if (!bot) return [];
    const messages = liveMessages()[bot.id] ?? [];
    // The latest failed message shows its reason itself: no card repeats it. An agent's message
    // shows no status, so after one the card stays.
    const shown = messages
      .filter((message) => message.status === "Failed" || message.kind === "exchange")
      .at(-1)?.failureReason;
    return [...messages, ...(uiErrors()[bot.id] ?? []).filter((message) => message.body !== shown)];
  });

  onMount(() => {
    const unsubscribe = window.openbot.agent.onEvent(handleAgentEvent);
    const unsubscribeUpdate = window.openbot.update.onEvent(setUpdateStatus);
    onCleanup(() => {
      unsubscribe();
      unsubscribeUpdate();
      if (conversationFrame !== undefined) cancelAnimationFrame(conversationFrame);
      for (const timer of recentReplyTimers.values()) clearTimeout(timer);
      recentReplyTimers.clear();
      for (const load of conversationLoads.values()) if (load.timer) clearTimeout(load.timer);
      conversationLoads.clear();
    });
    void Promise.resolve()
      .then(() => window.openbot.email.board())
      .then(setEmailBoard)
      .catch(() => undefined);
    // A connection preview survives a reload of the window: show the current one again (an event
    // that arrived meanwhile is newer and wins).
    void Promise.resolve()
      .then(() => window.openbot.connections?.currentProposal?.())
      .then((preview) => {
        if (preview && connectionPreview() === null) setConnectionPreview(preview);
      })
      .catch(() => undefined);
    // Loaded at once so missed routine runs show on the Routines menu entry.
    void Promise.resolve()
      .then(() => window.openbot.routines.board())
      .then(applyRoutineBoard)
      .catch(() => undefined);
    // Loaded at once so workflows that need review show on the Workflows menu entry.
    void Promise.resolve()
      .then(() => window.openbot.workflows.board())
      .then(setWorkflowBoard)
      .catch(() => undefined);
    void window.openbot.update
      .getStatus()
      .then(setUpdateStatus)
      .catch(() => undefined);
    void window.openbot
      .getSetupState()
      .then(setSetupState)
      .finally(() => setSetupLoaded(true));

    void Promise.all([
      window.openbot
        .getAppInfo()
        .then(setAppInfo)
        .catch(() =>
          setAppInfo({ name: APP_NAME, version: "unavailable", platform: "darwin", origin: null }),
        ),
      window.openbot.agent
        .getStatus()
        .then(setAgentStatus)
        .catch(() => undefined),
      window.openbot.agent
        .listModels()
        .then(setModelOptions)
        .catch(() => undefined),
      window.openbot.agent
        .listBots()
        .then(applyStoredBots)
        .catch((error) => {
          setAgentStatus((current) => ({ ...current, message: String(error) }));
        }),
    ]);
    // Research result cards and the subagents panel render from the live board.
    void window.openbot.research
      ?.board()
      .then(setResearchBoard)
      .catch(() => undefined);
    void window.openbot.browser
      .listTabs()
      .then((tabs) => {
        setBrowserTabs(tabs);
        setActiveBrowserTabId((current) => current ?? tabs[0]?.id ?? null);
      })
      .catch(() => undefined);
    void window.openbot.browser
      .getControlState()
      .then(setBrowserControlState)
      .catch(() => undefined);
  });

  // Only whether chat is ready, or whether the active agent's own provider is available, reloads
  // the conversation: a provider flapping between checking and failed must not re-read it each time.
  const chatReady = createMemo(() => agentStatus().phase === "ready");
  const activeProviderAvailable = createMemo(() => {
    const model = activeBot()?.model;
    if (!model) return false;
    const provider = providerOfModel(model);
    return (
      (agentStatus().providers ?? []).find((candidate) => candidate.id === provider)?.state ===
      "available"
    );
  });
  createEffect(() => {
    const botId = activeBotId();
    chatReady();
    activeProviderAvailable();
    if (!botId) return;
    loadConversation(botId);
  });

  /**
   * Reads an agent's conversation and queue: one read per agent at a time, and after a failed
   * read the next one waits CONVERSATION_RETRY_MS, so an error never re-triggers a read loop.
   */
  function loadConversation(botId: string) {
    // A deleted agent or thread is never read again: the backend would bring it back.
    if (!botList().some((bot) => bot.id === botId)) return;
    let load = conversationLoads.get(botId);
    if (!load) {
      load = { inFlight: false, again: false, failedAt: null };
      conversationLoads.set(botId, load);
    }
    const current = load;
    if (current.inFlight) {
      current.again = true;
      return;
    }
    if (current.timer) return;
    const wait =
      current.failedAt === null ? 0 : current.failedAt + CONVERSATION_RETRY_MS - Date.now();
    if (wait > 0) {
      current.timer = setTimeout(() => {
        current.timer = undefined;
        loadConversation(botId);
      }, wait);
      return;
    }
    current.inFlight = true;
    void Promise.all([
      window.openbot.agent.readConversation(botId),
      window.openbot.agent.listQueue(botId),
    ])
      .then(([snapshot, queue]) => {
        current.failedAt = null;
        if (!botList().some((bot) => bot.id === botId)) return;
        setQueues((queues) => ({ ...queues, [botId]: queue }));
        scheduleConversation(snapshot);
      })
      .catch((error) => {
        current.failedAt = Date.now();
        if (!botList().some((bot) => bot.id === botId)) return;
        appendUiError(botId, error, "Load failed");
        // A first load that fails still shows its error card, and reads once more by itself
        // after the backoff, through the same one-in-flight and backoff rules.
        if (conversationLoaded()[botId] === true) return;
        setConversationLoaded((loaded) => ({ ...loaded, [botId]: true }));
        if (current.timer) return;
        current.timer = setTimeout(() => {
          current.timer = undefined;
          if (conversationLoads.get(botId) === current) loadConversation(botId);
        }, CONVERSATION_RETRY_MS);
      })
      .finally(() => {
        current.inFlight = false;
        if (!current.again) return;
        current.again = false;
        loadConversation(botId);
      });
  }

  function handleAgentEvent(event: AgentEvent) {
    switch (event.type) {
      case "status":
        setAgentStatus(event.status);
        if (event.status.phase === "ready") {
          void window.openbot.agent
            .listModels()
            .then(setModelOptions)
            .catch(() => undefined);
        }
        return;
      case "usage-changed":
        setAccountUsage(event.usage);
        return;
      case "bots-changed":
        applyStoredBots(event.bots);
        return;
      case "conversation":
        scheduleConversation(event.snapshot);
        return;
      case "conversation-delta":
        applyConversationDelta(event);
        return;
      case "queue-changed":
        setQueues((current) => ({ ...current, [event.snapshot.botId]: event.snapshot }));
        return;
      case "browser-changed":
        setBrowserTabs(event.tabs);
        setActiveBrowserTabId(event.activeTabId);
        return;
      case "browser-control-changed":
        setBrowserControlState(event.state);
        return;
      case "turn-started":
        clearRecentReply(event.botId);
        rememberTurnAgent(event.botId, event.turnId);
        setActiveTurns((current) => ({ ...current, [event.botId]: event.turnId }));
        return;
      case "turn-completed":
        setActiveTurns((current) => ({ ...current, [event.botId]: null }));
        if (event.status === "completed") markReplyCompleted(event.botId);
        return;
      case "prompt":
        setPendingPrompts((current) => ({ ...current, [event.botId]: event }));
        return;
      case "connections-changed":
        setConnections(event.connections);
        return;
      case "connection-setup":
        setConnectionSetup(event.session.open ? event.session : null);
        return;
      case "connection-preview":
        setConnectionPreview(event.preview);
        return;
      case "direct-add":
        setDirectFlow(event.flow);
        return;
      case "catalog-open":
        setCatalogEntry(event.entryId);
        setConnectionsOpen(true);
        return;
      case "routines-changed":
        applyRoutineBoard(event.board);
        return;
      case "research-changed":
        setResearchBoard(event.board);
        return;
      case "research-conversation-changed":
      case "research-conversation-delta":
        researchConversations.handleEvent(event);
        return;
      case "email-changed":
        setEmailBoard(event.board);
        return;
      case "workflows-changed":
        setWorkflowBoard(event.board);
        return;
      case "workflow-session-changed":
      case "workflow-session-delta":
        workflowSessions.handleEvent(event);
        return;
      case "error":
        if (event.botId) appendUiError(event.botId, event.message, "Error");
    }
  }

  function applyStoredBots(storedBots: BotSummary[]) {
    const previous = botList();
    const currentById = new Map(previous.map((bot) => [bot.id, bot]));
    const profiles = storedBots.map((stored) => {
      const next = toBotProfile(stored);
      const existing = currentById.get(next.id);
      if (!existing) return createMutable(next);
      Object.assign(existing, next);
      return existing;
    });
    const firstAgent = profiles.find((bot) => bot.kind !== "thread");
    const activeId = activeBotId();
    const activeKept = profiles.some((bot) => bot.id === activeId);
    // A removed thread gives way to the next most recent thread, else to the agents.
    const removedActive = activeKept ? undefined : currentById.get(activeId);
    const next = removedActive ? nextAfterRemoval(removedActive, profiles) : firstAgent;
    batch(() => {
      setBotList(profiles);
      for (const bot of previous) {
        if (!profiles.some((profile) => profile.id === bot.id)) forgetConversationLoad(bot.id);
      }
      if (activeKept) return;
      if (removedActive?.kind === "thread" && next?.kind !== "thread") setSidebarMode("agents");
      setActiveBotId(next?.id ?? "");
      if (!firstAgent) setAgentPickerOpen(true);
    });
  }

  /**
   * What opens once a record is gone from `remaining`: after a thread, the most recent other
   * thread, else the agent last open (or the first one); after an agent, the first agent.
   */
  function nextAfterRemoval(removed: BotProfile, remaining: BotProfile[]) {
    const remainingAgents = remaining.filter(
      (bot) => bot.kind !== "thread" && bot.id !== removed.id,
    );
    if (removed.kind !== "thread") return remainingAgents[0];
    const nextThread = remaining
      .filter((bot) => bot.kind === "thread" && bot.id !== removed.id)
      .sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))[0];
    return (
      nextThread ?? remainingAgents.find((bot) => bot.id === lastAgentId) ?? remainingAgents[0]
    );
  }

  /** Stops reading a conversation that is gone, including a pending retry. */
  function forgetConversationLoad(botId: string) {
    const load = conversationLoads.get(botId);
    if (load?.timer) clearTimeout(load.timer);
    conversationLoads.delete(botId);
  }

  function scheduleConversation(snapshot: ConversationSnapshot) {
    const botId = snapshot.botId;
    const appliedRevision = conversationRevisions()[botId] ?? -1;
    const pendingRevision = pendingConversationSnapshots.get(botId)?.revision ?? -1;
    if (snapshot.revision < Math.max(appliedRevision, pendingRevision)) return;
    pendingConversationSnapshots.set(botId, snapshot);
    if (conversationFrame !== undefined) return;
    conversationFrame = requestAnimationFrame(() => {
      conversationFrame = undefined;
      const snapshots = [...pendingConversationSnapshots.values()];
      pendingConversationSnapshots.clear();
      batch(() => {
        for (const pending of snapshots) applyConversation(pending);
      });
    });
  }

  function applyConversationDelta(event: Extract<AgentEvent, { type: "conversation-delta" }>) {
    if (event.revision <= (conversationRevisions()[event.botId] ?? -1)) return;
    pendingConversationSnapshots.delete(event.botId);
    setConversationRevisions((current) => ({ ...current, [event.botId]: event.revision }));

    const existing = liveMessages()[event.botId]?.find((message) => message.id === event.messageId);
    if (existing) {
      existing.body += event.delta;
      existing.streaming = true;
    } else {
      const message = createMutable<BotMessage>({
        id: event.messageId,
        turnId: event.turnId,
        author: "bot",
        body: event.delta,
        time: formatTime(event.createdAt),
        streaming: true,
        animate: conversationLoaded()[event.botId] === true,
        kind: "text",
      });
      setLiveMessages((current) => ({
        ...current,
        [event.botId]: [...(current[event.botId] ?? []), message],
      }));
    }
    setConversationLoaded((current) => ({ ...current, [event.botId]: true }));
  }

  /** Kept once per turn: a choice made while it runs only applies from the next one. */
  function rememberTurnAgent(threadId: string, turnId: string) {
    if (turnAgents()[threadId]?.turnId === turnId) return;
    const thread = botList().find((bot) => bot.id === threadId);
    if (thread?.kind !== "thread") return;
    const agent = threadAgentOf(thread, botList());
    setTurnAgents((current) => ({ ...current, [threadId]: { turnId, agent } }));
  }

  function applyConversation(snapshot: ConversationSnapshot) {
    const botId = snapshot.botId;
    if (snapshot.revision < (conversationRevisions()[botId] ?? -1)) return;
    const initialLoad = conversationLoaded()[botId] !== true;
    setConversationRevisions((current) => ({ ...current, [botId]: snapshot.revision }));
    setLiveMessages((current) => {
      const previous = current[botId] ?? [];
      const previousById = new Map(previous.map((message) => [message.id, message]));
      const mappedMessages = retainThinkingMessages(previous, toBotMessages(snapshot.messages));
      const next = mappedMessages.map((mapped) => {
        const existing = previousById.get(mapped.id);
        if (!existing) return createMutable({ ...mapped, animate: !initialLoad });
        if (!botMessagesEqual(existing, mapped)) Object.assign(existing, mapped);
        return existing;
      });
      if (
        previous.length === next.length &&
        previous.every((message, index) => message === next[index])
      ) {
        return current;
      }
      return { ...current, [botId]: next };
    });
    setConversationLoaded((current) => ({ ...current, [botId]: true }));
    if (snapshot.activeTurnId) rememberTurnAgent(botId, snapshot.activeTurnId);
    setActiveTurns((current) => ({ ...current, [botId]: snapshot.activeTurnId }));
  }

  async function createAgent() {
    if (creatingAgent()) return;
    setCreatingAgent(true);
    try {
      const stored = await window.openbot.agent.createBot();
      const newAgent = createMutable(toBotProfile(stored));
      setBotList((current) => [newAgent, ...current.filter((item) => item.id !== newAgent.id)]);
      setLiveMessages((current) => ({ ...current, [newAgent.id]: [] }));
      setConversationLoaded((current) => ({ ...current, [newAgent.id]: true }));
      setAgentPickerOpen(false);
      setSidebarMode("agents");
      setActiveBotId(newAgent.id);
    } catch (error) {
      setAgentPickerOpen(false);
      if (activeBotId()) appendUiError(activeBotId(), error, "Create failed");
    } finally {
      setCreatingAgent(false);
    }
  }

  /**
   * The thread list's "+": opens an empty thread on the default model, in the thread list. With
   * `agentId` it follows that agent from its first message.
   */
  async function createThread(agentId?: string) {
    if (creatingThread()) return;
    setCreatingThread(true);
    setThreadCreateError(null);
    try {
      const stored = await (agentId
        ? window.openbot.agent.createThread({ agentId })
        : window.openbot.agent.createThread());
      const thread = createMutable(toBotProfile(stored));
      setBotList((current) => [thread, ...current.filter((item) => item.id !== thread.id)]);
      setLiveMessages((current) => ({ ...current, [thread.id]: [] }));
      setConversationLoaded((current) => ({ ...current, [thread.id]: true }));
      setAgentPickerOpen(false);
      setSidebarMode("threads");
      groups.close();
      setActiveBotId(thread.id);
    } catch (error) {
      // Shown in the open thread; with none open, in the thread list, never in an agent's chat.
      const open = activeBot();
      if (open?.kind === "thread") appendUiError(open.id, error, "Create failed");
      else setThreadCreateError(error instanceof Error ? error.message : String(error));
    } finally {
      setCreatingThread(false);
    }
  }

  function selectBot(botId: string) {
    const target = botList().find((bot) => bot.id === botId);
    batch(() => {
      setAgentPickerOpen(false);
      clearReplyIndicators(botId);
      // The sidebar lists what is open: a thread opens in Threads, an agent in Agents.
      if (target) setSidebarMode(target.kind === "thread" ? "threads" : "agents");
      groups.close();
      setActiveBotId(botId);
    });
  }

  function openTurnIntoAgent(threadId: string | undefined) {
    const thread = botList().find((bot) => bot.id === threadId);
    if (thread?.kind !== "thread") return;
    const agent = threadAgentOf(thread, botList());
    setTurningThread({ thread: { ...thread }, ...(agent ? { agent: { ...agent } } : {}) });
  }

  async function turnIntoAgent(input: ConvertThreadInput) {
    const stored = await window.openbot.agent.convertThread(input);
    batch(() => {
      setTurningThread(null);
      applyStoredBot(stored);
      // Opens it in Agents.
      selectBot(stored.id);
    });
  }

  function selectGroup(groupId: string) {
    batch(() => {
      setAgentPickerOpen(false);
      setSidebarMode("threads");
    });
    void groups.open(groupId);
  }

  function closeWorkflows() {
    setWorkflowsOpen(false);
    setWorkflowRoutineId(null);
    setWorkflowRunId(null);
    setResultsOpen(false);
  }

  /** A run input's "Open source reply": the routine agent's conversation, at that reply. */
  function openWorkflowSourceReply(_run: WorkflowRun, input: WorkflowRunInput) {
    if (!botList().some((bot) => bot.id === input.botId)) return;
    closeWorkflows();
    selectBot(input.botId);
    if (input.replyMessageId) revealMessage(input.replyMessageId);
  }

  /** A run's "Open step session": the step agent's Subagents tab, on that session. */
  function openWorkflowStepSession(run: WorkflowRun, sessionId: string) {
    const botId = run.sessions.find((session) => session.id === sessionId)?.botId;
    if (!botId) return;
    if (!botList().some((bot) => bot.id === botId)) {
      // The agent was deleted: its saved session still opens, on its own.
      const fromResults = resultsOpen();
      closeWorkflows();
      setSavedStepSession({ runId: run.id, sessionId, fromResults });
      return;
    }
    closeWorkflows();
    selectBot(botId);
    setStepSessionRequest({ botId, sessionId, nonce: Date.now() });
  }

  /** A run's "Open research": the asking agent's Subagents tab, on that research. */
  function openWorkflowResearch(botId: string, runId: string) {
    if (!botList().some((bot) => bot.id === botId)) return;
    closeWorkflows();
    selectBot(botId);
    setResearchRequest({ botId, runId, nonce: Date.now() });
  }

  function closeSavedStepSession() {
    const shown = savedStepSession();
    setSavedStepSession(null);
    if (!shown) return;
    if (shown.fromResults) openSection("results");
    else openSection("workflows", { runId: shown.runId });
  }

  function markReplyCompleted(botId: string) {
    if (activeBotId() !== botId) {
      setUnreadReplies((current) => ({
        ...current,
        [botId]: Math.min(99, (current[botId] ?? 0) + 1),
      }));
      return;
    }
    clearRecentReply(botId);
    setRecentReplies((current) => ({ ...current, [botId]: true }));
    recentReplyTimers.set(
      botId,
      setTimeout(() => {
        recentReplyTimers.delete(botId);
        setRecentReplies((current) => ({ ...current, [botId]: false }));
      }, 4000),
    );
  }

  function clearRecentReply(botId: string) {
    const timer = recentReplyTimers.get(botId);
    if (timer) clearTimeout(timer);
    recentReplyTimers.delete(botId);
    setRecentReplies((current) => (current[botId] ? { ...current, [botId]: false } : current));
  }

  function clearReplyIndicators(botId: string) {
    clearRecentReply(botId);
    setUnreadReplies((current) => (current[botId] ? { ...current, [botId]: 0 } : current));
  }

  function activateBrowserTab(tabId: string) {
    void window.openbot.browser.activate(tabId);
  }

  function closeBrowserTab(tabId: string) {
    void window.openbot.browser.close(tabId);
  }

  /** A failure shows in `reportTo`: the conversation the change was made from. */
  async function updateBot(
    botId: string,
    updates: Omit<UpdateBotInput, "botId">,
    reportTo: string = botId,
  ) {
    try {
      applyStoredBot(await window.openbot.agent.updateBot({ botId, ...updates }));
    } catch (error) {
      appendUiError(reportTo, error, "Settings failed");
      throw error;
    }
  }

  /** The picker shows the stored choice, so a refused change leaves it as it was. */
  async function setThreadAgent(threadId: string, agentId: string | null) {
    try {
      const stored = await window.openbot.agent.setThreadAgent({ botId: threadId, agentId });
      // Deleted meanwhile: the answer must not bring the thread back to the list.
      if (botList().some((bot) => bot.id === threadId)) applyStoredBot(stored);
    } catch (error) {
      appendUiError(threadId, ipcErrorMessage(error), "Agent change failed");
    }
  }

  function editBot(botId: string) {
    selectBot(botId);
    setSettingsRequest({ botId, nonce: Date.now() });
  }

  async function deleteBot(botId: string) {
    const removed = botList().find((bot) => bot.id === botId);
    const thread = removed?.kind === "thread";
    try {
      // The backend may announce the new list before this call returns: applyStoredBots then
      // already chose what opens next, by the same rule as here.
      if (thread) await window.openbot.agent.deleteThread(botId);
      else await window.openbot.agent.deleteBot(botId);
      batch(() => forgetBot(botId, removed));
    } catch (error) {
      appendUiError(botId, error, "Delete failed");
      throw error;
    }
  }

  function forgetBot(botId: string, removed: BotProfile | undefined) {
    const remaining = botList().filter((bot) => bot.id !== botId);
    if (activeBotId() === botId) {
      const next = removed
        ? nextAfterRemoval(removed, remaining)
        : remaining.find((bot) => bot.kind !== "thread");
      if (removed?.kind === "thread" && next?.kind !== "thread") setSidebarMode("agents");
      setActiveBotId(next?.id ?? "");
    } else if (
      removed?.kind === "thread" &&
      sidebarMode() === "threads" &&
      !remaining.some((bot) => bot.kind === "thread")
    ) {
      // The last thread is gone: the sidebar shows the agents again, with the one open.
      setSidebarMode("agents");
    }
    setBotList(remaining);
    forgetConversationLoad(botId);
    setSettingsRequest((current) => (current?.botId === botId ? null : current));
    setLiveMessages((current) => withoutBot(current, botId));
    setUiErrors((current) => withoutBot(current, botId));
    setConversationLoaded((current) => withoutBot(current, botId));
    setConversationRevisions((current) => withoutBot(current, botId));
    setActiveTurns((current) => withoutBot(current, botId));
    setTurnAgents((current) => withoutBot(current, botId));
    setUnreadReplies((current) => withoutBot(current, botId));
    setRecentReplies((current) => withoutBot(current, botId));
    setQueues((current) => withoutBot(current, botId));
    setPendingPrompts((current) => withoutBot(current, botId));
    const replyTimer = recentReplyTimers.get(botId);
    if (replyTimer) clearTimeout(replyTimer);
    recentReplyTimers.delete(botId);
  }

  async function sendMessage(
    body: string,
    attachmentDraftIds: string[],
    replyToMessageId: string | null,
  ): Promise<boolean> {
    const bot = activeBot();
    if (!bot || (!body.trim() && attachmentDraftIds.length === 0)) return false;
    return sendMessageToBot(bot.id, body, attachmentDraftIds, replyToMessageId);
  }

  async function sendMessageToBot(
    botId: string,
    body: string,
    attachmentDraftIds: string[],
    replyToMessageId: string | null = null,
  ): Promise<boolean> {
    try {
      await window.openbot.agent.sendMessage({
        botId,
        text: body.trim(),
        attachmentDraftIds,
        ...(replyToMessageId ? { replyToMessageId } : {}),
      });
      setUiErrors((current) => ({ ...current, [botId]: [] }));
      return true;
    } catch (error) {
      appendUiError(botId, error, "Send failed");
      return false;
    }
  }

  function applyStoredBot(stored: BotSummary) {
    const existing = botList().find((bot) => bot.id === stored.id);
    if (existing) Object.assign(existing, toBotProfile(stored));
    else setBotList((current) => [...current, createMutable(toBotProfile(stored))]);
  }

  async function saveSetupIdentity(botId: string, name: string, purpose: string) {
    applyStoredBot(
      await window.openbot.agent.saveSetupStep({ botId, stage: "identity", name, purpose }),
    );
  }

  async function chooseSetupWritingMode(botId: string, mode: AgentWritingMode) {
    // "Help me write it" moves to the questions stage, where the flow asks the agent's model for
    // the questions; "Write it myself" goes straight to the template proposal.
    applyStoredBot(
      await window.openbot.agent.saveSetupStep({
        botId,
        stage: mode === "help" ? "questions" : "review",
      }),
    );
  }

  async function draftSetup(botId: string, phase: AgentSetupDraftPhase) {
    applyStoredBot((await window.openbot.agent.draftSetup({ botId, phase })).bot);
  }

  async function answerSetupQuestions(botId: string, answers: Record<string, string[]>) {
    // Saved so a resumed creation shows them again; they only reach the model in this draft.
    applyStoredBot(
      await window.openbot.agent.saveSetupStep({ botId, stage: "questions", answers }),
    );
    await draftSetup(botId, "prompt");
  }

  async function writeSetupPromptMyself(botId: string) {
    applyStoredBot(
      await window.openbot.agent.saveSetupStep({ botId, stage: "review", useTemplate: true }),
    );
  }

  async function confirmSetup(botId: string, prompt: string) {
    applyStoredBot(await window.openbot.agent.confirmSetup({ botId, prompt }));
  }

  async function answerPrompt(answers: Record<string, string[]>): Promise<boolean> {
    const bot = activeBot();
    const prompt = bot ? pendingPrompts()[bot.id] : undefined;
    if (!bot || !prompt) return false;
    try {
      await window.openbot.agent.respondToPrompt({ requestId: prompt.requestId, answers });
      setPendingPrompts((current) => ({ ...current, [bot.id]: undefined }));
      return true;
    } catch (error) {
      appendUiError(bot.id, error, "Answer failed");
      return false;
    }
  }

  function cancelQueuedMessage(deliveryId: string) {
    const bot = activeBot();
    if (!bot) return;
    void window.openbot.agent
      .cancelQueuedMessage({ botId: bot.id, deliveryId })
      .catch((error) => appendUiError(bot.id, error, "Cancel failed"));
  }

  function resumeQueue() {
    const bot = activeBot();
    if (!bot) return;
    void window.openbot.agent
      .setQueuePaused({ botId: bot.id, paused: false })
      .catch((error) => appendUiError(bot.id, error, "Resume failed"));
  }

  async function switchToFallback(): Promise<void> {
    const bot = activeBot();
    if (!bot) return;
    try {
      const stored = await window.openbot.agent.switchToFallback(bot.id);
      const existing = botList().find((candidate) => candidate.id === bot.id);
      if (existing) Object.assign(existing, toBotProfile(stored));
    } catch (error) {
      // A refused switch may have changed the offer: show the one that stands now.
      await refreshQueue(bot.id);
      throw new Error(ipcErrorMessage(error));
    }
  }

  async function resendAfterFallback(deliveryId: string): Promise<void> {
    const bot = activeBot();
    if (!bot) return;
    try {
      await window.openbot.agent.resendAfterFallback({ botId: bot.id, deliveryId });
    } catch (error) {
      await refreshQueue(bot.id);
      throw new Error(ipcErrorMessage(error));
    }
  }

  async function refreshQueue(botId: string): Promise<void> {
    try {
      const queue = await window.openbot.agent.listQueue(botId);
      setQueues((current) => ({ ...current, [botId]: queue }));
    } catch {
      // The queue event that follows shows it.
    }
  }

  /** The person's explicit Retry of a failed provider: it bypasses the retry cooldown. */
  async function retryProvider(provider: AgentProviderId): Promise<void> {
    try {
      const status = await window.openbot.agent.retryProvider(provider);
      setAgentStatus((current) => ({
        ...current,
        providers: (current.providers ?? []).some((candidate) => candidate.id === provider)
          ? (current.providers ?? []).map((candidate) =>
              candidate.id === provider ? status : candidate,
            )
          : [...(current.providers ?? []), status],
      }));
      if (status.state === "available") {
        await window.openbot.agent
          .listModels()
          .then(setModelOptions)
          .catch(() => undefined);
      }
    } catch (error) {
      throw new Error(ipcErrorMessage(error));
    }
  }

  function dismissFallbackOffer() {
    const bot = activeBot();
    if (!bot) return;
    void window.openbot.agent
      .dismissFallbackOffer(bot.id)
      .catch((error) => appendUiError(bot.id, error, "Dismiss failed"));
  }

  function stopActiveTurn() {
    const bot = activeBot();
    if (!bot) return;
    // A delivery awaiting recovery has no live turn; Stop ends it through the same path.
    const awaiting = queues()[bot.id]?.deliveries.find(
      (delivery) =>
        (delivery.status === "starting" || delivery.status === "running") &&
        delivery.awaitingRecovery,
    );
    const turnId = activeTurns()[bot.id] ?? (awaiting ? (awaiting.turnId ?? awaiting.id) : null);
    if (!turnId) return;
    void window.openbot.agent
      .interrupt({ botId: bot.id, turnId })
      .catch((error) => appendUiError(bot.id, error, "Stop failed"));
  }

  async function refreshAccountUsage(): Promise<AccountUsage> {
    const usage = await window.openbot.agent.getUsage();
    setAccountUsage(usage);
    return usage;
  }

  /** One card per distinct error: the same error again does not add another card. */
  function appendUiError(botId: string, error: unknown, status: string) {
    const body = error instanceof Error ? error.message : String(error);
    setUiErrors((current) => {
      const existing = current[botId] ?? [];
      if (existing.some((message) => message.body === body)) {
        return current;
      }
      return {
        ...current,
        [botId]: [
          ...existing,
          {
            id: `ui-${Date.now()}-${Math.random()}`,
            author: "bot",
            body,
            time: formatTime(new Date().toISOString()),
            status,
          },
        ],
      };
    });
  }

  const activeQueue = createMemo(() => {
    const bot = activeBot();
    return bot ? queues()[bot.id] : undefined;
  });
  const sidebarAgentStates = createMemo<Record<string, SidebarAgentState>>(() => {
    const turns = activeTurns();
    const queueSnapshots = queues();
    const unread = unreadReplies();
    const recent = recentReplies();
    const states: Record<string, SidebarAgentState> = {};
    for (const bot of botList()) {
      const isWorking =
        Boolean(turns[bot.id]) ||
        Boolean(
          queueSnapshots[bot.id]?.deliveries.some(
            (delivery) =>
              (delivery.status === "starting" || delivery.status === "running") &&
              !delivery.awaitingRecovery,
          ),
        );
      if (isWorking) states[bot.id] = { kind: "working" };
      else if ((unread[bot.id] ?? 0) > 0) {
        states[bot.id] = { kind: "unread", count: unread[bot.id] ?? 1 };
      } else if (recent[bot.id]) states[bot.id] = { kind: "responded" };
    }
    return states;
  });

  function setSidebarCollapsed(collapsed: boolean) {
    setLeftPanelCollapsed(collapsed);
    window.localStorage.setItem(LEFT_PANEL_COLLAPSED_STORAGE_KEY, String(collapsed));
  }

  const activeSection = createMemo<NavSection | null>(() => {
    if (workflowsOpen()) return "workflows";
    if (routinesOpen()) return "routines";
    if (resultsOpen()) return "results";
    if (connectionsOpen()) return "connections";
    if (providersOpen()) return "providers";
    if (emailOpen()) return "email";
    // A saved step session belongs to the section it was opened from.
    const saved = savedStepSession();
    if (saved) return saved.fromResults ? "results" : "workflows";
    if (leftPanelCollapsed()) return null;
    return sidebarMode() === "threads" ? "threads" : "agents";
  });

  /**
   * Shows one rail section, closing whichever other panel is open. Workflows can open on a
   * routine (its "Use in workflow") or on a run (Results' "Open run").
   */
  function openSection(
    section: Exclude<NavSection, "agents" | "threads">,
    workflowStart: { routineId?: string; runId?: string } = {},
  ) {
    batch(() => {
      setWorkflowsOpen(section === "workflows");
      setRoutinesOpen(section === "routines");
      setResultsOpen(section === "results");
      setConnectionsOpen(section === "connections");
      setProvidersOpen(section === "providers");
      setEmailOpen(section === "email");
      setWorkflowRoutineId(section === "workflows" ? (workflowStart.routineId ?? null) : null);
      setWorkflowRunId(section === "workflows" ? (workflowStart.runId ?? null) : null);
      setSavedStepSession(null);
    });
  }

  /** Closes any open panel and shows the agents; pressed again it hides or shows the sidebar. */
  function openAgents() {
    openSidebarList("agents");
  }

  /** Closes any open panel and shows the threads; pressed again it hides or shows the sidebar. */
  function openThreads() {
    openSidebarList("threads");
  }

  /**
   * Agents and Threads share the left sidebar. Pressing the item of the list on screen hides or
   * shows the sidebar; pressing the other one switches the list and opens its last conversation.
   */
  function openSidebarList(mode: SidebarMode) {
    const section = activeSection();
    const panelOpen = section !== null && section !== "agents" && section !== "threads";
    const switching = sidebarMode() !== mode;
    batch(() => {
      setWorkflowsOpen(false);
      setRoutinesOpen(false);
      setResultsOpen(false);
      setConnectionsOpen(false);
      setProvidersOpen(false);
      setEmailOpen(false);
      setWorkflowRoutineId(null);
      setWorkflowRunId(null);
      setSavedStepSession(null);
    });
    if (switching) {
      setSidebarMode(mode);
      showListConversation(mode);
      if (leftPanelCollapsed()) setSidebarCollapsed(false);
      return;
    }
    if (leftPanelCollapsed()) setSidebarCollapsed(false);
    else if (!panelOpen) setSidebarCollapsed(true);
  }

  /** Shown with its list: the conversation last open there, else the list's first one. */
  function showListConversation(mode: SidebarMode) {
    const list = mode === "threads" ? threads() : agents();
    if (mode === "threads" && groups.activeGroupId()) return;
    if (list.some((bot) => bot.id === activeBot()?.id)) return;
    const remembered = mode === "threads" ? lastThreadId : lastAgentId;
    const next = list.find((bot) => bot.id === remembered) ?? list[0];
    if (next) selectBot(next.id);
  }

  async function saveSetup(preferredProvider: AgentProviderId): Promise<void> {
    const state = await window.openbot.saveSetup({ preferredProvider });
    setSetupState(state);
  }

  async function runUpdateAction(): Promise<void> {
    const { phase, mode } = updateStatus();
    if (phase === "available" && mode === "notify") {
      // This build cannot install updates: open the release page to download the new version.
      await window.openbot.update.openDownload();
      return;
    }
    if (phase === "ready") {
      await window.openbot.update.install();
      return;
    }
    const status =
      phase === "available"
        ? await window.openbot.update.download()
        : await window.openbot.update.check();
    setUpdateStatus(status);
  }

  return (
    <Show
      when={setupLoaded() && appInfo() !== null}
      fallback={
        <div class="initial-setup-screen" role="status" aria-label={`Loading ${APP_NAME}`} />
      }
    >
      <Show
        when={setupState()?.completed}
        fallback={
          <InitialSetup
            state={setupState() ?? { completed: false, preferredProvider: null }}
            agentStatus={agentStatus()}
            platform={appInfo()?.platform ?? "darwin"}
            onSave={saveSetup}
            onRetryProvider={retryProvider}
          />
        }
      >
        <div
          class="app-frame"
          classList={{ "app-frame-sidebar-collapsed": leftPanelCollapsed() }}
          style={`--left-panel-width: ${leftPanelCollapsed() ? 0 : leftPanelWidth()}px`}
        >
          <NavRail
            active={activeSection()}
            onOpenAgents={openAgents}
            agentsSidebarOpen={!leftPanelCollapsed() && sidebarMode() === "agents"}
            onOpenThreads={openThreads}
            threadsSidebarOpen={!leftPanelCollapsed() && sidebarMode() === "threads"}
            onOpenWorkflows={() => openSection("workflows")}
            workflowsAttention={
              workflowBoard()?.workflows.filter((workflow) => workflow.review).length ?? 0
            }
            onOpenRoutines={() => openSection("routines")}
            routinesAttention={
              routineBoard()?.routines.filter((routine) => routine.missed).length ?? 0
            }
            onOpenResults={() => openSection("results")}
            onOpenConnections={() => openSection("connections")}
            onOpenProviders={() => openSection("providers")}
            onOpenEmail={() => openSection("email")}
          />
          <Show when={!leftPanelCollapsed()}>
            <Sidebar
              bots={sidebarMode() === "threads" ? threads() : agents()}
              mode={sidebarMode()}
              activeBotId={shownGroupId() ? "" : (activeBot()?.id ?? "")}
              groups={groups.groups()}
              activeGroupId={shownGroupId()}
              onSelectGroup={selectGroup}
              onCreateGroup={() => {
                setThreadCreateError(null);
                setSidebarMode("threads");
                void groups
                  .create()
                  .catch((error) =>
                    setThreadCreateError(error instanceof Error ? error.message : String(error)),
                  );
              }}
              onAddToGroup={(botId) =>
                groups.setAddRequest({
                  origin: {
                    kind: threads().some((bot) => bot.id === botId) ? "conversation" : "agent",
                    id: botId,
                  },
                })
              }
              onTurnIntoAgent={openTurnIntoAgent}
              groupsNotice={groups.notice()}
              appInfo={appInfo()}
              agentStatus={agentStatus()}
              accountUsage={accountUsage()}
              updateStatus={updateStatus()}
              agentStates={sidebarAgentStates()}
              onSelectBot={selectBot}
              onCreateBot={() =>
                sidebarMode() === "threads" ? void createThread() : setAgentPickerOpen(true)
              }
              agents={agents()}
              onCreateThreadWithAgent={(agentId) => void createThread(agentId)}
              createError={sidebarMode() === "threads" ? threadCreateError() : null}
              onEditBot={editBot}
              onDeleteBot={deleteBot}
              routineCount={(botId) =>
                routineBoard()?.routines.filter(
                  (routine) => routine.botId === botId && !routine.ownerDeleted,
                ).length ?? 0
              }
              onRefreshUsage={refreshAccountUsage}
              onUpdateAction={runUpdateAction}
              onOpenExternal={(destination) => window.openbot.openExternal(destination)}
              onBackupData={async () => {
                await window.openbot.maintenance.exportData();
              }}
              onRestoreData={async () => {
                await window.openbot.maintenance.restoreData();
              }}
              onCollapse={() => setSidebarCollapsed(true)}
            />
            <PanelResizer
              class="left-panel-resizer"
              label="Resize left sidebar"
              controls="bot-sidebar"
              direction="left"
              value={leftPanelWidth()}
              defaultValue={LEFT_PANEL_DEFAULT}
              min={LEFT_PANEL_MIN}
              max={LEFT_PANEL_MAX}
              onResize={setLeftPanelWidth}
              onResizeEnd={(value) => savePanelWidth(LEFT_PANEL_STORAGE_KEY, value)}
            />
          </Show>
          <Conversation
            hidden={Boolean(shownGroupId())}
            onTurnIntoAgent={() => openTurnIntoAgent(activeBot()?.id)}
            onAddToGroup={() => {
              const botId = activeBot()?.id;
              if (botId) groups.setAddRequest({ origin: { kind: "conversation", id: botId } });
            }}
            onAddSubagentToGroup={(request) => groups.setAddRequest(request)}
            agentStatus={agentStatus()}
            bot={activeBot()}
            bots={botList()}
            modelOptions={modelOptions()}
            messages={activeMessages()}
            loaded={activeBot() ? conversationLoaded()[activeBot()?.id ?? ""] === true : false}
            queue={activeQueue()}
            browserTabs={browserTabs()}
            activeBrowserTabId={activeBrowserTabId()}
            browserControlState={browserControlState()}
            leftSidebarCollapsed={leftPanelCollapsed()}
            prompt={activeBot() ? pendingPrompts()[activeBot()?.id ?? ""] : undefined}
            activeTurnId={activeBot() ? activeTurns()[activeBot()?.id ?? ""] : null}
            turnAgent={turnAgents()[activeBot()?.id ?? ""]}
            agentPickerOpen={agentPickerOpen()}
            creatingAgent={creatingAgent()}
            settingsRequest={settingsRequest()}
            onCloseAgentPicker={() => setAgentPickerOpen(false)}
            onCreateAgent={() => void createAgent()}
            onSelectAgent={selectBot}
            onUpdateBot={updateBot}
            onSetThreadAgent={(threadId, agentId) => void setThreadAgent(threadId, agentId)}
            researchBoard={researchBoard()}
            researchConversations={researchConversations}
            onResearchBoardChange={setResearchBoard}
            workflowBoard={workflowBoard()}
            workflowSessions={workflowSessions}
            stepSessionRequest={stepSessionRequest()}
            researchRequest={researchRequest()}
            routineBoard={routineBoard()}
            onRoutineBoardChange={applyRoutineBoard}
            renderRoutineEmailStatus={(occurrence) => (
              <Show when={routineEmailSends()[occurrence.id]}>
                {(send) => <EmailSendStatus send={send()} compact />}
              </Show>
            )}
            onSendMessage={sendMessage}
            onSaveSetupIdentity={saveSetupIdentity}
            onChooseSetupWritingMode={chooseSetupWritingMode}
            onConfirmSetup={confirmSetup}
            onDraftSetup={draftSetup}
            onAnswerSetupQuestions={answerSetupQuestions}
            onWriteSetupPromptMyself={writeSetupPromptMyself}
            onAnswerPrompt={answerPrompt}
            onCancelQueuedMessage={cancelQueuedMessage}
            onResumeQueue={resumeQueue}
            onSwitchToFallback={switchToFallback}
            onRetryProvider={retryProvider}
            onResendAfterFallback={resendAfterFallback}
            onDismissFallbackOffer={dismissFallbackOffer}
            onActivateBrowserTab={activateBrowserTab}
            onCloseBrowserTab={closeBrowserTab}
            onToggleLeftSidebar={() => setSidebarCollapsed(false)}
            onOpenAgentSetup={() => window.openbot.openExternal("agent-setup")}
            onStop={stopActiveTurn}
            emailSends={activeEmailSends()}
            onSendByEmail={(messageId) => {
              const botId = activeBot()?.id;
              if (botId) setEmailDialog({ botId, messageId });
            }}
          />
          <Show when={shownGroupId()} keyed>
            {(groupId) => (
              <GroupPane
                groupId={groupId}
                group={groups.activeGroup()}
                error={groups.error()}
                agents={agents()}
                threads={threads()}
                originsVersion={groups.originsVersion()}
                modelOptions={modelOptions()}
                reviewParticipationId={groups.reviewParticipationId()}
                leftSidebarCollapsed={leftPanelCollapsed()}
                onToggleLeftSidebar={() => setSidebarCollapsed(false)}
                onReview={groups.setReviewParticipationId}
                onGroupChanged={groups.applyGroup}
                onRename={(title) => groups.rename(groupId, title)}
                onDelete={() => groups.remove(groupId)}
                onInvite={(origin) => groups.invite({ groupId }, origin)}
                onOpenLink={(url) => void window.openbot.openUrl(url).catch(() => undefined)}
              />
            )}
          </Show>
          <Show when={groups.addRequest()}>
            {(request) => (
              <AddToGroupDialog
                name={
                  request().name ??
                  botList().find((bot) => bot.id === request().origin.id)?.name ??
                  "Agent"
                }
                origin={request().origin}
                isThread={threads().some((bot) => bot.id === request().origin.id)}
                groups={groups.groups()}
                onConfirm={async (target, origin) => {
                  await groups.invite(target, origin);
                  batch(() => {
                    setAgentPickerOpen(false);
                    // A saved step session covers the window: the group opens in its place.
                    setSavedStepSession(null);
                    setSidebarMode("threads");
                  });
                }}
                onClose={() => groups.setAddRequest(null)}
              />
            )}
          </Show>
          <Show when={turningThread()} keyed>
            {(turning) => (
              <TurnIntoAgentDialog
                thread={turning.thread}
                agent={turning.agent}
                onConfirm={turnIntoAgent}
                onClose={() => setTurningThread(null)}
              />
            )}
          </Show>
          <Show when={!routinesOpen()}>
            <MissedRunsNotice
              board={routineBoard()}
              dismissed={dismissedMissedRuns()}
              onDismiss={setDismissedMissedRuns}
              onReview={() => openSection("routines")}
            />
          </Show>
          <Show when={connectionsOpen()}>
            <ConnectionsPanel
              agentStatus={agentStatus()}
              connections={connections()}
              setup={connectionSetup()}
              preview={connectionPreview()}
              onConnectionsChange={setConnections}
              onSetupChange={setConnectionSetup}
              directFlow={directFlow()}
              onDirectFlowChange={setDirectFlow}
              catalogEntry={catalogEntry()}
              onCatalogEntryChange={setCatalogEntry}
              onClose={() => {
                setCatalogEntry(null);
                setConnectionsOpen(false);
              }}
            />
          </Show>
          <Show when={routinesOpen()}>
            <RoutinesPanel
              bots={[...agents(), ...threads()].map((bot) => ({
                id: bot.id,
                name: bot.name,
                kind: bot.kind,
                ...(bot.setup ? { settingUp: true } : {}),
              }))}
              board={routineBoard()}
              onBoardChange={applyRoutineBoard}
              renderEmailStatus={(occurrence) => (
                <Show when={routineEmailSends()[occurrence.id]}>
                  {(send) => <EmailSendStatus send={send()} compact />}
                </Show>
              )}
              onUseInWorkflow={(routine) => openSection("workflows", { routineId: routine.id })}
              onClose={() => setRoutinesOpen(false)}
            />
          </Show>
          <Show when={workflowsOpen()}>
            <WorkflowsPanel
              bots={agents().map((bot) => ({
                id: bot.id,
                name: bot.name,
                ...(bot.setup ? { settingUp: true } : {}),
              }))}
              ownerName={botName}
              routines={routineBoard()?.routines ?? null}
              routineBoard={routineBoard()}
              board={workflowBoard()}
              onBoardChange={setWorkflowBoard}
              emailAccount={emailBoard()?.connector?.account ?? null}
              emailSends={workflowEmailSends()}
              startFromRoutineId={workflowRoutineId()}
              startFromRunId={workflowRunId()}
              onOpenSourceReply={openWorkflowSourceReply}
              onOpenStepSession={openWorkflowStepSession}
              onOpenResearch={openWorkflowResearch}
              onClose={closeWorkflows}
            />
          </Show>
          <Show when={resultsOpen()}>
            <ResultsPanel
              board={workflowBoard()}
              onBoardChange={setWorkflowBoard}
              emailSends={workflowEmailSends()}
              agentName={botName}
              onOpenSourceReply={openWorkflowSourceReply}
              onOpenStepSession={openWorkflowStepSession}
              onOpenRun={(run) => openSection("workflows", { runId: run.id })}
              onClose={() => setResultsOpen(false)}
            />
          </Show>
          <Show when={savedStepSessionShown()}>
            {(shown) => (
              <main class="initial-setup-screen">
                <section
                  class="initial-setup connections-panel workflows-panel workflow-saved-session"
                  role="dialog"
                  aria-label="Saved step session"
                >
                  <p class="connections-note" role="status">
                    The agent that ran this step was deleted. This is its session as it was saved.
                  </p>
                  <WorkflowSessionPane
                    session={shown().session}
                    run={shown().run}
                    bots={botList()}
                    sessions={workflowSessions}
                    backLabel="Back to the run"
                    onBack={closeSavedStepSession}
                    onSelectAgent={() => undefined}
                    onOpenLink={(url) => void window.openbot.openUrl(url).catch(() => undefined)}
                    onPreview={() => undefined}
                    onAttachmentAction={(attachment, action) =>
                      void window.openbot.agent
                        .openAttachment({ attachmentId: attachment.id, action })
                        .catch(() => undefined)
                    }
                    onAddToGroup={(request) => groups.setAddRequest(request)}
                  />
                </section>
              </main>
            )}
          </Show>
          <Show when={emailOpen()}>
            <EmailConnectorPanel
              board={emailBoard()}
              onBoardChange={setEmailBoard}
              onClose={() => setEmailOpen(false)}
            />
          </Show>
          <Show when={emailDialog()}>
            {(target) => (
              <EmailSendDialog
                botId={target().botId}
                messageId={target().messageId}
                board={emailBoard()}
                onOpenConnector={() => {
                  setEmailDialog(null);
                  openSection("email");
                }}
                onClose={() => setEmailDialog(null)}
              />
            )}
          </Show>
          <Show when={providersOpen()}>
            <ProvidersPanel
              agentStatus={agentStatus()}
              preferredProvider={setupState()?.preferredProvider ?? null}
              platform={appInfo()?.platform ?? "darwin"}
              onSetDefault={saveSetup}
              onRetryProvider={retryProvider}
              onClose={() => setProvidersOpen(false)}
            />
          </Show>
        </div>
      </Show>
    </Show>
  );
}

function toBotProfile(stored: BotSummary): BotProfile {
  return {
    id: stored.id,
    name: stored.name,
    role: stored.role,
    description: stored.description,
    instructionsUpdatedAt: stored.instructionsUpdatedAt ?? null,
    setup: stored.setup ?? null,
    notifications: stored.notifications,
    model: stored.model,
    reasoningEffort: stored.reasoningEffort,
    threadId: stored.threadId,
    accent:
      stored.name.toLowerCase() === "new agent" || stored.kind === "thread"
        ? "neutral"
        : stored.avatarColor
          ? accentForAvatarColor(stored.avatarColor)
          : accentForBot(stored.id),
    avatarShape: normalizeAvatarShape(stored.avatarShape) ?? DEFAULT_AVATAR_SHAPE,
    avatarColor: stored.avatarColor ?? "auto",
    acceptsResearch: stored.acceptsResearch === true,
    fallbackModel: stored.fallbackModel ?? null,
    time: stored.updatedAt ? formatTime(stored.updatedAt) : "now",
    preview: cleanPreview(stored.preview),
    updatedAt: stored.updatedAt,
    // Always set, so a stored change (a rename clears titlePending, removing a thread's agent
    // clears agentId) reaches the kept profile.
    kind: stored.kind,
    agentId: stored.kind === "thread" ? (stored.agentId ?? null) : null,
    titlePending: stored.titlePending === true,
  };
}

function cleanPreview(preview: string): string {
  const cleaned = preview
    .replace(/\binbox\s+at\s+zero\b[:,]?\s*/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || "No messages yet";
}

function botMessagesEqual(left: BotMessage, right: BotMessage): boolean {
  return (
    left.id === right.id &&
    left.turnId === right.turnId &&
    left.author === right.author &&
    left.body === right.body &&
    left.time === right.time &&
    left.kind === right.kind &&
    left.streaming === right.streaming &&
    left.itemType === right.itemType &&
    left.status === right.status &&
    left.senderBotId === right.senderBotId &&
    left.replyToMessageId === right.replyToMessageId &&
    left.reaction === right.reaction &&
    left.researchRunId === right.researchRunId &&
    JSON.stringify(left.attachments) === JSON.stringify(right.attachments) &&
    JSON.stringify(left.exchange) === JSON.stringify(right.exchange) &&
    JSON.stringify(left.items) === JSON.stringify(right.items) &&
    JSON.stringify(left.itemKinds) === JSON.stringify(right.itemKinds)
  );
}

function retainThinkingMessages(previous: BotMessage[], next: BotMessage[]): BotMessage[] {
  const result = [...next];
  const nextIds = new Set(result.map((message) => message.id));
  for (const thinking of previous) {
    if (thinking.kind !== "thinking" || nextIds.has(thinking.id) || !thinking.turnId) continue;
    const sameTurnIndexes = result.flatMap((message, index) =>
      message.turnId === thinking.turnId ? [index] : [],
    );
    if (sameTurnIndexes.length === 0) continue;
    const finalAnswerIndex = result.findIndex(
      (message) =>
        message.turnId === thinking.turnId &&
        message.author === "bot" &&
        message.kind !== "thinking",
    );
    const insertionIndex =
      finalAnswerIndex >= 0 ? finalAnswerIndex : (sameTurnIndexes.at(-1) ?? result.length - 1) + 1;
    result.splice(insertionIndex, 0, { ...thinking, streaming: false });
    nextIds.add(thinking.id);
  }
  return result;
}

function withoutBot<T>(values: Record<string, T>, botId: string): Record<string, T> {
  const next = { ...values };
  delete next[botId];
  return next;
}

/** Electron prefixes errors thrown in the main process; show the person only the reason. */
function ipcErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, "");
}
