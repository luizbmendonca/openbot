import type { AgentModelId, AgentProviderId, BotAvatarColor, BotAvatarShape } from "./ipc";
import { AGENT_PROVIDER_IDS, AGENT_PROVIDERS } from "./providers";

/**
 * Group chat of agents (Chat em grupo, phases 01 and 02). A group is its own conversation owner, kept in
 * userData/groups.json: it is never a bot, never listed as an agent, and never offered to agent,
 * recipient, mention, research or workflow step pickers.
 */

export const GROUP_STATES = ["idle", "running", "paused", "waiting"] as const;
/** idle: nothing running; running: a round is speaking; paused: stopped by the person or a restart; waiting: a voice waits on the person (a confirmation). */
export type GroupState = (typeof GROUP_STATES)[number];

export const ORIGIN_KINDS = ["agent", "conversation", "research", "step"] as const;
/**
 * What a participant comes from. agent: the agent's identity only (name, avatar, role,
 * instructions, model), never its private conversation. conversation: a continuation of an agent's
 * conversation or of a standalone thread, with an approved excerpt of it. research and step: one
 * delegated research, one attempt of a workflow step.
 */
export type OriginKind = (typeof ORIGIN_KINDS)[number];

/**
 * An origin by its own id: the agent or thread for agent and conversation (a thread turned into an
 * agent keeps its id, so it stays the same origin), the run for research, the session for step.
 */
export interface OriginRef {
  kind: OriginKind;
  id: string;
}

/** How an origin's own work stands; gone: it was deleted. */
export type OriginState =
  | "idle"
  | "working"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "gone";

/**
 * Providers that cannot yet be limited to read-only tools: unavailable as a voice. Every provider
 * reached over the Agent Client Protocol: its runtime decides its own tools.
 */
export const GROUP_VOICE_UNAVAILABLE_PROVIDERS: readonly AgentProviderId[] =
  AGENT_PROVIDER_IDS.filter((provider) => AGENT_PROVIDERS[provider].transport === "acp");
export const GROUP_VOICE_UNAVAILABLE_REASON =
  "This provider can't be limited to read-only tools yet";

/** Shown in the Threads list when groups.json could not be read and was moved aside. */
export const GROUPS_QUARANTINE_NOTICE = "Your groups file couldn't be read and was set aside.";
export const GROUPS_BLOCKED_NOTICE =
  "Your groups couldn't be read, so Bastion isn't changing them. Restart Bastion to try again.";
export const GROUPS_NEWER_NOTICE =
  "Your groups were saved by a newer version of Bastion. Update Bastion to open them.";

/** Shown on a voice that failed: Skip or Retry. */
export const NO_RESPONSE_LABEL = "Didn't respond";

/** How many whole exchanges an excerpt can carry. */
export const EXCERPT_MAX_EXCHANGES = 5;
export const GROUP_TITLE_MAX = 120;
export const DEFAULT_GROUP_TITLE = "New group";
export const PARTICIPANT_LABEL_MAX = 80;
/** How much of an excerpt a voice is given, in characters. */
export const EXCERPT_TEXT_MAX = 8_000;

export const AGENTS_LOADING_NOTICE = "Agents are still loading. Try again in a moment.";

/**
 * Who a participant is. A group is read with how its origins are now (renamed, a thread following
 * another agent, a thread that became an agent); what is stored is the last known, for one that is
 * gone. What was already said keeps the name it was said under.
 */
export interface ParticipantIdentity {
  name: string;
  /** What the group calls it: distinct in the group, one line, no [ ] so mentions parse. */
  label: string;
  /** The label before " (2)", " (3)"… told it apart; absent when it needed none. */
  labelBase?: string;
  /** The agent a thread follows, or who asked for a research and who ran it; null for the others. */
  byline: string | null;
  /** Whether its voice is an agent or a standalone thread. */
  mark: "agent" | "thread";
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
  origin: OriginRef;
  /** The record that provides the voice: the agent, the thread itself, or who ran the work. */
  botId: string;
  /** groupId + origin: a second invite of the same origin opens review, never a duplicate. */
  inviteKey: string;
  identity: ParticipantIdentity;
  /** A model the person chose for this participation only; null keeps the voice's own model. */
  modelOverride: AgentModelId | null;
  /** The current excerpt; null for an agent. */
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
  /** The message it came from, in a conversation. */
  id: string;
  turnId: string | null;
  author: "question" | "reply" | "finding" | "contradiction" | "gap" | "page";
  text: string;
  /** Where a research entry comes from. */
  sourceUrls?: string[];
  createdAt: string;
}

/** A versioned, approved slice of an origin's work, built by the main process. */
export interface Excerpt {
  id: string;
  participationId: string;
  version: number;
  /** The excerpt this version replaced; null for the first. */
  prev: string | null;
  source: {
    origin: OriginRef;
    threadId: string | null;
    /** The newest finished turn it could take from: changing the selection never goes past it. */
    cutoffTurnId: string | null;
    /** Who asked for a research: the pages revoked for it support nothing, whenever it is read. */
    askedBy?: string;
  };
  /** What the origin had finished when this was read: a different one now means something new. */
  fingerprint: string | null;
  /** How the origin stood when this version was built. */
  originState: OriginState;
  selection: ExcerptSelection;
  /** Finished exchanges the conversation had up to the cutoff. */
  availableExchanges: number;
  entries: ExcerptEntry[];
  /** Whole items of a research or step that did not fit; absent when all of them did. */
  leftOut?: number;
  /** The approved text, as the voices will see it. */
  text: string;
  createdAt: string;
}

export type GroupUtteranceAuthor =
  | { kind: "person" }
  | {
      kind: "participant";
      participationId: string;
      /** Its label when it spoke. */
      name: string;
      /** The label with its role, or the agent it followed, when it spoke. */
      shownAs?: string;
    }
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
  /**
   * published: shown. discarded: answered an older question, kept only for the record.
   * no-response: the voice's provider failed; shown as "Didn't respond" with Skip and Retry.
   */
  state: "published" | "discarded" | "no-response";
  /** The voice call that produced it (its id is the call id); null for the person's messages. */
  callId: string | null;
  /** Participations the person mentioned with @ (by participation id, never by name). */
  mentions: string[];
  /** The participant this voice suggested should speak next, when valid. */
  nextParticipationId: string | null;
  /** Why it did not respond (no-response only); never conversation text. */
  error: string | null;
  createdAt: string;
}

export interface RoundUsage {
  /** Every voice call that ran, including passes, failures and discarded replies. */
  utterances: number;
  /** Summed over the calls whose provider reported them; null until one does. */
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  /** Calls whose provider reported no tokens: their share is unknown. */
  unreportedCalls: number;
}

export type RoundStopReason =
  | "budget"
  | "all-passed"
  | "no-candidate"
  | "no-voices"
  /** The tokens its providers reported reached the round's cap (ROUND_TOKEN_LIMIT). */
  | "usage-limit"
  | "stopped";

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
  /** Opened by an @mention: only the mentioned participants get a turn. */
  mentionOnly: boolean;
  /** Bumped when the person corrects the question: the budget counts again from there. */
  questionVersion: number;
  /** N + 2 by default, per open question. */
  maxUtterances: number;
  state: "running" | "paused" | "completed" | "stopped";
  /** The one call allowed to publish now. */
  callId: string | null;
  /** A voice that did not respond: the round waits for the person's Skip or Retry. */
  failedCallId: string | null;
  usage: RoundUsage;
  stopReason: RoundStopReason | null;
  createdAt: string;
  endedAt: string | null;
}

/** One voice turn, recorded before it runs (write-ahead). */
export interface Call {
  id: string;
  roundId: string;
  participationId: string;
  generation: number;
  /** The round's question version it answered. */
  questionVersion: number;
  /**
   * pending: recorded, not started. running: the voice is answering. published: it spoke.
   * passed: it had nothing new. failed: its provider failed. discarded: its reply came for an
   * older question or generation. skipped: the person skipped it.
   */
  state: "pending" | "running" | "published" | "passed" | "failed" | "discarded" | "skipped";
  /** The utterance this call quoted, when it spoke. */
  quoteUtteranceId: string | null;
  /** The participant it suggested next, when valid. */
  nextParticipationId: string | null;
  error: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
  startedAt: string;
  endedAt: string | null;
}

/** The actions with effects a voice can propose with bastion_group.request_action. */
export const GROUP_ACTION_KINDS = [
  "send_email",
  "connection_write",
  "run_workflow",
  "run_routine",
] as const;
export type GroupActionKind = (typeof GROUP_ACTION_KINDS)[number];

/** What exactly will happen if the person confirms; validated in main before it is stored. */
export type GroupActionRequest =
  | { kind: "send_email"; to: string[]; subject: string; body: string }
  | {
      kind: "connection_write";
      connectionId: string;
      tool: string;
      args: Record<string, unknown>;
    }
  | {
      kind: "run_workflow";
      workflowId: string;
      /**
       * The routine the workflow ran from when it was proposed, pinned by Bastion (never by the
       * voice): Confirm refuses if the workflow's active routine changed since. Older cards: none.
       */
      routineId?: string;
    }
  | { kind: "run_routine"; routineId: string };

/**
 * proposed: waiting for the person. running: confirmed, the effect is under way. done, failed:
 * finished. uncertain: it may have happened (an interrupted send); check before trying again.
 * refused: the person said no. expired: nobody answered in time, or the reply that proposed it
 * was discarded. Only "proposed" can be decided, and only by the person.
 */
export const GROUP_ACTION_STATES = [
  "proposed",
  "running",
  "done",
  "failed",
  "uncertain",
  "refused",
  "expired",
] as const;
export type GroupActionState = (typeof GROUP_ACTION_STATES)[number];

/** An unanswered proposal expires after this long; nothing happens. */
export const GROUP_ACTION_TTL_MS = 24 * 60 * 60_000;
/** What request_action answers the voice: it never blocks and never says it happened. */
export const GROUP_ACTION_PROPOSED_RESULT =
  "Proposed; the person decides; do not assume it happened.";

export const GROUP_ACTION_LABELS: Record<GroupActionKind, string> = {
  send_email: "Send email",
  connection_write: "Write to a connection",
  run_workflow: "Run workflow",
  run_routine: "Run routine",
};

/**
 * The signature Bastion adds under a group email's body; the card shows it as it will be sent.
 * `when` is the moment the send is created (after Confirm).
 */
export function groupEmailFooter(groupTitle: string, proposedBy: string, when: string): string {
  return `-- \nSent by Bastion from the group "${groupTitle}": proposed by ${proposedBy}, confirmed by you (${when}).`;
}

/** How an utterance lists a proposal among the tools it used: "Proposed: Send email". */
export function proposedToolLabel(kind: GroupActionKind): string {
  return `Proposed: ${GROUP_ACTION_LABELS[kind]}`;
}

/** What the card says will happen, in one line (lists and the Threads preview). */
export function actionSummary(request: GroupActionRequest, target: string | null): string {
  const label = GROUP_ACTION_LABELS[request.kind];
  switch (request.kind) {
    case "send_email":
      return `${label} to ${request.to.join(", ")}: ${request.subject}`;
    case "connection_write":
      return `${label}: ${request.tool} on ${target ?? request.connectionId}`;
    case "run_workflow":
      return `${label}: ${target ?? request.workflowId}`;
    case "run_routine":
      return `${label}: ${target ?? request.routineId}`;
  }
}

/** An action with effects a voice proposed; it runs only once the person confirms it. */
export interface PendingAction {
  id: string;
  roundId: string | null;
  /** The voice call that proposed it; its utterance has the same id once published. */
  callId: string | null;
  participationId: string;
  /** Who proposed it, as the group showed them then. */
  proposedBy: string;
  request: GroupActionRequest;
  /** The target by name, resolved when proposed (workflow, routine or connection name). */
  target: string | null;
  state: GroupActionState;
  /** What happened, or why not; never a secret. */
  detail: string | null;
  /** The effect's own record: the email send or the routine occurrence. */
  resultRef: string | null;
  createdAt: string;
  expiresAt: string;
  /** When the person confirmed or refused. */
  decidedAt: string | null;
  resolvedAt: string | null;
}

export interface DecideActionInput {
  groupId: string;
  actionId: string;
  decision: "confirm" | "refuse";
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
  /** The preview is the person's own message: shown as typed, not read as Markdown. */
  previewByPerson?: boolean;
  participantCount: number;
  /** Rounds the group has had: an idle group with rounds is "Idle", not "Not started". */
  roundCount: number;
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
  origin: OriginRef;
}

export interface InviteResult {
  group: Group;
  participationId: string;
  /** true: this origin was already invited; open its review instead of adding it again. */
  review: boolean;
}

export interface GroupPreviewParticipant {
  participationId: string;
  origin: OriginRef;
  botId: string;
  /** How the origin stands now; null while the agents are still loading. */
  originState: OriginState | null;
  identity: ParticipantIdentity;
  /** The current excerpt; null for an agent. */
  excerpt: Excerpt | null;
  /**
   * The origin finished something the group has not taken. Compared each time, never stored: the
   * person reviews it and decides.
   */
  hasNews: boolean;
  /** Sources of that excerpt the person revoked, whenever it was: they support nothing now. */
  revokedUrls: string[];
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

/** What an origin has now, before the person takes it. */
export type ReviewedExcerpt = Omit<
  Excerpt,
  "id" | "participationId" | "version" | "prev" | "createdAt"
>;

export type OriginReview =
  /** Accepting sends the digest of this very excerpt back: only what was reviewed can be taken. */
  { status: "ready"; digest: string; excerpt: ReviewedExcerpt } | { status: "nothing-new" };

export type AcceptResult =
  | { status: "accepted"; group: Group }
  /** It would not bring what was reviewed: the origin or the selection changed. Nothing was taken, and this is what it has now. */
  | { status: "changed"; review: OriginReview };

export interface GroupPreview {
  groupId: string;
  revision: number;
  participants: GroupPreviewParticipant[];
}

/** Origins of these groups changed (started, finished, deleted…): read their preview again. */
export interface GroupOriginsChange {
  groupIds: string[];
}

/** What the Threads list says about the groups file. */
export interface GroupsStatus {
  /** A short notice for the person, or null when the groups file is fine. */
  notice: string | null;
}

export interface StartRoundInput {
  groupId: string;
  /** One per press of Start: pressing twice opens one round. */
  startKey: string;
}

export interface SayInput {
  groupId: string;
  /** The person's text; mentions as @[Name](participationId). */
  text: string;
  /** One per send: sending twice records one message. */
  clientId: string;
}

export interface GroupsDesktopApi {
  list(): Promise<GroupSummary[]>;
  status(): Promise<GroupsStatus>;
  get(groupId: string): Promise<Group>;
  create(title?: string): Promise<Group>;
  rename(groupId: string, title: string): Promise<Group>;
  remove(groupId: string): Promise<GroupSummary[]>;
  /** Adds an agent, or a conversation or thread with its excerpt; no model is called. */
  invite(input: InviteInput): Promise<InviteResult>;
  /** Rebuilds an excerpt as a new version, up to what was already shared; no model is called. */
  setExcerpt(groupId: string, participationId: string, selection: ExcerptSelection): Promise<Group>;
  /** Reads what an origin has now, to show beside what the group has; nothing changes. */
  reviewOrigin(groupId: string, participationId: string): Promise<OriginReview>;
  /** Takes the reviewed result as a new version, only if it is still exactly what would come. */
  acceptOrigin(groupId: string, participationId: string, digest: string): Promise<AcceptResult>;
  /** null goes back to the voice's own model. */
  setParticipantModel(
    groupId: string,
    participationId: string,
    model: AgentModelId | null,
  ): Promise<Group>;
  removeParticipant(groupId: string, participationId: string): Promise<Group>;
  preview(groupId: string): Promise<GroupPreview>;
  /** Opens a round on the group's shared material or the person's last question. */
  start(input: StartRoundInput): Promise<Group>;
  /** The person's message: corrects the open question, or opens a round (only the mentioned). */
  say(input: SayInput): Promise<Group>;
  /** Stops the voice speaking now (only the group's call); the round stays paused. */
  pause(groupId: string): Promise<Group>;
  resume(groupId: string): Promise<Group>;
  /** Skips the voice speaking now, or the one that did not respond. */
  skip(groupId: string): Promise<Group>;
  /** Asks a voice that did not respond again. */
  retry(groupId: string, callId: string): Promise<Group>;
  /** The person confirms or refuses a proposed action. Only this runs an action. */
  decideAction(input: DecideActionInput): Promise<Group>;
  /** Why each proposed action can't be confirmed now (Gmail not connected…); null when it can. */
  checkActions(groupId: string): Promise<Record<string, string | null>>;
  onChanged(listener: (change: GroupsChange) => void): () => void;
  onOriginsChanged(listener: (change: GroupOriginsChange) => void): () => void;
}

const CONVERSATION_SUFFIX = " · conversation";

/** A participant's name as the group shows it: one line, no [ ] (mentions are @[label](id)). */
export function participantLabel(text: string): string {
  const line = text.replace(/\[/g, "(").replace(/]/g, ")").replace(/\s+/g, " ").trim();
  return [...line].slice(0, PARTICIPANT_LABEL_MAX).join("").trimEnd();
}

/** The text's first line with something in it, at most `max` characters. */
export function shortLine(text: string, max: number): string {
  const line = text.split(/\r?\n/).find((candidate) => candidate.trim()) ?? "";
  const chars = [...line.replace(/\s+/g, " ").trim()];
  if (chars.length <= max) return chars.join("");
  return `${chars
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`;
}

/** "Bia · Research: support capacity": only the middle is shortened to fit. */
function childLabel(name: string, before: string, middle: string, after: string): string {
  const head = `${shortLine(participantLabel(name), 30)}${before}`;
  const room = PARTICIPANT_LABEL_MAX - [...head].length - [...after].length;
  return `${head}${shortLine(participantLabel(shortLine(middle, 300)), room)}${after}`;
}

export function researchLabel(name: string, question: string): string {
  return childLabel(name, " · Research: ", question, "");
}

/** "Bia · Invites · attempt 2". */
export function stepLabel(name: string, title: string, attempt: number): string {
  return childLabel(name, " · ", title, ` · attempt ${attempt}`);
}

/** "Bia · conversation": an agent's conversation, apart from the agent. */
export function conversationLabel(name: string): string {
  const room = PARTICIPANT_LABEL_MAX - CONVERSATION_SUFFIX.length;
  return `${[...participantLabel(name)].slice(0, room).join("")}${CONVERSATION_SUFFIX}`;
}

/** The label, with " (2)", " (3)"… when another participant of the group already has it. */
export function distinctLabel(label: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((item) => item.toLowerCase()));
  let candidate = label;
  for (let copy = 2; used.has(candidate.toLowerCase()); copy += 1) {
    const suffix = ` (${copy})`;
    candidate = `${[...label].slice(0, PARTICIPANT_LABEL_MAX - suffix.length).join("")}${suffix}`;
  }
  return candidate;
}

/** Gives an identity a label distinct from `taken`, remembering the one it asked for. */
export function withDistinctLabel(
  identity: ParticipantIdentity,
  taken: Iterable<string>,
): ParticipantIdentity {
  return withLabel(identity, distinctLabel(baseLabel(identity), taken));
}

/** The identity called `label`, whose own label it is or was before " (2)" told it apart. */
export function withLabel(identity: ParticipantIdentity, label: string): ParticipantIdentity {
  const { labelBase: _, ...rest } = identity;
  const base = baseLabel(identity);
  return { ...rest, label, ...(base === label ? {} : { labelBase: base }) };
}

export function baseLabel(identity: Pick<ParticipantIdentity, "label" | "labelBase">): string {
  return identity.labelBase ?? identity.label;
}

/**
 * "Bia · Planning, conversation": the label with the agent's role, or with who a thread follows. A
 * research's or step's label already says what it is.
 */
export function originLabel(participation: Pick<Participation, "origin" | "identity">): string {
  const { label, byline } = participation.identity;
  const { kind } = participation.origin;
  if (kind === "research" || kind === "step") return label;
  if (byline) return `${label} · ${byline}`;
  const role = participation.identity.role.trim();
  if (!role) return label;
  const at = kind === "conversation" ? label.lastIndexOf(CONVERSATION_SUFFIX) : -1;
  if (at < 0) return `${label} · ${role}`;
  return `${label.slice(0, at)} · ${role}, conversation${label.slice(at + CONVERSATION_SUFFIX.length)}`;
}

/** Who said an utterance, as the group showed them then, whatever became of them since. */
export function speakerLabel(
  author: Extract<GroupUtteranceAuthor, { kind: "participant" }>,
  participation: Pick<Participation, "origin" | "identity"> | undefined,
): string {
  if (author.shownAs) return author.shownAs;
  // Said before the group kept it: the same name still tells the rest.
  const { label, name } = participation?.identity ?? {};
  return participation && (author.name === label || author.name === name)
    ? originLabel(participation)
    : author.name;
}

/** Short member label: "Bia", "Bia · conversation", or a thread's title. */
export function memberLabel(participation: Pick<Participation, "identity">): string {
  return participation.identity.label;
}

const RESEARCH_STATUS_LINES: Partial<Record<OriginState, string>> = {
  working: "Unfinished: this research is still running, and this is not its result yet.",
  completed: "Result of the research.",
  partial: "Partial result: the research could not answer everything.",
  cancelled: "The research was cancelled before it finished.",
  interrupted: "The research was interrupted before it finished.",
};
const STEP_STATUS_LINES: Partial<Record<OriginState, string>> = {
  working: "Unfinished: this step is still working.",
  completed: "Result of this attempt.",
  partial: "Partial: part of the research this attempt depends on is still pending.",
  failed: "This attempt failed.",
  interrupted: "This attempt was interrupted.",
};

/** How a research or step stood when its excerpt was built; null for a conversation. */
export function excerptStatusLine(excerpt: Pick<Excerpt, "source" | "originState">): string | null {
  const { kind } = excerpt.source.origin;
  if (kind === "research") return RESEARCH_STATUS_LINES[excerpt.originState] ?? null;
  if (kind === "step") return STEP_STATUS_LINES[excerpt.originState] ?? null;
  return null;
}

export function leftOutLine(count: number): string {
  return `${count} more ${count === 1 ? "item" : "items"} left out.`;
}

export const SOURCE_REVOKED_LABEL = "Source revoked, not supported";

/** What an entry says about its revoked sources, or null: which ones, when it has others too. */
export function revokedLine(
  entry: Pick<ExcerptEntry, "sourceUrls">,
  revoked: readonly string[],
): string | null {
  const sources = entry.sourceUrls ?? [];
  const gone = sources.filter((url) => revoked.includes(url));
  if (gone.length === 0) return null;
  return gone.length === sources.length
    ? SOURCE_REVOKED_LABEL
    : `${SOURCE_REVOKED_LABEL}: ${gone.join(", ")}`;
}

const ENTRY_PREFIX: Partial<Record<ExcerptEntry["author"], string>> = {
  question: "Question: ",
  finding: "Finding: ",
  contradiction: "Contradiction: ",
  page: "Page: ",
};

/**
 * A research's or step's text, from its entries: `revoked` marks what lost its source since it was
 * built. It only takes support away; nothing new comes in. A conversation's text is as approved.
 */
export function excerptText(
  excerpt: Pick<Excerpt, "source" | "originState" | "entries" | "leftOut" | "text">,
  revoked: readonly string[] = [],
): string {
  const { kind } = excerpt.source.origin;
  if (kind !== "research" && kind !== "step") return excerpt.text;
  const status = excerptStatusLine(excerpt);
  const blocks = excerpt.entries.map((entry) => {
    const gap = entry.author !== "gap" ? "" : kind === "step" ? "Reason: " : "Not settled: ";
    const text = `${ENTRY_PREFIX[entry.author] ?? gap}${entry.text}`;
    const mark = revokedLine(entry, revoked);
    return mark ? `[${mark}]\n${text}` : text;
  });
  return [
    ...(status ? [status] : []),
    ...blocks,
    ...(excerpt.leftOut ? [leftOutLine(excerpt.leftOut)] : []),
  ].join("\n\n");
}

/** The last published utterance of a person or voice, which the Threads preview shows. */
function previewUtterance(group: Pick<Group, "utterances">): Utterance | undefined {
  for (let index = group.utterances.length - 1; index >= 0; index -= 1) {
    const utterance = group.utterances[index];
    if (
      utterance?.state === "published" &&
      utterance.author.kind !== "system" &&
      utterance.text.trim()
    ) {
      return utterance;
    }
  }
  return undefined;
}

export function groupPreviewText(group: Pick<Group, "utterances">): string {
  return previewUtterance(group)?.text.trim().slice(0, 180) ?? "No messages yet";
}

export function summarizeGroup(group: Group): GroupSummary {
  return {
    id: group.id,
    title: group.title,
    state: group.state,
    preview: groupPreviewText(group),
    previewByPerson: previewUtterance(group)?.author.kind === "person",
    participantCount: group.participations.filter((item) => item.removedAt === null).length,
    roundCount: group.rounds.length,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  };
}

export function isVoiceProviderAvailable(provider: AgentProviderId): boolean {
  return !GROUP_VOICE_UNAVAILABLE_PROVIDERS.includes(provider);
}
