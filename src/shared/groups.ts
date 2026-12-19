import type { AgentModelId, AgentProviderId, BotAvatarColor, BotAvatarShape } from "./ipc";

/**
 * Group chat of agents (Chat em grupo, phase 01). A group is its own conversation owner, kept in
 * userData/groups.json: it is never a bot, never listed as an agent, and never offered to agent,
 * recipient, mention, research or workflow step pickers.
 */

export const GROUP_STATES = ["idle", "running", "paused", "waiting"] as const;
/** idle: nothing running; running: a round is speaking; paused: stopped by the person or a restart; waiting: a voice waits on the person (a confirmation). */
export type GroupState = (typeof GROUP_STATES)[number];

export const PARTICIPATION_KINDS = ["agent", "agent-conversation"] as const;
/**
 * agent: the agent's identity only (name, avatar, role, instructions, model), never its private
 * conversation. agent-conversation: a continuation of that agent's conversation, with an approved
 * excerpt of it.
 */
export type ParticipationKind = (typeof PARTICIPATION_KINDS)[number];

/** Providers that cannot yet be limited to read-only tools: unavailable as a voice. */
export const GROUP_VOICE_UNAVAILABLE_PROVIDERS: readonly AgentProviderId[] = ["gemini", "grok"];
export const GROUP_VOICE_UNAVAILABLE_REASON =
  "This provider can't be limited to read-only tools yet";

/** How many whole exchanges an excerpt can carry. */
export const EXCERPT_MAX_EXCHANGES = 5;
export const GROUP_TITLE_MAX = 120;
export const DEFAULT_GROUP_TITLE = "New group";

/** Who a participant is, as the person saw it when inviting. Renaming the agent never changes it. */
export interface ParticipantIdentity {
  name: string;
  role: string;
  /** The agent's instructions (initial prompt). */
  description: string;
  avatarShape: BotAvatarShape;
  avatarColor: BotAvatarColor;
  model: AgentModelId;
  provider: AgentProviderId;
}

export interface Participation {
  /** Own id inside the group: mentions resolve by it, never by name. */
  id: string;
  kind: ParticipationKind;
  /** The agent this participation represents. */
  botId: string;
  /** groupId + kind + botId: a second invite of the same origin opens review, never a duplicate. */
  inviteKey: string;
  identity: ParticipantIdentity;
  /** A model the person chose for this participation only; null keeps the agent's model. */
  modelOverride: AgentModelId | null;
  /** The current excerpt (agent-conversation only). */
  excerptId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Set when removed: no future turns, the history it spoke stays. */
  removedAt: string | null;
}

/** What the person chose to share from a conversation. */
export interface ExcerptSelection {
  /** Whole question-and-reply exchanges, newest last: 1..EXCERPT_MAX_EXCHANGES. */
  exchanges: number;
  /** false: replies only. */
  includeQuestion: boolean;
}

export interface ExcerptEntry {
  messageId: string;
  turnId: string;
  author: "question" | "reply";
  text: string;
  createdAt: string;
}

/** A versioned, approved slice of an origin conversation, built by the main process. */
export interface Excerpt {
  id: string;
  participationId: string;
  version: number;
  /** The excerpt this version replaced; null for the first. */
  prev: string | null;
  source: {
    kind: "agent-conversation";
    botId: string;
    threadId: string | null;
    /** The messages the text came from, in order. */
    messageIds: string[];
  };
  selection: ExcerptSelection;
  /** Finished exchanges the conversation had when this version was built. */
  availableExchanges: number;
  entries: ExcerptEntry[];
  /** The approved text, as the voices will see it. */
  text: string;
  createdAt: string;
}

export type GroupUtteranceAuthor =
  | { kind: "person" }
  | { kind: "participant"; participationId: string; name: string }
  | { kind: "system" };

export interface Utterance {
  id: string;
  /** Order inside the group: the time describes the event, the sequence fixes the order. */
  seq: number;
  author: GroupUtteranceAuthor;
  text: string;
  /** An earlier utterance of this group this one quotes. */
  quoteUtteranceId: string | null;
  roundId: string | null;
  /** The control generation it was published under. */
  generation: number;
  /** Excerpt versions this utterance was produced with. */
  excerptIds: string[];
  toolsUsed: string[];
  state: "published" | "discarded";
  createdAt: string;
}

export interface RoundUsage {
  utterances: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

export interface Round {
  id: string;
  /** The sequence the round started at. */
  seq: number;
  question: string;
  questionUtteranceId: string | null;
  /** Starting twice with the same key opens one round. */
  startKey: string;
  generation: number;
  eligibleParticipationIds: string[];
  /** N + 2 by default. */
  maxUtterances: number;
  state: "running" | "paused" | "completed" | "stopped";
  /** The one call allowed to publish now. */
  callId: string | null;
  usage: RoundUsage;
  createdAt: string;
  endedAt: string | null;
}

/** One voice turn, recorded before it runs (write-ahead). */
export interface Call {
  id: string;
  roundId: string;
  participationId: string;
  generation: number;
  state: "pending" | "running" | "published" | "failed" | "discarded" | "skipped";
  error: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
  startedAt: string;
  endedAt: string | null;
}

/** An action with effects a voice asked for; runs only once the person confirms. */
export interface PendingAction {
  id: string;
  roundId: string | null;
  callId: string | null;
  participationId: string;
  kind: string;
  summary: string;
  payload: Record<string, unknown>;
  state: "pending" | "confirmed" | "declined" | "expired" | "done" | "failed";
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
}

export interface Group {
  id: string;
  title: string;
  state: GroupState;
  /** The next sequence number to hand out. */
  nextSeq: number;
  /** Bumped by every change. */
  revision: number;
  /** Bumped by an intervention, a pause or a membership change: older results are discarded. */
  generation: number;
  createdAt: string;
  updatedAt: string;
  participations: Participation[];
  excerpts: Excerpt[];
  utterances: Utterance[];
  rounds: Round[];
  actions: PendingAction[];
  calls: Call[];
}

/** A row of the Threads list. */
export interface GroupSummary {
  id: string;
  title: string;
  state: GroupState;
  /** The last utterance's text, or "No messages yet". */
  preview: string;
  participantCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface GroupsChange {
  groups: GroupSummary[];
  /** The group that changed; null when it was deleted. */
  group: Group | null;
  groupId: string;
}

export type InviteTarget = { groupId: string } | { newGroupTitle: string };

export interface InviteInput {
  target: InviteTarget;
  kind: ParticipationKind;
  botId: string;
}

export interface InviteResult {
  group: Group;
  participationId: string;
  /** true: this origin was already invited; open its review instead of adding it again. */
  review: boolean;
}

export interface GroupPreviewParticipant {
  participationId: string;
  kind: ParticipationKind;
  botId: string;
  identity: ParticipantIdentity;
  /** The current excerpt, for a conversation; null for an agent. */
  excerpt: Excerpt | null;
  /** What it will see when the group starts. */
  sees: {
    members: string[];
    groupHistory: number;
    sharedExcerpts: Array<{ participationId: string; name: string; version: number }>;
  };
  provider: AgentProviderId;
  model: AgentModelId;
  modelOverridden: boolean;
  available: boolean;
  unavailableReason: string | null;
}

export interface GroupPreview {
  groupId: string;
  revision: number;
  participants: GroupPreviewParticipant[];
}

export interface GroupsDesktopApi {
  list(): Promise<GroupSummary[]>;
  get(groupId: string): Promise<Group>;
  create(title?: string): Promise<Group>;
  rename(groupId: string, title: string): Promise<Group>;
  remove(groupId: string): Promise<GroupSummary[]>;
  /** Adds an agent or its conversation; no model is called. */
  invite(input: InviteInput): Promise<InviteResult>;
  /** Rebuilds a conversation's excerpt as a new version from the selection; no model is called. */
  setExcerpt(groupId: string, participationId: string, selection: ExcerptSelection): Promise<Group>;
  /** null goes back to the agent's model. */
  setParticipantModel(
    groupId: string,
    participationId: string,
    model: AgentModelId | null,
  ): Promise<Group>;
  removeParticipant(groupId: string, participationId: string): Promise<Group>;
  preview(groupId: string): Promise<GroupPreview>;
  onChanged(listener: (change: GroupsChange) => void): () => void;
}

export function groupPreviewText(group: Pick<Group, "utterances">): string {
  for (let index = group.utterances.length - 1; index >= 0; index -= 1) {
    const utterance = group.utterances[index];
    if (utterance?.state === "published" && utterance.text.trim()) {
      return utterance.text.trim().slice(0, 180);
    }
  }
  return "No messages yet";
}

export function summarizeGroup(group: Group): GroupSummary {
  return {
    id: group.id,
    title: group.title,
    state: group.state,
    preview: groupPreviewText(group),
    participantCount: group.participations.filter((item) => item.removedAt === null).length,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  };
}

export function isVoiceProviderAvailable(provider: AgentProviderId): boolean {
  return !GROUP_VOICE_UNAVAILABLE_PROVIDERS.includes(provider);
}
