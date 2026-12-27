import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ConversationMessage, ConversationSnapshot } from "../shared/ipc";
import type {
  ResearchFinding,
  ResearchPage,
  ResearchPageOrigin,
  ResearchPageState,
  ResearchRun,
  ResearchStatus,
  ResearchTranscriptEntry,
} from "../shared/research";
import { isRecord } from "./protocol";

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const RESEARCH_STATE_VERSION = 2;

export interface ResearchState {
  version: typeof RESEARCH_STATE_VERSION;
  runs: ResearchRun[];
  /** Normalized revoked URLs per agent. */
  revocations: Record<string, string[]>;
}

export const RESTART_PENDING = "The app restarted during the research; ask again.";
/** Pending note of a version 1 run that was waiting for a page approval when approvals went away. */
export const APPROVAL_REMOVED_PENDING = "Page approval was removed; ask again.";
const NOT_APPROVED_ERROR = "Was waiting for the person's approval (approvals were removed).";
const DENIED_ERROR = "The person denied this page.";

const STATUSES: readonly ResearchStatus[] = [
  "running",
  "completed",
  "partial",
  "cancelled",
  "interrupted",
];
const PAGE_STATES: readonly ResearchPageState[] = ["available", "revoked", "unavailable"];
const PAGE_ORIGINS: readonly ResearchPageOrigin[] = ["request", "read", "cited"];

function emptyState(): ResearchState {
  return { version: 2, runs: [], revocations: {} };
}

/**
 * Persists research runs (pages, captured text, quotes) and per-agent revocations in
 * userData/research.json. Every update runs alone and a failed write restores the prior state.
 * A version 1 file (page approvals) is migrated in place on load.
 */
export class ResearchStore {
  readonly #statePath: string;
  #state: ResearchState = emptyState();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(userDataPath: string) {
    this.#statePath = join(userDataPath, "research.json");
  }

  get path(): string {
    return this.#statePath;
  }

  /** Copy of a version 1 research.json, written before its first migration. */
  get backupPath(): string {
    return join(dirname(this.#statePath), "research.v1.bak.json");
  }

  /** The live state. Callers must not mutate it outside update(). */
  get state(): Readonly<ResearchState> {
    return this.#state;
  }

  /**
   * Reads the state. A running run cannot survive a restart: its child session is gone, so it
   * becomes interrupted and delivers nothing.
   */
  async load(): Promise<void> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    const { state, migrated, raw } = await this.#readState();
    // Keep the version 1 file as it was, once, before the migrated state overwrites it.
    if (migrated) await writeBackupOnce(this.backupPath, raw);
    this.#state = state;
    let changed = migrated;
    for (const run of this.#state.runs) {
      if (run.status !== "running") continue;
      run.status = "interrupted";
      run.finishedAt = new Date().toISOString();
      if (!run.pending.includes(RESTART_PENDING)) run.pending.push(RESTART_PENDING);
      changed = true;
    }
    if (changed) await this.#write(this.#state);
  }

  /**
   * Runs one change against the state and persists it; rolls back if either fails. When
   * `persist` returns false the change stays in memory only and is written with the next update.
   */
  update<T>(change: (state: ResearchState) => T, persist?: (result: T) => boolean): Promise<T> {
    const run = this.#queue.then(async () => {
      const previous = structuredClone(this.#state);
      try {
        const result = change(this.#state);
        if (!persist || persist(result)) await this.#write(this.#state);
        return result;
      } catch (error) {
        this.#state = previous;
        throw error;
      }
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #readState(): Promise<{ state: ResearchState; migrated: boolean; raw: string }> {
    let parsed: unknown;
    let raw: string;
    try {
      raw = await readFile(this.#statePath, "utf8");
      parsed = JSON.parse(raw);
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT")
        return { state: emptyState(), migrated: false, raw: "" };
      throw error;
    }
    if (isStoredState(parsed)) return { state: structuredClone(parsed), migrated: false, raw };
    if (isVersion1State(parsed)) return { state: migrateVersion1(parsed), migrated: true, raw };
    throw new Error("Research state is corrupt or from a newer version; refusing to overwrite it.");
  }

  async #write(state: ResearchState): Promise<void> {
    await writeJsonAtomically(this.#statePath, state);
  }
}

/** Writes `content` to `path` unless a file is already there (an earlier backup is kept). */
async function writeBackupOnce(path: string, content: string): Promise<void> {
  try {
    await writeFile(path, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
  } catch (error) {
    if (isRecord(error) && error.code === "EEXIST") return;
    throw error;
  }
}

async function writeJsonAtomically(path: string, value: unknown): Promise<void> {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
  await rename(temporaryPath, path);
}

// --- Version 1 migration -------------------------------------------------------------------------

interface Version1Page {
  url: string;
  state: "authorized" | "pending_approval" | "denied" | "revoked";
  via: "message" | "approval";
  why?: string;
  text?: string;
  title?: string;
  fetchedAt?: string;
  capturePath?: string;
  error?: string;
}

type Version1Run = Omit<ResearchRun, "status" | "pages" | "legacyTranscript"> & {
  status: ResearchStatus | "awaiting_approval";
  pages: Version1Page[];
  transcript: ResearchTranscriptEntry[];
};

interface Version1State {
  version: 1;
  runs: Version1Run[];
  revocations: Record<string, string[]>;
}

function migrateVersion1(state: Version1State): ResearchState {
  const runs = state.runs.map((old): ResearchRun => {
    const { transcript, pages, status, ...rest } = structuredClone(old);
    const run: ResearchRun = {
      ...rest,
      status: status === "awaiting_approval" ? "interrupted" : status,
      pages: pages.map(migratePage),
    };
    if (status === "awaiting_approval") {
      run.finishedAt ??= new Date().toISOString();
      if (!run.pending.includes(APPROVAL_REMOVED_PENDING)) {
        run.pending.push(APPROVAL_REMOVED_PENDING);
      }
    }
    if (transcript.length) run.legacyTranscript = transcript;
    return run;
  });
  return { version: 2, runs, revocations: structuredClone(state.revocations) };
}

function migratePage(old: Version1Page): ResearchPage {
  const page: ResearchPage = {
    url: old.url,
    state: "available",
    origin: old.via === "message" ? "request" : "read",
  };
  if (old.text !== undefined) page.text = old.text;
  if (old.title !== undefined) page.title = old.title;
  if (old.fetchedAt !== undefined) page.fetchedAt = old.fetchedAt;
  if (old.capturePath !== undefined) page.capturePath = old.capturePath;
  if (old.error !== undefined) page.error = old.error;
  if (old.state === "revoked") page.state = "revoked";
  if (old.state === "pending_approval") {
    page.state = "unavailable";
    page.error = NOT_APPROVED_ERROR;
  }
  if (old.state === "denied") {
    page.state = "unavailable";
    page.error = DENIED_ERROR;
  }
  return page;
}

// --- Validation ----------------------------------------------------------------------------------

const optionalString = (value: unknown) => value === undefined || typeof value === "string";
const nullableString = (value: unknown) => value === null || typeof value === "string";

function isRevocations(value: unknown): value is Record<string, string[]> {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (urls) => Array.isArray(urls) && urls.every((url) => typeof url === "string"),
    )
  );
}

function isStoredState(value: unknown): value is ResearchState {
  return (
    isRecord(value) &&
    value.version === RESEARCH_STATE_VERSION &&
    Array.isArray(value.runs) &&
    value.runs.every(isStoredRun) &&
    isRevocations(value.revocations)
  );
}

function isVersion1State(value: unknown): value is Version1State {
  return (
    isRecord(value) &&
    value.version === 1 &&
    Array.isArray(value.runs) &&
    value.runs.every(isVersion1Run) &&
    isRevocations(value.revocations)
  );
}

function hasPageFields(value: Record<string, unknown>): boolean {
  return (
    typeof value.url === "string" &&
    optionalString(value.text) &&
    optionalString(value.title) &&
    optionalString(value.fetchedAt) &&
    optionalString(value.capturePath) &&
    optionalString(value.error)
  );
}

function isStoredPage(value: unknown): value is ResearchPage {
  return (
    isRecord(value) &&
    hasPageFields(value) &&
    PAGE_STATES.includes(value.state as ResearchPageState) &&
    PAGE_ORIGINS.includes(value.origin as ResearchPageOrigin)
  );
}

function isVersion1Page(value: unknown): value is Version1Page {
  return (
    isRecord(value) &&
    hasPageFields(value) &&
    ["authorized", "pending_approval", "denied", "revoked"].includes(value.state as string) &&
    (value.via === "message" || value.via === "approval") &&
    optionalString(value.why)
  );
}

function isStoredFinding(value: unknown): value is ResearchFinding {
  return (
    isRecord(value) &&
    typeof value.claim === "string" &&
    typeof value.url === "string" &&
    typeof value.quote === "string" &&
    typeof value.verified === "boolean"
  );
}

function isTranscript(value: unknown): value is ResearchTranscriptEntry[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.at === "string" &&
        (entry.kind === "agent" || entry.kind === "tool") &&
        typeof entry.text === "string",
    )
  );
}

/** The fields both versions share. */
function hasRunFields(value: Record<string, unknown>): boolean {
  return (
    typeof value.id === "string" &&
    typeof value.botId === "string" &&
    typeof value.question === "string" &&
    (value.route === "ephemeral" || value.route === "agent") &&
    typeof value.executorBotId === "string" &&
    typeof value.reason === "string" &&
    typeof value.provider === "string" &&
    typeof value.model === "string" &&
    nullableString(value.childThreadId) &&
    nullableString(value.childTurnId) &&
    optionalString(value.originTurnId) &&
    optionalString(value.originStepSessionId) &&
    Array.isArray(value.findings) &&
    value.findings.every(isStoredFinding) &&
    Array.isArray(value.contradictions) &&
    value.contradictions.every(
      (item) =>
        isRecord(item) &&
        typeof item.topic === "string" &&
        Array.isArray(item.sides) &&
        item.sides.every(isStoredFinding),
    ) &&
    Array.isArray(value.pending) &&
    value.pending.every((item) => typeof item === "string") &&
    optionalString(value.summary) &&
    nullableString(value.deliveredMessageId) &&
    typeof value.createdAt === "string" &&
    optionalString(value.finishedAt)
  );
}

function isStoredRun(value: unknown): value is ResearchRun {
  return (
    isRecord(value) &&
    hasRunFields(value) &&
    STATUSES.includes(value.status as ResearchStatus) &&
    Array.isArray(value.pages) &&
    value.pages.every(isStoredPage) &&
    (value.legacyTranscript === undefined || isTranscript(value.legacyTranscript))
  );
}

function isVersion1Run(value: unknown): value is Version1Run {
  return (
    isRecord(value) &&
    hasRunFields(value) &&
    (STATUSES.includes(value.status as ResearchStatus) || value.status === "awaiting_approval") &&
    Array.isArray(value.pages) &&
    value.pages.every(isVersion1Page) &&
    isTranscript(value.transcript)
  );
}

// --- Child conversations -------------------------------------------------------------------------

/** A run id usable as a folder name (the service uses UUIDs). */
export const SAFE_RESEARCH_RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_CHILD_MESSAGES = 500;
export const MAX_CHILD_MESSAGE_TEXT = 20_000;
export const CHILD_CONVERSATION_DEBOUNCE_MS = 500;

/** Keeps a child snapshot within the stored bounds: the latest messages, each text capped. */
export function boundChildSnapshot(snapshot: ConversationSnapshot): ConversationSnapshot {
  const messages = snapshot.messages
    .slice(-MAX_CHILD_MESSAGES)
    .map(
      (message): ConversationMessage =>
        message.text.length > MAX_CHILD_MESSAGE_TEXT
          ? { ...message, text: `${message.text.slice(0, MAX_CHILD_MESSAGE_TEXT)}…` }
          : { ...message },
    );
  return { ...snapshot, messages };
}

/**
 * The app's own copy of each research child chat, in userData/research/<runId>/conversation.json
 * (next to the run's captures). Writes are debounced, atomic, and flushed on demand.
 */
export class ResearchConversationStore {
  readonly #root: string;
  readonly #debounceMs: number;
  readonly #pending = new Map<string, ConversationSnapshot>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Writes per run, chained so an older snapshot never lands after a newer one. */
  readonly #writes = new Map<string, Promise<void>>();

  /** `root`: another folder to keep chats in (workflow step sessions), one folder per id. */
  constructor(userDataPath: string, options: { debounceMs?: number; root?: string } = {}) {
    this.#root = options.root ?? join(userDataPath, "research");
    this.#debounceMs = options.debounceMs ?? CHILD_CONVERSATION_DEBOUNCE_MS;
  }

  pathFor(runId: string): string {
    if (!SAFE_RESEARCH_RUN_ID.test(runId)) throw new Error("Invalid research.");
    return join(this.#root, runId, "conversation.json");
  }

  /** Saves the snapshot after the debounce; a later call for the same run replaces it. */
  schedule(runId: string, snapshot: ConversationSnapshot): void {
    this.pathFor(runId);
    this.#pending.set(runId, boundChildSnapshot(snapshot));
    if (this.#timers.has(runId)) return;
    const timer = setTimeout(() => {
      this.#timers.delete(runId);
      void this.#writePending(runId);
    }, this.#debounceMs);
    timer.unref?.();
    this.#timers.set(runId, timer);
  }

  /** Writes what is pending now (one run, or all) and waits for every write in flight. */
  async flush(runId?: string): Promise<void> {
    const ids = runId === undefined ? [...this.#pending.keys()] : [runId];
    for (const id of ids) {
      const timer = this.#timers.get(id);
      if (timer) clearTimeout(timer);
      this.#timers.delete(id);
      void this.#writePending(id);
    }
    const writes =
      runId === undefined ? [...this.#writes.values()] : [this.#writes.get(runId)].filter(Boolean);
    await Promise.allSettled(writes);
  }

  /** The saved snapshot, or null when the run has none (or it cannot be read). */
  async read(runId: string): Promise<ConversationSnapshot | null> {
    const pending = this.#pending.get(runId);
    if (pending) return structuredClone(pending);
    await this.#writes.get(runId)?.catch(() => undefined);
    try {
      const parsed: unknown = JSON.parse(await readFile(this.pathFor(runId), "utf8"));
      return isSnapshot(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** Deletes the folder kept for this id, and anything still waiting to be written to it. */
  async remove(runId: string): Promise<void> {
    const folder = dirname(this.pathFor(runId));
    const timer = this.#timers.get(runId);
    if (timer) clearTimeout(timer);
    this.#timers.delete(runId);
    this.#pending.delete(runId);
    await this.#writes.get(runId)?.catch(() => undefined);
    await rm(folder, { recursive: true, force: true });
  }

  #writePending(runId: string): Promise<void> {
    const snapshot = this.#pending.get(runId);
    if (!snapshot) return this.#writes.get(runId) ?? Promise.resolve();
    this.#pending.delete(runId);
    const previous = this.#writes.get(runId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const path = this.pathFor(runId);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeJsonAtomically(path, snapshot);
      })
      .catch((error) => console.error("Research conversation could not be saved:", error));
    this.#writes.set(runId, next);
    void next.finally(() => {
      if (this.#writes.get(runId) === next) this.#writes.delete(runId);
    });
    return next;
  }
}

function isSnapshot(value: unknown): value is ConversationSnapshot {
  return (
    isRecord(value) &&
    typeof value.botId === "string" &&
    nullableString(value.threadId) &&
    nullableString(value.activeTurnId) &&
    typeof value.revision === "number" &&
    Array.isArray(value.messages) &&
    value.messages.every(
      (message) =>
        isRecord(message) &&
        typeof message.id === "string" &&
        typeof message.text === "string" &&
        typeof message.author === "string" &&
        typeof message.createdAt === "string" &&
        typeof message.status === "string",
    )
  );
}
