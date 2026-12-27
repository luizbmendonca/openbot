// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DailySchedule, Occurrence, Routine } from "./routines";
import { addDays, instantsOfWall, timeOfMinute, wallOfDate, weekdayOf } from "./schedule-time";
import {
  defaultRoundSettings,
  describeNextRound,
  dueRound,
  gapNote,
  incompleteRoundNote,
  instantOnDate,
  MISSED_ASK_PENDING,
  MISSED_POLICY_EFFECT,
  nextMeeting,
  parseDailyIdentity,
  type RoundSource,
  referenceDate,
  rerunSourceBlock,
  roundOfOccurrence,
  roundPlan,
  roundProgressLabel,
  roundSourceIssue,
  roundSourceView,
  roundTitle,
  slotOnReferenceDate,
  weekdayList,
} from "./workflow-rounds";

const at = (instant: string) => Date.parse(instant);

function daily(time: string, zone = "UTC", days?: number[]): DailySchedule {
  return { kind: "daily", times: [time], zone, ...(days ? { days } : {}), missed: "ask" };
}

function source(routineId: string, schedule: DailySchedule, name = routineId) {
  return { routineId, schedule, name };
}

describe("schedule-time", () => {
  it("does date arithmetic on wall dates", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    // 2026-12-21 is a Monday.
    expect(weekdayOf("2026-12-21")).toBe(1);
    expect(timeOfMinute(0)).toBe("00:00");
    expect(timeOfMinute(23 * 60 + 59)).toBe("23:59");
  });

  it("finds no instant in a DST forward gap and two for a repeated wall time", () => {
    const zone = "America/New_York";
    const gap = wallOfDate("2026-03-08") + (2 * 60 + 30) * 60_000;
    expect(instantsOfWall(gap, zone)).toEqual([]);
    const repeated = wallOfDate("2026-11-01") + 90 * 60_000;
    expect(instantsOfWall(repeated, zone)).toEqual([
      at("2026-11-01T05:30:00Z"),
      at("2026-11-01T06:30:00Z"),
    ]);
    const plain = wallOfDate("2026-12-21") + 9 * 60 * 60_000;
    expect(instantsOfWall(plain, zone)).toEqual([at("2026-12-21T14:00:00Z")]);
  });
});

describe("roundSourceIssue", () => {
  const now = at("2026-12-20T12:00:00Z");
  it("accepts only a daily routine with one time that has not ended", () => {
    expect(roundSourceIssue({ schedule: daily("07:00"), endsAt: null }, now)).toBeNull();
    expect(roundSourceIssue({ schedule: daily("07:00"), endsAt: now + 1 }, now)).toBeNull();
    expect(roundSourceIssue({ schedule: null, endsAt: null }, now)).toContain("no schedule");
    expect(
      roundSourceIssue(
        { schedule: { ...daily("07:00"), times: ["07:00", "19:00"] }, endsAt: null },
        now,
      ),
    ).toContain("runs 2 times a day");
    expect(
      roundSourceIssue(
        {
          schedule: { kind: "interval", everyMinutes: 60, zone: "UTC", missed: "ask" },
          endsAt: null,
        },
        now,
      ),
    ).toContain("intervals");
    expect(
      roundSourceIssue(
        {
          schedule: {
            kind: "random",
            count: 1,
            window: { start: "09:00", end: "10:00" },
            zone: "UTC",
            missed: "ask",
          },
          endsAt: null,
        },
        now,
      ),
    ).toContain("random");
    expect(roundSourceIssue({ schedule: daily("07:00"), endsAt: now }, now)).toContain("ended");
  });
});

describe("slotOnReferenceDate and referenceDate", () => {
  it("gives the slot of the date, named as the routine's occurrence", () => {
    const slot = slotOnReferenceDate(
      { routineId: "a", schedule: daily("07:00", "America/Sao_Paulo") },
      "2026-12-21",
      "America/Sao_Paulo",
    );
    expect(slot).toEqual({
      routineId: "a",
      identity: "daily.America/Sao_Paulo.2026-12-21 07:00",
      instant: at("2026-12-21T10:00:00Z"),
    });
    expect(referenceDate(at("2026-12-21T02:00:00Z"), "America/Sao_Paulo")).toBe("2026-12-20");
  });

  it("puts a routine of another zone on the reference date its instant falls on", () => {
    // Tokyo 08:00 on Tuesday Dec 22 is 20:00 on Monday Dec 21 in São Paulo.
    const tokyo: RoundSource = { routineId: "t", schedule: daily("08:00", "Asia/Tokyo", [2]) };
    expect(slotOnReferenceDate(tokyo, "2026-12-21", "America/Sao_Paulo")).toEqual({
      routineId: "t",
      identity: "daily.Asia/Tokyo.2026-12-22 08:00",
      instant: at("2026-12-21T23:00:00Z"),
    });
    // Its weekday filter is read in its own zone: Tuesday there, Monday in the reference zone.
    expect(slotOnReferenceDate(tokyo, "2026-12-22", "America/Sao_Paulo")).toBeNull();
    expect(referenceDate(at("2026-12-21T23:00:00Z"), "America/Sao_Paulo")).toBe("2026-12-21");
  });

  it("has no slot on a DST forward day when the time does not exist, and one on a backward day", () => {
    const zone = "America/New_York";
    const skipped: RoundSource = { routineId: "a", schedule: daily("02:30", zone) };
    expect(slotOnReferenceDate(skipped, "2026-03-08", zone)).toBeNull();
    expect(slotOnReferenceDate(skipped, "2026-03-09", zone)?.instant).toBe(
      at("2026-03-09T06:30:00Z"),
    );
    const repeated: RoundSource = { routineId: "b", schedule: daily("01:30", zone) };
    const slot = slotOnReferenceDate(repeated, "2026-11-01", zone);
    expect(slot).toEqual({
      routineId: "b",
      identity: "daily.America/New_York.2026-11-01 01:30",
      instant: at("2026-11-01T05:30:00Z"),
    });
  });
});

describe("instantOnDate", () => {
  it("moves a deadline inside a DST gap to the same reading after it", () => {
    const zone = "America/New_York";
    expect(instantOnDate("2026-03-08", "02:30", zone)).toBe(at("2026-03-08T07:30:00Z"));
    expect(instantOnDate("2026-03-08", "09:00", zone)).toBe(at("2026-03-08T13:00:00Z"));
    expect(instantOnDate("2026-11-01", "01:30", zone)).toBe(at("2026-11-01T05:30:00Z"));
  });
});

describe("nextMeeting and dueRound", () => {
  const zone = "America/Sao_Paulo";
  const sources = [
    { routineId: "a", schedule: daily("07:00", zone) },
    { routineId: "b", schedule: daily("08:00", zone) },
  ];
  const settings = { zone, deadline: "09:00" };

  it("opens at the first time of the next date both run, and is cut by the round after it", () => {
    const before = nextMeeting(sources, settings, at("2026-12-21T09:00:00Z"));
    expect(before).toEqual({
      date: "2026-12-21",
      slots: [
        {
          routineId: "a",
          identity: `daily.${zone}.2026-12-21 07:00`,
          instant: at("2026-12-21T10:00:00Z"),
        },
        {
          routineId: "b",
          identity: `daily.${zone}.2026-12-21 08:00`,
          instant: at("2026-12-21T11:00:00Z"),
        },
      ],
      opensAt: at("2026-12-21T10:00:00Z"),
      deadlineAt: at("2026-12-21T12:00:00Z"),
      cutAt: at("2026-12-22T10:00:00Z"),
    });
    // At the opening itself the next round is tomorrow's.
    expect(nextMeeting(sources, settings, at("2026-12-21T10:00:00Z"))?.date).toBe("2026-12-22");
  });

  it("meets only on the weekdays every routine runs, and never when they share none", () => {
    const weekdays = [
      { routineId: "a", schedule: daily("07:00", zone, [1, 3, 5]) },
      { routineId: "b", schedule: daily("08:00", zone, [1, 2, 3, 4, 5]) },
    ];
    // Tuesday Dec 22, after Monday's opening: the next is Wednesday.
    const next = nextMeeting(weekdays, settings, at("2026-12-22T00:00:00Z"));
    expect(next?.date).toBe("2026-12-23");
    expect(next?.cutAt).toBe(at("2026-12-25T10:00:00Z"));
    const apart = [
      { routineId: "a", schedule: daily("07:00", zone, [1]) },
      { routineId: "b", schedule: daily("08:00", zone, [2]) },
    ];
    expect(nextMeeting(apart, settings, at("2026-12-21T00:00:00Z"))).toBeNull();
  });

  it("finds the round due now, from the activation on and within the lookback", () => {
    const since = at("2026-12-18T12:00:00Z");
    const due = dueRound(sources, settings, at("2026-12-21T10:30:00Z"), since);
    expect(due?.round.date).toBe("2026-12-21");
    expect(due?.round.cutAt).toBe(at("2026-12-22T10:00:00Z"));
    // Dec 18 opened before the activation; Dec 19 and 20 came due without opening.
    expect(due?.earlier).toEqual(["2026-12-19", "2026-12-20"]);
    // Before today's opening the due round is yesterday's.
    expect(dueRound(sources, settings, at("2026-12-21T09:59:00Z"), since)?.round.date).toBe(
      "2026-12-20",
    );
    // Nothing came due since the activation.
    expect(
      dueRound(sources, settings, at("2026-12-21T09:59:00Z"), at("2026-12-21T09:00:00Z")),
    ).toBeNull();
    // At most three days back.
    const longAgo = dueRound(
      sources,
      settings,
      at("2026-12-21T10:30:00Z"),
      at("2026-12-01T00:00:00Z"),
    );
    expect(longAgo?.earlier).toEqual(["2026-12-19", "2026-12-20"]);
  });
});

describe("defaultRoundSettings, roundPlan and the preview", () => {
  const zone = "America/Sao_Paulo";
  const now = at("2026-12-21T09:00:00Z");

  it("proposes the first routine's zone and the latest time plus an hour", () => {
    const sources = [
      { routineId: "a", schedule: daily("07:00", zone) },
      { routineId: "b", schedule: daily("08:00", "UTC") },
    ];
    // UTC 08:00 is 05:00 in São Paulo: the latest is A's 07:00.
    expect(defaultRoundSettings(sources, now)).toEqual({ zone, deadline: "08:00" });
    expect(
      defaultRoundSettings(
        [
          { routineId: "a", schedule: daily("07:00", zone) },
          { routineId: "b", schedule: daily("23:30", zone) },
        ],
        now,
      ),
    ).toEqual({ zone, deadline: "23:59" });
    expect(defaultRoundSettings([], now)).toBeNull();
  });

  it("previews the next round and blocks nothing for a sound plan", () => {
    const sources = [
      source("a", daily("07:00", zone), "A"),
      source("b", daily("08:00", zone), "B"),
    ];
    const settings = { zone, deadline: "09:00" };
    const plan = roundPlan(sources, settings, now);
    expect(plan.block).toBeNull();
    expect(plan.warnings).toEqual([]);
    expect(plan.meetingDays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(describeNextRound(plan.next as never, ["A", "B"], settings)).toBe(
      "Next round: Mon, Dec 21 — “A” 07:00, “B” 08:00 · deadline 09:00",
    );
  });

  it("warns when a time is at or after the deadline and when the days differ", () => {
    const sources = [
      source("a", daily("07:00", zone, [1, 3, 5]), "A"),
      source("b", daily("08:00", zone), "B"),
    ];
    const plan = roundPlan(sources, { zone, deadline: "08:00" }, now);
    expect(plan.block).toBeNull();
    expect(plan.warnings).toEqual([
      expect.stringContaining("“B” runs at 08:00, at or after the deadline (08:00)"),
      "These routines do not run on the same days. A round opens only on the days they share: Mon, Wed and Fri.",
    ]);
  });

  it("blocks when the routines never meet or the deadline is not after the first time", () => {
    const apart = [
      source("a", daily("07:00", zone, [1]), "A"),
      source("b", daily("08:00", zone, [2]), "B"),
    ];
    expect(roundPlan(apart, { zone, deadline: "09:00" }, now).block).toContain(
      "never run on the same day",
    );
    const sources = [
      source("a", daily("07:00", zone), "A"),
      source("b", daily("08:00", zone), "B"),
    ];
    expect(roundPlan(sources, { zone, deadline: "07:00" }, now).block).toBe(
      "The deadline (07:00) must be after the first scheduled time (07:00).",
    );
    expect(roundPlan(sources, { zone, deadline: "06:00" }, now).block).toContain("must be after");
  });

  it("checks the deadline across the clock changes of the year, not only the next round", () => {
    const london = "Europe/London";
    const york = "America/New_York";
    // Mar 10: New York already moved its clocks, London not yet (Mar 29).
    const now = at("2026-03-10T00:00:00Z");
    const late = roundPlan(
      [source("a", daily("07:30", london), "A"), source("b", daily("03:00", york), "B")],
      { zone: london, deadline: "07:45" },
      now,
    );
    expect(late.block).toBeNull();
    // B is at 07:00 now: only from London's change does it run at 08:00, after the deadline.
    expect(late.warnings).toEqual([
      "From Sun, Mar 29, a clock change puts “B” at 08:00, at or after the deadline (07:45): its reply then arrives after the deadline.",
    ]);
    // The reverse: a deadline that is fine for the next round only, until London's change.
    const early = roundPlan(
      [source("a", daily("03:00", york), "A"), source("b", daily("04:00", york), "B")],
      { zone: london, deadline: "07:30" },
      now,
    );
    expect(early.next?.opensAt).toBe(at("2026-03-10T07:00:00Z"));
    expect(early.block).toBe(
      "From Sun, Mar 29, a clock change puts the first scheduled time at 08:00: the deadline (07:30) must be after it.",
    );
    // The same plan any other time of the year is blocked by its next round, as before.
    expect(
      roundPlan(
        [source("a", daily("03:00", york), "A"), source("b", daily("04:00", york), "B")],
        { zone: london, deadline: "07:30" },
        at("2026-06-10T00:00:00Z"),
      ).block,
    ).toBe("The deadline (07:30) must be after the first scheduled time (08:00).");
  });

  it("warns of the dates a clock change leaves a routine no run or two in the reference zone", () => {
    // London 00:00 in UTC: twice on Mar 29 (00:00 GMT, then 00:00 BST = 23:00 UTC), none on
    // Oct 25 (00:00 BST of the 25th is 23:00 UTC of the 24th; 00:00 GMT of the 26th is the 26th).
    const plan = roundPlan(
      [source("a", daily("00:00", "Europe/London"), "A"), source("b", daily("06:00"), "B")],
      { zone: "UTC", deadline: "07:00" },
      at("2026-01-10T12:00:00Z"),
    );
    expect(plan.block).toBeNull();
    expect(plan.warnings).toContain(
      "A clock change moves “A” to another day in UTC: no run on Sun, Oct 25, so no round opens that day; two runs on Sun, Mar 29, and only the first counts.",
    );
    // A time a DST forward change skips: no run, no round, that day.
    const gap = roundPlan(
      [
        source("a", daily("02:30", "America/New_York"), "A"),
        source("b", daily("06:00", "America/New_York"), "B"),
      ],
      { zone: "America/New_York", deadline: "07:00" },
      at("2026-01-10T12:00:00Z"),
    );
    expect(gap.warnings).toEqual([
      "A clock change moves “A” to another day in America/New_York: no run on Sun, Mar 8, so no round opens that day.",
    ]);
    // Routines of the reference zone away from midnight: nothing to say.
    expect(
      roundPlan(
        [
          source("a", daily("07:00", "Europe/London"), "A"),
          source("b", daily("08:00", "Europe/London"), "B"),
        ],
        { zone: "Europe/London", deadline: "09:00" },
        at("2026-01-10T12:00:00Z"),
      ).warnings,
    ).toEqual([]);
  });

  it("warns, without blocking, when a clock change pauses the rounds part of the year", () => {
    // A at 00:30 London is 00:30 UTC on Mondays in winter, but 23:30 UTC on Sundays in summer
    // (Mar 28 to Oct 31, 2027): B at 05:00 UTC on Mondays then shares no day with it.
    const sources = [
      source("a", daily("00:30", "Europe/London", [1]), "A"),
      source("b", daily("05:00", "UTC", [1]), "B"),
    ];
    const settings = { zone: "UTC", deadline: "06:00" };
    const pause =
      "Rounds pause part of the year: after Mon, Mar 22, a clock change keeps these routines from running on the same day until Mon, Nov 1, so no round opens in between.";
    const march = roundPlan(sources, settings, at("2027-03-10T00:00:00Z"));
    expect(march.block).toBeNull();
    expect(march.next?.date).toBe("2027-03-15");
    expect(march.meetingDays).toEqual([1]);
    expect(march.warnings).toEqual([pause]);
    // Once the season's last round opened, the next one is after the pause, not nowhere.
    const last = roundPlan(sources, settings, at("2027-03-22T00:30:10Z"));
    expect(last.block).toBeNull();
    expect(last.next?.date).toBe("2027-11-01");
    expect(last.warnings).toEqual([pause]);
    // The last round before the pause is cut by the first after it.
    const due = dueRound(sources, settings, at("2027-03-22T00:30:10Z"), at("2027-03-10T00:00:00Z"));
    expect(due?.round.date).toBe("2027-03-22");
    expect(due?.round.cutAt).toBe(at("2027-11-01T00:30:00Z"));
    // Activated during the pause: the next round is after it, on the days they share then.
    const summer = roundPlan(sources, settings, at("2027-06-01T00:00:00Z"));
    expect(summer.block).toBeNull();
    expect(summer.next?.date).toBe("2027-11-01");
    expect(summer.meetingDays).toEqual([1]);
    expect(summer.warnings).toEqual([
      "Rounds pause part of the year: until Mon, Nov 1, a clock change keeps these routines from running on the same day, so no round opens before then.",
    ]);
    // A pause that starts in another year names it.
    expect(roundPlan(sources, settings, at("2027-11-02T00:00:00Z")).warnings).toEqual([
      "Rounds pause part of the year: after Mon, Mar 20, 2028, a clock change keeps these routines from running on the same day until Mon, Oct 30, 2028, so no round opens in between.",
    ]);
  });

  it("names weekdays", () => {
    expect(weekdayList([1, 3, 5])).toBe("Mon, Wed and Fri");
    expect(weekdayList([0, 1, 2, 3, 4, 5, 6])).toBe("every day");
    expect(weekdayList([2])).toBe("Tue");
  });
});

describe("roundOfOccurrence", () => {
  const zone = "America/Sao_Paulo";
  const routineIds = ["a", "b"];

  it("dates a daily slot by its instant in the reference zone", () => {
    expect(
      roundOfOccurrence(
        { routineId: "a", identity: "daily.Asia/Tokyo.2026-12-22 08:00" },
        routineIds,
        zone,
      ),
    ).toEqual({
      kind: "slot",
      date: "2026-12-21",
      instant: at("2026-12-21T23:00:00Z"),
      identity: "daily.Asia/Tokyo.2026-12-22 08:00",
    });
    expect(parseDailyIdentity("daily.America/Sao_Paulo.2026-12-21 07:00")).toEqual({
      zone,
      date: "2026-12-21",
      time: "07:00",
      instant: at("2026-12-21T10:00:00Z"),
    });
    expect(parseDailyIdentity("daily.Not/AZone.2026-12-21 07:00")).toBeNull();
  });

  it("agrees with slotOnReferenceDate: a date's slot is one identity, another is not its slot", () => {
    // New York 22:30 in São Paulo: on Mar 8 New York moves its clocks, and 22:30 of Mar 8 (EDT)
    // falls on Mar 8 in São Paulo too, like 22:30 of Mar 7 (EST, 00:30 of Mar 8 there).
    const zone = "America/Sao_Paulo";
    const york = { routineId: "a", schedule: daily("22:30", "America/New_York") };
    const expected = slotOnReferenceDate(york, "2026-03-08", zone);
    expect(expected?.identity).toBe("daily.America/New_York.2026-03-07 22:30");
    const other = "daily.America/New_York.2026-03-08 22:30";
    const where = roundOfOccurrence({ routineId: "a", identity: other }, ["a"], zone);
    // It falls on the same date, but it is not the slot that date expects: only recorded there.
    expect(where).toMatchObject({ kind: "slot", date: "2026-03-08", identity: other });
    expect(where?.kind === "slot" && where.identity).not.toBe(expected?.identity);
    // From the next day on, each date has its one slot again.
    expect(slotOnReferenceDate(york, "2026-03-09", zone)?.identity).toBe(
      "daily.America/New_York.2026-03-09 22:30",
    );
  });

  it("refuses impossible dates and an empty request", () => {
    expect(parseDailyIdentity("daily.UTC.2026-13-40 07:00")).toBeNull();
    expect(parseDailyIdentity("daily.UTC.2026-02-30 07:00")).toBeNull();
    expect(parseDailyIdentity("daily.UTC.2026-02-28 24:00")).toBeNull();
    expect(
      roundOfOccurrence({ routineId: "a", identity: "manual." }, ["a"], "UTC", new Set([""])),
    ).toBeNull();
  });

  it("takes a manual run only when a round asked for it, and nothing else", () => {
    const reruns = new Set(["request-1"]);
    expect(
      roundOfOccurrence({ routineId: "b", identity: "manual.request-1" }, routineIds, zone, reruns),
    ).toEqual({ kind: "rerun", requestId: "request-1" });
    for (const identity of [
      "manual.request-2",
      "webhook.event-1",
      "interval.UTC.2026-12-21 07:00",
      "random.UTC.2026-12-21 07:00",
    ]) {
      expect(roundOfOccurrence({ routineId: "a", identity }, routineIds, zone, reruns)).toBeNull();
    }
    expect(
      roundOfOccurrence(
        { routineId: "c", identity: "daily.UTC.2026-12-21 07:00" },
        routineIds,
        zone,
      ),
    ).toBeNull();
  });
});

describe("round words and the source view", () => {
  const slotAt = "2026-12-21T08:00:00.000Z";
  /** Long after the slot's grace. */
  const slotLater = "2026-12-21T09:00:00.000Z";
  const monday = { date: "2026-12-21", zone: "UTC" };
  const expected = {
    routineId: "r2",
    state: "expected" as const,
    slot: { identity: "daily.UTC.2026-12-21 08:00", at: slotAt },
  };
  function board(
    patch: { missed?: Routine["missed"]; policy?: "ask" | "skip" | "latest" } = {},
    occurrences: Occurrence[] = [],
  ) {
    const routine = {
      id: "r2",
      name: "Stock",
      schedule: daily("08:00"),
      ...(patch.missed ? { missed: patch.missed } : {}),
    } as Routine;
    if (patch.policy && routine.schedule?.kind === "daily") routine.schedule.missed = patch.policy;
    return { routines: [routine], occurrences };
  }
  function occurrence(identity: string, state: Occurrence["state"]): Occurrence {
    return { routineId: "r2", identity, state, detail: null } as Occurrence;
  }

  it("says what is missing and how many replied", () => {
    const inputs = [
      { routineName: "Prices", state: "completed" as const },
      { routineName: "Stock", state: "expected" as const },
    ];
    expect(roundProgressLabel({ inputs } as never)).toBe("1 of 2 — missing “Stock”");
    expect(
      roundProgressLabel({
        inputs: inputs.map((input) => ({ ...input, state: "completed" })),
      } as never),
    ).toBe("2 of 2");
    expect(roundTitle({ date: "2026-12-21" })).toBe("Round Dec 21");
    expect(gapNote({ gapDates: ["2026-12-20"] })).toBe(
      "No round on Sun, Dec 20: Bastion was closed when it was due. Nothing is caught up.",
    );
    expect(gapNote({})).toBeNull();
    expect(
      incompleteRoundNote({
        round: { cutAt: "2026-12-22T07:00:00.000Z", zone: "UTC" } as never,
      }),
    ).toBe(
      "Incomplete — waiting until the next round opens (Tue, Dec 22 07:00). A missing reply that arrives meanwhile still releases the step, once.",
    );
  });

  it("reads a source not arrived yet from its routine", () => {
    const view = (b: ReturnType<typeof board> | null, now: string) =>
      roundSourceView(expected, b, monday, at(now));
    expect(view(board(), "2026-12-21T07:30:00.000Z")).toEqual({
      kind: "scheduled",
      label: "Scheduled 08:00",
    });
    expect(view(board(), "2026-12-21T08:01:00.000Z")?.kind).toBe("due");
    for (const policy of ["skip", "latest", "ask"] as const) {
      expect(view(board({ policy }), "2026-12-21T09:00:00.000Z")).toEqual({
        kind: "missed",
        label: "Missed while Bastion was closed",
        detail: MISSED_POLICY_EFFECT[policy],
      });
    }
    const pending = {
      count: 1,
      from: at(slotAt),
      to: at(slotAt),
      identity: expected.slot.identity,
    };
    expect(view(board({ missed: pending }), "2026-12-21T09:00:00.000Z")).toMatchObject({
      kind: "missed",
      detail: MISSED_ASK_PENDING,
    });
    const states: Array<[Occurrence["state"], string]> = [
      ["awaiting-approval", "awaiting-approval"],
      ["delivering", "delivering"],
      ["uncertain", "delivering"],
      ["failed", "delivery-failed"],
      ["cancelled", "cancelled"],
    ];
    for (const [state, kind] of states) {
      expect(
        view(board({}, [occurrence(expected.slot.identity, state)]), "2026-12-21T09:00:00.000Z")
          ?.kind,
      ).toBe(kind);
    }
    expect(roundSourceView({ ...expected, state: "waiting" }, board(), monday, 0)).toBeNull();
  });

  it("counts a reply that came once the round was over as recorded only", () => {
    const inputs = [
      { routineName: "Prices", state: "completed" as const },
      { routineName: "Stock", state: "completed" as const, afterRound: "closed" as const },
    ];
    expect(roundProgressLabel({ inputs } as never)).toBe("1 of 2 — missing “Stock”");
  });

  describe("what the routine's current state says of a missing source", () => {
    const run = (input: typeof expected = expected) => ({
      round: { status: "open", zone: "UTC", date: "2026-12-21" } as never,
      inputs: [{ ...input, routineName: "Stock" } as never],
    });
    const routineWith = (patch: Partial<Routine>) => ({
      routines: [{ ...board().routines[0], ...patch } as Routine],
      occurrences: [] as Occurrence[],
    });
    const check = (b: ReturnType<typeof routineWith>, now: string) => ({
      view: roundSourceView(expected, b, monday, at(now)),
      block: rerunSourceBlock(run(), "r2", b, at(now)),
    });

    it("follows a time changed during the round: no Run again while the new time is to come", () => {
      const later = routineWith({
        schedule: daily("08:30"),
        updatedAt: "2026-12-21T07:50:00.000Z",
      });
      const before = check(later, "2026-12-21T08:10:00.000Z");
      expect(before.view).toMatchObject({ kind: "scheduled", label: "Scheduled 08:30" });
      expect(before.block).toBe("The routine is scheduled at 08:30. Wait for it.");
      // Its run at the new time shows as the source's.
      const arrived = {
        ...later,
        occurrences: [occurrence("daily.UTC.2026-12-21 08:30", "delivering")],
      };
      expect(check(arrived, "2026-12-21T08:31:00.000Z")).toEqual({
        view: { kind: "delivering", label: "Being delivered to its agent" },
        block: "The routine's run for this round is on its way.",
      });
      // Within the grace of the new time it is due, not missed.
      expect(check(later, "2026-12-21T08:31:00.000Z").view?.kind).toBe("due");
    });

    it("says a time changed after it passed did not run, and offers Run again at once", () => {
      const earlier = routineWith({
        schedule: daily("07:45"),
        updatedAt: "2026-12-21T08:10:00.000Z",
      });
      const result = check(earlier, "2026-12-21T08:11:00.000Z");
      expect(result.view).toMatchObject({ kind: "not-run", label: "Not run" });
      expect(result.view?.detail).toContain("changed to 07:45 after that time had passed");
      expect(result.block).toBeNull();
    });

    it("says a routine no longer scheduled that day is not scheduled, and offers Run again", () => {
      // 2026-12-21 is a Monday; the routine now runs on Tuesdays only.
      const moved = check(routineWith({ schedule: daily("08:00", "UTC", [2]) }), slotLater);
      expect(moved.view).toMatchObject({ kind: "unscheduled", label: "Not scheduled" });
      expect(moved.block).toBeNull();
      const ends = check(
        routineWith({ endsAt: at("2026-12-21T07:59:00.000Z") }),
        "2026-12-21T07:30:00.000Z",
      );
      expect(ends.view).toMatchObject({ kind: "unscheduled" });
      expect(ends.view?.detail).toContain("ends before its time");
    });

    it("never claims a closed-app miss, nor offers Run again, for a routine that cannot run", () => {
      const cases: Array<[ReturnType<typeof routineWith>, string, string]> = [
        [
          routineWith({ ownerDeleted: true }),
          "Agent or thread deleted",
          "agent or thread was deleted",
        ],
        [
          routineWith({ endsAt: at("2026-12-21T08:30:00.000Z") }),
          "Schedule ended",
          "schedule has ended",
        ],
        [{ routines: [], occurrences: [] }, "Routine deleted", "no longer exists"],
      ];
      for (const [b, label, reason] of cases) {
        const result = check(b, slotLater);
        expect(result.view).toMatchObject({ kind: "unavailable", label });
        expect(result.block).toContain(reason);
      }
    });

    it("still says a slot of an unchanged schedule was missed while Bastion was closed", () => {
      const result = check(routineWith({ updatedAt: "2026-12-20T12:00:00.000Z" }), slotLater);
      expect(result.view?.label).toBe("Missed while Bastion was closed");
      expect(result.block).toBeNull();
    });
  });
});
