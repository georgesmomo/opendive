#!/usr/bin/env bash
# Cold-start traces of the default microphone through od-audio's own capture source (MicSource),
# to see the start-up transient of a laptop codec that powers down when idle. NOTHING is recorded:
# the `mic_trace` example only prints level numbers per 5 ms window.
#   scripts/mic-cold-trace.sh <out-dir> <idle-seconds>...     e.g. scripts/mic-cold-trace.sh ~/.cache/opendive/lotV2/traces 10 10 10
# Each run: wait <idle> s with the microphone closed, open it for 2 s, print raw saturation and
# what remains after od_audio::condition (--conditioned). Summary: scripts/mic-cold-trace.py.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh" >/dev/null
BIN="$CARGO_TARGET_DIR/debug/examples/mic_trace"
[[ -x "$BIN" ]] || { echo "build it: cargo build -p od-audio --example mic_trace" >&2; exit 2; }
OUTD=${1:?out dir}
shift
mkdir -p "$OUTD"
i=0
for idle in "$@"; do
  i=$((i + 1))
  sleep "$idle"
  f="$OUTD/run-$(date +%H%M%S)-$i.txt"
  echo "idle $idle s before open" >"$f"
  # MIC_TRACE_RAW=1: print the raw windows (shape of the transient) instead of the conditioned ones
  if [[ "${MIC_TRACE_RAW:-}" == 1 ]]; then "$BIN" --ms 2000 >>"$f" 2>&1; else "$BIN" --ms 2000 --conditioned >>"$f" 2>&1; fi
  grep "raw input" "$f" | sed "s/^/run $i (idle $idle s): /"
done
