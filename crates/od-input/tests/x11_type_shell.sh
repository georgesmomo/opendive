#!/usr/bin/env bash
# Runs INSIDE scripts/x11-sandbox.sh: reproduces the app selftest (xterm running bash, watcher on,
# `echo opendive-typed > "$od_typed"` + Enter). Usage: x11_type_shell.sh <act-binary> <out-dir> [n]
set -u
ACT="$1"; OUT="$2"; N="${3:-3}"
mkdir -p "$OUT"
export od_typed="$OUT/typed-shell.txt"
xterm -T odx -geometry 100x30+60+300 -e bash --norc &
sleep 2
WID=$(xdotool search --name odx | head -1)
xdotool windowactivate --sync "$WID" 2>/dev/null; sleep 0.5
fails=0
for i in $(seq 1 "$N"); do
  rm -f "$od_typed"
  "$ACT" --watch '{"type":"type","text":"echo opendive-typed > \"$od_typed\""}' '{"type":"key","combo":"Enter"}' 2>&1 | grep -v "^done in"
  sleep 1
  if [[ "$(cat "$od_typed" 2>/dev/null)" == "opendive-typed" ]]; then echo "run $i ok"; else echo "run $i FAIL"; fails=$((fails+1)); fi
done
# focus stolen mid-typing must be reported as an error, not a silent partial success
xterm -T other -geometry 40x10+900+0 &
sleep 1.5
xdotool windowactivate --sync "$WID" 2>/dev/null; sleep 0.3
OTHER=$(xdotool search --name '^other$' | head -1)
( sleep 0.15; xdotool windowactivate "$OTHER" ) &
LONG=$(printf 'x%.0s' $(seq 1 300))
if "$ACT" "{\"type\":\"type\",\"text\":\"$LONG\"}" 2>&1 | grep -q "focus changed"; then echo "focus-steal detected ok"; else echo "focus-steal FAIL"; fails=$((fails+1)); fi
exit $fails
