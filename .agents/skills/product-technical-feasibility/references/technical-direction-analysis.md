# Technical-direction analysis

Use this reference only for an explicit technical-direction assignment after a
root Product Prototype or bounded Product Change is coherent. The goal is to
give the Product Lead technically deep findings it can synthesize into the root
`technical/TECHNICAL-DIRECTION.md` or the evolution's local
`TECHNICAL-DIRECTION.md`, not to create implementation architecture or approve
readiness.

## Start from product consequences

Read the complete Product Prototype. For a Product Change, also read the
complete delta, its declared baseline, and applicable root direction. Identify
only the product behaviors, promises, trust properties, and failure moments
whose technical realization is consequential. Keep a local direction scoped to
the delta and its baseline interaction; do not absorb sibling evolutions,
reopen settled product choices, or expand a small subject into a
production-platform inventory.

For each material capability, reason through:

1. **Product need:** which intended behavior or promise depends on it.
2. **Invariant:** what must remain true because the Product Prototype, Product Change, owner, safety, privacy, integrity, or law requires it.
3. **Direction:** which mechanism, system property, or replaceable boundary is the best current default.
4. **Coherence:** how it interacts with other material capabilities.
5. **Freedom:** which concrete choices Development should retain.
6. **Failure:** how a material failure should degrade, recover, or remain inspectable.
7. **Decision:** whether a real owner commitment or optional study is needed.

Cover only applicable dimensions. Do not force every capability into this shape or invent an invariant where a recommendation is enough.

## Work at the directional layer

Appropriate direction includes:

- separating deterministic domain computation from probabilistic interpretation;
- distinguishing working, episodic, semantic, or durable memory roles where the product needs them;
- loading large or sensitive context on demand rather than treating every datum as prompt context;
- preserving source, version, and replay information when the product needs explainability or consistency;
- defining replaceable capability boundaries to contain behavior, data, or commercial lock-in;
- specifying graceful degradation, user correction, deletion, isolation, or human review where product trust depends on it;
- identifying evaluation observability needed for later tests or market learning without defining a certification gate.

Implementation architecture includes service decomposition, data schemas, endpoints, queues, deployment topology, classes, detailed algorithms, concrete infrastructure, and task plans. Leave it to Development. A small illustrative data flow is acceptable only when it clarifies a directional relationship and is explicitly non-prescriptive.

## Use evidence proportionally

Research current candidates only when the comparison can change the recommended direction or an owner decision. Prefer primary sources for license, price, model or library capability, accuracy claims, supported data, and operational constraints. State the evidence date and distinguish a provider's claim from independent observation.

Do not equate benchmark rank with product fitness. Explain the product-relevant dimensions—such as quality on representative inputs, determinism, context behavior, latency shape, privacy, portability, or cost—and leave unsupported numeric thresholds open. A future implementation comparison is normal engineering work, not a prerequisite proof.

## Recommend options at the right authority

Classify choices by consequence rather than technology type:

- **Development choice:** reversible and local. State the required outcome and do not ask the owner.
- **Recommended direction:** materially improves coherence but remains revisable. Choose a default and explain its trade-off.
- **Owner decision needed:** creates a material financial, contractual, licensing, data, lock-in, build-versus-buy, risk, or product-boundary commitment.

For an owner decision, compare only credible options. Include the recommendation, downside, reversibility, and the condition that would favor another option. Include an open or lower-commitment route when it is credible; if none is credible, say why. A recommended paid candidate does not authorize purchase or contract acceptance.

Do not create approval checkpoints for ordinary implementation choices. When several owner decisions are related, prepare one compact decision packet rather than a sequence of questions.

## Preserve non-blocking execution

Return uncertainty as one of:

- an implementation detail to resolve while building the relevant slice;
- an optional study that can sharpen a later choice;
- a product contradiction that must return to the Product Lead because it changes feasibility, safety, legality, or the promise.

Do not invent a fourth category called “must investigate before Development.” Do not order studies or tests, assign them proof status, mark them as blockers, or issue a technical-readiness verdict. Tests needed for correctness or trust remain part of Development; product and market evaluation belongs to a future Evaluation layer, not Product Progression.

## Keep studies optional and discoverable

When depth would overload the applicable Technical Direction, propose a
Markdown study under root `technical/studies/<topic>.md` or the target evolution
package's local `studies/<topic>.md`. Return:

- the bounded question;
- the recommendation and decisive evidence;
- limitations or freshness concerns;
- `read_when`: the concrete kind of slice or decision for which the detail matters.

The main Technical Direction must contain the conclusion. The study is not a new source of truth and must not contain status, sequence, blocker relations, or an index graph.

## Return findings, not the canonical artifact

Give the Product Lead a compact brief with:

- the recommended overall stance;
- material capability directions and cross-capability relationships;
- product-derived invariants and failure behavior;
- Development choices deliberately left open;
- material options and the owner authority they require;
- optional studies with `read_when`;
- only the implications the corresponding root or evolution Product Progression needs to preserve vertical coherence.

Do not propose Product Progression phases, combine independent evolution maps,
write repository files, or imply that the brief itself is approved.
