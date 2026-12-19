// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DailySchedule } from "../shared/routines";
import { wallOfDate } from "../shared/schedule-time";
import { slotOnReferenceDate } from "../shared/workflow-rounds";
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
});
