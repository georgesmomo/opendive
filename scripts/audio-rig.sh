#!/usr/bin/env bash
# Real-audio test rig (virtual microphone + virtual speaker in PipeWire), see e2e/lib/audio-rig.sh.
#
#   scripts/audio-rig.sh selftest [file.wav]
#       Creates the rig, plays the WAV into the virtual microphone while recording that microphone,
#       plays it into the virtual speaker while recording the speaker, prints the level statistics
#       of the input and both recordings, removes the rig and checks (wpctl status) that nothing is
#       left. Never touches the default devices, the volumes or the real speakers/microphone.
#
# The voice e2e scenarios (e2e/scenarios/13-voice-real-audio.sh) use the same library inside the
# X11 sandbox.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
TSX="$ROOT/node_modules/.bin/tsx"
# shellcheck source=/dev/null
source "$ROOT/e2e/lib/audio-rig.sh"

cmd="${1:-selftest}"
[[ "$cmd" == selftest ]] || { echo "usage: $0 selftest [file.wav]" >&2; exit 2; }
SRC="${2:-$ROOT/e2e/fixtures/ptt-request.wav}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/opendive-rig.XXXXXX")"
trap 'rig_down; rm -rf "$WORK"' EXIT

"$TSX" "$ROOT/e2e/lib/wav-tool.ts" shape "$SRC" "$WORK/in.wav" --rate 48000 --channels 2 --lead-ms 300 --trail-ms 500 >/dev/null || exit 1
rig_up "$WORK/cfg" || exit 1

PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-record --target "${RIG_ID}_mic" --rate 48000 --channels 2 --format s16 "$WORK/mic.wav" >/dev/null 2>&1 &
REC=$!
sleep 0.4
rig_say "$WORK/in.wav"
sleep 0.4
kill -INT "$REC"; wait "$REC" 2>/dev/null

rig_record_start "$WORK/speaker.wav"
PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-play --target "${RIG_ID}_speaker" "$WORK/in.wav"
sleep 0.4
rig_record_stop

echo "input:            $("$TSX" "$ROOT/e2e/lib/wav-tool.ts" stats "$WORK/in.wav")"
echo "virtual mic rec:  $("$TSX" "$ROOT/e2e/lib/wav-tool.ts" stats "$WORK/mic.wav")"
echo "virtual spk rec:  $("$TSX" "$ROOT/e2e/lib/wav-tool.ts" stats "$WORK/speaker.wav")"
