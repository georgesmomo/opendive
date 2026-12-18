#!/usr/bin/env bash
# Capture the whole X display of the sandbox (or $DISPLAY) to a PNG.
#   scripts/x11-screenshot.sh out.png
# Inside scripts/x11-sandbox.sh, $DISPLAY is used. Outside, it reads the
# display of the running sandbox (refuses to grab the real desktop unless
# OPENDIVE_SCREENSHOT_DISPLAY is given explicitly).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"
OUT="${1:?usage: $0 out.png}"
D="${OPENDIVE_SCREENSHOT_DISPLAY:-}"
if [[ -z "$D" && "${OPENDIVE_SANDBOX:-}" == 1 ]]; then D="$DISPLAY"; fi
if [[ -z "$D" ]]; then
  f="${TMPDIR:-/tmp}/opendive-sandbox-$(id -u).display"
  [[ -f "$f" ]] || { echo "x11-screenshot: no running sandbox (set OPENDIVE_SCREENSHOT_DISPLAY)" >&2; exit 1; }
  D="$(cat "$f")"
fi
xwd -root -silent -display "$D" | python3 -I "$HERE/lib/xwd2png.py" "$OUT"
echo "$OUT"
