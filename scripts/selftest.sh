#!/usr/bin/env bash
# End-to-end self-test of the native bridge, headless (X11 sandbox):
#
#  1. starts the mock LLM (SSE streaming target) and an xterm (focus/typing target);
#  2. runs the app with OPENDIVE_SELFTEST=<report.json>: the panel webview exercises the whole
#     `Platform` through the real Tauri commands (src/platform/tauri/selftest.ts), answering its
#     "REQUEST …" lines with real X11 input (global shortcut key press, click on the panel);
#  3. tests the CLI flags (first launch `--hide`, second instance `--toggle`/`--show`/`--settings`)
#     with xdotool/xwininfo;
#  4. prints a summary; exit code != 0 on any failure.
#
# Isolated: XDG_CONFIG_HOME / XDG_DATA_HOME / XDG_CACHE_HOME in a temp dir, OPENDIVE_SECRETS=file.
#
#   scripts/selftest.sh [out-dir]
# Env: OPENDIVE_BIN (default: $CARGO_TARGET_DIR/debug/opendive, built with
#      `npm run tauri -w @opendive/desktop -- build --debug --no-bundle` so the UI is embedded),
#      OPENDIVE_SELFTEST_INPUT=1 to also type into the xterm (needs od-input).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"
OUT="$(realpath -m "${1:-${TMPDIR:-/tmp}/opendive-selftest}")"
rm -rf "$OUT"; mkdir -p "$OUT"
BIN="${OPENDIVE_BIN:-$CARGO_TARGET_DIR/debug/opendive}"
[[ -x "$BIN" ]] || { echo "missing $BIN (build it first, see header)" >&2; exit 2; }

ISO="$(mktemp -d "${TMPDIR:-/tmp}/opendive-selftest-home.XXXXXX")"
MOCK_PID=""
cleanup() { [[ -n "$MOCK_PID" ]] && kill "$MOCK_PID" 2>/dev/null; rm -rf "$ISO"; }
trap cleanup EXIT

# ── mock LLM (slow chunks so streaming is observable) ──
cat >"$OUT/mock-script.json" <<'JSON'
{ "default": { "text": "one two three four five six seven eight nine ten eleven twelve", "chunkDelayMs": 80 } }
JSON
(cd "$ROOT" && exec node_modules/.bin/tsx packages/core/test/support/mock-llm-cli.ts --port 0 --script "$OUT/mock-script.json" --quiet) \
  >"$OUT/mock.log" 2>&1 &
MOCK_PID=$!
for _ in $(seq 100); do grep -q "listening on" "$OUT/mock.log" 2>/dev/null && break; sleep 0.1; done
BASE="$(sed -n 's/.*listening on \(http[^ ]*\).*/\1/p' "$OUT/mock.log" | head -1)"
[[ -n "$BASE" ]] || { echo "mock LLM did not start:"; cat "$OUT/mock.log"; exit 1; }
echo "mock LLM: $BASE"

export BIN OUT HERE ISO
export OPENDIVE_SELFTEST_SSE_URL="$BASE/chat/completions"
export OPENDIVE_SELFTEST_INPUT="${OPENDIVE_SELFTEST_INPUT:-0}"
export XDG_CONFIG_HOME="$ISO/config" XDG_DATA_HOME="$ISO/data" XDG_CACHE_HOME="$ISO/cache"
export OPENDIVE_SECRETS=file
mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"

set +e
"$HERE/x11-sandbox.sh" bash -c '
  set -uo pipefail
  XT_TITLE=opendive-selftest-xterm
  export od_typed="$OUT/typed.txt"   # lower-case name: the typed command is all lower-case
  xterm -T "$XT_TITLE" -geometry 100x30+60+300 -e bash --norc >/dev/null 2>&1 &
  XT=$!
  for _ in $(seq 100); do W=$(xdotool search --name "^$XT_TITLE\$" 2>/dev/null | head -1); [[ -n "$W" ]] && break; sleep 0.1; done
  xdotool windowactivate --sync "$W" 2>/dev/null; sleep 0.3

  # ── 1. self-test run ──
  OPENDIVE_SELFTEST="$OUT/report.json" OPENDIVE_SELFTEST_XTERM="$XT_TITLE" "$BIN" >"$OUT/app.log" 2>&1 &
  P=$!
  handled=0
  while kill -0 $P 2>/dev/null; do
    mapfile -t reqs < <(grep -o "\[selftest\] REQUEST .*" "$OUT/app.log" 2>/dev/null)
    while (( handled < ${#reqs[@]} )); do
      req="${reqs[$handled]#\[selftest\] REQUEST }"; handled=$((handled + 1))
      echo "  request: $req"
      case "$req" in
        shortcut\ *) sleep 0.2; xdotool key --clearmodifiers "${req#shortcut }" ;;
        click-panel)
          panel=$(xdotool search --name "^OpenDive\$" | while read -r w; do xwininfo -id "$w" | grep -q IsViewable && echo "$w"; done | head -1)
          eval "$(xdotool getwindowgeometry --shell "$panel")"
          xdotool mousemove $((X + 3)) $((Y + 3)) click 1 ;;
        verify-typed) ;;
      esac
    done
    sleep 0.2
  done
  wait $P; echo "app exit code: $?" >"$OUT/exit-code.txt"
  "$HERE/x11-screenshot.sh" "$OUT/after-selftest.png" >/dev/null 2>&1 || true

  # ── 2. CLI flags ──
  viewable() { # viewable <title-regex> -> 0 if a window with that title is mapped
    xdotool search --name "$1" 2>/dev/null | while read -r w; do xwininfo -id "$w" | grep -q IsViewable && echo y; done | grep -q y
  }
  cli() { local name=$1 want=$2 title=$3; sleep 1.2
    if viewable "$title"; then got=shown; else got=hidden; fi
    [[ $got == "$want" ]] && echo "PASS cli.$name ($got)" || echo "FAIL cli.$name (want $want, got $got)"
  }
  "$BIN" --hide >"$OUT/app-cli.log" 2>&1 & P=$!
  for _ in $(seq 120); do xdotool search --name "^OpenDive\$" >/dev/null 2>&1 && break; sleep 0.25; done
  sleep 3
  cli first-launch-hide hidden "^OpenDive\$"
  "$BIN" --toggle; cli second-instance-toggle-show shown "^OpenDive\$"
  "$BIN" --toggle; cli second-instance-toggle-hide hidden "^OpenDive\$"
  "$BIN" --show;   cli show shown "^OpenDive\$"
  "$BIN" --hide;   cli hide hidden "^OpenDive\$"
  "$BIN" --settings shortcuts; cli settings shown "^OpenDive Settings\$"
  "$BIN" --ptt-down; "$BIN" --ptt-up; sleep 0.5
  kill -0 $P 2>/dev/null && echo "PASS cli.ptt-flags (app alive)" || echo "FAIL cli.ptt-flags (app died)"
  kill $P 2>/dev/null; wait $P 2>/dev/null
  kill $XT 2>/dev/null
  true
' 2>&1 | tee "$OUT/sandbox.log"
set -e

echo
python3 - "$OUT" <<'PY'
import json, sys, pathlib
out = pathlib.Path(sys.argv[1])
rc = 0
try:
    r = json.loads((out / "report.json").read_text())
except Exception as e:
    print(f"NO REPORT ({e}); see {out}/app.log"); sys.exit(1)
if r.get("error"):
    print("ERROR:", r["error"]); rc = 1
for c in r.get("checks", []):
    extra = c.get("error") or ""
    if c["status"] == "pass" and c.get("detail") is not None:
        extra = json.dumps(c["detail"], ensure_ascii=False)
    print(f'{c["status"].upper():4} {c["name"]:28} {c["ms"]:6} ms  {extra[:150]}')
s = r.get("summary", {})
print(f'\nplatform checks: {s.get("pass",0)} pass, {s.get("fail",0)} fail, {s.get("skip",0)} skip, {r.get("totalMs","?")} ms')
if not r.get("ok"): rc = 1
cli = [l for l in (out / "sandbox.log").read_text().splitlines() if l.startswith(("PASS cli.", "FAIL cli."))]
print("\n".join(cli))
if any(l.startswith("FAIL") for l in cli) or not cli: rc = 1
typed = out / "typed.txt"
import os
if typed.exists(): print("typed into xterm:", typed.read_text().strip())
elif os.environ.get("OPENDIVE_SELFTEST_INPUT") == "1": print("FAIL input.typed-file (nothing typed into the xterm)"); rc = 1
print(f"\nartifacts: {out}")
sys.exit(rc)
PY
