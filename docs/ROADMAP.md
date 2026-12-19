# Roadmap

What exists, what is being built and what comes next, as checklists. The priorities come from the project's design decisions ([DECISIONS.md](DECISIONS.md)); the live status of the work is in the [README status table](../README.md#status-early-preview).

**How to read the boxes**

- `[x]` built **and covered by automated tests**: unit tests, or end-to-end tests of the real app driven by a scripted mock LLM, and for some items by the real OpenAI API. Notes in italics give the limits (some notes predate the real-API tests; the README status table is current).
- `[ ]` not done.
- A ticked box is not a promise that it works with every cloud model, every microphone or on macOS and Windows: only OpenAI has been tried with a real key, voice was tested on a virtual audio rig, and macOS and Windows have only run on CI virtual machines. The first section below lists those gaps.

Dates are deliberately absent: this is an early-preview project and the order matters more than the calendar. Ideas and votes are welcome in [GitHub Discussions](https://github.com/georgesmomo/opendive/discussions).

## MVP gaps

What is **not done or not proven** in the MVP, in priority order:

1. **Only OpenAI tested with a real key** (real tasks with `gpt-5.4-mini` and `gpt-6.1-terra`, real speech-to-text and text-to-speech). Anthropic, Google, OpenRouter and the other presets are tested against a mock OpenAI-compatible server only. A small local model (4B on CPU) did not complete action tasks.
2. **Voice tested on a virtual audio rig**, not across real microphones and rooms. Tap-to-talk and the conversation mode work there with real OpenAI speech models; the wake phrase is experimental. No echo cancellation (half-duplex by default).
3. **macOS and Windows: tested on CI virtual machines only.** GitHub's Windows and macOS runners build, install and self-test the app and run a scripted task ([PORTING.md](PORTING.md)); nobody has used them on a real PC or Mac, and the builds are unsigned.
4. **Nothing published**: no GitHub release, no npm package, the release workflow has never run.
5. **Realtime speech-to-speech engine not implemented** (interface only; greyed out in settings).
6. **GNOME Wayland limits**: primary monitor only, no window list (app allow/deny lists are best effort), shortcuts must be bound by hand to `opendive --toggle` and `opendive --stop`, `Esc` `Esc` does not work while the agent acts. Other Wayland compositors are not supported yet. See [WAYLAND.md](WAYLAND.md).
7. A few native paths were not exercised in the real app: settings export/import dialogs, opening the skills folder, the desktop shortcut portal, the 60 s idle close of the GNOME sharing session.

## MVP: a reliable agent you can talk to

Goal: Act, Guide and Ask modes with voice or text, safe by default, on Linux X11 first, then macOS and Windows.

**Agent and safety**

- [x] Agent loop with post-action verification
- [x] Ask mode (answers about the screen, never acts)
- [x] Mouse and keyboard (click, typing with accents, key presses), cursor speed. *Scroll, drag, launching and switching apps are implemented as tools; no end-to-end scenario exercises them.*
- [x] Visible agent cursor on an overlay
- [x] Pause when the user moves the mouse, then resume; stop with `Esc` `Esc`, a button or a shortcut. *On GNOME Wayland: mouse takeover only, and `Esc` `Esc` does not work while the agent acts.*
- [x] Confirmation before sensitive actions (buttons or `Y` / `N`)
- [x] App allow and deny lists. *Cannot be enforced on GNOME Wayland (no window list).*
- [x] Audit log (SQLite)
- [x] Prompt-injection protection (untrusted-data wrapping, confirmations)
- [x] No telemetry (nothing in the code sends any; to be re-verified at release)

**Perception**

- [x] Optimised capture mode with tunable frequency
- [x] Accessibility tree and numbered marks on screenshots. *Linux AT-SPI verified on GTK3, GTK4, WebKitGTK and Chrome; macOS and Windows backends seen only on CI virtual machines (a Tk window and OpenDive's own).*

**Models**

- [x] Provider layer with per-role models, connection test and model discovery. *Against a mock server only.*
- [x] Separate model speed and cursor speed settings
- [x] Custom (standing) instructions

**Voice**

- [x] Voice and text in one session, live transcript and history
- [x] Streaming text-to-speech and barge-in. *Unit-tested; not heard on a real speaker.*
- [x] Push-to-talk through the speech pipeline. *Verified with a WAV file as the microphone.*
- [x] Hands-free and an editable wake phrase. *Unit-tested only.*
- [x] Local speech: Whisper (tiny, base, small), Supertonic 3 text-to-speech, Silero voice detection, downloaded on demand. *Offline round trip verified in English and French.*
- [x] Cloud speech: OpenAI-compatible transcription and speech endpoints, Deepgram, ElevenLabs. *Mock server only.*

**App and skills**

- [x] Global hotkey, floating panel and tray; shortcut editor. *On GNOME Wayland the global hotkey needs a GNOME custom shortcut (see [WAYLAND.md](WAYLAND.md)); there is no button for it yet.*
- [x] Skills engine: `SKILL.md` parsing, triggers, parameters, six built-in skills
- [x] Skills editor in the settings
- [x] Onboarding wizard. *Verified through the settings UI. The OS permissions step is only meaningful on macOS and Windows, which have only run on CI virtual machines.*

**Distribution**

- [ ] First tagged release with installers (Linux `.deb` and AppImage, macOS `.dmg`, Windows installer) and `SHA256SUMS.txt`. *The Linux `.deb` and AppImage build locally with `scripts/bundle.sh`; the release pipeline has never run.*
- [ ] `npx opendive` launcher published to npm. *Package written and tested against a fake release; not published.*

## V1: the full experience

- [x] Light, dark and system themes
- [ ] More themes
- [ ] Act while speaking
- [ ] Multi-monitor. *Capture targets exist in settings; never tested with several monitors; GNOME Wayland captures the primary monitor only.*
- [ ] Files tools; shell commands (opt-in). *The clipboard tools exist; the shell setting and its warning exist but there is no shell tool.*
- [ ] Video streaming mode with cost warning, indicator, auto-off and adjustable frame rate. *Settings, cost warning and a basic frame feed exist; not tested end to end.*
- [x] Annotations and Guide mode on the overlay. *No end-to-end scenario for Guide mode yet.*
- [ ] Dry-run preview of what the agent is about to do
- [ ] Blackout zones (regions never captured)
- [ ] PII masking before data is sent
- [x] Ready-made model profiles: economy, quality, fast, local
- [ ] Provider fallback chains. *Implemented in the router and editable in settings, but not wired into the agent loop.*
- [x] Live cost display and budget caps (per session and per day, enforced)
- [x] Skills from a conversation ("make it a skill"). *Core only, no screen.*
- [x] Skill parameters, models and app limits
- [x] Skill import (folder, `.zip`, URL). *The native file dialogs were not exercised in the real app.*
- [ ] MCP client
- [ ] 100 % local mode. *The parts exist (local profile, on-device speech, Ollama and LM Studio presets); a complete offline session with a real local model has not been verified.*
- [ ] Auto-update with signed releases
- [ ] Package managers: Homebrew, winget, Flathub
- [ ] Code signing and notarisation on macOS and Windows
- [ ] Wayland beyond GNOME (xdg-desktop-portal backend, see [WAYLAND.md](WAYLAND.md))

## V2: going further

- [ ] Addressee detection (knowing when you are talking to OpenDive and not to someone else)
- [ ] Long-term memory
- [ ] Record by demonstration (turn what you do into a skill)
- [ ] Community skill catalog
- [ ] Scheduled skills
- [ ] Local API and CLI. *Today the app only accepts a few control flags such as `--toggle` and `--stop`.*

## Always open

- Better Wayland support (capture and input) beyond GNOME
- Linux ARM, macOS and Windows testing and fixes
- Trying real providers and reporting what breaks
- More translations (English is the default; French is included; community translations welcome)
- More providers (Amazon Bedrock and Google Vertex AI are recognised but not supported yet)

<!--
MAINTAINER NOTES (not rendered): GitHub repository settings to apply when the repository is created.

About / description (must be 350 characters or fewer):
  Open-source alternative to ChatGPT Skydive: a voice-controlled computer-use agent for Windows, macOS and Linux. It sees your screen and uses mouse and keyboard, with any LLM (OpenAI, Claude, Gemini, DeepSeek, OpenRouter, local Ollama). Skills, safety confirmations, no telemetry. MIT.

Website: leave empty until a site exists (or point to the README).

Topics (15):
  computer-use, computer-use-agent, ai-agent, voice-assistant, voice-control, skydive-alternative,
  desktop-automation, gui-agent, tauri, llm, local-llm, ollama, openrouter, privacy-first, open-source

Other settings: enable Discussions (linked from the issue chooser), enable private vulnerability
reporting (SECURITY.md relies on it), create the `npm` environment with a required reviewer for the
release workflow, add the optional secrets listed at the top of .github/workflows/release.yml.
-->
