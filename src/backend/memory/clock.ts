/**
 * Local time for an agent's memory: the clock line that heads a turn, the stamp a memory result
 * shows and the dates a memory tool accepts. Pure code over Intl; the time zone is always passed
 * in, so a test can fix it.
 */

const MINUTE = 60_000;
const HOUR = 3_600_000;

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/** How every clock line starts. */
export const CLOCK_LINE_PREFIX = "[Bastion clock]";

/** A clock line as formatClockLine writes it, with the blank line that follows it. */
const CLOCK_LINE =
  /^\[Bastion clock\] \d{4}-\d{2}-\d{2} \d{2}:\d{2} [A-Za-z]+, \S+ \(UTC[+-]\d{2}:\d{2}\)(?:(?:\r?\n){1,2}|$)/;

/** `YYYY-MM-DD`, or `YYYY-MM-DDTHH:mm` (a space is accepted in place of the `T`). */
const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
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
  return format;
}

/** The local wall time of an instant, as epoch milliseconds of the same digits in UTC. */
function wallOf(instant: number, zone: string): number {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(zone).formatToParts(instant)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

/** The zone's offset from UTC at an instant, in milliseconds (whole minutes). */
function offsetAt(instant: number, zone: string): number {
  return wallOf(instant, zone) - Math.floor(instant / MINUTE) * MINUTE;
}

const pad = (value: number) => String(value).padStart(2, "0");

function offsetLabel(offsetMinutes: number): string {
  const absolute = Math.abs(offsetMinutes);
  return `UTC${offsetMinutes < 0 ? "-" : "+"}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

export interface LocalTime {
  /** `YYYY-MM-DD` */
  date: string;
  /** `HH:mm`, 24 hours. */
  time: string;
  /** The weekday's English name. */
  weekday: string;
  /** Minutes ahead of UTC: -180 for UTC-03:00. */
  offsetMinutes: number;
}

/** The local date, time, weekday and UTC offset of an instant in a time zone. */
export function localTime(instant: number, zone: string): LocalTime {
  const wall = wallOf(instant, zone);
  const digits = new Date(wall);
  const iso = digits.toISOString();
  return {
    date: iso.slice(0, 10),
    time: iso.slice(11, 16),
    weekday: WEEKDAYS[digits.getUTCDay()],
    offsetMinutes: (wall - Math.floor(instant / MINUTE) * MINUTE) / MINUTE,
  };
}

/** The time zone the system is set to. */
export function systemTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Whether Intl knows this time zone. */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    formatterFor(value);
    return true;
  } catch {
    return false;
  }
}

/** `America/Sao_Paulo (UTC-03:00)`: the zone and its offset at an instant. */
export function describeTimeZone(instant: number, zone: string): string {
  return `${zone} (${offsetLabel(localTime(instant, zone).offsetMinutes)})`;
}

/**
 * The line that tells an agent the current local time:
 * `[Bastion clock] 2026-12-19 14:23 Saturday, America/Sao_Paulo (UTC-03:00)`.
 */
export function formatClockLine(instant: number, zone: string): string {
  const local = localTime(instant, zone);
  return `${CLOCK_LINE_PREFIX} ${local.date} ${local.time} ${local.weekday}, ${zone} (${offsetLabel(local.offsetMinutes)})`;
}

/** The text with the clock line and a blank line at its head. */
export function withClockLine(text: string, instant: number, zone: string): string {
  return `${formatClockLine(instant, zone)}\n\n${text}`;
}

/**
 * The text without the clock line at its head, when it has one (and the blank line after it).
 * Only a whole line in the shape formatClockLine writes is removed, and only once.
 */
export function stripClockLine(text: string): string {
  return text.replace(CLOCK_LINE, "");
}

/** `2026-12-19 14:23 Sat`: the date, time and weekday a memory result shows for an instant. */
export function formatMemoryStamp(instant: number, zone: string): string {
  const local = localTime(instant, zone);
  return `${local.date} ${local.time} ${local.weekday.slice(0, 3)}`;
}

/**
 * The instants at which a zone's clocks show a wall time (epoch milliseconds of its digits in
 * UTC). A wall time repeated when clocks go back has two: `first` and `last`. A wall time skipped
 * when clocks go forward has none: both are then the instant of the jump.
 */
function instantsOf(wall: number, zone: string): { first: number; last: number } {
  // The instant is the wall time minus an offset between -12h and +14h: one in effect around it.
  const candidates = [
    ...new Set([
      wall - offsetAt(wall - 14 * HOUR, zone),
      wall - offsetAt(wall, zone),
      wall - offsetAt(wall + 12 * HOUR, zone),
    ]),
  ].sort((left, right) => left - right);
  const shown = candidates.filter((instant) => wallOf(instant, zone) === wall);
  if (shown.length) return { first: shown[0], last: shown[shown.length - 1] };
  // Skipped: the clocks are still behind it at the earliest candidate and past it at the latest.
  let behind = candidates[0];
  let past = candidates[candidates.length - 1];
  while (past - behind > MINUTE) {
    const middle = behind + Math.floor((past - behind) / (2 * MINUTE)) * MINUTE;
    if (wallOf(middle, zone) < wall) behind = middle;
    else past = middle;
  }
  return { first: past, last: past };
}

/**
 * The instant a date given to a memory tool stands for, in epoch milliseconds, or null when the
 * value is not a date. The value is `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`, local to the zone.
 *
 * As `from` it is the first instant of that day or minute. As `to` it is the first instant after
 * that day or minute, so the period `from <= at < to` holds all of the day or minute it names. A
 * day shortened or lengthened by a clock change is taken whole, and so is a minute the clocks show
 * twice.
 */
export function parseMemoryDate(value: string, zone: string, bound: "from" | "to"): number | null {
  const match = typeof value === "string" ? DATE_INPUT.exec(value.trim()) : null;
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const timed = match[4] !== undefined;
  const hour = timed ? Number(match[4]) : 0;
  const minute = timed ? Number(match[5]) : 0;
  if (year < 1970 || hour > 23 || minute > 59) return null;
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const digits = new Date(wall);
  // A day that does not exist (2026-02-30) rolls into another month.
  if (digits.getUTCMonth() !== month - 1 || digits.getUTCDate() !== day) return null;
  if (bound === "from") return instantsOf(wall, zone).first;
  // The day ends when the next one first begins, even where the clocks then show midnight twice.
  if (!timed) return instantsOf(Date.UTC(year, month - 1, day + 1), zone).first;
  const { last } = instantsOf(wall, zone);
  // The minute ends a minute after the clocks last show it; a skipped one, at the jump.
  return wallOf(last, zone) === wall ? last + MINUTE : last;
}
