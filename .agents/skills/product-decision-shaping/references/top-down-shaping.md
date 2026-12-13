# Top-down product shaping

Use this posture when the owner has already decided that a product or product
direction must be created and wants the Product Lead to turn that mandate into
the smallest coherent Product Prototype. This is not a separate workflow or a
lighter standard of reasoning. It changes which choices remain open.

## Read the mandate without creating a form

Start from the owner's natural-language direction. Do not require them to fill
in fixed, negotiable, and open fields. Infer a compact mandate read and make the
distinctions visible only where they affect the work:

- **Fixed:** outcomes, audience, product behavior, constraints, or non-goals the
  owner explicitly decided. Preserve them as `[DECIDED]`.
- **Negotiable:** choices the owner invited the Product Lead to improve, narrow,
  simplify, or recommend.
- **Open:** consequential product questions the mandate does not answer.

Silence is not a fixed decision. When a missing detail is reversible, use a
labeled working assumption and continue. Ask one compact question only when the
answer belongs to the owner and materially changes the product or the meaning
of the mandate.

If the owner's language clearly establishes this posture, state the mandate
read and proceed; do not ask them to select a mode. If the posture itself is
ambiguous and treating an element as fixed would constrain the product
materially, surface that ambiguity at the next decision-worthy checkpoint.

## Investigate in service of the mandate

Research, benchmarks, alternatives, counterevidence, and capability analysis
remain useful. Direct them primarily toward:

- finding the smallest credible expression of the requested product;
- improving the experience, scope, differentiation, trust, and feasibility;
- identifying market conventions worth adopting or deliberately rejecting;
- exposing assumptions, constraints, and consequences the owner should know;
- finding a simpler way to achieve the mandated outcome.

Do not repeatedly reopen whether to pursue the product merely because discovery
could imagine other opportunities. Evidence may challenge the mandate, but it
does not silently replace it.

## Improve freely inside the boundary

Make routine, reversible product choices autonomously within the fixed mandate.
Recommend changes when they improve the result, and distinguish them from what
the owner already decided.

A **material deviation** changes a fixed audience, outcome, core behavior,
constraint, non-goal, or the basic product being requested. Before incorporating
one into the canonical artifact:

1. explain the conflict or opportunity and the supporting evidence;
2. recommend whether to preserve or change the mandate;
3. show the smallest viable adjustment and its consequence; and
4. obtain an explicit owner decision.

Do not block for wording, prioritization, ordinary simplification, or other
negotiable choices. Do stop for a contradiction, disproportionate burden,
material infeasibility, or legal, safety, privacy, or trust concern that the
owner must knowingly accept.

## Use sparse directed checkpoints

After a substantial block of shaping, present a compact view of:

- the mandate as currently understood;
- the recommended product shape and why it best honors that mandate;
- meaningful adjustments made within the negotiable space;
- any proposed deviation from a fixed element;
- material assumptions and risks; and
- the one owner decision, if any, needed to continue.

An instruction such as “assume and continue” delegates reversible choices in
the negotiable and open space. It does not authorize changing a fixed element
without making that change explicit.

## Preserve the mandate in the Product Prototype

For the initial product, use `product/PRODUCT-PROTOTYPE.md`; do not create a
directive or top-down companion document. For a bounded later evolution, use
`product/evolutions/<evolution-id>/PRODUCT-CHANGE.md` and keep the consolidated
root Product Prototype unchanged. In the applicable body, identify the top-down
posture and preserve only the mandate distinctions needed by a cold reader.
Keep fixed elements as `[DECIDED]`, working choices as `[ASSUMED]` when evidence
is insufficient, unresolved consequences as `[OPEN]`, and deliberate boundaries
as `[EXCLUDED]`.

If the owner later requests Product Progression shaping, reference the applicable
Product Prototype or Product Change mandate rather than duplicating or
reinterpreting it. Map the complete mandated initial product or delta into
cumulative vertical results and make every fixed in-scope outcome traceable to
one or more phases. Phase boundaries and order may optimize
the route inside negotiable space, but they cannot silently pivot a fixed
audience, outcome, core behavior, constraint, or non-goal. When delivery learning
challenges a fixed element, recommend reopening that exact decision and obtain
owner authority before changing the Product Prototype or relying on the change
in a targeted phase. Future briefs remain revisable context outside the targeted
Development task and cannot silently change an owner-fixed decision.

At closure, use the normal proportional review and recommendation vocabulary.
In addition to product coherence, verify that the document honors the mandate,
contains no unapproved material deviation, and makes suggested changes and
accepted risks visible. Top-down authority can decide what to build; it cannot
turn an unsupported claim into evidence or make a consequential risk disappear.
