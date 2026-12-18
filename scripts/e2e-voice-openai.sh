#!/usr/bin/env bash
# Real OpenAI voice e2e (e2e/scenarios/10-voice-openai.sh) in a headless X11 sandbox.
# Needs OPENAI_API_KEY in the environment (it only reaches the local relay, never the app):
#   flock -w 3000 /tmp/opendive-sandbox.lock <with-openai-key.sh> scripts/e2e-voice-openai.sh
#   E2E_VOICE_TRIGGER=hands-free E2E_STT_MODEL=gpt-4o-mini-transcribe … scripts/e2e-voice-openai.sh
# Artifacts: e2e/out/10-voice-openai[-<trigger>]/ (relay.log has no key, no headers).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export E2E_ROOT="$(cd "$HERE/.." && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"
[[ -n "${OPENAI_API_KEY:-}" ]] || { echo "OPENAI_API_KEY is not set" >&2; exit 2; }
export OUT="$E2E_ROOT/e2e/out/10-voice-openai-${E2E_VOICE_TRIGGER:-push-to-talk}"
rm -rf "$OUT"
mkdir -p "$OUT"
timeout "${E2E_TIMEOUT:-300}" "$HERE/x11-sandbox.sh" bash "$E2E_ROOT/e2e/scenarios/10-voice-openai.sh" 2>&1 | tee "$OUT/run.log"
exit "${PIPESTATUS[0]}"
