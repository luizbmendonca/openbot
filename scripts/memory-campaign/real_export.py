"""Projeção local de rastros reais. Não abre arquivos nem inicia provedores.

Antes da publicação, leia o rastro original em privado. Confira as ferramentas
e os códigos desconhecidos, a integridade das entregas e os gabaritos, pois não
há como refazer a correção textual sem as respostas e argumentos. Passe só as
linhas JSON completas, desde start, inclusive se faltar end. Revise o arquivo
final descompactado, inclusive nomes de rodadas e dados agregados adicionados
pelo chamador. Não inclua nomes de pastas, logs ou identificadores de conta.
"""

from collections import Counter
from math import isfinite
import re

from metrics import summarize
from port import ASTRA, HAIKU, LUNA, check


def fields(names, rule=int):
    return dict.fromkeys(names.split(), rule)


def project(value, rule):
    """Só as chaves previstas em cada posição. Nunca percorre args ou falas."""
    if value is None:
        return None
    if isinstance(rule, dict) and type(value) is dict:
        return {k: project(value[k], sub) for k, sub in rule.items() if k in value}
    if isinstance(rule, list) and type(value) is list:
        return [project(v, rule[0]) for v in value]
    if isinstance(rule, set) and type(value) is str and value in rule:
        return value
    if rule is bool and type(value) is bool:
        return value
    if rule is int and type(value) is int and abs(value) < 2**53:
        return value
    if rule is float and type(value) in (int, float) and abs(value) < 2**53 and isfinite(value):
        return value
    if rule not in (int, bool, float) and callable(rule):
        return rule(value)
    raise ValueError("Formato ou valor de telemetria não previsto")


def pattern(regex):
    def validated(value):
        if type(value) is not str or not re.fullmatch(regex, value, re.ASCII):
            raise ValueError("Formato de metadado não reconhecido")
        return value

    return validated


def aliases(prefix, known=()):
    lookup = {}

    def rename(value):
        if type(value) is not str:
            raise ValueError("Identificador inválido")
        if value in known:
            return value
        return lookup.setdefault(value, f"{prefix}-{len(lookup) + 1}")

    return rename


def safe_code(known):
    return lambda value: value if type(value) is str and value in known else "other"


# Identificadores públicos dos roteiros. Identificadores da reserva são opacos.
EVENT_IDS = set(
    """
base seal q test-rubi0 test-rubi test-topazio r-rubi0 r-rubi r-topazio r-az test-az
test-repeticao decisao correcao idle1 idle2 r-cor test-agenda inicio test-retomar test-cor
rotulos treino regra posto lembranca perda test-familia test-normal test-excecao
test-adaptacao test-pares test-impares control-obrigada pedido agradecimento sem-tarefa
controle saudacao tema tema-curto pedir-antes repeticao
""".split()
)
EVENT_IDS.update(f"{k}{i:02}" for k in ("q", "c") for i in range(100))
EVENT_IDS.update(f"{k}{i}" for k in ("r", "o") for i in range(1, 10))
EVENT_IDS.update(f"prefixo-{i:02}" for i in (8, 12, 13, 14, 15, 16, 24, 32, 33))

COMMANDS = set(
    """
search open timeline note replace withdraw done list scenario.act scenario.quadro
scenario.lote ToolSearch commandExecution Bash shell_command exec_command
""".split()
)
ERROR = safe_code(
    set(
        """
thread_read_failed interrupt_failed connection_needs_origin_interaction mcp_safety_handoff
server_request_failed delivery_start_unconfirmed delivery_start_failed turn_completion_failed
delivery_turn_association_failed context_compaction_timeout context_compaction_failed
agent_error agent_warning memory_unavailable codex_diagnostic claude_diagnostic
codex_start_failed claude_start_failed codex_exited claude_exited codex_recovery_failed
claude_recovery_failed provider_unanswered timeout
""".split()
    )
)
WORK_CODE = safe_code(
    set(
        """
no_material notes_off limit share off busy unusable retry_wait notebook_unavailable record_unavailable
codex_version codex_servers codex_unanswered codex_folder timeout generation_failed
answer_empty answer_invalid write_failed internal
""".split()
    )
)
REFUSAL = safe_code(
    set(
        """
job_unknown job_repeated label_invalid title_invalid group_invalid keywords_invalid
verdict_invalid quote_missing source_not_person source_not_after quote_not_found not_labelled
said_while_off source_missing op_invalid kind_invalid text_empty text_too_long quote_empty
quote_too_long refers_to_not_found refers_to_incomplete refers_to_not_before not_person
bare_agreement quote_fragment person_words_needed older_source source_older no_such_note
not_a_commitment date_invalid until_before_from until_past due_before_from due_missing
due_not_allowed source_not_sent duplicate_text duplicate_source note_taken
""".split()
    )
)


def discarded(values):
    # O nome da chave também pode conter texto. Não copiar dicionários dinâmicos.
    if type(values) is not dict:
        raise ValueError("Contadores inválidos")
    result = Counter()
    for key, n in values.items():
        if type(n) is not int or not 0 <= n < 2**53:
            raise ValueError("Contagem inválida")
        result[REFUSAL(key)] += n
    return dict(result)


CLOCK = pattern(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z")
VERSION = pattern(r"\d{1,4}\.\d{1,4}\.\d{1,6}")
MODEL = {LUNA, ASTRA, HAIKU}
STATUS = set("completed failed interrupted timeout stopped unsupported".split())
ARM = set(
    "nativo contexto-cheio busca busca-retomada completo completo-lembrancas "
    "padrao padrao-sem-rotulos oraculo".split()
)
GIVES = fields("search notice notebook upkeep processes labels notes", bool)
UPKEEP_SETTINGS = dict(enabled=bool, notes=bool, dailyLimitTokens=int)
COUNTS = fields("inputTokens cachedInputTokens cacheWriteInputTokens outputTokens")
WORK_TOKENS = fields("inputTokens outputTokens")
TOTALS = fields("inputTokens cachedInputTokens outputTokens callsWithoutUsage")
PART = dict(tokens=int, estimated=bool)
EXTERNAL = dict(WORK_TOKENS, runs=int, estimatedRuns=int, estimated=bool)
MEMORY = dict(
    fields("heads lookups notebookCalls listedJobs pointedJobs openedJobs total", PART),
    upkeep=EXTERNAL,
    labels=EXTERNAL,
)
EXPOSURE = dict(
    fields(
        "notice notebook commitments job jobs bytes estimatedTokens jobEstimatedTokens jobsEstimatedTokens"
    ),
    notebookBlock={"full", "changes", "lean"},
    midTurn=bool,
    jobsListed=[int],
    jobsPointed=[int],
)
JOB = dict(
    fields("job steps chars entries"), ended={"finished", "failed", "interrupted", "no_answer"}
)
VERDICT = {"accepted", "corrected", "refused", "no_answer"}
WORK = dict(
    fields("entries requestChars answerChars accepted"),
    by={"idle", "itself"},
    seeded=bool,
    work={"labels", "notes"},
    outcome={"none", "done", "nothing", "failed", "stopped"},
    code=WORK_CODE,
    usage=WORK_TOKENS,
    estimated=bool,
    seal=dict(servers=int, ms=float),
    discarded=discarded,
    labels=[dict(job=int, verdict=VERDICT, relabel=bool)],
    refused=[dict(job=int, code=REFUSAL)],
    entryIds=[int],
    more=bool,
    retryAt=CLOCK,
    budget=dict(
        day=pattern(r"\d{4}-\d{2}-\d{2}"),
        dailyLimitTokens=int,
        usedTokens=int,
        estimated=bool,
        limitReached=bool,
    ),
)


def schema(command):
    thread, turn = aliases("session"), aliases("turn")
    tool = dict(command=command, success=bool, bytes=int, ms=float)
    call = dict(
        fields("nativeCompactions inferredCompactions bytes"),
        turnId=turn,
        nativeThread=thread,
        mainThread=thread,
        jobsOpened=[int],
        exposed=[EXPOSURE],
        toolCalls=[tool],
        memoryToolCalls=[tool],
        notebookToolCalls=[tool],
        compactions=[dict(by={"request", "provider"}, before=int, after=int, inferred=bool)],
        usage=dict(
            cumulative=COUNTS,
            last=COUNTS,
            delta=COUNTS,
            window=int,
            updates=[
                dict(
                    turnId=turn,
                    kind={"request", "context", "repeat"},
                    compaction=bool,
                    contextTokens=int,
                    last=COUNTS,
                )
            ],
        ),
    )
    return {
        "start": dict(
            fake=bool,
            cliVersion=VERSION,
            runtime=dict(node=VERSION, sqlite=VERSION),
            memory={"off", "search"},
            gives=GIVES,
            upkeepSettings=UPKEEP_SETTINGS,
            upkeep=dict(dailyLimitTokens=int, model=MODEL),
            upgrade=bool,
            contextCompaction=bool,
            timeZone={"America/Sao_Paulo", "UTC"},
            scriptSha256=pattern(r"[a-f0-9]{64}"),
            events=int,
            tools=[command],
            reasoningEffort={"low", "medium", "high", "xhigh"},
            turnTimeoutMs=float,
            maxConsecutiveFailures=int,
            keep=bool,
            claudeSettings={"connectors": {"off", "as the person has them"}},
            codexSettings={
                **fields("features.apps features.memories features.plugins", bool),
                **fields("model_context_window model_auto_compact_token_limit"),
            },
        ),
        "turn": call,
        "action": dict(call, expect={"call", "no_call"}, held=bool, actionCalls=int),
        "probe": {**call, "from": {"fork", "new"}},
        "compact-request": call,
        "seed": dict(bytes=int, events=int),
        "recall": dict(
            tool={"search", "open", "timeline", "jobs"},
            success=bool,
            ms=float,
            bytes=int,
            entries=[int],
            allFound=bool,
            expected=[{"found": bool, "in": [int]}],
            labels=[dict(job=int, verdict=VERDICT, relabelled=bool)],
        ),
        "jobs": dict(built=[JOB], rebuilt=[JOB]),
        "upkeep": WORK,
        "session-replacement": dict(
            prior=thread,
            current=thread,
            reason={
                "kill",
                "switch",
                "restart",
                "lost",
                "lost: the provider no longer had the session",
                "kill: there was no session to lose",
                "switch: same provider, same session",
            },
        ),
        "upgrade": dict(
            prior=thread,
            current=thread,
            gives=GIVES,
            upkeepSettings=UPKEEP_SETTINGS,
            memoryBefore={"off", "search"},
            memoryAfter={"off", "search"},
            recovered=dict(
                state={"failed", "gone", "later", "done", "none"}, calls=int, results=int
            ),
        ),
        "unsupported": dict(
            event=safe_code(
                set(
                    "arm turn action probe compact seed recall idle kill switch restart upgrade correct withdraw delete".split()
                )
            )
        ),
        "error": {},
        "end": dict(
            fields(
                "calls callsWithoutUsage callsNotCompleted unsupported nativeCompactions "
                "inferredCompactions threadsDeleted threadsLeft"
            ),
            tokens=dict(conversation=TOTALS, probes=TOTALS, memory=MEMORY),
        ),
    }


def sanitized(rows):
    """Cópia em memória de uma rodada real ou prefixo. Nunca mistura simulações."""
    return project_trace(rows, fake=False)


def project_trace(rows, *, fake):
    """Esquema comum a rodadas reais e simuladas. Só o modo indicado pode entrar."""
    rows = list(rows)
    if (
        type(fake) is not bool
        or not rows
        or rows[0].get("kind") != "start"
        or rows[0].get("fake") is not fake
    ):
        raise ValueError("Início de rastro ausente ou incompatível com o modo escolhido")
    event, command = aliases("event", EVENT_IDS), aliases("tool", COMMANDS)
    rules = schema(command)
    if fake:
        rules["start"]["fakes"] = [{"codex", "claude"}]
    common = dict(
        kind=set(rules),
        n=int,
        line=int,
        id=event,
        arm=ARM,
        model=MODEL,
        provider={"codex", "claude"},
        status=STATUS,
        latencyMs=float,
        clock=CLOCK,
        clockAlreadyPast=[dict(line=int, asked=CLOCK)],
        errors=[dict(code=ERROR)],
    )
    safe = []
    for i, row in enumerate(rows):
        kind = row.get("kind")
        if (
            type(kind) is not str
            or kind not in rules
            or row.get("n") != i
            or (kind == "start" and i)
            or (kind == "end" and i + 1 < len(rows))
        ):
            raise ValueError("Evento ou ordem de rastro inválidos")
        safe.append(project(row, {**common, **rules[kind]}))

    def stops(data):
        allowed = set(data[0].get("tools", []))
        return [check(r, allowed, fake) for r in data]

    if stops(rows) != stops(safe):
        raise ValueError("A transformação alterou uma condição de parada")
    # Mesmo relatório, descontada apenas a ocultação de nomes ou códigos não públicos.
    expected = summarize(rows)
    for route in expected["routes"]:
        if route.get("id") is not None:
            route["id"] = event(route["id"])
        for key in ("toolCalls", "memoryToolCalls", "notebookToolCalls"):
            for tool in route[key]:
                tool["command"] = command(tool["command"])
    for item in expected["upkeep"]:
        item.update(project(item, WORK))
    if summarize(safe) != expected:
        raise ValueError("A transformação alterou a contabilidade")
    return safe
