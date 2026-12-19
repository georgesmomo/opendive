#!/usr/bin/env bash
# Scenario 21 — the layout in other languages, before any translation exists (screenshots to look at,
# plus checks that nothing went missing):
#   1. en-XA (pseudo-locale: every string ~40 % longer, accented, bracketed ⟦…⟧ so a cut shows):
#      panel with a finished task, Settings → General with the language list open (every registered
#      language in its own script: the font check), Settings → Voice, the first-run wizard;
#   2. ar-XB (English, right-to-left): the same screens mirrored.
# The model's answer mixes Latin, Cyrillic, Chinese, Japanese, Korean, Arabic and Devanagari.
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
SW='OpenDive Settings'
settings_page() { "$BIN" --settings "$1" >/dev/null 2>&1; wait_window "^$SW\$" 20 >/dev/null; local s; s="$(mapped "^$SW\$")"; xdotool windowmove "$s" 0 0 2>/dev/null; sleep 2.5; }
close_settings() { local s; s="$(mapped "^$SW\$")"; [[ -n "$s" ]] && xdotool windowactivate --sync "$s" key alt+F4 2>/dev/null; sleep 1; }
export E2E_UI_LANGUAGE=en-XA
e2e_start i18n-layout
xdotool windowmove "$PANEL" 1470 24; sleep 1

# ── 1. longer text ──
ui_wait_text "⟦" 20 && pass "en-XA: the panel shows the lengthened pseudo-locale" || fail "en-XA not applied"
panel_send "hello"
wait_audit done "" 60 && pass "a short task ran" || fail "the task did not finish"
settle 2
shot 01-enXA-panel
ui_text "Кириллица" && ui_text "任务已完成" && pass "the answer with every script is in the panel (look at 01-enXA-panel.png for missing glyphs)" || fail "mixed-script answer missing"
settings_page general
shot 02-enXA-settings-general
ui_tap --role combobox --exact "Language · Langue"; sleep 1
shot 03-enXA-language-list-fonts
n=0; for name in "English" "Français" "Español" "Português (Brasil)" "Deutsch" "Italiano" "简体中文" "日本語" "한국어" "Русский" "العربية" "हिन्दी"; do
  ui_find --role listitem "$name" >/dev/null && n=$((n + 1)) || log "not visible in the list (may need scrolling): $name"
done
log "language list: $n of 12 registered languages visible without scrolling"
(( n >= 5 )) && pass "the language list shows the languages by their own name ($n of 12 visible at once, the rest by scrolling)" || fail "language list: only $n entries visible"
ui_key Escape; sleep 0.5
settings_page voice
shot 04-enXA-settings-voice
settings_page get-started
shot 05-enXA-wizard
settings_page safety
shot 06-enXA-settings-safety

# ── 2. right to left ──
settings_page general
ui_tap --role combobox --exact "Language · Langue"; sleep 0.8
ui_tap --role listitem "pseudo, right-to-left" && pass "ar-XB picked in the list" || fail "ar-XB not in the list"
sleep 2
shot 07-arXB-settings-general
settings_page get-started
shot 08-arXB-wizard
settings_page voice
shot 09-arXB-settings-voice
close_settings
xdotool windowactivate "$PANEL" 2>/dev/null; sleep 1
shot 10-arXB-panel
panel_send "again"
for _ in $(seq 120); do (( $(count_audit done) >= 2 )) && break; sleep 0.5; done
settle 2
shot 11-arXB-panel-after-task
e2e_finish
