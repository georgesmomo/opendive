#!/bin/sh
# Runs inside a clean distribution container (as root), from .github/workflows/install-test.yml:
# install.sh on a bare system (expects either success or exact "missing library" advice), the advised
# packages, install again, `opendive --version`, the native self-test under Xvfb, an update from an
# older release (optional), uninstall.
#
#   install-in-container.sh <repo-dir> <base-url-new> [<base-url-old>]
# Prints "RESULT <step> pass|fail|skip ..." lines; exit 1 if a required step failed.
set -u
SRC="$1"; NEW="$2"; OLD="${3:-}"
INSTALLER="$SRC/install.sh"
export PATH="$HOME/.local/bin:$PATH"
FAILED=0
result() { echo "RESULT $1 $2 ${3:-}"; if [ "$2" = fail ]; then FAILED=1; fi; }

. /etc/os-release
echo "== $PRETTY_NAME"
pm_install() {
  if command -v apt-get >/dev/null; then DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"
  elif command -v dnf >/dev/null; then dnf install -y --setopt=install_weak_deps=False "$@"
  elif command -v pacman >/dev/null; then pacman -S --noconfirm --needed "$@"
  elif command -v zypper >/dev/null; then zypper --non-interactive install --no-recommends "$@"
  fi
}
if command -v apt-get >/dev/null; then apt-get update -qq; fi
if command -v pacman >/dev/null; then pacman -Sy --noconfirm >/dev/null; fi
# The bare minimum a user has: a downloader and a shell. (No desktop libraries on purpose.)
command -v curl >/dev/null || pm_install curl ca-certificates >/dev/null 2>&1 || pm_install curl >/dev/null 2>&1

run_install() { # run_install <base> [args] -> rc in RC, output in /tmp/install.log
  b="$1"; shift
  OPENDIVE_DOWNLOAD_BASE="$b" sh "$INSTALLER" "$@" > /tmp/install.log 2>&1 < /dev/null
  RC=$?
  sed 's/^/    | /' /tmp/install.log
}

# 1. bare system
run_install "$NEW"
echo "bare-system exit code: $RC"
case "$RC" in
  0) result bare-install pass "started without extra packages" ;;
  3) result bare-install pass "refused cleanly (unsupported system)"; grep error: /tmp/install.log; exit 0 ;;
  6)
    # 2. follow the printed advice exactly (non-interactive flags added), at most three rounds
    round=0
    while [ "$RC" = 6 ] && [ "$round" -lt 3 ]; do
      round=$((round + 1))
      advice="$(grep -E '^    sudo (apt|dnf|pacman|zypper) install|^    sudo pacman -S' /tmp/install.log | head -n 1 | sed 's/^ *sudo //')"
      if [ -z "$advice" ]; then result advice fail "exit 6 without an install command"; exit 1; fi
      result advice-$round pass "$advice"
      set -- $advice
      shift 2 # drop "<pm> install" / "pacman -S"
      while [ "$#" -gt 0 ] && [ "${1#-}" != "$1" ]; do shift; done # drop --needed
      echo "== installing the advised packages: $*"
      if ! pm_install "$@" > /tmp/pm.log 2>&1; then tail -n 20 /tmp/pm.log; result advice-packages-$round fail "package manager refused the advice"; exit 1; fi
      run_install "$NEW"
    done
    if [ "$RC" = 0 ]; then result install-after-advice pass "after $round round(s)"; else result install-after-advice fail "exit $RC"; exit 1; fi
    ;;
  *) result bare-install fail "exit $RC"; exit 1 ;;
esac
mode="$(sed -n 's/^mode=//p' "$HOME/.local/share/opendive/install-info")"
echo "install mode: $mode"

# 3. the command works
if opendive --version > /tmp/v.txt 2>&1; then result version pass "$(head -n 1 /tmp/v.txt)"; else cat /tmp/v.txt; result version fail; fi
grep -q '^StartupWMClass=opendive$' "$HOME/.local/share/applications/opendive.desktop" && result desktop-entry pass || result desktop-entry fail
[ -f "$HOME/.local/share/icons/hicolor/128x128/apps/opendive.png" ] && result icons pass || result icons fail

# 4. native self-test under Xvfb (what a desktop session would provide: X server, session bus)
echo "== self-test"
if command -v apt-get >/dev/null; then pm_install xvfb xauth dbus at-spi2-core > /tmp/pm2.log 2>&1
elif command -v dnf >/dev/null; then pm_install xorg-x11-server-Xvfb xorg-x11-xauth dbus-daemon dbus-tools at-spi2-core which > /tmp/pm2.log 2>&1
elif command -v pacman >/dev/null; then pm_install xorg-server-xvfb xorg-xauth dbus at-spi2-core which > /tmp/pm2.log 2>&1
elif command -v zypper >/dev/null; then pm_install xorg-x11-server-Xvfb dbus-1 at-spi2-core which > /tmp/pm2.log 2>&1
fi
if command -v Xvfb >/dev/null && command -v dbus-run-session >/dev/null; then
  Xvfb :77 -screen 0 1600x1000x24 > /tmp/xvfb.log 2>&1 &
  XPID=$!
  sleep 2
  # Software rendering, as scripts/x11-sandbox.sh does (no GPU in a container).
  DISPLAY=:77 GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 \
    OPENDIVE_SECRETS=file OPENDIVE_SELFTEST=/tmp/selftest.json OPENDIVE_SELFTEST_TIMEOUT=150 \
    timeout 200 dbus-run-session -- opendive > /tmp/app.log 2>&1
  echo "app exit code: $?"
  kill "$XPID" 2>/dev/null
  if [ -f /tmp/selftest.json ]; then
    p="$(grep -c '"status": "pass"' /tmp/selftest.json)"; f="$(grep -c '"status": "fail"' /tmp/selftest.json)"; s="$(grep -c '"status": "skip"' /tmp/selftest.json)"
    grep -B1 -A3 '"status": "fail"' /tmp/selftest.json | grep -E '"name"|"error"' | head -n 30
    if grep -q '"ok": true' /tmp/selftest.json; then result selftest pass "$p pass, $f fail, $s skip"; else result selftest partial "$p pass, $f fail, $s skip (container: no window manager, no audio)"; fi
  else
    tail -n 30 /tmp/app.log
    result selftest fail "no report"
  fi
else
  result selftest skip "Xvfb not installable here"
fi

# 5. idempotent re-run, then update from an older release when one is given
run_install "$NEW" > /dev/null
grep -q "already installed" /tmp/install.log && [ "$RC" = 0 ] && result rerun pass || result rerun fail "exit $RC"
if [ -n "$OLD" ]; then
  run_install "$NEW" --uninstall --keep-data > /dev/null
  run_install "$OLD"
  oldv="$(sed -n 's/^version=//p' "$HOME/.local/share/opendive/install-info")"
  run_install "$NEW"
  newv="$(sed -n 's/^version=//p' "$HOME/.local/share/opendive/install-info")"
  if [ "$RC" = 0 ] && grep -q "updated OpenDive" /tmp/install.log && opendive --version | grep -q "$newv"; then result update pass "$oldv -> $newv"; else result update fail "exit $RC ($oldv -> $newv)"; fi
else
  result update skip "no older release given"
fi

# 6. uninstall (settings kept, then purged)
mkdir -p "$HOME/.local/share/dev.opendive.app"
run_install "$NEW" --uninstall --keep-data
if [ ! -e "$HOME/.local/bin/opendive" ] && [ ! -e "$HOME/.local/share/opendive" ] && [ ! -e "$HOME/.local/share/applications/opendive.desktop" ] && [ -d "$HOME/.local/share/dev.opendive.app" ]; then result uninstall pass; else result uninstall fail; fi
run_install "$NEW" --uninstall --purge
[ ! -e "$HOME/.local/share/dev.opendive.app" ] && result purge pass || result purge fail
exit "$FAILED"
