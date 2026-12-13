<!--
AUTHORING AID — DO NOT SHIP AS AN EMPTY FORM.

Create this file at product/evolutions/<evolution-id>/PRODUCT-CHANGE.md only when
the owner explicitly identifies a separate evolution or an explicit delivered or
in-production result establishes the existing product baseline. A mature document,
initial Development activity, partial code, branch, or commit is insufficient;
scope already in the initial Product Prototype or Progression stays in the root
artifacts. Replace every placeholder, delete these instructions, omit irrelevant
blocks, and preserve the root Product Prototype as the baseline authority.

Create the package-local PRODUCT-PROGRESSION.md lifecycle index with `status:
shaping` in the same work block. Do not add lifecycle frontmatter here. Its
complete phase map and briefs may wait until the delta is coherent and complete
Progression shaping is requested.

Before alignment, use only a concise current read, baseline interpretation,
proposed delta, meaningful alternatives, consequential assumptions/risks, and
the compact owner decision needed. A clear top-down mandate already supplies
alignment for its explicit fixed elements.
-->
---
schema_version: "product-change/1"
product_id: "<root Product Prototype product_id>"
evolution_id: "<stable-evolution-slug matching the directory>"
updated_at: "<YYYY-MM-DDTHH:MM:SSZ>"
---

# Product Change — <change name>

> **Current read:** <State the baseline, requested delta, person or outcome it serves, why this is the leading direction, and the current recommendation.>

## Baseline and unchanged product

<Link the root Product Prototype as `../../PRODUCT-PROTOTYPE.md`, applicable root Technical Direction, explicit delivered or production results, and owner decisions that form the consolidated baseline. State what remains unchanged and the root invariants, exclusions, or constraints that matter. Other evolutions in flight are excluded unless declared as dependencies.>

## Change mandate

<Top-down only. Preserve explicit fixed change decisions as `[DECIDED]`, distinguish negotiable recommendations and reversible `[ASSUMED]` choices, and expose consequential `[OPEN]` questions. Omit for ordinary exploratory work.>

## Delta thesis and intended outcome

<Explain why this evolution is being considered, which person or product outcome it serves, what should improve, why the approach may be useful, and what evidence or uncertainty changes the decision.>

## Changed product experience

<Describe only what becomes different in the end-to-end experience: trigger, meaningful input, response, remembered state, control, trust, failure, or recovery behavior when material. Make the complete delta understandable without restating unchanged behavior.>

## Delta scope and non-goals

<State the complete boundary of this change, what it intentionally leaves unchanged, and relevant `[EXCLUDED]` outcomes. Do not turn this into a feature backlog, screen inventory, or implementation plan.>

## Evidence, alternatives, and reasoning

<Synthesize only decision-relevant market evidence, benchmarks, alternatives, substitutes, counterevidence, and implications. Separate `[EVIDENCED]` observations from `[INFERRED]` conclusions.>

## Product-enabling capabilities and interactions

<State only capabilities that change this delta's promise, scope, trust, cost shape, or viability. Link applicable root direction and identify another Product Change only when this evolution explicitly depends on it. Stay above stack and implementation architecture.>

## Decisions, assumptions, and open consequences

<Preserve material `[DECIDED]`, `[ASSUMED]`, `[OPEN]`, and `[EXCLUDED]` items. State the consequence of each material assumption or open issue and the lowest-cost way to reduce it when useful.>

## Owner decision

<Record whether the owner chose to proceed, investigate, reframe, pause, or stop, including accepted consequences. The package-local Product Progression owns lifecycle; this decision does not claim implementation.>
