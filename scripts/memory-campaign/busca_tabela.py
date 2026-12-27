"""Comparação pública da busca do Luna. Usa apenas os eventos e indicadores já publicados."""

from collections import Counter, defaultdict
import re

from metrics import table, total


_POSITION = re.compile(r"l-([bc])-1-((lme|beam)-0[1-8])(-cf)?")
_GROUP = {"lme": "LongMemEval", "beam": "BEAM 1M", "cf": "Derivados"}
_SECOND = {
    None: "—",
    "shorter": "menor",
    "different": "outra",
    "same": "igual",
    "filters": "filtros",
    "invalid": "?",
}


def _read(pair):
    run, score = pair
    (item,) = score["items"]
    if type(item["ok"]) is not bool or type(item["literal"]) is not bool:
        raise ValueError("Resultado público sem pontuação")
    tools = Counter(c["command"] for r in run["routes"] for c in r["memoryToolCalls"])
    return dict(
        hit=int(item["ok"]),
        literal=int(item["literal"]),
        exposed=int(all(item["exposed"])),
        searches=tools["search"],
        opened=tools["open"],
        retried=int(tools["search"] >= 2),
        tokens=run["totalTokens"],
        uncached=run["conversation"]["uncachedInputTokens"],
    )


def _diff(previous, current):
    return f"{current - previous:+d}" if None not in (previous, current) else None


def _pair(previous, current):
    return f"{previous} → {current}" if None not in (previous, current) else None


def _fraction(hits, count):
    return f"{hits}/{count}" if count else None


def _summary(name, arm, rows):
    before, after, _ = zip(*rows)
    n = len(rows)

    def measure(key, *, rate=False, delta=False):
        old, now = [total(row[key] for row in records) for records in (before, after)]
        if rate:
            return _pair(_fraction(old, n), _fraction(now, n))
        return _diff(old, now) if delta else _pair(old, now)

    # Nestes itens, o único gabarito literal da campanha 1 era UNKNOWN.
    tags = [(a["literal"], h["unknown"]) for a, _, h in rows if h["abstention"]]
    return [
        name,
        arm,
        measure("literal", rate=True),
        measure("hit", rate=True),
        measure("exposed", rate=True),
        measure("searches"),
        measure("opened"),
        measure("retried", rate=True),
        _pair(
            _fraction(sum(a for a, _ in tags), len(tags)),
            _fraction(sum(b for _, b in tags), len(tags)),
        ),
        measure("tokens"),
        measure("tokens", delta=True),
        measure("uncached", delta=True),
    ]


def _cost(name, arm, rows):
    def measure(idx):
        refusals = [row[idx]["hit"] for row in rows if row[2]["abstention"]]
        hits = sum(row[idx]["hit"] for row in rows)
        tokens = total(row[idx]["tokens"] for row in rows)
        return (
            _fraction(sum(refusals), len(refusals)),
            round(tokens / hits, 2) if hits and tokens is not None else None,
        )

    (old, old_price), (new, new_price) = map(measure, (0, 1))
    return [name, arm, _pair(old, new), old_price, new_price]


def _notices(name, arm, rows):
    hints = [h for _, _, h in rows]
    warnings = [h for h in hints if h["firstWarned"]]
    second = Counter(h["second"] for h in hints)
    return [
        name,
        arm,
        _fraction(sum(h["warned"] for h in hints), sum(h["searches"] for h in hints)),
        _fraction(len(warnings), sum(h["searches"] > 0 for h in hints)),
        _fraction(sum(h["searches"] >= 2 for h in warnings), len(warnings)),
        *(second[k] for k in ("shorter", "different", "filters", "same")),
        *(
            sum(h[k] for h in hints)
            for k in ("fewer", "reword", "unfilter", "sumCheck", "onlyCurrent")
        ),
    ]


def _detail(slug, arm, a, b, h):
    def value(key):
        return _pair(a[key], b[key])

    marked = slug in ("beam-01", "beam-02", "beam-07")
    words = h["words"][:2]
    if any(n is not None and type(n) is not int for n in words):
        raise ValueError("Tamanho de consulta inválido")
    length = " → ".join(str(n) if n is not None else "?" for n in words)
    return [
        slug + (" †" if marked else "") + (" ‡" if h["abstention"] else ""),
        arm,
        value("hit"),
        value("searches"),
        value("opened"),
        ("sim" if h["firstWarned"] else "não") if h["searches"] else None,
        length or None,
        _SECOND[h["second"]],
        h["sumCheck"],
        (int(h["partialTotal"]) if h["partialTotal"] is not None else None),
        int(h["unknown"]),
        _diff(a["tokens"], b["tokens"]),
        _diff(a["uncached"], b["uncached"]),
    ]


def report(now, old):
    """Imprime apenas pares válidos da mesma pergunta e braço, derivados em painel próprio."""
    groups = defaultdict(list)
    questions = defaultdict(list)
    originals = []
    clear = []
    pairs = []
    for pos in sorted(now):
        match = _POSITION.fullmatch(pos)
        if not match:
            continue
        if pos not in old:
            raise ValueError("Falta a base da campanha 1 para uma posição pública")
        arm, slug, dataset, derivative = match.groups()
        a, b = _read(old[pos]), _read(now[pos])
        h = now[pos][1]["search"]
        if h["searches"] != b["searches"] or len(h["words"]) != b["searches"]:
            raise ValueError("Contagens de busca divergentes")
        if not derivative:
            originals.append((a, b, h))
            if slug not in ("beam-01", "beam-02", "beam-07"):
                clear.append((a, b, h))
        elif pos[:-3] in now:
            pair = [int(_read(d[pos])["hit"] and _read(d[pos[:-3]])["hit"]) for d in (old, now)]
            pairs.append([slug, arm.upper(), _pair(*pair)])
        key = "cf" if derivative else dataset
        groups[key, arm.upper()].append((a, b, h))
        questions[bool(derivative)].append(_detail(slug + (derivative or ""), arm.upper(), a, b, h))

    print("## Busca no histórico semeado do Luna\n")
    if not groups:
        print("Nenhuma posição pública pareada.")
        return
    print(
        "Campanha 1 → nova medição, na mesma pergunta e braço. B é Busca e C é Completo. "
        "Contam as chamadas do agente, incluindo tentativas sem sucesso. As consultas de controle ficam fora. "
        "Os deltas subtraem a campanha 1. O traço indica ausência de medida."
    )
    available = [
        (_GROUP[key], arm, groups[key, arm])
        for key in _GROUP
        for arm in ("B", "C")
        if (key, arm) in groups
    ]
    if originals:
        available.append(("Originais", "B + C", originals))
    if clear:
        available.append(("Sem os três ambíguos", "B + C", clear))
    table(
        "Perguntas em comum",
        [
            "Conjunto",
            "Braço",
            "Literal",
            "Revisto",
            "Exposto",
            "Buscas",
            "Aberturas",
            "Com 2ª busca",
            "UNKNOWN nas abstenções",
            "Tokens",
            "Δ tokens",
            "Δ entrada sem cache",
        ],
        [_summary(*g) for g in available],
    )
    print(
        "\nExposto exige todos os trechos literais de referência. Em abstenções, são pistas incompletas. "
        "UNKNOWN segue a normalização do teste. Tokens somam entrada e saída."
    )
    table(
        "Avisos e segunda consulta na nova medição",
        [
            "Conjunto",
            "Braço",
            "Com aviso / buscas",
            "Aviso na 1ª / perguntas com busca",
            "2ª após aviso / avisos na 1ª",
            "Menor",
            "Outra",
            "Filtros",
            "Igual",
            "Pede menos palavras",
            "Pede outra escrita",
            "Pede sem filtros",
            "Pede conferência",
            "Só turno atual",
        ],
        [_notices(*g) for g in available],
    )
    print(
        "\nMenor tem menos palavras. Outra muda o texto com igual ou maior número de palavras. "
        "Filtros indica mudança só de período ou tipo. Igual ignora mudança de limite. "
        "Essas classes cobrem as segundas buscas legíveis, com ou sem aviso. "
        "Chamadas próximas podem ter ocorrido em paralelo. A ordem não comprova influência. "
        "Uma busca pode trazer vários avisos. Só turno atual conta quando o produto identifica "
        "apenas a pergunta em curso, o que o agente acabou de dizer ou ambos."
    )
    table(
        "Custo por acerto e abstenção após revisão",
        [
            "Conjunto", "Braço", "Absteve-se quando devia",
            "Tokens por acerto C1", "Tokens por acerto atual",
        ],
        [_cost(*g) for g in available],
    )
    print(
        "\nA abstenção revista também aceita uma resposta que declare a falta de evidência "
        "e explique o que foi encontrado, sem inventar o dado pedido. O custo por acerto "
        "inclui o custo dos erros no conjunto. Sem acerto, o quociente fica indefinido."
    )
    if pairs:
        table(
            "Acertou o original e o derivado juntos",
            ["Par", "Braço", "C1 → agora"],
            sorted(pairs),
        )
        print("\nCada par muda um dígito do histórico e mantém a pergunta. Os derivados não entram no total dos originais.")
    for derived, title in ((False, "Originais"), (True, "Controles derivados")):
        if questions[derived]:
            table(
                title,
                [
                    "Item",
                    "Braço",
                    "Acerto revisto",
                    "Buscas",
                    "Aberturas",
                    "Aviso na 1ª",
                    "Palavras",
                    "2ª busca",
                    "Conferências pedidas",
                    "Subtotal",
                    "UNKNOWN",
                    "Δ tokens",
                    "Δ entrada sem cache",
                ],
                sorted(questions[derived]),
            )
    print(
        "\nA partir de Aviso na 1ª, as colunas anteriores aos deltas descrevem a nova medição. "
        "Palavras mostra o tamanho das duas primeiras buscas. Subtotal sinaliza um valor isolado igual a uma soma "
        "incompleta conhecida em lme-03 ou lme-07, sujeito a revisão. "
        "† identifica referência ambígua ou contraditória já discutida na campanha 1. ‡ marca as abstenções esperadas."
    )
