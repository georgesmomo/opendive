#!/usr/bin/env bash
# Scenario 3 — Confirmation: a click declared sensitive "send-message" shows the confirmation card.
# Run 1: press `y` → the click executes. Run 2 (same app): press `n` → nothing happens, the model is told.
source "$E2E_ROOT/e2e/lib/common.sh"
SNAP="$CARGO_TARGET_DIR/debug/examples/snapshot"
display() { "$SNAP" --scope screen --max-nodes 400 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" textbox | awk -F'\t' '$3 != "" && $2 == ""{print $3}' | tr '\n' '|'; }

gnome-calculator >"$OUT/calc.log" 2>&1 &
PIDS+=("$!")
wait_window 'Calculat' 30 || { fail "calculator window never mapped"; e2e_finish; }
CALC="$WIN_ID"
xdotool windowmove "$CALC" 100 300
sleep 1
e2e_start confirm
xdotool windowactivate "$CALC" 2>/dev/null; sleep 0.5

# ── run 1: approve with y ──
panel_send "press seven"
wait_audit confirmation "Confirmation requested" 60 && pass "confirmation requested" || { fail "no confirmation request"; e2e_finish; }
settle 1.5
shot 1-card
before="$(display)"
assert_not_contains "nothing clicked before the answer" "$before" "7"
xdotool key y
wait_audit done "Clicked 7" 60 && pass "run 1: task finished after y" || fail "run 1: no done after pressing y"
assert_contains "run 1: confirmation approved" "$(audit confirmation)" "Approved"
settle 1.5
shot 2-approved
after="$(display)"
log "calculator display after y: $after"
assert_contains "run 1: the click on 7 was executed" "$after" "7"

# ── run 2: deny with n ──
panel_send "press seven again"
wait_for_second() { (( $(count_audit confirmation "Confirmation requested") >= 2 )); }
for _ in $(seq 240); do wait_for_second && break; sleep 0.25; done
wait_for_second && pass "run 2: confirmation requested again" || { fail "run 2: no second confirmation"; shot 3-stuck; e2e_finish; }
settle 1.5
shot 3-card2
xdotool key n
wait_audit done "denied" 60 && pass "run 2: task finished after n" || fail "run 2: no done after pressing n"
assert_contains "run 2: confirmation denied" "$(audit confirmation)" "Denied"
settle 1
after2="$(display)"
log "calculator display after n: $after2"
assert_not_contains "run 2: no second 7 typed" "$after2" "77"
expect "the model was told the user denied" chat any-tool-result "denied"
shot 4-denied
e2e_finish
