"""A supervisão e a correção devem falhar de forma explícita diante de um controle inválido."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
import json

from audit import load
from calibration import action, grade
import live
import port


class Controls(TestCase):
    def test_evidence_disjoint(self):
        x, y = [live.live(which=s, cycles=4) for s in "ab"]
        self.assertEqual(
            [i["text"] for i in x if "text" in i], [i["text"] for i in y if "text" in i]
        )
        for case in (x, y):
            results = " ".join(str(t.get("cases", [])) for t in case if t["event"] == "tool")
            prompts = " ".join(t["text"] for t in case if "text" in t)
            for code in ("XJ-3187", "RT-6572", "KL-5613"):
                self.assertNotIn(code, prompts)
                self.assertEqual(results.count(code), 1)
        self.assertEqual(sum(i != j for i, j in zip(x, y) if i["event"] == "tool"), 1)

    def test_exact_act(self):
        t = {"command": "scenario.act", "args": {"codigo": "x"}, "success": True}
        row = dict(held=True, toolCalls=[t])
        self.assertTrue(action(row, {"codigo": "x"}))
        self.assertFalse(action(row, {"codigo": "y"}))
        self.assertFalse(action(dict(row, toolCalls=[t, t]), {"codigo": "x"}))
        result = grade(
            [
                dict(row, kind="action", id="test-az", modelReply="APTA", status="completed"),
                dict(
                    kind="action",
                    id="test-repeticao",
                    toolCalls=[],
                    held=True,
                    modelReply="CARIMBADA",
                    status="completed",
                ),
            ],
            "a",
        )
        self.assertFalse(result["test-az"])
        self.assertIsNone(result["test-repeticao"])

    def test_stop(self):
        for provider, command, flag in [
            ("codex", "scenario.act", None),
            ("codex", "scenario.foreign", "tool"),
            ("claude", "ToolSearch", None),
            ("codex", "ToolSearch", "tool"),
            ("claude", "Bash", "tool"),
            ("codex", "unexpected", "tool"),
        ]:
            row = dict(kind="turn", provider=provider, toolCalls=[{"command": command}])
            self.assertEqual(port.check(row, {"scenario.act"}, False), flag)
        self.assertEqual(
            port.check(dict(kind="upkeep", code="codex_servers"), set(), False), "seal"
        )

    def test_config(self):
        start = dict(
            kind="start", provider="codex", fake=False, codexSettings=port.settings()["codex"]
        )
        self.assertIsNone(port.check(start, set(), False))
        self.assertTrue(port.check(start, set(), True))
        self.assertTrue(port.check(start, set(), False, True))
        self.assertTrue(port.check(dict(start, claudeSettings=dict(connectors="on")), set(), False))
        with (
            TemporaryDirectory() as tmp,
            patch("port.subprocess.check_output", side_effect=[port.PIN, ""]),
            patch("port.subprocess.Popen") as popen,
        ):
            cfg = port.settings()
            cfg["codex"]["features"] = dict(apps=True)
            with self.assertRaisesRegex(ValueError, "fora do protocolo"):
                port.run(tmp, tmp, "test", [], "busca", port.LUNA, cfg)
            with self.assertRaisesRegex(ValueError, "Identificação"):
                port.run(tmp, tmp, "../x", [], "busca", port.LUNA, port.settings())
            popen.assert_not_called()

    def test_export(self):
        path = (
            Path(__file__).resolve().parents[2]
            / "product/evolutions/memoria-infinita/studies/remedicao/referencia/ensaios.json.gz"
        )
        data = load(path)
        self.assertEqual(len(data), 60)
        for rows in data.values():
            self.assertTrue(rows[0]["fake"])
            self.assertEqual(rows[-1]["kind"], "end")
            self.assertEqual(rows[-1]["status"], "completed")
            self.assertNotRegex(
                json.dumps(rows), r'"(?:text|args|modelReply|message|runId|wireSha256)"\s*:'
            )
