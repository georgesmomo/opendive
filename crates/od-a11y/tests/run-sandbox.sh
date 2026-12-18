#!/usr/bin/env bash
# Run od-a11y's behavioural tests inside the headless X11 sandbox.
#   crates/od-a11y/tests/run-sandbox.sh [extra cargo-test args, e.g. a test name]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# shellcheck source=/dev/null
source "$ROOT/scripts/dev-env.sh"
cd "$ROOT"
cargo test -p od-a11y --test sandbox --no-run
exec "$ROOT/scripts/x11-sandbox.sh" cargo test -p od-a11y --test sandbox -- --test-threads=1 --nocapture "$@"
