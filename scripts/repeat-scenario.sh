#!/usr/bin/env bash
# Run one X11 e2e scenario N times, keeping every run (failures are often the interesting ones).
#   scripts/repeat-scenario.sh 04 5        → ~/.cache/opendive/repeat/<stamp>-04/<i>/ + summary.txt
# Takes the shared sandbox lock for each run. Extra env (OPENDIVE_DEBUG_INPUT=1 OPENDIVE_SANDBOX=1
# OPENDIVE_LOG=debug) is passed through to the app.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
S="${1:?scenario number}"; N="${2:-5}"
KEEP="$HOME/.cache/opendive/repeat/$(date +%Y%m%d-%H%M%S)-$S"
mkdir -p "$KEEP"
for ((i = 1; i <= N; i++)); do
  flock -w 6000 /tmp/opendive-sandbox.lock "$HERE/e2e.sh" "$S" >"$KEEP/run-$i.log" 2>&1
  d="$(ls -d "$ROOT/e2e/out/$S"-* 2>/dev/null | head -1)"
  [[ -n "$d" ]] && cp -r "$d" "$KEEP/$i"
  echo "run $i: $(grep -E '^[0-9]{2}-' "$KEEP/run-$i.log" | tail -1)" | tee -a "$KEEP/summary.txt"
done
echo "kept in $KEEP"
