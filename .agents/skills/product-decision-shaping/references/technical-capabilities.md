# Technical feasibility and direction

Use this reference when technical reality may reshape the product or when a coherent Product Prototype needs an advisory Technical Direction. The same Distinguished Product Engineer supports two different assignments; do not blend them.

## Choose the correct mode

Use **product-feasibility mode** during Product Prototype work or when a material feasibility concern could change a Product Progression phase boundary or the product itself. The question is whether the promise is plausible, disproportionate, or needs product change. Work at the product-capability level and do not select mechanisms, providers, or architecture.

Use **technical-direction mode** only after the Product Prototype is coherent and the Product Lead explicitly asks for findings that will inform `technical/TECHNICAL-DIRECTION.md`. The question is which technical properties, mechanisms, boundaries, and trade-offs best support the product. This mode may compare named candidates, but it does not select the implementation stack, certify readiness, or create a proof program.

The Product Lead owns changes to product meaning and synthesizes the applicable
Product Prototype, Product Change, Technical Direction, and Product Progression.
The specialist is read-only in both modes. A flow executing Development or
deployment may separately record factual lifecycle, phase-state, and
returned-result updates without redefining product meaning.

## Product-feasibility mode

The Distinguished Product Engineer works one level above software architecture: identify what the product must be technically capable of, how mature or uncertain that capability is, and what it means for the product.

Useful capability directions include:

- extract structured information from noisy images or documents;
- maintain durable user-linked AI memory with correction and deletion behavior;
- retrieve relevant private and public context with traceable sources;
- evaluate nondeterministic behavior with a harness-like capability;
- integrate with an external system under its permission and rate constraints;
- support human review when confidence or impact crosses a threshold;
- preserve provenance, consent, privacy, or auditability where the product promise requires it.

These describe a product need and its consequences. They do not select OCR vendors, model providers, databases, programming languages, frameworks, cloud services, APIs, deployment topology, schemas, classes, or detailed system components.

For each material capability, consider:

- why the product needs it and whether a simpler experience removes the need;
- minimum useful quality, latency, freshness, coverage, and failure behavior;
- current maturity and the evidence for that judgment;
- data, permissions, human operations, trust, and compliance dependencies;
- variable cost or scaling shape when it affects viability or the promise;
- conceptual reuse, buy, partner, or build possibilities without vendor selection;
- lock-in surfaces and what would be expensive to reverse;
- a consequential feasibility uncertainty only when its result could reverse a product decision, without treating the finding as a stop signal or prerequisite investigation.

Return a product recommendation, not an architecture review. Useful conclusions are:

- viable with a simple capability set;
- viable if the product promise or scope changes;
- unknown until a bounded feasibility investigation;
- disproportionate to the expected product value.

State explicitly when findings should return to audience, promise, experience, scope, business model, or risk. Do not hide a product compromise inside a technical note.

## Technical-direction mode

Start from the coherent Product Prototype and translate only its material capabilities into guidance that changes technical coherence. Useful findings identify:

- product-derived invariants and their source;
- recommended system properties, mechanisms, and replaceable boundaries;
- how deterministic and probabilistic responsibilities should relate;
- memory, retrieval, context-loading, provenance, failure, degradation, isolation, or evaluation-observability directions when material;
- meaningful trade-offs and implementation freedom left to Development;
- current candidate technologies or data sources when comparing them improves a real decision;
- optional deep studies and the `read_when` condition for each.

Make one current recommendation for an ordinary reversible choice instead of returning a menu. For a material cost, contract or license, sensitive-data consequence, difficult lock-in, significant build-versus-buy commitment, or product-boundary change, compare credible options and identify the compact owner decision needed. A named candidate is evidence or an option, not a selected stack.

The direction is `advisory_non_blocking`. Do not return technical readiness, ordered proofs, prerequisites, blockers, pass/fail gates, or a validation program. Ordinary testing and comparison happen inside later implementation slices. If a known contradiction makes the product impossible, unsafe, unlawful, or materially different, return that consequence to product reasoning rather than manufacturing an investigation stage.

Deep research may be proposed as Markdown under `technical/studies/` for root
direction or under the evolution package's `studies/` directory for local
direction, but every study remains optional supporting evidence, is linked with
`read_when`, and never becomes an authority or phase. Do not propose a YAML
index, graph, digest, or semantic sidecar.

## Inform Product Progression without becoming Development

In feasibility mode, state the product-visible consequence of a material unknown and whether it changes the promise or phase boundary. Do not recommend a research-only phase, capability proof, technical spike, POC, benchmark, or Phase 0 in Product Progression. Necessary technical investigation happens inside the Development task that delivers the targeted usable vertical result. Do not choose the stack or execute the investigation.

In technical-direction mode, return only the invariants, mechanisms, and
dependencies that cumulative vertical product phases need to respect. Do not
propose phases, order capabilities, convert studies or benchmarks into
prerequisites, or split Progression by technical component. The Product Lead
maps complete Product Prototype or Product Change coverage. A new or updated
map uses lifecycle and phase states to identify its next target as factual
orientation, not as a gate or permission token; one Development task targets
one phase from one Progression.

If a known contradiction makes the product promise impossible, unsafe, unlawful, or materially different, return it to Product Prototype reasoning and recommend a reframe rather than an investigation phase. Any Development proof establishes only the bounded feasibility it observed, not user value, demand, production readiness, or approval of the eventual implementation.
