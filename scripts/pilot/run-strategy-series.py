"""Run paired fresh conversational replicates. A JSONL file is an immutable individual attempt."""

import argparse
import concurrent.futures
import gzip
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("audit_directory", type=Path)
parser.add_argument("--strategies", default="ABC")
parser.add_argument(
    "--replay",
    type=Path,
    metavar="OUTPUT.json.gz",
    help="Recheck exact recorded exposures locally without opening a provider session",
)
parser.add_argument(
    "--scenarios", nargs="+", default=["forced-1", "forced-2", "natural-1", "forced-4"]
)
parser.add_argument("--concurrency", type=int, default=1)
parser.add_argument(
    "--repetitions", nargs="+", type=int, choices=(1,2), default=[1,2],
    help="Select recorded repetition numbers for a scoped regression or local replay",
)
parser.add_argument("--holdout", type=Path)
parser.add_argument("--independent-holdout", type=Path)
parser.add_argument(
    "--withhold-independent-details",
    action="store_true",
    help="In local replays publish counts of differences only for the additional independent conversations",
)
args = parser.parse_args()
if not args.strategies or any(arm not in "ABC" for arm in args.strategies):
    parser.error("strategies are identified by A, B and C")
if "forced-4" in args.scenarios and not args.holdout:
    parser.error("the independent sealed corpus is required")
if "forced-5" in args.scenarios and not args.independent_holdout:
    parser.error("pass the additional sealed independent corpus")
if not 1 <= args.concurrency <= 8:
    parser.error("concurrency must be between 1 and 8")
if args.replay:
    results = []
    with tempfile.TemporaryDirectory() as work:
        tmp = Path(work)
        attempts = list(args.audit_directory.glob("*.jsonl")) + list(
            args.audit_directory.glob("historical-*/*.jsonl")
        )
        for path in sorted(attempts):
            parts = path.stem.split("-")
            if (
                len(parts) != 4
                or "-".join(parts[:2]) not in args.scenarios
                or parts[2] not in {f"r{rep}" for rep in args.repetitions}
                or parts[3] not in args.strategies
            ):
                continue
            series, variant, _, arm = parts
            snapshot = path.read_bytes()
            if not snapshot or not snapshot.endswith(b"\n"):
                continue
            fixed = tmp / "input.jsonl"
            fixed.write_bytes(snapshot)
            env = dict(os.environ)
            fixture = args.independent_holdout if variant == "5" else args.holdout
            if fixture:
                env["OPENBOT_HOLDOUT_PATH"] = str(fixture.resolve())
            modes = ["exact", "rebind"] if arm == "C" else ["exact"]
            for mode in modes:
                dest = tmp / "result.jsonl"
                env["OPENBOT_REBIND_NAP"] = str(int(mode == "rebind"))
                subprocess.run(
                    [
                        "node",
                        "scripts/pilot/native-memory-series.mjs",
                        "--strategies",
                        arm,
                        series,
                        variant,
                        str(dest),
                        str(fixed),
                    ],
                    env=env,
                    check=True,
                )
                result = json.loads(dest.read_text())
                assert result["sourceSha256"] == hashlib.sha256(snapshot).hexdigest()
                if variant == "5" and args.withhold_independent_details:
                    result["differences"] = [
                        {"kind": d["kind"]} for d in result["differences"]
                    ]
                    result["expiredReinjectionCount"] = len(
                        result.pop("expiredReinjections")
                    )
                results.append(
                    {"attempt": str(path.relative_to(args.audit_directory)), **result}
                )
                dest.unlink()
    if not results:
        parser.error(
            "No measured attempt matched the specified strategies and scenarios"
        )
    args.replay.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(
        {
            "gitRevision": subprocess.check_output(
                ["git", "rev-parse", "HEAD"], text=True
            ).strip(),
            "results": results,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode()
    args.replay.write_bytes(gzip.compress(payload, mtime=0))
    raise SystemExit(0)

args.audit_directory.mkdir(parents=True, exist_ok=True)
orders = ["ABC", "CBA", "BCA", "ACB", "CAB", "BAC"]
tasks = [
    (scenario, rep, arm)
    for i, scenario in enumerate(args.scenarios)
    for rep in dict.fromkeys(args.repetitions)
    for arm in orders[(2 * i + rep - 1) % len(orders)]
    if arm in args.strategies
]


def run(task):
    scenario, rep, arm = task
    series, variant = scenario.split("-")
    prefix = args.audit_directory / f"{scenario}-r{rep}-{arm}"
    audit = prefix.with_suffix(".jsonl")
    if audit.exists():
        try:
            last = json.loads(audit.read_text().splitlines()[-1])
        except (IndexError, ValueError):
            return False
        return last.get("kind") == "end" and last.get("status") == "completed"
    environ = dict(os.environ)
    fixture = args.independent_holdout if variant == "5" else args.holdout
    if fixture:
        environ["OPENBOT_HOLDOUT_PATH"] = str(fixture.resolve())
    with prefix.with_suffix(".log").open("x") as log:
        code = subprocess.run(
            [
                "node",
                "scripts/pilot/native-memory-series.mjs",
                "--strategies",
                arm,
                series,
                variant,
                str(audit.resolve()),
            ],
            env=environ,
            stdout=log,
            stderr=subprocess.STDOUT,
        ).returncode
    print(prefix.name, code, flush=True)
    return code == 0


with concurrent.futures.ThreadPoolExecutor(args.concurrency) as pool:
    outcomes = list(pool.map(run, tasks))
if not all(outcomes):
    raise SystemExit(
        "One or more conversations ended incomplete; their receipts remain in the audit."
    )
