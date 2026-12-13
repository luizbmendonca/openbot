# Operator contract

This contract governs an installed `shipflow-ci` skill in a product repository.
The Shipflow source checkout is an authorship and validation surface only: do
not configure it, activate its workflow asset, or use it as a deployment
target.

## Personal operating context

Assume one human owner, one personal GitHub account, one Northflank
account/team, and several personal product repositories. Reuse the existing
account, team, provider session, and compatible saved GHCR pull credential when
they are observable. Do not create duplicates or propose an organisation, bot
account, multiuser governance, or a local global profile unless the user
explicitly changes the context. Keep deployment authorization isolated with a
Northflank token per product and environment.

For Luiz's current personal repositories, standing repository authority lets
Codex create non-`main` branches, make local commits, perform normal non-force
pushes to those branches, and open or update pull requests autonomously. This
standing authority does not include force pushes, merge, or direct push to
`main`, and it does not grant any provider, deployment, commercial,
destructive, or secret-handling authority.

## Route the session

Always read this contract first. Then read only the contract needed for the
current work:

- [configuration-contract.md](configuration-contract.md) for local preview and
  create-only apply;
- [inspection-contract.md](inspection-contract.md) for the deterministic local
  preflight and gate schema;
- [workflow-contract.md](workflow-contract.md) for GitHub execution and digest
  evidence;
- [northflank-contract.md](northflank-contract.md) for the existing-service
  adapter;
- [first-spike-runbook.md](first-spike-runbook.md) for first activation or a
  live Sandbox spike.

At session start, inspect observable state before prescribing work. In the
first product-repository response, show the complete map once and include the
names of checkpoints 0 through 9 from the first-spike runbook, split into:

| Scope | Owner and durable state |
| --- | --- |
| Global/account | The owner: persistent GitHub host authentication; Northflank account/team access; and the reusable low-privilege GHCR pull identity. |
| Per product/environment | The owner with the operator: repository files; target-repository Actions, Packages, and Environment capability; GitHub `sandbox` configuration; Northflank project/service, saved-credential access, role, and deploy token. |
| Per release | The owner with the workflow: integrated `main` SHA, workflow run, immutable digest, deployed image, readiness, and evidence. |

List only the checkpoint names at this stage; do not expand all ten procedures.
They are an inventory and resume model, not ten gates or ten approval prompts.
Continue read-only discovery and preview autonomously. When setup work is
ready, propose one bounded batch as described under Authority boundaries.
Present exactly one current owner action only when something genuinely requires
the human, normally interactive account access or transferring a secret
directly between secure provider UIs. Include one operational link derived from
the current target and its observable success signal. Substitute the actual
target owner/repository/package identifiers; never hardcode a Shipflow source
repository. Repeat the complete map/index only if scope changes or the user
asks.

## Resume from evidence

Never assume a fresh run. First execute the installed read-only
`scripts/inspect_ci.py --target <repository>` and use its canonical
`next_local_gate`. It performs no external inspection and cannot prove GitHub,
GHCR, or Northflank state. Then inspect, as available:

The inspector's `context.live_operations_allowed` is only a classification of
whether the target belongs to product scope. It can be true for dormant,
incomplete, or conflicting products. Never treat it as readiness, mutation or
deployment authority, or permission to skip the reported `next_local_gate`.

1. repository files, Git status, current branch, and the relationship between
   the candidate SHA and `main`;
2. local configurator preview output and create-only conflicts;
3. GitHub Environment/secret/variable **names**, workflow runs, package name,
   and published digest;
4. Northflank project/service identifiers, effective role metadata, current
   image, deployment status, and readiness URL response.

Do not inspect, request, print, or preserve secret values. Select the earliest
unmet observable conditions for the next preview, setup batch, or human
residue. A name, identifier, status, URL, SHA, or digest may be reported when it
is not itself a credential. Reuse compatible observed account/team resources;
do not ask again for values the provider can report.

When the local context is `unknown`, or a GitHub remote owner/repository is not
independently observed, use the resolved local target path and ask the owner to
open the actual product repository. Never fabricate a GitHub URL merely to fit
the runbook template.

## Behavioral evidence

Source inspection identifies candidate or declared values only. Presence is
not behavioral evidence, and reading a Dockerfile, test, application, workflow,
port declaration, or health handler must remain `not verified`. Never state
that a build or test succeeds, a container starts, a process listens on a port,
readiness works, or an endpoint returns HTTP 2xx unless the exact command or run
had explicit execution authority and its output was observed. A prior
authorized run can count only when its actual output/status is observable;
source plausibility cannot substitute for execution evidence.

Treat readiness as one lexical identity, not two similar settings. The
repository path must use the strict ASCII RFC3986 grammar and the complete
public HTTPS URL must contain exactly that path, including case, trailing slash,
and `%HH` spelling. Explicit root is `/`; a bare host is not equivalent. The
workflow fails a mismatch before provider mutation and neither readiness probe
follows redirects, so only a direct 2xx is evidence.

For the hosted proof, prefer `bash scripts/ci/verify.sh` as the configured
entry point. The product owns that script and must make a clean executor
self-sufficient: declare or activate its toolchain and package manager, install
from the committed frozen lockfile, and run real tests. Do not infer the stack
or replace this contract with a package-manager shortcut. A separately
authorized local preflight can expose mistakes early, but local success is not
hosted-runner evidence. The GitHub runner host and the product OCI base remain
independent choices.

## Persistent GitHub CLI authentication

`gh` normally uses the host operating system's persistent credential store. A
failure from `gh auth status` or a read-only `gh api` call inside the Codex
sandbox does not by itself mean OAuth expired. With execution approval, repeat
the smallest read outside the sandbox:

- host success means `sandbox_access_limited`; use that existing host session
  for an authorized batch;
- host failure means authentication is genuinely unavailable; request one
  interactive `gh auth login` only then;
- missing `gh` may justify installation, but a sandbox-only failure does not.

Codex approval to run a command outside the sandbox and GitHub authentication
are different controls. A bounded host-execution approval can cover a setup
batch without repeating OAuth. Do not create a PAT merely to work around
sandbox isolation, and never copy host credentials into a repository or local
Shipflow profile.

Authentication diagnosis uses only `gh auth status` without token-display
flags or a read-only `gh api` request. Never execute `gh auth token`, `gh auth
status --show-token`, or `gh auth login --insecure-storage`. Token-display
commands can expose the Keychain credential in command output or logs, while
insecure storage writes it outside the protected credential store.

## Authority boundaries

Read-only discovery, inspection, provider-state reads, and local preview proceed
without approval. Checkpoints are observable state, not approval boundaries.

Standing repository authority in this personal single-owner context permits
Codex to create a non-`main` branch, make local commits, perform normal
non-force pushes to that branch, and open or update pull requests without
asking for another approval. First resolve the actual repository, target, and
branch; never infer them from the Shipflow source template. Report the created
branch, commit, push, and pull request, and stop on conflict, divergence,
failed checks, or scope expansion. Force pushes are never included. Only Luiz
may merge or push directly to `main`.

For coherent reversible work in one product/environment, announce one setup
batch containing:

- the exact account, repository, project, service, and environment targets;
- each local and external change;
- expected effects and what will remain untouched;
- reversibility and the stop condition;
- the observable success checks.

One explicit approval authorizes every listed item in that bounded batch. It
may include verification commands, local `--apply`, GitHub Environment and
non-secret variable configuration, reversible Northflank resource/configuration
work. Execute and verify the batch without asking for approval per click,
variable, or reversible resource. Repository branch, commit, normal push, and
pull-request work may proceed under the standing authority above and does not
need to be added to the approval request. Stop the remaining items on conflict,
unexpected divergence, partial failure, or required scope expansion; report
completed, failed, and untouched items before proposing recovery.

The setup batch is a separate external mutation from consequential operations.
Require a new, consequence-specific approval for:

- workflow dispatch, workflow re-run, or a direct provider deployment request;
- destructive deletion, disablement, or revocation.

Never purchase, change a subscription, or create a cost-bearing resource
without separate, consequence-specific authorization. This is an authority
boundary, not a CI prerequisite or readiness check.

Merge or direct push to `main` remains Luiz-only. Secret creation and transfer
also remains a separate human action in the protected provider interfaces;
Codex never requests, accepts, retrieves, or handles the secret value.

Merging an active workflow into `main` or pushing a later commit directly to
`main` is deployment authority and only Luiz performs it. Dispatching the
workflow, re-running a failed deploy, or directly updating the Northflank image
also creates a deployment consequence and requires a new, consequence-specific
approval before Codex executes it.

An approval covers only its announced batch or consequence. It never silently
absorbs a later merge, workflow run, deployment, deletion, or expanded target.

## Retry one immutable artifact honestly

When the first provider pull fails only because package access is incomplete,
correct that access relationship and request separate authority for one retry.
Use only the original run's `Re-run failed jobs` control or
`gh run rerun RUN_ID --failed`. This preserves one run ID while moving from
attempt 1 to attempt 2, and the workflow must report whether the deploy reused
the attempt-1 publication or published in the current attempt.

Do not describe `Re-run all jobs`, a new `Run workflow`, or another manual
dispatch as artifact reuse: each executes build/publication again even when
the resulting digest happens to match. GitHub documents SHA/ref retention and
failed-job/dependent selection for reruns, but does not promise the prior
successful job-output carryover on which the one retry depends. The workflow
verifies the SHA tag and digest in GHCR and fails closed when carryover is
missing or disagrees. Item 8 must observe this assumption live. If attempt 2
fails, stop with no-go; do not try a third attempt, broaden registry scopes,
use `latest`, or enable a provider build.

## Secrets

Never ask for or accept a token, PAT, password, or registry credential value in
chat, command arguments, repository files, logs, or evidence. Direct the human
owner to the official provider UI and confirm only that the expected secret
name exists. Treat a credential pasted into chat as exposed and instruct its
owner to rotate or revoke it outside chat.

Use least privilege and isolate trust boundaries. Account/team-scoped
GHCR pull credentials may be reused across the owner's trusted personal
projects when the provider exposes a project allowlist; add only the current
project without removing existing access. Never duplicate a compatible saved
credential merely because this is a new repository. Use a dedicated
Northflank deployment token per product and environment because its permissions
differ. A short lifetime or frequent rotation may be future hardening, but is
not a gate for the solo POC. Release identity is a SHA and digest, not another
long-lived credential.

Provider rules and capabilities change. Immediately before a live mutation,
reverify the mutable fact in the official GitHub or Northflank documentation
linked from the [first-spike runbook](first-spike-runbook.md).

## Close the spike safely

Record a go/no-go decision and choose one credential lifecycle explicitly:

- **Keep:** preserve the evidence, retain practical least privilege, and
  confirm a healthy run without exposing values. Record tighter expiry,
  automatic rotation, or narrower administrative identity as non-blocking
  hardening when useful; do not force credential churn merely to close the POC.
- **Stop:** disable the workflow trigger or otherwise make the deployment lane
  inert, confirm no run is queued or executing, and only then revoke the
  Northflank API token, GHCR PAT, and saved registry credential. Disable before
  revoke so a race does not turn credential cleanup into an unexplained run
  failure.

Report the observed checkpoint, autonomous read/preview evidence, batch plan or
result, any exactly one current owner action, local paths created/unchanged/
preserved, non-secret identifiers, deferred live checks, and the consequential
authority still required.
