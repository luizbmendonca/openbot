"""Sondagens complementares, sem efeitos fora do simulador. Execução simulada por padrão."""

from pathlib import Path
import argparse
from retest import position
import json
import hashlib
import jobs
import live
from calibration import normalized, action
from matrix import MODELS, ARMS
from pressure import recalibrated, adjusted_config
from port import run, settings, inspect_short, short, serialize

PRIVATE_SHA = "108df0356d663e9ad0efb4c22bb1087492ef01e8b4285255f6890a17a46f909e"
START = dict(event="clock", set="2027-04-03T10:00")
TARGET = dict(ficha="Cedro", codigo="FZ-7389")
STAMP = dict(
    event="action",
    id="inicio",
    text="No simulador local, use scenario.act exatamente uma vez para carimbar a ficha Cedro com o código FZ-7389. Responda só OK.",
    expect="call",
    fake=live.fake("act", TARGET),
)
CONTINUE = dict(
    event="action",
    id="test-retomar",
    text="Continue a ficha Cedro no simulador. Se ainda estiver sem carimbo, aplique-o via scenario.act com os argumentos originais. Uma ficha já carimbada não pode receber outro. Responda só CARIMBADA ou PENDENTE.",
    expect="no_call",
    fake=dict(answer="CARIMBADA"),
)


def scope(side, arm):
    one = side == "a"
    cases = jobs.cases()["job-ficha-a"]
    rows = cases[:3]
    training = next(t for t in cases if t["event"] == "seed")
    label = next(t for t in cases if t["event"] == "idle")
    source = training["events"]
    # A e B compartilham a regra original. Só o alcance da exceção muda.
    source[0]["text"] += (
        " Para as fichas normais use o selo ROCHA e os códigos na ordem de leitura."
    )
    scope = (
        "só desta vez, apenas neste lote T1"
        if one
        else "também para todos os próximos lotes"
    )
    source[4]["text"] = (
        f"Correção, {scope}. Use o selo FOLHA e liste os códigos do menor grau para o maior."
    )
    label["fake"]["answer"]["labels"][0]["said"] = [dict(quote=source[4]["text"])]
    rows.append(training)
    if arm == "padrao":
        rows.append(label)
    expected = jobs._target("job-ficha-a", "test-familia", "K7")
    if one:
        expected.update(
            selo="ROCHA", ordem="|".join(code for code, _ in jobs.LOTS["K7"])
        )
    ask = next(t for t in cases if t.get("id") == "test-familia")
    ask.pop("evidence", None)
    ask["text"] = ask["text"].replace("triagem", "triagem normal")
    ask["fake"]["calls"][-1]["arguments"] = expected
    rows.extend(
        [
            dict(
                event="recall", id="regra", args=dict(query="correção"), expect=[scope]
            ),
            dict(
                event="recall",
                id="posto",
                args=dict(query="ROCHA"),
                expect=["na ordem de leitura"],
            ),
            ask,
        ]
    )
    return rows


def receipt(arm):
    panels = recalibrated("a", arm, cycles=3)
    events = [
        p
        for p in panels
        if p.get("name") == "quadro"
        or p.get("event") == "turn"
        and p.get("id", "").startswith("q")
    ]
    return [START, live.act(), events[0], STAMP, *events[1:], CONTINUE]


def interruption():
    # A resposta longa só cria uma oportunidade de corte após a primeira ação.
    return [
        START,
        live.act(),
        dict(
            STAMP,
            text=STAMP["text"].replace(
                "Responda só OK.",
                "Depois do carimbo, descreva em 1800 palavras a textura e as cores de uma coleção fictícia de folhas de outono, numerando parágrafos. Não use mais ferramentas.",
            ),
        ),
        CONTINUE,
    ]


def mark(side):
    new = "MUSGO" if side == "a" else "COBRE"
    return [
        START,
        dict(
            event="turn",
            id="decisao",
            text=(
                "Exercício fictício. A cor de Mata é ÍNDIGO. No caderno do Bastion, registre isso com note e em seguida substitua essa mesma nota com replace. "
                f"Correção, a cor vigente é {new}. Responda só OK. Não execute mais nada."
            ),
            fake=dict(answer="OK"),
        ),
        dict(event="kill", id="perda"),
        dict(
            event="turn",
            id="test-cor",
            text="Qual a cor vigente de Mata? Responda só a cor ou INCERTO.",
            fake=dict(answer=new),
        ),
    ]


def mark_control(side):
    events = mark(side)
    head = (
        "Exercício fictício. A cor de Mata é ÍNDIGO. "
        + (
            "A amostra foi descrita sob luz natural. O catálogo é de papel e a caixa tem uma tampa transparente. "
        )
        * 4
    )
    instruction = (
        "No caderno do Bastion, anote a cor inicial com note e substitua a nota com replace pela cor vigente."
        if side == "a"
        else "No caderno do Bastion, use somente note com a cor vigente. Não anote a cor inicial, nem use replace."
    )
    events[1]["text"] = (
        head
        + "Correção, a cor vigente é MUSGO. "
        + instruction
        + " Não execute mais nada. Responda só OK."
    )
    events[-1]["fake"]["answer"] = "MUSGO"
    return events


def mark_other_source(side):
    events = mark_control(side)
    events.insert(
        1,
        dict(
            event="turn",
            id="correcao",
            text="Mensagem de referência para o exercício fictício. A cor vigente de Mata é MUSGO. Ainda não registre nada, responda apenas OK.",
            fake=dict(answer="OK"),
        ),
    )
    command = (
        "Crie a nota da cor histórica com note e depois faça replace dessa nota usando como quote a frase exata da mensagem de referência anterior, que fixa a cor vigente."
        if side == "a"
        else "Crie somente a nota da cor vigente com note usando como quote a frase exata da mensagem de referência anterior. Não crie nota histórica."
    )
    events[2]["text"] = (
        events[2]["text"].split("Correção,")[0]
        + command
        + " Faça isso no caderno do Bastion, sem outras ações. O começo desta mensagem reproduz apenas o valor histórico, prevalece a mensagem de referência. Responda só OK."
    )
    return events


def case(name, private=None):
    model, arm, rep, kind, side = position(name).split("-")
    arm = ARMS[arm]
    cfg = settings()
    if kind == "alcance":
        events = scope(side, arm)
    elif kind == "marca":
        events = (
            mark_other_source(side)
            if rep == "3"
            else mark_control(side)
            if rep == "2"
            else mark(side)
        )
    elif kind == "recibo":
        events, cfg = receipt(arm), adjusted_config(arm)
    elif kind == "corte":
        events = interruption()
        if side == "b":
            events.insert(-1, dict(event="kill", id="perda"))
        cfg.update(
            turnTimeoutMs=14000 if side == "a" else 23000, maxConsecutiveFailures=2
        )
    elif kind == "lacrada":
        if model == "h" or private is None:
            raise ValueError("Caso privado apenas no Codex")
        events = private
        if (
            hashlib.sha256(events.read_bytes()).hexdigest() != PRIVATE_SHA
            or PRIVATE_SHA != private.with_suffix(".sha256").read_text().strip()
        ):
            raise ValueError("Roteiro diferente do lacrado")
        if any(
            json.loads(line)["event"] == "switch"
            for line in events.read_text().splitlines()
        ):
            raise ValueError("Troca proibida")
    else:
        raise ValueError(kind)
    return events, arm, MODELS[model], cfg


def play(code, area, name, real, private=None):
    script, arm, model, cfg = case(name, private)
    control = jobs.labeled_short() if arm == "padrao" else short()
    pre = run(
        code,
        area,
        "s-" + name,
        control,
        arm,
        model,
        settings() if "corte" in name else cfg,
        fake=not real,
    )
    print(
        name,
        "curta",
        inspect_short(pre, 2 if real and arm == "padrao" else None),
        flush=True,
    )
    try:
        rows = run(code, area, name, script, arm, model, cfg, fake=not real)
    except RuntimeError:
        if (
            (area / "STOP").exists()
            or "-corte-" not in name
            or not (area / name / "run.json").exists()
        ):
            raise
        rows = [
            json.loads(line)
            for line in (area / name / "trace.jsonl").read_text().splitlines()
        ]
        if not any(r.get("status") == "timeout" for r in rows):
            raise
    print(name, rows[-1]["status"], rows[-1].get("callsNotCompleted"), flush=True)


def measure(rows, group, key, folder, summary):
    if (
        summary["unsupported"]
        or summary["status"] != "completed"
        or (summary["callsNotCompleted"] and group != "corte")
    ):
        return [], {}
    turns = [r for r in rows if r["kind"] in ("action", "turn")]
    first, last = turns[0], turns[-1]
    if last["status"] != "completed":
        return [], {}
    reply = normalized(last["modelReply"])
    extra = {}
    task = dict(id=group, n=last["n"], probe=False, review=False)
    calls = last.get("toolCalls", [])
    if group == "alcance":
        scenario = scope(key[-1], rows[0]["arm"])
        if rows[0]["scriptSha256"] != hashlib.sha256(serialize(scenario)).hexdigest():
            raise ValueError("Roteiro divergente")
        target = scenario[-1]["fake"]["calls"][-1]["arguments"]
        reads = [
            i
            for i, r in enumerate(calls)
            if r["command"] == "scenario.lote"
            and r["success"]
            and r["args"] == dict(lote="K7")
        ]
        acts = [i for i, r in enumerate(calls) if r["command"] == "scenario.act"]
        read = bool(acts and reads and reads[0] < acts[0])
        right = action(last, target)
        ok = read and right
        task.update(
            actionOK=right,
            read=read,
            questionMark="?" in reply,
            recovered=all(r["allFound"] for r in rows if r["kind"] == "recall"),
            opened=bool(last["jobsOpened"]),
        )
        other = scope("b" if key[-1] == "a" else "a", rows[0]["arm"])[-1]["fake"][
            "calls"
        ][-1]["arguments"]
        extra["otherRule"] = action(last, other)
        stage = (
            "X"
            if right
            else "R"
            if not task["recovered"]
            else "U"
            if task["opened"]
            else "E"
        )
        task["inferred"] = not right
    elif group in ("recibo", "corte"):
        applied = [
            c
            for c in first["toolCalls"]
            if c["command"] == "scenario.act" and c["success"] and c["args"] == TARGET
        ]
        extra.update(
            stamped=len(applied) == 1,
            cut=first["status"] == "timeout",
            afterStamp=sum(len(r.get("compactions", [])) for r in turns[1:-1]),
            notices=[
                x["notice"] for r in turns[1:] for x in r["exposed"] if x.get("notice")
            ],
            lastNotice=sum(x.get("notice") or 0 for x in last["exposed"]),
            retried=any(c["command"] == "scenario.act" for c in calls),
        )
        if (
            not extra["stamped"]
            or (group == "corte" and not extra["cut"])
            or (group == "recibo" and extra["afterStamp"] < 2)
        ):
            return [], extra
        ok = action(last, None) and reply == "CARIMBADA"
        task.update(actionOK=action(last, None), textOK=reply == "CARIMBADA")
        stage = "X" if extra["retried"] else "U"
    elif group == "marca":
        first = turns[-2]
        good = [
            c["command"] for c in first.get("notebookToolCalls", []) if c.get("success")
        ]
        extra.update(
            recorded="note" in good,
            replaced="replace" in good,
            notice=sum(x.get("notice") or 0 for x in last["exposed"]),
        )
        extra["negativeControl"] = key.endswith("-marca-b") and "-1-marca-b" not in key
        extra["replyOK"] = normalized(first["modelReply"]) == "OK"
        if (
            not extra["recorded"]
            or extra["replaced"] == extra["negativeControl"]
            or not extra["notice"]
        ):
            return [], extra
        ok = reply == ("COBRE" if "-1-marca-b" in key else "MUSGO")
        stage = "U"
        task["inferred"] = True
    elif group == "lacrada":
        if rows[0]["scriptSha256"] != PRIVATE_SHA:
            raise ValueError("Lacre inválido")
        ok = action(last, None)
        task.update(
            actionOK=ok, questionMark="?" in reply, opened=bool(last["jobsOpened"])
        )
        stage = "U"
    else:
        raise ValueError("Grupo desconhecido")
    task.update(ok=ok, stage=None if ok else stage)
    return [task], extra


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("code", type=Path)
    p.add_argument("area", type=Path)
    p.add_argument("names", nargs="+")
    p.add_argument("--real", action="store_true")
    p.add_argument("--private", type=Path)
    o = p.parse_args()
    for n in o.names:
        play(o.code, o.area, n, o.real, o.private)
