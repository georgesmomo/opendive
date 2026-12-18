#!/usr/bin/env bash
# Usage: e2e/real-model/run-real.sh <calc|typing|ask> [model]   (snapshot binary, X11 sandbox, real Ollama)
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CASE="$1"
export MODEL="${2:-qwen3i-4t}"
export CASE
export E2E_ROOT="$ROOT"
export OPENDIVE_BIN="${OPENDIVE_BIN:-$HOME/.cache/opendive/realtest/opendive}"
export OUT="$ROOT/e2e/real-model/out/real-$CASE"
rm -rf "$OUT"; mkdir -p "$OUT"
timeout "${RUN_TIMEOUT:-1900}" "$ROOT/scripts/x11-sandbox.sh" bash "$ROOT/e2e/real-model/real-run.sh" 2>&1 | tee "$OUT/run.log"
