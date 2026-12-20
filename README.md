<div align="center">

<img src="assets/brand/app-icon.png" alt="OpenDive logo: a cursor inside a green and black ring" width="96">

# OpenDive

**An open-source computer-use agent for your desktop that works with any LLM.**<br>
Speak or type a request: OpenDive looks at your screen and uses the mouse and keyboard to do it,<br>
with your own API key (OpenAI, Claude, Gemini, OpenRouter…) or a local model (Ollama, LM Studio).

[![License: MIT](https://img.shields.io/badge/license-MIT-0A8F6E)](LICENSE)
[![Status: early preview](https://img.shields.io/badge/status-early%20preview-orange)](#status-early-preview)
[![Platform: Linux](https://img.shields.io/badge/platform-Linux%20(X11%2C%20GNOME%20Wayland)-1A1F24)](#status-early-preview)

Install: [Linux](#linux) · [Windows](#windows) · [macOS](#macos)

[Quick start](#quick-start) · [Models](#bring-your-own-model-or-run-one-locally) · [Safety](#privacy-and-safety) · [vs Skydive](#opendive-vs-chatgpt-skydive) · [FAQ](#faq) · [Français](README.fr.md)

</div>

<p align="center">
  <img src="docs/screenshots/readme-confirm-sensitive-action.png" width="760"
       alt="The OpenDive panel next to a calculator. The agent is about to click the 7 key and shows an Approve this action card with Approve and Deny buttons, a step counter and a red Stop button.">
</p>
<p align="center"><sub>Real app, headless Linux test session, scripted test model: the model declared the click sensitive so the confirmation card appears. Demo videos are coming.</sub></p>

OpenDive is an independent, open-source alternative to **ChatGPT Skydive** and other computer-use agents. It is
**not affiliated with or endorsed by OpenAI, Anthropic, Google or Microsoft** ([trademarks](#trademarks-and-affiliation)).
It runs on **Linux today** (X11, and GNOME on Wayland). Windows and macOS builds pass their tests on CI virtual
machines but have not been used on a real computer yet.

## Contents

- [What it can do](#what-it-can-do)
- [Status: early preview](#status-early-preview)
- [Quick start](#quick-start)
- [Bring your own model, or run one locally](#bring-your-own-model-or-run-one-locally)
- [Privacy and safety](#privacy-and-safety)
- [Voice](#voice)
- [Skills](#skills)
- [How it works](#how-it-works)
- [OpenDive vs ChatGPT Skydive](#opendive-vs-chatgpt-skydive)
- [Roadmap](#roadmap)
- [FAQ](#faq)
- [Contributing](#contributing)
- [License, trademarks and affiliation](#trademarks-and-affiliation)

## What it can do

OpenDive is a small floating panel. You ask in plain words, by text or by voice, and pick one of three modes:

| Mode | What the agent does | Example |
|---|---|---|
| **Act** | Does the task with the mouse and keyboard, and asks before sensitive actions | "Open the text editor and write a thank-you note in French." |
| **Guide** | Never touches anything: draws numbered annotations on the screen and explains each step | "Show me how to change the wallpaper." |
| **Ask** | Answers questions about what is on the screen, never acts | "What does this error dialog mean?" |

What it is built to do, and has done in automated runs on Linux:

- **Use desktop apps**: click buttons, type text (accents included), press shortcuts, scroll, drag, open and switch
  apps. Example run: "compute 12 + 30" in GNOME Calculator.
- **Read whole pages**: on Linux the agent reads the text of the active document or web page through the
  accessibility tree, follows a link or presses a button by its number, opens an address and keeps notes. Example
  run: find on which results page, and at which rank, a site appears on a test search engine (four pages read,
  answer checked).
- **Stop and report honestly**: when several actions change nothing, it is told so; after 12 steps without progress it
  stops and says what it found and what blocked it.
- **Ask you**: a question card when something is ambiguous, a confirmation card before sending, deleting, paying,
  entering credentials, installing or changing system settings.
- **Run your skills**: `/explain-screen`, `/draft-email`… or your own `SKILL.md` workflows.

<p align="center">
  <img src="docs/screenshots/readme-task-done-calculator.png" width="300"
       alt="The OpenDive panel after a task: a timeline of steps such as Clicked plus, Clicked 3, Clicked equals, then a green card reading 12 + 30 = 42 with 7 steps, 15 seconds and 7 model calls.">
  &nbsp;
  <img src="docs/screenshots/readme-settings-models-per-role.png" width="470"
       alt="OpenDive settings, Get started wizard at the Models step: presets Economy, Quality, Fast and 100 % local, then a provider and model picker for the Orchestrator and Vision roles.">
</p>
<p align="center"><sub>Left: a finished task (scripted test model). Right: the first-run wizard, one model per role.</sub></p>

## Status: early preview

OpenDive works end to end and is tested like a user would use it, but it is young. This table says what is
verified today; the control-by-control audit is in [docs/FEATURES-AUDIT.md](docs/FEATURES-AUDIT.md) and the
version history in [CHANGELOG.md](CHANGELOG.md).

"Tested" below means the real app, driven with the real mouse and keyboard in a private headless session
(X11 with Xvfb, or a headless GNOME Shell on Wayland), against a scripted model or the real OpenAI API.

| Area | State |
|---|---|
| Agent loop: Act, Guide, Ask; clicking, typing, keys, scrolling, apps; page reading; progress check | **Works.** Tested with a scripted model and with real OpenAI models (`gpt-5.4-mini`, `gpt-6.1-terra`). |
| Safety: autonomy levels (supervised, semi-autopilot, full autopilot), approval cards, Stop, pause when you move the mouse, step limit, budget caps, app block list | **Works.** Tested (scripted model and real OpenAI models). The app lists cannot be enforced on GNOME Wayland (no window list there). |
| Linux, X11 | **Works.** Reference platform. |
| Linux, GNOME on Wayland | **Works, with limits.** The app runs through XWayland and acts through GNOME's own remote-desktop interface, with no permission dialog. Primary monitor only, see [docs/WAYLAND.md](docs/WAYLAND.md). Developed on Ubuntu with GNOME on Wayland. |
| Other Wayland desktops (KDE Plasma, Sway, Hyprland…) | **Not supported yet.** Use an X11 session. |
| Windows, macOS | **Experimental, tested on CI virtual machines only.** On GitHub-hosted Windows, macOS (Apple silicon) and macOS (Intel) runners the app builds, installs (NSIS / MSI, dmg), passes its native self-test (capture, input, window list, accessibility tree, keychain, shortcuts) and completes a scripted task that clicks and types into another window. Not yet used on a real PC or Mac: microphones, Retina and multi-monitor setups and the real permission flow are untested, and builds are unsigned. Details and open issues: [docs/PORTING.md](docs/PORTING.md). Reports welcome. |
| OpenAI (chat, vision, speech) | **Tested with a real key.** |
| Anthropic, Google, OpenRouter, Mistral, DeepSeek, Groq and the other presets | **Built, not tried with a real key yet** (tested against a mock OpenAI-compatible server). Reports welcome. |
| Local models (Ollama, LM Studio) | **Connect and call tools.** A small model (4B, on CPU) answered questions in Ask mode but did not complete action tasks; larger local models are untested. |
| Voice: tap to talk, conversation mode, voice isolation | **Works on a test rig** (virtual microphone and speaker, real OpenAI speech-to-text and text-to-speech). Real microphones vary: reports welcome. |
| Voice: wake phrase | **Experimental.** |
| Real-time speech-to-speech model | **Not built.** Voice goes through speech-to-text, the agent, then text-to-speech. |
| Video mode (continuous frames) | **Partly built**, not tested end to end. |
| Installers (`install.sh`, `.deb`, AppImage, `.rpm`; `.dmg`, `.exe`, `.msi`), npm launcher | **Built and tested by the release pipeline** on pre-release tags: `install.sh` in clean Ubuntu 24.04, Debian 13, Fedora 42, Arch and openSUSE Tumbleweed containers (exact missing-library advice, install, `opendive --version`, re-run, uninstall) and a clean refusal on Ubuntu 22.04 (glibc too old); on Ubuntu the installed app passes the full X11 sandbox self-test and the npm launcher installs it. The `.deb` and `.rpm` packages and the macOS / Windows installers of a release are built but not installed by this test. Not published yet: no public release, nothing on npm. |
| MCP client, blackout zones, PII masking, long-term memory, auto-update | **Not built.** See the [roadmap](docs/ROADMAP.md). |

## Quick start

Pick your system. Installers are on the [latest release](https://github.com/georgesmomo/opendive/releases/latest)
page (if it shows no release yet, [build from source](#build-from-source)). No account is needed: you bring one API
key, or a local model.

| System | Status | How |
|---|---|---|
| **Linux** | Reference platform | [One command](#linux), or a `.deb` / `.rpm` / AppImage |
| **Windows** 10 / 11 | Experimental, unsigned | [`-setup.exe` installer](#windows) |
| **macOS** 12+ | Experimental, unsigned | [`.dmg`](#macos), Apple silicon or Intel |

### Linux

For x86-64 with glibc 2.39 or newer: Ubuntu 24.04+, Debian 13+, Fedora 40+, Arch, openSUSE Tumbleweed. No sudo, no
build tools:

```sh
curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh
```

Then start **OpenDive** from your applications menu, or type `opendive`.

- The script downloads the latest release, checks its SHA-256, installs it in your home folder with a menu entry and
  the icon, and names the exact package to install if a system library is missing.
- Update: run the same command again. Uninstall: add `-s -- --uninstall` after `sh`.
- Prefer a package? Download `opendive_<version>_amd64.deb` (`sudo apt install ./opendive_*_amd64.deb`),
  `opendive-<version>-1.x86_64.rpm` or the AppImage from the release page.
- Ubuntu 22.04, Debian 12 and ARM are not covered by the installers: the script says so and points to
  [building from source](#build-from-source).

### Windows

Windows 10 or 11, 64-bit. **Experimental**: these builds pass their tests on CI virtual machines but have not been
used on a real PC yet, and they are not code-signed.

1. On the [latest release](https://github.com/georgesmomo/opendive/releases/latest) page, download
   **`OpenDive_<version>_x64-setup.exe`**.
2. Run it. Windows SmartScreen shows "Windows protected your PC" because the installer is unsigned: click
   **More info**, then **Run anyway**. It installs for your user only; no administrator rights are needed.
3. Start **OpenDive** from the Start menu.

An `.msi` (`OpenDive_<version>_x64_en-US.msi`) is there too for managed, per-machine deployment. OpenDive cannot
click inside windows that run as administrator (UAC prompts, an admin terminal): Windows forbids it.
[More about Windows](docs/INSTALL.md#windows).

### macOS

macOS 12 or later. **Experimental**: tested only on CI virtual machines, not signed with an Apple Developer ID and
not notarised.

1. On the [latest release](https://github.com/georgesmomo/opendive/releases/latest) page, download
   **`OpenDive_<version>_aarch64.dmg`** for Apple silicon (M1 and later) or **`OpenDive_<version>_x64.dmg`** for an
   Intel Mac.
2. Open the `.dmg` and drag **OpenDive** to **Applications**.
3. Double-click OpenDive: macOS refuses the first time. Open **System Settings → Privacy & Security**, scroll to the
   message about OpenDive and click **Open Anyway**. (If macOS says the app "is damaged", run
   `xattr -dr com.apple.quarantine /Applications/OpenDive.app` in Terminal.)
4. When asked, allow **Screen Recording**, **Accessibility** and **Microphone** in System Settings → Privacy &
   Security, then quit and reopen OpenDive.

[More about macOS](docs/INSTALL.md#macos).

### First launch (all systems)

1. Click **Set up**, pick a provider and **paste one API key** (OpenAI, Anthropic, Google, OpenRouter…), or choose a
   local Ollama. Click **Finish**.
2. Type or say what you want. Start in **Guide** or **Ask** mode to see how it reads your screen before you let it act.
3. The pill next to Act / Guide / Ask sets how freely it acts: **Supervised**, **Semi-autopilot** (default) or
   **Full autopilot**.

Default shortcuts:

| | Linux | Windows | macOS |
|---|---|---|---|
| Show or hide the panel | `Ctrl+Space` | `Ctrl+Space` | `Option+Space` |
| Push-to-talk | `Ctrl+Shift+Space` | `Ctrl+Shift+Space` | `Control+Shift+Space` |
| Stop the agent | `Ctrl+Shift+Escape` | `Ctrl+Alt+Escape` | `Control+Shift+Escape` |

`Esc` `Esc` in the panel also stops. On GNOME Wayland, bind GNOME custom shortcuts to `opendive --toggle` and
`opendive --stop` ([how](docs/WAYLAND.md)). `npx opendive` will work once the launcher is on npm. Everything else:
[docs/INSTALL.md](docs/INSTALL.md).

### Build from source

For contributors and unsupported systems (ARM, older distributions). Requirements: **Node.js 22+**, **Rust 1.94+**,
and the system packages listed in [scripts/README.md](scripts/README.md) (WebKitGTK 4.1, GTK 3, AT-SPI, PipeWire,
X11 and Wayland libraries…). That file also has a **no-sudo** setup.

```sh
git clone https://github.com/georgesmomo/opendive.git
cd opendive
npm ci
source scripts/dev-env.sh                                         # cargo on PATH, build output in ~/.cache/opendive/target
npm run tauri -w @opendive/desktop -- build --debug --no-bundle   # debug build with the UI embedded
scripts/run-debug.sh                                              # start it (adds a launcher so the dock shows the icon)
```

`npm run dev` starts a hot-reload development build instead. `scripts/bundle.sh` builds a release `.deb` and AppImage.

## Bring your own model, or run one locally

OpenDive is **LLM-agnostic**. You give each **role** a model, from any provider, and mix them freely:

| Role | Job | Needs |
|---|---|---|
| Orchestrator | Understands the request, plans, calls the tools | Tool calling |
| Vision | Reads screenshots | Image input (leave empty to use the orchestrator) |
| Fast | Small decisions and summaries | Speed |
| Speech-to-text, text-to-speech | Voice | Any speech service, cloud or on-device |

**Providers with a preset:** OpenAI, Anthropic (Claude), Google (Gemini), DeepSeek, OpenRouter, Mistral, xAI (Grok),
Groq, Together AI, Fireworks AI, Cerebras, Perplexity (fast role only), Azure OpenAI, **Ollama** and **LM Studio**
(local, no key), ElevenLabs, Deepgram and Cartesia (speech), on-device speech (Whisper, Supertonic 3, Silero), and
**any OpenAI-compatible endpoint** (vLLM, LiteLLM, llama.cpp server, your own gateway).

- Each role picker lists the models that can play that role, recommended first; a **Test** button sends one tiny real
  request per role. A chat role bound to a model that cannot do the job (for example a real-time voice model) is
  flagged with a one-click fix.
- A text-only model (DeepSeek, for example) can be the orchestrator if you add a vision model: the vision model
  describes the screen for it.
- Costs are estimated per task from list prices; unknown prices are shown as unknown, never as free. Optional
  spending caps per session and per day stop the agent.
- Fully local: Ollama or LM Studio for the models, on-device Whisper and Supertonic 3 for speech. Nothing leaves the
  machine, but small local models are not good at computer use yet.

Details, defaults and recommended setups: [docs/PROVIDERS.md](docs/PROVIDERS.md).

## Privacy and safety

**What leaves your machine:** only what the agent needs, and only to the providers **you** configured: screenshots
(by default the active window, downscaled and compressed, and only when something changed), the text of on-screen
controls from the accessibility tree, your request and the conversation, and, for voice, your recorded speech and the
text to speak. With local providers, nothing leaves the computer. Requests to OpenAI are sent with `store: false`.

**What never leaves:** nothing is sent to the OpenDive project. **No telemetry** (the setting is hard-wired to off), no
account, no server of ours. API keys stay in your system keychain (or, when none is reachable, an owner-only file,
not encrypted). The local log file records each step (action, app, duration) but never what you type or what the
screen shows. Details: [docs/PRIVACY.md](docs/PRIVACY.md).

**You stay in control:**

- **Three autonomy levels**, always visible in the panel next to Act / Guide / Ask:
  - **Supervised**: it asks before every action that changes something (looking and reading never ask).
  - **Semi-autopilot** (default): it acts alone and asks only before sensitive actions, decided by OpenDive's own
    rules rather than by what the model says: deleting or overwriting, sending, publishing, paying, credentials,
    installing, system settings, and shell commands that change something. A command typed in a terminal is judged
    once, when it runs: `ls ~` never asks, `rm -rf ~/x` asks once with the whole command on the card.
  - **Full autopilot**: it never asks. Turned on deliberately (a warning the first time, never a default button, a
    spoken "yes" by voice), for this task, this conversation or until you turn it off, with an optional time limit.
    An amber strip in the panel and an amber screen edge show it is on.
  Approval cards answer with Allow, Allow for this task, Always allow this kind (revocable in Settings → Safety, never
  for payments or passwords) or Deny; in voice mode, "yes", "yes for the whole task" or "no".
- **Stop** at any time: the red Stop button, `Esc` `Esc`, a global shortcut, `opendive --stop`, or "stop" said aloud
  in voice mode.
- **Take over**: move the mouse during an action and the agent pauses; it resumes after a few idle seconds, or stays
  paused if you choose.
- **Limits**: 50 steps per task by default, optional budget caps, password managers blocked by default (still
  blocked in full autopilot unless you lift it), an audit log of every action and of the autonomy level of every task
  in the local history. These apply at every level, full autopilot included.
- **Prompt injection**: text read from the screen or a web page is passed to the model as data, never as
  instructions, at every level. Below full autopilot, sensitive actions still need your confirmation; in full
  autopilot nothing asks, so a page that fools the model can make it act. This reduces the risk; it cannot remove it.
  Read [SECURITY.md](SECURITY.md).

## Voice

- **Tap to talk** on the microphone button, **push-to-talk** with `Ctrl+Shift+Space`, and a **conversation mode** ("Switch to voice"):
  listen, transcribe, act, answer aloud, listen again. Half-duplex by default, so the speakers are not taken for you.
- **Voice isolation** on the device (RNNoise noise suppression plus a near-voice filter): typing, music, a TV or
  people farther away do not start requests; your own voice is judged against its usual level, learnt over your
  turns, also when you speak more softly. Talk whenever you want: a sentence said during a task becomes a new
  instruction for it, while "stop", "pause", "resume", yes and no stay commands (or, as an option, commands only).
- In the voice strip, **mute the microphone** (the task goes on) and **turn spoken answers off** (the agent answers in
  text while you keep talking), both remembered.
- **Speech engines**: any OpenAI-compatible transcription and speech endpoint, Groq, Deepgram, ElevenLabs, or fully
  on-device (Whisper, Supertonic 3, Silero voice detection; downloaded on demand). The spoken language follows
  your desktop's language by default, whatever the interface language.
- **Interface languages**: English (the default on every system), French, Spanish, Portuguese (Brazil), German,
  Italian, Chinese (Simplified), Japanese, Korean, Hindi, Russian and Arabic (right to left). Switch in Settings →
  General → "Language · Langue", or on the first screen of the set-up — it changes at once, no restart. The
  spoken commands (stop, wait, go on, yes, no, mute) are understood in all of them. English and French are
  written by the project; **the other ten are machine translations, not yet reviewed by native speakers**:
  if a word is wrong, odd or cut, please [open an issue](https://github.com/georgesmomo/opendive/issues) with a
  screenshot, or correct the file yourself — adding or fixing a language is data files only
  ([docs/TRANSLATING.md](docs/TRANSLATING.md)).
- **Not there yet**: a real-time speech-to-speech model (the kind Skydive uses), and a reliable wake phrase
  (experimental).

## Skills

A skill is a Markdown file that teaches the agent a repeatable workflow, in the open
[Agent Skills](https://agentskills.io) format with a few extensions (parameters, allowed apps, autonomy, hotkey). It is
text only: no code runs. Start one with `/<skill-id>`, a trigger phrase or a hotkey.

```markdown
---
name: Weekly report
description: Builds the weekly sales report from the CRM export.
triggers: [weekly report, /report]
apps: [firefox, libreoffice]
autonomy: confirm-sensitive
---
1. Download last week's export from the CRM.
2. Fill the report template and check the totals.
3. Never send it: stop and show it to me.
```

`autonomy:` maps onto the autonomy levels: `confirm-each` = supervised, `confirm-sensitive` = semi-autopilot,
`autonomous` = full autopilot, `guide` = Guide mode. A skill can lower your level, never raise it above yours unless
you allow it in Settings → Safety.

Six built-in skills ship with the app (explain the screen, show me how, draft an email, fill a form from the
clipboard, rename files, meeting notes). Write your own in Settings → Skills or import a folder. Guide:
[docs/SKILLS.md](docs/SKILLS.md).

## How it works

```
 you ──voice/text──▶ panel (React) ──▶ agent core (TypeScript) ──▶ your model provider(s)
                                          │   ▲
                       observe: screenshot, accessibility tree, page text
                                          ▼   │
                         native layer (Rust, Tauri v2): capture, mouse/keyboard, a11y, audio
```

Each step: observe the screen (screenshot plus the accessibility tree drawn as numbered marks, so the model can say
"click element 12"), ask the model, check the action against the safety rules, act, look again. The core is pure
TypeScript and runs against a fake platform in tests; the native crates (`od-screen`, `od-input`, `od-a11y`,
`od-audio`) handle X11, GNOME's Mutter remote-desktop API, AT-SPI and audio. Architecture:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## OpenDive vs ChatGPT Skydive

Skydive is OpenAI's voice and text computer-control interface in the ChatGPT desktop app, launched on 2026-12-14. The
Skydive column comes from [OpenAI's announcement](https://openai.com/index/meet-skydive/) (read on 2026-12-18) and may
have changed since.

| | OpenDive | ChatGPT Skydive |
|---|---|---|
| Source | Open source (MIT) | Closed |
| Platforms | Linux (X11, GNOME on Wayland). Windows and macOS: experimental, tested on CI virtual machines only | macOS; Windows announced as "soon" |
| Who can use it | Anyone | ChatGPT Pro (outside the EEA, UK and Switzerland at launch) and Business Premium |
| Price and limits | Free software; you pay your model provider, or nothing with local models. Optional budget caps | Included in those plans, drawing on weekly ChatGPT and Codex limits (from about 3 to 25 hours a week, depending on plan and speed) |
| Model | Your choice per role: any provider or a local model | OpenAI's GPT-6 family |
| How it sees the screen | Screenshots when something changes, plus the accessibility tree and page text | A live video feed of the whole desktop |
| Voice | Speech-to-text, agent, text-to-speech; no real-time voice model yet | Native real-time audio |
| Before risky actions | An explicit confirmation card; app block list | A pause of a few seconds before actions such as sending a message or deleting files |
| Take over and stop | Move the mouse to pause; Stop, `Esc` `Esc`, shortcut | Move the mouse to take control; Stop, Escape twice |
| Extensible | Skills (`SKILL.md`), any OpenAI-compatible endpoint | Not documented |
| Speed | Slower: a screenshot, model call, action loop (a few seconds per model call with the OpenAI models tested) | Built for speed; OpenAI reports it is many times faster than its previous computer use |

If you are on a Mac with ChatGPT Pro and want the fastest experience, Skydive is built for that. OpenDive is for
Linux users, for people who want to choose or self-host the model, keep screen data with a provider they pick, work in
a region Skydive does not cover, or read and change the code.

## Roadmap

Next: Windows and macOS validation on real computers, the first published release (Linux first), other Wayland desktops through
xdg-desktop-portal, real tests with more providers and local models, then MCP tools, blackout zones and PII masking,
multi-monitor, auto-update, and a real-time voice engine. Checklists: [docs/ROADMAP.md](docs/ROADMAP.md).

## FAQ

**Is there an open-source alternative to ChatGPT Skydive?**
Yes, OpenDive is one: an MIT-licensed desktop agent that sees your screen and uses the mouse and keyboard, with the
model of your choice. It is slower than Skydive and has no real-time voice model yet; see the
[comparison](#opendive-vs-chatgpt-skydive).

**Does it work on Linux? On Wayland?**
Yes, Linux is where it is developed and tested: X11, and GNOME on Wayland with limits (primary monitor only, GNOME
shows its screen-sharing indicator, global shortcuts go through GNOME). KDE Plasma, Sway and Hyprland on Wayland are
not supported yet. [docs/WAYLAND.md](docs/WAYLAND.md)

**Does it work on Windows or macOS?**
Not officially yet. Every change is built, installed and tested on GitHub's Windows and macOS virtual machines, where
the app captures the screen, clicks and types into other windows and completes a scripted task. Nobody has used it on
a real PC or Mac yet, and the builds are unsigned (Windows SmartScreen and macOS Gatekeeper warn). If you can test,
[docs/PORTING.md](docs/PORTING.md) has the checklist and what is already proven.

**Can I use my own OpenAI, Claude, Gemini or OpenRouter API key?**
Yes. Add the provider in the first-run wizard and paste your key; it is kept in your system keychain. Only OpenAI has
been tested with a real key so far. A ChatGPT, Claude or Gemini subscription is not an API key and cannot be used.

**Can it run fully offline with Ollama?**
Yes: Ollama or LM Studio for the models and on-device Whisper and Supertonic for voice, with no cloud call. Be aware
that small local models do poorly at computer use today; larger tool-calling vision models are your best bet and have
not been benchmarked here.

**Is it safe to let an AI agent control my computer?**
Safer than a naive agent, never risk-free. In the default semi-autopilot, sensitive actions need your confirmation;
you can stop or take over at any moment, password managers are blocked, and every action is logged locally. Full
autopilot removes the confirmations by design: use it for tasks you would hand to someone without watching, ideally
"for this task only", and not on accounts that matter. Start in Guide or Ask mode, or in Supervised, to see how it
works before you let it act alone.

**What data leaves my computer?**
Screenshots, on-screen text, your requests and, for voice, your speech, sent only to the model providers you chose.
Nothing goes to the project. [docs/PRIVACY.md](docs/PRIVACY.md)

**How much does it cost?**
The app is free. Cloud models cost what your provider charges per token (each task shows its estimated cost); local
models cost nothing. You can set a spending cap per session and per day.

**How is it different from browser-use, Open Interpreter or cua?**
browser-use is a library that drives a web browser, Open Interpreter runs code on your computer, and cua provides
sandboxes and drivers for building agents. OpenDive is an end-user desktop app that works across your real desktop
apps, with a panel, voice, confirmations and a model per role.

**Is OpenDive affiliated with OpenAI?**
No. See below.

More answers: [docs/FAQ.md](docs/FAQ.md).

## Contributing

Testing on Windows and macOS, trying other providers and local models, translations and skills are the most useful
contributions right now. Start with [CONTRIBUTING.md](CONTRIBUTING.md) (build, tests, the sandboxed end-to-end suites,
commit style) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Questions: [SUPPORT.md](SUPPORT.md). Please follow the
[Code of Conduct](CODE_OF_CONDUCT.md) and report vulnerabilities privately ([SECURITY.md](SECURITY.md)).

OpenDive builds on [Tauri](https://tauri.app), the [Vercel AI SDK](https://ai-sdk.dev), [React](https://react.dev),
[shadcn/ui](https://ui.shadcn.com), [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), RNNoise through
[nnnoiseless](https://github.com/jneem/nnnoiseless), and the open [Agent Skills](https://agentskills.io) format.

## Trademarks and affiliation

OpenDive is released under the [MIT License](LICENSE).

OpenDive is an independent open-source project. It is **not affiliated with, endorsed by or sponsored by OpenAI,
Anthropic, Google, Microsoft** or any other model provider. OpenAI, ChatGPT and Skydive are trademarks of OpenAI;
Claude is a trademark of Anthropic; Gemini is a trademark of Google; other names belong to their owners. They are used
only to describe compatibility and to compare. OpenDive uses none of their logos or artwork.
