#!/usr/bin/env bash
# Scenario 12 — human mouse movement during a task. The agent must be robust, not timing-dependent:
#  (a) TAKEOVER_RUNS times (default 4): the user sends, then moves the hand away at a random moment
#      0–8 s later (≈3 s of movement, like a person) — before, during clicks or during typing. The task
#      must finish every time WITHOUT a click on "Reprendre" (the agent waits for a moving hand before
#      acting; a collision is retried; a pause resumes by itself once the hand is still).
#  (b) a sustained movement while the agent clicks → paused at once, the card shows "Reprise automatique
#      dans N s", nothing is clicked while the hand moves; the hand stops → it resumes by itself → done.
#  (c) paused again → "Rester en pause" → still paused 5 s later (no click) → "Reprendre" → it continues;
#      paused again → Stop in the card → "la tâche a été arrêtée".
# Targets are found in the accessibility tree (role + name); assertions are on what the panel shows.
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11

gnome-calculator >"$OUT/calc.log" 2>&1 &
PIDS+=("$!")
wait_window 'Calculat' 30 || { fail "calculator window never mapped"; e2e_finish; }
CALC="$WIN_ID"
xdotool windowmove "$CALC" 100 300
sleep 1
e2e_start takeover
xdotool windowactivate "$CALC" 2>/dev/null; sleep 0.5
# Send a request; if the text did not reach the composer (Envoyer stays disabled), click and type again.
send() {
  ui_tap --role textbox "Message à OpenDive" && ui_type "$1"
  if ! ui_find --role button --exact "Envoyer" >/dev/null 2>&1; then
    log "the request did not reach the composer: typing it again"; shot "send-retry-$RANDOM"
    ui_tap --role textbox "Message à OpenDive" && ui_type "$1"
  fi
  ui_tap --role button --exact "Envoyer"
}
clicks() { count_audit tool-call Click; }
dones() { count_audit done; }
hand_moves_away() { ui_move 1400 400; ui_wiggle; ui_move 1500 800; ui_wiggle; }  # ≈3 s, like journey 11
sustained() { local i; for i in $(seq "${1:-3}"); do ui_wiggle; done; }      # ≈1.5 s per wiggle

# ── (a) the hand moves at a random moment after Send ──
RUNS="${TAKEOVER_RUNS:-4}"
for run in $(seq "$RUNS"); do
  d0=$(dones); t0=$(count_audit takeover)
  off=$(( (RANDOM % 81) ))   # tenths of a second, 0–8 s
  send "appuie sur les chiffres un par un"
  sleep "$((off / 10)).$((off % 10))"
  hand_moves_away
  for _ in $(seq 240); do (( $(dones) > d0 )) && break; sleep 0.25; done
  auto=$(count_audit takeover "Resumed automatically")
  if (( $(dones) > d0 )); then
    pass "(a$run) hand moved $((off / 10)).$((off % 10)) s after Send: the task finished without Reprendre (takeover rows: $(( $(count_audit takeover) - t0 )), auto-resumes so far: $auto)"
  else
    fail "(a$run) hand moved $((off / 10)).$((off % 10)) s after Send: the task did not finish"
    shot "a$run-stuck"
    xy="$(ui_find --role button --exact "Reprendre" 2>/dev/null)" && { set -- $xy; ui_click "$1" "$2"; }
    wait_audit done "" 60 >/dev/null
  fi
  settle 1
done
shot a-done

# ── (b) a sustained movement during the clicks pauses, then the agent resumes by itself ──
d0=$(dones); t0=$(count_audit takeover); base=$(clicks); r0=$(count_audit takeover "Resumed automatically")
send "appuie sur les chiffres un par un"
for _ in $(seq 80); do (( $(clicks) > base )) && break; sleep 0.25; done
sustained 3 &
MOVER=$!
for _ in $(seq 60); do (( $(count_audit takeover) > t0 )) && break; sleep 0.25; done
(( $(count_audit takeover) > t0 )) && pass "(b) a sustained movement during the agent's clicks pauses it" || fail "(b) no takeover during a sustained movement"
ui_wait_text "En pause : vous avez pris la main" 10 && pass "(b) the panel says it is paused (French)" || fail "(b) no paused card"
ui_wait_text "Reprise automatique dans" 10 && pass "(b) the card shows the automatic-resume countdown" || fail "(b) no countdown in the card"
shot b1-paused-countdown
held=$(clicks)
wait "$MOVER"
(( $(clicks) == held )) && pass "(b) nothing clicked while the hand kept moving" || fail "(b) the agent clicked while the hand was moving"
for _ in $(seq 60); do (( $(count_audit takeover "Resumed automatically") > r0 )) && break; sleep 0.25; done
(( $(count_audit takeover "Resumed automatically") > r0 )) && pass "(b) the agent resumed by itself once the hand was still" || fail "(b) no automatic resume"
for _ in $(seq 200); do (( $(dones) > d0 )) && break; sleep 0.25; done
(( $(dones) > d0 )) && pass "(b) task completed without a click on Reprendre" || fail "(b) task did not complete"
settle 1.5
ui_text "l’agent a repris" && pass "(b) the card now says the agent continued" || fail "(b) resolved card text missing"
shot b2-done

# ── (c) "Rester en pause", Reprendre, then Stop from the card ──
t0=$(count_audit takeover); base=$(clicks)
send "encore une fois"
for _ in $(seq 80); do (( $(clicks) > base )) && break; sleep 0.25; done
sustained 2
for _ in $(seq 40); do (( $(count_audit takeover) > t0 )) && break; sleep 0.25; done
ui_wait_text "Rester en pause" 10 && pass "(c) paused with a 'Rester en pause' button" || fail "(c) no 'Rester en pause' button"
ui_tap --role button --exact "Rester en pause"
held=$(clicks); sleep 6
(( $(clicks) == held )) && pass "(c) 'Rester en pause': still paused 6 s later, nothing clicked" || fail "(c) the agent resumed although asked to stay paused"
ui_text "Reprise automatique dans" && fail "(c) the countdown is still shown" || pass "(c) the countdown is gone"
shot c0-stay-paused
xy="$(ui_find --role button --exact "Reprendre" --nth 1 || ui_find --role button --exact "Reprendre")"
set -- $xy; ui_click "$1" "$2"
ui_wiggle
for _ in $(seq 60); do (( $(clicks) > held )) && break; sleep 0.25; done
(( $(clicks) > held )) && pass "(c) Reprendre → the agent continues" || fail "(c) no action after Reprendre"
d0=$(dones)
for _ in $(seq 200); do (( $(dones) > d0 )) && break; sleep 0.25; done
settle 1
t1=$(count_audit takeover "User took control")
base=$(clicks)
send "encore une fois"
for _ in $(seq 80); do (( $(clicks) > base )) && break; sleep 0.25; done
sustained 2
wait_audit takeover "" 5 >/dev/null
for _ in $(seq 40); do (( $(count_audit takeover "User took control") > t1 )) && break; sleep 0.25; done
ui_wait_text "En pause : vous avez pris la main" 10 && pass "(c) paused again" || fail "(c) not paused"
xy="$(ui_tree | python3 -I "$E2E_ROOT/e2e/lib/a11y_find.py" --role button --exact Stop --nth 1 || ui_find --role button --exact Stop)"
set -- $xy; ui_click "$1" "$2"
wait_audit stop "" 15 && pass "(c) Stop from the card stops the task" || fail "(c) no stop"
settle 1.5
ui_wait_text "la tâche a été arrêtée" 10 && pass "(c) the card says the task was stopped (not 'continued')" || fail "(c) stopped card text missing"
ui_text "Prêt · tâche arrêtée" && pass "(c) status translated (one label, “Prêt · tâche arrêtée”)" || fail "(c) status not translated"
shot c1-stopped
e2e_finish
