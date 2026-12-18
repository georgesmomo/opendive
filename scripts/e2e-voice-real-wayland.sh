#!/usr/bin/env bash
# Voice e2e through the REAL audio path (e2e/scenarios/13-voice-real-audio.sh) inside a private,
# headless GNOME Shell with Xwayland (scripts/wayland-sandbox.sh): the app runs through XWayland
# like on the user's GNOME desktop, screenshots and clicks go through Mutter (od-screen `capture`,
# od-input `act`). Same PipeWire rig, relay and cases as scripts/e2e-voice-real.sh:
#   flock -w 3000 /tmp/opendive-sandbox.lock <with-openai-key.sh> scripts/e2e-voice-real-wayland.sh [case]
# Build first: the debug app, and `cargo build -p od-input --example act -p od-screen --example capture
# -p od-a11y --example snapshot`.
# Artifacts: e2e/out/13-voice-real-wayland-<case>/
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export E2E_ROOT="$(cd "$HERE/.." && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"
[[ -n "${OPENAI_API_KEY:-}" ]] || { echo "OPENAI_API_KEY is not set" >&2; exit 2; }
export E2E_CASE="${1:-${E2E_CASE:-normal}}"
export E2E_WAYLAND=1
export OUT="$E2E_ROOT/e2e/out/13-voice-real-wayland-$E2E_CASE${E2E_OUT_SUFFIX:-}"
rm -rf "$OUT"
mkdir -p "$OUT"
OPENDIVE_WL_SANDBOX_X11=1 timeout "${E2E_TIMEOUT:-360}" "$HERE/wayland-sandbox.sh" bash "$E2E_ROOT/e2e/scenarios/13-voice-real-audio.sh" \
  >"$OUT/run.log" 2>"$OUT/sandbox.log"
rc=$?
cat "$OUT/run.log"
echo "artifacts: $OUT"
exit $rc
