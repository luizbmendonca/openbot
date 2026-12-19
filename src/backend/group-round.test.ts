// @vitest-environment node
import { describe, expect, it } from "vitest";
import { type NextSpeaker, nextSpeaker, type RoundTurn, roundBudget } from "./group-round";

function said(participationId: string, options: { quote?: string; next?: string } = {}): RoundTurn {
  return {
    participationId,
    outcome: "said",
    quotedParticipationId: options.quote ?? null,
    nextParticipationId: options.next ?? null,
  };
}

function quiet(participationId: string, outcome: RoundTurn["outcome"] = "passed"): RoundTurn {
  return { participationId, outcome, quotedParticipationId: null, nextParticipationId: null };
}

const order = ["bia", "caio", "dora"];

describe("nextSpeaker", () => {
  const cases: Array<{
    name: string;
    eligible?: string[];
    turns: RoundTurn[];
    budget?: number;
    expected: NextSpeaker;
  }> = [
    {
      name: "starts with the first eligible voice in participant order",
      turns: [],
      expected: { kind: "speak", participationId: "bia", reason: "first-turn" },
    },
    {
      name: "follows a valid suggestion of the last reply",
      turns: [said("bia", { next: "dora" })],
      expected: { kind: "speak", participationId: "dora", reason: "suggested" },
    },
    {
      name: "drops a suggestion of itself and takes the next who has not spoken",
      turns: [said("bia", { next: "bia" })],
      expected: { kind: "speak", participationId: "caio", reason: "first-turn" },
    },
    {
      name: "drops a suggestion of someone not eligible",
      eligible: ["bia", "caio"],
      turns: [said("bia", { next: "dora" })],
      expected: { kind: "speak", participationId: "caio", reason: "first-turn" },
    },
    {
      name: "asks someone quoted who has not answered since",
      turns: [said("bia"), said("caio", { quote: "bia" }), said("dora")],
      expected: { kind: "speak", participationId: "bia", reason: "asked" },
    },
    {
      name: "never lets the last speaker speak twice in a row",
      eligible: ["bia"],
      turns: [said("bia")],
      expected: { kind: "stop", reason: "no-candidate" },
    },
    {
      name: "stops when the budget (every attempt, passes included) is used",
      turns: [said("bia"), quiet("caio"), said("dora"), quiet("bia"), quiet("caio")],
      budget: 5,
      expected: { kind: "stop", reason: "budget" },
    },
    {
      name: "stops early when everyone else passed after the last reply",
      turns: [said("bia"), quiet("caio"), quiet("dora")],
      expected: { kind: "stop", reason: "all-passed" },
    },
    {
      name: "a skipped or failed voice is not asked again before something new is said",
      turns: [said("bia"), quiet("caio", "failed")],
      expected: { kind: "speak", participationId: "dora", reason: "first-turn" },
    },
    {
      name: "stops with no one left when every voice spoke and no one was asked",
      eligible: ["bia", "caio"],
      turns: [said("bia"), said("caio")],
      expected: { kind: "stop", reason: "no-candidate" },
    },
    {
      name: "a mention round only gives the mentioned a turn",
      eligible: ["caio"],
      turns: [],
      expected: { kind: "speak", participationId: "caio", reason: "first-turn" },
    },
    {
      name: "no voices: nothing to run",
      eligible: [],
      turns: [],
      expected: { kind: "stop", reason: "no-voices" },
    },
  ];

  for (const entry of cases) {
    it(entry.name, () => {
      const eligible = entry.eligible ?? order;
      expect(
        nextSpeaker({
          order,
          eligible,
          turns: entry.turns,
          budget: entry.budget ?? roundBudget(eligible.length),
        }),
      ).toEqual(entry.expected);
    });
  }

  it("is deterministic: a whole round always plays the same way", () => {
    const play = () => {
      const turns: RoundTurn[] = [];
      const speakers: string[] = [];
      for (;;) {
        const next = nextSpeaker({ order, eligible: order, turns, budget: roundBudget(3) });
        if (next.kind === "stop") return { speakers, stop: next.reason };
        speakers.push(next.participationId);
        turns.push(
          speakers.length === 2
            ? said(next.participationId, { quote: "bia" })
            : said(next.participationId),
        );
      }
    };
    expect(play()).toEqual(play());
    expect(play()).toEqual({ speakers: ["bia", "caio", "dora", "bia"], stop: "no-candidate" });
  });
});
