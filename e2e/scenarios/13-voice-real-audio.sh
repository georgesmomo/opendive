#!/usr/bin/env bash
# Scenario 13 — voice through the REAL audio path (cpal → ALSA "default" → PipeWire), real OpenAI.
# NOT part of the default suite (real API calls, the user's PipeWire daemon). Run it with:
#   flock -w 3000 /tmp/opendive-sandbox.lock <with-openai-key.sh> scripts/e2e-voice-real.sh [case]
#
# A PipeWire rig (e2e/lib/audio-rig.sh) gives the sandboxed app a virtual microphone and a virtual
# speaker through its own ALSA config; nothing else on the machine is touched. The app runs WITHOUT
# OPENDIVE_AUDIO_INPUT_WAV / OPENDIVE_AUDIO_OUTPUT: what it hears comes through its microphone
# code, what it says goes through its playback code and is recorded from the virtual speaker.
#
# E2E_CASE:
#   normal    (default) French request at a laptop-microphone level (48 kHz stereo, speech ≈ -30
#             dBFS over -45 dBFS noise), tap-to-talk with the mic button: French transcript in the
#             panel (no Hangul/CJK), answer spoken, recording of the speaker transcribed back.
#   quiet     same request 34 dB lower than a normal voice (the user's 27 % input volume) with noise.
#   room      3 s of the background measured on the user's laptop mic (-41 dBFS + -25 dBFS bursts:
#             each burst is an "utterance" for the energy VAD) before the request.
#   silence   that background only: "nothing heard" message, no STT request, no task.
#   handsfree hands-free trigger: two requests in a row, each transcribed, answered and spoken,
#             back to listening after each answer.
#   mono44    the microphone delivers 44.1 kHz mono.
#   split     hands-free (conversation mode): "Est-ce que tu peux lancer Firefox et...", a pause,
#             "Fais la recherche sur la capitale de l'Italie." → ONE user message with both parts.
#   click     as normal, but the turn starts with a real pointer click on the mic button (e2e/lib/ui.sh).
#   coldstart the laptop mic's start-up transient (340 ms at full scale + decaying offset) right
#             before the request, second tap before the end of speech (the user's first take).
#   conversation  "Passer à la voix" clicked (push-to-talk trigger), with the answer looped back
#             into the microphone (laptop speakers, no headset): mic opens at once, two spoken
#             turns hands-free, half-duplex while speaking, no self-triggered turn, meter moves,
#             mute/unmute, leave by the button, Esc and hiding the panel (mic released each time).
# Other env: E2E_STT_MODEL (whisper-1), E2E_TTS_MODEL (tts-1), E2E_AGENT=openai (real agent model,
# E2E_AGENT_MODEL gpt-5.4-mini), E2E_VOICE_LANGUAGE (seeded voice.language; unset = app default).
# Language: by default the shape of a fresh profile on a French desktop — the interface is English
# (the app default, nothing seeded) and the desktop locale is French (E2E_DESKTOP_LANG, default
# fr_FR.UTF-8): the speech fixtures are French and must be transcribed as French. E2E_UI_LANGUAGE=fr
# (or en) seeds the interface language as an explicit choice; the targets below are named in it.
source "$E2E_ROOT/e2e/lib/common.sh"
DESKTOP_LANG="${E2E_DESKTOP_LANG:-fr_FR.UTF-8}"
# Not LC_ALL: numbers stay in the C locale (LC_NUMERIC=C), or awk prints "3,38" and `sleep` rejects
# it — the coldstart case then sent its second tap 10 ms after the first (0.5.0 regression run).
unset LC_ALL
export LANG="$DESKTOP_LANG" LC_NUMERIC=C LANGUAGE="${DESKTOP_LANG%%.*}:${DESKTOP_LANG%%_*}"
UI_LANG="${E2E_UI_LANGUAGE:-en}"
L() { [[ "$UI_LANG" == fr ]] && printf '%s' "$2" || printf '%s' "$1"; } # L "English name" "nom français"
source "$E2E_ROOT/e2e/lib/audio-rig.sh"
if [[ "${E2E_WAYLAND:-}" == 1 ]]; then
  # Inside the headless GNOME Shell (scripts/e2e-voice-real-wayland.sh): the app runs through
  # XWayland as on the user's desktop; screenshots and clicks go through Mutter.
  export NO_AT_BRIDGE=0 GTK_A11Y=atspi
  shot() { "$CARGO_TARGET_DIR/debug/examples/capture" --max-width 0 "$OUT/$1.png" >/dev/null 2>>"$OUT/capture.log" || true; }
  export E2E_UI_BACKEND=wayland
fi
[[ -n "${OPENAI_API_KEY:-}" ]] || { echo "scenario 13 needs OPENAI_API_KEY (run it through with-openai-key.sh)"; exit 2; }
TSX="$E2E_ROOT/node_modules/.bin/tsx"
WAV="$TSX $E2E_ROOT/e2e/lib/wav-tool.ts"
CASE="${E2E_CASE:-normal}"
STT="${E2E_STT_MODEL:-whisper-1}"
export E2E_STT_MODEL="$STT" E2E_TTS_MODEL="${E2E_TTS_MODEL:-tts-1}"
[[ "$CASE" == handsfree || "$CASE" == split ]] && export E2E_VOICE_TRIGGER=hands-free
[[ "$CASE" == wakeword ]] && export E2E_VOICE_TRIGGER=wake-word
# Lot V3 cases (e2e/lib/voice-noisy-cases.sh): seeded settings and mock-agent timing, before the app starts.
case "$CASE" in
  human) export E2E_REPLY_ALOUD=0 E2E_TASK_STEPS=0 E2E_RELAY_MAX=40 ;;
  busy-drop) export E2E_ANSWER_DELAY_MS="${E2E_ANSWER_DELAY_MS:-2800}" ;;
  task-controls) export E2E_TASK_STEPS="${E2E_TASK_STEPS:-8}" E2E_LONG_ANSWER=1 ;;
  task-steer) export E2E_TASK_STEPS="${E2E_TASK_STEPS:-14}" ;;
esac
log "case=$CASE stt=$STT agent=${E2E_AGENT:-mock} language=${E2E_VOICE_LANGUAGE-<default>}"
textcheck() { python3 -I "$E2E_ROOT/e2e/lib/text_check.py" "$@"; }

# 1. Input signals (fixtures were generated once with OpenAI TTS, French voice).
FX="$E2E_ROOT/e2e/fixtures"
case "$CASE" in
  quiet) $WAV shape "$FX/fr-calcul.wav" "$OUT/in-1.wav" --rate 48000 --channels 2 --gain-db -34 --noise-db -78 --lead-ms 700 --trail-ms 1800 >"$OUT/in.json" ;;
  mono44) $WAV shape "$FX/fr-calcul.wav" "$OUT/in-1.wav" --rate 44100 --channels 1 --gain-db -6 --noise-db -50 --lead-ms 700 --trail-ms 1800 >"$OUT/in.json" ;;
  # Noise only, like the room measured on the user's laptop microphone (-38 dBFS with bursts).
  silence) $WAV silence "$OUT/in-1.wav" --secs 7 --noise-db -41 --burst-db -25 >"$OUT/in.json" ;;
  # The user's situation: 3 s of that room (each burst is an "utterance" for an energy VAD, which
  # used to end the turn and send noise to Whisper), then the French request.
  room) $WAV silence "$OUT/room.wav" --secs 3 --noise-db -41 --burst-db -25 >"$OUT/in.json"
        $WAV shape "$FX/fr-calcul.wav" "$OUT/req.wav" --rate 48000 --channels 2 --gain-db -4 --noise-db -41 --lead-ms 200 --trail-ms 1800 >>"$OUT/in.json"
        $WAV concat "$OUT/in-1.wav" "$OUT/room.wav" "$OUT/req.wav" >>"$OUT/in.json" ;;
  # The user's first take: the laptop mic's cold-start transient (full scale for 340 ms, then a
  # decaying offset), the request right after it, and a second tap before the end of speech.
  # Wake word: 3 s of the measured room, then "Hey Dive. Combien font douze plus trente ?".
  wakeword) $WAV silence "$OUT/room.wav" --secs 3 --noise-db -41 --burst-db -25 >"$OUT/in.json"
        $WAV shape "$FX/fr-wake-calcul.wav" "$OUT/req.wav" --rate 48000 --channels 2 --gain-db -6 --noise-db -41 --lead-ms 200 --trail-ms 1800 >>"$OUT/in.json"
        $WAV concat "$OUT/in-1.wav" "$OUT/room.wav" "$OUT/req.wav" >>"$OUT/in.json" ;;
  # One request said in two breaths: "Est-ce que tu peux lancer Firefox et..." , a pause of
  # E2E_SPLIT_PAUSE_MS (900 ms of room noise after the TTS's own tail), "Fais la recherche sur la
  # capitale de l'Italie." (fixtures: OpenAI tts-1 / alloy).
  split) $WAV shape "$FX/fr-split-1.wav" "$OUT/part-1.wav" --rate 48000 --channels 2 --gain-db -6 --noise-db -45 --lead-ms 300 --trail-ms "${E2E_SPLIT_PAUSE_MS:-900}" >"$OUT/in.json"
        $WAV shape "$FX/fr-split-2.wav" "$OUT/part-2.wav" --rate 48000 --channels 2 --gain-db -6 --noise-db -45 --lead-ms 0 --trail-ms 1800 >>"$OUT/in.json"
        $WAV concat "$OUT/in-1.wav" "$OUT/part-1.wav" "$OUT/part-2.wav" >>"$OUT/in.json" ;;
  coldstart) $WAV coldstart "$OUT/cold.wav" --sat-ms 340 --polarity 1 --tau-ms 190 --total-ms 1300 --noise-db -45 >"$OUT/in.json"
        $WAV shape "$FX/fr-calcul.wav" "$OUT/req.wav" --rate 48000 --channels 2 --gain-db -6 --noise-db -45 --lead-ms 100 --trail-ms 250 >>"$OUT/in.json"
        $WAV concat "$OUT/in-1.wav" "$OUT/cold.wav" "$OUT/req.wav" >>"$OUT/in.json" ;;
  *) G="${E2E_GAIN_DB:--6}" N="${E2E_NOISE_DB:--45}"
     $WAV shape "$FX/fr-calcul.wav" "$OUT/in-1.wav" --rate 48000 --channels 2 --gain-db "$G" --noise-db "$N" --lead-ms 700 --trail-ms 1800 >"$OUT/in.json"
     $WAV shape "$FX/fr-capitale.wav" "$OUT/in-2.wav" --rate 48000 --channels 2 --gain-db "$G" --noise-db "$N" --lead-ms 300 --trail-ms 1800 >>"$OUT/in.json" ;;
esac
log "input: $(head -1 "$OUT/in.json")"

# 2. Relay (the only process that holds the key; dumps the exact audio sent to the STT).
RELAY_ARGS=(--out "$OUT" --max "${E2E_RELAY_MAX:-14}")
[[ "${E2E_AGENT:-}" == openai ]] && RELAY_ARGS+=(--chat --max-chat 8)
(cd "$E2E_ROOT" && exec "$TSX" e2e/lib/openai-relay.ts "${RELAY_ARGS[@]}") >"$OUT/relay.out" 2>&1 &
PIDS+=("$!")
for _ in $(seq 100); do [[ -s "$OUT/relay.base" ]] && break; sleep 0.1; done
[[ -s "$OUT/relay.base" ]] || { cat "$OUT/relay.out"; fail "relay did not start"; e2e_finish; }
export E2E_RELAY_BASE="$(cat "$OUT/relay.base")"
OAK="$OPENAI_API_KEY" # not exported: the app below never sees it
unset OPENAI_API_KEY

# 3. Rig, then the app (real microphone/speaker code paths, pointed at the rig).
unset OPENDIVE_AUDIO_INPUT_WAV OPENDIVE_AUDIO_OUTPUT
rig_up "$XDG_CONFIG_HOME" || { fail "audio rig could not be created"; e2e_finish; }
PIDS+=("${RIG_PIDS[@]}") # the EXIT trap of common.sh kills them too (aborted run)
rig_finish() { # always tear the rig down and prove nothing is left
  rig_down && pass "rig removed, no node left in PipeWire" || fail "rig nodes left in PipeWire"
  e2e_finish
}
e2e_start voice-real
rig_record_start "$OUT/speaker.wav"
shot 1-ready

stt_count() { grep -c "audio/transcriptions.*-> 200" "$OUT/relay.log" 2>/dev/null || true; }
voice_log() { grep "webview\[panel/voice\]\|od-audio" "$OUT/app.log"; }

# Epoch seconds with microseconds (bash). Not `date +%3N`: uutils' date drops the leading zeros of
# the fraction (21.063 printed as 21.639).
utc_now() { printf '%s\n' "$EPOCHREALTIME"; }
# Tap-to-listening latency (from the app's timestamped log): the time from the tap reaching the app
# (`cli: Shortcut` logged for `--shortcut voiceToggle`; the pointer click itself for a click) to the
# native capture being open. Measured ~20-40 ms on a warm app (0.4.1 and 0.5.0 alike). Bounds: later
# taps E2E_TAP_LATENCY_MS (300); the first tap, right after the panel is mapped while the voice may
# still be starting, E2E_TAP_LATENCY_FIRST_MS (1500). The `--shortcut` process's own start (50 ms,
# up to 500 ms on a loaded machine) is only bounded loosely (3000 ms from the command).
# coldstart: the capture must also last until the second tap ("start, then stop", never both at once).
tap_latency_check() { # tap_latency_check <turn> <time of the tap, $EPOCHREALTIME>
  local n=$1 lf res cap sc app stopped bound
  lf="$(app_logfile)"
  local i
  for i in $(seq 20); do # coldstart: until the second tap's stop is logged too
    res="$(python3 -I "$E2E_ROOT/e2e/lib/tap_latency.py" "$lf" "$2")"
    [[ "$CASE" != coldstart || "$res" == *stopped=* ]] && break
    sleep 0.25
  done
  log "turn $n tap latency: $res"
  cap="$(grep -o 'capture=[0-9]*' <<<"$res" | cut -d= -f2)"
  sc="$(grep -o 'shortcut=[0-9]*' <<<"$res" | cut -d= -f2)"
  bound="${E2E_TAP_LATENCY_MS:-300}"
  (( n == 1 )) && bound="${E2E_TAP_LATENCY_FIRST_MS:-1500}"
  if [[ -z "$cap" ]]; then fail "turn $n: no capture opened after the tap"; return; fi
  app=$(( cap - ${sc:-0} ))
  if (( app <= bound )); then pass "turn $n: microphone capturing ${app} ms after the tap reached the app (bound $bound ms; ${cap} ms after the command)"
  else fail "turn $n: microphone capturing only ${app} ms after the tap reached the app (bound $bound ms)"; fi
  (( cap <= 3000 )) || fail "turn $n: the tap took ${cap} ms from the command to an open microphone"
  if [[ "$CASE" == coldstart ]]; then
    stopped="$(grep -o 'stopped=[0-9]*' <<<"$res" | cut -d= -f2)"
    local want; want="$(LC_ALL=C awk -v g="$gap" 'BEGIN{printf "%d", g * 1000 - 1000}')"
    (( ${stopped:-0} >= want )) && pass "coldstart: one take of ${stopped} ms between the two taps (start, then stop)" \
      || fail "coldstart: the capture lasted ${stopped:-?} ms, not until the second tap (>= $want ms)"
  fi
}

# One spoken turn: [click the mic], speak, wait for the transcript, answer and the end of speech.
# turn <n> <input.wav> <word groups for the transcript…> -- <word groups for the answer…>
turn() {
  local n=$1 wav=$2; shift 2
  local want=() ans=()
  while [[ $# -gt 0 && "$1" != "--" ]]; do want+=("$1"); shift; done
  [[ "${1:-}" == "--" ]] && shift
  ans=("$@")
  local before_users before_stt before_answers tap_t0="" gap=""
  before_users=$(count_audit user-message)
  before_answers=$(count_audit assistant-message)
  before_stt=$(stt_count)
  if [[ "$CASE" == coldstart ]]; then
    # The microphone's start-up transient arrives with the first samples: speak right away, then
    # tap again near the end of the file (the `--shortcut` command itself takes ~0.3 s to reach the
    # app; E2E_TAP_OFFSET_MS, default -100 ms from the end of the file), before the 700 ms
    # end-of-speech delay: the turn ends on the WHOLE recording (transient included), which is
    # what happened to the user's first take of 17/12.
    local dur; dur="$($WAV stats "$wav" | grep -o '"durationMs":[0-9]*' | cut -d: -f2)"
    gap="$(LC_ALL=C awk -v d="$dur" -v k="${E2E_TAP_OFFSET_MS:--100}" 'BEGIN{printf "%.2f", (d + k) / 1000}')"
    tap_t0="$(utc_now)"
    echo "tap 1 sent $tap_t0" >>"$OUT/toggle.log"
    "$BIN" --shortcut voiceToggle >>"$OUT/toggle.log" 2>&1
    rig_say_bg "$wav"
    sleep "$gap" || fail "coldstart: the wait between the two taps failed ($gap)"
    echo "tap 2 sent $(utc_now)" >>"$OUT/toggle.log"
    "$BIN" --shortcut voiceToggle >>"$OUT/toggle.log" 2>&1
    wait "$RIG_SAY_PID" 2>/dev/null
  else
    if [[ "$CASE" == click ]]; then
      # A real pointer click on the mic button (tap to talk), found in the accessibility tree.
      [[ "$(type -t ui_tap)" == function ]] || { source "$E2E_ROOT/e2e/lib/ui.sh"; ui_backend "${E2E_UI_BACKEND:-x11}"; }
      rm -f "$OUT/click.stamp"
      UI_TAP_STAMP="$OUT/click.stamp" UI_WAIT=20 ui_tap --role button --exact "$(L "Click and speak (click again to stop)" "Cliquez et parlez (recliquez pour arrêter)")" || fail "click: no mic button"
      tap_t0="$(cat "$OUT/click.stamp" 2>/dev/null)"
      sleep 0.2
      shot "$n-a-listening"
    elif [[ "$CASE" != handsfree && "$CASE" != conversation* && "$CASE" != wakeword && "$CASE" != noisy-* ]]; then
      tap_t0="$(utc_now)"
      "$BIN" --shortcut voiceToggle >>"$OUT/toggle.log" 2>&1 # = a click on the mic button
      sleep 1.0
      shot "$n-a-listening"
    fi
    rig_say "$wav"
  fi
  [[ -n "$tap_t0" ]] && tap_latency_check "$n" "$tap_t0"
  shot "$n-b-after-speech"
  local i got=0
  for i in $(seq 120); do (( $(count_audit user-message) > before_users )) && { got=1; break; }; sleep 0.25; done
  (( got )) && pass "turn $n: transcript arrived as the user message" || { fail "turn $n: no user message"; return 1; }
  local U; U="$(audit user-message | tail -1 | cut -f2-)"
  log "turn $n user message: $U"
  local why; why="$(textcheck "$U" "${want[@]}")" && pass "turn $n: French transcript with the spoken words ($U)" || fail "turn $n: transcript wrong: $why ($U)"
  if [[ "$CASE" == wakeword ]]; then
    # the wake phrase and the request may be one utterance or two (one STT request each)
    (( $(stt_count) - before_stt <= 2 )) && pass "turn $n: $(( $(stt_count) - before_stt )) STT request(s), noise bursts not sent" || fail "turn $n: $(( $(stt_count) - before_stt )) STT requests"
    awk 'tolower($0) ~ /dive|dave/ {f=1} END {exit f}' <<<"$U" && pass "wake word: the wake phrase is not part of the request ($U)" || fail "wake word: the wake phrase was sent to the agent ($U)"
  else
    (( $(stt_count) == before_stt + 1 )) && pass "turn $n: exactly one STT request" || fail "turn $n: $(( $(stt_count) - before_stt )) STT requests"
  fi
  local f; f="$OUT/stt-$(( before_stt + 1 )).wav"
  [[ -f "$f" ]] && log "turn $n audio sent to the STT: $($WAV stats "$f")"
  got=0
  for i in $(seq 360); do (( $(count_audit assistant-message) > before_answers )) && { got=1; break; }; sleep 0.25; done
  if (( got )); then
    local A; A="$(audit assistant-message | tail -1 | cut -f2-)"
    why="$(textcheck "$A" "${ANSWER_HINT[$n]}")" && pass "turn $n: agent answered ($A)" || fail "turn $n: unexpected answer: $why ($A)"
  else
    fail "turn $n: no answer"
  fi
  settle 1.5
  shot "$n-c-answered"
  # the spoken answer: wait until the app leaves the speaking phase
  for i in $(seq 160); do
    [[ $(grep -c "webview\[panel/voice\]: state speaking" "$OUT/app.log") -ge $n ]] && break; sleep 0.25
  done
  for i in $(seq 160); do
    awk -v n="$n" '/webview\[panel\/voice\]: state speaking/{c++} c>=n && /webview\[panel\/voice\]: state (idle|armed)/{f=1} END{exit !f}' "$OUT/app.log" && break
    sleep 0.25
  done
  return 0
}

declare -A ANSWER_HINT
case "$CASE" in
  silence)
    "$BIN" --shortcut voiceToggle >>"$OUT/toggle.log" 2>&1
    sleep 1
    shot 1-a-listening
    rig_say "$OUT/in-1.wav"
    sleep 4
    settle 1
    shot 1-b-nothing-heard
    (( $(stt_count) == 0 )) && pass "silence: nothing sent to the STT" || fail "silence: $(stt_count) STT requests for noise only"
    (( $(count_audit user-message) == 0 )) && pass "silence: no task started" || fail "silence: a user message was sent"
    grep -q "webview\[panel/voice\]: error no-speech" "$OUT/app.log" && pass "silence: 'nothing heard' reported" || fail "silence: no no-speech report in the log"
    grep -q "webview\[panel/voice\]: state idle" "$OUT/app.log" && pass "silence: back to idle" || fail "silence: not back to idle"
    ;;
  conversation)
    # "Passer à la voix", clicked like a user (accessibility tree + real pointer), push-to-talk
    # trigger, laptop speakers: the answer comes back into the microphone (rig_echo_on).
    ANSWER_HINT[1]="quarante deux|42" ANSWER_HINT[2]="rome"
    source "$E2E_ROOT/e2e/lib/ui.sh"
    ui_backend "${E2E_UI_BACKEND:-x11}"
    rig_echo_on "${E2E_ECHO_VOL:-0.5}" && pass "echo loop: the virtual speaker feeds the virtual microphone" || fail "echo loop could not be created"
    links() { pw-dump 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/pw_links.py" "$APP_PID"; }
    # only the microphone (under GNOME the app also has an "in" stream from gnome-shell: the screencast)
    mic_links() { links | grep -c "^in .*<- ${RIG_ID}_mic" || true; }
    out_links() { links | grep -c "^out " || true; }
    wait_mic() { # wait_mic open|closed [timeout s]
      local i n
      for i in $(seq $(( ${2:-4} * 4 ))); do
        n=$(mic_links)
        [[ "$1" == open && $n -gt 0 ]] && return 0
        [[ "$1" == closed && $n -eq 0 ]] && return 0
        sleep 0.25
      done
      return 1
    }
    sleep 2
    shot 0-text-mode
    (( $(mic_links) == 0 )) && pass "text mode: the microphone is not open" || fail "text mode: microphone already open"
    TO_VOICE="$(L "Switch to voice" "Passer à la voix")" TO_TEXT="$(L "Switch to typing" "Passer à la saisie")"
    ui_tap --role button --exact "$TO_VOICE" || fail "could not click '$TO_VOICE'"
    wait_mic open 3 && pass "'$TO_VOICE': microphone opened at once (PipeWire capture link)" || fail "'$TO_VOICE': no capture stream"
    grep -q "webview\[panel/voice\]: conversation on" "$OUT/app.log" && pass "voice mode on (app log)" || fail "no 'conversation on' in the log"
    ui_wait_text "$(L "Listening" "J’écoute")" 5 && pass "the panel says it is listening ($(L "Listening" "J’écoute")…)" || fail "no '$(L "Listening" "J’écoute")' in the panel"
    ui_text "$TO_TEXT" && pass "the button now reads '$TO_TEXT'" || fail "button label did not change"
    shot 0-voice-mode-listening
    # timeline of the capture link vs the voice state (half-duplex proof), every 0.3 s
    ( while :; do
        st="$(grep -o 'webview\[panel/voice\]: state [a-z-]*' "$OUT/app.log" | tail -1 | awk '{print $3}')"
        echo "$(date +%s.%N | cut -c1-14) state=$st mic=$(mic_links) out=$(out_links)"
        sleep 0.3
      done ) >"$OUT/links-timeline.log" 2>/dev/null &
    TL_PID=$!
    PIDS+=("$TL_PID")
    turn 1 "$OUT/in-1.wav" "douze|12" "trente|30" --
    shot 1-d-listening-again
    turn 2 "$OUT/in-2.wav" "capitale" "italie" --
    shot 2-d-listening-again
    # The answers came back into the microphone: nothing may be transcribed or sent from them.
    sleep 6
    (( $(count_audit user-message) == 2 )) && pass "echo: no self-triggered turn ($(count_audit user-message) user messages in total)" || fail "echo: $(count_audit user-message) user messages (expected 2)"
    (( $(stt_count) == 2 )) && pass "echo: exactly 2 STT requests for 2 spoken requests" || fail "echo: $(stt_count) STT requests"
    kill "$TL_PID" 2>/dev/null
    SPK_MIC="$(awk '$2=="state=speaking" && $3!="mic=0"' "$OUT/links-timeline.log" | wc -l)"
    SPK_ALL="$(awk '$2=="state=speaking"' "$OUT/links-timeline.log" | wc -l)"
    ARM_MIC="$(awk '$2=="state=armed" && $3!="mic=0"' "$OUT/links-timeline.log" | wc -l)"
    (( SPK_ALL > 0 && SPK_MIC <= 1 )) && pass "half-duplex: microphone closed while the answer plays ($SPK_MIC of $SPK_ALL samples open, transition)" || fail "half-duplex: microphone open in $SPK_MIC of $SPK_ALL 'speaking' samples"
    (( ARM_MIC > 0 )) && pass "listening again after each answer ($ARM_MIC samples with the mic open)" || fail "microphone never reopened"
    LVL="$(grep -o 'state transcribing.*meter since the last state: max [0-9.]*' "$OUT/app.log" | grep -o 'max [0-9.]*' | awk '{print $2}' | sort -n | tail -1)"
    awk -v m="${LVL:-0}" 'BEGIN{exit !(m >= 0.15)}' && pass "the level meter moved with the voice (max $LVL while speaking)" || fail "level meter did not move (max ${LVL:-none})"
    # mute / unmute with the mic button
    ui_tap --role button --exact "$(L "Mute the microphone (stay in voice mode)" "Couper le micro (rester en mode vocal)")" || fail "no mute button"
    wait_mic closed 3 && pass "mute: capture stream closed" || fail "mute: capture still open"
    ui_wait_text "$(L "Microphone muted" "Micro coupé")" 4 && pass "mute: the panel says '$(L "Microphone muted" "Micro coupé")'" || fail "mute: no 'muted' text"
    shot 3-muted
    ui_tap --role button --exact "$(L "Unmute the microphone" "Réactiver le micro")" || fail "no unmute button"
    wait_mic open 3 && pass "unmute: capture stream back" || fail "unmute: no capture stream"
    # leave with the same button
    ui_tap --role button --exact "$TO_TEXT" || fail "could not click '$TO_TEXT'"
    wait_mic closed 2 && pass "leave (button): microphone released within 2 s" || fail "leave (button): capture still open"
    sleep 2.5
    (( $(out_links) == 0 )) && pass "leave: no output stream left" || fail "leave: output stream still open"
    ui_wait_text "$(L "Message to OpenDive" "Message à OpenDive")" 4 && pass "leave: the text box is back" || fail "leave: no text box"
    shot 4-left-text-mode
    # Esc
    ui_tap --role button --exact "$TO_VOICE" || fail "could not re-enter"
    wait_mic open 3 || fail "re-enter: no capture"
    ui_key Escape
    wait_mic closed 2 && pass "leave (Esc): microphone released" || fail "leave (Esc): capture still open"
    # hiding the panel
    ui_tap --role button --exact "$TO_VOICE" || fail "could not re-enter"
    wait_mic open 3 || fail "re-enter: no capture"
    "$BIN" --hide >>"$OUT/toggle.log" 2>&1
    wait_mic closed 3 && pass "leave (panel hidden): microphone released" || fail "leave (hide): capture still open"
    "$BIN" --show >>"$OUT/toggle.log" 2>&1
    sleep 1.5
    shot 5-shown-again
    grep -c "webview\[panel/voice\]: conversation off reason user" "$OUT/app.log" | awk '{exit !($1 >= 3)}' && pass "three ways out logged (button, Esc, hide)" || fail "'conversation off' not logged three times"
    ;;
  settings)
    # Settings → Voix, clicked like a user: "Tester le microphone" while the rig speaks, "Tester la
    # voix" (heard on the virtual speaker), then the trigger "Mains libres" (voice mode starts).
    source "$E2E_ROOT/e2e/lib/ui.sh"
    ui_backend "${E2E_UI_BACKEND:-x11}"
    links() { pw-dump 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/pw_links.py" "$APP_PID"; }
    "$BIN" --settings voice >>"$OUT/toggle.log" 2>&1
    ui_wait_text "$(L "Test microphone" "Tester le microphone")" 20 && pass "Settings → Voice open" || fail "Settings → Voice did not open"
    shot 1-settings-voice
    # a point inside the page to scroll with the wheel: the trigger selector (visible at the top)
    read -r SX SY <<<"$(ui_find --role combobox "$(L "Trigger" "Déclenchement")")" || { SX=960; SY=550; }
    ui_seek "$SX" "$SY" --role button --exact "$(L "Start" "Démarrer")" || fail "no 'Start' (mic test)"
    rig_say_bg "$OUT/in-1.wav"
    # (the result line under the button is not in the accessibility tree: see 2-mic-test.png)
    for _ in $(seq 12); do links | grep -q "^in .*<- ${RIG_ID}_mic" && break; sleep 0.25; done
    links | grep -q "^in .*<- ${RIG_ID}_mic" && pass "mic test: the probe opened the (virtual) microphone" || fail "mic test: no capture stream"
    sleep 7
    shot 2-mic-test
    wait "$RIG_SAY_PID" 2>/dev/null
    ui_seek "$SX" "$SY" --exact "$(L "Play" "Lire")"  || fail "no 'Play' (voice test)"
    sleep 6
    shot 3-voice-test
    grep -q "playback on" "$OUT/app.log" && pass "voice test: the phrase was played on the (virtual) speaker" || fail "voice test: no playback in the log"
    # back to the top of the page
    if [[ "$UI_BACKEND" == wayland ]]; then _ui_act "{\"type\":\"scroll\",\"at\":{\"x\":$SX,\"y\":$SY},\"dx\":0,\"dy\":-20}"
    else xdotool mousemove "$SX" "$SY" click --repeat 20 --delay 30 4; fi
    sleep 1
    if ui_tap --role combobox "$(L "Trigger" "Déclenchement")"; then
      ui_tap --exact "$(L "Hands-free (automatic voice mode)" "Mains libres (mode vocal automatique)")" || fail "no hands-free option"
      for _ in $(seq 20); do links | grep -q "^in .*<- ${RIG_ID}_mic" && break; sleep 0.25; done
      links | grep -q "^in .*<- ${RIG_ID}_mic" && pass "trigger 'Mains libres' chosen in Settings: voice mode on, microphone open" || fail "trigger hands-free: no capture stream"
      grep -q "webview\[panel/voice\]: conversation on" "$OUT/app.log" && pass "conversation on (log)" || fail "no 'conversation on'"
      shot 4-handsfree-chosen
    else
      fail "trigger selector not found"
    fi
    # Settings → Modèles: the realtime voice card explains that the engine does not exist yet
    "$BIN" --settings models >>"$OUT/toggle.log" 2>&1
    ui_wait_text "$(L "Speech to text" "Reconnaissance vocale")" 15 || true
    read -r MX MY <<<"$(ui_find --role heading "$(L "Models" "Modèles")")" || { MX=$SX; MY=$SY; }
    ui_seek "$MX" "$MY" --exact "$(L "Not available yet" "Pas encore disponible")" && pass "Settings → Models: realtime card says it is not available yet (no dead picker)" || fail "no realtime explanation in Settings → Models"
    shot 5-models-realtime
    ;;
  noisy-conv | noisy-tv | task-noise | task-stop | noise-60 | isolation-ui | task-steer | task-controls | human | busy-drop)
    # voice isolation and speech during a running task (e2e/lib/voice-noisy-cases.sh)
    source "$E2E_ROOT/e2e/lib/voice-noisy-cases.sh"
    noisy_case
    ;;
  split)
    # Conversation mode (hands-free trigger): one request spoken in two parts with a pause after
    # "et..." must reach the agent as ONE user message holding both parts (two STT requests).
    for _ in $(seq 40); do grep -q "webview\[panel/voice\]: state armed" "$OUT/app.log" && break; sleep 0.25; done
    sleep 1
    shot 0-armed
    grep -q "webview\[panel/voice\]: state armed" "$OUT/app.log" && pass "split: listening (armed)" || fail "split: never armed"
    rig_say "$OUT/in-1.wav"
    shot 1-b-after-speech
    got=0
    for _ in $(seq 120); do (( $(count_audit user-message) >= 1 )) && { got=1; break; }; sleep 0.25; done
    (( got )) && pass "split: a user message arrived" || fail "split: no user message"
    # long enough for a second (wrong) message to arrive if the parts were not joined
    sleep 5
    NU=$(count_audit user-message)
    (( NU == 1 )) && pass "split: exactly ONE user message for the two parts" || fail "split: $NU user messages (expected 1)"
    U="$(audit user-message | head -1 | cut -f2-)"
    log "split user message: $U"
    why="$(textcheck "$U" "lancer" "firefox|fairfox|fire fox|faire fox" "recherche" "capitale|italie")" && pass "split: the message holds both parts ($U)" || fail "split: a part is missing: $why ($U)"
    (( $(stt_count) == 2 )) && pass "split: two utterances, two STT requests" || fail "split: $(stt_count) STT requests (expected 2)"
    grep -q "notice continuation: Request sounds unfinished" "$OUT/app.log" && pass "split: the first part was held (app log)" || fail "split: no 'held' notice in the app log"
    grep -q "notice continuation: Held request joined" "$OUT/app.log" && pass "split: joined with its continuation (app log)" || fail "split: no 'joined' notice in the app log"
    got=0
    for _ in $(seq 240); do (( $(count_audit assistant-message) >= 1 )) && { got=1; break; }; sleep 0.25; done
    if (( got )); then
      A="$(audit assistant-message | tail -1 | cut -f2-)"
      why="$(textcheck "$A" "rome")" && pass "split: agent answered ($A)" || fail "split: unexpected answer: $why ($A)"
    else
      fail "split: no answer"
    fi
    settle 1.5
    shot 2-c-answered
    for _ in $(seq 160); do
      awk '/webview\[panel\/voice\]: state speaking/{c++} c>=1 && /webview\[panel\/voice\]: state armed/{f=1} END{exit !f}' "$OUT/app.log" && break
      sleep 0.25
    done
    shot 3-listening-again
    ;;
  handsfree)
    ANSWER_HINT[1]="quarante deux|42" ANSWER_HINT[2]="rome"
    # Hands-free starts listening by itself when the panel starts (a click on the mic would stop it).
    for _ in $(seq 40); do grep -q "webview\[panel/voice\]: state armed" "$OUT/app.log" && break; sleep 0.25; done
    sleep 1
    shot 0-armed
    grep -q "webview\[panel/voice\]: state armed" "$OUT/app.log" && pass "hands-free: listening (armed)" || fail "hands-free: never armed"
    turn 1 "$OUT/in-1.wav" "douze|12" "trente|30" --
    turn 2 "$OUT/in-2.wav" "capitale" "italie" --
    shot 3-loop
    awk '/webview\[panel\/voice\]: state speaking/{c++} c>=2 && /webview\[panel\/voice\]: state armed/{f=1} END{exit !f}' "$OUT/app.log" \
      && pass "hands-free: listening again after the second answer" || fail "hands-free: did not return to listening"
    ;;
  *)
    ANSWER_HINT[1]="quarante deux|42" ANSWER_HINT[2]="rome"
    turn 1 "$OUT/in-1.wav" "douze|12" "trente|30" --
    # normal / click: a second tap on the warm app (tap-to-listening latency of a later tap).
    if [[ "$CASE" == normal || "$CASE" == click ]] && (( ${E2E_TURNS:-2} >= 2 )); then
      turn 2 "$OUT/in-2.wav" "capitale" "italie" --
    fi
    if [[ "$CASE" == coldstart && -f "$OUT/stt-1.wav" ]]; then
      S1="$($WAV stats "$OUT/stt-1.wav")"
      P1="$(echo "$S1" | grep -o '"peakDbfs":[-0-9.]*' | cut -d: -f2)"
      awk -v p="$P1" 'BEGIN{exit !(p < -3)}' && pass "coldstart: the full-scale start-up stretch is not in the audio sent to the STT (peak $P1 dBFS)" \
        || fail "coldstart: the audio sent to the STT still holds the full-scale stretch (peak $P1 dBFS)"
    fi
    ;;
esac

rig_record_stop
sleep 0.5
log "app links: $(pw-dump 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/pw_links.py" "$APP_PID" | sort -u | tr '\n' ';')"
voice_log >"$OUT/voice.log"
grep -q "underrun\|overrun" "$OUT/app.log" && fail "playback underruns in the app log ($(grep -c 'underrun\|overrun' "$OUT/app.log"))" || pass "no underrun reported by the app"

[[ "$(type -t noisy_after_record)" == function ]] && noisy_after_record
if [[ "$CASE" != silence && "$CASE" != task-* && "$CASE" != noise-60 && "$CASE" != isolation-ui && "$CASE" != human ]]; then
  SPK="$($WAV stats "$OUT/speaker.wav" 2>&1)"
  log "speaker recording: $SPK"
  # A hole of digital silence (< 1 s) inside the recorded speech = an audible drop-out.
  if [[ "$CASE" == busy-drop ]]; then
    # two answers back to back (the second request arrived while the first answer played): the
    # pause between them is not a drop-out
    log "speaker gaps (two answers back to back): $(echo "$SPK" | grep -o '"zeroGapsAt":"[^"]*"')"
  else
    echo "$SPK" | grep -q '"shortZeroGaps":0' && pass "spoken answer recorded without drop-outs" || fail "drop-outs in the recorded answer: $(echo "$SPK" | grep -o '"zeroGapsAt":"[^"]*"')"
  fi
  # long silences dropped first (Whisper invents text over them); the speech itself is untouched
  $WAV squeeze "$OUT/speaker.wav" "$OUT/speaker-speech.wav" >>"$OUT/in.json" 2>&1
  BACK="$(cd "$E2E_ROOT" && OPENAI_API_KEY="$OAK" "$TSX" e2e/lib/openai-audio.ts stt "$OUT/speaker-speech.wav" whisper-1 fr 2>&1)"
  log "virtual speaker transcribed back: $BACK"
  echo "$BACK" >"$OUT/speaker.txt"
  # second answer: "capitale" rather than "Rome" (Whisper heard the synthetic "Rome" as "Omm" once)
  WANT=("quarante deux|42"); [[ "$CASE" == handsfree || "$CASE" == conversation || "$CASE" == noisy-* || "$CASE" == busy-drop ]] && WANT+=("capitale")
  [[ "$CASE" == settings ]] && WANT=("bonjour|assistant")
  # (a short answer: Whisper heard "La capitale de l'Italie est Rome." as "CAPITALITARIA.ROM" once)
  [[ "$CASE" == split ]] && WANT=("capitale|italie|rome|rom")
  if [[ "$CASE" == settings ]]; then
    # long mostly-silent recording: Whisper invents text after the phrase; only its start matters
    [[ "${BACK,,}" == *"bonjour, je suis votre assistant"* ]] && pass "voice test heard on the speaker (round-trip starts with the test phrase)" || fail "voice test phrase not heard: $BACK"
  else
    # The re-transcription of the speaker recording is the test's own measure and Whisper is not
    # deterministic over it: one retry before calling the answer missing.
    if ! textcheck "$BACK" "${WANT[@]}" >/dev/null; then
      BACK="$(cd "$E2E_ROOT" && OPENAI_API_KEY="$OAK" "$TSX" e2e/lib/openai-audio.ts stt "$OUT/speaker-speech.wav" whisper-1 fr 2>&1)"
      log "virtual speaker transcribed back (retry): $BACK"
      echo "$BACK" >>"$OUT/speaker.txt"
    fi
    why="$(textcheck "$BACK" "${WANT[@]}")" && pass "spoken answer heard on the speaker and round-trips ($BACK)" || fail "spoken answer does not round-trip: $why"
  fi
fi
# The output stream must be released once nothing plays.
sleep 3
LINKS="$(pw-dump 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/pw_links.py" "$APP_PID" | sort -u)"
log "links after the answer: $(echo "$LINKS" | tr '\n' ';')"
echo "$LINKS" | grep -q "alsa_input\|alsa_output" && fail "the app is linked to a REAL device" || pass "the app is linked to rig nodes only"
if [[ "$CASE" != handsfree && "$CASE" != split && "$CASE" != isolation-ui ]]; then # (isolation-ui: the requests it speaks are being answered)
  echo "$LINKS" | grep -q "^out " && fail "output stream still open while idle" || pass "output stream released when idle"
fi
unset OAK
# The spoken language sent to the STT: with the default voice language ("System language") the
# desktop's French, whatever the interface language (English by default).
if [[ -z "${E2E_VOICE_LANGUAGE:-}" && "$DESKTOP_LANG" == fr* ]] && (( $(stt_count) > 0 )); then
  nfr=$(grep "audio/transcriptions" "$OUT/relay.log" 2>/dev/null | grep -c "language=fr " || true)
  nall=$(grep -c "audio/transcriptions" "$OUT/relay.log" 2>/dev/null || true)
  (( nfr == nall )) && pass "every STT request carried language=fr ($nfr of $nall; interface $UI_LANG, desktop $DESKTOP_LANG)" || fail "STT language: $nfr of $nall requests with language=fr ($(grep -o 'language=[^ ]*' "$OUT/relay.log" | sort | uniq -c | tr '\n' ' '))"
fi
if [[ "$CASE" == normal ]]; then
  "$BIN" --settings voice >>"$OUT/toggle.log" 2>&1 # Settings → Voice: the "Spoken language" row
  sleep 4
  shot 9-settings-voice
fi
rig_finish
