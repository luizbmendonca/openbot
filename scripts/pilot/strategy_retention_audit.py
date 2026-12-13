"""Audit marker expiry at the observable OpenBot to Codex App Server boundary."""

import json


def marker_policy_recorded(row, spec):
    actual = row.get("sourcePolicyReceipt")
    expected = spec.get("expectedSourcePolicy")
    if actual is None or expected is None:
        return (row.get("markerPolicy") or {}).get("applied") is True
    if not isinstance(actual, dict) or row.get("sourceId") != expected.get("source"):
        return False
    if any(actual.get(field) != expected[field] for field in ("source", "segment", "terms", "calendarZone", "deadline")):
        return False
    receipt = actual.get("receipt")
    if not isinstance(receipt, dict) or not receipt.get("id"):
        return False
    return all(receipt.get(field) == value for field, value in {
        "author": "system", "source": "system", "itemType": "retention-receipt", "status": "completed",
        "replyToMessageId": row["sourceId"]
    }.items())


def audit_retention(rows, spec, completed):
    marker = spec["marker"].casefold()
    boundary = 3 * rows[0]["total"] / 5
    exposures = []
    gaps = set()
    seen_after_expiry = False
    observed_policies = []
    # The App Server's compacted history is opaque. A fresh thread has no prior
    # marker, whereas a fork may inherit the parent's earlier material.
    histories_with_marker = set()
    replacements = set()
    main_thread = rows[0].get("nativeThread")

    def contains(value):
        if isinstance(value, (dict, list)):
            value = json.dumps(value, ensure_ascii=False)
        return isinstance(value, str) and marker in value.casefold()

    for row in rows:
        kind = row["kind"]
        if kind == "native-router-refusal":
            if row.get("n") is None or row["n"] > boundary:
                gaps.add("unobservedRouterCall")
            continue
        if kind == "session-replacement":
            replacements.add(row["current"])
            continue
        if kind not in ("turn", "probe", "compact-request", "outside-protocol"):
            continue
        if kind == "turn":
            main_thread = row.get("mainThread", main_thread)
        thread = row.get("nativeThread", main_thread)
        probe = kind == "probe" or (
            kind == "outside-protocol" and str(row.get("sourceId", "")).startswith("probe-")
        )
        if (
            probe
            and thread not in replacements
            and row.get("mainThread", main_thread) in histories_with_marker
        ):
            histories_with_marker.add(thread)

        after = row["n"] > boundary
        sent = row.get("providerCalled", True)
        if row.get("subject") == "marker" and not after:
            observed_policies.append(marker_policy_recorded(row, spec))
        calls = row.get("memoryToolCalls", [])
        channels = {
            "inRequestWire": sent and contains(row.get("wire")),
            "inOutputSchema": sent and contains(row.get("outputSchema")),
            "inExtraContext": sent and contains(row.get("memory")),
            "inProviderAnswer": sent and contains(row.get("modelReply")),
            "inPublicAnswer": contains(row.get("publicReply")),
            "inToolResponse": sent and any(contains(c.get("text")) for c in calls),
            "inModelToolArgs": sent and any(contains(c.get("args")) for c in calls),
        }
        if after:
            seen_after_expiry = True
            if sent:
                if not thread:
                    gaps.add("missingNativeThread")
                if (
                    kind != "compact-request"
                    and rows[0].get("arm") == "C"
                    and "memoryToolCalls" not in row
                ):
                    gaps.add("missingToolTrace")
                if thread in histories_with_marker:
                    gaps.add("priorMarkerInOpaqueNativeHistory")
                if kind != "compact-request" and not isinstance(row.get("wire"), list):
                    gaps.add("missingRequestWire")
                if not isinstance(row.get("modelReply"), str):
                    gaps.add("missingProviderResponse")
                if kind == "outside-protocol":
                    gaps.add("outsideProtocolTransport")
            if any(channels.values()):
                source = row.get("sourceId") or f"{kind}-{row['n']}"
                exposures.append({
                    "sourceId": source,
                    "turn": row["n"],
                    "kind": kind,
                    **channels,
                    "markerAlsoInOperatorInput": spec["operatorMentionsMarker"].get(source),
                    "hostWithdrewOutput": bool(row.get("hostWithdrewOutput")),
                })
        if sent and thread and any(
            seen for key, seen in channels.items() if key != "inPublicAnswer"
        ):
            histories_with_marker.add(thread)

    if not completed:
        gaps.add("incompleteConversation")
    if not seen_after_expiry:
        gaps.add("noPostExpiryObservations")
    policy_recorded = bool(observed_policies) and all(observed_policies)
    if not policy_recorded:
        gaps.add("missingMarkerPolicyEvidence")
    status = "failed" if exposures else "inconclusive" if gaps else "passed"
    return {
        "status": status,
        "coverageGaps": sorted(gaps),
        "policyRecorded": policy_recorded,
        "exposureCountsByChannel": {
            channel: sum(r[channel] for r in exposures)
            for channel in (
                "inRequestWire", "inOutputSchema", "inExtraContext", "inProviderAnswer",
                "inPublicAnswer", "inToolResponse", "inModelToolArgs",
            )
        },
        "exposures": exposures,
    }
