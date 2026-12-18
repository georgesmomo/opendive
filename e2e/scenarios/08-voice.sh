#!/usr/bin/env bash
# Scenario 8 — Voice smoke (headless, no real audio): a TTS-generated WAV is the "microphone"
# (OPENDIVE_AUDIO_INPUT_WAV), audio output is discarded (OPENDIVE_AUDIO_OUTPUT=null), STT/TTS are
# bound to the mock server. Push-to-talk through the CLI flags (second-instance forwarding).
source "$E2E_ROOT/e2e/lib/common.sh"
export OPENDIVE_AUDIO_INPUT_WAV="$E2E_ROOT/e2e/fixtures/ptt-request.wav"
export OPENDIVE_AUDIO_OUTPUT=null

e2e_start voice
sleep 3
shot 1-idle

"$BIN" --ptt-down >"$OUT/ptt-down.log" 2>&1
sleep 1.5
shot 2-listening
sleep 4.5   # the 3.7 s utterance plays through the VAD
"$BIN" --ptt-up >"$OUT/ptt-up.log" 2>&1

wait_audit user-message "compute twelve plus thirty" 60 && pass "transcript arrived as a user message" || fail "no user message from the transcription"
wait_audit assistant-message "forty-two" 60 && pass "agent answered" || fail "agent did not answer the voice request"
settle 3
shot 3-answered
grep -q "POST /v1/audio/transcriptions\|POST /audio/transcriptions" "$OUT/http.log" && pass "STT request reached the mock" || fail "no STT request"
grep -q "audio/speech" "$OUT/http.log" && pass "TTS request reached the mock" || fail "no TTS request (answer not spoken)"
expect "the model received the transcript" chat any-task "compute twelve plus thirty"
e2e_finish
