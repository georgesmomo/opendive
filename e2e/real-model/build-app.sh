#!/usr/bin/env bash
# Rebuild the debug app (front-end embedded) and snapshot it for the real-model runs.
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
source scripts/dev-env.sh
npm run tauri -w @opendive/desktop -- build --debug --no-bundle
mkdir -p "$HOME/.cache/opendive/realtest"
cp "$CARGO_TARGET_DIR/debug/opendive" "$HOME/.cache/opendive/realtest/opendive"
echo BUILD-DONE
