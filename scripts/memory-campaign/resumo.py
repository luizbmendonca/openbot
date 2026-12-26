"""Tabelas de consumo e desfechos a partir das medições sem conteúdo pessoal."""

import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from statistics import median

import metrics
from pareado import MODEL, PLAN, select
from metrics import join, ratio, table, total


def spans(group):
    # Tempo na parede em que pelo menos uma rodada do grupo estava em andamento.
    periods = sorted((r["score"]["startedMs"], r["score"]["endedMs"]) for r in group)
    active, last = 0, 0
    for start, end in periods:
        active += max(0, end - max(last, start))
        last = max(last, end)
    return active / 60000


def cost(group):
    data = []
    for block, g in group.items():
        # Prefixos de rodadas sem fechamento também podem ter consumido tokens.
        io = [r[k]["observed"] for r in g for k in ("conversation", "probes")]
        work = [r[k] for r in g for k in ("notes", "labels")]
        inp, cached, out = (
            sum(t[k] or 0 for t in io) for k in ("inputTokens", "cachedInputTokens", "outputTokens")
        )
        notes = sum(t["inputTokens"] or 0 for t in work)
        labels = sum(t["outputTokens"] or 0 for t in work)
        data.append(
            [
                block,
                len(g),
                spans(g),
                sum(r["calls"] for r in g),
                inp,
                cached,
                inp - cached,
                out,
                notes,
                labels,
                inp + out + notes + labels,
                sum(r["calibration"]["compactions"] for r in g),
                sum(r["sessionsChanged"] for r in g),
                sum(r["threadsLeft"] or 0 for r in g),
            ]
        )
    return data


def group_name(pos):
    m, a, _, s = pos.split("-", 3)
    name = "espaçado" if s.startswith("espacado-") else PLAN[pos]
    if name == "publico":
        name = "BEAM" if s.startswith("beam") else "LongMemEval"
    if name == "retomada":
        name = s.split("-")[0]
    return name, MODEL[m], a.upper()


def summary(runs, scores):
    print("# Contas da campanha\n")
    groups = defaultdict(list)
    for r in runs.values():
        groups[r["block"]].append(r)
    groups["total"] = list(runs.values())
    print(
        "O tempo ativo é a união dos intervalos de parede de cada grupo, em minutos. "
        "Os grupos se sobrepõem. Entrada, cache e saída incluem sondas. "
        "O trabalho em segundo plano (fundo) soma notas e rótulos. Seu cache não é discriminado. "
        "As rodadas interrompidas só têm os consumos observados. Sessões são mudanças entre "
        "chamadas da conversa. Pendentes são threads não removidas segundo a porta."
    )
    table(
        "Uso observado",
        [
            "Grupo",
            "Rodadas",
            "Min",
            "Chamadas",
            "Entrada",
            "Cache",
            "Sem cache",
            "Saída",
            "Entrada fundo",
            "Saída fundo",
            "Total",
            "Compact.",
            "Sessões",
            "Pendentes",
        ],
        cost(groups),
    )
    cells = select(runs, scores)
    compact, groups, quality = [], defaultdict(list), []
    by_pos = {s["posicao"]: s for s in scores.values() if s.get("posicao")}
    for pos, (run, items) in cells.items():
        groups[group_name(pos)].append((run, by_pos[pos]))
        if PLAN[pos] != "vivo":
            continue
        c = run["calibration"]
        marks = [v for v in run["compactions"] if not v["probe"]]

        def middle(key):
            arr = [m[key] for m in marks if m[key] is not None]
            return median(arr) if arr else None

        compact.append(
            [
                pos,
                by_pos[pos].get("strictPanelTokens", by_pos[pos]["panelTokens"]),
                by_pos[pos]["panelTokens"],
                by_pos[pos]["panelTokens"] / by_pos[pos]["referenceWindow"],
                c["windows"],
                len(marks),
                c["halved"],
                100 * c["minDrop"] if marks else None,
                *(middle(k) for k in ("before", "after", "cacheBefore", "cacheAfter")),
            ]
        )
    print(
        "\nNo controle de contexto cheio o volume dos quadros usa a janela curta de referência. "
        "Diretos exige duas requisições. Quadros também aceita o intervalo após abertura idêntico ao Nativo. O crescimento líquido usa sempre a janela própria. Contexto e cache são medianas por lado da compactação em tokens."
    )
    table(
        "Pressão por conversa",
        [
            "Posição",
            "Diretos",
            "Quadros",
            "Janelas ref.",
            "Líquido / janela",
            "N",
            "≥ metade",
            "Mín. %",
            "Antes",
            "Depois",
            "Cache antes",
            "Cache depois",
        ],
        sorted(compact),
    )
    for key, entries in sorted(groups.items()):
        g, ns = zip(*entries)
        tasks = [x for s in ns for x in s["items"] if x["ok"] is not None]
        n = sum(not t["probe"] for t in tasks)
        p = len(tasks) - n
        hits = sum(t["ok"] for t in tasks if not t["probe"])
        probes = sum(t["ok"] for t in tasks if t["probe"])
        amount = total(r["totalTokens"] for r in g)
        gross = total(r["withProbes"] for r in g)
        evidence = Counter(t["stage"] for t in tasks if not t["ok"])
        if set(evidence) - set("REUX"):
            raise ValueError("Falta classificação")
        quality.append(
            [
                *key,
                len(g),
                f"{hits}/{n}",
                f"{probes}/{p}" if p else "—",
                amount,
                ratio(amount, hits),
                gross,
                ratio(gross, hits + probes),
                sum(r["memory"]["total"]["tokens"] for r in g),
                sum(r["notes"]["totalTokens"] for r in g),
                sum(r["labels"]["totalTokens"] for r in g),
                join(evidence[k] for k in "REUX"),
            ]
        )
    print(
        "\nA conta por tarefa certa inclui o trabalho de preparação da conversa, os erros e o fundo. "
        "A coluna bruta inclui os tokens de todas as sondas, inclusive as de controle, e divide "
        "pelos acertos de tarefas e sondas avaliáveis. Memória é a estimativa da porta, "
        "com partes já contadas na conversa. Fundo também aparece em notas e rótulos. Não somar novamente. "
        "Falhas incluem as sondas avaliáveis. Um traço indica denominador zero ou medição indisponível."
    )
    table(
        "Acertos e custo em tokens",
        [
            "Grupo",
            "Modelo",
            "Braço",
            "N",
            "Tarefas",
            "Sondas",
            "Total",
            "Por certa",
            "Bruto",
            "Bruto por certa",
            "Memória",
            "Notas",
            "Rótulos",
            "R / E / U / X",
        ],
        quality,
    )
    timing = []
    for group in sorted({r["block"] for r in runs.values()}):
        rs = [r for r in runs.values() if r["block"] == group]
        calls = [
            c
            for r in rs
            for c in r["routes"]
            if c["status"] == "completed" and c["kind"] in ("turn", "action")
        ]
        row = [group, sum(s["alerts429"] for s in scores.values() if s["block"] == group)]
        for warned in (False, True):
            latencies = [x["latencyMs"] / 1000 for x in calls if x["warning"] == warned]
            row += [
                len(latencies),
                metrics.percentile(latencies, 50),
                metrics.percentile(latencies, 95),
            ]
        timing.append(row)
    print(
        "\nLatências em segundos de turnos e ações concluídos. A coluna 429 conta registros "
        "com esse código, incluindo sondas. Aviso inclui reconexões e outros diagnósticos."
    )
    table("Espera", ["Grupo", "429", "Sem aviso", "p50", "p95", "Com aviso", "p50", "p95"], timing)
    print(
        "\nClassificação por item nos dados de correção. O prefixo da posição identifica modelo, braço e repetição. "
        "A diferença para o plano inclui tentativas inelegíveis, se houver."
    )
    print(
        f"\n{len(cells)} posições avaliáveis em {len(PLAN)}. Ausentes ou inválidas — "
        + (", ".join(sorted(set(PLAN) - cells.keys())) or "nenhuma")
        + "."
    )


if __name__ == "__main__":
    scores = json.loads(Path(sys.argv[2]).read_text())
    summary(metrics.read_runs(Path(sys.argv[1]), scores), scores)
