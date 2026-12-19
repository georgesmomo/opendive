#!/usr/bin/env bash
# Repeat the multi-page search scenario (e2e/wayland/search.sh) and keep every run.
#   scripts/search-runs.sh gnome|x11 BROWSER PROVIDER MODEL N
#   (real model: run it through the key wrapper, PROVIDER=openai)
# Each run: e2e/out/<session>-search-<browser>/, copied to ~/.cache/opendive/search-runs/<stamp>-<tag>-N/;
# a summary line per run (PASS/FAIL, answer, model calls) in that folder's summary.txt.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export E2E_ROOT="$(cd "$HERE/.." && pwd)"
SESSION="${1:?gnome|x11}"; BROWSER="${2:?firefox|chrome}"; PROVIDER="${3:?mock|openai}"; MODEL="${4:-gpt-5.4-mini}"; N="${5:-1}"
TAG="$SESSION-$BROWSER-$PROVIDER-$MODEL"
KEEP="$HOME/.cache/opendive/search-runs/$(date +%Y%m%d-%H%M%S)-$TAG"
mkdir -p "$KEEP"
export SEARCH_BROWSER="$BROWSER" SEARCH_PROVIDER="$PROVIDER" SEARCH_MODEL="$MODEL" SEARCH_MAX_CALLS="${SEARCH_MAX_CALLS:-30}"
for ((i = 1; i <= N; i++)); do
  if [[ "$SESSION" == gnome ]]; then
    OPENDIVE_WL_SANDBOX_SIZE=1920x1080 flock -w 3000 /tmp/opendive-sandbox.lock "$HERE/wayland-e2e.sh" search >/dev/null 2>&1
    out="$E2E_ROOT/e2e/out/wayland-search"
  else
    export OUT="$E2E_ROOT/e2e/out/x11-search-$BROWSER"
    rm -rf "$OUT"; mkdir -p "$OUT"
    SEARCH_CHROME_OZONE=x11 flock -w 3000 /tmp/opendive-sandbox.lock timeout 600 "$HERE/x11-sandbox.sh" bash "$E2E_ROOT/e2e/wayland/search.sh" >"$OUT/run.log" 2>&1
    out="$OUT"
  fi
  rm -rf "$KEEP/$i"; cp -r "$out" "$KEEP/$i"
  res="$(grep -E '^RESULT' "$out/run.log" | tail -1)"
  calls="$(grep -o '"model_calls": [0-9]*' "$out/run.log" | tail -1 | grep -o '[0-9]*$')"
  ans="$(grep -E '^done' "$out/audit.txt" 2>/dev/null | tail -1 | cut -c1-200)"
  tags="$(grep -E 'app tags' "$out/run.log" | sed 's/.*: //')"
  line="$TAG run $i: ${res:-no result} calls=$calls tags=[$tags] answer=${ans:-none}"
  echo "$line" | tee -a "$KEEP/summary.txt"
done
echo "kept in $KEEP"
