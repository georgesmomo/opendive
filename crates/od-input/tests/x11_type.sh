#!/usr/bin/env bash
# Sandbox integration test for X11 typing: builds the `act` example and runs x11_type_inner.sh
# inside scripts/x11-sandbox.sh. Exit 0 = the 200-char mixed string, ctrl+a and Enter arrived intact.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/dev-env.sh"
cargo build -q -p od-input --example act
OUT="${1:-$(mktemp -d)}"
exec "$ROOT/scripts/x11-sandbox.sh" bash "$HERE/x11_type_inner.sh" "$CARGO_TARGET_DIR/debug/examples/act" "$OUT"
