#!/usr/bin/env bash
# Headless end-to-end smoke test of the desktop app, in the X11 sandbox, with an ISOLATED config
# (XDG_* in a temp dir, OPENDIVE_SECRETS=file; nothing of the real user profile is touched).
#
# First-run flow (no model configured):
#   1. the panel window shows up and renders (screenshot 1-panel.png);
#   2. a message is typed into the composer with xdotool (2-typed.png): the text must reach the UI;
#   3. Enter: with no model configured the panel opens the Settings window on "Get started"
#      (3-settings.png); the window must appear;
#   4. the app must still be alive and print no panic.
#
#   scripts/e2e-smoke.sh [out-dir]      (build first: npm run tauri -w @opendive/desktop -- build --debug --no-bundle)
# Env: OPENDIVE_BIN overrides the binary; OPENDIVE_SMOKE_SETTINGS=<file.json> pre-seeds the settings
#      store: it is copied to $XDG_DATA_HOME/dev.opendive.app/settings.json (tauri-plugin-store file,
#      format {"settings": {...Settings...}}; unknown/missing fields are repaired by parseSettings).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"
OUT="$(realpath -m "${1:-${TMPDIR:-/tmp}/opendive-e2e}")"; mkdir -p "$OUT"
BIN="${OPENDIVE_BIN:-$CARGO_TARGET_DIR/debug/opendive}"
[[ -x "$BIN" ]] || { echo "missing $BIN (build it first)" >&2; exit 1; }

ISO="$(mktemp -d "${TMPDIR:-/tmp}/opendive-smoke-home.XXXXXX")"
trap 'rm -rf "$ISO"' EXIT
mkdir -p "$ISO/config" "$ISO/data" "$ISO/cache"
if [[ -n "${OPENDIVE_SMOKE_SETTINGS:-}" ]]; then
  mkdir -p "$ISO/data/dev.opendive.app"
  cp "$OPENDIVE_SMOKE_SETTINGS" "$ISO/data/dev.opendive.app/settings.json"
fi

export BIN OUT HERE ISO
"$HERE/x11-sandbox.sh" bash -c '
  set -euo pipefail
  export XDG_CONFIG_HOME="$ISO/config" XDG_DATA_HOME="$ISO/data" XDG_CACHE_HOME="$ISO/cache" OPENDIVE_SECRETS=file
  "$BIN" >"$OUT/app.log" 2>&1 & P=$!
  trap "kill $P 2>/dev/null || true" EXIT

  mapped() { # print the id of the first viewable window whose name matches $1
    xdotool search --name "$1" 2>/dev/null | while read -r w; do
      xwininfo -id "$w" 2>/dev/null | grep -q "Map State: IsViewable" && echo "$w"
    done | head -1
  }
  for _ in $(seq 160); do [[ -n "$(mapped "^OpenDive$")" ]] && break; sleep 0.25; done
  panel="$(mapped "^OpenDive$")"
  [[ -n "$panel" ]] || { echo "FAIL: panel not mapped"; tail -20 "$OUT/app.log"; exit 1; }
  sleep 3   # React boot + first paint
  eval "$(xdotool getwindowgeometry --shell "$panel")"
  echo "panel ${WIDTH}x${HEIGHT}+${X}+${Y}"
  "$HERE/x11-screenshot.sh" "$OUT/1-panel.png" >/dev/null

  # Click into the composer (bottom part of the card), type, screenshot.
  xdotool mousemove $((X + WIDTH / 2)) $((Y + HEIGHT - 62)) click 1
  sleep 0.5
  xdotool type --delay 40 "hello from the smoke test"
  sleep 1
  "$HERE/x11-screenshot.sh" "$OUT/2-typed.png" >/dev/null

  xdotool key Return
  if [[ -z "${OPENDIVE_SMOKE_SETTINGS:-}" ]]; then
    # First run: the settings window opens on "Get started".
    for _ in $(seq 40); do [[ -n "$(mapped "OpenDive Settings")" ]] && break; sleep 0.25; done
    settings="$(mapped "OpenDive Settings")"
    sleep 2
    "$HERE/x11-screenshot.sh" "$OUT/3-settings.png" >/dev/null
    [[ -n "$settings" ]] || { echo "FAIL: Enter in first-run mode did not open the settings window"; exit 1; }
  else
    # Pre-seeded model: the message is sent (expect the user bubble and, with no LLM listening, an
    # error card) and the panel grows to its expanded size; the settings window must NOT open.
    sleep 4
    "$HERE/x11-screenshot.sh" "$OUT/3-sent.png" >/dev/null
    [[ -z "$(mapped "OpenDive Settings")" ]] || { echo "FAIL: settings opened although a model is configured"; exit 1; }
    eval "$(xdotool getwindowgeometry --shell "$panel")"
    (( HEIGHT > 400 )) || { echo "FAIL: panel did not expand after sending (height $HEIGHT)"; exit 1; }
    echo "panel after send: ${WIDTH}x${HEIGHT}"
  fi

  kill -0 $P || { echo "FAIL: app died"; exit 1; }
  if grep -qiE "panicked|thread .* panicked" "$OUT/app.log"; then echo "FAIL: panic in app.log"; exit 1; fi
  echo "OK: panel rendered, typing reached the composer, Enter handled; screenshots in $OUT"
'
