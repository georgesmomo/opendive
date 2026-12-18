#!/usr/bin/env bash
# Build a no-sudo "sysroot" containing the Debian/Ubuntu -dev packages and
# test tools OpenDive needs, by downloading .debs with `apt-get download`
# and unpacking them with `dpkg-deb -x`. Nothing is installed system-wide.
#
# Usage:   scripts/bootstrap-sysroot.sh [--force]
#          (then `source scripts/dev-env.sh`)
#
# Env:     OPENDIVE_SYSROOT   (default: ~/.local/share/opendive-sysroot)
#          OPENDIVE_DEB_CACHE (default: ~/.cache/opendive/debs)
#
# Idempotent: re-running only downloads what is missing and rebuilds the
# sysroot tree from the cached .debs (a few seconds). --force wipes the cache.
#
# Dependency resolution uses `apt-get -s install` (simulation, no root
# needed) against the *current host state*, so only packages that are NOT
# already installed on the host are fetched. Packages the simulation would
# merely *upgrade* are skipped: the host's (older, ABI-compatible) runtime
# libraries are used instead, and the -dev symlinks are pointed at them.
#
# Ubuntu 26.04 (resolute) amd64 is the reference; any recent Debian/Ubuntu
# with the same package names should work.
set -euo pipefail

SYSROOT="${OPENDIVE_SYSROOT:-$HOME/.local/share/opendive-sysroot}"
DEBS="${OPENDIVE_DEB_CACHE:-$HOME/.cache/opendive/debs}"
MULTIARCH="$(dpkg-architecture -qDEB_HOST_MULTIARCH 2>/dev/null || echo x86_64-linux-gnu)"

if [[ "${1:-}" == "--force" ]]; then rm -rf "$DEBS"; fi

# ---------------------------------------------------------------- packages
# Root package set. Transitive deps are resolved automatically.
PACKAGES=(
  # build tooling
  pkgconf cmake clang libclang-dev
  # Tauri v2 (Linux / WebKitGTK 4.1)
  libwebkit2gtk-4.1-dev libjavascriptcoregtk-4.1-dev libgtk-3-dev
  libsoup-3.0-dev librsvg2-dev libayatana-appindicator3-dev
  libxdo-dev libxdo3
  # audio / screen / input / a11y (feature crates)
  libasound2-dev libpipewire-0.3-dev libspa-0.2-dev libdbus-1-dev
  libatspi2.0-dev
  libx11-dev libxcb1-dev libxcb-randr0-dev libxcb-shm0-dev
  libxcb-xfixes0-dev libxcb-shape0-dev libxcb-xtest0-dev libxcb-xkb-dev
  libxrandr-dev libxtst-dev libxi-dev libxfixes-dev
  libxkbcommon-dev libxkbcommon-x11-dev libwayland-dev
  libegl-dev libgbm-dev libdrm-dev
  # headless X11 test sandbox
  xvfb xdotool openbox xcompmgr x11-apps x11-utils xterm
)
# Packages pulled in by simulated *upgrades* of host packages that we never
# need (we keep the host versions).
EXCLUDE_RE='^(libllvm[0-9]+|mesa-vulkan-drivers|libgl1-mesa-dri|mesa-libgallium)$'

echo "==> Resolving dependencies (apt-get -s, no root)…"
SIM="$(LANG=C LC_ALL=C apt-get -s -o Debug::NoLocking=1 install --no-install-recommends "${PACKAGES[@]}" 2>&1)" || {
  echo "$SIM" | grep -E '^E:' >&2; exit 1; }
# "Inst pkg (ver ...)"  = new package     -> take it
# "Inst pkg [old] (new)"= upgrade of host -> skip (use host runtime)
mapfile -t WANT < <(echo "$SIM" | awk '/^Inst / && $3 !~ /^\[/ { v=$3; gsub(/[()]/,"",v); print $2"="v }' \
  | grep -Ev "$(echo "$EXCLUDE_RE" | sed 's/\$$/=/')" || true)
echo "    ${#WANT[@]} packages to provide in the sysroot"

mkdir -p "$DEBS"
MISSING=()
for pv in "${WANT[@]}"; do
  p="${pv%%=*}"; v="${pv#*=}"; vf="${v//:/%3a}"
  compgen -G "$DEBS/${p}_${vf}_*.deb" >/dev/null || MISSING+=("$pv")
done
if ((${#MISSING[@]})); then
  echo "==> Downloading ${#MISSING[@]} .deb(s) into $DEBS"
  (cd "$DEBS" && apt-get download "${MISSING[@]}")
fi

echo "==> Unpacking into $SYSROOT"
rm -rf "$SYSROOT.tmp"; mkdir -p "$SYSROOT.tmp"
for pv in "${WANT[@]}"; do
  p="${pv%%=*}"; v="${pv#*=}"; vf="${v//:/%3a}"
  f=$(compgen -G "$DEBS/${p}_${vf}_*.deb" | head -1)
  dpkg-deb -x "$f" "$SYSROOT.tmp"
done
printf '%s\n' "${WANT[@]}" > "$SYSROOT.tmp/.opendive-packages"

echo "==> Fixing symlinks"
# 1) absolute links (/usr/...) that exist inside the sysroot -> point inside
# 2) dangling links whose target exists on the host -> point to host file
while IFS= read -r -d '' l; do
  t="$(readlink "$l")"
  if [[ "$t" == /* ]]; then
    if [[ -e "$SYSROOT.tmp$t" || -L "$SYSROOT.tmp$t" ]]; then
      ln -sfn "$SYSROOT$t" "$l"; continue
    fi
    [[ -e "$t" ]] && continue          # valid absolute host path
  else
    [[ -e "$l" ]] && continue          # valid relative link
    rel="${l#"$SYSROOT.tmp"}"; host="$(realpath -m "$(dirname "$rel")/$t")"
    if [[ -e "$host" ]]; then ln -sfn "$host" "$l"; continue; fi
  fi
done < <(find "$SYSROOT.tmp" -type l -print0)

echo "==> Adding SONAME links for host libraries"
# -dev symlinks now point at host libs (libfoo.so -> /usr/lib/.../libfoo.so.1.2).
# Tools that resolve a library via its pkg-config libdir (e.g. the Tauri
# AppImage bundler) expect libfoo.so.1 next to libfoo.so: add it.
while IFS= read -r -d '' l; do
  t="$(readlink "$l")"
  [[ "$t" == /usr/* && -f "$t" ]] || continue
  so="$(readelf -d "$t" 2>/dev/null | sed -n 's/.*(SONAME).*\[\(.*\)\]/\1/p')"
  [[ -n "$so" && ! -e "$(dirname "$l")/$so" ]] && ln -s "$t" "$(dirname "$l")/$so"
done < <(find "$SYSROOT.tmp/usr/lib" -type l -name '*.so' -print0)

echo "==> Relocating pkg-config files"
find "$SYSROOT.tmp" -name '*.pc' -path '*pkgconfig*' -print0 | while IFS= read -r -d '' pc; do
  sed -i -E \
    -e "s#^([A-Za-z_]+)=/usr(/|\$)#\1=$SYSROOT/usr\2#" \
    -e "s#(-[IL])/usr/#\1$SYSROOT/usr/#g" "$pc"
done

# Drop docs/man pages (only dead weight + dangling links).
rm -rf "$SYSROOT.tmp/usr/share/doc" "$SYSROOT.tmp/usr/share/man" "$SYSROOT.tmp/usr/share/info"

rm -rf "$SYSROOT"; mv "$SYSROOT.tmp" "$SYSROOT"

echo "==> Linking runtime dirs referenced by pkg-config variables"
# e.g. gio-2.0 giomoduledir, gdk-pixbuf loaders, webkit injected bundles:
# after relocation they point into the sysroot, where only headers exist.
# Point them at the host directories (used by the AppImage gtk plugin etc.).
PCDIRS="$SYSROOT/usr/lib/$MULTIARCH/pkgconfig:$SYSROOT/usr/share/pkgconfig"
PKGCONF="$SYSROOT/usr/bin/pkgconf"
for pc in "$SYSROOT/usr/lib/$MULTIARCH/pkgconfig"/*.pc "$SYSROOT/usr/share/pkgconfig"/*.pc; do
  name="$(basename "$pc" .pc)"
  for var in $(LD_LIBRARY_PATH="$SYSROOT/usr/lib/$MULTIARCH" PKG_CONFIG_PATH="$PCDIRS" "$PKGCONF" --print-variables "$name" 2>/dev/null); do
    val="$(LD_LIBRARY_PATH="$SYSROOT/usr/lib/$MULTIARCH" PKG_CONFIG_PATH="$PCDIRS" "$PKGCONF" --variable="$var" "$name" 2>/dev/null)"
    [[ "$val" == "$SYSROOT"/usr/* && ! -e "$val" ]] || continue
    host="${val#"$SYSROOT"}"
    if [[ -d "$host" ]]; then mkdir -p "$(dirname "$val")"; ln -sfn "$host" "$val"; fi
  done
done
du -sh "$SYSROOT" | awk '{print "==> Done. Sysroot size: "$1}'
echo "    Now run:  source scripts/dev-env.sh"
