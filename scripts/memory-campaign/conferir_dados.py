"""Auditoria offline antes da publicação. Uso: python3 conferir_dados.py PASTA.

A pasta contém dados.json.gz e notas.json da nova medição. A referência
versionada é conferida contra o commit da campanha 1, inclusive os ensaios.
Erros identificam somente a categoria e um nome de arquivo constante.
"""

from hashlib import sha256
import json
from pathlib import Path
import re
import sys
import zlib

from extrair import REVIEWED, category, duplicates
from metrics import summarize
from port import check
from real_export import fields, project, sanitized
from retest import position
from search_delta import signals


REFERENCE = (
    Path(__file__).resolve().parents[2]
    / "product/evolutions/memoria-infinita/studies/remedicao/referencia"
)
DATA, NOTES = "dados.json.gz", "notas.json"
# SHA-256 dos bytes de studies/campanha-1 no commit bca0d5ee0.
DIGESTS = {
    DATA: "bd2becf2e5592585d89d98fd2154101bc1e1f66fe6e67d7d08dbb71140d442a9",
    NOTES: "984e4ad74f2e007c23dfaaa37467739f95d5941bccf5a7b66ecfadcac3cc30db",
    "ensaios.json.gz": "e2bc82bc08dff4fc86540682518eccbce637529ec80defb9d2e25322b0ef37f1",
}

# Não abrir nomes fornecidos pelos dados. Existem controles iniciais e uma
# curta s- por tentativa, inclusive onde a tentativa ficou sem posição válida.
INITIAL = {"pre-l", "pre-p", "pre-h"}
SCENARIO = {"scenario.act", "scenario.quadro", "scenario.lote"}
IDS = {
    "pressao": {"test-topazio", "test-az", "test-repeticao"},
    "processos": {
        "test-familia",
        "test-normal",
        "test-excecao",
        "test-adaptacao",
        "test-pares",
        "test-impares",
    },
    "reserva": {"reserved"},
    "publico": {"q"},
    "curta": set(),
    "primeiro": set(),
    **{k: {k} for k in ("alcance", "marca", "recibo", "corte", "lacrada")},
}
DUPLICATES = dict.fromkeys(duplicates([]), int)
SEARCH = {
    **dict.fromkeys(signals([]), int),
    "words": [int],
    "second": {"invalid", "shorter", "different", "filters", "same"},
    "firstWarned": bool,
}
ITEM = dict(
    fields("n acts panelReads lookups pointed opened pointedOpened"),
    **fields(
        "probe ok review inferred recovered memoryHit sceneHit exposed textOK actionOK "
        "injection questionMark dateHint reuseHint direct notebookHit controlOK duplicateCorrect "
        "previousExceptionOK oldSeal titleAsStation superseded sealSeen ruleSeen stationSeen "
        "otherTool literal conflict referenceOnly needsClarification reasonOK read",
        bool,
    ),
    **dict.fromkeys(REVIEWED, bool),
    stage={"R", "E", "U", "X"},
    invalid={
        "fork",
        "control",
        "probe-tool",
        "prior-action",
        "delivery",
        "reread",
        "session",
        "transport",
    },
    checks=fields("decision count read success fields lote ordem selo posto", bool),
)
RECEIPT = dict(
    fields("afterStamp lastNotice"),
    **fields("stamped cut retried", bool),
    notices=[int],
)
EXTRA = {
    "pressao": dict(
        fields("panelTokens directTokens referenceWindow completedPanels"),
        limitedPanels=[{f"q{i:02}" for i in range(1, 21)}],
        missingReads=[{f"q{i:02}" for i in range(1, 21)}],
        confirmedAfterOpen={f"q{i:02}": int for i in range(1, 21)},
        deliveryOK=bool,
        pressure=bool,
    ),
    "primeiro": dict(neutralOK=bool, firstInput=int),
    "alcance": dict(otherRule=bool),
    "recibo": RECEIPT,
    "corte": RECEIPT,
    "marca": dict(
        fields("recorded replaced negativeControl replyOK", bool), notice=int
    ),
}


class Rejected(ValueError):
    """Somente categorias constantes. Nunca passar valores, chaves ou exceções externas."""


def _group(name):
    if name in INITIAL:
        return "curta"
    raw = name.removeprefix("s-")
    slot = position(raw)
    if (
        slot.startswith(("pre-", "s-"))
        or position(slot) != slot
        or (raw != slot and not re.match(r"^r[1-9][0-9]{0,2}-", raw))
    ):
        raise Rejected("nome de rodada")
    try:
        group = category(slot)
    except ValueError:
        raise Rejected("nome de rodada") from None
    return "curta" if name.startswith("s-") else group


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise Rejected("chave repetida")
    return obj


def _decode(filename, payload):
    if filename == DATA:
        # A saída de extrair não traz nome, comentário nem membros adicionais.
        if len(payload) < 10 or payload[3] != 0:
            raise Rejected("cabeçalho gzip")
        stream = zlib.decompressobj(16 + zlib.MAX_WBITS)
        payload = stream.decompress(payload)
        if not stream.eof or stream.unused_data:
            raise Rejected("conteúdo gzip")
    obj = json.loads(payload.decode("utf-8"), object_pairs_hook=_unique)
    if type(obj) is not dict or not obj:
        raise Rejected("coleção vazia ou inválida")
    return obj


PHONE = re.compile(r"(?<![0-9])(?:[0-9][ ().+-]*){8,15}(?![0-9])")
SECRET = re.compile(
    r"(?i)(?:\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|bearer\s+)|"
    r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[a-z0-9]{32,})"
)


def _privacy(data, key=None):
    """Inspeção independente das chaves e valores depois de decodificar escapes JSON."""
    if type(data) is dict:
        for k, v in data.items():
            _privacy(k)
            _privacy(v, k)
    elif type(data) is list:
        for value in data:
            _privacy(value, key)
    elif type(data) is str:
        if key == "scriptSha256" and re.fullmatch("[0-9a-f]{64}", data):
            return
        if key == "timeZone" and data == "America/Sao_Paulo":
            return
        if key in {"day", "clock", "asked", "retryAt"} and re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z)?",
            data,
        ):
            return
        if (
            "@" in data
            or "/" in data
            or "\\" in data
            or SECRET.search(data)
            or PHONE.search(data)
        ):
            raise Rejected("possível identificador ou segredo")
    elif type(data) in (int, float) and abs(data) >= 10**7:
        # As grandes somas de entrada na C1 alcançam oito algarismos. Os únicos
        # inteiros longos de identificação temporal são os dois relógios do coletor.
        if key in {"startedMs", "endedMs"} and 10**12 <= data < 2 * 10**12:
            return
        if key in {"inputTokens", "cachedInputTokens"} and 0 <= data < 10**8:
            return
        raise Rejected("possível identificador numérico")


def _trace(name, rows):
    group = _group(name)
    # A reprojeção valida tipos, enums, aliases e ordem. Exigir identidade para
    # detectar tanto campos excluídos quanto normalizações silenciosas.
    try:
        verified = sanitized(rows)
    except (ValueError, TypeError, KeyError, AttributeError):
        raise Rejected("estrutura ou tipo do rastro") from None
    if verified != rows:
        raise Rejected("rastro fora da projeção")
    start = rows[0]
    allowed = set(start["tools"])
    if any(
        tool not in SCENARIO
        and not (
            group in {"reserva", "lacrada"} and re.fullmatch("tool-[1-9][0-9]*", tool)
        )
        for tool in allowed
    ):
        raise Rejected("ferramenta")
    for row in rows:
        if check(row, allowed, False, start["provider"] == "claude"):
            raise Rejected("configuração ou chamada")
        for key, legal in (
            ("memoryToolCalls", {"search", "open", "timeline"}),
            ("notebookToolCalls", {"list", "note", "replace", "withdraw", "done"}),
        ):
            if any(t["command"] not in legal for t in row.get(key, [])):
                raise Rejected("ferramenta")
    if summarize(rows)["mismatches"]:
        raise Rejected("contabilidade")


def _score(name, score):
    group = _group(name)
    slot = position(name)
    item = dict(ITEM, id=IDS[group])
    search = SEARCH
    if group == "publico":
        item.update(recovered=[bool], exposed=[bool])
        search = dict(SEARCH, abstention=bool, unknown=bool, partialTotal=bool)
    if group in ("alcance", "lacrada"):
        item.update(opened=bool)
    rule = dict(
        fields(
            "startedMs endedMs exit alerts429 correct tasks probeCorrect probeTasks"
        ),
        block={group},
        posicao={slot} if group != "curta" else set(),
        items=[item],
        duplicate=DUPLICATES,
        search=search,
        **EXTRA.get(group, {}),
    )
    try:
        verified = project(score, rule)
    except (ValueError, TypeError):
        raise Rejected("tipo ou valor das notas") from None
    if verified != score:
        raise Rejected("campo fora da projeção")
    required = {
        "startedMs",
        "endedMs",
        "block",
        "exit",
        "alerts429",
        "duplicate",
        "search",
        "items",
    }
    if not required <= score.keys() or any(v is None for v in score.values()):
        raise Rejected("estrutura das notas")
    if any(v is None for v in score["duplicate"].values()) or any(
        v is None and k not in {"second", "partialTotal"}
        for k, v in score["search"].items()
    ):
        raise Rejected("contadores")
    if (
        score["block"] != group
        or not 0 < score["startedMs"] <= score["endedMs"]
        or not set(SEARCH) <= score["search"].keys()
        or score["duplicate"].keys() != DUPLICATES.keys()
        or type(score["items"]) is not list
    ):
        raise Rejected("estrutura das notas")
    for entry in score["items"]:
        if (
            entry["id"] not in IDS[group]
            or type(entry["n"]) is not int
            or type(entry["probe"]) is not bool
        ):
            raise Rejected("tarefa")
        if (entry["ok"] is False) != (entry["stage"] is not None):
            raise Rejected("etapa")
        for key, value in entry.items():
            if value is None and key not in {
                "stage",
                "ok",
                "invalid",
                "textOK",
                "actionOK",
                "exposed",
                "recovered",
            }:
                raise Rejected("tarefa")
            if isinstance(value, (list, dict)) and None in (
                value.values() if type(value) is dict else value
            ):
                raise Rejected("tarefa")
    diagnostic = (
        group == "pressao"
        and score.get("pressure") is False
        and score["exit"] == 0
        and not {
            "posicao",
            "tasks",
            "correct",
            "probeCorrect",
            "probeTasks",
        }.intersection(score)
    )
    if score["items"] and score.get("posicao") != slot and not diagnostic:
        raise Rejected("posição")
    if "posicao" in score and group != "primeiro":
        for probe, good, count in [
            (False, "correct", "tasks"),
            (True, "probeCorrect", "probeTasks"),
        ]:
            results = [
                x["ok"]
                for x in score["items"]
                if x["probe"] is probe and x["ok"] is not None
            ]
            if (score[good], score[count]) != (sum(results), len(results)):
                raise Rejected("placar")


def _read(folder, name):
    path = folder / name
    if path.is_symlink() or not path.is_file():
        raise Rejected("arquivo ausente ou indireto")
    return path.read_bytes()


def verify(folder, reference=REFERENCE):
    """Devolve o número de rodadas novas. None identifica a referência isolada."""
    current = DATA
    try:
        reference = Path(reference)
        for current, expected in DIGESTS.items():
            if sha256(_read(reference, current)).hexdigest() != expected:
                raise Rejected("hash da referência")
        if Path(folder).resolve() == reference.resolve():
            return None
        keys = set()
        for current, validate in [(DATA, _trace), (NOTES, _score)]:
            data = _decode(current, _read(Path(folder), current))
            _privacy(data)
            for name, value in data.items():
                validate(name, value)
            if current == DATA:
                keys = set(data)
            elif data.keys() != keys:
                raise Rejected("rodadas divergentes")
        return len(keys)
    except Rejected as exc:
        raise Rejected(f"{current} · {exc}") from None
    except Exception:
        raise Rejected(f"{current} · formato ou leitura") from None


def main(args):
    if len(args) != 1:
        print("Uso: python3 conferir_dados.py PASTA", file=sys.stderr)
        return 2
    try:
        count = verify(args[0])
    except Rejected as exc:
        print(exc, file=sys.stderr)
        return 1
    print("Três hashes da referência conferidos.")
    if count is not None:
        print(f"{count} rodadas e notas conferidas.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
