# Changelog

All notable changes to OpenDive are written here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/) (see `docs/RELEASING.md`).

Add new entries under `[Unreleased]`, in the right `###` group (Added, Changed, Deprecated,
Removed, Fixed, Security), one bullet per change, written for the user. `scripts/version.sh bump`
turns `[Unreleased]` into the dated section of the new version. `CHANGELOG.fr.md` carries the same
entries in French: the app shows these notes in Settings > About.

## [Unreleased]

## [0.6.0] - 2026-12-20

### Added

- Three autonomy levels, one control: **Supervised** (asks before every action that changes something; looking and reading never ask), **Semi-autopilot** (the default: acts alone, asks only before sensitive actions) and **Full autopilot** (never asks, does whatever the task needs). The current level is always visible in the panel, next to Act / Guide / Ask, and can be changed there, in Settings → Safety (with the full explanation), in the first-run wizard, from the tray menu, by voice ("supervised mode", "full autopilot", in every interface language) and with `opendive --autonomy supervised|semi|full`.
- Full autopilot is turned on deliberately: a warning the first time (what it can do, that a page or a document may try to manipulate the agent, that you stay responsible) with a confirmation that is never the default button, and by voice a spoken "yes". You choose how long it lasts (this task only, this conversation, until you turn it off) and an optional time limit after which it goes back to semi-autopilot. While it is on, the panel shows an amber badge and frame, and the screen edge turns amber with a badge while the agent works. Stop, Esc Esc, saying "stop", taking the mouse, the step and budget limits and the history keep working. The app block list stays on by default (password managers out of reach) unless you lift it for full autopilot; text read on the screen is never taken as an instruction, in every level; by default the agent decides by itself when a reasonable default exists instead of asking.
- Approval cards answer in one click: Allow, Allow for this task, Always allow this kind (reviewed and revoked in Settings → Safety; never offered for payments and passwords) or Deny. In voice conversation mode the card is spoken briefly and "yes", "yes for the whole task" or "no" answers it.
- The level a task ran at is shown on its done card, written in the history with every task, and included in "Copy information" in Settings → About.
- Voice conversation: a request spoken in two breaths ("Open Firefox and…", pause, "search for…") is now sent as one request. An utterance ending on a conjunction, a hesitation or "…" waits up to 1.5 s for its continuation; complete sentences are never delayed.
- One-line install on Linux, without sudo or build tools: `curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh`. It downloads the AppImage of the latest release, checks it against `SHA256SUMS.txt`, installs it in your home folder with an `opendive` command, a menu entry and the icon, and tells you exactly which package to install if a system library is missing. Run it again to update; `--uninstall` removes it (and asks before deleting your settings); `--deb` installs the `.deb` system-wide instead.
- Releases now include an `.rpm` for Fedora and openSUSE (built, not tested yet).
- Set-up wizard: once the connection test passes and no permission is missing, a **Finish** button ends the set-up at once; models, permissions and shortcuts keep their working defaults and stay in Settings.

### Changed

- What needs your approval in semi-autopilot is decided by OpenDive's own rules, not only by what the model declares: deleting or overwriting, sending, publishing, paying, passwords, installing, system or security settings, and commands that change something. A command typed in a terminal is judged once, as a whole, when it runs: typing `ls ~` and pressing Enter no longer asks twice; read-only commands (`ls`, `pwd`, `cat`, `git status`…) never ask, while `rm -rf`, `curl … | sh`, `sudo`, `git push --force`, `dd` or a `>` that overwrites a file ask once, with the whole command on the card.
- Existing settings keep today's behaviour: "only sensitive actions" becomes semi-autopilot, "before every action" supervised, "never" full autopilot until turned off. A skill's `autonomy:` can lower the level, never raise it above yours unless you allow it in Settings → Safety.
- The notice "Blocked apps cannot be verified on this session…" no longer appears on every task: it is written once in the history, and Settings → Safety explains it where the block list is edited.
- The Linux installers are built on Ubuntu 24.04: they need glibc 2.39 or newer (Ubuntu 24.04+, Debian 13+, Fedora 40+, current Arch and openSUSE Tumbleweed). Older systems can build from source.
- GNOME custom shortcuts created by OpenDive call the `opendive` command installed by the installer, so they keep working when the app runs without FUSE.

## [0.5.0] - 2026-12-19

### Added

- Settings → General, a new first page: the interface language ("Language · Langue", every language written in its own name) and the theme. The language list is also on the first screen of the set-up wizard, and the sidebar shows the current language. A change applies at once to the panel, Settings, the overlay and the tray menu, without a restart.
- Ten more interface languages: Spanish, Portuguese (Brazil), German, Italian, Chinese (Simplified), Japanese, Korean, Hindi, Russian and Arabic (right to left). They are machine translations, not yet reviewed by native speakers: please report a wrong or odd word (README). The voice commands (stop, wait, go on, yes, no, mute) are understood in every one of them, checked with real speech recognisers. Adding or fixing a language is data files only (docs/TRANSLATING.md). The "What's new" notes stay in English for languages other than English and French.

### Changed

- Numbers, amounts, percentages, sizes, durations and dates follow the interface language (decimal comma, currency sign where the language puts it, Latin digits everywhere).
- The status row of the panel always shows the whole status ("Needs your answer"); when space is short, the step / cost / time line gives way first (time, then cost, then "3/50"), with the full line in a tooltip.
- Voice commands: politeness words now work glued to the command in Chinese, Japanese and Korean ("请停止", "止めてください"), spellings recognisers mix up are accepted (Arabic ة/ه, Hindi बन्द/बंद, Traditional Chinese characters), and a phrase that only ends with a command word is no longer taken for silence noise in other scripts.
- Messages are whole sentences in every language (no more pieces glued together, e.g. "speech recognition and speech synthesis", or a role name inside a sentence).
- The interface is now in English by default, whatever the system's language. If you never chose a language (the old default followed the system), OpenDive opens in English after this update: pick yours in Settings → General. A language you chose yourself is kept, and "Follow the system" is still offered.
- The spoken language now follows your desktop's language by default ("System language" in Settings → Voice), independently of the interface language, so a French speaker with an English interface is still transcribed in French. A spoken language you chose yourself is kept.
- "Reset to defaults" keeps the interface language.

### Fixed

- French: counts in the millions now use the right plural form ("1 000 000 de modèles").
- Voice: the text of the voice strip ("Mic closed · tap it to interrupt me") is no longer cut; it takes two lines when needed.
- Voice: a "don't" said on an approval card ("не надо", "不用了") now denies the action instead of stopping the whole task.

## [0.4.1] - 2026-12-19

### Added

- Windows and macOS: first validation. Every change can now be built, installed (NSIS `.exe` and MSI on Windows, `.dmg` on macOS) and tested on GitHub's Windows, macOS Apple silicon and macOS Intel virtual machines: native self-test, and a scripted task that clicks and types into another window. Both remain experimental and unsigned: nobody has used them on a real PC or Mac yet (docs/PORTING.md).

### Changed

- Default shortcuts now depend on the system. Windows: Stop is `Ctrl+Alt+Escape`, because Windows keeps `Ctrl+Shift+Escape` for the Task Manager and the old default could never be registered. macOS: the panel is shown or hidden with `Option+Space`, because `Control+Space` switches the input source. Linux keeps its defaults, and a shortcut you saved is never changed.

### Fixed

- Linux (X11, XWayland): the app could freeze for good when a global shortcut was pressed or released at the moment the shortcuts were being registered again (for example when the shortcut settings were saved).
- Windows: the app closed at once on start-up ("state() called before manage()").
- macOS: the system could close the app the first time it used the microphone (missing usage text); macOS now asks with OpenDive's explanation.

## [0.4.0] - 2026-12-19

### Added

- Voice mode: two buttons in the voice strip, both remembered — the microphone (mute / unmute; muting never stops or pauses the running task, the strip says "Microphone muted"; the voice shortcut or the push-to-talk key also unmutes; saying "mute the mic" / "coupe le micro" mutes) and a speaker (spoken answers on / off: off, the agent answers in text and you keep talking; turning it off while it speaks stops the speech at once). Settings → Voice: "Spoken answers in voice mode" and "Mute the microphone while the agent works".

### Changed

- Voice mode is a free conversation: talk whenever you want. A sentence said while the agent works is given to the task as a new instruction (as a typed message is), shown as your message and acknowledged in the strip ("Heard, adapting"); "stop", "wait", "resume", "yes", "no" still act as commands. Nothing has to be said first, and the "say “stop”" hint is gone. The former rule (only commands during a task) is still in Settings → Voice → "During a task" → "Commands only"; a 0.3.0 setting that was never chosen moves to the new default.
- Voice isolation, the near-voice decision: your voice is now judged against your own usual level and its range, learnt from your turns (one person at a laptop varies by 15 dB and more between takes), together with the voice probability, the signal over the room, the duration and whether another voice was heard just before. A soft but clear take after a silence is taken for you and the app adapts to it by itself (the strip says "Soft voice recognised"); short replies such as "oui", "non", "stop", "vas-y" pass. Noise, typing, music and a TV or people talking on and on stay ignored. Each level of the slider is described in Settings → Voice.

### Fixed

- Voice mode: after a question answered by voice, the rest of that task — its final summary included — was shown but not spoken. Every turn is now answered aloud: summaries, answers, questions, a task that ends without a word ("Done."), errors and the confirmation cards ("say yes or no").
- Voice mode: your own voice was rejected again and again as a "far voice" when you spoke a little more softly than your loudest take, and short replies were rejected as too short.
- Voice mode: a sentence heard while the agent was answering, and transcribed once it was done, was thrown away ("ignored busy"); it is now the next request.
- Tap-to-talk: a mic click or `opendive --shortcut voiceToggle` made right as the app started could stop listening by itself after ~0.2 s ("Nothing was recorded"): the early shortcut was delivered twice (start, then stop), and a click during the voice start-up could be ignored. Each early shortcut is now delivered once, and a click during the start-up is handled when the voice is ready.

- Typing right after clicking a button of the panel (Show / Hide conversation, New conversation, Settings…) or right after closing the Settings went nowhere: the keys went to the button. They now go to the message box.
- Keys typed the moment the panel appears at start-up were lost: the panel now appears once it can take them, and what is typed while it finishes loading lands in the message box.
- Clicking the panel's header and pressing Escape twice did not stop the task: the click put the window manager in "move window" mode, which ate the first Escape. The panel now moves only when you actually drag its header. And while a task runs, a click on the panel holds the agent's next action for a moment, so its next click in the other app no longer takes the keyboard away from under your fingers.
- GNOME: after `--show`, the tray or `--toggle`, the panel asks for the keyboard as soon as it is on screen instead of 250 ms later, so the first keys typed are not sent to the previous window.
- A click on the message box always gives it the keyboard, also when the window manager did not focus the panel for that click (GNOME), and the box no longer looks focused when another app has the keyboard.
- `read_page` / `activate_item` work in Chrome and other Chromium-based browsers, without any browser flag: on GNOME Wayland a native Chrome window was never found as the active window (Chromium does not report it), the "Next page" link of a results list could be missing from the page text, and the first read in Brave could find no page while the browser was still building its accessibility tree (it now waits up to 3 s). When an app exposes no page text, the agent is told plainly to read the screenshot instead, and reading such a window again no longer counts as progress.
- GNOME Wayland: when several apps claim to be the active window, the agent's actions are no longer tagged with the wrong app (an action was tagged `chrome` while Firefox had the focus): the app is left unknown instead.
- Right after you took the mouse, paused, resumed or typed in the panel, the agent could lose the list of elements of the app it works in (the focus was on OpenDive's panel or nowhere) and, with a provider error at that moment, the pause card was replaced by an error. The agent now keeps reading that window, marked "not focused", and a model call that fails while the task is paused leaves it paused: the step is retried after Resume.
- Linux: OpenDive switches the desktop's accessibility flag on (as a screen reader does) and now switches it back off when it quits — also on `kill` and after a crash, at the next quit — if OpenDive was the one that turned it on and no screen reader runs.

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

[Unreleased]: https://github.com/georgesmomo/opendive/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/georgesmomo/opendive/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/georgesmomo/opendive/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/georgesmomo/opendive/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/georgesmomo/opendive/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/georgesmomo/opendive/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/georgesmomo/opendive/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/georgesmomo/opendive/releases/tag/v0.1.0
