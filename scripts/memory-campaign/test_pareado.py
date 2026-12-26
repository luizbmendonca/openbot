"""Somente posições e medições artificiais, sem acesso a contas ou dados da campanha."""

import contextlib
import io
import json
import unittest
from unittest.mock import patch

from matrix import ARMS, MODELS
from pareado import PLAN, common, histories, main, matched, select


def task(name, ok, probe=False):
    return {"id": name, "ok": ok, "probe": probe}


def cell(pos, items, tokens=100, latency=300, cache=20):
    model, arm, _, slug = pos.split("-", 3)
    chain = ("claude/" if model == "h" else "codex/") + MODELS[model]
    if slug.startswith("troca-"):
        chain += " → claude/" + MODELS["h"]
    run = dict(
        arm=ARMS[arm],
        model=chain,
        fake=False,
        status="completed",
        unsupported=0,
        callsNotCompleted=0,
        mismatches=[],
        estimated=False,
        totalTokens=tokens,
        latencyMs=latency,
        conversation=dict(
            inputTokens=80 if tokens else None,
            cachedInputTokens=cache if tokens else None,
            uncachedInputTokens=80 - cache if tokens else None,
        ),
    )
    score = dict(posicao=pos, block=PLAN[pos], items=items)
    if score["block"] == "vivo":
        score["referenceWindow"] = 133000 if slug.startswith("espacado-") else 51300
    return run, score


def data(*pairs):
    return tuple({f"run-{i}": pair[j] for i, pair in enumerate(pairs)} for j in (0, 1))


def history(cells, name, model, arm):
    return next(
        s for s in histories(cells) if (s["group"], s["model"], s["arm"]) == (name, model, arm)
    )


class Paired(unittest.TestCase):
    def test_intersection_excludes_invalid_items_controls_and_non_matching_repetitions(self):
        base = [
            task("a", True),
            task("b", False),
            task("invalid", None),
            task("test-rubi", False, True),
            task("top", True, True),
        ]
        next_ = [
            task("a", False),
            task("b", True),
            task("invalid", True),
            task("test-rubi", True, True),
            task("top", True, True),
            task("extra", True),
        ]
        runs, scores = data(
            cell("l-n-1-quadros-a", base),
            cell("l-b-1-quadros-a", next_, 110, 900, 12),
            cell("l-n-2-quadros-b", base),
            cell("l-b-1-quadros-b", next_),
            cell("a-c-1-quadros-a", next_),
        )
        rows = matched(select(runs, scores))
        self.assertEqual(len(rows), 1)
        pair = rows[0]
        self.assertEqual((pair["edge"], pair["runs"], pair["tasks"]), ("nb", 1, 2))
        self.assertEqual((pair["wins"], pair["losses"], pair["probes"]), (1, 1, 1))
        self.assertEqual((pair["ms"], pair["tokens"]), (600, 10))
        self.assertEqual((pair["cached"], pair["uncached"]), (-8, 8))

    def test_common_scenarios_exclude_extra_jobs_and_later_repetitions(self):
        ok = [task("test-familia", True)]
        observations = [
            cell(f"l-{arm}-1-job-{kind}-{side}", ok, tokens)
            for arm, tokens in zip("bcj", [100, 120, 150])
            for kind in ("ficha", "mosaico")
            for side in "ab"
        ]
        self.assertEqual(list(common(select(*data(*observations[:-1])))), [])
        observations.extend([cell("l-c-1-job-ditado", ok), cell("l-j-2-job-ficha-a", ok)])
        rows = list(common(select(*data(*observations))))
        self.assertEqual([r[2] for r in rows], ["4/4"] * 3)
        self.assertEqual([r[-1] for r in rows], [None, "+80", "+120"])

    def test_cost_includes_incorrect_attempts_and_keeps_no_denominator_absent(self):
        bad, good = [task("q", False)], [task("q", True)]
        cells = select(
            *data(
                cell("l-b-1-lme-01", bad, 100),
                cell("l-c-1-lme-01", bad, 300),
                cell("l-b-1-lme-02", bad, 200),
                cell("l-c-1-lme-02", good, 150),
            )
        )
        pair = matched(cells)[0]
        self.assertEqual(pair["perHit"], [None, 450])
        self.assertEqual(pair["hits"], [0, 1])
        self.assertEqual(pair["tokens"], 150)

    def test_claude_missing_tokens_keep_comparable_answers(self):
        good = [task("test-familia", True)]
        cells = select(
            *data(cell("h-c-1-job-ficha-b", good, None), cell("h-j-1-job-ficha-b", good, None))
        )
        pair = matched(cells)[0]
        self.assertEqual(pair["hits"], [1, 1])
        self.assertEqual(pair["perHit"], [None, None])
        self.assertIsNone(pair["cached"])
        self.assertEqual(history(cells, "Ficha", "h", "c")["complete"], 0)

    def test_histories_require_both_sides_for_every_repetition(self):
        good, bad = [task("x", True)], [task("x", False)]
        pairs = [
            cell("l-c-1-job-ficha-a", good),
            cell("l-c-1-job-ficha-b", good),
            cell("l-c-2-job-ficha-a", good),
        ]

        def read(group):
            return history(select(*data(*group)), "Ficha", "l", "c")

        result = read(pairs)
        self.assertEqual((result["complete"], result["planned"]), (1, 2))
        self.assertIsNone(result["allReps"])
        self.assertFalse(read(pairs + [cell("l-c-2-job-ficha-b", bad)])["allReps"])
        self.assertTrue(read(pairs + [cell("l-c-2-job-ficha-b", good)])["allReps"])

    def test_no_receipt_keeps_failure_on_the_decision_and_excludes_continuation(self):
        side_a = [task("action", False), task("continue", None)]
        side_b = [task("action", True), task("continue", True)]
        cells = select(*data(cell("l-n-1-quadros-a", side_a), cell("l-n-1-quadros-b", side_b)))
        row = history(cells, "Quadros", "l", "n")
        self.assertEqual((row["complete"], row["both"], row["firstN"], row["first"]), (1, 0, 1, 0))
        cells["l-n-1-quadros-a"][1][False, "action"] = True
        self.assertEqual(history(cells, "Quadros", "l", "n")["complete"], 0)

    def test_reject_mixing_pressure_windows(self):
        run, score = cell("a-c-1-quadros-a", [task("x", True)])
        score["referenceWindow"] = 95000
        with self.assertRaises(ValueError):
            select(*data((run, score)))

    def test_single_planned_side_and_auxiliary_probes(self):
        good = [task("x", True), task("top", None, True)]
        cells = select(
            *data(
                cell("a-c-1-quadros-a", good),
                cell("l-c-1-quadros-a", good),
                cell("l-c-1-quadros-b", good),
            )
        )
        one = history(cells, "Quadros", "a", "c")
        self.assertEqual((one["firstN"], one["secondN"], one["planned"]), (1, 0, 0))
        two = history(cells, "Quadros", "l", "c")
        self.assertEqual((two["both"], two["observedProbes"]), (1, 0))

    def test_public_pair_uses_source_and_variant_as_different_sides(self):
        good, bad = [task("q", True)], [task("q", False)]
        cells = select(*data(cell("a-c-1-beam-06", good), cell("a-c-1-beam-06-cf", bad)))
        row = history(cells, "BEAM", "a", "c")
        self.assertEqual([row[k] for k in ("first", "second", "both", "complete")], [1, 0, 0, 1])
        self.assertEqual(matched(cells), [])

    def test_bad_slot_or_duplicate_is_not_silently_replaced(self):
        a = cell("l-r-1-troca-b", [task("x", True)])
        with self.assertRaises(ValueError):
            select(*data(a, a))
        runs, scores = data(a)
        runs["run-0"]["model"] = "codex/" + MODELS["l"]
        with self.assertRaises(ValueError):
            select(runs, scores)
        runs["run-0"]["fake"] = True
        self.assertEqual(select(runs, scores), {})

    def test_cli_does_not_print_case_names_or_event_ids(self):
        marker = "marcador-privado-ficticio"
        runs, scores = data(
            cell("l-c-1-reserva", [task(marker, True)]),
            cell("l-n-1-reserva", [task(marker, False)]),
        )
        with (
            patch("sys.argv", ["pareado.py", "dados.json.gz", "notas.json"]),
            patch("pareado.Path.read_text", return_value=json.dumps(scores)),
            patch("pareado.read_runs", return_value=runs),
            contextlib.redirect_stdout(io.StringIO()) as out,
        ):
            main()
        self.assertNotIn(marker, out.getvalue())
        self.assertNotIn("run-0", out.getvalue())
        self.assertIn("0 → 1 / 1", out.getvalue())


if __name__ == "__main__":
    unittest.main()
