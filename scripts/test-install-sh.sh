#!/usr/bin/env bash
# Exercise install.sh in a throw-away HOME (no container needed): install, --version, re-run
# (idempotent), update from an older mirror, --dry-run, uninstall --keep-data / --purge.
#
#   scripts/test-install-sh.sh <mirror-dir-or-url> [<older-mirror-dir-or-url>]
#
# A mirror holds SHA256SUMS.txt and the release files, e.g. a draft release downloaded with
#   gh release download v0.5.1-rc.1 -D <dir>
# Env: OPENDIVE_TEST_EXTRACT=1 forces the unpacked mode (--extract); OPENDIVE_TEST_KEEP=1 keeps the HOME.
# The user's real HOME, menu and settings are never touched: everything happens under a temp dir.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALLER="$HERE/../install.sh"
NEW="${1:?usage: $0 <mirror> [<older mirror>]}"
OLD="${2:-}"
T="$(mktemp -d "${TMPDIR:-/tmp}/opendive-install-test.XXXXXX")"
export HOME="$T/home" XDG_DATA_HOME="$T/home/.local/share" XDG_CONFIG_HOME="$T/home/.config" XDG_CACHE_HOME="$T/home/.cache"
unset XDG_BIN_HOME
mkdir -p "$HOME"
export PATH="$HOME/.local/bin:$PATH"
EXTRA=()
[[ "${OPENDIVE_TEST_EXTRACT:-0}" == 1 ]] && EXTRA+=(--extract)
pass=0; fail=0
check() { # check <name> <command...>
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "PASS $name"; pass=$((pass + 1)); else echo "FAIL $name"; fail=$((fail + 1)); fi
}
run_installer() { # run_installer <mirror> <args...> ; output in $T/last.log, rc in $RC
  local base="$1"; shift
  OPENDIVE_DOWNLOAD_BASE="$base" sh "$INSTALLER" "$@" >"$T/last.log" 2>&1 </dev/null
  RC=$?
  sed 's/^/    | /' "$T/last.log"
}

echo "== throw-away HOME: $HOME"
echo "== --help"; sh "$INSTALLER" --help >/dev/null; check help-exit-0 test $? -eq 0
sh "$INSTALLER" --bogus >/dev/null 2>&1; check bad-option-exit-2 test $? -eq 2
OPENDIVE_DOWNLOAD_BASE="$T/empty" sh "$INSTALLER" </dev/null >"$T/nr.log" 2>&1; rc=$?
check missing-release-exit-4-or-2 test "$rc" -eq 4 -o "$rc" -eq 2

echo "== --dry-run"
run_installer "$NEW" --dry-run "${EXTRA[@]}"
check dry-run-exit-0 test "$RC" -eq 0
check dry-run-changes-nothing test ! -e "$HOME/.local/bin/opendive" -a ! -e "$XDG_DATA_HOME/opendive"

if [[ -n "$OLD" ]]; then
  echo "== install the older release"
  run_installer "$OLD" "${EXTRA[@]}"
  check old-install-exit-0 test "$RC" -eq 0
  OLDV="$(sed -n 's/^version=//p' "$XDG_DATA_HOME/opendive/install-info")"
  echo "   installed: $OLDV"
fi

echo "== install (or update to) the new release"
run_installer "$NEW" "${EXTRA[@]}"
check install-exit-0 test "$RC" -eq 0
check launcher-exists test -x "$HOME/.local/bin/opendive"
check desktop-entry-exists test -f "$XDG_DATA_HOME/applications/opendive.desktop"
check desktop-startupwmclass grep -q '^StartupWMClass=opendive$' "$XDG_DATA_HOME/applications/opendive.desktop"
check desktop-exec-is-launcher grep -q "^Exec=$HOME/.local/bin/opendive\$" "$XDG_DATA_HOME/applications/opendive.desktop"
check desktop-marker grep -q '^X-OpenDive-Managed=install$' "$XDG_DATA_HOME/applications/opendive.desktop"
check icon-128 test -f "$XDG_DATA_HOME/icons/hicolor/128x128/apps/opendive.png"
check icon-512 test -f "$XDG_DATA_HOME/icons/hicolor/512x512/apps/opendive.png"
if command -v desktop-file-validate >/dev/null; then check desktop-file-validate desktop-file-validate "$XDG_DATA_HOME/applications/opendive.desktop"; fi
NEWV="$(sed -n 's/^version=//p' "$XDG_DATA_HOME/opendive/install-info")"
echo "   installed: $NEWV ($(sed -n 's/^mode=//p' "$XDG_DATA_HOME/opendive/install-info") mode)"
if [[ -n "$OLD" ]]; then check update-message grep -q "updated OpenDive" "$T/last.log"; fi
opendive --version >"$T/version.txt" 2>&1; rc=$?
sed 's/^/    | /' "$T/version.txt"
check opendive-version-exit-0 test "$rc" -eq 0
check opendive-version-matches grep -q "$NEWV" "$T/version.txt"

echo "== re-run (idempotent)"
run_installer "$NEW" "${EXTRA[@]}"
check rerun-exit-0 test "$RC" -eq 0
check rerun-no-download grep -q "already installed" "$T/last.log"

echo "== uninstall --keep-data"
mkdir -p "$XDG_CONFIG_HOME/dev.opendive.app" "$XDG_DATA_HOME/dev.opendive.app"
: >"$XDG_DATA_HOME/dev.opendive.app/settings.json"
run_installer "$NEW" --uninstall --keep-data
check uninstall-exit-0 test "$RC" -eq 0
check uninstall-removed-launcher test ! -e "$HOME/.local/bin/opendive"
check uninstall-removed-desktop test ! -e "$XDG_DATA_HOME/applications/opendive.desktop"
check uninstall-removed-app test ! -e "$XDG_DATA_HOME/opendive"
check uninstall-removed-icons test ! -e "$XDG_DATA_HOME/icons/hicolor/128x128/apps/opendive.png"
check uninstall-kept-settings test -f "$XDG_DATA_HOME/dev.opendive.app/settings.json"
echo "== uninstall --purge"
run_installer "$NEW" --uninstall --purge
check purge-removed-settings test ! -e "$XDG_DATA_HOME/dev.opendive.app" -a ! -e "$XDG_CONFIG_HOME/dev.opendive.app"

echo
echo "install.sh test: $pass pass, $fail fail"
if [[ "${OPENDIVE_TEST_KEEP:-0}" == 1 ]]; then echo "kept $T"; else rm -rf "$T"; fi
[[ "$fail" == 0 ]]
