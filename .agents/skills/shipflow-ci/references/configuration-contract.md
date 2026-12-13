# Configuration contract

`configure_ci.py` takes these explicit inputs:

- target repository;
- verification command;
- repository-relative Dockerfile and build-context paths;
- container port;
- HTTP readiness path.

The target, Dockerfile and context must already exist locally. The command does
not run verification, build a container, create a Dockerfile, inspect Git state,
or contact a network service.

`verify_command` is an opaque Bash program, not a package-manager or stack
detection surface. It must be non-empty, trimmed, single-line, valid UTF-8,
free of C0/DEL controls, and no larger than 4096 UTF-8 bytes. Printable shell
metacharacters are preserved as supplied; the configurator does not parse,
rewrite, infer, or execute them. Prefer one stable repository entry point such
as `bash scripts/ci/verify.sh` instead of embedding product setup in JSON.
That repository-owned script must declare or activate the toolchain and package
manager, install exactly from the committed frozen lockfile, and run the real
product tests on a fresh executor.

Dockerfile, context, and verification-command text must round-trip through
UTF-8. Repository paths additionally reject NUL and every
ASCII control before any filesystem lookup. No Dockerfile or context path
component may be a symlink, even when it resolves back inside the repository.
The distributed workflow asset is
read only after every path component under the skill root is confirmed to be a
non-symlink directory or regular-file leaf.

The readiness path is a lexical, case-sensitive ASCII RFC3986 path. It starts
with exactly one `/` (with `/` itself representing root) and otherwise accepts
only unreserved characters, sub-delimiters, `:`, `@`, additional `/`
separators, and complete `%HH` triplets. Whitespace, controls, backslash, raw
Unicode, query/fragment delimiters, malformed percent escapes, and a leading
`//` are rejected. It is stored exactly as supplied; no decoding or path
normalization occurs.

The Shipflow source checkout that contains this exact running skill at
`ci-flow/.agents/skills/shipflow-ci`, and its `ci-flow/` package directory, are
always rejected before product input validation. That guard does not prevent
the source tool from previewing or configuring a different explicit product
target, and an installed product copy does not classify itself as source.

Preview is the default and leaves the complete target tree unchanged. `--apply`
may create only `.github/workflows/shipflow-ci.yml` and
`.shipflow/ci/config.json`. Identical files are unchanged. Any different,
non-regular or symlink destination is preserved; the two-file activation is not
partially written when a conflict exists.

The JSON config stores only the supplied build/readiness values and fixed names
of GitHub variables/secrets. It never stores their values. The non-secret
`NORTHFLANK_REGISTRY_CREDENTIAL_ID` variable identifies an existing saved
registry credential; its credential material remains provider-owned.
