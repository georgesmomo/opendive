#!/usr/bin/env bash
# Scenario 7 — First run: empty config → the panel offers "Set up"; Enter opens Settings on Get started.
# Exploration mode: E2E_STEP=n stops after screenshot n (used while writing the UI walk-through).
source "$E2E_ROOT/e2e/lib/common.sh"

e2e_start first-run --no-seed
shot 1-panel
panel_send "hello"
wait_window '^OpenDive Settings$' 30 && pass "settings window opened after the first message" || { fail "settings window did not open"; e2e_finish; }
SETTINGS="$WIN_ID"
sleep 3
shot 2-get-started
xdotool windowfocus "$SETTINGS" 2>/dev/null
# The coordinates below were measured with Settings centred at (472,234); since 17 Dec the window is
# placed clear of the panel, so they are shifted by where it really is (scenario 11 finds its targets
# in the accessibility tree instead).
eval "$(xdotool getwindowgeometry --shell "$SETTINGS" | sed 's/^/S_/')"
DX=$((S_X - 472)); DY=$((S_Y - 234))
click() { xdotool mousemove $(($1 + DX)) $(($2 + DY)) click 1; sleep 0.8; }
click 1331 852     # Let's start
shot 3-provider
click 1270 530     # OpenAI-compatible (any base URL)
sleep 1
shot 4-key
click 1076 580     # Base URL
xdotool type --delay 20 -- "$MOCK_BASE"
xdotool key Return; sleep 0.5
click 1027 678     # API key
xdotool type --delay 20 -- "sk-e2e-secret"
sleep 2            # let the webview consume the last keystrokes before the click (slow when the machine is loaded)
click 1302 676     # Save key
sleep 1
shot 5-key-filled
click 1349 854     # Next (the plain-text key-file warning makes the Key step taller)
sleep 1
shot 6-test
click 857 496      # Test connection (re-run explicitly)
sleep 1.5
click 1349 628     # Next
sleep 1.5
shot 7-models
# orchestrator: pick the (only) provider if none is chosen, then the model, found by accessible name
source "$E2E_ROOT/e2e/lib/ui.sh"
if ui_text 'Choose a provider'; then
  ui_tap --role combobox "Orchestrator - Provider"; ui_tap --role listitem "OpenAI-compatible"; sleep 1
fi
shot 9-model-picker
ui_tap --role textbox "Orchestrator - Model id"; xdotool key ctrl+a; xdotool type --delay 20 -- "agent-model"; sleep 1; xdotool key Tab
sleep 1
shot 10-model-typed
xdotool mousemove $((1070 + DX)) $((700 + DY)); xdotool click --repeat 12 --delay 60 5; sleep 0.8   # scroll to the bottom
shot 11-models-picked
click 1349 874     # Next → Permissions
sleep 1.5
shot 12-permissions
click 1349 847     # Next → Shortcuts
sleep 1.5
shot 13-shortcuts
click 1345 718     # Finish
sleep 1.5
shot 14-done

# ── what ended up on disk ──
SJ="$XDG_DATA_HOME/dev.opendive.app/settings.json"
SECRETS="$XDG_CONFIG_HOME/dev.opendive.app/secrets.json"
for _ in $(seq 40); do grep -q '"onboardingDone": *true' "$SJ" 2>/dev/null && break; sleep 0.25; done
settings="$(cat "$SJ" 2>/dev/null)"
assert_contains "settings.json: onboardingDone" "$settings" '"onboardingDone": true'
assert_contains "settings.json: provider kind" "$settings" '"openai-compatible"'
assert_contains "settings.json: provider base URL = the mock" "$settings" "$MOCK_BASE"
assert_contains "settings.json: orchestrator model" "$settings" 'agent-model'
assert_contains "settings.json: provider references its key" "$settings" 'apiKeyRef'
assert_not_contains "settings.json holds no secret" "$settings" 'sk-e2e-secret'
assert_contains "secrets file holds the key" "$(cat "$SECRETS" 2>/dev/null)" 'sk-e2e-secret'
mode="$(stat -c %a "$SECRETS" 2>/dev/null)"
[[ "$mode" == "600" ]] && pass "secrets file is 0600" || fail "secrets file mode is $mode"
grep -q "GET /v1/models" "$OUT/http.log" && pass "model discovery hit the mock (Test connection / Browse)" || fail "no /models request"
grep -q "auth=true" "$OUT/http.log" && pass "the saved key was sent to the server" || fail "no authorized request"

# ── and the app now answers ──
xdotool key --window "$SETTINGS" alt+F4 2>/dev/null; sleep 1
panel_click_composer
xdotool key Return
wait_audit assistant-message "Hello from the mock model" 60 && pass "after onboarding the panel talks to the configured model" || fail "no answer after onboarding"
settle 1.5
shot 15-first-answer
e2e_finish
