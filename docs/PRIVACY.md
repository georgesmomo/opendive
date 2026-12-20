# Privacy

OpenDive is built so that **you decide where your data goes**. In short:

- **Nothing is sent to the OpenDive project.** There is no telemetry, no analytics, no crash reporter, no account and no server operated by the project.
- Your screen, text and voice are sent **only to the model providers you configured**, and only while you use the agent. If you configure only local providers, nothing leaves your computer.
- Your API keys live in your operating system's keychain, never in the settings file. If no keychain is reachable they go to an owner-only file that is **not encrypted** (details below).

> **Early preview.** This page describes the behaviour of the design in [ARCHITECTURE.md](ARCHITECTURE.md) as built. Some pieces have never run for real (cloud providers other than OpenAI; macOS and Windows have only run on CI virtual machines; see the [status table](../README.md#status-early-preview)), and blackout zones and PII masking are not built. The code is open: check it, and report any behaviour that differs from this page as a bug.

## What leaves your machine, and when

Data goes out only when the agent works for you (you pressed the shortcut, spoke or typed a request), or when you use a settings screen that calls a provider.

| Data | Sent to | When | Notes |
|------|---------|------|-------|
| **Screenshots** | The provider of your **vision** role (or **orchestrator** if it reads images) | While a task runs, in capture mode after changes and actions; continuously in video mode | By default the active window only, downscaled (1280 px wide by default) and compressed. Identical frames are not re-sent. |
| **Accessibility text** (names, labels and values of on-screen controls) | The provider of the **orchestrator** | While a task runs | The same information a screen reader sees. It can include text visible in fields. |
| **Your requests and the conversation**, plus **clipboard text** or **file contents** the agent reads | The orchestrator, vision and fast providers | While a task runs | The agent only reads the clipboard or files when its task needs them. |
| **Audio** from the microphone | The provider of your **STT** role, or the **realtime** provider | Only while listening (push-to-talk held, hands-free or wake-phrase active) | With **local** speech recognition the audio never leaves your machine. The wake phrase is matched on a local transcript. |
| **Text to be spoken** | The provider of your **TTS** role | When the assistant speaks | Local text-to-speech stays on the machine. |
| **Model list and connection test requests** (with your API key) | The provider you are configuring | When you open provider settings or press "Test connection" | |
| **Downloads** | Hosts of the speech models and, if you use the npm launcher or (planned) auto-update, GitHub | When you enable local speech models, run `npx opendive`, or update | These requests reveal your IP address and the file you asked for, like any download. No data about your use is attached. |

What each provider does with the data is governed by **that provider's terms**: retention, use for training, regional processing. Read them for every provider you enable. OpenDive cannot change them, and cannot see what a provider keeps.

OpenDive never uploads your data to a third party you did not choose, and has no "send logs to the developers" feature.

## What is stored locally, and where

| What | Where | Notes |
|------|-------|-------|
| **API keys** | OS keychain (Secret Service on Linux, Keychain on macOS, Credential Manager on Windows) | If no keychain is reachable (for example a minimal Linux session without a Secret Service), the fallback is `secrets.json` in the app config folder, created with owner-only permissions (0600): **plain text protected only by file permissions, not encrypted**. Anyone who can read your user files can read it; prefer a local model or a key with a low spending limit in that case. The settings screen says which storage is in use. Keys are never in the settings file or in an exported settings backup. |
| **Settings** | `settings.json` in the app data folder | Contains no secrets; can be exported and imported. |
| **History and audit log** | SQLite database `history.sqlite3` in the app data folder | Sessions, a log of every action the agent took (which can include what it typed), and usage and cost. It stays on your machine. You can clear it from Settings → History. |
| **Skills** | `skills/` in the app config folder | |
| **Local speech models** | `models/` in the app data folder | Downloaded once, when you ask for them in Settings → Voice. |
| **Logs** | `opendive.log` in the app's log folder (Linux: `~/.local/share/dev.opendive.app/logs/`), rotated at 5 MB, 3 files kept; the path is shown in Settings → About | One line per agent step: the action, the application, whether the screen changed, durations, token counts and cost. Never the text typed, the content of the screen or page, or API keys. Also written to standard error. |

Exact folders per OS are in [INSTALL.md](INSTALL.md#uninstall-and-where-data-lives). Screenshots are processed in memory and sent to your provider; the history database holds sessions and audit entries, not images.

## Staying fully offline

1. Use only **local providers**: Ollama or LM Studio for the orchestrator and vision roles, the **On-device** engines for speech-to-text (Whisper) and text-to-speech (Supertonic 3), with Silero for voice detection. The "100 % local" profile in settings starts you off. Step-by-step: [INSTALL.md](INSTALL.md#running-fully-local).
2. **Disable or remove every cloud provider** so no role can fall back to one. Check each role in settings points to a local provider.
3. Download the local speech models once while online (from Hugging Face and GitHub), then you can disconnect.
4. Don't use the npm launcher once installed (it contacts GitHub); update manually when you choose to. There is no auto-update wired today.
5. The realtime speech-to-speech engine is not implemented; it would be a cloud service, so leave it off.

The offline speech round trip is verified; a complete offline session with a real local LLM has not been.

To check: run OpenDive with your firewall or a network monitor watching it. After setup it should make no outbound connection other than to the local model server on `localhost`.

## Keeping sensitive apps out of reach

- **Blocked apps.** Password managers and OS credential stores are on the block list by default (KeePass and KeePassXC, Bitwarden, 1Password, LastPass, Dashlane, Proton Pass, Enpass, NordPass, Seahorse, Keychain Access, Credential Manager). The agent will not act in them, in full autopilot too, unless you turn off "Keep the block list in full autopilot" in Settings → Safety. Add your banking app, medical portal or anything else you want walled off.
- **Allow-list mode.** Switch the app policy to an allow-list and the agent can only act in the apps you name.
- **Active window only.** By default only the focused window is captured, not your whole desktop. Capturing all screens is a setting you must choose. **Exception: on GNOME Wayland the whole primary screen is always captured** (there is no active-window API), including the OpenDive panel, and the app lists are best effort there.
- **Confirmations.** In semi-autopilot (the default), entering credentials, paying, sending, deleting or overwriting, installing, publishing, changing system settings and shell commands that change something ask you first; read-only commands do not. Supervised asks before every action that changes something. **Full autopilot asks for nothing**: it is off by default, turned on deliberately, and shown by an amber strip in the panel. The level of every task is written in the local history.
- **Not built yet (V1)**: blackout zones (screen regions never captured) and PII masking before images or text are sent.

None of these can see through your screen: if a sensitive document is open in a window the agent captures, it is part of the screenshot. Close it, or pause the agent, before sharing what is on screen.

## Video mode warning

Video mode (opt-in; settings, cost warning and a basic frame feed exist, not tested end to end) sends **continuous frames** instead of screenshots taken when something changes. That means:

- much **more data leaves your machine**, including moments you did not think about (notifications, a chat popping up);
- **more cost** on providers that bill by image;
- a higher chance of capturing something sensitive.

You must accept a warning to enable it. An indicator shows while it is on, it switches off after a period of inactivity, your budget caps (session and daily, if you set them) stop the agent, and you choose the frame rate. If you do not need it, leave it off.

## No telemetry

OpenDive ships no telemetry and the setting is not configurable: `telemetry` is permanently `false`. If you ever see network traffic to anything other than your configured providers, model hosts you opted into, or GitHub (for the downloads above), please [report it](https://github.com/georgesmomo/opendive/issues): it is a bug.

## Contact

Privacy or security concerns: see [SECURITY.md](../SECURITY.md) for how to report them privately.
