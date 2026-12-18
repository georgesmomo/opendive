#!/usr/bin/env bash
# GNOME Wayland end-to-end test in a private headless gnome-shell (never touches the real
# desktop). Usage: crates/od-input/tests/wayland.sh [out-dir]   Exit 0 = pass.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
cd "$ROOT"
source scripts/dev-env.sh
cargo build -q -p od-input --example act -p od-screen --example capture
OUT="${1:-$(mktemp -d)}"
mkdir -p "$OUT"
set +e
scripts/wayland-sandbox.sh bash "$HERE/wl_inner.sh" "$CARGO_TARGET_DIR/debug/examples" "$OUT" >"$OUT/result.txt" 2>"$OUT/sandbox.log"
rc=$?
cat "$OUT/result.txt"
echo "artifacts: $OUT (before.png, after.png, act.log)"
exit $rc
