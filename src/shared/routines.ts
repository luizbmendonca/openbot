/**
 * What a routine does with the slots that came due while Bastion was closed: ask the person
 * whether to run the latest one (the default), run only the latest on its own, or skip them.
 * Slots that came due while Bastion was open always run.
 */
export type MissedRunPolicy = "ask" | "skip" | "latest";

/** Slots of an "ask" routine that came due while Bastion was closed or asleep, to decide on. */
export interface MissedRuns {
  /** Distinct slots missed, within the last three days. */
  count: number;
  /** Epoch milliseconds of the first and the last missed slot. */
  from: number;
  to: number;
  /** The identity of the most recent missed slot: what "Run now" materializes. */
  identity: string;
}

/** Days of the week as Date.getDay(): 0 = Sunday … 6 = Saturday. Absent or empty: every day. */
export type Weekdays = number[];

/**
 * At one or more local wall times each day, optionally on chosen weekdays only. Stored schedules
 * from before several times existed carry a single `time`; they load as `times: [time]`.
 */
export interface DailySchedule {
  kind: "daily";
  /** Local wall times, "HH:mm": 1 to 24, unique and sorted. */
  times: string[];
  /** IANA time zone, for example "America/Sao_Paulo". */
  zone: string;
  days?: Weekdays;
  missed: MissedRunPolicy;
}

/**
 * Every N minutes, aligned to local midnight (a slot is a local minute of day divisible by N),
 * optionally inside a daily window and on chosen weekdays only.
 */
export interface IntervalSchedule {
  kind: "interval";
  /** Whole minutes, 5 to 1440. */
  everyMinutes: number;
  zone: string;
  /**
   * Local "HH:mm" window, end exclusive. When end is earlier than start the window crosses
   * midnight; a slot belongs to the weekday of its own local date.
   */
  window?: { start: string; end: string };
  days?: Weekdays;
  missed: MissedRunPolicy;
}

/**
 * A number of distinct minutes per local date, drawn inside a daily window. The draw is fixed for
 * a routine, a date and the schedule's parameters (count, window, zone): restarting Bastion never
 * draws again, while editing those parameters does.
 */
export interface RandomSchedule {
  kind: "random";
  /** Runs per day, 1 to 24. */
  count: number;
  /** Local "HH:mm" window, end exclusive; when end is earlier than start it crosses midnight. */
  window: { start: string; end: string };
  zone: string;
  days?: Weekdays;
  missed: MissedRunPolicy;
}

export type RoutineSchedule = DailySchedule | IntervalSchedule | RandomSchedule;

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
  /**
   * Epoch milliseconds (UTC) from which no schedule, missed-run or webhook occurrence is created;
   * a manual fire still runs. Absent or null: never ends.
   */
  endsAt?: number | null;
}

export interface Routine extends RoutineDraft {
  /** Stored routines without it: null. */
  endsAt: number | null;
  id: string;
  /** Bumped on every save; an occurrence keeps the version that produced it. */
  version: number;
  /** Epoch milliseconds up to which the schedule was evaluated. */
  checkedAt: number;
  /** SPKI PEM Ed25519 public key that signs webhook events; null when the webhook is off. */
  webhookKey: string | null;
  /** Missed slots waiting for the person to run the latest or dismiss them. */
  missed?: MissedRuns;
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
  /**
   * Unique per routine: manual.<requestId>, daily.<zone>.<YYYY-MM-DD HH:mm>,
   * interval.<zone>.<YYYY-MM-DD HH:mm>, random.<zone>.<YYYY-MM-DD HH:mm> or webhook.<eventId>.
   */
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
  /**
   * Whether routines started: before, missed runs may already show, but nothing runs until the
   * agents finish starting.
   */
  started: boolean;
  /**
   * Grows with each change pushed to the window; a board with a lower revision is older than one
   * already shown. Restarts at 0 with the app.
   */
  revision: number;
}

export const FINAL_OCCURRENCE_STATES: readonly OccurrenceState[] = [
  "delivered",
  "failed",
  "cancelled",
];
