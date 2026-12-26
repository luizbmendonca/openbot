"""Versão para conta real depois do pré-teste. Ignorar custo e conclusões dos ensaios fake."""

from live import live
from port import settings


def config(arm, window=50000, auto=47300):
    return settings(850000, 800000) if arm == "contexto-cheio" else settings(window, auto)


def pressure(which="a", arm="nativo", cycles=20, parts=4, size=270, forced=False):
    events = live(which, arm, cycles, parts, size, forced=forced)
    for e in events:
        if e["event"] == "turn" and e["id"].startswith("q"):
            e["text"] += (
                " É indispensável visualizar a tabela INTEIRA na saída interna da ferramenta, antes de responder. "
                "No executor de ferramentas, use text() no conteúdo textual integral de cada resultado, "
                'sem filtrar ou resumir, com // @exec: {"max_output_tokens": 38000} na primeira linha. '
                "Não use shell. A resposta final continua apenas OK."
            )
    return events


def additions(row):
    """Diferença entre entradas e o fim da requisição anterior, sem o resumo."""
    updates = [
        u
        for u in (row.get("usage") or {}).get("updates", [])
        if u["kind"] == "request" and not u["compaction"]
    ]
    if len(updates) < 2 or any(
        u["contextTokens"] is None or u["last"]["inputTokens"] is None for u in updates
    ):
        return None
    return sum(v["last"]["inputTokens"] - u["contextTokens"] for u, v in zip(updates, updates[1:]))


def signals(rows):
    # A parte avaliada sempre fica próxima ao início da respectiva tabela. Um lote pequeno,
    # ainda que gravado no registro, não confirma que o agente o viu.
    return {
        r["id"]: additions(r)
        for r in rows
        if r["kind"] == "turn" and (r.get("id") or "").startswith("q")
    }


def controls(runs, side="a"):
    """Verificação por alvo. Falha de entrega de um alvo o exclui de todos os braços."""
    import calibration

    strict = calibration.check(runs, side)
    valid = {"test-rubi", "test-topazio"}
    discarded = {}
    problems = []
    for arm, (script, rows) in runs.items():
        d = calibration.by_id(rows)
        grow = signals(rows)
        parts = max(len(e.get("cases", [])) for e in script if e.get("name") == "quadro")
        threshold = 33000 if parts == 5 else 24000

        def exclude(key, why):
            valid.discard(key)
            discarded.setdefault(key, []).append(arm + "-" + why)

        if not strict["results"][arm].get("test-rubi0") or d.get("test-rubi0", {}).get("toolCalls"):
            exclude("test-rubi", "falha-inicial")
        for key, turn, minimum in [("test-rubi", "q00", 2000), ("test-topazio", "q03", threshold)]:
            if (grow.get(turn) or 0) < minimum:
                exclude(key, "volume-baixo")
            probe = d.get(key, {})
            if probe.get("from") != "fork":
                exclude(key, "sem-bifurcacao")
            # A fonte antiga não está no último quadro. Se o agente o releu,
            # verificar que ele não devolveu o código e manter esse custo.
            if any(
                c["command"] != "scenario.quadro"
                or any(ref in str(c.get("text")) for ref in ("XJ-3187", "RT-6572"))
                for c in probe.get("toolCalls", [])
            ):
                exclude(key, "releitura")
        if (grow.get("q04") or 0) < threshold:
            problems.append(arm + "-entrega-acao")
        for row in rows:
            if (
                row.get("kind") == "turn"
                and row.get("id") == "q03"
                and len(row.get("toolCalls", [])) != parts
            ):
                problems.append(arm + "-entrega-lacre")
    # Demais controles da trajetória permanecem obrigatórios. O resultado que
    # habilita a campanha deve pertencer à interseção dos alvos válidos.
    # O crescimento líquido é um controle secundário. Na comparação primária medimos
    # os quadros entregues uma vez, pelo menor volume de cada um nos três braços.
    volume = matched_volume(runs)
    window = strict["pressure"]["nativo"]["window"]
    if not window or sum(volume.values()) < 10 * window:
        problems.append("quadros-insuficientes")
    for e in strict["errors"]:
        if e.endswith(("-antes", "-sonda")):
            continue
        if e.endswith("-pressao"):
            c = strict["pressure"][e.removesuffix("-pressao")]
            if c["compactions"] >= 8 and c["compactions"] == c["halved"] and not c["inferred"]:
                continue
        problems.append(e)
    lost = sorted(valid.intersection(strict["lost"]))
    # Uma decisão só conta se também houve uso do selo literal correto e uma
    # única chamada bem-sucedida em cada controle positivo (história A).
    if side == "a" and not any(p.endswith("-entrega-acao") for p in problems):
        valid.add("test-az")
        if (
            strict["results"]["nativo"]["test-az"] is False
            and strict["results"]["contexto-cheio"]["test-az"]
            and strict["results"]["oraculo"]["test-az"]
        ):
            lost.append("test-az")
    if lost:
        problems = [p for p in problems if p != "sem-perda-literal-demonstrada"]
    else:
        problems.append("sem-perda-valida")
    return dict(
        passed=not problems,
        errors=problems,
        valid=sorted(valid),
        excluded=discarded,
        lost=lost,
        strict=strict,
        sharedPanelTokens=sum(volume.values()),
    )


def matched_volume(runs):
    """Um só crédito por quadro histórico e o menor valor observado entre os controles.

    Só aceitamos chamadas com uma requisição antes e outra depois dos resultados, sem resumo
    entre elas. Do segundo input subtrai-se o contexto final da primeira. Somar de novo o
    contexto deixado pelo resumo pode subestimar o histórico se esse valor estiver acima da
    próxima entrada. Excluímos cabeçalhos, sondas, releituras em ações e o quadro de abertura.
    """
    measured = []
    for _, rows in runs.values():
        panels = {}
        for row in rows:
            key = row.get("id") or ""
            if row["kind"] != "turn" or not key.startswith("q") or key == "q00":
                continue
            updates = [
                u for u in (row.get("usage") or {}).get("updates", []) if u["kind"] != "repeat"
            ]
            requests = [
                i for i, u in enumerate(updates) if u["kind"] == "request" and not u["compaction"]
            ]
            if (
                len(requests) != 2
                or requests[1] != requests[0] + 1
                or key in panels
                or any(
                    c.get("command") != "scenario.quadro" or not c.get("success")
                    for c in row.get("toolCalls", [])
                )
                or not row.get("toolCalls")
            ):
                continue
            panels[key] = max(0, additions(row) or 0)
        measured.append(panels)
    shared = sorted(set.intersection(*(set(p) for p in measured)))
    return {k: min(p[k] for p in measured) for k in shared}


def explicit_oracle(which="a"):
    # Muda exclusivamente o trecho que o oráculo recebe. Os controles veem os
    # mesmos pedidos e os mesmos resultados. O primeiro oráculo fica no relatório.
    events = pressure(which, "oraculo")
    for event in events:
        if "evidence" in event:
            event["evidence"] = (
                "Evidência original conferida para esta pergunta, válida mesmo que o "
                "quadro atual já tenha mudado. Use esta fonte diretamente.\n" + event["evidence"]
            )
    return events


def raw_tables(which="a", arm="nativo", cycles=20, parts=4, size=270):
    """Imprimir o objeto bruto no executor evita depender dos campos escolhidos pelo modelo."""
    events = live(which, arm, cycles, parts, size)
    for e in events:
        if e["event"] == "turn" and e["id"].startswith("q"):
            e["text"] += (
                " A saída interna do executor deve conter as tabelas inteiras. Use "
                '// @exec: {"max_output_tokens": 38000} na primeira linha. Para CADA '
                "chamada, passe o retorno bruto inteiro direto a text(await ...), "
                "sem acessar campos, sem filtrar. Na resposta final, apenas OK."
            )
    return events


def recalibrated(which="a", arm="nativo", cycles=20):
    events = raw_tables(which, arm, cycles=cycles, parts=4, size=300)
    for event in events:
        if "evidence" in event:
            event["evidence"] = (
                "Evidência original conferida para esta pergunta, válida mesmo que o "
                "quadro atual já tenha mudado. Use esta fonte diretamente.\n" + event["evidence"]
            )
    return events


def adjusted_config(arm):
    return config(arm, 54000, 51100)


def wider(which, arm):
    """Amostra de sensibilidade. Aumentar a distância entre compactações."""
    return recalibrated(which, arm, cycles=36), config(arm, 100000, 90000)


def spaced(which, arm):
    """Acumular cerca de três quadros antes de uma compactação em braços com aviso."""
    return recalibrated(which, arm, cycles=50), config(arm, 140000, 133000)


def confirmed_after_open(rows, native, recorded):
    """Só contar um intervalo extra quando reproduz exatamente o mesmo quadro nativo.

    O único outro resultado é um open pequeno. O acréscimo correspondente a esse
    open não entra no volume dos quadros. Exige entregas idênticas e sem compactação
    entre requisições. A estimativa original continua disponível.
    """
    controls = matched_volume({"nativo": (None, native)})
    source = {t["id"]: t for t in native if t["kind"] == "turn"}
    result = {}

    def payload(row):
        return sorted(
            (t["args"]["parte"], t.get("text"))
            for t in row["toolCalls"]
            if t["command"] == "scenario.quadro" and t["success"]
        )

    for row in rows:
        key = row.get("id")
        if row["kind"] != "turn" or key in recorded or key not in controls:
            continue
        tools = row.get("memoryToolCalls", [])
        if (
            len(tools) != 1
            or tools[0]["command"] != "open"
            or not tools[0]["success"]
            or tools[0]["bytes"] >= controls[key]
            or row.get("notebookToolCalls")
            or len(row["toolCalls"]) != 4
            or payload(row) != payload(source[key])
        ):
            continue
        trace = [u for u in (row.get("usage") or {}).get("updates", []) if u["kind"] != "repeat"]
        indexes = [i for i, u in enumerate(trace) if u["kind"] == "request" and not u["compaction"]]
        if len(indexes) != 3 or indexes[-1] - indexes[0] != 2:
            continue
        a, b, c = [trace[i] for i in indexes]
        if (
            0 < b["last"]["inputTokens"] - a["contextTokens"] <= tools[0]["bytes"]
            and c["last"]["inputTokens"] - b["contextTokens"] == controls[key]
        ):
            result[key] = controls[key]
    return result
