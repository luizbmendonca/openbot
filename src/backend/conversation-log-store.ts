import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentProviderId } from "../shared/ipc";
import { AGENT_PROVIDER_IDS } from "../shared/providers";
import {
  isClaudeCompactionOutput,
  isClaudeCompactionSummary,
  isClaudeSessionMarker,
  replyHolds,
} from "./claude-session-markers";
import { isRecord } from "./protocol";

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const CONVERSATION_LOG_STATE_VERSION = 1;
/** How many messages each agent's log keeps; the oldest go first. */
export const CONVERSATION_LOG_MAX_ENTRIES = 2_000;
/** How many characters of text each agent's log keeps in all; the oldest messages go first. */
export const CONVERSATION_LOG_MAX_CHARS = 4_000_000;
/** How many message ids each agent's log remembers it must not keep. */
const EXCLUDED_IDS_MAX = 200;

/**
 * One message of an agent's conversation, as it was said: what the person wrote, what the agent
 * answered or sent another agent, and what other agents sent it. Never tool steps or notices.
 */
export interface ConversationLogEntry {
  id: string;
  author: "user" | "assistant" | "agent";
  /**
   * Who sent an `agent` message: the other agent's name when it was captured. For an `assistant`
   * message of a thread that changed agents: who answered that turn.
   */
  authorName?: string;
  senderBotId?: string;
  turnId?: string;
  text: string;
  createdAt: string;
  /** When Bastion first logged it. A provider has seen what was logged before its seen time. */
  loggedAt: string;
  attachmentNames?: string[];
  /** The provider the agent was on when the message was said. Never changes once logged. */
  provider: AgentProviderId;
}

export type ConversationLogInput = Omit<ConversationLogEntry, "loggedAt">;

interface BotLog {
  entries: ConversationLogEntry[];
  /** Messages that must not be logged again, such as a cut-off message sent again elsewhere. */
  excludedIds: string[];
  /**
   * The newest creation time of a message the caps dropped. A message created then or earlier
   * that is not in the log is one of those: it is never logged again.
   */
  trimmedUntil?: string;
}

interface StoredState {
  version: typeof CONVERSATION_LOG_STATE_VERSION;
  bots: Record<string, BotLog>;
}

/**
 * Keeps each agent's conversation text in userData/conversation-log.json, so it stays visible and
 * can go to another provider after a model change, also after a restart.
 */
export class ConversationLogStore {
  readonly #statePath: string;
  #state: StoredState = { version: CONVERSATION_LOG_STATE_VERSION, bots: {} };
  /** Until the file is read, nothing is written: it would replace everything it holds. */
  #loaded = false;
  readonly #excludedBeforeLoad: Array<{ botId: string; id: string }> = [];
  readonly #deletedBeforeLoad = new Set<string>();
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataPath: string) {
    this.#statePath = join(userDataPath, "conversation-log.json");
  }

  async initialize(): Promise<void> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    this.#state = await this.#readState();
    this.#loaded = true;
    for (const { botId, id } of this.#excludedBeforeLoad.splice(0)) this.exclude(botId, id);
    if (this.#deletedBeforeLoad.size === 0) return;
    for (const botId of this.#deletedBeforeLoad) delete this.#state.bots[botId];
    this.#deletedBeforeLoad.clear();
    this.#persistInBackground();
  }

  /** The agent's logged messages, in the order they were logged. Read-only: never change them. */
  entries(botId: string): readonly ConversationLogEntry[] {
    return this.#state.bots[botId]?.entries ?? [];
  }

  /**
   * Adds the messages not logged yet, and updates the text of those already logged. A logged
   * message keeps its provider and logged time, and only a message from the same provider may
   * change its text: another provider's message under the same id is a different one. A message
   * the caps dropped is not added again. Returns whether anything changed; only a change is saved,
   * in the background (see flush). Before the log is read nothing is added: the conversation
   * brings its messages again once it is.
   */
  upsert(botId: string, inputs: ConversationLogInput[], loggedAt: string): boolean {
    if (!this.#loaded || !inputs.length) return false;
    const log = this.#state.bots[botId] ?? { entries: [], excludedIds: [] };
    const excluded = new Set(log.excludedIds);
    const trimmedUntil = log.trimmedUntil ? Date.parse(log.trimmedUntil) : Number.NaN;
    const indexes = new Map(log.entries.map((entry, index) => [entry.id, index]));
    let changed = false;
    for (const input of inputs) {
      if (excluded.has(input.id)) continue;
      const index = indexes.get(input.id);
      const existing = index === undefined ? undefined : log.entries[index];
      if (existing) {
        if (existing.provider !== input.provider) continue;
        const names = input.attachmentNames ?? [];
        if (
          existing.text !== input.text ||
          JSON.stringify(existing.attachmentNames ?? []) !== JSON.stringify(names)
        ) {
          existing.text = input.text;
          if (names.length) existing.attachmentNames = [...names];
          else delete existing.attachmentNames;
          changed = true;
        }
        continue;
      }
      if (Date.parse(input.createdAt) <= trimmedUntil) continue;
      const entry: ConversationLogEntry = { ...structuredClone(input), loggedAt };
      if (!entry.attachmentNames?.length) delete entry.attachmentNames;
      indexes.set(entry.id, log.entries.length);
      log.entries.push(entry);
      changed = true;
    }
    if (!changed) return false;
    trimToCaps(log);
    this.#state.bots[botId] = log;
    this.#persistInBackground();
    return true;
  }

  /** Removes a message from the log and keeps it from being logged again. */
  exclude(botId: string, id: string): void {
    if (!this.#loaded) {
      this.#excludedBeforeLoad.push({ botId, id });
      return;
    }
    const log = this.#state.bots[botId] ?? { entries: [], excludedIds: [] };
    log.entries = log.entries.filter((entry) => entry.id !== id);
    if (!log.excludedIds.includes(id)) {
      log.excludedIds = [...log.excludedIds, id].slice(-EXCLUDED_IDS_MAX);
    }
    this.#state.bots[botId] = log;
    this.#persistInBackground();
  }

  async deleteBot(botId: string): Promise<void> {
    if (!this.#loaded) {
      this.#deletedBeforeLoad.add(botId);
      return;
    }
    if (!this.#state.bots[botId]) return;
    delete this.#state.bots[botId];
    await this.#persist();
  }

  /** Resolves once every write queued so far has finished, whether it succeeded or not. */
  async flush(): Promise<void> {
    await this.#writeQueue.catch(() => undefined);
  }

  async #readState(): Promise<StoredState> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#statePath, "utf8"));
      if (
        !isRecord(parsed) ||
        parsed.version !== CONVERSATION_LOG_STATE_VERSION ||
        !isRecord(parsed.bots)
      ) {
        throw new Error(
          "The conversation log is corrupt or from a newer Bastion version; refusing to overwrite it.",
        );
      }
      const bots: Record<string, BotLog> = {};
      for (const [botId, value] of Object.entries(parsed.bots)) {
        if (!isRecord(value)) continue;
        // A message this build cannot read is dropped, never fatal.
        // Older builds logged what Claude Code wrote in its session as messages: that goes too.
        const entries = Array.isArray(value.entries)
          ? withoutClaudeCompactions(
              value.entries.filter(isLogEntry).filter((entry) => !isLoggedClaudeMarker(entry)),
            )
          : [];
        const excludedIds = Array.isArray(value.excludedIds)
          ? value.excludedIds.filter((id): id is string => typeof id === "string")
          : [];
        const log: BotLog = { entries, excludedIds: excludedIds.slice(-EXCLUDED_IDS_MAX) };
        if (
          typeof value.trimmedUntil === "string" &&
          !Number.isNaN(Date.parse(value.trimmedUntil))
        ) {
          log.trimmedUntil = value.trimmedUntil;
        }
        trimToCaps(log);
        bots[botId] = log;
      }
      return { version: CONVERSATION_LOG_STATE_VERSION, bots };
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") {
        return { version: CONVERSATION_LOG_STATE_VERSION, bots: {} };
      }
      throw error;
    }
  }

  #persistInBackground(): void {
    void this.#persist().catch(() => undefined);
  }

  async #persist(): Promise<void> {
    const serialized = `${JSON.stringify(this.#state)}\n`;
    const temporaryPath = `${this.#statePath}.${process.pid}.${randomUUID()}.tmp`;
    this.#writeQueue = this.#writeQueue
      .catch(() => undefined)
      .then(async () => {
        await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
        await rename(temporaryPath, this.#statePath);
      });
    await this.#writeQueue;
  }
}

/**
 * Drops the oldest messages beyond the caps on count and on characters (the newest one always
 * stays), and remembers until when it dropped so they are never logged again.
 */
function trimToCaps(log: BotLog): void {
  let chars = log.entries.reduce((total, entry) => total + entry.text.length, 0);
  if (log.entries.length <= CONVERSATION_LOG_MAX_ENTRIES && chars <= CONVERSATION_LOG_MAX_CHARS) {
    return;
  }
  log.entries.sort(byCreatedAt);
  let drop = 0;
  while (
    drop < log.entries.length - 1 &&
    (log.entries.length - drop > CONVERSATION_LOG_MAX_ENTRIES || chars > CONVERSATION_LOG_MAX_CHARS)
  ) {
    chars -= (log.entries[drop] as ConversationLogEntry).text.length;
    drop += 1;
  }
  let until = log.trimmedUntil ? Date.parse(log.trimmedUntil) : Number.NEGATIVE_INFINITY;
  for (const entry of log.entries.slice(0, drop))
    until = Math.max(until, Date.parse(entry.createdAt));
  if (Number.isFinite(until)) log.trimmedUntil = new Date(until).toISOString();
  log.entries = log.entries.slice(drop);
}

export function byCreatedAt(left: { createdAt: string }, right: { createdAt: string }): number {
  return Date.parse(left.createdAt) - Date.parse(right.createdAt);
}

/** The log has no model name: a real answer with exactly this text goes too, which is accepted. */
function isLoggedClaudeMarker(entry: ConversationLogEntry): boolean {
  return entry.provider === "claude" && isClaudeSessionMarker(entry.author, entry.text);
}

/**
 * Whether a reply Claude Code kept after a compaction's summary (`turnId`) is already logged under
 * the turn it was said in.
 */
export function isLoggedClaudeReply(
  entries: readonly ConversationLogEntry[],
  text: string,
  turnId: string | undefined,
): boolean {
  return entries.some(
    (entry) =>
      entry.provider === "claude" &&
      entry.author === "assistant" &&
      entry.turnId !== turnId &&
      replyHolds(entry.text, text),
  );
}

/**
 * Drops what older builds logged from a compaction: its records, and the replies it kept that are
 * logged elsewhere too (those come first: see `withoutCompactionRecords`). The log does not know
 * who sent a message, so one a person pasted goes as well; the mailbox brings it back.
 */
function withoutClaudeCompactions(entries: ConversationLogEntry[]): ConversationLogEntry[] {
  const isRecordOf = (entry: ConversationLogEntry, matches: (text: string) => boolean) =>
    entry.provider === "claude" && entry.author === "user" && matches(entry.text);
  const summaryTurns = new Set(
    entries.flatMap((entry) =>
      entry.turnId && isRecordOf(entry, isClaudeCompactionSummary) ? [entry.turnId] : [],
    ),
  );
  // A reply logged live answers a message somebody sent, so it is never one the compaction kept.
  const isKeptReply = (entry: ConversationLogEntry) =>
    entry.provider === "claude" &&
    entry.author === "assistant" &&
    entry.turnId !== undefined &&
    summaryTurns.has(entry.turnId) &&
    entry.id !== `${entry.turnId}:assistant`;
  // Two compactions may have kept the same reply: the first copy stays when it is the only one.
  const remaining = entries.filter((entry) => !isKeptReply(entry));
  const turnsWentOn = new Set<string | undefined>();
  for (const entry of entries) {
    if (!isKeptReply(entry)) continue;
    if (
      turnsWentOn.has(entry.turnId) ||
      !isLoggedClaudeReply(remaining, entry.text, entry.turnId)
    ) {
      turnsWentOn.add(entry.turnId);
      remaining.push(entry);
    }
  }
  const kept = new Set(remaining);
  return entries.filter(
    (entry) =>
      kept.has(entry) &&
      !isRecordOf(entry, isClaudeCompactionSummary) &&
      !isRecordOf(entry, isClaudeCompactionOutput),
  );
}

function isLogEntry(value: unknown): value is ConversationLogEntry {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.author === "user" || value.author === "assistant" || value.author === "agent") &&
    typeof value.text === "string" &&
    typeof value.createdAt === "string" &&
    !Number.isNaN(Date.parse(value.createdAt)) &&
    typeof value.loggedAt === "string" &&
    !Number.isNaN(Date.parse(value.loggedAt)) &&
    AGENT_PROVIDER_IDS.includes(value.provider as AgentProviderId) &&
    (value.authorName === undefined || typeof value.authorName === "string") &&
    (value.senderBotId === undefined || typeof value.senderBotId === "string") &&
    (value.turnId === undefined || typeof value.turnId === "string") &&
    (value.attachmentNames === undefined ||
      (Array.isArray(value.attachmentNames) &&
        value.attachmentNames.every((name) => typeof name === "string")))
  );
}
