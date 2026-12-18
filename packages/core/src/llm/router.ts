/**
 * LLM router: settings binding → AI SDK `LanguageModel`, plus discovery, connection test and pricing.
 *
 *   const router = createLlmRouter({ getProviders: () => settings.providers, secrets: platform.secrets, fetch: platform.fetch });
 *   const model = await router.languageModel(settings.roles.orchestrator);
 *   const caps = await router.capabilities(binding);
 *   streamText({ model, ...callSettings(binding, caps), messages, tools });
 */
import { generateText, tool, type LanguageModel } from 'ai';
import { z } from 'zod';
import { checkRoleBindings, describeIssue, isChatRole, type ModelRole } from './model-catalog';
import type { ConnectionTestResult, LlmRouter, ModelCapabilities, ModelInfo, ProviderPreset } from '../contracts/llm';
import type { FetchLike, SecretsApi } from '../contracts/platform';
import type { ModelBinding, ProviderConfig } from '../contracts/settings';
import { inferCapabilities, mergeCapabilities, type Caps } from './capabilities';
import { callSettings, type CallSettings } from './call-settings';
import { classifyContext, discoverModels, ModelListingUnsupported } from './discovery';
import { classifyError, LlmError } from './errors';
import { assertChatCapable, createModelFactory, type ModelFactory } from './factory';
import { computeCost, isFreeKind, lookupStaticPricing, STATIC_PRICING, type Pricing } from './pricing';
import { getPreset, PRESETS } from './presets';

export interface LlmRouterOptions {
  /** Current providers (read on every call, so settings changes are picked up without recreating the router). */
  getProviders: () => ProviderConfig[];
  /** Only `get` is used. */
  secrets: Pick<SecretsApi, 'get'>;
  /** CORS-free fetch from the native side. Used for model calls and for discovery. */
  fetch: FetchLike;
  now?: () => number;
  /** How long a live model list stays fresh. Default 10 min. */
  modelListTtlMs?: number;
  /** Timeout of discovery / connection probes. Default 15 s. */
  probeTimeoutMs?: number;
  /** Extra static prices, USD per 1M tokens, keyed by model id prefix. Override the built-in table. */
  pricing?: Record<string, Pricing>;
}

export type ModelListSource = 'live' | 'cache' | 'suggested';

export interface ModelListing {
  models: ModelInfo[];
  source: ModelListSource;
  /** Why live discovery failed, when `source` is `suggested`. */
  error?: LlmError;
  /** Epoch ms of the live fetch. */
  fetchedAt?: number;
}

export interface TestConnectionOptions {
  /** Model for the 1-token generation probe when listing is not available. */
  model?: string;
}

/** Outcome of `testRole`: a tiny real call with the binding, as the agent would make it. */
export interface RoleTestResult {
  ok: boolean;
  latencyMs?: number;
  /** Short model answer (chat roles). */
  reply?: string;
  /** Orchestrator test: the model called the probe tool. */
  toolCalled?: boolean;
  /** Vision test: the answer named the colour of the probe image. */
  sawImage?: boolean;
  /** Classified failure (code for translations, message in English). */
  error?: { code: string; message: string; detail?: string };
  /** Speech roles are tested by the voice layer (`testSpeechRole`): the caller should use its own test. */
  deferred?: 'voice';
  /** tts test: audio received (bytes of 16-bit PCM) and its duration. */
  audioBytes?: number;
  audioMs?: number;
  /** stt test: what the model heard in the bundled sample. */
  transcript?: string;
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number };
}

/** 32×32 solid red PNG (the vision probe). */
const RED_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mO4ICBAU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAGFgwC4HDqGmAAAAAElFTkSuQmCC';

export interface LlmRouterApi extends LlmRouter {
  /**
   * Tiny real call checking that a role works with its model: one short completion (chat roles), with an
   * image (vision) or a forced tool call (orchestrator). Speech roles return `{ deferred: 'voice' }`.
   */
  testRole(role: ModelRole, binding: ModelBinding): Promise<RoleTestResult>;
  languageModel(binding: ModelBinding): Promise<LanguageModel>;
  testConnection(provider: ProviderConfig, opts?: TestConnectionOptions): Promise<ConnectionTestResult>;
  /** Same as `listModels` plus where the list came from and why live discovery failed. */
  listModelsDetailed(provider: ProviderConfig, opts?: { refresh?: boolean }): Promise<ModelListing>;
  /** Resolves capabilities (discovered when cached/available, else heuristics) and returns ready-to-spread call options. */
  callSettings(binding: ModelBinding): Promise<CallSettings>;
  /** Drops cached provider instances and model lists (all, or one provider). */
  invalidate(providerId?: string): void;
  /** The provider config a binding points to; throws a classified `LlmError` when missing/disabled. */
  resolveProvider(providerId: string): ProviderConfig;
}

interface ProviderEntry {
  fingerprint: string;
  factory: ModelFactory;
}
interface ListEntry {
  fingerprint: string;
  at: number;
  models: ModelInfo[];
}

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 15_000;

function fingerprintOf(cfg: ProviderConfig, apiKey: string | undefined): string {
  // The key participates so a changed secret invalidates the cache; it never leaves this process.
  return JSON.stringify([cfg.kind, cfg.baseUrl ?? '', cfg.headers ?? {}, cfg.extra ?? {}, cfg.label, apiKey ?? '']);
}

export function createLlmRouter(options: LlmRouterOptions): LlmRouterApi {
  const now = options.now ?? (() => Date.now());
  const ttl = options.modelListTtlMs ?? DEFAULT_TTL_MS;
  const probeTimeout = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const staticPricing = { ...(options.pricing ?? {}) };
  const providerCache = new Map<string, ProviderEntry>();
  const listCache = new Map<string, ListEntry>();
  const inflight = new Map<string, Promise<ModelListing>>();

  function findProvider(id: string): ProviderConfig | undefined {
    return options.getProviders().find((p) => p.id === id);
  }

  function resolveProvider(providerId: string): ProviderConfig {
    const cfg = findProvider(providerId);
    if (!cfg) {
      throw new LlmError({
        code: 'unknown-provider',
        providerId,
        message: `The provider "${providerId}" is not configured any more. Pick another provider for this role in Settings.`,
      });
    }
    if (!cfg.enabled) {
      throw new LlmError({
        code: 'provider-disabled',
        providerId,
        providerLabel: cfg.label,
        message: `The provider "${cfg.label}" is disabled. Enable it in Settings → Providers or choose another one.`,
      });
    }
    return cfg;
  }

  async function readKey(cfg: ProviderConfig): Promise<string | undefined> {
    const preset = getPreset(cfg.kind);
    const label = cfg.label || preset?.label || cfg.id;
    if (!cfg.apiKeyRef) {
      // "Absent = no key needed" (contract) holds for self-hosted/proxied endpoints; the official API needs one.
      const custom = !!cfg.baseUrl?.trim() && cfg.baseUrl.trim().replace(/\/+$/, '') !== preset?.defaultBaseUrl?.replace(/\/+$/, '');
      if (preset?.needsApiKey && !preset.unavailable && isChat(cfg) && !custom) {
        throw new LlmError({ code: 'missing-key', providerId: cfg.id, providerLabel: label, message: `${label} needs an API key. Add one in Settings → Providers.` });
      }
      return undefined;
    }
    let key: string | null;
    try {
      key = await options.secrets.get(cfg.apiKeyRef);
    } catch (e) {
      throw new LlmError({ code: 'missing-key', providerId: cfg.id, providerLabel: label, message: `Could not read the API key for ${label} from the secure store.`, cause: e });
    }
    const trimmed = key?.trim();
    if (!trimmed) {
      if (preset && !preset.needsApiKey) return undefined; // optional key (local servers): treat empty as none
      throw new LlmError({ code: 'missing-key', providerId: cfg.id, providerLabel: label, message: `No API key is stored for ${label}. Add one in Settings → Providers.` });
    }
    return trimmed;
  }

  function isChat(cfg: ProviderConfig): boolean {
    const p = getPreset(cfg.kind);
    return !p || p.roles.some((r) => r === 'orchestrator' || r === 'vision' || r === 'fast');
  }

  /** Same as readKey but for discovery: missing optional keys are fine, a missing required key fails fast with a clear message. */
  async function readKeyForProbe(cfg: ProviderConfig): Promise<string | undefined> {
    const preset = getPreset(cfg.kind);
    if (preset?.needsApiKey && !cfg.apiKeyRef) {
      throw new LlmError({ code: 'missing-key', providerId: cfg.id, providerLabel: cfg.label || preset.label, message: `${cfg.label || preset.label} needs an API key. Add one first.` });
    }
    return readKey(cfg);
  }

  async function factoryFor(cfg: ProviderConfig): Promise<ModelFactory> {
    assertChatCapable(cfg);
    const apiKey = await readKey(cfg);
    const fp = fingerprintOf(cfg, apiKey);
    const hit = providerCache.get(cfg.id);
    if (hit && hit.fingerprint === fp) return hit.factory;
    const factory = createModelFactory(cfg, apiKey, options.fetch);
    providerCache.set(cfg.id, { fingerprint: fp, factory });
    return factory;
  }

  async function languageModel(binding: ModelBinding): Promise<LanguageModel> {
    const cfg = resolveProvider(binding.providerId);
    if (!binding.model?.trim()) {
      throw new LlmError({ code: 'invalid-config', providerId: cfg.id, providerLabel: cfg.label, message: `No model selected for ${cfg.label}. Choose one in Settings → Models.` });
    }
    const factory = await factoryFor(cfg);
    return factory(binding.model);
  }

  // ───────────── discovery ─────────────

  function suggestedModels(cfg: ProviderConfig): ModelInfo[] {
    const preset = getPreset(cfg.kind);
    const out: ModelInfo[] = [];
    const seen = new Set<string>();
    for (const [role, ids] of Object.entries(preset?.suggestedModels ?? {})) {
      for (const id of ids ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        const roleCaps: Caps = role === 'stt' ? { stt: true } : role === 'tts' ? { tts: true } : role === 'realtime' ? { realtime: true } : role === 'vision' ? { vision: true } : {};
        out.push({ id, label: id, providerId: cfg.id, capabilities: mergeCapabilities(roleCaps, inferCapabilities(id)) });
      }
    }
    return out;
  }

  async function listModelsDetailed(cfg: ProviderConfig, o: { refresh?: boolean } = {}): Promise<ModelListing> {
    let apiKey: string | undefined;
    try {
      apiKey = await readKeyForProbe(cfg);
    } catch (e) {
      return { models: suggestedModels(cfg), source: 'suggested', error: classifyError(e, classifyContext(cfg)) };
    }
    const fp = fingerprintOf(cfg, apiKey);
    const cached = listCache.get(cfg.id);
    if (!o.refresh && cached && cached.fingerprint === fp && now() - cached.at < ttl) {
      return { models: cached.models, source: 'cache', fetchedAt: cached.at };
    }
    const flightKey = `${cfg.id}\u0000${fp}`;
    const running = inflight.get(flightKey);
    if (running) return running;

    const run = (async (): Promise<ModelListing> => {
      try {
        const models = await discoverModels({ provider: cfg, apiKey, fetch: options.fetch, timeoutMs: probeTimeout });
        const at = now();
        listCache.set(cfg.id, { fingerprint: fp, at, models });
        return { models, source: 'live', fetchedAt: at };
      } catch (e) {
        const suggested = suggestedModels(cfg);
        if (e instanceof ModelListingUnsupported) return { models: suggested, source: 'suggested' };
        // A stale list beats suggestions when the network blips.
        if (cached && cached.fingerprint === fp) return { models: cached.models, source: 'cache', error: classifyError(e, classifyContext(cfg)), fetchedAt: cached.at };
        return { models: suggested, source: 'suggested', error: classifyError(e, classifyContext(cfg)) };
      } finally {
        inflight.delete(flightKey);
      }
    })();
    inflight.set(flightKey, run);
    return run;
  }

  async function listModels(cfg: ProviderConfig): Promise<ModelInfo[]> {
    return (await listModelsDetailed(cfg)).models;
  }

  // ───────────── connection test ─────────────

  async function testConnection(cfg: ProviderConfig, opts: TestConnectionOptions = {}): Promise<ConnectionTestResult> {
    const preset = getPreset(cfg.kind);
    const ctx = classifyContext(cfg);
    const fail = (e: unknown): ConnectionTestResult => ({ ok: false, error: classifyError(e, ctx).message });
    if (preset?.unavailable) return { ok: false, error: preset.unavailable };
    if (!isChat(cfg)) {
      return { ok: false, error: `${ctx.providerLabel} is a speech provider: it is tested from the voice settings.` };
    }
    let apiKey: string | undefined;
    try {
      apiKey = await readKeyForProbe(cfg);
    } catch (e) {
      return fail(e);
    }

    // 1. Listing: cheapest probe, and it validates the key on every provider that has one.
    const t0 = now();
    try {
      const models = await discoverModels({ provider: cfg, apiKey, fetch: options.fetch, timeoutMs: probeTimeout });
      const at = now();
      listCache.set(cfg.id, { fingerprint: fingerprintOf(cfg, apiKey), at, models });
      return { ok: true, latencyMs: Math.max(0, at - t0), models: models.length };
    } catch (e) {
      if (!(e instanceof ModelListingUnsupported)) {
        const err = classifyError(e, ctx);
        // Endpoint missing on an otherwise working server (some gateways do not implement /models):
        // try a real call before declaring the base URL wrong.
        if (err.code !== 'bad-base-url') return { ok: false, error: err.message };
      }
    }

    // 2. One-token generation with a known model.
    const modelId = opts.model?.trim() || cfg.extra?.testModel || cfg.extra?.deployment || firstSuggested(cfg);
    if (!modelId) {
      return { ok: false, error: `${ctx.providerLabel} has no model list endpoint: choose a model first, then test again.` };
    }
    const t1 = now();
    try {
      const factory = await factoryFor(cfg);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Math.max(probeTimeout, 20_000));
      try {
        await generateText({ model: factory(modelId), prompt: 'Reply with "ok".', maxOutputTokens: 16, maxRetries: 0, abortSignal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      return { ok: true, latencyMs: Math.max(0, now() - t1) };
    } catch (e) {
      const err = classifyError(e, { ...ctx, model: modelId });
      // A 404 on a plain chat route with a valid model means the base URL is wrong; keep the message.
      return { ok: false, error: err.message };
    }
  }

  async function testRole(role: ModelRole, binding: ModelBinding): Promise<RoleTestResult> {
    if (!isChatRole(role) && role !== 'realtime') return { ok: false, deferred: 'voice' };
    const cfg = findProvider(binding.providerId);
    const ctx = cfg ? { ...classifyContext(cfg), model: binding.model } : { providerId: binding.providerId, model: binding.model };
    const fail = (e: unknown): RoleTestResult => {
      const err = classifyError(e, ctx);
      const out: RoleTestResult = { ok: false, error: { code: err.code, message: err.message } };
      if (err.detail) out.error!.detail = err.detail;
      return out;
    };
    if (role === 'realtime') return { ok: false, deferred: 'voice' };
    if (cfg) {
      // Same check as the agent: a realtime / speech / image model never reaches the network.
      const issue = checkRoleBindings({ providers: [cfg], roles: { orchestrator: null, vision: null, fast: null, realtime: null, stt: null, tts: null, [role]: binding } }, () => cachedModel(cfg.id, binding.model)?.capabilities, [role])[0];
      if (issue) return { ok: false, error: { code: 'incompatible-model', message: describeIssue(issue) } };
    }
    let model: LanguageModel;
    try {
      model = await languageModel(binding);
    } catch (e) {
      return fail(e);
    }
    const caps = await capabilities(binding).catch(() => inferCapabilities(binding.model));
    // Room for hidden reasoning tokens: a 16-token cap makes reasoning models return nothing.
    const gen = { ...callSettings(binding, caps, cfg ? { kind: cfg.kind } : {}), maxOutputTokens: Math.max(binding.maxOutputTokens ?? 0, 800) };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.max(probeTimeout, 45_000));
    const t0 = now();
    try {
      const base = { model, maxRetries: 0, abortSignal: ctrl.signal, ...gen };
      let res;
      if (role === 'vision') {
        res = await generateText({
          ...base,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'What is the main colour of this image? Answer with one word.' }, { type: 'file', mediaType: 'image/png', data: RED_PNG }] }],
        });
      } else if (role === 'orchestrator') {
        res = await generateText({
          ...base,
          prompt: 'This is a connection test. Call the "ping" tool with the word "ok".',
          tools: { ping: tool({ description: 'Connection test.', inputSchema: z.object({ word: z.string() }) }) },
          toolChoice: 'required',
        });
      } else {
        res = await generateText({ ...base, prompt: 'Reply with the single word "ok".' });
      }
      const out: RoleTestResult = { ok: true, latencyMs: Math.max(0, now() - t0) };
      const reply = res.text.trim().slice(0, 120);
      if (reply) out.reply = reply;
      const usage = { inputTokens: res.usage.inputTokens ?? 0, outputTokens: res.usage.outputTokens ?? 0 };
      const cost = estimateCost(binding, usage);
      out.usage = cost === undefined ? usage : { ...usage, costUsd: cost };
      if (role === 'orchestrator') {
        out.toolCalled = res.toolCalls.some((c) => c.toolName === 'ping');
        if (!out.toolCalled) {
          out.ok = false;
          out.error = { code: 'no-tool-call', message: `${ctx.providerLabel ?? binding.providerId} answered, but "${binding.model}" did not call the test tool: it may not support tool calling.` };
        }
      }
      if (role === 'vision') {
        out.sawImage = /red|rouge/i.test(res.text);
        if (!out.sawImage) {
          out.ok = false;
          out.error = { code: 'no-vision', message: `"${binding.model}" answered "${reply || '(nothing)'}" instead of "red": it may not read images.` };
        }
      }
      return out;
    } catch (e) {
      return fail(e);
    } finally {
      clearTimeout(timer);
    }
  }

  function firstSuggested(cfg: ProviderConfig): string | undefined {
    const s = getPreset(cfg.kind)?.suggestedModels;
    return s?.fast?.[0] ?? s?.orchestrator?.[0];
  }

  // ───────────── capabilities & pricing ─────────────

  /** Ollama lists "llama3.2:latest" while users type "llama3.2": the implicit tag is `latest`. */
  const sameModel = (listed: string, wanted: string) => listed === wanted || listed === `${wanted}:latest` || wanted === `${listed}:latest`;

  function cachedModel(providerId: string, modelId: string): ModelInfo | undefined {
    return listCache.get(providerId)?.models.find((m) => sameModel(m.id, modelId));
  }

  async function capabilities(binding: ModelBinding): Promise<Partial<ModelCapabilities>> {
    const heuristic = inferCapabilities(binding.model);
    const cfg = findProvider(binding.providerId);
    if (!cfg) return heuristic;
    let info = cachedModel(binding.providerId, binding.model);
    // Only providers whose listing carries capability data are worth a (bounded) network round trip.
    if (!info && (cfg.kind === 'openrouter' || cfg.kind === 'ollama' || cfg.kind === 'anthropic' || cfg.kind === 'lmstudio')) {
      const listing = await listModelsDetailed(cfg).catch(() => undefined);
      info = listing?.models.find((m) => sameModel(m.id, binding.model));
    }
    return info ? mergeCapabilities(info.capabilities, heuristic) : heuristic;
  }

  function pricingOf(binding: ModelBinding): Pricing | undefined {
    const cfg = findProvider(binding.providerId);
    const discovered = cachedModel(binding.providerId, binding.model)?.pricing;
    if (discovered && discovered.input !== undefined && discovered.output !== undefined) return discovered;
    if (cfg && isFreeKind(cfg.kind)) return { input: 0, output: 0 };
    return lookupStaticPricing(binding.model, { ...STATIC_PRICING, ...staticPricing }) ?? discovered;
  }

  function estimateCost(binding: ModelBinding, usage: { inputTokens: number; outputTokens: number }): number | undefined {
    return computeCost(pricingOf(binding), usage);
  }

  return {
    presets: (): ProviderPreset[] => PRESETS.map((p) => ({ ...p })),
    listModels,
    listModelsDetailed,
    testConnection,
    testRole,
    languageModel,
    capabilities,
    estimateCost,
    resolveProvider,
    async callSettings(binding: ModelBinding): Promise<CallSettings> {
      const cfg = findProvider(binding.providerId);
      const caps = await capabilities(binding);
      return callSettings(binding, caps, { kind: cfg?.kind });
    },
    invalidate(providerId?: string) {
      if (providerId === undefined) {
        providerCache.clear();
        listCache.clear();
      } else {
        providerCache.delete(providerId);
        listCache.delete(providerId);
      }
    },
  };
}
