"""Rodadas do protocolo sem alterar a porta. O modo padrão é simulado.

Usar a conta só depois das verificações e da autorização previstas no plano.
"""

from pathlib import Path
import jobs
import hashlib
import json

from live import changes, revision, import_case
from port import run, short, inspect_short, settings, HAIKU, LUNA
from pressure import adjusted_config, recalibrated, wider, spaced
from public import FORMAT, verified_script
from rehearsal import jobs_for

RESERVE_SHA = "35f9fe701c0f64ab9851547a66a05e1f4392f1acfacacb4eff788291e5a30eec"


def input_for(slug, arm, model, public_dir=None, private_script=None):
    cfg = settings()
    if slug in ("quadros-a", "quadros-b"):
        return recalibrated(slug[-1], arm), adjusted_config(arm)
    if slug in ("importacao-a", "importacao-b"):
        return list(import_case(slug[-1])), cfg
    if slug in ("revisao-a", "revisao-b"):
        return revision(slug[-1], arm), cfg
    if slug.startswith(("perda-", "troca-")) and slug[-1] in "ab":
        if model == HAIKU and slug.startswith("troca-"):
            raise ValueError("Troca começa no Codex")
        return changes(slug[-1], arm, slug.startswith("troca-")), cfg
    if slug.startswith("job-"):
        return jobs_for(arm, slug), cfg
    if slug.startswith(("beam-", "lme-")):
        if arm not in (
            "busca",
            "busca-retomada",
            "completo",
            "completo-lembrancas",
            "padrao",
            "padrao-sem-rotulos",
        ):
            raise ValueError("Histórico semeado invisível nesse braço")
        directory = Path(public_dir)
        gold = json.loads((directory / "gold.json").read_text())[slug]
        cfg["agent"]["instructions"] += FORMAT
        return verified_script(directory, slug, gold), cfg
    if slug == "reserva":
        if model == HAIKU:
            raise ValueError("A reserva só usa Codex")
        path = Path(private_script)
        if hashlib.sha256(path.read_bytes()).hexdigest() != RESERVE_SHA:
            raise ValueError("Reserva divergente")
        if any(
            json.loads(s)["event"] == "switch" for s in path.read_text().splitlines()
        ):
            raise ValueError("Troca recusada")
        return path, cfg
    raise ValueError("Caso desconhecido")


def checked_notes(root, servers):
    """O controle de manutenção é inicial. A curta de conversa se repete sempre."""
    first = Path(root) / "pre-l"
    if not (first / "run.json").exists():
        return False
    rows = [
        json.loads(line) for line in (first / "trace.jsonl").read_text().splitlines()
    ]
    if rows[0]["model"] != LUNA or rows[0]["arm"] != "completo" or rows[0]["fake"]:
        raise ValueError("Conferir controle inicial de notas")
    inspect_short(rows, servers)
    return True


def play(
    code,
    root,
    name,
    slug,
    arm,
    model=LUNA,
    *,
    public_dir=None,
    private_script=None,
    fake=True,
    servers=None,
):
    script, cfg = input_for(slug, arm, model, public_dir, private_script)
    if not fake and model == LUNA:
        cfg.update(turnTimeoutMs=360000)  # retentativas do provedor após 429
    if name.startswith("v4-") and slug.startswith("quadros-"):
        script, cfg = wider(slug[-1], arm)
    if name.startswith("v5-") and slug.startswith("quadros-"):
        script, cfg = spaced(slug[-1], arm)
    upkeep = arm.startswith("completo") or arm == "padrao"
    if not fake and model != HAIKU and upkeep and servers is None:
        raise ValueError("Conferir inventário de servidores da conta")
    # Uma rotina curta para o provedor de chegada nas trocas, antes da de partida.
    if slug.startswith("troca-"):
        control = run(code, root, "dest-" + name, short(), arm, HAIKU, cfg, fake=fake)
        print(name, "destino", json.dumps(inspect_short(control)), flush=True)
    if (
        not fake
        and model != HAIKU
        and arm.startswith("completo")
        and checked_notes(root, servers)
    ):
        # O teste de C não recebe idle. J mantém idle nos processos.
        # O fechamento do primeiro
        # pedido de notas continua obrigatório e é verificado acima.
        upkeep = False
    sample = jobs.labeled_short() if arm == "padrao" else short(upkeep)
    control = run(code, root, "s-" + name, sample, arm, model, cfg, fake=fake)
    expected = servers if model != HAIKU and upkeep else None
    print(name, "curta", json.dumps(inspect_short(control, expected)), flush=True)
    rows = run(code, root, name, script, arm, model, cfg, fake=fake)
    return rows
