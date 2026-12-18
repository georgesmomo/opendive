#!/usr/bin/env bash
# Scenario 19 — "Nouvelle conversation", used like a person (French UI, simulated model
# e2e/handlers/controls.ts, targets found by role + accessible name):
#   header button (name, tooltip) · the transcript empties and the welcome screen comes back · the composer
#   is focused · the model's next request does NOT carry the first conversation · the history keeps both
#   sessions (database rows and Settings › Historique) · Ctrl+N · the running-task rule (the panel asks,
#   Annuler / Échap keep the task, "Arrêter et commencer" stops it) · a pending question card does not
#   survive · `opendive --new` (idle, and while a task runs).
source "$E2E_ROOT/e2e/lib/common.sh"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend x11
export LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr

NEW="Nouvelle conversation"
sessions() { python3 -I "$E2E_ROOT/e2e/lib/sessions.py" "$XDG_DATA_HOME"; }
wait_done_count() { local i; for ((i = 0; i < ${2:-60} * 2; i++)); do (( $(count_audit done) >= $1 )) && return 0; sleep 0.5; done; return 1; }
wait_more_calls() { local n0=$1 i; for ((i = 0; i < 60; i++)); do (( $(count_audit tool-call) > n0 )) && return 0; sleep 0.5; done; return 1; }
send() { ui_tap --role textbox "Message à OpenDive" || return 1; ui_type "$1"; ui_tap --role button --exact "Envoyer"; }
welcome() { ui_wait_text "Que puis-je faire pour vous" "${1:-10}"; }
close_settings() { local s; s="$(mapped '^OpenDive Settings$')"; [[ -n "$s" ]] && xdotool windowactivate --sync "$s" key alt+F4 2>/dev/null; sleep 1; }

# a real window for the agent to act in (it never acts on OpenDive's own windows)
gnome-text-editor --standalone --ignore-session >"$OUT/editor.log" 2>&1 &
PIDS+=("$!")
wait_window 'Text Editor|Éditeur de texte|New Document|Nouveau document' 40 || { fail "text editor never mapped"; e2e_finish; }
EDITOR="$WIN_ID"; xdotool windowmove "$EDITOR" 40 300 windowsize "$EDITOR" 680 520
e2e_start controls

# like scenario 14: look first (the panel needs a moment after its first paint), then click; one retry
shot 00-start
ui_text "Que puis-je faire pour vous" && fail "the empty state is visible while collapsed" || pass "starts collapsed (compact bar)"
for _ in 1 2 3; do
  ui_tap --role button --exact "Afficher la conversation"
  welcome 4 && break
done
welcome 15 && pass "empty state shown at the start" || fail "no empty state at the start"

# ── the control: visible, named, with its tooltip ──
xy="$(ui_find --role button --exact "$NEW")" && pass "header button 'Nouvelle conversation' is in the accessibility tree" || fail "no 'Nouvelle conversation' button"
shot 01-header-empty

# ── first conversation ──
send "PREMIER sujet tulipes"
wait_done_count 1 30 && pass "first task finished" || fail "first task did not finish"
# (a user bubble has no accessible text: the answer and the done card stand for "the conversation is there")
ui_wait_text "Réponse simple." 10 && pass "the first conversation is in the transcript (answer + done card)" || fail "first conversation not shown"
shot 02-first-conversation
# hover: the tooltip is not in the accessibility tree, 03-tooltip.png is read by a person
xy="$(ui_find --role button --exact "$NEW")"; set -- $xy; ui_move "$1" "$2"; sleep 2
shot 03-tooltip

# ── click it ──
ui_tap --role button --exact "$NEW"
welcome 10 && pass "the welcome screen with its suggestions is back" || fail "welcome screen not back"
ui_text "Réponse simple." && fail "the first conversation is still in the transcript" || pass "the transcript is empty"
ui_text "Ouvre la calculatrice et calcule" && pass "suggestions are offered again" || fail "no suggestions"
shot 04-after-new
# the composer has the focus: typing needs no click
ui_type "SECOND sujet roses"; ui_key Return
wait_done_count 2 30 && pass "second task finished (typed without clicking the composer: it was focused)" || fail "second task not sent: composer was not focused"

# ── what the model received ──
r1="$(chat request-of "PREMIER sujet tulipes" first)"; r2="$(chat request-of "SECOND sujet roses" first)"
log "model requests: first conversation #$r1, second #$r2"
[[ -n "$r1" && -n "$r2" ]] && pass "both tasks reached the model" || fail "requests missing (r1='$r1' r2='$r2')"
chat request-has "$r1" "tulipes" && pass "(control) the first request carries the tulips message" || fail "control: tulips not in the first request"
chat request-has "$r2" "roses" && pass "the second request carries the roses message" || fail "roses not in the second request"
chat request-has "$r2" "tulipes" && fail "the second request still carries the first conversation (tulipes)" || pass "the second request does NOT carry the first conversation's user message"
chat request-has "$r2" "modèle simulé" && fail "the second request carries the first answer" || pass "the second request does NOT carry the first conversation's answer"
m1="$(chat message-count "$r1")"; m2="$(chat message-count "$r2")"
[[ "$m1" == "$m2" && "$m1" -gt 0 ]] && pass "the second conversation starts from nothing: $m2 messages, like the first ($m1)" || fail "message counts differ: first $m1, second $m2"

# ── the history: two sessions, the first one closed, each with its own counters ──
sessions >"$OUT/sessions-2.txt"; cat "$OUT/sessions-2.txt"
(( $(wc -l <"$OUT/sessions-2.txt") == 2 )) && pass "the history database holds two sessions" || fail "sessions: $(wc -l <"$OUT/sessions-2.txt")"
[[ "$(sed -n 1p "$OUT/sessions-2.txt" | cut -f1)" == "PREMIER sujet tulipes" && "$(sed -n 2p "$OUT/sessions-2.txt" | cut -f1)" == "SECOND sujet roses" ]] && pass "each session is titled with its first message" || fail "session titles wrong"
[[ "$(sed -n 1p "$OUT/sessions-2.txt" | cut -f2)" == 1 ]] && pass "the first session is closed (end time recorded)" || fail "first session not closed"
t1="$(sed -n 1p "$OUT/sessions-2.txt" | cut -f3)"; t2="$(sed -n 2p "$OUT/sessions-2.txt" | cut -f3)"
[[ "$t1" == "$t2" && "$t1" -gt 0 ]] && pass "token counters restarted: $t2 for the second session, like the first ($t1)" || fail "token counters: $t1 then $t2"
ui_tap --role button --exact "Réglages"
wait_window '^OpenDive Settings$' 20 || fail "Settings did not open"
sleep 2
ui_tap --role button --exact "Historique"; sleep 2
ui_wait_text "2 sessions" 10 && pass "Settings › Historique lists 2 sessions" || fail "Historique does not say 2 sessions"
ui_text "PREMIER sujet tulipes" && ui_text "SECOND sujet roses" && pass "Historique shows both conversations by title" || fail "titles missing in Historique"
shot 05-history
close_settings

# ── Ctrl+N from the keyboard, typing in the composer ──
# a follow-up in the SAME conversation (no new conversation asked): the model keeps the context, and the
# history keeps one session for both messages
send "TROISIEME sujet"
wait_done_count 3 30 || fail "third task did not finish"
r3="$(chat request-of "TROISIEME sujet" first)"
chat request-has "$r3" "roses" && pass "a follow-up in the same conversation still carries the earlier messages" || fail "the follow-up lost its context"
ui_tap --role textbox "Message à OpenDive"; ui_type "brouillon en cours"
ui_key ctrl+n
welcome 10 && pass "Ctrl+N starts a new conversation (also from the composer)" || fail "Ctrl+N did nothing"
ui_text "Réponse simple." && fail "Ctrl+N left the old transcript" || pass "Ctrl+N emptied the transcript"
# the unsent draft belongs to the person, not to the conversation: it stays
v="$("$UI_SNAP" --scope screen --max-nodes 2500 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" --one-line textbox | grep "Message à OpenDive" | cut -f3-)"
assert_contains "an unsent draft stays in the composer" "$v" "brouillon en cours"
ui_key ctrl+a; ui_key BackSpace

# ── a task is running: the panel asks first ──
s0=$(count_audit stop); k0=$(count_audit tool-call)
send "INTERMINABLE tâche longue"
wait_more_calls "$k0" || fail "slow task did not start"
ui_tap --role button --exact "$NEW"
ui_wait_text "Une tâche est en cours" 8 && pass "running task: the panel asks before doing anything" || fail "no confirmation while a task runs"
ui_find --role button --exact "Arrêter et commencer" >/dev/null && ui_find --role button --exact "Annuler" >/dev/null && pass "the card offers 'Arrêter et commencer' and 'Annuler'" || fail "card buttons missing"
shot 06-confirm
sleep 2
(( $(count_audit stop) == s0 )) && pass "nothing was stopped while the panel asks" || fail "the task was stopped before the answer"
k1=$(count_audit tool-call); sleep 5
(( $(count_audit tool-call) > k1 )) && pass "the task keeps running while the panel asks" || fail "the task stalled"
ui_tap --role button --exact "Annuler"
ui_text "Une tâche est en cours" && fail "the card stays after Annuler" || pass "Annuler closes the card"
ui_text "Que puis-je faire pour vous" && fail "Annuler cleared the transcript" || pass "Annuler: the conversation is untouched"
ui_find --role button --exact "Stop" >/dev/null && pass "Annuler: the Stop button is still there (task running)" || fail "Annuler: no Stop button"
k1=$(count_audit tool-call); sleep 5
(( $(count_audit tool-call) > k1 )) && pass "Annuler: the task goes on" || fail "the task stopped after Annuler"
# Échap answers the question with "Annuler" too
ui_tap --role button --exact "$NEW"
ui_wait_text "Une tâche est en cours" 8 || fail "no card for the Échap check"
ui_key Escape; sleep 1
ui_text "Une tâche est en cours" && fail "Échap did not close the card" || pass "Échap closes the card like Annuler"
(( $(count_audit stop) == s0 )) && pass "Échap did not stop the task" || fail "Échap stopped the task"
# agree
ui_tap --role button --exact "$NEW"
ui_wait_text "Une tâche est en cours" 8 || fail "no card for the final answer"
ui_tap --role button --exact "Arrêter et commencer"
wait_audit stop "" 15 && pass "'Arrêter et commencer' stops the task" || fail "no stop after 'Arrêter et commencer'"
welcome 10 && pass "'Arrêter et commencer': the welcome screen is back" || fail "no welcome screen after Arrêter et commencer"
ui_find --role button --exact "Stop" >/dev/null && fail "a Stop button is still there" || pass "no task is running any more"
ui_text "Prêt" && pass "status is Prêt" || fail "status not Prêt"
sessions >"$OUT/sessions-4.txt"
[[ "$(sed -n 3p "$OUT/sessions-4.txt" | cut -f1)" == "INTERMINABLE tâche longue" && "$(sed -n 3p "$OUT/sessions-4.txt" | cut -f2)" == 1 ]] && pass "the stopped conversation is in the history, closed" || fail "history after the stop: $(tr '\t\n' ' |' <"$OUT/sessions-4.txt")"

# ── a pending question card does not survive ──
send "QUESTION couleur"
ui_wait_text "OpenDive a besoin d’une précision" 20 && pass "question card shown" || fail "no question card"
ui_tap --role button --exact "$NEW"
ui_wait_text "Une tâche est en cours" 8 && pass "a question waiting for an answer counts as a running task" || fail "no confirmation with a pending question"
shot 07-confirm-question
ui_tap --role button --exact "Arrêter et commencer"
welcome 10 && pass "question: the welcome screen is back" || fail "welcome screen not back after the question"
ui_text "OpenDive a besoin d’une précision" && fail "the question card survived into the new conversation" || pass "the question card did not survive"
ui_text "Quelle couleur préférez-vous" && fail "the question text survived" || pass "no question text left"
# the next message is a fresh task, not the answer to the old question
send "CINQUIEME sujet"
wait_done_count 4 30 && pass "after the question: a new message starts a normal task" || fail "the message after the question did not run"
r5="$(chat request-of "CINQUIEME sujet" first)"
chat request-has "$r5" "couleur" && fail "the new conversation still carries the question" || pass "the model does not see the old question"

# ── opendive --new ──
"$BIN" --new >/dev/null 2>&1
welcome 10 && pass "opendive --new starts a new conversation (idle)" || fail "--new did nothing"
ui_text "Réponse simple." && fail "--new left the transcript" || pass "--new emptied the transcript"
k0=$(count_audit tool-call); s0=$(count_audit stop)
send "INTERMINABLE par la ligne de commande"
wait_more_calls "$k0" || fail "slow task did not start"
"$BIN" --new >/dev/null 2>&1
ui_wait_text "Une tâche est en cours" 8 && pass "opendive --new while a task runs: the panel asks first" || fail "--new killed or ignored the running task"
(( $(count_audit stop) == s0 )) && pass "--new did not stop the task by itself" || fail "--new stopped the task silently"
ui_tap --role button --exact "Arrêter et commencer"
welcome 10 && pass "--new then 'Arrêter et commencer': new conversation" || fail "no new conversation after confirming"
sessions >"$OUT/sessions-final.txt"; cat "$OUT/sessions-final.txt"
# tulipes · roses + its follow-up (one session) · INTERMINABLE · QUESTION · CINQUIEME · INTERMINABLE (--new)
(( $(wc -l <"$OUT/sessions-final.txt") == 6 )) && pass "6 conversations in the history, none lost" || fail "sessions in the history: $(wc -l <"$OUT/sessions-final.txt")"
(( $(cut -f2 "$OUT/sessions-final.txt" | grep -c '^1$') == 6 )) && pass "all of them closed" || fail "some session is not closed"
[[ "$(sed -n 2p "$OUT/sessions-final.txt" | cut -f3)" == 2400 ]] && pass "the follow-up was counted in its own conversation (2 calls)" || fail "tokens of the second conversation: $(sed -n 2p "$OUT/sessions-final.txt" | cut -f3)"
shot 08-final
e2e_finish
