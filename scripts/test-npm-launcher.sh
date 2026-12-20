#!/usr/bin/env bash
# Test the `opendive` npm launcher as a user would get it, without publishing: `npm pack`, install the
# tarball in a throw-away project, then run it against release files served over HTTP.
#
#   scripts/test-npm-launcher.sh <folder with SHA256SUMS.txt and the release files> <version>
#
# Checks: --help, --install-only (download + SHA-256 check), --path, the installed app's --version,
# a second --install-only served from the cache, a corrupted file refused (checksum mismatch, exit code),
# --uninstall-cache. The app itself is not started (no window is opened).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MIRROR="$(cd "${1:?usage: $0 <mirror-folder> <version>}" && pwd)"
VERSION="${2:?usage: $0 <mirror-folder> <version>}"
T="$(mktemp -d "${TMPDIR:-/tmp}/opendive-npm-test.XXXXXX")"
pass=0; fail=0
check() { local n="$1"; shift; if "$@" >/dev/null 2>&1; then echo "PASS $n"; pass=$((pass + 1)); else echo "FAIL $n"; fail=$((fail + 1)); fi; }

PORT=$((20000 + RANDOM % 20000))
(cd "$T" && mkdir -p good bad && cp "$MIRROR"/SHA256SUMS.txt good/ && ln -s "$MIRROR"/* good/ 2>/dev/null; true)
cp "$MIRROR/SHA256SUMS.txt" "$T/bad/"
# Tampered copy: same size, a few bytes changed (what a checksum must catch).
for f in "$MIRROR"/*.AppImage; do
  b="$T/bad/$(basename "$f")"
  cp "$f" "$b" && printf 'TAMPERED' | dd of="$b" bs=1 seek=4096 conv=notrunc status=none
done
# HTTP/1.1 like GitHub (python's default HTTP/1.0 closes each connection, which Node's fetch
# handled badly on one runner: an internal assertion instead of a clean result).
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$T" --protocol HTTP/1.1 >"$T/http.log" 2>&1 &
HTTP=$!
trap 'kill $HTTP 2>/dev/null; rm -rf "$T"' EXIT
sleep 1

(cd "$HERE/../npm/opendive" && npm pack --silent --pack-destination "$T") >/dev/null
TGZ="$(ls "$T"/opendive-*.tgz)"
echo "packed: $(basename "$TGZ") ($(du -h "$TGZ" | cut -f1))"
mkdir -p "$T/proj" && cd "$T/proj" && npm init -y >/dev/null && npm install --silent --no-audit --no-fund "$TGZ"
check installs-no-deps test "$(ls node_modules | wc -l)" -eq 1

export OPENDIVE_CACHE_DIR="$T/cache" OPENDIVE_VERSION="$VERSION"
# The installed command, with no display: even a wrong flag can never open a window on this desktop.
od() { env -u DISPLAY -u WAYLAND_DISPLAY "$T/proj/node_modules/.bin/opendive" "$@"; }
check help od --help
# What a user types: npx must hand the flag to the launcher (not take it as an npm option).
# (Never put npx options such as `--no` before the package name here: npx then stops passing the
# flags through, and the launcher would START the app.)
env -u DISPLAY -u WAYLAND_DISPLAY npx opendive --version >"$T/npx.log" 2>&1
sed 's/^/    | /' "$T/npx.log"
check npx-passes-flags grep -q "opendive launcher" "$T/npx.log"
OPENDIVE_DOWNLOAD_BASE="http://127.0.0.1:$PORT/good" od --install-only >"$T/i.log" 2>&1; rc=$?
sed 's/^/    | /' "$T/i.log"
check install-only-exit-0 test "$rc" -eq 0
check verified-message grep -q Verified "$T/i.log"
APP="$(OPENDIVE_DOWNLOAD_BASE="http://127.0.0.1:$PORT/good" od --path)"
echo "    app: $APP"
env -u DISPLAY -u WAYLAND_DISPLAY "$APP" --version >"$T/v.log" 2>&1; rc=$?
sed 's/^/    | /' "$T/v.log"
check app-version-runs test "$rc" -eq 0
check app-version-matches grep -q "$VERSION" "$T/v.log"
OPENDIVE_DOWNLOAD_BASE="http://127.0.0.1:$PORT/nothing-here" od --install-only >/dev/null 2>&1
check cached-second-run test $? -eq 0
od --uninstall-cache >/dev/null
OPENDIVE_DOWNLOAD_BASE="http://127.0.0.1:$PORT/bad" od --install-only >"$T/b.log" 2>&1; rc=$?
sed 's/^/    | /' "$T/b.log"
check corrupted-refused test "$rc" -ne 0
check corrupted-message grep -qi "checksum mismatch" "$T/b.log"
check corrupted-not-kept test -z "$(ls -A "$T/cache" 2>/dev/null)"
check uninstall-cache od --uninstall-cache

echo
echo "npm launcher test: $pass pass, $fail fail"
[[ "$fail" == 0 ]]
