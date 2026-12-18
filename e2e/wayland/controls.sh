#!/usr/bin/env bash
# GNOME Wayland: the most used panel controls, clicked through Mutter like a real mouse (INSIDE the
# sandbox; scripts/wayland-e2e.sh controls). French UI, simulated model e2e/handlers/controls.ts,
# native Wayland target app focused. Targets found by role + name (e2e/lib/ui.sh, wayland backend).
#   mode switcher · suggestion · question card (choice) · confirmation (Autoriser) · Pause / Reprendre /
#   Stop · Nouvelle conversation · model chip and the Réglages button open Settings.
source "$E2E_ROOT/e2e/wayland/lib.sh"
UI_SNAP="$EX/snapshot"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend wayland
# the app's GTK must talk to the AT-SPI bus, or its widgets are absent from the tree (as in journey.sh)
export NO_AT_BRIDGE=0 GTK_A11Y=atspi LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr
UI_WAIT=8
count() { audit "$1" | grep -cF -- "${2:-}" || true; }
send() { # the user is in the target app, clicks the panel's field, types, Entrée
  act '{"type":"click","at":{"x":300,"y":560}}'; sleep 0.5
  # click + keys in ONE input session, 62 px above the panel's bottom (see journey.sh: separate
  # RemoteDesktop sessions lose the panel's keyboard focus under Mutter)
  geom "$PANEL"
  local j; j=$(python3 -I -c 'import json,sys; print(json.dumps({"type":"type","text":sys.argv[1]}))' "$1")
  act "{\"type\":\"click\",\"at\":{\"x\":$((X + WIDTH / 2)),\"y\":$((Y + HEIGHT - 62))}}" sleep:300 "$j" sleep:300 '{"type":"key","combo":"Enter"}'
}

target_start || { fail "target window never became ready"; finish; }
mock_start e2e/handlers/controls.ts || { fail "mock LLM did not start"; finish; }
act '{"type":"click","at":{"x":300,"y":560}}'; sleep 0.5
app_start || { tail -20 "$OUT/app.log"; fail "panel never mapped"; finish; }
pass "panel mapped"
shot 01-panel
VER="$(<"$E2E_ROOT/VERSION")"
ui_wait 10 --role button "Version $VER" >/dev/null && pass "the panel header shows the version label (v$VER)" || fail "no version label in the panel header"
shot 01b-version

ui_tap --role radio --exact "Guider"; sleep 0.5
ui_text 'Guider" = "checked' && pass "mode switcher: Guider selected by a click" || fail "Guider not selected"
ui_tap --role radio --exact "Agir"; sleep 0.5
ui_text 'Agir" = "checked' && pass "mode switcher: back to Agir" || fail "Agir not selected"

send "QUESTION couleur"
for _ in $(seq 60); do ui_find --role button --exact "Bleu" >/dev/null && break; sleep 0.5; done
shot 02-question
ui_tap --role button --exact "Bleu"
wait_audit done "Bleu" 30 && pass "question card: a click on a choice answers" || fail "choice not received"

send "CONFIRM une action"
for _ in $(seq 60); do ui_find --role button "Autoriser" >/dev/null && break; sleep 0.5; done
shot 03-confirm
ui_tap --role button "Autoriser"
wait_audit done "autorisée" 30 && pass "confirmation card: Autoriser approves" || fail "Autoriser did not approve"

k0=$(count tool-call)
send "LENT tâche longue"
for _ in $(seq 60); do (( $(count tool-call) > k0 )) && break; sleep 0.5; done
ui_tap --role button --exact "Pause"
ui_wait_text "En pause" 10 && pass "Pause button pauses (status En pause)" || fail "Pause did not pause"
shot 04-paused
held=$(count tool-call); sleep 5
(( $(count tool-call) <= held + 1 )) && pass "nothing happens while paused" || fail "agent kept acting while paused"
ui_tap --role button --exact "Reprendre"; sleep 5
(( $(count tool-call) > held + 1 )) && pass "Reprendre: the task continues" || fail "Reprendre: no progress"
ui_tap --role button --exact "Stop"
wait_audit stop "" 15 && pass "Stop button stops the task" || fail "Stop did not stop"

# "Nouvelle conversation": the transcript of the three tasks above goes, the welcome screen comes back
# (a user bubble has no accessible text: the done card of the confirmation task stands for the conversation)
ui_text "Action autorisée et faite." && pass "the earlier conversation is in the transcript" || fail "transcript lost before the new-conversation click"
ui_tap --role button --exact "Nouvelle conversation"
ui_wait_text "Que puis-je faire pour vous" 10 && pass "Nouvelle conversation: the welcome screen is back" || fail "Nouvelle conversation: no welcome screen"
ui_text "Action autorisée et faite." && fail "Nouvelle conversation left the old transcript" || pass "Nouvelle conversation: the transcript is empty"
shot 04b-new-conversation

ui_tap --role button "Modèle : agent-model"
wait_window '^OpenDive Settings$' 20 && pass "model chip opens Settings" || fail "model chip: no Settings"
shot 05-settings
finish
