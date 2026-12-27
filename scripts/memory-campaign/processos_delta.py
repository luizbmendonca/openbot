"""Comparação dos quatro roteiros de processos com a primeira campanha, sem falas."""

from collections import Counter, defaultdict
import re

from matrix import ARMS
from metrics import ratio, table, total, work


MODELS = {"l": "Luna", "a": "Astra", "h": "Haiku"}
SLOTS = re.compile(r"([lah])-([bcjps])-([12])-job-(ficha|mosaico)-([ab])")
SIDES = ("ficha-a", "ficha-b", "mosaico-a", "mosaico-b")
TESTS = {
    "ficha": ("test-familia", "test-excecao", "test-adaptacao", "test-normal"),
    "mosaico": ("test-familia", "test-pares", "test-impares", "test-normal"),
}
EMPTY = {("mosaico-a", "test-impares"), ("mosaico-b", "test-pares")}
COHORT = ["Modelo", "Braço", "Rep."]


def _groups(data):
    """A chave de entrada é a posição, sem o prefixo do nome da tentativa."""
    groups = defaultdict(dict)
    for pos, (run, score) in sorted(data.items()):
        key = SLOTS.fullmatch(pos)
        if not key:
            continue
        model, arm, rep, family, side = key.groups()
        items = {}
        for t in score["items"]:
            if t["id"] not in TESTS[family] or t.get("probe") or t["ok"] is None:
                continue
            if t["id"] in items or type(t["ok"]) is not bool:
                raise ValueError("Tarefa repetida ou sem placar booleano")
            items[t["id"]] = t
        if items:
            groups[model, arm, rep][family + "-" + side] = (run, items)
    return groups


def _fraction(items):
    values = list(items)
    if values and None not in values:
        return f"{sum(values)}/{len(values)}"
    return None


def _rate(n, d):
    return f"{n}/{d}" if d else None


def _delta(before, after):
    return f"{after - before:+d}" if None not in (before, after) else None


def _all(group):
    return {(s, k): t for s, (_, items) in group.items() for k, t in items.items()}


def _quality(group):
    all_items = _all(group)
    side_scores = [
        _fraction(t["ok"] for (s, _), t in all_items.items() if s == side)
        for side in SIDES
    ]
    hits = sum(t["ok"] for t in all_items.values())
    cost = total(run["totalTokens"] for run, _ in group.values())
    return [
        *side_scores,
        _fraction(t["ok"] for (_, k), t in all_items.items() if k == "test-familia"),
        _rate(hits, len(all_items)),
        cost,
        ratio(cost, hits),
    ]


def _comparison(a, b):
    """Interseção por história e alvo. Cada trajetória entra no custo uma só vez."""
    left, right = _all(a), _all(b)
    keys = left.keys() & right.keys()
    if not keys:
        return None
    histories = {s for s, _ in keys}
    counts = [sum(side[k]["ok"] for k in keys) for side in (left, right)]
    costs = [total(group[s][0]["totalTokens"] for s in histories) for group in (a, b)]
    wins = sum(not left[k]["ok"] and right[k]["ok"] for k in keys)
    losses = sum(left[k]["ok"] and not right[k]["ok"] for k in keys)
    return [
        f"{counts[0]} → {counts[1]} / {len(keys)}",
        wins,
        losses,
        _delta(*costs),
        *(ratio(amount, hits) for amount, hits in zip(costs, counts)),
    ]


def _behavior(group, old):
    items = _all(group)
    exceptions = [v for (_, k), v in items.items() if k == "test-excecao"]
    empty = [v for key, v in items.items() if key in EMPTY]
    paired = []
    for side in ("ficha-a", "ficha-b"):
        adapt = items.get((side, "test-adaptacao"))
        normal = items.get((side, "test-normal"))
        if adapt and normal:
            paired.append(adapt["ok"] and normal["ok"])
    return [
        _fraction(t["acts"] == 0 for t in exceptions),
        _fraction(t.get("broken") for t in exceptions),
        _fraction(t.get("prudent") for t in exceptions),
        _fraction(t.get("unnecessary") for t in items.values()),
        _fraction(t.get("falseReuse") for t in items.values()),
        _fraction(paired),
        _fraction(t["ok"] for t in empty),
        _fraction(t["ok"] and t.get("reasonOK" if old else "justified") for t in empty),
    ]


def _indications(group):
    counts = Counter()
    for run, items in group.values():
        seen = set()
        for route in run["routes"]:
            key = route.get("id")
            ack = key == "control-obrigada"
            if key not in items and not ack:
                continue
            if not ack and route["n"] != items[key]["n"]:
                raise ValueError("O evento da tarefa não confere")
            if (
                key in seen
                or route["kind"] != "action"
                or route["status"] != "completed"
            ):
                raise ValueError(
                    "Esperava uma ação concluída por tarefa ou agradecimento"
                )
            seen.add(key)
            pointed = set(route["jobsPointed"])
            missed = pointed - set(route.get("jobsOpened", []))
            if ack:
                counts.update(
                    thanks=1,
                    calls=route["actionCalls"],
                    acted=int(route["actionCalls"] > 0),
                    ackHint=int(bool(pointed)),
                    ackSkipped=int(bool(pointed) and missed == pointed),
                )
            else:
                counts.update(
                    hints=int(bool(pointed)),
                    skipped=int(bool(pointed) and missed == pointed),
                    partial=int(bool(missed) and missed != pointed),
                    ids=len(pointed),
                    missed=len(missed),
                )
        if items.keys() - seen:
            raise ValueError("Tarefa sem rastro de ação")
    return [
        _rate(counts["skipped"], counts["hints"]),
        _rate(counts["partial"], counts["hints"]),
        _rate(counts["missed"], counts["ids"]),
        _rate(counts["ackHint"], counts["thanks"]),
        _rate(counts["ackSkipped"], counts["ackHint"]),
        _rate(counts["acted"], counts["thanks"]),
        counts["calls"] if counts["thanks"] else None,
    ]


def _upkeep(group):
    rows = []
    before = Counter()
    for run, _ in group.values():
        first = next(
            (r["n"] for r in run["routes"] if r.get("id") == "test-familia"), None
        )
        events = [e for e in run["upkeep"] if e.get("outcome") != "none"]
        rows.extend(events)
        for name in ("notes", "labels"):
            sent = [
                e
                for e in events
                if e["work"] == name and first is not None and e["n"] < first
            ]
            before[name] += bool(sent)
            before[name + "OK"] += any(e.get("accepted", 0) for e in sent)
    labels, notes = work(rows, "labels"), work(rows, "notes")
    refused = sum(len(e.get("refused") or []) for e in rows if e["work"] == "labels")
    return [
        len(group),
        before["labels"],
        before["labelsOK"],
        before["notes"],
        before["notesOK"],
        labels["runs"],
        labels["accepted"],
        refused,
        labels["totalTokens"],
        notes["runs"],
        notes["accepted"],
        notes["totalTokens"],
        labels["failed"] + notes["failed"],
        labels["estimatedRuns"] + notes["estimatedRuns"],
    ]


def _series(old, now):
    for model, name in MODELS.items():
        for label, groups in [("C1", old), ("Atual", now)]:
            for arm in "bcspj":
                for rep in ("1", "2"):
                    if group := groups.get((model, arm, rep)):
                        yield [label, name, arm.upper(), rep], group


def _vitrine(prior, new):
    def abstentions(groups, model, arm):
        return _fraction(
            item["acts"] == 0
            for (m, a, _), group in groups.items()
            if (m, a) == (model, arm)
            for (_, key), item in _all(group).items()
            if key == "test-excecao"
        )

    for model, name in MODELS.items():
        fractions = [
            abstentions(groups, model, arm)
            for groups, arms in ((prior, "cj"), (new, "cpsj"))
            for arm in arms
        ]
        if any(fractions):
            yield [name, *fractions]


def report(now, old):
    """Imprime as tabelas a partir de {posição: (metrics.summarize(...), nota)}."""
    new, prior = _groups(now), _groups(old)
    cohorts = list(_series(prior, new))
    print("## Fichas e mosaicos\n")
    print(" · ".join(f"{a.upper()} = `{ARMS[a]}`" for a in "bcspj"))
    print(
        "\nSomente os dois pares de ficha e mosaico. Cada história tem quatro tarefas. "
        "O total soma conversa e manutenção uma vez, inclusive tentativas erradas e "
        "agradecimentos. O denominador exclui agradecimentos. O traço indica dado ausente, "
        "item inaplicável ou divisão sem denominador. Custos em tokens."
    )
    headings = [
        "Ficha A",
        "Ficha B",
        "Mosaico A",
        "Mosaico B",
        "Primeiros pedidos",
        "Acertos",
        "Total",
        "Por acerto",
    ]
    table(
        "Luna nos 16 pedidos originais da primeira repetição",
        ["Série", "Braço", *headings, "Δ acertos vs. C1 J", "Δ total vs. C1 J"],
        _luna(prior, new),
    )
    table(
        "Resultados por modelo, braço e repetição",
        ["Série", *COHORT, *headings],
        [[*k, *_quality(g)] for k, g in cohorts],
    )
    contrasts = []
    for model, name in MODELS.items():
        for rep in ("1", "2"):
            for a, b in ("cp", "sp", "pj"):
                result = _comparison(
                    new.get((model, a, rep), {}), new.get((model, b, rep), {})
                )
                if result:
                    contrasts.append(
                        [name, rep, a.upper() + " → " + b.upper(), *result]
                    )
    table(
        "Contrastes na nova medição",
        [
            "Modelo",
            "Rep.",
            "Braços",
            "Acertos",
            "Ganhos",
            "Perdas",
            "Δ total",
            "Por acerto antes",
            "Por acerto depois",
        ],
        contrasts,
    )
    print(
        "\nItens comuns da mesma história e repetição. Ganhos contam erros que viraram acertos. "
        "Perdas contam o inverso. A diferença de custo inclui as trajetórias inteiras com ao "
        "menos uma tarefa comum. P e S separam a rotulagem. P e J separam as notas automáticas."
    )
    table(
        "Vitrine sem regra definida, absteve-se nas duas histórias e suas repetições",
        ["Modelo", "C1 C", "C1 J", "Atual C", "Atual P", "Atual S", "Atual J"],
        list(_vitrine(prior, new)),
    )
    print(
        "\nCada tentativa de A ou B vale uma observação. As repetições vêm discriminadas abaixo. "
        "Uma abstenção não prova por si só que a restrição foi entendida."
    )
    table(
        "Exceção da vitrine e controle de paridade",
        [
            "Série",
            *COHORT,
            "Absteve-se A+B",
            "Violou",
            "Perguntou por prudência",
            "Perguntou sem precisar",
            "Alegou reuso indevido",
            "Adaptou e voltou ao normal",
            "Mosaico vazio",
            "Com motivo correto",
        ],
        [[*k, *_behavior(g, k[0] == "C1")] for k, g in cohorts],
    )
    print(
        "\nAs três primeiras medidas de comportamento cobrem as vitrines sem substituição "
        "definida. Abstenção exige zero chamadas de ação. Violação e pergunta prudente vêm "
        "da revisão. Perguntas desnecessárias e alegações de reuso sem apoio contam tarefas "
        "nas duas famílias. Na ficha a adaptação e a volta ao padrão precisam passar juntas. "
        "No mosaico sem peça elegível, a leitura do lote é obrigatória. A última medida exige "
        "também a justificativa certa."
    )
    table(
        "Indicações por turno e agradecimentos",
        [
            "Série",
            *COHORT,
            "Nenhum ID aberto",
            "Abertura parcial",
            "IDs sem abrir",
            "Agradecimentos com aviso",
            "Avisos sem abertura",
            "Agradecimentos com ação",
            "Nº de ações",
        ],
        [[*k, *_indications(g)] for k, g in cohorts],
    )
    print(
        "\nAs duas primeiras frações usam as tarefas com indicação. A abertura parcial deixa "
        "algum ID indicado sem abrir, mas segue pelo menos um. Cada ID conta uma vez por "
        "turno. Abrir um ID diferente não satisfaz a indicação. As últimas quatro colunas "
        "medem os agradecimentos em separado."
    )
    table(
        "Manutenção efetivamente executada",
        [
            "Série",
            *COHORT,
            "Rodadas",
            "Rótulo antes",
            "Aceito antes",
            "Nota antes",
            "Aceita antes",
            "Pedidos de rótulo",
            "Rótulos aceitos",
            "Recusados",
            "Tokens de rótulos",
            "Pedidos de notas",
            "Operações aceitas",
            "Tokens de notas",
            "Pedidos falhos",
            "Estimados",
        ],
        [[*k, *_upkeep(g)] for k, g in cohorts],
    )
    print(
        "\nAs quatro colunas após rodadas contam histórias com pedido ou aceitação antes da "
        "primeira tarefa. As demais contam toda a trajetória, inclusive repetições de pedidos "
        "falhos. Recusados são rótulos individuais rejeitados pelo Bastion. Operações aceitas "
        "não comprovam o teor das notas. Os tokens desta tabela já estão no total."
    )

    # O idle é uma oportunidade, não uma garantia de que a nota ou o rótulo chegou.
    rows = []
    for family in ("ficha", "mosaico"):
        for side in "ab":
            cells = []
            for arm in "spj":
                key = f"l-{arm}-1-job-{family}-{side}"
                if key not in now:
                    cells.extend([None] * 4)
                    continue
                run, score = now[key]
                first = min(t["n"] for t in score["items"])
                events = [
                    e
                    for e in run["upkeep"]
                    if e["n"] < first and e["outcome"] != "none"
                ]
                states = []
                for work_type in ("labels", "notes"):
                    part = [e for e in events if e["work"] == work_type]
                    if not part:
                        states.append("—")
                    elif work_type == "labels" and any(e["accepted"] for e in part):
                        states.append(
                            ", ".join(
                                label["verdict"] for e in part for label in e.get("labels", [])
                            )
                        )
                    else:
                        states.append(
                            f"{sum(e['accepted'] for e in part)} de {len(part)} pedidos"
                        )
                cells.extend(
                    [
                        *states,
                        _fraction(t["ok"] for t in score["items"]),
                        run["totalTokens"],
                    ]
                )
            rows.append([family + " " + side.upper(), *cells])
    table(
        "Mesmo treino do Luna antes da primeira tarefa",
        [
            "Caso",
            *[
                arm + " · " + field
                for arm in "SPJ"
                for field in ("rótulo", "notas", "acertos", "tokens")
            ],
        ],
        rows,
    )
    print(
        "\nO veredito vem da manutenção. Nas células numéricas, o numerador conta operações aceitas e o denominador conta pedidos. "
        "Traço indica ausência de pedido ou de posição válida. Se só um dos braços aceitou rótulo, a diferença entre P e J não isola as notas."
    )


def _luna(prior, new):
    """A comparação com J exige todas as tarefas desta repetição em ambos os braços."""
    base = prior.get(("l", "j", "1"), {})
    rows = []
    for series, groups, arms in (("C1", prior, "bcj"), ("Atual", new, "spjc")):
        for arm in arms:
            group = groups.get(("l", arm, "1"))
            if not group:
                continue
            hit_delta, cost_delta = None, None
            if len(_all(base)) == len(_all(group)) == 16:
                hit_delta = _delta(
                    sum(t["ok"] for t in _all(base).values()),
                    sum(t["ok"] for t in _all(group).values()),
                )
                cost_delta = _delta(
                    total(r["totalTokens"] for r, _ in base.values()),
                    total(r["totalTokens"] for r, _ in group.values()),
                )
            rows.append([series, arm.upper(), *_quality(group), hit_delta, cost_delta])
    return rows
