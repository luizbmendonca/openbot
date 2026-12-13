# Product Change contract

`product/evolutions/<evolution-id>/PRODUCT-CHANGE.md` is the canonical expression of
one bounded evolution of an existing product. It defines a delta against an
explicit baseline; it is not a second whole-product vision, feature ticket,
implementation specification, release plan, or transcript.

Use a Product Change only when the owner explicitly calls the request a separate
evolution or change package, or when an explicit delivered or
in-production result establishes an existing usable product and the owner wants
to add, remove, replace, or materially change a bounded behavior, experience,
promise, boundary, or enabling capability. A mature or `ready` Product Prototype,
an initial Product Progression, Development activity, partial code, a branch, or
a commit does not by itself establish that baseline, and calling something a
feature does not by itself make it a separate evolution. Scope already expressed by
the root Product Prototype or its first-realization Progression remains initial
product work. If the owner is still completing or reframing that product, update
the root Product Prototype and root Progression instead.

## Package topology

Keep every artifact for one evolution together:

```text
product/evolutions/<evolution-id>/
  PRODUCT-CHANGE.md
  TECHNICAL-DIRECTION.md              # optional; create only when useful
  PRODUCT-PROGRESSION.md              # lifecycle index created with the change
  progression/
    <stable-phase-slug>.md             # created when the complete map is shaped
```

The package is independent. It does not own the root product, another change,
or their progressions. It needs no case manifest, handoff bundle, status
sidecar, digest graph, or generated index beyond its own Progression lifecycle
index and the complete map that later occupies that same file when requested.

## Required frontmatter

Use exactly these keys for a newly shaped Product Change:

```yaml
---
schema_version: "product-change/1"
product_id: "stable-product-slug"
evolution_id: "stable-evolution-slug"
updated_at: "YYYY-MM-DDTHH:MM:SSZ"
---
```

- `product_id` must equal the root Product Prototype identity.
- `evolution_id` uses lowercase letters, digits, and hyphens and remains stable.
  The containing directory must use the same value. It identifies the product
  evolution, not its order, branch, ticket, lifecycle, or next target.
- `updated_at` records the last material change in RFC3339 form.

Keep the baseline, material owner decisions, assumptions, and current
recommendation in the body. Product Change deliberately has no lifecycle or
owner-decision frontmatter: create its local Product Progression lifecycle index
with `status: shaping` in the same work block. That index may remain a concise
unmapped lifecycle note until complete Progression shaping is requested. Do not
reset the root Product Prototype lifecycle merely because one evolution is being
shaped.

## Establish the baseline without reconstructing the world

Before writing the delta, read the consolidated root Product Prototype,
applicable root Technical Direction, explicit delivered or production results,
and explicit owner decisions. These define the baseline. Do not infer a delivered
baseline from document maturity or partially written code. A Product Change
already in flight is an independent package and
does not join this baseline unless the new Product Change explicitly declares a
dependency on it.

The Product Change body must make a cold reader understand:

- which consolidated root Product truth forms the baseline;
- the baseline behavior this change assumes and preserves;
- relevant root invariants, decisions, exclusions, and constraints;
- what is deliberately outside this delta; and
- any bounded baseline assumption whose consequence would change the change.

Do not copy the whole Product Prototype into the package. Link it and summarize
only the baseline facts needed to understand the delta. If the root artifacts
are stale but the owner can state the relevant delivered behavior, record that
bounded owner context and recommend repairing the root truth without turning
the repair into a prerequisite ceremony. If the baseline ambiguity changes the
meaning of the requested change, ask one compact owner question.

## Shape the delta, not a feature inventory

Use `assets/PRODUCT-CHANGE.template.md` adaptively. Before initial alignment,
keep only a concise provisional read, the baseline interpretation, the proposed
delta, meaningful alternatives, consequential assumptions and risks, and the
one owner decision that changes the direction. A clear top-down change mandate
already supplies alignment for its explicit fixed elements.

After alignment, make these semantics clear when relevant:

- why this evolution is being considered and which person or product outcome it
  serves;
- what becomes different in the coherent end-to-end experience;
- what baseline behavior remains unchanged;
- the complete boundary and non-goals of this delta;
- evidence, market conventions, benchmarks, alternatives, and counterevidence
  that change the decision;
- enabling capabilities and consequences at product level;
- interaction with root invariants and with any genuinely overlapping Product
  Change;
- material owner decisions, assumptions, risks, and accepted consequences; and
- whether the owner chose to proceed, investigate, reframe, pause, or stop.

Preserve the same semantic labels as the Product Prototype. A new change does
not upgrade an existing `[OPEN]` or `[ASSUMED]` baseline statement, and feature
presence in competing products is not evidence of demand.

## Keep authority local and explicit

Authority is resolved in this order:

1. the root Product Prototype defines the baseline product;
2. the Product Change defines only its explicit delta against that baseline;
3. the root Technical Direction applies where relevant and unchanged;
4. local `TECHNICAL-DIRECTION.md`, when present, advises how the delta should be
   enabled and may refine a root recommendation for this change without
   overriding a root product invariant or owner decision;
5. local `PRODUCT-PROGRESSION.md` owns only this evolution's lifecycle, order,
   phase states, coverage, and next target.

If a proposed change conflicts with baseline behavior, do not conceal the
conflict under “unchanged.” Make the altered promise or boundary explicit and
obtain owner authority when it is material. If two Product Changes overlap,
neither silently supersedes the other; record the interaction only in the
affected packages and resolve a material contradiction with the owner.

## Use optional local Technical Direction

Create `product/evolutions/<evolution-id>/TECHNICAL-DIRECTION.md` only when the delta
needs mechanism-level direction or that direction materially improves its
requested Progression. Use the local template and the normal advisory,
non-blocking Technical Direction contract. It reads the root Product Prototype,
this Product Change, and applicable root direction. It does not select a stack,
certify readiness, or make the change wait for a study or benchmark.

## Map the complete change in one Product task

Create the local `PRODUCT-PROGRESSION.md` lifecycle index with the Product Change
and set it to `shaping`; do not duplicate lifecycle in `PRODUCT-CHANGE.md`. Before
the delta is coherent or complete mapping is requested, the index may say that
the phase map and proposed target have not yet been shaped, without empty phase
rows or placeholder briefs.

When the owner asks for complete Progression or accepts the Product Lead's
recommendation, expand that index into the complete change map and create every
phase brief in one substantial Product shaping task. Map every material
in-scope delta behavior or capability from `PRODUCT-CHANGE.md`; do not remap the
unchanged product or absorb sibling changes. Every phase is a cumulative
vertical product result against the declared baseline.

The map has its own lifecycle and phase states. Lifecycle is `shaping`,
`ready_for_development`, `in_development`, `ready_for_deploy`, `in_production`,
`paused`, or `stopped`. Each phase is `planned`, `ready_for_development`,
`in_development`, or `delivered`. While the complete map is being shaped, all
rows remain `planned` and the Product Lead links one **Proposed next target**.
After the owner selects or adjusts the proposed target, mark the map and selected
phase `ready_for_development`. A previous explicit instruction tied to that target
is sufficient; do not ask twice, require blanket Change/map approval, or add an
independent gate. These fields are readable state, not a parser, semantic
validator, proof, or automatic gate. Product shapes the entire map; one
Development task targets one phase and a fresh task can target each later phase.
No task needs hidden conversation history.

## Keep parallel changes independent

Do not invent a global next target across all Product Changes. One evolution
owns one Progression, and each Progression may identify its own
`ready_for_development` or `in_development` target. A Development task must be
told which Progression and phase it targets and reads a sibling evolution only
when the target package explicitly names it as a dependency.

Parallel does not mean unaware. If an explicitly incorporated product result or
declared dependency materially alters the baseline assumed by another, revise
only the affected change when the difference changes its behavior, boundary,
sequence, or material direction. A different implementation choice does not
require upstream reshaping.

## Incorporate durable results without erasing history

After the evolution reaches an explicit delivered or production result, the
Product Lead may incorporate durable product consequences into the root Product
Prototype and root Technical Direction. Use returned flow facts or explicit
owner confirmation; never infer delivery from task activity.

Keep the Product Change package as the durable delta and delivery-path record.
Do not append its phase map to the root initial-product Progression, duplicate
all its reasoning in the root Prototype, or delete the package merely because
the root truth now reflects the result. If delivery changed the promised delta,
record the consequential difference before incorporation.

## Cold-reader check

A reader with the root Product Prototype and this package, but no conversation
history, should be able to determine:

- the baseline product state the change assumes;
- exactly what changes and what remains unchanged;
- the evidence, assumptions, consequences, and owner decision behind the delta;
- whether local Technical Direction exists and that it is advisory;
- the local lifecycle whenever the Product Change exists, and the complete phase
  map, phase states, and proposed or selected next target once Progression has
  been shaped;
- that sibling progressions are independent unless explicitly linked; and
- that no document claims unperformed Development or product/market validation.

Repair ambiguity in the Markdown rather than creating a second semantic index.
