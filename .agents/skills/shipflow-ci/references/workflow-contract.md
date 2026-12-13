# Workflow contract

The workflow runs on a push to `main` or a manual 40-hex SHA. Manual input is
accepted only when Git proves it is an ancestor of the `main` observed by the
run. One Sandbox concurrency group prevents overlapping deployments.

The dependency chain is `resolve-source -> verify-source -> build-publish ->
deploy-sandbox -> summary`. Verification and publishing never share a working
tree. Each receives a fresh checkout of the resolved SHA, explicitly requests
checkout cleanup, verifies `HEAD` identity, and requires a clean tracked tree.
The verification job has read-only repository permission; only the distinct
build/publish job receives `packages: write`.

Both verification and build independently invoke the installed
`inspect_ci.py`; neither parses `.shipflow/ci/config.json` directly. Each job
accepts only the complete release-ready inspector envelope: schema/operation,
safe resolved target equal to `GITHUB_WORKSPACE`, product scope, complete
runtime, canonical workflow, valid config, present Dockerfile/context,
`external_state_required`, `not_inspected`, and zero writes. Build exports only
the validated Dockerfile, context, port, and readiness path to its local job
environment. That same inspector-validated readiness path is the build job's
only non-secret contract output and is passed unchanged to deploy; no third
inspection or independent path source exists.

The opaque verification command is never put in an Actions environment
variable, step output, artifact, or log by Shipflow. Inspector JSON is written
under `RUNNER_TEMP` with mode `0600`, removed by a trap, and read by Python;
Python replaces itself with `bash -euo pipefail -c <command>` using an argument
vector. There is no `eval`. The job fails if verification changes any tracked
file, preventing generated or reformatted source from silently becoming build
input. Untracked test output remains job-local and the build starts from a new
checkout.

The remaining ordered gates are container build, local HTTP readiness smoke,
GHCR push, canonical digest capture, GHCR artifact verification, Northflank
deployment, provider state confirmation, HTTPS readiness, and a GitHub
summary. The publisher validates `GITHUB_RUN_ATTEMPT` as a positive integer and
exports it with the digest and image path as `publication_attempt`.

The deploy job has `packages: read`, never package write access. Before any
Northflank step it logs into GHCR through stdin using the job-scoped
`GITHUB_TOKEN` and a fresh mode-`0700` `RUNNER_TEMP` Docker configuration,
unsets the token, and removes the temporary configuration on exit. The
standard-library `verify_ghcr.py` validates every identity and attempt before
running Docker. It asks `docker buildx imagetools inspect` first for the
canonical lowercase `sha-<source SHA>` tag and then for the exact digest
reference. The fixed `{{json .Manifest.Digest}}` formatter returns each
resolved root descriptor digest as one JSON string, and both strings must equal
the published canonical digest. Malformed, oversized, non-UTF-8, duplicate-key,
timed-out, missing, or disagreeing results fail before a provider credential or
identifier enters a step. Manifest output and Docker stderr are never printed.
Only `verified_image_path` reaches `northflank.py`.
The formatter follows Docker's documented Buildx
[imagetools inspect format context](https://docs.docker.com/reference/cli/docker/buildx/imagetools/inspect/#format-the-output---format);
offline compatibility tests use its JSON-string output, including the trailing
newline emitted by the CLI.

Smoke sends the lexical path unchanged and accepts only a direct 2xx response;
it disables curl glob and dot-segment rewriting and never follows redirects.
Before its first provider request, the adapter requires the public HTTPS URL's
lexical path to equal that exact path. Its own HTTPS probe likewise does not
follow redirects. The deploy result parser then requires both returned path and
URL to equal its inputs. The deploy job exports artifact status/origin,
publication and deployment attempts, verified digest/image, environment,
readiness path/URL, and deployment status. The summary consumes those artifact
outputs rather than deriving origin from its own attempt, and reports the run
ID and summary attempt separately. Overall success requires verified artifact
status as well as successful source, verification, build, deployment, and
`COMPLETED` status. After recording its evidence, the summary step exits
nonzero unless every gate succeeded, so a summary-only rerun with absent prior
outputs cannot turn the run green. Failure at any gate prevents the following
mutation.

## Same-artifact retry

The only supported same-artifact retry is GitHub's `Re-run failed jobs` on the
original run, or `gh run rerun RUN_ID --failed`. It is a separately authorized
deployment consequence. Attempt 1 publishes and deploys. If publication
succeeded but deploy failed, attempt 2 may receive the successful publisher's
outputs and is accepted only after the registry verification above; it reports
`reused-from-attempt-1`. If a publisher runs in attempt 2 instead, the result is
honestly `published-this-attempt`. A third deploy attempt against an attempt-1
publication fails before Docker or Northflank.

GitHub documents that a rerun retains the original triggering SHA/ref and that
failed-job reruns run failed jobs plus dependents in
[Re-running workflows and jobs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs).
The availability of a prior successful job's outputs to a dependent job in a
later attempt is an empirically observed external assumption, not a documented
guarantee. The workflow therefore fails closed when those values are absent or
invalid, and item 8's live acceptance must prove the carryover. `Re-run all
jobs`, a new `Run workflow`, or another dispatch invokes the publisher and is a
new build/publication even if content coincidence yields the same digest.

Only one failed-job retry belongs to the spike. If attempt 2 fails, output
carryover is absent, or either resolved root digest disagrees, declare no-go.
Do not broaden scopes, use `latest`, or ask the provider to rebuild. A durable
release manifest is deferred unless carryover proves unreliable or artifact
reconstruction more than 30 days after the original run becomes necessary.

Only `actions/checkout` is used and it is pinned to the full approved commit
`3d3c42e5aac5ba805825da76410c181273ba90b1`; persisted Git credentials are
disabled and cleanup is explicit for every checkout. GitHub repository access
remains `contents: read`; the one additional mutation capability is the
build/publish job's package permission.

The image tag is `sha-<source SHA>` and the deploy handoff is always
`ghcr.io/<owner>/<repository>@sha256:<digest>`. No mutable fallback is allowed.
