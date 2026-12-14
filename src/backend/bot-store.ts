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
  AGENT_INSTRUCTION_UPDATES_MAX,
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  AGENT_SETUP_STAGES,
  type AgentModelId,
  type AgentPromptQuestion,
  type AgentReasoningEffort,
  type AgentSetupDraft,
  BOT_AVATAR_SHAPES,
  type BotAvatarShape,
  type BotSummary,
  type ConfirmAgentSetupInput,
  type ConversationBreak,
  DEFAULT_AVATAR_SHAPE,
  isAgentModel,
  isAvatarColor,
  isReasoningEffort,
  normalizeAvatarShape,
  type SaveAgentSetupStepInput,
  type UpdateBotInput,
} from "../shared/ipc";
import { providerOfModel } from "../shared/providers";
import { isRecord } from "./protocol";

type StoredBot = BotSummary;

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const BOT_STATE_VERSION = 1;

interface StoredState {
  version: typeof BOT_STATE_VERSION;
  examplesInitialized: boolean;
  bots: StoredBot[];
}

export const DEFAULT_AGENT_MODEL: AgentModelId = "gpt-5.6-luna";
export const DEFAULT_REASONING_EFFORT: AgentReasoningEffort = "medium";

/** ~/OpenBot: the agents' workspaces (Bots), shared files (Shared) and browser Downloads. */
export function workspaceRootFor(homePath: string): string {
  return join(homePath, "OpenBot");
}

export class BotStore {
  readonly #userDataPath: string;
  readonly #statePath: string;
  readonly #botsRoot: string;
  readonly #sharedRoot: string;
  readonly #downloadsRoot: string;
  #state: StoredState = { version: 1, examplesInitialized: false, bots: [] };
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataPath: string, homePath: string) {
    const openbotRoot = workspaceRootFor(homePath);
    this.#userDataPath = userDataPath;
    this.#statePath = join(userDataPath, "bots.json");
    this.#botsRoot = join(openbotRoot, "Bots");
    this.#sharedRoot = join(openbotRoot, "Shared");
    this.#downloadsRoot = join(openbotRoot, "Downloads");
  }

  get userDataPath(): string {
    return this.#userDataPath;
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

  async updateBot(input: UpdateBotInput): Promise<BotSummary> {
    const bot = this.#requireBot(input.botId);
    if (input.name !== undefined) bot.name = requiredText(input.name, "Agent name", 80);
    if (input.role !== undefined) bot.role = input.role.trim().slice(0, 120);
    if (input.description !== undefined) {
      const description = input.description.trim().slice(0, AGENT_INSTRUCTIONS_MAX_LENGTH);
      if (description !== bot.description) {
        const now = new Date().toISOString();
        bot.description = description;
        bot.instructionsUpdatedAt = now;
        // Writing the prompt while creating the agent (guided setup, or before its first
        // conversation) is not a later change, so it adds no "Instructions updated" line.
        if (bot.setup === undefined && bot.threadId !== null) {
          bot.instructionUpdates = [...(bot.instructionUpdates ?? []), now].slice(
            -AGENT_INSTRUCTION_UPDATES_MAX,
          );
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
      // A thread is the provider's native session: another provider cannot continue it.
      if (providerOfModel(input.model) !== providerOfModel(bot.model)) {
        // A new provider starts a new conversation: the update lines of the old one go with it.
        bot.threadId = null;
        delete bot.instructionUpdates;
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

  async deleteBot(id: string): Promise<BotSummary> {
    const bot = this.#requireBot(id);
    this.#state.bots = this.#state.bots.filter((candidate) => candidate.id !== id);
    await this.#persist();
    return { ...bot };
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

  async setThreadId(id: string, threadId: string): Promise<void> {
    const bot = this.#requireBot(id);
    bot.threadId = threadId;
    bot.updatedAt = new Date().toISOString();
    await this.#persist();
  }

  /** Records where a provider change started a new conversation for this agent. */
  async setConversationBreak(
    id: string,
    conversationBreak: ConversationBreak,
  ): Promise<BotSummary> {
    const bot = this.#requireBot(id);
    bot.conversationBreak = {
      ...conversationBreak,
      carriedDeliveryIds: [...conversationBreak.carriedDeliveryIds],
    };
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
      return { version: 1, examplesInitialized: parsed.examplesInitialized, bots };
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
    (value.acceptsResearch === undefined || typeof value.acceptsResearch === "boolean")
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
  const storedBreak: unknown = bot.conversationBreak;
  const migrated: StoredBot = {
    ...bot,
    avatarShape: normalizeAvatarShape(storedShape) ?? DEFAULT_AVATAR_SHAPE,
    acceptsResearch: bot.acceptsResearch === true,
    fallbackModel:
      isAgentModel(storedFallback) && storedFallback !== bot.model ? storedFallback : null,
  };
  // A break this build cannot read is dropped: the conversation then shows all of its messages.
  if (!isConversationBreak(storedBreak)) delete migrated.conversationBreak;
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
  return migrated;
}

function isConversationBreak(value: unknown): value is ConversationBreak {
  return (
    isRecord(value) &&
    typeof value.at === "string" &&
    !Number.isNaN(Date.parse(value.at)) &&
    isAgentModel(value.fromModel) &&
    isAgentModel(value.toModel) &&
    Array.isArray(value.carriedDeliveryIds) &&
    value.carriedDeliveryIds.every((id) => typeof id === "string")
  );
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
