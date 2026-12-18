# Providers and models

OpenDive is not tied to one model vendor. You add one or more **providers** (a service with a base URL and, usually, an API key), then assign a **model** from a provider to each **role**.

> **Early preview.** The provider layer and the settings screens that expose it are tested against a mock OpenAI-compatible server and, since December 2026, against the **real OpenAI API** (role tests and real tasks in the sandboxed app, see "Tested with real models" below). Other cloud providers have not been tried with a real key yet, so expect rough edges there; please report them. Provider fallback exists in the router and can be edited in settings, but the agent loop does not use it yet.

## Role-aware model choice

Not every model can play every role: a realtime speech-to-speech model (`gpt-realtime-*`), a transcription model or an image model cannot answer the chat requests the orchestrator sends. OpenDive classifies every model id (chat, vision input, tool calling, reasoning, speech-to-text, text-to-speech, realtime, audio chat, web search, image/video generation, embedding, moderation) from provider knowledge where it has some (the OpenAI model table shipped with the AI SDK, capability data returned by OpenRouter, Ollama, Anthropic, LM Studio…) and from the id otherwise.

- Each role picker lists only the models that can play that role, **recommended first** with a short reason ("Default pick for this provider", "Reads screenshots and calls tools", "Quick and cheap"…). Expensive or special-purpose variants (`*-pro`, `*-codex`, `*-search*`, `*-healthcare`, dated snapshots, the smallest tiers for the orchestrator) are listed as "also works" with the reason. Unknown ids are "not verified": selectable, never recommended. **Show all models** reveals the incompatible ones with the reason, and any id can be typed by hand.
- Adding a provider (first-run wizard or Settings → Providers) fills every empty or unusable role with that provider's recommended models; after a successful connection test the picks are checked against the models the account really has.
- A saved setting that binds a chat role to a model that cannot play it shows a warning in the panel and in Settings → Models with a one-click fix, and a task started anyway stops immediately with the same explanation (no network call).
- **Test** (Settings → Models, per role) sends one tiny real request: a forced tool call for the orchestrator, a small red image for the vision role ("what colour?"), a one-word answer for the fast role. It reports success with latency and cost, or the provider's error in plain words. Speech roles are tested from the Voice page.

### OpenAI defaults

Checked against OpenAI's model and pricing pages (December 2026). The GPT-6 family comes in tiers: **Luna** (cheapest, $0.10 / $0.50 per million tokens in / out, weaker at tool use), **Terra** (balanced, $1 / $5), **Sol** (stronger, recommended by OpenAI for computer use, $2 / $10) and **Astra** (top tier, $8–10 / $40–50).

| Role | Default | Why |
|------|---------|-----|
| orchestrator | `gpt-6.1-terra` | Images + tools + reasoning at a price that suits a screenshot loop; verified on real tasks. `gpt-6.2-sol` is the recommended stronger option. |
| vision | same as orchestrator | Terra reads screenshots itself. |
| fast | `gpt-5.4-mini` | Quick, cheap ($0.75 / $4.50), reliable tool calls; verified on real tasks. |
| realtime | `gpt-realtime-mini` | Cheapest realtime voice model. |
| stt | `gpt-4o-mini-transcribe` | Accurate and cheap. |
| tts | `gpt-4o-mini-tts` | Natural voice, cheap. |

When a default is not available to the account, the next model of the preference list that is takes its place. With OpenAI, requests are sent with `store: false`: screenshots are not kept by OpenAI's Responses storage.

### Cost accounting

Prices of current OpenAI, Anthropic, Google and DeepSeek models are built in (USD per million tokens, list price; cached-input discounts are not subtracted, so estimates err on the high side). A model whose price is unknown is shown as "price unknown", never as free, and the panel says once per task that its cost cannot count against the budget cap.

## Roles

| Role | Used for | Needs |
|------|----------|-------|
| **orchestrator** | Understanding the request, planning, calling tools. The most important choice. | Tool calling (function calling) |
| **vision** | Reading screenshots and locating elements. Leave empty to use the orchestrator when it accepts images. | Image input |
| **fast** | Small decisions and summaries. Leave empty to use the orchestrator. | Speed and low cost |
| **realtime** | Optional speech-to-speech engine that talks and calls tools natively. **Not implemented yet** (interface only; the option is greyed out in the voice settings). Leave empty: the speech pipeline is used. | A realtime audio API |
| **stt** | Speech-to-text for the pipeline engine | Any speech-to-text service |
| **tts** | Text-to-speech for the pipeline engine | Any text-to-speech service |

If the orchestrator is a text-only model, screenshots go to the vision role, which returns a description and element coordinates. This "two-model mode" lets you use a strong text-only reasoning model.

## Supported providers

What each provider can be assigned to (from the built-in presets). "Chat" means orchestrator, vision and fast subject to the model's own abilities: a model that cannot see images cannot be the vision role.

| Provider | Chat roles | Realtime | STT | TTS | Needs a key | Notes |
|----------|-----------|----------|-----|-----|-------------|-------|
| OpenAI | yes | yes | yes | yes | yes | Responses API by default; Chat Completions for custom gateways. |
| Anthropic (Claude) | yes | | | | yes | |
| Google (Gemini) | yes | yes | yes | yes | yes | |
| DeepSeek | orchestrator, fast | | | | yes | Text-only models: pair with a vision model. |
| OpenRouter | yes | | | | yes | One key, many vendors' models. |
| Mistral | yes | | yes | | yes | |
| xAI (Grok) | yes | | | | yes | |
| Groq | yes | | yes | yes | yes | Fast hosting of open models; Whisper. |
| Together AI | yes | | | | yes | |
| Fireworks AI | yes | | | | yes | |
| Cerebras | orchestrator, fast | | | | yes | Very fast; text-only models. |
| Perplexity | fast only | | | | yes | No tool calling, so not an orchestrator. |
| Azure OpenAI | yes | | | | yes | Needs your resource name or base URL; the model is your deployment name. |
| **Ollama (local)** | yes | | | | no | `http://localhost:11434/v1` |
| **LM Studio (local)** | yes | | | | no | `http://localhost:1234/v1` |
| ElevenLabs | | | yes | yes | yes | Speech only. |
| Deepgram | | | yes | yes | yes | Speech only. |
| Cartesia | | | yes | yes | yes | Speech only. |
| **OpenAI-compatible** | yes | yes | yes | yes | optional | Any base URL; see below. |
| **On-device (offline)** | | | yes | yes | no | Whisper tiny, base or small (speech-to-text), Supertonic 3 (text-to-speech), Silero VAD; downloaded on demand. Kokoro and Piper were dropped (no French, poor quality in the current runtime). |
| Amazon Bedrock | | | | | | Recognised but **not supported yet**. Use OpenRouter or an OpenAI-compatible gateway. |
| Google Vertex AI | | | | | | Recognised but **not supported yet**. Use the Google (Gemini) provider with an API key. |

The source of truth is [`packages/core/src/llm/presets.ts`](../packages/core/src/llm/presets.ts); if this table and that file disagree, the file is right.

Speech services in the pipeline: speech-to-text through OpenAI-compatible transcription endpoints (OpenAI, Groq and the other providers marked "STT" that expose one) or Deepgram; text-to-speech through OpenAI-compatible speech endpoints or ElevenLabs; or on-device. There are no OS voices.

**Text-only models.** DeepSeek's models do not accept images. Use one as the orchestrator and set a **separate vision model** (Models page → Vision) from a provider whose model reads images; the vision model describes the screen for the orchestrator. If you leave the vision role empty with a text-only orchestrator, the app warns you and the agent only gets the accessibility tree.

Models are **discovered live** from each provider (its model-list endpoint) after you test the connection. The preset only carries a few suggestions, shown when discovery fails, and they age: always prefer what the provider's list shows today.

## Adding any OpenAI-compatible endpoint

Many services and servers speak the OpenAI chat-completions API: vLLM, LiteLLM, llama.cpp's server, text-generation-webui, LocalAI, Jan, corporate gateways, and most hosted inference platforms.

1. Add a provider of type **OpenAI-compatible (any base URL)**.
2. Set the **base URL** to the server's API root, usually ending in `/v1` (for example `http://localhost:8000/v1`).
3. Paste an API key if the server wants one; leave it empty otherwise.
4. Optionally add custom **headers** (for gateways that need one).
5. **Test the connection.** If the server exposes `/models`, OpenDive lists them; if not, type the model id by hand.
6. Assign it to roles. Pick a model that supports tool calling for the orchestrator, and image input for vision.

You can also point a **built-in** provider at a proxy or gateway by changing its base URL (for example to log or cache requests).

## Adding a provider preset in code

If a provider speaks the OpenAI dialect, a preset is a few lines and needs no router change.

1. **Kind.** Add the new kind to `ProviderKind` in `packages/core/src/contracts/settings.ts` and to the matching enum in `packages/core/src/settings/schema.ts`. Contract changes are shared by every module, so [open an issue first](../CONTRIBUTING.md#shared-contracts).
2. **Preset.** Add an entry to `PRESETS` in `packages/core/src/llm/presets.ts`: `kind`, `label`, `defaultBaseUrl`, `needsApiKey`, `keyUrl`, which `roles` it can serve, and optionally `suggestedModels` and `local: true`.
3. **Adapter.** Providers without a dedicated AI SDK package are served by the generic OpenAI-compatible adapter automatically. Only add a builder in `packages/core/src/llm/factory.ts` if the provider needs its own SDK.
4. **Tests.** Cover model discovery and the connection test against a fake HTTP endpoint (the repository has a mock LLM server in `packages/core/test/support/`).
5. **Rules for profiles (optional).** To make the ready-made profiles (economy, quality, fast, local) consider it, add match rules in `packages/core/src/settings/presets.ts`.

Details and the review checklist are in [CONTRIBUTING.md](../CONTRIBUTING.md#adding-a-provider-preset).

## Recommended setups

Model names change every few months, so these describe what to look for, not which id to type. In the app, the profiles (economy, quality, fast, local) pick current models from the providers you enabled.

### Best quality

- **Orchestrator**: the strongest frontier model you have access to from a major vendor, with tool calling and image input, so you can leave the vision role empty. A "medium" or "high" reasoning setting helps on multi-step tasks and costs more.
- **Fast**: the vendor's small tier of the same family.
- **Speech**: a cloud speech-to-text with good accuracy for your language, and a natural cloud text-to-speech voice.
- Keep confirmations on; strong models are better at the work, not immune to mistakes.

### Cheapest

- **Orchestrator**: a low-cost, tool-capable model. DeepSeek, Gemini Flash-class and "mini" tiers are the usual candidates. If it is text-only, add a cheap **vision** model.
- Stay in **capture mode** (never video), reduce `maxWidth` and image quality, and increase the minimum capture interval.
- Set a **budget cap** (Settings → Safety; per session and per day, enforced).
- Use local speech models (free) for voice.

### Fully local

- **Orchestrator**: a local model served by Ollama or LM Studio that supports tool calling.
- **Vision**: a local vision-language model. If your orchestrator is text-only, this role is mandatory.
- **Speech**: the On-device engines (Whisper for speech-to-text, Supertonic 3 for text-to-speech).
- Expect slower and less reliable results than frontier cloud models; larger local models do noticeably better, and a GPU matters. See [INSTALL.md](INSTALL.md#running-fully-local) and [PRIVACY.md](PRIVACY.md#staying-fully-offline).

### Fastest

- **Orchestrator and fast**: a speed-oriented host (Groq, Cerebras) running a capable open model, or a "flash" or "mini" tier from a major vendor. Set the speed option to prefer the fast model and lower reasoning effort.
- **Vision**: a small, quick vision-capable model.
- **Voice**: cloud speech-to-text and text-to-speech with low latency (the realtime speech-to-speech engine is not implemented yet).
- Speed costs capability on hard tasks; use the fast setup for simple, repetitive actions.

## Troubleshooting

- **"Model does not support tools"**: pick another orchestrator; computer use needs tool calling.
- **The agent ignores the screenshot**: the orchestrator cannot read images. Set a vision model.
- **Connection test fails with 401 or 403**: wrong key, or the key lacks access to that model.
- **Connection works but the model list is empty**: the server has no `/models` route; type the model id manually.
- **Local server unreachable**: check it is running and listening on the URL you gave; inside containers or WSL, `localhost` may not be your host.
