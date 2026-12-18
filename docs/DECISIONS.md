# Decisions validated by the project owner (2026-12-17)

| Topic | Choice |
|-------|--------|
| Name | OpenDive (working name; positioned as an open-source Skydive alternative in README/SEO, without using the trademark in the name) |
| License | MIT |
| Platforms | macOS, Windows, Linux X11 (Wayland best effort — the dev machine is GNOME Wayland) |
| Desktop shell | Tauri v2 |
| Runtime | TypeScript agent + Rust native layer, single installer |
| LLM layer | Vercel AI SDK + generic OpenAI-compatible adapter |
| Providers | OpenAI, Anthropic, Google, DeepSeek, OpenRouter, Ollama/LM Studio, OpenAI-compatible, Mistral, xAI, Azure/Bedrock/Vertex — "and many others" (Groq, Together, Fireworks, Cerebras, Perplexity…) |
| Voice engines | Realtime native + STT→LLM→TTS pipeline |
| STT | local Whisper, Whisper APIs (OpenAI, Groq), Deepgram |
| TTS | Kokoro/Piper local, OpenAI TTS, ElevenLabs, OS voices |
| Listening trigger | push-to-talk, hands-free (VAD), wake word — **the wake phrase must be user-editable** |
| Capture | adaptive capture by default; user-tunable frequency; video streaming opt-in with cost warning, indicator, auto-off, adjustable fps |
| Perception | accessibility tree + Set-of-Marks/OCR (no local grounding model for now) |
| Skills | SKILL.md folders (open Agent Skills format + extensions); creation by editor, by conversation, by demonstration, import, community catalog; triggers: automatic, by name, per-skill hotkey; per-skill params, models, apps, autonomy (no executable scripts) |
| Storage | SQLite, OS keychain, settings export/import |
| UI | React + TypeScript + Tailwind + shadcn/ui |
| Languages | **English by default**, French, community translations |
| Distribution | GitHub Releases, signed auto-update, Homebrew/winget/Flathub, code signing — owner also asked for an **npm install path** (`npx opendive`) |

## Feature priorities

**MVP**: global hotkey, floating panel + tray, voice and text in one session, shortcut editor,
live transcript + history, barge-in, streaming TTS, optimised capture mode + tunable frequency,
mouse/keyboard/scroll/drag, launch and switch apps, cursor speed, post-action verification,
visible agent cursor, Ask mode, pause on mouse move, stop (Esc×2, button, shortcut),
confirmation before sensitive actions, app allow/deny lists, audit log, prompt-injection
protection, per-role models, connection test + model discovery, separate model/cursor speed,
custom instructions, skills engine + editor, onboarding, OS permissions wizard, no telemetry.

**V1**: themes, act-while-speaking, multi-monitor, files/clipboard, shell commands (opt-in),
video streaming mode, annotations, Guide mode, dry-run preview, blackout zones, PII masking,
presets, provider fallback, live cost + budget cap, skills from conversation, skill
params/models/apps, skill import, MCP client, 100 % local mode, auto-update.

**V2**: addressee detection, long-term memory, record-by-demonstration, community skill catalog,
scheduled skills, local API + CLI.
