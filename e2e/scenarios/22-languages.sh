#!/usr/bin/env bash
# Scenario 22 — every shipped interface language (registry `complete: true`, English aside), in the real
# app, chosen through the real language control (Settings → General → "Language · Langue"):
#   - Settings switch live (the sidebar's General entry in that language); General, Voice and Safety:
#     no raw key, no English leftover, no character that no installed font can draw (e2e/lib/i18n_check.py);
#   - the tray menu in that language (StatusNotifier host on the sandbox bus);
#   - the panel running a task (status pill, step / cost / time, Pause, Stop), finished (done card) and
#     asking for an approval, with the same checks;
#   - then back to English the same way, live.
# Screenshots of every screen: e2e/out/22-languages/<code>-*.png.
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
SW='OpenDive Settings'
LOC="$E2E_ROOT/apps/desktop/src/locales"
L() { python3 -I "$E2E_ROOT/e2e/lib/i18n_langs.py" get "$@"; }
SNI="$OUT/sni-items.txt"
tray() { python3 -I "$E2E_ROOT/e2e/lib/sni_watcher.py" "$@"; }
menu_has() { tray menu "$SNI" 2>/dev/null | awk -F'\t' '{ print $2 }' | grep -qxF -- "$1"; }
menu_wait() { local i; for i in $(seq 40); do menu_has "$1" && return 0; sleep 0.25; done; return 1; }
settings_page() { "$BIN" --settings "$1" >/dev/null 2>&1; wait_window "^$SW\$" 20 >/dev/null; local s; s="$(mapped "^$SW\$")"; xdotool windowmove "$s" 0 0 2>/dev/null; sleep 2.5; }
close_settings() { local s; s="$(mapped "^$SW\$")"; [[ -n "$s" ]] && xdotool windowactivate --sync "$s" key alt+F4 2>/dev/null; sleep 1; }
check() { # check LANG LABEL WINDOW-REGEX: the accessibility tree of that window, checked for defects
  local out
  out="$("$UI_SNAP" --scope screen --max-nodes 4000 --budget-ms 4000 --summary 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/i18n_check.py" "$LOC" "$1" "$3" 2>>"$OUT/i18n-check.log")"
  if [[ -z "$out" ]]; then pass "$1 $2: no raw key, no English leftover, every character drawable"
  else fail "$1 $2: $(echo "$out" | head -5 | tr '\n' ';')"; echo "$1 $2: $out" >>"$OUT/i18n-defects.txt"; fi
}

python3 -I "$E2E_ROOT/e2e/lib/sni_watcher.py" serve "$SNI" >"$OUT/sni.log" 2>&1 &
PIDS+=("$!")
for _ in $(seq 40); do grep -q ready "$OUT/sni.log" 2>/dev/null && break; sleep 0.25; done
: >"$SNI"
e2e_start i18n-tour
xdotool windowmove "$PANEL" 1470 24; sleep 3
for _ in $(seq 40); do [[ -s "$SNI" ]] && break; sleep 0.25; done
mapfile -t LANGS < <(python3 -I "$E2E_ROOT/e2e/lib/i18n_langs.py" list)
log "shipped languages besides English: ${#LANGS[@]} (${LANGS[*]})"
((${#LANGS[@]})) || xfail "no language besides English is marked complete"

for row in "${LANGS[@]}"; do
  code="${row%%$'\t'*}"; name="${row#*$'\t'}"
  log "──── $code ($name)"
  settings_page general
  if ui_language "$name"; then pass "$code: picked “$name” in the language list"; else fail "$code: “$name” not pickable in the list"; continue; fi
  general="$(L "$code" settings pages.general)"
  ui_wait 15 --role button --exact "$general" >/dev/null && pass "$code: Settings switched live (sidebar: “$general”)" || fail "$code: Settings did not switch (no “$general” button)"
  ui_language_is "$name" && pass "$code: the sidebar shows “Language · Langue: $name”" || fail "$code: sidebar language entry"
  shot "$code-settings-general"
  check "$code" "Settings → General" "^$SW\$"
  settings_page voice
  shot "$code-settings-voice"
  check "$code" "Settings → Voice" "^$SW\$"
  settings_page safety
  shot "$code-settings-safety"
  check "$code" "Settings → Safety" "^$SW\$"
  close_settings

  # tray menu in that language
  ok=1; labels=()
  for k in hide alwaysOnTop settings quit; do
    v="$(L "$code" common "tray.$k")"; labels+=("$v")
    menu_wait "$v" || ok=0
  done
  ((ok)) && pass "$code: tray menu (${labels[*]})" || fail "$code: tray menu not in $code (wanted ${labels[*]}; has $(tray menu "$SNI" 2>/dev/null | awk -F'\t' '{ print $2 }' | tr '\n' '|'))"

  # the panel: running, finished, asking for approval
  xdotool windowactivate "$PANEL" 2>/dev/null; sleep 0.5
  d0=$(count_audit done)
  panel_send "SLOW $code"
  sleep 5.5
  shot "$code-panel-running"
  stop="$(L "$code" panel header.stop)"
  ui_find --role button --exact "$stop" >/dev/null && pass "$code: Stop button “$stop” while the task runs" || fail "$code: no Stop button “$stop”"
  check "$code" "panel, task running" '^OpenDive$'
  for _ in $(seq 60); do (( $(count_audit done) > d0 )) && break; sleep 0.5; done
  settle 2
  shot "$code-panel-done"
  check "$code" "panel, task done" '^OpenDive$'
  c0=$(count_audit confirmation "Confirmation requested")
  panel_send "CONFIRM $code"
  for _ in $(seq 60); do (( $(count_audit confirmation "Confirmation requested") > c0 )) && break; sleep 0.5; done
  settle 1.5
  shot "$code-panel-confirm"
  if (( $(count_audit confirmation "Confirmation requested") > c0 )); then
    pass "$code: approval card shown"
    check "$code" "panel, approval card" '^OpenDive$'
    xdotool key n; sleep 2
  else fail "$code: no approval card"; fi
done

# ── back to English, the same way ──
settings_page general
ui_language en && pass "picked English in the list" || fail "English not pickable"
ui_wait 15 --role button --exact "General" >/dev/null && pass "back to English: Settings switched live" || fail "back to English: Settings not English"
menu_wait "Settings…" && pass "back to English: tray menu in English" || fail "back to English: tray menu not English"
shot zz-back-to-english
close_settings
e2e_finish
