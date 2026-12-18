#!/usr/bin/env bash
# Release build + Linux bundles (.deb and AppImage by default).
#   scripts/bundle.sh                 # deb + appimage
#   scripts/bundle.sh --bundles deb   # extra args go to `tauri build`
#   OPENDIVE_CHANNEL=beta scripts/bundle.sh   # label the build "beta" instead of "stable"
# Output: $CARGO_TARGET_DIR/release/bundle/{deb,appimage}/, named after the version
# (opendive_0.2.0_amd64.deb, opendive_0.2.0_amd64.AppImage). See docs/RELEASING.md.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
source "$HERE/dev-env.sh"
# linuxdeploy is itself an AppImage: no FUSE needed with this.
export APPIMAGE_EXTRACT_AND_RUN=1
if [[ -f "${OPENDIVE_SYSROOT:-/nonexistent}/.opendive-packages" ]]; then
  export PATH="$HERE/lib/bundle-bin:$PATH"
fi
cd "$HERE/.."

# 1. Every manifest, the changelogs and the bundled release notes must agree on the version:
#    the installers take their names and package metadata from it. Fails here, before 8 minutes of build.
node "$HERE/version.mjs" check
VERSION="$(node "$HERE/version.mjs" show)"

# 2. The build date and commit are read by src-tauri/build.rs, which cargo re-runs only when its inputs
#    change: touch it so the installer carries the date and commit of THIS build.
touch apps/desktop/src-tauri/build.rs

echo "bundle: building OpenDive $VERSION"
npm run tauri -- build "$@"

# 3. What was produced, with its checksum.
BUNDLES="${CARGO_TARGET_DIR:-$PWD/target}/release/bundle"
found=0
while IFS= read -r f; do
  found=1
  echo "bundle: $f ($(du -h "$f" | cut -f1))"
  (cd "$(dirname "$f")" && sha256sum "$(basename "$f")")
done < <(find "$BUNDLES" -maxdepth 2 -type f \( -name "*${VERSION}*.deb" -o -name "*${VERSION}*.AppImage" -o -name "*${VERSION}*.rpm" \) 2>/dev/null | sort)
if [[ "$found" = 0 ]]; then
  echo "bundle: no installer named after version $VERSION under $BUNDLES (was a bundle format selected?)" >&2
  exit 1
fi
