// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { RoutineSchedule } from "../shared/routines";
import { dueSlots, normalizeSchedule, randomMinutes } from "./routine-schedule";

const at = (instant: string) => Date.parse(instant);

describe("dueSlots", () => {
  it("finds the latest daily slot and counts the slots of a range", () => {
    const daily: RoutineSchedule = {
      kind: "daily",
      times: ["09:00"],
      zone: "UTC",
      missed: "latest",
    };
    const result = dueSlots(daily, "r", at("2026-12-10T08:00:00Z"), at("2026-12-12T10:00:00Z"));
    expect(result).toEqual({
      count: 3,
      first: { identity: "daily.UTC.2026-12-10 09:00", instant: at("2026-12-10T09:00:00Z") },
      latest: { identity: "daily.UTC.2026-12-12 09:00", instant: at("2026-12-12T09:00:00Z") },
      slots: [
        { identity: "daily.UTC.2026-12-10 09:00", instant: at("2026-12-10T09:00:00Z") },
        { identity: "daily.UTC.2026-12-11 09:00", instant: at("2026-12-11T09:00:00Z") },
        { identity: "daily.UTC.2026-12-12 09:00", instant: at("2026-12-12T09:00:00Z") },
      ],
    });
    // (from, now]: a slot at `from` is not due again; one at `now` is.
    expect(dueSlots(daily, "r", at("2026-12-10T09:00:00Z"), at("2026-12-10T09:00:00Z")).count).toBe(
      0,
    );
    expect(dueSlots(daily, "r", at("2026-12-10T08:59:59Z"), at("2026-12-10T09:00:00Z")).count).toBe(
      1,
    );
  });

  it("looks back at most three days", () => {
    const daily: RoutineSchedule = {
      kind: "daily",
      times: ["09:00"],
      zone: "UTC",
      missed: "latest",
    };
    const result = dueSlots(daily, "r", 0, at("2026-12-20T10:00:00Z"));
    expect(result.count).toBe(3);
    expect(result.first?.identity).toBe("daily.UTC.2026-12-18 09:00");
  });

  it("aligns interval slots to local midnight in the zone, inside the window and weekdays", () => {
    const interval: RoutineSchedule = {
      kind: "interval",
      everyMinutes: 45,
      zone: "America/Sao_Paulo",
      window: { start: "09:00", end: "12:00" },
      days: [1],
      missed: "latest",
    };
    // Monday 14 Dec 2026, 08:00 to 13:00 in São Paulo (UTC-3).
    const result = dueSlots(interval, "r", at("2026-12-14T11:00:00Z"), at("2026-12-14T16:00:00Z"));
    // 45-minute slots of the day: …, 09:00, 09:45, 10:30, 11:15, 12:00 (end excluded).
    expect(result.count).toBe(4);
    expect(result.first?.identity).toBe("interval.America/Sao_Paulo.2026-12-14 09:00");
    expect(result.latest?.identity).toBe("interval.America/Sao_Paulo.2026-12-14 11:15");
    // Tuesday is not chosen.
    expect(
      dueSlots(interval, "r", at("2026-12-15T11:00:00Z"), at("2026-12-15T16:00:00Z")).count,
    ).toBe(0);
  });

  it("runs a window that crosses midnight on the weekday of each slot's own date", () => {
    const interval: RoutineSchedule = {
      kind: "interval",
      everyMinutes: 60,
      zone: "UTC",
      window: { start: "22:00", end: "02:00" },
      days: [1],
      missed: "latest",
    };
    // Sunday 13 Dec 12:00 to Tuesday 15 Dec 12:00 UTC.
    const result = dueSlots(interval, "r", at("2026-12-13T12:00:00Z"), at("2026-12-15T12:00:00Z"));
    // Monday 00:00 and 01:00 (early part of Monday's own window), then 22:00 and 23:00.
    expect(result.count).toBe(4);
    expect(result.first?.identity).toBe("interval.UTC.2026-12-14 00:00");
    expect(result.latest?.identity).toBe("interval.UTC.2026-12-14 23:00");
  });

  it("has a slot at each of several daily times, on the chosen weekdays", () => {
    const daily: RoutineSchedule = {
      kind: "daily",
      times: ["08:00", "17:30"],
      zone: "UTC",
      days: [1, 2, 3, 4, 5],
      missed: "latest",
    };
    // Saturday 12 Dec to Tuesday 15 Dec 12:00 UTC: Monday's two and Tuesday's 08:00.
    const result = dueSlots(daily, "r", at("2026-12-12T00:00:00Z"), at("2026-12-15T12:00:00Z"));
    expect(result.count).toBe(3);
    expect(result.first?.identity).toBe("daily.UTC.2026-12-14 08:00");
    expect(result.latest?.identity).toBe("daily.UTC.2026-12-15 08:00");
  });

  it("draws random minutes per date: fixed, distinct, inside the window", () => {
    const random = {
      kind: "random" as const,
      count: 6,
      window: { start: "22:00", end: "02:00" },
      zone: "UTC",
      missed: "latest" as const,
    };
    const monday = randomMinutes(random, "routine-a", "2026-12-14");
    expect(monday).toEqual(randomMinutes(random, "routine-a", "2026-12-14"));
    expect(new Set(monday).size).toBe(6);
    expect(monday).toEqual([...monday].sort((a, b) => a - b));
    for (const minute of monday) expect(minute >= 22 * 60 || minute < 2 * 60).toBe(true);
    expect(randomMinutes(random, "routine-a", "2026-12-15")).not.toEqual(monday);
    expect(randomMinutes(random, "routine-b", "2026-12-14")).not.toEqual(monday);
    // Editing the schedule draws again.
    expect(randomMinutes({ ...random, count: 5 }, "routine-a", "2026-12-14")).not.toEqual(
      monday.slice(0, 5),
    );
    // A window exactly as long as the count takes every minute.
    expect(
      randomMinutes({ ...random, count: 3, window: { start: "09:00", end: "09:03" } }, "x", "d"),
    ).toEqual([540, 541, 542]);

    const result = dueSlots(
      random,
      "routine-a",
      at("2026-12-14T00:00:00Z"),
      at("2026-12-15T00:00:00Z"),
    );
    // Monday's own window: 00:00–02:00 and 22:00–24:00 of 14 Dec.
    expect(result.count).toBe(6);
    expect(result.latest?.identity.startsWith("random.UTC.2026-12-14 ")).toBe(true);
  });

  it("skips nonexistent local slots and counts a repeated one once", () => {
    const interval: RoutineSchedule = {
      kind: "interval",
      everyMinutes: 30,
      zone: "America/New_York",
      missed: "latest",
    };
    // Forward: 2027-03-14 02:00 and 02:30 do not exist (01:59 EST → 03:00 EDT).
    const forward = dueSlots(interval, "r", at("2027-03-14T06:00:00Z"), at("2027-03-14T07:30:00Z"));
    // 01:00 EST (06:00Z, excluded), 01:30 EST, 03:00 EDT (07:00Z), 03:30 EDT (07:30Z).
    expect(forward.count).toBe(3);
    expect(forward.latest?.identity).toBe("interval.America/New_York.2027-03-14 03:30");
    // Backward: 2026-11-01 01:00 and 01:30 happen twice.
    const backward = dueSlots(
      interval,
      "r",
      at("2026-11-01T04:59:00Z"),
      at("2026-11-01T07:00:00Z"),
    );
    // 01:00 EDT, 01:30 EDT, 01:00 EST, 01:30 EST, 02:00 EST: three local slots.
    expect(backward.count).toBe(3);
    expect(backward.first?.identity).toBe("interval.America/New_York.2026-11-01 01:00");
    expect(backward.latest).toEqual({
      identity: "interval.America/New_York.2026-11-01 02:00",
      instant: at("2026-11-01T07:00:00Z"),
    });
  });
});

describe("normalizeSchedule", () => {
  it("reads a schedule without kind as daily and drops an all-days choice", () => {
    expect(
      normalizeSchedule({
        time: "09:00",
        zone: " UTC ",
        missed: "skip",
        days: [0, 1, 2, 3, 4, 5, 6],
      }),
    ).toEqual({ kind: "daily", times: ["09:00"], zone: "UTC", missed: "skip" });
    expect(
      normalizeSchedule({
        kind: "daily",
        time: "09:00",
        zone: "UTC",
        days: [5, 1, 1],
        missed: "latest",
      }),
    ).toEqual({ kind: "daily", times: ["09:00"], zone: "UTC", days: [1, 5], missed: "latest" });
  });

  it("sorts several daily times, drops repeats and reads a single time", () => {
    expect(
      normalizeSchedule({ kind: "daily", times: ["17:30", "08:00", "17:30"], zone: "UTC" }),
    ).toEqual({ kind: "daily", times: ["08:00", "17:30"], zone: "UTC", missed: "ask" });
    const base = { kind: "daily", zone: "UTC", missed: "ask" };
    expect(() => normalizeSchedule({ ...base, times: [] })).toThrow("1 to 24 times");
    const many = Array.from(
      { length: 25 },
      (_, hour) => `${String(hour % 24).padStart(2, "0")}:${hour < 24 ? "00" : "30"}`,
    );
    expect(() => normalizeSchedule({ ...base, times: many })).toThrow("1 to 24 times");
    expect(() => normalizeSchedule({ ...base, times: ["8:00"] })).toThrow("Invalid daily");
    expect(() => normalizeSchedule({ ...base })).toThrow("Invalid daily");
  });

  it("validates random times: count, a required window that fits them", () => {
    const base = { kind: "random", zone: "UTC", missed: "skip", count: 3 };
    const window = { start: "22:00", end: "01:00" };
    expect(normalizeSchedule({ ...base, window, days: [1, 2, 3, 4, 5] })).toEqual({
      kind: "random",
      count: 3,
      window,
      zone: "UTC",
      days: [1, 2, 3, 4, 5],
      missed: "skip",
    });
    expect(() => normalizeSchedule({ ...base })).toThrow("need a time window");
    expect(() => normalizeSchedule({ ...base, count: 0, window })).toThrow("1 to 24 random");
    expect(() => normalizeSchedule({ ...base, count: 25, window })).toThrow("1 to 24 random");
    expect(() => normalizeSchedule({ ...base, count: 2.5, window })).toThrow("1 to 24 random");
    expect(() => normalizeSchedule({ ...base, window: { start: "09:00", end: "09:02" } })).toThrow(
      "Only 2 minutes fit",
    );
    expect(() => normalizeSchedule({ ...base, window: { start: "09:00", end: "09:00" } })).toThrow(
      "must not be empty",
    );
  });

  it("refuses invalid intervals, windows and weekdays", () => {
    const base = { kind: "interval", zone: "UTC", missed: "latest" };
    expect(() => normalizeSchedule({ ...base, everyMinutes: 4 })).toThrow("5 to 1440");
    expect(() => normalizeSchedule({ ...base, everyMinutes: 1441 })).toThrow("5 to 1440");
    expect(() => normalizeSchedule({ ...base, everyMinutes: 7.5 })).toThrow("whole minutes");
    expect(() =>
      normalizeSchedule({ ...base, everyMinutes: 30, window: { start: "09:00", end: "09:00" } }),
    ).toThrow("must not be empty");
    expect(() =>
      normalizeSchedule({ ...base, everyMinutes: 60, window: { start: "09:10", end: "09:50" } }),
    ).toThrow("No run fits");
    expect(() => normalizeSchedule({ ...base, everyMinutes: 30, days: [7] })).toThrow("weekdays");
    expect(() => normalizeSchedule({ ...base, everyMinutes: 30, zone: "Mars/Base" })).toThrow(
      "Unknown time zone",
    );
    expect(() => normalizeSchedule({ ...base, kind: "cron", everyMinutes: 30 })).toThrow(
      "Invalid schedule",
    );
  });
});
