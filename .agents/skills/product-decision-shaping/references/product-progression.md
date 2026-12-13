# Product Progression contract

Product Progression is the lifecycle index and, once shaped, the complete
incremental realization map for one coherent shaping subject. The root map covers
the initial Product Prototype and remains optional until requested. Every later
evolution creates its own local lifecycle index with the Product Change; its
complete map and phase briefs wait until the owner asks for them or accepts the
Product Lead's recommendation to shape them.

It has one canonical index and subordinate phase briefs:

```text
product/PRODUCT-PROGRESSION.md
product/progression/<stable-phase-slug>.md
product/progression/<another-stable-phase-slug>.md
...
```

For each later evolution, use one independent package-local map:

```text
product/evolutions/<evolution-id>/PRODUCT-PROGRESSION.md
product/evolutions/<evolution-id>/progression/<stable-phase-slug>.md
...
```

Each `PRODUCT-PROGRESSION.md` owns its delivery-line lifecycle and, once fully
shaped, its ordered map, subject coverage, phase states, and next target. Each
linked file describes one product phase. A phase file is not another authority: it has no frontmatter,
lifecycle state, or independent scope outside the index. Its stable slug does
not encode order. There is no registry or global next target across maps.

The shaping artifacts have different authority:

- `PRODUCT-PROTOTYPE.md` defines the complete product vision, experience,
  boundaries, fixed mandate, and owner decisions.
- `technical/TECHNICAL-DIRECTION.md`, when present, supplies advisory technical
  invariants, mechanisms, options, and trade-offs. It does not prove readiness,
  select the implementation, or sequence phases.
- `PRODUCT-PROGRESSION.md` defines how the complete intended product is divided
  into cumulative product increments and owns that delivery line's lifecycle,
  phase states, and next target.

Inside `product/evolutions/<evolution-id>/`, `PRODUCT-CHANGE.md` defines the
delta, local Technical Direction advises that delta when present, and local
`PRODUCT-PROGRESSION.md` defines only that evolution's phases and delivery-line
state. The consolidated root Product Prototype remains its baseline.

If they conflict about what the product is, the Product Prototype wins. A phase
result may justify proposing a Prototype change, but Progression cannot make it
silently. Development may improve a Technical Direction recommendation while
preserving product invariants and explicit owner-decided material constraints.

Use repository-relative links. From `product/PRODUCT-PROGRESSION.md`, link the
direction as `../technical/TECHNICAL-DIRECTION.md` and phase briefs as
`progression/<stable-phase-slug>.md`. The slug identifies the phase; only the
index establishes its order. From an evolution map, link `PRODUCT-CHANGE.md`,
local `TECHNICAL-DIRECTION.md` when present, the root Product Prototype as
`../../PRODUCT-PROTOTYPE.md`, and local phase briefs under `progression/`. Do
not infer paths from a temporary workspace.

## Shaping, lifecycle, and frontmatter

Do not shape a complete Progression because an untouched root scaffold or minimal
evolution lifecycle index exists. Create a root map, or expand an evolution index
into its complete map and phase briefs, only after the owner asks for that
Progression or explicitly accepts shaping it. Read the complete authority for the
selected subject first: root Product Prototype and root direction for the initial
product; consolidated root baseline, complete Product Change, and local direction
when present for an evolution. Independent review is not required.

Use exactly these frontmatter keys and vocabularies in the canonical index:

```yaml
---
schema_version: "product-progression/1"
product_id: "stable-product-slug"
status: "shaping"
updated_at: "YYYY-MM-DDTHH:MM:SSZ"
---
```

- `product_id` equals the Product Prototype identity and does not change during
  ordinary product work.
- A newly created 0.7 root or evolution index uses `shaping`,
  `ready_for_development`, `in_development`, `ready_for_deploy`, `in_production`,
  `paused`, or `stopped`.
- Existing 0.6 maps using `active` or `completed`, and untouched root scaffolds
  using `not_started`, remain compatible and may keep their vocabulary during
  ordinary content refinement. Migrate lifecycle wording only when the owner
  explicitly requests it; do not infer migration from a runtime refresh or map
  edit. Every map reuses `product-progression/1`;
  evolution identity comes from its path rather than extra frontmatter.
- `updated_at` is `null` only in the untouched bootstrap scaffold; otherwise it
  is an RFC3339 timestamp with timezone.

Use `shaping` while a new evolution has only its lifecycle index, or while a new
0.7 complete map is composed or materially revised. Before complete mapping, the
evolution index may contain no phase rows. Once mapped, every row remains
`planned` while the Product Lead links one **Proposed next target**. After the
owner selects or adjusts the proposed target, use `ready_for_development`
globally and on the selected phase. A previous explicit instruction tied to that
target is sufficient; do not require blanket authority/map approval, a second
checkpoint, independent review, or gate. A
Development or deployment
flow may record `in_development`, `delivered`, `ready_for_deploy`, and
`in_production` from factual returned results. The global lifecycle may return
from `in_production` to `ready_for_development` when another planned phase is
selected. These states orient cold tasks. They are not semantic parser rules,
proofs, pass/fail gates, role allowlists, or automatic transitions.

Phase briefs under either Progression's `progression/` directory must not have YAML frontmatter. Their
order, state, and currentness come only from the canonical index so the two
representations cannot drift.

## Map the complete shaping subject

Shape the complete sequence now rather than choosing only a first experiment.
For a root map, account for every material in-scope Product Prototype outcome,
behavior, and product-enabling capability. For an evolution map, account for
every material in-scope Product Change delta and do not remap unchanged product
or sibling evolutions. The index should make coverage inspectable with a concise
mapping from each material subject element to the phase or phases that introduce
and mature it. Preserve the source epistemic or decision label,
including `[EVIDENCED]`, `[INFERRED]`, `[ASSUMED]`, `[DECIDED]`, `[OPEN]`, or
`[EXCLUDED]` when applicable; putting an element in the map does not promote it
to a settled requirement. An in-scope element cannot escape coverage as an
unmapped “later”; only an element explicitly outside the product scope may be
marked excluded, with its rationale.

“Complete” means the whole initial product or complete bounded delta already
considered in its authority has a place. It does not mean freezing implementation or predicting every discovery.
All phases are concrete enough for a cold reader to understand the cumulative
product shape, while future phases remain revisable as delivery teaches the
team more.

Do not derive a universal Phase 0/1/2 sequence, mirror Product Prototype
headings, or order Technical Direction sections. Build a product-specific
sequence from end-to-end experience dependencies and coherence. Risk,
uncertainty, cost of reversal, and learning value can change the order, but no
single “dominant uncertainty” may collapse the complete map into one large
evidence phase.

## Make every phase a usable, testable increment

A phase is the smallest coherent vertical increment that leaves a cumulative
product state a person or the owner can exercise and observe. State the result
as behavior, for example “the owner can start a conversation, provide the
minimum input, and receive the first bounded response,” rather than as an
internal component such as “create memory,” “integrate a model,” or “build the
database.”

Each phase must:

- produce an observable, usable, and testable end-to-end result;
- preserve the usable behavior of earlier phases unless the map explicitly
  records a product change;
- be small enough to implement and exercise without bundling most of the
  Product Prototype;
- include only behavior needed for its cumulative result; and
- expose a short owner exercise that demonstrates the integrated behavior.

“Testable” here means the product behavior can be exercised and observed. It
does not require a commercial proof, A/B test, retention or conversion metric,
cohort, sample size, statistical threshold, or market gate. Those belong to a
future Evaluation layer. Normal correctness, privacy, safety, and integrity
tests remain Development responsibilities.

A manual seam or limited exposure may be appropriate when it still leaves a
real usable behavior. A research-only phase, horizontal capability proof,
technical spike, POC, or benchmark is never a Product Progression phase, gate,
or prerequisite. When Development needs that investigation to implement the
current result, it performs it internally while delivering the usable phase.
If technical reality makes the product promise known to be impossible, unsafe,
unlawful, or materially different, return to Product Prototype reasoning rather
than placing an investigation stage in the map.

## Use progressive detail without hiding future phases

Create a concise linked brief for every mapped phase in the same Product shaping
task. Detail the proposed next target enough to bound one Development task after
owner acceptance. Keep
future briefs shorter, concrete, and explicitly
revisable. They preserve complete-subject reasoning; they do not form a combined
implementation backlog.

The canonical index should contain only what a cold reader needs to navigate:

- an ordered table linking every phase and stating what becomes usable;
- the state of each phase and one unambiguous proposed or selected next target;
- concise complete-Prototype or complete-Change coverage; and
- only material sequence decisions or changes.

Each phase brief should contain:

1. **Result** — what a person or the owner can do at the end.
2. **Included behaviors** — the small vertical behavior boundary.
3. **Owner can exercise it by** — one short integrated scenario, not a metric
   program or software test script.
4. **Cumulative baseline** — earlier usable behavior this phase preserves and
   extends.
5. **Not in this phase** — later product behavior that prevents scope creep.
6. **Applicable direction and decisions** — only targeted Product Prototype,
   Product Change, or Technical Direction links and material owner choices; do
   not restate their source.
7. **Observed result and consequential learning** — add after delivery only
   when it changes the map, Prototype, or Technical Direction.

Default to one-sentence results and baselines, short bullet lists, and one
compact owner scenario. Omit empty sections. Do not duplicate the master state
in the phase file. Future briefs may omit delivery-result detail that does not
yet exist. If a brief starts retelling the Product Prototype or Technical
Direction, or becomes a software specification, replace that prose with a
targeted link and keep only the phase boundary.

## Define the Development boundary precisely

An existing 0.6 root map may retain its proposed/current semantics until the
owner explicitly requests lifecycle migration. Ordinary map refinement does not
trigger that migration. In a newly created 0.7 root or evolution map, the phase
marked `ready_for_development` or `in_development` is the one
target named for a Development task. Future phase files are context, not a
combined backlog. Lifecycle and phase-state labels communicate facts; they do
not enforce a role, prove completion, or transition themselves. A Development
reader should use:

1. the Product Prototype for the consolidated baseline;
2. `PRODUCT-CHANGE.md` when the target is an evolution;
3. applicable Technical Direction as advisory constraints and mechanisms;
4. that delivery line's canonical Progression index for lifecycle, sequence,
   phase state, and target; and
5. only the explicitly targeted phase brief as scope.

One Development task targets one phase. A later phase may use a fresh task after
the owner selects it; no session depends on hidden conversation history. A
`planned` proposed next target is a Product Lead recommendation, not Development
scope. One
initial-product line or evolution owns one Progression. Parallel evolution maps
remain independent and never share an implicit next-target pointer or lifecycle.

Progression defines the product result and observable owner exercise. It does
not define software architecture, stack, provider, model, database, API,
schema, service topology, implementation tasks, estimates, milestones, or
software acceptance criteria. Development derives its architecture and
vertical specifications independently while preserving the product result and
material invariants.

Technical Direction is an input to judgment, not control flow. Link only the
sections relevant to a phase. Do not turn its candidates, studies, benchmarks,
open questions, or suggested proofs into prerequisites or phase order. Read an
optional study only when its `read_when` matches the targeted phase and its depth
can change a material decision.

## Operate the map without gate ceremony

The Product Lead proposes the complete map and next target. The owner selects or
adjusts the target; an earlier unambiguous instruction tied to it counts and needs
no duplicate confirmation. Return to the owner separately only for a genuinely
material product or map choice, not wholesale approval. Once a phase is selected and described as
`ready_for_development`, Development can be invoked for that phase. A flow executing
Development or deployment may record factual lifecycle, phase-state, and returned
result updates without redefining the product boundary. After delivery, the owner
exercises the integrated scenario and the Product Lead records only consequential
product learning. Select another planned phase only after an explicit owner
signal to continue. An unambiguous instruction already given is sufficient; do
not ask twice and never select a future phase silently.

Do not require a recommendation enum, proof receipt, scorecard, independent
review, or repeated approval ceremony at every phase transition. Use a fresh
Progression review only when proportionate to the consequence—for example a
materially incomplete map, a consequential resequencing, or a proposed change
to a fixed product boundary. The owner still decides material product choices;
the review is advice, not an automatic transition.

Ask the owner during shaping only when a choice changes the product promise or
fixed mandate, creates consequential spend or contract terms, affects sensitive
data, introduces difficult lock-in, or makes a material build-versus-buy
commitment. Routine sequencing refinement and reversible technical choices do
not need micro-approval.

The Product Lead may analyze results returned by Development, update product
meaning in phase briefs and the index, and route consequential learning to the
Product Prototype, Product Change, or applicable Technical Direction. A flow
performing Development or deployment may update factual lifecycle and phase
state. Neither may claim an unperformed result. Product shaping does not build or
run a POC, prototype, phase, pilot, rollout, or other Development work.

## Write for a cold AI reader

A reader with no conversation history should be able to determine:

- the complete ordered path through the root Product Prototype or one Product
  Change delta;
- what becomes usable and testable in every phase;
- for a new 0.7 root or evolution map, its delivery-line
  lifecycle, each phase's `planned`, `ready_for_development`, `in_development`,
  or `delivered` state, and its proposed or selected next target;
- for an existing 0.6 root map, its compatible proposed/current state unless the
  owner explicitly requested lifecycle migration;
- that future phases are concrete, revisable context;
- that one Development task targets one phase and sibling evolution maps are
  independent;
- which earlier behavior each phase preserves;
- which technical statements are invariants, owner decisions, or advisory
  recommendations; and
- what remains outside Product Progression and belongs to Development or future
  Evaluation.

Use Product Prototype semantic labels only when they prevent a consequential
misreading. Preserve concise rationale rather than a transcript. Git remains
the history. The contract is semantic, not a completeness questionnaire.
