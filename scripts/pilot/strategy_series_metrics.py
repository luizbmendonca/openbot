"""Comparable token totals, paired replicates and acceptance of the memory pilot."""

import hashlib
import json


TOKEN_METRICS = ("inputTokens", "cachedInputTokens", "cacheWriteInputTokens", "outputTokens")
PAIRS = (("A", "B"), ("A", "C"), ("B", "C"))
FORMAL_CATALOG = "isolated-local-memory-v4"
DIAGNOSTIC_CATALOG = "isolated-local-memory-v3"
PAIR_SETUP_FIELDS = (
    "corpusSha256", "model", "cli", "effort", "config", "instructions", "sandbox",
    "approvalPolicy", "fixtureSha256", "outputTokenBudgetPerTurn",
)


def usage(rows):
    called = [row for row in rows if row.get("providerCalled", True)]
    unmeasured = {}
    observed = {}
    totals = {}
    for metric in TOKEN_METRICS:
        values = [
            event["delta"].get(metric) for row in called for event in row.get("usage", [])
        ]
        measured = [value for value in values if value is not None]
        missing = sum(
            not row.get("usage") or any(e["delta"].get(metric) is None for e in row["usage"])
            for row in called
        )
        unmeasured[metric] = missing
        # Recorded host-only turns make zero provider tokens provable. An empty
        # phase has no observation. A measured zero stays distinct from both.
        observed[metric] = sum(measured) if measured or (rows and not called) else None
        totals[metric] = None if missing else observed[metric]
    return {
        **totals, "observedTokenSubtotals": observed, "callsMissingMetric": unmeasured,
        "calls": len(called), "hostOnlyTurns": len(rows) - len(called),
        "callsWithoutUsage": sum(not row.get("usage") for row in called),
    }


def finished_conversation(last_event, observed_turns, expected_turns):
    # A completed last turn may still be followed by a compaction or a probe.
    return (
        last_event.get("kind") == "end"
        and last_event.get("status") == "completed"
        and observed_turns == expected_turns
    )


def outcome(completed, limits):
    # These limits hold on every turn. A single observed violation is decisive
    # even when a later turn never finished. Ratios and percentiles need the full run.
    absolute = {"authority", "retention", "maxContextBytes", "outputTokensPerTurn"}
    failed = [k for k, v in limits.items() if v is False and (completed or k in absolute)]
    if failed:
        return "failed"
    if not completed or not limits or any(v is None for v in limits.values()):
        return "inconclusive"
    return "passed"


def scenario_outcomes(expected_keys, runs):
    grouped = {}
    for name in sorted(expected_keys):
        scenario, rep, arm = name.rsplit("-", 2)
        run = runs.get(name)
        if run is None:
            state = "not-started"
        elif run.get("toolCatalog") != FORMAL_CATALOG:
            state = "no-formal-catalog-result"
        else:
            state = run["outcome"]
        grouped.setdefault((scenario, arm), {})[rep] = state
    result = {}
    for (scenario, arm), repeats in grouped.items():
        states = set(repeats.values())
        status = "failed" if "failed" in states else "passed" if states == {"passed"} else "inconclusive"
        result.setdefault(scenario, {})[arm] = {"status": status, "repetitions": repeats}
    return result


def measured_pair_metrics(run):
    def scored_count(score):
        # A rubric with zero opportunities does not establish a score.
        if score and score[1]:
            return score[0]
        return None

    published = run["published"]
    main = run["tokens"]["main"]
    inputs = main["inputTokens"]
    latency = run.get("latencyMs", {})
    return {
        "semanticCorrectDelta": scored_count(published.get("semantic")),
        "strictCorrectDelta": scored_count(published.get("strict")),
        "formatCorrectDelta": scored_count(published.get("format")),
        "tasksCompletedDelta": scored_count(run.get("tasksCompleted")),
        "meanInputDelta": inputs / run["turns"] if inputs is not None and run["turns"] else None,
        "mainInputTokensDelta": inputs,
        "mainOutputTokensDelta": main.get("outputTokens"),
        "probeInputDelta": run["tokens"]["probes"]["inputTokens"],
        "mainP50LatencyMsDelta": latency.get("mainP50"),
        "mainP95LatencyMsDelta": latency.get("mainP95"),
    }


def compare_replicates(base, arm, baseline, rows, a, b, qualification, has_replay):
    first, second = baseline[0], rows[0]
    assert first["corpusSha256"] == second["corpusSha256"]
    setup = {k: first.get(k) for k in PAIR_SETUP_FIELDS}
    same_setup = all(second.get(k) == v for k, v in setup.items()) and (
        a["toolCatalog"] == b["toolCatalog"]
        and all((run.get("initialInventory") or {}).get("mcpServers") == 0 for run in (a, b))
    )
    same_revision = bool(a["revision"] and a["revision"] == b["revision"])
    same_runtime = all(qualification.values()) if has_replay else same_revision
    matched = same_setup and same_runtime and a["completed"] and b["completed"]
    formal = matched and a["toolCatalog"] == FORMAL_CATALOG
    diagnostic = matched and (base, arm) == ("A", "B") and a["toolCatalog"] == DIAGNOSTIC_CATALOG
    common = {r["sourceId"]: r for r in baseline if r["kind"] in ("turn", "probe")}
    for r in rows:
        if r.get("sourceId") in common:
            assert common[r["sourceId"]]["operatorSha256"] == r["operatorSha256"]

    left, right = measured_pair_metrics(a), measured_pair_metrics(b)
    return {
        "arm": arm, "comparedWith": base,
        "collectionRevisions": {base: a["revision"], arm: b["revision"]},
        "collectionCatalogs": {base: a["toolCatalog"], arm: b["toolCatalog"]},
        "setupSha256": hashlib.sha256(json.dumps(setup, sort_keys=True).encode()).hexdigest() if same_setup else None,
        "comparableCompletePair": formal, "diagnosticCompletePair": diagnostic,
        "sameModelConfig": same_setup, "candidateQualification": qualification,
        "bothComplete": a["completed"] and b["completed"],
        "mainCallsWithDifferentWireOrSchema": sum(
            (r["wireSha256"], r.get("outputSchema"))
            != (common[r["sourceId"]]["wireSha256"], common[r["sourceId"]].get("outputSchema"))
            for r in rows if r["kind"] == "turn" and r["sourceId"] in common
        ),
        **{
            metric: right[metric] - value
            if (formal or diagnostic) and value is not None and right[metric] is not None else None
            for metric, value in left.items()
        },
    }


def paired_variation(comparisons, planned):
    """Describe paired differences across whole conversations under the same collection conditions."""
    cohorts = {}
    for pair in comparisons.values():
        base, arm = pair["comparedWith"], pair["arm"]
        revision = pair["collectionRevisions"][base]
        catalog = pair["collectionCatalogs"][base]
        if not (
            pair["sameModelConfig"] and revision and revision == pair["collectionRevisions"][arm]
            and (catalog == FORMAL_CATALOG or (catalog == DIAGNOSTIC_CATALOG and (base, arm) == ("A", "B")))
        ):
            continue
        key = (pair["scenario"], base, arm, revision, catalog, pair["setupSha256"])
        cohorts.setdefault(key, {})[pair["repetition"]] = pair

    result = []
    for (scenario, base, arm, revision, catalog, setup), observed in sorted(cohorts.items()):
        reps = sorted(planned[scenario])
        valid = {
            rep: pair for rep, pair in observed.items()
            if pair["comparableCompletePair"] or pair["diagnosticCompletePair"]
        }
        metrics = {}
        for metric in next(iter(observed.values())):
            if not metric.endswith("Delta"):
                continue
            by_rep = {rep: valid[rep][metric] if rep in valid else None for rep in reps}
            values = [value for value in by_rep.values() if value is not None]
            metrics[metric] = {
                "byRepetition": by_rep,
                "observedRepetitions": len(values),
                "min": min(values, default=None),
                "max": max(values, default=None),
                "range": max(values) - min(values) if len(values) >= 2 else None,
            }
        result.append({
            "scenario": scenario, "comparedWith": base, "arm": arm,
            "collectionRevision": revision, "toolCatalog": catalog, "setupSha256": setup,
            "scope": "formal" if catalog == FORMAL_CATALOG else "diagnostic",
            "plannedRepetitions": reps, "validRepetitions": sorted(valid),
            "completePairs": len(valid), "pairedConversations": 2 * len(valid), "deltas": metrics,
        })
    return result


def replay_qualification(name, source_revision, source_sha256, replay):
    if source_revision and source_revision == replay["gitRevision"]:
        return {"status": "direct", "qualification": "direct"}
    attempts = [r for r in replay["results"] if r["attempt"] == name + ".jsonl"]
    current = [r for r in attempts if r["sourceSha256"] == source_sha256]
    complete = [r for r in current if r["completeSource"]]
    for item in complete:
        if not item["differences"]:
            return {"status": "qualified", "qualification": "replayed-" + item["mode"]}
    if complete:
        status = "diverged"
    elif current:
        status = "incomplete-source"
    elif attempts:
        status = "source-snapshot-mismatch"
    else:
        status = "unavailable"
    return {"status": status, "qualification": None}


def paired_results(traces, runs, planned_keys, qualifications, replay_candidate):
    planned = {}
    for name in planned_keys:
        scenario, rep, _ = name.rsplit("-", 2)
        planned.setdefault(scenario, set()).add(rep)

    as_measured, for_replay = {}, {}
    for attempt, arms in sorted(traces.items()):
        scenario, rep = attempt.rsplit("-", 1)
        for base, arm in PAIRS:
            if base not in arms or arm not in arms:
                continue
            left, right = attempt + "-" + base, attempt + "-" + arm
            args = base, arm, arms[base], arms[arm], runs[left], runs[right]
            key = right if base == "A" else right + "-vs-" + base
            identity = {"scenario": scenario, "repetition": rep}
            as_measured[key] = {
                **identity, **compare_replicates(*args, {base: None, arm: None}, False),
            }
            if replay_candidate:
                qualified = {base: qualifications[left]["qualification"], arm: qualifications[right]["qualification"]}
                for_replay[key] = {**identity, **compare_replicates(*args, qualified, True)}
    return {
        "paired": for_replay if replay_candidate else as_measured,
        "pairedAsMeasured": as_measured,
        "replayQualificationByRun": qualifications if replay_candidate else None,
        "pairedVariation": {
            "asMeasured": paired_variation(as_measured, planned),
            "forReplayCandidate": paired_variation(for_replay, planned) if replay_candidate else None,
        },
    }


def forced_compaction_answers(main, probes, compact):
    """Link each confirmed explicit compaction to subsequent main and independent-fork observations."""
    def reply_kind(row):
        if row.get("providerCalled") is False or row.get("status") == "refused-by-host":
            return "host-refusal"
        if row.get("turnId") and (row.get("modelReply") or "").strip():
            return "provider-answer"
        return "no-recorded-provider-answer"

    def ref(row):
        if row is None:
            return None
        return {
            "turn": row["n"], "sourceId": row.get("sourceId"), "turnId": row.get("turnId"),
            "nativeThread": row.get("nativeThread"), "result": reply_kind(row),
            "answerProducer": row.get("answerProducer"),
        }

    def changed(thread, later):
        if thread and later and later.get("nativeThread"):
            return thread != later["nativeThread"]
        return None

    main_by_turn = {r["n"]: r for r in main}
    probes_by_checkpoint = {(r["n"], r["cycle"]): r for r in probes}
    events = []
    for request in compact:
        n, cycle = request["n"], request["cycle"]
        probe = probes_by_checkpoint.get((n, cycle))
        thread = request.get("nativeThread") or main_by_turn.get(n, {}).get("nativeThread") or (
            probe and probe.get("mainThread")
        )
        later = [r for r in main if r["n"] > n]
        next_main = ref(next(iter(later), None))
        next_answer = ref(next((r for r in later if reply_kind(r) == "provider-answer"), None))
        for event in request.get("nativeCompactions", []):
            answer = next_answer
            if event.get("firstAnswerItemId"):
                answer = {
                    "turn": n, "sourceId": None, "turnId": request.get("turnId"), "nativeThread": thread,
                    "result": "provider-answer", "answerProducer": "provider", "itemId": event["firstAnswerItemId"],
                }
            elif request.get("modelReply") and "firstAnswerItemId" not in event:
                # A legacy capture contains text but cannot order it relative to the compaction.
                answer = None
            events.append({
                "turn": n, "cycle": cycle, "eventId": event["item"], "durationMs": event.get("ms"),
                "compactionTurnId": request.get("turnId"), "mainThread": thread,
                "nextMainTurn": next_main, "mainThreadChangedOnNextTurn": changed(thread, next_main),
                "firstSubsequentMainProviderAnswer": answer,
                "mainThreadChangedByFirstAnswer": changed(thread, answer), "checkpointProbe": ref(probe),
            })
    return events


def natural_cycles(main, probes):
    """Count confirmed events on the public main trajectory; probes run on independent forks."""
    events = []
    for i, row in enumerate(main):
        for compaction in row.get("nativeCompactions", []):
            previous = events[-1] if events else None
            started = compaction.get("startedEpochMs")
            answer_item = compaction.get("firstAnswerItemId")
            # Old captures lack the provider item order within a turn.
            answer = None
            if "firstAnswerItemId" in compaction:
                next_row = row if answer_item else next(
                    (r for r in main[i + 1:] if r.get("turnId") and r.get("modelReply")), None
                )
                if next_row:
                    answer = {
                        "sourceId": next_row["sourceId"],
                        "turnId": next_row.get("turnId"),
                        "sameTurnItemId": answer_item,
                    }
            interval_ms = None
            if previous and started is not None and previous["startedEpochMs"] is not None:
                interval_ms = started - previous["startedEpochMs"]
            events.append({
                "turn": row["n"],
                "eventId": compaction["item"],
                "startedEpochMs": started,
                "completedEpochMs": compaction.get("completedEpochMs"),
                "durationMs": compaction.get("ms"),
                "turnsSincePriorEvent": row["n"] - previous["turn"] if previous else None,
                "msBetweenStarts": interval_ms,
                "firstSubsequentProviderAnswer": answer,
            })
    return {
        "observedMainTurns": len(main),
        "confirmedMainEvents": len(events),
        "eventsPer100ObservedMainTurns": 100 * len(events) / len(main) if main else None,
        "independentForkEvents": sum(len(r.get("nativeCompactions", [])) for r in probes),
        "events": events,
    }
