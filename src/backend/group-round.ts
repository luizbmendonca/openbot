import type { RoundStopReason } from "../shared/groups";

/**
 * The group's turn rule: pure and deterministic, so the same history always gives the same next
 * speaker. Nothing here reads a store, a clock or a model.
 */

/** One attempt of the current question, in order. */
export interface RoundTurn {
  participationId: string;
  /** said: published an utterance. passed: nothing new. failed: no response. skipped: by the person. */
  outcome: "said" | "passed" | "failed" | "skipped";
  /** The participant whose utterance this turn quoted. */
  quotedParticipationId: string | null;
  /** The participant this turn suggested next (already validated or not: checked here again). */
  nextParticipationId: string | null;
}

export interface NextSpeakerInput {
  /** Every active participation, in the group's participant order. */
  order: readonly string[];
  /** Who may speak in this round: mentioned, or every available voice. */
  eligible: readonly string[];
  /** The attempts made on the open question, oldest first. */
  turns: readonly RoundTurn[];
  /** Attempts allowed on the open question (N + 2 by default). */
  budget: number;
}

export type NextSpeaker =
  | { kind: "speak"; participationId: string; reason: "suggested" | "first-turn" | "asked" }
  | { kind: "stop"; reason: Exclude<RoundStopReason, "stopped"> };

/** N + 2 attempts per open question, where N is the number of eligible voices. */
export function roundBudget(eligibleCount: number): number {
  return eligibleCount + 2;
}

/**
 * Who speaks next on the open question, or why the round stops.
 * - Every attempt (a reply, a pass, a failure, a skip) uses the budget.
 * - The last speaker never speaks twice in a row, and a voice that passed since the last reply is
 *   not asked again until someone says something new.
 * - A valid suggestion of the last reply wins; then whoever has not had a turn yet, in participant
 *   order; then someone quoted or suggested who has not answered since.
 * - The round stops when the budget is used, when every remaining voice passed, or when no one is
 *   left to ask.
 */
export function nextSpeaker(input: NextSpeakerInput): NextSpeaker {
  const eligibleSet = new Set(input.eligible);
  const ordered = [
    ...input.order.filter((id) => eligibleSet.has(id)),
    // Eligible ids missing from the order (should not happen) still come, after the others.
    ...input.eligible.filter((id) => !input.order.includes(id)),
  ];
  if (ordered.length === 0) return { kind: "stop", reason: "no-voices" };
  if (input.turns.length >= input.budget) return { kind: "stop", reason: "budget" };

  let lastSaid = -1;
  for (let index = input.turns.length - 1; index >= 0; index -= 1) {
    if (input.turns[index]?.outcome === "said") {
      lastSaid = index;
      break;
    }
  }
  const lastSayer = lastSaid >= 0 ? (input.turns[lastSaid]?.participationId ?? null) : null;
  const lastTurn = input.turns.at(-1) ?? null;
  // Since the last reply: who passed, failed or was skipped has nothing new to add for now.
  const quietSinceSay = new Set(
    input.turns.slice(lastSaid + 1).map((turn) => turn.participationId),
  );
  const remaining = ordered.filter(
    (id) =>
      !quietSinceSay.has(id) && id !== lastSayer && id !== (lastTurn?.participationId ?? null),
  );
  if (remaining.length === 0) {
    const passed = input.turns.slice(lastSaid + 1).some((turn) => turn.outcome === "passed");
    return { kind: "stop", reason: passed ? "all-passed" : "no-candidate" };
  }

  const suggestion = lastTurn?.outcome === "said" ? lastTurn.nextParticipationId : null;
  if (suggestion && suggestion !== lastTurn?.participationId && remaining.includes(suggestion)) {
    return { kind: "speak", participationId: suggestion, reason: "suggested" };
  }

  const hadTurn = new Set(input.turns.map((turn) => turn.participationId));
  const first = remaining.find((id) => !hadTurn.has(id));
  if (first) return { kind: "speak", participationId: first, reason: "first-turn" };

  // Quoted or asked after their own last turn, and not answered since.
  const asked = new Set<string>();
  input.turns.forEach((turn, index) => {
    if (turn.outcome !== "said") return;
    for (const target of [turn.quotedParticipationId, turn.nextParticipationId]) {
      if (!target || target === turn.participationId) continue;
      const answeredSince = input.turns
        .slice(index + 1)
        .some((later) => later.participationId === target);
      if (!answeredSince) asked.add(target);
    }
  });
  const pending = remaining.find((id) => asked.has(id));
  if (pending) return { kind: "speak", participationId: pending, reason: "asked" };
  return { kind: "stop", reason: "no-candidate" };
}
