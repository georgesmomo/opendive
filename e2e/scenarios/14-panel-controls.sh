#!/usr/bin/env bash
# Scenario 14 — every control of the panel, clicked like a user (French UI, simulated model
# e2e/handlers/controls.ts). Targets are found by role + accessible name in the accessibility tree.
#   empty state suggestions · mode switcher (and what the model is offered) · composer: Enter,
#   Shift+Enter, history arrows, empty send, `/` skills menu · step details · question card (choice and
#   typed answer) · confirmation card (Autoriser / Refuser buttons) · Pause / Reprendre / Stop buttons ·
#   double Échap · `--stop` · error card (Réessayer, Ouvrir les réglages) · done card + usage line ·
#   model chip → Settings › Modèles · every agent tool family once (OUTILS).
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
export LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr

composer_value() { "$UI_SNAP" --scope screen --max-nodes 2500 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" --one-line textbox | grep "Message à OpenDive" | cut -f3-; }
clear_composer() { ui_tap --role textbox "Message à OpenDive"; ui_key ctrl+a; ui_key BackSpace; sleep 0.3; }
send() { ui_tap --role textbox "Message à OpenDive" || return 1; ui_type "$1"; ui_tap --role button --exact "Envoyer"; }
last_tools() { tail -1 "$OUT/chat.jsonl" | python3 -I -c 'import json,sys; print(",".join(json.loads(sys.stdin.read())["toolNames"]))'; }
wait_done_count() { # wait_done_count N [timeout]
  local i; for ((i = 0; i < ${2:-60} * 2; i++)); do (( $(count_audit done) >= $1 )) && return 0; sleep 0.5; done; return 1
}
close_settings() { local s; s="$(mapped '^OpenDive Settings$')"; [[ -n "$s" ]] && xdotool windowactivate --sync "$s" key alt+F4 2>/dev/null; sleep 1; [[ -z "$(mapped '^OpenDive Settings$')" ]] || log "Settings still open after Alt+F4"; }

gnome-text-editor --standalone --ignore-session >"$OUT/editor.log" 2>&1 &
PIDS+=("$!")
wait_window 'Text Editor|Éditeur de texte|New Document|Nouveau document' 40 || { fail "text editor never mapped"; e2e_finish; }
EDITOR="$WIN_ID"; xdotool windowmove "$EDITOR" 40 300 windowsize "$EDITOR" 680 520
e2e_start controls
shot 01-empty

# ── version: always visible next to the name (collapsed bar here, expanded below), equal to the manifest ──
VER="$(<"$E2E_ROOT/VERSION")"
LINE="$("$BIN" --version)"
[[ "$LINE" == "OpenDive $VER ("* ]] && pass "opendive --version prints the build line ($LINE)" || fail "--version printed: $LINE"
[[ "$("$BIN" -V)" == "$LINE" ]] && pass "-V prints the same line" || fail "-V differs from --version"
helptext="$("$BIN" --help 2>&1)"
[[ "$helptext" == *"--version"* && "$helptext" == *"-V"* ]] && pass "--help mentions --version and -V" || fail "--help does not mention --version: ${helptext:0:200}"
pipeerr="$( { "$BIN" --help | head -1 >/dev/null; } 2>&1 )"
[[ "$pipeerr" != *panicked* ]] && pass "--help into a closed pipe does not panic" || fail "--help panicked on a closed pipe: ${pipeerr:0:200}"
[[ "$(head -1 "$OUT/app.log")" == "$LINE" ]] && pass "the first line of the run's output is the build line" || fail "first line of app.log: $(head -1 "$OUT/app.log")"
logfile="$(find "$XDG_DATA_HOME" -name opendive.log 2>/dev/null | head -1)"
grep -q "$LINE" "$logfile" 2>/dev/null && pass "the log file's header carries the build line" || fail "no build line in the log file ($logfile)"
ui_wait 10 --role button "Version $VER" >/dev/null && pass "the collapsed bar shows the version label (v$VER)" || fail "no version label in the collapsed bar"
[[ "$(ui_find --role button "Version $VER" | cut -d' ' -f2)" -lt 70 ]] && pass "the label sits in the header row" || fail "the version label is not in the header"
for b in "Nouvelle conversation" "Réduire" "Réglages" "Masquer"; do ui_find --role button "$b" >/dev/null || fail "header button $b missing or pushed away by the version label"; done
shot 01b-version-collapsed
xy="$(ui_find --role button "Version $VER")"; set -- $xy; xdotool mousemove "$1" "$2"; sleep 1.2
shot 01c-version-tooltip
xdotool mousemove 900 700

# ── empty state + suggestions (the panel starts collapsed: show the conversation first) ──
ui_text "Que puis-je faire pour vous" && fail "the empty state is visible while collapsed" || pass "starts collapsed (compact bar)"
ui_tap --role button --exact "Afficher la conversation"
ui_wait_text "Que puis-je faire pour vous" 15 && pass "empty state shown in French" || fail "no empty state"
ui_find --role button "Version $VER" >/dev/null && pass "the expanded panel shows the version label too" || fail "no version label in the expanded panel"
shot 01d-version-expanded
ui_tap --role button "Version $VER"
wait_window '^OpenDive Settings$' 20 && pass "clicking the version label opens Settings" || fail "version label: Settings did not open"
sleep 2
ui_wait_text "Date de build" 10 && pass "… on the À propos page" || fail "the version label did not lead to À propos"
ui_text "$LINE" && pass "À propos shows the same build line as --version" || fail "À propos: build line differs from '$LINE'"
shot 01e-about-from-label
close_settings
ui_tap --role button "Ouvre la calculatrice et calcule"
v="$(composer_value)"
assert_contains "a suggestion fills the composer" "$v" "Ouvre la calculatrice"
(( $(count_audit user-message) == 0 )) && pass "a suggestion is not sent by itself" || fail "a suggestion was sent without Envoyer"
clear_composer

# ── mode switcher ──
ui_tap --role radio --exact "Guider"
ui_wait_text "Je vous montre où cliquer" 5 && pass "Guider: the lead text changes" || fail "Guider: lead text unchanged"
ui_text "Montre-moi comment changer le fond" && pass "Guider: guide examples shown" || fail "Guider: no guide examples"
shot 02-guide
send "bonjour en mode guide"
wait_done_count 1 30 || fail "guide task did not finish"
tools="$(last_tools)"; log "guide tools: $tools"
[[ ",$tools," != *",click,"* && ",$tools," != *",type_text,"* && ",$tools," == *",annotate,"* ]] && pass "Guider: model offered annotate but no click/type" || fail "Guider tools: $tools"
ui_tap --role radio --exact "Demander"
ui_text 'Demander" = "checked' && pass "Demander: the switcher shows it selected" || fail "Demander not selected"
send "bonjour en mode demander"
wait_done_count 2 30 || fail "ask task did not finish"
tools="$(last_tools)"; log "ask tools: $tools"
[[ ",$tools," != *",click,"* && ",$tools," != *",open_app,"* ]] && pass "Demander: no acting tool offered" || fail "Demander tools: $tools"
ui_tap --role radio --exact "Agir"
send "bonjour en mode agir"
wait_done_count 3 30 || fail "act task did not finish"
tools="$(last_tools)"
[[ ",$tools," == *",click,"* && ",$tools," == *",type_text,"* ]] && pass "Agir: acting tools offered again" || fail "Agir tools: $tools"
shot 03-modes

# ── done card + usage line ──
ui_text "1 étape ·" && pass "done card shows steps (singular) and duration" || fail "no done card / '1 étape' wrong"
# (the usage line "1 appel au modèle · 1.2K en entrée…" is inside the done card, whose accessible name is its
#  summary: it is checked on the screenshot 03-modes.png, not in the tree)

# ── composer keys ──
ui_tap --role textbox "Message à OpenDive"; ui_type "ligne A"; ui_key shift+Return; ui_type "ligne B"
v="$(composer_value)"
[[ "$v" == *"ligne A"*"ligne B"* ]] && pass "Shift+Entrée adds a line without sending" || fail "Shift+Enter: composer '$v'"
(( $(count_audit user-message) == 3 )) && pass "Shift+Entrée did not send" || fail "Shift+Enter sent the message"
clear_composer
ui_key Up; sleep 0.5
v="$(composer_value)"
assert_contains "Flèche haut recalls the last message" "$v" "bonjour en mode agir"
ui_key Up; sleep 0.5
v="$(composer_value)"
assert_contains "Flèche haut again goes further back" "$v" "bonjour en mode demander"
ui_key ctrl+End; ui_key Down; sleep 0.5
v="$(composer_value)"
assert_contains "Flèche bas comes back" "$v" "bonjour en mode agir"
clear_composer
xy="$(ui_find --any-state --role button --exact Envoyer)"; set -- $xy; ui_click "$1" "$2"; sleep 1
(( $(count_audit user-message) == 3 )) && pass "Envoyer with an empty composer sends nothing" || fail "an empty message was sent"
ui_tap --role textbox "Message à OpenDive"; ui_type "bonjour avec Entrée"; ui_key Return
wait_done_count 4 30 && pass "Entrée sends the message" || fail "Enter did not send"

# ── slash menu ──
ui_tap --role textbox "Message à OpenDive"; ui_type "/"
ui_wait 5 --role list --exact "Skills" >/dev/null && pass "/ opens the skills menu" || fail "no skills menu after /"
ui_text "/explain focus detail" && pass "the skills menu lists /explain" || fail "/explain not listed"
shot 04-slash
ui_key Down; ui_key Return; sleep 0.5
v="$(composer_value)"
[[ "$v" == /explain* ]] && pass "↓ then Entrée inserts the highlighted skill ($v)" || fail "slash insert: '$v'"
clear_composer
ui_type "/expl"; ui_key Escape; sleep 0.5
ui_find --role list --exact "Skills" >/dev/null && fail "Échap did not close the skills menu" || pass "Échap closes the skills menu"
clear_composer

# ── question card ──
send "QUESTION couleur"
ui_wait_text "OpenDive a besoin d’une précision" 20 && pass "question card shown" || fail "no question card"
shot 05-question
ui_tap --role button --exact "Bleu"
wait_audit done "Bleu" 30 && pass "a suggested answer (Bleu) reaches the model" || fail "choice answer not received"
send "QUESTION encore"
ui_wait_text "OpenDive a besoin d’une précision" 20 || fail "no second question card"
ui_tap --role textbox --exact "Votre réponse"; ui_type "Vert pomme"
ui_tap --role button --exact "Répondre"
wait_audit done "Vert pomme" 30 && pass "a typed answer (Répondre) reaches the model" || fail "typed answer not received"

# ── confirmation card buttons ──
send "CONFIRM une action"
ui_wait_text "Autoriser cette action" 20 && pass "confirmation card shown" || fail "no confirmation card"
shot 06-confirm
ui_tap --role button "Autoriser"
wait_audit done "autorisée" 30 && pass "Autoriser button approves" || fail "Autoriser did not approve"
send "CONFIRM encore"
ui_wait_text "Autoriser cette action" 20 || fail "no second confirmation card"
ui_tap --role button "Refuser"
wait_audit done "refusée" 30 && pass "Refuser button denies" || fail "Refuser did not deny"

# ── pause / resume / stop ──
wait_more_calls() { local n0=$1 i; for ((i = 0; i < 60; i++)); do (( $(count_audit tool-call) > n0 )) && return 0; sleep 0.5; done; return 1; }
k0=$(count_audit tool-call)
send "LENT tâche longue"
wait_more_calls "$k0" || fail "slow task did not start"
ui_tap --role button --exact "Pause"
ui_wait_text "En pause" 10 && pass "Pause button: status En pause" || fail "Pause: no paused status"
sleep 1; held=$(count_audit tool-call); sleep 6
(( $(count_audit tool-call) <= held + 1 )) && pass "nothing more happens while paused" || fail "agent kept acting while paused"
shot 07-paused
ui_tap --role button --exact "Reprendre"
sleep 6
(( $(count_audit tool-call) > held + 1 )) && pass "Reprendre: the task continues" || fail "Reprendre: no progress"
ui_tap --role button --exact "Stop"
wait_audit stop "" 15 && pass "Stop button stops the task" || fail "Stop button: no stop"
settle 2; ui_text "Prêt" && pass "status back to Prêt after Stop" || fail "status not Prêt after Stop"
s0=$(count_audit stop); k0=$(count_audit tool-call)
send "LENT encore"
wait_more_calls "$k0" || fail "second slow task did not start"
# the user clicks the panel (its status line, not the drag area) and presses Échap twice
xy="$(ui_find --role button --exact Stop)"; set -- $xy; xdotool mousemove $(($1 - 200)) "$2" click 1; sleep 0.2
xdotool key Escape; sleep 0.25; xdotool key Escape
for _ in $(seq 30); do (( $(count_audit stop) > s0 )) && break; sleep 0.5; done
(( $(count_audit stop) > s0 )) && pass "double Échap stops the task" || fail "double Escape: no stop"
s0=$(count_audit stop); k0=$(count_audit tool-call)
send "LENT par la ligne de commande"
wait_more_calls "$k0" || fail "third slow task did not start"
# the step counter of the status line ("Étape N · 0:01") has no accessible text: see 07b-third-task.png,
# it must read "Étape 1" (it used to add the steps of the stopped task before)
shot 07b-third-task
"$BIN" --stop >/dev/null 2>&1
for _ in $(seq 30); do (( $(count_audit stop) > s0 )) && break; sleep 0.5; done
(( $(count_audit stop) > s0 )) && pass "opendive --stop stops the task" || fail "--stop: no stop"

# ── error card ──
e0=$(count_audit error)
send "ERREUR fournisseur"
for _ in $(seq 120); do (( $(count_audit error) > e0 )) && break; sleep 0.5; done
(( $(count_audit error) > e0 )) && pass "provider error audited" || fail "no provider error"
settle 1.5
ui_text "Un problème est survenu" && pass "error card shown" || fail "no error card"
ui_text "eu une erreur interne" && pass "error card text in French (HTTP 500 explained)" || fail "error card text not the French server-error text"
shot 08-error
ui_tap --role button --nth -1 --exact "Réessayer"
wait_audit done "Récupéré" 30 && pass "Réessayer resends the task and it finishes" || fail "Réessayer did not recover"
assert_contains "Réessayer re-sent the task text" "$(audit user-message | tail -1)" "ERREUR fournisseur"
ui_tap --role button --nth -1 --exact "Ouvrir les réglages"
wait_window '^OpenDive Settings$' 20 && pass "error card: Ouvrir les réglages opens Settings" || fail "error card: Settings did not open"
close_settings

# ── model chip ──
ui_tap --role button "Modèle : agent-model"
wait_window '^OpenDive Settings$' 20 && pass "model chip opens Settings" || fail "model chip: Settings did not open"
sleep 2
ui_wait_text "Orchestrateur" 10 && pass "model chip opens the Modèles page" || fail "model chip: not on the Modèles page"
shot 09-models-page
close_settings

# ── every agent tool family ──
c0=$(count_audit done)
send "OUTILS tous les outils"
wait_done_count $((c0 + 1)) 120 && pass "the OUTILS task finished" || fail "OUTILS did not finish"
settle 2
shot 10-tools
chat tool-trace OUTILS >"$OUT/tool-trace.txt"
cat "$OUT/tool-trace.txt"
ed="$("$UI_SNAP" --scope screen --max-nodes 900 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" textbox | grep -v "Message à OpenDive" | tr '\n' ' ')"
log "editor: $ed"
assert_contains "click + type_text + press_key wrote in the editor" "$ed" "ligne1"
assert_contains "press_key Return made a new line" "$ed" "ligne2"
grep -q "^read_clipboard.*Presse-papiers OK" "$OUT/tool-trace.txt" && pass "write_clipboard then read_clipboard returns the text" || fail "read_clipboard did not return the written text"
for tl in screenshot list_windows focus_window click type_text press_key write_clipboard read_clipboard scroll move_mouse drag wait annotate clear_annotations open_app; do
  line="$(grep -m1 "^$tl	" "$OUT/tool-trace.txt")"
  if [[ -z "$line" ]]; then fail "tool $tl: never answered"
  elif grep -qiE "fail|error|erreur|not (supported|available)|unknown|outside|no window" <<<"$line"; then fail "tool $tl: ${line:0:200}"
  else pass "tool $tl ran (${line:${#tl}+1:80})"; fi
done
# step details: click a step line of the last task
ui_tap --role button "Annotations effacées"; sleep 0.5
# (the details text has no accessible name: the button's expanded state + screenshot 11-step-details.png)
"$UI_SNAP" --scope screen --max-nodes 4000 --summary 2>/dev/null | grep "Annotations effacées" | grep -q expanded && pass "a step line expands to show its details" || fail "step details did not open"
shot 11-step-details

# ── a model that cannot work: the banner above the composer ──
ui_tap --role button "Modèle : agent-model"
wait_window '^OpenDive Settings$' 20 || fail "Settings did not open for the model change"
sleep 2
ui_tap --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "gpt-realtime-mini"; ui_key Tab; sleep 2
ui_wait_text "modèle vocal temps réel" 10 && pass "a realtime model as orchestrator: the problem is explained" || fail "no explanation for a realtime orchestrator"
shot 12-model-issue
ui_tap --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "agent-model"; ui_key Tab; sleep 2
ui_text "modèle vocal temps réel" && fail "the model-issue banner stays after fixing the model" || pass "the banner goes away once the model is fixed"

# ── Settings › Historique: the audit log pages with "Charger plus" ──
ui_tap --role button --exact "Historique"; sleep 2
shot 13-history
if ui_wait 5 --role button --exact "Charger plus" >/dev/null; then
  # the filter only looks at the loaded rows: the very first message is not among the 100 newest
  ui_tap --role textbox --exact "Filtrer le texte"; ui_type "en mode guide"
  ui_wait_text "Rien à afficher" 5 && pass "the first page does not reach the oldest entry" || fail "the oldest entry is already on the first page (not enough rows)"
  ui_tap --role button --exact "Charger plus"; sleep 2
  ui_text "Rien à afficher" && fail "Charger plus loaded nothing older" || pass "Charger plus loads older entries (the first message is listed)"
  shot 14-history-more
else
  fail "no Charger plus button ($(audit | wc -l) audit rows)"
fi
close_settings

# ── after an update: "OpenDive a été mis à jour en X" is shown once, and its link leads to the notes ──
SETJ="$XDG_DATA_HOME/dev.opendive.app/settings.json"
restart_app() { kill "$APP_PID" 2>/dev/null; sleep 2; app_start; wait_window '^OpenDive$' 60 || fail "the panel never came back after the restart"; PANEL="$WIN_ID"; sleep 4; }
grep -q "\"lastSeenVersion\": *\"$VER\"" "$SETJ" && pass "the profile has the running version recorded (lastSeenVersion)" || fail "lastSeenVersion is not $VER in settings.json"
kill "$APP_PID" 2>/dev/null; sleep 2
python3 -I "$E2E_ROOT/e2e/lib/settings_set.py" "$SETJ" lastSeenVersion '"0.1.0"' >/dev/null
app_start; wait_window '^OpenDive$' 60 || fail "the panel never came back after the restart"; PANEL="$WIN_ID"; sleep 4
ui_wait_text "OpenDive a été mis à jour en $VER" 20 && pass "a profile that last ran 0.1.0 is told about the update" || fail "no update strip for a profile at 0.1.0"
shot 15-update-strip
ui_tap --role button --exact "Voir les nouveautés"
wait_window '^OpenDive Settings$' 20 && pass "the strip's link opens Settings" || fail "the strip's link did not open Settings"
sleep 2
ui_wait_text "Nouveautés de la version $VER" 10 && pass "… on À propos, with the notes of $VER" || fail "À propos: no release notes after the strip's link"
shot 16-notes
close_settings
sleep 1
ui_text "mis à jour en" && fail "the update strip stays after it was followed" || pass "the strip is gone once its link was followed"
for _ in $(seq 20); do grep -q "\"lastSeenVersion\": *\"$VER\"" "$SETJ" && break; sleep 0.25; done
grep -q "\"lastSeenVersion\": *\"$VER\"" "$SETJ" && pass "the new version is recorded" || fail "lastSeenVersion not updated"
restart_app
ui_text "mis à jour en" && fail "the update strip is shown again on the next start" || pass "not announced again on the next start"
e2e_finish
