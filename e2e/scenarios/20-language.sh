#!/usr/bin/env bash
# Scenario 20 — interface language on a French desktop (LANG=fr_FR), driven like a user:
#   0. a 0.4.1 profile whose language is the old default "system" (never chosen): English after the
#      update — panel and tray menu (the tray reads settings.json itself, before any migration is saved);
#   1. a fresh profile: panel, tray menu and Settings (wizard + sidebar) in English;
#   2. Settings → General → "Français": panel, Settings and tray switch live; saved as a choice
#      (languageSet); kept after a restart;
#   3. back to "English" the same way, live and after a restart;
#   4. "Follow the system" chosen on purpose: French (the desktop's), kept after a restart (the
#      migration never overrides a deliberate choice).
# Tray menu through a StatusNotifier host on the sandbox bus (e2e/lib/sni_watcher.py), elements by
# role + accessible name (e2e/lib/ui.sh).
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
export LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr
SJ="$XDG_DATA_HOME/dev.opendive.app/settings.json"
SW='OpenDive Settings'
SNI="$OUT/sni-items.txt"
tray() { python3 -I "$E2E_ROOT/e2e/lib/sni_watcher.py" "$@"; }
menu_labels() { tray menu "$SNI" 2>/dev/null | awk -F'\t' '{ print $2 }' | tr '\n' '|'; }
menu_has() { tray menu "$SNI" 2>/dev/null | awk -F'\t' '{ print $2 }' | grep -qxF -- "$1"; }
menu_wait() { local i; for i in $(seq 40); do menu_has "$1" && return 0; sleep 0.25; done; return 1; }
EN_MENU=("Hide" "Always on top" "Act" "Guide" "Ask" "Stop" "Settings…" "Quit OpenDive")
FR_MENU=("Masquer" "Toujours au premier plan" "Agir" "Guider" "Demander" "Arrêter" "Réglages…" "Quitter OpenDive")
menu_is() { # menu_is en|fr LABEL-FOR-THE-ASSERTION
  local l ok=1 want=("${EN_MENU[@]}"); [[ "$1" == fr ]] && want=("${FR_MENU[@]}")
  menu_wait "${want[0]}" || true
  for l in "${want[@]}"; do menu_has "$l" || ok=0; done
  ((ok)) && pass "$2: tray menu in $1 ($(menu_labels))" || fail "$2: tray menu not in $1 ($(menu_labels))"
}
sget() { python3 -I "$E2E_ROOT/e2e/lib/settings_get.py" "$SJ" "$1"; }
saved() { # saved LANGUAGE: general.language == LANGUAGE and general.languageSet == true (waits for the debounced save)
  local i; for i in $(seq 40); do [[ "$(sget general.language)" == "\"$1\"" && "$(sget general.languageSet)" == true ]] && return 0; sleep 0.25; done; return 1
}
saved_desc() { echo "general.language=$(sget general.language) languageSet=$(sget general.languageSet)"; }
close_settings() { local s; s="$(mapped "^$SW\$")"; [[ -n "$s" ]] && xdotool windowactivate --sync "$s" key alt+F4 2>/dev/null; sleep 1; }
restart() {
  close_settings
  kill "$APP_PID" 2>/dev/null; sleep 2
  app_start; wait_window '^OpenDive$' 60 || { tail -20 "$OUT/app.log"; fail "panel never came back"; e2e_finish; }
  PANEL="$WIN_ID"; sleep 4
  for _ in $(seq 40); do (( $(wc -l <"$SNI") > TRAY_N )) && break; sleep 0.25; done
  TRAY_N=$(wc -l <"$SNI")
}

python3 -I "$E2E_ROOT/e2e/lib/sni_watcher.py" serve "$SNI" >"$OUT/sni.log" 2>&1 &
PIDS+=("$!")
for _ in $(seq 40); do grep -q ready "$OUT/sni.log" 2>/dev/null && break; sleep 0.25; done
: >"$SNI"; TRAY_N=0
mock_start controls --no-seed

# ── 0. a profile saved by 0.4.1 with the old default ──
mkdir -p "$XDG_DATA_HOME/dev.opendive.app"
printf '{"settings":{"general":{"language":"system","theme":"system"},"onboardingDone":false}}' >"$SJ"
app_start; wait_window '^OpenDive$' 60 || { tail -20 "$OUT/app.log"; fail "panel never mapped"; e2e_finish; }
PANEL="$WIN_ID"; sleep 4
for _ in $(seq 40); do [[ -s "$SNI" ]] && break; sleep 0.25; done
TRAY_N=$(wc -l <"$SNI")
ui_wait_text "Connect a model to get started" 20 && pass "0.4.1 profile (language: system, never chosen) on a French desktop: the panel is in English" || fail "migrated profile: panel not English"
menu_is en "migrated 0.4.1 profile"
shot 00-migrated-0.4.1-profile
kill "$APP_PID" 2>/dev/null; sleep 2
rm -f "$SJ"

# ── 1. a fresh profile ──
app_start; wait_window '^OpenDive$' 60 || { tail -20 "$OUT/app.log"; fail "panel never mapped"; e2e_finish; }
PANEL="$WIN_ID"; sleep 4
for _ in $(seq 40); do (( $(wc -l <"$SNI") > TRAY_N )) && break; sleep 0.25; done
TRAY_N=$(wc -l <"$SNI")
ui_wait_text "Connect a model to get started" 20 && pass "fresh profile on a French desktop: the panel is in English" || fail "fresh profile: panel not English"
ui_text "Connectez un modèle" && fail "fresh profile: French text in the panel"
tray menu "$SNI" >"$OUT/tray-menu-fresh.txt"
head -4 "$OUT/tray-menu-fresh.txt" | cut -f2 | tr '\n' '|' >"$OUT/tray-first-lines.txt"
log "tray first lines: $(cat "$OUT/tray-first-lines.txt")"
first_entry="$(awk -F'\t' 'NR > 1 && $2 != "" { print $2; exit }' "$OUT/tray-menu-fresh.txt")"
[[ "$first_entry" == "Hide" ]] && pass "fresh profile: the tray menu's first entry under the version is 'Hide'" || fail "fresh profile: first tray entry is '$first_entry'"
menu_is en "fresh profile"
shot 01-fresh-panel
tray click "$SNI" "Settings…"
wait_window "^$SW\$" 20 && pass "tray Settings… opens Settings" || { fail "Settings did not open"; e2e_finish; }
s="$(mapped "^$SW\$")"; xdotool windowmove "$s" 0 0 2>/dev/null; sleep 2
ui_wait 10 --role button "Let's start" >/dev/null && pass "fresh profile: Settings opens on the wizard, in English" || fail "wizard not in English"
ui_language_is en && pass "the wizard's first screen has the language choice, English checked" || fail "no language choice on the wizard's first screen"
ui_text "Language · Langue: English" && pass "the sidebar names the language in both languages ('Language · Langue: English')" || fail "no bilingual language entry in the sidebar"
shot 02-wizard-en

# ── 2. Settings → General → Français ──
ui_tap --role button --exact "General"
ui_wait 10 --role combobox --exact "Language · Langue" >/dev/null && pass "Settings → General shows the language row" || fail "no language row on General"
# the list: every complete language in its own name (here: English, Français), scrollable
ui_tap --role combobox --exact "Language · Langue"; sleep 0.8
shot 03b-language-list
ui_find --role listitem --exact "Français" >/dev/null && ui_find --role listitem --exact "English" >/dev/null && pass "the language list names each language in its own name" || fail "language list entries not found"
ui_key Escape; sleep 0.5
shot 03-general-en
ui_language fr
ui_wait 10 --role button --exact "Général" >/dev/null && pass "Français: Settings switch to French live" || fail "Settings not French after choosing Français"
ui_wait_text "Connectez un modèle pour commencer" 10 && pass "Français: the panel switches live" || fail "panel not French after the switch"
menu_is fr "after choosing Français (live)"
saved fr && pass "saved: $(saved_desc)" || fail "French choice not saved: $(saved_desc)"
ui_language_is fr && pass "the sidebar shows Français as the current language" || fail "sidebar does not show Français"
shot 04-general-fr
restart
ui_wait_text "Connectez un modèle pour commencer" 20 && pass "French kept after a restart (panel)" || fail "panel not French after restart"
menu_is fr "after a restart"
shot 05-restart-fr

# ── 3. back to English ──
tray click "$SNI" "Réglages…"
wait_window "^$SW\$" 20 || fail "Réglages… did not open Settings"
sleep 2
ui_tap --role button --exact "Général"
ui_language en
ui_wait 10 --role button --exact "General" >/dev/null && pass "English: Settings switch back live" || fail "Settings not English after choosing English"
ui_wait_text "Connect a model to get started" 10 && pass "English: the panel switches back live" || fail "panel not English after switching back"
menu_is en "after choosing English (live)"
saved en && pass "saved: $(saved_desc)" || fail "English choice not saved: $(saved_desc)"
shot 06-back-en
restart
ui_wait_text "Connect a model to get started" 20 && pass "English kept after a restart (panel)" || fail "panel not English after restart"
menu_is en "English after a restart"

# ── 4. "Follow the system", chosen on purpose ──
tray click "$SNI" "Settings…"
wait_window "^$SW\$" 20 || fail "Settings… did not open Settings"
sleep 2
ui_tap --role button --exact "General"
ui_language system
ui_wait 10 --role button --exact "Général" >/dev/null && pass "Follow the system (Français): Settings follow the French desktop live" || fail "Follow the system did not switch to the desktop's French"
saved system && pass "saved: $(saved_desc)" || fail "system choice not saved: $(saved_desc)"
menu_is fr "Follow the system on a French desktop"
shot 07-follow-system
restart
ui_wait_text "Connectez un modèle pour commencer" 20 && pass "a deliberate 'Follow the system' is kept after a restart (not migrated to English)" || fail "deliberate system choice lost after restart"
menu_is fr "deliberate system choice after a restart"
[[ "$(sget general.language)" == '"system"' ]] && pass "settings.json still says system ($(saved_desc))" || fail "settings.json language changed: $(saved_desc)"
[[ "$(sget voice.language)" == '"system"' ]] && pass "the voice language default is \"system\" (the desktop's language)" || fail "voice.language: $(sget voice.language)"
e2e_finish
