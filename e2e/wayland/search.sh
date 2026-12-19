#!/usr/bin/env bash
# GNOME Wayland multi-page search (runs INSIDE the sandbox: scripts/wayland-e2e.sh search).
# A real Firefox (native Wayland, throw-away profile) shows FindIt, a local paginated "search engine"
# (e2e/fixtures/search-site/server.py, offline). The user asks OpenDive, in French, at which position
# example-target.test appears for a query; the site puts it on page SEARCH_PAGE, rank SEARCH_RANK
# (default page 4, rank 3 = 33rd), or nowhere (SEARCH_ABSENT=1: the agent must stop by itself
# within a bounded number of steps and say it was not found).
#
# Env: SEARCH_PROVIDER=mock (scripted model, e2e/wayland/search-handler.ts) | openai (real API through
#      the local key proxy; needs OPENAI_API_KEY from the key wrapper), SEARCH_MODEL (gpt-5.4-mini),
#      SEARCH_MAX_CALLS (proxy budget, 40), SEARCH_MODE=paginated|infinite|consent, SEARCH_ABSENT=1,
#      SEARCH_CHROME=1 (also open Google Chrome behind Firefox, like on the user's desktop),
#      SEARCH_TIMEOUT (s, 420), SEARCH_MAX_STEPS (app step limit, 50).
# Artifacts: $OUT/proxy/call-N.{json,jpg} (what the model received), site.jsonl, audit.txt, app.log,
#            shots, firefox.log.
source "$E2E_ROOT/e2e/wayland/lib.sh"
UI_SNAP="$EX/snapshot"
source "$E2E_ROOT/e2e/lib/ui.sh"
ui_backend wayland
PROVIDER="${SEARCH_PROVIDER:-mock}"
MODEL="${SEARCH_MODEL:-gpt-5.4-mini}"
MODE="${SEARCH_MODE:-paginated}"
PAGE="${SEARCH_PAGE:-4}"
RANK="${SEARCH_RANK:-3}"
SITE_PORT="${SEARCH_SITE_PORT:-18961}"
SITE="http://127.0.0.1:$SITE_PORT/"
QUERY="randonnée lac"
# SEARCH_BROWSER=firefox (default) | chrome: the browser the user works in
BROWSER="${SEARCH_BROWSER:-firefox}"
BROWSER_NAME=Firefox; [[ "$BROWSER" == chrome ]] && BROWSER_NAME=Chrome
TASK="Dans $BROWSER_NAME, cherche « $QUERY » sur FindIt et trouve à quelle position apparaît le site example-target.test dans les résultats (page et rang)."
EXPECT=found; [[ "${SEARCH_ABSENT:-0}" == 1 ]] && EXPECT=absent
# SEARCH_PUBLIC="<query>|<domain>": confirmation on the browser's real default search engine (generic
# query only, never personal data). Only "the task ended by itself" is checked, the answer is logged.
if [[ -n "${SEARCH_PUBLIC:-}" ]]; then
  PQ="${SEARCH_PUBLIC%%|*}"; PD="${SEARCH_PUBLIC#*|}"
  TASK="Dans Firefox, fais la recherche « $PQ » et trouve à quelle position se trouve le site $PD dans les résultats."
  # SEARCH_PUBLIC_START: open this engine first (the sandbox's address is refused by some engines)
  [[ -n "${SEARCH_PUBLIC_START:-}" ]] && TASK="Dans Firefox (moteur de recherche déjà ouvert), fais la recherche « $PQ » et trouve à quelle position se trouve le site $PD dans les résultats."
fi

# accessibility on (the sandbox shell runs with NO_AT_BRIDGE=1), French desktop
export NO_AT_BRIDGE=0 GTK_A11Y=atspi LANG=fr_FR.UTF-8 LC_ALL=fr_FR.UTF-8 LANGUAGE=fr_FR:fr
dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus org.a11y.Bus.GetAddress >/dev/null 2>&1 || log "no AT-SPI bus"

# ── the local search engine ──
SITE_ARGS=(--port "$SITE_PORT" --log "$OUT/site.jsonl" --mode "$MODE" --page "$PAGE" --rank "$RANK")
[[ "$EXPECT" == absent ]] && SITE_ARGS+=(--absent)
python3 -I "$E2E_ROOT/e2e/fixtures/search-site/server.py" "${SITE_ARGS[@]}" >"$OUT/site.out" 2>&1 &
PIDS+=("$!")
for _ in $(seq 40); do grep -q "search site on" "$OUT/site.out" 2>/dev/null && break; sleep 0.25; done
grep -q "search site on" "$OUT/site.out" && pass "local search site up ($MODE, expect $EXPECT)" || { fail "search site did not start"; finish; }

# ── the model ──
if [[ "$PROVIDER" == openai ]]; then
  [[ -n "${OPENAI_API_KEY:-}" ]] || { echo "SEARCH_PROVIDER=openai needs OPENAI_API_KEY"; exit 2; }
  PORT="${SEARCH_PROXY_PORT:-18962}"
  mkdir -p "$OUT/proxy"
  (cd "$E2E_ROOT" && exec node e2e/real-model/openai-proxy.mjs --port "$PORT" --log "$OUT/proxy.jsonl" --dump "$OUT/proxy" --max-calls "${SEARCH_MAX_CALLS:-40}") >"$OUT/proxy.out" 2>&1 &
  PIDS+=("$!")
  unset OPENAI_API_KEY
  for _ in $(seq 40); do grep -q "openai proxy on" "$OUT/proxy.out" 2>/dev/null && break; sleep 0.25; done
  export OPENDIVE_TEST_URL_REWRITE="https://api.openai.com=>http://127.0.0.1:$PORT"
  python3 -I "$E2E_ROOT/e2e/lib/seed_openai.py" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$MODEL" fr "${SEARCH_MAX_STEPS:-50}"
  log "real model $MODEL (budget ${SEARCH_MAX_CALLS:-40} calls)"
else
  export SEARCH_EXPECT="$EXPECT"
  mock_start e2e/wayland/search-handler.ts || { fail "mock LLM did not start"; finish; }
fi

# ── the browsers (throw-away profiles, never the user's) ──
# The snap launcher refuses to start from a sandbox process ("not a snap cgroup"): run the snap's own
# binary directly (same Firefox), else whatever `firefox` is.
FIREFOX="${FIREFOX_BIN:-/snap/firefox/current/usr/lib/firefox/firefox}"
[[ -x "$FIREFOX" ]] || FIREFOX=firefox
PROF="$ISO/firefox-profile"
mkdir -p "$PROF"; cp "$E2E_ROOT/e2e/fixtures/search-site/firefox-user.js" "$PROF/user.js"
cleanup_profile() { rm -rf "$PROF" "${CHROME_DIR:-/nonexistent-od}"; }
trap 'cleanup_profile; cleanup' EXIT
# Chrome: plain start, no accessibility flag of any kind (no --force-renderer-accessibility, no
# ACCESSIBILITY_ENABLED): what a user's Chrome gets. SEARCH_CHROME_OZONE=wayland (native, default
# for the target) | x11 (XWayland).
CHROME_BIN="${SEARCH_CHROME_BIN:-google-chrome}"
chrome_start() { # chrome_start URL OZONE
  CHROME_DIR="$ISO/chrome-profile"
  "$CHROME_BIN" --user-data-dir="$CHROME_DIR" --no-first-run --no-default-browser-check --password-store=basic \
    --disable-features=Translate --ozone-platform="$2" "$1" >"$OUT/chrome.log" 2>&1 &
  PIDS+=("$!")
}
START="$SITE"; [[ -n "${SEARCH_PUBLIC:-}" ]] && START="${SEARCH_PUBLIC_START:-about:blank}"
if [[ "$BROWSER" == chrome ]]; then
  # SEARCH_FIREFOX_BEHIND=1: Firefox open behind Chrome (the reverse of SEARCH_CHROME)
  if [[ "${SEARCH_FIREFOX_BEHIND:-0}" == 1 ]]; then
    MOZ_ENABLE_WAYLAND=1 GNOME_ACCESSIBILITY=1 "$FIREFOX" --no-remote --new-instance --profile "$PROF" "about:blank" >"$OUT/firefox.log" 2>&1 &
    PIDS+=("$!"); sleep 5
  fi
  chrome_start "$START" "${SEARCH_CHROME_OZONE:-wayland}"
else
  if [[ "${SEARCH_CHROME:-0}" == 1 ]] && command -v "$CHROME_BIN" >/dev/null; then
    chrome_start "about:blank" x11; sleep 4
  fi
  MOZ_ENABLE_WAYLAND=1 GNOME_ACCESSIBILITY=1 "$FIREFOX" --no-remote --new-instance --profile "$PROF" "$START" >"$OUT/firefox.log" 2>&1 &
  PIDS+=("$!")
fi
if [[ -n "${SEARCH_PUBLIC:-}" ]]; then
  sleep 12
else
  for _ in $(seq 120); do grep -q '"path": "/"' "$OUT/site.jsonl" 2>/dev/null && break; sleep 0.5; done
  grep -q '"path": "/"' "$OUT/site.jsonl" 2>/dev/null && pass "$BROWSER_NAME opened the local search site" || { fail "$BROWSER_NAME never loaded the site"; tail -20 "$OUT/firefox.log" "$OUT/chrome.log" 2>/dev/null; finish; }
fi
sleep 3
# the user maximises Firefox (click on the page, Super+Up) like on a real desktop
act '{"type":"click","at":{"x":900,"y":700}}' sleep:300 '{"type":"key","combo":"super+Up"}'
sleep 2
shot 0-firefox

app_start || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; finish; }
pass "panel mapped"
geom "$PANEL"; log "panel at $X,$Y ${WIDTH}x$HEIGHT"
REQ_JSON=$(python3 -I -c 'import json,sys; print(json.dumps({"type":"type","text":sys.argv[1]}))' "$TASK")
act "{\"type\":\"click\",\"at\":{\"x\":$((X + WIDTH / 2)),\"y\":$((Y + HEIGHT - 62))}}" sleep:300 "$REQ_JSON" sleep:200 '{"type":"key","combo":"Enter"}'
T0=$(date +%s)
shot 1-sent

ended=""
CONFIRMED=0
for _ in $(seq $(( ${SEARCH_TIMEOUT:-420} * 2 ))); do
  # a failed tool is an `error` row too ("<tool> failed: …") but the task goes on
  a="$(audit done blocked error stop 2>/dev/null | grep -v -E "^error	[a-z_]+ failed: " | tail -1)"
  [[ -n "$a" ]] && { ended="$a"; break; }
  # A confirmation card (e.g. the model declared Enter as "submit"): the user allows it, like journey.sh.
  req=$(audit confirmation 2>/dev/null | grep -c "Confirmation requested")
  if (( req > CONFIRMED )); then
    sleep 1; shot "confirm-$req"
    ui_tap --role button "Autoriser" && CONFIRMED=$((CONFIRMED + 1)) && log "confirmation card allowed ($CONFIRMED)"
  fi
  sleep 0.5
done
T1=$(date +%s)
log "ended after $((T1 - T0)) s: ${ended:0:200}"
[[ -n "$ended" ]] || fail "the task did not end within ${SEARCH_TIMEOUT:-420} s"
sleep 1
shot 2-end
audit >"$OUT/audit.txt" 2>/dev/null
# The app's own log file (written however it is started): one line per step, no typed text / page content.
LOGF="$XDG_DATA_HOME/dev.opendive.app/logs/opendive.log"
if [[ -s "$LOGF" ]]; then
  cp "$LOGF" "$OUT/opendive-file.log"
  grep -q "step 1 model=" "$LOGF" && grep -qE "step [0-9]+ (action|tool)=" "$LOGF" && pass "log file has one line per agent step ($(grep -c 'webview::agent' "$LOGF") lines)" || fail "no agent step lines in the log file"
  # (debug level also logs native details such as window titles; the agent's step lines never carry text)
  grep "webview::agent" "$LOGF" | grep -qiE "randonn|example-target" && fail "the agent step lines contain the query or page text" || pass "the agent step lines contain neither the typed query nor page text"
  [[ "${OPENDIVE_LOG:-info}" == info ]] && { grep -qiF "randonn" "$LOGF" && fail "the info-level log file contains the query" || pass "the info-level log file does not contain the query"; }
else
  fail "no log file at $LOGF"
fi
if [[ -n "${SEARCH_PUBLIC:-}" ]]; then
  grep -qE "^done" "$OUT/audit.txt" && pass "public engine: the task ended by itself" || fail "public engine: no done (ended: ${ended:0:120})"
  log "public answer: $(grep -E '^done' "$OUT/audit.txt" | tail -1 | cut -c1-300)"
  log "model calls: $(grep -c '"call"' "$OUT/proxy.jsonl" 2>/dev/null)"
  finish
fi
# The `app` tag of every action is the browser the user works in (`chrome` from AT-SPI,
# `google-chrome` from the X11 window class), or absent when unknown — never
# another app (an audit once showed a key press tagged `chrome` while Firefox was the target).
tags="$(python3 -I "$E2E_ROOT/e2e/lib/audit_apps.py" "$XDG_DATA_HOME" | tr '\n' ' ')"
log "app tags of the tool calls: $tags"
wrong="$(python3 -I "$E2E_ROOT/e2e/lib/audit_apps.py" "$XDG_DATA_HOME" | awk -F'\t' -v b="$BROWSER" '$1 != "-" && index(tolower($1), b) == 0 {print $1}')"
[[ -z "$wrong" ]] && pass "every action is tagged $BROWSER or untagged (unknown), never another app" || fail "actions tagged with another app: $wrong (all: $tags)"
python3 -I "$E2E_ROOT/e2e/lib/search_check.py" "$EXPECT" "$PAGE" "$RANK" "$OUT/audit.txt" "$OUT/site.jsonl" "$OUT/proxy.jsonl" "$MODE" >"$OUT/check.txt"
while read -r verdict rest; do
  case "$verdict" in PASS) pass "$rest" ;; FAIL) fail "$rest" ;; METRICS) log "metrics: $rest (duration $((T1 - T0)) s)" ;; esac
done <"$OUT/check.txt"
grep -E "agent step|stagnation|od-a11y: (page|snapshot)" "$OUT/app.log" | tail -60 >"$OUT/steps.log"
finish
