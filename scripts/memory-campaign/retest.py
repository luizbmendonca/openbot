"""Nova medição. Sem --real só executa com provedor simulado."""

import argparse
from pathlib import Path
import json
import re

from execute import play
from matrix import MODELS, ARMS
from port import run, neutral, settings

MISSING = ["a-c-1-quadros-a"] + [
    f"l-{k}-quadros-{side}" for k in ("c-1", "c-2", "j-1", "r-1") for side in "ab"
]
PRESSURE = MISSING + [f"l-b-1-quadros-{side}" for side in "ab"]
PROCESSES = [
    f"{m}-{a}-{rep}-job-{kind}-{side}"
    for m in "lah"
    for a in "cp"
    for rep in (1, 2)
    for kind in ("ficha", "mosaico")
    for side in "ab"
] + [
    f"l-{a}-1-job-{kind}-{side}"
    for a in "sj"
    for kind in ("ficha", "mosaico")
    for side in "ab"
]
RESERVED = [f"l-{a}-{rep}-reserva" for a in "brp" for rep in (1, 2)]
PUBLIC = [
    f"l-{arm}-1-{family}-{num:02d}"
    for arm in "bc"
    for family in ("lme", "beam")
    for num in range(1, 9)
]
PUBLIC += [f"l-{arm}-1-{slug}-cf" for arm in "bc" for slug in ("lme-02", "beam-06")]
FIRST = [
    f"neutra-{a}-{rep}"
    for rep, order in ((1, "nbrcjps"), (2, "spjcrbn"))
    for a in order
]
PLAN = PRESSURE + PROCESSES + RESERVED + PUBLIC + FIRST
EXTRA = [f"l-p-1-quadros-{side}" for side in "ab"]


def position(name):
    return re.sub(r"^r[0-9]+-", "", name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("code", type=Path)
    parser.add_argument("area", type=Path)
    parser.add_argument("cases", type=Path)
    parser.add_argument("runs", nargs="+")
    parser.add_argument("--real", action="store_true")
    parser.add_argument("--servers", type=int)
    parser.add_argument("--reserve", type=Path)
    args = parser.parse_args()
    for name in args.runs:
        key = position(name)
        if key not in PLAN + EXTRA:
            raise ValueError("Posição não prevista")
        if key in FIRST:
            arm = key.split("-")[1]
            rows = run(
                args.code,
                args.area,
                name,
                neutral(),
                ARMS[arm],
                MODELS["a"],
                settings(),
                fake=not args.real,
            )
        else:
            model, a, _, slug = key.split("-", 3)
            if key in EXTRA:
                refs = [
                    f
                    for f in args.area.glob("*/trace.jsonl")
                    if position(f.parent.name) == key.replace("-p-", "-j-")
                ]
                if not any(
                    json.loads(line)["kind"] == "upkeep"
                    and json.loads(line).get("usage")
                    for ref in refs
                    for line in ref.read_text().splitlines()
                ):
                    raise ValueError("Não duplicar custo de trabalho idêntico")
            try:
                rows = play(
                    args.code,
                    args.area,
                    name,
                    slug,
                    ARMS[a],
                    MODELS[model],
                    public_dir=args.cases,
                    private_script=args.reserve,
                    fake=not args.real,
                    servers=args.servers,
                )
            except RuntimeError:
                meta = args.area / name / "run.json"
                if (
                    not (args.area / "STOP").exists()
                    and meta.exists()
                    and json.loads(meta.read_text())["invalidPressure"]
                ):
                    print(name, "queda ou volume insuficiente", flush=True)
                    continue
                raise
        print(
            name,
            rows[-1]["status"],
            rows[-1]["calls"],
            rows[-1]["nativeCompactions"],
            flush=True,
        )


if __name__ == "__main__":
    main()
