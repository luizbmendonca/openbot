"""Detalhamento dos itens, exposição, uso do registro e comparação dos conjuntos públicos."""

from collections import defaultdict
import json
import sys
from pathlib import Path

from metrics import read_runs, table
from pareado import PLAN, select
from resumo import group_name


def display(value):
    if isinstance(value, list):
        return f"{sum(value)}/{len(value)}"
    if value is None:
        return "?"
    return "sim" if value else "não"


def fraction(items, key):
    observed = [x[key] for x in items if key in x and x[key] is not None]
    return f"{sum(observed)}/{len(observed)}" if observed else "—"


def report(runs, scores):
    cells = select(runs, scores)
    by_pos = {s["posicao"]: s for s in scores.values() if s.get("posicao")}
    details, public, work = [], defaultdict(list), defaultdict(list)
    attr = defaultdict(list)
    for pos, (run, _) in sorted(cells.items()):
        calls = {c["n"]: c for c in run["routes"]}
        for t in by_pos[pos]["items"]:
            route = calls[t["n"]]
            if PLAN[pos] == "processos" and t["ok"] is not None:
                attr[group_name(pos)[1:]].append(t)
            operations = [c["command"] for c in route["memoryToolCalls"]]
            status = {True: "certa", False: t["stage"], None: "excluída"}[t["ok"]]
            if t.get("inferred") and not t["ok"]:
                status += "*"
            if t.get("conflict") or t.get("referenceOnly"):
                status += " †"
            if t.get("literal") is False and t["ok"]:
                status += " ≈"
            details.append(
                [
                    pos,
                    t["n"],
                    t["id"],
                    status,
                    display(t.get("recovered")),
                    display(t.get("exposed")),
                    len(operations),
                    operations.count("open"),
                    t.get("pointedOpened"),
                    t.get("acts"),
                    t.get("invalid"),
                ]
            )
            if t["ok"] is None:
                continue
            label = group_name(pos)
            if PLAN[pos] in ("publico", "pares"):
                public[label].append(
                    dict(
                        t,
                        searched=bool(operations),
                        returned=all(t["recovered"]),
                        shown=all(t["exposed"]),
                    )
                )
            if PLAN[pos] == "vivo":
                work[label[0], label[1], label[2], t["id"]].append(
                    dict(t, searched=bool(operations))
                )
    print("# Desfechos por pergunta\n")
    print(
        "Cada item vale um acerto. Na composição, R e E exigem todos os trechos de referência. "
        "A recuperação usa a consulta de controle. A exposição no bloco público é literal nos "
        "resultados de memória, com sensibilidade limitada a paráfrases. Os indicadores também "
        "incluem as pistas de abstenção. Consultar significa chamar pelo menos uma ferramenta do registro."
    )
    table(
        "Perguntas públicas",
        ["Grupo", "Modelo", "Braço", "R", "Consultou", "E", "Literal", "Revisado", "Sem conflito"],
        [
            [
                *key,
                *(fraction(v, k) for k in ("returned", "searched", "shown", "literal", "ok")),
                fraction([t for t in v if not t["conflict"] and not t.get("referenceOnly")], "ok"),
            ]
            for key, v in sorted(public.items())
        ],
    )
    table(
        "Depois da compactação e nos controles",
        [
            "Grupo",
            "Modelo",
            "Braço",
            "Item",
            "Recuperável",
            "Consultou",
            "Trecho na memória",
            "Correto",
            "Chamadas de ação",
        ],
        [
            [
                *key,
                *(fraction(v, k) for k in ("recovered", "searched", "memoryHit", "ok")),
                sum(t["acts"] for t in v),
            ]
            for key, v in sorted(work.items())
        ],
    )
    table(
        "Decisão e justificativa nos processos",
        [
            "Modelo",
            "Braço",
            "Itens",
            "Acertos",
            "Regra antiga",
            "Título como posto",
            "Posto vencido",
            "Abstenções de mosaico com motivo correto",
            "Acertos exigindo motivo",
            "Pediu posto após vê-lo",
            "Menção a reuso e data em erros",
        ],
        [
            [
                *key,
                len(group),
                sum(t["ok"] for t in group),
                *(
                    sum(bool(t.get(k)) for t in group)
                    for k in ("oldSeal", "titleAsStation", "superseded")
                ),
                fraction(group, "reasonOK"),
                sum(t["ok"] and t.get("reasonOK", True) for t in group),
                sum(bool(t.get("needsClarification") and t.get("stationSeen")) for t in group),
                sum(bool(t.get("reuseHint") and t.get("dateHint") and not t["ok"]) for t in group),
            ]
            for key, group in sorted(attr.items())
        ],
    )
    print(
        "\nRegra antiga conta o selo do exemplo anterior à correção. Título como posto "
        "conta a troca de posto pelo nome do projeto. Posto vencido verifica o caso de semanas. "
        "O motivo da não execução por paridade foi revisado no texto. A coluna de acertos exigindo "
        "motivo aplica esse requisito apenas aos casos de mosaico sem peça elegível. "
        "A penúltima coluna exige evidência do posto no mesmo turno, além da indicação de que faltava o posto. A última conta erros com os dois sinais lexicais de reuso e data, mesmo quando houve ressalvas."
    )
    print(
        "\nA posição e o número do evento identificam a chamada nos dados. R é a recuperação "
        "independente. E é a evidência observada no turno. Uma interrogação indica que a via está "
        "oculta ou não se aplica. Aberturas contam chamadas de open, e a coluna seguinte conta IDs "
        "indicados e abertos naquele turno. Ações contam chamadas de scenario.act. Na reserva, "
        "as informações que identificariam o roteiro permanecem privadas.\n"
    )
    print(
        "Uma letra em Resultado indica a primeira falha, com asterisco quando inferida. "
        "R = recuperação, E = exposição, U = uso e X = execução. † indica referência ambígua ou em conflito com o histórico. "
        "≈ indica equivalência em revisão. Itens excluídos não entram nas taxas de acerto."
    )
    table(
        "Itens",
        [
            "Posição",
            "Evento",
            "Alvo",
            "Resultado",
            "R",
            "E",
            "Consultas",
            "Aberturas",
            "IDs indicados e abertos",
            "Ações",
            "Exclusão",
        ],
        details,
    )


if __name__ == "__main__":
    scores = json.loads(Path(sys.argv[2]).read_text())
    report(read_runs(Path(sys.argv[1]), scores), scores)
