"""Integração em memória da coleta, remoção de texto, contabilidade e pareamento."""

import gzip
from io import BytesIO, TextIOWrapper
import json
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

import collect
import metrics
import pareado
from test_real_export import PRIVATE, call, end, fixture


def example(arm, answer):
    """Rastro sintético do formato da porta. Nenhum arquivo ou provedor é usado."""
    events = [
        dict(kind="seed", events=1, bytes=3),
        dict(kind="recall", id="r1", entries=[1], allFound=True, text=PRIVATE),
        dict(kind="recall", id="o1", entries=[1], allFound=True, text=PRIVATE),
        call(
            id="q",
            modelReply=answer,
            toolCalls=[],
            errors=[dict(code="agent_error", message='{"http_status_code":429}')],
            memoryToolCalls=[
                dict(command="search", success=True, args={"query": PRIVATE}, text=PRIVATE)
            ],
        ),
    ]
    finish = end()
    finish.update(latencyMs=600, callsWithoutUsage=0, unsupported=0)
    if arm == "completo":
        events.append(
            dict(
                kind="upkeep",
                work="notes",
                outcome="nothing",
                usage=dict(inputTokens=12, outputTokens=1),
                estimated=False,
                latencyMs=110,
                accepted=0,
                discarded={},
            )
        )
        finish["tokens"]["memory"]["upkeep"] = dict(
            runs=1,
            estimatedRuns=0,
            inputTokens=12,
            outputTokens=1,
        )
    rows = fixture(*events, finish)
    for row in rows:
        row["arm"] = arm
    return rows


def collect_examples(cases, decisions=None):
    root = Path("sintetico")
    files = {}
    gold = {}
    for name, rows in cases.items():
        slug = name.split("-", 3)[3]
        digest = rows[0]["scriptSha256"]
        gold[slug] = dict(
            aliases=["certo"],
            evidence=[PRIVATE],
            entries=[1],
            abstention=False,
            scriptSha256=digest,
            messages=1,
            bytes=3,
        )
        files[root / name / "trace.jsonl"] = "\n".join(map(json.dumps, rows))
        files[root / name / "run.json"] = json.dumps(
            dict(startedMs=100, endedMs=750, exit=0, sha256=digest, fake=False)
        )
    metadata = [p for p in files if p.name == "run.json"]
    with (
        patch.object(Path, "read_text", lambda p: files[p]),
        patch.object(Path, "is_file", lambda p: p in files),
        patch.object(Path, "glob", return_value=metadata),
    ):
        return collect.bundle(root, gold, decisions or {})


def reload(data, notes):
    raw = gzip.compress(json.dumps(data).encode(), mtime=0)
    decoded = TextIOWrapper(gzip.GzipFile(fileobj=BytesIO(raw)), encoding="utf8")
    with (
        patch.object(Path, "is_file", return_value=True),
        patch.object(Path, "rglob", return_value=[]),
        patch("metrics.gzip.open", return_value=decoded),
    ):
        return metrics.read_runs(Path("sintetico.json.gz"), notes)


class Integration(TestCase):
    def test_public_score_survives_roundtrip_without_content(self):
        cases = {
            "a-b-1-lme-02": example("busca", "não"),
            "a-c-1-lme-02": example("completo", "certo"),
            "a-c-1-lme-02-cf": example("completo", "não"),
        }
        safe, notes = collect_examples(cases)
        self.assertNotIn(PRIVATE, json.dumps([safe, notes]))
        row = notes["a-b-1-lme-02"]
        self.assertEqual((row["tasks"], row["correct"], row["alerts429"]), (1, 0, 1))
        self.assertEqual(row["items"][0]["stage"], "U")
        runs = reload(safe, notes)
        self.assertEqual(runs["a-c-1-lme-02"]["totalTokens"], 67)
        self.assertEqual(runs["a-b-1-lme-02"]["totalTokens"], 54)
        cells = pareado.select(runs, notes)
        (result,) = pareado.matched(cells)
        self.assertEqual((result["wins"], result["tokens"], result["perHit"]), (1, 13, [None, 67]))
        story = next(
            r
            for r in pareado.histories(cells)
            if (r["group"], r["arm"], r["model"]) == ("LongMemEval", "c", "a")
        )
        self.assertEqual((story["first"], story["second"], story["both"]), (1, 0, 0))

    def test_manual_correction_keeps_the_literal_score(self):
        key = "a-b-1-lme-02"
        result = collect_examples(
            {key: example("busca", "alternativa")}, {key: {"q": {"ok": True, "review": False}}}
        )
        item = result[1][key]["items"][0]
        self.assertFalse(item["literal"])
        self.assertTrue(item["ok"])
        self.assertIsNone(item["stage"])

    def test_transport_or_unexpected_tool_has_no_comparison_slot(self):
        name = "a-b-1-lme-02"
        for scenario in ("interrupted", "unexpected", "mismatch"):
            with self.subTest(scenario=scenario):
                rows = example("busca", "certo")
                if scenario == "interrupted":
                    rows.pop()
                elif scenario == "unexpected":
                    rows[4]["toolCalls"] = [dict(command=PRIVATE, args={}, success=False)]
                else:
                    rows[-1]["tokens"]["conversation"]["outputTokens"] += 1
                safe, notes = collect_examples({name: rows})
                self.assertNotIn("posicao", notes[name])
                self.assertNotIn(PRIVATE, json.dumps([safe, notes]))
                self.assertEqual(pareado.select(reload(safe, notes), notes), {})

    def test_processes_after_session_loss_preserve_unknown_usage(self):
        import jobs
        from port import HAIKU
        from test_assess import trace

        cases = {}
        for code, arm in [("c", "completo"), ("j", "completo-lembrancas")]:
            events = trace(jobs.cases()["job-ficha-a"], arm)[1:]
            calls = sum(r["kind"] == "action" for r in events)
            finish = end()
            finish.update(calls=calls, callsWithoutUsage=calls, latencyMs=600, unsupported=0)
            finish["tokens"]["conversation"] = dict(
                inputTokens=0, outputTokens=0, cachedInputTokens=0, callsWithoutUsage=calls
            )
            rows = fixture(*events, finish)
            rows[0]["tools"] = ["scenario.act", "scenario.lote"]
            for row in rows:
                row.update(provider="claude", model=HAIKU, arm=arm)
                if row.get("prior"):
                    row["prior"] = str(row["prior"])
                if row.get("mainThread"):
                    row["mainThread"] = row["nativeThread"] = str(row["mainThread"])
                if row["kind"] == "action":
                    row.update(usage=None, latencyMs=200)
            cases[f"h-{code}-1-job-ficha-a"] = rows
        safe, notes = collect_examples(cases)
        runs = reload(safe, notes)
        self.assertTrue(all(r["sessionsChanged"] == 1 for r in runs.values()))
        (result,) = pareado.matched(pareado.select(runs, notes))
        self.assertEqual(result["hits"], [4, 4])
        self.assertEqual(result["perHit"], [None, None])
        self.assertIsNone(result["tokens"])
