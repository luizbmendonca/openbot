# Product Discovery, Prototype & Progression

[`PRODUCT-PROTOTYPE.md`](PRODUCT-PROTOTYPE.md) is the living authority for the consolidated product. Root Technical Direction is advisory and never determines phase order, and [`PRODUCT-PROGRESSION.md`](PRODUCT-PROGRESSION.md) is an untouched scaffold for the initial product. A later bounded change lives independently under `evolutions/<evolution-id>/` only when the owner explicitly declares a separate evolution or an explicit delivered or in-production result establishes the existing product baseline. Its local Progression lifecycle index is created with `PRODUCT-CHANGE.md`; local direction is optional and the complete phase map waits until requested. A mature document or partially developed code alone never changes the routing.

Start or resume in Codex with:

```text
Use $product-decision-shaping para explorar esta ideia: <escreva o que você já sabe, mesmo que seja só uma frase>.
```

The flow researches, analyzes, recommends, and asks only for context or decisions that genuinely belong to the human owner. It may revisit any part of the product as evidence changes the idea. When the owner wants to close the Product Prototype, a fresh reviewer makes an independent readiness recommendation and the owner decides.

To shape the path later, ask in the same skill:

```text
Use $product-decision-shaping para propor a Product Progression deste produto.
```

The Product Lead maps the complete initial product or Product Change into small cumulative vertical phases that each leave something usable and testable. It creates every phase brief now, proposes and details the next target more deeply, and keeps future briefs concrete but revisable. While the map is `shaping`, all phases are `planned`. After the owner selects or adjusts the proposed target, it becomes `ready_for_development`; an earlier unambiguous instruction tied to that target counts without another checkpoint. No blanket authority or map approval is required. One Development task targets one phase. This flow does not execute POCs, prototypes, phases, pilots, rollouts, or Development.

Before shaping Progression, the Product Lead reads the Product Prototype and the applicable Technical Direction when one exists. If direction is material or requested but absent, it may create the Markdown direction in the same flow without a separate activation checkpoint. It reads only optional studies whose `read_when` matches the targeted phase and never requires a machine index or semantic sidecar.

Progression expresses observable product behavior, not horizontal technical components. Technical learning, spikes, capability proofs, POCs, and benchmarks happen inside Development while it delivers the targeted usable phase; they never become Product Progression phases, gates, or prerequisites. If technical reality makes the promise impossible, unsafe, unlawful, or materially different, the issue returns to Product Prototype reasoning. Technical recommendations remain revisable defaults; Development chooses architecture and implementation while preserving the Product Prototype, product invariants, and explicit owner-decided material constraints. Product or market evaluation such as A/B tests, retention, conversion, cohorts, and thresholds belongs to a future Evaluation layer rather than the phase map.

Any new 0.7 root or evolution Progression uses lifecycle
`shaping`, `ready_for_development`, `in_development`, `ready_for_deploy`,
`in_production`, `paused`, or `stopped`, and phase state `planned`,
`ready_for_development`, `in_development`, or `delivered`. Existing 0.6 state
remains compatible during ordinary refinement; migrate its lifecycle vocabulary
only when the owner explicitly requests it. These labels are factual
orientation, not permission tokens or automatic transitions.
