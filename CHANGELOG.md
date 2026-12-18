# Changelog

All notable changes to OpenDive are written here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/) (see `docs/RELEASING.md`).

Add new entries under `[Unreleased]`, in the right `###` group (Added, Changed, Deprecated,
Removed, Fixed, Security), one bullet per change, written for the user. `scripts/version.sh bump`
turns `[Unreleased]` into the dated section of the new version. `CHANGELOG.fr.md` carries the same
entries in French: the app shows these notes in Settings > About.

## [Unreleased]

## [0.3.0] - 2026-12-18

### Added

- The agent can read the whole text of a web page or document (`read_page`, with a search for a word or a site), follow a link or press a button by its number (`activate_item`), open an address (`open_url`) and keep notes across pages (`note`). Multi-page searches no longer depend on scrolling screenshots (Linux; not yet on macOS / Windows).
- Progress check: after an action that changed nothing the agent is told so; when the same screens keep coming back with nothing new for 6 steps it must change method, and after 12 it stops by itself and reports what it found and what blocked it. The step limit now ends with the same report.
- The panel header shows "Step N/max · cost · time" while a task runs.
- A log file is always written (`opendive.log` in the app's log folder, 5 MB × 3 rotation), with one line per agent step (action, app, whether the screen changed, duration) and never what you type or what the screen shows. Its path is in Settings → About.
- After pausing because you took the mouse, the agent resumes by itself once you have been idle for 3 seconds (countdown and "Stay paused" in the card; Settings → Safety → "Resume by itself when I stop").
- Voice isolation, on by default: on-device noise suppression (RNNoise) and a near-voice filter, so typing, music, a TV or people farther away than you do not start anything. Settings → Voice → "Voice isolation": five levels from Off to Maximum (default Strict), applied live, with a "Test" meter that shows in colour what is taken for your voice and in grey what is taken for noise; the voice strip of the panel shows the same.
- Voice mode while a task runs: only "stop" / "arrête" / "cancel", "wait" / "attends" / "pause", "resume" / "reprends" and yes / no on a confirmation act on it; anything else heard is shown as ignored. Changing the task with a sentence is an option (Settings → Voice → "While a task runs").

### Fixed

- A task on a web page could loop for minutes (scroll, back to top, find, scroll…) without ever reaching the next page or concluding.
- The slightest mouse movement could pause a task: the agent now waits for a moving hand before acting, ignores brief incidental movements, and retries a click once when its pointer was bumped.
- A tooltip left open over the message box swallowed the click on it, so the next request typed went nowhere.
- GNOME Wayland: the panel could stay unable to take the keyboard after a task when two focus requests crossed.
- Voice mode: a spoken "stop" could not stop a task started by voice (everything said during the task waited until its end, then became a new request), and noise heard during a task could change its course. Spelled-out noise transcripts such as "L.O.U.T.E.S." are no longer taken as requests.
- The microphone capture costs much less CPU (about 1–2 % of a core with the voice isolation, instead of about 9 % before in development builds).

## [0.2.0] - 2026-12-18

### Added

- Versioning: the version is always visible. A small `v0.2.0` label sits next to the OpenDive name in the panel (a `dev` badge on development builds) and opens Settings > About; the sidebar footer, the first onboarding screen and the tray menu show it too. `opendive --version` prints the full build line.
- Settings > About has a proper version block (channel, build date, commit, platform, desktop session, WebKit and Tauri versions, log file), a "Copy information" button that puts a clean report in the clipboard for bug reports, and the release notes of the running version.
- After an update, the panel says once "OpenDive was updated to 0.2.0" with a link to the release notes.
- Conversation mode: "Switch to voice" opens the microphone at once and talks hands-free (listen, transcribe, ask the agent, speak the answer, listen again). Half-duplex by default so the speakers' echo is not taken for a request.
- New conversation: a button (first icon of the panel header), Ctrl+N and `opendive --new` start again from a clean context. A running task is only stopped after you confirm.
- The panel shows in the dock, taskbar and Alt-Tab, can be minimised, and has an "Always on top" option (panel, tray menu and Settings > Safety). The OpenDive logo is used everywhere, and the dock launcher has French action names.
- Model lists per role with a connection test, a warning when a realtime voice model is chosen as the orchestrator, and fallback models that are now really used.
- Applications are found by their French names on a French desktop (Calculatrice, Paramètres, Fichiers), including the translations Ubuntu keeps in gettext catalogues.
- The tray menu follows the interface language, and switches live when it changes in Settings.
- Skills can declare a `hotkey:` that is now registered, and a skill can choose its own fast model.

### Changed

- Taking control with the mouse only pauses the agent during an action that uses the mouse, no longer while the model is thinking. Typing pauses it during typing actions.
- The speech language comes from one setting only (Settings > Voice). The old language hint of the speech-to-text model is migrated once and removed.
- The Settings window opens beside the panel (or in front of it when there is no room) instead of under it.
- The panel's shadow fits inside its window: no more pale rectangle around it on a light background.
- "Default mode" applies at once, not only after a restart. "Allow shell commands" and "Set-of-marks without an accessibility tree" are greyed out with the reason, since they cannot work.
- Spoken-input handling before transcription: no voice in the recording means no request, very quiet voices are boosted, and noise transcripts ("Thank you for watching") are dropped.

### Fixed

- The voice pipeline did nothing visible on some microphones: noise was cut into utterances and sent as requests, and the first take could be saturated by the codec waking up.
- "Hide conversation" did nothing on GNOME, and the panel could stay visible but ignore clicks after being hidden and shown again.
- The agent paused itself about 0.8 s after every message because of the mouse monitor.
- A model that answered with raw JSON (`{"question": ...}`) ended the task without doing anything. It is now turned into a real question.
- Settings > History "Load more" loaded nothing, and exporting or importing settings failed silently.
- Retry resent the answer to a question instead of the task, and the step counter added up the steps of stopped tasks.
- Tray menu: Resume and Stop were greyed out exactly while a task was paused.
- Several English messages in the French interface (loop guard, screen capture, budget cap, "I stopped after N steps"), and "1 étapes".
- The setup wizard no longer accepts a missing API key just because the base URL was changed to a remote address.

## [0.1.0] - 2026-12-17

### Added

- First release: a floating panel to type or speak a request, an agent that sees the screen and acts with mouse and keyboard, a ghost-cursor overlay, and three modes: Act, Guide (annotates, never acts) and Ask (answers, never acts).
- Any model provider for every role (orchestrator, vision, fast, speech-to-text, text-to-speech), cloud or local, with API keys in the system keychain.
- Safety: confirmation of sensitive actions, application allow and deny lists, step limit, budget caps, stop at any time, and automatic pause when you take over the mouse or keyboard.
- Skills (`SKILL.md` folders) with slash commands and hotkeys, history with an audit log, voice input and spoken answers, a system tray menu, command-line flags (`--toggle`, `--show`, `--settings`, `--stop`) and a first-run assistant.
- English and French interface, light and dark themes, no telemetry.
- Linux packages: `.deb` and AppImage.

[Unreleased]: https://github.com/georgesmomo/opendive/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/georgesmomo/opendive/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/georgesmomo/opendive/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/georgesmomo/opendive/releases/tag/v0.1.0
