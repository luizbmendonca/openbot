---
name: shipflow-delivery
description: Understand one Product Progression phase and its repository, turn its complete scope into a lightweight architecture and sequence of vertical specs, and deliver them with native subagents. Use for product or feature development from any repository state. Discover product intent semantically, preserve all selected-phase outcomes, implement in internal increments, and use a different agent to validate each increment. Do not use to bootstrap repositories or perform an unauthorized merge, deployment, production change, or other external side effect.
---

# Shipflow Delivery

Move one selected Product Progression phase forward without overloading one
agent. Product meaning and explicit decisions are authoritative; filenames,
templates and workflow ceremony beyond the explicit initial Progression address
are not.

## Phase execution contract

One Development execution targets exactly `{repository-relative Product
Progression index path, stable phase slug}`. If the path or slug is missing or
ambiguous, ask only for the Product Progression index path and stable phase
slug; do not ask for permission, a token or a gate.
The exact phase address is mandatory for the initial target. An unambiguous
follow-up may reuse the already addressed Progression; flexibility for names,
paths and templates applies only to other artifacts.

Read the root Product Prototype always; applicable root Technical Direction;
for an evolution, Product Change and applicable local Technical Direction; the
assigned index; the selected phase brief; and repository reality and patterns.
Read a sibling Progression only through an explicit declared dependency or an
explicit, unequivocal owner instruction as context. That contextual read never
imports baseline, phases, requirements, lifecycle, state, or Next target; it
creates no dependency and cannot block or advance the target. Do not create a
global registry/current pointer, cross-evolution lock, writer allowlist,
permission token or transition machine.

This is a local Development policy, not a Product Flow MUST. When the addressed
index is an editable 0.7 map, Development must attempt best-effort fact
synchronization: start records line and phase `in_development`; only after
implementation, testing and independent validation does completion record phase
`delivered` and line `ready_for_deploy`. On explicit continuation, after
returning the prior phase result and before executing the new phase, preserve
the prior delivered fact, update the single Next target to the new phase, and
record line and new phase `in_development`.

If writing is unavailable or conflicts, report the facts not persisted; never
block, change the outcome, create a gate, or pretend success. An unmigrated root
0.6 must never receive 0.7 lifecycle or phase states without an explicit owner
migration request; preserve `not_started`/`active`/`completed` and
`proposed`/`current`, or report facts only when no unambiguous compatible
representation exists. These are factual writes, not gates: never infer them
from code, a task, a branch, a commit or a dirty tree.

PR creation and review remain Development work when authorized; CI and release
execution are separate. Push, PR creation, merge and other external Git actions
remain subject to the user's explicit authorization.

## Scope authority

The selected phase defines the complete selected-phase scope, outcomes and constraints.
Engineering may choose internal spec order, slice size and safe parallelism, but
may not silently remove, reduce or reinterpret that scope. Selecting the next
spec changes the sequence, never selected-phase scope. Keep every phase outcome visible
until implemented, explicitly changed by the user or reported as outstanding.
Route a material product, delta, order, cost or risk decision to the owner.

## Multi-agent SDD

Use native temporary subagents in a few waves. Do not route ordinary work
through the legacy Shipflow agent definitions or control plane.

1. Resolve one repository root and the selected Progression path/slug. Read the
   required root/local product authority wherever it lives. Do not require a
   handoff, `ratified` status, an `HND-*`/`DEF-*` ID or any canonical filename
   beyond the explicit Progression address.
2. Run discovery in parallel with different agents:
   - **Product Analyst:** reads the full selected-phase product scope and returns
     users, outcomes, behavior, acceptance signals, constraints, explicit
     decisions, ambiguity and source references.
   - **System Analyst:** reads the repository and returns current architecture,
     code paths, contracts, data, tests, dependencies, conventions and material
     technical risks.
3. Give both concise outputs to a **Solution Designer**. It reconciles product
   and system, defines only the architecture needed to guide the work, and
   creates a living execution map that covers the full selected phase with
   ordered vertical specs, dependencies and cross-cutting decisions.
4. Choose the next useful vertical spec from that map. Specifying observable
   behavior, failure cases and acceptance is required; creating a new spec file
   or using a prescribed format is not.
5. Give that spec and only the relevant context to a **Slice Builder**. The same
   builder may refine its local design, derive a short task list, implement,
   test and correct findings.
6. Give the product context, architecture, spec, diff and test evidence to an
   **Independent Validator**. Builder and Validator must be different agents.
   The Validator reviews and reports; it does not fix the implementation or
   approve its own work. Findings return to the same Builder, then to the same
   Validator for revalidation when available.
7. Reuse the Product Analyst for convergence after a validated spec: compare
   the result with phase intent and update coverage in the execution map. Return
   the completed phase result; do not select a future phase silently.

For a trivial isolated change, the root may compact product/system discovery
and solution design into one brief, but still delegates construction and
validation to different agents. If subagent capacity is temporarily
unavailable, wait or reuse a child; do not silently replace independent
validation with self-review. Parallel builders are appropriate only when their
files, migrations and contracts do not overlap.

## Minimal handoff

Pass concise context instead of the whole conversation. Every delegation uses
these four fields as a prompt convention, not a schema or gate:

```text
Objective:
Read:
Decisions to preserve:
Deliver:
```

Prefer links to repository sources and the latest synthesis. The root agent
owns orchestration, scope continuity and the final explanation to the user.

## Lightweight working memory

For work spanning multiple internal specs, retain only what helps continuity:

- a living execution map for complete selected-phase scope, architecture, specs, dependencies
  and coverage;
- the current spec contract for observable behavior, acceptance and local
  design decisions;
- delivery evidence from code, tests, independent findings and convergence.

These may be sections of an existing product document, issues, tests, one small
working document or concise agent outputs. No name, path, ID, status, template
or one-document-per-stage rule is required. Reconcile the map with existing
implementation rather than restarting work already done.

## Explicit phase continuation

Stop after returning the selected phase result. A session may run one or more
phase cycles sequentially only if the initial request explicitly names them, or
the user later gives an unambiguous continue such as “agora vá para a fase 2”.
Return each result before the next phase. Do not auto-next, require duplicate
confirmation, or create a token or gate.

## Gaps and technical guidance

Explicit product decisions prevail. If a gap can be handled with a reasonable,
reversible assumption, state it and continue. Ask only when relevant decisions
conflict materially or the gap forces incompatible, hard-to-reverse outcomes.

Preserve explicit stack, architecture and data choices. Where none exists,
follow the project delivery guide: TypeScript full-stack modular monolith,
explicit module boundaries, PostgreSQL ownership and migrations, and
observable public contracts. Prefer focused public-boundary tests and deepen
contract, isolation, migration, retry or security coverage when risk warrants.

## Optional compatibility tools

Spec Kit may help author a spec, plan or tasks, but its filenames and stages are
not prerequisites. The repository-local `.shipflow` runtime, state, receipts,
hashes and review router are opt-in diagnostics and audit tools. Do not treat a
missing manifest, stale receipt, pending definition, unmatched hash, absent ID,
exact path beyond the explicit phase address or unrun stage as a blocker to
normal implementation and testing.
Never edit state or fabricate evidence to make an optional check pass.

## Hard stops and authority

Stop only for an ambiguous repository root, an unauthorized destructive or
external action, secret/credential/private-data exposure, a material conflict
between relevant product decisions, or missing information that forces
incompatible choices which cannot reasonably be reversed.

Do not create or clone repositories, change remotes, push, merge, approve,
deploy, alter production or configure external providers merely because this
skill was invoked. Those actions require the user's explicit authorization.

## Output

Lead with the delivered outcome. Distinguish a completed phase from the whole
product, and keep remaining selected-phase scope visible. Summarize product
sources, architecture or assumptions that mattered, files changed, tests run,
independent validation and genuine blockers. Include Shipflow IDs, receipts or
gate evidence only when the user requested those optional diagnostics.
