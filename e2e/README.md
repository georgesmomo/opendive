# e2e — real-app scenarios

Drive the built desktop app like a user (xdotool in the headless X11 sandbox) against a scripted mock LLM.

```sh
npm run tauri -w @opendive/desktop -- build --debug --no-bundle   # once, and after each code change
scripts/e2e.sh                # all scenarios, pass/fail table, non-zero exit on failure
scripts/e2e.sh 01 voice       # scenarios whose file name contains one of the words
```

Artifacts per scenario in `e2e/out/<name>/`: screenshots, `app.log`, `chat.jsonl` (what the model received and answered),
`audit.txt` (what the app did, from its SQLite audit log), `http.log`, `assertions.txt`.

Layout (reusable, e.g. for another sandbox script or target app):

- `scenarios/NN-name.sh` — one scenario: `source e2e/lib/common.sh`, start the target app, `e2e_start <handler>`, `panel_send "…"`, assert, `e2e_finish`.
  `common.sh` helpers: `mock_start`, `app_start`, `wait_window`, `panel_send`, `wait_audit <kind> <text>`, `chat <cmd>` (see `lib/chat.py`), `shot`, `pass/fail/expect/assert_*`.
- `handlers/*.ts` — the scripted "model" (`Scenario`: `settings` patch, `transcriptionText`, `handler(req) → turn`). Helpers in `lib/util.ts`
  (`call`, `markOf` = mark number of an element in the latest observation, `currentTask`, `bySteps`).
- `lib/mock.ts` — runs the mock server, seeds `settings.json` + `secrets.json` in an isolated profile (`OPENDIVE_SECRETS=file`).
- `fixtures/ptt-request.wav` — speech made with `od-audio --example say` (voice scenario).
- `fixtures/fr-calcul.wav`, `fixtures/fr-capitale.wav` — French requests made once with OpenAI `tts-1` (real-audio voice scenario).

Real audio path (not in `scripts/e2e.sh`: real OpenAI API, the user's PipeWire daemon):
`scripts/e2e-voice-real.sh <normal|quiet|room|silence|handsfree|mono44>` runs `scenarios/13-voice-real-audio.sh`.
`lib/audio-rig.sh` creates a virtual microphone and speaker (pw-loopback nodes, removed on exit, checked
with `wpctl status`) and points only the sandboxed app at them through `$XDG_CONFIG_HOME/alsa/asoundrc`;
`lib/openai-relay.ts` holds the key and keeps the exact audio sent to the STT (`stt-N.wav`); `lib/wav-tool.ts`
shapes test signals and measures recordings (levels, drop-outs); `lib/pw_links.py` lists what the app's
streams are linked to; `lib/text_check.py` checks transcripts (accents ignored, no Hangul/CJK).
`scripts/audio-rig.sh selftest` checks the rig alone.

Environment: `OPENDIVE_BIN` (binary), `E2E_TIMEOUT` (per scenario, default 300 s), `E2E_CALC_CENTER=1` (scenario 1: leave the calculator under the panel).
