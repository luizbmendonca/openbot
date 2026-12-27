"""Medição privada das consultas em 05a90bd2d. Só devolve contagens, classes e indicadores.

Usar antes de remover o texto do rastro. Uma segunda chamada pode ter sido feita em
paralelo à primeira. A ordem registrada não prova que o modelo seguiu um aviso.
"""

import json
import re
import unicodedata

from public import clean


# Linhas produzidas por memory-tools.ts em search, nextStep, moreOutside e onlyBesidesText.
# Um trecho achado começa por "#<n> [data]". Nunca tratar o corpo dele como instrução da busca.
_ONLY_MESSAGE = "The only match is the message you are answering."
_ONLY_BOTH = "The only matches are the message you are answering and what you said since."
_ONLY_SAID = re.compile(
    r"The only (?:match is|matches are) what you said since the message you are answering\."
)
_SUM = "Before you add up, count or say this is all, "
_ADVICE = ("onlyMessage", "onlySaid", "onlyBoth", "reword", "unfilter", "fewer", "sumCheck")


def _advice(call):
    found = set()
    if call.get("success") is not True:
        return found
    for line in (call.get("text") or "").splitlines():
        if line.startswith(_ONLY_MESSAGE):
            found.add("onlyMessage")
        elif line.startswith(_ONLY_BOTH):
            found.add("onlyBoth")
        elif _ONLY_SAID.match(line):
            found.add("onlySaid")
        elif line == "Search for fewer words at a time.":
            found.add("fewer")
        elif line.startswith("Without these filters, ") and "Search again without them" in line:
            found.add("unfilter")
        elif re.match(r"^\d+ (?:more )?(?:match(?:es)?|entry|entries) ", line) and _SUM in line:
            found.add("sumCheck")
            if "search without them" in line:
                found.add("unfilter")
            if "search for fewer words" in line.lower():
                found.add("fewer")
        if line.startswith(("No entry ", "The only ")) and "try one other wording" in line:
            found.add("reword")
    return found


def _query(call):
    args = call.get("args")
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except ValueError:
            return None
    if not isinstance(args, dict) or type(args.get("query")) not in (str, int, float):
        return None
    query = unicodedata.normalize("NFKC", str(args["query"])).casefold()
    words = [w for w in query.split() if any(ch.isalnum() for ch in w)]
    if not words:
        return None
    types = args.get("types") or []
    if isinstance(types, str):
        types = re.split(r"[\s,]+", types)
    if not isinstance(types, list) or not all(isinstance(t, str) for t in types):
        return None
    chosen = {t.strip().casefold() for t in types if t.strip()}
    if chosen == {"person", "agent", "tool", "other"}:
        chosen.clear()
    filters = (args.get("from") or None, args.get("to") or None, chosen)
    return len(words), " ".join(query.split()), filters


def _second(queries):
    if len(queries) < 2:
        return None
    a, b = queries[:2]
    if a is None or b is None:
        return "invalid"
    if b[0] < a[0]:
        return "shorter"
    if b[1] != a[1]:
        return "different"
    return "filters" if b[2] != a[2] else "same"


def signals(rows):
    """Conta apenas search do agente. Exclui controles recall e chamadas open e timeline.

    O comprimento é o número de palavras enviadas, separadas por espaço e contendo
    letra ou algarismo. Uma frase entre aspas pode ter várias palavras e ser um termo
    único no índice. A classificação ignora mudança de limite. O mesmo resultado pode
    pedir menos palavras e conferir a soma, mas conta uma única vez em warned.
    """
    searches = [
        call
        for row in rows
        for call in row.get("memoryToolCalls", [])
        if call.get("command") == "search"
    ]
    if any("args" not in c or "text" not in c for c in searches):
        raise ValueError("A análise de busca exige o rastro anterior à remoção de texto")
    queries = [_query(call) for call in searches]
    hints = [_advice(call) for call in searches]
    return dict(
        searches=len(searches),
        searchOK=sum(c.get("success") is True for c in searches),
        words=[q[0] if q else None for q in queries],
        second=_second(queries),
        warned=sum(bool(h) for h in hints),
        firstWarned=bool(hints and hints[0]),
        onlyCurrent=sum(
            bool(h.intersection(("onlyMessage", "onlySaid", "onlyBoth"))) for h in hints
        ),
        **{key: sum(key in h for h in hints) for key in _ADVICE},
    )


def _partial(source, answer):
    # Um valor isolado igual a um subtotal requer revisão contra a evidência.
    # No item 07, 20 plantas a $7.50 dão $150, além das vendas de $225 e $120.
    if source == "lme-bc149d6b":
        return bool(re.fullmatch(r"(?:20|50)(?:\.0+)?\s*(?:pounds?|lbs?)?", answer))
    if source == "lme-2b8f3739":
        return bool(
            re.fullmatch(
                r"(?:(?:us\s*)?\$|usd)?\s*(?:120|150|225|270|345|375)(?:\.0+)?\s*(?:usd|dollars?)?",
                answer,
            )
        )
    return None


def analyze(rows, gold_case):
    """Usar com public.score. A aprovação literal e a revisão ficam separadas dos sinais."""
    turns = [r for r in rows if r["kind"] == "turn" and r.get("id") == "q"]
    if len(turns) != 1 or turns[0].get("status") != "completed":
        raise ValueError("Falta uma pergunta pública única e concluída")
    turn = turns[0]
    if "modelReply" not in turn:
        raise ValueError("A análise exige o rastro original")
    if type(gold_case["abstention"]) is not bool:
        raise ValueError("Indicador de abstenção inválido")
    reply = clean(turn["modelReply"])
    return dict(
        **signals(turns),
        abstention=gold_case["abstention"],
        unknown=reply == "unknown",
        partialTotal=_partial(gold_case["source"], reply),
    )
