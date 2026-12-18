#!/usr/bin/env bash
# Scenario 2 — Act, typing + keys: the agent types into a text target (xterm running `cat > file`),
# an ASCII line then an accented line, presses Enter and Ctrl+D.
source "$E2E_ROOT/e2e/lib/common.sh"
TARGET="$OUT/typed.txt"
rm -f "$TARGET"

xterm -T e2e-target -geometry 70x12+80+300 -fa Monospace -fs 12 -e bash -c "cat > '$TARGET'" >/dev/null 2>&1 &
PIDS+=("$!")
wait_window '^e2e-target$' 30 || { fail "xterm never mapped"; e2e_finish; }
XT="$WIN_ID"

e2e_start typing
xdotool windowactivate "$XT" 2>/dev/null; sleep 0.5
start_approver y   # Enter in a terminal is rated sensitive ("shell") by the safety gate
panel_send "type my greeting into the terminal"

wait_audit done "" 90 && pass "agent finished (done event)" || fail "agent never finished"
settle 1.5
shot 2-after

content="$(cat "$TARGET" 2>/dev/null)"
log "file content: $(printf '%q' "$content")"
line1="$(sed -n 1p "$TARGET" 2>/dev/null)"
line2="$(sed -n 2p "$TARGET" 2>/dev/null)"
if [[ "$line1" == "Hello world 123" ]]; then pass "ASCII line typed exactly"; else fail "ASCII line differs: '$line1'"; fi
if [[ "$line2" == "Café déjà vu, ça marche: 5€ ñ ü ö" ]]; then
  pass "Unicode line typed exactly"
else
  fail "Unicode line differs: '$line2' (od-input X11 typing drops/mangles characters)"
fi
assert_contains "type_text audited" "$(audit tool-call)" "Type"
assert_contains "press_key audited" "$(audit tool-call)" "Press"
e2e_finish
