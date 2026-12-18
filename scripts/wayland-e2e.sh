#!/usr/bin/env bash
# GNOME Wayland end-to-end: runs e2e/wayland/<scenario>.sh (default: task) with the real app inside
# a private headless gnome-shell WITH Xwayland (OPENDIVE_WL_SANDBOX_X11=1), like a real GNOME
# session: OpenDive runs through XWayland, the target app is native Wayland, capture/input go
# through the GNOME (Mutter) backend. Never touches the real desktop.
#
#   scripts/wayland-e2e.sh [scenario]        artifacts in e2e/out/wayland-<scenario>/
# Build first: npm run tauri -w @opendive/desktop -- build --debug --no-bundle
#              cargo build -p od-input --example act -p od-screen --example capture
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export E2E_ROOT="$(cd "$HERE/.." && pwd)"
NAME="${1:-task}"
export OUT="$E2E_ROOT/e2e/out/wayland-$NAME"
rm -rf "$OUT"; mkdir -p "$OUT"
OPENDIVE_WL_SANDBOX_X11=1 timeout "${E2E_TIMEOUT:-300}" "$HERE/wayland-sandbox.sh" bash "$E2E_ROOT/e2e/wayland/$NAME.sh" \
  >"$OUT/run.log" 2>"$OUT/sandbox.log"
rc=$?
cat "$OUT/run.log"
echo "artifacts: $OUT"
exit $rc
