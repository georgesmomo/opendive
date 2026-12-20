#!/usr/bin/env bash
# Scenario 11 — the user journey, driven only through what a user sees and does (French desktop).
#   first launch (empty profile): English by default → Français chosen on the first screen of the
#   onboarding (live switch) → provider + key typed in the UI → models → finish, all in French
#   → task in the text editor (accents) while the hand keeps moving after Send → follow-up → question
#   → panel window controls (pin, minimise/--toggle, tray/--show, collapse/expand, drag to an edge)
#   → Settings: theme and language changed, kept after a restart.
# Elements are found in the accessibility tree by role + name (e2e/lib/ui.sh), never by pixel offsets.
#
# JOURNEY_PROVIDER=mock (default): simulated OpenAI-compatible server (e2e/handlers/journey.ts), fast.
# JOURNEY_PROVIDER=openai: the REAL OpenAI API. Needs OPENAI_API_KEY in the environment (use the key
#   wrapper); a local relay (e2e/real-model/openai-proxy.mjs) adds it to the requests, the app only ever
#   sees a placeholder key typed in the onboarding. JOURNEY_MODEL=gpt-5.4-mini (Economy preset, default)
#   or gpt-6.1-terra (the recommended default). JOURNEY_MAX_CALLS caps the model calls (default 30).
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
PROVIDER="${JOURNEY_PROVIDER:-mock}"
MODEL="${JOURNEY_MODEL:-gpt-5.4-mini}"
SENTENCES="L'été à Noël, ça a été très réussi. Où est passé le garçon ?"
THIRD="Merci beaucoup, à bientôt !"
SJ="$XDG_DATA_HOME/dev.opendive.app/settings.json"
fr_env=(LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr)

# ── provider side ──
if [[ "$PROVIDER" == openai ]]; then
  [[ -n "${OPENAI_API_KEY:-}" ]] || { echo "JOURNEY_PROVIDER=openai needs OPENAI_API_KEY (run through the key wrapper)"; exit 2; }
  PORT="${JOURNEY_PORT:-18951}"
  (cd "$E2E_ROOT" && exec node e2e/real-model/openai-proxy.mjs --port "$PORT" --log "$OUT/proxy.jsonl" --max-calls "${JOURNEY_MAX_CALLS:-30}") >"$OUT/proxy.out" 2>&1 &
  PIDS+=("$!")
  unset OPENAI_API_KEY # never reaches the app
  for _ in $(seq 40); do grep -q "openai proxy on" "$OUT/proxy.out" 2>/dev/null && break; sleep 0.25; done
  APP_ENV=("${fr_env[@]}" "OPENDIVE_TEST_URL_REWRITE=https://api.openai.com=>http://127.0.0.1:$PORT")
else
  mock_start journey --no-seed
  APP_ENV=("${fr_env[@]}")
fi

start_app() {
  env "${APP_ENV[@]}" "$BIN" >>"$OUT/app.log" 2>&1 &
  APP_PID=$!; PIDS+=("$APP_PID")
  wait_window '^OpenDive$' 60 || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; e2e_finish; }
  PANEL="$WIN_ID"
  sleep "${BOOT_WAIT:-5}"
}
wm_state() { xprop -id "$PANEL" _NET_WM_STATE 2>/dev/null; }
win_state() { xprop -id "$PANEL" WM_STATE 2>/dev/null | grep -o "Iconic\|Normal\|Withdrawn" | head -1; }
send() { # send TEXT: click the composer, type, click Send (like a user)
  ui_tap --role textbox "Message à OpenDive" || return 1
  ui_type "$1"
  ui_tap --role button --exact "Envoyer"
}
editor_text() { "$UI_SNAP" --scope screen --max-nodes 900 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" textbox | grep -v "Message à OpenDive" | tr '\n' ' '; }

# ── 1. first launch → onboarding ──
gnome-text-editor --standalone --ignore-session >"$OUT/editor.log" 2>&1 &
PIDS+=("$!")
wait_window 'Text Editor|Éditeur de texte|New Document|Nouveau document' 40 || { fail "text editor never mapped"; e2e_finish; }
EDITOR="$WIN_ID"; xdotool windowmove "$EDITOR" 40 300 windowsize "$EDITOR" 760 520
start_app
shot 01-first-launch
# English by default, even on this French desktop; the user switches to French on the first screen
# of the set-up and the rest of the journey is in French (which proves the switch).
ui_wait_text "Connect a model to get started" 20 && pass "first launch on a French desktop is in English" || fail "no English set-up prompt on first launch"
ui_text "Connectez un modèle" && fail "French text on a fresh profile"
ui_tap --role button --exact "Set up"
wait_window '^OpenDive Settings$' 30 && pass "Set up opens Settings" || { fail "Settings did not open"; e2e_finish; }
SETTINGS="$WIN_ID"; sleep 2
eval "$(xdotool getwindowgeometry --shell "$PANEL" | sed 's/^/P_/')"; eval "$(xdotool getwindowgeometry --shell "$SETTINGS" | sed 's/^/S_/')"
if (( S_Y >= P_Y + P_HEIGHT || S_Y + S_HEIGHT <= P_Y || S_X >= P_X + P_WIDTH || S_X + S_WIDTH <= P_X )); then
  pass "the Settings window opens clear of the (always on top) panel"
else fail "Settings window under the panel (panel $P_X,$P_Y ${P_WIDTH}x$P_HEIGHT, settings $S_X,$S_Y ${S_WIDTH}x$S_HEIGHT)"; fi
shot 02-get-started
ui_wait 10 --role button "Let's start" >/dev/null && ui_language_is en && pass "the wizard opens in English with the language choice on its first screen (English checked)" || fail "no English wizard / language choice"
ui_language fr
ui_wait 10 --role button "C'est parti" >/dev/null && pass "choosing Français in the wizard switches Settings to French live" || fail "Settings not French after choosing Français"
ui_wait_text "Connectez un modèle pour commencer" 10 && pass "the panel follows the switch live" || fail "panel not French after the switch"
for _ in $(seq 20); do grep -q '"languageSet": *true' "$SJ" 2>/dev/null && break; sleep 0.25; done
grep -q '"languageSet": *true' "$SJ" && grep -q '"language": *"fr"' "$SJ" && pass "the choice is saved (language fr, languageSet)" || fail "language choice not saved"
shot 02b-get-started-fr
ui_tap --role button "C'est parti"
if [[ "$PROVIDER" == openai ]]; then
  ui_tap --role button "OpenAI Nécessite"
  ui_tap --role textbox --exact "Clé API"; ui_type "sk-placeholder-typed-by-the-user"
else
  ui_tap --role button "Compatible OpenAI"
  ui_tap --role textbox --exact "URL de base"; ui_key ctrl+a; ui_type "$MOCK_BASE"
  ui_tap --role textbox --exact "Clé API"; ui_type "sk-e2e-secret"
fi
ui_tap --role button "Enregistrer la clé"
ui_wait 10 --role button --exact "Remplacer" >/dev/null && pass "key saved from the UI (Remplacer offered)" || fail "key not saved"
shot 03-key
ui_tap --role button --exact "Suivant"
ui_wait_text "Connecté" 30 && pass "connection test passes" || fail "connection test did not pass"
shot 04-test
ui_tap --role button --exact "Suivant"
sleep 1.5
if [[ "$PROVIDER" == openai ]]; then
  [[ "$MODEL" == gpt-5.4-mini ]] && ui_tap --role button "Économique"
else
  # an OpenAI-compatible server has no recommended models: the user picks the provider, then a model
  if ui_text 'Choisir un fournisseur'; then
    ui_tap --role combobox "Orchestrateur - Fournisseur"; ui_tap --role listitem "OpenAI-compatible"; sleep 1
  fi
  ui_tap --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "agent-model"; ui_key Tab
fi
shot 05-models
UI_SEEK_MAX_Y=$((S_Y + S_HEIGHT - 10)) ui_seek $((S_X + S_WIDTH / 2 + 100)) $((S_Y + 400)) --role button --exact "Suivant"; sleep 1
wseek() { UI_SEEK_MAX_Y=$((S_Y + S_HEIGHT - 10)) ui_seek $((S_X + S_WIDTH / 2 + 100)) $((S_Y + 400)) --role button --exact "$1"; sleep 1; }
wseek "Suivant"      # permissions → autonomy
wseek "Suivant"      # autonomy → shortcuts (the autonomy step is taller: the footer may be below the fold)
wseek "Terminer"
ui_wait 15 --role button "Ouvrir le panneau" >/dev/null && pass "onboarding finished (last step shown)" || fail "no final onboarding step"
shot 06-done
for _ in $(seq 40); do grep -q '"onboardingDone": *true' "$SJ" 2>/dev/null && break; sleep 0.25; done
grep -q '"onboardingDone": *true' "$SJ" && pass "onboarding saved" || fail "onboardingDone not saved"
assert_not_contains "settings.json holds no key" "$(cat "$SJ")" "sk-"
ui_tap --role button "Ouvrir le panneau"; sleep 1.5
[[ -z "$(mapped '^OpenDive Settings$')" ]] && pass "Settings closes when the set-up is finished" || fail "Settings still open after 'Ouvrir le panneau'"

# ── 2. task with accents; the hand keeps moving right after Send ──
xdotool windowactivate "$EDITOR" 2>/dev/null; sleep 0.5
xdotool mousemove 400 550 click 1; sleep 0.3   # the user was typing in the editor
send "Dans l'éditeur de texte, écris exactement ces deux phrases : $SENTENCES"
ui_move 300 700; ui_wiggle; ui_move 1300 500; ui_wiggle
shot 07-just-sent
wait_audit done "" "${TASK_WAIT:-180}" && pass "task 1 finished" || fail "task 1 did not finish"
settle 2
shot 08-task1-done
assert_contains "the editor shows the two accented sentences" "$(editor_text)" "$SENTENCES"
(( $(count_audit takeover) == 0 )) && pass "moving the mouse after sending did not pause the task" || fail "a takeover was recorded after the user's own move"
ui_text "étapes" && pass "the done card shows steps and duration" || fail "no done card"
ui_text "Prêt" && pass "status back to Prêt" || fail "status not back to Prêt"

# follow-up in the same session
d0=$(count_audit done)
send "Ajoute à la fin du texte cette phrase : $THIRD"
for _ in $(seq $((${TASK_WAIT:-180} * 2))); do (( $(count_audit done) > d0 )) && break; sleep 0.5; done
(( $(count_audit done) > d0 )) && pass "follow-up finished" || fail "follow-up did not finish"
settle 1.5
assert_contains "the editor shows the third sentence" "$(editor_text)" "Merci beaucoup"
shot 09-followup

# a question: answered, nothing touched
calls0=$(count_audit tool-call); a0=$(count_audit assistant-message)
send "Combien de phrases contient le document ? Réponds sans rien toucher."
for _ in $(seq 120); do (( $(count_audit assistant-message) > a0 )) && break; sleep 0.5; done
(( $(count_audit assistant-message) > a0 )) && pass "the question got an answer" || fail "no answer to the question"
settle 1.5
acting=$(audit tool-call | tail -n +$((calls0 + 1)) | grep -cE "Click|Type|Press|Scroll|Drag" || true)
(( acting == 0 )) && pass "nothing was clicked or typed for the question" || fail "the agent acted ($acting) for a question"
shot 10-question

# ── 4. window controls ──
ui_tap --role button "Ne plus garder au premier plan"
[[ "$(wm_state)" != *ABOVE* ]] && pass "unpin: no longer always on top" || fail "unpin: still ABOVE"
ui_tap --role button "Garder au premier plan"
[[ "$(wm_state)" == *ABOVE* ]] && pass "pin: always on top again" || fail "pin: not ABOVE"
ui_tap --role button "Réduire dans la barre des tâches"; sleep 1
[[ "$(win_state)" == Iconic ]] && pass "minimise" || fail "minimise: state $(win_state)"
"$BIN" --toggle >/dev/null 2>&1; sleep 1.5
[[ "$(win_state)" == Normal ]] && pass "--toggle restores a minimised panel" || fail "--toggle: state $(win_state)"
ui_tap --role button "Masquer dans la zone de notification"; sleep 1
[[ -z "$(mapped '^OpenDive$')" ]] && pass "hide to tray" || fail "hide to tray: still mapped"
"$BIN" --show >/dev/null 2>&1; sleep 1.5
[[ -n "$(mapped '^OpenDive$')" ]] && pass "--show brings it back" || fail "--show: not mapped"
PANEL="$(mapped '^OpenDive$')"
ui_tap --role button --exact "Masquer la conversation"; sleep 1
h1=$(xdotool getwindowgeometry --shell "$PANEL" | grep HEIGHT | cut -d= -f2)
ui_tap --role button --exact "Afficher la conversation"; sleep 1
h2=$(xdotool getwindowgeometry --shell "$PANEL" | grep HEIGHT | cut -d= -f2)
(( h2 > h1 )) && pass "collapse / expand ($h1 → $h2 px)" || fail "collapse/expand heights $h1 / $h2"
eval "$(xdotool getwindowgeometry --shell "$PANEL")"
ui_drag $((X + 90)) $((Y + 20)) 3 1075
eval "$(xdotool getwindowgeometry --shell "$PANEL")"
(( X >= 0 && Y >= 0 && X + WIDTH <= 1920 && Y + HEIGHT <= 1080 )) && pass "dragged to the bottom-left corner, still fully on screen ($X,$Y)" || fail "panel off screen after drag: $X,$Y ${WIDTH}x$HEIGHT"
shot 11-dragged

# ── 5. settings: theme + language, kept after a restart ──
ui_tap --role button --exact "Réglages"
wait_window '^OpenDive Settings$' 20 || fail "Settings did not reopen"
sleep 1.5
ui_tap --role button --exact "Général"
ui_tap --role combobox "Thème"; ui_tap --role listitem --exact "Sombre"
ui_language en
ui_wait_text "Models" 10 && pass "language switched to English live" || fail "no English after switching"
ui_wait 10 --role textbox --exact "Message to OpenDive" >/dev/null && pass "the panel follows the switch to English" || fail "panel not English after the switch"
shot 12-dark-english
ui_language fr
ui_wait_text "Modèles" 10 && pass "back to French" || fail "French not restored"
xdotool key --window "$(mapped '^OpenDive Settings$')" alt+F4 2>/dev/null; sleep 1
kill "$APP_PID" 2>/dev/null; sleep 2
start_app
grep -q '"theme": *"dark"' "$SJ" && pass "theme saved" || fail "theme not saved"
ui_wait 15 --role textbox --exact "Message à OpenDive" >/dev/null && pass "French UI after restart" || fail "UI not French after restart"
shot 13-after-restart
[[ "$PROVIDER" == openai ]] && log "model calls: $(grep -c '"call"' "$OUT/proxy.jsonl" 2>/dev/null)"
e2e_finish
