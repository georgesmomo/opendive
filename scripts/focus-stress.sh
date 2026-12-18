#!/usr/bin/env bash
# Panel keyboard-focus stress test (e2e/focus/stress.sh) in a sandbox, never on the real desktop.
#
#   scripts/focus-stress.sh x11|gnome N SEQUENCE…     (takes the shared sandbox lock itself)
#   scripts/focus-stress.sh x11 50 cold show toggle header newconv taskdone settings escpanel escheader esctarget
#
# One sandbox (and one app run, except `cold`) per sequence. Results: e2e/out/focus-<backend>-<seq>/
# attempts.tsv, and a copy of all of them under ~/.cache/opendive/focus-runs/<date>/ (kept across
# reboots). OPENDIVE_BIN=… tests another binary (for example the one from before a fix).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export E2E_ROOT="$(cd "$HERE/.." && pwd)"
BACKEND="${1:?x11|gnome}"; N="${2:?attempts}"; shift 2
KEEP="${FOCUS_KEEP:-$HOME/.cache/opendive/focus-runs/$(date +%Y%m%d-%H%M%S)-$BACKEND}"
mkdir -p "$KEEP"
for SEQ in "$@"; do
  export OUT="$E2E_ROOT/e2e/out/focus-$BACKEND-$SEQ"
  rm -rf "$OUT"; mkdir -p "$OUT"
  limit=$((60 + N * 25))
  if [[ "$BACKEND" == gnome ]]; then
    FOCUS_BACKEND=wayland OPENDIVE_WL_SANDBOX_X11=1 flock -w 3000 /tmp/opendive-sandbox.lock \
      timeout "$limit" "$HERE/wayland-sandbox.sh" bash "$E2E_ROOT/e2e/focus/stress.sh" "$SEQ" "$N" >"$OUT/run.log" 2>"$OUT/sandbox.log"
  else
    FOCUS_BACKEND=x11 flock -w 3000 /tmp/opendive-sandbox.lock \
      timeout "$limit" "$HERE/x11-sandbox.sh" bash "$E2E_ROOT/e2e/focus/stress.sh" "$SEQ" "$N" >"$OUT/run.log" 2>&1
  fi
  res="$(grep '^RESULT' "$OUT/run.log" | tail -1)"
  echo "$BACKEND ${res:-RESULT $SEQ (no result, see $OUT/run.log)}"
  cp "$OUT/attempts.tsv" "$KEEP/$SEQ.tsv" 2>/dev/null
  cp "$OUT/run.log" "$KEEP/$SEQ.run.log" 2>/dev/null
done
echo "kept in $KEEP"
