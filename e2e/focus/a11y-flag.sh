#!/usr/bin/env bash
# The desktop accessibility flag (org.a11y.Status.IsEnabled, saved by at-spi-bus-launcher as
# org.gnome.desktop.interface toolkit-accessibility) is put back when OpenDive quits, if OpenDive
# turned it on. Runs INSIDE scripts/x11-sandbox.sh (GSettings in memory: the user's dconf is never
# touched).  Cases: SIGTERM and SIGINT (they quit through the same exit path as the tray's Quit),
# crash (SIGKILL) followed by a new run that quits, and "already on before OpenDive" (left on).
#   flock -w 3000 /tmp/opendive-sandbox.lock scripts/x11-sandbox.sh bash e2e/focus/a11y-flag.sh
source "$E2E_ROOT/e2e/lib/common.sh"
is_enabled() { gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus --method org.freedesktop.DBus.Properties.Get org.a11y.Status IsEnabled 2>/dev/null | grep -q true && echo on || echo off; }
set_enabled() { gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled "<$1>" >/dev/null 2>&1; }
MARKER="$XDG_DATA_HOME/dev.opendive.app/a11y-flag-turned-on"
run_task() { # one task: the observation switches the flag on
  local n0 i; n0="$(count_audit done)"
  panel_send "bonjour"
  for ((i = 0; i < 120; i++)); do (( $(count_audit done) > n0 )) && break; sleep 0.25; done
}
start() { app_start; wait_window '^OpenDive$' 60; PANEL="$WIN_ID"; sleep 2; }
stop_with() { kill "-$1" "$APP_PID" 2>/dev/null; for _ in $(seq 50); do kill -0 "$APP_PID" 2>/dev/null || break; sleep 0.1; done; sleep 0.5; }

mock_start controls
log "gsettings backend: ${GSETTINGS_BACKEND:-default}"
set_enabled false
[[ "$(is_enabled)" == off ]] && pass "flag off before OpenDive" || fail "flag not off at start"

for sig in TERM INT; do
  start; run_task
  [[ "$(is_enabled)" == on ]] && pass "SIG$sig case: a task switched the flag on" || fail "SIG$sig case: flag still off after a task"
  [[ -f "$MARKER" ]] && pass "SIG$sig case: marker written" || fail "SIG$sig case: no marker"
  stop_with "$sig"
  [[ "$(is_enabled)" == off ]] && pass "SIG$sig: flag back off after the app quit" || fail "SIG$sig: flag still on after the app quit"
  [[ ! -f "$MARKER" ]] && pass "SIG$sig: marker removed" || fail "SIG$sig: marker left"
done

# crash: SIGKILL leaves the flag on and the marker; the next run adopts it and puts it back on quit
start; run_task; stop_with KILL
[[ "$(is_enabled)" == on && -f "$MARKER" ]] && pass "crash: flag left on, marker kept" || fail "crash: flag=$(is_enabled) marker=$([[ -f $MARKER ]] && echo yes || echo no)"
start; stop_with TERM
[[ "$(is_enabled)" == off && ! -f "$MARKER" ]] && pass "crash: the next run (no task) put the flag back on quit" || fail "crash: next run left flag=$(is_enabled)"

# already on before OpenDive (a screen reader, the user): left on
set_enabled true
start; run_task; stop_with TERM
[[ "$(is_enabled)" == on ]] && pass "flag that was already on stays on" || fail "flag already on was switched off"
grep -a "accessibility flag\|SIGTERM\|SIGINT" "$OUT/app.log" | tail -5
APP_PID="" # quit on purpose above (e2e_finish would report it as died)
e2e_finish
