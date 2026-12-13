# First digest spike runbook

This is the canonical distributed runbook for the first stateless Shipflow CI
spike in a product repository. It proves:

```text
integrated main SHA -> verified build -> exact GHCR digest -> existing
Northflank Sandbox deployment service -> HTTPS readiness 2xx
```

It does not create production, a database, Grafana, a Dockerfile, custom
domains, promotion, rollback automation, or provider infrastructure from the
workflow. Do not run it against the Shipflow source checkout.

Provider UIs, technical capabilities, permissions, and API behavior are mutable.
Immediately before every external mutation, reverify the relevant fact in the
official links below. Inspect and preview autonomously. Group coherent,
reversible setup mutations for one product/environment into one announced,
bounded batch and obtain one approval for that batch. Standing repository
authority in Luiz's personal single-owner context separately permits Codex to
create non-`main` branches, make local commits, perform normal non-force pushes
to those branches, and open or update pull requests without another approval.
Only Luiz may merge or push directly to `main`. Keep workflow dispatch or
re-run, direct deploy, purchase/subscription or cost-bearing resource changes,
destructive changes, and
secret creation or transfer as separate authority boundaries. Never place a
secret value in chat.

## Show this complete map once

| Scope | State to establish | Owner |
| --- | --- | --- |
| Global/account | Personal GitHub host authentication; Northflank account/team access; and reusable low-privilege GHCR-pull identity | Owner |
| Per product/environment | Repository Dockerfile/config/workflow; target-repository Actions, Packages, and Environment capability; GitHub `sandbox` Environment; Northflank Sandbox project/service, saved-credential access, scoped role, and deploy token | Owner with operator |
| Per release | Integrated `main` SHA, successful run, canonical digest, matching deployed image, readiness 2xx, and evidence URLs | Owner with workflow |

In the first product-repository response, show these names once with the map:

0. Confirm repository preconditions.
1. Establish the Northflank Sandbox account boundary.
2. Create one Sandbox project and choose its region.
3. Reuse or save project-authorized GHCR credential metadata.
4. Create the external-image deployment service.
5. Create the GitHub `sandbox` Environment.
6. Create the scoped Northflank token and complete `sandbox` configuration.
7. Preview, create locally, review, and integrate.
8. Observe the immutable release chain and validate GHCR pull.
9. Decide and close the credential lifecycle.

List only the names, not every procedure. The checkpoints are inventory for
inspection and resumption, not ten manual gates. Advance read-only work and
preview without asking. Collect compatible reversible setup items into one
batch. Give only the earliest unmet checkpoint's single owner action,
operational link, and observable success signal when a genuinely human residue
remains.

## Resume inventory

First run the installed `scripts/inspect_ci.py --target <repository>` and follow
its local gate. It writes nothing and always reports external state as
`not_inspected`; source or unknown context cannot advance to a live spike.
Then perform any remaining safe read-only inspection. Check local files and Git state;
GitHub Environment/secret/variable names, workflow run and package metadata;
and Northflank project/service IDs, role scope, current image/status, and
readiness. Never retrieve secret values. Do not redo a checkpoint whose result
is already observable. Reuse the observable personal GitHub account,
Northflank team, and compatible saved registry credential instead of creating
duplicates or asking the owner to restate them.

For `gh`, distinguish sandbox access from authentication. If an auth-status or
read call fails inside the sandbox, repeat the smallest read on the host with
execution approval. Host success is `sandbox_access_limited` and the existing
Keychain-backed session remains valid for the approved batch. Do not reinstall
`gh`, request `gh auth login`, or mint a PAT unless `gh` is missing or the host
check also fails. Do not create a local global profile; GitHub, Northflank, the
host credential store, and the product repository remain the sources of truth.

Use only `gh auth status` without token-display flags or a read-only `gh api`
request for diagnosis. Never execute `gh auth token`, `gh auth status
--show-token`, or `gh auth login --insecure-storage`: token-display commands can
leak the Keychain credential into output or logs, and insecure storage bypasses
the protected credential store.

If no GitHub remote owner/repository is observable, use the inspector's resolved
local target path and ask the owner to open the actual product repository. Do
not fabricate a GitHub link from the Shipflow source or a placeholder.

Keep these identities distinct:

- secret: `NORTHFLANK_API_TOKEN`;
- non-secret variables: `NORTHFLANK_PROJECT_ID`,
  `NORTHFLANK_SERVICE_ID`, `NORTHFLANK_REGISTRY_CREDENTIAL_ID`, and
  `NORTHFLANK_READINESS_URL`;
- release evidence: integrated SHA, `sha256:<64 lowercase hex>` digest, full
  `ghcr.io/...@sha256:<digest>` image path, run URL, service URL, and status.

Derive operational links from the current target rather than the Shipflow
source checkout. Substitute the observed `<owner>`, `<repo>`, and `<package>`
before presenting a link:

- Actions policy: `https://github.com/<owner>/<repo>/settings/actions`;
- Environment: `https://github.com/<owner>/<repo>/settings/environments`;
- workflow runs: `https://github.com/<owner>/<repo>/actions`;
- package view: `https://github.com/<owner>/<repo>/pkgs/container/<package>`;
- package access settings:
  `https://github.com/users/<owner>/packages/container/<package>/settings`;
- Northflank console: [app.northflank.com](https://app.northflank.com/).

Official documentation links are for revalidation. Each current owner action
must also provide the relevant operational link above and use its checkpoint's
`Done when` condition as the success signal.

## Setup batch

After discovery and preview, announce one setup batch for the current
product/environment. Show its exact targets, local and external changes,
reversibility, stop condition, and success checks. A single approval can cover:

- product verification and other listed local preflight commands;
- create-only local apply;
- the Sandbox project, deployment service, role, and per-product token setup;
- the GitHub `sandbox` Environment and non-secret variables;
- saved GHCR credential reuse/allowlist changes.

Under the standing repository authority, Codex may also create the non-`main`
branch, make local commits, perform normal non-force pushes, and open or update
the pull request autonomously after resolving the actual repository and branch.
Report those results and stop on conflict, divergence, failed checks, or scope
expansion; force pushes are not authorized.

Do not pause for each variable, Environment, or reversible provider resource.
Stop the rest of the batch on conflict, divergence, partial failure, or scope
expansion and report completed, failed, and untouched items. A secret transfer
may leave exactly one current owner action when no secure agent channel exists.
Purchase/subscription or cost-bearing resource changes, deletion/revocation,
workflow dispatch or re-run, and direct deployment are not part of an ordinary
setup batch and need consequence-specific approval. Secret creation or
transfer remains a human action in the protected provider interfaces. Merge or
direct push to `main` remains Luiz-only.

## Checkpoints

### 0. Confirm repository preconditions

The owner first confirms that the personal GitHub account and target repository
have the technical Actions, Packages, and Environment capability needed by this
lane. Source inspection
may identify a repository-owned Dockerfile, verification command, build
context, declared port, readiness path, lockfile, and candidate revision, but
these are candidate or declared values only. Presence is not behavioral
evidence: label build, test, container, port, readiness, and HTTP behavior as
`not verified`. Never infer that the Dockerfile builds, tests pass, the
container starts, the process listens, or readiness returns HTTP 2xx from file
presence or code reading. Such a claim requires explicit execution authority
for the exact command or run and its observed output. Otherwise checkpoint 8's
authorized workflow supplies the behavioral evidence. Do not generate a
Dockerfile, bake credentials into the image, or treat plausibility as proof.

Prefer the configured command `bash scripts/ci/verify.sh`. The committed script
must declare or activate the product toolchain and package manager, install
dependencies exactly from the frozen committed lockfile, and execute the real
test suite on a fresh `ubuntu-24.04` runner. Shipflow does not detect the stack
or assume setup left by another job. A listed local preflight may be run inside
the setup batch, but its success does not prove the hosted runner contract.
This host requirement does not choose or change the product Dockerfile's OCI
base image.

**Open:** the target repository's derived Actions policy link
`https://github.com/<owner>/<repo>/settings/actions`, then inspect its current
Actions page at `https://github.com/<owner>/<repo>/actions`.

**Done when:** the required GitHub Actions, Packages, and Environment capability
plus the Dockerfile path, build context, declared port, readiness path,
verification command, repository owner/name, and candidate SHA are observable;
every behavior without authorized
observed execution output is explicitly recorded as `not verified`.

### 1. Establish the Northflank Sandbox account boundary

First inspect and reuse the owner's existing Northflank account/team. Do not
create a duplicate team. Only if the account boundary or a required account
resource is blocked by the provider UI does the owner complete the provider's
interactive payment-method step. A payment method is a conditional provider
prerequisite, not a CI gate; any purchase, subscription change, or cost-bearing
resource still requires separate consequence-specific authorization. Reverify
the current provider capability immediately before that external action using
the official [Northflank documentation](https://northflank.com/docs/v1/application/billing/pricing-on-northflank).

**Open:** [the Northflank console](https://app.northflank.com/) for account or
resource creation; use its payment-method flow only if the UI blocks progress.

**Done when:** one intended Northflank account/team is observable and the owner
can reach its dashboard; no duplicate team or credential value is introduced.

### 2. Create one Sandbox project and choose its region

Within an approved setup batch, create the product's Sandbox project if an
appropriate one is not already observable and choose the closest acceptable
available region. The
official [project guide](https://northflank.com/docs/v1/application/getting-started/create-a-project)
states that the region cannot be changed after project creation, so a wrong
region means a new project/environment. Record the non-secret project ID.

**Open:** [the Northflank console](https://app.northflank.com/) and select the
current team before creating the project.

**Done when:** the project exists in the intended region and
`NORTHFLANK_PROJECT_ID` is known.

### 3. Reuse or save project-authorized GHCR credential metadata

First inspect the current Northflank team for a compatible saved GHCR
credential owned by the same personal account. Reuse it and add only the
current Sandbox project to its provider-supported project allowlist without
removing existing projects. Do not duplicate the credential merely because the
repository is new.

Only if no compatible credential exists, create one low-privilege pull
credential using a classic PAT with only `read:packages`, following the official
[GHCR authentication guide](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).
Do not add repository or write/delete package scopes. The private GHCR package
may not exist until the workflow publishes it for the first time, so do not
block credential setup on a pull that cannot yet be attempted. After publish,
confirm that the package grants the identity read access using GitHub's
[package access controls](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility).

Enter a new PAT only in the Northflank UI. Northflank saved registry credentials
are account/team-level resources, so authorize only the owner's intended
Sandbox projects as described in
[Save registry credentials](https://northflank.com/docs/v1/application/run/save-registry-credentials).
Do not send the PAT through chat or store it in the repository. Record only the
saved credential's non-secret Northflank ID.

**Open:** GitHub's [personal access token settings](https://github.com/settings/tokens),
the derived package-access settings link when the package exists, and
[the Northflank console](https://app.northflank.com/) for the saved credential.

**Done when:** one compatible credential metadata record is visible by name,
the current Sandbox project is authorized without disturbing existing intended
projects, and `NORTHFLANK_REGISTRY_CREDENTIAL_ID` is known. If the package does
not exist yet, GHCR pull validation is explicitly pending until checkpoint 8.

### 4. Create the external-image deployment service

Within the approved setup batch, create one deployment service in the Sandbox
project for an external image if it is absent. Northflank documents
external-image setup in
[Run an image from a container registry](https://northflank.com/docs/v1/application/run/run-an-image-from-a-container-registry)
and permits creating a deployment service before choosing an image in its
[API overview](https://northflank.com/docs/v1/api/use-the-api). Use one instance
for the spike and avoid any source integration or provider rebuild.

Configure the product's internal port as public HTTP according to
[Configure ports](https://northflank.com/docs/v1/application/network/configure-ports),
then configure an HTTP readiness check for the product-owned path according to
[Configure health checks](https://northflank.com/docs/v1/application/observe/configure-health-checks).
The adapter owns neither ports nor health checks and preserves the service's
instance count. Record the service ID and complete public HTTPS readiness URL.
Its URL path must be lexically identical to the repository readiness path:
same case, trailing slash, and `%HH` spelling, with explicit `/` for root. Do
not use a redirect or a bare host as an equivalent route. The workflow rejects
contradiction before its first provider request.

**Open:** [the Northflank console](https://app.northflank.com/), select the
observed Sandbox project, and open its deployment services.

**Done when:** the external-image deployment service has one instance, the
intended public port and readiness check, and
`NORTHFLANK_SERVICE_ID` plus `NORTHFLANK_READINESS_URL` are known, and the URL
path exactly equals the configured readiness path. A placeholder
need not be treated as spike evidence.

### 5. Create the GitHub `sandbox` Environment

Use the GitHub Actions, Packages, and Environment capability result from
checkpoint 0 and
reverify Environment behavior in
[Managing environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
If the `sandbox` Environment is unsupported, stop for an explicit technical
capability decision. Do not offer repository-level Actions secrets/variables as
an operational fallback unless the workflow and contract are deliberately
changed and tested first.

Within the approved setup batch, create the Environment named exactly
`sandbox` before creating a Northflank API token. For a new Environment, leave
its secrets and variables empty at this checkpoint so the token has an
existing destination. If it already exists, inspect names only and never clear
or overwrite existing configuration merely to recreate an empty state.

**Open:** the target repository's derived Environment link
`https://github.com/<owner>/<repo>/settings/environments`.

**Done when:** the `sandbox` Environment exists in the supported target
repository and is ready to receive configuration; a newly created boundary has
no secrets or variables yet.

### 6. Create the scoped Northflank token and complete `sandbox` configuration

Create a dedicated role with only the deployment-service read and update
permissions required by the adapter. Restrict the role to the Sandbox project
using Northflank's
[role-based access control](https://northflank.com/docs/v1/application/secure/use-role-based-access-control).
The API operations are documented by
[Get service](https://northflank.com/docs/v1/api/project/services/get-service)
and
[Patch deployment service](https://northflank.com/docs/v1/api/project/services/patch-deployment-service).

Create a separate token for this product and environment, attach only that
role, and choose a practical lifetime for the solo POC, following
[Grant API access](https://northflank.com/docs/v1/application/secure/grant-api-access).
Do not reuse one team-level token across unrelated projects. Verify effective
scope with provider metadata or a bounded negative access check; the official
[authentication-info endpoint](https://northflank.com/docs/v1/api/miscellaneous/auth/get-current-authentication-info)
can report the active identity and expiry, but reverify whether the UI/API
exposes the exact project restriction before relying on it.

Do not require a 24-hour expiry or frequent rotation as a condition for the
first spike. Record automated rotation, shorter lifetime, and narrower
administrative identity in the non-blocking hardening backlog when the current
provider controls or usage justify them.

Copy the token directly from Northflank into the already-existing `sandbox`
Environment as `NORTHFLANK_API_TOKEN`. Never paste it into chat, a shell
argument, source, or evidence. Then add the four non-secret variables from the
resume inventory and verify their names and values without reading the secret.

The workflow's job-scoped `GITHUB_TOKEN` publishes this repository's package;
it is not the PAT stored in Northflank. GitHub documents that token's lifecycle
and permissions in
[`GITHUB_TOKEN`](https://docs.github.com/en/actions/concepts/security/github_token)
and the GHCR publishing pattern in
[Publishing Docker images](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images).

**Open:** [the Northflank console](https://app.northflank.com/) for the role and
token, then the derived target Environment link
`https://github.com/<owner>/<repo>/settings/environments` for direct entry.

**Done when:** the role is project-restricted and read/update-only, the token
has an owner and expiry, the `sandbox` Environment visibly contains the secret
name `NORTHFLANK_API_TOKEN`, and its four non-secret variable values match the
recorded Northflank IDs/URL.

### 7. Preview, create locally, review, and integrate

Run `scripts/configure_ci.py` without `--apply` autonomously, inspect the JSON
plan, and resolve any preserved create-only conflict. The approved setup batch
may include `--apply`, which creates only `.github/workflows/shipflow-ci.yml`
and `.shipflow/ci/config.json`. Standing repository authority permits Codex to
create the non-`main` branch, make local commits, perform normal non-force
pushes, and open or update the pull request without another approval. Ensure
the installed `.agents/skills/shipflow-ci/**` runtime required by the checked-in
workflow is also tracked in the candidate change. Review may proceed normally;
only Luiz may perform the merge or a direct push to `main`.

Before merge, verify the integrated values, provider checkpoint names, workflow
permissions, verification entry point, committed lockfile, Dockerfile, port,
and readiness path. Merging an active workflow
into `main` is deployment authority: the first merge can publish and deploy,
and every later push to `main` can do so again. Luiz reviews that consequence
and performs the merge himself; Codex only observes the resulting state. A
manual dispatch is a separate deployment action and accepts only an integrated
40-character SHA. Every new manual dispatch runs build and publication again;
it is not a same-artifact retry.

**Open:** the target repository and its derived pull-request page
`https://github.com/<owner>/<repo>/pulls`; after authorized integration, use
`https://github.com/<owner>/<repo>/actions` for the resulting run.

**Done when:** the reviewed workflow/config are on `main` at a recorded SHA and
the authorized run exists. Do not merge merely to test configuration syntax.

### 8. Observe the immutable release chain and validate GHCR pull

Do not substitute `latest` or a mutable tag. Observe one run through distinct
verification, local smoke, publication, provider update, and readiness phases.
The go evidence is:

- exact integrated commit SHA and GitHub run URL;
- successful verification and local container smoke;
- canonical lowercase `sha256:<64 hex>` digest returned by GHCR;
- artifact status `verified`, plus publication/deployment attempt numbers and
  an honest origin of `published-this-attempt` or
  `reused-from-attempt-<number>`;
- deployed image exactly `ghcr.io/...@sha256:<same digest>`;
- Northflank status `COMPLETED` for that image;
- one identical readiness path in local smoke, deploy output, and public URL;
- direct public HTTPS readiness 2xx without a redirect and service view URL;
- Environment `sandbox` and overall result `success`.

**Open:** the derived target Actions link
`https://github.com/<owner>/<repo>/actions`, the derived package view and
personal package access settings links, and
[the Northflank console](https://app.northflank.com/) for the service status.

**Done when:** every item is observed and recorded without response bodies or
secret values. Distinguish failures; never mask them with a provider rebuild,
`latest`, or an unverified manual deployment.

If and only if the first provider update fails because the newly published
private package has not granted the saved identity pull access, correct only
the GitHub package access relationship. Then obtain separate authorization for
one deployment retry and use the original run's **Re-run failed jobs** control,
or `gh run rerun RUN_ID --failed`, at most once. This is the only supported
same-artifact retry. It keeps the same run ID, advances from attempt 1 to 2,
and must verify the carried SHA tag and digest in GHCR before Northflank runs.
Record the run URL plus both attempt numbers as one bounded access-validation
attempt.

GitHub's
[rerun documentation](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
supports retention of the original SHA/ref and selection of failed jobs plus
their dependents. Carryover of a prior successful job's outputs is an
empirically observed external assumption, not a documented guarantee. Accept
it only after this live run proves it; the workflow fails closed if the output
is missing or either registry reference resolves to a different root digest.

Do not use **Re-run all jobs**, a new **Run workflow**, or another dispatch and
call it reuse: those paths rebuild and publish again, even if the resulting
digest coincides. If attempt 2 fails, stop with no-go. Do not try a third
attempt, broaden PAT scopes, substitute `latest`, or rebuild in the provider.

### 9. Decide and close the credential lifecycle

Record go/no-go. No-go includes digest rejection/rewriting, inability to prove
the deployed image, need for broader-than-read-only GHCR pull access, unsuitable
port/readiness behavior, or a second provider build after one bounded
troubleshooting pass.

For **keep**, retain practical least privilege and confirm a healthy run.
Credential lifetime and automatic rotation improvements may remain
non-blocking hardening; they do not prevent keeping the solo POC lane. For **stop**,
first disable the workflow/deployment lane and confirm no run is
queued or executing; only then revoke the API token, GHCR PAT, and saved
registry credential. Always disable before revoke.

**Open:** the derived target Actions and Environment links plus
[the Northflank console](https://app.northflank.com/) to observe idleness and
perform only the separately authorized rotation, disablement, or revocation.

**Done when:** evidence, decision, any non-blocking hardening note, and the
resulting inert or kept state are observable.
