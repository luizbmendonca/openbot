import { randomUUID } from "node:crypto";
import {
  DEFAULT_GROUP_TITLE,
  type DecideActionInput,
  EXCERPT_MAX_EXCHANGES,
  type Excerpt,
  type ExcerptEntry,
  type ExcerptSelection,
  GROUP_ACTION_PROPOSED_RESULT,
  GROUP_ACTION_TTL_MS,
  GROUP_TITLE_MAX,
  GROUP_VOICE_UNAVAILABLE_REASON,
  GROUPS_BLOCKED_NOTICE,
  GROUPS_NEWER_NOTICE,
  GROUPS_QUARANTINE_NOTICE,
  type Group,
  type GroupPreview,
  type GroupSummary,
  type GroupsChange,
  type GroupsStatus,
  type InviteInput,
  type InviteResult,
  isVoiceProviderAvailable,
  memberLabel,
  type ParticipantIdentity,
  type Participation,
  type ParticipationKind,
  type PendingAction,
  type Round,
  type RoundStopReason,
  type SayInput,
  type StartRoundInput,
  summarizeGroup,
  type Utterance,
} from "../shared/groups";
import type {
  AgentModelId,
  BotSummary,
  ConversationMessage,
  ConversationSnapshot,
} from "../shared/ipc";
import { providerOfModel } from "../shared/providers";
import {
  type GroupActionExecution,
  type GroupActionOutcome,
  type GroupActionPort,
  parseActionRequest,
} from "./group-actions";
import { nextSpeaker, type RoundTurn, roundBudget } from "./group-round";
import type { GroupStore } from "./group-store";
import { takeSeq } from "./group-store";
import type { GroupVoiceOutcome, GroupVoicePort } from "./group-voice-bridge";
import {
  GROUP_ACTION_TOOL,
  GROUP_TOOLS_NAMESPACE,
  groupVoiceRules,
  parseVoiceReply,
  voicePrompt,
} from "./group-voice-prompt";
import type { DynamicToolCallParams, DynamicToolResult } from "./protocol";

/**
 * What the group service reads from the agents. Reading only: nothing here starts a turn or calls
 * a model. Inviting, previewing and changing an excerpt never reach a provider's model.
 */
export interface GroupAgentPorts {
  /** Agents only: never standalone threads. */
  listAgents(): BotSummary[];
  /** The agent's conversation, as its own screen shows it. */
  readConversation(botId: string): Promise<ConversationSnapshot>;
  /**
   * False while the turn's delivery has not completed (the rule AgentService.assistantReply
   * applies before a routine or workflow forwards a reply). Reads local state only.
   */
  isTurnSettled(botId: string, turnId: string): boolean;
}

export interface GroupServiceOptions {
  now?: () => Date;
  id?: () => string;
  /** Runs the voices; without it a round cannot start. */
  voices?: GroupVoicePort | null;
  /** A voice that has not answered by then is stopped and shown as not responding. */
  voiceTimeoutMs?: number;
  /** Resolves, checks and runs proposed actions; without it a voice can't propose any. */
  actions?: GroupActionPort | null;
}

/** A finished question-and-reply pair of a conversation. */
export interface ConversationExchange {
  turnId: string;
  question: ConversationMessage | null;
  reply: ConversationMessage;
}

export const DEFAULT_EXCERPT_SELECTION: ExcerptSelection = { exchanges: 1, includeQuestion: true };
export const VOICE_TIMEOUT_MS = 5 * 60_000;

/**
 * Tokens (input + output, as the providers report them) a round may use. A round that reaches it
 * stops with a notice. Calls of a provider that reports no tokens count nothing here: the
 * attempt budget and the voice timeout bound them.
 */
export const ROUND_TOKEN_LIMIT = 200_000;
export const ROUND_USAGE_LIMIT_NOTICE = "Round stopped: usage limit reached";
/** Shown after "Didn't respond: ". */
export const VOICE_TIMED_OUT = "took too long";
/** A voice proposes at most this many actions per utterance. */
export const MAX_ACTIONS_PER_CALL = 3;
export const ACTION_REFUSED_DETAIL = "Refused: nothing was done.";
export const ACTION_EXPIRED_DETAIL = "Expired: nobody answered in 24 hours; nothing was done.";
export const ACTION_WITHDRAWN_DETAIL =
  "Withdrawn: it answered an earlier question; nothing was done.";
export const ACTION_INTERRUPTED_DETAIL =
  "Bastion closed while this was running. Check whether it happened before trying again.";
const MENTION_PATTERN = /@\[([^\]]+)]\(([^)]+)\)/g;
const SAY_MAX = 20_000;

type Listener = (change: GroupsChange) => void;
type BuiltExcerpt = Omit<Excerpt, "id" | "participationId" | "version" | "prev" | "createdAt">;

/** The call the loop runs next, decided inside one store update. */
interface PlannedCall {
  callId: string;
  roundId: string;
  participationId: string;
}

export class GroupService {
  readonly #store: GroupStore;
  readonly #ports: GroupAgentPorts;
  readonly #now: () => Date;
  readonly #id: () => string;
  readonly #voices: GroupVoicePort | null;
  readonly #voiceTimeoutMs: number;
  readonly #actions: GroupActionPort | null;
  readonly #listeners = new Set<Listener>();
  /** Per group: the round loop, chained so two never run at once. */
  readonly #loops = new Map<string, Promise<void>>();
  /** Per group: a call the person asked to run next (Retry). */
  readonly #forced = new Map<string, string>();
  #stopping = false;

  constructor(store: GroupStore, ports: GroupAgentPorts, options: GroupServiceOptions = {}) {
    this.#store = store;
    this.#ports = ports;
    this.#now = options.now ?? (() => new Date());
    this.#id = options.id ?? (() => randomUUID());
    this.#voices = options.voices ?? null;
    this.#voiceTimeoutMs = options.voiceTimeoutMs ?? VOICE_TIMEOUT_MS;
    this.#actions = options.actions ?? null;
  }

  onChanged(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** What the Threads list tells the person about the groups file. */
  status(): GroupsStatus {
    const blocked = this.#store.blocked;
    if (blocked) {
      return {
        notice: /newer version/i.test(blocked.message)
          ? GROUPS_NEWER_NOTICE
          : GROUPS_BLOCKED_NOTICE,
      };
    }
    return { notice: this.#store.quarantinedPath ? GROUPS_QUARANTINE_NOTICE : null };
  }

  /** Most recent first. */
  list(): GroupSummary[] {
    return this.#store.state.groups
      .map(summarizeGroup)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  get(groupId: string): Group {
    return structuredClone(this.#require(groupId));
  }

  async create(title?: string): Promise<Group> {
    const group = this.#newGroup(title);
    await this.#store.update((state) => {
      state.groups.push(group);
    });
    return this.#changed(group.id);
  }

  async rename(groupId: string, title: string): Promise<Group> {
    const name = normalizeTitle(title);
    if (!name) throw new Error("A group needs a title.");
    await this.#mutate(groupId, (group) => {
      group.title = name;
    });
    return this.#changed(groupId);
  }

  async remove(groupId: string): Promise<GroupSummary[]> {
    const group = this.#require(groupId);
    const speaking = openRound(group)?.callId ?? null;
    await this.#store.update((state) => {
      state.groups = state.groups.filter((candidate) => candidate.id !== groupId);
    });
    // Its voice stops; whatever it answers late finds no group and is dropped.
    if (speaking) this.#voices?.interrupt(speaking);
    const groups = this.list();
    this.#emit({ groups, group: null, groupId });
    return groups;
  }

  /**
   * Adds an agent, or its conversation as a continuation with a suggested excerpt. Inviting the
   * same origin again opens its review: it never adds a second participation. A new group and its
   * first participant are written together: a failure leaves no empty group behind.
   */
  async invite(input: InviteInput): Promise<InviteResult> {
    const agent = this.#requireAgent(input.botId);
    const target = input.target;
    const existingGroupId = "groupId" in target ? this.#require(target.groupId).id : null;
    if (existingGroupId) {
      const key = inviteKeyFor(existingGroupId, input.kind, agent.id);
      const existing = this.#require(existingGroupId).participations.find(
        (item) => item.inviteKey === key && item.removedAt === null,
      );
      if (existing) {
        return { group: this.get(existingGroupId), participationId: existing.id, review: true };
      }
    }
    // Read before the write: the excerpt is built from the conversation as it is now.
    const built =
      input.kind === "agent-conversation"
        ? await this.#buildExcerpt(agent, DEFAULT_EXCERPT_SELECTION)
        : null;
    const identity = identityOf(agent);
    const fresh = existingGroupId
      ? null
      : this.#newGroup("newGroupTitle" in target ? target.newGroupTitle : undefined);
    const groupId = existingGroupId ?? (fresh as Group).id;
    const outcome = await this.#store.update((state) => {
      let group = state.groups.find((candidate) => candidate.id === groupId);
      if (!group) {
        if (!fresh) throw new Error("That group no longer exists.");
        state.groups.push(fresh);
        group = fresh;
      }
      const stamp = this.#stamp();
      const inviteKey = inviteKeyFor(groupId, input.kind, agent.id);
      const current = group.participations.find((item) => item.inviteKey === inviteKey);
      // Another invite of the same origin won the race: this one opens its review.
      if (current && current.removedAt === null)
        return { participationId: current.id, review: true };
      let participation: Participation;
      if (current) {
        // Invited again after a removal: the same participation comes back.
        current.removedAt = null;
        current.identity = identity;
        current.updatedAt = stamp;
        participation = current;
      } else {
        participation = {
          id: this.#id(),
          kind: input.kind,
          botId: agent.id,
          inviteKey,
          identity,
          modelOverride: null,
          excerptId: null,
          createdAt: stamp,
          updatedAt: stamp,
          removedAt: null,
        };
        group.participations.push(participation);
      }
      if (built) this.#addExcerptVersion(group, participation, built, stamp);
      group.generation += 1;
      if (group !== fresh) {
        group.revision += 1;
        group.updatedAt = stamp;
      }
      return { participationId: participation.id, review: false };
    });
    if (outcome.review) {
      return { group: this.get(groupId), participationId: outcome.participationId, review: true };
    }
    return { group: this.#changed(groupId), ...outcome };
  }

  /** Builds a new excerpt version from the selection: smaller, or larger by whole exchanges. */
  async setExcerpt(
    groupId: string,
    participationId: string,
    selection: ExcerptSelection,
  ): Promise<Group> {
    const participation = this.#requireParticipation(groupId, participationId);
    if (participation.kind !== "agent-conversation") {
      throw new Error("Only a conversation shares an excerpt.");
    }
    const agent = this.#requireAgent(participation.botId);
    const built = await this.#buildExcerpt(agent, normalizeSelection(selection));
    await this.#mutate(groupId, (group) => {
      const current = activeParticipation(group, participationId);
      this.#addExcerptVersion(group, current, built, this.#stamp());
      group.generation += 1;
    });
    return this.#changed(groupId);
  }

  async setParticipantModel(
    groupId: string,
    participationId: string,
    model: AgentModelId | null,
  ): Promise<Group> {
    this.#requireParticipation(groupId, participationId);
    if (model !== null && !isVoiceProviderAvailable(providerOfModel(model))) {
      throw new Error(GROUP_VOICE_UNAVAILABLE_REASON);
    }
    await this.#mutate(groupId, (group) => {
      const participation = activeParticipation(group, participationId);
      participation.modelOverride = model;
      participation.updatedAt = this.#stamp();
      group.generation += 1;
    });
    return this.#changed(groupId);
  }

  async removeParticipant(groupId: string, participationId: string): Promise<Group> {
    const existing = this.#require(groupId).participations.find(
      (item) => item.id === participationId,
    );
    if (!existing) throw new Error("That participant is not in this group.");
    let speaking: string | null = null;
    await this.#mutate(groupId, (group) => {
      const participation = group.participations.find((item) => item.id === participationId);
      if (!participation || participation.removedAt !== null) return;
      participation.removedAt = this.#stamp();
      group.generation += 1;
      const round = openRound(group);
      const call = round?.callId ? group.calls.find((item) => item.id === round.callId) : null;
      // The one leaving stops speaking: its late reply is discarded by the new generation.
      if (round && call?.participationId === participationId) {
        speaking = call.id;
        round.callId = null;
      }
    });
    if (speaking) this.#voices?.interrupt(speaking);
    this.#kick(groupId);
    return this.#changed(groupId);
  }

  /**
   * What each participant brings, what it will see and which provider gets it. Built from the
   * stored group and the agents' current settings: no conversation is read and no model is called.
   */
  preview(groupId: string): GroupPreview {
    const group = this.#require(groupId);
    const active = group.participations.filter((item) => item.removedAt === null);
    const agents = new Map(this.#ports.listAgents().map((agent) => [agent.id, agent]));
    const excerpts = new Map(group.excerpts.map((excerpt) => [excerpt.id, excerpt]));
    const members = active.map((item) => memberLabel(item));
    const shared = active.flatMap((item) => {
      const excerpt = item.excerptId ? excerpts.get(item.excerptId) : undefined;
      return excerpt && excerpt.entries.length > 0
        ? [{ participationId: item.id, name: memberLabel(item), version: excerpt.version }]
        : [];
    });
    const groupHistory = group.utterances.filter((item) => item.state === "published").length;
    return {
      groupId: group.id,
      revision: group.revision,
      participants: active.map((item) => {
        const voice = voiceOf(item, agents);
        const excerpt = item.excerptId ? (excerpts.get(item.excerptId) ?? null) : null;
        return {
          participationId: item.id,
          kind: item.kind,
          botId: item.botId,
          identity: structuredClone(item.identity),
          excerpt: excerpt ? structuredClone(excerpt) : null,
          sees: {
            members,
            groupHistory,
            sharedExcerpts: shared.filter((entry) => entry.participationId !== item.id),
          },
          provider: voice.provider,
          model: voice.model,
          modelOverridden: item.modelOverride !== null,
          available: voice.unavailableReason === null,
          unavailableReason: voice.unavailableReason,
        };
      }),
    };
  }

  /**
   * Opens a round. Only the person opens one; pressing Start twice with the same key opens one.
   * The question is the person's last message since the previous round, else the shared material.
   */
  async start(input: StartRoundInput): Promise<Group> {
    this.#requireVoices();
    const group = this.#require(input.groupId);
    if (group.rounds.some((round) => round.startKey === input.startKey)) return this.get(group.id);
    await this.#mutate(input.groupId, (current) => {
      if (current.rounds.some((round) => round.startKey === input.startKey)) return;
      if (openRound(current)) throw new Error("A round is already open: resume it or pause it.");
      const lastRoundSeq = current.rounds.at(-1)?.seq ?? 0;
      const question = [...current.utterances]
        .sort((left, right) => right.seq - left.seq)
        .find((item) => item.author.kind === "person" && item.seq > lastRoundSeq);
      // Mentions of no one who can speak (their message got a notice) leave Start to everyone.
      const mentions = question?.mentions ?? [];
      this.#openRound(current, {
        startKey: input.startKey,
        question: question?.text ?? "",
        questionUtteranceId: question?.id ?? null,
        mentions: mentions.length > 0 && this.#roundBlocker(current, mentions) ? [] : mentions,
      });
    });
    this.#kick(input.groupId);
    return this.#changed(input.groupId);
  }

  /**
   * The person's message. It is written with the next sequence, before any other utterance, and
   * always kept. While a round is open it corrects the question: the generation changes, the voice
   * speaking now is stopped (only its own call) and a reply to the old question is discarded; a
   * paused round stays paused, and Resume goes on with the corrected question. Otherwise it opens
   * a round; with @mentions only the mentioned get a turn. When no round can open (for example
   * only an unavailable participant was mentioned), the message stays and a notice from Bastion
   * says why.
   */
  async say(input: SayInput): Promise<Group> {
    const group = this.#require(input.groupId);
    const raw = input.text.trim().slice(0, SAY_MAX);
    if (!raw) throw new Error("Write a message first.");
    const utteranceId = `person-${input.clientId}`;
    if (group.utterances.some((item) => item.id === utteranceId)) return this.get(group.id);
    const { text, mentions } = resolveMentions(raw, group);
    let interrupt: string | null = null;
    let opened = false;
    await this.#mutate(input.groupId, (current) => {
      if (current.utterances.some((item) => item.id === utteranceId)) return;
      current.generation += 1;
      const round = openRound(current);
      const utterance = this.#personUtterance(current, utteranceId, text, mentions, round);
      current.utterances.push(utterance);
      if (round) {
        interrupt = round.callId;
        round.callId = null;
        round.failedCallId = null;
        round.question = text;
        round.questionUtteranceId = utterance.id;
        round.questionVersion += 1;
        round.generation = current.generation;
        if (mentions.length > 0) {
          round.eligibleParticipationIds = mentions.filter((id) =>
            this.#availableIds(current).includes(id),
          );
          round.mentionOnly = true;
        }
        round.maxUtterances = roundBudget(round.eligibleParticipationIds.length);
        if (round.state === "paused") {
          // Paused stays paused: the correction waits for Resume.
          current.state = "paused";
          return;
        }
        round.state = "running";
        current.state = "running";
        return;
      }
      if (!this.#voices) return;
      const blocked = this.#roundBlocker(current, mentions);
      if (blocked) {
        current.utterances.push(this.#notice(current, `notice-${input.clientId}`, blocked));
        return;
      }
      opened = true;
      this.#openRound(current, {
        startKey: `say-${input.clientId}`,
        question: text,
        questionUtteranceId: utterance.id,
        mentions,
      });
    });
    if (interrupt) this.#voices?.interrupt(interrupt);
    if (interrupt || opened || openRound(this.#require(input.groupId))) this.#kick(input.groupId);
    return this.#changed(input.groupId);
  }

  /** Stops the voice speaking now (only the group's own call); the round waits, paused. */
  async pause(groupId: string): Promise<Group> {
    let interrupt: string | null = null;
    await this.#mutate(groupId, (group) => {
      const round = openRound(group);
      if (!round) throw new Error("No round is running.");
      group.generation += 1;
      round.generation = group.generation;
      interrupt = round.callId;
      round.callId = null;
      round.state = "paused";
      group.state = "paused";
    });
    if (interrupt) this.#voices?.interrupt(interrupt);
    return this.#changed(groupId);
  }

  async resume(groupId: string): Promise<Group> {
    this.#requireVoices();
    await this.#mutate(groupId, (group) => {
      const round = openRound(group);
      if (!round) throw new Error("No round to resume.");
      round.state = "running";
      group.state = round.failedCallId ? "waiting" : "running";
    });
    this.#kick(groupId);
    return this.#changed(groupId);
  }

  /** Skips the voice speaking now, or the one that did not respond; the round goes on. */
  async skip(groupId: string): Promise<Group> {
    let interrupt: string | null = null;
    await this.#mutate(groupId, (group) => {
      const round = openRound(group);
      if (!round) throw new Error("No round is running.");
      const callId = round.callId ?? round.failedCallId;
      if (!callId) throw new Error("No one is speaking.");
      const call = group.calls.find((item) => item.id === callId);
      if (call && (call.state === "running" || call.state === "pending")) {
        call.state = "skipped";
        call.endedAt = this.#stamp();
        interrupt = call.id;
      }
      round.callId = null;
      round.failedCallId = null;
      round.state = "running";
      group.state = "running";
    });
    if (interrupt) this.#voices?.interrupt(interrupt);
    this.#kick(groupId);
    return this.#changed(groupId);
  }

  /**
   * Asks a voice that did not respond again. Retry is the person's override: it adds exactly one
   * attempt to the round's budget (N + 2) for itself, so the retried call never takes the turn of
   * a voice that has not spoken yet, and a retry on the last attempt still runs once.
   */
  async retry(groupId: string, callId: string): Promise<Group> {
    this.#requireVoices();
    await this.#mutate(groupId, (group) => {
      const round = openRound(group);
      if (!round || round.failedCallId !== callId) {
        throw new Error("That voice can't be retried now.");
      }
      const failed = group.calls.find((item) => item.id === callId);
      if (!failed) throw new Error("That voice can't be retried now.");
      activeParticipation(group, failed.participationId);
      round.failedCallId = null;
      round.maxUtterances += 1;
      round.state = "running";
      group.state = "running";
      this.#forced.set(groupId, failed.participationId);
    });
    this.#kick(groupId);
    return this.#changed(groupId);
  }

  // ---- Proposed actions ----

  /**
   * A voice's bastion_group tool call. request_action only proposes: it validates the payload,
   * stores a card linked to the voice's call and answers at once. It never runs anything and
   * cannot confirm or refuse a proposal; only decideAction, from the person, does.
   */
  async handleGroupTool(callId: string, params: DynamicToolCallParams): Promise<DynamicToolResult> {
    if (params.tool !== GROUP_ACTION_TOOL) {
      return toolText(false, `${GROUP_TOOLS_NAMESPACE}.${params.tool} is not a group tool.`);
    }
    const actions = this.#actions;
    if (!actions) return toolText(false, "Actions can't be proposed in this build.");
    let request: PendingAction["request"];
    let target: string | null;
    try {
      ({ target, request } = actions.prepare(parseActionRequest(params.arguments)));
    } catch (error) {
      return toolText(false, errorText(error));
    }
    const actionId = this.#id();
    let groupId: string | null = null;
    try {
      groupId = await this.#store.update((state) => {
        for (const group of state.groups) {
          const call = group.calls.find((item) => item.id === callId);
          if (!call) continue;
          // Only the voice speaking now proposes; a stopped or discarded call proposes nothing.
          if (call.state !== "running") return null;
          if (
            group.actions.filter((item) => item.callId === callId).length >= MAX_ACTIONS_PER_CALL
          ) {
            throw new Error(`Propose at most ${MAX_ACTIONS_PER_CALL} actions per message.`);
          }
          const participation = group.participations.find(
            (item) => item.id === call.participationId,
          );
          const stamp = this.#now();
          group.actions.push({
            id: actionId,
            roundId: call.roundId,
            callId,
            participationId: call.participationId,
            proposedBy: participation?.identity.name ?? "A participant",
            request,
            target,
            state: "proposed",
            detail: null,
            resultRef: null,
            createdAt: stamp.toISOString(),
            expiresAt: new Date(stamp.getTime() + GROUP_ACTION_TTL_MS).toISOString(),
            decidedAt: null,
            resolvedAt: null,
          });
          group.revision += 1;
          group.updatedAt = stamp.toISOString();
          return group.id;
        }
        return null;
      });
    } catch (error) {
      return toolText(false, errorText(error));
    }
    if (!groupId) return toolText(false, "This group voice is no longer active.");
    this.#safeChanged(groupId);
    return toolText(true, GROUP_ACTION_PROPOSED_RESULT);
  }

  /**
   * The person confirms or refuses a proposal; nothing else decides one. Refusing does nothing.
   * Confirming runs it once in Bastion: the state moves to running inside one store update, so a
   * second press (or a second window) finds it running and runs nothing. An expired proposal and
   * one whose prerequisite is missing (Gmail not connected…) never run.
   */
  async decideAction(input: DecideActionInput): Promise<Group> {
    const actions = this.#actions;
    let execution: GroupActionExecution | null = null;
    await this.#mutate(input.groupId, (group) => {
      const action = group.actions.find((item) => item.id === input.actionId);
      if (!action) throw new Error("That proposal is not in this group.");
      if (action.state !== "proposed") return;
      const now = this.#now();
      const stamp = now.toISOString();
      if (Date.parse(action.expiresAt) <= now.getTime()) {
        settleAction(action, "expired", ACTION_EXPIRED_DETAIL, stamp);
        return;
      }
      if (input.decision === "refuse") {
        settleAction(action, "refused", ACTION_REFUSED_DETAIL, stamp);
        action.decidedAt = stamp;
        return;
      }
      if (!actions) throw new Error("Actions can't run in this build.");
      const blocked = actions.blockedReason(action.request);
      if (blocked) throw new Error(blocked);
      action.state = "running";
      action.decidedAt = stamp;
      action.detail = null;
      execution = {
        groupId: group.id,
        groupTitle: group.title,
        actionId: action.id,
        proposedBy: action.proposedBy,
        request: structuredClone(action.request),
      };
    });
    if (!execution || !actions) return this.#changed(input.groupId);
    this.#changed(input.groupId);
    const run: GroupActionExecution = execution;
    let outcome: GroupActionOutcome;
    try {
      outcome = await actions.execute(run);
    } catch (error) {
      outcome = { state: "failed", detail: `Not done: ${errorText(error)}`, resultRef: null };
    }
    await this.#recordOutcome(run.groupId, run.actionId, outcome);
    return this.#changed(run.groupId);
  }

  /** Why each proposal can't be confirmed now; null when it can. Reads local state only. */
  checkActions(groupId: string): Record<string, string | null> {
    const group = this.#require(groupId);
    const reasons: Record<string, string | null> = {};
    for (const action of group.actions) {
      if (action.state !== "proposed") continue;
      reasons[action.id] = this.#actions
        ? this.#actions.blockedReason(action.request)
        : "Actions can't run in this build.";
    }
    return reasons;
  }

  /** Unanswered proposals past their time expire: nothing happens. Returns how many expired. */
  async expireActions(): Promise<number> {
    const now = this.#now();
    const due = (action: PendingAction) =>
      action.state === "proposed" && Date.parse(action.expiresAt) <= now.getTime();
    if (!this.#store.state.groups.some((group) => group.actions.some(due))) return 0;
    const touched = await this.#store.update((state) => {
      const ids: string[] = [];
      for (const group of state.groups) {
        const expiring = group.actions.filter(due);
        if (expiring.length === 0) continue;
        for (const action of expiring) {
          settleAction(action, "expired", ACTION_EXPIRED_DETAIL, now.toISOString());
        }
        group.revision += 1;
        group.updatedAt = now.toISOString();
        ids.push(group.id);
      }
      return ids;
    });
    for (const groupId of touched) this.#safeChanged(groupId);
    return touched.length;
  }

  /**
   * After a restart: an action left running is reconciled with its effect's own record (an email
   * send, itself uncertain until Gmail is checked; a routine's manual.<actionId> occurrence, which
   * means it started); without one it becomes uncertain and is never run again by itself. Also
   * follows email sends that changed since (sent, failed, checked), including a failed send the
   * person later retries from the Email panel. Proposed actions stay proposed.
   */
  async syncActions(options: { restarted?: boolean } = {}): Promise<void> {
    const actions = this.#actions;
    const watched = (action: PendingAction) =>
      action.state === "running" ||
      (action.request.kind === "send_email" &&
        (action.state === "uncertain" || (action.state === "failed" && action.resultRef !== null)));
    if (!this.#store.state.groups.some((group) => group.actions.some(watched))) return;
    const touched = await this.#store.update((state) => {
      const ids: string[] = [];
      const stamp = this.#stamp();
      for (const group of state.groups) {
        let changed = false;
        for (const action of group.actions.filter(watched)) {
          const status =
            actions?.status({
              groupId: group.id,
              groupTitle: group.title,
              actionId: action.id,
              proposedBy: action.proposedBy,
              request: action.request,
              resultRef: action.resultRef,
            }) ?? null;
          let next: GroupActionOutcome | null = status;
          if (!next && options.restarted && action.state === "running") {
            next = { state: "uncertain", detail: ACTION_INTERRUPTED_DETAIL, resultRef: null };
          }
          if (!next || (next.state === action.state && next.detail === action.detail)) continue;
          action.state = next.state;
          action.detail = next.detail;
          action.resultRef = next.resultRef ?? action.resultRef;
          action.resolvedAt = next.state === "running" ? null : stamp;
          changed = true;
        }
        if (!changed) continue;
        group.revision += 1;
        group.updatedAt = stamp;
        ids.push(group.id);
      }
      return ids;
    });
    for (const groupId of touched) this.#safeChanged(groupId);
  }

  async #recordOutcome(
    groupId: string,
    actionId: string,
    outcome: GroupActionOutcome,
  ): Promise<void> {
    await this.#store
      .update((state) => {
        const group = state.groups.find((candidate) => candidate.id === groupId);
        const action = group?.actions.find((item) => item.id === actionId);
        if (!group || !action || action.state !== "running") return;
        const stamp = this.#stamp();
        action.state = outcome.state;
        action.detail = outcome.detail;
        action.resultRef = outcome.resultRef;
        action.resolvedAt = outcome.state === "running" ? null : stamp;
        group.revision += 1;
        group.updatedAt = stamp;
      })
      .catch((error) => console.error("Unable to record a group action:", error));
  }

  /** Waits for every round loop in flight (tests and shutdown). */
  async settle(): Promise<void> {
    while (this.#loops.size > 0) await Promise.allSettled([...this.#loops.values()]);
  }

  /**
   * The app is quitting: no outcome is published from here on. A call still running stays
   * recorded and is reconciled on the next start (the round comes back paused).
   */
  async stop(): Promise<void> {
    this.#stopping = true;
    for (const group of this.#store.state.groups) {
      const callId = openRound(group)?.callId;
      if (callId) this.#voices?.interrupt(callId);
    }
    await this.settle();
  }

  // ---- The round loop ----

  #kick(groupId: string): void {
    if (!this.#voices || this.#stopping) return;
    const previous = this.#loops.get(groupId) ?? Promise.resolve();
    const next = previous
      .then(() => this.#drive(groupId))
      .catch((error) => console.error("A group round failed:", error));
    this.#loops.set(groupId, next);
    void next.finally(() => {
      if (this.#loops.get(groupId) === next) this.#loops.delete(groupId);
    });
  }

  async #drive(groupId: string): Promise<void> {
    for (;;) {
      if (this.#stopping) return;
      const planned = await this.#plan(groupId);
      if (!planned) return;
      if (planned === "stopped") {
        this.#safeChanged(groupId);
        return;
      }
      this.#safeChanged(groupId);
      const outcome = await this.#speak(groupId, planned);
      if (this.#stopping) return;
      const keepGoing = await this.#publish(groupId, planned, outcome);
      this.#safeChanged(groupId);
      if (!keepGoing) return;
    }
  }

  /** Decides the next speaker and records the call before it runs (write-ahead). */
  async #plan(groupId: string): Promise<PlannedCall | "stopped" | null> {
    if (!this.#store.state.groups.some((group) => group.id === groupId)) return null;
    return this.#store
      .update((state): PlannedCall | "stopped" | null => {
        const group = state.groups.find((candidate) => candidate.id === groupId);
        const round = group ? openRound(group) : null;
        if (!group || !round || round.state !== "running" || round.callId || round.failedCallId) {
          return null;
        }
        const available = new Set(this.#availableIds(group));
        const forced = this.#forced.get(groupId);
        this.#forced.delete(groupId);
        if (roundTokens(round) >= ROUND_TOKEN_LIMIT) {
          this.#endRound(group, round, "usage-limit");
          group.utterances.push(
            this.#notice(group, `notice-usage-${round.id}`, ROUND_USAGE_LIMIT_NOTICE),
          );
          return "stopped";
        }
        let participationId: string;
        if (forced && available.has(forced)) {
          participationId = forced;
        } else {
          const decision = nextSpeaker({
            order: group.participations
              .filter((item) => item.removedAt === null)
              .map((item) => item.id),
            eligible: round.eligibleParticipationIds.filter((id) => available.has(id)),
            turns: roundTurns(group, round),
            budget: round.maxUtterances,
          });
          if (decision.kind === "stop") {
            this.#endRound(group, round, decision.reason);
            return "stopped";
          }
          participationId = decision.participationId;
        }
        const stamp = this.#stamp();
        const callId = this.#id();
        group.calls.push({
          id: callId,
          roundId: round.id,
          participationId,
          generation: group.generation,
          questionVersion: round.questionVersion,
          state: "running",
          quoteUtteranceId: null,
          nextParticipationId: null,
          error: null,
          usage: { inputTokens: null, outputTokens: null, costUsd: null },
          startedAt: stamp,
          endedAt: null,
        });
        round.callId = callId;
        group.state = "running";
        group.revision += 1;
        group.updatedAt = stamp;
        return { callId, roundId: round.id, participationId };
      })
      .catch((error) => {
        console.error("Unable to plan the group's next voice:", error);
        return null;
      });
  }

  async #speak(groupId: string, planned: PlannedCall): Promise<GroupVoiceOutcome> {
    const voices = this.#voices;
    const empty = { inputTokens: null, outputTokens: null, costUsd: null };
    if (!voices)
      return { status: "failed", reason: "Voices are off.", toolsUsed: [], usage: empty };
    const group = this.#store.state.groups.find((candidate) => candidate.id === groupId);
    const round = group?.rounds.find((candidate) => candidate.id === planned.roundId);
    const self = group?.participations.find((item) => item.id === planned.participationId);
    const agent = self
      ? this.#ports.listAgents().find((candidate) => candidate.id === self.botId)
      : undefined;
    if (!group || !round || !self || !agent) {
      return {
        status: "failed",
        reason: "This agent was deleted.",
        toolsUsed: [],
        usage: empty,
      };
    }
    // Paused, corrected or skipped before it started: no model is called for it.
    if (round.callId !== planned.callId || round.state !== "running") {
      return { status: "interrupted", toolsUsed: [], usage: empty };
    }
    // A snapshot: the prompt sees the group as it was when the call was planned.
    const snapshot = structuredClone(group);
    const request = {
      callId: planned.callId,
      groupId,
      agent,
      model: self.modelOverride ?? agent.model,
      rules: groupVoiceRules(snapshot, self),
      prompt: voicePrompt({
        group: snapshot,
        self,
        question: round.question,
        questionUtteranceId: round.questionUtteranceId,
      }),
    };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<GroupVoiceOutcome>((resolve) => {
      timer = setTimeout(() => {
        // Settled before the interrupt: the bridge answers an interrupt at once as "interrupted",
        // and the race must report the timeout, not that.
        resolve({ status: "failed", reason: VOICE_TIMED_OUT, toolsUsed: [], usage: empty });
        voices.interrupt(planned.callId);
      }, this.#voiceTimeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([voices.speak(request), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Publishes a voice's outcome only if it is still the call allowed to publish: same group,
   * round, generation and question. Otherwise it is discarded; its usage counts either way.
   * Returns whether the loop goes on.
   */
  async #publish(
    groupId: string,
    planned: PlannedCall,
    outcome: GroupVoiceOutcome,
  ): Promise<boolean> {
    return this.#store
      .update((state) => {
        const group = state.groups.find((candidate) => candidate.id === groupId);
        if (!group) return false;
        const round = group.rounds.find((candidate) => candidate.id === planned.roundId);
        const call = group.calls.find((candidate) => candidate.id === planned.callId);
        if (!round || !call) return false;
        const stamp = this.#stamp();
        addUsage(round, outcome);
        call.usage = { ...outcome.usage };
        if (round.callId === call.id) round.callId = null;
        group.revision += 1;
        group.updatedAt = stamp;
        const current =
          call.state === "running" &&
          call.generation === group.generation &&
          call.questionVersion === round.questionVersion &&
          round.state === "running" &&
          activeIds(group).includes(call.participationId);
        if (!current) {
          if (call.state === "running" || call.state === "pending") call.state = "discarded";
          call.endedAt ??= stamp;
          // Its reply is not shown, so neither is what it proposed: nothing will happen.
          for (const action of group.actions) {
            if (action.callId === call.id && action.state === "proposed") {
              settleAction(action, "expired", ACTION_WITHDRAWN_DETAIL, stamp);
            }
          }
          // A skipped voice: the round goes on with the next one.
          return round.state === "running";
        }
        call.endedAt = stamp;
        const participation = group.participations.find(
          (item) => item.id === call.participationId,
        ) as Participation;
        // Idempotent: an utterance already published under this call id is never added twice.
        const already = group.utterances.some((item) => item.id === call.id);
        if (outcome.status !== "completed") {
          call.state = "failed";
          call.error =
            outcome.status === "failed" ? outcome.reason : "The voice's turn was interrupted.";
          if (!already) {
            group.utterances.push(
              this.#voiceUtterance(group, round, call.id, participation, {
                text: "",
                state: "no-response",
                toolsUsed: outcome.toolsUsed,
                error: call.error,
              }),
            );
          }
          // Silence is not agreement: the round waits for the person's Skip or Retry.
          round.failedCallId = call.id;
          group.state = "waiting";
          return false;
        }
        const reply = parseVoiceReply(outcome.text, {
          utteranceIds: new Set(
            group.utterances.filter((item) => item.state === "published").map((item) => item.id),
          ),
          participationIds: new Set(round.eligibleParticipationIds),
          self: call.participationId,
        });
        call.nextParticipationId = reply.nextParticipationId;
        if (reply.pass) {
          call.state = "passed";
          return true;
        }
        call.state = "published";
        call.quoteUtteranceId = reply.quoteUtteranceId;
        if (!already) {
          group.utterances.push(
            this.#voiceUtterance(group, round, call.id, participation, {
              text: reply.say,
              state: "published",
              toolsUsed: outcome.toolsUsed,
              error: null,
              quoteUtteranceId: reply.quoteUtteranceId,
              nextParticipationId: reply.nextParticipationId,
            }),
          );
        }
        return true;
      })
      .catch((error) => {
        console.error("Unable to record a group voice:", error);
        return false;
      });
  }

  #openRound(
    group: Group,
    input: {
      startKey: string;
      question: string;
      questionUtteranceId: string | null;
      mentions: string[];
    },
  ): Round {
    const blocked = this.#roundBlocker(group, input.mentions);
    if (blocked) throw new Error(blocked);
    const available = this.#availableIds(group);
    const mentionOnly = input.mentions.length > 0;
    const eligible = mentionOnly
      ? input.mentions.filter((id) => available.includes(id))
      : available;
    const stamp = this.#stamp();
    const round: Round = {
      id: this.#id(),
      seq: group.nextSeq,
      question: input.question,
      questionUtteranceId: input.questionUtteranceId,
      startKey: input.startKey,
      generation: group.generation,
      eligibleParticipationIds: eligible,
      mentionOnly,
      questionVersion: 1,
      maxUtterances: roundBudget(eligible.length),
      state: "running",
      callId: null,
      failedCallId: null,
      usage: {
        utterances: 0,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        unreportedCalls: 0,
      },
      stopReason: null,
      createdAt: stamp,
      endedAt: null,
    };
    group.rounds.push(round);
    group.state = "running";
    return round;
  }

  /** Why a round with these mentions cannot open now, or null when it can. */
  #roundBlocker(group: Group, mentions: string[]): string | null {
    const available = this.#availableIds(group);
    if (mentions.length > 0) {
      return mentions.some((id) => available.includes(id))
        ? null
        : "No one you mentioned can speak right now.";
    }
    return available.length > 0
      ? null
      : "No participant can speak yet: add an agent whose provider is available.";
  }

  /** A notice from Bastion in the group (never sent to a voice as anyone's words). */
  #notice(group: Group, id: string, text: string): Utterance {
    return {
      id,
      seq: takeSeq(group),
      author: { kind: "system" },
      text,
      quoteUtteranceId: null,
      roundId: null,
      generation: group.generation,
      excerptIds: [],
      toolsUsed: [],
      state: "published",
      callId: null,
      mentions: [],
      nextParticipationId: null,
      error: null,
      createdAt: this.#stamp(),
    };
  }

  #endRound(group: Group, round: Round, reason: RoundStopReason): void {
    const stamp = this.#stamp();
    round.state = "completed";
    round.stopReason = reason;
    round.callId = null;
    round.endedAt = stamp;
    group.state = "idle";
    group.revision += 1;
    group.updatedAt = stamp;
  }

  #personUtterance(
    group: Group,
    id: string,
    text: string,
    mentions: string[],
    round: Round | null,
  ): Utterance {
    return {
      id,
      seq: takeSeq(group),
      author: { kind: "person" },
      text,
      quoteUtteranceId: null,
      roundId: round?.id ?? null,
      generation: group.generation,
      excerptIds: [],
      toolsUsed: [],
      state: "published",
      callId: null,
      mentions,
      nextParticipationId: null,
      error: null,
      createdAt: this.#stamp(),
    };
  }

  #voiceUtterance(
    group: Group,
    round: Round,
    callId: string,
    participation: Participation,
    fields: Pick<Utterance, "text" | "state" | "toolsUsed" | "error"> &
      Partial<Pick<Utterance, "quoteUtteranceId" | "nextParticipationId">>,
  ): Utterance {
    return {
      id: callId,
      seq: takeSeq(group),
      author: {
        kind: "participant",
        participationId: participation.id,
        name: participation.identity.name,
      },
      text: fields.text,
      quoteUtteranceId: fields.quoteUtteranceId ?? null,
      roundId: round.id,
      generation: group.generation,
      excerptIds: group.participations
        .filter((item) => item.removedAt === null && item.excerptId)
        .map((item) => item.excerptId as string),
      toolsUsed: [...new Set(fields.toolsUsed)],
      state: fields.state,
      callId,
      mentions: [],
      nextParticipationId: fields.nextParticipationId ?? null,
      error: fields.error,
      createdAt: this.#stamp(),
    };
  }

  /** Active participations whose agent exists and whose provider can be a voice. */
  #availableIds(group: Group): string[] {
    const agents = new Map(this.#ports.listAgents().map((agent) => [agent.id, agent]));
    return group.participations
      .filter((item) => item.removedAt === null)
      .filter((item) => voiceOf(item, agents).unavailableReason === null)
      .map((item) => item.id);
  }

  // ---- Excerpts ----

  async #buildExcerpt(agent: BotSummary, selection: ExcerptSelection): Promise<BuiltExcerpt> {
    // One read: settledness comes from that snapshot and local delivery state, never a reread.
    const snapshot = await this.#ports.readConversation(agent.id);
    const settled = conversationExchanges(snapshot)
      .filter((exchange) => this.#ports.isTurnSettled(agent.id, exchange.turnId))
      .slice(-EXCERPT_MAX_EXCHANGES);
    const chosen = settled.slice(-selection.exchanges);
    const entries: ExcerptEntry[] = [];
    for (const exchange of chosen) {
      if (selection.includeQuestion && exchange.question) {
        entries.push(entryOf(exchange.question, exchange.turnId, "question"));
      }
      entries.push(entryOf(exchange.reply, exchange.turnId, "reply"));
    }
    return {
      source: {
        kind: "agent-conversation",
        botId: agent.id,
        threadId: snapshot.threadId,
        messageIds: entries.map((entry) => entry.messageId),
      },
      selection,
      availableExchanges: settled.length,
      entries,
      text: excerptText(entries, agent.name),
    };
  }

  #addExcerptVersion(
    group: Group,
    participation: Participation,
    built: BuiltExcerpt,
    stamp: string,
  ): void {
    const previous = participation.excerptId
      ? group.excerpts.find((excerpt) => excerpt.id === participation.excerptId)
      : undefined;
    const excerpt: Excerpt = {
      id: this.#id(),
      participationId: participation.id,
      version: (previous?.version ?? 0) + 1,
      prev: previous?.id ?? null,
      createdAt: stamp,
      ...built,
    };
    group.excerpts.push(excerpt);
    participation.excerptId = excerpt.id;
    participation.updatedAt = stamp;
  }

  // ---- Plumbing ----

  #newGroup(title?: string): Group {
    const stamp = this.#stamp();
    return {
      id: this.#id(),
      title: normalizeTitle(title ?? "") || DEFAULT_GROUP_TITLE,
      state: "idle",
      nextSeq: 1,
      revision: 1,
      generation: 0,
      createdAt: stamp,
      updatedAt: stamp,
      participations: [],
      excerpts: [],
      utterances: [],
      rounds: [],
      actions: [],
      calls: [],
    };
  }

  async #mutate(groupId: string, change: (group: Group) => void): Promise<void> {
    await this.#store.update((state) => {
      const group = state.groups.find((candidate) => candidate.id === groupId);
      if (!group) throw new Error("That group no longer exists.");
      change(group);
      group.revision += 1;
      group.updatedAt = this.#stamp();
    });
  }

  #changed(groupId: string): Group {
    const group = this.get(groupId);
    this.#emit({ groups: this.list(), group: structuredClone(group), groupId });
    return group;
  }

  #safeChanged(groupId: string): void {
    if (this.#store.state.groups.some((group) => group.id === groupId)) this.#changed(groupId);
  }

  #emit(change: GroupsChange): void {
    for (const listener of this.#listeners) {
      try {
        listener(change);
      } catch (error) {
        console.error("A group listener failed:", error);
      }
    }
  }

  #require(groupId: string): Group {
    const group = this.#store.state.groups.find((candidate) => candidate.id === groupId);
    if (!group) throw new Error("That group no longer exists.");
    return group;
  }

  #requireParticipation(groupId: string, participationId: string): Participation {
    const participation = this.#require(groupId).participations.find(
      (item) => item.id === participationId,
    );
    if (!participation) throw new Error("That participant is not in this group.");
    if (participation.removedAt !== null) throw new Error("That participant left the group.");
    return participation;
  }

  #requireAgent(botId: string): BotSummary {
    // Only real agents join: a standalone thread is never a participant in this phase.
    const agent = this.#ports.listAgents().find((candidate) => candidate.id === botId);
    if (!agent || agent.kind === "thread") throw new Error("Only an agent can join a group.");
    return agent;
  }

  #requireVoices(): GroupVoicePort {
    if (!this.#voices) throw new Error("Group voices are not available in this build.");
    return this.#voices;
  }

  #stamp(): string {
    return this.#now().toISOString();
  }
}

function settleAction(
  action: PendingAction,
  state: "refused" | "expired",
  detail: string,
  stamp: string,
): void {
  action.state = state;
  action.detail = detail;
  action.resolvedAt = stamp;
}

function toolText(success: boolean, text: string): DynamicToolResult {
  return { success, contentItems: [{ type: "inputText", text }] };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The round still open (running or paused), if any. */
export function openRound(group: Group): Round | null {
  const round = group.rounds.at(-1);
  return round && (round.state === "running" || round.state === "paused") ? round : null;
}

/** The attempts made on the round's open question, oldest first, for the turn rule. */
export function roundTurns(group: Group, round: Round): RoundTurn[] {
  const byId = new Map(group.utterances.map((utterance) => [utterance.id, utterance]));
  const turns: RoundTurn[] = [];
  for (const call of group.calls) {
    if (call.roundId !== round.id || call.questionVersion !== round.questionVersion) continue;
    let outcome: RoundTurn["outcome"];
    switch (call.state) {
      case "published":
        outcome = "said";
        break;
      case "passed":
        outcome = "passed";
        break;
      case "failed":
        outcome = "failed";
        break;
      case "skipped":
        outcome = "skipped";
        break;
      default:
        continue;
    }
    const quoted = call.quoteUtteranceId ? byId.get(call.quoteUtteranceId) : undefined;
    turns.push({
      participationId: call.participationId,
      outcome,
      quotedParticipationId:
        quoted?.author.kind === "participant" ? quoted.author.participationId : null,
      nextParticipationId: call.nextParticipationId,
    });
  }
  return turns;
}

/**
 * Mentions are @[Name](participationId) tokens the composer inserts; only ids of active
 * participations count. A name typed as plain text, or inside an excerpt, never triggers a turn.
 */
export function resolveMentions(text: string, group: Group): { text: string; mentions: string[] } {
  const active = new Set(activeIds(group));
  const mentions: string[] = [];
  // The composer's space after a mention never stays before punctuation: "@Caio, dá".
  const tight = text.replace(/(@\[[^\]]+]\([^)]+\)) +(?=[,.;:!?)])/g, "$1");
  const clean = tight.replace(MENTION_PATTERN, (_match, name: string, id: string) => {
    if (active.has(id) && !mentions.includes(id)) mentions.push(id);
    return `@${name}`;
  });
  return { text: clean, mentions };
}

function activeIds(group: Group): string[] {
  return group.participations.filter((item) => item.removedAt === null).map((item) => item.id);
}

function activeParticipation(group: Group, participationId: string): Participation {
  const participation = group.participations.find((item) => item.id === participationId);
  if (!participation) throw new Error("That participant is not in this group.");
  if (participation.removedAt !== null) throw new Error("That participant left the group.");
  return participation;
}

/** The model a participation speaks with (its override, else the agent's current model). */
function voiceOf(
  participation: Participation,
  agents: Map<string, BotSummary>,
): {
  model: AgentModelId;
  provider: ReturnType<typeof providerOfModel>;
  unavailableReason: string | null;
} {
  const agent = agents.get(participation.botId);
  const model = participation.modelOverride ?? agent?.model ?? participation.identity.model;
  const provider = providerOfModel(model);
  let unavailableReason: string | null = null;
  if (!agent) unavailableReason = "This agent was deleted.";
  else if (!isVoiceProviderAvailable(provider)) unavailableReason = GROUP_VOICE_UNAVAILABLE_REASON;
  return { model, provider, unavailableReason };
}

/** Tokens the round's calls reported so far (unreported calls count nothing). */
function roundTokens(round: Round): number {
  return (round.usage.inputTokens ?? 0) + (round.usage.outputTokens ?? 0);
}

function addUsage(round: Round, outcome: GroupVoiceOutcome): void {
  const usage = round.usage;
  usage.utterances += 1;
  const { inputTokens, outputTokens, costUsd } = outcome.usage;
  if (inputTokens === null && outputTokens === null) usage.unreportedCalls += 1;
  if (inputTokens !== null) usage.inputTokens = (usage.inputTokens ?? 0) + inputTokens;
  if (outputTokens !== null) usage.outputTokens = (usage.outputTokens ?? 0) + outputTokens;
  if (costUsd !== null) usage.costUsd = (usage.costUsd ?? 0) + costUsd;
}

export function inviteKeyFor(groupId: string, kind: ParticipationKind, botId: string): string {
  return `${groupId}:${kind}:${botId}`;
}

function identityOf(agent: BotSummary): ParticipantIdentity {
  return {
    name: agent.name,
    role: agent.role,
    description: agent.description,
    avatarShape: agent.avatarShape,
    avatarColor: agent.avatarColor,
    model: agent.model,
    provider: providerOfModel(agent.model),
  };
}

function normalizeTitle(title: string): string {
  return title.replace(/\s+/g, " ").trim().slice(0, GROUP_TITLE_MAX);
}

function normalizeSelection(selection: ExcerptSelection): ExcerptSelection {
  const exchanges = Math.trunc(Number(selection.exchanges));
  if (!Number.isFinite(exchanges) || exchanges < 1 || exchanges > EXCERPT_MAX_EXCHANGES) {
    throw new Error(`Share between 1 and ${EXCERPT_MAX_EXCHANGES} exchanges.`);
  }
  if (typeof selection.includeQuestion !== "boolean") {
    throw new Error("includeQuestion must be true or false.");
  }
  return { exchanges, includeQuestion: selection.includeQuestion };
}

/** A reply that can be shared: a finished final answer, never commentary, a tool step or a note. */
function isFinalReply(message: ConversationMessage): boolean {
  return (
    message.author === "assistant" &&
    message.status === "completed" &&
    (message.itemType === undefined ||
      message.itemType === "agentMessage" ||
      message.itemType === "final_answer") &&
    Boolean(message.turnId) &&
    Boolean(message.text.trim())
  );
}

/**
 * The finished exchanges of a conversation, oldest first: per turn, the question that opened it
 * and the last final reply. The turn still running is left out, and so are partial text,
 * commentary, tool steps and notices.
 */
export function conversationExchanges(snapshot: ConversationSnapshot): ConversationExchange[] {
  const order: string[] = [];
  const questions = new Map<string, ConversationMessage>();
  const replies = new Map<string, ConversationMessage>();
  const unfinished = new Set<string>();
  for (const message of snapshot.messages) {
    const turnId = message.turnId;
    if (!turnId) continue;
    if (!order.includes(turnId)) order.push(turnId);
    if (message.status === "streaming") unfinished.add(turnId);
    if (
      (message.author === "user" || message.author === "agent") &&
      message.text.trim() &&
      !questions.has(turnId)
    ) {
      questions.set(turnId, message);
    }
    if (isFinalReply(message)) replies.set(turnId, message);
  }
  const exchanges: ConversationExchange[] = [];
  for (const turnId of order) {
    if (turnId === snapshot.activeTurnId || unfinished.has(turnId)) continue;
    const reply = replies.get(turnId);
    if (!reply) continue;
    exchanges.push({ turnId, question: questions.get(turnId) ?? null, reply });
  }
  return exchanges;
}

function entryOf(
  message: ConversationMessage,
  turnId: string,
  author: ExcerptEntry["author"],
): ExcerptEntry {
  return {
    messageId: message.id,
    turnId,
    author,
    text: message.text.trim(),
    createdAt: message.createdAt,
  };
}

function excerptText(entries: ExcerptEntry[], agentName: string): string {
  return entries
    .map((entry) => `${entry.author === "question" ? "Question" : agentName}: ${entry.text}`)
    .join("\n\n");
}
