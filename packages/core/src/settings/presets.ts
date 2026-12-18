/**
 * "Ready-made profiles": propose role bindings from the providers the user enabled and the models
 * discovered on them. Pure and data-driven: a preset is a list of preference rules per role.
 *
 * Model ids move fast, so rules match model *families* by regex against the discovered list. A rule's
 * `fallback` id is only used when nothing was discovered for that provider (model listing failed).
 */
import type { ModelInfo } from '../contracts/llm';
import type { ModelBinding, ProviderConfig, ProviderKind, RoleSettings, SttBinding, TtsBinding } from '../contracts/settings';

export type PresetRole = 'orchestrator' | 'vision' | 'fast' | 'stt' | 'tts';
export type PresetId = 'economy' | 'quality' | 'fast' | 'local';

export interface PresetResult {
  /** Only the roles that could be filled; spread it over `settings.roles` (or use `updateSettings`). */
  roles: Partial<RoleSettings>;
  /** Roles the preset wants but has no enabled provider/model for (the UI tells the user what to add). */
  missing: PresetRole[];
}

export interface RolePreset {
  id: PresetId;
  label: string;
  description: string;
  apply(providers: ProviderConfig[], models: ModelInfo[]): PresetResult;
}

interface Rule {
  kind: ProviderKind;
  match: RegExp;
  exclude?: RegExp;
  fallback?: string;
}

type Rules = Record<PresetRole, Rule[]>;

const r = (kind: ProviderKind, match: RegExp, fallback?: string, exclude?: RegExp): Rule => ({
  kind, match, ...(fallback ? { fallback } : {}), ...(exclude ? { exclude } : {}),
});

const NOT_CHAT = /embed|whisper|tts|transcribe|moderation|dall-e|image|rerank|guard|realtime|native-audio|gpt-live|gpt-audio|audio-preview|search/i;
const NOT_GENERAL = /gpt-[\d.]+(-[a-z]+)?-pro([-/]|$)|^o\d+-pro|codex|healthcare|-\d{4}-\d{2}-\d{2}$/i;
const SMALL_LOCAL = /(^|[^\d.])[1-8]b\b|mini|small|tiny|lite/i;
const VISION_LOCAL = /(^|[^a-z])vl|vision|llava|gemma-?3|minicpm-v|llama-?4|pixtral|moondream/i;
const CHAT_LOCAL = /qwen|llama|mistral|gemma|gpt-oss|phi|granite|deepseek|glm/i;

const PRESETS: Array<{ id: PresetId; label: string; description: string; rules: Rules }> = [
  {
    id: 'economy',
    label: 'Economy',
    description: 'Cheapest capable models; good for everyday tasks.',
    rules: {
      orchestrator: [
        r('deepseek', /chat|v\d/i, 'deepseek-chat'),
        r('google', /flash/i, 'gemini-flash-latest', /lite/i),
        r('openai', /mini/i),
        r('anthropic', /haiku/i),
        r('mistral', /small/i),
        r('groq', /gpt-oss|llama|qwen/i),
        r('openrouter', /deepseek|flash|mini|haiku/i),
      ],
      vision: [r('google', /flash/i, 'gemini-flash-latest', /lite/i), r('openai', /mini/i), r('anthropic', /haiku/i)],
      fast: [r('google', /flash/i, 'gemini-flash-latest'), r('openai', /nano|mini/i), r('anthropic', /haiku/i), r('groq', /8b|instant|gpt-oss/i), r('deepseek', /chat/i, 'deepseek-chat')],
      stt: [r('local', /whisper/i), r('groq', /whisper/i, 'whisper-large-v3-turbo'), r('openai', /transcribe|whisper/i, 'whisper-1'), r('deepgram', /nova/i)],
      tts: [r('local', /supertonic|kokoro|piper/i), r('openai', /tts/i), r('elevenlabs', /flash|turbo/i)],
    },
  },
  {
    id: 'quality',
    label: 'Quality',
    description: 'Strongest available models; best results on hard tasks, higher cost.',
    rules: {
      orchestrator: [
        r('anthropic', /sonnet/i),
        r('openai', /^gpt-\d+(\.\d+)?-sol$/i),
        r('openai', /^gpt-5|^o\d/i, undefined, /mini|nano|chat|codex|luna/i),
        r('google', /pro/i, 'gemini-pro-latest'),
        r('anthropic', /opus/i),
        r('xai', /grok-\d/i, undefined, /mini|fast/i),
        r('deepseek', /reasoner|chat/i, 'deepseek-chat'),
        r('openrouter', /sonnet|gpt-5|gemini.*pro/i),
      ],
      vision: [r('anthropic', /sonnet/i), r('openai', /^gpt-\d+(\.\d+)?-sol$/i), r('openai', /^gpt-5|^gpt-4\.1/i, undefined, /mini|nano|chat|codex|luna/i), r('google', /pro/i, 'gemini-pro-latest')],
      fast: [r('anthropic', /haiku/i), r('openai', /mini/i), r('google', /flash/i, 'gemini-flash-latest')],
      stt: [r('openai', /transcribe|whisper/i, 'whisper-1'), r('deepgram', /nova/i), r('groq', /whisper-large-v3$/i), r('local', /whisper/i)],
      tts: [r('elevenlabs', /multilingual|v3|turbo|flash/i), r('openai', /tts/i), r('cartesia', /sonic/i), r('local', /supertonic|kokoro|piper/i)],
    },
  },
  {
    id: 'fast',
    label: 'Fast',
    description: 'Lowest latency: speed-oriented hosts and small models.',
    rules: {
      orchestrator: [
        r('groq', /gpt-oss-120b|70b|versatile|qwen/i),
        r('cerebras', /gpt-oss|llama|qwen/i),
        r('google', /flash/i, 'gemini-flash-latest', /lite/i),
        r('openai', /mini/i),
        r('anthropic', /haiku/i),
        r('deepseek', /chat/i, 'deepseek-chat'),
      ],
      vision: [r('google', /flash/i, 'gemini-flash-latest'), r('openai', /mini/i), r('anthropic', /haiku/i), r('groq', /vision|scout|maverick|llama-?4/i)],
      fast: [r('groq', /8b|instant|gpt-oss-20b/i), r('cerebras', /8b|llama/i), r('google', /flash/i, 'gemini-flash-latest'), r('openai', /nano|mini/i), r('anthropic', /haiku/i)],
      stt: [r('groq', /whisper/i, 'whisper-large-v3-turbo'), r('deepgram', /nova/i), r('openai', /transcribe|whisper/i, 'whisper-1'), r('local', /whisper/i)],
      tts: [r('elevenlabs', /flash|turbo/i), r('cartesia', /sonic/i), r('openai', /tts/i), r('local', /supertonic|kokoro|piper/i)],
    },
  },
  {
    id: 'local',
    label: '100 % local',
    description: 'Everything runs on your machine; nothing leaves it.',
    rules: {
      orchestrator: [r('ollama', CHAT_LOCAL, undefined, VISION_LOCAL), r('lmstudio', CHAT_LOCAL, undefined, VISION_LOCAL), r('ollama', CHAT_LOCAL), r('lmstudio', CHAT_LOCAL)],
      vision: [r('ollama', VISION_LOCAL), r('lmstudio', VISION_LOCAL)],
      fast: [r('ollama', SMALL_LOCAL), r('lmstudio', SMALL_LOCAL)],
      stt: [r('local', /whisper/i)],
      tts: [r('local', /supertonic|kokoro|piper/i)],
    },
  },
];

function pickModel(role: PresetRole, rules: Rule[], providers: ProviderConfig[], models: ModelInfo[]): ModelInfo | { providerId: string; id: string } | null {
  for (const rule of rules) {
    for (const p of providers) {
      if (!p.enabled || p.kind !== rule.kind) continue;
      const own = models.filter((m) => m.providerId === p.id);
      if (own.length === 0) {
        if (rule.fallback) return { providerId: p.id, id: rule.fallback };
        continue;
      }
      const ok = own.filter((m) => fits(role, m, rule));
      ok.sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
      if (ok[0]) return ok[0];
    }
  }
  return null;
}

function fits(role: PresetRole, m: ModelInfo, rule: Rule): boolean {
  const c = m.capabilities;
  if (!rule.match.test(m.id) || (rule.exclude && rule.exclude.test(m.id))) return false;
  if (role === 'stt') return c.stt !== false;
  if (role === 'tts') return c.tts !== false;
  if (NOT_CHAT.test(m.id) || c.stt === true || c.tts === true || c.realtime === true || c.chat === false) return false;
  // Expensive / special-purpose variants are never picked by a profile.
  if (NOT_GENERAL.test(m.id)) return false;
  if (role === 'vision') return c.vision !== false;
  return c.tools !== false;
}

function buildPreset(def: (typeof PRESETS)[number]): RolePreset {
  return {
    id: def.id,
    label: def.label,
    description: def.description,
    apply(providers, models) {
      const roles: Partial<RoleSettings> = {};
      const missing: PresetRole[] = [];
      const bind = (role: PresetRole) => pickModel(role, def.rules[role], providers, models);
      const asModel = (m: { providerId: string; id: string }): ModelBinding => ({ providerId: m.providerId, model: m.id });

      const orch = bind('orchestrator');
      if (orch) roles.orchestrator = asModel(orch);
      else missing.push('orchestrator');

      // `vision: null` means "the orchestrator sees images itself"; only look for one when it cannot.
      const orchInfo = orch && 'capabilities' in orch ? orch : undefined;
      if (orchInfo?.capabilities.vision === true) {
        roles.vision = null;
      } else {
        const v = bind('vision');
        if (v) roles.vision = asModel(v);
        else missing.push('vision');
      }

      const fast = bind('fast');
      if (fast) roles.fast = asModel(fast);
      else missing.push('fast');

      const stt = bind('stt');
      if (stt) roles.stt = { providerId: stt.providerId, model: stt.id } satisfies SttBinding;
      else missing.push('stt');

      const tts = bind('tts');
      if (tts) roles.tts = { providerId: tts.providerId, model: tts.id } satisfies TtsBinding;
      else missing.push('tts');

      return { roles, missing };
    },
  };
}

export const rolePresets: RolePreset[] = PRESETS.map(buildPreset);

export function getRolePreset(id: PresetId): RolePreset {
  return rolePresets.find((p) => p.id === id) as RolePreset;
}
