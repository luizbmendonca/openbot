# Product Prototype contract

`product/PRODUCT-PROTOTYPE.md` is the canonical expression of the initial product discovery and the consolidated authority for the product baseline. It must work for two readers:

1. a human deciding what to do and why; and
2. an AI with no access to the discovery conversation.

It is a product definition, not a software specification, Technical Direction, implementation backlog, research archive, phased roadmap, or handoff bundle. It defines what the consolidated product is and why. After coherence, `technical/TECHNICAL-DIRECTION.md` may separately translate material capabilities into advisory technical direction, and, when the owner requests its shaping, `PRODUCT-PROGRESSION.md` maps the initial intended product into small cumulative phases under the current root contract. Existing 0.6 maps remain compatible without automatic lifecycle migration. If either root artifact conflicts about product definition or a fixed top-down mandate, this Product Prototype wins.

Do not treat document maturity as evidence that the initial product has become a
delivered baseline. Scope already expressed here or in its first-realization
Progression remains initial-product work. Only when the owner explicitly declares
a separate evolution, or an explicit delivered or in-production result establishes
the existing product, shape a bounded delta under
`product/evolutions/<evolution-id>/PRODUCT-CHANGE.md`. That document may alter
only its stated delta; the root Product Prototype remains the consolidated
baseline throughout independent shaping and delivery. Incorporate durable
product meaning here only after an explicit delivered or production result and
without copying the evolution's complete reasoning or phase history.

## Required frontmatter

Use exactly these keys and vocabularies:

```yaml
---
schema_version: "product-prototype/1"
product_id: "stable-product-slug"
product_name: "Working or final product name"
status: "discovery"
owner_decision: "pending"
updated_at: "YYYY-MM-DDTHH:MM:SSZ"
---
```

- `product_id`: the stable repository identity, using lowercase letters, digits, and hyphens. Once present, never change it during ordinary discovery; a rename requires an explicit repository-identity migration.
- `product_name`: the human-facing working or final product name. The Product Lead may suggest a rename, but may change an existing value only after explicit owner confirmation; preserve the rename and rationale as `[DECIDED]`.
- `status`: `discovery`, `ready`, `ready_with_risks`, `paused`, or `stopped`.
- `owner_decision`: `pending`, `proceed`, `investigate`, `reframe`, `pause`, or `stop`.
- `updated_at`: `null` only for the untouched bootstrap scaffold; otherwise an RFC3339 timestamp with timezone for the last material update.

Keep `status: discovery` and `owner_decision: pending` while shaping. A reviewer recommendation does not decide for the owner. After an explicit owner decision:

- `proceed` pairs with `ready` or `ready_with_risks`;
- `investigate` or `reframe` remains `discovery`;
- `pause` pairs with `paused`;
- `stop` pairs with `stopped`.

## Semantic labels

Label material statements when their epistemic or decision status matters:

- `[EVIDENCED]` — directly supported; cite or identify the supporting observation.
- `[INFERRED]` — reasoned from evidence; make the inference inspectable.
- `[ASSUMED]` — deliberately used without sufficient evidence; state the consequence if wrong.
- `[DECIDED]` — explicitly chosen by the owner; include the rationale when it is not obvious.
- `[OPEN]` — unresolved and decision-relevant; state the consequence and lowest-cost way to reduce it.
- `[EXCLUDED]` — intentionally outside the current product; say why when future readers might reintroduce it.

Do not label every sentence. Labels exist to prevent a cold reader from confusing evidence, inference, assumptions, decisions, unknowns, and non-goals. Never use `[EVIDENCED]` for a forecast, synthetic persona, unsupported market estimate, opinion, specialist recommendation, feasibility verdict, or owner agreement. A cited factual observation used by a specialist may be `[EVIDENCED]`; the conclusion drawn from it is normally `[INFERRED]`.

Stable IDs are optional for a small number of decisions or risks that need cross-reference. Do not assign IDs to every claim.

## Operating posture lives in the body

Do not add a mode key to frontmatter. Exploratory discovery and top-down shaping share this schema and this artifact.

When the work is top-down, make that posture and the material mandate understandable in the body. A compact `Product mandate` section may distinguish:

- fixed elements explicitly chosen by the owner as `[DECIDED]`;
- negotiable space where the Product Lead may recommend and choose reversible paths; and
- open questions or working assumptions whose consequences still matter.

Do not turn this distinction into an intake form or preserve empty categories. Silence is not a fixed decision. A Product Lead interpretation is `[INFERRED]` or `[ASSUMED]`, not `[DECIDED]`. If research suggests changing a fixed element, preserve the challenge and recommendation without rewriting the mandate until the owner explicitly authorizes the change.

## Provisional snapshot before alignment

For a new or materially unaligned exploratory idea, keep the artifact deliberately short until the first owner checkpoint. Capture only what another session needs to resume:

- the current provisional read and why it is the leading direction;
- decision-relevant evidence or counterevidence already found;
- alternatives eliminated or still materially live;
- the most consequential assumptions and risks;
- the owner decision needed before deeper definition.

This is not a miniature form. Use readable prose and omit anything that does not help the next decision. Do not populate a full product specification, detailed experience, comprehensive scope, validation plan, sample size, success threshold, or final review before alignment. If the owner has already delegated the choice, record the recommended direction as a reversible assumption and continue without pretending it was independently validated. A sufficiently clear top-down mandate already supplies alignment for its explicit fixed elements, so it does not require a redundant reconfirmation checkpoint before the artifact expands.

## Adaptive content after alignment

Organize for the actual product. A useful final artifact normally makes these things unambiguous, though headings and order may differ:

- a brief product thesis and current recommendation;
- for top-down work, the fixed mandate, negotiable space, and material open interpretation;
- the relevant people, situation, behavior, problem, and desired progress;
- the intended coherent end-to-end product experience, including failure or trust moments that define it;
- the complete product intent and boundaries, its smallest coherent core, important non-goals, and what distinguishes this approach from current alternatives, without an exhaustive feature inventory;
- evidence, market context, benchmarks, counterevidence, and the implications drawn from them;
- business, distribution, incentives, or success signals when they influence the product;
- enabling technical capabilities, constraints, maturity, and product consequences, without a selected stack or the mechanism-level synthesis that belongs in Technical Direction after coherence;
- the product-level learning horizon, material uncertainties, and a useful observable signal when one exists, without defining the incremental phase sequence, current scope, or owner exercise here;
- material decisions and rationale;
- assumptions and open risks with consequences;
- the fresh review recommendation, or a clearly non-independent Product Lead closure spot-check when fresh separation was unavailable, and the owner's final decision.

Include only what is known and useful. Do not create empty headings, `TBD` sections, `N/A` inventories, a completeness table, or detailed phases. Expand and reorganize the document as the thesis matures. Keep the product-level learning horizon and observable signal useful without turning either into a hidden phase contract. Do not invent sample sizes, numeric thresholds, or evaluation matrices merely to make an uncertain product look precise. Include such values only when a source, real constraint, observed baseline, or explicit owner decision gives them a defensible basis. Complete phase coverage, cumulative phase results, owner exercises, order, lifecycle, phase states, and next-target scope belong in Product Progression once its shaping begins. Existing 0.6 maps may retain compatible proposed/current wording during ordinary refinement; migrate lifecycle vocabulary only when the owner explicitly requests it.

## Writing for a cold AI reader

Prefer direct statements over slogans. Define ambiguous actors and terms. Express the product experience as observable behavior, including what triggers it, what the user provides, what the system returns, what is saved or remembered, and what happens when confidence is low when those details are product-defining.

Keep product requirements separate from illustrative possibilities. An `OPEN` question is not an instruction to implement both alternatives. An `ASSUMED` condition is not a verified fact. Market conventions are evidence, not automatic requirements. A learning signal expresses what would inform the product decision; it is not automatically a delivery metric or fixed pass/fail gate. Capability directions such as “extract text from images” do not authorize a specific vendor, model, database, or architecture.

Before closure, test the document as if the reader has only this file: can they describe the intended user, problem, promise, coherent experience, complete product intent and boundaries, reasoning, capability needs, high-level product learning horizon and useful observable signal when one exists, unresolved consequences, and owner decision without guessing? For top-down work, can they also distinguish the original mandate from Product Lead recommendations and owner-approved changes? If not, repair the ambiguity in the document rather than relying on the transcript. These are product-level semantics, not an incremental phase map. A later Product Change links this consolidated baseline and owns only its explicit delta.
