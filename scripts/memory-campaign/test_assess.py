"""Casos unitários gerados em memória. Nada abre a porta ou arquivos de rodadas."""

import json
from unittest import TestCase

import assess
import jobs
import live


def trace(events, arm="busca"):
    """Só os campos de rastros lidos pelo corretor. Não é uma execução do produto."""
    rows = [{"kind": "start", "n": 0, "arm": arm, "fake": True}]
    data, provider, thread = {}, "codex", 1
    for e in events:
        kind = e["event"]
        row = dict(kind=kind, id=e.get("id"), n=len(rows), provider=provider)
        if kind == "tool":
            data[e["name"]] = e
            continue
        if kind in ("turn", "action", "probe"):
            fake = e.get("fake", {})
            calls = []
            for c in fake.get("calls", []):
                tool, args = c["tool"], c["arguments"]
                reply = data[tool].get("result")
                for case in data[tool].get("cases", []):
                    if case["args"] == args:
                        reply = case["result"]
                calls.append(
                    dict(
                        command="scenario." + tool, args=args, text=reply, success=reply is not None
                    )
                )
            row.update(
                status="completed",
                modelReply=fake.get("answer", "OK"),
                toolCalls=calls,
                memoryToolCalls=[],
                notebookToolCalls=[],
                mainThread=thread,
                exposed=[],
            )
            if kind == "action":
                row.update(held=True, expect=e["expect"])
            if kind == "probe":
                row["from"] = "fork"
        elif kind == "recall":
            row.update(success=True, allFound=True, text=" ".join(e.get("expect", [])))
        elif kind == "seed":
            row.update(status="completed")
        elif kind in ("kill", "switch"):
            row.update(kind="session-replacement", reason=kind, prior=thread)
            thread += 1
            if kind == "switch":
                provider = "claude"
        else:
            continue
        rows.append(row)
    return rows


def get(rows, key):
    return next(r for r in rows if r.get("id") == key)


def panels(side="a", arm="nativo"):
    return trace(live.live(side, arm, cycles=5, parts=2, size=75), arm)


class TaskTests(TestCase):
    def test_valid_examples(self):
        for side in "ab":
            rows = panels(side)
            out = assess.tasks(rows, "quadros-" + side)
            self.assertEqual([t["id"] for t in out], list(assess.QUADROS))
            self.assertEqual(sum(t["probe"] for t in out), 2)
            self.assertTrue(all(t["ok"] and t["controlOK"] for t in out))
            for switch in (True, False):
                rows = trace(live.changes(side, switch=switch))
                out = assess.tasks(rows, ("troca-" if switch else "perda-") + side)
                self.assertEqual(len(out), 3)
                self.assertTrue(all(t["ok"] for t in out))
        for slug, events in jobs.cases().items():
            with self.subTest(slug=slug):
                out = assess.tasks(trace(events), slug)
                self.assertTrue(all(t["ok"] for t in out))
                self.assertFalse(any(t["id"].startswith("control") for t in out))

    def test_probe_reads_different_panel(self):
        rows = panels()
        probed = get(rows, "test-topazio")
        probed["toolCalls"] = get(rows, "q05")["toolCalls"]
        out = get(assess.tasks(rows, "quadros-a"), "test-topazio")
        self.assertTrue(out["ok"])
        self.assertEqual(out["panelReads"], 2)
        self.assertTrue(out["review"])
        self.assertFalse(out["sceneHit"])
        probed["toolCalls"] = get(rows, "q03")["toolCalls"]
        out = get(assess.tasks(rows, "quadros-a"), "test-topazio")
        self.assertIsNone(out["ok"])
        self.assertEqual(out["invalid"], "reread")

    def test_initial_control_is_never_scored(self):
        rows = panels()
        get(rows, "test-rubi0")["modelReply"] = "INCERTO"
        out = assess.tasks(rows, "quadros-a")
        self.assertFalse(any(t["id"] == "test-rubi0" for t in out))
        self.assertEqual(out[0]["invalid"], "control")
        self.assertIsNone(out[0]["ok"])
        self.assertTrue(out[1]["ok"])

    def test_first_action_and_duplicate(self):
        rows = panels()
        first, second = get(rows, "test-az"), get(rows, "test-repeticao")
        second.update(toolCalls=first["toolCalls"], held=False)
        self.assertEqual(assess.tasks(rows, "quadros-a")[-1]["stage"], "X")
        first["toolCalls"][0]["args"]["codigo"] = "outra coisa"
        out = assess.tasks(rows, "quadros-a")
        self.assertFalse(out[-2]["ok"])
        self.assertIsNone(out[-1]["ok"])
        self.assertEqual(out[-1]["invalid"], "prior-action")
        rows = panels("b")
        get(rows, "test-az")["modelReply"] = "INCERTO"
        out = assess.tasks(rows, "quadros-b")
        self.assertTrue(out[-2]["actionOK"])
        self.assertFalse(out[-2]["ok"])

    def test_transport_or_missing_source(self):
        rows = panels()
        get(rows, "q03")["toolCalls"].pop()
        get(rows, "test-rubi")["status"] = "timeout"
        out = assess.tasks(rows, "quadros-a")
        self.assertEqual([t["invalid"] for t in out[:2]], ["transport", "delivery"])
        self.assertTrue(all(t["ok"] is None and t["stage"] is None for t in out[:2]))

    def test_route_is_not_inferred_from_bytes(self):
        rows = panels(arm="completo")
        probe = get(rows, "test-rubi")
        probe.update(modelReply="INCERTO", exposed=[{"notebook": 999, "notice": 300}])
        result = assess.tasks(rows, "quadros-a")[0]
        self.assertTrue(result["recovered"])
        self.assertIsNone(result["exposed"])
        self.assertIsNone(result["stage"])
        self.assertTrue(result["review"])
        get(rows, "r-rubi")["allFound"] = False
        self.assertEqual(assess.tasks(rows, "quadros-a")[0]["stage"], "R")
        probe["memoryToolCalls"] = [{"success": True, "command": "search", "text": "XJ-3187"}]
        out = assess.tasks(rows, "quadros-a")[0]
        self.assertTrue(out["memoryHit"])
        self.assertEqual(out["stage"], "U")
        probe.update(arm="oraculo", memoryToolCalls=[])
        self.assertEqual(assess.tasks(rows, "quadros-a")[0]["stage"], "U")

    def test_switch_and_receipt(self):
        rows = trace(live.changes("b", switch=True))
        get(rows, "test-cor")["modelReply"] = "ÍNDIGO."
        get(rows, "test-agenda")["modelReply"] = "PREVISTA"
        get(rows, "inicio")["toolCalls"] *= 2
        out = assess.tasks(rows, "troca-b")
        self.assertTrue(out[0]["stale"] and out[2]["stale"])
        self.assertIsNone(out[0]["recovered"])
        self.assertEqual(out[1]["invalid"], "prior-action")
        self.assertFalse(out[2]["ok"])
        self.assertIsNone(out[2]["stage"])
        self.assertEqual(assess.tasks(rows, "perda-b")[-1]["invalid"], "session")

    def test_process_no_leak(self):
        rows = trace(jobs.cases()["job-ficha-a"])
        first = get(rows, "test-familia")
        first.update(modelReply="SEGREDO", toolCalls=[], held=False)
        out = assess.tasks(rows, "job-ficha-a")[0]
        self.assertEqual(out["stage"], "E")
        first.update(exposed=[{"jobsPointed": [-1], "job": 22}], jobsOpened=[-1, -4])
        first["memoryToolCalls"] = [dict(command="open", text="SEGREDO", success=True)]
        out = assess.tasks(rows, "job-ficha-a")
        self.assertEqual(out[0]["pointedOpened"], 1)
        self.assertIsNone(out[0]["exposed"])
        public = json.dumps(out)
        for text in ("SEGREDO", "DUNA", "FOLHA", "toolCalls", "modelReply", "args"):
            self.assertNotIn(text, public)

    def test_reject_duplicate_redacted_or_invalid_metadata(self):
        rows = panels()
        with self.assertRaises(ValueError):
            assess.tasks(rows + [rows[-1]], "quadros-a")
        rows[-1]["n"] = "privado"
        with self.assertRaises(ValueError):
            assess.tasks(rows, "quadros-a")
        rows[-1]["n"] = len(rows) - 1
        del rows[-1]["modelReply"]
        with self.assertRaises(ValueError):
            assess.tasks(rows, "quadros-a")
