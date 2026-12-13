"""Reconcile append-only provider receipts before counting lost or continued turns."""

import json
from collections import Counter


LOSS_KINDS = {"incomplete-native-call", "reconciled-incomplete-turn"}


def _identity(row):
    key = (row.get("n"), row.get("nativeThread"), row.get("turnId"))
    return key if all(part is not None for part in key) else None


def _merge_items(observations, field):
    items = {}
    for row in observations:
        occurrences = Counter()
        for item in row.get(field, []):
            if field == "nativeCompactions":
                identity = item["item"]
            else:
                identity = (item.get("command"), json.dumps(item.get("args"), sort_keys=True))
            # Two identical tool commands in one trace remain two invocations.
            occurrences[identity] += 1
            key = (identity, occurrences[identity]) if field == "memoryToolCalls" else identity
            merged = items.setdefault(key, {})
            for name, value in item.items():
                if name not in merged or merged[name] is None:
                    merged[name] = value
    return list(items.values())


def reconcile_loss_records(rows):
    """One analysis row per physical turn. The raw audit retains every original receipt."""
    if not any(r["kind"] in LOSS_KINDS for r in rows):
        return rows
    groups = {}
    finals = {}
    for i, row in enumerate(rows):
        key = _identity(row)
        if row["kind"] in LOSS_KINDS:
            groups.setdefault(key if key else ("anonymous", i), []).append((i, row))
        elif key and row["kind"] in ("turn", "probe"):
            finals[key] = i

    result = list(rows)
    for key, indexed in groups.items():
        observations = [r for _, r in indexed]
        reconciled = any(r["kind"] == "reconciled-incomplete-turn" for r in observations)
        for i, row in indexed:
            result[i] = None
            if row["kind"] == "reconciled-incomplete-turn":
                # An older runner could log only the timeout. Link the adjacent
                # end receipt without also claiming an anonymous second call.
                for j in range(i - 1, -1, -1):
                    prior = rows[j]
                    if prior["kind"] == "end":
                        if prior.get("error") == "Timed out waiting for turn/start":
                            result[j] = {**prior, "identifiedIncompleteCall": True}
                        break
                    if prior["kind"] in ("turn", "probe", "compact-request", "outside-protocol"):
                        break
        if key in finals:
            # A provider may settle the same accepted turn after the caller
            # timed out. The old timeout is not another physical attempt.
            for i, _ in indexed:
                for j in range(i + 1, finals[key]):
                    following = rows[j]
                    if following["kind"] == "end":
                        if following.get("error") == "Timed out waiting for turn/start":
                            result[j] = {**following, "identifiedIncompleteCall": True}
                        break
                    if following["kind"] in ("turn", "probe", "compact-request", "outside-protocol"):
                        break
            # Keep observed transport surfaces even when the final trace supplies
            # the rubric, accounting and validated answer.
            final = rows[finals[key]]
            settled = {**final, "lossObservations": observations}
            if any(r.get("nativeCompactions") for r in observations):
                settled["nativeCompactions"] = _merge_items([final, *observations], "nativeCompactions")
            result[finals[key]] = settled
            continue
        merged = {}
        for row in observations:
            for name, value in row.items():
                if name not in merged or merged[name] in (None, "", []):
                    merged[name] = value
        merged.update(kind="incomplete-native-call", trace="reconciled" if reconciled else "partial")
        if reconciled:
            merged.setdefault("method", "turn/start")
        if any(r.get("acceptedByAppServer") is True for r in observations):
            merged["acceptedByAppServer"] = True
        for field in ("memoryToolCalls", "nativeCompactions"):
            if any(field in r for r in observations):
                merged[field] = _merge_items(observations, field)
        if len(observations) > 1:
            # Even observations with different partial payloads are auditable.
            merged["lossObservations"] = observations
        result[indexed[0][0]] = merged
    return [r for r in result if r is not None]


def trajectory_coverage(rows, main, probes, lost, expected_turns):
    valid = {r["n"] for r in main}
    expected = set(range(1, expected_turns + 1))
    main_losses = [
        r for r in lost if r.get("method") == "turn/start" and r.get("sourceId")
        and not r["sourceId"].startswith("probe-") and r.get("n") in expected
    ]
    # A rejected or unacknowledged request does not prove the operator input reached the App Server.
    accepted = {r["n"] for r in main_losses if r.get("acceptedByAppServer") is True}
    traversed = (valid | accepted) & expected
    resumes = [i for i, row in enumerate(rows) if row["kind"] == "resume-after-loss"]
    spans = []
    for i, stop in zip(resumes, resumes[1:] + [len(rows)]):
        receipt = rows[i]
        subsequent = rows[i + 1:stop]
        turns = [r["n"] for r in subsequent if r["kind"] == "turn"]
        spans.append({
            **{k: receipt[k] for k in ("n", "nextOperatorTurn", "operatorInputResent", "operationsReissued")
               if k in receipt},
            "firstCompletedTurn": min(turns, default=None), "lastCompletedTurn": max(turns, default=None),
            "completedMainTurns": len(turns),
            "completedProbes": sum(r["kind"] == "probe" for r in subsequent),
        })
    return {
        "plannedMainTurns": expected_turns, "completedMainTurns": len(valid & expected),
        "incompleteMainAttempts": len(main_losses), "lostMainTurns": sorted({r["n"] for r in main_losses} - valid),
        "coveredOperatorTurns": len(traversed), "uncoveredOperatorTurns": sorted(expected - traversed),
        "plannedProbes": 5 * expected_turns // rows[0]["total"],
        "completedProbes": len(probes), "continuations": spans,
    }
