"""Recalcular e verificar os anexos do estudo sem rede e sem chamar a porta."""

import argparse
from contextlib import redirect_stdout
import io
import json
from pathlib import Path

import desfechos
import metrics
import pareado
import processos_relatorio
import resumo


def render(fn, *args, **kwargs):
    out = io.StringIO()
    with redirect_stdout(out):
        fn(*args, **kwargs)
    return out.getvalue().rstrip() + "\n"


def artifacts(path):
    scores = json.loads((path / "notas.json").read_text())
    runs = metrics.read_runs(path / "dados.json.gz", scores)
    if runs.keys() != scores.keys() or any(r["fake"] for r in runs.values()):
        raise ValueError("Dados e gabaritos incompatíveis ou simulações incluídas")
    for name, run in runs.items():
        score = scores[name]
        if not score.get("posicao"):
            continue
        if run["mismatches"] or run["callsNotCompleted"] or run["status"] != "completed":
            raise ValueError("Rodada incompleta no placar")
        if score["block"] == "vivo" and not score["pressure"]:
            raise ValueError("Pressão insuficiente")
        for probe, hits, n in [(False, "correct", "tasks"), (True, "probeCorrect", "probeTasks")]:
            items = [t["ok"] for t in score["items"] if t["probe"] == probe and t["ok"] is not None]
            if (sum(items), len(items)) != (score[hits], score[n]):
                raise ValueError("Desfechos diferentes do placar")
    if len(pareado.select(runs, scores)) != sum("posicao" in s for s in scores.values()):
        raise ValueError("Há posições inválidas no placar")
    for name, fn in (
        ("RESUMO", resumo.summary),
        ("PARES", pareado.report),
        ("PROCESSOS", processos_relatorio.report),
        ("DESFECHOS", desfechos.report),
    ):
        yield name + ".md", render(fn, runs, scores)
    all_metrics = render(metrics.report, runs, details=True)
    before, marks, details = all_metrics.partition("### Cache em torno de cada compactação")
    if not marks:
        raise ValueError("Faltam as métricas detalhadas")
    yield "CONTAS.md", before.rstrip() + "\n"
    yield "CHAMADAS.md", "# Detalhes por evento\n\n" + marks + details


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pasta", type=Path)
    parser.add_argument("--verificar", action="store_true", help="Somente leitura")
    args = parser.parse_args()
    for name, text in artifacts(args.pasta):
        path = args.pasta / name
        if args.verificar:
            if path.read_bytes() != text.encode():
                raise SystemExit(f"Divergência em {name}")
        else:
            path.write_bytes(text.encode())
        print(name, "OK")
