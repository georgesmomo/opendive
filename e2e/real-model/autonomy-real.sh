#!/usr/bin/env bash
# Runs e2e/real-model/autonomy-real.ts for a list of LEVEL:CASE[:MODEL] and prints a one-line summary each.
#   e2e/real-model/autonomy-real.sh semi:ls supervised:ls full:multi:gpt-6.1-terra
# Needs OPENAI_API_KEY in the environment (wrap with the key helper). Results: e2e/real-model/out/autonomy-*.json
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
mkdir -p "$HERE/out"
for spec in "$@"; do
  IFS=: read -r level case model <<<"$spec"
  model="${model:-gpt-5.4-mini}"
  out="$HERE/out/autonomy-$level-$case-$model.json"
  (cd "$ROOT/packages/core" && LEVEL="$level" CASE="$case" MODEL="$model" OUT="$out" timeout 400 "$ROOT/node_modules/.bin/tsx" ../../e2e/real-model/autonomy-real.ts >"$out.log" 2>&1)
  echo "== $level / $case / $model (exit $?) → $out"
  python3 -I "$HERE/autonomy-summary.py" "$out"
done
