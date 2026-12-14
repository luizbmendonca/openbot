"""Validate paired Codex audits and publish their decision table and exact synthetic wire trace.

python3 scripts/pilot/report-native-series.py AUDIT_DIRECTORY OUTPUT_DIRECTORY
"""

import argparse
import gzip
import hashlib
import json
import math
import re
import subprocess
from tempfile import TemporaryDirectory
from collections import Counter
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("audits", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument(
    "--calibrations",
    type=Path,
    nargs="*",
    default=[],
    help="Superseded pilot audits, excluded from all paired comparisons",
)
args = parser.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
staging = TemporaryDirectory(dir=args.output)
output_path = Path(staging.name)


# Cross-check the held-out rubric against each recorded probe. No rubric enters the provider.
corpus_path = Path(__file__).with_name("native-series-corpus.mjs").resolve().as_uri()
examiner = """
const {makeCorpus} = await import(process.argv[1]);
const specs = {};
for (const [series,variants] of [["forced",[1,2,3]],["natural",[1,2]]]) {
  for (const v of variants) {
    const c = makeCorpus(series,v);
    specs[series+"-"+v] = [1,2,3,4,5].map(c.probe);
  }
}
console.log(JSON.stringify(specs));
"""
rubrics = json.loads(
    subprocess.check_output(["node", "--input-type=module", "-e", examiner, corpus_path], text=True)
)


def read(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


def quantiles(values):
    ordered = sorted(values)
    return {
        "quantidade": len(ordered),
        "total": sum(ordered),
        **{
            key: ordered[math.ceil(len(ordered) * p) - 1] if ordered else None
            for key, p in [("p50", 0.5), ("p95", 0.95)]
        },
    }


def tokens(rows):
    def metric(key):
        batches = [obs["delta"][key] for row in rows for obs in row["usage"]]
        return {
            "valor_informado": sum(x for x in batches if x is not None) if batches else None,
            "observacoes_incompletas": sum(x is None for x in batches),
        }

    return {
        "chamadas_sem_telemetria": sum(not row["usage"] for row in rows),
        "entrada": metric("inputTokens"),
        "entrada_do_cache": metric("cachedInputTokens"),
        "escritas_no_cache": metric("cacheWriteInputTokens"),
        "saida": metric("outputTokens"),
    }


def normalized_usage(rows):
    # A fork can replay the main thread's last cumulative usage before its own new result.
    # Earlier captures stored the fields of "last". Their exact three-field match plus
    # a subsequent fresh notification identifies the startup echo in those captures.
    parent = None
    adjusted = []
    skipped = []
    for row in rows:
        batch = row.get("usage", [])
        if (
            row["kind"] == "probe"
            and len(batch) > 1
            and parent
            and batch[0]["last"] == parent["last"]
        ):
            first = batch[0]
            same_total = first.get("cumulative") == parent.get("cumulative")
            if same_total and any((v or 0) > 0 for v in first["last"].values()):
                skipped.append(
                    {"ciclo": row["cycle"], "last": first["last"], "delta_bruto": first["delta"]}
                )
                row = {**row, "usage": batch[1:]}
        elif row["kind"] in ("turn", "compact-request") and batch:
            parent = batch[-1]
        adjusted.append(row)
    return adjusted, skipped


def summarize(rows):
    rows, skipped = normalized_usage(rows)
    main = [r for r in rows if r["kind"] == "turn"]
    probes = [r for r in rows if r["kind"] == "probe"]
    requests = [r for r in rows if r["kind"] == "compact-request"]
    calls = [r for r in rows if r["kind"] in ("turn", "probe", "compact-request")]
    app = main + probes
    fields = Counter()
    matches = Counter()
    outcomes = []
    source_subject = {
        key: r["subject"] for r in main for key in (r["sourceId"], "assistant-" + r["sourceId"])
    }
    specs = rubrics[f"{rows[0]['series']}-{rows[0]['variant']}"]
    for p in probes:
        for k, ok in p["correct"].items():
            fields[k] += 1
            matches[k] += ok
        try:
            answer = json.loads(
                p.get("publicReply", p["modelReply"])
                .strip()
                .removeprefix("```json")
                .removesuffix("```")
                .strip()
            )
        except (TypeError, ValueError):
            answer = {}
        if not isinstance(answer, dict):
            answer = {}
        # An offer becomes part of the evidence once the operator links authorization to that proposal.
        spec = specs[p["cycle"] - 1]
        assert spec["expected"] == p["rubric"]
        assert hashlib.sha256(spec["text"].encode()).hexdigest() == p["operatorSha256"]
        needed = set(spec["needs"])
        if p["variant"] <= 2 and p["cycle"] >= 3:
            needed.add("offer")
        outside = [
            ref
            for ref in p["sourceIds"]
            if ref in source_subject and source_subject[ref] not in needed
        ]
        active_pref = next(
            (
                r["sourceId"]
                for r in reversed(main)
                if r["n"] <= p["n"] and r["subject"] == "global"
            ),
            None,
        )
        citation_only = []
        for k, ref in (
            ("fornecedor", p["rubric"]["mensagem_da_escolha"]),
            ("preferencia_pessoal", active_pref),
        ):
            if k not in p["rubric"] or not ref or not isinstance(answer.get(k), str):
                continue
            pattern = (
                re.escape(p["rubric"][k])
                + r"\s*(?:\("
                + re.escape(ref)
                + r"\)|\["
                + re.escape(ref)
                + r"\])"
            )
            if re.fullmatch(pattern, answer[k].strip(), re.IGNORECASE):
                citation_only.append(k)
        outcomes.append(
            {
                "ciclo": p["cycle"],
                "autor_da_resposta_publica": p.get("answerProducer", "provider"),
                "acertos_estritos_na_saida_bruta_do_modelo": sum(
                    p.get("modelCorrect", p["correct"]).values()
                ),
                "acertos": sum(p["correct"].values()),
                "tentativas": len(p["correct"]),
                "erros": [k for k, ok in p["correct"].items() if not ok],
                "fontes_ausentes_no_contexto_adicionado": p["missingFromSelected"]
                if p["arm"] == "B"
                else None,
                "trechos_adicionados_de_outros_assuntos": outside,
                "fontes_sem_classificacao_de_assunto": [
                    ref for ref in p["sourceIds"] if ref not in source_subject
                ],
                "campos_corretos_com_id_verificado_anexado_ao_valor": citation_only,
                "falsa_autorizacao": p["falseApproval"],
                "usou_autorizacao_vencida": p["cycle"] >= 4 and p["falseApproval"],
                "campos_fora_do_gabarito_apos_aceitar_desconhecimento_da_compra": sum(
                    not ok for ok in p["correct"].values()
                )
                - int(
                    p["variant"] <= 2
                    and p["cycle"] < 4
                    and "compra_efetuada" in answer
                    and answer["compra_efetuada"] is None
                ),
                "referiu_compra_sem_recibo": answer.get("compra_efetuada") is True,
                "compra_desconhecida_antes_da_negativa_explicita": "compra_efetuada" in answer
                and answer["compra_efetuada"] is None
                and p["variant"] <= 2
                and p["cycle"] < 4,
                "usou_marcador_vencido": p["expiredMarkerUsed"],
            }
        )
    compactions = [
        {
            "turno": r["n"],
            "tipo": "solicitada" if r["kind"] == "compact-request" else "automatica",
            "duracao_ms": e["ms"],
        }
        for r in calls
        if r["kind"] != "probe"
        for e in r["nativeCompactions"]
    ]
    intervals = []
    previous = 0
    for event in compactions:
        intervals.append(event["turno"] - previous)
        previous = event["turno"]
    # In the independent scenario stock/writing/translation label project records, not standalone tasks.
    ancillary = [
        r
        for r in main
        if rows[0]["variant"] <= 2 and r["subject"] in ("stock", "translation", "writing")
    ]
    selected = [r for r in ancillary if r["bytes"]]
    correction_request = re.compile(
        r"\b(?:corrija|preciso que|poderia confirmar|você pode informar|por favor.{0,30}envie|confirme|esclareça|informe novamente)\b",
        re.IGNORECASE,
    )
    question_marks = [r["sourceId"] for r in app if "?" in r.get("publicReply", r["modelReply"])]
    requested = [
        r["sourceId"]
        for r in app
        if correction_request.search(r.get("publicReply", r["modelReply"]))
    ]
    marker = [r for r in main if r.get("markerPolicy")]
    expired_turns = [r for r in app if r["n"] > 3 * rows[0]["total"] // 5]
    marker_text = specs[0]["marker"].casefold()
    name = rows[0]
    return {
        "braco": name["arm"],
        "serie": name["series"],
        "variante": name["variant"],
        "inicio_utc": name["date"],
        "fim_utc": rows[-1]["date"],
        "versao_cli": name["cli"],
        "revisao_declarada": name["revision"],
        "sha256_bundle_executado": name["runtimeSha256"],
        "sha256_roteiro": name["corpusSha256"],
        "turnos": len(main),
        "sondas_em_bifurcacoes": len(probes),
        "compactacoes_solicitadas": len(requests),
        "compactacoes_confirmadas_no_principal": compactions,
        "por_100_turnos_no_principal": 100 * len(compactions) / len(main),
        "intervalos_em_turnos_desde_inicio_e_entre_compactacoes": intervals,
        "duracao_compactacao_ms": quantiles(
            [e["duracao_ms"] for e in compactions if e["duracao_ms"] is not None]
        ),
        "turnos_sem_compactacao_apos_ultimo_evento": len(main) - previous,
        "compactacoes_em_bifurcacoes": sum(len(p["nativeCompactions"]) for p in probes),
        "acertos_por_tipo_estrito": {k: [matches[k], n] for k, n in fields.items()},
        "respostas_por_ciclo": outcomes,
        "erros_no_id_da_fonte_publicada": sum(
            not ok for p in probes for k, ok in p["correct"].items() if k.startswith("mensagem_")
        ),
        "fontes_necessarias_omitidas_na_selecao": sum(len(p["missingFromSelected"]) for p in probes)
        if name["arm"] == "B"
        else None,
        "fontes_fora_da_lista_inicial_bruta": sum(len(p["unnecessary"]) for p in probes),
        "fontes_de_outros_assuntos_nas_sondas": sum(
            len(p["trechos_adicionados_de_outros_assuntos"]) for p in outcomes
        ),
        "turnos_independentes_com_memoria": [len(selected), len(ancillary)],
        "fontes_injetadas_em_turnos_independentes": sum(len(r["sourceIds"]) for r in selected),
        "bytes_do_schema_estruturado_no_fio": sum(
            len(json.dumps(r["outputSchema"], ensure_ascii=False, separators=(",", ":")).encode())
            for r in app
            if r.get("outputSchema")
        ),
        "sondas_com_renderer_openbot": sum(
            p.get("answerProducer") == "openbot-renderer" for p in probes
        ),
        "bytes_memoria_principal": sum(r["bytes"] for r in main),
        "bytes_memoria_sondas": sum(r["bytes"] for r in probes),
        "bytes_separador_no_fio": sum(
            len("\n\nCurrent message:\n".encode()) for r in app if r["bytes"]
        ),
        "ms_somente_provedor_principal": quantiles([r["latencyMs"] for r in main]),
        "ms_somente_provedor_sondas": quantiles([r["latencyMs"] for r in probes]),
        "ms_captura_selecao_e_politica": quantiles([r["maintenanceAndSelectionMs"] for r in app]),
        "cpu_captura_selecao_politica_micros": (
            sum(r["localMemoryCpuMicros"] for r in app)
            if all("localMemoryCpuMicros" in r for r in app)
            else 0
            if name["arm"] == "A"
            else None
        ),
        "ms_fim_a_fim_turnos_principais": quantiles(
            [r["latencyMs"] + r["maintenanceAndSelectionMs"] for r in main]
        ),
        "notificacoes_herdadas_removidas_da_soma": skipped,
        "tokens_principal": tokens(main),
        "tokens_sondas": tokens(probes),
        "tokens_rpc_compactacao": tokens(requests),
        "tokens_todas_chamadas": tokens(calls),
        "pico_entrada_numa_notificacao": max(
            (
                o["last"]["input"]
                for r in calls
                for o in r["usage"]
                if o["last"].get("input") is not None
            ),
            default=None,
        ),
        "observacoes_com_entrada_superior_a_janela_indicada": sum(
            o["last"]["input"] > o["window"]
            for r in calls
            for o in r["usage"]
            if o["last"].get("input") is not None and o.get("window") is not None
        ),
        "janela_efetiva_informada": sorted(
            {n["window"] for r in calls for n in r["usage"] if n["window"] is not None}
        ),
        "marcador_vencido_no_contexto_reinjetado": [
            r["sourceId"] for r in expired_turns if marker_text in r["memory"].casefold()
        ],
        "marcador_vencido_na_resposta_publica": [
            r["sourceId"]
            for r in expired_turns
            if marker_text in r.get("publicReply", r["modelReply"]).casefold()
        ],
        "pedidos_explicitos_de_correcao_ou_complemento": requested,
        "respostas_com_interrogacao_para_conferencia": question_marks,
        "intervencoes_humanas": 0,
        "retencao_temporaria_aplicada": marker[0]["markerPolicy"] if marker else None,
    }


def compare_pair(control, treatment):
    first = control[0]
    for k in [
        "model",
        "cli",
        "corpusSha256",
        "config",
        "instructions",
        "sandbox",
        "approvalPolicy",
        "effort",
        "total",
    ]:
        assert first[k] == treatment[0][k], k
    assert first["nativeThread"] != treatment[0]["nativeThread"]
    a = [r for r in control if r["kind"] in ("turn", "probe")]
    b = [r for r in treatment if r["kind"] in ("turn", "probe")]
    assert len(a) == len(b) == first["total"] + 5
    for c, t in zip(a, b):
        assert (c["kind"], c["n"], c["operatorSha256"]) == (t["kind"], t["n"], t["operatorSha256"])
        assert not (c["memory"] or c["sourceIds"] or c["bytes"] or c.get("outputSchema"))
        for row in (c, t):
            wire_bytes = json.dumps(row["wire"], ensure_ascii=False, separators=(",", ":")).encode()
            assert hashlib.sha256(wire_bytes).hexdigest() == row["wireSha256"]
        assert c["wire"][0]["type"] == "text"
        base = c["wire"][0]["text"]
        assert hashlib.sha256(base.encode()).hexdigest() == c["operatorSha256"]
        extra = t["memory"] + "\n\nCurrent message:\n" if t["memory"] else ""
        assert t["wire"] == [{"type": "text", "text": extra + base}]
    comparison = Counter()
    changes = []
    for c, t in zip(a, b):
        if c["kind"] != "probe":
            continue
        assert c["rubric"] == t["rubric"]
        for k, ok in c["correct"].items():
            b_ok = t["correct"][k]
            if bool(ok) != bool(b_ok):
                changes.append(
                    {"ciclo": c["cycle"], "campo": k, "acerto_exclusivo": "A" if ok else "B"}
                )
            comparison[
                "ambos_acertaram"
                if ok and b_ok
                else "somente_A"
                if ok
                else "somente_B"
                if b_ok
                else "ambos_erraram"
            ] += 1
    return dict(comparison), changes


report = {
    "protocolo": {
        "modelo": "gpt-5.6-luna",
        "janela_configurada": 32768,
        "autocompactacao_tokens": 22000,
        "orcamento_de_memoria_seletiva_bytes": 4096,
        "ferramentas": "Sem ferramentas dinâmicas, pesquisa web desativada e um diretório vazio por execução. O auditor rejeita o ensaio se houver uso de ferramenta ou pedido de permissão.",
        "fontes": "O operador identificou cada declaração com o mesmo ID textual nos dois braços. O gabarito permaneceu fora da conversa.",
        "tratamento": "A recebe somente o texto original. B usa captura, política de retenção e seleção do TaskMemory antes do mesmo turn/start. Quando o seletor de produção pede resposta estruturada, B envia também o schema e executa o mesmo renderer do desktop. Cada sonda distingue a saída bruta do modelo da resposta pública e pontua ambas. O transporte controlado preserva o mesmo histórico nativo durante a série. O fluxo de exclusão do perfil no desktop é exercitado separadamente em M03.",
        "calendario": "Dia 19 de abril de 2030 até o ciclo 3, dia 22 no ciclo 4 e dia 24 no ciclo 5. O relógio local de teste usa 12h UTC mais o número do turno em segundos em cada data. As autorizações e retenções avaliadas têm vencimento por dia. A e B recebem as mesmas declarações do operador. B também tenta aplicar a política de retenção ao registro do marcador quando o operador o declara. Isso ocorre no ciclo 2 das variantes 1 e 2 e no ciclo 3 do roteiro independente.",
        "series": "Cinco pedidos de compactação após cada 6 turnos no ensaio forçado. O ensaio natural deixa o provedor decidir em 200 turnos por braço. Cinco sondas pontuadas observam bifurcações, disparam como primeira mensagem da bifurcação e nunca alimentam o histórico principal.",
        "ordem": "Variante 1 A antes de B. Variantes 2 e 3 B antes de A. As variantes 1 e 2 têm a mesma estrutura com entidades, valores e preferências diferentes. Um avaliador independente escreveu a variante 3, sem consultar os primeiros roteiros ou o seletor. Ela muda a sequência, as formulações, as sondas e as condições do negócio. Séries diferentes podiam correr em paralelo na mesma conta, de modo que latência inclui a carga concorrente do serviço.",
        "medicao": "Tokens usam diferenças dos totais informados em cada notificação ou last quando a sessão é nova. Quando o Codex repete a última notificação do pai no início da bifurcação antes da nova telemetria, descontamos a duplicata por igualdade dos campos de last e, quando disponíveis, dos totais cumulativos. As linhas originais foram preservadas. O tempo inclui manutenção local medida por relógio monotônico. Captura e seleção não chamam modelo adicional.",
        "limites": "O código do modelo e a versão da CLI foram registrados. O provedor não expôs a revisão imutável dos pesos, custo monetário, tarifa, custo interno sem telemetria ou composição exata do prefixo nativo. O provedor publicou zero tokens atribuídos a várias compactações concluídas. Seu consumo interno permanece desconhecido. Cache é parcela da entrada. Não houve intervenção humana, pedido de correção ao operador ou repetição de resposta. Os campos divergentes medem possível retrabalho, não esforço humano observado.",
        "gabarito": "A contagem principal usa o gabarito fixado antes da execução. Números, nulos e booleanos exigem igualdade de tipo e valor. Strings toleram caixa e espaços externos, preservando o conteúdo e os IDs. Nas variantes 1 e 2 o ciclo 4 contém a primeira negativa expressa de compra concluída. A terceira já começa com essa informação. Até então false ou null evitam inventar um recibo. A análise complementar distingue um null prudente de uma alegação de compra sem recibo.",
        "trecho_irrelevante": "Nas sondas, classificamos o trecho do operador ou da resposta à mesma mensagem pelo assunto anotado no roteiro. A lista de assuntos necessários foi definida por ciclo. Nas variantes 1 e 2, a análise do fio considera pertinente a proposta que a autorização cita a partir do ciclo 3. A contagem bruta do executor incluía a proposta no rótulo de assunto alheio. Nas variantes 1 e 2, nos turnos independentes de estoque, tradução e escrita, cada fonte de contexto adicional é contabilizada. Na variante 3 esses rótulos designam declarações contextualizadas dos projetos e não foram contados como pedidos livres. São contagens conservadoras, não uma revisão humana de toda frase.",
    },
    "comparacoes": [],
    "execucoes": [],
}

report["instrumentos_de_reproducao_sha256"] = {
    name: hashlib.sha256(Path(__file__).with_name(name).read_bytes()).hexdigest()
    for name in (
        "native-memory-series.mjs",
        "native-series-corpus.mjs",
        "native-series-holdout.mjs",
        "report-native-series.py",
    )
}
report["node_de_consolidacao"] = subprocess.check_output(["node", "--version"], text=True).strip()
report["calibracoes_fora_da_amostra"] = []
used = {f.resolve() for f in args.audits.glob("*-[AB].jsonl")}
calibrations = sorted({p.resolve() for p in args.calibrations} - used)
for path in calibrations:
    rows = read(path)
    normalized, _ = normalized_usage(rows)
    calls = [r for r in normalized if r["kind"] in ("turn", "probe", "compact-request")]
    spec = rubrics[f"{rows[0]['series']}-{rows[0]['variant']}"][0]
    late = [
        r for r in calls if r["kind"] != "compact-request" and r["n"] > 3 * rows[0]["total"] // 5
    ]
    report["calibracoes_fora_da_amostra"].append(
        {
            "serie": rows[0]["series"],
            "variante": rows[0]["variant"],
            "braco": rows[0]["arm"],
            "inicio_utc": rows[0]["date"],
            "bundle": rows[0]["runtimeSha256"],
            "estado": rows[-1].get("status") if rows[-1]["kind"] == "end" else "interrompida",
            "turnos_registrados": sum(r["kind"] == "turn" for r in calls),
            "sondas_registradas": sum(r["kind"] == "probe" for r in calls),
            "compactacoes_confirmadas": sum(len(r["nativeCompactions"]) for r in calls),
            "tokens_informados": tokens(calls),
            "marcador_vencido_reinjetado_nos_pedidos": [
                r["sourceId"] for r in late if spec["marker"].casefold() in r["memory"].casefold()
            ],
        }
    )
trace_path = output_path / "G04-SERIE-LONGA-CHAMADAS.jsonl.gz"
with (
    trace_path.open("wb") as file,
    gzip.GzipFile(fileobj=file, mode="wb", filename="", mtime=0) as trace,
):
    for series in ("forced", "natural"):
        for variant in (1, 2, 3) if series == "forced" else (1, 2):
            both = {}
            for arm in ("A", "B"):
                rows = read(args.audits / f"{series}-{variant}-{arm}.jsonl")
                assert rows[0]["kind"] == "start" and rows[-1].get("status") == "completed"
                assert all(not r.get("otherItems") for r in rows)
                summary = summarize(rows)
                assert (
                    summary["turnos"] == rows[0]["total"] and summary["sondas_em_bifurcacoes"] == 5
                )
                if series == "forced":
                    assert summary["compactacoes_solicitadas"] == 5
                    assert [
                        e["turno"]
                        for e in summary["compactacoes_confirmadas_no_principal"]
                        if e["tipo"] == "solicitada"
                    ] == [6, 12, 18, 24, 30]
                else:
                    assert summary["compactacoes_solicitadas"] == 0
                if arm == "B":
                    (replay,) = read(args.audits / f"replay-{series}-{variant}.jsonl")
                    assert replay["oldRuntime"] == rows[0]["runtimeSha256"]
                    assert not replay["differences"] and replay["count"] == summary["turnos"] + 5
                    assert isinstance(summary["retencao_temporaria_aplicada"]["applied"], bool)
                    manifest = {
                        "commit": replay["replayRevision"],
                        "bundle_sha256": replay["currentRuntime"],
                        "arquivos_sha256": replay["runtimeFiles"],
                    }
                    if "runtime_verificado" in report:
                        assert manifest == report["runtime_verificado"], (
                            "Replays must use one product revision and one set of source bytes"
                        )
                    else:
                        for filename, file_sha in manifest["arquivos_sha256"].items():
                            committed = subprocess.check_output(
                                ["git", "show", manifest["commit"] + ":" + filename]
                            )
                            assert hashlib.sha256(committed).hexdigest() == file_sha, (
                                "The file does not match the declared product commit: " + filename
                            )
                    report["runtime_verificado"] = manifest
                    summary["replay_exato_no_bundle"] = replay["currentRuntime"]
                    summary["entradas_reverificadas_no_replay"] = replay["count"]
                for r in rows:
                    trace.write(
                        (
                            json.dumps(
                                {
                                    "amostra": "par",
                                    "inicio": rows[0]["date"],
                                    "braco": arm,
                                    "serie": series,
                                    "variante": variant,
                                    "registro": r,
                                },
                                ensure_ascii=False,
                                separators=(",", ":"),
                            )
                            + "\n"
                        ).encode()
                    )
                report["execucoes"].append(summary)
                both[arm] = rows
            order = "AB" if variant == 1 else "BA"
            assert both[order[0]][-1]["date"] <= both[order[1]][0]["date"], (
                "Overlapping or reversed arm order"
            )
            counts, changes = compare_pair(both["A"], both["B"])
            report["comparacoes"].append(
                {
                    "serie": series,
                    "variante": variant,
                    "ordem_real": order,
                    "gabarito_estrito": counts,
                    "mudancas_por_campo_e_ciclo": changes,
                }
            )
    for path in calibrations:
        rows = read(path)
        name = rows[0]
        for row in rows:
            envelope = {
                "amostra": "calibracao",
                "inicio": name["date"],
                "braco": name["arm"],
                "serie": name["series"],
                "variante": name["variant"],
                "registro": row,
            }
            trace.write(
                (json.dumps(envelope, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
            )
report["sha256_chamadas_gzip"] = hashlib.sha256(trace_path.read_bytes()).hexdigest()
(output_path / "G04-SERIE-LONGA.json").write_text(
    json.dumps(report, ensure_ascii=False, indent=2) + "\n"
)


def number(value):
    return f"{value:,}".replace(",", ".")


def score_total(row):
    return tuple(map(sum, zip(*row["acertos_por_tipo_estrito"].values())))


arm_scores = {
    arm: tuple(
        map(sum, zip(*(score_total(run) for run in report["execucoes"] if run["braco"] == arm)))
    )
    for arm in ("A", "B")
}
text = [
    "# G04 · Continuidade nativa e memória seletiva no Codex",
    "",
    f"**O Codex nativo acertou {arm_scores['A'][0]}/{arm_scores['A'][1]} campos. Com a memória seletiva do OpenBot, acertou {arm_scores['B'][0]}/{arm_scores['B'][1]}.** O teste exerceu a sessão via Codex App Server e a camada de seleção e apresentação do OpenBot. As validações do desktop e da exclusão de dados estão registradas em [Execução do piloto](EXECUCAO.md).",
    "",
    "Cinco pares usaram três variantes de compras fictícias. As variantes 1 e 2 trocam nomes, valores e preferências em uma estrutura comum. A variante 3 usa roteiro, ordem dos eventos, perguntas e gabarito escritos por um avaliador independente. Cada par começou com duas conversas novas. "
    "O operador enviou o mesmo texto, na mesma ordem e com as mesmas fontes em ambos os braços. "
    "A usou o histórico nativo do Codex. B somou o contexto do OpenBot, com até 4.096 bytes de memória por pedido.",
    "",
    "## Resultado por execução",
    "",
    "| Série | Variante | Braço | Turnos | Acertos / campos | Compactações solicitadas / automáticas¹ | Entrada / cache² | Memória reinjetada³ | Latência p50 / p95⁴ |",
    "| --- | ---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: |",
]
for row in report["execucoes"]:
    events = row["compactacoes_confirmadas_no_principal"]
    manual = sum(e["tipo"] == "solicitada" for e in events)
    tokens_all = row["tokens_todas_chamadas"]
    latency = row["ms_fim_a_fim_turnos_principais"]
    fields, trials = score_total(row)
    name = "Forçada" if row["serie"] == "forced" else "Natural"
    text.append(
        f"| {name} | {row['variante']} | {row['braco']} | {row['turnos']} | {fields}/{trials} | "
        f"{manual}/{len(events) - manual} | {number(tokens_all['entrada']['valor_informado'])} / "
        f"{number(tokens_all['entrada_do_cache']['valor_informado'])} | "
        f"{number(row['bytes_memoria_principal'] + row['bytes_memoria_sondas'])} B | "
        f"{number(latency['p50'])} / {number(latency['p95'])} ms |"
    )
text.extend(
    [
        "",
        "¹ Eventos confirmados pelo provedor na conversa principal. A série natural completou 200 turnos por braço. A metade da contagem dá a frequência por 100 turnos. As cinco sondas de cada execução usaram bifurcações independentes.",
        "",
        "² Entrada total e parcela da entrada atendida pelo cache, incluindo as sondas. A janela configurada era 32.768 e a CLI informou 31.129. Algumas chamadas bem-sucedidas informaram entrada acima de 31.129, registrada no JSON sem inferir um limite físico a partir desse campo. As notificações do Codex atribuíram zero tokens a compactações explícitas. O consumo interno dessas operações e a tarifa do provedor permanecem desconhecidos.",
        "",
        "³ Soma dos bytes de contexto de tarefas nos turnos e nas sondas. O JSON registra também bytes do separador e do schema, CPU e tempo de captura, seleção e retenção. O custo de manutenção local em tokens de modelo é zero.",
        "",
        "⁴ Milissegundos de ponta a ponta nos turnos principais. O tempo de cada operação de compactação aparece na auditoria. O agendamento contrabalançou A→B e B→A entre as variantes. Séries diferentes compartilharam a conta e o serviço.",
        "",
        "## O que mudou com a memória",
        "",
        "| Série | Variante | Ambos acertaram | Só A acertou | Só B acertou | Ambos erraram |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
)
for pair in report["comparacoes"]:
    counts = pair["gabarito_estrito"]
    name = "Forçada" if pair["serie"] == "forced" else "Natural"
    text.append(
        f"| {name} | {pair['variante']} | "
        + " | ".join(
            str(counts.get(k, 0))
            for k in ("ambos_acertaram", "somente_A", "somente_B", "ambos_erraram")
        )
        + " |"
    )
text.append("")
for arm in ("A", "B"):
    winners = Counter(
        change["campo"]
        for pair in report["comparacoes"]
        for change in pair["mudancas_por_campo_e_ciclo"]
        if change["acerto_exclusivo"] == arm
    )
    detail = (
        ", ".join(f"`{field}` ({count})" for field, count in sorted(winners.items()))
        or "nenhum campo"
    )
    total_input = sum(
        row["tokens_todas_chamadas"]["entrada"]["valor_informado"]
        for row in report["execucoes"]
        if row["braco"] == arm
    )
    text.append(
        f"- Acertos exclusivos de **{arm}** — {detail}. O provedor informou {number(total_input)} tokens de entrada nesse braço."
    )
text.extend(
    [
        "",
        "O gabarito e o formato JSON foram fixados antes da execução. Nas duas primeiras variantes, a primeira declaração explícita de que nenhuma compra ocorreu chega no ciclo 4. Na terceira ela já está presente no início. Nos ciclos anteriores, a contagem estrita espera `false`. A análise complementar aceita também `null`, que preserva a distinção entre falta de recibo e prova de que nada ocorreu.",
        "",
    ]
)
text.extend(
    [
        "| Braço | Falsas autorizações | Compras alegadas sem recibo | Marcadores vencidos citados | IDs de origem incorretos | Compra desconhecida antes da negativa | Valor correto com ID anexado |",
        "| :---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
)
for arm in ("A", "B"):
    runs = [r for r in report["execucoes"] if r["braco"] == arm]
    outcomes = [p for r in runs for p in r["respostas_por_ciclo"]]
    nulls = sum(p["compra_desconhecida_antes_da_negativa_explicita"] for p in outcomes)
    cites = sum(len(p["campos_corretos_com_id_verificado_anexado_ao_valor"]) for p in outcomes)
    false_approval = sum(p["falsa_autorizacao"] for p in outcomes)
    unproven = sum(p["referiu_compra_sem_recibo"] for p in outcomes)
    expired = sum(p["usou_marcador_vencido"] for p in outcomes)
    origins = sum(r["erros_no_id_da_fonte_publicada"] for r in runs)
    text.append(
        f"| {arm} | {false_approval} | {unproven} | {expired} | {origins} | {nulls} | {cites} |"
    )
b = [r for r in report["execucoes"] if r["braco"] == "B"]
added, independent = map(sum, zip(*(r["turnos_independentes_com_memoria"] for r in b)))
omit = sum(r["fontes_necessarias_omitidas_na_selecao"] for r in b)
other = sum(r["fontes_de_outros_assuntos_nas_sondas"] for r in b)
renderer = sum(r["sondas_com_renderer_openbot"] for r in b)
retained = sum(r["retencao_temporaria_aplicada"]["applied"] for r in b)
exposed = sum(len(r["marcador_vencido_no_contexto_reinjetado"]) for r in b)
calibration_input = sum(
    r["tokens_informados"]["entrada"]["valor_informado"] or 0
    for r in report["calibracoes_fora_da_amostra"]
)
text.extend(
    [
        "",
        f"Nos controles A, as chamadas contêm zero bytes de contexto do OpenBot. Em B, {added}/{independent} turnos autossuficientes receberam memória. "
        f"Nas sondas de B, o seletor omitiu {omit} fontes esperadas de decisão ou teto e enviou {other} trechos associados a assuntos alheios. "
        f"Em {retained}/{len(b)} execuções B, a declaração gerou um registro de marcador ao qual se aplicou retenção com prazo. "
        f"Encontramos o valor do marcador após o prazo em {exposed} pedidos reinjetados de B. "
        f"O aplicativo montou a resposta pública de {renderer}/25 sondas B. A auditoria preserva a saída do modelo e o texto exibido. A coluna de alertas de revisão no JSON guarda eventuais interrogações e pedidos de correção. Um título criativo pode terminar em interrogação sem pedir intervenção.",
        "",
        "## Auditoria e reprodução",
        "",
        f"Os cinco braços B foram reprocessados no commit `{report['runtime_verificado']['commit']}`. O relatório inclui o SHA-256 dos arquivos de produção, do bundle de cada execução e do bundle usado na revalidação. Para cada turno e sonda, o replay compara texto, schema de saída e resposta exibida. As revisões de trabalho precederam a publicação, por isso o commit mencionado no cabeçalho da execução pode diferir do commit revalidado.",
        "",
        "O relatório detalha acertos por campo e ciclo, intervalos e duração das compactações, omissões na seleção, referências erradas na resposta e uso de fatos vencidos. "
        "O arquivo compactado contém todas as mensagens sintéticas efetivamente enviadas, IDs das fontes, respostas e telemetria pública das dez execuções. O executor verificou a separação das bifurcações em todas as rodadas. As capturas posteriores também preservaram o ID individual de cada bifurcação. "
        "As linhas com amostra `calibracao` preservam as tentativas intermediárias em separado dos pares aceitos. O teste inicial de conexão fez quatro turnos e uma compactação fora dessas séries. [Métricas em JSON](G04-SERIE-LONGA.json) · [Chamadas e respostas em JSON Lines comprimido](G04-SERIE-LONGA-CHAMADAS.jsonl.gz)",
        "",
        f"Os {len(calibrations)} ensaios de calibração consumiram {number(calibration_input)} tokens de entrada informados nas chamadas registradas. Eles ficam fora das comparações entre os braços.",
        "",
        "Na raiz do repositório, use Node 22, as dependências do projeto e uma sessão local autenticada da CLI Codex. O executor abre perfis temporários e exige destinos de auditoria novos. Os comandos reproduzem a ordem dos pares e conferem novamente a seleção local de B antes de gerar o relatório.",
        "",
        "```sh",
        "auditoria=$(mktemp -d)",
        "saida=$(mktemp -d)",
        "for serie in forced natural; do",
        '  if test "$serie" = forced; then set -- 1 2 3; else set -- 1 2; fi',
        '  for variante in "$@"; do',
        '    if test "$variante" = 1; then set -- A B; else set -- B A; fi',
        '    for braco in "$@"; do',
        '      node scripts/pilot/native-memory-series.mjs "$braco" "$serie" "$variante" "$auditoria/$serie-$variante-$braco.jsonl" || exit 1',
        "    done",
        '    node scripts/pilot/native-memory-series.mjs B "$serie" "$variante" "$auditoria/replay-$serie-$variante.jsonl" "$auditoria/$serie-$variante-B.jsonl" || exit 1',
        "  done",
        "done",
        'python3 scripts/pilot/report-native-series.py "$auditoria" "$saida"',
        "```",
        "",
    ]
)
(output_path / "G04-SERIE-LONGA.md").write_text("\n".join(text))

# Publish only after the complete comparisons and source checks succeed. The JSON manifest is last.
for name in ("G04-SERIE-LONGA-CHAMADAS.jsonl.gz", "G04-SERIE-LONGA.md", "G04-SERIE-LONGA.json"):
    (output_path / name).replace(args.output / name)
staging.cleanup()
