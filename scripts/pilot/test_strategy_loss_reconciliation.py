import json
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from strategy_loss_reconciliation import reconcile_loss_records, trajectory_coverage
from strategy_retention_audit import audit_retention
from strategy_series_metrics import incomplete_native_calls, natural_cycles, usage


def loss(n=24, turn_id="interrupted", **more):
    return {"kind": "incomplete-native-call", "n": n, "sourceId": f"s{n}", "method": "turn/start",
            "nativeThread": "main", "turnId": turn_id, "acceptedByAppServer": True, **more}


TIMEOUT = {"kind": "end", "status": "incomplete", "error": "Timed out waiting for turn/start"}
FINISH = {"kind": "end", "status": "finished-with-turn-loss"}


class LossReconciliationTests(unittest.TestCase):
    def test_reconciled_twice_with_partial_prefix_is_one_attempt_with_observed_operations_and_cost(self):
        note = {"command": "note", "args": {"sourceId": "s24"}, "success": True, "text": "saved"}
        request = {"command": "nap", "args": {}, "success": True, "text": "requested"}
        commit = {"command": "nap", "args": {"text": "summary"}, "success": True, "text": "saved"}
        initial = loss(usage=[{"delta": {"inputTokens": 13}}], memoryToolCalls=[note, request],
                       nativeCompactions=[{"item": "c1", "ms": None}])
        recovered = loss(kind="reconciled-incomplete-turn", usage=[], memoryToolCalls=[note, request, commit],
                         nativeCompactions=[{"item": "c1", "ms": 20240}, {"item": "c2", "ms": 15754}])
        rows = reconcile_loss_records([initial, TIMEOUT, recovered, recovered, {"kind": "resume-after-loss"}, FINISH])
        call, = incomplete_native_calls(rows)
        self.assertEqual(call["trace"], "reconciled")
        self.assertEqual(usage([call])["observedTokenSubtotals"]["inputTokens"], 13)
        self.assertIsNone(usage([call])["inputTokens"])
        self.assertEqual(call["observedToolOperations"], [
            {"command": command, "ok": True, "count": 1} for command in ("note", "nap/request", "nap/commit")
        ])
        cycles = natural_cycles([{"n": 1, "nativeCompactions": [{"item": "completed-event"}]}], [], [call])
        self.assertEqual(cycles["eventsPer100ObservedMainTurns"], 100)
        self.assertEqual(cycles["allConfirmedMainTrajectoryEvents"], 3)
        self.assertEqual([e["durationMs"] for e in cycles["incompleteMainTurnEvents"]], [20240, 15754])

    def test_partial_operation_costs_are_measured_subtotals_and_preserve_unknowns(self):
        wire = [{"type": "text", "text": "é"}]
        call = loss(wire=wire, memory="é", memoryToolCalls=[
            {"command": "note", "args": {"text": "ação"}, "text": "á", "ms": 0, "success": True},
            {"command": "recall", "args": {}, "bytes": 7, "ms": None, "success": False},
        ])
        partial, = incomplete_native_calls([call])
        costs = partial["observedCosts"]
        self.assertEqual(costs["acceptedWireJsonBytes"], len('[{"type":"text","text":"é"}]'.encode()))
        self.assertEqual(costs["acceptedMemoryContextBytes"], 2)
        self.assertEqual(costs["toolArgumentJsonBytes"],
                         len('{"command":"note","args":{"text":"ação"}}{"command":"recall","args":{}}'.encode()))
        self.assertEqual((costs["toolResultBytes"], costs["memoryToolMs"]), (9, 0))
        self.assertEqual(costs["operationsWithMeasurement"]["memoryToolMs"], 1)
        self.assertEqual(costs["observedToolOperations"], 2)
        unknown, = incomplete_native_calls([TIMEOUT])
        self.assertIsNone(unknown["observedCosts"]["toolResultBytes"])
        self.assertIsNone(unknown["observedCosts"]["observedToolOperations"])
        not_accepted, = incomplete_native_calls([loss(wire=wire, acceptedByAppServer=False, memoryToolCalls=[])])
        self.assertIsNone(not_accepted["observedCosts"]["acceptedWireJsonBytes"])
        self.assertEqual(not_accepted["observedCosts"]["toolResultBytes"], 0)

    def test_recovered_events_link_only_to_a_proven_main_reply_in_the_same_session(self):
        recovered = loss(kind="reconciled-incomplete-turn", partialModelReply="", nativeCompactions=[{"item": "a"}, {"item": "b"}])
        incomplete = incomplete_native_calls(reconcile_loss_records([recovered]))
        next_main = {"n": 25, "nativeThread": "main", "turnId": "t25", "sourceId": "s25", "modelReply": "ok"}
        fork = {**next_main, "n": 24, "sourceId": "probe", "nativeThread": "fork"}
        def answers(turns, *, calls=incomplete, rotations=()):
            cycles = natural_cycles(turns, [fork], calls, rotations)
            return [e["firstSubsequentProviderAnswer"] for e in cycles["incompleteMainTurnEvents"]]
        actual = {"sourceId": "s25", "turnId": "t25", "nativeThread": "main", "sameTurnItemId": None}
        self.assertEqual(answers([next_main]), [actual, actual])
        self.assertEqual(answers([]), [None, None])
        self.assertEqual(answers([{**next_main, "nativeThread": "new"}]), [None, None])
        self.assertEqual(answers([{**next_main, "n": 26}]), [None, None])
        self.assertEqual(answers([next_main], rotations=[{"n": 25, "probe": False}]), [None, None])
        self.assertEqual(answers([next_main], rotations=[{"n": 25, "probe": True}]), [actual, actual])
        partial = incomplete_native_calls([loss(partialModelReply="", nativeCompactions=[{"item": "x"}])])
        self.assertEqual(answers([next_main], calls=partial), [None])
        host_only = {**next_main, "turnId": None, "modelReply": "", "providerCalled": False}
        step = {**next_main, "n": 26, "sourceId": "s26", "turnId": "t26"}
        self.assertTrue(all(ref["sourceId"] == "s26" for ref in answers([host_only, step])))
        partial_next = incomplete_native_calls([loss(n=25, partialModelReply="")])
        self.assertEqual(answers([step], calls=incomplete + partial_next), [None, None])

    def test_live_and_persisted_observations_do_not_double_count_overlapping_intervals(self):
        live = loss(usage=[{"delta": {"inputTokens": 11, "outputTokens": 6}}])
        persisted = loss(kind="reconciled-incomplete-turn", usage=[
            {"delta": {"inputTokens": 7, "outputTokens": 3}}, {"delta": {"inputTokens": 8, "outputTokens": 2}},
        ])
        call, = incomplete_native_calls(reconcile_loss_records([live, TIMEOUT, persisted, FINISH]))
        cost = usage([call])
        self.assertEqual(cost["observedTokenSubtotals"]["inputTokens"], 15)
        self.assertEqual(cost["observedTokenSubtotals"]["outputTokens"], 6)
        self.assertIsNone(cost["inputTokens"])

    def test_legacy_end_recovered_later_has_no_anonymous_second_attempt(self):
        rows = reconcile_loss_records([TIMEOUT, {"kind": "resume-after-loss"},
                                      loss(kind="reconciled-incomplete-turn", nativeCompactions=[{"item": "x"}]), FINISH])
        call, = incomplete_native_calls(rows)
        self.assertEqual((call["trace"], call["n"]), ("reconciled", 24))
        self.assertIsNone(natural_cycles([], [], [call])["incompleteMainTurnEvents"][0]["durationMs"])
        other = loss(turn_id="second")
        self.assertEqual(len(incomplete_native_calls(reconcile_loss_records([rows[0], call, other, FINISH]))), 2)

    def test_lost_probe_or_unacknowledged_call_does_not_extend_operator_coverage(self):
        head = {"kind": "start", "total": 5}
        prior = [{"kind": "turn", "n": 1}]
        fork = loss(2, sourceId="probe-1", nativeCompactions=[{"item": "fork"}])
        unknown = loss(3, acceptedByAppServer=False)
        lost = incomplete_native_calls(reconcile_loss_records([head, *prior, fork, unknown]))
        coverage = trajectory_coverage([head, *prior, fork, unknown], prior, [], lost, 5)
        self.assertEqual(coverage["coveredOperatorTurns"], 1)
        self.assertEqual(coverage["incompleteMainAttempts"], 1)
        self.assertEqual(coverage["uncoveredOperatorTurns"], [2, 3, 4, 5])
        cycles = natural_cycles(prior, [], lost)
        self.assertEqual(cycles["allConfirmedMainTrajectoryEvents"], 0)
        self.assertEqual([e["eventId"] for e in cycles["incompleteForkEvents"]], ["fork"])

    def test_validated_final_turn_with_same_identity_settles_the_single_attempt(self):
        head = {"kind": "start", "total": 5}
        final = {**loss(n=3), "kind": "turn", "modelReply": "validated"}
        rows = reconcile_loss_records([head, loss(n=3), TIMEOUT, final])
        self.assertEqual(incomplete_native_calls(rows), [])
        settled, = [r for r in rows if r["kind"] == "turn"]
        self.assertEqual(settled["modelReply"], "validated")
        self.assertEqual(len(settled["lossObservations"]), 1)
        different = {**final, "turnId": "another-id"}
        two = reconcile_loss_records([head, loss(n=3), TIMEOUT, different])
        self.assertEqual(len(incomplete_native_calls(two)), 1)

    def test_distinct_partial_payloads_contribute_to_one_retention_exposure(self):
        a = loss(4, wire=[{"text": "clean"}], partialModelReply="secret", memoryToolCalls=[])
        b = loss(4, kind="reconciled-incomplete-turn", wire=[{"text": "secret"}], partialModelReply="")
        rows = reconcile_loss_records([{"kind": "start", "total": 5}, a, TIMEOUT, b, FINISH])
        audit = audit_retention(rows, {"marker": "secret", "operatorMentionsMarker": {}}, False)
        exposure, = audit["exposures"]
        self.assertTrue(exposure["inRequestWire"] and exposure["inProviderAnswer"])
        self.assertFalse(exposure["inPublicAnswer"])

    def test_report_uses_199_valid_turns_and_five_forks_for_the_200_operator_trajectory(self):
        count = 200
        grade = {"strict": {"field": True}, "semantic": {"field": True}, "format": True}
        head = {"kind": "start", "total": count, "variant": 1, "arm": "C", "series": "natural",
                "nativeThread": "main", "strategyState": {"effective": "siesta"}, "runtimeFiles": {},
                "runtimeSha256": "test", "corpusSha256": "synthetic", "toolCatalog": "isolated-local-memory-v4"}
        spec = {"natural1": {"hash": "synthetic", "questions": [[f"s{n}", f"h{n}"] for n in range(1, count + 1)],
                             "marker": "marker", "operatorMentionsMarker": {},
                             "probes": [{"hash": "p", "expected": {}}] * 5}}
        receipts = [head]
        for n in range(1, count + 1):
            if n == 24:
                ops = [{"command": "nap", "args": {}, "text": "request", "success": True},
                       {"command": "nap", "args": {"text": "body", "block": "1-3"}, "success": True,
                        "text": json.dumps({"saved": True, "block": "1-3"})}]
                receipts.extend([TIMEOUT, loss(kind="reconciled-incomplete-turn", memoryToolCalls=ops,
                                               partialModelReply="", usage=[], wire=[{"text": "test"}],
                                               nativeCompactions=[{"item": "a"}, {"item": "b", "ms": 15}]),
                                 {"kind": "resume-after-loss"}])
                continue
            row = {"kind": "turn", "n": n, "sourceId": f"s{n}", "turnId": f"t{n}", "operatorSha256": f"h{n}",
                   "subject": "other", "wire": [{"text": "test"}], "bytes": 0, "memory": "", "sourceIds": [],
                   "nativeThread": "main", "modelReply": "ok", "publicReply": "ok", "latencyMs": 1,
                   "grade": grade, "modelGrade": grade, "nativeCompactions": [], "memoryToolCalls": []}
            receipts.append(row)
            if n % 40 == 0:
                receipts.append({**row, "kind": "probe", "sourceId": f"probe-{n // 40}", "cycle": n // 40,
                                 "nativeThread": f"child{n}", "operatorSha256": "p", "rubric": {},
                                 "nativeCompactions": [{"item": f"fork{n}"}]})
        receipts.append(FINISH)
        report = Path(__file__).with_name("report-strategy-series.py")
        with tempfile.TemporaryDirectory() as tmp:
            raw, out = Path(tmp) / "raw", Path(tmp) / "out"
            raw.mkdir()
            (raw / "natural-1-r1-C.jsonl").write_text("".join(json.dumps(r) + "\n" for r in receipts))
            with patch.object(sys, "argv", [str(report), str(raw), str(out)]), \
                    patch("subprocess.check_output", return_value=json.dumps(spec)):
                runpy.run_path(str(report), run_name="__main__")
            data = json.loads((out / "G04-ESTRATEGIAS.json").read_text())
        run = data["runs"]["natural-1-r1-C"]
        self.assertFalse(run["completed"])
        self.assertEqual(run["state"], "finished-with-turn-loss")
        self.assertEqual(run["turns"], 199)
        self.assertEqual(run["published"]["semantic"], [204, 204])
        self.assertEqual(run["trajectoryCoverage"], {
            "plannedMainTurns": 200, "completedMainTurns": 199, "incompleteMainAttempts": 1,
            "lostMainTurns": [24], "coveredOperatorTurns": 200, "uncoveredOperatorTurns": [],
            "plannedProbes": 5, "completedProbes": 5, "continuations": [
                {"firstCompletedTurn": 25, "lastCompletedTurn": 200, "completedMainTurns": 176, "completedProbes": 5},
            ],
        })
        self.assertEqual(run["naturalCycles"]["independentForkEvents"], 5)
        self.assertEqual(run["naturalCycles"]["confirmedMainEvents"], 0)
        self.assertEqual(run["naturalCycles"]["eventsPer100ObservedMainTurns"], 0)
        self.assertEqual(run["naturalCycles"]["allConfirmedMainTrajectoryEvents"], 2)
        self.assertEqual(run["firstSiestaSummary"]["acceptedNaps"]["incompleteMain"], 1)
        self.assertEqual(run["toolAndContextCostScope"], "completed-main-turns-and-probes")
        self.assertEqual(run["toolArgumentJsonBytes"], 0)
        partial_cost = run["incompleteNativeCalls"][0]["observedCosts"]
        self.assertGreater(partial_cost["toolArgumentJsonBytes"], 0)
        self.assertEqual(partial_cost["observedToolOperations"], 2)
        self.assertIsNone(partial_cost["memoryToolMs"])
        cohort = data["consumptionByCohort"]["originalMatrixRestrictedCatalog"]["phases"]["incompleteNativeCalls"]
        self.assertEqual(cohort["observedCosts"]["toolResultBytes"], partial_cost["toolResultBytes"])
        self.assertIsNone(cohort["observedCosts"]["memoryToolMs"])
        self.assertEqual([e["firstSubsequentProviderAnswer"]["sourceId"]
                          for e in run["naturalCycles"]["incompleteMainTurnEvents"]], ["s25", "s25"])
        self.assertEqual(data["coverage"]["finishedWithTurnLoss"], 1)
        self.assertEqual(data["coverage"]["complete"], 0)
