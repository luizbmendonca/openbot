"""Ensaios sintéticos da contabilidade, sem porta, provedores ou dados reais."""

from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from metrics import by_arm, by_block, read_runs, report, summarize


def counts(i, c, o):
    return dict(inputTokens=i, cachedInputTokens=c, outputTokens=o)


def update(n, cache=0, compact=False, kind="request"):
    return dict(kind=kind, compaction=compact, contextTokens=n, last=counts(n, cache, 0))


def call(kind, delta, *updates, marks=None, thread="A", **kw):
    usage = (
        None
        if not delta
        else dict(window=100, delta=delta, updates=updates, cumulative=counts(50000, 42000, 1000))
    )
    return dict(
        kind=kind,
        nativeThread=thread,
        status="completed",
        latencyMs=100,
        usage=usage,
        compactions=marks or [],
        **kw,
    )


def run(*rows, conv=(0, 0, 0), probes=(0, 0, 0), missing=0, compact=0, work=False):
    # Os totais são declarados explicitamente para conferir contra cada delta.
    data = [dict(kind="start", fake=True, arm="completo"), *rows]
    if work:
        data.extend(
            [
                dict(
                    kind="upkeep",
                    work="notes",
                    outcome="done",
                    usage=dict(inputTokens=80, outputTokens=1),
                    estimated=False,
                    latencyMs=500,
                    seal=dict(ms=25),
                    accepted=2,
                ),
                dict(
                    kind="upkeep",
                    work="labels",
                    outcome="failed",
                    code="timeout",
                    usage=dict(inputTokens=20, outputTokens=2),
                    estimated=True,
                ),
                dict(kind="upkeep", code="share", outcome="none"),
            ]
        )
    memory = dict(
        heads=dict(tokens=12),
        listedJobs=dict(tokens=5),
        total=dict(tokens=12 + 103 * work),
        upkeep=dict(runs=int(work), estimatedRuns=0, inputTokens=80 * work, outputTokens=int(work)),
        labels=dict(
            runs=int(work), estimatedRuns=int(work), inputTokens=20 * work, outputTokens=2 * work
        ),
    )
    data.append(
        dict(
            kind="end",
            status="completed",
            nativeCompactions=compact,
            latencyMs=900,
            calls=sum(r["kind"] in ("turn", "compact-request", "probe", "action") for r in rows),
            tokens=dict(
                conversation=dict(**counts(*conv), callsWithoutUsage=missing),
                probes=dict(**counts(*probes), callsWithoutUsage=0),
                memory=memory,
            ),
        )
    )
    return [dict({"n": i, "provider": "codex", "model": "test"}, **r) for i, r in enumerate(data)]


class Metrics(unittest.TestCase):
    def test_start_upgrade_and_midturn_lean_without_new_notice(self):
        head = dict(
            midTurn=False,
            notice=None,
            notebook=300,
            notebookBlock="full",
            jobs=36,
            jobsListed=[-1],
            jobsEstimatedTokens=12,
            commitments=None,
            job=51,
            jobsPointed=[-1],
            jobEstimatedTokens=17,
            bytes=351,
            estimatedTokens=117,
        )
        mid = dict(
            midTurn=True,
            notice=646,
            notebook=232,
            notebookBlock="lean",
            jobs=139,
            jobsListed=[],
            jobsEstimatedTokens=47,
            commitments=60,
            job=None,
            jobsPointed=[],
            jobEstimatedTokens=0,
            bytes=938,
            estimatedTokens=313,
        )
        settings = dict(enabled=True, notes=False, dailyLimitTokens=500000)
        rows = run(
            dict(kind="upgrade", upkeepSettings=settings),
            call(
                "turn",
                counts(200, 5, 1),
                update(90),
                update(90, 1, True),
                update(27, 0, True, "context"),
                update(40, 4),
                marks=[dict(by="provider", before=90, after=27)],
                exposed=[head, mid],
            ),
            call("turn", counts(70, 15, 3), update(73, 15), exposed=[]),
            conv=(270, 20, 4),
            compact=1,
        )
        rows[0].update(
            arm="padrao",
            upkeepSettings=None,
            gives=dict(
                search=True,
                notice=True,
                notebook=True,
                processes=True,
                labels=True,
                notes=False,
                upkeep=True,
            ),
        )
        s = summarize(rows)
        self.assertIsNone(s["upkeepSettings"])
        self.assertEqual(s["upgrades"], [dict(n=1, upkeepSettings=settings)])
        self.assertEqual(s["compactions"][0]["n"], 2)
        self.assertEqual(s["routes"][0]["exposed"], [head, mid])
        self.assertEqual(s["routes"][1]["exposed"], [])
        with redirect_stdout(StringIO()) as md:
            report({"nova": s}, details=True)
        text = md.getvalue()
        self.assertIn("padrao | start | sim / sim / sim / sim / sim / não / sim | null", text)
        self.assertIn("upgrade #1 | ausente | sim / não / 500000", text)
        self.assertIn("nova | 2 | 0 | início | full | lista", text)
        self.assertIn(
            "nova | 2 | 1 | meio | lean | contagem | 646 / 232 / 60 / — | 139 | 938 | 313 / 47 / 0",
            text,
        )
        self.assertNotIn("nova | 3 | 0 | início", text)

    def test_legacy_report_does_not_assume_settings(self):
        rows = run(call("turn", counts(50, 0, 0), update(50)), conv=(50, 0, 0))
        rows[0]["gives"] = dict(search=True, notebook=True, upkeep=True)
        s = summarize(rows)
        self.assertNotIn("notes", s["gives"])
        self.assertNotIn("upkeepSettings", s)
        with redirect_stdout(StringIO()) as md:
            report({"anterior": s}, details=True)
        self.assertIn("Lista / aviso / abertura de trabalhos", md.getvalue())
        self.assertNotIn("Configuração observada", md.getvalue())

    def test_no_double_count_and_separate_fork(self):
        rows = run(
            call("turn", counts(100, 40, 8), update(108, 40)),
            call("probe", counts(60, 20, 3), update(63, 20), thread="B"),
            conv=(100, 40, 8),
            probes=(60, 20, 3),
            work=True,
        )
        s = summarize(rows, dict(correct=1, tasks=2, probeCorrect=1, probeTasks=1))
        self.assertEqual(s["mismatches"], [])
        self.assertEqual(s["conversation"]["uncachedInputTokens"], 60)
        self.assertEqual(s["totalTokens"], 211)
        self.assertEqual(s["perCorrect"], 211)
        self.assertEqual(s["perCorrectWithProbes"], 137)
        self.assertTrue(s["estimated"])
        self.assertEqual(s["labels"]["runs"], 1)
        self.assertEqual(s["labels"]["failed"], 1)
        self.assertEqual(s["notes"]["sealMs"], 25)
        self.assertEqual(s["sessionsChanged"], 0)
        self.assertEqual(s["calibration"]["netContextGrowth"], 0)
        with redirect_stdout(StringIO()) as md:
            report({"a": s}, details=True)
        self.assertIn("share", md.getvalue())

    def test_cache_order_across_and_within_turns(self):
        rows = run(
            call("turn", counts(10, 0, 0), update(10)),
            call("action", counts(90, 75, 0), update(90, 75), actionCalls=0),
            call(
                "compact-request",
                counts(90, 2, 0),
                update(90, 2, True),
                update(30, 0, True, "context"),
                marks=[dict(by="request", before=90, after=30)],
            ),
            call("probe", counts(70, 15, 0), update(70, 15), thread="B"),
            call(
                "turn",
                counts(250, 104, 0),
                update(60, 10),
                update(80, 71),
                update(80, 71, True, "repeat"),
                update(80, 3, True),
                update(40, 0, True, "context"),
                update(50, 20),
                marks=[dict(by="provider", before=80, after=40)],
            ),
            conv=(440, 181, 0),
            probes=(70, 15, 0),
            compact=2,
        )
        s = summarize(rows)
        self.assertEqual(s["calibration"]["halved"], 2)
        self.assertEqual(s["calibration"]["windows"], 1.4)
        self.assertEqual(
            [(c["cacheBefore"], c["cacheAfter"]) for c in s["compactions"]], [(75, 10), (71, 20)]
        )

    def test_switch_between_providers_missing_usage_is_not_zero(self):
        rows = run(
            call("turn", counts(50, 0, 0), update(50)),
            dict(kind="session-replacement", reason="switch"),
            call(
                "action",
                None,
                provider="claude",
                model="test2",
                thread="B",
                actionCalls=1,
                held=True,
                jobsOpened=[1, 2],
                exposed=[dict(jobsPointed=[2, 3])],
                marks=[dict(by="request", before=None, after=None)],
            ),
            conv=(50, 0, 0),
            compact=1,
            missing=1,
        )
        s = summarize(rows)
        self.assertEqual(s["sessionsChanged"], 1)
        self.assertEqual(s["routes"][1]["after"], "switch")
        self.assertEqual(s["routes"][1]["pointedOpened"], [2])
        self.assertIsNone(s["compactions"][0]["cacheBefore"])
        self.assertEqual(s["conversation"]["observed"]["inputTokens"], 50)
        self.assertIsNone(s["conversation"]["inputTokens"])
        self.assertIsNone(s["totalTokens"])
        self.assertIsNone(s["calibration"]["windows"])
        self.assertEqual(s["calibration"]["measured"], 0)

    def test_prefix_mismatch_and_missing_totals(self):
        rows = run(call("turn", counts(50, 0, 0), update(50)), conv=(50, 0, 0))
        self.assertIsNone(summarize(rows[:-1])["totalTokens"])
        rows[-1]["tokens"]["conversation"]["inputTokens"] = 10
        self.assertIn("conversation.inputTokens", summarize(rows)["mismatches"])
        self.assertIsNone(summarize(rows)["totalTokens"])
        with self.assertRaises(ValueError):
            summarize(rows, dict(correct=2, tasks=1))
        with self.assertRaises(ValueError):
            summarize(rows + rows)

    def test_blocks_use_wall_clock_and_include_unsuccessful_costs(self):
        a = run(call("turn", counts(100, 10, 5), update(105, 10)), conv=(100, 10, 5))
        b = run(call("turn", counts(110, 0, 5), update(115), errors=[{}]), conv=(110, 0, 5))
        b[1]["latencyMs"] = 3000
        scores = {
            "a": dict(correct=1, tasks=1, block="cal", startedMs=5, endedMs=905),
            "b": dict(correct=0, tasks=1, block="cal", startedMs=205, endedMs=1105),
        }
        runs = {k: summarize(r, scores[k]) for k, r in [("a", a), ("b", b)]}
        self.assertEqual(by_block(runs)[0]["elapsedMs"], 1100)
        self.assertEqual(by_block(runs)[0]["portMs"], 1800)
        self.assertEqual(by_arm(runs)[0]["p95Ms"], 100)
        self.assertEqual(by_arm(runs)[0]["perCorrect"], 220)
        self.assertIsNone(runs["b"]["perCorrect"])
        b[0]["fake"] = False
        runs["b"] = summarize(b, scores["b"])
        self.assertEqual(len(by_arm(runs)), 2)

    def test_gzip_and_no_reply_or_arguments_in_report(self):
        a = run(
            call(
                "turn",
                counts(50, 0, 0),
                update(50),
                modelReply="omitir",
                memoryToolCalls=[dict(command="search", args="omitir", text="omitir")],
            ),
            conv=(50, 0, 0),
        )
        with (
            patch("metrics.gzip.open", return_value=StringIO("\n".join(map(json.dumps, a)))),
            patch.object(Path, "rglob", return_value=[Path("r/cal/a.jsonl.gz")]),
        ):
            result = read_runs(Path("r"), {"cal/a": dict(tasks=1, correct=1)})
        self.assertEqual(result["cal/a"]["perCorrect"], 50)
        self.assertNotIn("omitir", json.dumps(result))


if __name__ == "__main__":
    unittest.main()
