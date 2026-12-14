import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  MissedRunPolicy,
  Occurrence,
  OccurrenceState,
  OccurrenceTrigger,
  Routine,
  RoutineSchedule,
} from "../shared/routines";
import { isRecord } from "./protocol";

/** A signed webhook event already accepted, keyed by `<routineId>/<eventId>`. */
export interface WebhookEventRecord {
  bodyHash: string;
  occurrenceId: string;
}

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const ROUTINE_STATE_VERSION = 1;

export interface RoutineState {
  version: typeof ROUTINE_STATE_VERSION;
  /** The loopback port the webhook listened on last; null until it listened once. */
  port: number | null;
  routines: Routine[];
  occurrences: Occurrence[];
  webhookEvents: Record<string, WebhookEventRecord>;
}

export const RESTART_DETAIL = "App restarted during delivery; reconcile.";

const OCCURRENCE_STATES: readonly OccurrenceState[] = [
  "awaiting-approval",
  "delivering",
  "delivered",
  "uncertain",
  "failed",
  "cancelled",
];
const MISSED_POLICIES: readonly MissedRunPolicy[] = ["ask", "skip", "latest"];
const TRIGGERS: readonly OccurrenceTrigger[] = ["manual", "schedule", "webhook"];

function emptyState(): RoutineState {
  return { version: 1, port: null, routines: [], occurrences: [], webhookEvents: {} };
}

/**
 * Persists routines, their occurrences and accepted webhook events in userData/routines.json.
 * Every update runs alone: the next one starts only after the previous one was written, and a
 * failed write restores the state it started from.
 */
export class RoutineStore {
  readonly #statePath: string;
  #state: RoutineState = emptyState();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(userDataPath: string) {
    this.#statePath = join(userDataPath, "routines.json");
  }

  get path(): string {
    return this.#statePath;
  }

  /** The live state. Callers must not mutate it outside update(). */
  get state(): Readonly<RoutineState> {
    return this.#state;
  }

  async load(): Promise<void> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    this.#state = await this.#readState();
    // A delivery cannot survive a restart: whether it reached the mailbox is unknown.
    let interrupted = false;
    for (const occurrence of this.#state.occurrences) {
      if (occurrence.state !== "delivering") continue;
      occurrence.state = "uncertain";
      occurrence.detail = RESTART_DETAIL;
      occurrence.updatedAt = new Date().toISOString();
      interrupted = true;
    }
    if (interrupted) await this.#write(this.#state);
  }

  /**
   * Runs one change against the state and persists it; rolls back if either fails. When
   * `persist` returns false the change stays in memory only and is written with the next update.
   */
  update<T>(change: (state: RoutineState) => T, persist?: (result: T) => boolean): Promise<T> {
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

  async #readState(): Promise<RoutineState> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#statePath, "utf8"));
      if (!isStoredState(parsed)) {
        throw new Error(
          "Routine state is corrupt or from a newer version; refusing to overwrite it.",
        );
      }
      const state = structuredClone(parsed);
      // Routines and occurrences stored before e-mail results existed never send one.
      for (const routine of state.routines) {
        routine.emailResult ??= false;
        routine.endsAt ??= null;
        // Schedules stored before intervals existed are daily, with the same missed policy.
        if (routine.schedule && routine.schedule.kind === undefined) {
          (routine.schedule as { kind: string }).kind = "daily";
        }
        // Daily schedules stored before several times existed carry a single time.
        const schedule = routine.schedule as (RoutineSchedule & { time?: string }) | null;
        if (schedule?.kind === "daily" && !Array.isArray(schedule.times)) {
          schedule.times = [schedule.time as string];
          delete schedule.time;
        }
      }
      for (const occurrence of state.occurrences) occurrence.emailResult ??= false;
      return state;
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return emptyState();
      throw error;
    }
  }

  async #write(state: RoutineState): Promise<void> {
    const serialized = `${JSON.stringify(state, null, 2)}\n`;
    const temporaryPath = `${this.#statePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, this.#statePath);
  }
}

function isStoredState(value: unknown): value is RoutineState {
  return (
    isRecord(value) &&
    value.version === ROUTINE_STATE_VERSION &&
    (value.port === null ||
      (typeof value.port === "number" && Number.isInteger(value.port) && value.port >= 0)) &&
    Array.isArray(value.routines) &&
    value.routines.every(isStoredRoutine) &&
    Array.isArray(value.occurrences) &&
    value.occurrences.every(isStoredOccurrence) &&
    isRecord(value.webhookEvents) &&
    Object.values(value.webhookEvents).every(
      (event) =>
        isRecord(event) &&
        typeof event.bodyHash === "string" &&
        typeof event.occurrenceId === "string",
    )
  );
}

function isDays(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) && value.every((day) => Number.isInteger(day) && day >= 0 && day <= 6))
  );
}

/** A stored schedule; one without kind is the daily shape stored before intervals existed. */
function isSchedule(value: unknown): value is RoutineSchedule {
  if (
    !isRecord(value) ||
    typeof value.zone !== "string" ||
    !MISSED_POLICIES.includes(value.missed as MissedRunPolicy) ||
    !isDays(value.days)
  ) {
    return false;
  }
  if (value.kind === undefined || value.kind === "daily") {
    return Array.isArray(value.times)
      ? value.times.length > 0 && value.times.every((time) => typeof time === "string")
      : typeof value.time === "string";
  }
  if (value.kind === "random") {
    return (
      typeof value.count === "number" &&
      Number.isInteger(value.count) &&
      value.count > 0 &&
      isRecord(value.window) &&
      typeof value.window.start === "string" &&
      typeof value.window.end === "string"
    );
  }
  return (
    value.kind === "interval" &&
    typeof value.everyMinutes === "number" &&
    Number.isInteger(value.everyMinutes) &&
    value.everyMinutes > 0 &&
    (value.window === undefined ||
      (isRecord(value.window) &&
        typeof value.window.start === "string" &&
        typeof value.window.end === "string"))
  );
}

function isMissedRuns(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.count === "number" &&
    typeof value.from === "number" &&
    typeof value.to === "number" &&
    typeof value.identity === "string"
  );
}

function isStoredRoutine(value: unknown): value is Routine {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.botId === "string" &&
    typeof value.text === "string" &&
    (value.schedule === null || isSchedule(value.schedule)) &&
    typeof value.requiresApproval === "boolean" &&
    (value.emailResult === undefined || typeof value.emailResult === "boolean") &&
    typeof value.version === "number" &&
    typeof value.checkedAt === "number" &&
    (value.webhookKey === null || typeof value.webhookKey === "string") &&
    (value.ownerDeleted === undefined || typeof value.ownerDeleted === "boolean") &&
    (value.missed === undefined || isMissedRuns(value.missed)) &&
    (value.endsAt === undefined || value.endsAt === null || typeof value.endsAt === "number") &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

function isStoredOccurrence(value: unknown): value is Occurrence {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.routineId === "string" &&
    typeof value.identity === "string" &&
    TRIGGERS.includes(value.trigger as OccurrenceTrigger) &&
    typeof value.version === "number" &&
    typeof value.botId === "string" &&
    typeof value.text === "string" &&
    typeof value.sha256 === "string" &&
    (value.emailResult === undefined || typeof value.emailResult === "boolean") &&
    OCCURRENCE_STATES.includes(value.state as OccurrenceState) &&
    (value.messageId === null || typeof value.messageId === "string") &&
    (value.detail === null || typeof value.detail === "string") &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
}
