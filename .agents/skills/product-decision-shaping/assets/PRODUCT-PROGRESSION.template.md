<!--
AUTHORING AID — DO NOT SHIP AS AN EMPTY FORM.

Use this only after the owner asks for Product Progression or accepts shaping
it. Read the complete Product Prototype and, when present, the applicable Technical
Direction first.
Replace every placeholder, delete these instructions, and omit anything that
does not improve navigation or authority.

Map the complete in-scope Product Prototype now. Create one concise linked brief
under `product/progression/<stable-phase-slug>.md` for every mapped phase, using
`PRODUCT-PROGRESSION-PHASE.template.md`. The index owns phase order, coverage,
lifecycle, phase states, and next target. Phase briefs have no
frontmatter or authoritative state.

Every phase must be a small cumulative vertical product increment that a person
or the owner can use and exercise. Keep the next target more detailed and future
phases concrete but revisable. Future phases are context, not a combined
Development backlog. Do not add A/B or market-validation gates, stack,
architecture, tasks, estimates, milestones, or horizontal component phases.

This template creates a new 0.7 map. With `status: shaping`, keep every phase
`planned` and link one **Proposed next target** as the Product Lead's recommendation.
After the owner selects or adjusts the proposed target, set the map and selected
phase to `ready_for_development`. An earlier unambiguous instruction tied to that
target is sufficient; do not ask twice, require blanket approval of the Product
Prototype or map, or add a review gate. Development or deployment may later record factual
`in_development`, `delivered`, `ready_for_deploy`, and `in_production` state.
These labels orient tasks; they are not gates or automatic transitions.
-->
---
schema_version: "product-progression/1"
product_id: "<stable-product-slug matching PRODUCT-PROTOTYPE.md>"
status: "shaping"
updated_at: "<YYYY-MM-DDTHH:MM:SSZ>"
---

# Product Progression

> **Proposed next target:** [<phase title>](progression/<stable-phase-slug>.md)
>
> While this map is `shaping`, all phases remain `planned`; this link is the
> Product Lead's recommendation. After the owner accepts or adjusts the current
> proposed target, relabel it **Next target** and mark the map and selected phase
> `ready_for_development`. One Development
> task targets one phase. Future phases remain revisable context.

## Complete phase map

| Order | Phase | What becomes usable and testable | State |
| --- | --- | --- | --- |
| 01 | [<phase title>](progression/<first-stable-phase-slug>.md) | <observable cumulative product result> | planned |
| 02 | [<phase title>](progression/<second-stable-phase-slug>.md) | <observable cumulative product result> | planned |

## Product Prototype coverage

| Material outcome, behavior, or capability | Prototype status | Covered in phase(s) |
| --- | --- | --- |
| <targeted Product Prototype element> | <preserve its source label: EVIDENCED, INFERRED, ASSUMED, DECIDED, OPEN, or EXCLUDED> | [<phase result>](progression/<stable-phase-slug>.md), <and later phase if it matures there> |
| <explicitly out-of-scope element, only when useful> | EXCLUDED | excluded — <concise rationale> |

## Material sequence decisions

<Record only owner decisions or material changes that explain the order,
boundary, next target, or an accepted product consequence. Do not preserve a
conversation transcript, routine implementation choice, or mandatory
recommendation code. Omit this section when it adds no useful context.>
