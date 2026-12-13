"""Audit returned entries using the upstream Siesta wake, zoom, and recall line formats."""

import json
import re

# Markup before the note's text identifies the actual source. An ID in prose or a
# summary heading does not establish that the original note was individually opened.
ENTRY = re.compile(
    r"^#(\d+) (?:\d{4}-\d{2}-\d{2} )?\[(?:said|decided|verified|inferred|observed|unknown)\] \[#([^\]\n]+)\]",
    re.MULTILINE,
)
BLOCK = re.compile(r"(\d+)-(\d+)")


def entries(text):
    return {(int(note_id), source_id) for note_id, source_id in ENTRY.findall(text)}


def summary_receipt(call):
    if call.get("command") != "nap" or not call.get("success") or "text" not in call["args"]:
        return None
    try:
        receipt = json.loads(call["text"])
    except (ValueError, TypeError):
        return None
    if (not isinstance(receipt, dict) or receipt.get("saved") is not True
            or receipt.get("block") != call["args"].get("block")):
        return None
    return BLOCK.fullmatch(str(receipt.get("block", "")))


def audit_first_summary(rows):
    """Only a main-branch nap establishes the reference. Subsequent probes are labeled separately."""
    first = None
    earlier = set()
    commits = {"turn": 0, "probe": 0}
    retrieved = []
    reads = {"turn": 0, "probe": 0}
    wakes = {"summarizedBlock": 0, "individualEntryFromBlock": 0}
    for row in rows:
        phase = row.get("kind")
        incomplete = phase == "incomplete-native-call" and row.get("method") == "turn/start"
        if incomplete:
            phase = "probe" if str(row.get("sourceId") or "").startswith("probe-") else "turn"
        if phase not in ("turn", "probe") or row.get("providerCalled", True) is False:
            continue
        bucket = ("incompleteMain" if phase == "turn" else "incompleteFork") if incomplete else phase
        # This request precedes every tool invocation in the same turn.
        wake = row.get("memory", "").partition("\n## Memory\n")[2]
        observed = entries(wake)
        if first:
            if re.search(r"^#" + re.escape(first["block"]) + r" \[", wake, re.MULTILINE):
                wakes["summarizedBlock"] += 1
            if any(first["lo"] <= number <= first["hi"] for number, _ in observed):
                wakes["individualEntryFromBlock"] += 1
        elif phase == "turn":
            earlier.update(observed)
        for call in row.get("memoryToolCalls", []):
            block = summary_receipt(call)
            if block:
                commits[bucket] = commits.get(bucket, 0) + 1
                if first is None and phase == "turn":
                    first = {"turn": row["n"], "block": block[0],
                             "lo": int(block[1]), "hi": int(block[2])}
                    if incomplete:
                        first["onIncompleteTurn"] = True
                continue
            if first is None and phase == "turn" and call.get("command") == "note" and call.get("success"):
                try:
                    note = json.loads(call["text"])
                except (ValueError, TypeError):
                    note = None
                if (isinstance(note, dict) and note.get("saved") is True
                        and type(note.get("id")) is int and isinstance(note.get("sourceId"), str)
                        and note["sourceId"] == call["args"].get("sourceId")):
                    earlier.add((note["id"], note["sourceId"]))
            if call.get("command") not in ("recall", "zoom"):
                continue
            if first:
                reads[bucket] = reads.get(bucket, 0) + 1
            if not call.get("success"):
                continue
            returned = entries(call.get("text", ""))
            if first is None:
                if phase == "turn":
                    earlier.update(returned)
                continue
            # The actual committed block proves its leaf entries existed before
            # it. For entries outside it, require the same entry and source in an earlier trace.
            for number, source in sorted(returned):
                from_block = first["lo"] <= number <= first["hi"]
                if from_block or (number, source) in earlier:
                    retrieved.append({"kind": bucket, "turn": row["n"], "command": call["command"],
                                      "entry": number, "sourceId": source, "fromFirstBlock": from_block})
    return {
        "acceptedNaps": commits, "firstMainNap": first,
        "postNapReadAttempts": reads, "postNapWakes": wakes,
        "priorEntriesRetrieved": retrieved,
        "priorEntryRetrievalObserved": bool(retrieved) if first else None,
        "firstBlockEntryRetrievalObserved": any(r["fromFirstBlock"] for r in retrieved) if first else None,
    }
