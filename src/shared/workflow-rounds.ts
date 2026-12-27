import type { DailySchedule, Occurrence, Routine, RoutineBoard } from "./routines";
import {
  addDays,
  DAY,
  HOUR,
  instantsOfWall,
  localMinute,
  minuteOfDay,
  offsetAt,
  timeOfMinute,
  wallOfDate,
  weekdayOf,
} from "./schedule-time";
import type {
  WorkflowRound,
  WorkflowRoundSettings,
  WorkflowRun,
  WorkflowRunInput,
} from "./workflows";

/**
 * Rounds of a workflow that waits for several routines. A round gathers, for one date in the
 * reference zone, the one scheduled slot of each routine on that date. It opens at the first of
 * those slots, shows as incomplete after the deadline (a wall time in the reference zone on that
 * date), and is cut when the next round opens. Everything here is pure: the clock is a parameter.
 */

/** How many days ahead the next meeting of the routines is looked for. */
export const ROUND_SEARCH_DAYS = 14;
/** How far back a round that came due while Bastion was closed is still opened: as the scheduler. */
export const ROUND_LOOKBACK_MS = 3 * DAY;
/**
 * How far ahead roundPlan looks for clock changes (DST) of the zones involved: they can move one
 * routine against another, or against the reference date, part of the year.
 */
export const ROUND_PLAN_DAYS = 366;
/** The deadline proposed after the latest scheduled time. */
export const ROUND_DEFAULT_DEADLINE_MINUTES = 60;

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** One routine of a multi-input workflow, as the round arithmetic needs it. */
export interface RoundSource {
  routineId: string;
  schedule: DailySchedule;
}

/** The slot of one routine in a round: its occurrence identity and the instant it is due. */
export interface RoundSlot {
  routineId: string;
  /** daily.<zone>.<YYYY-MM-DD HH:mm>, as the routine's occurrence for that slot is named. */
  identity: string;
  instant: number;
}

/** A date on which every routine has its slot: the round of that date. */
export interface RoundMeeting {
  /** "YYYY-MM-DD" in the reference zone. */
  date: string;
  /** One per source, in the sources' order. */
  slots: RoundSlot[];
  /** The first slot: when the round opens. */
  opensAt: number;
  /** The deadline on this date, in the reference zone. */
  deadlineAt: number;
  /** When the next round opens; null when the routines do not meet again within the search. */
  cutAt: number | null;
}

/**
 * Why a routine cannot be one of several inputs of a workflow, in words for the person; null when
 * it can. In this phase each must run once a day, at one fixed time, and not have ended.
 */
export function roundSourceIssue(
  routine: Pick<Routine, "schedule" | "endsAt">,
  now: number,
): string | null {
  const { schedule } = routine;
  if (!schedule) return "It has no schedule: it runs only by hand or from its webhook.";
  if (schedule.kind === "interval") return "It runs at intervals, not at one time a day.";
  if (schedule.kind === "random") return "It runs at random times, not at one time a day.";
  if (schedule.times.length !== 1) {
    return `It runs ${schedule.times.length} times a day. Waiting for several routines needs one time a day each.`;
  }
  if (routine.endsAt !== null && routine.endsAt !== undefined && routine.endsAt <= now) {
    return "Its schedule has ended.";
  }
  return null;
}

/** The "YYYY-MM-DD" date of an instant in the reference zone. */
export function referenceDate(instant: number, zone: string): string {
  return localMinute(instant, zone).slice(0, 10);
}

/** The minutes since midnight of an instant in a zone. */
function referenceMinute(instant: number, zone: string): number {
  return minuteOfDay(localMinute(instant, zone).slice(11));
}

/**
 * The instant of a wall time on a date in a zone. A wall time that a DST backward change repeats
 * gives its first occurrence. One that a DST forward change skips gives the same clock reading
 * after the gap (02:30 on a day that jumps from 02:00 to 03:00 is 03:30): a deadline never
 * disappears.
 */
export function instantOnDate(date: string, time: string, zone: string): number {
  const wall = wallOfDate(date) + minuteOfDay(time) * 60_000;
  const [first] = instantsOfWall(wall, zone);
  if (first !== undefined) return first;
  // In the gap: the offset before the change puts it as far after the gap as it was inside it.
  for (let back = 1; back <= 4 * 60; back += 1) {
    const [before] = instantsOfWall(wall - back * 60_000, zone);
    if (before !== undefined) return before + back * 60_000;
  }
  return wall;
}

/**
 * The slot of a daily one-time routine that falls on a date of the reference zone, or null when it
 * has none: its weekdays skip it, or its time does not exist that day (DST forward). The routine's
 * own zone decides when it runs; the reference zone only decides which date it belongs to, so a
 * routine of another zone may belong to the day before or after its own date. A wall time
 * repeated by a DST backward change counts once, at its first instant, as the scheduler runs it.
 * Near midnight of the reference zone, a clock change of either zone can give a reference date two
 * slots of a routine, and another date none. Of two, the earlier one is the round's, and the other
 * run is only recorded there; a date without its slot has no round, as a day the routines do not
 * share. roundPlan warns of both before activating.
 */
export function slotOnReferenceDate(
  source: RoundSource,
  date: string,
  zone: string,
): RoundSlot | null {
  const { schedule } = source;
  const [time] = schedule.times;
  if (!time) return null;
  const days = schedule.days?.length ? new Set(schedule.days) : null;
  let found: RoundSlot | null = null;
  for (const offset of [-1, 0, 1]) {
    const local = addDays(date, offset);
    if (days && !days.has(weekdayOf(local))) continue;
    const wall = wallOfDate(local) + minuteOfDay(time) * 60_000;
    const [instant] = instantsOfWall(wall, schedule.zone);
    if (instant === undefined || referenceDate(instant, zone) !== date) continue;
    if (!found || instant < found.instant) {
      found = {
        routineId: source.routineId,
        identity: `daily.${schedule.zone}.${local} ${time}`,
        instant,
      };
    }
  }
  return found;
}

/** The slots of every source on a reference date, in the sources' order; null unless all have one. */
export function meetingSlots(
  sources: readonly RoundSource[],
  date: string,
  zone: string,
): RoundSlot[] | null {
  const slots: RoundSlot[] = [];
  for (const source of sources) {
    const slot = slotOnReferenceDate(source, date, zone);
    if (!slot) return null;
    slots.push(slot);
  }
  return slots.length ? slots : null;
}

/** The round of a reference date without its cut, or null when not every source runs that day. */
function meetingOn(
  sources: readonly RoundSource[],
  settings: WorkflowRoundSettings,
  date: string,
): Omit<RoundMeeting, "cutAt"> | null {
  const slots = meetingSlots(sources, date, settings.zone);
  if (!slots) return null;
  return {
    date,
    slots,
    opensAt: Math.min(...slots.map((slot) => slot.instant)),
    deadlineAt: instantOnDate(date, settings.deadline, settings.zone),
  };
}

/**
 * The first meeting date strictly after `date`, with its opening, looked for over a year: when a
 * clock change pauses the rounds part of the year, the last round before the pause is cut by the
 * first one after it.
 */
function followingMeeting(
  sources: readonly RoundSource[],
  settings: WorkflowRoundSettings,
  date: string,
): Omit<RoundMeeting, "cutAt"> | null {
  for (let day = 1; day <= ROUND_PLAN_DAYS; day += 1) {
    const meeting = meetingOn(sources, settings, addDays(date, day));
    if (meeting) return meeting;
  }
  return null;
}

/** The round of a reference date with its cut, or null when not every source runs that day. */
export function roundOnDate(
  sources: readonly RoundSource[],
  settings: WorkflowRoundSettings,
  date: string,
): RoundMeeting | null {
  const meeting = meetingOn(sources, settings, date);
  if (!meeting) return null;
  return { ...meeting, cutAt: followingMeeting(sources, settings, date)?.opensAt ?? null };
}

/**
 * The next round that opens after `after`, looking `days` (ROUND_SEARCH_DAYS by default) ahead of
 * its reference date; null when the routines never meet in that time.
 */
export function nextMeeting(
  sources: readonly RoundSource[],
  settings: WorkflowRoundSettings,
  after: number,
  days: number = ROUND_SEARCH_DAYS,
): RoundMeeting | null {
  if (!sources.length) return null;
  const today = referenceDate(after, settings.zone);
  for (let day = 0; day <= days; day += 1) {
    const date = addDays(today, day);
    const meeting = meetingOn(sources, settings, date);
    if (!meeting || meeting.opensAt <= after) continue;
    return { ...meeting, cutAt: followingMeeting(sources, settings, date)?.opensAt ?? null };
  }
  return null;
}

/** The round due now, and the meeting dates before it that came due without opening. */
export interface DueRound {
  round: RoundMeeting;
  /** Earlier meeting dates, oldest first, that came due since `since` within the lookback. */
  earlier: string[];
}

/**
 * The latest round whose opening has come (opensAt ≤ now), counted only from `since` (when the
 * workflow started observing) and within ROUND_LOOKBACK_MS, as the scheduler looks back. Null when
 * none came due in that time. The meeting dates that came due before it are listed so a round that
 * never opened shows as a gap; which of them did open is for the caller to know.
 */
export function dueRound(
  sources: readonly RoundSource[],
  settings: WorkflowRoundSettings,
  now: number,
  since: number,
): DueRound | null {
  if (!sources.length) return null;
  const lower = Math.max(since, now - ROUND_LOOKBACK_MS);
  if (now < lower) return null;
  const first = referenceDate(lower, settings.zone);
  const due: Array<Omit<RoundMeeting, "cutAt">> = [];
  for (let date = referenceDate(now, settings.zone); date >= first; date = addDays(date, -1)) {
    const meeting = meetingOn(sources, settings, date);
    if (meeting && meeting.opensAt <= now && meeting.opensAt >= lower) due.push(meeting);
  }
  const [latest, ...older] = due;
  if (!latest) return null;
  return {
    round: roundOnDate(sources, settings, latest.date) as RoundMeeting,
    earlier: older.map((meeting) => meeting.date).reverse(),
  };
}

/** Defaults for a new multi-input workflow: the first routine's zone, latest time plus an hour. */
export function defaultRoundSettings(
  sources: readonly RoundSource[],
  now: number,
): WorkflowRoundSettings | null {
  const [first] = sources;
  if (!first) return null;
  const zone = first.schedule.zone;
  const meeting = nextMeeting(sources, { zone, deadline: "23:59" }, now);
  const latest = meeting
    ? Math.max(...meeting.slots.map((slot) => referenceMinute(slot.instant, zone)))
    : Math.max(...sources.map((source) => minuteOfDay(source.schedule.times[0] ?? "00:00")));
  return {
    zone,
    deadline: timeOfMinute(Math.min(latest + ROUND_DEFAULT_DEADLINE_MINUTES, 23 * 60 + 59)),
  };
}

/** What the editor shows for the rounds of a definition, and what blocks activating it. */
export interface RoundPlan {
  /** The next round, or null when the routines never meet. */
  next: RoundMeeting | null;
  /** The reference-zone weekdays on which a round opens (0 = Sunday), sorted. */
  meetingDays: number[];
  warnings: string[];
  /** Why the rounds cannot run, in words for the person; null when they can. */
  block: string | null;
}

/** A named source for the plan's sentences. */
export interface NamedRoundSource extends RoundSource {
  name: string;
}

/**
 * The dates, within `days` after `start`, whose noon (UTC) finds a zone at another offset than the
 * noon before: the clock changes of that zone. Looked for a week at a time, then day by day.
 */
function offsetChangeDates(zone: string, start: string, days: number): string[] {
  const offset = (date: string) => offsetAt(wallOfDate(date) + 12 * HOUR, zone);
  const changes: string[] = [];
  let previous = offset(start);
  for (let week = 7; week <= days + 6; week += 7) {
    const end = offset(addDays(start, week));
    if (end === previous) continue;
    for (let day = week - 6; day <= week; day += 1) {
      const date = addDays(start, day);
      const current = offset(date);
      if (current === previous) continue;
      changes.push(date);
      previous = current;
    }
  }
  return changes;
}

/** The clock changes, within the plan's year, of the reference zone and of every routine's zone. */
function planChanges(sources: readonly RoundSource[], zone: string, start: string): string[] {
  const zones = new Set([zone, ...sources.map((source) => source.schedule.zone)]);
  return [...new Set([...zones].flatMap((each) => offsetChangeDates(each, start, ROUND_PLAN_DAYS)))]
    .filter((date) => date > start)
    .sort();
}

/**
 * The rounds that show every arrangement of the routines over the plan's year: the next nine
 * days, and the nine days around each clock change. Between two changes the zones keep their
 * offsets, so a week of rounds repeats; that is enough to see every deadline that a change makes
 * too early and every reply it makes late. Only rounds still to open (opensAt > now).
 */
function plannedMeetings(
  sources: readonly RoundSource[],
  settings: WorkflowRoundSettings,
  now: number,
  changes: readonly string[],
): Array<Omit<RoundMeeting, "cutAt">> {
  const start = referenceDate(now, settings.zone);
  const dates = new Set<string>();
  for (const from of [start, ...changes.map((date) => addDays(date, -1))]) {
    for (let day = 0; day <= 9; day += 1) dates.add(addDays(from, day));
  }
  return [...dates]
    .sort()
    .flatMap((date) => meetingOn(sources, settings, date) ?? [])
    .filter((meeting) => meeting.opensAt > now);
}

/**
 * The reference dates, around the clock changes, on which a routine has no slot or two because a
 * change moved it to another day of the reference zone, or skipped its time. On a date without
 * its slot no round opens; of two slots on one date the round takes the first, and the other run
 * is only recorded (see slotOnReferenceDate).
 */
function shiftedDates(
  source: RoundSource,
  zone: string,
  changes: readonly string[],
): { none: string[]; twice: string[] } {
  const { schedule } = source;
  const [time] = schedule.times;
  const none = new Set<string>();
  const twice = new Set<string>();
  if (!time) return { none: [], twice: [] };
  const days = schedule.days?.length ? new Set(schedule.days) : null;
  const locals = new Set<string>();
  for (const change of changes) {
    for (let day = -2; day <= 2; day += 1) locals.add(addDays(change, day));
  }
  /** Days from a local date to the reference date its run falls on; null when it does not run. */
  const shiftOf = (local: string): number | null => {
    const [instant] = instantsOfWall(wallOfDate(local) + minuteOfDay(time) * 60_000, schedule.zone);
    if (instant === undefined) return null;
    return Math.round((wallOfDate(referenceDate(instant, zone)) - wallOfDate(local)) / DAY);
  };
  const sorted = [...locals].sort();
  let previous: { local: string; shift: number } | null = null;
  for (const local of sorted) {
    if (days && !days.has(weekdayOf(local))) {
      previous = null;
      continue;
    }
    const shift = shiftOf(local);
    if (shift === null) {
      // Its time does not exist that day: the date it would fall on has no run.
      const usual = previous?.shift ?? shiftOf(addDays(local, 1)) ?? 0;
      none.add(addDays(local, usual));
      previous = null;
      continue;
    }
    if (previous && addDays(previous.local, 1) === local) {
      if (shift < previous.shift) twice.add(addDays(local, shift));
      if (shift > previous.shift) none.add(addDays(local, shift - 1));
    }
    previous = { local, shift };
  }
  return { none: [...none].sort(), twice: [...twice].sort() };
}

/** A stretch of the plan's year without rounds: no meeting date after `after` until `until`. */
interface RoundPause {
  /** The last meeting date before it; null when it starts with the plan. */
  after: string | null;
  /** The first meeting date after it; null when none comes within a year of `after`. */
  until: string | null;
}

/**
 * The stretches of more than ROUND_SEARCH_DAYS without a meeting date over the plan's year, from
 * `start`. A weekly schedule meets on the same weekdays all year unless a clock change moves one
 * routine against the others: then the routines may share no day for part of the year, and no
 * round opens until they share one again. A pause that ends the year is the one that starts it a
 * year later, so it is only reported when the year does not start with one.
 */
function roundPauses(
  sources: readonly RoundSource[],
  settings: WorkflowRoundSettings,
  start: string,
): RoundPause[] {
  const dates: string[] = [];
  for (let day = 0; day <= ROUND_PLAN_DAYS; day += 1) {
    const date = addDays(start, day);
    if (meetingSlots(sources, date, settings.zone)) dates.push(date);
  }
  const [first] = dates;
  if (!first) return [];
  const apart = (from: string, to: string) =>
    Math.round((wallOfDate(to) - wallOfDate(from)) / DAY) > ROUND_SEARCH_DAYS;
  const pauses: RoundPause[] = [];
  if (apart(start, first)) pauses.push({ after: null, until: first });
  dates.forEach((date, index) => {
    const previous = dates[index - 1];
    if (previous && apart(previous, date)) pauses.push({ after: previous, until: date });
  });
  const last = dates[dates.length - 1];
  if (!pauses.length || pauses[0].after !== null) {
    if (apart(last, addDays(start, ROUND_PLAN_DAYS))) {
      pauses.push({ after: last, until: followingMeeting(sources, settings, last)?.date ?? null });
    }
  }
  return pauses;
}

/** The warning of a pause of the rounds, in words for the person; years other than start's named. */
function pauseWarning({ after, until }: RoundPause, start: string): string {
  const day = (date: string) =>
    date.slice(0, 4) === start.slice(0, 4)
      ? formatRoundDate(date)
      : `${formatRoundDate(date)}, ${date.slice(0, 4)}`;
  const cause = "a clock change keeps these routines from running on the same day";
  if (after === null) {
    return `Rounds pause part of the year: until ${day(until ?? "")}, ${cause}, so no round opens before then.`;
  }
  if (until === null) {
    return `Rounds stop after ${day(after)}: ${cause}, so no round opens after it.`;
  }
  return `Rounds pause part of the year: after ${day(after)}, ${cause} until ${day(until)}, so no round opens in between.`;
}

/**
 * The next round and what to know before activating, over the next ROUND_PLAN_DAYS: clock changes
 * of the zones involved can move a routine against the others and against the deadline part of
 * the year. Blocks when the routines never run on the same reference day within that year, or
 * when the deadline is at or before the first scheduled time of any round in it. Warns when a
 * routine's time is at or after the deadline (always, or after a clock change), when the routines
 * do not run on the same days (rounds open only on the days they share), when a clock change
 * leaves a routine no run on a reference date (no round that day) or two (only the first counts),
 * and when it keeps the routines from sharing any day part of the year (no round opens then; the
 * workflow stays active and the rounds resume by themselves).
 */
export function roundPlan(
  sources: readonly NamedRoundSource[],
  settings: WorkflowRoundSettings,
  now: number,
): RoundPlan {
  const next = nextMeeting(sources, settings, now, ROUND_PLAN_DAYS);
  const zone = settings.zone;
  const start = referenceDate(now, zone);
  // The weekdays they share, read from the week of the next round: during a pause they share none.
  const week = Array.from({ length: 7 }, (_, index) => addDays(next?.date ?? start, index));
  const daysOf = (source: RoundSource) =>
    new Set(
      week
        .filter((date) => slotOnReferenceDate(source, date, zone) !== null)
        .map((date) => weekdayOf(date)),
    );
  const sets = sources.map(daysOf);
  const meetingDays = [...(sets[0] ?? [])]
    .filter((day) => sets.every((set) => set.has(day)))
    .sort((a, b) => a - b);
  const warnings: string[] = [];
  if (!next) {
    return {
      next: null,
      meetingDays,
      warnings,
      block:
        "These routines never run on the same day, so a round would never open. Choose routines that share at least one day.",
    };
  }
  const changes = planChanges(sources, zone, start);
  const meetings = [
    next,
    ...plannedMeetings(sources, settings, now, changes).filter(
      (meeting) => meeting.date !== next.date,
    ),
  ];
  const deadlineMinute = minuteOfDay(settings.deadline);
  for (const meeting of meetings) {
    const firstMinute = referenceMinute(meeting.opensAt, zone);
    if (deadlineMinute > firstMinute && meeting.deadlineAt > meeting.opensAt) continue;
    const first = timeOfMinute(firstMinute);
    return {
      next,
      meetingDays,
      warnings,
      block:
        meeting.date === next.date
          ? `The deadline (${settings.deadline}) must be after the first scheduled time (${first}).`
          : `From ${formatRoundDate(meeting.date)}, a clock change puts the first scheduled time at ${first}: the deadline (${settings.deadline}) must be after it.`,
    };
  }
  sources.forEach((source, index) => {
    const late = meetings.filter((meeting) => {
      const slot = meeting.slots[index];
      return slot !== undefined && slot.instant >= meeting.deadlineAt;
    });
    const [first] = late;
    const slot = first?.slots[index];
    if (!first || !slot) return;
    const time = timeOfMinute(referenceMinute(slot.instant, zone));
    warnings.push(
      late.length === meetings.length
        ? `“${source.name}” runs at ${time}, at or after the deadline (${settings.deadline}): its reply always arrives after the deadline.`
        : `From ${formatRoundDate(first.date)}, a clock change puts “${source.name}” at ${time}, at or after the deadline (${settings.deadline}): its reply then arrives after the deadline.`,
    );
  });
  const differ = sets.some(
    (set) => set.size !== sets[0].size || [...set].some((day) => !sets[0].has(day)),
  );
  if (differ) {
    warnings.push(
      `These routines do not run on the same days. A round opens only on the days they share: ${weekdayList(meetingDays)}.`,
    );
  }
  for (const source of sources) {
    const { none, twice } = shiftedDates(source, zone, changes);
    const parts = [
      ...(none.length ? [`no run on ${dateList(none)}, so no round opens that day`] : []),
      ...(twice.length ? [`two runs on ${dateList(twice)}, and only the first counts`] : []),
    ];
    if (!parts.length) continue;
    warnings.push(
      `A clock change moves “${source.name}” to another day in ${zone}: ${parts.join("; ")}.`,
    );
  }
  warnings.push(
    ...roundPauses(sources, settings, start).map((pause) => pauseWarning(pause, start)),
  );
  return { next, meetingDays, warnings, block: null };
}

/** "Sun, Oct 25", or "Sun, Oct 25 and Sun, Mar 28, 2027": the first two dates only. */
function dateList(dates: readonly string[]): string {
  return dates
    .slice(0, 2)
    .map((date) => formatRoundDate(date))
    .join(" and ");
}

/** "Mon, Wed and Fri", or "every day". */
export function weekdayList(days: readonly number[]): string {
  if (days.length === 7) return "every day";
  const names = days.map((day) => WEEKDAY_NAMES[day]);
  if (names.length <= 1) return names[0] ?? "no day";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "Mon, Dec 21" for a "YYYY-MM-DD" date; "Dec 21" without the weekday. */
export function formatRoundDate(date: string, weekday = true): string {
  const wall = wallOfDate(date);
  if (Number.isNaN(wall)) return date;
  return new Date(wall).toLocaleDateString("en-US", {
    ...(weekday ? { weekday: "short" as const } : {}),
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * "Next round: Mon, Dec 21 — “A” 07:00, “B” 08:00 · deadline 09:00": the times in the reference
 * zone, the routines in the definition's order.
 */
export function describeNextRound(
  meeting: RoundMeeting,
  names: readonly string[],
  settings: WorkflowRoundSettings,
): string {
  const day = formatRoundDate(meeting.date);
  const times = meeting.slots
    .map(
      (slot, index) =>
        `“${names[index] ?? ""}” ${timeOfMinute(referenceMinute(slot.instant, settings.zone))}`,
    )
    .join(", ");
  return `Next round: ${day} — ${times} · deadline ${settings.deadline}`;
}

/** A daily slot identity read back: daily.<zone>.<YYYY-MM-DD HH:mm>. Null for any other identity. */
export function parseDailyIdentity(
  identity: string,
): { zone: string; date: string; time: string; instant: number | null } | null {
  const match = /^daily\.(.+)\.(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(identity);
  if (!match) return null;
  const [, zone, date, time] = match;
  // A date that does not exist (2026-13-40) is not read as another one.
  if (Number.isNaN(wallOfDate(date)) || addDays(date, 0) !== date) return null;
  if (Number.isNaN(minuteOfDay(time))) return null;
  let instant: number | null = null;
  try {
    [instant = null] = instantsOfWall(wallOfDate(date) + minuteOfDay(time) * 60_000, zone);
  } catch {
    return null;
  }
  return { zone, date, time, instant };
}

/**
 * Where a routine occurrence goes in a multi-input workflow (matching rules 1–3):
 * - a daily slot of one of its routines → the reference date its instant falls on, with its
 *   identity. Only the round that expects that very identity of the routine takes it (see
 *   slotOnReferenceDate); on a date a clock change gave two slots, the other one is only recorded;
 * - a manual occurrence whose request a round recorded for "Run again" → that rerun;
 * - anything else (by hand elsewhere, webhook, interval, random) → nothing.
 * Which round of that date exists, and whether the source is still open, is for the caller.
 */
export function roundOfOccurrence(
  occurrence: { routineId: string; identity: string },
  routineIds: readonly string[],
  zone: string,
  rerunRequestIds: ReadonlySet<string> = new Set(),
):
  | { kind: "slot"; date: string; instant: number; identity: string }
  | { kind: "rerun"; requestId: string }
  | null {
  if (!routineIds.includes(occurrence.routineId)) return null;
  if (occurrence.identity.startsWith("manual.")) {
    const requestId = occurrence.identity.slice("manual.".length);
    return requestId && rerunRequestIds.has(requestId) ? { kind: "rerun", requestId } : null;
  }
  const slot = parseDailyIdentity(occurrence.identity);
  if (!slot || slot.instant === null) return null;
  return {
    kind: "slot",
    date: referenceDate(slot.instant, zone),
    instant: slot.instant,
    identity: occurrence.identity,
  };
}

/** Where a round stands; "ready" means every reply came and the step's own states apply. */
export type RoundState = "waiting" | "incomplete" | "ready" | "closed" | "archived";

/**
 * A round's state at `now`: open before its deadline is "waiting", open after it "incomplete".
 * Null for a run that is not a round.
 */
export function roundState(run: Pick<WorkflowRun, "round">, now: number): RoundState | null {
  const { round } = run;
  if (!round) return null;
  if (round.status !== "open") return round.status;
  return Date.parse(round.deadlineAt) <= now ? "incomplete" : "waiting";
}
/** Why a round was closed when the person closed it. */
export const ROUND_CLOSED_BY_YOU = "You closed this round without its step. It sent no e-mail.";

/** "Round Dec 21". */
export function roundTitle(round: { date: string }): string {
  return `Round ${formatRoundDate(round.date, false)}`;
}

/**
 * "1 of 2 — missing “Stock”", or "2 of 2" once every reply came. A reply that came once the round
 * was closed or archived (afterRound) is only recorded: it is missing, as in roundProgress.
 */
export function roundProgressLabel(run: Pick<WorkflowRun, "inputs">): string {
  const missing = run.inputs.filter((input) => input.state !== "completed" || input.afterRound);
  const counts = `${run.inputs.length - missing.length} of ${run.inputs.length}`;
  if (!missing.length) return counts;
  return `${counts} — missing ${missing.map((input) => `“${input.routineName}”`).join(", ")}`;
}

/** "HH:mm" of an instant in a zone. */
export function timeIn(instant: string | number, zone: string): string {
  const stamp = typeof instant === "number" ? instant : Date.parse(instant);
  if (Number.isNaN(stamp)) return "—";
  try {
    return localMinute(stamp, zone).slice(11);
  } catch {
    return "—";
  }
}

/** True for a round past its deadline and still open: the person may close it without its step. */
export function canCloseRound(run: Pick<WorkflowRun, "round">, now: number): boolean {
  return roundState(run, now) === "incomplete";
}

/** What an incomplete round says of itself: until when it waits, and what closing it does. */
export function incompleteRoundNote(run: Pick<WorkflowRun, "round">): string {
  const round = run.round;
  if (!round) return "";
  let cut: string | null = null;
  try {
    if (round.cutAt) cut = formatRoundDate(referenceDate(Date.parse(round.cutAt), round.zone));
  } catch {
    // A zone this runtime does not know: the date is left out.
  }
  const until =
    round.cutAt && cut
      ? `until the next round opens (${cut} ${timeIn(round.cutAt, round.zone)})`
      : "until the next round opens";
  return `Incomplete — waiting ${until}. A missing reply that arrives meanwhile still releases the step, once.`;
}

/** "No round on Sat, Dec 19 or Sun, Dec 20: Bastion was closed when they were due." */
export function gapNote(round: { gapDates?: string[] }): string | null {
  const dates = round.gapDates ?? [];
  if (!dates.length) return null;
  const days = dates.map((date) => formatRoundDate(date));
  const list =
    days.length > 1 ? `${days.slice(0, -1).join(", ")} or ${days[days.length - 1]}` : days[0];
  return `No round on ${list}: Bastion was closed when ${days.length > 1 ? "they were" : "it was"} due. Nothing is caught up.`;
}

/** How a routine's missed-run policy treats a slot missed while Bastion was closed. */
export const MISSED_POLICY_EFFECT: Record<DailySchedule["missed"], string> = {
  ask: "The routine asked whether to run it, and it was not run. Use Run again to fill this source.",
  skip: "This routine skips runs missed while Bastion is closed, so this source stays missing. Use Run again to fill it.",
  latest:
    "This routine runs only its most recent missed run when Bastion opens, and that was not this one. Use Run again to fill this source.",
};

export const MISSED_ASK_PENDING =
  "The routine asks whether to run it: choose Run now in Routines, and its reply counts for this round.";

/** A source not filled yet, as the routine shows it: what is known of its slot or its rerun. */
export interface RoundSourceView {
  kind:
    | "scheduled"
    | "due"
    | "awaiting-approval"
    | "delivering"
    | "delivered"
    | "delivery-failed"
    | "cancelled"
    | "missed"
    | "not-run"
    | "unscheduled"
    | "unavailable"
    | "rerun-requested"
    | "rerun-failed";
  label: string;
  detail?: string;
}

/** A slot whose occurrence is not there this long after its time was missed: the app was closed. */
export const ROUND_MISSED_GRACE_MS = 3 * 60_000;

function occurrenceView(occurrence: Occurrence, rerun: boolean): RoundSourceView {
  const what = rerun ? "Run again" : "The routine's run";
  switch (occurrence.state) {
    case "awaiting-approval":
      return {
        kind: "awaiting-approval",
        label: "Awaiting approval",
        detail: `${what} waits for your approval in Routines; its reply then counts for this round.`,
      };
    case "delivering":
    case "uncertain":
      return { kind: "delivering", label: "Being delivered to its agent" };
    case "delivered":
      return { kind: "delivered", label: "Delivered to its agent" };
    case "failed":
      return {
        kind: "delivery-failed",
        label: "Delivery failed",
        detail: occurrence.detail ?? `${what} could not reach its agent or thread.`,
      };
    case "cancelled":
      return {
        kind: "cancelled",
        label: "Cancelled",
        detail: `${what} was rejected or cancelled before it was answered.`,
      };
  }
}

/** True once a routine's schedule has ended (as the scheduler counts it). */
function routineHasEnded(routine: Pick<Routine, "endsAt">, now: number): boolean {
  return routine.endsAt !== null && routine.endsAt !== undefined && now >= routine.endsAt;
}

/** What the routine's current schedule expects of a source on its round's date. */
type ExpectedSlot =
  /** Its slot: the one recorded when the round opened, or the new one if its time changed since. */
  | { kind: "slot"; identity: string; at: number; moved: boolean }
  /** No run on that date: the schedule changed ("moved"), or it ends before the slot ("ends"). */
  | { kind: "none"; why: "moved" | "ends" };

/**
 * The slot the routine's current schedule gives a source on its round's date. A routine whose
 * time was changed after the round opened runs at its new time, and that run fills the source
 * (see roundArrivals in the service); one changed to another weekday or another kind of schedule
 * has no run that date. A schedule this runtime cannot read keeps the recorded slot.
 */
function expectedSlot(
  input: Pick<WorkflowRunInput, "routineId"> & { slot: { identity: string; at: string } },
  routine: Pick<Routine, "schedule" | "endsAt">,
  round: Pick<WorkflowRound, "date" | "zone">,
): ExpectedSlot {
  const recorded: ExpectedSlot = {
    kind: "slot",
    identity: input.slot.identity,
    at: Date.parse(input.slot.at),
    moved: false,
  };
  const { schedule } = routine;
  let found: ExpectedSlot = recorded;
  if (schedule?.kind !== "daily") {
    found = { kind: "none", why: "moved" };
  } else if (schedule.times.length === 1) {
    try {
      const slot = slotOnReferenceDate(
        { routineId: input.routineId, schedule },
        round.date,
        round.zone,
      );
      found = !slot
        ? { kind: "none", why: "moved" }
        : slot.identity === recorded.identity
          ? recorded
          : { kind: "slot", identity: slot.identity, at: slot.instant, moved: true };
    } catch {
      found = recorded;
    }
  }
  // No slot comes due at or after the end date.
  if (found.kind === "slot" && routine.endsAt != null && routine.endsAt <= found.at) {
    return { kind: "none", why: "ends" };
  }
  return found;
}

/** True when the routine asks whether to run a missed run that is this slot. */
function askPending(routine: Pick<Routine, "missed">, identities: string[], at: number): boolean {
  const missed = routine.missed;
  return Boolean(
    missed && (identities.includes(missed.identity) || (missed.from <= at && at <= missed.to)),
  );
}

/**
 * What the routines tell of a round's source that has no occurrence yet ("expected"): scheduled,
 * awaiting approval, being delivered, delivery failed, missed while Bastion was closed (with the
 * effect of the routine's policy), not run because its time changed after it passed, not
 * scheduled that date any more, unavailable (routine or agent deleted, schedule ended), or the
 * state of a "Run again". Read through the slot identity, the routine's current schedule,
 * manual.<requestId> and routine.missed; never stored. "Missed while Bastion was closed" is said
 * only of a slot the current schedule still has, past its grace, with nothing of it on the
 * routines' board. Null for a source that has its occurrence.
 */
export function roundSourceView(
  input: Pick<WorkflowRunInput, "routineId" | "state" | "slot" | "rerun">,
  board: Pick<RoutineBoard, "routines" | "occurrences"> | null,
  round: Pick<WorkflowRound, "date" | "zone"> | null,
  now: number,
): RoundSourceView | null {
  if (input.state !== "expected" || !round) return null;
  const zone = round.zone;
  const mine = board?.occurrences.filter((item) => item.routineId === input.routineId) ?? [];
  if (input.rerun) {
    if (input.rerun.error) {
      return { kind: "rerun-failed", label: "Run again did not start", detail: input.rerun.error };
    }
    const identity = `manual.${input.rerun.requestId}`;
    const occurrence = mine.find((item) => item.identity === identity);
    return occurrence
      ? occurrenceView(occurrence, true)
      : { kind: "rerun-requested", label: "Run again requested" };
  }
  const slot = input.slot;
  if (!slot) return null;
  const occurrence = mine.find((item) => item.identity === slot.identity);
  if (occurrence) return occurrenceView(occurrence, false);
  const recordedAt = Date.parse(slot.at);
  if (!board) {
    return recordedAt > now
      ? { kind: "scheduled", label: `Scheduled ${timeIn(recordedAt, zone)}` }
      : { kind: "due", label: `Due at ${timeIn(recordedAt, zone)}` };
  }
  const routine = board.routines.find((candidate) => candidate.id === input.routineId);
  if (!routine) {
    return {
      kind: "unavailable",
      label: "Routine deleted",
      detail: "The routine was deleted, so this source cannot arrive.",
    };
  }
  if (routine.ownerDeleted) {
    return {
      kind: "unavailable",
      label: "Agent or thread deleted",
      detail:
        "The routine's agent or thread was deleted, so the routine does not run. Choose another in Routines.",
    };
  }
  if (routineHasEnded(routine, now)) {
    return {
      kind: "unavailable",
      label: "Schedule ended",
      detail: "The routine's schedule has ended, so it does not run for this round.",
    };
  }
  const expected = expectedSlot({ ...input, slot }, routine, round);
  if (expected.kind === "none") {
    return {
      kind: "unscheduled",
      label: "Not scheduled",
      detail:
        expected.why === "ends"
          ? "The routine's schedule ends before its time on this date, so it does not run for this round. Use Run again to fill this source."
          : "The routine's schedule changed: it no longer runs on this date. Use Run again to fill this source.",
    };
  }
  const at = expected.at;
  if (expected.moved) {
    const moved = mine.find((item) => item.identity === expected.identity);
    if (moved) return occurrenceView(moved, false);
  }
  if (at > now) {
    return {
      kind: "scheduled",
      label: `Scheduled ${timeIn(at, zone)}`,
      ...(expected.moved
        ? { detail: "The routine's time changed. Its run at the new time counts for this round." }
        : {}),
    };
  }
  if (askPending(routine, [slot.identity, expected.identity], at)) {
    return { kind: "missed", label: "Missed while Bastion was closed", detail: MISSED_ASK_PENDING };
  }
  // The routine was saved after its new time had passed: read as the time change that made the
  // scheduler skip that run. No stored signal tells a schedule change from any later save (a
  // rename too), so a run missed while Bastion was closed can read "Not run" instead; either way
  // "Run again" is offered (see rerunSourceBlock).
  if (expected.moved && Date.parse(routine.updatedAt) > at) {
    return {
      kind: "not-run",
      label: "Not run",
      detail: `The routine's time changed to ${timeIn(at, zone)} after that time had passed, so it did not run for this round. Use Run again to fill this source.`,
    };
  }
  if (now - at < ROUND_MISSED_GRACE_MS) {
    return { kind: "due", label: `Due at ${timeIn(at, zone)}` };
  }
  const policy = routine.schedule?.kind === "daily" ? routine.schedule.missed : "skip";
  return {
    kind: "missed",
    label: "Missed while Bastion was closed",
    detail: MISSED_POLICY_EFFECT[policy],
  };
}

/** Occurrence states that mean a run of the routine is still on its way. */
const PENDING_OCCURRENCE: readonly Occurrence["state"][] = [
  "awaiting-approval",
  "delivering",
  "uncertain",
  "delivered",
];

/** Why a "Run again" did not trigger the routine when Bastion closed before it could. */
export const RERUN_NOT_TRIGGERED =
  "Bastion closed before the routine could be triggered. Nothing was run; use Run again.";

/**
 * Why "Run again" is refused for a source of a round, in words for the person; null when it is
 * offered. It is offered while the round is open (past its deadline too) for a source that failed
 * or needs review, or that never arrived although its time passed and nothing of the routine is
 * on its way for it: no occurrence of its slot pending, no question about a missed run, no earlier
 * "Run again" still going, and no run still to come under the routine's current schedule (its time
 * may have changed since the round opened). Refused when the routine cannot run: it was deleted,
 * its agent was deleted or its schedule ended. The workflow never runs it by itself.
 */
export function rerunSourceBlock(
  run: Pick<WorkflowRun, "round" | "inputs">,
  routineId: string,
  board: Pick<RoutineBoard, "routines" | "occurrences"> | null,
  now: number,
): string | null {
  const round = run.round;
  if (!round) return "Only a source of a round of several routines can be run again.";
  if (round.status !== "open") return "This round is no longer waiting.";
  const input = run.inputs.find((candidate) => candidate.routineId === routineId);
  if (!input) return "This round does not wait for that routine.";
  if (input.state === "completed") return "This source already has its reply.";
  if (input.state === "waiting") return "The routine's agent or thread is still working on it.";
  if (!board) return "Bastion cannot read the routines right now. Try again.";
  const routine = board.routines.find((candidate) => candidate.id === routineId);
  if (!routine) return "The routine no longer exists.";
  if (routine.ownerDeleted) {
    return "The routine's agent or thread was deleted. Choose another in Routines.";
  }
  if (routineHasEnded(routine, now)) return "The routine's schedule has ended.";
  if (input.state !== "expected") return null;
  // An occurrence this source already took (and Run again replaced) no longer counts.
  const taken = new Set((input.previous ?? []).map((attempt) => attempt.occurrenceId));
  const mine = board.occurrences.filter(
    (item) => item.routineId === routineId && !taken.has(item.id),
  );
  const pending = (identity: string) =>
    mine.find((item) => item.identity === identity && PENDING_OCCURRENCE.includes(item.state));
  if (input.rerun && !input.rerun.error) {
    const identity = `manual.${input.rerun.requestId}`;
    if (!mine.some((item) => item.identity === identity)) return "Run again was just asked.";
    if (pending(identity)) return "The routine is already running again for this round.";
    return null;
  }
  const slot = input.slot;
  if (!slot) return null;
  const expected = expectedSlot({ ...input, slot }, routine, round);
  const identities = [
    slot.identity,
    ...(expected.kind === "slot" && expected.moved ? [expected.identity] : []),
  ];
  const scheduled = identities.map(pending).find((item) => item !== undefined);
  if (scheduled?.state === "awaiting-approval") {
    return "The routine's run waits for your approval in Routines.";
  }
  if (scheduled) return "The routine's run for this round is on its way.";
  // The routine's current schedule has no run on this date: nothing else will come.
  if (expected.kind === "none") return null;
  const at = expected.at;
  if (at > now) return `The routine is scheduled at ${timeIn(at, round.zone)}. Wait for it.`;
  if (askPending(routine, identities, at)) {
    return "The routine asks whether to run its missed run: answer in Routines.";
  }
  // Its time changed after the new time had passed: that run never comes. updatedAt is the only
  // signal (any later save counts too); it only offers "Run again" sooner than the grace would.
  if (expected.moved && Date.parse(routine.updatedAt) > at) return null;
  const triggered = board.occurrences.some(
    (item) => item.routineId === routineId && identities.includes(item.identity),
  );
  if (!triggered && now - at < ROUND_MISSED_GRACE_MS) {
    return "The routine is due now. Wait a moment.";
  }
  return null;
}

/** True when "Run again" is offered for this source (see rerunSourceBlock). */
export function canRerunSource(
  run: Pick<WorkflowRun, "round" | "inputs">,
  routineId: string,
  board: Pick<RoutineBoard, "routines" | "occurrences"> | null,
  now: number,
): boolean {
  return rerunSourceBlock(run, routineId, board, now) === null;
}
