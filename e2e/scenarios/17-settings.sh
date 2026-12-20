#!/usr/bin/env bash
# Scenario 17 — Settings, control by control, checking the EFFECT each one claims (not only that the
# value is saved), then a restart (French UI, simulated model e2e/handlers/controls.ts).
#   Sécurité: default mode (live + after restart), autonomy level (supervised / full with its confirmation), sensitive
#   kinds, blocked apps, step limit, session budget, launch at login, shell switch (not built: disabled)
#   Capture: max width + format (what the model receives), accessibility tree off (+ set-of-marks greyed),
#   video mode cost dialog (keep / switch) and the panel badge
#   Modèles: fallback model used when the primary fails, "Tester ce modèle"
#   Fournisseurs: disable / enable, rename (kept after restart), test, add + remove a provider
#   Instructions: an example reaches the system prompt · Skills: create, `/` menu, run, disable, duplicate,
#   delete, open the folder · Historique: export / import through the native file dialog, clear, reset
#   À propos: the three links. Links and folders are opened through a fake `xdg-open` that logs them.
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
export LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr
SJ="$XDG_DATA_HOME/dev.opendive.app/settings.json"
SW='OpenDive Settings'

# fake opener: what the app asks the desktop to open is written to opened.txt
mkdir -p "$OUT/bin"
printf '#!/bin/sh\necho "$@" >>"%s/opened.txt"\n' "$OUT" >"$OUT/bin/xdg-open"
chmod +x "$OUT/bin/xdg-open"
export PATH="$OUT/bin:$PATH"

# "Lancer à l'ouverture de session" writes $HOME/.config/autostart (the autostart crate ignores
# XDG_CONFIG_HOME): the app gets a throw-away HOME so the real one is never touched.
export HOME="$ISO/home"; mkdir -p "$HOME"
gnome-text-editor --standalone --ignore-session >"$OUT/editor.log" 2>&1 &
PIDS+=("$!")
wait_window 'Text Editor|Éditeur de texte|New Document|Nouveau document' 40 || { fail "text editor never mapped"; e2e_finish; }
# Layout (like a user arranging windows, so nothing covers what is clicked): Settings on the left
# (0,0), the panel dragged to the top right, the text editor at the bottom right.
EDITOR="$WIN_ID"; xdotool windowmove "$EDITOR" 1000 720 windowsize "$EDITOR" 900 340
e2e_start controls
xdotool windowmove "$PANEL" 1470 24; sleep 1

page() { # page NAV-LABEL: open Settings (if needed) on that page
  local s
  [[ -n "$(mapped "^$SW\$")" ]] || { "$BIN" --settings >/dev/null 2>&1; wait_window "^$SW\$" 20; sleep 2; }
  s="$(mapped "^$SW\$")"; xdotool windowmove "$s" 0 0 windowactivate "$s" 2>/dev/null; sleep 0.8
  ui_tap --in "$SW" --role button --exact "$1"; sleep 1.2
  # re-clicking the current page keeps its scroll position: back to the top like a user would
  xdotool mousemove 520 420 click --repeat 20 --delay 15 4; sleep 0.5
}
# scroll the page to its top, then down until the element is fully visible, and click it
stap() {
  # back to the top first (the Safety page is long since the autonomy sections, 0.6.0)
  ui_find --max-y 712 --in "$SW" "$@" >/dev/null || { xdotool mousemove 520 420 click --repeat 60 --delay 10 4; sleep 0.4; }
  UI_SEEK_MAX_Y=712 ui_seek 520 420 --in "$SW" "$@"
}
pick() { # open the select, choose the option (one retry: the popup sometimes opens late)
  stap --role combobox "$1"; sleep 0.6
  UI_WAIT=4 ui_tap --role listitem --exact "$2" && { sleep 1; return 0; }
  ui_key Escape; sleep 0.5; stap --role combobox "$1"; sleep 1; ui_tap --role listitem --exact "$2"; sleep 1
}
setnum() { stap --role textbox --exact "$1"; ui_key ctrl+a; ui_type "$2"; ui_key Tab; sleep 1; }
task() { # task TEXT: the user works in the editor, then sends TEXT from the panel; waits for the end
  local d0 b0 e0; d0=$(count_audit done); b0=$(count_audit blocked); e0=$(count_audit error)
  xdotool windowactivate --sync "$EDITOR" 2>/dev/null; sleep 0.4
  ui_tap --role textbox "Message à OpenDive"; ui_type "$1"; ui_key Return
  for _ in $(seq 120); do
    (( $(count_audit done) > d0 || $(count_audit blocked) > b0 || $(count_audit error) > e0 )) && break
    ui_text "Autoriser cette action" && return 0
    sleep 0.5
  done
  settle 1
}
json() { grep -o "\"$1\": *[^,}]*" "$SJ" | head -1; }

# ═════════ Sécurité ═════════
page "Sécurité"
shot 01-safety
pick "Mode par défaut" "Demander"
ui_wait_text 'Demander" = "checked' 5 && pass "Mode par défaut → Demander: the panel switches now" || fail "default mode not applied live"
pick "Mode par défaut" "Agir"

# autonomy levels (0.6.0: they replace « Demander confirmation »)
stap --role radio "Supervisé"; sleep 1
c0=$(count_audit confirmation)
task "TAPE avant chaque action"
ui_wait_text "Autoriser cette action" 10 && pass "autonomy = Supervisé: a plain action asks first" || fail "no confirmation for a plain action"
ui_tap --role button "Refuser"
wait_audit done "non faite" 20 && pass "… and Refuser stops it" || fail "deny did not reach the model"
stap --role radio "Pilote automatique complet"; sleep 1
grep -q '"autonomy": *"full"' "$SJ" && fail "full autopilot turned on without its confirmation" || pass "full autopilot asks before turning on"
stap --role checkbox "compris et je veux"; sleep 0.5
stap --role button "Activer le pilote automatique complet"; sleep 1
c0=$(count_audit confirmation)
task "CONFIRM avec jamais"
wait_audit done "autorisée" 20 && pass "autonomy = full: a sensitive action runs without asking" || fail "sensitive action did not run in full autopilot"
(( $(count_audit confirmation) == c0 )) && pass "… and no confirmation was requested" || fail "a confirmation was requested in full autopilot"
stap --role radio "Semi-pilote automatique"; sleep 1
stap --role checkbox "Supprimer ou écraser quelque chose"; sleep 1
c0=$(count_audit confirmation)
task "CONFIRM sans la case supprimer"
(( $(count_audit confirmation) == c0 )) && pass "unchecking 'Supprimer ou écraser quelque chose': a delete no longer asks" || fail "delete still asked after unchecking it"
stap --role checkbox "Supprimer ou écraser quelque chose"; sleep 1
c0=$(count_audit confirmation)
task "CONFIRM avec la case"
(( $(count_audit confirmation) > c0 )) && pass "checked again: a delete asks again" || fail "delete did not ask after re-checking"
ui_wait 5 --role button "Autoriser" >/dev/null && ui_tap --role button "Autoriser"
wait_audit done "autorisée" 20 || true

stap --role textbox "Applications bloquées - Ajouter"; ui_type "gnome-text-editor"; ui_key Return; sleep 1
grep -q '"gnome-text-editor"' "$SJ" && pass "blocked app saved" || fail "blocked app not saved"
task "TAPE dans une app bloquée"
ui_wait_text "fait partie des applications bloquées" 10 && pass "an app on the block list: the action is blocked and the card says why" || fail "action not blocked in a blocked app"
stap --role button --exact "Retirer gnome-text-editor"; sleep 1
task "TAPE app débloquée"
wait_audit done "Texte tapé" 20 && pass "removed from the list: the action runs again" || fail "action still blocked after removing the app"

setnum "Étapes max par tâche" 3
task "ETAPES nombreuses"
ui_wait_text "Limite de 3 étapes atteinte" 10 && pass "Étapes max = 3: the task stops at 3 steps, explained in French" || fail "step limit not applied/explained"
setnum "Étapes max par tâche" 50

page "Modèles"
stap --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "gpt-5.4-mini"; ui_key Tab; sleep 1
page "Sécurité"
setnum "Plafond par session" 0.5
task "ETAPES CHER"
ui_wait_text "Plafond de dépense de la session atteint" 10 && pass "Plafond par session 0,5 $: the task stops, explained in French" || fail "budget cap not applied/explained"
shot 02-budget
setnum "Plafond par session" 0
page "Modèles"
stap --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "agent-model"; ui_key Tab; sleep 1
page "Sécurité"

stap --role button --exact "Lancer à l'ouverture de session"; sleep 2
ls "$HOME/.config/autostart/" 2>/dev/null
grep -l "opendive" "$HOME"/.config/autostart/*.desktop >/dev/null 2>&1 && pass "Lancer à l'ouverture de session: an autostart entry is created" || fail "no autostart entry"
stap --role button --exact "Lancer à l'ouverture de session"; sleep 2
ls "$HOME"/.config/autostart/*.desktop >/dev/null 2>&1 && fail "autostart entry still there after turning it off" || pass "… and removed when turned off"
"$UI_SNAP" --scope screen --max-nodes 4000 --summary 2>/dev/null | grep '"Autoriser les commandes shell"' | grep -q disabled && pass "shell switch shown disabled (not built; the reason is on screenshot 01b-shell)" || fail "shell switch not disabled"
shot 01b-shell

# ═════════ Capture ═════════
page "Capture d’écran"
shot 03-capture
setnum "Largeur maximale" 400
pick "Format" "PNG"
task "bonjour capture png"
chat images "capture png" | tail -2
chat images "capture png" | grep -q "image/png" && pass "Format PNG: the model receives PNG images" || fail "format not applied"
chat observation-has "capture png" "Screenshot: 400x" && pass "Largeur maximale 400: the screenshot is 400 px wide" || fail "max width not applied"
pick "Format" "JPEG"; setnum "Largeur maximale" 1280
stap --role button --exact "Arbre d'accessibilité"; sleep 1
"$UI_SNAP" --scope screen --max-nodes 4000 --summary 2>/dev/null | grep '"Set-of-marks"' | grep -q disabled && pass "a11y tree off: Set-of-marks greyed out" || fail "Set-of-marks still active without the tree"
task "bonjour sans arbre"
chat observation-has "sans arbre" "Interactive elements" && fail "a11y off: the element list is still sent" || pass "Arbre d'accessibilité off: no element list sent to the model"
stap --role button --exact "Arbre d'accessibilité"; sleep 1
task "bonjour avec arbre"
chat observation-has "avec arbre" "Interactive elements" && pass "… on again: the element list is back" || fail "element list missing with the tree on"
pick "Mode" "Flux vidéo"
ui_wait_text "Le flux vidéo coûte plus cher" 5 && pass "video mode: the cost warning opens" || fail "no video cost warning"
shot 04-video-warning
ui_tap --role button --exact "Garder les captures"; sleep 1
grep -q '"mode": *"video"' "$SJ" && fail "Garder les captures switched to video anyway" || pass "Garder les captures keeps the screenshots mode"
pick "Mode" "Flux vidéo"
ui_tap --role checkbox "Je comprends"; ui_tap --role button --exact "Passer en vidéo"; sleep 1.5
grep -q '"mode": *"video"' "$SJ" && pass "Passer en vidéo: video mode saved (panel badge: screenshot 04b-video-badge)" || fail "video mode not saved"
shot 04b-video-badge
pick "Mode" "Captures d'écran (recommandé)"

# ═════════ Modèles ═════════
page "Modèles"
stap --role button "Orchestrateur - Tester ce modèle"
sleep 3; shot 04c-model-test   # the notice « Fonctionne (N ms). » has no accessible text: see the screenshot
chat tools-offered-any ping && pass "Tester ce modèle: the probe (ping tool) reached the model" || fail "model test sent nothing"
stap --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "broken-model"; ui_key Tab; sleep 1
stap --role button --exact "Ajouter un repli"; sleep 1
"$UI_SNAP" --scope screen --max-nodes 4000 --summary >"$OUT/tree-fallback.txt" 2>&1
stap --role textbox "repli 1 - Identifiant"; ui_key ctrl+a; ui_type "agent-model"; ui_key Tab; sleep 1.5
grep -q '"fallbacks"' "$SJ" && pass "fallback saved" || fail "fallback not saved"
f0=$(count_audit fallback)
task "bonjour avec repli"
(( $(count_audit fallback) > f0 )) && pass "primary model down: the fallback model is used (audited)" || fail "no fallback used"
wait_audit done "Réponse simple" 5 && pass "… and the task finishes" || fail "task did not finish with the fallback"
stap --role button "Retirer ce repli"; sleep 1
stap --role textbox "Orchestrateur - Identifiant"; ui_key ctrl+a; ui_type "agent-model"; ui_key Tab; sleep 1

# ═════════ Fournisseurs ═════════
page "Fournisseurs"
ui_tap --role button "Activer Mock server"; sleep 1.5
grep -q '"enabled": *false' "$SJ" && pass "provider switch off saved" || fail "provider switch not saved"
# with its only provider off, the panel asks to connect a model again (and Envoyer would open Premiers pas)
ui_wait_text "Connectez un modèle pour commencer" 10 && pass "provider switched off: the panel says no model is connected" || fail "panel did not react to the disabled provider"
ui_tap --role button "Activer Mock server"; sleep 1.5
ui_text "Connectez un modèle pour commencer" && fail "panel still asks for a model after re-enabling" || pass "switched on again: the panel is ready again"
ui_tap --role button "Afficher ou masquer les détails de Mock server"; sleep 1
shot 05-provider-details
stap --role textbox --exact "Nom"; ui_key ctrl+a; ui_type "Serveur simulé"; ui_key Tab; sleep 1.5
grep -q '"Serveur simulé"' "$SJ" && pass "provider renamed (saved)" || fail "provider name not saved"
stap --role button --exact "Tester la connexion"
ui_wait_text "Connecté" 20 && pass "Tester la connexion: Connecté" || fail "connection test failed"
page "Fournisseurs"
ui_tap --role button "Afficher ou masquer les détails de Serveur simulé"; sleep 1   # fold it again
ui_tap --role button --exact "Ajouter un fournisseur"; sleep 1
shot 06-add-provider
ui_tap --role button "Ollama"; sleep 1.5
grep -q '"ollama"' "$SJ" && pass "Ajouter un fournisseur › Ollama: provider added" || fail "provider not added"
"$UI_SNAP" --scope screen --max-nodes 4000 --summary >"$OUT/tree-providers2.txt" 2>&1
n_before=$(grep -o '"kind": *"' "$SJ" | wc -l)
if grep -q '"ollama"' "$SJ"; then
  # the last « Supprimer » of the page is the new (Ollama) card's; the mock card is folded, its key is safe
  stap --role button --exact --nth -1 "Supprimer"; sleep 1
  ui_tap --role button --exact "Oui, supprimer"; sleep 1.5
  n_after=$(grep -o '"kind": *"' "$SJ" | wc -l)
  (( n_after < n_before )) && pass "Supprimer + Oui, supprimer removes a provider ($n_before → $n_after)" || fail "provider not removed ($n_before → $n_after)"
  grep -q '"mock"' "$SJ" && pass "… the mock provider is still there" || fail "the wrong provider was removed"
  grep -q '"apiKeyRef"' "$SJ" && pass "… and the mock provider still has its key" || fail "the mock key reference is gone"
else
  fail "removal not tried: no provider was added"
fi

# ═════════ Instructions ═════════
page "Instructions"
ui_tap --role button "Garde des réponses courtes"; sleep 1.5
task "bonjour instructions"
chat system-any-contain "Garde des réponses courtes" && pass "an added instruction reaches the model's system prompt" || fail "instruction not in the system prompt"

# ═════════ Skills ═════════
page "Skills"
ui_tap --role button --exact "Ouvrir le dossier"; sleep 2
cat "$OUT/opened.txt" 2>/dev/null
grep -q "skills" "$OUT/opened.txt" 2>/dev/null && pass "Ouvrir le dossier opens the skills folder" || { ui_text "Dossier des compétences" && fail "Ouvrir le dossier only shows the path (not opened)" || fail "Ouvrir le dossier did nothing"; }
ui_tap --role button --exact "Nouvelle compétence"; sleep 1.5
"$UI_SNAP" --scope screen --max-nodes 4000 --summary >"$OUT/tree-skill-editor.txt" 2>&1
shot 07-skill-editor
stap --role textbox --exact "Nom"; ui_type "Dire bonjour"
stap --role textbox --exact "Description"; ui_type "Dit bonjour pour tester les skills"
stap --role textbox "Déclencheurs"; ui_type "/bonjour"; ui_key Return
stap --role textbox --exact "Instructions"; ui_type "Réponds simplement : skill de test actif."
stap --role button --exact "Enregistrer la compétence"; sleep 2
ls "$XDG_CONFIG_HOME"/dev.opendive.app/skills/*/SKILL.md 2>/dev/null
ls "$XDG_CONFIG_HOME"/dev.opendive.app/skills/*/SKILL.md >/dev/null 2>&1 && pass "Nouvelle compétence: SKILL.md written" || fail "no SKILL.md written"
shot 08-skill-saved
s0=$(count_audit skill)
task "/bonjour"
(( $(count_audit skill) > s0 )) && pass "the new skill runs from /bonjour" || fail "the new skill did not activate"
page "Skills"
stap --role button --exact "Activer Explain this screen"; sleep 1.5
grep -q '"explain-screen"' "$SJ" && pass "disabling a skill is saved" || fail "skill disable not saved"
xdotool windowactivate --sync "$EDITOR"; ui_tap --role textbox "Message à OpenDive"; xdotool type --delay 30 "/expl"; sleep 1
ui_text "/explain focus detail" && fail "a disabled skill is still offered in the / menu" || pass "a disabled skill disappears from the / menu"
xdotool key ctrl+a BackSpace
page "Skills"
stap --role button --exact "Activer Explain this screen"; sleep 1
stap --role button "Dupliquer Explain this screen pour la personnaliser"; sleep 1.5
stap --role button --exact "Enregistrer la compétence"; sleep 2
n=$(ls -d "$XDG_CONFIG_HOME"/dev.opendive.app/skills/*/ 2>/dev/null | wc -l)
(( n >= 2 )) && pass "Dupliquer pour personnaliser creates an editable copy ($n skills of yours)" || fail "duplicate not created ($n)"
"$UI_SNAP" --scope screen --max-nodes 4000 --summary >"$OUT/tree-skills2.txt" 2>&1
stap --role button "Supprimer Dire bonjour"; sleep 1
ui_tap --role button --exact "Supprimer" --nth -1; sleep 1.5
n2=$(ls -d "$XDG_CONFIG_HOME"/dev.opendive.app/skills/*/ 2>/dev/null | wc -l)
(( n2 < n )) && pass "Supprimer deletes a skill of yours ($n → $n2)" || fail "skill not deleted ($n → $n2)"

# ═════════ À propos ═════════
page "À propos"
VER="$(<"$E2E_ROOT/VERSION")"; LINE="$("$BIN" --version)"
ui_find --in "$SW" --role button "Version $VER" >/dev/null && pass "À propos › the sidebar footer shows the version (v$VER)" || fail "À propos › no version in the sidebar footer"
ui_wait_text "Date de build" 10 && pass "À propos › the version block is there (Canal, Date de build, Commit, Plateforme)" || fail "À propos › no version block"
for t in "Canal" "Commit" "Plateforme" "Informations système" "Session de bureau" "WebView" "Tauri"; do
  ui_text "$t" && pass "À propos › '$t' is shown" || fail "À propos › '$t' missing"
done
ui_text "$LINE" && pass "À propos › the build line equals 'opendive --version' ($LINE)" || fail "À propos › the build line differs from '$LINE'"
ui_text "Nouveautés de la version $VER" && pass "À propos › the release notes of $VER are shown" || fail "À propos › no release notes for $VER"
ui_text "Corrigé" && ui_text "Ajouté" && pass "À propos › the notes are grouped in French (Ajouté, Corrigé)" || fail "À propos › the notes are not the French ones"
shot 08b-about-version
xclip -selection clipboard -i </dev/null 2>/dev/null
ui_tap --role button --exact "Copier les informations"
ui_wait_text "Copié" 5 && pass "À propos › Copier les informations confirms with « Copié »" || fail "À propos › no confirmation after Copier les informations"
clip="$(xclip -selection clipboard -o 2>/dev/null)"
printf '%s\n' "$clip" >"$OUT/clipboard-report.txt"
assert_contains "À propos › the report starts with the product and version" "$(head -1 <<<"$clip")" "OpenDive $VER"
assert_contains "À propos › the report names the version and channel" "$clip" "Version:  $VER (dev)"
assert_contains "À propos › the report has the build date" "$clip" "Build:    20"
assert_contains "À propos › the report has the platform" "$clip" "Platform: linux"
assert_contains "À propos › the report has the log file" "$clip" "Log file: "
assert_contains "À propos › the report has the WebView and Tauri versions" "$clip" "Tauri:"
(( $(wc -l <<<"$clip") >= 8 )) && pass "À propos › the report is multi-line ($(wc -l <<<"$clip") lines)" || fail "À propos › the report is too short: $clip"
[[ "$clip" != *"$(id -un)"* ]] && pass "À propos › the report holds no user name" || fail "À propos › the report contains the user name"
for l in "Code source sur GitHub" "Signaler un problème" "Texte de la licence"; do
  : >"$OUT/opened.txt"
  ui_tap --role button --exact "$l"; sleep 1.5
  grep -q "https://" "$OUT/opened.txt" && pass "À propos › $l opens $(cat "$OUT/opened.txt")" || fail "À propos › $l opened nothing"
done

# ═════════ Historique: export / import / clear ═════════
page "Historique"
# the wheel over the (longer, 0.6.0: an autonomy row per task) audit list scrolls the list first: seek again
hseek() { stap "$@" || UI_SEEK_MAX_Y=712 ui_seek 520 420 --in "$SW" "$@" || UI_SEEK_MAX_Y=712 ui_seek 520 420 --in "$SW" "$@"; }
hseek --role button --exact "Exporter les réglages"; sleep 2.5
shot 09-export-dialog
xdotool key ctrl+a; xdotool type --delay 20 "$OUT/export.json"; sleep 0.5; xdotool key Return; sleep 2.5
[[ -s "$OUT/export.json" ]] && pass "Exporter les réglages writes the chosen file" || fail "export file not written"
grep -q '"Serveur simulé"' "$OUT/export.json" 2>/dev/null && pass "… with the settings in it" || fail "export file content"
grep -q "sk-e2e-secret" "$OUT/export.json" 2>/dev/null && fail "the export contains the API key" || pass "… and no API key"
page "Général"
pick "Thème" "Sombre"
grep -q '"theme": *"dark"' "$SJ" && pass "theme changed before the import" || fail "theme not changed"
sleep 1; shot 09b-dark-theme  # the version in the panel header and in the sidebar footer, dark (read on the capture)
ui_find --role button "Version $VER" >/dev/null && pass "dark theme: the version label is still in the panel header" || fail "dark theme: no version label"
page "Historique"
hseek --role button --exact "Importer des réglages"; sleep 2.5
shot 10-import-dialog
xdotool key ctrl+l; sleep 0.3; xdotool type --delay 20 "$OUT/export.json"; sleep 0.5; xdotool key Return; sleep 2
stap --role button --exact "Remplacer mes réglages"; sleep 2
grep -q '"theme": *"dark"' "$SJ" && fail "Importer des réglages did not restore the exported theme" || pass "Importer des réglages restores the exported settings (theme back)"
stap --role button --exact "Effacer l'historique"; sleep 1
stap --role button --exact "Oui, tout supprimer"; sleep 2
ui_wait_text "Aucune session pour l'instant" 5 && pass "Effacer l'historique empties it" || fail "history not cleared"

# ═════════ restart: what was changed is kept ═════════
page "Sécurité"; pick "Mode par défaut" "Guider"
grep -q '"defaultMode": *"guide"' "$SJ" && pass "Mode par défaut Guider saved" || fail "default mode Guider not saved"
s="$(mapped "^$SW\$")"; [[ -n "$s" ]] && xdotool windowactivate --sync "$s" key alt+F4; sleep 1
kill "$APP_PID" 2>/dev/null; sleep 2
app_start; wait_window '^OpenDive$' 60; PANEL="$WIN_ID"; sleep 5
ui_wait_text 'Guider" = "checked' 10 && pass "after a restart the panel opens in the default mode (Guider)" || fail "default mode not used at start"
"$BIN" --settings providers >/dev/null 2>&1; wait_window "^$SW\$" 20; sleep 2.5
ui_wait_text "Serveur simulé" 10 && pass "after a restart the provider name is kept" || fail "provider name lost after restart"
page "Instructions"
"$UI_SNAP" --scope screen --max-nodes 4000 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" --one-line textbox | grep -q "Garde des réponses courtes" && pass "after a restart the instructions are kept" || fail "instructions lost"

# ═════════ reset to defaults (last: removes the provider) ═════════
page "Historique"
stap --role button --exact "Rétablir les valeurs par défaut"; sleep 1
stap --role button --exact "Oui, réinitialiser"; sleep 2
ui_wait_text "Connectez un modèle pour commencer" 10 && pass "Rétablir les valeurs par défaut: no provider left, the panel asks to connect a model (still in French: the interface language is kept)" || fail "reset did not reset (or dropped the French interface)"
# The GTK file dialog started gvfs network discovery (wsdd) on the sandbox's bus: it outlives the
# sandbox and keeps the log pipe (and the shared lock) open. Stop it.
pkill -f "wsdd.*$XDG_RUNTIME_DIR" 2>/dev/null; pkill -f "gvfsd.*$XDG_RUNTIME_DIR" 2>/dev/null
e2e_finish
