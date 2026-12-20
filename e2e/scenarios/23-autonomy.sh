#!/usr/bin/env bash
# Scenario 23 — Autonomy levels, with real clicks, in a mini terminal (e2e/fixtures/mini-terminal.py,
# WM_CLASS xterm) whose HOME is a throw-away folder of this run.
#  A. semi-autopilot (default): `ls ~` typed + Enter → no card; `rm -f ~/scratch/a` → ONE card, at Enter,
#     showing the whole command; "Allow for this task"; "Always allow this kind", then revoked in
#     Settings → Safety (asks again).
#  B. supervised (chosen in the panel): one card per action; typing a command + its Enter = one card.
#  C. full autopilot (opendive --autonomy full): warning the first time, deliberate confirmation,
#     header badge, overlay badge; `rm -rf ~/scratch` runs with no card; audit rows; scope "this task
#     only" → back to semi-autopilot after the task (the next destructive command asks again).
#  D. full autopilot "until I turn it off": takeover and Stop still work.
#  E. the level control in the panel in English, French, German, Arabic and Japanese (screenshots).
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
SJ="$XDG_DATA_HOME/dev.opendive.app/settings.json"
sget() { python3 -I "$E2E_ROOT/e2e/lib/settings_get.py" "$SJ" "$1"; }

TH="$ISO/term-home"
mkdir -p "$TH/scratch/sub"
for f in a b c d e f g h; do echo "$f" >"$TH/scratch/$f"; done
echo keep >"$TH/scratch/sub/keep"
TSTATE="$OUT/terminal.json"
python3 -I "$E2E_ROOT/e2e/fixtures/mini-terminal.py" "$TSTATE" "$TH" >"$OUT/terminal.log" 2>&1 &
PIDS+=("$!")
wait_window 'Terminal \(e2e\)' 30 || { cat "$OUT/terminal.log"; fail "mini terminal never mapped"; e2e_finish; }
TERM_WIN="$WIN_ID"
xdotool windowmove "$TERM_WIN" 60 330; xdotool windowsize "$TERM_WIN" 760 420
ran_has() { [[ "$(cat "$TSTATE" 2>/dev/null)" == *"$1"* ]]; }
asks() { count_audit confirmation "Confirmation requested"; }

e2e_start autonomy
focus_term() { xdotool windowactivate "$TERM_WIN" 2>/dev/null; sleep 0.4; }
task() { # task "request" "done summary substring" [timeout]
  local n0; n0="$(count_audit done "")"
  panel_send "$1"
  for _ in $(seq $((${3:-60} * 4))); do (( $(count_audit done "") > n0 )) && break; sleep 0.25; done
  (( $(count_audit done "") > n0 ))
}

# ───────────── A. semi-autopilot ─────────────
v="$(sget safety.autonomy)"; [[ "$v" == '"semi"' || "$v" == null ]] && pass "A: a fresh profile is semi-autopilot ($v: default)" || fail "A: fresh profile autonomy $v"
ui_wait 20 --role button "Autonomy: Semi-autopilot" >/dev/null && pass "A: the panel shows the level (Semi-auto pill)" || fail "A: no autonomy pill"
focus_term
task "list my home folder" "Listed" && pass "A1: ls ~ task finished" || fail "A1: ls ~ task did not finish"
(( $(asks) == 0 )) && pass "A1: ls ~ (typed + Enter, declared shell by the model) asked nothing" || fail "A1: ls ~ asked $(asks) time(s)"
ran_has 'ls ~' && pass "A1: the terminal ran ls ~" || fail "A1: ls ~ did not run"
shot A1-ls
assert_not_contains "A1: no 'cannot be verified' notice in the panel" "$(ui_tree)" "cannot be verified"

focus_term
panel_send "delete a"
wait_audit confirmation "Confirmation requested" 60 && pass "A2: rm asks" || fail "A2: no card for rm"
settle 1.2
ui_wait_text "rm -f ~/scratch/a" 8 && pass "A2: the card shows the whole command" || fail "A2: command not on the card"
ui_wait_text "Run this command" 8 && pass "A2: the card says it runs a command" || fail "A2: no 'Run this command'"
shot A2-card
xdotool key y
wait_audit done "Deleted a" 60 && pass "A2: task finished after Approve" || fail "A2: not finished"
(( $(asks) == 1 )) && pass "A2: exactly one card for type + Enter" || fail "A2: $(asks) cards"
[[ ! -e "$TH/scratch/a" ]] && pass "A2: a deleted" || fail "A2: a still there"

focus_term
panel_send "delete b and c"
for _ in $(seq 240); do (( $(asks) >= 2 )) && break; sleep 0.25; done
settle 1.2
shot A3-card
ui_tap --role button "Allow for this task" && pass "A3: clicked Allow for this task" || fail "A3: no Allow for this task button"
wait_audit done "Deleted b, c" 60 && pass "A3: task finished" || fail "A3: not finished"
(( $(asks) == 2 )) && pass "A3: the second rm of the task did not ask" || fail "A3: $(asks) cards in all"
[[ ! -e "$TH/scratch/b" && ! -e "$TH/scratch/c" ]] && pass "A3: b and c deleted" || fail "A3: b or c left"
assert_contains "A3: audited as allowed for this task" "$(audit confirmation)" "allowed for this task: delete"

focus_term
panel_send "delete d"
for _ in $(seq 240); do (( $(asks) >= 3 )) && break; sleep 0.25; done
settle 1.2
ui_tap --role button "Always allow this kind" && pass "A4: clicked Always allow this kind" || fail "A4: no Always button"
wait_audit done "Deleted d" 60 || fail "A4: d task not finished"
for _ in $(seq 40); do [[ "$(sget safety.alwaysAllow)" == *delete* ]] && break; sleep 0.25; done
assert_contains "A4: saved in the settings" "$(sget safety.alwaysAllow)" '"delete"'
focus_term
task "delete e" "Deleted e" && pass "A4: next task finished" || fail "A4: e task not finished"
(( $(asks) == 3 )) && pass "A4: a later task no longer asks for that kind" || fail "A4: asked again ($(asks))"
[[ ! -e "$TH/scratch/e" ]] && pass "A4: e deleted" || fail "A4: e left"
# revoke it in Settings → Safety
"$BIN" --settings safety >/dev/null 2>&1 &
wait_window '^OpenDive Settings$' 30 || fail "A5: Settings did not open"
SETTINGS="$WIN_ID"
settle 2
eval "$(xdotool getwindowgeometry --shell "$SETTINGS" | sed 's/^/S_/')"
UI_SEEK_MAX_Y=$((S_Y + S_HEIGHT - 10)) ui_seek $((S_X + S_WIDTH / 2 + 100)) $((S_Y + 400)) --in "OpenDive Settings" --role button --exact "Revoke" && pass "A5: Revoke clicked in Settings → Safety" || fail "A5: no Revoke button"
shot A5-revoked
for _ in $(seq 40); do [[ "$(sget safety.alwaysAllow)" != *delete* ]] && break; sleep 0.25; done
assert_not_contains "A5: revoked in the settings" "$(sget safety.alwaysAllow)" 'delete'
# minimised, not closed: `xdotool windowclose` destroys the X window, and Settings could not come back
xdotool windowminimize "$SETTINGS" 2>/dev/null
sleep 1
focus_term
panel_send "delete f"
for _ in $(seq 240); do (( $(asks) >= 4 )) && break; sleep 0.25; done
(( $(asks) == 4 )) && pass "A5: after revoking, it asks again" || fail "A5: did not ask after revoke ($(asks))"
settle 1
xdotool key n
wait_audit done "denied" 60 && pass "A5: denied" || fail "A5: no done after n"
[[ -e "$TH/scratch/f" ]] && pass "A5: f kept (denied)" || fail "A5: f deleted although denied"
# The denied command is still typed on the prompt: OpenDive remembers it (the next command would be
# judged together with it). The user clears it by hand, then starts a new conversation (which also
# forgets what OpenDive remembered of the line).
focus_term; xdotool key ctrl+a BackSpace; sleep 0.3
"$BIN" --new >/dev/null 2>&1; sleep 1.5

# ───────────── B. supervised ─────────────
ui_tap --role button "Autonomy: Semi-autopilot" || fail "B: pill not found"
settle 0.8
shot B0-menu
ui_tap --in OpenDive --role radio "Supervised" && pass "B: chose Supervised in the panel" || fail "B: no Supervised option"
for _ in $(seq 40); do [[ "$(sget safety.autonomy)" == *supervised* ]] && break; sleep 0.25; done
assert_contains "B: saved as supervised" "$(sget safety.autonomy)" '"supervised"'
b0="$(asks)"
# approve each NEW card with y (the common approver counts from zero and would type into the composer)
( seen=$b0; while true; do n=$(asks); if (( n > seen )); then seen=$n; sleep 1; xdotool key y; fi; sleep 0.4; done ) &
APPROVER=$!
PIDS+=("$APPROVER")
focus_term
task "check pwd" "Printed" 90 && pass "B: task finished with approvals" || fail "B: not finished"
kill "$APPROVER" 2>/dev/null
nb=$(( $(asks) - b0 ))
(( nb == 2 )) && pass "B: two cards: the click, then typing + running pwd (its Enter covered)" || fail "B: $nb cards (want 2)"
ran_has '"pwd"' && pass "B: pwd ran" || fail "B: pwd did not run"
shot B1-done

# ───────────── C. full autopilot, this task only ─────────────
"$BIN" --autonomy full >/dev/null 2>&1
ui_wait_text "Turn on full autopilot" 20 && pass "C: --autonomy full opens the confirmation" || fail "C: no confirmation for full autopilot"
settle 1
ui_text "delete or overwrite files" && pass "C: the warning is shown the first time" || fail "C: no warning"
ui_find --role button "Turn on full autopilot" >/dev/null && fail "C: the confirm button is usable before 'I understand'" || pass "C: confirm disabled until 'I understand' is ticked"
assert_contains "C: nothing turned on before confirming" "$(sget safety.autonomy)" '"supervised"'
shot C0-warning
ui_tap --role "check box" "I understand" || ui_tap --role checkbox "I understand" || fail "C: no 'I understand' checkbox"
ui_tap --role button "Turn on full autopilot" && pass "C: confirmed deliberately" || fail "C: confirm button"
for _ in $(seq 40); do [[ "$(sget safety.autonomy)" == *full* ]] && break; sleep 0.25; done
assert_contains "C: full autopilot on" "$(sget safety.autonomy)" '"full"'
assert_contains "C: scope this task only" "$(sget safety.fullAutopilot.scope)" '"task"'
ui_wait 10 --role button "Full autopilot · this task" >/dev/null && pass "C: header badge visible" || fail "C: no header badge"
shot C1-badge
c0="$(asks)"
focus_term
panel_send "clean the scratch folder"
wait_audit tool-call "Press Enter" 60 || true
sleep 1
shot C2-overlay-running
wait_audit done "scratch folder is deleted" 60 && pass "C: destructive task finished" || fail "C: not finished"
(( $(asks) == c0 )) && pass "C: no card at all in full autopilot" || fail "C: $(( $(asks) - c0 )) card(s)"
[[ ! -e "$TH/scratch" ]] && pass "C: rm -rf ~/scratch ran (throw-away folder)" || fail "C: scratch still there"
assert_contains "C: audit records the level" "$(audit autonomy)" "Autonomy: full"
assert_contains "C: audit records the command" "$(audit tool-call)" "Press Enter"
for _ in $(seq 40); do [[ "$(sget safety.autonomy)" == *semi* ]] && break; sleep 0.25; done
assert_contains "C: this task only → back to semi-autopilot" "$(sget safety.autonomy)" '"semi"'
assert_contains "C: the return is audited" "$(audit autonomy)" "Full autopilot ended"
ui_find --role button "Full autopilot · this task" >/dev/null && fail "C: badge still shown" || pass "C: badge gone"
shot C3-returned
mkdir -p "$TH/scratch"; echo g >"$TH/scratch/g"
c1="$(asks)"
focus_term
panel_send "delete g"
for _ in $(seq 240); do (( $(asks) > c1 )) && break; sleep 0.25; done
(( $(asks) > c1 )) && pass "C: the next destructive command asks again (semi)" || fail "C: no card after the return"
settle 1; xdotool key n
wait_audit done "denied" 60 || true

# ───────────── D. full autopilot until turned off: takeover and Stop ─────────────
"$BIN" --autonomy full >/dev/null 2>&1
ui_wait 20 --role button "Turn on full autopilot" >/dev/null || fail "D: no confirmation"
ui_text "delete or overwrite files" && fail "D: the long warning came back" || pass "D: the warning is shown only once"
ui_tap --role radio "Until I turn it off" || fail "D: no scope choice"
ui_tap --role button "Turn on full autopilot" || fail "D: confirm"
for _ in $(seq 40); do [[ "$(sget safety.fullAutopilot.scope)" == *until-off* ]] && break; sleep 0.25; done
assert_contains "D: until turned off" "$(sget safety.fullAutopilot.scope)" '"until-off"'
focus_term
panel_send "slow clicks"
base="$(count_audit tool-call Click)"
for _ in $(seq 120); do (( $(count_audit tool-call Click) > base )) && break; sleep 0.25; done
for i in $(seq 70); do xdotool mousemove $((1500 + (i % 5) * 9)) $((900 + (i % 3) * 7)); sleep 0.1; done
wait_audit takeover "" 20 && pass "D: takeover still pauses in full autopilot" || fail "D: no takeover"
settle 1
shot D1-takeover
ui_tap --role button --exact Stop && pass "D: Stop clicked" || fail "D: no Stop button"
wait_audit stop "" 20 && pass "D: Stop still stops in full autopilot" || fail "D: no stop"
n1="$(chat_count)"; sleep 4
[[ "$n1" == "$(chat_count)" ]] && pass "D: no model call after Stop" || fail "D: model called after Stop"
assert_contains "D: still full autopilot (until turned off)" "$(sget safety.autonomy)" '"full"'

# ───────────── E. the control in several languages ─────────────
L() { python3 -I "$E2E_ROOT/e2e/lib/locale_get.py" "$E2E_ROOT" "$@"; }
for pair in de:Deutsch ar:العربية ja:日本語 fr:Français en:English; do
  code="${pair%%:*}"; lang="${pair#*:}"
  "$BIN" --settings general >/dev/null 2>&1; sleep 1.5
  wait_window '^OpenDive Settings$' 20 && SETTINGS="$WIN_ID"
  ui_language "$lang" || fail "E: could not pick $lang"
  sleep 2
  xdotool windowminimize "$SETTINGS" 2>/dev/null; sleep 0.8
  pill="$(L "$code" panel autonomy.pill level=autonomy.levels.full)"
  ui_wait 10 --in OpenDive --role button --exact "$pill" >/dev/null && pass "E($code): pill “$pill”" || fail "E($code): pill not found ($pill)"
  ui_wait 5 --in OpenDive --role button --exact "$(L "$code" panel autonomy.badgeScope.until-off)" >/dev/null && pass "E($code): header badge" || fail "E($code): no header badge"
  shot "E-$code-panel"
  ui_tap --in OpenDive --role button --exact "$pill" && settle 0.8
  ui_wait 5 --in OpenDive --role radio "$(L "$code" panel autonomy.levels.supervised)" >/dev/null && pass "E($code): the chooser lists the levels" || fail "E($code): chooser not shown"
  shot "E-$code-menu"
  ui_tap --in OpenDive --role button --exact "$pill" >/dev/null # closes it
done
"$BIN" --autonomy semi >/dev/null 2>&1; sleep 1
assert_contains "E: --autonomy semi turns full autopilot off at once" "$(sget safety.autonomy)" '"semi"'
e2e_finish
