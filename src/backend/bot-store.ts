import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  AGENT_NAME_MAX_LENGTH,
  AGENT_PURPOSE_MAX_LENGTH,
  roleFromPurpose,
  templatePrompt,
} from "../shared/agent-setup";
import {
  AGENT_CHANGES_MAX,
  AGENT_INSTRUCTION_UPDATES_MAX,
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  AGENT_SETUP_STAGES,
  type AgentModelId,
  type AgentPromptQuestion,
  type AgentProviderId,
  type AgentReasoningEffort,
  type AgentSetupDraft,
  BOT_AVATAR_SHAPES,
  type BotAvatarShape,
  type BotSummary,
  CONVERSATION_BREAKS_MAX,
  type ConfirmAgentSetupInput,
  type ConversationBreak,
  type ConvertThreadInput,
  type CreateThreadInput,
  DEFAULT_AVATAR_SHAPE,
  isAgentModel,
  isAvatarColor,
  isReasoningEffort,
  isThread,
  normalizeAvatarShape,
  type SaveAgentSetupStepInput,
  type ThreadAgentChange,
  type ThreadAgentRef,
  type UpdateBotInput,
} from "../shared/ipc";
import { AGENT_PROVIDER_IDS, providerOfModel } from "../shared/providers";
import { isRecord } from "./protocol";

type StoredBot = BotSummary;

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const BOT_STATE_VERSION = 1;

interface StoredState {
  version: typeof BOT_STATE_VERSION;
  examplesInitialized: boolean;
  bots: StoredBot[];
  /**
   * Sessions Bastion started that never accepted a turn. The provider may keep nothing of them
   * (Codex writes no rollout), so one that cannot resume is replaced without losing anything.
   */
  unusedSessions?: string[];
}

export const DEFAULT_AGENT_MODEL: AgentModelId = "gpt-5.6-luna";
export const DEFAULT_REASONING_EFFORT: AgentReasoningEffort = "medium";
/** The title of a thread until its first message names it. */
export const NEW_THREAD_TITLE = "New thread";

/**
 * ~/OpenBot: the agents' workspaces (Bots), the standalone threads' workspaces (Threads), shared
 * files (Shared) and browser Downloads.
 */
export function workspaceRootFor(homePath: string): string {
  return join(homePath, "OpenBot");
}

export class BotStore {
  readonly #userDataPath: string;
  readonly #statePath: string;
  readonly #botsRoot: string;
  readonly #threadsRoot: string;
  readonly #sharedRoot: string;
  readonly #downloadsRoot: string;
  #state: StoredState = { version: 1, examplesInitialized: false, bots: [] };
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataPath: string, homePath: string) {
    const openbotRoot = workspaceRootFor(homePath);
    this.#userDataPath = userDataPath;
    this.#statePath = join(userDataPath, "bots.json");
    this.#botsRoot = join(openbotRoot, "Bots");
    this.#threadsRoot = join(openbotRoot, "Threads");
    this.#sharedRoot = join(openbotRoot, "Shared");
    this.#downloadsRoot = join(openbotRoot, "Downloads");
  }

  get userDataPath(): string {
    return this.#userDataPath;
  }

  /** ~/OpenBot/Threads: each standalone thread's workspace is a folder here. */
  get threadsRoot(): string {
    return this.#threadsRoot;
  }

  get sharedRoot(): string {
    return this.#sharedRoot;
  }

  get downloadsRoot(): string {
    return this.#downloadsRoot;
  }

  async initialize(): Promise<void> {
    await Promise.all([
      mkdir(this.#botsRoot, { recursive: true, mode: 0o700 }),
      mkdir(this.#threadsRoot, { recursive: true, mode: 0o700 }),
      mkdir(this.#sharedRoot, { recursive: true, mode: 0o700 }),
      mkdir(this.#downloadsRoot, { recursive: true, mode: 0o700 }),
      mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 }),
    ]);

    this.#state = await this.#readState();
    if (!this.#state.examplesInitialized) {
      this.#state.examplesInitialized = true;
    }
    await this.#persist();
  }

  list(): BotSummary[] {
    return this.#state.bots.map((bot) => ({ ...bot }));
  }

  /** Every agent: all records except standalone threads. */
  listAgents(): BotSummary[] {
    return this.#state.bots.filter((bot) => !isThread(bot)).map((bot) => ({ ...bot }));
  }

  find(id: string): BotSummary | undefined {
    const bot = this.#state.bots.find((candidate) => candidate.id === id);
    return bot ? { ...bot } : undefined;
  }

  async createBot(): Promise<BotSummary> {
    const record = this.#createRecord(`bot-${randomUUID()}`, "New agent", "New teammate");
    record.setup = { stage: "model", updatedAt: new Date().toISOString() };
    this.#state.bots.unshift(record);
    await mkdir(record.workspacePath, { recursive: true, mode: 0o700 });
    await this.#persist();
    return { ...record };
  }

  /**
   * Opens a standalone thread: no guided setup, no role, never accepts research. It is titled
   * "New thread" until its first message names it; its workspace is ~/OpenBot/Threads/<id>. With
   * `agentId` it follows that agent from the start, which is no change and adds no note.
   */
  async createThread(input: CreateThreadInput = {}): Promise<BotSummary> {
    const agent = input.agentId === undefined ? null : this.#requireThreadAgent(input.agentId);
    const id = `thread-${randomUUID()}`;
    const record: StoredBot = {
      ...this.#createRecord(id, NEW_THREAD_TITLE, ""),
      workspacePath: join(this.#threadsRoot, id),
      updatedAt: new Date().toISOString(),
      kind: "thread",
      titlePending: true,
      ...(agent ? { agentId: agent.id } : {}),
    };
    this.#state.bots.unshift(record);
    await mkdir(record.workspacePath, { recursive: true, mode: 0o700 });
    await this.#persist();
    return { ...record };
  }

  /**
   * Chooses the agent a thread follows, or none. `change` is given when the thread already has a
   * conversation: it records the change, whose note shows at `at`. The same choice changes nothing.
   */
  async setThreadAgent(
    threadId: string,
    agentId: string | null,
    change?: { at: string },
  ): Promise<BotSummary> {
    const thread = this.#requireBot(threadId);
    if (!isThread(thread)) throw new Error("Only a thread can follow an agent.");
    const next = agentId === null ? null : this.#requireThreadAgent(agentId);
    if ((thread.agentId ?? null) === agentId) return { ...thread };
    const previous = this.#state.bots.find((bot) => bot.id === thread.agentId);
    if (change) {
      addAgentChange(thread, { at: change.at, from: agentRef(previous), to: agentRef(next) });
    }
    if (next) thread.agentId = next.id;
    else delete thread.agentId;
    thread.updatedAt = new Date().toISOString();
    await this.#persist();
    return { ...thread };
  }

  /**
   * Turns a thread into an agent in one write: same id, session, folder, model and notes, now with
   * a name, role, prompt and avatar of its own. `change` is given when it already has a
   * conversation, whose note shows at `at`. A failed write leaves it a thread, with whatever else
   * changed meanwhile.
   */
  async convertThread(input: ConvertThreadInput, change?: { at: string }): Promise<BotSummary> {
    const thread = this.#requireBot(input.botId);
    if (!isThread(thread)) throw new Error("This is already an agent.");
    const name = requiredText(input.name, "Agent name", 80);
    const description = input.description.trim();
    const now = new Date().toISOString();
    const { kind: _kind, titlePending: _titlePending, agentId, ...kept } = thread;
    const agent: StoredBot = {
      ...kept,
      name,
      role: input.role.trim().slice(0, 120),
      description,
      avatarShape: input.avatarShape,
      avatarColor: input.avatarColor,
      acceptsResearch: false,
      updatedAt: now,
      ...(description === thread.description ? {} : { instructionsUpdatedAt: now }),
    };
    if (change) {
      const followed = this.#state.bots.find((bot) => bot.id === agentId);
      const to = { id: agent.id, name };
      addAgentChange(agent, { at: change.at, from: agentRef(followed), to, became: true });
    }
    this.#replaceBot(thread, agent);
    try {
      await this.#persist();
    } catch (error) {
      this.#undoConversion(agent, thread, now);
      // A write queued meanwhile may have saved the agent: the thread goes over it.
      await this.#persist().catch(() => undefined);
      throw error;
    }
    return { ...agent };
  }

  /** Gives the record back what its conversion changed, and only that. */
  #undoConversion(agent: StoredBot, thread: StoredBot, convertedAt: string): void {
    const { kind, titlePending, agentId, instructionsUpdatedAt, agentChanges } = thread;
    // The agent it followed may be gone by now.
    const followed = this.#state.bots.some((bot) => bot.id === agentId) ? agentId : undefined;
    const undone: StoredBot = {
      ...agent,
      name: thread.name,
      role: thread.role,
      description: thread.description,
      avatarShape: thread.avatarShape,
      avatarColor: thread.avatarColor,
      acceptsResearch: thread.acceptsResearch,
      updatedAt: agent.updatedAt === convertedAt ? thread.updatedAt : agent.updatedAt,
      instructionsUpdatedAt,
      ...(kind ? { kind } : {}),
      ...(titlePending ? { titlePending } : {}),
      ...(followed ? { agentId: followed } : {}),
    };
    if (agentChanges) undone.agentChanges = agentChanges;
    else delete undone.agentChanges;
    this.#replaceBot(agent, undone);
  }

  #replaceBot(current: StoredBot, next: StoredBot): void {
    this.#state.bots = this.#state.bots.map((bot) => (bot === current ? next : bot));
  }

  /**
   * Records which instructions the current Codex session holds in its history, by digest; null
   * when it may hold none (its history was compacted).
   */
  async setSessionInstructions(id: string, digest: string | null): Promise<void> {
    const bot = this.#requireBot(id);
    if ((bot.sessionInstructions ?? null) === digest) return;
    if (digest === null) delete bot.sessionInstructions;
    else bot.sessionInstructions = digest;
    await this.#persist();
  }

  async updateBot(input: UpdateBotInput): Promise<BotSummary> {
    const bot = this.#requireBot(input.botId);
    if (isThread(bot)) {
      // A thread has a title and a prompt, not an agent's identity.
      if (input.role !== undefined) throw new Error("A thread has no role.");
      if (input.avatarShape !== undefined || input.avatarColor !== undefined) {
        throw new Error("A thread has no avatar.");
      }
      if (input.acceptsResearch === true) throw new Error("A thread does not accept research.");
    }
    if (input.name !== undefined) {
      bot.name = requiredText(input.name, isThread(bot) ? "Thread title" : "Agent name", 80);
      // A title given by the person (or the first message) is final.
      delete bot.titlePending;
    }
    if (input.role !== undefined) bot.role = input.role.trim().slice(0, 120);
    if (input.description !== undefined) {
      const description = input.description.trim().slice(0, AGENT_INSTRUCTIONS_MAX_LENGTH);
      if (description !== bot.description) {
        const now = new Date().toISOString();
        bot.description = description;
        bot.instructionsUpdatedAt = now;
        // Writing the prompt while creating the agent (guided setup, or before its first
        // conversation) is not a later change, so it adds no "Instructions updated" line. Neither
        // does a thread's own prompt while it follows an agent: that prompt is not in use.
        if (bot.setup === undefined && bot.threadId !== null && bot.agentId === undefined) {
          addInstructionUpdate(bot, now);
        }
        // The threads that follow this agent follow its new prompt too.
        for (const thread of this.#state.bots) {
          if (thread.agentId === bot.id && thread.threadId !== null) {
            addInstructionUpdate(thread, now);
          }
        }
      }
    }
    if (input.notifications !== undefined) bot.notifications = input.notifications;
    if (input.fallbackModel !== undefined && input.fallbackModel !== null) {
      if (!isAgentModel(input.fallbackModel)) throw new Error("Invalid fallback model.");
      if (input.fallbackModel === (input.model ?? bot.model)) {
        throw new Error("The fallback model must differ from the agent's model.");
      }
    }
    if (input.model !== undefined) {
      // A thread is the provider's native session: another provider cannot continue it. Each
      // provider keeps its own, so switching back resumes the one it had.
      const from = providerOfModel(bot.model);
      const to = providerOfModel(input.model);
      if (to !== from) {
        const threads = { ...(bot.providerThreads ?? {}) };
        if (bot.threadId) threads[from] = bot.threadId;
        bot.threadId = threads[to] ?? null;
        bot.providerThreads = threads;
        delete bot.sessionInstructions;
        // What each provider has seen moves only when a transcript reaches it: a provider left
        // before its first message after a switch still gets that transcript when it returns.
      }
      // Switching to the fallback keeps the person's pair: the model it left becomes the fallback.
      if (input.model === bot.fallbackModel) bot.fallbackModel = bot.model;
      bot.model = input.model;
    }
    if (input.fallbackModel !== undefined) bot.fallbackModel = input.fallbackModel;
    if (input.reasoningEffort !== undefined) bot.reasoningEffort = input.reasoningEffort;
    if (input.avatarShape !== undefined) bot.avatarShape = input.avatarShape;
    if (input.avatarColor !== undefined) bot.avatarColor = input.avatarColor;
    if (input.acceptsResearch !== undefined) bot.acceptsResearch = input.acceptsResearch;
    bot.updatedAt = new Date().toISOString();
    await this.#persist();
    return { ...bot };
  }

  /**
   * Saves progress of the guided creation so closing the app resumes it. The name and the title
   * (from the purpose line) are applied as soon as they are given. Reaching `review` without a
   * proposal fills it with the deterministic template; the prompt itself is not saved here.
   */
  async saveSetupStep(input: SaveAgentSetupStepInput): Promise<BotSummary> {
    const bot = this.#requireBot(input.botId);
    const current = bot.setup;
    if (!current) throw new Error("This agent is already set up.");
    const setup = { ...current };
    const now = new Date().toISOString();
    if (input.name !== undefined || input.purpose !== undefined) {
      if (input.name !== undefined) {
        setup.name = requiredText(input.name, "Agent name", AGENT_NAME_MAX_LENGTH);
        bot.name = setup.name;
      }
      if (input.purpose !== undefined) {
        setup.purpose = requiredText(input.purpose, "Purpose", AGENT_PURPOSE_MAX_LENGTH);
        bot.role = roleFromPurpose(setup.purpose);
      }
      // A new identity makes any earlier questions and proposal stale.
      delete setup.questions;
      delete setup.answers;
      delete setup.proposal;
      delete setup.proposalFallback;
    }
    if (input.useTemplate) {
      // "Write it myself": drop the questions and any drafted proposal, start from the template.
      delete setup.questions;
      delete setup.answers;
      delete setup.proposal;
      delete setup.proposalFallback;
    }
    if (input.stage !== "model" && (!setup.name || !setup.purpose)) {
      throw new Error("Give the agent a name and a purpose first.");
    }
    if (input.answers !== undefined) {
      // Only answers to the questions actually asked are kept.
      const asked = new Set((setup.questions ?? []).map((question) => question.id));
      setup.answers = Object.fromEntries(
        Object.entries(input.answers).filter(([id]) => asked.has(id)),
      );
    }
    if (input.stage === "review" && setup.proposal === undefined) {
      setup.proposal = templatePrompt({
        name: setup.name ?? bot.name,
        purpose: setup.purpose ?? bot.role,
        questions: setup.questions,
        answers: setup.answers,
      });
    }
    setup.stage = input.stage;
    setup.updatedAt = now;
    bot.setup = setup;
    bot.updatedAt = now;
    await this.#persist();
    return { ...bot };
  }

  /**
   * Stores what the model drafted while creating the agent, so closing the app resumes it: the
   * questions (stage `questions`) or the proposal (stage `review`). It applies only while the
   * creation is still at the questions stage with the same identity the draft was made for;
   * (and, for a proposal, the same answers); otherwise the person moved on and the draft is dropped.
   */
  async saveSetupDraft(
    botId: string,
    expected: { name: string; purpose: string; answers?: Record<string, string[]> },
    draft: { questions: AgentPromptQuestion[] } | { proposal: string; fallback: boolean },
  ): Promise<BotSummary> {
    const bot = this.#requireBot(botId);
    const current = bot.setup;
    if (
      current?.stage !== "questions" ||
      current.name !== expected.name ||
      current.purpose !== expected.purpose ||
      (expected.answers !== undefined && !sameAnswers(current.answers ?? {}, expected.answers))
    ) {
      return { ...bot };
    }
    const setup = { ...current };
    const now = new Date().toISOString();
    if ("questions" in draft) {
      setup.questions = draft.questions;
      delete setup.answers;
      delete setup.proposal;
      delete setup.proposalFallback;
    } else {
      setup.proposal = draft.proposal.trim().slice(0, AGENT_INSTRUCTIONS_MAX_LENGTH);
      if (draft.fallback) setup.proposalFallback = true;
      else delete setup.proposalFallback;
      setup.stage = "review";
    }
    setup.updatedAt = now;
    bot.setup = setup;
    bot.updatedAt = now;
    await this.#persist();
    return { ...bot };
  }

  /**
   * Saves the reviewed prompt as the agent's initial prompt and ends the guided creation. Writing
   * the first prompt is not a later change, so it adds no "Instructions updated" line.
   */
  async confirmSetup(input: ConfirmAgentSetupInput): Promise<BotSummary> {
    const bot = this.#requireBot(input.botId);
    if (!bot.setup) throw new Error("This agent is already set up.");
    if (!bot.setup.name || !bot.setup.purpose) {
      throw new Error("Give the agent a name and a purpose first.");
    }
    const now = new Date().toISOString();
    bot.description = requiredText(input.prompt, "Prompt", AGENT_INSTRUCTIONS_MAX_LENGTH);
    bot.instructionsUpdatedAt = now;
    delete bot.setup;
    bot.updatedAt = now;
    await this.#persist();
    return { ...bot };
  }

  /**
   * Removes an agent or a thread. In the same write, the threads that followed the agent stop
   * following it, with a note, and keep everything else. Returns the ids of those threads.
   */
  async deleteBot(id: string): Promise<string[]> {
    const bot = this.#requireBot(id);
    this.#state.bots = this.#state.bots.filter((candidate) => candidate.id !== id);
    this.#forgetUnusedSessions([bot.threadId, ...Object.values(bot.providerThreads ?? {})]);
    const followers = this.#state.bots.filter((candidate) => candidate.agentId === id);
    const at = new Date().toISOString();
    for (const thread of followers) {
      addAgentChange(thread, { at, from: agentRef(bot), to: null, deleted: true });
      delete thread.agentId;
    }
    await this.#persist();
    return followers.map((thread) => thread.id);
  }

  async getOrCreate(id: string, name?: string, role?: string): Promise<BotSummary> {
    validateBotId(id);
    const existing = this.#state.bots.find((bot) => bot.id === id);
    if (existing) {
      await mkdir(existing.workspacePath, { recursive: true, mode: 0o700 });
      return { ...existing };
    }

    const record = this.#createRecord(id, name ?? titleFromId(id), role ?? "Local teammate");
    this.#state.bots.push(record);
    await mkdir(record.workspacePath, { recursive: true, mode: 0o700 });
    await this.#persist();
    return { ...record };
  }

  /**
   * `unused`: the session was just started, see `isUnusedSession`. `memoryTools`, `notebookTools`:
   * it was started with the memory or the notebook tools, which is kept with it.
   */
  async setThreadId(
    id: string,
    threadId: string,
    { unused = false, memoryTools = false, notebookTools = false } = {},
  ): Promise<void> {
    const bot = this.#requireBot(id);
    if (unused) this.#state.unusedSessions = [...(this.#state.unusedSessions ?? []), threadId];
    bot.threadId = threadId;
    // Every session Bastion starts has openbot.send_message, also a thread's.
    if (providerOfModel(bot.model) === "codex") bot.codexMessagingSession = threadId;
    bot.providerThreads = {
      ...(bot.providerThreads ?? {}),
      [providerOfModel(bot.model)]: threadId,
    };
    for (const [field, tools] of [
      ["memoryToolThreads", memoryTools],
      ["notebookToolThreads", notebookTools],
    ] as const) {
      const started = (bot[field] ?? []).filter((known) => known !== threadId);
      keepToolThreads(bot, field, tools ? [...started, threadId] : started);
    }
    bot.updatedAt = new Date().toISOString();
    await this.#persist();
  }

  /** Whether Bastion started this session and it is known to have never accepted a turn. */
  isUnusedSession(threadId: string): boolean {
    return this.#state.unusedSessions?.includes(threadId) === true;
  }

  async markSessionUsed(threadId: string): Promise<void> {
    if (!this.isUnusedSession(threadId)) return;
    this.#forgetUnusedSessions([threadId]);
    await this.#persist();
  }

  #forgetUnusedSessions(threadIds: Array<string | null>): void {
    const rest = this.#state.unusedSessions?.filter((threadId) => !threadIds.includes(threadId));
    if (rest?.length) this.#state.unusedSessions = rest;
    else delete this.#state.unusedSessions;
  }

  /**
   * Forgets the current provider's session, which could not be resumed: the next turn starts a
   * new one. That provider then has seen nothing of the conversation.
   */
  async clearThreadId(id: string): Promise<BotSummary> {
    const bot = this.#requireBot(id);
    const provider = providerOfModel(bot.model);
    this.#forgetUnusedSessions([bot.threadId]);
    bot.threadId = null;
    delete bot.sessionInstructions;
    if (bot.providerThreads) {
      const threads = { ...bot.providerThreads };
      delete threads[provider];
      bot.providerThreads = threads;
    }
    keepToolThreads(bot, "memoryToolThreads", bot.memoryToolThreads);
    keepToolThreads(bot, "notebookToolThreads", bot.notebookToolThreads);
    markFresh(bot, provider);
    await this.#persist();
    return { ...bot };
  }

  /**
   * The provider replaced the agent's session under the id it already had: like a new one, it has
   * seen nothing of the conversation.
   */
  async markFreshSession(id: string, provider: AgentProviderId): Promise<void> {
    markFresh(this.#requireBot(id), provider);
    await this.#persist();
  }

  /** The provider's new session got its first message: from now on it has its own history. */
  async clearFreshSession(id: string, provider: AgentProviderId): Promise<void> {
    const bot = this.#requireBot(id);
    if (!bot.providerFreshSessions?.includes(provider)) return;
    const rest = bot.providerFreshSessions.filter((candidate) => candidate !== provider);
    if (rest.length) bot.providerFreshSessions = rest;
    else delete bot.providerFreshSessions;
    await this.#persist();
  }

  /**
   * Corrects how many messages the latest provider change's transcript left out, once it is sent.
   * Returns whether the count changed.
   */
  async setLatestBreakOmitted(id: string, omittedCount: number): Promise<boolean> {
    const bot = this.#requireBot(id);
    const last = bot.conversationBreaks?.at(-1);
    if (!last || (last.omittedCount ?? 0) === omittedCount) return false;
    const updated = { ...last };
    if (omittedCount > 0) updated.omittedCount = omittedCount;
    else delete updated.omittedCount;
    bot.conversationBreaks = [...(bot.conversationBreaks ?? []).slice(0, -1), updated];
    await this.#persist();
    return true;
  }

  /** Records that a provider has seen this agent's conversation up to `at`. */
  async setProviderSeenUntil(id: string, provider: AgentProviderId, at: string): Promise<void> {
    const bot = this.#requireBot(id);
    bot.providerSeenUntil = { ...(bot.providerSeenUntil ?? {}), [provider]: at };
    await this.#persist();
  }

  /** Records a provider change of this agent; its conversation shows a note there. */
  async addConversationBreak(
    id: string,
    conversationBreak: ConversationBreak,
  ): Promise<BotSummary> {
    const bot = this.#requireBot(id);
    const breaks = bot.conversationBreaks ?? [];
    // Each note is named by its time: two switches within a millisecond still get two notes.
    const last = breaks.at(-1);
    const at =
      last && Date.parse(conversationBreak.at) <= Date.parse(last.at)
        ? new Date(Date.parse(last.at) + 1).toISOString()
        : conversationBreak.at;
    bot.conversationBreaks = [
      ...breaks,
      { ...conversationBreak, at, carriedDeliveryIds: [...conversationBreak.carriedDeliveryIds] },
    ].slice(-CONVERSATION_BREAKS_MAX);
    await this.#persist();
    return { ...bot };
  }

  async updatePreview(id: string, preview: string): Promise<void> {
    const bot = this.#requireBot(id);
    bot.preview = preview.slice(0, 180);
    bot.updatedAt = new Date().toISOString();
    await this.#persist();
  }

  async #readState(): Promise<StoredState> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#statePath, "utf8"));
      if (
        !isRecord(parsed) ||
        parsed.version !== BOT_STATE_VERSION ||
        typeof parsed.examplesInitialized !== "boolean" ||
        !Array.isArray(parsed.bots) ||
        !parsed.bots.every(isStoredBot)
      ) {
        throw new Error(
          "Agent state is corrupt or from a newer Bastion version; refusing to overwrite it.",
        );
      }

      const bots = parsed.bots.map(migrateStoredBot);
      if (new Set(bots.map((bot) => bot.id)).size !== bots.length) {
        throw new Error("Agent state contains duplicate bot ids; refusing to overwrite it.");
      }
      // A thread whose agent is gone, or cannot be followed, is a standalone thread.
      const agents = new Set(bots.filter(canBeFollowed).map((bot) => bot.id));
      for (const bot of bots) {
        if (bot.agentId !== undefined && !agents.has(bot.agentId)) delete bot.agentId;
      }
      const unusedSessions = Array.isArray(parsed.unusedSessions)
        ? parsed.unusedSessions.filter((value): value is string => typeof value === "string")
        : [];
      return {
        version: 1,
        examplesInitialized: parsed.examplesInitialized,
        bots,
        ...(unusedSessions.length ? { unusedSessions } : {}),
      };
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") {
        return { version: 1, examplesInitialized: false, bots: [] };
      }
      throw error;
    }
  }

  /** Resolves once every write queued so far has finished, whether it succeeded or not. */
  async flush(): Promise<void> {
    await this.#writeQueue.catch(() => undefined);
  }

  async #persist(): Promise<void> {
    const serialized = `${JSON.stringify(this.#state, null, 2)}\n`;
    const temporaryPath = `${this.#statePath}.${process.pid}.${randomUUID()}.tmp`;

    this.#writeQueue = this.#writeQueue
      .catch(() => undefined)
      .then(async () => {
        await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
        await rename(temporaryPath, this.#statePath);
      });
    await this.#writeQueue;
  }

  #createRecord(id: string, name: string, role: string, description = ""): StoredBot {
    validateBotId(id);
    return {
      id,
      name,
      role,
      description,
      notifications: true,
      model: DEFAULT_AGENT_MODEL,
      reasoningEffort: DEFAULT_REASONING_EFFORT,
      threadId: null,
      workspacePath: join(this.#botsRoot, id),
      preview: "No messages yet",
      updatedAt: null,
      avatarShape: defaultAvatarShape(id),
      avatarColor: "auto",
      acceptsResearch: false,
      fallbackModel: null,
    };
  }

  #requireBot(id: string): StoredBot {
    const bot = this.#state.bots.find((candidate) => candidate.id === id);
    if (!bot) throw new Error(`Unknown bot: ${id}`);
    return bot;
  }

  /** The agent a thread may follow: an existing agent whose creation has ended. */
  #requireThreadAgent(id: string): StoredBot {
    const agent = this.#state.bots.find((candidate) => candidate.id === id);
    if (!agent || isThread(agent)) throw new Error(`Unknown agent: ${id}`);
    if (!canBeFollowed(agent)) throw new Error("Finish creating this agent first.");
    return agent;
  }
}

function canBeFollowed(bot: StoredBot): boolean {
  return !isThread(bot) && bot.setup === undefined;
}

function agentRef(bot: StoredBot | null | undefined): ThreadAgentRef | null {
  return bot ? { id: bot.id, name: bot.name } : null;
}

/** Each note is named by its time, so a change is always later than the thread's last one. */
function addAgentChange(thread: StoredBot, change: ThreadAgentChange): void {
  const changes = thread.agentChanges ?? [];
  const last = changes.at(-1);
  const at =
    last && Date.parse(change.at) <= Date.parse(last.at)
      ? new Date(Date.parse(last.at) + 1).toISOString()
      : change.at;
  thread.agentChanges = [...changes, { ...change, at }].slice(-AGENT_CHANGES_MAX);
}

function addInstructionUpdate(bot: StoredBot, at: string): void {
  bot.instructionUpdates = [...(bot.instructionUpdates ?? []), at].slice(
    -AGENT_INSTRUCTION_UPDATES_MAX,
  );
}

function requiredText(value: string, label: string, maxLength: number): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  return trimmed.slice(0, maxLength);
}

function validateBotId(id: string): void {
  if (!isValidBotId(id)) {
    throw new Error("Invalid bot id.");
  }
}

function isValidBotId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) && basename(id) === id;
}

function titleFromId(id: string): string {
  return id
    .split("-")
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function isStoredBot(value: unknown): value is StoredBot {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    isValidBotId(value.id) &&
    typeof value.name === "string" &&
    typeof value.role === "string" &&
    typeof value.description === "string" &&
    typeof value.notifications === "boolean" &&
    isAgentModel(value.model) &&
    isReasoningEffort(value.reasoningEffort) &&
    (typeof value.threadId === "string" || value.threadId === null) &&
    typeof value.workspacePath === "string" &&
    typeof value.preview === "string" &&
    (typeof value.updatedAt === "string" || value.updatedAt === null) &&
    normalizeAvatarShape(value.avatarShape) !== null &&
    isAvatarColor(value.avatarColor) &&
    (value.acceptsResearch === undefined || typeof value.acceptsResearch === "boolean") &&
    (value.kind === undefined || value.kind === "thread")
  );
}

/**
 * Reads agents saved before the Bastion avatars: legacy shapes map to their Bastion shape. The
 * stored color is never rewritten; only new agents start with `auto`. Agents saved before
 * delegated research do not accept research. A fallback model this build does not know, or one
 * equal to the agent's model, reads as none, so a newer build's choice never blocks loading.
 */
function migrateStoredBot(bot: StoredBot): StoredBot {
  const storedShape: unknown = bot.avatarShape;
  const storedFallback: unknown = bot.fallbackModel;
  const legacy = bot as StoredBot & { conversationBreak?: unknown };
  const storedBreak: unknown = legacy.conversationBreak;
  const storedBreaks: unknown = bot.conversationBreaks;
  const migrated: StoredBot & { conversationBreak?: unknown } = {
    ...bot,
    avatarShape: normalizeAvatarShape(storedShape) ?? DEFAULT_AVATAR_SHAPE,
    acceptsResearch: bot.acceptsResearch === true,
    fallbackModel:
      isAgentModel(storedFallback) && storedFallback !== bot.model ? storedFallback : null,
  };
  // Builds before per-provider sessions kept only the latest change, in `conversationBreak`. A
  // break this build cannot read is dropped: only its note goes.
  delete migrated.conversationBreak;
  const breaks = Array.isArray(storedBreaks)
    ? storedBreaks.filter(isConversationBreak)
    : isConversationBreak(storedBreak)
      ? [storedBreak]
      : [];
  if (breaks.length) migrated.conversationBreaks = breaks.slice(-CONVERSATION_BREAKS_MAX);
  else delete migrated.conversationBreaks;
  const threads = providerRecord(bot.providerThreads, (value) => value.length > 0);
  // Agents saved before per-provider sessions: the current thread is the current provider's.
  if (bot.threadId && threads[providerOfModel(bot.model)] === undefined) {
    threads[providerOfModel(bot.model)] = bot.threadId;
  }
  if (Object.keys(threads).length) migrated.providerThreads = threads;
  else delete migrated.providerThreads;
  keepToolThreads(migrated, "memoryToolThreads", bot.memoryToolThreads);
  keepToolThreads(migrated, "notebookToolThreads", bot.notebookToolThreads);
  const seen = providerRecord(bot.providerSeenUntil, (value) => !Number.isNaN(Date.parse(value)));
  if (Object.keys(seen).length) migrated.providerSeenUntil = seen;
  else delete migrated.providerSeenUntil;
  const storedFresh: unknown = bot.providerFreshSessions;
  const fresh = Array.isArray(storedFresh)
    ? AGENT_PROVIDER_IDS.filter((provider) => storedFresh.includes(provider))
    : [];
  if (fresh.length) migrated.providerFreshSessions = fresh;
  else delete migrated.providerFreshSessions;
  // Fields added after version 1 are optional: a malformed value is dropped, never fatal.
  const updatedAt: unknown = bot.instructionsUpdatedAt;
  if (updatedAt !== undefined && updatedAt !== null && typeof updatedAt !== "string") {
    delete migrated.instructionsUpdatedAt;
  }
  const updates: unknown = bot.instructionUpdates;
  if (updates !== undefined) {
    if (Array.isArray(updates)) {
      migrated.instructionUpdates = updates
        .filter((value): value is string => typeof value === "string")
        .slice(-AGENT_INSTRUCTION_UPDATES_MAX);
    } else {
      delete migrated.instructionUpdates;
    }
  }
  if (bot.setup !== undefined && !isSetupDraft(bot.setup)) delete migrated.setup;
  // Only a thread can wait for its title, and only with `true`.
  if (bot.titlePending !== true || !isThread(bot)) delete migrated.titlePending;
  // Only a thread follows an agent; readState then drops an agent that does not exist.
  const storedAgentId: unknown = bot.agentId;
  if (typeof storedAgentId !== "string" || !isThread(bot)) delete migrated.agentId;
  const storedChanges: unknown = bot.agentChanges;
  const changes = Array.isArray(storedChanges) ? storedChanges.filter(isThreadAgentChange) : [];
  // An agent has changes only when it was a thread before.
  const hasChanges = isThread(bot) ? changes.length > 0 : changes.some((change) => change.became);
  if (hasChanges) migrated.agentChanges = changes.slice(-AGENT_CHANGES_MAX);
  else delete migrated.agentChanges;
  if (typeof bot.sessionInstructions !== "string") delete migrated.sessionInstructions;
  if (typeof bot.codexMessagingSession !== "string") delete migrated.codexMessagingSession;
  return migrated;
}

/** The provider's session has seen nothing, not even what was said on it: kept across restarts. */
function markFresh(bot: StoredBot, provider: AgentProviderId): void {
  if (bot.providerSeenUntil) {
    const seen = { ...bot.providerSeenUntil };
    delete seen[provider];
    bot.providerSeenUntil = seen;
  }
  if (!bot.providerFreshSessions?.includes(provider)) {
    bot.providerFreshSessions = [...(bot.providerFreshSessions ?? []), provider];
  }
}

/** Keeps which of the agent's sessions were started with these tools; one it left is dropped. */
function keepToolThreads(
  bot: StoredBot,
  field: "memoryToolThreads" | "notebookToolThreads",
  started: unknown,
): void {
  const sessions = new Set(Object.values(bot.providerThreads ?? {}));
  const kept = Array.isArray(started) ? started.filter((id) => sessions.has(id)) : [];
  if (kept.length) bot[field] = [...new Set<string>(kept)];
  else delete bot[field];
}

function isThreadAgentChange(value: unknown): value is ThreadAgentChange {
  return (
    isRecord(value) &&
    typeof value.at === "string" &&
    !Number.isNaN(Date.parse(value.at)) &&
    isThreadAgentRef(value.from) &&
    isThreadAgentRef(value.to) &&
    (value.from !== null || value.to !== null) &&
    (value.deleted === undefined || value.deleted === true) &&
    (value.became === undefined || value.became === true)
  );
}

function isThreadAgentRef(value: unknown): value is ThreadAgentRef | null {
  return (
    value === null ||
    (isRecord(value) && typeof value.id === "string" && typeof value.name === "string")
  );
}

function isConversationBreak(value: unknown): value is ConversationBreak {
  return (
    isRecord(value) &&
    typeof value.at === "string" &&
    !Number.isNaN(Date.parse(value.at)) &&
    isAgentModel(value.fromModel) &&
    isAgentModel(value.toModel) &&
    Array.isArray(value.carriedDeliveryIds) &&
    value.carriedDeliveryIds.every((id) => typeof id === "string") &&
    (value.omittedCount === undefined ||
      (typeof value.omittedCount === "number" &&
        Number.isInteger(value.omittedCount) &&
        value.omittedCount >= 0))
  );
}

/** The string values a stored per-provider record holds for known providers; others are dropped. */
function providerRecord(
  value: unknown,
  valid: (value: string) => boolean,
): Partial<Record<AgentProviderId, string>> {
  const record: Partial<Record<AgentProviderId, string>> = {};
  if (!isRecord(value)) return record;
  for (const provider of AGENT_PROVIDER_IDS) {
    const entry = value[provider];
    if (typeof entry === "string" && valid(entry)) record[provider] = entry;
  }
  return record;
}

function isSetupDraft(value: unknown): value is AgentSetupDraft {
  return (
    isRecord(value) &&
    typeof value.stage === "string" &&
    AGENT_SETUP_STAGES.includes(value.stage as AgentSetupDraft["stage"]) &&
    typeof value.updatedAt === "string" &&
    (value.name === undefined || typeof value.name === "string") &&
    (value.purpose === undefined || typeof value.purpose === "string") &&
    (value.proposal === undefined || typeof value.proposal === "string") &&
    (value.proposalFallback === undefined || typeof value.proposalFallback === "boolean") &&
    (value.questions === undefined ||
      (Array.isArray(value.questions) && value.questions.every(isSetupQuestion))) &&
    (value.answers === undefined ||
      (isRecord(value.answers) &&
        Object.values(value.answers).every(
          (answer) => Array.isArray(answer) && answer.every((item) => typeof item === "string"),
        )))
  );
}

function isSetupQuestion(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.header === "string" &&
    typeof value.question === "string" &&
    typeof value.isSecret === "boolean" &&
    (value.multiSelect === undefined || typeof value.multiSelect === "boolean") &&
    (value.options === null || Array.isArray(value.options))
  );
}

function avatarIndex(id: string): number {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash;
}

function defaultAvatarShape(id: string): BotAvatarShape {
  return BOT_AVATAR_SHAPES[avatarIndex(id) % BOT_AVATAR_SHAPES.length] ?? DEFAULT_AVATAR_SHAPE;
}

/** True when two sets of setup answers hold the same values for the same questions. */
export function sameAnswers(a: Record<string, string[]>, b: Record<string, string[]>): boolean {
  return answersKey(a) === answersKey(b);
}

/** A stable text for a set of setup answers, independent of key order. */
export function answersKey(answers: Record<string, string[]>): string {
  return JSON.stringify(
    Object.keys(answers)
      .sort()
      .map((id) => [id, answers[id]]),
  );
}
