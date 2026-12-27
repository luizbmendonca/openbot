"""Casos sintéticos de comparação sem conteúdo das duas campanhas."""

from contextlib import redirect_stdout
from io import StringIO
import unittest

import busca_tabela
from metrics import summarize
from search_delta import analyze
from test_real_export import PRIVATE, call, end, fixture


def sample(*, now=False, ok=True, literal=True, answer="unknown", abstains=True):
    tools = [dict(command="search", args={"query": PRIVATE + " value"}, success=True, text=PRIVATE)]
    if now:
        tools[0]["text"] = "Search for fewer words at a time."
        tools.append(dict(command="open", args={"id": 1}, success=True, text=PRIVATE))
        tools.append(dict(command="search", args={"query": PRIVATE}, success=True, text=PRIVATE))
    turn = call(id="q", memoryToolCalls=tools, modelReply=answer)
    finish = end()
    if now:
        for usage in (turn["usage"]["delta"], finish["tokens"]["conversation"]):
            usage.update(inputTokens=90, cachedInputTokens=82)
    rows = fixture(turn, finish)
    score = {"items": [dict(ok=ok, literal=literal, recovered=[True], exposed=[ok])]}
    if now:
        score["search"] = analyze(
            rows, dict(source="lme-bc149d6b" if not abstains else "x", abstention=abstains)
        )
    return summarize(rows), score


def render(now, old):
    with redirect_stdout(StringIO()) as text:
        busca_tabela.report(now, old)
    return text.getvalue()


class SearchReport(unittest.TestCase):
    def test_direction_revised_scores_and_second_query(self):
        pos = "l-b-1-beam-04"
        now = {pos: sample(now=True, literal=False)}
        old = {pos: sample(ok=False, literal=False)}
        out = render(now, old)
        self.assertNotIn(PRIVATE, out)
        self.assertIn("| Originais | B + C | 0/1 → 1/1 | — | 94.00 |", out)
        self.assertIn(
            "| BEAM 1M | B | 0/1 → 0/1 | 0/1 → 1/1 | 0/1 → 1/1 | 1 → 2 | 0 → 1 | 0/1 → 1/1 | 0/1 → 1/1 | 54 → 94 | +40 | -32 |",
            out,
        )
        self.assertIn(
            "| beam-04 ‡ | B | 0 → 1 | 1 → 2 | 0 → 1 | sim | 2 → 1 | menor | 0 | — | 1 | +40 | -32 |",
            out,
        )
        self.assertIn("| BEAM 1M | B | 1/2 | 1/1 | 1/1 | 1 |", out)

    def test_separate_controls_and_sums(self):
        case = "l-c-1-lme-03"
        derived = "l-c-1-lme-02-cf"
        now = {
            case: sample(now=True, ok=False, literal=False, answer="50 lbs", abstains=False),
            derived: sample(now=True, abstains=False),
            "a-c-1-lme-02": None,
            "l-p-1-job-ficha-a": None,
        }
        text = render(now, {case: sample(), derived: sample()})
        self.assertIn("| LongMemEval | C | 1/1 → 0/1 |", text)
        self.assertIn("| Derivados | C | 1/1 → 1/1 |", text)
        self.assertIn("| menor | 0 | 1 | 0 | +40 | -32 |", text)
        self.assertEqual(text.count("lme-02-cf"), 1)
        self.assertGreater(text.index("lme-02-cf"), text.index("### Controles derivados"))

    def test_pairs_and_multispan(self):
        from recontar import captured, detail
        case = "l-b-1-lme-02"
        new = {case: sample(now=True), case + "-cf": sample(now=True, ok=False, literal=False)}
        text = render(new, {k: sample() for k in new})
        self.assertIn("| lme-02 | B | 1 → 0 |", text)
        self.assertIn("| Originais | B + C | 1/1 → 1/1 |", text)
        item = dict(n=4, id="q", probe=False, ok=True, recovered=[True, True], exposed=[True, False])
        rows = {case: ({}, dict(items=[item], block="publico"))}
        self.assertIn("| recovered |", captured(detail, rows))
        item["exposed"][1] = True
        self.assertIn("| recovered exposed |", captured(detail, rows))

    def test_invalid_or_empty_inputs(self):
        self.assertIn("Nenhuma posição", render({}, {}))
        pos = "l-c-1-beam-08"
        now = {pos: sample(now=True)}
        with self.assertRaises(ValueError):
            render(now, {})
        now[pos][1]["search"]["searches"] = 10
        with self.assertRaises(ValueError):
            render(now, {pos: sample()})


if __name__ == "__main__":
    unittest.main()
