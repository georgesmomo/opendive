#!/usr/bin/env bash
# Real-app run with a REAL model (Ollama) in the X11 sandbox.
#   bash scripts/x11-sandbox.sh env OUT=<dir> E2E_ROOT=<repo> OPENDIVE_BIN=<bin> MODEL=<ollama model> CASE=calc|typing|ask \
#        bash e2e/real-model/real-run.sh
# (see e2e/real-model/run-real.sh which does exactly that). Artifacts: screenshots, audit.txt, app.log, timings.txt.
source "$E2E_ROOT/e2e/lib/common.sh"
MODEL="${MODEL:-qwen3i-4t}"
CASE="${CASE:-calc}"
WAIT="${WAIT_S:-1500}"

TEMPLATE="${TEMPLATE:-$E2E_ROOT/e2e/real-model/settings.template.json}"
tpl="$(<"$TEMPLATE")"
tpl="${tpl//__MODEL__/$MODEL}"
tpl="${tpl//__PORT__/${PROXY_PORT:-18931}}"
tpl="${tpl//__LANG__/${UI_LANG:-en}}"
mkdir -p "$XDG_DATA_HOME/dev.opendive.app" "$XDG_CONFIG_HOME/dev.opendive.app"
printf '%s' "$tpl" >"$XDG_DATA_HOME/dev.opendive.app/settings.json"
# OpenAI runs go through e2e/real-model/openai-proxy.mjs, which adds the real key: the app only gets a
# placeholder (file secrets backend, isolated profile deleted at the end).
printf '{"secrets":{"openai-test":"sk-proxy-placeholder"}}' >"$XDG_CONFIG_HOME/dev.opendive.app/secrets.json"
chmod 600 "$XDG_CONFIG_HOME/dev.opendive.app/secrets.json"

TARGET_WIN=""
start_target() {
  case "$CASE" in
    calc|ask)
      gnome-calculator >"$OUT/target.log" 2>&1 &
      PIDS+=("$!")
      wait_window 'Calculat' 30 || { fail "calculator window never mapped"; e2e_finish; }
      TARGET_WIN="$WIN_ID"
      xdotool windowmove "$TARGET_WIN" 100 300
      ;;
    editor)
      gnome-text-editor --standalone --ignore-session >"$OUT/target.log" 2>&1 &
      PIDS+=("$!")
      wait_window 'Text Editor|New Document|Untitled' 40 || { fail "text editor never mapped"; e2e_finish; }
      TARGET_WIN="$WIN_ID"
      xdotool windowmove "$TARGET_WIN" 60 280 windowsize "$TARGET_WIN" 900 560
      ;;
    typing)
      TARGET_FILE="$OUT/typed.txt"; rm -f "$TARGET_FILE"
      xterm -T e2e-target -geometry 70x12+80+300 -fa Monospace -fs 12 -e bash -c "cat > '$TARGET_FILE'" >/dev/null 2>&1 &
      PIDS+=("$!")
      wait_window '^e2e-target$' 30 || { fail "xterm never mapped"; e2e_finish; }
      TARGET_WIN="$WIN_ID"
      ;;
  esac
  sleep 1
}

start_target
app_start
wait_window '^OpenDive$' 60 || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; e2e_finish; }
PANEL="$WIN_ID"
# React boot + first paint; under load the webview may still be black after 3 s and drop the input.
sleep "${BOOT_WAIT:-8}"
xdotool windowactivate "$TARGET_WIN" 2>/dev/null; sleep 0.5
shot 1-before
T0=$SECONDS

case "$CASE" in
  calc)
    start_approver y
    panel_send "compute 12 + 30"
    ;;
  typing)
    start_approver y
    panel_send "type the sentence: Hello from OpenDive"
    ;;
  error)
    # Expected to fail (bad key / unknown model / quota): the panel must explain it.
    panel_send "compute 12 + 30"
    ;;
  editor)
    start_approver y
    SENTENCE="${SENTENCE:-Cet été, ça a été très réussi à Noël.}"
    panel_send "In the text editor, type exactly this sentence: ${SENTENCE}"
    ;;
  ask)
    panel_geom
    xdotool mousemove $((X + 100)) $((Y + HEIGHT - 26)) click 1
    sleep 0.8
    panel_send "which buttons are on screen?"
    ;;
esac

# timings: record when each audit line first appears
( seen=0
  while true; do
    n=$(audit | wc -l)
    if (( n > seen )); then
      audit | sed -n "$((seen + 1)),${n}p" | while IFS= read -r l; do echo "$((SECONDS - T0))s  $l"; done >>"$OUT/timings.txt"
      seen=$n
    fi
    sleep 2
  done ) &
PIDS+=("$!")

if [[ "$CASE" == error ]]; then
  wait_audit error "" "$WAIT" && pass "error reported" || fail "no error within ${WAIT}s"
elif [[ "$CASE" == ask ]]; then
  wait_audit assistant-message "" "$WAIT" && pass "assistant answered" || fail "no answer within ${WAIT}s"
else
  wait_audit done "" "$WAIT" && pass "agent finished (done)" || fail "agent never called done within ${WAIT}s"
fi
settle 2
shot 2-after
echo "total $((SECONDS - T0))s" >>"$OUT/timings.txt"

case "$CASE" in
  calc)
    SNAP="$CARGO_TARGET_DIR/debug/examples/snapshot"
    shown="$("$SNAP" --scope screen --max-nodes 400 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" textbox | tr '\n' '|')"
    log "calculator textboxes: $shown"
    assert_contains "calculator shows 42" "$shown" "42"
    ;;
  typing)
    content="$(cat "$TARGET_FILE" 2>/dev/null)"
    log "typed: $content"
    assert_contains "sentence typed" "$content" "Hello from OpenDive"
    ;;
  error)
    log "error: $(audit error | tail -2)"
    ;;
  editor)
    SNAP="$CARGO_TARGET_DIR/debug/examples/snapshot"
    shown="$("$SNAP" --scope screen --max-nodes 600 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" textbox | tr '\n' '|')"
    log "editor text: $shown"
    log "panel received: $(audit user-message | tail -1)"
    assert_contains "sentence typed with its accents" "$shown" "$SENTENCE"
    ;;
  ask)
    assert_not_contains "no click in ask mode" "$(audit tool-call)" "Click"
    log "answer: $(audit assistant-message | tail -3)"
    ;;
esac
log "audit:"; audit | tail -40
e2e_finish
