"""Comparable token totals, paired replicates and acceptance of the memory pilot."""

TOKEN_METRICS = ("inputTokens", "cachedInputTokens", "cacheWriteInputTokens", "outputTokens")
PAIRS = (("A", "B"), ("A", "C"), ("B", "C"))
FORMAL_CATALOG = "isolated-local-memory-v4"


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


def compare_replicates(base, arm, baseline, rows, a, b, qualification, has_replay):
    first, second = baseline[0], rows[0]
    assert first["corpusSha256"] == second["corpusSha256"]
    same_setup = all(
        first.get(k) == second.get(k)
        for k in ("model", "cli", "effort", "config", "instructions", "sandbox", "approvalPolicy",
                  "fixtureSha256", "outputTokenBudgetPerTurn")
    ) and a["toolCatalog"] == b["toolCatalog"] and all(
        (run.get("initialInventory") or {}).get("mcpServers") == 0 for run in (a, b)
    )
    same_runtime = (
        all(qualification.values()) if has_replay else bool(a["revision"] and a["revision"] == b["revision"])
    )
    matched = same_setup and same_runtime and a["completed"] and b["completed"]
    formal = matched and a["toolCatalog"] == FORMAL_CATALOG
    diagnostic = matched and (base, arm) == ("A", "B") and a["toolCatalog"] == "isolated-local-memory-v3"
    common = {r["sourceId"]: r for r in baseline if r["kind"] in ("turn", "probe")}
    for r in rows:
        if r.get("sourceId") in common:
            assert common[r["sourceId"]]["operatorSha256"] == r["operatorSha256"]

    def delta(left, right):
        if not (formal or diagnostic) or left is None or right is None:
            return None
        return right - left

    def main_mean(run):
        total = run["tokens"]["main"]["inputTokens"]
        return total / run["turns"] if total is not None and run["turns"] else None

    return {
        "arm": arm, "comparedWith": base,
        "comparableCompletePair": formal, "diagnosticCompletePair": diagnostic,
        "sameModelConfig": same_setup, "candidateQualification": qualification,
        "bothComplete": a["completed"] and b["completed"],
        "mainCallsWithDifferentWireOrSchema": sum(
            (r["wireSha256"], r.get("outputSchema"))
            != (common[r["sourceId"]]["wireSha256"], common[r["sourceId"]].get("outputSchema"))
            for r in rows if r["kind"] == "turn" and r["sourceId"] in common
        ),
        "semanticCorrectDelta": delta(a["published"]["semantic"][0], b["published"]["semantic"][0]),
        "meanInputDelta": delta(main_mean(a), main_mean(b)),
        "probeInputDelta": delta(a["tokens"]["probes"]["inputTokens"], b["tokens"]["probes"]["inputTokens"]),
    }
