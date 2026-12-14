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
    reached_expiry_boundary = False
    last_call_kind = None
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
        if kind == "end":
            if (
                reached_expiry_boundary and not row.get("identifiedIncompleteCall")
                and last_call_kind != "incomplete-native-call"
                and str(row.get("error", "")).startswith("Timed out waiting for turn/start")
            ):
                gaps.add("unobservedTimedOutCall")
            continue
        if kind == "native-router-refusal":
            if row.get("n") is None or row["n"] > boundary:
                gaps.add("unobservedRouterCall")
            continue
        if kind == "session-replacement":
            replacements.add(row["current"])
            continue
        incomplete = kind == "incomplete-native-call"
        if not incomplete and kind not in ("turn", "probe", "compact-request", "outside-protocol"):
            continue
        last_call_kind = kind
        n = row.get("n")
        if n is None:
            gaps.add("incompleteCallWithUnknownTurn")
        # Whole conversations advance monotonically, including forks at the current checkpoint.
        after = reached_expiry_boundary if n is None else n > boundary
        reached_expiry_boundary |= after
        compaction = kind == "compact-request" or (incomplete and row.get("method") == "thread/compact/start")
        if kind == "turn":
            main_thread = row.get("mainThread", main_thread)
        thread = row.get("nativeThread") if incomplete else row.get("nativeThread", main_thread)
        probe = kind == "probe" or (
            (kind == "outside-protocol" or incomplete) and not compaction
            and str(row.get("sourceId", "")).startswith("probe-")
        )
        if (
            probe
            and thread
            and thread not in replacements
            and row.get("mainThread", main_thread) in histories_with_marker
        ):
            histories_with_marker.add(thread)

        # A lost acknowledgment cannot establish that the prepared input reached the
        # App Server. Its tool calls and partial answers are independent observations.
        sent = row.get("acceptedByAppServer") is True if incomplete else row.get("providerCalled", True)
        reply = row.get("partialModelReply") if incomplete else row.get("modelReply")
        if row.get("subject") == "marker" and not after:
            observed_policies.append(marker_policy_recorded(row, spec))
        calls = row.get("memoryToolCalls", [])
        channels = {
            "inRequestWire": sent and contains(row.get("wire")),
            "inOutputSchema": sent and contains(row.get("outputSchema")),
            "inExtraContext": sent and contains(row.get("memory")),
            "inProviderAnswer": (incomplete or sent) and contains(reply),
            "inPublicAnswer": not incomplete and contains(row.get("publicReply")),
            "inToolResponse": (incomplete or sent) and any(contains(c.get("text")) for c in calls),
            "inModelToolArgs": (incomplete or sent) and any(contains(c.get("args")) for c in calls),
        }
        # The live and recovered captures of one physical attempt can expose
        # different portions. Count each channel at most once for that attempt.
        for obs in row.get("lossObservations", []):
            if obs.get("acceptedByAppServer") is True:
                for channel, field in (("inRequestWire", "wire"), ("inOutputSchema", "outputSchema"), ("inExtraContext", "memory")):
                    channels[channel] |= contains(obs.get(field))
            channels["inProviderAnswer"] |= contains(obs.get("partialModelReply"))
            for call in obs.get("memoryToolCalls", []):
                channels["inModelToolArgs"] |= contains(call.get("args"))
                channels["inToolResponse"] |= contains(call.get("text"))
        if after:
            observed_transport = sent or (incomplete and bool(reply or calls))
            if not incomplete or observed_transport:
                seen_after_expiry = True
            if incomplete:
                gaps.add("incompleteNativeCall")
                if not sent:
                    gaps.add("unconfirmedAppServerAcceptance")
            if observed_transport:
                if not thread:
                    gaps.add("missingNativeThread")
                if (
                    not compaction
                    and rows[0].get("arm") == "C"
                    and "memoryToolCalls" not in row
                ):
                    gaps.add("missingToolTrace")
                if thread in histories_with_marker:
                    gaps.add("priorMarkerInOpaqueNativeHistory")
                if not compaction and not isinstance(row.get("wire"), list):
                    gaps.add("missingRequestWire")
                if not isinstance(reply, str):
                    gaps.add("missingProviderResponse")
                if kind == "outside-protocol":
                    gaps.add("outsideProtocolTransport")
            if any(channels.values()):
                source = row.get("sourceId") or f"{kind}-{n if n is not None else 'unknown'}"
                exposures.append({
                    "sourceId": source,
                    "turn": n,
                    "kind": kind,
                    **({"acceptedByAppServer": row.get("acceptedByAppServer")} if incomplete else {}),
                    **channels,
                    "markerAlsoInOperatorInput": spec["operatorMentionsMarker"].get(source),
                    "hostWithdrewOutput": None if incomplete else bool(row.get("hostWithdrewOutput")),
                })
        if thread and any(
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
