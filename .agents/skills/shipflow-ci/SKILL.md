---
name: shipflow-ci
description: "Operate the dormant Shipflow CI path for a personal single-owner product repository: inspect and preview autonomously, execute an announced setup batch after approval, and guide the first GitHub Actions to GHCR to Northflank Sandbox digest spike while keeping secrets and deployment consequences explicit."
---

# Shipflow CI

Operate the first CI path without treating Bootstrap installation as
activation or assuming a new session starts from zero.

The default context is one owner using one personal GitHub account and one
Northflank account/team across several product repositories. Reuse observable
account state and shared low-privilege GHCR pull credentials; keep the
Northflank deployment token specific to each product and environment. Do not
introduce an organisation, bot identity, multiuser governance, or a duplicated
local account profile unless the user explicitly changes that context.

## Read before acting

Always read [operator-contract.md](references/operator-contract.md) first. It
defines session sequencing, ownership, authority, secret handling, observable
resume state, and spike closure.

Then route to the relevant distributed reference:

- [inspection-contract.md](references/inspection-contract.md) for deterministic
  local context classification and resume state;
- [configuration-contract.md](references/configuration-contract.md) for local
  preview or create-only apply;
- [workflow-contract.md](references/workflow-contract.md) for GitHub execution
  and immutable digest evidence;
- [northflank-contract.md](references/northflank-contract.md) for the existing
  Northflank service adapter;
- [first-spike-runbook.md](references/first-spike-runbook.md) for first
  activation or a live Sandbox spike.

The Shipflow source checkout is authorship-only. Configure and operate only the
installed copy inside the intended product repository.

## Operate the session

Run `scripts/inspect_ci.py --target <repository>` before manual discovery or
configurator preview. It is read-only, emits canonical JSON, and classifies the
Shipflow source, a product, or an unknown directory without inspecting external
state. Follow its `next_local_gate`; never configure when it reports
`source_authorship_only` or `resolve_local_conflict`.

Treat `context.live_operations_allowed` only as source-versus-product scope
classification. A product may report true while its status still needs
attention. This field never proves readiness, grants mutation/deployment
authority, or permits skipping `next_local_gate`.

Then inspect any remaining observable repository and provider state before
prescribing work. In the first product-repository response, show the complete
global/account, per-product/environment, and per-release map plus the names of
checkpoints 0 through 9 once. Treat the checkpoints as resume inventory, not
ten approval gates. Continue read-only discovery and preview autonomously.
Group coherent, reversible setup work for one product/environment into one
bounded batch, announce its target, effects, items, reversibility, and success
signal, and ask once for authority to execute that batch. Give exactly one
current owner action only for a genuinely human residue, such as entering a
secret directly between provider UIs. On later turns, resume from evidence; do
not repeat the map/index unless scope changes.

Source inspection identifies only candidate or declared values. File presence
and code reading are not behavioral evidence: label build, test, container,
port, readiness-path, and HTTP behavior as `not verified`. Never claim that a
Dockerfile builds, tests pass, a container starts, a process listens, or an
endpoint returns HTTP 2xx from source alone. Behavioral evidence requires
explicit execution authority for the exact command or run plus its observed
output.

If inspection reports an unknown directory, or no GitHub remote owner and
repository can be independently observed, use the resolved local target path.
Do not fabricate a GitHub URL; make opening the actual product repository the
single current owner action.

Never request, accept, print, or preserve secret values in chat. Confirm only
secret names and presence. Reverify mutable GitHub and Northflank facts in the
official sources linked by the first-spike runbook immediately before a live
mutation.

For GitHub CLI authentication, prefer the existing persistent host credential
store. If `gh auth status` or an API read fails in the sandbox, verify the same
read outside the sandbox with execution approval. Success on the host means
`sandbox_access_limited`, not expired authentication: use the existing host
session for the authorized batch. Do not reinstall `gh`, request `gh auth
login`, or create a PAT for that failure. Ask for one login only if `gh` is
missing or host verification also fails.

Authentication diagnosis uses only `gh auth status` without token-display
flags or a read-only `gh api` request. Never execute `gh auth token`, `gh auth
status --show-token`, or `gh auth login --insecure-storage`: the first two can
expose the Keychain token in output or logs, and the last stores credentials
insecurely.

## Configure locally

Only after the inspection gate permits product readiness, run
`scripts/configure_ci.py` with the target repository, verification command,
Dockerfile path, build context, container port, and readiness path. The command
previews by default. Inspect its JSON result before using `--apply`.
The readiness path is one exact ASCII RFC3986 path: it begins with exactly one
slash, preserves case and percent-triplet spelling, and has no query or
fragment. Configure the public HTTPS URL with that same lexical path; a bare
host is not the root path `/`.

Prefer a repository-owned entry point such as `bash scripts/ci/verify.sh` for
the verification command. Confirm that the script declares the product
toolchain and package manager, performs a frozen install from the committed
lockfile, and runs real tests without depending on locally cached state. Do not
infer or rewrite commands by stack. A successful local preflight is useful but
does not prove execution on the fresh hosted runner; keep that behavior `not
verified` until the authorized workflow result is observed. This runner
contract does not constrain the product's Dockerfile or OCI base image.

Applying is create-only. Preserve either destination if it already differs;
never overwrite it. A repeated apply over identical files is unchanged.
Configuration is non-secret and must not contain tokens, passwords, registry
credentials, or provider credentials. Never generate a Dockerfile.
The configurator rejects this skill's Shipflow source checkout even when
product input validation would otherwise run.

## External boundary

The checked-in workflow may run only after the relevant SHA is on `main`. It
builds once, publishes to GHCR, and deploys the exact resulting digest to the
Northflank Sandbox adapter. Never substitute `latest`, a mutable image tag, or
a provider rebuild.

The only same-artifact recovery path is `Re-run failed jobs` on the original
GitHub run, or the equivalent `gh run rerun RUN_ID --failed`, after separate
authorization for the renewed deployment consequence. The deploy job verifies
both the original SHA tag and exact digest in GHCR before contacting
Northflank. A new workflow dispatch or `Re-run all jobs` runs the publisher
again and is a new build/publication attempt even when the registry happens to
return the same digest. Permit only the immediately following failed-job
attempt; missing carried outputs, digest disagreement, or another failure
stops the spike rather than widening scopes or changing artifact identity.

The build inspector supplies the one readiness path used by local smoke and
deployment. Both local and public probes accept only a direct 2xx response;
redirects are never followed. The adapter compares the HTTPS URL path with the
inspected path before any provider request and reports both values as release
evidence.

Read-only inspection and preview need no approval. In Luiz's current
single-owner personal-repository context, standing repository authority lets
Codex autonomously create a non-`main` branch, make local commits, perform
normal non-force pushes to that branch, and open or update pull requests
without asking for another approval. Confirm the observed repository and branch
before acting, report the resulting commit and pull request, and stop on
conflict, divergence, failed checks, or scope expansion.

That standing repository authority does not permit force pushes. Only Luiz may
merge or push directly to `main`. It is also separate from authority for
workflow dispatch, re-run, direct deployment, destructive
deletion/disablement/revocation, the commercial authority boundary defined in
the operator contract, and creating, transferring, or handling secret values.
Secrets remain in protected provider interfaces and never pass through chat or
source.

For other coherent setup mutations, announce one bounded batch and obtain one
explicit approval before executing it. The batch may include local apply,
reversible GitHub Environment/non-secret configuration, and reversible
Northflank setup. Stop on conflict, divergence, partial failure, or scope
expansion and report the observed partial state. Never expose a secret while
automating the batch.

Merging an active workflow into `main` or pushing a later commit directly to
`main` is deployment authority, and only Luiz performs it. Dispatching the
workflow, re-running a failed deploy, or directly updating the provider also
creates a deployment consequence and requires a new, consequence-specific
approval before Codex executes it. Sandbox is for dev/demo and carries no
production claim.

At spike close, record go/no-go. If keeping the lane, retain practical
least-privilege credentials and record tighter lifetime/rotation as
non-blocking hardening when it is not already justified. Do not impose a
24-hour credential or frequent rotation gate on the solo POC. If stopping,
disable the lane and confirm no run is queued or executing before revoking
credentials.

## Report

Report the observed checkpoint, autonomous inspection/preview results, proposed
or completed batch, any exactly one current owner action, created/unchanged/
preserved paths, required non-secret variables and secret names, deferred live
checks, and remaining consequential authority. A preserved conflict is not
permission to replace user content.
