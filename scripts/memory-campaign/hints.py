"""Isola o seletor de lembranças com histórico fixo e provedor simulado."""

import argparse
from pathlib import Path

from jobs import cases, FICHA
from port import run, LUNA, settings


def sample():
    training = cases()["job-ficha-a"]
    steps = training[: next(i for i, e in enumerate(training) if e.get("id") == "test-familia")]
    request = f"Faça a {FICHA} do lote K7 no simulador."
    words = (
        "pedra papel tesoura vidro piano sanfona violino flauta tambor órgão gaita "
        "prato espelho jarra mesa janela cama pente cadeado cebola garfo cinza abelha "
        "cadeira madeira tapete porta violão sofá esponja chá estojo chave"
    ).split()
    texts = {
        "pedido": request,
        "agradecimento": f"Obrigada pela {FICHA}.",
        "sem-tarefa": f"Não faça a {FICHA} hoje.",
        "controle": "Obrigada pela ajuda.",
        "saudacao": "Oi, Prisma!",
        "tema": "Prisma",
        "tema-curto": "Triagem Prisma",
        "pedir-antes": request + " " + " ".join(words),
        "repeticao": "janela " * 33 + request,
    }
    for n in (8, 12, 13, 14, 15, 16, 24, 32, 33):
        texts[f"prefixo-{n:02}"] = " ".join(words[:n]) + " " + request
    for key, text in texts.items():
        steps.append(dict(event="turn", id=key, text=text, fake=dict(answer="OK")))
    return steps


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("code", type=Path)
    cli.add_argument("root", type=Path)
    a = cli.parse_args()
    for label, agent in [("controle", "Íris"), ("homonimo", "Prisma")]:
        cfg = settings()
        cfg["agent"]["name"] = agent
        for order in ("direta", "inversa"):
            script = sample()
            if order == "inversa":
                at = next(i for i, e in enumerate(script) if e["event"] == "turn")
                script[at:] = reversed(script[at:])
            run(
                a.code,
                a.root,
                "aviso-" + label + "-" + order,
                script,
                "completo-lembrancas",
                LUNA,
                cfg,
                fake=True,
            )


if __name__ == "__main__":
    main()
