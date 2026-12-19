#!/usr/bin/env bash
# GNOME Wayland: window behaviour of the panel and the Settings window under Mutter (runs INSIDE the
# sandbox: scripts/wayland-e2e.sh windows; OPENDIVE_WL_SANDBOX_SIZE=1920x1080 for a full-HD monitor).
# Geometry is read from Mutter's side: the X11 frame/client windows of the shell's own Xwayland
# (root coordinates = stage coordinates here) and the screenshots taken through Mutter's ScreenCast.
source "$E2E_ROOT/e2e/wayland/lib.sh"
UI_SNAP="$EX/snapshot"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend wayland
export NO_AT_BRIDGE=0 GTK_A11Y=atspi LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr

dump() { # dump <label>: everything Mutter's Xwayland knows about our windows
  {
    echo "== $1"
    xwininfo -root -tree 2>/dev/null | grep -i -e opendive -e '"OpenDive' | sed 's/^ */  /'
    local w
    for w in $(xdotool search --name '^OpenDive' 2>/dev/null); do
      echo "-- window $w"
      xwininfo -id "$w" 2>/dev/null | grep -E "xwininfo|Absolute|Relative|Width|Height|Map State"
      xprop -id "$w" WM_NORMAL_HINTS _NET_WM_STATE _GTK_FRAME_EXTENTS _NET_FRAME_EXTENTS _MOTIF_WM_HINTS _NET_WM_OPAQUE_REGION 2>/dev/null
    done
  } >>"$OUT/geometry.txt"
}
D="$XDG_DATA_HOME/dev.opendive.app"; C="$XDG_CONFIG_HOME/dev.opendive.app"; mkdir -p "$D" "$C"
# French interface chosen by the user (the default is English): the targets below have French names
printf '{"settings":{"general":{"language":"fr","languageSet":true},"onboardingDone":true,"lastSeenVersion":"%s","providers":[{"id":"mock","kind":"openai-compatible","label":"OpenAI-compatible","enabled":true,"baseUrl":"http://127.0.0.1:9","apiKeyRef":"mock-api-key"}],"roles":{"orchestrator":{"providerId":"mock","model":"agent-model"}}}}' "$(<"$E2E_ROOT/VERSION")" >"$D/settings.json"
printf '{"secrets":{"mock-api-key":"sk-e2e-secret"}}' >"$C/secrets.json"; chmod 600 "$C/secrets.json"

app_start || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; finish; }
sleep 2
dump start
shot 01-start
geom "$PANEL"; log "panel at $X,$Y ${WIDTH}x$HEIGHT"
ui_find --role button --exact "Afficher la conversation" >/dev/null && { ui_tap --role button --exact "Afficher la conversation"; sleep 2; }
geom "$PANEL"; h_exp=$HEIGHT; dump expanded; shot 02-expanded
ui_tap --role button --exact "Masquer la conversation"; sleep 2
geom "$PANEL"; h_col=$HEIGHT; dump collapsed; shot 03-collapsed
ui_tap --role button --exact "Afficher la conversation"; sleep 2
geom "$PANEL"; h_exp2=$HEIGHT; dump re-expanded; shot 04-re-expanded
log "heights: expanded $h_exp, collapsed $h_col, expanded again $h_exp2"
(( h_col < h_exp - 200 )) && pass "collapse shrinks the panel ($h_exp → $h_col px)" || fail "collapse: $h_exp → $h_col px"
(( h_exp2 > h_col + 200 )) && pass "expand grows it again ($h_col → $h_exp2 px)" || fail "expand: $h_col → $h_exp2 px"

collapse_cycle() { # collapse_cycle <label>: the panel is expanded; collapse then expand it
  local a b c
  PANEL="$(mapped '^OpenDive$')"
  geom "$PANEL"; a=$HEIGHT
  log "before $1: X focus $(xdotool getwindowfocus 2>/dev/null), panel $PANEL, $(xprop -id "$PANEL" _NET_WM_STATE 2>/dev/null)"
  if [[ -n "${PROBE:-}" ]]; then
    local xy; xy="$(ui_find --role button --exact "Masquer la conversation")"
    log "probe $1: X pointer before the move: $(xdotool getmouselocation 2>/dev/null); focus: $(xdotool getwindowfocus 2>/dev/null); panel $PANEL; state $(xprop -id "$PANEL" _NET_WM_STATE WM_HINTS 2>/dev/null | tr '\n' ' ')"
    set -- "$1" $xy
    ui_move "$2" "$3"; sleep 0.5
    log "probe $1: X pointer after the move: $(xdotool getmouselocation 2>/dev/null)"
    set -- "$1"
  fi
  ui_tap --role button --exact "Masquer la conversation"; sleep 2
  geom "$PANEL"; b=$HEIGHT; dump "collapsed after $1"; shot "collapsed-after-$1"
  if (( b == a )) && [[ -n "${PROBE:-}" ]]; then
    log "probe: second click on collapse"; ui_tap --role button --exact "Masquer la conversation"; sleep 2
    geom "$PANEL"; log "probe: after 2nd click height $HEIGHT"; shot "probe-2nd-click-$1"
    ui_tap --role button --exact "Demander"; sleep 1
    ui_tree | grep -i -e demander -e agir >>"$OUT/probe.txt"
    log "probe: mode buttons: $(ui_tree | grep -i -e '"Demander' -e '"Agir' | tr -s ' ' | tr '\n' '|')"
    geom "$PANEL"; b=$HEIGHT
  fi
  ui_tap --role button --exact "Afficher la conversation"; sleep 2
  geom "$PANEL"; c=$HEIGHT
  log "after $1: $a → $b → $c"
  (( b < a - 200 && c > b + 200 )) && pass "collapse/expand after $1 ($a → $b → $c)" || fail "collapse/expand after $1 ($a → $b → $c)"
}
ui_tap --role button "Réduire dans la barre des tâches"; sleep 1.5
"$BIN" --toggle >/dev/null 2>&1; sleep 2
collapse_cycle minimise-toggle
# the user worked in another window (the desktop) and comes back to the panel: first click on it
act '{"type":"click","at":{"x":1150,"y":700}}'; sleep 1
log "focus after clicking the desktop: $(xdotool getwindowfocus 2>/dev/null) (panel $(mapped '^OpenDive$'))"
collapse_cycle unfocused
"$BIN" --hide >/dev/null 2>&1; sleep 1.5
"$BIN" --show >/dev/null 2>&1; sleep 2
collapse_cycle cli-hide-show
ui_tap --role button "Masquer dans la zone de notification"; sleep 1.5
"$BIN" --show >/dev/null 2>&1; sleep 2
collapse_cycle button-hide-show
grep -i -e "panel_resize" -e "kept on screen" -e "resize" "$OUT/app.log" | tail -20
[[ -n "${OPENDIVE_WL_SANDBOX_LOG:-}" ]] && cp "$OPENDIVE_WL_SANDBOX_LOG" "$OUT/shell.log"
finish
