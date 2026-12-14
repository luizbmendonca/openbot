import type { RoutineSchedule } from "../shared/routines";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** How far back a schedule is evaluated: older slots are never run nor counted as missed. */
export const SCHEDULE_LOOKBACK_MS = 3 * DAY;
export const MIN_INTERVAL_MINUTES = 5;
export const MAX_INTERVAL_MINUTES = 1_440;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;

const formatters = new Map<string, Intl.DateTimeFormat>();
function localMinute(stamp: number, zone: string): string {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(zone, format);
  }
  return format.format(stamp);
}

/** The local wall time of an instant, as epoch milliseconds of the same digits in UTC. */
function wallOf(stamp: number, zone: string): number {
  const match = LOCAL.exec(localMinute(stamp, zone));
  if (!match) throw new Error(`Unexpected local time for ${zone}.`);
  const [, year, month, day, hour, minute] = match.map(Number);
  return Date.UTC(year, month - 1, day, hour, minute);
}

/** The zone's offset from UTC at an instant, in milliseconds. */
function offsetAt(stamp: number, zone: string): number {
  return wallOf(stamp, zone) - Math.floor(stamp / MINUTE) * MINUTE;
}

/** "YYYY-MM-DD HH:mm" of a wall time. */
function formatWall(wall: number): string {
  return new Date(wall).toISOString().slice(0, 16).replace("T", " ");
}

/** Minutes since midnight of an "HH:mm" time; NaN when invalid. */
export function minuteOfDay(time: string): number {
  const match = TIME.exec(time);
  return match ? Number(match[1]) * 60 + Number(match[2]) : Number.NaN;
}

export function isTime(value: unknown): value is string {
  return typeof value === "string" && TIME.test(value);
}

/** The local minutes of day at which a schedule has a slot, before the weekday filter. */
function slotMinutes(schedule: RoutineSchedule): number[] {
  if (schedule.kind === "daily") return [minuteOfDay(schedule.time)];
  const minutes: number[] = [];
  const window = schedule.window;
  const start = window ? minuteOfDay(window.start) : 0;
  const end = window ? minuteOfDay(window.end) : 0;
  for (let minute = 0; minute < 1_440; minute += schedule.everyMinutes) {
    if (window) {
      const inside =
        start < end ? minute >= start && minute < end : minute >= start || minute < end;
      if (!inside) continue;
    }
    minutes.push(minute);
  }
  return minutes;
}

/** The occurrence identity prefix of a schedule: daily.<zone>. or interval.<zone>. */
export function identityPrefix(schedule: RoutineSchedule): string {
  return `${schedule.kind}.${schedule.zone}.`;
}

export interface ScheduleSlot {
  /** The full occurrence identity, for example daily.UTC.2026-12-14 09:00. */
  identity: string;
  /** The first instant of the local minute that came due. */
  instant: number;
}

export interface DueSlots {
  /** Distinct slots (identities) in the range; a repeated DST minute counts once. */
  count: number;
  first: ScheduleSlot | null;
  latest: ScheduleSlot | null;
}

/**
 * The slots of a schedule that came due in (from, now], looking back at most three days. A local
 * wall time that does not exist on a DST forward day has no slot; a wall time repeated on a DST
 * backward day keeps one identity, so it materializes once. Works per local day rather than per
 * minute: two or three time-zone lookups per day, plus one per slot on a transition day.
 */
export function dueSlots(schedule: RoutineSchedule, from: number, now: number): DueSlots {
  const result: DueSlots = { count: 0, first: null, latest: null };
  const lower = Math.max(from, now - SCHEDULE_LOOKBACK_MS);
  if (now <= lower) return result;
  const zone = schedule.zone;
  const prefix = identityPrefix(schedule);
  const minutes = slotMinutes(schedule);
  const days = schedule.days?.length ? new Set(schedule.days) : null;
  const firstDay = Math.floor(wallOf(lower, zone) / DAY) * DAY;
  const lastDay = Math.floor(wallOf(now, zone) / DAY) * DAY;
  for (let dayWall = firstDay; dayWall <= lastDay; dayWall += DAY) {
    if (days && !days.has(new Date(dayWall).getUTCDay())) continue;
    // Every instant of this local day lies within [day - 14h, day + 36h] (offsets -12h..+14h).
    const offsets = [
      ...new Set([
        offsetAt(dayWall - 14 * HOUR, zone),
        offsetAt(dayWall + 12 * HOUR, zone),
        offsetAt(dayWall + 36 * HOUR, zone),
      ]),
    ];
    for (const minute of minutes) {
      const wall = dayWall + minute * MINUTE;
      let counted = false;
      for (const offset of offsets) {
        const instant = wall - offset;
        if (instant <= lower || instant > now) continue;
        if (offsets.length > 1 && offsetAt(instant, zone) !== offset) continue;
        const slot = { identity: `${prefix}${formatWall(wall)}`, instant };
        if (!counted) result.count += 1;
        counted = true;
        if (!result.first || instant < result.first.instant) result.first = slot;
        if (!result.latest || instant > result.latest.instant) result.latest = slot;
      }
    }
  }
  return result;
}

const POLICIES = ["ask", "skip", "latest"] as const;

function cleanDays(value: unknown): number[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    !Array.isArray(value) ||
    !value.every((day) => typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= 6)
  ) {
    throw new Error("Invalid weekdays.");
  }
  const days = [...new Set(value as number[])].sort((a, b) => a - b);
  // Every day chosen means the same as none chosen.
  return days.length && days.length < 7 ? days : undefined;
}

function cleanZone(value: unknown): string {
  const zone = typeof value === "string" ? value.trim() : "";
  if (!zone) throw new Error("The time zone is required.");
  if (zone.length > 100) throw new Error("The time zone is too long.");
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    throw new Error("Unknown time zone.");
  }
  return zone;
}

/**
 * Validates a schedule from the renderer. A schedule without kind is the daily shape stored before
 * intervals existed.
 */
export function normalizeSchedule(input: unknown): RoutineSchedule {
  if (!input || typeof input !== "object") throw new Error("Invalid schedule.");
  const value = input as Record<string, unknown>;
  // New routines ask about missed runs unless told otherwise.
  const missed = value.missed ?? "ask";
  if (!POLICIES.includes(missed as (typeof POLICIES)[number])) {
    throw new Error("Invalid missed-run policy.");
  }
  const policy = missed as RoutineSchedule["missed"];
  const kind = value.kind ?? "daily";
  if (kind === "daily") {
    if (!isTime(value.time)) throw new Error("Invalid daily schedule.");
    const zone = cleanZone(value.zone);
    const days = cleanDays(value.days);
    return { kind, time: value.time, zone, ...(days ? { days } : {}), missed: policy };
  }
  if (kind !== "interval") throw new Error("Invalid schedule.");
  const every = value.everyMinutes;
  if (
    typeof every !== "number" ||
    !Number.isInteger(every) ||
    every < MIN_INTERVAL_MINUTES ||
    every > MAX_INTERVAL_MINUTES
  ) {
    throw new Error(
      `Run every ${MIN_INTERVAL_MINUTES} to ${MAX_INTERVAL_MINUTES} minutes, in whole minutes.`,
    );
  }
  const zone = cleanZone(value.zone);
  let window: { start: string; end: string } | undefined;
  if (value.window !== undefined && value.window !== null) {
    const raw = value.window as Record<string, unknown>;
    if (typeof raw !== "object" || !isTime(raw.start) || !isTime(raw.end)) {
      throw new Error("Invalid time window.");
    }
    if (raw.start === raw.end) throw new Error("The time window must not be empty.");
    window = { start: raw.start, end: raw.end };
  }
  const days = cleanDays(value.days);
  const schedule: RoutineSchedule = {
    kind,
    everyMinutes: every,
    zone,
    ...(window ? { window } : {}),
    ...(days ? { days } : {}),
    missed: policy,
  };
  if (!slotMinutes(schedule).length) throw new Error("No run fits in the time window.");
  return schedule;
}
