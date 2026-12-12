#!/usr/bin/env bash
# Start the installed executable as an ordinary desktop user under X11 or Xvfb.
set -euo pipefail
executable="${1:?pass the Linux desktop executable}"
profile="$(mktemp -d)"
export OPENBOT_CODEX_PATH="$profile/no-codex" OPENBOT_CLAUDE_PATH="$profile/no-claude"
"$executable" --user-data-dir="$profile" >"$profile/launch.log" 2>&1 &
child=$!
cleanup() {
  kill -TERM "$child" 2>/dev/null || true
  wait "$child" 2>/dev/null || true
  rm -rf "$profile"
}
trap cleanup EXIT
for ((i=0; i<100; i++)); do
  kill -0 "$child" || { cat "$profile/launch.log"; exit 1; }
  if [[ -s "$profile/bots.json" && -s "$profile/research.sqlite" ]] && xwininfo -root -tree | grep -F 'OpenBot' >/dev/null; then
    echo 'Verified isolated profile, research database and visible OpenBot window.'
    exit 0
  fi
  sleep 0.2
done
cat "$profile/launch.log"
exit 1
