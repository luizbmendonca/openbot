"""Contratos adicionais da calibração e do exportador."""

import unittest

from collect import position, review
from pressure import matched_volume, adjusted_config, recalibrated


def panel(name, tokens=28000):
    def request(n, compacted=False):
        return dict(
            kind="request", compaction=compacted, contextTokens=n + 5, last=dict(inputTokens=n)
        )

    return dict(
        kind="turn",
        id=name,
        toolCalls=[dict(command="scenario.quadro", success=True)],
        usage=dict(updates=[request(100), request(105 + tokens)]),
    )


class PressureTest(unittest.TestCase):
    def test_lower_bound(self):
        # Não incluir segundo crédito, nem inferir o que chegou no meio de um resumo.
        left = [panel("q00"), panel("q01", 26000), panel("q02"), panel("q03"), panel("q04")]
        right = [panel("q01"), panel("q02"), panel("q03"), panel("q05")]
        right[1]["usage"]["updates"].insert(1, dict(kind="request", compaction=True))
        right[2]["toolCalls"][0]["success"] = False
        self.assertEqual(matched_volume({"a": (None, left), "b": (None, right)}), {"q01": 26000})

    def test_arms_and_pairs(self):
        def blind(data):
            return [{k: v for k, v in row.items() if k != "evidence"} for row in data]

        a = blind(recalibrated("a", "nativo"))
        self.assertEqual(a, blind(recalibrated("a", "oraculo")))
        self.assertEqual(a, blind(recalibrated("a", "contexto-cheio")))
        b = blind(recalibrated("b", "nativo"))
        differs = [t["event"] for t, u in zip(a, b, strict=True) if t != u]
        self.assertEqual(differs, ["tool", "recall", "action", "action"])
        self.assertEqual(adjusted_config("busca")["codex"]["model_context_window"], 54000)
        self.assertEqual(adjusted_config("contexto-cheio")["codex"]["model_context_window"], 850000)

    def test_pilots_separate(self):
        self.assertIsNone(position("l-b-1-quadros-a"))
        self.assertEqual(position("v3-l-b-1-quadros-a"), "l-b-1-quadros-a")
        self.assertIsNone(position("cal1-oraculo"))

    def test_manual(self):
        item = dict(id="q", ok=False, recovered=True, stage=None)
        review([item], "t", {})
        self.assertEqual(item["stage"], "E")
        self.assertTrue(item["inferred"])
        review([item], "t", {"t": {"q": {"ok": True, "review": False}}})
        self.assertIsNone(item["stage"])
        with self.assertRaises(ValueError):
            review([item], "t", {"t": {"q": {"comment": "conteúdo"}}})


class ExtraRequestTest(unittest.TestCase):
    def test_exact_intervals_only(self):
        from copy import deepcopy
        from pressure import confirmed_after_open

        native = panel("q01", 27000)
        native["toolCalls"] = [
            dict(command="scenario.quadro", success=True, args={"parte": str(i)}, text=f"item-{i}")
            for i in range(4)
        ]
        row = deepcopy(native)
        row["memoryToolCalls"] = [dict(command="open", success=True, bytes=330)]
        u = row["usage"]["updates"]
        u.insert(
            1, dict(kind="request", compaction=False, last=dict(inputTokens=210), contextTokens=235)
        )
        u[2]["last"]["inputTokens"] = 27235
        self.assertEqual(confirmed_after_open([row], [native], {}), {"q01": 27000})
        self.assertEqual(confirmed_after_open([row], [native], {"q01": 27000}), {})
        u[2]["last"]["inputTokens"] += 1
        self.assertEqual(confirmed_after_open([row], [native], {}), {})
        u[2]["last"]["inputTokens"] -= 1
        row["toolCalls"][0]["text"] = "diferente"
        self.assertEqual(confirmed_after_open([row], [native], {}), {})
