#!/usr/bin/env bash
# Start the debug build of OpenDive on the current desktop, detached, logging to ~/opendive.log.
# Usage: scripts/run-debug.sh [opendive flags…]   (e.g. --show, --toggle, --settings voice, --stop)
#        scripts/run-debug.sh --install-desktop     install / refresh the dock launcher + icons, then exit
#        scripts/run-debug.sh --uninstall-desktop   remove the launcher + icons this script installed
#
# Dock / Alt-Tab icon: GNOME ties a window to its launcher by matching the window class
# (WM_CLASS `opendive`, set in src-tauri/src/platform_env.rs) to a `.desktop` file. Without one the
# shell shows a generic gear. A normal start therefore installs (idempotently) a user-level
#   $XDG_DATA_HOME/applications/opendive.desktop        (Exec = the debug binary, StartupWMClass=opendive)
#   $XDG_DATA_HOME/icons/hicolor/<n>x<n>/apps/opendive.png
# (XDG_DATA_HOME defaults to ~/.local/share). Files written by anything else are never touched.
# Set OPENDIVE_NO_DESKTOP_INSTALL=1 to skip the installation on a normal start.
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck disable=SC1091
source "$ROOT/scripts/dev-env.sh"
BIN="${OPENDIVE_BIN:-$CARGO_TARGET_DIR/debug/opendive}"

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
APPS_DIR="$DATA_HOME/applications"
ICONS_DIR="$DATA_HOME/icons/hicolor"
DESKTOP_FILE="$APPS_DIR/opendive.desktop"
MARKER_KEY="X-OpenDive-Managed="
MARKER="${MARKER_KEY}dev"
ICON_SRC="$ROOT/apps/desktop/src-tauri/icons"
# size:file pairs of the icon set in src-tauri/icons (256 is the @2x of 128).
ICON_SET="16:16x16.png 24:24x24.png 32:32x32.png 48:48x48.png 64:64x64.png 128:128x128.png 256:128x128@2x.png 512:icon.png"

desktop_contents() {
  local exec="$1"
  printf '%s\n' \
    '[Desktop Entry]' \
    'Type=Application' \
    'Name=OpenDive' \
    'GenericName=Computer-use agent' \
    "GenericName[fr]=Agent qui utilise l'ordinateur" \
    'Comment=Open-source voice + screen computer-use agent (debug build from the repository)' \
    "Comment[fr]=Agent open source qui voit l'écran, écoute et utilise l'ordinateur (build de débogage)" \
    "Exec=$exec" \
    'Icon=opendive' \
    'Terminal=false' \
    'Categories=Office;' \
    'Keywords=agent;assistant;voice;automation;ai;' \
    'StartupWMClass=opendive' \
    'Actions=toggle;settings;stop;' \
    "$MARKER" \
    '' \
    '[Desktop Action toggle]' \
    'Name=Show/Hide panel' \
    'Name[fr]=Afficher ou masquer le panneau' \
    "Exec=$exec --toggle" \
    '' \
    '[Desktop Action settings]' \
    'Name=Settings' \
    'Name[fr]=Réglages' \
    "Exec=$exec --settings" \
    '' \
    '[Desktop Action stop]' \
    'Name=Stop the agent' \
    "Name[fr]=Arrêter l'agent" \
    "Exec=$exec --stop"
}

# Copy `src` to `dst` unless identical (keeps mtimes quiet so the shell is not re-notified).
copy_if_changed() {
  local src="$1" dst="$2"
  if [ -f "$dst" ] && cmp -s "$src" "$dst"; then return 0; fi
  mkdir -p "$(dirname "$dst")" && cp "$src" "$dst.tmp-opendive" && mv "$dst.tmp-opendive" "$dst"
}

refresh_caches() {
  command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t -f "$ICONS_DIR" 2>/dev/null
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q "$APPS_DIR" 2>/dev/null
  return 0
}

install_desktop() {
  if [ -f "$DESKTOP_FILE" ] && ! grep -q "^${MARKER_KEY}" "$DESKTOP_FILE"; then
    echo "run-debug: $DESKTOP_FILE exists and was not written by OpenDive, left untouched." >&2
    return 0
  fi
  if [ -f "$DESKTOP_FILE" ] && ! grep -q "^${MARKER}\$" "$DESKTOP_FILE"; then
    echo "run-debug: $DESKTOP_FILE belongs to another OpenDive install (AppImage), left untouched." >&2
    return 0
  fi
  case "$BIN" in
    *[!A-Za-z0-9_./+:@,=-]*)
      echo "run-debug: the binary path '$BIN' has characters a launcher cannot hold safely; use a plain path in OPENDIVE_BIN. Launcher not installed." >&2
      return 0
      ;;
  esac
  local tmp changed=0 pair size file
  tmp="$(mktemp)" || return 0
  desktop_contents "$BIN" >"$tmp"
  if [ ! -f "$DESKTOP_FILE" ] || ! cmp -s "$tmp" "$DESKTOP_FILE"; then
    mkdir -p "$APPS_DIR" && cp "$tmp" "$DESKTOP_FILE.tmp-opendive" && mv "$DESKTOP_FILE.tmp-opendive" "$DESKTOP_FILE" && changed=1
  fi
  rm -f "$tmp"
  for pair in $ICON_SET; do
    size="${pair%%:*}"
    file="${pair#*:}"
    [ -f "$ICON_SRC/$file" ] || continue
    dst="$ICONS_DIR/${size}x${size}/apps/opendive.png"
    if [ ! -f "$dst" ] || ! cmp -s "$ICON_SRC/$file" "$dst"; then
      copy_if_changed "$ICON_SRC/$file" "$dst" && changed=1
    fi
  done
  if [ "$changed" = 1 ]; then
    refresh_caches
    echo "run-debug: launcher and icons installed ($DESKTOP_FILE)."
  fi
}

uninstall_desktop() {
  if [ -f "$DESKTOP_FILE" ] && ! grep -q "^${MARKER}\$" "$DESKTOP_FILE"; then
    echo "run-debug: $DESKTOP_FILE was not installed by this script, left untouched." >&2
    return 0
  fi
  local pair size removed=0
  if [ -f "$DESKTOP_FILE" ]; then rm -f "$DESKTOP_FILE" && removed=1; fi
  for pair in $ICON_SET; do
    size="${pair%%:*}"
    if [ -f "$ICONS_DIR/${size}x${size}/apps/opendive.png" ]; then
      rm -f "$ICONS_DIR/${size}x${size}/apps/opendive.png" && removed=1
    fi
  done
  refresh_caches
  if [ "$removed" = 1 ]; then echo "run-debug: launcher and icons removed."; else echo "run-debug: nothing to remove."; fi
}

case "${1:-}" in
  --install-desktop)
    install_desktop
    exit 0
    ;;
  --uninstall-desktop)
    uninstall_desktop
    exit 0
    ;;
esac

if [ ! -x "$BIN" ]; then
  echo "Binary not found: $BIN (build it with: npm run tauri -w @opendive/desktop -- build --debug --no-bundle)" >&2
  exit 1
fi
LOG="${OPENDIVE_LOGFILE:-$HOME/opendive.log}"
if [ "$#" -gt 0 ]; then
  # Flags are forwarded to the running instance and return immediately.
  exec "$BIN" "$@"
fi
[ -n "${OPENDIVE_NO_DESKTOP_INSTALL:-}" ] || install_desktop
OPENDIVE_LOG="${OPENDIVE_LOG:-debug}" nohup "$BIN" >"$LOG" 2>&1 &
echo "OpenDive started (pid $!). Log: $LOG"
