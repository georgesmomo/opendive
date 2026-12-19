#!/usr/bin/env bash
# Noisy cases of scenario 13 (voice isolation, speech while a task runs). Sourced by
# e2e/scenarios/13-voice-real-audio.sh after the rig and the app are up; uses its helpers
# (turn, stt_count, count_audit, audit, shot, pass/fail, rig_*). Cases:
#   noisy-conv    "Passer à la voix" in a café (babble 12 dB below the voice + fan): two spoken turns,
#                 exactly 2 STT requests, 2 user messages, French transcripts.
#   noisy-tv      the same with a TV voice (another person) talking all the time, 14 dB below.
#   task-noise    a 30 s task started by voice; during it: room bursts, keyboard typing, music, a TV
#                 voice, a far voice shouting "Stop ! Arrête", a cough-like burst, and the user's own
#                 follow-up sentence. The task must complete: no stop, no pause, no extra user message.
#   task-stop     the same task; the user says "Arrête !" after ~8 s: the task stops (reason voice).
#   noise-60      60 s of noise only (room bursts + keyboard + TV voice + music): no turn, no STT call.
# Lot V3 (0.3.1, fluid conversation):
#   task-steer    a 30 s task started by voice; noise + TV + babble, then the user's SECOND REQUEST
#                 ("Non, cherche plutôt les horaires du musée.") with no keyword: it reaches the task as
#                 a user message, the task switches to it and its final summary (multi-step, `done`)
#                 is spoken (speaker recording transcribed back: "musée").
#   task-controls the strip's two controls during a task: mute (task completes, nothing transcribed
#                 while muted, "Micro coupé"), unmute with the voice shortcut, the final summary of the
#                 multi-step task spoken; then a long answer, the speaker button pressed while it
#                 plays: playback stops at once, the answer stays as text; screenshots of the strip.
#   human         the same near voice at −15…−32 dBFS, short replies, sentences trailing off (32
#                 utterances), spoken answers OFF (seeded): every utterance sent to the STT, zero
#                 rejected as far voice, never a playback stream, text answers in the panel.
#   busy-drop     a second request said while the agent is answering the first (its transcript comes
#                 back once the agent is idle): taken as the next request, never "ignored busy".
# Env: E2E_ISOLATION / E2E_DURING_TASK / E2E_REPLY_ALOUD / E2E_TASK_STEPS / E2E_ANSWER_DELAY_MS
# (seeded settings / mock agent, see e2e/handlers/voice-real.ts; set per case by scenario 13).
MIX="$TSX $E2E_ROOT/e2e/lib/noise-mix.ts mix"

noisy_enter_voice() {
  source "$E2E_ROOT/e2e/lib/ui.sh"
  ui_backend "${E2E_UI_BACKEND:-x11}"
  links() { pw-dump 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/pw_links.py" "$APP_PID"; }
  mic_links() { links | grep -c "^in .*<- ${RIG_ID}_mic" || true; }
  sleep 2
  ui_tap --role button --exact "$(L "Switch to voice" "Passer à la voix")" || fail "could not click the switch-to-voice button"
  for _ in $(seq 12); do (( $(mic_links) > 0 )) && break; sleep 0.25; done
  (( $(mic_links) > 0 )) && pass "'Passer à la voix': microphone open" || fail "'Passer à la voix': no capture stream"
  ui_wait_text "$(L "Listening" "J’écoute")" 5 && pass "listening ($(L "Listening" "J’écoute")…)" || fail "no listening text"
}

# noisy_bg <name> <kind> <dB> <secs> — background noise file, played with rig_say_bg.
noisy_bg() { $MIX "$OUT/bg-$1.wav" --bg "$2" --bg-db "$3" --secs "$4" --channels 2 --seed 5 >>"$OUT/in.json"; }

# The log lines that tell what happened to every utterance (counts only, never text).
noisy_report() {
  log "voice isolation lines: $(grep -c 'voice isolation' "$OUT/app.log") ; ignored: $(grep -c 'webview\[panel/voice\]: ignored' "$OUT/app.log") ; task commands: $(grep -c 'webview\[panel/voice\]: task command' "$OUT/app.log")"
  grep "webview\[panel/voice\]: ignored\|webview\[panel/voice\]: task command\|od-audio: utterance\|voice isolation cost" "$OUT/app.log" | sed 's/^.*\(webview\|od-audio\)/\1/' | tail -40 >"$OUT/isolation.log"
}

noisy_case() {
  case "$CASE" in
    noisy-conv | noisy-tv)
      ANSWER_HINT[1]="quarante deux|42" ANSWER_HINT[2]="rome"
      # E2E_TV_DB: level of the TV voice. -40 ≈ its loud words 12–14 dB under the user's voice (a TV
      # across the room); -36 ≈ only 9–11 dB under it, too close for "Stricte" (see PROGRESS, Lot I).
      if [[ "$CASE" == noisy-tv ]]; then noisy_bg room tv "${E2E_TV_DB:--40}" 120; else noisy_bg room babble -34 120; fi
      $MIX "$OUT/in-1.wav" --bg none --secs 2.6 --channels 2 --speech "$E2E_ROOT/e2e/fixtures/fr-calcul.wav@200@-22" >>"$OUT/in.json"
      $MIX "$OUT/in-2.wav" --bg none --secs 2.8 --channels 2 --speech "$E2E_ROOT/e2e/fixtures/fr-capitale.wav@200@-22" >>"$OUT/in.json"
      noisy_enter_voice
      rig_say_bg "$OUT/bg-room.wav"
      BG_PID=$RIG_SAY_PID
      sleep 6 # the background alone first: nothing may happen
      (( $(stt_count) == 0 )) && pass "6 s of background alone: no STT request" || fail "background alone: $(stt_count) STT requests"
      shot 1-a-noise-only
      turn 1 "$OUT/in-1.wav" "douze|12" "trente|30" --
      turn 2 "$OUT/in-2.wav" "capitale" "italie" --
      sleep 6
      shot 2-after
      kill "$BG_PID" 2>/dev/null
      (( $(count_audit user-message) == 2 )) && pass "exactly 2 user messages in the noise" || fail "$(count_audit user-message) user messages (expected 2)"
      (( $(stt_count) == 2 )) && pass "exactly 2 STT requests (the background never reached the STT)" || fail "$(stt_count) STT requests (expected 2)"
      ;;
    task-noise | task-stop)
      ANSWER_HINT[1]="nuageux|lyon"
      # E2E_TASK_REQUEST / E2E_TASK_STOP: other recordings (a WAV path) for the request and the spoken
      # stop, e.g. Russian or Japanese ones with E2E_VOICE_LANGUAGE=ru|ja (non-Latin command words)
      $MIX "$OUT/in-1.wav" --bg none --secs 4.2 --channels 2 --speech "${E2E_TASK_REQUEST:-u-meteo}@200@-22" >>"$OUT/in.json"
      # what the room does during the task, one file per sound, played one after the other
      $MIX "$OUT/d-room.wav" --bg room --bg-db -38 --secs 4 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-keys.wav" --bg keyboard --bg-db -22 --secs 4 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-music.wav" --bg music --bg-db -30 --secs 3 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-tv.wav" --bg tv --bg-db -35 --secs 4 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-farstop.wav" --bg quiet --bg-db -60 --secs 2.5 --channels 2 --far-speech tv-stop@200@-36 >>"$OUT/in.json"
      $MIX "$OUT/d-cough.wav" --bg room --bg-db -50 --secs 1.5 --channels 2 >>"$OUT/in.json"
      # 0.3.1: the user's own follow-up sentence now steers the task (case task-steer); here a café
      # takes its place: three far voices at once, 12 dB under the user's voice.
      $MIX "$OUT/d-suite.wav" --bg babble --bg-db -34 --secs 4 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-arrete.wav" --bg none --secs 2.4 --channels 2 --speech "${E2E_TASK_STOP:-u-arrete}@200@-22" >>"$OUT/in.json"
      noisy_enter_voice
      local before_users t0 i
      before_users=$(count_audit user-message)
      rig_say "$OUT/in-1.wav"
      for i in $(seq 60); do (( $(count_audit user-message) > before_users )) && break; sleep 0.25; done
      (( $(count_audit user-message) == 1 )) && pass "the spoken request started the task" || { fail "no task started"; return; }
      log "request: $(audit user-message | tail -1 | cut -f2-)"
      for i in $(seq 40); do (( $(count_audit tool-call) >= 1 )) && break; sleep 0.25; done
      t0=$SECONDS
      shot 1-task-running
      if [[ "$CASE" == task-stop ]]; then
        sleep 5
        rig_say "$OUT/d-arrete.wav"
        for i in $(seq 40); do (( $(count_audit stop) >= 1 )) && break; sleep 0.25; done
        shot 2-after-arrete
        (( $(count_audit stop) >= 1 )) && pass "spoken 'Arrête !' stopped the task ($(audit stop | tail -1 | cut -f2-))" || fail "the task was not stopped by 'Arrête !'"
        audit stop | grep -q "voice" && pass "stop reason: voice" || fail "stop reason is not voice: $(audit stop | tail -1)"
        (( $(count_audit done) == 0 )) && pass "the task did not run to its end" || fail "the task completed anyway"
        (( $(count_audit user-message) == 1 )) && pass "the command is not a user message" || fail "$(count_audit user-message) user messages"
        grep -q "webview\[panel/voice\]: task command stop" "$OUT/app.log" && pass "log: task command stop" || fail "no 'task command stop' in the log"
      else
        local f
        for f in d-room d-keys d-music d-tv d-farstop d-cough d-suite d-keys d-room; do
          rig_say "$OUT/$f.wav"
          [[ "$f" == d-suite ]] && shot 2-after-follow-up
          sleep 0.4
        done
        log "noise played for $((SECONDS - t0)) s while the task ran"
        for i in $(seq 160); do (( $(count_audit done) >= 1 )) && break; (( $(count_audit stop) >= 1 )) && break; sleep 0.25; done
        shot 3-task-done
        log "task lasted $((SECONDS - t0)) s; tool calls: $(count_audit tool-call)"
        (( $(count_audit done) == 1 )) && pass "the task completed despite the noise ($(count_audit tool-call) steps)" || fail "the task did not complete (done=$(count_audit done))"
        (( $(count_audit stop) == 0 )) && pass "zero stops" || fail "the task was stopped: $(audit stop | tail -1)"
        (( $(count_audit user-message) == 1 )) && pass "zero extra user messages (noise, keyboard, music, TV, babble, far 'Stop' ignored)" || fail "$(count_audit user-message) user messages: $(audit user-message | cut -f2- | tr '\n' '|')"
        audit takeover | grep -q . && fail "the task was paused (takeover)" || pass "never paused"
        grep -q "webview\[panel/voice\]: ignored" "$OUT/app.log" && pass "ignored utterances are logged ($(grep -c 'webview\[panel/voice\]: ignored' "$OUT/app.log"))" || log "no utterance reached the ignore rule (all filtered natively)"
        log "STT requests during the task: $(( $(stt_count) - 1 ))"
      fi
      # the final answer is spoken: wait until the app listens again (output stream then closes)
      for i in $(seq 120); do
        awk '/webview\[panel\/voice\]: state speaking/{s=1} s && /webview\[panel\/voice\]: state (armed|idle)/{f=1} END{exit !f}' "$OUT/app.log" && break
        sleep 0.25
      done
      ;;
    task-steer)
      # The fluid conversation (Lot V3): a second request said during a running task, no keyword.
      $MIX "$OUT/in-1.wav" --bg none --secs 4.2 --channels 2 --speech u-meteo@200@-22 >>"$OUT/in.json"
      $MIX "$OUT/d-room.wav" --bg room --bg-db -38 --secs 3 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-tv.wav" --bg tv --bg-db -40 --secs 4 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-babble.wav" --bg babble --bg-db -34 --secs 3 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-keys.wav" --bg keyboard --bg-db -22 --secs 3 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-plutot.wav" --bg quiet --bg-db -60 --secs 4.5 --channels 2 --speech u-plutot@300@-22 >>"$OUT/in.json"
      noisy_enter_voice
      local i U
      rig_say "$OUT/in-1.wav"
      for i in $(seq 60); do (( $(count_audit user-message) >= 1 )) && break; sleep 0.25; done
      (( $(count_audit user-message) == 1 )) && pass "the spoken request started the task" || { fail "no task started"; return; }
      for i in $(seq 40); do (( $(count_audit tool-call) >= 1 )) && break; sleep 0.25; done
      shot 1-task-running
      ui_text "$(L "Talk any time" "Parlez quand vous voulez")" && pass "strip while the task runs: '$(L "Talk any time" "Parlez quand vous voulez")…' (no « say stop »)" || fail "strip: no 'talk any time' text while the task runs"
      ui_text "$(L "say “stop”" "dites « arrête »")" && fail "the old « say stop » wording is still shown" || pass "no « say stop » wording"
      for f in d-room d-tv d-babble d-keys; do rig_say "$OUT/$f.wav"; sleep 0.3; done
      (( $(count_audit user-message) == 1 )) && pass "noise, TV, babble, typing during the task: no message" || fail "noise became a message: $(audit user-message | cut -f2- | tr '\n' '|')"
      local stt_before; stt_before=$(stt_count)
      rig_say "$OUT/d-plutot.wav"
      for i in $(seq 60); do (( $(count_audit user-message) >= 2 )) && break; sleep 0.25; done
      if (( $(count_audit user-message) >= 2 )); then
        U="$(audit user-message | tail -1 | cut -f2-)"
        pass "second request taken into account without any keyword ($U)"
        textcheck "$U" "musee" >/dev/null && pass "the second request is the user's sentence (musée)" || fail "unexpected second message: $U"
      else
        fail "the second request said during the task was not taken (user messages: $(count_audit user-message))"
      fi
      grep -q "webview\[panel/voice\]: task command steer" "$OUT/app.log" && pass "log: task command steer" || fail "no 'task command steer' in the log"
      settle 0.6
      shot 2-after-second-request
      (( $(stt_count) - stt_before == 1 )) && pass "one STT request for the second request" || log "STT requests for the second request: $(( $(stt_count) - stt_before ))"
      for i in $(seq 160); do (( $(count_audit done) >= 1 )) && break; (( $(count_audit stop) >= 1 )) && break; sleep 0.25; done
      (( $(count_audit done) == 1 )) && pass "the task switched to the new request and finished ($(count_audit tool-call) steps)" || fail "the task did not finish (done=$(count_audit done))"
      (( $(count_audit stop) == 0 )) && pass "never stopped" || fail "the task was stopped"
      audit done | tail -1 | grep -qi "mus" && pass "the final summary answers the second request ($(audit done | tail -1 | cut -f2- | cut -c1-80))" || fail "final summary: $(audit done | tail -1 | cut -f2-)"
      # the final summary of the multi-step task is spoken
      for i in $(seq 120); do grep -q "webview\[panel/voice\]: state speaking" "$OUT/app.log" && break; sleep 0.25; done
      grep -q "webview\[panel/voice\]: state speaking" "$OUT/app.log" && pass "the final summary of the multi-step task is spoken (state speaking)" || fail "the final summary was not spoken"
      for i in $(seq 120); do
        awk '/webview\[panel\/voice\]: state speaking/{s=1} s && /webview\[panel\/voice\]: state (armed|idle)/{f=1} END{exit !f}' "$OUT/app.log" && break
        sleep 0.25
      done
      shot 3-task-done
      ;;
    task-controls)
      # The strip's two controls (Lot V3): mute during a task, unmute by the shortcut, the speaker button.
      $MIX "$OUT/in-1.wav" --bg none --secs 4.2 --channels 2 --speech u-meteo@200@-22 >>"$OUT/in.json"
      $MIX "$OUT/d-arrete.wav" --bg none --secs 1.6 --channels 2 --speech u-arrete@200@-22 >>"$OUT/in.json"
      $MIX "$OUT/d-suite.wav" --bg none --secs 4 --channels 2 --speech u-suite@200@-22 >>"$OUT/in.json"
      noisy_enter_voice
      out_links() { links | grep -c "^out " || true; }
      wait_mic() { local i; for i in $(seq $(( ${2:-4} * 4 ))); do [[ "$1" == open && $(mic_links) -gt 0 ]] && return 0; [[ "$1" == closed && $(mic_links) -eq 0 ]] && return 0; sleep 0.25; done; return 1; }
      local i
      rig_say "$OUT/in-1.wav"
      for i in $(seq 60); do (( $(count_audit user-message) >= 1 )) && break; sleep 0.25; done
      (( $(count_audit user-message) == 1 )) && pass "the spoken request started the task" || { fail "no task started"; return; }
      for i in $(seq 40); do (( $(count_audit tool-call) >= 1 )) && break; sleep 0.25; done
      ui_tap --role button --exact "$(L "Mute the microphone (stay in voice mode)" "Couper le micro (rester en mode vocal)")" && pass "mute button reachable by name during the task" || fail "no mute button"
      wait_mic closed 3 && pass "mute: capture stream closed" || fail "mute: capture still open"
      ui_wait_text "$(L "Microphone muted" "Micro coupé")" 4 && pass "the strip says '$(L "Microphone muted" "Micro coupé")'" || fail "no 'muted' text"
      shot 1-muted-during-task
      local stt0; stt0=$(stt_count)
      rig_say "$OUT/d-arrete.wav"; rig_say "$OUT/d-suite.wav"
      sleep 1.5
      (( $(stt_count) == stt0 )) && pass "nothing transcribed while muted ('Arrête !' and a sentence played)" || fail "$(( $(stt_count) - stt0 )) STT requests while muted"
      (( $(count_audit stop) == 0 )) && pass "muting never stops the task" || fail "the task was stopped while muted"
      grep -q '"micMuted": *true' "$XDG_DATA_HOME/dev.opendive.app/settings.json" && pass "mute saved in the settings" || fail "mute not saved"
      for i in $(seq 160); do (( $(count_audit done) >= 1 )) && break; sleep 0.25; done
      (( $(count_audit done) == 1 )) && pass "the task completed while muted ($(count_audit tool-call) steps)" || fail "the task did not complete (done=$(count_audit done))"
      for i in $(seq 60); do grep -q "webview\[panel/voice\]: state speaking" "$OUT/app.log" && break; sleep 0.25; done
      grep -q "webview\[panel/voice\]: state speaking" "$OUT/app.log" && pass "the final summary of the multi-step task is spoken (muted mic, answers still aloud)" || fail "final summary not spoken"
      for i in $(seq 120); do
        awk '/webview\[panel\/voice\]: state speaking/{s=1} s && /webview\[panel\/voice\]: state (armed|idle)/{f=1} END{exit !f}' "$OUT/app.log" && break
        sleep 0.25
      done
      "$BIN" --shortcut voiceToggle >>"$OUT/toggle.log" 2>&1
      wait_mic open 4 && pass "unmute with the voice shortcut: capture stream back" || fail "voice shortcut did not unmute"
      ui_wait_text "$(L "Listening" "J’écoute")" 4 && pass "the strip listens again" || fail "no listening text after unmute"
      shot 2-unmuted
      # a long answer, then the speaker button while it plays
      local users; users=$(count_audit user-message)
      rig_say "$OUT/d-suite.wav"
      for i in $(seq 60); do (( $(count_audit user-message) > users )) && break; sleep 0.25; done
      (( $(count_audit user-message) > users )) && pass "after unmute a request is heard again" || fail "no request after unmute"
      for i in $(seq 80); do (( $(out_links) > 0 )) && break; sleep 0.2; done
      sleep 1.2
      shot 3-strip-speaking-two-controls
      (( $(out_links) > 0 )) && pass "the long answer is playing (output stream)" || fail "no output stream for the long answer"
      ui_tap --role button --exact "$(L "Turn spoken answers off (answer in text)" "Couper les réponses parlées (répondre par écrit)")" && pass "speaker button reachable by name" || fail "no speaker button"
      local stopped=0
      for i in $(seq 8); do (( $(out_links) == 0 )) && { stopped=1; break; }; sleep 0.25; done
      (( stopped )) && pass "spoken answers off while it speaks: playback stopped within $(( i * 250 )) ms" || fail "playback still running after the speaker button"
      grep -q '"replyAloud": *false' "$XDG_DATA_HOME/dev.opendive.app/settings.json" && pass "spoken answers off saved in the settings" || fail "replyAloud not saved"
      audit assistant-message | tail -1 | grep -q "mairie" && pass "the long answer stays as text in the panel (it was cut aloud after < 2 s of a ≈ 15 s answer)" || fail "no text answer: $(audit assistant-message | tail -1 | cut -c1-80)"
      ui_wait_text "$(L "Turn spoken answers on" "Réactiver les réponses parlées")" 3 && pass "the speaker button now offers '$(L "Turn spoken answers on" "Réactiver les réponses parlées")'" || fail "speaker button state not updated"
      settle 1
      shot 4-replies-off
      ;;
    human)
      # The same near voice at −15…−32 dBFS, short replies, sentences trailing off: 32 takes, spoken
      # answers off (seeded): every take sent to the STT, none rejected, never a playback stream.
      local takes=(
        "u-meteo -15" "u-calcul -28" "u-oui -22" "u-capitale -32 14" "u-non -18" "u-suite -30" "u-vasy -25" "u-paris -31"
        "u-stop -16" "u-mail -27 14" "u-arrete -21" "u-plutot -32" "u-attends -24" "u-reprends -29" "u-oui -15" "u-calcul -31 14"
        "u-capitale -22" "u-non -28" "u-suite -18" "u-vasy -30" "u-paris -25" "u-stop -31" "u-mail -16" "u-arrete -27"
        "u-plutot -21 14" "u-attends -32" "u-reprends -24" "u-oui -29" "u-meteo -32" "u-non -15" "u-vasy -22" "u-paris -28"
      )
      local k=0 x fx db fd
      for x in "${takes[@]}"; do
        read -r fx db fd <<<"$x"
        k=$((k + 1))
        $MIX "$OUT/h-$k.wav" --bg quiet --bg-db -55 --secs 4.6 --channels 2 --speech "$fx@300@$db${fd:+@$fd}" >>"$OUT/in.json"
      done
      noisy_enter_voice
      out_links() { links | grep -c "^out " || true; }
      ( while :; do echo "$(out_links)"; sleep 0.5; done ) >"$OUT/out-links.log" 2>/dev/null &
      local OL_PID=$!
      PIDS+=("$OL_PID")
      local i
      for i in $(seq "$k"); do rig_say "$OUT/h-$i.wav"; sleep 0.8; done
      for i in $(seq 40); do (( $(stt_count) >= k )) && break; sleep 0.5; done
      sleep 3
      kill "$OL_PID" 2>/dev/null
      local sent far
      sent=$(grep -c "webview\[panel/voice\]: utterance vad: .*sent to STT" "$OUT/app.log" || true)
      far=$(grep -c "webview\[panel/voice\]: ignored far-voice" "$OUT/app.log" || true)
      log "human variation: $k takes, $sent sent to the STT, $far rejected as far voice, $(stt_count) STT requests"
      grep "webview\[panel/voice\]: ignored far-voice" "$OUT/app.log" | sed 's/^.*ignored/ignored/' | head -10
      (( far == 0 )) && pass "human variation: zero take of the near voice rejected ($k takes, −15…−32 dBFS, short replies, trailing off)" || fail "human variation: $far of $k takes rejected as far voice"
      # (the webview log lines can be lost under load: the relay's count of STT requests is the reference)
      (( $(stt_count) >= k )) && pass "human variation: every take reached the STT ($(stt_count) requests for $k takes; $sent 'sent to STT' log lines)" || fail "human variation: $(stt_count) STT requests for $k takes"
      grep -q "webview\[panel/voice\]: notice adapted" "$OUT/app.log" && log "soft takes accepted by the doubt zone: $(grep -c 'notice adapted' "$OUT/app.log")"
      # 'Stop.' / 'Arrête !' are commands; 'Oui.' / 'Non.' said while the previous request still runs
      # are not instructions ("unclear"): logged, not counted as rejections of the voice
      log "user messages: $(count_audit user-message); unclear: $(grep -c 'ignored unclear' "$OUT/app.log"); task commands: $(grep -c 'task command' "$OUT/app.log")"
      (( $(count_audit user-message) >= k - 8 )) && pass "the requests reached the agent ($(count_audit user-message) user messages)" || fail "only $(count_audit user-message) user messages"
      (( $(count_audit assistant-message) >= 10 )) && pass "text answers shown ($(count_audit assistant-message))" || fail "few text answers: $(count_audit assistant-message)"
      sort -n "$OUT/out-links.log" | tail -1 | awk '{exit !($1 == 0)}' && pass "spoken answers off: never a playback stream" || fail "a playback stream was opened with spoken answers off"
      grep -q "webview\[panel/voice\]: state speaking" "$OUT/app.log" && fail "the app spoke with spoken answers off" || pass "never in the speaking state"
      shot 1-text-answers
      ;;
    busy-drop)
      # The log of 18/12 22:07:56: a sentence heard while the agent answered, transcribed once it was
      # idle, was thrown away as "busy". It is now the next request.
      ANSWER_HINT[1]="quarante deux|42" ANSWER_HINT[2]="rome"
      $MIX "$OUT/in-1.wav" --bg none --secs 2.6 --channels 2 --speech "$E2E_ROOT/e2e/fixtures/fr-calcul.wav@200@-22" >>"$OUT/in.json"
      $MIX "$OUT/in-2.wav" --bg none --secs 2.8 --channels 2 --speech "$E2E_ROOT/e2e/fixtures/fr-capitale.wav@200@-22" >>"$OUT/in.json"
      noisy_enter_voice
      local i
      rig_say "$OUT/in-1.wav"
      for i in $(seq 60); do (( $(count_audit user-message) >= 1 )) && break; sleep 0.1; done
      rig_say "$OUT/in-2.wav"
      for i in $(seq 120); do (( $(count_audit user-message) >= 2 )) && break; sleep 0.25; done
      (( $(count_audit user-message) == 2 )) && pass "the sentence said while the agent answered is the next request" || fail "$(count_audit user-message) user messages (expected 2)"
      grep -q "webview\[panel/voice\]: ignored busy" "$OUT/app.log" && fail "a sentence was ignored as busy" || pass "never 'ignored busy'"
      grep "webview\[panel/voice\]: transcript received\|task done\|state speaking\|task command" "$OUT/app.log" | sed 's/^.*\(webview\|task done\)/\1/' | head -8 >"$OUT/order.log"
      log "order: $(tr '\n' '|' <"$OUT/order.log")"
      audit user-message | tail -1 | grep -qi "capitale" && pass "second request: $(audit user-message | tail -1 | cut -f2-)" || fail "second message: $(audit user-message | tail -1 | cut -f2-)"
      for i in $(seq 160); do (( $(count_audit assistant-message) >= 2 )) && break; sleep 0.25; done
      for i in $(seq 160); do
        awk '/webview\[panel\/voice\]: state speaking/{c++} c>=2 && /webview\[panel\/voice\]: state (armed|idle)/{f=1} END{exit !f}' "$OUT/app.log" && break
        sleep 0.25
      done
      shot 1-both-answered
      ;;
    isolation-ui)
      # Settings → Voix → "Isolation de la voix": slider, live meter while the rig talks in a
      # noisy room, level changed live; then the panel strip (voice / noise badge) in voice mode.
      source "$E2E_ROOT/e2e/lib/ui.sh"
      ui_backend "${E2E_UI_BACKEND:-x11}"
      $MIX "$OUT/talk.wav" --bg keyboard --bg-db -26 --secs 9 --channels 2 --speech "$E2E_ROOT/e2e/fixtures/fr-calcul.wav@1500@-22" --speech "$E2E_ROOT/e2e/fixtures/fr-capitale.wav@5000@-22" >>"$OUT/in.json"
      "$BIN" --settings voice >>"$OUT/toggle.log" 2>&1
      ui_wait_text "$(L "Voice isolation" "Isolation de la voix")" 20 && pass "Settings → Voice shows the voice isolation section" || fail "no voice isolation section"
      # the section is below the first one: scroll with the wheel over the page until "Test" shows
      read -r SX SY <<<"$(ui_find --role combobox "$(L "Trigger" "Déclenchement")")" || { SX=960; SY=550; }
      if ui_seek "$SX" "$SY" --role button --exact "$(L "Test" "Tester")"; then
        sleep 1
        shot 1-isolation-section
        ui_text "$(L "Strict" "Stricte")" && pass "the levels are listed ($(L "Strict" "Stricte")…)" || fail "no level labels"
        rig_say_bg "$OUT/talk.wav"
        sleep 3.5
        shot 2-meter-while-talking
        ui_tap --role button --exact "$(L "Maximum" "Maximale")" && pass "level max chosen while the test runs" || fail "no max level button"
        sleep 2.5
        shot 3-meter-max
        wait "$RIG_SAY_PID" 2>/dev/null
        grep -q "voice isolation set to max" "$OUT/app.log" && pass "applied live (log: voice isolation set to max)" || fail "level change not applied live"
      else
        fail "no 'Tester' button in the isolation section"
      fi
      grep -q "\"isolation\": *\"max\"" "$XDG_DATA_HOME/dev.opendive.app/settings.json" && pass "saved in the settings" || fail "isolation not saved"
      # the panel's voice strip while the user talks over typing: colour = voice, grey = noise
      noisy_enter_voice
      rig_say_bg "$OUT/talk.wav"
      sleep 2.4
      shot 4-panel-strip-voice
      sleep 2
      shot 5-panel-strip-later
      wait "$RIG_SAY_PID" 2>/dev/null
      grep -q "isolation max: [1-9][0-9]* of" "$OUT/app.log" && pass "the panel meter got voice periods from the isolation" || fail "no isolation meter data in the panel"
      ;;
    noise-60)
      $MIX "$OUT/bg-60.wav" --bg room --bg-db -40 --secs 20 --channels 2 --seed 2 >>"$OUT/in.json"
      $MIX "$OUT/bg-60b.wav" --bg keyboard --bg-db -24 --secs 10 --channels 2 --seed 3 >>"$OUT/in.json"
      $MIX "$OUT/bg-60c.wav" --bg tv --bg-db "${E2E_TV_DB:--40}" --secs 20 --channels 2 --seed 4 >>"$OUT/in.json"
      $MIX "$OUT/bg-60d.wav" --bg music --bg-db -32 --secs 10 --channels 2 --seed 6 >>"$OUT/in.json"
      noisy_enter_voice
      local f
      for f in bg-60 bg-60b bg-60c bg-60d; do rig_say "$OUT/$f.wav"; done
      sleep 2
      shot 1-after-60s
      (( $(stt_count) == 0 )) && pass "60 s of noise: no STT request" || fail "60 s of noise: $(stt_count) STT requests"
      (( $(count_audit user-message) == 0 )) && pass "60 s of noise: no turn, no task" || fail "60 s of noise: $(count_audit user-message) user messages"
      grep -q "webview\[panel/voice\]: error" "$OUT/app.log" && fail "a voice error was shown for noise" || pass "no error shown for noise"
      ;;
  esac
  noisy_report
}

# After the speaker recording stopped (scenario 13): the final summary of the multi-step task was
# really played — the recording transcribed back holds its words.
noisy_after_record() {
  local want=""
  case "$CASE" in
    task-steer) want="musee" ;;
    task-controls) want="nuageux|lyon|quinze" ;;
    *) return 0 ;;
  esac
  $WAV squeeze "$OUT/speaker.wav" "$OUT/speaker-speech.wav" >>"$OUT/in.json" 2>&1
  local back
  back="$(cd "$E2E_ROOT" && OPENAI_API_KEY="$OAK" "$TSX" e2e/lib/openai-audio.ts stt "$OUT/speaker-speech.wav" whisper-1 fr 2>&1)"
  echo "$back" >"$OUT/speaker.txt"
  log "virtual speaker transcribed back: $back"
  textcheck "$back" "$want" >/dev/null && pass "the final summary is heard on the speaker ($want)" || fail "final summary not heard on the speaker: $back"
}
