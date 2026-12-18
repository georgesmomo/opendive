#!/usr/bin/env bash
# The main features with the REAL OpenAI API (e2e/scenarios/18-real-features.sh) in a headless X11
# sandbox. Needs OPENAI_API_KEY (it only reaches the local relay, never the app):
#   flock -w 3000 /tmp/opendive-sandbox.lock <with-openai-key.sh> scripts/e2e-real-features.sh
#   REAL_MODEL=gpt-6.1-terra REAL_MAX_CALLS=60 … scripts/e2e-real-features.sh
# Not part of scripts/e2e.sh (paid API calls). Artifacts: e2e/out/18-real-features/ (proxy.jsonl = one
# line per model call).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export E2E_ROOT="$(cd "$HERE/.." && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"
[[ -n "${OPENAI_API_KEY:-}" ]] || { echo "OPENAI_API_KEY is not set" >&2; exit 2; }
export OUT="$E2E_ROOT/e2e/out/18-real-features${E2E_OUT_SUFFIX:-}"
rm -rf "$OUT"
mkdir -p "$OUT"
timeout "${E2E_TIMEOUT:-1500}" "$HERE/x11-sandbox.sh" bash "$E2E_ROOT/e2e/scenarios/18-real-features.sh" 2>&1 | tee "$OUT/run.log"
exit "${PIPESTATUS[0]}"
