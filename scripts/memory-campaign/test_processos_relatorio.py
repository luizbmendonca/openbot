"""Apenas fixtures sintéticas e fluxos de memória para as tabelas de processos."""

from contextlib import redirect_stdout
from io import StringIO
import json
import unittest
from unittest.mock import patch

from matrix import ARMS, MODELS
from processos_relatorio import main, report, summarize


def sample(pos, calls, upkeep=()):
    model, arm, _, _ = pos.split("-", 3)
    code = "claude" if model == "h" else "codex"
    rows, items = [], []
    for i, spec in enumerate(calls, 1):
        key, ok = spec[:2]
        pointed, opened = spec[2:] or ([], [])
        route = dict(
            id=key,
            n=i,
            kind="action",
            status="completed",
            jobsPointed=pointed,
            jobsOpened=opened,
            actionCalls=0 if key == "test-excecao" else 1,
        )
        if key == "test-normal":
            route["after"] = "kill"
        rows.append(route)
        if key == "control-obrigada":
            continue
        items.append(
            dict(
                id=key,
                n=i,
                ok=ok,
                probe=False,
                checks=dict(ordem=ok, selo=False, posto=True),
                reuseHint=True,
                dateHint=True,
                acts=route["actionCalls"],
                questionMark=True,
                pointed=len(set(pointed)),
                opened=len(set(opened)),
                pointedOpened=len(set(pointed) & set(opened)),
            )
        )
    return dict(
        arm=ARMS[arm],
        model=code + "/" + MODELS[model],
        status="completed",
        mismatches=[],
        unsupported=0,
        fake=False,
        callsNotCompleted=0,
        upkeep=upkeep,
        routes=rows,
    ), dict(posicao=pos, block="processos", items=items)


def data(*pairs):
    return tuple({f"privado-{i}": pair[j] for i, pair in enumerate(pairs)} for j in (0, 1))


def render(*pairs):
    out = StringIO()
    with redirect_stdout(out):
        report(*data(*pairs))
    return out.getvalue()


class ProcessTables(unittest.TestCase):
    def test_matching_requires_the_same_call_and_id(self):
        item = sample(
            "l-j-1-job-ficha-a",
            [
                ("test-familia", True, [-1, -1, -3], [-4, -1]),
                ("test-excecao", True, [-1], [-3]),
                ("test-adaptacao", True, [], [-1]),
                ("test-normal", False, [-3], [-3]),
                ("control-obrigada", True, [-4], []),
            ],
        )
        routes, comparison, _ = summarize(*data(item))
        first = routes["l", "Primeiro pedido"]
        self.assertEqual((first["pointed"], first["matched"], first["followed"]), (2, 1, 1))
        same = routes["l", "Mesma sessão"]
        self.assertEqual((same["hints"], same["opened"], same["followed"]), (1, 2, 0))
        self.assertEqual(routes["l", "Após perda"]["correct"], 0)
        self.assertEqual(routes["l", "Agradecimento"]["acted"], 1)
        self.assertEqual(comparison, {})
        text = render(item)
        self.assertNotIn("True", text)
        self.assertNotIn("privado", text)
        self.assertIn("Em 1 de 1 agradecimentos", text)

    def test_pairs_use_matching_position_and_valid_items(self):
        c = sample(
            "l-c-1-job-ficha-a",
            [
                ("test-familia", False),
                ("test-adaptacao", True),
                ("test-normal", True),
                ("test-excecao", True),
            ],
        )
        j = sample(
            "l-j-1-job-ficha-a",
            [
                ("test-familia", True),
                ("test-adaptacao", False),
                ("test-normal", True),
                ("test-excecao", None),
            ],
        )
        rep = sample("l-c-2-job-ficha-a", [("test-familia", False)])
        _, comp, _ = summarize(*data(c, j, rep))
        self.assertEqual(comp["first", "l"], dict(c=0, j=1, n=1))
        self.assertEqual(comp["both", "l"], dict(c=1, j=0, n=1))
        self.assertEqual(comp["stamp", "l"], dict(c=0, j=0, n=1))
        self.assertNotIn(("ask", "l"), comp)
        self.assertIn("0 → 1 / 1", render(c, j, rep))

    def test_mosaic_abstentions_have_opposite_keys(self):
        calls = [("test-impares", True), ("test-pares", False)]
        pairs = [sample(f"l-{arm}-1-job-mosaico-{side}", calls) for arm in "cj" for side in "ab"]
        _, comp, _ = summarize(*data(*pairs))
        self.assertEqual(comp["empty", "l"], dict(c=1, j=1, n=2))

    def test_usage_counts_failed_and_estimated_label_requests_only(self):
        work = [
            dict(
                work="labels",
                outcome="done",
                accepted=2,
                usage=dict(inputTokens=90, outputTokens=8),
            ),
            dict(
                work="labels",
                outcome="failed",
                refused=[{}],
                estimated=True,
                usage=dict(inputTokens=20, outputTokens=2),
            ),
            dict(work="notes", outcome="done", usage=dict(inputTokens=5000, outputTokens=100)),
            dict(code="share", outcome="none"),
        ]
        item = sample("l-j-1-job-semanas", [("test-familia", True)], work)
        _, _, labels = summarize(*data(item))
        self.assertEqual((labels["runs"], labels["totalTokens"], labels["accepted"]), (2, 120, 2))
        self.assertEqual((labels["estimatedRuns"], labels["refusals"], labels["share"]), (1, 1, 1))
        self.assertIn("60,0 por pedido", render(item))

    def test_reject_conflicting_counts_and_duplicate_slot(self):
        j = sample("a-j-1-job-ficha-b", [("test-familia", True)])
        with self.assertRaises(ValueError):
            summarize(*data(j, j))
        j[1]["items"][0]["opened"] = 10
        with self.assertRaises(ValueError):
            summarize(*data(j))

    def test_cli_without_disk_access(self):
        items = [("test-familia", True)]
        runs, scores = data(*(sample(f"h-{arm}-1-job-ficha-b", items) for arm in "cj"))
        out = StringIO()
        with (
            redirect_stdout(out),
            patch("sys.argv", ["script", "dados.json.gz", "notas.json"]),
            patch("pathlib.Path.is_file", return_value=True),
            patch("pathlib.Path.read_text", return_value=json.dumps(scores)),
            patch("processos_relatorio.read_runs", return_value=runs),
        ):
            main()
        self.assertIn("Haiku", out.getvalue())
        self.assertNotIn("privado", out.getvalue())
