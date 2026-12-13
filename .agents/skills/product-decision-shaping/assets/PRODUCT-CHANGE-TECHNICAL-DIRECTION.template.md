<!--
AUTHORING AID — DO NOT SHIP AS AN EMPTY FORM.

Create as product/evolutions/<evolution-id>/TECHNICAL-DIRECTION.md only when
mechanism-level direction materially helps this Product Change or its requested
Progression. Replace every placeholder, delete these instructions, and omit
irrelevant blocks. The document is advisory and non-blocking and applies only to
the delta and its interaction with the baseline.
-->
---
schema_version: "technical-direction/1"
product_id: "<root Product Prototype product_id>"
execution_policy: "advisory_non_blocking"
updated_at: "<YYYY-MM-DDTHH:MM:SSZ>"
---

# Technical Direction — <change name>

> **Direction at a glance:** <State the few technical properties and mechanisms most likely to make this delta work with its baseline. Concrete implementation choices remain with Development.>

## Reading and authority

<Link `PRODUCT-CHANGE.md`, the root Product Prototype as `../../PRODUCT-PROTOTYPE.md`, and only the root Technical Direction sections that materially apply. The root Prototype defines the product baseline; Product Change defines the delta; this document is advisory. No study, benchmark, unknown, or recommendation is a readiness gate.>

## Delta capability directions

<Organize by material capabilities of this change. For each useful subsection connect the changed product need to root or delta invariants, recommended mechanism or boundary, decisive trade-off, Development choices, and material failure or degradation behavior.>

### <Material delta capability>

- **Change need:** <Changed behavior or promise this enables.>
- **Product invariant:** <Only a real baseline or delta invariant and its source; omit when none exists.>
- **Recommended direction:** <Mechanism, system property, or replaceable boundary—not a selected stack.>
- **Why:** <Why it fits this change and what trade-off it accepts.>
- **Development choice:** <Concrete choices deliberately left downstream.>
- **Failure and degradation:** <Only behavior material to the product or trust model.>

## Baseline interaction and coherence

<Explain only how the change fits applicable root mechanisms and invariants. Make any intentional local refinement explicit without redrawing the whole architecture or silently overriding the baseline product.>

## Material options and owner decisions

<Include only consequential cost, contract, license, sensitive-data, lock-in, build-versus-buy, accepted-risk, or product-boundary choices. Compare credible alternatives, including a lower-commitment/open option when one exists, and record a selection only after explicit owner authority. Omit when none exists.>

## Implications for this Product Change Progression

<State only invariants, shared mechanisms, or dependencies relevant to slicing this delta. Do not propose phases or turn an unknown, study, benchmark, or test into a prerequisite.>

## Optional studies

<Link only useful local studies and say when they should be read. Omit when the main document is sufficient.>
