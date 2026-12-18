#!/usr/bin/env bash
# Scenario 9 — After a failed task (provider error) the panel lets the user simply send a new task.
source "$E2E_ROOT/e2e/lib/common.sh"

e2e_start error-recovery
panel_send "please fail"
wait_audit error "" 90 && pass "provider failure surfaced as an error event" || { fail "no error event"; e2e_finish; }
settle 2
shot 1-error
panel_send "now work"
wait_audit done "Recovered" 60 && pass "second task ran and finished after the error" || fail "second task did not run after the error"
settle 1.5
shot 2-recovered
assert_contains "second user message audited" "$(audit user-message)" "now work"
e2e_finish
