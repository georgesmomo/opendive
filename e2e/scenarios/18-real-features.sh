#!/usr/bin/env bash
# Scenario 18 — the main features with the REAL OpenAI API (French UI, gpt-5.4-mini by default), driven
# by clicks and typing like a user. Not in scripts/e2e.sh: run scripts/e2e-real-features.sh through the
# key wrapper. The app only has a placeholder key; e2e/real-model/openai-proxy.mjs adds the real one and
# caps the number of calls (REAL_MAX_CALLS, default 90).
#   Agir (type, open an app + click, scroll) · Guider (annotations, no click) · Demander (answer, no
#   action) · a skill (/explain) · a confirmation (Avant chaque action → Autoriser) · the session budget
#   stop · the model-issue banner "Corriger" button.
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
export LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr
MODEL="${REAL_MODEL:-gpt-5.4-mini}"
PORT="${REAL_PORT:-18961}"
SJ="$XDG_DATA_HOME/dev.opendive.app/settings.json"
SW='OpenDive Settings'
[[ -n "${OPENAI_API_KEY:-}" ]] || { echo "needs OPENAI_API_KEY (key wrapper)"; exit 2; }
(cd "$E2E_ROOT" && exec node e2e/real-model/openai-proxy.mjs --port "$PORT" --log "$OUT/proxy.jsonl" --max-calls "${REAL_MAX_CALLS:-90}") >"$OUT/proxy.out" 2>&1 &
PIDS+=("$!")
unset OPENAI_API_KEY
for _ in $(seq 40); do grep -q "openai proxy on" "$OUT/proxy.out" 2>/dev/null && break; sleep 0.25; done

tpl="$(<"$E2E_ROOT/e2e/real-model/settings.openai.template.json")"
tpl="${tpl//__MODEL__/$MODEL}"; tpl="${tpl//__PORT__/$PORT}"; tpl="${tpl//__LANG__/fr}"
mkdir -p "$XDG_DATA_HOME/dev.opendive.app" "$XDG_CONFIG_HOME/dev.opendive.app"
printf '%s' "$tpl" >"$SJ"
printf '{"secrets":{"openai-test":"sk-proxy-placeholder"}}' >"$XDG_CONFIG_HOME/dev.opendive.app/secrets.json"
chmod 600 "$XDG_CONFIG_HOME/dev.opendive.app/secrets.json"

gnome-text-editor --standalone --ignore-session >"$OUT/editor.log" 2>&1 &
PIDS+=("$!")
wait_window 'Text Editor|Éditeur de texte|New Document|Nouveau document' 40 || { fail "text editor never mapped"; e2e_finish; }
EDITOR="$WIN_ID"; xdotool windowmove "$EDITOR" 1000 640 windowsize "$EDITOR" 900 420
app_start
wait_window '^OpenDive$' 60 || { tail -20 "$OUT/app.log"; fail "panel never mapped"; e2e_finish; }
PANEL="$WIN_ID"; sleep 6
xdotool windowmove "$PANEL" 1470 24; sleep 1

calls() { grep -c '"call"' "$OUT/proxy.jsonl" 2>/dev/null || echo 0; }
editor_text() { "$UI_SNAP" --scope screen --max-nodes 1500 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" --one-line textbox | grep -v "Message à OpenDive" | cut -f3- | tr '\n' ' '; }
page() {
  local s
  [[ -n "$(mapped "^$SW\$")" ]] || { "$BIN" --settings >/dev/null 2>&1; wait_window "^$SW\$" 20; sleep 2; }
  s="$(mapped "^$SW\$")"; xdotool windowmove "$s" 0 0 windowactivate "$s" 2>/dev/null; sleep 0.8
  ui_tap --in "$SW" --role button --exact "$1"; sleep 1.2
}
stap() {
  ui_find --max-y 712 --in "$SW" "$@" >/dev/null || { xdotool mousemove 520 420 click --repeat 20 --delay 15 4; sleep 0.4; }
  UI_SEEK_MAX_Y=712 ui_seek 520 420 --in "$SW" "$@"
}
pick() { stap --role combobox "$1"; sleep 0.5; ui_tap --role listitem --exact "$2"; sleep 1; }
close_settings() { local s; s="$(mapped "^$SW\$")"; [[ -n "$s" ]] && xdotool windowactivate --sync "$s" key alt+F4 2>/dev/null; sleep 1; }
mode() { ui_tap --role radio --exact "$1"; sleep 0.5; }
run() { # run TEXT [timeout]: the user is in the editor, then sends TEXT; waits for done / blocked / error
  local d0 b0 e0 t=${2:-180}; d0=$(count_audit done); b0=$(count_audit blocked); e0=$(count_audit error)
  A0=$(audit | wc -l)
  local u0 try; u0=$(count_audit user-message)
  for try in 1 2; do
    xdotool windowactivate --sync "$EDITOR" 2>/dev/null; sleep 0.4
    # the composer by the panel's geometry: after the panel was moved, its accessible boxes were seen
    # ~45 px off (the click landed on « Agir » and the text was lost)
    PANEL="$(mapped '^OpenDive$')"; panel_click_composer; ui_type "$1"; ui_key Return
    for _ in $(seq 10); do (( $(count_audit user-message) > u0 )) && break 2; sleep 0.5; done
    # seen twice with the real model (never with the simulated one): the message did not leave
    log "SEND LOST (try $try): '$1' — composer: $("$UI_SNAP" --scope screen --max-nodes 2500 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" --one-line textbox | grep 'Message à' | cut -f3-)"
    shot "send-lost-$try-$(count_audit user-message)"
    echo "SEND LOST $1" >>"$OUT/send-lost.txt"
    panel_click_composer; ui_key ctrl+a; ui_key BackSpace
  done
  for _ in $(seq $((t * 2))); do
    (( $(count_audit done) > d0 || $(count_audit blocked) > b0 || $(count_audit error) > e0 )) && break
    # a real model may declare an ordinary action sensitive: the user approves it (except in the
    # confirmation part, which looks at the card itself)
    if ui_find --role button "Autoriser" >/dev/null; then
      [[ -n "${NO_APPROVE:-}" ]] && return 0
      APPROVED=$((${APPROVED:-0} + 1)); ui_tap --role button "Autoriser"
    fi
    # a text-only answer ends without `done` (Demander): back to Prêt with a new assistant message
    (( $(audit | wc -l) > A0 + 1 )) && audit | tail -1 | grep -q "^assistant-message" && ui_text 'Prêt' && break
    sleep 0.5
  done
  settle 2
}
since() { audit | tail -n +$((A0 + 1)); }   # audit lines of the last run

# ── Agir ──
run "Dans l'éditeur de texte, écris exactement : Bonjour à tous, ceci est un essai."
shot 01-act-type
assert_contains "Agir: the real model typed the sentence (accents) into the editor" "$(editor_text)" "Bonjour à tous, ceci est un essai."
run "Ouvre la calculatrice (gnome-calculator) et calcule 7 × 6 en cliquant sur ses boutons." 240
shot 02-act-calculator
since | grep -c "tool-call" | xargs -I{} echo "calculator task tool calls: {}"
since | grep -q "tool-call	Open" && pass "Agir: open_app used" || fail "Agir: no open_app"
since | grep -q "tool-call	Click" && pass "Agir: click used" || fail "Agir: no click"
ui_text "42" && pass "Agir: the calculator shows 42" || fail "Agir: 42 not visible"
run "Reviens dans la fenêtre de l'éditeur de texte, appuie sur Ctrl+Fin, puis fais défiler sa page vers le bas. N'écris rien."
since | grep -E "tool-call" | cut -f2 | tr '\n' ';'; echo
since | grep -qE "tool-call	(Focus|Click|Scroll|Press)" && pass "Agir: focus / scroll / keys used to come back" || fail "Agir: no focus/scroll/key action"

# ── Guider ──
mode "Guider"
run "Montre-moi où se trouve le menu principal de l'éditeur de texte."
shot 03-guide
since | grep -q "tool-call	Show" && pass "Guider: annotations drawn on screen" || fail "Guider: no annotation"
since | grep -qE "tool-call	(Click|Type|Press|Scroll|Drag)" && fail "Guider: the agent acted" || pass "Guider: nothing clicked or typed"

# ── Demander ──
mode "Demander"
run "Qu'est-ce qui est écrit dans l'éditeur de texte ? Réponds en une phrase."
shot 04-ask
since | grep "assistant-message" | head -2
since | grep "assistant-message\|done" | grep -qi "bonjour" && pass "Demander: the answer quotes the editor text" || fail "Demander: answer does not mention the text"
since | grep -qE "tool-call	(Click|Type|Press|Scroll|Drag|Open)" && fail "Demander: the agent acted" || pass "Demander: no action"

# ── a skill ──
mode "Agir"
run "/explain"
shot 05-skill
since | grep -q "^skill" && pass "skill /explain activated" || fail "skill not activated"
since | grep -q "assistant-message\|done" && pass "skill /explain answered" || fail "skill gave no answer"

# ── confirmation ──
page "Sécurité"
pick "Demander confirmation" "Avant chaque action"
close_settings
DONE0=$(count_audit done)
NO_APPROVE=1 run "Dans l'éditeur de texte, ajoute à la fin le mot : Validé"
ui_wait_text "Autoriser cette action" 60 && pass "confirmation card shown for a real action" || fail "no confirmation card"
shot 06-confirm
# every action asks: approve each card until the task ends
for _ in $(seq 150); do
  (( $(count_audit done) > DONE0 )) && break
  ui_find --role button "Autoriser" >/dev/null && { ui_tap --role button "Autoriser"; sleep 1; }
  sleep 1
done
settle 2
assert_contains "Autoriser: the approved action really happened" "$(editor_text)" "Validé"
page "Sécurité"
pick "Demander confirmation" "Seulement pour les actions sensibles"

# ── budget ──
stap --role textbox --exact "Plafond par session"; ui_key ctrl+a; ui_type "0.01"; ui_key Tab; sleep 1
grep -o '"sessionUsd": *[^,}]*' "$SJ"
close_settings
c0=$(calls)
run "Dans l'éditeur de texte, écris : budget"
ui_wait_text "Plafond de dépense de la session atteint" 20 && pass "session budget: the task is stopped, explained in French" || fail "no budget stop"
log "calls during the budget task: $(( $(calls) - c0 ))"
shot 07-budget

# ── model issue banner: one-click fix ──
page "Modèles"
stap --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "gpt-realtime-mini"; ui_key Tab; sleep 2
close_settings
ui_wait 10 --role button "Corriger : utiliser" >/dev/null && pass "realtime orchestrator: the banner offers Corriger" || fail "no Corriger button"
shot 08-model-issue
ui_tap --role button "Corriger : utiliser"; sleep 2
grep -o '"orchestrator": *{[^}]*}' "$SJ"
grep -o '"orchestrator": *{[^}]*}' "$SJ" | grep -q realtime && fail "Corriger did not change the model" || pass "Corriger replaced the realtime model"
ui_find --role button "Corriger : utiliser" >/dev/null && fail "banner still shown" || pass "the banner is gone"
log "model calls in total: $(calls)"
e2e_finish
