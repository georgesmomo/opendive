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
# Env: E2E_ISOLATION / E2E_DURING_TASK (seeded settings, see e2e/handlers/voice-real.ts).
MIX="$TSX $E2E_ROOT/e2e/lib/noise-mix.ts mix"

noisy_enter_voice() {
  source "$E2E_ROOT/e2e/lib/ui.sh"
  ui_backend "${E2E_UI_BACKEND:-x11}"
  links() { pw-dump 2>/dev/null | python3 -I "$E2E_ROOT/e2e/lib/pw_links.py" "$APP_PID"; }
  mic_links() { links | grep -c "^in .*<- ${RIG_ID}_mic" || true; }
  sleep 2
  ui_tap --role button --exact "Passer à la voix" || fail "could not click 'Passer à la voix'"
  for _ in $(seq 12); do (( $(mic_links) > 0 )) && break; sleep 0.25; done
  (( $(mic_links) > 0 )) && pass "'Passer à la voix': microphone open" || fail "'Passer à la voix': no capture stream"
  ui_wait_text "J’écoute" 5 && pass "listening (J’écoute…)" || fail "no 'J’écoute'"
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
      $MIX "$OUT/in-1.wav" --bg none --secs 4.2 --channels 2 --speech u-meteo@200@-22 >>"$OUT/in.json"
      # what the room does during the task, one file per sound, played one after the other
      $MIX "$OUT/d-room.wav" --bg room --bg-db -38 --secs 4 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-keys.wav" --bg keyboard --bg-db -22 --secs 4 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-music.wav" --bg music --bg-db -30 --secs 3 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-tv.wav" --bg tv --bg-db -35 --secs 4 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-farstop.wav" --bg quiet --bg-db -60 --secs 2.5 --channels 2 --far-speech tv-stop@200@-36 >>"$OUT/in.json"
      $MIX "$OUT/d-cough.wav" --bg room --bg-db -50 --secs 1.5 --channels 2 >>"$OUT/in.json"
      $MIX "$OUT/d-suite.wav" --bg none --secs 4 --channels 2 --speech u-suite@200@-22 >>"$OUT/in.json"
      $MIX "$OUT/d-arrete.wav" --bg none --secs 1.6 --channels 2 --speech u-arrete@200@-22 >>"$OUT/in.json"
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
        (( $(count_audit user-message) == 1 )) && pass "zero extra user messages (noise, TV, far 'Stop', follow-up ignored)" || fail "$(count_audit user-message) user messages: $(audit user-message | cut -f2- | tr '\n' '|')"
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
    isolation-ui)
      # Settings → Voix → "Isolation de la voix": slider, live meter while the rig talks in a
      # noisy room, level changed live; then the panel strip (voice / noise badge) in voice mode.
      source "$E2E_ROOT/e2e/lib/ui.sh"
      ui_backend "${E2E_UI_BACKEND:-x11}"
      $MIX "$OUT/talk.wav" --bg keyboard --bg-db -26 --secs 9 --channels 2 --speech "$E2E_ROOT/e2e/fixtures/fr-calcul.wav@1500@-22" --speech "$E2E_ROOT/e2e/fixtures/fr-capitale.wav@5000@-22" >>"$OUT/in.json"
      "$BIN" --settings voice >>"$OUT/toggle.log" 2>&1
      ui_wait_text "Isolation de la voix" 20 && pass "Settings → Voix shows 'Isolation de la voix'" || fail "no 'Isolation de la voix' section"
      # the section is below the first one: scroll with the wheel over the page until "Tester" shows
      read -r SX SY <<<"$(ui_find --role combobox "Déclenchement")" || { SX=960; SY=550; }
      if ui_seek "$SX" "$SY" --role button --exact "Tester"; then
        sleep 1
        shot 1-isolation-section
        ui_text "Stricte" && pass "the levels are listed (Stricte…)" || fail "no level labels"
        rig_say_bg "$OUT/talk.wav"
        sleep 3.5
        shot 2-meter-while-talking
        ui_tap --role button --exact "Maximale" && pass "level 'Maximale' chosen while the test runs" || fail "no 'Maximale' button"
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
