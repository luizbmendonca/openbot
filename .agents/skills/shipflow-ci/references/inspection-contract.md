# Inspection contract

`inspect_ci.py` is the first local preflight for an installed Shipflow CI
runtime. It reconstructs observable activation state without assuming that a
new session starts from zero.

## Boundary

Call it with an explicit target:

```bash
python3 -I -B .agents/skills/shipflow-ci/scripts/inspect_ci.py \
  --target /absolute/path/to/product
```

The inspector uses only Python's standard library and reads only local
filesystem metadata plus the two activation files when they are safe regular
files. It never invokes a subprocess, reads environment variables or secret
values, contacts a network, mutates Git, runs verification, builds or starts a
container, or writes any file. `external_state` is always `not_inspected` and
`writes_performed` is always `0`.

The target must be an existing non-symlink directory. A root symlink, missing
root, or non-directory returns the same sanitized schema with unsafe states and
exit code 2. A target path that cannot round-trip through UTF-8 is reported as
`<non-utf8-target>` rather than echoed. Descendant symlinks, non-directory ancestors, non-regular leaves,
and unreadable paths are reported as `unsafe`; they are never followed.

## Canonical result

The command emits UTF-8 JSON with sorted keys, two-space indentation, one final
newline, and `schema_version: "1.0"`. Its stable fields are:

- `operation`: `shipflow.inspect-ci`;
- `status`: `ok` only when the source boundary or a complete local activation
  is coherent; `attention` while a target, runtime, product prerequisite, or
  conflict still needs work;
- resolved `target` and `target_state` (`safe|unsafe`);
- `context.kind`: `shipflow_source|product|unknown`, plus
  `context.live_operations_allowed`, a scope classification that is true only
  for `product` and is independent of readiness or authority;
- `runtime`: relative path, boolean presence, and
  `state` (`absent|present|unsafe`);
- `workflow`: fixed relative path and
  `state` (`absent|canonical|different|unsafe`);
- `config`: fixed relative path and
  `state` (`absent|valid|invalid|unsafe`);
- `product_contract`: `null` unless the config is strictly valid; otherwise it
  exposes only the validated verification command, Dockerfile and context paths
  with their local states, port, and readiness path;
- `next_local_gate` from the precedence below;
- `external_state: "not_inspected"` and `writes_performed: 0`.

The actual Shipflow checkout containing the running skill at
`ci-flow/.agents/skills/shipflow-ci`, as well as that checkout's `ci-flow/`
package directory, is `shipflow_source`. A different target is
`product` only when it has an observable safe product marker (`.git`,
`Dockerfile`, or `.shipflow/base-files.json`) or activation/runtime path. An
empty or unidentifiable target is `unknown`; do not turn an explicit path into
a product by narrative inference.

## State rules

The workflow is `canonical` only when it is a readable regular file, every path
component is non-symlink, and its bytes equal the distributed workflow asset.
A safe regular mismatch is `different`; an unsafe filesystem shape is
`unsafe`.

Runtime is `present` only when the runtime directory and these sentinels are
safe regular files: `SKILL.md`, `agents/openai.yaml`, all four scripts, the
project-template workflow asset, and the operator, inspection, configuration,
workflow, Northflank, and first-spike references. A missing
directory or any missing sentinel is `absent`; a symlink, non-regular leaf, or
unsafe ancestor is `unsafe`. A partial runtime footprint still identifies a
product target, so it advances to `install_runtime` rather than becoming an
unknown directory. Sentinel bytes are not compared because managed runtime
guidance may be legitimately user-owned.

The config is `valid` only when it is UTF-8 JSON with the exact generated shape
and fixed schema, kind, environment, registry, and provider names. It must have
a nonblank, trimmed, single-line, control-free UTF-8 verification command of at
most 4096 UTF-8 bytes; safe repository-relative
UTF-8 POSIX Dockerfile and context paths without ASCII controls; an integer (not boolean) port from 1 through
65535; and one lexical ASCII RFC3986 readiness path beginning with exactly one
slash. Root is explicit `/`; only unreserved characters, sub-delimiters, `:`,
`@`, `/`, and complete `%HH` triplets are accepted. Case and percent spelling
are preserved without decoding or normalization. Missing or extra keys, changed fixed names, malformed
JSON, duplicate keys, non-standard numeric constants, unsafe values, and
non-object JSON are `invalid`. Never emit config
contents, parser errors, or rejected values when invalid. The inspector treats
the verification command as opaque text: it does not detect a stack, package
manager, toolchain, lockfile, or shell syntax.

A valid config also inspects its referenced Dockerfile and build context
without following symlinks. Their state is `present|absent|unsafe`; these
artifact states affect the next gate but do not change config validity.

`product_contract` is syntactic and filesystem evidence only. A path state of
`present` means a safe regular file or directory was observed; presence is not
behavioral evidence. Its command, port, and readiness path are candidate or
declared values and remain `not verified`. The inspector never runs tests,
builds or starts a container, probes a port, or requests HTTP, so its result
cannot prove that tests pass, an image builds, a process listens, readiness
works, or an endpoint returns HTTP 2xx. Those claims require explicit execution
authority and observed command or run output.

## `next_local_gate` precedence

Use the first matching rule:

1. `shipflow_source` -> `source_authorship_only`;
2. an unsafe target root -> `resolve_local_conflict`;
3. `unknown` -> `select_product_target`;
4. product with unsafe runtime -> `resolve_local_conflict`;
5. product with absent runtime -> `install_runtime`;
6. product with workflow and config both absent -> `product_readiness`;
7. any other noncanonical, invalid, unsafe, or partial activation pair ->
   `resolve_local_conflict`;
8. canonical workflow plus valid config whose Dockerfile/context is absent or
   unsafe -> `product_readiness`;
9. canonical workflow plus valid config and present product artifacts ->
   `external_state_required`.

The last gate means only that local activation is coherent. It never asserts
that GitHub, GHCR, Northflank, credentials, a workflow run, or a deployment
exists.

## Operator use

`status` is `ok` exactly for `source_authorship_only` and
`external_state_required`; all other gates use `attention`. Even `ok` never
claims that external state is ready or that a deploy happened.

`context.live_operations_allowed` is classification and scope eligibility
only. A dormant, incomplete, or conflicting product can report `true` together
with `status: attention`; the operator must still follow `next_local_gate`.
This boolean is never a readiness signal, mutation authority, deployment
authority, or permission to skip a gate, and it proves no external state.

Run inspection before manual local discovery and before configurator preview.
Use its resolved target and earliest local gate as evidence. When context is
`unknown`, or no GitHub remote/owner is independently observed, do not fabricate
or hardcode a GitHub URL. Use the observed local target path as the operational
target and make opening the real product repository the single owner action.
