"""Ensaio das entradas pela porta com provedores simulados. Nunca usa conta real."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import os

import jobs
import live
import public
from port import LUNA, run, settings


def jobs_for(arm, slug):
    # Só semanas já pedia notas em completo na primeira campanha.
    labels = arm in ("padrao", "completo-lembrancas")
    idle = labels or (arm == "completo" and slug == "job-semanas")
    processes = labels or arm == "padrao-sem-rotulos"
    return [
        ev
        for ev in jobs.cases()[slug]
        if (processes or ev.get("tool") != "jobs") and (idle or ev["event"] != "idle")
    ]


def battery(folder):
    # Apenas o transporte e as medições mecânicas, sem estimar preço nem eficácia.
    for arm in live.ALL:
        for side in "ab":
            yield (
                f"quadros-{side}-{arm}",
                live.live(side, arm, forced=True),
                arm,
                settings(850000, 800000) if arm == "contexto-cheio" else settings(46000, 42800),
            )
    for arm in ("completo", "completo-lembrancas", "padrao", "padrao-sem-rotulos"):
        for slug in jobs.cases():
            yield f"{slug}-{arm}", jobs_for(arm, slug), arm, settings()
    for arm in ("busca", "busca-retomada", "completo"):
        for side in "ab":
            for switch in (False, True):
                name = "troca" if switch else "perda"
                yield f"{name}-{side}-{arm}", live.changes(side, arm, switch), arm, settings()
    for stem, gold in json.loads((folder / "gold.json").read_text()).items():
        config = settings()
        config["agent"]["instructions"] += public.FORMAT
        yield stem, public.verified_script(folder, stem, gold), "busca", config


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("code", type=Path)
    args.add_argument("folder", type=Path)
    args.add_argument("root", type=Path)
    arg = args.parse_args()
    os.umask(0o077)
    arg.root.mkdir(mode=0o700)

    def play(item):
        name, script, arm, config = item
        rows = run(arg.code, arg.root, name, script, arm, LUNA, config, fake=True)
        print(name, rows[-1]["status"], flush=True)

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(play, battery(arg.folder)))


if __name__ == "__main__":
    main()
