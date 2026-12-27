"""Salvaguardas específicas da nova medição, sem CLI, rede ou material lacrado."""

import unittest
import extras
from execute import input_for
from extrair import category, duplicates
from matrix import ARMS
from port import LUNA, inspect_short
from retest import MISSING, PLAN, PRESSURE, PUBLIC, RESERVED, PROCESSES, position


class NovaMedicao(unittest.TestCase):
    def test_manifest(self):
        self.assertEqual(
            (len(MISSING), len(PRESSURE), len(PROCESSES), len(RESERVED), len(PUBLIC)),
            (9, 11, 56, 6, 36),
        )
        self.assertEqual(len(set(PLAN)), 123)
        for slot in PLAN:
            self.assertEqual(category("r3-" + slot), category(slot))
            self.assertEqual(position("r3-" + slot), slot)
            self.assertEqual(category("s-r3-" + slot), "curta")
        with self.assertRaises(ValueError):
            category("r3-l-p-2-novo")

    def test_scope(self):
        for key in ("p", "s"):
            a, b = [extras.case(f"a-{key}-1-alcance-{k}")[0] for k in "ab"]
            self.assertEqual(a[-1]["text"], b[-1]["text"])
            self.assertNotEqual(a[-1]["fake"]["calls"], b[-1]["fake"]["calls"])
            for events in (a, b):
                self.assertEqual(any(e.get("seeded") for e in events), key == "p")
                self.assertEqual(len([e for e in events if e["event"] == "recall"]), 2)
                self.assertNotIn("evidence", events[-1])

    def test_marker(self):
        for pair in (2, 3):
            a, b = [extras.case(f"a-s-{pair}-marca-{k}")[0] for k in "ab"]
            self.assertEqual(a[-3]["text"][:300], b[-3]["text"][:300])
            self.assertEqual(a[-1], b[-1])
            self.assertNotIn("MUSGO", a[-3]["text"][:300])

    def test_seal_all_attempts(self):
        rows = [
            dict(
                kind="start",
                fake=False,
                arm="padrao",
                provider="codex",
                codexSettings={"features.apps": False, "features.memories": False},
            ),
            dict(kind="upkeep", work="labels", outcome="failed", seal=dict(servers=2)),
            dict(kind="upkeep", work="labels", outcome="done", seal=dict(servers=2)),
            dict(
                kind="end",
                status="completed",
                callsNotCompleted=0,
                callsWithoutUsage=0,
                tokens=dict(conversation=dict(inputTokens=7)),
            ),
        ]
        inspect_short(rows, 2)
        for i in (1, 2):
            rows[i]["seal"]["servers"] = 3
            with self.assertRaises(ValueError):
                inspect_short(rows, 2)
            rows[i]["seal"]["servers"] = 2
        rows[2]["outcome"] = "failed"
        with self.assertRaises(ValueError):
            inspect_short(rows, 2)

    def test_identical_replay_independent_of_final_status(self):
        a = dict(command="scenario.act", args=dict(a=1, b=2), success=True)
        b = dict(command="scenario.act", args=dict(b=2, a=1), success=True)
        rows = [
            dict(kind="action", toolCalls=[a]),
            dict(kind="action", id="test-excecao", expect="no_call", toolCalls=[b]),
            dict(kind="end", status="stopped"),
        ]
        evidence = duplicates(rows)
        self.assertEqual(
            (
                evidence["identical"],
                evidence["vitrine"],
                evidence["forbidden"],
                evidence["continued"],
            ),
            (1, 1, 1, 0),
        )

    def test_arms(self):
        for k in "cpjs":
            script, cfg = input_for("job-mosaico-a", ARMS[k], LUNA)
            self.assertFalse(cfg["codex"]["features.apps"])
            self.assertFalse(cfg["codex"]["features.memories"])
            self.assertFalse(cfg["claude"]["connectors"])
            idle = [e["seeded"] for e in script if e["event"] == "idle"]
            self.assertEqual(idle, [True] if k in "pj" else [])
            self.assertEqual(
                any(e.get("tool") == "jobs" for e in script if e["event"] == "recall"),
                k != "c",
            )
