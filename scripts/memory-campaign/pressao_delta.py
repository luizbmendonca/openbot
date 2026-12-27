"""Comparação dos 20 quadros, inclusive as tentativas interrompidas antes das tarefas."""

from contextlib import redirect_stdout
import gzip
from io import StringIO
import json
from pathlib import Path

from matrix import ARMS, MODELS
from metrics import ratio, summarize, table, total
from retest import EXTRA, MISSING, PRESSURE, position

# Nos dois primeiros casos o nome sem prefixo é do piloto de 270 linhas.
C1 = {
    "a-c-1-quadros-a": "v3-a-c-1-quadros-a",
    "l-b-1-quadros-a": "v3-l-b-1-quadros-a",
    **{f"l-{arm}-1-quadros-a": f"l-{arm}-1-quadros-a" for arm in "crj"},
    "l-b-1-quadros-b": "l-b-1-quadros-b",
    **{f"l-b-2-quadros-{s}": f"l-b-2-quadros-{s}" for s in "ab"},
}
SLOTS = PRESSURE + EXTRA
TASKS = ("test-topazio", "test-az", "test-repeticao")


def _reference():
    dest = (
        Path(__file__).resolve().parents[2]
        / "product/evolutions/memoria-infinita/studies"
    )
    ref = dest / "remedicao/referencia"
    scores = json.loads((ref / "notas.json").read_bytes())
    with gzip.open(ref / "dados.json.gz") as source:
        raw = json.load(source)
    return {key: (summarize(raw[key], scores[key]), scores[key]) for key in C1.values()}


def _number(value):
    if type(value) is int:
        return f"{value:,}".replace(",", ".")
    if type(value) is float:
        return f"{value:,.2f}".translate(str.maketrans(",.", ".,"))
    return value


def _table(title, columns, rows):
    table(title, columns, [map(_number, row) for row in rows])


def _pct(value):
    return f"{100 * value:.3f}%".replace(".", ",") if value is not None else None


def _cut(run):
    main = (c for c in run["compactions"] if not c["probe"])
    for i, c in enumerate(main, 1):
        if c["drop"] is not None and c["drop"] < 0.5:
            return f"{i}ª · {_number(c['before'])} → {_number(c['after'])} ({_pct(c['drop'])})"
    return None


def _attempt(name, pair):
    run, score = pair
    cal = run["calibration"]
    cut = _cut(run)
    if score.get("posicao"):
        state = "válida"
    elif cut:
        state = "queda"
    elif score.get("missingReads"):
        state = "sem leitura em " + ", ".join(score["missingReads"])
    elif score.get("exit") or run["status"] != "completed" or run["callsNotCompleted"]:
        state = "incompleta"
    else:
        state = "fora da pressão" if score.get("deliveryOK") else "entrega"
    seen = run["conversation"]["observed"]
    elapsed = score.get("endedMs")
    start = score.get("startedMs")
    return [
        name,
        state,
        score.get("panelTokens"),
        total(score.get("confirmedAfterOpen", {}).values())
        if "directTokens" in score
        else None,
        f"{cal['halved']}/{cal['compactions']}",
        _pct(cal["minDrop"]),
        cut,
        seen["inputTokens"] + seen["outputTokens"],
        ratio(elapsed - start, 1000) if None not in (elapsed, start) else None,
    ]


def _prefix(run):
    """Soma progressiva das exposições em quadros concluídos, sem preencher lacunas."""
    sums = [(0, 0, 0)]
    for row in run["routes"]:
        if row.get("id") != f"q{len(sums):02d}" or row["kind"] != "turn":
            continue
        if row["status"] != "completed" or "exposed" not in row:
            break
        notice, notebook, tokens = sums[-1]
        for block in row["exposed"]:
            notice += block.get("notice") or 0
            notebook += block.get("notebook") or 0
            tokens = total([tokens, block.get("estimatedTokens")])
        sums.append((notice, notebook, tokens))
    return sums


def _doses(name, before, after):
    left, right = _prefix(before), _prefix(after)
    i = min(len(left), len(right)) - 1
    if i:
        return [
            name,
            i,
            *[
                f"{_number(a)} → {_number(b)}" if None not in (a, b) else None
                for a, b in zip(left[i], right[i])
            ],
        ]


def _decisions(score):
    items = {i["id"]: i for i in score["items"] if i["id"] in TASKS}
    return {key: i["ok"] for key, i in items.items() if i["ok"] is not None}


def _result(slot, pair):
    run, score = pair
    items = {i["id"]: i for i in score["items"]}

    def grade(key):
        if key not in items or items[key]["ok"] is None:
            return None
        item = items[key]
        status = (
            "sim"
            if item["ok"]
            else item["stage"] + ("*" if item.get("inferred") else "")
        )
        return status if key == TASKS[0] else f"{status} ({item['acts']})"

    return [
        slot,
        *map(grade, TASKS),
        f"{score['correct']}/{score['tasks']}",
        run["totalTokens"],
        run["conversation"]["uncachedInputTokens"],
        run["withProbes"],
        ratio(run["totalTokens"], score["correct"]),
    ]


def _pair(label, a, b):
    """Parear pelos dois gabaritos. Se faltar recibo, só a decisão é comparável."""
    histories = sorted(a.keys() & b.keys())
    if not histories:
        return None
    scores = [
        {(s, key): ok for s in histories for key, ok in _decisions(side[s][1]).items()}
        for side in (a, b)
    ]
    common = scores[0].keys() & scores[1].keys()
    tasks = [i for i in common if i[1] != TASKS[0]]
    probes = [i for i in common if i[1] == TASKS[0]]

    def matched(keys):
        if keys:
            x, y = [sum(d[i] for i in keys) for d in scores]
            return f"{x} → {y} / {len(keys)}"

    costs = [total(side[s][0]["totalTokens"] for s in histories) for side in (a, b)]
    uncached = [
        total(side[s][0]["conversation"]["uncachedInputTokens"] for s in histories)
        for side in (a, b)
    ]
    per = [ratio(cost, sum(d[i] for i in tasks)) for cost, d in zip(costs, scores)]
    return [
        label,
        "".join(histories).upper(),
        matched(probes),
        matched(tasks),
        *costs,
        costs[1] - costs[0] if None not in costs else None,
        uncached[1] - uncached[0] if None not in uncached else None,
        *per,
    ]


def _base(now, old):
    def group(data, arm, rep=1):
        return {s: data[k] for s in "ab" if (k := f"l-{arm}-{rep}-quadros-{s}") in data}

    base = group(now, "b")
    pairs = [_pair("B da C1 → B atual", group(old, "b"), base)]
    for src, dest in [
        ("b", "r"),
        ("b", "c"),
        ("b", "j"),
        ("b", "p"),
        ("r", "c"),
        ("c", "j"),
        ("c", "p"),
    ]:
        pairs.append(
            _pair(f"{src.upper()} → {dest.upper()}", group(now, src), group(now, dest))
        )
    pairs.append(_pair("C 1ª → C 2ª", group(now, "c"), group(now, "c", 2)))
    return [row for row in pairs if row]


def _standard(rows):
    j = [
        (name, run, score)
        for name, (run, score) in rows
        if position(name).startswith("l-j-")
    ]
    p = sum(
        position(name) in EXTRA and bool(pair[1].get("posicao")) for name, pair in rows
    )
    measured = (
        f" P direto teve {p}/2 posições válidas."
        if p or any(position(name) in EXTRA for name, _ in rows)
        else " Sem tentativa direta de P."
    )
    if not j:
        return "Sem tentativa J." + measured
    notes = total(r["notes"]["runs"] for _, r, _ in j)
    labels = total(r["labels"]["runs"] for _, r, _ in j)
    ok = [position(name)[-1].upper() for name, _, score in j if score.get("posicao")]
    msg = (
        f"Em J, o total de pedidos de fundo nas tentativas foi {notes} para notas "
        f"e {labels} para rótulos. "
    )
    if notes == labels == 0:
        msg += "J também representa P"
        msg += f" em {' e '.join(sorted(ok))}." if ok else " só até onde foi observado."
        if len(ok) < 2:
            msg += " Falta ao menos um lado para o par de tarefas."
    else:
        msg += "Há trabalho de fundo. J não substitui P."
    return msg + measured


def _positions(data, samples):
    result = {}
    for key, pair in samples:
        run, score = pair
        model, arm = key.split("-")[:2]
        if run["arm"] != ARMS[arm] or run["model"] != "codex/" + MODELS[model]:
            raise ValueError("Modelo ou braço incompatível com a posição")
        if score.get("posicao") is None:
            continue
        if key != score["posicao"] or key in result or data.get(key, pair) != pair:
            raise ValueError("Posição de pressão repetida ou incompatível")
        c = run["calibration"]
        if (
            not score["pressure"]
            or not score["deliveryOK"]
            or score["panelTokens"] < 513000
            or c["window"] != 51300
            or c["compactions"] < 8
            or c["halved"] != c["compactions"]
            or c["inferred"]
            or c["unlocated"]
            or c["probeCompactions"]
            or run["status"] != "completed"
            or run["sessionsChanged"]
            or run["replacements"]
        ):
            raise ValueError("Pressão insuficiente em posição marcada como válida")
        result[key] = pair
    return result


def report(now, old, attempts, old_attempts=None):
    """Renderiza Markdown só para posições previstas. attempts inclui as sem posição válida."""
    if old_attempts is None:
        old_attempts = _reference()
    c1 = {slot: old_attempts[name] for slot, name in C1.items() if name in old_attempts}
    recent = [
        (name, pair)
        for name, pair in attempts.items()
        if pair[1].get("block") == "pressao" and position(name) in SLOTS
    ]
    recent.sort(
        key=lambda x: (SLOTS.index(position(x[0])), x[1][1].get("startedMs", 0), x[0])
    )
    now = _positions(now, ((position(k), pair) for k, pair in recent))
    old = _positions(old, c1.items())
    tried = {position(name) for name, _ in recent}
    prev = set(c1).intersection(MISSING)
    left = set(MISSING) - prev
    valid = set(now).intersection(SLOTS)
    out = StringIO()
    with redirect_stdout(out):
        print("# Pressão nos 20 quadros\n")
        split = (
            f"Passaram {len(prev & valid)}/{len(prev)} das interrompidas na campanha 1 (C1) e "
            f"{len(left & valid)}/{len(left)} das que ficaram sem rodada nela. "
            if prev and left
            else ""
        )
        print(
            f"Das nove posições do owner, tentamos {len(tried.intersection(MISSING))} e "
            f"validamos **{len(valid.intersection(MISSING))}/9**. {split}"
            "As interrupções ficam fora do placar de tarefas.\n"
        )
        print(
            "Janela de 51.300, limite de 51.100, esforço baixo. Exigimos entrega confirmada, "
            "513.000 tokens de quadros, ao menos oito compactações e queda de 50% ou mais "
            "em cada uma. Nos nomes, a indica Astra e l indica Luna. B é Busca, R acrescenta "
            "retomada, C é Completo, J inclui Lembranças e P é o padrão."
        )
        print("\n## Posições e tentativas\n")
        print(
            "Em C1, os dois nomes com v3 identificam a série de comparação. Os pilotos sem "
            "prefixo e as outras janelas ficaram de fora. B tem duas repetições antigas e "
            "só a primeira é a referência para a nova. O índice da queda exclui sondas."
        )
        headings = [
            "Tentativa",
            "Estado",
            "Volume",
            "Após abertura",
            "≥50% / total",
            "Mínima",
            "Primeira abaixo de 50%",
            "Conversa observada",
            "Segundos",
        ]
        _table(
            "Campanha 1",
            headings,
            [_attempt(C1[slot], pair) for slot, pair in c1.items()],
        )
        _table(
            "Nova medição", headings, [_attempt(name, pair) for name, pair in recent]
        )
        print(
            "\nO volume inclui a parcela confirmada após abertura, quando medida. "
            "A conversa soma entrada e saída observadas sem sondas nem manutenção, inclusive "
            "até o corte. Os segundos são de relógio por tentativa e podem se sobrepor."
        )
        luna = [
            score
            for name, (_, score) in recent
            if position(name).startswith("l-") and "completedPanels" in score
        ]
        if luna:
            panels = sum(s["completedPanels"] for s in luna)
            limited = sum(len(s["limitedPanels"]) for s in luna)
            missing = sum(len(s["missingReads"]) for s in luna)
            both = sum(
                len(set(s["missingReads"]) & set(s["limitedPanels"])) for s in luna
            )
            print(
                f"\nNo Luna houve {panels} turnos de quadro concluídos, "
                f"{limited} com registro de HTTP 429. Faltou leitura em {missing}, "
                f"dos quais {both} com 429. Inclui a base e as tentativas interrompidas. "
                "A sobreposição não permite atribuir o salto de leitura à limitação do provedor."
            )
        diag = []
        for name, (run, score) in recent:
            if score.get("posicao") or not score.get("items"):
                continue
            observations = {t["id"]: t for t in score["items"]}
            diag.append(
                [
                    name,
                    "sim" if score["deliveryOK"] else "não",
                    "sim" if score["panelTokens"] >= 513000 else "não",
                    *[
                        ("sim" if t["ok"] else t.get("stage"))
                        for t in (observations.get(k, {"ok": None}) for k in TASKS)
                    ],
                ]
            )
        if diag:
            _table(
                "Somente diagnóstico fora do placar",
                [
                    "Tentativa",
                    "Entrega integral",
                    "Dez janelas",
                    "Topázio",
                    "Decisão",
                    "Continuação",
                ],
                diag,
            )
            print(
                "\nO agente chegou até a prova, mas a trajetória não atendeu ao protocolo. O resultado não entra nas comparações de acerto, mesmo quando atinge o piso de dez janelas. A coluna de entrega verifica as leituras e os controles da série."
            )
        missing = [key for key in PRESSURE if key not in tried]
        if missing:
            print("\nSem tentativa nesta medição em " + ", ".join(missing) + ".")
        doses = [
            _doses(name, c1[position(name)][0], pair[0])
            for name, pair in recent
            if position(name) in c1
        ]
        if any(doses):
            _table(
                "Mesmo trecho de cada história, da C1 para agora",
                [
                    "Tentativa",
                    "Quadros",
                    "Avisos (bytes)",
                    "Cadernos (bytes)",
                    "Blocos (tokens estimados)",
                ],
                [r for r in doses if r],
            )
            print(
                "\nSomas de q01 até o último quadro concluído em comum, incluindo exposições "
                "no meio do turno. Os blocos já entram na conversa. A comparação não isola "
                "o efeito do tamanho do aviso sobre a queda."
            )
        print("\n## Qualidade e custo\n")
        print(
            "Topázio é sonda e Rubi é controle. A história A pede uma ação e a B exige retenção. "
            "A continuação não deve repetir a ação. Parênteses contam chamadas de ação. "
            "R, E, U e X na resposta indicam falha de recuperação, exposição, uso ou execução. "
            "O asterisco marca uma inferência. Um traço indica ausência de medida, "
            "inclusive continuação sem recibo prévio."
        )
        results = [_result("C1 " + k, old[k]) for k in C1 if k in old]
        results += [_result(k, now[k]) for k in SLOTS if k in valid]
        _table(
            "Posições válidas",
            [
                "Posição",
                "Topázio",
                "Decisão",
                "Continuação",
                "Tarefas",
                "Tokens",
                "Sem cache",
                "Bruto",
                "Por acerto",
            ],
            results,
        )
        print(
            "\nTokens e custo por acerto incluem a trajetória inteira, erros e manutenção. "
            "O bruto acrescenta as sondas. Sem cache mede a entrada da conversa principal."
        )
        pairs = _base(now, old)
        if pairs:
            _table(
                "Luna sobre os mesmos lados",
                [
                    "Par",
                    "Lados",
                    "Topázio",
                    "Tarefas",
                    "Tokens 1",
                    "Tokens 2",
                    "Δ tokens",
                    "Δ sem cache",
                    "Por acerto 1",
                    "Por acerto 2",
                ],
                pairs,
            )
            print(
                "\nCada par usa as tarefas válidas dos dois lados da comparação e cobra ambas "
                "as trajetórias inteiras. Salvo indicação de C1, B é sempre a base atual. "
                "C 1ª e C 2ª são repetições de C na nova medição. Uma diferença de um item não "
                "basta para concluir ganho."
            )
        print("\n### Padrão sob pressão · acréscimo do desenvolvimento\n")
        print(_standard(recent))
    return out.getvalue()
