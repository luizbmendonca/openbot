@AGENTS.md

# Claude Code notes

`AGENTS.md` is the single source of instructions for Codex and Claude Code. Do not copy its rules
here. Change `AGENTS.md`, or change Shipflow and refresh its block.

## Shipflow

Shipflow Bootstrap installs the Shipflow files. Codex and Claude Code read the same copies:

- Skills: `.agents/skills/`. `.claude/skills` is a symlink to that folder. Product definition
  starts with `product-decision-shaping`. Delivery uses `shipflow-delivery`.
- Product specialists: `.codex/agents/*.toml` for Codex. `.claude/agents/*.md` holds the same
  instructions for Claude Code. The skills use the Codex names. Map them as follows:
  `evidence_scout` → `evidence-scout`, `distinguished_product_engineer` →
  `distinguished-product-engineer`, `product_prototype_reviewer` → `product-prototype-reviewer`.
- Do not edit the Shipflow files in this repository. Change them in the Shipflow source, run the
  Bootstrap refresh, then run `python3 -I -B .claude/scripts/sync-shipflow-agents.py`.
