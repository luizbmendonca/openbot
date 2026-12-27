import { createHash, randomUUID } from "node:crypto";
import {
  type AcceptResult,
  AGENTS_LOADING_NOTICE,
  baseLabel,
  DEFAULT_GROUP_TITLE,
  type DecideActionInput,
  EXCERPT_MAX_EXCHANGES,
  type Excerpt,
  type ExcerptSelection,
  GROUP_ACTION_PROPOSED_RESULT,
  GROUP_ACTION_TTL_MS,
  GROUP_TITLE_MAX,
  GROUP_VOICE_UNAVAILABLE_REASON,
  GROUPS_BLOCKED_NOTICE,
  GROUPS_NEWER_NOTICE,
  GROUPS_QUARANTINE_NOTICE,
  type Group,
  type GroupOriginsChange,
  type GroupPreview,
  type GroupSummary,
  type GroupsChange,
  type GroupsStatus,
  type InviteInput,
  type InviteResult,
  isVoiceProviderAvailable,
  memberLabel,
  type OriginKind,
  type OriginRef,
  type OriginReview,
  originLabel,
  type ParticipantIdentity,
  type Participation,
  type PendingAction,
  type Round,
  type RoundStopReason,
  type SayInput,
  type StartRoundInput,
  summarizeGroup,
  type Utterance,
  withDistinctLabel,
  withLabel,
} from "../shared/groups";
import type { AgentModelId, BotSummary } from "../shared/ipc";
import { providerOfModel } from "../shared/providers";
import {
  type GroupActionExecution,
  type GroupActionOutcome,
  type GroupActionPort,
  parseActionRequest,
} from "./group-actions";
import type { BuiltExcerpt, GroupPorts, OriginFacts } from "./group-origins";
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
import { normalizeResearchUrl } from "./research-service";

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
export const EXCERPT_CHANGED_ERROR =
  "What this participant shares changed meanwhile. Look at it and try again.";
/** Why an origin can't be invited, or its excerpt changed. */
const ORIGIN_GONE: Record<OriginKind, string> = {
  agent: "Only an agent can join a group as an agent.",
  conversation: "That conversation no longer exists.",
  research: "That research is no longer in the history.",
  step: "That step attempt is no longer in the history.",
};
const MENTION_PATTERN = /@\[([^\]]+)]\(([^)]+)\)/g;
const SAY_MAX = 20_000;

type Listener = (change: GroupsChange) => void;
type OriginsListener = (change: GroupOriginsChange) => void;

/** The call the loop runs next, decided inside one store update. */
interface PlannedCall {
  callId: string;
  /** Who speaks, as the call is told: its utterance keeps that name. */
  identity: ParticipantIdentity;
  /** The shared sources already revoked when it was told: its prompt said so. */
  revoked: ReadonlySet<string>;
  roundId: string;
  participationId: string;
}

export class GroupService {
  readonly #store: GroupStore;
  readonly #ports: GroupPorts;
  readonly #now: () => Date;
  readonly #id: () => string;
  readonly #voices: GroupVoicePort | null;
  readonly #voiceTimeoutMs: number;
  readonly #actions: GroupActionPort | null;
  readonly #listeners = new Set<Listener>();
  readonly #originsListeners = new Set<OriginsListener>();
  /** Per group: how its participants' origins stood when last looked at. In memory only. */
  #originFacts = new Map<string, string>();
  /** News already reviewed that had nothing to share, by participant. In memory only. */
  readonly #silenced = new Set<string>();
  /** Per group: the round loop, chained so two never run at once. */
  readonly #loops = new Map<string, Promise<void>>();
  /** The latest save of labels a rename gave. */
  #labelsKept: Promise<void> = Promise.resolve();
  /** Per group: a call the person asked to run next (Retry). */
  readonly #forced = new Map<string, string>();
  #stopping = false;

  constructor(store: GroupStore, ports: GroupPorts, options: GroupServiceOptions = {}) {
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

  /** Origins started, finished, changed or were deleted; the group itself did not change. */
  onOriginsChanged(listener: OriginsListener): () => void {
    this.#originsListeners.add(listener);
    return () => this.#originsListeners.delete(listener);
  }

  /**
   * Looks at the participants' origins again and tells which groups see a difference. Nothing is
   * written: a group's revision, time and order are its own.
   */
  refreshOrigins(): void {
    if (!this.#ports.ready()) return;
    const bots = this.#botsById();
    const known = new Map<string, string>();
    const facts = new Map<string, string>();
    const described = new Map<string, OriginFacts | null>();
    const describe = (origin: OriginRef) => {
      const key = originKey(origin);
      if (!described.has(key)) described.set(key, this.#describe(origin));
      return described.get(key) ?? null;
    };
    for (const group of this.#store.state.groups) {
      const identities = this.#identities(group, describe);
      this.#keepLabels(group, identities);
      const now = group.participations
        .filter((item) => item.removedAt === null)
        .map((item) => {
          const key = originKey(item.origin);
          const cached = `${key}:${item.modelOverride ?? ""}`;
          const fact =
            known.get(cached) ??
            JSON.stringify([
              key,
              describe(item.origin)?.state,
              this.#voiceOf(item, bots).model,
              bots.has(item.botId),
            ]);
          known.set(cached, fact);
          const { description: _, ...identity } = identities.get(item.id) ?? item.identity;
          const revoked = this.#revokedIn(currentExcerpt(group, item));
          return JSON.stringify([fact, identity, revoked, this.#newsOf(group.id, item.id)]);
        });
      facts.set(group.id, now.join("\n"));
    }
    const groupIds = [...facts]
      .filter(([groupId, fact]) => fact && fact !== this.#originFacts.get(groupId))
      .map(([groupId]) => groupId);
    this.#originFacts = facts;
    if (groupIds.length === 0) return;
    for (const listener of this.#originsListeners) {
      try {
        listener({ groupIds });
      } catch (error) {
        console.error("A group origins listener failed:", error);
      }
    }
  }

  /**
   * Saves the labels a rename gave, without counting as a change of the group: were they only
   * shown, a later rename of another participant could move them.
   */
  #keepLabels(group: Group, identities: Map<string, ParticipantIdentity>): void {
    const moved = new Map(
      group.participations.flatMap(({ id, identity: from }) => {
        const identity = identities.get(id);
        const same = identity?.label === from.label && baseLabel(identity) === baseLabel(from);
        return identity && !same ? [[id, { from: from.label, identity }] as const] : [];
      }),
    );
    if (moved.size === 0) return;
    this.#labelsKept = this.#store
      .update((state) => {
        const saved = state.groups.find((candidate) => candidate.id === group.id);
        for (const item of saved?.participations ?? []) {
          const kept = moved.get(item.id);
          if (kept && item.identity.label === kept.from) item.identity = kept.identity;
        }
      })
      .catch((error) => console.error("Unable to keep the group's labels:", error));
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

  /** The group, its participants as their origins are now. */
  get(groupId: string): Group {
    return this.#asNow(this.#require(groupId));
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
    // The copy kept when an older file was converted still has what the deleted group said.
    await this.#store.removeV1Copies();
    return groups;
  }

  /**
   * Adds an agent, or a conversation or thread as a continuation with a suggested excerpt. The
   * origin stays as it is: a new group is made from it, never in its place. Inviting the
   * same origin again opens its review: it never adds a second participation. A new group and its
   * first participant are written together: a failure leaves no empty group behind.
   */
  async invite(input: InviteInput): Promise<InviteResult> {
    const { origin } = input;
    this.#requireOrigin(origin);
    const target = input.target;
    const existingGroupId = "groupId" in target ? this.#require(target.groupId).id : null;
    if (existingGroupId) {
      const key = inviteKeyFor(existingGroupId, origin);
      const existing = this.#require(existingGroupId).participations.find(
        (item) => item.inviteKey === key && item.removedAt === null,
      );
      if (existing) {
        return { group: this.get(existingGroupId), participationId: existing.id, review: true };
      }
    }
    // Read before the write: the excerpt is built from the origin as it is now.
    const read = this.#ports.origins[origin.kind].read;
    const built = read ? await read(origin.id, { selection: DEFAULT_EXCERPT_SELECTION }) : null;
    // Described after the read, which may take a while: the origin may be gone by now.
    const { identity: described, voiceBotId } = this.#requireOrigin(origin);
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
      const inviteKey = inviteKeyFor(groupId, origin);
      const current = group.participations.find((item) => item.inviteKey === inviteKey);
      // Another invite of the same origin won the race: this one opens its review.
      if (current && current.removedAt === null)
        return { participationId: current.id, review: true };
      const identity = withDistinctLabel(
        described,
        [...this.#identities(group)]
          .filter(([id]) => id !== current?.id)
          .map(([, item]) => item.label),
      );
      let participation: Participation;
      if (current) {
        // Invited again after a removal: the same participation comes back.
        current.removedAt = null;
        current.identity = identity;
        current.botId = voiceBotId;
        current.updatedAt = stamp;
        participation = current;
      } else {
        participation = {
          id: this.#id(),
          origin: { ...origin },
          botId: voiceBotId,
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

  /**
   * Builds a new excerpt version from the selection: smaller, or larger by whole exchanges. It
   * never goes past what was shared: what the origin finished since is not brought in here.
   */
  async setExcerpt(
    groupId: string,
    participationId: string,
    selection: ExcerptSelection,
  ): Promise<Group> {
    const participation = this.#requireParticipation(groupId, participationId);
    const { origin } = participation;
    const read = this.#ports.origins[origin.kind].read;
    if (origin.kind !== "conversation" || !read) {
      throw new Error("Only a conversation shares an excerpt.");
    }
    const previous = currentExcerpt(this.#require(groupId), participation);
    const cutoffTurnId = previous?.source.cutoffTurnId;
    const normalized = normalizeSelection(selection);
    this.#requireOrigin(origin);
    if (!previous || !cutoffTurnId) {
      throw new Error(
        "Nothing was shared from this conversation yet, so there is nothing to pick.",
      );
    }
    const { fingerprint, id: previousId } = previous;
    const built = await read(origin.id, { selection: normalized, cutoffTurnId });
    await this.#replaceExcerpt(groupId, participationId, previousId, { ...built, fingerprint });
    return this.#changed(groupId);
  }

  /**
   * What an origin has now, read for the person to compare with what the group has. Nothing is
   * written. A finished turn with nothing to share (no final reply) is not told again until this
   * restarts.
   */
  async reviewOrigin(groupId: string, participationId: string): Promise<OriginReview> {
    const seen = this.#newsOf(groupId, participationId);
    const { review } = await this.#readOrigin(groupId, participationId);
    if (review.status === "nothing-new" && seen !== null) {
      this.#silenced.add(newsKey(participationId, seen));
      this.refreshOrigins();
    }
    return review;
  }

  /**
   * Takes the reviewed result as the participant's next version: only what was reviewed, so when
   * the origin moved on or another selection is in use it answers with a new review instead. Accepting the same one twice makes one
   * version. A voice answering now stops: its late reply, from the older version, is discarded.
   */
  async acceptOrigin(
    groupId: string,
    participationId: string,
    digest: string,
  ): Promise<AcceptResult> {
    const taken = currentExcerpt(
      this.#require(groupId),
      this.#requireParticipation(groupId, participationId),
    );
    if (taken && excerptDigest(taken) === digest) {
      return { status: "accepted", group: this.get(groupId) };
    }
    const { review, built, previousId } = await this.#readOrigin(groupId, participationId);
    if (excerptDigest(built) !== digest) return { status: "changed", review };
    const added = await this.#replaceExcerpt(groupId, participationId, previousId, built, true);
    return { status: "accepted", group: added ? this.#changed(groupId) : this.get(groupId) };
  }

  /** Reads an origin as it is now, with the selection in use. */
  async #readOrigin(groupId: string, participationId: string) {
    const { origin, excerptId } = this.#requireParticipation(groupId, participationId);
    const { read } = this.#ports.origins[origin.kind];
    if (!read) throw new Error("An agent shares its identity only: there is no result to review.");
    this.#requireOrigin(origin);
    const previous = this.#require(groupId).excerpts.find((excerpt) => excerpt.id === excerptId);
    const built = await read(origin.id, {
      selection: previous?.selection ?? DEFAULT_EXCERPT_SELECTION,
    });
    // It may take a while: the origin or the participant may be gone by now.
    this.#requireOrigin(origin);
    this.#requireParticipation(groupId, participationId);
    const same =
      built.fingerprint === null ||
      built.fingerprint === (previous?.fingerprint ?? null) ||
      // A later turn that ended without a final reply: the conversation shares the same as before.
      (origin.kind === "conversation" &&
        built.source.cutoffTurnId === (previous?.source.cutoffTurnId ?? null));
    const review: OriginReview =
      same || built.fingerprint === null
        ? { status: "nothing-new" }
        : { status: "ready", digest: excerptDigest(built), excerpt: built };
    return { review, built, previousId: excerptId };
  }

  /** The fingerprint of what the origin finished and the group has not taken; null when none. */
  #newsOf(groupId: string, participationId: string): string | null {
    if (!this.#ports.ready()) return null;
    const group = this.#require(groupId);
    const item = group.participations.find((candidate) => candidate.id === participationId);
    if (!item || item.removedAt !== null) return null;
    const fingerprint = this.#ports.origins[item.origin.kind].fingerprint(item.origin.id);
    if (fingerprint === null || fingerprint === currentExcerpt(group, item)?.fingerprint) {
      return null;
    }
    return this.#silenced.has(newsKey(item.id, fingerprint)) ? null : fingerprint;
  }

  /**
   * Adds the next version, built from the one it replaces: if another change replaced that one
   * meanwhile, nothing is overwritten. Returns false when `accepting` finds the same result
   * already taken.
   */
  async #replaceExcerpt(
    groupId: string,
    participationId: string,
    previousId: string | null,
    built: BuiltExcerpt,
    accepting = false,
  ): Promise<boolean> {
    let speaking: string | null = null;
    const added = await this.#store.update((state) => {
      const group = state.groups.find((candidate) => candidate.id === groupId);
      if (!group) throw new Error("That group no longer exists.");
      const current = activeParticipation(group, participationId);
      if (current.excerptId !== previousId) {
        const taken = currentExcerpt(group, current);
        if (accepting && taken && excerptDigest(taken) === excerptDigest(built)) return false;
        throw new Error(EXCERPT_CHANGED_ERROR);
      }
      this.#addExcerptVersion(group, current, built, this.#stamp());
      group.generation += 1;
      // Whoever is answering saw the older version: the round goes on without that reply.
      const round = openRound(group);
      if (round?.callId) {
        speaking = round.callId;
        round.callId = null;
      }
      this.#touch(group);
      return true;
    });
    if (speaking) this.#voices?.interrupt(speaking);
    if (added) this.#kick(groupId);
    return added;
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
   * stored group, the origins' local state and the agents' current settings:
   * no conversation is read and no model is called.
   */
  preview(groupId: string): GroupPreview {
    const group = this.get(groupId);
    const active = group.participations.filter((item) => item.removedAt === null);
    const ready = this.#ports.ready();
    const bots = this.#botsById();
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
        const voice = this.#voiceOf(item, bots);
        const excerpt = item.excerptId ? (excerpts.get(item.excerptId) ?? null) : null;
        return {
          participationId: item.id,
          origin: { ...item.origin },
          botId: item.botId,
          originState: ready ? (this.#describe(item.origin)?.state ?? "gone") : null,
          identity: structuredClone(item.identity),
          excerpt: excerpt ? structuredClone(excerpt) : null,
          hasNews: this.#newsOf(groupId, item.id) !== null,
          revokedUrls: this.#revokedIn(excerpt),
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
    this.#requireReady();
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
    this.#requireReady();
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
            proposedBy:
              (participation && this.#identities(group).get(participation.id)?.label) ??
              "A participant",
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

  /** Waits for every round loop in flight and the labels being saved (tests and shutdown). */
  async settle(): Promise<void> {
    await this.#labelsKept;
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
        const identity = this.#identities(group).get(participationId);
        if (!identity) return null;
        return {
          callId,
          roundId: round.id,
          participationId,
          identity,
          revoked: this.#revokedInGroup(group),
        };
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
    const bots = this.#botsById();
    const agent = self ? bots.get(self.botId) : undefined;
    if (!group || !round || !self || !agent) {
      return {
        status: "failed",
        reason: self ? voiceGone(self) : "This participant left the group.",
        toolsUsed: [],
        usage: empty,
      };
    }
    // Paused, corrected or skipped before it started: no model is called for it.
    if (round.callId !== planned.callId || round.state !== "running") {
      return { status: "interrupted", toolsUsed: [], usage: empty };
    }
    // A snapshot: the prompt sees the group as it was when the call was planned.
    const snapshot = this.#asNow(group);
    const speaker = snapshot.participations.find((item) => item.id === self.id) ?? self;
    planned.identity = speaker.identity;
    planned.revoked = this.#revokedInGroup(group);
    const request = {
      callId: planned.callId,
      groupId,
      agent,
      model: this.#voiceOf(self, bots).model,
      rules: groupVoiceRules(snapshot, speaker),
      prompt: voicePrompt({
        group: snapshot,
        self: speaker,
        question: round.question,
        questionUtteranceId: round.questionUtteranceId,
        revokedUrls: (excerpt) => this.#revokedIn(excerpt),
      }),
      isRevoked: (url: string) => this.#isRevokedIn(groupId, self.botId, url),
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
          activeIds(group).includes(call.participationId) &&
          // A source revoked while it answered: it speaks again, told that it supports nothing.
          [...this.#revokedInGroup(group)].every((url) => planned.revoked.has(url));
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
        const participation = {
          ...(group.participations.find(
            (item) => item.id === call.participationId,
          ) as Participation),
          identity: planned.identity,
        };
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
        name: participation.identity.label,
        shownAs: originLabel(participation),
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

  /** Active participations whose voice exists and whose provider can be a voice. */
  #availableIds(group: Group): string[] {
    const bots = this.#botsById();
    return group.participations
      .filter((item) => item.removedAt === null)
      .filter((item) => this.#voiceOf(item, bots).unavailableReason === null)
      .map((item) => item.id);
  }

  // ---- Excerpts ----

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
      this.#touch(group);
    });
  }

  /** What every change does to a group it is written with; call only inside update(). */
  #touch(group: Group): void {
    // Kept up to date with every change, for when an origin is gone and tells nothing more.
    const identities = this.#identities(group);
    for (const item of group.participations) {
      item.identity = identities.get(item.id) ?? item.identity;
    }
    group.revision += 1;
    group.updatedAt = this.#stamp();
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

  /** Until the agents loaded, no one can be told apart from a deleted participant. */
  #requireReady(): void {
    if (!this.#ports.ready()) throw new Error(AGENTS_LOADING_NOTICE);
  }

  /** The origin's facts, or why it can't join (or change) now. */
  #requireOrigin(origin: OriginRef): OriginFacts {
    this.#requireReady();
    const facts = this.#describe(origin);
    if (facts) return facts;
    throw new Error(ORIGIN_GONE[origin.kind]);
  }

  /** A copy of the group, its participants as their origins are now. */
  #asNow(group: Group): Group {
    const copy = structuredClone(group);
    const identities = this.#identities(group);
    for (const item of copy.participations) {
      item.identity = identities.get(item.id) ?? item.identity;
    }
    return copy;
  }

  /**
   * Who each participant is now, by participation id, with labels distinct in the group. One that
   * left, or whose origin or voice is gone, stays as last known. A label only changes with what it
   * names: another participant's rename never moves it.
   */
  #identities(
    group: Group,
    describe: (origin: OriginRef) => OriginFacts | null = (origin) => this.#describe(origin),
  ): Map<string, ParticipantIdentity> {
    const ready = this.#ports.ready();
    const bots = this.#botsById();
    const now = group.participations.map((item) => {
      const facts = ready && item.removedAt === null ? describe(item.origin) : null;
      const identity = facts && bots.has(facts.voiceBotId) ? facts.identity : item.identity;
      return { id: item.id, stored: item.identity, identity };
    });
    const taken: string[] = [];
    const identities = new Map<string, ParticipantIdentity>();
    const settle = (id: string, identity: ParticipantIdentity) => {
      taken.push(identity.label);
      identities.set(id, identity);
    };
    const renamed: typeof now = [];
    for (const item of now) {
      const { id, stored, identity } = item;
      if (baseLabel(stored) === baseLabel(identity) && !taken.includes(stored.label)) {
        settle(id, withLabel(identity, stored.label));
      } else renamed.push(item);
    }
    for (const { id, identity } of renamed) {
      settle(id, withDistinctLabel(identity, taken));
    }
    return identities;
  }

  #describe(origin: OriginRef): OriginFacts | null {
    return this.#ports.origins[origin.kind].describe(origin.id);
  }

  /** The excerpt's sources revoked now: what they supported when it was built, they no longer do. */
  #revokedIn(excerpt: Excerpt | null | undefined): string[] {
    const askedBy = excerpt?.source.askedBy;
    if (!excerpt || askedBy === undefined) return [];
    const revoked = new Set(this.#ports.revokedUrls(askedBy));
    if (revoked.size === 0) return [];
    const sources = excerpt.entries.flatMap((entry) => entry.sourceUrls ?? []);
    return [...new Set(sources)].filter((url) => revoked.has(url));
  }

  /** Every shared source revoked now, in what the group's participants bring. */
  #revokedInGroup(group: Group): Set<string> {
    return new Set(
      group.participations
        .filter((item) => item.removedAt === null)
        .flatMap((item) => this.#revokedIn(currentExcerpt(group, item))),
    );
  }

  /** Whether a page was revoked for the voice's record, or for who asked for a research here. */
  #isRevokedIn(groupId: string, botId: string, rawUrl: string): boolean {
    let url: string;
    try {
      url = normalizeResearchUrl(rawUrl);
    } catch {
      return false;
    }
    const group = this.#store.state.groups.find((candidate) => candidate.id === groupId);
    const askers = (group?.participations ?? [])
      .filter((item) => item.removedAt === null)
      .flatMap((item) => currentExcerpt(group as Group, item)?.source.askedBy ?? []);
    return [...new Set([botId, ...askers])].some((id) => this.#ports.revokedUrls(id).includes(url));
  }

  /**
   * The model a participation speaks with (its override, else its origin's own, else its voice's
   * current one), and why it can't speak, when it can't.
   */
  #voiceOf(
    participation: Participation,
    bots: Map<string, BotSummary>,
  ): {
    model: AgentModelId;
    provider: ReturnType<typeof providerOfModel>;
    unavailableReason: string | null;
  } {
    const { origin, identity, modelOverride } = participation;
    const voice = bots.get(participation.botId);
    const ownModel = () => {
      // The other origins have no model of their own: their state is not read for it.
      if (origin.kind !== "research") return null;
      const facts = this.#describe(origin);
      // Once it left the history, a research keeps the model it was invited with.
      return facts ? facts.defaultModel : this.#ports.usableModel(identity.model);
    };
    const model = modelOverride ?? ownModel() ?? voice?.model ?? identity.model;
    const provider = providerOfModel(model);
    let unavailableReason: string | null = null;
    if (!this.#ports.ready()) unavailableReason = AGENTS_LOADING_NOTICE;
    else if (!voice) unavailableReason = voiceGone(participation);
    else if (!isVoiceProviderAvailable(provider)) {
      unavailableReason = GROUP_VOICE_UNAVAILABLE_REASON;
    }
    return { model, provider, unavailableReason };
  }

  /** The records that provide the voices, by id: whether each is an agent or a thread now. */
  #botsById(): Map<string, BotSummary> {
    return new Map(this.#ports.listBots().map((bot) => [bot.id, bot]));
  }

  #requireVoices(): GroupVoicePort {
    if (!this.#voices) throw new Error("Group voices are not available in this build.");
    this.#requireReady();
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

/** Why a participation has no voice any more: the record that provided it is gone. */
function voiceGone(participation: Participation): string {
  return participation.identity.mark === "thread"
    ? "This thread was deleted."
    : "This agent was deleted.";
}

/** Tells an excerpt by all the person sees of it: another turn, question or mark changes it. */
function excerptDigest(excerpt: BuiltExcerpt): string {
  const { fingerprint, entries, leftOut = 0, text } = excerpt;
  return createHash("sha256")
    .update(JSON.stringify([fingerprint, leftOut, text, entries]))
    .digest("hex")
    .slice(0, 32);
}

function newsKey(participationId: string, fingerprint: string): string {
  return `${participationId}:${fingerprint}`;
}

function currentExcerpt(group: Group, participation: Participation): Excerpt | undefined {
  return group.excerpts.find((excerpt) => excerpt.id === participation.excerptId);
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

function originKey(origin: OriginRef): string {
  return `${origin.kind}:${origin.id}`;
}

export function inviteKeyFor(groupId: string, origin: OriginRef): string {
  return `${groupId}:${originKey(origin)}`;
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
