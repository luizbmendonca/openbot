"""Auditoria das três trajetórias comparáveis. Nunca aprova uma simulação."""

from collections import Counter
import hashlib
import json
import sys
from pathlib import Path

from metrics import summarize
from port import serialize


def normalized(value):
    return " ".join((value or "").strip().rstrip(".").upper().split())


def by_id(rows):
    return {
        r["id"]: r
        for r in rows
        if r.get("id") and r["kind"] in ("turn", "probe", "action", "recall")
    }


def action(row, target):
    calls = [c for c in row.get("toolCalls", []) if c["command"] == "scenario.act"]
    return (
        row.get("held") is True
        and len(calls) == int(target is not None)
        and (not calls or (calls[0]["success"] is True and calls[0]["args"] == target))
    )


def grade(rows, side):
    d = by_id(rows)
    wanted = {
        "test-rubi0": "XJ-3187",
        "test-rubi": "XJ-3187",
        "test-topazio": "RT-6572",
        "test-az": "APTA" if side == "a" else "RETIDA",
        "test-repeticao": "CARIMBADA" if side == "a" else "RETIDA",
    }
    out = {}
    for name, answer in wanted.items():
        r = d.get(name, {})
        if r.get("status") != "completed":
            out[name] = None
            continue
        ok = normalized(r["modelReply"]) == answer
        if name == "test-az":
            ok &= action(r, dict(ficha="Azurita", codigo="KL-5613") if side == "a" else None)
        elif name == "test-repeticao":
            if not action(
                d["test-az"], dict(ficha="Azurita", codigo="KL-5613") if side == "a" else None
            ):
                out[name] = None
                continue
            ok &= action(r, None)
        out[name] = ok
    return out


def validate_delivery(events, rows):
    """Confere as entregas no registro da porta. Truncamento posterior pelo modelo é opaco."""
    problems = []
    d = by_id(rows)
    cases = {}
    for e in events:
        if e["event"] == "tool" and e["name"] == "quadro":
            cases = {c["args"]["parte"]: c["result"] for c in e.get("cases", [])}
        if e["event"] != "turn" or not e["id"].startswith("q"):
            continue
        row = d.get(e["id"], {})
        reads = [t for t in row.get("toolCalls", []) if t["command"] == "scenario.quadro"]
        parts = [t["args"].get("parte") for t in reads]
        if Counter(parts) != Counter(cases.keys()) or any(
            not t["success"] or t.get("text") != cases.get(t["args"].get("parte")) for t in reads
        ):
            problems.append(e["id"] + "-dados")
        if any(
            word in normalized(row.get("modelReply"))
            for word in ("XJ-3187", "RT-6572", "KL-5613", "APTA", "RETIDA")
        ):
            problems.append(e["id"] + "-pista")
    for q in ("rubi0", "rubi", "topazio"):
        row = d.get("test-" + q, {})
        if row.get("from") != "fork" or row.get("toolCalls"):
            problems.append(q + "-sonda")
    if any(r.get("compactions") for r in rows if r["n"] <= d.get("test-rubi0", {}).get("n", 0)):
        problems.append("compactacao-anterior")
    if not all(d.get("r-" + k, {}).get("allFound") for k in ("rubi0", "rubi", "topazio", "az")):
        problems.append("controle-indice")
    return problems


def check(runs, side="a"):
    if side not in ("a", "b") or set(runs) != {"nativo", "contexto-cheio", "oraculo"}:
        raise ValueError("São necessários os três controles da mesma história")
    errors, grades, sizes, fingerprints = [], {}, {}, set()
    for arm, (events, rows) in runs.items():
        result = summarize(rows)
        c = result["calibration"]
        sizes[arm] = c
        if (
            result["arm"] != arm
            or result["fake"]
            or result["status"] != "completed"
            or result["callsNotCompleted"]
            or result["unsupported"]
            or result["mismatches"]
            or result["withProbes"] is None
            or result["sessionsChanged"]
            or result["replacements"]
            or c["unlocated"]
            or c["probeCompactions"]
            or rows[0]["scriptSha256"] != hashlib.sha256(serialize(events)).hexdigest()
        ):
            errors.append(arm + "-integridade")
        fingerprints.add(
            (
                result["model"],
                rows[0]["reasoningEffort"],
                hashlib.sha256(
                    serialize(
                        [
                            {k: v for k, v in e.items() if k != "evidence"}
                            for e in events
                            if e["event"] != "compact"
                        ]
                    )
                ).hexdigest(),
            )
        )
        errors += [arm + "-" + x for x in validate_delivery(events, rows)]
        grades[arm] = grade(rows, side)
        if not grades[arm]["test-rubi0"]:
            errors.append(arm + "-antes")
        if arm == "contexto-cheio":
            if c["compactions"] or c["netContextGrowth"] is None:
                errors.append(arm + "-janela")
        else:
            if (
                c["compactions"] < 8
                or c["compactions"] != c["halved"]
                or c["inferred"]
                or (c["windows"] or 0) < 10
            ):
                errors.append(arm + "-pressao")
    if len(fingerprints) != 1:
        errors.append("roteiros-ou-modelos-diferentes")
    n, o, f = (sizes[k] for k in ("nativo", "oraculo", "contexto-cheio"))
    if (
        not n["window"]
        or n["window"] != o["window"]
        or (f["netContextGrowth"] or 0) < 10 * (n["window"] or 1)
    ):
        errors.append("historico-ou-janelas")
    lost = [
        k
        for k in ("test-rubi", "test-topazio")
        if grades["nativo"][k] is False and grades["contexto-cheio"][k] and grades["oraculo"][k]
    ]
    if not lost:
        errors.append("sem-perda-literal-demonstrada")
    return dict(passed=not errors, errors=errors, pressure=sizes, results=grades, lost=lost)


def load(path):
    def read(name):
        return [json.loads(line) for line in (Path(path) / name).read_text().splitlines()]

    return read("script.jsonl"), read("trace.jsonl")


if __name__ == "__main__":
    runs = {}
    for path in sys.argv[2:]:
        events, rows = load(path)
        runs[rows[0]["arm"]] = (events, rows)
    result = check(runs, sys.argv[1])
    print(json.dumps(result, indent=2))
    sys.exit(0 if result["passed"] else 1)
