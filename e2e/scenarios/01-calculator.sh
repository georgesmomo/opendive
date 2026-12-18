#!/usr/bin/env bash
# Scenario 1 — Act, click by marks: "compute 12 + 30" in gnome-calculator.
# capture → a11y marks → model → safety gate → native click → verification → UI.
source "$E2E_ROOT/e2e/lib/common.sh"
SNAP="$CARGO_TARGET_DIR/debug/examples/snapshot"

# Target app first, away from the panel (top-centre of the screen).
gnome-calculator >"$OUT/calc.log" 2>&1 &
PIDS+=("$!")
wait_window 'Calculat' 30 || { fail "calculator window never mapped"; e2e_finish; }
CALC="$WIN_ID"
# E2E_CALC_CENTER=1 puts it directly UNDER the panel (top-centre) and expands the panel to its full
# height, so most keys lie below it: the panel must dodge (move away) before the first click.
if [[ -n "${E2E_CALC_CENTER:-}" ]]; then xdotool windowmove "$CALC" 780 60; else xdotool windowmove "$CALC" 100 300; fi
sleep 1

e2e_start calculator
if [[ -n "${E2E_CALC_CENTER:-}" ]]; then
  panel_geom   # chevron (header, 4th icon from the right): expand the panel
  xdotool mousemove $((X + WIDTH - 63)) $((Y + 27)) click 1; sleep 1.5
  xdotool windowmove "$CALC" 780 60; sleep 0.5   # back where the test wants it (the panel may have stacked over it)
fi
xdotool windowactivate "$CALC" 2>/dev/null; sleep 0.5
shot 1-before
panel_send "compute 12 + 30"

wait_audit done "" 90 && pass "agent finished (done event)" || fail "agent never finished"
settle 2
shot 2-after

shown="$("$SNAP" --scope screen --max-nodes 400 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" textbox | tr '\n' '|')"
log "calculator textboxes: $shown"
assert_contains "calculator shows 42" "$shown" "42"

clicks="$(count_audit tool-call 'Click')"
(( clicks >= 6 )) && pass "6 click tool calls audited ($clicks)" || fail "expected >=6 click audits, got $clicks"
assert_contains "user message audited" "$(audit user-message)" "compute 12 + 30"
assert_contains "done summary audited" "$(audit done)" "42"
expect "model received a screenshot with the element list" chat any-user '[1] button'
expect "model was offered acting tools" chat tools-offered-any click
e2e_finish
