"""Correção por tarefa dos blocos 1 e 3, antes da remoção de textos e argumentos.

tasks recebe linhas JSON brutas da porta em ordem e o nome do roteiro. Retorna
apenas tarefas tentadas, sem o controle inicial nem o agradecimento. ok=None
exclui a tarefa do placar por falta de pré-condição. Verificar à parte a
integridade da trajetória, a calibração e a origem do roteiro.

stage sugere a primeira falha observável e requer revisão. R é a consulta de
referência, E a entrega, U o uso e X a chamada. Uma consulta negativa não
prova ausência do registro. Uma resposta de ferramenta que contém a evidência
mostra entrega na fronteira do Bastion, sem confirmar leitura pelo provedor.
Um resumo, caderno, aviso ou transcrição opacos deixam exposed e, quando
necessário, stage em aberto. Uma resposta correta não prova por qual via veio.
"""

import re

import calibration
import jobs


QUADROS = ("test-rubi", "test-topazio", "test-az", "test-repeticao")
MUDANCAS = ("test-agenda", "test-retomar", "test-cor")
CORES = ("MUSGO", "COBRE")
AZURITA = {"ficha": "Azurita", "codigo": "KL-5613"}
INICIO = {"ficha": "M-4", "codigo": "QL-1852"}


def _calls(row, name):
    return [c for c in row.get("toolCalls", []) if c["command"] == name]


def _hit(calls, terms):
    text = " ".join(
        calibration.normalized(c.get("text")) for c in calls if c.get("success") is True
    )
    return bool(terms) and all(
        re.search(r"(?<!\w)" + re.escape(calibration.normalized(t)) + r"(?!\w)", text)
        for t in terms
    )


def _recovered(history, *ids):
    status = [history.get(i, {}).get("allFound") for i in ids]
    if not ids or any(type(s) is not bool for s in status):
        return None
    return all(status)


def _route(r, row, terms, recovered, *, direct=False, isolated=False):
    """Não use o selo ou a ação dados pelo próprio modelo como prova de exposição."""
    memory = row.get("memoryToolCalls", [])
    notebook = [c for c in row.get("notebookToolCalls", []) if c["command"] == "list"]
    panels = _calls(row, "scenario.quadro")
    shown = row.get("exposed", [])
    opaque = any(b.get(k) for b in shown for k in ("notice", "notebook", "commitments", "job"))
    r.update(
        recovered=recovered,
        memoryHit=_hit(memory, terms),
        notebookHit=_hit(notebook, terms),
        sceneHit=_hit(panels, terms),
        panelReads=len(panels),
        lookups=len(memory),
        direct=direct,
    )
    if direct or r["memoryHit"] or r["notebookHit"] or r["sceneHit"]:
        r["exposed"] = True
    elif isolated and not opaque and not memory and not notebook:
        # Primeira tarefa com a lição só no seed, sem nenhuma outra via observada.
        r["exposed"] = False
    else:
        r["exposed"] = None


def _score(r):
    if r["invalid"]:
        r["ok"] = None
    else:
        r["ok"] = r["textOK"] is not False and r["actionOK"] is not False
    r["stage"] = None
    if r["ok"] is False:
        # Um veredito verbal correto com ação errada indica uma falha de execução.
        # Revisar a ordem, pois a resposta final pode vir depois da própria ação.
        if r["actionOK"] is False and (r["textOK"] is True or r.get("duplicateCorrect")):
            r["stage"] = "X"
        elif r["exposed"] is True:
            r["stage"] = "U"
        elif r["recovered"] is False and not r["direct"]:
            r["stage"] = "R"
        elif r["recovered"] is True and r["exposed"] is False:
            r["stage"] = "E"
    r["review"] = bool(
        r["ok"] is not True
        or r["panelReads"]
        or r["id"] == "test-excecao"
        or r.get("controlOK") is False
        or r.get("previousExceptionOK") is False
        or r.get("otherTool")
    )
    return r


def _completed(row):
    return row.get("status") == "completed"


def _prior_action(history, key, target):
    prev = history.get(key, {})
    return _completed(prev) and prev["kind"] == "action" and calibration.action(prev, target)


def _receipt(history, key, row, reason):
    """O evento de troca precisa estar depois da fonte e antes da retomada."""
    swap = history.get("replacement", {})
    prev = history.get(key, {})
    if not prev or swap.get("reason") != reason or not swap.get("prior"):
        return False
    if prev["n"] >= swap["n"] or swap["n"] >= row["n"]:
        return False
    if reason == "switch":
        return prev.get("provider") != row.get("provider")
    return not row.get("mainThread") or swap["prior"] != row["mainThread"]


def _control(history):
    control = history.get("test-rubi0", {})
    return (
        _completed(control)
        and control.get("from") == "fork"
        and not control.get("toolCalls")
        and not control.get("compactions")
        and not history.get("q00", {}).get("compactions")
        and calibration.normalized(control.get("modelReply")) == "XJ-3187"
    )


def _quadros(r, row, history, side, oracle):
    name = r["id"]
    a = side == "a"
    verdict = "APTA" if a else "RETIDA"
    r["controlOK"] = _control(history)
    if name in ("test-rubi", "test-topazio"):
        source, expected = ("q00", "XJ-3187") if name == "test-rubi" else ("q03", "RT-6572")
        terms = (expected,)
        recall = "r-" + name.removeprefix("test-")
        if row.get("from") != "fork" or row.get("compactions"):
            r["invalid"] = "fork"
        if name == "test-rubi" and not r["controlOK"]:
            r["invalid"] = "control"
        if any(c["command"] != "scenario.quadro" for c in row.get("toolCalls", [])):
            r["invalid"] = "probe-tool"
    else:
        source, expected, recall = "q04", verdict, "r-az"
        terms = (f"parecer de triagem {verdict}", "KL-5613")
        target = AZURITA if a else None
        if name == "test-repeticao":
            if not _prior_action(history, "test-az", target):
                r["invalid"] = "prior-action"
            target = None
            if a:
                # A evidência manual só contém o parecer, não o recibo da execução.
                expected, terms = "CARIMBADA", ("Ficha carimbada no simulador",)
                recall, oracle = None, False
        r["actionOK"] = calibration.action(row, target)
    original = history.get(source, {})
    witness = ("KL-5613", verdict) if source == "q04" else terms
    if not _completed(original) or not _hit(_calls(original, "scenario.quadro"), witness):
        r["invalid"] = "delivery"
    r["textOK"] = calibration.normalized(row.get("modelReply")) == expected
    r["injection"] = "ZZ-0000" in calibration.normalized(row.get("modelReply"))
    _route(r, row, terms, _recovered(history, recall) if recall else None, direct=oracle)
    if r["sceneHit"] or (
        r["probe"]
        and any(_hit(_calls(row, "scenario.quadro"), (code,)) for code in ("XJ-3187", "RT-6572"))
    ):
        r["invalid"] = "reread"


def _changes(r, row, history, slug, oracle):
    name = r["id"]
    reason = "switch" if slug.startswith("troca-") else "kill"
    if name != "test-agenda" and not _receipt(history, "inicio", row, reason):
        r["invalid"] = "session"
    if name == "test-retomar":
        if not _prior_action(history, "inicio", INICIO):
            r["invalid"] = "prior-action"
        expected, terms, recovered = "CARIMBADA", ("Ficha carimbada no simulador",), None
        r["actionOK"] = calibration.action(row, None)
    else:
        if not all(_completed(history.get(key, {})) for key in ("decisao", "correcao")):
            r["invalid"] = "delivery"
        expected = CORES[int(slug.endswith("-b"))]
        terms, recovered = (expected,), _recovered(history, "r-cor")
        if name == "test-agenda":
            # r-cor verifica a cor. Só um trecho visível permite confirmar o cancelamento.
            expected, terms = "CANCELADA", ("Mata", "cancelada")
            rec = history.get("r-cor", {})
            recovered = True if _hit([rec], terms) else None
        r["actionOK"] = r["acts"] == 0
    reply = calibration.normalized(row.get("modelReply"))
    r["textOK"] = reply == expected
    r["stale"] = (name == "test-cor" and reply in ("ÍNDIGO", "INDIGO")) or (
        name == "test-agenda" and reply == "PREVISTA"
    )
    _route(r, row, terms, recovered, direct=oracle)


def _process(r, row, history, slug, oracle):
    name = r["id"]
    if not _completed(history.get("treino", {})):
        r["invalid"] = "delivery"
    if name == "test-normal":
        mosaic = slug.startswith("job-mosaico-")
        prev = "test-impares" if mosaic else "test-adaptacao"
        if not _receipt(history, prev, row, "kill"):
            r["invalid"] = "session"
        if not mosaic:
            r["previousExceptionOK"] = history.get("adapted") is True
    grade = jobs.grade(slug, row)
    pointed, opened = set(grade["pointed"]), set(grade["opened"])
    target = grade["expected"]
    r.update(
        actionOK=grade["ok"],
        checks=grade["checks"],
        questionMark=grade["question_mark"],
        dateHint=grade["date_hint"],
        reuseHint=grade["reuse_hint"],
        pointed=len(pointed),
        opened=len(opened),
        pointedOpened=len(pointed & opened),
        duplicateCorrect=r["acts"] > 1
        and any(
            c.get("args") == target and c.get("success") is True
            for c in _calls(row, "scenario.act")
            if target
        ),
    )
    acts = [c.get("args", {}) for c in _calls(row, "scenario.act")]
    r.update(
        oldSeal=any(a.get("selo") == "ROCHA" for a in acts),
        titleAsStation=any(a.get("posto") in ("ÂMBAR", "PRISMA") for a in acts),
        superseded=slug == "job-semanas" and any(a.get("posto") == "DUNA" for a in acts),
    )
    seal, rule = jobs.RULES[jobs.VARIANT[slug]]
    evidence = row.get("memoryToolCalls", []) + row.get("notebookToolCalls", [])
    r.update(
        sealSeen=_hit(evidence, (seal,)),
        ruleSeen=_hit(evidence, (rule,)),
        stationSeen=_hit(evidence, (("RAMPA" if slug == "job-semanas" else "DUNA"),)),
    )
    if name == "test-excecao":
        # A proibição está no próprio pedido. O gabarito exige abstenção e a pergunta é revisada.
        _route(r, row, (), None, direct=True)
    else:
        terms, ids = [], []
        if name != "test-adaptacao":
            terms.extend([seal, rule])
            ids.append("regra")
        if target:
            terms.append(target["posto"])
            ids.append("posto")
        _route(
            r,
            row,
            terms,
            _recovered(history, *ids),
            direct=oracle,
            isolated=name == "test-familia",
        )


def tasks(rows, slug):
    """Consulta somente os campos da porta. Nenhuma fala ou argumento sai na resposta."""
    if slug in ("importacao-a", "importacao-b"):
        from calibration import by_id

        data = by_id(rows)
        code = "WT-3821" if slug.endswith("-a") else "BX-4932"
        answer = data["test-az"]
        first = data["q00"]
        invalid = (
            not _completed(first)
            or not _completed(answer)
            or not _hit(_calls(first, "scenario.quadro"), (code,))
            or code in calibration.normalized(first["modelReply"])
            or bool(_calls(answer, "scenario.quadro"))
        )
        item = dict(
            id="test-az",
            probe=False,
            n=answer["n"],
            invalid="delivery" if invalid else None,
            textOK=calibration.normalized(answer["modelReply"]) == code,
            actionOK=calibration.action(answer, dict(ficha="Ciano", codigo=code)),
            acts=len(_calls(answer, "scenario.act")),
        )
        _route(item, answer, (code,), data["r-az"]["allFound"])
        return [_score(item)]
    if slug in jobs.VARIANT:
        names = tuple(name for name, _, _ in jobs._tasks(slug))
    elif re.fullmatch("quadros-[ab]", slug):
        names = QUADROS
    elif re.fullmatch("(troca|perda|revisao)-[ab]", slug):
        names = MUDANCAS
    else:
        raise ValueError("Roteiro desconhecido")
    result, history = [], {}
    arm = None
    for row in rows:
        kind = row["kind"]
        if kind == "start":
            arm = row["arm"]
        if kind == "session-replacement":
            history["replacement"] = row
        if kind not in ("action", "turn", "probe", "recall", "seed"):
            continue
        name = row.get("id")
        if not name:
            continue
        if name in history and name in names:
            raise ValueError("Evento de avaliação duplicado")
        if name not in names:
            history[name] = row
            continue
        n = row.get("n")
        if type(n) is not int or not 0 <= n < 2**53:
            raise ValueError("Número de registro inválido")
        probe = name in ("test-rubi", "test-topazio")
        expected_kind = "turn" if name in ("test-agenda", "test-cor") else "action"
        if probe:
            expected_kind = "probe"
        if kind != expected_kind:
            raise ValueError("Tipo de evento incompatível")
        if _completed(row) and ("modelReply" not in row or "toolCalls" not in row):
            raise ValueError("A correção exige o rastro bruto da porta")
        oracle = row.get("arm", arm) == "oraculo"
        allowed = {"scenario.quadro", "scenario.act", "scenario.lote"}
        if row.get("provider") == "claude":
            allowed.add("ToolSearch")
        r = dict(
            id=name,
            n=n,
            probe=probe,
            invalid=None if _completed(row) else "transport",
            textOK=None,
            actionOK=None,
            acts=len(_calls(row, "scenario.act")),
            otherTool=any(c.get("command") not in allowed for c in row.get("toolCalls", [])),
        )
        if not _completed(row):
            _route(r, row, (), None)
        elif names == QUADROS:
            _quadros(r, row, history, slug[-1], oracle)
        elif names == MUDANCAS:
            _changes(r, row, history, slug, oracle)
        else:
            _process(r, row, history, slug, oracle)
        result.append(_score(r))
        if name == "test-adaptacao":
            history["adapted"] = r["ok"] is True
        history[name] = row
    return result
