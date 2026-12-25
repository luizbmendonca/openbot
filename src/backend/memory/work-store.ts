import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { AgentProviderId } from "../../shared/ipc";
import { isAgentProviderId } from "../../shared/providers";
import { isRecord } from "../protocol";
import { localTime } from "./clock";

/**
 * What the memory work done outside the conversation may spend and has spent today, for the whole
 * app: userData/memory-work.json. It holds ids, counts and times, never a text or a name.
 *
 * What a run may cost is written as spent before its call, and replaced by what it did cost after
 * it, so a crash in between never loses a cost. When the file cannot be read or written, or is
 * from a newer version, nothing runs and the file is left as it is.
 */

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const MEMORY_WORK_STATE_VERSION = 1;
export const MEMORY_WORK_FILE = "memory-work.json";

/** Tokens a day for all agents together, input (cached included) plus output. */
export const MEMORY_WORK_DAILY_LIMIT = 100_000;
export const MEMORY_WORK_DAILY_LIMITS = [50_000, 100_000, 200_000, 500_000] as const;

export interface MemoryWorkSettings {
  enabled: boolean;
  dailyLimitTokens: number;
}

/**
 * When upkeep was last switched on, in epoch milliseconds: `at` by the clock of memory, which
 * dates what is recorded, and `systemAt` by the system's, which dates the messages of the queue.
 * They are one clock, unless a test gives memory another.
 */
export interface MemorySwitchOn {
  at: number;
  systemAt: number;
}

const RUN_OUTCOMES = ["running", "done", "nothing", "failed", "stopped"] as const;
/** `done`: it changed notes. `nothing`: a valid answer that changed none. */
export type MemoryWorkOutcome = (typeof RUN_OUTCOMES)[number];

/** What a run was for, when it was not for notes. */
export type MemoryWorkKind = "labels";

export interface MemoryWorkRun {
  id: string;
  /**
   * Absent for notes. A build that knows only those reads the file all the same, and counts the
   * run in the day's sum: that is why the file's version did not go up.
   */
  work?: MemoryWorkKind;
  /** Null once the agent was deleted: its cost still counts today. */
  botId: string | null;
  provider: AgentProviderId;
  model: string;
  /** Epoch milliseconds. */
  startedAt: number;
  /** Null while it runs, and for a run that a crash cut. */
  endedAt: number | null;
  /** While it runs, what was set aside for it. */
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
  accepted: number;
  discarded: number;
  outcome: MemoryWorkOutcome;
}

interface MemoryWorkState {
  version: typeof MEMORY_WORK_STATE_VERSION;
  settings: MemoryWorkSettings;
  /** The local day `runs` belong to: `YYYY-MM-DD`. */
  day: string;
  runs: MemoryWorkRun[];
  /** Agents with something left to read when the app closes. */
  waiting: string[];
  /**
   * Agents whose record still holds, after their cursor, what was said while upkeep was off: none
   * of them runs until its cursor was put past that. Written in the step that switches upkeep on,
   * so neither a crash nor a record that cannot be opened ever lets it be read. Absent when none.
   */
  starting?: string[];
  /**
   * What was said before this is never sent. Written in the step that switches upkeep on; absent
   * while it was never switched off.
   */
  switchedOn?: MemorySwitchOn;
}

/**
 * The file as it is now, or `usable: false` when nothing may run because of it: it cannot be read,
 * or its last write failed. `settings` are the person's, when it could be read.
 */
export type MemoryWorkView =
  | { usable: false; settings?: MemoryWorkSettings }
  | ({ usable: true } & UsableView);

interface UsableView {
  settings: MemoryWorkSettings;
  day: string;
  runs: MemoryWorkRun[];
  waiting: string[];
  /** Agents that may not run before their cursor passes what was said while upkeep was off. */
  starting?: string[];
  switchedOn?: MemorySwitchOn;
  usedTokens: number;
  /** Some of `usedTokens` is an estimate. */
  estimated: boolean;
  /**
   * The last request for notes did not fit in what is left of today; one for labels never says so.
   * Not kept across a restart.
   */
  limitReached: boolean;
}

export type MemoryWorkReservation =
  | { ok: true; id: string }
  /**
   * `off`: switched off. `limit`: notes that do not fit today. `share`: labels that do not fit in
   * what they may take of the day, or in what is left of it; notes may still. `busy`: another run is
   * under way.
   */
  | { ok: false; reason: "off" | "limit" | "share" | "busy" | "unusable" };

export interface MemoryWorkSettlement {
  outcome: Exclude<MemoryWorkOutcome, "running">;
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
  accepted: number;
  discarded: number;
}

export function isMemoryWorkLimit(value: unknown): value is number {
  return (MEMORY_WORK_DAILY_LIMITS as readonly unknown[]).includes(value);
}

/** What every store of this process on one file shares: their changes run one after another. */
interface SharedFile {
  queue: Promise<unknown>;
  /** Runs under way in this process. Any other `running` row was cut by a crash. */
  live: Set<string>;
  /** The day on which a run for notes did not fit. */
  limitDay: string | null;
  /** The last write of the file failed: no run can be written down, so none can start. */
  unwritten: boolean;
}

const sharedFiles = new Map<string, SharedFile>();

/** No detail: a path or a content must never reach a log. */
export class MemoryWorkUnusableError extends Error {
  constructor() {
    super("The memory upkeep file cannot be used.");
    this.name = "MemoryWorkUnusableError";
  }
}

export class MemoryWorkStore {
  readonly #path: string;
  readonly #now: () => number;
  readonly #timeZone: string;
  readonly #shared: SharedFile;

  constructor(userDataPath: string, clock: { now: () => number; timeZone: string }) {
    this.#path = resolve(join(userDataPath, MEMORY_WORK_FILE));
    this.#now = clock.now;
    this.#timeZone = clock.timeZone;
    const shared = sharedFiles.get(this.#path) ?? {
      queue: Promise.resolve(),
      live: new Set<string>(),
      limitDay: null,
      unwritten: false,
    };
    sharedFiles.set(this.#path, shared);
    this.#shared = shared;
  }

  get path(): string {
    return this.#path;
  }

  /** Never rejects, and never writes. */
  async read(): Promise<MemoryWorkView> {
    try {
      return await this.#alone(async () => this.#view(await this.#load()));
    } catch {
      return { usable: false };
    }
  }

  /**
   * The same, after trying the file again when its last write failed: nothing else may write it
   * while nothing runs. Never rejects.
   */
  async retried(): Promise<MemoryWorkView> {
    if (this.#shared.unwritten) await this.#change(() => true).catch(() => undefined);
    return this.read();
  }

  /**
   * Rejects with a TypeError for a value that is not a choice; then nothing changes. When it
   * switches upkeep on, the time of that and `agents`, all that have a record, in `starting`, go
   * in the same write, and nothing waits any more.
   */
  async updateSettings(
    change: Partial<MemoryWorkSettings>,
    agents: readonly string[] = [],
  ): Promise<MemoryWorkView> {
    const { enabled, dailyLimitTokens } = change;
    if (enabled !== undefined && typeof enabled !== "boolean") {
      throw new TypeError("Invalid memory upkeep switch.");
    }
    if (dailyLimitTokens !== undefined && !isMemoryWorkLimit(dailyLimitTokens)) {
      throw new TypeError("Invalid memory upkeep limit.");
    }
    // Now, not when its turn to be written comes: what is said meanwhile is said with it on.
    const switchedOn = { at: Math.floor(this.#now()), systemAt: Date.now() };
    const written = await this.#change((state) => {
      if (enabled === true && !state.settings.enabled) {
        state.switchedOn = switchedOn;
        state.starting = [...new Set([...(state.starting ?? []), ...agents])];
        state.waiting = [];
      }
      if (enabled !== undefined) state.settings.enabled = enabled;
      if (dailyLimitTokens !== undefined && dailyLimitTokens !== state.settings.dailyLimitTokens) {
        state.settings.dailyLimitTokens = dailyLimitTokens;
        this.#shared.limitDay = null;
      }
      return state;
    });
    // Only now: that it was written is part of what the view says.
    return this.#view(written);
  }

  /**
   * Writes a run down as begun, with what it may cost as already spent: `estimate`, or what the
   * last run of the same work on the same provider that cost something cost today when that is more.
   * For labels, without one of those, the last run of any work tells; for notes, never one for
   * labels. `share` is how much of the day, from 0 to 1, all runs of this work may take together.
   * Only notes that do not fit end the day's upkeep. Without an `ok` nothing may be sent. Never
   * rejects.
   */
  async reserve(run: {
    botId: string;
    provider: AgentProviderId;
    model: string;
    estimate: number;
    work?: MemoryWorkKind;
    share?: number;
  }): Promise<MemoryWorkReservation> {
    const id = randomUUID();
    let refused: "off" | "limit" | "share" | "busy" | null = null;
    try {
      await this.#change((state) => {
        const paid = state.runs.filter(
          // One that sent nothing says nothing of what the next one costs.
          (one) => one.provider === run.provider && tokensOf(one) > 0,
        );
        // One for labels can cost much more than short notes do: it says nothing of what these cost.
        const last =
          paid.findLast(({ work }) => work === run.work) ?? (run.work ? paid.at(-1) : undefined);
        const needed = Math.max(Math.ceil(run.estimate), last ? tokensOf(last) : 0);
        const { dailyLimitTokens } = state.settings;
        const ofThisWork = usedBy(state.runs.filter(({ work }) => work === run.work));
        if (!state.settings.enabled) refused = "off";
        else if (state.runs.some(({ outcome }) => outcome === "running")) refused = "busy";
        else if (
          run.share !== undefined &&
          !(needed <= dailyLimitTokens * run.share - ofThisWork)
        ) {
          // Before the day's limit, and without a word of it: notes may still fit.
          refused = "share";
        } else if (!(needed <= dailyLimitTokens - usedBy(state.runs))) {
          // Labels need more than short notes do: what is too little for them may do for those.
          refused = run.work === "labels" ? "share" : "limit";
          if (refused === "limit") this.#shared.limitDay = state.day;
        }
        if (refused) return false;
        state.runs.push({
          id,
          ...(run.work ? { work: run.work } : {}),
          botId: run.botId,
          provider: run.provider,
          model: run.model,
          startedAt: this.#now(),
          endedAt: null,
          inputTokens: needed,
          outputTokens: 0,
          estimated: true,
          accepted: 0,
          discarded: 0,
          outcome: "running",
        });
        // Before the write: a reader in between must not take the row for one cut by a crash.
        this.#shared.live.add(id);
        return true;
      });
    } catch {
      this.#shared.live.delete(id);
      return { ok: false, reason: "unusable" };
    }
    if (refused) return { ok: false, reason: refused };
    this.#shared.limitDay = null;
    return { ok: true, id };
  }

  /**
   * Replaces what was set aside for a run by what it cost. Never rejects; false when it could not
   * be written, or holds a number that would make the file unusable: what was set aside then stays
   * as spent.
   */
  async settle(id: string, result: MemoryWorkSettlement): Promise<boolean> {
    try {
      return await this.#change((state) => {
        const run = state.runs.find((candidate) => candidate.id === id);
        if (!run) return false;
        const settled = {
          ...run,
          outcome: result.outcome,
          inputTokens: Math.ceil(result.inputTokens),
          outputTokens: Math.ceil(result.outputTokens),
          estimated: result.estimated,
          accepted: result.accepted,
          discarded: result.discarded,
          endedAt: this.#now(),
        };
        if (!isStoredRun(settled)) return false;
        Object.assign(run, settled);
        return true;
      });
    } catch {
      return false;
    } finally {
      this.#shared.live.delete(id);
    }
  }

  /**
   * Adds an agent to those with something left to read, or takes it out. One that is there keeps
   * its place, unless it is to be `last`: it was served, and the others come first. Never rejects.
   */
  async setWaiting(
    botId: string,
    waiting: boolean,
    { last = false }: { last?: boolean } = {},
  ): Promise<boolean> {
    try {
      await this.#change((state) => {
        const moves = waiting && last && state.waiting.at(-1) !== botId;
        if (state.waiting.includes(botId) === waiting && !moves) return false;
        state.waiting = state.waiting.filter((id) => id !== botId);
        if (waiting) state.waiting.push(botId);
        return true;
      });
      return true;
    } catch {
      return false;
    }
  }

  /** The agent's cursor is past what was said while upkeep was off. Never rejects. */
  async setStarted(botId: string): Promise<boolean> {
    try {
      await this.#change((state) => {
        if (!state.starting?.includes(botId)) return false;
        state.starting = state.starting.filter((id) => id !== botId);
        return true;
      });
      return true;
    } catch {
      return false;
    }
  }

  /** A deleted agent: today's cost stays, without saying whose it was. Never rejects. */
  async forget(botId: string): Promise<boolean> {
    try {
      await this.#change((state) => {
        const known =
          state.waiting.includes(botId) ||
          state.starting?.includes(botId) ||
          state.runs.some((run) => run.botId === botId);
        state.waiting = state.waiting.filter((id) => id !== botId);
        state.starting = state.starting?.filter((id) => id !== botId);
        for (const run of state.runs) if (run.botId === botId) run.botId = null;
        return known === true;
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Runs one piece of work at a time over the file, across the stores of this process. */
  #alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#shared.queue.then(work);
    this.#shared.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Changes the file as it is on disk now: no store keeps a copy that could be older. A change
   * that returns false writes nothing.
   */
  #change<T>(change: (state: MemoryWorkState) => T): Promise<T> {
    return this.#alone(async () => {
      const state = await this.#load();
      const result = change(state);
      if (result !== false) await this.#write(state);
      return result;
    });
  }

  async #load(): Promise<MemoryWorkState> {
    const today = localTime(this.#now(), this.#timeZone).date;
    let text: string;
    try {
      text = await readFile(this.#path, "utf8");
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw new MemoryWorkUnusableError();
      return {
        version: MEMORY_WORK_STATE_VERSION,
        settings: { enabled: true, dailyLimitTokens: MEMORY_WORK_DAILY_LIMIT },
        day: today,
        runs: [],
        waiting: [],
      };
    }
    let state: unknown;
    try {
      state = JSON.parse(text);
    } catch {
      throw new MemoryWorkUnusableError();
    }
    if (!isStoredState(state)) throw new MemoryWorkUnusableError();
    const { live } = this.#shared;
    // Only a later date opens a new day: a clock set back gives no new budget. A run under way
    // goes on into the new day with its cost.
    if (today > state.day) {
      state.day = today;
      state.runs = state.runs.filter(({ id }) => live.has(id));
    }
    for (const run of state.runs) {
      if (run.outcome === "running" && !live.has(run.id)) run.outcome = "stopped";
    }
    return state;
  }

  async #write(state: MemoryWorkState): Promise<void> {
    if (!state.starting?.length) delete state.starting;
    const temporaryPath = `${this.#path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
      await writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryPath, this.#path);
      this.#shared.unwritten = false;
    } catch {
      this.#shared.unwritten = true;
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw new MemoryWorkUnusableError();
    }
  }

  #view(state: MemoryWorkState): MemoryWorkView {
    const { settings, day, runs, waiting, starting, switchedOn } = structuredClone(state);
    if (this.#shared.unwritten) return { usable: false, settings };
    return {
      usable: true,
      settings,
      day,
      runs,
      waiting,
      ...(starting?.length ? { starting } : {}),
      ...(switchedOn ? { switchedOn } : {}),
      usedTokens: usedBy(runs),
      estimated: runs.some((run) => run.estimated && tokensOf(run) > 0),
      limitReached: this.#shared.limitDay === day,
    };
  }
}

function tokensOf(run: Pick<MemoryWorkRun, "inputTokens" | "outputTokens">): number {
  return run.inputTokens + run.outputTokens;
}

function usedBy(runs: readonly MemoryWorkRun[]): number {
  return runs.reduce((sum, run) => sum + tokensOf(run), 0);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isStoredState(value: unknown): value is MemoryWorkState {
  return (
    isRecord(value) &&
    value.version === MEMORY_WORK_STATE_VERSION &&
    isRecord(value.settings) &&
    typeof value.settings.enabled === "boolean" &&
    isCount(value.settings.dailyLimitTokens) &&
    typeof value.day === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value.day) &&
    Array.isArray(value.runs) &&
    value.runs.every(isStoredRun) &&
    Array.isArray(value.waiting) &&
    value.waiting.every((id) => typeof id === "string") &&
    (value.starting === undefined ||
      (Array.isArray(value.starting) && value.starting.every((id) => typeof id === "string"))) &&
    (value.switchedOn === undefined ||
      (isRecord(value.switchedOn) &&
        Number.isFinite(value.switchedOn.at) &&
        Number.isFinite(value.switchedOn.systemAt)))
  );
}

function isStoredRun(value: unknown): value is MemoryWorkRun {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.botId === null || typeof value.botId === "string") &&
    isAgentProviderId(value.provider) &&
    typeof value.model === "string" &&
    typeof value.startedAt === "number" &&
    (value.endedAt === null || typeof value.endedAt === "number") &&
    isCount(value.inputTokens) &&
    isCount(value.outputTokens) &&
    typeof value.estimated === "boolean" &&
    isCount(value.accepted) &&
    isCount(value.discarded) &&
    (RUN_OUTCOMES as readonly unknown[]).includes(value.outcome)
  );
}
