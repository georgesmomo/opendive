#!/usr/bin/env bash
# Scenario 16 — French desktop: the model asks `open_app` for "Calculatrice". Ubuntu ships
# org.gnome.Calculator.desktop with Name=Calculator only (the French name lives in the gettext
# catalogue gnome-calculator.mo): the app must resolve it on the first try, no failed step.
source "$E2E_ROOT/e2e/lib/common.sh"
export LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr

pkill -x gnome-calculator 2>/dev/null
e2e_start open-app-fr
panel_send "ouvre la calculatrice"
wait_audit done "" 60 && pass "agent finished (done event)" || fail "agent never finished"
wait_window 'Calculat' 30 && pass "the calculator window opened" || fail "no calculator window"
PIDS+=("$(pgrep -n -f gnome-calculator)")
settle 1
shot 1-after
log "audit: $(audit | tr '\n' '|')"
(( $(count_audit tool-call Open) == 1 )) && pass "a single open_app step (no retry)" || fail "open_app steps: $(count_audit tool-call Open)"
assert_contains "open_app result audited" "$(audit tool-result)" "Open Calculatrice"
assert_not_contains "no failed open_app step" "$(audit)" "no installed application"
assert_not_contains "no error in the task" "$(audit)" "error"
log "calculator window title: $(xdotool getwindowname "$WIN_ID" 2>/dev/null)"
e2e_finish
