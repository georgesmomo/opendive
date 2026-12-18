#!/usr/bin/env bash
# Scenario 5 — Ask mode: switch to Ask in the panel; "what is on screen?" → text answer, no input
# action, the model is never offered acting tools.
source "$E2E_ROOT/e2e/lib/common.sh"

gnome-calculator >"$OUT/calc.log" 2>&1 &
PIDS+=("$!")
wait_window 'Calculat' 30 || { fail "calculator window never mapped"; e2e_finish; }
CALC="$WIN_ID"
xdotool windowmove "$CALC" 100 300
sleep 1
e2e_start text-only
xdotool windowactivate "$CALC" 2>/dev/null; sleep 0.5

# Mode switcher: bottom-left of the card; labelled Act, Guide, Ask segments (Ask = third, ~150-208 px).
panel_geom
xdotool mousemove $((X + 180)) $((Y + HEIGHT - 30)) click 1
sleep 0.8
shot 1-ask-selected
panel_send "what is on screen?"
wait_audit assistant-message "calculator" 60 && pass "assistant answered in text" || fail "no assistant answer"
sleep 1
shot 2-answer

assert_contains "mode switched to ask (audited)" "$(audit mode)" "ask"
assert_not_contains "no click/type/press audited" "$(audit tool-call)" "Click"
assert_not_contains "no type audited" "$(audit tool-call)" "Type"
if chat tools-offered-any click || chat tools-offered-any type_text || chat tools-offered-any press_key; then
  fail "acting tools were offered to the model in ask mode"
else
  pass "model never offered click/type_text/press_key"
fi
n="$(chat turns-with-tool click)"; [[ "$n" == 0 ]] && pass "no click turn" || fail "click turn count $n"
expect "system prompt says ask mode" chat system-any-contain "ask"
e2e_finish
