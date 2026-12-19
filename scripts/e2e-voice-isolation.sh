#!/usr/bin/env bash
# Voice isolation batch (scenario 13 noisy cases + non-regression), X11 and/or GNOME Wayland.
# Needs OPENAI_API_KEY (key wrapper). Takes the shared sandbox lock for each run.
#   <with-openai-key.sh> scripts/e2e-voice-isolation.sh x11 "task-noise task-noise noisy-conv" [suffix]
#   <with-openai-key.sh> scripts/e2e-voice-isolation.sh wayland "task-noise noisy-conv conversation"
# One line per run in ~/.cache/opendive/lotV3/summary.txt (E2E_SUMMARY: another file), with the
# PASS/FAIL, assertion counts and artefacts. Cases: see e2e/lib/voice-noisy-cases.sh.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SUM="${E2E_SUMMARY:-$HOME/.cache/opendive/lotV3/summary.txt}"
mkdir -p "$(dirname "$SUM")"
platform="${1:-x11}"
cases="${2:-task-noise}"
tag="${3:-}"
declare -A seen
for c in $cases; do
  seen[$c]=$(( ${seen[$c]:-0} + 1 ))
  suffix="-r${seen[$c]}$tag"
  if [[ "$platform" == wayland ]]; then
    script="$HERE/e2e-voice-real-wayland.sh"; out="$ROOT/e2e/out/13-voice-real-wayland-$c$suffix"
  else
    script="$HERE/e2e-voice-real.sh"; out="$ROOT/e2e/out/13-voice-real-$c$suffix"
  fi
  t0=$SECONDS
  E2E_OUT_SUFFIX="$suffix" E2E_TIMEOUT=420 flock -w 3000 /tmp/opendive-sandbox.lock "$script" "$c" >/dev/null 2>&1
  rc=$?
  p=$(grep -c "^PASS" "$out/assertions.txt" 2>/dev/null || true)
  f=$(grep -c "^FAIL" "$out/assertions.txt" 2>/dev/null || true)
  r=PASS; (( rc != 0 )) && r=FAIL
  echo "$(date +%H:%M) $r $platform $c$suffix  $p pass / $f fail  ($((SECONDS - t0)) s)  $out" | tee -a "$SUM"
  grep "^FAIL" "$out/assertions.txt" 2>/dev/null | sed 's/^/      /' | tee -a "$SUM"
done
