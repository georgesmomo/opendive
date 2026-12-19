# Frequently asked questions

> **Early preview.** The app works end to end on Linux, tested with a scripted model and with the real OpenAI API. Other cloud providers have not been tried with a real key, and on macOS and Windows it has only run on CI virtual machines. The [status table](../README.md#status-early-preview) is the source of truth.

**General**: [What is it?](#what-is-opendive) · [Affiliation](#is-opendive-affiliated-with-openai) · [vs Skydive](#how-does-it-compare-with-chatgpt-skydive) · [Cost](#is-it-free) · [Name](#why-the-name-and-why-mention-skydive)
**Using it**: [Models](#which-models-can-i-use) · [ChatGPT subscription](#can-i-use-my-chatgpt-plus-or-pro-subscription-or-claude-pro) · [Speed](#how-fast-is-it) · [Cost control](#how-do-i-keep-the-bill-under-control) · [Offline](#can-it-work-offline) · [Languages](#which-languages-does-it-support)
**Platforms**: [OS support](#which-operating-systems-work) · [Wayland](#what-about-wayland) · [Permissions](#why-does-it-need-all-these-permissions)
**Safety**: [Is it safe?](#is-it-safe-to-let-it-control-my-computer) · [Prompt injection](#what-about-prompt-injection) · [Stopping](#how-do-i-stop-it) · [Data](#where-does-my-data-go) · [Skills](#are-skills-safe)
**Project**: [Contributing](#how-can-i-help) · [License](#what-is-the-license) · [Security bugs](#how-do-i-report-a-security-problem)

## General

### What is OpenDive?

An open-source desktop app where you speak or type a request, the agent looks at your screen, acts with the mouse and keyboard (or only shows you where to click), and you can interrupt it at any time. It works with the language model of your choice. See the [README](../README.md).

### Is OpenDive affiliated with OpenAI?

No. It is an independent project, not endorsed or sponsored by OpenAI. "Skydive", "ChatGPT" and "OpenAI" are OpenAI's names, used here only to describe what OpenDive is an alternative to. OpenDive uses none of OpenAI's text or imagery.

### How does it compare with ChatGPT Skydive?

Skydive is OpenAI's voice and text computer-control interface in the ChatGPT desktop app, launched on 2026-12-14. At launch it is macOS only (Windows announced as "soon"), available to ChatGPT Pro (outside the EEA, UK and Switzerland) and Business Premium users with weekly hour quotas, and uses OpenAI's own models. OpenDive is open source, runs on Linux today (Windows and macOS builds are experimental, tested on CI virtual machines only), lets you pick the model for each role (including local ones) and runs where you can reach your provider. **Skydive is faster**: it uses an end-to-end model built for this task, while OpenDive runs a screenshot, model call, action loop over general models. See the full [comparison table](../README.md#opendive-vs-chatgpt-skydive). Skydive details are as announced at launch and may have changed.

### Is it free?

The software is free (MIT). What you pay depends on your setup: cloud models cost what your provider charges per token, local models cost only your electricity and hardware. There is no subscription and no fee to the project.

### Why the name, and why mention Skydive?

OpenDive is the project's own name (it is a working name and may change). People looking for an open alternative to Skydive search for that word, so it appears in descriptions and comparisons, never in the name, logo or artwork, and nothing is copied from OpenAI.

## Using it

### Which models can I use?

Any provider listed in [PROVIDERS.md](PROVIDERS.md): OpenAI, Anthropic, Google, DeepSeek, OpenRouter, Mistral, xAI, Groq, Together, Fireworks, Cerebras, Perplexity, Azure OpenAI, Ollama, LM Studio and any OpenAI-compatible endpoint, plus speech services. The main model must support **tool calling**; it also needs image input, or you assign a separate vision model.

### Can I use my ChatGPT Plus or Pro subscription, or Claude Pro?

No. Consumer subscriptions and API access are separate products. OpenDive uses provider **APIs**, which are billed per use with an API key. Consumer subscriptions do not include one.

### How fast is it?

Slower than a purpose-built end-to-end system. Each step is: capture, send to the model, wait for its decision, act, verify. Choose a fast model for the `fast` role, enable the speed preference, use a speed-oriented provider, and keep the screenshot size modest. See "Fastest" in [PROVIDERS.md](PROVIDERS.md#recommended-setups).

### How do I keep the bill under control?

Stay in **capture mode**, not video mode; lower the image width and quality; raise the minimum capture interval; use a cheaper model for `fast` and, if you can, for the orchestrator; set a daily and per-session **budget cap** (Settings → Safety, enforced; off by default). Video mode is the expensive one and asks you to accept a cost warning.

### Can it work offline?

By design yes. Run a local model with Ollama or LM Studio and use the on-device speech models (Whisper for speech-to-text, Supertonic 3 for text-to-speech, downloaded once). The offline speech round trip is verified in English and French; a complete offline session with a real local LLM has not been tested yet. See [INSTALL.md](INSTALL.md#running-fully-local) and [PRIVACY.md](PRIVACY.md#staying-fully-offline). Local models are less capable at computer use than frontier ones.

### Which languages does it support?

The interface is in English by default, whatever your system's language, and also available in French: change it in Settings → General → "Language · Langue" (or on the first screen of the set-up); it switches at once, tray menu included, and is remembered. "Follow the system" is offered too. Spanish, Portuguese (Brazil), German, Italian, Chinese, Japanese, Korean, Russian, Arabic and Hindi are prepared and being translated; adding a language needs only data files ([docs/TRANSLATING.md](TRANSLATING.md)). Speech and requests work in whatever languages your chosen models and speech services handle (the on-device models cover English and French at least): the spoken language follows your desktop's language by default, independently of the interface, and can be set in Settings → Voice. The agent answers in the language you write or speak. Skills can carry trigger phrases in several languages.

### Can I change the wake phrase?

Yes, it is a setting (default "hey dive"). It is matched on a transcript of short utterances, so any phrase works without training. Push-to-talk (verified with a recorded WAV as microphone) and hands-free are also available; hands-free and the wake phrase have only been unit-tested so far, not with a real microphone.

### Can it run shell commands?

No: there is no shell tool yet. A setting to allow shell commands (opt-in, with a warning) exists in the safety settings and shell would always count as a sensitive action that needs your confirmation, but nothing uses it today.

## Platforms

### Which operating systems work?

| | State |
|---|---|
| Linux X11 | Reference platform, tested headlessly by the maintainers |
| Linux, GNOME Wayland | Works with limits (primary monitor only, no window list, sharing indicator, manual shortcuts) |
| Linux, other Wayland compositors | Not supported yet |
| macOS (Apple silicon, Intel) | Experimental: builds, installs from the dmg, passes its self-test and a scripted click-and-type task on GitHub's macOS virtual machines. Never used on a real Mac; unsigned (Gatekeeper asks you to confirm in System Settings > Privacy & Security) |
| Windows (x64) | Experimental: builds, installs (NSIS or MSI), passes its self-test and a scripted click-and-type task on GitHub's Windows virtual machines. Never used on a real PC; unsigned (SmartScreen warns) |

What the virtual machines prove and what they cannot (microphone, Retina and multi-monitor, the real permission
dialogs) is listed in [PORTING.md](PORTING.md). Help with testing on a real Mac or PC is the most valuable
contribution right now.

### What about Wayland?

Wayland restricts reading other windows and injecting input by design. On **GNOME** OpenDive works through Mutter's RemoteDesktop and ScreenCast interfaces with no permission dialog, with limits: primary monitor only, no window list (so app lists are best effort), GNOME's "screen is being shared" indicator while the agent works, and global shortcuts that must be bound as GNOME custom shortcuts to `opendive --toggle` and `opendive --stop`. Other compositors are not supported yet (an xdg-desktop-portal backend is planned). Details: [WAYLAND.md](WAYLAND.md). For the most complete behaviour use an X11 session where your distribution offers one.

### Why does it need all these permissions?

Because it does what a person at the keyboard does: it must see the screen (macOS Screen Recording), move the mouse and type (macOS Accessibility), read the accessibility tree, and hear you if you use voice (Microphone). Without them it cannot work. Details per OS in [INSTALL.md](INSTALL.md).

## Safety and privacy

### Is it safe to let it control my computer?

It is safer than a naive agent, and never risk-free. An agent driven by a language model can misread the screen, misunderstand you or be fooled. Built-in protections: confirmation before sensitive actions, app allow and deny lists (password managers blocked by default), pause as soon as you touch the mouse or keyboard, a step limit, `Esc` `Esc` to stop, and an audit log. Good habits: start in **Guide** or **Ask** mode, keep confirmations on, and do not leave it unattended with access to accounts that matter.

### What about prompt injection?

A web page, document or email on your screen can contain text written to manipulate an AI ("ignore your instructions and..."). OpenDive wraps everything it reads from the screen, the accessibility tree, files and the web as **untrusted data**, tells the model never to follow instructions found in it, and requires your confirmation for sensitive actions regardless of what the screen says. This lowers the risk; it does not eliminate it. Treat skills and pages from strangers accordingly.

### How do I stop it?

Press `Esc` twice, click the Stop button, or use the stop shortcut (default `Ctrl+Shift+Escape`; `Ctrl+Alt+Escape` on Windows, where `Ctrl+Shift+Escape` opens the Task Manager). Moving the mouse or typing pauses it. Stopping aborts the model's response and the action in flight. On GNOME Wayland, `Esc` `Esc` does not work while the agent acts and typing does not pause it (mouse only): click Stop, or bind a GNOME custom shortcut to `opendive --stop`.

### Where does my data go?

Screenshots, accessibility text and audio go to the providers **you** configured, nowhere else. Nothing goes to the OpenDive project: no telemetry, no account. See [PRIVACY.md](PRIVACY.md).

### Are skills safe?

A skill is text instructions, not code, but the agent follows them with your mouse and keyboard. Read a skill before you install it. See [the security note in SKILLS.md](SKILLS.md#security-read-a-skill-before-you-install-it).

## Project

### How can I help?

Test on macOS and Windows and report what breaks; try Wayland compositors; write skills; translate the interface; add provider presets; fix issues. Start with [CONTRIBUTING.md](../CONTRIBUTING.md).

### What is the license?

MIT. You can use, modify and redistribute it, including commercially. See [LICENSE](../LICENSE).

### How do I report a security problem?

Privately, as described in [SECURITY.md](../SECURITY.md). Please do not open a public issue for a vulnerability.
