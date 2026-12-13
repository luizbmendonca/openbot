"""Report the formal Electron measurements and the optional profile-growth experiment."""

import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
import re


def distribution(values):
    values = sorted(values)
    return (
        {
            key: values[math.ceil(frac * len(values)) - 1]
            for key, frac in [("p50", 0.5), ("p95", 0.95), ("max", 1)]
        }
        if values
        else None
    )


def logical(row, field, phases=("edit", "lookup")):
    return sum(
        row["sql"][phase][domain][field]
        for phase in phases
        for domain in ("memory", "host")
    )


def physical(row, field, phases=("edit", "lookup")):
    return sum(row["diskIO"][phase][field] for phase in phases)


def uses_expected_limit(row):
    amount = "7300" if row["edited"] else "6500"
    return amount in re.sub(r"[.,](?=\d{3}\b)", "", (row["publicAnswer"] or ""))


def summarize(key, records):
    arm, count, warm, edited = key
    assert {r["rep"] for r in records} == {1, 2, 3} and len(records) == 3
    scan_plans = sorted({s["sql"] for r in records for s in r.get("scanPlans", [])})

    def measure(operation):
        return distribution(operation(r) for r in records)

    result = {
        "strategy": arm,
        "records": count,
        "corpusBytes": records[0]["corpusBytes"],
        "n": len(records),
        "warm": warm,
        "edited": edited,
        "editMs": measure(lambda r: r["editMs"]),
        "resumeMs": measure(lambda r: r["lookupMs"]),
        "rssPeakKiB": measure(lambda r: r["rssPeakKiB"]),
        "readRecords": measure(lambda r: logical(r, "rowsRead")),
        "logicalReadBytes": measure(lambda r: logical(r, "readBytes")),
        "writtenRecords": measure(lambda r: logical(r, "rowsChanged")),
        "boundWriteBytes": measure(lambda r: logical(r, "boundWriteBytes")),
        "changedPageBytesOnEdit": measure(lambda r: r["mutation"]["bytesChanged"]),
        "kernelDiskReadBytes": measure(lambda r: physical(r, "bytesRead")),
        "kernelDiskWriteBytes": measure(lambda r: physical(r, "bytesWritten")),
        "providerRequestBytes": measure(
            lambda r: sum(o["bytes"] for o in r["requests"])
        ),
        "scanPlanCount": len(scan_plans),
        "scanSQL": scan_plans,
        "usableResumptions": sum(map(uses_expected_limit, records)),
        "warmupRefusals": sum(bool(r.get("warmupError")) for r in records),
        "editRefusals": sum(bool(r.get("editError")) for r in records),
        "resumeRefusals": sum(bool(r.get("resumeError")) for r in records),
        "acknowledgedEditMs": distribution(
            r["editMs"] for r in records if edited and not r.get("editError")
        ),
        "reasons": sorted(
            {
                r[field]
                for r in records
                for field in ("warmupError", "editError", "resumeError")
                if r.get(field)
            }
        ),
        "usableResumeMs": distribution(
            r["lookupMs"] for r in records if uses_expected_limit(r)
        ),
    }
    result["logicalByPhase"] = {}
    for phase in ("edit", "source", "lookup"):
        sampled = [r for r in records if phase in r["sql"]]
        if sampled:
            result["logicalByPhase"][phase] = {
                domain: {
                    field: distribution(r["sql"][phase][domain][field] for r in sampled)
                    for field in (
                        "rowsRead",
                        "readBytes",
                        "rowsChanged",
                        "boundWriteBytes",
                    )
                }
                for domain in ("memory", "host")
            }
    if records[0].get("cpu"):
        for phase in ("edit", "lookup"):
            result[phase + "MainCpuUs"] = measure(
                lambda r: sum(r["cpu"][phase].values())
            )
    if records[0].get("sourceId") is not None or any(
        r.get("sourceUnavailable") for r in records
    ):
        opened = [r for r in records if r.get("sourceId") is not None]
        assert all(r["sourceId"] == "fonte-teto" for r in opened)

        def source_stat(value):
            return distribution(value(r) for r in opened)

        result.update(
            {
                "openedSources": len(opened),
                "sourceUnavailable": len(records) - len(opened),
                "sourceOpenMs": source_stat(lambda r: r["sourceOpenMs"]),
                "sourceMainCpuUs": source_stat(
                    lambda r: sum(r["cpu"]["source"].values())
                ),
                "sourceLogicalReadBytes": source_stat(
                    lambda r: logical(r, "readBytes", ["source"])
                ),
                "sourceBoundWriteBytes": source_stat(
                    lambda r: logical(r, "boundWriteBytes", ["source"])
                ),
                "sourceKernelReadBytes": source_stat(
                    lambda r: physical(r, "bytesRead", ["source"])
                ),
                "sourceKernelWriteBytes": source_stat(
                    lambda r: physical(r, "bytesWritten", ["source"])
                ),
            }
        )
    result["passes"] = {
        "edit": result["editRefusals"] == 0 and result["editMs"]["p95"] <= 2000,
        "resume": result["resumeRefusals"] == 0 and result["resumeMs"]["p95"] <= 5000,
        "rss": result["rssPeakKiB"]["max"] <= 900 * 1024,
        "read": result["logicalReadBytes"]["max"] <= 128 * 1024,
        "changedPages": result["changedPageBytesOnEdit"]["max"] <= 128 * 1024,
    }
    return result


def survey(path, dest, audit_name, expected_groups):
    raw = json.loads(path.read_bytes())
    if raw["smoke"]:
        raise ValueError("Smoke measurements cannot replace the full sample")
    groups = defaultdict(list)
    for row in raw["measurements"]:
        assert row["corpusBytes"] == 128 * row["n"] + len(
            "Projeto Arara: o teto aprovado é de R$ 6500.".encode()
        )
        groups[row["strategy"], row["n"], row["warm"], row["edited"]].append(row)
    assert set(groups) == expected_groups
    stats = {k: summarize(k, v) for k, v in sorted(groups.items())}
    audit = dest / audit_name
    audit.write_bytes(gzip.compress(path.read_bytes(), mtime=0))
    report = {k: v for k, v in raw.items() if k != "measurements"}
    report.update(
        groups=list(stats.values()),
        observations=len(raw["measurements"]),
        rawSha256=hashlib.sha256(audit.read_bytes()).hexdigest(),
    )
    return stats, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--supplementary", type=Path)
    args = parser.parse_args()
    arms = ["native", "openbot", "siesta"]
    expected = {
        (arm, n, warm, edited)
        for arm in arms
        for n in (20, 500)
        for warm in (False, True)
        for edited in (False, True)
    }
    stats, report = survey(
        args.source, args.destination, "G04-ESCALA-CHAMADAS.json.gz", expected
    )
    paired = []
    for arm in arms:
        for warm in (False, True):
            row = stats[arm, 500, warm, True]
            small = stats[arm, 20, warm, True]
            control = stats[arm, 500, warm, False]
            paired.append(
                {
                    "strategy": arm,
                    "warm": warm,
                    "largeMinusSmallReadBytes": row["logicalReadBytes"]["p95"]
                    - small["logicalReadBytes"]["p95"],
                    "largeEditMinusControlReadBytes": row["logicalReadBytes"]["p95"]
                    - control["logicalReadBytes"]["p95"],
                    "largeMinusSmallResumeP95Ms": row["resumeMs"]["p95"]
                    - small["resumeMs"]["p95"],
                    "largeEditMinusControlResumeP95Ms": row["resumeMs"]["p95"]
                    - control["resumeMs"]["p95"],
                }
            )
    report["paired"] = paired
    if args.supplementary:
        expected = {
            (arm, n, False, True) for arm in arms for n in [0, 10, 100, 500, 1000]
        }
        extra, extra_report = survey(
            args.supplementary,
            args.destination,
            "G04-ESCALA-ADICIONAL.json.gz",
            expected,
        )
        assert report["revision"] == extra_report["revision"]
        ratios = []
        metrics = [
            "editMs",
            "sourceOpenMs",
            "resumeMs",
            "rssPeakKiB",
            "editMainCpuUs",
            "lookupMainCpuUs",
            "readRecords",
            "logicalReadBytes",
            "changedPageBytesOnEdit",
            "providerRequestBytes",
        ]
        for arm in arms:
            for low, high in [(10, 100), (100, 1000)]:
                changes = {}
                for name in metrics:
                    a = (extra[arm, low, False, True][name] or {}).get("p95")
                    b = (extra[arm, high, False, True][name] or {}).get("p95")
                    changes[name] = {
                        "from": a,
                        "to": b,
                        "ratio": round(b / a, 3) if a and b is not None else None,
                    }
                ratios.append(
                    {
                        "strategy": arm,
                        "recordsFrom": low,
                        "recordsTo": high,
                        "p95Changes": changes,
                    }
                )
        extra_report["tenfold"] = ratios
        report["growth"] = extra_report
    (args.destination / "G04-ESCALA.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    )


if __name__ == "__main__":
    main()
