#!/usr/bin/env bash
# Keyboard-focus stress test of the panel (runs INSIDE a sandbox, see scripts/focus-stress.sh).
# Repeats one risky sequence N times and records, for every attempt: who has the X11 / Mutter focus
# (`_NET_ACTIVE_WINDOW`: panel, target, settings, none = a native Wayland window or nothing), what the
# web view says about its own focus (document.hasFocus, active element, from the debug log of the
# page), how many key presses reached the composer, and whether the typed token ended up in the
# composer (read back through the accessibility tree, like a screen reader would).
#
#   e2e/focus/stress.sh SEQUENCE N
# Sequences:
#   cold       start the app and type the moment the panel is mapped (FOCUS_COLD_DELAY ms later, default 0)
#   show       opendive --hide, then --show, type at once
#   toggle     opendive --toggle twice (hide, show), type at once
#   header     click the "Show / Hide conversation" header button, type at once
#   newconv    click the "New conversation" header button, type at once
#   taskdone   a task runs and ends (the agent handed the focus to the target app); click the
#              composer, type at once
#   settings   open the Settings from the panel's gear, close them (Alt+F4), type at once (no click)
#   escpanel   a long task runs; click the composer, Escape Escape → the task must stop
#   escheader  same, but the click lands on the header's empty (drag) area, as scenario 04 does
#   esctarget  a long task runs, the target app has the focus; Escape Escape (by design the panel
#              cannot see these keys: recorded, not counted as a failure); then --stop
# Env: FOCUS_BACKEND x11|wayland (set by the driver), FOCUS_SETTLE (s to wait for the composer, 4).
# Output: $OUT/attempts.tsv (one line per attempt) and a summary line "RESULT seq ok/n".
set -uo pipefail
SEQ="${1:?sequence}"; N="${2:-10}"
BACKEND="${FOCUS_BACKEND:-x11}"
if [[ "$BACKEND" == wayland ]]; then
  source "$E2E_ROOT/e2e/wayland/lib.sh"
  UI_SNAP="$EX/snapshot"
  # the sandbox shell runs with NO_AT_BRIDGE=1: the app and the target must expose their tree
  export NO_AT_BRIDGE=0 GTK_A11Y=atspi
  dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus org.a11y.Bus.GetAddress >/dev/null 2>&1 || true
else
  source "$E2E_ROOT/e2e/lib/common.sh"
  EX="$CARGO_TARGET_DIR/debug/examples"
  UI_SNAP="$EX/snapshot"
  # the debug log of the page (focus, key presses) exists only in sandboxes
  export OPENDIVE_SANDBOX=1
fi
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend "$BACKEND"
export OPENDIVE_DEBUG_INPUT=1
SETTLE="${FOCUS_SETTLE:-4}"
TSV="$OUT/attempts.tsv"
printf 'seq\ti\tok\txfocus\twebview\tkeys_on_composer\tvalue\tnote\n' >"$TSV"

# ── the pieces ──
start_mock() {
  if [[ "$BACKEND" == wayland ]]; then mock_start e2e/handlers/controls.ts; else mock_start controls; fi
}
APP_PID=""
start_app() { # → PANEL, MAP_MS (time from launch to the panel mapped)
  local t0 i
  : >"$OUT/app.log"
  t0=$(date +%s%3N)
  "$BIN" >>"$OUT/app.log" 2>&1 &
  APP_PID=$!; PIDS+=("$APP_PID")
  PANEL=""
  for ((i = 0; i < 1200; i++)); do PANEL="$(mapped '^OpenDive$')"; [[ -n "$PANEL" ]] && break; sleep 0.05; done
  MAP_MS=$(($(date +%s%3N) - t0))
  [[ -n "$PANEL" ]]
}
stop_app() {
  [[ -n "$APP_PID" ]] || return 0
  kill "$APP_PID" 2>/dev/null
  for _ in $(seq 40); do kill -0 "$APP_PID" 2>/dev/null || break; sleep 0.1; done
  kill -9 "$APP_PID" 2>/dev/null
  APP_PID=""
  sleep 0.3
}
start_target() {
  TSTATE="$OUT/target.json"; rm -f "$TSTATE"
  if [[ "$BACKEND" == wayland ]]; then
    python3 "$E2E_ROOT/e2e/wayland/target.py" "$TSTATE" >"$OUT/target.log" 2>&1 &
  else
    GDK_BACKEND=x11 python3 "$E2E_ROOT/e2e/wayland/target.py" "$TSTATE" >"$OUT/target.log" 2>&1 &
  fi
  PIDS+=("$!")
  for _ in $(seq 80); do grep -q '"ready": true' "$TSTATE" 2>/dev/null && break; sleep 0.25; done
  TARGET_X11="$(mapped '^od-wl-target$')"
}
type_now() {
  if [[ "$BACKEND" == wayland ]]; then _ui_act "$(_ui_json_text "$1")"; else xdotool type --delay 25 -- "$1"; fi
}
key_now() { ui_key "$1"; }
# the target app's text field (lower part of the maximised target window), away from the panel
# (expanded during a task, it can cover x = 300)
focus_target() {
  local x=300
  if [[ -n "${PANEL:-}" ]] && geom_of "$PANEL" 2>/dev/null && ((X < 300 + 60 && X + WIDTH > 300 - 60)); then
    x=$((X + WIDTH + 150))
  fi
  ui_click "$x" 560; sleep 0.4
}
panel_xy() { geom_of "$PANEL"; }
geom_of() {
  local g
  g="$(xdotool getwindowgeometry --shell "$1" 2>/dev/null)" || return 1
  eval "$g"
}
composer_xy() { geom_of "$PANEL" && echo "$((X + WIDTH / 2)) $((Y + HEIGHT - 62))"; }
click_composer() { local xy; xy="$(composer_xy)" && set -- $xy && ui_click "$1" "$2"; }
click_header_gap() { geom_of "$PANEL" && ui_click $((X + WIDTH / 2)) $((Y + 20)); }

xfocus() {
  local a
  a="$(xdotool getactivewindow 2>/dev/null)" || { echo none; return; }
  [[ "$a" == "$PANEL" ]] && { echo panel; return; }
  [[ -n "${TARGET_X11:-}" && "$a" == "$TARGET_X11" ]] && { echo target; return; }
  local name; name="$(xdotool getwindowname "$a" 2>/dev/null)"
  [[ "$name" == "OpenDive Settings" ]] && { echo settings; return; }
  echo "other:${name:-$a}"
}
webview_state() { # last focus line of the panel page
  grep -a 'webview\[input:panel\]: focus-state' "$OUT/app.log" | tail -1 | sed 's/.*focus-state [a-z-]* //; s/ /,/g'
}
keys_mark() { grep -ac 'webview\[input:panel\]: keydown' "$OUT/app.log"; }
keys_on_composer_since() { # $1 = line count of keydowns before
  grep -a 'webview\[input:panel\]: keydown' "$OUT/app.log" | tail -n +"$(($1 + 1))" | grep -c 'on=TEXTAREA' || true
}
composer_value() {
  "$UI_SNAP" --scope screen --max-nodes 1500 --budget-ms 3000 2>/dev/null \
    | python3 -I "$E2E_ROOT/e2e/lib/a11y_values.py" --one-line textbox | awk -F'\t' '$2 ~ /^Message/ {print $3; exit}'
}
wait_value() { # wait_value TOKEN → 0 when the composer holds it
  local i v
  for ((i = 0; i < SETTLE * 4; i++)); do v="$(composer_value)"; [[ "$v" == *"$1"* ]] && { VALUE="$v"; return 0; }; sleep 0.25; done
  VALUE="$v"; return 1
}
clear_composer() {
  local v; v="$(composer_value)"
  [[ -z "$v" ]] && return 0
  click_composer; sleep 0.2
  key_now ctrl+a; key_now BackSpace; sleep 0.3
}
OKS=0
record() { # record OK NOTE  (uses XF, WS, KEYS, VALUE)
  [[ "$1" == 1 ]] && OKS=$((OKS + 1))
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$SEQ" "$I" "$1" "$XF" "$WS" "$KEYS" "${VALUE//$'\t'/ }" "$2" >>"$TSV"
  echo "[$SEQ $I] ok=$1 xfocus=$XF webview=$WS keys=$KEYS value='$VALUE' $2"
}
# click the first header button found by one of these accessible names (exact), without the 0.8 s
# pause of ui_tap: the user types right after the click
tap_any() {
  local n xy
  for n in "$@"; do
    xy="$(ui_find --role button --exact "$n" 2>/dev/null)" || continue
    set -- $xy; ui_click "$1" "$2"; return 0
  done
  return 1
}
wait_audit_count() { # wait_audit_count KIND N TIMEOUT
  local i; for ((i = 0; i < $3 * 4; i++)); do (( $(audit "$1" | grep -c . || true) >= $2 )) && return 0; sleep 0.25; done; return 1
}
send_text() { click_composer; sleep 0.2; type_now "$1"; sleep 0.2; key_now Return; }

# ── setup ──
start_target
start_mock || { echo "mock did not start"; exit 1; }
if [[ "$SEQ" != cold ]]; then
  start_app || { echo "panel never mapped"; exit 1; }
  sleep 3
fi

for ((I = 1; I <= N; I++)); do
  TOKEN="zq${I}x"
  VALUE=""; NOTE=""
  case "$SEQ" in
    cold)
      stop_app
      focus_target
      start_app || { XF=none WS=- KEYS=0; record 0 "panel never mapped"; continue; }
      sleep "$(awk "BEGIN{print ${FOCUS_COLD_DELAY:-0}/1000}")"
      k0=0
      XF="$(xfocus)"
      type_now "$TOKEN"
      NOTE="mapped after ${MAP_MS} ms, typed $((${FOCUS_COLD_DELAY:-0})) ms later"
      ;;
    show|toggle)
      clear_composer; focus_target
      if [[ "$SEQ" == show ]]; then "$BIN" --hide; sleep 0.6; "$BIN" --show; else "$BIN" --toggle; sleep 0.6; "$BIN" --toggle; fi
      t0=$(date +%s%3N)
      k0="$(keys_mark)"; XF="$(xfocus)"
      type_now "$TOKEN"
      t1=$(date +%s%3N)
      # when did the panel get the X focus (polled after typing, up to 3 s)?
      for _ in $(seq 60); do [[ "$(xdotool getactivewindow 2>/dev/null)" == "$PANEL" ]] && break; sleep 0.05; done
      NOTE="typing ended $((t1 - t0)) ms after the CLI returned; panel focused by $(($(date +%s%3N) - t0)) ms ($(xfocus))"
      ;;
    header|newconv)
      clear_composer; focus_target
      if [[ "$SEQ" == header ]]; then tap_any 'Masquer la conversation' 'Afficher la conversation' 'Hide conversation' 'Show conversation' || NOTE="header button not found"
      else tap_any 'Nouvelle conversation' 'New conversation' || NOTE="button not found"; fi
      k0="$(keys_mark)"; XF="$(xfocus)"
      type_now "$TOKEN"
      ;;
    taskdone)
      clear_composer; focus_target
      before="$(audit done | grep -c . || true)"
      send_text "bonjour $I"
      wait_audit_count done $((before + 1)) 30 || NOTE="task did not end"
      sleep 0.3
      XF0="$(xfocus)"
      click_composer
      k0="$(keys_mark)"; XF="$(xfocus)"
      type_now "$TOKEN"
      NOTE="${NOTE} focus after the task: $XF0"
      ;;
    settings)
      clear_composer
      tap_any 'Réglages' 'Settings' || NOTE="gear not found"
      for _ in $(seq 40); do [[ -n "$(mapped '^OpenDive Settings$')" ]] && break; sleep 0.25; done
      sleep 1
      XS="$(xfocus)"
      key_now alt+F4
      for _ in $(seq 40); do [[ -z "$(mapped '^OpenDive Settings$')" ]] && break; sleep 0.1; done
      k0="$(keys_mark)"; XF="$(xfocus)"
      type_now "$TOKEN"
      NOTE="focus while the settings were open: $XS"
      ;;
    escpanel|escheader|esctarget)
      clear_composer; focus_target
      stops0="$(audit stop | grep -c . || true)"
      calls0="$(audit tool-call | grep -c . || true)"
      send_text "INTERMINABLE $I"
      wait_audit_count tool-call $((calls0 + 1)) 30 || NOTE="task never acted"
      if [[ "$SEQ" == escpanel ]]; then click_composer; elif [[ "$SEQ" == escheader ]]; then click_header_gap; else focus_target; fi
      k0="$(keys_mark)"; XF="$(xfocus)"
      # one input session for both presses: under GNOME every `act` call opens a new Mutter session
      # (~0.35 s), and two calls could put the presses further apart than a double press (600 ms)
      if [[ "$BACKEND" == wayland ]]; then _ui_act '{"type":"key","combo":"Escape"}' sleep:150 '{"type":"key","combo":"Escape"}'
      else key_now Escape; sleep 0.15; key_now Escape; fi
      stopped=0; wait_audit_count stop $((stops0 + 1)) 5 && stopped=1
      WS="$(webview_state)"; KEYS="$(grep -a 'webview\[input:panel\]: keydown' "$OUT/app.log" | tail -n +"$((k0 + 1))" | grep -c 'key=Escape' || true)"
      VALUE="stopped=$stopped"
      if [[ "$SEQ" == esctarget ]]; then
        "$BIN" --stop; wait_audit_count stop $((stops0 + 1)) 10
        record "$((1 - stopped))" "by design: Escape went to the target app (not a failure when not stopped)"
      else
        record "$stopped" "$NOTE"
      fi
      sleep 1
      continue
      ;;
    *) echo "unknown sequence $SEQ"; exit 2 ;;
  esac
  WS="$(webview_state)"
  if wait_value "$TOKEN"; then ok=1; else ok=0; fi
  KEYS="$(keys_on_composer_since "${k0:-0}")"
  record "$ok" "$NOTE"
  if [[ "$SEQ" == cold && "$ok" == 0 ]]; then cp "$OUT/app.log" "$OUT/app-cold-fail-$I.log"; fi
done
stop_app
echo "RESULT $SEQ $OKS/$N"
echo "RESULT $SEQ $OKS/$N" >>"$OUT/summary.txt"
exit 0
