#!/usr/bin/env python3
"""Recalcula a contabilidade da porta sem abrir provedores nem ler o texto das respostas.

python3 metrics.py RASTROS [--scores notas.json] [--details | --json]
Cada arquivo .jsonl ou .jsonl.gz contém uma rodada. Chaves de notas.json são
caminhos relativos sem a extensão. Exemplo de entrada opcional, com tempos de
parede em milissegundos no mesmo relógio para todo o bloco:

{"cal/a":{"block":"cal","correct":1,"tasks":2,"probeCorrect":1,"probeTasks":2,
          "startedMs":1000,"endedMs":5000}}

A correção vem do gabarito de cada roteiro. Não se infere acerto de status,
texto, contagem de ferramentas ou held. Não inclua sondas em correct/tasks.
"""

import argparse
from collections import Counter, defaultdict
import gzip
import json
from math import ceil
from pathlib import Path

CALLS = ("turn", "action", "compact-request", "probe")
TOKENS = ("inputTokens", "cachedInputTokens", "outputTokens")
TOOLS = ("memoryToolCalls", "notebookToolCalls", "toolCalls")
GIVES = ("search", "notice", "notebook", "processes", "labels", "notes", "upkeep")
SETTINGS = ("enabled", "notes", "dailyLimitTokens")
EXPOSED = (
    "midTurn",
    "notice",
    "notebook",
    "notebookBlock",
    "jobs",
    "jobsListed",
    "jobsEstimatedTokens",
    "commitments",
    "job",
    "jobsPointed",
    "jobEstimatedTokens",
    "bytes",
    "estimatedTokens",
)


def pick(data, keys):
    return {k: data[k] for k in keys if k in data}


def settings_of(row):
    """Distinguir campo ausente (porta antiga) de null (sem leitura ou manutenção)."""
    return {
        key: pick(row[key], fields) if row[key] is not None else None
        for key, fields in (("gives", GIVES), ("upkeepSettings", SETTINGS))
        if key in row
    }


def jobs_mode(exposed):
    """jobs mede bytes. Um caderno enxuto conta trabalhos sem dizer seus IDs."""
    if not exposed.get("jobs"):
        return None
    return "contagem" if exposed.get("notebookBlock") == "lean" else "lista"


def total(values):
    """A soma não é conhecida se alguma parcela faltar."""
    values = list(values)
    return None if None in values else sum(values)


def ratio(n, d):
    return n / d if n is not None and d else None


def percentile(values, p):
    return sorted(values)[ceil(len(values) * p / 100) - 1] if values else None


def usage_summary(rows):
    # A bifurcação herda o acumulado da origem. Somar exclusivamente delta.
    deltas = [(r.get("usage") or {}).get("delta") or {} for r in rows]
    known = {k: sum(d.get(k) or 0 for d in deltas) for k in TOKENS}
    sums = {k: total(d.get(k) for d in deltas) for k in TOKENS}
    inp, cache = sums["inputTokens"], sums["cachedInputTokens"]
    sums.update(
        uncachedInputTokens=inp - cache if None not in (inp, cache) else None,
        calls=len(rows),
        callsWithoutUsage=sum(not r.get("usage") for r in rows),
        observed=known,
        totalTokens=total([inp, sums["outputTokens"]]),
    )
    return sums


def context_metrics(rows, end):
    """Anota o cache das requisições vizinhas na mesma sessão, sem misturar sondas.

    Uma atualização 'context' pode repetir o tamanho do contexto e não é
    necessariamente uma nova compactação. As marcas da porta contam eventos.
    Os updates localizam cada marca entre as requisições que não são resumos.
    Se não for possível alinhá-los, o par de cache fica em aberto.
    """
    changes = []
    states = {}
    contexts, windows, threads = [], set(), set()
    complete = True
    for row in rows:
        probe = row["kind"] == "probe"
        thread = row.get("nativeThread") or row.get("mainThread")
        key = (row["provider"], thread, row["n"] if probe or not thread else None)
        state = states.setdefault(key, {"last": None, "waiting": []})
        usage = row.get("usage") or {}
        if not probe:
            threads.add(key)
            windows.add(usage.get("window"))
            complete &= bool(thread and usage and row["status"] == "completed")

        marks = []
        for mark in row.get("compactions", []):
            before, after = mark.get("before"), mark.get("after")
            removed = before - after if before and after is not None else None
            marks.append(
                dict(
                    mark,
                    n=row["n"],
                    probe=probe,
                    drop=ratio(removed, before),
                    cacheBefore=None,
                    cacheAfter=None,
                )
            )
        changes.extend(marks)

        answers, summaries, blocks = [], [], []
        for update in usage.get("updates", []):
            if update["kind"] == "repeat":
                continue
            if update["compaction"]:
                if update["kind"] == "request":
                    summaries.append(len(answers))
                if not blocks or blocks[-1] != len(answers):
                    blocks.append(len(answers))
            elif update["kind"] == "request":
                answers.append(update)

        positions = summaries if len(summaries) == len(marks) else blocks
        if not usage or not (answers or marks) or (marks and len(positions) != len(marks)):
            state["last"] = None
            state["waiting"].clear()
            if not probe:
                complete = False
            continue

        # Se dois resumos forem consecutivos, ambos têm a mesma vizinhança.
        for i in range(len(answers) + 1):
            for pos, mark in zip(positions, marks):
                if pos == i:
                    mark["cacheBefore"] = state["last"]
                    state["waiting"].append(mark)
                    if not probe:
                        if not contexts:
                            complete = False
                        contexts.append(mark.get("after"))
            if i == len(answers):
                break
            answer = answers[i]
            cache = answer["last"].get("cachedInputTokens")
            for mark in state["waiting"]:
                mark["cacheAfter"] = cache
            state["waiting"].clear()
            state["last"] = cache
            if not probe:
                contexts.append(answer.get("contextTokens"))

    main = [c for c in changes if not c["probe"]]
    inferred = sum(bool(c.get("inferred")) for c in main)
    drops = [c["drop"] for c in main if c["drop"] is not None]
    missing = sum(end.get(k, 0) for k in ("nativeCompactions", "inferredCompactions")) - len(
        changes
    )
    window = next(iter(windows)) if len(windows) == 1 else None
    # Crescimento observado após a primeira requisição. Não somar a entrada
    # de cada requisição, que conta de novo tudo que ficou no contexto.
    growth = None
    if (
        complete
        and len(threads) == 1
        and len(drops) == len(main)
        and not missing
        and contexts
        and None not in contexts
        and end.get("status") == "completed"
    ):
        growth = contexts[-1] - contexts[0] + sum(c["before"] - c["after"] for c in main)
    return changes, dict(
        compactions=len(main),
        inferred=inferred,
        measured=len(drops),
        halved=sum(d >= 0.5 for d in drops),
        minDrop=min(drops, default=None),
        window=window,
        netContextGrowth=growth,
        windows=ratio(growth, window),
        probeCompactions=len(changes) - len(main),
        unlocated=missing if end else None,
    )


def routes(rows):
    """O rastro conserva a ordem dentro de cada lista de ferramentas, não entre listas."""
    result = []
    pending = None
    for row in rows:
        if row["kind"] == "session-replacement":
            if row.get("reason") in ("kill", "switch"):
                pending = row["reason"]
            continue
        if row["kind"] not in CALLS:
            continue
        item = pick(
            row,
            (
                "kind",
                "n",
                "id",
                "line",
                "provider",
                "model",
                "status",
                "latencyMs",
                "jobsOpened",
                "held",
                "actionCalls",
                "from",
            ),
        )
        if "exposed" in row:
            item["exposed"] = [pick(b, EXPOSED) for b in row["exposed"]]
        item["warning"] = bool(row.get("errors"))
        item["delta"] = (row.get("usage") or {}).get("delta")
        item["jobsPointed"] = sorted(
            {j for b in row.get("exposed", []) for j in b.get("jobsPointed", [])}
        )
        item["pointedOpened"] = sorted(
            set(item["jobsPointed"]).intersection(row.get("jobsOpened", []))
        )
        if row["kind"] in ("turn", "action") and pending:
            item["after"] = pending
            pending = None
        for group in TOOLS:
            item[group] = [
                pick(tool, ("command", "success", "ms", "bytes")) for tool in row.get(group, [])
            ]
        result.append(item)
    return result


def work(rows, name):
    requests = [r for r in rows if r.get("work") == name and r["outcome"] != "none"]
    counts = {
        k: total((r.get("usage") or {}).get(k) for r in requests)
        for k in ("inputTokens", "outputTokens")
    }
    return dict(
        counts,
        runs=len(requests),
        totalTokens=total(counts.values()),
        estimatedRuns=sum(bool(r.get("estimated")) for r in requests),
        failed=sum(r["outcome"] == "failed" for r in requests),
        accepted=sum(r.get("accepted", 0) for r in requests),
        latencyMs=sum(r.get("latencyMs", 0) for r in requests),
        sealMs=sum((r.get("seal") or {}).get("ms", 0) for r in requests),
    )


def check_totals(end, conversation, probes, notes, labels):
    """Aponta divergências entre eventos e fechamento sem apagar os dados observados."""
    if not end:
        return ["end"]
    problems = []
    tokens = end["tokens"]
    for name, sums in (("conversation", conversation), ("probes", probes)):
        for k in (*TOKENS, "callsWithoutUsage"):
            if tokens[name][k] != sums.get("observed", {}).get(k, sums[k]):
                problems.append(name + "." + k)
    for name, sums in (("upkeep", notes), ("labels", labels)):
        for k in ("inputTokens", "outputTokens", "runs", "estimatedRuns"):
            if tokens["memory"][name][k] != sums[k]:
                problems.append(name + "." + k)
    if end["calls"] != conversation["calls"] + probes["calls"]:
        problems.append("calls")
    return problems


def summarize(rows, score=None):
    """Uma rodada da porta, incluindo fechamentos interrompidos e prefixos."""
    rows = list(rows)
    if not rows or rows[0]["kind"] != "start" or any(r["n"] != i for i, r in enumerate(rows)):
        raise ValueError("esperado um único rastro da porta, com n consecutivo a partir de zero")
    start = rows[0]
    end = rows[-1] if rows[-1]["kind"] == "end" else {}
    calls = [r for r in rows if r["kind"] in CALLS]
    conversation = usage_summary([r for r in calls if r["kind"] != "probe"])
    probes = usage_summary([r for r in calls if r["kind"] == "probe"])
    upkeep = [
        pick(
            r,
            (
                "n",
                "work",
                "provider",
                "model",
                "outcome",
                "code",
                "latencyMs",
                "seal",
                "usage",
                "estimated",
                "accepted",
                "discarded",
                "labels",
                "refused",
                "budget",
            ),
        )
        for r in rows
        if r["kind"] == "upkeep"
    ]
    notes, labels = work(upkeep, "notes"), work(upkeep, "labels")
    problems = check_totals(end, conversation, probes, notes, labels)
    if "callsNotCompleted" in end and end["callsNotCompleted"] != sum(
        c["status"] != "completed" for c in calls
    ):
        problems.append("callsNotCompleted")
    if (
        "callsWithoutUsage" in end
        and end["callsWithoutUsage"]
        != conversation["callsWithoutUsage"] + probes["callsWithoutUsage"]
    ):
        problems.append("callsWithoutUsage")
    changes, calibration = context_metrics(calls, end)
    memory = end.get("tokens", {}).get("memory", {})
    # Os blocos expostos e as leituras já contam na conversa. Só o trabalho
    # fora da conversa soma. Cache do consolidador não é observável.
    cost = None
    if not problems and end.get("status") == "completed" and conversation["calls"]:
        cost = total([conversation["totalTokens"], notes["totalTokens"], labels["totalTokens"]])
    with_probes = total([cost, probes["totalTokens"]])
    score = score or {}
    for k, count in (("correct", "tasks"), ("probeCorrect", "probeTasks")):
        if k in score or count in score:
            if not (
                type(score.get(k)) is int
                and type(score.get(count)) is int
                and 0 <= score[k] <= score[count]
            ):
                raise ValueError(f"pontuação inválida em {k}/{count}")
    threads = [
        (r["provider"], r.get("nativeThread"))
        for r in calls
        if r["kind"] != "probe" and r.get("nativeThread")
    ]
    models = []
    for r in [start, *calls]:
        name = r["provider"] + "/" + r["model"]
        if not models or name != models[-1]:
            models.append(name)
    return dict(
        arm=start["arm"],
        fake=start["fake"],
        **settings_of(start),
        upgrades=[dict(n=r["n"], **settings_of(r)) for r in rows if r["kind"] == "upgrade"],
        model=" → ".join(models),
        block=score.get("block", "—"),
        score=pick(
            score, ("correct", "tasks", "probeCorrect", "probeTasks", "startedMs", "endedMs")
        ),
        status=end.get("status", "missing"),
        calls=len(calls),
        callsNotCompleted=sum(r["status"] != "completed" for r in calls),
        unsupported=end.get("unsupported"),
        latencyMs=end.get("latencyMs"),
        sessionsChanged=sum(a != b for a, b in zip(threads, threads[1:])),
        replacements=Counter(
            r["reason"].split(":")[0] for r in rows if r["kind"] == "session-replacement"
        ),
        threadsLeft=end.get("threadsLeft"),
        mismatches=problems,
        calibration=calibration,
        compactions=changes,
        routes=routes(rows),
        conversation=conversation,
        probes=probes,
        memory=memory,
        notes=notes,
        labels=labels,
        upkeep=upkeep,
        totalTokens=cost,
        estimated=bool(notes["estimatedRuns"] or labels["estimatedRuns"]),
        withProbes=with_probes,
        perCorrect=ratio(cost, score.get("correct")),
        perCorrectWithProbes=ratio(
            with_probes, total([score.get("correct"), score.get("probeCorrect")])
        ),
    )


def read_runs(folder, scores):
    runs = {}
    if folder.is_file() and folder.name.endswith(".json.gz"):
        with gzip.open(folder, "rt", encoding="utf-8") as fp:
            for key, rows in json.load(fp).items():
                runs[key] = summarize(rows, scores.get(key))
    for path in sorted(folder.rglob("*.jsonl*")):
        rel = path.relative_to(folder).as_posix()
        suffix = ".jsonl.gz" if rel.endswith(".gz") else ".jsonl"
        if not rel.endswith(suffix):
            continue
        key = rel[: -len(suffix)]
        if key in runs:
            raise ValueError(f"rastro duplicado em {key}")
        with (gzip.open if suffix.endswith(".gz") else open)(
            path, "rt", encoding="utf-8"
        ) as source:
            runs[key] = summarize(
                (json.loads(line) for line in source if line.strip()), scores.get(key)
            )
    if not runs:
        raise ValueError("nenhum rastro .jsonl ou .jsonl.gz")
    if scores.keys() - runs.keys():
        raise ValueError(f"pontuação sem rastro em {sorted(scores.keys() - runs.keys())}")
    return runs


def by_block(runs):
    groups = defaultdict(list)
    for run in runs.values():
        groups[(run["fake"], run["block"])].append(run)
    blocks = []
    for (fake, name), group in sorted(groups.items()):
        starts = [r["score"].get("startedMs") for r in group]
        ends = [r["score"].get("endedMs") for r in group]
        wall = None
        if None not in starts + ends:
            if any(a > b for a, b in zip(starts, ends)):
                raise ValueError("intervalo real invertido")
            wall = max(ends) - min(starts)
        blocks.append(
            dict(
                fake=fake,
                block=name,
                runs=len(group),
                elapsedMs=wall,
                portMs=total(r["latencyMs"] for r in group),
            )
        )
    return blocks


def by_arm(runs):
    groups = defaultdict(list)
    for run in runs.values():
        block = run["block"]
        if block == "vivo" and run["score"].get("referenceWindow"):
            block += f" · {run['score']['referenceWindow']}"
        groups[run["fake"], block, run["model"], run["arm"]].append(run)
    arms = []
    for (fake, block, model, arm), group in sorted(groups.items()):
        main = [c for r in group for c in r["routes"] if c["kind"] in ("turn", "action")]
        durations = [
            c["latencyMs"] for c in main if c["status"] == "completed" and not c["warning"]
        ]
        score = {
            k: total(r["score"].get(k) for r in group)
            for k in ("correct", "tasks", "probeCorrect", "probeTasks")
        }
        cost = total(r["totalTokens"] for r in group)
        gross = total(r["withProbes"] for r in group)
        both = total([score["correct"], score["probeCorrect"]])
        arms.append(
            dict(
                score,
                fake=fake,
                block=block,
                model=model,
                arm=arm,
                runs=len(group),
                completed=sum(r["status"] == "completed" for r in group),
                calls=sum(r["calls"] for r in group),
                failed=sum(r["callsNotCompleted"] for r in group),
                alerts=sum(c["warning"] for c in main),
                p50Ms=percentile(durations, 50),
                p95Ms=percentile(durations, 95),
                totalTokens=cost,
                withProbes=gross,
                estimated=any(r["estimated"] for r in group),
                perCorrect=ratio(cost, score["correct"]),
                perCorrectWithProbes=ratio(gross, both),
            )
        )
    return arms


def fmt(x):
    if x is None:
        return "—"
    if isinstance(x, float):
        return f"{x:.2f}"
    return str(x).replace("|", "\\|").replace("\n", " ")


def join(values):
    return " / ".join(map(fmt, values))


def table(title, headings, data):
    print(f"\n### {title}\n")
    print("| " + " | ".join(headings) + " |")
    print("| " + " | ".join("---" for _ in headings) + " |")
    for row in data:
        print("| " + " | ".join(map(fmt, row)) + " |")


def settings_cell(event, key, fields):
    if key not in event:
        return "ausente"
    values = event[key]
    if values is None:
        return "null"
    return join(
        "sim" if values.get(k) is True else "não" if values.get(k) is False else values.get(k)
        for k in fields
    )


def configuration_table(runs):
    table(
        "Configuração observada",
        [
            "Rastro",
            "Braço",
            "Evento",
            "gives (" + " / ".join(GIVES) + ")",
            "upkeepSettings (" + " / ".join(SETTINGS) + ")",
        ],
        [
            (
                key,
                run["arm"],
                label,
                settings_cell(event, "gives", GIVES),
                settings_cell(event, "upkeepSettings", SETTINGS),
            )
            for key, run in runs.items()
            for label, event in [
                ("start", run),
                *((f"upgrade #{u['n']}", u) for u in run.get("upgrades", [])),
            ]
        ],
    )
    print(
        "\nCada linha reproduz a configuração do evento indicado. Em uma atualização, "
        "gives no início descreve as capacidades posteriores a ela. null indica que não há "
        "configuração observada nesse evento. Uma opção ligada não comprova que houve pedido."
    )


def exposure_table(runs):
    table(
        "Blocos expostos por chamada",
        [
            "Rastro",
            "n",
            "Bloco",
            "Momento",
            "Caderno",
            "Trabalhos",
            "Bytes aviso / caderno / compromissos / indicação",
            "Bytes de trabalhos no caderno",
            "Bytes totais",
            "Tokens estimados totais / trabalhos no caderno / indicação",
            "IDs listados / indicados",
        ],
        [
            (
                key,
                c["n"],
                i,
                {True: "meio", False: "início", None: None}[b.get("midTurn")],
                b.get("notebookBlock"),
                jobs_mode(b),
                join(b.get(k) for k in ("notice", "notebook", "commitments", "job")),
                b.get("jobs"),
                b.get("bytes"),
                join(
                    b.get(k)
                    for k in ("estimatedTokens", "jobsEstimatedTokens", "jobEstimatedTokens")
                ),
                join([b.get("jobsListed"), b.get("jobsPointed")]),
            )
            for key, r in runs.items()
            for c in r["routes"]
            for i, b in enumerate(c.get("exposed", []))
        ],
    )
    print(
        "\nBloco é a posição em exposed, a partir de 0. Um turno sem blocos aparece apenas "
        "no caminho das chamadas. Uma compactação pode gerar aviso no meio do próprio turno "
        "ou no início do seguinte. O aviso no início não deve ser atribuído automaticamente "
        "à compactação do mesmo n. É normal faltar o caderno após compactar. Os bytes de trabalhos "
        "já integram o caderno. A linha de contagem em lean não oferece IDs para abrir."
    )


def report(runs, details=False):
    print("## Contabilidade da porta\n")
    print(
        "O traço indica dado indisponível ou divisão sem denominador. "
        "O asterisco marca custos com algum pedido de segundo plano estimado. "
        "Os custos estão em tokens de entrada mais saída. A assinatura não informa preço marginal."
    )
    mode = {True: "simulada", False: "real"}
    current = any("upkeepSettings" in run for run in runs.values())
    if current:
        configuration_table(runs)
    table(
        "Tempo por bloco em milissegundos",
        ["Conta", "Bloco", "Rodadas", "Início ao fim", "Soma na porta"],
        [
            (mode[b["fake"]], b["block"], b["runs"], b["elapsedMs"], b["portMs"])
            for b in by_block(runs)
        ],
    )
    print(
        "\nO intervalo real exige horários do executor. O relógio do roteiro pode saltar dias. "
        "A soma das durações na porta inclui trechos de rodadas que ocorreram em paralelo."
    )
    table(
        "Desempenho por braço",
        [
            "Conta",
            "Bloco",
            "Modelo",
            "Braço",
            "Rodadas completas",
            "Falhas / chamadas",
            "Alertas",
            "p50 / p95 ms",
            "Acertos",
            "Tokens / acerto",
            "Sondas",
            "Tokens / acerto com sondas",
        ],
        [
            (
                mode[a["fake"]],
                a["block"],
                a["model"],
                a["arm"] + ("*" if a["estimated"] else ""),
                join([a["completed"], a["runs"]]),
                join([a["failed"], a["calls"]]),
                a["alerts"],
                join([a["p50Ms"], a["p95Ms"]]),
                join([a["correct"], a["tasks"]]),
                a["perCorrect"],
                join([a["probeCorrect"], a["probeTasks"]]),
                a["perCorrectWithProbes"],
            )
            for a in by_arm(runs)
        ],
    )
    print(
        "\nPercentis por posto mais próximo dos turnos e ações concluídos sem alerta. "
        "Falhas incluem sondas e compactações pedidas. Acertos exigem pontuação de todas as "
        "rodadas do grupo. O custo por acerto inclui as tentativas erradas, as notas e os rótulos. "
        "A última coluna inclui também o gasto e os acertos das sondas."
    )
    table(
        "Rodadas",
        [
            "Rastro",
            "Conta",
            "Bloco",
            "Modelo",
            "Braço",
            "Estado",
            "Trocas observadas",
            "Eventos de sessão",
            "Sessões restantes",
            "Divergências com end",
        ],
        [
            (
                key,
                mode[r["fake"]],
                r["block"],
                r["model"],
                r["arm"],
                r["status"],
                r["sessionsChanged"],
                sum(r["replacements"].values()),
                r["threadsLeft"],
                ", ".join(r["mismatches"]) or "0",
            )
            for key, r in runs.items()
        ],
    )
    table(
        "Consumo por trajetória",
        [
            "Rastro",
            "Canal",
            "Chamadas",
            "Sem consumo informado",
            "Entrada",
            "Cache",
            "Sem cache",
            "Saída",
            "Entrada / saída observadas",
        ],
        [
            (
                key,
                name,
                u["calls"],
                u["callsWithoutUsage"],
                u["inputTokens"],
                u["cachedInputTokens"],
                u["uncachedInputTokens"],
                u["outputTokens"],
                join([u["observed"]["inputTokens"], u["observed"]["outputTokens"]])
                if u["callsWithoutUsage"] < u["calls"]
                else None,
            )
            for key, r in runs.items()
            for name, u in [("conversa", r["conversation"]), ("sondas", r["probes"])]
            if u["calls"]
        ],
    )
    table(
        "Memória e custo",
        [
            "Rastro",
            "Cabeçalhos / leituras / caderno",
            "Lista ou contagem / aviso / abertura de trabalhos"
            if current
            else "Lista / aviso / abertura de trabalhos",
            "Notas E / S",
            "Rótulos E / S",
            "Rodadas estimadas",
            "Total",
            "Com sondas",
        ],
        [
            (
                key,
                join(
                    r["memory"].get(k, {}).get("tokens")
                    for k in ("heads", "lookups", "notebookCalls")
                ),
                join(
                    r["memory"].get(k, {}).get("tokens")
                    for k in ("listedJobs", "pointedJobs", "openedJobs")
                ),
                join([r["notes"]["inputTokens"], r["notes"]["outputTokens"]]),
                join([r["labels"]["inputTokens"], r["labels"]["outputTokens"]]),
                r["notes"]["estimatedRuns"] + r["labels"]["estimatedRuns"],
                r["totalTokens"],
                r["withProbes"],
            )
            for key, r in runs.items()
        ],
    )
    print(
        "\nAs duas primeiras colunas de memória são estimativas dentro da conversa. "
        "Os trabalhos já contam nos cabeçalhos e nas leituras. Somam-se apenas as entradas "
        "e saídas externas de notas e rótulos. O cache dessas requisições é desconhecido."
    )
    table(
        "Compactações",
        [
            "Rastro",
            "Principal",
            "Medidas",
            "Queda ≥ 50%",
            "Queda mínima",
            "Janela",
            "Crescimento líquido",
            "Janelas",
            "Sondas",
            "Sem localização",
        ],
        [
            (
                key,
                c["compactions"],
                c["measured"],
                c["halved"],
                f"{c['minDrop']:.2%}" if c["minDrop"] is not None else None,
                c["window"],
                c["netContextGrowth"],
                c["windows"],
                c["probeCompactions"],
                c["unlocated"],
            )
            for key, r in runs.items()
            for c in [r["calibration"]]
        ],
    )
    print(
        "\nA estimativa de crescimento usa o último contexto menos o primeiro observado, "
        "mais os tokens removidos em cada compactação, na mesma sessão. "
        "Pode incluir instruções repetidas e blocos de memória. Não mede tokens únicos do roteiro."
    )
    if not details:
        return
    table(
        "Cache em torno de cada compactação",
        [
            "Rastro",
            "n",
            "Canal",
            "Origem",
            "Contexto antes / depois",
            "Queda",
            "Cache antes / depois",
        ],
        [
            (
                key,
                c["n"],
                "sonda" if c["probe"] else "principal",
                c["by"],
                join([c["before"], c["after"]]),
                f"{c['drop']:.2%}" if c["drop"] is not None else None,
                join([c["cacheBefore"], c["cacheAfter"]]),
            )
            for key, r in runs.items()
            for c in r["compactions"]
        ],
    )
    print(
        "\nO cache corresponde às requisições de resposta adjacentes na mesma sessão. "
        "Atualizações repetidas e pedidos de resumo não são respostas."
    )
    if current:
        exposure_table(runs)
    table(
        "Caminho das chamadas",
        [
            "Rastro",
            "n",
            "Modelo",
            "Evento",
            "Estado",
            "ms",
            "Aviso / caderno / compromissos / trabalho (bytes)",
            "Apontados / abertos",
            "Busca",
            "Caderno",
            "Demais ferramentas",
            "Ações",
        ],
        [
            (
                key,
                c["n"],
                c["model"],
                c["kind"] + (" após " + c["after"] if c.get("after") else ""),
                c["status"] + (" (alerta)" if c["warning"] else ""),
                c["latencyMs"],
                ", ".join(
                    join(b.get(k) for k in ("notice", "notebook", "commitments", "job"))
                    for b in c.get("exposed", [])
                ),
                join([c["jobsPointed"], c.get("jobsOpened", [])]),
                *[
                    ", ".join(
                        t["command"] + {True: "", False: " (erro)", None: " (?)"}[t.get("success")]
                        for t in c[g]
                    )
                    for g in TOOLS
                ],
                c.get("actionCalls"),
            )
            for key, r in runs.items()
            for c in r["routes"]
        ],
    )
    print(
        "\nA ordem vale dentro de cada categoria de ferramentas. Os bytes indicam a presença "
        "dos blocos, sem atestar o conteúdo. Cada n identifica o registro original da porta."
    )
    if any(r["upkeep"] for r in runs.values()):
        table(
            "Segundo plano",
            [
                "Rastro",
                "n",
                "Modelo",
                "Trabalho",
                "Resultado",
                "Código",
                "Aceitos",
                "Entrada / saída",
                "Latência / selo (ms)",
                "Uso / limite diário",
            ],
            [
                (
                    key,
                    u["n"],
                    u["model"],
                    u.get("work"),
                    u["outcome"],
                    u.get("code"),
                    u.get("accepted"),
                    join([(u.get("usage") or {}).get(k) for k in ("inputTokens", "outputTokens")])
                    + ("*" if u.get("estimated") else ""),
                    join([u.get("latencyMs"), u.get("seal", {}).get("ms")]),
                    join(
                        [(u.get("budget") or {}).get(k) for k in ("usedTokens", "dailyLimitTokens")]
                    ),
                )
                for key, r in runs.items()
                for u in r["upkeep"]
            ],
        )


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("folder", type=Path)
    parser.add_argument("--scores", type=Path)
    output = parser.add_mutually_exclusive_group()
    output.add_argument("--details", action="store_true", help="inclui tabelas por evento")
    output.add_argument("--json", action="store_true", help="todas as métricas para reanálise")
    args = parser.parse_args()
    scores = json.loads(args.scores.read_text(encoding="utf-8")) if args.scores else {}
    runs = read_runs(args.folder, scores)
    if args.json:
        print(
            json.dumps(
                dict(runs=runs, blocks=by_block(runs), arms=by_arm(runs)),
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        report(runs, args.details)


if __name__ == "__main__":
    main()
