import { randomUUID } from "node:crypto";
import {
  DEFAULT_GROUP_TITLE,
  EXCERPT_MAX_EXCHANGES,
  type Excerpt,
  type ExcerptEntry,
  type ExcerptSelection,
  GROUP_TITLE_MAX,
  GROUP_VOICE_UNAVAILABLE_REASON,
  type Group,
  type GroupPreview,
  type GroupSummary,
  type GroupsChange,
  type InviteInput,
  type InviteResult,
  isVoiceProviderAvailable,
  type ParticipantIdentity,
  type Participation,
  type ParticipationKind,
  summarizeGroup,
} from "../shared/groups";
import type {
  AgentModelId,
  BotSummary,
  ConversationMessage,
  ConversationSnapshot,
} from "../shared/ipc";
import { providerOfModel } from "../shared/providers";
import type { GroupStore } from "./group-store";

/**
 * What the group service reads from the agents. Reading only: nothing here starts a turn or calls
 * a model. Inviting, previewing and changing an excerpt never reach a provider's model.
 */
export interface GroupAgentPorts {
  /** Agents only: never standalone threads. */
  listAgents(): BotSummary[];
  /** The agent's conversation, as its own screen shows it. */
  readConversation(botId: string): Promise<ConversationSnapshot>;
  /** The final reply of a finished turn (AgentService.turnReply), or null while unsettled. */
  turnReply(botId: string, turnId: string): Promise<{ messageId: string; text: string } | null>;
}

export interface GroupServiceOptions {
  now?: () => Date;
  id?: () => string;
}

/** A finished question-and-reply pair of a conversation. */
export interface ConversationExchange {
  turnId: string;
  question: ConversationMessage | null;
  reply: ConversationMessage;
}

export const DEFAULT_EXCERPT_SELECTION: ExcerptSelection = { exchanges: 1, includeQuestion: true };

type Listener = (change: GroupsChange) => void;

export class GroupService {
  readonly #store: GroupStore;
  readonly #ports: GroupAgentPorts;
  readonly #now: () => Date;
  readonly #id: () => string;
  readonly #listeners = new Set<Listener>();

  constructor(store: GroupStore, ports: GroupAgentPorts, options: GroupServiceOptions = {}) {
    this.#store = store;
    this.#ports = ports;
    this.#now = options.now ?? (() => new Date());
    this.#id = options.id ?? (() => randomUUID());
  }

  onChanged(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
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
    const name = normalizeTitle(title ?? "") || DEFAULT_GROUP_TITLE;
    const stamp = this.#stamp();
    const group: Group = {
      id: this.#id(),
      title: name,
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
    this.#require(groupId);
    await this.#store.update((state) => {
      state.groups = state.groups.filter((group) => group.id !== groupId);
    });
    const groups = this.list();
    this.#emit({ groups, group: null, groupId });
    return groups;
  }

  /**
   * Adds an agent, or its conversation as a continuation with a suggested excerpt. Inviting the
   * same origin again opens its review: it never adds a second participation.
   */
  async invite(input: InviteInput): Promise<InviteResult> {
    const agent = this.#requireAgent(input.botId);
    let groupId: string;
    if ("groupId" in input.target) {
      groupId = this.#require(input.target.groupId).id;
    } else {
      groupId = (await this.create(input.target.newGroupTitle)).id;
    }
    const inviteKey = inviteKeyFor(groupId, input.kind, agent.id);
    const existing = this.#require(groupId).participations.find(
      (item) => item.inviteKey === inviteKey,
    );
    if (existing && existing.removedAt === null) {
      return { group: this.get(groupId), participationId: existing.id, review: true };
    }
    // Read before the write: the excerpt is built from the conversation as it is now.
    const built =
      input.kind === "agent-conversation"
        ? await this.#buildExcerpt(agent, DEFAULT_EXCERPT_SELECTION)
        : null;
    const identity = identityOf(agent);
    let participationId = existing?.id ?? "";
    await this.#mutate(groupId, (group) => {
      const stamp = this.#stamp();
      const current = group.participations.find((item) => item.inviteKey === inviteKey);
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
      participationId = participation.id;
      if (built) this.#addExcerptVersion(group, participation, built, stamp);
      group.generation += 1;
    });
    return { group: this.#changed(groupId), participationId, review: false };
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
      const current = group.participations.find((item) => item.id === participationId);
      if (!current) throw new Error("That participant left the group.");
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
      const participation = group.participations.find((item) => item.id === participationId);
      if (!participation) throw new Error("That participant left the group.");
      participation.modelOverride = model;
      participation.updatedAt = this.#stamp();
      group.generation += 1;
    });
    return this.#changed(groupId);
  }

  async removeParticipant(groupId: string, participationId: string): Promise<Group> {
    this.#requireParticipation(groupId, participationId);
    await this.#mutate(groupId, (group) => {
      const participation = group.participations.find((item) => item.id === participationId);
      if (!participation || participation.removedAt !== null) return;
      participation.removedAt = this.#stamp();
      group.generation += 1;
    });
    return this.#changed(groupId);
  }

  /**
   * What each participant brings, what it will see and which provider gets it. Built from the
   * stored group only: no conversation is read and no model is called.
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
        const model = item.modelOverride ?? item.identity.model;
        const provider = providerOfModel(model);
        let unavailableReason: string | null = null;
        if (!agents.has(item.botId)) unavailableReason = "This agent was deleted.";
        else if (!isVoiceProviderAvailable(provider)) {
          unavailableReason = GROUP_VOICE_UNAVAILABLE_REASON;
        }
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
          provider,
          model,
          modelOverridden: item.modelOverride !== null,
          available: unavailableReason === null,
          unavailableReason,
        };
      }),
    };
  }

  async #buildExcerpt(
    agent: BotSummary,
    selection: ExcerptSelection,
  ): Promise<Omit<Excerpt, "id" | "participationId" | "version" | "prev" | "createdAt">> {
    const snapshot = await this.#ports.readConversation(agent.id);
    const candidates = conversationExchanges(snapshot);
    // Only settled turns: the same check a routine or workflow applies to a reply it forwards.
    const settled: ConversationExchange[] = [];
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      if (settled.length >= EXCERPT_MAX_EXCHANGES) break;
      const candidate = candidates[index];
      if (!candidate) continue;
      if (await this.#ports.turnReply(agent.id, candidate.turnId)) settled.unshift(candidate);
    }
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
    built: Omit<Excerpt, "id" | "participationId" | "version" | "prev" | "createdAt">,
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
    return participation;
  }

  #requireAgent(botId: string): BotSummary {
    // Only real agents join: a standalone thread is never a participant in this phase.
    const agent = this.#ports.listAgents().find((candidate) => candidate.id === botId);
    if (!agent || agent.kind === "thread") throw new Error("Only an agent can join a group.");
    return agent;
  }

  #stamp(): string {
    return this.#now().toISOString();
  }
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

function memberLabel(participation: Participation): string {
  return participation.kind === "agent-conversation"
    ? `${participation.identity.name} · conversation`
    : participation.identity.name;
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
