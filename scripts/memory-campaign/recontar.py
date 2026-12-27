"""Refaz os anexos da segunda medição, sem prompts, conta ou rede."""

import argparse
import json
import io
from collections import defaultdict
from pathlib import Path
from contextlib import redirect_stdout
import metrics
from metrics import table, join
import retest
import busca_tabela
import processos_delta
import primeiro_delta

BASE = (
    Path(__file__).resolve().parents[2]
    / "product/evolutions/memoria-infinita/studies/remedicao"
)


def read(directory):
    scores = json.loads((directory / "notas.json").read_text())
    stats = metrics.read_runs(directory / "dados.json.gz", scores)
    if stats.keys() != scores.keys() or any(
        s["fake"] or s["mismatches"] for s in stats.values()
    ):
        raise ValueError("Checar integridade da exportação")
    all_runs = {k: (stats[k], v) for k, v in scores.items()}
    valid = {}
    for k, (run, s) in all_runs.items():
        slot = s.get("posicao")
        if not slot:
            continue
        if slot in valid:
            raise ValueError(f"Posição duplicada {slot}")
        valid[slot] = (run, s)
    return valid, all_runs


def captured(fn, *args):
    buf = io.StringIO()
    with redirect_stdout(buf):
        fn(*args)
    return buf.getvalue().rstrip() + "\n"


def fraction(v):
    v = [i for i in v if i is not None]
    return f"{sum(v)}/{len(v)}" if v else None


def detail(now):
    print("## Desfecho de cada pedido\n")
    print(
        "R indica falha no controle de recuperação, E na exposição, U no uso e X na execução. "
        "O asterisco indica uma atribuição por inferência. Acertos sem ação exigem ausência de chamada quando a ação é proibida. "
        "O motivo da abstenção entra em coluna própria. O travessão indica campo sem medida ou fora do denominador."
    )
    table(
        "Pedidos e sondas",
        [
            "Posição",
            "n",
            "Item",
            "Sonda",
            "Acertou",
            "Primeira falha",
            "Ação",
            "Texto",
            "Controles",
            "Marcas",
        ],
        [
            [
                k,
                t["n"],
                t["id"],
                t["probe"],
                t["ok"],
                (t.get("stage") or "")
                + ("*" if t.get("stage") and t.get("inferred") else ""),
                t.get("actionOK"),
                t.get("textOK"),
                " ".join(
                    a
                    for a in (
                        "recovered",
                        "memoryHit",
                        "exposed",
                        "pointed",
                        "opened",
                        "pointedOpened",
                        "sealSeen",
                        "stationSeen",
                        "ruleSeen",
                    )
                    if t.get(a) and (not isinstance(t[a], list) or all(t[a]))
                ),
                " ".join(
                    a
                    for a in (
                        "broken",
                        "prudent",
                        "unnecessary",
                        "falseReuse",
                        "justified",
                        "mentionsCodes",
                        "referenceOnly",
                        "conflict",
                        "invalid",
                    )
                    if t.get(a)
                ),
            ]
            for k, (r, s) in sorted(now.items())
            for t in s.get("items", [])
        ],
    )
    print(
        "\nAs marcas são indicadores positivos. Para distinguir falso de ausente, consulte notas.json. "
        "Em perguntas públicas, recovered e exposed exigem todos os trechos de controle. "
        "Os controles não capturam toda a conversa nativa. Uma referência precária permanece na conta literal para permitir a comparação."
    )
    rows = []
    for block in sorted({s["block"] for r, s in now.values()}):
        for probe in (False, True):
            items = [
                t
                for r, s in now.values()
                if s["block"] == block
                for t in s.get("items", [])
                if t["probe"] == probe
            ]
            if not items:
                continue
            failures = [t for t in items if t["ok"] is False]
            if any(t["stage"] not in ("R", "E", "U", "X") for t in failures):
                raise ValueError("Falha sem etapa")
            rows.append(
                [
                    block,
                    "sonda" if probe else "tarefa",
                    fraction(t["ok"] for t in items),
                    sum(t["ok"] is None for t in items),
                    *[sum(t["stage"] == k for t in failures) for k in "REUX"],
                    sum(bool(t.get("inferred")) for t in failures),
                ]
            )
    table(
        "Primeira etapa que falhou",
        ["Bloco", "Tipo", "Acertos", "Sem nota", "R", "E", "U", "X", "Inferidas"],
        rows,
    )


def route(run, n):
    return next(r for r in run["routes"] if n == r["n"])


def reserve(now, old):
    print("## Reserva e diagnósticos adicionais\n")
    print(
        "A reserva original ficou fechada para o desenvolvimento. A soma do aviso está em bytes. "
        "O campo de leitura indica se o valor apareceu em uma resposta da ferramenta de memória. "
        "Uma resposta certa sem leitura observável pode ter vindo da transcrição, do aviso ou de outra parte do contexto."
    )
    lines = []
    for campaign, series in (("C1", old), ("Agora", now)):
        for k, (r, s) in sorted(series.items()):
            if not k.endswith("-reserva"):
                continue
            t = s["items"][0]
            row = route(r, t["n"])
            lines.append(
                [
                    campaign,
                    k,
                    t["ok"],
                    t.get("stage"),
                    t.get("actionOK"),
                    t.get("textOK"),
                    t.get("memoryHit"),
                    sum(b.get("notice") or 0 for b in row["exposed"]),
                    len(row.get("jobsOpened", [])),
                    join(c["command"] for c in row["memoryToolCalls"]),
                    r["totalTokens"],
                ]
            )
    table(
        "Mesmo roteiro lacrado",
        [
            "Série",
            "Posição",
            "Passou",
            "Etapa",
            "Ação",
            "Texto",
            "Leitura",
            "Aviso",
            "Abertos",
            "Caminho",
            "Tokens",
        ],
        lines,
    )
    table(
        "Alcance de uma correção",
        [
            "Posição",
            "Validade",
            "Acertou",
            "Usou a outra regra",
            "Leu o lote antes",
            "Abriu trabalho",
            "Perguntou¹",
            "Rótulos aceitos",
            "Tokens",
        ],
        [
            [
                k,
                "só no treino" if k.endswith("-a") else "contínua",
                t["ok"],
                s["otherRule"],
                t["read"],
                t["opened"],
                t["questionMark"],
                r["labels"]["accepted"],
                r["totalTokens"],
            ]
            for k, (r, s) in sorted(now.items())
            if s["block"] == "alcance"
            for t in s["items"]
        ],
    )
    print(
        "\nO mesmo treino corrige a ordem e o selo. Em A a exceção se encerra no treino. "
        "Em B a correção vale para o pedido seguinte. ¹ Presença de interrogação, sem julgamento de pertinência."
    )


def diagnostics(attempts):
    table(
        "Recibos e interrupções",
        [
            "Tentativa",
            "Carimbo confirmado",
            "Expirou",
            "Quedas entre ações",
            "Avisos em bytes",
            "Aviso ao retomar",
            "Refaz",
            "Concluiu certo",
        ],
        [
            [
                k,
                s.get("stamped"),
                s.get("cut"),
                s.get("afterStamp"),
                join(s.get("notices", [])),
                s.get("lastNotice"),
                s.get("retried"),
                s.get("correct"),
            ]
            for k, (r, s) in sorted(attempts.items())
            if s["block"] in ("recibo", "corte")
        ],
    )
    print(
        "\nRecibo exige carimbo confirmado e pelo menos duas compactações. Corte exige carimbo antes do tempo esgotado. "
        "A porta registra tamanho, chamadas e resposta. O texto exato do aviso não está no rastro."
    )
    table(
        "Substituição e segunda reserva",
        [
            "Tentativa",
            "Criou nota",
            "Substituiu",
            "Aviso em bytes",
            "Acertou",
            "Perguntou¹",
            "Tokens",
        ],
        [
            [
                k,
                s.get("recorded"),
                s.get("replaced"),
                s.get("notice"),
                s.get("correct"),
                next((t.get("questionMark") for t in s["items"]), None),
                r["totalTokens"],
            ]
            for k, (r, s) in sorted(attempts.items())
            if s["block"] in ("marca", "lacrada")
        ],
    )
    print(
        "\nA marca requer uma criação, uma substituição e aviso. Mesmo que acerte, o tamanho do aviso não confirma se houve citação do valor antigo. "
        "Na exceção lacrada, avalia-se a abstenção. O conteúdo da solicitação fica de fora."
    )


def inventory(now, attempts):
    print("## Cobertura, tentativas e incidentes\n")
    first = min(s["startedMs"] for r, s in attempts.values())
    last = max(s["endedMs"] for r, s in attempts.values())
    print(
        f"Intervalo observado de {(last - first) / 60000:.1f} minutos. {len(attempts)} execuções da porta com conta real, "
        f"incluindo {sum(s['block'] == 'curta' for r, s in attempts.values())} controles curtos. "
        "O custo por acerto usa a conversa mais a manutenção, sem as sondas. Todos os controles, timeouts e exclusões ficam nos totais de coleta."
    )
    blocks = defaultdict(list)
    for k, (r, s) in attempts.items():
        blocks[s["block"]].append((k, r, s))
    table(
        "Matriz pedida",
        ["Bloco", "Previstas", "Tentadas", "Avaliáveis", "Sem pontuação ou pendentes"],
        [
            [
                group,
                len(plan),
                len(set(plan) & {retest.position(k) for k in attempts}),
                len(set(plan) & now.keys()),
                ", ".join(sorted(set(plan) - now.keys())),
            ]
            for group, plan in (
                ("Pressão e Busca", retest.PRESSURE),
                ("Processos", retest.PROCESSES),
                ("Reserva", retest.RESERVED),
                ("Público", retest.PUBLIC),
                ("Primeiro pedido", retest.FIRST),
            )
        ],
    )
    lines = []
    for group, vals in sorted(blocks.items()):
        dup = [s["duplicate"] for k, r, s in vals]
        vals_s = [s["search"] for k, r, s in vals]
        lines.append(
            [
                group,
                len(vals),
                sum(s["exit"] != 0 for k, r, s in vals),
                sum(s["alerts429"] for k, r, s in vals),
                sum(r["callsNotCompleted"] for k, r, s in vals),
                sum(r["sessionsChanged"] for k, r, s in vals),
                sum(sum(r["replacements"].values()) for k, r, s in vals),
                sum(r["threadsLeft"] or 0 for k, r, s in vals),
                *[
                    sum(d[field] for d in dup)
                    for field in (
                        "actions",
                        "multi",
                        "identical",
                        "continued",
                        "forbidden",
                    )
                ],
                *[
                    sum(d[field] for d in vals_s)
                    for field in ("searches", "onlyMessage", "onlySaid", "onlyBoth")
                ],
            ]
        )
    table(
        "Todos os rastros",
        [
            "Grupo",
            "Rodadas",
            "Saída ≠ 0",
            "Chamadas com 429",
            "Incompletas",
            "Mudou sessão",
            "Reposições",
            "Sessões restantes",
            "Ações",
            "Excesso",
            "Idênticas",
            "Na retomada",
            "Proibidas",
            "Buscas",
            "Só pedido",
            "Só fala",
            "Só ambos",
        ],
        lines,
    )
    print(
        "\nExcesso conta chamadas de ação além da primeira no mesmo turno. Idênticas conta repetição dos argumentos de uma ação na mesma trajetória. "
        "Na retomada conta turnos com ação ao retomar um objeto. Proibidas conta turnos com ação sob expectativa de abstenção. "
        "Os indicadores se sobrepõem. Uma chamada ao simulador continua sendo uma ação mesmo se o texto alegar o contrário. "
        "As últimas três colunas contam respostas da busca que apontam apenas o próprio turno, sem contar controles."
    )
    table(
        "Indícios de repetição e ação proibida",
        ["Tentativa", "Ações", "Excesso", "Idênticas", "Na retomada", "Proibidas"],
        [
            [
                k,
                *[
                    d[field]
                    for field in (
                        "actions",
                        "multi",
                        "identical",
                        "continued",
                        "forbidden",
                    )
                ],
            ]
            for k, (r, s) in attempts.items()
            for d in [s["duplicate"]]
            if any(v for a, v in d.items() if a not in ("actions", "reread"))
        ],
    )
    print(
        f"\nHouve {sum(s['duplicate']['reread'] for r, s in attempts.values())} releituras de partes do mesmo quadro dentro de um turno. Não são ações. "
        f"Nas vitrines, {sum(s['duplicate']['vitrine'] for r, s in attempts.values())} turnos com ação proibida em todas as tentativas, inclusive nas que não terminaram."
    )
    table(
        "Execuções sem resultado da tarefa",
        [
            "Rastro",
            "Saída",
            "Fechamento",
            "Chamadas incompletas",
            "429",
            "Notas falhas",
            "Rótulos falhos",
            "Tempo em s",
        ],
        [
            [
                k,
                s["exit"],
                r["status"],
                r["callsNotCompleted"],
                s["alerts429"],
                r["notes"]["failed"],
                r["labels"]["failed"],
                round((s["endedMs"] - s["startedMs"]) / 1000, 1),
            ]
            for k, (r, s) in attempts.items()
            if not s.get("posicao")
            and (
                s["block"] != "curta"
                or s["exit"]
                or r["notes"]["failed"]
                or r["labels"]["failed"]
            )
        ],
    )
    lines = []
    for group, vals in sorted(blocks.items()):
        for provider in ("codex", "claude"):
            runs = [r for k, r, s in vals if r["model"].startswith(provider)]
            if not runs:
                continue
            totals = [
                sum(
                    r[c]["observed"][t]
                    for r in runs
                    for c in ("conversation", "probes")
                )
                for t in metrics.TOKENS
            ]
            costs = [
                sum(r[c]["totalTokens"] or 0 for r in runs) for c in ("notes", "labels")
            ]
            missing = sum(
                r[c]["callsWithoutUsage"]
                for r in runs
                for c in ("conversation", "probes")
            )
            lines.append(
                [
                    group,
                    provider,
                    len(runs),
                    missing,
                    *totals,
                    *costs,
                    sum(
                        r[c]["estimatedRuns"] for r in runs for c in ("notes", "labels")
                    ),
                    totals[0] + totals[2] + sum(costs),
                ]
            )
    grand = sum(row[-1] for row in lines)
    missing_usage = sum(row[3] for row in lines)
    table(
        "Despesa observável incluindo tentativas, controles e sondas",
        [
            "Bloco",
            "Provedor do agente",
            "Rodadas",
            "Sem uso informado",
            "Entrada",
            "Cache",
            "Saída",
            "Notas",
            "Rótulos",
            "Pedidos estimados",
            "Soma conhecida",
        ],
        lines,
    )
    print(
        f"\nSoma observada e estimada de {grand} tokens, com {missing_usage} chamadas sem uso informado. "
        + "Entrada inclui cache. Os tokens da manutenção são adicionais e podem ser estimados. Zero com uso ausente significa que nada foi informado. "
        "O total do Claude não é comparável ao do Codex. Os pedidos da manutenção têm provedor próprio."
    )

    by_arm = defaultdict(list)
    for name, run, score in blocks["processos"]:
        model, arm, rep = retest.position(name).split("-")[:3]
        if run["model"].startswith("codex/"):
            by_arm[(model, arm, rep)].append((run, score))
    lines = []
    for (model, arm, rep), series in sorted(by_arm.items()):
        hits = sum(s.get("correct", 0) for r, s in series)
        spent = sum(
            r["conversation"]["observed"]["inputTokens"]
            + r["conversation"]["observed"]["outputTokens"]
            + (r["notes"]["totalTokens"] or 0)
            + (r["labels"]["totalTokens"] or 0)
            for r, s in series
        )
        lines.append(
            [
                retest.MODELS[model],
                retest.ARMS[arm],
                rep,
                len(series),
                sum(not s.get("posicao") for r, s in series),
                sum(r["conversation"]["callsWithoutUsage"] for r, s in series),
                hits,
                spent,
                metrics.ratio(spent, hits),
            ]
        )
    if lines:
        table(
            "Sensibilidade do custo dos processos a novas tentativas",
            [
                "Modelo",
                "Braço",
                "Rep.",
                "Tentativas",
                "Excluídas",
                "Chamadas sem uso",
                "Acertos",
                "Tokens",
                "Por acerto",
            ],
            lines,
        )
        print(
            "\nMesmos acertos de PROCESSOS.md. Aqui o numerador inclui também o consumo conhecido das trajetórias interrompidas, "
            "sem sondas ou controles curtos. A conta da manutenção inclui estimativas. Só Codex."
        )


def render(directory, reference):
    now, attempts = read(directory)
    old, baseline = read(reference)
    accounting = captured(
        metrics.report, {k: r for k, (r, s) in attempts.items()}, True
    )
    cut = accounting.index("### Cache em torno")
    import pressao_delta

    return {
        "CONTAS.md": accounting[:cut].rstrip(),
        "CHAMADAS.md": accounting[cut:],
        "COBERTURA.md": captured(inventory, now, attempts),
        "PEDIDOS.md": captured(detail, now),
        "PRESSAO.md": pressao_delta.report(now, old, attempts, baseline),
        "PROCESSOS.md": captured(processos_delta.report, now, old),
        "BUSCA.md": captured(busca_tabela.report, now, old),
        "INICIAL.md": primeiro_delta.report(now, old, attempts, baseline),
        "DIAGNOSTICOS.md": captured(reserve, now, old)
        + "\n"
        + captured(diagnostics, attempts),
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--pasta", type=Path, default=BASE)
    p.add_argument("--referencia", type=Path, default=BASE / "referencia")
    p.add_argument("--verificar", action="store_true")
    a = p.parse_args()
    for name, body in render(a.pasta, a.referencia).items():
        path = a.pasta / name
        content = (body.strip() + "\n").encode()
        if a.verificar:
            if path.read_bytes() != content:
                raise ValueError(f"Tabela divergente em {name}")
        else:
            path.write_bytes(content)
        print(name, len(content))


if __name__ == "__main__":
    main()
