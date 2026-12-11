#!/usr/bin/env bash
# Run against pristine, dependency-installed worktrees. All scenario data is synthetic.
set -eu
pilot_dir="$(cd "$(dirname "$0")" && pwd)"
tag="$(cd "${1:?pass the v0.1.11 worktree}" && pwd)"
snapshot="$(cd "${2:?pass the Apache SQLite worktree}" && pwd)"
test "$(git -C "$tag" rev-parse HEAD)" = e9cae2ac7c83936a6e7d22c820e9d7ec0726d880
test "$(git -C "$snapshot" rev-parse HEAD)" = a6fe240209e58ffe5a5fc749d61f306a7218c326
git -C "$tag" diff --quiet HEAD
git -C "$snapshot" diff --quiet HEAD
pilot_data="$(mktemp -d)"
export OPENBOT_BASELINE_DATA="$pilot_data"
export OPENBOT_BASELINE_TOOL="$pilot_dir/../operator-profile.ts"
tag_test="$(mktemp -d "$tag/src/backend/pilot.XXXXXX")"
snapshot_test="$(mktemp -d "$snapshot/src/backend/pilot.XXXXXX")"
trap 'rm -rf "$pilot_data" "$tag_test" "$snapshot_test"' EXIT
# Both revisions keep their protocol doubles in the original test module.
# Place the untouched module plus our cases one directory below its source.
prepare() {
  sed 's|from "\./|from "../|g' "$1/src/backend/agent-service.test.ts" > "$2/pilot.test.ts"
  cat "$pilot_dir/$3" >> "$2/pilot.test.ts"
}
prepare "$tag" "$tag_test" tag-cases.inc
prepare "$snapshot" "$snapshot_test" sqlite-cases.inc
(cd "$tag" && bun run test "${tag_test#"$tag"/}/pilot.test.ts" -t 'Pilot (B|D01 seed|D02)')
(cd "$snapshot" && bun run test "${snapshot_test#"$snapshot"/}/pilot.test.ts" -t 'Pilot D')
(cd "$tag" && bun run test "${tag_test#"$tag"/}/pilot.test.ts" -t 'Pilot D01 restore')
