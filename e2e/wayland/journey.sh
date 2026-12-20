#!/usr/bin/env bash
# GNOME Wayland journey (runs INSIDE the sandbox: scripts/wayland-e2e.sh journey). The user's desktop:
# GNOME Shell, OpenDive through XWayland, a native Wayland app (target.py). Every click and keystroke
# goes through Mutter's RemoteDesktop like a real mouse and keyboard; targets in OpenDive's panel are
# found in the accessibility tree (e2e/lib/ui.sh).
#   1. first launch (empty profile, French desktop): the panel, in English by default, asks to connect
#      a model, "Set up" opens Settings, "Français" is chosen on the first screen (live switch), and the
#      onboarding is clicked through in French in the UI: provider, key typed in the field,
#      connection test, models (economy preset with gpt-5.4-mini, otherwise the recommended
#      defaults), permissions, shortcuts, finish.
#   2. task in the native app while the hand moves right after Send (no pause) → done, text arrived
#   4. panel: minimise + --toggle, hide to tray + --show, collapse / expand
# JOURNEY_PROVIDER=mock (default, scripted model) | openai (real API through the local relay, needs
# OPENAI_API_KEY from the key wrapper; JOURNEY_MODEL, JOURNEY_MAX_CALLS as in scenario 11).
source "$E2E_ROOT/e2e/wayland/lib.sh"
UI_SNAP="$EX/snapshot"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend wayland
PROVIDER="${JOURNEY_PROVIDER:-mock}"
MODEL="${JOURNEY_MODEL:-gpt-5.4-mini}"
SENTENCE="Café déjà vu à Noël, ça marche très bien: 5€ ñ ü ö!"
count_audit() { audit "$1" | grep -cF -- "${2:-}" || true; }

# accessibility on (the sandbox shell runs with NO_AT_BRIDGE=1), French desktop
export NO_AT_BRIDGE=0 GTK_A11Y=atspi LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr
dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus org.a11y.Bus.GetAddress >/dev/null 2>&1 || log "no AT-SPI bus"

target_start || { fail "target window never became ready"; finish; }
if [[ "$PROVIDER" == openai ]]; then
  [[ -n "${OPENAI_API_KEY:-}" ]] || { echo "JOURNEY_PROVIDER=openai needs OPENAI_API_KEY"; exit 2; }
  PORT="${JOURNEY_PORT:-18952}"
  (cd "$E2E_ROOT" && exec node e2e/real-model/openai-proxy.mjs --port "$PORT" --log "$OUT/proxy.jsonl" --max-calls "${JOURNEY_MAX_CALLS:-30}") >"$OUT/proxy.out" 2>&1 &
  PIDS+=("$!")
  unset OPENAI_API_KEY
  for _ in $(seq 40); do grep -q "openai proxy on" "$OUT/proxy.out" 2>/dev/null && break; sleep 0.25; done
  export OPENDIVE_TEST_URL_REWRITE="https://api.openai.com=>http://127.0.0.1:$PORT"
else
  mock_start e2e/wayland/journey-handler.ts || { fail "mock LLM did not start"; finish; }
  MOCK_BASE="$(cat "$OUT/mock.base")"
fi

# ── 1. first launch ──
act '{"type":"click","at":{"x":300,"y":560}}'   # the user was typing in the target's text field
app_start || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; finish; }
sleep 3
shot 01-first-launch
# English by default on this French desktop; Français is chosen on the first screen of the set-up
ui_wait_text "Connect a model to get started" 30 && pass "first launch on a French desktop is in English" || fail "no English set-up prompt"
ui_tap --role button --exact "Set up"
wait_window '^OpenDive Settings$' 30 && pass "Set up opens Settings (GNOME)" || fail "Settings did not open"
SETTINGS="$WIN_ID"; sleep 2
shot 02-settings
SJ="$XDG_DATA_HOME/dev.opendive.app/settings.json"
# the onboarding, clicked through like a user (targets found by role + name in the accessibility tree)
S_IN=(--in "OpenDive Settings")
ui_wait 10 "${S_IN[@]}" --role button "Let's start" >/dev/null && ui_language_is en && pass "the wizard is in English, language choice on its first screen (GNOME)" || fail "no English wizard / language choice"
ui_language fr
ui_wait 10 "${S_IN[@]}" --role button "C'est parti" >/dev/null && pass "Français switches Settings to French live (GNOME)" || fail "Settings not French after choosing Français"
ui_wait_text "Connectez un modèle pour commencer" 10 && pass "the panel follows the switch live (GNOME)" || fail "panel not French after the switch"
shot 02b-settings-fr
ui_tap "${S_IN[@]}" --role button "C'est parti" || fail "no 'C'est parti'"
if [[ "$PROVIDER" == openai ]]; then
  ui_tap "${S_IN[@]}" --role button "OpenAI Nécessite"
  ui_wait 10 "${S_IN[@]}" --role button --exact "Suivant" >/dev/null
  ui_tap "${S_IN[@]}" --role textbox --exact "Clé API"; ui_type "sk-placeholder-typed-by-the-user"
else
  ui_tap "${S_IN[@]}" --role button "Compatible OpenAI"
  ui_tap "${S_IN[@]}" --role textbox --exact "URL de base"; ui_key ctrl+a; ui_type "$MOCK_BASE"
  ui_tap "${S_IN[@]}" --role textbox --exact "Clé API"; ui_type "sk-e2e-secret"
fi
ui_tap "${S_IN[@]}" --role button "Enregistrer la clé"
ui_wait 10 "${S_IN[@]}" --role button --exact "Remplacer" >/dev/null && pass "key typed and saved in the UI (GNOME)" || fail "key not saved"
shot 03-key
ui_tap "${S_IN[@]}" --role button --exact "Suivant"
ui_wait_text "Connecté" 40 && pass "connection test passes (GNOME)" || fail "connection test did not pass"
shot 03b-test
ui_tap "${S_IN[@]}" --role button --exact "Suivant"; sleep 1.5
if [[ "$PROVIDER" == openai ]]; then
  [[ "$MODEL" == gpt-5.4-mini ]] && ui_tap "${S_IN[@]}" --role button "Économique"
else
  if ui_text 'Choisir un fournisseur'; then
    ui_tap "${S_IN[@]}" --role combobox "Orchestrateur - Fournisseur"; ui_tap --role listitem "OpenAI-compatible"; sleep 1
  fi
  ui_tap "${S_IN[@]}" --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "agent-model"; ui_key Tab
fi
shot 03c-models
geom "$SETTINGS"; SX=$X SY=$Y SW=$WIDTH SH=$HEIGHT
# --max-y is in the window's accessible coordinates here (title bar included, without Mutter's
# invisible 25 px borders): keep a margin above the bottom edge of the visible window
seek() { UI_SEEK_MAX_Y=$((SH - 50 - 12)) ui_seek $((SX + SW / 2 + 100)) $((SY + SH / 2)) "${S_IN[@]}" --role button --exact "$1"; sleep 1; }
seek "Suivant"      # models → permissions
seek "Suivant"      # permissions → autonomy
seek "Suivant"      # autonomy → shortcuts
seek "Terminer"
ui_wait 15 "${S_IN[@]}" --role button "Ouvrir le panneau" >/dev/null && pass "onboarding finished in the UI (GNOME)" || fail "no final onboarding step"
shot 03d-done
for _ in $(seq 40); do grep -q '"onboardingDone": *true' "$SJ" 2>/dev/null && break; sleep 0.25; done
grep -q '"onboardingDone": *true' "$SJ" && pass "onboarding saved" || fail "onboardingDone not saved"
grep -q "sk-" "$SJ" && fail "settings.json holds a key" || pass "settings.json holds no key"
[[ "$PROVIDER" == openai ]] && log "orchestrator chosen in the UI: $(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["settings"]["roles"]["orchestrator"])' "$SJ")"
ui_tap "${S_IN[@]}" --role button "Ouvrir le panneau"; sleep 1.5
[[ -z "$(mapped '^OpenDive Settings$')" ]] && pass "Settings closes when the set-up is finished" || fail "Settings still open after 'Ouvrir le panneau'"
PANEL="$(mapped '^OpenDive$')"

# ── 2. the task; the hand moves right after Send ──
act '{"type":"click","at":{"x":300,"y":560}}'; sleep 0.5
# click the composer, type, Enter in ONE input session (as scenario task.sh: separate RemoteDesktop
# sessions between the click and the keys lose the panel's keyboard focus under Mutter)
ui_wait 15 --role textbox "Message à OpenDive" >/dev/null || fail "composer not found"
# the composer sits 62 px above the panel's bottom edge (same point as task.sh: the accessible box of
# the composer, mapped through XWayland, lands on its top padding where a click does not focus it)
geom "$PANEL"; cx=$((X + WIDTH / 2)); cy=$((Y + HEIGHT - 62))
REQUEST="click the two buttons then write my sentence"
[[ "$PROVIDER" == openai ]] && REQUEST="Click ALPHA then BETA, then type exactly this in the text field: Bonjour $SENTENCE"
REQ_JSON=$(python3 -I -c 'import json,sys; print(json.dumps({"type":"type","text":sys.argv[1]}))' "$REQUEST")
act "{\"type\":\"click\",\"at\":{\"x\":$cx,\"y\":$cy}}" sleep:300 "$REQ_JSON" sleep:300 '{"type":"key","combo":"Enter"}'
ui_wiggle   # the hand leaves the panel right after Enter, while the model thinks (then stops)
shot 04-just-sent
# A real model may hit the safety gate (typing text that reads like a message is "sensitive"):
# the user then allows it on the card, as a person would.
done_ok=0
for _ in $(seq $(( ${TASK_WAIT:-180} / 2 ))); do
  audit done | grep -q . && { done_ok=1; break; }
  if ui_find --role button "Autoriser" >/dev/null 2>&1 && ui_text "Autoriser cette action"; then
    log "confirmation card shown: the user allows the action"; shot 04b-confirmation
    ui_tap --role button "Autoriser"; CONFIRMED=$(( ${CONFIRMED:-0} + 1 ))
  fi
  sleep 2
done
((done_ok)) && pass "task finished${CONFIRMED:+ ($CONFIRMED confirmation(s) allowed on the card)}" || fail "task did not finish"
sleep 1.5
shot 05-task-done
log "target state: $(cat "$TSTATE")"
(( $(tstate 'clicks["ALPHA"]') >= 1 )) && pass "ALPHA clicked" || fail "ALPHA not clicked"
(( $(tstate 'clicks["BETA"]') >= 1 )) && pass "BETA clicked" || fail "BETA not clicked"
if [[ "$PROVIDER" == openai ]]; then
  # The request is typed into the panel by the harness (Mutter keyboard): "€" is not on the layout
  # and is pasted through the clipboard, which the XWayland panel does not receive (seen: "5 ñ").
  # The model is judged on what it was asked, as received by the app.
  ASKED="$(audit user-message | head -1 | sed 's/.*text field: Bonjour //')"
  [[ "$ASKED" == *€* ]] || { echo "  XFAIL the harness could not type € into the panel (request: $ASKED)"; echo "XFAIL € not typed into the panel by the harness" >>"$OUT/assertions.txt"; }
  [[ -n "$ASKED" && "$(tstate 'text')" == *"$ASKED"* ]] && pass "the accented sentence the model was given arrived in the native Wayland app" || fail "target text: $(tstate 'text') (asked: $ASKED)"
else
  [[ "$(tstate 'text')" == *"$SENTENCE"* ]] && pass "the accented sentence arrived in the native Wayland app" || fail "target text: $(tstate 'text')"
fi
(( $(count_audit takeover) == 0 )) && pass "moving the mouse after sending did not pause the task" || fail "takeover recorded after the user's own move"
ui_text "étapes" && pass "the done card is shown" || fail "no done card"

# ── 4. window controls ──
PANEL="$(mapped '^OpenDive$')"
ui_tap --role button "Réduire dans la barre des tâches"; sleep 1.5
st="$(xprop -id "$PANEL" WM_STATE 2>/dev/null | grep -o 'Iconic\|Normal' | head -1)"
[[ "$st" == Iconic ]] && pass "minimise (GNOME)" || fail "minimise: state $st"
"$BIN" --toggle >/dev/null 2>&1; sleep 2
st="$(xprop -id "$PANEL" WM_STATE 2>/dev/null | grep -o 'Iconic\|Normal' | head -1)"
[[ "$st" == Normal ]] && pass "--toggle restores it (GNOME)" || fail "--toggle: state $st"
ui_tap --role button "Masquer dans la zone de notification"; sleep 1.5
[[ -z "$(mapped '^OpenDive$')" ]] && pass "hide to tray (GNOME)" || fail "hide: still mapped"
"$BIN" --show >/dev/null 2>&1; sleep 2
[[ -n "$(mapped '^OpenDive$')" ]] && pass "--show brings it back (GNOME)" || fail "--show: not mapped"
PANEL="$(mapped '^OpenDive$')"
ui_find --role button --exact "Masquer la conversation" >/dev/null || { ui_tap --role button --exact "Afficher la conversation"; sleep 1.5; }
ui_tap --role button --exact "Masquer la conversation"; sleep 1.5
geom "$PANEL"; h1=$HEIGHT
ui_tap --role button --exact "Afficher la conversation"; sleep 1.5
geom "$PANEL"; h2=$HEIGHT
(( h2 > h1 + 200 )) && pass "collapse / expand after --show ($h1 → $h2 px)" || fail "collapse/expand under GNOME (heights $h1 / $h2)"
shot 06-controls
[[ "$PROVIDER" == openai ]] && log "model calls: $(grep -c '"call"' "$OUT/proxy.jsonl" 2>/dev/null)"
finish
