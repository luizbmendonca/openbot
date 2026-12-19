// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DailySchedule } from "../shared/routines";
import { wallOfDate } from "../shared/schedule-time";
import { roundOfOccurrence, slotOnReferenceDate } from "../shared/workflow-rounds";
import { dueSlots } from "./routine-schedule";

function daily(time: string, zone: string): DailySchedule {
  return { kind: "daily", times: [time], zone, missed: "ask" };
}

describe("workflow rounds and the routine scheduler", () => {
  it("agrees with the scheduler on the identity and the instant, across DST changes", () => {
    for (const [time, zone, date] of [
      ["01:30", "America/New_York", "2026-11-01"],
      ["03:15", "America/New_York", "2026-03-08"],
      ["01:30", "Europe/Lisbon", "2026-10-25"],
      ["09:00", "Asia/Tokyo", "2026-12-21"],
    ]) {
      const schedule = daily(time, zone);
      const slot = slotOnReferenceDate({ routineId: "r", schedule }, date, zone);
      const due = dueSlots(
        schedule,
        "r",
        wallOfDate(date) - 24 * 3_600_000,
        wallOfDate(date) + 48 * 3_600_000,
      );
      expect(slot).not.toBeNull();
      const same = due.slots.find((candidate) => candidate.identity === slot?.identity);
      expect(same).toBeDefined();
      expect(same?.instant).toBe(slot?.instant);
    }
  });

  it("agrees across zones: each run of the scheduler is its date's slot, or only recorded", () => {
    let recorded = 0;
    for (const [time, zone, reference, from] of [
      ["00:00", "Europe/London", "UTC", "2026-03-28"],
      ["00:00", "Europe/London", "UTC", "2026-10-23"],
      ["22:30", "America/New_York", "America/Sao_Paulo", "2026-03-06"],
      ["22:30", "America/New_York", "America/Sao_Paulo", "2026-10-30"],
    ]) {
      const schedule = daily(time, zone);
      const source = { routineId: "r", schedule };
      // Three days, as far as the scheduler looks back, around the change.
      const start = wallOfDate(from) + 12 * 3_600_000;
      const due = dueSlots(schedule, "r", start, start + 3 * 24 * 3_600_000 - 60_000);
      expect(due.slots).toHaveLength(3);
      for (const run of due.slots) {
        const where = roundOfOccurrence(
          { routineId: "r", identity: run.identity },
          ["r"],
          reference,
        );
        if (where?.kind !== "slot") throw new Error(`Not a slot: ${run.identity}`);
        expect(where.instant).toBe(run.instant);
        const expected = slotOnReferenceDate(source, where.date, reference);
        // The date's slot is a run of the scheduler at the same instant; any other run that falls
        // on that date has another identity, so a round only records it.
        const same = due.slots.find((candidate) => candidate.identity === expected?.identity);
        if (expected && same) expect(same.instant).toBe(expected.instant);
        if (expected?.identity !== run.identity) {
          expect(expected).not.toBeNull();
          expect(expected?.instant).toBeLessThan(run.instant);
          recorded += 1;
        }
      }
    }
    // London's spring change and New York's: one run each that is not its date's slot.
    expect(recorded).toBe(2);
  });
});
