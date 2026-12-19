#!/usr/bin/env bash
# What the accessibility tree shows of a Chromium-based browser in the GNOME sandbox (native
# Wayland or XWayland), as OpenDive's read_page sees it. Runs INSIDE scripts/wayland-sandbox.sh
# (OPENDIVE_WL_SANDBOX_X11=1). Throw-away profile, local search site.
#   PROBE_BROWSER (google-chrome), PROBE_OZONE (wayland|x11), PROBE_FIREFOX=1 (also a Firefox behind)
set -uo pipefail
source "$E2E_ROOT/e2e/wayland/lib.sh"
export NO_AT_BRIDGE=0 GTK_A11Y=atspi
dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus org.a11y.Bus.GetAddress >/dev/null 2>&1
B="${PROBE_BROWSER:-google-chrome}"; OZ="${PROBE_OZONE:-wayland}"
python3 -I "$E2E_ROOT/e2e/fixtures/search-site/server.py" --port 18975 >"$OUT/site.out" 2>&1 &
PIDS+=("$!"); sleep 1
if [[ "${PROBE_FIREFOX:-0}" == 1 ]]; then
  mkdir -p "$ISO/ff"; cp "$E2E_ROOT/e2e/fixtures/search-site/firefox-user.js" "$ISO/ff/user.js"
  MOZ_ENABLE_WAYLAND=1 GNOME_ACCESSIBILITY=1 /snap/firefox/current/usr/lib/firefox/firefox --no-remote --new-instance --profile "$ISO/ff" about:blank >"$OUT/ff.log" 2>&1 &
  PIDS+=("$!"); sleep 6
fi
"$B" --user-data-dir="$ISO/chrome" --no-first-run --no-default-browser-check --password-store=basic --ozone-platform="$OZ" \
  "http://127.0.0.1:18975/search?q=lac&page=1" >"$OUT/chrome.log" 2>&1 &
PIDS+=("$!")
sleep 8
act '{"type":"click","at":{"x":640,"y":500}}'
sleep 2
for i in 1 2 3; do
  echo "=== read $i"
  "$EX/snapshot" --scope screen --max-nodes 40 --budget-ms 3000 --summary 2>&1 | grep -E "snapshot|^ +[0-9]+ <   ->" | head -12
  "$EX/page_text" --max-chars 600 2>&1 | head -6
  sleep 2
done
echo "=== X: active=$(xdotool getactivewindow 2>/dev/null) clients: $(xprop -root _NET_CLIENT_LIST 2>/dev/null)"
