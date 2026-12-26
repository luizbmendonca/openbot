import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  EmailReceipt,
  EmailSend,
  EmailSendSource,
  EmailSendState,
  EmailWaitingFor,
  VaultKind,
} from "../shared/email";
import { isRecord } from "./protocol";

/** The connected account. secretCipher is the vault's ciphertext; plaintext never reaches disk. */
export interface StoredConnector {
  account: string;
  secretCipher: string;
  vaultKind: VaultKind;
  verifiedAt: string;
}

/**
 * Highest state file version this build reads and writes; listed in src/main/profile-compat.ts.
 * Version 2 added sends of workflow results. A version 1 file has the same shape without them and
 * is read as it is; it is written as version 2 from the first change on. Version 3 added sends a
 * group proposed and the person confirmed; versions 1 and 2 are read as they are.
 */
export const PUBLICATION_STATE_VERSION = 3;

export interface PublicationState {
  version: typeof PUBLICATION_STATE_VERSION;
  connector: StoredConnector | null;
  sends: EmailSend[];
}

export const SEND_RESTART_DETAIL = "App restarted during send; check Gmail before sending again.";

const STATES: readonly EmailSendState[] = [
  "waiting",
  "sending",
  "sent",
  "failed",
  "uncertain",
  "cancelled",
];
const WAITING: readonly EmailWaitingFor[] = ["reply", "connector", "confirmation"];
const VAULT_KINDS: readonly VaultKind[] = ["os", "basic", "none"];
const TRIGGERS = ["manual", "schedule", "webhook"];

function emptyState(): PublicationState {
  return { version: PUBLICATION_STATE_VERSION, connector: null, sends: [] };
}

/**
 * Persists the Gmail connector and every email send in userData/publication.json (0600). Updates
 * run one at a time; a failed write restores the state the update started from. An unreadable
 * file is never overwritten.
 */
export class PublicationStore {
  readonly #statePath: string;
  #state: PublicationState = emptyState();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(userDataPath: string) {
    this.#statePath = join(userDataPath, "publication.json");
  }

  get path(): string {
    return this.#statePath;
  }

  /** The live state. Callers must not mutate it outside update(). */
  get state(): Readonly<PublicationState> {
    return this.#state;
  }

  async load(): Promise<void> {
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    this.#state = await this.#readState();
    // Sends stored before lastAttemptAt existed: their attempt is long past.
    for (const send of this.#state.sends) {
      send.lastAttemptAt ??= null;
      send.proposedTo ??= null;
      // A group send's confirmation stored before proposedFrom: proposedTo named the account.
      // Since then both are always set together, so a proposedTo without proposedFrom is one of
      // those, even when the group addressed it to the sending account itself.
      if (send.source.kind === "group" && send.proposedTo !== null && send.proposedFrom == null) {
        send.proposedFrom = send.proposedTo;
        send.proposedTo = send.source.recipients.join(", ");
      }
      send.proposedFrom ??= null;
    }
    // Whether Gmail accepted a send cut by a restart is unknown: it must be checked, not resent.
    let interrupted = false;
    for (const send of this.#state.sends) {
      if (send.state !== "sending") continue;
      send.state = "uncertain";
      send.detail = SEND_RESTART_DETAIL;
      send.notFoundAt = null;
      send.updatedAt = new Date().toISOString();
      interrupted = true;
    }
    if (interrupted) await this.#write(this.#state);
  }

  update<T>(change: (state: PublicationState) => T): Promise<T> {
    const run = this.#queue.then(async () => {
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

  async #readState(): Promise<PublicationState> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#statePath, "utf8"));
      if (!isStoredState(parsed)) {
        throw new Error(
          "Email publication state is corrupt or from a newer version; refusing to overwrite it.",
        );
      }
      // Nothing to migrate from version 1: only the version it is written under changes.
      return { ...structuredClone(parsed), version: PUBLICATION_STATE_VERSION };
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return emptyState();
      throw error;
    }
  }

  async #write(state: PublicationState): Promise<void> {
    const serialized = `${JSON.stringify(state, null, 2)}\n`;
    const temporaryPath = `${this.#statePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, this.#statePath);
    await chmod(this.#statePath, 0o600).catch(() => undefined);
  }
}

const isString = (value: unknown): value is string => typeof value === "string";
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

function isStoredState(value: unknown): value is PublicationState {
  return (
    isRecord(value) &&
    (value.version === 1 || value.version === 2 || value.version === PUBLICATION_STATE_VERSION) &&
    (value.connector === null || isConnector(value.connector)) &&
    Array.isArray(value.sends) &&
    value.sends.every(isSend)
  );
}

function isConnector(value: unknown): value is StoredConnector {
  return (
    isRecord(value) &&
    isString(value.account) &&
    isString(value.secretCipher) &&
    VAULT_KINDS.includes(value.vaultKind as VaultKind) &&
    isString(value.verifiedAt)
  );
}

function isSource(value: unknown): value is EmailSendSource {
  if (!isRecord(value)) return false;
  if (value.kind === "conversation") return isString(value.botId) && isString(value.botName);
  if (value.kind === "workflow") {
    return isString(value.workflowId) && isString(value.workflowName) && isString(value.runId);
  }
  if (value.kind === "group") {
    return (
      isString(value.groupId) &&
      isString(value.groupTitle) &&
      isString(value.actionId) &&
      isString(value.proposedBy) &&
      isString(value.subject) &&
      Array.isArray(value.recipients) &&
      value.recipients.length > 0 &&
      value.recipients.every(isString)
    );
  }
  return (
    value.kind === "routine" &&
    isString(value.routineId) &&
    isString(value.routineName) &&
    isString(value.occurrenceId) &&
    TRIGGERS.includes(value.trigger as string) &&
    isString(value.identity)
  );
}

function isReceipt(value: unknown): value is EmailReceipt {
  return (
    isRecord(value) &&
    isString(value.account) &&
    isString(value.to) &&
    isString(value.acceptedAt) &&
    isNullableString(value.gmailId)
  );
}

function isSend(value: unknown): value is EmailSend {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isString(value.key) &&
    (value.kind === "routine" ||
      value.kind === "conversation" ||
      value.kind === "workflow" ||
      value.kind === "group") &&
    isSource(value.source) &&
    value.source.kind === value.kind &&
    isString(value.botId) &&
    isNullableString(value.mailboxMessageId) &&
    isNullableString(value.replyMessageId) &&
    isNullableString(value.text) &&
    isNullableString(value.textSha256) &&
    isNullableString(value.account) &&
    isNullableString(value.to) &&
    (value.proposedTo === undefined || isNullableString(value.proposedTo)) &&
    (value.proposedFrom === undefined || isNullableString(value.proposedFrom)) &&
    isNullableString(value.rfcMessageId) &&
    STATES.includes(value.state as EmailSendState) &&
    (value.waitingFor === null || WAITING.includes(value.waitingFor as EmailWaitingFor)) &&
    isNullableString(value.detail) &&
    typeof value.attempts === "number" &&
    Number.isInteger(value.attempts) &&
    value.attempts >= 0 &&
    (value.lastAttemptAt === undefined || isNullableString(value.lastAttemptAt)) &&
    isNullableString(value.notFoundAt) &&
    (value.receipt === null || isReceipt(value.receipt)) &&
    isString(value.createdAt) &&
    isString(value.updatedAt)
  );
}
