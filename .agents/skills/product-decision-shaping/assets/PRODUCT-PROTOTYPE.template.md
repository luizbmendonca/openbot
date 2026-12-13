<!--
AUTHORING AID — DO NOT SHIP AS AN EMPTY FORM.

Create product/PRODUCT-PROTOTYPE.md from the actual inquiry. Replace every
placeholder, delete these instructions, omit irrelevant blocks, and never leave
empty headings or "TBD" inventories. Reorganize headings when that makes the
specific product clearer. The frontmatter keys and vocabularies are contractual.

BEFORE INITIAL ALIGNMENT, DO NOT USE THE FULL TEMPLATE BELOW. Keep only
frontmatter, the title, a short Current read, the recommended working direction,
meaningful alternatives already eliminated or still live, material
assumptions/risks, and the compact owner decision needed. A clear top-down
mandate already supplies alignment for its explicit fixed elements; do not ask
the owner to reconfirm them before shaping the document.

AFTER OWNER ALIGNMENT, expand only the blocks that help this product. This is
still not a completeness checklist. Preserve an existing product_id unchanged.
You may propose a new product_name, but change it only after explicit owner
confirmation and record that rename as a decision.

FOR TOP-DOWN WORK, include the optional Product mandate block only when it helps
a cold reader distinguish explicit fixed decisions from negotiable and open
space. It is not an intake form. Omit empty categories and never infer a fixed
decision from silence.
-->
---
schema_version: "product-prototype/1"
product_id: "<stable-product-slug>"
product_name: "<working or final product name>"
status: "discovery"
owner_decision: "pending"
updated_at: "<YYYY-MM-DDTHH:MM:SSZ>"
---

# Product Prototype — <product name>

> **Current read:** <In a few direct sentences, state what the product is, for whom, the progress it enables, why this direction is credible or useful, and the current recommendation.>

## Product mandate

<Top-down only. State that the posture is top-down and preserve the material mandate in readable prose. Mark explicit fixed elements `[DECIDED]`; distinguish negotiable recommendations, reversible `[ASSUMED]` choices, and consequential `[OPEN]` questions. Omit this section for ordinary exploratory work.>

## Product thesis and intended outcome

<Describe the relevant person and situation, current behavior or alternative, important problem or unmet progress, proposed promise, intended outcome, why this approach may win, and the product-level learning horizon. Include a useful observable signal when one exists and state material uncertainties only when their consequences change the product decision. Do not turn that horizon into a progression phase or define its phase-specific intervention, exposure, or evidence signal here. Use semantic labels where evidence status matters.>

## Intended product experience

<Describe the coherent end-to-end product behavior. Include trigger, meaningful input, system response, saved or remembered state, user control, and trust or failure behavior only where they define this product. Make the complete product intent understandable without producing a feature catalog, screen design, or software architecture.>

## Scope and boundaries

<State the intended product boundary, its smallest coherent core, and important non-goals. Mark deliberate boundaries `[EXCLUDED]`; do not make an exhaustive feature backlog or phased roadmap.>

## Evidence, alternatives, and reasoning

<Synthesize only decision-relevant research, behavioral evidence, direct and indirect alternatives, substitutes, demand signals, and counterevidence. Link sources. Separate `[EVIDENCED]` observations from `[INFERRED]` implications. A specialist conclusion is an inference unless a cited observation independently supports the factual claim. Add business or distribution reasoning only when it changes the product.>

## Product-enabling capabilities

<State only the technical abilities the product depends on that change its promise, scope, trust, learning, or viability. Include relevant maturity, uncertainty, lock-in, simplification, and product consequences. Stay above stack, vendor, language, database, and architecture choices.>

## Decisions, assumptions, and open consequences

<Preserve material `[DECIDED]`, `[ASSUMED]`, `[OPEN]`, and `[EXCLUDED]` items in readable prose or a compact table. Every material assumption or open issue states the consequence if wrong and, when useful, the lowest-cost way to reduce it.>

## Readiness and owner decision

<Summarize the fresh review recommendation. If fresh separation was unavailable, identify the Product Lead's `NON_INDEPENDENT_CLOSURE_CHECK` and its confirmation-bias risk instead of claiming independent review. Record the owner's explicit decision and accepted consequences. Until the owner decides, keep frontmatter as `status: discovery` and `owner_decision: pending`.>
