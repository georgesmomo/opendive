#!/usr/bin/env bash
# What-the-user-sees helpers for the e2e scenarios: find elements in the accessibility tree (role +
# accessible name, as a screen reader would) and click / type / scroll like a person, instead of
# fixed pixel coordinates. Source AFTER e2e/lib/common.sh (X11) or e2e/wayland/lib.sh (GNOME Wayland).
#
#   ui_backend x11|wayland      how to click and type (xdotool, or the od-input `act` example = Mutter)
#   ui_find [--role R] [--exact] [--in WINDOW] [--max-y Y] NAME   → "x y" (centre), exit 1 if not visible
#   ui_wait [timeout-s] ARGS…    wait until ui_find succeeds
#   ui_tap ARGS…                 wait for the element (15 s) then click its centre
#   ui_seek SX SY ARGS…          scroll with the wheel at (SX,SY) until the element is fully visible, click it
#   ui_text TEXT                 true when some element's accessible name or value contains TEXT
#   ui_wait_text TEXT [timeout]  wait for it
#   ui_click X Y / ui_move X Y / ui_type TEXT / ui_key COMBO / ui_wiggle   raw human input
#   ui_drag X1 Y1 X2 Y2          press, move in 10 steps, release
set -uo pipefail
UI_SNAP="${UI_SNAP:-$CARGO_TARGET_DIR/debug/examples/snapshot}"
UI_BACKEND="${UI_BACKEND:-x11}"
UI_MAX_Y="${UI_MAX_Y:-100000}"

ui_backend() { UI_BACKEND="$1"; }

ui_tree() { "$UI_SNAP" --scope screen --max-nodes 2500 --budget-ms 4000 --summary 2>/dev/null; }
ui_find() {
  if [[ "$UI_BACKEND" != wayland ]]; then ui_tree | python3 -I "$E2E_ROOT/e2e/lib/a11y_find.py" "$@"; return; fi
  # GNOME Wayland: OpenDive runs through XWayland and AT-SPI reports its boxes relative to the window:
  # add the window's screen origin (X geometry of the window with that title).
  local out x y wx wy ww wh name w
  out="$(ui_tree | python3 -I "$E2E_ROOT/e2e/lib/a11y_find.py" --with-window "$@")" || return 1
  read -r x y wx wy ww wh name <<<"$out"
  name="${name#\"}"; name="${name%\"}"
  # Two cases seen under Mutter: a decorated window (Settings) has a frame window with the same title
  # whose box is the accessible window plus an even shadow margin; an undecorated one (the panel) has
  # only its client window, shorter than the accessible box by an invisible header (bottom-aligned).
  w="$(xdotool search --name "^${name}\$" 2>/dev/null | while read -r id; do
         xwininfo -id "$id" 2>/dev/null | grep -q IsViewable || continue
         eval "$(xdotool getwindowgeometry --shell "$id" 2>/dev/null)"; echo "$((WIDTH * HEIGHT)) $id"
       done | sort -n | tail -1 | cut -d' ' -f2)"
  if [[ -n "$w" ]]; then
    eval "$(xdotool getwindowgeometry --shell "$w" | sed 's/^/G_/')"
    echo "find $* → a11y $x,$y in '$name' [$wx,$wy ${ww}x$wh], X window $w at $G_X,$G_Y ${G_WIDTH}x$G_HEIGHT" >>"$OUT/ui-debug.log"
    if (( G_WIDTH > ww && G_HEIGHT > wh )); then
      echo "$((x - wx + G_X + (G_WIDTH - ww) / 2)) $((y - wy + G_Y + (G_HEIGHT - wh) / 2))"
    else
      echo "$((x - wx + G_X - (ww - G_WIDTH))) $((y - wy + G_Y - (wh - G_HEIGHT)))"
    fi
  else
    echo "$x $y"
  fi
}
ui_wait() {
  local t=$1 i; shift
  for ((i = 0; i < t * 2; i++)); do ui_find "$@" && return 0; sleep 0.5; done
  return 1
}

_ui_act() { "$CARGO_TARGET_DIR/debug/examples/act" --speed fast "$@" >>"$OUT/act.log" 2>&1; }
_ui_json_text() { python3 -I -c 'import json,sys; print(json.dumps({"type":"type","text":sys.argv[1]}))' "$1"; }

ui_click() {
  # GNOME: hover first, then press, like a hand. A synthetic move + press in the same millisecond
  # reaches a window Mutter has just (re)mapped before Mutter re-picks the surface under the
  # pointer, and the press then goes to whatever was there before (seen right after `--show`: the
  # first click on the panel was lost; with a 250 ms hover it never is). A real mouse always moves
  # over a window for far longer than that before clicking it.
  if [[ "$UI_BACKEND" == wayland ]]; then _ui_act "{\"type\":\"move\",\"to\":{\"x\":$1,\"y\":$2}}" sleep:250 "{\"type\":\"click\",\"at\":{\"x\":$1,\"y\":$2}}"
  else xdotool mousemove "$1" "$2" click 1; fi
}
ui_move() {
  if [[ "$UI_BACKEND" == wayland ]]; then _ui_act "{\"type\":\"move\",\"to\":{\"x\":$1,\"y\":$2}}"
  else xdotool mousemove "$1" "$2"; fi
}
ui_type() {
  if [[ "$UI_BACKEND" == wayland ]]; then _ui_act "$(_ui_json_text "$1")"
  else xdotool type --delay 30 -- "$1"; fi
  # let the web view consume the keystrokes before the next click (it lags under load)
  sleep "${UI_TYPE_SETTLE:-1.5}"
}
ui_key() {
  if [[ "$UI_BACKEND" == wayland ]]; then _ui_act "{\"type\":\"key\",\"combo\":\"$1\"}"
  else xdotool key "$1"; fi
}
ui_scroll_down() { # ui_scroll_down X Y [notches]
  if [[ "$UI_BACKEND" == wayland ]]; then _ui_act "{\"type\":\"scroll\",\"at\":{\"x\":$1,\"y\":$2},\"dx\":0,\"dy\":${3:-2}}"
  else xdotool mousemove "$1" "$2" click --repeat "${3:-2}" --delay 40 5; fi
}
# A hand that keeps moving for ~1.5 s (relative jitter around the current position).
ui_wiggle() {
  local i x y
  if [[ "$UI_BACKEND" == wayland ]]; then
    # each `act` call is a new Mutter session (~0.35 s): 5 moves ≈ 1.8 s of movement
    for i in $(seq 5); do x=$((700 + (i % 5) * 37)); y=$((300 + (i % 3) * 41)); ui_move "$x" "$y"; done
  else
    for i in $(seq 15); do xdotool mousemove_relative -- $(((i % 5) * 7 - 14)) $(((i % 3) * 9 - 9)); sleep 0.1; done
  fi
}
ui_drag() {
  local i
  if [[ "$UI_BACKEND" == wayland ]]; then
    _ui_act "{\"type\":\"drag\",\"from\":{\"x\":$1,\"y\":$2},\"to\":{\"x\":$3,\"y\":$4}}"
  else
    xdotool mousemove "$1" "$2"; sleep 0.2; xdotool mousedown 1; sleep 0.2
    for i in $(seq 1 10); do xdotool mousemove $(($1 + ($3 - $1) * i / 10)) $(($2 + ($4 - $2) * i / 10)); sleep 0.05; done
    sleep 0.2; xdotool mouseup 1
  fi
  sleep 0.8
}

ui_tap() {
  local xy
  xy="$(ui_wait "${UI_WAIT:-15}" "$@")" || {
    UI_FAILS=$((${UI_FAILS:-0} + 1))
    ui_tree >"$OUT/tree-miss-$UI_FAILS.txt" 2>&1
    echo "[ui] not visible: $* (tree in tree-miss-$UI_FAILS.txt)"
    return 1
  }
  set -- $xy
  # UI_TAP_STAMP=file: the time of the click, epoch seconds (latency measured against the app's log)
  [[ -n "${UI_TAP_STAMP:-}" ]] && printf '%s\n' "$EPOCHREALTIME" >"$UI_TAP_STAMP"
  ui_click "$1" "$2"
  sleep 0.8
}
# Either language: the last argument lists the accepted names separated by "|" (first visible wins),
#   ui_tap_any --role button --exact "General|Général"
ui_find_any() {
  local rest=("${@:1:$#-1}") alts n
  IFS='|' read -r -a alts <<<"${*: -1}"
  for n in "${alts[@]}"; do ui_find "${rest[@]}" "$n" && return 0; done
  return 1
}
ui_tap_any() {
  local xy i
  for ((i = 0; i < ${UI_WAIT:-15} * 2; i++)); do xy="$(ui_find_any "$@")" && break; sleep 0.5; done
  [[ -n "$xy" ]] || {
    UI_FAILS=$((${UI_FAILS:-0} + 1))
    ui_tree >"$OUT/tree-miss-$UI_FAILS.txt" 2>&1
    echo "[ui] not visible: $* (tree in tree-miss-$UI_FAILS.txt)"
    return 1
  }
  set -- $xy
  ui_click "$1" "$2"
  sleep 0.8
}
# The interface language control (Settings → General, first screen of the wizard): a list named
# "Language · Langue" whose entries are the languages in their own name ("English", "Français",
# "日本語"…), plus "Follow the system". The Settings sidebar shows "Language · Langue: <name>".
#   ui_language fr|en|system|<native name>   pick it (in whatever language the interface is now)
#   ui_language_is fr|en|<native name>       true when the sidebar shows it as the current one
_ui_lang_name() { case "$1" in en) echo English ;; fr) echo Français ;; *) echo "$1" ;; esac; }
ui_language() {
  local i
  for i in 1 2; do # one retry: the popup sometimes opens late
    ui_tap --role combobox --exact "Language · Langue" || return 1
    sleep 0.6
    local ok=1 name
    if [[ "$1" == system ]]; then name="Follow the system|Suivre le système"; UI_WAIT=4 ui_tap_any --role listitem "$name" && ok=0
    else name="$(_ui_lang_name "$1")"; UI_WAIT=4 ui_tap --role listitem --exact "$name" && ok=0; fi
    if ((ok == 0)); then
      # The first click on a just-opened list only hovers (focuses) the entry now and then (seen in
      # the wizard: entry focused, list still open): Enter picks the focused entry, as a user would.
      sleep 0.4
      ui_find --role combobox --exact "Language · Langue" >/dev/null && ui_text 'Language · Langue" = ' && ui_find_any --role listitem "$name" >/dev/null && { ui_key Return; sleep 0.6; }
      return 0
    fi
    ui_key Escape; sleep 0.5
  done
  return 1
}
ui_language_is() { ui_find --role combobox --exact "Language · Langue" >/dev/null && ui_text "Language · Langue: $(_ui_lang_name "$1")"; }
ui_seek() { # ui_seek SX SY find-args…
  local sx=$1 sy=$2 xy i; shift 2
  for i in $(seq 30); do
    xy="$(ui_find --max-y "${UI_SEEK_MAX_Y:-880}" "$@")" && break
    ui_scroll_down "$sx" "$sy" 2; sleep 0.4
  done
  [[ -n "$xy" ]] || { echo "[ui] not found after scrolling: $*"; return 1; }
  set -- $xy
  ui_click "$1" "$2"
  sleep 0.8
}
# French typography puts a (narrow) no-break space before « : ; ? ! »: compare with plain spaces.
# (the snapshot summary prints names with Rust's {:?}, which writes them as the escapes \u{a0} / \u{202f})
# Other {:?} escapes (combining marks such as the Devanagari virama, "हिन\u{94d}दी") are decoded back.
_ui_norm() { sed 's/\xc2\xa0/ /g; s/\xe2\x80\xaf/ /g; s/\\u{a0}/ /g; s/\\u{202f}/ /g' | perl -CS -pe 's/\\u\{([0-9a-fA-F]+)\}/chr(hex($1))/ge'; }
ui_text() {
  local needle
  needle="$(printf '%s' "$1" | _ui_norm)"
  local tree
  # no `| grep -q` at the end of a pipe: with pipefail, grep's early exit (SIGPIPE upstream) reads as a failure
  tree="$("$UI_SNAP" --scope screen --max-nodes 4000 --budget-ms 4000 --summary 2>/dev/null | _ui_norm)"
  [[ "$tree" == *"$needle"* ]]
}
ui_wait_text() {
  local t=${2:-30} i
  for ((i = 0; i < t * 2; i++)); do ui_text "$1" && return 0; sleep 0.5; done
  # keep what the accessibility tree held, to see why
  UI_FAILS=$((${UI_FAILS:-0} + 1))
  "$UI_SNAP" --scope screen --max-nodes 4000 --budget-ms 4000 --summary >"$OUT/tree-miss-$UI_FAILS.txt" 2>&1
  echo "[ui] text not visible: $1 (tree in tree-miss-$UI_FAILS.txt)"
  return 1
}
