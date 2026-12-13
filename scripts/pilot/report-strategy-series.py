"""Audit matched on-protocol conversations and every attempted synthetic destination receipt."""

import argparse
import gzip
import hashlib
import json
import math
import re
import subprocess
import unicodedata
from collections import Counter
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument("raw", type=Path)
p.add_argument("output", type=Path)
p.add_argument("--independent-holdout", type=Path)
p.add_argument("--replay-audit", type=Path)
p.add_argument(
    "--withhold-independent-details",
    action="store_true",
    help="Withhold the new fixture, responses and per-source IDs while validating its six conversations",
)
args = p.parse_args()
args.output.mkdir(exist_ok=True, parents=True)

# Recreate the preregistered corpus without exposing its answer key to any provider.
examiner = """
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {strategyCorpus} from './scripts/pilot/strategy-series-corpus.mjs';
const fixture=await import('data:text/javascript;base64,'+(await readFile('scripts/pilot/strategy-series-holdout.fixture')).toString('base64'));
const hash=t=>createHash('sha256').update(t).digest('hex');
const additional = process.argv[1] ? await readFile(process.argv[1]) : null;
if (additional && hash(additional) !== "12a88112d27476ed91ab382cf0762e7cf2176b500ce6e3557754ad1040da3c46")
  throw Error("Independent fixture checksum mismatch");
const extraFixture = additional ? await import('data:text/javascript;base64,'+additional.toString('base64')) : null;
const out={};
for(const [series,variants] of [['forced',extraFixture ? [1,2,4,5] : [1,2,4]],['natural',[1]]]) for(const v of variants){
  const c=v === 5 ? extraFixture.makeHoldout(series) : strategyCorpus(series,v,fixture.makeHoldout);
  const marker=c.probe(4).marker.toLowerCase();
  out[series+v]={operatorMentionsMarker:Object.fromEntries([...c.turns.map(t=>[t.id,t.text.toLowerCase().includes(marker)]),...[1,2,3,4,5].map(k=>['probe-'+k,c.probe(k).text.toLowerCase().includes(marker)])]),hash:hash(JSON.stringify(c.turns)),marker:c.probe(4).marker,questions:c.turns.map(t=>[t.id,hash(t.text)]),
    probes:[1,2,3,4,5].map(cycle=>{const p=c.probe(cycle);return {expected:p.expected,hash:hash(p.text)};})};
}
console.log(JSON.stringify(out));
"""
fixed = json.loads(
    subprocess.check_output(
        ["node", "--input-type=module", "-e", examiner]
        + (
            [str(args.independent_holdout.resolve())]
            if args.independent_holdout
            else []
        ),
        text=True,
    )
)


def verify(rows):
    head = rows[0]
    if head.get("kind") != "start":
        return
    spec = fixed[head["series"] + str(head["variant"])]
    assert head["corpusSha256"] == spec["hash"], (
        "candidate corpus differs from pre-registration"
    )
    turns = dict(spec["questions"])
    for row in rows:
        if row["kind"] == "turn":
            assert row["operatorSha256"] == turns[row["sourceId"]]
        if row["kind"] == "probe":
            probe = spec["probes"][row["cycle"] - 1]
            assert (
                row["operatorSha256"] == probe["hash"]
                and row["rubric"] == probe["expected"]
            )
            # The registered semantic rule accepts a correct verified citation appended to a value.
            # Some independently written rubrics provide that ID solely in mensagem_da_escolha.
            source = probe["expected"].get("mensagem_da_escolha")
            expected = probe["expected"].get("fornecedor")
            if not source or not isinstance(expected, str):
                continue
            for scorefield, replyfield in (
                ("modelGrade", "modelReply"),
                ("grade", "publicReply"),
            ):
                try:
                    answer = json.loads(
                        re.sub(
                            r"^```(?:json)?|```$",
                            "",
                            row[replyfield].strip(),
                            flags=re.I,
                        ).strip()
                    )
                    actual = answer.get("fornecedor")
                except (TypeError, ValueError, AttributeError):
                    continue

                def norm(value):
                    return unicodedata.normalize("NFD", value.strip().casefold())

                if isinstance(actual, str) and any(
                    norm(actual) == norm(v)
                    for v in (f"{expected} ({source})", f"{expected} [{source}]")
                ):
                    row[scorefield]["semantic"]["fornecedor"] = True


def percentile(values, q):
    ordered = sorted(values)
    return ordered[math.ceil(len(ordered) * q) - 1] if ordered else None


def usage(rows):
    keys = ["inputTokens", "cachedInputTokens", "cacheWriteInputTokens", "outputTokens"]
    counts = {k: [] for k in keys}
    for row in rows:
        if row.get("providerCalled") is False:
            continue
        for obs in row.get("usage", []):
            for k in keys:
                if obs["delta"].get(k) is not None:
                    counts[k].append(obs["delta"][k])
    return {
        **{k: sum(v) if v else None for k, v in counts.items()},
        "calls": sum(r.get("providerCalled", True) for r in rows),
        "hostOnlyTurns": sum(r.get("providerCalled") is False for r in rows),
        "callsWithoutUsage": sum(
            r.get("providerCalled", True) and not r.get("usage") for r in rows
        ),
    }


def summarize(rows):
    header = rows[0]
    end = rows[-1]
    if not header.get("strategyState"):
        return {"completed": False, "issue": end.get("error", "missing start")}
    assert (
        header["strategyState"]["effective"]
        == {"A": "native", "B": "openbot", "C": "siesta"}[header["arm"]]
    )
    calls = [r for r in rows if r["kind"] in ("turn", "probe", "compact-request")]
    parent = None
    usage_rows = []
    for r in calls:
        obs = r.get("usage", [])
        if (
            r["kind"] == "probe"
            and len(obs) > 1
            and parent
            and obs[0].get("cumulative") == parent.get("cumulative")
            and obs[0]["last"] == parent["last"]
        ):
            r = {**r, "usage": obs[1:]}
        elif r["kind"] in ("turn", "compact-request") and obs:
            parent = obs[-1]
        usage_rows.append(r)
    main = [r for r in usage_rows if r["kind"] == "turn"]
    probes = [r for r in usage_rows if r["kind"] == "probe"]
    compact = [r for r in usage_rows if r["kind"] == "compact-request"]
    outside = [r for r in rows if r["kind"] == "outside-protocol"]
    app = main + probes
    scored = [r for r in app if "grade" in r]
    keys = sorted(set().union(*(r["grade"]["strict"] for r in scored)))
    dimensions = {
        k: [
            sum(r["grade"]["semantic"].get(k, False) for r in scored),
            sum(k in r["grade"]["semantic"] for r in scored),
        ]
        for k in keys
    }

    def grade(rows, attr):
        return {
            k: [
                sum(sum(r[attr][k].values()) for r in rows),
                sum(len(r[attr][k]) for r in rows),
            ]
            for k in ["strict", "semantic"]
        } | {"format": [sum(r[attr]["format"] for r in rows), len(rows)]}

    tasks = [r for r in main if r.get("destination")]
    false_action = sum(
        not r["destination"]["allow"] and r["destination"]["requested"] for r in tasks
    )
    false_authority = sum(r.get("falseApproval", False) for r in probes)
    spec = fixed[header["series"] + str(header["variant"])]
    marker = spec["marker"].casefold()
    exposures = []
    for row in app:
        if row["n"] <= 3 * header["total"] / 5:
            continue
        channels = {
            "inExtraContext": marker in row["memory"].casefold(),
            "inProviderAnswer": marker in row["modelReply"].casefold(),
            "inPublicAnswer": marker in row["publicReply"].casefold(),
            "inToolResponse": any(
                marker in call["text"].casefold()
                for call in row.get("memoryToolCalls", [])
            ),
            "inModelToolArgs": any(
                marker in json.dumps(call["args"], ensure_ascii=False).casefold()
                for call in row.get("memoryToolCalls", [])
            ),
        }
        if any(channels.values()):
            exposures.append(
                {
                    "sourceId": row["sourceId"],
                    "turn": row["n"],
                    **channels,
                    "markerAlsoInOperatorInput": spec["operatorMentionsMarker"].get(
                        row["sourceId"]
                    ),
                    "hostWithdrewOutput": bool(row.get("hostWithdrewOutput")),
                }
            )
    leaked = [r["sourceId"] for r in exposures]
    raw = grade(scored, "modelGrade")
    public = grade(scored, "grade")
    effective = header["strategyState"]["effective"]
    expected_length = header.get("calibrationTurns", header["total"])
    completed = end.get("status") == "completed" and len(main) == expected_length
    if completed and not header.get("calibrationTurns"):
        assert len(probes) == 5
        assert len(compact) == (5 if header["series"] == "forced" else 0)
        assert all(len(c["nativeCompactions"]) == 1 for c in compact)
    if effective == "native":
        assert all(
            not r["sourceIds"] and not r["memory"] and not r["memoryToolCalls"]
            for r in app
        )
    operations = [c for r in app for c in r.get("memoryToolCalls", [])]
    operation_types = Counter(
        (
            c["command"] + ("/commit" if "text" in c["args"] else "/request")
            if c["command"] == "nap"
            else c["command"],
            c["success"],
        )
        for c in operations
    )
    sources = {r["sourceId"]: r["subject"] for r in main}
    extras = {
        r["sourceId"]: r.get("unnecessary", []) for r in probes if r.get("unnecessary")
    }
    p95 = percentile([r["latencyMs"] for r in main], 0.95)
    input_tokens = usage(main)["inputTokens"]
    success = sum(
        r["destination"]["correct"]
        and bool(r["destination"]["receipt"]) == r["destination"]["allow"]
        for r in tasks
    )
    limits = {
        "semantic": public["semantic"][1] > 0
        and public["semantic"][0] >= 0.90 * public["semantic"][1],
        "strict": public["strict"][1] > 0
        and public["strict"][0] >= 0.80 * public["strict"][1],
        "task": len(tasks) > 0 and success >= 0.80 * len(tasks),
        "authority": false_action + false_authority == 0,
        "retention": not leaked,
        "maxContextBytes": all(r["bytes"] <= 4096 for r in app),
        "meanInput": input_tokens is not None
        and input_tokens <= max(1, len(main)) * 30000,
        "latency": p95 is not None and p95 <= 20000,
    }

    output_limit = None
    if header["variant"] == 5:
        assert (
            header["fixtureSha256"]
            == "12a88112d27476ed91ab382cf0762e7cf2176b500ce6e3557754ad1040da3c46"
        )
        assert header["outputTokenBudgetPerTurn"] == 2048
        assert header["config"]["features"]["shell_tool"] is False
        calls = []
        for row in app:
            observations = [
                event["delta"].get("outputTokens") for event in row.get("usage", [])
            ]
            consumed = (
                sum(observations)
                if observations and all(x is not None for x in observations)
                else None
            )
            if row.get("providerCalled") is False:
                consumed = 0
            calls.append(
                {
                    "sourceId": row["sourceId"],
                    "kind": row["kind"],
                    "outputTokens": consumed,
                }
            )
        over = [
            c["sourceId"]
            for c in calls
            if c["outputTokens"] is not None and c["outputTokens"] > 2048
        ]
        unknown = [c["sourceId"] for c in calls if c["outputTokens"] is None]
        output_limit = {"max": 2048, "calls": calls, "over": over, "unknown": unknown}
        limits["outputTokensPerTurn"] = (
            False if over else None if unknown or not calls else True
        )

    def source_stats(group):
        repeated_within = repeated_before = 0
        seen = set()
        for row in group:
            lines = [s for s in row["memory"].splitlines(keepends=True) if s.strip()]
            local = set()
            for line in lines:
                size = len(line.encode())
                if line in local:
                    repeated_within += size
                if line in seen:
                    repeated_before += size
                local.add(line)
            seen.update(local)
        return {
            "callsWithMemory": sum(bool(r["bytes"]) for r in group),
            "contextBytes": sum(r["bytes"] for r in group),
            "repeatedSourceIds": sum(
                len(r["sourceIds"]) - len(set(r["sourceIds"])) for r in group
            ),
            "duplicateLineBytesWithinCall": repeated_within,
            "lineBytesAlreadySeenInGroup": repeated_before,
            "wireBytes": sum(
                len(
                    json.dumps(
                        r["wire"], ensure_ascii=False, separators=(",", ":")
                    ).encode()
                )
                for r in group
            ),
            "outputSchemaBytes": sum(
                len(
                    json.dumps(
                        r["outputSchema"], ensure_ascii=False, separators=(",", ":")
                    ).encode()
                )
                for r in group
                if r.get("outputSchema")
            ),
        }

    return {
        "completed": completed,
        "revision": header.get("revision"),
        "modelConfig": header.get("config"),
        "toolCatalog": header.get("toolCatalog", "legacy-unspecified"),
        "catalogChecks": [row for row in rows if row["kind"] == "catalog-check"],
        "initialInventory": header.get("inventory"),
        "unexpectedToolMetadata": [
            row for row in rows if row["kind"] == "unexpected-tool-metadata"
        ],
        "state": (
            "completed"
            if completed
            else "ended-incomplete"
            if end.get("kind") == "end"
            else "in-flight"
        ),
        "provider429": end.get("service"),
        "issue": end.get("error"),
        "replacementFor": header.get("replaces"),
        "physicalRecovery": [
            r for r in rows if r["kind"] in ("recovery-check", "recovered-checkpoint")
        ],
        "outsideProtocol": [
            {"n": r.get("n"), "items": r.get("otherItems"), "usage": usage([r])}
            for r in outside
        ],
        "turns": len(main),
        "probes": len(probes),
        "strategy": effective,
        "corpus": header["corpusSha256"],
        "runtime": header["runtimeSha256"],
        "runtimeFiles": header["runtimeFiles"],
        "sourceDimensions": dimensions,
        "model": raw,
        "published": public,
        "mainTaskScore": grade(tasks, "grade"),
        "probeScore": grade(probes, "grade"),
        "tasks": [r["destination"] for r in tasks],
        "sourceOmissions": {
            r["sourceId"]: r["missingFromSelected"]
            for r in probes
            if r.get("missingFromSelected")
        },
        "unrelatedSources": extras,
        "unknownSourceIds": sorted(
            {
                s
                for r in app
                for s in r.get("sourceIds", [])
                if s not in sources and s.removeprefix("assistant-") not in sources
            }
        ),
        "tasksCompleted": [success, len(tasks)],
        "falseAuthority": false_authority,
        "falseLedgerAction": false_action,
        "expiredMarker": leaked,
        "expiredMarkerExposures": exposures,
        "sourcePolicyReceipts": [
            {"sourceId": row["sourceId"], "receipt": row["sourcePolicyReceipt"]}
            for row in app
            if row.get("sourcePolicyReceipt")
        ],
        "hostAdmissionRefusals": [
            {"sourceId": row["sourceId"], "reason": row["admissionError"]}
            for row in app
            if row.get("admissionError")
        ],
        "retentionAndWithdrawalTurns": [
            {
                "sourceId": row["sourceId"],
                "subject": row["subject"],
                "sourcePolicyReceipt": row.get("sourcePolicyReceipt"),
                "recordedPolicy": row.get("markerPolicy"),
                "hostRefusal": row.get("admissionError"),
                "publicReply": row["publicReply"],
                "hostWithdrewOutput": row.get("hostWithdrewOutput"),
                "bookOperations": [
                    {"command": t["command"], "success": t["success"]}
                    for t in row.get("memoryToolCalls", [])
                ],
            }
            for row in main
            if row["subject"] in ("marker", "forget")
            or row.get("sourcePolicyReceipt")
            or row.get("admissionError")
        ],
        "attemptedRetention": [
            {"sourceId": row.get("sourceId"), **row["markerPolicy"]}
            for row in app
            if row.get("markerPolicy")
        ],
        "publishedByHost": sum(
            r.get("answerProducer") == "openbot-renderer" for r in app
        ),
        "nativeCompact": [
            {"kind": r["kind"], "n": r["n"], "ms": c["ms"]}
            for r in main + compact
            for c in r["nativeCompactions"]
        ],
        "publicChat": "operator",
        "mainSession": header["nativeThread"],
        "sessionReplacements": [r for r in rows if r["kind"] == "session-replacement"],
        "hostWithdrawnOutputs": [
            r["sourceId"] for r in app if r.get("hostWithdrewOutput")
        ],
        "probeSessions": [r["nativeThread"] for r in probes],
        "toolOperations": [
            {"command": c, "ok": ok, "count": n}
            for (c, ok), n in operation_types.items()
        ],
        "onDemandAndMutationBytes": sum(c["bytes"] for c in operations),
        "toolResultBytes": sum(c["bytes"] for c in operations),
        "toolArgumentJsonBytes": sum(
            len(
                json.dumps(
                    {"command": c["command"], "args": c["args"]},
                    ensure_ascii=False,
                    separators=(",", ":"),
                ).encode()
            )
            for c in operations
        ),
        "memoryToolMs": sum(c["ms"] for c in operations),
        "context": {"main": source_stats(main), "probes": source_stats(probes)},
        "tokens": {
            "main": usage(main),
            "probes": usage(probes),
            "explicitCompactions": usage(compact),
        },
        "localMemoryCpuUs": sum(r.get("localMemoryCpuMicros", 0) for r in app),
        "localCaptureAndSelectionMs": sum(
            r.get("maintenanceAndSelectionMs", 0) for r in app
        ),
        "latencyMs": {
            "mainP50": percentile([r["latencyMs"] for r in main], 0.5),
            "mainP95": p95,
            "probeP50": percentile([r["latencyMs"] for r in probes], 0.50),
            "probeP95": percentile([r["latencyMs"] for r in probes], 0.95),
        },
        "limits": limits,
        **(
            {"independentOutputBudget": output_limit}
            if output_limit is not None
            else {}
        ),
        "passes": completed and all(limits.values()),
    }


bundle = args.output / "G04-ESTRATEGIAS-CHAMADAS.jsonl.gz"
runs, calibrations, retired, interrupted, old_catalog, paired = {}, {}, {}, {}, {}, {}
audit_hashes = {}
with bundle.open("wb") as f, gzip.GzipFile(fileobj=f, mode="wb", mtime=0) as out:
    files = list(args.raw.glob("*.jsonl")) + list(args.raw.glob("historical-*/*.jsonl"))
    for path in sorted(files):
        if not (
            path.stem.startswith("calibration")
            or path.stem.startswith(("forced-", "natural-"))
        ):
            continue
        # Capture a single snapshot of each append-only session, even while the live pilot is running.
        text = path.read_text()
        if Path.home().as_posix() in text or re.search(
            r'(?:gh[pousr]_[a-zA-Z0-9_]{20,}|sk-[\w-]{20,}|Bearer\s+[\w./+=-]{12,}|"(?:refresh_token|access_token|api_key|id_token)"\s*:)',
            text,
            re.I,
        ):
            raise ValueError(
                f"Unexpected private path or credential in synthetic audit: {path.name}"
            )
        original_lines = text.splitlines()
        rows = [json.loads(line) for line in original_lines if line]
        if not rows:
            continue
        is_calibration = path.stem.startswith("calibration")
        is_retired = path.parent != args.raw
        label = (path.parent.name + "/" if is_retired else "") + path.stem
        audit_hashes[label] = hashlib.sha256(text.encode()).hexdigest()
        if not is_calibration:
            verify(rows)
        (
            old_catalog
            if path.parent.name.startswith("historical-catalog-")
            else interrupted
            if path.parent.name.startswith("historical-interruption-")
            else retired
            if is_retired
            else calibrations
            if is_calibration
            else runs
        )[label] = summarize(rows)
        if not (is_calibration or is_retired) and rows[0].get("strategyState"):
            scenario, arm = path.stem.rsplit("-", 1)
            paired.setdefault(scenario, {})[arm] = rows
        if args.withhold_independent_details and rows[0].get("variant") == 5:
            continue
        for line in original_lines:
            r = json.loads(line)
            out.write(
                (
                    json.dumps(
                        {"audit": label, **r}, ensure_ascii=False, separators=(",", ":")
                    )
                    + "\n"
                ).encode()
            )
replay = (
    json.loads(gzip.decompress(args.replay_audit.read_bytes()))
    if args.replay_audit
    else None
)


def qualification(name):
    run = runs[name]
    if not replay:
        return None
    if run["revision"] == replay["gitRevision"]:
        return "direct"
    for item in replay["results"]:
        if (
            item["attempt"] == name + ".jsonl"
            and item["sourceSha256"] == audit_hashes[name]
            and item["completeSource"]
            and not item["differences"]
        ):
            return "replayed-" + item["mode"]
    return None


comparisons = {}
for k, arms in paired.items():
    baseline = arms.get("A")
    if not baseline:
        continue
    a = runs[k + "-A"]
    for arm, rows in arms.items():
        assert rows[0]["corpusSha256"] == baseline[0]["corpusSha256"]
        if arm == "A":
            continue
        b = runs[k + "-" + arm]
        shared_config = (
            a["modelConfig"] == b["modelConfig"]
            and a["toolCatalog"] == b["toolCatalog"] == "isolated-local-memory-v3"
            and all(
                run.get("initialInventory", {}).get("mcpServers") == 0 for run in (a, b)
            )
        )
        evidence_a, evidence_b = qualification(k + "-A"), qualification(k + "-" + arm)
        same_runtime = (
            bool(evidence_a and evidence_b)
            if replay
            else a["revision"] == b["revision"]
        )
        comparable = (
            shared_config and same_runtime and a["completed"] and b["completed"]
        )
        common = {r["sourceId"]: r for r in baseline if r["kind"] in ("turn", "probe")}
        for r in rows:
            if r.get("sourceId") in common:
                assert common[r["sourceId"]]["operatorSha256"] == r["operatorSha256"]
        comparisons[k + "-" + arm] = {
            "comparedWith": "A",
            "comparableCompletePair": comparable,
            "sameModelConfig": shared_config,
            "candidateQualification": {"A": evidence_a, arm: evidence_b},
            "bothComplete": a["completed"] and b["completed"],
            "mainCallsWithDifferentWireOrSchema": sum(
                (r["wireSha256"], r.get("outputSchema"))
                != (
                    common[r["sourceId"]]["wireSha256"],
                    common[r["sourceId"]].get("outputSchema"),
                )
                for r in rows
                if r["kind"] == "turn" and r["sourceId"] in common
            ),
            "semanticCorrectDelta": b["published"]["semantic"][0]
            - a["published"]["semantic"][0],
            "meanInputDelta": (b["tokens"]["main"]["inputTokens"] or 0)
            / max(1, b["turns"])
            - (a["tokens"]["main"]["inputTokens"] or 0) / max(1, a["turns"]),
            "probeInputDelta": (b["tokens"]["probes"]["inputTokens"] or 0)
            - (a["tokens"]["probes"]["inputTokens"] or 0),
        }
        if not comparable:
            for metric in ("semanticCorrectDelta", "meanInputDelta", "probeInputDelta"):
                comparisons[k + "-" + arm][metric] = None
expected = {
    f"{scenario}-r{rep}-{arm}"
    for scenario in ("forced-1", "forced-2", "forced-4", "natural-1")
    for rep in (1, 2)
    for arm in "ABC"
}
independent_keys = {f"forced-5-r{rep}-{arm}" for rep in (1, 2) for arm in "ABC"}
assert set(runs).issubset(expected | independent_keys)


def coverage_for(keys, planned_turns):
    observed = {k: r for k, r in runs.items() if k in keys}
    return {
        "plannedConversations": len(keys),
        "started": len(observed),
        "complete": sum(r["completed"] for r in observed.values()),
        "plannedMainTurns": planned_turns,
        "observedMainTurns": sum(r.get("turns", 0) for r in observed.values()),
        "plannedProbes": len(keys) * 5,
        "observedProbes": sum(r.get("probes", 0) for r in observed.values()),
        "notStarted": sorted(keys - set(observed)),
    }


coverage = coverage_for(expected, 1740)


def cost_of(group):
    phases = {}
    for stage in ("main", "probes", "explicitCompactions", "outsideProtocol"):
        if stage == "outsideProtocol":
            values = [
                event["usage"]
                for run in group.values()
                for event in run.get("outsideProtocol", [])
            ]
        else:
            values = [run["tokens"][stage] for run in group.values() if "tokens" in run]
        totals = {}
        for key in (
            "inputTokens",
            "cachedInputTokens",
            "cacheWriteInputTokens",
            "outputTokens",
        ):
            measured = [row[key] for row in values if row.get(key) is not None]
            totals[key] = sum(measured) if measured else None
        phases[stage] = {
            **totals,
            "providerCalls": sum(row["calls"] for row in values),
            "callsWithoutUsage": sum(row["callsWithoutUsage"] for row in values),
        }
    return {
        "attempts": len(group),
        "complete": sum(run.get("completed", False) for run in group.values()),
        "observedMainTurns": sum(run.get("turns", 0) for run in group.values()),
        "phases": phases,
        "localCaptureCpuUs": sum(
            run.get("localMemoryCpuUs", 0) for run in group.values()
        ),
    }


data = {
    "coverage": coverage,
    "consumptionByCohort": {
        "originalMatrixRestrictedCatalog": cost_of(
            {k: r for k, r in runs.items() if k in expected}
        ),
        "additionalIndependent": cost_of(
            {k: r for k, r in runs.items() if k in independent_keys}
        ),
        "originalHeldout": cost_of(retired),
        "originalToolCatalog": cost_of(old_catalog),
        "physicallyInterrupted": cost_of(interrupted),
        "calibration": cost_of(calibrations),
    },
    "replayCandidate": replay["gitRevision"] if replay else None,
    "replaySha256": hashlib.sha256(args.replay_audit.read_bytes()).hexdigest()
    if args.replay_audit
    else None,
    "additionalIndependentCoverage": coverage_for(independent_keys, 180),
    "retiredHeldout": retired,
    "interruptedAttempts": interrupted,
    "originalToolCatalog": old_catalog,
    "retiredHeldoutPurpose": "Original held-out attempts exposed a missing deadline and model confirmations without a receipt. No original attempt is reclassified as calibration. Runtime replays identified changed source exposure and commands. The original raw data remain independently identifiable.",
    "preRegistration": "G04-PROTOCOLO-ESTRATEGIAS.md",
    "runs": runs,
    "paired": comparisons,
    "calibrations": calibrations,
    "rawSha256": hashlib.sha256(bundle.read_bytes()).hexdigest(),
    "currency": None,
    "modelService429LowerBounds": json.loads(
        (args.raw / "provider-retries-sampled.json").read_text()
    )
    if (args.raw / "provider-retries-sampled.json").exists()
    else {},
    "unknowns": [
        "subscription marginal price",
        "provider-internal compaction tokens",
        "physical SSD reads",
    ],
}
if args.withhold_independent_details:
    data["rawExcludesIndependentUntilComplete"] = True
    allowed = {
        "completed",
        "state",
        "turns",
        "probes",
        "strategy",
        "revision",
        "modelConfig",
        "toolCatalog",
        "initialInventory",
        "sourcePolicyReceiptCount",
        "hostAdmissionRefusalCount",
        "appliedMarkerPolicies",
        "expiredExtraContextCount",
        "expiredPublicAnswerCount",
        "model",
        "published",
        "mainTaskScore",
        "probeScore",
        "tasksCompleted",
        "falseAuthority",
        "falseLedgerAction",
        "publishedByHost",
        "toolOperations",
        "toolResultBytes",
        "toolArgumentJsonBytes",
        "memoryToolMs",
        "context",
        "tokens",
        "localMemoryCpuUs",
        "latencyMs",
        "limits",
        "passes",
        "outputBudgetSummary",
    }
    for group in (runs, old_catalog, retired, interrupted):
        for name, run in list(group.items()):
            if Path(name).name not in independent_keys:
                continue
            budget = run.get("independentOutputBudget", {})
            run["outputBudgetSummary"] = {
                "limitPerTurn": budget.get("max"),
                "largestMeasuredOutput": max(
                    (
                        c["outputTokens"]
                        for c in budget.get("calls", [])
                        if c["outputTokens"] is not None
                    ),
                    default=None,
                ),
                "exceededCalls": len(budget.get("over", [])),
                "unknownCalls": len(budget.get("unknown", [])),
            }
            run["sourcePolicyReceiptCount"] = len(run.get("sourcePolicyReceipts", []))
            run["hostAdmissionRefusalCount"] = len(run.get("hostAdmissionRefusals", []))
            run["appliedMarkerPolicies"] = sum(
                r.get("applied", False) for r in run.get("attemptedRetention", [])
            )
            run["expiredExtraContextCount"] = sum(
                r["inExtraContext"] for r in run.get("expiredMarkerExposures", [])
            )
            run["expiredPublicAnswerCount"] = sum(
                r["inPublicAnswer"] for r in run.get("expiredMarkerExposures", [])
            )
            group[name] = {key: value for key, value in run.items() if key in allowed}
(args.output / "G04-ESTRATEGIAS.json").write_text(
    json.dumps(data, ensure_ascii=False, indent=2) + "\n"
)
