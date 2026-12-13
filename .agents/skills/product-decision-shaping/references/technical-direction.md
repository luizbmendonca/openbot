# Technical Direction contract

`technical/TECHNICAL-DIRECTION.md` is the canonical expression of the current technical direction for the consolidated root product when that direction is useful. A later evolution may use `product/evolutions/<evolution-id>/TECHNICAL-DIRECTION.md` for direction local to its Product Change. Either document is created only when requested or material to a requested Product Progression; do not create an empty scaffold or require one for a simple progression that does not need it.

The document is a bridge between product intent and later implementation reasoning. It explains the technical properties, mechanisms, and boundaries most likely to let the product work, while leaving concrete implementation design to Development. It must be understandable to a human and precise enough for an AI with no access to the shaping conversation.

## Authority and precedence

The root shaping artifacts have distinct authority:

- `product/PRODUCT-PROTOTYPE.md` defines what the product is, its promise, experience, scope, fixed mandate, and owner decisions.
- `technical/TECHNICAL-DIRECTION.md` defines the current advisory technical stance that supports that product.
- `product/PRODUCT-PROGRESSION.md` defines the complete ordered map of cumulative product phases, complete-Prototype coverage, lifecycle, phase states, and next target.

If the Technical Direction conflicts with the Product Prototype about the product, the Product Prototype wins. A technical finding that would change the product must return to the Product Lead and owner; it cannot silently rewrite the promise or scope. If an optional technical study conflicts with the Technical Direction, the main Technical Direction wins until the Product Lead updates it.

Within an evolution package, `PRODUCT-CHANGE.md` defines the delta and local
`TECHNICAL-DIRECTION.md` advises only that delta and its interaction with the
baseline. Applicable root direction remains in force. A local recommendation may
refine a revisable root recommendation for this evolution, but it cannot override
a root product invariant, explicit owner decision, or behavior the Product
Change says remains unchanged.

The Product Lead owns the meaning and synthesis of Technical Direction. The
Distinguished Product Engineer and Evidence Scout return bounded findings and
recommendations rather than competing technical truth. This authority boundary
does not create a writer allowlist for factual Progression updates performed by
the flow executing Development or deployment.

From the root direction, link the Product Prototype as
`../product/PRODUCT-PROTOTYPE.md`. From a local evolution direction, link
`PRODUCT-CHANGE.md` and the root Product Prototype as
`../../PRODUCT-PROTOTYPE.md`. Do not infer paths from a temporary workspace.

## Minimal frontmatter

Root and local Technical Direction reuse exactly these keys:

```yaml
---
schema_version: "technical-direction/1"
product_id: "stable-product-slug"
execution_policy: "advisory_non_blocking"
updated_at: "YYYY-MM-DDTHH:MM:SSZ"
---
```

`product_id` must equal the Product Prototype identity. The local path supplies
evolution identity; do not add `evolution_id` to this shared frontmatter.
`execution_policy` is constant: this document guides implementation and
Progression but does not create a blocking investigation or readiness gate.
Do not add lifecycle status, technical readiness, owner-decision state, revision
counters, content digests, machine-index pointers, or a claim graph. Git is the
history.

## Write a direction, not a technical inventory

Use `assets/TECHNICAL-DIRECTION.template.md` as an adaptive authoring aid. Organize the document for the actual product and omit irrelevant headings. A simple product may need only a page. The main document must remain concise enough for Product Progression to read in full and complete enough that optional studies are not prerequisites.

For each material capability, explain only what changes technical coherence or later product slicing:

- the product need or experience it supports;
- product-derived invariants that must remain true;
- the recommended technical mechanism, pattern, or boundary;
- why that direction fits and what meaningful trade-off it accepts;
- implementation choices deliberately left to Development;
- user-visible failure, degradation, recovery, privacy, or integrity behavior when material;
- a linked optional study when deeper current evidence is useful.

Useful directions may include deterministic versus probabilistic responsibility, short- and long-term memory roles, retrieval or just-in-time context, provenance and replay, replaceable capability boundaries, graceful degradation, isolation, observability for later evaluation, or the qualities an eventual model or data source must provide. Describe how material capabilities fit together when isolated recommendations would leave a cold reader unable to understand the whole.

Do not turn the document into:

- an implementation architecture, component diagram, schema, API contract, class model, deployment topology, task list, estimate, user-story set, or software acceptance specification;
- a fixed choice of language, framework, database, cloud, model, provider, hardware, or hosted product;
- a maturity audit, proof plan, benchmark program, readiness assessment, or pre-development certification;
- a duplicate Product Prototype, exhaustive production checklist, or complete inventory of routine engineering concerns.

Named technologies may appear as current candidates or evidence-backed alternatives. A candidate is not a selected stack, and a market convention is not automatically a requirement. Cite current primary sources for claims about price, licensing, model capability, service behavior, or benchmark results when those facts change the recommendation.

## Separate invariants, recommendations, and choices

Use strong normative language only for an invariant that follows from the Product Prototype, an explicit owner decision, or a real safety, privacy, integrity, or legal constraint. State the source of that invariant. Do not promote an engineering preference to `must` merely because it is coherent.

A technical recommendation is a revisable default. Make it decisive enough to guide a cold Development reader, but say which outcome and boundaries matter if Development finds a better implementation. Open implementation choices are Development responsibilities, not Product Lead questions.

Do not label every sentence or assign universal IDs. Use readable callouts such as **Product invariant**, **Recommended direction**, **Development choice**, and **Owner decision needed** only where the distinction prevents a consequential misreading.

## Compare options without creating choice paralysis

Do not produce an options table for every technical detail. Choose one advisory default for ordinary reversible decisions and mention alternatives only when they materially change cost, capability, risk, reversibility, or product consequence.

An owner decision is warranted only when adopting an option would introduce a material:

- payment, recurring cost, contract, or license commitment;
- sensitive-data processor, retention consequence, or trust commitment;
- lock-in or migration burden that is difficult to reverse;
- build-versus-buy investment;
- change to the product promise, boundary, or accepted risk.

For such a decision, compare two to four credible options across the dimensions that matter, including a lower-commitment or open alternative when one is credible. State benefits, costs or effort shape, risks, reversibility, product consequences, the recommended option, and what would change the recommendation. Collect related material decisions into one compact owner checkpoint. Never ask the owner to approve routine libraries or implementation details, and never record an option as selected without explicit authority.

If the owner says to assume or continue, use the smallest reversible recommendation and preserve it as an assumption rather than an owner decision. A document recommendation never authorizes a purchase, contract, production change, or disclosure of data.

## Keep execution advisory and non-blocking

Ordinary uncertainty is expected. The Technical Direction must not require Development or Product Progression to complete investigations before proceeding. Do not create ordered proofs, proof statuses, blockers, pass/fail gates, entry criteria, `technical_readiness`, or instructions such as “do not advance until.”

Implementation tests, comparisons, spikes, proofs, and evaluation harnesses may be necessary to build correctly. Keep them as normal Development work inside the relevant targeted vertical phase. Product value, behavior, A/B, retention, conversion, cohort, and market metrics belong to a future Evaluation layer, not to Technical Direction or a phase gate. A capability proof, technical spike, POC, benchmark, study, or open question never becomes a Product Progression phase or prerequisite.

A known contradiction that makes the product promise impossible, unsafe, unlawful, or materially different must return to Product Prototype reasoning. That is a product boundary, not permission to turn a technical unknown into an investigation phase or gate.

## Use optional studies for depth

Place deep root research under `technical/studies/<topic>.md`, or evolution-local
research under that package's `studies/<topic>.md`, only when it materially
improves a recommendation. The applicable Technical Direction must summarize
the conclusion and link the study with a plain-language `read_when` condition.
When the study exists, render an ordinary Markdown link using this information:

- title: `Deterministic calculation options`
- path: `studies/deterministic-calculation-options.md`
- `read_when`: the targeted phase computes or replays domain results.

Each study should state its question, `read_when`, evidence freshness, relevant findings or options, recommendation, limitations, and implication for the main direction. It is supporting evidence: it has no lifecycle state, sequence, owner assignment, blocker relation, or independent authority. Product Progression reads the complete main direction while mapping the product, but reads an optional study only when the targeted phase touches that topic and the added detail can change a material decision.

Do not create a YAML index, semantic sidecar, mirrored requirement graph, digest coupling, or another machine-readable projection. Stable Markdown headings and direct links are sufficient until a real deterministic consumer demonstrates a narrower need.

## Prepare Product Progression without designing it

The Technical Direction may end with concise implications that help Product Progression preserve technical coherence. State which product outcomes depend on an invariant or shared mechanism, but do not propose phases, order capabilities, split work by component, or turn a dependency into a prerequisite proof.

When root Technical Direction exists, root Product Progression reads it in full
alongside the Product Prototype. An evolution Progression reads the complete
Product Change, its local direction when present, and only applicable root
direction. It derives cumulative vertical delta results and complete coverage
from the Product Change; neither direction owns phase order. A targeted phase
brief links only the direction it needs. Concrete stack, architecture, tasks,
estimates, and implementation acceptance remain with Development.

## Cold-reader check

Before finishing, check whether a reader with only the Product Prototype and Technical Direction can explain:

- the few technical properties the product genuinely depends on;
- how the recommended mechanisms support the intended experience;
- which statements are product invariants, revisable recommendations, Development choices, or owner decisions;
- meaningful alternatives and trade-offs without mistaking candidates for selections;
- what happens under material failure or degradation;
- which optional study is relevant to a future slice and why;
- that no study, uncertainty, benchmark, or recommendation blocks progression by default.

Repair ambiguity in the main Markdown rather than creating a parallel index.
