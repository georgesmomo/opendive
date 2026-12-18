#!/usr/bin/env bash
# Run the GNOME window scenarios (e2e/wayland/windows.sh, settings.sh) N times at one monitor size,
# keeping every run's artifacts (screenshots, geometry.txt, the shell's Mutter log) apart.
#
#   scripts/wayland-windows-check.sh <windows|settings> [N=1] [WxH=1280x800]
#   runs kept in ~/.cache/opendive/wayland-runs/<scenario>-<size>-<i>/
#
# Mutter's own decisions are logged (MUTTER_DEBUG=x11,window-ops, copied to shell.log), and every
# pointer press the page receives (OPENDIVE_DEBUG_INPUT=1, sandboxes only). Takes the shared lock.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SCEN="${1:?usage: $0 <windows|settings> [N] [WxH]}"
N="${2:-1}"
export OPENDIVE_WL_SANDBOX_SIZE="${3:-1280x800}"
export MUTTER_DEBUG="${MUTTER_DEBUG:-x11,window-ops}" OPENDIVE_DEBUG_INPUT=1 OPENDIVE_LOG=debug E2E_TIMEOUT="${E2E_TIMEOUT:-600}"
KEEP="${KEEP:-$HOME/.cache/opendive/wayland-runs}"
mkdir -p "$KEEP"
cd "$ROOT" || exit 2
fails=0
for i in $(seq "$N"); do
  flock -w 3000 /tmp/opendive-sandbox.lock scripts/wayland-e2e.sh "$SCEN" >/dev/null 2>&1
  rc=$?
  d="$KEEP/$SCEN-$OPENDIVE_WL_SANDBOX_SIZE-$i"
  rm -rf "$d"; cp -r "e2e/out/wayland-$SCEN" "$d"
  nf=$(grep -c "OpenDive) for _MUTTER_NEEDS_FRAME" "$d/shell.log" 2>/dev/null)
  echo "run $i ($SCEN $OPENDIVE_WL_SANDBOX_SIZE) rc=$rc, panel frame requests from Mutter: ${nf:-?} → $d"
  grep -E "^(PASS|FAIL|XFAIL)" "$d/assertions.txt" | sed 's/^/    /'
  ((rc != 0)) && fails=$((fails + 1))
done
exit $((fails > 0))
