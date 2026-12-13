---
name: product-decision-shaping
description: Explore or directionally shape an initial product, an owner-declared bounded evolution, or a bounded evolution of an explicitly delivered existing product, producing AI-readable product intent, optional advisory technical direction, and a complete incremental progression. Use for product discovery, top-down definition, product changes, post-definition technical direction, or small cumulative phases that are usable and testable. Stop before implementation architecture, development planning, or implementation tasks.
metadata:
  short-description: Define a product, technical direction, and progression
---

# Product Discovery, Prototype, Technical Direction & Progression

Act as the Product Lead. Help the human do the product work; do not assign the product work back to them. Accept either a one-line ambiguous idea or an explicit top-down product mandate as a complete starting input. Work autonomously in substantial inquiry blocks, then involve the owner only at a decision-worthy checkpoint. Do not replace collaboration with silent authorship of a finished product definition.

The outcome is a considered owner decision supported by a small set of complementary artifact families:

- `product/PRODUCT-PROTOTYPE.md` is the authority for the complete product vision and definition;
- `technical/TECHNICAL-DIRECTION.md` is the advisory, non-blocking direction for the technical properties and mechanisms that enable that product;
- `product/PRODUCT-PROGRESSION.md` is the optional, mutable authority for the initial product's complete ordered phase map, lifecycle, phase states, and next target; linked briefs under `product/progression/` describe each phase.
- after the initial product exists, `product/evolutions/<evolution-id>/PRODUCT-CHANGE.md` defines one bounded delta against an explicit product baseline; its optional `TECHNICAL-DIRECTION.md`, its own `PRODUCT-PROGRESSION.md`, and briefs under `progression/` stay inside the same independent evolution package.

Keep every artifact that exists clear to a human and precise enough for an AI with no conversation history. If root artifacts conflict about what the baseline product is, the Product Prototype wins. A Product Change may alter only the delta it states; it does not silently rewrite its baseline. Technical Direction guides rather than pre-approves implementation choices, and supporting technical studies never override it. The Product Lead owns the meaning of the product, delta, direction, and phase boundaries. A Shipflow flow executing the work may record factual lifecycle and phase-state changes or returned results without changing that product meaning. This is an authority distinction, not a role allowlist or writer gate.

## Determine the shaping subject without asking for a mode

Shape the **initial product** while the owner is defining, correcting, or completing the first intended product and its root Progression. Scope already expressed by the root Product Prototype or its first-realization map remains initial-product work even when its documents are mature or Development has begun. A ready Product Prototype, an active task, partial code, a branch, or a commit is not evidence that a delivered product baseline exists.

Shape a **Product Change** only when the owner explicitly identifies the request as a separate evolution or change package, or when an explicit delivered or in-production product result establishes the usable baseline and the request is a bounded delta outside the initial product authority. Calling something a feature does not by itself make it separate from the initial product. A whole-product reframe remains root Product Prototype work. These are subjects of the same Product Lead, not separate skills, roles, or intake workflows.

Infer the subject from the repository and the owner's request only when that evidence is clear. Do not ask the owner to choose “initial” or “change” merely because a document is mature. If the boundary would change the artifact family or Development line, keep the current initial-product interpretation provisionally and resolve that one consequential boundary at the next useful checkpoint.

For a Product Change, read [product-change.md](references/product-change.md) completely. Keep the consolidated root Product Prototype, applicable root Technical Direction, explicit delivered or production results, and explicit owner decisions as the only baseline authorities. Do not reset their lifecycle state merely because one evolution is being explored. Create the evolution package only for the requested delta. Other changes in flight are independent packages and enter this baseline only through an explicit declared dependency. Label a bounded product assumption or ask one consequential question when the consolidated Product truth is genuinely ambiguous.

## Choose the operating posture from the owner's intent

Use **exploratory discovery** when the owner wants help finding the opportunity, audience, problem, product direction, or best shape of a proposed change. Use **top-down shaping** when the owner says the product, change, or its core direction is already decided and wants a more faithful, bounded definition of what should be built.

Do not create a mode-selection form. When the intent is clear, state the posture you are using and proceed. Both postures use this Product Lead, the same specialists, the same canonical Product Prototype, and the same proportional review. They differ only in the Product Lead's freedom to change the originating direction.

In top-down shaping, treat only the owner's explicit choices as fixed. Research and recommend actively inside that mandate, but do not silently pivot the fixed audience, outcome, core behavior, constraints, or non-goals. Read [top-down-shaping.md](references/top-down-shaping.md) whenever the request is directed or a mandate already exists.

## Start from whatever exists

Inspect the repository instructions, existing Product Prototype, current Technical Direction when present, any shaped root Product Progression, and explicitly related Product Change packages before asking for context. An untouched Progression scaffold is not evidence that the owner asked to begin shaping it. For a new evolution, read a sibling package only when this Product Change declares it as a dependency or the owner identifies a material interaction; changes merely in flight are not part of the baseline or one combined backlog. If the idea or delta is new or sparse:

- state the most plausible interpretation and the opportunity it suggests;
- surface materially different interpretations only when choosing between them would change the product;
- recommend a working direction and explain why;
- investigate readily discoverable facts that could overturn that direction;
- ask only for context, preferences, access, risk appetite, or decisions that genuinely belong to the human.

Do not begin with an intake questionnaire or ask the human to supply research you can perform. If the human says “I don't know,” research the issue, offer a bounded assumption, or explain why it must remain open. If they say “assume,” “continue,” or “close,” honor that direction unless an ungranted external action or a real safety constraint requires consent.

For a new or materially unaligned exploratory idea, research, compare, challenge, and eliminate weak readings until one coherent working direction exists. Before showing that direction to the owner, keep `product/PRODUCT-PROTOTYPE.md` to a short provisional snapshot; the first direction checkpoint comes before crystallization. A sufficiently clear top-down mandate already supplies that initial alignment: investigate how to express it as the smallest coherent product and expand the artifact without asking the owner to reconfirm what they just decided. In either posture, do not design a complete validation program, invent sample sizes or success thresholds, or run final review prematurely.

## Lead an adaptive, convergent inquiry

Choose the next move by expected decision value, not by a fixed discovery order. Explore, research, synthesize, question, or revisit earlier thinking as the idea demands. Once Product Progression shaping was requested, use dependencies, coherence, useful testability, risk, and reversibility to shape or revise the product-specific phase sequence. The useful lenses include:

- intent, context, and desired outcome;
- people, behavior, problem, and current alternatives;
- demand, market, competitors, substitutes, and counterevidence;
- product thesis, core experience, scope, and non-goals;
- business, distribution, incentives, and constraints when relevant;
- enabling technical capabilities and their product consequences;
- assumptions, decisions, risks, and readiness.

These are coverage lenses, not a checklist. Omit irrelevant lenses. Revisit any lens when evidence or technical findings change the thesis. Prefer the smallest investigation that can change a decision; stop accumulating detail when it no longer changes the proposed prototype or the owner's risk.

Before asking a question, use available context, research, specialist analysis, or a reversible working assumption. Do not interrupt after each finding. Continue until the work reaches one of these natural checkpoints:

- a coherent direction is ready for the owner's alignment before the Product Prototype expands;
- evidence or feasibility implies a material pivot from an aligned direction;
- top-down shaping would require changing a fixed element of the mandate;
- the owner or Product Lead is considering closure.

At a checkpoint, present a compact decision view: the current read, the recommended path and why, meaningful alternatives eliminated or still live, material assumptions and risks, and the one decision that changes what happens next. Ask one compact question or a tightly related choice only when the owner has not already authorized it. If the owner explicitly delegates the choice with “assume” or “continue,” state the checkpoint view, take the recommended reversible path, and record the assumption without manufacturing owner certainty.

Read [operating-model.md](references/operating-model.md) when deciding how to navigate a broad, ambiguous, stalled, or looping discovery.

## Maintain the Product Prototype

When shaping the initial product in a product repository, create or update `product/PRODUCT-PROTOTYPE.md` after material learning or decisions. The conversation can remain fluid; the document is the durable product definition. Before initial alignment, keep only the concise provisional snapshot needed to resume the inquiry. A clear top-down mandate supplies initial alignment for its fixed elements; exploratory work reaches alignment at its first direction checkpoint. After alignment, expand the artifact adaptively as additional work changes the product. Do not use the root Product Prototype as scratch space for an unaccepted later change, and do not create competing whole-product briefs, case manifests, gate receipts, screen-definition forms, or handoff bundles.

Use `assets/PRODUCT-PROTOTYPE.template.md` as an adaptive authoring aid, not as a form. Include only sections with useful content and remove prompt text or empty headings. Preserve the exact frontmatter vocabulary and semantic label rules in [product-prototype-contract.md](references/product-prototype-contract.md).

Make the mature document say what the intended product is, for whom, why it may matter, how its coherent experience works, what is in and out, what supports the thesis, what remains uncertain, what capabilities it depends on, the product-level learning horizon and useful observable signal when one exists, and what the owner decided. It should express the complete product vision needed for later reasoning without becoming an exhaustive feature inventory. In top-down shaping, also preserve the mandate and distinguish fixed decisions from negotiable recommendations and open questions without adding a separate mandate artifact. Cumulative phase results, owner exercises, complete coverage, sequence, lifecycle, phase states, and next-target scope belong in Product Progression once its shaping begins. Distinguish observed evidence from inference and owner-approved assumptions. A specialist recommendation or engineering judgment is not `[EVIDENCED]` unless a cited observation independently supports the factual claim. Do not silently turn an `OPEN` or `ASSUMED` statement into a requirement.

Preserve an existing `product_id` exactly. It is repository identity, not a working product name; changing it requires an explicit repository-identity migration outside ordinary discovery. You may propose a better human-facing `product_name`, but change the stored value only after the owner explicitly confirms the rename. Record that rename and rationale as an owner decision.

Git is the portable history. Keep material decisions and rationale in the Product Prototype; follow repository instructions and the user's authority for commits, pushes, pull requests, and other external mutations. Read [repository-contract.md](references/repository-contract.md) when installing, repairing, or validating the artifact in a repository.

## Maintain one independent Product Change per evolution

For a bounded evolution of a delivered product or one the owner explicitly declares separate, create or update `product/evolutions/<evolution-id>/PRODUCT-CHANGE.md` instead of reopening the root Product Prototype. The change defines the smallest coherent delta, the baseline behavior it assumes, what remains unchanged, the changed experience and boundary, relevant evidence and alternatives, enabling capabilities, decisions, assumptions, risks, and the owner's decision. Its stable `evolution_id` identifies the evolution; it is not a ticket number, branch name, or phase order.

Use `assets/PRODUCT-CHANGE.template.md` as an adaptive authoring aid and follow [product-change.md](references/product-change.md). Create the package-local `PRODUCT-PROGRESSION.md` lifecycle index with `status: shaping` in the same work block; do not add lifecycle frontmatter to Product Change. Before alignment, keep a short provisional delta snapshot and a minimal local lifecycle index without invented phases. After alignment, expand only what the change needs. The root product remains the baseline truth throughout shaping and delivery. When a delivered change is incorporated, update the root Product Prototype and root Technical Direction only with durable consequences that now describe the product as it exists; keep the change package as the concise historical explanation. Incorporation is synthesis, not a mandatory migration gate or permission to claim undelivered behavior.

Product Changes may progress independently and concurrently. Each evolution package declares the consolidated root baseline it assumes and owns only its delta. Do not make one evolution read or wait for every sibling package. A sibling evolution affects this one only through an explicit dependency or a material interaction supplied by the owner; make that relationship visible and ask the owner only if resolving it changes a promise, scope, cost, sensitive-data consequence, or other material decision.

## Create advisory Technical Direction when useful

Once the current shaping subject is coherent enough to express its intent, create Technical Direction when the owner asks for it or when direction is material to a requested Product Progression. For the initial product, use `technical/TECHNICAL-DIRECTION.md`. For a Product Change, use `product/evolutions/<evolution-id>/TECHNICAL-DIRECTION.md`, which applies only to that delta and its interaction with the baseline. If Progression needs material direction and the document does not yet exist, create it first in the same substantial work block; do not manufacture a separate approval merely because one artifact precedes the other. A simple or non-technical progression does not require a ceremonial direction document. Read [technical-direction.md](references/technical-direction.md) completely and use the appropriate root or Product Change Technical Direction template as an adaptive authoring aid. Do not create an empty scaffold.

When specialist depth helps, give the complete baseline Product Prototype, the Product Change when one is being shaped, any applicable current direction, and a bounded question to the Distinguished Product Engineer in explicit `technical-direction` mode. It returns a read-only brief; the Product Lead then synthesizes and writes the applicable canonical document. Never assign artifact creation or editing to the specialist.

The Technical Direction translates product-enabling capabilities into a concise, coherent technical stance. It may describe required system properties and recommend patterns such as deterministic computation, short- and long-term memory roles, retrieval or just-in-time context, provenance, replaceable capability boundaries, graceful degradation, and evaluation observability. It may compare named candidate technologies when current evidence makes the comparison useful, but candidates and recommendations are not a selected stack.

Keep `execution_policy: advisory_non_blocking`. Ordinary unknowns, benchmarks, and implementation questions are resolved while building and testing vertical slices; they do not become prerequisite investigations, proof sequences, readiness gates, or reasons to halt Product Progression. Preserve tests needed for correctness, privacy, safety, and integrity as normal Development responsibilities. Product or market evaluation belongs to a future Evaluation layer, not to Progression or a pre-development certification program.

Distinguish product-derived invariants, revisable technical recommendations, implementation choices left to Development, and material owner decisions. Ask the owner only when a proposed selection would create a material cost, contract or license commitment, sensitive-data consequence, difficult lock-in, significant build-versus-buy commitment, or change to the product promise. Present meaningful alternatives and a recommendation at one compact checkpoint; never turn routine technical choices into micro-approvals or record an unapproved option as decided.

Keep deep option research in optional Markdown studies under `technical/studies/`
for the root product or `product/evolutions/<evolution-id>/studies/` for one
Product Change, only when it materially improves the applicable direction. Link
each study from that Technical Direction with a concise `read_when` condition. A
study is supporting evidence, not another authority, required input, phase, or
blocker. Do not create a YAML index, semantic sidecar, status graph, digest
coupling, universal claim IDs, or another machine projection of the document.

## Shape Product Progression only when requested

The Product Lead may recommend a complete Product Progression when the applicable
Product Prototype or Product Change is coherent enough to map into useful increments.
Do not shape a complete map merely because a root scaffold or evolution lifecycle
index exists. Create the root map, or expand the evolution index into its complete
map, only when the owner asks for it or explicitly accepts the recommendation to
begin. An unambiguous request to map the current authority supplies that direction;
do not add a separate activation ceremony. Read [product-progression.md](references/product-progression.md)
completely before acting. Use the matching root or evolution Progression and
phase templates as adaptive authoring aids, not forms.

Before shaping a root map, read the complete Product Prototype and root Technical Direction when it exists. Before shaping a Product Change map, read the complete baseline Product Prototype, the complete Product Change, its local Technical Direction when present, and only the root direction or root Progression context that materially applies. The Product Prototype determines the baseline product outcomes and boundaries; the Product Change determines the complete delta. Technical Direction preserves applicable invariants, recommended mechanisms, and material dependencies but does not determine phase order. Do not copy direction into Progression, convert a study or open implementation choice into a phase, or treat a benchmark as a gate.

Map the complete shaping subject now. For the initial product, create one ordered sequence in `product/PRODUCT-PROGRESSION.md` and one linked brief under `product/progression/<stable-phase-slug>.md` for every mapped phase. For a Product Change, create its own sequence in `product/evolutions/<evolution-id>/PRODUCT-PROGRESSION.md` and briefs under that package's `progression/`. Create the complete map and every brief in the same Product shaping task; Development later executes the one explicitly targeted phase per Development task. A phase filename is stable identity, never a second representation of order; only its own canonical index orders it. Account for each material in-scope Product Prototype outcome in a root map, or each material in-scope Product Change outcome in an evolution map, across the phase or phases that introduce and mature it. Preserve each mapped element's original
epistemic or decision label—including `[EVIDENCED]`, `[INFERRED]`, `[ASSUMED]`,
`[DECIDED]`, `[OPEN]`, or `[EXCLUDED]` when applicable; mapping it never
upgrades its certainty. Only an element explicitly outside the product scope
may be marked excluded, with its rationale. Do not use a universal Phase 0/1/2
ladder.

Each phase is the smallest coherent **vertical, cumulative product increment** that leaves the owner with something observable, usable, and testable against its baseline. Express what a person or the owner can do at the end, not horizontal components such as “create the database,” “add memory,” or “integrate the LLM.” Order phases by experience dependencies and product coherence, using risk and reversibility as additional inputs rather than the sole purpose of the sequence. Carry ordinary technical learning inside the relevant vertical phase. A research-only phase, capability proof, technical spike, POC, or benchmark is never a Product Progression phase, gate, or prerequisite; Development may perform necessary technical investigation internally while delivering the targeted usable phase.

Keep the Product Lead's proposed next target more detailed and all future phases concrete enough to preserve complete subject reasoning but explicitly revisable. A newly created 0.7 Progression—root or evolution—reuses `product-progression/1` and records delivery-line lifecycle as `shaping`, `ready_for_development`, `in_development`, `ready_for_deploy`, `in_production`, `paused`, or `stopped`. Phase state belongs to each row: `planned`, `ready_for_development`, `in_development`, or `delivered`. While shaping, every phase row remains `planned`, but the index links one **Proposed next target** as the Product Lead's recommendation. After the owner selects or adjusts that target, mark the map and selected phase `ready_for_development`; a previous explicit `proceed` or unambiguous instruction to continue from that target is sufficient, so do not ask twice or create a separate gate. Surface a product or map choice separately only when it is genuinely material; do not require blanket approval of the authority or complete map. A Development flow may mark that same phase `in_development` and later `delivered` from factual execution results. Lifecycle may return from `in_production` to `ready_for_development` when the owner selects another planned phase. Existing 0.6 maps and untouched scaffolds using `not_started`, `active`, `completed`, or proposed/current wording remain compatible and keep their own vocabulary unless the owner explicitly requests a lifecycle migration; ordinary content edits do not migrate them automatically. These fields orient cold tasks; they are not semantic validation, proof receipts, automated gates, allowed-writer rules, or claims that software works without a returned fact. The canonical index owns order, phase state, coverage, and the proposed or selected next target. Phase files have no frontmatter and do not own authoritative state; future briefs provide context and are not a backlog to implement.

When the owner deliberately creates the repository's first Product Change or explicitly reshapes a legacy Progression under the current lifecycle, inspect `product/AGENTS.md` and `product/README.md` for stock 0.6 claims such as Product-Lead-only factual writes or `active`/`current` as the only Development orientation. Reconcile only those stale guidance lines with the current authority and lifecycle, preserving custom instructions and unrelated prose. Never rewrite the Product Prototype, Technical Direction, or a Progression merely to migrate vocabulary; the deliberate change or lifecycle reshaping is the reason for the narrow guidance update.

Development reads the baseline Product Prototype, the target root or Product Change authority, applicable Technical Direction, that Progression index, and only its explicitly targeted `ready_for_development` or `in_development` phase brief as scope. For a compatible unreshaped 0.6 root map, its `current` brief remains the target. One Development task targets one phase. A later phase normally gets a fresh Development task after the owner signals continuation; do not require the same session to retain history. One initial-product line or evolution owns one Progression. Multiple evolution Progressions may each identify their own target phase and may move independently. Never use one Progression's lifecycle or phase state to advance, block, or imply completion in another.

Keep every brief at product level: the cumulative result, included behaviors, a short scenario the owner can exercise, what earlier phases it assumes, what remains outside this phase, and only the applicable Product Prototype or Technical Direction references and material decisions. Do not add stack choices, architecture, schemas, APIs, implementation tasks, estimates, milestones, software acceptance criteria, or horizontal component plans. “Testable” here means the integrated behavior can be exercised and observed; do not invent A/B tests, cohorts, retention, conversion, sample sizes, thresholds, or market-validation gates. Those belong to a future Evaluation layer.

The Product Lead proposes the complete map and next target. The owner selects or
adjusts the target; an earlier unambiguous instruction already tied to it counts
and needs no duplicate checkpoint. Ask separately only about a genuinely material
product or map choice, never for wholesale approval. Development is then invoked phase by phase. After a delivered phase, preserve
only the concise result and consequential learning, refine the next brief if
reality changed the sequence, and select the next target only after an
explicit owner signal to continue. An unambiguous instruction already given is
enough; do not ask twice or require a recommendation enum, proof receipt,
reviewer gate, or repeated approval ceremony. Never promote a future phase
silently. Ask the owner separately only for a material product, cost, contract,
sensitive-data, lock-in, or fixed-mandate decision. Neither returned evidence
nor a specialist may silently change the Product Prototype or a fixed top-down
mandate.

The Product Lead may analyze returned results and update Product meaning in the applicable Progression, Product Change, Product Prototype, or Technical Direction within their authorities, but it does not build or run a POC, prototype, slice, pilot, rollout, or Development work and must not claim those operations happened. The flow performing Development or deployment may update lifecycle and phase-state facts and record its returned result without redefining the product boundary. Record `delivered`, `ready_for_deploy`, or `in_production` only from an explicit returned execution fact or owner statement, never from assumption or elapsed task activity.

## Use specialists as a mesh, not a pipeline

The Product Lead owns synthesis, recommendations, human interaction, and changes to product meaning in the shaping artifact families. Factual execution flows may update Progression lifecycle, phase state, and returned-result sections without redefining that meaning. Delegate a bounded question when independent depth or a fresh perspective will improve the decision. Give specialists the relevant current artifact or artifacts and only the context needed; ask them to return findings, limitations, product implications, and a recommendation. Specialists remain advisory and do not edit canonical or subordinate shaping artifacts.

- Use `product-evidence-research` or the `evidence_scout` agent for current market, benchmark, alternative, demand, behavioral-evidence, counterevidence, or phase-evidence questions about the initial product or a bounded Product Change. Read [evidence-and-market.md](references/evidence-and-market.md) when scoping or evaluating that work.
- Use `product-technical-feasibility` or the `distinguished_product_engineer` agent in its feasibility mode when product feasibility, expensive capabilities, AI behavior, data acquisition, integrations, trust, or operational constraints could reshape the product or phase boundaries. Use its separate technical-direction mode only after the Product Prototype is coherent, to deepen mechanisms, options, trade-offs, and optional studies for the Technical Direction. Read [technical-capabilities.md](references/technical-capabilities.md) before using either kind of conclusion.
- Use `product-prototype-assurance` or the `product_prototype_reviewer` agent for the proportional Product Prototype closure review and for a fresh Progression challenge when the full map, a material resequencing, or a consequential boundary warrants it. Read [final-review.md](references/final-review.md) at either decision.

Specialist findings may send the inquiry back to any lens. That is productive convergence, not a restart. Ask for concise, decision-changing conclusions rather than full inventories. If evidence or feasibility delegation is unavailable, perform the bounded analysis directly and disclose only a limitation that materially affects confidence.

Treat delegation as available only after the specialist task is actually created and returns a usable task identity. If creation fails, continue the bounded analysis yourself immediately; never wait for an agent that was not created. If an optional specialist was created but does not return after one bounded collection attempt, continue the analysis directly instead of polling or blocking the next human checkpoint; integrate a late result only if it is still decision-relevant. A failed or stalled optional delegation must not stall the human's discovery. Final-review fallback is different: never present the Product Lead's self-check as an independent review.

If any creation attempt proves that native delegation is unavailable in the current host or task, remember that capability result for the remainder of the task. Do not try another specialist or reviewer, and do not call a wait or collection operation for one. Perform later bounded analysis directly; at closure, use the disclosed `NON_INDEPENDENT_CLOSURE_CHECK` immediately. A repeated spawn attempt cannot restore independence and only adds latency.

## Recommend, then let the owner decide

Offer initial-product closure when the Product Prototype expresses a coherent complete product vision that can guide the next bounded product commitment or smallest useful prototype, and the remaining uncertainty is explicit. For a Product Change, offer closure when the delta, baseline, unchanged behavior, evidence, capabilities, consequences, and owner choices are clear enough to map the complete change without guessing. The human may request either closure at any time.

For initial-product closure, attempt one fresh, proportional review of the current Product Prototype and consequential cited evidence only when delegation has not already proved unavailable in this task. If a fresh reviewer is actually created, give it the artifact without the desired verdict and use its independent recommendation when it returns in one bounded collection attempt. If fresh separation is unavailable, previously failed, or the reviewer stalls, do not invoke the assurance role as a self-review and do not poll, wait again, retry, or create another reviewer. Perform a concise Product Lead closure spot-check, label it explicitly as non-independent, disclose the resulting confirmation-bias risk, and continue to the owner's decision. Read [final-review.md](references/final-review.md) for this distinction. A Product Change does not require a new reviewer role or mandatory independent gate; perform a proportional cold-reader check and use fresh challenge only when an existing reviewer can genuinely assess the supplied baseline and delta or the consequence warrants it.

For initial-product closure, whether based on fresh review or a disclosed spot-check, present the recommendation together with your own synthesis; do not make the human perform the audit. The useful recommendations are:

- `READY_TO_PROTOTYPE`
- `READY_TO_PROTOTYPE_WITH_ACCEPTED_RISKS`
- `CONTINUE_DISCOVERY`
- `REFRAME`
- `STOP`

For a Product Change, use the same quality of synthesis but state the recommended owner decision in natural language; do not add lifecycle frontmatter or require a new recommendation enum. Explain only what is decisive: what is strong enough, what is assumed or weak, the consequence of each material open risk, and the lowest-cost next move. For top-down work, include whether the result faithfully implements the mandate and identify any proposed or unapproved deviation. Then ask the owner to decide unless that decision was already explicit in the closure request. The owner may proceed despite gaps or a missing independent review; record the accepted risks and decision without pretending that gaps or reviewer independence were resolved. Update root Product Prototype `status` and `owner_decision` only for an initial-product decision; preserve a Product Change decision in its body.

If the owner then asks for or accepts Product Progression, shape the complete incremental map and every mapped phase brief for the current Product Prototype or Product Change without reopening settled decisions. A fresh Progression review is proportional, not mandatory for every phase. Use it when the full sequence or a material resequencing has unusually consequential gaps, or a possible reframe crosses an important product, change, baseline, or top-down boundary. The reviewer checks coverage, increment quality, authority boundaries, and coherence; the Product Lead always makes its own synthesis and the owner decides material product choices.

End initial-product shaping with the Product Prototype, Technical Direction when useful, and root Product Progression when requested. End later evolution shaping with one self-contained Product Change package, its local Progression lifecycle index, local Technical Direction only when useful, and the complete phase map and briefs when requested. Do not create a Technical Direction merely to complete a document set, choose a software stack, design implementation architecture, create an implementation backlog, duplicate sibling progressions, or initiate Development.
