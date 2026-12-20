#!/usr/bin/env bash
# GNOME Wayland autonomy check (runs INSIDE the sandbox, see scripts/wayland-e2e.sh): where the active
# app is unknown, as on the owner's desktop.
#  1. semi-autopilot: `ls ~` typed + Enter (declared "shell" by the model) asks nothing, and the panel
#     shows no "Blocked apps cannot be verified" notice (it is written once in the history instead);
#  2. `rm -rf ~/scratch-x` asks ONCE, at Enter, the card showing the whole command; denied;
#  3. `opendive --autonomy supervised` (CLI) → the next task asks before typing.
source "$E2E_ROOT/e2e/wayland/lib.sh"
UI_SNAP="$EX/snapshot"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend wayland
# the app's GTK must talk to the AT-SPI bus, or its widgets are absent from the tree (as in controls.sh)
export NO_AT_BRIDGE=0 GTK_A11Y=atspi
asks() { audit confirmation | grep -cF "Confirmation requested" || true; }
send() { geom "$PANEL"; act "{\"type\":\"click\",\"at\":{\"x\":$((X + WIDTH / 2)),\"y\":$((Y + HEIGHT - 62))}}" sleep:300 "$(python3 -I "$E2E_ROOT/e2e/lib/json_type.py" "$1")" sleep:200 '{"type":"key","combo":"Enter"}'; }
dones() { audit done | grep -c . || true; }

target_start || { fail "target window never became ready"; finish; }
mock_start e2e/wayland/autonomy-handler.ts || { fail "mock LLM did not start"; finish; }
act '{"type":"click","at":{"x":300,"y":560}}'
sleep 0.5
app_start || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; finish; }
pass "panel mapped"

# 1. ls ~
send "list my home folder"
wait_audit done "Ran ls ~" 90 && pass "1: ls ~ task finished" || fail "1: ls ~ did not finish"
(( $(asks) == 0 )) && pass "1: ls ~ typed + Enter asked nothing (active app unknown)" || fail "1: ls ~ asked $(asks) time(s)"
[[ "$(tstate 'text')" == *"ls ~"* ]] && pass "1: the target received ls ~" || fail "1: target text: $(tstate 'text')"
ui_wait 10 --in OpenDive --role button "Autonomy: Semi-autopilot" >/dev/null && pass "1: the panel's accessibility tree is readable (autonomy pill found)" || fail "1: panel tree not readable"
ui_text "cannot be verified" && fail "1: the 'cannot be verified' notice is in the panel" || pass "1: no 'cannot be verified' notice in the panel"
log "audit notices: $(audit notice | tr '\n' '|')"
shot 1-ls

# 2. rm -rf, one card, denied
d0=$(dones)
send "remove the scratch folder"
for _ in $(seq 240); do (( $(asks) >= 1 )) && break; sleep 0.25; done
(( $(asks) == 1 )) && pass "2: rm -rf asks once" || fail "2: $(asks) cards"
sleep 1.5
ui_wait_text "Run this command" 10 && pass "2: the card says it runs a command" || fail "2: no 'Run this command' on the card"
audit confirmation | grep -qF "Confirmation requested: Press Enter" && pass "2: the card is at Enter, not at typing" || fail "2: card not at Enter"
shot 2-card
ui_tap --role button "Deny" && pass "2: Deny clicked" || fail "2: no Deny button"
for _ in $(seq 120); do (( $(dones) > d0 )) && break; sleep 0.25; done
audit done | grep -qF "denied" && pass "2: the model was told it was denied" || fail "2: no denial done"
(( $(asks) == 1 )) && pass "2: still one card for type + Enter" || fail "2: $(asks) cards"

# 3. supervised from the command line
"$BIN" --autonomy supervised >/dev/null 2>&1
sleep 1.5
grep -q '"autonomy": *"supervised"' "$XDG_DATA_HOME/dev.opendive.app/settings.json" && pass "3: --autonomy supervised saved" || fail "3: level not saved"
a0=$(asks)
send "list my home folder"
for _ in $(seq 240); do (( $(asks) > a0 )) && break; sleep 0.25; done
(( $(asks) > a0 )) && pass "3: supervised asks before typing" || fail "3: no card in supervised"
shot 3-supervised
ui_tap --role button "Approve" || fail "3: no Approve button"
wait_audit done "Ran ls ~" 60 || true
finish
