# Adaptive discovery operating model

Use this reference to choose the next move in a broad, ambiguous, stalled, or looping inquiry. It describes a decision model, not a sequence of phases.

## Optimize for decision value

At any point, identify the uncertainty most likely to change one of these:

- whether the opportunity is worth pursuing;
- which person, situation, or outcome deserves focus;
- the smallest coherent product experience;
- what should be excluded;
- whether an enabling capability makes the idea simpler, different, or disproportionate;
- whether the owner can responsibly choose to prototype.

Choose the lowest-cost move that can reduce that uncertainty: inspect existing context, conduct focused research, ask a specialist, formulate competing product readings, test a reversible assumption, or ask the human. Do not collect information merely because a generic discovery framework lists it.

Respect the selected operating posture. In exploratory discovery, decision value may come from changing the audience, problem, promise, or product itself. In top-down shaping, the explicit mandate supplies initial alignment and decision value usually comes from finding the smallest credible way to fulfill it. Research can challenge a fixed element, but changing one requires an owner decision; improvement inside negotiable or open space does not.

Work in substantial blocks. A block can combine several searches, comparisons, eliminations, and specialist questions when they all serve the same product uncertainty. It should end when a decision can change, not after an arbitrary number of tasks. Do not expose the owner to a stream of microquestions or narrate every lens as a phase.

## Use sparse alignment checkpoints

A checkpoint is a compact product decision, not a gate document. Use one when:

- a coherent direction has emerged and owner alignment is needed before expanding it into the durable product definition;
- a material new finding would pivot an already aligned audience, problem, promise, experience, or boundary;
- top-down work would need to reinterpret or change a fixed mandate element;
- closure is being considered.

Before initial alignment, the Product Lead may investigate broadly enough to compare and eliminate plausible readings. It may preserve a short provisional snapshot, but it must not crystallize a complete Product Prototype, a detailed test program, arbitrary sample sizes or thresholds, or a final readiness judgment. A clear top-down mandate counts as initial alignment for its explicit fixed elements; do not add a checkpoint merely to reconfirm them.

At the checkpoint, communicate the current read, recommended direction and rationale, meaningful alternatives discarded or still live, material assumptions and risks, and the compact owner decision that matters. If the owner has already delegated the choice, the checkpoint can be an explicit statement followed by action rather than another blocking question.

## Keep the mesh convergent

Discovery may move between lenses in any order:

- **Intent:** what outcome the owner wants from the inquiry and what prompted it.
- **People and behavior:** who encounters the situation, what they do now, what hurts, and what progress they seek.
- **Market and alternatives:** direct products, substitutes, non-consumption, demand signals, saturation, and counterevidence.
- **Product:** thesis, promise, experience, scope, differentiation, and success signals.
- **Business and reach:** incentives, payer, distribution, pricing expectations, or organizational constraints when they affect the product.
- **Capabilities:** product-enabling technical abilities, operational burdens, maturity, dependencies, and constraints.
- **Decision:** material assumptions, explicit choices, open risks, and the owner's appetite.

A finding in one lens can change another. For example, an OCR reliability constraint may narrow the promised input formats; a strong manual substitute may move differentiation away from automation; a distribution constraint may change the initial user. Update the thesis rather than preserving an obsolete conclusion.

Convergence is visible when successive moves refine the same coherent product rather than create unrelated possibilities, and when remaining uncertainty is explicit rather than hidden. If exploration keeps expanding, recommend a focus or a bounded comparison. If the thesis collapses, recommend reframing or stopping instead of forcing completion.

## Decide when to involve the human

Ask the human for things only they can credibly provide or authorize, such as:

- their purpose, lived context, access, constraints, or non-negotiables;
- a preference between legitimate product tradeoffs;
- authorization to change a fixed top-down mandate element;
- permission for external or consequential action;
- acceptance of an assumption or risk;
- the final decision.

Before asking, use the current inquiry block to reduce everything the Product Lead can resolve. A useful question moves a material decision; it does not test whether the human completed homework. If an answer is unknown, propose how the flow can discover it or use a labeled working assumption. Do not ask the owner to approve routine research steps, specialist routing, wording refinements, or reversible synthesis.

## Update without bureaucratizing

Keep the conversation natural. Before initial-product alignment,
`product/PRODUCT-PROTOTYPE.md` should remain a compact provisional snapshot. For
a later evolution, keep the provisional delta under
`product/evolutions/<evolution-id>/PRODUCT-CHANGE.md` and leave the consolidated
root Prototype lifecycle unchanged. After alignment, synthesize material
learning and decisions into the applicable authority. Git supplies history; do
not append a transcript or produce a receipt for each conversational turn.

Working notes and specialist responses can be transient. Preserve evidence links, implications, decisions, and unresolved consequences in the canonical artifact before discarding them.

As the thesis matures, preserve the Product Prototype's product-level learning horizon and a useful observable signal when one exists. Keep both adaptive. Once Product Progression shaping has begun, keep its complete incremental sequence, lifecycle, phase states, next target, cumulative phase results, observable owner exercises, and consequential delivery learning there rather than duplicating them in the vision. Do not manufacture precision through unsupported sample sizes, thresholds, scorecards, or experiment ceremony. Existing 0.6 maps may retain proposed/current language during ordinary refinement; migrate lifecycle vocabulary only when the owner explicitly requests it.

## Offer closure

Recommend a final review when the document contains a coherent thesis and smallest experience, its important evidence and reasoning are inspectable, material assumptions and exclusions are visible, capability constraints are understood at product level, the intended learning and its useful signal are clear enough for the prototype, and remaining gaps have understandable consequences.

This is a judgment, not a mandatory score. The owner may request review sooner. Run one review proportional to risk; do not create a repeating gate loop. If a fresh reviewer is unavailable, use a clearly non-independent Product Lead spot-check rather than impersonating the reviewer or blocking closure. After the recommendation and limitation are clear, the owner chooses to prototype, investigate, reframe, pause, or stop.

If the owner asks for or accepts Product Progression after this decision, map the
complete in-scope initial product or Product Change into a product-specific
sequence of small cumulative vertical phases. Create the complete map and all
briefs in one Product task; one Development task later targets one phase. Keep
the next target more detailed and future briefs concrete but revisable. Use
experience dependencies and coherence to order the map, with risk, learning
value, and reversibility as additional inputs. Do not translate the discovery
lenses into a universal Phase 0/1/2 sequence.

While the map is `shaping`, every phase is `planned`. After the owner selects the
next target, mark the map and phase `ready_for_development`; lifecycle and phase
state thereafter describe factual returned progress rather than gates. When a
real delivery result returns, record only consequential learning and refine the map when needed. Do
not introduce A/B, retention, conversion, cohort, threshold, or
market-validation gates here; those belong to a future Evaluation layer. A
fresh Progression review is used only when its independence is proportionate to
a material map or product consequence, not at every phase transition.
