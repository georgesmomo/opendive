/**
 * Capability heuristics from model ids. Used only when the provider API does not say.
 * A flag is left `undefined` when we do not know: never guess `false` for an unknown model.
 * `false` is only returned when the family is known not to have the feature (e.g. whisper has no vision).
 */
import type { ModelCapabilities } from '../contracts/llm';

export type Caps = Partial<ModelCapabilities>;

// ── audio / non-chat families ──
const STT_RE = /whisper|transcribe|(^|[-_/.])stt([-_/.]|$)|(^|\/)nova-\d(?!-(lite|pro|micro|premier))|scribe|parakeet|voxtral|ink-whisper|speech-to-text/i;
const TTS_RE = /(^|[-_/.])tts([-_/.]|$)|text-to-speech|orpheus|aura-?\d|sonic|eleven_|playai|kokoro|piper|speech-\d|bark|voxtral-.*tts|tts-1/i;
const REALTIME_RE = /realtime|native-audio|gpt-live|-live-|-live$|live-\d|voice-agent/i;
/** Chat-completions models that need audio modalities: no screenshots, no Responses API. */
const AUDIO_CHAT_RE = /(^|[-/])gpt-audio|-audio-preview|audio-mini/i;
/** Never useful in OpenDive: dropped from discovered lists. */
const IRRELEVANT_RE = /embed|moderation|dall-e|gpt-image|chatgpt-image|imagen|image-generation|-image-preview|-image$|flash-image|flux|stable-diffusion|sdxl|rerank|guard|safeguard|veo|sora|video|lyria|nano-banana|imagine/i;

// ── vision ──
const VISION_TRUE: RegExp[] = [
  /gpt-4o/, /gpt-4\.1/, /gpt-4\.5/, /gpt-4-turbo/, /gpt-4-vision/, /gpt-5/, /gpt-6/, /(^|[-/])o[134](-|$)/, /chatgpt-4o/,
  /claude-(3|sonnet|opus|haiku|fable)/, /claude-\d/,
  /gemini/, /gemma-?3(?!n)/, /pixtral/, /llava/, /vision/, /(^|[-_/.:])vl([-_/.:]|$)/, /-vl/, /qwen.*-vl/, /minicpm-v/, /moondream/,
  /internvl/, /molmo/, /phi-?4-multimodal/, /llama-?3\.2.*(11b|90b)/, /llama-?4/, /mistral-(medium|large)-(3|4|latest)/, /mistral-small-(3\.[1-9]|4|latest|26)/,
  /mistral-medium/, /ministral-(3|8|14)b/, /grok-(4|vision|2-vision)/, /kimi-vl/, /glm-4\.?\d*v/, /step-1v/, /nemotron.*vl/,
];
const VISION_FALSE: RegExp[] = [
  /gpt-3\.5/, /o1-mini/, /o1-preview/, /o3-mini/, /gpt-oss/, /deepseek-(chat|reasoner|v3|r1|coder)/, /codestral/, /llama-?3\.[0-3](?!.*vision)(?!.*-?(11b|90b))/,
  /llama3\.1/, /llama3-/, /llama-3-/, /qwen2?\.?5?-(coder|\d+b)(?!.*vl)/, /qwq/, /mixtral/, /mistral-(7b|nemo|tiny)/, /command-r/,
  /sonar/, /(^|[-_/.])(whisper|tts|embed)/,
];
// ── tool calling ──
const TOOLS_TRUE: RegExp[] = [
  /gpt-4/, /gpt-5/, /gpt-6/, /gpt-3\.5-turbo/, /(^|[-/])o[134](-|$)/, /claude/, /gemini/, /grok/, /mistral-(large|medium|small|nemo)/, /ministral/, /codestral/, /pixtral/,
  /llama-?3\.[1-3]/, /llama3\.[1-3]/, /llama-?4/, /qwen-?[23]/, /qwen3/, /deepseek-(chat|v3|v4)/, /command-r/, /gpt-oss/, /kimi-k2/, /glm-4/, /hermes/, /granite/, /nemotron/,
];
const TOOLS_FALSE: RegExp[] = [/o1-mini/, /o1-preview/, /sonar/, /(^|[-_/.])(whisper|tts|embed)/, /deepseek-reasoner/, /deepseek-r1(?!-0528)/, /gemma-?[12](?!\d)/, /llava/];
// ── reasoning ──
const REASONING_TRUE: RegExp[] = [
  /(^|[-/])o[134](-|$)/, /gpt-5(?!.*chat)/, /gpt-6/, /gpt-oss/, /r1/, /reasoner/, /reasoning/, /thinking/, /qwq/, /magistral/, /deepseek-v4/,
  /gemini-(2\.5|3|4)/, /claude-3-7/, /claude-(sonnet|opus|haiku)-(4|5)/, /claude-(sonnet|opus|haiku|fable)-\d/, /claude-fable/, /grok-(3-mini|4)/, /qwen3/, /kimi-k2-thinking/, /glm-4\.[5-9]/,
];
const REASONING_FALSE: RegExp[] = [/gpt-4o/, /gpt-4\.1/, /gpt-4(-|$)/, /gpt-3\.5/, /gpt-5.*chat/, /claude-3-(5|haiku|opus)/, /claude-3-5/, /deepseek-chat/, /llama/, /mistral-(7b|nemo|tiny)/, /gemini-(1|2\.0)/, /non-reasoning/];

function any(res: RegExp[], id: string): boolean {
  return res.some((r) => r.test(id));
}

/** True for ids that are never usable as agent models (embeddings, image generation, moderation…). */
export function isIrrelevantModel(id: string): boolean {
  return IRRELEVANT_RE.test(id) && !STT_RE.test(id) && !TTS_RE.test(id);
}

export function inferCapabilities(modelId: string): Caps {
  const id = modelId.toLowerCase();
  const caps: Caps = {};

  const stt = STT_RE.test(id) && !/gemini|gpt-5|claude/.test(id);
  const tts = TTS_RE.test(id) && !stt;
  const realtime = REALTIME_RE.test(id);

  if (stt) caps.stt = true;
  if (tts) caps.tts = true;
  if (realtime) caps.realtime = true;
  if (stt || tts || realtime || AUDIO_CHAT_RE.test(id)) {
    // Pure audio / speech-to-speech models: known not to be usable as chat models by the agent.
    caps.chat = false;
    caps.vision = false;
    caps.tools = false;
    caps.reasoning = false;
    return caps;
  }

  if (any(VISION_FALSE, id)) caps.vision = false;
  if (any(VISION_TRUE, id)) caps.vision = true;
  if (any(TOOLS_FALSE, id)) caps.tools = false;
  if (any(TOOLS_TRUE, id) && caps.tools !== false) caps.tools = true;
  if (any(REASONING_FALSE, id)) caps.reasoning = false;
  if (any(REASONING_TRUE, id) && !/non-reasoning|chat-latest/.test(id)) caps.reasoning = true;
  return caps;
}

/** Merge: values from `primary` win over `fallback` where defined. */
export function mergeCapabilities(primary: Caps | undefined, fallback: Caps | undefined): Caps {
  const out: Caps = { ...(fallback ?? {}) };
  if (primary) {
    for (const [k, v] of Object.entries(primary) as Array<[keyof ModelCapabilities, boolean | undefined]>) {
      if (v !== undefined) out[k] = v;
    }
  }
  return out;
}
