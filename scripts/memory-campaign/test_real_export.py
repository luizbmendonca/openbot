"""Casos puramente sintéticos do filtro. Sem leitura de rastros ou do computador."""

import copy
import json
import unittest

from metrics import summarize
from port import ASTRA, HAIKU, LUNA, check
from real_export import sanitized


PRIVATE = "marcador-privado-ficticio"


def fixture(*events):
    start = dict(
        kind="start",
        fake=False,
        arm="completo",
        model=ASTRA,
        provider="codex",
        scriptSha256="a" * 64,
        cliVersion="0.177.4",
        tools=["scenario.act"],
        codexSettings={"features.apps": False, "features.memories": False},
        claudeSettings={"connectors": "off"},
        timeZone="America/Sao_Paulo",
    )
    return [
        dict(dict(arm="completo", model=ASTRA, provider="codex", n=i), **e)
        for i, e in enumerate((start, *events))
    ]


def call(**values):
    tokens = dict(inputTokens=50, outputTokens=4, cachedInputTokens=10)
    row = dict(
        kind="turn",
        id="q01",
        status="completed",
        line=3,
        modelReply=PRIVATE,
        turnId="turn-" + PRIVATE,
        nativeThread=PRIVATE,
        mainThread=PRIVATE,
        latencyMs=310,
        usage=dict(
            window=100,
            delta=tokens,
            updates=[
                dict(
                    turnId="turn-" + PRIVATE,
                    contextTokens=54,
                    last=tokens,
                    kind="request",
                    compaction=False,
                )
            ],
        ),
    )
    return {**row, **values}


def end():
    empty = dict(inputTokens=0, outputTokens=0, runs=0, estimatedRuns=0)
    return dict(
        kind="end",
        status="completed",
        calls=1,
        nativeCompactions=0,
        callsNotCompleted=0,
        tokens=dict(
            conversation=dict(
                inputTokens=50, cachedInputTokens=10, outputTokens=4, callsWithoutUsage=0
            ),
            probes=dict(inputTokens=0, cachedInputTokens=0, outputTokens=0, callsWithoutUsage=0),
            memory=dict(labels=empty, upkeep=empty, heads=dict(tokens=5, estimated=True)),
        ),
    )


class RealExport(unittest.TestCase):
    def clean(self, rows):
        original = copy.deepcopy(rows)
        safe = sanitized(rows)
        self.assertEqual(rows, original)
        self.assertNotIn(PRIVATE, json.dumps(safe))
        return safe

    def test_allowed_paths_and_accounting(self):
        fields = dict(text=PRIVATE, args={"search": PRIVATE}, success=True, bytes=200, ms=1.5)
        rows = fixture(
            dict(kind="seed", events=8, bytes=900, text=PRIVATE),
            dict(
                kind="recall",
                id="r1",
                tool="search",
                entries=[4],
                text=PRIVATE,
                expected=[{"text": PRIVATE, "found": True, "in": [4]}],
                labels=[
                    dict(job=-1, title=PRIVATE, group=PRIVATE, said=[PRIVATE], verdict="accepted")
                ],
            ),
            call(
                kind="action",
                id="test-familia",
                held=True,
                actionCalls=1,
                errors=[{"code": "agent_error", "message": PRIVATE}, {"code": PRIVATE}],
                exposed=[dict(notice=30, jobsPointed=[1], midTurn=False)],
                jobsOpened=[1],
                toolCalls=[dict(command="scenario.act", **fields)],
                memoryToolCalls=[dict(command="search", **fields)],
                notebookToolCalls=[dict(command="replace", **fields)],
            ),
            end(),
        )
        rows[0][PRIVATE] = PRIVATE
        safe = self.clean(rows)
        self.assertEqual(summarize(rows), summarize(safe))
        self.assertEqual(summarize(safe)["totalTokens"], 54)
        self.assertEqual(safe[3]["turnId"], safe[3]["usage"]["updates"][0]["turnId"])
        self.assertEqual([e["code"] for e in safe[3]["errors"]], ["agent_error", "other"])
        self.assertEqual(safe[2]["expected"], [{"found": True, "in": [4]}])

    def test_incomplete_session_and_unexpected_command(self):
        rows = fixture(
            call(id=PRIVATE, toolCalls=[dict(command=PRIVATE, args=PRIVATE, success=False)]),
            dict(kind="session-replacement", prior=PRIVATE, current=None, reason="switch"),
            call(
                id=PRIVATE,
                model=HAIKU,
                provider="claude",
                usage=None,
                nativeThread="claude-" + PRIVATE,
                toolCalls=[dict(command="ToolSearch", text=PRIVATE)],
            ),
            dict(kind="error", status="interrupted", reason=PRIVATE),
        )
        safe = self.clean(rows)
        self.assertEqual(check(safe[1], set(), False), "tool")
        self.assertIsNone(check(safe[3], set(), False))
        self.assertEqual(safe[1]["id"], safe[3]["id"])
        self.assertEqual(safe[1]["nativeThread"], safe[2]["prior"])
        self.assertNotEqual(safe[2]["prior"], safe[3]["nativeThread"])
        self.assertEqual(summarize(safe)["sessionsChanged"], 1)
        self.assertEqual(summarize(safe)["status"], "missing")

    def test_upkeep_whitelists_dynamic_keys_and_stop(self):
        rows = fixture(
            dict(
                kind="upkeep",
                work="labels",
                model=LUNA,
                outcome="failed",
                code="timeout",
                estimated=True,
                seal=dict(servers=1, ms=30),
                runId=PRIVATE,
                usage=dict(inputTokens=13, outputTokens=0),
                discarded={PRIVATE: 2, "quote_not_found": 1},
                refused=[dict(job=None, code=PRIVATE)],
                budget=dict(
                    day="2027-04-01",
                    usedTokens=13,
                    dailyLimitTokens=500000,
                    estimated=True,
                    limitReached=False,
                ),
            ),
            dict(kind="upkeep", outcome="none", code="codex_servers", reason=PRIVATE),
        )
        safe = self.clean(rows)
        self.assertEqual(safe[1]["discarded"], {"other": 2, "quote_not_found": 1})
        self.assertEqual(safe[1]["refused"][0]["code"], "other")
        self.assertEqual(check(safe[2], set(), False), "seal")
        self.assertEqual(summarize(rows)["labels"], summarize(safe)["labels"])

    def test_malformed_telemetry_or_mixed_traces_are_rejected(self):
        for field, value in [
            ("model", PRIVATE),
            ("clock", PRIVATE),
            ("scriptSha256", PRIVATE),
            ("cliVersion", PRIVATE),
            ("fake", True),
            ("fake", 0),
        ]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                rows = fixture(call())
                rows[0][field] = value
                sanitized(rows)
        for bad in [
            call(latencyMs=float("nan")),
            call(bytes=PRIVATE),
            call(jobsOpened=[PRIVATE]),
            call(exposed=[dict(notice=PRIVATE)]),
        ]:
            with self.assertRaises(ValueError):
                sanitized(fixture(bad))
        with self.assertRaises(ValueError):
            sanitized(fixture(call(), end(), call()))
        with self.assertRaises(ValueError):
            sanitized(fixture(call(), dict(kind="start")))


if __name__ == "__main__":
    unittest.main()
