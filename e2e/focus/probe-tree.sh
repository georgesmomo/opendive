#!/usr/bin/env bash
# Debug helper of the focus stress test: start the app in the current sandbox, type a token into
# the composer, and dump what the accessibility tree says (summary + values) and the X focus.
#   FOCUS_BACKEND=wayland|x11, run inside the sandbox like e2e/focus/stress.sh
set -uo pipefail
BACKEND="${FOCUS_BACKEND:-x11}"
if [[ "$BACKEND" == wayland ]]; then source "$E2E_ROOT/e2e/wayland/lib.sh"; export NO_AT_BRIDGE=0 GTK_A11Y=atspi; dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus org.a11y.Bus.GetAddress >/dev/null 2>&1; else source "$E2E_ROOT/e2e/lib/common.sh"; EX="$CARGO_TARGET_DIR/debug/examples"; fi
UI_SNAP="$EX/snapshot"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend "$BACKEND"
if [[ "$BACKEND" == wayland ]]; then mock_start e2e/handlers/controls.ts; app_start; else mock_start controls; app_start; wait_window '^OpenDive$' 60; PANEL="$WIN_ID"; sleep 3; fi
echo "PANEL=$PANEL active=$(xdotool getactivewindow) name=$(xdotool getwindowname "$(xdotool getactivewindow)")"
xdotool search --name '^OpenDive$' | while read -r w; do echo "match $w: $(xwininfo -id "$w" | grep -E 'Map State|geometry' | tr -s ' ' | tr '\n' ' ')"; done
eval "$(xdotool getwindowgeometry --shell "$PANEL")"
ui_click $((X + WIDTH / 2)) $((Y + HEIGHT - 62)); sleep 0.5
if [[ "$BACKEND" == wayland ]]; then _ui_act "$(_ui_json_text "zqtok")"; else xdotool type zqtok; fi
sleep 1.5
"$UI_SNAP" --scope screen --max-nodes 1500 --budget-ms 3000 --summary 2>&1 | head -60 >"$OUT/tree-summary.txt"
"$UI_SNAP" --scope screen --max-nodes 1500 --budget-ms 3000 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" --one-line textbox >"$OUT/tree-values.txt"
echo "--- values"; cat "$OUT/tree-values.txt"
echo "--- summary"; head -40 "$OUT/tree-summary.txt"
echo "--- find"; ui_find --role button --exact 'Nouvelle conversation'; echo "rc=$?"; ui_find --role button 'Nouvelle conversation'; echo "rc=$?"
tail -5 "$OUT/ui-debug.log" 2>/dev/null
echo "--- at-spi-bus-launcher GSETTINGS_BACKEND (must be memory: never the user's dconf)"
for p in $(pgrep -f at-spi-bus-launcher); do tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null | grep -E '^(GSETTINGS_BACKEND|OPENDIVE_SANDBOX_ID)=' | tr '\n' ' '; echo " (pid $p)"; done
