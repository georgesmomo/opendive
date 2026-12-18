#!/usr/bin/env bash
# Scenario 15 — the entry points outside the panel, used for real (French UI, simulated model):
#   tray menu (through a StatusNotifier host on the sandbox bus, the protocol GNOME's AppIndicator
#   extension uses: e2e/lib/sni_watcher.py) · every CLI flag · global shortcuts pressed on the keyboard ·
#   rebinding a shortcut in Settings › Raccourcis and pressing the new keys.
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
export LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr
SNI="$OUT/sni-items.txt"
tray() { python3 -I "$E2E_ROOT/e2e/lib/sni_watcher.py" "$@"; }
tray_state() { tray menu "$SNI" | awk -F'\t' -v l="$1" '$2 == l { print $3 }'; }
visible() { [[ -n "$(mapped '^OpenDive$')" ]]; }
win_state() { xprop -id "$PANEL" WM_STATE 2>/dev/null | grep -o "Iconic\|Normal\|Withdrawn" | head -1; }
mode_checked() { ui_text "$1\" = \"checked"; }

# a real app to act on (the agent never acts on OpenDive's own windows)
gnome-text-editor --standalone --ignore-session >"$OUT/editor.log" 2>&1 &
PIDS+=("$!")
wait_window 'Text Editor|Éditeur de texte|New Document|Nouveau document' 40 || { fail "text editor never mapped"; e2e_finish; }
EDITOR="$WIN_ID"; xdotool windowmove "$EDITOR" 1220 300 windowsize "$EDITOR" 680 520
slow_task() { # slow_task TEXT: the user is in the editor, then types a long task in the panel
  local k0; k0=$(count_audit tool-call)
  xdotool windowactivate --sync "$EDITOR" 2>/dev/null; sleep 0.5
  ui_tap --role textbox "Message à OpenDive"; ui_type "$1"; ui_key Return
  for _ in $(seq 60); do (( $(count_audit tool-call) > k0 )) && return 0; sleep 0.5; done
  shot "slow-task-failed-$k0"
  fail "the slow task never acted ($1)"; return 1
}
close_settings() { local s; s="$(mapped '^OpenDive Settings$')"; [[ -n "$s" ]] && xdotool windowactivate --sync "$s" key alt+F4 2>/dev/null; sleep 1; }
above() { local i; for i in $(seq 12); do [[ "$(xprop -id "$PANEL" _NET_WM_STATE)" == *ABOVE* ]] && return 0; sleep 0.25; done; return 1; }
python3 -I "$E2E_ROOT/e2e/lib/sni_watcher.py" serve "$SNI" >"$OUT/sni.log" 2>&1 &
PIDS+=("$!")
for _ in $(seq 40); do grep -q ready "$OUT/sni.log" 2>/dev/null && break; sleep 0.25; done
e2e_start controls
for _ in $(seq 40); do [[ -s "$SNI" ]] && break; sleep 0.25; done
[[ -s "$SNI" ]] && pass "the tray icon registered with the StatusNotifier host" || { fail "no tray item registered"; e2e_finish; }
tray menu "$SNI" >"$OUT/tray-menu.txt"; cat "$OUT/tray-menu.txt"

# ── the tray says which version this is: first line of the menu, disabled, not translated ──
VER="$(<"$E2E_ROOT/VERSION")"
first="$(head -1 "$OUT/tray-menu.txt")"
[[ "$(cut -f2 <<<"$first")" == "OpenDive $VER"* ]] && pass "tray menu: the first line is '$(cut -f2 <<<"$first")'" || fail "tray menu: first line is '$first' (expected OpenDive $VER…)"
[[ "$(cut -f3 <<<"$first")" == disabled ]] && pass "tray menu: the version line is disabled (a label, not a command)" || fail "tray menu: the version line is not disabled: $first"

# ── tray menu (French desktop: the menu is in French) ──
menu_has() { tray menu "$SNI" | awk -F'\t' '{ print $2 }' | grep -qxF -- "$1"; }
fr_ok=1
for l in "Masquer" "Toujours au premier plan" "Mode" "Agir" "Guider" "Demander" "Pause" "Arrêter" "Réglages…" "Quitter OpenDive"; do
  menu_has "$l" || { fr_ok=0; fail "tray menu: no French entry '$l'"; }
done
((fr_ok)) && pass "tray menu in French on a French desktop"
[[ "$(tray_state Arrêter)" == disabled ]] && pass "tray: Arrêter disabled while idle" || fail "tray: Arrêter state while idle: $(tray_state Arrêter)"
tray click "$SNI" "Masquer"; sleep 1.5
visible && fail "tray Masquer: panel still visible" || pass "tray Masquer hides the panel"
tray click "$SNI" "Afficher OpenDive"; sleep 1.5
visible && pass "tray Afficher OpenDive shows it again" || fail "tray Afficher: panel not visible"
PANEL="$(mapped '^OpenDive$')"
tray click "$SNI" "Toujours au premier plan"; sleep 1.5
for _ in $(seq 12); do [[ "$(xprop -id "$PANEL" _NET_WM_STATE)" != *ABOVE* ]] && break; sleep 0.25; done
[[ "$(xprop -id "$PANEL" _NET_WM_STATE)" != *ABOVE* ]] && pass "tray Toujours au premier plan (off): panel no longer ABOVE" || fail "tray Toujours au premier plan did not unpin"
ui_wait 5 --role button --exact "Garder au premier plan" >/dev/null && pass "the panel pin button follows the tray" || fail "panel pin button did not follow"
tray click "$SNI" "Toujours au premier plan"; sleep 0.5
above && pass "tray Toujours au premier plan (on) again" || fail "tray Toujours au premier plan did not pin back"
tray click "$SNI" "Guider"; sleep 1
mode_checked Guider && pass "tray Mode › Guider switches the panel to Guider" || fail "tray mode Guider not applied"
tray click "$SNI" "Agir"; sleep 1
mode_checked Agir && pass "tray Mode › Agir switches back to Agir" || fail "tray mode Agir not applied"
tray click "$SNI" "Réglages…"; sleep 2
wait_window '^OpenDive Settings$' 15 && pass "tray Réglages… opens Settings" || fail "tray Réglages… did not open Settings"
# the interface language switched to English in Settings: the tray menu follows at once
sleep 1.5
ui_tap --role combobox --exact "Langue"; ui_tap --role listitem --exact "English"
for _ in $(seq 20); do menu_has "Settings…" && break; sleep 0.25; done
menu_has "Settings…" && menu_has "Quit OpenDive" && menu_has "Hide" && pass "tray menu follows a live switch to English" || fail "tray menu after switching to English: $(tray menu "$SNI" | awk -F'\t' '{print $2}' | tr '\n' '|')"
ui_tap --role combobox --exact "Language"; ui_tap --role listitem --exact "Français"
for _ in $(seq 20); do menu_has "Réglages…" && break; sleep 0.25; done
menu_has "Réglages…" && pass "tray menu back to French" || fail "tray menu not back to French: $(tray menu "$SNI" | awk -F'\t' '{print $2}' | tr '\n' '|')"
close_settings

slow_task "LENT depuis la barre"
[[ "$(tray_state Pause)" == enabled ]] && pass "tray: Pause enabled while a task runs" || fail "tray: Pause state while running: $(tray_state Pause)"
tray click "$SNI" "Pause"; sleep 1.5
ui_text "En pause" && pass "tray Pause pauses the task" || fail "tray Pause did not pause"
tray menu "$SNI" >"$OUT/tray-menu-paused.txt"
[[ "$(tray_state Reprendre)" == enabled ]] && pass "tray: Reprendre offered and enabled while paused" || fail "tray: Reprendre while paused: '$(tray_state Reprendre)' (menu: $(tr '\n' ' ' <"$OUT/tray-menu-paused.txt"))"
[[ "$(tray_state Arrêter)" == enabled ]] && pass "tray: Arrêter enabled while paused" || fail "tray: Arrêter while paused: $(tray_state Arrêter)"
held=$(count_audit tool-call)
tray click "$SNI" "Reprendre"; sleep 5
(( $(count_audit tool-call) > held )) && pass "tray Reprendre: the task continues" || fail "tray Reprendre: no progress"
s0=$(count_audit stop)
tray click "$SNI" "Arrêter"; sleep 2
(( $(count_audit stop) > s0 )) && pass "tray Arrêter stops the task" || fail "tray Arrêter: no stop"

# ── CLI flags ──
"$BIN" --hide >/dev/null 2>&1; sleep 1.5
visible && fail "--hide: still visible" || pass "--hide hides the panel"
"$BIN" --toggle >/dev/null 2>&1; sleep 1.5
visible && pass "--toggle shows a hidden panel" || fail "--toggle did not show"
"$BIN" --toggle >/dev/null 2>&1; sleep 1.5
visible && fail "--toggle did not hide a visible panel" || pass "--toggle hides a visible panel"
"$BIN" >/dev/null 2>&1; sleep 1.5
visible && pass "launching again (no flag) shows the panel" || fail "second launch did not show the panel"
PANEL="$(mapped '^OpenDive$')"
"$BIN" --settings safety >/dev/null 2>&1
wait_window '^OpenDive Settings$' 15 && sleep 2
ui_wait_text "Demander confirmation" 10 && pass "--settings safety opens the Sécurité page" || fail "--settings safety: page not shown"
"$BIN" --settings=skills >/dev/null 2>&1; sleep 2
ui_wait_text "Nouvelle compétence" 10 && pass "--settings=skills switches to the Skills page" || fail "--settings=skills: page not shown"
close_settings
"$BIN" --shortcut cycleMode >/dev/null 2>&1; sleep 1
mode_checked Guider && pass "--shortcut cycleMode: Agir → Guider" || fail "--shortcut cycleMode did not cycle"
"$BIN" --shortcut cycleMode >/dev/null 2>&1; "$BIN" --shortcut cycleMode >/dev/null 2>&1; sleep 1
mode_checked Agir && pass "--shortcut cycleMode wraps back to Agir" || fail "cycleMode did not wrap"
"$BIN" --shortcut openSettings >/dev/null 2>&1
wait_window '^OpenDive Settings$' 15 && pass "--shortcut openSettings opens Settings" || fail "--shortcut openSettings did nothing"
close_settings

# ── global shortcuts on the keyboard (X11 key grabs) ──
xdotool key ctrl+space; sleep 1.5
visible && fail "Ctrl+Espace did not hide the panel" || pass "Ctrl+Espace (default) hides the panel"
xdotool key ctrl+space; sleep 1.5
visible && pass "Ctrl+Espace shows it again" || fail "Ctrl+Espace did not show the panel"
PANEL="$(mapped '^OpenDive$')"
s0=$(count_audit stop)
slow_task "LENT pour le raccourci"
xdotool key ctrl+shift+Escape; sleep 2
(( $(count_audit stop) > s0 )) && pass "Ctrl+Maj+Échap (default) stops the task" || fail "Ctrl+Maj+Échap did not stop"

# ── rebinding in Settings › Raccourcis ──
"$BIN" --settings shortcuts >/dev/null 2>&1
wait_window '^OpenDive Settings$' 15; sleep 2.5
shot 01-shortcuts-page
"$UI_SNAP" --scope screen --max-nodes 4000 --summary >"$OUT/tree-shortcuts.txt" 2>&1
ui_tap --role button "Afficher ou masquer le panneau" || ui_tap --role button "Ctrl+Space"
sleep 0.5; xdotool key ctrl+alt+k; sleep 1.5
shot 02-recorded
for _ in $(seq 20); do grep -q '"togglePanel": *"[^"]*K' "$XDG_DATA_HOME/dev.opendive.app/settings.json" 2>/dev/null && break; sleep 0.25; done
grep -o '"togglePanel": *"[^"]*"' "$XDG_DATA_HOME/dev.opendive.app/settings.json" | head -1
grep -q '"togglePanel": *"[^"]*K' "$XDG_DATA_HOME/dev.opendive.app/settings.json" && pass "the new shortcut is saved" || fail "new shortcut not saved"
close_settings
xdotool key ctrl+alt+k; sleep 1.5
visible && fail "the new shortcut Ctrl+Alt+K did not toggle the panel" || pass "the new shortcut Ctrl+Alt+K hides the panel"
xdotool key ctrl+space; sleep 1.5
visible && fail "the old shortcut Ctrl+Espace still works" || pass "the old shortcut Ctrl+Espace no longer does anything"
xdotool key ctrl+alt+k; sleep 1.5
visible && pass "Ctrl+Alt+K shows the panel again" || fail "Ctrl+Alt+K did not show the panel"
kill "$APP_PID" 2>/dev/null; sleep 2
app_start; wait_window '^OpenDive$' 60; sleep 4
PANEL="$(mapped '^OpenDive$')"
xdotool key ctrl+alt+k; sleep 1.5
visible && fail "after a restart Ctrl+Alt+K does not work" || pass "after a restart the new shortcut still works"
e2e_finish
