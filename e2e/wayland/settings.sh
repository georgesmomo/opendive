#!/usr/bin/env bash
# GNOME Wayland: the Settings window must never open under the always-on-top panel (runs INSIDE the
# sandbox: scripts/wayland-e2e.sh settings; OPENDIVE_WL_SANDBOX_SIZE=1920x1080 for a full-HD monitor).
# Opened three ways (`opendive --settings voice`, the panel's gear button, `opendive --settings` =
# the tray's "Settings…" entry, same Rust function), with the panel expanded (its tallest state).
# Geometry from Mutter's side: the client window and the frame window Mutter's frames client puts
# around it (title bar included), read from the shell's own Xwayland; plus the screenshots.
source "$E2E_ROOT/e2e/wayland/lib.sh"
UI_SNAP="$EX/snapshot"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend wayland
export NO_AT_BRIDGE=0 GTK_A11Y=atspi LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr

D="$XDG_DATA_HOME/dev.opendive.app"; C="$XDG_CONFIG_HOME/dev.opendive.app"; mkdir -p "$D" "$C"
# French interface chosen by the user (the default is English): the targets below have French names
printf '{"settings":{"general":{"language":"fr","languageSet":true},"onboardingDone":true,"lastSeenVersion":"%s","providers":[{"id":"mock","kind":"openai-compatible","label":"OpenAI-compatible","enabled":true,"baseUrl":"http://127.0.0.1:9","apiKeyRef":"mock-api-key"}],"roles":{"orchestrator":{"providerId":"mock","model":"agent-model"}}}}' "$(<"$E2E_ROOT/VERSION")" >"$D/settings.json"
printf '{"secrets":{"mock-api-key":"sk-e2e-secret"}}' >"$C/secrets.json"; chmod 600 "$C/secrets.json"

# visible rectangle of a top-level X window: its frame window when Mutter framed it, else itself
outer() { # outer <client id> → sets O_X O_Y O_W O_H (frame incl. title bar), T (title bar height)
  local id=$1 parent ext
  parent="$(xwininfo -children -id "$id" 2>/dev/null | sed -n 's/^ *Parent window id: \(0x[0-9a-f]*\).*/\1/p')"
  ext="$(xprop -id "$id" _NET_FRAME_EXTENTS 2>/dev/null | sed -n 's/.* = //p' | tr -d ' ')"
  eval "$(xdotool getwindowgeometry --shell "$id" | sed 's/^/C_/')"
  local l=0 r=0 t=0 b=0
  [[ -n "$ext" ]] && IFS=, read -r l r t b <<<"$ext"
  O_X=$((C_X - l)); O_Y=$((C_Y - t)); O_W=$((C_WIDTH + l + r)); O_H=$((C_HEIGHT + t + b)); T=$t
  # Framed by Mutter's frames client: the client's own position is not reliable from here (it read
  # 37 px too low in the sandbox); the frame window is, once its invisible resize border (same on
  # every side) is taken off.
  local root; root="$(xwininfo -root | sed -n 's/.*Window id: \(0x[0-9a-f]*\).*/\1/p')"
  if [[ -n "$parent" && $((parent)) -ne $((root)) ]]; then
    local fx fy fw fh inv
    fx=$(xwininfo -id "$parent" | awk '/Absolute upper-left X/{print $4}')
    fy=$(xwininfo -id "$parent" | awk '/Absolute upper-left Y/{print $4}')
    fw=$(xwininfo -id "$parent" | awk '/Width:/{print $2}')
    fh=$(xwininfo -id "$parent" | awk '/Height:/{print $2}')
    inv=$(((fw - C_WIDTH - l - r) / 2))
    O_X=$((fx + inv)); O_Y=$((fy + inv)); O_W=$((fw - 2 * inv)); O_H=$((fh - 2 * inv))
  fi
  echo "  client $id at $C_X,$C_Y ${C_WIDTH}x$C_HEIGHT, frame extents [$ext], parent $parent → visible $O_X,$O_Y ${O_W}x$O_H" >>"$OUT/geometry.txt"
}
client_of() { # the app's own window with that exact title (not the frame Mutter's frames client draws)
  local id
  for id in $(xdotool search --name "^$1\$" 2>/dev/null); do
    xprop -id "$id" WM_CLASS 2>/dev/null | grep -q '"opendive"' || continue
    xwininfo -id "$id" 2>/dev/null | grep -q IsViewable && { echo "$id"; return; }
  done
}
above() { # above <a> <b>: a is stacked above b (root _NET_CLIENT_LIST_STACKING, bottom → top)
  local list ia=-1 ib=-1 i=0 w
  list="$(xprop -root _NET_CLIENT_LIST_STACKING | sed 's/.*# //; s/,//g')"
  for w in $list; do
    (( w == $1 )) && ia=$i
    (( w == $2 )) && ib=$i
    i=$((i + 1))
  done
  (( ia > ib && ib >= 0 ))
}
check_clear() { # check_clear <label>
  local s p
  for _ in $(seq 20); do s="$(client_of 'OpenDive Settings')"; [[ -n "$s" ]] && break; sleep 0.25; done
  p="$(client_of OpenDive)"
  [[ -n "$s" ]] || { fail "$1: Settings did not open"; return; }
  sleep 1.5
  echo "== $1" >>"$OUT/geometry.txt"
  outer "$p"; local px=$O_X py=$O_Y pw=$O_W ph=$O_H
  outer "$s"
  shot "$1"
  if (( O_Y >= py + ph || O_Y + O_H <= py || O_X >= px + pw || O_X + O_W <= px )); then
    pass "$1: Settings (title bar included) clear of the panel (panel $px,$py ${pw}x$ph; settings $O_X,$O_Y ${O_W}x$O_H)"
  elif above "$s" "$p" && xprop -id "$s" _NET_WM_STATE | grep -q ABOVE; then
    pass "$1: no room next to the panel: Settings kept in front of it (panel $px,$py ${pw}x$ph; settings $O_X,$O_Y ${O_W}x$O_H)"
  else
    fail "$1: Settings under the panel (panel $px,$py ${pw}x$ph; settings $O_X,$O_Y ${O_W}x$O_H)"
  fi
  local sw sh; read -r sw sh < <(xwininfo -root | awk '/Width:/{w=$2} /Height:/{h=$2} END{print w, h}')
  (( O_X >= 0 && O_Y >= 0 && O_X + O_W <= sw && O_Y + O_H <= sh )) && pass "$1: Settings entirely on screen" || fail "$1: Settings off screen ($O_X,$O_Y ${O_W}x$O_H on ${sw}x$sh)"
  # the user can read and use it: the page heading is reachable in the accessibility tree
  ui_wait 10 --in "OpenDive Settings" --role button "Voix" >/dev/null && pass "$1: Settings navigation readable" || fail "$1: Settings navigation not found"
  # close it like a user: Alt+F4 while it has the focus (it only hides; the app stays). Give it the
  # focus first, like a click on it would (an Alt+F4 that reached the panel would hide the panel).
  xdotool windowactivate --sync "$s" 2>/dev/null; sleep 0.5
  [[ "$(xdotool getwindowfocus 2>/dev/null)" == "$s" ]] && act '{"type":"key","combo":"Alt+F4"}'
  for _ in $(seq 20); do [[ -z "$(mapped '^OpenDive Settings$')" ]] && break; sleep 0.25; done
  [[ -z "$(mapped '^OpenDive Settings$')" ]] && pass "$1: Alt+F4 closes Settings" || fail "$1: Settings still open after Alt+F4"
}

app_start || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; finish; }
sleep 2
ui_find --role button --exact "Afficher la conversation" >/dev/null && { ui_tap --role button --exact "Afficher la conversation"; sleep 2; }
geom "$PANEL"; log "panel at $X,$Y ${WIDTH}x$HEIGHT (expanded)"

"$BIN" --settings voice >/dev/null 2>&1
wait_window '^OpenDive Settings$' 20 || true
check_clear 01-cli-settings-voice

ui_tap --role button --exact "Réglages"
wait_window '^OpenDive Settings$' 20 || true
check_clear 02-panel-gear

"$BIN" --settings >/dev/null 2>&1
wait_window '^OpenDive Settings$' 20 || true
check_clear 03-settings-like-tray

# the user moved the panel elsewhere, then opens Settings again
xdotool windowmove "$PANEL" 120 140; sleep 1.5
"$BIN" --settings models >/dev/null 2>&1
wait_window '^OpenDive Settings$' 20 || true
check_clear 04-after-moving-the-panel

# the usual state: the panel compact (conversation hidden)
ui_tap --role button --exact "Masquer la conversation"; sleep 2
geom "$PANEL"; log "panel at $X,$Y ${WIDTH}x$HEIGHT (compact)"
ui_tap --role button --exact "Réglages"
wait_window '^OpenDive Settings$' 20 || true
check_clear 05-compact-panel-gear
grep -i -e "settings placed" -e "settings window" "$OUT/app.log" | tail -10
[[ -n "${OPENDIVE_WL_SANDBOX_LOG:-}" ]] && cp "$OPENDIVE_WL_SANDBOX_LOG" "$OUT/shell.log"
finish
