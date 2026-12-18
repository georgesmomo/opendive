#!/usr/bin/env bash
# Runs INSIDE scripts/wayland-sandbox.sh. Usage: wl_inner.sh <examples-dir> <out-dir>
# Drives wl_target.py (fullscreen GTK4, native Wayland) through the GNOME backend: click, type a
# 200-char mixed string, key combos, scroll; then checks the target's JSON state + screenshots.
set -u
EX="$1"; OUT="$2"; HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT"; ST="$OUT/state.json"; rm -f "$ST"
python3 "$HERE/wl_target.py" "$ST" >"$OUT/target.log" 2>&1 &
TP=$!
for _ in $(seq 1 40); do [[ -s "$ST" ]] && break; sleep 0.25; done
sleep 1
"$EX/capture" --max-width 0 "$OUT/before.png" >/dev/null 2>"$OUT/capture1.log" || echo "capture failed"
TEXT='opendive $od_t `echo` "quoted" '"'"'single'"'"' [x]{y}(z) <a>&b|c\d ~^%#@!?;:,.=+-*/_ Héllo Ça été àèùâêîôû ëïüÿ ÉÈÀ œŒæÆ ß € £ ¥ © ® ° ± µ ¶ 👋🚀 ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 END'
TEXT="${TEXT:0:200}"
printf '%s' "$TEXT" > "$OUT/expected.txt"
TYPE=$(python3 -c 'import json,sys; print(json.dumps({"type":"type","text":sys.argv[1]}))' "$TEXT")
"$EX/act" --watch --speed fast \
  '{"type":"click","at":{"x":640,"y":60}}' \
  '{"type":"click","at":{"x":640,"y":60}}' \
  '{"type":"click","at":{"x":640,"y":500}}' \
  '{"type":"key","combo":"ctrl+End"}' \
  "$TYPE" \
  '{"type":"key","combo":"Enter"}' \
  '{"type":"type","text":"xyz"}' \
  '{"type":"key","combo":"BackSpace"}' \
  '{"type":"scroll","at":{"x":640,"y":400},"dx":0,"dy":-5}' \
  '{"type":"move","to":{"x":300,"y":333}}' sleep:800 \
  pos >"$OUT/act.log" 2>&1 || echo "act failed: $(tail -1 "$OUT/act.log")"
sleep 1
# takeover: another process (= "the human", its own RemoteDesktop session) moves the pointer
# while a watcher runs; the watcher must report Mouse activity.
"$EX/act" --watch '{"type":"move","to":{"x":200,"y":200}}' sleep:2500 >"$OUT/watch.log" 2>&1 &
WP=$!
sleep 1.5
"$EX/act" --speed instant '{"type":"move","to":{"x":900,"y":600}}' >/dev/null 2>&1
wait $WP
if grep -q "user activity.*Mouse" "$OUT/watch.log"; then echo "takeover mouse detected ok"; else echo "takeover FAIL"; TKFAIL=1; fi
"$EX/capture" --max-width 0 "$OUT/after.png" >/dev/null 2>"$OUT/capture2.log" || echo "capture 2 failed"
kill $TP 2>/dev/null
python3 - "$ST" "$OUT/expected.txt" <<'EOF'
import json, sys
st = json.load(open(sys.argv[1], encoding='utf-8'))
exp = open(sys.argv[2], encoding='utf-8').read() + "\nxy"
ok_click = st["clicks"] == 2
ok_text = st["text"] == exp
ok_scroll = st["scroll"] > 0  # started at the bottom (cursor at end), scrolled up => value changed from max
print("clicks", st["clicks"], "ok" if ok_click else "FAIL")
print("text", "ok" if ok_text else "FAIL", len(st["text"]), "vs", len(exp))
if not ok_text:
    g = st["text"]; i = next((k for k in range(min(len(g), len(exp))) if g[k] != exp[k]), min(len(g), len(exp)))
    print("  first diff at", i, repr(g[max(0, i-10):i+20]), "vs", repr(exp[max(0, i-10):i+20]))
print("scroll value", st["scroll"])
sys.exit(0 if ok_click and ok_text else 1)
EOF
rc=$?
exit $(( rc || ${TKFAIL:-0} ))
