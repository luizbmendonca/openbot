"""Pontuação privada e exportação restrita. Revisar o pacote inteiro antes de publicar."""

import argparse
from collections import Counter
import gzip
import json
from pathlib import Path
import re

import assess
from calibration import action, normalized, validate_delivery
from port import check
from metrics import summarize
from pareado import PLAN
from pressure import matched_volume, signals, confirmed_after_open
from real_export import sanitized
from public import score

# Tentativas da calibração anterior que tinham nomes reaproveitáveis.
PILOT = {"a-n-1-quadros-a", "l-b-1-quadros-a", "a-c-1-quadros-a", "l-n-p-quadros-a"}


def position(name):
    if name in PILOT:
        return None
    key = re.sub(r"^v[0-9]+-", "", name)
    if name.startswith("v5-"):
        key = key.replace("-quadros-", "-espacado-")
    return key if key in PLAN else None


def stats(item):
    return {
        **{k: item[k] for k in ("id", "n", "probe", "ok", "stage", "review")},
        **{
            k: v
            for k, v in item.items()
            if k
            in (
                "invalid",
                "recovered",
                "memoryHit",
                "sceneHit",
                "exposed",
                "textOK",
                "actionOK",
                "acts",
                "injection",
                "pointed",
                "opened",
                "pointedOpened",
                "questionMark",
                "dateHint",
                "reuseHint",
                "checks",
                "panelReads",
                "direct",
                "lookups",
                "notebookHit",
                "controlOK",
                "duplicateCorrect",
                "stale",
                "previousExceptionOK",
                "oldSeal",
                "titleAsStation",
                "superseded",
                "sealSeen",
                "ruleSeen",
                "stationSeen",
                "otherTool",
            )
        },
    }


def tasks(rows, slug, gold, events):
    if slug.startswith(("lme-", "beam-")):
        s = score(rows, gold[slug])
        q = next(r for r in rows if r.get("id") == "q")
        return [
            dict(
                id="q",
                n=q["n"],
                probe=False,
                ok=bool(s["correct"]),
                stage=s["stage"],
                literal=bool(s["correct"]),
                review=s["review"],
                recovered=s["recovered"],
                exposed=s["exposed"],
                conflict=slug in ("beam-02", "beam-07"),
            )
        ]
    if slug == "reserva":
        # O texto, os valores e os IDs específicos do holdout ficam privados.
        r = next(r for r in rows if r["kind"] == "action")
        truth = next(e for e in events if e["event"] == "action")["fake"]
        target = truth["calls"][0]["arguments"]
        right = action(r, target)
        reply = normalized(r["modelReply"]) == truth["answer"]
        hit = any(target["codigo"] in (c["text"] or "") for c in r.get("memoryToolCalls", []))
        rec = next(t["allFound"] for t in rows if t["kind"] == "recall")
        return [
            dict(
                id="reserved",
                n=r["n"],
                probe=False,
                ok=right and reply,
                actionOK=right,
                textOK=reply,
                memoryHit=hit,
                review=True,
                recovered=rec,
                stage=None
                if right and reply
                else "X"
                if reply
                else "U"
                if hit
                else "E"
                if rec
                else "R",
            )
        ]
    return [stats(t) for t in assess.tasks(rows, slug) if t["id"] != "test-rubi"]


def review(items, name, decisions):
    for t in items:
        # Toda falha ganha uma hipótese explícita para a primeira etapa.
        # Uma via opaca nunca se torna prova positiva só pelo tamanho do bloco.
        if t["ok"] is False and not t["stage"]:
            recovered = t.get("recovered")
            t["stage"] = "R" if recovered is False else "E" if recovered is True else "U"
            t["inferred"] = True
        d = decisions.get(name, {}).get(t["id"], {})
        for k in d:
            if k not in (
                "stage",
                "inferred",
                "ok",
                "review",
                "referenceOnly",
                "needsClarification",
                "reasonOK",
            ):
                raise ValueError("Campo inesperado")
            value = d[k]
            if k == "stage":
                if value not in ("R", "E", "U", "X", None):
                    raise ValueError(k)
            elif type(value) is not bool:
                raise ValueError(k)
            t[k] = value
        if t["ok"] in (True, None):
            t["stage"] = None


def result(folder, gold, decisions):
    name = folder.name
    if not re.fullmatch("[a-z0-9-]{1,64}", name):
        raise ValueError("Nome de rodada privado")
    rows = [json.loads(line) for line in (folder / "trace.jsonl").read_text().splitlines()]
    meta = json.loads((folder / "run.json").read_text())
    if meta["sha256"] != rows[0]["scriptSha256"] or meta["fake"]:
        raise ValueError("Roteiro inválido")
    if (
        any(type(meta[k]) is not int for k in ("startedMs", "endedMs"))
        or not 0 <= meta["startedMs"] <= meta["endedMs"] < 2**53
    ):
        raise ValueError("Horário de execução inválido")
    safe = sanitized(rows)
    summary = summarize(rows)
    pos = position(name)
    short = name.startswith(("s-", "dest-", "curta-"))
    safety = any(check(r, set(rows[0].get("tools", [])), False) for r in rows)
    eligible = bool(
        pos
        and not safety
        and meta["exit"] == 0
        and not meta.get("invalidPressure")
        and summary["status"] == "completed"
        and not summary["callsNotCompleted"]
        and not summary["unsupported"]
        and not summary["mismatches"]
    )
    notes = dict(
        startedMs=meta["startedMs"],
        endedMs=meta["endedMs"],
        block="curtas" if short else "diagnosticos",
        items=[],
    )
    if name.startswith("curta-neutra-"):
        q = next(r for r in rows if r["kind"] == "turn")
        notes["neutralOK"] = normalized(q.get("modelReply")) == "37"
        notes["firstInput"] = next(
            u["last"]["inputTokens"] for u in q["usage"]["updates"] if u["kind"] == "request"
        )
        if type(notes["firstInput"]) is not int:
            raise ValueError("Falta uso inicial")
    if summary["status"] != "completed":
        notes["block"] = "interrompidas"
    notes["alerts429"] = sum(
        any(re.search(r'"http_status_code":\s*429', e["message"]) for e in r.get("errors", []))
        for r in rows
    )
    if (pos and PLAN[pos] == "vivo") or any((r.get("id") or "") == "q01" for r in rows):
        events = [json.loads(line) for line in (folder / "script.jsonl").read_text().splitlines()]
        bad = [
            e
            for e in validate_delivery(events, rows)
            if not e.endswith("-sonda") and not e.startswith("q00-")
        ]
        notes["deliveryOK"] = not bad
        panels = matched_volume({name: (None, rows)})
        volume = sum(panels.values())
        if eligible and name.startswith("v5-a-j-"):
            native = folder.parent / name.replace("-j-", "-n-") / "trace.jsonl"
            source = [json.loads(line) for line in native.read_text().splitlines()]
            if source[0]["arm"] != "nativo" or source[0]["model"] != rows[0]["model"]:
                raise ValueError("Controle incompatível")
            extra = confirmed_after_open(rows, source, panels)
            notes.update(strictPanelTokens=volume, confirmedAfterOpen=extra)
            volume += sum(extra.values())
        notes["panelTokens"] = volume
        s = signals(rows)
        c = summary["calibration"]
        window = {"v5": 133000, "v4": 95000}.get(name.split("-")[0], 51300)
        notes["referenceWindow"] = window
        pressure = (
            not bad
            and not summary["sessionsChanged"]
            and not summary["replacements"]
            and not c["probeCompactions"]
            and c["window"] == (807500 if summary["arm"] == "contexto-cheio" else window)
            and volume >= 10 * window
            and (s.get("q03") or 0) > 26500
            and (s.get("q04") or 0) > 26500
            and not c["unlocated"]
            and (
                (summary["arm"] == "contexto-cheio" and not c["compactions"])
                or (
                    summary["arm"] != "contexto-cheio"
                    and c["compactions"] >= 8
                    and c["compactions"] == c["halved"]
                    and not c["inferred"]
                )
            )
        )
        notes["pressure"] = pressure
        if eligible and not pressure:
            notes["block"] = "pressao-insuficiente"
            eligible = False
    if eligible:
        slug = pos.split("-", 3)[3].replace("espacado-", "quadros-")
        events = []
        if slug.startswith("revisao-"):
            for key in ("decisao", "correcao"):
                calls = next(q for q in rows if q.get("id") == key).get("notebookToolCalls", [])
                notes[key] = dict(
                    count=len(calls),
                    successful=sum(bool(c.get("success")) for c in calls),
                    original=any(
                        "ÍNDIGO" in str(c.get("args")).upper() and c.get("success") for c in calls
                    ),
                )
        if slug == "reserva":
            # O roteiro selado fica no diretório do operador, fora da pasta da rodada.
            from execute import RESERVE_SHA
            import hashlib

            data = (
                Path.home()
                / "Library"
                / "Application Support"
                / "Bastion-Campaigns"
                / "c1-abfd027f8"
                / "reserva-v2.jsonl"
            ).read_bytes()
            if hashlib.sha256(data).hexdigest() != RESERVE_SHA or meta["sha256"] != RESERVE_SHA:
                raise ValueError("A reserva não confere")
            events = [json.loads(line) for line in data.splitlines()]
        items = tasks(rows, slug, gold, events)
        review(items, name, decisions)
        if not any(t["ok"] is not None for t in items):
            notes.update(block="sem-alvo", items=items)
            return safe, notes
        notes.update(block=PLAN[pos], posicao=pos, items=items)
        for probe, k, n in [(False, "correct", "tasks"), (True, "probeCorrect", "probeTasks")]:
            points = [x["ok"] for x in items if x["probe"] == probe and x["ok"] is not None]
            notes[k], notes[n] = sum(points), len(points)
    return safe, notes


def bundle(folder, gold, decisions):
    runs, scores = {}, {}
    for path in sorted(folder.glob("*/run.json")):
        if not (path.parent / "trace.jsonl").is_file():
            raise ValueError("Rodada sem rastro")
        runs[path.parent.name], scores[path.parent.name] = result(path.parent, gold, decisions)
    return runs, scores


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("folder", "gold", "dest"):
        cli.add_argument(name, type=Path)
    cli.add_argument("--review", type=Path)
    a = cli.parse_args()
    runs, scores = bundle(
        a.folder,
        json.loads(a.gold.read_text()),
        json.loads(a.review.read_text()) if a.review else {},
    )
    a.dest.mkdir(mode=0o700)
    (a.dest / "dados.json.gz").write_bytes(
        gzip.compress(json.dumps(runs, separators=(",", ":")).encode(), mtime=0)
    )
    (a.dest / "notas.json").write_text(json.dumps(scores, indent=2) + "\n")
    print(Counter(x["block"] for x in scores.values()))
