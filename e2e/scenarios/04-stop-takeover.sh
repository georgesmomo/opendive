#!/usr/bin/env bash
# Scenario 4 — Stop and takeover on a slow multi-step task.
#  (a) Escape twice in the panel → the task stops, status returns to idle, no more model calls.
#  (b) moving the mouse while the agent acts → takeover card ("paused"); Resume continues the task.
source "$E2E_ROOT/e2e/lib/common.sh"
SNAP="$CARGO_TARGET_DIR/debug/examples/snapshot"

gnome-calculator >"$OUT/calc.log" 2>&1 &
PIDS+=("$!")
wait_window 'Calculat' 30 || { fail "calculator window never mapped"; e2e_finish; }
CALC="$WIN_ID"
xdotool windowmove "$CALC" 100 300
sleep 1
e2e_start slow
xdotool windowactivate "$CALC" 2>/dev/null; sleep 0.5

# ── (a) double Escape ──
panel_send "press the digits one by one"
wait_audit tool-call "Click" 60 && pass "(a) agent started acting" || { fail "(a) agent never acted"; e2e_finish; }
panel_focus
xdotool key Escape; sleep 0.15; xdotool key Escape
wait_audit stop "" 20 && pass "(a) stop audited after double Escape" || fail "(a) no stop after double Escape"
settle 1
n1="$(chat_count)"
sleep 6
n2="$(chat_count)"
[[ "$n1" == "$n2" ]] && pass "(a) no further model calls after stop ($n1)" || fail "(a) model still called after stop ($n1 → $n2)"
shot 1-stopped
clicks_a="$(count_audit tool-call Click)"
log "(a) clicks before stop: $clicks_a"

# ── (b) takeover ──
panel_send "press the digits again"
base="$(count_audit tool-call Click)"
for _ in $(seq 120); do (( $(count_audit tool-call Click) > base )) && break; sleep 0.25; done
(( $(count_audit tool-call Click) > base )) && pass "(b) agent acting again" || fail "(b) agent did not act"
# the human grabs the mouse
# (a sustained movement: a brief one is ignored since 18 Dec, see takeover.ts; the setting of this
#  scenario turns the automatic resume off so the manual Resume path is tested)
# 7 s: longer than the 4 s the agent waits for a moving hand before acting anyway
for i in $(seq 70); do xdotool mousemove $((1500 + (i % 5) * 9)) $((900 + (i % 3) * 7)); sleep 0.1; done
wait_audit takeover "" 20 && pass "(b) takeover detected" || fail "(b) no takeover event after moving the mouse"
settle 1.5
shot 2-takeover
chat_before="$(chat_count)"; clicks_before="$(count_audit tool-call Click)"
sleep 6
(( $(count_audit tool-call Click) == clicks_before )) && pass "(b) agent stays paused (no new click in 6 s)" || fail "(b) agent kept acting while paused"
# Resume: by its accessible name (a fixed spot of the status line sometimes landed on the model chip
# next to it, which opened the Settings: the layout of that line moves with its contents).
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_tap --role button --exact Resume || fail "(b) Resume button not found"
for _ in $(seq 60); do (( $(count_audit tool-call Click) > clicks_before )) && break; sleep 0.25; done
(( $(count_audit tool-call Click) > clicks_before )) && pass "(b) agent continued after Resume" || { fail "(b) no action after Resume"; shot 3-after-resume-failed; }
wait_audit done "Pressed all digits" 90 && pass "(b) task completed after resume" || fail "(b) task did not complete after resume"
settle 1.5
shot 4-done
e2e_finish
