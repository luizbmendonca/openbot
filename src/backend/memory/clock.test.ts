// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  CLOCK_LINE_PREFIX,
  describeTimeZone,
  formatClockLine,
  formatMemoryStamp,
  isTimeZone,
  localTime,
  parseMemoryDate,
  stripClockLine,
  systemTimeZone,
  withClockLine,
} from "./clock";

const SAO_PAULO = "America/Sao_Paulo";
const NEW_YORK = "America/New_York";
const HOUR = 3_600_000;

const utc = (text: string) => Date.parse(`${text}:00.000Z`);
const iso = (instant: number | null) =>
  instant === null ? null : new Date(instant).toISOString().slice(0, 16);

describe("clock line", () => {
  it("tells the local date, time, weekday, zone and offset", () => {
    expect(formatClockLine(utc("2026-12-19T17:23"), SAO_PAULO)).toBe(
      "[Bastion clock] 2026-12-19 14:23 Saturday, America/Sao_Paulo (UTC-03:00)",
    );
    // Seconds are not shown, and midnight is 00:00 of the new day.
    expect(formatClockLine(utc("2026-12-19T17:23") + 59_999, SAO_PAULO)).toBe(
      "[Bastion clock] 2026-12-19 14:23 Saturday, America/Sao_Paulo (UTC-03:00)",
    );
    expect(formatClockLine(utc("2026-12-20T03:00"), SAO_PAULO)).toBe(
      "[Bastion clock] 2026-12-20 00:00 Sunday, America/Sao_Paulo (UTC-03:00)",
    );
    expect(formatClockLine(utc("2026-12-19T17:23"), "UTC")).toBe(
      "[Bastion clock] 2026-12-19 17:23 Saturday, UTC (UTC+00:00)",
    );
    expect(formatClockLine(utc("2026-12-19T17:23"), "Asia/Kolkata")).toBe(
      "[Bastion clock] 2026-12-19 22:53 Saturday, Asia/Kolkata (UTC+05:30)",
    );
    // The date is the zone's, not UTC's.
    expect(formatClockLine(utc("2026-12-19T17:23"), "Pacific/Auckland")).toBe(
      "[Bastion clock] 2026-12-20 06:23 Sunday, Pacific/Auckland (UTC+13:00)",
    );
    expect(formatClockLine(0, SAO_PAULO).startsWith(`${CLOCK_LINE_PREFIX} 1969-12-31 21:00 `)).toBe(
      true,
    );
  });

  it("follows daylight saving time", () => {
    // São Paulo had it until 2019: UTC-02:00 in summer.
    expect(formatClockLine(utc("2018-12-19T16:23"), SAO_PAULO)).toBe(
      "[Bastion clock] 2018-12-19 14:23 Wednesday, America/Sao_Paulo (UTC-02:00)",
    );
    expect(formatClockLine(utc("2018-07-19T17:23"), SAO_PAULO)).toBe(
      "[Bastion clock] 2018-07-19 14:23 Thursday, America/Sao_Paulo (UTC-03:00)",
    );
    // Clocks went from 23:59 on 3 November 2018 straight to 01:00.
    expect(formatClockLine(utc("2018-11-04T02:59"), SAO_PAULO)).toContain(
      "2018-11-03 23:59 Saturday",
    );
    expect(formatClockLine(utc("2018-11-04T03:00"), SAO_PAULO)).toBe(
      "[Bastion clock] 2018-11-04 01:00 Sunday, America/Sao_Paulo (UTC-02:00)",
    );
    // New York in 2026: 02:00 becomes 03:00 on 8 March, and 02:00 becomes 01:00 on 1 November.
    expect(formatClockLine(utc("2026-03-08T06:59"), NEW_YORK)).toBe(
      "[Bastion clock] 2026-03-08 01:59 Sunday, America/New_York (UTC-05:00)",
    );
    expect(formatClockLine(utc("2026-03-08T07:00"), NEW_YORK)).toBe(
      "[Bastion clock] 2026-03-08 03:00 Sunday, America/New_York (UTC-04:00)",
    );
    expect(formatClockLine(utc("2026-11-01T05:30"), NEW_YORK)).toBe(
      "[Bastion clock] 2026-11-01 01:30 Sunday, America/New_York (UTC-04:00)",
    );
    expect(formatClockLine(utc("2026-11-01T06:30"), NEW_YORK)).toBe(
      "[Bastion clock] 2026-11-01 01:30 Sunday, America/New_York (UTC-05:00)",
    );
  });

  it("heads a text and comes off again", () => {
    const now = utc("2026-12-19T17:23");
    const sent = withClockLine("Que dia é hoje?", now, SAO_PAULO);
    expect(sent).toBe(
      "[Bastion clock] 2026-12-19 14:23 Saturday, America/Sao_Paulo (UTC-03:00)\n\nQue dia é hoje?",
    );
    expect(stripClockLine(sent)).toBe("Que dia é hoje?");
    for (const zone of [SAO_PAULO, NEW_YORK, "UTC", "Etc/GMT+3", "Asia/Kathmandu"]) {
      for (const text of ["", "Olá", "\n\nComeça com linhas em branco", "linha 1\nlinha 2\n"]) {
        expect(stripClockLine(withClockLine(text, now, zone))).toBe(text);
      }
    }
    // However the line ending came back from a provider.
    const line = formatClockLine(now, SAO_PAULO);
    expect(stripClockLine(line)).toBe("");
    expect(stripClockLine(`${line}\nOlá`)).toBe("Olá");
    expect(stripClockLine(`${line}\r\n\r\nOlá`)).toBe("Olá");
  });

  it("removes only a clock line at the head, once", () => {
    const now = utc("2026-12-19T17:23");
    const line = formatClockLine(now, SAO_PAULO);
    for (const text of [
      "Que dia é hoje?",
      `Antes\n\n${line}\n\nDepois`,
      ` ${line}\n\nOlá`,
      "[Bastion clock] é o que aparece no começo?",
      "[Bastion clock] 2026-12-19 14:23 Saturday",
      `${line} e mais texto na mesma linha`,
    ]) {
      expect(stripClockLine(text)).toBe(text);
    }
    // What the person wrote stays, even when it looks like the line.
    expect(stripClockLine(withClockLine(`${line}\n\nOlá`, now, SAO_PAULO))).toBe(`${line}\n\nOlá`);
  });
});

describe("local time", () => {
  it("stamps a memory result with date, time and weekday", () => {
    expect(formatMemoryStamp(utc("2026-12-19T17:23"), SAO_PAULO)).toBe("2026-12-19 14:23 Sat");
    expect(formatMemoryStamp(utc("2026-12-20T02:59"), SAO_PAULO)).toBe("2026-12-19 23:59 Sat");
    expect(formatMemoryStamp(utc("2026-12-20T03:00"), SAO_PAULO)).toBe("2026-12-20 00:00 Sun");
    expect(formatMemoryStamp(utc("2018-12-19T16:23"), SAO_PAULO)).toBe("2018-12-19 14:23 Wed");
    expect(
      ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((day) =>
        formatMemoryStamp(utc(`${day}T12:00`), "UTC").slice(-3),
      ),
    ).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]);
  });

  it("gives the parts of a local time", () => {
    expect(localTime(utc("2026-12-19T17:23"), SAO_PAULO)).toEqual({
      date: "2026-12-19",
      time: "14:23",
      weekday: "Saturday",
      offsetMinutes: -180,
    });
    expect(localTime(utc("2026-06-19T17:23"), "Europe/Lisbon")).toEqual({
      date: "2026-06-19",
      time: "18:23",
      weekday: "Friday",
      offsetMinutes: 60,
    });
    expect(localTime(utc("2026-12-19T17:23"), "Asia/Kathmandu").offsetMinutes).toBe(345);
  });

  it("names a zone with its offset at that time", () => {
    expect(describeTimeZone(utc("2026-12-19T17:23"), SAO_PAULO)).toBe(
      "America/Sao_Paulo (UTC-03:00)",
    );
    expect(describeTimeZone(utc("2018-12-19T17:23"), SAO_PAULO)).toBe(
      "America/Sao_Paulo (UTC-02:00)",
    );
    expect(describeTimeZone(utc("2026-07-01T12:00"), NEW_YORK)).toBe(
      "America/New_York (UTC-04:00)",
    );
    expect(describeTimeZone(utc("2026-12-19T17:23"), "Asia/Kathmandu")).toBe(
      "Asia/Kathmandu (UTC+05:45)",
    );
  });

  it("knows a time zone from something else", () => {
    expect(isTimeZone(SAO_PAULO)).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone(systemTimeZone())).toBe(true);
    for (const value of ["Mars/Olympus_Mons", "", "São Paulo", 3, null, undefined]) {
      expect(isTimeZone(value)).toBe(false);
    }
  });
});

describe("parseMemoryDate", () => {
  const from = (value: string, zone = SAO_PAULO) => iso(parseMemoryDate(value, zone, "from"));
  const to = (value: string, zone = SAO_PAULO) => iso(parseMemoryDate(value, zone, "to"));

  it("reads a day as the whole local day", () => {
    expect(from("2026-12-17")).toBe("2026-12-17T03:00");
    expect(to("2026-12-17")).toBe("2026-12-18T03:00");
    expect(from("2026-12-17", "UTC")).toBe("2026-12-17T00:00");
    expect(to("2026-12-17", "UTC")).toBe("2026-12-18T00:00");
    expect(from("2026-12-17", "Asia/Kolkata")).toBe("2026-12-16T18:30");
    expect(to("2026-12-31", "Asia/Kolkata")).toBe("2026-12-31T18:30");
    expect(from("2028-02-29")).toBe("2028-02-29T03:00");
    expect(from(" 2026-12-17 ")).toBe("2026-12-17T03:00");
    // The day before yesterday, seen from 2026-12-19 14:23 in São Paulo: 23:59 of the 16th is
    // before the period, 23:59 of the 17th is inside it.
    const start = parseMemoryDate("2026-12-17", SAO_PAULO, "from") ?? 0;
    const end = parseMemoryDate("2026-12-17", SAO_PAULO, "to") ?? 0;
    const inside = (instant: number) => start <= instant && instant < end;
    expect(inside(utc("2026-12-17T02:59"))).toBe(false);
    expect(inside(utc("2026-12-17T03:00"))).toBe(true);
    expect(inside(utc("2026-12-18T02:59"))).toBe(true);
    expect(inside(utc("2026-12-18T03:00"))).toBe(false);
  });

  it("reads a minute as that whole minute", () => {
    expect(from("2026-12-17T09:30")).toBe("2026-12-17T12:30");
    expect(to("2026-12-17T09:30")).toBe("2026-12-17T12:31");
    expect(from("2026-12-17 09:30")).toBe("2026-12-17T12:30");
    expect(to("2026-12-17T23:59")).toBe("2026-12-18T03:00");
    expect(from("2026-12-17T00:00")).toBe(from("2026-12-17"));
  });

  it("takes whole a day that a clock change made shorter or longer", () => {
    // São Paulo, 4 November 2018: midnight did not exist; the day began at 01:00 and had 23 hours.
    expect(from("2018-11-04")).toBe("2018-11-04T03:00");
    expect(to("2018-11-04")).toBe("2018-11-05T02:00");
    expect(to("2018-11-03")).toBe(from("2018-11-04"));
    // A minute the clocks skipped holds nothing.
    expect(from("2018-11-04T00:30")).toBe("2018-11-04T03:00");
    expect(to("2018-11-04T00:30")).toBe("2018-11-04T03:00");
    // 16 February 2019: 23:00 to 23:59 happened twice; the day had 25 hours.
    expect(from("2019-02-16")).toBe("2019-02-16T02:00");
    expect(to("2019-02-16")).toBe("2019-02-17T03:00");
    expect(from("2019-02-17")).toBe("2019-02-17T03:00");
    // A repeated minute is taken both times.
    expect(from("2019-02-16T23:30")).toBe("2019-02-17T01:30");
    expect(to("2019-02-16T23:30")).toBe("2019-02-17T02:31");

    // New York, 2026.
    expect(from("2026-03-08", NEW_YORK)).toBe("2026-03-08T05:00");
    expect(to("2026-03-08", NEW_YORK)).toBe("2026-03-09T04:00");
    expect(from("2026-03-08T02:30", NEW_YORK)).toBe("2026-03-08T07:00");
    expect(from("2026-11-01", NEW_YORK)).toBe("2026-11-01T04:00");
    expect(to("2026-11-01", NEW_YORK)).toBe("2026-11-02T05:00");
    expect(from("2026-11-01T01:30", NEW_YORK)).toBe("2026-11-01T05:30");
    expect(to("2026-11-01T01:30", NEW_YORK)).toBe("2026-11-01T06:31");
    const length = (day: string, zone: string) =>
      ((parseMemoryDate(day, zone, "to") ?? 0) - (parseMemoryDate(day, zone, "from") ?? 0)) / HOUR;
    expect(length("2018-11-04", SAO_PAULO)).toBe(23);
    expect(length("2019-02-16", SAO_PAULO)).toBe(25);
    expect(length("2026-03-08", NEW_YORK)).toBe(23);
    expect(length("2026-11-01", NEW_YORK)).toBe(25);
    expect(length("2026-12-17", SAO_PAULO)).toBe(24);
    // A zone that skipped a whole day: Samoa had no 30 December 2011.
    expect(length("2011-12-30", "Pacific/Apia")).toBe(0);
    expect(to("2011-12-29", "Pacific/Apia")).toBe(from("2011-12-31", "Pacific/Apia"));
  });

  it("ends a day when the next first begins, where the clocks show midnight twice", () => {
    // Havana, 5 November 2023: at 01:00 the clocks went back to 00:00.
    const HAVANA = "America/Havana";
    expect(from("2023-11-05", HAVANA)).toBe("2023-11-05T04:00");
    expect(to("2023-11-04", HAVANA)).toBe("2023-11-05T04:00");
    expect(to("2023-11-04T23:59", HAVANA)).toBe("2023-11-05T04:00");
    expect(to("2023-11-05", HAVANA)).toBe("2023-11-06T05:00");
    // 00:30 of the 5th happened twice: a period that starts or ends there takes both.
    expect(from("2023-11-05T00:30", HAVANA)).toBe("2023-11-05T04:30");
    expect(to("2023-11-05T00:30", HAVANA)).toBe("2023-11-05T05:31");
    expect(to("2023-11-05T00:59", HAVANA)).toBe("2023-11-05T06:00");
  });

  it("takes a day whole where the clocks changed a minute after midnight", () => {
    // Newfoundland changed its clocks at 00:01 until 2011.
    const ST_JOHNS = "America/St_Johns";
    // 14 March 2010: 00:01 became 01:01. The day began at 00:00, as any other, and had 23 hours.
    expect(from("2010-03-14", ST_JOHNS)).toBe("2010-03-14T03:30");
    expect(to("2010-03-14", ST_JOHNS)).toBe("2010-03-15T02:30");
    // Its first minute happened; the hour after it did not.
    expect(from("2010-03-14T00:00", ST_JOHNS)).toBe("2010-03-14T03:30");
    expect(to("2010-03-14T00:00", ST_JOHNS)).toBe("2010-03-14T03:31");
    expect(from("2010-03-14T00:30", ST_JOHNS)).toBe("2010-03-14T03:31");
    expect(to("2010-03-14T00:30", ST_JOHNS)).toBe("2010-03-14T03:31");
    expect(from("2010-03-14T01:01", ST_JOHNS)).toBe("2010-03-14T03:31");
    expect(to("2010-03-14T01:01", ST_JOHNS)).toBe("2010-03-14T03:32");

    // 7 November 2010: 00:01 became 23:01 of the 6th. The 7th first began at 02:30 UTC, a minute
    // before the clocks went back: there the 6th ends. The hour of the 6th that the clocks then
    // showed again is in the period of the 7th, which ends when the 8th begins.
    expect(from("2010-11-06", ST_JOHNS)).toBe("2010-11-06T02:30");
    expect(to("2010-11-06", ST_JOHNS)).toBe("2010-11-07T02:30");
    expect(from("2010-11-07", ST_JOHNS)).toBe("2010-11-07T02:30");
    expect(to("2010-11-07", ST_JOHNS)).toBe("2010-11-08T03:30");
    // Midnight of the 7th, and 23:30 of the 6th, happened twice; 23:00 of the 6th only once.
    expect(from("2010-11-07T00:00", ST_JOHNS)).toBe("2010-11-07T02:30");
    expect(to("2010-11-07T00:00", ST_JOHNS)).toBe("2010-11-07T03:31");
    expect(from("2010-11-06T23:30", ST_JOHNS)).toBe("2010-11-07T02:00");
    expect(to("2010-11-06T23:30", ST_JOHNS)).toBe("2010-11-07T03:01");
    expect(from("2010-11-06T23:00", ST_JOHNS)).toBe("2010-11-07T01:30");
    expect(to("2010-11-06T23:00", ST_JOHNS)).toBe("2010-11-07T01:31");
    expect(from("2010-11-07T00:01", ST_JOHNS)).toBe("2010-11-07T03:31");

    // Days follow one another: no instant is left out, none is in two days.
    const days = ["2010-03-12", "2010-03-13", "2010-03-14", "2010-03-15", "2010-03-16"].concat([
      "2010-11-05",
      "2010-11-06",
      "2010-11-07",
      "2010-11-08",
      "2010-11-09",
    ]);
    const hours: number[] = [];
    for (const [index, day] of days.entries()) {
      const start = parseMemoryDate(day, ST_JOHNS, "from") ?? 0;
      const end = parseMemoryDate(day, ST_JOHNS, "to") ?? 0;
      hours.push((end - start) / HOUR);
      const next = days[index + 1];
      if (next?.slice(0, 7) === day.slice(0, 7))
        expect(to(day, ST_JOHNS)).toBe(from(next, ST_JOHNS));
    }
    expect(hours).toEqual([24, 24, 23, 24, 24, 24, 24, 25, 24, 24]);
  });

  it("finds the instant in a zone ahead of UTC, on the day its clocks change", () => {
    // Auckland, 27 September 2026: 02:00 became 03:00. Midnight was still at UTC+12.
    const AUCKLAND = "Pacific/Auckland";
    expect(from("2026-09-27", AUCKLAND)).toBe("2026-09-26T12:00");
    expect(to("2026-09-26", AUCKLAND)).toBe("2026-09-26T12:00");
    expect(to("2026-09-27", AUCKLAND)).toBe("2026-09-27T11:00");
    expect(from("2026-09-27T01:59", AUCKLAND)).toBe("2026-09-26T13:59");
    expect(from("2026-09-27T02:30", AUCKLAND)).toBe("2026-09-26T14:00");
    expect(to("2026-09-27T02:30", AUCKLAND)).toBe("2026-09-26T14:00");
    // 5 April 2026: 03:00 became 02:00, and 02:30 happened twice.
    expect(from("2026-04-05", AUCKLAND)).toBe("2026-04-04T11:00");
    expect(to("2026-04-05", AUCKLAND)).toBe("2026-04-05T12:00");
    expect(from("2026-04-05T02:30", AUCKLAND)).toBe("2026-04-04T13:30");
    expect(to("2026-04-05T02:30", AUCKLAND)).toBe("2026-04-04T14:31");
    // Lisbon, 25 October 2026: 02:00 became 01:00, and 01:30 happened twice.
    const LISBON = "Europe/Lisbon";
    expect(from("2026-10-25", LISBON)).toBe("2026-10-24T23:00");
    expect(to("2026-10-25", LISBON)).toBe("2026-10-26T00:00");
    expect(from("2026-10-25T01:30", LISBON)).toBe("2026-10-25T00:30");
    expect(to("2026-10-25T01:30", LISBON)).toBe("2026-10-25T01:31");
    // 29 March 2026: 01:00 became 02:00.
    expect(from("2026-03-29", LISBON)).toBe("2026-03-29T00:00");
    expect(to("2026-03-29", LISBON)).toBe("2026-03-29T23:00");
    expect(from("2026-03-29T01:30", LISBON)).toBe("2026-03-29T01:00");
    expect(to("2026-03-29T01:30", LISBON)).toBe("2026-03-29T01:00");
  });

  it("refuses what is not a date", () => {
    for (const value of [
      "",
      "ontem",
      "19/12/2026",
      "2026-12-19T24:00",
      "2026-12-19T12:60",
      "2026-13-01",
      "2026-00-10",
      "2026-02-30",
      "2026-02-29",
      "2026-12-32",
      "2026-12-19T12",
      "2026-12-19T12:00:00",
      "2026-12-19T12:00Z",
      "2026-12-19T12:00-03:00",
      "2026-12-19  12:00",
      "2026-1-9",
      "1969-12-31",
      "0000-01-01",
    ]) {
      expect(parseMemoryDate(value, SAO_PAULO, "from")).toBeNull();
      expect(parseMemoryDate(value, SAO_PAULO, "to")).toBeNull();
    }
    expect(parseMemoryDate(undefined as unknown as string, SAO_PAULO, "from")).toBeNull();
  });
});
