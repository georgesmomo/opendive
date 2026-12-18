#!/usr/bin/env bash
# OpenDive versioning: one source of truth (the VERSION file), every manifest kept in step.
#   scripts/version.sh show                 print the version
#   scripts/version.sh check [--tag v0.2.0] fail if a manifest / changelog / bundled release notes disagree (CI, bundle.sh)
#   scripts/version.sh bump patch|minor|major
#   scripts/version.sh set 0.3.0
#   scripts/version.sh notes [--check]      regenerate / verify the release notes bundled in the app
#   scripts/version.sh changelog [0.2.0]    print one changelog section (a release body)
#   scripts/version.sh selftest             unit tests of the tool itself
# See docs/RELEASING.md. The work is done by scripts/version.mjs (Node 22, no dependencies).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ "${1:-}" = "selftest" ]; then
  exec node --test "$HERE/version.test.mjs"
fi
exec node "$HERE/version.mjs" "$@"
