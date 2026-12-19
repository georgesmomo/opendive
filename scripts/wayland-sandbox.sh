#!/usr/bin/env bash
# Run a command inside a private, headless GNOME Shell (Mutter) Wayland session:
#   private D-Bus session bus + `gnome-shell --headless --wayland --no-x11 --virtual-monitor WxH`
#   on its own Wayland socket. Nothing reaches the user's real desktop (input injected through
#   that shell's Mutter RemoteDesktop only goes to its virtual monitor). Torn down on exit.
#
# Usage:  scripts/wayland-sandbox.sh <command> [args...]
# Env:    OPENDIVE_WL_SANDBOX_SIZE  virtual monitor (default 1280x800)
#         OPENDIVE_WL_SANDBOX_X11=1 also start the shell's own Xwayland (like a real GNOME session):
#                                   DISPLAY / XAUTHORITY are then set to it inside (the OpenDive app
#                                   runs through XWayland there, see scripts/wayland-e2e.sh)
# Inside: WAYLAND_DISPLAY (private), XDG_SESSION_TYPE=wayland, GDK_BACKEND=wayland, DISPLAY unset,
#         DBUS_SESSION_BUS_ADDRESS (private: Mutter ScreenCast/RemoteDesktop of the headless shell),
#         OPENDIVE_SANDBOX=1, OPENDIVE_WL_SANDBOX_LOG (shell log file).
# Note:   XDG_RUNTIME_DIR is the real one: Mutter needs the user's PipeWire daemon for ScreenCast.
# Needs:  gnome-shell (>= 45), dbus-run-session, pipewire running for the user.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[[ $# -ge 1 ]] || { echo "usage: $0 <command> [args...]" >&2; exit 2; }

if [[ "${_OD_WL_INNER:-}" != 1 ]]; then
  command -v gnome-shell >/dev/null || { echo "wayland-sandbox: gnome-shell not found" >&2; exit 127; }
  # shellcheck source=/dev/null
  [[ -f "$HERE/dev-env.sh" ]] && source "$HERE/dev-env.sh"
  export _OD_WL_INNER=1
  # Marks every process of this sandbox, the private bus and what it activates included (cleanup).
  export OPENDIVE_SANDBOX_ID="wl-$$-$RANDOM"
  exec dbus-run-session -- "$0" "$@"
fi
unset _OD_WL_INNER

SIZE="${OPENDIVE_WL_SANDBOX_SIZE:-1280x800}"
N=0
while [[ -e "$XDG_RUNTIME_DIR/opendive-wl-$N" || -e "$XDG_RUNTIME_DIR/opendive-wl-$N.lock" ]]; do N=$((N + 1)); done
WL="opendive-wl-$N"
LOG="$(mktemp "${TMPDIR:-/tmp}/opendive-wl-shell.XXXXXX.log")"
export OPENDIVE_WL_SANDBOX_LOG="$LOG"

unset DISPLAY WAYLAND_DISPLAY
export XDG_SESSION_TYPE=wayland
# keep the private shell quiet and light: no a11y bus spam, no animations
export NO_AT_BRIDGE=1
# Services the private bus activates (at-spi-bus-launcher saves org.a11y.Status.IsEnabled as
# org.gnome.desktop.interface toolkit-accessibility) keep their settings in memory: they must never
# write the user's real dconf. The shell itself still reads the user's settings (keyboard layout).
dbus-update-activation-environment GSETTINGS_BACKEND=memory >/dev/null 2>&1 || true
MARK="$(mktemp "${TMPDIR:-/tmp}/opendive-wl-mark.XXXXXX")"
X11_FLAG=--no-x11
[[ "${OPENDIVE_WL_SANDBOX_X11:-0}" == 1 ]] && X11_FLAG=
gnome-shell --headless --wayland $X11_FLAG --wayland-display="$WL" --virtual-monitor "$SIZE" >"$LOG" 2>&1 &
SHELL_PID=$!
cleanup() {
  set +e
  kill "$SHELL_PID" 2>/dev/null
  wait "$SHELL_PID" 2>/dev/null
  rm -f "$MARK"
  # Whatever the run started that outlived it (keeps the caller's pipe and the shared lock open).
  # The private bus daemon goes too: dbus-run-session only waits for this script.
  [[ -n "${OPENDIVE_SANDBOX_ID:-}" ]] && python3 -I "$HERE/lib/kill-sandbox-leftovers.py" "$OPENDIVE_SANDBOX_ID"
}
trap cleanup EXIT INT TERM

ok=0
for _ in $(seq 1 60); do
  if gdbus introspect --session --dest org.gnome.Mutter.ScreenCast --object-path /org/gnome/Mutter/ScreenCast >/dev/null 2>&1 \
     && [[ -S "$XDG_RUNTIME_DIR/$WL" ]]; then ok=1; break; fi
  kill -0 "$SHELL_PID" 2>/dev/null || break
  sleep 0.5
done
if [[ $ok != 1 ]]; then echo "wayland-sandbox: gnome-shell did not come up; log: $LOG" >&2; tail -20 "$LOG" >&2; exit 1; fi
sleep 1 # let the shell finish its startup animation

export WAYLAND_DISPLAY="$WL" GDK_BACKEND=wayland OPENDIVE_SANDBOX=1
if [[ -z "$X11_FLAG" ]]; then
  # Xwayland of the private shell (started on demand by the first X client): Mutter writes its own
  # pid in the X lock files (it reserves two numbers; the X server is the lower one) and creates
  # a fresh auth file in XDG_RUNTIME_DIR.
  for _ in $(seq 1 40); do
    n=$(for f in /tmp/.X*-lock; do
          [[ -f "$f" ]] && [[ "$(tr -d ' \n' <"$f")" == "$SHELL_PID" ]] && { n="${f#/tmp/.X}"; echo "${n%-lock}"; }
        done | sort -n | head -1 || true)
    auth=$(find "$XDG_RUNTIME_DIR" -maxdepth 1 -name '.mutter-Xwaylandauth.*' -newer "$MARK" 2>/dev/null | head -1 || true)
    if [[ -n "$n" && -n "$auth" ]]; then export DISPLAY=":$n" XAUTHORITY="$auth"; break; fi
    sleep 0.25
  done
  # start Xwayland now rather than when the app first connects
  [[ -n "${DISPLAY:-}" ]] && { timeout 20 xprop -root -len 1 _NET_SUPPORTED >/dev/null 2>&1 || true; }
  [[ -n "${DISPLAY:-}" ]] || echo "wayland-sandbox: no Xwayland display found (log: $LOG)" >&2
fi
set +e
"$@"
rc=$?
exit $rc
