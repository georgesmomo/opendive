#!/usr/bin/env bash
# Shared helpers of the real-app E2E scenarios. Source it INSIDE the sandbox
# (scripts/e2e.sh runs every scenario through scripts/x11-sandbox.sh).
#
# Environment (set by scripts/e2e.sh): E2E_ROOT (repo root), OUT (artifacts dir of this scenario),
# OPENDIVE_BIN (optional). A scenario calls, in order:
#   e2e_start <handler-name> [--no-app]   → mock LLM + isolated profile + app (panel mapped)
#   panel_send "text"                      → click the composer, type, Enter
#   wait_audit / wait_chat / shot / assert_* …
#   e2e_finish                             → exit 0 if no assertion failed
set -uo pipefail
E2E_ROOT="${E2E_ROOT:?E2E_ROOT not set}"
OUT="${OUT:?OUT not set}"
mkdir -p "$OUT"
# shellcheck source=/dev/null
source "$E2E_ROOT/scripts/dev-env.sh"
BIN="${OPENDIVE_BIN:-$CARGO_TARGET_DIR/debug/opendive}"
ISO="$(mktemp -d "${TMPDIR:-/tmp}/opendive-e2e-home.XXXXXX")"
mkdir -p "$ISO/config" "$ISO/data" "$ISO/cache"
export XDG_CONFIG_HOME="$ISO/config" XDG_DATA_HOME="$ISO/data" XDG_CACHE_HOME="$ISO/cache"
export OPENDIVE_SECRETS=file OPENDIVE_LOG="${OPENDIVE_LOG:-info}"
export LC_ALL=C.UTF-8 LANG=C.UTF-8
FAILS=0
PIDS=()

log() { echo "[e2e] $*"; }
cleanup() {
  set +e
  for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill "$p" 2>/dev/null; done
  sleep 0.3
  for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill -9 "$p" 2>/dev/null; done
  rm -rf "$ISO"
}
trap cleanup EXIT

# ── assertions ──
pass() { echo "  PASS  $*"; echo "PASS $*" >>"$OUT/assertions.txt"; }
fail() { echo "  FAIL  $*"; echo "FAIL $*" >>"$OUT/assertions.txt"; FAILS=$((FAILS + 1)); }
expect() { # expect <description> <command…>  (pass when the command succeeds)
  local d=$1; shift
  if "$@"; then pass "$d"; else fail "$d"; fi
}
assert_contains() { # assert_contains <description> <haystack> <needle>
  if [[ "$2" == *"$3"* ]]; then pass "$1"; else fail "$1 (missing '$3' in: ${2:0:300})"; fi
}
assert_not_contains() {
  if [[ "$2" != *"$3"* ]]; then pass "$1"; else fail "$1 (unexpected '$3')"; fi
}
# Known bug that is reported rather than blocking the suite.
xfail() { echo "  XFAIL $*"; echo "XFAIL $*" >>"$OUT/assertions.txt"; }

# ── mock LLM + profile + app ──
mock_start() { # mock_start <handler-name> [--no-seed]
  local seed=(--data "$XDG_DATA_HOME" --config "$XDG_CONFIG_HOME")
  [[ "${2:-}" == "--no-seed" ]] && seed=()
  rm -f "$OUT/mock.base" "$OUT/chat.jsonl" "$OUT/http.log"
  (cd "$E2E_ROOT" && exec node_modules/.bin/tsx e2e/lib/mock.ts "e2e/handlers/$1.ts" --out "$OUT" "${seed[@]}") >"$OUT/mock.log" 2>&1 &
  PIDS+=("$!")
  for _ in $(seq 200); do [[ -s "$OUT/mock.base" ]] && break; sleep 0.1; done
  [[ -s "$OUT/mock.base" ]] || { cat "$OUT/mock.log"; fail "mock LLM did not start"; e2e_finish; }
  MOCK_BASE="$(cat "$OUT/mock.base")"
  log "mock LLM at $MOCK_BASE"
}

app_start() {
  [[ -x "$BIN" ]] || { echo "missing $BIN (build it: npm run tauri -w @opendive/desktop -- build --debug --no-bundle)"; exit 2; }
  "$BIN" "$@" >"$OUT/app.log" 2>&1 &
  APP_PID=$!
  PIDS+=("$APP_PID")
}

mapped() { # id of the first viewable window whose name matches $1
  xdotool search --name "$1" 2>/dev/null | while read -r w; do
    xwininfo -id "$w" 2>/dev/null | grep -q "Map State: IsViewable" && echo "$w"
  done | head -1
}

wait_window() { # wait_window <regex> [timeout-s]  → sets WIN_ID
  local t=${2:-40} i
  for ((i = 0; i < t * 4; i++)); do
    WIN_ID="$(mapped "$1")"; [[ -n "$WIN_ID" ]] && return 0; sleep 0.25
  done
  return 1
}

e2e_start() { # e2e_start <handler> [--no-seed]
  mock_start "$1" "${2:-}"
  app_start
  wait_window '^OpenDive$' 60 || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; e2e_finish; }
  PANEL="$WIN_ID"
  # No wait for the interface: the panel is mapped once its page has loaded, and what is typed
  # while the interface finishes booting lands in the composer (scripts/focus-stress.sh `cold`).
  # E2E_BOOT_WAIT=s waits anyway (screenshots of a fully drawn panel).
  sleep "${E2E_BOOT_WAIT:-0}"
  log "panel $PANEL up"
}

panel_geom() { eval "$(xdotool getwindowgeometry --shell "$PANEL")"; }
shot() { "$E2E_ROOT/scripts/x11-screenshot.sh" "$OUT/$1.png" >/dev/null 2>&1 || true; }

panel_click_composer() {
  panel_geom
  xdotool mousemove $((X + WIDTH / 2)) $((Y + HEIGHT - 62)) click 1
  sleep 0.4
}
panel_send() { # panel_send "text"
  panel_click_composer
  xdotool type --delay 25 -- "$1"
  sleep 0.3
  xdotool key Return
}
panel_focus() { # click the panel header (focus without typing into the composer)
  panel_geom
  xdotool mousemove $((X + WIDTH / 2)) $((Y + 20)) click 1
  sleep 0.3
}

# Background approver: whenever a confirmation card appears, press `y` like a user would (the app is
# expected to have given the panel the keyboard focus). Pass "n" to deny instead.
approve_loop() {
  local key=${1:-y} seen=0 n
  while true; do
    n=$(count_audit confirmation "Confirmation requested")
    if (( n > seen )); then
      seen=$n; sleep 1; xdotool key "$key"
    fi
    sleep 0.4
  done
}
start_approver() { approve_loop "${1:-y}" & PIDS+=("$!"); }

# ── observation helpers ──
audit() { python3 -I "$E2E_ROOT/e2e/lib/audit.py" "$XDG_DATA_HOME" "$@"; }
wait_audit() { # wait_audit <kind> <substring> [timeout-s]
  local t=${3:-60} i
  for ((i = 0; i < t * 4; i++)); do
    audit "$1" | grep -qF -- "$2" && return 0
    sleep 0.25
  done
  return 1
}
count_audit() { audit "$1" | grep -cF -- "${2:-}" || true; }
chat_count() { [[ -f "$OUT/chat.jsonl" ]] && wc -l <"$OUT/chat.jsonl" || echo 0; }
wait_chat_count() { # wait_chat_count <n> [timeout-s]
  local t=${2:-60} i
  for ((i = 0; i < t * 4; i++)); do (( $(chat_count) >= $1 )) && return 0; sleep 0.25; done
  return 1
}
# jq-less access to chat.jsonl via python
chat() { python3 -I "$E2E_ROOT/e2e/lib/chat.py" "$OUT/chat.jsonl" "$@"; }

settle() { sleep "${1:-1.5}"; } # let the UI render the last event before a screenshot

app_logfile() { find "$XDG_DATA_HOME" -name opendive.log 2>/dev/null | head -1; } # timestamped log of the app
e2e_finish() {
  audit >"$OUT/audit.txt" 2>/dev/null
  # The profile is deleted on exit: keep the timestamped log next to app.log (timings).
  local lf; lf="$(app_logfile)"; [[ -n "$lf" ]] && cp "$lf" "$OUT/app-ts.log" 2>/dev/null
  shot final
  kill -0 "${APP_PID:-0}" 2>/dev/null || { [[ -n "${APP_PID:-}" ]] && fail "app died during the scenario"; }
  if grep -qiE "panicked" "$OUT/app.log" 2>/dev/null; then fail "panic in app.log"; fi
  if (( FAILS > 0 )); then echo "RESULT: FAIL ($FAILS)"; exit 1; fi
  echo "RESULT: PASS"
  exit 0
}
