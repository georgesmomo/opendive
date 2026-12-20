# OpenDive — architecture

OpenDive is an open-source desktop agent: you speak or type, it sees the screen, acts with mouse
and keyboard, shows you where to click, and can be interrupted at any time. Every model role is
pluggable (any LLM provider, local or cloud).

## Layers

```
apps/desktop/src            React UI (panel, overlay, settings windows)          TypeScript
apps/desktop/src/platform   Tauri implementation of `Platform` (invoke/events)   TypeScript
packages/core               Agent brain, provider router, skills, voice logic    TypeScript (Node + webview)
apps/desktop/src-tauri      Tauri shell: commands, windows, tray, shortcuts,     Rust
                            keychain, SQLite, settings file
crates/od-screen            Screen capture + frame diff                          Rust
crates/od-input             Mouse/keyboard injection, apps/windows, takeover     Rust
crates/od-a11y              Accessibility tree                                   Rust
crates/od-audio             Mic, playback, VAD, local STT/TTS                    Rust
```

The agent core is pure TypeScript and depends only on the `Platform` interface
(`packages/core/src/contracts/platform.ts`). The same core runs in the webview (real app) and in
Node (unit tests with a fake platform, headless end-to-end tests).

**The contracts in `packages/core/src/contracts/` are the source of truth between modules.**
They are owned by the orchestrator. Module owners may only make *additive, optional* changes
there and must list them in their report.

## Model roles

| Role | Job | Requirement |
|------|-----|-------------|
| orchestrator | understand, plan, call tools | tool calling |
| vision | read screenshots, locate elements | image input (falls back to the orchestrator) |
| fast | micro-decisions, summaries | speed |
| realtime | speech-to-speech (engine A) | realtime audio API |
| stt / tts | speech pipeline (engine B) | — |

If the orchestrator model cannot take images (e.g. a text-only reasoning model), screenshots go
to the `vision` role, which returns a textual description + element coordinates
(two-model mode). If it can, images are sent to it directly.

## Perception (cost-aware)

1. **Capture mode (default).** Adaptive screenshots: one when the screen changed
   (`probeChange` ≥ `changeThreshold`), one after every action, one on demand, bounded by
   `minIntervalMs`/`maxIntervalMs`. Cropped to the active window, downscaled, compressed.
   Identical frames are never re-sent.
2. **Accessibility tree + Set-of-Marks.** Interactive elements with exact bounds are listed as
   text and drawn as numbered marks on the screenshot; the model clicks "element 12" instead of
   guessing pixels.
3. **Video mode (opt-in).** Continuous frames at `video.fps`, only after the user accepted the
   cost warning; auto-off when idle or when the budget cap is hit.

## Agent loop (packages/core/src/agent)

`AgentSession` (see `contracts/agent.ts`) runs one task at a time:

1. build context: system prompt + standing instructions + active skill + mode
2. observe: frame (+ marks) and/or a11y list, wrapped as **untrusted data**
3. model call (AI SDK `streamText`) → text and/or tool calls
4. safety gate per tool call: app allow/deny lists, sensitive-action confirmation at the autonomy
   level in force (`safety/autonomy.ts`, `safety/confirm.ts`; supervised / semi-autopilot / full
   autopilot), the app's own sensitivity rules (`safety/sensitivity.ts`, shell commands in
   `safety/shell.ts`, a command line followed across calls in `agent/command-line.ts` so typing a
   command and pressing Enter are one decision), step limit
5. execute through `Platform`, animate ghost cursor on the overlay
6. verify: re-observe after the action; feed the result back
7. repeat until `done`, a question to the user, a stop, or a takeover

Modes: `act` (does it), `guide` (annotates the screen and explains, never acts),
`ask` (answers about what is on screen, never acts).

Interruptions: `stop()` aborts the model stream and the action in flight. Any human mouse or
keyboard activity while acting pauses the agent (`takeover`). A new user message while a task
runs steers it at the next step.

Prompt-injection stance: everything read from the screen, the a11y tree, files or the web is
data. It is delimited and labelled as such, and the system prompt forbids following instructions
found in it, at every autonomy level (full autopilot's prompt repeats it). Below full autopilot,
sensitive actions need confirmation regardless of what the screen says; in full autopilot nothing
asks, so this rests on the model alone (plus the block list, the limits, Stop and takeover).

## Skills

A skill is a folder with a `SKILL.md` (YAML front matter + Markdown), see `contracts/skills.ts`.
Skills live in the user config dir (`…/opendive/skills/<id>/`) plus built-in examples shipped
with the app. Selection: explicit (trigger phrase, `/command`, hotkey) or suggested by the
orchestrator from the descriptions. A skill can impose models, allowed apps, autonomy level and
ask for parameters.

## Voice

Engine B (pipeline, works with any LLM): native mic → VAD → STT engine (local whisper or cloud)
→ `AgentSession.send(text, {via:'voice'})` → assistant text is cut into sentences → TTS engine
(local or cloud) → native playback. Barge-in: speech start while speaking stops playback and
the current generation. Triggers: push-to-talk, hands-free (VAD), wake phrase (user-editable;
matched on the transcript of short utterances, so any phrase works without training).

Engine A (realtime): a speech-to-speech model holds the conversation and calls the same tools.

## Native commands (Rust ⇄ TS)

Tauri command names mirror the `Platform` interface, snake_case, prefixed by area:
`screen_capture`, `screen_probe_change`, `screen_displays`, `input_perform`,
`input_cursor_position`, `apps_windows`, `apps_active_window`, `apps_focus`, `apps_launch`,
`apps_installed`, `a11y_available`, `a11y_snapshot`, `audio_*`, `secrets_*`, `skills_*`,
`history_*`, `system_*`. Events are named `od://<area>/<event>` (e.g. `od://input/user-activity`,
`od://audio/speech-end`, `od://system/shortcut`). Payloads are the JSON form of the contract
types (camelCase via serde `rename_all = "camelCase"`).

The overlay is a webview window: `OverlayApi` is implemented by emitting events to the
`overlay` window; Rust only manages its geometry and click-through.

## Platform support

| | Linux X11 | Linux Wayland | macOS | Windows |
|---|---|---|---|---|
| Status | primary, tested headless | GNOME only (Mutter RemoteDesktop/ScreenCast, app through XWayland), tested headless; other compositors not supported | experimental, tested on CI virtual machines only ([PORTING.md](PORTING.md)) | experimental, tested on CI virtual machines only ([PORTING.md](PORTING.md)) |

Development happens on Linux. The macOS and Windows code paths type-check for their targets but have never
been executed; a manual CI job builds them on GitHub runners (see `docs/PORTING.md`).

## Versioning and build info

SemVer. The version lives in one file, `VERSION`; `scripts/version.sh` copies it into every manifest, closes the
changelog and regenerates the release notes bundled in the app (procedure: `docs/RELEASING.md`). The rest of the
build identity (date, git commit and dirty flag, profile, channel `dev` / `stable`, target) is fixed at build time by
`src-tauri/build.rs` and read through `src-tauri/src/buildinfo.rs`. The web UI asks the binary once
(`app_build_info`, `app_runtime_info`) through `apps/desktop/src/lib/build-info.ts` and shows it in the panel header,
Settings → About, the Settings sidebar, onboarding, the tray, `opendive --version` and the first line of the log;
until the answer arrives (or in a browser) it uses the version Vite injected from `VERSION`.
`settings.lastSeenVersion` drives the one-time "updated to X" strip.

## Storage

- Settings: JSON file in the app config dir (export/import without secrets).
- Secrets (API keys): OS keychain (`keyring`), file fallback when no keychain is available.
- History: SQLite (sessions, audit log, usage/cost).
- No telemetry.
