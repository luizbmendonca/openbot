import unittest

from strategy_series_metrics import FORMAL_CATALOG, PAIRS, compare_replicates, finished_conversation, natural_cycles, outcome, scenario_outcomes, usage


def logged(*deltas):
    return {"usage": [{"delta": d} for d in deltas]}


def arm_report(semantic=2, main=10, probes=7, turns=2, catalog=FORMAL_CATALOG):
    return {
        "published": {"semantic": [semantic, 8]}, "tokens": {
            "main": {"inputTokens": main}, "probes": {"inputTokens": probes},
        },
        "turns": turns, "completed": True, "revision": "synthetic-runtime", "toolCatalog": catalog,
        "initialInventory": {"mcpServers": 0},
    }


class SeriesMetricsTests(unittest.TestCase):
    def test_compaction_rate_excludes_fork_and_distinguishes_empty_sample(self):
        self.assertIsNone(natural_cycles([], [])["eventsPer100ObservedMainTurns"])
        observed = natural_cycles([{"n": 1}], [{"nativeCompactions": [{"item": "fork-only"}]}])
        self.assertEqual(observed["eventsPer100ObservedMainTurns"], 0)
        self.assertEqual(observed["independentForkEvents"], 1)

    def test_natural_intervals_and_first_subsequent_provider_response(self):
        a = {"item":"a", "ms":7, "startedEpochMs":1000, "completedEpochMs":1007, "firstAnswerItemId":"reply"}
        b = {"item":"b", "ms":None, "startedEpochMs":1500, "completedEpochMs":None, "firstAnswerItemId":None}
        main = [
            {"n":1, "sourceId":"one", "turnId":"turn-one", "nativeCompactions":[a]},
            {"n":2, "sourceId":"two", "turnId":"turn-two", "nativeCompactions":[b]},
            {"n":3, "sourceId":"host-only", "turnId":None, "modelReply":""},
            {"n":4, "sourceId":"four", "turnId":"turn-four", "modelReply":"OK"},
        ]
        first,second = natural_cycles(main, [])["events"]
        self.assertEqual(first["firstSubsequentProviderAnswer"]["sameTurnItemId"], "reply")
        self.assertEqual(second["firstSubsequentProviderAnswer"]["sourceId"], "four")
        self.assertEqual(second["turnsSincePriorEvent"], 1)
        self.assertEqual(second["msBetweenStarts"], 500)
        self.assertIsNone(second["durationMs"])

    def test_unknown_and_measured_zero_remain_distinct(self):
        data = usage([logged({"inputTokens": 0}), logged({"inputTokens": 9}), logged()])
        self.assertIsNone(data["inputTokens"])
        self.assertEqual(data["observedTokenSubtotals"]["inputTokens"], 9)
        self.assertEqual(data["callsMissingMetric"]["inputTokens"], 1)
        self.assertIsNone(usage([])["inputTokens"])
        self.assertEqual(usage([logged({"inputTokens": 0})])["inputTokens"], 0)
        self.assertEqual(usage([{"providerCalled": False}])["inputTokens"], 0)

    def test_partial_missing_metric_within_one_provider_turn(self):
        data = usage([logged({"inputTokens": 5, "outputTokens": 1}, {"outputTokens": 2})])
        self.assertIsNone(data["inputTokens"])
        self.assertEqual(data["observedTokenSubtotals"]["inputTokens"], 5)
        self.assertEqual(data["outputTokens"], 3)

    def pair(self, left, right, base="B", arm="C", left_header=None, right_header=None):
        head = {"kind": "start", "corpusSha256": "fictional"}
        return compare_replicates(
            base, arm, [{**head, **(left_header or {})}], [{**head, **(right_header or {})}],
            left, right, {base: None, arm: None}, False,
        )

    def test_all_three_orientations_and_exact_c_minus_b(self):
        self.assertEqual(PAIRS, (("A", "B"), ("A", "C"), ("B", "C")))
        left, right = arm_report(6, 30, 9, 3), arm_report(2, 15, 12, 3)
        result = self.pair(left, right)
        self.assertTrue(result["comparableCompletePair"])
        self.assertEqual(result["comparedWith"], "B")
        self.assertEqual(
            (result["semanticCorrectDelta"], result["meanInputDelta"], result["probeInputDelta"]),
            (-4, -5, 3),
        )

    def test_unknown_cost_invalidates_only_affected_delta(self):
        first = self.pair(arm_report(main=None), arm_report(main=0, probes=0))
        self.assertIsNone(first["meanInputDelta"])
        self.assertEqual(first["probeInputDelta"], -7)
        second = self.pair(arm_report(main=0, probes=None), arm_report(main=10, probes=0))
        self.assertEqual(second["meanInputDelta"], 5)
        self.assertIsNone(second["probeInputDelta"])

    def test_catalog_model_or_effort_mismatch(self):
        default = arm_report()
        old = arm_report(catalog="isolated-local-memory-v3")
        for result in (self.pair(default, old), self.pair(old, old),
                       self.pair(default, default, right_header={"effort": "high"})):
            self.assertFalse(result["comparableCompletePair"])
            self.assertIsNone(result["semanticCorrectDelta"])
        self.assertTrue(self.pair(old, old, base="A", arm="B")["diagnosticCompletePair"])

    def test_last_turn_is_not_a_conversation_completion(self):
        for kind in ("turn", "probe", "compact-request"):
            self.assertFalse(finished_conversation({"kind": kind, "status": "completed"}, 30, 30))
        self.assertTrue(finished_conversation({"kind": "end", "status": "completed"}, 30, 30))
        self.assertFalse(finished_conversation({"kind": "end", "status": "completed"}, 29, 30))

    def test_incomplete_run_only_fails_for_an_observed_absolute_violation(self):
        self.assertEqual(outcome(False, {"semantic": False, "latency": False}), "inconclusive")
        self.assertEqual(outcome(False, {"authority": False, "retention": None}), "failed")
        self.assertEqual(outcome(True, {"retention": False, "meanInput": None}), "failed")
        self.assertEqual(outcome(True, {"retention": True, "meanInput": None}), "inconclusive")
        self.assertEqual(outcome(True, {"retention": True, "meanInput": True}), "passed")

    def test_scenario_repetitions_missing_catalogue_and_failure_precedence(self):
        expected = {f"s-r{n}-{a}" for n in (1, 2) for a in "ABC"}
        def run(state, catalog=FORMAL_CATALOG):
            return {"outcome": state, "toolCatalog": catalog}
        runs = {
            "s-r1-A": run("failed", "isolated-local-memory-v3"), "s-r2-A": run("passed"),
            "s-r1-B": run("failed"), "s-r1-C": run("passed"), "s-r2-C": run("passed"),
        }
        result = scenario_outcomes(expected, runs)["s"]
        self.assertEqual([result[a]["status"] for a in "ABC"], ["inconclusive", "failed", "passed"])
        self.assertEqual(result["B"]["repetitions"]["r2"], "not-started")


if __name__ == "__main__":
    unittest.main()
