"""Medições artificiais da soma do Astra. Os testes não usam a porta."""

from contextlib import redirect_stdout
from io import StringIO
import unittest

from matrix import ARMS, MODELS
from primeiro_delta import report
from retest import FIRST


def sample(arm, first, *, extra=0, tools=0, ok=True, cache=0):
    run = dict(
        arm=ARMS[arm],
        model="codex/" + MODELS["a"],
        status="completed",
        callsNotCompleted=0,
        mismatches=[],
        routes=[
            dict(
                kind="turn",
                id="base",
                toolCalls=[],
                notebookToolCalls=[],
                memoryToolCalls=[dict(command="open")] * tools,
            )
        ],
        totalTokens=first + extra + 5,
        conversation=dict(
            inputTokens=first + extra,
            cachedInputTokens=cache,
            uncachedInputTokens=first + extra - cache,
            outputTokens=5,
        ),
    )
    return run, dict(neutralOK=ok, firstInput=first)


class FirstTurn(unittest.TestCase):
    def test_previous_uses_short_names_and_current_uses_approved_positions_once(self):
        old_attempts = {
            "curta-neutra-n-1": sample("n", 100),
            "curta-neutra-n-2": sample("n", 100),
            "curta-neutra-b-1": sample("b", 109),
            "curta-neutra-b-2": sample("b", 112),
        }
        current = {
            "neutra-n-1": sample("n", 130),
            "neutra-n-2": sample("n", 130),
            "neutra-b-1": sample("b", 137, extra=40, tools=1, ok=False),
            "neutra-b-2": sample("b", 141, cache=80),
        }
        for slot, (_, score) in current.items():
            score.update(posicao=slot, block="primeiro")
        attempts = {"r2-" + k: v for k, v in current.items()}
        attempts["neutra-b-1"] = (dict(status="interrupted"), dict(block="primeiro"))
        output = StringIO()
        with redirect_stdout(output):
            text = report(current, {}, attempts, old_attempts)
        self.assertEqual(output.getvalue(), "")
        self.assertIn("| Busca | 110,5 | 139 | +28,5 | +10,5 | +9 | -1,5 |", text)
        self.assertIn("| Busca | C2 | 1/2 | 137 | 141 | 159 | 40 | 119 | 5 | 164 | 1 |", text)
        self.assertEqual(text, report({}, {}, attempts, old_attempts))

    def test_all_fourteen_new_positions_include_both_new_arms(self):
        now = {slot: sample(slot.split("-")[1], 12345) for slot in FIRST}
        text = report(now, {}, {}, {})
        self.assertEqual(text.count("| C2 | 2/2 |"), 7)
        self.assertIn("| Padrão | — | 12.345 | — | — | 0 | — |", text)
        self.assertIn("| Padrão sem rótulos | — | 12.345 | — | — | 0 | — |", text)

    def test_missing_repetition_is_not_a_zero(self):
        now = {"neutra-n-1": sample("n", 123), "neutra-c-2": sample("c", 456)}
        prior = {"curta-neutra-c-1": sample("c", 333)}
        text = report(now, {}, {}, prior)
        self.assertIn("| Completo | 333 | 456 | — | — | — | — |", text)
        self.assertIn("| Completo | C2 | 1/1 | — | 456 |", text)

    def test_refuses_wrong_arm_or_duplicate(self):
        with self.assertRaises(ValueError):
            report({"neutra-b-1": sample("n", 123)}, {}, {}, {})
        a, b = sample("p", 5), sample("p", 8)
        a[1].update(posicao="neutra-p-1")
        with self.assertRaises(ValueError):
            report({"neutra-p-1": b}, {}, {"r2-neutra-p-1": a}, {})


if __name__ == "__main__":
    unittest.main()
