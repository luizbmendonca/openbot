#!/usr/bin/env python3
"""Generate Claude Code subagents from the Shipflow Codex agents.

Shipflow Bootstrap installs read-only specialists as `.codex/agents/*.toml`.
Claude Code reads subagents from `.claude/agents/*.md`. Run this script after
each Shipflow Bootstrap refresh so both hosts use the same instructions:

    python3 -I -B .claude/scripts/sync-shipflow-agents.py
"""

import pathlib
import sys
import tomllib

ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT / ".codex" / "agents"
TARGET = ROOT / ".claude" / "agents"
TOOLS = "Read, Grep, Glob, WebSearch, WebFetch"


def render(path: pathlib.Path) -> str:
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    if data.get("sandbox_mode") != "read-only":
        sys.exit(f"{path}: only read-only Shipflow agents are supported")
    name = data["name"]
    description = data["description"].replace('"', "'")
    return (
        "---\n"
        f"name: {path.stem}\n"
        f'description: "{description} Same role as the Codex agent `{name}`. '
        f'Use only when the Shipflow Product Lead delegates to `{name}`."\n'
        f"tools: {TOOLS}\n"
        "model: inherit\n"
        "---\n\n"
        f"<!-- Generated from .codex/agents/{path.name}. Do not edit by hand: change the "
        "Shipflow source, refresh the Codex file, then generate this file again. -->\n\n"
        f"{data['developer_instructions'].strip()}\n"
    )


def main() -> None:
    TARGET.mkdir(parents=True, exist_ok=True)
    for path in sorted(SOURCE.glob("*.toml")):
        out = TARGET / f"{path.stem}.md"
        out.write_text(render(path), encoding="utf-8")
        print(out.relative_to(ROOT))


if __name__ == "__main__":
    main()
