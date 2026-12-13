"""Run paired fresh conversational replicates. A JSONL file is an immutable individual attempt."""
import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("audit_directory", type=Path)
parser.add_argument("--strategies", default="ABC")
parser.add_argument("--scenarios", nargs="+", default=["forced-1","forced-2","natural-1","forced-4"])
parser.add_argument("--concurrency", type=int, default=1)
parser.add_argument("--holdout", type=Path)
args = parser.parse_args()
if not args.strategies or any(arm not in "ABC" for arm in args.strategies):
    parser.error("strategies are identified by A, B and C")
if "forced-4" in args.scenarios and not args.holdout:
    parser.error("the independent sealed corpus is required")
if not 1 <= args.concurrency <= 8:
    parser.error("concurrency must be between 1 and 8")
args.audit_directory.mkdir(parents=True, exist_ok=True)
orders = ["ABC","CBA","BCA","ACB","CAB","BAC"]
tasks = [(scenario, rep, arm) for i,scenario in enumerate(args.scenarios) for rep in [1,2]
         for arm in orders[(2*i+rep-1)%len(orders)] if arm in args.strategies]

def run(task):
    scenario, rep, arm = task
    series, variant = scenario.split("-")
    prefix = args.audit_directory/f"{scenario}-r{rep}-{arm}"
    audit = prefix.with_suffix(".jsonl")
    if audit.exists():
        try:
            last=json.loads(audit.read_text().splitlines()[-1])
        except (IndexError,ValueError):
            return False
        return last.get("kind")=="end" and last.get("status")=="completed"
    environ = dict(os.environ)
    if args.holdout:
        environ["OPENBOT_HOLDOUT_PATH"] = str(args.holdout.resolve())
    with prefix.with_suffix(".log").open("x") as log:
        code = subprocess.run(["node","scripts/pilot/native-memory-series.mjs","--strategies",
                               arm, series, variant, str(audit.resolve())],env=environ,
                              stdout=log, stderr=subprocess.STDOUT).returncode
    print(prefix.name,code,flush=True)
    return code == 0

with concurrent.futures.ThreadPoolExecutor(args.concurrency) as pool:
    outcomes=list(pool.map(run,tasks))
if not all(outcomes):
    raise SystemExit("One or more conversations ended incomplete; their receipts remain in the audit.")
