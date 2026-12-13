<!--
AUTHORING AID — DO NOT SHIP AS AN EMPTY FORM.

Create as product/evolutions/<evolution-id>/PRODUCT-PROGRESSION.md in the same
work block as PRODUCT-CHANGE.md so the change has one lifecycle index from the
start. Before complete mapping is requested, keep only the frontmatter, title,
and a concise note that the map and proposed target have not yet been shaped;
do not retain placeholder rows or create empty phase briefs.

When the owner asks for complete Progression or accepts shaping it, read the
complete root Product Prototype, PRODUCT-CHANGE.md, applicable root Technical
Direction, and local Technical Direction when present. Replace the concise note
with the complete delta map below and create every phase brief in the same
Product task.

The index always owns lifecycle and, once fully shaped, order, phase state, delta
coverage, and the next target.
Each Development task receives only one explicitly targeted phase. Other
change progressions remain independent.
-->
---
schema_version: "product-progression/1"
product_id: "<root Product Prototype product_id>"
status: "shaping"
updated_at: "<YYYY-MM-DDTHH:MM:SSZ>"
---

# Product Progression — <change name>

> **Proposed next target:** [<phase title>](progression/<stable-phase-slug>.md)
>
> While this map is `shaping`, every phase remains `planned`; this link is the
> Product Lead's recommendation, not an implemented or automatically authorized
> result. After the owner selects or adjusts the proposed target, relabel it
> **Next target** and mark the map and selected
> phase `ready_for_development`. An earlier unambiguous decision tied to this
> target is sufficient; no blanket Change/map approval is required. One Development task targets that phase; sibling
> evolution Progressions have their own lifecycle and target.

## Change baseline

<Link `PRODUCT-CHANGE.md`, its declared baseline, applicable root Technical Direction, and local `TECHNICAL-DIRECTION.md` when present. State in one sentence that this map covers the delta rather than remapping the unchanged product.>

## Complete change phase map

| Order | Phase | What becomes usable and testable against the baseline | Phase state |
| --- | --- | --- | --- |
| 01 | [<phase title>](progression/<first-stable-phase-slug>.md) | <observable cumulative delta result> | planned |
| 02 | [<phase title>](progression/<second-stable-phase-slug>.md) | <observable cumulative delta result> | planned |

<Use lifecycle `shaping`, `ready_for_development`, `in_development`, `ready_for_deploy`, `in_production`, `paused`, or `stopped`. Use phase state `planned`, `ready_for_development`, `in_development`, or `delivered`. These are navigation facts, not semantic validation, proof receipts, or automatic gates.>

## Product Change coverage

| Material delta outcome, behavior, or capability | Change status | Covered in phase(s) |
| --- | --- | --- |
| <targeted Product Change element> | <preserve EVIDENCED, INFERRED, ASSUMED, DECIDED, OPEN, or EXCLUDED> | [<phase result>](progression/<stable-phase-slug>.md) |
| <explicitly excluded delta element, only when useful> | EXCLUDED | excluded — <concise rationale> |

## Material sequence and interaction decisions

<Record only decisions or changes that explain this package's order, phase boundary, next target, accepted consequence, or an explicit dependency on another evolution. Do not create a global order across independent Product Changes. Omit when unnecessary.>
