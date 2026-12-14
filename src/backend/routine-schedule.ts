import type { RoutineDraft } from "../shared/routines";

const formatters = new Map<string, Intl.DateTimeFormat>();
function localMinute(stamp: number, zone: string) {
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

export function lastDailyOccurrence(
  schedule: NonNullable<RoutineDraft["schedule"]>,
  from: number,
  now: number,
) {
  // A daily schedule can have a missing wall time on a forward transition.
  // Only the latest occurrence in (from, now] matters, across at most three local days. The
  // caller narrows `from` for "skip"; the window itself never depends on the tick interval.
  const lower = Math.max(from, now - 3 * 86_400_000);
  for (let instant = Math.floor(now / 60_000) * 60_000; instant > lower; instant -= 60_000) {
    const local = localMinute(instant, schedule.zone);
    if (local.endsWith(` ${schedule.time}`)) return { identity: local, instant };
  }
  return null;
}
