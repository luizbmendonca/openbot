import {
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import type { EmailSend } from "../../../shared/email";
import type {
  AgentEvent,
  AgentModelId,
  AgentModelOption,
  AgentProviderId,
  AgentReasoningEffort,
  AgentSetupDraftPhase,
  AgentStatus,
  AttachmentSummary,
  BotAvatarColor,
  BotAvatarShape,
  BrowserControlAction,
  BrowserControlState,
  BrowserTab,
  DraftAttachment,
  FallbackOffer,
  MessageReaction,
  QueueSnapshot,
  UpdateBotInput,
} from "../../../shared/ipc";
import { DEFAULT_AVATAR_SHAPE } from "../../../shared/ipc";
import { providerLabel, providerOfModel, unqualifyModel } from "../../../shared/providers";
import type { ResearchBoard } from "../../../shared/research";
import type { Occurrence, RoutineBoard } from "../../../shared/routines";
import { stepSessionsOf, type WorkflowBoard } from "../../../shared/workflows";
import { type AgentContextChange, createAgentContext } from "../agent-context";
import { AVATAR_SHAPE_NAMES } from "../avatar-art";
import type { BotMessage, BotProfile } from "../data";
import { AVATAR_COLORS, AVATAR_SHAPES } from "../data";
import {
  createResearchConversationStore,
  type ResearchConversationStore,
} from "../research-conversations";
import type { WorkflowSessionStore } from "../workflow-sessions";
import { AgentAvatar } from "./AgentAvatar";
import { AgentPanel } from "./AgentPanel";
import { AgentSetupFlow, type AgentWritingMode } from "./AgentSetupFlow";
import { ComposerEditor, expandComposerMentions } from "./ComposerEditor";
import { ContextDropZone, ContextItems } from "./ContextItems";
import { ContextSuggestions } from "./ContextSuggestionCard";
import { ContextTab } from "./ContextTab";
import { PromptCard } from "./ConversationPrompts";
import { fileBadge, formatFileSize, MessageList, PlusIcon } from "./MessageList";
import { RoutinesManager } from "./RoutinesPanel";

export { canSendByEmail } from "./MessageList";

import { PanelResizer, readPanelWidth, savePanelWidth } from "./PanelResizer";
import { effectiveModel, ProviderModelPicker } from "./ProviderModelPicker";
import { SidebarToggleIcon, ThreadMark } from "./Sidebar";
import { SubagentsPanel } from "./SubagentsPanel";
import { ThreadAgentPicker, type TurnAgent, threadAgentOf } from "./ThreadAgentPicker";
import { ThreadTitle } from "./ThreadTitle";

interface ConversationProps {
  /**
   * A group is shown in its place: the conversation stays mounted (its drafts are kept) but is
   * hidden and inert, so nothing of it can be read, focused or typed into.
   */
  hidden?: boolean;
  /** "Add to group…" from this agent's conversation; absent for a thread. */
  onAddToGroup?: () => void;
  agentStatus: AgentStatus;
  bot: BotProfile | undefined;
  bots: BotProfile[];
  modelOptions: AgentModelOption[];
  messages: BotMessage[];
  loaded: boolean;
  activeTurnId: string | null | undefined;
  /** The agent the open thread's latest turn started with. */
  turnAgent?: TurnAgent;
  agentPickerOpen: boolean;
  creatingAgent: boolean;
  settingsRequest: { botId: string; nonce: number } | null;
  queue: QueueSnapshot | undefined;
  browserTabs: BrowserTab[];
  activeBrowserTabId: string | null;
  browserControlState: BrowserControlState;
  leftSidebarCollapsed: boolean;
  prompt: Extract<AgentEvent, { type: "prompt" }> | undefined;
  onCloseAgentPicker: () => void;
  onCreateAgent: () => void;
  onSelectAgent: (botId: string) => void;
  /** Changes the agent a thread follows; `null` leaves it standalone. */
  onSetThreadAgent: (threadId: string, agentId: string | null) => void;
  /** `reportTo` is the conversation that shows a failure; the changed one by default. */
  onUpdateBot: (
    botId: string,
    updates: Omit<UpdateBotInput, "botId">,
    reportTo?: string,
  ) => Promise<void>;
  /** Live research board; research result messages and the subagents panel render from it. */
  researchBoard?: ResearchBoard | null;
  /** Live child chats of the research runs (the app keeps them current from agent events). */
  researchConversations?: ResearchConversationStore;
  onResearchBoardChange?: (board: ResearchBoard) => void;
  /** The latest change of a context's notes or files, by any conversation. */
  contextChange?: AgentContextChange | null;
  /** Live workflows board: the agent's step sessions are listed with its subagents. */
  workflowBoard?: WorkflowBoard | null;
  /** Live chats of the workflow step sessions. */
  workflowSessions?: WorkflowSessionStore;
  /** "Open step session" from a run: opens the Subagents tab on that session. */
  stepSessionRequest?: { botId: string; sessionId: string; nonce: number } | null;
  /** Live routine board; the agent panel's Routines tab shows this agent's part of it. */
  routineBoard?: RoutineBoard | null;
  onRoutineBoardChange?: (board: RoutineBoard) => void;
  /** The e-mail send status of a routine occurrence whose result is sent by e-mail. */
  renderRoutineEmailStatus?: (occurrence: Occurrence) => JSX.Element;
  onSendMessage: (
    body: string,
    attachmentDraftIds: string[],
    replyToMessageId: string | null,
  ) => Promise<boolean>;
  /** Guided creation: saving each step persists it, so the flow resumes after a restart. */
  onSaveSetupIdentity: (botId: string, name: string, purpose: string) => Promise<void>;
  onChooseSetupWritingMode: (botId: string, mode: AgentWritingMode) => Promise<void>;
  onConfirmSetup: (botId: string, prompt: string) => Promise<void>;
  onDraftSetup: (botId: string, phase: AgentSetupDraftPhase) => Promise<void>;
  onAnswerSetupQuestions: (botId: string, answers: Record<string, string[]>) => Promise<void>;
  onWriteSetupPromptMyself: (botId: string) => Promise<void>;
  onAnswerPrompt: (answers: Record<string, string[]>) => Promise<boolean>;
  onCancelQueuedMessage: (deliveryId: string) => void;
  onResumeQueue: () => void;
  /** Switches the agent to its fallback model; called only from the person's confirmation. */
  onSwitchToFallback?: () => Promise<void>;
  /** Sends the message a provider failure cut off again, on the new model. */
  onResendAfterFallback?: (deliveryId: string) => Promise<void>;
  onDismissFallbackOffer?: () => void;
  /** The person's explicit Retry of a failed provider. */
  onRetryProvider?: (provider: AgentProviderId) => Promise<void>;
  onActivateBrowserTab: (tabId: string) => void;
  onCloseBrowserTab: (tabId: string) => void;
  onToggleLeftSidebar: () => void;
  onOpenAgentSetup: () => Promise<void>;
  onStop: () => void;
  /** Email sends of this agent's replies, by reply message id. */
  emailSends?: Record<string, EmailSend>;
  onSendByEmail?: (messageId: string) => void;
}

interface ComposerDraft {
  text: string;
  attachments: DraftAttachment[];
  replyToMessageId: string | null;
}

interface MediaPreview {
  attachment: AttachmentSummary;
  text: string | null;
  loading: boolean;
  error: string | null;
}

type RightPanelMode = "none" | "browser" | "settings" | "subagents";
type AgentPanelTabId = "subagents" | "context" | "routines";
const AGENT_PANEL_TABS: readonly AgentPanelTabId[] = ["subagents", "context", "routines"];

const EMPTY_DRAFT: ComposerDraft = { text: "", attachments: [], replyToMessageId: null };
const SETTINGS_PANEL_STORAGE_KEY = "openbot:settings-panel-width";
const SETTINGS_PANEL_DEFAULT = 296;
const SETTINGS_PANEL_MIN = 180;
const SETTINGS_PANEL_MAX = 1600;
const BROWSER_PANEL_STORAGE_KEY = "openbot:browser-panel-width";
const BROWSER_PANEL_DEFAULT = 380;
const BROWSER_PANEL_MIN = 220;
const BROWSER_PANEL_MAX = 1600;
const SUBAGENTS_PANEL_STORAGE_KEY = "openbot:subagents-panel-width";
const SUBAGENTS_PANEL_DEFAULT = 380;
const SUBAGENTS_PANEL_MIN = 260;
const SUBAGENTS_PANEL_MAX = 1600;
const CONVERSATION_PANEL_MIN = 96;

const BROWSER_ACTION_LABELS: Record<BrowserControlAction, string> = {
  open: "Opening a page…",
  "list-tabs": "Checking tabs…",
  snapshot: "Reading the page…",
  click: "Clicking…",
  type: "Typing…",
  key: "Using the keyboard…",
  scroll: "Scrolling…",
  back: "Going back…",
  forward: "Going forward…",
  reload: "Reloading…",
  screenshot: "Taking a screenshot…",
  "close-tab": "Closing a tab…",
};

const AVATAR_COLOR_LABELS: Record<BotAvatarColor, string> = {
  auto: "Automatic",
  black: "Black",
  brown: "Brown",
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  cyan: "Cyan",
  blue: "Blue",
  violet: "Violet",
  magenta: "Magenta",
  gray: "Gray",
};

function CloseIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="size-[14px] fill-none stroke-current">
      <path d="m5 5 10 10M15 5 5 15" stroke-width="1.4" stroke-linecap="round" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="size-[14px] fill-current">
      <rect x="6" y="6" width="8" height="8" rx="1.5" />
    </svg>
  );
}

function BackIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="settings-back-icon fill-none stroke-current">
      <path d="m12.5 4-6 6 6 6" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="file-icon fill-none stroke-current">
      <path d="M5 2.5h6l4 4V17.5H5z" stroke-width="1.2" stroke-linejoin="round" />
      <path d="M11 2.5v4h4M7.5 11h5M7.5 14h5" stroke-width="1.2" stroke-linecap="round" />
    </svg>
  );
}

function ComputerIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="size-[14px] fill-none stroke-current">
      <rect x="2.5" y="3" width="15" height="10" rx="1.5" stroke-width="1.3" />
      <path d="M7 17h6M10 13v4" stroke-width="1.3" stroke-linecap="round" />
    </svg>
  );
}

function BrowserControlIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" class="browser-tab-control-icon">
      <path d="M3.25 2.5 11 8.2 7.55 9.3l-1.5 3.45z" />
      <circle cx="11.75" cy="3.75" r="1.45" />
    </svg>
  );
}

function BrowserBackIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      class="browser-toolbar-icon fill-none stroke-current"
    >
      <path d="m12 4-6 6 6 6" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

function BrowserForwardIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      class="browser-toolbar-icon fill-none stroke-current"
    >
      <path d="m8 4 6 6-6 6" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

function BrowserReloadIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      class="browser-toolbar-icon fill-none stroke-current"
    >
      <path d="M15.5 7.5A6 6 0 1 0 16 11" stroke-width="1.3" stroke-linecap="round" />
      <path d="M15.5 4.5v3h-3" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

/**
 * What Bastion offers when the agent's provider failed: a switch to the fallback model that
 * happens only on the person's confirmation, then an explicit resend of the cut-off message.
 */
function FallbackOfferNotice(props: {
  offer: FallbackOffer;
  modelOptions: AgentModelOption[];
  onSwitch: () => Promise<void>;
  onResend: (deliveryId: string) => Promise<void>;
  onDismiss: () => void;
  onRetry?: () => Promise<void>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [retrying, setRetrying] = createSignal(false);
  const retryButton = () => (
    <Show when={props.onRetry}>
      {(retry) => (
        <button
          type="button"
          disabled={busy() || retrying()}
          onClick={async () => {
            if (retrying()) return;
            setRetrying(true);
            try {
              await retry()();
            } finally {
              setRetrying(false);
            }
          }}
        >
          {retrying() ? `Retrying ${provider()}…` : `Retry ${provider()}`}
        </button>
      )}
    </Show>
  );
  const provider = () => providerLabel(props.offer.provider);
  const fallbackName = () => {
    const model = props.offer.fallbackModel;
    if (!model) return null;
    const name = props.modelOptions.find((option) => option.id === model)?.name;
    return name?.trim() || unqualifyModel(model);
  };
  /** A same-provider switch keeps the session; only another provider starts without history. */
  const switchesProvider = () => {
    const model = props.offer.fallbackModel;
    return model !== null && providerOfModel(model) !== props.offer.provider;
  };
  const run = async (action: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };
  const uncertainDetails = () => (
    <Show when={props.offer.uncertain}>
      {(uncertain) => (
        <>
          <Show when={uncertain().text}>
            <blockquote>{uncertain().text}</blockquote>
          </Show>
          <Show when={props.offer.kind === "resend" && uncertain().fromRoutine}>
            <p class="fallback-offer-note">
              The routine will not send its result; run the routine again if you need it.
            </p>
          </Show>
          <p class="fallback-offer-note">
            {uncertain().sent
              ? `This message may have partially run on ${provider()}. It is not sent again unless you choose to.`
              : `This message did not reach ${provider()}. It is not sent again unless you choose to.`}
          </p>
          <Show when={uncertain().toolCalls.length > 0}>
            <p>May have run:</p>
            <ul aria-label="Actions that may have run">
              <For each={uncertain().toolCalls}>{(call) => <li>{call.label}</li>}</For>
            </ul>
          </Show>
        </>
      )}
    </Show>
  );
  return (
    <section class="fallback-offer" aria-label="Fallback model">
      <Show
        when={props.offer.kind === "switch"}
        fallback={
          <>
            <p>
              <strong>Switched to {fallbackName()}.</strong> The interrupted message was not sent
              again.
            </p>
            {uncertainDetails()}
            <div class="fallback-offer-actions">
              <button
                type="button"
                class="fallback-offer-primary"
                disabled={busy()}
                onClick={() => {
                  const deliveryId = props.offer.uncertain?.deliveryId;
                  if (deliveryId) void run(() => props.onResend(deliveryId));
                }}
              >
                Send again on {fallbackName()}
              </button>
              <button type="button" disabled={busy()} onClick={props.onDismiss}>
                Dismiss
              </button>
            </div>
          </>
        }
      >
        <Show
          when={fallbackName()}
          fallback={
            <>
              <p>
                <strong>{provider()} is unavailable.</strong>{" "}
                {props.offer.fallbackOnFailedProvider
                  ? `This agent's fallback model is also on ${provider()}. Choose a fallback on another provider in the model picker so you can switch this agent.`
                  : "Choose a fallback model in the model picker so you can switch this agent when its provider fails."}
              </p>
              <p class="fallback-offer-reason">{props.offer.reason}</p>
              {uncertainDetails()}
              <div class="fallback-offer-actions">
                {retryButton()}
                <button type="button" onClick={props.onDismiss}>
                  Not now
                </button>
              </div>
            </>
          }
        >
          {(name) => (
            <>
              <p>
                <strong>
                  {provider()} is unavailable. Switch this agent to {name()}?
                </strong>
                <Show when={switchesProvider()}>
                  {" "}
                  It starts without this conversation's history.
                </Show>
              </p>
              <p class="fallback-offer-reason">{props.offer.reason}</p>
              {uncertainDetails()}
              <Show when={props.offer.settling}>
                <p class="fallback-offer-note">Settling the interrupted reply first…</p>
              </Show>
              <div class="fallback-offer-actions">
                <button
                  type="button"
                  class="fallback-offer-primary"
                  disabled={busy() || props.offer.settling}
                  onClick={() => void run(props.onSwitch)}
                >
                  Switch to {name()}
                </button>
                {retryButton()}
                <button type="button" disabled={busy()} onClick={props.onDismiss}>
                  Not now
                </button>
              </div>
            </>
          )}
        </Show>
      </Show>
    </section>
  );
}

function AgentActivityIndicator(props: {
  bot: BotProfile | undefined;
  /** The agent a thread follows. */
  threadAgent: BotProfile | undefined;
  state: "Queued" | "Working" | null;
}) {
  return (
    <div
      class="agent-activity-entry"
      classList={{ "agent-activity-entry-visible": props.state !== null }}
      role="status"
      aria-hidden={props.state === null}
      aria-label={
        props.state ? `${props.bot?.name ?? "Agent"} is ${props.state.toLowerCase()}` : undefined
      }
    >
      <Show
        when={props.bot?.kind === "thread" && !props.threadAgent}
        fallback={
          <AgentAvatar bot={props.threadAgent ?? props.bot} class="agent-activity-avatar" />
        }
      >
        <ThreadMark class="agent-activity-avatar" />
      </Show>
      <div class="agent-activity-bubble" aria-hidden="true">
        <span>{props.state ?? "Working"}</span>
        <span class="agent-activity-dots">
          <i />
          <i />
          <i />
        </span>
      </div>
    </div>
  );
}

export function Conversation(props: ConversationProps) {
  const agentReady = () => props.agentStatus.phase === "ready";
  const [drafts, setDrafts] = createSignal<Record<string, ComposerDraft>>({});
  const [showAttachments, setShowAttachments] = createSignal(false);
  const [attachmentBusy, setAttachmentBusy] = createSignal(false);
  const [composerError, setComposerError] = createSignal<string | null>(null);
  const [settingsSaveError, setSettingsSaveError] = createSignal<string | null>(null);
  const [submitting, setSubmitting] = createSignal(false);
  const [dropActive, setDropActive] = createSignal(false);
  const [rightPanels, setRightPanels] = createSignal<Record<string, RightPanelMode>>({});
  const [selectedSubagentRuns, setSelectedSubagentRuns] = createSignal<
    Record<string, string | null>
  >({});
  const researchConversations = props.researchConversations ?? createResearchConversationStore();
  const [selectedStepSessions, setSelectedStepSessions] = createSignal<
    Record<string, string | null>
  >({});
  let lastHandledStepSessionNonce = 0;
  const [settingsName, setSettingsName] = createSignal("");
  const [settingsTitle, setSettingsTitle] = createSignal("");
  const [settingsNotifications, setSettingsNotifications] = createSignal(true);
  const [settingsAcceptsResearch, setSettingsAcceptsResearch] = createSignal(false);
  const [settingsModel, setSettingsModel] = createSignal<AgentModelId>("gpt-5.6-luna");
  const [settingsReasoning, setSettingsReasoning] = createSignal<AgentReasoningEffort>("medium");
  const [avatarPickerOpen, setAvatarPickerOpen] = createSignal(false);
  const [avatarShape, setAvatarShape] = createSignal<BotAvatarShape>(DEFAULT_AVATAR_SHAPE);
  const [avatarColor, setAvatarColor] = createSignal<BotAvatarColor>("orange");
  const [browserAddress, setBrowserAddress] = createSignal("https://www.google.com");
  const [mediaPreview, setMediaPreview] = createSignal<MediaPreview | null>(null);
  const [pickerQuery, setPickerQuery] = createSignal("");
  const [activePickerOption, setActivePickerOption] = createSignal(0);
  const [settingsPanelWidth, setSettingsPanelWidth] = createSignal(
    readPanelWidth(
      SETTINGS_PANEL_STORAGE_KEY,
      SETTINGS_PANEL_DEFAULT,
      SETTINGS_PANEL_MIN,
      SETTINGS_PANEL_MAX,
    ),
  );
  const [subagentsPanelWidth, setSubagentsPanelWidth] = createSignal(
    readPanelWidth(
      SUBAGENTS_PANEL_STORAGE_KEY,
      SUBAGENTS_PANEL_DEFAULT,
      SUBAGENTS_PANEL_MIN,
      SUBAGENTS_PANEL_MAX,
    ),
  );
  const [browserPanelWidth, setBrowserPanelWidth] = createSignal(
    readPanelWidth(
      BROWSER_PANEL_STORAGE_KEY,
      BROWSER_PANEL_DEFAULT,
      BROWSER_PANEL_MIN,
      BROWSER_PANEL_MAX,
    ),
  );
  const selectedModel = createMemo(() => {
    const model = effectiveModel(settingsModel(), props.modelOptions, props.agentStatus);
    return props.modelOptions.find((option) => option.id === model);
  });
  const reasoningOptions = createMemo(
    () => selectedModel()?.supportedReasoningEfforts ?? ["medium" as const],
  );
  // Only agents created with the guided flow have `setup`; older agents never see it.
  const setupInProgress = createMemo(() => Boolean(props.bot?.setup));
  const currentDraft = createMemo(() => {
    const id = props.bot?.id;
    return id ? (drafts()[id] ?? EMPTY_DRAFT) : EMPTY_DRAFT;
  });
  const replyTarget = createMemo(() => {
    const id = currentDraft().replyToMessageId;
    return id ? props.messages.find((message) => message.id === id) : undefined;
  });
  /** A standalone thread (Threads): no avatar, settings or routines; renamed in place. */
  const isThreadBot = () => props.bot?.kind === "thread";
  /** Agents only: what pickers offer. `props.bots` keeps threads too, for name lookups. */
  const agentBots = createMemo(() => props.bots.filter((bot) => bot.kind !== "thread"));
  /** The agent the open thread follows. */
  const threadAgent = createMemo(() => threadAgentOf(props.bot, props.bots));
  /** Whose notes and files this conversation uses: a thread without an agent has none. */
  const contextOwner = () => (isThreadBot() ? threadAgent() : props.bot);
  const agentContext = createAgentContext({
    conversationId: () => props.bot?.id,
    ownerId: () => contextOwner()?.id,
    change: () => props.contextChange,
  });
  /** The thread the sidebar's "Rename thread" asked to rename, until its title field opens. */
  const [pendingRename, setPendingRename] = createSignal<string | null>(null);
  const filteredPickerBots = createMemo(() => {
    const query = pickerQuery().trim().toLowerCase();
    return query
      ? agentBots().filter((bot) => `${bot.name} ${bot.role}`.toLowerCase().includes(query))
      : agentBots();
  });
  const activeRightPanel = createMemo<RightPanelMode>(() => {
    if (props.agentPickerOpen) return "none";
    const botId = props.bot?.id;
    return botId ? (rightPanels()[botId] ?? "none") : "none";
  });
  const screenOpen = () => activeRightPanel() === "browser";
  const settingsOpen = () => activeRightPanel() === "settings";
  // The Subagents button opens one panel with two tabs; opening it from the header shows Subagents.
  const [agentPanelTab, setAgentPanelTab] = createSignal<AgentPanelTabId>("subagents");
  const subagentsOpen = () => activeRightPanel() === "subagents";
  const runningSubagents = createMemo(() => {
    const botId = props.bot?.id;
    if (!botId) return 0;
    const research = (props.researchBoard?.runs ?? []).filter(
      (run) => run.botId === botId && run.status === "running",
    ).length;
    const steps = props.workflowBoard
      ? stepSessionsOf(props.workflowBoard, botId).filter((session) => session.status === "running")
          .length
      : 0;
    return research + steps;
  });
  /** This agent's routines, for the Routines tab badge and the Settings summary. */
  const agentRoutines = createMemo(() =>
    (props.routineBoard?.routines ?? []).filter(
      (routine) => routine.botId === props.bot?.id && !routine.ownerDeleted,
    ),
  );
  const agentMissedRoutines = () => agentRoutines().filter((routine) => routine.missed).length;
  const selectedSubagentRun = () => {
    const botId = props.bot?.id;
    return botId ? (selectedSubagentRuns()[botId] ?? null) : null;
  };
  const selectedStepSession = () => {
    const botId = props.bot?.id;
    return botId ? (selectedStepSessions()[botId] ?? null) : null;
  };
  const browserTabs = createMemo(() => {
    const bot = props.bot;
    if (!bot) return [];
    return props.browserTabs.filter((tab) =>
      tab.ownerBotId
        ? tab.ownerBotId === bot.id
        : Boolean(bot.threadId && tab.ownerThreadId === bot.threadId),
    );
  });
  const activeBrowserTab = createMemo(
    () => browserTabs().find((tab) => tab.id === props.activeBrowserTabId) ?? browserTabs()[0],
  );
  const activeBrowserControl = createMemo(() => {
    const sessions = props.browserControlState.sessions;
    const activeTab = activeBrowserTab();
    const forActiveTab = activeTab?.ownerThreadId
      ? sessions.filter((session) => session.threadId === activeTab.ownerThreadId)
      : [];
    const forActiveBot = props.bot?.threadId
      ? sessions.filter((session) => session.threadId === props.bot?.threadId)
      : [];
    const candidates = forActiveTab.length > 0 ? forActiveTab : forActiveBot;
    return (
      [...candidates]
        .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
        .find((session) => session.phase === "acting") ?? candidates.at(-1)
    );
  });
  const browserControlBot = createMemo(() => {
    const control = activeBrowserControl();
    return control ? props.bots.find((bot) => bot.threadId === control.threadId) : undefined;
  });
  const browserControlForTab = (tab: BrowserTab) => {
    const sessions = props.browserControlState.sessions;
    return (
      sessions.find((session) => session.tabId === tab.id) ??
      sessions.find(
        (session) =>
          session.tabId === null &&
          tab.id === activeBrowserTab()?.id &&
          session.threadId === tab.ownerThreadId,
      )
    );
  };
  const browserControllerForTab = (tab: BrowserTab) => {
    const control = browserControlForTab(tab);
    return control ? props.bots.find((bot) => bot.threadId === control.threadId) : undefined;
  };
  /** A delivery whose runtime is gone: Stop ends it instead of waiting for recovery. */
  const awaitingRecovery = () =>
    Boolean(
      props.queue?.deliveries.some(
        (delivery) =>
          (delivery.status === "starting" || delivery.status === "running") &&
          delivery.awaitingRecovery,
      ),
    );
  const agentActivity = createMemo<"Queued" | "Working" | null>(() => {
    if (
      props.activeTurnId ||
      props.queue?.deliveries.some(
        (delivery) =>
          (delivery.status === "starting" || delivery.status === "running") &&
          !delivery.awaitingRecovery,
      )
    ) {
      return "Working";
    }
    if (
      !props.queue?.paused &&
      props.queue?.deliveries.some((delivery) => delivery.status === "queued")
    ) {
      return "Queued";
    }
    return null;
  });
  /**
   * The agent shown at work: the one the turn started with, as a choice made meanwhile only
   * applies from the next turn.
   */
  const workingAgent = () => {
    const started = props.turnAgent;
    return started && started.turnId === props.activeTurnId ? started.agent : threadAgent();
  };
  const queueBarVisible = createMemo(
    () =>
      Boolean(props.queue?.paused) ||
      Boolean(props.queue?.deliveries.some((item) => item.status === "queued")),
  );
  const seenMessageIds = new Set<string>();
  const [fadeAtTop, setFadeAtTop] = createSignal(false);
  const [fadeAtBottom, setFadeAtBottom] = createSignal(false);
  let scrollElement: HTMLDivElement | undefined;
  let conversationPanel: HTMLElement | undefined;
  let browserSurface: HTMLDivElement | undefined;
  let browserResizeObserver: ResizeObserver | undefined;
  let browserWindowResizeHandler: (() => void) | undefined;
  let browserVisibilityFrame: number | undefined;
  let browserBoundsFrame: number | undefined;
  let browserVisibilityGeneration = 0;
  let pickerInput: HTMLInputElement | undefined;
  let stickToLatest = true;
  let lastConversationBotId: string | undefined;
  let lastPanelBotId: string | undefined;
  let lastHandledSettingsRequestNonce: number | undefined;
  let lastSettingsSignature: string | undefined;
  const importTargetBots = new Map<string, string>();

  async function saveBotPatch(updates: Omit<UpdateBotInput, "botId">): Promise<boolean> {
    const botId = props.bot?.id;
    if (!botId) return false;
    setSettingsSaveError(null);
    try {
      await props.onUpdateBot(botId, updates);
      return true;
    } catch (error) {
      setSettingsSaveError(
        error instanceof Error ? error.message : "Could not save agent settings.",
      );
      return false;
    }
  }

  /** Saves the character picked during guided creation; the selection reverts if saving fails. */
  async function selectSetupAvatarShape(shape: BotAvatarShape): Promise<void> {
    const previousShape = avatarShape();
    setAvatarShape(shape);
    setComposerError(null);
    if (await saveBotPatch({ avatarShape: shape })) return;
    setAvatarShape(previousShape);
    setComposerError("Could not change the face. Try again.");
  }

  async function selectModel(
    model: AgentModelId,
    persist = true,
    reportComposerError = false,
  ): Promise<boolean> {
    const option = props.modelOptions.find((candidate) => candidate.id === model);
    if (!option) return false;
    const reasoningEffort = option.supportedReasoningEfforts.includes(settingsReasoning())
      ? settingsReasoning()
      : option.defaultReasoningEffort;
    const previousModel = settingsModel();
    const previousReasoning = settingsReasoning();
    setSettingsModel(model);
    setSettingsReasoning(reasoningEffort);
    if (!persist) return true;
    if (reportComposerError) setComposerError(null);
    const saved = await saveBotPatch({ model, reasoningEffort });
    if (saved) return true;
    setSettingsModel(previousModel);
    setSettingsReasoning(previousReasoning);
    if (reportComposerError) setComposerError("Could not change model. Try again.");
    return false;
  }

  function updateScrollFade(element = scrollElement) {
    if (!element) return;
    const remaining = element.scrollHeight - element.scrollTop - element.clientHeight;
    setFadeAtTop(element.scrollTop > 2);
    setFadeAtBottom(remaining > 2);
  }

  const markMessageSeen = (messageId: string): boolean => {
    const key = `${props.bot?.id ?? "none"}:${messageId}`;
    if (seenMessageIds.has(key)) return false;
    seenMessageIds.add(key);
    return true;
  };

  const updateCurrentDraft = (patch: Partial<ComposerDraft>) => {
    const id = props.bot?.id;
    if (!id) return;
    setDrafts((current) => ({ ...current, [id]: { ...(current[id] ?? EMPTY_DRAFT), ...patch } }));
  };

  onMount(() => {
    const unsubscribeImport = window.openbot.agent.onAttachmentImport((event) => {
      if (event.type === "started") {
        const botId = props.bot?.id;
        if (botId) importTargetBots.set(event.requestId, botId);
        setAttachmentBusy(true);
        setComposerError(null);
      } else if (event.type === "error") {
        importTargetBots.delete(event.requestId);
        setAttachmentBusy(false);
        setComposerError(event.message);
      } else {
        setAttachmentBusy(false);
        const botId = importTargetBots.get(event.requestId);
        importTargetBots.delete(event.requestId);
        if (botId && props.bots.some((bot) => bot.id === botId)) {
          addAttachments(event.attachments, botId);
        } else {
          for (const attachment of event.attachments) {
            void window.openbot.agent.discardDraftAttachment(attachment.id);
          }
        }
      }
    });
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      hideBrowserPanel();
      setMediaPreview(null);
      setAvatarPickerOpen(false);
      props.onCloseAgentPicker();
    };
    window.addEventListener("keydown", closeOnEscape);
    const scrollResizeObserver = new ResizeObserver(() => updateScrollFade());
    if (scrollElement) scrollResizeObserver.observe(scrollElement);
    requestAnimationFrame(() => updateScrollFade());
    onCleanup(() => {
      scrollResizeObserver.disconnect();
      unsubscribeImport();
      window.removeEventListener("keydown", closeOnEscape);
    });
  });

  createEffect(() => {
    const botId = props.bot?.id;
    const lastMessage = props.messages[props.messages.length - 1];
    props.activeTurnId;
    props.queue?.deliveries
      .map((delivery) => `${delivery.id}:${delivery.status}:${delivery.awaitingRecovery}`)
      .join("|");
    lastMessage?.body;
    lastMessage?.status;
    lastMessage?.exchange?.deliveries
      .map((delivery) => `${delivery.id}:${delivery.status}:${delivery.position}`)
      .join("|");
    props.loaded;
    props.agentPickerOpen;
    props.prompt;
    if (botId !== lastConversationBotId) {
      lastConversationBotId = botId;
      stickToLatest = true;
    }
    requestAnimationFrame(() => {
      if (!scrollElement) return;
      if (stickToLatest) scrollElement.scrollTop = scrollElement.scrollHeight;
      updateScrollFade(scrollElement);
    });
  });

  createEffect(
    on(
      () => agentContext.board()?.suggestions.length ?? 0,
      (count, previous = 0) => {
        // Decided now: the card is tall enough for the next scroll event to read as scrolled away.
        const follow = stickToLatest && count > previous;
        requestAnimationFrame(() => {
          if (!scrollElement) return;
          if (follow) scrollElement.scrollTop = scrollElement.scrollHeight;
          updateScrollFade(scrollElement);
        });
      },
    ),
  );

  createEffect(() => {
    const bot = props.bot;
    if (!bot) return;
    const signature = [
      bot.id,
      bot.name,
      bot.role,
      String(bot.notifications),
      String(bot.acceptsResearch),
      bot.model,
      bot.reasoningEffort,
      bot.avatarShape,
      bot.avatarColor,
    ].join("\u0000");
    if (signature === lastSettingsSignature) return;
    lastSettingsSignature = signature;
    setSettingsName(bot.name);
    setSettingsTitle(bot.role);
    setSettingsNotifications(bot.notifications);
    setSettingsAcceptsResearch(bot.acceptsResearch);
    setSettingsModel(bot.model);
    setSettingsReasoning(bot.reasoningEffort);
    setAvatarShape(bot.avatarShape);
    setAvatarColor(bot.avatarColor);
    setAvatarPickerOpen(false);
  });

  createEffect(() => {
    const botId = props.bot?.id;
    if (botId === lastPanelBotId) return;
    const previousBotId = lastPanelBotId;
    lastPanelBotId = botId;
    if (!previousBotId || !botId || rightPanels()[botId] !== "settings") return;
    setRightPanels((current) => ({ ...current, [botId]: "none" }));
  });

  createEffect(() => {
    const request = props.settingsRequest;
    if (
      !request ||
      props.bot?.id !== request.botId ||
      request.nonce === lastHandledSettingsRequestNonce
    )
      return;
    lastHandledSettingsRequestNonce = request.nonce;
    // A thread has no settings panel: its "Rename thread" opens the title field.
    if (isThreadBot()) setPendingRename(request.botId);
    else setActiveRightPanel("settings");
  });

  createEffect(() => {
    const request = props.stepSessionRequest;
    if (
      !request ||
      props.bot?.id !== request.botId ||
      request.nonce === lastHandledStepSessionNonce
    )
      return;
    lastHandledStepSessionNonce = request.nonce;
    selectStepSession(request.sessionId);
    setAgentPanelTab("subagents");
    setActiveRightPanel("subagents");
  });

  createEffect(() => {
    if (!props.agentPickerOpen) return;
    setPickerQuery("");
    setActivePickerOption(0);
    requestAnimationFrame(() => pickerInput?.focus());
  });

  createEffect(() => {
    props.bot?.id;
    const activeTab = activeBrowserTab();
    setBrowserAddress(activeTab?.url ?? "https://www.google.com");
    if (screenOpen() && activeTab && activeTab.id !== props.activeBrowserTabId) {
      props.onActivateBrowserTab(activeTab.id);
    }
  });

  createEffect(() => {
    const controlledBotIds = new Set(
      props.browserControlState.sessions
        .map((session) => props.bots.find((bot) => bot.threadId === session.threadId)?.id)
        .filter((botId): botId is string => Boolean(botId)),
    );
    if (controlledBotIds.size === 0) return;
    setRightPanels((current) => {
      const next = { ...current };
      let changed = false;
      for (const botId of controlledBotIds) {
        if (next[botId] === "browser") continue;
        next[botId] = "browser";
        changed = true;
      }
      return changed ? next : current;
    });
  });

  createEffect(() => {
    const botId = props.bot?.id;
    const visible = screenOpen();
    const generation = ++browserVisibilityGeneration;
    if (browserVisibilityFrame !== undefined) cancelAnimationFrame(browserVisibilityFrame);
    browserResizeObserver?.disconnect();
    browserResizeObserver = undefined;
    if (browserWindowResizeHandler)
      window.removeEventListener("resize", browserWindowResizeHandler);
    browserWindowResizeHandler = undefined;
    if (browserBoundsFrame !== undefined) cancelAnimationFrame(browserBoundsFrame);
    browserBoundsFrame = undefined;
    if (!visible) {
      void window.openbot.browser.setVisible({ visible: false });
      return;
    }
    browserVisibilityFrame = requestAnimationFrame(() => {
      browserVisibilityFrame = undefined;
      if (
        generation !== browserVisibilityGeneration ||
        props.bot?.id !== botId ||
        !screenOpen() ||
        !browserSurface
      ) {
        return;
      }
      const syncBounds = () => {
        if (
          generation !== browserVisibilityGeneration ||
          props.bot?.id !== botId ||
          !screenOpen() ||
          !browserSurface
        ) {
          return;
        }
        const bounds = browserSurface.getBoundingClientRect();
        void window.openbot.browser.setVisible({
          visible: true,
          bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
        });
      };
      syncBounds();
      const scheduleBoundsSync = () => {
        if (browserBoundsFrame !== undefined) cancelAnimationFrame(browserBoundsFrame);
        browserBoundsFrame = requestAnimationFrame(() => {
          browserBoundsFrame = undefined;
          syncBounds();
        });
      };
      browserResizeObserver = new ResizeObserver(scheduleBoundsSync);
      browserResizeObserver.observe(browserSurface);
      browserWindowResizeHandler = scheduleBoundsSync;
      window.addEventListener("resize", browserWindowResizeHandler);
    });
  });

  onCleanup(() => {
    browserVisibilityGeneration += 1;
    if (browserVisibilityFrame !== undefined) cancelAnimationFrame(browserVisibilityFrame);
    if (browserBoundsFrame !== undefined) cancelAnimationFrame(browserBoundsFrame);
    browserResizeObserver?.disconnect();
    if (browserWindowResizeHandler)
      window.removeEventListener("resize", browserWindowResizeHandler);
    void window.openbot.browser.setVisible({ visible: false });
  });

  function addAttachments(selected: DraftAttachment[], botId = props.bot?.id) {
    if (!botId) return;
    const draft = drafts()[botId] ?? EMPTY_DRAFT;
    const available = Math.max(0, 10 - draft.attachments.length);
    const accepted = selected.slice(0, available);
    for (const attachment of selected.slice(available)) {
      void window.openbot.agent.discardDraftAttachment(attachment.id);
    }
    setDrafts((current) => ({
      ...current,
      [botId]: {
        ...(current[botId] ?? EMPTY_DRAFT),
        attachments: [...draft.attachments, ...accepted],
      },
    }));
    if (selected.length > accepted.length) setComposerError("You can attach at most 10 files.");
    setShowAttachments(false);
  }

  async function chooseAttachments() {
    if (attachmentBusy()) return;
    setAttachmentBusy(true);
    setComposerError(null);
    try {
      addAttachments(await window.openbot.agent.chooseAttachments());
    } catch (error) {
      setComposerError(error instanceof Error ? error.message : String(error));
    } finally {
      setAttachmentBusy(false);
    }
  }

  async function submitMessage(override?: string) {
    const botId = props.bot?.id;
    const draft = currentDraft();
    const text = override ?? expandComposerMentions(draft.text);
    const attachments = override ? [] : draft.attachments;
    if (!botId || submitting() || setupInProgress() || (!text.trim() && attachments.length === 0))
      return;
    stickToLatest = true;
    setSubmitting(true);
    setComposerError(null);
    const sent = await props.onSendMessage(
      text,
      attachments.map((item) => item.id),
      override ? null : draft.replyToMessageId,
    );
    setSubmitting(false);
    if (sent) setDrafts((current) => ({ ...current, [botId]: EMPTY_DRAFT }));
  }

  function replyToMessage(message: BotMessage) {
    updateCurrentDraft({ replyToMessageId: message.id });
  }

  async function reactToMessage(message: BotMessage, emoji: MessageReaction | null) {
    const botId = props.bot?.id;
    if (!botId) return;
    try {
      await window.openbot.agent.setMessageReaction({ botId, messageId: message.id, emoji });
    } catch (error) {
      setComposerError(error instanceof Error ? error.message : String(error));
    }
  }

  function removeAttachment(id: string) {
    updateCurrentDraft({
      attachments: currentDraft().attachments.filter((attachment) => attachment.id !== id),
    });
    void window.openbot.agent.discardDraftAttachment(id);
  }

  async function openBrowserAddress() {
    const value = browserAddress().trim();
    if (!value) return;
    const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    try {
      const tab = await window.openbot.browser.open({
        url,
        ownerThreadId: props.bot?.threadId ?? null,
        ownerBotId: props.bot?.id ?? null,
      });
      setBrowserAddress(tab.url);
      setActiveRightPanel("browser");
    } catch {
      setBrowserAddress(url);
    }
  }

  async function openMessageLink(url: string) {
    try {
      await window.openbot.openUrl(url);
    } catch {
      setComposerError("Could not open the link.");
    }
  }

  function showBrowserPanel() {
    setActiveRightPanel("browser");
    if (browserTabs().length === 0) void openBrowserAddress();
  }

  function hideBrowserPanel() {
    setActiveRightPanel("none");
    void window.openbot.browser.setVisible({ visible: false });
  }

  function selectSubagentRun(runId: string | null) {
    const botId = props.bot?.id;
    if (!botId) return;
    setSelectedSubagentRuns((current) => ({ ...current, [botId]: runId }));
    if (runId) setSelectedStepSessions((current) => ({ ...current, [botId]: null }));
  }

  /** One session shows at a time: a workflow step session or a research child session. */
  function selectStepSession(sessionId: string | null) {
    const botId = props.bot?.id;
    if (!botId) return;
    setSelectedStepSessions((current) => ({ ...current, [botId]: sessionId }));
    if (sessionId) setSelectedSubagentRuns((current) => ({ ...current, [botId]: null }));
  }

  /** "Open research" on a result: the subagents panel, on that run's child session. */
  function openResearchRun(runId: string) {
    selectSubagentRun(runId);
    setAgentPanelTab("subagents");
    setActiveRightPanel("subagents");
  }

  /** The header's Subagents button: opening the panel always lands on the Subagents tab. */
  function toggleAgentPanel() {
    if (subagentsOpen()) {
      setActiveRightPanel("none");
      return;
    }
    setAgentPanelTab("subagents");
    setActiveRightPanel("subagents");
  }

  /** Settings' "Edit in Context": the agent panel, on its Context tab. */
  function openContextTab() {
    setAgentPanelTab("context");
    setActiveRightPanel("subagents");
  }

  /** Settings' "Manage routines": the agent panel, on its Routines tab. */
  function openRoutinesTab() {
    setAgentPanelTab("routines");
    setActiveRightPanel("subagents");
  }

  /** For the Context tab of a thread that follows an agent. */
  const followedAgent = () => {
    const agent = threadAgent();
    return agent
      ? { name: agent.name, threadHasPrompt: Boolean(props.bot?.description.trim()) }
      : undefined;
  };

  /** The first lines of the agent's prompt, for the Instructions preview in Settings. */
  const instructionsPreview = createMemo(() =>
    (props.bot?.description ?? "")
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => line.trim())
      .slice(0, 3)
      .join("\n"),
  );

  function showBrowserTab(tabId: string) {
    props.onActivateBrowserTab(tabId);
    setActiveRightPanel("browser");
  }

  function setActiveRightPanel(mode: RightPanelMode) {
    const botId = props.bot?.id;
    if (!botId) return;
    setRightPanels((current) =>
      current[botId] === mode ? current : { ...current, [botId]: mode },
    );
  }

  async function previewAttachment(attachment: AttachmentSummary) {
    if (!attachment.previewUrl || attachment.previewKind === "none") return;
    setMediaPreview({
      attachment,
      text: null,
      loading: attachment.previewKind === "text",
      error: null,
    });
    if (attachment.previewKind !== "text") return;
    try {
      const response = await fetch(attachment.previewUrl);
      if (!response.ok) throw new Error("Preview is unavailable.");
      const text = await response.text();
      setMediaPreview((current) =>
        current?.attachment.id === attachment.id
          ? { ...current, text: text.slice(0, 1_000_000), loading: false }
          : current,
      );
    } catch (error) {
      setMediaPreview((current) =>
        current?.attachment.id === attachment.id
          ? {
              ...current,
              loading: false,
              error: error instanceof Error ? error.message : String(error),
            }
          : current,
      );
    }
  }

  function attachmentAction(attachment: AttachmentSummary, action: "open" | "reveal") {
    void window.openbot.agent
      .openAttachment({ attachmentId: attachment.id, action })
      .catch((error) => setComposerError(error instanceof Error ? error.message : String(error)));
  }

  function handlePickerKeyDown(event: KeyboardEvent) {
    const optionCount = filteredPickerBots().length + 1;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActivePickerOption((current) => (current + 1) % optionCount);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActivePickerOption((current) => (current - 1 + optionCount) % optionCount);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const bot = filteredPickerBots()[activePickerOption() - 1];
      if (activePickerOption() === 0) props.onCreateAgent();
      else if (bot) props.onSelectAgent(bot.id);
    } else if (event.key === "Escape") props.onCloseAgentPicker();
  }

  // Inert while a group is shown in its place: nothing of it can be focused or typed into.
  createEffect(() => conversationPanel?.toggleAttribute("inert", props.hidden === true));

  return (
    <main
      ref={(element) => (conversationPanel = element)}
      aria-label="Conversation"
      class="conversation-panel"
      hidden={props.hidden === true}
      classList={{
        "conversation-drop-active": dropActive(),
        "browser-panel-active": screenOpen(),
        "subagents-panel-active": subagentsOpen(),
      }}
      style={`--settings-panel-width: ${settingsPanelWidth()}px; --browser-panel-width: ${browserPanelWidth()}px; --subagents-panel-width: ${subagentsPanelWidth()}px`}
      onDragEnter={(event) => {
        if (event.dataTransfer?.types.includes("Files")) setDropActive(true);
      }}
      onDragOver={(event) => {
        if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDropActive(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDropActive(false);
      }}
    >
      <Show when={dropActive()}>
        <div class="attachment-drop-overlay">Drop files to attach</div>
      </Show>
      <header class="window-drag conversation-header">
        <Show when={props.leftSidebarCollapsed}>
          <button
            type="button"
            class="sidebar-icon-button sidebar-restore-button no-drag"
            aria-label="Show sidebar"
            aria-controls="bot-sidebar"
            aria-expanded="false"
            title="Show sidebar"
            onClick={props.onToggleLeftSidebar}
          >
            <SidebarToggleIcon />
          </button>
        </Show>
        <Show
          when={props.agentPickerOpen}
          fallback={
            <>
              <Show when={props.bot}>
                {(bot) => (
                  <Show
                    when={isThreadBot()}
                    fallback={
                      <button
                        type="button"
                        class="conversation-title no-drag"
                        aria-label="View agent settings"
                        onClick={() => {
                          setActiveRightPanel("settings");
                        }}
                      >
                        <AgentAvatar bot={bot()} />
                        <h1>{bot().name}</h1>
                      </button>
                    }
                  >
                    <div class="thread-heading">
                      <ThreadTitle
                        botId={bot().id}
                        name={bot().name}
                        renamePending={pendingRename() === bot().id}
                        onRenameStarted={() => setPendingRename(null)}
                        onRename={(name) => props.onUpdateBot(bot().id, { name })}
                      />
                      <ThreadAgentPicker
                        agent={threadAgent()}
                        agents={props.bots}
                        onChange={(agentId) => props.onSetThreadAgent(bot().id, agentId)}
                      />
                    </div>
                  </Show>
                )}
              </Show>
              <div class="conversation-header-actions no-drag">
                <Show when={props.bot}>
                  <ProviderModelPicker
                    value={settingsModel()}
                    modelOptions={props.modelOptions}
                    agentStatus={props.agentStatus}
                    disabled={!agentReady() || agentActivity() === "Working"}
                    disabledReason={
                      agentActivity() === "Working"
                        ? "Wait for the current work to finish before changing models."
                        : isThreadBot()
                          ? "Models are available after a provider CLI connects."
                          : "Models are available after an agent CLI connects."
                    }
                    ariaLabel={isThreadBot() ? "Thread model" : undefined}
                    menuLabel={isThreadBot() ? "Choose thread model" : undefined}
                    onChange={(model) => void selectModel(model, true, true)}
                    fallbackModel={props.bot?.fallbackModel ?? null}
                    onFallbackChange={(model) => void saveBotPatch({ fallbackModel: model })}
                    onRetryProvider={props.onRetryProvider}
                  />
                </Show>
                <Show when={props.bot && !isThreadBot() && props.onAddToGroup}>
                  <button
                    type="button"
                    class="header-panel-toggle add-to-group-button"
                    aria-label="Add to group…"
                    title="Add to group…"
                    onClick={() => props.onAddToGroup?.()}
                  >
                    <AddToGroupIcon />
                  </button>
                </Show>
                <Show when={props.bot}>
                  <button
                    type="button"
                    class="header-panel-toggle subagents-button"
                    aria-label="Subagents"
                    title={
                      runningSubagents() > 0
                        ? `Subagents (${runningSubagents()} running)`
                        : "Subagents"
                    }
                    aria-expanded={subagentsOpen()}
                    aria-controls="subagents-side-panel"
                    data-testid="subagents-toggle"
                    data-running={runningSubagents()}
                    onClick={toggleAgentPanel}
                  >
                    <SubagentsIcon />
                    <Show when={runningSubagents() > 0}>
                      <span
                        class="subagents-badge"
                        data-testid="subagents-running-count"
                        aria-hidden="true"
                      >
                        {runningSubagents()}
                      </span>
                    </Show>
                  </button>
                </Show>
                <button
                  type="button"
                  class="header-panel-toggle computer-button"
                  classList={{ "computer-button-agent-active": Boolean(activeBrowserControl()) }}
                  aria-label={
                    activeBrowserControl()
                      ? `${browserControlBot()?.name ?? "Agent"} is controlling the browser`
                      : screenOpen()
                        ? "Hide computer"
                        : "Open computer"
                  }
                  aria-expanded={screenOpen()}
                  onClick={() => {
                    if (screenOpen()) hideBrowserPanel();
                    else showBrowserPanel();
                  }}
                >
                  <ComputerIcon />
                  <Show when={activeBrowserControl()}>
                    <span class="computer-control-dot" aria-hidden="true" />
                  </Show>
                </button>
              </div>
            </>
          }
        >
          <div class="agent-picker-root no-drag">
            <label class="agent-recipient-field">
              <span>To:</span>
              <input
                ref={(element) => (pickerInput = element)}
                role="combobox"
                aria-label="To:"
                aria-expanded="true"
                placeholder="Search or create agents"
                value={pickerQuery()}
                onInput={(event) => {
                  setPickerQuery(event.currentTarget.value);
                  setActivePickerOption(0);
                }}
                onKeyDown={handlePickerKeyDown}
              />
            </label>
            <div class="agent-picker-menu" role="listbox">
              <button
                type="button"
                role="option"
                aria-selected={activePickerOption() === 0}
                class="agent-picker-option agent-picker-create"
                disabled={props.creatingAgent}
                onClick={props.onCreateAgent}
              >
                <span class="agent-picker-plus">
                  <PlusIcon />
                </span>
                <span>{props.creatingAgent ? "Creating agent…" : "Create new agent"}</span>
              </button>
              <For each={filteredPickerBots()}>
                {(bot, index) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={activePickerOption() === index() + 1}
                    class="agent-picker-option"
                    onClick={() => props.onSelectAgent(bot.id)}
                  >
                    <AgentAvatar bot={bot} />
                    <span>{bot.name}</span>
                  </button>
                )}
              </For>
            </div>
          </div>
        </Show>
      </header>

      <div
        class="conversation-scroll"
        classList={{
          "scroll-fade-top": fadeAtTop(),
          "scroll-fade-bottom": fadeAtBottom(),
        }}
        ref={(element) => (scrollElement = element)}
        onScroll={(event) => {
          const element = event.currentTarget;
          stickToLatest = element.scrollHeight - element.scrollTop - element.clientHeight <= 80;
          updateScrollFade(element);
        }}
      >
        <Show when={!props.agentPickerOpen && props.loaded}>
          <Show when={!agentReady()}>
            <section class="agent-setup-card" role="status">
              <div>
                <strong>
                  {props.agentStatus.phase === "starting" ||
                  props.agentStatus.phase === "restarting"
                    ? "Connecting to agent CLIs…"
                    : "Agent CLI setup required"}
                </strong>
                <p>
                  {props.agentStatus.message ??
                    "Install and sign in to Codex CLI, Claude CLI, GitHub Copilot CLI, Antigravity CLI (for Gemini) or Grok Build (for Grok), then check again."}
                </p>
              </div>
              <Show
                when={
                  props.agentStatus.phase !== "starting" && props.agentStatus.phase !== "restarting"
                }
              >
                <button
                  type="button"
                  onClick={() =>
                    void props
                      .onOpenAgentSetup()
                      .catch((error) =>
                        setComposerError(error instanceof Error ? error.message : String(error)),
                      )
                  }
                >
                  Setup guide
                </button>
              </Show>
            </section>
          </Show>
          <Show when={props.messages.length > 0}>
            <div class="time-marker">
              <span>{props.messages[0]?.time ?? "now"}</span>
            </div>
          </Show>
          <Show when={agentReady() && props.bot?.setup ? props.bot.id : undefined} keyed>
            {(botId) => (
              <Show when={props.bot?.setup}>
                {(setup) => (
                  <AgentSetupFlow
                    setup={setup()}
                    model={settingsModel()}
                    agentStatus={props.agentStatus}
                    modelOptions={props.modelOptions}
                    bot={props.bot}
                    avatarShape={avatarShape()}
                    onSelectModel={(model) => void selectModel(model, true, true)}
                    onSelectAvatarShape={(shape) => void selectSetupAvatarShape(shape)}
                    onSaveIdentity={(name, purpose) =>
                      props.onSaveSetupIdentity(botId, name, purpose)
                    }
                    onChooseWritingMode={(mode) => props.onChooseSetupWritingMode(botId, mode)}
                    onDraft={(phase) => props.onDraftSetup(botId, phase)}
                    onAnswerQuestions={(answers) => props.onAnswerSetupQuestions(botId, answers)}
                    onWriteMyself={() => props.onWriteSetupPromptMyself(botId)}
                    onSavePrompt={(prompt) => props.onConfirmSetup(botId, prompt)}
                  />
                )}
              </Show>
            )}
          </Show>
          <Show
            when={
              agentReady() &&
              props.loaded &&
              !setupInProgress() &&
              props.messages.length === 0 &&
              !props.activeTurnId
            }
          >
            <article class="message-entry message-entry-bot agent-ready-message">
              <div class="bot-bubble">
                <p class="message-copy">
                  {isThreadBot()
                    ? "Ask anything to start this thread. Its first message names it."
                    : `${props.bot?.name ?? "Your agent"} is ready. Send a message to get started.`}
                </p>
              </div>
            </article>
          </Show>
          <MessageList
            messages={props.messages}
            bots={props.bots}
            researchBoard={props.researchBoard}
            onOpenResearch={openResearchRun}
            onSelectAgent={props.onSelectAgent}
            onOpenLink={(url) => void openMessageLink(url)}
            onPreview={(attachment) => void previewAttachment(attachment)}
            onAttachmentAction={attachmentAction}
            markSeen={markMessageSeen}
            onReact={(message, emoji) => void reactToMessage(message, emoji)}
            onReply={replyToMessage}
            onError={setComposerError}
            emailSends={props.emailSends}
            onSendByEmail={props.onSendByEmail}
          />
          <AgentActivityIndicator
            bot={props.bot}
            threadAgent={workingAgent()}
            state={agentActivity()}
          />
          <Show when={props.prompt}>
            {(prompt) => (
              <PromptCard questions={prompt().questions} onSubmit={props.onAnswerPrompt} />
            )}
          </Show>
          <ContextSuggestions board={agentContext.board()} />
        </Show>
      </div>

      <div class="composer-wrap">
        <Show when={showAttachments()}>
          <div class="attachment-menu">
            <button
              type="button"
              disabled={attachmentBusy()}
              onClick={() => void chooseAttachments()}
            >
              <FileIcon />
              {attachmentBusy() ? "Importing…" : "Attach files"}
            </button>
            <span class="attachment-menu-hint">You can also drop files or paste an image</span>
          </div>
        </Show>
        <For each={currentDraft().attachments}>
          {(attachment) => (
            <div class="composer-attachment">
              <span class={attachment.kind === "file" ? "file-type-badge" : "attachment-thumb"}>
                <Show when={attachment.kind === "image"} fallback={fileBadge(attachment)}>
                  <img src={attachment.previewUrl ?? ""} alt="" />
                </Show>
              </span>
              <span>
                <strong>{attachment.name}</strong>
                <small>{formatFileSize(attachment.size)}</small>
              </span>
              <button
                type="button"
                aria-label={`Remove ${attachment.name}`}
                onClick={() => removeAttachment(attachment.id)}
              >
                <CloseIcon />
              </button>
            </div>
          )}
        </For>
        <Show when={replyTarget()}>
          {(message) => (
            <div class="composer-reply-preview">
              <div>
                <span>Replying to {message().author === "you" ? "your message" : "Agent"}</span>
                <p>{message().body || "Attachment"}</p>
              </div>
              <button
                type="button"
                aria-label="Cancel reply"
                onClick={() => updateCurrentDraft({ replyToMessageId: null })}
              >
                <CloseIcon />
              </button>
            </div>
          )}
        </Show>
        <Show when={props.queue?.fallbackOffer}>
          {(offer) => (
            <FallbackOfferNotice
              offer={offer()}
              modelOptions={props.modelOptions}
              onSwitch={async () => {
                setComposerError(null);
                try {
                  await props.onSwitchToFallback?.();
                } catch (error) {
                  setComposerError(error instanceof Error ? error.message : String(error));
                }
              }}
              onResend={async (deliveryId) => {
                setComposerError(null);
                try {
                  await props.onResendAfterFallback?.(deliveryId);
                } catch (error) {
                  setComposerError(error instanceof Error ? error.message : String(error));
                }
              }}
              onDismiss={() => props.onDismissFallbackOffer?.()}
              onRetry={
                props.onRetryProvider && offer().kind === "switch"
                  ? async () => {
                      setComposerError(null);
                      try {
                        await props.onRetryProvider?.(offer().provider);
                      } catch (error) {
                        setComposerError(error instanceof Error ? error.message : String(error));
                      }
                    }
                  : undefined
              }
            />
          )}
        </Show>
        <Show when={composerError()}>
          <div class="composer-error" role="alert">
            {composerError()}
          </div>
        </Show>
        <div
          class="agent-queue-bar"
          classList={{ "agent-queue-bar-visible": queueBarVisible() }}
          aria-hidden={!queueBarVisible()}
        >
          <Show when={props.queue?.paused}>
            <button type="button" onClick={props.onResumeQueue}>
              Resume queue
            </button>
          </Show>
          <For each={props.queue?.deliveries.filter((item) => item.status === "queued") ?? []}>
            {(delivery) => (
              <span>
                Queued #{delivery.position}
                <button
                  type="button"
                  aria-label={`Cancel queued message ${delivery.position}`}
                  onClick={() => props.onCancelQueuedMessage(delivery.id)}
                >
                  <CloseIcon />
                </button>
              </span>
            )}
          </For>
        </div>
        <div class="composer">
          <button
            type="button"
            class="composer-button"
            aria-label="Attach a file"
            disabled={
              props.agentPickerOpen || attachmentBusy() || !agentReady() || setupInProgress()
            }
            onClick={() => setShowAttachments((value) => !value)}
          >
            <PlusIcon />
          </button>
          <div class="composer-input-label">
            <ComposerEditor
              botId={props.bot?.id}
              bots={props.bots}
              value={currentDraft().text}
              disabled={props.agentPickerOpen || submitting() || !agentReady() || setupInProgress()}
              placeholder={
                !agentReady()
                  ? "Complete agent CLI setup to start"
                  : setupInProgress()
                    ? "Finish creating the agent to start"
                    : replyTarget()
                      ? "Reply…"
                      : !props.agentPickerOpen && isThreadBot()
                        ? "Ask anything"
                        : `Message ${props.agentPickerOpen ? "agent" : (props.bot?.name ?? "agent")}`
              }
              ariaLabel={
                !props.agentPickerOpen && isThreadBot()
                  ? "Message this thread"
                  : `Message ${props.agentPickerOpen ? "agent" : (props.bot?.name ?? "agent")}`
              }
              onValueChange={(text) => updateCurrentDraft({ text })}
              onSubmit={() => void submitMessage()}
            />
          </div>
          <Show
            when={props.activeTurnId || awaitingRecovery()}
            fallback={
              <button
                type="button"
                class="voice-button"
                aria-label="Send message"
                disabled={submitting() || !agentReady() || setupInProgress()}
                onClick={() => void submitMessage()}
              >
                {submitting() ? "…" : "↑"}
              </button>
            }
          >
            <button
              type="button"
              class="voice-button voice-button-active"
              aria-label={isThreadBot() ? "Stop thread" : "Stop agent"}
              onClick={props.onStop}
            >
              <StopIcon />
            </button>
          </Show>
        </div>
      </div>

      <Show when={mediaPreview()}>
        {(preview) => (
          <div class="media-backdrop" role="presentation">
            <button
              type="button"
              class="media-dismiss"
              aria-label="Close media preview"
              onClick={() => setMediaPreview(null)}
            />
            <section
              class="media-modal"
              role="dialog"
              aria-modal="true"
              aria-label={preview().attachment.name}
            >
              <button
                type="button"
                class="media-close"
                aria-label="Close media preview"
                onClick={() => setMediaPreview(null)}
              >
                <CloseIcon />
              </button>
              <Show when={preview().attachment.previewKind === "image"}>
                <img
                  class="media-image"
                  src={preview().attachment.previewUrl ?? ""}
                  alt={preview().attachment.name}
                />
              </Show>
              <Show when={preview().attachment.previewKind === "pdf"}>
                <iframe
                  class="media-document"
                  title={preview().attachment.name}
                  src={preview().attachment.previewUrl ?? ""}
                />
              </Show>
              <Show when={preview().attachment.previewKind === "text"}>
                <pre class="media-text">
                  {preview().loading ? "Loading…" : (preview().error ?? preview().text)}
                </pre>
              </Show>
              <div class="media-caption">
                <span>{preview().attachment.name}</span>
                <button
                  type="button"
                  onClick={() => attachmentAction(preview().attachment, "open")}
                >
                  Open
                </button>
                <button
                  type="button"
                  onClick={() => attachmentAction(preview().attachment, "reveal")}
                >
                  Show in Finder
                </button>
              </div>
            </section>
          </div>
        )}
      </Show>

      <Show when={screenOpen()}>
        <aside
          id="browser-side-panel"
          class="browser-panel"
          classList={{ "browser-panel-controlled": Boolean(activeBrowserControl()) }}
          aria-label="Browser"
        >
          <PanelResizer
            class="right-panel-resizer"
            label="Resize right panel"
            controls="browser-side-panel"
            direction="right"
            value={browserPanelWidth()}
            defaultValue={BROWSER_PANEL_DEFAULT}
            min={BROWSER_PANEL_MIN}
            max={() =>
              Math.min(
                BROWSER_PANEL_MAX,
                Math.max(
                  BROWSER_PANEL_MIN,
                  (conversationPanel?.clientWidth || window.innerWidth) - CONVERSATION_PANEL_MIN,
                ),
              )
            }
            onResize={setBrowserPanelWidth}
            onResizeEnd={(value) => savePanelWidth(BROWSER_PANEL_STORAGE_KEY, value)}
          />
          <header class="browser-panel-header">
            <div class="browser-tabs">
              <div class="browser-tab-strip" role="tablist" aria-label="Browser tabs">
                <For each={browserTabs()}>
                  {(tab) => {
                    const control = () => browserControlForTab(tab);
                    const controller = () => browserControllerForTab(tab);
                    const title = () => (tab.loading ? "Loading…" : tab.title || tab.url);
                    return (
                      <div
                        class="browser-tab-wrap"
                        classList={{ "browser-tab-controlled": Boolean(control()) }}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-label={
                            control()
                              ? `${title()}, controlled by ${controller()?.name ?? "agent"}`
                              : title()
                          }
                          aria-selected={props.activeBrowserTabId === tab.id}
                          class="browser-tab"
                          classList={{
                            "browser-tab-active": activeBrowserTab()?.id === tab.id,
                          }}
                          onClick={() => props.onActivateBrowserTab(tab.id)}
                        >
                          <Show when={control()}>
                            {(session) => (
                              <span
                                class="browser-tab-control"
                                classList={{
                                  "browser-tab-control-acting": session().phase === "acting",
                                }}
                                title={`${controller()?.name ?? "Agent"}: ${BROWSER_ACTION_LABELS[session().action]}`}
                              >
                                <BrowserControlIcon />
                              </span>
                            )}
                          </Show>
                          <span class="browser-tab-title">{title()}</span>
                        </button>
                        <button
                          type="button"
                          class="browser-tab-close"
                          aria-label={`Close ${tab.title || "browser tab"}`}
                          onClick={() => props.onCloseBrowserTab(tab.id)}
                        >
                          <CloseIcon />
                        </button>
                      </div>
                    );
                  }}
                </For>
                <button
                  type="button"
                  class="browser-new-tab"
                  aria-label="New browser tab"
                  onClick={() => {
                    setBrowserAddress("https://www.google.com");
                    void openBrowserAddress();
                  }}
                >
                  <PlusIcon />
                </button>
              </div>
            </div>
          </header>
          <div class="browser-toolbar">
            <button type="button" aria-label="Go back" class="browser-toolbar-button" disabled>
              <BrowserBackIcon />
            </button>
            <button type="button" aria-label="Go forward" class="browser-toolbar-button" disabled>
              <BrowserForwardIcon />
            </button>
            <button
              type="button"
              aria-label="Reload page"
              class="browser-toolbar-button"
              onClick={() => void openBrowserAddress()}
            >
              <BrowserReloadIcon />
            </button>
            <form
              class="browser-address-bar"
              onSubmit={(event) => {
                event.preventDefault();
                void openBrowserAddress();
              }}
            >
              <input
                value={browserAddress()}
                aria-label="Browser address"
                onInput={(event) => setBrowserAddress(event.currentTarget.value)}
              />
            </form>
            <button type="button" class="browser-toolbar-button" aria-label="Browser menu">
              <span class="browser-menu-dots">•••</span>
            </button>
          </div>
          <div class="browser-surface" ref={(element) => (browserSurface = element)}>
            <Show when={browserTabs().length === 0}>
              <div class="browser-empty-state">
                <strong>Open a page</strong>
                <span>
                  {isThreadBot()
                    ? "This thread can browse here while it works."
                    : "The agent can browse here while it works."}
                </span>
              </div>
            </Show>
          </div>
        </aside>
      </Show>

      <Show when={subagentsOpen() && props.bot}>
        {(bot) => (
          <AgentPanel
            activeTab={agentPanelTab()}
            onSelectTab={(id) =>
              setAgentPanelTab(AGENT_PANEL_TABS.find((tab) => tab === id) ?? "subagents")
            }
            onClose={() => setActiveRightPanel("none")}
            resizer={
              <PanelResizer
                class="right-panel-resizer"
                label="Resize right panel"
                controls="subagents-side-panel"
                direction="right"
                value={subagentsPanelWidth()}
                defaultValue={SUBAGENTS_PANEL_DEFAULT}
                min={SUBAGENTS_PANEL_MIN}
                max={() =>
                  Math.min(
                    SUBAGENTS_PANEL_MAX,
                    Math.max(
                      SUBAGENTS_PANEL_MIN,
                      (conversationPanel?.clientWidth || window.innerWidth) -
                        CONVERSATION_PANEL_MIN,
                    ),
                  )
                }
                onResize={setSubagentsPanelWidth}
                onResizeEnd={(value) => savePanelWidth(SUBAGENTS_PANEL_STORAGE_KEY, value)}
              />
            }
            tabs={[
              {
                id: "subagents",
                label: "Subagents",
                content: () => (
                  <SubagentsPanel
                    embedded
                    botId={bot().id}
                    bots={props.bots}
                    board={props.researchBoard}
                    conversations={researchConversations}
                    selectedRunId={selectedSubagentRun()}
                    workflowBoard={props.workflowBoard}
                    workflowSessions={props.workflowSessions}
                    selectedSessionId={selectedStepSession()}
                    onSelectSession={selectStepSession}
                    browserTabs={props.browserTabs}
                    onSelectRun={selectSubagentRun}
                    onClose={() => setActiveRightPanel("none")}
                    onShowBrowserTab={showBrowserTab}
                    onSelectAgent={props.onSelectAgent}
                    onOpenLink={(url) => void openMessageLink(url)}
                    onPreview={(attachment) => void previewAttachment(attachment)}
                    onAttachmentAction={attachmentAction}
                    onBoardChange={props.onResearchBoardChange}
                  />
                ),
              },
              {
                id: "context",
                label: "Context",
                content: () => (
                  <ContextDropZone
                    context={agentContext}
                    disabled={!contextOwner()}
                    settingUp={Boolean(bot().setup)}
                    onEnter={() => setDropActive(false)}
                  >
                    <ContextTab
                      botId={(threadAgent() ?? bot()).id}
                      prompt={(threadAgent() ?? bot()).description}
                      updatedAt={(threadAgent() ?? bot()).instructionsUpdatedAt}
                      settingUp={Boolean(bot().setup)}
                      thread={bot().kind === "thread"}
                      followedAgent={followedAgent()}
                      onSave={(botId, description) =>
                        props.onUpdateBot(botId, { description }, bot().id)
                      }
                    >
                      <Show when={contextOwner()?.id} keyed>
                        {(ownerId) => (
                          <ContextItems
                            ownerId={ownerId}
                            context={agentContext}
                            settingUp={Boolean(bot().setup)}
                          />
                        )}
                      </Show>
                    </ContextTab>
                  </ContextDropZone>
                ),
              },
              {
                id: "routines",
                label: "Routines",
                badge: () => agentRoutines().length,
                attention: () => agentMissedRoutines() > 0,
                badgeDetail: () =>
                  agentMissedRoutines() > 0
                    ? `${agentMissedRoutines()} with missed runs`
                    : undefined,
                title: () => routinesTabTitle(agentRoutines().length, agentMissedRoutines()),
                content: () => (
                  <div class="agent-panel-scroll agent-routines">
                    <p class="context-tab-hint agent-routines-intro">
                      Fixed requests this agent receives by hand, on a schedule, or from a signed
                      webhook. Routines run only while Bastion is open.
                    </p>
                    <RoutinesManager
                      botId={bot().id}
                      bots={agentBots().map((agent) => ({
                        id: agent.id,
                        name: agent.name,
                        ...(agent.setup ? { settingUp: true } : {}),
                      }))}
                      board={props.routineBoard ?? null}
                      onBoardChange={(board) => props.onRoutineBoardChange?.(board)}
                      renderEmailStatus={props.renderRoutineEmailStatus}
                    />
                  </div>
                ),
              },
              // A thread has no routines (phase 03 brings them): Subagents and Context only.
            ].filter((tab) => !(bot().kind === "thread" && tab.id === "routines"))}
          />
        )}
      </Show>

      <Show when={settingsOpen() && props.bot && !isThreadBot()}>
        <aside id="settings-side-panel" class="agent-settings-panel" aria-label="Agent settings">
          <PanelResizer
            class="right-panel-resizer"
            label="Resize right panel"
            controls="settings-side-panel"
            direction="right"
            value={settingsPanelWidth()}
            defaultValue={SETTINGS_PANEL_DEFAULT}
            min={SETTINGS_PANEL_MIN}
            max={() =>
              Math.min(
                SETTINGS_PANEL_MAX,
                Math.max(
                  SETTINGS_PANEL_MIN,
                  (conversationPanel?.clientWidth || window.innerWidth) - CONVERSATION_PANEL_MIN,
                ),
              )
            }
            onResize={setSettingsPanelWidth}
            onResizeEnd={(value) => savePanelWidth(SETTINGS_PANEL_STORAGE_KEY, value)}
          />
          <header class="agent-settings-header">
            <button
              type="button"
              class="agent-settings-nav-button"
              aria-label="Back to details"
              onClick={() => setActiveRightPanel("none")}
            >
              <BackIcon />
            </button>
            <h2>Settings</h2>
            <button
              type="button"
              class="agent-settings-nav-button"
              aria-label="Close details"
              onClick={() => setActiveRightPanel("none")}
            >
              <CloseIcon />
            </button>
          </header>
          <div class="agent-settings-content">
            <button
              type="button"
              class="agent-settings-avatar"
              aria-label="Edit agent avatar"
              aria-expanded={avatarPickerOpen()}
              onClick={() => setAvatarPickerOpen((open) => !open)}
            >
              <AgentAvatar shape={avatarShape()} color={avatarColor()} bot={props.bot} />
            </button>
            <Show when={avatarPickerOpen()}>
              <section class="avatar-editor" aria-label="Avatar editor">
                <fieldset class="avatar-shape-grid" aria-label="Character shape">
                  <For each={AVATAR_SHAPES}>
                    {(shape) => (
                      <button
                        type="button"
                        class="avatar-shape-choice"
                        classList={{ "avatar-choice-selected": avatarShape() === shape }}
                        aria-label={`${AVATAR_SHAPE_NAMES[shape]} character shape`}
                        title={AVATAR_SHAPE_NAMES[shape]}
                        aria-pressed={avatarShape() === shape}
                        onClick={() => {
                          setAvatarShape(shape);
                          saveBotPatch({ avatarShape: shape });
                        }}
                      >
                        <AgentAvatar shape={shape} color={avatarColor()} bot={props.bot} />
                      </button>
                    )}
                  </For>
                </fieldset>
                <div class="avatar-editor-divider" />
                <fieldset class="avatar-color-grid" aria-label="Character color">
                  <For each={AVATAR_COLORS}>
                    {(color) => (
                      <button
                        type="button"
                        class="avatar-color-choice"
                        classList={{ "avatar-choice-selected": avatarColor() === color }}
                        aria-label={`${AVATAR_COLOR_LABELS[color]} character color`}
                        aria-pressed={avatarColor() === color}
                        onClick={() => {
                          setAvatarColor(color);
                          saveBotPatch({ avatarColor: color });
                        }}
                      >
                        <span class={`avatar-color-swatch avatar-color-swatch-${color}`} />
                      </button>
                    )}
                  </For>
                </fieldset>
              </section>
            </Show>
            <label class="agent-settings-field">
              <span>Name</span>
              <input
                value={settingsName()}
                aria-label="Agent name"
                onInput={(event) => setSettingsName(event.currentTarget.value)}
                onBlur={() => saveBotPatch({ name: settingsName().trim() || "New agent" })}
              />
            </label>
            <label class="agent-settings-field">
              <span>Title</span>
              <input
                value={settingsTitle()}
                aria-label="Agent title"
                placeholder="Describe what your agent does"
                onInput={(event) => setSettingsTitle(event.currentTarget.value)}
                onBlur={() => saveBotPatch({ role: settingsTitle().trim() })}
              />
            </label>
            <section
              class="agent-settings-instructions"
              aria-labelledby="agent-instructions-heading"
            >
              <div class="agent-settings-section-heading">
                <strong id="agent-instructions-heading">Instructions</strong>
                <span>Sent to the agent with every message</span>
              </div>
              <Show
                when={instructionsPreview()}
                fallback={
                  <p class="agent-settings-instructions-preview agent-settings-instructions-empty">
                    No instructions yet.
                  </p>
                }
              >
                {(preview) => (
                  <p
                    class="agent-settings-instructions-preview"
                    data-testid="settings-instructions-preview"
                  >
                    {preview()}
                  </p>
                )}
              </Show>
              <button
                type="button"
                class="agent-settings-instructions-button"
                onClick={openContextTab}
              >
                Edit in Context
              </button>
            </section>
            <section class="agent-settings-instructions" aria-labelledby="agent-routines-heading">
              <div class="agent-settings-section-heading">
                <strong id="agent-routines-heading">Routines</strong>
                <span>Requests this agent receives on its own</span>
              </div>
              <p
                class="agent-settings-instructions-preview"
                classList={{ "agent-settings-instructions-empty": agentRoutines().length === 0 }}
              >
                {routinesTabTitle(agentRoutines().length, agentMissedRoutines())}
              </p>
              <button
                type="button"
                class="agent-settings-instructions-button"
                onClick={openRoutinesTab}
              >
                Manage routines
              </button>
            </section>
            <section class="agent-settings-model" aria-labelledby="agent-model-heading">
              <div class="agent-settings-section-heading">
                <strong id="agent-model-heading">Runtime</strong>
                <span>Choose how this agent runs</span>
              </div>
              <div class="agent-settings-model-controls">
                <div class="agent-settings-model-option">
                  <ProviderModelPicker
                    variant="field"
                    ariaLabel="Agent model"
                    value={settingsModel()}
                    agentStatus={props.agentStatus}
                    modelOptions={props.modelOptions}
                    disabled={!agentReady() || agentActivity() === "Working"}
                    disabledReason={
                      agentActivity() === "Working"
                        ? "Wait for the current work to finish before changing models."
                        : "Models are available after an agent CLI connects."
                    }
                    onChange={(model) => void selectModel(model, true, true)}
                    fallbackModel={props.bot?.fallbackModel ?? null}
                    onFallbackChange={(model) => void saveBotPatch({ fallbackModel: model })}
                    onRetryProvider={props.onRetryProvider}
                  />
                  <Show when={selectedModel()} keyed>
                    {(model) => <p class="agent-settings-model-description">{model.description}</p>}
                  </Show>
                </div>
                <label class="agent-settings-model-row agent-settings-thinking-row">
                  <span>Reasoning</span>
                  <select
                    value={settingsReasoning()}
                    aria-label="Agent reasoning level"
                    onChange={(event) => {
                      const reasoningEffort = event.currentTarget.value as AgentReasoningEffort;
                      setSettingsReasoning(reasoningEffort);
                      saveBotPatch({ reasoningEffort });
                    }}
                  >
                    <For each={reasoningOptions()}>
                      {(effort) => <option value={effort}>{reasoningLabel(effort)}</option>}
                    </For>
                  </select>
                </label>
              </div>
            </section>
            <Show when={settingsSaveError()}>
              {(message) => (
                <p class="agent-settings-save-error" role="alert">
                  {message()}
                </p>
              )}
            </Show>
            <div class="agent-settings-notifications">
              <div>
                <strong>Notifications</strong>
                <span>Get notified when this agent finishes or needs input</span>
              </div>
              <button
                type="button"
                role="switch"
                class="settings-switch"
                classList={{ "settings-switch-on": settingsNotifications() }}
                aria-label="Notifications"
                aria-checked={settingsNotifications()}
                onClick={() => {
                  const next = !settingsNotifications();
                  setSettingsNotifications(next);
                  saveBotPatch({ notifications: next });
                }}
              >
                <span />
              </button>
            </div>
            <div class="agent-settings-notifications">
              <div>
                <strong>Accepts research from other agents</strong>
                <span>Other agents can ask this agent to run research for them</span>
              </div>
              <button
                type="button"
                role="switch"
                class="settings-switch"
                classList={{ "settings-switch-on": settingsAcceptsResearch() }}
                aria-label="Accepts research from other agents"
                aria-checked={settingsAcceptsResearch()}
                onClick={async () => {
                  const previous = settingsAcceptsResearch();
                  setSettingsAcceptsResearch(!previous);
                  if (!(await saveBotPatch({ acceptsResearch: !previous }))) {
                    setSettingsAcceptsResearch(previous);
                  }
                }}
              >
                <span />
              </button>
            </div>
          </div>
        </aside>
      </Show>
    </main>
  );
}

/** The group mark drawn like its header neighbors: 14px, no circle behind it. */
function AddToGroupIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      class="size-[14px] fill-none stroke-current"
      stroke-width="1.3"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="7" cy="7.5" r="2.6" />
      <circle cx="13.4" cy="7.5" r="2.6" />
      <path d="M2.6 15.6c.5-2.4 2.3-3.9 4.4-3.9s3.9 1.5 4.4 3.9M9.6 12.3c.9-.4 1.8-.6 2.9-.6 2.1 0 3.9 1.5 4.4 3.9" />
    </svg>
  );
}

function SubagentsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="size-[14px] fill-none stroke-current">
      <rect x="3" y="3" width="6" height="5" rx="1.2" stroke-width="1.3" />
      <path d="M6 8v6.5h5M6 11h5" stroke-width="1.3" stroke-linecap="round" />
      <rect x="11" y="9" width="6" height="4" rx="1.2" stroke-width="1.3" />
      <rect x="11" y="13" width="6" height="4" rx="1.2" stroke-width="1.3" />
    </svg>
  );
}

function reasoningLabel(effort: AgentReasoningEffort): string {
  if (effort === "xhigh") return "Extra high";
  return `${effort.slice(0, 1).toUpperCase()}${effort.slice(1)}`;
}

/** "No routines yet", "2 routines", "2 routines · 1 with missed runs". */
function routinesTabTitle(count: number, missed: number): string {
  if (count === 0) return "No routines yet";
  const routines = `${count} routine${count === 1 ? "" : "s"}`;
  return missed > 0 ? `${routines} · ${missed} with missed runs` : routines;
}
