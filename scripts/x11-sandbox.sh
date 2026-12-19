#!/usr/bin/env bash
# Run a command inside an isolated, headless X11 session:
#   Xvfb (free display, default 1920x1080x24) + openbox + private D-Bus
#   session bus (+ AT-SPI accessibility bus) + private XDG_RUNTIME_DIR.
# Everything is torn down when the command exits (or on Ctrl-C).
#
# Usage:  scripts/x11-sandbox.sh <command> [args...]
#         scripts/x11-sandbox.sh bash -c 'my-app & sleep 5; scripts/x11-screenshot.sh /tmp/s.png'
#
# Env:    OPENDIVE_SANDBOX_SIZE  WxHxDEPTH (default 1920x1080x24)
#         OPENDIVE_SANDBOX_WM    0 to skip the window manager
#         OPENDIVE_SANDBOX_COMPOSITOR 0 to skip xcompmgr (transparency -> black)
#         OPENDIVE_SANDBOX_KEEP_GPU=1 to NOT force software rendering
#
# Inside the command: DISPLAY, GDK_BACKEND=x11, XDG_SESSION_TYPE=x11,
# DBUS_SESSION_BUS_ADDRESS (private), OPENDIVE_SANDBOX=1 and
# OPENDIVE_SANDBOX_DISPLAY are set; WAYLAND_DISPLAY is unset.
# Needs: Xvfb, openbox, xcompmgr, xdotool (sysroot or apt), dbus-run-session, xwd.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"

[[ $# -ge 1 ]] || { echo "usage: $0 <command> [args...]" >&2; exit 2; }
for b in Xvfb dbus-run-session; do
  command -v "$b" >/dev/null || { echo "x11-sandbox: '$b' not found (run scripts/bootstrap-sysroot.sh or apt install xvfb dbus)" >&2; exit 127; }
done

SIZE="${OPENDIVE_SANDBOX_SIZE:-1920x1080x24}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/opendive-sandbox.XXXXXX")"
chmod 700 "$WORK"
# Marks every process started in this sandbox (see cleanup).
export OPENDIVE_SANDBOX_ID="x11-$(basename "$WORK")"

# Pick a free display number.
N=99
while [[ -e /tmp/.X11-unix/X$N || -e /tmp/.X$N-lock ]]; do N=$((N + 1)); done
export DISPLAY=":$N"

XVFB_PID=""; WM_PID=""; COMP_PID=""
cleanup() {
  set +e
  [[ -n "$COMP_PID" ]] && kill "$COMP_PID" 2>/dev/null
  [[ -n "$WM_PID" ]] && kill "$WM_PID" 2>/dev/null
  [[ -n "$XVFB_PID" ]] && kill "$XVFB_PID" 2>/dev/null && wait "$XVFB_PID" 2>/dev/null
  # Anything started inside that outlived the session (D-Bus-activated gvfsd → wsdd after a GTK
  # file dialog, …): it would keep the caller's output pipe, and with it the shared lock, open.
  python3 -I "$HERE/lib/kill-sandbox-leftovers.py" "$OPENDIVE_SANDBOX_ID" "$WORK"
  rm -f "${TMPDIR:-/tmp}/opendive-sandbox-$(id -u).display"
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

Xvfb "$DISPLAY" -screen 0 "$SIZE" -nolisten tcp -ac +extension RANDR +extension GLX \
  >"$WORK/xvfb.log" 2>&1 &
XVFB_PID=$!
for _ in $(seq 100); do [[ -e /tmp/.X11-unix/X$N ]] && break; sleep 0.05; done
[[ -e /tmp/.X11-unix/X$N ]] || { echo "x11-sandbox: Xvfb failed:" >&2; cat "$WORK/xvfb.log" >&2; exit 1; }
echo "$DISPLAY" > "${TMPDIR:-/tmp}/opendive-sandbox-$(id -u).display"

# Session environment (isolated from the user's real desktop).
unset WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS SESSION_MANAGER
export GDK_BACKEND=x11 XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=openbox
export XDG_RUNTIME_DIR="$WORK/runtime"; mkdir -m 700 "$XDG_RUNTIME_DIR"
export OPENDIVE_SANDBOX=1 OPENDIVE_SANDBOX_DISPLAY="$DISPLAY"
export NO_AT_BRIDGE=0 GTK_A11Y=atspi
export XDG_CONFIG_DIRS="${OPENDIVE_XDG_CONFIG_DIRS:+$OPENDIVE_XDG_CONFIG_DIRS:}${XDG_CONFIG_DIRS:-/etc/xdg}"
export XDG_DATA_DIRS="${OPENDIVE_XDG_DATA_DIRS:+$OPENDIVE_XDG_DATA_DIRS:}${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
if [[ "${OPENDIVE_SANDBOX_KEEP_GPU:-0}" != 1 ]]; then
  # No GPU in Xvfb: software GL, no DMA-BUF / accelerated compositing.
  export LIBGL_ALWAYS_SOFTWARE=1
  export WEBKIT_DISABLE_DMABUF_RENDERER=1
  export WEBKIT_DISABLE_COMPOSITING_MODE=1
fi

if [[ "${OPENDIVE_SANDBOX_WM:-1}" != 0 ]] && command -v openbox >/dev/null; then
  openbox --sm-disable >"$WORK/openbox.log" 2>&1 &
  WM_PID=$!
  # Wait until the WM manages the screen, otherwise early windows race it.
  if command -v xprop >/dev/null; then
    for _ in $(seq 100); do
      xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null | grep -q 'window id' && break
      sleep 0.05
    done
  else
    sleep 1
  fi
fi
# Compositing manager: without one, ARGB (transparent) windows such as the
# OpenDive overlay are painted opaque black over everything.
if [[ "${OPENDIVE_SANDBOX_COMPOSITOR:-1}" != 0 ]] && command -v xcompmgr >/dev/null; then
  xcompmgr -n >"$WORK/xcompmgr.log" 2>&1 &
  COMP_PID=$!
  sleep 0.2
fi
# Mid-grey root so transparent windows are distinguishable from "black".
command -v xsetroot >/dev/null && xsetroot -solid '#4a4f57' 2>/dev/null || true

# GSettings in memory: the services the private bus starts (at-spi-bus-launcher saves
# org.a11y.Status.IsEnabled as org.gnome.desktop.interface toolkit-accessibility) must never write
# the user's real dconf database (OPENDIVE_SANDBOX_GSETTINGS=dconf to keep the old behaviour).
[[ "${OPENDIVE_SANDBOX_GSETTINGS:-memory}" == memory ]] && export GSETTINGS_BACKEND=memory
# Private session bus for the command; the AT-SPI bus is started on it so
# accessibility tests see the apps launched in the sandbox.
# (dbus-daemon / xdg-desktop-portal chatter goes to $WORK/dbus.log)
dbus-run-session -- bash -c '
  # D-Bus-activates at-spi-bus-launcher (org.a11y.Bus) on the private bus.
  dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus \
    org.a11y.Bus.GetAddress >/dev/null 2>&1 || echo "x11-sandbox: AT-SPI bus unavailable" >&2
  # Accessibility on from the start, as on a desktop where it was switched on before (the apps a
  # scenario starts before OpenDive expose their whole tree at once). In memory only (see above).
  # OPENDIVE_SANDBOX_A11Y=off starts with it off.
  if [ "${OPENDIVE_SANDBOX_A11Y:-on}" = on ]; then
    dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus org.freedesktop.DBus.Properties.Set \
      string:org.a11y.Status string:IsEnabled variant:boolean:true >/dev/null 2>&1 || true
  fi
  exec "$@" 2>&3 3>&-' opendive-sandbox "$@" 3>&2 2>"$WORK/dbus.log"
