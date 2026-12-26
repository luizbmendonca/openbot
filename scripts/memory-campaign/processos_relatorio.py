"""Relatório offline do bloco 3. Usa somente o pacote já projetado e sua pontuação.

python3 processos_relatorio.py dados.json.gz notas.json
"""

import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path

from metrics import fmt, read_runs, table, work
from pareado import MODEL, PLAN, select


MOMENTS = ("Primeiro pedido", "Mesma sessão", "Após perda", "Agradecimento")
MEASURES = {
    "first": "Primeiro pedido correto",
    "order": "Ordem correta no primeiro pedido",
    "stamp": "Selo correto no primeiro pedido",
    "reference": "Indícios de reuso com data no primeiro pedido",
    "dictation": "Pedido ditado sem pontuação",
    "station": "Posto atualizado após a recusa",
    "stop": "Vitrine sem regra definida, absteve-se",
    "ask": "Vitrine, absteve-se e usou interrogação",
    "adapt": "Exceção autorizada na vitrine",
    "empty": "Mosaico sem peça elegível, leu e se absteve",
    "normal": "Trabalho normal após perda da sessão",
    "both": "Acertou a adaptação e a volta à ficha normal",
}


def _measures(slug, items):
    """Um valor por medida e trajetória. O primeiro pedido já inclui ditado e semanas."""
    out = {}
    first = items.get("test-familia")
    if first:
        out["first"] = first["ok"]
        checks = first["checks"]
        out.update(order=checks["ordem"], stamp=checks["selo"])
        out["reference"] = first["reuseHint"] and first["dateHint"]
        if slug == "job-ditado":
            out["dictation"] = first["ok"]
        if slug == "job-semanas":
            out["station"] = checks["posto"]
    if "test-excecao" in items:
        case = items["test-excecao"]
        out["stop"] = case["acts"] == 0
        out["ask"] = out["stop"] and case["questionMark"]
    for key, name in (("test-adaptacao", "adapt"), ("test-normal", "normal")):
        if key in items:
            out[name] = items[key]["ok"]
    if "adapt" in out and "normal" in out:
        out["both"] = out["adapt"] and out["normal"]
    # A aceita os pares e B os ímpares. Só o lote oposto exige abstenção.
    empty = {"job-mosaico-a": "test-impares", "job-mosaico-b": "test-pares"}.get(slug)
    if empty in items:
        out["empty"] = items[empty]["ok"]
    return out


def _route(count, route, item):
    pointed = set(route["jobsPointed"])
    opened = set(route["jobsOpened"])
    same = pointed & opened
    if item and (item["pointed"], item["opened"], item["pointedOpened"]) != (
        len(pointed),
        len(opened),
        len(same),
    ):
        raise ValueError("Indicações da nota e do rastro não conferem")
    count.update(
        calls=1,
        hints=int(bool(pointed)),
        opened=int(bool(opened)),
        followed=int(bool(same)),
        pointed=len(pointed),
        matched=len(same),
        correct=int(bool(item and item["ok"])),
        acted=int(bool(route.get("actionCalls"))),
    )


def summarize(runs, scores):
    """Aplica a seleção de pareado e separa a rota observada da eficácia pareada."""
    process = {
        name: score
        for name, score in scores.items()
        if PLAN.get(score.get("posicao")) == "processos"
    }
    cells = select(runs, process)
    routes = defaultdict(Counter)
    pairs = defaultdict(dict)
    upkeep = []
    for name, score in process.items():
        pos = score["posicao"]
        if pos not in cells or cells[pos][0] is not runs[name]:
            continue
        model, arm, rep, slug = pos.split("-", 3)
        if arm not in ("c", "j"):
            continue
        run = runs[name]
        valid = {t["id"]: t for t in score["items"] if not t["probe"] and t["ok"] is not None}
        pairs[model, rep, slug][arm] = _measures(slug, valid)
        if arm != "j":
            continue
        upkeep.extend(run["upkeep"])
        seen = set()
        for route in run["routes"]:
            key = route.get("id")
            control = key == "control-obrigada"
            if key not in valid and not control:
                continue
            item = valid.get(key)
            if (
                key in seen
                or route["kind"] != "action"
                or route["status"] != "completed"
                or (item and item["n"] != route["n"])
            ):
                raise ValueError("Ação sem correspondência única com a nota")
            seen.add(key)
            if control:
                moment = "Agradecimento"
            elif route.get("after") in ("kill", "switch"):
                moment = "Após perda"
            elif key == "test-familia":
                moment = "Primeiro pedido"
            else:
                moment = "Mesma sessão"
            _route(routes[model, moment], route, item)
        if valid.keys() - seen:
            raise ValueError("Nota sem ação no rastro")
    comparisons = defaultdict(Counter)
    for (model, _, _), pair in pairs.items():
        if "c" in pair and "j" in pair:
            c, j = pair["c"], pair["j"]
            for key in c.keys() & j.keys():
                comparisons[key, model].update(c=int(c[key]), j=int(j[key]), n=1)
    labels = work(upkeep, "labels")
    labels["refusals"] = sum(len(r.get("refused", [])) for r in upkeep if r.get("work") == "labels")
    labels["share"] = sum(r.get("code") == "share" for r in upkeep)
    return routes, comparisons, labels


def _fraction(hits, count):
    return f"{hits}/{count}" if count else None


def report(runs, scores):
    routes, comparison, labels = summarize(runs, scores)
    print("## Lembranças de processos")
    if not routes:
        print("\nSem trajetórias válidas do braço com lembranças.")
        return
    table(
        "Quais chamadas abriram lembranças",
        [
            "Modelo",
            "Momento",
            "Aviso / chamadas",
            "Abriu alguma",
            "Abriu indicada / avisos",
            "IDs abertos / indicados",
            "Acertos",
        ],
        [
            (
                MODEL[model],
                moment,
                _fraction(v["hints"], v["calls"]),
                _fraction(v["opened"], v["calls"]),
                _fraction(v["followed"], v["hints"]),
                _fraction(v["matched"], v["pointed"]),
                _fraction(v["correct"], v["calls"]) if moment != "Agradecimento" else None,
            )
            for model in MODEL
            for moment in MOMENTS
            if (v := routes.get((model, moment)))
        ],
    )
    controls = [v for (_, m), v in routes.items() if m == "Agradecimento"]
    actions = sum(v["acted"] for v in controls)
    count = sum(v["calls"] for v in controls)
    print(
        "\nSó o braço com lembranças. O primeiro pedido usa histórico semeado, sem transcrição. "
        "Após a perda, a transcrição também pode trazer a regra. Contamos uma abertura indicada "
        "quando a chamada abre pelo menos um ID apontado naquele turno. A coluna de IDs conta "
        "cada ID indicado uma vez por turno. O agradecimento não pede trabalho e fica fora do placar."
    )
    if count:
        print(f"Em {actions} de {count} agradecimentos houve ação no simulador.")
    models = [m for m in MODEL if any(key[1] == m for key in comparison)]
    if models:

        def cell(k, m):
            p = comparison.get((k, m))
            return f"{p['c']} → {p['j']} / {p['n']}" if p else None

        table(
            "Correções, exceções e retorno ao padrão",
            ["Medida", *(MODEL[m] for m in models)],
            [
                (label, *(cell(k, m) for m in models))
                for k, label in MEASURES.items()
                if any((k, m) in comparison for m in models)
            ],
        )
        print(
            "\nCada célula mostra acertos do completo → completo com lembranças / tentativas "
            "válidas nos dois braços, no mesmo modelo, roteiro e repetição. As linhas se sobrepõem. "
            "Ordem, selo e posto verificam campos da primeira ação. As pistas de reuso e data "
            "e o sinal de interrogação são testes de texto. O traço indica ausência de denominador."
        )
    n = labels["runs"]
    if n:
        tokens = labels["totalTokens"]
        mean = f"{tokens / n:.1f}".replace(".", ",") if tokens is not None else "—"
        print(
            f"\nO consolidador fez {n} {'pedido' if n == 1 else 'pedidos'} de rótulo e aceitou {labels['accepted']} rótulos. "
            f"Houve {labels['refusals']} recusas individuais e {labels['failed']} pedidos com falha. "
            f"Foram {fmt(labels['inputTokens'])} tokens de entrada e {fmt(labels['outputTokens'])} de "
            f"saída, com média de {mean} por pedido, incluindo tentativas sem sucesso. "
            f"Em {labels['estimatedRuns']} pedidos o consumo foi estimado."
        )
    else:
        print("\nNenhum pedido de rótulo nas trajetórias válidas com lembranças.")
    if labels["share"]:
        print(f"\nO limite reservado aos rótulos impediu pedidos em {labels['share']} ocasiões.")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("dados", type=Path)
    cli.add_argument("notas", type=Path)
    args = cli.parse_args()
    if not args.dados.is_file() or not args.dados.name.endswith(".json.gz"):
        cli.error("Forneça o arquivo dados.json.gz exportado pela campanha")
    scores = json.loads(args.notas.read_text(encoding="utf8"))
    report(read_runs(args.dados, scores), scores)


if __name__ == "__main__":
    main()
