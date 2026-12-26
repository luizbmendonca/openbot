/**
 * Wall-clock arithmetic in IANA time zones, shared by the routine scheduler and the workflow
 * rounds so both read a schedule the same way. Pure and Electron-free: only Intl is used.
 */

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** "YYYY-MM-DD HH:mm" of an instant in a zone. */
export function localMinute(stamp: number, zone: string): string {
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
export function wallOf(stamp: number, zone: string): number {
  const match = LOCAL.exec(localMinute(stamp, zone));
  if (!match) throw new Error(`Unexpected local time for ${zone}.`);
  const [, year, month, day, hour, minute] = match.map(Number);
  return Date.UTC(year, month - 1, day, hour, minute);
}

/** The zone's offset from UTC at an instant, in milliseconds. */
export function offsetAt(stamp: number, zone: string): number {
  return wallOf(stamp, zone) - Math.floor(stamp / MINUTE) * MINUTE;
}

/** "YYYY-MM-DD HH:mm" of a wall time. */
export function formatWall(wall: number): string {
  return new Date(wall).toISOString().slice(0, 16).replace("T", " ");
}

/** True for an IANA time zone this runtime knows. */
export function isTimeZone(zone: string): boolean {
  if (!zone || zone.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Minutes since midnight of an "HH:mm" time; NaN when invalid. */
export function minuteOfDay(time: string): number {
  const match = TIME.exec(time);
  return match ? Number(match[1]) * 60 + Number(match[2]) : Number.NaN;
}

/** "HH:mm" of minutes since midnight (0–1439). */
export function timeOfMinute(minute: number): string {
  const hours = Math.floor(minute / 60);
  return `${String(hours).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** The wall time of midnight of a "YYYY-MM-DD" date; NaN when invalid. */
export function wallOfDate(date: string): number {
  const match = DATE.exec(date);
  if (!match) return Number.NaN;
  const [, year, month, day] = match.map(Number);
  return Date.UTC(year, month - 1, day);
}

/** The "YYYY-MM-DD" date a number of days after another (negative goes back). */
export function addDays(date: string, days: number): string {
  return formatWall(wallOfDate(date) + days * DAY).slice(0, 10);
}

/** The weekday of a "YYYY-MM-DD" date, as Date.getDay(): 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: string): number {
  return new Date(wallOfDate(date)).getUTCDay();
}

/**
 * The instants at which a wall time occurs in a zone, earliest first: none when it falls in a DST
 * forward gap, two when a DST backward change repeats it, else one. Uses the same three offsets
 * around the local day as the scheduler, so it agrees with it on every transition.
 */
export function instantsOfWall(wall: number, zone: string): number[] {
  const dayWall = Math.floor(wall / DAY) * DAY;
  const offsets = [
    ...new Set([
      offsetAt(dayWall - 14 * HOUR, zone),
      offsetAt(dayWall + 12 * HOUR, zone),
      offsetAt(dayWall + 36 * HOUR, zone),
    ]),
  ];
  const instants = new Set<number>();
  for (const offset of offsets) {
    const instant = wall - offset;
    if (offsets.length > 1 && offsetAt(instant, zone) !== offset) continue;
    instants.add(instant);
  }
  return [...instants].sort((a, b) => a - b);
}
