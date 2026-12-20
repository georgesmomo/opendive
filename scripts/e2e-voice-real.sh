#!/usr/bin/env bash
# Voice e2e through the REAL audio path (e2e/scenarios/13-voice-real-audio.sh) in a headless X11
# sandbox, with a PipeWire virtual microphone/speaker rig. Needs OPENAI_API_KEY (it only reaches
# the local relay, never the app):
#   flock -w 3000 /tmp/opendive-sandbox.lock <with-openai-key.sh> scripts/e2e-voice-real.sh [case]
#   case = normal (default) | quiet | room | silence | handsfree | mono44 | split | conversation | task-steer …
#   E2E_STT_MODEL=gpt-4o-mini-transcribe E2E_AGENT=openai … scripts/e2e-voice-real.sh normal
# Not part of scripts/e2e.sh (real API calls, real PipeWire daemon).
# Artifacts: e2e/out/13-voice-real-<case>/ (screenshots, app.log, relay.log, stt-*.wav = the exact
# audio sent to the STT, speaker.wav = what the app played, recorded from the virtual speaker).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export E2E_ROOT="$(cd "$HERE/.." && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"
[[ -n "${OPENAI_API_KEY:-}" ]] || { echo "OPENAI_API_KEY is not set" >&2; exit 2; }
export E2E_CASE="${1:-${E2E_CASE:-normal}}"
export OUT="$E2E_ROOT/e2e/out/13-voice-real-$E2E_CASE${E2E_OUT_SUFFIX:-}"
rm -rf "$OUT"
mkdir -p "$OUT"
timeout "${E2E_TIMEOUT:-300}" "$HERE/x11-sandbox.sh" bash "$E2E_ROOT/e2e/scenarios/13-voice-real-audio.sh" 2>&1 | tee "$OUT/run.log"
exit "${PIPESTATUS[0]}"
