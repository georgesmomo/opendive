#!/usr/bin/env bash
# Scenario 7 — First run on a French desktop: empty config → the panel, in English (the default),
# offers "Set up"; Enter opens Settings on Get started; the user chooses "Français" on the first screen
# of the wizard (the whole set-up then runs in French, which proves the live switch) and goes through
# provider, key, test, models, permissions, shortcuts. Elements are found by role + accessible name.
# Exploration mode: E2E_STEP=n stops after screenshot n (used while writing the UI walk-through).
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
export LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr
SJ="$XDG_DATA_HOME/dev.opendive.app/settings.json"
SECRETS="$XDG_CONFIG_HOME/dev.opendive.app/secrets.json"

e2e_start first-run --no-seed
shot 1-panel
ui_wait_text "Connect a model to get started" 20 && pass "fresh profile on a French desktop: the panel is in English" || fail "panel not in English on first run"
panel_send "hello"
wait_window '^OpenDive Settings$' 30 && pass "settings window opened after the first message" || { fail "settings window did not open"; e2e_finish; }
SETTINGS="$WIN_ID"
sleep 3
shot 2-get-started
S_IN=(--in "OpenDive Settings")
ui_wait 10 "${S_IN[@]}" --role button "Let's start" >/dev/null && pass "Get started is in English" || fail "Get started not in English"
ui_language_is en && pass "the language choice is on the first screen, English checked" || fail "no language choice on the first screen"
ui_language fr
ui_wait 10 "${S_IN[@]}" --role button "C'est parti" >/dev/null && pass "Français switches the wizard to French live" || fail "wizard not French after choosing Français"
shot 2b-get-started-fr
ui_tap "${S_IN[@]}" --role button "C'est parti"
shot 3-provider
ui_tap "${S_IN[@]}" --role button "Compatible OpenAI"
sleep 1
shot 4-key
ui_tap "${S_IN[@]}" --role textbox --exact "URL de base"; ui_key ctrl+a; ui_type "$MOCK_BASE"
ui_tap "${S_IN[@]}" --role textbox --exact "Clé API"; ui_type "sk-e2e-secret"
ui_tap "${S_IN[@]}" --role button "Enregistrer la clé"
ui_wait 10 "${S_IN[@]}" --role button --exact "Remplacer" >/dev/null && pass "key saved from the UI" || fail "key not saved"
shot 5-key-filled
ui_tap "${S_IN[@]}" --role button --exact "Suivant"
shot 6-test
ui_wait_text "Connecté" 30 && pass "connection test passes" || fail "connection test did not pass"
ui_tap "${S_IN[@]}" --role button --exact "Suivant"
sleep 1.5
shot 7-models
# an OpenAI-compatible server has no recommended models: pick the provider if needed, then the model
if ui_text 'Choisir un fournisseur'; then
  ui_tap --role combobox "Orchestrateur - Fournisseur"; ui_tap --role listitem "OpenAI-compatible"; sleep 1
fi
shot 9-model-picker
ui_tap "${S_IN[@]}" --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "agent-model"; ui_key Tab
sleep 1
shot 10-model-typed
eval "$(xdotool getwindowgeometry --shell "$SETTINGS" | sed 's/^/S_/')"
seek() { UI_SEEK_MAX_Y=$((S_Y + S_HEIGHT - 10)) ui_seek $((S_X + S_WIDTH / 2 + 100)) $((S_Y + 400)) "${S_IN[@]}" --role button --exact "$1"; sleep 1.5; }
shot 11-models-picked
seek "Suivant"     # → Permissions
shot 12-permissions
seek "Suivant"     # → Autonomy
ui_wait 10 "${S_IN[@]}" --role radio "Semi-pilote automatique" >/dev/null && pass "autonomy step offers the three levels" || fail "no autonomy step"
shot 12b-autonomy
seek "Suivant"     # → Shortcuts
shot 13-shortcuts
seek "Terminer"
ui_wait 15 "${S_IN[@]}" --role button "Ouvrir le panneau" >/dev/null && pass "onboarding finished (last step shown, in French)" || fail "no final onboarding step"
shot 14-done

# ── what ended up on disk ──
for _ in $(seq 40); do grep -q '"onboardingDone": *true' "$SJ" 2>/dev/null && break; sleep 0.25; done
settings="$(cat "$SJ" 2>/dev/null)"
assert_contains "settings.json: onboardingDone" "$settings" '"onboardingDone": true'
assert_contains "settings.json: provider kind" "$settings" '"openai-compatible"'
assert_contains "settings.json: provider base URL = the mock" "$settings" "$MOCK_BASE"
assert_contains "settings.json: orchestrator model" "$settings" 'agent-model'
assert_contains "settings.json: provider references its key" "$settings" 'apiKeyRef'
assert_contains "settings.json: the interface language chosen in the wizard" "$settings" '"language": "fr"'
assert_contains "settings.json: … marked as the user's choice" "$settings" '"languageSet": true'
assert_not_contains "settings.json holds no secret" "$settings" 'sk-e2e-secret'
assert_contains "secrets file holds the key" "$(cat "$SECRETS" 2>/dev/null)" 'sk-e2e-secret'
mode="$(stat -c %a "$SECRETS" 2>/dev/null)"
[[ "$mode" == "600" ]] && pass "secrets file is 0600" || fail "secrets file mode is $mode"
grep -q "GET /v1/models" "$OUT/http.log" && pass "model discovery hit the mock (Test connection / Browse)" || fail "no /models request"
grep -q "auth=true" "$OUT/http.log" && pass "the saved key was sent to the server" || fail "no authorized request"

# ── and the app now answers, in French ──
xdotool key --window "$SETTINGS" alt+F4 2>/dev/null; sleep 1
ui_wait 10 --role textbox --exact "Message à OpenDive" >/dev/null && pass "the panel is in French after the wizard" || fail "panel not French after the wizard"
panel_click_composer
xdotool key Return
wait_audit assistant-message "Hello from the mock model" 60 && pass "after onboarding the panel talks to the configured model" || fail "no answer after onboarding"
settle 1.5
shot 15-first-answer
e2e_finish
