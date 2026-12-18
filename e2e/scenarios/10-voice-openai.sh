#!/usr/bin/env bash
# Scenario 10 — real OpenAI voice, end to end through the real app (headless X11 sandbox).
# NOT part of the default suite (it spends a few cents of audio). Run it with:
#   flock -w 3000 /tmp/opendive-sandbox.lock <with-openai-key.sh> scripts/e2e-voice-openai.sh
# Env: E2E_VOICE_TRIGGER push-to-talk (default: tap-to-talk via `--shortcut voiceToggle`, the
#      mic-button code path) | hands-free (continuous loop); E2E_STT_MODEL (whisper-1);
#      E2E_TTS_MODEL (tts-1); E2E_PHRASE.
#
#  1. OpenAI TTS synthesizes the spoken request → request.wav (the "microphone", injected into the
#     capture path with OPENDIVE_AUDIO_INPUT_WAV, exactly like scenario 08).
#  2. The app's own STT/TTS code talks to the real OpenAI API through e2e/lib/openai-relay.ts
#     (the relay holds the key; the app profile only has a dummy key).
#  3. Checks: transcript arrives as the user message, the (mock) agent answers, the answer is
#     synthesized by OpenAI and played (null sink), voice phases reach the app log, and the
#     synthesized answer transcribes back to the expected words (round trip).
source "$E2E_ROOT/e2e/lib/common.sh"
[[ -n "${OPENAI_API_KEY:-}" ]] || { echo "scenario 10 needs OPENAI_API_KEY (run it through with-openai-key.sh)"; exit 2; }
TSX="$E2E_ROOT/node_modules/.bin/tsx"
PHRASE="${E2E_PHRASE:-What is twelve plus thirty?}"
TRIGGER="${E2E_VOICE_TRIGGER:-push-to-talk}"
STT="${E2E_STT_MODEL:-whisper-1}"
TTS="${E2E_TTS_MODEL:-tts-1}"
export E2E_VOICE_TRIGGER="$TRIGGER" E2E_STT_MODEL="$STT" E2E_TTS_MODEL="$TTS"
log "trigger=$TRIGGER stt=$STT tts=$TTS"

# 1. The spoken request, synthesized by OpenAI.
(cd "$E2E_ROOT" && "$TSX" e2e/lib/openai-audio.ts tts "$PHRASE" "$OUT/request.wav" tts-1 alloy) >"$OUT/fixture.log" 2>&1 \
  && pass "request audio synthesized by OpenAI TTS ($(stat -c %s "$OUT/request.wav") bytes)" \
  || { cat "$OUT/fixture.log"; fail "could not synthesize the request with OpenAI TTS"; e2e_finish; }

# 2. Relay (the only process that holds the key).
(cd "$E2E_ROOT" && exec "$TSX" e2e/lib/openai-relay.ts --out "$OUT" --max 10) >"$OUT/relay.out" 2>&1 &
PIDS+=("$!")
for _ in $(seq 100); do [[ -s "$OUT/relay.base" ]] && break; sleep 0.1; done
[[ -s "$OUT/relay.base" ]] || { cat "$OUT/relay.out"; fail "relay did not start"; e2e_finish; }
export E2E_RELAY_BASE="$(cat "$OUT/relay.base")"
OAK="$OPENAI_API_KEY" # not exported: the app below never sees it
unset OPENAI_API_KEY

# 3. The app, with the request as its microphone.
export OPENDIVE_AUDIO_INPUT_WAV="$OUT/request.wav" OPENDIVE_AUDIO_OUTPUT=null
e2e_start voice-openai
shot 1-ready
if [[ "$TRIGGER" == "push-to-talk" ]]; then
  "$BIN" --shortcut voiceToggle >"$OUT/toggle.log" 2>&1 # = a click on the mic button (tap to talk)
fi
sleep 2
shot 2-listening

wait_audit user-message "plus" 90 && pass "transcript arrived as the user message" || fail "no user message from the transcription"
U="$(audit user-message | tail -1)"
log "user message: $U"
echo "$U" | grep -qiE "(twelve|12).*(thirty|30)" && pass "transcript has the spoken words" || fail "transcript does not match the request"
wait_audit assistant-message "forty-two" 60 && pass "agent answered" || fail "agent did not answer the voice request"
for _ in $(seq 120); do grep -q "audio/speech.*-> 200" "$OUT/relay.log" 2>/dev/null && break; sleep 0.5; done
sleep 4 # the answer plays (null sink, real time)
shot 3-answered

grep -q "/v1/audio/transcriptions model=$STT .*-> 200" "$OUT/relay.log" && pass "OpenAI STT ($STT) answered 200" || fail "no successful OpenAI STT request"
grep -q "/v1/audio/speech model=$TTS .*-> 200" "$OUT/relay.log" && pass "OpenAI TTS ($TTS) answered 200" || fail "no successful OpenAI TTS request"
grep -q "webview\[panel/voice\]: state listening" "$OUT/app.log" && pass "voice phases reach the app log" || fail "no voice phase in the app log"
grep -q "webview\[panel/voice\]: transcript received" "$OUT/app.log" && pass "transcript logged by length only" || fail "no transcript line in the app log"
grep -q "webview\[panel/voice\]: state speaking" "$OUT/app.log" && pass "the answer was spoken (speaking phase)" || fail "never reached the speaking phase"
grep -q "od-audio: playback on" "$OUT/app.log" && pass "native playback opened" || fail "native playback never opened"
if [[ "$TRIGGER" == "hands-free" ]]; then
  # Continuous loop: after speaking, back to listening (armed) without any action.
  awk '/webview\[panel\/voice\]: state speaking/{s=1} s && /webview\[panel\/voice\]: state armed/{f=1} END{exit !f}' "$OUT/app.log" \
    && pass "hands-free loop: listening again after the answer" || fail "hands-free did not return to listening"
else
  awk '/webview\[panel\/voice\]: state speaking/{s=1} s && /webview\[panel\/voice\]: state idle/{f=1} END{exit !f}' "$OUT/app.log" \
    && pass "tap-to-talk: back to idle after the answer" || fail "did not return to idle after speaking"
fi
grep -qi "webview\[panel/voice\]: error" "$OUT/app.log" && fail "a voice error was reported: $(grep -i 'panel/voice\]: error' "$OUT/app.log" | head -1)" || pass "no voice error"

# 4. Round trip: the synthesized answer transcribes back to the expected words.
SP="$(ls "$OUT"/speech-*.pcm 2>/dev/null | head -1)"
if [[ -n "$SP" ]]; then
  BACK="$(cd "$E2E_ROOT" && OPENAI_API_KEY="$OAK" "$TSX" e2e/lib/openai-audio.ts stt "$SP" whisper-1 2>&1)"
  log "spoken answer transcribed back: $BACK"
  echo "$BACK" | grep -qiE "forty.?two|42" && pass "spoken answer round-trips (\"$BACK\")" || fail "spoken answer does not round-trip"
else
  fail "no synthesized answer saved by the relay"
fi
unset OAK
e2e_finish
