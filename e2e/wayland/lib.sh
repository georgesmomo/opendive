#!/usr/bin/env bash
# Helpers for the GNOME Wayland E2E. Source INSIDE `OPENDIVE_WL_SANDBOX_X11=1 scripts/wayland-sandbox.sh`
# (headless gnome-shell + its own Xwayland: the app runs through XWayland like on a real GNOME
# session, the target app is native Wayland). Reuses the mock LLM runner of the X11 suite (e2e/lib).
# Env: E2E_ROOT, OUT. Drivers: the od-screen `capture` and od-input `act` examples (their own Mutter
# sessions = "the user"), xdotool/xwininfo for XWayland window geometry only.
set -uo pipefail
E2E_ROOT="${E2E_ROOT:?}"; OUT="${OUT:?}"
mkdir -p "$OUT"
# shellcheck source=/dev/null
source "$E2E_ROOT/scripts/dev-env.sh" >/dev/null
BIN="${OPENDIVE_BIN:-$CARGO_TARGET_DIR/debug/opendive}"
EX="$CARGO_TARGET_DIR/debug/examples"
ISO="$(mktemp -d "${TMPDIR:-/tmp}/opendive-wl-e2e.XXXXXX")"
mkdir -p "$ISO/config" "$ISO/data" "$ISO/cache"
export XDG_CONFIG_HOME="$ISO/config" XDG_DATA_HOME="$ISO/data" XDG_CACHE_HOME="$ISO/cache"
export OPENDIVE_SECRETS=file OPENDIVE_LOG="${OPENDIVE_LOG:-info}" LC_ALL=C.UTF-8 LANG=C.UTF-8
# od-input reads the keyboard layout with `gsettings` (dconf file under XDG_CONFIG_HOME); the
# sandbox's gnome-shell uses the user's real profile: give the isolated profile a private COPY of it
# so both agree on the layout (otherwise e.g. AZERTY users get a↔q swaps in the sandbox only).
[[ -f "$HOME/.config/dconf/user" ]] && mkdir -p "$ISO/config/dconf" && cp "$HOME/.config/dconf/user" "$ISO/config/dconf/user"
# NOTE: do not change GSETTINGS_BACKEND here: od-input reads the keyboard layout with `gsettings`
# and must see the same input sources as the sandbox's gnome-shell (which uses the user's dconf
# read-only). Scenarios that WRITE settings use their own keyfile backend (see gnome-shortcut.sh).
FAILS=0
PIDS=()
log() { echo "[wl-e2e] $*"; }
cleanup() {
  set +e
  for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill "$p" 2>/dev/null; done
  sleep 0.3
  for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill -9 "$p" 2>/dev/null; done
  rm -rf "$ISO"
}
trap cleanup EXIT
pass() { echo "  PASS  $*"; echo "PASS $*" >>"$OUT/assertions.txt"; }
fail() { echo "  FAIL  $*"; echo "FAIL $*" >>"$OUT/assertions.txt"; FAILS=$((FAILS + 1)); }

shot() { "$EX/capture" --max-width 0 "$OUT/$1.png" >/dev/null 2>>"$OUT/capture.log" || echo "capture $1 failed"; }
act() { "$EX/act" --speed fast "$@" >>"$OUT/act.log" 2>&1; }

mapped() { # id of the first viewable X window whose name matches $1
  xdotool search --name "$1" 2>/dev/null | while read -r w; do
    xwininfo -id "$w" 2>/dev/null | grep -q "Map State: IsViewable" && echo "$w"
  done | head -1
}
wait_window() { local t=${2:-40} i; for ((i = 0; i < t * 4; i++)); do WIN_ID="$(mapped "$1")"; [[ -n "$WIN_ID" ]] && return 0; sleep 0.25; done; return 1; }
geom() { # → X Y WIDTH HEIGHT
  local g i w="$1"
  for ((i = 0; i < 40; i++)); do
    g="$(xdotool getwindowgeometry --shell "$w" 2>/dev/null)" && [[ "$g" == *WIDTH=* ]] && { eval "$g"; return 0; }
    sleep 0.25
    # the panel window may have been re-created/re-mapped: look it up again
    [[ "$w" == "${PANEL:-}" ]] && { w="$(mapped '^OpenDive$')"; [[ -n "$w" ]] && PANEL="$w"; }
  done
  echo "geom: no geometry for window '$1'" >&2; X=0 Y=0 WIDTH=0 HEIGHT=0; return 1
}

target_start() { # native Wayland target; state in $OUT/target.json
  TSTATE="$OUT/target.json"; rm -f "$TSTATE"
  python3 "$E2E_ROOT/e2e/wayland/target.py" "$TSTATE" >"$OUT/target.log" 2>&1 &
  PIDS+=("$!")
  local i; for ((i = 0; i < 80; i++)); do grep -q '"ready": true' "$TSTATE" 2>/dev/null && return 0; sleep 0.25; done
  return 1
}
tstate() { python3 -c 'import json,sys; s=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {}, s))' "$TSTATE" "$1"; }

mock_start() { # mock_start <handler-module-path>
  rm -f "$OUT/mock.base" "$OUT/chat.jsonl"
  (cd "$E2E_ROOT" && exec node_modules/.bin/tsx e2e/lib/mock.ts "$1" --out "$OUT" --data "$XDG_DATA_HOME" --config "$XDG_CONFIG_HOME") >"$OUT/mock.log" 2>&1 &
  PIDS+=("$!")
  local i; for ((i = 0; i < 200; i++)); do [[ -s "$OUT/mock.base" ]] && break; sleep 0.1; done
  [[ -s "$OUT/mock.base" ]] || { cat "$OUT/mock.log"; return 1; }
  log "mock LLM at $(cat "$OUT/mock.base")"
}

app_start() {
  [[ -x "$BIN" ]] || { echo "missing $BIN"; exit 2; }
  "$BIN" "$@" >"$OUT/app.log" 2>&1 &
  APP_PID=$!; PIDS+=("$APP_PID")
  wait_window '^OpenDive$' 60 || return 1
  # no wait for the interface (see e2e/lib/common.sh e2e_start)
  PANEL="$WIN_ID"; sleep "${E2E_BOOT_WAIT:-0}"
}
audit() { python3 -I "$E2E_ROOT/e2e/lib/audit.py" "$XDG_DATA_HOME" "$@"; }
wait_audit() { local t=${3:-60} i; for ((i = 0; i < t * 4; i++)); do audit "$1" | grep -qF -- "$2" && return 0; sleep 0.25; done; return 1; }

finish() {
  audit >"$OUT/audit.txt" 2>/dev/null
  shot final
  kill -0 "${APP_PID:-0}" 2>/dev/null || { [[ -n "${APP_PID:-}" ]] && fail "app died"; }
  grep -qi panicked "$OUT/app.log" 2>/dev/null && fail "panic in app.log"
  if ((FAILS > 0)); then echo "RESULT: FAIL ($FAILS)"; exit 1; fi
  echo "RESULT: PASS"; exit 0
}
