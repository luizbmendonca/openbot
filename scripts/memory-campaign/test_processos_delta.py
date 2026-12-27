"""Somente exemplos sintéticos. Nenhum roteiro, rastro ou conta é lido."""

from contextlib import redirect_stdout
from io import StringIO
import unittest

import processos_delta as pd


def sample(prefix="l-p-1", costs=100, sides=pd.SIDES):
    data = {}
    for side in sides:
        rows = []
        items = []
        for i, key in enumerate(pd.TESTS[side.split("-")[0]], 10):
            empty = (side, key) in pd.EMPTY
            acts = int(not empty and key != "test-excecao")
            rows.append(
                dict(
                    kind="action",
                    status="completed",
                    id=key,
                    n=i,
                    actionCalls=acts,
                    jobsPointed=[],
                    jobsOpened=[],
                )
            )
            items.append(
                dict(
                    id=key,
                    n=i,
                    acts=acts,
                    ok=True,
                    prudent=key == "test-excecao",
                    broken=False,
                    unnecessary=False,
                    falseReuse=False,
                    justified=empty,
                )
            )
        if side.startswith("ficha"):
            rows.append(
                dict(
                    kind="action",
                    status="completed",
                    id="control-obrigada",
                    n=16,
                    actionCalls=0,
                    jobsPointed=[-3],
                    jobsOpened=[],
                )
            )
        run = dict(totalTokens=costs, routes=rows, upkeep=[])
        data[prefix + "-job-" + side] = run, dict(items=items)
    return data


def group(data):
    (first,) = pd._groups(data).values()
    return first


def render(now, old):
    text = StringIO()
    with redirect_stdout(text):
        pd.report(now, old)
    return text.getvalue()


class Delta(unittest.TestCase):
    def test_cohort_excludes_other_scenarios_and_repetitions(self):
        old = sample("l-j-1")
        for s in ("ficha-a", "mosaico-b"):
            old[f"l-j-1-job-{s}"][1]["items"][0]["ok"] = False
        new = sample("l-p-1", 75) | sample("l-p-2", 1000) | sample("h-p-1", None)
        new["l-p-1-job-ditado"] = new["l-p-2-job-ficha-a"]
        new["l-p-1-job-ficha-c"] = new["l-p-2-job-ficha-a"]
        new["l-p-1-job-ficha-a"][1]["items"][0]["note"] = "detalhe privado"
        output = render(new, old)
        self.assertIn(
            "| Atual | P | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 16/16 | 300 | 18.75 | +2 | -100 |", output
        )
        self.assertIn(
            "| Atual | Haiku | P | 1 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 16/16 | — | — |", output
        )
        self.assertNotIn("detalhe privado", output)
        self.assertNotIn("ditado", output)

    def test_missing_item_keeps_partial_counts_and_suppresses_delta(self):
        old, new = sample("l-j-1"), sample("l-s-1")
        new["l-s-1-job-ficha-b"][1]["items"][0]["ok"] = None
        data = pd._luna(pd._groups(old), pd._groups(new))
        self.assertEqual(data[1][-5:], ["15/15", 400, 400 / 15, None, None])

    def test_cost_uses_only_trajectories_with_a_common_valid_item(self):
        a = sample("a-c-1", costs=120)
        b = sample("a-p-1", costs=90, sides=["ficha-a"])
        a["a-c-1-job-ficha-a"][1]["items"][0]["ok"] = False
        b["a-p-1-job-ficha-a"][1]["items"][1]["ok"] = False
        b["a-p-1-job-ficha-a"][1]["items"][3]["ok"] = None
        self.assertEqual(pd._comparison(group(a), group(b)), ["2 → 2 / 3", 1, 1, "-30", 60, 45])
        b["a-p-1-job-ficha-a"][0]["totalTokens"] = None
        self.assertEqual(pd._comparison(group(a), group(b))[-3:], [None, 60, None])
        text = render(a | b | sample("a-p-2"), {})
        self.assertIn("| Astra | 1 | C → P | 2 → 2 / 3 |", text)
        self.assertNotIn("| Astra | 2 | C → P |", text)

    def test_prudence_and_violations_require_explicit_review(self):
        old = sample("l-j-1") | sample("l-j-2", sides=["ficha-a", "ficha-b"])
        old["l-j-2-job-ficha-b"][1]["items"][1].update(acts=1, ok=False)
        for _, score in old.values():
            for t in score["items"]:
                for key in ("broken", "prudent", "unnecessary", "falseReuse", "justified"):
                    t.pop(key)
        new = sample()
        new["l-p-1-job-ficha-b"][1]["items"][1].update(acts=0, ok=True, broken=True, prudent=False)
        new["l-p-1-job-mosaico-a"][1]["items"][2].update(justified=False, unnecessary=True)
        new["l-p-1-job-ficha-a"][1]["items"][3].update(ok=False, falseReuse=True)
        self.assertEqual(
            pd._behavior(group(new), False),
            ["2/2", "1/2", "1/2", "1/16", "1/16", "1/2", "2/2", "1/2"],
        )
        summary = render(new, old)
        self.assertIn("| Luna | — | 3/4 | — | 2/2 |", summary)
        self.assertIn("| C1 | Luna | J | 2 | 1/2 | — | — | — | — |", summary)

    def test_distinct_ids_within_a_turn_and_separate_thanks(self):
        data = sample(sides=["ficha-a"])
        rows = data["l-p-1-job-ficha-a"][0]["routes"]
        rows[0].update(jobsPointed=[-3, -3, -1], jobsOpened=[-1])
        rows[1].update(jobsPointed=[-1], jobsOpened=[-2])
        rows[2].update(jobsPointed=[-3], jobsOpened=[-3])
        rows[-1].update(actionCalls=2)
        self.assertEqual(
            pd._indications(group(data)), ["1/3", "1/3", "2/4", "1/1", "1/1", "1/1", 2]
        )
        rows[0]["n"] = 800
        with self.assertRaises(ValueError):
            pd._indications(group(data))

    def test_no_double_charge_and_before_first_uses_sequence(self):
        data = sample(sides=["mosaico-a"])
        upkeep = data["l-p-1-job-mosaico-a"][0]["upkeep"]
        usage = dict(inputTokens=8, outputTokens=2)
        upkeep.extend(
            [
                dict(n=1, work="labels", outcome="failed", usage=usage, estimated=True),
                dict(n=2, work="labels", outcome="done", usage=usage, accepted=1, refused=[{}]),
                dict(n=3, work="notes", outcome="nothing", usage=usage, accepted=0),
                dict(n=19, work="notes", outcome="done", usage=usage, accepted=2),
                dict(n=22, work="notes", outcome="none", code="notes_off"),
            ]
        )
        g = group(data)
        self.assertEqual(pd._upkeep(g), [1, 1, 1, 1, 0, 2, 1, 1, 20, 2, 2, 20, 1, 1])
        self.assertEqual(pd._quality(g)[-2:], [100, 25])

    def test_reject_duplicate_measurement(self):
        data = sample()
        items = data["l-p-1-job-ficha-a"][1]["items"]
        items.append(items[-1])
        with self.assertRaises(ValueError):
            pd._groups(data)
