import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  ResearchFinding,
  ResearchPage,
  ResearchPageState,
  ResearchRun,
  ResearchStatus,
} from "../shared/research";
import { isRecord } from "./protocol";

export interface ResearchState {
  version: 1;
  runs: ResearchRun[];
  /** Normalized revoked URLs per agent. */
  revocations: Record<string, string[]>;
}

export const RESTART_PENDING = "The app restarted during the research; ask again.";

const STATUSES: readonly ResearchStatus[] = [
  "awaiting_approval",
  "running",
  "completed",
  "partial",
  "cancelled",
  "interrupted",
];
const PAGE_STATES: readonly ResearchPageState[] = [
  "authorized",
  "pending_approval",
  "denied",
  "revoked",
];

function emptyState(): ResearchState {
  return { version: 1, runs: [], revocations: {} };
}

/**
 * Persists research runs (pages, captured text, quotes, approvals) and per-agent revocations in
 * userData/research.json. Every update runs alone and a failed write restores the prior state.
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

  /** The live state. Callers must not mutate it outside update(). */
  get state(): Readonly<ResearchState> {
    return this.#state;
  }

  /**
   * Reads the state. A run that was running or waiting for approval cannot survive a restart: its
   * child session is gone, so it becomes interrupted and delivers nothing.
   */
  async load(): Promise<void> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    this.#state = await this.#readState();
    let interrupted = false;
    for (const run of this.#state.runs) {
      if (run.status !== "running" && run.status !== "awaiting_approval") continue;
      run.status = "interrupted";
      run.finishedAt = new Date().toISOString();
      if (!run.pending.includes(RESTART_PENDING)) run.pending.push(RESTART_PENDING);
      interrupted = true;
    }
    if (interrupted) await this.#write(this.#state);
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

  async #readState(): Promise<ResearchState> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#statePath, "utf8"));
      if (!isStoredState(parsed)) {
        throw new Error(
          "Research state is corrupt or from a newer version; refusing to overwrite it.",
        );
      }
      return structuredClone(parsed);
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return emptyState();
      throw error;
    }
  }

  async #write(state: ResearchState): Promise<void> {
    const serialized = `${JSON.stringify(state, null, 2)}\n`;
    const temporaryPath = `${this.#statePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, this.#statePath);
  }
}

const optionalString = (value: unknown) => value === undefined || typeof value === "string";
const nullableString = (value: unknown) => value === null || typeof value === "string";

function isStoredState(value: unknown): value is ResearchState {
  return (
    isRecord(value) &&
    value.version === 1 &&
    Array.isArray(value.runs) &&
    value.runs.every(isStoredRun) &&
    isRecord(value.revocations) &&
    Object.values(value.revocations).every(
      (urls) => Array.isArray(urls) && urls.every((url) => typeof url === "string"),
    )
  );
}

function isStoredPage(value: unknown): value is ResearchPage {
  return (
    isRecord(value) &&
    typeof value.url === "string" &&
    PAGE_STATES.includes(value.state as ResearchPageState) &&
    (value.via === "message" || value.via === "approval") &&
    optionalString(value.why) &&
    optionalString(value.text) &&
    optionalString(value.title) &&
    optionalString(value.fetchedAt) &&
    optionalString(value.capturePath) &&
    optionalString(value.error)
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

function isStoredRun(value: unknown): value is ResearchRun {
  return (
    isRecord(value) &&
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
    STATUSES.includes(value.status as ResearchStatus) &&
    Array.isArray(value.pages) &&
    value.pages.every(isStoredPage) &&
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
    Array.isArray(value.transcript) &&
    value.transcript.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.at === "string" &&
        (entry.kind === "agent" || entry.kind === "tool") &&
        typeof entry.text === "string",
    ) &&
    nullableString(value.deliveredMessageId) &&
    typeof value.createdAt === "string" &&
    optionalString(value.finishedAt)
  );
}
