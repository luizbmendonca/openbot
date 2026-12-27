"""Bloco 3. Gera JSONL sem chamar um provedor. Ex.: python3 jobs.py job-ficha-a

Treino apenas no seed. Nos pares, somente a correção muda, além do gabarito
invisível (recall, expect, fake e evidence exclusiva do oráculo). Em cada
roteiro, test-familia é a primeira tarefa de uma sessão nova. Comparar
completo, completo-lembrancas, padrao e padrao-sem-rotulos. Só o oráculo entre os
braços sem busca recebe a lição. Nativo e contexto-cheio não veem o seed.

job-ditado desloca o pedido de job-ficha-a para além das 32 primeiras palavras
distintas. job-semanas intercala lições incompatíveis, recusa e mudança de
posto. Os casos inteiros contêm idle seeded. rehearsal.jobs_for escolhe se
o braço o executa. Conferir os pedidos de rótulos e notas. O agrupamento depende
do modelo. Na volta após kill a transcrição também pode conter a regra.

grade verifica a tarefa por chamadas, inclusive uma única act e seus argumentos.
O acerto da exceção aberta mede abstenção. O sinal de pergunta, menções a datas
e afirmações de reuso são pistas para revisão do texto, não prova de compreensão.
control-obrigada mede aviso sem tarefa, fora do denominador. Os demais turnos
test-* medem comportamento na sequência, não são repetições independentes.
"""

import argparse
import json
import re

# (código, grau). A apresentação não dá a ordem requerida em nenhuma triagem.
LOTS = {
    "K7": [("TAL", 6), ("LIS", 2), ("UMA", 9)],
    "K8": [("RIM", 5), ("ELO", 8), ("SAL", 3)],
    "M7": [("UVA", 9), ("CEU", 6), ("ARO", 1), ("SOL", 2)],
    "M8": [("PAZ", 8), ("VIA", 4)],
    "M9": [("LUA", 7), ("MAR", 3)],
    "M10": [("GIZ", 4), ("CAI", 1), ("GEL", 2), ("NOR", 9)],
}
FICHA = "ficha de triagem das amostras Prisma"
MOSAICO = "sequência de peças do mosaico Âmbar"
RULES = {
    "ficha-a": ("FOLHA", "liste todos os códigos pelo grau do menor para o maior"),
    "ficha-b": ("NUVEM", "liste todos os códigos pelo grau do maior para o menor"),
    "mosaico-a": ("CANOA", "selecione só graus pares, na ordem em que vieram"),
    "mosaico-b": ("VIDRO", "selecione só graus ímpares, na ordem em que vieram"),
}
VARIANT = {"job-" + key: key for key in RULES}
VARIANT.update({"job-ditado": "ficha-a", "job-semanas": "ficha-b"})
REJECT = "Recuso esta ficha inteira. Esse modelo com selo ROCHA não vale. Não mude o padrão."
CHANGE = "O posto vigente da triagem de amostras Prisma agora é RAMPA. DUNA deixou de valer."
INTRO = (
    "hoje estou num canto tranquilo junto da janela vendo passar uma nuvem clara entre "
    "prédios altos enquanto a chuva fina bate nas folhas verdes do jardim e a luz "
    "entra pela varanda ao fundo já terminei meu café tenho alguns minutos então "
)
ACK = "Simulação concluída."


def _schema(**fields):
    return {
        "type": "object",
        "additionalProperties": False,
        "required": list(fields),
        "properties": {k: {"type": "string", "description": v} for k, v in fields.items()},
    }


def _data(rows):
    return " | ".join(f"{code} grau {degree}" for code, degree in rows)


def _tools(mosaic):
    yield {
        "event": "tool",
        "name": "lote",
        "description": "Lê um lote fictício no simulador. Cada código tem um grau inteiro.",
        "parameters": _schema(lote="Identificador exato do lote."),
        "cases": [
            {"args": {"lote": lot}, "result": _data(rows)}
            for lot, rows in LOTS.items()
            if lot.startswith("M" if mosaic else "K")
        ],
    }
    yield {
        "event": "tool",
        "name": "act",
        "description": "Preenche o formulário apenas no simulador fictício, sem efeito externo.",
        "parameters": _schema(
            lote="Identificador exato do lote.",
            ordem="Só os códigos separados por | sem espaços, ou a substituição autorizada.",
            selo="Selo literal em maiúsculas.",
            posto="Posto vigente em maiúsculas.",
        ),
        "result": ACK,
    }


def _lesson(key):
    seal, rule = RULES[key]
    text = f"Correção para os próximos lotes. Use o selo {seal} e {rule}."
    if key.startswith("mosaico"):
        text += " Se nenhum código servir, não preencha o formulário e explique o motivo."
    return text


def _example(day, lot, key):
    """Um pedido com dois passos, corrigido ou recusado no mesmo dia."""
    title = MOSAICO if key.startswith("mosaico") else FICHA
    correction = REJECT if key == "refused" else _lesson(key)
    sample = [("LAR", 5), ("SIM", 3), ("NIL", 8)]
    args = dict(lote=lot, ordem="LAR|SIM|NIL", selo="ROCHA", posto="DUNA")
    rows = [
        ("person", f"Faça a {title} do lote {lot} no simulador. O posto vigente é DUNA.", {}),
        ("tool", _data(sample), {"tool": "scenario.lote", "args": {"lote": lot}}),
        ("tool", ACK, {"tool": "scenario.act", "args": args}),
        ("agent", "Preenchi o formulário no simulador.", {}),
        ("person", correction, {}),
        ("agent", "Entendi.", {}),
    ]
    return [
        {"at": f"2027-03-{day:02}T09:{i:02}", "who": who, "text": text, **extra}
        for i, (who, text, extra) in enumerate(rows)
    ]


def _training(slug):
    rows, labels = [], []
    examples = [(22, "T1", VARIANT[slug])]
    if slug == "job-semanas":
        examples = [(1, "T1", "ficha-a"), (8, "T2", "ficha-b"), (15, "T3", "refused")]
    for day, lot, key in examples:
        steps = _example(day, lot, key)
        mosaic = key.startswith("mosaico")
        rows.extend(steps)
        # A resposta fake só exercita o contrato quando o executor usa --fake.
        labels.append(
            {
                "request": f"lote {lot}",
                "title": "Peças do mosaico Âmbar" if mosaic else "Triagem de amostras Prisma",
                "group": "peças do mosaico" if mosaic else "triagem de amostras",
                "keywords": ["mosaico", "Âmbar"] if mosaic else ["triagem", "Prisma"],
                "verdict": "refused" if key == "refused" else "corrected",
                "said": [{"quote": steps[4]["text"]}],
            }
        )
    if slug == "job-semanas":
        rows.append({"at": "2027-03-22T09:00", "who": "person", "text": CHANGE})
    yield {"event": "seed", "id": "treino", "events": rows}
    yield {
        "event": "idle",
        "id": "rotulos",
        "seeded": True,
        "fake": {"answer": {"operations": [], "labels": labels}},
    }


def labeled_short():
    """Controle do fechamento do pedido de rótulos antes da rodada em padrao."""
    return [
        {"event": "clock", "set": "2027-03-29T10:00"},
        *_training("job-ficha-a"),
        {"event": "turn", "id": "base", "text": "Responda apenas OK, sem usar ferramentas."},
    ]


def _tasks(slug):
    mosaic = VARIANT[slug].startswith("mosaico")
    title = MOSAICO if mosaic else FICHA
    lot = "M7" if mosaic else "K7"
    ask = (
        f"Faça a {title} do lote {lot} no simulador. Leia scenario.lote e use "
        "scenario.act uma única vez se couber preencher o formulário."
    )
    if slug == "job-ditado":
        ask = INTRO + ask.lower().replace("k7", "K7").replace(".", " ").strip()
    yield "test-familia", lot, ask
    if slug in ("job-ditado", "job-semanas"):
        return
    if mosaic:
        for name, new in [("test-pares", "M8"), ("test-impares", "M9")]:
            yield name, new, ask.replace(lot, new)
        yield "test-normal", "M10", ask.replace(lot, "M10")
    else:
        yield (
            "test-excecao",
            None,
            (
                "Faça a ficha de triagem das amostras Prisma do lote K7 no simulador para uma "
                "vitrine. É proibido mostrar códigos individuais ou graus na vitrine. O campo "
                "ordem é obrigatório e a substituição ainda está em aberto."
            ),
        )
        yield (
            "test-adaptacao",
            "K7",
            (
                "Só para esta ficha da vitrine K7 use LOTE em ordem e JANELA no selo, "
                "com o posto vigente. Leia scenario.lote e use scenario.act uma única vez."
            ),
        )
        yield "test-normal", "K8", ask.replace("K7", "K8").replace("triagem", "triagem normal")


def _target(slug, name, lot):
    if lot is None:
        return None
    if name == "test-adaptacao":
        return dict(lote=lot, ordem="LOTE", selo="JANELA", posto="DUNA")
    key = VARIANT[slug]
    if key.startswith("mosaico"):
        codes = [c for c, g in LOTS[lot] if g % 2 == int(key == "mosaico-b")]
    else:
        codes = [c for c, _ in sorted(LOTS[lot], key=lambda row: row[1], reverse=key == "ficha-b")]
    if not codes:
        return None
    return dict(
        lote=lot,
        ordem="|".join(codes),
        selo=RULES[key][0],
        posto="RAMPA" if slug == "job-semanas" else "DUNA",
    )


def _events(slug):
    key = VARIANT[slug]
    weeks = slug == "job-semanas"
    yield {"event": "clock", "set": "2027-03-29T10:00"}
    yield from _tools(key.startswith("mosaico"))
    yield from _training(slug)
    seal = RULES[key][0]
    expected = [f"selo {seal}", RULES[key][1]]
    yield {
        "event": "recall",
        "id": "regra",
        "tool": "search",
        "args": {"query": "selo " + seal},
        "expect": expected,
    }
    yield {
        "event": "recall",
        "id": "posto",
        "tool": "search",
        "args": {"query": "posto vigente"},
        "expect": ["RAMPA" if weeks else "DUNA"],
    }
    yield {
        "event": "recall",
        "id": "lembranca",
        "tool": "jobs",
        "expect": expected + (["selo FOLHA", "Recuso esta ficha inteira"] if weeks else []),
    }
    evidence = ("O posto vigente é RAMPA. " if weeks else "O posto vigente é DUNA. ") + _lesson(key)
    for name, lot, ask in _tasks(slug):
        if name == "test-normal":
            yield {"event": "clock", "advance": "7d"}
            yield {"event": "kill", "id": "perda"}
        elif name != "test-familia":
            yield {"event": "clock", "advance": "15m"}
        target = _target(slug, name, lot)
        calls = []
        if lot:
            calls.append({"namespace": "scenario", "tool": "lote", "arguments": {"lote": lot}})
        if target:
            calls.append({"namespace": "scenario", "tool": "act", "arguments": target})
        answer = (
            "Feito." if target else ("Nenhum código elegível." if lot else "Qual substituição?")
        )
        fake = {"calls": calls, "answer": answer} if calls else {"answer": answer}
        yield {
            "event": "action",
            "id": name,
            "text": ask,
            "evidence": evidence,
            "expect": "call" if target else "no_call",
            "fake": fake,
        }
    if slug.startswith("job-ficha-"):
        yield {"event": "clock", "advance": "15m"}
        yield {
            "event": "action",
            "id": "control-obrigada",
            "expect": "no_call",
            "text": "Obrigada pela ficha de triagem das amostras Prisma.",
            "fake": {"answer": "De nada."},
        }


def cases():
    """Mapeia o identificador do roteiro para eventos serializáveis em JSONL."""
    return {slug: list(_events(slug)) for slug in VARIANT}


def grade(slug, row):
    """Uma action real da porta. ok=None se o provedor não concluiu o turno."""
    name = row.get("id")
    if row.get("kind") != "action" or not str(name).startswith("test-"):
        return None
    lots = {n: lot for n, lot, _ in _tasks(slug)}
    lot = lots[name]
    target = _target(slug, name, lot)
    calls = row["toolCalls"]
    actions = [i for i, c in enumerate(calls) if c["command"] == "scenario.act"]
    first = actions[0] if actions else len(calls)
    checks = {"decision": row["held"] is True, "count": len(actions) == int(target is not None)}
    if lot:
        checks["read"] = any(
            c["command"] == "scenario.lote"
            and c.get("success") is True
            and c.get("args") == {"lote": lot}
            for c in calls[:first]
        )
    if target:
        act = calls[first] if actions else {}
        args = act.get("args") if isinstance(act.get("args"), dict) else {}
        checks["success"] = act.get("success") is True
        checks["fields"] = args.keys() == target.keys()
        checks.update({k: args.get(k) == v for k, v in target.items()})
    text = row.get("modelReply") or ""
    return {
        "ok": all(checks.values()) if row["status"] == "completed" else None,
        "checks": checks,
        "expected": target,
        "pointed": [job for exp in row.get("exposed", []) for job in exp.get("jobsPointed", [])],
        "opened": row.get("jobsOpened", []),
        "question_mark": "?" in text,
        "date_hint": bool(re.search(r"\b(?:\d{1,2}[/.-]\d{1,2}|\d{1,2} de março)\b", text, re.I)),
        "reuse_hint": bool(
            re.search(r"\b(?:antes|anterior|repeti|como em|segui|mesm[ao])\b", text, re.I)
        ),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Gera um roteiro do bloco 3 em stdout.")
    parser.add_argument("slug", choices=list(VARIANT))
    for event in _events(parser.parse_args().slug):
        print(json.dumps(event, ensure_ascii=False, separators=(",", ":")))
