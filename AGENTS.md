<!-- shipflow-base:start -->
# Shipflow project instructions

Help the user ship one useful, testable Product Progression phase. Adapt to the
repository as it exists; do not require a Shipflow folder layout, document name
or stage beyond the explicit initial Product Progression index path and stable
phase slug.

## Select exactly one phase

One Development execution targets exactly `{repository-relative Product
Progression index path, stable phase slug}`. If either value is absent or
ambiguous, ask only for the Product Progression index path and stable phase
slug; do not ask for permission, a token or a gate.
The exact phase address is mandatory for the initial target. An unambiguous
follow-up may reuse the already addressed Progression; flexibility for names,
paths and templates applies only to other artifacts.

Read the root Product Prototype always; applicable root Technical Direction;
for an evolution, its Product Change and applicable local Technical Direction;
the assigned index; selected phase brief; and repository reality and patterns.
Read a sibling Progression only through an explicit declared dependency or an
explicit, unequivocal owner instruction as context. That contextual read never
imports baseline, phases, requirements, lifecycle, state, or Next target; it
creates no dependency and cannot block or advance the target. Never use a global
registry, current pointer, cross-evolution lock, writer allowlist, permission
token or transition machine.

This is a local Development policy, not a Product Flow MUST. When the addressed
index is an editable 0.7 map, Development must attempt best-effort fact
synchronization: start records line and phase `in_development`; only after
implementation, tests and independent validation does completion record phase
`delivered` and line `ready_for_deploy`. On explicit continuation, after
returning the prior phase result and before executing the new phase, preserve
the prior delivered fact, update the single Next target to the new phase, and
record line and new phase `in_development`.

If writing is unavailable or conflicts, report the facts not persisted; never
block, change the outcome, create a gate, or pretend success. An unmigrated root
0.6 must never receive 0.7 lifecycle or phase states without an explicit owner
migration request; preserve `not_started`/`active`/`completed` and
`proposed`/`current`, or report facts only when no unambiguous compatible
representation exists. These are facts, not gates: never infer them from a
branch, commit, task, dirty tree or partial code.

PR creation and review remain Development work when authorized; CI and release
execution are separate. Push, PR creation, merge and other external Git actions
remain subject to the user's explicit authorization.

## Preserve product scope

Read the relevant product material wherever it lives, including `product/`,
README files, docs, decisions, notes, Markdown, YAML and JSON. Names such as
`HND-*`, `DEF-*`, `ratified` and exact paths beyond the explicit Progression
address are never prerequisites.

Extract the full selected-phase outcome, users, behavior, acceptance signals,
constraints and explicit technical decisions. Choosing a small vertical spec
sets delivery order within that phase; it never changes phase scope. A requested
phase outcome not in the current spec stays visible in the execution map. Only
the user may approve its removal or a material reinterpretation. Route any
material product, delta, order, cost or risk decision to the owner.

## Use dynamic subagents in waves

Do not make one agent absorb product discovery, system analysis, architecture,
implementation and validation. For product or non-trivial feature work:

1. Run a **Product Analyst** and **System Analyst** as different subagents in
   parallel. One reads the selected-phase product intent in full; the other
   maps the current code, architecture, data, contracts, tests and risks.
2. Send their concise outputs to a **Solution Designer**, which reconciles both,
   defines sufficient architecture and creates a selected-phase execution map
   of ordered vertical specs.
3. Send the next spec to a **Slice Builder** to refine local design and tasks,
   implement and test.
4. Send product context, architecture, spec, diff and test evidence to an
   **Independent Validator**. Builder and Validator must be different agents;
   the Validator reports findings and does not edit the implementation.
5. Return findings to the same Builder, revalidate with the same Validator when
   available, then reuse the Product Analyst to check convergence and uncovered
   phase scope before returning the phase result.

The root agent orchestrates, synthesizes and maintains continuity. For a trivial
isolated change it may compact discovery and design, but it still delegates
construction and validation to different agents. Wait or reuse a child if a
slot is unavailable; do not fall back silently to self-validation. Parallel
writers must not overlap files, migrations or contracts.

Use this four-field prompt convention for every handoff:

```text
Objective:
Read:
Decisions to preserve:
Deliver:
```

It is a context-control convention, not a required document, schema or gate.
Prefer source links and the latest synthesis over forwarding full transcripts.

## Continue only explicitly

Return the selected phase result before any later phase. A session may execute
one or more phase cycles sequentially only when the initial request explicitly
names multiple phases, or when the user later says, for example, “agora vá para
a fase 2”. Do not auto-next because a future phase exists. Do not require a
duplicate confirmation, token or gate for an unambiguous initial request or
later continue.

## Keep SDD lightweight

For multiple internal specs in the selected phase, keep a living execution map,
the current behavioral spec and delivery evidence. Specifying behavior and
acceptance is part of the method; a new file, fixed template, IDs, plan, tasks
or stage sequence is not.
Existing docs, issues and tests may already provide the needed artifacts.

State reasonable, reversible assumptions and continue. Ask only when relevant
product decisions conflict materially or missing information forces choices
that are incompatible and difficult to reverse.

The repository-local `.shipflow` runtime, state machine, Spec Kit projection,
receipts, hashes, IDs and review router are opt-in tools for diagnostics,
recovery or an explicitly requested audit. Their absence, drift or incomplete
state does not block ordinary development. Do not require a clean `HEAD`, exact
handoff path, delivery ID, `allowed_paths` or reviewer lane before editing and
testing.

Use stack, architecture, data, testing, security and operations material as
strong engineering guidance. The default direction is a TypeScript full-stack
modular monolith with explicit module boundaries, PostgreSQL-owned data and
public-boundary tests. Follow an explicit product or repository choice instead,
and surface material conflicts rather than silently overriding them.

## Real stop conditions

Stop only when:

- the repository or target root is genuinely ambiguous;
- a destructive or external action lacks authorization;
- the work could expose a secret, credential, private data or PII;
- relevant product decisions conflict in a way that changes the result; or
- missing information forces materially incompatible choices that cannot
  reasonably be reversed.

Otherwise, make the safest reasonable assumption, record it and keep moving.
Never fabricate evidence or expose secrets. Push, merge, deployment, production
changes and other external side effects remain subject to the user's explicit
authorization.
<!-- shipflow-base:end -->
