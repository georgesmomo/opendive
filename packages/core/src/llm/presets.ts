/**
 * Provider presets: default base URL, key requirements, roles and *suggested* model ids.
 *
 * Suggested models are only a fallback shown when live discovery (`listModels`) fails; the app never
 * depends on them. They are plausible ids as of late 2026 and may age: that is fine by design.
 *
 * ADDING A PROVIDER that speaks the OpenAI chat-completions dialect is one entry in `PRESETS`
 * (kind + label + defaultBaseUrl + roles). No router change is needed: every kind without a
 * dedicated AI SDK package is served by `@ai-sdk/openai-compatible`. The kind itself must also be
 * added to `ProviderKind` in contracts/settings.ts (or use the generic `openai-compatible`).
 */
import type { ProviderPreset } from '../contracts/llm';
import type { ProviderKind } from '../contracts/settings';

type Role = ProviderPreset['roles'][number];
const CHAT: Role[] = ['orchestrator', 'vision', 'fast'];
const CHAT_RT: Role[] = [...CHAT, 'realtime'];
const AUDIO: Role[] = ['stt', 'tts'];

export const PRESETS: ProviderPreset[] = [
  {
    kind: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    needsApiKey: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    roles: [...CHAT_RT, ...AUDIO],
    suggestedModels: {
      orchestrator: ['gpt-5.5', 'gpt-5.4', 'gpt-4.1'],
      vision: ['gpt-5.5', 'gpt-5.4', 'gpt-4o'],
      fast: ['gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-4.1-mini'],
      realtime: ['gpt-realtime'],
      stt: ['gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'whisper-1'],
      tts: ['gpt-4o-mini-tts', 'tts-1'],
    },
  },
  {
    kind: 'anthropic',
    label: 'Anthropic (Claude)',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    needsApiKey: true,
    keyUrl: 'https://console.anthropic.com/settings/keys',
    roles: CHAT,
    suggestedModels: {
      orchestrator: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-4-6'],
      vision: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-4-6'],
      fast: ['claude-haiku-5-5', 'claude-haiku-4-5'],
    },
  },
  {
    kind: 'google',
    label: 'Google (Gemini)',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    needsApiKey: true,
    keyUrl: 'https://aistudio.google.com/apikey',
    roles: [...CHAT_RT, 'stt', 'tts'],
    suggestedModels: {
      orchestrator: ['gemini-3.5-flash', 'gemini-3.1-pro-preview', 'gemini-2.5-pro'],
      vision: ['gemini-3.5-flash', 'gemini-3.1-pro-preview', 'gemini-2.5-flash'],
      fast: ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-flash-lite-latest'],
      realtime: ['gemini-2.5-flash-native-audio-latest'],
    },
  },
  {
    kind: 'deepseek',
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com',
    needsApiKey: true,
    keyUrl: 'https://platform.deepseek.com/api_keys',
    // Text-only models: usable as orchestrator/fast, a separate vision model reads screenshots.
    roles: ['orchestrator', 'fast'],
    suggestedModels: {
      orchestrator: ['deepseek-v4-pro', 'deepseek-v4-flash'],
      fast: ['deepseek-v4-flash'],
    },
  },
  {
    kind: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    needsApiKey: true,
    keyUrl: 'https://openrouter.ai/keys',
    roles: CHAT,
    suggestedModels: {
      orchestrator: ['anthropic/claude-sonnet-5.5', 'openai/gpt-5.5', 'google/gemini-3.5-flash'],
      vision: ['anthropic/claude-sonnet-5.5', 'openai/gpt-5.5', 'google/gemini-3.5-flash'],
      fast: ['google/gemini-3.5-flash-lite', 'openai/gpt-5.4-mini', 'deepseek/deepseek-v4-flash'],
    },
  },
  {
    kind: 'ollama',
    label: 'Ollama (local)',
    // OpenAI-compatible route; model discovery derives the host (/api/tags) from this URL.
    defaultBaseUrl: 'http://localhost:11434/v1',
    needsApiKey: false,
    keyUrl: 'https://ollama.com/download',
    roles: CHAT,
    local: true,
    suggestedModels: {
      orchestrator: ['qwen3:8b', 'llama3.3', 'gpt-oss:20b'],
      vision: ['qwen3-vl:8b', 'gemma3:12b', 'llama3.2-vision'],
      fast: ['qwen3:4b', 'gemma3:4b', 'llama3.2:3b'],
    },
  },
  {
    kind: 'lmstudio',
    label: 'LM Studio (local)',
    defaultBaseUrl: 'http://localhost:1234/v1',
    needsApiKey: false,
    keyUrl: 'https://lmstudio.ai/download',
    roles: CHAT,
    local: true,
    suggestedModels: {},
  },
  {
    kind: 'mistral',
    label: 'Mistral AI',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    needsApiKey: true,
    keyUrl: 'https://console.mistral.ai/api-keys',
    roles: [...CHAT, 'stt'],
    suggestedModels: {
      orchestrator: ['mistral-large-latest', 'mistral-medium-latest'],
      vision: ['mistral-medium-latest', 'mistral-large-latest'],
      fast: ['mistral-small-latest', 'ministral-8b-latest'],
      stt: ['voxtral-mini-latest'],
    },
  },
  {
    kind: 'xai',
    label: 'xAI (Grok)',
    defaultBaseUrl: 'https://api.x.ai/v1',
    needsApiKey: true,
    keyUrl: 'https://console.x.ai',
    roles: CHAT,
    suggestedModels: {
      orchestrator: ['grok-4.3', 'grok-4.20-reasoning'],
      vision: ['grok-4.3', 'grok-4.20-reasoning'],
      fast: ['grok-4.20-non-reasoning', 'grok-3-mini'],
    },
  },
  {
    kind: 'groq',
    label: 'Groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    needsApiKey: true,
    keyUrl: 'https://console.groq.com/keys',
    roles: [...CHAT, ...AUDIO],
    suggestedModels: {
      orchestrator: ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'],
      vision: ['meta-llama/llama-4-scout-17b-16e-instruct'],
      fast: ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'],
      stt: ['whisper-large-v3-turbo', 'whisper-large-v3'],
      tts: ['canopylabs/orpheus-v1-english'],
    },
  },
  {
    kind: 'together',
    label: 'Together AI',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    needsApiKey: true,
    keyUrl: 'https://api.together.ai/settings/api-keys',
    roles: CHAT,
    suggestedModels: {
      orchestrator: ['meta-llama/Llama-3.3-70B-Instruct-Turbo', 'Qwen/Qwen3-235B-A22B-Instruct-2507-tput'],
      vision: ['Qwen/Qwen2.5-VL-72B-Instruct', 'meta-llama/Llama-4-Scout-17B-16E-Instruct'],
      fast: ['meta-llama/Llama-3.2-3B-Instruct-Turbo'],
    },
  },
  {
    kind: 'fireworks',
    label: 'Fireworks AI',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
    needsApiKey: true,
    keyUrl: 'https://app.fireworks.ai/settings/users/api-keys',
    roles: CHAT,
    suggestedModels: {
      orchestrator: ['accounts/fireworks/models/llama-v3p3-70b-instruct', 'accounts/fireworks/models/qwen3-235b-a22b'],
      vision: ['accounts/fireworks/models/qwen2p5-vl-32b-instruct'],
      fast: ['accounts/fireworks/models/llama-v3p1-8b-instruct'],
    },
  },
  {
    kind: 'cerebras',
    label: 'Cerebras',
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
    needsApiKey: true,
    keyUrl: 'https://cloud.cerebras.ai',
    roles: ['orchestrator', 'fast'],
    suggestedModels: {
      orchestrator: ['gpt-oss-120b', 'llama-3.3-70b'],
      fast: ['llama3.1-8b', 'gpt-oss-120b'],
    },
  },
  {
    kind: 'perplexity',
    label: 'Perplexity',
    defaultBaseUrl: 'https://api.perplexity.ai',
    needsApiKey: true,
    keyUrl: 'https://www.perplexity.ai/settings/api',
    // No tool calling: not suitable as orchestrator, handy as a web-aware "fast" model.
    roles: ['fast'],
    suggestedModels: { fast: ['sonar', 'sonar-pro'] },
  },
  {
    kind: 'azure-openai',
    label: 'Azure OpenAI',
    // Either `extra.resourceName` or a baseUrl is required; `model` is the deployment name.
    defaultBaseUrl: undefined,
    needsApiKey: true,
    keyUrl: 'https://portal.azure.com/#view/Microsoft_Azure_ProjectOxford/CognitiveServicesHub/~/OpenAI',
    roles: CHAT,
    suggestedModels: {},
  },
  {
    kind: 'bedrock',
    label: 'Amazon Bedrock',
    needsApiKey: true,
    roles: CHAT,
    unavailable: 'Amazon Bedrock is not supported yet. Use OpenRouter or an OpenAI-compatible gateway in the meantime.',
  },
  {
    kind: 'vertex',
    label: 'Google Vertex AI',
    needsApiKey: true,
    roles: CHAT,
    unavailable: 'Google Vertex AI is not supported yet. Use the Google (Gemini) provider with an API key in the meantime.',
  },
  {
    kind: 'elevenlabs',
    label: 'ElevenLabs',
    defaultBaseUrl: 'https://api.elevenlabs.io',
    needsApiKey: true,
    keyUrl: 'https://elevenlabs.io/app/settings/api-keys',
    roles: AUDIO,
    suggestedModels: { stt: ['scribe_v1'], tts: ['eleven_flash_v2_5', 'eleven_multilingual_v2'] },
  },
  {
    kind: 'deepgram',
    label: 'Deepgram',
    defaultBaseUrl: 'https://api.deepgram.com',
    needsApiKey: true,
    keyUrl: 'https://console.deepgram.com',
    roles: AUDIO,
    suggestedModels: { stt: ['nova-3'], tts: ['aura-2-thalia-en'] },
  },
  {
    kind: 'cartesia',
    label: 'Cartesia',
    defaultBaseUrl: 'https://api.cartesia.ai',
    needsApiKey: true,
    keyUrl: 'https://play.cartesia.ai/keys',
    roles: AUDIO,
    suggestedModels: { stt: ['ink-whisper'], tts: ['sonic-3'] },
  },
  {
    kind: 'openai-compatible',
    // Also the default name of the provider the user creates (shown in sentences in every language):
    // keep it language-neutral; the card subtitle explains "any base URL" in the user's language.
    label: 'OpenAI-compatible',
    // Groq, Together, Fireworks, Cerebras, vLLM, LM Studio, LiteLLM, llama.cpp, Ollama's /v1, …
    needsApiKey: false,
    roles: [...CHAT_RT, ...AUDIO],
    suggestedModels: {},
  },
  {
    kind: 'local',
    label: 'On-device (offline)',
    needsApiKey: false,
    roles: AUDIO,
    local: true,
    // Ids of the downloadable models managed by the native audio layer (crates/od-audio).
    suggestedModels: { stt: ['whisper-base', 'whisper-tiny', 'whisper-small'], tts: ['supertonic-3'] },
  },
];

const BY_KIND = new Map<ProviderKind, ProviderPreset>(PRESETS.map((p) => [p.kind, p]));

export function getPreset(kind: ProviderKind): ProviderPreset | undefined {
  return BY_KIND.get(kind);
}

/** True when the kind can serve chat / tool calling requests through `languageModel()`. */
export function isChatKind(kind: ProviderKind): boolean {
  const p = BY_KIND.get(kind);
  if (!p) return true; // unknown custom kinds are treated as OpenAI-compatible
  return p.roles.some((r) => r === 'orchestrator' || r === 'vision' || r === 'fast');
}
