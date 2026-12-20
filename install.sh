#!/bin/sh
# OpenDive installer for Linux: no sudo, no build tools.
#
#   curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh -s -- --help
#
# What it does: downloads the AppImage of the latest published release (or --version X), verifies it
# against the release's SHA256SUMS.txt, installs it under ~/.local/share/opendive/ with a launcher in
# ~/.local/bin/opendive, a desktop entry and icons, then checks that it starts. Re-running updates in
# place. `--uninstall` removes it. `--deb` installs the .deb with your package manager instead (sudo).
# Documentation: https://github.com/georgesmomo/opendive/blob/main/docs/INSTALL.md
#
# The whole script is a function called on the last line, so a truncated download runs nothing.

opendive_install() {
set -eu

REPO="georgesmomo/opendive"
RELEASES_URL="https://github.com/$REPO/releases"
DOCS_URL="https://github.com/$REPO/blob/main/docs/INSTALL.md"
CHECKSUMS="SHA256SUMS.txt"
MARKER="X-OpenDive-Managed=install"
# The AppImage is built on Ubuntu 24.04: it needs glibc 2.39 or newer.
MIN_GLIBC_MAJOR=2
MIN_GLIBC_MINOR=39

# Exit codes (also in --help and docs/INSTALL.md).
E_OK=0; E_FAIL=1; E_USAGE=2; E_UNSUPPORTED=3; E_DOWNLOAD=4; E_CHECKSUM=5; E_DEPS=6

# ---------------------------------------------------------------- output helpers
if [ -t 2 ] && [ -z "${NO_COLOR:-}" ]; then
  C_B="$(printf '\033[1m')"; C_R="$(printf '\033[31m')"; C_Y="$(printf '\033[33m')"; C_G="$(printf '\033[32m')"; C_0="$(printf '\033[0m')"
else
  C_B=""; C_R=""; C_Y=""; C_G=""; C_0=""
fi
say() { printf '%s\n' "$*" >&2; }
step() { printf '%s==>%s %s\n' "$C_B" "$C_0" "$*" >&2; }
ok() { printf '%s ok%s %s\n' "$C_G" "$C_0" "$*" >&2; }
warn() { printf '%swarning:%s %s\n' "$C_Y" "$C_0" "$*" >&2; }
die() { # die <code> <message...>
  od_code="$1"; shift
  printf '%serror:%s %s\n' "$C_R" "$C_0" "$*" >&2
  exit "$od_code"
}
# run <cmd...>: runs it, or only prints it in --dry-run mode.
run() {
  if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] %s\n' "$*" >&2; return 0; fi
  "$@"
}
has() { command -v "$1" >/dev/null 2>&1; }
# done_msg <text>: an "ok" line, not printed in --dry-run mode (nothing was done).
done_msg() { if [ "$DRY_RUN" = 0 ]; then ok "$*"; fi; }

usage() {
  cat <<'EOF'
OpenDive installer for Linux (x86-64). No sudo and no build tools needed.

Usage:
  curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh
  curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh -s -- [options]
  sh install.sh [options]

Options:
  --version X     install release X (e.g. 0.5.0 or v0.5.0) instead of the latest one
  --deb           install the .deb with apt instead (Debian, Ubuntu; needs sudo, asks first)
  --uninstall     remove OpenDive installed by this script (asks before deleting your settings)
  --purge         with --uninstall: also delete settings, history, skills and models, without asking
  --keep-data     with --uninstall: keep settings and data, without asking
  --extract       never use FUSE: unpack the AppImage once and run the unpacked copy
  --no-desktop    do not install the desktop entry and icons (menu / dock)
  --dry-run       show what would be done, change nothing (only SHA256SUMS.txt is downloaded)
  --help          this text

Environment:
  OPENDIVE_VERSION         same as --version
  OPENDIVE_DOWNLOAD_BASE   a URL or a local folder holding SHA256SUMS.txt and the release files
                           (a mirror, or a draft release downloaded with `gh release download`)
  XDG_DATA_HOME            default ~/.local/share  (the app goes to $XDG_DATA_HOME/opendive)
  XDG_BIN_HOME             default ~/.local/bin    (the `opendive` launcher)

Exit codes: 0 done, 1 error, 2 bad option, 3 unsupported system, 4 download failed or no
published release, 5 checksum mismatch, 6 installed but a system library is missing (advice printed).

What is installed: https://github.com/georgesmomo/opendive/blob/main/docs/INSTALL.md
EOF
}

# ---------------------------------------------------------------- arguments
VERSION="${OPENDIVE_VERSION:-}"
MODE=install
USE_DEB=0
PURGE=ask
FORCE_EXTRACT=0
DESKTOP=1
DRY_RUN=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || die "$E_USAGE" "--version needs a value, e.g. --version 0.5.0"
      VERSION="$2"; shift 2; continue ;;
    --version=*) VERSION="${1#--version=}" ;;
    --deb) USE_DEB=1 ;;
    --uninstall) MODE=uninstall ;;
    --purge) PURGE=yes ;;
    --keep-data) PURGE=no ;;
    --extract) FORCE_EXTRACT=1 ;;
    --no-desktop) DESKTOP=0 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit "$E_OK" ;;
    *) say "Unknown option: $1"; say "Run with --help for the list of options."; exit "$E_USAGE" ;;
  esac
  shift
done
VERSION="${VERSION#v}"
if [ "$VERSION" = latest ]; then VERSION=""; fi
case "$VERSION" in
  *[!0-9A-Za-z.+-]*) die "$E_USAGE" "'$VERSION' is not a version number (expected e.g. 0.5.0)" ;;
esac

# ---------------------------------------------------------------- paths
[ -n "${HOME:-}" ] || die "$E_FAIL" "HOME is not set"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
CACHE_HOME="${XDG_CACHE_HOME:-$HOME/.cache}"
BIN_DIR="${XDG_BIN_HOME:-$HOME/.local/bin}"
APP_DIR="$DATA_HOME/opendive"
APPIMAGE="$APP_DIR/opendive.AppImage"
APPDIR_X="$APP_DIR/opendive.AppDir"
INFO="$APP_DIR/install-info"
LAUNCHER="$BIN_DIR/opendive"
DESKTOP_FILE="$DATA_HOME/applications/opendive.desktop"
ICONS_DIR="$DATA_HOME/icons/hicolor"
ICON_SIZES="16 24 32 48 64 128 256 512"

# Paths end up in a shell script (single-quoted) and a desktop entry (Exec=): refuse the few
# characters neither can hold safely instead of quoting them wrong.
case "$APP_DIR$BIN_DIR" in
  *\'*|*\"*|*\`*|*\$*|*\\*|*%*|*\|*|*\&*) die "$E_UNSUPPORTED" "the install path '$APP_DIR' or '$BIN_DIR' contains a quote, \$, \\, %, | or &; set XDG_DATA_HOME / XDG_BIN_HOME to a plain path" ;;
esac

# ---------------------------------------------------------------- system detection
OS_ID=""; OS_LIKE=""; OS_NAME="Linux"
detect_system() {
  od_kernel="$(uname -s 2>/dev/null || echo unknown)"
  case "$od_kernel" in
    Linux) ;;
    Darwin) die "$E_UNSUPPORTED" "this script is for Linux. On macOS download the .dmg from $RELEASES_URL (experimental, see $DOCS_URL#macos)" ;;
    MINGW*|MSYS*|CYGWIN*) die "$E_UNSUPPORTED" "this script is for Linux. On Windows download the -setup.exe from $RELEASES_URL (experimental, see $DOCS_URL#windows)" ;;
    *) die "$E_UNSUPPORTED" "unsupported system '$od_kernel': OpenDive runs on Linux, macOS and Windows" ;;
  esac
  od_arch="$(uname -m 2>/dev/null || echo unknown)"
  case "$od_arch" in
    x86_64|amd64) ARCH_TOKEN=amd64 ;;
    aarch64|arm64) die "$E_UNSUPPORTED" "there is no ARM64 (aarch64) Linux build yet. Build from source: $DOCS_URL#building-from-source" ;;
    *) die "$E_UNSUPPORTED" "unsupported CPU '$od_arch': releases are built for x86-64 only. Build from source: $DOCS_URL#building-from-source" ;;
  esac
  if [ -r /etc/os-release ]; then
    # Read the few keys we need without sourcing the file.
    OS_ID="$(sed -n 's/^ID=//p' /etc/os-release | tr -d '"' | head -n 1)"
    OS_LIKE="$(sed -n 's/^ID_LIKE=//p' /etc/os-release | tr -d '"' | head -n 1)"
    OS_NAME="$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release | tr -d '"' | head -n 1)"
    [ -n "$OS_NAME" ] || OS_NAME="Linux"
  fi
  FAMILY=other
  for od_w in $OS_ID $OS_LIKE; do
    case "$od_w" in
      debian|ubuntu|linuxmint|pop|elementary|zorin|kali|raspbian|neon) FAMILY=debian; break ;;
      fedora|rhel|centos|rocky|almalinux|nobara|ultramarine) FAMILY=fedora; break ;;
      arch|archlinux|manjaro|endeavouros|garuda|cachyos|artix) FAMILY=arch; break ;;
      opensuse*|suse|sles|sled) FAMILY=suse; break ;;
    esac
  done
  case "$FAMILY" in
    debian) PKG_INSTALL="sudo apt install" ;;
    fedora) PKG_INSTALL="sudo dnf install" ;;
    arch) PKG_INSTALL="sudo pacman -S --needed" ;;
    suse) PKG_INSTALL="sudo zypper install" ;;
    *) PKG_INSTALL="" ;;
  esac
}

# glibc of the system, "2.39" or "" (musl, unknown).
glibc_version() {
  if has getconf && getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
    getconf GNU_LIBC_VERSION | awk '{print $2}'
    return 0
  fi
  if has ldd; then
    ldd --version 2>&1 | head -n 1 | grep -i -e glibc -e 'gnu libc' >/dev/null 2>&1 || return 0
    ldd --version 2>&1 | head -n 1 | awk '{print $NF}'
  fi
}

check_glibc() {
  od_g="$(glibc_version)"
  if [ -z "$od_g" ]; then
    if [ -e /lib/ld-musl-x86_64.so.1 ]; then
      die "$E_UNSUPPORTED" "this system uses musl (e.g. Alpine): the OpenDive AppImage needs glibc. Build from source: $DOCS_URL#building-from-source"
    fi
    warn "could not read the glibc version; continuing"
    return 0
  fi
  od_maj="${od_g%%.*}"; od_min="${od_g#*.}"; od_min="${od_min%%.*}"
  case "$od_maj$od_min" in *[!0-9]*|"") warn "unexpected glibc version '$od_g'; continuing"; return 0 ;; esac
  if [ "$od_maj" -lt "$MIN_GLIBC_MAJOR" ] || { [ "$od_maj" -eq "$MIN_GLIBC_MAJOR" ] && [ "$od_min" -lt "$MIN_GLIBC_MINOR" ]; }; then
    die "$E_UNSUPPORTED" "$OS_NAME has glibc $od_g; the OpenDive build needs $MIN_GLIBC_MAJOR.$MIN_GLIBC_MINOR or newer (Ubuntu 24.04+, Debian 13+, Fedora 40+, current Arch or openSUSE Tumbleweed). On older systems build from source: $DOCS_URL#building-from-source"
  fi
}

# ---------------------------------------------------------------- downloads
if has curl; then DL=curl; elif has wget; then DL=wget; else DL=""; fi

# fetch <url-or-path> <dest>: 0 ok, 22 = HTTP error (not found), other = network.
fetch() {
  case "$1" in
    /*)
      [ -f "$1" ] || return 22
      cp "$1" "$2"; return 0 ;;
  esac
  od_rc=0
  if [ "$DL" = curl ]; then
    if [ -t 2 ] && [ "${3:-}" = progress ]; then
      curl -fL --retry 3 --connect-timeout 20 --progress-bar -o "$2" "$1" || od_rc=$?
    else
      curl -fsSL --retry 3 --connect-timeout 20 -o "$2" "$1" || od_rc=$?
    fi
    return "$od_rc"
  fi
  if [ "${3:-}" = progress ] && [ -t 2 ]; then
    wget -q --show-progress -O "$2" "$1" || od_rc=$?
  else
    wget -q -O "$2" "$1" || od_rc=$?
  fi
  # wget: 8 = the server answered with an error (404...).
  [ "$od_rc" = 8 ] && return 22
  return "$od_rc"
}

sha256_of() {
  if has sha256sum; then sha256sum "$1" | awk '{print $1}'
  elif has shasum; then shasum -a 256 "$1" | awk '{print $1}'
  elif has openssl; then openssl dgst -sha256 "$1" | awk '{print $NF}'
  else die "$E_DEPS" "no sha256sum, shasum or openssl found: cannot verify the download"
  fi
}

TMP=""
cleanup() { if [ -n "$TMP" ] && [ -d "$TMP" ]; then rm -rf "$TMP"; fi; }

# Sets BASE (where SHA256SUMS.txt and the files are), downloads SHA256SUMS.txt into $TMP.
resolve_release() {
  if [ -n "${OPENDIVE_DOWNLOAD_BASE:-}" ]; then
    BASE="${OPENDIVE_DOWNLOAD_BASE%/}"
    case "$BASE" in
      http://*|https://*|/*) ;;
      *) BASE="$(cd "$BASE" 2>/dev/null && pwd)" || die "$E_USAGE" "OPENDIVE_DOWNLOAD_BASE: no such folder" ;;
    esac
  elif [ -n "$VERSION" ]; then
    BASE="$RELEASES_URL/download/v$VERSION"
  else
    BASE="$RELEASES_URL/latest/download"
  fi
  step "Looking up the release ($BASE)"
  od_rc=0
  fetch "$BASE/$CHECKSUMS" "$TMP/$CHECKSUMS" || od_rc=$?
  if [ "$od_rc" = 22 ]; then
    if [ -n "${OPENDIVE_DOWNLOAD_BASE:-}" ]; then
      die "$E_DOWNLOAD" "no $CHECKSUMS in $BASE"
    elif [ -n "$VERSION" ]; then
      die "$E_DOWNLOAD" "release v$VERSION was not found, or is not published yet. Published releases: $RELEASES_URL"
    else
      die "$E_DOWNLOAD" "no published OpenDive release was found yet (draft releases cannot be downloaded). Watch $RELEASES_URL, or build from source: $DOCS_URL#building-from-source"
    fi
  elif [ "$od_rc" != 0 ]; then
    die "$E_DOWNLOAD" "could not download $BASE/$CHECKSUMS (network error $od_rc). Check your connection or proxy, then run the script again."
  fi
}

# pick_asset <regex>: sets ASSET and ASSET_SHA from the checksums file (first match).
pick_asset() {
  od_line="$(grep -E "^[0-9a-f]{64}  ?\*?[A-Za-z0-9._+-]+$" "$TMP/$CHECKSUMS" | grep -E "$1" | head -n 1 || true)"
  if [ -z "$od_line" ]; then
    say "Files in this release:"
    sed 's/^[0-9a-f]* *\*\{0,1\}/  /' "$TMP/$CHECKSUMS" >&2
    die "$E_UNSUPPORTED" "this release has no file matching '$1' for Linux $ARCH_TOKEN"
  fi
  ASSET_SHA="$(printf '%s\n' "$od_line" | awk '{print $1}')"
  ASSET="$(printf '%s\n' "$od_line" | awk '{print $2}' | sed 's/^\*//')"
  # opendive_0.5.0_amd64.AppImage -> 0.5.0
  ASSET_VERSION="$(printf '%s\n' "$ASSET" | sed -n 's/^[A-Za-z]*_\([0-9][0-9A-Za-z.+-]*\)_.*$/\1/p')"
  [ -n "$ASSET_VERSION" ] || ASSET_VERSION="${VERSION:-unknown}"
}

# download_verified <dest>: downloads $ASSET and checks it against $ASSET_SHA.
download_verified() {
  step "Downloading $ASSET"
  od_rc=0
  fetch "$BASE/$ASSET" "$1" progress || od_rc=$?
  [ "$od_rc" = 0 ] || die "$E_DOWNLOAD" "download of $BASE/$ASSET failed (error $od_rc). Run the script again."
  od_got="$(sha256_of "$1")"
  if [ "$od_got" != "$ASSET_SHA" ]; then
    rm -f "$1"
    die "$E_CHECKSUM" "checksum mismatch for $ASSET: expected $ASSET_SHA, got $od_got. The file was deleted and nothing was installed. Try again; if it persists, report it at https://github.com/$REPO/issues"
  fi
  ok "verified sha256 $od_got"
}

# ---------------------------------------------------------------- install-info (key=value, never sourced)
info_get() { # info_get <key>
  [ -f "$INFO" ] || return 0
  sed -n "s/^$1=//p" "$INFO" | head -n 1
}

# ---------------------------------------------------------------- run-time checks
FUSE_OK=0
check_fuse() {
  FUSE_OK=0
  [ "$FORCE_EXTRACT" = 1 ] && return 0
  [ -e /dev/fuse ] || return 0
  if has fusermount3 || has fusermount; then FUSE_OK=1; fi
}

fuse_advice() {
  case "$FAMILY" in
    debian) echo "sudo apt install fuse3" ;;
    fedora) echo "sudo dnf install fuse3" ;;
    arch) echo "sudo pacman -S --needed fuse3" ;;
    suse) echo "sudo zypper install fuse3" ;;
    *) echo "install your distribution's fuse3 package" ;;
  esac
}

# Package that provides a library, per family (the AppImage bundles WebKitGTK and GTK; these few come
# from the system, as on every desktop).
pkg_for() { # pkg_for <soname>
  case "$FAMILY:$1" in
    debian:libasound.so.2) echo libasound2 ;; fedora:libasound.so.2|arch:libasound.so.2) echo alsa-lib ;; suse:libasound.so.2) echo libasound2 ;;
    debian:libpipewire-0.3.so.0) echo libpipewire-0.3-0 ;; fedora:libpipewire-0.3.so.0) echo pipewire-libs ;; arch:libpipewire-0.3.so.0) echo libpipewire ;; suse:libpipewire-0.3.so.0) echo libpipewire-0_3-0 ;;
    debian:libGL.so.1|debian:libGLX.so.0|debian:libGLdispatch.so.0) echo libgl1 ;; debian:libEGL.so.1) echo libegl1 ;;
    fedora:libGL.so.1|fedora:libGLX.so.0|fedora:libGLdispatch.so.0) echo libglvnd-glx ;; fedora:libEGL.so.1) echo libglvnd-egl ;;
    arch:libGL.so.1|arch:libGLX.so.0|arch:libGLdispatch.so.0|arch:libEGL.so.1) echo libglvnd ;;
    suse:libGL.so.1|suse:libGLX.so.0|suse:libGLdispatch.so.0) echo libGL1 ;; suse:libEGL.so.1) echo libEGL1 ;;
    debian:libgbm.so.1|suse:libgbm.so.1) echo libgbm1 ;; fedora:libgbm.so.1) echo mesa-libgbm ;; arch:libgbm.so.1) echo mesa ;;
    debian:libdrm.so.2|suse:libdrm.so.2) echo libdrm2 ;; fedora:libdrm.so.2|arch:libdrm.so.2) echo libdrm ;;
    debian:libfontconfig.so.1|suse:libfontconfig.so.1) echo libfontconfig1 ;; fedora:libfontconfig.so.1|arch:libfontconfig.so.1) echo fontconfig ;;
    debian:libfreetype.so.6|suse:libfreetype.so.6) echo libfreetype6 ;; fedora:libfreetype.so.6) echo freetype ;; arch:libfreetype.so.6) echo freetype2 ;;
    debian:libharfbuzz.so.0) echo libharfbuzz0b ;; suse:libharfbuzz.so.0) echo libharfbuzz0 ;; fedora:libharfbuzz.so.0|arch:libharfbuzz.so.0) echo harfbuzz ;;
    debian:libfribidi.so.0|suse:libfribidi.so.0) echo libfribidi0 ;; fedora:libfribidi.so.0|arch:libfribidi.so.0) echo fribidi ;;
    debian:libX11.so.6) echo libx11-6 ;; debian:libX11-xcb.so.1) echo libx11-xcb1 ;; fedora:libX11.so.6) echo libX11 ;; fedora:libX11-xcb.so.1) echo libX11-xcb ;;
    arch:libX11.so.6|arch:libX11-xcb.so.1) echo libx11 ;; suse:libX11.so.6) echo libX11-6 ;; suse:libX11-xcb.so.1) echo libX11-xcb1 ;;
    debian:libxcb.so.1|suse:libxcb.so.1) echo libxcb1 ;; fedora:libxcb.so.1|arch:libxcb.so.1) echo libxcb ;;
    debian:libwayland-client.so.0|suse:libwayland-client.so.0) echo libwayland-client0 ;; fedora:libwayland-client.so.0) echo libwayland-client ;; arch:libwayland-client.so.0) echo wayland ;;
    debian:libexpat.so.1|suse:libexpat.so.1) echo libexpat1 ;; fedora:libexpat.so.1|arch:libexpat.so.1) echo expat ;;
    debian:libgpg-error.so.0|suse:libgpg-error.so.0) echo libgpg-error0 ;; fedora:libgpg-error.so.0|arch:libgpg-error.so.0) echo libgpg-error ;;
    debian:libcom_err.so.2) echo libcom-err2 ;; fedora:libcom_err.so.2) echo libcom_err ;; arch:libcom_err.so.2) echo e2fsprogs ;; suse:libcom_err.so.2) echo libcom_err2 ;;
    debian:libstdc++.so.6|suse:libstdc++.so.6) echo libstdc++6 ;; fedora:libstdc++.so.6) echo libstdc++ ;; arch:libstdc++.so.6|arch:libgcc_s.so.1) echo gcc-libs ;;
    debian:libgcc_s.so.1) echo libgcc-s1 ;; fedora:libgcc_s.so.1) echo libgcc ;; suse:libgcc_s.so.1) echo libgcc_s1 ;;
    debian:libz.so.1) echo zlib1g ;; fedora:libz.so.1|arch:libz.so.1) echo zlib ;; suse:libz.so.1) echo libz1 ;;
    *) echo "" ;;
  esac
}

# Libraries the AppImage takes from the system (measured with ldd on the bundled binary).
HOST_LIBS="libasound.so.2 libpipewire-0.3.so.0 libGL.so.1 libGLX.so.0 libGLdispatch.so.0 libEGL.so.1 libgbm.so.1 libdrm.so.2 libfontconfig.so.1 libfreetype.so.6 libharfbuzz.so.0 libfribidi.so.0 libX11.so.6 libX11-xcb.so.1 libxcb.so.1 libwayland-client.so.0 libexpat.so.1 libgpg-error.so.0 libcom_err.so.2 libstdc++.so.6 libgcc_s.so.1 libz.so.1"

ldconfig_cmd() {
  if has ldconfig; then echo ldconfig
  elif [ -x /sbin/ldconfig ]; then echo /sbin/ldconfig
  elif [ -x /usr/sbin/ldconfig ]; then echo /usr/sbin/ldconfig
  fi
}

MISSING_LIBS=""
check_host_libs() {
  MISSING_LIBS=""
  od_ldc="$(ldconfig_cmd)"
  [ -n "$od_ldc" ] || return 0
  od_cache="$("$od_ldc" -p 2>/dev/null || true)"
  [ -n "$od_cache" ] || return 0
  for od_lib in $HOST_LIBS; do
    if ! printf '%s\n' "$od_cache" | grep -F "$od_lib (" | grep -E 'x86-64|x86_64' >/dev/null 2>&1; then
      MISSING_LIBS="$MISSING_LIBS $od_lib"
    fi
  done
}

# The MIME database (shared-mime-info): without it GTK cannot even load its own PNG icons and the
# app aborts at start ("Unrecognized image file format"). Every desktop has it; minimal systems do not.
MISSING_MIME=0
MISSING_TOOLS=""
# The few standard tools this script itself needs (minimal container images can lack awk).
check_tools() {
  MISSING_TOOLS=""
  for od_t in awk sed grep; do
    has "$od_t" || MISSING_TOOLS="$MISSING_TOOLS $od_t"
  done
  if [ -n "$MISSING_TOOLS" ]; then
    MISSING_LIBS=""
    say "This installer needs a few standard tools that are missing here:$MISSING_TOOLS"
    say "Install them with:"
    say "    $(libs_advice)"
    say "then run this installer again."
    exit "$E_DEPS"
  fi
}
check_mime_db() {
  MISSING_MIME=1
  for od_d in /usr/share/mime /usr/local/share/mime; do
    if [ -f "$od_d/mime.cache" ]; then MISSING_MIME=0; fi
  done
  return 0
}

# Debian 13+ / Ubuntu 24.04+ renamed a few library packages with a t64 suffix; apt refuses the
# old name (a virtual package), so name the one this system has.
deb_name() { # deb_name <package>
  if [ "$FAMILY" = debian ] && has apt-cache && apt-cache show "${1}t64" >/dev/null 2>&1; then echo "${1}t64"; else echo "$1"; fi
}

# Prints "sudo apt install a b c" for the missing libraries and tools (or the bare list).
libs_advice() {
  od_pkgs=""
  for od_lib in $MISSING_LIBS; do
    od_p="$(pkg_for "$od_lib")"
    [ -n "$od_p" ] || od_p="(the package providing $od_lib)"
    case "$od_p" in libasound2|libpipewire-0.3-0) od_p="$(deb_name "$od_p")" ;; esac
    case " $od_pkgs " in *" $od_p "*) ;; *) od_pkgs="$od_pkgs $od_p" ;; esac
  done
  if [ "$MISSING_MIME" = 1 ]; then od_pkgs="$od_pkgs shared-mime-info"; fi
  for od_t in $MISSING_TOOLS; do
    if [ "$od_t" = awk ]; then
      if [ "$FAMILY" = debian ]; then od_t=mawk; else od_t=gawk; fi
    fi
    od_pkgs="$od_pkgs $od_t"
  done
  if [ -n "$PKG_INSTALL" ]; then echo "$PKG_INSTALL$od_pkgs"; else echo "install:$od_pkgs"; fi
}

# Optional components: informational only.
check_optional() {
  if ! has bash; then
    warn "bash is not installed; the AppImage start script needs it. Install it: ${PKG_INSTALL:-your package manager} bash"
  fi
  if has fc-list; then
    od_fonts=""
    [ -n "$(fc-list :lang=zh 2>/dev/null | head -n 1)" ] || od_fonts="$od_fonts Chinese/Japanese/Korean"
    [ -n "$(fc-list :lang=hi 2>/dev/null | head -n 1)" ] || od_fonts="$od_fonts Hindi"
    [ -n "$(fc-list :lang=ar 2>/dev/null | head -n 1)" ] || od_fonts="$od_fonts Arabic"
    if [ -n "$od_fonts" ]; then
      case "$FAMILY" in
        debian) od_f="sudo apt install fonts-noto-cjk fonts-noto-core" ;;
        fedora) od_f="sudo dnf install google-noto-sans-cjk-fonts google-noto-sans-devanagari-fonts google-noto-sans-arabic-fonts" ;;
        arch) od_f="sudo pacman -S --needed noto-fonts noto-fonts-cjk" ;;
        suse) od_f="sudo zypper install noto-sans-cjk-fonts noto-sans-devanagari-fonts noto-sans-arabic-fonts" ;;
        *) od_f="install the Noto fonts of your distribution" ;;
      esac
      say "  note: no font for$od_fonts text was found. Only needed if you switch the interface to one of"
      say "        those languages: $od_f"
    fi
  fi
}

# ---------------------------------------------------------------- files we write
write_launcher() { # write_launcher <target executable>
  run mkdir -p "$BIN_DIR"
  if [ -e "$LAUNCHER" ] && ! grep -q "^# $MARKER\$" "$LAUNCHER" 2>/dev/null; then
    warn "$LAUNCHER exists and was not written by this installer: left untouched. Start OpenDive with: $1"
    return 0
  fi
  if [ "$DRY_RUN" = 1 ]; then say "  [dry-run] write $LAUNCHER (exec $1)"; return 0; fi
  od_tmp="$LAUNCHER.tmp-opendive"
  {
    echo '#!/bin/sh'
    echo "# OpenDive launcher written by install.sh (https://github.com/$REPO). Re-run the installer to update."
    echo "# $MARKER"
    echo "OPENDIVE_LAUNCHER='$LAUNCHER'"
    echo 'export OPENDIVE_LAUNCHER'
    echo '# The installer manages the desktop entry, not the app itself.'
    echo 'OPENDIVE_NO_DESKTOP_INTEGRATION=1'
    echo 'export OPENDIVE_NO_DESKTOP_INTEGRATION'
    echo "exec '$1' \"\$@\""
  } > "$od_tmp"
  chmod 755 "$od_tmp"
  mv -f "$od_tmp" "$LAUNCHER"
}

# Exec= value for the desktop entry (spec: double quotes when the path has a space).
exec_value() {
  case "$LAUNCHER" in
    *" "*) printf '"%s"' "$LAUNCHER" ;;
    *) printf '%s' "$LAUNCHER" ;;
  esac
}

# install_desktop <folder with usr/share/... from the AppImage>
install_desktop() {
  [ "$DESKTOP" = 1 ] || return 0
  if [ -f "$DESKTOP_FILE" ] && ! grep -q "^$MARKER\$" "$DESKTOP_FILE"; then
    if grep -q '^X-OpenDive-Managed=appimage$' "$DESKTOP_FILE"; then
      : # written by an AppImage started by hand: this install takes it over
    else
      warn "$DESKTOP_FILE exists and was not written by this installer (development launcher or your own): left untouched"
      return 0
    fi
  fi
  od_src="$1/usr/share/applications/opendive.desktop"
  od_exec="$(exec_value)"
  if [ "$DRY_RUN" = 1 ]; then
    say "  [dry-run] write $DESKTOP_FILE (Exec=$od_exec, StartupWMClass=opendive) and icons in $ICONS_DIR"
    return 0
  fi
  mkdir -p "$DATA_HOME/applications"
  od_tmp="$DESKTOP_FILE.tmp-opendive"
  if [ -f "$od_src" ]; then
    # The entry shipped in the AppImage (all languages), pointed at the launcher.
    grep -v '^#' "$od_src" | sed -e "s|^Exec=opendive\$|Exec=$od_exec|" -e "s|^Exec=opendive |Exec=$od_exec |" > "$od_tmp"
  else
    {
      echo '[Desktop Entry]'; echo 'Type=Application'; echo 'Name=OpenDive'
      echo 'GenericName=Computer-use agent'; echo 'Comment=Open-source voice + screen computer-use agent for any LLM'
      echo "Exec=$od_exec"; echo 'Icon=opendive'; echo 'Terminal=false'; echo 'Categories=Office;'
      echo 'StartupWMClass=opendive'; echo 'Actions=toggle;settings;stop;'
      echo; echo '[Desktop Action toggle]'; echo 'Name=Show/Hide panel'; echo "Exec=$od_exec --toggle"
      echo; echo '[Desktop Action settings]'; echo 'Name=Settings'; echo "Exec=$od_exec --settings"
      echo; echo '[Desktop Action stop]'; echo 'Name=Stop the agent'; echo "Exec=$od_exec --stop"
    } > "$od_tmp"
  fi
  # The marker goes in the main group (before the first action group).
  awk -v m="$MARKER" 'BEGIN{d=0} /^\[Desktop Action/ && !d {print m; print ""; d=1} {print} END{if(!d) print m}' "$od_tmp" | awk 'NF || !blank {print} {blank = !NF}' > "$od_tmp.2"
  mv -f "$od_tmp.2" "$DESKTOP_FILE"; rm -f "$od_tmp"
  grep -q '^StartupWMClass=opendive$' "$DESKTOP_FILE" || warn "the desktop entry has no StartupWMClass=opendive: the dock may show a generic icon"
  for od_s in $ICON_SIZES; do
    od_i="$1/usr/share/icons/hicolor/${od_s}x${od_s}/apps/opendive.png"
    if [ "$od_s" = 256 ] && [ ! -f "$od_i" ]; then od_i="$1/usr/share/icons/hicolor/256x256@2/apps/opendive.png"; fi
    [ -f "$od_i" ] || continue
    mkdir -p "$ICONS_DIR/${od_s}x${od_s}/apps"
    cp -f "$od_i" "$ICONS_DIR/${od_s}x${od_s}/apps/opendive.png"
  done
  if has gtk-update-icon-cache && [ -f "$ICONS_DIR/index.theme" ]; then gtk-update-icon-cache -q -t -f "$ICONS_DIR" 2>/dev/null || true; fi
  if has update-desktop-database; then update-desktop-database -q "$DATA_HOME/applications" 2>/dev/null || true; fi
  ok "menu entry and icons installed ($DESKTOP_FILE)"
}

# ---------------------------------------------------------------- start check
START_LOG=""
start_check() { # start_check <executable> -> 0 if `--version` works; prints the version line
  START_LOG="$TMP/start.log"
  od_rc=0
  if has timeout; then
    timeout 60 "$1" --version > "$START_LOG" 2>&1 || od_rc=$?
  else
    "$1" --version > "$START_LOG" 2>&1 || od_rc=$?
  fi
  [ "$od_rc" = 0 ] && grep -qi opendive "$START_LOG"
}

# Lists the libraries the unpacked binary cannot find (exact, from ldd).
ldd_missing() { # ldd_missing <AppDir>
  has ldd || return 0
  LD_LIBRARY_PATH="$1/usr/lib" ldd "$1/usr/bin/opendive" 2>/dev/null | awk '/not found/ {print $1}' | sort -u | tr '\n' ' '
}

# ---------------------------------------------------------------- install (AppImage)
do_install() {
  check_glibc
  [ -n "$DL" ] || die "$E_DEPS" "neither curl nor wget is installed. Install one: ${PKG_INSTALL:-your package manager} curl"
  resolve_release
  pick_asset "_${ARCH_TOKEN}\\.AppImage\$"
  od_cur="$(info_get version)"; od_cur_sha="$(info_get sha256)"; od_cur_mode="$(info_get mode)"
  check_fuse
  if [ "$FUSE_OK" = 1 ]; then od_mode=fuse; else od_mode=extracted; fi

  say ""
  say "  OpenDive $ASSET_VERSION for $OS_NAME (x86-64)"
  if [ -n "$od_cur" ]; then say "  installed now: $od_cur"; fi
  say "  app:      $APP_DIR"
  say "  launcher: $LAUNCHER"
  [ "$DESKTOP" = 1 ] && say "  menu:     $DESKTOP_FILE"
  if [ "$od_mode" = fuse ]; then
    say "  mode:     AppImage (FUSE)"
  else
    say "  mode:     unpacked AppImage (FUSE not available or --extract; about 300 MB on disk)"
  fi
  say ""

  od_same=0
  if [ "$od_cur_sha" = "$ASSET_SHA" ] && [ "$od_cur_mode" = "$od_mode" ]; then
    if { [ "$od_mode" = fuse ] && [ -f "$APPIMAGE" ]; } || { [ "$od_mode" = extracted ] && [ -x "$APPDIR_X/AppRun" ]; }; then od_same=1; fi
  fi

  run mkdir -p "$APP_DIR"
  if [ "$od_same" = 1 ]; then
    ok "OpenDive $ASSET_VERSION is already installed: refreshing the launcher and menu entry"
  elif [ "$DRY_RUN" = 1 ]; then
    say "  [dry-run] download $BASE/$ASSET, check sha256 $ASSET_SHA"
    if [ "$od_mode" = fuse ]; then say "  [dry-run] install it as $APPIMAGE"; else say "  [dry-run] unpack it into $APPDIR_X"; fi
  else
    # Download next to the destination (same file system), then swap.
    od_new="$APP_DIR/.download-$$.AppImage"
    download_verified "$od_new"
    chmod 755 "$od_new"
    if [ "$od_mode" = fuse ]; then
      mv -f "$od_new" "$APPIMAGE"
      rm -rf "$APPDIR_X"
    else
      step "Unpacking (no FUSE needed this way)"
      od_x="$APP_DIR/.unpack-$$"
      rm -rf "$od_x"; mkdir -p "$od_x"
      (cd "$od_x" && "$od_new" --appimage-extract >/dev/null 2>&1) || { rm -rf "$od_x" "$od_new"; die "$E_FAIL" "could not unpack $ASSET"; }
      [ -x "$od_x/squashfs-root/AppRun" ] || { rm -rf "$od_x" "$od_new"; die "$E_FAIL" "the unpacked AppImage has no AppRun"; }
      rm -rf "$APPDIR_X"
      mv "$od_x/squashfs-root" "$APPDIR_X"
      rm -rf "$od_x" "$od_new" "$APPIMAGE"
    fi
    {
      echo "version=$ASSET_VERSION"
      echo "asset=$ASSET"
      echo "sha256=$ASSET_SHA"
      echo "mode=$od_mode"
      echo "source=$BASE"
      echo "installed=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    } > "$INFO"
    if [ -n "$od_cur" ] && [ "$od_cur" != "$ASSET_VERSION" ]; then ok "updated OpenDive $od_cur -> $ASSET_VERSION"; else ok "installed OpenDive $ASSET_VERSION"; fi
  fi

  if [ "$od_mode" = fuse ]; then od_target="$APPIMAGE"; else od_target="$APPDIR_X/AppRun"; fi
  write_launcher "$od_target"

  # Desktop entry and icons come from inside the AppImage.
  if [ "$DESKTOP" = 1 ]; then
    if [ "$DRY_RUN" = 1 ]; then
      install_desktop "/nonexistent"
    elif [ "$od_mode" = extracted ]; then
      install_desktop "$APPDIR_X"
    else
      od_x="$TMP/meta"; mkdir -p "$od_x"
      (cd "$od_x" && "$APPIMAGE" --appimage-extract 'usr/share/icons/*' >/dev/null 2>&1 && "$APPIMAGE" --appimage-extract 'usr/share/applications/*' >/dev/null 2>&1) || true
      install_desktop "$od_x/squashfs-root"
    fi
  fi

  [ "$DRY_RUN" = 1 ] && { say ""; say "Dry run: nothing was changed."; return 0; }

  # Does it start? `opendive --version` loads every library and exits before opening a window.
  step "Checking that OpenDive starts"
  check_host_libs
  check_mime_db
  if start_check "$od_target"; then
    ok "$(head -n 1 "$START_LOG")"
    if [ "$MISSING_MIME" = 1 ]; then
      # --version works, but the window would abort without the MIME database.
      MISSING_LIBS=""
      say ""
      say "OpenDive is installed, but this system has no MIME database (shared-mime-info): GTK"
      say "could not load its icons and OpenDive would stop at start. Install it with:"
      say "    $(libs_advice)"
      say "then run this installer again."
      exit "$E_DEPS"
    fi
  else
    say ""
    if [ "$od_mode" = fuse ] && grep -qi -e fuse -e 'mount' "$START_LOG"; then
      warn "the AppImage could not be mounted (FUSE). Switching to the unpacked mode."
      FORCE_EXTRACT=1
      do_install
      return 0
    fi
    od_exact=""
    if [ "$od_mode" = extracted ]; then od_exact="$(ldd_missing "$APPDIR_X")"; fi
    if [ -n "$od_exact" ]; then MISSING_LIBS="$od_exact"; fi
    say "OpenDive is installed but does not start yet. Its output:"
    sed 's/^/    /' "$START_LOG" | head -n 15 >&2
    if [ -n "$MISSING_LIBS" ] || [ "$MISSING_MIME" = 1 ]; then
      say ""
      say "Missing system libraries:$MISSING_LIBS"
      if [ "$MISSING_MIME" = 1 ]; then say "Missing: the MIME database (shared-mime-info)"; fi
      say "Install them with:"
      say "    $(libs_advice)"
      say "then run this installer again (or just start: opendive)."
    else
      say "See troubleshooting: $DOCS_URL#troubleshooting"
    fi
    exit "$E_DEPS"
  fi
  check_optional

  if pgrep -x opendive >/dev/null 2>&1 && [ "$od_same" = 0 ] && [ -n "$od_cur" ]; then
    say "  OpenDive is running: quit it from its tray menu and start it again to use the new version."
  fi

  say ""
  say "${C_B}OpenDive is installed.${C_0} Start it from your applications menu, or run:"
  say "    opendive"
  case ":${PATH:-}:" in
    *":$BIN_DIR:"*) ;;
    *)
      say "  ($BIN_DIR is not in your PATH: run $LAUNCHER, or add this line to ~/.profile:"
      say "     export PATH=\"$BIN_DIR:\$PATH\"   )" ;;
  esac
  say "On first start, the set-up wizard asks for a provider and one API key (or a local Ollama)."
  say "Update: run this command again.  Uninstall: add  -s -- --uninstall  after sh."
}

# ---------------------------------------------------------------- install (.deb, system-wide)
do_install_deb() {
  [ "$FAMILY" = debian ] || die "$E_UNSUPPORTED" "--deb is for Debian, Ubuntu and their derivatives ($OS_NAME detected). Run the installer without --deb to get the AppImage."
  check_glibc
  [ -n "$DL" ] || die "$E_DEPS" "neither curl nor wget is installed: sudo apt install curl"
  resolve_release
  pick_asset "_${ARCH_TOKEN}\\.deb\$"
  if [ "$(id -u)" = 0 ]; then od_sudo=""; elif has sudo; then od_sudo="sudo"; else
    die "$E_DEPS" "installing a .deb needs administrator rights and sudo is not available. Run as root, or install without --deb (no sudo needed)."
  fi
  say ""
  say "  OpenDive $ASSET_VERSION, system package ($ASSET)"
  say "  This installs into /usr with apt and NEEDS ADMINISTRATOR RIGHTS: apt will run as root"
  say "  and may ask for your password. Without --deb, the installer needs no sudo."
  say ""
  if [ "$DRY_RUN" = 1 ]; then
    say "  [dry-run] download $BASE/$ASSET, check sha256 $ASSET_SHA"
    say "  [dry-run] $od_sudo apt-get install -y ./$ASSET"
    say "Dry run: nothing was changed."
    return 0
  fi
  if [ -n "$od_sudo" ]; then
    if [ -r /dev/tty ] && [ -w /dev/tty ]; then
      printf 'Continue with sudo apt-get install? [y/N] ' > /dev/tty
      od_ans=""; read -r od_ans < /dev/tty || od_ans=""
      case "$od_ans" in y|Y|yes|YES|o|O|oui) ;; *) say "Cancelled. Nothing was installed."; exit "$E_FAIL" ;; esac
    else
      die "$E_USAGE" "no terminal to confirm the sudo step. Run it in a terminal, or install without --deb."
    fi
  fi
  od_deb="$TMP/$ASSET"
  download_verified "$od_deb"
  chmod 644 "$od_deb"; chmod 755 "$TMP"
  step "$od_sudo apt-get install -y $od_deb"
  # shellcheck disable=SC2086 # od_sudo is empty or one word
  $od_sudo apt-get install -y "$od_deb" || die "$E_FAIL" "apt-get could not install $ASSET (see above)"
  ok "installed the opendive package: start OpenDive from your applications menu, or run /usr/bin/opendive"
  if [ -f "$LAUNCHER" ] && grep -q "^# $MARKER\$" "$LAUNCHER"; then
    warn "a per-user install also exists ($LAUNCHER comes first in PATH). Remove it with --uninstall --keep-data if you want only the package."
  fi
}

# ---------------------------------------------------------------- uninstall
do_uninstall() {
  od_found=0
  if [ -f "$LAUNCHER" ]; then
    if grep -q "^# $MARKER\$" "$LAUNCHER"; then run rm -f "$LAUNCHER"; od_found=1; done_msg "removed $LAUNCHER"
    else warn "$LAUNCHER was not written by this installer: left untouched"; fi
  fi
  if [ -f "$DESKTOP_FILE" ]; then
    if grep -q "^$MARKER\$" "$DESKTOP_FILE"; then
      run rm -f "$DESKTOP_FILE"; od_found=1; done_msg "removed $DESKTOP_FILE and the icons"
      for od_s in $ICON_SIZES; do
        if [ -f "$ICONS_DIR/${od_s}x${od_s}/apps/opendive.png" ]; then run rm -f "$ICONS_DIR/${od_s}x${od_s}/apps/opendive.png"; fi
      done
      if [ "$DRY_RUN" = 0 ] && has update-desktop-database; then update-desktop-database -q "$DATA_HOME/applications" 2>/dev/null || true; fi
    else
      warn "$DESKTOP_FILE was not written by this installer: left untouched"
    fi
  fi
  if [ -d "$APP_DIR" ]; then run rm -rf "$APP_DIR"; od_found=1; done_msg "removed $APP_DIR"; fi
  if [ "$od_found" = 0 ]; then say "No per-user OpenDive install found (nothing under $APP_DIR)."; fi
  if has dpkg-query && dpkg-query -W -f='${Status}' opendive 2>/dev/null | grep -q 'install ok installed'; then
    say "The system package 'opendive' is also installed: remove it with  sudo apt remove opendive"
  fi

  # Settings and data (identifier dev.opendive.app).
  od_data=""
  for od_d in "$CONFIG_HOME/dev.opendive.app" "$DATA_HOME/dev.opendive.app" "$CACHE_HOME/dev.opendive.app"; do
    [ -e "$od_d" ] && od_data="$od_data $od_d"
  done
  if [ -n "$od_data" ]; then
    od_del="$PURGE"
    if [ "$od_del" = ask ]; then
      if [ -r /dev/tty ] && [ -w /dev/tty ] && [ "$DRY_RUN" = 0 ]; then
        say ""
        say "Your OpenDive settings, history, skills and downloaded models are in:"
        for od_d in $od_data; do say "    $od_d"; done
        printf 'Delete them too? [y/N] ' > /dev/tty
        od_ans=""; read -r od_ans < /dev/tty || od_ans=""
        case "$od_ans" in y|Y|yes|YES|o|O|oui) od_del=yes ;; *) od_del=no ;; esac
      else
        od_del=no
      fi
    fi
    if [ "$od_del" = yes ]; then
      for od_d in $od_data; do run rm -rf "$od_d"; done_msg "removed $od_d"; done
      say "API keys stored in your system keychain (service 'OpenDive') are not removed: delete them in"
      say "your keyring manager (e.g. GNOME 'Passwords and Keys') if you want."
    else
      say "Kept your settings and data:$od_data"
      say "(delete those folders, or run again with --uninstall --purge, to remove them)"
    fi
  fi
  say "OpenDive's GNOME custom shortcuts, if you created them, stay in Settings > Keyboard."
  if [ "$DRY_RUN" = 1 ]; then say "Dry run: nothing was changed."; fi
  return 0
}

# ---------------------------------------------------------------- main
detect_system
check_tools
if [ "$MODE" = uninstall ]; then
  do_uninstall
  exit "$E_OK"
fi
TMP="$(mktemp -d "${TMPDIR:-/tmp}/opendive-install.XXXXXX")" || die "$E_FAIL" "cannot create a temporary folder"
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM
if [ "$USE_DEB" = 1 ]; then do_install_deb; else do_install; fi
exit "$E_OK"
}

opendive_install "$@"
