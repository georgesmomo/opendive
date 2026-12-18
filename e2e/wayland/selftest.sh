#!/usr/bin/env bash
# Wayland variant of scripts/selftest.sh (runs INSIDE the sandbox via scripts/wayland-e2e.sh selftest):
#  1. native self-test of the Platform bridge (OPENDIVE_SELFTEST) with the GNOME backend; checks that
#     need X11-only features (window list, focus, the xterm typing target) are expected to skip/fail
#     and are reported as XFAIL rather than failures (see EXPECTED_WAYLAND below);
#  2. CLI flags (--hide first launch, --toggle, --show, --hide, --settings) on the XWayland panel,
#     and the panel stays above a maximized native Wayland window after --toggle/--show;
#  3. system_os/permissions as reported by the self-test detail.
source "$E2E_ROOT/e2e/wayland/lib.sh"
# Checks whose failure is a known GNOME Wayland limit (no window list / active window / focus).
EXPECTED_WAYLAND='apps\.|focus|previous|window|system\.shortcuts'

target_start || fail "target"
# same keyless streaming mock as scripts/selftest.sh
printf '%s' '{ "default": { "text": "one two three four five six seven eight nine ten eleven twelve", "chunkDelayMs": 80 } }' >"$OUT/mock-script.json"
(cd "$E2E_ROOT" && exec node_modules/.bin/tsx packages/core/test/support/mock-llm-cli.ts --port 0 --script "$OUT/mock-script.json" --quiet) >"$OUT/mock.log" 2>&1 &
PIDS+=("$!")
for _ in $(seq 100); do grep -q "listening on" "$OUT/mock.log" 2>/dev/null && break; sleep 0.1; done
BASE="$(sed -n 's/.*listening on \(http[^ ]*\).*/\1/p' "$OUT/mock.log" | head -1)"
export OPENDIVE_SELFTEST_SSE_URL="$BASE/chat/completions" OPENDIVE_SELFTEST_INPUT=0
OPENDIVE_SELFTEST="$OUT/report.json" "$BIN" >"$OUT/app-selftest.log" 2>&1 &
P=$!; PIDS+=("$P")
handled=0
for _ in $(seq 600); do
  kill -0 $P 2>/dev/null || break
  mapfile -t reqs < <(grep -o "\[selftest\] REQUEST .*" "$OUT/app-selftest.log" 2>/dev/null)
  while (( handled < ${#reqs[@]} )); do
    req="${reqs[$handled]#\[selftest\] REQUEST }"; handled=$((handled + 1))
    log "request: $req"
    case "$req" in
      # pressed through Mutter (like a real key): XWayland grabs only fire while an XWayland window
      # has the focus, so this is expected to fail on GNOME Wayland (use the GNOME custom shortcut).
      shortcut\ *) sleep 0.2; act "{\"type\":\"key\",\"combo\":\"${req#shortcut }\"}" ;;
      click-panel)
        w=$(mapped '^OpenDive$'); geom "$w"
        act "{\"type\":\"click\",\"at\":{\"x\":$((X + 3)),\"y\":$((Y + 3))}}" ;;
    esac
  done
  sleep 0.2
done
kill $P 2>/dev/null; wait $P 2>/dev/null
python3 - "$OUT/report.json" "$EXPECTED_WAYLAND" >>"$OUT/assertions.txt" <<'PY'
import json, re, sys
try:
    r = json.load(open(sys.argv[1]))
except Exception as e:
    print(f"FAIL selftest report missing ({e})"); sys.exit()
exp = re.compile(sys.argv[2])
for c in r.get("checks", []):
    st = c["status"]
    extra = (c.get("error") or json.dumps(c.get("detail"), ensure_ascii=False) or "")[:160]
    if st == "fail" and exp.search(c["name"]): st = "xfail"
    print(f'{ {"pass":"PASS","fail":"FAIL","skip":"SKIP","xfail":"XFAIL"}[st] } selftest.{c["name"]} {extra}')
PY
grep -E "selftest\." "$OUT/assertions.txt" | sed 's/^/  /'
FAILS=$((FAILS + $(grep -c '^FAIL selftest' "$OUT/assertions.txt")))

# ── CLI flags ──
viewable() { [[ -n "$(mapped "$1")" ]]; }
above() { xprop -id "$(mapped '^OpenDive$')" _NET_WM_STATE 2>/dev/null | grep -q ABOVE; }
cli() { local name=$1 want=$2 title=$3; sleep 1.5
  if viewable "$title"; then got=shown; else got=hidden; fi
  [[ $got == "$want" ]] && pass "cli.$name ($got)" || fail "cli.$name (want $want, got $got)"
}
"$BIN" --hide >"$OUT/app-cli.log" 2>&1 & P=$!; PIDS+=("$P")
for _ in $(seq 120); do xdotool search --name '^OpenDive$' >/dev/null 2>&1 && break; sleep 0.25; done
sleep 3
cli first-launch-hide hidden '^OpenDive$'
"$BIN" --toggle; cli toggle-show shown '^OpenDive$'
above && pass "cli.toggle-show keeps the panel above other windows" || fail "panel lost always-on-top after --toggle"
shot cli-toggle-show
"$BIN" --toggle; cli toggle-hide hidden '^OpenDive$'
"$BIN" --show;   cli show shown '^OpenDive$'
above && pass "cli.show above" || fail "panel not above after --show"
"$BIN" --hide;   cli hide hidden '^OpenDive$'
"$BIN" --settings shortcuts; cli settings shown '^OpenDive Settings$'
shot cli-settings
"$BIN" --stop; sleep 0.5
kill -0 $P 2>/dev/null && pass "cli.stop (app alive)" || fail "cli.stop (app died)"
finish
