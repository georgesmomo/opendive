/**
 * STT / TTS engines and their factories.
 *
 *   const stt = createSttEngine(settings.roles.stt, { getProviders, secrets, fetch, audio });
 *   const { text } = await stt.transcribe(segment.audio, { language: 'fr' });
 *   for await (const pcm of createTtsEngine(settings.roles.tts, deps).synthesize('Bonjour.')) audio.play(pcm);
 *
 * Errors are `LlmError`s with user-presentable messages (same classification as the LLM router).
 */
import { APICallError } from 'ai';
import type { AudioApi, FetchLike, PcmChunk, SecretsApi } from '../contracts/platform';
import type { ProviderConfig, ProviderKind, SttBinding, TtsBinding } from '../contracts/settings';
import type { SttEngine, TtsEngine } from '../contracts/voice';
import { classifyError, LlmError } from '../llm/errors';
import { getPreset } from '../llm/presets';
import { splitSentences } from './chunker';
import { chunkBytes, PcmStreamDecoder, wavFromChunk } from './pcm';

export interface VoiceEngineDeps {
  /** Read on every call (settings changes are picked up). */
  getProviders: () => ProviderConfig[];
  secrets: Pick<SecretsApi, 'get'>;
  /** CORS-free fetch with streaming bodies (Platform.fetch). */
  fetch: FetchLike;
  /** Needed for the local engines. */
  audio?: Pick<AudioApi, 'localTranscribe' | 'localSynthesize'>;
}

/** Default local models (catalogue ids of crates/od-audio). */
export const DEFAULT_LOCAL_STT_MODEL = 'whisper-base';
export const DEFAULT_LOCAL_TTS_MODEL = 'supertonic-3';
export const LOCAL_PROVIDER_ID = 'local';

interface Resolved {
  cfg: ProviderConfig;
  label: string;
  baseUrl: string;
  apiKey: string | undefined;
}

const OPENAI_COMPATIBLE_STT: ReadonlySet<ProviderKind> = new Set(['openai', 'groq', 'openai-compatible', 'together', 'fireworks', 'mistral', 'azure-openai']);
const OPENAI_COMPATIBLE_TTS: ReadonlySet<ProviderKind> = new Set(['openai', 'openai-compatible', 'groq', 'together', 'azure-openai']);

function isLocal(providerId: string, deps: VoiceEngineDeps): boolean {
  if (providerId === LOCAL_PROVIDER_ID) return true;
  return deps.getProviders().find((p) => p.id === providerId)?.kind === 'local';
}

async function resolve(providerId: string, deps: VoiceEngineDeps): Promise<Resolved> {
  const cfg = deps.getProviders().find((p) => p.id === providerId);
  if (!cfg) {
    throw new LlmError({ code: 'unknown-provider', providerId, message: `The voice provider "${providerId}" is not configured any more. Pick another one in Settings → Voice.` });
  }
  const preset = getPreset(cfg.kind);
  const label = cfg.label || preset?.label || cfg.id;
  if (!cfg.enabled) {
    throw new LlmError({ code: 'provider-disabled', providerId, providerLabel: label, message: `The provider "${label}" is disabled. Enable it in Settings → Providers or choose another voice provider.` });
  }
  const baseUrl = (cfg.baseUrl?.trim() || preset?.defaultBaseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new LlmError({ code: 'invalid-config', providerId, providerLabel: label, message: `${label} has no base URL. Set one in Settings → Providers.` });
  }
  let apiKey: string | undefined;
  if (cfg.apiKeyRef) {
    let k: string | null;
    try {
      k = await deps.secrets.get(cfg.apiKeyRef);
    } catch (e) {
      throw new LlmError({ code: 'missing-key', providerId, providerLabel: label, message: `Could not read the API key for ${label} from the secure store.`, cause: e });
    }
    apiKey = k?.trim() || undefined;
  }
  if (!apiKey && preset?.needsApiKey && baseUrl === preset.defaultBaseUrl?.replace(/\/+$/, '')) {
    throw new LlmError({ code: 'missing-key', providerId, providerLabel: label, message: `${label} needs an API key. Add one in Settings → Providers.` });
  }
  return { cfg, label, baseUrl, apiKey };
}

async function httpFailure(res: Response, url: string, r: Resolved, model: string): Promise<LlmError> {
  const body = await res.text().catch(() => '');
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k] = v;
  });
  const err = new APICallError({ message: `HTTP ${res.status}`, url, requestBodyValues: {}, statusCode: res.status, responseHeaders: headers, responseBody: body });
  return classifyError(err, { providerId: r.cfg.id, providerLabel: r.label, model, baseUrl: r.baseUrl });
}

async function doFetch(deps: VoiceEngineDeps, r: Resolved, model: string, url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await deps.fetch(url, init);
  } catch (e) {
    throw classifyError(e, { providerId: r.cfg.id, providerLabel: r.label, model, baseUrl: r.baseUrl });
  }
  if (!res.ok) throw await httpFailure(res, url, r, model);
  return res;
}

function extraHeaders(r: Resolved): Record<string, string> {
  return { ...(r.cfg.headers ?? {}) };
}

/** "fr-FR" → "fr"; "auto"/"" → undefined. */
/**
 * BCP-47 / ISO 639 tag → the 2–3 letter code the STT APIs accept; `undefined` (= automatic
 * detection) for anything else, so a setting literal ("ui", "auto", "system", a list…) can never
 * reach a provider.
 */
export function iso639(lang: string | undefined): string | undefined {
  const l = lang?.trim().toLowerCase();
  if (!l || !/^[a-z]{2,3}([-_][a-z0-9]{2,8})*$/.test(l)) return undefined;
  const code = l.split(/[-_]/)[0]!;
  if (code === 'ui' || code === 'auto') return undefined;
  return code;
}

// ───────────────────────────── multipart ─────────────────────────────

function multipart(fields: Array<{ name: string; value: string } | { name: string; filename: string; type: string; data: Uint8Array }>): { body: Uint8Array; contentType: string } {
  const boundary = `----opendive${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const f of fields) {
    if ('data' in f) {
      parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"; filename="${f.filename}"\r\nContent-Type: ${f.type}\r\n\r\n`), f.data, enc.encode('\r\n'));
    } else {
      parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"\r\n\r\n${f.value}\r\n`));
    }
  }
  parts.push(enc.encode(`--${boundary}--\r\n`));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const body = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    body.set(p, o);
    o += p.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

// ───────────────────────────── STT ─────────────────────────────

export class LocalSttEngine implements SttEngine {
  readonly id: string;
  constructor(
    private readonly audio: Pick<AudioApi, 'localTranscribe'>,
    private readonly model = DEFAULT_LOCAL_STT_MODEL,
    private readonly defaultLanguage?: string,
  ) {
    this.id = `local:${model}`;
  }
  async transcribe(audio: PcmChunk, opts: { language?: string; signal?: AbortSignal } = {}) {
    opts.signal?.throwIfAborted();
    const language = opts.language ?? this.defaultLanguage;
    const r = await this.audio.localTranscribe(audio, { model: this.model, ...(language ? { language } : {}) });
    opts.signal?.throwIfAborted();
    return { text: r.text.trim(), ...(r.language ? { language: r.language } : {}) };
  }
}

/** `response_format` for /audio/transcriptions: `verbose_json` for Whisper models, else `json`. */
export function sttResponseFormat(model: string): 'verbose_json' | 'json' {
  return /whisper/i.test(model) ? 'verbose_json' : 'json';
}

/** POST {baseUrl}/audio/transcriptions (OpenAI, Groq, any compatible server). */
export class OpenAiSttEngine implements SttEngine {
  readonly id: string;
  constructor(
    private readonly deps: VoiceEngineDeps,
    private readonly binding: SttBinding,
  ) {
    this.id = `${binding.providerId}:${binding.model}`;
  }
  async transcribe(audio: PcmChunk, opts: { language?: string; signal?: AbortSignal } = {}) {
    const r = await resolve(this.binding.providerId, this.deps);
    // Only the caller's language (from `voice.language`); never the old role field.
    const language = iso639(opts.language);
    const { body, contentType } = multipart([
      { name: 'file', filename: 'speech.wav', type: 'audio/wav', data: wavFromChunk(audio) },
      { name: 'model', value: this.binding.model },
      // `verbose_json` (which reports the detected language) only exists for Whisper models;
      // gpt-4o(-mini)-transcribe and most newer models accept `json` / `text` only (HTTP 400).
      { name: 'response_format', value: sttResponseFormat(this.binding.model) },
      ...(language ? [{ name: 'language', value: language }] : []),
    ]);
    const url = `${r.baseUrl}/audio/transcriptions`;
    const res = await doFetch(this.deps, r, this.binding.model, url, {
      method: 'POST',
      headers: { 'content-type': contentType, ...(r.apiKey ? { authorization: `Bearer ${r.apiKey}` } : {}), ...extraHeaders(r) },
      body: body as BodyInit,
      signal: opts.signal ?? null,
    });
    const text = await res.text();
    try {
      const j = JSON.parse(text) as { text?: string; language?: string };
      const lang = j.language ? languageCode(j.language) : language;
      return { text: (j.text ?? '').trim(), ...(lang ? { language: lang } : {}) };
    } catch {
      return { text: text.trim(), ...(language ? { language } : {}) }; // response_format=text servers
    }
  }
}

const LANG_NAMES: Record<string, string> = { english: 'en', french: 'fr', spanish: 'es', german: 'de', italian: 'it', portuguese: 'pt', dutch: 'nl', japanese: 'ja', chinese: 'zh', korean: 'ko', russian: 'ru', arabic: 'ar' };
function languageCode(l: string): string {
  const x = l.trim().toLowerCase();
  return LANG_NAMES[x] ?? x;
}

/** Deepgram pre-recorded REST: POST {baseUrl}/v1/listen with the WAV body. */
export class DeepgramSttEngine implements SttEngine {
  readonly id: string;
  constructor(
    private readonly deps: VoiceEngineDeps,
    private readonly binding: SttBinding,
  ) {
    this.id = `${binding.providerId}:${binding.model}`;
  }
  async transcribe(audio: PcmChunk, opts: { language?: string; signal?: AbortSignal } = {}) {
    const r = await resolve(this.binding.providerId, this.deps);
    const language = iso639(opts.language);
    const q = new URLSearchParams({ model: this.binding.model || 'nova-3', smart_format: 'true', punctuate: 'true' });
    if (language) q.set('language', language);
    else q.set('detect_language', 'true');
    const base = r.baseUrl.replace(/\/v1$/, '');
    const url = `${base}/v1/listen?${q.toString()}`;
    const res = await doFetch(this.deps, r, this.binding.model, url, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav', ...(r.apiKey ? { authorization: `Token ${r.apiKey}` } : {}), ...extraHeaders(r) },
      body: wavFromChunk(audio) as BodyInit,
      signal: opts.signal ?? null,
    });
    const j = (await res.json()) as {
      results?: { channels?: Array<{ detected_language?: string; alternatives?: Array<{ transcript?: string }> }> };
    };
    const ch = j.results?.channels?.[0];
    const text = (ch?.alternatives?.[0]?.transcript ?? '').trim();
    const lang = ch?.detected_language ?? language;
    return { text, ...(lang ? { language: lang } : {}) };
  }
}

/** Resolves the STT engine for a binding (`null` = local Whisper with the default model). */
export function createSttEngine(binding: SttBinding | null | undefined, deps: VoiceEngineDeps): SttEngine {
  const b = binding ?? { providerId: LOCAL_PROVIDER_ID, model: DEFAULT_LOCAL_STT_MODEL };
  if (isLocal(b.providerId, deps)) {
    if (!deps.audio) throw new LlmError({ code: 'invalid-config', message: 'Local speech recognition needs the native audio module.' });
    return new LocalSttEngine(deps.audio, b.model || DEFAULT_LOCAL_STT_MODEL, b.language);
  }
  const kind = deps.getProviders().find((p) => p.id === b.providerId)?.kind;
  if (kind === 'deepgram') return new DeepgramSttEngine(deps, b);
  if (kind === undefined || OPENAI_COMPATIBLE_STT.has(kind)) return new OpenAiSttEngine(deps, b); // unknown id → resolve() reports it
  throw new LlmError({
    code: 'unsupported-provider',
    providerId: b.providerId,
    message: `${getPreset(kind)?.label ?? kind} cannot be used for speech recognition yet. Choose local Whisper, OpenAI, Groq, Deepgram or an OpenAI-compatible server.`,
  });
}

// ───────────────────────────── TTS ─────────────────────────────

async function* readBody(res: Response, decoder: PcmStreamDecoder, signal?: AbortSignal): AsyncGenerator<PcmChunk> {
  if (!res.body) {
    const all = new Uint8Array(await res.arrayBuffer());
    yield* decoder.push(all);
    yield* decoder.end();
    return;
  }
  const reader = res.body.getReader();
  try {
    for (;;) {
      if (signal?.aborted) return;
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.length) yield* decoder.push(value);
    }
    yield* decoder.end();
  } finally {
    reader.cancel().catch(() => {});
  }
}

export class LocalTtsEngine implements TtsEngine {
  readonly id: string;
  constructor(
    private readonly audio: Pick<AudioApi, 'localSynthesize'>,
    private readonly model = DEFAULT_LOCAL_TTS_MODEL,
    private readonly defaults: { voice?: string; speed?: number } = {},
  ) {
    this.id = `local:${model}`;
  }
  /** Sentence by sentence so the first one plays while the next is synthesised. */
  async *synthesize(text: string, opts: { voice?: string; speed?: number; language?: string; signal?: AbortSignal } = {}): AsyncGenerator<PcmChunk> {
    const voice = opts.voice ?? this.defaults.voice;
    const speed = opts.speed ?? this.defaults.speed;
    for (const sentence of splitSentences(text)) {
      if (opts.signal?.aborted) return;
      const pcm = await this.audio.localSynthesize(sentence, {
        model: this.model,
        ...(voice ? { voice } : {}),
        ...(speed ? { speed } : {}),
        ...(opts.language ? { language: iso639(opts.language) ?? opts.language } : {}),
      });
      if (opts.signal?.aborted) return;
      if (chunkBytes(pcm).bytes.length > 0) yield pcm;
    }
  }
}

/** POST {baseUrl}/audio/speech, streamed raw PCM (24 kHz) or WAV. */
export class OpenAiTtsEngine implements TtsEngine {
  readonly id: string;
  constructor(
    private readonly deps: VoiceEngineDeps,
    private readonly binding: TtsBinding,
  ) {
    this.id = `${binding.providerId}:${binding.model}`;
  }
  async *synthesize(text: string, opts: { voice?: string; speed?: number; language?: string; signal?: AbortSignal } = {}): AsyncGenerator<PcmChunk> {
    const r = await resolve(this.binding.providerId, this.deps);
    const url = `${r.baseUrl}/audio/speech`;
    const speed = opts.speed ?? this.binding.speed;
    const rate = Number(r.cfg.extra?.sampleRate) || 24000;
    const res = await doFetch(this.deps, r, this.binding.model, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(r.apiKey ? { authorization: `Bearer ${r.apiKey}` } : {}), ...extraHeaders(r) },
      body: JSON.stringify({
        model: this.binding.model,
        input: text,
        voice: opts.voice ?? this.binding.voice ?? 'alloy',
        response_format: r.cfg.extra?.responseFormat ?? 'pcm',
        ...(speed ? { speed } : {}),
      }),
      signal: opts.signal ?? null,
    });
    yield* readBody(res, new PcmStreamDecoder(rate), opts.signal);
  }
}

/** ElevenLabs streaming: POST {baseUrl}/v1/text-to-speech/{voice}/stream?output_format=pcm_24000. */
export class ElevenLabsTtsEngine implements TtsEngine {
  readonly id: string;
  static readonly DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM';
  constructor(
    private readonly deps: VoiceEngineDeps,
    private readonly binding: TtsBinding,
  ) {
    this.id = `${binding.providerId}:${binding.model}`;
  }
  async *synthesize(text: string, opts: { voice?: string; speed?: number; language?: string; signal?: AbortSignal } = {}): AsyncGenerator<PcmChunk> {
    const r = await resolve(this.binding.providerId, this.deps);
    const voice = opts.voice ?? this.binding.voice ?? ElevenLabsTtsEngine.DEFAULT_VOICE;
    const base = r.baseUrl.replace(/\/v1$/, '');
    const url = `${base}/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=pcm_24000`;
    const speed = opts.speed ?? this.binding.speed;
    const language = iso639(opts.language);
    const res = await doFetch(this.deps, r, this.binding.model, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(r.apiKey ? { 'xi-api-key': r.apiKey } : {}), ...extraHeaders(r) },
      body: JSON.stringify({
        text,
        model_id: this.binding.model || 'eleven_flash_v2_5',
        ...(language && /flash_v2_5|turbo_v2_5/.test(this.binding.model) ? { language_code: language } : {}),
        ...(speed ? { voice_settings: { speed: Math.min(1.2, Math.max(0.7, speed)) } } : {}),
      }),
      signal: opts.signal ?? null,
    });
    yield* readBody(res, new PcmStreamDecoder(24000), opts.signal);
  }
}

/** Resolves the TTS engine for a binding (`null` = local Supertonic with the default voice). */
export function createTtsEngine(binding: TtsBinding | null | undefined, deps: VoiceEngineDeps): TtsEngine {
  const b = binding ?? { providerId: LOCAL_PROVIDER_ID, model: DEFAULT_LOCAL_TTS_MODEL };
  if (isLocal(b.providerId, deps)) {
    if (!deps.audio) throw new LlmError({ code: 'invalid-config', message: 'Local speech synthesis needs the native audio module.' });
    return new LocalTtsEngine(deps.audio, b.model || DEFAULT_LOCAL_TTS_MODEL, { ...(b.voice ? { voice: b.voice } : {}), ...(b.speed ? { speed: b.speed } : {}) });
  }
  const kind = deps.getProviders().find((p) => p.id === b.providerId)?.kind;
  if (kind === 'elevenlabs') return new ElevenLabsTtsEngine(deps, b);
  if (kind === undefined || OPENAI_COMPATIBLE_TTS.has(kind)) return new OpenAiTtsEngine(deps, b);
  throw new LlmError({
    code: 'unsupported-provider',
    providerId: b.providerId,
    message: `${getPreset(kind)?.label ?? kind} cannot be used for speech synthesis yet. Choose local voices, OpenAI, ElevenLabs or an OpenAI-compatible server.`,
  });
}
