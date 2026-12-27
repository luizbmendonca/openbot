"""Exporta medições do ensaio sem falas e reproduz o diagnóstico da porta."""

import argparse
from collections import Counter
import gzip
import json
from pathlib import Path
import re

from hints import sample
from metrics import summarize, jobs_mode
from real_export import project_trace


def sanitized(rows):
    # Um ensaio também pode incluir falas públicas ou identificadores privados.
    if not rows or rows[-1]["kind"] != "end" or rows[-1]["status"] != "completed":
        raise ValueError("Este exportador só recebe ensaios simulados completos")
    return project_trace(rows, fake=True)


def export(raw, target):
    trials = {}
    for path in sorted(raw.glob("*/trace.jsonl")):
        name = path.parent.name
        if not re.fullmatch("[a-z0-9-]+", name):
            raise ValueError("Nome inesperado")
        rows = sanitized([json.loads(line) for line in path.read_text().splitlines()])
        trials[name] = rows
    with target.open("xb") as out:
        out.write(gzip.compress(json.dumps(trials, separators=(",", ":")).encode(), mtime=0))


def load(target):
    with gzip.open(target, "rt") as fp:
        return json.load(fp)


def report(runs):
    if not runs:
        raise ValueError("Sem ensaios")
    for name, rows in runs.items():
        m = summarize(rows)
        if not m["fake"] or m["status"] != "completed" or m["mismatches"] or m["callsNotCompleted"]:
            raise ValueError(f"Conferir {name}")
    print("# Ensaio da porta com provedores simulados\n")
    print(
        "As contagens abaixo descrevem o registro, a busca dirigida e o aviso do Bastion. "
        "As respostas e as compactações dos provedores são simuladas.\n"
    )
    print("| Grupo | Rodadas | Consultas de controle com todos os trechos / total |")
    print("| --- | ---: | ---: |")
    for group in ("quadros", "perda", "troca", "job", "lme", "beam", "aviso"):
        trials = [v for k, v in runs.items() if k.startswith(group + "-")]
        found = [r["allFound"] for trial in trials for r in trial if r["kind"] == "recall"]
        print(f"| {group} | {len(trials)} | {sum(found)} / {len(found)} |")
    counts = Counter(r["kind"] for trial in runs.values() for r in trial)
    print(
        f"\n**{len(runs)} rodadas.** {counts['recall']} consultas de controle, "
        f"{counts['probe']} sondas, {counts['action']} turnos de ação e "
        f"{counts['session-replacement']} eventos de sessão.\n"
    )
    print("## Mensagens que recebem o aviso de processo\n")
    print(
        "Uma lembrança plantada, sem mudança de trabalho entre mensagens. "
        "Cada coluna combina uma passagem em ordem direta e outra em ordem inversa. "
        "O numerador conta os turnos com pelo menos um item em `jobsPointed`.\n"
    )
    print("| Mensagem | Agente Íris | Agente Prisma |")
    print("| --- | ---: | ---: |")
    for case in [e["id"] for e in sample() if e["event"] == "turn"]:
        results = []
        for name in ("controle", "homonimo"):
            observed = [
                any(x["jobsPointed"] for x in r["exposed"])
                for k, trial in runs.items()
                if k.startswith("aviso-" + name + "-")
                for r in trial
                if r["kind"] == "turn" and r["id"] == case
            ]
            results.append(f"{sum(observed)} / {len(observed)}" if observed else "—")
        print(f"| {case} | {results[0]} | {results[1]} |")
    print("\n## Primeiro pedido de cada família\n")
    current = any("upkeepSettings" in rows[0] for rows in runs.values())
    if current:
        print("| Caso | Braço | IDs listados | Blocos que só contam | IDs indicados |")
        print("| --- | --- | ---: | ---: | ---: |")
    else:
        print("| Caso | No índice | Indicado antes da mensagem |")
        print("| --- | ---: | ---: |")
    for k, trial in runs.items():
        if not k.startswith("job-"):
            continue
        arm = trial[0]["arm"]
        if arm not in ("completo-lembrancas", "padrao", "padrao-sem-rotulos"):
            continue
        r = next(
            (t for t in trial if t.get("id") == "test-familia" and t["kind"] == "action"), None
        )
        if r is None:
            continue
        listed, pointed = [
            sum(len(x[field]) for x in r["exposed"]) for field in ("jobsListed", "jobsPointed")
        ]
        name = k.removesuffix("-" + arm)
        if current:
            counted = sum(jobs_mode(x) == "contagem" for x in r["exposed"])
            print(f"| {name} | {arm} | {listed} | {counted} | {pointed} |")
        else:
            print(f"| {name} | {listed} | {pointed} |")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--from-fakes", type=Path)
    a = parser.parse_args()
    if a.from_fakes:
        export(a.from_fakes, a.bundle)
    report(load(a.bundle))
