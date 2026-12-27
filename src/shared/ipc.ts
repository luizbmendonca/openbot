import type { EmailBoard, EmailDesktopApi } from "./email";
import type { GroupsDesktopApi } from "./groups";
import { isCopilotModelId, providerOfModel } from "./providers";
import type { ResearchBoard, ResearchRun } from "./research";
import type { Occurrence, Routine, RoutineBoard, RoutineDraft } from "./routines";
import type { WorkflowBoard, WorkflowDesktopApi } from "./workflows";

export const IPC_CHANNELS = {
  getAppInfo: "app:get-info",
  getSetupState: "app:get-setup-state",
  saveSetup: "app:save-setup",
  getMacPermissions: "app:get-mac-permissions",
  requestMacPermission: "app:request-mac-permission",
  openExternal: "app:open-external",
  openUrl: "app:open-url",
  updateGetStatus: "update:get-status",
  updateCheck: "update:check",
  updateDownload: "update:download",
  updateInstall: "update:install",
  updateOpenDownload: "update:open-download",
  updateEvent: "update:event",
  maintenanceExportData: "maintenance:export-data",
  maintenanceExportDiagnostics: "maintenance:export-diagnostics",
  maintenanceRestoreData: "maintenance:restore-data",
  agentGetStatus: "agent:get-status",
  agentGetUsage: "agent:get-usage",
  agentListModels: "agent:list-models",
  agentListBots: "agent:list-bots",
  agentCreateBot: "agent:create-bot",
  agentUpdateBot: "agent:update-bot",
  agentDeleteBot: "agent:delete-bot",
  agentCreateThread: "agent:create-thread",
  agentDeleteThread: "agent:delete-thread",
  agentSetThreadAgent: "agent:set-thread-agent",
  agentConvertThread: "agent:convert-thread",
  agentSaveSetupStep: "agent:save-setup-step",
  agentConfirmSetup: "agent:confirm-setup",
  agentDraftSetup: "agent:draft-setup",
  agentReadConversation: "agent:read-conversation",
  agentSendMessage: "agent:send-message",
  agentSetMessageReaction: "agent:set-message-reaction",
  agentChooseAttachments: "agent:choose-attachments",
  agentImportAttachments: "agent:import-attachments",
  agentDiscardDraftAttachment: "agent:discard-draft-attachment",
  agentOpenAttachment: "agent:open-attachment",
  agentListQueue: "agent:list-queue",
  agentCancelQueuedMessage: "agent:cancel-queued-message",
  agentSetQueuePaused: "agent:set-queue-paused",
  agentInterrupt: "agent:interrupt",
  agentRespondToPrompt: "agent:respond-to-prompt",
  agentSwitchToFallback: "agent:switch-to-fallback",
  agentResendAfterFallback: "agent:resend-after-fallback",
  agentDismissFallbackOffer: "agent:dismiss-fallback-offer",
  agentRetryProvider: "agent:retry-provider",
  agentGetMemoryUpkeep: "agent:get-memory-upkeep",
  agentUpdateMemoryUpkeep: "agent:update-memory-upkeep",
  agentEvent: "agent:event",
  connectionsList: "connections:list",
  connectionsTest: "connections:test",
  connectionsStartSetup: "connections:start-setup",
  connectionsSendSetupMessage: "connections:send-setup-message",
  connectionsConfirmProposal: "connections:confirm-proposal",
  connectionsCloseSetup: "connections:close-setup",
  connectionsListOrigins: "connections:list-origins",
  connectionsPreviewOrigin: "connections:preview-origin",
  connectionsCancelProposal: "connections:cancel-proposal",
  connectionsDirectFromOrigin: "connections:direct-from-origin",
  connectionsCurrentProposal: "connections:current-proposal",
  connectionsConfirmCommands: "connections:confirm-commands",
  connectionsReviewOrigin: "connections:review-origin",
  connectionsDiscoverOrigins: "connections:discover-origins",
  connectionsDirectStart: "connections:direct-start",
  connectionsDirectStartCatalog: "connections:direct-start-catalog",
  connectionsDirectSubmitSecret: "connections:direct-submit-secret",
  connectionsDirectLogin: "connections:direct-login",
  connectionsDirectConfigure: "connections:direct-configure",
  connectionsDirectConfirm: "connections:direct-confirm",
  connectionsDirectCancel: "connections:direct-cancel",
  connectionsReconnect: "connections:reconnect",
  connectionsDirectEdit: "connections:direct-edit",
  connectionsRemove: "connections:remove",
  browserOpen: "browser:open",
  browserActivate: "browser:activate",
  browserClose: "browser:close",
  browserListTabs: "browser:list-tabs",
  browserGetControlState: "browser:get-control-state",
  browserSetVisible: "browser:set-visible",
  routinesBoard: "routines:board",
  routinesSave: "routines:save",
  routinesDelete: "routines:delete",
  routinesFire: "routines:fire",
  routinesApprove: "routines:approve",
  routinesReject: "routines:reject",
  routinesReconcile: "routines:reconcile",
  routinesConfigureWebhook: "routines:configure-webhook",
  routinesRunMissed: "routines:run-missed",
  routinesDismissMissed: "routines:dismiss-missed",
  researchBoard: "research:board",
  researchConversation: "research:conversation",
  researchRevoke: "research:revoke",
  researchCancel: "research:cancel",
  researchOpenCapture: "research:open-capture",
  researchOpenPage: "research:open-page",
  workflowsBoard: "workflows:board",
  workflowsSave: "workflows:save",
  workflowsActivate: "workflows:activate",
  workflowsDiscardDraft: "workflows:discard-draft",
  workflowsSetPaused: "workflows:set-paused",
  workflowsRemove: "workflows:remove",
  workflowsRetryStep: "workflows:retry-step",
  workflowsStopStep: "workflows:stop-step",
  workflowsCloseRound: "workflows:close-round",
  workflowsRerunSource: "workflows:rerun-source",
  workflowsContinuePartial: "workflows:continue-partial",
  workflowsSession: "workflows:session",
  groupsList: "groups:list",
  groupsGet: "groups:get",
  groupsCreate: "groups:create",
  groupsRename: "groups:rename",
  groupsRemove: "groups:remove",
  groupsInvite: "groups:invite",
  groupsSetExcerpt: "groups:set-excerpt",
  groupsSetParticipantModel: "groups:set-participant-model",
  groupsRemoveParticipant: "groups:remove-participant",
  groupsPreview: "groups:preview",
  groupsStatus: "groups:status",
  groupsStart: "groups:start",
  groupsSay: "groups:say",
  groupsPause: "groups:pause",
  groupsResume: "groups:resume",
  groupsSkip: "groups:skip",
  groupsRetry: "groups:retry",
  groupsDecideAction: "groups:decide-action",
  groupsCheckActions: "groups:check-actions",
  /** Main to renderer: a group was created, changed or deleted. */
  groupsChanged: "groups:changed",
  emailBoard: "email:board",
  emailConnect: "email:connect",
  emailDisconnect: "email:disconnect",
  emailPreviewConversationSend: "email:preview-conversation-send",
  emailSendConversation: "email:send-conversation",
  emailConfirm: "email:confirm",
  emailRetry: "email:retry",
  emailReconcile: "email:reconcile",
  emailDeclareNotSent: "email:declare-not-sent",
} as const;

export type DesktopPlatform = "darwin" | "win32" | "linux";

/** Where an installed build came from and updates from; null for a development build. */
export interface AppOrigin {
  owner: string;
  repo: string;
  channel: "stable";
}

export interface AppInfo {
  name: string;
  version: string;
  platform: DesktopPlatform;
  origin: AppOrigin | null;
}

/**
 * "install": the app downloads and installs updates itself (Windows).
 * "notify": the app only says a version is available and links to its download (macOS, ad-hoc
 * signed, cannot replace itself).
 */
export type UpdateMode = "install" | "notify";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "up-to-date"
  | "error"
  | "unsupported";

export interface UpdateStatus {
  phase: UpdatePhase;
  mode: UpdateMode;
  currentVersion: string;
  availableVersion: string | null;
  progress: number | null;
  checkedAt: string | null;
  message: string | null;
  /** Notify mode: the release page of availableVersion, opened by `openDownload`. */
  downloadUrl: string | null;
}

export interface ExportResult {
  saved: boolean;
}

/** started: the backup was checked and confirmed; the app is restarting to restore it. */
export interface RestoreResult {
  started: boolean;
}

export type AgentPhase = "idle" | "starting" | "ready" | "restarting" | "blocked" | "stopped";

export type CapabilityState = "ready" | "setup-required" | "unavailable";

export type AgentProviderId = "codex" | "claude" | "copilot" | "gemini" | "grok";
export type AgentProviderState =
  | "not-started"
  | "checking"
  | "available"
  | "sign-in-required"
  | "not-installed"
  | "outdated"
  | "error";

export interface AgentProviderStatus {
  id: AgentProviderId;
  state: AgentProviderState;
  version: string | null;
  message: string | null;
  email?: string | null;
  /** Account that authorized the provider, as the provider names it (an email or `@login`). */
  account?: string | null;
  /** What serves the provider when it is not the provider's own CLI, such as Bastion's runtime. */
  runtime?: string | null;
  capabilities?: AgentProviderCapabilities;
}

/** What an agent can do on a provider. Bastion features never assume a provider has them. */
export interface AgentProviderCapabilities {
  workspaceTools: boolean;
  bastionTools: boolean;
  askUser: boolean;
  browser: boolean;
  computerUse: boolean;
  nativeMemory: boolean;
  usage: "reported" | "unavailable";
}

export interface AppSetupState {
  completed: boolean;
  preferredProvider: AgentProviderId | null;
}

export interface SaveSetupInput {
  preferredProvider: AgentProviderId;
}

export type MacPermissionId = "screen-recording" | "accessibility";
export type MacPermissionState = "not-determined" | "granted" | "denied" | "restricted" | "unknown";

export interface MacPermissionsState {
  screenRecording: MacPermissionState;
  accessibility: MacPermissionState;
}

export type AgentAuthState =
  | { kind: "unknown" }
  | { kind: "signed-out" }
  | { kind: "unsupported"; accountType: string }
  | { kind: "chatgpt"; email: string | null }
  | { kind: "claude"; email: string | null }
  | { kind: "copilot"; login: string | null; host: string | null }
  | { kind: "gemini"; email: string | null }
  | { kind: "grok"; email: string | null };

export interface AccountUsageWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

export interface AccountUsageLimit {
  id: string;
  /** Provider that reported this limit; absent on limits saved before multiple providers. */
  provider?: AgentProviderId;
  /** "unavailable" means the provider does not report usage; it never means zero use. */
  state?: "reported" | "unavailable";
  unit?: "percent" | "requests";
  used?: number | null;
  /** Null when the entitlement is unlimited. */
  entitled?: number | null;
  primary: AccountUsageWindow | null;
  secondary: AccountUsageWindow | null;
}

export interface AccountUsage {
  limits: AccountUsageLimit[];
}

export type ExternalDestination = "agent-setup" | "feedback" | "message";

export interface AgentStatus {
  phase: AgentPhase;
  cliVersion: string | null;
  auth: AgentAuthState;
  providers?: AgentProviderStatus[];
  capabilities: {
    chat: CapabilityState;
    browser: CapabilityState;
    computerUse: CapabilityState;
  };
  message: string | null;
  fullAccess: true;
}

export interface BotSummary {
  id: string;
  name: string;
  role: string;
  description: string;
  notifications: boolean;
  model: AgentModelId;
  reasoningEffort: AgentReasoningEffort;
  threadId: string | null;
  workspacePath: string;
  preview: string;
  updatedAt: string | null;
  avatarShape: BotAvatarShape;
  avatarColor: BotAvatarColor;
  /** When the initial prompt (`description`) last changed. Absent for agents never edited. */
  instructionsUpdatedAt?: string | null;
  /** ISO times of prompt edits made after creation; each shows "Instructions updated". */
  instructionUpdates?: string[];
  /** Guided creation still in progress. Absent for agents that finished it, or never had it. */
  setup?: AgentSetupDraft;
  /** The agent opted in to run delegated research for other agents ("Accepts research from other agents"). */
  acceptsResearch: boolean;
  /**
   * Model Bastion offers to switch to when this agent's provider fails. Never used without the
   * person's confirmation. Absent or null: no fallback chosen.
   */
  fallbackModel?: AgentModelId | null;
  /**
   * Each provider change of this agent, oldest first (at most CONVERSATION_BREAKS_MAX). The
   * conversation continues across them; each shows a note at its time.
   */
  conversationBreaks?: ConversationBreak[];
  /**
   * The native session (thread) each provider this agent used keeps. `threadId` is the current
   * provider's; switching back to a provider resumes its own.
   */
  providerThreads?: Partial<Record<AgentProviderId, string>>;
  /**
   * The sessions among `providerThreads` that were started with the memory tools. Codex keeps the
   * tools a session was started with, so one that is not here gets them another way each time it is
   * resumed. Absent: none was, as for every agent saved before those tools existed.
   */
  memoryToolThreads?: string[];
  /** The same for the notebook tools, which came later: a session may have only the memory ones. */
  notebookToolThreads?: string[];
  /**
   * Per provider: until when (ISO) it has seen this agent's conversation. What other providers
   * said after it goes to it as a transcript with its next message.
   */
  providerSeenUntil?: Partial<Record<AgentProviderId, string>>;
  /**
   * Providers whose session was lost and replaced by a new one that has not had a message yet: its
   * first transcript carries the whole conversation, what was said on that provider included.
   */
  providerFreshSessions?: AgentProviderId[];
  /**
   * "thread": a standalone conversation the person opened without an agent (Threads). Absent: an
   * agent. A thread is never offered as an agent: not to list_agents, send_message, research
   * routes, workflow steps or routines.
   */
  kind?: "thread";
  /** A thread still titled "New thread": its first message names it. A manual rename clears it. */
  titlePending?: true;
  /**
   * The agent a thread follows: only its instructions and its name in transcripts. The thread keeps
   * its own session, queue, folder, model and title. Absent: a standalone thread.
   */
  agentId?: string;
  /** Each change of a thread's agent, oldest first (at most AGENT_CHANGES_MAX); each shows a note. */
  agentChanges?: ThreadAgentChange[];
  /**
   * Internal: the digest of the instructions the Codex or Claude session holds. Absent when
   * unknown (a session older than this field, or compacted): they are sent again with the next turn.
   */
  sessionInstructions?: string;
  /**
   * Internal: the Codex session started with openbot.send_message. A session keeps the tools it
   * started with, so an agent made from a thread cannot message others from any other one.
   */
  codexMessagingSession?: string;
}

/** An agent as it was called when a thread started or stopped following it. */
export interface ThreadAgentRef {
  id: string;
  name: string;
}

export interface ThreadAgentChange {
  at: string;
  /** Null: the thread followed no agent. */
  from: ThreadAgentRef | null;
  to: ThreadAgentRef | null;
  /** The thread stopped following the agent because it was deleted. */
  deleted?: true;
  /** The thread became the agent `to`, whose id is its own; always the last change. */
  became?: true;
}

/** How many agent changes a thread keeps notes for. */
export const AGENT_CHANGES_MAX = 50;
/** `itemType` of the conversation line added when a thread's agent changes. */
export const AGENT_CHANGED_ITEM_TYPE = "agentChanged";

export interface CreateThreadInput {
  /** The agent the thread follows from its first message. */
  agentId?: string;
}

/** Chooses the agent a thread follows from its next turn, or none. */
export interface SetThreadAgentInput {
  botId: string;
  agentId: string | null;
}

/** Turns a thread into an agent of its own: same id, conversation, session, folder and queue. */
export interface ConvertThreadInput {
  botId: string;
  name: string;
  role: string;
  /** The agent's initial prompt. */
  description: string;
  avatarShape: BotAvatarShape;
  avatarColor: BotAvatarColor;
}

/** True for a standalone thread (Threads), false for an agent. */
export function isThread(bot: Pick<BotSummary, "kind">): boolean {
  return bot.kind === "thread";
}

/** True for an agent: any record that is not a standalone thread. */
export function isAgent(bot: Pick<BotSummary, "kind">): boolean {
  return bot.kind !== "thread";
}

export interface ConversationBreak {
  at: string;
  fromModel: AgentModelId;
  toModel: AgentModelId;
  /** Deliveries still waiting at the change: the new provider answers them. */
  carriedDeliveryIds: string[];
  /** Messages the transcript for the new provider left out at the change because of its cap. */
  omittedCount?: number;
}

/** How many provider changes an agent keeps notes for. */
export const CONVERSATION_BREAKS_MAX = 100;

/** The initial prompt of an agent is stored in `description` and capped at this length. */
export const AGENT_INSTRUCTIONS_MAX_LENGTH = 8_000;
/** How many prompt edit times an agent keeps for its conversation. */
export const AGENT_INSTRUCTION_UPDATES_MAX = 50;
/** `itemType` of the conversation line added when the person edits the prompt. */
export const INSTRUCTIONS_UPDATED_ITEM_TYPE = "instructionsUpdated";
/** `itemType` of the conversation line that says the agent looked into its memory in a turn. */
export const MEMORY_LOOKUP_ITEM_TYPE = "memoryLookup";

export const AGENT_SETUP_STAGES = ["model", "identity", "questions", "review"] as const;
export type AgentSetupStage = (typeof AGENT_SETUP_STAGES)[number];

/** Progress of the guided creation of an agent, saved so it can be resumed. */
export interface AgentSetupDraft {
  stage: AgentSetupStage;
  name?: string;
  purpose?: string;
  questions?: AgentPromptQuestion[];
  answers?: Record<string, string[]>;
  proposal?: string;
  /** Set when the model could not draft the proposal and the template stands in for it. */
  proposalFallback?: boolean;
  updatedAt: string;
}

/** Saves progress of the guided creation; the name and title are set as soon as they are given. */
export interface SaveAgentSetupStepInput {
  botId: string;
  stage: AgentSetupStage;
  name?: string;
  purpose?: string;
  answers?: Record<string, string[]>;
  /** Drop the questions and any drafted proposal and start the proposal from the template. */
  useTemplate?: boolean;
}

/** What the model is asked to draft while creating an agent. */
export type AgentSetupDraftPhase = "questions" | "prompt";

/** Asks the agent's own provider and model to draft the questions or the initial prompt. */
export interface DraftAgentSetupInput {
  botId: string;
  phase: AgentSetupDraftPhase;
}

/**
 * The drafted step, also stored in the agent's `setup` so closing the app resumes it. Drafting
 * never fails the creation: no questions means going straight to the proposal, and a prompt the
 * model could not write is replaced by the template (`fallback`).
 */
export type DraftAgentSetupResult =
  | { phase: "questions"; bot: BotSummary; questions: AgentPromptQuestion[] }
  | { phase: "prompt"; bot: BotSummary; prompt: string; fallback: boolean };

/** Saves the reviewed prompt as the agent's initial prompt and finishes the guided creation. */
export interface ConfirmAgentSetupInput {
  botId: string;
  prompt: string;
}

/** Claude models Bastion offers. Codex models come from the Codex CLI's own catalog. */
export const AGENT_MODELS = [
  "claude-fable-5",
  "claude-opus-5",
  "claude-sonnet-5",
  "claude-haiku-4-5",
] as const;
export type StaticAgentModelId = (typeof AGENT_MODELS)[number];
/**
 * A Codex model, as the Codex CLI's `model/list` names it (`gpt-6.3-astra`). Bastion offers the
 * models that catalog lists, so a model the provider adds or retires needs no Bastion release.
 */
export type CodexModelId = `gpt-${string}`;
/** A GitHub Copilot model, discovered at runtime: `copilot:<sdk model id>`. */
export type CopilotModelId = `copilot:${string}`;
/**
 * A Gemini model, as Antigravity CLI names it: `gemini:<model id>` (`gemini:auto` is the CLI's
 * default model).
 */
export type GeminiModelId = `gemini:${string}`;
/** A Grok model, as Grok Build names it: `grok:<model id>` (`grok:auto` is the CLI's default). */
export type GrokModelId = `grok:${string}`;
export type AgentModelId =
  | StaticAgentModelId
  | CodexModelId
  | CopilotModelId
  | GeminiModelId
  | GrokModelId;
const CODEX_MODEL_ID_PATTERN = /^gpt-[A-Za-z0-9._-]{1,96}$/;
/** Same shape as providers.ts checks; kept here so this file's imports stay as they are. */
const GEMINI_MODEL_ID_PATTERN = /^gemini:[A-Za-z0-9._-]{1,100}$/;
const GROK_MODEL_ID_PATTERN = /^grok:[A-Za-z0-9._-]{1,100}$/;

export const AGENT_REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AgentReasoningEffort = (typeof AGENT_REASONING_EFFORTS)[number];

export interface AgentModelOption {
  id: AgentModelId;
  name: string;
  description: string;
  defaultReasoningEffort: AgentReasoningEffort;
  supportedReasoningEfforts: AgentReasoningEffort[];
  /** Copilot premium-request multiplier; absent for providers that do not bill per request. */
  billingMultiplier?: number | null;
}

/** The 13 Bastion avatar shapes (docs/brand/bastion/AVATARS.md). */
export const BOT_AVATAR_SHAPES = [
  "cercle",
  "galet",
  "squircle",
  "capsule",
  "triangle",
  "hexagone",
  "nuage",
  "carre",
  "losange",
  "pentagone",
  "fantome",
  "meduse",
  "poulpe",
] as const;
export type BotAvatarShape = (typeof BOT_AVATAR_SHAPES)[number];

/** Shapes saved before the Bastion avatars. They are still accepted and read as Bastion shapes. */
export const LEGACY_BOT_AVATAR_SHAPES = {
  blob: "cercle",
  pebble: "galet",
  squircle: "squircle",
  tablet: "capsule",
  wedge: "triangle",
  hex: "hexagone",
  cloud: "nuage",
  teardrop: "fantome",
} as const satisfies Record<string, BotAvatarShape>;
export type LegacyBotAvatarShape = keyof typeof LEGACY_BOT_AVATAR_SHAPES;

export const DEFAULT_AVATAR_SHAPE: BotAvatarShape = "cercle";

/**
 * `auto` follows the approved Bastion palette of each shape; the named colors are explicit
 * choices.
 */
export const BOT_AVATAR_COLORS = [
  "auto",
  "black",
  "brown",
  "red",
  "orange",
  "yellow",
  "green",
  "cyan",
  "blue",
  "violet",
  "magenta",
  "gray",
] as const;
export type BotAvatarColor = (typeof BOT_AVATAR_COLORS)[number];
export type NamedBotAvatarColor = Exclude<BotAvatarColor, "auto">;

export function isAgentModel(value: unknown): value is AgentModelId {
  return (
    (typeof value === "string" && AGENT_MODELS.includes(value as StaticAgentModelId)) ||
    isCodexModelId(value) ||
    isCopilotModelId(value) ||
    (typeof value === "string" && GEMINI_MODEL_ID_PATTERN.test(value)) ||
    (typeof value === "string" && GROK_MODEL_ID_PATTERN.test(value))
  );
}

export function isCodexModelId(value: unknown): value is CodexModelId {
  return typeof value === "string" && CODEX_MODEL_ID_PATTERN.test(value);
}

export function isClaudeModel(model: AgentModelId): boolean {
  return providerOfModel(model) === "claude";
}

export function isReasoningEffort(value: unknown): value is AgentReasoningEffort {
  return (
    typeof value === "string" && AGENT_REASONING_EFFORTS.includes(value as AgentReasoningEffort)
  );
}

export function isAvatarShape(value: unknown): value is BotAvatarShape {
  return typeof value === "string" && BOT_AVATAR_SHAPES.includes(value as BotAvatarShape);
}

export function isLegacyAvatarShape(value: unknown): value is LegacyBotAvatarShape {
  return typeof value === "string" && Object.hasOwn(LEGACY_BOT_AVATAR_SHAPES, value);
}

/** Returns the Bastion shape for a Bastion or legacy shape id, or null for anything else. */
export function normalizeAvatarShape(value: unknown): BotAvatarShape | null {
  if (isAvatarShape(value)) return value;
  if (isLegacyAvatarShape(value)) return LEGACY_BOT_AVATAR_SHAPES[value];
  return null;
}

export function isAvatarColor(value: unknown): value is BotAvatarColor {
  return typeof value === "string" && BOT_AVATAR_COLORS.includes(value as BotAvatarColor);
}

export interface UpdateBotInput {
  botId: string;
  name?: string;
  role?: string;
  description?: string;
  notifications?: boolean;
  model?: AgentModelId;
  reasoningEffort?: AgentReasoningEffort;
  avatarShape?: BotAvatarShape;
  avatarColor?: BotAvatarColor;
  acceptsResearch?: boolean;
  /** A model other than the agent's own; null clears it. */
  fallbackModel?: AgentModelId | null;
}

export type ConversationMessageAuthor = "user" | "assistant" | "agent" | "system";

export type AttachmentKind = "image" | "file";
export type AttachmentPreviewKind = "image" | "pdf" | "text" | "none";

export interface AttachmentSummary {
  id: string;
  name: string;
  size: number;
  kind: AttachmentKind;
  mimeType: string;
  previewKind: AttachmentPreviewKind;
  previewUrl: string | null;
}

export type DraftAttachment = AttachmentSummary;

export interface AttachmentDataInput {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface ImportAttachmentsInput {
  paths: string[];
  data: AttachmentDataInput[];
}

export type AttachmentImportEvent =
  | { type: "started"; requestId: string }
  | { type: "completed"; requestId: string; attachments: DraftAttachment[] }
  | { type: "error"; requestId: string; message: string };

export interface OpenAttachmentInput {
  attachmentId: string;
  action: "open" | "reveal";
}

export type QueueDeliveryStatus =
  | "queued"
  | "starting"
  | "running"
  | "completed"
  | "failed"
  | "interrupted"
  | "cancelled";

/** Who sent a mailbox message: the person, another agent, or a delegated research run. */
export type MessageSender =
  | { kind: "user" }
  | { kind: "bot"; botId: string }
  | { kind: "research"; runId: string; botId: string };

export interface QueueDelivery {
  id: string;
  messageId: string;
  recipientBotId: string;
  sender: MessageSender;
  text: string;
  attachments: AttachmentSummary[];
  replyToMessageId: string | null;
  status: QueueDeliveryStatus;
  position: number | null;
  turnId: string | null;
  error: string | null;
  createdAt: string;
  /**
   * No connected runtime carries this delivery: its runtime exited, or Bastion restarted and its
   * provider has not connected yet. Its turn has ended in the conversation, and the delivery waits
   * for the provider's next runtime to settle how it ended. Not "working".
   */
  awaitingRecovery?: boolean;
}

export interface QueueSnapshot {
  botId: string;
  paused: boolean;
  deliveries: QueueDelivery[];
  /** Set while the agent's provider failed and the person can switch it to its fallback model. */
  fallbackOffer?: FallbackOffer | null;
}

/** A Bastion tool with external effects that an uncertain delivery called. */
export interface UncertainToolCall {
  namespace: string;
  tool: string;
  /** What it did, without its arguments' contents. */
  label: string;
  /** "sent": the provider asked for it; "confirmed": Bastion ran it and answered. */
  state: "sent" | "confirmed";
}

/**
 * What Bastion offers when an agent's provider fails. "switch": the provider is unusable and the
 * person may confirm a switch to the fallback model; nothing switches on its own. "resend": the
 * agent was switched, and the message the failure cut off can be sent again, only explicitly.
 */
export interface FallbackOffer {
  kind: "switch" | "resend";
  /** The provider that failed. */
  provider: AgentProviderId;
  reason: string;
  /**
   * For "switch", the agent's fallback (null when none is chosen, or when it is on the failed
   * provider); for "resend", its new model.
   */
  fallbackModel: AgentModelId | null;
  /** The chosen fallback is on the failed provider: the person should choose another provider's. */
  fallbackOnFailedProvider?: boolean;
  /** A delivery of this agent still awaits recovery: the switch waits until it is settled. */
  settling: boolean;
  /** The message the failure cut off. It is never re-sent automatically. */
  uncertain: {
    deliveryId: string;
    text: string;
    /** It reached the provider, so it may already have had effects. */
    sent: boolean;
    /** The person sent it, so they can send it again; another agent's or research's cannot. */
    resendable: boolean;
    /** A routine sent it: a resend is the person's message, and the routine gets no result. */
    fromRoutine?: boolean;
    toolCalls: UncertainToolCall[];
  } | null;
}

export interface ResendAfterFallbackInput {
  botId: string;
  deliveryId: string;
}

export interface ConversationMessage {
  id: string;
  turnId?: string;
  author: ConversationMessageAuthor;
  text: string;
  createdAt: string;
  status: "streaming" | "completed" | "failed" | "interrupted";
  itemType?: string;
  source?: "user" | "assistant" | "agent" | "system";
  senderBotId?: string;
  replyToMessageId?: string | null;
  attachments?: AttachmentSummary[];
  /** `error`: why it failed, only on a failed one. */
  delivery?: Pick<QueueDelivery, "id" | "status" | "position"> & { error?: string };
  exchange?: AgentExchangeSummary;
  reaction?: MessageReaction | null;
  /** Set on a delegated research result (itemType "research-result"). */
  researchRunId?: string;
}

export const MESSAGE_REACTIONS = ["👍", "👎", "❤️", "😂", "🎉", "😮"] as const;
export const MORE_MESSAGE_REACTIONS = ["🔥", "👏", "🙏", "🤔", "👀", "✅", "🚀", "💯"] as const;
export const ALL_MESSAGE_REACTIONS = [...MESSAGE_REACTIONS, ...MORE_MESSAGE_REACTIONS] as const;
export type MessageReaction =
  | (typeof MESSAGE_REACTIONS)[number]
  | (typeof MORE_MESSAGE_REACTIONS)[number];

export function isMessageReaction(value: unknown): value is MessageReaction {
  return typeof value === "string" && ALL_MESSAGE_REACTIONS.includes(value as MessageReaction);
}

export interface AgentExchangeSummary {
  direction: "incoming" | "outgoing";
  messageId: string;
  senderBotId: string;
  recipientBotIds: string[];
  replyToMessageId: string | null;
  deliveries: Array<Pick<QueueDelivery, "id" | "recipientBotId" | "status" | "position" | "error">>;
}

export interface ConversationSnapshot {
  botId: string;
  threadId: string | null;
  activeTurnId: string | null;
  revision: number;
  messages: ConversationMessage[];
}

export interface SendMessageInput {
  botId: string;
  text: string;
  attachmentDraftIds?: string[];
  replyToMessageId?: string | null;
}

export interface SetMessageReactionInput {
  botId: string;
  messageId: string;
  emoji: MessageReaction | null;
}

export interface QueuedMessageReceipt {
  messageId: string;
  deliveries: Array<{
    id: string;
    recipientBotId: string;
    status: QueueDeliveryStatus;
    position: number | null;
  }>;
}

export interface CancelQueuedMessageInput {
  botId: string;
  deliveryId: string;
}

export interface SetQueuePausedInput {
  botId: string;
  paused: boolean;
}

export interface InterruptTurnInput {
  botId: string;
  turnId: string;
}

export interface AgentPromptQuestion {
  id: string;
  header: string;
  question: string;
  isSecret: boolean;
  options: Array<{ label: string; description: string }> | null;
  /** True when several options can apply at once; the person may also add their own answer. */
  multiSelect?: boolean;
}

export interface RespondToPromptInput {
  requestId: string | number;
  answers: Record<string, string[]>;
}

/**
 * Why a request of memory upkeep waits: Codex still has a tool server on for it, Codex did not say
 * that they are off, or the empty folder it runs in could not be made.
 */
export type MemoryUpkeepHold = "codex_servers" | "codex_unanswered" | "codex_folder";

/** Memory upkeep: what the person set, and what it used today, in tokens, input plus output. */
export interface MemoryUpkeepView {
  /**
   * False: today's use cannot be read or kept, so nothing runs. The settings are then still what
   * the person set when that could be read; the use says nothing.
   */
  usable: boolean;
  /** Whether jobs are named in the background, for all agents and threads. */
  enabled: boolean;
  /** Whether notes are proposed there too. What was chosen: with `enabled` off none is. */
  notes: boolean;
  dailyLimitTokens: number;
  /** The values `dailyLimitTokens` can take, lowest first. */
  limits: number[];
  /** Of all agents and threads, deleted ones included. */
  usedTokens: number;
  /** Some of `usedTokens` is an estimate: a provider did not tell its use. */
  estimated: boolean;
  /** The part of it of the agent or thread asked about; 0 when none was named. */
  agentTokens: number;
  agentEstimated: boolean;
  /**
   * The last request for notes did not fit in what is left of today: the next one is tomorrow's.
   * Jobs have a share of the limit of their own.
   */
  limitReached: boolean;
  /** Whose jobs or notes are being worked on at this moment. */
  working: { botId: string; name: string } | null;
  /**
   * Why nothing is asked of the provider of the agent or thread asked about; absent when nothing
   * stands in the way. `codex_version`: below `minimum` upkeep never asks Codex, and what is said
   * then is not sent later. With any other reason it tries again, and nothing is lost.
   */
  blocked?:
    | { reason: "codex_version"; version: string | null; minimum: string }
    | { reason: MemoryUpkeepHold };
}

export interface UpdateMemoryUpkeepInput {
  enabled?: boolean;
  notes?: boolean;
  /** One of `MemoryUpkeepView.limits`. */
  dailyLimitTokens?: number;
  /** The agent or thread `agentTokens` of the answer is about. It limits the change to nobody. */
  botId?: string;
}

export type AgentEvent =
  | { type: "status"; status: AgentStatus }
  | { type: "usage-changed"; usage: AccountUsage }
  | { type: "bots-changed"; bots: BotSummary[] }
  /** Something of MemoryUpkeepView changed: whoever shows it reads it again. */
  | { type: "memory-upkeep-changed" }
  | { type: "conversation"; snapshot: ConversationSnapshot }
  | {
      type: "conversation-delta";
      botId: string;
      threadId: string;
      turnId: string;
      messageId: string;
      delta: string;
      createdAt: string;
      revision: number;
    }
  | { type: "queue-changed"; snapshot: QueueSnapshot }
  | { type: "turn-started"; botId: string; threadId: string; turnId: string }
  | {
      type: "turn-completed";
      botId: string;
      threadId: string;
      turnId: string;
      status: string;
    }
  | {
      type: "prompt";
      requestId: string | number;
      botId: string;
      threadId: string;
      turnId: string;
      questions: AgentPromptQuestion[];
    }
  | { type: "browser-changed"; tabs: BrowserTab[]; activeTabId: string | null }
  | { type: "browser-control-changed"; state: BrowserControlState }
  | { type: "connections-changed"; connections: McpConnection[] }
  | { type: "connection-setup"; session: ConnectionSetupSnapshot }
  /** The current connection preview, from the screen or the assistant; null when none is open. */
  | { type: "connection-preview"; preview: ConnectionPreview | null }
  /** The direct add flow changed; null once it closed (saved or cancelled). */
  | { type: "direct-add"; flow: DirectAddSnapshot | null }
  /** The setup assistant asks to open the add dialog on a catalog entry's details. */
  | { type: "catalog-open"; entryId: string }
  | { type: "error"; botId?: string; code: string; message: string }
  | { type: "routines-changed"; board: RoutineBoard }
  | { type: "research-changed"; board: ResearchBoard }
  /** A research child chat changed (throttled); `snapshot` is the whole chat. */
  | { type: "research-conversation-changed"; runId: string; snapshot: ConversationSnapshot }
  /** Streamed text of a research child message, between two snapshots. */
  | {
      type: "research-conversation-delta";
      runId: string;
      messageId: string;
      delta: string;
      createdAt: string;
      revision: number;
    }
  | { type: "workflows-changed"; board: WorkflowBoard }
  /** A workflow step session's chat changed (throttled); `snapshot` is the whole chat. */
  | { type: "workflow-session-changed"; sessionId: string; snapshot: ConversationSnapshot }
  /** Streamed text of a workflow step message, between two snapshots. */
  | {
      type: "workflow-session-delta";
      sessionId: string;
      messageId: string;
      delta: string;
      createdAt: string;
      revision: number;
    }
  | { type: "email-changed"; board: EmailBoard };

/**
 * Where a connection's MCP server is configured and authenticated: Codex keeps it (phase 01), or
 * the person configured it directly in Bastion.
 */
export type ConnectionOrigin = "codex" | "direct" | "program";

export type ConnectionState =
  | "testing"
  | "available"
  | "needs-origin-auth"
  /** A direct connection's saved access no longer works: the person has to connect again. */
  | "needs-connect"
  | "unavailable";

export type ConnectionFailure =
  | "transport"
  | "incompatible"
  | "authorization"
  | "tool-error"
  | "not-found"
  /** The test read's arguments were rejected: Bastion's proposal needs fixing, not the origin. */
  | "invalid-arguments"
  /** The connection was saved without a read-only test read, so it can never become available. */
  | "no-test-read"
  /**
   * The origin program changed the linked entry's command or address: nothing runs until the
   * person reviews it again.
   */
  | "origin-changed";

export interface ConnectionTool {
  name: string;
  description: string;
  /** Set when the server's MCP annotations say the tool writes or deletes data. */
  writes?: boolean;
  /** Set when the server's MCP annotations say the tool only reads (readOnlyHint true). */
  readOnly?: boolean;
  /** The tool's input schema, masked and size-capped. */
  inputSchema?: Record<string, unknown>;
}

/**
 * One app of a server that bundles several (Codex Apps). A connection scoped to it sees and
 * calls only that app's tools.
 */
export interface ConnectionAppScope {
  id: string;
  name: string;
}

export interface ConnectionTestRead {
  tool: string;
  arguments: Record<string, unknown>;
}

/**
 * A link to an MCP server that stays configured and authenticated in its origin app. Bastion
 * stores only this reference: never tokens, headers or environment values.
 */
export interface McpConnection {
  id: string;
  name: string;
  origin: ConnectionOrigin;
  reference: OriginAppServerReference | DirectReference | OriginDefinitionReference;
  tools: ConnectionTool[];
  /** Null when no read-only tool could be chosen: the connection stays unavailable. */
  testRead: ConnectionTestRead | null;
  /**
   * Test reads to try in order (at most 3, the first is testRead); the first that succeeds
   * becomes testRead. Absent in records saved before Bastion picked test reads itself.
   */
  testCandidates?: ConnectionTestRead[];
  state: ConnectionState;
  failure: ConnectionFailure | null;
  reason: string | null;
  createdAt: string;
  testedAt: string | null;
}

/** A server that the origin app (Codex) configures and authenticates. */
export interface OriginAppServerReference {
  kind: "origin-app-server";
  server: string;
  app?: ConnectionAppScope;
}

/**
 * An MCP server another program declares (Claude Desktop, Claude Code, Cursor, VS Code or a file
 * the person named), linked by reference: Bastion re-reads the entry at every test and call and
 * runs it only while it matches the definition the person reviewed. Never holds environment
 * values or headers; the entry it points to holds no secret.
 */
export interface OriginDefinitionReference {
  kind: "origin-definition";
  /** The known origin (connection-origins.json) whose file declares the entry. */
  originId: string;
  program: OriginProgram;
  /** The configuration file Bastion reads. */
  source: string;
  /** Where in the file the entry is declared (a Claude Code project path), when scoped. */
  scope?: string;
  plugin?: OriginPlugin;
  /** The entry's name in the file. */
  server: string;
  transport: "stdio" | "streamable-http" | "sse";
  /** The command or address the person reviewed, secrets masked. */
  display: string;
  /** One-way fingerprint of the reviewed definition (sha256). */
  fingerprint: string;
}

/**
 * How Bastion authenticates to a direct HTTP server. "key" is one header (phase 02A records);
 * "headers" is one or more headers the person entered (their values stay in the vault).
 */
export type DirectAuth = "oauth" | "key" | "open" | "headers";

/**
 * How a browser sign-in was set up by hand: with the person's own OAuth client (an app they
 * created at the service), or a client Bastion registered with a provider or scopes the person
 * gave.
 */
export interface DirectLoginReference {
  client: "own" | "registered";
  clientId: string;
  /** The provider address the person typed (only when they typed one). */
  authorizationServer?: string;
  /** The scopes the person pinned (only when pinned). */
  scopes?: string;
}

export type DirectHttpTransport = "streamable-http" | "sse";

/**
 * An MCP server configured directly in Bastion. Credentials never live here: they stay encrypted
 * in userData/connection-secrets.json, keyed by the connection id.
 */
export type DirectReference =
  | {
      kind: "direct";
      transport: DirectHttpTransport;
      url: string;
      auth: DirectAuth;
      /** The header that carries a key (key auth only); absent means Authorization: Bearer. */
      header?: string;
      /**
       * Names of the headers sent on every request (required with auth "headers"; with "oauth"
       * they gate the server). Their values stay in the vault.
       */
      headers?: string[];
      /** Set when the sign-in uses the person's own OAuth client. */
      login?: DirectLoginReference;
      /**
       * Set when the address carries a credential in its path: `url` is then masked and the full
       * address stays in the vault. The value is a one-way fingerprint, to recognise it again.
       */
      secretAddress?: string;
    }
  | {
      kind: "direct";
      transport: "stdio";
      command: string;
      args: string[];
      package: { name: string; version: string | null } | null;
      /** Names of the environment values the command gets; the values stay in the vault. */
      envNames: string[];
    };

export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  ownerThreadId: string | null;
  ownerBotId: string | null;
}

export type BrowserControlPhase = "acting" | "waiting";

export type BrowserControlAction =
  | "open"
  | "list-tabs"
  | "snapshot"
  | "click"
  | "type"
  | "key"
  | "scroll"
  | "back"
  | "forward"
  | "reload"
  | "screenshot"
  | "close-tab";

export interface BrowserControlSession {
  id: string;
  threadId: string;
  turnId: string;
  callId: string;
  tabId: string | null;
  action: BrowserControlAction;
  phase: BrowserControlPhase;
  startedAt: string;
}

export interface BrowserControlState {
  sessions: BrowserControlSession[];
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserOpenInput {
  url: string;
  ownerThreadId?: string | null;
  ownerBotId?: string | null;
}

export interface BrowserVisibilityInput {
  visible: boolean;
  bounds?: BrowserBounds;
}

export interface AgentDesktopApi {
  getStatus: () => Promise<AgentStatus>;
  getUsage: () => Promise<AccountUsage>;
  listModels: () => Promise<AgentModelOption[]>;
  listBots: () => Promise<BotSummary[]>;
  createBot: () => Promise<BotSummary>;
  updateBot: (input: UpdateBotInput) => Promise<BotSummary>;
  deleteBot: (botId: string) => Promise<void>;
  /** Opens an empty thread with the default model (no guided setup), standalone or with an agent. */
  createThread: (input?: CreateThreadInput) => Promise<BotSummary>;
  /** Changes the agent a thread follows, from its next turn; null leaves it standalone. */
  setThreadAgent: (input: SetThreadAgentInput) => Promise<BotSummary>;
  /** Turns a thread into an agent, in place. Refused while it works. */
  convertThread: (input: ConvertThreadInput) => Promise<BotSummary>;
  /** Deletes a thread: stops its work, removes its conversation, research and workspace folder. */
  deleteThread: (botId: string) => Promise<void>;
  saveSetupStep: (input: SaveAgentSetupStepInput) => Promise<BotSummary>;
  confirmSetup: (input: ConfirmAgentSetupInput) => Promise<BotSummary>;
  draftSetup: (input: DraftAgentSetupInput) => Promise<DraftAgentSetupResult>;
  readConversation: (botId: string) => Promise<ConversationSnapshot>;
  chooseAttachments: () => Promise<DraftAttachment[]>;
  onAttachmentImport: (listener: (event: AttachmentImportEvent) => void) => () => void;
  discardDraftAttachment: (attachmentId: string) => Promise<void>;
  openAttachment: (input: OpenAttachmentInput) => Promise<void>;
  sendMessage: (input: SendMessageInput) => Promise<QueuedMessageReceipt>;
  setMessageReaction: (input: SetMessageReactionInput) => Promise<void>;
  listQueue: (botId: string) => Promise<QueueSnapshot>;
  cancelQueuedMessage: (input: CancelQueuedMessageInput) => Promise<void>;
  setQueuePaused: (input: SetQueuePausedInput) => Promise<void>;
  interrupt: (input: InterruptTurnInput) => Promise<void>;
  respondToPrompt: (input: RespondToPromptInput) => Promise<void>;
  /** Switches the agent to its fallback model, only after the person confirmed the offer. */
  switchToFallback: (botId: string) => Promise<BotSummary>;
  /** Sends the message a provider failure cut off again, on the agent's new model. */
  resendAfterFallback: (input: ResendAfterFallbackInput) => Promise<QueuedMessageReceipt>;
  dismissFallbackOffer: (botId: string) => Promise<void>;
  /** The person asked to retry a failed provider now, even within its retry cooldown. */
  retryProvider: (provider: AgentProviderId) => Promise<AgentProviderStatus>;
  getMemoryUpkeep: (botId: string) => Promise<MemoryUpkeepView>;
  /** Rejects when the change could not be kept; nothing changed then. */
  updateMemoryUpkeep: (input: UpdateMemoryUpkeepInput) => Promise<MemoryUpkeepView>;
  onEvent: (listener: (event: AgentEvent) => void) => () => void;
}

export interface BrowserDesktopApi {
  open: (input: BrowserOpenInput) => Promise<BrowserTab>;
  activate: (tabId: string) => Promise<void>;
  close: (tabId: string) => Promise<void>;
  listTabs: () => Promise<BrowserTab[]>;
  getControlState: () => Promise<BrowserControlState>;
  setVisible: (input: BrowserVisibilityInput) => Promise<void>;
}

export interface UpdateDesktopApi {
  getStatus: () => Promise<UpdateStatus>;
  check: () => Promise<UpdateStatus>;
  download: () => Promise<UpdateStatus>;
  install: () => Promise<void>;
  /** Notify mode: opens the available version's release page in the default browser. */
  openDownload: () => Promise<void>;
  onEvent: (listener: (status: UpdateStatus) => void) => () => void;
}

export interface MaintenanceDesktopApi {
  /** Saves a complete profile backup (ZIP) chosen in a save dialog. */
  exportData: () => Promise<ExportResult>;
  exportDiagnostics: () => Promise<ExportResult>;
  /** Picks a backup, checks it and, once confirmed, restarts the app to restore it. */
  restoreData: () => Promise<RestoreResult>;
}

/** One connection the user can save from a preview. Never contains secret values. */
export interface ConnectionPreviewItem {
  itemId: string;
  name: string;
  server: string;
  /** Set when the connection covers only one app of a server that bundles several. */
  app: ConnectionAppScope | null;
  tools: ConnectionTool[];
  /** Null when no read-only tool with valid arguments was found: it is saved as unavailable. */
  testRead: ConnectionTestRead | null;
  /** Test reads to try in order (at most 3, the first is testRead). */
  testCandidates: ConnectionTestRead[];
  /** Who chose testRead: the assistant (its choice was valid) or Bastion. */
  testReadSource: "assistant" | "bastion" | null;
  /** The origin reports that the server needs sign-in there. */
  needsSignIn: boolean;
  /** The origin's name, for "needs sign-in at <origin>" (for example "Codex"). */
  originLabel?: string;
  /** The plugin of the origin that brings this server, when one does. */
  plugin?: OriginPlugin;
  /** Whether a batch preview starts with this item checked: false for risky items. */
  defaultSelected: boolean;
  /** Why the item is risky (for example "Payments or finance"); absent when it is not. */
  risk?: string;
  /** Set for a server configured directly in Bastion: what the person is about to connect. */
  direct?: {
    auth: DirectAuth | "command";
    transport: DirectReference["transport"];
    /** The address, or the full command line. */
    address: string;
    package?: { name: string; version: string | null } | null;
    pinned?: boolean;
    envNames?: string[];
    /** Names of the headers Bastion sends (never their values). */
    headers?: string[];
    /** A browser sign-in's provider and pinned scopes, when the person gave them. */
    authorizationServer?: string;
    scopes?: string;
  };
  /** Tools that write or delete (annotations or name); a direct server is accepted whole. */
  writeTools?: string[];
}

/**
 * A command or address from another program's configuration that Bastion would run or contact.
 * The person reviews every one before Bastion starts anything.
 */
export interface ConnectionPreviewCommand {
  name: string;
  transport: "stdio" | "streamable-http" | "sse";
  /** The full command line (with its plain environment values) or the address. */
  command: string;
  /** The configuration file that declares it. */
  source: string;
  /** Where in the file it is declared (a project), when scoped. */
  scope: string | null;
  /** The folder the command runs in (a project's or a plugin's), when not the home folder. */
  cwd?: string;
  /** The plugin that brings it, when one does. */
  plugin?: OriginPlugin;
}

/** What the assistant proposed that Bastion refused to put in the preview, and why. */
export interface ConnectionPreviewRejection {
  name: string;
  reason: string;
}

/**
 * What the user confirms before Bastion saves connections: one item for a single proposal, or
 * several when the user asked for every MCP of the origin. Never contains secret values.
 */
export interface ConnectionPreview {
  proposalId: string;
  origin: ConnectionOrigin;
  via: string;
  /**
   * "review-commands": the person first reviews the commands and addresses another program
   * declares (commands, items empty); nothing has run. "ready" (or absent): items to save.
   */
  phase?: "review-commands" | "ready";
  /** Set in the review-commands phase. */
  commands?: ConnectionPreviewCommand[];
  /** Set when the review is for a linked connection whose origin changed (Review). */
  reviewOf?: string;
  items: ConnectionPreviewItem[];
  rejected: ConnectionPreviewRejection[];
}

/** A plugin of an origin app that brings MCP servers (for example a Codex plugin). */
export interface OriginPlugin {
  id: string;
  name: string;
}

/**
 * What an origin entry offers on the Connections screen: link it, sign in at the origin first,
 * or only an explanation of why Bastion cannot link it.
 */
export type OriginEntryAction = "link" | "sign-in" | "direct" | "explain";

/** Another program whose MCP configuration Bastion reads (never writes). */
export type OriginProgram = "claude-desktop" | "claude-code" | "cursor" | "vscode" | "file";

/**
 * One MCP server (or one app of a server that bundles several) an origin offers and Bastion has
 * not linked yet. Never contains secret values, commands' environment or headers.
 */
export interface OriginEntry {
  /** Opaque key, stable while the origin lists the entry; pass it back to preview or link. */
  key: string;
  name: string;
  server: string;
  app: ConnectionAppScope | null;
  plugin: OriginPlugin | null;
  action: OriginEntryAction;
  /** Why the entry cannot be linked now, or what the person has to do first. */
  reason: string | null;
  /** Whether Bastion knows an address to set the server up directly instead. */
  canSetUpDirectly: boolean;
  /** Program origins: how the server runs, its command or address with secrets masked. */
  transport?: "stdio" | "streamable-http" | "sse";
  display?: string;
  /** Program origins: the names (never values) of the secrets asked again in Bastion. */
  secretNames?: string[];
  /** Program origins: where the entry is declared inside the file (a project), when scoped. */
  scope?: string | null;
  /** Why linking it is risky (it starts unchecked in a preview). */
  risk?: string;
  /** Its plugin is turned off at the origin (Claude Code enabledPlugins): left out of Link all. */
  pluginDisabled?: boolean;
  tools: number;
}

export type OriginStatus = "ok" | "unavailable" | "missing" | "unreadable";

/** One origin app (Codex, or later another program) and what it offers. */
export interface OriginSummary {
  originId: string;
  label: string;
  kind: "codex" | "program";
  status: OriginStatus;
  /** Why the origin cannot be read, for the person; null when it is ok. */
  reason: string | null;
  /** Entries still offered (already linked ones are left out). */
  entries: OriginEntry[];
  /** How many entries are already linked to Bastion. */
  linked: number;
  /** Plugins of linked servers, by server name, to label linked connections. */
  plugins: Record<string, OriginPlugin>;
  /** Program origins: which program and the file Bastion reads. */
  program?: OriginProgram;
  source?: string;
}

export interface OriginsSnapshot {
  origins: OriginSummary[];
}

/** One place "Look in other programs" searched, and what it found there. */
export interface OriginSearch {
  label: string;
  path: string;
  /** found: MCP servers there; empty: the file has none; missing; unreadable (not valid JSON…). */
  result: "found" | "empty" | "missing" | "unreadable";
  servers: number;
}

export interface OriginDiscovery {
  snapshot: OriginsSnapshot;
  searched: OriginSearch[];
}

export interface ConnectionSetupMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  status: "streaming" | "completed" | "failed";
}

export interface ConnectionSetupSnapshot {
  open: boolean;
  busy: boolean;
  messages: ConnectionSetupMessage[];
  preview: ConnectionPreview | null;
  error: string | null;
  /** Changes when the assistant saved a new origin: the screen reads the origins again. */
  originsRevision?: number;
}

export interface ConnectionsDesktopApi {
  list: () => Promise<McpConnection[]>;
  test: (connectionId: string) => Promise<McpConnection>;
  startSetup: () => Promise<ConnectionSetupSnapshot>;
  sendSetupMessage: (text: string) => Promise<ConnectionSetupSnapshot>;
  /**
   * Saves the selected items of the current preview (all when itemIds is omitted) and returns them
   * in the "testing" state; each test read then lands through connections-changed.
   */
  confirmProposal: (proposalId: string, itemIds?: string[]) => Promise<McpConnection[]>;
  closeSetup: () => Promise<void>;
  /** Every origin Bastion knows and the MCP servers each offers that are not linked yet. */
  listOrigins: () => Promise<OriginsSnapshot>;
  /**
   * Opens a preview to link origin entries from the screen (every linkable entry when keys is
   * omitted). Nothing is saved until confirmProposal; works with the assistant closed.
   */
  previewOrigin: (originId: string, keys?: string[]) => Promise<ConnectionPreview>;
  /** Drops the current preview; nothing it held is saved, and its temporary processes stop. */
  cancelProposal: (proposalId: string) => Promise<void>;
  /** The current preview (after a reload of the window), or null. */
  currentProposal: () => Promise<ConnectionPreview | null>;
  /**
   * The person reviewed the commands of a review-commands preview: Bastion now starts them to list
   * their tools and returns the preview to save. For a Review of a linked connection it saves the
   * reviewed definition, retests it and returns null.
   */
  confirmCommands: (proposalId: string) => Promise<ConnectionPreview | null>;
  /** Opens command review again for a linked program connection whose origin changed. */
  reviewOrigin: (connectionId: string) => Promise<ConnectionPreview>;
  /** Opens the add dialog, prefilled with the address the origin declares for an entry. */
  directFromOrigin: (originId: string, key: string) => Promise<DirectAddSnapshot>;
  /** Looks for MCP servers in other programs (Claude Desktop, Claude Code, Cursor, VS Code). */
  discoverOrigins: () => Promise<OriginDiscovery>;
  /** Starts adding a server by address (or command); replaces any flow in progress. */
  startDirect: (target: string) => Promise<DirectAddSnapshot>;
  /**
   * Starts the same add flow for a server of the catalog of known services, by ids only. answer is
   * what the server asks of the person (their instance's https address, a folder), never a secret.
   */
  startDirectCatalog: (
    entryId: string,
    serverId: string,
    answer?: string,
  ) => Promise<DirectAddSnapshot>;
  /** Sends a key from the secure field; it goes to the vault on save and never comes back. */
  submitDirectSecret: (flowId: string, input: DirectSecretInput) => Promise<DirectAddSnapshot>;
  /** Signs in through the browser; the tokens go to the vault on save and never come back. */
  loginDirect: (flowId: string) => Promise<DirectAddSnapshot>;
  /**
   * Sets how the server connects (open, headers, or a browser sign-in with the person's own
   * client); header values and the client secret go to the vault on save and never come back.
   */
  configureDirect: (flowId: string, input: DirectConfigureInput) => Promise<DirectAddSnapshot>;
  /**
   * Confirms the current step: an open server, or the preview (which saves and tests it).
   * acceptRisk: the person ticked the risk of a catalog server; its preview is not saved without.
   */
  confirmDirect: (flowId: string, acceptRisk?: boolean) => Promise<DirectConfirmResult>;
  /** Cancels the flow; nothing it gathered is saved. */
  cancelDirect: (flowId: string) => Promise<void>;
  /** Starts the same add flow for an existing direct connection, to replace its access. */
  reconnect: (connectionId: string) => Promise<DirectAddSnapshot>;
  /**
   * Opens a direct HTTP connection's method, prefilled from what is saved (never a secret value),
   * to change it; saving tests it again and keeps the same connection.
   */
  editDirect: (connectionId: string) => Promise<DirectAddSnapshot>;
  /** Removes a connection and, for a direct one, its saved access. */
  remove: (connectionId: string) => Promise<ConnectionRemoveResult>;
}

export type DirectAddStage =
  | "probing"
  /** An assistant proposed a local address: Bastion contacts it only after the person continues. */
  | "confirm-address"
  | "confirm-open"
  /** The person chooses how the server connects: open, headers, or a browser sign-in. */
  | "choose-method"
  | "needs-key"
  | "needs-login"
  | "waiting-browser"
  | "confirm-command"
  | "explained"
  | "listing"
  | "preview"
  | "saving"
  | "failed";

/** The add-a-server flow as the panel shows it. Never contains secret values. */
export interface DirectAddSnapshot {
  flowId: string;
  stage: DirectAddStage;
  /** What the person typed, as Bastion understood it (a normalized address or the command). */
  target: string;
  kind: "http" | "command" | null;
  /** Why the flow stopped or what the server needs, for the person. */
  explanation: string | null;
  /** The last step's error; the flow stays where it was. */
  error: string | null;
  /** Whether the person may answer with an access key ("I have an access key"). */
  canUseKey: boolean;
  /** Whether a key typed now would be refused because the computer offers no secure storage. */
  secretStorageUnavailable: boolean;
  preview: ConnectionPreview | null;
  /** The connection this flow replaces the access of, if any. */
  reconnectOf: string | null;
  /** The local command as Bastion will run it, for the confirm-command step; null for addresses. */
  command: DirectCommandView | null;
  /** Whether the person may set up the connection method by hand ("Set up manually"). */
  canChooseMethod: boolean;
  /** The method chosen or suggested so far (never a secret value); null before any. */
  config: DirectConfigView | null;
  /** The exact redirect URL to register for a sign-in with the person's own client. */
  redirectUrl: string | null;
  /** A warning about the address (for example unencrypted traffic); null when none. */
  warning: string | null;
  /** The connection this flow edits, if any. */
  editOf: string | null;
  /** Which step the error belongs to; null when there is no error or it is general. */
  errorStep: DirectErrorStep | null;
  /** The catalog server this flow connects, when it started from the catalog. */
  catalog?: DirectCatalogRef | null;
}

/** A server of the catalog of known services, by ids (see shared/service-catalog). */
export interface DirectCatalogRef {
  entryId: string;
  serverId: string;
}

/** The step a direct add error belongs to, so the dialog can name it. */
export type DirectErrorStep =
  | "address"
  | "certificate"
  | "headers"
  | "redirect"
  | "client"
  | "scope"
  | "sign-in"
  | "unsupported";

export type DirectConfigForm = "open" | "headers" | "login";

/** The connection method as the dialog shows it. Never holds a header value or client secret. */
export interface DirectConfigView {
  form: DirectConfigForm;
  /** Header names, and whether Bastion holds a value for each. */
  headers: Array<{ name: string; hasValue: boolean }>;
  clientId: string | null;
  hasClientSecret: boolean;
  authorizationServer: string | null;
  scopes: string | null;
}

/** What the person entered in the choose-method step; values only come from secure fields. */
export interface DirectConfigureInput {
  form: DirectConfigForm;
  /** Editing only: the new address; omitted or unchanged keeps the saved one. */
  address?: string;
  /** Headers to send; an omitted value keeps the one Bastion already holds for that name. */
  headers?: Array<{ name: string; value?: string }>;
  clientId?: string;
  /** Omitted keeps the secret already given for the same client. */
  clientSecret?: string;
  authorizationServer?: string;
  scopes?: string;
}

/** A local command as the person confirms it before Bastion runs it. Never holds secret values. */
export interface DirectCommandView {
  /** The canonical full command line shown to the person (no secret values). */
  commandLine: string;
  /** The executable, e.g. "npx". */
  command: string;
  args: string[];
  runner: "npx" | "uvx" | "bunx" | "pipx" | null;
  package: { name: string; version: string | null } | null;
  /** false: the UI warns that the version is not pinned and suggests editing the command. */
  pinned: boolean;
  /** Variables the command needs; their values only go through the secure field. */
  envNames: string[];
}

export interface DirectSecretInput {
  value?: string;
  /** A custom header for the key (for example X-API-Key); default Authorization: Bearer. */
  header?: string;
  /** Environment values for a local command, by name. */
  env?: Record<string, string>;
}

export interface DirectConfirmResult {
  /** The flow after the step; null once the connection was saved. */
  flow: DirectAddSnapshot | null;
  /** The saved connection, in the "testing" state; its test read lands via connections-changed. */
  connection: McpConnection | null;
}

export interface ConnectionRemoveResult {
  /** A reminder to revoke the access at the service too; null when there is nothing to revoke. */
  revokeHint: string | null;
}

export interface RoutineSaveInput {
  /** Null creates a routine. */
  id: string | null;
  /** The version being edited; 0 for a new routine. */
  expectedVersion: number;
  draft: RoutineDraft;
}

export interface RoutinesDesktopApi {
  board: () => Promise<RoutineBoard>;
  save: (input: RoutineSaveInput) => Promise<Routine>;
  delete: (routineId: string) => Promise<void>;
  /** requestId makes a repeated click return the same occurrence. */
  fire: (routineId: string, requestId: string) => Promise<Occurrence>;
  /** sha256 is the digest the user reviewed: the occurrence's version, agent and request. */
  approve: (occurrenceId: string, sha256: string) => Promise<Occurrence>;
  reject: (occurrenceId: string) => Promise<Occurrence>;
  reconcile: (occurrenceId: string) => Promise<Occurrence>;
  /** A null key turns the webhook off for this routine. */
  configureWebhook: (routineId: string, publicKeyPem: string | null) => Promise<Routine>;
  /**
   * Runs the most recent missed slot shown on the routine (its missed.identity) once; the same
   * identity again returns the same occurrence.
   */
  runMissed: (routineId: string, identity: string) => Promise<Occurrence>;
  /** Leaves the missed slots unrun and clears the prompt. */
  dismissMissed: (routineId: string) => Promise<Routine>;
}

export interface ResearchDesktopApi {
  /** Every run (newest first) and revocation; only one agent's when botId is given. */
  board: (botId?: string) => Promise<ResearchBoard>;
  /**
   * The research's child chat (same message shapes as an agent conversation; tool steps have
   * itemType "tool", the final result itemType "research-result").
   */
  conversation: (runId: string) => Promise<ConversationSnapshot>;
  /** Revokes a URL for an agent: running research loses it, past findings become unsupported. */
  revoke: (botId: string, url: string) => Promise<void>;
  cancel: (runId: string) => Promise<ResearchRun>;
  /** Opens the PNG the app captured for that page of the run. */
  openCapture: (runId: string, url: string) => Promise<void>;
  /** Opens an http(s) page in the external browser. */
  openPage: (url: string) => Promise<void>;
}

export interface OpenBotDesktopApi {
  getAppInfo: () => Promise<AppInfo>;
  getSetupState: () => Promise<AppSetupState>;
  saveSetup: (input: SaveSetupInput) => Promise<AppSetupState>;
  getMacPermissions: () => Promise<MacPermissionsState>;
  requestMacPermission: (permission: MacPermissionId) => Promise<MacPermissionsState>;
  openExternal: (destination: ExternalDestination) => Promise<void>;
  openUrl: (url: string) => Promise<void>;
  agent: AgentDesktopApi;
  connections: ConnectionsDesktopApi;
  browser: BrowserDesktopApi;
  update: UpdateDesktopApi;
  maintenance: MaintenanceDesktopApi;
  routines: RoutinesDesktopApi;
  research: ResearchDesktopApi;
  workflows: WorkflowDesktopApi;
  email: EmailDesktopApi;
  groups: GroupsDesktopApi;
}
