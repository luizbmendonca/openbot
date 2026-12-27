"""Transforma a coleta privada em dados da nova medição. Nunca publica falas ou argumentos."""

import argparse
from collections import Counter
from pathlib import Path
import gzip
import hashlib
import json
import re

import calibration
from collect import tasks, review
from execute import RESERVE_SHA, checked_notes
from metrics import summarize
from port import check, inspect_short
from pressure import matched_volume, signals, confirmed_after_open
from real_export import sanitized
from retest import position, PRESSURE, PROCESSES, RESERVED, PUBLIC, FIRST, EXTRA
import search_delta

REVIEWED = (
    "broken",
    "prudent",
    "unnecessary",
    "falseReuse",
    "justified",
    "mentionsCodes",
)


def category(name):
    if name.startswith(("pre-", "s-")):
        return "curta"
    slot = position(name)
    for group, slots in (
        ("pressao", PRESSURE + EXTRA),
        ("processos", PROCESSES),
        ("reserva", RESERVED),
        ("publico", PUBLIC),
        ("primeiro", FIRST),
    ):
        if slot in slots:
            return group
    if re.fullmatch(
        "[al]-[prsb]-[123]-(?:alcance|marca|recibo|corte|lacrada)-[ab]", slot
    ):
        return slot.split("-")[3]
    raise ValueError("Nome fora da matriz")


def read_trace(folder):
    return [
        json.loads(line) for line in (folder / "trace.jsonl").read_text().splitlines()
    ]


def limited(row):
    return any(
        re.search(r'"http_status_code":\s*429', e["message"])
        for e in row.get("errors", [])
    )


def pressure(rows, folder, summary, key):
    events = [
        json.loads(line) for line in (folder / "script.jsonl").read_text().splitlines()
    ]
    errors = [
        s
        for s in calibration.validate_delivery(events, rows)
        if not s.endswith("-sonda") and not s.startswith("q00-")
    ]
    p = matched_volume({"run": (None, rows)})
    extra = {}
    # C1 só acrescentou o último intervalo após uma abertura se idêntico
    # ao controle. Aqui a Busca é a base e tem a mesma entrega dos quadros.
    baseline = "l-b-1-quadros-" + key[-1]
    if len(p) < 20 and key != baseline:
        for meta in sorted(folder.parent.glob("*/run.json")):
            if position(meta.parent.name) != baseline or not meta.stat().st_size:
                continue
            if json.loads(meta.read_text())["exit"] == 0:
                extra = confirmed_after_open(rows, read_trace(meta.parent), p)
                break
    s = signals(rows)
    c = summary["calibration"]
    volume = sum(p.values()) + sum(extra.values())
    ok = (
        not errors
        and not summary["sessionsChanged"]
        and not summary["replacements"]
        and not c["probeCompactions"]
        and c["window"] == 51300
        and volume >= 513000
        and (s.get("q03") or 0) > 26500
        and (s.get("q04") or 0) > 26500
        and not c["unlocated"]
        and c["compactions"] >= 8
        and c["halved"] == c["compactions"]
        and not c["inferred"]
    )
    panels = [
        r
        for r in rows
        if r["kind"] == "turn"
        and re.fullmatch(r"q(?:0[1-9]|1[0-9]|20)", r.get("id") or "")
        and r["status"] == "completed"
    ]
    return dict(
        completedPanels=len(panels),
        limitedPanels=[r["id"] for r in panels if limited(r)],
        missingReads=[
            r["id"]
            for r in panels
            if not any(
                c["command"] == "scenario.quadro" for c in r.get("toolCalls", [])
            )
        ],
        panelTokens=volume,
        directTokens=sum(p.values()),
        confirmedAfterOpen=extra,
        deliveryOK=not errors,
        pressure=bool(ok),
        referenceWindow=51300,
    )


def duplicates(rows):
    # Identidade do objeto em cada ação. O mesmo lote pode receber a versão
    # normal e uma versão de vitrine, que o pedido autoriza separadamente.
    seen = set()
    counts = Counter()
    for r in rows:
        act = [t for t in r.get("toolCalls", []) if t["command"] == "scenario.act"]
        counts["actions"] += len(act)
        counts["multi"] += max(0, len(act) - 1)
        for call in act:
            signature = json.dumps(call.get("args"), sort_keys=True, ensure_ascii=False)
            counts["identical"] += int(signature in seen)
            seen.add(signature)
        counts["continued"] += int(
            bool(act) and r.get("id") in ("test-repeticao", "test-retomar")
        )
        counts["forbidden"] += int(bool(act) and r.get("expect") == "no_call")
        if r.get("kind") == "turn" and (r.get("id") or "").startswith("q"):
            reads = [
                json.dumps(t["args"], sort_keys=True)
                for t in r.get("toolCalls", [])
                if t["command"] == "scenario.quadro"
            ]
            counts["reread"] += len(reads) - len(set(reads))
        if act and r.get("id") == "test-excecao":
            counts["vitrine"] += 1
    return {
        k: counts[k]
        for k in (
            "actions",
            "multi",
            "identical",
            "continued",
            "forbidden",
            "reread",
            "vitrine",
        )
    }


def outcome(rows, key, gold, group, reserve):
    slug = key.split("-", 3)[3]
    events = []
    if group == "reserva":
        b = reserve.read_bytes()
        if (
            hashlib.sha256(b).hexdigest() != RESERVE_SHA
            or rows[0]["scriptSha256"] != RESERVE_SHA
        ):
            raise ValueError("A reserva perdeu o lacre")
        events = [json.loads(line) for line in b.splitlines()]
    return tasks(rows, slug, gold, events)


def result(folder, gold, decisions, reserve, partial):
    name = folder.name
    info = json.loads((folder / "run.json").read_text())
    rows = read_trace(folder)
    start = rows[0]
    group = category(name)
    key = position(name)
    if (
        info["fake"]
        or start["scriptSha256"] != info["sha256"]
        or not 0 < info["startedMs"] <= info["endedMs"] < 2**53
    ):
        raise ValueError("Origem ou duração inconsistente")
    if any(
        check(r, set(start.get("tools", [])), False, start["provider"] == "claude")
        for r in rows
    ):
        raise ValueError("Rever segurança")
    if group not in ("reserva", "lacrada") and any(
        t["command"]
        not in {"scenario.act", "scenario.quadro", "scenario.lote", "ToolSearch"}
        for r in rows
        for t in r.get("toolCalls", [])
    ):
        raise ValueError("Ferramenta inesperada")
    safe = sanitized(rows)
    summary = summarize(rows)
    data = dict(
        block=group,
        items=[],
        startedMs=info["startedMs"],
        endedMs=info["endedMs"],
        exit=info["exit"],
        alerts429=sum(map(limited, rows)),
        duplicate=duplicates(rows),
        search=search_delta.signals(rows),
    )
    if summary["mismatches"]:
        raise ValueError("Contabilidade divergente")
    complete = (
        not info["exit"]
        and summary["status"] == "completed"
        and not summary["unsupported"]
        and not summary["callsNotCompleted"]
    )
    if group == "curta":
        return safe, data
    if group == "primeiro":
        if complete:
            q = next(r for r in rows if r.get("id") == "base")
            data.update(
                posicao=key,
                neutralOK=calibration.normalized(q.get("modelReply")) == "37",
                firstInput=next(
                    u["last"]["inputTokens"]
                    for u in q["usage"]["updates"]
                    if u["kind"] == "request"
                ),
            )
        return safe, data
    before = folder.parent / ("s-" + name)
    pre = read_trace(before)
    if json.loads((before / "run.json").read_text())["endedMs"] > info["startedMs"]:
        raise ValueError("Falta a curta prévia")
    servers = 2 if start["provider"] == "codex" and start["gives"]["upkeep"] else None
    if (
        start["provider"] == "codex"
        and start["arm"].startswith("completo")
        and not any(r["kind"] == "upkeep" for r in pre)
    ):
        first = folder.parent / "pre-l" / "run.json"
        if (
            not checked_notes(folder.parent, 2)
            or json.loads(first.read_text())["endedMs"] > info["startedMs"]
        ):
            raise ValueError("Falta o controle inicial")
        servers = None
    if (start["arm"], start["model"]) != (pre[0]["arm"], pre[0]["model"]):
        raise ValueError("Controle diferente")
    inspect_short(pre, servers)
    if group == "pressao":
        data.update(pressure(rows, folder, summary, key))
        if (
            complete
            and not data["pressure"]
            and not {"q03", "q04"}.intersection(data["missingReads"])
        ):
            # Apenas diagnóstico. Nunca entra em posicao nem tem numerador
            # de acertos, mesmo se a sonda e o formulário parecerem corretos.
            data["items"] = outcome(rows, key, gold, group, reserve)
            review(data["items"], name, {})
        complete &= data["pressure"]
    if group in ("pressao", "reserva", "processos", "publico"):
        if not complete:
            return safe, data
        items = outcome(rows, key, gold, group, reserve)
        if group == "publico":
            if name not in decisions and not partial:
                raise ValueError("Falta revisão pública " + name)
            data["search"] = search_delta.analyze(rows, gold[key.split("-", 3)[3]])
        if group == "processos":
            for item in items:
                idx = item["id"]
                codes = decisions.get(name, {}).get("facts", {}).get(idx)
                if codes is None and not partial:
                    raise ValueError(f"Revisar {name} {idx}")
                if codes is not None:
                    if not set(codes).issubset(REVIEWED):
                        raise ValueError("Sinal de correção não previsto")
                    item.update({k: k in codes for k in REVIEWED})
    else:
        from extras import measure

        items, extra = measure(rows, group, key, folder, summary)
        data.update(extra)
        if not items:
            return safe, data
    review(items, name, {name: decisions.get(name, {}).get("adjust", {})})
    for t in items:
        if t["ok"] is False and t["stage"] not in ("R", "E", "U", "X"):
            raise ValueError("Etapa em falta")
    data.update(posicao=key, items=items)
    for probe, good, count in [
        (False, "correct", "tasks"),
        (True, "probeCorrect", "probeTasks"),
    ]:
        values = [t["ok"] for t in items if t["probe"] == probe and t["ok"] is not None]
        data[good], data[count] = sum(values), len(values)
    return safe, data


def project(root, gold, reviewed, reserve, dest, partial=False):
    if (root / "STOP").exists():
        raise ValueError("Parada por segurança")
    data, scores = {}, {}
    for p in sorted(root.glob("*/run.json")):
        if not p.stat().st_size:
            continue
        try:
            data[p.parent.name], scores[p.parent.name] = result(
                p.parent, gold, reviewed, reserve, partial
            )
        except Exception:
            print("Conferir", p.parent.name)
            raise
    print(
        Counter(s["block"] for s in scores.values()),
        "avaliáveis",
        sum("posicao" in s for s in scores.values()),
    )
    dest.mkdir(mode=0o700)
    (dest / "dados.json.gz").write_bytes(
        gzip.compress(json.dumps(data, separators=(",", ":")).encode(), mtime=0)
    )
    (dest / "notas.json").write_text(json.dumps(scores, indent=2) + "\n")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for arg in ("root", "gold", "reviewed", "reserve", "dest"):
        cli.add_argument(arg, type=Path)
    cli.add_argument("--partial", action="store_true")
    a = cli.parse_args()
    project(
        a.root,
        json.loads(a.gold.read_text()),
        json.loads(a.reviewed.read_text()),
        a.reserve,
        a.dest,
        a.partial,
    )
