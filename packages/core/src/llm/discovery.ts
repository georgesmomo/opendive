/**
 * Live model discovery (`GET /models` and its provider-specific variants).
 *
 * Pure functions over an injected `fetch`: no caching here (see router.ts). Every failure is thrown as
 * a classified `LlmError`. A kind without a listing endpoint throws `ModelListingUnsupported`, which the
 * router turns into the preset's suggested models.
 */
import { APICallError } from 'ai';
import type { ModelInfo } from '../contracts/llm';
import type { ProviderConfig } from '../contracts/settings';
import type { FetchLike } from '../contracts/platform';
import { inferCapabilities, isIrrelevantModel, mergeCapabilities, type Caps } from './capabilities';
import { classifyError, LlmError, type ClassifyContext } from './errors';
import { getPreset } from './presets';

export class ModelListingUnsupported extends Error {
  constructor(kind: string) {
    super(`Model listing is not available for "${kind}".`);
    this.name = 'ModelListingUnsupported';
  }
}

export interface DiscoveryRequest {
  provider: ProviderConfig;
  /** Resolved secret, when the provider has one. */
  apiKey?: string;
  fetch: FetchLike;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const OLLAMA_SHOW_TIMEOUT_MS = 4_000;
const OLLAMA_SHOW_MAX = 40;
const OLLAMA_SHOW_CONCURRENCY = 6;

// ───────────────────────────── helpers ─────────────────────────────

export function resolveBaseUrl(provider: ProviderConfig): string | undefined {
  const raw = provider.baseUrl?.trim() || getPreset(provider.kind)?.defaultBaseUrl;
  return raw ? raw.replace(/\/+$/, '') : undefined;
}

/** `http://localhost:11434/v1` → `http://localhost:11434` */
export function hostOf(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/(v1|api\/v1|openai\/v1|v1beta)$/, '');
}

export function classifyContext(provider: ProviderConfig, baseUrl?: string, model?: string): ClassifyContext {
  return { providerId: provider.id, providerLabel: provider.label || getPreset(provider.kind)?.label || provider.id, baseUrl: baseUrl ?? resolveBaseUrl(provider), model };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}
function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}
function bool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

interface HttpOpts {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** fetch with timeout + status handling; returns parsed JSON or throws APICallError/AbortError-like errors. */
async function httpJson(f: FetchLike, url: string, o: HttpOpts): Promise<unknown> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, o.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  o.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    let res: Response;
    try {
      res = await f(url, { method: o.method ?? 'GET', headers: o.headers, body: o.body, signal: ctrl.signal });
    } catch (e) {
      if (timedOut) {
        const te = new Error('Request timed out');
        te.name = 'TimeoutError';
        throw te;
      }
      throw e;
    }
    const text = await res.text();
    if (!res.ok) {
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => (headers[k] = v));
      throw new APICallError({
        message: `HTTP ${res.status}`,
        url,
        requestBodyValues: {},
        statusCode: res.status,
        responseBody: text,
        responseHeaders: headers,
      });
    }
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new LlmError({
        code: 'bad-base-url',
        message: 'The server answered, but not with JSON. The base URL probably points at a web page instead of the API.',
      });
    }
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
  }
}

// ───────────────────────────── parsers ─────────────────────────────

function dedupe(models: ModelInfo[]): ModelInfo[] {
  const seen = new Set<string>();
  const out: ModelInfo[] = [];
  for (const m of models) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

function finalize(providerId: string, id: string, label: string | undefined, discovered: Caps, extra: Partial<ModelInfo>): ModelInfo {
  const info: ModelInfo = {
    id,
    label: label || id,
    providerId,
    capabilities: mergeCapabilities(discovered, inferCapabilities(id)),
  };
  if (extra.contextWindow !== undefined) info.contextWindow = extra.contextWindow;
  if (extra.pricing !== undefined) info.pricing = extra.pricing;
  return info;
}

const NON_LLM_TYPES = new Set(['embeddings', 'embedding', 'image', 'moderation', 'rerank', 'video']);

/** Reads a `capabilities` object or the flat `supports_*` flags some OpenAI-compatible servers add. */
function genericCaps(m: Record<string, unknown>): Caps {
  const caps: Caps = {};
  const c = m.capabilities;
  if (isObj(c)) {
    const v = bool(c.vision) ?? bool(c.image_input) ?? bool(c.supports_vision);
    if (v !== undefined) caps.vision = v;
    const t = bool(c.function_calling) ?? bool(c.tools) ?? bool(c.tool_use) ?? bool(c.supports_tools);
    if (t !== undefined) caps.tools = t;
    const r = bool(c.reasoning) ?? bool(c.thinking);
    if (r !== undefined) caps.reasoning = r;
  } else if (Array.isArray(c)) {
    const names = c.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase());
    if (names.includes('tool_use') || names.includes('tools')) caps.tools = true;
    if (names.includes('vision')) caps.vision = true;
    if (names.includes('reasoning') || names.includes('thinking')) caps.reasoning = true;
  }
  const img = bool(m.supports_image_input) ?? bool(m.supports_vision);
  if (img !== undefined) caps.vision = img;
  const tl = bool(m.supports_tools) ?? bool(m.supports_function_calling);
  if (tl !== undefined) caps.tools = tl;
  if (str(m.type)?.toLowerCase() === 'vlm') caps.vision = true;
  return caps;
}

function genericContext(m: Record<string, unknown>): number | undefined {
  return (
    num(m.context_length) ?? num(m.context_window) ?? num(m.max_context_length) ?? num(m.max_model_len) ??
    num(m.max_input_tokens) ?? num(m.inputTokenLimit) ?? num(m.context_size)
  );
}

/** OpenAI-style `{ data: [...] }`, or a bare array (Together). Also understands Mistral/Groq/Fireworks/LM Studio extras. */
export function parseOpenAiStyleModels(providerId: string, payload: unknown): ModelInfo[] {
  const list = Array.isArray(payload) ? payload : isObj(payload) && Array.isArray(payload.data) ? payload.data : isObj(payload) && Array.isArray(payload.models) ? payload.models : [];
  const out: ModelInfo[] = [];
  for (const raw of list) {
    if (typeof raw === 'string') {
      if (!isIrrelevantModel(raw)) out.push(finalize(providerId, raw, undefined, {}, {}));
      continue;
    }
    if (!isObj(raw)) continue;
    const id = str(raw.id) ?? str(raw.model) ?? str(raw.name);
    if (!id || isIrrelevantModel(id)) continue;
    const type = str(raw.type)?.toLowerCase();
    if (type && NON_LLM_TYPES.has(type)) continue;
    const extra: Partial<ModelInfo> = {};
    const ctx = genericContext(raw);
    if (ctx !== undefined) extra.contextWindow = ctx;
    // Together-style per-1M pricing: { input, output }
    if (isObj(raw.pricing)) {
      const input = num(raw.pricing.input);
      const output = num(raw.pricing.output);
      if (input !== undefined || output !== undefined) extra.pricing = { input, output };
    }
    out.push(finalize(providerId, id, str(raw.display_name) ?? str(raw.displayName), genericCaps(raw), extra));
  }
  return dedupe(out);
}

/** OpenRouter `GET /api/v1/models`: per-token pricing strings, context length, modalities, supported_parameters. */
export function parseOpenRouterModels(providerId: string, payload: unknown): ModelInfo[] {
  const list = isObj(payload) && Array.isArray(payload.data) ? payload.data : [];
  const out: ModelInfo[] = [];
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const id = str(raw.id);
    if (!id || isIrrelevantModel(id)) continue;
    const arch = isObj(raw.architecture) ? raw.architecture : {};
    const inputMods = Array.isArray(arch.input_modalities) ? arch.input_modalities : undefined;
    const outputMods = Array.isArray(arch.output_modalities) ? arch.output_modalities : undefined;
    // Pure image/audio generators are not agent models.
    if (outputMods && !outputMods.includes('text')) continue;
    const caps: Caps = {};
    if (inputMods) caps.vision = inputMods.includes('image');
    else if (typeof arch.modality === 'string') caps.vision = arch.modality.split('->')[0]?.includes('image') ?? undefined;
    const params = Array.isArray(raw.supported_parameters) ? raw.supported_parameters : undefined;
    if (params) {
      caps.tools = params.includes('tools');
      caps.reasoning = params.includes('reasoning') || params.includes('include_reasoning');
    }
    const extra: Partial<ModelInfo> = {};
    const ctx = num(raw.context_length) ?? (isObj(raw.top_provider) ? num(raw.top_provider.context_length) : undefined);
    if (ctx !== undefined) extra.contextWindow = ctx;
    if (isObj(raw.pricing)) {
      const p = num(raw.pricing.prompt);
      const c = num(raw.pricing.completion);
      // Negative values mean "variable pricing" on OpenRouter's router models: unknown.
      const input = p !== undefined && p >= 0 ? round(p * 1_000_000) : undefined;
      const output = c !== undefined && c >= 0 ? round(c * 1_000_000) : undefined;
      if (input !== undefined || output !== undefined) extra.pricing = { input, output };
    }
    out.push(finalize(providerId, id, str(raw.name), caps, extra));
  }
  return dedupe(out);
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Anthropic `GET /v1/models`; newer API versions also return `max_input_tokens` and a `capabilities` tree. */
export function parseAnthropicModels(providerId: string, payload: unknown): ModelInfo[] {
  const list = isObj(payload) && Array.isArray(payload.data) ? payload.data : [];
  const out: ModelInfo[] = [];
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const id = str(raw.id);
    if (!id) continue;
    const caps: Caps = {};
    const c = raw.capabilities;
    if (isObj(c)) {
      const img = isObj(c.image_input) ? bool(c.image_input.supported) : undefined;
      if (img !== undefined) caps.vision = img;
      const th = isObj(c.thinking) ? bool(c.thinking.supported) : undefined;
      if (th !== undefined) caps.reasoning = th;
    }
    const extra: Partial<ModelInfo> = {};
    const ctx = num(raw.max_input_tokens);
    if (ctx !== undefined) extra.contextWindow = ctx;
    out.push(finalize(providerId, id, str(raw.display_name), caps, extra));
  }
  return dedupe(out);
}

/** Google Generative Language `GET /v1beta/models`. */
export function parseGoogleModels(providerId: string, payload: unknown): ModelInfo[] {
  const list = isObj(payload) && Array.isArray(payload.models) ? payload.models : [];
  const out: ModelInfo[] = [];
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const name = str(raw.name);
    if (!name) continue;
    const id = name.replace(/^models\//, '');
    const methods = Array.isArray(raw.supportedGenerationMethods) ? (raw.supportedGenerationMethods as unknown[]) : undefined;
    const caps: Caps = {};
    if (methods) {
      const generates = methods.includes('generateContent') || methods.includes('streamGenerateContent');
      const live = methods.includes('bidiGenerateContent');
      if (!generates && !live) continue; // embeddings, AQA, image models (predict)…
      if (live) caps.realtime = true;
    }
    if (isIrrelevantModel(id)) continue;
    const thinking = bool(raw.thinking);
    if (thinking !== undefined) caps.reasoning = thinking;
    const extra: Partial<ModelInfo> = {};
    const ctx = num(raw.inputTokenLimit);
    if (ctx !== undefined) extra.contextWindow = ctx;
    out.push(finalize(providerId, id, str(raw.displayName), caps, extra));
  }
  return dedupe(out);
}

/** Ollama `GET /api/tags`. */
export function parseOllamaTags(providerId: string, payload: unknown): ModelInfo[] {
  const list = isObj(payload) && Array.isArray(payload.models) ? payload.models : [];
  const out: ModelInfo[] = [];
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const id = str(raw.model) ?? str(raw.name);
    if (!id || isIrrelevantModel(id)) continue;
    const caps: Caps = {};
    const details = isObj(raw.details) ? raw.details : {};
    const families = Array.isArray(details.families) ? details.families : [];
    // Multimodal projector families (clip, mllama, …) mean the model reads images.
    if (families.some((f) => f === 'clip' || f === 'mllama' || f === 'siglip')) caps.vision = true;
    out.push(finalize(providerId, id, undefined, caps, {}));
  }
  return dedupe(out);
}

/** Applies an Ollama `/api/show` payload (capabilities + context length) to a model. */
export function applyOllamaShow(model: ModelInfo, show: unknown): ModelInfo {
  if (!isObj(show)) return model;
  const caps: Caps = {};
  if (Array.isArray(show.capabilities)) {
    const names = show.capabilities.filter((x): x is string => typeof x === 'string');
    caps.vision = names.includes('vision');
    caps.tools = names.includes('tools');
    caps.reasoning = names.includes('thinking');
  }
  let ctx: number | undefined;
  if (isObj(show.model_info)) {
    for (const [k, v] of Object.entries(show.model_info)) {
      if (k.endsWith('.context_length')) {
        ctx = num(v);
        break;
      }
    }
  }
  return { ...model, capabilities: mergeCapabilities(caps, model.capabilities), ...(ctx !== undefined ? { contextWindow: ctx } : {}) };
}

/** True when an Ollama `/api/show` payload says the model is embedding-only. */
function ollamaEmbeddingOnly(show: unknown): boolean {
  if (!isObj(show) || !Array.isArray(show.capabilities)) return false;
  return show.capabilities.includes('embedding') && !show.capabilities.includes('completion');
}

/** LM Studio native `GET /api/v0/models`. */
export function parseLmStudioModels(providerId: string, payload: unknown): ModelInfo[] {
  const list = isObj(payload) && Array.isArray(payload.data) ? payload.data : [];
  const out: ModelInfo[] = [];
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const id = str(raw.id);
    const type = str(raw.type);
    if (!id || type === 'embeddings') continue;
    const caps = genericCaps(raw);
    const extra: Partial<ModelInfo> = {};
    const ctx = num(raw.max_context_length);
    if (ctx !== undefined) extra.contextWindow = ctx;
    out.push(finalize(providerId, id, undefined, caps, extra));
  }
  return dedupe(out);
}

// ───────────────────────────── fetchers ─────────────────────────────

function authHeaders(provider: ProviderConfig, apiKey: string | undefined, style: 'bearer' | 'anthropic' | 'google'): Record<string, string> {
  const h: Record<string, string> = {};
  if (apiKey) {
    if (style === 'bearer') h.authorization = `Bearer ${apiKey}`;
    else if (style === 'anthropic') h['x-api-key'] = apiKey;
    else h['x-goog-api-key'] = apiKey;
  }
  if (style === 'anthropic') h['anthropic-version'] = '2023-06-01';
  return { accept: 'application/json', ...h, ...(provider.headers ?? {}) };
}

/** Runs `fn` over `items` with bounded concurrency. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Lists the models of a provider live. Throws `LlmError` (classified) or `ModelListingUnsupported`.
 */
export async function discoverModels(req: DiscoveryRequest): Promise<ModelInfo[]> {
  const { provider, apiKey, fetch: f } = req;
  const base = resolveBaseUrl(provider);
  const ctx = classifyContext(provider, base);
  const preset = getPreset(provider.kind);
  if (preset?.unavailable) throw new ModelListingUnsupported(provider.kind);
  if (!base) throw new LlmError({ code: 'invalid-config', providerId: provider.id, providerLabel: ctx.providerLabel, message: `${ctx.providerLabel}: no base URL configured.` });
  const common = { timeoutMs: req.timeoutMs, signal: req.signal };

  try {
    switch (provider.kind) {
      case 'azure-openai':
      case 'perplexity':
      case 'elevenlabs':
      case 'deepgram':
      case 'cartesia':
      case 'local':
      case 'bedrock':
      case 'vertex':
        throw new ModelListingUnsupported(provider.kind);

      case 'anthropic': {
        const out: ModelInfo[] = [];
        let after: string | undefined;
        for (let page = 0; page < 5; page++) {
          const url = `${base}/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`;
          const json = await httpJson(f, url, { headers: authHeaders(provider, apiKey, 'anthropic'), ...common });
          out.push(...parseAnthropicModels(provider.id, json));
          after = isObj(json) && json.has_more === true ? str(json.last_id) : undefined;
          if (!after) break;
        }
        return dedupe(out);
      }

      case 'google': {
        const out: ModelInfo[] = [];
        let token: string | undefined;
        for (let page = 0; page < 5; page++) {
          const url = `${base}/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`;
          const json = await httpJson(f, url, { headers: authHeaders(provider, apiKey, 'google'), ...common });
          out.push(...parseGoogleModels(provider.id, json));
          token = isObj(json) ? str(json.nextPageToken) : undefined;
          if (!token) break;
        }
        return dedupe(out);
      }

      case 'openrouter': {
        const json = await httpJson(f, `${base}/models`, { headers: authHeaders(provider, apiKey, 'bearer'), ...common });
        return parseOpenRouterModels(provider.id, json);
      }

      case 'ollama':
        return await discoverOllama(req, base);

      case 'lmstudio': {
        try {
          const json = await httpJson(f, `${hostOf(base)}/api/v0/models`, { headers: authHeaders(provider, apiKey, 'bearer'), ...common });
          const models = parseLmStudioModels(provider.id, json);
          if (models.length > 0) return models;
        } catch (e) {
          if (isAbortOrTimeout(e)) throw e; // do not retry a second endpoint on a hard timeout/cancel
          // older LM Studio without the native API: fall through to the OpenAI route
        }
        const json = await httpJson(f, `${base}/models`, { headers: authHeaders(provider, apiKey, 'bearer'), ...common });
        return parseOpenAiStyleModels(provider.id, json);
      }

      default: {
        const json = await httpJson(f, `${base}/models`, { headers: authHeaders(provider, apiKey, 'bearer'), ...common });
        return parseOpenAiStyleModels(provider.id, json);
      }
    }
  } catch (e) {
    if (e instanceof ModelListingUnsupported) throw e;
    throw classifyError(e, ctx);
  }
}

function isAbortOrTimeout(e: unknown): boolean {
  return !!e && typeof e === 'object' && ['AbortError', 'TimeoutError'].includes((e as { name?: string }).name ?? '');
}

async function discoverOllama(req: DiscoveryRequest, base: string): Promise<ModelInfo[]> {
  const { provider, fetch: f } = req;
  const host = hostOf(base);
  const common = { timeoutMs: req.timeoutMs, signal: req.signal };
  const headers = authHeaders(provider, req.apiKey, 'bearer');
  const tags = await httpJson(f, `${host}/api/tags`, { headers, ...common });
  const models = parseOllamaTags(provider.id, tags);
  // `/api/show` is local and cheap: enrich the first N models with real capabilities and context length.
  const targets = models.slice(0, OLLAMA_SHOW_MAX);
  const enriched = await mapLimit(targets, OLLAMA_SHOW_CONCURRENCY, async (m): Promise<ModelInfo | null> => {
    try {
      const show = await httpJson(f, `${host}/api/show`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ model: m.id }),
        timeoutMs: OLLAMA_SHOW_TIMEOUT_MS,
        signal: req.signal,
      });
      if (ollamaEmbeddingOnly(show)) return null;
      return applyOllamaShow(m, show);
    } catch {
      return m;
    }
  });
  return [...enriched.filter((m): m is ModelInfo => m !== null), ...models.slice(OLLAMA_SHOW_MAX)];
}
