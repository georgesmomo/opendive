#!/usr/bin/env bash
# Usage: e2e/real-model/run-fast.sh <label> [ENV=val ...]   -> out in $RM_OUT (default e2e/real-model/out)
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LABEL="$1"; shift
OUTDIR="${RM_OUT:-$ROOT/e2e/real-model/out}"
mkdir -p "$OUTDIR"
cd "$ROOT/packages/core"
env "$@" OUT="$OUTDIR/$LABEL.jsonl" timeout 1500 npx tsx ../../e2e/real-model/fast-loop.ts > "$OUTDIR/$LABEL.txt" 2>&1
echo "exit $?" >> "$OUTDIR/$LABEL.txt"
