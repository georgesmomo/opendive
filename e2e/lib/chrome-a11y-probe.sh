#!/usr/bin/env bash
# What a Chromium-based browser needs on Linux to expose its WEB CONTENT to an AT-SPI client.
# Runs INSIDE scripts/x11-sandbox.sh (private session bus + AT-SPI bus, GSETTINGS_BACKEND=memory so
# nothing is written to the user's dconf). Throw-away profile per case, local search site, no sign-in.
#
#   GSETTINGS_BACKEND=memory flock -w 3000 /tmp/opendive-sandbox.lock \
#     scripts/x11-sandbox.sh bash e2e/lib/chrome-a11y-probe.sh [CASE…]
#
# Cases (default: all):
#   off          IsEnabled false before the browser starts, nothing else
#   off-on       IsEnabled false at start, switched on 5 s after the browser is up
#   on           IsEnabled true before the browser starts
#   env          IsEnabled false, browser started with ACCESSIBILITY_ENABLED=1
#   flag         IsEnabled false, browser started with --force-renderer-accessibility
#   on-flag      IsEnabled true + --force-renderer-accessibility
# For each case: does page_text (the agent's read_page) see the document and the result text?
# Env: PROBE_BROWSER (google-chrome), PROBE_OUT (dir for logs, default e2e/out/chrome-a11y-probe),
#      PROBE_NO_SANDBOX=1 (snap binaries run outside their snap).
# Result on 18 Dec 2026 (Chrome 156, Brave 1.101): the web content is exposed in EVERY case, also
# with IsEnabled false and no flag — current Chromium switches its renderer accessibility on when an
# AT-SPI client walks the tree. --force-renderer-accessibility is not needed.
set -uo pipefail
E2E_ROOT="${E2E_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
# shellcheck source=/dev/null
source "$E2E_ROOT/scripts/dev-env.sh" >/dev/null
EX="$CARGO_TARGET_DIR/debug/examples"
BROWSER="${PROBE_BROWSER:-google-chrome}"
OUT="${PROBE_OUT:-$E2E_ROOT/e2e/out/chrome-a11y-probe}"
mkdir -p "$OUT"
ISO="$(mktemp -d "${TMPDIR:-/tmp}/od-chrome-probe.XXXXXX")"
PORT=18971
SITE="http://127.0.0.1:$PORT/search?q=lac&page=1"
PIDS=()
cleanup() { for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill "$p" 2>/dev/null; done; sleep 0.5; rm -rf "$ISO"; }
trap cleanup EXIT

python3 -I "$E2E_ROOT/e2e/fixtures/search-site/server.py" --port "$PORT" >"$OUT/site.out" 2>&1 &
PIDS+=("$!")
for _ in $(seq 40); do grep -q "search site on" "$OUT/site.out" 2>/dev/null && break; sleep 0.25; done

is_enabled() {
  gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
    --method org.freedesktop.DBus.Properties.Get org.a11y.Status IsEnabled 2>&1 | tr -d '\n'
}
set_enabled() { # true|false
  gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
    --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled "<$1>" >/dev/null 2>&1
}

echo "browser: $("$BROWSER" --version 2>/dev/null)"
echo "gsettings backend: ${GSETTINGS_BACKEND:-default}   IsEnabled at sandbox start: $(is_enabled)"

run_case() {
  local name=$1 start_enabled=$2 env_on=$3 flag=$4 late_on=$5
  local prof="$ISO/prof-$name" args=() envs=()
  mkdir -p "$prof"
  set_enabled "$start_enabled"
  args=(--user-data-dir="$prof" --no-first-run --no-default-browser-check --disable-gpu
        --password-store=basic --disable-features=Translate,SigninInterception --ozone-platform=x11)
  [[ "$flag" == 1 ]] && args+=(--force-renderer-accessibility)
  # PROBE_NO_SANDBOX=1: a snap's browser binary run outside its snap cannot use its setuid sandbox
  # helper (local test page only)
  [[ "${PROBE_NO_SANDBOX:-0}" == 1 ]] && args+=(--no-sandbox)
  [[ "$env_on" == 1 ]] && envs=(ACCESSIBILITY_ENABLED=1)
  env "${envs[@]}" "$BROWSER" "${args[@]}" "$SITE" >"$OUT/$name.browser.log" 2>&1 &
  local bp=$!
  PIDS+=("$bp")
  local w=""
  # PROBE_TITLE: window title to wait for (an Electron app shows its own window, not the site)
  for _ in $(seq 60); do w="$(xdotool search --onlyvisible --name "${PROBE_TITLE:-FindIt}" 2>/dev/null | head -1)"; [[ -n "$w" ]] && break; sleep 0.25; done
  sleep 4
  [[ "$late_on" == 1 ]] && { set_enabled true; sleep 3; }
  [[ -n "$w" ]] && xdotool windowactivate "$w" 2>/dev/null
  sleep 1
  local t0=$SECONDS
  "$EX/page_text" --no-enable --max-chars 4000 >"$OUT/$name.page.txt" 2>"$OUT/$name.page.err"
  local rc=$?
  local head; head="$(head -1 "$OUT/$name.page.txt")"
  local hits; hits="$(grep -c '\.example/' "$OUT/$name.page.txt" || true)"
  # a second read 3 s later: does a first AT-SPI walk switch the renderer on by itself?
  sleep 3
  "$EX/page_text" --no-enable --max-chars 4000 >"$OUT/$name.page2.txt" 2>>"$OUT/$name.page.err"
  local hits2; hits2="$(grep -c '\.example/' "$OUT/$name.page2.txt" || true)"
  printf '%-9s start=%-5s env=%s flag=%s late=%s rc=%s result-lines=%s then=%s (%ss) %s\n' \
    "$name" "$start_enabled" "$env_on" "$flag" "$late_on" "$rc" "$hits" "$hits2" "$((SECONDS - t0))" "$head"
  kill "$bp" 2>/dev/null; sleep 1; pkill -f -- "--user-data-dir=$prof" 2>/dev/null; sleep 1
}

CASES=("$@"); ((${#CASES[@]})) || CASES=(off off-on on env flag on-flag)
for c in "${CASES[@]}"; do
  case "$c" in
    off) run_case off false 0 0 0 ;;
    off-on) run_case off-on false 0 0 1 ;;
    on) run_case on true 0 0 0 ;;
    env) run_case env false 1 0 0 ;;
    flag) run_case flag false 0 1 0 ;;
    on-flag) run_case on-flag true 0 1 0 ;;
    *) echo "unknown case $c" ;;
  esac
done
echo "IsEnabled at the end: $(is_enabled)"
