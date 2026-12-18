#!/usr/bin/env bash
# Scenario 6 — Skill: type `/explain` (the built-in "Explain this screen" skill) → `skill-activated`
# shows in the transcript and the skill body is in the system prompt the model received.
source "$E2E_ROOT/e2e/lib/common.sh"

gnome-calculator >"$OUT/calc.log" 2>&1 &
PIDS+=("$!")
wait_window 'Calculat' 30 || { fail "calculator window never mapped"; e2e_finish; }
CALC="$WIN_ID"
xdotool windowmove "$CALC" 100 300
sleep 1
e2e_start text-only
xdotool windowactivate "$CALC" 2>/dev/null; sleep 0.5

panel_click_composer
xdotool type --delay 40 -- "/explain"
sleep 0.8
shot 1-slash-menu
xdotool key Return   # accepts the suggestion → "/explain "
sleep 0.4
xdotool key Return   # sends
wait_audit skill "Skill activated" 60 && pass "skill activated" || fail "skill never activated"
wait_audit assistant-message "calculator" 60 && pass "assistant answered" || fail "no assistant answer"
settle 1.5
shot 2-skill

assert_contains "skill is the explain-screen one" "$(audit skill)" "Explain this screen"
expect "skill body is in the system prompt" chat system-any-contain "You are explaining the screen to the user"
expect "skill body present in every request" chat system-all-contain "This skill is read-only"
if chat tools-offered-any click; then fail "acting tools offered although the skill is guide-only"; else pass "no acting tool offered (skill autonomy: guide)"; fi
e2e_finish
