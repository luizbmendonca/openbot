# Product Prototype, Product Change, and Progression review rubric

Review for decision usefulness, not document ceremony. Apply only the dimensions
material to the supplied Product Prototype or Product Change closure, or root or
evolution Product Progression assurance request. Use the rubric as an internal
spot-check, not an output template or a reason to manufacture findings.

## Product coherence

Check whether a cold reader can identify:

- the intended people or actors and their relevant context;
- the problem, job, or desired outcome and why it matters;
- the product thesis and the behavior change it expects;
- the intended coherent experience, including important failure or recovery behavior;
- the complete product intent, smallest coherent core, and explicit exclusions without an exhaustive feature inventory;
- the product-level learning horizon and an observable signal capable of informing it when useful, without unsupported precision.

For top-down work, also check that the reader can identify the fixed mandate, the negotiable or open space, and any owner-approved change. A `READY_*` recommendation requires fidelity to fixed elements. If product coherence depends on violating one, name the decision that must be reopened and recommend `REFRAME` or `STOP` rather than silently accepting drift.

Flag contradictions such as an experience that serves a different job from the stated problem, a product boundary that cannot express the thesis, or success language with no observable behavior.

For a Product Change, use the root Product Prototype as the product baseline and
check whether a cold reader can distinguish the complete delta from unchanged
behavior. The change should expose its baseline assumptions, changed experience,
non-goals, capability interactions, material evidence and alternatives,
decisions, and any real dependency on another evolution without reproducing the
whole product or treating an independent sibling as implicit scope. Do not infer
delivered behavior from code, commits, branch names, or lifecycle labels.

## Evidence and alternatives

Assess whether material claims are honestly distinguished as evidenced, inferred, assumed, decided, open, or excluded. Verify that cited evidence supports the claim made and that meaningful alternatives include substitutes, workarounds, or doing nothing when relevant.

Do not require market sizing, pricing, interviews, or benchmark tables when they cannot change the next decision. Do flag:

- validation claimed without observable evidence;
- user statements presented as behavior;
- feature prevalence presented as demand;
- evidence from dependent sources presented as triangulation;
- specialist recommendations, feasibility judgments, or owner agreement presented as `[EVIDENCED]` without an independently supporting observation;
- strong counterevidence that the artifact ignores;
- a critical adoption or distribution assumption hidden as fact.

A mandate to build is `[DECIDED]`; it is not evidence of demand, user behavior, feasibility, or product quality. Material counterevidence should inform risk and recommendations without replacing the mandate silently.

## Technical-product fit

Check that the product exposes the minimum capability needs and material constraints without pretending to specify software architecture. Look for feasibility findings that should have changed the promise, experience, audience, scope, cost assumptions, privacy posture, or learning plan.

Flag provider or stack choices masquerading as product requirements, unexplored high-consequence capability uncertainty, and lock-in that could change the product economics or user promise.

## Decisions, uncertainty, and actionability

The document should make consequential decisions and their rationale visible. Open questions may remain when their consequences are understood and compatible with the next learning step.

A gap is material when resolving it could reasonably change one of these:

- whether to proceed at all;
- the target user, problem, promise, or core experience;
- the product-level learning horizon, progression coverage, phase order, or targeted phase;
- user trust, safety, privacy, legality, or accessibility;
- feasibility, operating burden, or economic plausibility.

For every material gap, state the consequence and the cheapest action that could reduce it. Do not demand research whose likely outcome would not affect the decision. A learning signal can remain directional; do not require or invent sample sizes, numeric cutoffs, scorecards, or a detailed experiment unless a defensible basis makes that precision decision-relevant.

## Product Progression fitness

Apply this section only when Product Progression is under proportional review.
First identify its subject from its path rather than assuming every map is the
root initial product:

- for `product/PRODUCT-PROGRESSION.md`, read the Product Prototype, every linked
  root phase brief, and root Technical Direction when present; assess complete
  material Product Prototype coverage;
- for `product/evolutions/<evolution-id>/PRODUCT-PROGRESSION.md`, also read that
  package's Product Change, every linked local phase brief, local Technical
  Direction when present, the declared Product Prototype baseline, and only
  applicable root direction; assess complete Product Change delta coverage
  without remapping unchanged behavior.

Treat the Product Prototype as authoritative for the baseline product, Product
Change as authoritative for only its delta, each index as authoritative for its
own order, lifecycle, phase states, coverage, and next target, and root or local
Technical Direction as advisory except for real product invariants and explicit
owner-decided material constraints.

Check whether:

- the map covers every material in-scope element of its Product Prototype or
  Product Change, preserves source epistemic or decision labels, and leaves only
  explicit exclusions outside;
- an evolution map preserves its declared baseline and does not absorb an
  unrelated sibling evolution;
- phase order is subject-specific and cumulative, with no later phase silently
  invalidating behavior already usable against the baseline;
- the canonical index alone represents order and state while phase filenames
  remain stable identities rather than a second encoding of sequence;
- every phase is the smallest coherent vertical product result rather than a
  horizontal database, memory, model, integration, infrastructure, research, or
  team stage;
- every phase ends with integrated behavior and a short scenario the owner can
  exercise;
- the explicitly targeted phase is detailed enough to bound one Development
  task while future phases remain understandable and revisable;
- while `shaping`, the Product Lead may name a **Proposed next target** whose
  phase stays `planned`; this proposal is not a selection, does not require
  owner selection to exist, and must not be flagged for lacking it;
- a target marked `ready_for_development` or `in_development` reflects owner
  acceptance or adjustment, or an unambiguous owner instruction, and each later
  promotion reflects an explicit owner signal to continue or an unambiguous
  instruction already given; flag only silent promotion or selection without
  turning that semantic authority into a writer or review gate;
- 0.7 lifecycle values (`shaping`, `ready_for_development`,
  `in_development`, `ready_for_deploy`, `in_production`, `paused`, `stopped`)
  and phase states (`planned`, `ready_for_development`, `in_development`,
  `delivered`) are used as readable coordination facts rather than proof,
  permission, allowed-writer rules, or automatic gates;
- lifecycle follows the singular selected target: one target is ready or in
  Development, its delivered result may await deployment or run in production,
  and later phases may remain `planned` throughout;
- a compatible 0.6 root `active`/`completed` map and its proposed/current wording are
  understood without forced migration;
- each Development task can identify exactly one Progression and phase, while a
  later task can resume or continue without hidden session history;
- parallel evolution Progressions remain independently addressable without a
  global current pointer or state propagation between them;
- risk, dependency, reversibility, and experience coherence inform order without
  becoming a universal lifecycle or collapsing the subject into one bet;
- no research-only, capability-proof, benchmark, spike, or POC appears as a
  phase, gate, or prerequisite; necessary technical learning stays internal to
  Development of the targeted phase, while a product contradiction returns to
  the Product Prototype or Product Change;
- Technical Direction informs applicable phases without determining sequence,
  turning an open question, study, benchmark, option, or suggested proof into a
  blocker, or treating a recommendation as validated;
- optional root or local studies influence a phase only when their `read_when`
  condition is material to it;
- Development remains free to improve advisory mechanisms and decide physical
  architecture, stack, internal sequence, tasks, and technical tests; and
- the map or a `REFRAME` recommendation does not silently change the Product
  Prototype, Product Change, declared baseline, or fixed top-down mandate.

Do not require evidence that demand, retention, conversion, commercial value,
or market fit has been established before a phase can be delivered. Those
claims belong to a future Evaluation layer. Do flag invented execution facts,
unsupported product results, oversized phases, filler that repeats its source
authority, missing coverage, or leakage into architecture, stack selection,
tasks, estimates, Development execution, or Evaluation design. Do not inspect
partially written code, task activity, branches, or commits to infer lifecycle,
phase state, or completion; use only supplied Product artifacts, explicit
returned execution facts, or explicit owner statements.

Normal lifecycle or phase-state movement does not require a fresh review, fixed
transition recommendation, writer permission, or duplicate confirmation. Do
not penalize an absent Technical Direction by itself. A planned Product Lead
proposal does not require owner selection merely to exist. Promoting a target to
`ready_for_development` or `in_development` belongs to the owner, and promoting a
later target still requires an explicit owner signal to continue; an unambiguous
instruction already given is enough and must not be reconfirmed. Separate owner
deliberation is warranted for a material product, delta, baseline, cost,
sensitive-data, lock-in, or fixed-mandate decision—not for wholesale approval
of every brief. Ignore a machine index or semantic sidecar as an authority.

## Recommendation calibration

Use readiness as a recommendation, never an automatic rule:

- Prefer `READY_TO_PROTOTYPE` when the artifact is coherent, actionable, candid, and remaining uncertainty belongs in prototype learning.
- Use `READY_TO_PROTOTYPE_WITH_ACCEPTED_RISKS` when named material risks are bounded enough for an informed owner choice and do not make the prototype incoherent or unsafe. State whether owner acceptance is recorded or is still the condition for proceeding.
- Prefer `CONTINUE_DISCOVERY` when a low-cost answer is likely to materially improve or reverse the decision.
- Prefer `REFRAME` when evidence or constraints point toward a materially different product definition.
- Prefer `STOP` when the rationale for investing further has collapsed or the next learning is disproportionate.

The strongest recommendation is the one best supported by the artifact, even when it conflicts with the author's apparent preference.

For proportional Product Progression assurance, instead calibrate the exact
map-oriented vocabulary:

- `PROGRESSION_READY` when the complete root product or evolution delta map is
  coherent, cumulative, vertical, usable phase by phase, independently
  addressable, and fit for phase-by-phase Development;
- `ADAPT_PROGRESSION` when the product remains coherent but coverage, phase
  size, verticality, order, progressive detail, or an authority boundary needs
  a local correction;
- `REFRAME` when a coherent map requires reopening the product vision, Product
  Change, declared baseline, or a fixed mandate element; or
- `STOP` when the supplied product intent or constraints no longer justify a
  responsible realization path.

`PROGRESSION_READY` assesses the map, not owner approval, market value,
technical readiness, execution success, lifecycle transition, or permission.

Return a compact judgment centered on the decisive issues. Omit dimensions that are sufficient or irrelevant unless mentioning them helps explain the recommendation.
