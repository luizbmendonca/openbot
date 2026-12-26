"""Exporta medições do ensaio sem falas e reproduz o diagnóstico da porta."""

import argparse
from collections import Counter
import gzip
import json
from pathlib import Path
import re

from hints import sample
from metrics import summarize

# Omitir conteúdo é necessário mesmo em ensaio simulado. recall devolve texto do conjunto.
DROP = {
    "text",
    "modelReply",
    "args",
    "wireSha256",
    "runId",
    "message",
    "said",
    "keywords",
    "title",
    "group",
}
IDS = {"turnId", "nativeThread", "mainThread", "prior", "current"}
KNOWN = set(
    """
action compact-request context end jobs probe recall request repeat seed session-replacement start turn
upkeep busca busca-retomada completo completo-lembrancas contexto-cheio nativo oraculo claude codex
claude-haiku-4-5 gpt-5.6-luna off search America/Sao_Paulo scenario.act scenario.lote scenario.quadro
low completed open fork idle request changes full call no_call kill switch finished labels notes
done nothing corrected refused accepted
""".split()
)


def sanitized(rows):
    if not rows[0]["fake"] or rows[-1]["kind"] != "end" or rows[-1]["status"] != "completed":
        raise ValueError("Este exportador só recebe ensaios simulados completos")
    aliases = {}

    def clean(x, key=""):
        if key in IDS and x is not None:
            return aliases.setdefault(x, "local-" + str(1 + len(aliases)))
        if isinstance(x, list):
            return [clean(t, key) for t in x]
        if isinstance(x, dict):
            return {
                k: clean(v, k)
                for k, v in x.items()
                if k not in DROP and not (k == "labels" and x.get("kind") == "recall")
            }
        if isinstance(x, str) and x not in KNOWN:
            formats = {
                "id": "[a-z0-9-]{1,24}",
                "scriptSha256": "[0-9a-f]{64}",
                "clock": "[0-9T:Z.+-]{20,30}",
                "day": "[0-9-]{10}",
                "node": "[.0-9]+",
                "sqlite": "[.0-9]+",
                "cliVersion": "[.0-9]+",
            }
            if key not in formats or not re.fullmatch(formats[key], x):
                raise ValueError(f"Conferir novo campo de texto {key}")
        return x

    safe = clean(rows)
    if summarize(safe) != summarize(rows):
        raise ValueError("A sanitização alterou a contabilidade")
    return safe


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
            results.append(
                sum(
                    any(x["jobsPointed"] for x in r["exposed"])
                    for k, trial in runs.items()
                    if k.startswith("aviso-" + name + "-")
                    for r in trial
                    if r["kind"] == "turn" and r["id"] == case
                )
            )
        print(f"| {case} | {results[0]} / 2 | {results[1]} / 2 |")
    print("\n## Primeiro pedido de cada família\n")
    print("| Caso | No índice | Indicado antes da mensagem |")
    print("| --- | ---: | ---: |")
    for k, trial in runs.items():
        if k.startswith("job-") and k.endswith("-lembrancas"):
            r = next(t for t in trial if t.get("id") == "test-familia" and t["kind"] == "action")
            listed, pointed = [
                sum(len(x[field]) for x in r["exposed"]) for field in ("jobsListed", "jobsPointed")
            ]
            print(f"| {k.removesuffix('-completo-lembrancas')} | {listed} | {pointed} |")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--from-fakes", type=Path)
    a = parser.parse_args()
    if a.from_fakes:
        export(a.from_fakes, a.bundle)
    report(load(a.bundle))
