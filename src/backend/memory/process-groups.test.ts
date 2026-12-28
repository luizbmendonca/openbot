// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  familyKeyOf,
  groupOf,
  groupsOf,
  isGoodJob,
  jobName,
  newestCorrection,
  PROCESS_REDO_MS,
  selectJobs,
} from "./process-groups";
import type { ProcessHead, ProcessLabel } from "./process-types";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.parse("2027-01-04T12:00:00Z");

const label = (more: Partial<ProcessLabel> = {}, family = "relatório semanal"): ProcessLabel => ({
  title: "Relatório",
  family,
  familyKey: familyKeyOf(family),
  keywords: ["relatório"],
  verdict: "no_answer",
  saidTo: 0,
  relabelled: false,
  labelledAt: START,
  runId: null,
  sources: [],
  ...more,
});
/** What a label says of a job the person corrected or refused, in these entries. */
const said = (verdict: "corrected" | "refused", ...entries: number[]) =>
  label({ verdict, sources: entries.map((eventId) => ({ eventId, quote: `frase ${eventId}` })) });

/** A job that began at `at` and took a minute. */
function head(id: number, at: number, more: Partial<ProcessHead> = {}): ProcessHead {
  return {
    id,
    startedAt: START + at,
    endedAt: START + at + MINUTE,
    askedBy: "person",
    origin: "live",
    provider: "codex",
    ended: "finished",
    steps: 2,
    failedSteps: 0,
    request: "Monte o relatório",
    zone: "UTC",
    bodyVersion: 1,
    lastSaid: 0,
    lastSaidAt: 0,
    builtAt: START,
    label: label(),
    tries: null,
    ...more,
  };
}
const only = (heads: ProcessHead[]) => {
  const groups = groupsOf(heads);
  expect(groups).toHaveLength(1);
  return groups[0];
};
const ids = (jobs: readonly ProcessHead[]) => jobs.map(({ id }) => id);

describe("the newest correction of some jobs", () => {
  it("is the last entry that a label calls corrected or refused, with the newest job that quotes it", () => {
    const jobs = [
      head(10, 0, { label: said("corrected", 11, 31) }),
      head(20, DAY, { label: said("refused", 21) }),
      head(30, 2 * DAY, { label: said("corrected", 31) }),
      head(40, 3 * DAY, { label: { ...said("corrected", 41), verdict: "accepted" } }),
    ];
    expect(newestCorrection(jobs)).toEqual({ eventId: 31, quote: "frase 31", job: jobs[2] });
    expect(newestCorrection(jobs.slice(1, 2))).toMatchObject({ eventId: 21, job: { id: 20 } });
    expect(newestCorrection([jobs[3], head(50, 0, { label: null })])).toBeNull();
  });
});

describe("the key of a group's name", () => {
  it("ignores accents, case, punctuation and repeated spaces", () => {
    expect(familyKeyOf("  Relatório   SEMANAL, de vendas! ")).toBe("relatorio semanal de vendas");
    expect(familyKeyOf("Relatório".normalize("NFD"))).toBe(familyKeyOf("relatorio"));
    expect(familyKeyOf("週報")).toBe("週報");
    expect(familyKeyOf("+++")).not.toBe(familyKeyOf("???"));
  });

  it("keeps apart names that a sign or a mark of their script tells apart", () => {
    const names = ["C", "C++", "C#", "A+", "A"];
    expect(new Set(names.map(familyKeyOf)).size).toBe(names.length);
    expect(familyKeyOf(" Revisão de c++, SEMANAL")).toBe("revisao de c++ semanal");
    // Between or before words a sign is punctuation.
    expect(familyKeyOf("vendas+custos #3")).toBe("vendas custos 3");
    // The vowels of Hindi and the voiced sounds of Japanese are marks, and tell words apart.
    expect(familyKeyOf("की")).not.toBe(familyKeyOf("का"));
    expect(familyKeyOf("がい")).not.toBe(familyKeyOf("かい"));
    expect(familyKeyOf("がい".normalize("NFD"))).toBe(familyKeyOf("がい"));
  });
});

describe("groups", () => {
  it("put jobs of one name together, the newest first, and leave a job without a label alone", () => {
    const heads = [
      head(5, 0, { label: label({}, "Relatório Semanal") }),
      head(30, 3 * DAY, { label: null }),
      head(9, DAY, { label: null }),
      head(20, 2 * DAY),
      head(40, 4 * DAY, { label: label({}, "ata") }),
    ];
    const groups = groupsOf(heads);
    expect(groups.map(({ key, family, jobs }) => [key, family, ids(jobs)])).toEqual([
      ["f:ata", "ata", [40]],
      ["j:30", null, [30]],
      ["f:relatorio semanal", "relatório semanal", [5, 20]],
      ["j:9", null, [9]],
    ]);
    expect(groupOf(heads, 5)).toEqual(groups[2]);
    expect(groupOf(heads, 30)).toEqual(groups[1]);
    expect(groupOf(heads, 6)).toBeNull();
    // Nothing given is moved.
    expect(ids(heads)).toEqual([5, 30, 9, 20, 40]);
  });

  it("know a good job: finished and not refused", () => {
    expect(isGoodJob(head(1, 0))).toBe(true);
    expect(isGoodJob(head(1, 0, { label: null }))).toBe(true);
    expect(isGoodJob(head(1, 0, { label: said("corrected", 2) }))).toBe(true);
    expect(isGoodJob(head(1, 0, { label: said("refused", 2) }))).toBe(false);
    for (const ended of ["failed", "interrupted", "no_answer"] as const) {
      expect(isGoodJob(head(1, 0, { ended }))).toBe(false);
    }
    expect(jobName(801)).toBe("job -801");
  });

  it("open the newest good job, else the newest, and say why there is no good one", () => {
    const failed = (id: number) => head(id, id * DAY, { ended: "failed" });
    const refused = head(2, 2 * DAY, { label: said("refused", 3) });
    const told = (heads: ProcessHead[]) => {
      const { open, standing, times } = only(heads);
      return [open.id, standing, times];
    };
    expect(told([head(1, 0), head(2, DAY), failed(3)])).toEqual([2, "done", 2]);
    expect(told([failed(1), failed(4)])).toEqual([4, "unfinished", 0]);
    expect(told([failed(1), refused])).toEqual([2, "refused", 0]);
    expect(told([refused, failed(4)])).toEqual([4, "refused", 0]);
  });
});

describe("times a group was done", () => {
  it("counts a correction and its redo once", () => {
    const group = only([
      head(1, 0, { label: said("corrected", 10) }),
      head(10, 15 * MINUTE),
      head(50, 7 * DAY),
    ]);
    expect(group.times).toBe(2);
    expect(group.corrections).toEqual([
      { eventId: 10, quote: "frase 10", job: expect.objectContaining({ id: 1 }) },
    ]);
  });

  it("counts two jobs close in time twice when the first was not corrected", () => {
    expect(only([head(1, 0), head(10, 10 * MINUTE)]).times).toBe(2);
    expect(only([head(1, 0, { label: label({ verdict: "accepted" }) }), head(10, 0)]).times).toBe(
      2,
    );
  });

  it("knows a redo by its time, or late by the sentence that asked for it", () => {
    const corrected = head(1, 0, { label: said("corrected", 10) });
    expect(only([corrected, head(20, MINUTE + PROCESS_REDO_MS)]).times).toBe(1);
    expect(only([corrected, head(20, 2 * MINUTE + PROCESS_REDO_MS)]).times).toBe(2);
    expect(only([corrected, head(10, 2 * DAY)]).times).toBe(1);
    // A clock that was set back between the two: near is near, either way round.
    expect(only([corrected, head(20, -30 * MINUTE)]).times).toBe(1);
    expect(only([corrected, head(20, -PROCESS_REDO_MS)]).times).toBe(2);
  });

  it("does not take a routine's job inside hers for the redo of hers (O42)", () => {
    // Hers stopped, a routine's of the same group ran, and she went on with hers for an hour in all.
    const hers = head(1, 0, { endedAt: START + 60 * MINUTE, label: said("corrected", 40) });
    expect(only([hers, head(10, 30 * MINUTE)]).times).toBe(2);
    expect(only([hers, head(10, 60 * MINUTE - 1)]).times).toBe(2);
    // One that began when it ended, or soon after, is, also before the words that the label quotes.
    expect(only([hers, head(20, 60 * MINUTE)]).times).toBe(1);
    expect(only([hers, head(20, 70 * MINUTE)]).times).toBe(1);
    // Asked for after those words, it is after the end whatever the clock says.
    expect(only([hers, head(50, 30 * MINUTE)]).times).toBe(1);
    expect(only([hers, head(40, -3 * DAY)]).times).toBe(1);
  });

  it("counts a redo with the job it redoes when a routine's job stands between them (O50)", () => {
    const job = (id: number, from: number, to: number, more: Partial<ProcessHead> = {}) =>
      head(id, from * MINUTE, { endedAt: START + to * MINUTE, ...more });
    const hers = job(1, 0, 60, { label: said("corrected", 40) });
    const routine = job(10, 30, 31);
    expect(only([hers, routine]).times).toBe(2);
    // The redo is her next message, or one soon after it.
    expect(only([hers, routine, job(40, 70, 80)]).times).toBe(2);
    expect(only([hers, routine, job(50, 75, 80)]).times).toBe(2);
    expect(only([hers, routine, job(50, 60 + 121, 200)]).times).toBe(3);
    // Two of them inside, and a redo of the redo, which holds one too.
    const redone = job(40, 70, 300, { label: said("corrected", 60) });
    const chain = [hers, routine, job(20, 35, 36), redone, job(50, 200, 201), job(60, 305, 310)];
    expect(only(chain).times).toBe(4);
    expect(only(chain.filter(({ id }) => ![10, 20, 50].includes(id))).times).toBe(1);
    // Only the redo was good.
    const refused = { ...hers, label: said("refused", 40) };
    expect(only([refused, routine, job(40, 70, 80)]).times).toBe(2);
    expect(only([refused, routine]).times).toBe(1);
    // The routine's was corrected and hers was not: what follows hers is another time.
    const accepted = job(1, 0, 60);
    const wrong = { ...routine, label: said("corrected", 35) };
    expect(only([accepted, wrong, job(50, 70, 80)]).times).toBe(3);
  });

  it("knows by her words which job ended last when the clock was set back (O50)", () => {
    // The first is dated two hours ahead of what came after it; its words were said before the next.
    const ahead = head(1, 120 * MINUTE, {
      label: label({ verdict: "accepted", sources: [{ eventId: 5, quote: "boa" }] }),
    });
    const corrected = head(10, 0, { label: said("corrected", 20) });
    expect(only([ahead, corrected, head(20, 5 * MINUTE)]).times).toBe(2);
  });

  it("counts a chain of redos once, and a refused job when its redo is good", () => {
    expect(
      only([
        head(1, 0, { label: said("refused", 10) }),
        head(10, 10 * MINUTE, { label: said("corrected", 20) }),
        head(20, 20 * MINUTE),
      ]).times,
    ).toBe(1);
  });

  it("does not count a job that did not finish", () => {
    expect(only([head(1, 0, { ended: "failed" }), head(2, DAY)]).times).toBe(1);
    expect(only([head(1, 0, { ended: "interrupted" })]).times).toBe(0);
  });

  it("counts each corrected sentence once, whatever jobs quote it", () => {
    const { corrections } = only([
      head(1, 0, { label: said("corrected", 30, 10) }),
      head(20, DAY, { label: said("refused", 30) }),
      head(40, 2 * DAY, {
        label: label({ verdict: "accepted", sources: [{ eventId: 50, quote: "boa" }] }),
      }),
    ]);
    expect(corrections.map(({ eventId, job }) => [eventId, job.id])).toEqual([
      [10, 1],
      [30, 20],
    ]);
  });
});

describe("the jobs an answer shows", () => {
  const select = (heads: ProcessHead[], id: number, most?: number) => {
    const group = groupOf(heads, id);
    const selection = group && selectJobs(group, id, most);
    if (!selection) throw new Error("not in the group");
    return {
      shown: ids(selection.shown),
      avoid: selection.avoid.map(({ job, reason }) => [job.id, reason]),
      others: ids(selection.others),
      older: selection.older,
      corrections: selection.corrections.map(({ eventId }) => eventId),
    };
  };

  it("are the one asked for and the newest good ones, with the first one's correction told", () => {
    const five = [
      head(1, 0, { label: said("corrected", 5) }),
      head(10, 7 * DAY),
      head(20, 14 * DAY),
      head(30, 21 * DAY),
      head(40, 28 * DAY),
    ];
    expect(select(five, 40)).toEqual({
      shown: [20, 30, 40],
      avoid: [],
      others: [10, 1],
      older: 0,
      corrections: [5],
    });
    expect(select(five, 1)).toEqual({
      shown: [1, 30, 40],
      avoid: [],
      others: [20, 10],
      older: 0,
      corrections: [],
    });
    // Fewer, when they are too long together: the oldest go, never the one asked for.
    expect(select(five, 1, 2).shown).toEqual([1, 40]);
    expect(select(five, 1, 1).shown).toEqual([1]);
    expect(select(five, 1, 0).shown).toEqual([1]);
  });

  it("never let a failed or refused job take a place, unless it is the one asked for", () => {
    const heads = [
      head(1, 0),
      head(10, DAY, { label: said("refused", 11) }),
      head(20, 2 * DAY, { ended: "failed" }),
      head(30, 3 * DAY, { ended: "no_answer", label: said("refused", 31) }),
    ];
    expect(select(heads, 1)).toEqual({
      shown: [1],
      avoid: [
        [30, "not finished"],
        [20, "not finished"],
        [10, "refused by the person"],
      ],
      others: [],
      older: 0,
      corrections: [11, 31],
    });
    expect(select(heads, 20).shown).toEqual([1, 20]);
  });

  it("count what is neither shown nor named", () => {
    const heads = [
      ...Array.from({ length: 5 }, (_, index) => head(index + 1, index * DAY, { ended: "failed" })),
      ...Array.from({ length: 12 }, (_, index) =>
        head(index + 10, (index + 10) * DAY, { label: said("corrected", 100 + index) }),
      ),
    ];
    const selection = select(heads, 21);
    expect(selection).toEqual({
      shown: [19, 20, 21],
      avoid: [
        [5, "not finished"],
        [4, "not finished"],
        [3, "not finished"],
      ],
      others: [18, 17, 16, 15, 14],
      older: 4,
      corrections: [100, 101, 102, 103, 104, 105, 106, 107, 108],
    });
    const more = [...heads, ...[30, 31, 32].map((id) => head(id, id * DAY))];
    expect(select(more, 32).corrections).toEqual([
      102, 103, 104, 105, 106, 107, 108, 109, 110, 111,
    ]);
  });

  it("count apart those not to follow past three, and give the corrections past ten", () => {
    const pick = (heads: ProcessHead[]) => {
      const group = groupOf(heads, 90);
      const selection = group && selectJobs(group, 90, 1);
      if (!selection) throw new Error("not in the group");
      return { ...selection, corrections: selection.corrections.map(({ eventId }) => eventId) };
    };
    const jobs = (bad: number, corrected: number) => [
      ...Array.from({ length: bad }, (_, index) =>
        head(index + 1, index * DAY, { ended: "failed" }),
      ),
      ...Array.from({ length: corrected }, (_, index) =>
        head(index + 20, (index + 20) * DAY, { label: said("corrected", 100 + index) }),
      ),
      head(90, 90 * DAY),
    ];
    expect(pick(jobs(3, 10))).toMatchObject({ avoidMore: 0, older: 5, correctionsLeft: [] });
    const past = pick(jobs(5, 13));
    expect(past).toMatchObject({ avoidMore: 2, older: 8, correctionsLeft: [100, 101, 102] });
    expect(past.avoid).toHaveLength(3);
    expect(past.others).toHaveLength(5);
    expect(past.corrections).toEqual([103, 104, 105, 106, 107, 108, 109, 110, 111, 112]);
  });

  it("do not tell a sentence again that a shown job is corrected by", () => {
    const heads = [
      head(1, 0, { label: said("corrected", 30) }),
      head(20, DAY, { label: said("corrected", 30) }),
      head(40, 2 * DAY),
    ];
    expect(select(heads, 40, 2)).toMatchObject({ shown: [20, 40], corrections: [] });
  });

  it("are alone without a label", () => {
    const heads = [head(1, 0, { label: null }), head(2, DAY, { label: null })];
    expect(select(heads, 1)).toEqual({
      shown: [1],
      avoid: [],
      others: [],
      older: 0,
      corrections: [],
    });
    const group = groupOf(heads, 1);
    expect(group && selectJobs(group, 2)).toBeNull();
  });
});
