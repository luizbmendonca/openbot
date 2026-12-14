/** What a routine does when nobody was there to run it at the scheduled minute. */
export type MissedRunPolicy = "skip" | "latest";

export interface RoutineSchedule {
  /** Local wall time, "HH:mm". */
  time: string;
  /** IANA time zone, for example "America/Sao_Paulo". */
  zone: string;
  missed: MissedRunPolicy;
}

/** What the user edits: a fixed request delivered to one agent's conversation. */
export interface RoutineDraft {
  name: string;
  /** The agent that owns the routine and receives the request. */
  botId: string;
  text: string;
  schedule: RoutineSchedule | null;
  requiresApproval: boolean;
  /** Send the agent's final reply to each occurrence by e-mail. Stored routines without it: false. */
  emailResult: boolean;
}

export interface Routine extends RoutineDraft {
  id: string;
  /** Bumped on every save; an occurrence keeps the version that produced it. */
  version: number;
  /** Epoch milliseconds up to which the daily schedule was evaluated. */
  checkedAt: number;
  /** SPKI PEM Ed25519 public key that signs webhook events; null when the webhook is off. */
  webhookKey: string | null;
  /** Set when the owner agent was deleted: no trigger runs until another agent is chosen. */
  ownerDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type OccurrenceTrigger = "manual" | "schedule" | "webhook";

export type OccurrenceState =
  | "awaiting-approval"
  | "delivering"
  | "delivered"
  | "uncertain"
  | "failed"
  | "cancelled";

/** One trigger of a routine: delivered at most once to the agent's mailbox. */
export interface Occurrence {
  id: string;
  routineId: string;
  /** Unique per routine: manual.<requestId>, daily.<zone>.<YYYY-MM-DD HH:mm> or webhook.<eventId>. */
  identity: string;
  trigger: OccurrenceTrigger;
  /** The routine version, agent and request snapshotted when the occurrence was created. */
  version: number;
  botId: string;
  text: string;
  /**
   * What an approval binds to: sha256 of [version, botId, text, emailResult]. Occurrences stored
   * before emailResult existed keep their sha256 of [version, botId, text].
   */
  sha256: string;
  /** The routine's emailResult when the occurrence was created. Stored without it: false. */
  emailResult: boolean;
  state: OccurrenceState;
  /** The mailbox message, once delivered. */
  messageId: string | null;
  detail: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RoutineBoard {
  routines: Routine[];
  /** Newest first. */
  occurrences: Occurrence[];
  webhook: { origin: string | null; error: string | null };
}

export const FINAL_OCCURRENCE_STATES: readonly OccurrenceState[] = [
  "delivered",
  "failed",
  "cancelled",
];
