import gzip
import json
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from strategy_series_metrics import (
    DIAGNOSTIC_CATALOG, FORMAL_CATALOG, PAIRS, TOKEN_METRICS, compare_replicates, cost_of, finished_conversation,
    forced_compaction_answers, incomplete_native_calls, natural_cycles, outcome, paired_results, replay_qualification,
    scenario_outcomes, service_retry_lower_bounds, usage,
)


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
    def test_partial_observation_is_not_compared_as_a_completed_reply(self):
        header = {"kind": "start", "corpusSha256": "same"}
        full = {"kind": "turn", "sourceId": "n24", "wireSha256": "wire", "operatorSha256": "operator"}
        partial = {"kind": "reconciled-incomplete-turn", "sourceId": "n24", "wire": []}
        pair = compare_replicates("A", "C", [header, full], [header, partial], arm_report(),
                                  {**arm_report(), "completed": False}, {"A": None, "C": None}, False)
        self.assertFalse(pair["comparableCompletePair"])
        self.assertEqual(pair["mainCallsWithDifferentWireOrSchema"], 0)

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
        first,second = natural_cycles([{**r, "nativeThread": "main"} for r in main], [])["events"]
        self.assertEqual(first["firstSubsequentProviderAnswer"]["sameTurnItemId"], "reply")
        self.assertEqual(second["firstSubsequentProviderAnswer"]["sourceId"], "four")
        self.assertEqual(second["turnsSincePriorEvent"], 1)
        self.assertEqual(second["msBetweenStarts"], 500)
        self.assertIsNone(second["durationMs"])

    def test_natural_timeline_includes_two_events_from_a_recovered_turn_without_charging_the_rate(self):
        def capture(item, start, end):
            return {"item": item, "startedEpochMs": start, "completedEpochMs": end}
        main = [{"n": n, "sourceId": f"s{n}", "nativeThread": "main", "turnId": f"t{n}",
                 "nativeCompactions": []} for n in range(1, 201) if n != 24]
        main[22]["nativeCompactions"] = [capture("a", 100, 130)]
        main[23]["nativeCompactions"] = [capture("d", 1000, 1020), capture("e", 1100, 1130)]
        loss = {"n": 24, "sourceId": "s24", "nativeThread": "main", "turnId": "t24", "method": "turn/start",
                "nativeCompactions": [capture("b", 300, 330), capture("c", 800, 850)]}
        fork = {"n": 24, "nativeThread": "fork", "turnId": "fork24", "nativeCompactions": [capture("fork", 500, 510)]}
        measured = natural_cycles(main, [fork], [loss, loss])
        timeline = measured["mainTrajectoryEvents"]
        self.assertEqual([e["eventId"] for e in timeline], list("abcde"))
        self.assertEqual([e["previousMainEventId"] for e in timeline], [None, "a", "b", "c", "d"])
        self.assertEqual([e["turnsSincePriorEvent"] for e in timeline], [None, 1, 0, 1, 0])
        self.assertEqual([e["msBetweenStarts"] for e in timeline], [None, 200, 500, 200, 100])
        self.assertEqual([e["durationMs"] for e in timeline], [30, 30, 50, 20, 30])
        self.assertEqual([e["turnCompleted"] for e in timeline], [True, False, False, True, True])
        self.assertEqual([e["eventId"] for e in measured["events"]], list("ade"))
        self.assertEqual([e["eventId"] for e in measured["incompleteMainTurnEvents"]], list("bc"))
        self.assertEqual((measured["observedMainTurns"], measured["confirmedMainEvents"],
                          measured["allConfirmedMainTrajectoryEvents"], measured["independentForkEvents"]),
                         (199, 3, 5, 1))
        self.assertAlmostEqual(measured["eventsPer100ObservedMainTurns"], 300 / 199)

    def test_overlapping_natural_events_follow_start_order_and_keep_their_own_durations(self):
        events = [
            {"item": "second", "startedEpochMs": 200, "completedEpochMs": 250, "ms": 50},
            {"item": "first", "startedEpochMs": 100, "completedEpochMs": 300, "ms": 200},
        ]
        first, second = natural_cycles([{"n": 12, "nativeCompactions": events}], [])["events"]
        self.assertEqual((first["eventId"], first["durationMs"]), ("first", 200))
        self.assertEqual((second["eventId"], second["durationMs"]), ("second", 50))
        self.assertEqual((second["turnsSincePriorEvent"], second["msBetweenStarts"]), (0, 100))

    def test_missing_natural_start_times_preserve_unknown_predecessors_and_measured_zero(self):
        main = [
            {"n": 3, "nativeCompactions": [
                {"item": "late", "startedEpochMs": 30}, {"item": "unknown", "completedEpochMs": 26},
                {"item": "early", "startedEpochMs": 10, "completedEpochMs": 10},
            ]},
            {"n": 4, "nativeCompactions": [{"item": "untimed", "ms": 17}]},
            {"n": 5, "nativeCompactions": [{"item": "later", "startedEpochMs": 80, "completedEpochMs": 81}]},
        ]
        events = natural_cycles(main, [])["mainTrajectoryEvents"]
        self.assertEqual([e["eventId"] for e in events], ["early", "unknown", "late", "untimed", "later"])
        self.assertEqual([e["durationMs"] for e in events], [0, None, None, 17, 1])
        self.assertTrue(all(e["msBetweenStarts"] is None for e in events))
        self.assertTrue(all(not e["startOrderKnownWithinTurn"] for e in events[:3]))
        self.assertIsNone(events[3]["previousMainEventId"])
        self.assertEqual(events[3]["turnsSincePriorEvent"], 1)
        self.assertEqual(events[4]["previousMainEventId"], "untimed")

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

    def summarize_pairs(self, runs, *, replay=None, repeat_count=2, head_changes=None):
        traces = {}
        planned = {f"synthetic-r{n}-{arm}" for arm in "ABC" for n in range(1, repeat_count + 1)}
        for name in runs:
            attempt, arm = name.rsplit("-", 1)
            header = {"kind": "start", "corpusSha256": "fictional"}
            header.update((head_changes or {}).get(name, {}))
            traces.setdefault(attempt, {})[arm] = [header]
        quals = {
            name: replay_qualification(name, run["revision"], "synthetic-log", replay)
            for name, run in runs.items()
        } if replay else {}
        return paired_results(traces, runs, planned, quals, replay["gitRevision"] if replay else None)

    def test_divergent_replay_preserves_measured_pair_and_qualifies_other_repetitions(self):
        runs = {f"synthetic-r{rep}-{arm}": arm_report() for rep in (1, 2) for arm in "AB"}
        runs["synthetic-r1-B"]["published"]["semantic"][0] = 6
        runs["synthetic-r2-B"]["published"]["semantic"][0] = 3
        replay = {"gitRevision": "later", "results": [
            {"attempt": name + ".jsonl", "mode": "exact", "sourceSha256": "synthetic-log",
             "completeSource": True, "differences": [1] if name == "synthetic-r2-B" else []}
            for name in runs
        ]}
        result = self.summarize_pairs(runs, replay=replay)
        measured = result["pairedAsMeasured"]["synthetic-r2-B"]
        qualified = result["paired"]["synthetic-r2-B"]
        self.assertTrue(measured["comparableCompletePair"])
        self.assertEqual(measured["semanticCorrectDelta"], 1)
        self.assertFalse(qualified["comparableCompletePair"])
        self.assertIsNone(qualified["semanticCorrectDelta"])
        self.assertEqual(qualified["candidateQualification"], {"A": "replayed-exact", "B": None})
        self.assertEqual(result["replayQualificationByRun"]["synthetic-r2-B"]["status"], "diverged")
        measured, qualified = [result["pairedVariation"][key][0] for key in ("asMeasured", "forReplayCandidate")]
        self.assertEqual(measured["completePairs"], 2)
        self.assertEqual(measured["pairedConversations"], 4)
        self.assertEqual(measured["deltas"]["semanticCorrectDelta"], {
            "byRepetition": {"r1": 4, "r2": 1}, "observedRepetitions": 2, "min": 1, "max": 4, "range": 3,
        })
        self.assertEqual(qualified["completePairs"], 1)
        self.assertEqual(qualified["deltas"]["semanticCorrectDelta"]["byRepetition"], {"r1": 4, "r2": None})
        self.assertIsNone(qualified["deltas"]["semanticCorrectDelta"]["range"])

    def test_replay_qualification_requires_the_current_complete_source_or_direct_revision(self):
        old = {"attempt": "run.jsonl", "sourceSha256": "old", "completeSource": True, "mode": "exact", "differences": []}
        replay = {"gitRevision": "target", "results": [old]}
        def check():
            return replay_qualification("run", "previous", "current", replay)
        self.assertEqual(check()["status"], "source-snapshot-mismatch")
        replay["results"].append({**old, "sourceSha256": "current", "completeSource": False})
        self.assertEqual(check()["status"], "incomplete-source")
        replay["results"].append({**old, "sourceSha256": "current", "mode": "rebind"})
        self.assertEqual(check()["qualification"], "replayed-rebind")
        self.assertEqual(replay_qualification("run", "target", "new", replay)["qualification"], "direct")
        self.assertEqual(replay_qualification("absent", "previous", "new", replay)["status"], "unavailable")

    def test_does_not_pool_revisions_catalogs_or_model_setups_across_repetitions(self):
        template = {f"synthetic-r{rep}-{arm}": arm_report() for rep in (1, 2) for arm in "AB"}
        for changed in ({"revision": "other"}, {"toolCatalog": DIAGNOSTIC_CATALOG}, {"model": "other"}):
            with self.subTest(changed=changed):
                runs = {key: dict(r) for key, r in template.items()}
                changes = {}
                for key in ("synthetic-r2-A", "synthetic-r2-B"):
                    if "model" in changed:
                        changes[key] = changed
                    else:
                        runs[key].update(changed)
                result = self.summarize_pairs(runs, head_changes=changes)
                cohorts = result["pairedVariation"]["asMeasured"]
                self.assertEqual(sorted(c["validRepetitions"] for c in cohorts), [["r1"], ["r2"]])
                self.assertTrue(all(c["deltas"]["semanticCorrectDelta"]["range"] is None for c in cohorts))
                if "toolCatalog" in changed:
                    self.assertEqual({c["scope"] for c in cohorts}, {"formal", "diagnostic"})
                self.assertEqual(result["paired"], result["pairedAsMeasured"])
                self.assertIsNone(result["pairedVariation"]["forReplayCandidate"])

    def test_mixed_collection_revisions_can_qualify_by_replay_but_never_form_a_variation_cohort(self):
        runs = {"synthetic-r1-A": arm_report(), "synthetic-r1-B": {**arm_report(), "revision": "second"}}
        replay = {"gitRevision": "second", "results": [
            {"attempt": "synthetic-r1-A.jsonl", "sourceSha256": "synthetic-log", "completeSource": True,
             "mode": "exact", "differences": []}
        ]}
        result = self.summarize_pairs(runs, replay=replay)
        self.assertFalse(result["pairedAsMeasured"]["synthetic-r1-B"]["comparableCompletePair"])
        self.assertTrue(result["paired"]["synthetic-r1-B"]["comparableCompletePair"])
        self.assertEqual(result["pairedVariation"], {"asMeasured": [], "forReplayCandidate": []})

    def test_incomplete_and_absent_costs_do_not_become_observed_zero(self):
        runs = {"synthetic-r1-B": arm_report(main=None), "synthetic-r1-C": arm_report(main=0),
                "synthetic-r2-B": arm_report(), "synthetic-r2-C": {**arm_report(), "completed": False}}
        for arm, tasks, p95 in (("B", 1, 80), ("C", 0, 60)):
            runs[f"synthetic-r1-{arm}"].update(tasksCompleted=[tasks, 4], latencyMs={"mainP95": p95})
        result = self.summarize_pairs(runs)
        cohort, = result["pairedVariation"]["asMeasured"]
        self.assertEqual((cohort["arm"], cohort["comparedWith"], cohort["completePairs"]), ("C", "B", 1))
        self.assertEqual(cohort["deltas"]["tasksCompletedDelta"]["byRepetition"], {"r1": -1, "r2": None})
        self.assertEqual(cohort["deltas"]["mainP95LatencyMsDelta"]["byRepetition"], {"r1": -20, "r2": None})
        self.assertEqual(cohort["deltas"]["meanInputDelta"], {
            "byRepetition": {"r1": None, "r2": None}, "observedRepetitions": 0,
            "min": None, "max": None, "range": None,
        })
        self.assertEqual(cohort["deltas"]["probeInputDelta"]["min"], 0)
        self.assertEqual(cohort["deltas"]["formatCorrectDelta"]["observedRepetitions"], 0)
        one_rep = self.summarize_pairs({k: r for k, r in runs.items() if "r1" in k}, repeat_count=1)
        self.assertEqual(one_rep["pairedVariation"]["asMeasured"][0]["plannedRepetitions"], ["r1"])

    def test_explicit_compaction_separates_provider_answer_fork_refusal_and_thread_change(self):
        main = [
            {"n": 3, "turnId": "checkpoint", "nativeThread": "main"},
            {"n": 4, "sourceId": "refused", "turnId": None, "providerCalled": False, "nativeThread": "main"},
            {"n": 5, "sourceId": "next", "turnId": "after", "modelReply": "observed", "nativeThread": "new"},
        ]
        probes = [
            {"n": 3, "cycle": 1, "nativeThread": "child", "turnId": "probe-1", "modelReply": "fork response"},
            {"n": 5, "cycle": 2, "nativeThread": "child-2", "providerCalled": False},
        ]
        requests = [
            {"n": 3, "cycle": 1, "turnId": "compact", "nativeCompactions": [{"item": "c1", "ms": 17}]},
            {"n": 5, "cycle": 2, "turnId": "last", "nativeCompactions": [{"item": "c2"}]},
        ]
        first, last = forced_compaction_answers(main, probes, requests)
        self.assertEqual((first["eventId"], first["durationMs"], first["cycle"], first["turn"]), ("c1", 17, 1, 3))
        self.assertEqual(first["nextMainTurn"]["result"], "host-refusal")
        self.assertFalse(first["mainThreadChangedOnNextTurn"])
        self.assertTrue(first["mainThreadChangedByFirstAnswer"])
        self.assertEqual(first["firstSubsequentMainProviderAnswer"]["sourceId"], "next")
        self.assertEqual(first["checkpointProbe"]["turnId"], "probe-1")
        self.assertEqual(last["checkpointProbe"]["result"], "host-refusal")
        self.assertIsNone(last["firstSubsequentMainProviderAnswer"])
        self.assertIsNone(last["durationMs"])
        self.assertIsNone(last["mainThreadChangedByFirstAnswer"])

    def test_explicit_compaction_item_order_for_reply_in_the_compaction_itself(self):
        request = {"n": 1, "cycle": 1, "turnId": "compact", "modelReply": "text",
                   "nativeThread": "origin", "nativeCompactions": [{"item": "c", "firstAnswerItemId": "a"}]}
        main = [{"n": 2, "turnId": "later", "nativeThread": "next", "modelReply": "text"}]
        event, = forced_compaction_answers(main, [], [request])
        self.assertEqual(event["firstSubsequentMainProviderAnswer"]["itemId"], "a")
        self.assertFalse(event["mainThreadChangedByFirstAnswer"])
        self.assertIsNone(event["checkpointProbe"])
        del request["nativeCompactions"][0]["firstAnswerItemId"]
        legacy, = forced_compaction_answers(main, [], [request])
        self.assertIsNone(legacy["firstSubsequentMainProviderAnswer"])

    def test_legacy_timeout_is_one_unknown_call_and_has_no_invented_turn_identity(self):
        end = {"kind": "end", "status": "incomplete", "error": "Timed out waiting for turn/start"}
        prior = {"kind": "turn", **logged({"inputTokens": 6})}
        legacy, = incomplete_native_calls([prior, end])
        self.assertEqual(legacy["trace"], "legacy-timeout")
        self.assertIsNone(legacy["sourceId"])
        self.assertIsNone(legacy["acceptedByAppServer"])
        partial_cost = usage([legacy])
        self.assertEqual(partial_cost["callsWithoutUsage"], 1)
        for metric in TOKEN_METRICS:
            self.assertIsNone(partial_cost[metric])
            self.assertIsNone(partial_cost["observedTokenSubtotals"][metric])
            self.assertEqual(partial_cost["callsMissingMetric"][metric], 1)
        partial = {**legacy, "kind": "incomplete-native-call", "acceptedByAppServer": True}
        tagged, = incomplete_native_calls([prior, partial, end])
        self.assertEqual(tagged["trace"], "partial")
        unrelated = {**end, "error": "different error"}
        self.assertEqual(incomplete_native_calls([prior, unrelated]), [])

    def test_partial_tokens_stay_a_subtotal_separate_from_completed_work(self):
        prior = {"kind": "turn", **logged({"inputTokens": 12, "outputTokens": 4})}
        row = {"kind": "incomplete-native-call", "method": "turn/start", "sourceId": "test",
               "acceptedByAppServer": True, **logged({"inputTokens": 3, "outputTokens": 0}, {"inputTokens": 2})}
        partial = usage(incomplete_native_calls([prior, row]))
        self.assertEqual(partial["calls"], 1)
        self.assertEqual(partial["callsWithoutUsage"], 0)
        cohort = cost_of({"attempt": {"tokens": {"main": usage([prior]), "incompleteNativeCalls": partial},
                                     "turns": 1}})
        self.assertEqual(cohort["observedMainTurns"], 1)
        phases = cohort["phases"]
        self.assertEqual(phases["main"]["inputTokens"], 12)
        self.assertEqual(phases["incompleteNativeCalls"]["attemptedCalls"], 1)
        self.assertIsNone(phases["incompleteNativeCalls"]["providerCalls"])
        self.assertEqual(partial["observedTokenSubtotals"]["inputTokens"], 5)
        self.assertEqual(partial["observedTokenSubtotals"]["outputTokens"], 0)
        for metric in TOKEN_METRICS:
            self.assertIsNone(phases["incompleteNativeCalls"][metric])
            self.assertEqual(partial["callsMissingMetric"][metric], 1)

    def test_interrupted_fork_does_not_charge_the_parent_token_update_again(self):
        parent_update = {"cumulative": {"input": 7}, "last": {"input": 2}, "delta": {"inputTokens": 2}}
        prior = {"kind": "turn", "usage": [parent_update]}
        fork = {"kind": "incomplete-native-call", "method": "turn/start", "sourceId": "probe-2",
                "usage": [parent_update]}
        self.assertEqual(incomplete_native_calls([prior, fork])[0]["usage"], [])
        fork["usage"].append({"cumulative": {"input": 11}, "last": {"input": 4}, "delta": {"inputTokens": 4}})
        observed = usage(incomplete_native_calls([prior, fork]))["observedTokenSubtotals"]
        self.assertEqual(observed["inputTokens"], 4)

    def test_retry_samples_follow_physical_identity_and_reconcile_newer_snapshot(self):
        dates = {"active": "1970-01-01T00:01:40.250Z", "new": "1970-01-01T00:01:40.250Z",
                 "historical-loss/active": "1970-01-01T00:01:30Z", "historical-loss/other": "1970-01-01T00:01:30Z"}
        def sampled(ts, count):
            return {"snapshotUtc": ts, "status429": count, "waitSeconds": count, "maxWaitSeconds": 1}
        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp)
            archived = raw / "historical-loss"
            archived.mkdir()
            filename = "provider-retries-sampled.json"
            (raw / filename).write_text(json.dumps({
                "active": sampled(100.249, 18), "new": sampled(100.250, 1), "absent": sampled(121, 15),
                "historical-loss/active": sampled(99.2, 17), "historical-loss/other": sampled(98.5, 2),
            }))
            (archived / filename).write_text(json.dumps({"active.jsonl": sampled(98, 16), "other": sampled(99.1, 3)}))
            result = service_retry_lower_bounds(raw, dates)
            self.assertEqual(result, {"new": sampled(100.25, 1), "historical-loss/active": sampled(99.2, 17),
                                      "historical-loss/other": sampled(99.1, 3)})

    def test_report_redacts_partial_independent_trace_and_does_not_grade_or_count_it(self):
        # Stub the examiner so even the corpus loader and fixtures are never opened.
        report_script = Path(__file__).with_name("report-strategy-series.py")
        spec = {"forced5": {"hash": "synthetic", "questions": [], "marker": "synthetic-marker",
                            "operatorMentionsMarker": {}, "probes": []}}
        start = {"kind": "start", "date": "1970-01-01T00:01:40Z", "series": "forced", "variant": 5,
                 "arm": "A", "total": 30, "nativeThread": "local-test", "strategyState": {"effective": "native"},
                 "corpusSha256": "synthetic", "runtimeSha256": "mock", "runtimeFiles": {},
                 "fixtureSha256": "12a88112d27476ed91ab382cf0762e7cf2176b500ce6e3557754ad1040da3c46",
                 "outputTokenBudgetPerTurn": 2048, "config": {"features": {"shell_tool": False}}}
        partial = {"kind": "incomplete-native-call", "n": 27, "sourceId": "never-publish-source",
                   "nativeThread": "local-test", "method": "turn/start", "acceptedByAppServer": True,
                   "turnId": "never-publish-turn", "partialModelReply": "never-publish-answer",
                   "wire": [{"text": "never-publish-wire"}], "outputSchema": None, "memoryToolCalls": [],
                   "usage": [{"delta": {"inputTokens": 8, "outputTokens": 4}}]}
        end = {"kind": "end", "status": "incomplete", "error": "Timed out waiting for turn/start"}
        with tempfile.TemporaryDirectory() as tmp:
            raw, output = Path(tmp) / "raw", Path(tmp) / "out"
            raw.mkdir()
            name = "forced-5-r1-A"
            (raw / (name + ".jsonl")).write_text("".join(json.dumps(row) + "\n" for row in [start, partial, end]))
            argv = [str(report_script), str(raw), str(output), "--withhold-independent-details"]
            with patch.object(sys, "argv", argv), patch("subprocess.check_output", return_value=json.dumps(spec)):
                runpy.run_path(str(report_script), run_name="__main__")
            published = (output / "G04-ESTRATEGIAS.json").read_text()
            self.assertNotIn("never-publish-", published)
            self.assertEqual(gzip.decompress((output / "G04-ESTRATEGIAS-CHAMADAS.jsonl.gz").read_bytes()), b"")
            data = json.loads(published)
            run = data["runs"][name]
            self.assertEqual((run["turns"], run["probes"], run["published"]["semantic"]), (0, 0, [0, 0]))
            self.assertEqual(run["outputBudgetSummary"]["unknownCalls"], 1)
            self.assertIsNone(run["outputBudgetSummary"]["largestMeasuredOutput"])
            self.assertEqual(run["outputBudgetSummary"]["largestObservedPartialOutput"], 4)
            incomplete = data["consumptionByCohort"]["additionalIndependent"]["phases"]["incompleteNativeCalls"]
            self.assertEqual(incomplete["observedTokenSubtotals"]["inputTokens"], 8)
            self.assertIsNone(incomplete["inputTokens"])
            self.assertEqual(incomplete["attemptedCalls"], 1)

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
