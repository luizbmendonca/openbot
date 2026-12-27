"""Controle de custo do primeiro pedido ao Astra, sem texto da conversa ou chamadas de rede."""

from contextlib import redirect_stdout
from io import StringIO
from statistics import median

from matrix import ARMS, MODELS
from metrics import TOOLS, table
from retest import FIRST


_NAMES = {
    "n": "Nativo",
    "b": "Busca",
    "r": "Retomada",
    "c": "Completo",
    "j": "Completo com lembranças",
    "p": "Padrão",
    "s": "Padrão sem rótulos",
}


def _samples(positions, attempts, *, previous):
    # Na campanha 1 a soma era uma curta sem posição na matriz. Na nova medição
    # a tentativa aprovada tem posição própria e pode ter um prefixo de repetição.
    cells = {k: v for k, v in positions.items() if k in FIRST}
    for name, pair in attempts.items():
        _, score = pair
        slot = name.removeprefix("curta-") if previous else score.get("posicao")
        if slot not in FIRST or "neutralOK" not in score:
            continue
        if cells.setdefault(slot, pair) != pair:
            raise ValueError("Duas medições para o mesmo pedido neutro")

    groups = {}
    for slot in FIRST:
        if slot not in cells:
            continue
        run, score = cells[slot]
        _, arm, repetition = slot.split("-")
        if (
            run["arm"] != ARMS[arm]
            or run["model"] != "codex/" + MODELS["a"]
            or run["status"] != "completed"
            or run["callsNotCompleted"]
            or run["mismatches"]
            or len(run["routes"]) != 1
            or run["routes"][0]["kind"] != "turn"
            or run["routes"][0]["id"] != "base"
            or type(score["neutralOK"]) is not bool
            or type(score["firstInput"]) is not int
        ):
            raise ValueError("Controle neutro incompatível com o protocolo")
        groups.setdefault(arm, {})[repetition] = dict(
            first=score["firstInput"],
            ok=score["neutralOK"],
            tools=sum(len(run["routes"][0][key]) for key in TOOLS),
            total=run["totalTokens"],
            **run["conversation"],
        )
    return groups


def _mid(group, key):
    values = [entry[key] for entry in group.values()]
    return median(values) if values and None not in values else None


def _distance(group, baseline):
    if group.keys() != baseline.keys() or not group:
        return None
    return _mid(group, "first") - _mid(baseline, "first")


def _fmt(value, signed=False):
    if value is None:
        return "—"
    sign = "+" if signed and value > 0 else ""
    return sign + f"{value:,.1f}".removesuffix(".0").translate(str.maketrans(",.", ".,"))


def _compare(arm, prior, current):
    before, after = prior.get(arm, {}), current.get(arm, {})
    a, b = _mid(before, "first"), _mid(after, "first")
    x = _distance(before, prior.get("n", {}))
    y = _distance(after, current.get("n", {}))
    matched = bool(before and before.keys() == after.keys())
    return [
        _NAMES[arm],
        _fmt(a),
        _fmt(b),
        _fmt(b - a if matched else None, True),
        _fmt(x, True),
        _fmt(y, True),
        _fmt(y - x if matched and None not in (x, y) else None, True),
    ]


def _cost(arm, group, campaign):
    return [
        _NAMES[arm],
        campaign,
        f"{sum(entry['ok'] for entry in group.values())}/{len(group)}",
        *(_fmt(group.get(rep, {}).get("first")) for rep in ("1", "2")),
        *(
            _fmt(_mid(group, key))
            for key in (
                "inputTokens",
                "cachedInputTokens",
                "uncachedInputTokens",
                "outputTokens",
                "total",
            )
        ),
        sum(entry["tools"] for entry in group.values()),
    ]


def report(now, old, attempts, old_attempts):
    """Devolve o Markdown das duas passagens do controle neutro em cada campanha."""
    current = _samples(now, attempts, previous=False)
    prior = _samples(old, old_attempts, previous=True)
    arms = [arm for arm in _NAMES if arm in prior or arm in current]
    out = StringIO()
    with redirect_stdout(out):
        print("## Custo do primeiro pedido no Astra\n")
        print(
            "Uma soma em perfil novo, com duas passagens previstas em ordens inversas. "
            "C1 é a campanha 1 e C2 é a nova medição. O traço indica dado ausente ou "
            "repetições incompatíveis. Padrão e Padrão sem rótulos estrearam em C2."
        )
        table(
            "Entrada da primeira requisição em tokens",
            [
                "Braço",
                "C1",
                "C2",
                "Δ C2 − C1",
                "Sobre Nativo em C1",
                "Sobre Nativo em C2",
                "Δ sobre Nativo",
            ],
            [_compare(arm, prior, current) for arm in arms],
        )
        print(
            "\nA última coluna subtrai a diferença para o Nativo de C1 da diferença para o "
            "Nativo de C2. Assim, uma mudança comum a todos os braços não aparece como custo "
            "adicional da memória."
        )
        table(
            "Repetições e custo do turno",
            [
                "Braço",
                "Campanha",
                "Certas",
                "1ª entrada R1",
                "1ª entrada R2",
                "Entrada",
                "Cache",
                "Sem cache",
                "Saída",
                "Total",
                "Ferramentas",
            ],
            [
                _cost(arm, group[arm], campaign)
                for arm in arms
                for campaign, group in (("C1", prior), ("C2", current))
                if arm in group
            ],
        )
        print(
            "\nR1 e R2 mostram as entradas iniciais de cada passagem. Os demais valores em "
            "tokens são medianas. Total inclui entrada, saída e eventual trabalho de fundo. "
            "Ferramentas soma as chamadas nas passagens. O cache pode atravessar perfis. "
            "Esta amostra mede a abertura da sessão e não permite estimar o custo por turno "
            "de uma conversa longa nem isolar o tamanho do caderno."
        )
    return out.getvalue()
