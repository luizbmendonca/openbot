"""Comparable token totals, paired replicates and acceptance of the memory pilot."""

import hashlib
import json
from datetime import datetime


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
            row.get("kind") == "incomplete-native-call" or not row.get("usage")
            or any(e["delta"].get(metric) is None for e in row["usage"])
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


def partial_usage_events(row, parent):
    traces = []
    fork = str(row.get("sourceId") or "").startswith("probe-")
    for capture in row.get("lossObservations", [row]):
        events = capture.get("usage", [])
        # A fork may report its inherited counters and stop before generating any tokens.
        if (fork and parent and events and parent.get("cumulative") is not None and parent.get("last") is not None
                and all(events[0].get(key) == parent[key] for key in ("cumulative", "last"))):
            events = events[1:]
        if events:
            traces.append(events)
    if len(traces) < 2:
        return traces[0] if traces else []
    # Live and persisted traces can cover overlapping intervals at different
    # granularities. The greater observed subtotal for each metric is a valid lower bound.
    measured = {}
    for metric in TOKEN_METRICS:
        subtotals = []
        for events in traces:
            values = [e["delta"][metric] for e in events if e["delta"].get(metric) is not None]
            if values:
                subtotals.append(sum(values))
        measured[metric] = max(subtotals, default=None)
    return [{"delta": measured, "provenance": "maximum observed partial subtotal by metric"}]


def _json_bytes(value):
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode())


def observed_incomplete_costs(row):
    """Only sizes/timings supported by the captured request or an observed tool operation."""
    ack = row.get("acceptedByAppServer") is True
    ops = row.get("memoryToolCalls")
    context_bytes = row.get("bytes")
    if context_bytes is None and isinstance(row.get("memory"), str):
        context_bytes = len(row["memory"].encode())
    values = {"toolArgumentJsonBytes": [], "toolResultBytes": [], "memoryToolMs": []}
    for op in ops or []:
        if isinstance(op.get("command"), str) and isinstance(op.get("args"), dict):
            values["toolArgumentJsonBytes"].append(_json_bytes({"command": op["command"], "args": op["args"]}))
        if op.get("bytes") is not None:
            values["toolResultBytes"].append(op["bytes"])
        elif isinstance(op.get("text"), str):
            values["toolResultBytes"].append(len(op["text"].encode()))
        if op.get("ms") is not None:
            values["memoryToolMs"].append(op["ms"])
    return {
        "acceptedWireJsonBytes": _json_bytes(row["wire"]) if ack and isinstance(row.get("wire"), list) else None,
        "acceptedMemoryContextBytes": context_bytes if ack else None,
        "observedToolOperations": len(ops) if isinstance(ops, list) else None,
        "operationsWithMeasurement": {key: len(measured) for key, measured in values.items()},
        **{key: sum(measured) if measured or ops == [] else None for key, measured in values.items()},
    }


def incomplete_native_calls(rows):
    """Return incomplete call observations without scoring or promoting the observed cost to a total."""
    calls = []
    parent_usage = None
    last_call = None
    for row in rows:
        kind = row["kind"]
        if kind in ("turn", "probe", "compact-request", "outside-protocol", "incomplete-native-call"):
            last_call = row
        if kind in ("turn", "compact-request") and row.get("usage"):
            parent_usage = row["usage"][-1]
        if (kind == "end" and row.get("status") == "incomplete"
                and row.get("error") == "Timed out waiting for turn/start"
                and not row.get("identifiedIncompleteCall")
                and not (last_call and last_call["kind"] == "incomplete-native-call"
                         and last_call.get("method") == "turn/start")):
            calls.append({
                "trace": "legacy-timeout", "kind": "incomplete-native-call", "method": "turn/start",
                "acceptedByAppServer": None, "n": None, "sourceId": None,
                "nativeThread": None, "turnId": None, "usage": [], "observedCosts": observed_incomplete_costs({}),
            })
        if kind != "incomplete-native-call":
            continue
        observed = partial_usage_events(row, parent_usage)
        operations = {}
        for op in row.get("memoryToolCalls", []):
            command = op["command"]
            if command == "nap":
                command += "/commit" if "text" in (op.get("args") or {}) else "/request"
            key = (command, op.get("success"))
            operations[key] = operations.get(key, 0) + 1
        calls.append({
            "trace": "reconciled" if row.get("trace") == "reconciled" else "partial",
            "kind": kind, "n": row.get("n"), "sourceId": row.get("sourceId"),
            "nativeThread": row.get("nativeThread"), "method": row.get("method"), "turnId": row.get("turnId"),
            "acceptedByAppServer": row.get("acceptedByAppServer"), "usage": observed,
            "nativeCompactions": row.get("nativeCompactions", []),
            "observedCosts": observed_incomplete_costs(row),
            "reconciledWithoutProviderAnswer": row.get("trace") == "reconciled"
            and row.get("partialModelReply") == ""
            and not any(obs.get("partialModelReply") for obs in row.get("lossObservations", [])),
            "observedToolOperations": [
                {"command": command, "ok": ok, "count": count} for (command, ok), count in operations.items()
            ],
        })
    return calls


def service_retry_lower_bounds(raw, start_dates):
    """Reconcile sampled 429 reports by physical attempt and snapshot time."""
    filename = "provider-retries-sampled.json"
    paths = [raw / filename, *sorted(raw.glob("historical-*/" + filename))]
    result = {}
    for path in paths:
        if not path.is_file():
            continue
        for key, sample in json.loads(path.read_text()).items():
            label = key.removesuffix(".jsonl")
            if path.parent != raw and "/" not in label:
                label = path.parent.name + "/" + label
            if label not in start_dates:
                continue
            sampled_at = sample.get("snapshotUtc")
            if not isinstance(sampled_at, (int, float)):
                continue
            if path.parent == raw:
                date = start_dates[label]
                if not date or sampled_at < datetime.fromisoformat(date.replace("Z", "+00:00")).timestamp():
                    continue
            if label not in result or sampled_at > result[label]["snapshotUtc"]:
                result[label] = sample
    return result


def cost_of(group):
    phases = {}
    for stage in ("main", "probes", "explicitCompactions", "outsideProtocol", "incompleteNativeCalls"):
        if stage == "outsideProtocol":
            values = [
                event["usage"]
                for run in group.values()
                for event in run.get("outsideProtocol", [])
            ]
        else:
            values = [run["tokens"][stage] for run in group.values() if stage in run.get("tokens", {})]
        totals = {}
        observed = {}
        missing = {}
        for key in TOKEN_METRICS:
            measured = [
                row["observedTokenSubtotals"][key] for row in values
                if row["observedTokenSubtotals"][key] is not None
            ]
            observed[key] = sum(measured) if measured else None
            missing[key] = sum(row["callsMissingMetric"][key] for row in values)
            totals[key] = None if missing[key] else observed[key]
        phases[stage] = {
            **totals,
            "observedTokenSubtotals": observed,
            "callsMissingMetric": missing,
            "providerCalls": sum(row["calls"] for row in values),
            "callsWithoutUsage": sum(row["callsWithoutUsage"] for row in values),
        }
        if stage == "incompleteNativeCalls":
            attempts = phases[stage]["providerCalls"]
            phases[stage]["attemptedCalls"] = attempts
            costs = [call["observedCosts"] for run in group.values()
                     for call in run.get("incompleteNativeCalls", []) if "observedCosts" in call]
            subtotals, coverage = {}, {}
            for metric in ("acceptedWireJsonBytes", "acceptedMemoryContextBytes", "observedToolOperations",
                           "toolArgumentJsonBytes", "toolResultBytes", "memoryToolMs"):
                measured = [c[metric] for c in costs if c[metric] is not None]
                subtotals[metric] = sum(measured) if measured else None
                coverage[metric] = len(measured)
            subtotals["callsWithMeasurement"] = coverage
            subtotals["operationsWithMeasurement"] = {
                k: sum(c["operationsWithMeasurement"][k] for c in costs)
                for k in ("toolArgumentJsonBytes", "toolResultBytes", "memoryToolMs")
            }
            phases[stage]["observedCosts"] = subtotals
            # A CLI request or acknowledgement does not establish provider delivery.
            phases[stage]["providerCalls"] = None if attempts else 0
    return {
        "attempts": len(group),
        "complete": sum(run.get("completed", False) for run in group.values()),
        "observedMainTurns": sum(run.get("turns", 0) for run in group.values()),
        "phases": phases,
        "localCaptureCpuUs": sum(
            run.get("localMemoryCpuUs", 0) for run in group.values()
        ),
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
        if r.get("kind") in ("turn", "probe") and r.get("sourceId") in common:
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


def _natural_event(row, capture, completed):
    start, end = capture.get("startedEpochMs"), capture.get("completedEpochMs")
    duration = capture.get("ms")
    if duration is None and start is not None and end is not None and end >= start:
        duration = end - start
    return {
        "turn": row["n"], "sourceId": row.get("sourceId"), "nativeThread": row.get("nativeThread"),
        "turnId": row.get("turnId"), "eventId": capture["item"], "turnCompleted": completed,
        "startedEpochMs": start, "completedEpochMs": end, "durationMs": duration,
    }


def _natural_event_intervals(events):
    # Each operator turn precedes the next one. Within a turn the notifications
    # arrive in completion order, which may differ from the order of starts.
    groups = {}
    for event in events:
        groups.setdefault(event["turn"], []).append(event)
    result = []
    previous = None
    previous_order_known = True
    for turn in sorted(groups, key=lambda n: (n is None, n)):
        group = groups[turn]
        starts_known = all(e["startedEpochMs"] is not None for e in group)
        order_known = turn is not None and (len(group) == 1 or starts_known)
        # Preserve the capture slots of untimed events, but display the timed
        # subset by start. No predecessor identity is asserted in such a group.
        timed = iter(sorted((e for e in group if e["startedEpochMs"] is not None),
                            key=lambda e: e["startedEpochMs"]))
        group = [next(timed) if e["startedEpochMs"] is not None else e for e in group]
        for index, event in enumerate(group):
            event["startOrderKnownWithinTurn"] = order_known
            event["previousMainEventId"] = None
            event["turnsSincePriorEvent"] = None
            event["msBetweenStarts"] = None
            if previous and order_known and None not in groups:
                # Even if the previous turn contained an ambiguous ordering,
                # its ordinal is known. Its last event's identity may be unknown.
                event["turnsSincePriorEvent"] = turn - previous["turn"]
                if index or previous_order_known:
                    event["previousMainEventId"] = previous["eventId"]
                    now, then = event["startedEpochMs"], previous["startedEpochMs"]
                    if now is not None and then is not None and now >= then:
                        event["msBetweenStarts"] = now - then
            result.append(event)
            previous = event
        previous_order_known = order_known
    return result


def _following_main_answers(main, incomplete, replacements):
    """Prove the next provider answer using contiguous main turns on a single native session."""
    rows = list(main)
    for call in incomplete:
        if call.get("method") == "turn/start" and not str(call.get("sourceId") or "").startswith("probe-"):
            rows.append(call)
    by_turn = {}
    for row in rows:
        n = row.get("n")
        if n is None:
            return {}
        by_turn.setdefault(n, []).append(row)
    switches = {r.get("n") for r in replacements if not r.get("probe")}
    if None in switches:
        return {}
    following = {}
    next_n = next_thread = next_answer = None
    for n in sorted(by_turn, reverse=True):
        records = by_turn[n]
        row = records[0]
        thread = row.get("nativeThread") if len(records) == 1 else None
        if thread and next_n == n + 1 and next_n not in switches and next_thread == thread:
            following[n] = next_answer
        text = row.get("modelReply")
        if thread and row.get("turnId") and row.get("providerCalled", True) and isinstance(text, str) and text.strip():
            next_answer = {"sourceId": row["sourceId"], "turnId": row["turnId"],
                           "nativeThread": thread, "sameTurnItemId": None}
        elif row.get("reconciledWithoutProviderAnswer") or row.get("providerCalled") is False or text == "":
            next_answer = following.get(n)
        else:
            next_answer = None
        next_n, next_thread = n, thread
    return following


def natural_cycles(main, probes, incomplete=(), replacements=()):
    """Report main-trajectory intervals and the separate rate for completed operator turns."""
    def identity(row, capture):
        return row.get("n"), row.get("nativeThread"), row.get("turnId"), capture["item"]

    main_events = []
    counted = set()
    following = _following_main_answers(main, incomplete, replacements)
    for row in main:
        for capture in row.get("nativeCompactions", []):
            key = identity(row, capture)
            if key in counted:
                continue
            counted.add(key)
            event = _natural_event(row, capture, True)
            answer = None
            if "firstAnswerItemId" in capture:
                answer_item = capture["firstAnswerItemId"]
                if answer_item:
                    answer = {"sourceId": row["sourceId"], "turnId": row.get("turnId"),
                              "nativeThread": row.get("nativeThread"), "sameTurnItemId": answer_item}
                else:
                    answer = following.get(row["n"])
            event["firstSubsequentProviderAnswer"] = answer
            main_events.append(event)

    fork_keys = {identity(r, c) for r in probes for c in r.get("nativeCompactions", [])}
    completed_forks = len(fork_keys)
    lost_fork = []
    for row in incomplete:
        if row.get("method") != "turn/start" or not row.get("sourceId"):
            continue
        is_fork = row["sourceId"].startswith("probe-")
        seen = fork_keys if is_fork else counted
        for capture in row.get("nativeCompactions", []):
            key = identity(row, capture)
            if key in seen:
                continue
            seen.add(key)
            event = _natural_event(row, capture, False)
            event["firstSubsequentProviderAnswer"] = (
                following.get(row["n"]) if not is_fork and row.get("reconciledWithoutProviderAnswer") else None
            )
            (lost_fork if is_fork else main_events).append(event)

    trajectory = _natural_event_intervals(main_events)
    completed = [e for e in trajectory if e["turnCompleted"]]
    return {
        "observedMainTurns": len(main),
        "confirmedMainEvents": len(completed),
        "eventsPer100ObservedMainTurns": 100 * len(completed) / len(main) if main else None,
        "independentForkEvents": completed_forks,
        "incompleteMainTurnEvents": [e for e in trajectory if not e["turnCompleted"]],
        "incompleteForkEvents": lost_fork,
        "allConfirmedMainTrajectoryEvents": len(trajectory),
        "mainTrajectoryEvents": trajectory,
        "events": completed,
    }
