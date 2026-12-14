import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentProviderId } from "../shared/ipc";
import { AGENT_PROVIDER_IDS } from "../shared/providers";
import { isRecord } from "./protocol";

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const CONVERSATION_LOG_STATE_VERSION = 1;
/** How many messages each agent's log keeps; the oldest go first. */
export const CONVERSATION_LOG_MAX_ENTRIES = 2_000;
/** How many message ids each agent's log remembers it must not keep. */
const EXCLUDED_IDS_MAX = 200;

/**
 * One message of an agent's conversation, as it was said: what the person wrote, what the agent
 * answered or sent another agent, and what other agents sent it. Never tool steps or notices.
 */
export interface ConversationLogEntry {
  id: string;
  author: "user" | "assistant" | "agent";
  /** Who sent an `agent` message: the other agent's name when it was captured. */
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
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataPath: string) {
    this.#statePath = join(userDataPath, "conversation-log.json");
  }

  async initialize(): Promise<void> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    this.#state = await this.#readState();
  }

  /** The agent's logged messages, in the order they were logged. Read-only: never change them. */
  entries(botId: string): readonly ConversationLogEntry[] {
    return this.#state.bots[botId]?.entries ?? [];
  }

  /**
   * Adds the messages not logged yet, and updates the text of those already logged. A logged
   * message keeps its provider and logged time. Returns whether anything changed; the change is
   * saved in the background (see flush).
   */
  upsert(botId: string, inputs: ConversationLogInput[], loggedAt: string): boolean {
    if (!inputs.length) return false;
    const log = this.#state.bots[botId] ?? { entries: [], excludedIds: [] };
    const excluded = new Set(log.excludedIds);
    const indexes = new Map(log.entries.map((entry, index) => [entry.id, index]));
    let changed = false;
    for (const input of inputs) {
      if (excluded.has(input.id)) continue;
      const index = indexes.get(input.id);
      const existing = index === undefined ? undefined : log.entries[index];
      if (existing) {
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
      const entry: ConversationLogEntry = { ...structuredClone(input), loggedAt };
      if (!entry.attachmentNames?.length) delete entry.attachmentNames;
      indexes.set(entry.id, log.entries.length);
      log.entries.push(entry);
      changed = true;
    }
    if (!changed) return false;
    if (log.entries.length > CONVERSATION_LOG_MAX_ENTRIES) {
      log.entries.sort(byCreatedAt);
      log.entries = log.entries.slice(-CONVERSATION_LOG_MAX_ENTRIES);
    }
    this.#state.bots[botId] = log;
    this.#persistInBackground();
    return true;
  }

  /** Removes a message from the log and keeps it from being logged again. */
  exclude(botId: string, id: string): void {
    const log = this.#state.bots[botId] ?? { entries: [], excludedIds: [] };
    log.entries = log.entries.filter((entry) => entry.id !== id);
    if (!log.excludedIds.includes(id)) {
      log.excludedIds = [...log.excludedIds, id].slice(-EXCLUDED_IDS_MAX);
    }
    this.#state.bots[botId] = log;
    this.#persistInBackground();
  }

  async deleteBot(botId: string): Promise<void> {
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
        const entries = Array.isArray(value.entries) ? value.entries.filter(isLogEntry) : [];
        const excludedIds = Array.isArray(value.excludedIds)
          ? value.excludedIds.filter((id): id is string => typeof id === "string")
          : [];
        bots[botId] = {
          entries: entries.slice(-CONVERSATION_LOG_MAX_ENTRIES),
          excludedIds: excludedIds.slice(-EXCLUDED_IDS_MAX),
        };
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

export function byCreatedAt(left: { createdAt: string }, right: { createdAt: string }): number {
  return Date.parse(left.createdAt) - Date.parse(right.createdAt);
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
