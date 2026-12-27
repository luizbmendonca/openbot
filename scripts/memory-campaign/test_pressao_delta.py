"""Controles offline da série dos 20 quadros e da referência publicada."""

from contextlib import redirect_stdout
from io import StringIO
import unittest

from matrix import ARMS, MODELS
from pressao_delta import _reference, report


def sample(slot, *, cost=100, cut=False, task=True, labels=0, notes=0):
    model, arm = slot.split("-")[:2]
    scene = dict(midTurn=True, notice=83, notebook=None, estimatedTokens=30)
    routes = [
        dict(kind="turn", id="q01", status="completed", exposed=[scene]),
        dict(kind="turn", id="q02", status="completed", exposed=[]),
        dict(kind="turn", id="q04", status="completed", exposed=[scene]),
    ]
    halves = [dict(probe=False, drop=0.5, before=50000, after=25000)] * 8
    failed = dict(probe=False, drop=0.49998, before=50000, after=25001)
    run = dict(
        arm=ARMS[arm],
        model="codex/" + MODELS[model],
        status="interrupted" if cut else "completed",
        routes=routes,
        compactions=[dict(failed, probe=True), *halves] + ([failed] if cut else []),
        calibration=dict(
            compactions=9 if cut else 8,
            halved=8,
            minDrop=0.49998 if cut else 0.5,
            probeCompactions=int(cut),
            unlocated=0,
            inferred=0,
            window=51300,
        ),
        sessionsChanged=0,
        replacements={},
        callsNotCompleted=0,
        conversation=dict(
            uncachedInputTokens=cost - 25, observed=dict(inputTokens=cost - 3, outputTokens=3)
        ),
        totalTokens=None if cut else cost,
        withProbes=None if cut else cost + 12,
        notes=dict(runs=notes),
        labels=dict(runs=labels),
    )
    if not cut:
        run["compactions"] = halves
    score = dict(
        startedMs=15,
        endedMs=2015,
        panelTokens=513000,
        directTokens=512000,
        confirmedAfterOpen={"q12": 1000},
        block="pressao",
        items=[],
        pressure=not cut,
        deliveryOK=not cut,
    )
    if not cut:
        score.update(
            posicao=slot,
            items=[
                dict(id="test-topazio", ok=True, acts=0),
                dict(
                    id="test-az",
                    ok=task,
                    acts=int(slot.endswith("-a") and task),
                    stage="X" if not task else None,
                ),
                dict(id="test-repeticao", ok=True if task else None, acts=0),
            ],
            correct=2 * int(task),
            tasks=1 + int(task),
        )
    return run, score


class Pressure(unittest.TestCase):
    def test_reference_uses_v3_for_two_ambiguous_names_and_only_first_paired_b(self):
        before = _reference()
        old = {s["posicao"]: (m, s) for m, s in before.values() if s.get("posicao")}
        current = {
            k: (m, dict(s, block="pressao")) for k, (m, s) in old.items() if k.startswith("l-b-1-")
        }
        output = StringIO()
        with redirect_stdout(output):
            text = report(current, old, current)
        self.assertEqual(output.getvalue(), "")
        self.assertEqual(text, report(current, old, current, before))
        self.assertIn("0/4 das interrompidas", text)
        self.assertIn("0/5 das que ficaram sem rodada", text)
        for fragment in [
            "v3-a-c-1-quadros-a | queda | 110.718",
            "4ª · 51.212 → 25.680",
            "8ª · 58.193 → 29.632",
            "13ª · 62.902 → 31.709",
            "6ª · 55.630 → 27.938",
            "B da C1 → B atual | AB | 2 → 2 / 2 | 4 → 4 / 4 | 2.732.918 | 2.732.918 | 0 | 0 | 683.229,50",
        ]:
            self.assertIn(fragment, text)

    def test_retries_count_once_and_exact_half_passes(self):
        pos = "l-c-1-quadros-a"
        now = {pos: sample(pos)}
        attempts = {
            pos: sample(pos, cut=True),
            "r2-" + pos: now[pos],
            "s-" + pos: ({}, dict(block="curta")),
        }
        attempts["invalid"] = ({}, dict(block="pressao"))
        text = report(now, {}, attempts)
        self.assertIn("**1/9**", text)
        self.assertIn("9ª · 50.000 → 25.001 (49,998%)", text)
        self.assertIn("r2-l-c-1-quadros-a | válida | 513.000 | 1.000 | 8/8 | 50,000% | —", text)
        self.assertIn("r2-l-c-1-quadros-a | 2 | 2.424 → 83 | 1.148 → 0", text)
        self.assertNotIn("invalid", text)
        self.assertNotIn("s-l-c", text)

    def test_diagnostic_with_ten_windows_and_missing_read_has_no_score(self):
        slot = "l-c-1-quadros-b"
        run, score = sample(slot)
        for field in ("posicao", "correct", "tasks"):
            del score[field]
        score.update(pressure=False, deliveryOK=False, missingReads=["q18"], exit=0)
        text = report({}, {}, {slot: (run, score)}, {})
        self.assertIn("**0/9**", text)
        self.assertIn("sem leitura em q18", text)
        self.assertIn(f"{slot} | não | sim | sim | sim | sim", text)
        self.assertNotIn("2/2", text)

    def test_current_base_only_common_tasks_and_whole_trajectory_paid(self):
        b, c = "l-b-1-quadros-a", "l-c-1-quadros-a"
        now = {b: sample(b), c: sample(c, cost=150, task=False)}
        text = report(now, {}, now, {})
        self.assertIn("sim | X (0) | — | 0/1 | 150 | 125 | 162 | —", text)
        self.assertIn("B → C | A | 1 → 1 / 1 | 1 → 0 / 1 | 100 | 150 | 50 | 50 | 100,00 | —", text)

    def test_j_only_represents_p_when_no_work_runs(self):
        a, b = "l-j-1-quadros-a", "l-j-1-quadros-b"
        now = {a: sample(a), b: sample(b)}
        self.assertIn("J também representa P em A e B", report(now, {}, now, {}))
        self.assertIn(
            "J também representa P só até onde foi observado",
            report({}, {}, {b: sample(b, cut=True)}, {}),
        )
        p = "l-p-1-quadros-a"
        for mode in ("notes", "labels"):
            attempts = {**now, "r2-" + a: sample(a, cut=True, **{mode: 1}), p: sample(p)}
            self.assertIn(
                "J não substitui P. P direto teve 1/2",
                report({**now, p: attempts[p]}, {}, attempts, {}),
            )

    def test_rejects_wrong_arm_duplicate_or_pressure_without_eight_halves(self):
        pos = "l-j-1-quadros-a"
        x = sample(pos)
        for attempts in ({pos: sample("l-c-1-quadros-a")}, {pos: x, "r2-" + pos: x}):
            with self.assertRaises(ValueError):
                report({}, {}, attempts, {})
        x[0]["calibration"]["halved"] = 7
        with self.assertRaises(ValueError):
            report({}, {}, {pos: x}, {})


if __name__ == "__main__":
    unittest.main()
