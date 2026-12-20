#!/usr/bin/env bash
# Real-app end-to-end suite: each scenario in e2e/scenarios/NN-name.sh runs in its own headless X11
# sandbox (scripts/x11-sandbox.sh) with a mock LLM, an isolated profile and the debug binary.
#
#   scripts/e2e.sh                 run everything (default order)
#   scripts/e2e.sh 01 03 calc      run the scenarios whose file name contains one of the words
#   OPENDIVE_BIN=… scripts/e2e.sh  other binary (default: $CARGO_TARGET_DIR/debug/opendive)
#
# Build first: npm run tauri -w @opendive/desktop -- build --debug --no-bundle
# Artifacts (screenshots, app.log, chat.jsonl = what the model received, audit.txt = what the app
# did, assertions.txt) land in e2e/out/<scenario>/. Exit code != 0 when a scenario fails.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export E2E_ROOT="$(cd "$HERE/.." && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"
SCEN_DIR="$E2E_ROOT/e2e/scenarios"
ORDER=(01 02 03 05 04 06 09 08 07 12 14 15 16 17 19 20 21 22 23 11)
SELECT=("$@")

files=()
for n in "${ORDER[@]}"; do
  for f in "$SCEN_DIR/$n"-*.sh; do [[ -f "$f" ]] && files+=("$f"); done
done
if ((${#SELECT[@]})); then
  picked=()
  for f in "${files[@]}"; do
    for s in "${SELECT[@]}"; do [[ "$(basename "$f")" == *"$s"* ]] && { picked+=("$f"); break; }; done
  done
  files=("${picked[@]}")
fi

rows=(); rc=0
for f in "${files[@]}"; do
  name="$(basename "$f" .sh)"
  export OUT="$E2E_ROOT/e2e/out/$name"
  rm -rf "$OUT"; mkdir -p "$OUT"
  echo "════ $name"
  start=$SECONDS
  limit="${E2E_TIMEOUT:-300}"
  [[ "$name" == *journey* ]] && limit="${E2E_JOURNEY_TIMEOUT:-900}"
  # takeover: several full tasks with the hand moving at random moments
  [[ "$name" == *takeover* ]] && limit="${E2E_TAKEOVER_TIMEOUT:-900}"
  # autonomy levels: about fifteen tasks, Settings twice, five languages
  [[ "$name" == *autonomy* ]] && limit="${E2E_AUTONOMY_TIMEOUT:-900}"
  # the control-by-control audit scenarios click through every panel / settings control
  [[ "$name" == *panel-controls* || "$name" == *settings* || "$name" == *tray-cli* ]] && limit="${E2E_AUDIT_TIMEOUT:-1200}"
  # every shipped interface language, one after the other
  [[ "$name" == *languages* ]] && limit="${E2E_LANGUAGES_TIMEOUT:-1800}"
  timeout "$limit" "$HERE/x11-sandbox.sh" bash "$f" 2>&1 | tee "$OUT/run.log"
  status=${PIPESTATUS[0]}
  if ((status == 0)); then res=PASS; else res=FAIL; rc=1; fi
  [[ $status == 124 ]] && res="FAIL(timeout)"
  a="$OUT/assertions.txt"; touch "$a"
  np=$(grep -c '^PASS' "$a" || true); nf=$(grep -c '^FAIL' "$a" || true); nx=$(grep -c '^XFAIL' "$a" || true)
  rows+=("$(printf '%-28s %-14s %4ss  %s ok / %s failed / %s xfail' "$name" "$res" "$((SECONDS - start))" "$np" "$nf" "$nx")")
done

echo
echo "──────── E2E summary ────────"
printf '%s\n' "${rows[@]}"
exit $rc
