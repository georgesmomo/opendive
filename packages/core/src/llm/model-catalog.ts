/**
 * Role-aware model catalogue.
 *
 * `profileModel` tells what a model id *is* (chat, speech-to-text, realtime, image generation…) and what
 * it can do, from provider-specific knowledge where we have it (the OpenAI model matrix shipped with
 * `@ai-sdk/openai`, discovered capability data) and id heuristics otherwise. `roleFit` says whether a
 * model can play a role (orchestrator, vision, fast, realtime, stt, tts), `rankForRole` orders a model
 * list for a role picker, `defaultRolesFor` fills every role when a provider is added and `checkRoleBindings`
 * finds saved bindings that cannot work (e.g. a realtime model bound to the orchestrator).
 *
 * Nothing here does I/O. Reason codes are stable strings: the UI translates them.
 */
import { openaiModelCapabilities } from '@ai-sdk/openai';
import type { ModelInfo } from '../contracts/llm';
import type { ModelBinding, ProviderConfig, ProviderKind, RoleSettings } from '../contracts/settings';
import { inferCapabilities, mergeCapabilities, type Caps } from './capabilities';
import { getPreset } from './presets';

export type ModelFamily =
  | 'chat'
  | 'stt'
  | 'tts'
  | 'realtime'
  /** Chat-completions models that need audio modalities (gpt-audio, *-audio-preview). */
  | 'audio-chat'
  /** Web-search models without tool calling (gpt-5-search-api, *-search-preview). */
  | 'search'
  | 'image'
  | 'video'
  | 'embedding'
  | 'moderation'
  | 'rerank'
  | 'unknown';

export type ModelRole = 'orchestrator' | 'vision' | 'fast' | 'realtime' | 'stt' | 'tts';
export const MODEL_ROLES: readonly ModelRole[] = ['orchestrator', 'vision', 'fast', 'realtime', 'stt', 'tts'];
export type ChatRole = 'orchestrator' | 'vision' | 'fast';
export const isChatRole = (r: ModelRole): r is ChatRole => r === 'orchestrator' || r === 'vision' || r === 'fast';

export interface ModelFlags {
  /** `*-pro`: very expensive and slow, Responses API only. */
  pro?: boolean;
  /** Tuned for coding agents. */
  codex?: boolean;
  /** Domain-specific variant (healthcare…). */
  specialized?: boolean;
  preview?: boolean;
  /** Dated snapshot of an alias (`gpt-5.4-mini-2026-03-17`). */
  snapshot?: boolean;
  /** Smallest tier of a family (nano, luna, lite, 1–4B local models): weak at multi-step tool use. */
  small?: boolean;
}

export interface ModelProfile {
  id: string;
  family: ModelFamily;
  caps: Caps;
  /** True when the family/capabilities come from provider knowledge, not only id heuristics. */
  known: boolean;
  flags: ModelFlags;
}

// ───────────────────────────── classification ─────────────────────────────

const EMBED_RE = /embed/i;
const MODERATION_RE = /moderation|llama-guard|shieldgemma|safeguard|(^|[-_/])guard([-_/]|$)/i;
const IMAGE_RE = /dall-e|gpt-image|chatgpt-image|imagen|image-generation|-image-preview|flash-image|(^|[-/])flux|stable-diffusion|sdxl|nano-banana|(^|[-/])imagine|-image$/i;
const VIDEO_RE = /(^|[-/])(sora|veo|lyria)|video-gen/i;
const RERANK_RE = /rerank/i;
const STT_RE = /whisper|transcribe|(^|[-_/.])stt([-_/.]|$)|(^|\/)nova-\d(?!-(lite|pro|micro|premier))|(^|[-_/])scribe|parakeet|ink-whisper|speech-to-text|voxtral-mini-transcribe/i;
const TTS_RE = /(^|[-_/.])tts([-_/.]|$)|text-to-speech|orpheus|aura-?\d|(^|[-/])sonic|eleven_|playai|kokoro|piper|supertonic|(^|[-/])bark|tts-1/i;
const REALTIME_RE = /realtime|native-audio|(^|[-/])gpt-live|-live-|-live$|live-\d|voice-agent/i;
const AUDIO_CHAT_RE = /(^|[-/])gpt-audio|-audio-preview|audio-mini/i;
const SEARCH_RE = /search-api|search-preview|-search$|deep-research/i;
/** Families known to be chat/instruction models even when we know nothing else about them. */
const CHAT_FAMILY_RE =
  /(^|[-/:])(gpt-|o[1-9](-|$)|chatgpt|claude|gemini|gemma|llama|qwen|qwq|mistral|ministral|mixtral|magistral|codestral|pixtral|devstral|deepseek|grok|phi-?\d|command|glm|kimi|hermes|granite|nemotron|olmo|yi-|internlm|minicpm|llava|moondream|sonar|jamba|reka|nova-(lite|pro|micro|premier)|smollm|falcon|openchat|vicuna|zephyr|dolphin|aya|exaone|cogito|ernie|hunyuan|step-|minimax|seed)/i;
const SMALL_RE = /(^|[-_/.:])(nano|luna|lite|tiny|micro)([-_/.:]|$)|(^|[^\d.])([0-4](\.\d)?)b([-_:]|$)/i;

/** `gpt-5.4-mini-2026-03-17` → `gpt-5.4-mini` */
function stripDate(id: string): string {
  return id.replace(/-(\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$/, '');
}

function flagsOf(id: string): ModelFlags {
  const f: ModelFlags = {};
  if (/(^|[-_/])pro([-_/]|$)/i.test(id) && /^(openai\/)?(gpt|o\d)/i.test(id)) f.pro = true;
  if (/codex/i.test(id)) f.codex = true;
  if (/healthcare|medical|med-|-med$|finance|legal/i.test(id)) f.specialized = true;
  if (/preview|experimental|-exp(-|$)/i.test(id)) f.preview = true;
  if (stripDate(id) !== id) f.snapshot = true;
  if (SMALL_RE.test(id)) f.small = true;
  return f;
}

function familyFromId(id: string): ModelFamily {
  if (EMBED_RE.test(id)) return 'embedding';
  if (RERANK_RE.test(id)) return 'rerank';
  if (MODERATION_RE.test(id)) return 'moderation';
  if (VIDEO_RE.test(id)) return 'video';
  if (IMAGE_RE.test(id)) return 'image';
  // STT before realtime: gpt-live-transcribe / gpt-realtime-whisper are transcription models.
  if (STT_RE.test(id) && !/gemini|claude/i.test(id)) return 'stt';
  if (REALTIME_RE.test(id)) return 'realtime';
  if (TTS_RE.test(id)) return 'tts';
  if (AUDIO_CHAT_RE.test(id)) return 'audio-chat';
  if (SEARCH_RE.test(id)) return 'search';
  if (CHAT_FAMILY_RE.test(id)) return 'chat';
  return 'unknown';
}

/** Provider knowledge from the OpenAI model matrix of `@ai-sdk/openai` (also for `openai/…` ids on gateways). */
function openaiKnowledge(rawId: string): { family: ModelFamily; caps: Caps } | undefined {
  const id = rawId.replace(/^openai\//i, '');
  let info: ReturnType<typeof openaiModelCapabilities>;
  try {
    info = openaiModelCapabilities(id) ?? openaiModelCapabilities(stripDate(id));
  } catch {
    return undefined;
  }
  if (!info) return undefined;
  const e = info.endpoints as Record<string, { capabilities?: Record<string, unknown> } | undefined>;
  const lang = e.responses ?? e.chat;
  if (lang?.capabilities) {
    const c = lang.capabilities as { inputs?: { image?: unknown }; tools?: { usage?: unknown }; reasoning?: { support?: unknown } };
    const caps: Caps = { chat: true, stt: false, tts: false, realtime: false };
    if (c.inputs?.image === true) caps.vision = true;
    else if (c.inputs?.image === false) caps.vision = false;
    if (c.tools?.usage === true) caps.tools = true;
    else if (c.tools?.usage === false) caps.tools = false;
    if (c.reasoning?.support === true) caps.reasoning = true;
    else if (c.reasoning?.support === false) caps.reasoning = false;
    return { family: 'chat', caps };
  }
  const none: Caps = { chat: false, vision: false, tools: false, reasoning: false };
  if (e.transcription) return { family: 'stt', caps: { ...none, stt: true } };
  if (e.speech) return { family: 'tts', caps: { ...none, tts: true } };
  if (e.realtime || e.live) return { family: 'realtime', caps: { ...none, realtime: true } };
  if (e.image) return { family: 'image', caps: none };
  if (e.embedding) return { family: 'embedding', caps: none };
  if (e.video) return { family: 'video', caps: none };
  return undefined;
}

/**
 * What a model is and what it can do.
 * @param discovered capabilities reported by the provider's listing (win over everything else).
 */
export function profileModel(id: string, kind?: ProviderKind, discovered?: Caps): ModelProfile {
  const flags = flagsOf(id);
  const heuristic = inferCapabilities(id);
  const useOpenAi = kind === 'openai' || kind === 'azure-openai' || (/^openai\//i.test(id) && (kind === 'openrouter' || kind === undefined));
  const known = useOpenAi ? openaiKnowledge(id) : undefined;
  let family: ModelFamily;
  let caps: Caps;
  if (known) {
    family = known.family;
    caps = mergeCapabilities(known.caps, heuristic);
  } else {
    family = familyFromId(id);
    caps = { ...heuristic };
    if (family === 'chat') caps.chat = true;
    else if (family !== 'unknown') {
      caps.chat = false;
      caps.tools = false;
      if (family !== 'audio-chat') caps.vision = false;
      if (family === 'search') caps.chat = true; // answers text, but cannot call tools
      if (family === 'realtime') caps.realtime = true;
    }
  }
  if (discovered) {
    caps = mergeCapabilities(discovered, caps);
    if (discovered.stt === true) family = 'stt';
    else if (discovered.tts === true) family = 'tts';
    else if (discovered.realtime === true && family !== 'chat') family = 'realtime';
    else if (family === 'unknown' && (discovered.tools !== undefined || discovered.vision !== undefined)) {
      family = 'chat';
      caps.chat = true;
    }
  }
  return { id, family, caps, known: !!known || (!!discovered && Object.values(discovered).some((v) => v !== undefined)), flags };
}

// ───────────────────────────── role fit ─────────────────────────────

export type RoleFit = 'recommended' | 'compatible' | 'unknown' | 'incompatible';

/**
 * Stable reason codes (translated by the UI, `models.reason.<code>`):
 *  - why a model is recommended: `default`, `strong`, `balanced`, `fast-cheap`, `sees-and-acts`, `speech`
 *  - why it is not recommended / not compatible: the others.
 */
export type FitReason =
  | 'default'
  | 'strong'
  | 'balanced'
  | 'fast-cheap'
  | 'sees-and-acts'
  | 'speech'
  | 'realtime-only'
  | 'stt-only'
  | 'tts-only'
  | 'audio-chat'
  | 'search-no-tools'
  | 'image-model'
  | 'embedding-model'
  | 'moderation-model'
  | 'not-chat'
  | 'no-tools'
  | 'no-vision'
  | 'not-realtime'
  | 'not-stt'
  | 'not-tts'
  | 'pro-expensive'
  | 'codex'
  | 'specialized'
  | 'preview'
  | 'snapshot'
  | 'small'
  | 'unverified';

export interface RoleFitResult {
  fit: RoleFit;
  reasons: FitReason[];
}

function nonChatReason(f: ModelFamily): FitReason {
  switch (f) {
    case 'realtime': return 'realtime-only';
    case 'stt': return 'stt-only';
    case 'tts': return 'tts-only';
    case 'audio-chat': return 'audio-chat';
    case 'search': return 'search-no-tools';
    case 'image':
    case 'video': return 'image-model';
    case 'embedding':
    case 'rerank': return 'embedding-model';
    case 'moderation': return 'moderation-model';
    default: return 'not-chat';
  }
}

/** Can `profile` play `role`? `recommended` only when everything the role needs is known to be there. */
export function roleFit(role: ModelRole, p: ModelProfile): RoleFitResult {
  const reasons: FitReason[] = [];
  const c = p.caps;
  if (role === 'stt' || role === 'tts' || role === 'realtime') {
    const want = role === 'stt' ? 'stt' : role === 'tts' ? 'tts' : 'realtime';
    if (p.family === want || c[want] === true) {
      if (p.flags.snapshot) reasons.push('snapshot');
      if (p.flags.preview) reasons.push('preview');
      return { fit: reasons.length ? 'compatible' : 'recommended', reasons: reasons.length ? reasons : ['speech'] };
    }
    if (p.family === 'unknown') return { fit: 'unknown', reasons: ['unverified'] };
    return { fit: 'incompatible', reasons: [role === 'stt' ? 'not-stt' : role === 'tts' ? 'not-tts' : 'not-realtime'] };
  }

  // chat roles
  if (p.family === 'search' && role === 'fast') {
    return { fit: 'compatible', reasons: ['search-no-tools'] };
  }
  if (p.family !== 'chat' && p.family !== 'unknown') return { fit: 'incompatible', reasons: [nonChatReason(p.family)] };
  if (role === 'orchestrator' && c.tools === false) return { fit: 'incompatible', reasons: ['no-tools'] };
  if (role === 'vision' && c.vision === false) return { fit: 'incompatible', reasons: ['no-vision'] };
  if (p.family === 'unknown') return { fit: 'unknown', reasons: ['unverified'] };

  if (role === 'orchestrator' && c.vision === false) reasons.push('no-vision');
  if (role === 'fast' && c.tools === false) reasons.push('no-tools');
  if (p.flags.pro) reasons.push('pro-expensive');
  if (p.flags.codex) reasons.push('codex');
  if (p.flags.specialized) reasons.push('specialized');
  if (p.flags.preview) reasons.push('preview');
  if (p.flags.snapshot) reasons.push('snapshot');
  if (role === 'orchestrator' && p.flags.small) reasons.push('small');
  const needsKnown = role === 'orchestrator' ? c.tools === true && c.vision === true : role === 'vision' ? c.vision === true : c.tools === true;
  if (reasons.length || !needsKnown) return { fit: 'compatible', reasons: reasons.length ? reasons : needsKnown ? [] : ['unverified'] };
  return { fit: 'recommended', reasons: [role === 'fast' ? 'fast-cheap' : 'sees-and-acts'] };
}

// ───────────────────────────── provider defaults ─────────────────────────────

/**
 * Ranked preferences per provider and role: the first id present in the discovered list wins; when
 * nothing was discovered the first entry is used as is. Strings are exact ids (or date-stripped ids);
 * a RegExp matches a family and the newest matching id (numeric sort) is taken.
 *
 * OpenAI (checked against OpenAI's model and pricing pages, Dec 2026):
 *  - Terra = balanced mid tier ($1 / $5 per 1M), Sol = stronger and recommended by OpenAI for computer use
 *    ($2 / $10), Astra = top tier ($8–10 / $40–50), Luna = cheapest ($0.10 / $0.50, weaker at tool use).
 *  - orchestrator: gpt-6.1-terra — images + tools + reasoning at a price that suits a screenshot loop
 *    (verified end to end with real tasks); Sol is listed right after as the stronger option.
 *  - fast: gpt-5.4-mini — small, quick, reliable tool calls (verified end to end).
 *  - vision: null — the orchestrator reads screenshots itself.
 *  - never `*-pro`, `*-codex`, `*-search*`, `*-healthcare` or realtime/audio models for chat roles.
 */
type Pref = string | RegExp;
const OPENAI_DEFAULTS: Partial<Record<ModelRole, Pref[]>> = {
  orchestrator: ['gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-terra', 'gpt-5.5', 'gpt-5.4', 'gpt-5.2', 'gpt-5.1', 'gpt-4.1', 'gpt-4o'],
  fast: ['gpt-5.4-mini', 'gpt-6-luna', 'gpt-5.6-luna', 'gpt-5.4-nano', 'gpt-5-mini', 'gpt-4.1-mini', 'gpt-4o-mini'],
  realtime: ['gpt-realtime-mini', 'gpt-realtime', /^gpt-realtime(-[\d.]+)?(-mini)?$/],
  stt: ['gpt-4o-mini-transcribe', 'gpt-transcribe', 'gpt-4o-transcribe', 'whisper-1'],
  tts: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
};

function defaultsTable(kind: ProviderKind): Partial<Record<ModelRole, Pref[]>> {
  if (kind === 'openai') return OPENAI_DEFAULTS;
  const s = getPreset(kind)?.suggestedModels ?? {};
  const out: Partial<Record<ModelRole, Pref[]>> = {};
  for (const r of MODEL_ROLES) if (s[r]?.length) out[r] = [...(s[r] as string[])];
  return out;
}

/** Ids this provider recommends for a role, best first (static knowledge; may include ids not on the account). */
export function preferredModels(kind: ProviderKind, role: ModelRole): string[] {
  return (defaultsTable(kind)[role] ?? []).filter((p): p is string => typeof p === 'string');
}

function pickPreferred(prefs: Pref[], available: string[] | undefined): string | undefined {
  if (!available || available.length === 0) return prefs.find((p): p is string => typeof p === 'string');
  for (const p of prefs) {
    if (typeof p === 'string') {
      const hit = available.find((a) => a === p) ?? available.find((a) => stripDate(a) === p);
      if (hit) return hit;
    } else {
      const hits = available.filter((a) => p.test(a)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      if (hits[0]) return hits[0];
    }
  }
  return undefined;
}

/**
 * Best model of `provider` for `role`: the provider's preference list first, else the best-ranked
 * compatible model of the discovered list. `undefined` when the provider cannot play the role.
 */
export function defaultModelFor(provider: Pick<ProviderConfig, 'kind'>, role: ModelRole, available?: ModelInfo[]): string | undefined {
  const preset = getPreset(provider.kind);
  if (preset && !preset.roles.includes(role)) return undefined;
  if (preset?.unavailable) return undefined;
  const ids = available?.map((m) => m.id);
  const pref = pickPreferred(defaultsTable(provider.kind)[role] ?? [], ids);
  if (pref) return pref;
  if (!available?.length) return undefined;
  const ranked = rankForRole(role, available, provider.kind).filter((r) => r.fit === 'recommended' || r.fit === 'compatible');
  return ranked[0]?.model.id;
}

/**
 * Role bindings for a freshly added provider. Chat roles: orchestrator + fast (vision stays `null` =
 * "the orchestrator reads the screen" when the orchestrator sees images). Speech roles only when the
 * provider offers them. Only roles listed in `fill` are returned (default: all).
 */
export function defaultRolesFor(provider: ProviderConfig, available?: ModelInfo[], fill: readonly ModelRole[] = MODEL_ROLES): Partial<RoleSettings> {
  const out: Partial<RoleSettings> = {};
  const bind = (role: ModelRole) => {
    const id = defaultModelFor(provider, role, available);
    return id ? { providerId: provider.id, model: id } : undefined;
  };
  for (const role of fill) {
    if (role === 'vision') {
      const orch = bind('orchestrator');
      const orchVision = orch ? profileModel(orch.model, provider.kind, available?.find((m) => m.id === orch.model)?.capabilities).caps.vision : undefined;
      if (orchVision === true) out.vision = null;
      else {
        const v = bind('vision');
        if (v) out.vision = v;
      }
      continue;
    }
    const b = bind(role);
    if (b) (out as Record<string, unknown>)[role] = b;
  }
  return out;
}

// ───────────────────────────── ranking for pickers ─────────────────────────────

export interface RankedModel {
  model: ModelInfo;
  profile: ModelProfile;
  fit: RoleFit;
  reasons: FitReason[];
  /** Position in the provider's preference list for this role (0 = default pick), when listed. */
  preferred?: number;
}

const FIT_ORDER: Record<RoleFit, number> = { recommended: 0, compatible: 1, unknown: 2, incompatible: 3 };

/** Orders `models` for a role picker: recommended (provider defaults first), compatible, unverified, incompatible. */
export function rankForRole(role: ModelRole, models: ModelInfo[], kind?: ProviderKind): RankedModel[] {
  const prefs = kind ? defaultsTable(kind)[role] ?? [] : [];
  const prefIndex = (id: string): number | undefined => {
    for (let i = 0; i < prefs.length; i++) {
      const p = prefs[i]!;
      if (typeof p === 'string' ? p === id : p.test(id)) return i;
    }
    return undefined;
  };
  const out = models.map((m): RankedModel => {
    const profile = profileModel(m.id, kind, m.capabilities);
    let { fit, reasons } = roleFit(role, profile);
    const preferred = prefIndex(m.id);
    if (preferred !== undefined && fit !== 'incompatible') {
      fit = 'recommended';
      reasons = [preferred === 0 ? 'default' : isChatRole(role) && preferred <= 3 ? (role === 'fast' ? 'fast-cheap' : 'strong') : role === 'fast' ? 'fast-cheap' : isChatRole(role) ? 'balanced' : 'speech'];
    }
    const r: RankedModel = { model: m, profile, fit, reasons };
    if (preferred !== undefined) r.preferred = preferred;
    return r;
  });
  return out.sort((a, b) => {
    const f = FIT_ORDER[a.fit] - FIT_ORDER[b.fit];
    if (f) return f;
    const pa = a.preferred ?? 1e6;
    const pb = b.preferred ?? 1e6;
    if (pa !== pb) return pa - pb;
    // aliases before dated snapshots, then newest first
    const sa = a.profile.flags.snapshot ? 1 : 0;
    const sb = b.profile.flags.snapshot ? 1 : 0;
    if (sa !== sb) return sa - sb;
    return b.model.id.localeCompare(a.model.id, 'en', { numeric: true });
  });
}

// ───────────────────────────── saved-settings check ─────────────────────────────

export interface RoleBindingIssue {
  role: ModelRole;
  binding: Pick<ModelBinding, 'providerId' | 'model'>;
  providerLabel: string;
  reason: FitReason;
  /** One-click fix: the provider's recommended model for this role, when there is one. */
  suggestion?: { providerId: string; model: string };
}

/**
 * Bindings that cannot work for their role (only `incompatible` ones: unknown ids are left alone).
 * `capsOf` may supply discovered capabilities for a binding.
 */
export function checkRoleBindings(
  s: { providers: ProviderConfig[]; roles: RoleSettings },
  capsOf?: (b: Pick<ModelBinding, 'providerId' | 'model'>) => Caps | undefined,
  roles: readonly ModelRole[] = MODEL_ROLES,
): RoleBindingIssue[] {
  const issues: RoleBindingIssue[] = [];
  for (const role of roles) {
    const b = s.roles[role] as Pick<ModelBinding, 'providerId' | 'model'> | null | undefined;
    if (!b || !b.model?.trim()) continue;
    const provider = s.providers.find((p) => p.id === b.providerId);
    if (!provider) continue;
    const profile = profileModel(b.model, provider.kind, capsOf?.(b));
    const fit = roleFit(role, profile);
    if (fit.fit !== 'incompatible') continue;
    const issue: RoleBindingIssue = { role, binding: { providerId: b.providerId, model: b.model }, providerLabel: provider.label, reason: fit.reasons[0] ?? 'not-chat' };
    const fix = defaultModelFor(provider, role === 'vision' ? 'orchestrator' : role);
    if (fix && fix !== b.model) issue.suggestion = { providerId: provider.id, model: fix };
    issues.push(issue);
  }
  return issues;
}

/** Plain-English explanation of an issue (logs, core errors). The UI uses its own translations. */
export function describeIssue(i: RoleBindingIssue): string {
  const what: Partial<Record<FitReason, string>> = {
    'realtime-only': 'is a realtime speech-to-speech model and cannot answer chat requests',
    'stt-only': 'is a speech-to-text model, not a chat model',
    'tts-only': 'is a text-to-speech model, not a chat model',
    'audio-chat': 'is an audio chat model that cannot take screenshots or call tools',
    'search-no-tools': 'is a web-search model that cannot call tools',
    'image-model': 'generates images and cannot act as a chat model',
    'embedding-model': 'is an embedding model, not a chat model',
    'moderation-model': 'is a moderation model, not a chat model',
    'no-tools': 'cannot call tools, which the orchestrator needs to act on the screen',
    'no-vision': 'cannot read images, which the vision role needs',
    'not-stt': 'is not a speech-to-text model',
    'not-tts': 'is not a text-to-speech model',
    'not-realtime': 'is not a realtime model',
    'not-chat': 'is not a chat model',
  };
  const fix = i.suggestion ? ` Use ${i.suggestion.model} instead (Settings → Models).` : ' Choose another model in Settings → Models.';
  return `The ${i.role} model "${i.binding.model}" (${i.providerLabel}) ${what[i.reason] ?? 'cannot be used for this role'}.${fix}`;
}
