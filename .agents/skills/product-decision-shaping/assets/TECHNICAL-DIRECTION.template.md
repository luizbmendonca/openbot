<!--
AUTHORING AID — DO NOT SHIP AS AN EMPTY FORM.

Create technical/TECHNICAL-DIRECTION.md only after the Product Prototype is
coherent and the owner asks for technical direction or direction is material to
a requested Product Progression. Do not create it for ceremonial completeness.
Replace every placeholder, delete these instructions, and omit or reorganize
blocks that do not improve this product. A simple direction may be one page.

This document is advisory and non-blocking. It guides a human and a cold AI; it
does not select the implementation stack, define a proof sequence, certify
readiness, or create prerequisites for Product Progression or Development.

Keep deep research in optional Markdown studies under technical/studies/. The
main document must summarize every applicable conclusion and remain usable
without reading those studies. Do not create a YAML or other machine sidecar.
-->
---
schema_version: "technical-direction/1"
product_id: "<stable product_id matching PRODUCT-PROTOTYPE.md>"
execution_policy: "advisory_non_blocking"
updated_at: "<YYYY-MM-DDTHH:MM:SSZ>"
---

# Technical Direction — <product name>

> **Direction at a glance:** <State the few technical properties and mechanisms most likely to make the Product Prototype work. Make the recommendation decisive but revisable. Explicitly say that concrete implementation choices remain with Development.>

## Reading and authority

<Explain only product-specific authority that a cold reader could otherwise misunderstand. Link the canonical Product Prototype as `../product/PRODUCT-PROTOTYPE.md`; do not guess a sibling path. The Prototype defines the product. This document supplies advisory technical direction. Product Progression uses both, and Development may improve a revisable recommendation while preserving product-derived invariants. No uncertainty, study, benchmark, or recommendation here is a prerequisite proof or readiness gate.>

## Capability directions

<Organize by the material capabilities of this product, not by a universal checklist or technical component inventory. For each useful subsection, connect the product need to its product-derived invariants, recommended mechanism or boundary, decisive trade-off, Development choices, and material failure or degradation behavior. Use strong normative language only for a sourced product, safety, privacy, integrity, or legal invariant.>

### <Material capability>

- **Product need:** <What product behavior or promise this enables.>
- **Product invariant:** <Only a genuine invariant and its source; omit when none exists.>
- **Recommended direction:** <Mechanism, system property, or replaceable boundary—not a selected stack.>
- **Why:** <Why this is the best current default and what trade-off it accepts.>
- **Development choice:** <Concrete choices deliberately left downstream.>
- **Failure and degradation:** <Only behavior material to the product or trust model.>

## Cross-capability coherence

<Explain how the material directions fit together when isolated capability sections are insufficient. Useful topics may include deterministic versus probabilistic responsibility, memory roles, just-in-time context, provenance, isolation, replaceability, graceful degradation, and observability for later evaluation. Do not draw an implementation component architecture.>

## Material options and owner decisions

<Include only consequential choices. For ordinary reversible choices, give one recommended default and leave implementation to Development. When cost, contract or license, sensitive data, difficult lock-in, significant build-versus-buy effort, or a product-boundary change genuinely needs owner authority, compare two to four credible options, recommend one, explain what would change the recommendation, and record the explicit decision only after it occurs. Include a credible lower-commitment or open alternative when one exists. Omit this section when no owner decision is needed.>

## Implications for Product Progression

<State only the invariants, shared mechanisms, or material dependencies that matter when slicing vertical product results. Do not propose phases, order technical capabilities, or turn an unknown, study, benchmark, or test into a prerequisite.>

## Optional studies

<Link only studies that contain useful depth. Each link must say when a future reader should open it. Omit this section when the main document is sufficient.>

- **<Study title>** — path: `studies/<topic>.md`; `read_when`: <the current slice touches this topic and the detail can change technical reasoning>. Replace the title with a Markdown link after the study exists.
