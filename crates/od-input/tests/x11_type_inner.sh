#!/usr/bin/env bash
# Runs INSIDE scripts/x11-sandbox.sh: types a mixed string into `xterm -e cat > file` with the
# `act` example, then checks the file. Usage: x11_type_inner.sh <act-binary> <out-dir>
set -u
ACT="$1"; OUT="$2"
mkdir -p "$OUT"
F="$OUT/typed.txt"; rm -f "$F"
# 200 chars: ASCII punctuation, accents, emoji, uppercase.
TEXT='opendive $od_t `echo` "quoted" '"'"'single'"'"' [x]{y}(z) <a>&b|c\d ~^%#@!?;:,.=+-*/_ Héllo Ça été àèùâêîôû ëïüÿ ÉÈÀ œŒæÆ ß € £ ¥ © ® ° ± µ ¶ 👋🚀 ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 END'
TEXT="${TEXT:0:200}"
printf '%s' "$TEXT" > "$OUT/expected.txt"
JSON=$(python3 -c 'import json,sys; print(json.dumps({"type":"type","text":sys.argv[1]}))' "$TEXT")
xterm -geometry 100x20+0+0 -e sh -c "cat > '$F'" &
sleep 2
WID=$(xdotool search --class xterm | head -1)
xdotool windowactivate --sync "$WID" 2>/dev/null; sleep 0.5
"$ACT" '{"type":"key","combo":"ctrl+a"}' >/dev/null 2>&1 || echo "ctrl+a failed"
"$ACT" "$JSON" || echo "type failed"
"$ACT" '{"type":"key","combo":"Enter"}' || echo "Enter failed"
sleep 1
xdotool key --window "$WID" ctrl+d; sleep 0.7
# ctrl+a in cat input is a literal ^A (0x01): strip it, check the rest
python3 - "$F" "$OUT/expected.txt" <<'EOF'
import sys
got = open(sys.argv[1], encoding='utf-8', errors='replace').read()
exp = open(sys.argv[2], encoding='utf-8').read()
ok_ctrl = got.startswith('\x01')
got = got.lstrip('\x01')
ok = got == exp + '\n'
print('ctrl+a reached:', ok_ctrl, '| text+Enter intact:', ok, '| len', len(got), 'expected', len(exp) + 1)
if not ok:
    i = next((k for k in range(min(len(got), len(exp))) if got[k] != exp[k]), min(len(got), len(exp)))
    print('first diff at', i, repr(got[max(0, i-10):i+20]), 'vs', repr(exp[max(0, i-10):i+20]))
sys.exit(0 if ok and ok_ctrl else 1)
EOF
