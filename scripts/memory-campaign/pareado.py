"""Compara posições da matriz sem consultar respostas ou gabaritos originais.

python3 pareado.py dados.json.gz notas.json
"""

import argparse
from collections import defaultdict
import json
from pathlib import Path

from matrix import ARMS, MODELS, names
from metrics import ratio, read_runs, table, total

# A calibração da história A também fornece os três controles da série.
PLAN = {key: block.removesuffix("-r2") for key, block in names()}
PLAN.update({f"l-{arm}-1-quadros-a": "vivo" for arm in "nof"})
# Série adicional após duas trajetórias de pressão insuficiente no Completo.
PLAN.update({f"a-{a}-1-espacado-{side}": "vivo" for a in "nbrcjo" for side in "ab"})
PLAN.update({f"a-{a}-1-revisao-{side}": "retomada" for a in "rc" for side in "ab"})
PLAN.update({f"a-{a}-1-importacao-{side}": "importacao" for a in "bc" for side in "ab"})
PLAN.update({f"l-{a}-1-espacado-a": "vivo" for a in "nc"})
MODEL = {"l": "Luna", "a": "Astra", "h": "Haiku"}
EDGES = {
    "importacao": ("bc",),
    "vivo": ("nb", "br", "rc", "cj", "nc", "nf", "no"),
    "publico": ("bc",),
    "pares": ("bc",),
    "processos": ("bc", "cj", "bj"),
    "retomada": ("br", "rc", "bc"),
    "reserva": ("nb", "bc", "nc"),
}
STORIES = {
    "Quadros": ("quadros-a", "quadros-b"),
    "Espaçado": ("espacado-a", "espacado-b"),
    "Importação": ("importacao-a", "importacao-b"),
    "Perda": ("perda-a", "perda-b"),
    "Revisão": ("revisao-a", "revisao-b"),
    "Troca": ("troca-a", "troca-b"),
    "Ficha": ("job-ficha-a", "job-ficha-b"),
    "Mosaico": ("job-mosaico-a", "job-mosaico-b"),
    "LongMemEval": ("lme-02", "lme-02-cf"),
    "BEAM": ("beam-06", "beam-06-cf"),
}


def label(block, slug):
    if block == "importacao":
        return "Importação"
    if slug.startswith("espacado-"):
        return "Espaçado"
    if slug.startswith("revisao-"):
        return "Revisão"
    if block == "retomada":
        return "Troca" if slug.startswith("troca-") else "Perda"
    if block == "publico":
        return "LongMemEval" if slug.startswith("lme-") else "BEAM"
    return {
        "pares": "Derivados",
        "processos": "Processos",
        "vivo": "Quadros",
        "reserva": "Reserva",
    }[block]


def select(runs, scores):
    cells = {}
    for name, score in scores.items():
        pos = score.get("posicao")
        if pos not in PLAN:
            continue
        run = runs[name]
        block = PLAN[pos]
        model, arm, _, slug = pos.split("-", 3)
        if (
            run["fake"] is not False
            or run["status"] != "completed"
            or run["mismatches"]
            or run["callsNotCompleted"]
            or run["unsupported"]
        ):
            continue
        chain = ("claude/" if model == "h" else "codex/") + MODELS[model]
        if slug.startswith("troca-"):
            chain += " → claude/" + MODELS["h"]
        if (
            score["block"].removesuffix("-r2") != block
            or run["arm"] != ARMS[arm]
            or run["model"] != chain
        ):
            raise ValueError("Posição incompatível com bloco, braço ou modelo")
        if block == "vivo":
            expected = 133000 if slug.startswith("espacado-") else 51300
            if score.get("referenceWindow") != expected:
                raise ValueError("Janela incompatível com a série de pressão")
        items = {}
        for task in score["items"]:
            key = (task["probe"], task["id"])
            if block == "vivo" and key[1] in ("test-rubi", "test-rubi0"):
                continue
            ok = task["ok"]
            if (
                key in items
                or type(key[0]) is not bool
                or not key[1]
                or (ok is not None and type(ok) is not bool)
            ):
                raise ValueError("Item inválido ou repetido na mesma célula")
            items[key] = ok
        if not any(v is not None for v in items.values()):
            continue
        if pos in cells:
            raise ValueError("Duas rodadas avaliáveis para a mesma posição")
        cells[pos] = (run, items)
    return cells


def matched(cells):
    """Une os braços por modelo, repetição, roteiro, canal e id do item."""
    groups = defaultdict(list)
    for pos, block in PLAN.items():
        model, arm, rep, slug = pos.split("-", 3)
        for edge in EDGES[block]:
            other = f"{model}-{edge[1]}-{rep}-{slug}"
            if edge[0] == arm and other in PLAN:
                groups[label(block, slug), model, edge].append((pos, other))
    results = []
    for (group, model, edge), planned in groups.items():
        trajectories, tasks, probes = [], [], []
        for left, right in planned:
            if left not in cells or right not in cells:
                continue
            a, x = cells[left]
            b, y = cells[right]
            used = False
            for key in x.keys() & y.keys():
                if x[key] is None or y[key] is None:
                    continue
                (probes if key[0] else tasks).append((x[key], y[key]))
                used |= not key[0]
            if used:
                trajectories.append((a, b))
        if not (tasks or probes):
            continue

        def delta(key, channel=None):
            if not trajectories:
                return None
            values = [
                total((r[i][channel] if channel else r[i])[key] for r in trajectories)
                for i in (0, 1)
            ]
            return values[1] - values[0] if None not in values else None

        hits = [sum(t[i] for t in tasks) for i in (0, 1)]
        cost = [total(t[i]["totalTokens"] for t in trajectories) for i in (0, 1)]
        results.append(
            dict(
                group=group,
                model=model,
                edge=edge,
                planned=len(planned),
                runs=len(trajectories),
                tasks=len(tasks),
                hits=hits,
                wins=tasks.count((False, True)),
                losses=tasks.count((True, False)),
                probes=len(probes),
                probeHits=[sum(p[i] for p in probes) for i in (0, 1)],
                input=delta("inputTokens", "conversation"),
                cached=delta("cachedInputTokens", "conversation"),
                uncached=delta("uncachedInputTokens", "conversation"),
                ms=delta("latencyMs"),
                tokens=delta("totalTokens"),
                perHit=[ratio(c, n) for c, n in zip(cost, hits)],
                estimated=any(run["estimated"] for pair in trajectories for run in pair),
            )
        )
    return results


def side_result(side, keys):
    # Se a primeira ação falhou, a falta do recibo invalida a continuação,
    # mas já sabemos que o lado não cumpriu todas as tarefas.
    if any(side.get(k) is False for k in keys):
        return False
    if not keys or any(side.get(k) is None for k in keys):
        return None
    return True


def histories(cells):
    """Aprovar exige todos os itens. Um erro observado basta para reprovar."""
    result = []
    for family, (a, b) in STORIES.items():
        groups = defaultdict(set)
        for pos in PLAN:
            model, arm, rep, slug = pos.split("-", 3)
            if slug in (a, b):
                groups[model, arm].add(rep)
        for (model, arm), reps in groups.items():
            scores, forks = [], []
            planned = 0
            for rep in sorted(reps):
                positions = [f"{model}-{arm}-{rep}-{slug}" for slug in (a, b)]
                planned += all(pos in PLAN for pos in positions)
                x, y = [cells[pos][1] if pos in cells else {} for pos in positions]
                for probe, target in ((False, scores), (True, forks)):
                    keys = [k for k in x.keys() | y.keys() if k[0] == probe]
                    pair = tuple(side_result(side, keys) for side in (x, y))
                    target.append(pair)
            complete = sum(None not in pair for pair in scores)
            both = scores.count((True, True))
            result.append(
                dict(
                    group=family,
                    model=model,
                    arm=arm,
                    planned=planned,
                    complete=complete,
                    first=sum(x is True for x, _ in scores),
                    second=sum(y is True for _, y in scores),
                    firstN=sum(x is not None for x, _ in scores),
                    secondN=sum(y is not None for _, y in scores),
                    both=both,
                    probes=forks.count((True, True)),
                    observedProbes=sum(None not in p for p in forks),
                    allReps=both == planned if planned > 1 and complete == planned else None,
                )
            )
    return result


def signed(n, unit=1):
    if n is None:
        return "—"
    return f"{n:+d}" if unit == 1 else f"{n / unit:+.1f}"


def score_pair(hits, count):
    return f"{hits[0]} → {hits[1]} / {count}" if count else "—"


def price(n):
    return f"{n:.1f}" if n is not None else "—"


def common(cells):
    """Primeira passagem inteira, para isolar o mesmo denominador entre três ou mais braços."""
    for group, arms, slugs in (
        ("Quadros", "nbfo", ["quadros-a", "quadros-b"]),
        (
            "Processos",
            "bcj",
            [f"job-{kind}-{side}" for kind in ("ficha", "mosaico") for side in "ab"],
        ),
    ):
        if not all(f"l-{a}-1-{slug}" in cells for a in arms for slug in slugs):
            continue
        previous = None
        for arm in arms:
            runs, items = zip(*(cells[f"l-{arm}-1-{slug}"] for slug in slugs))
            first = "test-az" if group == "Quadros" else "test-familia"
            hits = [
                v for row in items for (probe, _), v in row.items() if not probe and v is not None
            ]
            starts = [row.get((False, first)) for row in items]
            probes = [
                v for row in items for (probe, _), v in row.items() if probe and v is not None
            ]
            cost = total(r["totalTokens"] for r in runs)
            if None in starts:
                continue
            yield [
                group,
                arm.upper(),
                f"{sum(starts)}/{len(starts)}",
                f"{sum(hits)}/{len(hits)}",
                f"{sum(probes)}/{len(probes)}" if probes else None,
                total(r["conversation"]["uncachedInputTokens"] for r in runs),
                cost,
                ratio(cost, sum(hits)),
                signed(cost - previous)
                if group == "Processos" and None not in (cost, previous)
                else None,
            ]
            previous = cost


def report(runs, scores):
    cells = select(runs, scores)
    print("## Comparações pareadas\n")
    print(" · ".join(f"{k.upper()} = {arm}" for k, arm in ARMS.items()))
    table(
        "Ganho sobre o braço anterior",
        [
            "Grupo",
            "Modelo",
            "Braços",
            "Rodadas pareadas / previstas",
            "Acertos / tarefas",
            "Ganhos / perdas",
            "Acertos / sondas",
            "Δ entrada",
            "Δ cache",
            "Δ sem cache",
            "Δ s",
            "Δ tokens",
            "Tokens por acerto",
        ],
        [
            (
                r["group"],
                MODEL[r["model"]],
                " → ".join(r["edge"].upper()),
                f"{r['runs']}/{r['planned']}",
                score_pair(r["hits"], r["tasks"]),
                f"{r['wins']}/{r['losses']}",
                score_pair(r["probeHits"], r["probes"]),
                signed(r["input"]),
                signed(r["cached"]),
                signed(r["uncached"]),
                signed(r["ms"], 1000),
                signed(r["tokens"]),
                " → ".join(map(price, r["perHit"])) + ("*" if r["estimated"] else ""),
            )
            for r in matched(cells)
        ],
    )
    print(
        "\nSó entram itens válidos comuns à mesma história, modelo e repetição. Cada ganho "
        "passa de erro a acerto e cada perda faz o inverso. Rubi fica fora pelo protocolo. "
        "Os deltas subtraem o primeiro braço do segundo. A entrada e o cache são da conversa. "
        "O tempo soma as durações da porta, inclusive sondas. Para cada trajetória com tarefa "
        "principal comparável, o custo soma a conversa inteira, as notas e os rótulos, inclusive "
        "tentativas erradas. Cada braço divide esse custo pelos próprios acertos nas tarefas "
        "principais comparáveis. O asterisco marca estimativa do consolidador. O traço indica dado ausente "
        "ou denominador zero. A troca começa no Luna e termina no Haiku."
    )
    comparison = list(common(cells))
    if comparison:
        table(
            "Primeira repetição do Luna nos mesmos roteiros",
            [
                "Grupo",
                "Braço",
                "Primeiro pedido",
                "Todas as tarefas válidas",
                "Sondas",
                "Entrada sem cache",
                "Tokens",
                "Por acerto",
                "Δ tokens de processos",
            ],
            comparison,
        )
        print(
            "\nNos quadros, o primeiro pedido avaliado é a decisão. Nos processos, é o primeiro lote "
            "de cada uma das duas fichas e dos dois mosaicos. Sem ditado, semanas ou outras repetições. "
            "Nesta tabela a continuação excluída por falta do recibo afeta só o braço em que o recibo faltou. "
            "Os totais de tokens excluem sondas. A última coluna compara os processos com a linha anterior."
        )
    table(
        "Acerto nos dois lados de cada história",
        [
            "Família",
            "Modelo",
            "Braço",
            "Pares válidos / previstos",
            "A",
            "B",
            "A e B",
            "Em todas as repetições",
            "Sondas A e B",
        ],
        [
            (
                r["group"],
                MODEL[r["model"]],
                r["arm"].upper(),
                f"{r['complete']}/{r['planned']}" if r["planned"] else "só um lado previsto",
                *[f"{r[k]}/{r[k + 'N']}" if r[k + "N"] else None for k in ("first", "second")],
                f"{r['both']}/{r['complete']}" if r["complete"] else None,
                {True: "sim", False: "não", None: "—"}[r["allReps"]],
                f"{r['probes']}/{r['observedProbes']}" if r["observedProbes"] else None,
            )
            for r in histories(cells)
        ],
    )
    print(
        "\nA e B contam repetições com todas as tarefas principais certas em cada lado. "
        "Nos conjuntos públicos, A é a história original e B é a variante. Um erro já reprova o lado, "
        "mesmo quando impede avaliar uma continuação. Sem erro conhecido, a falta de qualquer item "
        "deixa o lado indeterminado. Para contar o par, os dois lados precisam ter desfecho. A coluna de "
        "repetições exige pelo menos duas previstas e todas com desfecho. As sondas têm contagem própria."
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dados", type=Path)
    parser.add_argument("notas", type=Path)
    args = parser.parse_args()
    scores = json.loads(args.notas.read_text(encoding="utf8"))
    report(read_runs(args.dados, scores), scores)


if __name__ == "__main__":
    main()
