import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  GROUP_ACTION_KINDS,
  GROUP_ACTION_STATES,
  GROUP_STATES,
  type Group,
  PARTICIPATION_KINDS,
  type PendingAction,
} from "../shared/groups";
import { isNewerStateVersion } from "../shared/state-version";
import { isRecord } from "./protocol";

/** Highest state file version this build reads and writes; listed in src/main/profile-compat.ts. */
export const GROUP_STATE_VERSION = 1;
export const GROUPS_FILE = "groups.json";

export interface GroupStoreState {
  version: typeof GROUP_STATE_VERSION;
  /** In creation order. */
  groups: Group[];
}

function emptyState(): GroupStoreState {
  return { version: GROUP_STATE_VERSION, groups: [] };
}

/**
 * Persists groups in userData/groups.json. Every update runs alone (one serialized write queue):
 * the next starts only after the previous one was written, and a failed write restores the state
 * it started from. A corrupt file is moved aside (quarantined) and the list starts empty; a file
 * from a newer Bastion is never read nor overwritten.
 */
export class GroupStore {
  readonly #statePath: string;
  #state: GroupStoreState = emptyState();
  #queue: Promise<unknown> = Promise.resolve();
  #blocked: Error | null = null;
  #quarantinedPath: string | null = null;

  readonly #rename: typeof rename;

  constructor(userDataPath: string, options: { rename?: typeof rename } = {}) {
    this.#statePath = join(userDataPath, GROUPS_FILE);
    this.#rename = options.rename ?? rename;
  }

  /** Why the store refuses to write, when it does. */
  get blocked(): Error | null {
    return this.#blocked;
  }

  get path(): string {
    return this.#statePath;
  }

  /** Where a corrupt file was moved on load; null when none. */
  get quarantinedPath(): string | null {
    return this.#quarantinedPath;
  }

  /** The live state. Callers must not mutate it outside update(). */
  get state(): Readonly<GroupStoreState> {
    return this.#state;
  }

  /**
   * Reads groups.json. A missing file starts empty. A corrupt file is moved aside and the list
   * starts empty; any other failure (unreadable file, a quarantine that could not move it, a file
   * from a newer Bastion) blocks every later write, so nothing the person had is overwritten.
   */
  async load(): Promise<void> {
    try {
      await this.#load();
    } catch (error) {
      this.#blocked ??= error instanceof Error ? error : new Error(String(error));
      throw this.#blocked;
    }
  }

  async #load(): Promise<void> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    let raw: string;
    try {
      raw = await readFile(this.#statePath, "utf8");
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") {
        this.#state = emptyState();
        return;
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    if (isRecord(parsed) && isNewerStateVersion(parsed.version, GROUP_STATE_VERSION)) {
      this.#blocked = new Error(
        "Groups were saved by a newer version of Bastion; refusing to read or overwrite them.",
      );
      throw this.#blocked;
    }
    if (!isStoredState(parsed)) {
      const quarantine = `${this.#statePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      // If the file cannot be moved aside, load fails and nothing is ever written over it.
      await this.#rename(this.#statePath, quarantine);
      this.#quarantinedPath = quarantine;
      this.#state = emptyState();
      return;
    }
    this.#state = structuredClone(parsed);
    // A card whose shape this build doesn't know is dropped, never shown half or run.
    const dropped = dropInvalidActions(this.#state);
    if (dropped > 0) {
      console.warn(
        `Groups: set aside ${dropped} saved action card(s) this version of Bastion can't read.`,
      );
    }
    // A round cannot survive a restart: it comes back paused, in the same order, never repeated.
    if (recoverAfterRestart(this.#state)) await this.#write(this.#state);
  }

  /** Runs one change against the state and persists it; rolls back if either fails. */
  update<T>(change: (state: GroupStoreState) => T): Promise<T> {
    const run = this.#queue.then(async () => {
      if (this.#blocked) throw this.#blocked;
      const previous = structuredClone(this.#state);
      try {
        const result = change(this.#state);
        await this.#write(this.#state);
        return result;
      } catch (error) {
        this.#state = previous;
        throw error;
      }
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #write(state: GroupStoreState): Promise<void> {
    const serialized = `${JSON.stringify(state, null, 2)}\n`;
    const temporaryPath = `${this.#statePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, this.#statePath);
  }
}

/**
 * After a restart: a running group and its round come back paused; a call that was pending or
 * running has no live provider turn any more, so it ends as discarded (its utterance, if one was
 * published under its id, stays and is never published twice); a discarded one is added to its
 * round's usage as a call whose tokens are unknown. Returns true when anything changed.
 */
export function recoverAfterRestart(state: GroupStoreState): boolean {
  let changed = false;
  for (const group of state.groups) {
    if (group.state === "running" || group.state === "waiting") {
      group.state = "paused";
      changed = true;
    }
    for (const round of group.rounds) {
      if (round.state !== "running") continue;
      round.state = "paused";
      round.callId = null;
      changed = true;
    }
    for (const call of group.calls) {
      if (call.state !== "pending" && call.state !== "running") continue;
      const published = group.utterances.some((utterance) => utterance.id === call.id);
      call.state = published ? "published" : "discarded";
      call.endedAt ??= call.startedAt;
      if (!published) {
        // It ran (and may have used tokens) but its outcome was never recorded: it counts as a
        // call whose usage is unknown.
        const round = group.rounds.find((candidate) => candidate.id === call.roundId);
        if (round) {
          round.usage.utterances += 1;
          round.usage.unreportedCalls += 1;
        }
      }
      changed = true;
    }
  }
  return changed;
}

/** Hands out the group's next sequence number; call only inside update(). */
export function takeSeq(group: Group): number {
  const seq = group.nextSeq;
  group.nextSeq += 1;
  return seq;
}

/**
 * Removes the saved actions whose shape is not one this build reads (an unknown kind or state, a
 * missing field, a bad timestamp). Returns how many were removed.
 */
export function dropInvalidActions(state: GroupStoreState): number {
  let dropped = 0;
  for (const group of state.groups) {
    const kept = group.actions.filter(isStoredAction);
    dropped += group.actions.length - kept.length;
    group.actions = kept;
  }
  return dropped;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isNullable<T>(value: unknown, check: (item: unknown) => item is T): value is T | null {
  return value === null || check(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStoredRequest(value: unknown): value is PendingAction["request"] {
  if (!isRecord(value) || !(GROUP_ACTION_KINDS as readonly unknown[]).includes(value.kind)) {
    return false;
  }
  switch (value.kind as PendingAction["request"]["kind"]) {
    case "send_email":
      return (
        Array.isArray(value.to) &&
        value.to.length > 0 &&
        value.to.every(isString) &&
        isString(value.subject) &&
        isString(value.body)
      );
    case "connection_write":
      return isString(value.connectionId) && isString(value.tool) && isRecord(value.args);
    case "run_workflow":
      return (
        isString(value.workflowId) && (value.routineId === undefined || isString(value.routineId))
      );
    case "run_routine":
      return isString(value.routineId);
  }
}

function isStoredAction(value: unknown): value is PendingAction {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isNullable(value.roundId, isString) &&
    isNullable(value.callId, isString) &&
    isString(value.participationId) &&
    isString(value.proposedBy) &&
    isStoredRequest(value.request) &&
    isNullable(value.target, isString) &&
    (GROUP_ACTION_STATES as readonly unknown[]).includes(value.state) &&
    isNullable(value.detail, isString) &&
    isNullable(value.resultRef, isString) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.expiresAt) &&
    isNullable(value.decidedAt, isTimestamp) &&
    isNullable(value.resolvedAt, isTimestamp)
  );
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isStoredGroup(value: unknown): value is Group {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    (GROUP_STATES as readonly unknown[]).includes(value.state) &&
    isCount(value.nextSeq) &&
    isCount(value.revision) &&
    isCount(value.generation) &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string" &&
    Array.isArray(value.participations) &&
    value.participations.every(
      (item) =>
        isRecord(item) &&
        typeof item.id === "string" &&
        typeof item.botId === "string" &&
        (PARTICIPATION_KINDS as readonly unknown[]).includes(item.kind) &&
        isRecord(item.identity),
    ) &&
    Array.isArray(value.excerpts) &&
    Array.isArray(value.utterances) &&
    value.utterances.every((item) => isRecord(item) && isCount(item.seq)) &&
    Array.isArray(value.rounds) &&
    Array.isArray(value.actions) &&
    Array.isArray(value.calls)
  );
}

function isStoredState(value: unknown): value is GroupStoreState {
  return (
    isRecord(value) &&
    value.version === GROUP_STATE_VERSION &&
    Array.isArray(value.groups) &&
    value.groups.every(isStoredGroup) &&
    new Set(value.groups.map((group) => (group as Group).id)).size === value.groups.length
  );
}
