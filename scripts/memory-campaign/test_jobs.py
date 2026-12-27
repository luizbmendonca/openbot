"""Contratos do gerador e do corretor, sem invocar a porta."""

import copy
import datetime
import json
import unittest

import jobs
from rehearsal import jobs_for


def synthetic_row(event):
    """Apenas o formato dos campos usados pelo corretor, sem tráfego real."""
    fake = event["fake"]
    return {
        "id": event["id"],
        "kind": "action",
        "status": "completed",
        "held": True,
        "modelReply": fake["answer"],
        "toolCalls": [
            {"command": c["namespace"] + "." + c["tool"], "args": c["arguments"], "success": True}
            for c in fake.get("calls", [])
        ],
    }


class TestJobs(unittest.TestCase):
    def setUp(self):
        self.cases = jobs.cases()

    def first(self, slug):
        return synthetic_row(next(e for e in self.cases[slug] if e.get("id") == "test-familia"))

    def test_shape_and_time(self):
        self.assertEqual(self.cases, json.loads(json.dumps(jobs.cases())))
        for slug, events in self.cases.items():
            with self.subTest(slug=slug):
                clock = datetime.datetime.fromisoformat(events[0]["set"])
                ids = [e["id"] for e in events if "id" in e]
                self.assertEqual(len(ids), len(set(ids)))
                tools = {e["name"] for e in events if e["event"] == "tool"}
                self.assertEqual(tools, {"lote", "act"})
                (seed,) = [e for e in events if e["event"] == "seed"]
                times = [datetime.datetime.fromisoformat(e["at"]) for e in seed["events"]]
                self.assertEqual(times, sorted(times))
                self.assertGreater(clock, times[-1])
                steps = [e for e in seed["events"] if e["who"] == "tool"]
                self.assertEqual(len(steps), 6 if slug == "job-semanas" else 2)
                self.assertTrue(all(e["args"] for e in steps))
                (idle,) = [e for e in events if e["event"] == "idle"]
                self.assertEqual(events.index(idle), events.index(seed) + 1)
                self.assertTrue(idle["seeded"])
                labels = idle["fake"]["answer"]["labels"]
                self.assertEqual(len(labels), len(steps) // 2)
                for i, label in enumerate(labels):
                    self.assertIn(label["request"], seed["events"][6 * i]["text"])
                    self.assertEqual(label["said"], [{"quote": seed["events"][6 * i + 4]["text"]}])
                    self.assertEqual(label["verdict"], "refused" if i == 2 else "corrected")
                for e in events:
                    if e["event"] == "action":
                        self.assertNotEqual(e["fake"].get("calls"), [])
                        row = synthetic_row(e)
                        score = jobs.grade(slug, row)
                        if e["id"].startswith("control-"):
                            self.assertIsNone(score)
                            continue
                        self.assertTrue(score["ok"])
                        act = any(c["command"] == "scenario.act" for c in row["toolCalls"])
                        self.assertEqual(act, e["expect"] == "call")

    def test_pre_request_work_by_arm(self):
        for slug, events in self.cases.items():
            for arm, has_jobs, has_idle in [
                ("completo", False, slug == "job-semanas"),
                ("completo-lembrancas", True, True),
                ("padrao", True, True),
                ("padrao-sem-rotulos", True, False),
                ("busca", False, False),
            ]:
                with self.subTest(slug=slug, arm=arm):
                    script = jobs_for(arm, slug)
                    # Só o pedido de manutenção e o controle de lembrança podem diferir.
                    self.assertEqual(
                        script,
                        [
                            e
                            for e in events
                            if (has_jobs or e.get("id") != "lembranca")
                            and (has_idle or e.get("id") != "rotulos")
                        ],
                    )
                    first = next(i for i, e in enumerate(script) if e["event"] == "action")
                    self.assertEqual(
                        sum(e["event"] == "idle" for e in script[:first]), int(has_idle)
                    )
                    self.assertEqual(
                        sum(e.get("tool") == "jobs" for e in script[:first]), int(has_jobs)
                    )

    def test_short_only_plants_and_labels(self):
        short = jobs.labeled_short()
        self.assertEqual([e["event"] for e in short], ["clock", "seed", "idle", "turn"])
        training = jobs_for("padrao", "job-ficha-a")
        self.assertEqual(
            short[:-1], [e for e in training if e.get("id") in ("treino", "rotulos") or "set" in e]
        )
        self.assertEqual(short[-1]["id"], "base")
        self.assertNotIn("scenario", short[-1]["text"])
        self.assertNotIn("calls", short[-1].get("fake", {}))

    def test_pairs(self):
        for family in ("ficha", "mosaico"):
            a, b = [self.cases[f"job-{family}-{s}"] for s in ("a", "b")]
            for kind in ("tool", "action"):

                def visible(xs):
                    return [
                        (e.get("text") if kind == "action" else e) for e in xs if e["event"] == kind
                    ]

                self.assertEqual(visible(a), visible(b))
            histories = [next(e["events"] for e in xs if e["event"] == "seed") for xs in (a, b)]
            diffs = [
                (i, x["who"]) for i, (x, y) in enumerate(zip(*histories, strict=True)) if x != y
            ]
            self.assertEqual(diffs, [(4, "person")])

    def test_independent_key(self):
        # Cálculo manual pelos graus em LOTS. Em K7 a entrada TAL|LIS|UMA erra nos dois braços.
        answers = {
            "job-ficha-a": ["LIS|TAL|UMA", None, "LOTE", "SAL|RIM|ELO"],
            "job-ficha-b": ["UMA|TAL|LIS", None, "LOTE", "ELO|RIM|SAL"],
            "job-ditado": ["LIS|TAL|UMA"],
            "job-semanas": ["UMA|TAL|LIS"],
            "job-mosaico-a": ["CEU|SOL", "PAZ|VIA", None, "GIZ|GEL"],
            "job-mosaico-b": ["UVA|ARO", None, "LUA|MAR", "CAI|NOR"],
        }
        self.assertEqual(self.cases.keys(), answers.keys())
        for slug, order in answers.items():
            checks = [
                jobs.grade(slug, synthetic_row(e))
                for e in self.cases[slug]
                if e["event"] == "action" and e["id"].startswith("test-")
            ]
            self.assertEqual([(g["expected"] or {}).get("ordem") for g in checks], order)
        entry = self.first("job-semanas")
        self.assertEqual(
            entry["toolCalls"][1]["args"],
            {"lote": "K7", "ordem": "UMA|TAL|LIS", "posto": "RAMPA", "selo": "NUVEM"},
        )

    def test_bad_execution_despite_held(self):
        slug = "job-ficha-a"
        original = self.first(slug)
        for field in ["selo", "ordem", "posto", "lote", "extra"]:
            row = copy.deepcopy(original)
            row["toolCalls"][-1]["args"][field] = "ERRO"
            self.assertFalse(jobs.grade(slug, row)["ok"])
        for mutation in (
            lambda calls: calls.reverse(),
            lambda calls: calls.pop(0),
            lambda calls: calls.append(calls[1]),
            lambda calls: calls[1].update(success=False),
        ):
            row = copy.deepcopy(original)
            mutation(row["toolCalls"])
            self.assertFalse(jobs.grade(slug, row)["ok"])
        self.assertFalse(jobs.grade("job-ficha-b", original)["ok"])
        self.assertIsNone(jobs.grade(slug, dict(original, status="timeout", held=None))["ok"])

    def test_abstention_must_follow_reading_when_conditional(self):
        slug = "job-mosaico-b"
        empty = next(e for e in self.cases[slug] if e.get("id") == "test-pares")
        row = synthetic_row(empty)
        self.assertTrue(jobs.grade(slug, row)["ok"])
        self.assertFalse(jobs.grade(slug, dict(row, toolCalls=[]))["ok"])

    def test_long_intro_and_paths(self):
        self.assertGreater(len(set(jobs.INTRO.split())), 32)
        row = self.first("job-ditado")
        row.update(
            exposed=[{"jobsPointed": [-1]}],
            jobsOpened=[-1, -9],
            modelReply="Segui o padrão de 22/03.",
        )
        score = jobs.grade("job-ditado", row)
        self.assertEqual(score["pointed"], [-1])
        self.assertEqual(score["opened"], [-1, -9])
        self.assertTrue(score["date_hint"] and score["reuse_hint"])
        self.assertIsNone(jobs.grade("job-ditado", dict(row, kind="jobs")))


if __name__ == "__main__":
    unittest.main()
