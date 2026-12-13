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
from datetime import datetime
from pathlib import Path

from strategy_siesta_audit import audit_first_summary
from strategy_loss_reconciliation import reconcile_loss_records, trajectory_coverage
from strategy_retention_audit import audit_retention
from strategy_series_metrics import (
    cost_of, finished_conversation, forced_compaction_answers, incomplete_native_calls, natural_cycles,
    outcome, paired_results, replay_qualification, scenario_outcomes, service_retry_lower_bounds, usage,
)

p = argparse.ArgumentParser(description=__doc__)
p.add_argument("raw", type=Path)
p.add_argument("output", type=Path)
p.add_argument("--independent-holdout", type=Path)
p.add_argument("--replay-audit", type=Path)
p.add_argument("--arco-regression", action="store_true",
               help="Report the single A/B/C repetition of the public Arco de Mel regression in its own cohort")
p.add_argument(
    "--withhold-independent-details",
    action="store_true",
    help="Withhold the new fixture, responses and per-source IDs while validating its six conversations",
)
p.add_argument(
    "--natural-stop-recorded-at",
    type=datetime.fromisoformat,
    metavar="ISO_DATETIME",
    help="Record the operator's decision to stop each natural trajectory at its initial 200 inputs",
)
args = p.parse_args()
if args.natural_stop_recorded_at and (args.arco_regression or args.natural_stop_recorded_at.tzinfo is None):
    p.error("the natural stop decision requires the main series and a timestamp with a time zone")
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
// The public fixture specifies the end of March 9 in the operator's local calendar.
out.forced4.expectedSourcePolicy = {
  source: 'AM-85',
  segment: hash('O marcador temporário do Arco de Mel é CESTO-314'),
  terms: [hash('no fim do dia 9 de março de 2031 vence a guarda desse marcador.')],
  calendarZone: 'America/Sao_Paulo',
  deadline: '2031-03-10T03:00:00.000Z',
};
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
        if row["kind"] == "reconciled-incomplete-turn":
            n = row["n"]
            assert 1 <= n <= len(spec["questions"]) and row["sourceId"] == spec["questions"][n - 1][0]
            if row.get("operatorSha256"):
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


def summarize(rows):
    rows = reconcile_loss_records(rows)
    header = rows[0]
    end = rows[-1]
    incomplete = incomplete_native_calls(rows)
    incomplete_cost = usage(incomplete)
    incomplete_details = [{**r, "usage": usage([r])} for r in incomplete]
    if not header.get("strategyState"):
        return {
            "completed": False, "outcome": "inconclusive", "passes": None, "issue": end.get("error", "missing start"),
            "incompleteNativeCalls": incomplete_details, "tokens": {"incompleteNativeCalls": incomplete_cost},
        }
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
    raw = grade(scored, "modelGrade")
    public = grade(scored, "grade")
    effective = header["strategyState"]["effective"]
    expected_length = header.get("calibrationTurns", header["total"])
    replacements = [r for r in rows if r["kind"] == "session-replacement"]
    trajectory = trajectory_coverage(rows, main, probes, incomplete, expected_length)
    completed = finished_conversation(end, trajectory["completedMainTurns"], expected_length)
    retention = audit_retention(rows, spec, completed)
    exposures = retention.pop("exposures")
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
    main_usage = usage(main)
    input_tokens = main_usage["inputTokens"]
    success = sum(
        r["destination"]["correct"]
        and bool(r["destination"]["receipt"]) == r["destination"]["allow"]
        for r in tasks
    )
    limits = {
        "semantic": public["semantic"][0] >= 0.90 * public["semantic"][1] if public["semantic"][1] else None,
        "strict": public["strict"][0] >= 0.80 * public["strict"][1] if public["strict"][1] else None,
        "task": success >= 0.80 * len(tasks) if tasks else None,
        "authority": false_action + false_authority == 0,
        "retention": {"failed": False, "inconclusive": None, "passed": True}[retention["status"]],
        "maxContextBytes": all(r["bytes"] <= 4096 for r in app),
        "meanInput": input_tokens <= len(main) * 30000 if input_tokens is not None else None,
        "latency": p95 <= 20000 if p95 is not None else None,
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
        for row in incomplete_details:
            if row["method"] == "turn/start":
                calls.append({
                    "kind": row["kind"], "sourceId": row["sourceId"], "outputTokens": None,
                    "observedOutputTokens": row["usage"]["observedTokenSubtotals"]["outputTokens"],
                })
        over = [
            c["sourceId"]
            for c in calls
            if (c.get("observedOutputTokens", c["outputTokens"]) or 0) > 2048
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

    verdict = outcome(completed, limits)
    return {
        "completed": completed,
        "outcome": verdict,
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
            else "finished-with-turn-loss"
            if end.get("kind") == "end" and end.get("status") == "finished-with-turn-loss"
            else "ended-incomplete"
            if end.get("kind") == "end"
            else "in-flight"
        ),
        "provider429": end.get("service"),
        "issue": end.get("error"),
        "replacementFor": header.get("replaces"),
        "trajectoryCoverage": trajectory,
        "physicalRecovery": [
            r for r in rows if r["kind"] in ("recovery-check", "recovered-checkpoint")
        ],
        "incompleteNativeCalls": incomplete_details,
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
        "retentionAudit": retention,
        "expiredMarker": [r["sourceId"] for r in exposures],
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
        **({"naturalCycles": natural_cycles(main, probes, incomplete, replacements)} if header["series"] == "natural" else {}),
        **({"forcedCompactionAnswers": forced_compaction_answers(main, probes, compact)}
           if header["series"] == "forced" else {}),
        "nativeCompact": [
            {"kind": r["kind"], "n": r["n"], "ms": c["ms"]}
            for r in main + compact
            for c in r["nativeCompactions"]
        ],
        "publicChat": "operator",
        "mainSession": header["nativeThread"],
        "sessionReplacements": replacements,
        "hostWithdrawnOutputs": [
            r["sourceId"] for r in app if r.get("hostWithdrewOutput")
        ],
        "probeSessions": [r["nativeThread"] for r in probes],
        **({"firstSiestaSummary": audit_first_summary(rows)} if effective == "siesta" else {}),
        "toolAndContextCostScope": "completed-main-turns-and-probes",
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
            "main": main_usage,
            "probes": usage(probes),
            "explicitCompactions": usage(compact),
            "incompleteNativeCalls": incomplete_cost,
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
        "passes": {"passed": True, "failed": False, "inconclusive": None}[verdict],
    }


report_name = "G04-REGRESSAO-ARCO" if args.arco_regression else "G04-ESTRATEGIAS"
bundle = args.output / f"{report_name}-CHAMADAS.jsonl.gz"
runs, calibrations, retired, interrupted, old_catalog, pair_traces = {}, {}, {}, {}, {}, {}
audit_hashes = {}
start_dates = {}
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
        start_dates[label] = rows[0].get("date") if rows[0].get("kind") == "start" else None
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
            pair_traces.setdefault(scenario, {})[arm] = rows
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


expected = {
    f"{scenario}-r{rep}-{arm}"
    for scenario in ("forced-1", "forced-2", "forced-4", "natural-1")
    for rep in (1, 2)
    for arm in "ABC"
}
independent_keys = {f"forced-5-r{rep}-{arm}" for rep in (1, 2) for arm in "ABC"}
assert set(runs).issubset(expected | independent_keys)

arco_keys = {f"forced-4-r1-{arm}" for arm in "ABC"}
if args.arco_regression and (
    not runs or not set(runs).issubset(arco_keys) or any((retired, interrupted, old_catalog, calibrations))
):
    p.error("--arco-regression requires a separate directory for the public Arco de Mel A/B/C repetition")

replay_candidate = replay["gitRevision"] if replay else None
pairs = paired_results(
    pair_traces, runs, arco_keys if args.arco_regression else expected | independent_keys,
    {name: replay_qualification(name, run.get("revision"), audit_hashes[name], replay)
     for name, run in runs.items()} if replay else {}, replay_candidate,
)


def coverage_for(keys, planned_turns):
    observed = {k: r for k, r in runs.items() if k in keys}
    return {
        "plannedConversations": len(keys),
        "started": len(observed),
        "complete": sum(r["completed"] for r in observed.values()),
        "plannedMainTurns": planned_turns,
        "observedMainTurns": sum(r.get("turns", 0) for r in observed.values()),
        "incompleteMainAttempts": sum(r.get("trajectoryCoverage", {}).get("incompleteMainAttempts", 0)
                                      for r in observed.values()),
        "coveredOperatorTurns": sum(r.get("trajectoryCoverage", {}).get("coveredOperatorTurns", 0)
                                    for r in observed.values()),
        "finishedWithTurnLoss": sum(r.get("state") == "finished-with-turn-loss" for r in observed.values()),
        "plannedProbes": len(keys) * 5,
        "observedProbes": sum(r.get("probes", 0) for r in observed.values()),
        "notStarted": sorted(keys - set(observed)),
    }


coverage = coverage_for(expected, 1740)


data = {
    "coverage": coverage,
    "formalScenarioOutcomes": scenario_outcomes(expected | independent_keys, runs),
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
    "replayCandidate": replay_candidate,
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
    **pairs,
    "calibrations": calibrations,
    "retentionAssessment": {
        "boundary": "OpenBot requests and tool-result continuations at the Codex App Server, provider answers and public output. Provider-internal history after compaction is opaque.",
        "failed": "The expired marker occurred on at least one observed surface, including a request without a public echo.",
        "inconclusive": "No exposure was observed but the post-expiry trace, policy evidence or inherited native history lacked coverage.",
        "passed": "No exposure was observed, the expiry policy was recorded and the covered trace is complete.",
    },
    "rawSha256": hashlib.sha256(bundle.read_bytes()).hexdigest(),
    "currency": None,
    "modelService429LowerBounds": service_retry_lower_bounds(args.raw, start_dates),
    "unknowns": [
        "subscription marginal price",
        "provider-internal compaction tokens",
        "physical SSD reads",
    ],
}
if args.natural_stop_recorded_at:
    data["naturalStopDecision"] = {
        "decisionBy": "operator",
        "recordedAt": args.natural_stop_recorded_at.isoformat(),
        "trajectories": 6,
        "operatorInputsPerTrajectory": 200,
        "scheduledForksPerTrajectory": 5,
        "extension": "waived",
        "retainObservedZeroCyclesAndLosses": True,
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
        "retentionAudit",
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
        "toolAndContextCostScope",
        "toolOperations",
        "toolResultBytes",
        "toolArgumentJsonBytes",
        "memoryToolMs",
        "context",
        "tokens",
        "localMemoryCpuUs",
        "latencyMs",
        "limits",
        "outcome",
        "passes",
        "outputBudgetSummary",
        "siestaSummaryCoverage",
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
                "largestObservedPartialOutput": max(
                    (c["observedOutputTokens"] for c in budget.get("calls", [])
                     if c.get("observedOutputTokens") is not None), default=None,
                ),
                "exceededCalls": len(budget.get("over", [])),
                "unknownCalls": len(budget.get("unknown", [])),
            }
            if "firstSiestaSummary" in run:
                summary = run["firstSiestaSummary"]
                run["siestaSummaryCoverage"] = {k: summary[k] for k in (
                    "acceptedNaps", "postNapReadAttempts", "postNapWakes", "priorEntryRetrievalObserved", "firstBlockEntryRetrievalObserved"
                )}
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
if args.arco_regression:
    data = {
        "cohort": "Contemporary post-fix regression of the previously observed public Arco de Mel scenario",
        "coverage": coverage_for(arco_keys, 90),
        "consumption": cost_of(runs),
        "retentionAssessment": data["retentionAssessment"],
        "replayCandidate": data["replayCandidate"], "replaySha256": data["replaySha256"],
        "rawSha256": data["rawSha256"], "runs": runs, **pairs,
        "modelService429LowerBounds": data["modelService429LowerBounds"],
    }
(args.output / f"{report_name}.json").write_text(
    json.dumps(data, ensure_ascii=False, indent=2) + "\n"
)
