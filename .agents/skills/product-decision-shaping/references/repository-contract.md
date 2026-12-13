# Product repository contract

This reference governs the Product component inside a product repository. It is intentionally small so discovery and progression remain conversational rather than artifact-driven.

## Complementary shaping state

The canonical product definition is:

```text
product/PRODUCT-PROTOTYPE.md
```

It carries the complete product vision, current thesis, supporting reasoning, material evidence, scope, capability implications, decisions, assumptions, risks, product-level learning horizon, final review summary, and owner decision.

When the owner asks for or accepts progression, its separate authority is:

```text
product/PRODUCT-PROGRESSION.md
```

It is the canonical index for the complete ordered map of small cumulative product phases, Product Prototype coverage, delivery-line lifecycle, phase states, and the next target. When Progression is shaped, it links one subordinate Markdown brief for each mapped phase:

```text
product/progression/<stable-phase-slug>.md
```

Phase briefs describe cumulative results and observable owner exercises but have
no frontmatter or authoritative state. In a new 0.7 map, all rows are `planned`
while lifecycle is `shaping`, and the Product Lead links one proposed next target.
After the owner selects or adjusts the proposed target, the selected target is
`ready_for_development`, and execution may describe it as
`in_development` or `delivered` from factual results. These states orient a cold
task rather than enforce a transition or grant permission. One Development task
targets one phase; future briefs are concrete, revisable context outside that
task. Progression does not redefine
the product. If the artifacts conflict about the vision, identity, or fixed
top-down mandate, the Product Prototype wins.

Existing 0.6 root maps and their repository-local guidance may continue using
`not_started`, `active`, `completed`, and proposed/current wording during ordinary
refinement. Installing a newer runtime does not override that artifact vocabulary
or silently migrate it. Use the current lifecycle for new 0.7 maps; migrate an
existing map only when the owner explicitly requests that lifecycle change and
make the artifact and its applicable local guidance consistent in the same work.

When the owner deliberately creates the first Product Change in a legacy
repository or explicitly reshapes a legacy Progression under the current
lifecycle, inspect `product/AGENTS.md` and `product/README.md`. Reconcile only
stock 0.6 guidance that contradicts the deliberate current-contract work, such
as Product-Lead-only factual writes or `active`/`current` as the sole Development
orientation. Preserve custom instructions and unrelated prose. Never rewrite
the Product Prototype, Technical Direction, or Product Progression merely to
migrate vocabulary; without that deliberate evolution or lifecycle reshaping,
the 0.6 artifacts remain valid as they are.

After the Product Prototype is coherent, the Product Lead may create:

```text
technical/TECHNICAL-DIRECTION.md
```

It is the single durable source of advisory technical direction when present. It translates product-enabling capabilities into system properties, product-derived invariants, logical mechanism directions, relevant options, trade-offs, failure behavior, and material owner decisions. It does not redefine the product, select a physical implementation, order Product Progression, or block Development. The Product Lead creates it with useful content rather than installing an empty scaffold. A repository without it remains valid, and Product Progression may proceed without it.

Optional root depth may live under `technical/studies/`; evolution-local depth
may live under that package's `studies/` directory. Every study states when it
is worth reading, remains supporting material, and is summarized or linked from
Technical Direction. Do not create a YAML index, digest coupling, status graph,
proof ledger, or second semantic representation.

When the owner explicitly declares a separate evolution, or an explicit delivered
or in-production result establishes the existing product baseline, create one
independent package for the bounded delta:

```text
product/evolutions/<evolution-id>/PRODUCT-CHANGE.md
product/evolutions/<evolution-id>/TECHNICAL-DIRECTION.md       # optional
product/evolutions/<evolution-id>/PRODUCT-PROGRESSION.md       # lifecycle index
product/evolutions/<evolution-id>/progression/<stable-phase-slug>.md
```

`PRODUCT-CHANGE.md` defines only the delta against the consolidated root Product
Prototype, applicable root Technical Direction, explicit delivered or production
results, and owner decisions. Create its local Progression lifecycle index with
`status: shaping` in the same work block; do not duplicate lifecycle in Product
Change. The complete map and phase briefs wait until requested. Local direction
and Progression apply only to that evolution. One evolution owns one Progression;
sibling progressions remain independent unless the change declares a dependency.
Do not create a registry, global next-target pointer, or combined backlog across
evolutions.

Git carries prior versions. Do not create mandatory case directories, run manifests, snapshots, gate receipts, screen forms, project plans, or handoff bundles to represent the same state.

Temporary research or specialist work may exist while an inquiry is active, but it is not an alternate source of truth. Integrate product-definition conclusions into the Product Prototype, advisory mechanism-level synthesis into Technical Direction when useful, and phase-specific conclusions into Product Progression once its shaping begins. Reference rather than duplicate shared material. Remove disposable notes when repository instructions allow it.

## Installed runtime

Shipflow installation vendors the repository-scoped skills and Codex specialist definitions needed to run this component in a fresh task. The applicable installation record preserves package identity and integrity so a new Codex session can verify what was installed. The shared files-only bootstrap writes the informational ownership manifest `.shipflow/base-files.json`; the source-only component installer writes the stricter receipt `.shipflow/product-decision-shaping.lock.json`.

The stable public interfaces are:

- skill invocation: `$product-decision-shaping`;
- product-definition artifact: `product/PRODUCT-PROTOTYPE.md`;
- advisory technical-direction artifact when present: `technical/TECHNICAL-DIRECTION.md`;
- optional canonical progression index: `product/PRODUCT-PROGRESSION.md`;
- subordinate phase briefs when Progression is shaped: `product/progression/<stable-phase-slug>.md`;
- later product evolution: `product/evolutions/<evolution-id>/PRODUCT-CHANGE.md`;
- local evolution Progression lifecycle index beside that Product Change,
  optional local direction, and briefs under its own `progression/` directory
  once complete mapping is requested;
- integrity record: `.shipflow/base-files.json` for the shared bootstrap, or `.shipflow/product-decision-shaping.lock.json` for the source-only installer.

The installer and validator may verify paths, versions, file integrity,
frontmatter vocabulary, the fixed non-blocking execution policy, identity consistency, and basic safety of discovered phase-brief paths. Dynamic phase briefs are Product Lead content rather than bootstrap-managed canonical artifacts; semantic coverage, useful phase boundaries, and product quality still require judgment. When both integrity records
exist, a valid `.shipflow/base-files.json` that claims Product is the active
Product runtime record and the source-only lock remains historical provenance;
validating both hash sets would make every legitimate shared-bootstrap refresh
fail. A shared manifest that contains only Development does not supersede the
Product lock. An invalid manifest that claims Product still fails closed. These
checks must not pretend to validate product quality, market truth, technical
correctness or readiness, complete Prototype coverage, cumulative phase quality,
or whether a study should happen; those require judgment.

Product evolution packages are Product-owned content. Bootstrap does not create,
backfill, register, delete, or rewrite them. Existing 0.6 root artifacts need no
migration before the first evolution is shaped. A mature initial-product document
or partially developed code is not by itself a reason to create an evolution;
the owner must identify a separate change or an explicit delivered or production
result must establish the existing-product baseline.

## Versioning and authority

Write initial-product learning and decisions to the Product Prototype. Write a
later delta to its Product Change, local advisory technical synthesis to its
Technical Direction when useful, and its phase-specific results to its own
Progression. Product meaning remains a Product Lead responsibility; a flow that
executes Development or deployment may record factual lifecycle, phase state,
and returned results without revising the product boundary. Use concise rationale
rather than a transcript. Repository instructions determine branch and commit
conventions.

Local editing of the Product Prototype does not imply permission to publish. Commits, pushes, pull requests, deployment, access to external systems, and other consequential actions still require the authority supplied by the active user and repository contract.

Initial-product shaping ends with the Product Prototype, advisory Technical
Direction when useful, and the existing root Progression contract when requested.
Later shaping ends with one independent evolution package and its local
Progression lifecycle index, plus a complete local map and phase briefs when
requested. A Development task targets one phase from one
Progression and derives its own architecture and vertical specifications. This
component does not build or run a POC, prototype, phase, pilot, rollout, or other
Development work and does not create a handoff bundle or global execution
registry.
