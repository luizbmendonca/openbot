import { createHash } from "node:crypto";
import type { RandomSchedule, RoutineSchedule } from "../shared/routines";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** How far back a schedule is evaluated: older slots are never run nor counted as missed. */
export const SCHEDULE_LOOKBACK_MS = 3 * DAY;
export const MIN_INTERVAL_MINUTES = 5;
export const MAX_INTERVAL_MINUTES = 1_440;
/** Most fixed times, or random runs, per day. */
export const MAX_RUNS_PER_DAY = 24;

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

/** The minutes of day inside an "HH:mm" window (end exclusive, may cross midnight), every `step`. */
function windowMinutes(window: { start: string; end: string } | undefined, step: number): number[] {
  const minutes: number[] = [];
  const start = window ? minuteOfDay(window.start) : 0;
  const end = window ? minuteOfDay(window.end) : 0;
  for (let minute = 0; minute < 1_440; minute += step) {
    if (window) {
      const inside =
        start < end ? minute >= start && minute < end : minute >= start || minute < end;
      if (!inside) continue;
    }
    minutes.push(minute);
  }
  return minutes;
}

/**
 * The minutes of one local date of a random schedule: `count` distinct minutes of its window,
 * drawn by a partial Fisher–Yates shuffle from a SHA-256 stream seeded with the routine, the date
 * and the schedule's parameters. The same inputs always draw the same minutes.
 */
export function randomMinutes(schedule: RandomSchedule, routineId: string, date: string): number[] {
  const pool = windowMinutes(schedule.window, 1);
  const params = JSON.stringify({
    count: schedule.count,
    window: schedule.window,
    zone: schedule.zone,
  });
  let block = createHash("sha256").update(`${routineId}|${date}|${params}`).digest();
  let offset = 0;
  const next = (): number => {
    if (offset + 4 > block.length) {
      block = createHash("sha256").update(block).digest();
      offset = 0;
    }
    const value = block.readUInt32BE(offset);
    offset += 4;
    return value;
  };
  const count = Math.min(schedule.count, pool.length);
  for (let index = 0; index < count; index += 1) {
    const pick = index + (next() % (pool.length - index));
    [pool[index], pool[pick]] = [pool[pick], pool[index]];
  }
  return pool.slice(0, count).sort((a, b) => a - b);
}

/**
 * The local minutes of day at which a schedule has a slot on a local date ("YYYY-MM-DD"), before
 * the weekday filter. Only a random schedule depends on the routine and the date.
 */
function slotMinutes(schedule: RoutineSchedule, routineId: string, date: string): number[] {
  if (schedule.kind === "daily") return schedule.times.map(minuteOfDay);
  if (schedule.kind === "random") return randomMinutes(schedule, routineId, date);
  return windowMinutes(schedule.window, schedule.everyMinutes);
}

/** The occurrence identity prefix of a schedule: <kind>.<zone>., for example daily.UTC. */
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
  /** Every distinct slot in the range, oldest first. */
  slots: ScheduleSlot[];
}

/**
 * The slots of a schedule that came due in (from, now], looking back at most three days. A local
 * wall time that does not exist on a DST forward day has no slot; a wall time repeated on a DST
 * backward day keeps one identity, so it materializes once. Works per local day rather than per
 * minute: two or three time-zone lookups per day, plus one per slot on a transition day. The
 * routine id seeds the daily draw of a random schedule; other kinds ignore it.
 */
export function dueSlots(
  schedule: RoutineSchedule,
  routineId: string,
  from: number,
  now: number,
): DueSlots {
  const result: DueSlots = { count: 0, first: null, latest: null, slots: [] };
  const lower = Math.max(from, now - SCHEDULE_LOOKBACK_MS);
  if (now <= lower) return result;
  const zone = schedule.zone;
  const prefix = identityPrefix(schedule);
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
    const minutes = slotMinutes(schedule, routineId, formatWall(dayWall).slice(0, 10));
    for (const minute of minutes) {
      const wall = dayWall + minute * MINUTE;
      let counted = false;
      for (const offset of offsets) {
        const instant = wall - offset;
        if (instant <= lower || instant > now) continue;
        if (offsets.length > 1 && offsetAt(instant, zone) !== offset) continue;
        const slot = { identity: `${prefix}${formatWall(wall)}`, instant };
        if (!counted) {
          result.count += 1;
          result.slots.push(slot);
        }
        counted = true;
        if (!result.first || instant < result.first.instant) result.first = slot;
        if (!result.latest || instant > result.latest.instant) result.latest = slot;
      }
    }
  }
  result.slots.sort((a, b) => a.instant - b.instant);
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
    // Daily schedules from before several times existed carry a single time.
    const raw = value.times ?? (value.time === undefined ? undefined : [value.time]);
    if (!Array.isArray(raw) || !raw.every(isTime)) throw new Error("Invalid daily schedule.");
    const times = [...new Set(raw as string[])].sort();
    if (!times.length || times.length > MAX_RUNS_PER_DAY) {
      throw new Error(`Choose 1 to ${MAX_RUNS_PER_DAY} times a day.`);
    }
    const zone = cleanZone(value.zone);
    const days = cleanDays(value.days);
    return { kind, times, zone, ...(days ? { days } : {}), missed: policy };
  }
  if (kind === "random") {
    const count = value.count;
    if (
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > MAX_RUNS_PER_DAY
    ) {
      throw new Error(`Choose 1 to ${MAX_RUNS_PER_DAY} random runs a day.`);
    }
    const zone = cleanZone(value.zone);
    if (value.window === undefined || value.window === null) {
      throw new Error("Random times need a time window.");
    }
    const window = cleanWindow(value.window);
    const fits = windowMinutes(window, 1).length;
    if (fits < count) {
      throw new Error(`Only ${fits} minutes fit in the time window, fewer than ${count} runs.`);
    }
    const days = cleanDays(value.days);
    return { kind, count, window, zone, ...(days ? { days } : {}), missed: policy };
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
  const window =
    value.window === undefined || value.window === null ? undefined : cleanWindow(value.window);
  const days = cleanDays(value.days);
  if (!windowMinutes(window, every).length) throw new Error("No run fits in the time window.");
  return {
    kind,
    everyMinutes: every,
    zone,
    ...(window ? { window } : {}),
    ...(days ? { days } : {}),
    missed: policy,
  };
}

function cleanWindow(value: unknown): { start: string; end: string } {
  const raw = value as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || !isTime(raw.start) || !isTime(raw.end)) {
    throw new Error("Invalid time window.");
  }
  if (raw.start === raw.end) throw new Error("The time window must not be empty.");
  return { start: raw.start, end: raw.end };
}
