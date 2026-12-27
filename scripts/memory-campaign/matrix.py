"""Plano congelado antes da matriz. Retorne os nomes das rodadas, sem executar modelos."""

from port import LUNA, ASTRA, HAIKU

ARMS = dict(
    n="nativo",
    o="oraculo",
    f="contexto-cheio",
    b="busca",
    r="busca-retomada",
    c="completo",
    j="completo-lembrancas",
    p="padrao",
    s="padrao-sem-rotulos",
)
MODELS = dict(l=LUNA, a=ASTRA, h=HAIKU)


def plan():
    # Cada linha é uma comparação. Com limite de tempo, conservar os pares e
    # parar antes de começar a próxima linha. A ordem dentro da linha pode variar.
    yield "vivo", "l", "brcj", ("quadros-a", "quadros-b")
    yield "vivo", "l", "nof", ("quadros-b",)
    yield "vivo", "a", "nc", ("quadros-a",)
    yield "publico", "l", "bc", tuple(f"{s}-{i:02}" for s in ("lme", "beam") for i in range(1, 9))
    yield "pares", "l", "bc", ("lme-02-cf", "beam-06-cf")
    yield "publico", "a", "bc", ("lme-02", "beam-06")
    yield "pares", "a", "bc", ("lme-02-cf", "beam-06-cf")
    yield "processos", "l", "bcj", ("job-ficha-a", "job-ficha-b", "job-mosaico-a", "job-mosaico-b")
    yield "processos", "l", "cj", ("job-ditado", "job-semanas")
    yield "processos", "a", "cj", ("job-ficha-a", "job-ficha-b")
    yield "retomada", "l", "brc", ("perda-a", "perda-b", "troca-a", "troca-b")
    yield "processos", "h", "cj", ("job-ficha-a", "job-ficha-b")
    yield "reserva", "l", "nbc", ("reserva",)
    yield "vivo-r2", "l", "nbc", ("quadros-a", "quadros-b")
    yield "processos-r2", "l", "cj", ("job-ficha-a", "job-ficha-b")


def names():
    for block, model, arms, slugs in plan():
        for arm in arms:
            for slug in slugs:
                rep = 2 if block.endswith("-r2") else 1
                yield f"{model}-{arm}-{rep}-{slug}", block


if __name__ == "__main__":
    for name, block in names():
        print(block, name)
