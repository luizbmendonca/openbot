import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import {
  FINAL_OCCURRENCE_STATES,
  type Occurrence,
  type OccurrenceTrigger,
  type Routine,
  type RoutineBoard,
  type RoutineDraft,
} from "../shared/routines";
import { isRecord } from "./protocol";
import { lastDailyOccurrence } from "./routine-schedule";
import type { RoutineState, RoutineStore } from "./routine-store";
import { RoutineWebhookServer, WEBHOOK_MAX_BYTES, WebhookError } from "./routine-webhook";

/** What the routine service needs from the agents: existence and an idempotent mailbox. */
export interface RoutinePort {
  botExists: (botId: string) => boolean;
  enqueue: (input: {
    botId: string;
    text: string;
    idempotencyKey: string;
  }) => Promise<{ messageId: string }>;
  /** The mailbox message already stored under this idempotency key, if any. */
  findDelivered: (idempotencyKey: string) => string | null;
  /**
   * Called once when an occurrence becomes delivered, by a delivery or by reconcile, after the
   * state was persisted. Errors are logged and never change the occurrence.
   */
  onDelivered?: (occurrence: Occurrence) => void | Promise<void>;
}

export interface RoutineServiceOptions {
  clock?: () => number;
  /** How often start() evaluates daily schedules. */
  tickMs?: number;
}

export interface WebhookReceipt {
  occurrenceId: string;
  identity: string;
  state: Occurrence["state"];
}

const MAX_TEXT = 100_000;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const OWNER_DELETED_DETAIL = "The routine's agent was deleted.";
const VERSION_CHANGED_DETAIL = "Routine changed; approve the new version.";
const ROUTINE_DELETED_DETAIL = "The routine was deleted.";
const STARTING_MESSAGE = "Routines are starting. Try again in a moment.";

/**
 * What an approval binds to: the exact version, agent, request and whether the result is sent by
 * e-mail. Occurrences stored before emailResult existed keep the digest of [version, botId, text],
 * and approve() compares against the stored digest, so they still validate.
 */
export function routineDigest(
  version: number,
  botId: string,
  text: string,
  emailResult: boolean,
): string {
  return createHash("sha256")
    .update(JSON.stringify([version, botId, text, emailResult]))
    .digest("hex");
}

/** The mailbox idempotency key of an occurrence. It never contains a colon. */
export function routineIdempotencyKey(routineId: string, occurrenceId: string): string {
  return `routine.${routineId}.${occurrenceId}`;
}

/**
 * Routines: a fixed request for one agent, delivered once per trigger into that agent's mailbox.
 * Electron-free; the clock and the agent side are injected.
 */
export class RoutineService {
  readonly #store: RoutineStore;
  readonly #port: RoutinePort;
  readonly #clock: () => number;
  readonly #listeners = new Set<(board: RoutineBoard) => void>();
  readonly #inFlight = new Set<Promise<unknown>>();
  readonly #openedAt: number;
  readonly #tickMs: number;
  readonly #webhook: RoutineWebhookServer;
  #webhookError: string | null = null;
  #webhookSync: Promise<void> = Promise.resolve();
  #timer: ReturnType<typeof setInterval> | null = null;
  #started = false;
  #stopped = false;

  constructor(store: RoutineStore, port: RoutinePort, options: RoutineServiceOptions = {}) {
    this.#store = store;
    this.#port = port;
    this.#clock = options.clock ?? Date.now;
    this.#tickMs = options.tickMs ?? 60_000;
    this.#openedAt = this.#clock();
    this.#webhook = new RoutineWebhookServer((id, body, signature) =>
      this.acceptWebhook(id, body, signature),
    );
  }

  onChanged(listener: (board: RoutineBoard) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  board(): RoutineBoard {
    const state = this.#store.state;
    return structuredClone({
      routines: [...state.routines].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      occurrences: [...state.occurrences].reverse(),
      webhook: { origin: this.#webhook.origin, error: this.#webhookError },
    });
  }

  async save(id: string | null, expectedVersion: number, input: RoutineDraft): Promise<Routine> {
    const draft = this.#validate(input);
    const now = this.#clock();
    const stamp = new Date(now).toISOString();
    const due: Occurrence[] = [];
    const routine = await this.#store.update((state) => {
      if (id === null) {
        if (expectedVersion !== 0) throw new Error("Invalid initial version.");
        const created: Routine = {
          ...draft,
          id: randomUUID(),
          version: 1,
          checkedAt: now,
          webhookKey: null,
          createdAt: stamp,
          updatedAt: stamp,
        };
        state.routines.push(created);
        return structuredClone(created);
      }
      const previous = requireRoutine(state, id);
      if (previous.version !== expectedVersion) {
        throw new Error("This routine has a newer version. Reload before saving.");
      }
      // A routine whose agent was deleted resumes from now: nothing it missed meanwhile runs.
      const reowned = previous.ownerDeleted === true;
      // An occurrence already due under the previous version is kept, with that version. Before
      // start() nothing is delivered, so the check is left to the first tick.
      if (this.#started && !reowned) {
        const pending = this.#collectDue(state, previous, now);
        if (pending) due.push(pending);
      }
      Object.assign(previous, draft, {
        version: previous.version + 1,
        checkedAt: reowned
          ? now
          : this.#started
            ? Math.max(previous.checkedAt, now)
            : previous.checkedAt,
        updatedAt: stamp,
      });
      delete previous.ownerDeleted;
      // An approval binds to one version: what waits for an older one can never be approved.
      for (const occurrence of state.occurrences) {
        if (occurrence.routineId !== previous.id || occurrence.state !== "awaiting-approval") {
          continue;
        }
        if (occurrence.version >= previous.version) continue;
        setState(occurrence, "cancelled", VERSION_CHANGED_DETAIL, now);
      }
      return structuredClone(previous);
    });
    this.#changed();
    await Promise.all(due.map((occurrence) => this.#track(this.#finishDelivery(occurrence))));
    return routine;
  }

  async delete(id: string): Promise<void> {
    await this.#store.update((state) => {
      requireRoutine(state, id);
      state.routines = state.routines.filter((routine) => routine.id !== id);
      // A delivery in flight records its own outcome; nothing else stays actionable.
      for (const occurrence of state.occurrences) {
        if (occurrence.routineId !== id) continue;
        if (occurrence.state !== "awaiting-approval" && occurrence.state !== "uncertain") continue;
        setState(occurrence, "cancelled", ROUTINE_DELETED_DETAIL, this.#clock());
      }
      for (const key of Object.keys(state.webhookEvents)) {
        if (key.startsWith(`${id}/`)) delete state.webhookEvents[key];
      }
    });
    this.#changed();
    await this.#syncWebhook();
  }

  /** Evaluates schedules now and every tick, and opens the webhook when a routine has a key. */
  async start(): Promise<void> {
    if (this.#started || this.#stopped) return;
    this.#started = true;
    await this.handleBotsChanged(null);
    this.#timer = setInterval(() => {
      void this.tick().catch((error) => console.error("Routine tick failed:", error));
    }, this.#tickMs);
    this.#timer.unref?.();
    await Promise.all([this.tick(), this.#syncWebhook()]);
  }

  /** Stops the schedule and the webhook, then waits for deliveries in flight. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#webhookSync.catch(() => undefined);
    await this.#webhook.close();
    await Promise.allSettled([...this.#inFlight]);
  }

  /**
   * Materializes the latest due daily occurrence of each scheduled routine, at most once. Only a
   * tick that created an occurrence is written: the persisted checkedAt may lag, which is safe
   * because an occurrence identity is created once.
   */
  async tick(): Promise<void> {
    if (this.#stopped || !this.#started) return;
    const now = this.#clock();
    const due: Occurrence[] = [];
    let created = false;
    await this.#store.update(
      (state) => {
        for (const routine of state.routines) {
          if (!routine.schedule || routine.ownerDeleted || now <= routine.checkedAt) continue;
          if (!this.#port.botExists(routine.botId)) continue;
          const before = state.occurrences.length;
          const occurrence = this.#collectDue(state, routine, now);
          if (occurrence) due.push(occurrence);
          if (state.occurrences.length !== before) created = true;
          routine.checkedAt = now;
        }
      },
      () => created,
    );
    if (due.length) this.#changed();
    await Promise.all(due.map((occurrence) => this.#track(this.#finishDelivery(occurrence))));
  }

  /**
   * The due occurrence of a routine between its last check and now, created at most once. Returns
   * it only when it was just created and must be delivered.
   */
  #collectDue(state: RoutineState, routine: Routine, now: number): Occurrence | null {
    const schedule = routine.schedule;
    if (!schedule || now <= routine.checkedAt) return null;
    // "skip" never runs what came due while the app was closed; whatever came due since it
    // opened runs, however far apart the ticks are.
    const from =
      schedule.missed === "skip"
        ? Math.max(routine.checkedAt, this.#openedAt - 1)
        : routine.checkedAt;
    const due = lastDailyOccurrence(schedule, from, now);
    if (!due) return null;
    const { occurrence, created } = this.#materialize(
      state,
      routine,
      "schedule",
      `daily.${schedule.zone}.${due.identity}`,
    );
    return created && occurrence.state === "delivering" ? occurrence : null;
  }

  /**
   * Applies the current agent list: a routine whose agent is gone stops its schedule and webhook
   * and cancels what was still waiting. Null reads the agents from the port.
   */
  async handleBotsChanged(bots: ReadonlyArray<{ id: string }> | null): Promise<void> {
    const exists = bots
      ? (botId: string) => bots.some((bot) => bot.id === botId)
      : this.#port.botExists;
    const orphaned = this.#store.state.routines.filter(
      (routine) => !routine.ownerDeleted && !exists(routine.botId),
    );
    if (!orphaned.length) return;
    const ids = new Set(orphaned.map((routine) => routine.id));
    await this.#store.update((state) => {
      for (const routine of state.routines) {
        if (!ids.has(routine.id)) continue;
        // The schedule is kept for when another agent is chosen; ownerDeleted stops it.
        routine.ownerDeleted = true;
        routine.webhookKey = null;
        routine.updatedAt = new Date(this.#clock()).toISOString();
      }
      for (const occurrence of state.occurrences) {
        if (!ids.has(occurrence.routineId)) continue;
        if (occurrence.state !== "awaiting-approval" && occurrence.state !== "uncertain") continue;
        setState(occurrence, "cancelled", OWNER_DELETED_DETAIL, this.#clock());
      }
    });
    this.#changed();
    await this.#syncWebhook();
  }

  /** Delivers an occurrence the user approved, only for the exact version they reviewed. */
  async approve(occurrenceId: string, sha256: string): Promise<Occurrence> {
    this.#requireStarted();
    const result = await this.#store.update((state) => {
      const occurrence = requireOccurrence(state, occurrenceId);
      if (occurrence.state !== "awaiting-approval") {
        throw new Error("This occurrence is not waiting for approval.");
      }
      if (sha256 !== occurrence.sha256) {
        throw new Error("The request changed. Review it again before approving.");
      }
      const routine = state.routines.find((candidate) => candidate.id === occurrence.routineId);
      if (!routine) throw new Error(ROUTINE_DELETED_DETAIL);
      this.#requireOwner(routine);
      if (routine.version !== occurrence.version) {
        setState(occurrence, "cancelled", VERSION_CHANGED_DETAIL, this.#clock());
        return { occurrence: structuredClone(occurrence), deliver: false };
      }
      setState(occurrence, "delivering", null, this.#clock());
      return { occurrence: structuredClone(occurrence), deliver: true };
    });
    this.#changed();
    if (!result.deliver) return result.occurrence;
    return this.#track(this.#finishDelivery(result.occurrence));
  }

  async reject(occurrenceId: string): Promise<Occurrence> {
    const occurrence = await this.#store.update((state) => {
      const current = requireOccurrence(state, occurrenceId);
      if (current.state !== "awaiting-approval") {
        throw new Error("This occurrence is not waiting for approval.");
      }
      setState(current, "cancelled", "Rejected.", this.#clock());
      return structuredClone(current);
    });
    this.#changed();
    return occurrence;
  }

  /**
   * Resolves a delivery the app lost track of: the mailbox already has it, or it is delivered now,
   * once, under the same idempotency key.
   */
  async reconcile(occurrenceId: string): Promise<Occurrence> {
    this.#requireStarted();
    const result = await this.#store.update((state) => {
      const occurrence = requireOccurrence(state, occurrenceId);
      if (occurrence.state !== "uncertain") {
        throw new Error("Only an uncertain delivery can be reconciled.");
      }
      const routine = state.routines.find((candidate) => candidate.id === occurrence.routineId);
      if (!routine) throw new Error(ROUTINE_DELETED_DETAIL);
      this.#requireOwner(routine);
      const messageId = this.#port.findDelivered(
        routineIdempotencyKey(occurrence.routineId, occurrence.id),
      );
      if (messageId) {
        occurrence.messageId = messageId;
        setState(occurrence, "delivered", "Found in the agent's conversation.", this.#clock());
        return { occurrence: structuredClone(occurrence), deliver: false };
      }
      setState(occurrence, "delivering", null, this.#clock());
      return { occurrence: structuredClone(occurrence), deliver: true };
    });
    this.#changed();
    if (!result.deliver) {
      await this.#notifyDelivered(result.occurrence);
      return result.occurrence;
    }
    return this.#track(this.#finishDelivery(result.occurrence));
  }

  /** Sets or clears the Ed25519 public key that signs this routine's webhook events. */
  async configureWebhook(id: string, pem: string | null): Promise<Routine> {
    let key: string | null = null;
    if (pem !== null) {
      const text = requiredText(pem, 4_096, "public key");
      if (!text.startsWith("-----BEGIN PUBLIC KEY-----")) {
        throw new Error("Paste an Ed25519 public key in SPKI PEM format.");
      }
      let publicKey: ReturnType<typeof createPublicKey>;
      try {
        publicKey = createPublicKey(text);
      } catch {
        throw new Error("Paste an Ed25519 public key in SPKI PEM format.");
      }
      if (publicKey.asymmetricKeyType !== "ed25519") {
        throw new Error("An Ed25519 public key is required.");
      }
      key = publicKey.export({ type: "spki", format: "pem" }).toString();
    }
    const routine = await this.#store.update((state) => {
      const current = requireRoutine(state, id);
      if (key) this.#requireOwner(current);
      current.webhookKey = key;
      current.updatedAt = new Date(this.#clock()).toISOString();
      return structuredClone(current);
    });
    await this.#syncWebhook();
    this.#changed();
    return routine;
  }

  /**
   * Accepts a signed event for a routine. The same event id returns the occurrence it created;
   * reusing it for another body is refused.
   */
  async acceptWebhook(id: string, body: Buffer, signature: string): Promise<WebhookReceipt> {
    if (this.#stopped) throw new WebhookError(503, "Routines are stopping.");
    if (!this.#started) throw new WebhookError(503, STARTING_MESSAGE);
    const routine = this.#store.state.routines.find((candidate) => candidate.id === id);
    if (
      !routine?.webhookKey ||
      routine.ownerDeleted ||
      !this.#port.botExists(routine.botId) ||
      body.length > WEBHOOK_MAX_BYTES ||
      !/^[\da-f]{128}$/i.test(signature) ||
      !verifySignature(body, routine.webhookKey, signature)
    ) {
      throw new WebhookError(403, "Invalid signature.");
    }
    let eventId: string;
    let routineId: unknown;
    try {
      const event: unknown = JSON.parse(body.toString("utf8"));
      const record = event && typeof event === "object" && !Array.isArray(event) ? event : null;
      const value = record ? Reflect.get(record, "id") : undefined;
      if (typeof value !== "string" || !UUID.test(value)) throw new Error("Invalid event id.");
      eventId = value.toLowerCase();
      routineId = record ? Reflect.get(record, "routineId") : undefined;
    } catch {
      throw new WebhookError(400, "The event must be JSON with a UUID id.");
    }
    // The signature covers the routine id, so an event signed for one routine never runs another.
    if (typeof routineId !== "string" || routineId.toLowerCase() !== id) {
      throw new WebhookError(403, "The event is signed for another routine.");
    }
    const bodyHash = createHash("sha256").update(body).digest("hex");
    const key = `${id}/${eventId}`;
    const { occurrence, created } = await this.#store.update((state) => {
      const seen = state.webhookEvents[key];
      if (seen) {
        if (seen.bodyHash !== bodyHash) {
          throw new WebhookError(409, "This event id was already used for a different event.");
        }
        return {
          occurrence: structuredClone(requireOccurrence(state, seen.occurrenceId)),
          created: false,
        };
      }
      const result = this.#materialize(
        state,
        requireRoutine(state, id),
        "webhook",
        `webhook.${eventId}`,
      );
      state.webhookEvents[key] = { bodyHash, occurrenceId: result.occurrence.id };
      return result;
    });
    this.#changed();
    const final =
      created && occurrence.state === "delivering"
        ? await this.#track(this.#finishDelivery(occurrence))
        : occurrence;
    return { occurrenceId: final.id, identity: final.identity, state: final.state };
  }

  /** Listens while some routine has a key and the service runs; closes otherwise. */
  #syncWebhook(): Promise<void> {
    this.#webhookSync = this.#webhookSync
      .catch(() => undefined)
      .then(async () => {
        const wanted =
          this.#started &&
          !this.#stopped &&
          this.#store.state.routines.some((routine) => routine.webhookKey);
        if (!wanted) {
          if (this.#webhook.listening) {
            await this.#webhook.close();
            this.#changed();
          }
          return;
        }
        if (this.#webhook.listening) return;
        try {
          const saved = this.#store.state.port ?? 0;
          let port: number;
          try {
            port = await this.#webhook.listen(saved);
          } catch (error) {
            // Another program took the saved port: open on a free one and show the new origin.
            if (saved === 0 || !isRecord(error) || error.code !== "EADDRINUSE") throw error;
            port = await this.#webhook.listen(0);
          }
          this.#webhookError = null;
          if (this.#store.state.port !== port) {
            await this.#store.update((state) => {
              state.port = port;
            });
          }
        } catch (error) {
          this.#webhookError = `Could not open the routine webhook: ${
            error instanceof Error ? error.message : String(error)
          }`;
        }
        this.#changed();
      });
    return this.#webhookSync;
  }

  /** Runs a routine by hand. The same requestId returns the same occurrence. */
  async fire(id: string, requestId: string): Promise<Occurrence> {
    if (typeof requestId !== "string" || !UUID.test(requestId)) {
      throw new Error("Invalid request id.");
    }
    this.#requireStarted();
    const routine = this.#store.state.routines.find((candidate) => candidate.id === id);
    if (!routine) throw new Error("Unknown routine.");
    this.#requireOwner(routine);
    return this.#trigger(id, "manual", `manual.${requestId.toLowerCase()}`);
  }

  async #trigger(id: string, trigger: OccurrenceTrigger, identity: string): Promise<Occurrence> {
    if (this.#stopped) throw new Error("Routines are stopping.");
    const { occurrence, created } = await this.#store.update((state) =>
      this.#materialize(state, requireRoutine(state, id), trigger, identity),
    );
    this.#changed();
    if (!created || occurrence.state !== "delivering") return occurrence;
    return this.#track(this.#finishDelivery(occurrence));
  }

  /** Creates the occurrence for (routine, identity), or returns the one that already exists. */
  #materialize(
    state: RoutineState,
    routine: Routine,
    trigger: OccurrenceTrigger,
    identity: string,
  ): { occurrence: Occurrence; created: boolean } {
    const existing = state.occurrences.find(
      (candidate) => candidate.routineId === routine.id && candidate.identity === identity,
    );
    if (existing) return { occurrence: structuredClone(existing), created: false };
    const stamp = new Date(this.#clock()).toISOString();
    const occurrence: Occurrence = {
      id: randomUUID(),
      routineId: routine.id,
      identity,
      trigger,
      version: routine.version,
      botId: routine.botId,
      text: routine.text,
      sha256: routineDigest(routine.version, routine.botId, routine.text, routine.emailResult),
      emailResult: routine.emailResult,
      state: routine.requiresApproval ? "awaiting-approval" : "delivering",
      messageId: null,
      detail: null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    state.occurrences.push(occurrence);
    return { occurrence: structuredClone(occurrence), created: true };
  }

  /** Enqueues an occurrence already persisted as delivering, then records the outcome. */
  async #finishDelivery(occurrence: Occurrence): Promise<Occurrence> {
    let outcome: { messageId: string } | { error: string };
    try {
      outcome = await this.#port.enqueue({
        botId: occurrence.botId,
        text: occurrence.text,
        idempotencyKey: routineIdempotencyKey(occurrence.routineId, occurrence.id),
      });
    } catch (error) {
      outcome = { error: error instanceof Error ? error.message : String(error) };
    }
    const { result, delivered } = await this.#store.update((state) => {
      const current = requireOccurrence(state, occurrence.id);
      if (current.state !== "delivering") {
        return { result: structuredClone(current), delivered: false };
      }
      if ("messageId" in outcome) {
        current.messageId = outcome.messageId;
        setState(current, "delivered", null, this.#clock());
      } else {
        setState(current, "failed", outcome.error.slice(0, 500), this.#clock());
      }
      return { result: structuredClone(current), delivered: "messageId" in outcome };
    });
    this.#changed();
    if (delivered) await this.#notifyDelivered(result);
    return result;
  }

  /** Tells the port an occurrence was just delivered; its failure never changes the occurrence. */
  async #notifyDelivered(occurrence: Occurrence): Promise<void> {
    if (!this.#port.onDelivered) return;
    try {
      await this.#port.onDelivered(structuredClone(occurrence));
    } catch (error) {
      console.error("Routine delivery listener failed:", error);
    }
  }

  #track<T>(task: Promise<T>): Promise<T> {
    this.#inFlight.add(task);
    void task.finally(() => this.#inFlight.delete(task)).catch(() => undefined);
    return task;
  }

  /** Nothing is delivered before start(): the agents may not be loaded yet. */
  #requireStarted(): void {
    if (!this.#started) throw new Error(STARTING_MESSAGE);
  }

  #requireOwner(routine: Routine): void {
    if (routine.ownerDeleted || !this.#port.botExists(routine.botId)) {
      throw new Error("The routine's agent no longer exists. Choose another agent.");
    }
  }

  #validate(input: RoutineDraft): RoutineDraft {
    if (!input || typeof input !== "object") throw new Error("Invalid routine.");
    const name = requiredText(input.name, 120, "routine name");
    if (typeof input.botId !== "string" || !input.botId.trim()) {
      throw new Error("Choose the agent that receives the request.");
    }
    if (!this.#port.botExists(input.botId)) throw new Error("Unknown agent.");
    const text = requiredText(input.text, MAX_TEXT, "request text");
    let schedule: RoutineDraft["schedule"] = null;
    if (input.schedule !== null && input.schedule !== undefined) {
      const { time, zone, missed } = input.schedule;
      if (
        typeof time !== "string" ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
        (missed !== "skip" && missed !== "latest")
      ) {
        throw new Error("Invalid daily schedule.");
      }
      const cleanZone = requiredText(zone, 100, "time zone");
      try {
        new Intl.DateTimeFormat("en", { timeZone: cleanZone });
      } catch {
        throw new Error("Unknown time zone.");
      }
      schedule = { time, zone: cleanZone, missed };
    }
    if (typeof input.requiresApproval !== "boolean") throw new Error("Invalid approval setting.");
    // Absent means off, so a caller from before e-mail results existed keeps working.
    const emailResult = input.emailResult ?? false;
    if (typeof emailResult !== "boolean") throw new Error("Invalid e-mail setting.");
    return {
      name,
      botId: input.botId,
      text,
      schedule,
      requiresApproval: input.requiresApproval,
      emailResult,
    };
  }

  #changed(): void {
    if (!this.#listeners.size) return;
    const board = this.board();
    for (const listener of this.#listeners) listener(board);
  }
}

function verifySignature(body: Buffer, key: string, signature: string): boolean {
  try {
    return verify(null, body, key, Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

function requireRoutine(state: RoutineState, id: string): Routine {
  const routine = state.routines.find((candidate) => candidate.id === id);
  if (!routine) throw new Error("Unknown routine.");
  return routine;
}

function requireOccurrence(state: RoutineState, id: string): Occurrence {
  const occurrence = state.occurrences.find((candidate) => candidate.id === id);
  if (!occurrence) throw new Error("Unknown occurrence.");
  return occurrence;
}

function setState(
  occurrence: Occurrence,
  next: Occurrence["state"],
  detail: string | null,
  now: number,
): void {
  occurrence.state = next;
  occurrence.detail = detail;
  occurrence.updatedAt = new Date(now).toISOString();
}

export function isFinal(occurrence: Occurrence): boolean {
  return FINAL_OCCURRENCE_STATES.includes(occurrence.state);
}

function requiredText(value: unknown, max: number, label: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(`The ${label} is required.`);
  if (text.length > max) throw new Error(`The ${label} is too long.`);
  return text;
}
